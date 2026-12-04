import { chatWriteGuard, isChatSendBlocked, runChatSend, runChatSendAcross } from "./composer/deletion";
import type { PluginTheme } from "@getpaseo/plugin";
import type { PaseoAgent, PaseoAgentSendOptions } from "../paseo";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, Modal, SettingsAction, SettingsCard, SettingsRow, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View, useWindowDimensions, type TextInput as NativeTextInput } from "react-native";
import { newAttachmentId, normalizeMimeType, preflightFile, toWire, type ComposerAttachment } from "../../shared/attachments";
import { botSettings, type Bot } from "../../shared/bot";
import { resolveChatTitle } from "../../shared/chat";
import { chatTransferRpc, uploadRpc } from "../../shared/rpc";
import { expandLearn, LEARN_COMMAND } from "../../shared/skills";
import { AttachmentPill, PendingAttachmentPill } from "../AttachmentPill";
import { Avatar } from "../Avatar";
import { listBotChats, type BotChat } from "../chat-directory";
import { useDeletedChatKeys, type BotHost } from "../data";
import { isChatDeleted } from "../../shared/chat";
import { assertChatNotDeleted, isChatDeletionPending, getLatestDeletedChatKeys, hasActiveSettingsObserver } from "../lib/delete-chat";
import { homeIndicatorInset } from "../keyboard";
import { CONTENT_MAX_WIDTH, errorText, nativeTokens, placeholderColor, useHover } from "../native";
import { forgetSent, newMessageId, rememberSent } from "../sent-attachments";
import { stopAgent } from "../stop-agent";
import { measureAnchor, useMenu, type MenuEntry } from "../ui/Menu";
import { decodeUtf8, domNode, focusWithRetries, listenForFileDrop, listenForImagePaste, pickFileHandles, surfaceIsVisible, type FileHandle } from "../web";
import { content, ui } from "../typography";
import { useI18n } from "../i18n";
import type { ChatPaneProps, OutgoingMessage } from "../ChatPane";
import { CommandMenu } from "./composer/CommandMenu";
import { MentionMenu } from "./composer/MentionMenu";
import { filterTransferTargetChats, groupMentionCandidates, parseMentionQuery, stripMentionToken, type MentionCandidate } from "./composer/mention";
import { ContextMeter } from "./composer/ContextMeter";
import { queueMessage, requeueFront, takeQueuedMessage, useDraftAttachmentPending, useDraftCreationPending, useDraftStore, useQueue, useQueuePaused } from "./composer/drafts";
import { listenForDraftMutation, mutateDraft } from "./composer/draft-mutations";
import { beginDraftAttachments, draftCreationGuard, isDraftAttachmentPending, isDraftCreationPending } from "./composer/draft-creation";
import { setQueuePaused } from "./composer/queue-pause";
import { useInputHeight } from "./composer/height";
import {
  activeTurnBehaviorFor,
  applyCommand,
  commandQuery,
  composerDraftKey,
  contextUsage,
  filterCommands,
  isImeComposing,
  MIN_INPUT_HEIGHT_NATIVE,
  MIN_INPUT_HEIGHT_WEB,
  resolveActiveSendBehavior,
  resolveAlternateAction,
  resolveDefaultAction,
  resolveEnterKey,
  resolveMaxInputHeight,
  resolvePrimaryAction,
  restoreFailedSend,
  shouldDrainQueue,
  queueDrainAfterRunning,
  submitAccessibilityLabel,
  type ComposerKeyEvent,
  type QueuedMessage,
  type QueueDrainState,
  type SendAction,
  type SlashCommand,
  withPluginCommands,
} from "./composer/logic";
import { useSendBehavior } from "./composer/storage";
import { tooltip } from "../ui/Tooltip";
import type { ChatModelOverride } from "../../shared/bot";
import type { RefreshAgentResult } from "../useChat";
import { ConversationContextBar } from "./composer/ConversationContextBar";
import { attachConversationContext, consumeConversationContext, getConversationContext, invalidateContextRequests, useConversationContext, waitForContextReady } from "./composer/conversation-context";
import { enqueueOptimistic, optimisticChatKey, removeOptimistic } from "./optimistic";
import { ModelPicker } from "./composer/ModelPicker";

type Colors = PluginTheme["colors"];
type Permission = PaseoAgent["pendingPermissions"][number];

const web = Platform.OS === "web";
/** Paseo's palette: red-600 for the stop button, red-500 for inline send errors. */
const RED_600 = "#dc2626";
const RED_500 = "#ef4444";
const FAILED_TO_SEND = "Failed to send message";

interface ComposerProps {
  colors: Colors;
  bot: Bot;
  host: BotHost;
  agentId: string | null;
  running: boolean;
  layout: ChatPaneProps["layout"];
  keyboardOpen: boolean;
  /** 新建会话草稿隔离标识（chatId === null 时区分同 Bot 的不同新建页）。 */
  draftId?: string | null;
  /** 发送时刻该会话真实 timeline 的最大 seq，用于防历史同文误消乐观消息。 */
  baseMaxSeq?: number;
  /** 发送时刻该会话的 timeline epoch。 */
  chatEpoch?: string | null;
  /** The chat's live agent snapshot: pending permissions (stop), last usage (context meter). */
  agent?: PaseoAgent | null;
  onStart(message: OutgoingMessage): Promise<void>;
  /** 发送完成后立即触发无防抖增量同步。 */
  onSyncNow?(): void;
  /** 新会话（agentId === null）的临时模型覆盖。 */
  modelOverride?: ChatModelOverride | null;
  onModelOverrideChange?(next: ChatModelOverride | null): void;
  /** 已有会话切换模型/思考强度后立即刷新 agent 快照。 */
  onRefreshAgent?(): Promise<RefreshAgentResult>;
  /** 跨服务商续聊创建成功后自动跳转到新会话。 */
  onOpenChatInBots?(chatId: string): void;
  /** 跨服务商续聊创建成功后交由父层做导航守卫。 */
  onForkedChat?(sourceAgentId: string, newAgentId: string): void;
  /** 转交成功后支持跳转至目标 Bot 会话。 */
  onOpenBotChat?(botId: string, chatId: string): void;
  /** 本地提交消息成功入队时通知 ChatStream 滚底一次。 */
  onLocalSubmit?(): void;
}

