import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { copyText, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Linking, Pressable, Text, TextInput, View } from "react-native";
import { groupLibraryPreviewRpc } from "../../shared/group-room";
import type { Bot, BotGroup } from "../../shared/bot";
import type {
  GroupLibraryItem,
  GroupLibraryKind,
  GroupRoom,
  GroupThread,
  RoomMember,
  RoomMemberStatus,
} from "../../shared/group-room";
import { Avatar } from "../Avatar";
import { useI18n } from "../i18n";
import { errorText, nativeTokens, useHover, withAlpha } from "../native";
import { Button } from "../panel/controls";
import { ui } from "../typography";

type Colors = PluginTheme["colors"];

export type GroupDrawerTab = "members" | "threads" | "library";
export type LibraryFilter = "all" | "doc" | "prototype" | "code";

/** 右侧三合一抽屉互斥切换纯函数：点击已打开的 Tab 收起，点击其他 Tab 切换。 */
export function toggleRightDrawer(
  current: GroupDrawerTab | null,
  target: GroupDrawerTab,
): GroupDrawerTab | null {
  return current === target ? null : target;
}

export interface GroupRightDrawerProps {
  colors: Colors;
  mode: GroupDrawerTab;
  readOnly?: boolean;
  room: GroupRoom;
  threads: readonly GroupThread[];
  library: readonly GroupLibraryItem[];
  botsById: ReadonlyMap<string, Bot>;
  teamNameByBotId: ReadonlyMap<string, string>;
  expandedThreadId: string | null;
  compact: boolean;
  onClose(): void;
  onInviteMembers(): void;
  onSetPrimary(botId: string): void;
  onToggleMemberStatus(botId: string, nextStatus: RoomMemberStatus): void;
  onContinue1v1(botId: string): void;
  onRemoveMember(botId: string): void;
  onFocusThread(threadId: string): void;
  onSteerThread(threadId: string, text: string): Promise<void>;
  onStopThread(threadId: string): Promise<void>;
}

