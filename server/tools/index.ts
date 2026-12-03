import { askBot, checkChat, listBots, listDelegations, proposeTransfer } from "./bots";
import { ROOM_ID_LABEL } from "../../shared/group-room";
import { searchChats } from "./chats";
import type { BotTool } from "./mcp";
import { cancelRoutineRun, listRoutines, proposeRoutine, runRoutine } from "./routines";
import { getSetup, proposeChanges } from "./setup";
import { proposeSkill } from "./skills";
import { showCard } from "./interactions";
import { groupDelegate } from "./group";

// 群内只允许可追踪的 Thread 委派；旧私聊委派不能绕过群熔断与权限状态。
const privateAskBot: BotTool = {
  ...askBot,
  available: async caller => !(await caller.host.chatOf(caller.agentId))?.labels[ROOM_ID_LABEL] && (!askBot.available || await askBot.available(caller)),
};

/** Every tool the "bots" MCP server offers, in the order agents see them. */
export const BOT_TOOLS: readonly BotTool[] = [listBots, privateAskBot, checkChat, listDelegations, proposeTransfer, searchChats, getSetup, proposeSkill, proposeRoutine, listRoutines, runRoutine, cancelRoutineRun, proposeChanges, showCard, groupDelegate];
