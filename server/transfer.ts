import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { pluginDataPath } from "./bot-home";
import { atomicWrite, ensureRealDirectory, readRegularText } from "./files";
import type { RpcInput } from "@getpaseo/plugin";
import { foldText } from "../shared/activity";
import { BOT_LABEL } from "../shared/bot";
import { ASKED_BY_LABEL, TRANSFER_CARD, TRANSFER_PROPOSAL_CARD, TRANSFERRED_FROM_BOT_LABEL, TRANSFERRED_FROM_CHAT_LABEL, TRANSFERRED_FROM_TITLE_LABEL, TransferProposalCardSchema, type TransferProposalCard } from "../shared/handoff";
import type { chatTransferRpc, transferProposalDismissRpc } from "../shared/rpc";
import { startChat } from "./chats";
import { localHostId, type BotsHost } from "./host";
import { assertChatHistoryNotPurged } from "./session-model";
import type { Relay } from "./relay";
import type { PaseoAgentHandle } from "@getpaseo/client";

const proposalLocks = new Map<string, Promise<unknown>>();
const decisions = new WeakMap<BotsHost, Map<string, TransferProposalCard>>();

function decisionLocation(sourceAgentId: string, proposalId: string) {
  const key = `${sourceAgentId}:${proposalId}`;
  if (!process.env.PASEO_HOME?.trim()) return { key, root: null, directory: null, file: null };
  const root = pluginDataPath();
  const directory = join(root, "transfer-proposals");
  return { key: `${root}:${key}`, root, directory, file: join(directory, `${createHash("sha256").update(key).digest("hex")}.json`) };
}

async function readDecision(host: BotsHost, sourceAgentId: string, proposalId: string) {
  const location = decisionLocation(sourceAgentId, proposalId);
  const cached = decisions.get(host)?.get(location.key);
  if (cached) return cached;
  if (!location.file) return null;
  await ensureRealDirectory(location.root!, location.directory!);
  const text = await readRegularText(location.file, 256 * 1024);
  if (text === null) return null;
  const decision = TransferProposalCardSchema.parse(JSON.parse(text));
  if (decision.sourceAgentId !== sourceAgentId || decision.proposalId !== proposalId || decision.status === "pending" || (decision.status === "accepted" && !decision.targetAgentId)) throw new Error("转交决议账本数据或归属无效。");
  return decision;
}

export async function transferDecision(host: BotsHost, sourceAgentId: string, proposalId: string): Promise<Readonly<TransferProposalCard> | null> {
  return readDecision(host, sourceAgentId, proposalId);
}

async function writeDecision(host: BotsHost, decision: TransferProposalCard) {
  const location = decisionLocation(decision.sourceAgentId, decision.proposalId);
  let cache = decisions.get(host);
  if (!cache) decisions.set(host, cache = new Map());
  // 先保护当前进程，磁盘写入失败也不能再次触发已经成功的转交。
  cache.set(location.key, decision);
  if (location.file) {
    await ensureRealDirectory(location.root!, location.directory!);
    await atomicWrite(location.file, JSON.stringify(decision));
  }
}

async function appendAccepted(ref: PaseoAgentHandle, data: TransferProposalCard) {
  try {
    await ref.timeline.append({ type: "plugin", id: `transfer-proposal:${data.proposalId}`, ...TRANSFER_PROPOSAL_CARD, data });
  } catch (error) { console.warn("转交已完成，但提案卡片更新失败", error); }
}

async function withProposalLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const current = (proposalLocks.get(key) ?? Promise.resolve()).catch(() => {}).then(action);
  proposalLocks.set(key, current);
  try { return await current; }
  finally {
    if (proposalLocks.get(key) === current) proposalLocks.delete(key);
  }
}

async function sourceChat(host: BotsHost, botId: string, agentId: string) {
  const ref = host.requirePaseo().agents.ref(agentId);
  const agent = (await ref.refresh())?.agent;
  if (!agent || agent.labels?.[BOT_LABEL] !== botId) throw new Error("源会话不存在或不属于当前成员，无法转交。");
  return { ref, agent };
}

