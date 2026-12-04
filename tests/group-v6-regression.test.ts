import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startChat } from "../server/chats";
import { GroupOrchestrator } from "../server/group-orchestrator";
import { GroupStore } from "../server/group-store";
import { InteractionStore } from "../server/interactions";
import type { Relay } from "../server/relay";
import { BOT_LABEL, type BotGroup } from "../shared/bot";
import { fakeHost, makeBot } from "./helpers";

vi.mock("../server/chats", () => ({ startChat: vi.fn() }));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

// 移植独立 QA 的真实磁盘夹具；只替换宿主 Agent，不依赖评审目录或历史编排器。
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "groups-v6-regression-")));
  const bots = [
    makeBot({ id: "pm", name: "产品总管", title: "需求分析与PRD定稿" }),
    makeBot({ id: "tech", name: "技术总管", title: "架构设计与研发调度" }),
    makeBot({ id: "be", name: "后端工程师", title: "服务端与状态机开发" }),
    makeBot({ id: "fe", name: "前端工程师", title: "界面交互与状态条实现" }),
    makeBot({ id: "qa", name: "审查与测试员", title: "代码审查与回归验收" }),
  ];
  const at = "2026-12-04T00:00:00.000Z";
  const groups: BotGroup[] = [
    { id: "team-prod", name: "产品组", logo: null, leadId: "pm", memberIds: ["pm"], instructions: "", createdAt: at, updatedAt: at },
    { id: "team-dev", name: "全栈研发组", logo: null, leadId: "tech", memberIds: ["tech", "be", "fe", "qa"], instructions: "", createdAt: at, updatedAt: at },
  ];
  const host = fakeHost(bots);
  (await host.values())!.groups = groups;

  type Entry = { turnId: string; item: { type: string; text?: string; name?: string } };
  type Agent = {
    id: string;
    labels: Record<string, string>;
    title: string;
    status: string;
    provider?: string;
    pendingPermissions: { id: string }[];
    archivedAt: string | null;
    entries: Entry[];
  };
  const agents = new Map<string, Agent>();
  const sends: { id: string; text: string; options: unknown }[] = [];
  const reload = vi.fn(async (id: string) => { agents.get(id)!.status = "idle"; });
  const archive = vi.fn(async (id: string) => { agents.get(id)!.archivedAt = at; });
  const ref = (id: string) => ({
    address: { serverId: "local-daemon" },
    refresh: vi.fn(async () => (agents.has(id) ? { agent: agents.get(id)! } : null)),
    send: vi.fn(async (text: string, options: unknown) => {
      sends.push({ id, text, options });
      const agent = agents.get(id)!;
      agent.status = "running";
      agent.entries = [{ turnId: `turn-${sends.length}`, item: { type: "user_message", text } }];
    }),
    reload: vi.fn(async () => reload(id)),
    archive: vi.fn(async () => archive(id)),
    respondToPermission: vi.fn(async () => { agents.get(id)!.pendingPermissions = []; }),
    timeline: {
      append: vi.fn(async () => {}),
      refetch: vi.fn(async () => ({ entries: agents.get(id)?.entries ?? [], hasOlder: false, startCursor: { index: 0 }, error: null })),
    },
  });
  host.attach({
    agents: { ref, list: vi.fn(async () => ({ entries: [] })) },
    workspaces: { list: vi.fn(async () => ({ entries: [] })), create: vi.fn(async () => ({ agents: { create: vi.fn() } })) },
    projects: { list: vi.fn(async () => ({ projects: [{ projectId: "p", projectRootPath: root }] })) },
    providers: { snapshot: vi.fn(async () => ({ entries: [{ provider: "claude", defaultModeId: "default", models: [{ id: "sonnet-4", isDefault: true }] }] })) },
  } as never);
  const start = vi.mocked(startChat);
  start.mockImplementation(async (_host, _relay, bot, input) => {
    const id = input.agentId!;
    agents.set(id, {
      id, labels: { [BOT_LABEL]: bot.id, ...input.labels }, title: input.title,
      status: "running", provider: bot.provider, pendingPermissions: [], archivedAt: null,
      entries: [{ turnId: "t1", item: { type: "user_message", text: input.prompt } }],
    });
    return id;
  });

  const store = new GroupStore(root);
  const interactionStore = new InteractionStore(() => join(root, "interactions"));
  const relay = { mountTools: vi.fn(async () => null), mountApps: vi.fn(async () => null) } as unknown as Relay;
  const orchestrator = new GroupOrchestrator(host, relay, store, interactionStore);
  const instances = [orchestrator];
  const { snapshot } = await orchestrator.create({ name: "v6回归群", memberBotIds: bots.map(bot => bot.id), primaryBotId: "pm" });
  const roomId = snapshot.room.id;
  cleanup.push(async () => {
    for (const instance of instances) await instance.stop();
    await rm(root, { recursive: true, force: true });
  });

  async function finish(
    agentId: string, text: string, turnId?: string,
    kind: "completed" | "failed" | "canceled" = "completed", errorMessage = "执行异常",
    instance = orchestrator,
  ) {
    const agent = agents.get(agentId)!;
    const id = turnId ?? agent.entries[0]?.turnId ?? "t1";
    const prompt = agent.entries[0]?.item.text ?? "";
    agent.status = kind === "failed" ? "error" : "idle";
    agent.entries = [
      { turnId: id, item: { type: "user_message", text: prompt } },
      { turnId: id, item: { type: "assistant_message", text } },
    ];
    await instance.finished({
      agent: { id: agentId } as never, turnId: id,
      outcome: kind === "failed" ? { kind, error: { message: errorMessage } } : kind === "canceled" ? { kind, reason: "取消" } : { kind },
    });
    await instance.idle();
  }
  async function send(text: string) {
    const result = await orchestrator.send({ roomId, text });
    await orchestrator.idle();
    return result;
  }
  async function restart(refresh = true) {
    const instance = new GroupOrchestrator(host, relay, new GroupStore(root), interactionStore);
    instances.push(instance);
    if (refresh) { await instance.refresh(); await instance.idle(); }
    return instance;
  }
  await send("开始");
  const pm = (await store.get(roomId))!.room.members.find(member => member.botId === "pm")!.agentId!;
  await finish(pm, "已启动");
  const delegate = (botId: string, agentId: string, bot: string, title: string) =>
    orchestrator.delegateThread({ botId, agentId }, { bot, title, brief: title });
  const rootThread = (bot: string) => delegate("pm", pm, bot, bot);
  const pause = (autoRelayPaused: boolean) => orchestrator.update({ roomId, autoRelayPaused });
  const stop = (threadId: string) => orchestrator.threadStop({ roomId, threadId });
  const wake = (agentId: string) => sends.filter(send => send.id === agentId);
  const promptsFor = (botId: string) => [
    ...start.mock.calls.filter(call => call[2].id === botId).map(call => call[3].prompt),
    ...sends.filter(send => agents.get(send.id)?.labels[BOT_LABEL] === botId).map(send => send.text),
  ];
  return { root, host, relay, store, orchestrator, agents, sends, start, roomId, finish, send, restart, pm, delegate, rootThread, pause, stop, wake, reload, archive, promptsFor };
}

