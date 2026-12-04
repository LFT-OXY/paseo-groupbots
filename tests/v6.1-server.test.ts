import { mkdtemp, readFile, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeHost, makeBot, NOW } from "./helpers";
import { EMPTY_LIBRARY, type BotGroup } from "../shared/bot";
import { chatScopeOf, teamPrompt } from "../shared/groups";
import { botToolsPrompt } from "../shared/bot-tools";
import { GroupRoomSchema, ROOM_ID_LABEL, ROOM_ROLE_LABEL } from "../shared/group-room";
import { systemPrompt } from "../server/prompt";
import * as chats from "../server/chats";
import * as sharedChat from "../shared/chat";
import * as memory from "../server/memory";
import * as library from "../server/library";
import * as home from "../server/bot-home";
import { GroupStore } from "../server/group-store";
import { GroupOrchestrator } from "../server/group-orchestrator";
import { attachGroupOrchestrator } from "../server/tools/group";
import { BOT_TOOLS } from "../server/tools";
import { roomProposalIds } from "../server/proposals";
import { localDay, logLine, parseLog, recentWork } from "../shared/activity";
import * as transfer from "../server/transfer";
import { TRANSFER_PROPOSAL_CARD } from "../shared/handoff";
import type { Relay } from "../server/relay";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); vi.restoreAllMocks(); });
const team: BotGroup = { id: "team", name: "研发", leadId: "lead", memberIds: ["lead", "dev"], logo: null, instructions: "共享规则", createdAt: NOW, updatedAt: NOW };
const oldLead = `You are the Chief of Staff of the "研发" team and the user's main contact for it. Own the outcome: understand the request, decide what to handle yourself, hand parts to the teammates who fit them with ask_bot when that helps, and return one concise answer. Don't delegate trivial work to look busy, and never invent a teammate's progress or result.`;
const oldTools = `Your own tools come from the MCP server "bots". Use propose_routine for your own recurring or webhook-started work (rather than Paseo schedules) and propose_skill to keep a way of working for next time. Use list_routines for your schedules and run history; run_routine starts an existing routine and cancel_routine_run stops its active run when the user asks. Keep the same run request key when retrying. When the user asks you to set up or change bots, teams, skills, MCP servers or defaults, read get_setup and put all the changes in one propose_changes call. The user confirms proposals on a card in the chat. Use show_card to present an editable draft, an action to confirm, choices, or a short form. Finish your turn after showing a card; the user's answer arrives in this chat. Cards must not request passwords or secrets. Use propose_transfer to offer a one-click handoff card when work should move to another bot or team lead as a normal top-level chat (the user confirms before anything is created). Use search_chats to look through your past chats and daily log, and list_bots to see the other bots, ask_bot to ask one for help (pass chat_id only to continue a delegation from this same conversation), and check_chat to read its progress and parent_chat_id. Before continuing or checking delegated tasks, use list_delegations to find this conversation's accurate chat_id; do not guess from memory or another project. Omit chat_id for a new task.`;

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "v61-server-")));
  const playbooks = [{ id: "prd", name: "需求", triggers: ["PRD"], instructions: "需求手册" }, { id: "verify", name: "复验", triggers: ["复验"], instructions: "复验手册" }];
  const bots = [makeBot({ id: "lead", name: "总管", playbooks }), makeBot({ id: "dev", name: "Dev", playbooks }), makeBot({ id: "outside", name: "外部" })];
  const host = fakeHost(bots);
  (await host.values())!.groups = [team];
  const append = vi.fn(async () => {});
  host.attach({ agents: { ref: () => ({ address: { serverId: "local" }, refresh: async () => null, timeline: { append } }) }, config: { get: async () => ({ config: {} }) } } as never);
  vi.spyOn(memory, "injectedMemory").mockResolvedValue("");
  vi.spyOn(memory, "recentLogEntries").mockResolvedValue([]);
  vi.spyOn(memory, "memoryFolder").mockReturnValue("/test/memory");
  vi.spyOn(library, "linkBotSkills").mockResolvedValue(new Map());
  vi.spyOn(home, "ensureBotHome").mockResolvedValue({ path: root, root });
  const start = vi.spyOn(sharedChat, "startBotChat").mockImplementation(async (_paseo, input) => input.agentId!);
  const relay = { mountTools: async () => null, mountApps: async () => null } as unknown as Relay;
  const pendingIds = vi.fn(async (_ids: ReadonlySet<string>) => [] as string[]);
  const store = new GroupStore(root);
  const orchestrator = new GroupOrchestrator(host, relay, store, { pendingIds: async () => [] }, undefined, { pendingIds });
  attachGroupOrchestrator(host, orchestrator);
  const { snapshot } = await orchestrator.create({ name: "PRD 审查 QA", memberBotIds: ["lead", "dev"], primaryBotId: "lead", instructions: "仅用隔离环境" });
  vi.spyOn(host, "chatOf").mockImplementation(async agentId => ({ botId: "lead", labels: { [ROOM_ID_LABEL]: snapshot.room.id, [ROOM_ROLE_LABEL]: "main" }, agentId }) as never);
  const delegate = async (brief: string) => orchestrator.delegateThread({ botId: "lead", agentId: (await store.get(snapshot.room.id))!.room.members[0]!.agentId! }, { bot: "dev", title: "任务", brief });
  cleanups.push(async () => { await orchestrator.stop(); await rm(root, { recursive: true, force: true }); });
  return { root, bots, host, relay, store, orchestrator, roomId: snapshot.room.id, start, append, pendingIds, delegate };
}

