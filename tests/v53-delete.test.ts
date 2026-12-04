import { afterEach, describe, expect, it, vi } from "vitest";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { createElement } from "react";
import { BotListUiSchema, BotSchema } from "../shared/bot";
import { GroupRoomSummarySchema } from "../shared/group-room";
import type { MessageBookmark } from "../shared/bookmarks";
import type { PaseoAgent, PaseoApi } from "../client/paseo";
import { isChatDeleted } from "../shared/chat";
import { archiveAndPersistDeletedChat, deleteChatUi } from "../client/lib/delete-chat";
import { mergeSidebarUi } from "../client/ui-state";
import { listArchivedBotChats, listBotChats, listChatDelegations, type BotChat } from "../client/chat-directory";
import { chatMenuEntries } from "../client/BotDialogs";
import { BotSidebar, type ChatMenuContext } from "../client/BotSidebar";
import { buildUnifiedStreamItems, StreamSidebar } from "../client/group/StreamSidebar";

const mocks = vi.hoisted(() => ({ active: [] as unknown[], archived: [] as unknown[] }));
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (values: Record<string, unknown>) => values.web ?? values.default },
  Animated: { Value: class { interpolate() { return 0; } }, View: "AnimatedView" },
  Easing: {}, Pressable: "Pressable", Text: "Text", View: "View", Image: "Image",
  StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
}));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => vi.fn(), useSettings: () => ({ status: "loading" }) }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon", ScrollView: "ScrollView", Modal: "Modal", TextInput: "TextInput",
  SettingsAction: "SettingsAction", SettingsCard: "SettingsCard", SettingsSection: "SettingsSection", SettingsSwitch: "SettingsSwitch",
  useToast: () => ({ error: vi.fn() }), copyText: vi.fn(),
}));
vi.mock("../client/Avatar", () => ({ Avatar: "Avatar" }));
vi.mock("../client/NewBotDefaults", () => ({ NewBotDefaults: "NewBotDefaults" }));
vi.mock("../client/Splash", () => ({ Splash: "Splash" }));
vi.mock("../client/panel/controls", () => ({ SearchField: "SearchField", Button: "Button", FormTextArea: "FormTextArea", SectionLink: "SectionLink", SheetActions: "SheetActions" }));
vi.mock("../client/native", () => ({
  nativeTokens: () => ({}), useHover: () => ({ hovered: false, hoverProps: {} }), withAlpha: (color: string) => color,
}));
vi.mock("../client/navigation", () => ({ useOpenLibrary: () => vi.fn() }));
vi.mock("../client/web", () => ({ trackSidebarPosition: () => ({ capture: vi.fn(), dispose: vi.fn() }) }));
vi.mock("../client/ui/Tooltip", () => ({ tooltip: () => ({}) }));
vi.mock("../client/ui/Menu", () => ({
  contextMenuProps: (onContext: unknown) => ({ onContext }), measureAnchor: vi.fn(), useMenu: () => ({ open: vi.fn() }),
}));
vi.mock("../client/data", () => ({
  useBotHost: () => ({ key: "host-a", api: {}, online: true }),
  useBotChats: () => ({ data: mocks.active }), useArchivedBotChats: () => ({ data: mocks.archived }),
  useHostResolver: () => () => ({ key: "host-a", api: {}, isLocal: true }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueries: ({ queries }: { queries: { queryKey: string[] }[] }) => queries.map((query) => ({ data: query.queryKey[1] === "archived-chats" ? mocks.archived : mocks.active })),
}));

const bot = BotSchema.parse({ id: "bot-a", name: "测试 Bot", avatar: { seed: "a" }, provider: "claude", createdAt: "2026-01-01", updatedAt: "2026-01-01" });
const room = GroupRoomSummarySchema.parse({ id: "room-a", name: "测试群", createdAt: "2026-01-01", updatedAt: "2026-01-01" });
const agent = (id: string, archived = false): BotChat => ({
  id, title: id, updatedAt: "2026-01-01", createdAt: "2026-01-01", activityAt: "2026-01-01",
  status: "idle", archivedAt: archived ? "2026-01-02" : null, labels: {}, pendingPermissions: [],
} as unknown as BotChat);
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  mocks.active = [];
  mocks.archived = [];
});

