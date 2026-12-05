import { createElement, type PropsWithChildren } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TalentDirectoryView } from "../client/group/TalentDirectoryView";
import { BotPanel } from "../client/panel/BotPanel";
import { t } from "../client/i18n";
import { makeBot } from "./helpers";

// v6.5 AC-D1/AC-D2：人才库卡片「⋯」与设置面板「危险操作」区的组件级行为。
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (x: { web?: unknown; default?: unknown }) => x.web ?? x.default },
  View: "View", Text: "Text",
  Pressable: (props: PropsWithChildren<{ style?: unknown }>) => createElement("PButton", props,
    typeof props.children === "function" ? (props.children as (x: {}) => never)({ pressed: false }) : props.children),
  StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1 },
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", Modal: "Modal", ScrollView: "ScrollView" }));
vi.mock("../client/Avatar", () => ({ Avatar: "Avatar", TeamLogo: "TeamLogo" }));
vi.mock("../client/native", () => ({ nativeTokens: () => ({}), useHover: () => ({ hovered: false, hoverProps: {} }), withAlpha: (c: string) => c }));
vi.mock("../client/typography", () => ({ ui: (v: number) => v }));
vi.mock("../client/panel/controls", () => ({ Button: "Button", SearchField: "SearchField", Alert: "Alert", useCompact: () => false }));
vi.mock("../client/ui/Menu", () => ({ measureAnchor: async () => anchor }));
vi.mock("../client/ui/Tooltip", () => ({ tooltip: () => ({}) }));
vi.mock("../client/data", () => ({ useBotHost: () => ({ isLocal: true }) }));
vi.mock("../client/panel/AgentSections", () => ({}));
vi.mock("../client/panel/IdentitySection", () => ({}));
vi.mock("../client/panel/KnowledgeSections", () => ({}));
vi.mock("../client/panel/OverviewSections", () => ({}));
vi.mock("../client/panel/RoutinesSection", () => ({}));

const anchor = { x: 10, y: 20, width: 28, height: 28 };
const bot = makeBot({ id: "v65-bot", name: "测试 Bot", cwd: "/fixture" });
let page: ReactTestRenderer | undefined;

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => {
  if (page) await act(async () => page!.unmount());
  page = undefined;
  vi.unstubAllGlobals();
});

const texts = (n: ReactTestInstance) => n.findAllByType("Text" as never).flatMap((node) => node.children.filter((x) => typeof x === "string"));
const byLabel = (label: string) => page!.root.findAllByType("PButton" as never).find((n) => n.props.accessibilityLabel === label);

async function renderTalent(touch: boolean, bots = [bot]) {
  const handlers = { onSelectBot: vi.fn(), onBotMenu: vi.fn(), onStartDirectChat: vi.fn() };
  await act(async () => {
    page = create(createElement(TalentDirectoryView, {
      colors: {} as never, bots, groups: [], selectedBotId: null, compact: false, touch, bottomInset: 0,
      onNewBot: vi.fn(), onNewTeam: vi.fn(), onEditTeam: vi.fn(), onOpenTeamMap: vi.fn(), ...handlers,
    }));
  });
  return handlers;
}

it("AC-D1: 人才库卡片「⋯」打开 Bot 菜单且不触发卡片本身的打开设置", async () => {
  const handlers = await renderTalent(false);
  const kebab = byLabel(t("talent.botMenu", { name: bot.name }))!;
  const card = byLabel(bot.name)!;
  expect(kebab).toBeDefined();
  // RN Web 上嵌套 Pressable 会漏点击：「⋯」必须是卡片点击区的兄弟节点，而不是其子孙。
  expect(card.findAll((node) => node === kebab)).toHaveLength(0);
  await act(async () => { kebab.props.onPress(); });
  expect(handlers.onBotMenu).toHaveBeenCalledExactlyOnceWith(bot, anchor);
  expect(handlers.onSelectBot).not.toHaveBeenCalled();
  await act(async () => { card.props.onPress(); });
  expect(handlers.onSelectBot).toHaveBeenCalledExactlyOnceWith(bot);
});

it.each([[false, 0, "none"], [true, 1, "auto"]] as const)("AC-D1: touch=%s 时「⋯」可见性 opacity=%s", async (touch, opacity, pointerEvents) => {
  await renderTalent(touch);
  let wrapper = byLabel(t("talent.botMenu", { name: bot.name }))!.parent!;
  while (wrapper.type !== ("View" as never)) wrapper = wrapper.parent!;
  expect(wrapper.props.style.opacity).toBe(opacity);
  expect(wrapper.props.pointerEvents).toBe(pointerEvents);
});

const kebabWrapper = (name: string) => {
  let wrapper = byLabel(t("talent.botMenu", { name }))!.parent!;
  while (wrapper.type !== ("View" as never)) wrapper = wrapper.parent!;
  return wrapper;
};

it("v6.5 P2-1: 键盘焦点落在卡片内（卡片本身/「⋯」/私聊）时「⋯」可见，失焦后隐藏", async () => {
  await renderTalent(false);
  expect(kebabWrapper(bot.name).props.style.opacity).toBe(0);
  for (const label of [bot.name, t("talent.botMenu", { name: bot.name }), "私聊", "Message"]) {
    const target = byLabel(label);
    if (!target) continue;
    await act(async () => { target.props.onFocus(); });
    expect(kebabWrapper(bot.name).props.style.opacity).toBe(1);
    expect(kebabWrapper(bot.name).props.pointerEvents).toBe("auto");
    await act(async () => { target.props.onBlur(); });
    expect(kebabWrapper(bot.name).props.style.opacity).toBe(0);
  }
});