describe("v6.1 服务端场景隔离", () => {
  it("普通 job 派发前刷新指令，创建回执恢复不改写原输入", async () => {
    const f = await fixture();
    const paused = vi.spyOn(f.orchestrator as never as { flush(id: string): Promise<void> }, "flush").mockResolvedValue();
    await f.orchestrator.send({ roomId: f.roomId, text: "排队正文" }); await f.orchestrator.idle();
    await f.orchestrator.update({ roomId: f.roomId, instructions: "派发时新规则" });
    paused.mockRestore();
    await f.orchestrator.get({ roomId: f.roomId }); await f.orchestrator.idle();
    expect(f.start.mock.lastCall![1].prompt).toContain("派发时新规则");
    expect(f.start.mock.lastCall![1].systemPrompt).not.toContain("派发时新规则");
    const original = f.start.mock.lastCall![1];
    const send = vi.fn();
    f.host.attach({ agents: { ref: () => ({ refresh: async () => ({ agent: { labels: { ...original.labels, "paseo-bots.bot": "lead" } } }), send, timeline: { refetch: async () => ({ entries: [], hasOlder: false }) } }) } } as never);
    await f.store.mutate(f.roomId, s => { const state = s.room.meta!.groupRuntime as { jobs: { sent: boolean }[] }; state.jobs[0]!.sent = false; });
    await f.orchestrator.update({ roomId: f.roomId, instructions: "" });
    await f.orchestrator.get({ roomId: f.roomId }); await f.orchestrator.idle();
    const state = (await f.store.get(f.roomId))!.room.meta!.groupRuntime as { jobs: { prompt: string }[] };
    expect(state.jobs[0]!.prompt).toBe(original.prompt);
    expect(send).not.toHaveBeenCalled();
    await f.orchestrator.finished({ agent: { id: original.agentId! } as never, turnId: "initial", outcome: { kind: "canceled", reason: "首轮已结束" } });
    await f.orchestrator.idle();
    await f.orchestrator.send({ roomId: f.roomId, text: "清空后的消息" }); await f.orchestrator.idle();
    expect(send.mock.lastCall![0]).toContain("以本条为准）：\n（当前未设置）");
  });

  it("转交卡持久化、决议消退、写入失败补偿与不可读守卫", async () => {
    const f = await fixture();
    const tool = BOT_TOOLS.find(t => t.name === "propose_transfer")!;
    const caller = { host: f.host, bot: f.bots[0]!, relay: f.relay, agentId: "main" };
    const input = { target_bot: "outside", title: "转交", summary: "任务", include_context: false };
    await tool.run(input, caller);
    const card = (await f.store.get(f.roomId))!.pendingTransferProposals[0]!;
    expect(f.append).toHaveBeenLastCalledWith(expect.objectContaining({ data: card }));
    expect((await new GroupStore(f.root).get(f.roomId))!.pendingTransferProposals).toEqual([card]);
    f.host.attach({ agents: { ref: () => ({
      refresh: async () => ({ agent: { labels: { "paseo-bots.bot": "lead" } } }),
      timeline: { append: f.append, refetch: async () => ({ entries: [{ item: { type: "plugin", id: `transfer-proposal:${card.proposalId}`, ...TRANSFER_PROPOSAL_CARD, data: card } }], hasOlder: false }) },
    }) } } as never);
    await transfer.dismissTransferProposal(f.host, { sourceBotId: "lead", sourceAgentId: "main", proposalId: card.proposalId });
    expect((await transfer.transferDecision(f.host, "main", card.proposalId))!.status).toBe("dismissed");
    expect((await f.orchestrator.get({ roomId: f.roomId })).snapshot!.pendingTransferProposals).toEqual([]);
    f.append.mockRejectedValueOnce(new Error("时间线失败"));
    await expect(tool.run(input, caller)).rejects.toThrow("时间线失败");
    expect((await f.store.get(f.roomId))!.pendingTransferProposals).toEqual([]);
    expect((await f.store.get(f.roomId))!.room.needsYou).toBe(false);
    const decisionRead = vi.spyOn(transfer, "transferDecision");
    await f.orchestrator.trackTransferProposal(f.roomId, card);
    await f.orchestrator.trackTransferProposal(f.roomId, card);
    expect((await f.store.get(f.roomId))!.pendingTransferProposals).toEqual([card]);
    const newCard = { ...card, proposalId: "tp-concurrent" };
    decisionRead.mockImplementationOnce(async () => {
      await f.orchestrator.trackTransferProposal(f.roomId, newCard);
      return { ...card, status: "dismissed" };
    });
    expect((await f.orchestrator.get({ roomId: f.roomId })).snapshot!.pendingTransferProposals).toEqual([newCard]);
    decisionRead.mockRestore();
    vi.spyOn(f.store, "get").mockRejectedValueOnce(new Error("不可读"));
    await expect(tool.run(input, caller)).rejects.toThrow("无法核实当前协作群成员");
    f.bots[1]!.name = "Alpha";
    for (const target_bot of ["dev", " alpha "]) await expect(tool.run({ ...input, target_bot }, caller)).rejects.toThrow("已在当前协作群内");
    f.bots[2]!.name = "Alpha";
    await expect(tool.run({ ...input, target_bot: "Alpha" }, caller)).rejects.toThrow("请使用成员 ID");
  });
  it("群日志保留可搜索原文但不进入任何完整系统提示", async () => {
    const f = await fixture();
    const at = new Date(); at.setSeconds(0, 0);
    const ordinary = logLine({ at, chat: "私聊", reply: "普通工作记录", tools: [] })!;
    expect(ordinary).toBe(`- ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")} · from chat "私聊" · 普通工作记录`);
    const group = logLine({ at, chat: "源群", reply: "GROUP-SECRET-794", tools: [], group: true })!;
    const entries = parseLog(localDay(at), `${ordinary}\n${group}`);
    expect(entries.map(e => e.group)).toEqual([false, true]);
    expect(entries[1]!.text).toContain("GROUP-SECRET-794");
    expect(recentWork(entries, at).join("\n")).not.toContain("GROUP-SECRET-794");
    vi.mocked(memory.recentLogEntries).mockResolvedValue(entries);
    for (const chatScope of ["direct", "group_main"] as const) {
      const result = await systemPrompt({ bot: f.bots[0]!, local: true, chatScope }, EMPTY_LIBRARY, f.host.requirePaseo(), await f.host.values());
      expect(result.systemPrompt).not.toContain("GROUP-SECRET-794");
      expect(result.systemPrompt).toContain("普通工作记录");
    }
  });
  it("完整 direct 提示逐字保留，群场景裁剪团队及工具段", async () => {
    const f = await fixture();
    const direct = await systemPrompt({ bot: f.bots[0]!, local: true }, EMPTY_LIBRARY, f.host.requirePaseo(), await f.host.values());
    const oldTeam = `${oldLead}\n\nTeammates:\n- Dev\n\nShared instructions for the team. The user manages them for every bot on the team; you can't edit them.\n共享规则`;
    expect(teamPrompt(team, f.bots[0]!, f.bots)).toBe(oldTeam);
    expect(botToolsPrompt(true)).toBe(oldTools);
    expect(direct.systemPrompt).toBe(direct.sections.map(s => s.title === "Team" ? oldTeam : s.title === "Bot tools" ? oldTools : s.text).join("\n\n"));
    for (const scope of ["group_main", "group_thread"] as const) {
      const result = await systemPrompt({ bot: f.bots[0]!, local: true, chatScope: scope }, EMPTY_LIBRARY, f.host.requirePaseo(), await f.host.values());
      expect(result.systemPrompt).not.toContain("user's main contact");
      const sections = result.sections.filter(s => ["Team", "Bot tools"].includes(s.title)).map(s => s.text).join("\n");
      expect(sections).toContain("group_delegate");
      if (scope === "group_thread") expect(sections).not.toMatch(/ask_bot|propose_transfer/i);
      await chats.startChat(f.host, f.relay, f.bots[0]!, { prompt: "你好", title: "测试", labels: { [ROOM_ID_LABEL]: f.roomId, [ROOM_ROLE_LABEL]: scope === "group_main" ? "main" : "thread" } });
      expect(f.start.mock.lastCall![1].systemPrompt).toBe(result.systemPrompt);
    }
    const directLabels: (Record<string, string> | null | undefined)[] = [undefined, null, {}, { [ROOM_ROLE_LABEL]: "main" }, { [ROOM_ID_LABEL]: "x", [ROOM_ROLE_LABEL]: "other" }];
    for (const labels of directLabels) expect(chatScopeOf(labels)).toBe("direct");
    expect(chatScopeOf({ [ROOM_ID_LABEL]: "x", [ROOM_ROLE_LABEL]: "thread" })).toBe("group_thread");
    expect(botToolsPrompt(false, "group_thread")).not.toMatch(/ask_bot|propose_transfer/i);
  });

  it("Playbook 仅按纯用户增量和线程 Brief 匹配，旧 job 不匹配", async () => {
    const f = await fixture();
    await f.orchestrator.send({ roomId: f.roomId, text: "你好" }); await f.orchestrator.idle();
    expect(f.start.mock.lastCall![1].systemPrompt).not.toContain("需求手册");
    const snap = (await f.store.get(f.roomId))!;
    const jobState = snap.room.meta!.groupRuntime as { jobs: { playbookMessage?: string; sent: boolean }[] };
    expect(jobState.jobs[0]!.playbookMessage).toBe("你好");
    await f.store.mutate(f.roomId, s => {
      const state = s.room.meta!.groupRuntime as typeof jobState;
      delete state.jobs[0]!.playbookMessage; state.jobs[0]!.sent = false;
    });
    const restoredStart = vi.spyOn(chats, "startChat");
    await f.orchestrator.get({ roomId: f.roomId }); await f.orchestrator.idle();
    expect(restoredStart).toHaveBeenCalledWith(f.host, f.relay, f.bots[0], expect.objectContaining({ playbookMessage: "" }));
    expect(f.start.mock.lastCall![1].systemPrompt).not.toContain("需求手册");
    const second = await f.orchestrator.create({ name: "PRD", memberBotIds: ["lead"] });
    await f.orchestrator.send({ roomId: second.snapshot.room.id, text: "【PRD】需求" }); await f.orchestrator.idle();
    expect(f.start.mock.lastCall![1].systemPrompt).toContain("需求手册");
    const thread = await f.delegate("【复验】测试");
    expect(thread.agentId).toBe(f.start.mock.lastCall![1].agentId);
    expect(f.start.mock.lastCall![1].systemPrompt).toContain("复验手册");
  });

  it("本群指令持久化、幂等更新、归档拦截并隔离其他群与私聊", async () => {
    const f = await fixture();
    expect((await new GroupStore(f.root).get(f.roomId))!.room.instructions).toBe("仅用隔离环境");
    await f.orchestrator.update({ roomId: f.roomId, instructions: "新隔离规则" });
    await f.orchestrator.update({ roomId: f.roomId, instructions: "新隔离规则" });
    expect((await f.store.get(f.roomId))!.messages.filter(m => m.text === "本群专属指令已更新")).toHaveLength(1);
    await f.orchestrator.send({ roomId: f.roomId, text: "你好" }); await f.orchestrator.idle();
    expect(f.start.mock.lastCall![1].prompt).toContain("新隔离规则");
    await f.delegate("任务");
    expect(f.start.mock.lastCall![1].systemPrompt).not.toContain("新隔离规则");
    expect(f.start.mock.lastCall![1].prompt).toContain("新隔离规则");
    const other = await f.orchestrator.create({ name: "另一个群", memberBotIds: ["lead"] });
    await f.orchestrator.send({ roomId: other.snapshot.room.id, text: "你好" }); await f.orchestrator.idle();
    expect(f.start.mock.lastCall![1].systemPrompt).not.toContain("新隔离规则");
    await chats.startChat(f.host, f.relay, f.bots[0]!, { prompt: "你好", title: "私聊", labels: {} });
    expect(f.start.mock.lastCall![1].systemPrompt).not.toContain("新隔离规则");
    await f.orchestrator.update({ roomId: f.roomId, instructions: "" });
    expect((await f.store.get(f.roomId))!.messages.at(-1)!.text).toBe("本群专属指令已清空");
    await f.orchestrator.update({ roomId: f.roomId, archived: true });
    await expect(f.orchestrator.update({ roomId: f.roomId, instructions: "不允许" })).rejects.toThrow("协作群已归档，请先恢复。");
    const before = (await f.store.get(f.roomId))!;
    await expect(f.orchestrator.update({ roomId: f.roomId, archived: false, instructions: "绕过" })).rejects.toThrow("协作群已归档，请先恢复。");
    expect((await f.store.get(f.roomId))!.messages).toEqual(before.messages);
    await f.orchestrator.update({ roomId: f.roomId, archived: false });
    await f.orchestrator.update({ roomId: f.roomId, instructions: "恢复后的规则" });
    expect((await f.store.get(f.roomId))!.room.instructions).toBe("恢复后的规则");
    const path = join(f.root, other.snapshot.room.id, "room.json");
    const old = JSON.parse(await readFile(path, "utf8")); delete old.instructions; delete old.pendingProposalIds;
    await writeFile(path, JSON.stringify(old));
    const restored = (await new GroupStore(f.root).get(other.snapshot.room.id))!;
    expect(restored.room.instructions).toBe(""); expect(restored.pendingProposalIds).toEqual([]);
  });

  it("转交线程禁用、主线同群 id/名字拦截、群外和私聊保持原逻辑", async () => {
    const f = await fixture();
    const tool = BOT_TOOLS.find(t => t.name === "propose_transfer")!;
    const labels: Record<string, string> = { [ROOM_ID_LABEL]: f.roomId, [ROOM_ROLE_LABEL]: "thread" };
    vi.spyOn(f.host, "chatOf").mockResolvedValue({ botId: "lead", labels } as never);
    const caller = { host: f.host, bot: f.bots[0]!, relay: f.relay, agentId: "main" };
    const input = { target_bot: "dev", title: "转交", summary: "任务", include_context: false };
    expect(await tool.available!(caller)).toBe(false);
    await expect(tool.run(input, caller)).rejects.toThrow("群工作线程中不可使用 propose_transfer，请直接向同群成员使用 group_delegate 或汇总结果给发起方。");
    labels[ROOM_ROLE_LABEL] = "main";
    expect(await tool.available!(caller)).toBe(true);
    for (const target_bot of [" dev ", " dEv "]) await expect(tool.run({ ...input, target_bot }, caller)).rejects.toThrow("「Dev」已在当前协作群内，请改用 group_delegate 工具直接派发，不要使用 propose_transfer。");
    await expect(tool.run({ ...input, target_bot: "outside" }, caller)).resolves.toContain("外部");
    delete labels[ROOM_ID_LABEL];
    await expect(tool.run(input, caller)).resolves.toContain("Dev");
    expect(f.append).toHaveBeenCalledTimes(2);
  });

  it("群提案刷新覆盖主线与线程，持久化并在读取失败时保留当前值", async () => {
    const f = await fixture();
    await f.orchestrator.send({ roomId: f.roomId, text: "你好" }); await f.orchestrator.idle();
    const thread = await f.delegate("任务");
    f.pendingIds.mockResolvedValue(["p-main", "p-thread"]);
    const { snapshot } = await f.orchestrator.get({ roomId: f.roomId });
    expect(snapshot!.pendingProposalIds).toEqual(["p-main", "p-thread"]);
    expect(snapshot!.room.needsYouReason).toBe("decision");
    expect(f.pendingIds.mock.lastCall![0].has(thread.agentId)).toBe(true);
    expect(f.pendingIds.mock.lastCall![0].has(snapshot!.room.members[0]!.agentId!)).toBe(true);
    expect((await new GroupStore(f.root).get(f.roomId))!.pendingProposalIds).toEqual(["p-main", "p-thread"]);
    f.pendingIds.mockRejectedValue(new Error("损坏"));
    await f.store.mutate(f.roomId, s => {
      const state = s.room.meta!.groupRuntime as { retiredAgentIds: string[] };
      state.retiredAgentIds.push("retired-main");
    });
    await f.orchestrator.get({ roomId: f.roomId });
    expect(f.pendingIds.mock.lastCall![0].has("retired-main")).toBe(true);
    const other = await f.orchestrator.create({ name: "另一个群", memberBotIds: ["lead"] });
    await f.orchestrator.get({ roomId: other.snapshot.room.id });
    expect(f.pendingIds.mock.lastCall![0].has("retired-main")).toBe(false);
    expect((await f.orchestrator.get({ roomId: f.roomId })).snapshot!.pendingProposalIds).toEqual(["p-main", "p-thread"]);
    f.pendingIds.mockResolvedValue([]);
    expect((await f.orchestrator.get({ roomId: f.roomId })).snapshot!.room.needsYou).toBe(false);
  });

  it("提案过滤保留待决定及待通知项，排除其他 Agent 和已送达项", async () => {
    const f = await fixture(); vi.spyOn(home, "pluginDataPath").mockReturnValue(f.root);
    const proposals = ["pending", "waiting", "sent", "unavailable", "decision", "foreign"].map((status, i) => ({
      id: `p-${i}`, botId: "lead", agentId: status === "foreign" ? "other" : "main", status: status === "decision" || status === "foreign" ? "pending" : "accepted", createdAt: NOW, resolvedAt: NOW, kind: "skill", data: { name: "test", description: "测试", text: "正文" },
      ...(["pending", "waiting", "sent", "unavailable"].includes(status) ? { notification: { status, text: "通知", error: null } } : {}),
    }));
    await writeFile(join(f.root, "proposals.json"), JSON.stringify({ proposals }));
    expect(await roomProposalIds(new Set(["main"]))).toEqual(["p-0", "p-1", "p-4"]);
    expect(GroupRoomSchema.parse({ id: f.roomId, name: "旧群", createdAt: NOW, updatedAt: NOW }).instructions).toBe("");
  });
});
