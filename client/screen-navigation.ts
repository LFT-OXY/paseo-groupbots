import type { PluginOpenScreenInput, PluginScreenLocation, PluginScreenParams } from "@getpaseo/plugin/client";
import type { LibraryTarget } from "./navigation";
import { newUuid } from "../shared/uuid";
import type { MessageKey } from "../shared/i18n";

export type BotScreen = "bots" | "bot-chat" | "bot-settings" | "bot-section" | "bot-library" | "bot-library-item" | "bot-teams";

// titleKey：宿主标题栏的页面标题走 i18n（手机上宿主直接显示它）；title 保留英文原文作兜底。
export const BOT_SCREENS: { id: BotScreen; title: string; titleKey: MessageKey }[] = [
  { id: "bots", title: "Bots", titleKey: "common.bots" },
  { id: "bot-chat", title: "Chat", titleKey: "screen.chat" },
  { id: "bot-settings", title: "Bot settings", titleKey: "screen.botSettings" },
  { id: "bot-section", title: "Bot settings", titleKey: "screen.botSettings" },
  { id: "bot-library", title: "Skills & Tools", titleKey: "screen.library" },
  { id: "bot-library-item", title: "Skills & Tools", titleKey: "screen.library" },
  { id: "bot-teams", title: "Team map", titleKey: "screen.teamMap" },
];

/** Layout changes rebuild selection objects but must not invalidate the same in-flight draft. */
export function chatSelectionKey(hostId: string, selection: { botId: string; chatId: string | null } | null, draftId?: string): string {
  return JSON.stringify([hostId, selection?.botId ?? null, selection?.chatId ?? null, draftId ?? null]);
}

/** Persist chat selection at every width; a desktop settings panel can travel with it. */
export function chatScreen(
  selection: { botId: string; chatId: string | null; prompt?: string; title?: string },
  title: string,
  panel?: { open: boolean; section: string | null },
  returnToGroup?: { roomId: string; roomName: string } | null,
): PluginOpenScreenInput {
  return {
    screenId: "bot-chat",
    params: {
      botId: selection.botId,
      ...(title ? { title } : {}),
      ...(selection.chatId ? { chatId: selection.chatId } : { draftId: newUuid() }),
      ...(selection.prompt ? { prompt: selection.prompt, chatTitle: selection.title ?? "" } : {}),
      ...(panel?.open ? { panel: "open", ...(panel.section ? { section: panel.section } : {}) } : {}),
      ...(returnToGroup ? { returnGroupId: returnToGroup.roomId, returnGroupName: returnToGroup.roomName } : {}),
    },
  };
}

/** A bot shortcut resumes work; only the explicit New chat action starts over. */
export function pinnedBotScreen(bot: { id: string; name: string }, current: PluginScreenLocation | null, chats: readonly { id: string; updatedAt: string; archivedAt?: string | null }[]): PluginOpenScreenInput | null {
  if (current?.screenId === "bot-chat" && current.params.botId === bot.id) return null;
  const latest = chats.filter((chat) => !chat.archivedAt).reduce<(typeof chats)[number] | null>((latest, chat) => !latest || (Date.parse(chat.updatedAt) || 0) > (Date.parse(latest.updatedAt) || 0) ? chat : latest, null);
  return { screenId: "bot-chat", params: { botId: bot.id, title: bot.name, ...(latest ? { chatId: latest.id } : { draftId: newUuid() }) } };
}

// Team map is a temporary view, not a landing page. A restored route from an
// earlier app/plugin session should open the bot list without needing history.
const navigationSession = newUuid();
export function teamMapScreen(): PluginOpenScreenInput {
  return { screenId: "bot-teams", params: { navigationSession } };
}

export function resolveBotScreen(screen: BotScreen, params: PluginScreenParams): BotScreen {
  return screen === "bot-teams" && params.navigationSession !== navigationSession ? "bots" : screen;
}

