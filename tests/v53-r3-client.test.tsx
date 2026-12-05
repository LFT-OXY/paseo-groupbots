import { setTimeout as delay } from "node:timers/promises";
import { createElement, useSyncExternalStore, type ComponentProps, type PropsWithChildren, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BotsSurface } from "../client/BotsSurface";
import { BotListUiSchema, type BotSettingsValues } from "../shared/bot";
import { chatTitleKey } from "../shared/chat";
import { t } from "../client/i18n";
import { composerDraftKey, parseDrafts } from "../client/chat/composer/logic";
import { Composer } from "../client/chat/Composer";
import { MenuProvider } from "../client/ui/Menu";
import { useDraftStore } from "../client/chat/composer/drafts";
import type { ComposerDraftStore } from "../client/chat/composer/draft-store";
import type { FileHandle } from "../client/web";
import type { DeviceSettingsSnapshot } from "../client/device-store";
import { deviceStorage, type DeviceStorageValues } from "../shared/device-storage";
import { DELETED_CHAT_KEYS_QUERY_KEY, getPendingChatDeletions, type PendingChatDeletion } from "../client/lib/delete-chat";
import { useDeletedChatKeys } from "../client/data";
import { makeBot } from "./helpers";

// 复用三轮验收的 RN/传输夹具；设备存储、设置、删除队列和路由使用真实实现。
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (x: { web?: unknown; default?: unknown }) => x.web ?? x.default },
  AppState: { addEventListener: () => ({ remove() {} }) },
  useWindowDimensions: () => ({ height: 900, width: 1200 }),
  View: "View", Text: "Text", Pressable: (props: PropsWithChildren) => createElement("PButton", props,
    typeof props.children === "function" ? (props.children as (x: {}) => never)({ pressed: false }) : props.children),
  ActivityIndicator: "Spinner", StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1 },
  Easing: {}, Animated: { Value: class { interpolate() { return 0; } setValue() {} }, View: "AnimatedView",
    sequence: () => ({}), timing: () => ({}), loop: () => ({ start() {}, stop() {} }) },
}));
vi.mock("@getpaseo/plugin/client", () => ({
  usePaseo: () => api, useHosts: () => [{ serverId: remoteId, status: "online" }],
  getPaseoClient: (id: string) => { if (id !== remoteId) throw Error("unexpected host"); return remote; },
  useSettings: (contract: unknown) => useSyncExternalStore(subscribe, () => contract === deviceStorage ? device : settings),
  useRpc: (contract: { name: string }) => contract.name === "bots.chat.purge-history" ? purgeRpc : async () => ({ rooms: [] }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", Modal: "Modal", TextInput: "Input", ScrollView: "ScrollView", useToast: () => toast }));
vi.mock("../client/Avatar", () => ({ AvatarTheme: ({ children }: PropsWithChildren) => children, Avatar: "Avatar" }));
vi.mock("../client/ChatPane", () => ({ ChatPane: "ChatPane" }));
vi.mock("../client/useChat", () => ({ useChat: () => ({}) }));
vi.mock("../client/Markdown", () => ({ MarkdownHostProvider: ({ children }: PropsWithChildren) => children }));
vi.mock("../client/Splash", () => ({ Splash: "Splash" }));
vi.mock("../client/NewBotDefaults", () => ({ NewBotDefaults: "Defaults" }));
vi.mock("../client/library/LibraryView", () => ({}));
vi.mock("../client/panel/BotPanel", () => ({ botSectionTitle: () => null }));
vi.mock("../client/panel/controls", () => ({ SearchField: "SearchField" }));
vi.mock("../client/teams/TeamMap", () => ({}));
vi.mock("../client/teams/TeamFileDialog", () => ({}));
vi.mock("../client/teams/TeamSheet", () => ({}));
vi.mock("../client/teams/TeamTabs", () => ({ TeamTabsRow: "Tabs" }));
vi.mock("../client/group/GroupChatPane", () => ({}));
vi.mock("../client/group/GroupDialogs", () => ({}));
vi.mock("../client/group/TalentDirectoryView", () => ({}));
vi.mock("../client/ui/Columns", () => ({ ResizeHandle: "ResizeHandle" }));
vi.mock("../client/ui/Tooltip", () => ({ useTooltipTheme() {}, tooltip: () => ({}) }));
vi.mock("../client/web", () => ({ readWebStorage: () => null, hasTouchScreen: () => false, trackSidebarPosition: () => ({ dispose() {}, capture() {} }),
  focusWithRetries: () => () => {}, domNode: () => null, surfaceIsVisible: () => true,
  listenForImagePaste: () => () => {}, listenForFileDrop: (_node: unknown, adapter: { onFiles(files: FileHandle[]): void }) => {
    dropFiles = adapter.onFiles; return () => { dropFiles = undefined; };
  },
}));
vi.mock("../client/native", () => ({ confirmDialog: (args: unknown) => confirm(args), errorText: String,
  CONTENT_MAX_WIDTH: 800, placeholderColor: () => "gray", nativeTokens: () => ({}), useHover: () => ({ hovered: false, hoverProps: {} }), withAlpha: (color: string) => color }));
vi.mock("../client/keyboard", () => ({ homeIndicatorInset: () => 0, useKeyboardHeight: () => 0 }));
vi.mock("../client/typography", () => ({ ui: (v: number) => v, content: () => 14, useTypeScale: () => 1 }));
vi.mock("../client/useSurfaceVisibility", () => ({ useSurfaceVisibility: () => ({ ref: null, visible: true, isVisible: () => true }) }));
vi.mock("../client/chat/composer/height", () => ({ useInputHeight: () => ({}) }));
vi.mock("../client/chat/composer/ModelPicker", () => ({ ModelPicker: "ModelPicker" }));
vi.mock("../client/chat/composer/MentionMenu", () => ({ MentionMenu: "Mentions" }));
vi.mock("../client/chat/composer/CommandMenu", () => ({ CommandMenu: "Commands" }));
vi.mock("../client/chat/composer/ContextMeter", () => ({ ContextMeter: "Meter" }));
vi.mock("../client/AttachmentPill", () => ({ AttachmentPill: "Attachment", PendingAttachmentPill: "PendingAttachment" }));
let dropFiles: ((files: FileHandle[]) => void) | undefined;

const day = "2026-01-01T00:00:00Z";
const chat = "same-chat";
const localBot = makeBot({ id: "r3-local", name: "Local bot", cwd: "/fixture" });
const nav = { openAgent: vi.fn(), openWorkspace: vi.fn() };
const toast = { show: vi.fn(), error: vi.fn() };
const confirm = vi.fn(async (_args: unknown) => true);
const purgeRpc = vi.fn(async (_input: unknown) => ({ ok: true, skipped: false }));
const reload = async () => {};
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const notify = () => { for (const fn of listeners) fn(); };
const journalKey = (h: string) => `@paseo-bots:pending-chat-deletions:${encodeURIComponent(h)}`;
const agent = (id: string, title: string, needsYou = false) => ({ id, title, status: "idle", pendingPermissions: [],
  attentionReason: needsYou ? "permission" : null, labels: {}, createdAt: day, updatedAt: day, activityAt: day, archivedAt: null });
function hostApi(label: string) {
  const rows = [agent(chat, `${label} approval`, true), agent("neighbor", `${label} neighbor`)];
  const archive = vi.fn(async (_id: string) => {}), metadata = vi.fn(async (_id: string) => {});
  return { rows, archive, metadata, providers: { snapshot: async () => ({ entries: [] }) },
    agents: { subscribe: () => () => {}, list: async () => ({ entries: rows.map(agent => ({ agent })),
      pageInfo: { hasMore: false }, subscription: { release: async () => {} } }),
      ref: (id: string) => ({ archive: () => archive(id), refresh: async () => ({ agent: rows.find(row => row.id === id) }),
        setMetadata: () => metadata(id) }) } };
}
let api = hostApi("local"), remote = hostApi("remote");
let serial = 0, host: string, remoteId: string, remoteBot: typeof localBot;
let client: QueryClient, page: ReactTestRenderer | undefined;
let device: DeviceSettingsSnapshot, disk: DeviceStorageValues;
let values: BotSettingsValues, revision: number;
let settings: { status: "loading" } | { status: "ready"; values: BotSettingsValues; revision: string; save: typeof save; reload: typeof reload };
const save = vi.fn(async (next: BotSettingsValues, expected: string): Promise<boolean> => {
  if (settings.status !== "ready" || expected !== settings.revision) return false;
  publish(next); return true;
});
function publish(next: BotSettingsValues) {
  values = next;
  settings = { status: "ready", revision: String(++revision), values, save, reload }; notify();
}
const saveDevice = async (next: DeviceStorageValues, expected: string) => {
  if (device.status !== "ready" || expected !== device.revision) return false;
  disk = structuredClone(next); hydrate(); return true;
};
function hydrate() {
  device = { status: "ready", revision: String(++revision), values: structuredClone(disk), save: saveDevice, reload }; notify();
}
function seed(h: string, botId: string, needsSave: boolean, needsPurge: boolean): PendingChatDeletion {
  const entry = { hostKey: h, botId, chatId: chat, title: h + " journal", needsSave, needsPurge };
  disk.items[journalKey(h)] = { value: JSON.stringify([entry]), updatedAt: 1 };
  return entry;
}
function persisted(h: string): PendingChatDeletion[] { return JSON.parse(disk.items[journalKey(h)]!.value); }
beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = `R3-local-${++serial}`; remoteId = `R3-remote-${serial}`;
  remoteBot = makeBot({ id: "r3-remote", name: "Remote bot", hostId: remoteId, cwd: "/fixture" });
  // Fresh SDK identity => fresh DeviceStore; unique host keys => no process-resident pending entries.
  api = hostApi("local"); remote = hostApi("remote"); revision = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  disk = { items: {} }; device = { status: "loading", save: saveDevice, reload };
  publish({ bots: [localBot, remoteBot], bookmarks: [], history: [], ui: BotListUiSchema.parse({ workspaceMode: "stream", openChatsInPaseo: true }) });
  for (const [h, botId, rows] of [[host, localBot.id, api.rows], [remoteId, remoteBot.id, remote.rows]] as const) {
    client.setQueryData(["paseo-bots", "chats", h, botId], rows);
  }
});
let drafts: ComposerDraftStore | undefined;
function Probe({ children }: PropsWithChildren) { drafts = useDraftStore(); return children; }
async function mountTree(element: ReactElement) {
  await act(async () => { page = create(createElement(QueryClientProvider, { client }, createElement(Probe, {}, element))); });
}
async function mount(params: Record<string, string> = {}) {
  await mountTree(createElement(BotsSurface, { theme: { colors: {} as never }, navigation: nav as ComponentProps<typeof BotsSurface>["navigation"],
    layout: { platform: "web", compact: false }, host: { id: host, label: host }, params }));
}
async function unmount() { if (page) await act(async () => page!.unmount()); page = undefined; }
afterEach(async () => {
  vi.useRealTimers();
  if (device.status !== "ready") await act(async () => hydrate());
  if (page && drafts) await act(async () => drafts!.flush());
  await unmount(); drafts = undefined; client.clear(); vi.unstubAllGlobals();
});
const texts = (n: ReactTestInstance) => n.findAllByType("Text" as never).flatMap(node => node.children.filter(x => typeof x === "string"));
const buttons = () => page!.root.findAllByType("PButton" as never);
const retry = (phase: "save" | "purge") => buttons().find(n => texts(n).includes(phase === "save" ? "重试保存删除记录" : "重试清理历史记录"));
const row = (label: string) => buttons().find(n => n.props.accessibilityRole === "button" && texts(n).includes(label));
const tab = (label: string) => buttons().find(n => n.props.accessibilityRole === "tab" && texts(n).includes(label))!;
async function settle(check: () => void) {
  await vi.waitFor(async () => { await act(async () => { await delay(0); }); check(); }, { timeout: 2000, interval: 20 });
}

it("R3: D0/D2/D3 cold device journals with colliding ids drive only their own retry phases", async () => {
  const local = seed(host, localBot.id, false, true), other = seed(remoteId, remoteBot.id, true, false);
  publish({ ...values, ui: { ...values.ui!, deletedChatKeys: [chatTitleKey(host, chat)] } });
  await mount();
  expect(getPendingChatDeletions(host)).toEqual([]); expect(getPendingChatDeletions(remoteId)).toEqual([]);
  expect(retry("save")).toBeUndefined(); expect(retry("purge")).toBeUndefined();
  await act(async () => hydrate());
  expect(getPendingChatDeletions(host)).toEqual([local]); expect(getPendingChatDeletions(remoteId)).toEqual([other]);
  expect(retry("purge")).toBeDefined(); expect(retry("save")).toBeDefined();
  await act(async () => { retry("save")!.props.onPress(); });
  await settle(() => { expect(retry("save")).toBeUndefined(); expect(remote.metadata).toHaveBeenCalledWith(chat); });
  expect(persisted(remoteId)).toEqual([]); expect(persisted(host)).toEqual([local]);
  expect(purgeRpc).not.toHaveBeenCalled(); expect(api.metadata).not.toHaveBeenCalled();
  expect(values.ui!.deletedChatKeys).toEqual([chatTitleKey(host, chat), chatTitleKey(remoteId, chat)]);
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => { retry("purge")!.props.onPress(); });
  await settle(() => { expect(retry("purge")).toBeUndefined(); expect(api.metadata).toHaveBeenCalledWith(chat); });
  expect(persisted(host)).toEqual([]); expect(persisted(remoteId)).toEqual([]);
  expect(purgeRpc).toHaveBeenCalledExactlyOnceWith({ hostId: host, botId: localBot.id, chatId: chat });
  expect(save).toHaveBeenCalledTimes(1); expect(confirm).not.toHaveBeenCalled();
  expect(api.archive).not.toHaveBeenCalled(); expect(remote.archive).not.toHaveBeenCalled();
});

it.each([true, false])("R3: D1 handoff while device is loading waits for the target host (deleted here=%s)", async here => {
  seed(here ? remoteId : host, here ? remoteBot.id : localBot.id, true, false);
  await mount({ handoff: "1", botId: remoteBot.id, chatId: chat });
  expect(nav.openAgent).not.toHaveBeenCalled();
  const openedBeforeRead = page!.root.findAllByType("ChatPane" as never).map(n => n.props.chatId);
  await act(async () => hydrate());
  expect(retry("save")).toBeDefined();
  if (here) {
    expect(nav.openAgent).not.toHaveBeenCalled(); expect(page!.root.findAllByType("ChatPane" as never)).toHaveLength(0);
    expect(openedBeforeRead, "must not open the embedded chat either while the cold journal is unresolved").not.toContain(chat);
  } else expect(nav.openAgent).toHaveBeenCalledExactlyOnceWith({ agentId: chat, serverId: remoteId });
});

it("R3: D1 device ready first, late bot settings must bind the remote journal before native handoff", async () => {
  seed(remoteId, remoteBot.id, true, false); hydrate(); settings = { status: "loading" };
  await mount({ handoff: "1", botId: remoteBot.id, chatId: chat });
  expect(nav.openAgent).not.toHaveBeenCalled(); expect(getPendingChatDeletions(remoteId)).toEqual([]);
  await act(async () => publish(values));
  expect(retry("save")).toBeDefined(); expect(page!.root.findAllByType("ChatPane" as never)).toHaveLength(0);
  expect(nav.openAgent).not.toHaveBeenCalled();
});

it("R3: D2 late device ready after a real read timeout still recovers the retry on this mount", async () => {
  const entry = seed(host, localBot.id, true, false);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await mount();
  await act(async () => { await vi.advanceTimersByTimeAsync(5001); });
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("still loading"));
  vi.useRealTimers(); await act(async () => hydrate());
  expect(persisted(host)).toEqual([entry]); expect(retry("save"), "device settings now ready; no remount").toBeDefined();
  await act(async () => retry("save")!.props.onPress());
  await settle(() => { expect(retry("save")).toBeUndefined(); expect(persisted(host)).toEqual([]); });
  expect(api.archive).not.toHaveBeenCalled();
});

