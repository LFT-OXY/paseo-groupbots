import type { ComposerAttachment } from "../shared/attachments";

// Paseo's timeline keeps only the text of user messages, so attachments sent
// from this app are remembered for the session, like Paseo's own composer does.
interface Sent {
  messageId: string;
  text: string;
  attachments: ComposerAttachment[];
  scopeKey?: string;
  /** 发送时刻所在 timeline 的 epoch；跨不同 epoch 绝不靠文本/时钟猜测绑定附件，必须凭明确 clientMessageId/messageId 关联。 */
  baseEpoch?: string | null;
  /** 发送时刻所在 timeline 的最大 seq；同 epoch 下历史行（seqStart <= baseMaxSeq）绝不认领新发送附件。 */
  baseMaxSeq?: number;
  claimed: boolean;
}

const sent: Sent[] = [];
/** 稳定绑定每条真实行 `(scopeKey, epoch, rowKey)` 到其认领的 Sent 记录，保证多次渲染结果恒定且每条发送记录仅能认领一次。 */
const claimedByRow = new Map<string, Sent>();

function claimKey(scopeKey: string | undefined, epoch: string | null | undefined, rowKey: string): string {
  return `${scopeKey ?? ""}::${epoch ?? ""}::${rowKey}`;
}

export interface SentWatermark {
  epoch?: string | null;
  baseMaxSeq?: number;
  createdAt?: number;
}

/**
 * 记住本地发送的每一条消息（含空附件 `[]`）及其发送水位（epoch + baseMaxSeq），
 * 避免历史同文行、落后 epoch 慢副本或跨 epoch 多端同文消息发生附件串显。
 */
export function rememberSent(
  messageId: string,
  text: string,
  attachments: ComposerAttachment[],
  scopeKey?: string,
  watermark?: SentWatermark,
): void {
  const existing = sent.find((entry) => entry.messageId === messageId);
  if (existing) {
    existing.text = text.trim();
    existing.attachments = [...attachments];
    if (scopeKey !== undefined) existing.scopeKey = scopeKey;
    if (watermark?.epoch !== undefined) existing.baseEpoch = watermark.epoch;
    if (watermark?.baseMaxSeq !== undefined) existing.baseMaxSeq = watermark.baseMaxSeq;
    return;
  }
  sent.push({
    messageId,
    text: text.trim(),
    attachments: [...attachments],
    scopeKey,
    baseEpoch: watermark?.epoch,
    baseMaxSeq: watermark?.baseMaxSeq,
    claimed: false,
  });
  if (sent.length > 100) sent.shift();
}

/**
 * 与乐观消息对账器共享同一配对结果：当某条真实行 `(scopeKey, epoch, rowKey)` 已被确认为 `messageId` 时，
 * 直接将其权威绑定到对应 Sent 记录，确保两模块配对完全一致。
 */
export function bindSentAttachmentRow(
  scopeKey: string | undefined,
  epoch: string | null | undefined,
  rowKey: string,
  messageId: string,
): boolean {
  const entry =
    (scopeKey ? sent.find((item) => item.scopeKey === scopeKey && item.messageId === messageId) : undefined) ??
    sent.find((item) => (!scopeKey || !item.scopeKey || item.scopeKey === scopeKey) && item.messageId === messageId);
  if (!entry) return false;
  entry.claimed = true;
  claimedByRow.set(claimKey(scopeKey, epoch, rowKey), entry);
  return true;
}

/** H3：新会话首条消息交接真实 chatId 时，将草稿 scope 下记录的附件同步迁移到目标会话 scope。 */
export function handoffSentAttachments(fromScopeKey: string, toScopeKey: string, messageId: string): boolean {
  if (!fromScopeKey || !toScopeKey || fromScopeKey === toScopeKey) return false;
  const entry = sent.find((item) => item.messageId === messageId && item.scopeKey === fromScopeKey);
  if (!entry) return false;
  entry.scopeKey = toScopeKey;
  return true;
}

/** 发送失败回滚时移除对应的已记忆附件及行绑定，防止失败记录残留或串显。 */
export function forgetSent(messageId: string): void {
  const index = sent.findIndex((entry) => entry.messageId === messageId);
  if (index >= 0) {
    const [removed] = sent.splice(index, 1);
    for (const [key, value] of claimedByRow.entries()) {
      if (value === removed) claimedByRow.delete(key);
    }
  }
}

/** 仅用于测试重置全局附件记忆表与行绑定。 */
export function clearSentAttachmentsForTests(): void {
  sent.length = 0;
  claimedByRow.clear();
}

/**
 * 查找某条用户消息的本地附件：
 * 1. 优先按统一对账器给出的 `matchedMessageId` 以及消息自带的 `messageId` / `clientMessageId` 精确匹配
 *    （精确 ID 关联跨 epoch、跨多端并发、跨主机时钟偏差均 100% 准确）；
 * 2. 若明确携带了未登记过的 `clientMessageId`，直接返回 `[]` 不按文本误配；
 * 3. 无精确 ID 匹配时，查 `(scopeKey, epoch, rowKey)` 稳定绑定；
 * 4. 文本兜底仅限**同一 epoch 且 seqStart > baseMaxSeq** 的遗留兼容场景；
 *    跨 epoch 且缺失 `clientMessageId` 时绝不靠文本或两端时钟猜测绑定附件，杜绝把附件错挂到他端或重放旧行。
 */
export function sentAttachments(
  item: {
    text: string;
    messageId?: string;
    clientMessageId?: string;
    matchedMessageId?: string;
    rowKey?: string;
    seqStart?: number;
    epoch?: string | null;
    timestamp?: number;
  },
  scopeKey?: string,
): ComposerAttachment[] {
  const ids = [item.matchedMessageId, item.messageId, item.clientMessageId].filter((id): id is string => Boolean(id));
  if (ids.length > 0) {
    const byId =
      (scopeKey ? sent.find((entry) => entry.scopeKey === scopeKey && ids.includes(entry.messageId)) : undefined) ??
      sent.find((entry) => (!scopeKey || !entry.scopeKey || entry.scopeKey === scopeKey) && ids.includes(entry.messageId));
    if (byId) {
      byId.claimed = true;
      if (item.rowKey) claimedByRow.set(claimKey(scopeKey, item.epoch, item.rowKey), byId);
      return byId.attachments;
    }
    // 明确携带 clientMessageId 但未在记忆表命中，说明来自其他端或已撤回，绝不按文本误配。
    if (item.clientMessageId) return [];
  }

  if (item.rowKey) {
    const bound = claimedByRow.get(claimKey(scopeKey, item.epoch, item.rowKey));
    if (bound) return bound.attachments;
  }

  const normalized = item.text.trim();
  if (!normalized) return [];

  const byText = sent.find((entry) => {
    if (entry.claimed) return false;
    if (entry.text !== normalized) return false;
    if (scopeKey ? entry.scopeKey !== scopeKey : Boolean(entry.scopeKey)) return false;
    // 跨不同 epoch 时严禁靠文本或时钟猜测认领附件，必须依赖明确的 clientMessageId/messageId 关联。
    if (entry.baseEpoch && item.epoch !== entry.baseEpoch) return false;
    if (item.seqStart !== undefined && entry.baseMaxSeq !== undefined && item.seqStart <= entry.baseMaxSeq) {
      return false;
    }
    return true;
  });
  if (!byText) return [];
  byText.claimed = true;
  if (item.rowKey) claimedByRow.set(claimKey(scopeKey, item.epoch, item.rowKey), byText);
  return byText.attachments;
}

export function newMessageId(): string {
  return "msg-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