/** 保留旧运行态证据，仅移除 v6 新增的线程/批次字段，再从磁盘重新读取。 */
async function persistLegacySnapshot(f: { root: string; roomId: string; orchestrator: GroupOrchestrator }) {
  await f.orchestrator.stop();
  const roomPath = join(f.root, f.roomId, "room.json");
  const threadsPath = join(f.root, f.roomId, "threads.json");
  const room = JSON.parse(await readFile(roomPath, "utf8"));
  const threads = JSON.parse(await readFile(threadsPath, "utf8")) as Record<string, unknown>[];
  delete room.autonomyMode;
  delete room.autoRelayPaused;
  const runtime = room.meta.groupRuntime;
  for (const field of ["activeBatches", "dispatchedBatches", "batchRounds", "parentContinuations", "pendingLegacyThreads"]) delete runtime[field];
  for (const job of runtime.jobs) delete job.kind;
  for (const thread of threads) {
    for (const field of ["requesterAgentId", "parentThreadId", "batchId", "relayRound"]) delete thread[field];
  }
  await writeFile(roomPath, JSON.stringify(room));
  await writeFile(threadsPath, JSON.stringify(threads));
}

describe("v6 服务端独立验收反例回归", () => {
  it("并发失败事件只交付一份包含全部错误的批次回执", async () => {
    const f = await fixture();
    const a = await f.rootThread("be"), b = await f.rootThread("fe");
    await Promise.all([f.finish(a.agentId, "", "t1", "failed", "错误甲"), f.finish(b.agentId, "", "t1", "failed", "错误乙")]);
    expect(f.wake(f.pm)).toHaveLength(1);
    expect(f.wake(f.pm)[0]!.text).toMatch(/错误甲[\s\S]*错误乙/);
    const resumed = await f.restart();
    await resumed.refresh(); await resumed.idle();
    expect(f.wake(f.pm)).toHaveLength(1);
  });

  it("部分成功且最后一个成员被手停时汇聚一次", async () => {
    const f = await fixture();
    const a = await f.rootThread("be"), b = await f.rootThread("fe");
    await f.finish(a.agentId, "甲已完成");
    await f.stop(b.id); await f.orchestrator.idle();
    expect(f.wake(f.pm)).toHaveLength(1);
    expect(f.wake(f.pm)[0]!.text).toMatch(/甲已完成[\s\S]*已取消/);
  });

  it("已结束首回合但仍等待子任务的父线程可停止，恢复扫描不得复活", async () => {
    const f = await fixture();
    const p = await f.rootThread("tech"), c = await f.delegate("tech", p.agentId, "be", "实现");
    await f.finish(p.agentId, "等待交付");
    expect((await f.stop(p.id)).thread.status).toBe("canceled");
    await f.finish(c.agentId, "交付完成");
    await f.restart();
    expect(f.wake(p.agentId)).toHaveLength(0);
    expect((await f.store.get(f.roomId))!.threads.find(thread => thread.id === p.id)!.status).toBe("canceled");
  });

  it("全部子任务取消不唤醒父线程，但已结束的父批仍向主线收口一次", async () => {
    const f = await fixture();
    const p = await f.rootThread("tech"), c = await f.delegate("tech", p.agentId, "be", "实现");
    await f.finish(p.agentId, "原有结论");
    await f.stop(c.id); await f.orchestrator.idle();
    await f.restart();
    expect(f.wake(p.agentId)).toHaveLength(0);
    expect(f.wake(f.pm)).toHaveLength(1);
    expect(f.wake(f.pm)[0]!.text).toContain("原有结论");
  });

  it("暂停前落盘的主线回执不能越过暂停，同链恢复只送一次", async () => {
    const f = await fixture();
    const c = await f.rootThread("be");
    await f.orchestrator.stop();
    await f.finish(c.agentId, "READY-OLD");
    await f.pause(true);
    const resumed = await f.restart();
    expect(f.wake(f.pm)).toHaveLength(0);
    await resumed.update({ roomId: f.roomId, autoRelayPaused: false }); await resumed.idle();
    await resumed.refresh(); await resumed.idle();
    await resumed.update({ roomId: f.roomId, autoRelayPaused: true });
    await resumed.update({ roomId: f.roomId, autoRelayPaused: false }); await resumed.idle();
    expect(f.wake(f.pm)).toHaveLength(1);
    expect(f.wake(f.pm)[0]!.text).toContain("READY-OLD");
  });

  it("已落盘父线程 outbox 暂停不丢弃，同链恢复只送一次", async () => {
    const f = await fixture();
    const p = await f.rootThread("tech"), c = await f.delegate("tech", p.agentId, "be", "实现");
    await f.finish(p.agentId, "等待");
    await f.orchestrator.stop(); await f.finish(c.agentId, "READY-PARENT"); await f.pause(true);
    const resumed = await f.restart();
    expect(f.wake(p.agentId)).toHaveLength(0);
    await resumed.update({ roomId: f.roomId, autoRelayPaused: false }); await resumed.idle();
    await resumed.refresh(); await resumed.idle();
    await resumed.update({ roomId: f.roomId, autoRelayPaused: true });
    await resumed.update({ roomId: f.roomId, autoRelayPaused: false }); await resumed.idle();
    expect(f.wake(p.agentId)).toHaveLength(1);
    expect(f.wake(p.agentId)[0]!.text).toContain("READY-PARENT");
  });

  it.each(["主线", "父线程"])("用户切链保留旧%s outbox，重启只送一次且新用户消息仍送达", async target => {
    const f = await fixture();
    const p = target === "父线程" ? await f.rootThread("tech") : null;
    const c = p ? await f.delegate("tech", p.agentId, "be", "实现") : await f.rootThread("be");
    if (p) await f.finish(p.agentId, "等待");
    await f.orchestrator.stop(); await f.finish(c.agentId, "OLD-CHAIN-SECRET"); await f.pause(true);
    await f.send("NEW-USER-TASK");
    const resumed = await f.restart();
    await resumed.refresh(); await resumed.idle();
    const receiptHeader = `委派工作线程「${c.title}」已结束：`;
    expect(f.sends.filter(send => send.text.includes(receiptHeader))).toHaveLength(1);
    if (!p) await f.finish(f.pm, "已收到旧批结果", undefined, "completed", undefined, resumed);
    expect(f.wake(f.pm).filter(send => send.text.includes("NEW-USER-TASK"))).toHaveLength(1);
    if (p) expect(f.wake(p.agentId)).toHaveLength(1);
    await resumed.refresh(); await resumed.idle();
    expect(f.sends.filter(send => send.text.includes(receiptHeader))).toHaveLength(1);
  });

  it("已落盘父续跑被用户明确取消后，重启也不得投递", async () => {
    const f = await fixture();
    const p = await f.rootThread("tech"), c = await f.delegate("tech", p.agentId, "be", "实现");
    await f.finish(p.agentId, "等待");
    await f.orchestrator.stop(); await f.finish(c.agentId, "旧续跑"); await f.pause(true);
    await f.stop(p.id);
    const resumed = await f.restart();
    await resumed.update({ roomId: f.roomId, autoRelayPaused: false }); await resumed.idle();
    expect(f.wake(p.agentId)).toHaveLength(0);
  });

  it("暂停期间先完工、后用户切链，尚未入队的旧批次自动回流一次", async () => {
    const f = await fixture();
    const c = await f.rootThread("be");
    await f.pause(true); await f.finish(c.agentId, "旧结果"); await f.send("新任务");
    await f.orchestrator.refresh(); await f.orchestrator.idle();
    expect(f.wake(f.pm).filter(send => send.text.includes("委派工作线程「be」已结束："))).toHaveLength(0);
    expect(f.wake(f.pm).filter(send => send.text.includes("新任务"))).toHaveLength(1);
    await f.finish(f.pm, "收到新消息");
    expect(f.wake(f.pm).filter(send => send.text.includes("委派工作线程「be」已结束："))).toHaveLength(1);
    await f.orchestrator.refresh(); await f.orchestrator.idle();
    expect(f.wake(f.pm).filter(send => send.text.includes("委派工作线程「be」已结束："))).toHaveLength(1);
  });

  it("父 Agent 丢失降级主线，重启只交付一份降级回执", async () => {
    const f = await fixture();
    const p = await f.rootThread("tech"), c = await f.delegate("tech", p.agentId, "be", "实现");
    await f.finish(p.agentId, "等待"); f.agents.delete(p.agentId);
    await f.finish(c.agentId, "实现完成"); await f.restart();
    expect(f.promptsFor("tech").filter(prompt => prompt.includes("【父线程降级回流】"))).toHaveLength(1);
    expect(f.promptsFor("tech").find(prompt => prompt.includes("【父线程降级回流】"))).toContain("实现完成");
  });

  it("父会话不可用且发起成员休眠时保留降级交付，唤醒后只送一次", async () => {
    const f = await fixture();
    const p = await f.rootThread("tech"), c = await f.delegate("tech", p.agentId, "be", "实现");
    await f.finish(p.agentId, "等待");
    await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "tech", status: "sleeping" } });
    f.agents.get(p.agentId)!.archivedAt = "2026-12-04T00:01:00Z";
    await f.finish(c.agentId, "休眠期间的交付");
    expect(f.promptsFor("tech").filter(prompt => prompt.includes("【父线程降级回流】"))).toHaveLength(0);
    await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "tech", status: "active" } });
    await f.orchestrator.idle();
    await f.restart();
    const receipts = f.promptsFor("tech").filter(prompt => prompt.includes("【父线程降级回流】"));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toContain("休眠期间的交付");
  });

  it("同批已有存活线程时启动失败不错误回滚轮数", async () => {
    const f = await fixture();
    const a = await f.rootThread("be");
    f.start.mockRejectedValueOnce(new Error("启动失败"));
    await expect(f.rootThread("fe")).rejects.toThrow("启动失败");
    expect((await f.store.get(f.roomId))!.room.relayChain!.depth).toBe(1);
    await f.finish(a.agentId, "甲交付");
    expect(f.wake(f.pm)).toHaveLength(1);
    expect(f.wake(f.pm)[0]!.text).toContain("启动失败");
  });

  it("唯一子任务启动失败且父回合已给出替代方案，父最终报告仍交付一次", async () => {
    const f = await fixture();
    const p = await f.rootThread("tech");
    f.start.mockRejectedValueOnce(new Error("启动失败"));
    await expect(f.delegate("tech", p.agentId, "be", "实现")).rejects.toThrow("启动失败");
    await f.finish(p.agentId, "我已处理启动失败，交付替代方案"); await f.restart();
    expect(f.wake(f.pm)).toHaveLength(1);
    expect(f.wake(f.pm)[0]!.text).toContain("交付替代方案");
  });

  it.each(["交付乙", ""])("最后一个 hook 丢失时按真实结果记录恢复，回复为 %j 也只结算一次", async reply => {
    const f = await fixture();
    const a = await f.rootThread("be"), b = await f.rootThread("fe");
    await f.finish(a.agentId, "交付甲");
    const agent = f.agents.get(b.agentId)!;
    agent.status = "idle";
    agent.entries.push({ turnId: "t1", item: { type: "assistant_message", text: reply } });
    await f.orchestrator.stop();
    const resumed = await f.restart(); await resumed.refresh(); await resumed.idle();
    expect(f.wake(f.pm)).toHaveLength(1);
    expect(f.wake(f.pm)[0]!.text).toContain("交付甲");
    if (reply) expect(f.wake(f.pm)[0]!.text).toContain(reply);
    expect((await f.store.get(f.roomId))!.threads.find(thread => thread.id === b.id)!.status).toBe("finished");
  });

  it("仅 idle 而无回复或终态记录不能把未完成批次结算", async () => {
    const f = await fixture();
    const a = await f.rootThread("be"), b = await f.rootThread("fe");
    await f.finish(a.agentId, "交付甲");
    f.agents.get(b.agentId)!.status = "idle";
    await f.orchestrator.stop(); await f.restart();
    expect(f.wake(f.pm)).toHaveLength(0);
    const unfinished = (await f.store.get(f.roomId))!.threads.find(thread => thread.id === b.id)!;
    expect(unfinished.status).toBe("running");
    expect(unfinished.endedAt).toBeNull();
  });

  it("归档停止并归档每层线程，晚到 hook 和恢复扫描不能复活", async () => {
    const f = await fixture();
    const p = await f.rootThread("tech"), c = await f.delegate("tech", p.agentId, "be", "实现");
    const result = await f.orchestrator.update({ roomId: f.roomId, archived: true });
    expect(result.snapshot.threads.map(thread => thread.status)).toEqual(["canceled", "canceled"]);
    for (const id of [p.agentId, c.agentId]) {
      expect(f.reload).toHaveBeenCalledWith(id);
      expect(f.archive).toHaveBeenCalledWith(id);
      expect(f.agents.get(id)!.archivedAt).not.toBeNull();
    }
    await f.finish(p.agentId, "晚到父结果"); await f.finish(c.agentId, "晚到子结果");
    await f.finish(f.pm, "晚到主线结果"); await f.restart();
    const final = (await f.store.get(f.roomId))!;
    expect(final.room.archivedAt).not.toBeNull();
    expect(final.threads.map(thread => thread.status)).toEqual(["canceled", "canceled"]);
    expect(final.messages.some(message => /晚到/.test(message.text))).toBe(false);
    expect(f.sends).toHaveLength(0);
  });

  it("归档与线程启动并发时，等待在途派发后再停止并归档，不能遗留活 Agent", async () => {
    const f = await fixture();
    const start = f.start.getMockImplementation()!;
    let enterDispatch!: () => void;
    let releaseDispatch!: () => void;
    const entered = new Promise<void>(resolve => { enterDispatch = resolve; });
    const released = new Promise<void>(resolve => { releaseDispatch = resolve; });
    f.start.mockImplementationOnce(async (...args) => {
      enterDispatch();
      await released;
      return start(...args);
    });
    const pendingThread = f.rootThread("tech");
    await entered;
    const archiving = f.orchestrator.update({ roomId: f.roomId, archived: true });
    try {
      await vi.waitFor(async () => {
        const snapshot = (await f.store.get(f.roomId))!;
        expect(snapshot.room.archivedAt).not.toBeNull();
        expect(snapshot.threads[0]!.status).toBe("canceled");
      });
      expect(f.archive).not.toHaveBeenCalled();
    } finally {
      releaseDispatch();
    }
    const [thread, archived] = await Promise.all([pendingThread, archiving]);
    expect(archived.snapshot.threads.find(item => item.id === thread.id)!.status).toBe("canceled");
    expect(f.reload).toHaveBeenCalledWith(thread.agentId);
    expect(f.archive).toHaveBeenCalledWith(thread.agentId);
    expect(f.agents.get(thread.agentId)!.archivedAt).not.toBeNull();
    await f.finish(thread.agentId, "派发后晚到结果");
    await f.restart();
    expect((await f.store.get(f.roomId))!.threads[0]!.status).toBe("canceled");
    expect(f.wake(f.pm)).toHaveLength(0);
  });

  it.each([
    { name: "不应改名" },
    { primaryBotId: "tech" },
    { memberStatus: { botId: "tech", status: "sleeping" as const } },
    { autonomyMode: "full_auto" as const },
    { autoRelayPaused: true },
    { autoRelayPaused: false },
  ])("归档群拒绝只读字段写入 %j，显式解除归档后允许修改", async patch => {
    const f = await fixture();
    await f.orchestrator.update({ roomId: f.roomId, archived: true });
    const before = (await f.store.get(f.roomId))!;
    await expect(f.orchestrator.update({ roomId: f.roomId, ...patch })).rejects.toThrow(/归档/);
    expect(await f.store.get(f.roomId)).toEqual(before);
    const restored = await f.orchestrator.update({ roomId: f.roomId, archived: false, ...patch });
    expect(restored.snapshot.room.archivedAt).toBeNull();
    for (const [field, value] of Object.entries(patch)) {
      if (field === "memberStatus") expect(restored.snapshot.room.members.find(member => member.botId === "tech")!.status).toBe("sleeping");
      else expect(restored.snapshot.room[field as "name" | "primaryBotId" | "autonomyMode" | "autoRelayPaused"]).toEqual(value);
    }
  });

  it("旧快照缺失 v6 字段，历史已交付线程暂停恢复后不重放", async () => {
    const f = await fixture();
    const thread = await f.rootThread("be");
    await f.finish(thread.agentId, "旧版已经交付");
    expect(f.wake(f.pm)).toHaveLength(1);
    await persistLegacySnapshot(f);
    const resumed = await f.restart(false);
    await resumed.update({ roomId: f.roomId, autoRelayPaused: true });
    await resumed.update({ roomId: f.roomId, autoRelayPaused: false }); await resumed.idle();
    await resumed.refresh(); await resumed.idle();
    expect(f.wake(f.pm)).toHaveLength(1);
    const legacy = (await f.store.get(f.roomId))!;
    expect(legacy.room.autonomyMode).toBe("milestone_auto");
    expect(legacy.threads[0]!.batchId).toBeNull();
  });

  it("未完成旧线程由 v6 finished 结算，暂停恢复及重启只补交一次", async () => {
    const f = await fixture();
    const thread = await f.rootThread("be");
    await persistLegacySnapshot(f);
    const resumed = await f.restart(false);
    await resumed.update({ roomId: f.roomId, autoRelayPaused: true });
    await f.finish(thread.agentId, "旧任务由v6完成", undefined, "completed", "", resumed);
    expect(f.wake(f.pm)).toHaveLength(0);
    await resumed.update({ roomId: f.roomId, autoRelayPaused: false }); await resumed.idle();
    await resumed.refresh(); await resumed.idle(); await resumed.stop();
    await f.restart();
    expect(f.wake(f.pm)).toHaveLength(1);
    expect(f.wake(f.pm)[0]!.text).toContain("旧任务由v6完成");
  });

  it("手动纠偏续跑注入当前模式、花名册及负责人纪律", async () => {
    const f = await fixture();
    const p = await f.rootThread("tech");
    await f.orchestrator.update({ roomId: f.roomId, autonomyMode: "full_auto" });
    await f.orchestrator.removeMember({ roomId: f.roomId, botId: "be" });
    await f.orchestrator.threadSteer({ roomId: f.roomId, threadId: p.id, text: "继续统筹" });
    const prompt = f.wake(p.agentId).at(-1)!.text;
    expect(prompt).toContain("full_auto");
    expect(prompt).toContain("审查与测试员");
    expect(prompt).not.toContain("后端工程师");
    expectLeaderDiscipline(prompt);
  });

  it("主线创建、工作线程创建和自动续跑的真实上下文均包含组长纪律", async () => {
    const f = await fixture();
    const mainInput = f.start.mock.calls.find(call => call[3].agentId === f.pm)![3];
    expectLeaderDiscipline(mainInput.prompt);
    expectLeaderDiscipline(mainInput.groupContext!);
    const p = await f.rootThread("tech");
    const threadInput = f.start.mock.calls.find(call => call[3].agentId === p.agentId)![3];
    expectLeaderDiscipline(threadInput.groupContext!);
    const c = await f.delegate("tech", p.agentId, "be", "实现");
    await f.finish(p.agentId, "等待集成"); await f.finish(c.agentId, "完成实现");
    expectLeaderDiscipline(f.wake(p.agentId)[0]!.text);
    expect(f.wake(p.agentId)[0]!.text).toContain("完成实现");
  });

  describe("P1-09 最终接收人的逐项历史可见性", () => {
    it.each(["常规", "降级", "降级至原发起者"])("%s回执按每项 sourceMessageId 过滤，敏感摘要不能进入实际 prompt", async route => {
      const f = await fixture();
      const p = route !== "常规" ? await f.rootThread("tech") : null;
      const a = p ? await f.delegate("tech", p.agentId, "be", "早期秘密") : await f.rootThread("be");
      const b = p ? await f.delegate("tech", p.agentId, "fe", "公开交付") : await f.rootThread("fe");
      const recipient = route === "降级" ? "tech" : "pm";
      await f.store.mutate(f.roomId, snapshot => {
        const member = snapshot.room.members.find(item => item.botId === recipient)!;
        member.visibleFromSeq = snapshot.messages.find(message => message.id === a.sourceMessageId)!.seq;
        member.lastSyncedSeq = member.visibleFromSeq;
        member.canReadPriorSummary = false;
        snapshot.room.rollingSummary = "SENSITIVE-ROLLING-SUMMARY";
      });
      if (p) { await f.finish(p.agentId, "等待"); f.agents.delete(p.agentId); }
      if (route === "降级至原发起者") {
        await f.store.mutate(f.roomId, snapshot => {
          snapshot.room.members = snapshot.room.members.filter(member => member.botId !== "tech");
        });
      }
      await f.finish(a.agentId, "SENSITIVE-OLD-RESULT");
      await f.finish(b.agentId, "PUBLIC-NEW-RESULT");
      const receipts = f.promptsFor(recipient).filter(prompt => prompt.includes("PUBLIC-NEW-RESULT"));
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).not.toContain("SENSITIVE-OLD-RESULT");
      expect(receipts[0]).not.toContain("SENSITIVE-ROLLING-SUMMARY");
      expect(receipts[0]).not.toContain("早期秘密");
      if (p) expect(receipts[0]).toContain("【父线程降级回流】");
      await f.restart();
      expect(f.promptsFor(recipient).filter(prompt => prompt.includes("PUBLIC-NEW-RESULT"))).toHaveLength(1);
    });

    it.each([
      { route: "常规", sourceMessageId: null },
      { route: "常规", sourceMessageId: "missing-source" },
      { route: "降级", sourceMessageId: null },
      { route: "降级", sourceMessageId: "missing-source" },
    ])("%j 来源不可追溯时不能把未知摘要随可见产出一起泄露", async ({ route, sourceMessageId }) => {
      const f = await fixture();
      const p = route === "降级" ? await f.rootThread("tech") : null;
      const a = p ? await f.delegate("tech", p.agentId, "be", "未知来源") : await f.rootThread("be");
      const b = p ? await f.delegate("tech", p.agentId, "fe", "可见来源") : await f.rootThread("fe");
      await f.store.mutate(f.roomId, snapshot => {
        snapshot.threads.find(thread => thread.id === a.id)!.sourceMessageId = sourceMessageId;
        const member = snapshot.room.members.find(item => item.botId === (p ? "tech" : "pm"))!;
        member.canReadPriorSummary = false;
      });
      if (p) { await f.finish(p.agentId, "等待"); f.agents.delete(p.agentId); }
      await f.finish(a.agentId, "SENSITIVE-UNKNOWN-SOURCE"); await f.finish(b.agentId, "VISIBLE-RESULT");
      const receipts = f.promptsFor(p ? "tech" : "pm").filter(prompt => prompt.includes("VISIBLE-RESULT"));
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).not.toContain("SENSITIVE-UNKNOWN-SOURCE");
    });

    it("直接父续跑按父目标 visibleFromSeq 过滤不可见子项，降级说明同时过滤不可见父标题", async () => {
      const f = await fixture();
      const p = await f.delegate("pm", f.pm, "tech", "机密父标题");
      const a = await f.delegate("tech", p.agentId, "be", "旧子任务");
      const b = await f.delegate("tech", p.agentId, "fe", "新子任务");
      await f.finish(p.agentId, "等待子任务");
      await f.store.mutate(f.roomId, snapshot => {
        const tech = snapshot.room.members.find(m => m.botId === "tech")!;
        tech.visibleFromSeq = snapshot.messages.find(m => m.id === a.sourceMessageId)!.seq;
      });
      await f.finish(a.agentId, "SECRET-CHILD-A");
      await f.finish(b.agentId, "PUBLIC-CHILD-B");
      const parentWakes = f.wake(p.agentId);
      expect(parentWakes).toHaveLength(1);
      expect(parentWakes[0]!.text).toContain("PUBLIC-CHILD-B");
      expect(parentWakes[0]!.text).not.toContain("SECRET-CHILD-A");
      expect(parentWakes[0]!.text).not.toContain("旧子任务");

      // 降级说明中若原父线程对最终接收人不可见，不得泄露原父线程标题。
      const f2 = await fixture();
      const p2 = await f2.delegate("pm", f2.pm, "tech", "机密父标题-绝不外泄");
      const c2 = await f2.delegate("tech", p2.agentId, "be", "公开子任务");
      await f2.finish(p2.agentId, "等待");
      f2.agents.delete(p2.agentId);
      await f2.store.mutate(f2.roomId, snapshot => {
        const tech = snapshot.room.members.find(m => m.botId === "tech")!;
        tech.visibleFromSeq = snapshot.messages.find(m => m.id === p2.sourceMessageId)!.seq;
        tech.canReadPriorSummary = false;
      });
      await f2.finish(c2.agentId, "VISIBLE-FALLBACK-RESULT");
      const fallbackReceipts = f2.promptsFor("tech").filter(prompt => prompt.includes("【父线程降级回流】"));
      expect(fallbackReceipts).toHaveLength(1);
      expect(fallbackReceipts[0]).toContain("VISIBLE-FALLBACK-RESULT");
      expect(fallbackReceipts[0]).not.toContain("机密父标题-绝不外泄");
    });
  });

  describe("v6 二轮独立验收反例回归", () => {
    it.each(["主线", "父线程"] as const)("P0-01/P0-02 发送前等待宿主刷新期间已确认暂停：%s 应延后实际发送", async route => {
      const f = await fixture();
      const p = route === "父线程" ? await f.rootThread("tech") : null;
      const child = p ? await f.delegate("tech", p.agentId, "be", "be") : await f.rootThread("be");
      if (p) await f.finish(p.agentId, "等子任务");
      await f.orchestrator.stop();
      await f.finish(child.agentId, "阶段结果");
      const id = p?.agentId ?? f.pm;
      const entered = deferred(), release = deferred();
      const api = f.host.requirePaseo().agents;
      const origRef = api.ref.bind(api);
      let armed = true;
      vi.spyOn(api, "ref").mockImplementation(agent => {
        const agentId = typeof agent === "string" ? agent : agent.id;
        const result = origRef(agent);
        if (agentId !== id) return result;
        return Object.assign({}, result, {
          refresh: async () => {
            if (armed) { armed = false; entered.resolve(); await release.promise; }
            return result.refresh();
          },
        });
      });
      const o = await f.restart(false);
      const work = o.refresh();
      try {
        await entered.promise;
        const paused = await o.update({ roomId: f.roomId, autoRelayPaused: true });
        expect(paused.snapshot.room.autoRelayPaused).toBe(true);
        expect(f.wake(id)).toHaveLength(0);
        release.resolve();
        await work;
        await o.idle();
        const sendsWhilePaused = f.wake(id).length;
        await o.update({ roomId: f.roomId, autoRelayPaused: false });
        await o.idle();
        expect({ sendsWhilePaused, afterResume: f.wake(id).length }).toEqual({ sendsWhilePaused: 0, afterResume: 1 });
      } finally {
        release.resolve();
        await work;
      }
    });

    it("P0-02 发送前等待刷新期间用户发新消息切链：父续跑迁移后准确发送一次", async () => {
      const f = await fixture();
      const p = await f.rootThread("tech");
      const child = await f.delegate("tech", p.agentId, "be", "be");
      await f.finish(p.agentId, "等子任务");
      await f.orchestrator.stop();
      await f.finish(child.agentId, "旧链阶段结果");
      const entered = deferred(), release = deferred();
      const api = f.host.requirePaseo().agents;
      const origRef = api.ref.bind(api);
      let armed = true;
      vi.spyOn(api, "ref").mockImplementation(agent => {
        const agentId = typeof agent === "string" ? agent : agent.id;
        const result = origRef(agent);
        if (agentId !== p.agentId) return result;
        return Object.assign({}, result, {
          refresh: async () => {
            if (armed) { armed = false; entered.resolve(); await release.promise; }
            return result.refresh();
          },
        });
      });
      const o = await f.restart(false);
      const work = o.refresh();
      try {
        await entered.promise;
        await o.send({ roomId: f.roomId, text: "切链新指令" });
        release.resolve();
        await work;
        await o.idle();
        expect(f.wake(p.agentId)).toHaveLength(1);
        expect(f.wake(p.agentId)[0]!.text).toContain("旧链阶段结果");
        const parentAfter = (await f.store.get(f.roomId))!.threads.find(t => t.id === p.id)!;
        expect(parentAfter.status).toBe("running");
        expect(parentAfter.endedAt).toBeNull();
        expect(f.wake(f.pm).filter(s => s.text.includes("切链新指令"))).toHaveLength(1);
      } finally {
        release.resolve();
        await work;
      }
    });

    it("P1-03 v5.3 遗留未发送自动回执（缺 kind）升级后暂停期间不发，同链恢复精准发一次", async () => {
      const f = await fixture();
      await f.orchestrator.stop();
      // 模拟 v5.3 落盘的未发送自动回执 job（无 kind 字段）
      const jobId = "message-legacy-auto-relay";
      await f.store.mutate(f.roomId, snapshot => {
        const pmMember = snapshot.room.members.find(m => m.botId === "pm")!;
        const chainId = snapshot.room.relayChain!.chainId;
        const seq = snapshot.messages.at(-1)!.seq;
        snapshot.messages.push({
          id: jobId,
          roomId: f.roomId,
          seq: seq + 1,
          kind: "bot",
          senderBotId: "pm",
          text: "",
          mentions: [],
          threadId: null,
          pending: true,
          sourceAgentId: pmMember.agentId,
          attachments: [],
          createdAt: "2026-12-04T00:00:05.000Z",
        });
        const rt = snapshot.room.meta!.groupRuntime as { jobs: Record<string, unknown>[] };
        rt.jobs.push({
          id: jobId,
          botId: "pm",
          agentId: pmMember.agentId,
          prompt: `群任务标识：${jobId}\n\n工作线程「历史任务」已finished，请汇总：\n历史结果\n\n主群增量消息：\n开始`,
          seq,
          chainId,
          sent: false,
          canceled: false,
        });
      });
      const o = await f.restart(false);
      await o.update({ roomId: f.roomId, autoRelayPaused: true });
      await o.refresh();
      await o.idle();
      const pausedCount = f.wake(f.pm).length;
      await o.update({ roomId: f.roomId, autoRelayPaused: false });
      await o.idle();
      expect({ pausedCount, total: f.wake(f.pm).length }).toEqual({ pausedCount: 0, total: 1 });
    });

    it("P1-04 降级 job 已落盘、主消费者取件前成员休眠，唤醒后精准交付一次", async () => {
      const f = await fixture();
      const p = await f.rootThread("tech");
      const c = await f.delegate("tech", p.agentId, "be", "实现");
      await f.finish(p.agentId, "等待");
      f.agents.get(p.agentId)!.archivedAt = "2026-12-04T00:01:00.000Z";
      await f.orchestrator.stop();
      await f.finish(c.agentId, "交付");
      const store = new GroupStore(f.root);
      const o = new GroupOrchestrator(f.host, f.relay, store);
      const entered = deferred(), release = deferred();
      const mutate = store.mutate.bind(store);
      let armed = true;
      vi.spyOn(store, "mutate").mockImplementation(async (...args: Parameters<typeof store.mutate>) => {
        const r = await mutate(...args);
        if (armed) {
          const s = await store.get(f.roomId);
          const jobs = (s?.room.meta?.groupRuntime as { jobs?: Array<{ sent?: boolean; canceled?: boolean; prompt: string }> } | undefined)?.jobs ?? [];
          if (jobs.some(j => !j.sent && !j.canceled && j.prompt.includes("【父线程降级回流】"))) {
            armed = false;
            entered.resolve();
            await release.promise;
          }
        }
        return r;
      });
      const work = o.refresh();
      const receipts = () => f.promptsFor("tech").filter(prompt => prompt.includes("【父线程降级回流】")).length;
      try {
        await entered.promise;
        await o.update({ roomId: f.roomId, memberStatus: { botId: "tech", status: "sleeping" } });
        release.resolve();
        await work;
        await o.idle();
        expect(receipts()).toBe(0);
        await o.update({ roomId: f.roomId, memberStatus: { botId: "tech", status: "active" } });
        await o.idle();
        await o.refresh();
        await o.idle();
        expect(receipts()).toBe(1);
      } finally {
        release.resolve();
        await work;
        await o.stop();
      }
    });

    it("P1-04 常规主线批次结算时接收人休眠，暂缓结算并在同链唤醒后精准交付一次", async () => {
      const f = await fixture();
      const c = await f.rootThread("be");
      await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "pm", status: "sleeping" } });
      await f.finish(c.agentId, "休眠主线成果");
      expect(f.wake(f.pm)).toHaveLength(0);
      await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "pm", status: "active" } });
      await f.orchestrator.idle();
      expect(f.wake(f.pm)).toHaveLength(1);
      expect(f.wake(f.pm)[0]!.text).toContain("休眠主线成果");
    });

    it("P1-05 宿主明确 error 且失败 hook 丢失，空助手消息不能被恢复为 finished", async () => {
      const f = await fixture();
      const c = await f.rootThread("be");
      const a = f.agents.get(c.agentId)!;
      a.status = "error";
      a.entries.push({ turnId: "t1", item: { type: "assistant_message", text: "" } });
      await f.orchestrator.stop();
      await f.restart();
      const t = (await f.store.get(f.roomId))!.threads.find(item => item.id === c.id)!;
      expect(t.status).toBe("error");
      expect(f.wake(f.pm).filter(s => s.text.includes("状态：已完成"))).toHaveLength(0);
      expect(f.wake(f.pm).filter(s => s.text.includes("【执行失败】"))).toHaveLength(1);
    });

    it("P1-06 归档子 Agent 暂时失败时持久化待办，重启恢复自动补办清理且 pinned 受只读保护", async () => {
      const f = await fixture();
      const p = await f.rootThread("tech");
      const c = await f.delegate("tech", p.agentId, "be", "实现");
      const api = f.host.requirePaseo().agents;
      const origRef = api.ref.bind(api);
      let offline = true;
      vi.spyOn(api, "ref").mockImplementation(agent => {
        const id = typeof agent === "string" ? agent : agent.id;
        return {
          ...origRef(agent),
          archive: async () => {
            if (id === c.agentId && offline) throw new Error("暂时离线");
            const archivedAt = "2026-12-04T00:05:00.000Z";
            f.agents.get(id)!.archivedAt = archivedAt;
            return { archivedAt };
          },
        };
      });
      await expect(f.orchestrator.update({ roomId: f.roomId, archived: true })).rejects.toThrow("暂时离线");
      expect((await f.store.get(f.roomId))!.room.archivedAt).toBeTruthy();
      await expect(f.orchestrator.update({ roomId: f.roomId, pinned: true })).rejects.toThrow("已归档");
      await f.orchestrator.stop();
      offline = false;
      await f.restart();
      expect(f.agents.get(c.agentId)!.archivedAt).not.toBeNull();
    });

    it.each(["主线", "父线程"] as const)("P1-08 %s：同链暂停期间更改模式与花名册，恢复后发送当前上下文", async route => {
      const f = await fixture();
      await f.orchestrator.update({ roomId: f.roomId, autonomyMode: "full_auto" });
      const p = route === "父线程" ? await f.rootThread("tech") : null;
      const c = p ? await f.delegate("tech", p.agentId, "be", "实现") : await f.rootThread("be");
      if (p) await f.finish(p.agentId, "等实现");
      await f.orchestrator.stop();
      await f.finish(c.agentId, "实现结果");
      const o = await f.restart(false);
      await o.update({ roomId: f.roomId, autoRelayPaused: true });
      await o.removeMember({ roomId: f.roomId, botId: "qa" });
      await o.update({ roomId: f.roomId, autonomyMode: "milestone_auto" });
      await o.update({ roomId: f.roomId, autoRelayPaused: false });
      await o.idle();
      const targetAgentId = p?.agentId ?? f.pm;
      const sent = f.wake(targetAgentId);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.text).toContain("milestone_auto");
      expect(sent[0]!.text).not.toContain("botId: qa｜");
    });

    it("工作线程上下文禁用 ask_bot 提示，主线保留群外 ask_bot 指引", async () => {
      const f = await fixture();
      const t = await f.rootThread("tech");
      const threadStartCall = f.start.mock.calls.find(call => call[3].agentId === t.agentId);
      expect(threadStartCall?.[3].groupContext).toContain("已禁用 `ask_bot`");
      expect(threadStartCall?.[3].groupContext).not.toContain("才使用 `ask_bot`");
      const mainStartCall = f.start.mock.calls.find(call => call[3].agentId === f.pm);
      expect(mainStartCall?.[3].groupContext).toContain("才使用 `ask_bot`");
    });
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

function expectLeaderDiscipline(prompt: string) {
  expect(prompt).toContain("Chief of Staff");
  expect(prompt).toMatch(/(?:先|优先)[^\n。]*契约/);
  expect(prompt).toMatch(/并行[^\n。]*group_delegate/);
  expect(prompt).toMatch(/(?:等待|等)[^\n。]*全部完成[^\n。]*集成/);
}
