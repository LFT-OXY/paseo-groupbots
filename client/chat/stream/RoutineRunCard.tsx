import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { RoutineRunCard as RunCard } from "../../../shared/rpc";
import { relativeTime } from "../../../shared/time";
import { StatusBadge, type BadgeVariant } from "../../panel/controls";
import { ui } from "../../typography";
import { CardButton } from "./ui";
import { useI18n } from "../../i18n";

type Colors = PluginTheme["colors"];

/**
 * A routine run's result in the chat the routine reports to (OpenMausBot's
 * RoutineRunCard): the scheduler posts it when the run starts and replaces it
 * when the run ends. `onOpenChat` is only there where the app can navigate.
 */
export function RoutineRunCard({ colors, card, onOpenChat }: { colors: Colors; card: RunCard; onOpenChat?: (agentId: string) => void }) {
  const { bi } = useI18n();
  const statusMap: Record<RunCard["status"], { label: string; variant: BadgeVariant }> = {
    running: { label: bi("Running", "运行中"), variant: "muted" },
    succeeded: { label: bi("Done", "已完成"), variant: "success" },
    failed: { label: bi("Failed", "失败"), variant: "error" },
    canceled: { label: bi("Stopped", "已停止"), variant: "muted" },
    "skipped-busy": { label: bi("Skipped", "已跳过"), variant: "muted" },
    "skipped-missed": { label: bi("Missed", "已错过"), variant: "warning" },
  };
  const triggerMap: Record<RunCard["trigger"], string> = {
    schedule: bi("on schedule", "按计划触发"),
    manual: bi("run by you", "手动运行"),
    webhook: bi("from its webhook", "Webhook 触发"),
  };
  const status = statusMap[card.status];
  const agentId = card.agentId;
  return (
    <View style={{ marginVertical: 12, padding: 12, borderRadius: 8, borderWidth: 1, backgroundColor: colors.surface1, borderColor: colors.border, gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 24 }}>
        <Icon name="CalendarClock" size={16} color={colors.foregroundMuted} />
        <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: ui(14), lineHeight: 22 }}>
          {card.routineName}
        </Text>
        <StatusBadge colors={colors} label={status.label} variant={status.variant} />
      </View>
      <Text style={{ color: colors.foregroundMuted, fontSize: ui(13) }}>{`${new Date(card.scheduledFor).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} · ${triggerMap[card.trigger]} · ${relativeTime(card.scheduledFor)}`}</Text>
      {card.output || card.error ? (
        <Text numberOfLines={6} style={{ color: card.error ? colors.statusDanger : colors.foreground, fontSize: ui(14), lineHeight: 20 }}>
          {card.error ?? card.output}
        </Text>
      ) : null}
      {onOpenChat && agentId ? (
        <View style={{ flexDirection: "row" }}>
          <CardButton colors={colors} label={bi("Open run", "查看运行会话")} icon="ArrowUpRight" onPress={() => onOpenChat(agentId)} />
        </View>
      ) : null}
    </View>
  );
}
