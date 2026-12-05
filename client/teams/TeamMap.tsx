import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Pressable, Text, View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import type { Bot, BotGroup } from "../../shared/bot";
import { aggregateBuckets, chatBucket } from "../../shared/sidebar";
import { Avatar, TeamLogo } from "../Avatar";
import { useBotChats, useBotHost, useProviders, type LocalHost } from "../data";
import { modelDisplayName, type ProviderLabelEntry } from "../model-label";
import { MONO_FONT, MONO_PROPS, nativeTokens, withAlpha } from "../native";
import { Button } from "../panel/controls";
import { ui } from "../typography";
import { tooltip } from "../ui/Tooltip";
import { useI18n } from "../i18n";
import {
  CARD_GAP,
  ENTER,
  LEAD_LINK,
  ROW_LINK,
  TREE_INDENT,
  cardStatus,
  cardWidth,
  chunk,
  entranceTotal,
  linkWidth,
  memberColumns,
  partitionTeams,
  treeLinks,
  wideLinks,
  type CardStatus,
  type Link,
  type TeamEntry,
} from "./team-map-layout";
import { useReducedMotion } from "./useReducedMotion";

type Colors = PluginTheme["colors"];
type T = ReturnType<typeof useI18n>["t"];

const MAP_MAX_WIDTH = 1040;
const LEAD_WIDTH = 296;
const LOOSE_MIN = 240;
const LOOSE_GAP = 12;
/** 顶栏宽度低于此值时不显示摘要（标题 + 两个按钮约占 300）。 */
export const SUMMARY_MIN_BAR = 520;

