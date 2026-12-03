import { useSyncExternalStore } from "react";
import type { ComposerAttachment } from "../../shared/attachments";
import { bindSentAttachmentRow } from "../sent-attachments";
import type { StreamEntry } from "./stream/model";

export type OptimisticStatus = "sending" | "starting";

export interface OptimisticMessage {
  messageId: string;
  text: string;
  attachments: ComposerAttachment[];
  createdAt: number;
  status: OptimisticStatus;
  /** 发送时刻该会话真实 entries 的最大 seq（新会话为 0），用于防止同 epoch 历史同文误消新消息。 */
  baseMaxSeq: number;
  /** 发送时刻该会话的 timeline epoch（新会话或未知为 null）；跨不同 epoch 仅凭明确 clientMessageId/messageId 对账，不靠文本/时钟猜测。 */
  baseEpoch?: string | null;
}

const EMPTY: readonly OptimisticMessage[] = [];
const byChat = new Map<string, OptimisticMessage[]>();
const listeners = new Map<string, Set<() => void>>();
/** 按 chatKey 追踪各已挂载页面（paneId）的已确认消息集合，确保快页面绝不会替未同步的慢页面删掉唯一气泡。 */
const panesByChat = new Map<string, Map<string, Set<string>>>();
/** H2：按 chatKey 跨轮持久化已确认配对过的真实 `${epoch}::${seqStart}`，永久禁止同一真实行在下一轮误消其他 pending。 */
const confirmedEpochSeqsByChat = new Map<string, Set<string>>();
/** H1：多副本草稿交接通知表，记录某草稿键已创建出的真实 chatId。 */
const draftStartedByKey = new Map<string, string>();
const draftStartedListeners = new Map<string, Set<() => void>>();

/** 生成会话维度乐观消息存储键；新建会话（chatId === null）附带 draftId 隔离不同新建页。 */
export function optimisticChatKey(hostKey: string, botId: string, chatId: string | null, draftId?: string | null): string {
  if (chatId !== null) return `${hostKey}:${botId}:${chatId}`;
  const suffix = draftId?.trim();
  return suffix ? `${hostKey}:${botId}:new:${suffix}` : `${hostKey}:${botId}:new`;
}

function epochSeqKey(epoch: string | null | undefined, seqStart: number): string {
  return `${epoch ?? ""}::${seqStart}`;
}

function notify(chatKey: string): void {
  const subs = listeners.get(chatKey);
  if (!subs) return;
  for (const listener of [...subs]) listener();
}

function notifyDraftStarted(fromKey: string): void {
  const subs = draftStartedListeners.get(fromKey);
  if (!subs) return;
  for (const listener of [...subs]) listener();
}

export function getOptimisticMessages(chatKey: string): readonly OptimisticMessage[] {
  return byChat.get(chatKey) ?? EMPTY;
}

export function subscribeOptimistic(chatKey: string, listener: () => void): () => void {
  let subs = listeners.get(chatKey);
  if (!subs) {
    subs = new Set();
    listeners.set(chatKey, subs);
  }
  subs.add(listener);
  return () => {
    subs?.delete(listener);
    if (subs?.size === 0) listeners.delete(chatKey);
  };
}

/** React 订阅 Hook：读取某会话当前尚未落盘的乐观消息队列。 */
export function useOptimisticMessages(chatKey: string): readonly OptimisticMessage[] {
  return useSyncExternalStore(
    (onStoreChange) => subscribeOptimistic(chatKey, onStoreChange),
    () => getOptimisticMessages(chatKey),
    () => EMPTY,
  );
}

/** 单个 ChatPane 专用的跨轮确认账本，同时记录已确认真实行、已确认乐观消息 ID 与权威行配对关系。 */
export interface OptimisticPaneLedger {
  confirmedRealKeys: Set<string>;
  confirmedMessageIds: Set<string>;
  /** `${epoch}::e${seqStart}` -> 归属的乐观 messageId（用于与附件查表及页内搜索共享同一配对结果）。 */
  matchedByEpochRowKey: Map<string, string>;
}

