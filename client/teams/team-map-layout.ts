import type { Bot, BotGroup } from "../../shared/bot";
import { groupBots } from "../../shared/groups";
import type { ChatBucket } from "../../shared/sidebar";

/** 团队视图的排版常量（与小样 option-a 的 .members / .tree 对齐）。 */
export const CARD_GAP = 16;
/** 负责人卡片底到第一排成员顶之间的连线区高度。 */
export const LEAD_LINK = 40;
/** 成员换行时两排之间的连线区高度。 */
export const ROW_LINK = 32;
export const LINK_WIDTH = 1.5;

/**
 * 实际绘制的线宽：浏览器把边框宽度向下取整到整数物理像素（1 倍屏上 1.5 画成 1），
 * 偏移量必须按同一个宽度算，否则折线接头会错开 1px。
 */
export function linkWidth(pixelRatio: number): number {
  const ratio = pixelRatio > 0 ? pixelRatio : 1;
  return Math.max(1, Math.floor(LINK_WIDTH * ratio)) / ratio;
}
export const LINK_RADIUS = 10;
/** 手机纵向树：成员相对负责人卡片左缘的缩进，以及竖线的 x（负责人头像中心）。 */
export const TREE_INDENT = 48;
export const TREE_TRUNK_X = 32;

export interface TeamEntry {
  group: BotGroup;
  lead: Bot | null;
  members: Bot[];
}

/** 按团队分组；不在任何团队（含负责人）的未归档 Bot 归入「未加入团队」。 */
export function partitionTeams(groups: readonly BotGroup[], bots: readonly Bot[]): { teams: TeamEntry[]; loose: Bot[] } {
  const live = bots.filter((bot) => !bot.archived);
  const teamed = new Set(groups.flatMap((group) => [...group.memberIds, ...(group.leadId ? [group.leadId] : [])]));
  return {
    teams: groups.map((group) => ({ group, ...groupBots(group, live) })),
    loose: live.filter((bot) => !teamed.has(bot.id)),
  };
}

/** 卡片状态：工作中 / 等你回复 / 失败 / 空闲。 */
export type CardStatus = "running" | "needs_input" | "failed" | "idle";

/** 聊天聚合状态 → 卡片状态；「待查看」与「已完成」都算空闲。 */
export function cardStatus(bucket: ChatBucket): CardStatus {
  return bucket === "running" || bucket === "needs_input" || bucket === "failed" ? bucket : "idle";
}

/** 成员每排张数：宽屏 3 张，较窄的非手机宽度退成 2 张。 */
export function memberColumns(width: number): number {
  return width > 0 && width < 560 ? 2 : 3;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += size) rows.push(items.slice(index, index + size));
  return rows;
}

export function cardWidth(width: number, cols: number): number {
  return Math.max(0, (width - CARD_GAP * (cols - 1)) / cols);
}

type Side = "top" | "bottom" | "left" | "right";
type Corner = "TopLeft" | "TopRight" | "BottomLeft" | "BottomRight";

/** 连线的一段：一个只描部分边框的矩形。origin 是伸展动画的起点，[from, to] 是它在整条连线动画中所占的进度区间。 */
export interface LinkSegment {
  left: number;
  top: number;
  width: number;
  height: number;
  sides: Side[];
  corner?: Corner;
  radius: number;
  axis: "x" | "y";
  origin: "top" | "left" | "right";
  from: number;
  to: number;
}

export interface Link {
  to: string;
  segments: LinkSegment[];
}

