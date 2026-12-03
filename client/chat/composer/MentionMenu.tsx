import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { Avatar } from "../../Avatar";
import { useI18n } from "../../i18n";
import { nativeTokens } from "../../native";
import { ui } from "../../typography";
import type { MentionCandidate, MentionSection } from "./mention";

type Colors = PluginTheme["colors"];

/**
 * 输入框 `@成员` 提及转发选择浮层，与 CommandMenu 保持一致的卡片视觉与定位。
 */
export function MentionMenu({
  colors,
  sections,
  activeBotId,
  onHover,
  onSelect,
}: {
  colors: Colors;
  sections: readonly MentionSection[];
  activeBotId: string | null;
  onHover(botId: string): void;
  onSelect(candidate: MentionCandidate): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);

  return (
    <View
      accessibilityRole="menu"
      accessibilityLabel={t("transfer.mentionTitle")}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: "100%",
        marginBottom: 12,
        maxHeight: 260,
        zIndex: 12,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: tokens.borderAccent,
        borderRadius: 8,
        overflow: "hidden",
        shadowColor: tokens.dark ? "rgba(0, 0, 0, 0.20)" : "rgba(0, 0, 0, 0.04)",
        shadowOffset: { width: 0, height: 4 },
        shadowRadius: tokens.dark ? 8 : 16,
        elevation: 8,
      }}
    >
      {sections.length === 0 ? (
        <View style={{ paddingHorizontal: 12, paddingVertical: 12 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: ui(14) }}>{t("transfer.mentionEmpty")}</Text>
        </View>
      ) : (
        <ScrollView keyboardShouldPersistTaps="always" style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingVertical: 4 }}>
          {sections.map((section) => (
            <View key={section.id}>
              <View style={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 4 }}>
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: ui(11), fontWeight: "600" }}>
                  {section.isOther ? t("transfer.mentionOtherTeam") : section.title}
                </Text>
              </View>
              {section.items.map((item) => {
                const selected = !item.isRemote && activeBotId === item.bot.id;
                const subtitle = item.isRemote
                  ? t("transfer.mentionRemoteHint")
                  : [item.bot.title, item.bot.description].filter((part) => part.trim()).join(" · ");
                return (
                  <Pressable
                    key={item.bot.id}
                    accessibilityRole="menuitem"
                    accessibilityLabel={item.bot.name}
                    accessibilityState={{ disabled: item.isRemote }}
                    disabled={item.isRemote}
                    onHoverIn={() => {
                      if (!item.isRemote) onHover(item.bot.id);
                    }}
                    onPress={() => {
                      if (!item.isRemote) onSelect(item);
                    }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      minHeight: 38,
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      opacity: item.isRemote ? 0.45 : 1,
                      backgroundColor: selected ? colors.surface2 : "transparent",
                    }}
                  >
                    <Avatar avatar={item.bot.avatar} size={22} dark={tokens.dark} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(14), fontWeight: "500", flexShrink: 1 }}>
                          {item.bot.name}
                        </Text>
                        {item.isLead ? <Icon name="Crown" size={12} color={colors.accent} /> : null}
                      </View>
                      {subtitle ? (
                        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>
                          {subtitle}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
