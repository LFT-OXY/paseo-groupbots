// Modified from paseo-plugin-genui v0.3.3 (Apache-2.0) for paseo-groupbots: namespaced queue storage key under paseo-bots to avoid colliding with official genui plugin.
// The reply the user is building across every UI in one chat: Queue actions,
// item comments and edits, and Other boxes add to it; the next Send sends it all.
import { useSyncExternalStore } from "react";
import { readStorage, writeStorage } from "./web";

export interface QueuedReply {
  /** Stable per source (a button, an item's comment), so a source replaces its own entry. */
  readonly id: string;
  readonly text: string;
}

const EMPTY: readonly QueuedReply[] = [];
const queues = new Map<string, readonly QueuedReply[]>();
const listeners = new Set<() => void>();

const storageKey = (scopeKey: string) => `paseo-bots:genui:queue:v1:${scopeKey}`;

export function queueOf(agentId: string): readonly QueuedReply[] {
  const cached = queues.get(agentId);
  if (cached !== undefined) return cached;
  let stored: readonly QueuedReply[] = EMPTY;
  try {
    const parsed: unknown = JSON.parse(readStorage(storageKey(agentId)) ?? "[]");
    if (Array.isArray(parsed)) {
      stored = parsed.filter(
        (item): item is QueuedReply => typeof item?.id === "string" && typeof item?.text === "string",
      );
    }
  } catch {
    // A corrupt entry starts an empty queue.
  }
  queues.set(agentId, stored);
  // A queue restored from storage still needs its composer pill.
  if (stored.length > 0) void Promise.resolve().then(notify);
  return stored;
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** Agents whose queue has been read or written in this session. */
export function knownQueueAgents(): string[] {
  return [...queues.keys()];
}

function write(agentId: string, next: readonly QueuedReply[]): void {
  queues.set(agentId, next);
  writeStorage(storageKey(agentId), JSON.stringify(next));
  notify();
}

/** Adds, replaces (same id) or, with null text, removes one entry. */
export function setQueued(agentId: string, id: string, text: string | null): void {
  const current = queueOf(agentId);
  const without = current.filter((item) => item.id !== id);
  const index = current.findIndex((item) => item.id === id);
  if (text === null) {
    if (index !== -1) write(agentId, without);
    return;
  }
  const next = [...without];
  next.splice(index === -1 ? next.length : index, 0, { id, text });
  write(agentId, next);
}

export function clearQueue(agentId: string): void {
  if (queueOf(agentId).length > 0) write(agentId, EMPTY);
}

/** 仅移除本次已确认送达且未被用户修改的暂存条目，保留发送期间新增或改动的条目。 */
export function removeQueuedEntries(scopeKey: string, delivered: readonly QueuedReply[]): void {
  if (delivered.length === 0) return;
  const current = queueOf(scopeKey);
  if (current.length === 0) return;
  const deliveredById = new Map(delivered.map((item) => [item.id, item.text]));
  const remaining = current.filter((item) => deliveredById.get(item.id) !== item.text);
  if (remaining.length !== current.length) {
    write(scopeKey, remaining.length > 0 ? remaining : EMPTY);
  }
}

const sendingScopes = new Set<string>();

/** 跨表单与跨块共享的会话级在途发送锁，防止同一暂存队列快照被重复提交。 */
export function tryBeginQueueSend(scopeKey: string): boolean {
  if (sendingScopes.has(scopeKey)) return false;
  sendingScopes.add(scopeKey);
  return true;
}

export function endQueueSend(scopeKey: string): void {
  sendingScopes.delete(scopeKey);
}

export function isQueueSending(scopeKey: string): boolean {
  return sendingScopes.has(scopeKey);
}
export function subscribeQueues(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useReplyQueue(agentId: string | null): readonly QueuedReply[] {
  return useSyncExternalStore(
    subscribeQueues,
    () => (agentId === null ? EMPTY : queueOf(agentId)),
    () => EMPTY,
  );
}
