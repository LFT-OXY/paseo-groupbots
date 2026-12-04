import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupStore } from "../server/group-store";
import { GroupOrchestrator } from "../server/group-orchestrator";
import { startChat } from "../server/chats";
import * as sessionModel from "../server/session-model";
import type { LocalDaemonBridge } from "../server/connection";
import type { Relay } from "../server/relay";
import { BOT_LABEL } from "../shared/bot";
import { ROOM_ID_LABEL, ROOM_ROLE_LABEL } from "../shared/group-room";
import { fakeHost, makeBot } from "./helpers";

vi.mock("../server/chats", () => ({ startChat: vi.fn() }));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); vi.restoreAllMocks(); });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "v62-server-")));
  const host = fakeHost([makeBot({ id: "lead", name: "总管" }), makeBot({ id: "dev", name: "开发" }), makeBot({ id: "qa", name: "测试" })]);
  type Entry = { turnId: string; item: { type: string; text: string } };
  type Agent = { id: string; labels: Record<string, string>; status: string; activeTurn?: { turnId: string }; pendingPermissions: { id: string }[]; archivedAt: string | null; entries: Entry[] };
  const agents = new Map<string, Agent>();
  const sends: string[] = [];
  let failure: "reload" | "refresh" | "deny" | "stillRunning" | null = null;
  const reload = vi.fn(async (id: string) => {
    if (failure === "reload") throw new Error("底层中断失败");
    if (failure !== "stillRunning") { agents.get(id)!.status = "idle"; delete agents.get(id)!.activeTurn; }
  });
  const deny = vi.fn(async ({ requestId }: { requestId: string }) => {
    if (failure === "deny") throw new Error("权限拒绝失败");
    for (const a of agents.values()) { a.pendingPermissions = a.pendingPermissions.filter(p => p.id !== requestId); a.status = "idle"; }
  });
  host.attach({ agents: { ref: (id: string) => ({
    refresh: async () => { if (failure === "refresh") throw new Error("刷新失败"); return agents.has(id) ? { agent: agents.get(id)! } : null; },
    reload: () => reload(id), respondToPermission: deny,
    send: async (text: string) => { sends.push(text); const a = agents.get(id)!; a.status = "running"; a.entries.push({ turnId: `t${sends.length}`, item: { type: "user_message", text } }); },
    timeline: { refetch: async () => ({ entries: agents.get(id)?.entries ?? [], hasOlder: false, error: null }) },
  }) } } as never);
  vi.spyOn(host, "chatOf").mockImplementation(async id => { const a = agents.get(id); return a ? { agentId: id, botId: a.labels[BOT_LABEL], labels: a.labels } as never : null; });
  vi.mocked(startChat).mockImplementation(async (_host, _relay, bot, input) => {
    const id = input.agentId!;
    agents.set(id, { id, labels: { [BOT_LABEL]: bot.id, ...input.labels }, status: "running", pendingPermissions: [], archivedAt: null,
      entries: [{ turnId: "t1", item: { type: "user_message", text: input.prompt } }] });
    sends.push(input.prompt); return id;
  });
  const store = new GroupStore(root);
  const orchestrator = new GroupOrchestrator(host, {} as Relay, store, { pendingIds: async () => [] }, {} as LocalDaemonBridge, { pendingIds: async () => [] });
  const { snapshot } = await orchestrator.create({ name: "验证群", memberBotIds: ["lead", "dev"], primaryBotId: "lead" });
  const roomId = snapshot.room.id;
  cleanups.push(async () => { await orchestrator.stop(); await rm(root, { recursive: true, force: true }); });
  const send = async (text: string, mentions?: string[]) => { await orchestrator.send({ roomId, text, mentions }); await orchestrator.idle(); };
  const state = async () => (await store.get(roomId))!;
  const lead = () => [...agents.values()].find(a => a.labels[BOT_LABEL] === "lead")!;
  const complete = async (text: string) => {
    const a = lead(); const turnId = a.entries.at(-1)!.turnId;
    a.entries.push({ turnId, item: { type: "assistant_message", text } }); a.status = "idle";
    await orchestrator.finished({ agent: { id: a.id } as never, turnId, outcome: { kind: "completed" } }); await orchestrator.idle();
  };
  return { root, host, store, orchestrator, roomId, agents, sends, reload, deny, send, state, lead, complete, fail: (value: typeof failure) => { failure = value; } };
}