/** 创建单个 ChatPane 专用的跨轮已确认账本。 */
export function createOptimisticLedger(): OptimisticPaneLedger {
  return {
    confirmedRealKeys: new Set<string>(),
    confirmedMessageIds: new Set<string>(),
    matchedByEpochRowKey: new Map<string, string>(),
  };
}

/** 注册当前挂载的会话视图副本，确保仅当所有活跃副本均确认后才从全局队列回收条目。 */
export function registerOptimisticPane(chatKey: string, paneId: string): () => void {
  let panes = panesByChat.get(chatKey);
  if (!panes) {
    panes = new Map();
    panesByChat.set(chatKey, panes);
  }
  if (!panes.has(paneId)) panes.set(paneId, new Set());
  return () => {
    const active = panesByChat.get(chatKey);
    if (!active) return;
    active.delete(paneId);
    if (active.size === 0) {
      panesByChat.delete(chatKey);
    } else {
      sweepFullyConfirmed(chatKey);
    }
  };
}

function sweepFullyConfirmed(chatKey: string): void {
  const current = byChat.get(chatKey);
  if (!current || current.length === 0) return;
  const panes = panesByChat.get(chatKey);
  if (!panes || panes.size === 0) return;
  const remaining = current.filter((msg) => {
    for (const confirmed of panes.values()) {
      if (!confirmed.has(msg.messageId)) return true;
    }
    return false;
  });
  if (remaining.length === current.length) return;
  if (remaining.length === 0) byChat.delete(chatKey);
  else byChat.set(chatKey, remaining);
  notify(chatKey);
}

/** 标记指定页面副本已在其自身 timeline 中确认了某些 messageId；仅当该会话所有活跃副本均确认后才全局回收。 */
export function markPaneConfirmed(chatKey: string, paneId: string, confirmedMessageIds: readonly string[]): void {
  if (confirmedMessageIds.length === 0) return;
  let panes = panesByChat.get(chatKey);
  if (!panes) {
    panes = new Map();
    panesByChat.set(chatKey, panes);
  }
  let set = panes.get(paneId);
  if (!set) {
    set = new Set();
    panes.set(paneId, set);
  }
  let added = false;
  for (const id of confirmedMessageIds) {
    if (!set.has(id)) {
      set.add(id);
      added = true;
    }
  }
  if (added) sweepFullyConfirmed(chatKey);
}

/** H1：广播某新建草稿已创建出的真实 chatId，供同草稿其他已挂载副本同步完成交接。 */
export function recordDraftStarted(fromKey: string, chatId: string): void {
  if (!fromKey || !chatId) return;
  if (draftStartedByKey.get(fromKey) === chatId) return;
  draftStartedByKey.set(fromKey, chatId);
  notifyDraftStarted(fromKey);
}

export function getDraftStartedChatId(fromKey: string | null): string | null {
  if (!fromKey) return null;
  return draftStartedByKey.get(fromKey) ?? null;
}

export function subscribeDraftStarted(fromKey: string | null, listener: () => void): () => void {
  if (!fromKey) return () => {};
  let subs = draftStartedListeners.get(fromKey);
  if (!subs) {
    subs = new Set();
    draftStartedListeners.set(fromKey, subs);
  }
  subs.add(listener);
  return () => {
    subs?.delete(listener);
    if (subs?.size === 0) draftStartedListeners.delete(fromKey);
  };
}

/** React 订阅 Hook：监听同草稿是否已被其他副本创建出真实会话 ID。 */
export function useDraftStartedChatId(fromKey: string | null): string | null {
  return useSyncExternalStore(
    (onStoreChange) => subscribeDraftStarted(fromKey, onStoreChange),
    () => getDraftStartedChatId(fromKey),
    () => null,
  );
}