it("v6.5 P1-1: 已归档 Bot 收在底部「已归档（N）」分区，默认收起；展开后卡片带「已归档」标识且「⋯」可打开菜单", async () => {
  const archived = makeBot({ id: "v65-archived", name: "归档 Bot", cwd: "/fixture", archived: true });
  const handlers = await renderTalent(false, [bot, archived]);
  const header = page!.root.findAllByType("PButton" as never).find((n) => n.props.accessibilityState?.expanded !== undefined)!;
  expect(texts(page!.root)).toContain(t("talent.archivedSection", { count: 1 }));
  expect(header.props.accessibilityState).toEqual({ expanded: false });
  expect(byLabel(archived.name)).toBeUndefined();
  expect(texts(page!.root)).not.toContain(t("talent.archivedBadge"));

  await act(async () => { header.props.onPress(); });
  expect(texts(page!.root)).toContain(t("talent.archivedBadge"));
  expect(byLabel(archived.name)).toBeDefined();
  await act(async () => { byLabel(t("talent.botMenu", { name: archived.name }))!.props.onFocus(); });
  await act(async () => { byLabel(t("talent.botMenu", { name: archived.name }))!.props.onPress(); });
  expect(handlers.onBotMenu).toHaveBeenCalledExactlyOnceWith(archived, anchor);
  // 未归档 Bot 不带标识，归档区计数随 Bot 列表更新。
  expect(texts(page!.root).filter((text) => text === t("talent.archivedBadge"))).toHaveLength(1);
});

it("v6.5 修复 P2-6: 「已归档（N）」折叠按钮输出 aria-expanded，随展开收起切换", async () => {
  const archived = makeBot({ id: "v65-archived-aria", name: "归档 Aria", cwd: "/fixture", archived: true });
  await renderTalent(false, [bot, archived]);
  const toggle = () => page!.root.findAll((n) => n.props.testID === "talent-archived-toggle" && n.type === ("PButton" as never))[0]!;
  expect(toggle().props["aria-expanded"]).toBe(false);
  await act(async () => { toggle().props.onPress(); });
  expect(toggle().props["aria-expanded"]).toBe(true);
  await act(async () => { toggle().props.onPress(); });
  expect(toggle().props["aria-expanded"]).toBe(false);
});

it("v6.5 P1-1: 没有已归档 Bot 时不渲染归档分区", async () => {
  await renderTalent(false);
  expect(texts(page!.root).some((text) => /^(Archived \(|已归档（)/.test(text))).toBe(false);
  expect(page!.root.findAllByType("PButton" as never).some((n) => n.props.accessibilityState?.expanded !== undefined)).toBe(false);
});

async function renderPanel(extra: { onDelete?: () => Promise<void>; onToggleArchive?: () => void; archived?: boolean }) {
  await act(async () => {
    page = create(createElement(BotPanel, {
      colors: {} as never, bot: { ...bot, archived: extra.archived ?? false }, localHost: { id: "local", label: "local" }, history: [],
      library: { skills: [], mcpServers: [] } as never, groups: [], onPatch: vi.fn(), flush: async () => {}, onRestore: vi.fn(), onSetup: vi.fn(),
      onOpenChat: vi.fn(), section: null, onSection: vi.fn(), onClose: vi.fn(), bottomInset: 0,
      onDelete: extra.onDelete, onToggleArchive: extra.onToggleArchive,
    }));
  });
}

it("AC-D2: 设置面板最底部的「危险操作」区提供归档与删除，并调用容器回调", async () => {
  let finish!: () => void;
  const onDelete = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const onToggleArchive = vi.fn();
  await renderPanel({ onDelete, onToggleArchive });
  const scroll = page!.root.findByType("ScrollView" as never);
  const all = texts(scroll);
  expect(all.at(-3)).toBe(t("panel.dangerZone"));
  expect(all.slice(-2)).toEqual([t("menu.archiveBot"), t("menu.deleteBot")]);

  await act(async () => { byLabel(t("menu.archiveBot"))!.props.onPress(); });
  expect(onToggleArchive).toHaveBeenCalledTimes(1);

  await act(async () => { byLabel(t("menu.deleteBot"))!.props.onPress(); });
  expect(onDelete).toHaveBeenCalledTimes(1);
  // 删除进行中按钮禁用，防止重复触发；结束（如取消确认）后恢复。
  const pending = byLabel(t("common.deleting"))!;
  expect(pending.props.disabled).toBe(true);
  await act(async () => { finish(); });
  expect(byLabel(t("menu.deleteBot"))!.props.disabled).toBe(false);
});

it("AC-D2: 已归档 Bot 显示「取消归档」；未传回调时不渲染危险操作区", async () => {
  await renderPanel({ onDelete: async () => {}, onToggleArchive: vi.fn(), archived: true });
  expect(byLabel(t("menu.unarchiveBot"))).toBeDefined();
  await act(async () => page!.unmount());
  await renderPanel({});
  expect(texts(page!.root)).not.toContain(t("panel.dangerZone"));
});
