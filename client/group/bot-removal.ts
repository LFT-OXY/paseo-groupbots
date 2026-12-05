import type { GroupRoomSnapshot, GroupRoomSummary } from "../../shared/group-room";

/** 删除 Bot 时受影响的协作群：只统计未归档且成员含该 Bot 的群（已归档群保留为历史，不改数据）。 */
export function botRoomMemberships(rooms: readonly GroupRoomSummary[], botId: string) {
  const affected = rooms.filter((room) => !room.archivedAt && room.memberBotIds.includes(botId));
  return { rooms: affected, primaryCount: affected.filter((room) => room.primaryBotId === botId).length };
}

/** 与服务端 removeMember 的拦截条件保持一致，并额外覆盖主线回合进行中/待授权。 */
export function isBotBusyInRoom(snapshot: GroupRoomSnapshot, botId: string): boolean {
  return (
    snapshot.runningBotIds.includes(botId) ||
    snapshot.permissionBotIds.includes(botId) ||
    snapshot.threads.some((thread) => thread.targetBotId === botId && (thread.status === "running" || thread.status === "permission")) ||
    snapshot.messages.some((message) => message.senderBotId === botId && message.pending)
  );
}

/** 拉取相关群的最新快照，返回仍含该 Bot 的未归档群，以及第一个该 Bot 仍在执行任务的群名。 */
export async function precheckBotRooms(input: {
  botId: string;
  rooms: readonly GroupRoomSummary[];
  getSnapshot(roomId: string): Promise<GroupRoomSnapshot | null>;
}): Promise<{ targets: GroupRoomSnapshot[]; busyRoomName: string | null }> {
  const snapshots = await Promise.all(input.rooms.map((room) => input.getSnapshot(room.id)));
  const targets = snapshots.filter(
    (snapshot): snapshot is GroupRoomSnapshot => !!snapshot && !snapshot.room.archivedAt && snapshot.room.members.some((member) => member.botId === input.botId),
  );
  return { targets, busyRoomName: targets.find((snapshot) => isBotBusyInRoom(snapshot, input.botId))?.room.name ?? null };
}

export type BotRoomRemovalResult =
  | { kind: "ok"; removedRoomIds: string[] }
  | { kind: "busy"; roomName: string }
  | { kind: "failed"; roomName: string; error: unknown; removedRoomNames: string[] };

/**
 * 先用最新快照对所有相关群整体预检（任一群忙则一个都不动），再逐群移出。
 * 移出中途失败即停：已移出的群保持移出后的状态（服务端已归档成员 Agent、转交主控并写系统消息），未处理的群保持原样。
 */
export async function removeBotFromRooms(input: {
  botId: string;
  rooms: readonly GroupRoomSummary[];
  getSnapshot(roomId: string): Promise<GroupRoomSnapshot | null>;
  removeMember(input: { roomId: string; botId: string }): Promise<unknown>;
}): Promise<BotRoomRemovalResult> {
  const { botId } = input;
  const { targets, busyRoomName } = await precheckBotRooms(input);
  if (busyRoomName !== null) return { kind: "busy", roomName: busyRoomName };
  const removed: GroupRoomSnapshot[] = [];
  for (const snapshot of targets) {
    try {
      await input.removeMember({ roomId: snapshot.room.id, botId });
    } catch (error) {
      return { kind: "failed", roomName: snapshot.room.name, error, removedRoomNames: removed.map((entry) => entry.room.name) };
    }
    removed.push(snapshot);
  }
  return { kind: "ok", removedRoomIds: removed.map((entry) => entry.room.id) };
}