/** 向指定会话同步注入一条乐观消息（相同 messageId 自动更新而非重复）。 */
export function enqueueOptimistic(chatKey: string, message: OptimisticMessage): void {
  const current = byChat.get(chatKey) ?? [];
  const next = [...current.filter((item) => item.messageId !== message.messageId), message];
  byChat.set(chatKey, next);
  notify(chatKey);
}

/** 移除指定会话中的某条乐观消息（失败回滚或延迟清理）。 */
export function removeOptimistic(chatKey: string, messageId: string): void {
  const current = byChat.get(chatKey);
  if (!current) return;
  const next = current.filter((item) => item.messageId !== messageId);
  if (next.length === current.length) return;
  if (next.length === 0) byChat.delete(chatKey);
  else byChat.set(chatKey, next);
  notify(chatKey);
}

/**
 * 两阶段安全交接第一阶段：先将源键上的乐观条目复制到目标会话键（保留源键不变），
 * 防止在路由切换完成前触发源页或同草稿其他副本短暂回跳空欢迎页。
 */
export function copyOptimisticTo(fromKey: string, toKey: string, messageId: string): boolean {
  if (fromKey === toKey) return false;
  const fromList = byChat.get(fromKey);
  if (!fromList) return false;
  const target = fromList.find((item) => item.messageId === messageId);
  if (!target) return false;
  const toList = byChat.get(toKey) ?? [];
  const moved: OptimisticMessage = { ...target, baseMaxSeq: 0, baseEpoch: null };
  byChat.set(toKey, [...toList.filter((item) => item.messageId !== messageId), moved]);
  notify(toKey);
  return true;
}

/** 一步完成交接（复制后清理源键）。 */
export function handoffOptimistic(fromKey: string, toKey: string, messageId: string): void {
  if (!copyOptimisticTo(fromKey, toKey, messageId)) return;
  removeOptimistic(fromKey, messageId);
}

/** 返回某会话持久化的已确认真实行 epoch::seqStart 集合（只读视图）。 */
export function getConfirmedRealSeqs(chatKey: string): ReadonlySet<string> | undefined {
  return confirmedEpochSeqsByChat.get(chatKey);
}

/** 仅用于测试重置全局内存 store、多副本确认状态、已确认账本与草稿启动映射。 */
export function clearOptimisticForTests(): void {
  const keys = [...byChat.keys()];
  const draftKeys = [...draftStartedByKey.keys()];
  byChat.clear();
  panesByChat.clear();
  confirmedEpochSeqsByChat.clear();
  draftStartedByKey.clear();
  for (const key of keys) notify(key);
  for (const key of draftKeys) notifyDraftStarted(key);
}

/** 计算一组真实 timeline 条目的最大序列号。 */
export function maxEntrySeq(entries: readonly Pick<StreamEntry, "seqStart" | "seqEnd">[]): number {
  let max = 0;
  for (const entry of entries) {
    if (entry.seqEnd > max) max = entry.seqEnd;
    if (entry.seqStart > max) max = entry.seqStart;
  }
  return max;
}

export interface OptimisticPair {
  rowKey: string;
  seqStart: number;
  messageId: string;
}