it("R3: D6 mounted Needs you badge and rows exclude pending before search; other host's same id survives", async () => {
  seed(host, localBot.id, true, false);
  await mount();
  // Both cached approvals really exist. Assert on rendered chips/rows, not just the builder.
  expect(client.getQueryData(["paseo-bots", "chats", host, localBot.id])).toEqual(api.rows);
  await act(async () => hydrate());
  expect(retry("save")).toBeDefined(); expect(row("local approval")).toBeUndefined(); expect(row("remote approval")).toBeDefined();
  expect(row("local neighbor")).toBeDefined();
  const needs = () => tab(t("stream.filter.needsYou"));
  expect(texts(needs())).toContain("1");
  await act(async () => needs().props.onPress());
  expect(needs().props.accessibilityState.selected).toBe(true); expect(row("local neighbor")).toBeUndefined();
  expect(row("remote approval")).toBeDefined(); expect(row("local approval")).toBeUndefined();
  const search = page!.root.findByType("SearchField" as never);
  await act(async () => search.props.onChangeText("local"));
  expect(row("local approval")).toBeUndefined(); expect(row("remote approval")).toBeUndefined();
  expect(texts(needs())).toContain("1"); expect(texts(page!.root)).toContain(t("stream.empty"));
  await act(async () => search.props.onChangeText("remote"));
  expect(row("remote approval")).toBeDefined();
});

