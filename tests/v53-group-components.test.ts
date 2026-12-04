import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { GroupRoomSnapshotSchema } from "../shared/group-room";

const mocks = vi.hoisted(() => ({ menu: vi.fn(), offset: vi.fn(), end: vi.fn(), reduced: false }));
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.web ?? options.default },
  ActivityIndicator: "ActivityIndicator", Animated: { Value: class { setValue() {} }, View: "AnimatedView", timing: () => ({ start: (cb: (value: unknown) => void) => cb({ finished: true }), stop: () => {} }) },
  Image: "Image", Linking: { openURL: vi.fn() }, Pressable: "Pressable", ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Text: "Text", TextInput: "TextInput", View: "View", useWindowDimensions: () => ({ width: 1200, height: 800 }),
  AppState: { addEventListener: () => ({ remove: () => {} }) }, NativeModules: {}, TurboModuleRegistry: { get: () => null },
}));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => vi.fn(), useSettings: () => ({ status: "loading" }), usePaseo: () => ({}), useHosts: () => [], getPaseoClient: () => null }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyText: vi.fn(), Icon: "Icon", Markdown: "Markdown", Modal: Object.assign("Modal", { Content: "ModalContent" }), ScrollView: "ScrollView",
  SettingsAction: "SettingsAction", SettingsCard: "SettingsCard", SettingsRow: "SettingsRow", SettingsSection: "SettingsSection", SettingsSwitch: "SettingsSwitch", TextInput: "TextInput", useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
vi.mock("../client/ui/Menu", () => ({ useMenu: () => ({ open: mocks.menu }), measureAnchor: async () => ({ x: 0, y: 0, width: 24, height: 24 }), contextMenuProps: () => ({}) }));
vi.mock("../client/useChat", () => ({ useChat: () => ({ entries: [], loading: false, hasOlder: false }) }));
vi.mock("../client/chat/Permission", () => ({ PermissionCard: "PermissionCard" }));
vi.mock("../client/genui", () => ({ GenUiBlock: "GenUiBlock" }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: { pendingPermissions: [] } }), useQueries: () => [], useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock("../client/web", async (original) => ({
  ...await original<object>(), measureWebRowTop: () => null, scrollWebListToOffset: mocks.offset, scrollWebListToEnd: mocks.end, prefersReducedMotion: () => mocks.reduced,
}));

import { GroupChatPane, type GroupChatPaneProps } from "../client/group/GroupChatPane";
import { GroupRightDrawer } from "../client/group/GroupRightDrawer";
import { TurnProgressRail } from "../client/chat/TurnProgressRail";
import { ScrollToBottomButton } from "../client/chat/ScrollToBottomButton";
import { clearGroupViewMemory, getGroupDrawer, setGroupDrawer } from "../client/lib/view-memory";
import { clearScrollMemory, groupScrollMemoryKey, setScrollMemory } from "../client/lib/scroll-memory";

