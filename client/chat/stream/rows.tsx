import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import type { ComposerAttachment } from "../../../shared/attachments";
import { capMessageForRender, formatDuration, formatMessageTimestamp, utf8ByteLength } from "../../../shared/markdown";
import { appSignIns } from "../../../shared/apps";
import { proposalIdOf } from "../../../shared/proposals";
import { buildToolCallPresentation, type TaskActivity, type TaskEntry, type ToolCallDetail, type ToolCallStatus } from "../../../shared/tools";
import { AttachmentPill } from "../../AttachmentPill";
import { Markdown } from "../../Markdown";
import { CONTENT_MAX_WIDTH, nativeTokens } from "../../native";
import { canSpeak } from "../../speech";
import { canRenderWebIframe, hasWebTextSelection, mountSandboxedAppIframe, prefersReducedMotion, scrollIntoView } from "../../web";
import { content, contentLine, ui } from "../../typography";
import { ToolCallDetailsContent } from "./details";
import { useRevealedText } from "./reveal";
import type { StreamRow, TurnFooterInfo } from "./model";
import { PlanCard } from "./PlanCard";
import { ConnectCard } from "./ConnectCard";
import { ProposalCard } from "./ProposalCard";
import { RoutineRunCard } from "./RoutineRunCard";
import { InteractionCard } from "./InteractionCard";
import { HandoffCard } from "./HandoffCard";
import { TransferCard } from "./TransferCard";
import { TransferProposalCard } from "./TransferProposalCard";
import { extractToolSources } from "../../../shared/tool-results";
import { SourceCards } from "./SourceCards";
import { GenUiBlock } from "../../genui";
import { CopyButton, ExpandableBadge, isWeb, MessageAction, shimmerDuration, SpeakButton, Spinner, useShimmer } from "./ui";
import { useI18n } from "../../i18n";

type Colors = PluginTheme["colors"];
type ImageAttachment = Extract<ComposerAttachment, { kind: "image" }>;

/** Paseo's STREAM_METADATA_FONT_SIZE: timestamps, durations and the live timer are a fixed 13. */
const METADATA_SIZE = 13;
const TIMESTAMP_REVEAL_MS = 3000;

export interface RowContext {
  colors: Colors;
  /** Phone-sized layout: details open in a sheet, controls stay visible. */
  compact: boolean;
  platform: "ios" | "android" | "web";
  hostKey?: string;
  cwd?: string;
  attachmentsFor(row: Extract<StreamRow, { kind: "user" }>): ComposerAttachment[];
  /** Opens another chat of the same bot (a routine run's own chat). */
  openChat?(agentId: string): void;
  openBotChat?(botId: string, agentId: string): void;
  agentId: string | null;
  /** Set for bots on this host. */
  botId: string | null;
  /** The bot's device voice for reading turns aloud; undefined hides the button. */
  voice?: string | null;
  /** The row of the current find match. */
  highlightKey?: string | null;
  useDraft?(text: string): void;
  sendPrompt?(text: string): Promise<void>;
  openInPaseo?(): void;
  quoteMessage?(row: Extract<StreamRow, { kind: "user" | "assistant" | "genui" }>): void;
  bookmarkMessage?(row: Extract<StreamRow, { kind: "user" | "assistant" | "genui" }>, saved: boolean): void;
  bookmarkedRows?: ReadonlySet<string>;
}

/** One stream item, laid out like Paseo's StreamItemWrapper (820 wide, 8 inset). */
export function RowFrame({ gapBelow, highlight, scrollTarget = true, children }: { gapBelow: number; /** Background of the current find match, which scrolls into view. */ highlight?: string; /** 仅多段拆分消息首段触发 scrollIntoView，避免多段并发争抢滚动。 */ scrollTarget?: boolean; children: ReactNode }) {
  const ref = useRef<View>(null);
  useEffect(() => {
    if (highlight && scrollTarget) scrollIntoView(ref.current);
  }, [highlight, scrollTarget]);
  return (
    <View ref={ref} style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, alignSelf: "center", paddingHorizontal: 8, marginBottom: gapBelow, ...(highlight ? { backgroundColor: highlight, borderRadius: 8 } : {}) }}>
      {children}
    </View>
  );
}