it.each([
  { same: true, source: "settings" }, { same: false, source: "settings" },
  { same: true, source: "cache" }, { same: false, source: "cache" },
])("R3: D7 卸载后外部墓碑拦截晚到附件，宿主匹配=$same，来源=$source", async ({ same, source }) => {
  hydrate();
  const key = composerDraftKey(host, localBot.id, chat);
  await mountTree(createElement(MenuProvider, { colors: {} as never, compact: false,
    children: createElement(Composer, { bot: localBot, agentId: chat, host: { api: api as never, key: host, label: host, isLocal: true, online: true },
      colors: {} as never, layout: { platform: "web", compact: false }, running: false, keyboardOpen: false, onStart: async () => {} }),
  }));
    let resolveBytes!: (value: string) => void;
    const bytes = { promise: new Promise<string>((resolve) => { resolveBytes = resolve; }), resolve: (value: string) => resolveBytes(value) };
  const readBase64 = vi.fn(() => bytes.promise);
  await act(async () => dropFiles!([{ name: "delayed.png", size: 1, mimeType: "image/png", readBase64 }]));
  expect(readBase64).toHaveBeenCalledOnce(); const store = drafts!;
  // 模拟仍接收宿主设置广播的另一前端界面；Composer 的订阅已卸载。
  function SettingsObserver() { useDeletedChatKeys(); return null; }
  let observer!: ReactTestRenderer;
  await act(async () => { observer = create(createElement(QueryClientProvider, { client }, createElement(SettingsObserver))); });
  await unmount();
  if (source === "settings") {
    await act(async () => publish({ ...values, ui: { ...values.ui!, deletedChatKeys: [chatTitleKey(same ? host : remoteId, chat)] } }));
  } else {
    // 即使组件的设置引用不再更新，最终写入也必须复核当前查询缓存。
    client.setQueryData(DELETED_CHAT_KEYS_QUERY_KEY, [chatTitleKey(same ? host : remoteId, chat)]);
  }
  await act(async () => bytes.resolve("eA==")); await store.flush();
  await act(async () => observer.unmount());
  const written = parseDrafts(disk.items["@paseo-bots:composer-drafts"]?.value)[key];
  if (same) expect(written, "an unmounted settings ref must not authorize a late durable write").toBeUndefined();
  else expect(written?.attachments).toEqual([expect.objectContaining({ name: "delayed.png", data: "eA==" })]);
});

