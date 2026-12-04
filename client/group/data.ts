import { useRpc } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import type { WireAttachment, WireImage } from "../../shared/attachments";
import type { ChatModelOverride } from "../../shared/bot";
import {
  groupCreateRpc,
  toGroupRoomSummary,
  groupGetRpc,
  groupHandoffSummaryRpc,
  groupInviteRpc,
  groupListRpc,
  groupLoopContinueRpc,
  groupPromoteRpc,
  groupRemoveMemberRpc,
  groupSendRpc,
  groupSetMemberModelRpc,
  groupThreadSteerRpc,
  groupThreadStopRpc,
  groupStopMainTurnRpc,
  groupUpdateRpc,
  type GroupAutonomyMode,
  type GroupRoomSnapshot,
  type GroupRoomSummary,
  type RoomMemberStatus,
} from "../../shared/group-room";

export const GROUP_ROOMS_QUERY_KEY = ["paseo-bots", "group-rooms"] as const;

export function groupRoomQueryKey(roomId: string) {
  return ["paseo-bots", "group-room", roomId] as const;
}

/** 拉取所有协作群轻量索引，供左侧融合会话流展示。 */
export function useGroupRooms(includeArchived = false, enabled = true) {
  const listRooms = useRpc(groupListRpc);
  return useQuery<GroupRoomSummary[]>({
    queryKey: [...GROUP_ROOMS_QUERY_KEY, includeArchived],
    enabled,
    staleTime: 2_000,
    refetchInterval: enabled ? 4_000 : false,
    queryFn: async () => {
      const result = await listRooms({ includeArchived });
      return result.rooms;
    },
  });
}

/** 拉取单个协作群完整快照；存在运行中 Bot 或活跃线程时自动加快轮询频率。 */
export function useGroupRoomSnapshot(roomId: string | null) {
  const getRoom = useRpc(groupGetRpc);
  return useQuery<GroupRoomSnapshot | null>({
    queryKey: roomId ? groupRoomQueryKey(roomId) : ["paseo-bots", "group-room", "none"],
    enabled: Boolean(roomId),
    staleTime: 1_000,
    refetchInterval: (query) => {
      const snapshot = query.state.data;
      if (!snapshot) return 3_000;
      const hasRunning =
        snapshot.runningBotIds.length > 0 ||
        snapshot.permissionBotIds.length > 0 ||
        snapshot.threads.some((thread) => thread.status === "running" || thread.status === "permission") ||
        snapshot.delegations.some((delegation) => delegation.status === "running" || delegation.status === "permission") ||
        snapshot.messages.some((message) => message.pending);
      return hasRunning ? 1_500 : 4_000;
    },
    queryFn: async () => {
      if (!roomId) return null;
      const result = await getRoom({ roomId });
      return result.snapshot;
    },
  });
}

export async function cacheCreatedGroupRoom(queryClient: ReturnType<typeof useQueryClient>, snapshot: GroupRoomSnapshot): Promise<void> {
  // 先取消旧列表请求，防止创建前的响应覆盖刚创建的群。
  await queryClient.cancelQueries({ queryKey: GROUP_ROOMS_QUERY_KEY });
  const summary = toGroupRoomSummary(snapshot.room, snapshot.messages, snapshot.threads, snapshot.library);
  for (const includeArchived of [false, true]) {
    queryClient.setQueryData<GroupRoomSummary[]>([...GROUP_ROOMS_QUERY_KEY, includeArchived], (rooms = []) => [summary, ...rooms.filter((room) => room.id !== summary.id)]);
  }
}

