import { latestDeletedChatKeys, type DeletedChatKeys } from "./lib/delete-chat";
import { isChatDeleted } from "../shared/chat";
import { ROOM_ID_LABEL } from "../shared/group-room";
import { BOT_LABEL } from "../shared/bot";
import { ASKED_BY_LABEL, ASKED_IN_LABEL } from "../shared/handoff";
import type { PaseoAgent, PaseoApi } from "./paseo";
import { observeChatActivity } from "./chat-activity";
import { orderChats } from "../shared/sidebar";

export type BotChat = PaseoAgent & { activityAt: string };

export type DelegationVisualState = "permission" | "error" | "running" | "idle" | "archived";

/** 识别子会话当前视觉状态（待审批与出错优先告警）。 */
export function delegationState(agent: Pick<PaseoAgent, "archivedAt" | "pendingPermissions" | "status">): DelegationVisualState {
  if (agent.archivedAt) return "archived";
  if ((agent.pendingPermissions?.length ?? 0) > 0) return "permission";
  if (agent.status === "error") return "error";
  if (agent.status === "running" || agent.status === "initializing") return "running";
  return "idle";
}

const DELEGATION_PRIORITY: Record<DelegationVisualState, number> = {
  permission: 0,
  error: 1,
  running: 2,
  idle: 3,
  archived: 4,
};

/** 对关联任务排序：待审批 > 出错 > 运行中 > 已完成，同级按更新时间降序。 */
export function sortDelegations<T extends Pick<PaseoAgent, "archivedAt" | "pendingPermissions" | "status" | "updatedAt">>(
  agents: readonly T[],
): T[] {
  return [...agents].sort((a, b) => {
    const pa = DELEGATION_PRIORITY[delegationState(a)];
    const pb = DELEGATION_PRIORITY[delegationState(b)];
    if (pa !== pb) return pa - pb;
    return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
  });
}

/** Read every page: the host's default list window is not a bot's entire chat history. */
export async function listBotChats(api: PaseoApi, botId: string, signal?: AbortSignal, host = "local", deletedChatKeys?: DeletedChatKeys): Promise<BotChat[]> {
  const agents = new Map<string, PaseoAgent>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    if (signal?.aborted) throw Object.assign(new Error("Loading chats was canceled."), { name: "AbortError" });
    const result: Awaited<ReturnType<PaseoApi["agents"]["list"]>> = await api.agents.list({
      filter: { labels: { [BOT_LABEL]: botId }, includeBackground: true },
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
      ...(signal ? { signal } : {}),
    });
    for (const { agent } of result.entries) {
      const previous = agents.get(agent.id);
      if (!previous || (Date.parse(agent.updatedAt) || 0) >= (Date.parse(previous.updatedAt) || 0)) agents.set(agent.id, agent);
    }
    cursor = result.pageInfo?.hasMore ? result.pageInfo.nextCursor : null;
    if (result.pageInfo?.hasMore && (!cursor || cursors.has(cursor))) throw new Error("Paseo could not load the next page of chats. Retry the chat list.");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return orderChats([...agents.values()].filter((agent) => !agent.archivedAt && !agent.labels?.[ROOM_ID_LABEL] && !isChatDeleted(latestDeletedChatKeys(deletedChatKeys), host, agent.id))
    .map((agent) => ({ ...agent, activityAt: observeChatActivity(host, agent) })), "activity");
}

/**
 * 按需拉取某 Bot 的已归档会话列表：
 * 绝不调用 `observeChatActivity`，确保只读查看已归档会话不会污染活跃排序。
 */
export async function listArchivedBotChats(api: PaseoApi, botId: string, signal?: AbortSignal, host = "local", deletedChatKeys?: DeletedChatKeys): Promise<BotChat[]> {
  const agents = new Map<string, PaseoAgent>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    if (signal?.aborted) throw Object.assign(new Error("Loading archived chats was canceled."), { name: "AbortError" });
    const result: Awaited<ReturnType<PaseoApi["agents"]["list"]>> = await api.agents.list({
      filter: { labels: { [BOT_LABEL]: botId }, includeBackground: true, includeArchived: true },
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
      ...(signal ? { signal } : {}),
    });
    for (const { agent } of result.entries) {
      if (!agent.archivedAt || agent.labels?.[ROOM_ID_LABEL]) continue;
      const previous = agents.get(agent.id);
      if (!previous || (Date.parse(agent.updatedAt) || 0) >= (Date.parse(previous.updatedAt) || 0)) agents.set(agent.id, agent);
    }
    cursor = result.pageInfo?.hasMore ? result.pageInfo.nextCursor : null;
    if (result.pageInfo?.hasMore && (!cursor || cursors.has(cursor))) throw new Error("Paseo could not load the next page of archived chats.");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return [...agents.values()]
    .filter((agent) => !isChatDeleted(latestDeletedChatKeys(deletedChatKeys), host, agent.id))
    .sort((a, b) => {
      const ta = Date.parse(a.archivedAt ?? a.updatedAt) || Date.parse(a.updatedAt) || 0;
      const tb = Date.parse(b.archivedAt ?? b.updatedAt) || Date.parse(b.updatedAt) || 0;
      return tb - ta;
    })
    .map((agent) => ({ ...agent, activityAt: agent.archivedAt ?? agent.updatedAt }));
}

/** 查询当前父会话派出的活跃子会话（排除已归档），按告警/运行状态优先排序。 */
export async function listChatDelegations(api: PaseoApi, botId: string, chatId: string, signal?: AbortSignal, host = "local", deletedChatKeys?: DeletedChatKeys): Promise<PaseoAgent[]> {
  const agents = new Map<string, PaseoAgent>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    if (signal?.aborted) throw Object.assign(new Error("Loading delegations was canceled."), { name: "AbortError" });
    const result: Awaited<ReturnType<PaseoApi["agents"]["list"]>> = await api.agents.list({
      filter: { labels: { [ASKED_BY_LABEL]: botId, [ASKED_IN_LABEL]: chatId }, includeBackground: true },
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
      ...(signal ? { signal } : {}),
    });
    for (const { agent } of result.entries) {
      if (agent.archivedAt || isChatDeleted(latestDeletedChatKeys(deletedChatKeys), host, agent.id)) continue;
      const previous = agents.get(agent.id);
      if (!previous || (Date.parse(agent.updatedAt) || 0) >= (Date.parse(previous.updatedAt) || 0)) agents.set(agent.id, agent);
    }
    cursor = result.pageInfo?.hasMore ? result.pageInfo.nextCursor : null;
    if (result.pageInfo?.hasMore && (!cursor || cursors.has(cursor))) break;
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return sortDelegations([...agents.values()].filter((agent) => !isChatDeleted(latestDeletedChatKeys(deletedChatKeys), host, agent.id)));
}
