// Pure stream model: timeline entries → display rows → layout (gaps, turn
// footers, assistant padding). Mirrors Paseo's agent-stream/layout.ts,
// agent-stream/spacing.ts, agent-stream/turn-membership.ts and
// timeline/turn-time.ts. No React or React Native here, so it's unit tested.

import {
  deriveTaskActivities,
  extractTaskEntriesFromToolCall,
  isHiddenTaskTool,
  isHiddenToolCall,
  taskStatus,
  type TaskActivity,
  type TaskEntry,
  type ToolCallDetail,
  type ToolCallStatus,
} from "../../../shared/tools";
import type { ComposerAttachment } from "../../../shared/attachments";
import type { ChatDensity } from "../../../shared/bot";
import { ROUTINE_RUN_CARD, RoutineRunCardSchema, type RoutineRunCard } from "../../../shared/rpc";
import { PLUGIN_ID } from "../../../shared/version";
import { botToolName } from "../../../shared/bot-tools";
import { INTERACTION_CARD, InteractionSchema, interactionIdOf, interactionReplySummary, interactionSearchText, type Interaction } from "../../../shared/interaction";
import {
  HANDOFF_CARD,
  HandoffCardSchema,
  handoffSearchText,
  TRANSFER_CARD,
  TransferCardSchema,
  transferSearchText,
  TRANSFER_PROPOSAL_CARD,
  TransferProposalCardSchema,
  transferProposalSearchText,
  type HandoffCard,
  type TransferCard,
  type TransferProposalCard,
} from "../../../shared/handoff";
import { appSignIns } from "../../../shared/apps";
import { proposalIdOf } from "../../../shared/proposals";
import { extractToolSources } from "../../../shared/tool-results";
import { stripConversationContext } from "../composer/conversation-context";
import { segmentGenUiMessage } from "../../genui/inspect";

/** The fields of a projected timeline entry the stream reads. */
export interface StreamEntry {
  provider: string;
  item: { type: string; [key: string]: unknown };
  turnId?: string;
  timestamp: string;
  seqStart: number;
  seqEnd: number;
}

interface RowBase {
  /** Stable across streaming: the entry's first seq, or the tool call id. */
  key: string;
  seqStart?: number;
  turnId?: string;
  timestamp: number;
}

export type ThoughtStreamRow = RowBase & { kind: "thought"; text: string; loading: boolean };

export type TodoStreamRow = RowBase & { kind: "todo"; items: TaskEntry[]; activity: TaskActivity };

export type ToolStreamRow = RowBase & {
  kind: "tool";
  name: string;
  status: ToolCallStatus;
  error: unknown;
  detail: ToolCallDetail;
  metadata?: Record<string, unknown>;
};

export type StepStreamRow = ThoughtStreamRow | ToolStreamRow | TodoStreamRow;

export type GenUiStreamRow = RowBase & {
  kind: "genui";
  language: "ui" | "app";
  code: string;
  complete: boolean;
  /** 所属助手消息是否已完成流式输出（区分流中未闭合与终态未闭合）。 */
  messageComplete: boolean;
  fenceIndex: number;
  /** 源助手消息的规范行键（e{seqStart}），供书签与整轮页脚复用。 */
  sourceRowKey?: string;
  /** 源助手消息完整原始文本，供整轮复制与整条引用还原。 */
  sourceText?: string;
  /** 属于拆分消息的首段（唯一承载书签/搜索滚动锚点）。 */
  isFirstSegment?: boolean;
  /** 属于拆分消息的末段（唯一承载整条消息操作栏）。 */
  isLastSegment?: boolean;
};

export type StreamRow =
  | (RowBase & {
      kind: "user";
      text: string;
      contextAttached?: boolean;
      messageId?: string;
      clientMessageId?: string;
      cardReply?: string;
      optimisticStatus?: "sending" | "starting";
      optimisticAttachments?: ComposerAttachment[];
    })
  | (RowBase & {
      kind: "assistant";
      text: string;
      phase: "streaming" | "complete";
      sourceRowKey?: string;
      sourceText?: string;
      isFirstSegment?: boolean;
      isLastSegment?: boolean;
    })
  | GenUiStreamRow
  | ThoughtStreamRow
  | ToolStreamRow
  | (RowBase & { kind: "tool-group"; tools: ToolStreamRow[]; steps?: StepStreamRow[] })
  | (RowBase & { kind: "speak"; text: string })
  | TodoStreamRow
  | (RowBase & { kind: "notification"; level: "info" | "warning" | "error"; message: string })
  | (RowBase & { kind: "compaction"; status: "loading" | "completed"; trigger?: "auto" | "manual"; preTokens?: number })
  | (RowBase & { kind: "routine-run"; card: RoutineRunCard })
  | (RowBase & { kind: "interaction"; card: Interaction })
  | (RowBase & { kind: "handoff"; card: HandoffCard })
  | (RowBase & { kind: "transfer"; card: TransferCard })
  | (RowBase & { kind: "transfer-proposal"; card: TransferProposalCard });
