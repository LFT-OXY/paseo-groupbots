import type { GroupThread, GroupThreadStatus } from "../../shared/group-room";

export type DelegationEntry = { key: string; createdAt?: string; thread?: GroupThread };
export const delegationStatuses = ["error", "permission", "running", "finished", "canceled"] as const;
export function delegationTier(count: number): "single" | "full" | "collapsed" {
  return count <= 1 ? "single" : count <= 3 ? "full" : "collapsed";
}
export function isParallelDelegation(entries: readonly DelegationEntry[]): boolean {
  const first = entries[0]?.thread;
  if (entries.length < 2 || !first?.requesterBotId || !first.batchId) return false;
  const ids = new Set(entries.flatMap(({ thread }) => thread ? [thread.id] : []));
  return entries.every(({ thread }) => thread && thread.requesterBotId === first.requesterBotId
    && thread.batchId === first.batchId && (!thread.parentThreadId || !ids.has(thread.parentThreadId)));
}
export function delegationModel(entries: readonly DelegationEntry[]) {
  const counts = delegationStatuses.map((status) => ({ status, count: entries.filter(({ thread }) => thread?.status === status).length })).filter(({ count }) => count > 0);
  const rank = (status?: GroupThreadStatus) => delegationStatuses.indexOf(status ?? "running");
  // 小批次保留卡片槽位；折叠态仅对活跃行应用异常优先，占位按默认进行中处理。
  const sorted = entries.length <= 3 ? [...entries] : [...entries].sort((a, b) => rank(a.thread?.status) - rank(b.thread?.status));
  const active = sorted.filter(({ thread }) => !thread || ["error", "permission", "running"].includes(thread.status));
  // 卡片时间在占位和真实数据之间不变，同时间沿用消息顺序。
  const chronological = [...entries].sort((a, b) => (a.createdAt ?? a.thread?.createdAt ?? "").localeCompare(b.createdAt ?? b.thread?.createdAt ?? ""));
  return { tier: delegationTier(entries.length), parallel: isParallelDelegation(entries), counts, sorted, active, chronological, settled: entries.length - active.length };
}

export function delegationPlacement(root: { x: number; y: number; width: number; height: number }, anchor: { x: number; y: number; width: number; height: number }, count: number, zoneTop = anchor.y) {
  const desired = Math.min(360, 62 + count * 36);
  const below = Math.max(0, root.y + root.height - anchor.y - 4);
  const above = Math.max(0, zoneTop - root.y - 4);
  const up = below < desired && above > below;
  const height = Math.min(desired, up ? above : below);
  return { up, height, top: up ? zoneTop - root.y - height : anchor.y - root.y, left: Math.max(0, Math.min(anchor.x - root.x, root.width - anchor.width)), width: Math.min(640, anchor.width, root.width) };
}