/** 当前屏幕上实际画出来的连线宽度（按像素比取整）。 */
function stroke(): number {
  return linkWidth((globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1);
}
const FOLD_MS = 360;
const HOVER_MS = 180;
const EASE = Easing.bezier(0.22, 1, 0.36, 1);

/** 入场时钟：一条 0→total 的线性时间轴，各元素按自己的延迟截取片段；播完或减少动效时返回 null（直接显示最终状态）。 */
function useEntrance(reduced: boolean, total: number): Animated.Value | null {
  const [clock] = useState(() => new Animated.Value(0));
  const [done, setDone] = useState(reduced);
  const span = useRef(total);
  useEffect(() => {
    if (reduced) return;
    const animation = Animated.timing(clock, { toValue: span.current, duration: span.current, easing: Easing.linear, useNativeDriver: false });
    animation.start(({ finished }) => { if (finished) setDone(true); });
    return () => animation.stop();
    // 只在首次进入时播放一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return done || reduced ? null : clock;
}

function rise(clock: Animated.Value | null, delay: number) {
  if (!clock) return null;
  const inputRange = [delay, delay + ENTER.rise];
  return {
    opacity: clock.interpolate({ inputRange, outputRange: [0, 1], easing: EASE, extrapolate: "clamp" }),
    transform: [{ translateY: clock.interpolate({ inputRange, outputRange: [8, 0], easing: EASE, extrapolate: "clamp" }) }],
  };
}

/**
 * 团队视图（方向 A 云层）：每个团队一块组织结构图，负责人在上、成员在下，
 * 圆角直角折线相连；手机上改成左侧竖线的纵向树。未加入团队的 Bot 排在最后。点卡片打开 Bot。
 */
export function TeamMap({
  colors,
  groups,
  bots,
  localHost,
  compact,
  hostHeader = false,
  bottomInset,
  onBack,
  onNewTeam,
  onTeamFile,
  onEditTeam,
  onOpenBot,
}: {
  colors: Colors;
  groups: readonly BotGroup[];
  bots: readonly Bot[];
  localHost: LocalHost;
  compact: boolean;
  hostHeader?: boolean;
  /** The home indicator on phones. */
  bottomInset: number;
  onBack?: () => void;
  onNewTeam(): void;
  onTeamFile(): void;
  onEditTeam(group: BotGroup): void;
  onOpenBot(bot: Bot): void;
}) {
  const { t, bi } = useI18n();
  const tokens = nativeTokens(colors);
  const reduced = useReducedMotion();
  const { teams, loose } = useMemo(() => partitionTeams(groups, bots), [groups, bots]);
  const clock = useEntrance(reduced, entranceTotal(teams.length, Math.max(0, ...teams.map((team) => team.members.length)), loose.length));
  const [statuses, setStatuses] = useState<Record<string, CardStatus>>({});
  const report = useCallback((id: string, status: CardStatus) => setStatuses((prev) => (prev[id] === status ? prev : { ...prev, [id]: status })), []);
  const [looseWidth, setLooseWidth] = useState(0);
  // 顶栏太窄时（如右侧开着设置面板）隐藏摘要，标题保持单行不被挤压。
  const [barWidth, setBarWidth] = useState(0);
  const looseCols = compact ? 1 : Math.max(1, Math.floor((looseWidth + LOOSE_GAP) / (LOOSE_MIN + LOOSE_GAP)));
  const looseCard = looseWidth ? (looseWidth - LOOSE_GAP * (looseCols - 1)) / looseCols : undefined;
  const looseBase = teams.length * ENTER.team + ENTER.looseGap;
  const inTeams = teams.reduce((sum, team) => sum + team.members.length + (team.lead ? 1 : 0), 0);
  const cardProps = { colors, localHost, reduced, onOpenBot, report };

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)} style={{ height: compact ? 56 : 36, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 4 : 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        {onBack && !hostHeader ? (
          <Pressable accessibilityRole="button" accessibilityLabel={bi("Back to bots", "返回 Bots")} {...tooltip(bi("Back to bots", "返回 Bots"), "bottom")} onPress={onBack} style={({ pressed }) => ({ padding: 12, borderRadius: 8, backgroundColor: pressed ? tokens.interactionHighlight : "transparent" })}>
            <Icon name="ArrowLeft" size={20} color={colors.foregroundMuted} />
          </Pressable>
        ) : null}
        {hostHeader ? null : <Text testID="team-map-title" numberOfLines={1} style={{ flexShrink: 0, fontSize: ui(14), fontWeight: "300", color: colors.foreground }}>{bi("Team map", "团队视图")}</Text>}
        {compact || (barWidth > 0 && barWidth < SUMMARY_MIN_BAR) ? null : (
          <Text testID="team-map-summary" numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: ui(12), color: colors.foregroundMuted }}>
            {t("teamMap.summary", { teams: teams.length, inTeams, loose: loose.length })}
          </Text>
        )}
        <View style={{ flex: 1 }} />
        <Button colors={colors} variant="ghost" label={bi("Team file", "团队文件")} icon="ArrowLeftRight" onPress={onTeamFile} />
        <Button colors={colors} variant="ghost" label={bi("New team", "新建团队")} icon="Plus" onPress={onNewTeam} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: compact ? 16 : 24, paddingBottom: (compact ? 16 : 24) + bottomInset, alignItems: "center" }}>
        <View style={{ width: "100%", maxWidth: MAP_MAX_WIDTH, gap: 16 }}>
          {teams.length === 0 ? (
            <View style={{ padding: 24, borderRadius: 12, backgroundColor: colors.surface1, alignItems: "center", gap: 12 }}>
              <Text style={{ fontSize: ui(14), color: colors.foreground }}>{bi("No teams yet", "暂无团队")}</Text>
              <Text style={{ fontSize: ui(14), color: colors.foregroundMuted, textAlign: "center", maxWidth: 420 }}>
                {bi("A team is a few bots with a Chief of Staff, who takes your requests and hands parts to the others.", "团队由多名 Bot 与一位负责人组成，由负责人接收需求并拆解分发给成员协作。")}
              </Text>
              <Button colors={colors} variant="default" label={bi("New team", "新建团队")} icon="Plus" onPress={onNewTeam} />
            </View>
          ) : null}
          {teams.map((team, index) => (
            <TeamBlock key={team.group.id} entry={team} base={index * ENTER.team} clock={clock} compact={compact} statuses={statuses} t={t} untitled={bi("Untitled team", "未命名团队")} onEdit={() => onEditTeam(team.group)} {...cardProps} />
          ))}
          {loose.length > 0 ? (
            <View testID="team-map-loose" style={{ marginTop: teams.length ? 16 : 0, gap: 12 }}>
              <Animated.View style={[{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 8, rowGap: 2 }, rise(clock, looseBase)]}>
                <Text style={{ fontSize: ui(15), fontWeight: "600", color: colors.foreground }}>{t("teamMap.looseTitle")}</Text>
                <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("teamMap.looseHint", { count: loose.length })}</Text>
              </Animated.View>
              <View onLayout={(event: LayoutChangeEvent) => setLooseWidth(event.nativeEvent.layout.width)} style={{ flexDirection: "row", flexWrap: "wrap", gap: LOOSE_GAP }}>
                {loose.map((bot, index) => (
                  <View key={bot.id} style={{ width: compact ? "100%" : looseCard ?? LOOSE_MIN }}>
                    <MapCard {...cardProps} bot={bot} lead={false} clock={clock} delay={looseBase + 60 + index * ENTER.memberStep} t={t} />
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

interface CardShared {
  colors: Colors;
  localHost: LocalHost;
  reduced: boolean;
  onOpenBot(bot: Bot): void;
  report(id: string, status: CardStatus): void;
}

function TeamBlock({
  entry,
  base,
  clock,
  compact,
  statuses,
  t,
  untitled,
  onEdit,
  ...shared
}: CardShared & { entry: TeamEntry; base: number; clock: Animated.Value | null; compact: boolean; statuses: Record<string, CardStatus>; t: T; untitled: string; onEdit(): void }) {
  const { colors, reduced } = shared;
  const { group, lead, members } = entry;
  const tokens = nativeTokens(colors);
  const name = group.name || untitled;
  const count = members.length + (lead ? 1 : 0);
  const running = [lead, ...members].filter((bot) => bot && statuses[bot.id] === "running").length;
  const [expanded, setExpanded] = useState(true);
  const [moving, setMoving] = useState(false);
  const [mainHeight, setMainHeight] = useState(0);
  const [fold] = useState(() => new Animated.Value(1));
  const folding = useRef<Animated.CompositeAnimation | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  useEffect(() => () => folding.current?.stop(), []);

  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    setHot(null);
    folding.current?.stop();
    if (reduced || !mainHeight) {
      fold.setValue(next ? 1 : 0);
      setMoving(false);
      return;
    }
    setMoving(true);
    const animation = Animated.timing(fold, { toValue: next ? 1 : 0, duration: FOLD_MS, easing: EASE, useNativeDriver: false });
    folding.current = animation;
    animation.start(({ finished }) => { if (finished) setMoving(false); });
  };

  const card = (bot: Bot, delay: number, isLead = false) => <MapCard {...shared} key={bot.id} bot={bot} lead={isLead} clock={clock} delay={delay} t={t} onHover={setHot} />;
  const memberDelay = (index: number) => base + ENTER.member + index * ENTER.memberStep;
  const linkProps = { colors, clock, base, hot, leadId: lead?.id ?? null };
  const showMain = expanded || moving;
  const showSum = !expanded || moving;
  const mainStyle: Animated.WithAnimatedObject<ViewStyle> | null = moving ? { height: fold.interpolate({ inputRange: [0, 1], outputRange: [0, mainHeight] }), opacity: fold, overflow: "hidden" } : null;
  const sumStyle: Animated.WithAnimatedObject<ViewStyle> | null = moving ? { maxHeight: fold.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }), opacity: fold.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }), overflow: "hidden" } : null;

  return (
    <Animated.View testID={`team-${group.id}`} style={[{ padding: compact ? 12 : 16, paddingHorizontal: compact ? 12 : 20, paddingBottom: compact ? 8 : 12, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }, rise(clock, base)]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <TeamLogo group={group} size={32} dark={tokens.dark} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ fontSize: ui(15), fontWeight: "600", lineHeight: 22, color: colors.foreground }}>{name}</Text>
          <Text numberOfLines={1} style={{ fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>{t("teamMap.teamMeta", { count, running })}</Text>
        </View>
        <Button colors={colors} variant="outline" label={t("teamMap.edit")} icon="Pencil" onPress={onEdit} />
        <Pressable
          testID="team-toggle"
          accessibilityRole="button"
          accessibilityLabel={t(expanded ? "teamMap.collapse" : "teamMap.expand", { name })}
          accessibilityState={{ expanded }}
          aria-expanded={expanded}
          onPress={toggle}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ width: 32, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: pressed || hovered ? tokens.interactionHighlight : "transparent" })}
        >
          <Animated.View style={{ transform: [{ rotate: fold.interpolate({ inputRange: [0, 1], outputRange: ["-90deg", "0deg"] }) }] }}>
            <Icon name="ChevronDown" size={18} color={colors.foregroundMuted} />
          </Animated.View>
        </Pressable>
      </View>
      <View style={{ paddingTop: 16 }}>
        <View style={{ alignItems: compact ? "stretch" : "center", zIndex: 1 }}>
          <View style={{ width: compact ? "100%" : LEAD_WIDTH, maxWidth: "100%" }}>
            {lead ? card(lead, base + ENTER.lead, true) : <Placeholder colors={colors} text={t("teamMap.noLead")} />}
          </View>
        </View>
        {showMain ? (
          <Animated.View testID="team-main" style={mainStyle}>
            <View onLayout={(event: LayoutChangeEvent) => setMainHeight(event.nativeEvent.layout.height)} style={{ paddingBottom: 12 }}>
              {members.length === 0 ? (
                <View style={{ paddingTop: 12 }}><Placeholder colors={colors} text={t("teamMap.noMembers")} /></View>
              ) : compact ? (
                <TreeMembers members={members} card={card} delay={memberDelay} linkProps={linkProps} />
              ) : (
                <WideMembers members={members} card={card} delay={memberDelay} linkProps={linkProps} />
              )}
            </View>
          </Animated.View>
        ) : null}
        {showSum ? (
          <Animated.View testID="team-summary" accessibilityElementsHidden={expanded} style={sumStyle}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: compact ? "flex-start" : "center", gap: 8, paddingTop: 12, paddingBottom: 12, paddingLeft: compact ? 12 : 0 }}>
              {members.length ? (
                <>
                  <View style={{ flexDirection: "row" }}>
                    {members.map((bot, index) => (
                      <View key={bot.id} style={{ marginLeft: index ? -6 : 0, padding: 2, borderRadius: 14, backgroundColor: colors.surface1 }}>
                        <Avatar avatar={bot.avatar} size={24} dark={tokens.dark} />
                      </View>
                    ))}
                  </View>
                  <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("teamMap.memberCount", { count: members.length })}</Text>
                </>
              ) : (
                <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("teamMap.noMembers")}</Text>
              )}
            </View>
          </Animated.View>
        ) : null}
      </View>
    </Animated.View>
  );
}

