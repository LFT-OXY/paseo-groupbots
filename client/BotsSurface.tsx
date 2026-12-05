import type { PluginTheme } from "@getpaseo/plugin";
import type { PaseoAgent } from "./paseo";
import type { PluginScreenProps, PluginOpenScreenInput } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, SettingsAction, SettingsCard, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, type LayoutRectangle, Platform, Pressable, Text, View } from "react-native";
import { randomSeed } from "../shared/avatar";
import { applyModelOverride, DEFAULT_BOT_DEFAULTS, DEFAULT_BOT_LIST_UI, EMPTY_LIBRARY, newBotId, newGroupId, presetFromBot, pushHistory, type Bot, type BotGroup, type BotListUi, type BotSettingsValues, type ChatDensity, type Library } from "../shared/bot";
import { saveTeam, tabOf, teamTabs, withoutBot } from "../shared/groups";
import { addImportedBots } from "../shared/library";
import { chatTitleKey, isChatDeleted, MAX_TITLE_CHARS, normalizeChatTitle, resolveChatTitle, setChatTitleOverride, startBotChat, syncBotWorkspaceTitle } from "../shared/chat";
import { moveKey } from "../shared/sidebar";
import { chatTranscript } from "../shared/transcript";
import { chatPurgeHistoryRpc, chatForkWithModelRpc, ensureBotHomeRpc, mountRpc, exportBotRpc, importBotRpc, importTeamRpc, systemPromptRpc } from "../shared/rpc";
import { AvatarTheme } from "./Avatar";
import { botMenuEntries, chatMenuEntries, ExportDialog, NewBotDialog, RenameDialog } from "./BotDialogs";
import { BotSidebar, type ChatMenuContext, type MenuSource, type Selection } from "./BotSidebar";
import { ChatPane, type OutgoingMessage } from "./ChatPane";
import { invalidateBotChatQueries, restoreArchivedAgent, useBotHost, useChatInvalidation, useHostResolver, useProviders, useDeletedChatKeys, type BotHost, type LocalHost } from "./data";
import { takeIntent } from "./intent";
import { LibraryView } from "./library/LibraryView";
import { LibraryNavigation, type LibraryTarget } from "./navigation";
import { chatScreen, chatSelectionKey, libraryScreen as libraryRoute, libraryTarget, startedChat, rememberStartedChat, claimAutomaticChat, retryAutomaticChat, parentScreen, teamMapScreen, talentScreen, markBotDeleted, isDeletedBotRoute, type BotScreen } from "./screen-navigation";
import { Splash } from "./Splash";
import { TeamMap } from "./teams/TeamMap";
import { TeamSheet } from "./teams/TeamSheet";
import type { ProviderLabelEntry } from "./model-label";
import { botFromDraft, defaultsFromDraft, joinTeam } from "./new-bot-draft";
import { TeamFileDialog } from "./teams/TeamFileDialog";
import { TeamTabsRow, TeamTabSwitcher } from "./teams/TeamTabs";
import { ResizeHandle, SlideOver } from "./ui/Columns";
import { hasTouchScreen } from "./web";
import { fitColumns, isTouchLayout } from "../shared/layout";
import { confirmDialog, errorText, nativeTokens } from "./native";
import { measureAnchor, MenuProvider, useMenu } from "./ui/Menu";
import { useTooltipTheme } from "./ui/Tooltip";
import { homeIndicatorInset, useKeyboardHeight } from "./keyboard";
import { handoffSentAttachments, newMessageId } from "./sent-attachments";
import { BotPanel, botSectionTitle, type SectionId } from "./panel/BotPanel";
import { useBotSettings } from "./useBotSettings";
import { fullTimeline, useChat } from "./useChat";
import { newUuid } from "../shared/uuid";
import { ui, useTypeScale } from "./typography";
import { mergeBotEdit, type BotEdit } from "../shared/bot-edits";
import { useSurfaceVisibility } from "./useSurfaceVisibility";
import { useDraftStore, clearQueuedMessages } from "./chat/composer/drafts";
import { composerDraftKey } from "./chat/composer/logic";
import { beginDraftCreation } from "./chat/composer/draft-creation";
import { copyOptimisticTo, enqueueOptimistic, optimisticChatKey, recordDraftStarted, removeOptimistic, useDraftStartedChatId } from "./chat/optimistic";
import { setI18nHostScope, syncLanguagePreference, useI18n } from "./i18n";
import { applyPendingChatTitles, mergeSidebarUi } from "./ui-state";
import { DEFAULT_GROUP_LOOP_CAP, groupDeleteRoomRpc, groupGetRpc, groupListRpc, type GroupRoomSummary } from "../shared/group-room";
import { botRoomMemberships, precheckBotRooms, removeBotFromRooms } from "./group/bot-removal";
import { GROUP_ROOMS_QUERY_KEY, groupRoomQueryKey, useGroupActions, useGroupRoomSnapshot, useGroupRooms } from "./group/data";
import { StreamSidebar } from "./group/StreamSidebar";
import { useGroupUnread } from "./group/unread";
import { loadConversationContext, stripConversationContext } from "./chat/composer/conversation-context";
import { TalentDirectoryView } from "./group/TalentDirectoryView";
import { GroupChatPane } from "./group/GroupChatPane";
import { bindViewMemoryStorage, isGroupListSettled, getLastActiveView, setLastActiveView, resolveLastActiveView, clearGroupViewMemory, clearDirectViewMemory } from "./lib/view-memory";
import { clearScrollMemory, directScrollMemoryKey, groupScrollMemoryKey } from "./lib/scroll-memory";
import { groupDraftKey, groupDrafts } from "./group/drafts";
import { useDeviceStorage } from "./chat/composer/storage";
import { blockChatSends, unblockChatSends } from "./chat/composer/deletion";
import { isQueuePaused, setQueuePaused } from "./chat/composer/queue-pause";
import { stopAgent } from "./stop-agent";
import { archiveAndPersistDeletedChat, assertChatNotDeleted, bindChatDeletionStorage, deleteChatUi, getPendingChatDeletions, isChatDeletionPending, isChatDeletionStorageReady, latestDeletedChatKeys, subscribeChatDeletions } from "./lib/delete-chat";
import { MarkdownHostProvider } from "./Markdown";
import { CreateGroupDialog, PickDirectBotDialog, PromoteToGroupDialog } from "./group/GroupDialogs";

type Colors = PluginTheme["colors"];

const SETUP_PROMPT =
  "Let's set you up. Interview me one short question at a time about what I want from you, how I like to work, and what you should never do. " +
  "Then propose standing instructions for yourself and a starting MEMORY.md. Write the memory file once I confirm, and give me the instructions to paste into your Soul settings.";

/** Autosave delay after the last edit in the settings panel. */
const SAVE_DELAY_MS = 600;
// SDK 未暴露设备本机标识；只缓存用户明确确认过的宿主，不按标签或 isLocal 猜测。
const confirmedDeviceHosts = new Set<string>();

interface BotsSurfaceProps extends PluginScreenProps {
  screen?: BotScreen;
  openScreen?(input: PluginOpenScreenInput): void;
  openSettings?(id?: string): void;
}

export function BotsSurface(props: BotsSurfaceProps) {
  const { colors } = props.theme;
  useTooltipTheme(colors);
  return (
    <MenuProvider colors={colors} compact={props.layout.compact}>
      <AvatarTheme dark={nativeTokens(colors).dark}>
        <BotsSurfaceContent {...props} />
      </AvatarTheme>
    </MenuProvider>
  );
}


