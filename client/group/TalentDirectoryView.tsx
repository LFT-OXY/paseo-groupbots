import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useMemo, useRef, useState } from "react";
import { Pressable, Text, View, type LayoutRectangle } from "react-native";
import type { Bot, BotGroup } from "../../shared/bot";
import { Avatar, TeamLogo } from "../Avatar";
import { useI18n } from "../i18n";
import { modelDisplayName, type ProviderLabelEntry } from "../model-label";
import { nativeTokens, useHover, withAlpha } from "../native";
import { Button, SearchField } from "../panel/controls";
import { measureAnchor } from "../ui/Menu";
import { tooltip } from "../ui/Tooltip";
import { ui } from "../typography";

type Colors = PluginTheme["colors"];

export interface TalentDirectoryViewProps {
  colors: Colors;
  bots: readonly Bot[];
  groups: readonly BotGroup[];
  selectedBotId: string | null;
  compact: boolean;
  /** 触屏布局：卡片「⋯」常驻显示；桌面端仅悬停时显示。 */
  touch: boolean;
  bottomInset: number;
  onBack?(): void;
  onNewBot(): void;
  onNewTeam(): void;
  onEditTeam(group: BotGroup): void;
  onOpenTeamMap(): void;
  onSelectBot(bot: Bot): void;
  onStartDirectChat(bot: Bot): void;
  /** 打开与侧栏一致的 Bot 操作菜单（含归档、删除）。 */
  onBotMenu(bot: Bot, anchor: LayoutRectangle): void;
  /** 本机服务商列表：用来把模型 ID 显示成 provider 给的显示名。 */
  providers?: readonly ProviderLabelEntry[];
}