function bookmark(hostId: string, chatId: string, botId = "bot-a"): MessageBookmark {
  return { hostId, chatId, botId, rowKey: "e1", role: "user", chatTitle: "测试", messageAt: 1, createdAt: "2026-01-01T00:00:00.000Z" };
}

describe("PRD 2.10 删除数据清理", () => {
  it("返回新 UI 与顶层书签，跨宿主隔离且重复删除幂等，不修改输入", () => {
    const ui = BotListUiSchema.parse({
      chatTitles: { "host-a:chat-a": "目标", "host-b:chat-a": "远端" },
      pinnedChats: [{ botId: "bot-a", chatId: "chat-a" }, { botId: "bot-b", chatId: "chat-a" }],
      chatOrder: { "bot-a": ["chat-a", "chat-b"], "bot-b": ["chat-a"] },
      deletedChatKeys: ["host-a:old"],
    });
    const bookmarks = [bookmark("host-a", "chat-a"), bookmark("host-a", "chat-a", "bot-b"), bookmark("host-b", "chat-a"), bookmark("host-a", "chat-b")];
    const before = structuredClone({ ui, bookmarks });
    const result = deleteChatUi({ ui, bookmarks, hostKey: "host-a", botId: "bot-a", chatId: "chat-a" });
    expect(result.ui.deletedChatKeys).toEqual(["host-a:old", "host-a:chat-a"]);
    expect(result.ui.chatTitles).toEqual({ "host-b:chat-a": "远端" });
    expect(result.ui.pinnedChats).toEqual([{ botId: "bot-b", chatId: "chat-a" }]);
    expect(result.ui.chatOrder).toEqual({ "bot-a": ["chat-b"], "bot-b": ["chat-a"] });
    expect(result.bookmarks).toEqual(bookmarks.slice(2));
    expect({ ui, bookmarks }).toEqual(before);
    expect(deleteChatUi({ ...result, hostKey: "host-a", botId: "bot-a", chatId: "chat-a" })).toEqual(result);
    expect(isChatDeleted(result.ui.deletedChatKeys, "host-b", "chat-a")).toBe(false);
  });

  it("兼容旧 UI 与缺省书签，不产生不存在的排序键", () => {
    const result = deleteChatUi({ ui: BotListUiSchema.parse({}), bookmarks: undefined, hostKey: "host-a", botId: "bot-a", chatId: "chat-a" });
    expect(result.bookmarks).toEqual([]);
    expect(result.ui.chatOrder).toEqual({});
  });

  it("旧窗口侧栏更新不覆盖墓碑，合并去重且保留新增墓碑", () => {
    const persisted = BotListUiSchema.parse({ deletedChatKeys: ["host-a:old", "host-a:same"] });
    const stale = BotListUiSchema.parse({ deletedChatKeys: ["host-a:same", "host-a:new"], collapsed: ["bot-a"] });
    expect(mergeSidebarUi(persisted, stale)).toMatchObject({ deletedChatKeys: ["host-a:old", "host-a:same", "host-a:new"], collapsed: ["bot-a"] });
  });
});

