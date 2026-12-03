import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsAction, SettingsCard, SettingsRow, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Text,
  View,
  useWindowDimensions,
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
import { threadTimelineSummary } from "./timeline";
import { groupDraftKey, groupDrafts, useGroupDraft } from "./drafts";
import { PermissionCard } from "../chat/Permission";
import { Avatar } from "../Avatar";
import type { BotHost } from "../data";
import { Markdown } from "../Markdown";
import { useI18n } from "../i18n";
import { scrollMenuItemIntoView, type MenuItemLayout, type ScrollableMenuRef } from "../lib/menu-scroll";
import { getScrollMemory, groupScrollMemoryKey, setScrollMemory } from "../lib/scroll-memory";
import { CONTENT_MAX_WIDTH, errorText, nativeTokens, placeholderColor, useHover, withAlpha } from "../native";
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
import { countActiveWorkItems, GroupRightDrawer, toggleRightDrawer, type GroupDrawerTab } from "./GroupRightDrawer";

type Colors = PluginTheme["colors"];
const isWeb = Platform.OS === "web";
const GROUP_BOTTOM_THRESHOLD = 40;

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
  onOpenAgentSession?(botId: string, agentId: string): void;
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
  onOpenAgentSession,
}: GroupChatPaneProps) {
  const { t, bi } = useI18n();
  const tokens = nativeTokens(colors);
  const toast = useToast();
  const menu = useMenu();
  const upload = useRpc(uploadRpc);
  const { height: windowHeight } = useWindowDimensions();
  // 遵循用户发送行为偏好（群聊为非阻塞异步路由，桌面端 Enter 发送、Shift+Enter 换行）。
  useSendBehavior();

  const [drawer, setDrawer] = useState<GroupDrawerTab | null>(null);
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
  const scrollMemoryKey = groupScrollMemoryKey(roomId);
  const initialMemoryRef = useRef<ReturnType<typeof getScrollMemory> | undefined>(undefined);
  if (initialMemoryRef.current === undefined) {
    initialMemoryRef.current = getScrollMemory(scrollMemoryKey);
  }
  const initialOffset = initialMemoryRef.current?.mode === "offset" ? initialMemoryRef.current.scrollTop : null;
  const scrollRef = useRef<(NativeScrollView & { getScrollableNode?: () => unknown }) | null>(null);
  const isAtBottomRef = useRef(initialOffset === null);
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
    scrollMetricsRef.current = {
      offset: contentOffset.y,
      content: contentSize.height,
      viewport: layoutMeasurement.height,
    };
    if (pendingRestoreOffsetRef.current !== null) return;
    const distance = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    const atBottom = distance <= GROUP_BOTTOM_THRESHOLD;
    // 首次滚底期间（用户尚未主动滚轮/触摸前），忽略尚未滚到底的程序性 onScroll，防止首屏撑高中断滚底。
    if (initialScrollPendingRef.current && !atBottom) return;
    if (atBottom) initialScrollPendingRef.current = false;
    isAtBottomRef.current = atBottom;
    setScrollMemory(scrollMemoryKey, atBottom ? { mode: "bottom" } : { mode: "offset", scrollTop: contentOffset.y });
  };

  const handleMessageContentSizeChange = (_width: number, height: number) => {
    const prevHeight = scrollMetricsRef.current.content;
    scrollMetricsRef.current.content = height;
    if (pendingRestoreOffsetRef.current !== null) {
      tryRestoreGroupScroll(pendingRestoreOffsetRef.current);
      return;
    }
    if ((initialScrollPendingRef.current || isAtBottomRef.current) && height !== prevHeight) {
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

        {/* 主消息流（修订①：用户靠右、Bot 靠左、系统居中、Thread 折叠卡；PRD 2.4 记忆滚动位置） */}
        <View
          style={{ flex: 1, minHeight: 0 }}
          {...(isWeb
            ? {
                onWheel: () => {
                  pendingRestoreOffsetRef.current = null;
                  initialScrollPendingRef.current = false;
                },
                onTouchStart: () => {
                  pendingRestoreOffsetRef.current = null;
                  initialScrollPendingRef.current = false;
                },
                onPointerDown: () => {
                  pendingRestoreOffsetRef.current = null;
                  initialScrollPendingRef.current = false;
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
          onContentSizeChange={handleMessageContentSizeChange}
          onLayout={(event) => {
            scrollMetricsRef.current.viewport = event.nativeEvent.layout.height;
          }}
          contentContainerStyle={{
            paddingHorizontal: compact ? 12 : 20,
            paddingVertical: 16,
            gap: 12,
            maxWidth: CONTENT_MAX_WIDTH,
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
                      {message.text}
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
                  style={{
                    alignSelf: "flex-end",
                    maxWidth: "80%",
                    minWidth: 0,
                    alignItems: "flex-end",
                    gap: 4,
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
                        paddingHorizontal: 12,
                        paddingVertical: 9,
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
              />
            );
          })}
          {!readOnly ? room.members.filter((member) => member.agentId).map((member) => <AgentPermissions hostId={hostId} key={member.agentId} colors={colors} api={localApi} agentId={member.agentId!} />) : null}
          {!readOnly ? threads.map((thread) => <AgentPermissions hostId={hostId} key={thread.agentId} colors={colors} api={localApi} agentId={thread.agentId} />) : null}
          {!readOnly ? delegations.filter((d) => d.status === "running" || d.status === "permission").map((delegation) => <AgentPermissions hostId={hostId} key={delegation.agentId} colors={colors} api={localApi} agentId={delegation.agentId} />) : null}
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
        </View>

        {!readOnly ? <>
        {/* 非阻塞运行提示条 + 与原版 Composer 统一外观的智能输入框（绝不锁死输入框） */}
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
          <View style={{ maxWidth: CONTENT_MAX_WIDTH, width: "100%", gap: 10 }}>
            {backgroundRunningCount > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("group.composer.asyncHint", { count: backgroundRunningCount })}
                onPress={() => setDrawer("threads")}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 8,
                  backgroundColor: pressed
                    ? withAlpha(tokens.statusDotRunning, 0.18)
                    : withAlpha(tokens.statusDotRunning, 0.1),
                  borderWidth: 1,
                  borderColor: withAlpha(tokens.statusDotRunning, 0.25),
                })}
              >
                <ActivityIndicator size="small" color={tokens.statusDotRunning} />
                <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(11), color: colors.foregroundMuted }}>
                  {t("group.composer.asyncHint", { count: backgroundRunningCount })}
                </Text>
                <Icon name="ChevronRight" size={12} color={colors.foregroundMuted} />
              </Pressable>
            ) : null}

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
}: {
  colors: Colors;
  message: GroupMessage;
  bot: Bot | undefined;
  teamName: string | undefined;
  isPrimary: boolean;
  onOpenBotMenu(botId: string, anchor: LayoutRectangle): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const triggerRef = useRef<View>(null);

  const handleOpenMenu = () => {
    if (!message.senderBotId) return;
    void measureAnchor(triggerRef).then((anchor) => anchor && onOpenBotMenu(message.senderBotId!, anchor));
  };

  return (
    <View style={{ alignSelf: "flex-start", maxWidth: "85%", minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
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
            paddingHorizontal: 12,
            paddingVertical: 9,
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
            <Markdown colors={colors} text={message.text} />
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
            {thread.status === "running" || thread.status === "permission" ? (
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
