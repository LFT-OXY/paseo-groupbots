import type { Bot, BotGroup } from "../../shared/bot";
import { teamOf } from "../../shared/groups";

// 团队弹窗的成员与负责人规则（纯函数，便于测试）。一个 Bot 最多属于一个团队。

export interface TeamMembers {
  memberIds: string[];
  leadId: string | null;
}

/** 勾选 / 取消成员；取消的是负责人时负责人一并清空。 */
export function toggleMember(state: TeamMembers, botId: string, on: boolean): TeamMembers {
  if (on) return { ...state, memberIds: state.memberIds.includes(botId) ? state.memberIds : [...state.memberIds, botId] };
  return { memberIds: state.memberIds.filter((id) => id !== botId), leadId: state.leadId === botId ? null : state.leadId };
}

/** 设为负责人：负责人必须是成员，没勾选的顺带勾上。null 为取消负责人。 */
export function setLead(state: TeamMembers, botId: string | null): TeamMembers {
  if (!botId) return { ...state, leadId: null };
  return { memberIds: state.memberIds.includes(botId) ? state.memberIds : [...state.memberIds, botId], leadId: botId };
}

/** 这个 Bot 目前所在的其他团队（不是正在编辑的这个）。 */
export function otherTeam(botId: string, groups: readonly BotGroup[], currentId: string | null): BotGroup | null {
  const team = teamOf(botId, groups);
  return team && team.id !== currentId ? team : null;
}

/**
 * 列表排序（只在打开时算一次，勾选时不跳行）：负责人、已勾选成员、未加入团队的 Bot、其余。
 * 归档的 Bot 不出现。
 */
export function memberOrder(bots: readonly Bot[], groups: readonly BotGroup[], initial: TeamMembers, currentId: string | null): Bot[] {
  const rank = (bot: Bot) => (initial.leadId === bot.id ? 0 : initial.memberIds.includes(bot.id) ? 1 : otherTeam(bot.id, groups, currentId) ? 3 : 2);
  return bots
    .filter((bot) => !bot.archived)
    .map((bot, index) => ({ bot, index }))
    .sort((a, b) => rank(a.bot) - rank(b.bot) || a.index - b.index)
    .map(({ bot }) => bot);
}

export function matchesMember(bot: Pick<Bot, "name" | "title">, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  return !q || `${bot.name} ${bot.title}`.toLocaleLowerCase().includes(q);
}
