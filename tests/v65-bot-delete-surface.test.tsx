import { createElement, useSyncExternalStore, type ComponentProps, type PropsWithChildren } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BotsSurface } from "../client/BotsSurface";
import { BotListUiSchema, type BotGroup, type BotSettingsValues } from "../shared/bot";
import { t } from "../client/i18n";
import type { MenuEntry } from "../client/ui/Menu";
import { deviceStorage, type DeviceStorageValues } from "../shared/device-storage";
import { makeBot } from "./helpers";
import { GroupRoomSnapshotSchema, toGroupRoomSummary, type GroupRoomSnapshot } from "../shared/group-room";

// v6.5 AC-D1～D5：BotsSurface 层的删除接线（菜单项、二次确认、共用 remove、选中态清理、团队引用）。
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (x: { web?: unknown; default?: unknown }) => x.web ?? x.default },
  AppState: { addEventListener: () => ({ remove() {} }) },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
  useWindowDimensions: () => ({ height: 900, width: 1200 }),
  View: "View", Text: "Text", Pressable: "PButton", ActivityIndicator: "Spinner", StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1 },
  Easing: {}, Animated: { Value: class { interpolate() { return 0; } setValue() {} }, View: "AnimatedView",
    sequence: () => ({}), timing: () => ({}), loop: () => ({ start() {}, stop() {} }) },
}));
vi.mock("@getpaseo/plugin/client", () => ({
  usePaseo: () => api, useHosts: () => [],
  getPaseoClient: () => { throw Error("unexpected host"); },
  useSettings: (contract: unknown) => useSyncExternalStore(subscribe, () => contract === deviceStorage ? device : settings),
  useRpc: (contract: { name: string }) => (input: unknown) => rpc(contract.name, input),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", Modal: "Modal", TextInput: "Input", ScrollView: "ScrollView", useToast: () => toast }));
vi.mock("../client/Avatar", () => ({ AvatarTheme: ({ children }: PropsWithChildren) => children, Avatar: "Avatar" }));
vi.mock("../client/ChatPane", () => ({ ChatPane: "ChatPane" }));
vi.mock("../client/useChat", () => ({ useChat: () => ({}) }));
vi.mock("../client/Markdown", () => ({ MarkdownHostProvider: ({ children }: PropsWithChildren) => children }));
vi.mock("../client/Splash", () => ({ Splash: "Splash" }));
vi.mock("../client/NewBotDefaults", () => ({ NewBotDefaults: "Defaults" }));
vi.mock("../client/library/LibraryView", () => ({}));
vi.mock("../client/panel/BotPanel", () => ({ BotPanel: "BotPanel", botSectionTitle: () => null }));
vi.mock("../client/panel/controls", () => ({ SearchField: "SearchField" }));
vi.mock("../client/teams/TeamMap", () => ({}));
vi.mock("../client/teams/TeamFileDialog", () => ({}));
vi.mock("../client/teams/TeamSheet", () => ({}));
vi.mock("../client/teams/TeamTabs", () => ({ TeamTabsRow: "Tabs" }));
vi.mock("../client/group/GroupChatPane", () => ({ GroupChatPane: "GroupChatPane" }));
vi.mock("../client/group/GroupDialogs", () => ({}));
vi.mock("../client/group/StreamSidebar", () => ({ StreamSidebar: "StreamSidebar" }));
vi.mock("../client/group/TalentDirectoryView", () => ({ TalentDirectoryView: "TalentDirectoryView" }));
vi.mock("../client/ui/Menu", () => ({ useMenu: () => ({ open: menuOpen }), MenuProvider: ({ children }: PropsWithChildren) => children,
  measureAnchor: async () => null, contextMenuProps: () => ({}) }));
vi.mock("../client/ui/Columns", () => ({ ResizeHandle: "ResizeHandle" }));
vi.mock("../client/ui/Tooltip", () => ({ useTooltipTheme() {}, tooltip: () => ({}) }));
vi.mock("../client/web", () => ({ readWebStorage: () => null, hasTouchScreen: () => false, trackSidebarPosition: () => ({ dispose() {}, capture() {} }),
  focusWithRetries: () => () => {}, domNode: () => null, surfaceIsVisible: () => true, listenForImagePaste: () => () => {}, listenForFileDrop: () => () => {} }));
vi.mock("../client/native", () => ({ confirmDialog: (args: unknown) => confirm(args), errorText: String,
  CONTENT_MAX_WIDTH: 800, placeholderColor: () => "gray", nativeTokens: () => ({}), useHover: () => ({ hovered: false, hoverProps: {} }), withAlpha: (c: string) => c }));
vi.mock("../client/keyboard", () => ({ homeIndicatorInset: () => 0, useKeyboardHeight: () => 0 }));
vi.mock("../client/typography", () => ({ ui: (v: number) => v, content: () => 14, useTypeScale: () => 1 }));
vi.mock("../client/useSurfaceVisibility", () => ({ useSurfaceVisibility: () => ({ ref: null, visible: true, isVisible: () => true }) }));

const toast = { show: vi.fn(), error: vi.fn() };
const rpc = vi.fn(async (_name: string, _input: unknown): Promise<unknown> => ({ rooms: [] }));
const confirm = vi.fn(async (_args: unknown) => true);
const menuOpen = vi.fn((_options: { entries: MenuEntry[] }) => {});
const api = { providers: { snapshot: async () => ({ entries: [] }) },
  agents: { subscribe: () => () => {}, list: async () => ({ entries: [], pageInfo: { hasMore: false }, subscription: { release: async () => {} } }) } };
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
let revision = 0, values: BotSettingsValues;
let disk: DeviceStorageValues = { items: {} };
const device = { status: "ready" as const, revision: "0", get values() { return disk; },
  save: async (next: DeviceStorageValues) => { disk = structuredClone(next); return true; }, reload: async () => {} };
let settings: { status: "ready"; values: BotSettingsValues; revision: string; save: typeof save; reload(): Promise<void> };
const save = vi.fn(async (next: BotSettingsValues, expected: string) => {
  if (expected !== settings.revision) return false;
  publish(next); return true;
});
function publish(next: BotSettingsValues) {
  values = next;
  settings = { status: "ready", values, revision: String(++revision), save, reload: async () => {} };
  for (const fn of listeners) fn();
}

const lead = makeBot({ id: "v65-lead", name: "负责人", cwd: "/fixture" });
const member = makeBot({ id: "v65-member", name: "成员", cwd: "/fixture" });
const team: BotGroup = { id: "team-1", name: "团队", memberIds: [lead.id, member.id], leadId: lead.id, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" } as BotGroup;
let page: ReactTestRenderer | undefined, client: QueryClient, serial = 0;

beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  rpc.mockImplementation(async () => ({ rooms: [] }));
  publish({ bots: [lead, member], groups: [team], bookmarks: [], history: [], ui: BotListUiSchema.parse({ workspaceMode: "stream" }) });
});
afterEach(async () => {
  if (page) await act(async () => page!.unmount());
  page = undefined; client.clear(); vi.unstubAllGlobals();
});

type SurfaceProps = ComponentProps<typeof BotsSurface>;
async function mount(params: Record<string, string> = {}, extra: { screen?: SurfaceProps["screen"]; openScreen?: SurfaceProps["openScreen"]; compact?: boolean; host?: string } = {}) {
  const host = extra.host ?? `v65-host-${++serial}`;
  await act(async () => {
    page = create(createElement(QueryClientProvider, { client }, createElement(BotsSurface, {
      theme: { colors: {} as never }, navigation: {} as SurfaceProps["navigation"],
      layout: { platform: "web", compact: extra.compact ?? false }, host: { id: host, label: host }, params,
      ...(extra.screen ? { screen: extra.screen } : {}), ...(extra.openScreen ? { openScreen: extra.openScreen } : {}),
    })));
  });
}
const find = (type: string) => page!.root.findAllByType(type as never);
const panel = () => find("BotPanel")[0];

it("AC-D2/D3/D4 + v6.5 P1-2: 设置面板删除走同一套二次确认；取消不删，确认后清掉选中态与面板、移出团队并回到人才库", async () => {
  await mount({ botId: lead.id, panel: "open" });
  expect(panel()?.props.bot.id).toBe(lead.id);

  confirm.mockResolvedValueOnce(false);
  await act(async () => { await panel()!.props.onDelete(); });
  expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ confirmLabel: t("common.delete"), destructive: true }));
  expect(values.bots.map((bot) => bot.id)).toEqual([lead.id, member.id]);
  expect(panel()).toBeDefined();

  await act(async () => { await panel()!.props.onDelete(); });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(values.bots.map((bot) => bot.id)).toEqual([member.id]);
  // AC-D5：负责人被删后团队保留其余成员，leadId 置空，不留悬空引用。
  expect(values.groups).toEqual([expect.objectContaining({ id: team.id, memberIds: [member.id], leadId: null })]);
  expect(panel()).toBeUndefined();
  expect(find("ChatPane")).toHaveLength(0);
  // P1-2：删除后落到人才库列表，而不是 Splash。
  expect(find("Splash")).toHaveLength(0);
  expect(find("TalentDirectoryView")).toHaveLength(1);
  expect(find("TalentDirectoryView")[0]!.props.selectedBotId).toBeNull();
});

