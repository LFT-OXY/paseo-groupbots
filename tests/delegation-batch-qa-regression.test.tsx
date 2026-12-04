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
import { delegationModel, type DelegationEntry } from "../client/group/delegation-model";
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
async function render(initialEntries: readonly DelegationEntry[] = entries) {
  await act(async () => { tree = create(createElement(DelegationOverlayHost, { reposition: { current: null }, children: createElement(DelegationBatch, { colors, entries: initialEntries, botsById: new Map(), onOpenAgentSession: openSession }) }), { createNodeMock: (node) => { const props = node.props as { dataSet?: { delegationBatch?: string }; style?: { flex?: number } }; return ({ rect: props.dataSet?.delegationBatch ? { x: 10, y: 500, width: 620, height: 110 } : props.style?.flex === 1 ? { x: 0, y: 0, width: 640, height: 700 } : { x: 10, y: 578, width: 620, height: 32 }, contains: () => false, focus: vi.fn() }); } }); });
}
async function hover() { await act(async () => zone().props.onMouseEnter()); await advance(150); }
async function event(name: string, data: unknown) { await act(async () => { for (const handler of handlers.get(name) ?? []) handler(data); }); }

beforeEach(() => {
  vi.useFakeTimers(); state.reduced = false; state.timings = []; state.stopped = 0; openSession.mockClear(); handlers.clear();
  vi.stubGlobal("addEventListener", (name: string, fn: (e: unknown) => void) => { const list = handlers.get(name) ?? new Set(); list.add(fn); handlers.set(name, list); });
  vi.stubGlobal("removeEventListener", (name: string, fn: (e: unknown) => void) => handlers.get(name)?.delete(fn));
});
afterEach(async () => { if (tree!) await act(async () => tree.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function rerender(nextEntries: readonly DelegationEntry[] = entries.map((entry) => ({ ...entry, thread: { ...entry.thread } }))) {
  const reposition = tree.root.findByType(DelegationOverlayHost).props.reposition;
  await act(async () => tree.update(createElement(DelegationOverlayHost, { reposition, children: createElement(DelegationBatch, { colors, entries: nextEntries, botsById: new Map(), onOpenAgentSession: openSession }) })));
}

describe("v6.4 独立 QA 回归：轮询、清理及首次进入", () => {
  it("悬停意图在 90ms 遇到快照重渲染，仍在 150ms 展开", async () => {
    await render();
    await act(async () => zone().props.onMouseEnter());
    await advance(90); await rerender(); await advance(59);
    expect(panel()).toHaveLength(0);
    await advance(1);
    expect(panel()).toHaveLength(1);
  });

  it("钉住期间连续快照更新不关闭、不重播动画，行状态同步更新", async () => {
    await render(); await act(async () => summary().props.onPress()); await advance(200);
    const count = state.timings.length;
    for (let i = 0; i < 12; i++) { await rerender(); expect(panel()).toHaveLength(1); }
    const changed = entries.map((entry) => ({ ...entry, thread: { ...entry.thread, status: entry.thread.id === "t-2" ? "finished" as const : entry.thread.id === "t-3" ? "permission" as const : entry.thread.status } }));
    await rerender(changed);
    expect(panel()[0]!.findAllByType("Pressable" as never).some((node) => node.props.accessibilityLabel?.includes("group.delegation.approve"))).toBe(true);
    expect(state.timings).toHaveLength(count);
  });

  it("悬停展开跨多次快照更新，不关闭且不重播动画", async () => {
    await render(); await hover(); await advance(200);
    const count = state.timings.length;
    for (let i = 0; i < 12; i++) { await rerender(); await advance(1500); expect(panel()).toHaveLength(1); }
    expect(state.timings).toHaveLength(count);
  });

  it("缺失线程到达后应原位替换占位行，所有邻行顺序不变", async () => {
    const before = [entries[0]!, { key: "card-1" }, entries[2]!];
    const loaded = [entries[0]!, { ...entries[1]!, thread: { ...entries[1]!.thread, status: "running" as const } }, entries[2]!];
    expect(delegationModel(loaded).sorted.map(({ key }) => key)).toEqual(delegationModel(before).sorted.map(({ key }) => key));
    await render(before);
    const rows = () => zone().children.filter((node) => typeof node === "object" && (node.props.accessibilityLabel === "group.delegation.loading" || node.props.accessibilityLabel?.includes("任务"))).map((node) => typeof node === "object" ? node.props.accessibilityLabel : "");
    expect(rows()).toEqual([expect.stringContaining("任务 0"), "group.delegation.loading", expect.stringContaining("任务 2")]);
    await rerender(loaded);
    expect(rows()).toEqual([expect.stringContaining("任务 0"), expect.stringContaining("任务 1"), expect.stringContaining("任务 2")]);
  });

  it("意图计时中卸载，计时器和全局监听全部移除", async () => {
    await render(); await act(async () => zone().props.onMouseEnter()); await advance(70);
    await act(async () => tree.unmount());
    expect(vi.getTimerCount()).toBe(0);
    expect([...handlers.values()].reduce((count, set) => count + set.size, 0)).toBe(0);
    await advance(1000);
  });

  it("收起动画中卸载，动画计时器与滚动键盘点击监听全部移除", async () => {
    await render(); await hover(); await advance(200); await event("keydown", { key: "Escape" }); await advance(80);
    await act(async () => tree.unmount());
    expect(vi.getTimerCount()).toBe(0);
    expect([...handlers.values()].reduce((count, set) => count + set.size, 0)).toBe(0);
    await advance(1000);
  });

  it("浮层未打开时点外部，随后首次悬停应在 150ms 正常展开", async () => {
    await render(); await event("pointerdown", { target: {} });
    await act(async () => zone().props.onMouseEnter()); await advance(149);
    expect(panel()).toHaveLength(0);
    await advance(1);
    expect(panel()).toHaveLength(1);
  });

  it("外部点击后首次 Tab 以及 Esc 后新的 Tab 均在 150ms 展开", async () => {
    await render(); await event("pointerdown", { target: {} });
    for (let i = 0; i < 2; i++) {
      await event("keydown", { key: "Tab" });
      await act(async () => zone().props.onFocus({ relatedTarget: null }));
      await advance(149); expect(panel()).toHaveLength(0);
      await advance(1); expect(panel()).toHaveLength(1);
      await advance(200); await event("keydown", { key: "Escape" }); await advance(200);
    }
  });

  it.each(["escape", "unpin", "row"])("%s 仅抑制离开前的悬停，离开再进入恢复 150ms 展开", async (path) => {
    await render(); await act(async () => summary().props.onPress()); await advance(200);
    if (path === "escape") await event("keydown", { key: "Escape" });
    if (path === "unpin") await act(async () => summary().props.onPress());
    if (path === "row") await act(async () => panel()[0]!.findAllByType("Pressable" as never)[0]!.props.onPress());
    await advance(200);
    await act(async () => zone().props.onMouseEnter()); await advance(600);
    expect(panel()).toHaveLength(0);
    await act(async () => zone().props.onMouseLeave());
    await act(async () => zone().props.onMouseEnter());
    await advance(149); expect(panel()).toHaveLength(0);
    await advance(1); expect(panel()).toHaveLength(1);
  });

  it("八项浮层用卡片时间排序，占位替换及邻行位置不随线程时间改变", async () => {
    const cards = entries.map((entry) => ({ ...entry, createdAt: entry.thread.createdAt }));
    const before = cards.map((entry, index) => index === 1 ? { key: entry.key, createdAt: entry.createdAt } : entry);
    const loaded = cards.map((entry, index) => index === 1 ? { ...entry, thread: { ...entry.thread, status: "running" as const, createdAt: "2026-12-05T09:00:00Z" } } : entry);
    const modelBefore = delegationModel(before);
    const modelAfter = delegationModel(loaded);
    expect(modelAfter.chronological.map(({ key }) => key)).toEqual(modelBefore.chronological.map(({ key }) => key));
    expect(modelAfter.active.map(({ key }) => key)).toEqual(modelBefore.active.map(({ key }) => key));
    await render(before); await hover(); await advance(200);
    const rows = () => panel()[0]!.findByType("ScrollView" as never).children.map((node) => typeof node === "object" ? node.props.accessibilityLabel : "");
    const labelsBefore = rows();
    expect(labelsBefore[1]).toBe("group.delegation.loading");
    await rerender(loaded);
    expect(rows()[1]).toContain("任务 1");
    expect(rows().filter((_, index) => index !== 1)).toEqual(labelsBefore.filter((_, index) => index !== 1));
    expect(state.timings).toHaveLength(1);
  });
});
