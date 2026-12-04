import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQueries } from "@tanstack/react-query";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View, type LayoutRectangle } from "react-native";
import type { Bot, BotListUi, StreamFilter } from "../../shared/bot";
import { isChatDeleted, resolveChatTitle } from "../../shared/chat";
import { getChatDeletionVersion, isChatDeletionPending, subscribeChatDeletions } from "../lib/delete-chat";
import type { GroupRoomSummary, NeedsYouReason } from "../../shared/group-room";
import { chatBucket } from "../../shared/sidebar";
import { Avatar } from "../Avatar";
import type { ChatMenuContext, MenuSource, Selection } from "../BotSidebar";
import { listArchivedBotChats, listBotChats, type BotChat } from "../chat-directory";
import { useHostResolver, type LocalHost } from "../data";
import { useI18n } from "../i18n";
import { nativeTokens, useHover, withAlpha } from "../native";
import { useOpenLibrary } from "../navigation";
import { SearchField } from "../panel/controls";
import type { PaseoAgent } from "../paseo";
import { ui } from "../typography";
import { contextMenuProps, measureAnchor, useMenu } from "../ui/Menu";

type Colors = PluginTheme["colors"];

export type { StreamFilter };

export interface DirectChatRecord {
  bot: Bot;
  hostKey: string;
  chat: BotChat;
}

export type UnifiedStreamItem =
  | {
      kind: "group";
      key: string;
      room: GroupRoomSummary;
      title: string;
      subtitle: string;
      pinned: boolean;
      needsYou: boolean;
      needsYouReason: NeedsYouReason | null;
      running: boolean;
      activityAtMs: number;
      searchText: string;
    }
  | {
      kind: "direct";
      key: string;
      bot: Bot;
      hostKey: string;
      chat: BotChat;
      title: string;
      subtitle: string;
      pinned: boolean;
      needsYou: boolean;
      running: boolean;
      activityAtMs: number;
      searchText: string;
    };

function parseTimeMs(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 将协作群摘要与各 Bot 的 1v1 活跃会话合并为统一会话流，按置顶优先 + 最近活跃时间降序排列。 */
export function buildUnifiedStreamItems(input: {
  rooms: readonly GroupRoomSummary[];
  directChats: readonly DirectChatRecord[];
  botsById: ReadonlyMap<string, Bot>;
  pinnedRoomIds: ReadonlySet<string>;
  pinnedChatIds: ReadonlySet<string>;
  chatTitles: Readonly<Record<string, string>>;
  fallbackChatTitle: string;
  includeArchived?: boolean;
  deletedChatKeys?: readonly string[];
}): UnifiedStreamItem[] {
  const { rooms, directChats, botsById, pinnedRoomIds, pinnedChatIds, chatTitles, fallbackChatTitle } = input;
  const items: UnifiedStreamItem[] = [];

  for (const room of rooms) {
    if (room.archivedAt && !input.includeArchived) continue;
    const memberNames = room.memberBotIds
      .map((id) => botsById.get(id)?.name ?? id)
      .join(" ");
    const primaryName = room.primaryBotId ? botsById.get(room.primaryBotId)?.name ?? null : null;
    const subtitle = room.lastMessagePreview || (primaryName ? primaryName : "");
    items.push({
      kind: "group",
      key: `group:${room.id}`,
      room,
      title: room.name,
      subtitle,
      pinned: room.pinned || pinnedRoomIds.has(room.id),
      needsYou: !room.archivedAt && room.needsYou,
      needsYouReason: room.needsYouReason,
      running: room.activeThreadCount > 0,
      activityAtMs: parseTimeMs(room.updatedAt || room.createdAt),
      searchText: `${room.name} ${memberNames} ${room.lastMessagePreview}`.toLocaleLowerCase(),
    });
  }

  for (const record of directChats) {
    if ((record.chat.archivedAt && !input.includeArchived) || isChatDeleted(input.deletedChatKeys, record.hostKey, record.chat.id) || isChatDeletionPending(record.hostKey, record.chat.id)) continue;
    const title = resolveChatTitle({
      hostKey: record.hostKey,
      chatId: record.chat.id,
      nativeTitle: record.chat.title,
      chatTitles,
      fallback: fallbackChatTitle,
    });
    const bucket = chatBucket(record.chat);
    const needsYou = !record.chat.archivedAt && (bucket === "needs_input" || (record.chat.pendingPermissions?.length ?? 0) > 0);
    const running = !record.chat.archivedAt && bucket === "running";
    items.push({
      kind: "direct",
      key: `direct:${record.bot.id}:${record.chat.id}`,
      bot: record.bot,
      hostKey: record.hostKey,
      chat: record.chat,
      title,
      subtitle: record.bot.name,
      pinned: pinnedChatIds.has(record.chat.id),
      needsYou,
      running,
      activityAtMs: parseTimeMs(record.chat.activityAt || record.chat.updatedAt || record.chat.createdAt),
      searchText: `${title} ${record.bot.name} ${record.bot.title}`.toLocaleLowerCase(),
    });
  }

  items.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (b.activityAtMs !== a.activityAtMs) return b.activityAtMs - a.activityAtMs;
    return a.key.localeCompare(b.key);
  });

  return items;
}

