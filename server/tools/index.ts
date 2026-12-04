import { askBot, checkChat, listBots, listDelegations, proposeTransfer, resolveTransferTarget, createTransferProposal, TransferInputSchema } from "./bots";
import { ROOM_ID_LABEL, ROOM_ROLE_LABEL } from "../../shared/group-room";
import { searchChats } from "./chats";
import type { BotTool } from "./mcp";
import { cancelRoutineRun, listRoutines, proposeRoutine, runRoutine } from "./routines";
import { getSetup, proposeChanges } from "./setup";
import { proposeSkill } from "./skills";
import { showCard } from "./interactions";
import { getGroupOrchestrator, groupDelegate } from "./group";

// 群主线允许调用 ask_bot 委派群外专员（以便在 Threads 面板聚合追踪）；
// 同群成员引导改用 group_delegate；群内工作线程（thread）继续禁用 ask_bot 防止绕过群熔断。
const groupAwareAskBot: BotTool = {
  ...askBot,
  available: async (caller) => {
    const chat = await caller.host.chatOf(caller.agentId);
    if (chat?.labels[ROOM_ID_LABEL] && chat.labels[ROOM_ROLE_LABEL] !== "main") return false;
    return !askBot.available || (await askBot.available(caller));
  },
  run: async (input, caller) => {
    const chat = await caller.host.chatOf(caller.agentId);
    const roomId = chat?.labels[ROOM_ID_LABEL];
    if (roomId) {
      if (chat.labels[ROOM_ROLE_LABEL] !== "main") {
        throw new Error("群工作线程中不可使用 ask_bot，请直接向同群成员使用 group_delegate 或汇总结果给主控。");
      }
      const orchestrator = getGroupOrchestrator(caller.host);
      const snapshot = orchestrator ? await orchestrator.store.get(roomId) : null;
      const targetQuery = typeof (input as { bot?: unknown })?.bot === "string" ? (input as { bot: string }).bot.trim() : "";
      if (snapshot && targetQuery) {
        const bots = await caller.host.bots();
        const target = bots.find((b) => b.id === targetQuery || b.name.toLowerCase() === targetQuery.toLowerCase());
        if (target && snapshot.room.members.some((m) => m.botId === target.id)) {
          throw new Error(`「${target.name}」已在当前协作群内，请改用 group_delegate 工具派发群工作线程。`);
        }
      }
    }
    return askBot.run(input as never, caller);
  },
};

const groupAwareProposeTransfer: BotTool = {
  ...proposeTransfer,
  available: async (caller) => {
    const chat = await caller.host.chatOf(caller.agentId);
    if (chat?.labels[ROOM_ID_LABEL] && chat.labels[ROOM_ROLE_LABEL] !== "main") return false;
    return !proposeTransfer.available || (await proposeTransfer.available(caller));
  },
  run: async (input, caller) => {
    const chat = await caller.host.chatOf(caller.agentId);
    const roomId = chat?.labels[ROOM_ID_LABEL];
    if (roomId) {
      if (chat.labels[ROOM_ROLE_LABEL] !== "main") {
        throw new Error("群工作线程中不可使用 propose_transfer，请直接向同群成员使用 group_delegate 或汇总结果给发起方。");
      }
      const orchestrator = getGroupOrchestrator(caller.host);
      const snapshot = orchestrator ? await orchestrator.store.get(roomId).catch(() => null) : null;
      if (!orchestrator || !snapshot) throw new Error("无法核实当前协作群成员，已拒绝 propose_transfer，请稍后重试。");
      const parsed = TransferInputSchema.parse(input);
      const target = await resolveTransferTarget(caller, parsed.target_bot);
      if (snapshot.room.members.some(m => m.botId === target.id)) {
        throw new Error(`「${target.name}」已在当前协作群内，请改用 group_delegate 工具直接派发，不要使用 propose_transfer。`);
      }
      await createTransferProposal(caller, target, parsed, {
        register: card => orchestrator.trackTransferProposal(roomId, card),
        rollback: card => orchestrator.untrackTransferProposal(roomId, card.proposalId),
      });
      return `已向用户展示转交给「${target.name}」的确认卡片。请等待用户在界面确认或取消；尚未创建目标会话。`;
    }
    return proposeTransfer.run(proposeTransfer.input.parse(input), caller);
  },
};

/** Every tool the "bots" MCP server offers, in the order agents see them. */
export const BOT_TOOLS: readonly BotTool[] = [listBots, groupAwareAskBot, checkChat, listDelegations, groupAwareProposeTransfer, searchChats, getSetup, proposeSkill, proposeRoutine, listRoutines, runRoutine, cancelRoutineRun, proposeChanges, showCard, groupDelegate];
