import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPane } from "../client/ChatPane";
import type { ChatState } from "../client/useChat";
import type { BotHost } from "../client/data";
import { makeBot } from "./helpers";
import type { MessageBookmark } from "../shared/bookmarks";

const mocked = vi.hoisted(() => ({
  toast: { show: vi.fn(), error: vi.fn() },
  changeBookmark: vi.fn(async () => {}),
  bookmarks: [] as MessageBookmark[],
  savedRows: new Set<string>(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: <T,>(spec: { web?: T; default?: T }) => spec.web ?? spec.default },
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  Image: "Image",
  AppState: { addEventListener: () => ({ remove: () => {} }) },
}));

vi.mock("@getpaseo/plugin/client/ui", async () => {
  const React = await import("react");
  const Modal = ({ title, open, children }: { title: string; open: boolean; children?: React.ReactNode }) =>
    open ? React.createElement("Modal", { title }, children) : null;
  Modal.Content = ({ children }: { children?: React.ReactNode }) => React.createElement("ModalContent", null, children);
  return {
    Icon: ({ name }: { name: string }) => React.createElement("Icon", { name }),
    Modal,
    SettingsSection: ({ title, children }: { title: string; children?: React.ReactNode }) => React.createElement("SettingsSection", { title }, children),
    SettingsCard: ({ children }: { children?: React.ReactNode }) => React.createElement("SettingsCard", null, children),
    SettingsInput: () => React.createElement("SettingsInput"),
    SettingsRow: ({ label }: { label: string }) => React.createElement("SettingsRow", { label }),
    SettingsAction: ({ label, actionLabel, onPress }: { label: string; actionLabel: string; onPress(): void }) =>
      React.createElement("SettingsAction", { label, actionLabel, onPress }),
    useToast: () => mocked.toast,
  };
});

vi.mock("@getpaseo/plugin/client", () => ({
  useSettings: () => ({ status: "ready", values: { bots: [], groups: [] } }),
  usePaseo: () => ({ agents: { subscribe: () => () => {}, list: vi.fn() } }),
  useHosts: () => [],
  getPaseoClient: () => null,
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isLoading: false, isError: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock("../client/chat/Stream", async () => {
  const React = await import("react");
  return { ChatStream: () => React.createElement("MockStream") };
});

vi.mock("../client/chat/Composer", async () => {
  const React = await import("react");
  return { Composer: () => React.createElement("MockComposer") };
});

vi.mock("../client/chat/Bookmarks", async () => {
  const actual = await vi.importActual<typeof import("../client/chat/Bookmarks")>("../client/chat/Bookmarks");
  return {
    ...actual,
    useMessageBookmarks: () => ({
      bookmarks: mocked.bookmarks,
      savedRows: mocked.savedRows,
      ready: true,
      change: mocked.changeBookmark,
    }),
  };
});

vi.mock("../client/web", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../client/web")>();
  return { ...actual, listenForFind: () => () => {} };
});

vi.mock("../client/chat/composer/drafts", () => ({
  useDraftStore: () => ({}),
  insertDraftText: vi.fn(async () => {}),
}));

vi.mock("../client/i18n", () => ({
  useI18n: () => ({
    t: (key: string) => key,
    bi: (en: string) => en,
  }),
}));

describe("ChatPane BookmarksSheet mounting (Round4 H1)", () => {
  let root: ReactTestRenderer | null = null;
  const bot = makeBot({ id: "bot-bm", name: "Helper" });
  const bookmark: MessageBookmark = {
    botId: bot.id,
    hostId: "local",
    chatId: "chat-other",
    chatTitle: "Saved thread",
    rowKey: "e9",
    role: "assistant",
    messageAt: 1_700_000_000_000,
    createdAt: new Date(1_700_000_001_000).toISOString(),
  };

  beforeEach(() => {
    mocked.bookmarks = [bookmark];
    mocked.savedRows = new Set(["e9"]);
    mocked.changeBookmark.mockClear();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
  });

  it("opens BookmarksSheet when clicking the header Bookmark button and supports Open & Remove", async () => {
    const onOpenChat = vi.fn();
    const chat: ChatState = {
      entries: [],
      agent: null,
      epoch: "ep-1",
      loading: false,
      error: null,
      hasOlder: false,
      loadingOlder: false,
      retrying: false,
      loadOlder: vi.fn(),
      retry: vi.fn(),
    };
    const host = {
      key: "local",
      id: "local",
      label: "Local",
      local: true,
      api: null,
    } as unknown as BotHost;

    await act(async () => {
      root = create(
        <ChatPane
          colors={{
            surface0: "#fff",
            surface1: "#f5f5f5",
            surface2: "#eee",
            border: "#ddd",
            foreground: "#111",
            accent: "#2563eb",
            foregroundMuted: "#666",
            primary: "#2563eb",
          } as never}
          bot={bot}
          host={host}
          chat={chat}
          chatId="chat-current"
          panelOpen={false}
          layout={{ compact: false, platform: "web" }}
          keyboardOpen={false}
          typeVersion={0}
          onBotMenu={vi.fn()}
          onTogglePanel={vi.fn()}
          onStart={vi.fn(async () => {})}
          onOpenChat={onOpenChat}
        />,
      );
    });

    // 初始关闭，不挂载 Modal
    expect(root!.root.findAllByType("Modal" as never)).toHaveLength(0);

    // 点击顶栏书签按钮后挂载 BookmarksSheet
    const bookmarkBtn = root!.root.find(
      (node) => node.props?.accessibilityLabel === "chat.savedMessages" && typeof node.props?.onPress === "function",
    );
    await act(async () => {
      bookmarkBtn.props.onPress();
    });

    expect(root!.root.findAllByType("Modal" as never)).toHaveLength(1);
    const actions = root!.root.findAllByType("SettingsAction" as never);
    const openAction = actions.find((node) => node.props.actionLabel === "Open");
    const removeAction = actions.find((node) => node.props.actionLabel === "Remove");
    expect(openAction).toBeDefined();
    expect(removeAction).toBeDefined();

    // 点击移除触发 saved.change(bookmark, false)
    await act(async () => {
      removeAction!.props.onPress();
    });
    expect(mocked.changeBookmark).toHaveBeenCalledWith(bookmark, false);

    // 点击打开跳转目标会话并关闭面板
    await act(async () => {
      openAction!.props.onPress();
    });
    expect(onOpenChat).toHaveBeenCalledWith("chat-other");
    expect(root!.root.findAllByType("Modal" as never)).toHaveLength(0);
  });
});