function matchOptimisticEntries(
  realEntries: readonly StreamEntry[],
  pending: readonly OptimisticMessage[],
  confirmedRealKeys?: Set<string> | Set<number>,
  currentEpoch?: string | null,
): { remaining: OptimisticMessage[]; pairs: OptimisticPair[] } {
  if (pending.length === 0) return { remaining: [], pairs: [] };

  interface RealUserCandidate {
    index: number;
    seqStart: number;
    rowKey: string;
    key: string;
    text: string;
    messageId: string | null;
    clientMessageId: string | null;
  }

  const realUsers: RealUserCandidate[] = [];
  for (let index = 0; index < realEntries.length; index++) {
    const entry = realEntries[index]!;
    if (entry.item.type !== "user_message") continue;
    const messageId = typeof entry.item.messageId === "string" && entry.item.messageId ? entry.item.messageId : null;
    const clientMessageId = typeof entry.item.clientMessageId === "string" && entry.item.clientMessageId ? entry.item.clientMessageId : null;
    realUsers.push({
      index,
      seqStart: entry.seqStart,
      rowKey: `e${entry.seqStart}`,
      key: epochSeqKey(currentEpoch, entry.seqStart),
      text: String(entry.item.text ?? "").trim(),
      messageId,
      clientMessageId,
    });
  }

  const isConfirmed = (candidate: RealUserCandidate): boolean => {
    if (!confirmedRealKeys) return false;
    return (confirmedRealKeys as Set<string | number>).has(candidate.key) || (confirmedRealKeys as Set<string | number>).has(candidate.seqStart);
  };
  const recordConfirmed = (candidate: RealUserCandidate): void => {
    if (!confirmedRealKeys) return;
    (confirmedRealKeys as Set<string | number>).add(candidate.key);
  };

  const consumedRealIndices = new Set<number>();
  const matchedPending = new Set<number>();
  const pairs: OptimisticPair[] = [];

  // 第一轮：精确按 messageId / clientMessageId 1:1 匹配（Paseo 协议权威关联字段，跨 epoch / 跨多端 / 跨时钟偏差均 100% 准确）。
  for (let pIdx = 0; pIdx < pending.length; pIdx++) {
    const msg = pending[pIdx]!;
    const exact = realUsers.find(
      (candidate) =>
        !consumedRealIndices.has(candidate.index) &&
        (candidate.messageId === msg.messageId || candidate.clientMessageId === msg.messageId),
    );
    if (exact) {
      consumedRealIndices.add(exact.index);
      matchedPending.add(pIdx);
      recordConfirmed(exact);
      pairs.push({ rowKey: exact.rowKey, seqStart: exact.seqStart, messageId: msg.messageId });
    }
  }

  // 第二轮：文本兜底仅限同一 epoch 且 seqStart > baseMaxSeq（且无冲突 clientMessageId、未曾在历史轮次确认过）；
  // 跨不同 epoch 且无 clientMessageId 时绝不靠文本或两端时钟猜测配对，避免错绑附件或时钟漂移误拒。
  const remaining: OptimisticMessage[] = [];
  for (let pIdx = 0; pIdx < pending.length; pIdx++) {
    if (matchedPending.has(pIdx)) continue;
    const msg = pending[pIdx]!;
    const targetText = msg.text.trim();
    const fallback = realUsers.find((candidate) => {
      if (consumedRealIndices.has(candidate.index)) return false;
      if (isConfirmed(candidate)) return false;
      if (msg.baseEpoch && currentEpoch !== msg.baseEpoch) return false;
      if (candidate.seqStart <= msg.baseMaxSeq) return false;
      if (candidate.clientMessageId && candidate.clientMessageId !== msg.messageId) return false;
      return candidate.text === targetText;
    });
    if (fallback) {
      consumedRealIndices.add(fallback.index);
      recordConfirmed(fallback);
      pairs.push({ rowKey: fallback.rowKey, seqStart: fallback.seqStart, messageId: msg.messageId });
      continue;
    }
    remaining.push(msg);
  }
  return { remaining, pairs };
}

/**
 * 提取已落盘消息中尚未匹配的乐观条目（返回仍需保留的 pending 列表）。
 */
export function filterUnreconciledOptimistic(
  realEntries: readonly StreamEntry[],
  pending: readonly OptimisticMessage[],
  confirmedRealKeys?: Set<string> | Set<number>,
  currentEpoch?: string | null,
): OptimisticMessage[] {
  return matchOptimisticEntries(realEntries, pending, confirmedRealKeys, currentEpoch).remaining;
}

/**
 * 单会话辅助（向后兼容旧单测）：使用 chatKey 级账本清理已确认落盘的乐观条目，并同步绑定附件行。
 * 当该 chatKey 注册了多个页面副本时，不会因单个快页面直接删除全局 pending。
 */