/** 独立「人才库 & 团队」配置主视图：按团队分组管理所有 Bot 与组织关系，不占用左侧会话流空间。 */
export function TalentDirectoryView({
  colors,
  bots,
  groups,
  selectedBotId,
  compact,
  touch,
  bottomInset,
  onBack,
  onNewBot,
  onNewTeam,
  onEditTeam,
  onOpenTeamMap,
  onSelectBot,
  onStartDirectChat,
  onBotMenu,
  providers,
}: TalentDirectoryViewProps) {
  const { t, bi } = useI18n();
  const tokens = nativeTokens(colors);
  const [query, setQuery] = useState("");
  const [archivedOpen, setArchivedOpen] = useState(false);

  const activeBots = useMemo(() => bots.filter((bot) => !bot.archived), [bots]);
  const botsById = useMemo(() => new Map(activeBots.map((bot) => [bot.id, bot])), [activeBots]);

  const terms = useMemo(() => query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean), [query]);
  const matchesQuery = (bot: Bot) => {
    if (terms.length === 0) return true;
    const text = `${bot.name} ${bot.title} ${bot.description} ${bot.provider} ${bot.model ?? ""}`.toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  };

  const { teamSections, ungroupedBots } = useMemo(() => {
    const groupedIds = new Set<string>();
    const sections = groups
      .map((group) => {
        const members = group.memberIds
          .map((id) => botsById.get(id))
          .filter((bot): bot is Bot => Boolean(bot));
        for (const member of members) groupedIds.add(member.id);
        const filteredMembers = members.filter(matchesQuery);
        return { group, members: filteredMembers, totalCount: members.length };
      })
      .filter((section) => terms.length === 0 || section.members.length > 0);

    const ungrouped = activeBots.filter((bot) => !groupedIds.has(bot.id) && matchesQuery(bot));
    return { teamSections: sections, ungroupedBots: ungrouped };
  }, [groups, botsById, activeBots, terms]);
  // 已归档 Bot 不进团队/未分组区，统一收在底部可折叠分区，便于取消归档或删除。
  const archivedBots = useMemo(() => bots.filter((bot) => bot.archived && matchesQuery(bot)), [bots, terms]);

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
      {/* 顶部栏 */}
      <View
        style={{
          paddingHorizontal: compact ? 12 : 20,
          paddingVertical: compact ? 12 : 14,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          backgroundColor: colors.surface0,
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1, minWidth: 0 }}>
            {onBack ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("common.backToBots")}
                onPress={onBack}
                style={({ pressed }) => ({
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: pressed ? tokens.interactionHighlight : "transparent",
                })}
              >
                <Icon name="ArrowLeft" size={18} color={colors.foregroundMuted} />
              </Pressable>
            ) : null}
            <View style={{ flexShrink: 1, minWidth: 0, gap: 2 }}>
              <Text numberOfLines={1} style={{ fontSize: ui(16), fontWeight: "600", color: colors.foreground }}>
                {t("talent.title")}
              </Text>
              <Text numberOfLines={2} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                {t("talent.subtitle")}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Button colors={colors} variant="outline" size="xs" icon="Network" label={t("talent.manageTeams")} onPress={onOpenTeamMap} />
            <Button colors={colors} variant="secondary" size="xs" icon="FolderPlus" label={t("talent.newTeam")} onPress={onNewTeam} />
            <Button colors={colors} variant="default" size="xs" icon="Plus" label={t("talent.newBot")} onPress={onNewBot} />
          </View>
        </View>
        <View style={{ maxWidth: 360 }}>
          <SearchField colors={colors} value={query} onChangeText={setQuery} placeholder={t("sidebar.findBots")} />
        </View>
      </View>

      {/* 分组列表 */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: compact ? 12 : 20,
          paddingTop: 16,
          paddingBottom: 24 + bottomInset,
          gap: 20,
          maxWidth: 960,
          width: "100%",
          alignSelf: "center",
        }}
      >
        {teamSections.map(({ group, members, totalCount }) => (
          <View key={group.id} style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
                <TeamLogo group={group} size={22} />
                <Text numberOfLines={1} style={{ fontSize: ui(14), fontWeight: "600", color: colors.foreground }}>
                  {group.name}
                </Text>
                <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                  {t("stream.membersCount", { count: totalCount })}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("team.editTeam")}
                onPress={() => onEditTeam(group)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: pressed ? tokens.interactionHighlight : "transparent",
                })}
              >
                <Icon name="Pencil" size={12} color={colors.foregroundMuted} />
                <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("common.edit")}</Text>
              </Pressable>
            </View>
            {members.length === 0 ? (
              <Text style={{ fontSize: ui(12), color: colors.foregroundMuted, paddingLeft: 4 }}>
                {t("sidebar.noBotsOnTeam")}
              </Text>
            ) : (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {members.map((bot) => (
                  <BotTalentCard
                    key={bot.id}
                    colors={colors}
                    bot={bot}
                    isLead={group.leadId === bot.id}
                    selected={selectedBotId === bot.id}
                    compact={compact}
                    touch={touch}
                    onSelect={() => onSelectBot(bot)}
                    onStartDirectChat={() => onStartDirectChat(bot)}
                    onMenu={(anchor) => onBotMenu(bot, anchor)}
                    providers={providers}
                  />
                ))}
              </View>
            )}
          </View>
        ))}

        {ungroupedBots.length > 0 ? (
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Icon name="Bot" size={16} color={colors.foregroundMuted} />
              <Text style={{ fontSize: ui(14), fontWeight: "600", color: colors.foreground }}>
                {t("talent.ungrouped")}
              </Text>
              <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{ungroupedBots.length}</Text>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {ungroupedBots.map((bot) => (
                <BotTalentCard
                  key={bot.id}
                  colors={colors}
                  bot={bot}
                  isLead={false}
                  selected={selectedBotId === bot.id}
                  compact={compact}
                  touch={touch}
                  onSelect={() => onSelectBot(bot)}
                  onStartDirectChat={() => onStartDirectChat(bot)}
                  onMenu={(anchor) => onBotMenu(bot, anchor)}
                    providers={providers}
                />
              ))}
            </View>
          </View>
        ) : null}

        {archivedBots.length > 0 ? (
          <View style={{ gap: 10 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: archivedOpen }}
              // RN Web 不会把 accessibilityState.expanded 输出成 aria-expanded，需直接传。
              aria-expanded={archivedOpen}
              testID="talent-archived-toggle"
              onPress={() => setArchivedOpen((open) => !open)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                alignSelf: "flex-start",
                paddingVertical: 4,
                paddingRight: 8,
                borderRadius: 6,
                backgroundColor: pressed ? tokens.interactionHighlight : "transparent",
              })}
            >
              <Icon name={archivedOpen ? "ChevronDown" : "ChevronRight"} size={16} color={colors.foregroundMuted} />
              <Icon name="Archive" size={16} color={colors.foregroundMuted} />
              <Text style={{ fontSize: ui(14), fontWeight: "600", color: colors.foreground }}>
                {t("talent.archivedSection", { count: archivedBots.length })}
              </Text>
            </Pressable>
            {archivedOpen ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {archivedBots.map((bot) => (
                  <BotTalentCard
                    key={bot.id}
                    colors={colors}
                    bot={bot}
                    isLead={false}
                    selected={selectedBotId === bot.id}
                    compact={compact}
                    touch={touch}
                    onSelect={() => onSelectBot(bot)}
                    onStartDirectChat={() => onStartDirectChat(bot)}
                    onMenu={(anchor) => onBotMenu(bot, anchor)}
                    providers={providers}
                  />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {teamSections.length === 0 && ungroupedBots.length === 0 && archivedBots.length === 0 ? (
          <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: 48, gap: 10 }}>
            <Icon name="Users" size={24} color={colors.foregroundMuted} />
            <Text style={{ fontSize: ui(14), color: colors.foregroundMuted }}>
              {query.trim() ? t("sidebar.noMatchingBots") : bi("No bots created yet.", "还没有创建任何 Bot。")}
            </Text>
            {!query.trim() ? (
              <Button colors={colors} variant="default" size="sm" icon="Plus" label={t("talent.newBot")} onPress={onNewBot} />
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

function BotTalentCard({
  colors,
  bot,
  isLead,
  selected,
  compact,
  touch,
  onSelect,
  onStartDirectChat,
  onMenu,
  providers,
}: {
  colors: Colors;
  bot: Bot;
  isLead: boolean;
  selected: boolean;
  compact: boolean;
  touch: boolean;
  onSelect(): void;
  onStartDirectChat(): void;
  onMenu(anchor: LayoutRectangle): void;
  providers?: readonly ProviderLabelEntry[];
}) {
  const { t, bi } = useI18n();
  const tokens = nativeTokens(colors);
  const [hovered, setHovered] = useState(false);
  // 键盘焦点落在卡片内任一可聚焦元素时也显示「⋯」，避免 Tab 到不可见按钮。
  const [focusWithin, setFocusWithin] = useState(false);
  const focusProps = { onFocus: () => setFocusWithin(true), onBlur: () => setFocusWithin(false) };
  const kebab = useHover();
  const kebabRef = useRef<View>(null);
  const menuVisible = hovered || touch || focusWithin;
  const skillsCount = bot.skillIds.length;
  const mcpCount = bot.mcpServerIds.length;

  // 卡片点击区铺在内容之下，「⋯」与「私聊」是它的兄弟节点而非子节点：
  // react-native-web 上嵌套 Pressable 会把按钮点击漏给外层卡片（同 BotSidebar 的 BotRow）。
  return (
    <View
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        position: "relative",
        width: compact ? "100%" : 286,
        padding: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: selected ? colors.accent : hovered ? tokens.borderAccent : colors.border,
        backgroundColor: selected ? withAlpha(colors.accent, 0.08) : colors.surface1,
        gap: 10,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={bot.name}
        accessibilityState={{ selected }}
        onPress={onSelect}
        {...focusProps}
        style={({ pressed }) => ({
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          borderRadius: 9,
          backgroundColor: pressed && !selected ? colors.surface2 : "transparent",
        })}
      />
      <View pointerEvents="box-none" style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View pointerEvents="none" style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Avatar avatar={bot.avatar} size={36} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text numberOfLines={1} style={{ fontSize: ui(14), fontWeight: "600", color: colors.foreground, flexShrink: 1 }}>
                {bot.name}
              </Text>
              {isLead ? (
                <View
                  style={{
                    paddingHorizontal: 6,
                    paddingVertical: 1,
                    borderRadius: 999,
                    backgroundColor: withAlpha(colors.accent, 0.14),
                  }}
                >
                  <Text style={{ fontSize: ui(10), fontWeight: "600", color: colors.accent }}>
                    {bi("Lead", "组长")}
                  </Text>
                </View>
              ) : null}
              {bot.archived ? (
                <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, backgroundColor: colors.surface2 }}>
                  <Text style={{ fontSize: ui(10), fontWeight: "600", color: colors.foregroundMuted }}>{t("talent.archivedBadge")}</Text>
                </View>
              ) : null}
            </View>
            <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
              {bot.title || bot.description || bot.provider || bi("Personal Bot", "个人 Bot")}
            </Text>
          </View>
        </View>
        <View style={{ opacity: menuVisible ? 1 : 0 }} pointerEvents={menuVisible ? "auto" : "none"}>
          <Pressable
            ref={kebabRef}
            accessibilityRole="button"
            accessibilityLabel={t("talent.botMenu", { name: bot.name })}
            {...tooltip(t("sidebar.botActions"), "bottom")}
            hitSlop={8}
            onPress={() => void measureAnchor(kebabRef).then((anchor) => anchor && onMenu(anchor))}
            {...kebab.hoverProps}
            {...focusProps}
            style={({ pressed }) => ({
              width: 28,
              height: 28,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: kebab.hovered || pressed ? colors.surface2 : "transparent",
            })}
          >
            <Icon name="Ellipsis" size={16} color={kebab.hovered ? colors.foreground : colors.foregroundMuted} />
          </Pressable>
        </View>
      </View>

      <View pointerEvents="box-none" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View pointerEvents="none" style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
          <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
            {modelDisplayName(bot, providers, bi("Default", "默认模型"))}
          </Text>
          <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
            {`${skillsCount} Skills · ${mcpCount} MCP`}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={bi("Message", "私聊")}
          onPress={onStartDirectChat}
          {...focusProps}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: pressed ? colors.surface2 : colors.surface0,
          })}
        >
          <Icon name="MessageSquare" size={12} color={colors.foregroundMuted} />
          <Text style={{ fontSize: ui(11), color: colors.foreground }}>{bi("Chat", "私聊")}</Text>
        </Pressable>
      </View>
    </View>
  );
}