export function GroupRightDrawer({
  colors,
  mode,
  readOnly = false,
  room,
  threads,
  library,
  botsById,
  teamNameByBotId,
  expandedThreadId,
  compact,
  onClose,
  onInviteMembers,
  onSetPrimary,
  onToggleMemberStatus,
  onContinue1v1,
  onRemoveMember,
  onFocusThread,
  onSteerThread,
  onStopThread,
}: GroupRightDrawerProps) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);

  const headerTitle =
    mode === "members"
      ? t("group.drawer.members")
      : mode === "threads"
        ? t("group.drawer.threads")
        : t("group.drawer.library");

  const headerIcon = mode === "members" ? "Users" : mode === "threads" ? "GitBranch" : "FolderOpen";

  return (
    <View
      style={{
        width: compact ? "100%" : 320,
        flexShrink: 0,
        minHeight: 0,
        backgroundColor: tokens.surfaceSidebar,
        borderLeftWidth: compact ? 0 : 1,
        borderLeftColor: colors.border,
      }}
    >
      {/* 抽屉顶部栏 */}
      <View
        style={{
          height: 40,
          paddingHorizontal: 12,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          backgroundColor: colors.surface0,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name={headerIcon} size={14} color={colors.accent} />
          <Text style={{ fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>{headerTitle}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("common.close")}
          onPress={onClose}
          style={({ pressed }) => ({
            width: 26,
            height: 26,
            borderRadius: 6,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? tokens.interactionHighlight : "transparent",
          })}
        >
          <Icon name="X" size={14} color={colors.foregroundMuted} />
        </Pressable>
      </View>

      {readOnly && mode !== "library" ? (
        <View style={{ padding: 12 }}><Text style={{ color: colors.foregroundMuted }}>已归档 · 只读浏览，请打开 Library 查看产出物。</Text></View>
      ) : mode === "members" ? (
        <MembersDrawerBody
          colors={colors}
          room={room}
          botsById={botsById}
          teamNameByBotId={teamNameByBotId}
          onInviteMembers={onInviteMembers}
          onSetPrimary={onSetPrimary}
          onToggleMemberStatus={onToggleMemberStatus}
          onContinue1v1={onContinue1v1}
          onRemoveMember={onRemoveMember}
        />
      ) : mode === "threads" ? (
        <ThreadsDrawerBody
          colors={colors}
          threads={threads}
          botsById={botsById}
          expandedThreadId={expandedThreadId}
          onFocusThread={onFocusThread}
          onSteerThread={onSteerThread}
          onStopThread={onStopThread}
        />
      ) : (
        <LibraryDrawerBody roomId={room.id} colors={colors} library={library} botsById={botsById} />
      )}
    </View>
  );
}

// ---------------------------------------------------------------- 群成员面板

function MembersDrawerBody({
  colors,
  room,
  botsById,
  teamNameByBotId,
  onInviteMembers,
  onSetPrimary,
  onToggleMemberStatus,
  onContinue1v1,
  onRemoveMember,
}: {
  colors: Colors;
  room: GroupRoom;
  botsById: ReadonlyMap<string, Bot>;
  teamNameByBotId: ReadonlyMap<string, string>;
  onInviteMembers(): void;
  onSetPrimary(botId: string): void;
  onToggleMemberStatus(botId: string, nextStatus: RoomMemberStatus): void;
  onContinue1v1(botId: string): void;
  onRemoveMember(botId: string): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);

  const { primaryMember, activeMembers, sleepingMembers } = useMemo(() => {
    let primary: RoomMember | null = null;
    const active: RoomMember[] = [];
    const sleeping: RoomMember[] = [];
    for (const member of room.members) {
      if (member.botId === room.primaryBotId) {
        primary = member;
      } else if (member.status === "sleeping") {
        sleeping.push(member);
      } else {
        active.push(member);
      }
    }
    return { primaryMember: primary, activeMembers: active, sleepingMembers: sleeping };
  }, [room.members, room.primaryBotId]);

  const canRemove = room.members.length > 1;

  const renderSection = (title: string, members: readonly RoomMember[]) => {
    if (members.length === 0) return null;
    return (
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foregroundMuted, paddingHorizontal: 2 }}>
          {`${title} (${members.length})`}
        </Text>
        {members.map((member) => {
          const bot = botsById.get(member.botId);
          const isPrimary = member.botId === room.primaryBotId;
          const teamName = teamNameByBotId.get(member.botId);
          return (
            <MemberCard
              key={member.botId}
              colors={colors}
              member={member}
              bot={bot}
              teamName={teamName}
              isPrimary={isPrimary}
              canRemove={canRemove}
              onSetPrimary={() => onSetPrimary(member.botId)}
              onToggleStatus={() => onToggleMemberStatus(member.botId, member.status === "active" ? "sleeping" : "active")}
              onContinue1v1={() => onContinue1v1(member.botId)}
              onRemove={() => onRemoveMember(member.botId)}
            />
          );
        })}
      </View>
    );
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 14 }}>
      <Button
        colors={colors}
        variant="default"
        size="sm"
        icon="UserPlus"
        label={t("group.inviteMembers")}
        onPress={onInviteMembers}
      />
      {primaryMember ? renderSection(t("group.member.sectionPrimary"), [primaryMember]) : null}
      {renderSection(t("group.member.sectionActive"), activeMembers)}
      {renderSection(t("group.member.sectionSleeping"), sleepingMembers)}
    </ScrollView>
  );
}

