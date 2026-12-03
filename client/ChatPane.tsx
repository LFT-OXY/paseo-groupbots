import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View, type LayoutRectangle } from "react-native";
import type { toWire } from "../shared/attachments";
import { BOT_LABEL, botSettings, type Bot, type ChatDensity, type ChatModelOverride } from "../shared/bot";
import { displayTitle, resolveChatTitle } from "../shared/chat";
import { quoteMessage, type MessageBookmark } from "../shared/bookmarks";
import {
  ASKED_BY_LABEL,
  ASKED_IN_LABEL,
  TRANSFERRED_FROM_BOT_LABEL,
  TRANSFERRED_FROM_CHAT_LABEL,
  TRANSFERRED_FROM_TITLE_LABEL,
} from "../shared/handoff";
import { Avatar } from "./Avatar";
import { delegationState, type DelegationVisualState } from "./chat-directory";
import { Composer } from "./chat/Composer";
import { ChatStream } from "./chat/Stream";
import { BookmarksSheet, useMessageBookmarks } from "./chat/Bookmarks";
import { pendingBookmarkReveal, requestBookmarkReveal, takeBookmarkReveal } from "./chat/bookmark-reveal";
import { insertDraftText, useDraftStore } from "./chat/composer/drafts";
import { activeTurnBehaviorFor, composerDraftKey } from "./chat/composer/logic";
import { useSendBehavior } from "./chat/composer/storage";
import {
  commitPaneOptimisticReconcile,
  createOptimisticLedger,
  enqueueOptimistic,
  maxEntrySeq,
  optimisticChatKey,
  reconcileOptimisticForPane,
  registerOptimisticPane,
  removeOptimistic,
  useOptimisticMessages,
} from "./chat/optimistic";
import type { StreamEntry } from "./chat/stream/model";
import type { PaseoAgent, PaseoAgentSendOptions } from "./paseo";
import { forgetSent, newMessageId, rememberSent } from "./sent-attachments";
import { useDelegations, type BotHost } from "./data";
import { errorText, nativeTokens, withAlpha } from "./native";
import { ui } from "./typography";
import { measureAnchor } from "./ui/Menu";
import { listenForFind } from "./web";
import type { ChatState } from "./useChat";
import { HeaderButton } from "./ui/HeaderButton";
import { useI18n } from "./i18n";

type Colors = PluginTheme["colors"];

export interface ChatPaneProps {
  colors: Colors;
  bot: Bot;
  host: BotHost;
  chat: ChatState;
  chatId: string | null;
  panelOpen: boolean;
  hostHeader?: boolean;
  layout: { compact: boolean; platform: "ios" | "android" | "web" };
  keyboardOpen: boolean;
  /** Bumps when Paseo's font sizes change, so list rows re-render. */
  typeVersion: number;
  /** Whether the hosting surface is currently visible on screen. */
  visible?: boolean;
  /** 新建会话页的隔离键（避免同 Bot 多个新建草稿共享乐观队列）。 */
  draftId?: string | null;
  /** 全局会话排版密度。 */
  density?: ChatDensity;
  /** 是否启用 GenUI 渲染兼容。 */
  enableGenUi?: boolean;
  /** 自定义会话名称映射（key 为 `${hostKey}:${chatId}`）。 */
  chatTitles?: Readonly<Record<string, string>>;
  /** 重命名当前会话（仅已有 chatId 时有效）。 */
  onRenameChat?(): void;
  /** 在 Paseo 原生视图中打开当前会话。 */
  onOpenInPaseo?(): void;
  onBack?(): void;
  onBotMenu(anchor: LayoutRectangle | null): void;
  onTogglePanel(): void;
  /** Creates the chat with its first message. */
  onStart(message: OutgoingMessage): Promise<void>;
  /** Shows another chat of this bot (a routine run's own chat). */
  onOpenChat(chatId: string): void;
  /** 强制在 Bots 内嵌视图打开同 Bot 的另一会话（用于跨会话书签定位与跨服务商续聊跳转）。 */
  onOpenChatInBots?(chatId: string): void;
  /** 跨服务商续聊创建成功后由父层校验当前选中会话与可见性再决定是否导航。 */
  onForkedChat?(sourceAgentId: string, newAgentId: string): void;
  onOpenBotChat?(botId: string, chatId: string): void;
  /** 已归档会话一键真恢复（reload）。 */
  onRestoreArchived?(): Promise<void>;
  /** 已归档会话携带上下文继续新聊（fork 兜底）。 */
  onContinueArchived?(): Promise<void>;
  /** 1v1 私聊一键「+ 拉人升群」（传入时在顶栏右侧显示入口按钮）。 */
  onPromoteToGroup?(): void;
  /** 从协作群一键跳转查看子会话时，提供返回原群的面包屑上下文。 */
  returnToGroup?: { roomId: string; roomName: string } | null;
  onReturnToGroup?(): void;
}