export interface TurnFooterInfo {
  /** Key of the assistant row the footer belongs to. */
  key: string;
  /** The response's assistant text, for the copy button. */
  copy: string;
  completedAt: number | null;
  durationMs: number | null;
}

export interface StreamLayoutItem {
  row: StreamRow;
  gapBelow: number;
  /** Assistant rows drop their bottom padding when a footer follows. */
  compactBottom: boolean;
  footer: TurnFooterInfo | null;
}

export interface StreamLayout {
  items: StreamLayoutItem[];
  /** Footer of the latest response, rendered after the list when no turn is running. */
  auxiliaryFooter: TurnFooterInfo | null;
}

const EMPTY: never[] = [];

function toTime(timestamp: string): number {
  const value = Date.parse(timestamp);
  return Number.isFinite(value) ? value : 0;
}

function toolStatus(value: unknown): ToolCallStatus {
  return value === "running" || value === "failed" || value === "canceled" ? value : "completed";
}

// ---------------------------------------------------------------- rows

/**
 * One row per visible timeline item. Tool calls hidden by Paseo (plan approval,
 * Claude's task tools) are dropped; task lists become per-change rows.
 */
export function buildRows(entries: readonly StreamEntry[], running: boolean, options?: { enableGenUi?: boolean }): StreamRow[] {
  const enableGenUi = Boolean(options?.enableGenUi);
  const rows: StreamRow[] = [];
  let lastTodo: Extract<StreamRow, { kind: "todo" }> | null = null;
  // Only our validated native records can provide a readable rendering of a
  // card reply. A copied JSON message or a stale/missing card stays plain text.
  const interactions = new Map<string, Interaction>();
  for (const { item } of entries) {
    if (item.type !== "plugin" || item.pluginId !== PLUGIN_ID || item.kind !== INTERACTION_CARD.kind || item.version !== INTERACTION_CARD.version) continue;
    const card = InteractionSchema.safeParse(item.data);
    if (card.success) interactions.set(`bots-card-${card.data.id}`, card.data);
  }

  const appendTodo = (entry: StreamEntry, items: TaskEntry[]) => {
    const timestamp = toTime(entry.timestamp);
    const activities = deriveTaskActivities(lastTodo?.items ?? EMPTY, items);
    if (activities.length === 0) {
      if (lastTodo) {
        lastTodo.items = items;
        lastTodo.timestamp = timestamp;
      }
      return;
    }
    const tail = rows[rows.length - 1];
    if (
      activities.length === 1 &&
      activities[0]!.type === "added" &&
      tail?.kind === "todo" &&
      tail.activity.type === "created" &&
      items.every((task) => taskStatus(task) === "pending")
    ) {
      tail.items = items;
      tail.activity = { type: "created", count: items.length };
      tail.timestamp = timestamp;
      lastTodo = tail;
      return;
    }
    activities.forEach((activity, index) => {
      const row: Extract<StreamRow, { kind: "todo" }> = { key: `${entry.seqStart}:todo:${index}`, kind: "todo", turnId: entry.turnId, timestamp, items, activity };
      rows.push(row);
      lastTodo = row;
    });
  };

  entries.forEach((entry, index) => {
    const item = entry.item;
    const base = { key: `e${entry.seqStart}`, seqStart: entry.seqStart, turnId: entry.turnId, timestamp: toTime(entry.timestamp) };
    const isLast = index === entries.length - 1;
    switch (item.type) {
      case "user_message": {
        const display = stripConversationContext(String(item.text ?? ""));
        const text = display.text;
        const messageIds = [item.messageId, item.clientMessageId].filter((id): id is string => typeof id === "string");
        const card = messageIds[0] ? interactions.get(messageIds[0]) : undefined;
        const cardReply = card ? interactionReplySummary(card, text, messageIds) : null;
        const optimisticStatus = item.optimisticStatus === "sending" || item.optimisticStatus === "starting" ? item.optimisticStatus : undefined;
        const optimisticAttachments =
          optimisticStatus && Array.isArray(item.optimisticAttachments)
            ? (item.optimisticAttachments as ComposerAttachment[])
            : undefined;
        const key = optimisticStatus && typeof item.messageId === "string" ? `optimistic:${item.messageId}` : base.key;
        rows.push({
          ...base,
          key,
          kind: "user",
          text,
          ...(display.attached ? { contextAttached: true } : {}),
          ...(cardReply === null ? {} : { cardReply }),
          ...(typeof item.messageId === "string" ? { messageId: item.messageId } : {}),
          ...(typeof item.clientMessageId === "string" ? { clientMessageId: item.clientMessageId } : {}),
          ...(optimisticStatus ? { optimisticStatus } : {}),
          ...(optimisticAttachments !== undefined ? { optimisticAttachments } : {}),
        });
        break;
      }
      case "assistant_message": {
        const text = String(item.text ?? "");
        const phase: "streaming" | "complete" = running && isLast ? "streaming" : "complete";
        const messageComplete = phase === "complete";
        if (!enableGenUi) {
          rows.push({ ...base, kind: "assistant", text, phase });
          break;
        }
        const segments = segmentGenUiMessage(text, phase);
        if (segments.length === 0 || (segments.length === 1 && segments[0]!.kind === "text")) {
          rows.push({ ...base, kind: "assistant", text, phase });
          break;
        }
        let textIndex = 0;
        const emitted: (Extract<StreamRow, { kind: "assistant" }> | GenUiStreamRow)[] = [];
        for (const segment of segments) {
          if (segment.kind === "text") {
            if (!segment.text.trim()) continue;
            emitted.push({
              ...base,
              key: `${base.key}:t${textIndex++}`,
              kind: "assistant",
              text: segment.text,
              phase,
              sourceRowKey: base.key,
              sourceText: text,
            });
          } else {
            emitted.push({
              ...base,
              key: `${base.key}:g${segment.fenceIndex}`,
              kind: "genui",
              language: segment.language,
              code: segment.code,
              complete: segment.complete,
              messageComplete,
              fenceIndex: segment.fenceIndex,
              sourceRowKey: base.key,
              sourceText: text,
            });
          }
        }
        emitted.forEach((segRow, segIdx) => {
          segRow.isFirstSegment = segIdx === 0;
          segRow.isLastSegment = segIdx === emitted.length - 1;
          rows.push(segRow);
        });
        break;
      }
      case "reasoning": {
        const text = String(item.text ?? "");
        rows.push({ ...base, kind: "thought", text, loading: running && isLast });
        break;
      }
      case "tool_call": {
        const name = String(item.name ?? "");
        const status = toolStatus(item.status);
        // A rebuilt provider session can lose plugin rows. Keep the tool result
        // visible until its durable card has been restored.
        const cardId = interactionIdOf({ name, status, detail: item.detail, error: item.error });
        if (cardId && interactions.has(`bots-card-${cardId}`)) break;
        const detail = (item.detail ?? { type: "unknown", input: null, output: null }) as ToolCallDetail;
        if (isHiddenToolCall(name, status)) break;
        // H4：失败/进行中/含错误的隐藏任务工具（如 TaskCreate/TaskUpdate 失败）绝不静默丢弃，回退为常规 tool 行可见。
        if (isHiddenTaskTool(name, entry.provider) && status === "completed" && !item.error) break;
        // H4：仅已成功且无错误的任务工具转换为 todo 行；running/failed/canceled/含错的一律走常规 tool 行，绝不被吞入完成步骤组。
        if (status === "completed" && !item.error) {
          const tasks = extractTaskEntriesFromToolCall(name, detail.type === "unknown" ? detail.input : null);
          if (tasks) {
            appendTodo(entry, tasks);
            break;
          }
        }
        const key = typeof item.callId === "string" && item.callId ? `tool:${item.callId}` : base.key;
        if (name === "speak" && detail.type === "unknown" && typeof detail.input === "string" && detail.input.trim()) {
          rows.push({ ...base, key, kind: "speak", text: detail.input });
          break;
        }
        rows.push({
          ...base,
          key,
          kind: "tool",
          name,
          status,
          error: item.error ?? null,
          detail,
          ...(item.metadata && typeof item.metadata === "object" ? { metadata: item.metadata as Record<string, unknown> } : {}),
        });
        break;
      }
      case "todo": {
        const items = Array.isArray(item.items) ? (item.items as TaskEntry[]) : [];
        appendTodo(entry, items);
        break;
      }
      case "error":
        rows.push({ ...base, kind: "notification", level: "error", message: String(item.message ?? "") });
        break;
      case "notification": {
        const level = item.level === "warning" || item.level === "error" ? item.level : "info";
        rows.push({ ...base, kind: "notification", level, message: String(item.message ?? "") });
        break;
      }
      case "compaction":
        rows.push({
          ...base,
          kind: "compaction",
          status: item.status === "loading" ? "loading" : "completed",
          ...(item.trigger === "auto" || item.trigger === "manual" ? { trigger: item.trigger } : {}),
          ...(typeof item.preTokens === "number" ? { preTokens: item.preTokens } : {}),
        });
        break;
      case "plugin": {
        if (enableGenUi && item.pluginId === "genui") {
          // 路径 B 严格 v1 Schema 校验：仅放行 version === 1 且载荷结构完全合法的条目。
          if (item.version !== 1) break;
          if (!item.data || typeof item.data !== "object" || Array.isArray(item.data)) break;
          const raw = item.data as Record<string, unknown>;
          if (item.kind === "genui-text") {
            if (typeof raw.text !== "string") break;
            if (raw.phase !== undefined && raw.phase !== "streaming" && raw.phase !== "complete") break;
            if (raw.text.trim()) {
              const phase: "streaming" | "complete" =
                raw.phase === "streaming" || raw.phase === "complete"
                  ? raw.phase
                  : running && isLast
                    ? "streaming"
                    : "complete";
              rows.push({
                ...base,
                key: `genui-text:${String(item.id ?? entry.seqStart)}`,
                kind: "assistant",
                text: raw.text,
                phase,
                sourceRowKey: base.key,
                sourceText: raw.text,
                isFirstSegment: true,
                isLastSegment: true,
              });
            }
            break;
          }
          if (item.kind === "genui-block") {
            const language = raw.language === "ui" || raw.language === "app" ? raw.language : null;
            const code = typeof raw.code === "string" ? raw.code : null;
            const complete = typeof raw.complete === "boolean" ? raw.complete : null;
            const fenceIndex =
              typeof raw.fenceIndex === "number" && Number.isInteger(raw.fenceIndex) && raw.fenceIndex >= 0
                ? raw.fenceIndex
                : null;
            if (language && code !== null && complete !== null && fenceIndex !== null) {
              rows.push({
                ...base,
                key: `genui-block:${String(item.id ?? `${entry.seqStart}:${fenceIndex}`)}`,
                kind: "genui",
                language,
                code,
                complete,
                messageComplete: !(running && isLast),
                fenceIndex,
                sourceRowKey: base.key,
                sourceText: complete ? `\`\`\`${language}\n${code}\n\`\`\`` : `\`\`\`${language}\n${code}`,
                isFirstSegment: true,
                isLastSegment: true,
              });
            }
            break;
          }
          break;
        }
        if (item.pluginId !== PLUGIN_ID) break;
        if (item.kind === HANDOFF_CARD.kind) {
          if (item.version !== HANDOFF_CARD.version) break;
          const card = HandoffCardSchema.safeParse(item.data);
          if (card.success) rows.push({ ...base, key: `handoff:${card.data.targetAgentId}`, kind: "handoff", card: card.data });
          break;
        }
        if (item.kind === TRANSFER_CARD.kind) {
          if (item.version !== TRANSFER_CARD.version) break;
          const card = TransferCardSchema.safeParse(item.data);
          if (card.success) rows.push({ ...base, key: `transfer:${card.data.targetAgentId}`, kind: "transfer", card: card.data });
          break;
        }
        if (item.kind === TRANSFER_PROPOSAL_CARD.kind) {
          if (item.version !== TRANSFER_PROPOSAL_CARD.version) break;
          const card = TransferProposalCardSchema.safeParse(item.data);
          if (card.success) rows.push({ ...base, key: `transfer-proposal:${card.data.proposalId}`, kind: "transfer-proposal", card: card.data });
          break;
        }
        if (item.kind === INTERACTION_CARD.kind) {
          if (item.version !== INTERACTION_CARD.version) break;
          const card = InteractionSchema.safeParse(item.data);
          if (card.success) rows.push({ ...base, key: `interaction:${card.data.id}`, kind: "interaction", card: card.data });
          break;
        }
        if (item.kind !== ROUTINE_RUN_CARD.kind) break;
        const card = RoutineRunCardSchema.safeParse(item.data);
        if (card.success) rows.push({ ...base, key: `plugin:${String(item.id ?? entry.seqStart)}`, kind: "routine-run", card: card.data });
        break;
      }
      default:
        break;
    }
  });
  // FlatList keys must be unique even if a provider reuses a call id.
  const seen = new Set<string>();
  for (const row of rows) {
    let key = row.key;
    for (let n = 1; seen.has(key); n++) key = `${row.key}#${n}`;
    row.key = key;
    seen.add(key);
  }
  return rows;
}