/** 协作群变更操作集合，自动同步单群快照缓存并刷新左侧会话流列表。 */
export function useGroupActions() {
  const queryClient = useQueryClient();
  const createRpc = useRpc(groupCreateRpc);
  const updateRpc = useRpc(groupUpdateRpc);
  const inviteRpc = useRpc(groupInviteRpc);
  const removeMemberRpc = useRpc(groupRemoveMemberRpc);
  const sendRpc = useRpc(groupSendRpc);
  const setMemberModelRpc = useRpc(groupSetMemberModelRpc);
  const threadSteerRpc = useRpc(groupThreadSteerRpc);
  const threadStopRpc = useRpc(groupThreadStopRpc);
  const stopMainTurnRpc = useRpc(groupStopMainTurnRpc);
  const loopContinueRpc = useRpc(groupLoopContinueRpc);
  const promoteRpc = useRpc(groupPromoteRpc);
  const handoffSummaryRpc = useRpc(groupHandoffSummaryRpc);

  const syncSnapshot = useCallback(
    (snapshot: GroupRoomSnapshot) => {
      queryClient.setQueryData(groupRoomQueryKey(snapshot.room.id), snapshot);
      void queryClient.invalidateQueries({ queryKey: GROUP_ROOMS_QUERY_KEY });
    },
    [queryClient],
  );

  const invalidateRoom = useCallback(
    (roomId: string) => {
      void queryClient.invalidateQueries({ queryKey: groupRoomQueryKey(roomId) });
      void queryClient.invalidateQueries({ queryKey: GROUP_ROOMS_QUERY_KEY });
    },
    [queryClient],
  );

  return useMemo(
    () => ({
      createRoom: async (input: {
        name: string;
        memberBotIds: string[];
        primaryBotId?: string | null;
        autonomyMode?: GroupAutonomyMode;
        instructions?: string;
      }) => {
        const result = await createRpc(input);
        await cacheCreatedGroupRoom(queryClient, result.snapshot);
        syncSnapshot(result.snapshot);
        return result.snapshot;
      },
      updateRoom: async (input: {
        roomId: string;
        name?: string;
        primaryBotId?: string;
        memberStatus?: { botId: string; status: RoomMemberStatus };
        autonomyMode?: GroupAutonomyMode;
        instructions?: string;
        autoRelayPaused?: boolean;
        pinned?: boolean;
        archived?: boolean;
      }) => {
        const result = await updateRpc(input);
        syncSnapshot(result.snapshot);
        return result.snapshot;
      },
      inviteMembers: async (input: { roomId: string; botIds: string[]; syncSummary?: boolean }) => {
        const result = await inviteRpc({
          roomId: input.roomId,
          botIds: input.botIds,
          syncSummary: input.syncSummary ?? true,
        });
        syncSnapshot(result.snapshot);
        return result;
      },
      removeMember: async (input: { roomId: string; botId: string }) => {
        const result = await removeMemberRpc(input);
        syncSnapshot(result.snapshot);
        return result.snapshot;
      },
      sendMessage: async (input: {
        roomId: string;
        text: string;
        mentions?: string[];
        clientMessageId?: string;
        images?: WireImage[];
        attachments?: WireAttachment[];
      }) => {
        const result = await sendRpc(input);
        syncSnapshot(result.snapshot);
        return result;
      },
      setMemberModel: async (input: {
        roomId: string;
        botId: string;
        modelOverride: ChatModelOverride | null;
      }) => {
        const result = await setMemberModelRpc(input);
        syncSnapshot(result.snapshot);
        return result;
      },
      steerThread: async (input: { roomId: string; threadId: string; text: string }) => {
        const result = await threadSteerRpc(input);
        invalidateRoom(input.roomId);
        return result.thread;
      },
      stopMainTurn: async (input: { roomId: string; botId?: string; messageId?: string }) => {
        const result = await stopMainTurnRpc(input);
        syncSnapshot(result.snapshot);
        return result;
      },
      stopThread: async (input: { roomId: string; threadId: string }) => {
        const result = await threadStopRpc(input);
        invalidateRoom(input.roomId);
        return result.thread;
      },
      continueLoop: async (input: { roomId: string; prompt?: string }) => {
        const result = await loopContinueRpc(input);
        syncSnapshot(result.snapshot);
        return result.snapshot;
      },
      promoteToGroup: async (input: {
        sourceBotId: string;
        sourceChatId: string | null;
        name: string;
        inviteBotIds: string[];
        syncSummary?: boolean;
      }) => {
        const result = await promoteRpc({
          ...input,
          syncSummary: input.syncSummary ?? true,
        });
        await cacheCreatedGroupRoom(queryClient, result.snapshot);
        syncSnapshot(result.snapshot);
        return result.snapshot;
      },
      handoffSummary: async (input: { roomId: string; targetBotId: string }) => handoffSummaryRpc(input),
      invalidateRoom,
    }),
    [
      createRpc,
      updateRpc,
      inviteRpc,
      removeMemberRpc,
      sendRpc,
      setMemberModelRpc,
      threadSteerRpc,
      threadStopRpc,
      stopMainTurnRpc,
      loopContinueRpc,
      promoteRpc,
      handoffSummaryRpc,
      syncSnapshot,
      queryClient,
      invalidateRoom,
    ],
  );
}