it("R3: D2/D3 deleting a different chat before device ready must not replace an older retry", async () => {
  const previous = seed(host, localBot.id, true, false);
  await mount();
  // A UI that gates destructive actions until hydration is also safe.
  const neighbor = page!.root.findAllByType("View" as never).find(n => n.props.onContextMenu && texts(n).includes("local neighbor"));
  if (neighbor) {
    await act(async () => neighbor.props.onContextMenu({ nativeEvent: { clientX: 40, clientY: 60 } }));
    const menu = page!.root.findByProps({ accessibilityRole: "menu" });
    // v6.5：弹层改为量列表内容高度（内层 View 的 onLayout），超出可视区时限高滚动。
    const content = menu.findAll((n) => typeof n.type === "string" && typeof n.props.onLayout === "function")[0]!;
    await act(async () => content.props.onLayout({ nativeEvent: { layout: { height: 200 } } }));
    const remove = buttons().find(n => n.props.accessibilityLabel === t("menu.deleteChat"));
    if (remove && !remove.props.disabled) {
      await act(async () => { remove.props.onPress(); await delay(0); });
    }
  }
  await act(async () => hydrate());
  expect.soft(persisted(host)).toContainEqual(previous);
  expect.soft(getPendingChatDeletions(host)).toContainEqual(previous);
  expect(retry("save")).toBeDefined(); expect(row("local approval")).toBeUndefined();
});

