import type { WireAttachment } from "../shared/attachments";
import { applyModelOverride, type Bot, type ChatModelOverride } from "../shared/bot";
import { startBotChat } from "../shared/chat";
import { ROOM_ROLE_LABEL } from "../shared/group-room";
import { chatScopeOf } from "../shared/groups";
import { newUuid } from "../shared/uuid";
import { ensureBotHome } from "./bot-home";
import type { BotsHost } from "./host";
import { systemPrompt } from "./prompt";
import type { Relay } from "./relay";

/**
 * Starts a chat for a bot on this host, the way the app does: its system
 * prompt, its folder, and the plugin's tools and connected apps. Routines and
 * requests from other bots start chats with it.
 */
export async function startChat(
  host: BotsHost,
  relay: Relay,
  bot: Bot,
  input: {
    prompt: string;
    playbookMessage?: string;
    title: string;
    labels: Record<string, string>;
    agentId?: string;
    images?: { data: string; mimeType: string }[];
    attachments?: WireAttachment[];
    modelOverride?: ChatModelOverride | null;
    groupContext?: string;
    beforeCreate?: () => Promise<void>;
  },
): Promise<string> {
  const paseo = host.requirePaseo();
  if (host.isRemoteHost(bot.hostId)) throw new Error(`${bot.name} runs on another host, so its chats can't be started from here.`);
  const library = await host.library();
  const home = await ensureBotHome({ botId: bot.id });
  const effectiveBot = applyModelOverride(bot, input.modelOverride);
  const { systemPrompt: baseSystem } = await systemPrompt({ bot: effectiveBot, local: true, message: input.playbookMessage ?? input.prompt, chatScope: chatScopeOf(input.labels), includeRecentWork: input.labels[ROOM_ROLE_LABEL] !== "thread" }, library, paseo, await host.values());
  const trimmedGroupContext = input.groupContext?.trim();
  const system = trimmedGroupContext ? `${baseSystem}\n\n${trimmedGroupContext}` : baseSystem;
  const agentId = input.agentId ?? newUuid();
  return startBotChat(paseo, {
    bot,
    library,
    agentId,
    plugin: { tools: await relay.mountTools(bot.id, agentId), apps: bot.apps.length ? await relay.mountApps(bot.id) : null },
    placement: bot.cwd ? { path: bot.cwd, projectRoot: null } : { path: home.path, projectRoot: home.root },
    prompt: input.prompt,
    systemPrompt: system,
    title: input.title,
    labels: input.labels,
    beforeCreate: input.beforeCreate,
    ...(input.images?.length ? { images: input.images } : {}),
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    ...(input.modelOverride !== undefined ? { modelOverride: input.modelOverride } : {}),
  });
}