it("AC-D1/D3/D4: 人才库卡片「⋯」复用 Bot 菜单，含删除项；确认后删除且人才库列表立即更新", async () => {
  await mount();
  await act(async () => { find("StreamSidebar")[0]!.props.onOpenTalent(); });
  const talent = () => find("TalentDirectoryView")[0]!;
  // 先选中该 Bot 打开设置，再从卡片菜单删除，验证选中态被清。
  await act(async () => { talent().props.onSelectBot(member); });
  expect(talent().props.selectedBotId).toBe(member.id);
  expect(panel()?.props.bot.id).toBe(member.id);

  await act(async () => { talent().props.onBotMenu(member, { x: 0, y: 0, width: 28, height: 28 }); });
  const entries = menuOpen.mock.calls[0]![0].entries;
  const labels = entries.flatMap((entry) => ("label" in entry ? [entry.label] : []));
  expect(labels).toEqual(expect.arrayContaining([t("menu.openBotSettings"), t("menu.renameBot"), t("menu.duplicate"), t("menu.saveAsPreset"), t("common.export"), t("menu.archiveBot"), t("menu.deleteBot")]));
  const del = entries.find((entry) => "label" in entry && entry.label === t("menu.deleteBot")) as Extract<MenuEntry, { onSelect: unknown }>;
  expect(del).toMatchObject({ destructive: true });

  confirm.mockResolvedValueOnce(false);
  await act(async () => { await del.onSelect(); });
  expect(values.bots).toHaveLength(2);

  await act(async () => { await del.onSelect(); });
  expect(values.bots.map((bot) => bot.id)).toEqual([lead.id]);
  expect(values.groups).toEqual([expect.objectContaining({ memberIds: [lead.id], leadId: lead.id })]);
  expect(talent().props.bots.map((bot: { id: string }) => bot.id)).toEqual([lead.id]);
  expect(talent().props.selectedBotId).toBeNull();
  expect(panel()).toBeUndefined();
});

