import type { WireAttachment } from "./attachments";
import { applyModelOverride, BOT_LABEL, buildAgentConfig, defaultModelId, extractProviderEntries, type Bot, type ChatModelOverride, type Library, type PluginServers, type ProviderSnapshotLike } from "./bot";

/** Label on chats started by a routine, carrying the routine id. */
export const ROUTINE_LABEL = "paseo-bots.routine";
/** 跨服务商续聊（Fork）时记录来源会话 ID 的标签。 */
export const FORKED_FROM_LABEL = "paseo-bots.forkedFrom";
/** Longest title Paseo accepts (protocol/agent-title-limits.ts). */
export const MAX_TITLE_CHARS = 200;

/** 生成自定义会话标题的跨宿主机唯一键。 */
export function chatTitleKey(hostKey: string, chatId: string): string {
  return `${hostKey}:${chatId}`;
}

/** 生成永久删除私聊墓碑键（与 chatTitleKey 同格式）。 */
export function deletedChatKey(hostKey: string, chatId: string): string {
  return chatTitleKey(hostKey, chatId);
}

/** 判断某私聊是否已被用户永久删除。 */
export function isChatDeleted(deletedChatKeys: readonly string[] | undefined, hostKey: string, chatId: string): boolean {
  if (!deletedChatKeys?.length) return false;
  return deletedChatKeys.includes(deletedChatKey(hostKey, chatId));
}

/** 将私聊加入永久删除墓碑集合（去重）。 */
export function addDeletedChatKey(deletedChatKeys: readonly string[] | undefined, hostKey: string, chatId: string): string[] {
  const key = deletedChatKey(hostKey, chatId);
  const current = deletedChatKeys ?? [];
  return current.includes(key) ? [...current] : [...current, key];
}

/** 规范化用户输入的会话标题（去除首尾空白并按 Paseo 标题上限截断）。 */
export function normalizeChatTitle(title: string | null | undefined): string {
  return (title ?? "").trim().slice(0, MAX_TITLE_CHARS);
}

/** 更新或清除自定义会话标题映射（空值自动删除该键以恢复默认标题）。 */
export function setChatTitleOverride(
  chatTitles: Readonly<Record<string, string>> | undefined,
  hostKey: string,
  chatId: string,
  nextTitle: string | null | undefined,
): Record<string, string> {
  const key = chatTitleKey(hostKey, chatId);
  const normalized = normalizeChatTitle(nextTitle);
  const next: Record<string, string> = { ...(chatTitles ?? {}) };
  if (normalized) next[key] = normalized;
  else delete next[key];
  return next;
}

/** Older chats were titled "[Bot Name] …"; places grouped by bot show them without the prefix. */
export function displayTitle(title: string | null | undefined): string {
  return (title ?? "").replace(/^\[[^\]]*\]\s*/, "") || "New chat";
}

/** 统一解析会话展示标题：自定义名称（trim 非空）> 原生标题（displayTitle）> fallback。 */
export function resolveChatTitle(input: {
  hostKey: string;
  chatId: string | null;
  nativeTitle?: string | null;
  chatTitles?: Readonly<Record<string, string>>;
  fallback: string;
}): string {
  const { hostKey, chatId, nativeTitle, chatTitles, fallback } = input;
  if (chatId) {
    const custom = chatTitles?.[chatTitleKey(hostKey, chatId)]?.trim();
    if (custom) return custom;
  }
  const native = nativeTitle?.trim();
  if (native) return displayTitle(native);
  return fallback;
}

/** Where a bot's chats live. */
export interface BotPlacement {
  /** The bot's own folder: its workspace's working folder. */
  path: string;
  /** Folder of the shared Bots project, or null when the bot has its own working folder. */
  projectRoot: string | null;
}

const normalize = (path: string | null | undefined) => (path ?? "").replace(/\/+$/, "");

// The part of Paseo's API these helpers use. Shared code may only import the plugin SDK's
// root, so the app and the server pass their Paseo API in, and it's checked against this.

interface ChatWorkspace {
  background?: boolean;
  projectId: string;
  projectRootPath: string;
  workspaceDirectory?: string;
  title?: string | null;
}

interface WorkspaceHandle {
  current(): ChatWorkspace | null;
  refresh(): Promise<ChatWorkspace | null>;
  setTitle(title: string): Promise<unknown>;
  archive(): Promise<unknown>;
  readonly agents: {
    create(options: {
      agentId?: string;
      config: ReturnType<typeof buildAgentConfig>;
      labels: Record<string, string>;
      prompt: string;
      title?: string;
      images?: { data: string; mimeType: string }[];
      attachments?: WireAttachment[];
      clientMessageId?: string;
    }): Promise<{ readonly id: string }>;
  };
}

export interface ChatApi {
  readonly projects: { list(): Promise<{ projects: ChatWorkspace[] }> };
  readonly workspaces: {
    list(options?: { filter: { includeBackground: boolean } }): Promise<{ entries: ChatWorkspace[] }>;
    ref(workspace: string | ChatWorkspace): WorkspaceHandle;
    open(path: string): Promise<WorkspaceHandle>;
    create(options: { title: string; background: true; source: { kind: "directory"; path: string; projectId?: string } }): Promise<WorkspaceHandle>;
  };
  readonly providers: { snapshot(): Promise<ProviderSnapshotLike<{ provider: string; defaultModeId?: string | null; models?: { id: string; isDefault?: boolean; isSelectable?: boolean }[] }>> };
}