/** 仅在纯函数内将同一轮连续的已完成思考、成功普通工具及任务更新合并为摘要行；特殊卡片、进行中及失败项严格豁免。 */
function isGroupableStep(row: StreamRow): row is StepStreamRow {
  if (row.kind === "thought") return !row.loading;
  if (row.kind === "todo") return true;
  if (row.kind === "tool") {
    return (
      row.status === "completed" &&
      !row.error &&
      row.detail.type !== "plan" &&
      !proposalIdOf(row) &&
      !appSignIns(row).length &&
      !extractToolSources(row.detail, row.name).length
    );
  }
  return false;
}

export function groupToolRows(rows: readonly StreamRow[]): StreamRow[] {
  const grouped: StreamRow[] = [];
  let pending: StepStreamRow[] = [];
  const flush = () => {
    const tools = pending.filter((step): step is ToolStreamRow => step.kind === "tool");
    const hasNonTool = tools.length < pending.length;
    // 连续 >= 3 个步骤，或包含思考/任务与工具混合的 >= 2 个步骤时折叠；纯 2 个普通工具保持展开以兼容既有行为。
    if (pending.length >= 3 || (hasNonTool && pending.length >= 2 && tools.length >= 1)) {
      grouped.push({
        key: `steps:${pending[0]!.key}`,
        turnId: pending[0]!.turnId,
        timestamp: pending[pending.length - 1]!.timestamp,
        kind: "tool-group",
        tools,
        ...(hasNonTool ? { steps: pending } : {}),
      });
    } else {
      grouped.push(...pending);
    }
    pending = [];
  };
  for (const row of rows) {
    if (!isGroupableStep(row)) {
      flush();
      grouped.push(row);
      continue;
    }
    if (pending.length && pending[0]!.turnId !== row.turnId) flush();
    pending.push(row);
  }
  flush();
  return grouped;
}

