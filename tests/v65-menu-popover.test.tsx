import { createElement, type PropsWithChildren } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// v6.5 修复 P1-1：Menu 弹层限高在可视区内、列表可滚动、必要时向上翻转；长列表最后一项可选中。

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (x: { web?: unknown; default?: unknown }) => x.web ?? x.default },
  View: "View",
  Text: "Text",
  ActivityIndicator: "Spinner",
  Pressable: (props: PropsWithChildren<{ style?: unknown }>) => createElement("PButton", props, typeof props.children === "function" ? (props.children as (x: {}) => never)({ pressed: false }) : props.children),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", Modal: "Modal", ScrollView: "ScrollView" }));
vi.mock("../client/native", () => ({ nativeTokens: () => ({ dark: false, borderAccent: "#ccc" }), useHover: () => ({ hovered: false, hoverProps: {} }) }));
vi.mock("../client/typography", () => ({ ui: (v: number) => v }));

import { MenuProvider, popoverPlacement, useMenu, type MenuSpec } from "../client/ui/Menu";

const ROW = 28;
const pad = (n: number) => n * ROW + 8 + 2;

describe("popoverPlacement", () => {
  const area = { width: 1280, height: 800 };
  it("下方放得下：贴在触发器下方，不限高（短菜单与改前一致）", () => {
    expect(popoverPlacement({ x: 100, y: 100, width: 260, height: 36 }, area, { width: 260, height: pad(5) })).toEqual({ left: 100, top: 140 });
  });
  it("下方不够、上方够：翻到触发器上方，不限高", () => {
    const place = popoverPlacement({ x: 100, y: 600, width: 260, height: 36 }, area, { width: 260, height: pad(10) });
    expect(place.maxHeight).toBeUndefined();
    expect(place.top + pad(10)).toBe(600 - 4);
  });
  it("两边都放不下：选空间大的一侧并限高，整块弹层不超出可视区", () => {
    const low = popoverPlacement({ x: 100, y: 600, width: 260, height: 36 }, area, { width: 260, height: pad(39) });
    expect(low).toEqual({ left: 100, top: 8, maxHeight: 600 - 4 - 8 });
    const high = popoverPlacement({ x: 100, y: 120, width: 260, height: 36 }, area, { width: 260, height: pad(39) });
    expect(high).toEqual({ left: 100, top: 160, maxHeight: 800 - 8 - 160 });
    for (const place of [low, high]) expect(place.top + place.maxHeight!).toBeLessThanOrEqual(800 - 8);
  });
  it("右对齐与水平夹紧不变", () => {
    expect(popoverPlacement({ x: 1200, y: 10, width: 40, height: 20 }, area, { width: 220, height: 50 }, "end").left).toBe(1020);
    expect(popoverPlacement({ x: 1200, y: 10, width: 40, height: 20 }, area, { width: 220, height: 50 }).left).toBe(1280 - 220 - 8);
  });
});

// ---------------------------------------------------------------- 渲染：39 个模型的下拉

let tree: ReactTestRenderer | undefined;
let api: ReturnType<typeof useMenu> | null = null;
const scrollTo = vi.fn();
function Capture() {
  api = useMenu();
  return null;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scrollTo.mockClear();
});
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  vi.unstubAllGlobals();
});

async function openMenu(viewport: { width: number; height: number }, spec: MenuSpec) {
  const nodeMock = (element: { type: unknown; props: { testID?: string } }) =>
    element.props.testID === "menu-scroll" ? { scrollTo } : { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => cb(0, 0, viewport.width, viewport.height) };
  await act(async () => {
    tree = create(createElement(MenuProvider, { colors: { surface1: "#fff", surface2: "#eee", foreground: "#111", foregroundMuted: "#666", statusDanger: "red" } as never, compact: false, children: createElement(Capture) }), { createNodeMock: nodeMock as never });
  });
  await act(async () => { api!.open(spec); });
  const popover = tree!.root.findAll((n) => n.props.testID === "menu-popover" && typeof n.type === "string")[0]!;
  const content = popover.findAll((n) => typeof n.type === "string" && typeof n.props.onLayout === "function" && n.props.testID !== "menu-popover")[0]!;
  return { popover, content };
}
const style = (node: ReactTestInstance) => tree!.root.findAll((n) => n.props.testID === "menu-popover" && typeof n.type === "string")[0]!.props.style as { top: number; maxHeight?: number; opacity: number };

describe("Menu 弹层：受限可视区里的长列表", () => {
  it("1280×800 下服务商 Pi 的 39 个模型：弹层限高在可视区内、可滚动、选中项滚入视野，最后一个模型能选中并写入", async () => {
    const picked: string[] = [];
    const models = Array.from({ length: 39 }, (_, index) => `pi-model-${index + 1}`);
    const { popover, content } = await openMenu({ width: 1280, height: 800 }, {
      anchor: { x: 400, y: 520, width: 260, height: 36 },
      width: 260,
      title: "模型",
      entries: models.map((id, index) => ({ label: id, selected: index === 30, onSelect: () => { picked.push(id); } })),
    });
    expect(style(popover).opacity).toBe(0);
    // 选中项（第 31 个）布局后，再量出整列自然高度。
    const selectedRow = popover.findAll((n) => (n.type as unknown) === "PButton" && n.props.accessibilityLabel === "pi-model-31")[0]!;
    await act(async () => selectedRow.props.onLayout({ nativeEvent: { layout: { x: 0, y: 4 + 30 * ROW, width: 250, height: ROW } } }));
    await act(async () => content.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 258, height: 39 * ROW + 8 } } }));
    const placed = style(popover);
    expect(placed.opacity).toBe(1);
    expect(placed.maxHeight).toBeGreaterThan(0);
    expect(placed.top).toBeGreaterThanOrEqual(8);
    expect(placed.top + placed.maxHeight!).toBeLessThanOrEqual(800 - 8);
    // 上方空间更大（520 > 236）：向上翻转并限高。
    expect(placed.top).toBe(8);
    const scroll = popover.findAll((n) => n.props.testID === "menu-scroll" && typeof n.type === "string")[0]!;
    expect(scroll.props.scrollEnabled).toBe(true);
    expect(scroll.props.style.maxHeight).toBe(placed.maxHeight! - 2);
    expect(scrollTo).toHaveBeenCalledWith({ y: Math.max(0, 4 + 30 * ROW - placed.maxHeight! / 2), animated: false });
    const last = popover.findAll((n) => (n.type as unknown) === "PButton" && n.props.accessibilityLabel === "pi-model-39")[0]!;
    await act(async () => { last.props.onPress(); });
    expect(picked).toEqual(["pi-model-39"]);
    expect(tree!.root.findAll((n) => n.props.testID === "menu-popover")).toHaveLength(0);
  });
  it("短菜单（如人才库卡片 ⋯ 菜单）仍贴在触发器下方、不限高、不滚动", async () => {
    const { popover, content } = await openMenu({ width: 1280, height: 800 }, {
      anchor: { x: 300, y: 200, width: 24, height: 24 },
      align: "end",
      title: "Bot 操作",
      entries: [{ label: "复制 Bot", onSelect() {} }, { kind: "separator" }, { label: "删除", destructive: true, onSelect() {} }],
    });
    await act(async () => content.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 218, height: 2 * ROW + 9 + 8 } } }));
    const placed = style(popover);
    expect(placed.top).toBe(228);
    expect(placed.maxHeight).toBeUndefined();
    expect(popover.findAll((n) => n.props.testID === "menu-scroll" && typeof n.type === "string")[0]!.props.scrollEnabled).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