/** 根据过滤胶囊与搜索词筛选统一会话流条目。 */
export function filterStreamItems(
  items: readonly UnifiedStreamItem[],
  filter: StreamFilter,
  query: string,
): UnifiedStreamItem[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (filter === "needs_you" && !item.needsYou) return false;
    if (filter === "groups" && item.kind !== "group") return false;
    if (filter === "direct" && item.kind !== "direct") return false;
    if (terms.length > 0 && !terms.every((term) => item.searchText.includes(term))) return false;
    return true;
  });
}

/** 统计当前会话流中处于 Needs you 状态的条目数量。 */
export function countNeedsYou(items: readonly UnifiedStreamItem[]): number {
  let count = 0;
  for (const item of items) {
    if (item.needsYou) count += 1;
  }
  return count;
}

export interface GroupMenuContext {
  /** 已绑定目标群聊；主容器接入菜单并负责确认。 */
  onDelete?: () => Promise<void>;
}

export interface StreamSidebarProps {
  unreadCounts?: Readonly<Record<string, number>>;
  colors: Colors;
  bots: readonly Bot[];
  rooms: readonly GroupRoomSummary[];
  ui: BotListUi;
  localHost: LocalHost;
  activeGroupRoomId: string | null;
  selection: Selection | null;
  talentActive: boolean;
  bottomInset: number;
  onSelectGroup(roomId: string): void;
  onSelectDirect(selection: Selection): void;
  onFilterChange?(next: StreamFilter): void;
  onToggleArchived(): void;
  onNewGroup(): void;
  onNewDirect(): void;
  onOpenTalent(): void;
  onOpenSettings?(): void;
  onDeleteGroup?(room: GroupRoomSummary): Promise<void>;
  onDeleteChat?(bot: Bot, chat: PaseoAgent): Promise<void>;
  onGroupMenu?(room: GroupRoomSummary, anchor: LayoutRectangle, source: MenuSource, context: GroupMenuContext): void;
  onChatMenu?(bot: Bot, chat: PaseoAgent, anchor: LayoutRectangle, source: MenuSource, context: ChatMenuContext): void;
}

