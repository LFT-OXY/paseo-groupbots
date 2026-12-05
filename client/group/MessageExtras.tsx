import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { Bot } from "../../shared/bot";
import type { GroupMessage, GroupThread } from "../../shared/group-room";
import { Avatar } from "../Avatar";
import { useI18n } from "../i18n";
import { errorText, nativeTokens, withAlpha } from "../native";
import { ui } from "../typography";

type Colors = PluginTheme["colors"];

export function StopMainTurnButton({ colors, label, onStop }: { colors: Colors; label: string; onStop(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={busy} onPress={() => {
    if (busy) return;
    setBusy(true);
    void onStop().catch((error: unknown) => toast.error(errorText(error))).finally(() => setBusy(false));
  }} style={({ pressed }) => ({ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, height: 26, borderRadius: 6, borderWidth: 1, borderColor: withAlpha(colors.statusDanger, 0.4), backgroundColor: pressed ? colors.surface2 : colors.surface1, opacity: busy ? 0.5 : 1 })}>
    {busy ? <ActivityIndicator size="small" color={colors.statusDanger} /> : <Icon name="Square" size={10} color={colors.statusDanger} />}
    <Text style={{ fontSize: ui(11), color: colors.foreground }}>{label}</Text>
  </Pressable>;
}

export function DelegationPill({ colors, thread, bot, onOpenAgentSession }: { colors: Colors; thread: GroupThread; bot?: Bot; onOpenAgentSession?(botId: string, agentId: string): void }) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const status = thread.status;
  const color = status === "running" ? tokens.statusDotRunning : status === "permission" ? tokens.statusDotWarning : status === "error" ? colors.statusDanger : status === "canceled" ? colors.foregroundMuted : tokens.statusDotSuccess;
  const statusTextColor = status === "running" ? tokens.statusTextRunning : status === "permission" ? tokens.statusTextWarning : status === "error" ? tokens.statusTextDanger : status === "canceled" ? tokens.statusTextCanceled : tokens.statusTextSuccess;
  const label = status === "running" ? t("group.thread.statusRunning") : status === "permission" ? t("group.thread.statusPermission") : status === "error" ? t("group.thread.statusError") : status === "canceled" ? t("group.thread.statusCanceled") : t("group.thread.statusFinished");
  const attention = status === "permission" || status === "error";
  return <Pressable accessibilityRole="button" accessibilityLabel={`${bot?.name ?? t("group.deletedBot")} · ${thread.title} · ${label}`} accessibilityHint={t("group.delegation.clickHint")} disabled={!onOpenAgentSession} onPress={() => onOpenAgentSession?.(thread.targetBotId, thread.agentId)} style={({ pressed }) => ({ height: 32, maxWidth: "100%", minWidth: 0, flexShrink: 1, borderRadius: 999, borderWidth: 1, borderColor: attention ? withAlpha(color, 0.45) : colors.border, backgroundColor: pressed ? colors.surface2 : attention ? withAlpha(color, 0.09) : colors.surface0, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10 })}>
    {status === "running" ? <ActivityIndicator size="small" color={color} style={{ width: 12, height: 12 }} /> : <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />}
    {bot ? <Avatar avatar={bot.avatar} size={18} dark={tokens.dark} /> : <Icon name="Bot" size={18} color={colors.foregroundMuted} />}
    <Text numberOfLines={1} style={{ maxWidth: 130, flexShrink: 1, fontSize: ui(12), color: colors.foreground }}>{bot?.name ?? t("group.deletedBot")}</Text>
    <Text numberOfLines={1} style={{ maxWidth: 220, flexShrink: 1, fontSize: ui(12), color: colors.foregroundMuted }}>{thread.title}</Text>
    <Text style={{ fontSize: ui(11), color: statusTextColor }}>{label}</Text>
    <Icon name="ExternalLink" size={12} color={colors.foregroundMuted} />
  </Pressable>;
}

export function ReplyQuote({ colors, message, onPress }: { colors: Colors; message: GroupMessage; onPress(): void }) {
  const { t, bi } = useI18n();
  const time = new Date(message.createdAt);
  const clock = Number.isNaN(time.getTime()) ? "" : `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
  const quote = message.text.trim() || (message.attachments?.some((item) => item.kind === "image") ? bi("[Image]", "[图片]") : bi("[Attachment]", "[附件]"));
  return <Pressable accessibilityRole="button" accessibilityLabel={`${t("group.replyToYou")} ${quote}`} onPress={onPress} style={({ pressed }) => ({ borderLeftWidth: 2, borderLeftColor: colors.accent, backgroundColor: pressed ? colors.surface2 : withAlpha(colors.foreground, 0.035), paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, marginBottom: 8, gap: 2 })}>
    <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>{t("group.replyToYou")} · {clock}</Text>
    <Text numberOfLines={2} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{quote}</Text>
  </Pressable>;
}
