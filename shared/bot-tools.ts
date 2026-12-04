import type { ChatScope } from "./groups";

// The plugin's own tools, served to every local bot chat as the MCP server
// "bots": other bots, past chats, the setup, and proposals (skills, routines,
// setup changes, app connections) the user confirms in the chat.

export const TOOLS_MCP_NAME = "bots";

const BOT_TOOL_NAMES = ["list_bots", "ask_bot", "check_chat", "list_delegations", "propose_transfer", "search_chats", "get_setup", "propose_skill", "propose_routine", "propose_changes", "connect_app", "show_card", "list_routines", "run_routine", "cancel_routine_run"] as const;
export type BotToolName = (typeof BOT_TOOL_NAMES)[number];

/**
 * Tools that only read or only propose something the user confirms, so they
 * run without a permission prompt. Asking another bot is left to the bot's
 * "Contact other bots" setting.
 */
export const QUIET_TOOLS: readonly BotToolName[] = ["list_bots", "check_chat", "list_delegations", "propose_transfer", "search_chats", "get_setup", "propose_skill", "propose_routine", "propose_changes", "connect_app", "show_card", "list_routines"];

/**
 * The bot tool a timeline tool call is, whatever the provider calls it:
 * Claude `mcp__bots__ask_bot`, Codex `bots.ask_bot`, others `bots_ask_bot`.
 */
export function botToolName(name: string): BotToolName | null {
  const match = /^(?:mcp__)?bots(?:__|\.|_)([a-z_]+)$/.exec(name.trim());
  const tool = match?.[1];
  return tool && (BOT_TOOL_NAMES as readonly string[]).includes(tool) ? (tool as BotToolName) : null;
}

/** Providers that accept exact MCP tool grants (Paseo refuses the chat for others). */
export function supportsToolGrants(provider: string): boolean {
  return /^(claude|codex|opencode)(\b|$)/.test(provider);
}

/** The prompt section for the plugin's own tools, given to chats that get them (bots on the plugin's host). */
export function botToolsPrompt(canAsk: boolean, scope: ChatScope = "direct"): string {
  const others = scope === "group_thread" ? "list_bots to see the other bots" : canAsk ? `list_bots to see the other bots, ask_bot to ask ${scope === "group_main" ? "a bot outside this group room" : "one"} for help (pass chat_id only to continue a delegation from this same conversation), and check_chat to read its progress and parent_chat_id. Before continuing or checking delegated tasks, use list_delegations to find this conversation's accurate chat_id; do not guess from memory or another project. Omit chat_id for a new task` : "list_bots to see the other bots and list_delegations to find tasks delegated from this conversation";
  const transfer = scope === "group_thread" ? "" : scope === "group_main" ? " Use propose_transfer only for a bot or team lead outside this group room, to offer a one-click handoff card as a normal top-level chat (the user confirms before anything is created); never for members of this room." : " Use propose_transfer to offer a one-click handoff card when work should move to another bot or team lead as a normal top-level chat (the user confirms before anything is created).";
  const boundary = scope === "group_thread" ? " In this group work thread, hand work to members of this group room only with group_delegate, or report your result back to the requester." : scope === "group_main" ? " Inside this group room, hand work to room members with group_delegate." : "";
  return `Your own tools come from the MCP server "bots". Use propose_routine for your own recurring or webhook-started work (rather than Paseo schedules) and propose_skill to keep a way of working for next time. Use list_routines for your schedules and run history; run_routine starts an existing routine and cancel_routine_run stops its active run when the user asks. Keep the same run request key when retrying. When the user asks you to set up or change bots, teams, skills, MCP servers or defaults, read get_setup and put all the changes in one propose_changes call. The user confirms proposals on a card in the chat. Use show_card to present an editable draft, an action to confirm, choices, or a short form. Finish your turn after showing a card; the user's answer arrives in this chat. Cards must not request passwords or secrets.${transfer} Use search_chats to look through your past chats and daily log, and ${others}.${boundary}`;
}