/**
 * The Bots project: one Paseo project for the plugin, one workspace per bot.
 * Paseo registers a project the first time a folder is opened; that opening
 * also creates a workspace for the project folder itself, which is archived so
 * the project only lists bot workspaces.
 */
async function botsProjectId(api: ChatApi, root: string): Promise<string> {
  const { projects } = await api.projects.list();
  const existing = projects.find((project) => normalize(project.projectRootPath) === normalize(root));
  if (existing) return existing.projectId;
  const rootWorkspace = await api.workspaces.open(root);
  const snapshot = rootWorkspace.current() ?? (await rootWorkspace.refresh());
  if (!snapshot) throw new Error("Paseo didn't register the Bots project.");
  await rootWorkspace.archive().catch(() => undefined);
  return snapshot.projectId;
}

/** Finds the bot's workspace (by its folder) or creates it, and keeps its title in step with the bot's name. */
async function ensureBotWorkspace(api: ChatApi, bot: Bot, placement: BotPlacement) {
  const { entries } = await api.workspaces.list({ filter: { includeBackground: true } });
  const mine = entries.find(
    (workspace) =>
      workspace.background === true &&
      normalize(workspace.workspaceDirectory ?? workspace.projectRootPath) === normalize(placement.path) &&
      // A custom folder can have other workspaces; only the one named after the bot is the bot's.
      (placement.projectRoot !== null || workspace.title === bot.name),
  );
  if (mine) {
    const handle = api.workspaces.ref(mine);
    if (mine.title !== bot.name) await handle.setTitle(bot.name);
    return handle;
  }
  const projectId = placement.projectRoot ? await botsProjectId(api, placement.projectRoot) : undefined;
  return api.workspaces.create({
    title: bot.name,
    background: true,
    source: { kind: "directory", path: placement.path, ...(projectId ? { projectId } : {}) },
  });
}

/** Renames the bot's workspace after the bot is renamed; does nothing if it doesn't exist yet. */
export async function syncBotWorkspaceTitle(api: ChatApi, bot: Bot, placement: BotPlacement): Promise<void> {
  if (placement.projectRoot === null) return;
  const { entries } = await api.workspaces.list({ filter: { includeBackground: true } });
  const mine = entries.find((workspace) => workspace.background === true && normalize(workspace.workspaceDirectory ?? workspace.projectRootPath) === normalize(placement.path));
  if (mine && mine.title !== bot.name) await api.workspaces.ref(mine).setTitle(bot.name);
}

export interface StartChatInput {
  bot: Bot;
  /** Resolves the bot's MCP servers. */
  library: Library;
  /** The chat's agent id, picked in advance so its tools URL can name it. */
  agentId?: string;
  /** The plugin's servers for this chat (tools, connected apps), from the relay on the bot's host. */
  plugin?: PluginServers;
  placement: BotPlacement;
  prompt: string;
  systemPrompt: string;
  /** Defaults to Paseo's own title derived from the prompt. */
  title?: string;
  labels?: Record<string, string>;
  images?: { data: string; mimeType: string }[];
  attachments?: WireAttachment[];
  clientMessageId?: string;
  /** 仅针对本次新会话生效的临时模型/思考强度覆盖，不修改 Bot 持久化配置。 */
  modelOverride?: ChatModelOverride | null;
  /** 内部创建边界校验：所有异步准备完成后、真正创建 Agent 前执行。 */
  beforeCreate?: () => Promise<void>;
}

/**
 * Starts a chat (a thread in the bot's workspace) with the bot's configuration
 * and sends the first message. Used by the app and by the routine scheduler.
 */
export async function startBotChat(api: ChatApi, input: StartChatInput): Promise<string> {
  const { bot } = input;
  const effectiveBot = applyModelOverride(bot, input.modelOverride);
  const model = effectiveBot.model ?? (await resolveDefaultModel(api, effectiveBot.provider));
  const workspace = await ensureBotWorkspace(api, bot, input.placement);
  if (input.beforeCreate) await input.beforeCreate();
  const agent = await workspace.agents.create({
    ...(input.agentId ? { agentId: input.agentId } : {}),
    config: buildAgentConfig(effectiveBot, input.library, model, input.systemPrompt, input.plugin),
    labels: { [BOT_LABEL]: bot.id, ...input.labels },
    prompt: input.prompt,
    ...(input.title ? { title: input.title.slice(0, MAX_TITLE_CHARS) } : {}),
    ...(input.images?.length ? { images: input.images } : {}),
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
  });
  return agent.id;
}

async function resolveDefaultModel(api: ChatApi, provider: string): Promise<string> {
  const snapshot = await api.providers.snapshot();
  const entries = extractProviderEntries(snapshot);
  const entry = entries.find((candidate) => candidate.provider === provider);
  const model = defaultModelId(entry?.models ?? []);
  if (!model) throw new Error(`${provider} has no models available. Pick a model in the bot's settings.`);
  return model;
}
