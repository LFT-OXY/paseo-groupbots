import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTheme } from "@getpaseo/plugin";
import { GroupThreadSchema } from "../shared/group-room";

const state = vi.hoisted(() => ({ reduced: false, timings: [] as { toValue: number; duration: number }[], stopped: 0 }));
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.web ?? options.default }, View: "View", Pressable: "Pressable", Text: "Text", ActivityIndicator: "ActivityIndicator",
  useWindowDimensions: () => ({ width: 1280, height: 860 }),
  Easing: { cubic: "cubic", out: (x: unknown) => x, in: (x: unknown) => x },
  Animated: { View: "AnimatedView", Value: class { interpolate() { return 1; } },
    timing: (_value: unknown, config: { toValue: number; duration: number }) => {
      state.timings.push(config); let timer: ReturnType<typeof setTimeout>;
      return { start: (done: (result: { finished: boolean }) => void) => { timer = setTimeout(() => done({ finished: true }), config.duration); }, stop: () => { clearTimeout(timer); state.stopped++; } };
    },
  },
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", ScrollView: "ScrollView", useToast: () => ({}) }));
vi.mock("../client/Avatar", () => ({ Avatar: "Avatar" }));
vi.mock("../client/chat/ScrollToBottomButton", () => ({ isReducedMotion: () => state.reduced }));
vi.mock("../client/ui/Menu", () => ({ measureAnchor: async (ref: { current: { rect: object } | null }) => ref.current?.rect ?? null }));
vi.mock("../client/i18n", () => ({ useI18n: () => ({ t: (key: string, values?: { count: number }) => `${key}${values ? `:${values.count}` : ""}` }) }));
import { DelegationBatch, DelegationOverlayHost } from "../client/group/DelegationBatch";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const colors = { surface0: "#141619", surface1: "#1b1e23", surface2: "#252930", foreground: "#f4f5f7", foregroundMuted: "#a0a6b2", border: "#2e333c", accent: "#3b82f6", statusDanger: "#ef4444" } as PluginTheme["colors"];
const entries = Array.from({ length: 8 }, (_, index) => ({ key: `card-${index}`, thread: GroupThreadSchema.parse({ id: `t-${index}`, roomId: "room-test", targetBotId: `bot-${index}`, agentId: `agent-${index}`, title: `任务 ${index}`, brief: "", status: index === 2 ? "running" : "finished", createdAt: `2026-12-05T10:0${index}:00Z`, updatedAt: "2026-12-05T10:00:00Z" }) }));
let tree: ReactTestRenderer;
const handlers = new Map<string, Set<(event: unknown) => void>>();
const openSession = vi.fn();
const panel = () => tree.root.findAllByType("AnimatedView" as never);
const zone = () => tree.root.findAllByType("View" as never).find((node) => node.props.dataSet?.delegationBatch)!;
const summary = () => tree.root.findAllByType("Pressable" as never).find((node) => node.props.accessibilityLabel?.startsWith("group.delegation.batchLabel"))!;
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms); }); }
async function render() {
  await act(async () => { tree = create(createElement(DelegationOverlayHost, { reposition: { current: null }, children: createElement(DelegationBatch, { colors, entries, botsById: new Map(), onOpenAgentSession: openSession }) }), { createNodeMock: (node) => { const props = node.props as { dataSet?: { delegationBatch?: string }; style?: { flex?: number } }; return ({ rect: props.dataSet?.delegationBatch ? { x: 10, y: 500, width: 620, height: 110 } : props.style?.flex === 1 ? { x: 0, y: 0, width: 640, height: 700 } : { x: 10, y: 578, width: 620, height: 32 }, contains: () => false, focus: vi.fn() }); } }); });
}
async function hover() { await act(async () => zone().props.onMouseEnter()); await advance(150); }
async function event(name: string, data: unknown) { await act(async () => { for (const handler of handlers.get(name) ?? []) handler(data); }); }

beforeEach(() => {
  vi.useFakeTimers(); state.reduced = false; state.timings = []; state.stopped = 0; openSession.mockClear(); handlers.clear();
  vi.stubGlobal("addEventListener", (name: string, fn: (e: unknown) => void) => { const list = handlers.get(name) ?? new Set(); list.add(fn); handlers.set(name, list); });
  vi.stubGlobal("removeEventListener", (name: string, fn: (e: unknown) => void) => handlers.get(name)?.delete(fn));
});
afterEach(async () => { if (tree!) await act(async () => tree.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("v6.4 浮层交互与卸载时机", () => {
  it("悬停 150ms，离开 300ms 后播放 200ms 收起动画才卸载", async () => {
    await render(); await act(async () => zone().props.onMouseEnter()); await advance(149); expect(panel()).toHaveLength(0);
    await advance(1); expect(panel()).toHaveLength(1); await advance(200);
    await act(async () => zone().props.onMouseLeave()); await advance(299); expect(panel()[0]!.props.dataSet.phase).toBe("opening");
    await advance(1); expect(panel()[0]!.props.dataSet.phase).toBe("closing"); await advance(199); expect(panel()).toHaveLength(1); await advance(1); expect(panel()).toHaveLength(0);
    expect(state.timings.map(({ toValue, duration }) => ({ toValue, duration }))).toEqual([{ toValue: 1, duration: 200 }, { toValue: 0, duration: 200 }]);
  });
  it("收起中重新进入会停止旧动画并反向展开，不卸载面板", async () => {
    await render(); await hover(); await advance(200); await act(async () => zone().props.onMouseLeave()); await advance(300); await advance(100);
    await act(async () => zone().props.onMouseEnter()); expect(panel()).toHaveLength(1); expect(panel()[0]!.props.dataSet.phase).toBe("opening"); await advance(200); expect(panel()).toHaveLength(1); expect(state.timings.at(-1)?.toValue).toBe(1); expect(state.stopped).toBeGreaterThan(0);
  });
  it.each(["escape", "outside", "unpin", "row"])("%s 收起路径均保留 200ms，点行完成后才跳转", async (path) => {
    await render(); await act(async () => summary().props.onPress()); await advance(200);
    if (path === "escape") await event("keydown", { key: "Escape", stopPropagation() {} });
    if (path === "outside") await event("pointerdown", { target: {} });
    if (path === "unpin") await act(async () => summary().props.onPress());
    if (path === "row") await act(async () => panel()[0]!.findAllByType("Pressable" as never)[0]!.props.onPress());
    expect(panel()[0]!.props.dataSet.phase).toBe("closing"); expect(openSession).not.toHaveBeenCalled(); await advance(199); expect(panel()).toHaveLength(1); await advance(1); expect(panel()).toHaveLength(0);
    if (path === "row") expect(openSession).toHaveBeenCalledWith("bot-0", "agent-0");
  });
  it("减少动态效果使用 120ms 纯淡入淡出", async () => {
    state.reduced = true; await render(); await hover(); expect(panel()[0]!.props.style.transform).toEqual([]); await advance(120); await event("keydown", { key: "Escape" }); await advance(119); expect(panel()).toHaveLength(1); await advance(1); expect(panel()).toHaveLength(0);
    expect(state.timings.every(({ duration }) => duration === 120)).toBe(true);
  });
  it("鼠标产生的焦点不展开，Tab 进入 150ms 后展开", async () => {
    await render(); await act(async () => zone().props.onFocus({ target: {}, relatedTarget: null })); expect(panel()).toHaveLength(0);
    await event("keydown", { key: "Tab" }); await act(async () => zone().props.onFocus({ target: {}, relatedTarget: null })); await advance(149); expect(panel()).toHaveLength(0); await advance(1); expect(panel()).toHaveLength(1);
  });
});
