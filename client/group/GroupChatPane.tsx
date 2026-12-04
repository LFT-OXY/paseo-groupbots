import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsAction, SettingsCard, SettingsRow, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type LayoutRectangle,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView as NativeScrollView,
  type TextInput as NativeTextInput,
} from "react-native";
import {
  newAttachmentId,
  normalizeMimeType,
  preflightFile,
  toGroupWire,
  type ComposerAttachment,
  type WireAttachment,
  type WireImage,
} from "../../shared/attachments";
import type { Bot, BotGroup, ChatModelOverride } from "../../shared/bot";
import {
  resolveGroupMentions,
  type GroupAutonomyMode,
  type GroupMessage,
  type GroupMessageKind,
  type GroupRoomSnapshot,
  type GroupThread,
  type RoomMember,
  type RoomMemberStatus,
} from "../../shared/group-room";
import { uploadRpc } from "../../shared/rpc";
import { AttachmentPill, PendingAttachmentPill } from "../AttachmentPill";
import { GroupInteractionCard } from "./GroupInteractionCard";
import { GroupProposalCard } from "./GroupProposalCard";
import { TransferProposalCard } from "../chat/stream/TransferProposalCard";
import { groupRoomQueryKey } from "./data";
import { threadTimelineSummary } from "./timeline";
import { groupDraftKey, groupDrafts, useGroupDraft } from "./drafts";
import { PermissionCard } from "../chat/Permission";
import { Avatar } from "../Avatar";
import type { BotHost } from "../data";
import { Markdown } from "../Markdown";
import { useI18n } from "../i18n";
import { scrollMenuItemIntoView, type MenuItemLayout, type ScrollableMenuRef } from "../lib/menu-scroll";
import { getScrollMemory, groupScrollMemoryKey, setScrollMemory } from "../lib/scroll-memory";
import { getGroupDrawer, setGroupDrawer } from "../lib/view-memory";
import { GenUiBlock } from "../genui";
import { TurnProgressRail } from "../chat/TurnProgressRail";
import { isReducedMotion, ScrollToBottomButton } from "../chat/ScrollToBottomButton";
import { activeGroupTurn, GROUP_CONTENT_MAX_WIDTH, groupGenUiScope, groupMessageSegments, groupNearBottom, groupSystemText, groupTurnAnchors } from "./v53-view";
import { errorText, nativeTokens, placeholderColor, useHover, withAlpha } from "../native";
import type { PaseoApi } from "../paseo";
import { content, ui } from "../typography";
import {
  createPointerHoverGuard,
  filterGroupMentionMembers,
  parseMentionQuery,
  replaceMentionToken,
} from "../chat/composer/mention";
import { useInputHeight } from "../chat/composer/height";
import {
  isImeComposing,
  MIN_INPUT_HEIGHT_NATIVE,
  MIN_INPUT_HEIGHT_WEB,
  resolveEnterKey,
  resolveMaxInputHeight,
  type ComposerKeyEvent,
} from "../chat/composer/logic";
import { useSendBehavior } from "../chat/composer/storage";
import { measureAnchor, useMenu, type MenuEntry } from "../ui/Menu";
import { tooltip } from "../ui/Tooltip";
import { useChat } from "../useChat";
import {
  canRenderWebIframe,
  mountSandboxedAppIframe,
  measureWebRowTop,
  decodeUtf8,
  domNode,
  listenForFileDrop,
  listenForImagePaste,
  pickFileHandles,
  scrollWebListToEnd,
  scrollWebListToOffset,
  type FileHandle,
} from "../web";
import { InviteMembersDialog } from "./GroupDialogs";
import { canStopGroupThread, countActiveWorkItems, GroupRightDrawer, toggleRightDrawer, type GroupDrawerTab } from "./GroupRightDrawer";

type Colors = PluginTheme["colors"];
const isWeb = Platform.OS === "web";

export type BubbleAlignment = "right" | "left" | "center";