export function pruneConfirmedOptimistic(
  chatKey: string,
  realEntries: readonly StreamEntry[],
  currentEpoch?: string | null,
): readonly OptimisticMessage[] {
  const current = byChat.get(chatKey);
  if (!current || current.length === 0 || realEntries.length === 0) return current ?? EMPTY;
  const activePanes = panesByChat.get(chatKey);
  if (activePanes && activePanes.size > 1) return current;
  let ledger = confirmedEpochSeqsByChat.get(chatKey);
  if (!ledger) {
    ledger = new Set<string>();
    confirmedEpochSeqsByChat.set(chatKey, ledger);
  }
  const { remaining, pairs } = matchOptimisticEntries(realEntries, current, ledger, currentEpoch);
  for (const pair of pairs) {
    bindSentAttachmentRow(chatKey, currentEpoch, pair.rowKey, pair.messageId);
  }
  if (remaining.length === current.length) return current;
  if (remaining.length === 0) byChat.delete(chatKey);
  else byChat.set(chatKey, remaining);
  notify(chatKey);
  return remaining;
}

const OPTIMISTIC_SEQ_BASE = 900_000_000;

function appendPendingEntries<T extends StreamEntry>(
  realEntries: readonly T[],
  unreconciled: readonly OptimisticMessage[],
): readonly StreamEntry[] {
  if (unreconciled.length === 0) return realEntries;
  const maxSeq = realEntries.reduce((max, entry) => Math.max(max, entry.seqEnd), 0);
  const startSeq = Math.max(OPTIMISTIC_SEQ_BASE, maxSeq + 1);
  const synthetic: StreamEntry[] = unreconciled.map((msg, index) => {
    const seq = startSeq + index;
    return {
      provider: "optimistic",
      timestamp: new Date(msg.createdAt).toISOString(),
      seqStart: seq,
      seqEnd: seq,
      item: {
        type: "user_message",
        text: msg.text,
        messageId: msg.messageId,
        clientMessageId: msg.messageId,
        optimisticStatus: msg.status,
        optimisticAttachments: msg.attachments,
      },
    };
  });
  return [...realEntries, ...synthetic];
}

/**
 * 纯函数：将尚未落盘的乐观消息转换为 StreamEntry 兼容结构追加到列表末尾（自带本条附件快照），
 * 并在真实 entries 出现匹配消息后自动去重；传入只读账本时不污染外部集合。
 */
export function reconcileOptimisticEntries<T extends StreamEntry>(
  realEntries: readonly T[],
  pending: readonly OptimisticMessage[],
  confirmedRealKeys?: ReadonlySet<string> | ReadonlySet<number>,
  currentEpoch?: string | null,
): readonly StreamEntry[] {
  if (pending.length === 0) return realEntries;
  const snapshotLedger = confirmedRealKeys ? new Set<string | number>(confirmedRealKeys) : undefined;
  const unreconciled = filterUnreconciledOptimistic(realEntries, pending, snapshotLedger as Set<string> | undefined, currentEpoch);
  return appendPendingEntries(realEntries, unreconciled);
}

function epochRowKey(epoch: string | null | undefined, rowKey: string): string {
  return `${epoch ?? ""}::${rowKey}`;
}

/**
 * 结合单页面专用 ledger 进行渲染合并：
 * - 跨 epoch 严格依赖 Paseo 协议回传的 `clientMessageId` / `messageId` 精确关联，杜绝多端同文错绑附件与时钟漂移误判；
 * - 快页面确认不影响慢页面显示，且快页面绝不因等待慢页面而重复显示气泡；
 * - 输出当前 epoch 下的 `matchedByRowKey`（`e{seqStart} -> messageId`），供附件查表与搜索命中迁移共用。
 */
