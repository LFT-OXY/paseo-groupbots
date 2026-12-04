import type { DraftStorage } from "../device-store";

export type GroupDrawerMemory = "members" | "threads" | "library" | null;
export type LastActiveView =
  | { kind: "group"; roomId: string }
  | { kind: "direct"; botId: string; chatId: string | null }
  | { kind: "talent" }
  | { kind: "teamMap" };

type Memory = { drawers: Record<string, GroupDrawerMemory>; lastActiveView: LastActiveView | null };
const memories = new Map<string, Memory>();
const stores = new Map<string, DraftStorage>();
const revisions = new Map<string, number>();
const key = (hostId: string) => `@paseo-bots:view-memory:${encodeURIComponent(hostId)}`;
const lastKey = (hostId: string) => `${key(hostId)}:last`;
const drawersKey = (hostId: string) => `${key(hostId)}:groupDrawerStates`;
const empty = (): Memory => ({ drawers: {}, lastActiveView: null });
const drawerValid = (tab: unknown): tab is GroupDrawerMemory => tab === null || tab === "members" || tab === "threads" || tab === "library";

export function parseViewMemory(raw: string | null): Memory {
  try {
    const parsed = JSON.parse(raw ?? "null");
    const result = empty();
    if (!parsed || typeof parsed !== "object") return result;
    for (const [id, tab] of Object.entries(parsed.drawers ?? {})) {
      if (drawerValid(tab)) Object.defineProperty(result.drawers, id, { value: tab, enumerable: true, writable: true, configurable: true });
    }
    const view = parsed.lastActiveView;
    if (view?.kind === "group" && typeof view.roomId === "string") result.lastActiveView = { kind: "group", roomId: view.roomId };
    if (view?.kind === "direct" && typeof view.botId === "string" && (view.chatId === null || typeof view.chatId === "string")) result.lastActiveView = { kind: "direct", botId: view.botId, chatId: view.chatId };
    if (view?.kind === "talent" || view?.kind === "teamMap") result.lastActiveView = { kind: view.kind };
    return result;
  } catch { return empty(); }
}
function read(hostId: string): Memory {
  if (!memories.has(hostId)) memories.set(hostId, empty());
  return memories.get(hostId)!;
}
function write(hostId: string, itemKey: string, value: unknown): void {
  const storage = stores.get(hostId);
  if (storage) void (storage.writeAuxiliaryItem?.(itemKey, JSON.stringify(value)) ?? storage.writeItem(itemKey, JSON.stringify(value))).catch((error) => storage.reportError?.(error));
}

/** 群抽屉共用一个顶层条目，内部顺序为从旧到新的 LRU。 */
function readDrawers(hostId: string): Record<string, GroupDrawerMemory> {
  const raw = stores.get(hostId)?.readItemSync(drawersKey(hostId));
  if (raw != null) return parseViewMemory(`{"drawers":${raw}}`).drawers;
  return read(hostId).drawers;
}
export async function bindViewMemoryStorage(hostId: string, storage: DraftStorage): Promise<void> {
  stores.set(hostId, storage);
  const revision = revisions.get(hostId) ?? 0;
  const raw = await storage.readItem(lastKey(hostId));
  if ((revisions.get(hostId) ?? 0) === revision && raw !== null) {
    read(hostId).lastActiveView = parseViewMemory(`{"lastActiveView":${raw}}`).lastActiveView;
  }
}
export function getGroupDrawer(hostId: string, roomId: string): GroupDrawerMemory {
  const drawers = readDrawers(hostId);
  if (!Object.hasOwn(drawers, roomId)) return null;
  const tab = drawers[roomId]!;
  setGroupDrawer(hostId, roomId, tab);
  return tab;
}
export function setGroupDrawer(hostId: string, roomId: string, tab: GroupDrawerMemory): void {
  const drawers = readDrawers(hostId);
  delete drawers[roomId];
  Object.defineProperty(drawers, roomId, { value: tab, enumerable: true, writable: true, configurable: true });
  const bounded = Object.fromEntries(Object.entries(drawers).slice(-60));
  read(hostId).drawers = bounded;
  write(hostId, drawersKey(hostId), bounded);
}
export function getLastActiveView(hostId: string): LastActiveView | null {
  const raw = stores.get(hostId)?.readItemSync(lastKey(hostId));
  return raw === null || raw === undefined ? read(hostId).lastActiveView : parseViewMemory(`{"lastActiveView":${raw}}`).lastActiveView;
}
export function setLastActiveView(hostId: string, view: LastActiveView | null): void {
  revisions.set(hostId, (revisions.get(hostId) ?? 0) + 1);
  read(hostId).lastActiveView = view;
  write(hostId, lastKey(hostId), view);
}
export function clearGroupViewMemory(hostId: string, roomId: string): void {
  setGroupDrawer(hostId, roomId, null);
  const view = getLastActiveView(hostId);
  if (view?.kind === "group" && view.roomId === roomId) setLastActiveView(hostId, null);
}
export function clearDirectViewMemory(hostId: string, botId: string, chatId: string): void {
  const view = getLastActiveView(hostId);
  if (view?.kind === "direct" && view.botId === botId && view.chatId === chatId) setLastActiveView(hostId, null);
}

export function isGroupListSettled(query: { isSuccess: boolean; isFetching: boolean }): boolean {
  return query.isSuccess && !query.isFetching;
}

/** 只恢复仍有效的目标；加载是否完成由调用方把关。 */
export function resolveLastActiveView(view: LastActiveView | null, input: {
  roomIds: readonly string[]; botIds: readonly string[]; streamMode: boolean;
  isDeleted?: (botId: string, chatId: string) => boolean;
}): LastActiveView | null {
  if (!view) return null;
  if (view.kind === "group") return input.streamMode && input.roomIds.includes(view.roomId) ? view : null;
  if (view.kind === "direct") return input.botIds.includes(view.botId) && !(view.chatId && input.isDeleted?.(view.botId, view.chatId)) ? view : null;
  return view.kind === "talent" && !input.streamMode ? null : view;
}