// ---------------------------------------------------------------- turns

type Category = "user" | "assistant" | "tool" | "other";

function category(row: StreamRow | null | undefined): Category | null {
  if (!row) return null;
  switch (row.kind) {
    case "user":
      return "user";
    case "assistant":
    case "genui":
      return "assistant";
    case "tool":
    case "tool-group":
    case "thought":
    case "todo":
    case "speak":
      return "tool";
    default:
      return "other";
  }
}

/** turn-membership.ts continuesTurn: canonical turn ids first, else a user message starts a turn. */
/** Routine result cards arrive between turns and belong to none. */
const standsAlone = (row: StreamRow) =>
  row.kind === "routine-run" ||
  row.kind === "interaction" ||
  row.kind === "handoff" ||
  row.kind === "transfer" ||
  row.kind === "transfer-proposal";

function continuesTurn(previous: StreamRow | null, next: StreamRow | null): boolean {
  if (!previous || !next || standsAlone(previous) || standsAlone(next)) return false;
  if (previous.turnId !== undefined && next.turnId !== undefined) return previous.turnId === next.turnId;
  return next.kind !== "user";
}

function continuesResponse(previous: StreamRow | null, next: StreamRow | null): boolean {
  if (!previous || !next || standsAlone(previous) || standsAlone(next)) return false;
  return continuesTurn(previous, next) || next.kind !== "user";
}