export function StreamSidebar({
  colors,
  bots,
  rooms,
  ui: listUi,
  unreadCounts = {},
  localHost,
  activeGroupRoomId,
  selection,
  talentActive,
  bottomInset,
  onSelectGroup,
  onSelectDirect,
  onFilterChange,
  onToggleArchived,
  onNewGroup,
  onNewDirect,
  onOpenTalent,
  onOpenSettings,
  onGroupMenu,
  onChatMenu,
  onDeleteGroup,
  onDeleteChat,
}: StreamSidebarProps) {
  const { t } = useI18n();
  const deletionVersion = useSyncExternalStore(subscribeChatDeletions, getChatDeletionVersion, getChatDeletionVersion);
  const tokens = nativeTokens(colors);
  const menu = useMenu();
  const openLibrary = useOpenLibrary();
  const resolveHost = useHostResolver(localHost);
  const [query, setQuery] = useState("");
  const [localFilter, setLocalFilter] = useState<StreamFilter>(listUi.streamFilter ?? "all");
  const filter: StreamFilter = onFilterChange ? (listUi.streamFilter ?? "all") : localFilter;
  const handleFilterChange = (next: StreamFilter) => {
    if (onFilterChange) onFilterChange(next);
    else setLocalFilter(next);
  };
  const newButtonRef = useRef<View>(null);
  const deletedKeysRef = useRef(listUi.deletedChatKeys);
  deletedKeysRef.current = listUi.deletedChatKeys;

  const visibleBots = useMemo(() => bots.filter((bot) => !bot.archived), [bots]);
  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);

  // 复用与经典模式完全一致的 queryKey，实现缓存共享与实时失效同步。
  const chatQueries = useQueries({
    queries: visibleBots.map((bot) => {
      const botHost = resolveHost(bot.hostId);
      return {
        queryKey: ["paseo-bots", "chats", botHost.key, bot.id] as const,
        enabled: Boolean(botHost.api),
        refetchInterval: botHost.isLocal ? false : 15_000,
        queryFn: ({ signal }: { signal: AbortSignal }) => listBotChats(botHost.api!, bot.id, signal, botHost.key, () => deletedKeysRef.current),
      };
    }),
  });

  const archivedChatQueries = useQueries({
    queries: visibleBots.map((bot) => {
      const botHost = resolveHost(bot.hostId);
      return {
        queryKey: ["paseo-bots", "archived-chats", botHost.key, bot.id] as const,
        enabled: Boolean(botHost.api) && listUi.showArchived,
        queryFn: ({ signal }: { signal: AbortSignal }) => listArchivedBotChats(botHost.api!, bot.id, signal, botHost.key, () => deletedKeysRef.current),
      };
    }),
  });

  const directRecords = useMemo<DirectChatRecord[]>(() => {
    const out: DirectChatRecord[] = [];
    for (let i = 0; i < visibleBots.length; i += 1) {
      const bot = visibleBots[i]!;
      const botHost = resolveHost(bot.hostId);
      const chats = [...(chatQueries[i]?.data ?? []), ...(listUi.showArchived ? archivedChatQueries[i]?.data ?? [] : [])];
      for (const chat of chats) {
        out.push({ bot, hostKey: botHost.key, chat });
      }
    }
    return out;
  }, [visibleBots, chatQueries, archivedChatQueries, listUi.showArchived, resolveHost]);

  const pinnedRoomIds = useMemo(() => new Set(listUi.pinnedRooms ?? []), [listUi.pinnedRooms]);
  const pinnedChatIds = useMemo(() => new Set(listUi.pinnedChats.map((pin) => pin.chatId)), [listUi.pinnedChats]);

  const allItems = useMemo(
    () =>
      buildUnifiedStreamItems({
        rooms,
        directChats: directRecords,
        botsById,
        pinnedRoomIds,
        pinnedChatIds,
        chatTitles: listUi.chatTitles,
        fallbackChatTitle: t("chat.newChat"),
        includeArchived: listUi.showArchived,
        deletedChatKeys: listUi.deletedChatKeys,
      }),
    [rooms, directRecords, botsById, pinnedRoomIds, pinnedChatIds, listUi.chatTitles, listUi.showArchived, listUi.deletedChatKeys, t, deletionVersion],
  );

  const needsYouCount = useMemo(() => countNeedsYou(allItems), [allItems]);
  const filteredItems = useMemo(() => filterStreamItems(allItems, filter, query), [allItems, filter, query]);
  const pinnedItems = useMemo(() => filteredItems.filter((item) => item.pinned), [filteredItems]);
  const regularItems = useMemo(() => filteredItems.filter((item) => !item.pinned), [filteredItems]);

  const openNewMenu = () => {
    void measureAnchor(newButtonRef).then((anchor) => {
      if (!anchor) return;
      menu.open({
        anchor,
        align: "end",
        width: 196,
        title: t("stream.new"),
        entries: [
          { label: t("stream.newGroup"), icon: "Users", onSelect: onNewGroup },
          { label: t("stream.newDirect"), icon: "MessageSquarePlus", onSelect: onNewDirect },
        ],
      });
    });
  };

  const filterChips: readonly { id: StreamFilter; label: string; badge?: number }[] = [
    { id: "all", label: t("stream.filter.all") },
    { id: "needs_you", label: t("stream.filter.needsYou"), badge: needsYouCount },
    { id: "groups", label: t("stream.filter.groups") },
    { id: "direct", label: t("stream.filter.direct") },
  ];

  const renderRow = (item: UnifiedStreamItem) => {
    const selected =
      !talentActive &&
      (item.kind === "group"
        ? activeGroupRoomId === item.room.id
        : activeGroupRoomId === null && selection?.botId === item.bot.id && selection?.chatId === item.chat.id);
    return (
      <StreamRow
        key={item.key}
        colors={colors}
        item={item}
        selected={selected}
        unreadCount={item.kind === "group" ? unreadCounts[item.room.id] ?? 0 : 0}
        onPress={() => {
          if (item.kind === "group") onSelectGroup(item.room.id);
          else onSelectDirect({ botId: item.bot.id, chatId: item.chat.id });
        }}
        onMenu={(anchor, source) => {
          if (item.kind === "group") {
            onGroupMenu?.(item.room, anchor, source, { onDelete: onDeleteGroup ? () => onDeleteGroup(item.room) : undefined });
          } else {
            onChatMenu?.(item.bot, item.chat, anchor, source, {
              siblings: [],
              pinned: item.pinned,
              onDelete: onDeleteChat ? () => onDeleteChat(item.bot, item.chat) : undefined,
            });
          }
        }}
      />
    );
  };

  return (
    <View style={{ flex: 1, paddingBottom: bottomInset, backgroundColor: tokens.surfaceSidebar }}>
      {/* 顶部搜索框 + 新建下拉按钮 */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingTop: 8, paddingBottom: 6 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <SearchField colors={colors} value={query} onChangeText={setQuery} placeholder={t("stream.searchPlaceholder")} />
        </View>
        <View ref={newButtonRef} collapsable={false}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("stream.new")}
            onPress={openNewMenu}
            style={({ pressed }) => ({
              height: 30,
              paddingHorizontal: 9,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: pressed ? colors.surface2 : colors.surface1,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
            })}
          >
            <Icon name="Plus" size={14} color={colors.foreground} />
            <Icon name="ChevronDown" size={12} color={colors.foregroundMuted} />
          </Pressable>
        </View>
      </View>

      {/* 轻量状态过滤胶囊 */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, paddingHorizontal: 8, paddingBottom: 8 }}>
        {filterChips.map((chip) => {
          const active = filter === chip.id;
          return (
            <Pressable
              key={chip.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => handleFilterChange(chip.id)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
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
              <Text
                style={{
                  fontSize: ui(11),
                  fontWeight: active ? "600" : "400",
                  color: active ? colors.foreground : colors.foregroundMuted,
                }}
              >
                {chip.label}
              </Text>
              {chip.badge && chip.badge > 0 ? (
                <View
                  style={{
                    minWidth: 15,
                    height: 15,
                    paddingHorizontal: 4,
                    borderRadius: 999,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: colors.surface1,
                    borderWidth: 1,
                    borderColor: colors.statusDanger,
                  }}
                >
                  <Text style={{ fontSize: ui(10), fontWeight: "700", color: colors.foreground }}>
                    {chip.badge}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: listUi.showArchived }} onPress={onToggleArchived} style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>{listUi.showArchived ? "隐藏已归档" : "显示已归档"}</Text>
      </Pressable>
      {/* 统一融合会话流列表 */}
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 14, gap: 2 }}
      >
        {pinnedItems.length > 0 ? (
          <View style={{ marginBottom: 6, gap: 2 }}>
            <Text
              style={{
                fontSize: ui(11),
                fontWeight: "600",
                color: colors.foregroundMuted,
                paddingHorizontal: 8,
                paddingVertical: 4,
              }}
            >
              {t("stream.pinned")}
            </Text>
            {pinnedItems.map(renderRow)}
          </View>
        ) : null}

        {regularItems.map(renderRow)}

        {filteredItems.length === 0 ? (
          <View style={{ paddingHorizontal: 12, paddingVertical: 24, alignItems: "center", gap: 8 }}>
            <Icon name="MessagesSquare" size={20} color={colors.foregroundMuted} />
            <Text style={{ fontSize: ui(12), color: colors.foregroundMuted, textAlign: "center" }}>
              {t("stream.empty")}
            </Text>
          </View>
        ) : null}
      </ScrollView>

      {/* 底部独立管理区：人才库 & 团队 + Skills & Tools + Settings */}
      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: colors.border,
          paddingHorizontal: 8,
          paddingVertical: 8,
          gap: 2,
        }}
      >
        <FooterNavRow
          colors={colors}
          icon="Users"
          label={t("stream.talentDirectory")}
          active={talentActive}
          onPress={onOpenTalent}
        />
        {openLibrary ? (
          <FooterNavRow
            colors={colors}
            icon="Wrench"
            label={t("library.title")}
            active={false}
            onPress={() => openLibrary(null)}
          />
        ) : null}
        {onOpenSettings ? (
          <FooterNavRow
            colors={colors}
            icon="Settings"
            label={t("sidebar.pluginSettings")}
            active={false}
            onPress={onOpenSettings}
          />
        ) : null}
      </View>
    </View>
  );
}

