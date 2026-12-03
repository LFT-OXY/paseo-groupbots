import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View, type LayoutRectangle } from "react-native";
import type { Bot, BotGroup } from "../../shared/bot";
import {
  resolveGroupMentions,
  type GroupMessage,
  type GroupMessageKind,
  type GroupRoomSnapshot,
  type GroupThread,
  type RoomMember,
  type RoomMemberStatus,
} from "../../shared/group-room";
import { GroupInteractionCard } from "./GroupInteractionCard";
import { threadTimelineSummary } from "./timeline";
import { groupDraftKey, groupDrafts, useGroupDraft } from "./drafts";
import { PermissionCard } from "../chat/Permission";
import { Avatar } from "../Avatar";
import { Markdown } from "../Markdown";
import { useI18n } from "../i18n";
import { CONTENT_MAX_WIDTH, errorText, nativeTokens, placeholderColor, useHover, withAlpha } from "../native";
import type { PaseoApi } from "../paseo";
import { content, ui } from "../typography";
import {
  createPointerHoverGuard,
  filterGroupMentionMembers,
  parseMentionQuery,
  replaceMentionToken,
} from "../chat/composer/mention";
import { isImeComposing, type ComposerKeyEvent } from "../chat/composer/logic";
import { measureAnchor, useMenu } from "../ui/Menu";
import { useChat } from "../useChat";
import { InviteMembersDialog } from "./GroupDialogs";
import { GroupRightDrawer, toggleRightDrawer, type GroupDrawerTab } from "./GroupRightDrawer";