function isResponseBoundary(previous: StreamRow | null, next: StreamRow | null): boolean {
  return previous !== null && next !== null && !continuesResponse(previous, next);
}

const DENSITY_GAPS: Record<ChatDensity, { userUser: number; userAssistant: number; toolTool: number; userTool: number; assistantTool: number; toolAssistant: number; other: number }> = {
  compact: { userUser: 2, userAssistant: 0, toolTool: 0, userTool: 10, assistantTool: 2, toolAssistant: 2, other: 10 },
  normal: { userUser: 4, userAssistant: 0, toolTool: 0, userTool: 16, assistantTool: 4, toolAssistant: 4, other: 16 },
  spacious: { userUser: 8, userAssistant: 4, toolTool: 2, userTool: 22, assistantTool: 8, toolAssistant: 8, other: 24 },
};

/** spacing.ts getGapBetweenStreamItems，并按全局排版密度缩放间距。 */
export function gapBetween(row: StreamRow | null, below: StreamRow | null, density: ChatDensity = "normal"): number {
  const a = category(row);
  const b = category(below);
  if (!a || !b) return 0;
  const scale = DENSITY_GAPS[density] ?? DENSITY_GAPS.normal;
  if (a === "user" && b === "user") return scale.userUser;
  if (a === "user" && b === "assistant") return scale.userAssistant;
  if (a === "tool" && b === "tool") return scale.toolTool;
  if (a === "user" && b === "tool") return scale.userTool;
  if (a === "assistant" && b === "tool") return scale.assistantTool;
  if (a === "tool" && b === "assistant") return scale.toolAssistant;
  return scale.other;
}

