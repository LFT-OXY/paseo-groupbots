import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startChat } from "../server/chats";
import type * as ChatsModule from "../server/chats";
import { GroupOrchestrator } from "../server/group-orchestrator";
import { GroupStore } from "../server/group-store";
import { InteractionStore } from "../server/interactions";
import type { Relay } from "../server/relay";
import { BOT_LABEL, type BotGroup } from "../shared/bot";
import { ROOM_ID_LABEL, ROOM_ROLE_LABEL } from "../shared/group-room";
import * as botHome from "../server/bot-home";
import * as library from "../server/library";
import * as memory from "../server/memory";
import * as sharedChat from "../shared/chat";
import { fakeHost, makeBot } from "./helpers";

vi.mock("../server/chats", () => ({ startChat: vi.fn() }));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function fixture(options?: {
  autonomyMode?: "milestone_auto" | "full_auto";
  groups?: BotGroup[];
}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "groups-v6-")));
  const bots = [
    makeBot({ id: "pm", name: "产品总管", title: "需求分析与PRD定稿" }),
    makeBot({ id: "tech", name: "技术总管", title: "架构设计与研发调度" }),
    makeBot({ id: "be", name: "后端工程师", title: "服务端与状态机开发" }),
    makeBot({ id: "fe", name: "前端工程师", title: "界面交互与状态条实现" }),
    makeBot({ id: "qa", name: "审查与测试员", title: "代码审查与回归验收" }),
  ];
  const nowIso = "2026-12-04T00:00:00.000Z";
  const botGroups: BotGroup[] = options?.groups ?? [
    { id: "team-prod", name: "产品组", logo: null, leadId: "pm", memberIds: ["pm"], instructions: "", createdAt: nowIso, updatedAt: nowIso },
    { id: "team-dev", name: "全栈研发组", logo: null, leadId: "tech", memberIds: ["tech", "be", "fe", "qa"], instructions: "", createdAt: nowIso, updatedAt: nowIso },
  ];
  const host = fakeHost(bots);
  (await host.values())!.groups = botGroups;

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
  const reload = vi.fn(async () => {});

  const ref = (id: string) => ({
    address: { serverId: "local-daemon" },
    refresh: vi.fn(async () => (agents.has(id) ? { agent: agents.get(id)! } : null)),
    send: vi.fn(async (text: string, options: unknown) => {
      sends.push({ id, text, options });
      const agent = agents.get(id)!;
      agent.status = "running";
      agent.entries = [{ turnId: `turn-${sends.length}`, item: { type: "user_message", text } }];
    }),
    reload,
    respondToPermission: vi.fn(async () => {
      agents.get(id)!.pendingPermissions = [];
    }),
    timeline: {
      append: vi.fn(async () => {}),
      refetch: vi.fn(async () => ({
        entries: agents.get(id)?.entries ?? [],
        hasOlder: false,
        startCursor: { index: 0 },
        error: null,
      })),
    },
  });

  host.attach({
    agents: { ref, list: vi.fn(async () => ({ entries: [] })) },
    workspaces: { list: vi.fn(async () => ({ entries: [] })), create: vi.fn(async () => ({ agents: { create: vi.fn() } })) },
    projects: { list: vi.fn(async () => ({ projects: [{ projectId: "p", projectRootPath: root }] })) },
    providers: {
      snapshot: vi.fn(async () => ({
        entries: [{ provider: "claude", defaultModeId: "default", models: [{ id: "sonnet-4", isDefault: true }] }],
      })),
    },
  } as never);

  const start = vi.mocked(startChat);
  start.mockImplementation(async (_host, _relay, bot, input) => {
    const id = input.agentId!;
    agents.set(id, {
      id,
      labels: { [BOT_LABEL]: bot.id, ...input.labels },
      title: input.title,
      status: "running",
      provider: bot.provider,
      pendingPermissions: [],
      archivedAt: null,
      entries: [{ turnId: "t1", item: { type: "user_message", text: input.prompt } }],
    });
    return id;
  });

  const store = new GroupStore(root);
  const interactionStore = new InteractionStore(() => join(root, "interactions"));
  const relay = { mountTools: vi.fn(async () => null), mountApps: vi.fn(async () => null) } as unknown as Relay;
  const orchestrator = new GroupOrchestrator(host, relay, store, interactionStore);
  const { snapshot } = await orchestrator.create({
    name: "v6协作群",
    memberBotIds: ["pm", "tech", "be", "fe", "qa"],
    primaryBotId: "pm",
    ...(options?.autonomyMode ? { autonomyMode: options.autonomyMode } : {}),
  });
  const roomId = snapshot.room.id;
  cleanup.push(async () => {
    await orchestrator.stop();
    await rm(root, { recursive: true, force: true });
  });

  async function finish(
    agentId: string,
    text: string,
    turnId?: string,
    kind: "completed" | "failed" | "canceled" = "completed",
    errorMessage = "执行异常",
  ) {
    const agent = agents.get(agentId)!;
    const effectiveTurnId = turnId ?? agent.entries[0]?.turnId ?? "t1";
    const promptText = agent.entries[0]?.item.text ?? "";
    agent.status = kind === "failed" ? "error" : "idle";
    agent.entries = [
      { turnId: effectiveTurnId, item: { type: "user_message", text: promptText } },
      { turnId: effectiveTurnId, item: { type: "assistant_message", text } },
    ];
    await orchestrator.finished({
      agent: { id: agentId } as never,
      turnId: effectiveTurnId,
      outcome:
        kind === "failed"
          ? { kind, error: { message: errorMessage } }
          : kind === "canceled"
            ? { kind, reason: "取消" }
            : { kind },
    });
    await orchestrator.idle();
  }

  async function send(text: string, mentions?: string[]) {
    const result = await orchestrator.send({ roomId, text, mentions });
    await orchestrator.idle();
    return result;
  }

  return { root, host, store, interactionStore, relay, orchestrator, agents, sends, start, roomId, finish, send };
}

