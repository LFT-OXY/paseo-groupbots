import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { GroupRoomSnapshotSchema } from "../shared/group-room";

const mocks = vi.hoisted(() => ({ end: vi.fn(), toast: { show: vi.fn(), error: vi.fn() } }));
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.web ?? options.default },
  ActivityIndicator: "ActivityIndicator", Animated: { Value: class { setValue() {} }, View: "AnimatedView", timing: () => ({ start: (cb: (value: unknown) => void) => cb({ finished: true }), stop: () => {} }) },
  Image: "Image", Linking: { openURL: vi.fn() }, Pressable: "Pressable", ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Text: "Text", TextInput: "TextInput", View: "View", useWindowDimensions: () => ({ width: 1200, height: 800 }),
  AppState: { addEventListener: () => ({ remove: () => {} }) }, NativeModules: {}, TurboModuleRegistry: { get: () => null },
}));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => vi.fn(), useSettings: () => ({ status: "loading" }), usePaseo: () => ({}), useHosts: () => [], getPaseoClient: () => null, openExternalUrl: vi.fn() }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyText: vi.fn(), Icon: "Icon", Markdown: "Markdown", Modal: Object.assign("Modal", { Content: "ModalContent" }), ScrollView: "ScrollView",
  SettingsAction: "SettingsAction", SettingsCard: "SettingsCard", SettingsRow: "SettingsRow", SettingsSection: "SettingsSection", SettingsSwitch: "SettingsSwitch", TextInput: "TextInput", useToast: () => mocks.toast,
}));
vi.mock("../client/ui/Menu", () => ({ useMenu: () => ({ open: vi.fn() }), measureAnchor: async () => ({ x: 0, y: 0, width: 24, height: 24 }), contextMenuProps: () => ({}) }));
vi.mock("../client/useChat", () => ({ useChat: () => ({ entries: [], loading: false, hasOlder: false }) }));
vi.mock("../client/chat/Permission", () => ({ PermissionCard: "PermissionCard" }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: { pendingPermissions: [] } }), useQueries: () => [], useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock("../client/i18n", () => ({ useI18n: () => ({ t: (key: string) => key, bi: (en: string) => en }) }));
vi.mock("../client/web", async (original) => ({
  ...await original<object>(), measureWebRowTop: () => null, scrollWebListToEnd: mocks.end, prefersReducedMotion: () => false,
}));

import { GroupChatPane, type GroupChatPaneProps } from "../client/group/GroupChatPane";
import { ScrollToBottomButton } from "../client/chat/ScrollToBottomButton";
import { clearScrollMemory } from "../client/lib/scroll-memory";
import { clearGroupViewMemory } from "../client/lib/view-memory";
import { clearQueue } from "../client/genui/client/reply-queue";
import { groupSystemText } from "../client/group/v53-view";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const trees: ReactTestRenderer[] = [];
const interactionNodes: { inert: boolean }[] = [];
const colors = new Proxy({}, { get: () => "#555555" }) as never;
function props(): GroupChatPaneProps {
  return {
    colors, hostId: "r2-host", roomId: "room-r2", loading: false, bots: [], groups: [], loopCap: 3, localApi: null, compact: false, bottomInset: 0, enableGenUi: true,
    snapshot: GroupRoomSnapshotSchema.parse({
      room: { id: "room-r2", name: "二轮测试", primaryBotId: "lead", members: [{ botId: "lead", agentId: "r2-agent", joinedAt: "2026-01-01" }], createdAt: "2026-01-01", updatedAt: "2026-01-01" },
      messages: [{ id: "b1", roomId: "room-r2", seq: 1, kind: "bot", senderBotId: "lead", text: '```ui\nStack([Other(label: "反馈")])\n```', createdAt: "2026-01-01" }],
      threads: [], library: [],
    }),
    onRenameRoom: vi.fn(), onSendMessage: vi.fn(async () => {}), onSetPrimary: vi.fn(async () => {}), onToggleMemberStatus: vi.fn(async () => {}), onInviteMembers: vi.fn(async () => {}), onRemoveMember: vi.fn(async () => {}), onContinue1v1: vi.fn(async () => {}), onSteerThread: vi.fn(async () => {}), onStopThread: vi.fn(async () => {}), onContinueLoop: vi.fn(async () => {}),
  };
}
async function mount(p: GroupChatPaneProps) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(GroupChatPane, p), { createNodeMock: node => {
      if (node.type === "ScrollView") return { getScrollableNode: () => null };
      if (node.type === "View" && (node.props as { pointerEvents?: string }).pointerEvents) {
        const element = { inert: false, addEventListener: vi.fn() };
        interactionNodes.push(element);
        return element;
      }
      return null;
    } });
  });
  trees.push(tree);
  return tree;
}
const button = (tree: ReactTestRenderer, label: string) => tree.root.findAllByType("Pressable" as never).find(node => node.findAllByType("Text" as never).some(text => text.props.children === label))!;
function interactionBlocked(node: ReactTestInstance): boolean {
  for (let current: ReactTestInstance | null = node; current; current = current.parent) {
    if (current.props.disabled || current.props.inert || current.props.pointerEvents === "none") return true;
  }
  return false;
}
afterEach(async () => {
  await act(async () => { for (const tree of trees.splice(0)) tree.unmount(); });
  interactionNodes.length = 0;
  clearScrollMemory();
  clearGroupViewMemory("r2-host", "room-r2");
  clearQueue(JSON.stringify(["r2-host", "room-r2", "lead"]));
  clearQueue(`${JSON.stringify(["r2-host", "room-r2", "lead"])}:r2-agent`);
  vi.clearAllMocks();
});