function BotsSurfaceContent({ theme, layout, host, navigation, params, screen = "bots", openScreen, openSettings }: BotsSurfaceProps) {
  const { colors } = theme;
  const { t, bi } = useI18n();
  const { settings, latest, commit } = useBotSettings();
  const toast = useToast();
  const menu = useMenu();
  const surfaceVisibility = useSurfaceVisibility();
  const queryClient = useQueryClient();
  const localHost: LocalHost = { id: host.id, label: host.label };
  const localBotHost = useBotHost(null, localHost);
  const localProviders = useProviders(localBotHost);
  const resolveHost = useHostResolver(localHost);
  const draftStore = useDraftStore();
  const deviceStorage = useDeviceStorage();
  const purgeChatHistory = useRpc(chatPurgeHistoryRpc);
  const [deletionVersion, setDeletionVersion] = useState(0);
  useEffect(() => subscribeChatDeletions(() => setDeletionVersion((value) => value + 1)), []);
  const deletionHostKeys = settings.status === "ready" ? [...new Set([host.id, ...settings.values.bots.map((bot) => resolveHost(bot.hostId).key)])] : [host.id];
  const deletionHostSignature = JSON.stringify(deletionHostKeys);
  useEffect(() => {
    let alive = true;
    void Promise.all(deletionHostKeys.map((hostKey) => bindChatDeletionStorage(hostKey, deviceStorage)))
      .catch((error: unknown) => { if (alive) toast.error(errorText(error)); });
    return () => { alive = false; };
  }, [deletionHostSignature, deviceStorage]);
  const deleteGroupRoom = useRpc(groupDeleteRoomRpc);
  const listGroupRooms = useRpc(groupListRpc);
  const getGroupRoom = useRpc(groupGetRpc);
  const [memoryReady, setMemoryReady] = useState(false);
  const [viewRestored, setViewRestored] = useState(false);
  const restoredMemory = useRef(false);
  const exportBot = useRpc(exportBotRpc);
  const importBot = useRpc(importBotRpc);
  const importTeam = useRpc(importTeamRpc);
  const forkWithModel = useRpc(chatForkWithModelRpc);
  const [archiveUndo, setArchiveUndo] = useState<{ bot: Bot; host: BotHost; chatId: string; title: string } | null>(null);
  const [undoingArchive, setUndoingArchive] = useState(false);
  const [botArchiveUndo, setBotArchiveUndo] = useState<{ botId: string; name: string } | null>(null);

  // v5 会话流模式与协作群状态（经典模式下全部惰性静默）
  const workspaceMode = settings.status === "ready" ? (settings.values.ui?.workspaceMode ?? "classic") : "classic";
  const isStreamMode = workspaceMode === "stream";
  const [activeGroupRoomId, setActiveGroupRoomId] = useState<string | null>(null);
  const initialReturnToGroup = (): { roomId: string; roomName: string } | null =>
    params.returnGroupId && params.returnGroupName
      ? { roomId: params.returnGroupId, roomName: params.returnGroupName }
      : null;
  const [returnToGroup, setReturnToGroup] = useState<{ roomId: string; roomName: string } | null>(initialReturnToGroup);
  const [talentOpen, setTalentOpen] = useState(() => params.view === "talent");
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [pickingDirectBot, setPickingDirectBot] = useState(false);
  const [promoting, setPromoting] = useState<{ bot: Bot; chatId: string | null; title: string } | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<{ roomId: string; name: string } | null>(null);
  const groupRoomsQuery = useGroupRooms(settings.status === "ready" && !!settings.values.ui?.showArchived, isStreamMode);
  const activeGroupQuery = useGroupRoomSnapshot(isStreamMode ? activeGroupRoomId : null);
  const groupActions = useGroupActions();

  useEffect(() => {
    if (!archiveUndo) return;
    const timer = setTimeout(() => setArchiveUndo(null), 5000);
    return () => clearTimeout(timer);
  }, [archiveUndo]);
  useEffect(() => {
    if (!botArchiveUndo) return;
    const timer = setTimeout(() => setBotArchiveUndo(null), 6000);
    return () => clearTimeout(timer);
  }, [botArchiveUndo]);

  const routed = layout.compact && !!openScreen;
  const initialSelection = (): Selection | null => params.botId ? { botId: params.botId, chatId: params.chatId || startedChat(host.id, params.draftId), ...(params.prompt ? { prompt: params.prompt, title: params.chatTitle } : {}) } : null;
  const initialPanel = () => ({ open: screen === "bot-settings" || screen === "bot-section" || (!layout.compact && params.panel === "open"), section: botSectionTitle(params.section) ? params.section as SectionId : null });
  const [selection, setSelection] = useState<Selection | null>(initialSelection);
  const selectionKey = chatSelectionKey(host.id, selection, params.draftId);
  const selectionRef = useRef(selectionKey);
  selectionRef.current = selectionKey;
  const [panel, setPanel] = useState<{ open: boolean; section: SectionId | null }>(initialPanel);
  const [panelVersion, setPanelVersion] = useState(0);
  const [creating, setCreating] = useState(false);
  /** The team map replaces the chat pane while open. */
  const [teamMap, setTeamMap] = useState(screen === "bot-teams");
  const groupUnread = useGroupUnread(deviceStorage, host.id, groupRoomsQuery.data ?? [], surfaceVisibility.visible && !teamMap && !talentOpen ? activeGroupRoomId : null);
  const [editingTeam, setEditingTeam] = useState<BotGroup | "new" | null>(null);
  const [teamFile, setTeamFile] = useState(false);
  /** Skills & Tools replaces the bot list and chat while open; `target` is its page (null: the list, on compact). */
  const [libraryView, setLibraryView] = useState<{ target: LibraryTarget | null } | null>(() => screen === "bot-library" || screen === "bot-library-item" ? { target: libraryTarget(params) } : null);
  const routeKey = JSON.stringify([screen, params, layout.compact]);
  const previousRoute = useRef(routeKey);
  useEffect(() => {
    if (previousRoute.current === routeKey) return;
    previousRoute.current = routeKey;
    setSelection(initialSelection());
    setPanel(initialPanel());
    setReturnToGroup(initialReturnToGroup());
    setActiveGroupRoomId(null);
    setTalentOpen(params.view === "talent");
    setTeamMap(screen === "bot-teams");
    setLibraryView(screen === "bot-library" || screen === "bot-library-item" ? { target: libraryTarget(params) } : null);
  }, [routeKey]);
  const [renaming, setRenaming] = useState<Bot | null>(null);
  const [renamingChat, setRenamingChat] = useState<{ bot: Bot; host: BotHost; chatId: string; nativeTitle: string | null } | null>(null);
  const [exporting, setExporting] = useState<Bot | null>(null);
  const [drafts, setDrafts] = useState<Record<string, BotEdit>>({});
  // List state (collapsed groups, pins, order, display options) applies at once and saves behind.
  const [uiOverride, setUiOverride] = useState<BotListUi | null>(null);
  const uiRef = useRef<BotListUi | null>(null);
  // 会话重命名采用键级乐观覆盖，避免普通侧栏操作覆盖多窗口已保存的 chatTitles。
  const [pendingChatTitles, setPendingChatTitles] = useState<Record<string, string | null>>({});
  const pendingChatTitlesRef = useRef<Record<string, string | null>>({});
  const paneRef = useRef<View>(null);
  const keyboardHeight = useKeyboardHeight();
  /** The home indicator on phones; the keyboard covers it while it's up. */
  const bottomInset = keyboardHeight > 0 ? 0 : homeIndicatorInset();
  const [surfaceWidth, setSurfaceWidth] = useState(0);
  /** Widths while a resize handle is being dragged; saved to the list UI on release. */
  const [dragWidths, setDragWidths] = useState<{ list?: number; panel?: number }>({});
  // Re-renders the whole surface when platform accessibility text scaling changes.
  const typeVersion = useTypeScale();
  useChatInvalidation();

  // ------------------------------------------------------------ persistence
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const pending = draftsRef.current;
    if (Object.keys(pending).length === 0) return;
    const ok = await commit((values) => {
      let history = values.history;
      const bots = values.bots.map((bot) => {
        const draft = pending[bot.id];
        if (!draft) return bot;
        history = pushHistory(history, bot);
        return { ...mergeBotEdit(bot, draft), updatedAt: new Date().toISOString() };
      });
      return { ...values, bots, history };
    });
    if (ok) {
      const next = { ...draftsRef.current };
      for (const [id, edit] of Object.entries(pending)) if (next[id] === edit) delete next[id];
      draftsRef.current = next;
      setDrafts(next);
    }
  };

  const patchBot = (botId: string, patch: Partial<Bot>) => {
    const current = draftsRef.current;
    const base = current[botId]?.base ?? (latest.current.status === "ready" ? latest.current.values.bots.find((bot) => bot.id === botId) : undefined);
    if (!base) return;
    const next = { ...current, [botId]: { base, patch: { ...current[botId]?.patch, ...patch, updatedAt: new Date().toISOString() } } };
    draftsRef.current = next;
    setDrafts(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  };

  // Save pending edits when the surface closes.
  useEffect(() => () => void flush(), []);

  const currentUi = (): BotListUi => {
    const persisted = (latest.current.status === "ready" ? latest.current.values.ui : undefined) ?? DEFAULT_BOT_LIST_UI;
    return uiRef.current ? mergeSidebarUi(persisted, uiRef.current) : persisted;
  };

  const updateUi = (mutate: (current: BotListUi) => BotListUi) => {
    const persisted = (latest.current.status === "ready" ? latest.current.values.ui : undefined) ?? DEFAULT_BOT_LIST_UI;
    const next = mergeSidebarUi(persisted, mutate(currentUi()));
    uiRef.current = next;
    setUiOverride(next);
    void commit((values) => {
      const latestPersisted = values.ui ?? DEFAULT_BOT_LIST_UI;
      return { ...values, ui: mergeSidebarUi(latestPersisted, uiRef.current ?? next) };
    });
  };

  /** Applies a patch to the saved bot and to any unsaved draft of it, so autosave can't undo it. */
  const updateBot = (botId: string, patch: Partial<Bot>, recordHistory = false) => {
    const current = draftsRef.current;
    if (current[botId]) {
      const next = { ...current, [botId]: { ...current[botId], patch: { ...current[botId].patch, ...patch } } };
      draftsRef.current = next;
      setDrafts(next);
    }
    return commit((values) => {
      const previous = values.bots.find((entry) => entry.id === botId);
      if (!previous) return values;
      return {
        ...values,
        bots: values.bots.map((entry) => (entry.id === botId ? { ...entry, ...patch, updatedAt: new Date().toISOString() } : entry)),
        history: recordHistory ? pushHistory(values.history, previous) : values.history,
      };
    });
  };

  /** Opens Skills & Tools. Unsaved bot edits are saved first so the library sees them. */
  const enterLibrary = (target: LibraryTarget | null) => {
    void flush();
    if (routed) {
      const values = latest.current.status === "ready" ? latest.current.values : null;
      const title = target?.kind === "mcp" ? values?.library?.mcpServers.find((entry) => entry.id === target.id)?.name : undefined;
      openScreen!(libraryRoute(target, title));
      return;
    }
    setLibraryView({ target });
  };

  // One step back through the Bots screen, as Paseo's own screens go back: a settings page to
  // the settings list, then the settings, Skills & Tools (page, then list), and on phones the
  // team map or a chat back to the bot list. Android's Back and the phone swipes use it; with
  // nothing left to step back from, Back leaves the plugin.
  const back = useRef({ panel, compact: layout.compact, selection, teamMap, libraryView });
  back.current = { panel, compact: layout.compact, selection, teamMap, libraryView };
  const goBack = (): boolean => {
    const state = back.current;
    if (state.libraryView) {
      setLibraryView(state.compact && state.libraryView.target ? { target: null } : null);
      return true;
    }
    if (state.panel.open) {
      setPanel(state.panel.section ? { open: true, section: null } : { open: false, section: null });
      return true;
    }
    if (!state.compact) return false;
    if (state.teamMap) {
      setLastActiveView(host.id, null);
      setTeamMap(false);
      return true;
    }
    if (state.selection) {
      setLastActiveView(host.id, null);
      setSelection(null);
      return true;
    }
    return false;
  };
  const goBackRef = useRef(goBack);
  goBackRef.current = goBack;
  useEffect(() => {
    if (Platform.OS !== "android" || routed) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => goBackRef.current());
    return () => subscription.remove();
  }, [routed]);

  // "New bot" from the Command Center opens a fresh Bots screen; only that one consumes it.
  useEffect(() => {
    const intent = takeIntent();
    if (intent?.kind === "new-bot") setCreating(true);
  }, []);

  // 将持久化的语言设置同步到全局 i18n store（按宿主隔离缓存），确保跨端/刷新后立即生效。
  useEffect(() => {
    setI18nHostScope(host.id);
  }, [host.id]);

  const persistedLanguage = settings.status === "ready" ? (settings.values.ui?.language ?? DEFAULT_BOT_LIST_UI.language) : null;
  useEffect(() => {
    if (persistedLanguage) syncLanguagePreference(persistedLanguage);
  }, [persistedLanguage]);

  // 来自原生交接卡（handoff=1）的跳转：若用户启用原生会话视图且宿主可用，仅自动分流一次，失败时留在内嵌页。
  const handoffRoutedRef = useRef<string | null>(null);
  useEffect(() => {
    if (settings.status !== "ready" || params.handoff !== "1" || !params.botId || !params.chatId) return;
    const bot = settings.values.bots.find((entry) => entry.id === params.botId);
    if (!bot) return;
    const botHost = resolveHost(bot.hostId);
    if (!isChatDeletionStorageReady(botHost.key, deviceStorage)) return;
    const key = JSON.stringify([botHost.key, params.botId, params.chatId]);
    if (handoffRoutedRef.current === key) return;
    handoffRoutedRef.current = key;
    if (!settings.values.ui?.openChatsInPaseo || !navigation?.openAgent) return;
    if (!botHost.online || isChatDeleted(latestDeletedChatKeys(() => latest.current.status === "ready" ? latest.current.values.ui?.deletedChatKeys : []), botHost.key, params.chatId)) return;
    try {
      navigation.openAgent({ agentId: params.chatId, serverId: botHost.key });
    } catch {
      // 导航异常时安全停留在当前内嵌会话页
    }
  }, [deletionVersion, deviceStorage, settings, params.handoff, params.botId, params.chatId, navigation]);

  useEffect(() => {
    let alive = true;
    setMemoryReady(false);
    setViewRestored(false);
    restoredMemory.current = false;
    void bindViewMemoryStorage(host.id, deviceStorage).then(() => {
      if (alive) setMemoryReady(true);
    }).catch((error: unknown) => {
      if (alive) { toast.error(errorText(error)); }
    });
    return () => { alive = false; };
  }, [host.id, deviceStorage]);

  useEffect(() => {
    if (!memoryReady || settings.status !== "ready" || !deletionHostKeys.every((key) => isChatDeletionStorageReady(key, deviceStorage)) || restoredMemory.current) return;
    const saved = getLastActiveView(host.id);
    if (!layout.compact && !params.botId && !params.screen && screen === "bots") {
      if (saved?.kind === "group" && isStreamMode && !isGroupListSettled(groupRoomsQuery)) return;
      const view = resolveLastActiveView(saved, {
        roomIds: (groupRoomsQuery.data ?? []).map((room) => room.id),
        botIds: settings.values.bots.map((bot) => bot.id), streamMode: isStreamMode,
        isDeleted: (botId, chatId) => {
          const bot = settings.values.bots.find((entry) => entry.id === botId);
          return Boolean(bot && isChatDeleted(latestDeletedChatKeys(settings.values.ui?.deletedChatKeys), resolveHost(bot.hostId).key, chatId));
        },
      });
      if (view?.kind === "group") setActiveGroupRoomId(view.roomId);
      else if (view?.kind === "direct") setSelection({ botId: view.botId, chatId: view.chatId });
      else if (view?.kind === "talent") setTalentOpen(true);
      else if (view?.kind === "teamMap") setTeamMap(true);
      if (!view && saved) setLastActiveView(host.id, null);
    }
    restoredMemory.current = true;
    setViewRestored(true);
  }, [memoryReady, settings, deletionVersion, deviceStorage, groupRoomsQuery.data, groupRoomsQuery.isSuccess, groupRoomsQuery.isFetching, host.id, isStreamMode, layout.compact, params.botId, params.screen, screen]);

  useEffect(() => {
    if (!memoryReady || !viewRestored || settings.status !== "ready") return;
    if (!teamMap && !talentOpen && !activeGroupRoomId && !selection) return;
    setLastActiveView(host.id, teamMap ? { kind: "teamMap" } : talentOpen ? { kind: "talent" } : activeGroupRoomId ? { kind: "group", roomId: activeGroupRoomId } : selection ? { kind: "direct", botId: selection.botId, chatId: selection.chatId } : null);
  }, [memoryReady, viewRestored, host.id, activeGroupRoomId, selection, talentOpen, teamMap, settings.status]);

  // 选中的 Bot 已不存在（返回栈里的旧路由、其他端删除）：清掉选中态，新模式落到人才库列表。
  const missingSelectedBot = settings.status === "ready" && !!selection && !settings.values.bots.some((bot) => bot.id === selection.botId);
  useEffect(() => {
    if (!missingSelectedBot) return;
    setSelection(null);
    setPanel({ open: false, section: null });
    setReturnToGroup(null);
    if (isStreamMode) setTalentOpen(true);
  }, [missingSelectedBot]);

  useEffect(() => {
    if (!activeGroupRoomId || !isGroupListSettled(groupRoomsQuery)) return;
    if (!groupRoomsQuery.data?.some((room) => room.id === activeGroupRoomId)) {
      clearGroupViewMemory(host.id, activeGroupRoomId);
      setActiveGroupRoomId(null);
    }
  }, [activeGroupRoomId, groupRoomsQuery.data, groupRoomsQuery.isSuccess, groupRoomsQuery.isFetching, host.id]);

  useEffect(() => {
    if (!selection?.chatId || settings.status !== "ready") return;
    const bot = settings.values.bots.find((entry) => entry.id === selection.botId);
    const deleted = latestDeletedChatKeys([...(settings.values.ui?.deletedChatKeys ?? []), ...(uiOverride?.deletedChatKeys ?? [])]);
    if (!bot || isChatDeleted(deleted, resolveHost(bot.hostId).key, selection.chatId)) {
      setSelection(null);
      setPanel({ open: false, section: null });
      setReturnToGroup(null);
      setLastActiveView(host.id, null);
    }
  }, [selection, settings, uiOverride?.deletedChatKeys, host.id, deletionVersion]);

  if (settings.status !== "ready") {
    return (
      <View style={{ flex: 1, padding: 24, gap: 12, backgroundColor: colors.surface0, justifyContent: settings.status === "loading" ? "center" : "flex-start", alignItems: settings.status === "loading" ? "center" : "stretch" }}>
        {settings.status === "loading" ? (
          <ActivityIndicator size="large" color={colors.foregroundMuted} accessibilityLabel={t("chat.loadingBots")} />
        ) : (
          <Text style={{ fontSize: ui(14), color: colors.statusDanger }}>{t("chat.couldntReadBots", { error: settings.error })}</Text>
        )}
        {settings.status === "invalid" ? (
          <SettingsCard>
            <SettingsAction label={t("dialog.resetBots.label")} hint={t("dialog.resetBots.hint")} actionLabel={t("dialog.resetBots.action")} onPress={() => void confirmDialog({ title: t("dialog.resetBots.title"), message: t("dialog.resetBots.message"), confirmLabel: t("dialog.resetBots.confirm"), destructive: true }).then((confirmed) => confirmed && settings.reset())} />
          </SettingsCard>
        ) : null}
      </View>
    );
  }

  const persistedUi = settings.values.ui ?? DEFAULT_BOT_LIST_UI;
  const mergedSidebarUi = uiOverride ? mergeSidebarUi(persistedUi, uiOverride) : persistedUi;
  const listUi: BotListUi = {
    ...mergedSidebarUi,
    chatTitles: applyPendingChatTitles(mergedSidebarUi.chatTitles, pendingChatTitles),
  };
  const columns = fitColumns(
    surfaceWidth || 1600,
    dragWidths.list ?? listUi.listWidth,
    panel.open && (selection || (isStreamMode && talentOpen)) ? (dragWidths.panel ?? listUi.panelWidth) : null,
  );
  const commitWidth = (key: "listWidth" | "panelWidth", width: number) => {
    setDragWidths({});
    updateUi((current) => ({ ...current, [key]: Math.round(width) }));
  };
  const allBots = settings.values.bots.map((bot) => drafts[bot.id] ? mergeBotEdit(bot, drafts[bot.id]!) : bot);
  const library = settings.values.library ?? EMPTY_LIBRARY;
  const groups = settings.values.groups ?? [];
  const listed = allBots
    .filter((bot) => listUi.showArchived || !bot.archived)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const selectedBot = selection ? allBots.find((bot) => bot.id === selection.botId) : undefined;
  const archivedCount = allBots.filter((bot) => bot.archived).length;
  const tabs = teamTabs(groups, listed);
  const openTab = tabs.find((tab) => tab.id === listUi.tab) ?? tabs[0] ?? null;

  // ------------------------------------------------------------ actions

  /** Opens a chat in Paseo's native agent view when the host is online and navigation supports it. */
  const openChatInPaseo = (bot: Bot, chatId: string): boolean => {
    const openAgent = navigation?.openAgent;
    if (latest.current.status !== "ready" || !openAgent) return false;
    const botHost = resolveHost(bot.hostId);
    if (!isChatDeletionStorageReady(botHost.key, deviceStorage)) return false;
    if (!botHost.online || isChatDeleted(latestDeletedChatKeys(() => latest.current.status === "ready" ? latest.current.values.ui?.deletedChatKeys : []), botHost.key, chatId)) return false;
    try {
      openAgent({ agentId: chatId, serverId: botHost.key });
      return true;
    } catch {
      return false;
    }
  };

  /** Opens a chat, showing its bot in the list: expanded, and its team's tab open. */
  const select = (
    next: Selection,
    nextPanel = panel,
    options?: { forceEmbedded?: boolean; returnToGroup?: { roomId: string; roomName: string } | null },
  ) => {
    const bot = allBots.find((entry) => entry.id === next.botId);
    if (next.chatId && (!bot || isChatDeleted(latestDeletedChatKeys(currentUi().deletedChatKeys), resolveHost(bot.hostId).key, next.chatId))) return;
    setLastActiveView(host.id, { kind: "direct", botId: next.botId, chatId: next.chatId });
    const openInPaseo = (latest.current.status === "ready" ? latest.current.values.ui?.openChatsInPaseo : undefined) ?? persistedUi.openChatsInPaseo;
    if (!options?.forceEmbedded && openInPaseo && next.chatId !== null && bot && openChatInPaseo(bot, next.chatId)) {
      return;
    }
    const tab = openTab && tabOf(next.botId, groups) !== openTab.id ? tabOf(next.botId, groups) : null;
    if (tab || currentUi().collapsed.includes(next.botId)) {
      updateUi((current) => ({ ...current, tab: tab ?? current.tab, collapsed: current.collapsed.filter((id) => id !== next.botId) }));
    }
    const nextReturnToGroup = options?.returnToGroup ?? null;
    setReturnToGroup(nextReturnToGroup);
    setActiveGroupRoomId(null);
    setTalentOpen(false);
    setTeamMap(false);
    if (openScreen) {
      void flush();
      openScreen(chatScreen(next, bot?.name ?? "", layout.compact ? undefined : nextPanel, nextReturnToGroup));
      return;
    }
    setSelection(next);
  };

  const selectGroup = (roomId: string) => {
    setLastActiveView(host.id, { kind: "group", roomId });
    setReturnToGroup(null);
    setActiveGroupRoomId(roomId);
    setTalentOpen(false);
    setTeamMap(false);
    setSelection(null);
    setPanel({ open: false, section: null });
  };

  const deleteGroup = async (room: GroupRoomSummary) => {
    if (!(await confirmDialog({ title: t("group.delete.title"), message: t("group.delete.message", { name: room.name }), confirmLabel: t("common.delete"), cancelLabel: t("common.cancel"), destructive: true }))) return;
    try {
      await deleteGroupRoom({ roomId: room.id });
      groupDrafts.delete(groupDraftKey(host.id, room.id));
      clearScrollMemory(groupScrollMemoryKey(room.id, host.id));
      clearScrollMemory(groupScrollMemoryKey(room.id));
      clearGroupViewMemory(host.id, room.id);
      setActiveGroupRoomId((current) => current === room.id ? null : current);
      setReturnToGroup((current) => current?.roomId === room.id ? null : current);
      updateUi((current) => ({ ...current, pinnedRooms: current.pinnedRooms.filter((id) => id !== room.id) }));
      queryClient.removeQueries({ queryKey: groupRoomQueryKey(room.id) });
      queryClient.setQueriesData<GroupRoomSummary[]>({ queryKey: GROUP_ROOMS_QUERY_KEY }, (rooms) => rooms?.filter((entry) => entry.id !== room.id));
      await queryClient.invalidateQueries({ queryKey: GROUP_ROOMS_QUERY_KEY });
    } catch (error) { toast.error(errorText(error)); }
  };

  const openGroupMenu = (room: GroupRoomSummary, anchor: LayoutRectangle, source: MenuSource) => {
    const pinned = room.pinned || (listUi.pinnedRooms ?? []).includes(room.id);
    menu.open({
      anchor,
      align: source === "kebab" ? "end" : "start",
      width: 210,
      title: room.name,
      entries: [
        {
          label: pinned ? t("common.unpin") : t("common.pin"),
          icon: pinned ? "PinOff" : "Pin",
          onSelect: () => {
            const nextPinned = !pinned;
            updateUi((current) => ({
              ...current,
              pinnedRooms: nextPinned
                ? [...(current.pinnedRooms ?? []).filter((id) => id !== room.id), room.id]
                : (current.pinnedRooms ?? []).filter((id) => id !== room.id),
            }));
            void groupActions.updateRoom({ roomId: room.id, pinned: nextPinned }).catch((err: unknown) => toast.error(errorText(err)));
          },
        },
        {
          label: t("common.rename"),
          icon: "Pencil",
          onSelect: () => setRenamingGroup({ roomId: room.id, name: room.name }),
        },
        { kind: "separator" },
        {
          label: t("common.archive"),
          icon: "Archive",
          destructive: true,
          onSelect: () => {
            void groupActions
              .updateRoom({ roomId: room.id, archived: true })
              .then(() => {
                if (activeGroupRoomId === room.id) setActiveGroupRoomId(null);
              })
              .catch((err: unknown) => toast.error(errorText(err)));
          },
        },
        { kind: "separator" },
        { label: t("group.delete.title"), icon: "Trash2", destructive: true, onSelect: () => void deleteGroup(room) },
      ],
    });
  };

  const continueGroupIn1v1 = async (roomId: string, targetBotId: string) => {
    const targetBot = allBots.find((b) => b.id === targetBotId);
    if (!targetBot) return void toast.show(t("group.botDeletedToast"));
    const botHost = resolveHost(targetBot.hostId);
    const key = composerDraftKey(botHost.key, targetBot.id, null);
    const loading = loadConversationContext(draftStore, key, activeGroupQuery.data?.room.name ?? "", async () => {
      const result = await groupActions.handoffSummary({ roomId, targetBotId });
      return { source: result.roomName, summary: result.summaryText ?? result.draftText };
    });
    select({ botId: targetBot.id, chatId: null }, { open: false, section: null }, { forceEmbedded: true });
    await loading;
  };

  const openPanel = (bot: Bot, section: SectionId | null) => {
    if (routed) {
      void flush();
      openScreen!({ screenId: section ? "bot-section" : "bot-settings", params: { botId: bot.id, botName: bot.name, section: section ?? "", ...(section ? { title: botSectionTitle(section)! } : {}) } });
      return;
    }
    if (selection?.botId !== bot.id) select({ botId: bot.id, chatId: null }, { open: true, section });
    setPanel({ open: true, section });
  };

  /** Saves a new bot and opens it with its settings. */
  const addBot = async (bot: Bot, section: SectionId = "identity", alsoWrite?: (values: BotSettingsValues) => BotSettingsValues) => {
    // alsoWrite：同一次保存里顺带写入的其它设置（新建弹窗的默认值、团队归属）。
    const saved = await commit((values) => {
      const next = { ...values, bots: [...values.bots, bot] };
      return alsoWrite ? alsoWrite(next) : next;
    });
    if (saved) {
      if (routed) openPanel(bot, section);
      else {
        select({ botId: bot.id, chatId: null }, { open: true, section });
        setPanel({ open: true, section });
      }
    }
    return saved;
  };

  const defaultProvider = () => {
    const ready = (localProviders.data ?? []).filter((entry) => entry.status === "ready");
    return (ready.find((entry) => entry.provider === "claude") ?? ready[0])?.provider ?? "";
  };

  const duplicate = async (bot: Bot) => {
    await flush();
    const { json } = await exportBot({ bot, includeMemory: false });
    const { bot: copy } = await importBot({ botId: newBotId(), json });
    // Same library items as the original; the copy's own file only carries redacted server settings.
    await addBot({
      ...copy,
      name: `${bot.name} copy`,
      hostId: bot.hostId,
      cwd: bot.cwd,
      alwaysAllow: bot.alwaysAllow,
      skillIds: bot.skillIds,
      mcpServerIds: bot.mcpServerIds,
      avatar: { ...bot.avatar, seed: randomSeed() },
    });
  };

  const remove = async (bot: Bot) => {
    const ok = await commit((values) => ({
      ...values,
      bots: values.bots.filter((entry) => entry.id !== bot.id),
      history: values.history.filter((entry) => entry.botId !== bot.id),
      bookmarks: values.bookmarks?.filter((entry) => entry.botId !== bot.id),
      groups: withoutBot(values.groups ?? [], bot.id, new Date().toISOString()),
    }));
    if (!ok) return false;
    markBotDeleted(bot.id);
    // 读最新选中态（菜单/确认框期间可能已切换）。新模式下不论从哪个入口删除都回到人才库列表；
    // 经典模式只在删除当前 Bot 时清掉选中态与设置面板。
    const wasSelected = back.current.selection?.botId === bot.id;
    if (isStreamMode || wasSelected) {
      setSelection(null);
      setPanel({ open: false, section: null });
      setReturnToGroup(null);
    }
    if (isStreamMode) {
      setActiveGroupRoomId(null);
      setTeamMap(false);
      setLibraryView(null);
      setTalentOpen(true);
      setLastActiveView(host.id, { kind: "talent" });
    } else if (wasSelected) {
      setLastActiveView(host.id, null);
    }
    // 当前路由仍指向该 Bot（聊天/设置页）或不在列表页时，换到列表路由，标题与路由参数不再带被删的 Bot。
    if (openScreen && (params.botId === bot.id || (isStreamMode && screen !== "bots"))) {
      openScreen(talentScreen(isStreamMode));
    }
    updateUi((current) => {
      const { [bot.id]: _order, ...chatOrder } = current.chatOrder;
      return {
        ...current,
        collapsed: current.collapsed.filter((id) => id !== bot.id),
        pinnedChats: current.pinnedChats.filter((pin) => pin.botId !== bot.id),
        chatOrder,
      };
    });
    return true;
  };

  /**
   * Swaps a bot with its neighbour as the list shows it: on a team's tab within the team,
   * whose Chief of Staff stays first; otherwise among the listed bots, where pinned and
   * unpinned bots keep their own runs.
   */
  const moveBot = (bot: Bot, delta: -1 | 1): (() => void) | undefined => {
    const shown = openTab?.bots ?? listed;
    const index = shown.findIndex((entry) => entry.id === bot.id);
    const neighbour = shown[index + delta];
    if (index === -1 || !neighbour) return undefined;
    const swap = (ids: readonly string[]) => ids.map((id) => (id === bot.id ? neighbour.id : id === neighbour.id ? bot.id : id));
    const group = openTab?.group;
    if (group) {
      if (bot.id === group.leadId || neighbour.id === group.leadId) return undefined;
      return () =>
        void commit((values) => ({
          ...values,
          groups: (values.groups ?? []).map((entry) => (entry.id === group.id ? { ...entry, memberIds: swap(entry.memberIds), updatedAt: new Date().toISOString() } : entry)),
        }));
    }
    if (neighbour.pinned !== bot.pinned) return undefined;
    return () =>
      void commit((values) => {
        const order = swap(values.bots.map((entry) => entry.id));
        return { ...values, bots: order.map((id) => values.bots.find((entry) => entry.id === id)!) };
      });
  };

  /**
   * 删除 Bot 的唯一入口：侧栏/会话顶栏/人才库菜单与设置面板共用。
   * 所在未归档协作群需整体预检（任一群仍在执行任务则全部不动），确认后逐群移出，全部成功才删除 Bot。
   */
  const confirmRemoveBot = async (bot: Bot) => {
    const getSnapshot = async (roomId: string) => (await getGroupRoom({ roomId })).snapshot;
    const loadRooms = async () => botRoomMemberships((await listGroupRooms({ includeArchived: false })).rooms, bot.id).rooms;
    const busyMessage = (roomName: string) => bi("{name} is working in “{room}”. Stop it before deleting.", "{name} 正在「{room}」中执行任务，请先停止后再删除", { name: bot.name, room: roomName });
    /** 确认文案：只剩它一个成员的群如实说明删除后没有成员，不计入「其他成员接任主控」。 */
    const describe = (rooms: readonly GroupRoomSummary[]) => {
      const base = bi('Delete "{name}"?\n\nIts chats stay on the host and remain in Paseo\'s history.', "确定删除「{name}」？\n\n其历史会话会保留在宿主机与 Paseo 历史记录中。", { name: bot.name });
      if (!rooms.length) return base;
      const shared = rooms.filter((room) => room.memberBotIds.some((id) => id !== bot.id));
      const solo = rooms.filter((room) => !shared.includes(room));
      const primary = shared.filter((room) => room.primaryBotId === bot.id).length;
      const groupNote = primary > 0
        ? bi(
            "\n\nIt is in {count} group(s) (primary in {primary}). Deleting removes it from these groups; where it is primary, another member takes over.",
            "\n\n它目前在 {count} 个协作群中（其中 {primary} 个群的主控），删除后会自动移出这些群；如果它是主控，会由群内其他成员接任主控。",
            { count: rooms.length, primary },
          )
        : bi("\n\nIt is in {count} group(s). Deleting removes it from these groups.", "\n\n它目前在 {count} 个协作群中，删除后会自动移出这些群。", { count: rooms.length });
      const soloNote = solo.map((room) => bi("“{room}” has no other members; after deleting, the group will have no members.", "「{room}」只剩它一个成员，删除后该群将没有成员。", { room: room.name })).join(bi(" ", ""));
      return base + groupNote + (soloNote ? `\n\n${soloNote}` : "");
    };
    let rooms: GroupRoomSummary[];
    try {
      rooms = await loadRooms();
      const precheck = rooms.length ? await precheckBotRooms({ botId: bot.id, rooms, getSnapshot }) : null;
      if (precheck?.busyRoomName) return void toast.error(busyMessage(precheck.busyRoomName));
    } catch (error) {
      return void toast.error(errorText(error));
    }
    // 确认后重新拉取群列表；涉及的群（含主控/仅剩一人）有变化时用新文案再确认，最多 3 轮。
    let message = describe(rooms);
    for (let round = 0; ; round++) {
      const confirmed = await confirmDialog({
        title: bi("Delete bot?", "删除 Bot？"),
        message,
        confirmLabel: t("common.delete"),
        cancelLabel: t("common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      try {
        rooms = await loadRooms();
      } catch (error) {
        return void toast.error(errorText(error));
      }
      const next = describe(rooms);
      if (next === message) break;
      if (round >= 2) return void toast.error(bi("Its groups keep changing. Try deleting again later.", "它所在的协作群仍在变化，请稍后重试删除"));
      message = next;
    }
    let removedCount = 0;
    if (rooms.length) {
      let result: Awaited<ReturnType<typeof removeBotFromRooms>>;
      try {
        result = await removeBotFromRooms({ botId: bot.id, rooms, getSnapshot, removeMember: groupActions.removeMember });
      } catch (error) {
        return void toast.error(errorText(error));
      }
      if (result.kind === "busy") return void toast.error(busyMessage(result.roomName));
      if (result.kind === "failed") {
        const removed = result.removedRoomNames.map((name) => `「${name}」`).join("、");
        return void toast.error(
          bi(
            "Couldn't remove {name} from “{room}”: {error}. The bot was not deleted.{done}",
            "从「{room}」移出 {name} 失败：{error}。Bot 未删除。{done}",
            {
              name: bot.name,
              room: result.roomName,
              error: errorText(result.error),
              done: removed ? bi(" Already removed from {rooms}.", "已从{rooms}移出。", { rooms: removed }) : "",
            },
          ),
        );
      }
      removedCount = result.removedRoomIds.length;
    }
    const deleted = await remove(bot);
    if (!deleted && removedCount > 0) {
      // 群已全部移出、Bot 本身没删掉：如实说明，引导重试（此时已不在任何群，重试只会删 Bot）。
      const transferred = rooms.some((room) => room.primaryBotId === bot.id && room.memberBotIds.some((id) => id !== bot.id));
      toast.error(
        transferred
          ? bi("Removed from {count} group(s) (primary handed over), but saving failed while deleting the bot. Try deleting again.", "已从 {count} 个群移出（主控已转交），但删除 Bot 时保存失败，请重试删除", { count: removedCount })
          : bi("Removed from {count} group(s), but saving failed while deleting the bot. Try deleting again.", "已从 {count} 个群移出，但删除 Bot 时保存失败，请重试删除", { count: removedCount }),
      );
    }
  };

  /** 归档不弹确认：任何入口归档后都给 6 秒「撤销」；取消归档直接生效。 */
  const toggleBotArchived = (bot: Bot) => {
    const archiving = !bot.archived;
    void updateBot(bot.id, { archived: archiving }).then((saved) => {
      if (!saved) return;
      if (archiving) setBotArchiveUndo({ botId: bot.id, name: bot.name });
      else setBotArchiveUndo((current) => (current?.botId === bot.id ? null : current));
    });
  };

  const copy = (text: string, done: string) =>
    void copyText(text)
      .then(() => toast.show(done, { variant: "success" }))
      .catch(() => toast.error(bi("Unable to copy", "无法复制")));

  const openBotMenu = (bot: Bot, anchor: LayoutRectangle, source: MenuSource) => {
    const botHost = resolveHost(bot.hostId);
    const chats = queryClient.getQueryData<PaseoAgent[]>(["paseo-bots", "chats", botHost.key, bot.id]) ?? [];
    const workspaceId = chats.find((chat) => chat.workspaceId)?.workspaceId;
    const openWorkspace = navigation?.openWorkspace;
    menu.open({
      anchor,
      align: source === "kebab" ? "end" : "start",
      width: 220,
      title: t("sidebar.botActions"),
      entries: botMenuEntries({
        bot,
        onOpenInPaseo: openWorkspace && workspaceId && botHost.online ? () => openWorkspace({ workspaceId, serverId: botHost.key }) : undefined,
        onOpenSettings: () => openPanel(bot, "identity"),
        onTogglePin: () => void updateBot(bot.id, { pinned: !bot.pinned }),
        onMoveUp: moveBot(bot, -1),
        onMoveDown: moveBot(bot, 1),
        onRename: () => setRenaming(bot),
        onDuplicate: () => duplicate(bot).catch((error: unknown) => toast.error(bi("Couldn't duplicate: {error}", "复制失败：{error}", { error: errorText(error) }))),
        onExport: () => setExporting(bot),
        onCopyId: () => copy(bot.id, t("chat.botIdCopied")),
        onSaveAsPreset: () =>
          void flush()
            .then(() => commit((values) => ({ ...values, presets: [...(values.presets ?? []), presetFromBot(values.bots.find((entry) => entry.id === bot.id) ?? bot)] })))
            .then((saved) => saved && toast.show(bi("Saved {name} as a preset. It's under New bot.", "已将 {name} 保存为预设，可在「新建 Bot」中使用。", { name: bot.name }), { variant: "success" })),
        onToggleArchive: () => toggleBotArchived(bot),
        onDelete: () => confirmRemoveBot(bot),
      }),
    });
  };

  const deleteTeam = async (group: BotGroup) => {
    const confirmed = await confirmDialog({
      title: bi("Delete team?", "删除团队？"),
      message: bi('Delete the "{name}" team? Its bots stay, without a team.', "确定删除团队「{name}」？团队内的 Bot 会保留并移出团队。", { name: group.name }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!confirmed) return false;
    await commit((values) => ({ ...values, groups: (values.groups ?? []).filter((entry) => entry.id !== group.id) }));
    return true;
  };

  const openTeamMenu = (group: BotGroup, anchor: LayoutRectangle) =>
    menu.open({
      anchor,
      align: "end",
      width: 200,
      title: bi("Team actions", "团队操作"),
      entries: [
        { label: t("team.editTeam"), icon: "Pencil", onSelect: () => setEditingTeam(group) },
        { label: t("team.teamMap"), icon: "Network", onSelect: () => setTeamMap(true) },
        { kind: "separator" },
        { label: t("team.deleteTeam"), icon: "Trash2", destructive: true, onSelect: () => void deleteTeam(group) },
      ],
    });

  const restoreArchivedChat = async (bot: Bot, botHost: BotHost, chatId: string, refreshChat?: () => Promise<unknown> | void) => {
    if (!botHost.api) {
      toast.error(t("common.hostNotConnected"));
      throw new Error(t("common.hostNotConnected"));
    }
    await restoreArchivedAgent({
      api: botHost.api,
      queryClient,
      hostKey: botHost.key,
      botId: bot.id,
      chatId,
      deletedChatKeys: () => currentUi().deletedChatKeys ?? [],
      refreshChat,
    });
    toast.show(t("archive.restored"), { variant: "success" });
  };

  const continueArchivedChat = async (bot: Bot, botHost: BotHost, chatId: string) => {
    assertChatNotDeleted(botHost.key, chatId, () => currentUi().deletedChatKeys ?? []);
    if (!botHost.isLocal) {
      toast.error(t("model.remoteUnsupported"));
      throw new Error(t("model.remoteUnsupported"));
    }
    try {
      const result = await forkWithModel({
        botId: bot.id,
        sourceAgentId: chatId,
        provider: bot.provider,
        model: bot.model ?? null,
        thinkingOptionId: bot.thinkingOptionId ?? null,
        modeId: bot.modeId ?? null,
      });
      await invalidateBotChatQueries(queryClient, botHost.key, bot.id);
      toast.show(t("archive.continued"), { variant: "success" });
      select({ botId: bot.id, chatId: result.agentId }, panel, { forceEmbedded: true });
    } catch (error) {
      toast.error(errorText(error));
      throw error;
    }
  };

  const saveChatTitle = async (target: { host: BotHost; chatId: string }, nextTitle: string) => {
    const normalized = normalizeChatTitle(nextTitle);
    const key = chatTitleKey(target.host.key, target.chatId);
    const pendingValue = normalized || null;
    pendingChatTitlesRef.current = { ...pendingChatTitlesRef.current, [key]: pendingValue };
    setPendingChatTitles(pendingChatTitlesRef.current);

    const clearPendingIfMatch = () => {
      if (pendingChatTitlesRef.current[key] !== pendingValue) return;
      const nextPending = { ...pendingChatTitlesRef.current };
      delete nextPending[key];
      pendingChatTitlesRef.current = nextPending;
      setPendingChatTitles(nextPending);
    };

    const ok = await commit((values) => {
      const latestPersisted = values.ui ?? DEFAULT_BOT_LIST_UI;
      if (isChatDeleted(latestPersisted.deletedChatKeys, target.host.key, target.chatId)) return values;
      return {
        ...values,
        ui: {
          ...latestPersisted,
          chatTitles: setChatTitleOverride(latestPersisted.chatTitles, target.host.key, target.chatId, normalized),
        },
      };
    });
    clearPendingIfMatch();
    if (!ok) {
      throw new Error(t("common.unableToSave"));
    }
    // 可选辅助同步：若宿主机支持 entityMetadata，异步写入不阻塞 UI，失败静默忽略。
    const agentRef = target.host.api?.agents.ref(target.chatId) as { setMetadata?: (meta: Record<string, unknown>) => Promise<unknown> } | undefined;
    if (typeof agentRef?.setMetadata === "function") {
      void agentRef.setMetadata({ botChatTitle: normalized || null }).catch(() => {});
    }
  };

  const deleteDirectChat = async (bot: Bot, botHost: BotHost, chat: PaseoAgent) => {
    const title = resolveChatTitle({ hostKey: botHost.key, chatId: chat.id, nativeTitle: chat.title, chatTitles: currentUi().chatTitles, fallback: t("chat.newChat") });
    const retrying = isChatDeletionPending(botHost.key, chat.id);
    if (!retrying && !(await confirmDialog({ title: t("dialog.deleteChat.title"), message: t("dialog.deleteChat.message", { title }), confirmLabel: t("common.delete"), cancelLabel: t("common.cancel"), destructive: true }))) return;
    if (!retrying && !botHost.api) { toast.error(t("common.hostNotConnected")); return; }
    const draftKey = composerDraftKey(botHost.key, bot.id, chat.id);
    const wasPaused = isQueuePaused(draftKey);
    let deleted = false;
    setQueuePaused(draftKey, true);
    try {
      await blockChatSends(draftKey);
      const agent = botHost.api?.agents.ref(chat.id);
      let stageError: unknown;
      try { await archiveAndPersistDeletedChat({
        hostKey: botHost.key, chatId: chat.id, botId: bot.id, title,
        needsPurge: (!bot.hostId || bot.hostId === host.id) && botHost.key === host.id,
        archive: async () => { await stopAgent(botHost.api!, chat.id); await agent!.archive(); },
        // RPC 只运行在插件宿主；远程目标绝不能清理本机同 ID 镜像。
        purge: async () => {
          if ((bot.hostId && bot.hostId !== host.id) || botHost.key !== host.id) return;
          return purgeChatHistory({ chatId: chat.id, botId: bot.id, hostId: botHost.key });
        },
        save: () => commit((values) => {
          const cleaned = deleteChatUi({ ui: values.ui ?? DEFAULT_BOT_LIST_UI, bookmarks: values.bookmarks, hostKey: botHost.key, botId: bot.id, chatId: chat.id });
          return { ...values, ...cleaned };
        }),
      }); } catch (error) {
        if (!isChatDeletionPending(botHost.key, chat.id)) throw error;
        stageError = error;
      }
      deleted = true;
      clearQueuedMessages(draftKey);
      const cleanedUi = deleteChatUi({ ui: currentUi(), bookmarks: [], hostKey: botHost.key, botId: bot.id, chatId: chat.id }).ui;
      uiRef.current = cleanedUi;
      setUiOverride(cleanedUi);
      const pending = { ...pendingChatTitlesRef.current };
      delete pending[chatTitleKey(botHost.key, chat.id)];
      pendingChatTitlesRef.current = pending;
      setPendingChatTitles(pending);
      draftStore.set(composerDraftKey(botHost.key, bot.id, chat.id), null);
      clearScrollMemory(directScrollMemoryKey(botHost.key, bot.id, chat.id));
      clearDirectViewMemory(host.id, bot.id, chat.id);
      const currentSelection = back.current.selection;
      if (currentSelection?.botId === bot.id && currentSelection.chatId === chat.id) { setSelection(null); setPanel({ open: false, section: null }); setReturnToGroup(null); }
      if (archiveUndo?.host.key === botHost.key && archiveUndo.chatId === chat.id) setArchiveUndo(null);
      // 宿主元数据是补充墓碑；插件持久化墓碑成功后，不因旧宿主不支持元数据而撤销删除。
      await agent?.setMetadata({ paseoBotsDeleted: true }).catch(() => {});
      await invalidateBotChatQueries(queryClient, botHost.key, bot.id);
      if (stageError) throw stageError;
    } catch (error) {
      toast.error(errorText(error));
    }
    finally {
      if (!deleted && !isChatDeletionPending(botHost.key, chat.id)) { unblockChatSends(draftKey); setQueuePaused(draftKey, wasPaused); }
    }
  };

  const openChatMenu = (bot: Bot, chat: PaseoAgent, anchor: LayoutRectangle, source: MenuSource, context: ChatMenuContext) => {
    const botHost = resolveHost(bot.hostId);
    const archived = Boolean(chat.archivedAt);
    const move = (delta: -1 | 1) => {
      const order = moveKey(context.siblings, chat.id, delta);
      return order ? () => updateUi((current) => ({ ...current, chatOrder: { ...current.chatOrder, [bot.id]: order } })) : undefined;
    };
    const unpin = (current: BotListUi) => ({ ...current, pinnedChats: current.pinnedChats.filter((pin) => pin.chatId !== chat.id) });
    const openAgent = navigation?.openAgent;
    menu.open({
      anchor,
      align: source === "kebab" ? "end" : "start",
      width: 260,
      title: t("sidebar.chatActions"),
      entries: chatMenuEntries({
        pinned: context.pinned,
        archived,
        onDelete: () => deleteDirectChat(bot, botHost, chat),
        onRename: () => setRenamingChat({ bot, host: botHost, chatId: chat.id, nativeTitle: chat.title ?? null }),
        onCopyPath: () => (chat.cwd ? copy(chat.cwd, t("chat.pathCopied")) : toast.error(t("chat.pathUnavailable"))),
        onCopyId: () => copy(chat.id, t("chat.chatIdCopied")),
        onCopyTranscript: async () => {
          if (!botHost.api) {
            toast.error(t("common.hostNotConnected"));
            return;
          }
          try {
            const entries = await fullTimeline(botHost.api, chat.id);
            const activeTitles = applyPendingChatTitles(currentUi().chatTitles, pendingChatTitlesRef.current);
            const resolvedTitle = resolveChatTitle({ hostKey: botHost.key, chatId: chat.id, nativeTitle: chat.title, chatTitles: activeTitles, fallback: t("chat.newChat") });
            await copyText(chatTranscript({ title: resolvedTitle, botName: bot.name, entries, exportedAt: new Date() }));
            toast.show(t("chat.transcriptCopied"), { variant: "success" });
          } catch (error) {
            toast.error(t("chat.transcriptError", { error: errorText(error) }));
          }
        },
        onTogglePin: () =>
          updateUi((current) =>
            context.pinned ? unpin(current) : { ...current, pinnedChats: [...current.pinnedChats, { botId: bot.id, chatId: chat.id }] },
          ),
        move: context.pinned || listUi.chatSort !== "manual" ? null : { up: move(-1), down: move(1) },
        onOpenInPaseo: openAgent && botHost.online ? () => { openChatInPaseo(bot, chat.id); } : undefined,
        onOpenInBots: listUi.openChatsInPaseo ? () => select({ botId: bot.id, chatId: chat.id }, panel, { forceEmbedded: true }) : undefined,
        onArchive: async () => {
          if (!botHost.api) {
            toast.error(t("common.hostNotConnected"));
            return;
          }
          try {
            await botHost.api.agents.ref(chat.id).archive();
            if (selection?.chatId === chat.id && selectionRef.current === selectionKey) setSelection({ botId: bot.id, chatId: null });
            if (context.pinned) updateUi(unpin);
            await invalidateBotChatQueries(queryClient, botHost.key, bot.id);
            const activeTitles = applyPendingChatTitles(currentUi().chatTitles, pendingChatTitlesRef.current);
            setArchiveUndo({
              bot,
              host: botHost,
              chatId: chat.id,
              title: resolveChatTitle({ hostKey: botHost.key, chatId: chat.id, nativeTitle: chat.title, chatTitles: activeTitles, fallback: t("chat.newChat") }),
            });
          } catch (error) {
            toast.error(t("chat.archiveError", { error: errorText(error) }));
          }
        },
        onRestore: archived
          ? async () => {
              try {
                await restoreArchivedChat(bot, botHost, chat.id);
              } catch (error) {
                toast.error(t("archive.restoreFailed", { error: errorText(error) }));
              }
            }
          : undefined,
        onContinueNewChat: archived && botHost.isLocal ? () => continueArchivedChat(bot, botHost, chat.id) : undefined,
      }),
    });
  };

  const openDisplayMenu = (anchor: LayoutRectangle) => {
    menu.open({
      anchor,
      align: "end",
      width: 232,
      title: t("common.bots"),
      entries: [
        {
          label: t("sidebar.archivedBots"),
          trailing: listUi.showArchived ? t("sidebar.shown") : archivedCount ? t("sidebar.hiddenCount", { count: archivedCount }) : t("sidebar.hidden"),
          onSelect: () => updateUi((current) => ({ ...current, showArchived: !current.showArchived })),
        },
        {
          label: t("sidebar.chatOrder"),
          trailing: listUi.chatSort === "manual" ? t("sidebar.manual") : t("sidebar.lastActivity"),
          onSelect: () => updateUi((current) => ({ ...current, chatSort: current.chatSort === "manual" ? "activity" : "manual" })),
        },
        ...(openScreen || openSettings
          ? [
              { kind: "separator" as const },
              ...(openScreen ? [{ label: t("sidebar.manageRoutines"), icon: "Clock", onSelect: () => openScreen({ screenId: "bot-routines" }) }] : []),
              ...(openSettings ? [{ label: t("sidebar.pluginSettings"), icon: "Settings", onSelect: () => openSettings("bots-settings") }] : []),
            ]
          : []),
      ],
    });
  };

  /** The chat header's bot menu has no anchor of its own; hang it from the pane's top-right corner. */
  const openBotMenuFromPane = (bot: Bot) =>
    void measureAnchor(paneRef).then((rect) =>
      openBotMenu(bot, rect ? { x: rect.x + rect.width - 44, y: rect.y, width: 36, height: 36 } : { x: 0, y: 0, width: 0, height: 0 }, "kebab"),
    );

  const sidebar = isStreamMode ? (
    <StreamSidebar
      colors={colors}
      bots={allBots}
      rooms={groupRoomsQuery.data ?? []}
      unreadCounts={groupUnread}
      ui={listUi}
      localHost={localHost}
      activeGroupRoomId={activeGroupRoomId}
      selection={selection}
      talentActive={talentOpen}
      bottomInset={bottomInset}
      onSelectGroup={selectGroup}
      onSelectDirect={(next) => select(next, panel, { forceEmbedded: true })}
      onFilterChange={(next) => updateUi((current) => ({ ...current, streamFilter: next }))}
      onToggleArchived={() => updateUi((current) => ({ ...current, showArchived: !current.showArchived }))}
      onNewGroup={() => setCreatingGroup(true)}
      onNewDirect={() => setPickingDirectBot(true)}
      onOpenTalent={() => {
        setReturnToGroup(null);
        setTalentOpen(true);
        setActiveGroupRoomId(null);
        setTeamMap(false);
      }}
      onOpenSettings={openSettings ? () => openSettings("bots-settings") : undefined}
      onGroupMenu={openGroupMenu}
      onDeleteGroup={deleteGroup}
      onDeleteChat={(bot, chat) => deleteDirectChat(bot, resolveHost(bot.hostId), chat)}
      onChatMenu={openChatMenu}
    />
  ) : (
    <BotSidebar
      colors={colors}
      bots={listed}
      openTab={openTab}
      hiddenArchivedCount={listUi.showArchived ? 0 : archivedCount}
      selection={selection}
      ui={listUi}
      localHost={localHost}
      touch={isTouchLayout(layout, hasTouchScreen())}
      splash={layout.compact}
      bottomInset={bottomInset}
      onToggle={(botId) =>
        updateUi((current) => ({
          ...current,
          collapsed: current.collapsed.includes(botId) ? current.collapsed.filter((id) => id !== botId) : [...current.collapsed, botId],
        }))
      }
      onTogglePinnedSection={() => updateUi((current) => ({ ...current, pinnedCollapsed: !current.pinnedCollapsed }))}
      onShowArchived={() => updateUi((current) => ({ ...current, showArchived: true }))}
      onSelect={select}
      onNewBot={() => setCreating(true)}
      onBotMenu={openBotMenu}
      onChatMenu={openChatMenu}
      onDeleteChat={(bot, chat) => deleteDirectChat(bot, resolveHost(bot.hostId), chat)}
      onDisplayMenu={openDisplayMenu}
      onEditTeam={setEditingTeam}
      onTeamMap={() => routed ? openScreen!(teamMapScreen()) : setTeamMap(true)}
      onOpenSettings={openSettings ? () => openSettings("bots-settings") : undefined}
    />
  );

  const tabProps = !isStreamMode && openTab
    ? { colors, tabs, openTab, onTab: (tab: string) => updateUi((current) => ({ ...current, tab })), onTeamMenu: openTeamMenu, onNewTeam: () => setEditingTeam("new" as const) }
    : null;

  const selectedChat = () => {
    if (!selectedBot || !selection) return null;
    const targetHost = resolveHost(selectedBot.hostId);
    if (!isChatDeletionStorageReady(targetHost.key, deviceStorage)) {
      return <ActivityIndicator accessibilityLabel={t("common.loading")} color={colors.foregroundMuted} />;
    }
    if (selection.chatId && isChatDeleted(latestDeletedChatKeys(currentUi().deletedChatKeys), targetHost.key, selection.chatId)) return null;
    return (
    <SelectedChat
      key={`${selectedBot.hostId ?? host.id}:${selectedBot.id}:${selection.chatId ?? "new"}`}
      colors={colors}
      bot={selectedBot}
      library={library}
      selection={selection}
      selectionIdentity={selectionKey}
      localHost={localHost}
      panelOpen={panel.open}
      hostHeader={routed}
      layout={layout}
      keyboardOpen={keyboardHeight > 0}
      typeVersion={typeVersion}
      visible={surfaceVisibility.visible}
      density={persistedUi.density}
      enableGenUi={persistedUi.enableGenUi}
      chatTitles={listUi.chatTitles}
      onRenameChat={(botHost, chatId, nativeTitle) => setRenamingChat({ bot: selectedBot, host: botHost, chatId, nativeTitle })}
      onOpenInPaseo={selection.chatId && navigation?.openAgent ? () => { openChatInPaseo(selectedBot, selection.chatId!); } : undefined}
      onBack={layout.compact && !routed ? () => { setReturnToGroup(null); setSelection(null); } : undefined}
      onBotMenu={(anchor) => (anchor ? openBotMenu(selectedBot, anchor, "kebab") : openBotMenuFromPane(selectedBot))}
      onTogglePanel={() => routed ? openPanel(selectedBot, null) : setPanel({ open: !panel.open, section: panel.section })}
      onStarted={(chatId) => {
        rememberStartedChat(host.id, params.draftId, chatId);
        // Finish the originating draft without interrupting a different conversation.
        if (selectionRef.current !== selectionKey) return;
        const next = { botId: selectedBot.id, chatId };
        // 先绑定新 chatId，避免导航降级或页面隐藏时丢失新会话 ID。
        setSelection(next);
        if (!surfaceVisibility.isVisible()) return;
        const openInPaseo = (latest.current.status === "ready" ? latest.current.values.ui?.openChatsInPaseo : undefined) ?? persistedUi.openChatsInPaseo;
        if (openInPaseo && openChatInPaseo(selectedBot, chatId)) return;
        select(next, panel, { forceEmbedded: true });
      }}
      onOpenChat={(chatId) => select({ botId: selectedBot.id, chatId })}
      onOpenChatInBots={(chatId) => select({ botId: selectedBot.id, chatId }, panel, { forceEmbedded: true })}
      onForkedChat={(sourceAgentId, newAgentId) => {
        const expectedKey = chatSelectionKey(host.id, { botId: selectedBot.id, chatId: sourceAgentId }, params.draftId);
        if (selectionRef.current !== expectedKey || !surfaceVisibility.isVisible()) return;
        select({ botId: selectedBot.id, chatId: newAgentId }, panel, { forceEmbedded: true });
      }}
      onOpenBotChat={(botId, chatId) => select({ botId, chatId })}
      onContinueArchived={(bot, botHost, chatId) => continueArchivedChat(bot, botHost, chatId)}
      onPromoteToGroup={
        isStreamMode
          ? (bot, chatId, title) => setPromoting({ bot, chatId, title })
          : undefined
      }
      returnToGroup={returnToGroup}
      onReturnToGroup={
        returnToGroup
          ? () => {
              const targetRoomId = returnToGroup.roomId;
              setReturnToGroup(null);
              selectGroup(targetRoomId);
            }
          : undefined
      }
    />
    );
  };

  const groupLoopCap = persistedUi.groupLoopCap ?? DEFAULT_GROUP_LOOP_CAP;

  const talentDirectory = () => (
    <TalentDirectoryView
      colors={colors}
      providers={localProviders.data as readonly ProviderLabelEntry[] | undefined}
      bots={allBots}
      groups={groups}
      selectedBotId={selection?.botId ?? null}
      compact={layout.compact}
      touch={isTouchLayout(layout, hasTouchScreen())}
      bottomInset={bottomInset}
      onBack={layout.compact ? () => setTalentOpen(false) : undefined}
      onNewBot={() => setCreating(true)}
      onNewTeam={() => setEditingTeam("new")}
      onEditTeam={setEditingTeam}
      onOpenTeamMap={() => (routed ? openScreen!(teamMapScreen()) : setTeamMap(true))}
      onSelectBot={(bot) => {
        if (routed) return openPanel(bot, "overview");
        setSelection({ botId: bot.id, chatId: null });
        setPanel({ open: true, section: "overview" });
      }}
      onStartDirectChat={(bot) => select({ botId: bot.id, chatId: null }, { open: false, section: null }, { forceEmbedded: true })}
      onBotMenu={(bot, anchor) => openBotMenu(bot, anchor, "kebab")}
    />
  );

  const pane = teamMap ? (
    <TeamMap
      colors={colors}
      groups={groups}
      bots={allBots}
      localHost={localHost}
      compact={layout.compact}
      hostHeader={routed}
      bottomInset={bottomInset}
      onBack={layout.compact ? () => setTeamMap(false) : undefined}
      onNewTeam={() => setEditingTeam("new")}
      onTeamFile={() => { void flush().then(() => setTeamFile(true)); }}
      onEditTeam={setEditingTeam}
      onOpenBot={(bot) => {
        if (routed) return openPanel(bot, "overview");
        select({ botId: bot.id, chatId: null }, { open: true, section: "overview" });
        setPanel({ open: true, section: "overview" });
      }}
    />
  ) : isStreamMode && talentOpen ? (
    talentDirectory()
  ) : isStreamMode && activeGroupRoomId ? (
    <GroupChatPane
      key={JSON.stringify([host.id, activeGroupRoomId])}
      hostId={host.id}
      roomId={activeGroupRoomId}
      colors={colors}
      snapshot={activeGroupQuery.data ?? null}
      loading={activeGroupQuery.isLoading}
      bots={allBots}
      groups={groups}
      loopCap={groupLoopCap}
      enableGenUi={persistedUi.enableGenUi}
      localApi={localBotHost.api}
      localHost={localBotHost}
      compact={layout.compact}
      bottomInset={bottomInset}
      onBack={layout.compact ? () => setActiveGroupRoomId(null) : undefined}
      onRenameRoom={() => {
        const room = activeGroupQuery.data?.room;
        if (room) setRenamingGroup({ roomId: room.id, name: room.name });
      }}
      onSendMessage={async (roomId, text, mentions, payload) => {
        await groupActions.sendMessage({
          roomId,
          text,
          mentions,
          clientMessageId: newMessageId(),
          ...(payload?.images?.length ? { images: payload.images } : {}),
          ...(payload?.attachments?.length ? { attachments: payload.attachments } : {}),
        });
      }}
      onSetPrimary={async (botId) => {
        await groupActions.updateRoom({ roomId: activeGroupRoomId, primaryBotId: botId });
      }}
      onToggleMemberStatus={async (botId, nextStatus) => {
        await groupActions.updateRoom({
          roomId: activeGroupRoomId,
          memberStatus: { botId, status: nextStatus },
        });
      }}
      onInviteMembers={async (botIds, syncSummary) => {
        await groupActions.inviteMembers({ roomId: activeGroupRoomId, botIds, syncSummary });
      }}
      onRemoveMember={async (botId) => {
        await groupActions.removeMember({ roomId: activeGroupRoomId, botId });
      }}
      onSetMemberModel={async (botId, modelOverride) => {
        const result = await groupActions.setMemberModel({
          roomId: activeGroupRoomId,
          botId,
          modelOverride,
        });
        return { notice: result.notice, partialWarning: result.partialWarning };
      }}
      onContinue1v1={async (botId) => {
        await continueGroupIn1v1(activeGroupRoomId, botId);
      }}
      onSteerThread={async (threadId, text) => {
        await groupActions.steerThread({ roomId: activeGroupRoomId, threadId, text });
      }}
      onStopMainTurn={async (target) => { await groupActions.stopMainTurn({ roomId: activeGroupRoomId, ...target }); }}
      onStopThread={async (threadId) => {
        await groupActions.stopThread({ roomId: activeGroupRoomId, threadId });
      }}
      onContinueLoop={async () => {
        await groupActions.continueLoop({ roomId: activeGroupRoomId });
      }}
      onSaveInstructions={async (instructions) => {
        await groupActions.updateRoom({ roomId: activeGroupRoomId, instructions });
      }}
      onChangeAutonomyMode={async (autonomyMode) => {
        await groupActions.updateRoom({ roomId: activeGroupRoomId, autonomyMode });
      }}
      onToggleAutoRelayPaused={async (autoRelayPaused) => {
        await groupActions.updateRoom({ roomId: activeGroupRoomId, autoRelayPaused });
      }}
      onOpenNativeAgentSession={(botId, agentId) => {
        const bot = allBots.find((entry) => entry.id === botId);
        if (!bot) return void toast.show(t("group.botDeletedToast"));
        if (!openChatInPaseo(bot, agentId)) toast.error(t("common.hostNotConnected"));
      }}
      onOpenAgentSession={(botId, agentId) => {
        // 已删除 Bot 的委派胶囊/执行记录：给出提示，不静默无反应。
        if (!allBots.some((entry) => entry.id === botId)) return void toast.show(t("group.botDeletedToast"));
        const roomName =
          activeGroupQuery.data?.room.name ??
          groupRoomsQuery.data?.find((r) => r.id === activeGroupRoomId)?.name ??
          activeGroupRoomId;
        select(
          { botId, chatId: agentId },
          { open: false, section: null },
          { forceEmbedded: true, returnToGroup: { roomId: activeGroupRoomId, roomName } },
        );
      }}
    />
  ) : selectedBot && selection ? (
    selectedChat()
    ) : isStreamMode && selection ? (
      // 选中的 Bot 已被删除（旧路由/返回栈）：直接显示人才库，不闪 Splash；状态由 missingSelectedBot 收敛。
      talentDirectory()
    ) : (
      <Splash colors={colors} />
    );

  const settingsPanel =
    selectedBot && panel.open ? (
      <BotPanel
        key={`${selectedBot.id}:${panelVersion}`}
        colors={colors}
        compact={layout.compact}
        hostHeader={routed}
        bottomInset={bottomInset}
        bot={selectedBot}
        localHost={localHost}
        history={settings.values.history}
        library={library}
        groups={groups}
        section={panel.section}
        onSection={(section) => routed ? openPanel(selectedBot, section) : setPanel({ open: true, section })}
        onClose={() => setPanel({ open: false, section: panel.section })}
        onPatch={(patch) => patchBot(selectedBot.id, patch)}
        flush={flush}
        onRestore={(snapshot) => {
          patchBot(selectedBot.id, snapshot);
          setPanelVersion((version) => version + 1);
          toast.show(t("chat.restored"), { variant: "success" });
        }}
        onToggleArchive={() => toggleBotArchived(selectedBot)}
        onDelete={() => confirmRemoveBot(selectedBot)}
        onSetup={() => select({ botId: selectedBot.id, chatId: null, prompt: SETUP_PROMPT, title: bi("Setup", "初始化设置") })}
        onOpenChat={(chatId) => {
          select({ botId: selectedBot.id, chatId });
          // On phones the panel covers the chat.
          if (layout.compact && !routed) setPanel({ open: false, section: panel.section });
        }}
      />
    ) : null;

  const libraryScreen = libraryView ? (
    <LibraryView
      colors={colors}
      layout={layout}
      hostNavigation={routed}
      bottomInset={bottomInset}
      values={settings.values}
      commit={commit}
      target={libraryView.target}
      onTarget={(target) => routed ? enterLibrary(target) : setLibraryView({ target })}
      onBack={() => setLibraryView(null)}
    />
  ) : null;

  // On desktop Skills & Tools takes over the screen, like Paseo's settings.
  if (libraryScreen && !layout.compact) {
    return <View ref={surfaceVisibility.ref} collapsable={false} style={{ flex: 1, minHeight: 0, overflow: "hidden", backgroundColor: colors.surface0, paddingBottom: keyboardHeight }}>{libraryScreen}</View>;
  }

  const markdownHost = selectedBot && !activeGroupRoomId ? resolveHost(selectedBot.hostId) : localBotHost;
  const markdownHostContext = {
    hostId: markdownHost.key,
    rpcHostId: host.id,
    isLocal: markdownHost.key !== host.id ? false : confirmedDeviceHosts.has(host.id) ? true : null,
    confirmLocal: async () => {
      if (confirmedDeviceHosts.has(host.id)) return true;
      const confirmed = await confirmDialog({ title: t("markdown.confirmLocalTitle"), message: t("markdown.confirmLocalMessage", { host: host.label }), confirmLabel: t("markdown.confirmLocalAction"), cancelLabel: t("common.cancel") });
      if (confirmed) confirmedDeviceHosts.add(host.id);
      return confirmed;
    },
  };

  return (
    <MarkdownHostProvider value={markdownHostContext}>
    <LibraryNavigation.Provider value={(target = null) => enterLibrary(target)}>
    {getPendingChatDeletions().filter((entry) => deletionHostKeys.includes(entry.hostKey)).map((entry) => (
      <View key={JSON.stringify([entry.hostKey, entry.chatId])} style={{ padding: 12, backgroundColor: colors.surface1, flexDirection: "row", gap: 12 }}>
        <Text style={{ color: colors.statusDanger, flex: 1 }}>{entry.title ?? entry.chatId}：{entry.needsSave ? "会话已归档并封锁发送，删除记录尚未保存。" : "会话已删除，历史记录尚未清理。"}</Text>
        <Pressable accessibilityRole="button" onPress={() => {
          const bot = allBots.find((bot) => bot.id === entry.botId && resolveHost(bot.hostId).key === entry.hostKey);
          if (bot) void deleteDirectChat(bot, resolveHost(bot.hostId), { id: entry.chatId, title: entry.title ?? null } as PaseoAgent);
          else toast.error("目标 Bot 不可用，无法重试删除。");
        }}>
          <Text style={{ color: colors.accent }}>{entry.needsSave ? "重试保存删除记录" : "重试清理历史记录"}</Text>
        </Pressable>
      </View>
    ))}
    {/* The host gives plugin surfaces no keyboard handling; lift everything above the keyboard. */}
    <View
      ref={surfaceVisibility.ref}
      collapsable={false}
      style={{ flex: 1, minHeight: 0, overflow: "hidden", backgroundColor: colors.surface0, paddingBottom: keyboardHeight }}
      onLayout={(event) => setSurfaceWidth(event.nativeEvent.layout.width)}
    >
      {routed ? (
        <View ref={paneRef} collapsable={false} style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
          {screen !== "bots" && !isDeletedBotRoute(params) && !missingSelectedBot ? <MobileNavigation colors={colors} screen={screen} params={params} openScreen={openScreen!} /> : null}
          {libraryScreen ?? settingsPanel ?? (selection || teamMap || (isStreamMode && (activeGroupRoomId || talentOpen)) ? pane : (
            <>
              {tabProps ? <TeamTabSwitcher {...tabProps} /> : null}
              {sidebar}
            </>
          ))}
        </View>
      ) : layout.compact ? (
        <View ref={paneRef} collapsable={false} style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
          {tabProps ? <TeamTabSwitcher {...tabProps} /> : null}
          {sidebar}
          {selection || teamMap || (isStreamMode && (activeGroupRoomId || talentOpen)) ? (
            <SlideOver
              onClose={() => {
                setReturnToGroup(null);
                if (teamMap) setTeamMap(false);
                else if (talentOpen) setTalentOpen(false);
                else if (activeGroupRoomId) setActiveGroupRoomId(null);
                else setSelection(null);
              }}
            >
              {pane}
            </SlideOver>
          ) : null}
          {settingsPanel ? (
            <SlideOver onClose={() => setPanel({ open: false, section: null })} onBack={() => (panel.section ? goBack() : false)}>
              {settingsPanel}
            </SlideOver>
          ) : null}
          {libraryScreen ? <SlideOver onClose={() => setLibraryView(null)}>{libraryScreen}</SlideOver> : null}
        </View>
      ) : (
        <>
          {tabProps ? <TeamTabsRow {...tabProps} /> : null}
          <View style={{ flex: 1, minHeight: 0, flexDirection: "row", overflow: "hidden" }}>
            <View style={{ width: columns.list, minHeight: 0, borderRightWidth: 1, borderRightColor: colors.border, backgroundColor: nativeTokens(colors).surfaceSidebar }}>
              {sidebar}
              <ResizeHandle side="right" width={columns.list} onResize={(width) => setDragWidths((current) => ({ ...current, list: width }))} onCommit={(width) => commitWidth("listWidth", width)} />
            </View>
            <View ref={paneRef} collapsable={false} style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}>{pane}</View>
            {settingsPanel && columns.panel !== null ? (
              <View style={{ width: columns.panel, minHeight: 0, borderLeftWidth: 1, borderLeftColor: colors.border }}>
                {settingsPanel}
                <ResizeHandle side="left" width={columns.panel} onResize={(width) => setDragWidths((current) => ({ ...current, panel: width }))} onCommit={(width) => commitWidth("panelWidth", width)} />
              </View>
            ) : null}
          </View>
        </>
      )}

      {editingTeam ? (
        <TeamSheet
          colors={colors}
          group={editingTeam === "new" ? null : editingTeam}
          groups={groups}
          bots={allBots}
          onClose={() => setEditingTeam(null)}
          onSave={(draft) => {
            const id = editingTeam === "new" ? null : editingTeam.id;
            const teamId = id ?? newGroupId();
            setEditingTeam(null);
            // A new team opens in its tab.
            void commit((values) => ({ ...values, groups: saveTeam(values.groups ?? [], id, draft, teamId, new Date().toISOString()) })).then((saved) => saved && !id && updateUi((current) => ({ ...current, tab: teamId })));
          }}
          onDelete={editingTeam === "new" ? undefined : () => void deleteTeam(editingTeam).then((deleted) => deleted && setEditingTeam(null))}
        />
      ) : null}
      {creating ? (
        <NewBotDialog
          colors={colors}
          onClose={() => setCreating(false)}
          presets={settings.status === "ready" ? (settings.values.presets ?? []) : []}
          defaults={settings.values.defaults ?? DEFAULT_BOT_DEFAULTS}
          localHost={localHost}
          library={library}
          groups={groups}
          bots={allBots}
          onDeletePreset={async (preset) => {
            if (await confirmDialog({ title: t("dialog.deletePreset.title"), message: t("dialog.deletePreset.message", { name: preset.name }), confirmLabel: t("common.delete"), destructive: true })) {
              await commit((values) => ({ ...values, presets: (values.presets ?? []).filter((entry) => entry.id !== preset.id) }));
            }
          }}
          onCreate={async (draft) => {
            const bot = botFromDraft(draft, defaultProvider());
            const now = new Date().toISOString();
            // 身份、模型、能力、团队归属与「下次沿用」的默认值一次写入；创建后照旧打开新 Bot。
            // 保存成功才关弹窗：失败时弹窗留着并显示错误，草稿不丢。
            const saved = await addBot(bot, "overview", (values) => ({ ...values, defaults: defaultsFromDraft(draft), groups: draft.teamId ? joinTeam(values.groups ?? [], draft.teamId, bot.id, now) : values.groups }));
            if (saved) setCreating(false);
            return saved;
          }}
          onImport={async (json) => {
            const { bots, teams } = await importTeam({ json });
            setCreating(false);
            const saved = await commit((values) => addImportedBots(values, bots, teams));
            const first = bots[0]?.bot;
            if (saved && first) {
              if (routed) openPanel(first, "overview");
              else {
                select({ botId: first.id, chatId: null }, { open: true, section: "overview" });
                setPanel({ open: true, section: "overview" });
              }
              if (bots.length > 1) toast.show(t("chat.addedBots", { count: bots.length }), { variant: "success" });
            }
          }}
        />
      ) : null}

      {teamFile ? <TeamFileDialog colors={colors} onClose={() => setTeamFile(false)} /> : null}

      {renaming ? (
        <RenameDialog
          colors={colors}
          title={t("menu.renameBot")}
          initialValue={renaming.name}
          placeholder={renaming.name}
          onClose={() => setRenaming(null)}
          onSubmit={async (name) => {
            if (!(await updateBot(renaming.id, { name }, true))) throw new Error(t("common.unableToSave"));
            // The identity section holds its own copy of the name.
            if (panel.open && selection?.botId === renaming.id) setPanelVersion((version) => version + 1);
          }}
        />
      ) : null}

      {renamingChat ? (() => {
        const currentCustom = listUi.chatTitles[chatTitleKey(renamingChat.host.key, renamingChat.chatId)]?.trim() ?? "";
        const initialDisplay = resolveChatTitle({
          hostKey: renamingChat.host.key,
          chatId: renamingChat.chatId,
          nativeTitle: renamingChat.nativeTitle,
          chatTitles: listUi.chatTitles,
          fallback: "",
        });
        return (
          <RenameDialog
            colors={colors}
            title={t("menu.renameChat")}
            initialValue={initialDisplay}
            placeholder={t("dialog.renameChat.placeholder")}
            allowEmpty
            canReset={Boolean(currentCustom)}
            resetLabel={t("dialog.renameChat.reset")}
            maxLength={MAX_TITLE_CHARS}
            onClose={() => setRenamingChat(null)}
            onSubmit={(name) => saveChatTitle(renamingChat, name)}
          />
        );
      })() : null}

      {exporting ? <ExportDialog colors={colors} bot={exporting} onClose={() => setExporting(null)} /> : null}

      {creatingGroup ? (
        <CreateGroupDialog
          colors={colors}
          bots={allBots}
          groups={groups}
          onClose={() => setCreatingGroup(false)}
          onSubmit={async ({ name, memberBotIds, primaryBotId, autonomyMode, instructions }) => {
            const snapshot = await groupActions.createRoom({ name, memberBotIds, primaryBotId, autonomyMode, instructions });
            selectGroup(snapshot.room.id);
          }}
        />
      ) : null}

      {pickingDirectBot ? (
        <PickDirectBotDialog
          colors={colors}
          bots={allBots}
          onClose={() => setPickingDirectBot(false)}
          onPick={(bot) => select({ botId: bot.id, chatId: null }, { open: false, section: null }, { forceEmbedded: true })}
        />
      ) : null}

      {promoting ? (
        <PromoteToGroupDialog
          colors={colors}
          sourceBot={promoting.bot}
          initialTitle={promoting.title}
          bots={allBots}
          groups={groups}
          onClose={() => setPromoting(null)}
          onSubmit={async ({ name, inviteBotIds, syncSummary }) => {
            const snapshot = await groupActions.promoteToGroup({
              sourceBotId: promoting.bot.id,
              sourceChatId: promoting.chatId,
              name,
              inviteBotIds,
              syncSummary,
            });
            selectGroup(snapshot.room.id);
          }}
        />
      ) : null}

      {renamingGroup ? (
        <RenameDialog
          colors={colors}
          title={t("common.rename")}
          initialValue={renamingGroup.name}
          placeholder={renamingGroup.name}
          onClose={() => setRenamingGroup(null)}
          onSubmit={async (name) => {
            await groupActions.updateRoom({ roomId: renamingGroup.roomId, name });
          }}
        />
      ) : null}

      {archiveUndo || botArchiveUndo ? (
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            left: 16,
            right: 16,
            bottom: 20 + bottomInset,
            alignItems: "center",
            gap: 8,
            zIndex: 60,
          }}
        >
          {archiveUndo ? (
            <UndoToast
              colors={colors}
              text={`${t("archive.toastArchived")} · ${archiveUndo.title}`}
              undoLabel={undoingArchive ? t("archive.restoring") : t("archive.undo")}
              busy={undoingArchive}
              onUndo={() => {
                const pending = archiveUndo;
                if (!pending || undoingArchive) return;
                setUndoingArchive(true);
                void restoreArchivedChat(pending.bot, pending.host, pending.chatId)
                  .then(() => {
                    setArchiveUndo(null);
                  })
                  .catch((error: unknown) => {
                    toast.error(t("archive.restoreFailed", { error: errorText(error) }));
                  })
                  .finally(() => setUndoingArchive(false));
              }}
              onClose={() => setArchiveUndo(null)}
            />
          ) : null}
          {botArchiveUndo ? (
            <UndoToast
              colors={colors}
              text={t("talent.archivedToast", { name: botArchiveUndo.name })}
              undoLabel={t("archive.undo")}
              busy={false}
              onUndo={() => {
                const pending = botArchiveUndo;
                setBotArchiveUndo(null);
                void updateBot(pending.botId, { archived: false });
              }}
              onClose={() => setBotArchiveUndo(null)}
            />
          ) : null}
        </View>
      ) : null}
    </View>
    </LibraryNavigation.Provider>
    </MarkdownHostProvider>
  );
}