/** (xs, ys) 竖直向下到 ym，圆角转水平到 xe，再圆角向下到 ye。line 为实际线宽（见 linkWidth）。 */
export function elbow(xs: number, ys: number, ym: number, xe: number, ye: number, line = LINK_WIDTH): LinkSegment[] {
  const half = line / 2;
  const dx = xe - xs;
  if (Math.abs(dx) < 1) {
    return [{ left: xs - half, top: ys, width: line, height: Math.max(0, ye - ys), sides: ["left"], radius: 0, axis: "y", origin: "top", from: 0, to: 1 }];
  }
  const span = Math.abs(dx) / 2;
  const radius = Math.max(0, Math.min(LINK_RADIUS, span, ym - ys, ye - ym));
  const right = dx > 0;
  const upper: LinkSegment = {
    left: right ? xs - half : xs - span,
    top: ys,
    width: span + half,
    height: Math.max(0, ym - ys) + half,
    sides: [right ? "left" : "right", "bottom"],
    corner: right ? "BottomLeft" : "BottomRight",
    radius,
    axis: "y",
    origin: "top",
    from: 0,
    to: 0.5,
  };
  const lower: LinkSegment = {
    left: right ? xs + span : xe - half,
    top: ym - half,
    width: span + half,
    height: Math.max(0, ye - ym) + half,
    sides: ["top", right ? "right" : "left"],
    corner: right ? "TopRight" : "TopLeft",
    radius,
    axis: "x",
    origin: right ? "left" : "right",
    from: 0.5,
    to: 1,
  };
  return [upper, lower];
}

/**
 * 宽屏组织结构图的连线（坐标相对成员区，成员区顶部即负责人卡片底部）。
 * 第一排从负责人中心向下分叉；之后每排从上一排第一个卡片间隙穿下来再分叉，不压住卡片。
 */
export function wideLinks(width: number, cols: number, rows: readonly { ids: readonly string[]; top: number }[], line = LINK_WIDTH): Link[] {
  if (width <= 0) return [];
  const cw = cardWidth(width, cols);
  const gapX = cw + CARD_GAP / 2;
  const links: Link[] = [];
  let busY = 0;
  rows.forEach((row, index) => {
    const n = row.ids.length;
    const start = (width - (n * cw + (n - 1) * CARD_GAP)) / 2;
    const xs = index === 0 ? width / 2 : gapX;
    const ys = index === 0 ? 0 : busY;
    const ym = index === 0 ? Math.min(LEAD_LINK / 2, row.top / 2) : row.top - ROW_LINK / 2;
    row.ids.forEach((id, column) => {
      const xe = start + column * (cw + CARD_GAP) + cw / 2;
      links.push({ to: id, segments: elbow(xs, ys, ym, xe, row.top, line) });
    });
    busY = ym;
  });
  return links;
}

/** 手机纵向树：左侧竖线从负责人头像下方一路向下，在每个成员中线处圆角拐进卡片左缘。 */
export function treeLinks(members: readonly { id: string; y: number; height: number }[], line = LINK_WIDTH): Link[] {
  const half = line / 2;
  return members.map(({ id, y, height }) => {
    const cy = y + height / 2;
    return {
      to: id,
      segments: [{ left: TREE_TRUNK_X - half, top: 0, width: TREE_INDENT - TREE_TRUNK_X + half, height: cy + half, sides: ["left", "bottom"], corner: "BottomLeft", radius: LINK_RADIUS, axis: "y", origin: "top", from: 0, to: 1 }],
    };
  });
}

/** 入场节奏（毫秒）：团队 → 负责人 → 连线 → 成员；未加入区排在所有团队之后。 */
export const ENTER = { team: 160, lead: 60, link: 140, linkStep: 40, member: 220, memberStep: 50, rise: 420, draw: 480, looseGap: 120 } as const;

export function entranceTotal(teamCount: number, maxMembers: number, looseCount: number): number {
  const teamsEnd = teamCount ? (teamCount - 1) * ENTER.team + Math.max(ENTER.member + Math.max(0, maxMembers - 1) * ENTER.memberStep + ENTER.rise, ENTER.link + Math.max(0, maxMembers - 1) * ENTER.linkStep + ENTER.draw) : 0;
  const looseEnd = looseCount ? teamCount * ENTER.team + ENTER.looseGap + 60 + (looseCount - 1) * ENTER.memberStep + ENTER.rise : 0;
  return Math.max(teamsEnd, looseEnd, ENTER.rise);
}
