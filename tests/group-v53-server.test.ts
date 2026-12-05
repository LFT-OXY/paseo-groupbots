import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { GroupStore } from "../server/group-store";
import { GroupOrchestrator } from "../server/group-orchestrator";
import { startChat } from "../server/chats";
import * as files from "../server/files";
import * as sessionModel from "../server/session-model";
import type { Relay } from "../server/relay";
import { BOT_LABEL } from "../shared/bot";
import { GroupRoomSchema, GroupThreadSchema, ROOM_ID_LABEL, ROOM_ROLE_LABEL, type GroupRoomSummary } from "../shared/group-room";
import { fakeHost, makeBot, NOW } from "./helpers";

vi.mock("../server/chats", () => ({ startChat: vi.fn() }));
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function barrier() {
  // 项目编译目标 ES2023 尚不支持 Promise.withResolvers。
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function fixture() {
  const temporary = await mkdtemp(join(await realpath(tmpdir()), "groups-v53-"));
  const root = join(temporary, "group-rooms");
  const store = new GroupStore(root);
  const host = fakeHost([
    makeBot({ id: "bot-lead", name: "产品总管" }),
    makeBot({ id: "bot-dev", name: "开发专家" }),
    makeBot({ id: "bot-qa", name: "测试专家" }),
  ]);
  type Agent = { id: string; labels: Record<string, string>; status: string; archivedAt: string | null; pendingPermissions: { id: string }[] };
  const agents = new Map<string, Agent>();
  type AgentRef = {
    refresh: Mock<() => Promise<{ agent: Agent } | null>>;
    reload: Mock<() => Promise<void>>;
    archive: Mock<() => Promise<void>>;
    respondToPermission: Mock<() => Promise<void>>;
    send: Mock<() => Promise<void>>;
    timeline: { refetch: Mock<() => Promise<{ entries: never[]; hasOlder: boolean; error: null }>> };
  };
  const refs = new Map<string, AgentRef>();
  function makeRef(id: string): AgentRef {
    return {
      refresh: vi.fn(async () => agents.has(id) ? { agent: agents.get(id)! } : null),
      reload: vi.fn(async () => {}),
      archive: vi.fn(async () => { const agent = agents.get(id); if (agent) agent.archivedAt = NOW; }),
      respondToPermission: vi.fn(async () => {}),
      send: vi.fn(async () => {}),
      timeline: { refetch: vi.fn(async () => ({ entries: [], hasOlder: false, error: null })) },
    };
  }
  function ref(id: string) {
    let value = refs.get(id);
    if (!value) refs.set(id, value = makeRef(id));
    return value;
  }
  host.attach({ agents: { ref, list: vi.fn(async () => ({ entries: [] })) } } as never);
  const start = vi.mocked(startChat);
  start.mockImplementation(async (_host, _relay, bot, input) => {
    const id = input.agentId!;
    agents.set(id, { id, labels: { [BOT_LABEL]: bot.id, ...input.labels }, status: "running", archivedAt: null, pendingPermissions: [] });
    return id;
  });
  const orchestrator = new GroupOrchestrator(host, {} as Relay, store, { pendingIds: async () => [] });
  const { snapshot } = await orchestrator.create({ name: "项目", memberBotIds: ["bot-lead", "bot-dev"], primaryBotId: "bot-lead" });
  const roomId = snapshot.room.id;
  cleanup.push(async () => { await orchestrator.stop(); await rm(temporary, { recursive: true, force: true }); });
  return { temporary, root, store, host, agents, ref, start, orchestrator, roomId };
}

function room(id: string) {
  return GroupRoomSchema.parse({ id, name: id, createdAt: NOW, updatedAt: NOW });
}

describe("v5.3 群聊系统提示与永久删除", () => {
  it("主控、邀请、移除、休眠与唤醒提示落盘使用可读名称", async () => {
    const f = await fixture();
    await f.orchestrator.update({ roomId: f.roomId, primaryBotId: "bot-dev" });
    await f.orchestrator.invite({ roomId: f.roomId, botIds: ["bot-qa"], syncSummary: true });
    await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "bot-dev", status: "sleeping" } });
    await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "bot-dev", status: "active" } });
    await f.orchestrator.removeMember({ roomId: f.roomId, botId: "bot-qa" });
    const messages = (await new GroupStore(f.root).get(f.roomId))!.messages.filter(message => message.kind === "system").map(message => message.text);
    expect(messages).toEqual([
      "主控人已切换为 开发专家",
      "已邀请 测试专家，前文摘要将在首次响应时同步",
      "已休眠 开发专家",
      "已唤醒 开发专家",
      "已移除 测试专家",
    ]);
  });

  it("Bot 已不在配置中时系统提示回退 ID；移出成员提示回退「已删除的 Bot」（v6.5 P2-3）", async () => {
    const f = await fixture();
    const values = await f.host.values();
    if (!values) throw new Error("测试配置未初始化");
    values.bots = [];
    await f.orchestrator.update({ roomId: f.roomId, primaryBotId: "bot-dev", memberStatus: { botId: "bot-dev", status: "sleeping" } });
    await f.orchestrator.removeMember({ roomId: f.roomId, botId: "bot-dev" });
    expect((await f.store.get(f.roomId))!.messages.map(message => message.text)).toEqual([
      "主控人已切换为 bot-dev", "已休眠 bot-dev", "已移除 已删除的 Bot",
    ]);
  });

  it("真实递归删除目录与索引记录，保留其他群并支持重复删除", async () => {
    const f = await fixture();
    await f.store.create(room("room-other"));
    await mkdir(join(f.root, f.roomId, "nested"));
    await writeFile(join(f.root, f.roomId, "nested", "artifact.txt"), "群产出物");
    await f.store.markDeleting(f.roomId, []);
    await f.store.markRemoving(f.roomId, []);
    expect(await f.store.delete(f.roomId)).toBe(true);
    await expect(lstat(join(f.root, f.roomId))).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.parse(await readFile(join(f.root, "index.json"), "utf8")).map((entry: { id: string }) => entry.id)).toEqual(["room-other"]);
    const reopened = new GroupStore(f.root);
    expect(await reopened.get(f.roomId)).toBeNull();
    expect((await reopened.list(true)).map(entry => entry.id)).toEqual(["room-other"]);
    expect(await reopened.delete(f.roomId)).toBe(false);
  });

  it("索引原子提交失败时不删除目录，恢复已提交删除的残留目录时不复活", async () => {
    const f = await fixture();
    await f.store.markDeleting(f.roomId, []);
    await f.store.markRemoving(f.roomId, []);
    const original = files.atomicWrite;
    const writing = vi.spyOn(files, "atomicWrite").mockImplementation(async (path, content) => {
      if (path === join(f.root, "index.json")) throw new Error("索引提交失败");
      return original(path, content);
    });
    await expect(f.store.delete(f.roomId)).rejects.toThrow("索引提交失败");
    expect((await lstat(join(f.root, f.roomId))).isDirectory()).toBe(true);
    writing.mockRestore();
    await writeFile(join(f.root, "index.json"), "[]");
    expect(await new GroupStore(f.root).list(true)).toEqual([]);
    await expect(lstat(join(f.root, f.roomId))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("删除在群锁内等待正在提交的修改，不丢失其他群索引", async () => {
    const f = await fixture();
    await f.store.create(room("room-other"));
    const entered = barrier();
    const held = barrier();
    const mutation = f.store.mutate(f.roomId, async snapshot => {
      entered.release();
      await held.promise;
      snapshot.room.name = "删除前提交";
    });
    await entered.promise;
    let deleted = false;
    const deletion = f.orchestrator.deleteRoom(f.roomId).then(() => { deleted = true; });
    try {
      await f.store.mutate("room-other", snapshot => { snapshot.room.name = "仍可独立修改"; });
      expect(deleted).toBe(false);
    } finally {
      held.release();
    }
    await mutation;
    await deletion;
    expect(await f.store.get(f.roomId)).toBeNull();
    expect((await f.store.get("room-other"))!.room.name).toBe("仍可独立修改");
  });

  it.each(["../outside", "room-../outside", "/room-outside", "room-outside\\nested", "room-one\u0000", ""])("删除拒绝路径穿越 %j", async id => {
    const f = await fixture();
    await expect(f.store.delete(id)).rejects.toThrow();
    await expect(f.orchestrator.deleteRoom(id)).rejects.toThrow();
    expect(await f.store.get(f.roomId)).not.toBeNull();
  });

  it("删除拒绝符号链接群目录且不触及链接目标", async () => {
    const f = await fixture();
    const outside = join(f.temporary, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "keep.txt"), "保留");
    await symlink(outside, join(f.root, "room-link"), "dir");
    await expect(f.store.delete("room-link")).rejects.toThrow();
    expect(await readFile(join(outside, "keep.txt"), "utf8")).toBe("保留");
  });

  it("去重停止并归档成员与历史线程 Agent，确认不存在的中止错误可忽略", async () => {
    const f = await fixture();
    const addAgent = (id: string, patch: Partial<{ status: string; archivedAt: string | null; pendingPermissions: { id: string }[] }> = {}) => {
      f.agents.set(id, { id, labels: { [BOT_LABEL]: "bot-lead", [ROOM_ID_LABEL]: f.roomId, [ROOM_ROLE_LABEL]: "main" }, status: "running", archivedAt: null, pendingPermissions: [], ...patch });
    };
    addAgent("main");
    addAgent("permission", { pendingPermissions: [{ id: "ask" }] });
    addAgent("historical", { status: "idle" });
    addAgent("archived", { archivedAt: NOW });
    f.ref("main").reload.mockRejectedValueOnce(new Error("agent not found"));
    await f.store.mutate(f.roomId, snapshot => {
      snapshot.room.members[0]!.agentId = "main";
      snapshot.room.members[1]!.agentId = "permission";
      for (const [index, agentId] of ["main", "permission", "historical", "archived", "missing"].entries()) {
        snapshot.threads.push(GroupThreadSchema.parse({ id: `thread-${index}`, roomId: f.roomId, targetBotId: "bot-dev", agentId, title: "工作线程", brief: "执行", createdAt: NOW, updatedAt: NOW, status: "finished", endedAt: NOW }));
      }
    });
    await f.orchestrator.deleteRoom(f.roomId);
    expect(f.ref("main").reload).toHaveBeenCalledTimes(1);
    expect(f.ref("main").archive).toHaveBeenCalledTimes(1);
    expect(f.ref("permission").respondToPermission).toHaveBeenCalledWith({ requestId: "ask", response: { behavior: "deny", interrupt: true, message: "协作群已永久删除。" } });
    expect(f.ref("permission").archive).toHaveBeenCalledTimes(1);
    expect(f.ref("historical").archive).toHaveBeenCalledTimes(1);
    expect(f.ref("historical").reload).not.toHaveBeenCalled();
    expect(f.ref("archived").archive).not.toHaveBeenCalled();
    expect(f.ref("missing").archive).not.toHaveBeenCalled();
    expect(await f.store.get(f.roomId)).toBeNull();
    await f.orchestrator.deleteRoom(f.roomId);
    expect(f.ref("main").archive).toHaveBeenCalledTimes(1);
  });

  it("删除等待在途 Agent 创建完成再归档，不停止其他群且晚到轮询不会复活", async () => {
    const f = await fixture();
    const entered = barrier();
    const held = barrier();
    const original = f.start.getMockImplementation()!;
    f.start.mockImplementation(async (...args) => {
      if (args[3].labels?.[ROOM_ID_LABEL] === f.roomId) {
        entered.release();
        await held.promise;
      }
      return original(...args);
    });
    await f.orchestrator.send({ roomId: f.roomId, text: "先创建再删除" });
    await entered.promise;
    const agentId = (await f.store.get(f.roomId))!.room.members[0]!.agentId!;
    let deleted = false;
    const deletion = f.orchestrator.deleteRoom(f.roomId).then(() => { deleted = true; });
    try {
      const other = await f.orchestrator.create({ name: "其他群", memberBotIds: ["bot-qa"], primaryBotId: "bot-qa" });
      await f.orchestrator.send({ roomId: other.snapshot.room.id, text: "其他群继续工作" });
      expect(deleted).toBe(false);
    } finally {
      held.release();
    }
    await deletion;
    await f.orchestrator.idle();
    expect(f.ref(agentId).archive).toHaveBeenCalledTimes(1);
    const calls = f.start.mock.calls.length;
    const staleList = vi.spyOn(f.store, "list").mockResolvedValueOnce([{ id: f.roomId } as GroupRoomSummary]);
    await f.orchestrator.refresh();
    staleList.mockRestore();
    await f.orchestrator.finished({ agent: { id: agentId } as never, turnId: "late", outcome: { kind: "completed" } });
    await f.orchestrator.permission(agentId);
    await f.orchestrator.idle();
    expect(f.start).toHaveBeenCalledTimes(calls);
    expect(await f.orchestrator.get({ roomId: f.roomId })).toEqual({ snapshot: null });
    expect((await new GroupStore(f.root).list(true))).toHaveLength(1);
    await expect(lstat(join(f.root, f.roomId))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("归档瞬时失败保留群与删除标记，跨实例拒绝写入且可重试", async () => {
    const f = await fixture();
    f.agents.set("main", { id: "main", labels: {}, status: "idle", archivedAt: null, pendingPermissions: [] });
    await f.store.mutate(f.roomId, s => { s.room.members[0]!.agentId = "main"; });
    f.ref("main").archive.mockRejectedValueOnce(new Error("network unavailable"));
    await expect(f.orchestrator.deleteRoom(f.roomId)).rejects.toThrow("network unavailable");
    expect(JSON.parse(await readFile(join(f.root, ".deleting", `${f.roomId}.json`), "utf8"))).toMatchObject({ phase: "archiving", agentIds: ["main"] });
    expect(await f.store.get(f.roomId)).not.toBeNull();
    const reopened = new GroupOrchestrator(f.host, {} as Relay, new GroupStore(f.root), { pendingIds: async () => [] });
    await expect(reopened.send({ roomId: f.roomId, text: "不能误报派发成功" })).rejects.toThrow("正在删除");
    await expect(reopened.invite({ roomId: f.roomId, botIds: ["bot-qa"], syncSummary: true })).rejects.toThrow("正在删除");
    await expect(reopened.update({ roomId: f.roomId, primaryBotId: "bot-dev" })).rejects.toThrow("正在删除");
    await expect(reopened.setMemberModel({ roomId: f.roomId, botId: "bot-lead", modelOverride: null })).rejects.toThrow("正在删除");
    await reopened.deleteRoom(f.roomId);
    expect(await f.store.get(f.roomId)).toBeNull();
    expect(f.ref("main").archive).toHaveBeenCalledTimes(2);
    await reopened.stop();
  });

  it("归档尚未完成时同实例所有群写入入口拒绝", async () => {
    const f = await fixture();
    const entered = barrier();
    const held = barrier();
    f.agents.set("main", { id: "main", labels: {}, status: "idle", archivedAt: null, pendingPermissions: [] });
    await f.store.mutate(f.roomId, s => { s.room.members[0]!.agentId = "main"; });
    f.ref("main").archive.mockImplementationOnce(async () => { entered.release(); await held.promise; });
    const deletion = f.orchestrator.deleteRoom(f.roomId);
    await entered.promise;
    try {
      await expect(f.orchestrator.send({ roomId: f.roomId, text: "不能派发" })).rejects.toThrow("正在删除");
      await expect(f.orchestrator.invite({ roomId: f.roomId, botIds: ["bot-qa"], syncSummary: false })).rejects.toThrow("正在删除");
      await expect(f.orchestrator.update({ roomId: f.roomId, name: "不能改名" })).rejects.toThrow("正在删除");
      await expect(f.orchestrator.removeMember({ roomId: f.roomId, botId: "bot-dev" })).rejects.toThrow("正在删除");
      await expect(f.orchestrator.threadStop({ roomId: f.roomId, threadId: "thread-one" })).rejects.toThrow("正在删除");
    } finally { held.release(); }
    await deletion;
  });

  it("移除曾执行任务的成员后重开仍归档其历史主线", async () => {
    const f = await fixture();
    f.agents.set("retired", { id: "retired", labels: {}, status: "idle", archivedAt: null, pendingPermissions: [] });
    await f.store.mutate(f.roomId, s => { s.room.members[1]!.agentId = "retired"; });
    await f.orchestrator.removeMember({ roomId: f.roomId, botId: "bot-dev" });
    const reopened = new GroupOrchestrator(f.host, {} as Relay, new GroupStore(f.root), { pendingIds: async () => [] });
    await reopened.deleteRoom(f.roomId);
    expect(f.ref("retired").archive).toHaveBeenCalledTimes(1);
    await reopened.stop();
  });
  it("删除等待在途跨服务商换模型登记新 Agent 后归档新旧主线", async () => {
    const f = await fixture();
    const entered = barrier();
    const held = barrier();
    const labels = { [BOT_LABEL]: "bot-lead", [ROOM_ID_LABEL]: f.roomId, [ROOM_ROLE_LABEL]: "main" };
    f.agents.set("old-main", { id: "old-main", labels, status: "idle", archivedAt: null, pendingPermissions: [] });
    await f.store.mutate(f.roomId, s => { s.room.members[0]!.agentId = "old-main"; });
    vi.spyOn(sessionModel, "forkChatWithModel").mockImplementationOnce(async () => {
      entered.release();
      await held.promise;
      f.agents.set("new-main", { id: "new-main", labels, status: "running", archivedAt: null, pendingPermissions: [] });
      return { agentId: "new-main" } as never;
    });
    const orchestrator = new GroupOrchestrator(f.host, {} as Relay, f.store, { pendingIds: async () => [] }, {} as never);
    const changing = orchestrator.setMemberModel({ roomId: f.roomId, botId: "bot-lead", modelOverride: { provider: "codex" } });
    await entered.promise;
    const deleting = orchestrator.deleteRoom(f.roomId);
    held.release();
    await changing;
    await deleting;
    expect(f.ref("old-main").archive).toHaveBeenCalledTimes(1);
    expect(f.ref("new-main").reload).toHaveBeenCalledTimes(1);
    expect(f.ref("new-main").archive).toHaveBeenCalledTimes(1);
    expect(await f.store.get(f.roomId)).toBeNull();
    await orchestrator.stop();
  });


  it("运行中正文增量更新同一 pending，旧回合不串入新回复", async () => {
    const f = await fixture();
    await f.orchestrator.send({ roomId: f.roomId, text: "生成卡片" });
    await f.orchestrator.idle();
    const initial = (await f.store.get(f.roomId))!;
    const pending = initial.messages.find(m => m.pending)!;
    const state = initial.room.meta!.groupRuntime as { jobs: { prompt: string; agentId: string }[] };
    const job = state.jobs[0]!;
    let body = "正文\n```ui\n{";
    let prompt = "旧任务输入";
    f.ref(job.agentId).timeline.refetch.mockImplementation(async () => ({ entries: [
      { turnId: "stream-turn", item: { type: "user_message", text: prompt } },
      { turnId: "stream-turn", item: { type: "assistant_message", text: body } },
    ], hasOlder: false, error: null }) as never);
    await f.orchestrator.get({ roomId: f.roomId });
    expect((await f.store.get(f.roomId))!.messages.find(m => m.id === pending.id)!.text).toBe("");
    prompt = job.prompt;
    await f.orchestrator.get({ roomId: f.roomId });
    expect((await f.store.get(f.roomId))!.messages.find(m => m.id === pending.id)).toMatchObject({ text: body, pending: true });
    body += '"type":"card"}\n```';
    const streamed = await f.orchestrator.get({ roomId: f.roomId });
    expect(streamed.snapshot!.messages.filter(m => m.id === pending.id)).toEqual([expect.objectContaining({ text: body, pending: true })]);
    f.agents.get(job.agentId)!.status = "idle";
    const finished = await f.orchestrator.get({ roomId: f.roomId });
    expect(finished.snapshot!.messages.find(m => m.id === pending.id)).toMatchObject({ text: body, pending: false });
  });
});