interface TurnTiming {
  completedAt: number;
  durationMs: number | null;
}

/** timeline/turn-time.ts deriveStreamTurnTiming, keyed by assistant row key. */
export function deriveTurnTiming(rows: readonly StreamRow[], running: boolean): Map<string, TurnTiming> {
  const timing = new Map<string, TurnTiming>();
  let userAt: number | null = null;
  let lastAt: number | null = null;
  let assistants: string[] = [];
  let previous: StreamRow | null = null;
  const flush = () => {
    if (lastAt === null || assistants.length === 0) return;
    const value = { completedAt: lastAt, durationMs: userAt !== null ? Math.max(0, lastAt - userAt) : null };
    for (const key of assistants) timing.set(key, value);
  };
  for (const row of rows) {
    if (previous === null || !continuesTurn(previous, row)) {
      flush();
      userAt = row.kind === "user" ? row.timestamp : null;
      lastAt = null;
      assistants = [];
    }
    lastAt = row.timestamp;
    if (row.kind === "assistant" || row.kind === "genui") assistants.push(row.key);
    previous = row;
  }
  if (!running) flush();
  return timing;
}

/** The newest assistant (or GenUI) row of the response that ends at `index`, walking back to its prompt. */
function latestAssistantInResponse(rows: readonly StreamRow[], index: number): number | null {
  let later: StreamRow | null = null;
  for (let i = index; i >= 0; i--) {
    const row = rows[i]!;
    if (later && !continuesResponse(row, later)) return null;
    if (row.kind === "assistant" || row.kind === "genui") return i;
    later = row;
  }
  return null;
}

/** strategy.ts collectAssistantResponseContent；支持拆分后的 GenUI 消息还原完整原文且不重复拼接。 */
function responseText(rows: readonly StreamRow[], index: number): string {
  const messages: string[] = [];
  const seenSources = new Set<string>();
  let later: StreamRow | null = null;
  for (let i = index; i >= 0; i--) {
    const row = rows[i]!;
    if (later && !continuesResponse(row, later)) break;
    if (row.kind === "assistant" || row.kind === "genui") {
      if (row.sourceRowKey && row.sourceText !== undefined) {
        if (!seenSources.has(row.sourceRowKey)) {
          seenSources.add(row.sourceRowKey);
          messages.push(row.sourceText);
        }
      } else if (row.kind === "assistant") {
        messages.push(row.text);
      } else {
        messages.push(`\`\`\`${row.language}\n${row.code}\n\`\`\``);
      }
    }
    later = row;
  }
  return messages.reverse().join("\n\n");
}

function footerFor(rows: readonly StreamRow[], assistantIndex: number, timing: Map<string, TurnTiming>): TurnFooterInfo {
  const row = rows[assistantIndex]!;
  const time = timing.get(row.key);
  return { key: row.key, copy: responseText(rows, assistantIndex), completedAt: time?.completedAt ?? null, durationMs: time?.durationMs ?? null };
}