function MemberCard({
  colors,
  member,
  bot,
  teamName,
  isPrimary,
  canRemove,
  onSetPrimary,
  onToggleStatus,
  onContinue1v1,
  onRemove,
}: {
  colors: Colors;
  member: RoomMember;
  bot: Bot | undefined;
  teamName: string | undefined;
  isPrimary: boolean;
  canRemove: boolean;
  onSetPrimary(): void;
  onToggleStatus(): void;
  onContinue1v1(): void;
  onRemove(): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const sleeping = member.status === "sleeping";

  return (
    <View
      style={{
        padding: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: isPrimary ? withAlpha(colors.accent, 0.4) : colors.border,
        backgroundColor: colors.surface1,
        gap: 8,

      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text numberOfLines={1} style={{ fontSize: ui(13), fontWeight: "600", color: colors.foreground, flexShrink: 1 }}>
              {bot?.name ?? member.botId}
            </Text>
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
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {teamName ? (
              <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foregroundMuted, flexShrink: 1 }}>
                {teamName}
              </Text>
            ) : null}
            <Text
              style={{
                fontSize: ui(10),
                fontWeight: "500",
                color: colors.foreground,
                backgroundColor: colors.surface2,
                borderWidth: 1,
                borderColor: sleeping ? colors.border : tokens.statusDotSuccess,
                borderRadius: 4,
                paddingHorizontal: 4,
              }}
            >
              {sleeping ? t("group.member.sleeping") : t("group.member.active")}
            </Text>
          </View>
        </View>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {!isPrimary ? (
          <SmallActionChip colors={colors} icon="Crown" label={t("group.member.setPrimary")} onPress={onSetPrimary} />
        ) : null}
        <SmallActionChip
          colors={colors}
          icon={sleeping ? "Sun" : "Moon"}
          label={sleeping ? t("group.member.wake") : t("group.member.sleep")}
          onPress={onToggleStatus}
        />
        <SmallActionChip
          colors={colors}
          icon="MessageSquare"
          label={t("group.member.continue1v1")}
          onPress={onContinue1v1}
        />
        {canRemove ? (
          <SmallActionChip
            colors={colors}
            icon="UserMinus"
            label={t("group.member.remove")}
            destructive
            onPress={onRemove}
          />
        ) : null}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- Threads 目录面板

function ThreadsDrawerBody({
  colors,
  threads,
  botsById,
  expandedThreadId,
  onFocusThread,
  onSteerThread,
  onStopThread,
}: {
  colors: Colors;
  threads: readonly GroupThread[];
  botsById: ReadonlyMap<string, Bot>;
  expandedThreadId: string | null;
  onFocusThread(threadId: string): void;
  onSteerThread(threadId: string, text: string): Promise<void>;
  onStopThread(threadId: string): Promise<void>;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const toast = useToast();
  const [steerDrafts, setSteerDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const running: GroupThread[] = [];
    const attention: GroupThread[] = [];
    const done: GroupThread[] = [];
    for (const thread of threads) {
      if (thread.status === "running") running.push(thread);
      else if (thread.status === "permission") attention.push(thread);
      else done.push(thread);
    }
    return { running, attention, done };
  }, [threads]);

  if (threads.length === 0) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 }}>
        <Icon name="GitBranch" size={20} color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(12), color: colors.foregroundMuted, textAlign: "center" }}>
          {t("group.thread.empty")}
        </Text>
      </View>
    );
  }

  const renderGroup = (label: string, items: readonly GroupThread[]) => {
    if (items.length === 0) return null;
    return (
      <View style={{ gap: 8 }}>
        <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foregroundMuted }}>
          {`${label} (${items.length})`}
        </Text>
        {items.map((thread) => {
          const targetBot = botsById.get(thread.targetBotId);
          const selected = expandedThreadId === thread.id;
          const draft = steerDrafts[thread.id] ?? "";
          const statusColor =
            thread.status === "running"
              ? tokens.statusDotRunning
              : thread.status === "permission"
                ? tokens.statusDotWarning
                : thread.status === "error"
                  ? colors.statusDanger
                  : tokens.statusDotSuccess;
          return (
            <View
              key={thread.id}
              style={{
                borderRadius: 10,
                borderWidth: 1,
                borderColor: selected ? colors.accent : colors.border,
                backgroundColor: colors.surface1,
                padding: 10,
                gap: 8,
              }}
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => onFocusThread(thread.id)}
                style={{ gap: 6 }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  {targetBot ? <Avatar avatar={targetBot.avatar} size={22} /> : null}
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>
                    {thread.title}
                  </Text>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: statusColor }} />
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                    {targetBot?.name ?? thread.targetBotId}
                  </Text>
                  <View
                    style={{
                      paddingHorizontal: 5,
                      paddingVertical: 1,
                      borderRadius: 4,
                      backgroundColor: colors.surface2,
                    }}
                  >
                    <Text style={{ fontSize: ui(10), color: colors.foregroundMuted }}>
                      {t("group.thread.briefLabel")}
                    </Text>
                  </View>
                  {thread.stepCount > 0 ? (
                    <Text style={{ fontSize: ui(10), color: colors.foregroundMuted }}>
                      {`${thread.stepCount} steps`}
                    </Text>
                  ) : null}
                </View>
                {thread.summaryReply ? (
                  <Text numberOfLines={2} style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                    {thread.summaryReply}
                  </Text>
                ) : null}
              </Pressable>

              {selected ? (
                <View style={{ gap: 6, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <TextInput
                      value={draft}
                      onChangeText={(value) => setSteerDrafts((prev) => ({ ...prev, [thread.id]: value }))}
                      placeholder={t("group.thread.steerPlaceholder")}
                      placeholderTextColor={colors.foregroundMuted}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: ui(12),
                        color: colors.foreground,
                        backgroundColor: colors.surface0,
                        borderWidth: 1,
                        borderColor: colors.border,
                        borderRadius: 8,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                      }}
                    />
                    <Pressable
                      accessibilityRole="button"
                      disabled={!draft.trim() || busyId === thread.id}
                      onPress={() => {
                        const text = draft.trim();
                        if (!text) return;
                        setBusyId(thread.id);
                        void onSteerThread(thread.id, text)
                          .then(() => setSteerDrafts((prev) => ({ ...prev, [thread.id]: "" })))
                          .catch((err: unknown) => toast.error(errorText(err)))
                          .finally(() => setBusyId(null));
                      }}
                      style={({ pressed }) => ({
                        width: 28,
                        height: 28,
                        borderRadius: 8,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: colors.accent,
                        opacity: !draft.trim() || busyId === thread.id ? 0.4 : pressed ? 0.85 : 1,
                      })}
                    >
                      <Icon name="Send" size={12} color={colors.accentForeground} />
                    </Pressable>
                  </View>
                  {thread.status === "running" || thread.status === "permission" ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={busyId === thread.id}
                      onPress={() => {
                        setBusyId(thread.id);
                        void onStopThread(thread.id)
                          .catch((err: unknown) => toast.error(errorText(err)))
                          .finally(() => setBusyId(null));
                      }}
                      style={({ pressed }) => ({
                        alignSelf: "flex-start",
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: withAlpha(colors.statusDanger, 0.4),
                        backgroundColor: pressed ? colors.surface2 : colors.surface1,
                      })}
                    >
                      <Icon name="Square" size={10} color={colors.statusDanger} />
                      <Text style={{ fontSize: ui(11), fontWeight: "500", color: colors.foreground }}>
                        {t("group.thread.stop")}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    );
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 14 }}>
      {renderGroup(t("group.thread.groupAttention"), grouped.attention)}
      {renderGroup(t("group.thread.groupRunning"), grouped.running)}
      {renderGroup(t("group.thread.groupDone"), grouped.done)}
    </ScrollView>
  );
}