export interface SourceBreadcrumbInfo {
  kind: "delegated" | "transferred";
  botId: string;
  botName: string;
  chatId: string;
  title: string | null;
}

/** 从会话 labels 解析来源面包屑（优先委派来源，其次跨组转交来源）。 */
export function resolveSourceBreadcrumb(
  labels: Record<string, string> | undefined,
  bots: readonly Pick<Bot, "id" | "name">[],
): SourceBreadcrumbInfo | null {
  if (!labels) return null;
  const findBotName = (id: string) => bots.find((entry) => entry.id === id)?.name ?? id;
  const askedBy = labels[ASKED_BY_LABEL];
  const askedIn = labels[ASKED_IN_LABEL];
  if (askedBy && askedIn) {
    return {
      kind: "delegated",
      botId: askedBy,
      botName: findBotName(askedBy),
      chatId: askedIn,
      title: null,
    };
  }
  const transferredBot = labels[TRANSFERRED_FROM_BOT_LABEL];
  const transferredChat = labels[TRANSFERRED_FROM_CHAT_LABEL];
  if (transferredBot && transferredChat) {
    const rawTitle = labels[TRANSFERRED_FROM_TITLE_LABEL]?.trim() || null;
    return {
      kind: "transferred",
      botId: transferredBot,
      botName: findBotName(transferredBot),
      chatId: transferredChat,
      title: rawTitle ? displayTitle(rawTitle) : null,
    };
  }
  return null;
}

export interface OutgoingMessage {
  text: string;
  messageId: string;
  images: { data: string; mimeType: string }[];
  attachments: ReturnType<typeof toWire>["attachments"];
  modelOverride?: ChatModelOverride | null;
}

