import type { PluginTheme } from "@getpaseo/plugin";
import type { PaseoApi } from "../paseo";
import { FlatList, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Platform,
  Pressable,
  Text,
  View,
  type FlatList as NativeFlatList,
  type LayoutChangeEvent,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView as NativeScrollView,
} from "react-native";
import type { ComposerAttachment } from "../../shared/attachments";
import type { BotVoice, ChatDensity } from "../../shared/bot";
import { bookmarkMatchesRow, type MessageBookmark } from "../../shared/bookmarks";
import { CONTENT_MAX_WIDTH, errorText, nativeTokens } from "../native";
import { sentAttachments } from "../sent-attachments";
import { canSpeak, speak, stopSpeaking } from "../speech";
import { ui } from "../typography";
import type { ChatState } from "../useChat";
import { PermissionCard } from "./Permission";
import { FindBar } from "./FindBar";
import { buildRows, chatKeyboardDismissMode, findRows, groupToolRows, isBookmarkHiddenByGenUi, layoutStream, resolveFindMatch, retainLayout, type FindMatchMeta, type StreamEntry, type StreamLayout, type StreamLayoutItem, type StreamRow } from "./stream/model";
import { CompletedTurnFooter, RowContent, RowFrame, WorkingIndicator, type RowContext } from "./stream/rows";
import { SelectionMenu } from "./stream/SelectionMenu";
import { CardButton, SecondaryButton } from "./stream/ui";
import { tooltip } from "../ui/Tooltip";
import { directScrollMemoryKey, getScrollMemory, setScrollMemory } from "../lib/scroll-memory";
import { measureWebRowTop, prefersReducedMotion, scrollWebListToEnd, scrollWebListToOffset, scrollWebRowIntoView, watchWebListSize } from "../web";
import { useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

// Paseo's agent stream (agent-stream/view.tsx with strategy-web.tsx and
// strategy-native.tsx): a forward list on web that follows new output only while
// you're within 64px of the bottom, an inverted list on phones (32px), older
// history paged in 40 at a time within 96px of the top, and a round
// "scroll to bottom" button when you've scrolled away.
const WEB_NEAR_BOTTOM = 64;
const NATIVE_NEAR_BOTTOM = 32;
const HISTORY_START_THRESHOLD = 96;
const EMPTY_ATTACHMENTS: ComposerAttachment[] = [];

export interface ChatStreamProps {
  colors: Colors;
  chat: ChatState;
  api: PaseoApi | null;
  agentId: string | null;
  compact: boolean;
  platform: "ios" | "android" | "web";
  /** Bumps when Paseo's font sizes change, so rows re-render. */
  typeVersion: number;
  onOpenChat?(chatId: string): void;
  onOpenBotChat?(botId: string, chatId: string): void;
  /** Set for bots on this host, whose approval cards can save commands. */
  botId?: string;
  /** How the bot's turns are read aloud. */
  voice?: BotVoice;
  /** Whether the find bar is open. */
  findOpen?: boolean;
  onCloseFind?(): void;
  onUseDraft?(text: string): void;
  onQuote?(row: Extract<StreamRow, { kind: "user" | "assistant" | "genui" }>): void;
  onBookmark?(row: Extract<StreamRow, { kind: "user" | "assistant" | "genui" }>, saved: boolean): void;
  bookmarkedRows?: ReadonlySet<string>;
  revealBookmark?: MessageBookmark | null;
  onRevealComplete?(): void;
  /** Whether the hosting surface is currently visible (used on web to avoid hidden scroll mutations). */
  visible?: boolean;
  /** 会话排版密度。 */
  density?: ChatDensity;
  /** 是否启用 GenUI 兼容渲染。 */
  enableGenUi?: boolean;
  /** 新会话首条消息正在启动时的轻量状态标记。 */
  starting?: boolean;
  /** 宿主标识，用于隔离 GenUI 队列键与持久化键。 */
  hostKey?: string;
  /** 发送附件查表的会话作用域键，杜绝跨会话串显附件。 */
  attachmentScopeKey?: string;
  /** 乐观对账器产出的权威行配对（`e{seqStart} -> messageId`），供附件查表与页内搜索命中迁移共用。 */
  matchedMessageIds?: ReadonlyMap<string, string>;
  /** 直接向当前会话发送提示词（供 GenUI 交互按钮调用）。 */
  onSendPrompt?(text: string): Promise<void>;
  /** 在 Paseo 原生视图中打开当前会话（供 GenUI 降级卡片一键跳转）。 */
  onOpenInPaseo?(): void;
  /** 本地用户主动提交消息的自增计数器；每次递增触发一次滚底，避免用尾行形态猜测提交。 */
  submitNonce?: number;
  /** 已归档会话一键真恢复（reload）。 */
  onRestoreArchived?(): Promise<void>;
  /** 已归档会话携带上下文继续新聊（fork 兜底）。 */
  onContinueArchived?(): Promise<void>;
}

/** Whether a turn is running, as the stream shows it. */
function isTurnRunning(chat: ChatState): boolean {
  return chat.agent?.status === "running" || chat.agent?.status === "initializing";
}

export function ChatStream({ colors, chat, api, agentId, compact, platform, typeVersion, onOpenChat, onOpenBotChat, botId, voice, findOpen = false, onCloseFind, onUseDraft, onQuote, onBookmark, bookmarkedRows, revealBookmark, onRevealComplete, visible = true, density = "normal", enableGenUi = false, starting = false, hostKey, attachmentScopeKey, matchedMessageIds, onSendPrompt, onOpenInPaseo, submitNonce = 0, onRestoreArchived, onContinueArchived }: ChatStreamProps) {
  const toast = useToast();
  const { t } = useI18n();
  const running = isTurnRunning(chat);
  const inverted = platform !== "web";
  const containerRef = useRef<View>(null);
  const list = useRef<NativeFlatList<StreamLayoutItem>>(null);
  const webList = useRef<NativeScrollView>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const wasVisible = useRef(visible);
  const scrollMemoryKey = directScrollMemoryKey(hostKey, botId, agentId);
  const initialMemoryRef = useRef<ReturnType<typeof getScrollMemory> | undefined>(undefined);
  if (initialMemoryRef.current === undefined) {
    initialMemoryRef.current = getScrollMemory(scrollMemoryKey);
  }
  const initialOffset = initialMemoryRef.current?.mode === "offset" ? initialMemoryRef.current.scrollTop : null;
  const savedScrollTop = useRef(initialOffset ?? 0);
  const pendingRestoreRef = useRef<number | null>(initialOffset);
  const scrollRetry = useRef<{ timer: ReturnType<typeof setTimeout> | null; attempts: number }>({ timer: null, attempts: 0 });
  useEffect(() => () => { clearTimeout(scrollRetry.current.timer ?? undefined); }, []);
  const previousLayout = useRef<StreamLayout | null>(null);
  const layout = useMemo(() => {
    const built = buildRows(chat.entries as unknown as StreamEntry[], running, { enableGenUi });
    const next = retainLayout(previousLayout.current, layoutStream(groupToolRows(built), running, { density }));
    previousLayout.current = next;
    return next;
  }, [chat.entries, running, enableGenUi, density]);
  const markdownByRowKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of layout.items) {
      if (item.row.kind === "assistant") map.set(item.row.key, item.row.text);
    }
    return map;
  }, [layout.items]);
  const data = useMemo(() => (inverted ? [...layout.items].reverse() : layout.items), [layout.items, inverted]);
  const permissions = chat.agent?.pendingPermissions ?? [];
  const cwd = chat.agent?.cwd;

  // ---------------------------------------------------------------- scrolling

  const [nearBottom, setNearBottom] = useState(initialOffset === null);
  const nearBottomRef = useRef(initialOffset === null);
  // Web FlatList first measures a partial render window. Its initial
  // scrollToEnd can therefore emit a scroll away from the eventual bottom.
  // Keep following those measurements until the reader deliberately scrolls.
  const initialFollow = useRef(!inverted && initialOffset === null);
  const metrics = useRef({ offset: initialOffset ?? 0, content: 0, viewport: 0 });
  /** 记录 Web 端加载更早历史时的顶部锚点行，仅在确认发生前插时按该行实际位移补偿 scrollTop。 */
  const olderAnchor = useRef<{ rowKey: string; beforeTop: number | null; prevHeight: number; tailKey: string | null; prepended: boolean } | null>(null);
  const lastSubmitNonce = useRef(submitNonce);

  const updateNearBottom = (value: boolean) => {
    nearBottomRef.current = value;
    setNearBottom((current) => (current === value ? current : value));
  };

  const restoreSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearRestoreSettleTimer = useCallback(() => {
    if (restoreSettleTimerRef.current !== null) {
      clearTimeout(restoreSettleTimerRef.current);
      restoreSettleTimerRef.current = null;
    }
  }, []);
  useEffect(() => clearRestoreSettleTimer, [clearRestoreSettleTimer]);

  const tryRestoreSavedScroll = useCallback(() => {
    const target = pendingRestoreRef.current;
    if (target === null || chat.loading || layout.items.length === 0) return;
    if (!inverted && !visibleRef.current) return;
    if (inverted) {
      list.current?.scrollToOffset({ offset: target, animated: false });
      metrics.current.offset = target;
      savedScrollTop.current = target;
      clearRestoreSettleTimer();
      pendingRestoreRef.current = null;
      return;
    }
    scrollWebListToOffset(webList.current, target, false);
    metrics.current.offset = target;
    savedScrollTop.current = target;
    // 必须确认最大可滚偏移（content - viewport）已覆盖 target 才立即结束等待，
    // 否则内容分步撑高时浏览器会截断 scrollTop；并设置短防抖兜底避免窗口变宽后卡死。
    const { content, viewport } = metrics.current;
    if (viewport > 0 && content >= target + viewport) {
      clearRestoreSettleTimer();
      pendingRestoreRef.current = null;
      return;
    }
    clearRestoreSettleTimer();
    restoreSettleTimerRef.current = setTimeout(() => {
      restoreSettleTimerRef.current = null;
      if (pendingRestoreRef.current === target) {
        scrollWebListToOffset(webList.current, target, false);
        pendingRestoreRef.current = null;
      }
    }, 300);
  }, [chat.loading, inverted, layout.items.length, clearRestoreSettleTimer]);

  useEffect(() => {
    tryRestoreSavedScroll();
  }, [tryRestoreSavedScroll, visible]);

  const scrollToBottom = useCallback(
    (animated: boolean) => {
      if (!inverted && !visibleRef.current) return;
      const shouldAnimate = animated && !isReducedMotion();
      pendingRestoreRef.current = null;
      initialFollow.current = !inverted;
      updateNearBottom(true);
      setScrollMemory(scrollMemoryKey, { mode: "bottom" });
      if (inverted) list.current?.scrollToOffset({ offset: 0, animated: shouldAnimate });
      else scrollWebListToEnd(webList.current, shouldAnimate);
    },
    [inverted, scrollMemoryKey],
  );

  const maybeLoadOlder = () => {
    const { offset, content, viewport } = metrics.current;
    const fromStart = inverted ? content - viewport - offset : offset;
    if (fromStart > HISTORY_START_THRESHOLD || !chat.hasOlder || chat.loadingOlder || content <= 0) return;
    if (!inverted) {
      const topKey = layout.items[0]?.row.key;
      const tailKey = layout.items[layout.items.length - 1]?.row.key ?? null;
      olderAnchor.current = topKey
        ? { rowKey: topKey, beforeTop: measureWebRowTop(webList.current, topKey), prevHeight: content, tailKey, prepended: false }
        : null;
    }
    chat.loadOlder();
  };

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!inverted && !visibleRef.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    metrics.current = { offset: contentOffset.y, content: contentSize.height, viewport: layoutMeasurement.height };
    if (pendingRestoreRef.current !== null) return;
    if (!inverted) savedScrollTop.current = contentOffset.y;
    const threshold = inverted ? NATIVE_NEAR_BOTTOM : WEB_NEAR_BOTTOM;
    const distance = inverted ? contentOffset.y : contentSize.height - (contentOffset.y + layoutMeasurement.height);
    if (!initialFollow.current || distance <= threshold) {
      const isNear = distance <= threshold;
      updateNearBottom(isNear);
      setScrollMemory(scrollMemoryKey, isNear ? { mode: "bottom" } : { mode: "offset", scrollTop: contentOffset.y });
    }
    if (!initialFollow.current) maybeLoadOlder();
  };

  const webScrollRafRef = useRef<number | null>(null);
  const cancelScheduledWebScroll = useCallback(() => {
    if (webScrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(webScrollRafRef.current);
      webScrollRafRef.current = null;
    }
  }, []);
  const scheduleWebScrollToEnd = useCallback(() => {
    if (inverted || !visibleRef.current) return;
    if (typeof requestAnimationFrame !== "function") {
      scrollWebListToEnd(webList.current);
      return;
    }
    if (webScrollRafRef.current !== null) return;
    webScrollRafRef.current = requestAnimationFrame(() => {
      webScrollRafRef.current = null;
      if (!visibleRef.current) return;
      if (initialFollow.current || nearBottomRef.current) scrollWebListToEnd(webList.current);
    });
  }, [inverted]);
  useEffect(() => cancelScheduledWebScroll, [cancelScheduledWebScroll]);

  const onContentSizeChange = (_width: number, height: number) => {
    if (!inverted && !visibleRef.current) return;
    const previous = metrics.current.content;
    metrics.current.content = height;
    if (pendingRestoreRef.current !== null) {
      tryRestoreSavedScroll();
      return;
    }
    // A short page that doesn't fill the viewport never scrolls, so check the history start here too.
    if (inverted || height <= metrics.current.viewport + HISTORY_START_THRESHOLD) maybeLoadOlder();
    if (inverted) return;
    const anchor = olderAnchor.current;
    if (anchor && !nearBottomRef.current) {
      if (anchor.prepended) {
        // 优先使用锚点行实际位移，避免将尾部流式增长算入前插补偿量；无 DOM 位移时仅限明确无尾部新增场景回退整表差值。
        const afterTop = measureWebRowTop(webList.current, anchor.rowKey);
        const currentTailKey = layout.items[layout.items.length - 1]?.row.key ?? null;
        let delta = 0;
        if (anchor.beforeTop !== null && afterTop !== null) {
          delta = afterTop - anchor.beforeTop;
        } else if (currentTailKey === anchor.tailKey && anchor.prevHeight > 0) {
          delta = height - anchor.prevHeight;
        }
        olderAnchor.current = null;
        if (delta > 0) {
          const offset = Math.max(0, metrics.current.offset + delta);
          scrollWebListToOffset(webList.current, offset, false);
          metrics.current.offset = offset;
          savedScrollTop.current = offset;
          setScrollMemory(scrollMemoryKey, { mode: "offset", scrollTop: offset });
        }
        return;
      }
      // 尚未发生前插时（例如仅尾部流式增长），同步基线高度但不移动当前阅读位置。
      anchor.prevHeight = height;
      return;
    }
    if ((initialFollow.current || nearBottomRef.current) && height !== previous) scheduleWebScrollToEnd();
  };

  const onLayout = (event: LayoutChangeEvent) => {
    if (!inverted && !visibleRef.current) return;
    const prevViewport = metrics.current.viewport;
    const nextViewport = event.nativeEvent.layout.height;
    metrics.current.viewport = nextViewport;
    if (pendingRestoreRef.current !== null) {
      tryRestoreSavedScroll();
      return;
    }
    if (!inverted && (initialFollow.current || nearBottomRef.current) && nextViewport !== prevViewport) {
      scheduleWebScrollToEnd();
    }
  };

  useEffect(() => {
    if (inverted || chat.loading || !visible) return;
    return watchWebListSize(webList.current, () => {
      if (!visibleRef.current) return;
      if (pendingRestoreRef.current !== null) {
        tryRestoreSavedScroll();
        return;
      }
      if (initialFollow.current || nearBottomRef.current) scheduleWebScrollToEnd();
    });
  }, [inverted, chat.loading, visible, scheduleWebScrollToEnd, tryRestoreSavedScroll]);

  // Web 端从隐藏态切回可见态时，按隐藏前的状态恢复贴底或原阅读位置。
  useEffect(() => {
    const previous = wasVisible.current;
    wasVisible.current = visible;
    if (inverted || !visible || previous || chat.loading) return;
    if (nearBottomRef.current || initialFollow.current) {
      scrollWebListToEnd(webList.current, false);
    } else {
      scrollWebListToOffset(webList.current, savedScrollTop.current, false);
    }
  }, [visible, inverted, chat.loading]);

  // 监测锚点行位置变化：在确认顶部前插后立即按锚点行 DOM 偏移精确补偿，不受尾部同时增长影响。
  useLayoutEffect(() => {
    const anchor = olderAnchor.current;
    if (inverted || !anchor) return;
    const anchorIndex = layout.items.findIndex((item) => item.row.key === anchor.rowKey);
    if (anchorIndex > 0) {
      if (!nearBottomRef.current && visibleRef.current && anchor.beforeTop !== null) {
        const afterTop = measureWebRowTop(webList.current, anchor.rowKey);
        if (afterTop !== null) {
          const delta = afterTop - anchor.beforeTop;
          olderAnchor.current = null;
          if (delta > 0) {
            const offset = Math.max(0, metrics.current.offset + delta);
            scrollWebListToOffset(webList.current, offset, false);
            metrics.current.offset = offset;
            savedScrollTop.current = offset;
            setScrollMemory(scrollMemoryKey, { mode: "offset", scrollTop: offset });
          }
          return;
        }
      }
      anchor.prepended = true;
    } else if (!chat.loadingOlder) {
      olderAnchor.current = null;
    }
  }, [inverted, layout.items, chat.loadingOlder]);

  // 仅在本地用户主动提交消息（submitNonce 递增）时触发一次滚底，真实回填替换或历史翻阅绝不误拉回底部。
  useEffect(() => {
    if (submitNonce === lastSubmitNonce.current) return;
    lastSubmitNonce.current = submitNonce;
    if (inverted || visibleRef.current) scrollToBottom(false);
  }, [submitNonce, scrollToBottom, inverted]);

  const [query, setQuery] = useState("");
  /** The current match's row key. */
  const [found, setFound] = useState<string | null>(null);
  const foundMetaRef = useRef<FindMatchMeta | null>(null);
  /** Pages loaded so far looking for an older match; 0 when not looking. */
  const [olderPages, setOlderPages] = useState(0);
  const needle = findOpen ? query.trim().toLowerCase() : "";
  const matches = useMemo(() => findRows(layout.items, needle), [layout.items, needle]);
  const resolvedFind = useMemo(
    () => resolveFindMatch(layout.items, matches, found, foundMetaRef.current, matchedMessageIds),
    [layout.items, matches, found, matchedMessageIds],
  );
  const position = resolvedFind.position;
  const activeFoundKey = resolvedFind.resolvedKey;

  useEffect(() => {
    if (!found || !resolvedFind.resolvedKey || resolvedFind.resolvedKey === found) return;
    const migrated = layout.items.find((item) => item.row.key === resolvedFind.resolvedKey)?.row;
    if (migrated) {
      foundMetaRef.current = {
        key: migrated.key,
        kind: migrated.kind,
        messageId: migrated.kind === "user" ? (migrated.messageId ?? migrated.clientMessageId) : undefined,
        text: migrated.kind === "user" ? migrated.text : undefined,
      };
    }
    setFound(resolvedFind.resolvedKey);
  }, [found, resolvedFind.resolvedKey, layout.items]);

  const reveal = (itemIndex: number) => {
    const item = layout.items[itemIndex];
    if (!item) return;
    pendingRestoreRef.current = null;
    initialFollow.current = false;
    updateNearBottom(false);
    olderAnchor.current = null;
    if (scrollRetry.current.timer) clearTimeout(scrollRetry.current.timer);
    scrollRetry.current = { timer: null, attempts: 0 };
    foundMetaRef.current = {
      key: item.row.key,
      kind: item.row.kind,
      messageId: item.row.kind === "user" ? (item.row.messageId ?? item.row.clientMessageId) : undefined,
      text: item.row.kind === "user" ? item.row.text : undefined,
    };
    setFound(item.row.key);
    if (inverted) {
      list.current?.scrollToIndex({ index: layout.items.length - 1 - itemIndex, animated: true, viewPosition: 0.3 });
    } else if (visibleRef.current) {
      scrollWebRowIntoView(webList.current, item.row.key, false);
    }
  };

  // A new search starts at the newest match.
  useEffect(() => {
    setOlderPages(0);
    const newest = matches[matches.length - 1];
    if (newest === undefined) {
      foundMetaRef.current = null;
      setFound(null);
    } else {
      reveal(newest);
    }
  }, [needle]);

  useEffect(() => {
    if (findOpen) return;
    setQuery("");
    foundMetaRef.current = null;
    setFound(null);
  }, [findOpen]);

  const findOlder = () => {
    if (position > 0) reveal(matches[position - 1]!);
    else if (needle && chat.hasOlder && !olderPages) {
      setOlderPages(1);
      chat.loadOlder();
    }
  };
  const findNewer = () => {
    if (position >= 0 && position < matches.length - 1) reveal(matches[position + 1]!);
  };
  // Once an older page arrives, go to the closest older match, or look one page further (ten at most).
  useEffect(() => {
    if (!olderPages || chat.loadingOlder) return;
    const current = layout.items.findIndex((item) => item.row.key === found);
    const earlier = matches.filter((index) => current === -1 || index < current);
    if (earlier.length) {
      setOlderPages(0);
      reveal(earlier[earlier.length - 1]!);
    } else if (chat.hasOlder && olderPages < 10) {
      setOlderPages(olderPages + 1);
      chat.loadOlder();
    } else setOlderPages(0);
  }, [olderPages, chat.loadingOlder, layout.items]);

  // Saved messages can be many pages back. Keep the user informed and allow
  // another batch after 25 pages, rather than pretending an incomplete search failed.
  const [bookmarkHighlight, setBookmarkHighlight] = useState<string | null>(null);
  const [bookmarkPages, setBookmarkPages] = useState(0);
  const [bookmarkBudget, setBookmarkBudget] = useState(25);
  const bookmarkPage = useRef<string | null>(null);
  useEffect(() => { setBookmarkPages(0); setBookmarkBudget(25); bookmarkPage.current = null; }, [revealBookmark]);
  useEffect(() => {
    if (!revealBookmark || chat.loading || chat.loadingOlder || (!chat.agent && !chat.error)) return;
    const index = layout.items.findIndex(
      (item) =>
        item.row.key === revealBookmark.rowKey ||
        ((item.row.kind === "assistant" || item.row.kind === "genui") && item.row.sourceRowKey === revealBookmark.rowKey),
    );
    if (index >= 0) {
      const targetRow = layout.items[index]!.row;
      const canonicalRow = {
        key: targetRow.kind === "assistant" || targetRow.kind === "genui" ? (targetRow.sourceRowKey ?? targetRow.key) : targetRow.key,
        kind: targetRow.kind === "genui" ? "assistant" : targetRow.kind,
        timestamp: targetRow.timestamp,
      };
      if (bookmarkMatchesRow(revealBookmark, canonicalRow)) {
        setBookmarkHighlight(revealBookmark.rowKey);
        reveal(index);
      } else toast.error(t("chat.bookmarkChanged"));
      onRevealComplete?.();
      return;
    }
    if (isBookmarkHiddenByGenUi(chat.entries as unknown as readonly { seqStart: number; timestamp: string | number; item: { type: string; pluginId?: unknown; kind?: unknown } }[], revealBookmark, enableGenUi)) {
      toast.show(t("chat.bookmarkHiddenByGenUi"), { variant: "info" });
      onRevealComplete?.();
      return;
    }
    if (chat.error) { bookmarkPage.current = null; return; }
    if (bookmarkPages >= bookmarkBudget) return;
    if (!chat.hasOlder) {
      toast.error(t("chat.bookmarkMissing"));
      onRevealComplete?.();
      return;
    }
    const first = chat.entries[0]?.seqStart;
    const marker = `${revealBookmark.rowKey}:${first ?? "empty"}`;
    if (bookmarkPage.current === marker) return;
    bookmarkPage.current = marker;
    setBookmarkPages((pages) => pages + 1);
    chat.loadOlder();
  }, [revealBookmark, chat.loading, chat.loadingOlder, chat.entries, chat.hasOlder, chat.error, layout.items, bookmarkPages, bookmarkBudget, enableGenUi]);

  // ---------------------------------------------------------------- rows

  const context = useMemo<RowContext>(
    () => ({
      colors,
      compact,
      platform,
      hostKey,
      cwd: cwd ?? undefined,
      attachmentsFor: (row) => {
        // 乐观行自带当次提交的附件快照，绝不回落全局文本查表串显历史附件。
        if (row.optimisticAttachments !== undefined) {
          return row.optimisticAttachments.length > 0 ? row.optimisticAttachments : EMPTY_ATTACHMENTS;
        }
        const found = sentAttachments(
          {
            ...row,
            matchedMessageId: matchedMessageIds?.get(row.key),
            rowKey: row.key,
            seqStart: row.seqStart,
            epoch: chat.epoch ?? null,
          },
          attachmentScopeKey,
        );
        return found.length > 0 ? found : EMPTY_ATTACHMENTS;
      },
      openChat: onOpenChat,
      openBotChat: onOpenBotChat,
      agentId,
      botId: botId ?? null,
      voice: canSpeak && voice ? voice.name : undefined,
      highlightKey: findOpen ? activeFoundKey : bookmarkHighlight,
      useDraft: onUseDraft,
      sendPrompt: onSendPrompt,
      openInPaseo: onOpenInPaseo,
      quoteMessage: onQuote,
      bookmarkMessage: onBookmark,
      bookmarkedRows,
    }),
    [colors, compact, platform, hostKey, attachmentScopeKey, matchedMessageIds, chat.epoch, cwd, onOpenChat, onOpenBotChat, agentId, botId, voice, findOpen, activeFoundKey, onUseDraft, onSendPrompt, onOpenInPaseo, onQuote, onBookmark, bookmarkedRows, bookmarkHighlight],
  );

  // A bot that reads its replies aloud reads each one as it finishes, while its chat is open.
  const latestCopy = layout.auxiliaryFooter?.copy ?? "";
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running && voice?.readReplies && latestCopy) speak(latestCopy, latestCopy, voice.name);
    wasRunning.current = running;
  }, [running, voice, latestCopy]);
  useEffect(() => () => stopSpeaking(), []);

  const renderItem = useCallback(({ item }: ListRenderItemInfo<StreamLayoutItem>) => <StreamItem item={item} context={context} typeVersion={typeVersion} />, [context, typeVersion]);

  const auxiliary = (
    <View>
      {running || starting ? (
        <WorkingIndicator colors={colors} startedAt={chat.agent?.activeTurn?.startedAt} label={starting && !running ? t("chat.starting") : undefined} />
      ) : layout.auxiliaryFooter ? (
        <CompletedTurnFooter colors={colors} footer={layout.auxiliaryFooter} voice={context.voice} />
      ) : null}
      {permissions.length > 0 ? (
        <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, alignSelf: "center", paddingHorizontal: 8 }}>
          <View style={{ gap: 12 }}>
            <View style={{ gap: 8 }}>
              {permissions.map((permission) => (
                <PermissionCard key={permission.id} colors={colors} permission={permission} api={api} agentId={agentId} compact={compact} botId={botId} cwd={cwd} />
              ))}
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );

  const olderSpinner = chat.loadingOlder ? (
    <View style={{ paddingVertical: 12, alignItems: "center" }}>
      <ActivityIndicator size="small" color={colors.foregroundMuted} />
    </View>
  ) : null;

  return (
    <View
      ref={containerRef}
      collapsable={false}
      style={{ flex: 1, minHeight: 0, overflow: "hidden", backgroundColor: colors.surface0 }}
      {...(platform === "web" ? {
        onWheel: () => { initialFollow.current = false; pendingRestoreRef.current = null; },
        onTouchStart: () => { initialFollow.current = false; pendingRestoreRef.current = null; },
        onPointerDown: () => { initialFollow.current = false; pendingRestoreRef.current = null; },
        onKeyDown: (event: { key?: string; nativeEvent?: { key?: string } }) => {
          if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key ?? event.nativeEvent?.key ?? "")) {
            initialFollow.current = false;
            pendingRestoreRef.current = null;
          }
        },
      } : {})}
    >
      {revealBookmark ? <View style={{ padding: 10, gap: 8, flexDirection: "row", flexWrap: "wrap", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <Text style={{ flex: 1, minWidth: 160, color: colors.foregroundMuted, fontSize: ui(13) }}>{chat.error ? t("chat.bookmarkError") : bookmarkPages >= bookmarkBudget ? t("chat.bookmarkSearched", { pages: bookmarkPages }) : t("chat.findingBookmark")}</Text>
        {bookmarkPages >= bookmarkBudget ? <SecondaryButton colors={colors} label={t("chat.keepLooking")} onPress={() => setBookmarkBudget((value) => value + 25)} /> : null}
        <SecondaryButton colors={colors} label={t("common.cancel")} onPress={() => onRevealComplete?.()} />
      </View> : null}
      {findOpen ? (
        <FindBar
          colors={colors}
          query={query}
          position={position + 1}
          total={matches.length}
          busy={olderPages > 0}
          onQuery={setQuery}
          onOlder={findOlder}
          onNewer={findNewer}
          onClose={() => onCloseFind?.()}
        />
      ) : null}
      {inverted ? (
        <FlatList
          ref={list}
          data={data}
          extraData={typeVersion}
          inverted={inverted}
          keyExtractor={(item) => item.row.key}
          renderItem={renderItem}
          ListHeaderComponent={auxiliary}
          ListFooterComponent={olderSpinner}
          style={{ flex: 1 }}
          contentContainerStyle={{ flexGrow: 1, paddingHorizontal: compact ? 12 : 16, paddingVertical: 0 }}
          onScroll={onScroll}
          scrollEventThrottle={16}
          onContentSizeChange={onContentSizeChange}
          onLayout={onLayout}
          maintainVisibleContentPosition={platform === "ios" ? { minIndexForVisible: 0, autoscrollToTopThreshold: 0 } : undefined}
          initialNumToRender={12}
          windowSize={10}
          removeClippedSubviews={false}
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            // Rows outside the rendered window: jump near it, then land on it once it renders.
            list.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
            if (scrollRetry.current.timer) clearTimeout(scrollRetry.current.timer);
            if (scrollRetry.current.attempts >= 3) return;
            scrollRetry.current.attempts += 1;
            scrollRetry.current.timer = setTimeout(() => list.current?.scrollToIndex({ index, animated: true, viewPosition: 0.3 }), 100);
          }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={chatKeyboardDismissMode(platform)}
          showsVerticalScrollIndicator
        />
      ) : (
        <ScrollView
          ref={webList}
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{ flexGrow: 1, paddingHorizontal: compact ? 12 : 16, paddingTop: 16, paddingBottom: 16 }}
          onScroll={onScroll}
          scrollEventThrottle={16}
          onContentSizeChange={onContentSizeChange}
          onLayout={onLayout}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={chatKeyboardDismissMode(platform)}
          showsVerticalScrollIndicator
        >
          {olderSpinner}
          {data.map((item) => {
            const sourceKey = item.row.kind === "assistant" || item.row.kind === "genui" ? (item.row.sourceRowKey ?? item.row.key) : item.row.key;
            const isFirst = item.row.kind === "assistant" || item.row.kind === "genui" ? (item.row.isFirstSegment ?? true) : true;
            return (
              <View key={item.row.key} collapsable={false} {...({ dataSet: { rowKey: item.row.key } } as object)}>
                {isFirst && sourceKey !== item.row.key ? (
                  <View collapsable={false} {...({ dataSet: { rowKey: sourceKey } } as object)}>
                    <StreamItem item={item} context={context} typeVersion={typeVersion} />
                  </View>
                ) : (
                  <StreamItem item={item} context={context} typeVersion={typeVersion} />
                )}
              </View>
            );
          })}
          {auxiliary}
        </ScrollView>
      )}
      {platform === "web" ? <SelectionMenu colors={colors} containerRef={containerRef} markdownByRowKey={markdownByRowKey} onQuoteDraft={onUseDraft} /> : null}
      <ScrollToBottomButton colors={colors} visible={!nearBottom && data.length > 0} onPress={() => scrollToBottom(true)} />
      {chat.error && !chat.loading ? <SyncErrorCallout colors={colors} retrying={chat.retrying} onRetry={chat.retry} /> : null}
      {chat.agent?.archivedAt ? (
        <ArchivedCallout
          colors={colors}
          compact={compact}
          onRestore={onRestoreArchived}
          onContinueNewChat={onContinueArchived}
        />
      ) : null}
      {chat.loading && layout.items.length === 0 ? (
        <View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.surface0, alignItems: "center", justifyContent: "center", zIndex: 40 }}>
          <ActivityIndicator size="large" color={colors.foregroundMuted} />
        </View>
      ) : null}
    </View>
  );
}

