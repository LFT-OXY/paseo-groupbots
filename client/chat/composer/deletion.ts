const blocked = new Set<string>();
const generations = new Map<string, number>();

/** 即使删除失败后解封，删除前启动的异步写入也不能重新生效。 */
export function chatWriteGuard(key: string): () => boolean {
  const generation = generations.get(key) ?? 0;
  const wasUnblocked = !blocked.has(key);
  return () => wasUnblocked && !blocked.has(key) && (generations.get(key) ?? 0) === generation;
}
const pending = new Map<string, Set<Promise<unknown>>>();

export function isChatSendBlocked(key: string): boolean { return blocked.has(key); }
export function unblockChatSends(key: string): void { blocked.delete(key); }

/** 删除先封锁新请求，并等待已发出的请求收敛，再中止宿主执行。 */
export async function blockChatSends(key: string): Promise<void> {
  blocked.add(key);
  generations.set(key, (generations.get(key) ?? 0) + 1);
  await Promise.allSettled([...(pending.get(key) ?? [])]);
}
export function runChatSendAcross<T>(keys: readonly string[], action: () => Promise<T>, message: string): Promise<T> {
  const unique = [...new Set(keys)];
  const run = (index: number): Promise<T> => index === unique.length ? action() : runChatSend(unique[index]!, () => run(index + 1), message);
  return run(0);
}

export async function runChatSend<T>(key: string, action: () => Promise<T>, message: string): Promise<T> {
  if (blocked.has(key)) throw new Error(message);
  const promise = action();
  const sends = pending.get(key) ?? new Set<Promise<unknown>>();
  sends.add(promise);
  pending.set(key, sends);
  try { return await promise; }
  finally { sends.delete(promise); if (!sends.size) pending.delete(key); }
}
