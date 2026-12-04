import { segmentGenUiMessage, type GenUiSegment } from "../genui/inspect";

export const GROUP_CONTENT_MAX_WIDTH = 980;
export const GROUP_BOTTOM_THRESHOLD = 80;

export interface GroupTurnAnchor {
  id: string;
  text: string;
  createdAt: string;
}

export function groupTurnAnchors(messages: readonly (GroupTurnAnchor & { kind: string })[]): GroupTurnAnchor[] {
  return messages.filter((message) => message.kind === "user").map(({ id, text, createdAt }) => ({ id, text, createdAt }));
}

export function activeGroupTurn(anchors: readonly GroupTurnAnchor[], positions: ReadonlyMap<string, number>, offset: number): string | null {
  let active = anchors[0]?.id ?? null;
  for (const anchor of anchors) {
    const top = positions.get(anchor.id);
    if (top !== undefined && top <= offset + 16) active = anchor.id;
  }
  return active;
}

export function groupNearBottom(offset: number, height: number, viewport: number): boolean {
  return height - offset - viewport <= GROUP_BOTTOM_THRESHOLD;
}

export function groupGenUiScope(hostId: string, roomId: string, messageId: string, segmentIndex: number): string {
  return JSON.stringify([hostId, roomId, messageId, segmentIndex]);
}

export function groupMessageSegments(text: string, pending: boolean, enabled: boolean): GenUiSegment[] {
  return enabled ? segmentGenUiMessage(text, pending ? "streaming" : "complete") : [{ kind: "text", text }];
}

/** 系统模板只解析完整成员槽；旧文本按完整 token 替换，并保护已解析名称。 */
export function groupSystemText(text: string, botsById: ReadonlyMap<string, { name: string }>): string {
  const names = new Set([...botsById.values()].map((bot) => bot.name).filter(Boolean));
  const memberText = (value: string) => names.has(value) ? value : botsById.get(value)?.name ?? value;
  const template = /^(主控人已切换为 |已休眠 |已唤醒 |已移除 |已邀请 )(.+?)(，前文摘要将在首次响应时同步)?$/.exec(text);
  if (template) {
    const [, prefix, member, suffix = ""] = template;
    return prefix + memberText(member!) + suffix;
  }

  const tokens = [...new Set([...names, ...botsById.keys()])].filter(Boolean).sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return text;
  const alternatives = tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const separator = "[\\s，,。；;：:/、()\\[\\]{}!?！？]";
  return text.replace(new RegExp(`(^|${separator}|^邀请)(${alternatives})(?=$|${separator})`, "g"),
    (_match, prefix: string, token: string) => prefix + memberText(token));
}

export function groupMemberActions(readOnly: boolean, isPrimary: boolean, canRemove: boolean): { setPrimary: boolean; remove: boolean } {
  return { setPrimary: !readOnly && !isPrimary, remove: !readOnly && canRemove };
}