const colors = new Proxy({}, { get: () => "CanvasText" }) as never;
const trees: ReactTestRenderer[] = [];
async function mount(element: Parameters<typeof create>[0]) {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(element, { createNodeMock: (node) => node.type === "ScrollView" ? { getScrollableNode: () => null } : null }); });
  trees.push(tree);
  return tree;
}
afterEach(async () => {
  await act(async () => { for (const tree of trees.splice(0)) tree.unmount(); });
  clearScrollMemory();
  clearGroupViewMemory("host", "room-v53");
  clearGroupViewMemory("other-host", "room-v53");
  mocks.menu.mockClear(); mocks.offset.mockClear(); mocks.end.mockClear(); mocks.reduced = false;
});
function props(): GroupChatPaneProps {
  return {
    colors, hostId: "host", roomId: "room-v53", loading: false, bots: [], groups: [], loopCap: 3, localApi: null, compact: false, bottomInset: 0,
    snapshot: GroupRoomSnapshotSchema.parse({
      room: { id: "room-v53", name: "测试群", primaryBotId: "bot-a", members: [{ botId: "bot-a", agentId: "agent-a", joinedAt: "2026-01-01" }], createdAt: "2026-01-01", updatedAt: "2026-01-01" },
      messages: [
        { id: "u1", roomId: "room-v53", seq: 1, kind: "user", text: "第一问", createdAt: "2026-01-01" },
        { id: "u2", roomId: "room-v53", seq: 2, kind: "user", text: "第二问", createdAt: "2026-01-02" },
        { id: "b1", roomId: "room-v53", seq: 3, kind: "bot", senderBotId: "bot-a", sourceAgentId: "agent-a", text: "正文\n```ui\nText(\"卡片\")\n```", createdAt: "2026-01-02" },
      ], threads: [], library: [],
    }),
    onRenameRoom: vi.fn(), onSendMessage: vi.fn(async () => {}), onSetPrimary: vi.fn(async () => {}), onToggleMemberStatus: vi.fn(async () => {}), onInviteMembers: vi.fn(async () => {}), onRemoveMember: vi.fn(async () => {}), onContinue1v1: vi.fn(async () => {}), onSteerThread: vi.fn(async () => {}), onStopThread: vi.fn(async () => {}), onContinueLoop: vi.fn(async () => {}), onOpenAgentSession: vi.fn(),
  };
}
const pressables = (tree: ReactTestRenderer) => tree.root.findAllByType("Pressable" as never);

