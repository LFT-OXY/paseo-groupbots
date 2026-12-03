import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Bot, BotGroup } from "../../shared/bot";
import { Avatar, TeamLogo } from "../Avatar";
import { useI18n } from "../i18n";
import { nativeTokens, useHover, withAlpha } from "../native";
import { Button, SearchField } from "../panel/controls";
import { ui } from "../typography";

type Colors = PluginTheme["colors"];

export interface TalentDirectoryViewProps {
  colors: Colors;
  bots: readonly Bot[];
  groups: readonly BotGroup[];
  selectedBotId: string | null;
  compact: boolean;
  bottomInset: number;
  onBack?(): void;
  onNewBot(): void;
  onNewTeam(): void;
  onEditTeam(group: BotGroup): void;
  onOpenTeamMap(): void;
  onSelectBot(bot: Bot): void;
  onStartDirectChat(bot: Bot): void;
}

/** 独立「人才库 & 团队」配置主视图：按团队分组管理所有 Bot 与组织关系，不占用左侧会话流空间。 */
export function TalentDirectoryView({
  colors,
  bots,
  groups,
  selectedBotId,
  compact,
  bottomInset,
  onBack,
  onNewBot,
  onNewTeam,
  onEditTeam,
  onOpenTeamMap,
  onSelectBot,
  onStartDirectChat,
}: TalentDirectoryViewProps) {
  const { t, bi } = useI18n();
  const tokens = nativeTokens(colors);
  const [query, setQuery] = useState("");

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
                    onSelect={() => onSelectBot(bot)}
                    onStartDirectChat={() => onStartDirectChat(bot)}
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
                  onSelect={() => onSelectBot(bot)}
                  onStartDirectChat={() => onStartDirectChat(bot)}
                />
              ))}
            </View>
          </View>
        ) : null}

        {teamSections.length === 0 && ungroupedBots.length === 0 ? (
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
  onSelect,
  onStartDirectChat,
}: {
  colors: Colors;
  bot: Bot;
  isLead: boolean;
  selected: boolean;
  compact: boolean;
  onSelect(): void;
  onStartDirectChat(): void;
}) {
  const { bi } = useI18n();
  const tokens = nativeTokens(colors);
  const { hovered, hoverProps } = useHover();
  const skillsCount = bot.skillIds.length;
  const mcpCount = bot.mcpServerIds.length;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onSelect}
      {...hoverProps}
      style={({ pressed }) => ({
        width: compact ? "100%" : 286,
        padding: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: selected ? colors.accent : hovered ? tokens.borderAccent : colors.border,
        backgroundColor: selected
          ? withAlpha(colors.accent, 0.08)
          : pressed
            ? colors.surface2
            : colors.surface1,
        gap: 10,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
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
          </View>
          <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
            {bot.title || bot.description || bot.provider || bi("Personal Bot", "个人 Bot")}
          </Text>
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
          <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
            {bot.model || bot.provider || bi("Default", "默认模型")}
          </Text>
          <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
            {`${skillsCount} Skills · ${mcpCount} MCP`}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={bi("Message", "私聊")}
          onPress={(event) => {
            event.stopPropagation();
            onStartDirectChat();
          }}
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
    </Pressable>
  );
}