export function ChatPane({ colors, bot, host, chat, chatId, panelOpen, layout, keyboardOpen, typeVersion, visible = true, hostHeader = false, draftId = null, density = "normal", enableGenUi = false, chatTitles, onRenameChat, onOpenInPaseo, onBack, onBotMenu, onTogglePanel, onStart, onOpenChat, onOpenChatInBots, onForkedChat, onOpenBotChat, onRestoreArchived, onContinueArchived, onPromoteToGroup, returnToGroup = null, onReturnToGroup }: ChatPaneProps) {
  const { t } = useI18n();
  const settings = useSettings(botSettings);
  const allBots = settings.status === "ready" ? settings.values.bots : [];
  const [modelOverride, setModelOverride] = useState<ChatModelOverride | null>(null);
  const [submitNonce, setSubmitNonce] = useState(0);
  const [delegationsOpen, setDelegationsOpen] = useState(false);
  useEffect(() => {
    setModelOverride(null);
    setDelegationsOpen(false);
  }, [bot.id, chatId]);

  const sourceBreadcrumb = useMemo(
    () => resolveSourceBreadcrumb(chat.agent?.labels, allBots),
    [chat.agent?.labels, allBots],
  );
  const sourceChatTitleQuery = useQuery({
    queryKey: ["paseo-bots", "source-chat-title", host.key, sourceBreadcrumb?.chatId ?? ""],
    enabled: Boolean(host.api && sourceBreadcrumb && !sourceBreadcrumb.title),
    staleTime: 60_000,
    queryFn: async () => {
      if (!host.api || !sourceBreadcrumb) return null;
      const handle = host.api.agents.ref(sourceBreadcrumb.chatId);
      const cached = handle.current();
      if (cached?.title?.trim()) return displayTitle(cached.title);
      try {
        const refreshed = await handle.refresh();
        const title = refreshed?.agent?.title?.trim();
        return title ? displayTitle(title) : null;
      } catch {
        return null;
      }
    },
  });
  const delegationsQuery = useDelegations(host, bot.id, chatId);
  const delegations = delegationsQuery.data ?? [];

  const optKey = optimisticChatKey(host.key, bot.id, chatId, draftId);
  const pendingOptimistic = useOptimisticMessages(optKey);
  const paneIdRef = useRef(`pane-${Math.random().toString(36).slice(2, 10)}`);
  const ledgerRef = useRef({ key: optKey, ledger: createOptimisticLedger() });
  if (ledgerRef.current.key !== optKey) {
    ledgerRef.current = { key: optKey, ledger: createOptimisticLedger() };
  }
  useEffect(() => registerOptimisticPane(optKey, paneIdRef.current), [optKey]);
  const chatEpoch = chat.epoch ?? null;
  const baseMaxSeq = useMemo(() => maxEntrySeq(chat.entries as unknown as StreamEntry[]), [chat.entries]);
  const paneReconciled = useMemo(
    () => reconcileOptimisticForPane(chat.entries as unknown as StreamEntry[], pendingOptimistic, ledgerRef.current.ledger, chatEpoch, optKey),
    [chat.entries, pendingOptimistic, chatEpoch, optKey],
  );
  const effectiveChat = useMemo<ChatState>(
    () => (paneReconciled.unreconciled.length === 0 ? chat : { ...chat, entries: paneReconciled.entries as unknown as ChatState["entries"] }),
    [chat, paneReconciled.entries, paneReconciled.unreconciled.length],
  );
  // 当本页面收到真实 timeline 后，仅提交本页面的确认状态；快页面绝不替未同步的慢页面撤下唯一气泡。
  useEffect(() => {
    if (chat.loading || pendingOptimistic.length === 0 || chat.entries.length === 0) return;
    commitPaneOptimisticReconcile(optKey, paneIdRef.current, chat.entries as unknown as StreamEntry[], pendingOptimistic, ledgerRef.current.ledger, chatEpoch);
  }, [chat.loading, chat.entries, pendingOptimistic, optKey, chatEpoch]);
  const sendBehavior = useSendBehavior();
  const running = chat.agent?.status === "running" || chat.agent?.status === "initializing";
  const hasOptimistic = paneReconciled.unreconciled.length > 0;
  const starting = paneReconciled.unreconciled.some((item) => item.status === "starting");
  const empty = chat.entries.length === 0 && !chat.loading && !chat.error && (chat.agent?.pendingPermissions.length ?? 0) === 0;
  const title = resolveChatTitle({ hostKey: host.key, chatId, nativeTitle: chat.agent?.title, chatTitles, fallback: t("chat.newChat") });
  const canFind = chatId !== null && !empty;
  const toast = useToast();
  const saved = useMessageBookmarks(bot.id, host.key, chatId);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [revealBookmark, setRevealBookmark] = useState(() => pendingBookmarkReveal(host.key, bot.id, chatId));
  const showEmpty = (chatId === null && !hasOptimistic) || (chatId !== null && empty && !hasOptimistic && !revealBookmark);
  useEffect(() => { takeBookmarkReveal(host.key, bot.id, chatId); }, [host.key, bot.id, chatId]);
  const [findOpen, setFindOpen] = useState(false);
  const draftStore = useDraftStore();
  useEffect(() => setFindOpen(false), [chatId]);
  // ⌘F / Ctrl+F finds in the open chat on the desktop.
  useEffect(() => (canFind ? listenForFind(() => setFindOpen(true)) : undefined), [canFind]);
  const useDraft = async (text: string) => {
    try { await insertDraftText(draftStore, composerDraftKey(host.key, bot.id, chatId), text); }
    catch (error) { toast.error(errorText(error)); }
  };
  const bumpSubmitNonce = () => setSubmitNonce((nonce) => nonce + 1);
  const sendPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed) throw new Error("Message cannot be empty.");
    if (!host.api || !chatId) throw new Error("Current chat is not ready.");
    const messageId = newMessageId();
    const createdAt = Date.now();
    rememberSent(messageId, trimmed, [], optKey, { epoch: chatEpoch, baseMaxSeq, createdAt });
    enqueueOptimistic(optKey, {
      messageId,
      text: trimmed,
      attachments: [],
      createdAt,
      status: "sending",
      baseMaxSeq,
      baseEpoch: chatEpoch,
    });
    bumpSubmitNonce();
    try {
      const options = {
        messageId,
        activeTurnBehavior: activeTurnBehaviorFor(sendBehavior),
      } as PaseoAgentSendOptions;
      await host.api.agents.ref(chatId).send(trimmed, options);
      chat.syncNow?.();
    } catch (error) {
      removeOptimistic(optKey, messageId);
      forgetSent(messageId);
      throw error;
    }
  };
  const openBookmark = (bookmark: MessageBookmark) => {
    setBookmarksOpen(false);
    setFindOpen(false);
    if (bookmark.chatId === chatId) setRevealBookmark(bookmark);
    else { requestBookmarkReveal(bookmark); (onOpenChatInBots ?? onOpenChat)(bookmark.chatId); }
  };

  return (
    <View style={{ flex: 1, minHeight: 0, overflow: "hidden", backgroundColor: colors.surface0 }}>
      <Header
        colors={colors}
        hostHeader={hostHeader}
        title={title}
        subtitle={bot.name}
        hostBadge={host.isLocal ? null : host.label}
        compact={layout.compact}
        panelOpen={panelOpen}
        onRenameChat={chatId !== null ? onRenameChat : undefined}
        onBack={onBack}
        onMenu={onBotMenu}
        onTogglePanel={onTogglePanel}
        onFind={canFind ? () => setFindOpen((open) => !open) : undefined}
        onBookmarks={() => setBookmarksOpen(true)}
        onPromoteToGroup={onPromoteToGroup}
      />
      {returnToGroup && onReturnToGroup ? (
        <ReturnToGroupBar
          colors={colors}
          roomName={returnToGroup.roomName}
          onPress={onReturnToGroup}
        />
      ) : null}
      {sourceBreadcrumb ? (
        <SourceBreadcrumbBar
          colors={colors}
          source={sourceBreadcrumb}
          resolvedTitle={resolveChatTitle({
            hostKey: host.key,
            chatId: sourceBreadcrumb.chatId,
            nativeTitle: sourceBreadcrumb.title ?? sourceChatTitleQuery.data,
            chatTitles,
            fallback: sourceBreadcrumb.chatId.slice(0, 8),
          })}
          onPress={onOpenBotChat ? () => onOpenBotChat(sourceBreadcrumb.botId, sourceBreadcrumb.chatId) : undefined}
        />
      ) : null}
      {delegations.length > 0 ? (
        <DelegationsBar
          colors={colors}
          hostKey={host.key}
          chatTitles={chatTitles}
          delegations={delegations}
          bots={allBots}
          expanded={delegationsOpen}
          onToggle={() => setDelegationsOpen((open) => !open)}
          onOpenBotChat={onOpenBotChat}
        />
      ) : null}
      {showEmpty ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 }}>
          <Avatar avatar={bot.avatar} size={56} />
          <Text style={{ color: colors.foreground, fontSize: ui(18), fontWeight: "500" }}>{bot.name}</Text>
          {bot.description ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: ui(14), textAlign: "center", maxWidth: 420 }}>{bot.description}</Text>
          ) : null}
        </View>
      ) : (
        <ChatStream key={chatId ?? "new"} colors={colors} chat={effectiveChat} api={host.api} agentId={chatId} compact={layout.compact} platform={layout.platform} typeVersion={typeVersion} visible={visible} density={density} enableGenUi={enableGenUi} starting={starting} hostKey={host.key} attachmentScopeKey={optKey} matchedMessageIds={paneReconciled.matchedByRowKey} submitNonce={submitNonce} onSendPrompt={sendPrompt} onOpenInPaseo={onOpenInPaseo} onOpenChat={onOpenChat} onOpenBotChat={onOpenBotChat} onRestoreArchived={onRestoreArchived} onContinueArchived={onContinueArchived} voice={bot.voice} findOpen={findOpen} onCloseFind={() => setFindOpen(false)} onUseDraft={(text) => void useDraft(text)}
          onQuote={(row) => {
            const fullText = row.kind === "user" ? row.text : (row.sourceText ?? (row.kind === "assistant" ? row.text : `\`\`\`${row.language}\n${row.code}\n\`\`\``));
            const role = row.kind === "user" ? "user" : "assistant";
            try { void useDraft(quoteMessage(fullText, role)); } catch (error) { toast.error(errorText(error)); }
          }}
          bookmarkedRows={saved.savedRows}
          onBookmark={saved.ready && chatId ? (row, keep) => {
            const rowKey = row.kind === "assistant" || row.kind === "genui" ? (row.sourceRowKey ?? row.key) : row.key;
            const role = row.kind === "user" ? "user" : "assistant";
            // 书签存原始原生标题（不提前 displayTitle），展示与搜索时由 BookmarksSheet 统一经 resolveChatTitle 格式化一次，避免多层 [前缀] 被剥离两次。
            const rawNativeTitle = (chat.agent?.title ?? "").trim();
            void saved.change({ botId: bot.id, hostId: host.key, chatId, rowKey, role, chatTitle: rawNativeTitle.slice(0, 200), messageAt: row.timestamp, createdAt: new Date().toISOString() }, keep);
          } : undefined}
          revealBookmark={revealBookmark} onRevealComplete={() => setRevealBookmark(null)}
          {...(host.isLocal ? { botId: bot.id } : {})} />
      )}
      <Composer
        colors={colors}
        bot={bot}
        host={host}
        agentId={chatId}
        agent={chat.agent}
        running={running}
        layout={layout}
        keyboardOpen={keyboardOpen}
        draftId={draftId}
        baseMaxSeq={baseMaxSeq}
        chatEpoch={chatEpoch}
        onStart={onStart}
        onSyncNow={chat.syncNow}
        onLocalSubmit={bumpSubmitNonce}
        modelOverride={chatId === null ? modelOverride : null}
        onModelOverrideChange={setModelOverride}
        onRefreshAgent={chat.refreshAgent}
        onOpenChatInBots={onOpenChatInBots ?? onOpenChat}
        onForkedChat={onForkedChat}
        onOpenBotChat={onOpenBotChat}
      />
      {bookmarksOpen ? (
        <BookmarksSheet
          colors={colors}
          botName={bot.name}
          bookmarks={saved.bookmarks}
          chatTitles={chatTitles}
          onOpen={openBookmark}
          onRemove={(bookmark) => void saved.change(bookmark, false)}
          onClose={() => setBookmarksOpen(false)}
        />
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- header

interface HeaderProps {
  colors: Colors;
  title: string;
  subtitle: string;
  /** Host label when the bot runs on another host (Paseo shows it as a badge in the subtitle). */
  hostBadge: string | null;
  compact: boolean;
  panelOpen: boolean;
  hostHeader?: boolean;
  onRenameChat?(): void;
  onBack?(): void;
  onMenu(anchor: LayoutRectangle | null): void;
  onTogglePanel(): void;
  /** Opens or closes find in chat; absent while there's nothing to find. */
  onFind?: () => void;
  onBookmarks(): void;
  onPromoteToGroup?(): void;
}

// Paseo's workspace header (components/headers/screen-header.tsx, workspace-screen.tsx):
// 36 high on desktop with the title (weight 300) and project name inline; 56 on phones
// with the title (weight 400) over a 12pt subtitle row. Icon buttons are 26 (desktop) or
// 32 (phones) with 16pt glyphs; the back arrow is Paseo's BackHeader (ArrowLeft 20, 44pt box).
function Header({ colors, title, subtitle, hostBadge, compact, panelOpen, onRenameChat, onBack, onMenu, onTogglePanel, onFind, onBookmarks, onPromoteToGroup, hostHeader }: HeaderProps) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const menuButton = useRef<View>(null);
  const [titleHovered, setTitleHovered] = useState(false);
  const openMenu = () => void measureAnchor(menuButton).then(onMenu);
  const separator = <Text style={{ fontSize: ui(12), color: tokens.foregroundExtraMuted }}> · </Text>;
  return (
    <View style={{ height: compact ? (hostHeader ? 44 : 56) : 36, flexDirection: "row", alignItems: "center", gap: compact ? 4 : 8, paddingHorizontal: compact ? (hostHeader ? 12 : 4) : 12, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface0 }}>
      {onBack && !hostHeader ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("chat.backToBots")}
          onPress={onBack}
          style={({ pressed }) => ({ padding: compact ? 12 : 8, borderRadius: 8, backgroundColor: pressed ? tokens.interactionHighlight : "transparent" })}
        >
          <Icon name="ArrowLeft" size={20} color={colors.foregroundMuted} />
        </Pressable>
      ) : null}
      {compact ? (
        <View style={{ flexShrink: 1, gap: 2 }}>
          <Text numberOfLines={1} style={{ fontSize: ui(14), fontWeight: "400", color: colors.foreground }}>
            {title}
          </Text>
          {hostHeader ? null : <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
            {subtitle}
            {hostBadge ? separator : null}
            {hostBadge}
          </Text>}
        </View>
      ) : (
        <>
          {onRenameChat ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("chat.renameHint")}
              onPress={onRenameChat}
              onHoverIn={() => setTitleHovered(true)}
              onHoverOut={() => setTitleHovered(false)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                flexShrink: 1,
                minWidth: 0,
                paddingHorizontal: 4,
                paddingVertical: 2,
                marginHorizontal: -4,
                borderRadius: 6,
                backgroundColor: pressed ? colors.surface2 : titleHovered ? colors.surface1 : "transparent",
              })}
            >
              <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: ui(14), fontWeight: "300", color: colors.foreground }}>
                {title}
              </Text>
              {titleHovered ? <Icon name="Pencil" size={12} color={colors.foregroundMuted} /> : null}
            </Pressable>
          ) : (
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: ui(14), fontWeight: "300", color: colors.foreground }}>
              {title}
            </Text>
          )}
          {subtitle !== title ? (
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: ui(14), color: colors.foregroundMuted }}>
              {subtitle}
              {hostBadge ? ` · ${hostBadge}` : ""}
            </Text>
          ) : null}
        </>
      )}
      {compact ? null : (
        <View ref={menuButton} collapsable={false}>
          <HeaderButton colors={colors} compact={false} icon="Ellipsis" label={t("chat.botActions")} onPress={openMenu} />
        </View>
      )}
      <View style={{ flex: 1 }} />
      {compact ? (
        <View ref={menuButton} collapsable={false}>
          <HeaderButton colors={colors} compact icon="Ellipsis" label={t("chat.botActions")} onPress={openMenu} />
        </View>
      ) : null}
      {onPromoteToGroup ? (
        compact ? (
          <HeaderButton colors={colors} compact icon="UserPlus" label={t("group.promote.button")} onPress={onPromoteToGroup} />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("group.promote.button")}
            onPress={onPromoteToGroup}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              height: 24,
              paddingHorizontal: 8,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: withAlpha(colors.accent, 0.35),
              backgroundColor: pressed ? withAlpha(colors.accent, 0.2) : withAlpha(colors.accent, 0.1),
            })}
          >
            <Icon name="UserPlus" size={12} color={colors.accent} />
            <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.accent }}>
              {t("group.promote.button")}
            </Text>
          </Pressable>
        )
      ) : null}
      {onFind ? <HeaderButton colors={colors} compact={compact} icon="Search" label={t("chat.findInChat")} onPress={onFind} /> : null}
      <HeaderButton colors={colors} compact={compact} icon="Bookmark" label={t("chat.savedMessages")} onPress={onBookmarks} />
      {/* On desktop the open panel owns its close button, so the toggle hides (workspace-explorer-toggle.tsx). */}
      {compact || !panelOpen ? (
        <HeaderButton colors={colors} compact={compact} icon="PanelRight" label={t("chat.showBotSettings")} expanded={panelOpen} onPress={onTogglePanel} />
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- source breadcrumb & delegations

function ReturnToGroupBar({
  colors,
  roomName,
  onPress,
}: {
  colors: Colors;
  roomName: string;
  onPress(): void;
}) {
  const { t } = useI18n();
  const label = t("group.returnToGroup", { name: roomName });
  return (
    <View
      style={{
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        backgroundColor: colors.surface0,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          alignSelf: "flex-start",
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: withAlpha(colors.accent, 0.45),
          backgroundColor: pressed ? withAlpha(colors.accent, 0.22) : withAlpha(colors.accent, 0.12),
        })}
      >
        <Icon name="ArrowLeft" size={13} color={colors.accent} />
        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(12), fontWeight: "600", flexShrink: 1 }}>
          {label}
        </Text>
      </Pressable>
    </View>
  );
}

