import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTheme } from "@getpaseo/plugin";
import type { Bot, BotGroup } from "../shared/bot";

const state = vi.hoisted(() => ({ providers: undefined as unknown, reduced: false, timings: [] as { toValue: number; duration: number }[], chats: {} as Record<string, { status: string; pendingPermissions?: unknown[] }[] | undefined> }));
vi.mock("react-native", () => {
  class Value {
    value: number;
    constructor(value: number) { this.value = value; }
    setValue(value: number) { this.value = value; }
    interpolate(config: unknown) { return { interpolation: config, parent: this }; }
  }
  return {
    Platform: { OS: "web", select: (options: Record<string, unknown>) => options.web ?? options.default },
    AccessibilityInfo: { isReduceMotionEnabled: async () => false, addEventListener: () => ({ remove() {} }) },
    View: "View", Pressable: "Pressable", Text: "Text",
    Easing: { linear: "linear", bezier: () => "bezier" },
    Animated: {
      View: "AnimatedView", Value,
      timing: (value: Value, config: { toValue: number; duration: number }) => {
        state.timings.push(config); let timer: ReturnType<typeof setTimeout>;
        return { start: (done?: (result: { finished: boolean }) => void) => { timer = setTimeout(() => { value.setValue(config.toValue); done?.({ finished: true }); }, config.duration); }, stop: () => clearTimeout(timer) };
      },
    },
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", ScrollView: "ScrollView" }));
vi.mock("../client/Avatar", () => ({ Avatar: "Avatar", TeamLogo: "TeamLogo" }));
vi.mock("../client/chat/ScrollToBottomButton", () => ({ isReducedMotion: () => state.reduced }));
vi.mock("../client/ui/Tooltip", () => ({ tooltip: () => ({}) }));
vi.mock("../client/typography", () => ({ ui: (size: number) => size }));
vi.mock("../client/panel/controls", () => ({ Button: (props: { label: string; onPress(): void }) => createElement("Button", props) }));
vi.mock("../client/native", () => ({
  MONO_FONT: "mono", MONO_PROPS: {}, withAlpha: (color: string) => color,
  nativeTokens: () => ({ dark: false, interactionHighlight: "#eee", borderAccent: "#ccc", foregroundExtraMuted: "#aaa", surface3: "#ddd", statusDotRunning: "blue", statusDotWarning: "orange", statusDotDanger: "red" }),
}));
vi.mock("../client/data", () => ({ useBotHost: () => ({}), useProviders: () => ({ data: state.providers }), useBotChats: (_host: unknown, id: string) => ({ data: state.chats[id] }) }));
vi.mock("../client/i18n", () => ({ useI18n: () => ({ t: (key: string, values?: Record<string, unknown>) => `${key}${values ? JSON.stringify(values) : ""}`, bi: (_en: string, zh: string) => zh }) }));
import { TeamMap } from "../client/teams/TeamMap";
import { LEAD_LINK, ROW_LINK, CARD_GAP, TREE_INDENT, TREE_TRUNK_X, cardStatus, elbow, linkWidth, partitionTeams, treeLinks, wideLinks } from "../client/teams/team-map-layout";
import { SUMMARY_MIN_BAR } from "../client/teams/TeamMap";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const colors = { surface0: "#fff", surface1: "#f7f8fa", surface2: "#eff1f5", foreground: "#111", foregroundMuted: "#666", border: "#e5e5e5", accent: "#2563eb", accentForeground: "#fff" } as PluginTheme["colors"];
const bot = (id: string, extra: Partial<Bot> = {}) => ({ id, name: `名-${id}`, title: `角色-${id}`, description: "", provider: "claude", model: `model-${id}`, avatar: {}, hostId: null, archived: false, ...extra }) as unknown as Bot;
const team = (id: string, leadId: string | null, memberIds: string[]) => ({ id, name: `团队-${id}`, leadId, memberIds }) as unknown as BotGroup;
const bots = [bot("lead"), bot("m1"), bot("m2"), bot("m3"), bot("m4"), bot("solo"), bot("old", { archived: true })];
const groups = [team("t1", "lead", ["lead", "m1", "m2", "m3", "m4"])];
const handlers = { onBack: vi.fn(), onNewTeam: vi.fn(), onTeamFile: vi.fn(), onEditTeam: vi.fn(), onOpenBot: vi.fn() };
let tree: ReactTestRenderer;

async function render(compact = false, data = { groups, bots }) {
  await act(async () => { tree = create(createElement(TeamMap, { colors, groups: data.groups, bots: data.bots, localHost: {} as never, compact, bottomInset: 0, ...handlers })); });
}
const byTestId = (id: string) => tree.root.findAll((node) => node.props.testID === id && typeof node.type === "string");
const one = (id: string) => byTestId(id)[0]!;
const texts = (node: ReactTestInstance = tree.root) => node.findAllByType("Text" as never).map((text) => text.props.children).flat().join("|");
const layout = async (node: ReactTestInstance, box: { width?: number; height?: number; y?: number }) => { await act(async () => node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 0, height: 0, ...box } } })); };
const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };

