import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { botSettings } from "../../../shared/bot";
import type { TransferCard as TransferCardData } from "../../../shared/handoff";
import { Avatar } from "../../Avatar";
import { useI18n } from "../../i18n";
import { nativeTokens } from "../../native";
import { ui } from "../../typography";
import { SecondaryButton } from "./ui";

type Colors = PluginTheme["colors"];

/** 源会话中记录跨组/跨成员转交结果的轻量系统卡片。 */
export function TransferCard({
  colors,
  card,
  onOpenChat,
}: {
  colors: Colors;
  card: TransferCardData;
  onOpenChat?(botId: string, chatId: string): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const settings = useSettings(botSettings);
  const targetBot = settings.status === "ready" ? settings.values.bots.find((entry) => entry.id === card.targetBotId) : null;
  const targetName = targetBot?.name ?? card.targetName;

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      {targetBot ? (
        <Avatar avatar={targetBot.avatar} size={24} dark={tokens.dark} />
      ) : (
        <View
          style={{
            width: 24,
            height: 24,
            borderRadius: 12,
            backgroundColor: colors.surface2,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="Forward" size={13} color={colors.foregroundMuted} />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(13), fontWeight: "500" }}>
            {t("transfer.cardTitle", { name: targetName })}
          </Text>
          {card.targetTitle ? (
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: ui(12), flexShrink: 1 }}>
              {`· ${card.targetTitle}`}
            </Text>
          ) : null}
        </View>
        {card.summary ? (
          <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>
            {card.summary}
          </Text>
        ) : null}
      </View>
      {onOpenChat ? (
        <SecondaryButton
          colors={colors}
          label={t("transfer.openChat")}
          onPress={() => onOpenChat(card.targetBotId, card.targetAgentId)}
        />
      ) : null}
    </View>
  );
}
