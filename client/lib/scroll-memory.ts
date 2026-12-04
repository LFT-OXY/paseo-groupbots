// 会话滚动位置记忆（模块级 LRU 缓存，跨组件卸载/重挂载保留阅读位置）。

export type ScrollMemoryEntry =
  | { mode: "bottom" }
  | { mode: "offset"; scrollTop: number };

export const SCROLL_MEMORY_LIMIT = 200;

const cache = new Map<string, ScrollMemoryEntry>();

/** 构造私聊会话滚动记忆 Key。 */
export function directScrollMemoryKey(
  hostKey: string | null | undefined,
  botId: string | null | undefined,
  agentId: string | null | undefined,
): string {
  return `direct:${hostKey || "local"}:${botId || "bot"}:${agentId || "new"}`;
}

/** 构造群聊会话滚动记忆 Key。 */
export function groupScrollMemoryKey(roomId: string, hostId?: string): string {
  return hostId ? `group:${JSON.stringify([hostId, roomId])}` : `group:${roomId}`;
}

/** 读取会话滚动位置（命中时刷新 LRU 顺序）。 */
export function getScrollMemory(key: string): ScrollMemoryEntry | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

/** 写入会话滚动位置，超出容量上限时淘汰最久未访问条目。 */
export function setScrollMemory(key: string, entry: ScrollMemoryEntry): void {
  if (!key) return;
  const normalized: ScrollMemoryEntry =
    entry.mode === "offset"
      ? { mode: "offset", scrollTop: Math.max(0, Number.isFinite(entry.scrollTop) ? entry.scrollTop : 0) }
      : { mode: "bottom" };
  cache.delete(key);
  cache.set(key, normalized);
  while (cache.size > SCROLL_MEMORY_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** 清除单个或全部会话滚动记忆（单测与重置场景使用）。 */
export function clearScrollMemory(key?: string): void {
  if (key === undefined) cache.clear();
  else cache.delete(key);
}
