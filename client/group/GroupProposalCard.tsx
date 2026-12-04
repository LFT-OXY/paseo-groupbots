import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { proposalGetRpc } from "../../shared/rpc";
import { ProposalCard } from "../chat/stream/ProposalCard";
import { groupRoomQueryKey } from "./data";

/** 只观察原提案卡的缓存；决定和通知轮询仍由 ProposalCard 管理。 */
export function GroupProposalCard({ roomId, proposalId, colors, compact }: {
  roomId: string;
  proposalId: string;
  colors: PluginTheme["colors"];
  compact: boolean;
}) {
  const cache = useQueryClient();
  const get = useRpc(proposalGetRpc);
  const query = useQuery({
    queryKey: ["paseo-bots", "proposal", proposalId],
    queryFn: () => get({ id: proposalId }),
    enabled: false,
  });
  const proposal = query.data?.proposal;
  const settled = Boolean(proposal && proposal.status !== "pending" &&
    (proposal.notification?.status === "sent" || proposal.notification?.status === "unavailable"));
  useEffect(() => {
    if (settled) void cache.invalidateQueries({ queryKey: groupRoomQueryKey(roomId) });
  }, [cache, roomId, settled]);
  return <ProposalCard colors={colors} compact={compact} proposalId={proposalId} />;
}