async function readProposal(ref: PaseoAgentHandle, proposalId: string): Promise<TransferProposalCard | null> {
  let page = await ref.timeline.refetch({ direction: "tail", projection: "projected", limit: 64 });
  const seen = new Set<string>();
  for (;;) {
    if (page.error) throw new Error(`无法读取转交提案：${page.error}`);
    for (let i = page.entries.length - 1; i >= 0; i--) {
      const item = page.entries[i]!.item;
      if (item.type !== "plugin" || item.id !== `transfer-proposal:${proposalId}` || item.kind !== TRANSFER_PROPOSAL_CARD.kind) continue;
      const parsed = TransferProposalCardSchema.safeParse(item.data);
      if (!parsed.success) throw new Error("转交提案数据无效。");
      return parsed.data;
    }
    if (!page.hasOlder) return null;
    const cursor = page.startCursor;
    const key = JSON.stringify(cursor);
    if (!cursor || seen.has(key)) throw new Error("无法继续读取转交提案历史。");
    seen.add(key);
    page = await ref.timeline.refetch({ direction: "before", cursor, projection: "projected", limit: 64 });
  }
}

async function recentContext(ref: PaseoAgentHandle): Promise<string> {
  let page = await ref.timeline.refetch({ direction: "tail", projection: "projected", limit: 64 });
  const seen = new Set<string>();
  const parts: string[] = [];
  let turns = 0;
  let remaining = 12_000;
  for (let pageCount = 0; pageCount < 20; pageCount++) {
    if (page.error) throw new Error(`无法读取源会话上下文：${page.error}`);
    for (let i = page.entries.length - 1; i >= 0 && remaining > 0 && turns < 8; i--) {
      const item = page.entries[i]!.item;
      if ((item.type !== "user_message" && item.type !== "assistant_message") || typeof item.text !== "string" || !item.text.trim()) continue;
      const label = item.type === "user_message" ? "用户：" : "助手：";
      const separator = parts.length ? "\n\n" : "";
      if (remaining <= label.length + separator.length) { remaining = 0; break; }
      const part = label + item.text.trim().slice(-(remaining - label.length - separator.length));
      parts.unshift(part + separator);
      remaining -= part.length + separator.length;
      if (item.type === "user_message") turns++;
    }
    if (pageCount === 19 && page.hasOlder && !parts.length) return "（源会话近期包含大量工具调用记录，超出回溯扫描范围，未能自动提取更早的对话正文，请直接打开源会话查看完整上下文。）";
    if (!page.hasOlder || turns >= 8 || remaining <= 0 || pageCount === 19) break;
    const cursor = page.startCursor;
    const key = JSON.stringify(cursor);
    if (!cursor || seen.has(key)) break;
    seen.add(key);
    page = await ref.timeline.refetch({ direction: "before", cursor, projection: "projected", limit: 64 });
  }
  return parts.join("");
}

export async function transferChat(host: BotsHost, relay: Relay, input: RpcInput<typeof chatTransferRpc>) {
  if (input.proposalId) {
    if (!input.sourceAgentId) throw new Error("转交提案缺少源会话。");
    return withProposalLock(`${input.sourceAgentId}:${input.proposalId}`, () => performTransfer(host, relay, input));
  }
  return performTransfer(host, relay, input);
}