describe("v6.2 服务端", () => {
  it("按消息停止并保留部分文本、拒绝审批，重复停止幂等且可继续发言", async () => {
    const f = await fixture(); await f.send("第一条");
    const agent = f.lead(); agent.pendingPermissions = [{ id: "approval" }];
    const pending = (await f.state()).messages.find(m => m.pending)!;
    await f.store.mutate(f.roomId, s => { s.messages.find(m => m.id === pending.id)!.text = "部分回复"; });
    const result = await f.orchestrator.stopMainTurn({ roomId: f.roomId, messageId: pending.id });
    expect(result.stoppedMessageIds).toEqual([pending.id]); expect(result.stoppedBotIds).toEqual(["lead"]);
    expect(result.snapshot.messages.find(m => m.id === pending.id)).toMatchObject({ pending: false, text: "部分回复\n\n（本次响应已中止）" });
    expect(f.deny).toHaveBeenCalledWith({ requestId: "approval", response: { behavior: "deny", interrupt: true, message: "用户已中止本次响应。" } });
    expect(result.snapshot.room.needsYou).toBe(false); expect(agent.status).toBe("idle");
    expect((await f.orchestrator.stopMainTurn({ roomId: f.roomId, messageId: pending.id })).stoppedMessageIds).toEqual([]);
    await f.send("继续"); expect(f.sends).toHaveLength(2);
    expect((await f.state()).messages.filter(m => m.pending)).toHaveLength(1);
  });

  it("按成员与全群停止互不越界，拒绝归档群写入", async () => {
    const f = await fixture(); await f.send("总管任务"); await f.send("开发任务", ["dev"]);
    const one = await f.orchestrator.stopMainTurn({ roomId: f.roomId, botId: "lead" });
    expect(one.stoppedBotIds).toEqual(["lead"]); expect(one.snapshot.messages.filter(m => m.pending).map(m => m.senderBotId)).toEqual(["dev"]);
    expect((await f.orchestrator.stopMainTurn({ roomId: f.roomId })).stoppedBotIds).toEqual(["dev"]);
    await f.store.mutate(f.roomId, s => { s.room.archivedAt = new Date().toISOString(); });
    await expect(f.orchestrator.stopMainTurn({ roomId: f.roomId })).rejects.toThrow("归档");
  });

  it.each(["canceled", "failed"] as const)("外部 %s 缺少匹配输入仍清理已发送任务", async kind => {
    const f = await fixture(); await f.send("需要响应"); const a = f.lead(); a.entries = []; a.status = "idle";
    await f.orchestrator.finished({ agent: { id: a.id } as never, turnId: null, outcome: kind === "canceled" ? { kind, reason: "外部中止" } : { kind, error: { message: "执行错误" } } });
    expect((await f.state()).messages.filter(m => m.pending)).toEqual([]);
    expect((await f.state()).room.meta?.groupRuntime).toMatchObject({ jobs: [] });
    await f.send("恢复发言"); expect(f.sends).toHaveLength(2);
  });

  it.each(["idle", "error", "archived", "missing"])("恢复 %s 孤儿气泡，保留未发送任务", async status => {
    const f = await fixture(); await f.send("需要响应"); const a = f.lead(); a.entries = [];
    a.status = status === "archived" ? "running" : status;
    if (status === "archived") a.archivedAt = new Date().toISOString();
    if (status === "missing") f.agents.delete(a.id);
    await f.orchestrator.refresh(); await f.orchestrator.idle();
    expect((await f.state()).messages.filter(m => m.pending)).toEqual([]);
    expect((await f.state()).room.meta?.groupRuntime).toMatchObject({ jobs: [] });
  });

  it("未发送任务可直接取消且不调用宿主中断，无效输入不产生写入", async () => {
    const f = await fixture();
    // 私有派发方法仅作为测试阻塞边界，不替代被验证的取消实现。
    const dispatch = f.orchestrator as unknown as { flush(roomId: string): Promise<void> };
    const paused = vi.spyOn(dispatch, "flush").mockResolvedValue();
    await f.send("尚未发送");
    const pending = (await f.state()).messages.find(m => m.pending)!;
    const result = await f.orchestrator.stopMainTurn({ roomId: f.roomId, messageId: pending.id });
    expect(result.stoppedMessageIds).toEqual([pending.id]); expect(f.reload).not.toHaveBeenCalled();
    expect(result.snapshot.messages.find(m => m.id === pending.id)).toMatchObject({ pending: false, text: "本次响应已中止。" });
    await expect(f.orchestrator.stopMainTurn({ roomId: f.roomId, messageId: "" })).rejects.toThrow();
    await expect(f.orchestrator.stopMainTurn({ roomId: f.roomId, botId: "outside" })).rejects.toThrow("成员不在本群");
    paused.mockRestore(); await f.send("继续"); expect(f.sends).toHaveLength(1);
  });

  it("忙碌主线不会误收敛，空闲恢复保留已生成片段", async () => {
    const f = await fixture(); await f.send("正在生成");
    const a = f.lead(); a.entries = [];
    await f.store.mutate(f.roomId, s => { s.messages.find(m => m.pending)!.text = "已有片段"; });
    await f.orchestrator.refresh(); expect((await f.state()).messages.find(m => m.pending)?.text).toBe("已有片段");
    a.status = "idle"; await f.orchestrator.refresh();
    expect((await f.state()).messages.find(m => m.kind === "bot")).toMatchObject({ pending: false, text: "已有片段\n\n（本次响应已中止）" });
  });

  it("派发失败不提前推进摘要水位，重试成功才提交同步记录", async () => {
    const f = await fixture(); await f.store.mutate(f.roomId, s => { s.room.rollingSummary = "必须送达的摘要"; });
    vi.mocked(startChat).mockRejectedValueOnce(new Error("宿主拒收"));
    await f.send("第一条");
    const before = (await f.state()).room.members[0]!;
    expect(before.summarySyncedForAgentId).not.toBe(before.agentId);
    await f.orchestrator.refresh(); await f.orchestrator.idle();
    expect(f.sends[0]).toContain("群滚动摘要：\n必须送达的摘要");
    const after = (await f.state()).room.members[0]!; expect(after.summarySyncedForAgentId).toBe(after.agentId);
  });

  it.each(["reload", "refresh", "deny", "stillRunning"] as const)("中止 %s 失败保留运行任务和重试入口", async failure => {
    const f = await fixture(); await f.send("必须确认停止");
    const pending = (await f.state()).messages.find(m => m.pending)!;
    if (failure === "deny") f.lead().pendingPermissions = [{ id: "approval" }];
    f.fail(failure);
    await expect(f.orchestrator.stopMainTurn({ roomId: f.roomId, messageId: pending.id })).rejects.toThrow();
    expect(f.lead().status).toBe("running");
    expect((await f.state()).messages.find(m => m.id === pending.id)?.pending).toBe(true);
    expect((await f.state()).room.meta?.groupRuntime).toMatchObject({ jobs: [{ id: pending.id, sent: true, canceled: false }] });
    f.fail(null);
    await f.orchestrator.stopMainTurn({ roomId: f.roomId, messageId: pending.id });
    expect(f.lead().status).toBe("idle");
    expect((await f.state()).messages.find(m => m.id === pending.id)?.pending).toBe(false);
  });

  it("撤销排队乙不打断正在运行的甲", async () => {
    const f = await fixture(); await f.send("甲"); await f.send("乙");
    const before = await f.state(); const queued = before.messages.filter(m => m.pending).at(-1)!;
    await f.orchestrator.stopMainTurn({ roomId: f.roomId, messageId: queued.id });
    expect(f.reload).not.toHaveBeenCalled(); expect(f.deny).not.toHaveBeenCalled(); expect(f.lead().status).toBe("running");
    await f.complete("甲的正确答案");
    const s = await f.state();
    expect(s.messages.find(m => m.replyToMessageId === before.messages.find(m => m.text === "甲")!.id)).toMatchObject({ text: "甲的正确答案", pending: false });
    expect(f.sends).toHaveLength(1);
  });

  it.each(["canceled", "failed"] as const)("旧 %s 与无输入但仍忙碌的事件不结束新响应", async kind => {
    const f = await fixture(); await f.send("旧回合"); const a = f.lead(); const old = [...a.entries];
    await f.orchestrator.stopMainTurn({ roomId: f.roomId }); await f.send("新回合");
    const pending = (await f.state()).messages.find(m => m.pending)!;
    const outcome = kind === "canceled" ? { kind, reason: "旧取消" } : { kind, error: { message: "旧失败" } };
    a.entries = old;
    await f.orchestrator.finished({ agent: { id: a.id } as never, turnId: "t1", outcome });
    expect((await f.state()).messages.find(m => m.id === pending.id)?.pending).toBe(true);
    a.entries = []; a.activeTurn = { turnId: "new" };
    await f.orchestrator.finished({ agent: { id: a.id } as never, turnId: "unrelated", outcome });
    expect((await f.state()).messages.find(m => m.id === pending.id)?.pending).toBe(true);
  });

  it.each(["idle", "error", "missing", "archived", "running"])("无 job 占位在宿主 %s 时安全恢复", async status => {
    const f = await fixture(); await f.send("孤儿"); const a = f.lead(); a.entries = [];
    const pending = (await f.state()).messages.find(m => m.pending)!;
    await f.store.mutate(f.roomId, s => { const state = s.room.meta?.groupRuntime; if (state && typeof state === "object" && "jobs" in state) state.jobs = []; });
    a.status = status; if (status === "missing") f.agents.delete(a.id); if (status === "archived") a.archivedAt = new Date().toISOString();
    await f.orchestrator.refresh();
    const message = (await f.state()).messages.find(m => m.id === pending.id)!;
    expect(message.pending).toBe(status === "running");
    if (status !== "running") { expect(message.text).toContain(status === "error" ? "失败" : "中止"); expect(message.unreadSeq).toBeGreaterThan(pending.seq); }
  });

  it.each(["stop", "failed", "canceled"])("60000 字回复 %s 可落盘且分配新未读水位", async action => {
    const f = await fixture(); await f.send("长回复"); const a = f.lead();
    const pending = (await f.state()).messages.find(m => m.pending)!;
    await f.store.mutate(f.roomId, s => { s.messages.find(m => m.id === pending.id)!.text = "长".repeat(60000); });
    if (action === "stop") await f.orchestrator.stopMainTurn({ roomId: f.roomId });
    else { a.entries.push({ turnId: "t1", item: { type: "assistant_message", text: "长".repeat(60000) } }); a.status = "idle"; await f.orchestrator.finished({ agent: { id: a.id } as never, turnId: "t1", outcome: action === "failed" ? { kind: "failed", error: { message: "失败" } } : { kind: "canceled", reason: "取消" } }); }
    const s = await f.state(); const message = s.messages.find(m => m.id === pending.id)!;
    expect(message.pending).toBe(false); expect(message.text.length).toBe(60000); expect(message.text).toContain(action === "failed" ? "失败" : "中止");
    expect(message.unreadSeq).toBeGreaterThan(pending.seq); expect(s.room.meta?.groupRuntime).toMatchObject({ jobs: [] });
  });

  it("取消排队首条不消耗摘要和产出同步，后续完成水位递增", async () => {
    const f = await fixture();
    const paused = vi.spyOn(f.orchestrator as unknown as { flush(id: string): Promise<void> }, "flush").mockResolvedValue();
    await f.store.mutate(f.roomId, s => { s.room.rollingSummary = "尚未送达摘要"; s.library.push({ id: "doc", roomId: f.roomId, kind: "doc", title: "产出", pathOrUrl: "result.md", previewSnippet: "", authorBotId: "lead", sourceMessageId: null, sourceThreadId: null, createdAt: new Date().toISOString() }); });
    await f.send("取消首条"); await f.send("真正首条");
    const first = (await f.state()).messages.find(m => m.pending)!;
    await f.orchestrator.stopMainTurn({ roomId: f.roomId, messageId: first.id });
    paused.mockRestore(); await f.orchestrator.refresh(); await f.orchestrator.idle();
    expect(f.sends[0]).toContain("群滚动摘要：\n尚未送达摘要"); expect(f.sends[0]).toContain("result.md");
    await f.complete("首条答案"); await f.send("后续");
    expect(f.sends[1]).not.toContain("群滚动摘要："); expect(f.sends[1]).not.toContain("result.md");
    await f.complete("后续答案");
    const messages = (await f.state()).messages.filter(m => m.kind === "bot");
    expect(messages.every(m => !m.pending)).toBe(true);
    expect(messages[2]!.unreadSeq).toBeGreaterThan(messages[1]!.unreadSeq!);
  });

  it("线程审批和失败各分配一次未读水位，重复刷新不重复分配", async () => {
    const f = await fixture(); await f.send("启动线程");
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: f.lead().id }, { bot: "dev", title: "审批任务", brief: "执行" });
    const agent = f.agents.get(thread.agentId)!;
    agent.pendingPermissions = [{ id: "thread-approval" }];
    await f.orchestrator.permission(agent.id);
    const first = await f.state(); const attention = first.threads.find(t => t.id === thread.id)!.attentionUnreadSeq!;
    expect(attention).toBeGreaterThan(first.messages.find(m => m.threadId === thread.id)!.seq);
    expect(first.messages.find(m => m.threadId === thread.id)!.unreadSeq).toBe(attention);
    await f.orchestrator.permission(agent.id);
    expect((await f.state()).threads.find(t => t.id === thread.id)!.attentionUnreadSeq).toBe(attention);
    agent.pendingPermissions = []; agent.status = "error";
    await f.orchestrator.finished({ agent: { id: agent.id } as never, turnId: "t1", outcome: { kind: "failed", error: { message: "执行失败" } } });
    const failed = await f.state(); const t = failed.threads.find(t => t.id === thread.id)!;
    expect(t.status).toBe("error"); expect(t.attentionUnreadSeq).toBeGreaterThan(attention);
    expect(failed.messages.find(m => m.threadId === thread.id)!.unreadSeq).toBe(t.attentionUnreadSeq);
  });

  it("旧快照合并回合将正文写入最后一条引用，不误放到首条", async () => {
    const f = await fixture(); await f.send("甲"); await f.send("乙");
    const state = await f.state(); const jobs = state.room.meta?.groupRuntime;
    if (!jobs || typeof jobs !== "object" || !("jobs" in jobs) || !Array.isArray(jobs.jobs)) throw new Error("缺少任务");
    const prompts: string[] = [];
    await f.store.mutate(f.roomId, s => {
      const runtime = s.room.meta?.groupRuntime;
      if (!runtime || typeof runtime !== "object" || !("jobs" in runtime) || !Array.isArray(runtime.jobs)) throw new Error("缺少任务");
      for (const job of runtime.jobs) { job.sent = true; prompts.push(job.prompt); }
    });
    const a = f.lead(); a.status = "idle";
    a.entries = [...prompts.map(text => ({ turnId: "merged", item: { type: "user_message", text } })), { turnId: "merged", item: { type: "assistant_message", text: "乙的答案" } }];
    await f.orchestrator.finished({ agent: { id: a.id } as never, turnId: "merged", outcome: { kind: "completed" } });
    const result = await f.state(); const users = result.messages.filter(m => m.kind === "user");
    const replies = result.messages.filter(m => m.kind === "bot");
    expect(replies.map(m => [m.replyToMessageId, m.text, m.pending])).toEqual([[users[0]!.id, "已由最新回合统一响应。", false], [users[1]!.id, "乙的答案", false]]);
  });

  it("无占位但有匹配任务时恢复最终回复及未读水位", async () => {
    const f = await fixture(); await f.send("恢复结果");
    const user = (await f.state()).messages.find(m => m.kind === "user")!;
    await f.store.mutate(f.roomId, s => { s.messages = s.messages.filter(m => !m.pending); });
    await f.complete("真实回复");
    const s = await f.state(); const reply = s.messages.find(m => m.kind === "bot")!;
    expect(reply).toMatchObject({ text: "真实回复", pending: false, replyToMessageId: user.id });
    expect(reply.unreadSeq).toBeGreaterThan(reply.seq);
  });

  it("连续三条独立完成，正文与源消息精确对应，重试不重复", async () => {
    const f = await fixture();
    for (const text of ["K620-A", "K620-B", "K620-C"]) await f.orchestrator.send({ roomId: f.roomId, text, clientMessageId: text });
    await f.orchestrator.idle();
    await f.orchestrator.send({ roomId: f.roomId, text: "K620-A", clientMessageId: "K620-A" });
    expect(f.sends).toHaveLength(1);
    for (const [index, text] of ["K620-A", "K620-B", "K620-C"].entries()) {
      expect(f.sends).toHaveLength(index + 1);
      expect(f.sends[index]).toContain(text);
      await f.complete(`答案 ${text}`);
    }
    const s = await f.state(); const users = s.messages.filter(m => m.kind === "user");
    expect(s.messages.filter(m => m.kind === "bot").map(m => [m.replyToMessageId, m.text, m.pending])).toEqual(users.map(m => [m.id, `答案 ${m.text}`, false]));
    expect(s.room.meta?.groupRuntime).toMatchObject({ jobs: [] });
  });

  it("摘要首轮注入、排队与后续轮次去重，Library 仅注入新增内容", async () => {
    const f = await fixture();
    await f.store.mutate(f.roomId, s => { s.room.rollingSummary = "前文摘要"; s.library.push({ id: "old", roomId: f.roomId, kind: "doc", title: "旧文档", pathOrUrl: "old.md", previewSnippet: "", authorBotId: "lead", sourceMessageId: null, sourceThreadId: null, createdAt: new Date().toISOString() }); });
    await Promise.all([f.orchestrator.send({ roomId: f.roomId, text: "甲" }), f.orchestrator.send({ roomId: f.roomId, text: "乙" })]); await f.orchestrator.idle();
    expect(f.sends[0]).toContain("群滚动摘要：\n前文摘要"); expect(f.sends[0]).toContain("old.md");
    await f.complete("甲的答复");
    expect(f.sends[1]).not.toContain("群滚动摘要："); expect(f.sends[1]).not.toContain("old.md");
    await f.store.mutate(f.roomId, s => { s.library.push({ ...s.library[0]!, id: "new", title: "新文档", pathOrUrl: "new.md" }); });
    await f.complete("乙的答复"); await f.send("丙"); expect(f.sends[2]).toContain("new.md"); expect(f.sends[2]).not.toContain("old.md");
    const member = (await f.state()).room.members[0]!; expect(member.summarySyncedForAgentId).toBe(member.agentId); expect(member.lastSyncedLibraryCount).toBe(2);
    await f.complete("丙的答复"); await f.send("丁"); expect(f.sends[3]).not.toContain("Library 引用：");
  });

  it("更换 agent 后重新同步，新邀请成员遵守摘要可见权限", async () => {
    const f = await fixture(); await f.store.mutate(f.roomId, s => { s.room.rollingSummary = "最新摘要"; }); await f.send("甲");
    await f.orchestrator.stopMainTurn({ roomId: f.roomId });
    f.lead().status = "idle";
    await f.store.mutate(f.roomId, s => { s.room.rollingSummary = "旧历史未见的最新摘要"; });
    const fork = vi.spyOn(sessionModel, "forkChatWithModel").mockImplementation(async (_host, _relay, _bridge, _input, options) => {
      const agentId = options!.agentId!;
      f.agents.set(agentId, { id: agentId, labels: { [BOT_LABEL]: "lead", [ROOM_ID_LABEL]: f.roomId, [ROOM_ROLE_LABEL]: "main" }, status: "idle", pendingPermissions: [], archivedAt: null, entries: [] });
      return { agentId, title: "分叉会话", itemCount: 2 };
    });
    const forked = await f.orchestrator.setMemberModel({ roomId: f.roomId, botId: "lead", modelOverride: { provider: "codex", model: "gpt-5" } });
    expect(forked.mode).toBe("forked");
    expect(fork.mock.calls[0]![3].prompt).toContain("群滚动摘要：\n旧历史未见的最新摘要");
    const member = (await f.state()).room.members.find(m => m.botId === "lead")!;
    expect(member.summarySyncedForAgentId).toBe(member.agentId);
    await f.send("乙"); expect(f.sends.at(-1)).not.toContain("群滚动摘要：");
    await f.orchestrator.invite({ roomId: f.roomId, botIds: ["qa"], syncSummary: true });
    await f.send("邀请发言", ["qa"]); expect(f.sends.at(-1)).toContain("群滚动摘要：\n旧历史未见的最新摘要");
    await f.store.mutate(f.roomId, s => { s.room.members.find(m => m.botId === "dev")!.canReadPriorSummary = false; });
    await f.send("无权限发言", ["dev"]); expect(f.sends.at(-1)).not.toContain("群滚动摘要：");
  });

  it("1v1 输出纯净摘要与消息数，保留旧草稿字段", async () => {
    const f = await fixture(); await f.send("用户正文");
    const result = await f.orchestrator.handoffSummary({ roomId: f.roomId, targetBotId: "lead" });
    expect(result.summaryText).toBe("用户：用户正文"); expect(result.messageCount).toBe(2);
    expect(result.roomName).toBe("验证群"); expect(result.draftText).toContain("来自协作群「验证群」的上下文（可编辑）：");
    await expect(f.orchestrator.handoffSummary({ roomId: f.roomId, targetBotId: "outside" })).rejects.toThrow("目标不在本群");
  });
});