function StreamRow({
  unreadCount,
  colors,
  item,
  selected,
  onPress,
  onMenu,
}: {
  colors: Colors;
  item: UnifiedStreamItem;
  unreadCount: number;
  selected: boolean;
  onPress(): void;
  onMenu(anchor: LayoutRectangle, source: MenuSource): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const { hovered, hoverProps } = useHover();
  const kebabRef = useRef<View>(null);

  const needsYouLabel =
    item.kind === "group" && item.needsYouReason === "loop_cap"
      ? t("stream.needsYou.loopCap")
      : item.kind === "group" && item.needsYouReason === "decision"
        ? t("stream.needsYou.decision")
        : t("stream.needsYou.permission");

  return (
    <View
      {...contextMenuProps((anchor) => onMenu(anchor, "context"))}
      style={{ borderRadius: 8, overflow: "hidden" }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected }}
        onPress={onPress}
        {...hoverProps}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: 8,
          paddingVertical: 8,
          borderRadius: 8,
          backgroundColor: selected
            ? tokens.surfaceSidebarSelected
            : hovered || pressed
              ? tokens.interactionHighlight
              : "transparent",
        })}
      >
        {/* 左侧视觉标识：协作群图标 + 人数角标 vs 单 Bot 头像 */}
        <View style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
          {item.kind === "group" ? (
            <View
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: withAlpha(colors.accent, 0.14),
                borderWidth: 1,
                borderColor: withAlpha(colors.accent, 0.28),
              }}
            >
              <Icon name="Users" size={14} color={colors.accent} />
              <View
                style={{
                  position: "absolute",
                  right: -4,
                  bottom: -4,
                  minWidth: 14,
                  height: 14,
                  paddingHorizontal: 3,
                  borderRadius: 999,
                  backgroundColor: colors.surface2,
                  borderWidth: 1,
                  borderColor: colors.border,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ fontSize: ui(9), fontWeight: "700", color: colors.foreground }}>
                  {item.room.memberBotIds.length}
                </Text>
              </View>
            </View>
          ) : (
            <Avatar avatar={item.bot.avatar} size={26} />
          )}
          {item.needsYou ? (
            <View
              accessibilityLabel={needsYouLabel}
              style={{
                position: "absolute",
                top: -2,
                right: -2,
                width: 9,
                height: 9,
                borderRadius: 5,
                backgroundColor: colors.statusDanger,
                borderWidth: 1.5,
                borderColor: selected ? tokens.surfaceSidebarSelected : tokens.surfaceSidebar,
              }}
            />
          ) : item.running ? (
            <View
              style={{
                position: "absolute",
                top: -2,
                right: -2,
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: tokens.statusDotRunning,
                borderWidth: 1.5,
                borderColor: selected ? tokens.surfaceSidebarSelected : tokens.surfaceSidebar,
              }}
            />
          ) : null}
        </View>

        {/* 中部标题与摘要 */}
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                fontSize: ui(13),
                fontWeight: selected || item.needsYou ? "600" : "400",
                color: colors.foreground,
              }}
            >
              {item.title}{(item.kind === "group" ? item.room.archivedAt : item.chat.archivedAt) ? " · 已归档" : ""}
            </Text>
            {item.pinned ? <Icon name="Pin" size={11} color={colors.foregroundMuted} /> : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {item.needsYou ? (
              <Text
                numberOfLines={1}
                style={{ fontSize: ui(11), fontWeight: "500", color: colors.foreground }}
              >
                {needsYouLabel}
              </Text>
            ) : (
              <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(11), color: colors.foregroundMuted }}>
                {item.subtitle || (item.kind === "group" ? t("stream.membersCount", { count: item.room.memberBotIds.length }) : item.bot.name)}
              </Text>
            )}
          </View>
        </View>

        {unreadCount > 0 ? <View accessibilityLabel={`${unreadCount}`} style={{ minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: "center", justifyContent: "center", backgroundColor: colors.statusDanger }}><Text style={{ color: colors.accentForeground, fontSize: ui(10) }}>{unreadCount > 99 ? "99+" : unreadCount}</Text></View> : null}
        {/* 悬停省略号菜单按钮 */}
        <View ref={kebabRef} collapsable={false} style={{ opacity: hovered || selected ? 1 : 0 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("sidebar.chatActions")}
            onPress={(event) => {
              event.stopPropagation();
              void measureAnchor(kebabRef).then((anchor) => anchor && onMenu(anchor, "kebab"));
            }}
            style={({ pressed }) => ({
              width: 24,
              height: 24,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed ? colors.surface2 : "transparent",
            })}
          >
            <Icon name="Ellipsis" size={14} color={colors.foregroundMuted} />
          </Pressable>
        </View>
      </Pressable>
    </View>
  );
}

function FooterNavRow({
  colors,
  icon,
  label,
  active,
  onPress,
}: {
  colors: Colors;
  icon: string;
  label: string;
  active: boolean;
  onPress(): void;
}) {
  const tokens = nativeTokens(colors);
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 8,
        backgroundColor: active
          ? colors.surface2
          : hovered || pressed
            ? tokens.interactionHighlight
            : "transparent",
      })}
    >
      <Icon name={icon} size={15} color={active ? colors.accent : colors.foregroundMuted} />
      <Text
        numberOfLines={1}
        style={{
          fontSize: ui(13),
          fontWeight: active ? "600" : "400",
          color: colors.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
