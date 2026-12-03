import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { BOT_LABEL } from "./bot";

export const ASKED_BY_LABEL = "paseo-bots.asked-by";
export const ASKED_IN_LABEL = "paseo-bots.asked-in";
export const ASK_NOTIFY_LABEL = "paseo-bots.notify";
export const TRANSFERRED_FROM_BOT_LABEL = "paseo-bots.transferred-from-bot";
export const TRANSFERRED_FROM_CHAT_LABEL = "paseo-bots.transferred-from-chat";
export const TRANSFERRED_FROM_TITLE_LABEL = "paseo-bots.transferred-from-title";
export const HANDOFF_REQUEST_METADATA = "paseo-bots.handoff-request";
export const HandoffRequestSchema = z.object({
  requesterBotId: z.string().min(1).max(200),
  requesterAgentId: z.string().min(1).max(200),
  notify: z.boolean(),
});

/** Labels identify the delegating bot permanently; metadata routes a later request. */
export function handoffRequest(labels: Record<string, string> | undefined, metadata?: Readonly<Record<string, unknown>>) {
  if (!labels?.[BOT_LABEL] || !labels[ASKED_BY_LABEL]) return null;
  if (metadata?.[HANDOFF_REQUEST_METADATA] !== undefined) {
    const parsed = HandoffRequestSchema.safeParse(metadata[HANDOFF_REQUEST_METADATA]);
    return parsed.success && parsed.data.requesterBotId === labels[ASKED_BY_LABEL] ? parsed.data : null;
  }
  return labels[ASKED_IN_LABEL] ? { requesterBotId: labels[ASKED_BY_LABEL]!, requesterAgentId: labels[ASKED_IN_LABEL]!, notify: labels[ASK_NOTIFY_LABEL] === "true" } : null;
}

export const HandoffStatusSchema = z.object({
  state: z.enum(["running", "permission", "error", "finished", "archived"]),
  reply: z.string().max(6000),
  error: z.string().max(1000).nullable(),
});
export type HandoffStatus = z.infer<typeof HandoffStatusSchema>;
export const HandoffCardSchema = z.object({
  requesterBotId: z.string().min(1).max(200),
  requesterAgentId: z.string().min(1).max(200),
  targetBotId: z.string().min(1).max(200),
  targetAgentId: z.string().min(1).max(200),
  targetName: z.string().min(1).max(200),
  request: z.string().max(600),
  createdAt: z.string(),
  status: HandoffStatusSchema,
});
export type HandoffCard = z.infer<typeof HandoffCardSchema>;
export const HANDOFF_CARD = { kind: "bot-handoff", version: 1 } as const;

export const handoffStatusRpc = defineRpc({
  name: "bots.handoffs.status",
  input: z.object({ requesterAgentId: z.string().min(1).max(200), targetAgentId: z.string().min(1).max(200) }).strict(),
  output: z.object({ status: HandoffStatusSchema.nullable() }),
});

export function handoffSearchText(card: HandoffCard): string {
  return [card.targetName, card.request, card.status.reply, card.status.error ?? ""].join("\n");
}

/** 源会话中记录跨组/跨成员转交结果的轻量系统卡片。 */
export const TransferCardSchema = z.object({
  sourceBotId: z.string().min(1).max(200),
  sourceAgentId: z.string().min(1).max(200),
  targetBotId: z.string().min(1).max(200),
  targetAgentId: z.string().min(1).max(200),
  targetName: z.string().min(1).max(200),
  targetTitle: z.string().max(200),
  summary: z.string().max(1000).default(""),
  createdAt: z.string(),
});
export type TransferCard = z.infer<typeof TransferCardSchema>;
export const TRANSFER_CARD = { kind: "bot-transfer", version: 1 } as const;

export function transferSearchText(card: TransferCard): string {
  return [card.targetName, card.targetTitle, card.summary].join("\n");
}

/** Bot 通过 propose_transfer 发起的交互式一键转交确认卡片。 */
export const TransferProposalCardSchema = z.object({
  proposalId: z.string().min(1).max(100),
  sourceBotId: z.string().min(1).max(200),
  sourceAgentId: z.string().min(1).max(200),
  targetBotId: z.string().min(1).max(200),
  targetName: z.string().min(1).max(200),
  targetTeamName: z.string().max(200).nullable().default(null),
  title: z.string().max(200),
  summary: z.string().max(20_000),
  includeContext: z.boolean().default(false),
  createdAt: z.string(),
  status: z.enum(["pending", "accepted", "dismissed"]).default("pending"),
  targetAgentId: z.string().min(1).max(200).nullable().optional(),
  targetTitle: z.string().max(200).nullable().optional(),
});
export type TransferProposalCard = z.infer<typeof TransferProposalCardSchema>;
export const TRANSFER_PROPOSAL_CARD = { kind: "bot-transfer-proposal", version: 1 } as const;

export function transferProposalSearchText(card: TransferProposalCard): string {
  return [card.targetName, card.targetTeamName ?? "", card.title, card.summary].join("\n");
}