/** layout.ts layoutStream for a forward (oldest-first) list. */
export function layoutStream(rows: readonly StreamRow[], running: boolean, options?: { density?: ChatDensity }): StreamLayout {
  const density = options?.density ?? "normal";
  const timing = deriveTurnTiming(rows, running);
  let auxiliaryFooter: TurnFooterInfo | null = null;
  if (!running && rows.length > 0) {
    const assistant = latestAssistantInResponse(rows, rows.length - 1);
    if (assistant !== null) auxiliaryFooter = footerFor(rows, assistant, timing);
  }
  const hasAuxiliaryFooter = running || auxiliaryFooter !== null;
  const items = rows.map((row, index): StreamLayoutItem => {
    const below = rows[index + 1] ?? null;
    let footer: TurnFooterInfo | null = null;
    if (row.kind !== "user" && isResponseBoundary(row, below)) {
      const assistant = latestAssistantInResponse(rows, index);
      if (assistant !== null && rows[assistant]!.key !== auxiliaryFooter?.key) footer = footerFor(rows, assistant, timing);
    }
    const compactBottom = row.kind === "assistant" && (footer !== null || (hasAuxiliaryFooter && below === null));
    return { row, gapBelow: footer ? 0 : gapBetween(row, below, density), compactBottom, footer };
  });
  return { items, auxiliaryFooter };
}

// ---------------------------------------------------------------- identity

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

function shallowEqual(a: object, b: object): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => sameValue(left[key], right[key]));
}

function sameFooter(a: TurnFooterInfo | null, b: TurnFooterInfo | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.key === b.key && a.copy === b.copy && a.completedAt === b.completedAt && a.durationMs === b.durationMs;
}

/**
 * Keeps the previous object for every row and layout item whose content didn't
 * change, so memoised rows skip rendering while another row streams.
 */
export function retainLayout(previous: StreamLayout | null, next: StreamLayout): StreamLayout {
  if (!previous) return next;
  const byKey = new Map(previous.items.map((item) => [item.row.key, item]));
  let changed = previous.items.length !== next.items.length;
  const items = next.items.map((item, index) => {
    const old = byKey.get(item.row.key);
    if (!old) {
      changed = true;
      return item;
    }
    const row = old.row === item.row || (old.row.kind === item.row.kind && shallowEqual(old.row, item.row)) ? old.row : item.row;
    const same = row === old.row && old.gapBelow === item.gapBelow && old.compactBottom === item.compactBottom && sameFooter(old.footer, item.footer);
    const kept = same ? old : { ...item, row };
    if (kept !== previous.items[index]) changed = true;
    return kept;
  });
  const auxiliaryFooter = sameFooter(previous.auxiliaryFooter, next.auxiliaryFooter) ? previous.auxiliaryFooter : next.auxiliaryFooter;
  if (!changed && auxiliaryFooter === previous.auxiliaryFooter) return previous;
  return { items: changed ? items : previous.items, auxiliaryFooter };
}

/** Web treats programmatic scrolling as a drag, so dismissing there blurs a composing input. */
export function chatKeyboardDismissMode(platform: "ios" | "android" | "web"): "none" | "on-drag" | "interactive" {
  if (platform === "web") return "none";
  return platform === "ios" ? "interactive" : "on-drag";
}

// ---------------------------------------------------------------- timeline merge

export interface MergeableEntry {
  seqStart: number;
  seqEnd: number;
  sourceSeqRanges?: readonly { startSeq: number; endSeq: number }[];
}

function sameEntry(a: MergeableEntry, b: MergeableEntry): boolean {
  if (a.seqStart !== b.seqStart || a.seqEnd !== b.seqEnd) return false;
  return JSON.stringify(a.sourceSeqRanges ?? null) === JSON.stringify(b.sourceSeqRanges ?? null);
}

/**
 * Merges a fetched page into the entries we hold, by the projected entry's
 * first seq: a re-sent entry (a message still streaming, a tool that finished)
 * replaces the old one, unchanged ones keep their identity.
 */
