import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatStream, type ChatStreamProps } from "../client/chat/Stream";
import { clearScrollMemory } from "../client/lib/scroll-memory";
import type { ChatState } from "../client/useChat";

const mocked = vi.hoisted(() => ({
  list: { scrollToOffset: vi.fn(), scrollToIndex: vi.fn(), scrollToEnd: vi.fn() },
  webList: { getScrollableNode: vi.fn() },
  measuredEnd: vi.fn(),
  scrollOffset: vi.fn(),
  scrollRow: vi.fn(() => true),
  measureRowTop: vi.fn<(list: unknown, key: string) => number | null>(() => null),
  resize: null as (() => void) | null,
  disconnect: vi.fn(),
  toast: { show: vi.fn(), error: vi.fn() },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web" }, View: "View", Text: "Text", Pressable: "Pressable", ActivityIndicator: "ActivityIndicator",
  Animated: { Value: class { setValue() {} }, View: "AnimatedView", timing: () => ({ start: (done: (state: { finished: boolean }) => void) => done({ finished: true }), stop: () => {} }) },
}));
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const React = await import("react");
  return {
    FlatList: React.forwardRef((props: object, ref) => { React.useImperativeHandle(ref, () => mocked.list); return React.createElement("FlatList", props); }),
    ScrollView: React.forwardRef((props: object, ref) => { React.useImperativeHandle(ref, () => mocked.webList); return React.createElement("ScrollView", props); }),
    Icon: "Icon", useToast: () => mocked.toast,
  };
});
vi.mock("../client/chat/Permission", () => ({ PermissionCard: "PermissionCard" }));
vi.mock("../client/chat/FindBar", () => ({ FindBar: "FindBar" }));
vi.mock("../client/chat/stream/rows", () => ({ CompletedTurnFooter: "CompletedTurnFooter", RowContent: "RowContent", RowFrame: "RowFrame", WorkingIndicator: "WorkingIndicator" }));
vi.mock("../client/chat/stream/ui", () => ({ SecondaryButton: "SecondaryButton" }));
vi.mock("../client/native", () => ({ CONTENT_MAX_WIDTH: 800, nativeTokens: () => ({ dark: true }) }));
vi.mock("../client/typography", () => ({ ui: (size: number) => size }));
vi.mock("../client/speech", () => ({ canSpeak: false, speak: vi.fn(), stopSpeaking: vi.fn() }));
vi.mock("../client/sent-attachments", () => ({ sentAttachments: () => [] }));
vi.mock("../client/ui/Tooltip", () => ({ tooltip: () => ({}) }));
vi.mock("../client/web", () => ({
  measureWebRowTop: mocked.measureRowTop,
  scrollWebListToEnd: mocked.measuredEnd,
  scrollWebListToOffset: mocked.scrollOffset,
  scrollWebRowIntoView: mocked.scrollRow,
  watchWebListSize: (_list: unknown, changed: () => void) => { mocked.resize = changed; changed(); return mocked.disconnect; },
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReactTestRenderer | undefined;
beforeEach(() => { vi.clearAllMocks(); mocked.resize = null; clearScrollMemory(); });
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; });

const entries = [
  { seqStart: 1, seqEnd: 1, timestamp: new Date(0).toISOString(), provider: "claude", item: { type: "user_message", text: "old prompt" } },
  { seqStart: 2, seqEnd: 2, timestamp: new Date(1).toISOString(), provider: "claude", item: { type: "assistant_message", text: "latest answer" } },
] as ChatState["entries"];

async function mount(overrides: Partial<ChatStreamProps> = {}) {
  const chat: ChatState = { entries, agent: null, loading: false, error: null, hasOlder: true, loadingOlder: false, retrying: false, loadOlder: vi.fn(), retry: vi.fn() };
  const props: ChatStreamProps = { colors: {} as ChatStreamProps["colors"], chat, api: null, agentId: "chat", compact: false, platform: "web", typeVersion: 0, ...overrides };
  await act(async () => { root = create(<ChatStream {...props} />); });
  return {
    props,
    list: () => root!.root.findByType((props.platform === "web" ? "ScrollView" : "FlatList") as never).props,
    surface: () => root!.root.findAllByType("View" as never)[0]!.props,
    update: async (patch: Partial<ChatStreamProps>) => { Object.assign(props, patch); await act(async () => { root!.update(<ChatStream {...props} />); }); },
  };
}

const scrolled = (offset = 0, height = 2000, viewport = 500) => ({ nativeEvent: { contentOffset: { y: offset }, contentSize: { height }, layoutMeasurement: { height: viewport } } });

describe("opening chat scroll position", () => {
  it("keeps following late measurements after an initial estimated scroll lands above the end", async () => {
    const view = await mount();
    await act(async () => { view.list().onLayout({ nativeEvent: { layout: { height: 500 } } }); view.list().onScroll(scrolled(1100)); });
    mocked.measuredEnd.mockClear();
    await act(async () => { view.list().onContentSizeChange(800, 2300); mocked.resize?.(); });
    expect(mocked.measuredEnd).toHaveBeenCalledTimes(2);
    expect(view.props.chat.loadOlder).not.toHaveBeenCalled();
    expect(mocked.list.scrollToEnd).not.toHaveBeenCalled();
  });

  it.each(["onWheel", "onTouchStart", "onPointerDown"])("lets deliberate %s scrolling leave the bottom and load older history", async (event) => {
    const view = await mount();
    await act(async () => { view.surface()[event](); view.list().onScroll(scrolled()); });
    mocked.measuredEnd.mockClear();
    await act(async () => { mocked.resize?.(); });
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
    expect(view.props.chat.loadOlder).toHaveBeenCalledOnce();
  });

  it("stops initial following for a scrolling key, including React Native event shape", async () => {
    const view = await mount();
    await act(async () => { view.surface().onKeyDown({ nativeEvent: { key: "PageUp" } }); view.list().onScroll(scrolled(800)); });
    mocked.measuredEnd.mockClear();
    mocked.resize?.();
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
  });

  it("keeps loading older history when a short list cannot fill the viewport", async () => {
    const view = await mount();
    await act(async () => { view.list().onLayout({ nativeEvent: { layout: { height: 500 } } }); view.list().onContentSizeChange(800, 200); });
    expect(view.props.chat.loadOlder).toHaveBeenCalledOnce();
  });

  it("re-enables bottom following when the reader presses Scroll to bottom", async () => {
    const view = await mount();
    await act(async () => { view.surface().onWheel(); view.list().onScroll(scrolled(800)); });
    const button = root!.root.findByProps({ accessibilityLabel: "Scroll to bottom" });
    await act(async () => { button.props.onPress(); });
    expect(mocked.measuredEnd).toHaveBeenLastCalledWith(mocked.webList, true);
    mocked.measuredEnd.mockClear();
    await act(async () => { view.list().onScroll(scrolled(1100)); mocked.resize?.(); });
    expect(mocked.measuredEnd).toHaveBeenCalledOnce();
  });

  it("lets a search reveal override opening follow so later layout cannot hide the result", async () => {
    await mount({ findOpen: true });
    await act(async () => { root!.root.findByType("FindBar" as never).props.onQuery("old prompt"); });
    expect(mocked.scrollRow).toHaveBeenCalledWith(mocked.webList, "e1", false);
    mocked.measuredEnd.mockClear();
    mocked.resize?.();
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
  });

  it("lets a saved-message reveal override opening follow", async () => {
    const view = await mount();
    const bookmark = { botId: "bot", hostId: "host", chatId: "chat", rowKey: "e1", role: "user" as const, messageAt: 0, chatTitle: "chat", createdAt: new Date(0).toISOString() };
    const complete = vi.fn();
    await view.update({ chat: { ...view.props.chat, agent: { status: "idle", pendingPermissions: [] } as unknown as NonNullable<ChatState["agent"]> }, revealBookmark: bookmark, onRevealComplete: complete });
    expect(mocked.scrollRow).toHaveBeenCalledWith(mocked.webList, "e1", false);
    expect(complete).toHaveBeenCalled();
    mocked.measuredEnd.mockClear();
    mocked.resize?.();
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
  });

  it("uses ScrollView with data-row-key on web and keeps inverted FlatList on native", async () => {
    const webView = await mount();
    expect(root!.root.findAllByType("FlatList" as never)).toHaveLength(0);
    expect(root!.root.findAllByType("ScrollView" as never)).toHaveLength(1);
    const rowViews = root!.root.findAllByType("View" as never).filter((node) => node.props.dataSet?.rowKey);
    expect(rowViews.map((node) => node.props.dataSet.rowKey)).toEqual(["e1", "e2"]);
    expect(webView.surface().style).toMatchObject({ minHeight: 0, overflow: "hidden" });
    await act(async () => { root!.unmount(); });
    root = undefined;
    expect(mocked.disconnect).toHaveBeenCalledOnce();
    mocked.measuredEnd.mockClear();
    mocked.resize = null;
    const nativeView = await mount({ platform: "ios" });
    expect(nativeView.list().inverted).toBe(true);
    expect(mocked.resize).toBeNull();
    await act(async () => { nativeView.list().onScroll(scrolled(100)); });
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
  });

  it("pauses web scroll mutations while hidden and restores bottom or reading offset on return", async () => {
    const view = await mount({ visible: true });
    mocked.measuredEnd.mockClear();
    mocked.scrollOffset.mockClear();
    // 隐藏态下的 scroll/contentSizeChange 不会破坏贴底状态或触发滚动。
    await view.update({ visible: false });
    await act(async () => {
      view.list().onScroll(scrolled(0, 2000, 0));
      view.list().onContentSizeChange(800, 2400);
    });
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
    expect(mocked.scrollOffset).not.toHaveBeenCalled();
    // 切回可见时，之前在贴底态则自动恢复贴底。
    await view.update({ visible: true });
    expect(mocked.measuredEnd).toHaveBeenCalledWith(mocked.webList, false);

    // 上滚阅读历史到 420 后隐藏再切回，应恢复到 420 而不是拉回底部。
    await act(async () => {
      view.surface().onWheel();
      view.list().onScroll(scrolled(420, 2400, 500));
    });
    mocked.measuredEnd.mockClear();
    mocked.scrollOffset.mockClear();
    await view.update({ visible: false });
    await view.update({ visible: true });
    expect(mocked.scrollOffset).toHaveBeenCalledWith(mocked.webList, 420, false);
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
  });

  it("compensates scrollTop by content height delta when older history prepends on web", async () => {
    const view = await mount();
    await act(async () => {
      view.surface().onWheel();
      view.list().onScroll(scrolled(40, 2000, 500));
    });
    expect(view.props.chat.loadOlder).toHaveBeenCalledOnce();
    mocked.scrollOffset.mockClear();
    const olderEntry = { seqStart: 0, seqEnd: 0, timestamp: new Date(-1000).toISOString(), provider: "claude", item: { type: "user_message", text: "earlier prompt" } };
    await view.update({ chat: { ...view.props.chat, entries: [olderEntry, ...entries] as ChatState["entries"] } });
    await act(async () => {
      view.list().onContentSizeChange(800, 2600);
    });
    expect(mocked.scrollOffset).toHaveBeenCalledWith(mocked.webList, 640, false);
  });

  it("compensates only the 600px prepended delta (640px, not 720px) when prepending 600px and growing tail by 80px in the same batch", async () => {
    let rowTop = 100;
    mocked.measureRowTop.mockImplementation((_list, key) => (key === "e1" ? rowTop : null));
    const view = await mount();
    await act(async () => {
      view.surface().onWheel();
      view.list().onScroll(scrolled(40, 2000, 500));
    });
    expect(view.props.chat.loadOlder).toHaveBeenCalledOnce();
    mocked.scrollOffset.mockClear();
    mocked.measuredEnd.mockClear();

    // 同一批次：上方前插 600px（锚点行 e1 相对容器顶部由 100 移至 700），同时尾部追加 80px（总高 2000 -> 2680）。
    rowTop = 700;
    const olderEntry = { seqStart: 0, seqEnd: 0, timestamp: new Date(-1000).toISOString(), provider: "claude", item: { type: "user_message", text: "earlier prompt" } };
    const tailEntry = { seqStart: 3, seqEnd: 3, timestamp: new Date(2).toISOString(), provider: "claude", item: { type: "assistant_message", text: "streamed tail chunk" } };
    await view.update({ chat: { ...view.props.chat, entries: [olderEntry, ...entries, tailEntry] as ChatState["entries"] } });
    await act(async () => {
      view.list().onContentSizeChange(800, 2680);
    });
    expect(mocked.scrollOffset).toHaveBeenCalledTimes(1);
    expect(mocked.scrollOffset).toHaveBeenCalledWith(mocked.webList, 640, false);
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
  });

  it("keeps scrollTop at 40px when tail grows by 80px without prepending older rows", async () => {
    const view = await mount();
    await act(async () => {
      view.surface().onWheel();
      view.list().onScroll(scrolled(40, 2000, 500));
    });
    expect(view.props.chat.loadOlder).toHaveBeenCalledOnce();
    mocked.scrollOffset.mockClear();
    mocked.measuredEnd.mockClear();
    // 仅尾部流式增长 80px，没有在顶部前插旧行时，不得修改 scrollTop。
    const tailEntry = { seqStart: 3, seqEnd: 3, timestamp: new Date(2).toISOString(), provider: "claude", item: { type: "assistant_message", text: "streamed tail chunk" } };
    await view.update({ chat: { ...view.props.chat, entries: [...entries, tailEntry] as ChatState["entries"] } });
    await act(async () => {
      view.list().onContentSizeChange(800, 2080);
    });
    expect(mocked.scrollOffset).not.toHaveBeenCalled();
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
  });

  it("preserves reading offset 420px when a user message arrives while hidden", async () => {
    const view = await mount({ visible: true });
    await act(async () => {
      view.surface().onWheel();
      view.list().onScroll(scrolled(420, 2400, 500));
    });
    mocked.measuredEnd.mockClear();
    mocked.scrollOffset.mockClear();

    await view.update({ visible: false });
    const newUserEntry = { seqStart: 3, seqEnd: 3, timestamp: new Date(2).toISOString(), provider: "claude", item: { type: "user_message", text: "follow up while hidden" } };
    await view.update({ chat: { ...view.props.chat, entries: [...entries, newUserEntry] as ChatState["entries"] } });
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
    expect(mocked.scrollOffset).not.toHaveBeenCalled();

    await view.update({ visible: true });
    expect(mocked.scrollOffset).toHaveBeenCalledWith(mocked.webList, 420, false);
    expect(mocked.measuredEnd).not.toHaveBeenCalled();
  });

  it("Round5 P2-3: locates valid bookmark target row in ChatStream and reports GenUI-hidden bookmark without false missing-history error", async () => {
    const onRevealComplete = vi.fn();
    const agent = { status: "idle", pendingPermissions: [] } as unknown as ChatState["agent"];
    // 1) 定位真实可见消息 e2
    await mount({
      chat: { entries, agent, loading: false, error: null, hasOlder: false, loadingOlder: false, retrying: false, loadOlder: vi.fn(), retry: vi.fn() },
      revealBookmark: {
        botId: "bot-1",
        hostId: "local",
        chatId: "chat",
        rowKey: "e2",
        role: "assistant",
        chatTitle: "Chat",
        messageAt: 1,
        createdAt: new Date(10).toISOString(),
      },
      onRevealComplete,
    });
    expect(mocked.scrollRow).toHaveBeenCalledWith(mocked.webList, "e2", false);
    expect(mocked.toast.error).not.toHaveBeenCalled();
    expect(onRevealComplete).toHaveBeenCalledTimes(1);

    // 2) GenUI 开关关闭时打开收藏的 genui-text 插件消息，应提示开启 GenUI 而非“已不在会话历史中”
    await act(async () => root!.unmount());
    root = undefined;
    mocked.toast.show.mockClear();
    mocked.toast.error.mockClear();
    onRevealComplete.mockClear();
    const genuiEntry = {
      seqStart: 9,
      seqEnd: 9,
      timestamp: new Date(9000).toISOString(),
      provider: "claude",
      item: { type: "plugin", pluginId: "genui", kind: "genui-text", version: 1, data: { text: "GenUI 卡片文案" } },
    };
    await mount({
      enableGenUi: false,
      chat: { entries: [genuiEntry] as unknown as ChatState["entries"], agent, loading: false, error: null, hasOlder: false, loadingOlder: false, retrying: false, loadOlder: vi.fn(), retry: vi.fn() },
      revealBookmark: {
        botId: "bot-1",
        hostId: "local",
        chatId: "chat",
        rowKey: "e9",
        role: "assistant",
        chatTitle: "Chat",
        messageAt: 9000,
        createdAt: new Date(9010).toISOString(),
      },
      onRevealComplete,
    });
    expect(mocked.toast.error).not.toHaveBeenCalled();
    expect(mocked.toast.show).toHaveBeenCalledTimes(1);
    expect(onRevealComplete).toHaveBeenCalledTimes(1);
  });

  it("Round5 P2-2: preserves FindBar position=1/total=1 when active match reconciles from optimistic:local1 to e11", async () => {
    const pendingEntries = [
      {
        seqStart: 900_000_000,
        seqEnd: 900_000_000,
        timestamp: new Date(1000).toISOString(),
        provider: "optimistic",
        item: { type: "user_message", text: "find NEEDLE here", messageId: "local1", clientMessageId: "local1", optimisticStatus: "sending" },
      },
    ] as unknown as ChatState["entries"];
    const view = await mount({
      findOpen: true,
      chat: { entries: pendingEntries, agent: null, loading: false, error: null, hasOlder: false, loadingOlder: false, retrying: false, loadOlder: vi.fn(), retry: vi.fn() },
    });
    const findBarBefore = root!.root.findByType("FindBar" as never);
    await act(async () => {
      findBarBefore.props.onQuery("NEEDLE");
    });
    expect(root!.root.findByType("FindBar" as never).props.position).toBe(1);
    expect(root!.root.findByType("FindBar" as never).props.total).toBe(1);

    // 服务端落盘回填，rowKey 从 optimistic:local1 变为 e11（provider 改写 messageId）
    const realEntries = [
      {
        seqStart: 11,
        seqEnd: 11,
        timestamp: new Date(1050).toISOString(),
        provider: "claude",
        item: { type: "user_message", text: "find NEEDLE here", messageId: "provider-11" },
      },
    ] as unknown as ChatState["entries"];
    await view.update({
      matchedMessageIds: new Map([["e11", "local1"]]),
      chat: { ...view.props.chat, entries: realEntries },
    });
    expect(root!.root.findByType("FindBar" as never).props.position).toBe(1);
    expect(root!.root.findByType("FindBar" as never).props.total).toBe(1);
  });

  it("v5.1 PRD 2.4: remembers reading offset across unmount/remount and restores bottom on submitNonce", async () => {
    const view = await mount({ hostKey: "host-a", botId: "bot-1", agentId: "chat-mem" });
    await act(async () => {
      view.surface().onWheel();
      view.list().onScroll(scrolled(360, 2400, 500));
    });
    await act(async () => { root!.unmount(); });
    root = undefined;
    mocked.measuredEnd.mockClear();
    mocked.scrollOffset.mockClear();

    // 重新挂载同一会话，应恢复到 360px 而不是重置到底部
    const remounted = await mount({ hostKey: "host-a", botId: "bot-1", agentId: "chat-mem" });
    await act(async () => {
      remounted.list().onContentSizeChange(800, 2400);
    });
    expect(mocked.scrollOffset).toHaveBeenCalledWith(mocked.webList, 360, false);
    expect(mocked.measuredEnd).not.toHaveBeenCalled();

    // 主动发送消息（submitNonce 递增）后滚底并恢复贴底态
    await remounted.update({ submitNonce: 1 });
    expect(mocked.measuredEnd).toHaveBeenCalledWith(mocked.webList, false);
  });
});
