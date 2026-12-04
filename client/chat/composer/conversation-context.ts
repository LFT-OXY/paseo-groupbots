import { useSyncExternalStore } from "react";
import type { ComposerDraftStore } from "./draft-store";

export type ConversationContext = {
  status: "loading" | "ready" | "error" | "removed";
  source: string;
  summary: string;
};
type Loader = () => Promise<{ source: string; summary: string }>;
type Entry = ConversationContext & { load: Loader; token: object; pending: Promise<void> };
const stores = new WeakMap<ComposerDraftStore, Map<string, Entry>>();
const listeners = new Set<() => void>();
function map(store: ComposerDraftStore) {
  let value = stores.get(store);
  if (!value) { value = new Map(); stores.set(store, value); }
  return value;
}
function emit() { for (const listener of listeners) listener(); }
export function getConversationContext(store: ComposerDraftStore, key: string): ConversationContext | null { return map(store).get(key) ?? null; }
export function useConversationContext(store: ComposerDraftStore, key: string): ConversationContext | null {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => getConversationContext(store, key), () => null);
}

export function loadConversationContext(store: ComposerDraftStore, key: string, source: string, load: Loader): Promise<void> {
  const token = {};
  let settle!: () => void;
  const pending = new Promise<void>((resolve) => { settle = resolve; });
  map(store).set(key, { status: "loading", source, summary: "", load, token, pending }); emit();
  void (async () => {
    try {
      const result = await load();
      if (map(store).get(key)?.token !== token) return;
      if (!result.summary.trim()) throw new Error("上下文摘要为空");
      map(store).set(key, { status: "ready", ...result, load, token, pending }); emit();
    } catch {
      if (map(store).get(key)?.token !== token) return;
      map(store).set(key, { status: "error", source, summary: "", load, token, pending }); emit();
    } finally { settle(); }
  })();
  return pending;
}

export function invalidateContextRequests(store: ComposerDraftStore, key: string, expected = getConversationContext(store, key)) {
  if (getConversationContext(store, key) !== expected) return;
  map(store).delete(key); emit();
}

export function waitForContextReady(store: ComposerDraftStore, key: string, timeoutMs = 6000): Promise<ConversationContext | null> {
  const entry = map(store).get(key);
  if (entry?.status !== "loading") return Promise.resolve(entry ?? null);
  return new Promise((resolve) => {
    const finish = (context: ConversationContext | null) => {
      clearTimeout(timer);
      listeners.delete(check);
      resolve(context);
    };
    const check = () => {
      const current = map(store).get(key);
      // 取消、关闭或新请求均结束本次等待，不能借用下一代请求的摘要。
      if (current?.token !== entry.token || current.status !== "loading") finish(current?.token === entry.token || current?.status === "removed" ? current : null);
    };
    const timer = setTimeout(() => {
      finish(null);
      invalidateContextRequests(store, key, entry);
    }, timeoutMs);
    listeners.add(check);
    void entry.pending.then(check);
  });
}

export function updateConversationContext(store: ComposerDraftStore, key: string, action: "remove" | "undo" | "retry" | "dismiss") {
  const entry = map(store).get(key);
  if (!entry) return;
  if (action === "dismiss") { invalidateContextRequests(store, key, entry); return; }
  if (action === "retry" || (action === "undo" && !entry.summary)) { void loadConversationContext(store, key, entry.source, entry.load); return; }
  map(store).set(key, { ...entry, token: {}, status: action === "remove" ? "removed" : "ready" }); emit();
}

export function consumeConversationContext(store: ComposerDraftStore, key: string, expected: ConversationContext) {
  // 只消费本次发送捕获的版本，避免慢请求清掉用户后来加载的上下文。
  invalidateContextRequests(store, key, expected);
}

const PREFIX = "<paseo-group-context>\n";
const SUFFIX = "\n</paseo-group-context>\n\n";
export function attachConversationContext(text: string, context: ConversationContext | null): string {
  if (context?.status !== "ready") return text;
  return `${PREFIX}${JSON.stringify({ source: context.source, summary: context.summary })}${SUFFIX}${text}`;
}
export function stripConversationContext(text: string): { text: string; attached: boolean } {
  if (!text.startsWith(PREFIX)) return { text, attached: false };
  const end = text.indexOf(SUFFIX, PREFIX.length);
  if (end < 0) return { text, attached: false };
  try {
    const value: unknown = JSON.parse(text.slice(PREFIX.length, end));
    if (!value || typeof value !== "object" || !("summary" in value) || typeof value.summary !== "string" || !("source" in value) || typeof value.source !== "string") return { text, attached: false };
    return { text: text.slice(end + SUFFIX.length), attached: true };
  } catch { return { text, attached: false }; }
}