describe("v5.3 二轮群聊真实反例", () => {
  it.each([true, false])("换模后的历史降级卡不导航到新 Agent：显式来源=%s", async explicit => {
    const p = props();
    p.onOpenNativeAgentSession = vi.fn();
    p.snapshot!.messages[0] = { ...p.snapshot!.messages[0]!,
      text: '```ui\nrows = Load("stats.csv")\nTable(["Name"], rows)\n```',
      ...(explicit ? { sourceAgentId: "r2-agent" } : {}),
    };
    const tree = await mount(p);
    const open = () => tree.root.findAllByType("Pressable" as never).find(node => node.props.accessibilityLabel === "genui.openInNative");
    if (explicit) {
      await act(async () => open()!.props.onPress());
      expect(p.onOpenNativeAgentSession).toHaveBeenLastCalledWith("lead", "r2-agent");
      vi.mocked(p.onOpenNativeAgentSession).mockClear();
    } else {
      // 缺少持久来源字段时绝不猜测成员当前主线。
      if (open() && !open()!.props.disabled) await act(async () => open()!.props.onPress());
      expect(p.onOpenNativeAgentSession).not.toHaveBeenCalled();
    }
    const replaced = { ...p, snapshot: { ...p.snapshot!, room: { ...p.snapshot!.room,
      members: p.snapshot!.room.members.map(member => ({ ...member, agentId: "replacement" })),
    } } };
    await act(async () => tree.update(createElement(GroupChatPane, replaced)));
    if (open() && !open()!.props.disabled) await act(async () => open()!.props.onPress());
    expect(p.onOpenNativeAgentSession).not.toHaveBeenCalledWith("lead", "replacement");
    if (explicit) expect(p.onOpenNativeAgentSession).toHaveBeenCalledWith("lead", "r2-agent");
    else expect(p.onOpenNativeAgentSession).not.toHaveBeenCalled();
  });

  it("R4-P2：换模后冷重开历史降级卡，缺省或 null sourceAgentId 均不跳向替代主线", async () => {
    const p = props();
    p.onOpenNativeAgentSession = vi.fn();
    p.snapshot!.room.members = p.snapshot!.room.members.map(member => ({ ...member, agentId: "agent-replacement" }));
    const base = p.snapshot!.messages[0]!;
    p.snapshot!.messages = [
      { ...base, id: "m-explicit", seq: 1, sourceAgentId: "agent-source", text: '```ui\nrows = Load("a.csv")\nTable(["Name"], rows)\n```' },
      { ...base, id: "m-null", seq: 2, sourceAgentId: null, text: '```ui\nrows = Load("b.csv")\nTable(["Name"], rows)\n```' },
      { ...base, id: "m-missing", seq: 3, text: '```ui\nrows = Load("c.csv")\nTable(["Name"], rows)\n```' },
    ];
    const tree = await mount(p);
    const openButtons = tree.root.findAllByType("Pressable" as never).filter(node => node.props.accessibilityLabel === "genui.openInNative");
    // 只有显式 sourceAgentId 的消息暴露可跳转按钮。
    expect(openButtons).toHaveLength(1);
    await act(async () => openButtons[0]!.props.onPress());
    expect(p.onOpenNativeAgentSession).toHaveBeenCalledTimes(1);
    expect(p.onOpenNativeAgentSession).toHaveBeenCalledWith("lead", "agent-source");
  });

  it("同成员换模后，跨卡片暂存选择仍合并为 mine\\n\\nnow", async () => {
    const p = props();
    const source = p.snapshot!.messages[0]!;
    p.snapshot!.messages = [
      { ...source, text: '```ui\nButton("Pick", Queue("mine"))\n```' },
      { ...source, id: "b2", seq: 2, text: '```ui\nButton("Submit", Send("now"))\n```' },
    ];
    const tree = await mount(p);
    await act(async () => button(tree, "Pick").props.onPress());
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, snapshot: { ...p.snapshot!, room: { ...p.snapshot!.room,
      members: p.snapshot!.room.members.map(member => ({ ...member, agentId: "other-provider" })),
    } } })));
    await act(async () => button(tree, "Submit").props.onPress());
    expect(p.onSendMessage).toHaveBeenCalledExactlyOnceWith(p.roomId, "mine\n\nnow", []);
  });

  it.each(["host", "room", "sender"] as const)("稳定回复队列不能跨 %s 串入同 ID 卡片", async axis => {
    const p = props();
    const source = p.snapshot!.messages[0]!;
    p.snapshot!.messages = [
      { ...source, text: '```ui\nButton("Pick", Queue("mine"))\n```' },
      { ...source, id: "b2", seq: 2, text: '```ui\nButton("Submit", Send("now"))\n```' },
    ];
    const tree = await mount(p);
    await act(async () => button(tree, "Pick").props.onPress());
    const roomId = axis === "room" ? "other-room" : p.roomId;
    const sender = axis === "sender" ? "other-member" : "lead";
    const other = { ...p, hostId: axis === "host" ? "other-host" : p.hostId, roomId,
      snapshot: { ...p.snapshot!, room: { ...p.snapshot!.room, id: roomId, primaryBotId: sender,
        members: p.snapshot!.room.members.map(member => ({ ...member, botId: sender })),
      }, messages: p.snapshot!.messages.map(message => ({ ...message, roomId, senderBotId: sender })) },
    };
    await act(async () => tree.update(createElement(GroupChatPane, other)));
    await act(async () => button(tree, "Submit").props.onPress());
    expect(p.onSendMessage).toHaveBeenLastCalledWith(roomId, "now", []);
    await act(async () => tree.update(createElement(GroupChatPane, p)));
    await act(async () => button(tree, "Submit").props.onPress());
    expect(p.onSendMessage).toHaveBeenLastCalledWith(p.roomId, "mine\n\nnow", []);
  });
  it.each(["scroll-first", "size-first"] as const)("平滑回底以最后请求高度跟随增长：%s", async order => {
    const tree = await mount(props());
    const scroll = tree.root.findAllByType("ScrollView" as never).find(node => node.props.onContentSizeChange)!;
    const stream = tree.root.findAllByType("View" as never).find(node => node.props.onWheel)!;
    const emit = (y: number, height: number) => scroll.props.onScroll({ nativeEvent: { contentOffset: { y }, contentSize: { height }, layoutMeasurement: { height: 400 } } });
    await act(async () => { stream.props.onWheel({ deltaY: -1 }); emit(100, 1400); });
    await act(async () => tree.root.findByType(ScrollToBottomButton).props.onPress());
    mocks.end.mockClear();
    await act(async () => {
      if (order === "scroll-first") { emit(600, 1800); scroll.props.onContentSizeChange(800, 1800); }
      else { scroll.props.onContentSizeChange(800, 1800); emit(600, 1800); }
    });
    expect(mocks.end).toHaveBeenCalledExactlyOnceWith(expect.anything(), false);
    await act(async () => { emit(1000, 1800); scroll.props.onContentSizeChange(800, 1800); });
    expect(mocks.end).toHaveBeenCalledTimes(1);
    await act(async () => emit(1100, 2200));
    expect(mocks.end).toHaveBeenCalledTimes(2);
    await act(async () => { emit(1800, 2200); stream.props.onWheel({ deltaY: -1 }); emit(500, 2200); scroll.props.onContentSizeChange(800, 2600); });
    expect(mocks.end).toHaveBeenCalledTimes(2);
    expect(tree.root.findByType(ScrollToBottomButton).props.visible).toBe(true);
  });

  it("已打开的真实 GenUI 在归档后不可鼠标或键盘发送，卡片仍保留", async () => {
    const p = props();
    const tree = await mount(p);
    await act(async () => button(tree, "反馈").props.onPress());
    await act(async () => tree.root.findAllByType("TextInput" as never).find(node => node.props.placeholder === "Tell the agent something else")!.props.onChangeText("不应发送"));
    await act(async () => tree.update(createElement(GroupChatPane, { ...p, snapshot: { ...p.snapshot!, room: { ...p.snapshot!.room, archivedAt: "2026-01-02" } } })));
    const send = button(tree, "Send");
    expect(send).toBeDefined();
    expect(interactionBlocked(send)).toBe(true);
    let webInert = false;
    for (let node: ReactTestInstance | null = send; node; node = node.parent) webInert ||= node.props.inert === true;
    expect(webInert).toBe(true);
    expect(interactionNodes.some(node => node.inert)).toBe(true);
    const block = tree.root.find(node => node.props.language === "ui" && node.props.stateKey === JSON.stringify(["r2-host", "room-r2", "b1", 0]));
    expect(block.props.onSend).toBeUndefined();
    // 即使绕过平台事件分发强行调用控件回调，也不能写入群聊。
    await act(async () => send.props.onPress());
    expect(p.onSendMessage).not.toHaveBeenCalled();
  });

  it("真实 GenUI 发送拒绝仅显示一次错误，保留输入并允许重试", async () => {
    const p = props();
    p.onSendMessage = vi.fn().mockRejectedValueOnce(new Error("r2-send-failed")).mockResolvedValueOnce(undefined);
    const tree = await mount(p);
    await act(async () => button(tree, "反馈").props.onPress());
    const input = () => tree.root.findAllByType("TextInput" as never).find(node => node.props.placeholder === "Tell the agent something else")!;
    await act(async () => input().props.onChangeText("保留反馈"));
    await act(async () => button(tree, "Send").props.onPress());
    expect(p.onSendMessage).toHaveBeenCalledExactlyOnceWith("room-r2", "保留反馈", []);
    expect(mocks.toast.error).toHaveBeenCalledTimes(1);
    expect(input().props.value).toBe("保留反馈");
    await act(async () => button(tree, "Send").props.onPress());
    expect(p.onSendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.toast.error).toHaveBeenCalledTimes(1);
  });

  it("系统模板按完整成员槽替换，另一成员已解析名称 Team lead 不被 lead 污染", () => {
    const bots = new Map([["lead", { name: "产品总管" }], ["worker", { name: "Team lead" }], ["dev.a", { name: "开发" }]]);
    for (const prefix of ["已邀请 ", "已移除 ", "已休眠 ", "已唤醒 ", "主控人已切换为 "]) {
      expect(groupSystemText(`${prefix}lead`, bots)).toBe(`${prefix}产品总管`);
      expect(groupSystemText(`${prefix}Team lead`, bots)).toBe(`${prefix}Team lead`);
    }
    expect(groupSystemText("已邀请 Team lead，前文摘要将在首次响应时同步", bots)).toBe("已邀请 Team lead，前文摘要将在首次响应时同步");
    expect(groupSystemText("已邀请 lead，前文摘要将在首次响应时同步", bots)).toBe("已邀请 产品总管，前文摘要将在首次响应时同步");
    expect(groupSystemText("已邀请 Unknown lead", bots)).toBe("已邀请 Unknown lead");
    expect(groupSystemText("Team lead / lead / dev.a / lead-more", bots)).toBe("Team lead / 产品总管 / 开发 / lead-more");
  });
});