describe("R2-D6 待办与缓存侧栏一致", () => {
  it("融合流构建过滤保存失败的活跃和归档缓存，但不影响其他宿主同 ID", async () => {
    await expect(archiveAndPersistDeletedChat({ hostKey: "pending-stream", botId: bot.id, chatId: "pending-chat", needsPurge: false, archive: async () => {}, purge: async () => {}, save: async () => false })).rejects.toThrow();
    const items = buildUnifiedStreamItems({ rooms: [], directChats: [
      { bot, hostKey: "pending-stream", chat: agent("pending-chat") },
      { bot, hostKey: "pending-stream", chat: agent("pending-chat", true) },
      { bot, hostKey: "different-host", chat: agent("pending-chat") },
    ], botsById: new Map([[bot.id, bot]]), pinnedRoomIds: new Set(), pinnedChatIds: new Set(), chatTitles: {}, fallbackChatTitle: "新会话", includeArchived: true, deletedChatKeys: [] });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ hostKey: "different-host" });
  });

  it("经典侧栏同时过滤置顶、活跃和归档待删除行", async () => {
    mocks.active = [agent("pending-active"), agent("kept")];
    mocks.archived = [agent("pending-archived", true), agent("kept-archive", true)];
    await act(async () => {
      tree = create(createElement(BotSidebar, {
        colors: {} as never, bots: [bot], openTab: null, hiddenArchivedCount: 0, selection: null,
        ui: BotListUiSchema.parse({ pinnedChats: [{ botId: bot.id, chatId: "pending-active" }] }),
        localHost: { id: "host-a", label: "本机" }, touch: true, bottomInset: 0,
        onToggle: vi.fn(), onTogglePinnedSection: vi.fn(), onShowArchived: vi.fn(), onSelect: vi.fn(), onNewBot: vi.fn(), onBotMenu: vi.fn(), onChatMenu: vi.fn(),
        onDisplayMenu: vi.fn(), onEditTeam: vi.fn(), onTeamMap: vi.fn(),
      }));
    });
    const archivedToggle = tree!.root.findAllByType("Pressable" as never).find((node) => node.props.accessibilityState?.expanded === false);
    await act(async () => archivedToggle!.props.onPress());
    expect(tree!.root.findAll((node) => node.props.testID === "bot-chat-pending-active").length).toBeGreaterThan(0);
    await act(async () => {
      for (const chatId of ["pending-active", "pending-archived"]) {
        await expect(archiveAndPersistDeletedChat({ hostKey: "host-a", botId: bot.id, chatId, needsPurge: false, archive: async () => {}, purge: async () => {}, save: async () => false })).rejects.toThrow();
      }
    });
    expect(tree!.root.findAll((node) => ["bot-chat-pending-active", "bot-chat-pending-archived"].includes(node.props.testID))).toHaveLength(0);
    expect(tree!.root.findAll((node) => node.props.testID === "bot-chat-kept").length).toBeGreaterThan(0);
  });
});

