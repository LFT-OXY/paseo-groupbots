import type { BotListUi } from "../../shared/bot";
import type { MessageBookmark } from "../../shared/bookmarks";
import { addDeletedChatKey, isChatDeleted, setChatTitleOverride } from "../../shared/chat";

import type { DraftStorage } from "../device-store";
import type { QueryClient } from "@tanstack/react-query";

export const DELETED_CHAT_KEYS_QUERY_KEY = ["paseo-bots", "deleted-chat-keys"] as const;
const observedDeletedKeys = new Set<string>();
const deletedKeysByHost = new Map<string, Set<string>>();

/** 永久墓碑只增不减；不能让迟到的旧设置快照撤销另一界面已观察到的删除。 */
export function syncLatestDeletedChatKeys(keys: readonly string[] | undefined): void {
  for (const key of keys ?? []) {
    observedDeletedKeys.add(key);
    for (const [hostKey, hostKeys] of deletedKeysByHost) {
      if (key.startsWith(`${hostKey}:`)) hostKeys.add(key);
    }
  }
}
export function getLatestDeletedChatKeys(hostKey: string, queryClient?: Pick<QueryClient, "getQueryData">): readonly string[] {
  syncLatestDeletedChatKeys(queryClient?.getQueryData?.<readonly string[]>(DELETED_CHAT_KEYS_QUERY_KEY));
  let keys = deletedKeysByHost.get(hostKey);
  if (!keys) {
    keys = new Set([...observedDeletedKeys].filter((key) => key.startsWith(`${hostKey}:`)));
    deletedKeysByHost.set(hostKey, keys);
  }
  return [...keys];
}

export interface PendingChatDeletion {
  hostKey: string; botId: string; chatId: string; title?: string;
  needsSave: boolean; needsPurge: boolean;
}
const pendingDeletions = new Map<string, PendingChatDeletion>();
const deletionStores = new Map<string, DraftStorage>();
const listeners = new Set<() => void>();
let deletionVersion = 0;
export function getChatDeletionVersion(): number { return deletionVersion; }
function notifyDeletions(): void {
  deletionVersion++;
  for (const listener of listeners) listener();
}
const storageKey = (hostKey: string) => `@paseo-bots:pending-chat-deletions:${encodeURIComponent(hostKey)}`;
const entryKey = (hostKey: string, chatId: string) => JSON.stringify([hostKey, chatId]);
const changedKeys = new Map<string, Set<string>>();
interface DeletionBinding {
  storage: DraftStorage;
  ready: boolean;
  reading: boolean;
  promise: Promise<void>;
  unsubscribe: () => void;
}
const bindings = new Map<string, DeletionBinding>();
export function isChatDeletionStorageReady(hostKey: string, storage?: DraftStorage): boolean {
  const binding = bindings.get(hostKey);
  return !!binding?.ready && (!storage || binding.storage === storage);
}
export function subscribeChatDeletions(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function getPendingChatDeletions(hostKey?: string): PendingChatDeletion[] {
  return [...pendingDeletions.values()].filter((entry) => !hostKey || entry.hostKey === hostKey);
}
async function publish(hostKey: string, chatId?: string): Promise<void> {
  if (chatId) {
    let changed = changedKeys.get(hostKey);
    if (!changed) changedKeys.set(hostKey, changed = new Set());
    changed.add(entryKey(hostKey, chatId));
  }
  notifyDeletions();
  const storage = deletionStores.get(hostKey);
  // 读出原队列前只记键级增量，绝不把不完整的内存快照写回设备。
  if (storage && isChatDeletionStorageReady(hostKey, storage)) {
    await storage.writeItem(storageKey(hostKey), JSON.stringify(getPendingChatDeletions(hostKey)));
  }
}
export function bindChatDeletionStorage(hostKey: string, storage: DraftStorage): Promise<void> {
  const previous = bindings.get(hostKey);
  if (previous?.storage === storage) return previous.promise;
  previous?.unsubscribe();
  deletionStores.set(hostKey, storage);
  const binding: DeletionBinding = { storage, ready: false, reading: false, promise: Promise.resolve(), unsubscribe: () => {} };
  bindings.set(hostKey, binding);
  const load = async () => {
    if (binding.reading || binding.ready) return;
    binding.reading = true;
    try {
      const raw = await storage.readItem(storageKey(hostKey));
      if (bindings.get(hostKey) !== binding) return;
      const entries: unknown = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(entries)) throw new Error("设备删除待办格式无效，请重新加载。");
      const changed = changedKeys.get(hostKey);
      for (const entry of entries) {
        if (entry?.hostKey === hostKey && typeof entry.botId === "string" && typeof entry.chatId === "string" && typeof entry.needsSave === "boolean" && typeof entry.needsPurge === "boolean" && (entry.needsSave || entry.needsPurge)) {
          const key = entryKey(hostKey, entry.chatId);
          if (!changed?.has(key)) pendingDeletions.set(key, {
            hostKey, botId: entry.botId, chatId: entry.chatId,
            ...(typeof entry.title === "string" ? { title: entry.title } : {}),
            needsSave: entry.needsSave, needsPurge: entry.needsPurge,
          });
        }
      }
      binding.ready = true;
      binding.unsubscribe();
      notifyDeletions();
      if (changed?.size) await publish(hostKey);
    } finally {
      binding.reading = false;
    }
  };
  // 初次读取超时后仍监听设备恢复；恢复的快照必须重新合并并通知同次挂载的界面。
  binding.unsubscribe = storage.subscribe(() => {
    if (!binding.ready && !binding.reading) {
      binding.promise = load();
      void binding.promise.catch((error: unknown) => storage.reportError?.(error));
    }
  });
  binding.promise = load();
  return binding.promise;
}
export type DeletedChatKeys = readonly string[] | (() => readonly string[] | undefined);
export function latestDeletedChatKeys(keys?: DeletedChatKeys): readonly string[] {
  return [...(typeof keys === "function" ? keys() ?? [] : keys ?? []), ...getPendingChatDeletions().flatMap((entry) => addDeletedChatKey([], entry.hostKey, entry.chatId))];
}
export function assertChatNotDeleted(hostKey: string, chatId: string, keys?: DeletedChatKeys): void {
  if (isChatDeleted(latestDeletedChatKeys(keys), hostKey, chatId)) throw new Error("该会话已删除或正在等待保存删除记录，无法恢复或续聊。");
}
export function isChatDeletionPending(hostKey: string, chatId: string): boolean {
  return pendingDeletions.has(entryKey(hostKey, chatId));
}
type DeleteChatInput = {
  hostKey: string; chatId: string; botId?: string; title?: string; needsPurge?: boolean;
  archive(): Promise<unknown>; purge(): Promise<unknown>; save(): Promise<boolean>;
};
const deleting = new Map<string, Promise<void>>();
export function archiveAndPersistDeletedChat(input: DeleteChatInput): Promise<void> {
  const key = entryKey(input.hostKey, input.chatId);
  const running = deleting.get(key);
  if (running) return running;
  const task = Promise.resolve().then(() => continueDeletion(input)).finally(() => { deleting.delete(key); });
  deleting.set(key, task);
  return task;
}
async function continueDeletion(input: DeleteChatInput): Promise<void> {
  const key = entryKey(input.hostKey, input.chatId);
  let entry = pendingDeletions.get(key);
  if (!entry) {
    await input.archive();
    entry = { hostKey: input.hostKey, chatId: input.chatId, botId: input.botId ?? "", title: input.title, needsSave: true, needsPurge: input.needsPurge !== false };
    pendingDeletions.set(key, entry);
  }
  await publish(input.hostKey, input.chatId);
  if (entry.needsPurge) {
    try {
      const result = await input.purge();
      if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true || !("skipped" in result) || result.skipped !== false) {
        throw new Error("历史清理尚未确认");
      }
      entry.needsPurge = false;
    } catch { /* 保留清理阶段，墓碑仍继续保存。 */ }
  }
  if (entry.needsSave) {
    try { if (await input.save()) entry.needsSave = false; } catch { /* 保留配置保存阶段供重试。 */ }
  }
  if (!entry.needsSave && !entry.needsPurge) pendingDeletions.delete(key);
  await publish(input.hostKey, input.chatId);
  if (entry.needsSave) throw new Error("会话已归档并保持发送封锁，删除记录尚未保存，请重试保存删除记录。");
  if (entry.needsPurge) throw new Error("会话已删除，历史记录尚未清理，请重试清理历史记录。");
}