describe("v5.3 群聊组件", () => {
  it("GenUI 开关、作用域、发送与成员原生会话跳转", async () => {
    const p = props();
    const tree = await mount(createElement(GroupChatPane, p));
    expect(tree.root.findAllByType("GenUiBlock" as never)).toHaveLength(0);
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, enableGenUi: true })));
    const block = tree.root.findByType("GenUiBlock" as never);
    expect(JSON.parse(block.props.stateKey)).toEqual(["host", "room-v53", "b1", 0]);
    expect(JSON.parse(block.props.hostKey)).toEqual(["host", "room-v53", "bot-a"]);
    expect(block.props.agentId).toBe("agent-a");
    await act(async () => { await block.props.onSend("交互回复"); block.props.onOpenInPaseo(); });
    expect(p.onSendMessage).toHaveBeenCalledWith("room-v53", "交互回复", []);
    expect(p.onOpenAgentSession).toHaveBeenCalledWith("bot-a", "agent-a");
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, hostId: "other-host", enableGenUi: true })));
    expect(JSON.parse(tree.root.findByType("GenUiBlock" as never).props.stateKey)[0]).toBe("other-host");
  });

  it("同成员多个消息/块共享会话 hostKey，但块状态与群、宿主、发送者隔离", async () => {
    const p = props();
    const first = { ...p.snapshot!.messages[2]!, text: "```ui\nText(\"一\")\n```\n```ui\nText(\"二\")\n```" };
    p.snapshot!.messages = [first, { ...first, id: "b2" }, { ...first, id: "b3", senderBotId: "bot-b" }];
    const tree = await mount(createElement(GroupChatPane, { ...p, enableGenUi: true }));
    const blocks = () => tree.root.findAllByType("GenUiBlock" as never);
    expect(new Set(blocks().map((block) => block.props.stateKey)).size).toBe(6);
    expect(blocks()[0]!.props.hostKey).toBe(blocks()[3]!.props.hostKey);
    expect(blocks()[0]!.props.hostKey).not.toBe(blocks()[4]!.props.hostKey);
    const originalKey = blocks()[0]!.props.hostKey;
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, hostId: "other-host", enableGenUi: true })));
    expect(blocks()[0]!.props.hostKey).not.toBe(originalKey);
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, roomId: "other-room", enableGenUi: true })));
    expect(blocks()[0]!.props.hostKey).not.toBe(originalKey);
  });

  it("抽屉同步恢复、关闭写回，其他宿主不串态", async () => {
    setGroupDrawer("host", "room-v53", "members");
    const p = props();
    const tree = await mount(createElement(GroupChatPane, p));
    expect(tree.root.findByType(GroupRightDrawer).props.mode).toBe("members");
    await act(async () => tree.root.findByType(GroupRightDrawer).props.onClose());
    expect(getGroupDrawer("host", "room-v53")).toBeNull();
    setGroupDrawer("host", "room-v53", "threads");
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, hostId: "other-host" })));
    expect(tree.root.findAllByType(GroupRightDrawer)).toHaveLength(0);
    await act(async () => tree.update(createElement(GroupChatPane, p)));
    expect(tree.root.findByType(GroupRightDrawer).props.mode).toBe("threads");
  });

  it("桌面宽度门槛、回合点击滚动、回底阈值与新增消息提示", async () => {
    const p = props();
    const tree = await mount(createElement(GroupChatPane, p));
    const scroll = tree.root.findAllByType("ScrollView" as never).find((node) => node.props.onContentSizeChange)!;
    const stream = tree.root.findAllByType("View" as never).find((node) => node.props.onWheel && node.props.onLayout)!;
    await act(async () => stream.props.onLayout({ nativeEvent: { layout: { width: 719 } } }));
    expect(tree.root.findAllByType(TurnProgressRail)).toHaveLength(0);
    await act(async () => stream.props.onLayout({ nativeEvent: { layout: { width: 800 } } }));
    const rows = tree.root.findAllByType("View" as never).filter((node) => node.props.dataSet?.rowKey);
    await act(async () => { rows[0]!.props.onLayout({ nativeEvent: { layout: { y: 20 } } }); rows[1]!.props.onLayout({ nativeEvent: { layout: { y: 200 } } }); });
    await act(async () => scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 600 }, contentSize: { height: 1000 }, layoutMeasurement: { height: 400 } } }));
    await act(async () => tree.root.findByType(TurnProgressRail).props.onJump("u2"));
    expect(mocks.offset).toHaveBeenLastCalledWith(expect.anything(), 184, true);
    await act(async () => scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 519 }, contentSize: { height: 1000 }, layoutMeasurement: { height: 400 } } }));
    expect(tree.root.findByType(ScrollToBottomButton).props.visible).toBe(true);
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, snapshot: { ...p.snapshot!, messages: [...p.snapshot!.messages, { ...p.snapshot!.messages[2]!, id: "b2" }] } })));
    expect(tree.root.findByType(ScrollToBottomButton).props.hasUnreadDot).toBe(true);
    await act(async () => tree.root.findByType(ScrollToBottomButton).props.onPress());
    expect(tree.root.findByType(ScrollToBottomButton).props.visible).toBe(false);
    expect(tree.root.findByType(ScrollToBottomButton).props.hasUnreadDot).toBe(false);
  });

  it("平滑回底期间内容增长仍跟随，下滚和点击不取消，主动上滚才取消", async () => {
    const tree = await mount(createElement(GroupChatPane, props()));
    const scroll = tree.root.findAllByType("ScrollView" as never).find((node) => node.props.onContentSizeChange)!;
    const stream = tree.root.findAllByType("View" as never).find((node) => node.props.onWheel && node.props.onLayout)!;
    const emit = (y: number, height = 1400) => scroll.props.onScroll({ nativeEvent: { contentOffset: { y }, contentSize: { height }, layoutMeasurement: { height: 400 } } });
    await act(async () => { stream.props.onWheel({ deltaY: -1 }); emit(100); });
    await act(async () => tree.root.findByType(ScrollToBottomButton).props.onPress());
    await act(async () => { stream.props.onWheel({ deltaY: 1 }); stream.props.onPointerDown(); stream.props.onPointerUp(); emit(200); });
    expect(tree.root.findByType(ScrollToBottomButton).props.visible).toBe(false);
    mocks.end.mockClear();
    await act(async () => scroll.props.onContentSizeChange(800, 1800));
    expect(mocks.end).toHaveBeenCalledWith(expect.anything(), false);
    await act(async () => emit(300, 1800));
    expect(tree.root.findByType(ScrollToBottomButton).props.visible).toBe(false);
    await act(async () => { stream.props.onWheel({ deltaY: -1 }); emit(250, 1800); });
    expect(tree.root.findByType(ScrollToBottomButton).props.visible).toBe(true);
    mocks.end.mockClear();
    await act(async () => scroll.props.onContentSizeChange(800, 2000));
    expect(mocks.end).not.toHaveBeenCalled();
  });

  it("触摸上滚与键盘回溯可取消回底，减弱动效时立即滚底", async () => {
    const tree = await mount(createElement(GroupChatPane, props()));
    const scroll = tree.root.findAllByType("ScrollView" as never).find((node) => node.props.onContentSizeChange)!;
    const stream = tree.root.findAllByType("View" as never).find((node) => node.props.onWheel && node.props.onLayout)!;
    const emit = () => scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 100 }, contentSize: { height: 1400 }, layoutMeasurement: { height: 400 } } });
    const button = () => tree.root.findByType(ScrollToBottomButton);
    await act(async () => button().props.onPress());
    await act(async () => {
      stream.props.onTouchStart({ nativeEvent: { touches: [{ pageY: 100 }] } });
      stream.props.onTouchMove({ nativeEvent: { touches: [{ pageY: 80 }] } });
      emit();
    });
    expect(button().props.visible).toBe(false);
    await act(async () => { stream.props.onTouchMove({ nativeEvent: { touches: [{ pageY: 120 }] } }); emit(); });
    expect(button().props.visible).toBe(true);
    await act(async () => button().props.onPress());
    await act(async () => { stream.props.onKeyDown({ key: "Home", target: { tagName: "TEXTAREA" } }); emit(); });
    expect(button().props.visible).toBe(false);
    await act(async () => { stream.props.onKeyDown({ key: "PageUp", target: { tagName: "DIV" } }); emit(); });
    expect(button().props.visible).toBe(true);
    mocks.reduced = true;
    await act(async () => button().props.onPress());
    expect(mocks.end).toHaveBeenLastCalledWith(expect.anything(), false);
    expect(button().props.visible).toBe(false);
  });

  it("首次加载恢复快照不算未读；等长新 ID 和原位 pending 完成算未读", async () => {
    const p = props();
    setScrollMemory(groupScrollMemoryKey(p.roomId, p.hostId), { mode: "offset", scrollTop: 100 });
    const tree = await mount(createElement(GroupChatPane, { ...p, snapshot: null, loading: true }));
    await act(async () => tree.update(createElement(GroupChatPane, p)));
    const button = () => tree.root.findByType(ScrollToBottomButton);
    expect(button().props.hasUnreadDot).toBe(false);
    const messages = p.snapshot!.messages.map((message, index) => index === 2 ? { ...message, id: "new-id", pending: true } : message);
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, snapshot: { ...p.snapshot!, messages } })));
    expect(button().props.hasUnreadDot).toBe(true);
    await act(async () => button().props.onPress());
    const scroll = tree.root.findAllByType("ScrollView" as never).find((node) => node.props.onContentSizeChange)!;
    const stream = tree.root.findAllByType("View" as never).find((node) => node.props.onWheel && node.props.onLayout)!;
    await act(async () => {
      stream.props.onWheel({ deltaY: -1 });
      scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 100 }, contentSize: { height: 1400 }, layoutMeasurement: { height: 400 } } });
    });
    messages[2]!.text = "流式内容";
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, snapshot: { ...p.snapshot!, messages } })));
    expect(button().props.hasUnreadDot).toBe(false);
    messages[2]!.pending = false;
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, snapshot: { ...p.snapshot!, messages } })));
    expect(button().props.hasUnreadDot).toBe(true);
  });

  it("短内容导航不误显回底，附件独占消息也有外层高亮", async () => {
    const p = props();
    p.snapshot!.messages[0]!.text = "";
    p.snapshot!.messages[0]!.attachments = [{ id: "a", kind: "text", name: "note.txt", text: "附件", size: 6 }];
    const tree = await mount(createElement(GroupChatPane, p));
    const scroll = tree.root.findAllByType("ScrollView" as never).find((node) => node.props.onContentSizeChange)!;
    const stream = tree.root.findAllByType("View" as never).find((node) => node.props.onWheel && node.props.onLayout)!;
    await act(async () => {
      stream.props.onLayout({ nativeEvent: { layout: { width: 800 } } });
      scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 0 }, contentSize: { height: 480 }, layoutMeasurement: { height: 400 } } });
    });
    const row = tree.root.findAllByType("View" as never).find((node) => node.props.dataSet?.rowKey === "u1")!;
    await act(async () => row.props.onLayout({ nativeEvent: { layout: { y: 20 } } }));
    await act(async () => tree.root.findByType(TurnProgressRail).props.onJump("u1"));
    expect(tree.root.findByType(ScrollToBottomButton).props.visible).toBe(false);
    expect(row.props.style.borderWidth).toBe(1);
    expect(row.props.style.borderColor).toBe("CanvasText");
  });

  it("只有主线审批时胶囊打开成员；工作项审批打开线程并使用主题警告色", async () => {
    const p = props();
    const theme = { statusWarning: "warning-token", statusDanger: "danger-token", accent: "accent-token" };
    p.colors = new Proxy(theme, { get: (target, key) => target[key as keyof typeof theme] ?? "CanvasText" }) as never;
    p.snapshot!.permissionBotIds = ["bot-a"];
    const tree = await mount(createElement(GroupChatPane, p));
    const capsule = () => pressables(tree).find((node) => typeof node.props.style === "function" && node.props.style({ pressed: false }).borderColor === "warning-token")!;
    expect(capsule().findByType("Text" as never).props.style.color).toBe("warning-token");
    await act(async () => capsule().props.onPress());
    expect(tree.root.findByType(GroupRightDrawer).props.mode).toBe("members");
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, snapshot: { ...p.snapshot!, threads: [{ id: "t", status: "permission" } as never] } })));
    await act(async () => capsule().props.onPress());
    expect(tree.root.findByType(GroupRightDrawer).props.mode).toBe("threads");
  });

  it("成员明面执行记录入口与菜单去重，无记录置灰", async () => {
    const p = props();
    setGroupDrawer("host", "room-v53", "members");
    const tree = await mount(createElement(GroupChatPane, p));
    const record = pressables(tree).find((node) => node.findAllByType("Text" as never).some((text) => text.props.children === "Execution history"))!;
    expect(record.props.disabled).toBe(false);
    await act(async () => record.props.onPress());
    expect(p.onOpenAgentSession).toHaveBeenCalledWith("bot-a", "agent-a");
    const drawer = tree.root.findByType(GroupRightDrawer);
    expect(drawer.findAllByType("Icon" as never).filter((icon) => icon.props.name === "MoreHorizontal")).toHaveLength(0);
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, snapshot: { ...p.snapshot!, room: { ...p.snapshot!.room, primaryBotId: null, members: [{ ...p.snapshot!.room.members[0]!, agentId: null }] } } })));
    const disabled = pressables(tree).find((node) => node.findAllByType("Text" as never).some((text) => text.props.children === "Execution history"))!;
    expect(disabled.props.disabled).toBe(true);
    const more = pressables(tree).find((node) => node.findAllByType("Icon" as never).some((icon) => icon.props.name === "MoreHorizontal"))!;
    await act(async () => more.props.onPress());
    expect(mocks.menu.mock.calls[0]![0].entries).toHaveLength(1);
    expect(mocks.menu.mock.calls[0]![0].entries[0].icon).toBe("Crown");
  });
});