it("R3: D6 classic pending local pin cannot hide another bot's unpinned same-id approval", async () => {
  const local = seed(host, localBot.id, true, false);
  publish({ ...values, ui: { ...values.ui!, workspaceMode: "classic", pinnedChats: [{ botId: localBot.id, chatId: chat }] } });
  hydrate(); await mount();
  expect(getPendingChatDeletions(host)).toEqual([local]); expect(retry("save")).toBeDefined();
  const labels = buttons().map(n => n.props.accessibilityLabel);
  expect(labels).not.toContain("local approval, Needs input");
  expect(labels).toContain("local neighbor, Done"); expect(labels).toContain("remote neighbor, Done");
  expect(labels).toContain("remote approval, Needs input");
});

it("R3: D2/D3 cold double failure becomes cleanup-only after a partially successful retry", async () => {
  const both = seed(host, localBot.id, true, true);
  hydrate(); await mount();
  expect(retry("save")).toBeDefined(); expect(retry("purge")).toBeUndefined();
  purgeRpc.mockRejectedValueOnce(Error("fixture history offline"));
  await act(async () => { retry("save")!.props.onPress(); });
  await settle(() => {
    expect(retry("purge")).toBeDefined(); expect(retry("save")).toBeUndefined();
    expect(persisted(host)).toEqual([{ ...both, needsSave: false }]);
    expect(api.metadata).toHaveBeenCalledTimes(1);
  });
  expect(values.ui!.deletedChatKeys).toContain(chatTitleKey(host, chat));
  await act(async () => { retry("purge")!.props.onPress(); });
  await settle(() => { expect(retry("purge")).toBeUndefined(); expect(persisted(host)).toEqual([]); });
  expect(save).toHaveBeenCalledTimes(1); expect(purgeRpc).toHaveBeenCalledTimes(2);
  for (const [input] of purgeRpc.mock.calls) expect(input).toEqual({ hostId: host, botId: localBot.id, chatId: chat });
  expect(api.archive).not.toHaveBeenCalled(); expect(remote.archive).not.toHaveBeenCalled();
});

