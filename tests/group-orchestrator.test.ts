import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupStore } from "../server/group-store";
import { GroupOrchestrator, registerGroupOrchestrator } from "../server/group-orchestrator";
import { startChat } from "../server/chats";
import type * as ChatsModule from "../server/chats";
import type { Relay } from "../server/relay";
import { BOT_LABEL } from "../shared/bot";
import { FORKED_FROM_LABEL } from "../shared/chat";
import { ASKED_BY_LABEL, ASKED_IN_LABEL } from "../shared/handoff";
import { ROOM_ID_LABEL, ROOM_ROLE_LABEL, ROOM_THREAD_ID_LABEL } from "../shared/group-room";
import type { LocalDaemonBridge, SessionDaemon } from "../server/connection";
import { BOT_TOOLS } from "../server/tools";
import { attachGroupOrchestrator, groupDelegate } from "../server/tools/group";
import { fakeHost, makeBot } from "./helpers";
import * as memory from "../server/memory";
import * as library from "../server/library";
import * as botHome from "../server/bot-home";
import * as sharedChat from "../shared/chat";
import { InteractionStore } from "../server/interactions";
import { InteractionSpecSchema } from "../shared/interaction";

vi.mock("../server/chats", () => ({ startChat: vi.fn() }));
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); vi.restoreAllMocks(); vi.clearAllMocks(); });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "groups-orchestrator-")));
  const host = fakeHost([makeBot({ id: "lead", name: "总管" }), makeBot({ id: "dev", name: "开发" }), makeBot({ id: "qa", name: "测试" })]);
  type Entry = { turnId: string; item: { type: string; text?: string; name?: string } };
  type Agent = { id: string; labels: Record<string, string>; title: string; status: string; provider?: string; pendingPermissions: { id: string }[]; archivedAt: string | null; createdAt?: string; updatedAt?: string; entries: Entry[] };
  const agents = new Map<string, Agent>();
  const sends: { id: string; text: string; options: unknown }[] = [];
  let timelineFailure = false;
  let sendFailure: Error | null = null;
  const timelinePages = new Map<string, Agent["entries"][]>();
  const reload = vi.fn(async () => {});
  const ref = (id: string) => ({
    address: { serverId: "local-daemon" },
    refresh: vi.fn(async () => agents.has(id) ? { agent: agents.get(id)! } : null),
    send: vi.fn(async (text: string, options: unknown) => {
      if (sendFailure) { const error = sendFailure; sendFailure = null; throw error; }
      sends.push({ id, text, options }); agents.get(id)!.status = "running";
    }),
    reload,
    respondToPermission: vi.fn(async () => { agents.get(id)!.pendingPermissions = []; }),
    timeline: { append: vi.fn(async () => {}), refetch: vi.fn(async (options: { direction: string; cursor?: { index: number } }) => {
      if (timelineFailure) { timelineFailure = false; throw new Error("时间线暂不可读"); }
      const pages = timelinePages.get(id);
      const index = pages ? options.direction === "before" ? options.cursor!.index - 1 : pages.length - 1 : 0;
      return { entries: pages?.[index] ?? agents.get(id)?.entries ?? [], hasOlder: index > 0, startCursor: { index }, error: null };
    }) },
  });
  const daemon: SessionDaemon = {
    setAgentModel: vi.fn(async () => {}),
    setAgentThinkingOption: vi.fn<SessionDaemon["setAgentThinkingOption"]>(async () => null),
    buildAgentForkContext: vi.fn<SessionDaemon["buildAgentForkContext"]>(async () => ({
      itemCount: 2,
      error: null,
      attachment: { type: "text", mimeType: "text/plain", contextKind: "chat_history", title: "历史", text: "用户：历史消息\n助手：历史回复" },
    })),
  };
  const bridge: LocalDaemonBridge = { client: vi.fn(async () => daemon), close: vi.fn(async () => {}) };
  const workspaceCreateAgent = vi.fn(async (input: { agentId?: string; config: { provider: string }; labels: Record<string, string>; title?: string; prompt: string }) => {
    const id = input.agentId ?? `forked-${agents.size + 1}`;
    const provider = input.config.provider.split("/")[0];
    agents.set(id, { id, labels: { ...input.labels }, title: input.title ?? "Forked", status: "idle", provider, pendingPermissions: [], archivedAt: null, entries: [{ turnId: "fork-t1", item: { type: "user_message", text: input.prompt } }] });
    return { id };
  });
  const listAgents = vi.fn(async (input?: { filter?: { labels?: Record<string, string> } }) => {
    const required = input?.filter?.labels ?? {};
    const matched = [...agents.values()].filter(agent =>
      Object.entries(required).every(([k, v]) => agent.labels[k] === v),
    );
    return { entries: matched.map(agent => ({ agent })) };
  });
  host.attach({
    agents: { ref, list: listAgents },
    workspaces: { list: vi.fn(async () => ({ entries: [] })), create: vi.fn(async () => ({ agents: { create: workspaceCreateAgent } })) },
    projects: { list: vi.fn(async () => ({ projects: [{ projectId: "p", projectRootPath: root }] })) },
    providers: {
      snapshot: vi.fn(async () => ({
        entries: [
          { provider: "claude", defaultModeId: "default", models: [{ id: "sonnet-4", isDefault: true }] },
          { provider: "codex", defaultModeId: "safe", models: [{ id: "gpt-5", isDefault: true }] },
        ],
      })),
    },
  } as never);
  const start = vi.mocked(startChat);
  start.mockImplementation(async (_host, _relay, bot, input) => {
    const id = input.agentId!;
    const provider = input.modelOverride?.provider ?? bot.provider;
    agents.set(id, { id, labels: { [BOT_LABEL]: bot.id, ...input.labels }, title: input.title, status: "running", provider, pendingPermissions: [], archivedAt: null,
      entries: [{ turnId: "t1", item: { type: "user_message", text: input.prompt } }] });
    return id;
  });
  const store = new GroupStore(root);
  const interactionStore = new InteractionStore(() => join(root, "interactions"));
  const relay = { mountTools: vi.fn(async () => null), mountApps: vi.fn(async () => null) } as unknown as Relay;
  const orchestrator = new GroupOrchestrator(host, relay, store, interactionStore, bridge);
  const { snapshot } = await orchestrator.create({ name: "项目", memberBotIds: ["lead", "dev", "qa"], primaryBotId: "lead" });
  const roomId = snapshot.room.id;
  cleanup.push(async () => { await orchestrator.stop(); await rm(root, { recursive: true, force: true }); });
  async function finish(id: string, text: string, turnId = "t1", kind: "completed" | "failed" | "canceled" = "completed") {
    const agent = agents.get(id)!; agent.status = kind === "failed" ? "error" : "idle";
    agent.entries = [{ turnId, item: { type: "user_message", text: agent.entries[0]?.item.text } }, { turnId, item: { type: "assistant_message", text } }];
    await orchestrator.finished({ agent: { id } as never, turnId, outcome: kind === "failed" ? { kind, error: { message: "故障" } } : kind === "canceled" ? { kind, reason: "取消" } : { kind } });
    await orchestrator.idle();
  }
  async function send(text: string, mentions?: string[]) {
    const result = await orchestrator.send({ roomId, text, mentions }); await orchestrator.idle(); return result;
  }
  return { root, host, store, interactionStore, orchestrator, agents, sends, start, roomId, finish, send, reload, timelinePages, daemon, bridge, workspaceCreateAgent, listAgents,
    failTimeline: () => { timelineFailure = true; }, failSend: () => { sendFailure = new Error("宿主明确拒收"); } };
}

