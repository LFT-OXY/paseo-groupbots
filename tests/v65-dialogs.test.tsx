import { createElement, type PropsWithChildren } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, BotGroup, Library, Preset } from "../shared/bot";
import { DEFAULT_BOT_DEFAULTS, EMPTY_LIBRARY } from "../shared/bot";
import { saveTeam } from "../shared/groups";
import { BOT_TEMPLATES } from "../shared/templates";
import { makeBot } from "./helpers";

// v6.5 AC-G3：新建 Bot / 团队宽浮层的草稿组装、成员规则、宽窄切换与浮层 Esc / 遮罩 / 焦点行为。

const state = vi.hoisted(() => ({
  confirm: vi.fn(async (_input?: unknown) => true),
  listeners: [] as ((event: { key: string; shiftKey?: boolean; preventDefault(): void; stopPropagation(): void }) => void)[],
  focused: [] as string[],
  active: null as unknown,
}));

vi.mock("react-native", () => {
  class Value {
    value: number;
    constructor(value: number) { this.value = value; }
    setValue(value: number) { this.value = value; }
    interpolate(config: unknown) { return { config }; }
  }
  return {
    Platform: { OS: "web", select: (x: { web?: unknown; default?: unknown }) => x.web ?? x.default },
    AccessibilityInfo: { isReduceMotionEnabled: async () => false, addEventListener: () => ({ remove() {} }) },
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: (props: PropsWithChildren<{ style?: unknown }>) => createElement("PButton", props, typeof props.children === "function" ? (props.children as (x: {}) => never)({ pressed: false }) : props.children),
    Easing: { bezier: () => "bezier" },
    Animated: { View: "AnimatedView", Value, timing: (value: Value, config: { toValue: number }) => ({ start: () => value.setValue(config.toValue) }) },
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", ScrollView: "ScrollView", TextInput: "TextInput", useToast: () => ({ show: vi.fn(), error: vi.fn() }) }));
vi.mock("../client/Avatar", () => ({ Avatar: "Avatar", TeamLogo: "TeamLogo" }));
vi.mock("../client/typography", () => ({ ui: (v: number) => v, code: () => 12 }));
vi.mock("../client/theme", () => ({ fieldStateStyle: () => ({}) }));
vi.mock("../client/web", () => ({ canPickFiles: true }));
vi.mock("../client/panel/picture", async (importOriginal) => ({ IMAGE_URL: (await importOriginal<typeof import("../client/panel/picture")>()).IMAGE_URL, pickPicture: async () => null }));
vi.mock("../client/navigation", () => ({ useOpenLibrary: () => vi.fn() }));
vi.mock("../client/chat/ScrollToBottomButton", () => ({ isReducedMotion: () => false }));
vi.mock("../client/panel/controls", () => ({
  Button: (props: { label: string }) => createElement("Button", props),
  SearchField: (props: object) => createElement("SearchField", props),
  Switch: (props: object) => createElement("Switch", props),
  CardNote: "CardNote", PressableRow: "PressableRow", RowText: "RowText", SectionLink: "SectionLink",
}));
vi.mock("../client/ui/Menu", () => ({ useMenu: () => ({ open: vi.fn(), close: vi.fn() }), measureAnchor: async () => null }));
vi.mock("../client/native", () => ({
  MONO_FONT: "mono", MONO_PROPS: {},
  confirmDialog: (input: unknown) => state.confirm(input),
  errorText: (e: unknown) => String(e),
  nativeTokens: () => ({ dark: false, borderAccent: "#ccc", surface3: "#ddd", statusDotWarning: "orange" }),
  useHover: () => ({ hovered: false, hoverProps: {} }),
  withAlpha: (c: string) => c,
}));
vi.mock("../client/data", () => ({
  useBotHost: () => ({ isLocal: true }),
  useProviders: () => ({
    data: [
      { provider: "claude", label: "Claude", status: "ready", modes: [{ id: "plan", label: "Plan" }], models: [{ id: "sonnet", label: "Sonnet 5.5", thinkingOptions: [{ id: "high", label: "High" }] }, { id: "haiku", label: "Haiku 5.5", thinkingOptions: [] }] },
      { provider: "opencode", label: "OpenCode", status: "unavailable", models: [] },
    ],
  }),
}));
vi.mock("../client/library/apps", () => ({
  useAppsStatus: () => ({ data: { configured: true } }),
  useAppsAccounts: () => ({ data: { accounts: [] } }),
  useAppsCatalog: () => ({ data: { apps: [] } }),
  connectedApps: () => [{ slug: "github", name: "GitHub", status: "connected" }],
}));

import { NewBotDialog } from "../client/NewBotDialog";
import { botFromDraft, canCreateDraft, capabilityCount, defaultsFromDraft, draftChanged, draftFromOrigin, joinTeam } from "../client/new-bot-draft";
import { modelDisplayName } from "../client/model-label";
import { matchesMember, memberOrder, otherTeam, setLead, toggleMember } from "../client/teams/team-sheet-model";
import { TeamSheet } from "../client/teams/TeamSheet";
import { wideSheetFrame } from "../client/ui/WideSheet";
import { t } from "../client/i18n";
import { BOT_SCREENS, libraryScreen, parentScreen, screenTitle } from "../client/screen-navigation";
import { translate } from "../shared/i18n";

const now = "2026-12-05T00:00:00.000Z";
const library: Library = {
  ...EMPTY_LIBRARY,
  skills: [
    { id: "pdf", description: "PDF", source: "", enabled: true, reviewedSha: "abc", createdAt: now, updatedAt: now },
    { id: "xlsx", description: "", source: "", enabled: true, reviewedSha: null, createdAt: now, updatedAt: now },
    { id: "old", description: "", source: "", enabled: false, createdAt: now, updatedAt: now },
  ],
  mcpServers: [
    { id: "m1", name: "context7", description: "docs", enabled: true, config: { type: "http", url: "https://x", headers: {} }, tools: [], checkedAt: now, checkError: null, createdAt: now, updatedAt: now },
    { id: "m2", name: "off", description: "", enabled: false, config: { type: "http", url: "https://y", headers: {} }, tools: null, checkedAt: null, checkError: null, createdAt: now, updatedAt: now },
  ],
};
const preset: Preset = { id: "pr-1", name: "评审官", title: "代码评审", description: "看 PR", avatar: { seed: "p", palette: 2, shape: "rounded", imageUrl: null }, soul: "严格", playbooks: [], skillIds: ["pdf", "xlsx"], createdAt: now };
const defaults = { ...DEFAULT_BOT_DEFAULTS, provider: "claude", model: "sonnet", modeId: "plan", thinkingOptionId: "high", contactBots: "allow" as const };
const input = { defaults, library, templates: BOT_TEMPLATES, presets: [preset], seed: "s1" };
const bots: Bot[] = [makeBot({ id: "a", name: "Alpha", title: "前端" }), makeBot({ id: "b", name: "Beta" }), makeBot({ id: "c", name: "Gamma" }), makeBot({ id: "z", name: "Zed", archived: true })];
const team = (id: string, name: string, leadId: string | null, memberIds: string[]): BotGroup => ({ id, name, leadId, memberIds, instructions: "", logo: null, createdAt: now, updatedAt: now }) as BotGroup;

describe("v6.5 新建 Bot 草稿组装", () => {
  it("自定义起点：身份为空，模型与联系其他 Bot 沿用上次设置，不能直接创建", () => {
    const draft = draftFromOrigin({ kind: "custom" }, input);
    expect(draft).toMatchObject({ name: "", title: "", description: "", soul: "", provider: "claude", model: "sonnet", modeId: "plan", thinkingOptionId: "high", contactBots: "allow", teamId: null, skillIds: [] });
    expect(draft.avatar.seed).toBe("s1");
    expect(canCreateDraft(draft)).toBe(false);
    expect(canCreateDraft({ ...draft, name: "  " })).toBe(false);
    expect(canCreateDraft({ ...draft, name: "X" })).toBe(true);
  });
  it("模板起点：带入名称、角色、描述、指令与头像；模板文案可按语言替换", () => {
    const draft = draftFromOrigin({ kind: "template", id: "research" }, { ...input, templateCopy: () => ({ title: "调研员", description: "检索资料" }) });
    expect(draft).toMatchObject({ origin: { kind: "template", id: "research" }, name: "Scout", title: "调研员", description: "检索资料", avatar: { seed: "research-5" } });
    expect(draft.soul).toContain("research");
  });
  it("预设起点：带入身份与指令，只保留当前可用的 Skill；模型仍沿用上次设置（预设结构不含模型）", () => {
    const draft = draftFromOrigin({ kind: "preset", id: "pr-1" }, input);
    expect(draft).toMatchObject({ name: "评审官", title: "代码评审", soul: "严格", skillIds: ["pdf"], provider: "claude", model: "sonnet", avatar: { palette: 2, shape: "rounded" } });
  });
  it("默认服务商为自动时，不带入只对旧服务商有效的模型、模式、思考强度", () => {
    const draft = draftFromOrigin({ kind: "custom" }, { ...input, defaults: { ...defaults, provider: "" } });
    expect(draft).toMatchObject({ provider: "", model: null, modeId: null, thinkingOptionId: null });
  });
  it("改动检测、能力计数只数可用项", () => {
    const base = draftFromOrigin({ kind: "custom" }, input);
    expect(draftChanged(base, base)).toBe(false);
    expect(draftChanged({ ...base, origin: { kind: "template", id: "ops" } }, base)).toBe(false);
    expect(draftChanged({ ...base, mcpServerIds: ["m1"] }, base)).toBe(true);
    expect(capabilityCount({ skillIds: ["pdf", "xlsx"], mcpServerIds: ["m1", "m2"], apps: ["github"] }, library)).toBe(3);
  });
  it("创建：能力、指令、模型一次写入 Bot；默认值写回；加入团队不改负责人", () => {
    const draft = { ...draftFromOrigin({ kind: "custom" }, input), name: "  Scout  ", title: "调研", soul: "先给结论", skillIds: ["pdf"], mcpServerIds: ["m1"], apps: ["github"], contactBots: "off" as const, teamId: "t1" };
    const bot = botFromDraft(draft, "codex");
    expect(bot).toMatchObject({ name: "Scout", title: "调研", soul: "先给结论", provider: "claude", model: "sonnet", modeId: "plan", thinkingOptionId: "high", skillIds: ["pdf"], mcpServerIds: ["m1"], apps: ["github"], contactBots: "off" });
    expect(botFromDraft({ ...draft, provider: "" }, "codex")).toMatchObject({ provider: "codex", model: null, modeId: null });
    expect(defaultsFromDraft(draft)).toEqual({ provider: "claude", model: "sonnet", modeId: "plan", thinkingOptionId: "high", contactBots: "off" });
    const groups = joinTeam([team("t1", "研发", "a", ["a", "b"]), team("t2", "产品", null, [])], "t1", bot.id, now);
    expect(groups[0]).toMatchObject({ leadId: "a", memberIds: ["a", "b", bot.id] });
    expect(groups[1]!.memberIds).toEqual([]);
    expect(joinTeam(groups, null, "x", now)).toEqual(groups);
  });
});

describe("v6.5 团队弹窗成员与负责人规则", () => {
  const groups = [team("t1", "研发", "a", ["a"]), team("t2", "产品", null, ["c"])];
  it("取消勾选负责人会清空负责人；设负责人会顺带勾上", () => {
    expect(toggleMember({ memberIds: ["a", "b"], leadId: "a" }, "a", false)).toEqual({ memberIds: ["b"], leadId: null });
    expect(toggleMember({ memberIds: ["a"], leadId: null }, "b", true)).toEqual({ memberIds: ["a", "b"], leadId: null });
    expect(setLead({ memberIds: ["a"], leadId: null }, "b")).toEqual({ memberIds: ["a", "b"], leadId: "b" });
    expect(setLead({ memberIds: ["a"], leadId: "a" }, null)).toEqual({ memberIds: ["a"], leadId: null });
  });
  it("「将从 X 移出」：只提示其他团队；保存后 Bot 从原团队移出、原团队负责人被拿走时清空", () => {
    expect(otherTeam("c", groups, "t1")?.name).toBe("产品");
    expect(otherTeam("a", groups, "t1")).toBeNull();
    const saved = saveTeam(groups, "t2", { name: "产品", logo: null, leadId: "a", memberIds: ["a", "c"], instructions: "" }, "new", now);
    expect(saved.find((g) => g.id === "t1")).toMatchObject({ leadId: null, memberIds: [] });
    expect(saved.find((g) => g.id === "t2")).toMatchObject({ leadId: "a", memberIds: ["a", "c"] });
  });
  it("列表排序：负责人、已选成员、未加入团队的，其他团队的排最后；归档不出现；可搜索", () => {
    const order = memberOrder(bots, groups, { memberIds: ["b"], leadId: null }, null);
    expect(order.map((b) => b.id)).toEqual(["b", "a", "c"]);
    const edit = memberOrder(bots, groups, { memberIds: ["a"], leadId: "a" }, "t1");
    expect(edit.map((b) => b.id)).toEqual(["a", "b", "c"]);
    expect(matchesMember(bots[0]!, "前端")).toBe(true);
    expect(matchesMember(bots[1]!, "前端")).toBe(false);
  });
});

describe("v6.5 宽浮层尺寸与模型显示名", () => {
  it("宽度 880～960 且不超出插件区域；窄于 720 铺满并切成窄布局", () => {
    expect(wideSheetFrame({ width: 1280, height: 900 })).toEqual({ narrow: false, width: 920, height: 760 });
    expect(wideSheetFrame({ width: 800, height: 600 })).toEqual({ narrow: false, width: 752, height: 552 });
    expect(wideSheetFrame({ width: 719, height: 800 })).toEqual({ narrow: true, width: 719, height: 800 });
    expect(wideSheetFrame({ width: 390, height: 844 }).narrow).toBe(true);
  });
  it("有 label 显示 label，取不到回退到 ID；没选模型显示服务商名", () => {
    const providers = [{ provider: "claude", label: "Claude", models: [{ id: "sonnet", label: "Sonnet 5.5" }] }];
    expect(modelDisplayName({ provider: "claude", model: "sonnet" }, providers, "默认")).toBe("Sonnet 5.5");
    expect(modelDisplayName({ provider: "claude", model: "gpt-x" }, providers, "默认")).toBe("gpt-x");
    expect(modelDisplayName({ provider: "claude", model: null }, providers, "默认")).toBe("Claude");
    expect(modelDisplayName({ provider: "codex", model: "o5" }, undefined, "默认")).toBe("o5");
    expect(modelDisplayName({ provider: "", model: null }, providers, "默认")).toBe("默认");
  });
});

describe("v6.5 宿主页面标题 i18n", () => {
  it("每个页面标题都有中英文，团队视图在中文下不再显示 Team map", () => {
    const teams = BOT_SCREENS.find((screen) => screen.id === "bot-teams")!;
    expect(translate("zh-CN", teams.titleKey)).toBe("团队视图");
    expect(translate("en", teams.titleKey)).toBe("Team map");
    for (const screen of BOT_SCREENS) expect(translate("zh-CN", screen.titleKey)).not.toBe(screen.titleKey);
  });
});

// ---------------------------------------------------------------- 渲染

let tree: ReactTestRenderer | undefined;
const fields = [{ name: "field-1" }, { name: "field-2" }].map((f) => ({ ...f, offsetParent: {}, getAttribute: () => null, focus: () => { state.focused.push(f.name); state.active = f; } }));
const button = { name: "button", offsetParent: {}, getAttribute: () => null, focus: () => { state.focused.push("button"); state.active = button; } };
const panel = {
  contains: (node: unknown) => [...fields, button].includes(node as never),
  querySelectorAll: (selector: string) => (selector.includes("button") ? [...fields, button] : fields),
  focus() {},
  getAttribute: () => null,
};
const nodeMock = (element: { props: { testID?: string } }) => (element.props.testID === "wide-sheet-panel" ? panel : { scrollTo: vi.fn() });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.confirm = vi.fn(async (_input?: unknown) => true);
  state.listeners = [];
  state.focused = [];
  state.active = null;
  vi.stubGlobal("addEventListener", (_type: string, listener: (typeof state.listeners)[number]) => state.listeners.push(listener));
  vi.stubGlobal("removeEventListener", (_type: string, listener: (typeof state.listeners)[number]) => { state.listeners = state.listeners.filter((l) => l !== listener); });
  vi.stubGlobal("document", { get activeElement() { return state.active; }, querySelectorAll: () => [] });
});
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const host = (id: string) => tree!.root.findAll((n) => n.props.testID === id && typeof n.type === "string");
const one = (id: string) => host(id)[0]!;
const has = (id: string) => host(id).length > 0;
const allText = (node: ReactTestInstance = tree!.root): string => node.findAllByType("Text" as never).flatMap((n) => n.children.filter((c) => typeof c === "string")).join("|");
const buttonByLabel = (label: string) => tree!.root.findAll((n) => (n.type as unknown) === "Button" && n.props.label === label)[0]!;
const pbByLabel = (label: string) => tree!.root.findAll((n) => (n.type as unknown) === "PButton" && n.props.accessibilityLabel === label)[0]!;
const resize = async (width: number, height = 900) => { await act(async () => tree!.root.findAll((n) => n.props.testID?.endsWith("-sheet") && typeof n.type === "string")[0]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height } } })); };
const press = async (node: ReactTestInstance) => { await act(async () => { await node.props.onPress(); }); };
const key = async (k: string, shiftKey = false) => {
  const event = { key: k, shiftKey, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  await act(async () => { state.listeners.forEach((l) => l(event)); });
  return event;
};

async function renderNewBot(extra: Partial<Parameters<typeof NewBotDialog>[0]> = {}) {
  const handlers = { onClose: vi.fn(), onCreate: vi.fn(async (_draft: unknown) => true), onImport: vi.fn(async () => {}), onDeletePreset: vi.fn(async () => {}) };
  await act(async () => {
    tree = create(createElement(NewBotDialog, { colors: {} as never, presets: [preset], defaults, localHost: { id: "local", label: "Local" } as never, library, groups: [team("t1", "研发", "a", ["a", "b"])], bots, ...handlers, ...extra }), { createNodeMock: nodeMock as never });
  });
  await resize(1280);
  return handlers;
}

describe("v6.5 新建 Bot 弹窗", () => {
  it("宽屏两栏：名称为空不能创建并提示原因；选模板后带入并可创建，草稿带上能力与团队", async () => {
    const h = await renderNewBot();
    expect(has("new-bot-starts") && has("new-bot-config")).toBe(true);
    expect(buttonByLabel(t("newBot.create")).props.disabled).toBe(true);
    expect(allText(one("new-bot-summary"))).toContain(t("newBot.nameRequired"));
    await press(one("start-template-research"));
    expect(one("new-bot-name").props.value).toBe("Scout");
    expect(allText(one("new-bot-origin"))).toContain("Scout");
    await press(one("skill-check-pdf"));
    expect(one("skill-check-xlsx").props.disabled).toBe(true);
    expect(has("library-off-xlsx")).toBe(true);
    await act(async () => one("mcp-row-m1").findByType("Switch" as never).props.onValueChange(true));
    await press(pbByLabel("GitHub"));
    await press(one("team-option-t1"));
    await press(pbByLabel(t("newBot.contactOff")));
    expect(pbByLabel(`${t("newBot.section.caps")} 3`)).toBeDefined();
    expect(allText(one("new-bot-summary"))).toContain(t("newBot.capsSummary", { count: 3 }));
    await press(buttonByLabel(t("newBot.create")));
    expect(h.onCreate).toHaveBeenCalledTimes(1);
    expect(h.onCreate.mock.calls[0]![0]).toMatchObject({ origin: { kind: "template", id: "research" }, name: "Scout", skillIds: ["pdf"], mcpServerIds: ["m1"], apps: ["github"], teamId: "t1", contactBots: "off", provider: "claude", model: "sonnet" });
  });
  it("改过内容再切换起点先确认：取消则保留修改，确认才覆盖", async () => {
    await renderNewBot();
    await act(async () => one("new-bot-name").props.onChangeText("我的 Bot"));
    state.confirm = vi.fn(async (_input?: unknown) => false);
    await press(one("start-preset-pr-1"));
    expect(state.confirm).toHaveBeenCalledTimes(1);
    expect(one("new-bot-name").props.value).toBe("我的 Bot");
    state.confirm = vi.fn(async (_input?: unknown) => true);
    await press(one("start-preset-pr-1"));
    expect(one("new-bot-name").props.value).toBe("评审官");
    // 没改过就切换，不再确认
    state.confirm = vi.fn(async (_input?: unknown) => true);
    await press(one("start-custom"));
    expect(state.confirm).not.toHaveBeenCalled();
    expect(one("new-bot-name").props.value).toBe("");
  });
  it("窗口宽度跨过 720 实时切换：窄屏两步式，第 2 步可返回；再变宽恢复两栏", async () => {
    await renderNewBot();
    await resize(390, 844);
    expect(has("new-bot-config")).toBe(false);
    expect(has("new-bot-starts")).toBe(true);
    await press(one("start-template-ops"));
    expect(has("new-bot-config")).toBe(true);
    expect(has("new-bot-starts")).toBe(false);
    await press(one("new-bot-back"));
    expect(has("new-bot-starts")).toBe(true);
    await resize(1280);
    expect(has("new-bot-starts") && has("new-bot-config")).toBe(true);
  });
  it("导入 JSON 与预设删除仍可用", async () => {
    const h = await renderNewBot();
    await press(one("presets-manage"));
    await press(one("preset-delete-pr-1"));
    expect(h.onDeletePreset).toHaveBeenCalledWith(preset);
    await press(one("new-bot-import"));
    await act(async () => one("new-bot-json").props.onChangeText('{"format":"paseo-bots"}'));
    await press(buttonByLabel(t("common.import")));
    expect(h.onImport).toHaveBeenCalledWith('{"format":"paseo-bots"}');
  });
});

describe("v6.5 宽浮层：Esc、遮罩、焦点", () => {
  it("没有修改时 Esc / 点遮罩直接关闭", async () => {
    const h = await renderNewBot();
    const event = await key("Escape");
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(h.onClose).toHaveBeenCalledTimes(1);
    await press(one("wide-sheet-scrim"));
    expect(h.onClose).toHaveBeenCalledTimes(2);
    expect(state.confirm).not.toHaveBeenCalled();
  });
  it("有未保存修改时先确认，取消则不关", async () => {
    const h = await renderNewBot();
    await act(async () => one("new-bot-name").props.onChangeText("x"));
    state.confirm = vi.fn(async (_input?: unknown) => false);
    await key("Escape");
    await press(one("wide-sheet-scrim"));
    expect(state.confirm).toHaveBeenCalledTimes(2);
    expect(h.onClose).not.toHaveBeenCalled();
    state.confirm = vi.fn(async (_input?: unknown) => true);
    await press(one("wide-sheet-close"));
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });
  it("打开后首个输入框自动聚焦；Tab 在首尾循环，焦点不出浮层", async () => {
    await renderNewBot();
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(state.focused[0]).toBe("field-1");
    state.active = button;
    const forward = await key("Tab");
    expect(forward.preventDefault).toHaveBeenCalled();
    expect(state.focused.at(-1)).toBe("field-1");
    const back = await key("Tab", true);
    expect(back.preventDefault).toHaveBeenCalled();
    expect(state.focused.at(-1)).toBe("button");
    state.active = fields[0];
    const middle = await key("Tab");
    expect(middle.preventDefault).not.toHaveBeenCalled();
    state.active = { outside: true };
    await key("Tab");
    expect(state.focused.at(-1)).toBe("field-1");
  });
});

describe("v6.5 团队弹窗", () => {
  const groups = [team("t1", "研发", "a", ["a"]), team("t2", "产品", null, ["c"])];
  async function renderTeam(group: BotGroup | null, onDelete?: () => void) {
    const handlers = { onClose: vi.fn(), onSave: vi.fn() };
    await act(async () => {
      tree = create(createElement(TeamSheet, { colors: {} as never, group, groups, bots, onDelete, ...handlers }), { createNodeMock: nodeMock as never });
    });
    await resize(1280);
    return handlers;
  }
  it("新建：负责人空槽；勾选别的团队的 Bot 时提示「将从 X 移出」；设负责人后保存", async () => {
    const h = await renderTeam(null);
    expect(has("team-sheet-columns")).toBe(true);
    expect(has("team-lead-empty")).toBe(true);
    expect(has("team-delete")).toBe(false);
    expect(buttonByLabel(t("teamSheet.create")).props.disabled).toBe(true);
    expect(allText(one("team-member-note-c"))).toBe(t("teamSheet.onTeam", { team: "产品" }));
    await press(one("team-member-toggle-c"));
    expect(allText(one("team-member-note-c"))).toBe(t("teamSheet.willMove", { team: "产品" }));
    await press(one("team-member-toggle-b"));
    await press(one("team-member-setlead-b"));
    expect(has("team-lead-card")).toBe(true);
    expect(has("team-member-lead-b")).toBe(true);
    await act(async () => one("team-name").props.onChangeText("增长组"));
    await press(buttonByLabel(t("teamSheet.create")));
    expect(h.onSave).toHaveBeenCalledWith(expect.objectContaining({ name: "增长组", leadId: "b", memberIds: ["c", "b"] }));
  });
  it("编辑：底部左侧删除团队；取消勾选负责人后负责人清空；搜索过滤", async () => {
    const onDelete = vi.fn();
    const h = await renderTeam(groups[0]!, onDelete);
    expect(has("team-lead-card")).toBe(true);
    await press(one("team-delete"));
    expect(onDelete).toHaveBeenCalled();
    await press(one("team-member-toggle-a"));
    expect(has("team-lead-empty")).toBe(true);
    await act(async () => tree!.root.findByType("SearchField" as never).props.onChangeText("Gam"));
    expect(has("team-member-a")).toBe(false);
    expect(has("team-member-c")).toBe(true);
    await press(buttonByLabel(t("teamSheet.save")));
    expect(h.onSave).toHaveBeenCalledWith(expect.objectContaining({ leadId: null, memberIds: [] }));
  });
  it("窄屏单列，宽度变化实时切换", async () => {
    await renderTeam(null);
    await resize(390, 844);
    expect(has("team-sheet-single")).toBe(true);
    expect(has("team-sheet-columns")).toBe(false);
    await resize(1024);
    expect(has("team-sheet-columns")).toBe(true);
  });
});

// ---------------------------------------------------------------- v6.5 QA 首轮问题修复

const checkedNav = () => tree!.root.findAll((n) => (n.type as unknown) === "PButton" && n.props.accessibilityRole === "radio" && n.props["aria-checked"] === true)[0]?.props.accessibilityLabel;

describe("v6.5 修复：新建 Bot 弹窗", () => {
  it("P2-3 换步骤、宽窄切换（配置区重挂载）后导航高亮重置为「身份」", async () => {
    await renderNewBot();
    await press(one("start-template-ops"));
    await press(pbByLabel(t("newBot.section.caps")));
    expect(checkedNav()).toBe(t("newBot.section.caps"));
    await resize(390, 844);
    expect(has("new-bot-config")).toBe(true);
    expect(checkedNav()).toBe(t("newBot.section.identity"));
    await press(pbByLabel(t("newBot.section.team")));
    expect(checkedNav()).toBe(t("newBot.section.team"));
    await press(one("new-bot-back"));
    await press(one("start-template-ops"));
    expect(checkedNav()).toBe(t("newBot.section.identity"));
    await press(pbByLabel(t("newBot.section.model")));
    await resize(1280);
    expect(checkedNav()).toBe(t("newBot.section.identity"));
  });
  it("P2-4 宽屏已填内容后变窄：直接停在第 2 步，不退回起点列表；没改过则照常从第 1 步开始", async () => {
    await renderNewBot();
    await act(async () => one("new-bot-name").props.onChangeText("草稿 Bot"));
    await resize(390, 844);
    expect(has("new-bot-config")).toBe(true);
    expect(has("new-bot-starts")).toBe(false);
    expect(one("new-bot-name").props.value).toBe("草稿 Bot");
    await act(async () => tree!.unmount());
    tree = undefined;
    await renderNewBot();
    await resize(390, 844);
    expect(has("new-bot-starts")).toBe(true);
    expect(has("new-bot-config")).toBe(false);
  });
  it("第 10 项：窄屏第 2 步右上角有关闭按钮；有未保存修改时先确认，取消不关、确认才关", async () => {
    const h = await renderNewBot();
    await resize(390, 844);
    expect(has("wide-sheet-close")).toBe(true);
    await press(one("start-template-ops"));
    expect(has("new-bot-back") && has("wide-sheet-close")).toBe(true);
    await act(async () => one("new-bot-name").props.onChangeText("改过"));
    state.confirm = vi.fn(async (_input?: unknown) => false);
    await press(one("wide-sheet-close"));
    expect(state.confirm).toHaveBeenCalledTimes(1);
    expect(h.onClose).not.toHaveBeenCalled();
    state.confirm = vi.fn(async (_input?: unknown) => true);
    await press(one("wide-sheet-close"));
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });
  it("P2-7 保存失败：弹窗不关、显示错误、草稿保留；改动后错误消失，重试成功", async () => {
    const onCreate = vi.fn(async (_draft: unknown) => false);
    const h = await renderNewBot({ onCreate });
    await press(one("start-template-research"));
    await act(async () => one("new-bot-name").props.onChangeText("Scout 2"));
    await press(buttonByLabel(t("newBot.create")));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(h.onClose).not.toHaveBeenCalled();
    expect(allText(one("new-bot-summary"))).toContain(t("newBot.createFailed"));
    expect(one("new-bot-name").props.value).toBe("Scout 2");
    onCreate.mockImplementationOnce(async () => { throw new Error("磁盘已满"); });
    await press(buttonByLabel(t("newBot.create")));
    expect(allText(one("new-bot-summary"))).toContain("磁盘已满");
    await act(async () => one("new-bot-name").props.onChangeText("Scout 3"));
    expect(allText(one("new-bot-summary"))).not.toContain("磁盘已满");
    onCreate.mockImplementationOnce(async () => true);
    await press(buttonByLabel(t("newBot.create")));
    expect(onCreate.mock.calls.at(-1)![0]).toMatchObject({ name: "Scout 3" });
    expect(allText(one("new-bot-summary"))).not.toContain(t("newBot.createFailed"));
  });
  it("P2-7 保存进行中按钮置灰，连点不会重复创建", async () => {
    let finish: (ok: boolean) => void = () => {};
    const onCreate = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    await renderNewBot({ onCreate });
    await press(one("start-template-research"));
    await act(async () => { buttonByLabel(t("newBot.create")).props.onPress(); });
    expect(buttonByLabel(t("newBot.creating")).props.disabled).toBe(true);
    await act(async () => { buttonByLabel(t("newBot.creating")).props.onPress(); });
    expect(onCreate).toHaveBeenCalledTimes(1);
    await act(async () => { finish(true); });
    expect(buttonByLabel(t("newBot.create")).props.disabled).toBe(false);
  });
  it("P2-6 浮层输入框外层的悬停容器不进 Tab 顺序（tabIndex=-1），输入框本身保留可访问名", async () => {
    await renderNewBot();
    const input = one("new-bot-name");
    const wrapper = input.parent!;
    expect((wrapper.type as unknown)).toBe("PButton");
    expect(wrapper.props.tabIndex).toBe(-1);
    expect(wrapper.props.accessible).toBe(false);
    expect(input.props.accessibilityLabel).toBeTruthy();
  });
});

describe("v6.5 修复第 9 项：团队 Logo「填写图片地址」", () => {
  const groups = [team("t1", "研发", "a", ["a"])];
  async function renderTeam(group: BotGroup | null) {
    const handlers = { onClose: vi.fn(), onSave: vi.fn() };
    await act(async () => {
      tree = create(createElement(TeamSheet, { colors: {} as never, group, groups, bots, ...handlers }), { createNodeMock: nodeMock as never });
    });
    await resize(1280);
    return handlers;
  }
  it("默认收起为「上传」旁的链接；展开后填合法地址写入 Logo，非法地址只提示不写入，清空则移除", async () => {
    const h = await renderTeam(null);
    expect(has("team-logo-url")).toBe(false);
    await press(one("team-logo-url-toggle"));
    expect(has("team-logo-url-toggle")).toBe(false);
    expect(one("team-logo-url").props.placeholder).toBe("https://example.com/logo.png");
    await act(async () => one("team-name").props.onChangeText("增长组"));
    await act(async () => one("team-logo-url").props.onChangeText("not-a-url"));
    expect(has("team-logo-url-error")).toBe(true);
    await press(buttonByLabel(t("teamSheet.create")));
    expect(h.onSave.mock.calls[0]![0].logo.imageUrl).toBeNull();
    await act(async () => one("team-logo-url").props.onChangeText(" https://cdn.example.com/a.png "));
    expect(has("team-logo-url-error")).toBe(false);
    await press(buttonByLabel(t("teamSheet.create")));
    expect(h.onSave.mock.calls[1]![0].logo.imageUrl).toBe("https://cdn.example.com/a.png");
    // 填了地址后出现「移除图片」，点它地址框同步清空。
    await press(tree!.root.findAll((n) => n.props.label === t("teamSheet.removePicture"))[0]!);
    expect(one("team-logo-url").props.value).toBe("");
    await press(buttonByLabel(t("teamSheet.create")));
    expect(h.onSave.mock.calls[2]![0].logo.imageUrl).toBeNull();
  });
  it("编辑已有链接 Logo 的团队：地址框默认展开并带出原地址；上传的图片（data:）只显示移除，不显示地址框", async () => {
    await renderTeam({ ...team("t9", "设计", null, []), logo: { seed: "s", palette: null, imageUrl: "https://x.example/logo.png" } } as BotGroup);
    expect(one("team-logo-url").props.value).toBe("https://x.example/logo.png");
    await act(async () => tree!.unmount());
    tree = undefined;
    await renderTeam({ ...team("t8", "上传", null, []), logo: { seed: "s", palette: null, imageUrl: "data:image/png;base64,AAA" } } as BotGroup);
    expect(has("team-logo-url")).toBe(false);
    expect(has("team-logo-url-toggle")).toBe(false);
  });
});

describe("v6.5 修复 P2-2：路由参数不再带写死的英文标题", () => {
  const zh = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("zh-CN", key, vars);
  const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("en", key, vars);
  it("Bot 设置页标题 = Bot 名称 + 设置，跟随当前语言；没名称时回退 titleKey", () => {
    expect(screenTitle("bot-settings", { botId: "a", botName: "Alpha" }, zh)).toBe("Alpha 设置");
    expect(screenTitle("bot-settings", { botId: "a", botName: "Alpha" }, en)).toBe("Alpha settings");
    expect(screenTitle("bot-settings", { botId: "a" }, zh)).toBe("Bot 设置");
    expect(screenTitle("bot-chat", { botId: "a" }, zh)).toBe("会话");
    expect(screenTitle("bot-chat", { botId: "a", title: "Alpha" }, zh)).toBe("Alpha");
  });
  it("返回设置页、技能库条目的路由不带英文 title；「已连接应用」按语言显示", () => {
    const parent = parentScreen("bot-section", { botId: "a", botName: "Alpha", section: "skills" })!;
    expect(parent.target.params).toEqual({ botId: "a", botName: "Alpha" });
    expect(screenTitle("bot-settings", parent.target.params!, zh)).toBe("Alpha 设置");
    const apps = libraryScreen({ kind: "apps" });
    expect(apps.params).toEqual({ kind: "apps" });
    expect(screenTitle("bot-library-item", apps.params!, zh)).toBe("已连接应用");
    expect(screenTitle("bot-library-item", apps.params!, en)).toBe("Connected apps");
    expect(libraryScreen({ kind: "skill", id: "pdf" }).params).toEqual({ kind: "skill", itemId: "pdf", title: "pdf" });
  });
});