// 本次会话中已删除的 Bot：宿主返回栈里残留的旧路由（botId 指向它）标题回退为 Bots，界面落到人才库。
const deletedBotIds = new Set<string>();
export function markBotDeleted(botId: string) {
  deletedBotIds.add(botId);
}
export function isDeletedBotRoute(params: PluginScreenParams): boolean {
  return !!params.botId && deletedBotIds.has(params.botId);
}

/** 删除 Bot 后的落点：新模式回到人才库列表，经典模式回到 Bot 列表。 */
export function talentScreen(streamMode: boolean): PluginOpenScreenInput {
  return streamMode ? { screenId: "bots", params: { view: "talent" } } : { screenId: "bots" };
}

export function parentScreen(screen: BotScreen, params: PluginScreenParams): { label: string; target: PluginOpenScreenInput } | null {
  if (screen === "bots") return null;
  if (screen === "bot-section" && params.botId) {
    // 不带英文 title，标题交给 screenTitle 按当前语言生成。
    return { label: "Bot settings", target: { screenId: "bot-settings", params: { botId: params.botId, ...(params.botName ? { botName: params.botName } : {}) } } };
  }
  if (screen === "bot-library-item") return { label: "Skills & Tools", target: { screenId: "bot-library" } };
  return { label: "Bots", target: { screenId: "bots" } };
}

export function libraryScreen(target: LibraryTarget | null, title?: string): PluginOpenScreenInput {
  if (!target) return { screenId: "bot-library" };
  return {
    screenId: "bot-library-item",
    params: { kind: target.kind, ...("id" in target ? { itemId: target.id } : {}), ...(title || "id" in target ? { title: title || (target as { id: string }).id } : {}) },
  };
}

/**
 * 宿主标题栏的页面标题：路由参数里只放数据（Bot 名称、条目 ID），文案按当前语言生成，
 * 避免参数里写死的英文覆盖 titleKey。
 */
export function screenTitle(screen: BotScreen, params: PluginScreenParams, tr: (key: MessageKey, vars?: Record<string, string | number>) => string): string {
  if (resolveBotScreen(screen, params) === "bots" || isDeletedBotRoute(params)) return tr("common.bots");
  if (screen === "bot-settings" && params.botName) return tr("screen.botSettingsOf", { name: params.botName });
  if (params.title) return params.title;
  if (screen === "bot-library-item" && params.kind === "apps") return tr("library.apps");
  return tr(BOT_SCREENS.find((entry) => entry.id === screen)!.titleKey);
}

export function libraryTarget(params: PluginScreenParams): LibraryTarget | null {
  if (params.kind === "apps") return { kind: "apps" };
  if (["skill", "mcp", "app"].includes(params.kind) && params.itemId) return { kind: params.kind as "skill" | "mcp" | "app", id: params.itemId };
  return null;
}

// A newly composed chat gets its daemon ID after this route was pushed. Keep
// that ID if Paseo remounts the draft route when navigating back from settings.
const startedChats = new Map<string, string>();
// A responsive layout can remount a setup chat before its creation completes.
// The route owns that automatic prompt, not the mounted component instance.
const automaticChats = new Set<string>();
export function claimAutomaticChat(selectionKey: string): boolean {
  if (automaticChats.has(selectionKey)) return false;
  automaticChats.add(selectionKey);
  return true;
}
export function retryAutomaticChat(selectionKey: string): void {
  automaticChats.delete(selectionKey);
}
export function startedChat(hostId: string, draftId: string | undefined): string | null {
  return draftId ? startedChats.get(`${hostId}:${draftId}`) ?? null : null;
}
export function rememberStartedChat(hostId: string, draftId: string | undefined, chatId: string): void {
  if (!draftId) return;
  startedChats.set(`${hostId}:${draftId}`, chatId);
  if (startedChats.size > 100) startedChats.delete(startedChats.keys().next().value!);
}