/** A row renders again only when its layout item (or the type scale) changes. */
const StreamItem = memo(function StreamItem({ item, context, typeVersion }: { item: StreamLayoutItem; context: RowContext; typeVersion: number }) {
  const sourceKey = item.row.kind === "assistant" || item.row.kind === "genui" ? (item.row.sourceRowKey ?? item.row.key) : item.row.key;
  const isScrollTarget = item.row.kind === "assistant" || item.row.kind === "genui" ? (item.row.isFirstSegment ?? true) : true;
  const highlighted = Boolean(context.highlightKey) && (context.highlightKey === item.row.key || context.highlightKey === sourceKey);
  return (
    <>
      {/* Rows read Paseo's font sizes while rendering; a size change remounts them. */}
      <RowFrame key={typeVersion} gapBelow={item.gapBelow} highlight={highlighted ? context.colors.surface2 : undefined} scrollTarget={isScrollTarget}>
        <RowContent row={item.row} context={context} compactBottom={item.compactBottom} />
      </RowFrame>
      {item.footer ? <CompletedTurnFooter colors={context.colors} footer={item.footer} voice={context.voice} /> : null}
    </>
  );
});

function isReducedMotion(): boolean {
  try {
    return typeof prefersReducedMotion === "function" && prefersReducedMotion();
  } catch {
    return false;
  }
}