export function RowContent({ row, context, compactBottom }: { row: StreamRow; context: RowContext; compactBottom: boolean }) {
  const { colors } = context;
  switch (row.kind) {
    case "user":
      return (
        <UserMessage
          colors={colors}
          compact={context.compact}
          text={row.text}
          cardReply={row.cardReply}
          contextAttached={row.contextAttached}
          optimisticStatus={row.optimisticStatus}
          timestamp={row.timestamp}
          attachments={context.attachmentsFor(row)}
          actions={<MessageActions row={row} context={context} />}
        />
      );
    case "assistant":
      return (
        <AssistantMessage
          colors={colors}
          rowKey={row.key}
          text={row.text}
          phase={row.phase}
          compactBottom={compactBottom}
          actions={row.phase === "complete" && (row.isLastSegment ?? true) ? <MessageActions row={row} context={context} /> : null}
        />
      );
    case "genui":
      return (
        <View>
          <GenUiBlock
            colors={colors}
            language={row.language}
            code={row.code}
            complete={row.complete}
            messageComplete={row.messageComplete}
            stateKey={`${context.agentId ?? "new"}:${row.key}`}
            hostKey={context.hostKey}
            agentId={context.agentId}
            compact={context.compact}
            platform={context.platform}
            onSend={context.sendPrompt}
            onQueue={context.useDraft}
            onOpenInPaseo={context.openInPaseo}
            canRenderAppIframe={canRenderWebIframe()}
            mountAppIframe={mountSandboxedAppIframe}
          />
          {row.messageComplete && (row.isLastSegment ?? true) ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6 }}>
              <MessageActions row={row} context={context} />
            </View>
          ) : null}
        </View>
      );
    case "thought":
      return <ThoughtRow colors={colors} text={row.text} loading={row.loading} />;
    case "tool": {
      const proposalId = proposalIdOf(row);
      if (proposalId) return <ProposalCard colors={colors} compact={context.compact} proposalId={proposalId} />;
      const signIns = appSignIns(row);
      if (signIns.length) return <>{signIns.map((signIn) => <ConnectCard key={signIn.url} colors={colors} signIn={signIn} since={row.timestamp} agentId={context.agentId} botId={context.botId} />)}</>;
      return <ToolCallRow colors={colors} compact={context.compact} cwd={context.cwd} name={row.name} status={row.status} error={row.error} detail={row.detail} metadata={row.metadata} />;
    }
    case "speak":
      return <SpeakMessage colors={colors} text={row.text} />;
    case "tool-group":
      return <ToolActivityGroup row={row} context={context} />;
    case "todo":
      return <TodoListCard colors={colors} items={row.items} activity={row.activity} />;
    case "notification":
      return <Notification colors={colors} level={row.level} message={row.message} />;
    case "compaction":
      return <CompactionMarker colors={colors} status={row.status} trigger={row.trigger} preTokens={row.preTokens} />;
    case "routine-run":
      return <RoutineRunCard colors={colors} card={row.card} onOpenChat={context.openChat} />;
    case "interaction":
      return <InteractionCard colors={colors} compact={context.compact} initial={row.card} onUseDraft={context.useDraft} />;
    case "handoff":
      return <HandoffCard colors={colors} compact={context.compact} card={row.card} onOpenChat={context.openBotChat} />;
    case "transfer":
      return <TransferCard colors={colors} card={row.card} onOpenChat={context.openBotChat} />;
    case "transfer-proposal":
      return <TransferProposalCard colors={colors} compact={context.compact} card={row.card} onOpenChat={context.openBotChat} />;
  }
}

function MessageActions({ row, context }: { row: Extract<StreamRow, { kind: "user" | "assistant" | "genui" }>; context: RowContext }) {
  const { bi } = useI18n();
  const bookmarkKey = row.kind === "assistant" || row.kind === "genui" ? (row.sourceRowKey ?? row.key) : row.key;
  const saved = context.bookmarkedRows?.has(bookmarkKey) ?? false;
  const quotableText = row.kind === "user" ? row.text : (row.sourceText ?? (row.kind === "assistant" ? row.text : row.code));
  return <>
    {context.quoteMessage && quotableText.trim() ? <MessageAction colors={context.colors} icon="Reply" label={bi("Quote in reply", "引用回复")} onPress={() => context.quoteMessage?.(row)} /> : null}
    {context.bookmarkMessage ? <MessageAction colors={context.colors} icon={saved ? "BookmarkCheck" : "Bookmark"} label={saved ? bi("Remove bookmark", "取消收藏") : bi("Save message", "收藏消息")} active={saved} onPress={() => context.bookmarkMessage?.(row, !saved)} /> : null}
  </>;
}

// ---------------------------------------------------------------- user

const HOVER_LEAVE_DELAY_MS = 80;
const USER_COLLAPSE_THRESHOLD_LINES = 9;
const USER_COLLAPSED_LINES = 6;
/** 仅在容器宽度显著增大超过该阈值（px）时才允许折叠态长消息触发全量重测，杜绝变窄或滚动条 15px 抖动引发死循环。 */
export const USER_REMEASURE_WIDTH_INCREASE_PX = 24;
/** 折叠态长消息宽度重测的最小冷却间隔（ms）。 */
export const USER_REMEASURE_COOLDOWN_MS = 150;

/**
 * 决策折叠态用户消息在宽度变化时是否应触发重测：
 * - 容器变窄（width < prevWidth）绝不触发重测（折叠消息变窄只会折成更多行，不可能低于阈值），但更新基线宽度；
 * - 宽度增量未超过阈值（<= 24px，例如滚动条切换）不触发重测，且保持原基线宽度以便累计拉宽后生效；
 * - 仅当宽度显著增大且处于折叠态、无进行中重测、超过冷却期时才触发重测。
 */