describe("PRD 2.10 列表与菜单", () => {
  it("活跃、归档、委派查询均按宿主墓碑排除会话", async () => {
    const entries = [agent("deleted"), agent("kept"), agent("archived-deleted", true), agent("archived-kept", true)].map((agent) => ({ agent }));
    const api = { agents: { list: vi.fn().mockResolvedValue({ entries, pageInfo: { hasMore: false } }) } } as unknown as PaseoApi;
    const keys = ["host-a:deleted", "host-a:archived-deleted", "host-b:kept"];
    expect((await listBotChats(api, bot.id, undefined, "host-a", keys)).map((chat) => chat.id)).toEqual(["kept"]);
    expect((await listArchivedBotChats(api, bot.id, undefined, "host-a", keys)).map((chat) => chat.id)).toEqual(["archived-kept"]);
    expect((await listChatDelegations(api, bot.id, "parent", undefined, "host-a", keys)).map((chat) => chat.id)).toEqual(["kept"]);
  });

  it.each([false, true])("菜单归档状态 %s 下删除位于底部分割线后且仅点击才执行", async (archived) => {
    const onDelete = vi.fn(async () => {});
    const entries = chatMenuEntries({ pinned: false, archived, move: null, onCopyPath: vi.fn(), onCopyId: vi.fn(), onCopyTranscript: vi.fn(), onTogglePin: vi.fn(), onArchive: vi.fn(), onDelete });
    expect(entries.at(-2)).toEqual({ kind: "separator" });
    const last = entries.at(-1)!;
    expect(last).toMatchObject({ icon: "Trash2", destructive: true, onSelect: onDelete });
    expect(onDelete).not.toHaveBeenCalled();
    if (last.kind !== "separator") await last.onSelect();
    expect(onDelete).toHaveBeenCalledOnce();
  });

  it("融合流包含归档时也隐藏墓碑，并保留其他宿主同 ID", () => {
    const items = buildUnifiedStreamItems({ rooms: [], directChats: [
      { bot, hostKey: "host-a", chat: agent("deleted") }, { bot, hostKey: "host-a", chat: agent("deleted", true) },
      { bot, hostKey: "host-b", chat: agent("deleted", true) },
    ], botsById: new Map([[bot.id, bot]]), pinnedRoomIds: new Set(), pinnedChatIds: new Set(["deleted"]), chatTitles: {}, fallbackChatTitle: "新会话", includeArchived: true, deletedChatKeys: ["host-a:deleted"] });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "direct", hostKey: "host-b", needsYou: false, running: false });
  });

  it("经典侧栏从缓存中过滤活跃/置顶/归档项，并透传删除回调", async () => {
    mocks.active = [agent("deleted"), agent("kept")];
    mocks.archived = [agent("deleted-archive", true), agent("kept-archive", true)];
    const onDeleteChat = vi.fn(async (_bot: typeof bot, _chat: PaseoAgent) => {});
    const onChatMenu = vi.fn();
    await act(async () => {
      tree = create(createElement(BotSidebar, {
        colors: {} as never, bots: [bot], openTab: null, hiddenArchivedCount: 0, selection: null,
        ui: BotListUiSchema.parse({ pinnedChats: [{ botId: bot.id, chatId: "deleted" }], deletedChatKeys: ["host-a:deleted", "host-a:deleted-archive"] }),
        localHost: { id: "host-a", label: "本机" }, touch: true, bottomInset: 0,
        onToggle: vi.fn(), onTogglePinnedSection: vi.fn(), onShowArchived: vi.fn(), onSelect: vi.fn(), onNewBot: vi.fn(), onBotMenu: vi.fn(), onChatMenu, onDeleteChat,
        onDisplayMenu: vi.fn(), onEditTeam: vi.fn(), onTeamMap: vi.fn(),
      }));
    });
    expect(tree!.root.findAll((node) => node.props.testID === "bot-chat-deleted")).toHaveLength(0);
    const archivedToggle = tree!.root.findAllByType("Pressable" as never).find((node) => node.props.accessibilityState?.expanded === false);
    expect(archivedToggle).toBeDefined();
    await act(async () => archivedToggle!.props.onPress());
    expect(tree!.root.findAll((node) => node.props.testID === "bot-chat-deleted-archive")).toHaveLength(0);
    const row = tree!.root.findAllByType("View" as never).find((node) => node.props.testID === "bot-chat-kept-archive")!;
    row.findAllByType("Pressable" as never)[0]!.props.onContext({ x: 0, y: 0, width: 0, height: 0 });
    const context = onChatMenu.mock.calls[0]![4] as ChatMenuContext;
    await context.onDelete!();
    expect(onDeleteChat).toHaveBeenCalledWith(bot, expect.objectContaining({ id: "kept-archive" }));
  });

  it("融合流群聊/私聊菜单透传绑定目标的删除回调", async () => {
    mocks.active = [agent("kept"), agent("deleted")];
    mocks.archived = [agent("kept-archive", true), agent("deleted-archive", true)];
    const onDeleteChat = vi.fn(async () => {});
    const onDeleteGroup = vi.fn(async () => {});
    const onChatMenu = vi.fn();
    const onGroupMenu = vi.fn();
    await act(async () => {
      tree = create(createElement(StreamSidebar, {
        colors: {} as never, bots: [bot], rooms: [{ ...room, archivedAt: "2026-01-02" }],
        ui: BotListUiSchema.parse({ showArchived: true, deletedChatKeys: ["host-a:deleted", "host-a:deleted-archive"] }), localHost: { id: "host-a", label: "本机" },
        activeGroupRoomId: null, selection: null, talentActive: false, bottomInset: 0,
        onSelectGroup: vi.fn(), onSelectDirect: vi.fn(), onToggleArchived: vi.fn(), onNewGroup: vi.fn(), onNewDirect: vi.fn(), onOpenTalent: vi.fn(),
        onChatMenu, onGroupMenu, onDeleteChat, onDeleteGroup,
      }));
    });
    for (const row of tree!.root.findAllByType("View" as never).filter((node) => node.props.onContext)) row.props.onContext({ x: 0, y: 0, width: 0, height: 0 });
    expect(onChatMenu.mock.calls.map((call) => call[1].id).sort()).toEqual(["kept", "kept-archive"]);
    await onChatMenu.mock.calls[0]![4].onDelete();
    await onGroupMenu.mock.calls[0]![3].onDelete();
    expect(onDeleteChat).toHaveBeenCalledWith(bot, expect.objectContaining({ id: "kept" }));
    expect(onDeleteGroup).toHaveBeenCalledWith(expect.objectContaining({ id: room.id, archivedAt: "2026-01-02" }));
  });
});