describe("v6.0 单入口全自动编排专项单测", () => {
  describe("1. 精准回流", () => {
    it("主线非主控派发回流给 requesterBotId，不误发 primaryBotId", async () => {
      const f = await fixture();
      await f.send("@技术总管 请安排后端实现接口");
      const techAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "tech")!.agentId!;
      await f.finish(techAgentId, "收到，我来派发后端");

      const thread = await f.orchestrator.delegateThread(
        { botId: "tech", agentId: techAgentId },
        { bot: "be", title: "实现状态机接口", brief: "实现服务端状态机" },
      );
      expect(thread.requesterBotId).toBe("tech");
      expect(thread.requesterAgentId).toBe(techAgentId);
      expect(thread.parentThreadId).toBeNull();

      await f.finish(thread.agentId, "后端接口已完成并自测通过");

      // 精准回流给技术总管，产品总管（主控）从未被唤醒
      const s = (await f.store.get(f.roomId))!;
      expect(s.room.members.find(m => m.botId === "pm")!.agentId).toBeNull();
      expect(f.start.mock.calls.some(c => c[2].id === "pm")).toBe(false);
      expect(f.sends.at(-1)?.id).toBe(techAgentId);
      expect(f.sends.at(-1)?.text).toContain("后端接口已完成并自测通过");
    });

    it("切换主控人不影响在途线程精准回流给原发起者", async () => {
      const f = await fixture();
      await f.send("@技术总管 启动研发");
      const techAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "tech")!.agentId!;
      const thread = await f.orchestrator.delegateThread(
        { botId: "tech", agentId: techAgentId },
        { bot: "be", title: "核心模块", brief: "实现核心模块" },
      );
      await f.finish(techAgentId, "已派发核心模块，等待交付");

      // 中途把主控人从 pm 切换为 qa
      await f.orchestrator.update({ roomId: f.roomId, primaryBotId: "qa" });
      await f.finish(thread.agentId, "核心模块已交付");

      const s = (await f.store.get(f.roomId))!;
      expect(s.room.primaryBotId).toBe("qa");
      expect(s.room.members.find(m => m.botId === "qa")!.agentId).toBeNull();
      expect(f.sends.at(-1)?.id).toBe(techAgentId);
      expect(f.sends.at(-1)?.text).toContain("核心模块已交付");
    });
  });

  describe("2. 多级嵌套续跑", () => {
    it("完整闭环：主线(产品) → 父线程(技术总管) → 子线程并行(后端+前端) → 续跑父线程 → 派发QA子线程 → 续跑父线程 → 回流主线(产品)", async () => {
      const f = await fixture({ autonomyMode: "full_auto" });
      await f.send("请全自动完成 v6 编排升级");
      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;

      // 第 1 轮：产品总管主线派发技术总管父线程
      const techThread = await f.orchestrator.delegateThread(
        { botId: "pm", agentId: pmAgentId },
        { bot: "tech", title: "研发统筹", brief: "拆解并完成前后端开发与QA验收" },
      );
      expect(techThread.parentThreadId).toBeNull();
      expect(techThread.relayRound).toBe(1);
      await f.finish(pmAgentId, "已派发研发统筹，等待交付");

      // 第 2 轮：技术总管父线程并行派发后端 + 前端子线程
      const beThread = await f.orchestrator.delegateThread(
        { botId: "tech", agentId: techThread.agentId },
        { bot: "be", title: "后端编排", brief: "实现精准回流与并行汇聚" },
      );
      const feThread = await f.orchestrator.delegateThread(
        { botId: "tech", agentId: techThread.agentId },
        { bot: "fe", title: "前端状态条", brief: "实现自治模式与暂停接力UI" },
      );
      expect(beThread.parentThreadId).toBe(techThread.id);
      expect(feThread.parentThreadId).toBe(techThread.id);
      expect(beThread.batchId).toBe(feThread.batchId);
      expect((await f.store.get(f.roomId))!.room.relayChain!.depth).toBe(2);

      // 技术总管父线程首轮发言结束（进入等待子线程状态），此时绝不能提前回流产品总管
      await f.finish(techThread.agentId, "已并行派发前后端，等待交付", "t1");
      expect(f.sends.filter(s => s.id === pmAgentId)).toHaveLength(0);

      // 后端先完工：静默更新卡片，不唤醒技术总管也不唤醒产品总管
      await f.finish(beThread.agentId, "后端已完成 server/group-orchestrator.ts");
      expect(f.sends.filter(s => s.id === techThread.agentId)).toHaveLength(0);
      expect(f.sends.filter(s => s.id === pmAgentId)).toHaveLength(0);

      // 前端完工：汇聚完成，一次性续跑技术总管父线程（不唤醒产品总管）
      await f.finish(feThread.agentId, "前端已完成 client/group/ 状态条");
      const techSteersAfterDev = f.sends.filter(s => s.id === techThread.agentId);
      expect(techSteersAfterDev).toHaveLength(1);
      expect(techSteersAfterDev[0]!.text).toContain("后端已完成");
      expect(techSteersAfterDev[0]!.text).toContain("前端已完成");
      expect(techSteersAfterDev[0]!.options).toMatchObject({ activeTurnBehavior: "steer" });
      expect(f.sends.filter(s => s.id === pmAgentId)).toHaveLength(0);

      let s = (await f.store.get(f.roomId))!;
      const resumedTech = s.threads.find(t => t.id === techThread.id)!;
      expect(resumedTech.status).toBe("running");
      expect(resumedTech.endedAt).toBeNull();
      expect(resumedTech.steerGeneration).toBe(1);

      // 第 3 轮：技术总管父线程续跑中继续派发 QA 子线程
      const qaThread = await f.orchestrator.delegateThread(
        { botId: "tech", agentId: techThread.agentId },
        { bot: "qa", title: "QA回归验收", brief: "执行全量单测与验收" },
      );
      expect(qaThread.parentThreadId).toBe(techThread.id);
      expect(qaThread.batchId).not.toBe(beThread.batchId);
      expect((await f.store.get(f.roomId))!.room.relayChain!.depth).toBe(3);

      // 技术总管续跑第 1 轮结束，等待 QA
      await f.finish(techThread.agentId, "已派发 QA 验收");
      expect(f.sends.filter(s => s.id === pmAgentId)).toHaveLength(0);

      // QA 完工：再次续跑技术总管父线程
      await f.finish(qaThread.agentId, "全量单测与端到端验收全部通过");
      const techSteersAfterQa = f.sends.filter(s => s.id === techThread.agentId);
      expect(techSteersAfterQa).toHaveLength(2);
      expect(techSteersAfterQa[1]!.text).toContain("全量单测与端到端验收全部通过");
      expect(f.sends.filter(s => s.id === pmAgentId)).toHaveLength(0);

      // 技术总管父线程输出最终交付结论，此时无未结子线程，自动回流产品总管主线
      await f.finish(techThread.agentId, "前后端实现与QA验收均已闭环交付");
      const pmCallbacks = f.sends.filter(s => s.id === pmAgentId);
      expect(pmCallbacks).toHaveLength(1);
      expect(pmCallbacks[0]!.text).toContain("前后端实现与QA验收均已闭环交付");

      s = (await f.store.get(f.roomId))!;
      expect(s.threads.find(t => t.id === techThread.id)!.status).toBe("finished");
    });

    it("用户手动停止父线程后，子线程完成不会复活已取消的父线程", async () => {
      const f = await fixture();
      await f.send("启动任务");
      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;
      const techThread = await f.orchestrator.delegateThread(
        { botId: "pm", agentId: pmAgentId },
        { bot: "tech", title: "父线程", brief: "统筹" },
      );
      const beThread = await f.orchestrator.delegateThread(
        { botId: "tech", agentId: techThread.agentId },
        { bot: "be", title: "子线程", brief: "实现" },
      );

      await f.orchestrator.threadStop({ roomId: f.roomId, threadId: techThread.id });
      expect((await f.store.get(f.roomId))!.threads.find(t => t.id === techThread.id)!.status).toBe("canceled");

      await f.finish(beThread.agentId, "子线程后完成");
      const s = (await f.store.get(f.roomId))!;
      expect(s.threads.find(t => t.id === techThread.id)!.status).toBe("canceled");
      expect(f.sends.filter(send => send.id === techThread.agentId)).toHaveLength(0);
    });

    it("父线程底层 Agent 不可用（已归档）时降级回流主线并附带降级说明", async () => {
      const f = await fixture();
      await f.send("启动任务");
      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;
      const techThread = await f.orchestrator.delegateThread(
        { botId: "pm", agentId: pmAgentId },
        { bot: "tech", title: "技术统筹", brief: "统筹" },
      );
      const beThread = await f.orchestrator.delegateThread(
        { botId: "tech", agentId: techThread.agentId },
        { bot: "be", title: "后端实现", brief: "实现" },
      );

      // 模拟父线程底层 Agent 意外被归档
      f.agents.get(techThread.agentId)!.archivedAt = "2026-12-04T01:00:00.000Z";

      await f.finish(beThread.agentId, "后端已完成交付");

      // 降级回流到技术总管主线会话，并附带降级说明
      const techMainStart = f.start.mock.calls.find(c => c[2].id === "tech" && c[3].labels[ROOM_ROLE_LABEL] === "main");
      expect(techMainStart).toBeDefined();
      expect(techMainStart![3].prompt).toContain("父线程降级回流");
      expect(techMainStart![3].prompt).toContain("后端已完成交付");
      const s = (await f.store.get(f.roomId))!;
      expect(s.threads.find(t => t.id === techThread.id)!.status).toBe("error");
    });
  });

  describe("3. 并行汇聚与去重", () => {
    it("同 batchId 多线程先后/并发完成时仅触发一次打包回流，单线程完成主群静默", async () => {
      const f = await fixture();
      await f.send("并行研发");
      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;

      const t1 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "be", title: "后端", brief: "写接口" });
      const t2 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "fe", title: "前端", brief: "写页面" });
      expect(t1.batchId).toBe(t2.batchId);
      await f.finish(pmAgentId, "已并行派发，等待交付");

      const botMsgCountBefore = (await f.store.get(f.roomId))!.messages.filter(m => m.kind === "bot").length;

      // 第 1 个线程完成：折叠卡刷新，但不唤醒主线也不新增主群 bot 气泡
      await f.finish(t1.agentId, "后端交付完毕");
      let s = (await f.store.get(f.roomId))!;
      expect(s.threads.find(t => t.id === t1.id)!.status).toBe("finished");
      expect(s.messages.find(m => m.threadId === t1.id)!.text).toContain("后端交付完毕");
      expect(s.messages.filter(m => m.kind === "bot")).toHaveLength(botMsgCountBefore);
      expect(f.sends.filter(send => send.id === pmAgentId)).toHaveLength(0);

      // 第 2 个线程完成：仅触发一次打包回流
      await f.finish(t2.agentId, "前端交付完毕");
      const pmSends = f.sends.filter(send => send.id === pmAgentId);
      expect(pmSends).toHaveLength(1);
      expect(pmSends[0]!.text).toContain("后端交付完毕");
      expect(pmSends[0]!.text).toContain("前端交付完毕");

      // 重复触发 finished 或重启刷新均不重复回流
      await f.orchestrator.finished({ agent: { id: t2.agentId } as never, turnId: "t1", outcome: { kind: "completed" } });
      const restarted = new GroupOrchestrator(f.host, f.relay, f.store, f.interactionStore);
      await restarted.refresh();
      await restarted.stop();
      expect(f.sends.filter(send => send.id === pmAgentId)).toHaveLength(1);
    });

    it("部分线程 error 不卡死汇聚，且回执醒目标注错误信息", async () => {
      const f = await fixture();
      await f.send("并行执行");
      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;
      const t1 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "be", title: "后端", brief: "任务1" });
      const t2 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "fe", title: "前端", brief: "任务2" });
      await f.finish(pmAgentId, "已并行派发，等待交付");

      await f.finish(t1.agentId, "", "t1", "failed", "数据库连接超时");
      expect(f.sends.filter(send => send.id === pmAgentId)).toHaveLength(0);

      await f.finish(t2.agentId, "前端顺利完成");
      const pmSends = f.sends.filter(send => send.id === pmAgentId);
      expect(pmSends).toHaveLength(1);
      expect(pmSends[0]!.text).toContain("执行失败");
      expect(pmSends[0]!.text).toContain("数据库连接超时");
      expect(pmSends[0]!.text).toContain("前端顺利完成");
    });

    it("线程处于 permission 审批态不视为终态，批准跑完后再统一汇聚", async () => {
      const f = await fixture();
      await f.send("并行带审批");
      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;
      const t1 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "be", title: "后端", brief: "需权限" });
      const t2 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "fe", title: "前端", brief: "普通" });
      await f.finish(pmAgentId, "已并行派发，等待交付");

      // t1 进入 permission 态
      f.agents.get(t1.agentId)!.pendingPermissions = [{ id: "perm-1" }];
      await f.orchestrator.permission(t1.agentId);
      expect((await f.store.get(f.roomId))!.threads.find(t => t.id === t1.id)!.status).toBe("permission");

      // t2 结束，但 t1 仍在等待审批，绝不提前汇聚
      await f.finish(t2.agentId, "前端完了");
      expect(f.sends.filter(send => send.id === pmAgentId)).toHaveLength(0);

      // 批准权限后 t1 跑完，触发汇聚
      f.agents.get(t1.agentId)!.pendingPermissions = [];
      await f.orchestrator.permission(t1.agentId);
      await f.finish(t1.agentId, "后端审批后完成");
      expect(f.sends.filter(send => send.id === pmAgentId)).toHaveLength(1);
      expect(f.sends.filter(send => send.id === pmAgentId)[0]!.text).toContain("后端审批后完成");
    });

    it("wait_for_batch: false 独立即时回调，不阻塞也不合并进批次", async () => {
      const f = await fixture();
      await f.send("混合派发");
      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;
      const batched = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "be", title: "常规批次", brief: "慢任务" });
      const solo = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "fe", title: "加急任务", brief: "即时回报", wait_for_batch: false });
      expect(solo.batchId).not.toBe(batched.batchId);
      await f.finish(pmAgentId, "已派发常规和加急任务");

      // solo 完成立刻回流，不等 batched
      await f.finish(solo.agentId, "加急已完成");
      expect(f.sends.filter(send => send.id === pmAgentId)).toHaveLength(1);
      expect(f.sends.filter(send => send.id === pmAgentId)[0]!.text).toContain("加急已完成");
    });
  });

  describe("4. 分层熔断与暂停/恢复", () => {
    it("并行派发 3 个线程仅计 1 轮 depth；默认上限 8 轮顺畅跑完 6 轮串行；嵌套深度超过 4 层被拒绝", async () => {
      const f = await fixture();
      await f.send("启动流水线");
      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;

      // 第 1 轮：并行派发 3 个线程仅占 1 轮 depth
      const p1 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "be", title: "并行1", brief: "1" });
      const p2 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "fe", title: "并行2", brief: "2" });
      const p3 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "qa", title: "并行3", brief: "3" });
      expect((await f.store.get(f.roomId))!.room.relayChain!.depth).toBe(1);
      await f.finish(p1.agentId, "ok1");
      await f.finish(p2.agentId, "ok2");
      await f.finish(p3.agentId, "ok3");

      // 再顺畅跑完 5 轮串行（共 6 轮），不触发默认 8 轮熔断
      for (let round = 2; round <= 6; round++) {
        const t = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "tech", title: `第${round}轮`, brief: `串行${round}` });
        await f.finish(t.agentId, `第${round}轮完成`);
        expect((await f.store.get(f.roomId))!.room.relayChain!.depth).toBe(round);
      }
      expect((await f.store.get(f.roomId))!.room.relayChain!.capped).toBe(false);

      // 嵌套深度：主线发起第 1 层 -> 第 2 -> 第 3 -> 第 4 层均允许，第 5 层被拒绝
      await f.send("测试嵌套上限");
      const d1 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "tech", title: "L1", brief: "1" });
      const d2 = await f.orchestrator.delegateThread({ botId: "tech", agentId: d1.agentId }, { bot: "be", title: "L2", brief: "2" });
      const d3 = await f.orchestrator.delegateThread({ botId: "be", agentId: d2.agentId }, { bot: "fe", title: "L3", brief: "3" });
      const d4 = await f.orchestrator.delegateThread({ botId: "fe", agentId: d3.agentId }, { bot: "qa", title: "L4", brief: "4" });
      await expect(
        f.orchestrator.delegateThread({ botId: "qa", agentId: d4.agentId }, { bot: "tech", title: "L5", brief: "5" }),
      ).rejects.toThrow("嵌套深度已达上限");
    });

    it("autoRelayPaused 拦截回流，恢复为 false 后自动续跑，用户发新消息自动解除暂停", async () => {
      const f = await fixture();
      await f.send("开始工作");
      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;
      const t1 = await f.orchestrator.delegateThread({ botId: "pm", agentId: pmAgentId }, { bot: "be", title: "暂停测试", brief: "开发" });
      await f.finish(pmAgentId, "已派发，等待交付");

      // 暂停自动接力
      await f.orchestrator.update({ roomId: f.roomId, autoRelayPaused: true });
      expect((await f.store.get(f.roomId))!.room.autoRelayPaused).toBe(true);

      // 线程完工：卡片更新，但不唤醒发起者
      await f.finish(t1.agentId, "暂停期间完成的结果");
      expect((await f.store.get(f.roomId))!.threads[0]!.status).toBe("finished");
      expect(f.sends.filter(send => send.id === pmAgentId)).toHaveLength(0);

      // 恢复自动接力：立即补发汇聚回流
      await f.orchestrator.update({ roomId: f.roomId, autoRelayPaused: false });
      await f.orchestrator.idle();
      expect((await f.store.get(f.roomId))!.room.autoRelayPaused).toBe(false);
      expect(f.sends.filter(send => send.id === pmAgentId)).toHaveLength(1);
      expect(f.sends.filter(send => send.id === pmAgentId)[0]!.text).toContain("暂停期间完成的结果");

      // 再次暂停后，用户发新消息自动解除暂停
      await f.orchestrator.update({ roomId: f.roomId, autoRelayPaused: true });
      expect((await f.store.get(f.roomId))!.room.autoRelayPaused).toBe(true);
      await f.send("我来接管并下达新指令");
      expect((await f.store.get(f.roomId))!.room.autoRelayPaused).toBe(false);
    });

    it("旧快照缺省 v6 新字段时平滑兼容加载与回流", async () => {
      const f = await fixture();
      // 模拟落盘的 v5.3 旧快照（不含 autonomyMode、autoRelayPaused、parentThreadId、batchId、requesterAgentId、relayRound）
      const roomFile = join(f.root, f.roomId, "room.json");
      const threadsFile = join(f.root, f.roomId, "threads.json");
      const current = (await f.store.get(f.roomId))!;
      const legacyRoom = { ...current.room } as Record<string, unknown>;
      delete legacyRoom.autonomyMode;
      delete legacyRoom.autoRelayPaused;
      await writeFile(roomFile, JSON.stringify(legacyRoom, null, 2));
      await writeFile(
        threadsFile,
        JSON.stringify([
          {
            id: "thread-legacy-1",
            roomId: f.roomId,
            requesterBotId: "pm",
            targetBotId: "be",
            agentId: "agent-legacy-1",
            title: "旧版线程",
            brief: "旧版任务",
            artifactRefs: [],
            status: "finished",
            summaryReply: "旧版结果",
            error: null,
            stepCount: 1,
            steerGeneration: 0,
            sourceMessageId: null,
            createdAt: current.room.createdAt,
            updatedAt: current.room.updatedAt,
            endedAt: current.room.updatedAt,
          },
        ]),
      );

      const loaded = (await new GroupStore(f.root).get(f.roomId))!;
      expect(loaded.room.autonomyMode).toBe("milestone_auto");
      expect(loaded.room.autoRelayPaused).toBe(false);
      expect(loaded.threads[0]).toMatchObject({
        id: "thread-legacy-1",
        requesterAgentId: null,
        parentThreadId: null,
        batchId: null,
        relayRound: 0,
      });
    });
  });

  describe("5. 动态花名册与自治模式注入", () => {
    it("主线与工作线程 Prompt 均包含实时群成员名单（含分组与职责）与自治模式指引，成员变更与切换模式即时生效", async () => {
      const f = await fixture({ autonomyMode: "milestone_auto" });

      // 接入真实 startChat 校验 systemPrompt 注入
      const actualChats = await vi.importActual<typeof ChatsModule>("../server/chats");
      vi.spyOn(botHome, "ensureBotHome").mockResolvedValue({ root: f.root, path: f.root });
      vi.spyOn(memory, "memoryFolder").mockReturnValue(f.root);
      vi.spyOn(memory, "injectedMemory").mockResolvedValue("");
      vi.spyOn(memory, "recentLogEntries").mockResolvedValue([]);
      vi.spyOn(library, "linkBotSkills").mockResolvedValue(new Map());
      const startBotChatSpy = vi.spyOn(sharedChat, "startBotChat").mockImplementation(async (_api, input) => {
        const id = input.agentId!;
        f.agents.set(id, {
          id,
          labels: { [BOT_LABEL]: input.bot.id, ...input.labels },
          title: input.title ?? "",
          status: "running",
          provider: input.bot.provider,
          pendingPermissions: [],
          archivedAt: null,
          entries: [{ turnId: "t1", item: { type: "user_message", text: input.prompt } }],
        });
        return id;
      });
      f.start.mockImplementation((host, _relay, bot, input) => actualChats.startChat(host, f.relay, bot, input));

      // 1. 主线首次创建：systemPrompt 与 prompt 均含花名册（含分组、职责）与 milestone_auto 指引
      await f.send("启动需求讨论");
      const mainCall = startBotChatSpy.mock.calls[0]![1];
      expect(mainCall.systemPrompt).toContain("v6协作群");
      expect(mainCall.systemPrompt).toContain("milestone_auto");
      expect(mainCall.systemPrompt).toContain("产品组");
      expect(mainCall.systemPrompt).toContain("全栈研发组");
      expect(mainCall.systemPrompt).toContain("架构设计与研发调度");
      expect(mainCall.systemPrompt).toContain("group_delegate");
      expect(mainCall.systemPrompt).toContain("严禁在回复中要求用户手动 `@`");

      const pmAgentId = (await f.store.get(f.roomId))!.room.members.find(m => m.botId === "pm")!.agentId!;

      // 2. 切换自治模式为 full_auto 并移除成员 fe，下一次派发工作线程立刻感知
      await f.orchestrator.update({ roomId: f.roomId, autonomyMode: "full_auto" });
      await f.orchestrator.removeMember({ roomId: f.roomId, botId: "fe" });

      const thread = await f.orchestrator.delegateThread(
        { botId: "pm", agentId: pmAgentId },
        { bot: "tech", title: "研发执行", brief: "执行开发" },
      );
      const threadCall = startBotChatSpy.mock.calls.at(-1)![1];
      const threadGroupSection = threadCall.systemPrompt.slice(threadCall.systemPrompt.indexOf("当前协作群实时上下文："));
      expect(threadGroupSection).toContain("full_auto");
      expect(threadGroupSection).toContain("产品总管");
      expect(threadGroupSection).toContain("后端工程师");
      expect(threadGroupSection).not.toContain("前端工程师");
      await f.finish(pmAgentId, "已派发研发执行");

      // 3. 线程完工回流主线：行动导向回执包含最新花名册、full_auto 且严禁诱导手动 @
      await f.finish(thread.agentId, "研发已交付");
      const callbackPrompt = f.sends.at(-1)!.text;
      expect(callbackPrompt).toContain("full_auto");
      expect(callbackPrompt).not.toContain("前端工程师");
      expect(callbackPrompt).toContain("直接调用 `group_delegate`");
      expect(callbackPrompt).toContain("严禁要求用户手动 `@`");
      expect(callbackPrompt).not.toContain("请汇总：");
    });
  });
});
