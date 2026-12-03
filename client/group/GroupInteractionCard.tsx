import { useRpc } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useEffect } from "react";
import { Text, View } from "react-native";
import { interactionGetRpc, type Interaction } from "../../shared/interaction";
import { InteractionCard } from "../chat/stream/InteractionCard";
import { useI18n } from "../i18n";
import { errorText } from "../native";
import { Button } from "../panel/controls";
import { GROUP_ROOMS_QUERY_KEY, groupRoomQueryKey } from "./data";

/** 快照只携带卡片 ID；按现有 get 契约在本群主线/Thread 的 Agent 内解析归属。 */
export async function findGroupInteraction(
  id: string,
  agentIds: readonly string[],
  get: (address: { id: string; agentId: string }) => Promise<{ interaction: Interaction | null }>,
): Promise<Interaction | null> {
  for (const agentId of new Set(agentIds)) {
    try {
      const { interaction } = await get({ id, agentId });
      if (interaction?.id === id && interaction.agentId === agentId) return interaction;
    } catch (error) {
      // 错误归属由服务端明确拒绝；网络等其他异常必须展示并允许重试。
      if (!errorText(error).includes("This card belongs to another chat")) throw error;
    }
  }
  return null;
}

type Props = {
  colors: PluginTheme["colors"];
  hostId: string;
  roomId: string;
  id: string;
  agentIds: readonly string[];
  compact: boolean;
  onUseDraft(text: string): void;
};

export function GroupInteractionCard(props: Props) {
  const get = useRpc(interactionGetRpc);
  const { t, bi } = useI18n();
  const query = useQuery({
    queryKey: ["paseo-bots", "group-interaction", props.hostId, props.roomId, props.id, props.agentIds],
    queryFn: () => findGroupInteraction(props.id, props.agentIds, get),
    retry: false,
  });
  if (query.isError || (query.isSuccess && !query.data)) return <View style={{ gap: 8 }}>
    <Text style={{ color: props.colors.foreground }}>{query.isError ? errorText(query.error) : bi("Decision card unavailable", "决策卡暂不可用")}</Text>
    <Button colors={props.colors} label={t("common.retry")} onPress={() => { void query.refetch(); }} />
  </View>;
  if (!query.data) return <Text style={{ color: props.colors.foregroundMuted }}>{t("common.loading")}</Text>;
  return <ResolvedGroupInteraction {...props} initial={query.data} />;
}

function ResolvedGroupInteraction({ initial, ...props }: Props & { initial: Interaction }) {
  const get = useRpc(interactionGetRpc);
  const cache = useQueryClient();
  // 与 InteractionCard 共享同一缓存键，答卡成功立即移除本群待办并刷新 Needs you。
  const query = useQuery({
    queryKey: ["paseo-bots", "interaction", initial.agentId, initial.id],
    queryFn: () => get({ id: initial.id, agentId: initial.agentId }),
    initialData: { interaction: initial },
    refetchInterval: 3000,
  });
  const card = query.data.interaction;
  const settled = !card || card.status === "answered" || card.status === "dismissed";
  useEffect(() => {
    if (!settled) return;
    void cache.invalidateQueries({ queryKey: groupRoomQueryKey(props.roomId) });
    void cache.invalidateQueries({ queryKey: GROUP_ROOMS_QUERY_KEY });
  }, [settled, props.roomId, cache]);
  return settled ? null : <InteractionCard colors={props.colors} compact={props.compact} initial={card} onUseDraft={props.onUseDraft} />;
}