/** 精致化回到底部按钮：36x36 细边框悬浮圆钮，尊重系统减弱动效偏好。 */
function ScrollToBottomButton({ colors, visible, onPress }: { colors: Colors; visible: boolean; onPress(): void }) {
  const { t } = useI18n();
  const reduced = isReducedMotion();
  const opacity = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const [mounted, setMounted] = useState(visible);
  useEffect(() => {
    if (visible) setMounted(true);
    if (Platform.OS === "android" || reduced) {
      opacity.setValue(visible ? 1 : 0);
      if (!visible) setMounted(false);
      return;
    }
    const animation = Animated.timing(opacity, { toValue: visible ? 1 : 0, duration: 160, useNativeDriver: Platform.OS !== "web" });
    animation.start(({ finished }) => finished && !visible && setMounted(false));
    return () => animation.stop();
  }, [visible, opacity, reduced]);
  if (!mounted) return null;
  const tokens = nativeTokens(colors);
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 16, alignItems: "center" }}>
      <Animated.View style={{ opacity }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("chat.scrollToBottom")}
          {...tooltip(t("chat.scrollToBottom"))}
          onPress={onPress}
          style={({ pressed }) => ({
            width: 36,
            height: 36,
            borderRadius: 18,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: pressed ? colors.surface2 : colors.surface1,
            alignItems: "center",
            justifyContent: "center",
            shadowColor: tokens.dark ? "rgba(0, 0, 0, 0.35)" : "rgba(0, 0, 0, 0.08)",
            shadowOffset: { width: 0, height: 2 },
            shadowRadius: tokens.dark ? 6 : 8,
            shadowOpacity: 1,
            elevation: 2,
          })}
        >
          <Icon name="ChevronDown" size={18} color={colors.foreground} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

