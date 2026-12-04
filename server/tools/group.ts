import { z } from "zod";
import { ROOM_ID_LABEL } from "../../shared/group-room";
import type { GroupOrchestrator } from "../group-orchestrator";
import type { BotsHost } from "../host";
import { defineTool, type ToolCaller } from "./mcp";

// 每个宿主独立绑定编排器，避免不同 Bot 宿主共用群状态。
const orchestrators = new WeakMap<BotsHost, GroupOrchestrator>();

export function attachGroupOrchestrator(host: BotsHost, orchestrator: GroupOrchestrator): () => void {
  orchestrators.set(host, orchestrator);
  return () => {
    if (orchestrators.get(host) === orchestrator) orchestrators.delete(host);
  };
}

/** 读取当前宿主已绑定的群聊编排器，供群主线校验 ask_bot 委派目标是否已在群内。 */
export function getGroupOrchestrator(host: BotsHost): GroupOrchestrator | undefined {
  return orchestrators.get(host);
}

async function isGroupCaller(caller: ToolCaller): Promise<boolean> {
  if (!orchestrators.has(caller.host) || (await caller.host.bot(caller.bot.id))?.contactBots === "off") return false;
  const chat = await caller.host.chatOf(caller.agentId);
  return chat?.botId === caller.bot.id && Boolean(chat.labels[ROOM_ID_LABEL]);
}

export const groupDelegate = defineTool({
  name: "group_delegate",
  description: "向同群其他成员派发独立工作线程。仅提供任务 Brief 和明确指定的产出物引用，不传入主群闲聊。",
  input: z.object({
    bot: z.string().trim().min(1).max(100).describe("同群成员的名称或 Bot ID。"),
    title: z.string().trim().min(1).max(200).describe("工作线程的简短标题。"),
    brief: z.string().trim().min(1).max(20_000).describe("任务、必要上下文与预期交付物。"),
    artifact_refs: z.array(z.string().trim().min(1).max(2_000)).max(50).optional().describe("明确指定的相关产出物引用。"),
    idempotency_key: z.string().trim().min(1).max(200).optional().describe("同一委派重试时复用此键，避免创建重复工作线程。"),
    wait_for_batch: z.boolean().default(true).optional().describe("同回合多次派发是否等待本批全部完成后再统一回流（默认 true）。"),
  }),
  available: isGroupCaller,
  async run(input, caller) {
    if (!(await isGroupCaller(caller))) throw new Error("group_delegate 仅限当前 Bot 的群聊使用。");
    const orchestrator = orchestrators.get(caller.host);
    if (!orchestrator) throw new Error("群聊编排器尚未连接。");
    const thread = await orchestrator.delegateThread({ botId: caller.bot.id, agentId: caller.agentId }, input);
    return JSON.stringify(thread);
  },
});