it("R4: D7 无任何活跃设置观察者时，卸载后晚到附件不得凭旧授权落盘", async () => {
  hydrate();
  const key = composerDraftKey(host, localBot.id, chat);
  await mountTree(createElement(MenuProvider, { colors: {} as never, compact: false,
    children: createElement(Composer, { bot: localBot, agentId: chat, host: { api: api as never, key: host, label: host, isLocal: true, online: true },
      colors: {} as never, layout: { platform: "web", compact: false }, running: false, keyboardOpen: false, onStart: async () => {} }),
  }));
  let resolveBytes!: (value: string) => void;
  const bytes = new Promise<string>((resolve) => { resolveBytes = resolve; });
  const readBase64 = vi.fn(() => bytes);
  await act(async () => dropFiles!([{ name: "delayed.png", size: 1, mimeType: "image/png", readBase64 }]));
  const store = drafts!;
  // 卸载整棵组件树且不保留任何 SettingsObserver。
  await unmount();
  await act(async () => publish({ ...values, ui: { ...values.ui!, deletedChatKeys: [chatTitleKey(host, chat)] } }));
  await act(async () => resolveBytes("eA=="));
  await store.flush();
  expect(parseDrafts(disk.items["@paseo-bots:composer-drafts"]?.value)[key]).toBeUndefined();
});
