import { useEffect, useState } from "react";
import type { GroupRoomSummary } from "../../shared/group-room";
import type { DraftStorage } from "../device-store";

export const GROUP_READ_KEY = "@paseo-bots:group-last-read-seq";
export type ReadWatermarks = Record<string, number>;

export function parseReadWatermarks(raw: string | null): ReadWatermarks {
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, seq]) => typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0));
  } catch { return {}; }
}

export function mergeReadWatermarks(...values: ReadWatermarks[]): ReadWatermarks {
  const merged: ReadWatermarks = {};
  for (const value of values) for (const [id, seq] of Object.entries(value)) merged[id] = Math.max(merged[id] ?? 0, seq);
  return merged;
}

export function advanceGroupRead(rooms: readonly GroupRoomSummary[], activeRoomId: string | null, previous: ReadWatermarks): ReadWatermarks {
  const next = { ...previous };
  for (const room of rooms) {
    if (next[room.id] === undefined || room.id === activeRoomId) next[room.id] = Math.max(next[room.id] ?? 0, room.latestSeq ?? 0);
  }
  return next;
}

export function groupUnreadCount(room: GroupRoomSummary, activeRoomId: string | null, watermarks: ReadWatermarks): number {
  if (room.archivedAt != null || room.id === activeRoomId || watermarks[room.id] === undefined) return 0;
  return new Set((room.unreadCandidateSeqs ?? []).filter((seq) => seq > watermarks[room.id]!)).size;
}

export function useGroupUnread(storage: DraftStorage, scope: string, rooms: readonly GroupRoomSummary[], activeRoomId: string | null): Record<string, number> {
  const key = `${GROUP_READ_KEY}:${scope}`;
  const [saved, setSaved] = useState<{ key: string; marks: ReadWatermarks } | null>(null);
  useEffect(() => {
    let live = true;
    let hydrated = false;
    const sync = () => {
      if (!live || !hydrated) return;
      const latest = parseReadWatermarks(storage.readItemSync(key));
      setSaved((previous) => {
        const marks = mergeReadWatermarks(previous?.key === key ? previous.marks : {}, latest);
        return previous?.key === key && JSON.stringify(previous.marks) === JSON.stringify(marks) ? previous : { key, marks };
      });
    };
    const unsubscribe = storage.subscribe(sync);
    void storage.readItem(key).then((raw) => {
      if (!live) return;
      hydrated = true;
      setSaved({ key, marks: parseReadWatermarks(raw) });
      sync();
    }).catch((error: unknown) => storage.reportError?.(error));
    return () => { live = false; unsubscribe(); };
  }, [storage, key]);
  const current = saved?.key === key ? mergeReadWatermarks(saved.marks, parseReadWatermarks(storage.readItemSync(key))) : {};
  const marks = saved?.key === key ? advanceGroupRead(rooms, activeRoomId, current) : {};
  const serialized = JSON.stringify(marks);
  useEffect(() => {
    if (!saved || saved.key !== key || serialized === JSON.stringify(saved.marks)) return;
    // 多个挂载中的页面共享水位；写前合并最新值，任何页面都不能把已读状态倒退。
    const latest = parseReadWatermarks(storage.readItemSync(key));
    const next = mergeReadWatermarks(latest, JSON.parse(serialized) as ReadWatermarks);
    setSaved({ key, marks: next });
    const value = JSON.stringify(next);
    if (value !== JSON.stringify(latest)) void (storage.writeAuxiliaryItem?.(key, value) ?? storage.writeItem(key, value)).catch((error: unknown) => storage.reportError?.(error));
  }, [storage, key, saved, serialized]);
  return Object.fromEntries(rooms.map((room) => [room.id, groupUnreadCount(room, activeRoomId, marks)]));
}