describe("协作群服务端", () => {
  it("无 @ 只调用主控，显式 @ 只调用被点名成员，并唤醒休眠成员", async () => {
    const f = await fixture();
    await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "dev", status: "sleeping" } });
    const first = await f.send("制定方案");
    expect(first.dispatchedBotIds).toEqual(["lead"]);
    expect(f.start.mock.calls.map(c => c[2].id)).toEqual(["lead"]);
    const next = await f.send("@开发 请实现");
    expect(next.dispatchedBotIds).toEqual(["dev"]);
    expect(next.awakenedBotIds).toEqual(["dev"]);
    const state = await f.store.get(f.roomId);
    expect(state!.room.members.find(m => m.botId === "dev")!.status).toBe("active");
    expect(state!.room.members.find(m => m.botId === "qa")!.agentId).toBeNull();
    expect(state!.messages.some(m => m.kind === "system" && m.text.includes("唤醒"))).toBe(true);
  });

  it("休眠成员不接收上下文；主控复用 Agent 且只同步新增主群消息", async () => {
    const f = await fixture();
    await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "qa", status: "sleeping" } });
    await f.send("第一条独特正文");
    const lead = [...f.agents.values()][0]!;
    expect((await f.store.get(f.roomId))!.room.members.find(m => m.botId === "lead")!.agentId).toBe(lead.id);
    await f.finish(lead.id, "收到");
    await f.send("第二条补充");
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.sends[0]!.text).toContain("第二条补充");
    expect(f.sends[0]!.text).not.toContain("第一条独特正文");
    expect(f.sends[0]!.options).toMatchObject({ activeTurnBehavior: "steer" });
    const qa = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "qa")!;
    expect(qa.agentId).toBeNull(); expect(qa.lastSyncedSeq).toBe(0);
  });

  it("RPC 在代理创建未完成时返回，连续发送不会创建重复主线 Agent", async () => {
    const f = await fixture();
    const original = f.start.getMockImplementation()!;
    let release!: () => void;
    // 当前编译目标 ES2023 尚不包含 Promise.withResolvers。
    const barrier = new Promise<void>(resolve => { release = resolve; });
    f.start.mockImplementation(async (...args) => { await barrier; return original(...args); });
    const first = await f.orchestrator.send({ roomId: f.roomId, text: "正在运行" });
    expect(first.snapshot.messages.some(m => m.kind === "user")).toBe(true);
    await f.orchestrator.send({ roomId: f.roomId, text: "插话" });
    release(); await f.orchestrator.idle();
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.sends).toHaveLength(0);
    const lead = [...f.agents.values()][0]!;
    await f.finish(lead.id, "首轮完成");
    expect(f.sends).toHaveLength(1);
    expect(f.sends[0]!.text).toContain("插话");
  });

  it("独立 Thread 仅收到 Brief 与指定引用，产出物写入 Library 与主群卡片", async () => {
    const f = await fixture(); await f.send("主群秘密闲聊，不得传给专员");
    const lead = [...f.agents.values()][0]!;
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "开发", title: "实现接口", brief: "实现 POST /tasks", artifact_refs: ["docs/contract.md"] });
    const call = f.start.mock.calls.at(-1)!;
    expect(call[3].prompt).toContain("实现 POST /tasks"); expect(call[3].prompt).toContain("docs/contract.md"); expect(call[3].prompt).not.toContain("秘密闲聊");
    expect(call[3].labels).toMatchObject({ [ROOM_ID_LABEL]: f.roomId, [ROOM_ROLE_LABEL]: "thread", [ROOM_THREAD_ID_LABEL]: thread.id });
    await f.finish(thread.agentId, "交付 `docs/result.md`、`design/index.html` 与 `server/tasks.ts`。");
    const s = (await f.store.get(f.roomId))!;
    expect(s.threads[0]!.status).toBe("finished");
    expect(s.library.map(a => a.kind).sort()).toEqual(["code", "doc", "prototype"]);
    expect(s.messages.find(m => m.threadId === thread.id)!.text).toContain("docs/result.md");
    await f.orchestrator.finished({ agent: { id: thread.agentId } as never, turnId: "t1", outcome: { kind: "completed" } });
    expect((await f.store.get(f.roomId))!.room.relayChain!.depth).toBe(1);
  });

  it("满默认8次派发后第9次熔断，回流不重复计数，用户继续后恢复", async () => {
    const f = await fixture(); await f.send("开始协作"); const lead = [...f.agents.values()][0]!;
    for (let i = 0; i < 8; i++) {
      const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: `步骤${i}`, brief: "执行独立任务" });
      await f.finish(thread.agentId, `结果${i}`);
      expect((await f.store.get(f.roomId))!.room.relayChain!.depth).toBe(i + 1);
    }
    await expect(f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "第九轮", brief: "达到上限" })).rejects.toThrow("上限");
    let s = (await f.store.get(f.roomId))!;
    expect(s.room.relayChain).toMatchObject({ depth: 8, capped: true });
    expect(s.room.needsYouReason).toBe("loop_cap");
    expect(s.messages.filter(m => m.kind === "loop_cap_alert")).toHaveLength(1);
    await expect(f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "越界", brief: "不允许" })).rejects.toThrow("上限");
    const sendsBefore = f.sends.length;
    await f.finish(lead.id, "本轮已结束");
    await f.orchestrator.loopContinue({ roomId: f.roomId, prompt: "继续" }); await f.orchestrator.idle();
    s = (await f.store.get(f.roomId))!;
    expect(s.room.relayChain).toMatchObject({ depth: 0, capped: false });
    expect(s.room.needsYou).toBe(false); expect(f.sends.length).toBe(sendsBefore + 1);
  });

  it("旧轮次专员晚到回复仅更新卡片，不污染新用户轮次", async () => {
    const f = await fixture(); await f.send("旧任务"); const lead = [...f.agents.values()][0]!;
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "旧分支", brief: "旧任务" });
    await f.send("新任务停止旧方向"); const sendsBefore = f.sends.length;
    await f.finish(thread.agentId, "旧结果");
    expect(f.sends).toHaveLength(sendsBefore);
    const s = (await f.store.get(f.roomId))!;
    expect(s.room.relayChain!.depth).toBe(0); expect(s.threads[0]!.summaryReply).toBe("旧结果");
  });

  it("主群回复自动登记 Library，hook 使用 turnId 而不是最新其他回合", async () => {
    const f = await fixture(); await f.send("输出文档"); const lead = [...f.agents.values()][0]!;
    lead.entries = [
      { turnId: "wanted", item: { type: "user_message", text: lead.entries[0]!.item.text } },
      { turnId: "wanted", item: { type: "assistant_message", text: "交付 docs/plan.md" } },
      { turnId: "later", item: { type: "assistant_message", text: "不应采用" } },
    ];
    await f.orchestrator.finished({ agent: { id: lead.id } as never, turnId: "wanted", outcome: { kind: "completed" } });
    const s = (await f.store.get(f.roomId))!;
    expect(s.library[0]!.pathOrUrl).toBe("docs/plan.md");
    expect(s.messages.find(m => m.kind === "bot")!.text).toContain("交付");
    expect(s.messages.some(m => m.pending)).toBe(false);
  });

  it("1v1 升群保留近期正文和来源，handoff 提供末段摘要草稿", async () => {
    const f = await fixture();
    f.agents.set("private", { id: "private", labels: { [BOT_LABEL]: "lead" }, title: "原任务", status: "idle", archivedAt: null, pendingPermissions: [], entries: [
      { turnId: "p1", item: { type: "user_message", text: "需求：使用事务" } },
      { turnId: "p1", item: { type: "assistant_message", text: "决定：Postgres" } },
    ] });
    const { snapshot } = await f.orchestrator.promote({ sourceBotId: "lead", sourceChatId: "private", name: "升级群", inviteBotIds: ["dev"], syncSummary: true });
    expect(snapshot.room.primaryBotId).toBe("lead");
    expect(snapshot.room.promotedFrom?.chatId).toBe("private");
    expect(snapshot.messages.map(m => m.text).join("\n")).toContain("需求：使用事务");
    expect(snapshot.room.rollingSummary).toContain("Postgres");
    const draft = await f.orchestrator.handoffSummary({ roomId: snapshot.room.id, targetBotId: "dev" });
    expect(draft.draftText).toContain("升级群"); expect(draft.draftText).toContain("Postgres");
    expect(f.start).not.toHaveBeenCalled();
    await expect(f.orchestrator.promote({ sourceBotId: "dev", sourceChatId: "private", name: "非法", inviteBotIds: ["qa"], syncSummary: true })).rejects.toThrow("归属");
  });

  it("权限阻塞触发 Needs you 并自动清除，熔断原因优先保留", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    lead.pendingPermissions = [{ id: "permission" }]; await f.orchestrator.permission(lead.id);
    expect((await f.store.get(f.roomId))!.room.needsYouReason).toBe("permission");
    lead.pendingPermissions = []; await f.orchestrator.permission(lead.id);
    expect((await f.store.get(f.roomId))!.room.needsYou).toBe(false);
    await f.store.mutate(f.roomId, s => { s.room.relayChain!.capped = true; s.room.needsYou = true; s.room.needsYouReason = "loop_cap"; });
    await f.orchestrator.permission(lead.id);
    expect((await f.store.get(f.roomId))!.room.needsYouReason).toBe("loop_cap");
  });

  it("线程插话使用 steer，停止通过 SDK 中断且保留可查目录", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "修复", brief: "修复" });
    await f.orchestrator.threadSteer({ roomId: f.roomId, threadId: thread.id, text: "改用新方案" });
    expect(f.sends.at(-1)).toMatchObject({ id: thread.agentId, options: { activeTurnBehavior: "steer" } });
    expect(f.sends.at(-1)!.text).toContain("改用新方案");
    const stopped = await f.orchestrator.threadStop({ roomId: f.roomId, threadId: thread.id });
    expect(f.reload).toHaveBeenCalledOnce(); expect(stopped.thread.status).toBe("canceled");
    expect((await f.store.get(f.roomId))!.threads).toHaveLength(1);
  });

  it("多个群的 outbox 与主线身份完全隔离", async () => {
    const f = await fixture();
    await f.send("第一群的秘密");
    const second = await f.orchestrator.create({ name: "第二群", memberBotIds: ["dev"] });
    await f.orchestrator.send({ roomId: second.snapshot.room.id, text: "第二群的独立任务" }); await f.orchestrator.idle();
    expect(f.start).toHaveBeenCalledTimes(2);
    expect(f.start.mock.calls[1]![3].prompt).not.toContain("第一群的秘密");
    expect(f.start.mock.calls[1]![2].id).toBe("dev");
  });

  it("嵌套Thread满4层后拒绝第5层，不等待祖先完成", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const first = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "第一层", brief: "独立任务" });
    const second = await f.orchestrator.delegateThread({ botId: "dev", agentId: first.agentId }, { bot: "qa", title: "第二层", brief: "独立任务" });
    const third = await f.orchestrator.delegateThread({ botId: "qa", agentId: second.agentId }, { bot: "dev", title: "第三层", brief: "独立任务" });
    const fourth = await f.orchestrator.delegateThread({ botId: "dev", agentId: third.agentId }, { bot: "lead", title: "第四层", brief: "独立任务" });
    await expect(f.orchestrator.delegateThread({ botId: "lead", agentId: fourth.agentId }, { bot: "qa", title: "第五层", brief: "不可启动" })).rejects.toThrow("嵌套深度");
    const s = (await f.store.get(f.roomId))!;
    expect(s.threads).toHaveLength(4);
  });

  it("群工具拒绝禁止联系的 Bot，群主线允许 ask_bot 委派群外专员但同群成员引导改用 group_delegate，线程禁止 ask_bot", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const bot = (await f.host.bot("lead"))!;
    const caller = { bot, agentId: lead.id, host: f.host, relay: {} as Relay };
    const detach = attachGroupOrchestrator(f.host, f.orchestrator);
    const askBotTool = BOT_TOOLS.find(t => t.name === "ask_bot")!;
    // 群主线可使用 ask_bot 委派群外专员
    expect(await askBotTool.available!(caller)).toBe(true);
    expect(await groupDelegate.available!(caller)).toBe(true);
    // 群主线对同群成员调用 ask_bot 被拒绝并引导改用 group_delegate
    await expect(askBotTool.run({ bot: "dev", message: "同群任务", notify: true }, caller)).rejects.toThrow("group_delegate");
    // 群工作线程（thread）继续禁止使用 ask_bot
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "子线程", brief: "执行" });
    const devBot = (await f.host.bot("dev"))!;
    const threadCaller = { bot: devBot, agentId: thread.agentId, host: f.host, relay: {} as Relay };
    expect(await askBotTool.available!(threadCaller)).toBe(false);
    await expect(askBotTool.run({ bot: "qa", message: "线程禁止", notify: true }, threadCaller)).rejects.toThrow("群工作线程中不可使用 ask_bot");
    // contactBots === "off" 同时禁止 group_delegate 与 ask_bot
    bot.contactBots = "off";
    expect(await groupDelegate.available!(caller)).toBe(false);
    expect(await askBotTool.available!(caller)).toBe(false);
    await expect(f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "拒绝", brief: "拒绝" })).rejects.toThrow("禁止联系");
    detach();
  });

  it("首次创建已成功但 outbox 确认丢失时不重复执行初始任务", async () => {
    const f = await fixture(); await f.send("只执行一次");
    await f.store.mutate(f.roomId, s => {
      const state = s.room.meta!.groupRuntime as { jobs: { sent: boolean }[] };
      state.jobs[0]!.sent = false;
    });
    await f.orchestrator.refresh();
    expect(f.start).toHaveBeenCalledTimes(1); expect(f.sends).toHaveLength(0);
  });

  it("首次创建失败释放额度，重试复用原Thread和Agent身份", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const original = f.start.getMockImplementation()!;
    f.start.mockRejectedValueOnce(new Error("创建前断线"));
    await expect(f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "需恢复", brief: "唯一 Brief" })).rejects.toThrow("断线");
    const persisted = (await f.store.get(f.roomId))!.threads[0]!;
    expect(f.agents.has(persisted.agentId)).toBe(false);
    expect(persisted.status).toBe("error");
    expect((await f.store.get(f.roomId))!.room.relayChain!.depth).toBe(0);
    f.start.mockImplementation(original);
    await f.orchestrator.refresh();
    expect(f.agents.has(persisted.agentId)).toBe(false);
    const retried = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "需恢复", brief: "唯一 Brief" });
    expect(retried.id).toBe(persisted.id);
    expect((await f.store.get(f.roomId))!.threads).toHaveLength(1);
    expect(f.agents.get(persisted.agentId)!.entries[0]!.item.text).toContain("唯一 Brief");
    expect(f.start.mock.calls.at(-1)![3].agentId).toBe(persisted.agentId);
    expect((await f.store.get(f.roomId))!.threads[0]!.status).toBe("running");
  });

  it("晚到主线回执不清除新插话的 pending", async () => {
    const f = await fixture(); await f.send("旧任务"); const lead = [...f.agents.values()][0]!;
    await f.send("新插话");
    await f.finish(lead.id, "旧任务交付", "old");
    const s = (await f.store.get(f.roomId))!;
    expect(s.messages.filter(m => m.pending)).toHaveLength(1);
    expect(s.runningBotIds).toEqual(["lead"]);
  });

  it("取消回执遇到时间线故障后重载仍保持 canceled，不误回流主控", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "取消任务", brief: "执行" });
    f.failTimeline();
    await expect(f.finish(thread.agentId, "", "cancel", "canceled")).rejects.toThrow("暂不可读");
    const restarted = new GroupOrchestrator(f.host, {} as Relay, f.store, f.interactionStore);
    await restarted.refresh(); await restarted.stop();
    expect((await f.store.get(f.roomId))!.threads[0]!.status).toBe("canceled");
    expect(f.sends).toHaveLength(0);
  });

  it("委派休眠专员时先落盘唤醒与系统提示，再启动 Thread", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "dev", status: "sleeping" } });
    const original = f.start.getMockImplementation()!;
    f.start.mockImplementationOnce(async (...args) => {
      const s = (await f.store.get(f.roomId))!;
      expect(s.room.members.find(m => m.botId === "dev")!.status).toBe("active");
      expect(s.messages.some(m => m.kind === "system" && m.text.includes("唤醒"))).toBe(true);
      return original(...args);
    });
    await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "唤醒任务", brief: "独立 Brief" });
  });

  it("不共享历史的新成员看不到旧摘要、旧消息和旧 Library", async () => {
    const f = await fixture();
    await f.orchestrator.removeMember({ roomId: f.roomId, botId: "dev" });
    await f.send("入群前机密决定");
    const lead = [...f.agents.values()][0]!;
    await f.finish(lead.id, "机密交付 docs/secret.md");
    await f.store.mutate(f.roomId, s => { s.room.rollingSummary = "入群前机密摘要"; });
    const before = (await f.store.get(f.roomId))!.messages.at(-1)!.seq;
    const invited = await f.orchestrator.invite({ roomId: f.roomId, botIds: ["dev"], syncSummary: false });
    expect(invited.snapshot.room.members.find(m => m.botId === "dev")).toMatchObject({ visibleFromSeq: before, lastSyncedSeq: before, canReadPriorSummary: false });
    await f.send("@开发 入群后的新任务");
    const prompt = f.start.mock.calls.at(-1)![3].prompt;
    expect(prompt).toContain("入群后的新任务"); expect(prompt).not.toMatch(/入群前|机密|secret/);
    const dev = [...f.agents.values()].find(a => a.labels[BOT_LABEL] === "dev")!;
    await f.finish(dev.id, "已完成入群后任务");
    await f.orchestrator.update({ roomId: f.roomId, memberStatus: { botId: "dev", status: "sleeping" } });
    await f.send("@开发 再次唤醒的新任务");
    expect(f.sends.at(-1)!.text).not.toMatch(/入群前|机密|secret/);
  });

  it("同轮并发独立委派在回执到达前原子预占额度", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const outcomes = await Promise.allSettled(Array.from({ length: 9 }, (_, i) => f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: `并发${i}`, brief: "独立任务", wait_for_batch: false })));
    const s = (await f.store.get(f.roomId))!;
    expect(outcomes.filter(o => o.status === "fulfilled")).toHaveLength(8);
    expect(s.room.relayChain).toMatchObject({ depth: 8, capped: true });
    expect(s.room).toMatchObject({ needsYou: true, needsYouReason: "loop_cap" });
    expect(s.messages.filter(m => m.kind === "loop_cap_alert")).toHaveLength(1);
    expect(f.start.mock.calls.filter(c => c[3].labels[ROOM_ROLE_LABEL] === "thread")).toHaveLength(8);
  });

  it.each(["recover-first", "hook-first"])("恢复扫描与真实 hook 共用真实 turnId 去重：%s", async order => {
    const f = await fixture(); await f.send("去重任务"); const lead = [...f.agents.values()][0]!;
    const prompt = lead.entries[0]!.item.text;
    lead.status = "idle";
    lead.entries = [{ turnId: "real-turn", item: { type: "user_message", text: prompt } }, { turnId: "real-turn", item: { type: "assistant_message", text: "仅落盘一次的答复" } }];
    const hook = () => f.orchestrator.finished({ agent: { id: lead.id } as never, turnId: "real-turn", outcome: { kind: "completed" } });
    if (order === "recover-first") { await f.orchestrator.refresh(); await hook(); }
    else { await hook(); await f.orchestrator.refresh(); }
    expect((await f.store.get(f.roomId))!.messages.filter(m => m.text === "仅落盘一次的答复")).toHaveLength(1);
  });

  it("旧 Thread 回执不能关闭新 steer，重复正文也按代次隔离", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "代次任务", brief: "初始任务" });
    await f.orchestrator.threadSteer({ roomId: f.roomId, threadId: thread.id, text: "相同纠偏正文" });
    const firstSteer = f.sends.at(-1)!.text;
    await f.finish(thread.agentId, "旧回执", "old-turn");
    let t = (await f.store.get(f.roomId))!.threads[0]!;
    expect(t).toMatchObject({ status: "running", steerGeneration: 1, endedAt: null, summaryReply: "" });
    await f.orchestrator.threadSteer({ roomId: f.roomId, threadId: thread.id, text: "相同纠偏正文" });
    const secondSteer = f.sends.at(-1)!.text;
    const agent = f.agents.get(thread.agentId)!;
    agent.entries = [{ turnId: "gen-1", item: { type: "user_message", text: firstSteer } }];
    await f.finish(thread.agentId, "前代纠偏回执", "gen-1");
    t = (await f.store.get(f.roomId))!.threads[0]!;
    expect(t).toMatchObject({ status: "running", steerGeneration: 2, endedAt: null });
    agent.entries = [{ turnId: "gen-2", item: { type: "user_message", text: secondSteer } }];
    await f.finish(thread.agentId, "本代最终回执", "gen-2");
    expect((await f.store.get(f.roomId))!.threads[0]).toMatchObject({ status: "finished", summaryReply: "本代最终回执" });
  });

  it("升群分页保留超过24条的完整可浏览历史", async () => {
    const f = await fixture();
    const entries = Array.from({ length: 130 }, (_, i) => ({ turnId: `private-${i}`, item: { type: i % 2 ? "assistant_message" : "user_message", text: `完整历史-${i}` } }));
    f.agents.set("private", { id: "private", labels: { [BOT_LABEL]: "lead" }, title: "长历史", status: "idle", archivedAt: null, pendingPermissions: [], entries });
    f.timelinePages.set("private", [entries.slice(0, 40), entries.slice(40, 80), entries.slice(80)]);
    const { snapshot } = await f.orchestrator.promote({ sourceBotId: "lead", sourceChatId: "private", name: "长历史群", inviteBotIds: ["dev"], syncSummary: true });
    expect(snapshot.messages.filter(m => m.kind === "user" || m.kind === "bot").map(m => m.text)).toEqual(entries.map(e => e.item.text));
    expect(snapshot.room.rollingSummary.length).toBeLessThanOrEqual(16_000);
  });

  it("空URL路径和非法单条引用不会回滚整轮回复", async () => {
    const f = await fixture(); await f.send("收集产物"); const lead = [...f.agents.values()][0]!;
    const reply = "产物 https://example.org/ 与 https://[bad]/ 还有 docs/good.md";
    await f.finish(lead.id, reply);
    const s = (await f.store.get(f.roomId))!;
    expect(s.messages.some(m => m.kind === "bot" && m.text === reply)).toBe(true);
    expect(s.messages.some(m => m.pending)).toBe(false);
    expect(s.library.find(a => a.pathOrUrl === "https://example.org/")!.title).toBe("example.org");
    expect(s.library.some(a => a.pathOrUrl === "docs/good.md")).toBe(true);
    expect(s.library.some(a => a.pathOrUrl.includes("[bad]"))).toBe(false);
  });

  it("Thread 最终system/user prompt 均不注入跨会话摘录，普通主线保留摘录", async () => {
    const f = await fixture(); await f.send("主群秘密闲聊"); const lead = [...f.agents.values()][0]!;
    const actualChats = await vi.importActual<typeof ChatsModule>("../server/chats");
    vi.spyOn(botHome, "ensureBotHome").mockResolvedValue({ root: f.root, path: f.root });
    vi.spyOn(memory, "memoryFolder").mockReturnValue(f.root);
    vi.spyOn(memory, "injectedMemory").mockResolvedValue("长期岗位规则");
    const logs = vi.spyOn(memory, "recentLogEntries").mockResolvedValue([{ at: new Date(), chat: "其他会话", text: "跨会话秘密摘录", group: false }]);
    vi.spyOn(library, "linkBotSkills").mockResolvedValue(new Map());
    const create = vi.spyOn(sharedChat, "startBotChat").mockImplementation(async (_api, input) => input.agentId!);
    const relay = { mountTools: async () => null } as unknown as Relay;
    f.start.mockImplementation((host, _relay, bot, input) => actualChats.startChat(host, relay, bot, input));
    await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "隔离任务", brief: "仅允许的任务", artifact_refs: ["docs/allowed.md"] });
    const threadInput = create.mock.calls[0]![1];
    expect(threadInput.systemPrompt).not.toMatch(/跨会话秘密|主群秘密/);
    expect(threadInput.prompt).not.toMatch(/跨会话秘密|主群秘密/);
    expect(threadInput.prompt).toContain("仅允许的任务"); expect(threadInput.prompt).toContain("docs/allowed.md");
    expect(logs).not.toHaveBeenCalled();
    await actualChats.startChat(f.host, { mountTools: async () => null } as unknown as Relay, (await f.host.bot("dev"))!, { prompt: "普通主线", title: "普通主线", labels: { [ROOM_ROLE_LABEL]: "main" } });
    expect(create.mock.calls.at(-1)![1].systemPrompt).toContain("跨会话秘密摘录");
  });

  it("显式决策卡进入Needs you且优先级为权限、决策、熔断", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "决策任务", brief: "独立任务" });
    const spec = InteractionSpecSchema.parse({ kind: "confirm", title: "确认方案", actions: [{ id: "approve", label: "批准" }] });
    const mainCard = await f.interactionStore.create({ botId: "lead", agentId: lead.id, spec }, f.host.requirePaseo());
    const threadCard = await f.interactionStore.create({ botId: "dev", agentId: thread.agentId, spec }, f.host.requirePaseo());
    await f.interactionStore.create({ botId: "qa", agentId: "outside-room", spec }, f.host.requirePaseo());
    await f.store.mutate(f.roomId, s => { s.room.relayChain!.capped = true; });
    let snapshot = (await f.orchestrator.get({ roomId: f.roomId })).snapshot!;
    expect(snapshot.pendingInteractionIds.sort()).toEqual([mainCard.id, threadCard.id].sort());
    expect(snapshot.room).toMatchObject({ needsYou: true, needsYouReason: "decision" });
    f.agents.get(thread.agentId)!.pendingPermissions = [{ id: "native" }];
    snapshot = (await f.orchestrator.get({ roomId: f.roomId })).snapshot!;
    expect(snapshot.room.needsYouReason).toBe("permission");
    f.agents.get(thread.agentId)!.pendingPermissions = [];
    const response = { action: "approve", values: {}, selected: [], text: "" };
    await f.interactionStore.respond(mainCard.id, lead.id, response, f.host);
    await f.interactionStore.respond(threadCard.id, thread.agentId, response, f.host);
    snapshot = (await f.orchestrator.get({ roomId: f.roomId })).snapshot!;
    expect(snapshot.pendingInteractionIds).toEqual([]); expect(snapshot.room.needsYouReason).toBe("loop_cap");
    await f.store.mutate(f.roomId, s => { s.room.relayChain!.capped = false; });
    snapshot = (await f.orchestrator.get({ roomId: f.roomId })).snapshot!;
    expect(snapshot.room).toMatchObject({ needsYou: false, needsYouReason: null });
  });

  it("一次恢复按时间顺序补齐多个漏掉的回合且重复恢复不重发", async () => {
    const f = await fixture(); await f.send("首个任务"); const lead = [...f.agents.values()][0]!;
    const firstPrompt = lead.entries[0]!.item.text;
    await f.send("第二个任务");
    expect(f.sends).toHaveLength(0);
    lead.status = "idle";
    const first = [{ turnId: "lost-1", item: { type: "user_message", text: firstPrompt } }, { turnId: "lost-1", item: { type: "assistant_message", text: "首个恢复结果" } }];
    f.timelinePages.set(lead.id, [first]);
    await f.orchestrator.refresh(); await f.orchestrator.idle();
    const secondPrompt = f.sends.at(-1)!.text;
    const second = [{ turnId: "lost-2", item: { type: "user_message", text: secondPrompt } }, { turnId: "lost-2", item: { type: "assistant_message", text: "第二个恢复结果" } }];
    lead.status = "idle";
    f.timelinePages.set(lead.id, [first, second]);
    await f.orchestrator.refresh(); await f.orchestrator.idle(); await f.orchestrator.refresh();
    const s = (await f.store.get(f.roomId))!;
    expect(s.messages.filter(m => m.kind === "bot").map(m => m.text)).toEqual(["首个恢复结果", "第二个恢复结果"]);
    expect(s.runningBotIds).toEqual([]); expect(s.messages.some(m => m.pending)).toBe(false);
  });

  it("宿主拒收steer后恢复完整Thread状态及输入标记", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "拒收测试", brief: "旧任务" });
    await f.finish(thread.agentId, "已完成");
    const before = (await f.store.get(f.roomId))!;
    f.failSend();
    await expect(f.orchestrator.threadSteer({ roomId: f.roomId, threadId: thread.id, text: "拒收纠偏" })).rejects.toThrow("明确拒收");
    await f.orchestrator.refresh();
    const after = (await f.store.get(f.roomId))!;
    expect(after.threads[0]).toEqual(before.threads[0]);
    expect(after.room.meta).toEqual(before.room.meta);
    expect(after.room.relayChain).toEqual(before.room.relayChain);
  });

  it.each(["canceled", "failed"] as const)("无turnId的旧%s通知不能覆盖新代次完成结果", async kind => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "空回合标识", brief: "初始任务" });
    await f.orchestrator.threadSteer({ roomId: f.roomId, threadId: thread.id, text: "本代纠偏" });
    const agent = f.agents.get(thread.agentId)!; agent.status = "idle";
    agent.entries = [{ turnId: "new-generation", item: { type: "user_message", text: f.sends.at(-1)!.text } }, { turnId: "new-generation", item: { type: "assistant_message", text: "本代完成" } }];
    await f.orchestrator.finished({ agent: { id: thread.agentId } as never, turnId: null, outcome: kind === "canceled" ? { kind, reason: "旧取消" } : { kind, error: { message: "旧失败" } } });
    expect((await f.store.get(f.roomId))!.threads[0]!.status).toBe("running");
    await f.orchestrator.finished({ agent: { id: thread.agentId } as never, turnId: "new-generation", outcome: { kind: "completed" } });
    expect((await f.store.get(f.roomId))!.threads[0]).toMatchObject({ status: "finished", summaryReply: "本代完成", steerGeneration: 1 });
  });

  it("并发重复委派与显式幂等重试只创建一个Thread和Agent", async () => {
    const f = await fixture(); await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const caller = { botId: "lead", agentId: lead.id };
    const input = { bot: "dev", title: "同一请求", brief: "只能执行一次", idempotency_key: "request-one" };
    const [first, second] = await Promise.all([f.orchestrator.delegateThread(caller, input), f.orchestrator.delegateThread(caller, input)]);
    expect(first.id).toBe(second.id);
    await f.finish(first.agentId, "完成");
    expect((await f.orchestrator.delegateThread(caller, input)).id).toBe(first.id);
    const s = (await f.store.get(f.roomId))!;
    expect(s.threads).toHaveLength(1); expect(s.room.relayChain!.depth).toBe(1);
    expect(f.start.mock.calls.filter(c => c[3].labels[ROOM_ROLE_LABEL] === "thread")).toHaveLength(1);
    await expect(f.orchestrator.delegateThread(caller, { ...input, brief: "不同任务" })).rejects.toThrow("幂等键");
  });

  it("不共享历史的新主控不接收入群前Thread的自动回流", async () => {
    const f = await fixture(); await f.orchestrator.removeMember({ roomId: f.roomId, botId: "qa" });
    await f.send("开始"); const lead = [...f.agents.values()][0]!;
    const thread = await f.orchestrator.delegateThread({ botId: "lead", agentId: lead.id }, { bot: "dev", title: "旧机密任务", brief: "旧Brief" });
    await f.orchestrator.invite({ roomId: f.roomId, botIds: ["qa"], syncSummary: false });
    await f.orchestrator.update({ roomId: f.roomId, primaryBotId: "qa" });
    await f.finish(thread.agentId, "旧机密结果");
    expect((await f.store.get(f.roomId))!.room.members.find(m => m.botId === "qa")!.agentId).toBeNull();
    expect(f.start.mock.calls.some(c => c[2].id === "qa")).toBe(false);
  });

  it("Library预览读取真实文本、截断大文件、区分URL并回退摘录", async () => {
    const f = await fixture(); await f.send("预览测试"); const lead = [...f.agents.values()][0]!;
    await f.finish(lead.id, "来源消息原文");
    const textFile = join(f.root, "actual.md"), largeFile = join(f.root, "large.md"), linkFile = join(f.root, "link.md");
    await writeFile(textFile, "磁盘里的真实内容"); await writeFile(largeFile, "甲".repeat(6000)); await symlink(textFile, linkFile);
    const paths = [textFile, largeFile, "https://example.org/report", join(f.root, "missing.md"), linkFile];
    await f.store.mutate(f.roomId, s => {
      const sourceMessageId = s.messages.find(m => m.kind === "bot")!.id;
      paths.forEach((pathOrUrl, i) => s.library.push({ id: `preview-${i}`, roomId: f.roomId, kind: "doc", title: `文档${i}`, pathOrUrl, previewSnippet: "缓存摘录", authorBotId: "lead", sourceMessageId, sourceThreadId: null, createdAt: new Date().toISOString() }));
    });
    expect(await f.orchestrator.libraryPreview({ roomId: f.roomId, itemId: "preview-0" })).toMatchObject({ kind: "file", content: "磁盘里的真实内容", truncated: false });
    const large = await f.orchestrator.libraryPreview({ roomId: f.roomId, itemId: "preview-1" });
    expect(large.kind).toBe("file"); expect(large.truncated).toBe(true); expect(Buffer.byteLength(large.content)).toBeLessThanOrEqual(16 * 1024);
    expect(await f.orchestrator.libraryPreview({ roomId: f.roomId, itemId: "preview-2" })).toMatchObject({ kind: "url", content: paths[2] });
    for (const i of [3, 4]) expect(await f.orchestrator.libraryPreview({ roomId: f.roomId, itemId: `preview-${i}` })).toMatchObject({ kind: "excerpt", content: "来源消息原文" });
    await expect(f.orchestrator.libraryPreview({ roomId: f.roomId, itemId: "other-room-item" })).rejects.toThrow("不存在");
  });

  it("生命周期注册处理完成与权限通知并释放定时器", async () => {
    const f = await fixture(); const handlers = new Map<string, unknown>();
    const remove = vi.fn();
    const server = { addHook: vi.fn((name: string, handler: unknown) => { handlers.set(name, handler); return remove; }) };
    const close = registerGroupOrchestrator(server as never, f.host, f.orchestrator);
    expect([...handlers.keys()]).toEqual(["agent.turn.after", "agent.permission.before", "agent.permission.after"]);
    await close(); expect(remove).toHaveBeenCalledTimes(3);
  });

  it("群聊附件透传覆盖首次发言、续聊与纯附件发送", async () => {
    const f = await fixture();
    const firstImages = [{ data: "aW1nMQ==", mimeType: "image/png", name: "shot.png" }];
    const firstAttachments = [{ type: "uploaded_file" as const, id: "file-1", fileName: "spec.pdf", mimeType: "application/pdf", size: 1024, path: "/tmp/spec.pdf" }];
    const sentFirst = await f.orchestrator.send({ roomId: f.roomId, text: "请看图和文档", images: firstImages, attachments: firstAttachments });
    await f.orchestrator.idle();

    const firstUserMsg = sentFirst.snapshot.messages.find(m => m.kind === "user")!;
    expect(firstUserMsg.attachments).toHaveLength(2);
    expect(firstUserMsg.attachments[0]).toMatchObject({ kind: "image", name: "shot.png", mimeType: "image/png", data: "aW1nMQ==" });
    expect(firstUserMsg.attachments[1]).toMatchObject({ kind: "file", id: "file-1", name: "spec.pdf", path: "/tmp/spec.pdf" });
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.start.mock.calls[0]![3].images).toEqual([{ data: "aW1nMQ==", mimeType: "image/png" }]);
    expect(f.start.mock.calls[0]![3].attachments).toEqual(firstAttachments);

    const lead = [...f.agents.values()][0]!;
    await f.finish(lead.id, "已查看首次附件");

    // 续聊携带纯附件（空文本）
    const secondImages = [{ data: "aW1nMg==", mimeType: "image/webp", name: "only.webp" }];
    const secondAttachments = [{ type: "text" as const, mimeType: "text/plain" as const, title: "snippet.txt", text: "日志片段" }];
    const sentSecond = await f.orchestrator.send({ roomId: f.roomId, text: "", images: secondImages, attachments: secondAttachments });
    await f.orchestrator.idle();

    const secondUserMsg = sentSecond.snapshot.messages.filter(m => m.kind === "user").at(-1)!;
    expect(secondUserMsg.text).toBe("");
    expect(secondUserMsg.attachments).toHaveLength(2);
    expect(f.sends).toHaveLength(1);
    expect(f.sends[0]!.text).toContain("See the attached files.");
    expect(f.sends[0]!.options).toMatchObject({
      activeTurnBehavior: "steer",
      images: [{ data: "aW1nMg==", mimeType: "image/webp" }],
      attachments: secondAttachments,
    });
  });

  it("未启动成员切换模型仅落盘，首次唤醒与专员 Thread 均生效且不改 Bot 全局设置", async () => {
    const f = await fixture();
    const devBotBefore = structuredClone((await f.host.bot("dev"))!);
    const override = { provider: "codex", model: "gpt-5", thinkingOptionId: "high" };

    const res = await f.orchestrator.setMemberModel({ roomId: f.roomId, botId: "dev", modelOverride: override });
    expect(res.mode).toBe("persisted_only");
    expect(res.notice).toBeNull();
    expect(res.partialWarning).toBeNull();
    expect(res.snapshot.room.members.find(m => m.botId === "dev")!.modelOverride).toEqual(override);
    expect(await f.host.bot("dev")).toEqual(devBotBefore);

    // 首次唤醒 dev 主线会话，应携带 modelOverride
    await f.send("@开发 首次唤醒");
    const devStartCall = f.start.mock.calls.find(c => c[2].id === "dev")!;
    expect(devStartCall[3].modelOverride).toEqual(override);

    // 主控委派专员 Thread 给 dev，也应携带当前群的 modelOverride
    await f.send("启动主控");
    const leadAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "lead")!.agentId!;
    await f.orchestrator.delegateThread({ botId: "lead", agentId: leadAgentId }, { bot: "dev", title: "专员任务", brief: "按群内模型执行" });
    const threadStartCall = f.start.mock.calls.find(c => c[2].id === "dev" && c[3].labels[ROOM_ROLE_LABEL] === "thread")!;
    expect(threadStartCall[3].modelOverride).toEqual(override);
    expect(await f.host.bot("dev")).toEqual(devBotBefore);
  });

  it("已启动成员同 Provider 原地换模型并支持恢复 Bot 默认", async () => {
    const f = await fixture();
    await f.send("启动主控");
    const leadId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "lead")!.agentId!;
    await f.finish(leadId, "就绪");

    vi.mocked(f.daemon.setAgentThinkingOption).mockResolvedValueOnce({ message: "已切换至高强度" });
    const updated = await f.orchestrator.setMemberModel({
      roomId: f.roomId,
      botId: "lead",
      modelOverride: { provider: "claude", model: "claude-opus-4", thinkingOptionId: "high" },
    });
    expect(updated.mode).toBe("updated_in_place");
    expect(updated.notice).toBe("已切换至高强度");
    expect(updated.partialWarning).toBeNull();
    expect(f.daemon.setAgentModel).toHaveBeenCalledWith(leadId, "claude-opus-4");
    expect(f.daemon.setAgentThinkingOption).toHaveBeenCalledWith(leadId, "high");
    expect(updated.snapshot.room.members.find(m => m.botId === "lead")!.modelOverride).toEqual({
      provider: "claude",
      model: "claude-opus-4",
      thinkingOptionId: "high",
    });

    // 恢复 Bot 默认（null）
    const leadBot = (await f.host.bot("lead"))!;
    const restored = await f.orchestrator.setMemberModel({ roomId: f.roomId, botId: "lead", modelOverride: null });
    expect(restored.mode).toBe("updated_in_place");
    expect(restored.snapshot.room.members.find(m => m.botId === "lead")!.modelOverride).toBeNull();
    expect(f.daemon.setAgentModel).toHaveBeenLastCalledWith(leadId, leadBot.model ?? null);
    expect(f.daemon.setAgentThinkingOption).toHaveBeenLastCalledWith(leadId, leadBot.thinkingOptionId ?? null);
  });

  it("已启动成员跨 Provider 切换执行 Fork、保留群标签、原子更新 agentId 并校验运行中保护", async () => {
    const f = await fixture();
    vi.spyOn(botHome, "ensureBotHome").mockResolvedValue({ root: f.root, path: f.root });
    vi.spyOn(memory, "memoryFolder").mockReturnValue(f.root);
    vi.spyOn(memory, "injectedMemory").mockResolvedValue("");
    vi.spyOn(memory, "recentLogEntries").mockResolvedValue([]);
    vi.spyOn(library, "linkBotSkills").mockResolvedValue(new Map());

    await f.send("启动主控");
    const oldAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "lead")!.agentId!;

    // 运行中保护（status === "running"）
    await expect(
      f.orchestrator.setMemberModel({
        roomId: f.roomId,
        botId: "lead",
        modelOverride: { provider: "codex", model: "gpt-5", thinkingOptionId: "high" },
      }),
    ).rejects.toThrow("该成员正在回复或等待审批");

    await f.finish(oldAgentId, "本轮完成");

    // 等待权限审批时同样阻止跨 Provider 切换
    f.agents.get(oldAgentId)!.pendingPermissions = [{ id: "perm-1" }];
    await expect(
      f.orchestrator.setMemberModel({
        roomId: f.roomId,
        botId: "lead",
        modelOverride: { provider: "codex", model: "gpt-5" },
      }),
    ).rejects.toThrow("该成员正在回复或等待审批");
    f.agents.get(oldAgentId)!.pendingPermissions = [];

    // 群上下文块含 Review/QA 字样：fork 首条 prompt 带群块时，Playbook 不得因此误命中。
    (await f.host.bot("lead"))!.playbooks = [{ id: "pb-qa", name: "QA 手册", triggers: ["QA"], instructions: "FORK-PLAYBOOK-MISFIRE" }];
    const leadBotBefore = structuredClone((await f.host.bot("lead"))!);
    await f.orchestrator.update({ roomId: f.roomId, instructions: "FORK-LATEST-RULE" });
    const forked = await f.orchestrator.setMemberModel({
      roomId: f.roomId,
      botId: "lead",
      modelOverride: { provider: "codex", model: "gpt-5", thinkingOptionId: "high" },
    });
    expect(forked.mode).toBe("forked");
    const forkInput = f.workspaceCreateAgent.mock.lastCall![0] as unknown as { config: { systemPrompt: string }; prompt: string };
    expect(JSON.stringify(forkInput.config)).toContain("当前协作群实时上下文");
    expect(JSON.stringify(forkInput.config)).not.toContain("FORK-LATEST-RULE");
    expect(forkInput.prompt).toContain("FORK-LATEST-RULE");
    expect(forkInput.prompt).toMatch(/\bQA\b/);
    expect(JSON.stringify(forkInput.config)).not.toContain("FORK-PLAYBOOK-MISFIRE");
    const updatedMember = forked.snapshot.room.members.find(m => m.botId === "lead")!;
    expect(updatedMember.agentId).toBeTruthy();
    expect(updatedMember.agentId).not.toBe(oldAgentId);
    expect(updatedMember.modelOverride).toEqual({ provider: "codex", model: "gpt-5", thinkingOptionId: "high" });
    expect(await f.host.bot("lead")).toEqual(leadBotBefore);

    // 验证新 Fork 出的 Agent 携带群标签和 FORKED_FROM_LABEL
    const newAgent = f.agents.get(updatedMember.agentId!)!;
    expect(newAgent.labels).toMatchObject({
      [BOT_LABEL]: "lead",
      [ROOM_ID_LABEL]: f.roomId,
      [ROOM_ROLE_LABEL]: "main",
      [FORKED_FROM_LABEL]: oldAgentId,
    });

    // 后续群消息无缝路由到新 agentId
    await f.send("切换后的下一条消息");
    expect(f.sends.at(-1)!.id).toBe(updatedMember.agentId);

    // 跨 Provider 状态下恢复 Bot 默认应 Fork 回原 Provider
    newAgent.entries = [{ turnId: "t2", item: { type: "user_message", text: f.sends.at(-1)!.text } }];
    await f.finish(updatedMember.agentId!, "收到", "t2");
    const back = await f.orchestrator.setMemberModel({ roomId: f.roomId, botId: "lead", modelOverride: null });
    expect(back.mode).toBe("forked");
    expect(back.snapshot.room.members.find(m => m.botId === "lead")!.modelOverride).toBeNull();
    expect(back.snapshot.room.members.find(m => m.botId === "lead")!.agentId).not.toBe(updatedMember.agentId);
  });

  it("归档群拒绝切换成员模型", async () => {
    const f = await fixture();
    await f.orchestrator.update({ roomId: f.roomId, archived: true });
    await expect(
      f.orchestrator.setMemberModel({ roomId: f.roomId, botId: "lead", modelOverride: { model: "claude-opus-4" } }),
    ).rejects.toThrow("已归档");
  });

  it("get() 动态聚合群成员通过 ask_bot 派发的子会话，过滤已归档条目并支持单成员查询降级", async () => {
    const f = await fixture();
    await f.send("启动主控");
    await f.send("@开发 协助");
    const leadAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "lead")!.agentId!;
    const devAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "dev")!.agentId!;
    await f.finish(leadAgentId, "派发中");
    await f.finish(devAgentId, "收到");

    // 模拟 lead 通过 ask_bot 派发的运行中 / 待审批 / 已完成 / 已归档子会话
    f.agents.set("del-running", {
      id: "del-running",
      labels: { [BOT_LABEL]: "ext-fe", [ASKED_BY_LABEL]: "lead", [ASKED_IN_LABEL]: leadAgentId },
      title: "前端页面开发",
      status: "running",
      pendingPermissions: [],
      archivedAt: null,
      createdAt: "2026-04-01T10:00:00.000Z",
      updatedAt: "2026-04-01T10:05:00.000Z",
      entries: [],
    });
    f.agents.set("del-perm", {
      id: "del-perm",
      labels: { [BOT_LABEL]: "ext-be", [ASKED_BY_LABEL]: "lead", [ASKED_IN_LABEL]: leadAgentId },
      title: "后端接口开发",
      status: "running",
      pendingPermissions: [{ id: "p-1" }, { id: "p-2" }],
      archivedAt: null,
      createdAt: "2026-04-01T10:01:00.000Z",
      updatedAt: "2026-04-01T10:08:00.000Z",
      entries: [],
    });
    f.agents.set("del-done", {
      id: "del-done",
      labels: { [BOT_LABEL]: "ext-ops", [ASKED_BY_LABEL]: "lead", [ASKED_IN_LABEL]: leadAgentId },
      title: "构建发布脚本",
      status: "idle",
      pendingPermissions: [],
      archivedAt: null,
      createdAt: "2026-04-01T09:50:00.000Z",
      updatedAt: "2026-04-01T10:02:00.000Z",
      entries: [],
    });
    f.agents.set("del-archived", {
      id: "del-archived",
      labels: { [BOT_LABEL]: "ext-old", [ASKED_BY_LABEL]: "lead", [ASKED_IN_LABEL]: leadAgentId },
      title: "已归档委派",
      status: "idle",
      pendingPermissions: [],
      archivedAt: "2026-04-01T09:00:00.000Z",
      createdAt: "2026-04-01T08:00:00.000Z",
      updatedAt: "2026-04-01T09:00:00.000Z",
      entries: [],
    });
    // 单成员查询失败不影响其他成员
    const baseList = f.listAgents.getMockImplementation()!;
    f.listAgents.mockImplementation(async (input) => {
      if (input?.filter?.labels?.[ASKED_BY_LABEL] === "dev") throw new Error("temporary network error");
      return baseList(input);
    });

    const { snapshot } = await f.orchestrator.get({ roomId: f.roomId });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.delegations).toEqual([
      {
        agentId: "del-perm",
        requesterBotId: "lead",
        targetBotId: "ext-be",
        title: "后端接口开发",
        status: "permission",
        pendingPermissionCount: 2,
        createdAt: "2026-04-01T10:01:00.000Z",
        updatedAt: "2026-04-01T10:08:00.000Z",
      },
      {
        agentId: "del-running",
        requesterBotId: "lead",
        targetBotId: "ext-fe",
        title: "前端页面开发",
        status: "running",
        pendingPermissionCount: 0,
        createdAt: "2026-04-01T10:00:00.000Z",
        updatedAt: "2026-04-01T10:05:00.000Z",
      },
      {
        agentId: "del-done",
        requesterBotId: "lead",
        targetBotId: "ext-ops",
        title: "构建发布脚本",
        status: "finished",
        pendingPermissionCount: 0,
        createdAt: "2026-04-01T09:50:00.000Z",
        updatedAt: "2026-04-01T10:02:00.000Z",
      },
    ]);
    // 确认动态聚合不落盘污染 GroupStore
    expect((await f.store.get(f.roomId))!.delegations).toEqual([]);
  });

  it("get() 精准汇总 permissionBotIds（主线待审批 / Interaction / Thread 待审批 / ask_bot 委派待审批）", async () => {
    const f = await fixture();
    await f.send("启动主控");
    await f.send("@测试 准备");
    const leadAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "lead")!.agentId!;
    const qaAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "qa")!.agentId!;
    await f.finish(leadAgentId, "开始");
    await f.finish(qaAgentId, "就绪");

    // 1. 初始无待审批
    expect((await f.orchestrator.get({ roomId: f.roomId })).snapshot!.permissionBotIds).toEqual([]);

    // 2. 主线 Agent 待审批权限（lead）
    f.agents.get(leadAgentId)!.pendingPermissions = [{ id: "main-perm" }];
    expect((await f.orchestrator.get({ roomId: f.roomId })).snapshot!.permissionBotIds).toEqual(["lead"]);
    f.agents.get(leadAgentId)!.pendingPermissions = [];

    // 3. Thread 待审批权限（dev）
    const thread = await f.orchestrator.delegateThread(
      { botId: "lead", agentId: leadAgentId },
      { bot: "dev", title: "跑测试", brief: "执行回归" },
    );
    f.agents.get(thread.agentId)!.pendingPermissions = [{ id: "thread-perm" }];
    expect((await f.orchestrator.get({ roomId: f.roomId })).snapshot!.permissionBotIds).toEqual(["dev"]);
    f.agents.get(thread.agentId)!.pendingPermissions = [];

    // 4. 主线 Agent 待确认 Interaction（qa）
    const spec = InteractionSpecSchema.parse({
      kind: "confirm",
      title: "确认发布",
      actions: [{ id: "approve", label: "批准" }],
    });
    await f.interactionStore.create({ botId: "qa", agentId: qaAgentId, spec }, f.host.requirePaseo());
    expect((await f.orchestrator.get({ roomId: f.roomId })).snapshot!.permissionBotIds).toEqual(["qa"]);

    // 5. ask_bot 委派待审批：发起方（lead）与同群目标方（dev）一并汇总，群外目标（ext-be）不混入非群成员
    f.agents.set("del-ext-perm", {
      id: "del-ext-perm",
      labels: { [BOT_LABEL]: "ext-be", [ASKED_BY_LABEL]: "lead", [ASKED_IN_LABEL]: leadAgentId },
      title: "群外专员审批",
      status: "running",
      pendingPermissions: [{ id: "del-p1" }],
      archivedAt: null,
      createdAt: "2026-04-01T10:00:00.000Z",
      updatedAt: "2026-04-01T10:10:00.000Z",
      entries: [],
    });
    f.agents.set("del-in-perm", {
      id: "del-in-perm",
      labels: { [BOT_LABEL]: "dev", [ASKED_BY_LABEL]: "lead", [ASKED_IN_LABEL]: leadAgentId },
      title: "群内成员委派审批",
      status: "running",
      pendingPermissions: [{ id: "del-p2" }],
      archivedAt: null,
      createdAt: "2026-04-01T10:00:00.000Z",
      updatedAt: "2026-04-01T10:11:00.000Z",
      entries: [],
    });
    const permBots = (await f.orchestrator.get({ roomId: f.roomId })).snapshot!.permissionBotIds;
    expect(permBots.sort()).toEqual(["dev", "lead", "qa"]);
  });
});