type Colors = PluginTheme["colors"];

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
  compact: boolean;
  bottomInset: number;
  onBack?(): void;
  onRenameRoom(): void;
  onSendMessage(roomId: string, text: string, mentions: string[]): Promise<void>;
  onSetPrimary(botId: string): Promise<void>;
  onToggleMemberStatus(botId: string, nextStatus: RoomMemberStatus): Promise<void>;
  onInviteMembers(botIds: string[], syncSummary: boolean): Promise<void>;
  onRemoveMember(botId: string): Promise<void>;
  onContinue1v1(botId: string): Promise<void>;
  onSteerThread(threadId: string, text: string): Promise<void>;
  onStopThread(threadId: string): Promise<void>;
  onContinueLoop(): Promise<void>;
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
  compact,
  bottomInset,
  onBack,
  onRenameRoom,
  onSendMessage,
  onSetPrimary,
  onToggleMemberStatus,
  onInviteMembers,
  onRemoveMember,
  onContinue1v1,
  onSteerThread,
  onStopThread,
  onContinueLoop,
}: GroupChatPaneProps) {
  const { t, bi } = useI18n();
  const tokens = nativeTokens(colors);
  const toast = useToast();
  const menu = useMenu();

  const [drawer, setDrawer] = useState<GroupDrawerTab | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [expandedThreadId, setExpandedThreadId] = useState<string | null>(null);
  const draftKey = groupDraftKey(hostId, roomId);
  const { text: draft, mentions: explicitMentions, sending } = useGroupDraft(draftKey);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [activeMentionBotId, setActiveMentionBotId] = useState<string | null>(null);
  const hoverGuardRef = useRef(createPointerHoverGuard());
  const [continuingLoop, setContinuingLoop] = useState(false);
  const scrollRef = useRef<{ scrollToEnd?: (opts?: { animated?: boolean }) => void } | null>(null);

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
  const readOnly = Boolean(room.archivedAt);
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const membersById = new Map(room.members.map((member) => [member.botId, member]));
  const primaryBot = room.primaryBotId ? botsById.get(room.primaryBotId) ?? null : null;
  const activeMemberCount = room.members.filter((m) => m.status === "active").length;
  const activeThreadCount = threads.filter((tr) => tr.status === "running" || tr.status === "permission").length;
  const backgroundRunningCount = runningBotIds.length + activeThreadCount;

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
          setActiveMentionBotId(filteredMentionMembers[(currentIdx + 1) % filteredMentionMembers.length]!.botId);
        });
      }
      if (key.key === "ArrowUp") {
        return consume(() => {
          hoverGuardRef.current.lockKeyboard();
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
    if (key.key === "Enter" && !key.shiftKey) {
      consume(handleSend);
    }
  };

  const handleSend = () => {
    const trimmed = draft.trim();
    if (!trimmed || sending || readOnly) return;
    const parsedFromText = resolveGroupMentions(trimmed, memberDescriptors);
    const presentSet = new Set(parsedFromText);
    const activeExplicit = explicitMentions.filter((id) => presentSet.has(id));
    const resolvedMentions = resolveGroupMentions(trimmed, memberDescriptors, activeExplicit);
    void groupDrafts.send(draftKey, () => onSendMessage(roomId, trimmed, resolvedMentions))
      .then(() => {
        scrollRef.current?.scrollToEnd?.({ animated: true });
      })
      .catch((err: unknown) => {
        toast.error(errorText(err));
      });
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
      library={library}
      botsById={botsById}
      teamNameByBotId={teamNameByBotId}
      expandedThreadId={expandedThreadId}
      compact={compact}
      readOnly={readOnly}
      onClose={() => setDrawer(null)}
      onInviteMembers={() => setInviteOpen(true)}
      onSetPrimary={(botId) => void onSetPrimary(botId).catch((err: unknown) => toast.error(errorText(err)))}
      onToggleMemberStatus={(botId, nextStatus) =>
        void onToggleMemberStatus(botId, nextStatus).catch((err: unknown) => toast.error(errorText(err)))
      }
      onContinue1v1={(botId) => void onContinue1v1(botId).catch((err: unknown) => toast.error(errorText(err)))}
      onRemoveMember={(botId) => void onRemoveMember(botId).catch((err: unknown) => toast.error(errorText(err)))}
      onFocusThread={(threadId) => setExpandedThreadId((prev) => (prev === threadId ? null : threadId))}
      onSteerThread={onSteerThread}
      onStopThread={onStopThread}
    />
  ) : null;

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "row", backgroundColor: colors.surface0 }}>
      {/* 左侧主聊区 */}
      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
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
            badge={activeThreadCount > 0 ? `${activeThreadCount}/${threads.length}` : threads.length > 0 ? String(threads.length) : undefined}
            active={drawer === "threads"}
            highlight={activeThreadCount > 0}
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

        {/* 主消息流（修订①：用户靠右、Bot 靠左、系统居中、Thread 折叠卡） */}
        <ScrollView
          ref={scrollRef as never}
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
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
                />
              );
            }

            if (alignment === "right") {
              return (
                <View
                  key={message.id}
                  style={{
                    alignSelf: "flex-end",
                    maxWidth: "80%",
                    alignItems: "flex-end",
                    gap: 4,
                  }}
                >
                  <View
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 9,
                      borderRadius: 14,
                      borderBottomRightRadius: 4,
                      backgroundColor: withAlpha(colors.accent, 0.16),
                      borderWidth: 1,
                      borderColor: withAlpha(colors.accent, 0.3),
                    }}
                  >
                    <Text style={{ fontSize: ui(14), color: colors.foreground, lineHeight: ui(20) }}>
                      {message.text}
                    </Text>
                  </View>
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
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 8,
                  backgroundColor: withAlpha(tokens.statusDotRunning, 0.1),
                  borderWidth: 1,
                  borderColor: withAlpha(tokens.statusDotRunning, 0.25),
                }}
              >
                <ActivityIndicator size="small" color={tokens.statusDotRunning} />
                <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                  {t("group.composer.asyncHint", { count: backgroundRunningCount })}
                </Text>
              </View>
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
                      keyboardShouldPersistTaps="always"
                      style={{ flexGrow: 0, flexShrink: 1 }}
                      contentContainerStyle={{ paddingVertical: 4 }}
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

              {/* 输入框卡片：沿用原版 Composer 视觉规范，关闭浏览器默认焦点粗框 */}
              <View
                style={{
                  gap: 12,
                  backgroundColor: colors.surface1,
                  borderWidth: 1,
                  borderColor: tokens.borderAccent,
                  borderRadius: 16,
                  paddingVertical: compact ? 8 : 16,
                  paddingHorizontal: compact ? 12 : 16,
                }}
              >
                <TextInput
                  multiline
                  value={draft}
                  onChangeText={handleDraftChange}
                  placeholder={composerPlaceholder}
                  placeholderTextColor={placeholderColor(colors)}
                  onKeyPress={handleComposerKeyPress}
                  style={[
                    {
                      flexShrink: 1,
                      width: "100%",
                      minHeight: compact ? 24 : 28,
                      maxHeight: 160,
                      color: colors.foreground,
                      fontSize: content(),
                      fontWeight: "normal",
                      padding: 0,
                      textAlignVertical: "top",
                    },
                    Platform.OS === "web"
                      ? ({
                          lineHeight: content() * 1.4,
                          outlineStyle: "none",
                          outlineWidth: 0,
                          overflowY: "auto",
                          scrollbarGutter: "stable",
                        } as object)
                      : null,
                  ]}
                />

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginHorizontal: -4,
                  }}
                >
                  <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted, flex: 1 }}>
                    {primaryBot ? t("group.primaryLabel", { name: primaryBot.name }) : t("group.noPrimary")}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={bi("Send", "发送")}
                    disabled={!draft.trim() || sending}
                    onPress={handleSend}
                    style={({ pressed }) => ({
                      width: 30,
                      height: 30,
                      borderRadius: 15,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: colors.accent,
                      opacity: !draft.trim() || sending ? 0.35 : pressed ? 0.85 : 1,
                    })}
                  >
                    {sending ? (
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
    <View style={{ alignSelf: "flex-start", maxWidth: "85%", flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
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

      <View style={{ flexShrink: 1, minWidth: 0, gap: 4 }}>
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