beforeEach(() => { vi.useFakeTimers(); state.reduced = false; state.timings = []; state.chats = {}; Object.values(handlers).forEach((fn) => fn.mockClear()); });
afterEach(async () => { if (tree!) await act(async () => tree.unmount()); vi.useRealTimers(); });

describe("v6.5 团队视图：分组与布局计算", () => {
  it("按团队分组，负责人和成员分开，归档 Bot 不出现，其余归入未加入", () => {
    const { teams, loose } = partitionTeams(groups, bots);
    expect(teams[0]!.lead?.id).toBe("lead");
    expect(teams[0]!.members.map((b) => b.id)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(loose.map((b) => b.id)).toEqual(["solo"]);
  });
  it("聊天聚合状态映射成 4 种卡片状态", () => {
    expect(["running", "needs_input", "failed", "attention", "done"].map((b) => cardStatus(b as never))).toEqual(["running", "needs_input", "failed", "idle", "idle"]);
  });
  it("宽屏第一排从负责人中心分叉：中间直线，两侧两段圆角折线；第二排从第一个卡片间隙穿下", () => {
    const width = 3 * 200 + 2 * CARD_GAP;
    const links = wideLinks(width, 3, [{ ids: ["a", "b", "c"], top: LEAD_LINK }, { ids: ["d"], top: 200 }]);
    expect(links.map((l) => l.segments.length)).toEqual([2, 1, 2, 2]);
    const [upper, lower] = links[0]!.segments;
    expect(upper).toMatchObject({ top: 0, sides: ["right", "bottom"], corner: "BottomRight", axis: "y", origin: "top" });
    expect(lower).toMatchObject({ sides: ["top", "left"], corner: "TopLeft", axis: "x", origin: "right" });
    expect(links[1]!.segments[0]).toMatchObject({ left: width / 2 - 0.75, height: LEAD_LINK });
    const pass = links[3]!.segments[0]!;
    expect(pass.top).toBe(LEAD_LINK / 2);
    expect(pass.left + 0.75).toBe(200 + CARD_GAP / 2);
    expect(pass.top + pass.height - 0.75).toBe(200 - ROW_LINK / 2);
  });
  it("手机纵向树：每个成员从左侧竖线在卡片中线处拐入", () => {
    const [link] = treeLinks([{ id: "x", y: 12, height: 80 }]);
    expect(link!.segments[0]).toMatchObject({ left: TREE_TRUNK_X - 0.75, top: 0, width: TREE_INDENT - TREE_TRUNK_X + 0.75, height: 52.75, sides: ["left", "bottom"] });
    expect(elbow(10, 0, 20, 10, 40)).toHaveLength(1);
  });
});

describe("v6.5 团队视图：渲染与交互", () => {
  it("渲染负责人（带标识）、成员按 3 张一排、未加入区，宽度测量后画出与成员数相等的连线", async () => {
    await render();
    expect(byTestId("lead-badge")).toHaveLength(1);
    expect(one("team-card-lead").findAll((n) => n.props.testID === "lead-badge")).toHaveLength(1);
    const rows = byTestId("team-row");
    expect(rows.map((row) => row.findAll((n) => typeof n.props.testID === "string" && n.props.testID.startsWith("team-card-") && typeof n.type === "string").length)).toEqual([3, 1]);
    expect(texts(one("team-map-loose"))).toContain("名-solo");
    expect(texts()).not.toContain("名-old");
    await layout(one("team-wide"), { width: 800 });
    await layout(rows[1]!, { y: 200 });
    const linkSegments = byTestId("team-link");
    expect(new Set(linkSegments.map((n) => n.props.style.left)).size).toBeGreaterThan(1);
    expect(linkSegments.length).toBe(2 + 1 + 2 + 2);
    expect(byTestId("team-tree")).toHaveLength(0);
  });
  it("点卡片调用 onOpenBot，编辑调用 onEditTeam，顶栏保留团队文件和新建团队，没有重播动效", async () => {
    await render();
    await act(async () => one("team-card-m2").props.onPress());
    expect(handlers.onOpenBot).toHaveBeenCalledWith(expect.objectContaining({ id: "m2" }));
    const buttons = tree.root.findAllByType("Button" as never);
    await act(async () => buttons.find((b) => b.props.label === "teamMap.edit")!.props.onPress());
    expect(handlers.onEditTeam).toHaveBeenCalledWith(groups[0]);
    expect(buttons.map((b) => b.props.label)).toEqual(expect.arrayContaining(["团队文件", "新建团队"]));
    expect(JSON.stringify(tree.toJSON())).not.toContain("重播");
  });
  it("状态用形状区分；拿不到聊天数据时不显示状态", async () => {
    state.chats = { lead: [{ status: "running" }], m1: [{ status: "idle", pendingPermissions: [{}] }], m2: [{ status: "error" }], m3: [] };
    await render();
    expect(one("team-card-lead").findAll((n) => n.props.testID === "status-running")).toHaveLength(1);
    expect(one("team-card-m1").findAll((n) => n.props.testID === "status-needs_input")).toHaveLength(1);
    expect(one("team-card-m2").findAll((n) => n.props.testID === "status-failed")).toHaveLength(1);
    expect(one("team-card-m3").findAll((n) => n.props.testID === "status-idle")).toHaveLength(1);
    expect(one("team-card-m4").findAll((n) => typeof n.props.testID === "string" && n.props.testID.startsWith("status-"))).toHaveLength(0);
    expect(texts()).toContain('teamMap.teamMeta{"count":5,"running":1}');
  });
  it("悬停成员：卡片上浮动画，只有它的连线高亮；悬停负责人：全部高亮", async () => {
    await render();
    await layout(one("team-wide"), { width: 800 });
    await layout(byTestId("team-row")[1]!, { y: 200 });
    state.timings = [];
    await act(async () => one("team-card-m1").props.onHoverIn());
    expect(state.timings).toEqual([expect.objectContaining({ toValue: 1, duration: 180 })]);
    expect(byTestId("team-link-hot")).toHaveLength(2);
    expect(byTestId("team-link").every((n) => n.props.style.opacity === 0.4)).toBe(true);
    await act(async () => one("team-card-m1").props.onHoverOut());
    await act(async () => one("team-card-lead").props.onHoverIn());
    expect(byTestId("team-link")).toHaveLength(0);
  });
  it("入场：团队、负责人、连线、成员依次出现，播完后直接显示最终状态", async () => {
    await render();
    const enter = state.timings[0]!;
    expect(enter.duration).toBeGreaterThan(600);
    const delayOf = (node: ReactTestInstance) => { let cur: ReactTestInstance | null = node; while (cur && !((cur.type as unknown) === "AnimatedView" && cur.props.style?.opacity)) cur = cur.parent; return (cur!.props.style.opacity.interpolation.inputRange as number[])[0]!; };
    const teamDelay = (one("team-t1").props.style as ({ opacity?: { interpolation: { inputRange: number[] } } } | null)[]).find((style) => style?.opacity)!.opacity!.interpolation.inputRange[0]!;
    await layout(one("team-wide"), { width: 800 });
    const linkDelay = byTestId("team-link")[0]!.props.style.transform[0].scaleY.interpolation.inputRange[0];
    expect(teamDelay).toBeLessThan(delayOf(one("team-card-lead")));
    expect(delayOf(one("team-card-lead"))).toBeLessThan(linkDelay);
    expect(linkDelay).toBeLessThan(delayOf(one("team-card-m1")));
    await advance(enter.duration);
    expect(byTestId("team-link")[0]!.props.style.transform).toBeUndefined();
    expect(one("team-card-m1").parent!.parent!.props.style).toBeNull();
  });
  it("收起：高度和透明度一起过渡，结束后只剩负责人和成员头像叠放；再展开恢复", async () => {
    await render();
    await advance(5000);
    await layout(one("team-main").children[0] as ReactTestInstance, { height: 260 });
    await act(async () => one("team-toggle").props.onPress());
    const main = one("team-main");
    expect(main.props.style.height.interpolation.outputRange).toEqual([0, 260]);
    expect(main.props.style.opacity).toBeDefined();
    expect(byTestId("team-summary")).toHaveLength(1);
    expect(state.timings.at(-1)).toEqual(expect.objectContaining({ toValue: 0, duration: 360 }));
    await advance(360);
    expect(byTestId("team-main")).toHaveLength(0);
    expect(byTestId("team-card-lead")).toHaveLength(1);
    expect(one("team-summary").findAllByType("Avatar" as never)).toHaveLength(4);
    expect(texts(one("team-summary"))).toContain('teamMap.memberCount{"count":4}');
    expect(one("team-toggle").props.accessibilityState).toEqual({ expanded: false });
    await act(async () => one("team-toggle").props.onPress());
    await advance(360);
    expect(byTestId("team-summary")).toHaveLength(0);
    expect(byTestId("team-card-m4")).toHaveLength(1);
  });
  it("减少动态效果：不播入场、不上浮，收起展开立即切换", async () => {
    state.reduced = true;
    await render();
    expect(state.timings).toHaveLength(0);
    expect(one("team-t1").props.style.filter(Boolean)).toHaveLength(1);
    await layout(one("team-wide"), { width: 800 });
    expect(byTestId("team-link")[0]!.props.style.transform).toBeUndefined();
    await act(async () => one("team-card-m1").props.onHoverIn());
    await layout(one("team-main").children[0] as ReactTestInstance, { height: 260 });
    await act(async () => one("team-toggle").props.onPress());
    expect(state.timings).toHaveLength(0);
    expect(byTestId("team-main")).toHaveLength(0);
    expect(byTestId("team-summary")).toHaveLength(1);
  });
  it("compact：改成左侧竖线的纵向树，成员测量后各有一条拐入连线", async () => {
    await render(true);
    expect(byTestId("team-wide")).toHaveLength(0);
    const trunk = one("team-tree");
    expect(trunk.props.style).toMatchObject({ paddingLeft: TREE_INDENT });
    const wrappers = trunk.children.filter((child): child is ReactTestInstance => typeof child !== "string" && (child.type as unknown) === "View" && !!child.props.onLayout);
    expect(wrappers).toHaveLength(4);
    for (const [index, wrapper] of wrappers.entries()) await layout(wrapper, { y: 12 + index * 90, height: 82 });
    const segments = byTestId("team-link");
    expect(segments).toHaveLength(4);
    // 测试环境没有 devicePixelRatio，按 1 倍屏：1.5 取整为 1，偏移跟着按 0.5 算。
    expect(segments.every((n) => n.props.style.left === TREE_TRUNK_X - 0.5 && n.props.style.borderLeftWidth === 1)).toBe(true);
  });
  it("没有团队时显示空状态，未加入区照常显示", async () => {
    await render(false, { groups: [], bots: [bot("a")] });
    expect(texts()).toContain("暂无团队");
    expect(texts(one("team-map-loose"))).toContain("名-a");
  });
  it("卡片模型名：provider 有显示名用显示名，取不到回退到 ID", async () => {
    state.providers = [{ provider: "claude", models: [{ id: "model-m1", label: "Sonnet 5.5" }] }];
    await render();
    expect(texts(one("team-card-m1"))).toContain("Sonnet 5.5");
    expect(texts(one("team-card-m2"))).toContain("model-m2");
    state.providers = undefined;
  });
});

describe("v6.5 修复：团队视图标题与 1 倍屏连线", () => {
  it("P2-1 标题单行且不允许压缩；顶栏宽度不足时隐藏摘要，宽度恢复后再显示", async () => {
    await render();
    const title = one("team-map-title");
    expect(title.props.numberOfLines).toBe(1);
    expect(title.props.style.flexShrink).toBe(0);
    expect(byTestId("team-map-summary")).toHaveLength(1);
    const bar = title.parent!;
    await layout(bar, { width: SUMMARY_MIN_BAR - 120 });
    expect(byTestId("team-map-summary")).toHaveLength(0);
    expect(one("team-map-title").props.style.flexShrink).toBe(0);
    await layout(bar, { width: SUMMARY_MIN_BAR + 200 });
    expect(byTestId("team-map-summary")).toHaveLength(1);
  });
  it("P2-5 线宽按像素比向下取整到物理像素，折线偏移按实际线宽计算，接头不错位", () => {
    expect(linkWidth(1)).toBe(1);
    expect(linkWidth(2)).toBe(1.5);
    expect(linkWidth(3)).toBe(4 / 3);
    expect(linkWidth(0)).toBe(1);
    for (const ratio of [1, 2, 3]) {
      const line = linkWidth(ratio);
      const [upper, lower] = elbow(200, 0, 20, 80, 40, line);
      // 上段竖线左缘 = 起点 - 半线宽；下段横线顶边 = 拐点 - 半线宽；上段底边与下段顶边同为整线宽，两段在拐点处严丝合缝。
      expect(upper!.left + upper!.width).toBeCloseTo(200 + line / 2);
      expect(upper!.top + upper!.height - line).toBeCloseTo(lower!.top);
      expect(lower!.left).toBeCloseTo(80 - line / 2);
      const [straight] = elbow(100, 0, 20, 100, 40, line);
      expect(straight!.width).toBe(line);
      expect(straight!.left).toBeCloseTo(100 - line / 2);
      const [tree] = treeLinks([{ id: "x", y: 0, height: 40 }], line);
      expect(tree!.segments[0]!.left).toBeCloseTo(TREE_TRUNK_X - line / 2);
    }
  });
  it("P2-5 渲染时按 devicePixelRatio 取线宽：2 倍屏 1.5，1 倍屏 1", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    try {
      await render(true);
      const wrappers = one("team-tree").children.filter((child): child is ReactTestInstance => typeof child !== "string" && (child.type as unknown) === "View" && !!child.props.onLayout);
      for (const [index, wrapper] of wrappers.entries()) await layout(wrapper, { y: 12 + index * 90, height: 82 });
      expect(byTestId("team-link")).toHaveLength(4);
      expect(byTestId("team-link").every((n) => n.props.style.borderLeftWidth === 1.5 && n.props.style.left === TREE_TRUNK_X - 0.75)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