export function evaluateCollapsedWidthRemeasure(input: {
  prevWidth: number | null;
  width: number;
  collapsed: boolean;
  remeasuring: boolean;
  lastRemeasuredAt: number;
  now: number;
}): { shouldRemeasure: boolean; nextWidth: number | null; nextRemeasuredAt: number; cooldownRemainingMs: number } {
  const { prevWidth, width, collapsed, remeasuring, lastRemeasuredAt, now } = input;
  if (width <= 0) {
    return { shouldRemeasure: false, nextWidth: prevWidth, nextRemeasuredAt: lastRemeasuredAt, cooldownRemainingMs: 0 };
  }
  if (prevWidth === null) {
    return { shouldRemeasure: false, nextWidth: width, nextRemeasuredAt: lastRemeasuredAt, cooldownRemainingMs: 0 };
  }
  if (width < prevWidth) {
    return { shouldRemeasure: false, nextWidth: width, nextRemeasuredAt: lastRemeasuredAt, cooldownRemainingMs: 0 };
  }
  if (width <= prevWidth + USER_REMEASURE_WIDTH_INCREASE_PX) {
    return { shouldRemeasure: false, nextWidth: prevWidth, nextRemeasuredAt: lastRemeasuredAt, cooldownRemainingMs: 0 };
  }
  if (!collapsed) {
    return { shouldRemeasure: false, nextWidth: width, nextRemeasuredAt: lastRemeasuredAt, cooldownRemainingMs: 0 };
  }
  if (remeasuring) {
    return { shouldRemeasure: false, nextWidth: prevWidth, nextRemeasuredAt: lastRemeasuredAt, cooldownRemainingMs: 0 };
  }
  const elapsed = now - lastRemeasuredAt;
  if (elapsed < USER_REMEASURE_COOLDOWN_MS) {
    return {
      shouldRemeasure: false,
      nextWidth: prevWidth,
      nextRemeasuredAt: lastRemeasuredAt,
      cooldownRemainingMs: USER_REMEASURE_COOLDOWN_MS - elapsed,
    };
  }
  return { shouldRemeasure: true, nextWidth: width, nextRemeasuredAt: now, cooldownRemainingMs: 0 };
}