// ---------------------------------------------------------------- AC-D5：协作群清理
function room(id: string, name: string, primaryBotId: string, memberIds: string[], extra: Partial<GroupRoomSnapshot> = {}): GroupRoomSnapshot {
  return GroupRoomSnapshotSchema.parse({
    room: { id, name, primaryBotId, members: memberIds.map((botId) => ({ botId, joinedAt: "2026-12-01T00:00:00Z" })), createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" },
    messages: [], threads: [], library: [], ...extra,
  });
}
/** 模拟服务端：list 只返回未归档群；remove-member 与服务端 removeMember 同语义（移出 + 主控转交）。 */
function serveRooms(rooms: GroupRoomSnapshot[], failOn?: string) {
  rpc.mockImplementation(async (name: string, input: unknown) => {
    const { roomId, botId, includeArchived } = (input ?? {}) as { roomId?: string; botId?: string; includeArchived?: boolean };
    const target = rooms.find((entry) => entry.room.id === roomId);
    if (name === "bots.groups.list") return { rooms: rooms.filter((entry) => includeArchived || !entry.room.archivedAt).map((entry) => toGroupRoomSummary(entry.room, entry.messages, entry.threads, entry.library)) };
    if (name === "bots.groups.get") return { snapshot: target ?? null };
    if (name === "bots.groups.remove-member") {
      if (roomId === failOn) throw new Error("网络中断");
      target!.room.members = target!.room.members.filter((entry) => entry.botId !== botId);
      if (target!.room.primaryBotId === botId) target!.room.primaryBotId = target!.room.members[0]?.botId ?? null;
      return { snapshot: target };
    }
    return { rooms: [] };
  });
}
const removeCalls = () => rpc.mock.calls.filter(([name]) => name === "bots.groups.remove-member").map(([, input]) => input);

it("AC-D5 预检：任一群中仍有进行中线程时整体不删，群与 Bot 均不变，并提示停止", async () => {
  const idle = room("room-a", "空闲群", lead.id, [lead.id, member.id]);
  const busy = room("room-b", "忙碌群", member.id, [member.id, lead.id], {
    threads: [{ id: "th-1", roomId: "room-b", targetBotId: lead.id, agentId: "ag-1", requesterBotId: member.id, title: "进行中", brief: "", status: "running", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" }] as never,
  });
  serveRooms([idle, busy]);
  await mount({ botId: lead.id, panel: "open" });
  await act(async () => { await panel()!.props.onDelete(); });
  expect(confirm).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/负责人 正在「忙碌群」中执行任务，请先停止后再删除|负责人 is working in “忙碌群”/));
  expect(removeCalls()).toEqual([]);
  expect(values.bots.map((bot) => bot.id)).toEqual([lead.id, member.id]);
  expect(idle.room.members.map((entry) => entry.botId)).toEqual([lead.id, member.id]);
  expect(idle.room.primaryBotId).toBe(lead.id);

  // 确认框期间才开始的未完成回复同样拦截（确认后复检）。
  busy.threads = [];
  serveRooms([idle, busy]);
  confirm.mockImplementationOnce(async () => {
    busy.messages = [{ id: "m-p", roomId: "room-b", seq: 1, kind: "bot", senderBotId: lead.id, text: "", pending: true, mentions: [], attachments: [], createdAt: "2026-12-01T00:00:00Z" }] as never;
    return true;
  });
  await act(async () => { await panel()!.props.onDelete(); });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledTimes(2);
  expect(removeCalls()).toEqual([]);
  expect(values.bots.map((bot) => bot.id)).toEqual([lead.id, member.id]);
});

it("AC-D5 成功路径：确认文案追加群信息，逐群 removeMember（主控转交），全部成功后删除 Bot；已归档群不动", async () => {
  const primaryRoom = room("room-a", "主控群", lead.id, [lead.id, member.id]);
  const memberRoom = room("room-b", "成员群", member.id, [member.id, lead.id]);
  const archived = room("room-c", "归档群", lead.id, [lead.id, member.id]);
  archived.room.archivedAt = "2026-12-02T00:00:00Z";
  serveRooms([primaryRoom, memberRoom, archived]);
  await mount({ botId: lead.id, panel: "open" });
  await act(async () => { await panel()!.props.onDelete(); });
  const message = (confirm.mock.calls[0]![0] as { message: string }).message;
  expect(message).toMatch(/它目前在 2 个协作群中（其中 1 个群的主控），删除后会自动移出这些群；如果它是主控，会由群内其他成员接任主控。$|It is in 2 group\(s\) \(primary in 1\)/);
  expect(removeCalls()).toEqual([{ roomId: "room-a", botId: lead.id }, { roomId: "room-b", botId: lead.id }]);
  expect(primaryRoom.room.primaryBotId).toBe(member.id);
  expect(primaryRoom.room.members.map((entry) => entry.botId)).toEqual([member.id]);
  expect(memberRoom.room.primaryBotId).toBe(member.id);
  expect(archived.room.members.map((entry) => entry.botId)).toEqual([lead.id, member.id]);
  expect(values.bots.map((bot) => bot.id)).toEqual([member.id]);
  expect(panel()).toBeUndefined();
});

it("AC-D5 不在任何群时确认文案保持原样", async () => {
  serveRooms([room("room-x", "无关群", member.id, [member.id])]);
  await mount({ botId: lead.id, panel: "open" });
  confirm.mockResolvedValueOnce(false);
  await act(async () => { await panel()!.props.onDelete(); });
  const message = (confirm.mock.calls[0]![0] as { message: string }).message;
  expect(message).toMatch(/^(确定删除「负责人」？\n\n其历史会话会保留在宿主机与 Paseo 历史记录中。|Delete "负责人"\?\n\nIts chats stay on the host and remain in Paseo's history\.)$/);
  expect(removeCalls()).toEqual([]);
  expect(values.bots).toHaveLength(2);
});

it("AC-D5 中途移出失败即停：不删除 Bot，提示已移出的群", async () => {
  const first = room("room-a", "第一群", lead.id, [lead.id, member.id]);
  const second = room("room-b", "第二群", member.id, [member.id, lead.id]);
  serveRooms([first, second], "room-b");
  await mount({ botId: lead.id, panel: "open" });
  await act(async () => { await panel()!.props.onDelete(); });
  expect(removeCalls()).toHaveLength(2);
  expect(first.room.members.map((entry) => entry.botId)).toEqual([member.id]);
  expect(second.room.members.map((entry) => entry.botId)).toEqual([member.id, lead.id]);
  expect(values.bots.map((bot) => bot.id)).toEqual([lead.id, member.id]);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/「第二群」.*网络中断.*Bot 未删除。已从「第一群」移出|“第二群”.*网络中断.*not deleted\. Already removed from 「第一群」/));
});

// ---------------------------------------------------------------- v6.5 QA 第 1 轮修复
const entryOf = (label: string) => (menuOpen.mock.calls.at(-1)![0].entries.find((entry) => "label" in entry && entry.label === label) as Extract<MenuEntry, { onSelect: unknown }>);
const textsOf = (type: string) => find(type).flatMap((node) => [node.props.children].flat().filter((x) => typeof x === "string"));

it.each([
  ["桌面 · 1v1 聊天路由（设置面板）", { compact: false, screen: "bot-chat" as const, params: { botId: lead.id, title: "负责人", panel: "open" } }],
  ["移动 · Bot 设置路由", { compact: true, screen: "bot-settings" as const, params: { botId: lead.id, title: "负责人 settings" } }],
])("v6.5 P1-2 %s：删除后换到人才库路由，标题/路由不再带被删 Bot；返回栈里的旧路由也落到人才库", async (_name, route) => {
  const openScreen = vi.fn();
  const { isDeletedBotRoute } = await import("../client/screen-navigation");
  await mount(route.params, { screen: route.screen, openScreen, compact: route.compact });
  expect(panel()?.props.bot.id).toBe(lead.id);
  await act(async () => { await panel()!.props.onDelete(); });
  expect(values.bots.map((bot) => bot.id)).toEqual([member.id]);
  expect(openScreen).toHaveBeenCalledExactlyOnceWith({ screenId: "bots", params: { view: "talent" } });
  expect(isDeletedBotRoute(route.params)).toBe(true);
  expect(isDeletedBotRoute({ botId: "v65-never-deleted" })).toBe(false);

  // 模拟宿主返回到旧路由：仍带被删 botId 的页面直接显示人才库，不渲染设置/聊天/Splash，也不渲染指回被删 Bot 的面包屑。
  await act(async () => page!.unmount());
  await mount(route.params, { screen: route.screen, openScreen, compact: route.compact });
  expect(panel()).toBeUndefined();
  expect(find("ChatPane")).toHaveLength(0);
  expect(find("Splash")).toHaveLength(0);
  expect(find("TalentDirectoryView")).toHaveLength(1);
  expect(find("PButton").some((node) => /^Back to /.test(String(node.props.accessibilityLabel)))).toBe(false);
});

it("v6.5 P1-2 落到人才库路由（view=talent）时直接打开人才库", async () => {
  await mount({ view: "talent" }, { screen: "bots", openScreen: vi.fn(), compact: true });
  expect(find("TalentDirectoryView")).toHaveLength(1);
});

it("v6.5 P1-2 1v1 顶栏「⋯」删除：同样回到人才库", async () => {
  const openScreen = vi.fn();
  await mount({ botId: member.id, title: "成员", draftId: "d-1" }, { screen: "bot-chat", openScreen });
  const chat = find("ChatPane")[0]!;
  await act(async () => { chat.props.onBotMenu({ x: 0, y: 0, width: 28, height: 28 }); });
  await act(async () => { await entryOf(t("menu.deleteBot")).onSelect(); });
  expect(values.bots.map((bot) => bot.id)).toEqual([lead.id]);
  expect(openScreen).toHaveBeenCalledExactlyOnceWith({ screenId: "bots", params: { view: "talent" } });
  expect(find("ChatPane")).toHaveLength(0);
  expect(find("TalentDirectoryView")).toHaveLength(1);
});

it("v6.5 P1-1 归档不弹确认，弹出「已归档 X」撤销条；撤销恢复，约 6 秒后自动消失", async () => {
  await mount();
  await act(async () => { find("StreamSidebar")[0]!.props.onOpenTalent(); });
  await act(async () => { find("TalentDirectoryView")[0]!.props.onBotMenu(member, { x: 0, y: 0, width: 28, height: 28 }); });
  await act(async () => { await entryOf(t("menu.archiveBot")).onSelect(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(confirm).not.toHaveBeenCalled();
  expect(values.bots.find((bot) => bot.id === member.id)?.archived).toBe(true);
  // 人才库拿到全部 Bot（含已归档），由其底部「已归档」分区展示。
  expect(find("TalentDirectoryView")[0]!.props.bots.map((bot: { id: string }) => bot.id)).toContain(member.id);
  expect(textsOf("Text")).toContain(t("talent.archivedToast", { name: member.name }));
  const undo = find("PButton").find((node) => node.props.accessibilityLabel === t("archive.undo"))!;
  await act(async () => { undo.props.onPress(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(values.bots.find((bot) => bot.id === member.id)?.archived).toBe(false);
  expect(textsOf("Text")).not.toContain(t("talent.archivedToast", { name: member.name }));

  // 设置面板入口同样弹撤销条；6 秒后自动消失。
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => { find("TalentDirectoryView")[0]!.props.onSelectBot(member); });
    await act(async () => { panel()!.props.onToggleArchive(); await vi.advanceTimersByTimeAsync(10); });
    expect(textsOf("Text")).toContain(t("talent.archivedToast", { name: member.name }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(textsOf("Text")).toContain(t("talent.archivedToast", { name: member.name }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_100); });
    expect(textsOf("Text")).not.toContain(t("talent.archivedToast", { name: member.name }));
  } finally {
    vi.useRealTimers();
  }
});

it("v6.5 P2-2 只剩它一个成员的群：确认文案如实说明删除后没有成员，不出现「其他成员接任」", async () => {
  serveRooms([room("room-solo", "独角群", lead.id, [lead.id])]);
  await mount({ botId: lead.id, panel: "open" });
  confirm.mockResolvedValueOnce(false);
  await act(async () => { await panel()!.props.onDelete(); });
  const message = (confirm.mock.calls[0]![0] as { message: string }).message;
  expect(message).toMatch(/「独角群」只剩它一个成员，删除后该群将没有成员|“独角群” has no other members; after deleting, the group will have no members/);
  expect(message).not.toMatch(/接任|takes over/);
  expect(message).not.toMatch(/主控|primary in/);
});

it("v6.5 P2-2 混合：共享主控群仍提示接任，独角群单独说明", async () => {
  serveRooms([room("room-a", "主控群", lead.id, [lead.id, member.id]), room("room-solo", "独角群", lead.id, [lead.id])]);
  await mount({ botId: lead.id, panel: "open" });
  confirm.mockResolvedValueOnce(false);
  await act(async () => { await panel()!.props.onDelete(); });
  const message = (confirm.mock.calls[0]![0] as { message: string }).message;
  expect(message).toMatch(/它目前在 2 个协作群中（其中 1 个群的主控）|It is in 2 group\(s\) \(primary in 1\)/);
  expect(message).toMatch(/「独角群」只剩它一个成员|“独角群” has no other members/);
});

it("v6.5 P2-3 确认后重新拉群列表：期间被拉进新群时用新文案再确认一次，再次确认后才移出", async () => {
  const first = room("room-a", "第一群", member.id, [member.id, lead.id]);
  const late = room("room-late", "新拉的群", member.id, [member.id]);
  const rooms = [first];
  serveRooms(rooms);
  confirm.mockImplementationOnce(async () => {
    late.room.members.push({ botId: lead.id, joinedAt: "2026-12-01T00:00:00Z" } as never);
    rooms.push(late);
    return true;
  });
  await mount({ botId: lead.id, panel: "open" });
  await act(async () => { await panel()!.props.onDelete(); });
  expect(confirm).toHaveBeenCalledTimes(2);
  const [before, after] = confirm.mock.calls.map(([args]) => (args as { message: string }).message);
  expect(before).toMatch(/1 个协作群|1 group\(s\)/);
  expect(after).toMatch(/2 个协作群|2 group\(s\)/);
  expect(removeCalls()).toEqual([{ roomId: "room-a", botId: lead.id }, { roomId: "room-late", botId: lead.id }]);
  expect(values.bots.map((bot) => bot.id)).toEqual([member.id]);
});

it("v6.5 P2-3 再确认时取消：不移出任何群、不删 Bot", async () => {
  const first = room("room-a", "第一群", member.id, [member.id, lead.id]);
  const rooms = [first];
  serveRooms(rooms);
  confirm.mockImplementationOnce(async () => { rooms.splice(0, 1); return true; }).mockResolvedValueOnce(false);
  await mount({ botId: lead.id, panel: "open" });
  await act(async () => { await panel()!.props.onDelete(); });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(removeCalls()).toEqual([]);
  expect(values.bots).toHaveLength(2);
});

it("v6.5 P2-5 群已全部移出但保存 Bot 设置失败：如实提示已移出 N 个群（主控已转交）并请重试", async () => {
  serveRooms([room("room-a", "主控群", lead.id, [lead.id, member.id]), room("room-b", "成员群", member.id, [member.id, lead.id])]);
  await mount({ botId: lead.id, panel: "open" });
  save.mockImplementation(async () => false);
  await act(async () => { await panel()!.props.onDelete(); });
  expect(removeCalls()).toHaveLength(2);
  expect(values.bots).toHaveLength(2);
  expect(toast.error).toHaveBeenLastCalledWith(expect.stringMatching(/^(已从 2 个群移出（主控已转交），但删除 Bot 时保存失败，请重试删除|Removed from 2 group\(s\) \(primary handed over\), but saving failed while deleting the bot\. Try deleting again\.)$/));
  save.mockImplementation(async (next: BotSettingsValues, expected: string) => {
    if (expected !== settings.revision) return false;
    publish(next); return true;
  });
});

it("v6.5 P2-4 已归档群里点「已删除的 Bot」的委派胶囊/执行记录：提示「该 Bot 已删除」", async () => {
  const archived = room("room-arch", "归档群", lead.id, [lead.id]);
  archived.room.archivedAt = "2026-12-02T00:00:00Z";
  serveRooms([archived]);
  publish({ ...values, ui: BotListUiSchema.parse({ workspaceMode: "stream", showArchived: true }) });
  await mount();
  await act(async () => { find("StreamSidebar")[0]!.props.onSelectGroup?.("room-arch"); });
  const pane = find("GroupChatPane")[0];
  expect(pane).toBeDefined();
  await act(async () => { pane!.props.onOpenAgentSession("bot-gone", "ag-1"); });
  await act(async () => { pane!.props.onOpenNativeAgentSession("bot-gone", "ag-1"); });
  expect(toast.show).toHaveBeenCalledTimes(2);
  expect(toast.show).toHaveBeenNthCalledWith(1, t("group.botDeletedToast"));
  expect(toast.error).not.toHaveBeenCalled();
});