export function reconcileOptimisticForPane<T extends StreamEntry>(
  realEntries: readonly T[],
  pending: readonly OptimisticMessage[],
  paneLedger: OptimisticPaneLedger,
  currentEpoch?: string | null,
  _chatKey?: string,
): {
  entries: readonly StreamEntry[];
  unreconciled: OptimisticMessage[];
  confirmedIds: string[];
  matchedByRowKey: ReadonlyMap<string, string>;
} {
  const matchedByRowKey = new Map<string, string>();
  const prefix = `${currentEpoch ?? ""}::`;
  for (const [key, msgId] of paneLedger.matchedByEpochRowKey.entries()) {
    if (key.startsWith(prefix)) {
      matchedByRowKey.set(key.slice(prefix.length), msgId);
    }
  }
  if (pending.length === 0) {
    return { entries: realEntries, unreconciled: [], confirmedIds: [], matchedByRowKey };
  }
  const activePending = pending.filter((item) => !paneLedger.confirmedMessageIds.has(item.messageId));
  if (activePending.length === 0) {
    return { entries: realEntries, unreconciled: [], confirmedIds: pending.map((item) => item.messageId), matchedByRowKey };
  }
  const snapshotLedger = new Set<string>(paneLedger.confirmedRealKeys);
  const { remaining: unreconciled, pairs } = matchOptimisticEntries(realEntries, activePending, snapshotLedger, currentEpoch);
  for (const pair of pairs) {
    matchedByRowKey.set(pair.rowKey, pair.messageId);
  }
  const remainingSet = new Set(unreconciled.map((item) => item.messageId));
  const confirmedIds = pending.filter((item) => !remainingSet.has(item.messageId)).map((item) => item.messageId);
  return {
    entries: appendPendingEntries(realEntries, unreconciled),
    unreconciled,
    confirmedIds,
    matchedByRowKey,
  };
}

/**
 * 在页面 effect 中提交该页面自身 timeline 的确认结果，更新本页 ledger、
 * 将权威配对结果同步绑定到 sentAttachments，并通知多副本回收器。
 */
export function commitPaneOptimisticReconcile(
  chatKey: string,
  paneId: string,
  realEntries: readonly StreamEntry[],
  pending: readonly OptimisticMessage[],
  paneLedger: OptimisticPaneLedger,
  currentEpoch?: string | null,
): OptimisticMessage[] {
  if (pending.length === 0 || realEntries.length === 0) return [...pending];
  const activePending = pending.filter((item) => !paneLedger.confirmedMessageIds.has(item.messageId));
  if (activePending.length === 0) {
    markPaneConfirmed(chatKey, paneId, pending.map((item) => item.messageId));
    return [];
  }
  const { remaining: unreconciled, pairs } = matchOptimisticEntries(realEntries, activePending, paneLedger.confirmedRealKeys, currentEpoch);
  for (const pair of pairs) {
    paneLedger.matchedByEpochRowKey.set(epochRowKey(currentEpoch, pair.rowKey), pair.messageId);
    bindSentAttachmentRow(chatKey, currentEpoch, pair.rowKey, pair.messageId);
  }
  const remainingSet = new Set(unreconciled.map((item) => item.messageId));
  const newlyConfirmed = activePending.filter((item) => !remainingSet.has(item.messageId)).map((item) => item.messageId);
  for (const id of newlyConfirmed) paneLedger.confirmedMessageIds.add(id);
  const allConfirmed = pending.filter((item) => paneLedger.confirmedMessageIds.has(item.messageId)).map((item) => item.messageId);
  if (allConfirmed.length > 0) {
    markPaneConfirmed(chatKey, paneId, allConfirmed);
  }
  return unreconciled;
}

/** 结合某会话持久化已确认账本执行纯渲染合并（向后兼容旧单测）。 */
export function reconcileOptimisticWithLedger<T extends StreamEntry>(
  chatKey: string,
  realEntries: readonly T[],
  pending: readonly OptimisticMessage[] = getOptimisticMessages(chatKey),
  currentEpoch?: string | null,
): readonly StreamEntry[] {
  return reconcileOptimisticEntries(realEntries, pending, confirmedEpochSeqsByChat.get(chatKey), currentEpoch);
}