const UserMessage = memo(function UserMessage({
  colors,
  compact,
  text,
  cardReply,
  contextAttached,
  optimisticStatus,
  timestamp,
  attachments,
  actions,
}: {
  colors: Colors;
  compact: boolean;
  text: string;
  cardReply?: string;
  contextAttached?: boolean;
  optimisticStatus?: "sending" | "starting";
  timestamp: number;
  attachments: ComposerAttachment[];
  actions?: ReactNode;
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [remeasuring, setRemeasuring] = useState(false);
  const lastMeasuredWidth = useRef<number | null>(null);
  const latestObservedWidth = useRef<number | null>(null);
  const lastRemeasuredAt = useRef<number>(0);
  const pendingRemeasureTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearPendingRemeasure = useCallback(() => {
    if (pendingRemeasureTimer.current !== null) {
      clearTimeout(pendingRemeasureTimer.current);
      pendingRemeasureTimer.current = null;
    }
  }, []);
  const hasText = text.trim().length > 0;
  const displayText = cardReply && !showOriginal ? cardReply : text;
  const canCollapse = hasText && (!cardReply || showOriginal);
  const [exceedsThreshold, setExceedsThreshold] = useState(() => displayText.split("\n").length > USER_COLLAPSE_THRESHOLD_LINES);

  useEffect(() => {
    clearPendingRemeasure();
    setExceedsThreshold(displayText.split("\n").length > USER_COLLAPSE_THRESHOLD_LINES);
    setRemeasuring(false);
    lastMeasuredWidth.current = null;
    latestObservedWidth.current = null;
    lastRemeasuredAt.current = 0;
  }, [displayText, clearPendingRemeasure]);

  useEffect(() => clearPendingRemeasure, [clearPendingRemeasure]);

  const collapsible = canCollapse && exceedsThreshold;
  const collapsed = collapsible && !expanded;
  const effectivelyCollapsed = collapsed && !remeasuring;
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const remeasuringRef = useRef(remeasuring);
  remeasuringRef.current = remeasuring;
  const images = attachments.filter((attachment): attachment is ImageAttachment => attachment.kind === "image");
  const files = attachments.filter((attachment) => attachment.kind !== "image");
  const showTrailing = compact || !isWeb || hovered || focusWithin || Boolean(optimisticStatus);
  const getText = useCallback(() => text, [text]);
  const tokens = nativeTokens(colors);
  const bubbleMaxWidth = !compact && isWeb ? ("max(60%, min(100%, 360px))" as unknown as number) : "85%";

  const onMeasureTextLayout = (event: { nativeEvent: { lines: unknown[] } }) => {
    if (!canCollapse) return;
    if (effectivelyCollapsed) return;
    const over = event.nativeEvent.lines.length > USER_COLLAPSE_THRESHOLD_LINES;
    setExceedsThreshold(over);
    if (remeasuring) setRemeasuring(false);
  };

  const onMeasureBoxLayout = (event: LayoutChangeEvent) => {
    if (!isWeb || !canCollapse) return;
    const width = Math.round(event.nativeEvent.layout.width);
    const height = event.nativeEvent.layout.height;
    const prevObserved = latestObservedWidth.current;
    if (width > 0) {
      latestObservedWidth.current = width;
    }
    const prevWidth = lastMeasuredWidth.current;
    // 只要相对最近一次实际布局宽度（或基线宽度）发生变窄：
    // 立即取消任何挂起的拉宽补测，同步基线宽度为当前较窄宽度，绝不允许本次缩窄事件触发或重新排队可见全文重测。
    const isNarrowing = width > 0 && ((prevObserved !== null && width < prevObserved) || (prevWidth !== null && width < prevWidth));
    if (isNarrowing) {
      clearPendingRemeasure();
      lastMeasuredWidth.current = width;
      if (effectivelyCollapsed) return;
      const thresholdHeight = contentLine() * USER_COLLAPSE_THRESHOLD_LINES + 4;
      const over = height > thresholdHeight;
      setExceedsThreshold(over);
      if (remeasuring) setRemeasuring(false);
      return;
    }
    const decision = evaluateCollapsedWidthRemeasure({
      prevWidth,
      width,
      collapsed,
      remeasuring,
      lastRemeasuredAt: lastRemeasuredAt.current,
      now: Date.now(),
    });
    lastMeasuredWidth.current = decision.nextWidth;
    lastRemeasuredAt.current = decision.nextRemeasuredAt;
    if (decision.shouldRemeasure) {
      clearPendingRemeasure();
      setRemeasuring(true);
      return;
    }
    // 若显著拉宽命中冷却期，安排冷却到期后按最新实际宽度重新判断，既避免快速拖拽停止后一直折叠，也不在缩窄回退时误展开。
    if (decision.cooldownRemainingMs > 0) {
      if (pendingRemeasureTimer.current === null) {
        pendingRemeasureTimer.current = setTimeout(() => {
          pendingRemeasureTimer.current = null;
          const currentWidth = latestObservedWidth.current;
          if (currentWidth === null || !collapsedRef.current || remeasuringRef.current) return;
          const baseWidth = lastMeasuredWidth.current;
          if (baseWidth !== null && currentWidth <= baseWidth + USER_REMEASURE_WIDTH_INCREASE_PX) return;
          lastMeasuredWidth.current = currentWidth;
          lastRemeasuredAt.current = Date.now();
          setRemeasuring(true);
        }, decision.cooldownRemainingMs);
      }
      return;
    }
    if (effectivelyCollapsed) return;
    const thresholdHeight = contentLine() * USER_COLLAPSE_THRESHOLD_LINES + 4;
    const over = height > thresholdHeight;
    setExceedsThreshold(over);
    if (remeasuring) setRemeasuring(false);
  };
  const toggleCollapse = () => {
    if (!collapsible) return;
    if (isWeb && hasWebTextSelection()) return;
    setExpanded((value) => !value);
  };

  const statusText = optimisticStatus === "starting" ? t("chat.starting") : optimisticStatus === "sending" ? t("chat.sending") : null;

  return (
    <View style={{ flexDirection: "row", justifyContent: "flex-end", ...(isWeb ? ({ userSelect: "text" } as object) : {}) }}>
      <HoverArea onHover={setHovered} onFocusWithin={setFocusWithin} style={{ alignItems: "flex-end", maxWidth: bubbleMaxWidth, cursor: "auto" }}>
        {images.length > 0 || files.length > 0 ? (
          <View style={{ alignItems: "flex-end", gap: 6, marginBottom: hasText || cardReply ? 6 : 0, maxWidth: "100%" }}>
            {images.length > 0 ? (
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                {/* AttachmentPill 内部已自带单层 Pressable 与图片预览 Lightbox，严禁外层再嵌套 Pressable。 */}
                {images.map((image) => (
                  <AttachmentPill key={image.id} colors={colors} attachment={image} />
                ))}
              </View>
            ) : null}
            {files.length > 0 ? (
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                {files.map((file) => (
                  <AttachmentPill key={file.id} colors={colors} attachment={file} />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {hasText || cardReply ? (
          <View
            style={{
              backgroundColor: tokens.surface3,
              borderRadius: 16,
              borderTopRightRadius: 4,
              paddingHorizontal: 14,
              paddingVertical: 10,
              minWidth: 0,
              maxWidth: "100%",
              flexShrink: 1,
              overflow: "hidden",
            }}
          >
            <View style={{ position: "relative" }} onLayout={onMeasureBoxLayout}>
              <Pressable disabled={!collapsible} onPress={toggleCollapse} style={isWeb ? ({ cursor: collapsible ? "pointer" : "text" } as object) : undefined}>
                <Text
                  selectable
                  numberOfLines={effectivelyCollapsed ? USER_COLLAPSED_LINES : undefined}
                  onTextLayout={onMeasureTextLayout}
                  style={{
                    color: colors.foreground,
                    fontSize: content(),
                    lineHeight: contentLine(),
                    ...(isWeb ? ({ overflowWrap: "anywhere" } as object) : {}),
                  }}
                >
                  {displayText}
                </Text>
              </Pressable>
              {effectivelyCollapsed ? (
                <View
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: 0,
                    height: 28,
                    ...(isWeb
                      ? ({ backgroundImage: `linear-gradient(to bottom, transparent, ${tokens.surface3})` } as object)
                      : { backgroundColor: tokens.surface3, opacity: 0.72 }),
                  }}
                />
              ) : null}
            </View>
            {collapsible ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={expanded ? t("chat.collapseMessage") : t("chat.expandMessage")}
                accessibilityState={{ expanded }}
                onPress={toggleCollapse}
                style={{ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, paddingTop: 6 }}
              >
                <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={13} color={colors.foregroundMuted} />
                <Text style={{ color: colors.foregroundMuted, fontSize: ui(12), fontWeight: "500" }}>
                  {expanded ? t("chat.collapseMessage") : t("chat.expandMessage")}
                </Text>
              </Pressable>
            ) : null}
            {cardReply ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={showOriginal ? "Show readable answer" : "Show original response"}
                accessibilityState={{ expanded: showOriginal }}
                aria-expanded={showOriginal}
                onPress={() => setShowOriginal((value) => !value)}
                style={{ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 5, paddingTop: 10, minHeight: 32 }}
              >
                <Icon name={showOriginal ? "ChevronUp" : "Code"} size={13} color={colors.foregroundMuted} />
                <Text style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>
                  {showOriginal ? "Show readable answer" : "Show original response"}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {contextAttached ? <Text style={{ fontSize: ui(10), color: colors.foregroundMuted, marginTop: 4 }}>{t("chat.contextBar.attachedBadge")}</Text> : null}
        {hasText || actions || statusText ? (
          // 用 paddingTop 桥接气泡与操作栏，避免热区断层；不切换 pointerEvents 彻底杜绝闪烁死循环。
          <View
            style={{
              alignSelf: "flex-end",
              flexDirection: "row",
              alignItems: "center",
              minHeight: 32,
              paddingTop: 8,
              gap: 8,
              opacity: showTrailing ? 1 : 0,
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: METADATA_SIZE }}>
              {statusText ?? formatMessageTimestamp(new Date(timestamp))}
            </Text>
            {!optimisticStatus && hasText ? <CopyButton colors={colors} getContent={getText} label={t("chat.copyMessage")} style={{ alignSelf: "center", marginRight: -4 }} /> : null}
            {!optimisticStatus ? actions : null}
          </View>
        ) : null}
      </HoverArea>
    </View>
  );
});

/** Web 端使用原生 View 指针事件（80ms 离开缓冲）与独立的键盘焦点态，彻底消除 hover/focus 互相踩踏与闪烁。 */
function HoverArea({
  onHover,
  onFocusWithin,
  style,
  children,
}: {
  onHover(hovered: boolean): void;
  onFocusWithin(focused: boolean): void;
  style: object;
  children: ReactNode;
}) {
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      clearTimeout(leaveTimer.current ?? undefined);
      clearTimeout(blurTimer.current ?? undefined);
    },
    [],
  );

  if (!isWeb) return <View style={style}>{children}</View>;

  const pointerEnter = () => {
    clearTimeout(leaveTimer.current ?? undefined);
    leaveTimer.current = null;
    onHover(true);
  };
  const pointerLeave = () => {
    clearTimeout(leaveTimer.current ?? undefined);
    leaveTimer.current = setTimeout(() => {
      leaveTimer.current = null;
      onHover(false);
    }, HOVER_LEAVE_DELAY_MS);
  };
  const focusIn = () => {
    clearTimeout(blurTimer.current ?? undefined);
    blurTimer.current = null;
    onFocusWithin(true);
  };
  const focusOut = () => {
    clearTimeout(blurTimer.current ?? undefined);
    blurTimer.current = setTimeout(() => {
      blurTimer.current = null;
      onFocusWithin(false);
    }, 0);
  };

  return (
    <View
      onPointerEnter={pointerEnter}
      onPointerLeave={pointerLeave}
      {...({ onFocus: focusIn, onBlur: focusOut } as object)}
      style={style}
    >
      {children}
    </View>
  );
}
// ---------------------------------------------------------------- assistant

const AssistantMessage = memo(function AssistantMessage({ colors, rowKey, text, phase, compactBottom, actions }: { colors: Colors; rowKey: string; text: string; phase: "streaming" | "complete"; compactBottom: boolean; actions?: ReactNode }) {
  const capped = useMemo(() => capMessageForRender(text), [text]);
  const revealed = useRevealedText(capped.text, phase);
  const bytes = useMemo(() => (capped.capped && phase === "complete" ? utf8ByteLength(text) : null), [capped.capped, phase, text]);
  return (
    <View
      {...(isWeb ? ({ dataSet: { pbotAssistant: rowKey } } as object) : {})}
      style={{ paddingTop: 12, paddingBottom: compactBottom ? 0 : 12, ...(isWeb ? ({ userSelect: "text" } as object) : {}) }}
    >
      <Markdown colors={colors} text={revealed} streaming={phase === "streaming"} />
      {bytes !== null ? <Text style={{ marginTop: 12, fontSize: ui(14), fontStyle: "italic", color: colors.foregroundMuted }}>This message was capped ({bytes} bytes).</Text> : null}
      {actions ? <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6 }}>{actions}</View> : null}
    </View>
  );
});

const SpeakMessage = memo(function SpeakMessage({ colors, text }: { colors: Colors; text: string }) {
  return (
    <View style={{ paddingVertical: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <Icon name="MicVocal" size={12} color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(14), color: colors.foregroundMuted }}>Spoke</Text>
      </View>
      <Text selectable style={{ fontSize: content(), lineHeight: Math.round(content() * 1.4), color: colors.foreground }}>
        {text}
      </Text>
    </View>
  );
});

// ---------------------------------------------------------------- tool calls

interface ToolCallRowProps {
  colors: Colors;
  compact: boolean;
  cwd?: string;
  name: string;
  status: ToolCallStatus;
  error: unknown;
  detail: ToolCallDetail;
  metadata?: Record<string, unknown>;
  maxDetailHeight?: number;
}

/** Paseo's ToolCall: an expandable badge inline on desktop, a sheet on phones, a plan card for plans. */
const ToolCallRow = memo(function ToolCallRow({ colors, compact, cwd, name, status, error, detail, metadata, maxDetailHeight = 400 }: ToolCallRowProps) {
  const [expanded, setExpanded] = useState(false);
  const [sheet, setSheet] = useState(false);
  const sources = useMemo(() => status === "completed" ? extractToolSources(detail, name) : [], [detail, name, status]);
  const presentation = useMemo(() => buildToolCallPresentation({ name, status, error: error ?? null, detail, metadata, cwd }), [name, status, error, detail, metadata, cwd]);
  const toggle = useCallback(() => (compact ? setSheet(true) : setExpanded((value) => !value)), [compact]);
  const renderDetails = useCallback(
    () => <ToolCallDetailsContent colors={colors} toolName={name} detail={detail} errorText={presentation.errorText} maxHeight={maxDetailHeight} showLoadingSkeleton={presentation.isLoadingDetails} />,
    [colors, name, detail, presentation.errorText, presentation.isLoadingDetails, maxDetailHeight],
  );

  if (presentation.isPlan && detail.type === "plan") return <PlanCard colors={colors} text={detail.text} outcome={presentation.planOutcome} />;

  return (
    <>
      <ExpandableBadge
        colors={colors}
        label={presentation.displayName}
        secondaryLabel={presentation.summary}
        icon={presentation.icon}
        isExpanded={!compact && expanded}
        onToggle={presentation.canOpenDetails ? toggle : undefined}
        renderDetails={presentation.canOpenDetails && !compact ? renderDetails : undefined}
        isLoading={status === "running"}
        isError={status === "failed"}
      />
      {sources.length ? <SourceCards colors={colors} sources={sources} /> : null}
      {sheet ? (
        <Modal title={presentation.displayName} icon={<Icon name={presentation.icon} size={20} color={colors.foreground} />} open onOpenChange={(open) => !open && setSheet(false)}>
          <Modal.Content style={{ backgroundColor: colors.surface2 }} contentContainerStyle={{ padding: 0, gap: 0, flexGrow: 1 }}>
            <ToolCallDetailsContent colors={colors} toolName={name} detail={detail} errorText={presentation.errorText} fillAvailableHeight showLoadingSkeleton={presentation.isLoadingDetails} />
          </Modal.Content>
        </Modal>
      ) : null}
    </>
  );
});

function ToolActivityGroup({ row, context }: { row: Extract<StreamRow, { kind: "tool-group" }>; context: RowContext }) {
  const { t, bi } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const { colors } = context;
  const steps = row.steps ?? row.tools;
  const labels = useMemo(() => {
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const step of steps) {
      const tag =
        step.kind === "thought"
          ? t("chat.thinking")
          : step.kind === "todo"
            ? bi("Tasks", "任务")
            : buildToolCallPresentation({ ...step, cwd: context.cwd }).displayName;
      if (tag && !seen.has(tag)) {
        seen.add(tag);
        tags.push(tag);
      }
      if (tags.length >= 4) break;
    }
    return tags;
  }, [steps, context.cwd, t, bi]);
  const summary = t("chat.completedSteps", { count: steps.length });
  return (
    <View style={{ paddingVertical: 4, gap: expanded ? 6 : 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${summary}${labels.length ? `: ${labels.join(", ")}` : ""}`}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minHeight: 34,
          opacity: expanded || hovered ? 1 : 0.62,
        }}
      >
        <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
        <Icon name="ListChecks" size={14} color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(13), color: expanded || hovered ? colors.foreground : colors.foregroundMuted }}>{summary}</Text>
        {labels.length > 0 ? (
          <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(12), color: colors.foregroundMuted }}>
            · {labels.join(" · ")}
          </Text>
        ) : null}
      </Pressable>
      {expanded ? (
        <View style={{ marginLeft: 7, paddingLeft: 16, borderLeftWidth: 1, borderLeftColor: colors.border }}>
          {steps.map((step) => (
            <RowContent key={step.key} row={step} context={context} compactBottom={false} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** 专用轻量化思维链折叠行：Brain 图标 + 柔和降噪 + 展开后 1px 左侧导轨。 */
const ThoughtRow = memo(function ThoughtRow({ colors, text, loading }: { colors: Colors; text: string; loading: boolean }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const revealed = useRevealedText(text, loading ? "streaming" : "complete");
  const hasBody = revealed.trim().length > 0;
  const label = t("chat.thinking");
  const shimmer = useShimmer(loading, shimmerDuration(label));
  const active = loading || expanded || hovered;
  const paragraphs = useMemo(() => (expanded ? revealed.trim().split(/\n{2,}/) : []), [expanded, revealed]);

  return (
    <View style={{ paddingVertical: 2 }}>
      <Pressable
        accessibilityRole={hasBody ? "button" : undefined}
        accessibilityLabel={label}
        accessibilityState={hasBody ? { expanded } : undefined}
        disabled={!hasBody}
        onPress={() => hasBody && setExpanded((value) => !value)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          minHeight: 28,
          paddingVertical: 3,
          opacity: active ? 1 : 0.62,
        }}
      >
        <Icon name="Brain" size={13} color={active ? colors.foreground : colors.foregroundMuted} />
        <Animated.Text
          numberOfLines={1}
          {...shimmer.textProps}
          style={[{ fontSize: ui(13), color: active ? colors.foreground : colors.foregroundMuted }, shimmer.style]}
        >
          {label}
        </Animated.Text>
        {hasBody ? <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={12} color={colors.foregroundMuted} /> : null}
      </Pressable>
      {expanded && hasBody ? (
        <View
          style={{
            marginLeft: 6,
            marginTop: 4,
            marginBottom: 6,
            paddingLeft: 12,
            borderLeftWidth: 1,
            borderLeftColor: colors.border,
            gap: 8,
            ...(isWeb ? ({ userSelect: "text" } as object) : {}),
          }}
        >
          {paragraphs.map((para, index) => (
            <Text
              key={index}
              selectable
              style={{
                fontSize: ui(13),
                lineHeight: Math.round(ui(13) * 1.55),
                color: colors.foregroundMuted,
                ...(isWeb ? ({ overflowWrap: "anywhere" } as object) : {}),
              }}
            >
              {para}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
});
// ---------------------------------------------------------------- tasks

const ACTIVITY_ICONS: Record<TaskActivity["type"], string> = { created: "SquareCheck", added: "Plus", started: "CircleDot", completed: "Check" };
const ACTIVITY_LABELS: Record<Exclude<TaskActivity["type"], "created">, string> = { added: "Added", started: "Started", completed: "Completed" };

/** Paseo's TodoListCard: one badge per change to the task list, expanding to the list. */
const TodoListCard = memo(function TodoListCard({ colors, items, activity }: { colors: Colors; items: TaskEntry[]; activity: TaskActivity }) {
  const [expanded, setExpanded] = useState(false);
  const label = activity.type === "created" ? `Created ${activity.count} tasks` : ACTIVITY_LABELS[activity.type];
  const secondary = activity.type === "created" ? undefined : activity.task;
  const renderDetails = useCallback(
    () => (
      <View style={{ padding: 8 }}>
        <View style={{ gap: 4 }}>
          {items.length === 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: ui(14) }}>No tasks yet.</Text>
          ) : (
            items.map((task, index) => <TaskListRow key={task.id ?? `${index}:${task.text}`} colors={colors} task={task} />)
          )}
        </View>
      </View>
    ),
    [colors, items],
  );
  return <ExpandableBadge colors={colors} label={label} secondaryLabel={secondary} icon={ACTIVITY_ICONS[activity.type]} isExpanded={expanded} onToggle={() => setExpanded((value) => !value)} renderDetails={renderDetails} />;
});

/** Paseo's TaskListRow: Circle / CircleDot / CircleCheck 16, finished tasks struck through. */
function TaskListRow({ colors, task }: { colors: Colors; task: TaskEntry }) {
  const tokens = nativeTokens(colors);
  const completed = task.completed || task.status === "completed";
  const running = !completed && task.status === "in_progress";
  const text = running && task.activeForm ? task.activeForm : task.text;
  return (
    <View accessibilityLabel={text} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Icon name={completed ? "CircleCheck" : running ? "CircleDot" : "Circle"} size={16} color={running ? tokens.statusDotRunning : tokens.foregroundExtraMuted} />
      <Text
        numberOfLines={1}
        style={{
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          fontSize: ui(14),
          color: completed ? tokens.foregroundExtraMuted : running ? colors.foreground : colors.foregroundMuted,
          ...(completed ? { textDecorationLine: "line-through" as const } : {}),
        }}
      >
        {text}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------- notices

const NOTIFICATION_STYLES = {
  info: { background: "rgba(147, 197, 253, 0.1)", icon: "Info", tint: "#93c5fd" },
  warning: { background: "rgba(245, 158, 11, 0.1)", icon: "TriangleAlert", tint: "#f59e0b" },
  error: { background: "rgba(239, 68, 68, 0.1)", icon: "CircleX", tint: "" },
} as const;

const Notification = memo(function Notification({ colors, level, message }: { colors: Colors; level: "info" | "warning" | "error"; message: string }) {
  const style = NOTIFICATION_STYLES[level];
  return (
    <View style={{ borderRadius: 6, overflow: "hidden", backgroundColor: style.background }}>
      <View style={{ paddingHorizontal: 12, paddingVertical: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <View style={{ flexShrink: 0, height: 20, justifyContent: "center" }}>
            <Icon name={style.icon} size={16} color={style.tint || colors.statusDanger} />
          </View>
          <View style={{ flex: 1 }}>
            <Text selectable style={{ color: colors.foreground, fontSize: ui(14), lineHeight: 20 }}>
              {message}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
});

function compactionLabel(status: "loading" | "completed", trigger?: "auto" | "manual", preTokens?: number): string {
  if (status === "loading") return "Compacting...";
  if (trigger === "auto") return "Context automatically compacted";
  if (trigger === "manual") return "Context manually compacted";
  if (preTokens) return `Context compacted (${Math.round(preTokens / 1000)}K tokens)`;
  return "Context compacted";
}

const CompactionMarker = memo(function CompactionMarker({ colors, status, trigger, preTokens }: { colors: Colors; status: "loading" | "completed"; trigger?: "auto" | "manual"; preTokens?: number }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", paddingVertical: 12, paddingHorizontal: 16, gap: 8 }}>
      <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {status === "loading" ? <Spinner color="#a1a1aa" /> : <Icon name="Scissors" size={12} color="#a1a1aa" />}
        <Text style={{ fontSize: METADATA_SIZE, color: colors.foregroundMuted }}>{compactionLabel(status, trigger, preTokens)}</Text>
      </View>
      <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
    </View>
  );
});

// ---------------------------------------------------------------- turn footer

/** agent-stream/turn-footer.tsx TurnFooterRow + slot: 13 below the turn, 24 high, 32 below. */
function TurnFooterRow({ children }: { children: ReactNode }) {
  return (
    <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, alignSelf: "center", paddingHorizontal: 8, marginTop: 13 }}>
      <View style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", minHeight: 24, paddingBottom: 32 }}>{children}</View>
    </View>
  );
}

/** Paseo's AssistantTurnFooter: copy, then "Worked for 2m 12s", swapping to the end time on hover or tap. */
export const CompletedTurnFooter = memo(function CompletedTurnFooter({ colors, footer, voice }: { colors: Colors; footer: TurnFooterInfo; voice?: string | null }) {
  const [hovered, setHovered] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const durationLabel = footer.durationMs !== null ? `Worked for ${formatDuration(footer.durationMs)}` : "";
  const timestampLabel = footer.completedAt !== null ? formatMessageTimestamp(new Date(footer.completedAt)) : "";
  const primary = durationLabel || timestampLabel;
  const canSwap = Boolean(durationLabel && timestampLabel);
  const showTimestamp = canSwap && (isWeb ? hovered : revealed);
  const getContent = useCallback(() => footer.copy, [footer.copy]);
  const press = () => {
    if (isWeb || !canSwap) return;
    if (timer.current) clearTimeout(timer.current);
    setRevealed((value) => !value);
    timer.current = setTimeout(() => {
      setRevealed(false);
      timer.current = null;
    }, TIMESTAMP_REVEAL_MS);
  };
  const labelStyle = { color: colors.foregroundMuted, fontSize: METADATA_SIZE };
  return (
    <TurnFooterRow>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <CopyButton colors={colors} getContent={getContent} style={{ alignSelf: "center", marginLeft: -4 }} />
        {canSpeak && voice !== undefined && footer.copy ? <SpeakButton colors={colors} text={footer.copy} voice={voice} /> : null}
        {primary ? (
          <Pressable
            onPress={press}
            onHoverIn={() => setHovered(true)}
            onHoverOut={() => setHovered(false)}
            accessibilityRole={canSwap ? "button" : undefined}
            accessibilityLabel={canSwap ? `${durationLabel}, ended ${timestampLabel}` : primary}
          >
            <View style={{ position: "relative" }}>
              {/* Sizer keeps the width stable while the labels swap. */}
              <Text aria-hidden style={[labelStyle, { opacity: 0 }]}>
                {primary.length >= timestampLabel.length ? primary : timestampLabel}
              </Text>
              <Text style={[labelStyle, { position: "absolute", top: 0, left: 0 }]}>{showTimestamp ? timestampLabel : primary}</Text>
            </View>
          </Pressable>
        ) : null}
      </View>
    </TurnFooterRow>
  );
});

/** 柔和圆点脉冲加载指示器，尊重系统减弱动效偏好，可选展示轻量启动态文案与耗时。 */
export function WorkingIndicator({ colors, startedAt, label }: { colors: Colors; startedAt?: string | null; label?: string }) {
  const started = startedAt ? Date.parse(startedAt) : NaN;
  const reduced = typeof prefersReducedMotion === "function" && prefersReducedMotion();
  const dot0 = useRef(new Animated.Value(0.35)).current;
  const dot1 = useRef(new Animated.Value(0.35)).current;
  const dot2 = useRef(new Animated.Value(0.35)).current;
  const dots = [dot0, dot1, dot2];

  useEffect(() => {
    if (reduced) {
      for (const dot of dots) dot.setValue(0.65);
      return;
    }
    const pulse = (dot: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(dot, { toValue: 1, duration: 360, easing: Easing.inOut(Easing.ease), useNativeDriver: !isWeb }),
          Animated.timing(dot, { toValue: 0.3, duration: 360, easing: Easing.inOut(Easing.ease), useNativeDriver: !isWeb }),
          Animated.delay(Math.max(0, 320 - delay)),
        ]),
      );
    const loops = [pulse(dot0, 0), pulse(dot1, 140), pulse(dot2, 280)];
    for (const loop of loops) loop.start();
    return () => {
      for (const loop of loops) loop.stop();
    };
  }, [reduced, dot0, dot1, dot2]);

  return (
    <TurnFooterRow>
      <View style={{ height: 24, flexDirection: "row", alignItems: "center", justifyContent: "flex-start", gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {dots.map((dot, index) => (
            <Animated.View
              key={index}
              style={{
                width: 5,
                height: 5,
                borderRadius: 2.5,
                backgroundColor: colors.foregroundMuted,
                opacity: dot,
              }}
            />
          ))}
        </View>
        {label ? <Text style={{ color: colors.foregroundMuted, fontSize: METADATA_SIZE }}>{label}</Text> : null}
        {Number.isFinite(started) ? <LiveElapsed colors={colors} startedAt={started} /> : null}
      </View>
    </TurnFooterRow>
  );
}

function LiveElapsed({ colors, startedAt }: { colors: Colors; startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const handle = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(handle);
  }, [startedAt]);
  return <Text style={{ color: colors.foregroundMuted, fontSize: METADATA_SIZE, fontVariant: ["tabular-nums"] }}>{formatDuration(Math.max(0, now - startedAt))}</Text>;
}