/** One composer per chat, so each chat keeps its own draft, height and queue. */
export function Composer(props: ComposerProps) {
  const draftKey = composerDraftKey(props.host.key, props.bot.id, props.agentId);
  return <ChatComposer key={draftKey} draftKey={draftKey} {...props} />;
}

const PLUGIN_COMMANDS: SlashCommand[] = [{ ...LEARN_COMMAND, kind: "command" }];

// Commands are listed per live session; cache them per agent for the session.
const commandCache = new Map<string, Promise<{ commands: SlashCommand[]; error: string | null }>>();

// Paseo's composer (composer/index.tsx + composer/input/input.tsx): the queue track and any
// send error above a surface1 card with a borderAccent frame, radius 16; attachment tray,
// auto-growing input, then a toolbar with "Add attachment" on the left and the context
// meter and send/stop button on the right.
function ChatComposer({ colors, bot, host, agentId, running, layout, keyboardOpen, draftId, baseMaxSeq = 0, chatEpoch = null, agent, onStart, onSyncNow, onLocalSubmit, modelOverride, onModelOverrideChange, onRefreshAgent, onOpenChatInBots, onForkedChat, onOpenBotChat, draftKey }: ComposerProps & { draftKey: string }) {
  const { t, bi } = useI18n();
  const toast = useToast();
  const menu = useMenu();
  const queryClient = useQueryClient();
  const settings = useSettings(botSettings);
  const upload = useRpc(uploadRpc);
  const chatTransfer = useRpc(chatTransferRpc);
  const tokens = nativeTokens(colors);
  const { height: windowHeight } = useWindowDimensions();
  const drafts = useDraftStore();
  const conversationContext = useConversationContext(drafts, draftKey);
  const deletedKeys = useDeletedChatKeys();
  const canWriteDraft = () => !isChatSendBlocked(draftKey) && (!agentId || (
    !isChatDeletionPending(host.key, agentId) && !isChatDeleted([...deletedKeys(), ...getLatestDeletedChatKeys(host.key, queryClient)], host.key, agentId)
  ));
  // 卸载且无任何活跃设置观察者时，无法感知外部新修订，禁止凭旧授权落盘。
  const canPersistDraft = () => (mounted.current || hasActiveSettingsObserver()) && canWriteDraft();
  const creationPending = useDraftCreationPending(drafts, draftKey) && agentId === null;
  const attachmentsPending = useDraftAttachmentPending(drafts, draftKey) && agentId === null;
  const initial = useMemo(() => drafts.get(draftKey), [drafts, draftKey]);
  const [text, setText] = useState(initial?.text ?? "");
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(initial?.attachments ?? []);
  const [pending, setPending] = useState<{ id: string; name: string }[]>([]);
  const [processing, setProcessing] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [transferTarget, setTransferTarget] = useState<{
    bot: Bot;
    targetAgentId: string | null;
    targetChatTitle: string | null;
    includeContext: boolean;
  } | null>(null);
  const [transferBanner, setTransferBanner] = useState<{
    targetBotId: string;
    targetName: string;
    agentId: string;
  } | null>(null);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [mentionKeyNavNonce, setMentionKeyNavNonce] = useState(0);
  const [activeMentionBotId, setActiveMentionBotId] = useState<string | null>(null);
  const targetChatButtonRef = useRef<View>(null);
  const [stopping, setStopping] = useState(false);
  const stopLock = useRef(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const pasteGuard = useRef<(() => boolean) | null>(null);
  const queuePaused = useQueuePaused(draftKey);
  const [drain, setDrain] = useState<QueueDrainState>(() => queuePaused ? "stopped" : "idle");
  const [commandState, setCommandState] = useState<{ agentId: string; commands: SlashCommand[]; error: string | null } | null>(null);
  const [activeCommand, setActiveCommand] = useState(0);
  const [commandKeyNavNonce, setCommandKeyNavNonce] = useState(0);
  const [commandsDismissed, setCommandsDismissed] = useState(false);

  const inputRef = useRef<NativeTextInput>(null);
  const outerRef = useRef<View>(null);
  const attachRef = useRef<View>(null);
  const mounted = useRef(true);
  const touched = useRef(false);
  const latest = useRef({ text, attachments });
  latest.current = { text, attachments };

  const sendBehavior = useSendBehavior();
  const permissions: Permission[] = agent?.pendingPermissions ?? [];
  const behavior = resolveActiveSendBehavior(sendBehavior, permissions.length > 0);
  const queue = useQueue(draftKey);
  const canQueue = agentId !== null;
  const desktopWeb = layout.platform === "web" && !layout.compact;
  const buttonIconSize = web ? 16 : 20;
  const hasContent = transferTarget ? text.trim().length > 0 : text.trim().length > 0 || attachments.length > 0;
  const loading = processing || transferring || creationPending || attachmentsPending || pending.length > 0;
  const canInterrupt = (running || permissions.length > 0) && agentId !== null && !!host.api;
  const canPressLoading = loading && canInterrupt;
  const sendDisabled = !host.api || (!canPressLoading && loading);
  const primary = resolvePrimaryAction({ hasContent, running, loading });
  const loadingRef = useRef(loading);
  loadingRef.current = loading;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // ------------------------------------------------------------ drafts

  const updateText = (next: string) => {
    touched.current = true;
    latest.current = { ...latest.current, text: next };
    setText(next);
  };
  const updateAttachments = (update: (current: ComposerAttachment[]) => ComposerAttachment[]) => {
    touched.current = true;
    const next = update(latest.current.attachments);
    latest.current = { ...latest.current, attachments: next };
    setAttachments(next);
  };

  // Hydration uses the public device settings API. Edits and clears made while
  // it loads win over persisted drafts, and a slow load never overwrites typing.
  useEffect(() => {
    let alive = true;
    const hydrate = () => {
      if (!alive || touched.current) return;
      const draft = drafts.get(draftKey);
      latest.current = { text: draft?.text ?? "", attachments: draft?.attachments ?? [] };
      setText(latest.current.text);
      setAttachments(latest.current.attachments);
    };
    const remove = drafts.subscribe(hydrate);
    void drafts.load().then(hydrate).catch((error) => { if (alive) toast.error(errorText(error)); });
    return () => {
      alive = false;
      remove();
      if (touched.current) void drafts.flush().catch(() => {});
    };
  }, [drafts, draftKey]);

  useEffect(() => {
    if (touched.current && canWriteDraft()) drafts.set(draftKey, latest.current);
  }, [draftKey, text, attachments]);

  // ------------------------------------------------------------ input

  const minHeight = web ? MIN_INPUT_HEIGHT_WEB : MIN_INPUT_HEIGHT_NATIVE;
  const inputHeight = useInputHeight(inputRef, text, minHeight, resolveMaxInputHeight(windowHeight), content());
  const focusInput = () => {
    if (web) focusWithRetries(() => domNode(inputRef.current));
    else inputRef.current?.focus();
  };

  useEffect(() => listenForDraftMutation(drafts, draftKey, {
    isActive: () => mounted.current && surfaceIsVisible(outerRef.current),
    read: () => latest.current,
    apply: (next, focus) => {
      touched.current = true;
      latest.current = next;
      setText(next.text);
      setAttachments(next.attachments);
      if (focus) focusInput();
    },
  }), [drafts, draftKey]);

  // Desktop web focuses the composer when a chat opens (Paseo's MessageInputAutoFocus).
  useEffect(() => (desktopWeb ? focusWithRetries(() => domNode(inputRef.current)) : undefined), []);

  // ------------------------------------------------------------ attachments

  const addFiles = async (files: FileHandle[], stillCurrent = chatWriteGuard(draftKey)) => {
    const canAttach = () => stillCurrent() && canWriteDraft();
    if (!canAttach()) return;
    if (agentId === null && isDraftCreationPending(drafts, draftKey)) {
      if (files.length) toast.error("Wait for the new chat to open before adding attachments.");
      return;
    }
    const accepted: { file: FileHandle; kind: ComposerAttachment["kind"]; mimeType: string; pendingId: string }[] = [];
    for (const file of files) {
      const mimeType = normalizeMimeType(file.mimeType) || "application/octet-stream";
      // Size limits are checked before any bytes are read.
      const { kind, reason } = preflightFile(file.name, mimeType, file.size, host.isLocal);
      if (reason) {
        toast.error(`${file.name}: ${reason}`);
        continue;
      }
      accepted.push({ file, kind, mimeType, pendingId: newAttachmentId() });
    }
    if (accepted.length === 0) return;
    const release = agentId === null ? beginDraftAttachments(drafts, draftKey) : () => {};
    setPending((current) => [...current, ...accepted.map((entry) => ({ id: entry.pendingId, name: entry.file.name }))]);
    try {
      for (const { file, kind, mimeType, pendingId } of accepted) {
        try {
          const base64 = await file.readBase64();
          if (!canAttach()) return;
          let attachment: ComposerAttachment;
          if (kind === "image") attachment = { kind, id: newAttachmentId(), name: file.name, mimeType, size: file.size, data: base64 };
          else if (kind === "text") attachment = { kind, id: newAttachmentId(), name: file.name, size: file.size, text: decodeUtf8(base64) };
          else {
            if (!canPersistDraft()) return;
            const stored = await upload({ botId: bot.id, fileName: file.name, dataBase64: base64 });
            attachment = { kind, id: newAttachmentId(), name: file.name, mimeType, size: stored.size, path: stored.path };
          }
          if (!canAttach()) return;
          await mutateDraft(drafts, draftKey, (current) => {
            // mutateDraft 可能还需等待存储载入，必须在真正写入前再次裁决，且无活跃观察者时禁止凭旧授权落盘。
            if (!stillCurrent() || !canPersistDraft()) throw new Error(t("chat.deletingBlocked"));
            return { ...current, attachments: [...current.attachments, attachment] };
          });
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "Failed to upload file");
        } finally {
          if (mounted.current) setPending((current) => current.filter((entry) => entry.id !== pendingId));
        }
      }
    } finally {
      release();
      if (mounted.current) setPending((current) => current.filter((entry) => !accepted.some((file) => file.pendingId === entry.id)));
    }
  };

  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;

  const pick = async (accept?: string) => {
    try {
      if (agentId === null && isDraftCreationPending(drafts, draftKey)) return;
      const stillCurrent = draftCreationGuard(drafts, draftKey);
      const canWrite = chatWriteGuard(draftKey);
      const files = await pickFileHandles({ accept });
      if (agentId === null && files.length && !stillCurrent()) {
        toast.error("The chat changed while choosing files. Add the attachment to the open thread.");
        return;
      }
      await addFiles(files, canWrite);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : bi("Failed to upload file", "上传文件失败"));
    }
  };

  const openAttachMenu = async () => {
    if (agentId === null && isDraftCreationPending(drafts, draftKey)) return;
    const anchor = await measureAnchor(attachRef);
    if (!anchor || (agentId === null && isDraftCreationPending(drafts, draftKey))) return;
    // Paseo's order: Add image, Paste image (phones), issues/PRs, plugin sources, Upload file.
    // Plugins can't read the clipboard or open pickers on phones, so pasting text stands in there.
    const entries: MenuEntry[] = web
      ? [
          { label: bi("Add image", "添加图片"), icon: "Image", onSelect: () => void pick("image/*") },
          { label: bi("Upload file", "上传文件"), icon: "Paperclip", onSelect: () => void pick() },
        ]
      : [{ label: bi("Paste text", "粘贴文本"), icon: "ClipboardPaste", onSelect: () => {
          if (agentId === null && isDraftCreationPending(drafts, draftKey)) return;
          pasteGuard.current = draftCreationGuard(drafts, draftKey);
          setPasting(true);
        } }];
    menu.open({ anchor, align: "start", width: 220, title: bi("Add attachment", "添加附件"), entries });
  };

  // Web: pasting images into the input attaches them.
  useEffect(() => listenForImagePaste(domNode(inputRef.current), (files) => void addFilesRef.current(files)), []);

  // Web: dropping files anywhere on the chat pane attaches them (Paseo's FileDropZone).
  useEffect(() => {
    const own = domNode(outerRef.current);
    return listenForFileDrop(own?.parentElement ?? own, {
      label: bi("Drop files here", "拖拽文件到此处上传"),
      background: colors.surface0,
      foreground: colors.foreground,
      isEnabled: () => !loadingRef.current && !!host.api && (agentId !== null || !isDraftCreationPending(drafts, draftKey)),
      onFiles: (files) => void addFilesRef.current(files),
    });
  }, [colors.surface0, colors.foreground, host.api]);

  // ------------------------------------------------------------ sending

  const deliver = async (message: { text: string; attachments: ComposerAttachment[] }, deliverOptions?: { userInitiated?: boolean }) => runChatSend(draftKey, async () => {
    const typed = message.text.trim();
    // /learn only works where the plugin's tools are mounted (bots on this host).
    let context = getConversationContext(drafts, draftKey);
    if (context?.status === "loading") context = await waitForContextReady(drafts, draftKey);
    // 降级发送前先作废请求，迟到摘要不能污染后续空草稿。
    if (context && context.status !== "ready") invalidateContextRequests(drafts, draftKey, context);
    const outgoing = attachConversationContext((agentId && host.isLocal ? expandLearn(typed) : null) ?? (typed || "See the attached files."), context);
    const messageId = newMessageId();
    const wire = toWire(message.attachments);
    const optKey = optimisticChatKey(host.key, bot.id, agentId, draftId);
    const createdAt = Date.now();
    const watermark = { epoch: agentId ? chatEpoch : null, baseMaxSeq: agentId ? baseMaxSeq : 0, createdAt };
    rememberSent(messageId, outgoing, message.attachments, optKey, watermark);
    // 清空输入框的同一帧同步注入乐观消息，避免等待 RPC 落盘与防抖造成发送延迟感。
    enqueueOptimistic(optKey, {
      messageId,
      text: outgoing,
      attachments: message.attachments,
      createdAt,
      status: agentId ? "sending" : "starting",
      baseMaxSeq: watermark.baseMaxSeq,
      baseEpoch: watermark.epoch,
    });
    if (deliverOptions?.userInitiated !== false) onLocalSubmit?.();
    try {
      if (agentId && host.api) {
        // `activeTurnBehavior` is forwarded to the daemon as-is (send_agent_message_request).
        const options = {
          messageId,
          activeTurnBehavior: activeTurnBehaviorFor(sendBehavior),
          ...(wire.images.length ? { images: wire.images } : {}),
          ...(wire.attachments.length ? { attachments: wire.attachments } : {}),
        } as PaseoAgentSendOptions;
        await host.api.agents.ref(agentId).send(outgoing, options);
        onSyncNow?.();
      } else {
        await onStart({
          text: outgoing,
          messageId,
          ...wire,
          ...(modelOverride ? { modelOverride } : {}),
        });
      }
      if (context?.status === "ready") consumeConversationContext(drafts, draftKey, context);
    } catch (error) {
      removeOptimistic(optKey, messageId);
      forgetSent(messageId);
      throw error;
    }
  }, t("chat.deletingBlocked"));

  const errorMessage = (error: unknown) => (error instanceof Error && error.message ? error.message : FAILED_TO_SEND);

  // composer/submit.ts: clear at once so typing can continue, put everything back on failure.
  const send = async () => {
    if (agentId === null && (isDraftCreationPending(drafts, draftKey) || isDraftAttachmentPending(drafts, draftKey))) return;
    const message = { text: text.trim(), attachments };
    if ((!message.text && message.attachments.length === 0) || !host.api) return;
    updateText("");
    updateAttachments(() => []);
    setSendError(null);
    setProcessing(true);
    setQueuePaused(draftKey, false);
    if (drain === "paused" || drain === "stopped") setDrain("idle");
    try {
      await deliver(message);
      // Give the agent a moment to report the new turn before any queued message drains.
      if (agentId && mounted.current) setDrain((current) => (current === "idle" ? "awaiting" : current));
    } catch (error) {
      try { await mutateDraft(drafts, draftKey, (current) => restoreFailedSend(message, current)); }
      catch (recoveryError) { toast.error(errorText(recoveryError)); }
      if (mounted.current && surfaceIsVisible(outerRef.current)) setSendError(errorMessage(error));
      else toast.error(errorMessage(error));
    } finally {
      if (mounted.current) setProcessing(false);
    }
  };

  const enqueue = () => {
    const message = { text: text.trim(), attachments };
    if (!message.text && message.attachments.length === 0) return;
    queueMessage(draftKey, { id: newMessageId(), ...message });
    updateText("");
    updateAttachments(() => []);
  };

  // 转交成功提示条自动在 7 秒后消失
  useEffect(() => {
    if (!transferBanner) return;
    const timer = setTimeout(() => setTransferBanner(null), 7000);
    return () => clearTimeout(timer);
  }, [transferBanner]);

  // 选中转交目标时按需读取该目标 Bot 的活跃一级会话
  const targetChatsQuery = useQuery({
    queryKey: ["paseo-bots", "chats", host.key, transferTarget?.bot.id ?? ""],
    enabled: Boolean(transferTarget && host.api),
    staleTime: 10_000,
    queryFn: ({ signal }): Promise<BotChat[]> => listBotChats(host.api!, transferTarget!.bot.id, signal, host.key, deletedKeys),
  });
  const eligibleTargetChats = useMemo(
    () => filterTransferTargetChats(targetChatsQuery.data ?? []).filter((chat) => !isChatDeleted(deletedKeys(), host.key, chat.id)),
    [targetChatsQuery.data, deletedKeys, host.key],
  );

  const openTargetChatMenu = async () => {
    if (!transferTarget) return;
    const anchor = await measureAnchor(targetChatButtonRef);
    if (!anchor) return;
    const entries: MenuEntry[] = [
      {
        label: t("transfer.newChat"),
        icon: "MessageSquarePlus",
        trailing: transferTarget.targetAgentId === null ? "✓" : undefined,
        onSelect: () => setTransferTarget((current) => (current ? { ...current, targetAgentId: null, targetChatTitle: null } : null)),
      },
      ...eligibleTargetChats.slice(0, 12).map((entry) => {
        const chatTitles = settings.status === "ready" ? settings.values.ui?.chatTitles : undefined;
        const chatTitle = resolveChatTitle({ hostKey: host.key, chatId: entry.id, nativeTitle: entry.title, chatTitles, fallback: t("chat.newChat") });
        return {
          label: chatTitle,
          icon: "MessageSquare",
          trailing: transferTarget.targetAgentId === entry.id ? "✓" : undefined,
          onSelect: () => setTransferTarget((current) => (current ? { ...current, targetAgentId: entry.id, targetChatTitle: chatTitle } : null)),
        };
      }),
    ];
    menu.open({ anchor, align: "start", width: 260, title: t("transfer.selectTargetChat"), entries });
  };

  const sendTransfer = async () => {
    if (!transferTarget || !host.api) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    const target = transferTarget;
    updateText("");
    setSendError(null);
    setTransferring(true);
    try {
      if (agentId) assertChatNotDeleted(host.key, agentId, deletedKeys);
      if (target.targetAgentId) assertChatNotDeleted(host.key, target.targetAgentId, deletedKeys);
      const transferKeys = target.targetAgentId
        ? [draftKey, composerDraftKey(host.key, target.bot.id, target.targetAgentId)]
        : [draftKey];
      const result = await runChatSendAcross(transferKeys, () => chatTransfer({
        sourceBotId: bot.id,
        sourceAgentId: agentId,
        targetBotId: target.bot.id,
        targetAgentId: target.targetAgentId,
        message: trimmed,
        includeContext: agentId !== null ? target.includeContext : false,
      }), "该会话已删除，无法继续发送。");
      if (mounted.current) {
        setTransferTarget(null);
        setTransferBanner({ targetBotId: result.targetBotId, targetName: target.bot.name, agentId: result.agentId });
      }
      void queryClient.invalidateQueries({ queryKey: ["paseo-bots", "chats", host.key, result.targetBotId] });
      onSyncNow?.();
      if (!onOpenBotChat) toast.show(t("transfer.sentToast", { name: target.bot.name }), { variant: "success" });
    } catch (error) {
      try { await mutateDraft(drafts, draftKey, (current) => restoreFailedSend({ text: trimmed, attachments: [] }, current)); }
      catch (recoveryError) { toast.error(errorText(recoveryError)); }
      if (mounted.current && surfaceIsVisible(outerRef.current)) setSendError(errorMessage(error));
      else toast.error(errorMessage(error));
    } finally {
      if (mounted.current) setTransferring(false);
    }
  };

  const run = (action: SendAction) => {
    if (transferTarget) {
      void sendTransfer();
      return;
    }
    if (action === "queue") enqueue();
    else if (action === "send") void send();
  };
  const defaultAction = () => run(resolveDefaultAction({ behavior, running, canQueue }));
  const alternateAction = () => run(resolveAlternateAction({ behavior, running, canQueue }));

  // Queued messages go out one at a time whenever the agent is idle (Paseo drains on "stopped running").
  useEffect(() => {
    setDrain((current) => queuePaused ? "stopped" : current === "stopped" ? "idle" : current);
  }, [queuePaused]);
  useEffect(() => {
    setDrain((current) => queueDrainAfterRunning(current, running));
  }, [running, drain]);
  useEffect(() => {
    if (drain !== "awaiting") return;
    const timer = setTimeout(() => setDrain((current) => (current === "awaiting" ? "idle" : current)), 4000);
    return () => clearTimeout(timer);
  }, [drain]);
  const draining = useRef(false);
  useEffect(() => {
    const inFlight = draining.current || drain !== "idle" || processing || queuePaused;
    if (!shouldDrainQueue({ running, queued: queue.length, inFlight, hasAgent: agentId !== null && !!host.api })) return;
    const next = takeQueuedMessage(draftKey, queue[0]!.id);
    if (!next) return;
    draining.current = true;
    setDrain("sending");
    deliver(next, { userInitiated: false })
      .then(() => mounted.current && setDrain((current) => current === "stopped" ? current : "awaiting"))
      .catch((error: unknown) => {
        requeueFront(draftKey, next);
        if (!mounted.current) return;
        setSendError(errorMessage(error));
        setDrain((current) => current === "stopped" ? current : "paused");
      })
      .finally(() => {
        draining.current = false;
      });
  }, [running, queue, drain, processing, agentId, host.api, queuePaused]);

  const sendQueuedNow = async (item: QueuedMessage) => {
    if (!host.api || !takeQueuedMessage(draftKey, item.id)) return;
    setSendError(null);
    setQueuePaused(draftKey, false);
    setDrain("sending");
    try {
      await deliver(item);
      if (mounted.current) setDrain((current) => current === "stopped" ? current : "awaiting");
    } catch (error) {
      requeueFront(draftKey, item);
      if (mounted.current) { setSendError(errorMessage(error)); setDrain((current) => current === "stopped" ? current : "paused"); }
    }
  };

  const editQueued = (item: QueuedMessage) => {
    if (!takeQueuedMessage(draftKey, item.id)) return;
    updateText(item.text);
    updateAttachments(() => item.attachments);
    focusInput();
  };

  // ------------------------------------------------------------ stop

  // The public reload API interrupts active work while preserving this chat's history.
  const stop = async () => {
    if (!canInterrupt || !agentId || !host.api || stopLock.current) return;
    stopLock.current = true;
    setStopping(true);
    setQueuePaused(draftKey, true);
    setDrain("stopped");
    try {
      await stopAgent(host.api, agentId);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      stopLock.current = false;
      if (mounted.current) setStopping(false);
    }
    focusInput();
  };

  // ------------------------------------------------------------ /commands

  const query = agentId ? commandQuery(text) : null;
  const commandsVisible = query !== null && !commandsDismissed;
  useEffect(() => {
    if (query === null) setCommandsDismissed(false);
    setActiveCommand(0);
  }, [query]);
  useEffect(() => {
    if (!commandsVisible || !agentId || !host.api || commandState?.agentId === agentId) return;
    const api = host.api;
    let promise = commandCache.get(agentId);
    if (!promise) {
      promise = api.agents
        .ref(agentId)
        .commands()
        .then((result) => ({ commands: result.commands as SlashCommand[], error: result.error }))
        .catch((error: unknown) => ({ commands: [], error: errorText(error) }));
      commandCache.set(agentId, promise);
      // Don't cache failures: the next chat visit asks again.
      void promise.then((result) => result.error && commandCache.delete(agentId));
    }
    let alive = true;
    void promise.then((result) => alive && setCommandState({ agentId, ...result }));
    return () => {
      alive = false;
    };
  }, [commandsVisible, agentId, host.api]);
  const providerCommands = commandState?.agentId === agentId ? commandState.commands : [];
  const commandList = commandsVisible ? filterCommands(withPluginCommands(host.isLocal ? PLUGIN_COMMANDS : [], providerCommands), query ?? "") : [];
  const selectCommand = (command: SlashCommand) => {
    updateText(applyCommand(command));
    setCommandsDismissed(true);
    focusInput();
  };

  // ------------------------------------------------------------ @mentions

  const mentionMatch = useMemo(() => {
    if (commandsVisible || transferTarget || !host.isLocal) return null;
    return parseMentionQuery(text);
  }, [commandsVisible, transferTarget, host.isLocal, text]);

  const mentionSections = useMemo(() => {
    if (!mentionMatch || settings.status !== "ready") return [];
    return groupMentionCandidates({
      bots: settings.values.bots,
      groups: settings.values.groups ?? [],
      currentBotId: bot.id,
      localHostId: host.key,
      query: mentionMatch.query,
    });
  }, [mentionMatch, settings, bot.id, host.key]);

  const selectableMentions = useMemo(
    () => mentionSections.flatMap((section) => section.items).filter((item) => !item.isRemote),
    [mentionSections],
  );

  const mentionsVisible = mentionMatch !== null && !mentionDismissed;

  useEffect(() => {
    if (mentionMatch === null) setMentionDismissed(false);
  }, [mentionMatch?.start]);

  useEffect(() => {
    if (!mentionsVisible || selectableMentions.length === 0) {
      setActiveMentionBotId(null);
      return;
    }
    if (!activeMentionBotId || !selectableMentions.some((item) => item.bot.id === activeMentionBotId)) {
      setActiveMentionBotId(selectableMentions[0]!.bot.id);
    }
  }, [mentionsVisible, selectableMentions, activeMentionBotId]);

  const selectMention = (candidate: MentionCandidate) => {
    if (candidate.isRemote || !mentionMatch) return;
    updateText(stripMentionToken(text, mentionMatch));
    setTransferTarget({
      bot: candidate.bot,
      targetAgentId: null,
      targetChatTitle: null,
      includeContext: agentId !== null,
    });
    setMentionDismissed(true);
    focusInput();
  };

  // ------------------------------------------------------------ keys

  const onKeyPress = (event: { nativeEvent: unknown; preventDefault?: () => void }) => {
    if (layout.platform !== "web") return;
    const key = event.nativeEvent as ComposerKeyEvent;
    if (isImeComposing(key)) return;
    const consume = (effect: () => void) => {
      event.preventDefault?.();
      effect();
    };
    const count = commandList.length;
    if (commandsVisible && count > 0) {
      if (key.key === "ArrowDown") {
        return consume(() => {
          setCommandKeyNavNonce((n) => n + 1);
          setActiveCommand((index) => (index + 1) % count);
        });
      }
      if (key.key === "ArrowUp") {
        return consume(() => {
          setCommandKeyNavNonce((n) => n + 1);
          setActiveCommand((index) => (index - 1 + count) % count);
        });
      }
      if ((key.key === "Enter" && !key.shiftKey) || key.key === "Tab") return consume(() => selectCommand(commandList[Math.min(activeCommand, count - 1)]!));
    }
    if (commandsVisible && key.key === "Escape") return consume(() => setCommandsDismissed(true));
    if (mentionsVisible && selectableMentions.length > 0) {
      const currentIdx = Math.max(0, selectableMentions.findIndex((item) => item.bot.id === activeMentionBotId));
      if (key.key === "ArrowDown") {
        return consume(() => {
          setMentionKeyNavNonce((n) => n + 1);
          setActiveMentionBotId(selectableMentions[(currentIdx + 1) % selectableMentions.length]!.bot.id);
        });
      }
      if (key.key === "ArrowUp") {
        return consume(() => {
          setMentionKeyNavNonce((n) => n + 1);
          setActiveMentionBotId(selectableMentions[(currentIdx - 1 + selectableMentions.length) % selectableMentions.length]!.bot.id);
        });
      }
      if ((key.key === "Enter" && !key.shiftKey) || key.key === "Tab") {
        return consume(() => selectMention(selectableMentions[currentIdx]!));
      }
    }
    if (mentionsVisible && key.key === "Escape") return consume(() => setMentionDismissed(true));
    // Paseo's Escape shortcut interrupts the agent.
    if (key.key === "Escape" && canInterrupt) return consume(() => void stop());
    const action = resolveEnterKey(key, { submitOnEnter: desktopWeb, running, canQueue });
    // While a send or upload is in flight Enter falls through to a newline, like Paseo.
    if (!action || sendDisabled || loading) return;
    consume(action === "alternate" ? alternateAction : defaultAction);
  };

  // ------------------------------------------------------------ render

  const bottomInset = keyboardOpen ? 0 : homeIndicatorInset();
  const usage = contextUsage(agent?.lastUsage);
  const placeholder = agentId
    ? (layout.compact ? t("composer.placeholderCompact") : t("composer.placeholderCommands", { name: bot.name }))
    : t("composer.placeholder", { name: bot.name });
  const webInputStyle = web ? ({ lineHeight: content() * 1.4, outlineStyle: "none", outlineWidth: 0, overflowY: "auto", scrollbarGutter: "stable" } as object) : null;

  return (
    <View ref={outerRef} collapsable={false} style={{ width: "100%", minHeight: 75, alignItems: "center", paddingHorizontal: 16, paddingBottom: 16 + bottomInset, flexShrink: 1 }}>
      <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, gap: 12, flexShrink: 1 }}>
        {queue.length > 0 ? (
          <View style={{ gap: 8 }}>
            {drain === "stopped" ? <Text style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>{t("composer.queuePaused")}</Text> : null}
            {queue.map((item) => (
              <QueuedRow key={item.id} colors={colors} item={item} onEdit={() => editQueued(item)} onSendNow={() => void sendQueuedNow(item)} />
            ))}
          </View>
        ) : null}
        {sendError ? (
          <Text accessibilityRole="alert" style={{ color: RED_500, fontSize: ui(14) }}>
            {sendError}
          </Text>
        ) : null}
        {transferBanner ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: tokens.borderAccent,
              backgroundColor: colors.surface1,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
              <Icon name="CheckCircle2" size={15} color={colors.accent} />
              <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(13), flexShrink: 1 }}>
                {t("transfer.sentToast", { name: transferBanner.targetName })}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {onOpenBotChat ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("transfer.viewNow")}
                  onPress={() => {
                    const current = transferBanner;
                    setTransferBanner(null);
                    onOpenBotChat(current.targetBotId, current.agentId);
                  }}
                  style={({ pressed }) => ({
                    paddingHorizontal: 10,
                    paddingVertical: 4,
                    borderRadius: 8,
                    backgroundColor: colors.accent,
                    opacity: pressed ? 0.85 : 1,
                  })}
                >
                  <Text style={{ color: colors.accentForeground, fontSize: ui(12), fontWeight: "500" }}>
                    {t("transfer.viewNow")}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("common.close")}
                onPress={() => setTransferBanner(null)}
                style={{ padding: 4 }}
              >
                <Icon name="X" size={14} color={colors.foregroundMuted} />
              </Pressable>
            </View>
          </View>
        ) : null}
        <View style={{ position: "relative", width: "100%", flexShrink: 1 }}>
          {commandsVisible ? (
            <CommandMenu
              colors={colors}
              commands={commandList}
              activeIndex={activeCommand}
              keyboardNavNonce={commandKeyNavNonce}
              loading={commandState?.agentId !== agentId}
              error={commandState?.agentId === agentId ? commandState.error : null}
              onHover={setActiveCommand}
              onSelect={selectCommand}
            />
          ) : null}
          {mentionsVisible ? (
            <MentionMenu
              colors={colors}
              sections={mentionSections}
              activeBotId={activeMentionBotId}
              keyboardNavNonce={mentionKeyNavNonce}
              onHover={setActiveMentionBotId}
              onSelect={selectMention}
            />
          ) : null}
          {transferTarget ? (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 8,
                marginBottom: 8,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: tokens.borderAccent,
                backgroundColor: colors.surface1,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>{t("transfer.chipPrefix")}</Text>
                <Avatar avatar={transferTarget.bot.avatar} size={18} dark={tokens.dark} />
                <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(13), fontWeight: "500" }}>
                  {transferTarget.bot.name}
                </Text>
              </View>
              <View ref={targetChatButtonRef} collapsable={false}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("transfer.selectTargetChat")}
                  disabled={transferring}
                  onPress={() => void openTargetChatMenu()}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: pressed ? colors.surface2 : colors.surface0,
                    maxWidth: 200,
                  })}
                >
                  <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(12), flexShrink: 1 }}>
                    {transferTarget.targetChatTitle ?? t("transfer.newChat")}
                  </Text>
                  <Icon name="ChevronDown" size={12} color={colors.foregroundMuted} />
                </Pressable>
              </View>
              {agentId !== null ? (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: transferTarget.includeContext, disabled: transferring }}
                  disabled={transferring}
                  onPress={() =>
                    setTransferTarget((current) =>
                      current ? { ...current, includeContext: !current.includeContext } : null,
                    )
                  }
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: transferTarget.includeContext ? colors.accent : colors.border,
                    backgroundColor: pressed ? colors.surface2 : colors.surface0,
                  })}
                >
                  <Icon
                    name={transferTarget.includeContext ? "Check" : "Square"}
                    size={12}
                    color={transferTarget.includeContext ? colors.accent : colors.foregroundMuted}
                  />
                  <Text style={{ color: colors.foreground, fontSize: ui(12) }}>{t("transfer.includeContext")}</Text>
                </Pressable>
              ) : null}
              <View style={{ flex: 1 }} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("common.cancel")}
                disabled={transferring}
                onPress={() => setTransferTarget(null)}
                style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" }}
              >
                <Icon name="X" size={14} color={colors.foregroundMuted} />
              </Pressable>
            </View>
          ) : null}
          <View
            style={{
              flexShrink: 1,
              gap: 12,
              backgroundColor: colors.surface1,
              borderWidth: 1,
              borderColor: tokens.borderAccent,
              borderRadius: 16,
              paddingVertical: layout.compact ? 8 : 16,
              paddingHorizontal: layout.compact ? 12 : 16,
            }}
          >
            {conversationContext ? <View style={{ marginTop: -(layout.compact ? 8 : 16), marginHorizontal: -(layout.compact ? 12 : 16) }}><ConversationContextBar colors={colors} store={drafts} draftKey={draftKey} /></View> : null}
            {attachments.length > 0 || pending.length > 0 ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {attachments.map((attachment) => (
                  <AttachmentPill
                    key={attachment.id}
                    colors={colors}
                    attachment={attachment}
                    alwaysShowRemove={!web || layout.compact}
                    disabled={processing}
                    onRemove={() => updateAttachments((current) => current.filter((entry) => entry.id !== attachment.id))}
                  />
                ))}
                {pending.map((entry) => (
                  <PendingAttachmentPill key={entry.id} colors={colors} name={entry.name} />
                ))}
              </View>
            ) : null}
            <TextInput
              ref={inputRef}
              accessibilityLabel={`Message ${bot.name}`}
              value={text}
              onChangeText={updateText}
              placeholder={placeholder}
              placeholderTextColor={placeholderColor(colors)}
              multiline
              scrollEnabled={inputHeight.scrollEnabled}
              editable={!!host.api}
              onKeyPress={onKeyPress}
              {...(web ? ({ dataSet: { pbComposerInput: "true" } } as object) : {})}
              style={[
                { flexShrink: 1, width: "100%", color: colors.foreground, fontSize: content(), fontWeight: "normal", padding: 0, textAlignVertical: "top" },
                webInputStyle,
                inputHeight.style,
              ]}
            />
            <View style={{ flexShrink: 0, flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", marginHorizontal: -6 }}>
              <View style={{ minWidth: 0, flexShrink: 1, flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
                <AttachButton colors={colors} anchorRef={attachRef} iconSize={buttonIconSize} disabled={!host.api || creationPending} onPress={() => void openAttachMenu()} />
                <ModelPicker
                  colors={colors}
                  bot={bot}
                  host={host}
                  chatId={agentId}
                  agent={agent}
                  compact={layout.compact}
                  disabled={creationPending}
                  modelOverride={modelOverride}
                  onModelOverrideChange={onModelOverrideChange}
                  onRefreshAgent={onRefreshAgent}
                  onOpenChatInBots={onOpenChatInBots}
                  onForkedChat={onForkedChat}
                />
              </View>
              <View style={{ flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 4 }}>
                {agentId ? (
                  <View style={{ width: 28, height: 28, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
                    <ContextMeter
                      colors={colors}
                      usage={usage}
                      pending={agent?.status === "initializing" || running}
                      glyphSize={layout.compact ? 16 : buttonIconSize}
                    />
                  </View>
                ) : null}
                {primary === "send" ? (
                  <RoundButton
                    label={submitAccessibilityLabel({ canPressLoading, behavior, running })}
                    background={colors.accent}
                    disabled={sendDisabled}
                    onPress={canPressLoading ? () => void stop() : defaultAction}
                  >
                    {loading ? <ActivityIndicator size="small" color={colors.accentForeground} /> : <Icon name="ArrowUp" size={buttonIconSize} color={colors.accentForeground} />}
                  </RoundButton>
                ) : primary === "active" && canInterrupt ? (
                  <RoundButton label={stopping ? bi("Canceling agent", "正在停止") : bi("Stop agent", "停止运行")} background={RED_600} disabled={stopping} onPress={() => void stop()}>
                    {stopping ? <ActivityIndicator size="small" color="#ffffff" /> : <FilledSquare size={buttonIconSize} />}
                  </RoundButton>
                ) : null}
              </View>
            </View>
          </View>
        </View>
      </View>
      {pasting ? (
        <PasteTextSheet
          colors={colors}
          onClose={() => setPasting(false)}
          onAttach={(pasted, title) => {
            if (agentId === null && (!pasteGuard.current?.() || isDraftCreationPending(drafts, draftKey))) {
              toast.error(bi("The chat changed while adding text. Add the attachment to the open thread.", "添加文本期间会话已切换，请在当前会话重新附加。"));
              return;
            }
            updateAttachments((current) => [...current, { kind: "text", id: newAttachmentId(), name: title, size: pasted.length, text: pasted }]);
            setPasting(false);
          }}
        />
      ) : null}
    </View>
  );
}

/** Paseo's "Add attachment" trigger: 28 round, Plus muted, foreground and surface2 on hover. */
function AttachButton({ colors, anchorRef, iconSize, disabled, onPress }: { colors: Colors; anchorRef: RefObject<View | null>; iconSize: number; disabled: boolean; onPress(): void }) {
  const { bi } = useI18n();
  const { hovered, hoverProps } = useHover();
  const label = bi("Add attachment", "添加附件");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...tooltip(label)}
      disabled={disabled}
      onPress={onPress}
      {...hoverProps}
      style={{ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: hovered ? colors.surface2 : "transparent", opacity: disabled ? 0.5 : 1 }}
    >
      <View ref={anchorRef} collapsable={false} style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
        <Icon name="Plus" size={iconSize} color={hovered ? colors.foreground : colors.foregroundMuted} />
      </View>
    </Pressable>
  );
}

/** Paseo's 28pt round send / stop button. */
function RoundButton({ label, background, disabled, onPress, children }: { label: string; background: string; disabled: boolean; onPress(): void; children: ReactNode }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...tooltip(label)}
      disabled={disabled}
      onPress={onPress}
      style={{ width: 28, height: 28, borderRadius: 14, marginLeft: 4, alignItems: "center", justifyContent: "center", backgroundColor: background, opacity: disabled ? 0.5 : 1 }}
    >
      {children}
    </Pressable>
  );
}

