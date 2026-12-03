// Modified from paseo-plugin-genui v0.3.3 (Apache-2.0) for paseo-groupbots: delegated storage persistence to client/web.ts without local DOM globals.
import { readWebStorage, writeWebStorage } from "../../web";

/** 内存兜底存储，确保移动端或无 localStorage 环境下 GenUI 交互状态仍正常可用。 */
const memoryStore = new Map<string, string>();

export function readStorage(key: string): string | null {
  const persisted = readWebStorage(key);
  if (persisted !== null) return persisted;
  return memoryStore.get(key) ?? null;
}

export function writeStorage(key: string, value: string): void {
  memoryStore.set(key, value);
  writeWebStorage(key, value);
}