/** 协作群主消息流对齐规则（修订①：用户靠右、Bot 靠左、系统与熔断提示居中）。 */
export function resolveBubbleAlignment(kind: GroupMessageKind): BubbleAlignment {
  if (kind === "user") return "right";
  if (kind === "system" || kind === "loop_cap_alert") return "center";
  return "left";
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export interface GroupChatPaneProps {
  colors: Colors;
  hostId: string;
  roomId: string;
  snapshot: GroupRoomSnapshot | null;
  loading: boolean;
  bots: readonly Bot[];
  groups: readonly BotGroup[];
  loopCap: number;
  localApi: PaseoApi | null;
  localHost?: BotHost | null;
  compact: boolean;
  enableGenUi?: boolean;
  bottomInset: number;
  onBack?(): void;
  onRenameRoom(): void;
  onSendMessage(
    roomId: string,
    text: string,
    mentions: string[],
    payload?: { images: WireImage[]; attachments: WireAttachment[] },
  ): Promise<void>;
  onSetPrimary(botId: string): Promise<void>;
  onToggleMemberStatus(botId: string, nextStatus: RoomMemberStatus): Promise<void>;
  onInviteMembers(botIds: string[], syncSummary: boolean): Promise<void>;
  onRemoveMember(botId: string): Promise<void>;
  onSetMemberModel?(
    botId: string,
    modelOverride: ChatModelOverride | null,
  ): Promise<{ notice?: string | null; partialWarning?: string | null }>;
  onContinue1v1(botId: string): Promise<void>;
  onSteerThread(threadId: string, text: string): Promise<void>;
  onStopThread(threadId: string): Promise<void>;
  onContinueLoop(): Promise<void>;
  onChangeAutonomyMode?(mode: GroupAutonomyMode): Promise<void>;
  onSaveInstructions?(text: string): Promise<void>;
  onToggleAutoRelayPaused?(paused: boolean): Promise<void>;
  onOpenAgentSession?(botId: string, agentId: string): void;
  onOpenNativeAgentSession?(botId: string, agentId: string): void;
}

export function GroupChatPane(props: GroupChatPaneProps) {
  return <GroupChatPaneContent key={groupDraftKey(props.hostId, props.roomId)} {...props} />;
}

function GroupChatPaneContent({
  hostId,
  roomId,
  colors,
  snapshot,
  loading,
  bots,
  groups,
  loopCap,
  localApi,
  localHost = null,
  compact,
  enableGenUi = false,
  bottomInset,
  onBack,
  onRenameRoom,
  onSendMessage,
  onSetPrimary,
  onToggleMemberStatus,
  onInviteMembers,
  onRemoveMember,
  onSetMemberModel,
  onContinue1v1,
  onSteerThread,
  onStopThread,
  onContinueLoop,
  onChangeAutonomyMode,
  onSaveInstructions,
  onToggleAutoRelayPaused,
  onOpenAgentSession,
  onOpenNativeAgentSession,
}: GroupChatPaneProps) {
  const { t, bi } = useI18n();
  const tokens = nativeTokens(colors);
  const toast = useToast();
  const menu = useMenu();
  const upload = useRpc(uploadRpc);
  const queryClient = useQueryClient();
  const { height: windowHeight } = useWindowDimensions();
  // 遵循用户发送行为偏好（群聊为非阻塞异步路由，桌面端 Enter 发送、Shift+Enter 换行）。
  useSendBehavior();

  const [drawer, updateDrawer] = useState<GroupDrawerTab | null>(() => getGroupDrawer(hostId, roomId));
  const setDrawer = (next: GroupDrawerTab | null | ((current: GroupDrawerTab | null) => GroupDrawerTab | null)) => {
    const value = typeof next === "function" ? next(drawer) : next;
    setGroupDrawer(hostId, roomId, value);
    updateDrawer(value);
  };
  const [inviteOpen, setInviteOpen] = useState(false);
  const [expandedThreadId, setExpandedThreadId] = useState<string | null>(null);
  const draftKey = groupDraftKey(hostId, roomId);
  const { text: draft, mentions: explicitMentions, attachments: draftAttachments, sending } = useGroupDraft(draftKey);
  const [pendingAttachments, setPendingAttachments] = useState<{ id: string; name: string }[]>([]);
  const [pasting, setPasting] = useState(false);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [mentionKeyNavNonce, setMentionKeyNavNonce] = useState(0);
  const [activeMentionBotId, setActiveMentionBotId] = useState<string | null>(null);
  const hoverGuardRef = useRef(createPointerHoverGuard());
  const mentionScrollRef = useRef<ScrollableMenuRef | null>(null);
  const mentionScrollOffsetRef = useRef(0);
  const mentionViewportHeightRef = useRef(240);
  const mentionItemLayoutsRef = useRef(new Map<string, MenuItemLayout>());
  const mentionItemRefs = useRef(new Map<string, unknown>());
  const lastMentionScrolledNonceRef = useRef(0);
  const [continuingLoop, setContinuingLoop] = useState(false);
  const [switchingAutonomy, setSwitchingAutonomy] = useState(false);
  const [togglingRelayPause, setTogglingRelayPause] = useState(false);

  const paneRef = useRef<View>(null);
  const inputRef = useRef<NativeTextInput>(null);
  const attachRef = useRef<View>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 会话滚动位置记忆（PRD 2.4）：首次进入滚底，切回时恢复上次停留位置或保持贴底。
  const scrollMemoryKey = groupScrollMemoryKey(roomId, hostId);
  const initialMemoryRef = useRef<ReturnType<typeof getScrollMemory> | undefined>(undefined);
  if (initialMemoryRef.current === undefined) {
    initialMemoryRef.current = getScrollMemory(scrollMemoryKey);
  }
  const initialOffset = initialMemoryRef.current?.mode === "offset" ? initialMemoryRef.current.scrollTop : null;
  const scrollRef = useRef<(NativeScrollView & { getScrollableNode?: () => unknown }) | null>(null);
  const isAtBottomRef = useRef(initialOffset === null);
  const scrollingToBottomRef = useRef(false);
  const lastRequestedBottomHeightRef = useRef<number | null>(null);
  const userScrollGestureRef = useRef(false);
  const touchYRef = useRef<number | null>(null);
  const cancelBottomFollow = () => {
    pendingRestoreOffsetRef.current = null;
    initialScrollPendingRef.current = false;
    scrollingToBottomRef.current = false;
    isAtBottomRef.current = false;
  };
  const [nearBottom, setNearBottom] = useState(initialOffset === null);
  const [hasUnread, setHasUnread] = useState(false);
  const [streamWidth, setStreamWidth] = useState(0);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [highlightedTurnId, setHighlightedTurnId] = useState<string | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (highlightTimer.current) clearTimeout(highlightTimer.current); }, []);
  const turns = useMemo(() => groupTurnAnchors(snapshot?.messages ?? []), [snapshot?.messages]);
  const turnPositions = useRef(new Map<string, number>());
  const showRail = isWeb && !compact && streamWidth >= 720 && turns.length >= 2;
  const pendingRestoreOffsetRef = useRef<number | null>(initialOffset);
  const initialScrollPendingRef = useRef(initialOffset === null);
  const scrollMetricsRef = useRef({ offset: initialOffset ?? 0, content: 0, viewport: 0 });

  const restoreSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearRestoreSettleTimer = useCallback(() => {
    if (restoreSettleTimerRef.current !== null) {
      clearTimeout(restoreSettleTimerRef.current);
      restoreSettleTimerRef.current = null;
    }
  }, []);
  useEffect(() => clearRestoreSettleTimer, [clearRestoreSettleTimer]);

  const scrollToEndNow = useCallback((animated: boolean) => {
    clearRestoreSettleTimer();
    pendingRestoreOffsetRef.current = null;
    isAtBottomRef.current = true;
    setNearBottom(true);
    setHasUnread(false);
    animated = animated && !isReducedMotion();
    scrollingToBottomRef.current = true;
    lastRequestedBottomHeightRef.current = scrollMetricsRef.current.content;
    setScrollMemory(scrollMemoryKey, { mode: "bottom" });
    if (isWeb && scrollRef.current && typeof scrollRef.current.getScrollableNode === "function") {
      scrollWebListToEnd(scrollRef.current as { getScrollableNode(): unknown }, animated);
    } else {
      scrollRef.current?.scrollToEnd?.({ animated });
    }
  }, [scrollMemoryKey, clearRestoreSettleTimer]);

  const scrollToOffsetNow = useCallback((offset: number) => {
    if (isWeb && scrollRef.current && typeof scrollRef.current.getScrollableNode === "function") {
      scrollWebListToOffset(scrollRef.current as { getScrollableNode(): unknown }, offset, false);
    } else {
      scrollRef.current?.scrollTo?.({ y: Math.max(0, offset), animated: false });
    }
    scrollMetricsRef.current.offset = Math.max(0, offset);
  }, []);

  const tryRestoreGroupScroll = useCallback((target: number) => {
    scrollToOffsetNow(target);
    const { content, viewport } = scrollMetricsRef.current;
    if (viewport > 0 && content >= target + viewport) {
      clearRestoreSettleTimer();
      pendingRestoreOffsetRef.current = null;
      return;
    }
    clearRestoreSettleTimer();
    restoreSettleTimerRef.current = setTimeout(() => {
      restoreSettleTimerRef.current = null;
      if (pendingRestoreOffsetRef.current === target) {
        scrollToOffsetNow(target);
        pendingRestoreOffsetRef.current = null;
      }
    }, 300);
  }, [scrollToOffsetNow, clearRestoreSettleTimer]);

  const minInputHeight = isWeb ? MIN_INPUT_HEIGHT_WEB : MIN_INPUT_HEIGHT_NATIVE;
  const inputHeight = useInputHeight(
    inputRef,
    draft,
    minInputHeight,
    resolveMaxInputHeight(windowHeight),
    content(),
    Boolean(snapshot && !snapshot.room.archivedAt),
  );

  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const teamNameByBotId = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of groups) {
      for (const memberId of group.memberIds) {
        if (!map.has(memberId)) map.set(memberId, group.name);
      }
    }
    return map;
  }, [groups]);
  const memberDescriptors = useMemo(
    () =>
      (snapshot?.room.members ?? []).map((member) => ({
        botId: member.botId,
        name: botsById.get(member.botId)?.name ?? member.botId,
      })),
    [snapshot?.room.members, botsById],
  );
  const mentionMatch = useMemo(() => parseMentionQuery(draft), [draft]);
  const filteredMentionMembers = useMemo(
    () =>
      mentionMatch && snapshot
        ? filterGroupMentionMembers({
            members: snapshot.room.members,
            botsById,
            primaryBotId: snapshot.room.primaryBotId,
            query: mentionMatch.query,
          })
        : [],
    [mentionMatch, snapshot, botsById],
  );
  const mentionsVisible = mentionMatch !== null && !mentionDismissed;

  useEffect(() => {
    if (mentionMatch === null) setMentionDismissed(false);
  }, [mentionMatch?.start]);

  useEffect(() => {
    if (!mentionsVisible || filteredMentionMembers.length === 0) {
      setActiveMentionBotId(null);
      return;
    }
    if (!activeMentionBotId || !filteredMentionMembers.some((member) => member.botId === activeMentionBotId)) {
      setActiveMentionBotId(filteredMentionMembers[0]!.botId);
    }
  }, [mentionsVisible, filteredMentionMembers, activeMentionBotId]);

  // 群聊 @ 候选浮层键盘导航自动滚动跟随（PRD 2.6）：仅在 keyboardNavNonce 递增时触发。
  useEffect(() => {
    if (
      !mentionsVisible ||
      mentionKeyNavNonce <= 0 ||
      mentionKeyNavNonce === lastMentionScrolledNonceRef.current ||
      !activeMentionBotId
    ) {
      return;
    }
    lastMentionScrolledNonceRef.current = mentionKeyNavNonce;
    scrollMenuItemIntoView({
      itemNodeRef: mentionItemRefs.current.get(activeMentionBotId),
      scrollViewRef: mentionScrollRef.current,
      itemLayout: mentionItemLayoutsRef.current.get(activeMentionBotId),
      scrollOffset: mentionScrollOffsetRef.current,
      viewportHeight: mentionViewportHeightRef.current,
    });
  }, [mentionsVisible, mentionKeyNavNonce, activeMentionBotId]);

  // 群聊附件处理：剪贴板粘贴图片、菜单选文件、整窗拖拽文件（PRD 2.2）。
  const uploadTargetBotId = snapshot?.room.primaryBotId ?? snapshot?.room.members[0]?.botId ?? null;
  const isReadOnlyRoom = Boolean(snapshot?.room.archivedAt);
  const canUploadFiles = Boolean(uploadTargetBotId && (localHost ? localHost.isLocal : true));

  const addFiles = useCallback(
    async (files: FileHandle[]) => {
      if (isReadOnlyRoom || files.length === 0) return;
      const accepted: { file: FileHandle; kind: ComposerAttachment["kind"]; mimeType: string; pendingId: string }[] = [];
      for (const file of files) {
        const mimeType = normalizeMimeType(file.mimeType) || "application/octet-stream";
        const { kind, reason } = preflightFile(file.name, mimeType, file.size, canUploadFiles);
        if (reason) {
          toast.error(`${file.name}: ${reason}`);
          continue;
        }
        accepted.push({ file, kind, mimeType, pendingId: newAttachmentId() });
      }
      if (accepted.length === 0) return;
      setPendingAttachments((current) => [...current, ...accepted.map((entry) => ({ id: entry.pendingId, name: entry.file.name }))]);
      for (const { file, kind, mimeType, pendingId } of accepted) {
        try {
          const base64 = await file.readBase64();
          let attachment: ComposerAttachment;
          if (kind === "image") {
            attachment = { kind, id: newAttachmentId(), name: file.name, mimeType, size: file.size, data: base64 };
          } else if (kind === "text") {
            attachment = { kind, id: newAttachmentId(), name: file.name, size: file.size, text: decodeUtf8(base64) };
          } else {
            if (!uploadTargetBotId) {
              toast.error(bi("No target bot available for file upload.", "当前群暂无可用的文件上传目标 Bot。"));
              continue;
            }
            const stored = await upload({ botId: uploadTargetBotId, fileName: file.name, dataBase64: base64 });
            attachment = { kind, id: newAttachmentId(), name: file.name, mimeType, size: stored.size, path: stored.path };
          }
          const latestDraft = groupDrafts.read(draftKey);
          groupDrafts.patch(draftKey, { attachments: [...latestDraft.attachments, attachment] });
        } catch (error) {
          toast.error(error instanceof Error ? error.message : bi("Failed to upload file", "上传文件失败"));
        } finally {
          if (mountedRef.current) {
            setPendingAttachments((current) => current.filter((entry) => entry.id !== pendingId));
          }
        }
      }
    },
    [isReadOnlyRoom, canUploadFiles, uploadTargetBotId, upload, draftKey, toast, bi],
  );

  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;
  const dropEnabledRef = useRef(false);
  dropEnabledRef.current = !isReadOnlyRoom && !sending && pendingAttachments.length === 0;

  // Web 端监听输入框 Cmd/Ctrl+V 粘贴图片
  useEffect(() => {
    if (!isWeb || isReadOnlyRoom) return;
    return listenForImagePaste(domNode(inputRef.current), (files) => void addFilesRef.current(files));
  }, [isReadOnlyRoom, Boolean(snapshot)]);

  // Web 端监听整窗拖拽文件上传
  useEffect(() => {
    if (!isWeb || isReadOnlyRoom) return;
    const target = domNode(paneRef.current);
    if (!target) return;
    return listenForFileDrop(target, {
      label: bi("Drop files here", "拖拽文件到此处上传"),
      background: colors.surface0,
      foreground: colors.foreground,
      isEnabled: () => dropEnabledRef.current,
      onFiles: (files) => void addFilesRef.current(files),
    });
  }, [isReadOnlyRoom, Boolean(snapshot), colors.surface0, colors.foreground, bi]);

  // 快照就绪后执行首次滚底或恢复历史偏移
  const messageCount = snapshot?.messages.length ?? 0;
  const previousMessages = useRef<Map<string, boolean> | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const previous = previousMessages.current;
    if (previous && !isAtBottomRef.current && snapshot.messages.some((message) =>
      !previous.has(message.id) || (previous.get(message.id) === true && !message.pending),
    )) setHasUnread(true);
    previousMessages.current = new Map(snapshot.messages.map((message) => [message.id, Boolean(message.pending)]));
  }, [snapshot]);
  useEffect(() => {
    if (!snapshot || messageCount === 0) return;
    if (pendingRestoreOffsetRef.current !== null) {
      tryRestoreGroupScroll(pendingRestoreOffsetRef.current);
      return;
    }
    if (initialScrollPendingRef.current || isAtBottomRef.current) {
      scrollToEndNow(false);
    }
  }, [Boolean(snapshot), messageCount, scrollToEndNow, tryRestoreGroupScroll]);

  if (loading && !snapshot) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, alignItems: "center", justifyContent: "center", gap: 8 }}>
        <ActivityIndicator size="small" color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(13), color: colors.foregroundMuted }}>{t("common.loading")}</Text>
      </View>
    );
  }

  if (!snapshot) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <Text style={{ fontSize: ui(13), color: colors.foregroundMuted }}>
          {bi("Group room not found.", "未找到该协作群。")}
        </Text>
      </View>
    );
  }

  const { room, messages, threads, library, runningBotIds } = snapshot;
  const permissionBotIds = snapshot.permissionBotIds ?? [];
  const delegations = snapshot.delegations ?? [];
  const readOnly = Boolean(room.archivedAt);
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const membersById = new Map(room.members.map((member) => [member.botId, member]));
  const primaryBot = room.primaryBotId ? botsById.get(room.primaryBotId) ?? null : null;
  const activeMemberCount = room.members.filter((m) => m.status === "active").length;
  const workCounts = countActiveWorkItems(threads, delegations);
  const activeWorkCount = workCounts.activeTotal;
  const totalWorkCount = workCounts.total;
  const backgroundRunningCount = runningBotIds.length + activeWorkCount;
  const hasWorkPermission = threads.some((thread) => thread.status === "permission") || delegations.some((item) => item.status === "permission");
  const needsPermission = permissionBotIds.length > 0 || hasWorkPermission;
  const warningColor = colors.statusWarning ?? colors.statusDanger ?? colors.accent;
  const isFullAuto = room.autonomyMode === "full_auto";
  const autonomyShortLabel = isFullAuto ? t("group.autonomy.full") : t("group.autonomy.milestone");
  const canToggleAutonomy = !readOnly && Boolean(onChangeAutonomyMode) && !switchingAutonomy;
  const showAutoRelayBar = !readOnly && (room.autoRelayPaused || activeWorkCount > 0 || runningBotIds.length > 0);
  const relayRoundDisplay = room.autoRelayPaused
    ? (room.relayChain?.depth ?? 0)
    : Math.max(1, room.relayChain?.depth ?? 0);

  const handleChangeAutonomyMode = (nextMode: GroupAutonomyMode) => {
    if (readOnly || !onChangeAutonomyMode || switchingAutonomy || nextMode === room.autonomyMode) return;
    setSwitchingAutonomy(true);
    void onChangeAutonomyMode(nextMode)
      .catch((err: unknown) => toast.error(errorText(err)))
      .finally(() => {
        if (mountedRef.current) setSwitchingAutonomy(false);
      });
  };

  const handleToggleAutoRelayPaused = (paused: boolean) => {
    if (readOnly || !onToggleAutoRelayPaused || togglingRelayPause) return;
    setTogglingRelayPause(true);
    void onToggleAutoRelayPaused(paused)
      .catch((err: unknown) => toast.error(errorText(err)))
      .finally(() => {
        if (mountedRef.current) setTogglingRelayPause(false);
      });
  };

  const jumpToTurn = (id: string) => {
    const top = measureWebRowTop(scrollRef.current, id) ?? turnPositions.current.get(id);
    if (top === undefined || top === null) return;
    cancelBottomFollow();
    const { content, viewport } = scrollMetricsRef.current;
    const offset = Math.min(Math.max(0, top - 16), Math.max(0, content - viewport));
    const atBottom = groupNearBottom(offset, content, viewport);
    isAtBottomRef.current = atBottom;
    setNearBottom(atBottom);
    if (atBottom) setHasUnread(false);
    setActiveTurnId(id);
    setHighlightedTurnId(id);
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlightedTurnId(null), 1200);
    if (isWeb) scrollWebListToOffset(scrollRef.current, offset, !isReducedMotion());
    else scrollRef.current?.scrollTo({ y: offset, animated: !isReducedMotion() });
    setScrollMemory(scrollMemoryKey, atBottom ? { mode: "bottom" } : { mode: "offset", scrollTop: offset });
  };

  const openBotQuickMenu = (botId: string, anchor: LayoutRectangle) => {
    if (readOnly) return;
    const bot = botsById.get(botId);
    const member = membersById.get(botId);
    const isPrimary = room.primaryBotId === botId;
    const isSleeping = member?.status === "sleeping";
    menu.open({
      anchor,
      align: "start",
      width: 210,
      title: bot?.name ?? botId,
      entries: [
        {
          label: t("group.member.continue1v1"),
          icon: "MessageSquare",
          onSelect: () => void onContinue1v1(botId).catch((err: unknown) => toast.error(errorText(err))),
        },
        ...(!isPrimary
          ? [
              {
                label: t("group.member.setPrimary"),
                icon: "Crown",
                onSelect: () => void onSetPrimary(botId).catch((err: unknown) => toast.error(errorText(err))),
              },
            ]
          : []),
        ...(member
          ? [
              {
                label: isSleeping ? t("group.member.wake") : t("group.member.sleep"),
                icon: isSleeping ? "Sun" : "Moon",
                onSelect: () =>
                  void onToggleMemberStatus(botId, isSleeping ? "active" : "sleeping").catch((err: unknown) =>
                    toast.error(errorText(err)),
                  ),
              },
            ]
          : []),
      ],
    });
  };

  const handleDraftChange = (nextText: string) => {
    const presentInText = new Set(resolveGroupMentions(nextText, memberDescriptors));
    const syncedMentions = groupDrafts.read(draftKey).mentions.filter((id) => presentInText.has(id));
    const hasMentionQuery = parseMentionQuery(nextText) !== null;
    if (hasMentionQuery && mentionDismissed) setMentionDismissed(false);
    groupDrafts.patch(draftKey, { text: nextText, mentions: syncedMentions, menuOpen: hasMentionQuery });
  };

  const insertMention = (member: RoomMember) => {
    const bot = botsById.get(member.botId);
    const displayName = bot?.name ?? member.botId;
    const prev = groupDrafts.read(draftKey).text;
    const currentMatch = parseMentionQuery(prev);
    const nextText = currentMatch
      ? replaceMentionToken(prev, currentMatch, displayName)
      : `${prev}${prev.length > 0 && !/\s$/.test(prev) ? " " : ""}@${displayName} `;
    const presentInText = new Set(resolveGroupMentions(nextText, memberDescriptors));
    const nextMentions = [...new Set([...explicitMentions, member.botId])].filter((id) => presentInText.has(id));
    groupDrafts.patch(draftKey, { text: nextText, mentions: nextMentions, menuOpen: false });
    setMentionDismissed(false);
  };

  const handleComposerKeyPress = (event: { nativeEvent: unknown; preventDefault?: () => void }) => {
    if (Platform.OS !== "web") return;
    const key = event.nativeEvent as ComposerKeyEvent;
    if (isImeComposing(key)) return;
    const consume = (effect: () => void) => {
      event.preventDefault?.();
      effect();
    };
    if (mentionsVisible && filteredMentionMembers.length > 0) {
      const currentIdx = Math.max(
        0,
        filteredMentionMembers.findIndex((member) => member.botId === activeMentionBotId),
      );
      if (key.key === "ArrowDown") {
        return consume(() => {
          hoverGuardRef.current.lockKeyboard();
          setMentionKeyNavNonce((n) => n + 1);
          setActiveMentionBotId(filteredMentionMembers[(currentIdx + 1) % filteredMentionMembers.length]!.botId);
        });
      }
      if (key.key === "ArrowUp") {
        return consume(() => {
          hoverGuardRef.current.lockKeyboard();
          setMentionKeyNavNonce((n) => n + 1);
          setActiveMentionBotId(
            filteredMentionMembers[(currentIdx - 1 + filteredMentionMembers.length) % filteredMentionMembers.length]!.botId,
          );
        });
      }
      if ((key.key === "Enter" && !key.shiftKey) || key.key === "Tab") {
        return consume(() => insertMention(filteredMentionMembers[currentIdx]!));
      }
    }
    if (mentionsVisible && key.key === "Escape") {
      return consume(() => setMentionDismissed(true));
    }
    const action = resolveEnterKey(key, { submitOnEnter: !compact, running: false, canQueue: false });
    if (action && pendingAttachments.length === 0 && !sending) {
      consume(handleSend);
    }
  };

  const pickFiles = async (accept?: string) => {
    try {
      const files = await pickFileHandles({ accept });
      await addFiles(files);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : bi("Failed to upload file", "上传文件失败"));
    }
  };

  const openAttachMenu = async () => {
    if (readOnly || sending) return;
    const anchor = await measureAnchor(attachRef);
    if (!anchor) return;
    const entries: MenuEntry[] = isWeb
      ? [
          { label: bi("Add image", "添加图片"), icon: "Image", onSelect: () => void pickFiles("image/*") },
          { label: bi("Upload file", "上传文件"), icon: "Paperclip", onSelect: () => void pickFiles() },
        ]
      : [
          {
            label: bi("Paste text", "粘贴文本"),
            icon: "ClipboardPaste",
            onSelect: () => setPasting(true),
          },
        ];
    menu.open({ anchor, align: "start", width: 220, title: bi("Add attachment", "添加附件"), entries });
  };

  const hasSendableContent = draft.trim().length > 0 || draftAttachments.length > 0;
  const sendDisabled = !hasSendableContent || sending || pendingAttachments.length > 0 || readOnly;

  const handleSend = () => {
    const trimmed = draft.trim();
    if ((!trimmed && draftAttachments.length === 0) || sending || pendingAttachments.length > 0 || readOnly) return;
    const parsedFromText = resolveGroupMentions(trimmed, memberDescriptors);
    const presentSet = new Set(parsedFromText);
    const activeExplicit = explicitMentions.filter((id) => presentSet.has(id));
    const resolvedMentions = resolveGroupMentions(trimmed, memberDescriptors, activeExplicit);
    const currentAttachments = draftAttachments;
    const wire = currentAttachments.length > 0 ? toGroupWire(currentAttachments) : undefined;
    void groupDrafts
      .send(draftKey, () =>
        wire
          ? onSendMessage(roomId, trimmed, resolvedMentions, wire)
          : onSendMessage(roomId, trimmed, resolvedMentions),
      )
      .then(() => {
        scrollToEndNow(true);
      })
      .catch((err: unknown) => {
        toast.error(errorText(err));
      });
  };

  const handleMessageScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    if (userScrollGestureRef.current && contentOffset.y < scrollMetricsRef.current.offset) cancelBottomFollow();
    scrollMetricsRef.current = {
      offset: contentOffset.y,
      content: contentSize.height,
      viewport: layoutMeasurement.height,
    };
    if (pendingRestoreOffsetRef.current !== null) return;
    // 尺寸事件可能晚于滚动事件；与已请求目标比较，而非已观测高度。
    if (scrollingToBottomRef.current && contentSize.height > (lastRequestedBottomHeightRef.current ?? 0)) {
      scrollToEndNow(false);
    }
    const atBottom = groupNearBottom(contentOffset.y, contentSize.height, layoutMeasurement.height);
    setActiveTurnId(activeGroupTurn(turns, turnPositions.current, contentOffset.y));
    // 首次滚底期间（用户尚未主动滚轮/触摸前），忽略尚未滚到底的程序性 onScroll，防止首屏撑高中断滚底。
    if ((initialScrollPendingRef.current || scrollingToBottomRef.current) && !atBottom) return;
    if (atBottom) {
      initialScrollPendingRef.current = false;
      scrollingToBottomRef.current = false;
    }
    setNearBottom(atBottom);
    isAtBottomRef.current = atBottom;
    if (atBottom) setHasUnread(false);
    setScrollMemory(scrollMemoryKey, atBottom ? { mode: "bottom" } : { mode: "offset", scrollTop: contentOffset.y });
  };

  const handleMessageContentSizeChange = (_width: number, height: number) => {
    const prevHeight = scrollMetricsRef.current.content;
    scrollMetricsRef.current.content = height;
    if (pendingRestoreOffsetRef.current !== null) {
      tryRestoreGroupScroll(pendingRestoreOffsetRef.current);
      return;
    }
    const targetChanged = scrollingToBottomRef.current
      ? height !== lastRequestedBottomHeightRef.current
      : height !== prevHeight;
    if ((initialScrollPendingRef.current || scrollingToBottomRef.current || isAtBottomRef.current) && targetChanged) {
      scrollToEndNow(false);
    }
  };

  const composerPlaceholder = primaryBot
    ? t("group.composer.placeholder", { name: primaryBot.name })
    : t("group.composer.placeholderNoPrimary");

  const rightDrawerElement = drawer ? (
    <GroupRightDrawer
      colors={colors}
      mode={drawer}
      room={room}
      threads={threads}
      delegations={delegations}
      library={library}
      botsById={botsById}
      teamNameByBotId={teamNameByBotId}
      expandedThreadId={expandedThreadId}
      compact={compact}
      readOnly={readOnly}
      localHost={localHost}
      runningBotIds={runningBotIds}
      permissionBotIds={permissionBotIds}
      onClose={() => setDrawer(null)}
      onInviteMembers={() => setInviteOpen(true)}
      onChangeAutonomyMode={onChangeAutonomyMode}
      onSaveInstructions={onSaveInstructions}
      onSetPrimary={(botId) => void onSetPrimary(botId).catch((err: unknown) => toast.error(errorText(err)))}
      onToggleMemberStatus={(botId, nextStatus) =>
        void onToggleMemberStatus(botId, nextStatus).catch((err: unknown) => toast.error(errorText(err)))
      }
      onContinue1v1={(botId) => void onContinue1v1(botId).catch((err: unknown) => toast.error(errorText(err)))}
      onRemoveMember={(botId) => void onRemoveMember(botId).catch((err: unknown) => toast.error(errorText(err)))}
      onSetMemberModel={onSetMemberModel}
      onFocusThread={(threadId) => setExpandedThreadId((prev) => (prev === threadId ? null : threadId))}
      onSteerThread={onSteerThread}
      onStopThread={onStopThread}
      onOpenAgentSession={onOpenAgentSession}
      onOpenThreads={() => setDrawer("threads")}
    />
  ) : null;

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "row", backgroundColor: colors.surface0 }}>
      {/* 左侧主聊区 */}
      <View ref={paneRef} collapsable={false} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        {/* 极简顶栏（修订②：移除横向成员条，成员管理收口到右侧群成员抽屉） */}
        <View
          style={{
            height: compact ? 52 : 42,
            paddingHorizontal: compact ? 8 : 14,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
            backgroundColor: colors.surface0,
          }}
        >
          {onBack ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.backToBots")}
              onPress={onBack}
              style={({ pressed }) => ({
                width: 30,
                height: 30,
                borderRadius: 8,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: pressed ? tokens.interactionHighlight : "transparent",
              })}
            >
              <Icon name="ArrowLeft" size={18} color={colors.foregroundMuted} />
            </Pressable>
          ) : null}

          <View
            style={{
              width: 24,
              height: 24,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: withAlpha(colors.accent, 0.14),
            }}
          >
            <Icon name="Users" size={13} color={colors.accent} />
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("common.rename")}
            disabled={readOnly}
            onPress={onRenameRoom}
            style={({ pressed }) => ({
              flexShrink: 1,
              minWidth: 0,
              paddingHorizontal: 4,
              paddingVertical: 2,
              borderRadius: 6,
              backgroundColor: pressed ? colors.surface2 : "transparent",
            })}
          >
            <Text numberOfLines={1} style={{ fontSize: ui(14), fontWeight: "600", color: colors.foreground }}>
              {room.name}
            </Text>
          </Pressable>

          {!compact ? (
            <View
              style={{
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: 999,
                backgroundColor: colors.surface1,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foreground }}>
                {primaryBot ? t("group.primaryLabel", { name: primaryBot.name }) : t("group.noPrimary")}
              </Text>
            </View>
          ) : null}

          {!compact ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t("group.autonomy.label")}: ${autonomyShortLabel}`}
              accessibilityState={{ disabled: !canToggleAutonomy }}
              disabled={!canToggleAutonomy}
              {...tooltip(isFullAuto ? t("group.autonomy.fullHint") : t("group.autonomy.milestoneHint"))}
              onPress={() => handleChangeAutonomyMode(isFullAuto ? "milestone_auto" : "full_auto")}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: isFullAuto ? withAlpha(colors.accent, 0.5) : colors.border,
                backgroundColor: isFullAuto
                  ? withAlpha(colors.accent, 0.14)
                  : pressed && canToggleAutonomy
                    ? colors.surface2
                    : colors.surface1,
                opacity: readOnly ? 0.65 : switchingAutonomy ? 0.6 : 1,
              })}
            >
              <Icon
                name={isFullAuto ? "Zap" : "ShieldCheck"}
                size={11}
                color={isFullAuto ? colors.accent : colors.foregroundMuted}
              />
              <Text numberOfLines={1} style={{ fontSize: ui(11), fontWeight: isFullAuto ? "600" : "500", color: colors.foreground }}>
                {autonomyShortLabel}
              </Text>
            </Pressable>
          ) : null}

          <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
            {t("stream.membersCount", { count: room.members.length })}
          </Text>

          <View style={{ flex: 1 }} />

          {/* 右侧三合一互斥抽屉切换按钮 */}
          <DrawerToggleButton
            colors={colors}
            icon="GitBranch"
            label={compact ? "" : t("group.drawer.threads")}
            badge={activeWorkCount > 0 ? `${activeWorkCount}/${totalWorkCount}` : totalWorkCount > 0 ? String(totalWorkCount) : undefined}
            active={drawer === "threads"}
            highlight={activeWorkCount > 0}
            onPress={() => setDrawer((prev) => toggleRightDrawer(prev, "threads"))}
          />
          <DrawerToggleButton
            colors={colors}
            icon="Users"
            label={compact ? "" : t("group.drawer.members")}
            badge={String(activeMemberCount)}
            active={drawer === "members"}
            onPress={() => setDrawer((prev) => toggleRightDrawer(prev, "members"))}
          />
          <DrawerToggleButton
            colors={colors}
            icon="FolderOpen"
            label={compact ? "" : t("group.drawer.library")}
            badge={library.length > 0 ? String(library.length) : undefined}
            active={drawer === "library"}
            onPress={() => setDrawer((prev) => toggleRightDrawer(prev, "library"))}
          />
        </View>

        {/* 顶部自动接力状态条：活跃执行或已暂停自动接力时展示 */}
        {showAutoRelayBar ? (
          <View
            style={{
              paddingHorizontal: compact ? 10 : 14,
              paddingVertical: 6,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              borderBottomWidth: 1,
              borderBottomColor: room.autoRelayPaused
                ? withAlpha(warningColor, 0.35)
                : withAlpha(colors.accent, 0.25),
              backgroundColor: room.autoRelayPaused
                ? withAlpha(warningColor, 0.12)
                : withAlpha(colors.accent, 0.08),
            }}
          >
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
              {room.autoRelayPaused ? (
                <Icon name="PauseCircle" size={13} color={warningColor} />
              ) : (
                <View
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 4,
                    backgroundColor: tokens.statusDotRunning,
                    flexShrink: 0,
                  }}
                />
              )}
              <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(12), fontWeight: "500", color: colors.foreground }}>
                {room.autoRelayPaused
                  ? t("group.relay.paused", { round: relayRoundDisplay, cap: loopCap })
                  : activeWorkCount > 0
                    ? t("group.relay.active", { round: relayRoundDisplay, cap: loopCap, count: activeWorkCount })
                    : (room.relayChain?.depth ?? 0) > 0
                      ? t("group.relay.mainRelay", { round: relayRoundDisplay, cap: loopCap, count: runningBotIds.length })
                      : t("group.relay.mainReply", { count: runningBotIds.length })}
              </Text>
            </View>
            {onToggleAutoRelayPaused ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={room.autoRelayPaused ? t("group.relay.resume") : t("group.relay.pause")}
                accessibilityState={{ disabled: togglingRelayPause }}
                disabled={togglingRelayPause}
                onPress={() => handleToggleAutoRelayPaused(!room.autoRelayPaused)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: room.autoRelayPaused ? colors.accent : colors.border,
                  backgroundColor: room.autoRelayPaused
                    ? colors.accent
                    : pressed
                      ? colors.surface2
                      : colors.surface0,
                  opacity: togglingRelayPause ? 0.55 : pressed ? 0.85 : 1,
                  flexShrink: 0,
                })}
              >
                <Icon
                  name={room.autoRelayPaused ? "Play" : "Pause"}
                  size={11}
                  color={room.autoRelayPaused ? colors.accentForeground : colors.foreground}
                />
                <Text
                  style={{
                    fontSize: ui(11),
                    fontWeight: "600",
                    color: room.autoRelayPaused ? colors.accentForeground : colors.foreground,
                  }}
                >
                  {room.autoRelayPaused ? t("group.relay.resume") : t("group.relay.pause")}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* 主消息流（修订①：用户靠右、Bot 靠左、系统居中、Thread 折叠卡；PRD 2.4 记忆滚动位置） */}
        <View
          onLayout={(event) => setStreamWidth(event.nativeEvent.layout.width)}
          style={{ flex: 1, minHeight: 0 }}
          {...(isWeb
            ? {
                onWheel: (event: { deltaY: number }) => {
                  if (event.deltaY < 0) cancelBottomFollow();
                },
                onTouchStart: (event: GestureResponderEvent) => {
                  touchYRef.current = event.nativeEvent.touches[0]?.pageY ?? null;
                },
                onTouchMove: (event: GestureResponderEvent) => {
                  const y = event.nativeEvent.touches[0]?.pageY ?? null;
                  if (y !== null && touchYRef.current !== null && y > touchYRef.current) cancelBottomFollow();
                  touchYRef.current = y;
                },
                onPointerDown: () => { userScrollGestureRef.current = true; },
                onPointerUp: () => { userScrollGestureRef.current = false; },
                onPointerCancel: () => { userScrollGestureRef.current = false; },
                onKeyDown: (event: { key: string; shiftKey?: boolean; target?: { tagName?: string; isContentEditable?: boolean } }) => {
                  if (event.target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName ?? "")) return;
                  if (["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)) cancelBottomFollow();
                },
              }
            : {})}
        >
        <ScrollView
          ref={scrollRef as never}
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={16}
          onScroll={handleMessageScroll}
          onScrollBeginDrag={() => { userScrollGestureRef.current = true; }}
          onScrollEndDrag={() => { userScrollGestureRef.current = false; }}
          onContentSizeChange={handleMessageContentSizeChange}
          onLayout={(event) => {
            scrollMetricsRef.current.viewport = event.nativeEvent.layout.height;
          }}
          contentContainerStyle={{
            paddingLeft: showRail ? 32 : compact ? 12 : 20,
            paddingRight: compact ? 12 : 20,
            paddingVertical: 16,
            gap: 12,
            maxWidth: GROUP_CONTENT_MAX_WIDTH,
            width: "100%",
            alignSelf: "center",
          }}
        >
          {messages.length === 0 ? (
            <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: 48, gap: 8 }}>
              <Icon name="MessagesSquare" size={24} color={colors.foregroundMuted} />
              <Text style={{ fontSize: ui(14), fontWeight: "500", color: colors.foreground }}>{room.name}</Text>
              <Text style={{ fontSize: ui(12), color: colors.foregroundMuted, textAlign: "center", maxWidth: 360 }}>
                {composerPlaceholder}
              </Text>
            </View>
          ) : null}


          {messages.map((message) => {
            const alignment = resolveBubbleAlignment(message.kind);

            if (message.kind === "system") {
              return (
                <View key={message.id} style={{ alignSelf: "center", maxWidth: "85%" }}>
                  <View
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      borderRadius: 999,
                      backgroundColor: colors.surface1,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Text style={{ fontSize: ui(11), color: colors.foregroundMuted, textAlign: "center" }}>
                      {groupSystemText(message.text, botsById)}
                    </Text>
                  </View>
                </View>
              );
            }

            if (message.kind === "loop_cap_alert") {
              return (
                <View
                  key={message.id}
                  style={{
                    alignSelf: "center",
                    width: "100%",
                    maxWidth: 520,
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: withAlpha(tokens.statusDotWarning, 0.45),
                    backgroundColor: withAlpha(tokens.statusDotWarning, 0.1),
                    gap: 8,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Icon name="AlertTriangle" size={16} color={tokens.statusDotWarning} />
                    <Text style={{ flex: 1, fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>
                      {message.text || t("group.loopCap.title", { cap: loopCap })}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    disabled={continuingLoop || readOnly}
                    onPress={() => {
                      setContinuingLoop(true);
                      void onContinueLoop()
                        .catch((err: unknown) => toast.error(errorText(err)))
                        .finally(() => setContinuingLoop(false));
                    }}
                    style={({ pressed }) => ({
                      alignSelf: "flex-start",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 8,
                      backgroundColor: colors.accent,
                      opacity: continuingLoop ? 0.5 : pressed ? 0.85 : 1,
                    })}
                  >
                    <Icon name="Play" size={12} color={colors.accentForeground} />
                    <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.accentForeground }}>
                      {t("group.loopCap.continue", { cap: loopCap })}
                    </Text>
                  </Pressable>
                </View>
              );
            }

            if (message.kind === "thread_card") {
              const thread = message.threadId ? threadsById.get(message.threadId) ?? null : null;
              if (!thread) return null;
              return (
                <ThreadCollapseCard
                  key={message.id}
                  colors={colors}
                  thread={thread}
                  canStop={canStopGroupThread(thread, threads, room)}
                  targetBot={botsById.get(thread.targetBotId)}
                  readOnly={readOnly}
                  localApi={localApi}
                  expanded={expandedThreadId === thread.id}
                  onToggle={() => setExpandedThreadId((prev) => (prev === thread.id ? null : thread.id))}
                  onSteer={(text) => onSteerThread(thread.id, text)}
                  onStop={() => onStopThread(thread.id)}
                  onOpenAgentSession={onOpenAgentSession}
                />
              );
            }

            if (alignment === "right") {
              const messageAttachments = message.attachments ?? [];
              const hasText = message.text.trim().length > 0;
              return (
                <View
                  key={message.id}
                  collapsable={false}
                  {...({ dataSet: { rowKey: message.id } } as object)}
                  onLayout={(event) => {
                    const top = measureWebRowTop(scrollRef.current, message.id) ?? event.nativeEvent.layout.y;
                    turnPositions.current.set(message.id, top);
                    setActiveTurnId(activeGroupTurn(turns, turnPositions.current, scrollMetricsRef.current.offset));
                  }}
                  style={{
                    alignSelf: "flex-end",
                    maxWidth: "80%",
                    minWidth: 0,
                    alignItems: "flex-end",
                    gap: 4,
                    borderWidth: 1,
                    borderRadius: 14,
                    borderColor: highlightedTurnId === message.id ? colors.accent : "transparent",
                    ...(isWeb && !isReducedMotion() ? { transition: "border-color 1.2s ease-out" } : {}),
                  }}
                >
                  {messageAttachments.length > 0 ? (
                    <View
                      style={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        justifyContent: "flex-end",
                        gap: 6,
                        maxWidth: "100%",
                      }}
                    >
                      {messageAttachments.map((attachment) => (
                        <AttachmentPill key={attachment.id} colors={colors} attachment={attachment} />
                      ))}
                    </View>
                  ) : null}
                  {hasText ? (
                    <View
                      style={{
                        maxWidth: "100%",
                        minWidth: 0,
                        overflow: "hidden",
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        borderRadius: 14,
                        borderBottomRightRadius: 4,
                        backgroundColor: withAlpha(colors.accent, 0.16),
                        borderWidth: 1,
                        borderColor: withAlpha(colors.accent, 0.3),
                      }}
                    >
                      <Text
                        style={[
                          { fontSize: ui(14), color: colors.foreground, lineHeight: ui(20) },
                          isWeb
                            ? ({
                                overflowWrap: "anywhere",
                                wordBreak: "break-word",
                                whiteSpace: "pre-wrap",
                              } as object)
                            : null,
                        ]}
                      >
                        {message.text}
                      </Text>
                    </View>
                  ) : null}
                  <Text style={{ fontSize: ui(10), color: colors.foregroundMuted }}>
                    {formatClock(message.createdAt)}
                  </Text>
                </View>
              );
            }

            // Bot 消息（靠左对齐，含头像、名称、所属部门/团队标签与主控标识；点击弹快捷操作卡）
            return (
              <BotMessageBubble
                key={message.id}
                colors={colors}
                message={message}
                bot={message.senderBotId ? botsById.get(message.senderBotId) : undefined}
                teamName={message.senderBotId ? teamNameByBotId.get(message.senderBotId) : undefined}
                isPrimary={Boolean(message.senderBotId && message.senderBotId === room.primaryBotId)}
                onOpenBotMenu={openBotQuickMenu}
                enableGenUi={enableGenUi}
                hostId={hostId}
                roomId={roomId}
                compact={compact}
                agentId={message.senderBotId ? membersById.get(message.senderBotId)?.agentId ?? null : null}
                onOpenAgentSession={onOpenNativeAgentSession ?? onOpenAgentSession}
                readOnly={readOnly}
                onSendPrompt={readOnly ? undefined : async (text) => {
                  await onSendMessage(roomId, text, resolveGroupMentions(text, memberDescriptors));
                  scrollToEndNow(true);
                }}
              />
            );
          })}
          {!readOnly ? room.members.filter((member) => member.agentId).map((member) => <AgentPermissions hostId={hostId} key={member.agentId} colors={colors} api={localApi} agentId={member.agentId!} />) : null}
          {!readOnly ? threads.map((thread) => <AgentPermissions hostId={hostId} key={thread.agentId} colors={colors} api={localApi} agentId={thread.agentId} />) : null}
          {!readOnly ? delegations.filter((d) => d.status === "running" || d.status === "permission").map((delegation) => <AgentPermissions hostId={hostId} key={delegation.agentId} colors={colors} api={localApi} agentId={delegation.agentId} />) : null}
          {!readOnly ? [...new Set(snapshot.pendingProposalIds ?? [])].map((id) => <GroupProposalCard
            key={id}
            roomId={roomId}
            proposalId={id}
            colors={colors}
            compact={compact}
          />) : null}
          {!readOnly ? [...new Map((snapshot.pendingTransferProposals ?? []).map((card) => [card.proposalId, card])).values()].map((card) => <TransferProposalCard
            key={card.proposalId}
            colors={colors}
            compact={compact}
            card={card}
            onOpenChat={(botId, chatId) => (onOpenNativeAgentSession ?? onOpenAgentSession)?.(botId, chatId)}
            onSettled={() => { void queryClient.invalidateQueries({ queryKey: groupRoomQueryKey(roomId) }); }}
          />) : null}
          {!readOnly ? [...new Set(snapshot.pendingInteractionIds)].map((id) => <GroupInteractionCard
            key={id}
            id={id}
            hostId={hostId}
            roomId={roomId}
            colors={colors}
            compact={compact}
            agentIds={[...new Set([...room.members.flatMap((member) => member.agentId ? [member.agentId] : []), ...threads.map((thread) => thread.agentId)])]}
            onUseDraft={(text) => {
              const current = groupDrafts.read(draftKey).text;
              groupDrafts.patch(draftKey, { text: current ? `${current}\n\n${text}` : text });
            }}
          />) : null}
        </ScrollView>
        {showRail ? <TurnProgressRail colors={colors} turns={turns} activeId={activeTurnId} onJump={jumpToTurn} /> : null}
        <ScrollToBottomButton colors={colors} visible={!nearBottom && messageCount > 0} hasUnreadDot={hasUnread} onPress={() => scrollToEndNow(true)} />
        </View>

        {!readOnly ? <>
        {/* 非阻塞智能输入框：运行状态收敛到底部工具栏，不增加独立提示条 */}
        <View
          style={{
            width: "100%",
            alignItems: "center",
            paddingHorizontal: compact ? 12 : 16,
            paddingTop: 4,
            paddingBottom: 16 + bottomInset,
            flexShrink: 0,
          }}
        >
          <View style={{ maxWidth: GROUP_CONTENT_MAX_WIDTH, width: "100%", gap: 10 }}>
            <View style={{ position: "relative" }}>
              {/* @mention 成员选择浮层：实时筛选 + 上下键导航 + 键盘/鼠标 hover 互斥防打架 */}
              {mentionsVisible ? (
                <View
                  accessibilityRole="menu"
                  accessibilityLabel={t("transfer.mentionTitle")}
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: "100%",
                    marginBottom: 12,
                    maxHeight: 240,
                    zIndex: 12,
                    backgroundColor: colors.surface1,
                    borderWidth: 1,
                    borderColor: tokens.borderAccent,
                    borderRadius: 8,
                    overflow: "hidden",
                    elevation: 8,
                  }}
                >
                  {filteredMentionMembers.length === 0 ? (
                    <View style={{ paddingHorizontal: 12, paddingVertical: 10 }}>
                      <Text style={{ color: colors.foregroundMuted, fontSize: ui(13) }}>
                        {t("transfer.mentionEmpty")}
                      </Text>
                    </View>
                  ) : (
                    <ScrollView
                      ref={mentionScrollRef as never}
                      keyboardShouldPersistTaps="always"
                      style={{ flexGrow: 0, flexShrink: 1 }}
                      contentContainerStyle={{ paddingVertical: 4 }}
                      scrollEventThrottle={16}
                      onScroll={(event) => {
                        mentionScrollOffsetRef.current = event.nativeEvent.contentOffset.y;
                      }}
                      onLayout={(event) => {
                        mentionViewportHeightRef.current = event.nativeEvent.layout.height;
                      }}
                    >
                      {filteredMentionMembers.map((member) => {
                        const bot = botsById.get(member.botId);
                        const sleeping = member.status === "sleeping";
                        const isPrimaryMember = member.botId === room.primaryBotId;
                        const selected = activeMentionBotId === member.botId;
                        const webPointerProps =
                          Platform.OS === "web"
                            ? ({
                                onPointerMove: (event: {
                                  nativeEvent?: { clientX?: number; clientY?: number };
                                  clientX?: number;
                                  clientY?: number;
                                }) => {
                                  const x = event.nativeEvent?.clientX ?? event.clientX;
                                  const y = event.nativeEvent?.clientY ?? event.clientY;
                                  if (
                                    typeof x === "number" &&
                                    typeof y === "number" &&
                                    hoverGuardRef.current.onPointerMove(x, y)
                                  ) {
                                    setActiveMentionBotId(member.botId);
                                  }
                                },
                              } as object)
                            : {};
                        return (
                          <Pressable
                            key={member.botId}
                            ref={(node) => {
                              if (node) mentionItemRefs.current.set(member.botId, node);
                              else mentionItemRefs.current.delete(member.botId);
                            }}
                            onLayout={(event) => {
                              const { y, height } = event.nativeEvent.layout;
                              mentionItemLayoutsRef.current.set(member.botId, { y, height });
                            }}
                            accessibilityRole="menuitem"
                            accessibilityLabel={bot?.name ?? member.botId}
                            {...webPointerProps}
                            onHoverIn={() => {
                              if (hoverGuardRef.current.canHover()) {
                                setActiveMentionBotId(member.botId);
                              }
                            }}
                            onPress={() => insertMention(member)}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 10,
                              minHeight: 38,
                              paddingHorizontal: 12,
                              paddingVertical: 6,
                              marginHorizontal: 4,
                              borderRadius: 6,
                              backgroundColor: selected ? tokens.surfaceSidebarSelected : "transparent",
                            }}
                          >
                            {bot ? <Avatar avatar={bot.avatar} size={22} dark={tokens.dark} /> : null}
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                <Text
                                  numberOfLines={1}
                                  style={{ fontSize: ui(14), fontWeight: "500", color: colors.foreground, flexShrink: 1 }}
                                >
                                  {bot?.name ?? member.botId}
                                </Text>
                                {isPrimaryMember ? <Icon name="Crown" size={12} color={colors.accent} /> : null}
                              </View>
                              {bot?.title ? (
                                <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                                  {bot.title}
                                </Text>
                              ) : null}
                            </View>
                            <Text
                              style={{
                                fontSize: ui(11),
                                color: sleeping ? colors.foregroundMuted : colors.foreground,
                              }}
                            >
                              {sleeping ? t("group.member.sleeping") : t("group.member.active")}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  )}
                </View>
              ) : null}

              {/* 输入框卡片：沿用原版 Composer 视觉规范，支持自适应高度与全套附件能力（不含 ModelPicker / ContextMeter） */}
              <View
                style={{
                  flexShrink: 1,
                  gap: 12,
                  backgroundColor: colors.surface1,
                  borderWidth: 1,
                  borderColor: tokens.borderAccent,
                  borderRadius: 16,
                  paddingVertical: compact ? 8 : 16,
                  paddingHorizontal: compact ? 12 : 16,
                }}
              >
                {draftAttachments.length > 0 || pendingAttachments.length > 0 ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {draftAttachments.map((attachment) => (
                      <AttachmentPill
                        key={attachment.id}
                        colors={colors}
                        attachment={attachment}
                        alwaysShowRemove={!isWeb || compact}
                        disabled={sending}
                        onRemove={() =>
                          groupDrafts.patch(draftKey, {
                            attachments: groupDrafts.read(draftKey).attachments.filter((entry) => entry.id !== attachment.id),
                          })
                        }
                      />
                    ))}
                    {pendingAttachments.map((entry) => (
                      <PendingAttachmentPill key={entry.id} colors={colors} name={entry.name} />
                    ))}
                  </View>
                ) : null}

                <TextInput
                  ref={inputRef}
                  multiline
                  value={draft}
                  onChangeText={handleDraftChange}
                  placeholder={composerPlaceholder}
                  placeholderTextColor={placeholderColor(colors)}
                  scrollEnabled={inputHeight.scrollEnabled}
                  onKeyPress={handleComposerKeyPress}
                  {...(isWeb ? ({ dataSet: { pbComposerInput: "true" } } as object) : {})}
                  style={[
                    {
                      flexShrink: 1,
                      width: "100%",
                      color: colors.foreground,
                      fontSize: content(),
                      fontWeight: "normal",
                      padding: 0,
                      textAlignVertical: "top",
                    },
                    isWeb
                      ? ({
                          lineHeight: content() * 1.4,
                          outlineStyle: "none",
                          outlineWidth: 0,
                          overflowY: "auto",
                          scrollbarGutter: "stable",
                        } as object)
                      : null,
                    inputHeight.style,
                  ]}
                />

                <View
                  style={{
                    flexShrink: 0,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    marginHorizontal: -4,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <GroupAttachButton
                      colors={colors}
                      anchorRef={attachRef}
                      iconSize={isWeb ? 16 : 20}
                      disabled={sending || readOnly}
                      onPress={() => void openAttachMenu()}
                    />
                    <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted, flex: 1, minWidth: 0 }}>
                      {primaryBot ? t("group.primaryLabel", { name: primaryBot.name }) : t("group.noPrimary")}
                    </Text>
                    <View style={{ minHeight: 24, justifyContent: "center" }}>
                      {backgroundRunningCount > 0 || needsPermission ? (
                        <Pressable accessibilityRole="button" accessibilityLabel={needsPermission ? t("group.thread.statusPermission") : t("group.composer.processing", { count: backgroundRunningCount })} onPress={() => setDrawer(needsPermission && !hasWorkPermission ? "members" : "threads")} style={({ pressed }) => ({ paddingHorizontal: 7, paddingVertical: 3, borderRadius: 999, backgroundColor: pressed ? colors.surface2 : colors.surface0, borderWidth: 1, borderColor: needsPermission ? warningColor : colors.border })}>
                          <Text style={{ fontSize: ui(11), color: needsPermission ? warningColor : colors.foregroundMuted }}>
                            {needsPermission ? t("group.thread.statusPermission") : `· ${t("group.composer.processing", { count: backgroundRunningCount })}`}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={bi("Send", "发送")}
                    disabled={sendDisabled}
                    onPress={handleSend}
                    style={({ pressed }) => ({
                      width: 30,
                      height: 30,
                      borderRadius: 15,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: colors.accent,
                      opacity: sendDisabled ? 0.35 : pressed ? 0.85 : 1,
                    })}
                  >
                    {sending || pendingAttachments.length > 0 ? (
                      <ActivityIndicator size="small" color={colors.accentForeground} />
                    ) : (
                      <Icon name="ArrowUp" size={16} color={colors.accentForeground} />
                    )}
                  </Pressable>
                </View>
              </View>
            </View>
          </View>
        </View>
        </> : <Text style={{ color: colors.foregroundMuted, padding: 12 }}>已归档 · 只读浏览，可打开 Library 查看产出物</Text>}
      </View>

      {/* 右侧抽屉：宽屏并排显示，紧凑屏覆盖显示 */}
      {!compact ? rightDrawerElement : null}
      {compact && rightDrawerElement ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            width: "88%",
            maxWidth: 340,
            zIndex: 40,
            borderLeftWidth: 1,
            borderLeftColor: colors.border,
          }}
        >
          {rightDrawerElement}
        </View>
      ) : null}

      {/* 移动端粘贴文本弹窗 */}
      {pasting && !readOnly ? (
        <GroupPasteTextSheet
          colors={colors}
          onClose={() => setPasting(false)}
          onAttach={(pasted, title) => {
            const latestDraft = groupDrafts.read(draftKey);
            groupDrafts.patch(draftKey, {
              attachments: [
                ...latestDraft.attachments,
                { kind: "text", id: newAttachmentId(), name: title, size: pasted.length, text: pasted },
              ],
            });
            setPasting(false);
          }}
        />
      ) : null}

      {/* 邀请成员进群弹窗 */}
      {inviteOpen && !readOnly ? (
        <InviteMembersDialog
          colors={colors}
          bots={bots}
          groups={groups}
          existingBotIds={room.members.map((m) => m.botId)}
          onClose={() => setInviteOpen(false)}
          onSubmit={({ botIds, syncSummary }) => onInviteMembers(botIds, syncSummary)}
        />
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- Bot 消息气泡（靠左）

function BotMessageBubble({
  colors,
  message,
  bot,
  teamName,
  isPrimary,
  onOpenBotMenu,
  enableGenUi, hostId, roomId, compact, agentId, readOnly, onSendPrompt, onOpenAgentSession,
}: {
  colors: Colors;
  message: GroupMessage;
  bot: Bot | undefined;
  teamName: string | undefined;
  isPrimary: boolean;
  onOpenBotMenu(botId: string, anchor: LayoutRectangle): void;
  enableGenUi: boolean;
  hostId: string;
  roomId: string;
  compact: boolean;
  agentId: string | null;
  readOnly: boolean;
  onSendPrompt?(text: string): Promise<void>;
  onOpenAgentSession?(botId: string, agentId: string): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const triggerRef = useRef<View>(null);
  // 仅使用持久记录的消息来源 Agent；旧消息缺省或显式为 null 时绝不猜测成员当前主线。
  const sourceAgentId = message.sourceAgentId ?? null;
  const segments = useMemo(() => groupMessageSegments(message.text, Boolean(message.pending), enableGenUi), [message.text, message.pending, enableGenUi]);

  const handleOpenMenu = () => {
    if (!message.senderBotId) return;
    void measureAnchor(triggerRef).then((anchor) => anchor && onOpenBotMenu(message.senderBotId!, anchor));
  };

  return (
    <View style={{ alignSelf: "flex-start", maxWidth: "92%", minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
      <View ref={triggerRef} collapsable={false}>
        <Pressable accessibilityRole="button" onPress={handleOpenMenu}>
          {bot ? (
            <Avatar avatar={bot.avatar} size={28} />
          ) : (
            <View
              style={{
                width: 28,
                height: 28,
                borderRadius: 14,
                backgroundColor: colors.surface2,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon name="Bot" size={14} color={colors.foregroundMuted} />
            </View>
          )}
        </Pressable>
      </View>

      <View style={{ flexShrink: 1, minWidth: 0, maxWidth: "100%", gap: 4 }}>
        {/* Bot 名称 + 团队标签 + 主控微标 + 时间 */}
        <Pressable
          accessibilityRole="button"
          onPress={handleOpenMenu}
          style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}
        >
          <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foreground }}>
            {bot?.name ?? message.senderBotId ?? "Bot"}
          </Text>
          {teamName ? (
            <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>{`· ${teamName}`}</Text>
          ) : null}
          {isPrimary ? (
            <View
              style={{
                paddingHorizontal: 5,
                paddingVertical: 1,
                borderRadius: 999,
                backgroundColor: colors.surface2,
                borderWidth: 1,
                borderColor: colors.accent,
              }}
            >
              <Text style={{ fontSize: ui(10), fontWeight: "600", color: colors.foreground }}>
                {t("group.primaryBadge")}
              </Text>
            </View>
          ) : null}
          <Text style={{ fontSize: ui(10), color: colors.foregroundMuted }}>
            {formatClock(message.createdAt)}
          </Text>
        </Pressable>

        {/* 消息正文气泡 */}
        <View
          style={{
            maxWidth: "100%",
            minWidth: 0,
            overflow: "hidden",
            paddingHorizontal: 16,
            paddingVertical: 12,
            borderRadius: 14,
            borderTopLeftRadius: 4,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          {message.pending && !message.text.trim() ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <ActivityIndicator size="small" color={colors.foregroundMuted} />
              <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("common.loading")}</Text>
            </View>
          ) : (
            <View style={{ minWidth: 0, gap: 8 }}>
              {segments.map((segment, index) => segment.kind === "text" ? (
                <Markdown key={`text:${index}`} colors={colors} text={segment.text} />
              ) : (
                <View
                  key={`fence:${segment.fenceIndex}`}
                  pointerEvents={readOnly ? "none" : "auto"}
                  ref={(node) => {
                    // React Native Web 未必转发 inert，直接同步 DOM 以拦截键盘交互。
                    const element = domNode(node) as { inert?: boolean } | null;
                    if (element) element.inert = readOnly;
                  }}
                  {...(isWeb && readOnly ? { inert: true } : {})}
                >
                <GenUiBlock
                  colors={colors}
                  language={segment.language}
                  code={segment.code}
                  complete={segment.complete}
                  messageComplete={!message.pending}
                  stateKey={groupGenUiScope(hostId, roomId, message.id, segment.fenceIndex)}
                  hostKey={JSON.stringify([hostId, roomId, message.senderBotId])}
                  replyQueueKey={JSON.stringify([hostId, roomId, message.senderBotId])}
                  agentId={sourceAgentId}
                  compact={compact}
                  platform={Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web"}
                  onSend={onSendPrompt}
                  onOpenInPaseo={sourceAgentId && message.senderBotId && onOpenAgentSession ? () => onOpenAgentSession(message.senderBotId!, sourceAgentId) : undefined}
                  canRenderAppIframe={canRenderWebIframe()}
                  mountAppIframe={mountSandboxedAppIframe}
                />
                </View>
              ))}
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- Thread 折叠卡片与按需 Timeline 检查器

function ThreadCollapseCard({
  colors,
  thread,
  canStop,
  targetBot,
  readOnly,
  localApi,
  expanded,
  onToggle,
  onSteer,
  onStop,
  onOpenAgentSession,
}: {
  colors: Colors;
  thread: GroupThread;
  canStop: boolean;
  targetBot: Bot | undefined;
  readOnly: boolean;
  localApi: PaseoApi | null;
  expanded: boolean;
  onToggle(): void;
  onSteer(text: string): Promise<void>;
  onStop(): Promise<void>;
  onOpenAgentSession?(botId: string, agentId: string): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const toast = useToast();
  const [steerText, setSteerText] = useState("");
  const [busy, setBusy] = useState(false);

  const statusColor =
    thread.status === "running"
      ? tokens.statusDotRunning
      : thread.status === "permission"
        ? tokens.statusDotWarning
        : thread.status === "error"
          ? colors.statusDanger
          : tokens.statusDotSuccess;

  const statusText =
    thread.status === "running"
      ? t("group.thread.groupRunning")
      : thread.status === "permission"
        ? t("group.thread.groupAttention")
        : t("group.thread.groupDone");

  return (
    <View
      style={{
        alignSelf: "flex-start",
        width: "100%",
        maxWidth: 640,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: expanded ? colors.accent : colors.border,
        backgroundColor: colors.surface1,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        onPress={onToggle}
        style={({ pressed }) => ({
          padding: 12,
          gap: 6,
          backgroundColor: pressed ? colors.surface2 : "transparent",
        })}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {targetBot ? <Avatar avatar={targetBot.avatar} size={22} /> : <Icon name="GitBranch" size={16} color={colors.accent} />}
          <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>
            {thread.title}
          </Text>
          <View
            style={{
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: 999,
              backgroundColor: colors.surface2,
              borderWidth: 1,
              borderColor: statusColor,
            }}
          >
            <Text style={{ fontSize: ui(10), fontWeight: "600", color: colors.foreground }}>{statusText}</Text>
          </View>
          <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
            {targetBot?.name ?? thread.targetBotId}
          </Text>
          <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: colors.surface2 }}>
            <Text style={{ fontSize: ui(10), color: colors.foregroundMuted }}>{t("group.thread.briefLabel")}</Text>
          </View>
          <Text style={{ fontSize: ui(11), color: colors.foreground }}>
            {expanded ? t("group.thread.collapse") : t("group.thread.expand")}
          </Text>
          {onOpenAgentSession ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("group.thread.openFullSession")}
              onPress={(event) => {
                event?.stopPropagation?.();
                onOpenAgentSession(thread.targetBotId, thread.agentId);
              }}
              style={({ pressed }) => ({
                marginLeft: "auto",
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: withAlpha(colors.accent, 0.45),
                backgroundColor: pressed ? withAlpha(colors.accent, 0.18) : colors.surface2,
              })}
            >
              <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foreground }}>
                {t("group.thread.openFullSession")}
              </Text>
              <Icon name="ExternalLink" size={11} color={colors.accent} />
            </Pressable>
          ) : null}
        </View>

        {!expanded && thread.summaryReply ? (
          <Text numberOfLines={2} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
            {thread.summaryReply}
          </Text>
        ) : null}
      </Pressable>

      {/* 仅在展开时按需挂载 ThreadDetailInspector 拉取独立 Agent 的 timeline 步骤日志 */}
      {expanded ? (
        <View style={{ borderTopWidth: 1, borderTopColor: colors.border, padding: 12, gap: 10, backgroundColor: colors.surface0 }}>
          {thread.brief ? (
            <View style={{ gap: 4 }}>
              <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foregroundMuted }}>
                {t("group.thread.briefLabel")}
              </Text>
              <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{thread.brief}</Text>
            </View>
          ) : null}

          <ThreadDetailInspector colors={colors} api={localApi} agentId={thread.agentId} />

          {thread.summaryReply ? (
            <View
              style={{
                padding: 8,
                borderRadius: 8,
                backgroundColor: colors.surface1,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Markdown colors={colors} text={thread.summaryReply} />
            </View>
          ) : null}

          {/* 线程内异步插话纠偏与中止 */}
          {!readOnly ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <TextInput
              value={steerText}
              onChangeText={setSteerText}
              placeholder={t("group.thread.steerPlaceholder")}
              placeholderTextColor={colors.foregroundMuted}
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: ui(12),
                color: colors.foreground,
                backgroundColor: colors.surface1,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
              }}
            />
            <Pressable
              accessibilityRole="button"
              disabled={!steerText.trim() || busy}
              onPress={() => {
                const text = steerText.trim();
                if (!text) return;
                setBusy(true);
                void onSteer(text)
                  .then(() => setSteerText(""))
                  .catch((err: unknown) => toast.error(errorText(err)))
                  .finally(() => setBusy(false));
              }}
              style={({ pressed }) => ({
                height: 30,
                paddingHorizontal: 10,
                borderRadius: 8,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.accent,
                opacity: !steerText.trim() || busy ? 0.4 : pressed ? 0.85 : 1,
              })}
            >
              <Icon name="Send" size={12} color={colors.accentForeground} />
            </Pressable>
            {canStop ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => {
                  setBusy(true);
                  void onStop()
                    .catch((err: unknown) => toast.error(errorText(err)))
                    .finally(() => setBusy(false));
                }}
                style={({ pressed }) => ({
                  height: 30,
                  paddingHorizontal: 10,
                  borderRadius: 8,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  borderWidth: 1,
                  borderColor: withAlpha(colors.statusDanger, 0.4),
                  backgroundColor: pressed ? colors.surface2 : colors.surface1,
                })}
              >
                <Icon name="Square" size={10} color={colors.statusDanger} />
                <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foreground }}>
                  {t("group.thread.stop")}
                </Text>
              </Pressable>
            ) : null}
          </View> : null}
        </View>
      ) : null}
    </View>
  );
}

/** 按需挂载：仅在展开某 Thread 卡片时订阅并拉取对应 Paseo Agent 的 timeline 日志。 */
function ThreadDetailInspector({
  colors,
  api,
  agentId,
}: {
  colors: Colors;
  api: PaseoApi | null;
  agentId: string;
}) {
  const { t, bi } = useI18n();
  const tokens = nativeTokens(colors);
  const chat = useChat(api, agentId, false);

  if (chat.loading && chat.entries.length === 0) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 4 }}>
        <ActivityIndicator size="small" color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>{t("common.loading")}</Text>
      </View>
    );
  }

  if (chat.error) {
    return <Text style={{ fontSize: ui(11), color: colors.statusDanger }}>{chat.error}</Text>;
  }

  const recentEntries = chat.entries;
  if (recentEntries.length === 0) {
    return (
      <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
        {bi("Waiting for specialist timeline steps…", "等待专员步骤日志…")}
      </Text>
    );
  }

  return (
    <View style={{ gap: 4 }}>
      {chat.hasOlder ? <Pressable accessibilityRole="button" disabled={chat.loadingOlder} onPress={chat.loadOlder} style={{ padding: 8 }}>
        <Text style={{ color: colors.foreground }}>{chat.loadingOlder ? t("common.loading") : bi("Load older steps", "加载更早步骤")}</Text>
      </Pressable> : null}
      {recentEntries.map((entry, idx) => {
        const summary = threadTimelineSummary(entry);
        return (
          <View
            key={`${agentId}-${idx}`}
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 6,
              backgroundColor: colors.surface1,
            }}
          >
            <View
              style={{
                width: 5,
                height: 5,
                borderRadius: 3,
                marginTop: 6,
                backgroundColor: colors.foregroundMuted,
              }}
            />
            <Text selectable style={{ flex: 1, fontSize: ui(12), color: colors.foreground }}>
              {summary}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** 群主线和 Thread 复用相同审批卡，响应提交到所属 Agent，避免丢失工具隔离。 */
function AgentPermissions({ colors, api, agentId, hostId }: { colors: Colors; api: PaseoApi | null; agentId: string; hostId: string }) {
  const query = useQuery({
    queryKey: ["paseo-bots", "group-permissions", hostId, agentId],
    enabled: Boolean(api),
    refetchInterval: 2_000,
    queryFn: async () => (await api!.agents.ref(agentId).refresh())?.agent ?? null,
  });
  return <>{query.data?.pendingPermissions.map((permission) => <PermissionCard key={permission.id} colors={colors} api={api} agentId={agentId} permission={permission} compact />)}</>;
}

// ---------------------------------------------------------------- 顶栏抽屉切换按钮

function DrawerToggleButton({
  colors,
  icon,
  label,
  badge,
  active,
  highlight = false,
  onPress,
}: {
  colors: Colors;
  icon: string;
  label: string;
  badge?: string;
  active: boolean;
  highlight?: boolean;
  onPress(): void;
}) {
  const tokens = nativeTokens(colors);
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: active }}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: 28,
        paddingHorizontal: label ? 8 : 7,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: active ? colors.accent : hovered ? tokens.borderAccent : colors.border,
        backgroundColor: active
          ? colors.surface2
          : pressed || hovered
            ? tokens.interactionHighlight
            : "transparent",
      })}
    >
      <Icon name={icon} size={13} color={active ? colors.accent : highlight ? tokens.statusDotRunning : colors.foregroundMuted} />
      {label ? (
        <Text style={{ fontSize: ui(12), fontWeight: active ? "600" : "400", color: colors.foreground }}>
          {label}
        </Text>
      ) : null}
      {badge ? (
        <Text style={{ fontSize: ui(11), fontWeight: "600", color: active ? colors.foreground : colors.foregroundMuted }}>
          {badge}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** 群聊输入框左侧「添加附件」按钮（对齐私聊 Composer 的 AttachButton）。 */
function GroupAttachButton({
  colors,
  anchorRef,
  iconSize,
  disabled,
  onPress,
}: {
  colors: Colors;
  anchorRef: RefObject<View | null>;
  iconSize: number;
  disabled: boolean;
  onPress(): void;
}) {
  const { bi } = useI18n();
  const { hovered, hoverProps } = useHover();
  const label = bi("Add attachment", "添加附件");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...tooltip(label)}
      disabled={disabled}
      onPress={onPress}
      {...hoverProps}
      style={{
        width: 28,
        height: 28,
        borderRadius: 14,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered ? colors.surface2 : "transparent",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <View ref={anchorRef} collapsable={false} style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
        <Icon name="Plus" size={iconSize} color={hovered ? colors.foreground : colors.foregroundMuted} />
      </View>
    </Pressable>
  );
}

/** 移动端「粘贴文本」附件弹窗（对齐私聊 Composer 的 PasteTextSheet）。 */
function GroupPasteTextSheet({
  colors,
  onClose,
  onAttach,
}: {
  colors: Colors;
  onClose(): void;
  onAttach(text: string, title: string): void;
}) {
  const { t, bi } = useI18n();
  const [text, setText] = useState("");
  const tokens = nativeTokens(colors);
  return (
    <Modal title={t("composer.pasteTextTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <SettingsCard>
          <SettingsRow label={t("composer.pasteTextLabel")} hint={t("composer.pasteTextHint")}>
            <TextInput
              accessibilityLabel={t("composer.textToAttach")}
              value={text}
              onChangeText={setText}
              multiline
              placeholder={t("composer.pasteHere")}
              placeholderTextColor={placeholderColor(colors)}
              style={{
                width: "100%",
                minHeight: 140,
                color: colors.foreground,
                backgroundColor: colors.surface1,
                borderColor: tokens.borderAccent,
                borderWidth: 1,
                borderRadius: 8,
                padding: 10,
                fontSize: ui(14),
                textAlignVertical: "top",
              }}
            />
          </SettingsRow>
          <SettingsAction
            label={bi("Attach it to the message", "附加到当前消息")}
            actionLabel={t("composer.attachAction")}
            disabled={!text.trim()}
            onPress={() =>
              onAttach(
                text,
                bi("Pasted text ({words} words)", "粘贴的文本（{words} 词）", {
                  words: text.trim().split(/\s+/).length,
                }),
              )
            }
          />
        </SettingsCard>
      </Modal.Content>
    </Modal>
  );
}