type LinkProps = { colors: Colors; clock: Animated.Value | null; base: number; hot: string | null; leadId: string | null };
type CardFn = (bot: Bot, delay: number) => ReactNode;

/** 宽屏：成员按每排 3 张（窄一些 2 张）分排居中，连线画在卡片下层。 */
function WideMembers({ members, card, delay, linkProps }: { members: Bot[]; card: CardFn; delay(index: number): number; linkProps: LinkProps }) {
  const [width, setWidth] = useState(0);
  const [tops, setTops] = useState<number[]>([]);
  const cols = memberColumns(width);
  const rows = chunk(members, cols);
  const cw = cardWidth(width, cols);
  const measured = rows.map((row, index) => ({ ids: row.map((bot) => bot.id), top: tops[index] ?? (index === 0 ? LEAD_LINK : Number.NaN) }));
  const firstMissing = measured.findIndex((row) => Number.isNaN(row.top));
  const links = wideLinks(width, cols, firstMissing === -1 ? measured : measured.slice(0, firstMissing), stroke());
  const setTop = (index: number, top: number) => setTops((prev) => {
    if (prev[index] === top) return prev;
    const next = [...prev];
    next[index] = top;
    return next;
  });
  return (
    <View testID="team-wide" onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)} style={{ paddingTop: LEAD_LINK }}>
      <Links links={links} {...linkProps} />
      {rows.map((row, rowIndex) => (
        <View key={rowIndex} testID="team-row" onLayout={(event: LayoutChangeEvent) => setTop(rowIndex, event.nativeEvent.layout.y)} style={{ flexDirection: "row", justifyContent: "center", gap: CARD_GAP, marginTop: rowIndex ? ROW_LINK : 0 }}>
          {row.map((bot, column) => (
            <View key={bot.id} style={{ width: width ? cw : "30%" }}>{card(bot, delay(rowIndex * cols + column))}</View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** 手机：纵向树，成员缩进排在左侧竖线右边。 */
function TreeMembers({ members, card, delay, linkProps }: { members: Bot[]; card: CardFn; delay(index: number): number; linkProps: LinkProps }) {
  const [boxes, setBoxes] = useState<Record<string, { y: number; height: number }>>({});
  const setBox = (id: string, y: number, height: number) => setBoxes((prev) => (prev[id]?.y === y && prev[id]?.height === height ? prev : { ...prev, [id]: { y, height } }));
  const links = treeLinks(members.flatMap((bot) => { const box = boxes[bot.id]; return box ? [{ id: bot.id, ...box }] : []; }), stroke());
  return (
    <View testID="team-tree" style={{ paddingTop: 12, paddingLeft: TREE_INDENT, gap: 8 }}>
      <Links links={links} {...linkProps} />
      {members.map((bot, index) => (
        <View key={bot.id} onLayout={(event: LayoutChangeEvent) => setBox(bot.id, event.nativeEvent.layout.y, event.nativeEvent.layout.height)}>
          {card(bot, delay(index))}
        </View>
      ))}
    </View>
  );
}

const SIDE_WIDTH = { top: "borderTopWidth", bottom: "borderBottomWidth", left: "borderLeftWidth", right: "borderRightWidth" } as const;

/** 连线层：用 View 的局部边框拼圆角折线；入场时按段伸展（scaleX/scaleY），悬停时相连的线高亮、其余变淡。 */
function Links({ links, colors, clock, base, hot, leadId }: { links: Link[] } & LinkProps) {
  const tokens = nativeTokens(colors);
  const line = stroke();
  const isHot = (link: Link) => hot !== null && (hot === leadId || hot === link.to);
  // 高亮的线最后画，盖住共用的竖线。
  const ordered = links.map((link, index) => ({ link, index })).sort((a, b) => Number(isHot(a.link)) - Number(isHot(b.link)));
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
      {ordered.map(({ link, index }) => {
        const lit = isHot(link);
        const delay = base + ENTER.link + index * ENTER.linkStep;
        return link.segments.map((segment, part) => {
          const style: Record<string, unknown> = {
            position: "absolute",
            left: segment.left,
            top: segment.top,
            width: segment.width,
            height: segment.height,
            borderColor: lit ? colors.accent : tokens.foregroundExtraMuted,
            opacity: hot !== null && !lit ? 0.4 : 1,
            transformOrigin: segment.origin,
          };
          for (const side of segment.sides) style[SIDE_WIDTH[side]] = line;
          if (segment.corner) style[`border${segment.corner}Radius`] = segment.radius;
          if (clock) {
            const scale = clock.interpolate({ inputRange: [delay + segment.from * ENTER.draw, delay + segment.to * ENTER.draw], outputRange: [0, 1], easing: EASE, extrapolate: "clamp" });
            style.transform = [segment.axis === "x" ? { scaleX: scale } : { scaleY: scale }];
          }
          return <Animated.View key={`${link.to}-${part}`} testID={lit ? "team-link-hot" : "team-link"} style={style} />;
        });
      })}
    </View>
  );
}

function Placeholder({ colors, text }: { colors: Colors; text: string }) {
  return (
    <View style={{ minHeight: 56, borderRadius: 12, borderWidth: 1, borderStyle: "dashed", borderColor: colors.border, alignItems: "center", justifyContent: "center", padding: 12 }}>
      <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{text}</Text>
    </View>
  );
}

const STATUS_LABEL = { running: "teamMap.statusRunning", needs_input: "teamMap.statusNeedsInput", failed: "teamMap.statusFailed", idle: "teamMap.statusIdle" } as const;

/** 状态用形状 + 颜色双重表示：实心圆 = 工作中，三角 = 等你回复，圆角方块 = 失败，空心圆 = 空闲。 */
function StatusMark({ colors, status }: { colors: Colors; status: CardStatus }) {
  const tokens = nativeTokens(colors);
  if (status === "needs_input") {
    return <View testID="status-needs_input" style={{ width: 0, height: 0, borderLeftWidth: 4.5, borderRightWidth: 4.5, borderBottomWidth: 8, borderLeftColor: "transparent", borderRightColor: "transparent", borderBottomColor: tokens.statusDotWarning }} />;
  }
  if (status === "failed") return <View testID="status-failed" style={{ width: 8, height: 8, borderRadius: 1.5, backgroundColor: tokens.statusDotDanger }} />;
  if (status === "running") return <View testID="status-running" style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tokens.statusDotRunning }} />;
  return <View testID="status-idle" style={{ width: 8, height: 8, borderRadius: 4, borderWidth: 1.5, borderColor: colors.foregroundMuted }} />;
}

function MapCard({
  colors,
  bot,
  lead,
  localHost,
  clock,
  delay,
  reduced,
  t,
  onOpenBot,
  onHover,
  report,
}: CardShared & { bot: Bot; lead: boolean; clock: Animated.Value | null; delay: number; t: T; onHover?(id: string | null): void }) {
  const tokens = nativeTokens(colors);
  const host = useBotHost(bot.hostId, localHost);
  const chats = useBotChats(host, bot.id);
  // 只在聊天列表拿到后显示状态；宿主不可达或加载中时不猜。
  const status = chats.data ? cardStatus(aggregateBuckets(chats.data.map(chatBucket))) : null;
  useEffect(() => { if (status) report(bot.id, status); }, [bot.id, report, status]);
  const [hovered, setHovered] = useState(false);
  const [lift] = useState(() => new Animated.Value(0));
  const hover = (on: boolean) => {
    setHovered(on);
    onHover?.(on ? bot.id : null);
    if (reduced) {
      lift.setValue(0);
      return;
    }
    Animated.timing(lift, { toValue: on ? 1 : 0, duration: HOVER_MS, easing: EASE, useNativeDriver: false }).start();
  };
  const providers = useProviders(host);
  const model = modelDisplayName(bot, providers.data as readonly ProviderLabelEntry[] | undefined, t("teamMap.defaultModel"));
  return (
    <Animated.View style={rise(clock, delay)}>
      <Animated.View style={{ transform: [{ translateY: lift.interpolate({ inputRange: [0, 1], outputRange: [0, -2] }) }] }}>
        <Pressable
          testID={`team-card-${bot.id}`}
          accessibilityRole="button"
          accessibilityLabel={t("teamMap.openBot", { name: bot.name })}
          onPress={() => onOpenBot(bot)}
          onHoverIn={() => hover(true)}
          onHoverOut={() => hover(false)}
          onFocus={() => hover(true)}
          onBlur={() => hover(false)}
          style={({ pressed }) => ({
            gap: 12,
            padding: 12,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: hovered ? tokens.borderAccent : colors.border,
            backgroundColor: pressed ? tokens.surface3 : tokens.dark ? colors.surface2 : colors.surface0,
            shadowColor: "#000000",
            shadowOffset: { width: 0, height: hovered ? 6 : 1 },
            shadowRadius: hovered ? 16 : 2,
            shadowOpacity: tokens.dark ? (hovered ? 0.36 : 0) : hovered ? 0.08 : 0.05,
          })}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minWidth: 0 }}>
            <Avatar avatar={bot.avatar} size={lead ? 40 : 36} dark={tokens.dark} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontSize: ui(14), fontWeight: "500", lineHeight: 20, color: colors.foreground }}>{bot.name}</Text>
              {bot.title ? <Text numberOfLines={1} style={{ fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>{bot.title}</Text> : null}
            </View>
            {lead ? (
              <View testID="lead-badge" style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 20, paddingHorizontal: 6, borderRadius: 4, backgroundColor: withAlpha(colors.accent, tokens.dark ? 0.18 : 0.1) }}>
                <Icon name="Crown" size={12} color={colors.accent} />
                <Text style={{ fontSize: ui(12), fontWeight: "500", color: colors.accent }}>{t("teamMap.lead")}</Text>
              </View>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
            <Text numberOfLines={1} {...MONO_PROPS} style={{ flexShrink: 1, minWidth: 0, fontFamily: MONO_FONT, fontSize: ui(12), color: colors.foregroundMuted }}>{model}</Text>
            {status ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <StatusMark colors={colors} status={status} />
                <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t(STATUS_LABEL[status])}</Text>
              </View>
            ) : null}
          </View>
        </Pressable>
      </Animated.View>
    </Animated.View>
  );
}