/** Rows whose text contains `needle` (lower-case), by index: what the user and the bot wrote. */
export function findRows(items: readonly StreamLayoutItem[], needle: string): number[] {
  if (!needle) return [];
  return items.flatMap((item, index) => {
    const row = item.row;
    const text =
      row.kind === "user"
        ? `${row.text}\n${row.cardReply ?? ""}`
        : row.kind === "assistant" || row.kind === "speak"
          ? row.text
          : row.kind === "genui"
            ? row.code
            : row.kind === "interaction"
              ? interactionSearchText(row.card)
              : row.kind === "handoff"
                ? handoffSearchText(row.card)
                : row.kind === "transfer"
                  ? transferSearchText(row.card)
                  : row.kind === "transfer-proposal"
                    ? transferProposalSearchText(row.card)
                    : "";
    return text.toLowerCase().includes(needle) ? [index] : [];
  });
}

export interface FindMatchMeta {
  key: string;
  kind: StreamRow["kind"];
  messageId?: string;
  text?: string;
}

/**
 * 计算当前页内搜索高亮命中的索引与有效行键：
 * 当乐观消息回填为真实行（`optimistic:<id>` -> `e<seq>`）时，按消息身份与权威配对无缝迁移命中，
 * 不丢失当前 `position`。
 */
export function resolveFindMatch(
  items: readonly StreamLayoutItem[],
  matches: readonly number[],
  foundKey: string | null,
  foundMeta: FindMatchMeta | null,
  matchedMessageIds?: ReadonlyMap<string, string>,
): { position: number; resolvedKey: string | null } {
  if (!foundKey) return { position: -1, resolvedKey: null };
  const direct = matches.findIndex((index) => items[index]?.row.key === foundKey);
  if (direct >= 0) return { position: direct, resolvedKey: foundKey };
  if (!foundMeta || !foundKey.startsWith("optimistic:") || matches.length === 0) {
    return { position: -1, resolvedKey: foundKey };
  }
  if (foundMeta.messageId) {
    const byId = matches.findIndex((index) => {
      const row = items[index]?.row;
      if (!row || row.kind !== "user") return false;
      return (
        row.messageId === foundMeta.messageId ||
        row.clientMessageId === foundMeta.messageId ||
        matchedMessageIds?.get(row.key) === foundMeta.messageId
      );
    });
    if (byId >= 0) {
      return { position: byId, resolvedKey: items[matches[byId]!]!.row.key };
    }
  }
  if (foundMeta.text !== undefined) {
    const targetText = foundMeta.text.trim();
    for (let pos = matches.length - 1; pos >= 0; pos--) {
      const row = items[matches[pos]!]?.row;
      if (row && row.kind === "user" && !row.key.startsWith("optimistic:") && row.text.trim() === targetText) {
        return { position: pos, resolvedKey: row.key };
      }
    }
  }
  return { position: -1, resolvedKey: foundKey };
}

/** 检测某条未出现在可见流中的书签是否属于因关闭 GenUI 设置而被隐藏的 `pluginId === "genui"` 条目。 */
export function isBookmarkHiddenByGenUi(
  entries: readonly { seqStart: number; timestamp: string | number; item: { type: string; pluginId?: unknown; kind?: unknown } }[],
  bookmark: { rowKey: string; role: "user" | "assistant"; messageAt: number },
  enableGenUi: boolean,
): boolean {
  if (enableGenUi || bookmark.role !== "assistant") return false;
  return entries.some((entry) => {
    if (`e${entry.seqStart}` !== bookmark.rowKey) return false;
    if (entry.item.type !== "plugin" || entry.item.pluginId !== "genui") return false;
    const ts = typeof entry.timestamp === "number" ? entry.timestamp : Date.parse(entry.timestamp);
    const normalizedTs = Number.isFinite(ts) ? ts : 0;
    return normalizedTs === bookmark.messageAt;
  });
}

export function mergeEntries<T extends MergeableEntry>(current: readonly T[], incoming: readonly T[]): T[] {
  if (incoming.length === 0) return current as T[];
  const bySeq = new Map<number, T>();
  for (const entry of current) bySeq.set(entry.seqStart, entry);
  let changed = false;
  for (const entry of incoming) {
    const existing = bySeq.get(entry.seqStart);
    if (existing && sameEntry(existing, entry)) continue;
    bySeq.set(entry.seqStart, entry);
    changed = true;
  }
  if (!changed) return current as T[];
  return [...bySeq.values()].sort((a, b) => a.seqStart - b.seqStart);
}