function SourceBreadcrumbBar({
  colors,
  source,
  resolvedTitle,
  onPress,
}: {
  colors: Colors;
  source: SourceBreadcrumbInfo;
  resolvedTitle: string;
  onPress?: () => void;
}) {
  const { t } = useI18n();
  const label =
    source.kind === "delegated"
      ? t("transfer.breadcrumbDelegated", { bot: source.botName, title: resolvedTitle })
      : t("transfer.breadcrumbTransferred", { bot: source.botName, title: resolvedTitle });
  return (
    <View style={{ paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={!onPress}
        onPress={onPress}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          alignSelf: "flex-start",
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 6,
          backgroundColor: pressed ? colors.surface2 : colors.surface1,
        })}
      >
        <Icon name={source.kind === "delegated" ? "CornerUpLeft" : "Forward"} size={12} color={colors.foregroundMuted} />
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: ui(12), flexShrink: 1 }}>
          {label}
        </Text>
      </Pressable>
    </View>
  );
}

function DelegationsBar({
  colors,
  hostKey,
  chatTitles,
  delegations,
  bots,
  expanded,
  onToggle,
  onOpenBotChat,
}: {
  colors: Colors;
  hostKey: string;
  chatTitles?: Readonly<Record<string, string>>;
  delegations: readonly PaseoAgent[];
  bots: readonly Bot[];
  expanded: boolean;
  onToggle(): void;
  onOpenBotChat?(botId: string, chatId: string): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const runningCount = delegations.filter((agent) => delegationState(agent) === "running").length;
  const attentionCount = delegations.filter((agent) => {
    const state = delegationState(agent);
    return state === "permission" || state === "error";
  }).length;
  const hasAttention = attentionCount > 0;

  const statusMeta = (state: DelegationVisualState): { label: string; color: string } => {
    switch (state) {
      case "permission":
        return { label: t("delegations.status.permission"), color: colors.statusWarning ?? colors.statusDanger };
      case "error":
        return { label: t("delegations.status.error"), color: colors.statusDanger };
      case "running":
        return { label: t("delegations.status.running"), color: colors.accent };
      case "archived":
        return { label: t("delegations.status.archived"), color: colors.foregroundMuted };
      default:
        return { label: t("delegations.status.idle"), color: colors.foregroundMuted };
    }
  };

  return (
    <View style={{ paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface0, gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          alignSelf: "flex-start",
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: hasAttention ? colors.statusDanger : colors.border,
          backgroundColor: pressed ? colors.surface2 : colors.surface1,
        })}
      >
        <Icon name={hasAttention ? "AlertCircle" : "GitBranch"} size={13} color={hasAttention ? colors.statusDanger : colors.foregroundMuted} />
        <Text style={{ color: colors.foreground, fontSize: ui(12), fontWeight: "500" }}>
          {t("delegations.title", { count: delegations.length })}
        </Text>
        {runningCount > 0 ? (
          <Text style={{ color: colors.accent, fontSize: ui(12) }}>
            {`· ${t("delegations.running", { count: runningCount })}`}
          </Text>
        ) : null}
        {hasAttention ? (
          <Text style={{ color: colors.statusDanger, fontSize: ui(12), fontWeight: "500" }}>
            {`· ${t("delegations.attention", { count: attentionCount })}`}
          </Text>
        ) : null}
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={12} color={colors.foregroundMuted} />
      </Pressable>

      {expanded ? (
        <View style={{ borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, overflow: "hidden" }}>
          {delegations.map((subChat, index) => {
            const targetBotId = subChat.labels?.[BOT_LABEL] ?? "";
            const targetBot = bots.find((entry) => entry.id === targetBotId);
            const state = delegationState(subChat);
            const badge = statusMeta(state);
            const chatTitle = resolveChatTitle({ hostKey, chatId: subChat.id, nativeTitle: subChat.title, chatTitles, fallback: t("chat.newChat") });
            return (
              <Pressable
                key={subChat.id}
                accessibilityRole="button"
                accessibilityLabel={`${targetBot?.name ?? targetBotId} ${chatTitle}`}
                disabled={!onOpenBotChat || !targetBotId}
                onPress={() => targetBotId && onOpenBotChat?.(targetBotId, subChat.id)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  borderTopWidth: index === 0 ? 0 : 1,
                  borderTopColor: colors.border,
                  backgroundColor: pressed ? colors.surface2 : "transparent",
                })}
              >
                {targetBot ? <Avatar avatar={targetBot.avatar} size={20} dark={tokens.dark} /> : null}
                <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(12), fontWeight: "500", flexShrink: 0, maxWidth: "35%" }}>
                  {targetBot?.name ?? targetBotId}
                </Text>
                <Text numberOfLines={1} style={{ flex: 1, color: colors.foregroundMuted, fontSize: ui(12) }}>
                  {chatTitle}
                </Text>
                <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 999, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border }}>
                  <Text style={{ color: badge.color, fontSize: ui(11), fontWeight: "500" }}>{badge.label}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