/** Always available, including when a phone restores a detail page with no Back history. */
/** 底部撤销条：会话归档与 Bot 归档共用（宿主 toast 不支持操作按钮）。 */
function UndoToast({ colors, text, undoLabel, busy, onUndo, onClose }: { colors: Colors; text: string; undoLabel: string; busy: boolean; onUndo(): void; onClose(): void }) {
  const { t } = useI18n();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: nativeTokens(colors).borderAccent,
        backgroundColor: colors.surface1,
        shadowColor: nativeTokens(colors).dark ? "rgba(0, 0, 0, 0.35)" : "rgba(0, 0, 0, 0.10)",
        shadowOffset: { width: 0, height: 4 },
        shadowRadius: 12,
        elevation: 6,
        maxWidth: 420,
      }}
    >
      <Icon name="Archive" size={15} color={colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(13), flexShrink: 1 }}>
        {text}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("archive.undo")}
        disabled={busy}
        onPress={onUndo}
        style={({ pressed }) => ({
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 8,
          backgroundColor: colors.accent,
          opacity: busy ? 0.5 : pressed ? 0.85 : 1,
        })}
      >
        <Text style={{ color: colors.accentForeground, fontSize: ui(12), fontWeight: "600" }}>{undoLabel}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={t("common.close")} onPress={onClose} style={{ padding: 2 }}>
        <Icon name="X" size={14} color={colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

function MobileNavigation({ colors, screen, params, openScreen }: {
  colors: Colors;
  screen: BotScreen;
  params: PluginScreenProps["params"];
  openScreen(input: PluginOpenScreenInput): void;
}) {
  const parent = parentScreen(screen, params);
  const link = (label: string, target: PluginOpenScreenInput) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Back to ${label.toLowerCase()}`}
      onPress={() => openScreen(target)}
      style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 8, backgroundColor: pressed ? colors.surface1 : "transparent" })}
    >
      <Icon name="ChevronLeft" size={16} color={colors.foregroundMuted} />
      <Text style={{ color: colors.foregroundMuted, fontSize: ui(14) }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4, backgroundColor: colors.surface0 }}>
      {link("Bots", { screenId: "bots" })}
      {parent && parent.target.screenId !== "bots" ? link(parent.label, parent.target) : null}
    </View>
  );
}

interface SelectedChatProps {
  colors: Colors;
  bot: Bot;
  library: Library;
  selection: Selection;
  selectionIdentity: string;
  localHost: LocalHost;
  panelOpen: boolean;
  hostHeader?: boolean;
  layout: PluginScreenProps["layout"];
  keyboardOpen: boolean;
  typeVersion: number;
  visible: boolean;
  density: ChatDensity;
  enableGenUi: boolean;
  chatTitles?: Readonly<Record<string, string>>;
  onRenameChat?(botHost: BotHost, chatId: string, nativeTitle: string | null): void;
  onOpenInPaseo?(): void;
  onBack?(): void;
  onBotMenu(anchor: LayoutRectangle | null): void;
  onTogglePanel(): void;
  onStarted(chatId: string): void;
  onOpenChat(chatId: string): void;
  onOpenChatInBots(chatId: string): void;
  onForkedChat?(sourceAgentId: string, newAgentId: string): void;
  onOpenBotChat?(botId: string, chatId: string): void;
  onContinueArchived?(bot: Bot, botHost: BotHost, chatId: string): Promise<void>;
  onPromoteToGroup?(bot: Bot, chatId: string | null, title: string): void;
  returnToGroup?: { roomId: string; roomName: string } | null;
  onReturnToGroup?(): void;
}

function SelectedChat({ colors, bot, library, selection, selectionIdentity, localHost, panelOpen, hostHeader, layout, keyboardOpen, typeVersion, visible, density, enableGenUi, chatTitles, onRenameChat, onOpenInPaseo, onBack, onBotMenu, onTogglePanel, onStarted, onOpenChat, onOpenChatInBots, onForkedChat, onOpenBotChat, onContinueArchived, onPromoteToGroup, returnToGroup, onReturnToGroup }: SelectedChatProps) {
  const { t } = useI18n();
  const host = useBotHost(bot.hostId, localHost);
  const chat = useChat(host.api, selection.chatId, host.isLocal);
  const deletedChatKeys = useDeletedChatKeys();
  const ensureHome = useRpc(ensureBotHomeRpc);
  const compose = useRpc(systemPromptRpc);
  const mountServers = useRpc(mountRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const composerDrafts = useDraftStore();

  const start = async (message: OutgoingMessage, title?: string) => {
    if (!host.api) throw new Error(`${host.label} is offline.`);
    const release = beginDraftCreation(composerDrafts, composerDraftKey(host.key, bot.id, null));
    try {
      // The bot's folder holds its memory and skills even when it works elsewhere.
      const home = await ensureHome({ botId: bot.id });
      const placement = bot.cwd ? { path: bot.cwd, projectRoot: null } : { path: home.path, projectRoot: home.root };
      // 使用生效后的 effectiveBot 生成系统提示词，确保与新会话覆盖后的 Provider 一致。
      const effectiveBot = applyModelOverride(bot, message.modelOverride);
      const { systemPrompt } = await compose({ bot: effectiveBot, local: host.isLocal, message: message.text });
      // The plugin's tools and connected apps go through this host's relay, so only bots here get them.
      const agentId = newUuid();
      const plugin = host.isLocal ? await mountServers({ botId: bot.id, agentId }) : {};
      const visiblePrompt = stripConversationContext(message.text);
      const id = await startBotChat(host.api, {
        bot,
        library,
        ...(host.isLocal ? { agentId } : {}),
        plugin,
        placement,
        prompt: message.text,
        title: title ?? (visiblePrompt.attached ? normalizeChatTitle(visiblePrompt.text) || t("chat.newChat") : undefined),
        systemPrompt,
        images: message.images,
        attachments: message.attachments,
        clientMessageId: message.messageId,
        ...(message.modelOverride ? { modelOverride: message.modelOverride } : {}),
      });
      // H1 & H3 两阶段安全交接：先复制乐观条目并迁移首发附件作用域，广播给同草稿其他副本，后台失效列表缓存不阻塞跳转，完成路由切换后再清理源键。
      const fromKey = optimisticChatKey(host.key, bot.id, null, selectionIdentity);
      const toKey = optimisticChatKey(host.key, bot.id, id);
      copyOptimisticTo(fromKey, toKey, message.messageId);
      handoffSentAttachments(fromKey, toKey, message.messageId);
      recordDraftStarted(fromKey, id);
      void queryClient.invalidateQueries({ queryKey: ["paseo-bots", "chats", host.key, bot.id] });
      onStarted(id);
      // 延迟清理源草稿键，确保同草稿其他已挂载副本在完成 siblingStartedChatId 导航切换前零空帧。
      const cleanupTimer = setTimeout(() => removeOptimistic(fromKey, message.messageId), 200);
      (cleanupTimer as { unref?: () => void }).unref?.();
    } finally {
      release();
    }
  };

  // Keep the bot's workspace named after the bot.
  useEffect(() => {
    if (!host.api || bot.cwd || !bot.name.trim()) return;
    const api = host.api;
    const timer = setTimeout(() => {
      void ensureHome({ botId: bot.id })
        .then((home) => syncBotWorkspaceTitle(api, bot, { path: home.path, projectRoot: home.root }))
        .catch(() => {});
    }, 1000);
    return () => clearTimeout(timer);
    // Only the name matters here.
  }, [bot.name, host.api]);
  // H1 多副本草稿同步：同一草稿若由另一已挂载副本完成创建，自动承接其新 chatId 避免停留在过期空白页。
  const draftOptKey = selection.chatId === null ? optimisticChatKey(host.key, bot.id, null, selectionIdentity) : null;
  const siblingStartedChatId = useDraftStartedChatId(draftOptKey);
  useEffect(() => {
    if (selection.chatId === null && siblingStartedChatId) {
      onStarted(siblingStartedChatId);
    }
  }, [selection.chatId, siblingStartedChatId]);

  // "Set up with the bot" opens a new chat that sends its first message straight away.
  const autoStartedSelection = useRef<string | null>(null);
  useEffect(() => {
    if (selection.chatId !== null || !selection.prompt || autoStartedSelection.current === selectionIdentity || !host.api) return;
    autoStartedSelection.current = selectionIdentity;
    if (!claimAutomaticChat(selectionIdentity)) return;
    const autoMessageId = newMessageId();
    const autoOptKey = optimisticChatKey(host.key, bot.id, null, selectionIdentity);
    enqueueOptimistic(autoOptKey, { messageId: autoMessageId, text: selection.prompt, attachments: [], createdAt: Date.now(), status: "starting", baseMaxSeq: 0 });
    start({ text: selection.prompt, messageId: autoMessageId, images: [], attachments: [] }, selection.title).catch((error: unknown) => {
      removeOptimistic(autoOptKey, autoMessageId);
      retryAutomaticChat(selectionIdentity);
      toast.error(`Couldn't start: ${errorText(error)}`);
    });
  }, [host.api, selection, selectionIdentity]);

  return (
    <ChatPane
      colors={colors}
      bot={bot}
      host={host}
      chat={chat}
      chatId={selection.chatId}
      panelOpen={panelOpen}
      hostHeader={hostHeader}
      layout={layout}
      keyboardOpen={keyboardOpen}
      typeVersion={typeVersion}
      visible={visible}
      draftId={selection.chatId === null ? selectionIdentity : null}
      density={density}
      enableGenUi={enableGenUi}
      chatTitles={chatTitles}
      onRenameChat={selection.chatId && onRenameChat ? () => onRenameChat(host, selection.chatId!, chat.agent?.title ?? null) : undefined}
      onOpenInPaseo={onOpenInPaseo}
      onBack={onBack}
      onBotMenu={onBotMenu}
      onTogglePanel={onTogglePanel}
      onStart={start}
      onOpenChat={onOpenChat}
      onOpenChatInBots={onOpenChatInBots}
      onForkedChat={onForkedChat}
      onOpenBotChat={onOpenBotChat}
      onRestoreArchived={
        selection.chatId && host.api
          ? async () => {
              await restoreArchivedAgent({
                api: host.api!,
                queryClient,
                hostKey: host.key,
                botId: bot.id,
                chatId: selection.chatId!,
                deletedChatKeys,
                refreshChat: async () => {
                  await chat.refreshAgent?.();
                  chat.retry();
                },
              });
              toast.show(t("archive.restored"), { variant: "success" });
            }
          : undefined
      }
      onContinueArchived={
        selection.chatId && host.isLocal && onContinueArchived
          ? () => onContinueArchived(bot, host, selection.chatId!)
          : undefined
      }
      onPromoteToGroup={
        onPromoteToGroup
          ? () =>
              onPromoteToGroup(
                bot,
                selection.chatId,
                resolveChatTitle({
                  hostKey: host.key,
                  chatId: selection.chatId,
                  nativeTitle: chat.agent?.title,
                  chatTitles,
                  fallback: "",
                }),
              )
          : undefined
      }
      returnToGroup={returnToGroup}
      onReturnToGroup={onReturnToGroup}
    />
  );
}
