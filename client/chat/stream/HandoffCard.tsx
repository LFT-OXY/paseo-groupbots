import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Markdown, SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { View } from "react-native";
import { botSettings } from "../../../shared/bot";
import { handoffStatusRpc, type HandoffCard as Card, type HandoffStatus } from "../../../shared/handoff";
import { errorText } from "../../native";
import { useI18n } from "../../i18n";

export function HandoffCard({ card, onOpenChat }: { colors: PluginTheme["colors"]; compact: boolean; card: Card; onOpenChat?(botId: string, chatId: string): void }) {
  const { bi } = useI18n();
  const get = useRpc(handoffStatusRpc);
  const settings = useSettings(botSettings);
  const bot = settings.status === "ready" ? settings.values.bots.find((entry) => entry.id === card.targetBotId) : null;
  const query = useQuery({
    queryKey: ["paseo-bots", "handoff", card.requesterAgentId, card.targetAgentId],
    queryFn: () => get({ requesterAgentId: card.requesterAgentId, targetAgentId: card.targetAgentId }),
    refetchInterval: (state) => {
      if (state.state.data?.status === null) return false;
      const current = state.state.data?.status?.state ?? card.status.state;
      return current === "running" || current === "permission" ? 3000 : false;
    },
  });
  const missing = query.isSuccess && query.data.status === null;
  const state = query.data?.status ?? card.status;
  const statusMap: Record<HandoffStatus["state"], string> = {
    running: bi("Working", "处理中"),
    permission: bi("Needs approval", "需要审批"),
    error: bi("Failed", "失败"),
    finished: bi("Answered", "已回复"),
    archived: bi("Archived", "已归档"),
  };
  const status = statusMap[state.state];
  return (
    <SettingsSection title={bi("Asked {name}", "已向 {name} 求助", { name: bot?.name ?? card.targetName })} info={card.request}>
      <SettingsCard>
        <SettingsRow label={bi("Status", "状态")} hint={missing ? bi("Unavailable", "不可用") : query.isError ? bi("Status unavailable", "状态不可用") : state.state === "finished" && !state.reply.trim() ? bi("Finished", "已完成") : status} />
        {state.reply ? <View style={{ padding: 16 }}><Markdown>{state.reply}</Markdown></View> : !missing && !query.isError ? <SettingsRow label={bi("Latest reply", "最新回复")} hint={state.state === "permission" ? bi("Open the conversation to review the permission request.", "请打开该会话处理权限审批请求。") : state.state === "running" ? bi("Working in its own conversation with its own tools and settings.", "正在独立会话中使用其自身配置处理中。") : state.state === "finished" ? bi("The conversation finished without a reply.", "会话已结束但未返回内容。") : state.state === "archived" ? bi("This conversation was archived.", "该会话已归档。") : bi("The bot stopped before returning an answer.", "该 Bot 在返回结果前已停止。")} /> : null}
        {state.error || query.isError ? <SettingsRow label={bi("Conversation error", "会话错误")} error={query.isError ? bi("Couldn't check this conversation: {error}", "无法查询该会话状态：{error}", { error: errorText(query.error) }) : state.error} /> : null}
        {missing ? <SettingsRow label={bi("Conversation unavailable", "会话不可用")} hint={bi("The original conversation is no longer available.", "原始会话已不存在。")} /> : null}
        {onOpenChat && !missing ? <SettingsAction label={state.state === "permission" ? bi("Review permission request", "处理权限请求") : bi("Bot conversation", "Bot 会话")} actionLabel={state.state === "permission" ? bi("Review request", "去审批") : bi("Open conversation", "打开会话")} onPress={() => onOpenChat(card.targetBotId, card.targetAgentId)} /> : null}
        {query.isError ? <SettingsAction label={bi("Check conversation status", "检查会话状态")} actionLabel={bi("Check again", "重新检查")} onPress={() => void query.refetch()} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
}