// ---------------------------------------------------------------- Library 产出物面板

function matchesLibraryFilter(kind: GroupLibraryKind, filter: LibraryFilter): boolean {
  if (filter === "all") return true;
  if (filter === "code") return kind === "code" || kind === "file";
  return kind === filter;
}

function LibraryDrawerBody({
  roomId,
  colors,
  library,
  botsById,
}: {
  roomId: string;
  colors: Colors;
  library: readonly GroupLibraryItem[];
  botsById: ReadonlyMap<string, Bot>;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const toast = useToast();
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(
    () => library.filter((item) => matchesLibraryFilter(item.kind, filter)),
    [library, filter],
  );

  const tabs: readonly { id: LibraryFilter; label: string }[] = [
    { id: "all", label: t("group.library.all") },
    { id: "doc", label: t("group.library.doc") },
    { id: "prototype", label: t("group.library.prototype") },
    { id: "code", label: t("group.library.code") },
  ];

  const iconForKind = (kind: GroupLibraryKind) => {
    if (kind === "doc") return "FileText";
    if (kind === "prototype") return "Layout";
    if (kind === "code") return "FileCode";
    return "File";
  };

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        {tabs.map((tab) => {
          const active = filter === tab.id;
          return (
            <Pressable
              key={tab.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => setFilter(tab.id)}
              style={({ pressed }) => ({
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: active ? colors.accent : colors.border,
                backgroundColor: active
                  ? colors.surface2
                  : pressed
                    ? tokens.interactionHighlight
                    : "transparent",
              })}
            >
              <Text style={{ fontSize: ui(11), fontWeight: active ? "600" : "400", color: active ? colors.foreground : colors.foregroundMuted }}>
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {filtered.length === 0 ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 }}>
          <Icon name="FolderOpen" size={20} color={colors.foregroundMuted} />
          <Text style={{ fontSize: ui(12), color: colors.foregroundMuted, textAlign: "center" }}>
            {t("group.library.empty")}
          </Text>
        </View>
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 8 }}>
          {filtered.map((item) => {
            const expanded = expandedId === item.id;
            const author = item.authorBotId ? botsById.get(item.authorBotId) : null;
            return (
              <View
                key={item.id}
                style={{
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: expanded ? colors.accent : colors.border,
                  backgroundColor: colors.surface1,
                  padding: 10,
                  gap: 6,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setExpandedId(expanded ? null : item.id)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                >
                  <Icon name={iconForKind(item.kind)} size={15} color={colors.accent} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={{ fontSize: ui(13), fontWeight: "500", color: colors.foreground }}>
                      {item.title}
                    </Text>
                    {author ? (
                      <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                        {author.name}
                      </Text>
                    ) : null}
                  </View>
                  <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
                </Pressable>

                {item.pathOrUrl ? (
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(11), color: colors.foregroundMuted }}>
                      {item.pathOrUrl}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("common.copy")}
                      onPress={() => {
                        void copyText(item.pathOrUrl)
                          .then(() => toast.show(t("common.copied"), { variant: "success" }))
                          .catch((err: unknown) => toast.error(errorText(err)));
                      }}
                      style={({ pressed }) => ({
                        paddingHorizontal: 6,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: pressed ? colors.surface2 : "transparent",
                      })}
                    >
                      <Icon name="Copy" size={12} color={colors.foregroundMuted} />
                    </Pressable>
                  </View>
                ) : null}

                {expanded ? <LibraryPreview key={`${roomId}:${item.id}`} colors={colors} roomId={roomId} itemId={item.id} /> : null}
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

/** 仅展开条目时请求真实内容，按返回类型标示来源，绝不将 HTML 当页面执行。 */
export function LibraryPreview({ colors, roomId, itemId }: { colors: Colors; roomId: string; itemId: string }) {
  const { t, bi } = useI18n();
  const toast = useToast();
  const getPreview = useRpc(groupLibraryPreviewRpc);
  const query = useQuery({
    queryKey: ["paseo-bots", "group-library-preview", roomId, itemId],
    queryFn: () => getPreview({ roomId, itemId }),
    staleTime: 0,
  });
  if (query.isError) return <View style={{ gap: 6 }}>
    <Text style={{ color: colors.foreground }}>{bi("Preview unavailable", "预览加载失败")}：{errorText(query.error)}</Text>
    <Button colors={colors} label={t("common.retry")} onPress={() => { void query.refetch(); }} />
  </View>;
  if (!query.data) return <Text style={{ color: colors.foregroundMuted }}>{t("common.loading")}</Text>;
  const preview = query.data;
  const title = preview.kind === "file" ? bi("File content preview", "文件内容预览") : preview.kind === "url" ? bi("External link", "外部链接") : bi("Source message excerpt", "来源消息摘录");
  const copyLabel = preview.kind === "url" ? bi("Copy link", "复制链接") : bi("Copy path", "复制路径");
  const copy = () => { void copyText(preview.pathOrUrl).then(() => toast.show(t("common.copied"), { variant: "success" })).catch((error: unknown) => toast.error(errorText(error))); };
  const canOpen = preview.kind === "url" && /^https?:\/\//i.test(preview.pathOrUrl);
  return <View style={{ marginTop: 4, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, gap: 8 }}>
    <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foreground }}>{title}</Text>
    {preview.error ? <Text style={{ color: colors.foreground }}>{preview.error}</Text> : null}
    {preview.kind === "url" ? <Text selectable style={{ color: colors.foreground }}>{preview.pathOrUrl}</Text> : <ScrollView style={{ maxHeight: 320 }}><Text selectable style={{ fontSize: ui(12), color: colors.foreground }}>{preview.content}</Text></ScrollView>}
    {preview.truncated ? <Text style={{ color: colors.foregroundMuted }}>{bi("Content truncated; open the file for the full version.", "内容已截断，请打开原文件查看完整版。")}</Text> : null}
    {preview.pathOrUrl ? <Button colors={colors} icon="Copy" label={copyLabel} onPress={copy} /> : null}
    {canOpen ? <Button colors={colors} icon="ExternalLink" label={bi("Open link", "打开链接")} onPress={() => { void Linking.openURL(preview.pathOrUrl).catch((error: unknown) => toast.error(errorText(error))); }} /> : null}
  </View>;
}

function SmallActionChip({
  colors,
  icon,
  label,
  destructive = false,
  onPress,
}: {
  colors: Colors;
  icon: string;
  label: string;
  destructive?: boolean;
  onPress(): void;
}) {
  const { hovered, hoverProps } = useHover();
  const tint = destructive ? colors.statusDanger : colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 7,
        paddingVertical: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: destructive ? withAlpha(colors.statusDanger, 0.35) : colors.border,
        backgroundColor: pressed || hovered ? colors.surface2 : colors.surface0,
      })}
    >
      <Icon name={icon} size={11} color={tint} />
      <Text style={{ fontSize: ui(11), color: colors.foreground }}>
        {label}
      </Text>
    </Pressable>
  );
}