async function performTransfer(host: BotsHost, relay: Relay, input: RpcInput<typeof chatTransferRpc>) {
  if (input.sourceAgentId) await assertChatHistoryNotPurged(host, input.sourceBotId, input.sourceAgentId, localHostId(host.paseo) ?? "");
  const source = input.sourceAgentId ? await sourceChat(host, input.sourceBotId, input.sourceAgentId) : null;
  const decision = input.proposalId && source ? await readDecision(host, input.sourceAgentId!, input.proposalId) : null;
  const prior = decision ?? (input.proposalId && source ? await readProposal(source.ref, input.proposalId) : null);
  if (input.proposalId) {
    if (!prior || prior.proposalId !== input.proposalId || prior.sourceBotId !== input.sourceBotId || prior.sourceAgentId !== input.sourceAgentId || prior.targetBotId !== input.targetBotId) throw new Error("转交提案不存在或不属于当前会话或目标成员。");
    if (prior.status === "dismissed") throw new Error("转交提案已取消，无法确认。");
    if (prior.status === "accepted" && prior.targetAgentId) {
      await writeDecision(host, prior);
      await appendAccepted(source!.ref, prior);
      return { targetBotId: prior.targetBotId, agentId: prior.targetAgentId, title: prior.targetTitle ?? prior.title };
    }
  }
  const target = await host.bot(input.targetBotId);
  if (!target || target.archived) throw new Error("目标成员不存在或已归档，无法转交。");
  if (host.isRemoteHost(target.hostId)) throw new Error("目标成员位于其他宿主，暂不支持跨宿主转交。");
  const sourceBotName = (await host.bot(input.sourceBotId))?.name ?? input.sourceBotId;
  const sourceTitle = source?.agent.title ?? "";
  let finalTitle = input.title?.trim() || foldText(input.message, 60);
  const targetRef = input.targetAgentId ? host.requirePaseo().agents.ref(input.targetAgentId) : null;
  if (targetRef) {
    const agent = (await targetRef.refresh())?.agent;
    if (!agent || agent.labels?.[BOT_LABEL] !== target.id) throw new Error("目标会话不存在或不属于目标成员，无法转交。");
    if (agent.archivedAt) throw new Error("目标会话已归档，请新开一级会话或选择其他一级会话。");
    if (agent.labels?.[ASKED_BY_LABEL] !== undefined) throw new Error("该会话是委派子会话，无法作为转交目标，请新开一级会话或选择其他一级会话。");
    finalTitle = agent.title ?? finalTitle;
  }
  const context = input.includeContext && source ? await recentContext(source.ref) : "";
  const prompt = `${input.message}${context ? `\n\n--- 转交上下文（来自 ${sourceBotName} / ${sourceTitle}，仅供参考）---\n${context}\n--- 上下文结束 ---` : ""}`;
  if (input.sourceAgentId) await assertChatHistoryNotPurged(host, input.sourceBotId, input.sourceAgentId, localHostId(host.paseo) ?? "");
  const targetAgentId = targetRef && input.targetAgentId
    ? (await targetRef.send(prompt, { messageId: `bots-transfer-${randomUUID()}`, activeTurnBehavior: "steer" }), input.targetAgentId)
    : await startChat(host, relay, target, {
      prompt, title: finalTitle,
      beforeCreate: input.sourceAgentId
        ? () => assertChatHistoryNotPurged(host, input.sourceBotId, input.sourceAgentId!, localHostId(host.paseo) ?? "")
        : undefined,
      labels: {
        [TRANSFERRED_FROM_BOT_LABEL]: input.sourceBotId,
        ...(input.sourceAgentId ? { [TRANSFERRED_FROM_CHAT_LABEL]: input.sourceAgentId } : {}),
        ...(sourceTitle ? { [TRANSFERRED_FROM_TITLE_LABEL]: sourceTitle.slice(0, 120) } : {}),
      },
    });
  if (source && input.sourceAgentId) {
    const createdAt = new Date().toISOString();
    if (input.proposalId) {
      const data: TransferProposalCard = {
        proposalId: input.proposalId, sourceBotId: input.sourceBotId, sourceAgentId: input.sourceAgentId,
        targetBotId: target.id, targetName: target.name.slice(0, 200), targetTeamName: prior?.targetTeamName ?? null,
        createdAt: prior?.createdAt ?? createdAt,
        title: (input.title?.trim() || prior?.title || finalTitle).slice(0, 200),
        summary: input.message,
        includeContext: input.includeContext,
        status: "accepted",
        targetAgentId,
        targetTitle: finalTitle.slice(0, 200),
      };
      await writeDecision(host, data);
      await appendAccepted(source.ref, data);
    }
    try {
      await source.ref.timeline.append({ type: "plugin", id: `transfer:${targetAgentId}`, ...TRANSFER_CARD, data: {
        sourceBotId: input.sourceBotId, sourceAgentId: input.sourceAgentId, targetBotId: target.id, targetAgentId,
        targetName: target.name.slice(0, 200), targetTitle: finalTitle.slice(0, 200), summary: foldText(input.message, 300), createdAt,
      } });
    } catch (error) { console.warn("转交已完成，但来源留痕失败", error); }
  }
  return { targetBotId: target.id, agentId: targetAgentId, title: finalTitle };
}

export async function dismissTransferProposal(host: BotsHost, input: RpcInput<typeof transferProposalDismissRpc>) {
  return withProposalLock(`${input.sourceAgentId}:${input.proposalId}`, async () => {
    const { ref } = await sourceChat(host, input.sourceBotId, input.sourceAgentId);
    const prior = await readDecision(host, input.sourceAgentId, input.proposalId) ?? await readProposal(ref, input.proposalId);
    if (!prior || prior.proposalId !== input.proposalId || prior.sourceBotId !== input.sourceBotId || prior.sourceAgentId !== input.sourceAgentId) throw new Error("转交提案不存在或不属于当前会话。");
    if (prior.status !== "accepted") {
      const data: TransferProposalCard = { ...prior, status: "dismissed" };
      await writeDecision(host, data);
      await ref.timeline.append({ type: "plugin", id: `transfer-proposal:${input.proposalId}`, ...TRANSFER_PROPOSAL_CARD, data });
    }
    return { ok: true as const };
  });
}