/** agent-panel.tsx TimelineSyncErrorCallout. */
function SyncErrorCallout({ colors, retrying, onRetry }: { colors: Colors; retrying: boolean; onRetry(): void }) {
  const { t } = useI18n();
  return (
    <View style={{ width: "100%", alignItems: "center", paddingHorizontal: 16, paddingTop: 8 }}>
      <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.statusDanger,
            borderRadius: 16,
            paddingVertical: 8,
            paddingHorizontal: 16,
          }}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: ui(14) }}>{t("chat.syncError")}</Text>
          <SecondaryButton colors={colors} label={retrying ? t("common.retrying") : t("common.retry")} disabled={retrying} onPress={onRetry} />
        </View>
      </View>
    </View>
  );
}

/**
 * 已归档会话提示条：通过官方 SDK `paseo.agents.ref(id).reload()` 真·取消归档恢复会话；
 * 若底层 Provider 会话已失效导致 `reload()` 失败，则引导降级为「携带上下文继续新聊」。
 */
function ArchivedCallout({
  colors,
  compact,
  onRestore,
  onContinueNewChat,
}: {
  colors: Colors;
  compact: boolean;
  onRestore?: () => Promise<void>;
  onContinueNewChat?: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [restoring, setRestoring] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const handleRestore = async () => {
    if (!onRestore || restoring || continuing) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      await onRestore();
    } catch (error) {
      setRestoreError(errorText(error));
    } finally {
      setRestoring(false);
    }
  };

  const handleContinue = async () => {
    if (!onContinueNewChat || restoring || continuing) return;
    setContinuing(true);
    try {
      await onContinueNewChat();
    } catch {
      // 错误提示交由上层 toast 处理
    } finally {
      setContinuing(false);
    }
  };

  return (
    <View style={{ width: "100%", alignItems: "center", paddingHorizontal: 16, paddingTop: 12 }}>
      <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH }}>
        <View
          style={{
            gap: 10,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: restoreError ? colors.statusDanger : nativeTokens(colors).borderAccent,
            borderRadius: 16,
            paddingVertical: compact ? 12 : 14,
            paddingHorizontal: compact ? 14 : 18,
          }}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: ui(14), flexShrink: 1 }}>{t("chat.archived")}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              {onRestore ? (
                <CardButton
                  colors={colors}
                  primary={!restoreError}
                  icon="ArchiveRestore"
                  label={restoring ? t("archive.restoring") : t("archive.restore")}
                  busy={restoring || continuing}
                  spinning={restoring}
                  onPress={() => void handleRestore()}
                />
              ) : null}
              {onContinueNewChat ? (
                restoreError ? (
                  <CardButton
                    colors={colors}
                    primary
                    icon="MessageSquarePlus"
                    label={continuing ? t("archive.continuing") : t("archive.continueNewChat")}
                    busy={restoring || continuing}
                    spinning={continuing}
                    onPress={() => void handleContinue()}
                  />
                ) : (
                  <SecondaryButton
                    colors={colors}
                    label={continuing ? t("archive.continuing") : t("archive.continueNewChat")}
                    disabled={restoring || continuing}
                    onPress={() => void handleContinue()}
                  />
                )
              ) : null}
            </View>
          </View>
          {restoreError ? (
            <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: ui(12) }}>
              {t("archive.restoreFailed", { error: restoreError })}
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  );
}

export type { StreamRow };