let activeSettingsObservers = 0;
/** 记录当前挂载中的设置订阅者；无任何活跃订阅者时，已卸载组件不能凭旧墓碑快照落盘。 */
export function retainSettingsObserver(): () => void {
  activeSettingsObservers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeSettingsObservers = Math.max(0, activeSettingsObservers - 1);
  };
}
export function hasActiveSettingsObserver(): boolean {
  return activeSettingsObservers > 0;
}

/** 纯数据清理；草稿、记忆、宿主操作与持久化由主容器在确认后处理。 */
export function deleteChatUi(input: {
  ui: BotListUi;
  bookmarks: readonly MessageBookmark[] | undefined;
  hostKey: string;
  botId: string;
  chatId: string;
}): { ui: BotListUi; bookmarks: MessageBookmark[] } {
  const { ui, bookmarks, hostKey, botId, chatId } = input;
  return {
    ui: {
      ...ui,
      deletedChatKeys: addDeletedChatKey(ui.deletedChatKeys, hostKey, chatId),
      chatTitles: setChatTitleOverride(ui.chatTitles, hostKey, chatId, null),
      pinnedChats: ui.pinnedChats.filter((pin) => pin.botId !== botId || pin.chatId !== chatId),
      chatOrder: {
        ...ui.chatOrder,
        ...(ui.chatOrder[botId] ? { [botId]: ui.chatOrder[botId].filter((id) => id !== chatId) } : {}),
      },
    },
    // bookmarks 在设置顶层，不属于 BotListUi；同宿主的该会话全部清理。
    bookmarks: (bookmarks ?? []).filter((entry) => entry.hostId !== hostKey || entry.chatId !== chatId),
  };
}
