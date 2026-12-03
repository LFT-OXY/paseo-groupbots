// 输入框 @成员 提及转发的纯逻辑函数（无 React Native 依赖，便于单元测试）。
import type { Bot, BotGroup } from "../../../shared/bot";
import { groupBots, teamOf } from "../../../shared/groups";
import { ASKED_BY_LABEL } from "../../../shared/handoff";

export interface MentionMatch {
  query: string;
  start: number;
  end: number;
}

export interface MentionCandidate {
  bot: Bot;
  teamId: string | null;
  teamName: string | null;
  isLead: boolean;
  /** 跨 Host（bot.hostId 与本机不同）置灰不可选。 */
  isRemote: boolean;
}

export interface MentionSection {
  id: string;
  /** 无团队成员归入 other 分组，UI 用 i18n 文案渲染。 */
  title: string | null;
  isOther: boolean;
  items: MentionCandidate[];
}

/**
 * 解析文本末尾正在输入的 `@query`：
 * 仅在 `@` 位于行首或紧跟空白字符后、且后续不含空白字符时触发。
 */
export function parseMentionQuery(text: string): MentionMatch | null {
  const match = /(^|[\s])@([^\s@]*)$/.exec(text);
  if (!match) return null;
  const prefixLen = match[1]?.length ?? 0;
  const start = match.index + prefixLen;
  return {
    query: match[2] ?? "",
    start,
    end: text.length,
  };
}

/** 选中目标成员后从输入文本中移除 `@query`，避免残留孤立标记。 */
export function stripMentionToken(text: string, match: MentionMatch): string {
  const before = text.slice(0, match.start);
  const after = text.slice(match.end);
  if (!before) return after.replace(/^\s+/, "");
  if (!after) return before.replace(/[ \t]+$/, "");
  return `${before}${after}`;
}

function matchesMentionQuery(bot: Bot, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const fields = [bot.name, bot.title, bot.description, bot.id];
  return fields.some((field) => field.toLowerCase().includes(q));
}

function isRemoteBot(bot: Pick<Bot, "hostId">, localHostId: string): boolean {
  return Boolean(bot.hostId && bot.hostId !== localHostId);
}

/**
 * 构造按团队分组的 `@成员` 候选列表：
 * - 排除已归档与当前 Bot 自身
 * - 本团队在前，其他团队按原顺序展示，无团队归入“其他成员”
 * - 组内组长优先，按关键字实时过滤中英文名称、头衔与简介
 */
export function groupMentionCandidates(input: {
  bots: readonly Bot[];
  groups: readonly BotGroup[];
  currentBotId: string;
  localHostId: string;
  query: string;
}): MentionSection[] {
  const { bots, groups, currentBotId, localHostId, query } = input;
  const activeBots = bots.filter((bot) => !bot.archived && bot.id !== currentBotId);
  const currentTeam = teamOf(currentBotId, groups);
  const orderedGroups = currentTeam
    ? [currentTeam, ...groups.filter((group) => group.id !== currentTeam.id)]
    : [...groups];

  const assignedIds = new Set<string>();
  const sections: MentionSection[] = [];

  for (const group of orderedGroups) {
    const { lead, members } = groupBots(group, activeBots);
    const orderedMembers = [...(lead ? [lead] : []), ...members];
    const items: MentionCandidate[] = [];
    for (const member of orderedMembers) {
      assignedIds.add(member.id);
      if (!matchesMentionQuery(member, query)) continue;
      items.push({
        bot: member,
        teamId: group.id,
        teamName: group.name.trim() || null,
        isLead: lead?.id === member.id,
        isRemote: isRemoteBot(member, localHostId),
      });
    }
    if (items.length > 0) {
      sections.push({
        id: group.id,
        title: group.name.trim() || "Untitled",
        isOther: false,
        items,
      });
    }
  }

  const others: MentionCandidate[] = [];
  for (const bot of activeBots) {
    if (assignedIds.has(bot.id)) continue;
    if (!matchesMentionQuery(bot, query)) continue;
    others.push({
      bot,
      teamId: null,
      teamName: null,
      isLead: false,
      isRemote: isRemoteBot(bot, localHostId),
    });
  }
  if (others.length > 0) {
    sections.push({
      id: "__other__",
      title: null,
      isOther: true,
      items: others,
    });
  }

  return sections;
}

/** 过滤目标 Bot 的可选一级活跃会话：排除已归档与带 ASKED_BY_LABEL 的委派子会话。 */
export function filterTransferTargetChats<T extends { archivedAt?: string | null; labels?: Record<string, string> | null }>(
  chats: readonly T[],
): T[] {
  return chats.filter((chat) => !chat.archivedAt && !chat.labels?.[ASKED_BY_LABEL]);
}

/** 选中群成员后将文本中的 `@query` 替换为 `@名称 `。 */
export function replaceMentionToken(text: string, match: MentionMatch, displayName: string): string {
  const before = text.slice(0, match.start);
  const after = text.slice(match.end);
  const trailing = after.length > 0 && !/^\s/.test(after) ? ` ${after}` : after;
  return `${before}@${displayName} ${trailing}`;
}

/** 按关键字实时筛选协作群成员，并按「主控 → 在席 → 休眠」顺序排列。 */
export function filterGroupMentionMembers<T extends { botId: string; status: string }>(input: {
  members: readonly T[];
  botsById: ReadonlyMap<string, Bot>;
  primaryBotId: string | null;
  query: string;
}): T[] {
  const { members, botsById, primaryBotId, query } = input;
  const q = query.trim().toLowerCase();
  const rank = (member: T) => (member.botId === primaryBotId ? 0 : member.status === "active" ? 1 : 2);
  return [...members]
    .filter((member) => {
      if (!q) return true;
      const bot = botsById.get(member.botId);
      const fields = bot ? [bot.name, bot.title, bot.description, bot.id] : [member.botId];
      return fields.some((field) => field.toLowerCase().includes(q));
    })
    .sort((a, b) => rank(a) - rank(b));
}

export interface PointerHoverGuard {
  /** 键盘上下移动时锁定鼠标 hover，避免静止光标或滚动抢夺高亮。 */
  lockKeyboard(): void;
  /** 鼠标真实位移时解锁 hover；返回 true 表示本次移动应响应 hover。 */
  onPointerMove(x: number, y: number): boolean;
  /** 仅在未处于键盘锁定态时响应 onHoverIn。 */
  canHover(): boolean;
}

/** 创建键盘方向键与鼠标 hover 的互斥守卫，彻底杜绝两者打架。 */
export function createPointerHoverGuard(): PointerHoverGuard {
  let keyboardLocked = false;
  let lastX: number | null = null;
  let lastY: number | null = null;
  return {
    lockKeyboard() {
      keyboardLocked = true;
    },
    onPointerMove(x: number, y: number) {
      const moved = lastX === null || lastY === null || Math.abs(x - lastX) > 0 || Math.abs(y - lastY) > 0;
      lastX = x;
      lastY = y;
      if (!moved) return false;
      keyboardLocked = false;
      return true;
    },
    canHover() {
      return !keyboardLocked;
    },
  };
}