/** Lucide's Square filled white (the plugin Icon has no fill): an 18/24 box with a 2/24 radius. */
function FilledSquare({ size }: { size: number }) {
  const side = Math.round((size * 18) / 24);
  return <View style={{ width: side, height: side, borderRadius: (size * 2) / 24, backgroundColor: "#ffffff" }} />;
}

/** Paseo's queued message row: text over two lines, a pencil to edit and an accent arrow to send now. */
function QueuedRow({ colors, item, onEdit, onSendNow }: { colors: Colors; item: QueuedMessage; onEdit(): void; onSendNow(): void }) {
  const { t, bi } = useI18n();
  const label = item.text || item.attachments.map((attachment) => attachment.name).join(", ");
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        backgroundColor: colors.surface1,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
      }}
    >
      <Text numberOfLines={2} ellipsizeMode="tail" style={{ flex: 1, color: colors.foreground, fontSize: ui(14) }}>
        {label}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={bi("Edit queued message", "编辑队列消息")}
          {...tooltip(t("common.edit"))}
          onPress={onEdit}
          style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface2 }}
        >
          <Icon name="Pencil" size={14} color={colors.foreground} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={bi("Send queued message now", "立即发送队列消息")}
          {...tooltip(t("composer.sendNow"))}
          onPress={onSendNow}
          style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: colors.accent }}
        >
          <Icon name="ArrowUp" size={14} color={colors.accentForeground} />
        </Pressable>
      </View>
    </View>
  );
}

/** Phones have no file picker or clipboard access for plugins, so "Paste text" attaches pasted text there. */
function PasteTextSheet({ colors, onClose, onAttach }: { colors: Colors; onClose(): void; onAttach(text: string, title: string): void }) {
  const { t, bi } = useI18n();
  const [text, setText] = useState("");
  const tokens = nativeTokens(colors);
  return (
    <Modal title={t("composer.pasteTextTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <SettingsCard>
          <SettingsRow label={t("composer.pasteTextLabel")} hint={t("composer.pasteTextHint")}>
            <TextInput
              accessibilityLabel={t("composer.textToAttach")}
              value={text}
              onChangeText={setText}
              multiline
              placeholder={t("composer.pasteHere")}
              placeholderTextColor={placeholderColor(colors)}
              style={{
                width: "100%",
                minHeight: 140,
                color: colors.foreground,
                backgroundColor: colors.surface1,
                borderColor: tokens.borderAccent,
                borderWidth: 1,
                borderRadius: 8,
                padding: 10,
                fontSize: ui(14),
                textAlignVertical: "top",
              }}
            />
          </SettingsRow>
          <SettingsAction label={bi("Attach it to the message", "附加到当前消息")} actionLabel={t("composer.attachAction")} disabled={!text.trim()} onPress={() => onAttach(text, bi("Pasted text ({words} words)", "粘贴的文本（{words} 词）", { words: text.trim().split(/\s+/).length }))} />
        </SettingsCard>
      </Modal.Content>
    </Modal>
  );
}
