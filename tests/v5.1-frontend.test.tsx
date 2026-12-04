import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTheme } from "@getpaseo/plugin";
import { createElement } from "react";
import {
  clearScrollMemory,
  directScrollMemoryKey,
  getScrollMemory,
  groupScrollMemoryKey,
  SCROLL_MEMORY_LIMIT,
  setScrollMemory,
} from "../client/lib/scroll-memory";
import { computeNearestScrollOffset } from "../client/lib/menu-scroll";
import { GroupDraftStore, groupDraftKey } from "../client/group/drafts";
import type { ComposerAttachment } from "../shared/attachments";
import { DEFAULT_BOT_LIST_UI, type Bot } from "../shared/bot";
import { GroupRoomSnapshotSchema, type GroupRoomSummary } from "../shared/group-room";
import { mergeSidebarUi } from "../client/ui-state";

const mocked = vi.hoisted(() => ({
  scrollTo: vi.fn(),
  scrollToEnd: vi.fn(),
  toast: { show: vi.fn(), error: vi.fn() },
  rpc: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.web ?? options.default },
  ActivityIndicator: "ActivityIndicator",
  Animated: { Value: class { setValue() {} }, View: "AnimatedView", timing: () => ({ start: () => {}, stop: () => {} }) },
  Image: "Image",
  Linking: { openURL: vi.fn() },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 1200, height: 800 }),
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  NativeModules: {},
  TurboModuleRegistry: { get: () => null },
}));

vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => mocked.rpc,
  useSettings: () => ({ status: "loading" }),
  usePaseo: () => ({}),
  useHosts: () => [],
  getPaseoClient: () => null,
}));

vi.mock("@getpaseo/plugin/client/ui", async () => {
  const React = await import("react");
  return {
    copyText: vi.fn().mockResolvedValue(undefined),
    Icon: "Icon",
    Markdown: "Markdown",
    Modal: Object.assign("Modal", { Content: "ModalContent" }),
    ScrollView: React.forwardRef((props: object, ref) => {
      React.useImperativeHandle(ref, () => ({ scrollTo: mocked.scrollTo, scrollToEnd: mocked.scrollToEnd }));
      return React.createElement("ScrollView", props);
    }),
    SettingsAction: "SettingsAction",
    SettingsCard: "SettingsCard",
    SettingsRow: "SettingsRow",
    SettingsSection: "SettingsSection",
    SettingsSwitch: "SettingsSwitch",
    TextInput: "TextInput",
    useToast: () => mocked.toast,
  };
});

vi.mock("../client/ui/Menu", () => ({
  useMenu: () => ({ open: vi.fn() }),
  measureAnchor: vi.fn(),
  contextMenuProps: () => ({}),
}));
vi.mock("../client/useChat", () => ({ useChat: () => ({ entries: [], loading: false, hasOlder: false }) }));
vi.mock("../client/chat/Permission", () => ({ PermissionCard: "PermissionCard" }));
vi.mock("../client/chat/stream/InteractionCard", () => ({ InteractionCard: "InteractionCard" }));
vi.mock("../client/data", () => ({
  useDeletedChatKeys: () => () => [],
  useProviders: () => ({
    isLoading: false,
    data: [
      {
        provider: "claude",
        label: "Claude",
        status: "ready",
        models: [
          {
            id: "claude-sonnet-4",
            label: "Claude Sonnet 4",
            isDefault: true,
            isSelectable: true,
            thinkingOptions: [
              { id: "low", label: "Low" },
              { id: "high", label: "High" },
            ],
          },
        ],
      },
    ],
  }),
  useHostResolver: () => () => ({ key: "local", isLocal: true, api: null }),
}));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueries: () => [],
    useQuery: () => ({ data: null }),
    useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn() }),
  };
});

import { CommandMenu } from "../client/chat/composer/CommandMenu";
import { MentionMenu } from "../client/chat/composer/MentionMenu";
import { StreamSidebar } from "../client/group/StreamSidebar";
import { GroupRightDrawer } from "../client/group/GroupRightDrawer";
import { GroupChatPane } from "../client/group/GroupChatPane";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const colors: PluginTheme["colors"] = {
  surface0: "#141619",
  surface1: "#1b1e23",
  surface2: "#252930",
  border: "#2e333c",
  foreground: "#f4f5f7",
  foregroundMuted: "#a0a6b2",
  accent: "#3b82f6",
  accentForeground: "#ffffff",
  statusDanger: "#ef4444",
  statusSuccess: "#22c55e",
  statusWarning: "#f59e0b",
} as PluginTheme["colors"];

function makeBot(id: string, name: string): Bot {
  return {
    id,
    name,
    title: `${name} Role`,
    description: "",
    avatar: { seed: id, palette: null, shape: "circle", imageUrl: null },
    provider: "claude",
    model: null,
    thinkingOptionId: null,
    modeId: null,
    hostId: null,
    cwd: null,
    soul: "",
    alwaysAllow: [],
    skillIds: [],
    mcpServerIds: [],
    apps: [],
    appRules: {},
    contactBots: "ask",
    playbooks: [],
    routines: [],
    pinned: false,
    archived: false,
    voice: { name: null, readReplies: false },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

let tree: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  clearScrollMemory();
});
afterEach(async () => {
  if (tree) await act(async () => { tree!.unmount(); });
  tree = undefined;
});

describe("v5.1 PRD 2.4: scroll-memory LRU 缓存", () => {
  it("支持读写、刷新 LRU 顺序、负数偏移归一与 200 条上限淘汰", () => {
    expect(directScrollMemoryKey("host-1", "bot-a", "agent-1")).toBe("direct:host-1:bot-a:agent-1");
    expect(directScrollMemoryKey(undefined, undefined, null)).toBe("direct:local:bot:new");
    expect(groupScrollMemoryKey("room-abc")).toBe("group:room-abc");

    setScrollMemory("group:r1", { mode: "offset", scrollTop: -50 });
    expect(getScrollMemory("group:r1")).toEqual({ mode: "offset", scrollTop: 0 });

    // 写满上限 + 1，先读取 r0 刷新 LRU，应淘汰 r1 保留 r0
    clearScrollMemory();
    for (let i = 0; i < SCROLL_MEMORY_LIMIT; i += 1) {
      setScrollMemory(`group:r${i}`, { mode: "offset", scrollTop: i * 10 });
    }
    expect(getScrollMemory("group:r0")).toEqual({ mode: "offset", scrollTop: 0 });
    setScrollMemory("group:overflow", { mode: "bottom" });

    expect(getScrollMemory("group:r0")).toEqual({ mode: "offset", scrollTop: 0 });
    expect(getScrollMemory("group:r1")).toBeUndefined();
    expect(getScrollMemory("group:overflow")).toEqual({ mode: "bottom" });
  });
});

describe("v5.1 PRD 2.2: GroupDraftStore 附件支持与失败回填", () => {
  const imgA: ComposerAttachment = { kind: "image", id: "img-a", name: "a.png", mimeType: "image/png", size: 128, data: "AAAA" };
  const imgB: ComposerAttachment = { kind: "image", id: "img-b", name: "b.png", mimeType: "image/png", size: 256, data: "BBBB" };

  it("允许纯附件发送，发送失败时同时回填原附件与文本并保留期间新增附件", async () => {
    const store = new GroupDraftStore();
    const key = groupDraftKey("host-1", "room-attach");
    store.patch(key, { text: "", attachments: [imgA] });

    let reject!: (err: Error) => void;
    const dispatch = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    const pending = store.send(key, dispatch);

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(store.read(key)).toMatchObject({ text: "", attachments: [], sending: true });

    // 发送期间用户又添加了新附件和新文本
    store.patch(key, { text: "补充说明", attachments: [imgB] });

    reject(new Error("网络错误"));
    await expect(pending).rejects.toThrow("网络错误");

    expect(store.read(key)).toMatchObject({
      text: "补充说明",
      attachments: [imgA, imgB],
      sending: false,
    });
  });

  it("草稿与附件按宿主和群 ID 严格隔离，互不污染", () => {
    const store = new GroupDraftStore();
    const keyA = groupDraftKey("host-1", "room-a");
    const keyB = groupDraftKey("host-1", "room-b");
    const keyOtherHost = groupDraftKey("host-2", "room-a");

    store.patch(keyA, { text: "群 A 草稿", attachments: [imgA] });
    store.patch(keyB, { text: "群 B 草稿", attachments: [imgB] });

    expect(store.read(keyA)).toMatchObject({ text: "群 A 草稿", attachments: [imgA] });
    expect(store.read(keyB)).toMatchObject({ text: "群 B 草稿", attachments: [imgB] });
    expect(store.read(keyOtherHost)).toMatchObject({ text: "", attachments: [] });
  });
});

describe("v5.1 PRD 2.5: StreamSidebar 筛选 Tab 持久化", () => {
  it("mergeSidebarUi 保留侧栏更新的 streamFilter，同时不覆盖持久化全局字段", () => {
    const persisted = {
      ...DEFAULT_BOT_LIST_UI,
      language: "zh-CN" as const,
      workspaceMode: "stream" as const,
      streamFilter: "all" as const,
    };
    const sidebarNext = {
      ...DEFAULT_BOT_LIST_UI,
      language: "en" as const,
      workspaceMode: "classic" as const,
      streamFilter: "groups" as const,
    };
    const merged = mergeSidebarUi(persisted, sidebarNext);
    expect(merged.streamFilter).toBe("groups");
    expect(merged.language).toBe("zh-CN");
    expect(merged.workspaceMode).toBe("stream");
  });

  it("读取 ui.streamFilter 并在点击筛选 Tab 时通过 onFilterChange 持久化", async () => {
    const onFilterChange = vi.fn();
    const room: GroupRoomSummary = {
      id: "room-1",
      name: "产品研发群",
      primaryBotId: "bot-a",
      memberBotIds: ["bot-a"],
      activeMemberCount: 1,
      activeThreadCount: 0,
      libraryCount: 0,
      needsYou: false,
      needsYouReason: null,
      lastMessagePreview: "hello",
      pinned: false,
      archivedAt: null,
      createdAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-03T00:00:00.000Z",
    };

    await act(async () => {
      tree = create(
        createElement(StreamSidebar, {
          colors,
          bots: [makeBot("bot-a", "Alice")],
          rooms: [room],
          ui: { ...DEFAULT_BOT_LIST_UI, streamFilter: "groups" },
          localHost: { id: "local", label: "local" },
          activeGroupRoomId: null,
          selection: null,
          talentActive: false,
          bottomInset: 0,
          onSelectGroup: vi.fn(),
          onSelectDirect: vi.fn(),
          onFilterChange,
          onToggleArchived: vi.fn(),
          onNewGroup: vi.fn(),
          onNewDirect: vi.fn(),
          onOpenTalent: vi.fn(),
        }),
      );
    });

    const tabs = tree!.root.findAll((node) => node.props?.accessibilityRole === "tab");
    const groupsTab = tabs.find((tab) =>
      tab.findAllByType("Text" as never).some((t) => ["Groups", "群聊"].includes(String(t.props.children))),
    );
    expect(groupsTab?.props.accessibilityState).toEqual({ selected: true });

    const directTab = tabs.find((tab) =>
      tab.findAllByType("Text" as never).some((t) => ["1v1", "私聊"].includes(String(t.props.children))),
    );
    await act(async () => {
      directTab!.props.onPress();
    });
    expect(onFilterChange).toHaveBeenCalledWith("direct");
  });
});

describe("v5.1 PRD 2.6: 浮层菜单键盘导航自动滚动跟随", () => {
  it("computeNearestScrollOffset 精确计算向下/向上/首尾循环滚动目标，已在可视区时不滚动", () => {
    // 已在可视区内（y=40..76，视口 0..220）
    expect(computeNearestScrollOffset({ item: { y: 40, height: 36 }, scrollOffset: 0, viewportHeight: 220 })).toBeNull();
    // 超出可视区底部（末项 y=360..396，视口 0..220）-> 向下滚到 180
    expect(computeNearestScrollOffset({ item: { y: 360, height: 36 }, scrollOffset: 0, viewportHeight: 220 })).toBe(180);
    // 超出可视区顶部（首项循环跳回 y=4..40，当前滚动在 180）-> 向上滚到 0
    expect(computeNearestScrollOffset({ item: { y: 4, height: 36 }, scrollOffset: 180, viewportHeight: 220 })).toBe(0);
  });

  it("CommandMenu 仅在 keyboardNavNonce 递增时滚动高亮项，鼠标 hover 不触发滚动", async () => {
    const commands = Array.from({ length: 12 }, (_, idx) => ({
      name: `cmd-${idx}`,
      description: `desc ${idx}`,
      argumentHint: "",
      kind: "command" as const,
    }));
    const onHover = vi.fn();

    await act(async () => {
      tree = create(
        createElement(CommandMenu, {
          colors,
          commands,
          activeIndex: 0,
          keyboardNavNonce: 0,
          loading: false,
          error: null,
          onHover,
          onSelect: vi.fn(),
        }),
      );
    });

    const scrollView = tree!.root.findByType("ScrollView" as never);
    const items = tree!.root.findAll((node) => node.props?.accessibilityRole === "menuitem");
    await act(async () => {
      scrollView.props.onLayout({ nativeEvent: { layout: { height: 220 } } });
      items.forEach((item, idx) => {
        item.props.onLayout({ nativeEvent: { layout: { y: 4 + idx * 36, height: 36 } } });
      });
    });

    // 纯鼠标 hover 改变 activeIndex（keyboardNavNonce 未递增）不应触发 scrollTo
    await act(async () => {
      tree!.update(
        createElement(CommandMenu, {
          colors,
          commands,
          activeIndex: 10,
          keyboardNavNonce: 0,
          loading: false,
          error: null,
          onHover,
          onSelect: vi.fn(),
        }),
      );
    });
    expect(mocked.scrollTo).not.toHaveBeenCalled();

    // 键盘导航（keyboardNavNonce 递增）将第 11 项滚入可视区
    await act(async () => {
      tree!.update(
        createElement(CommandMenu, {
          colors,
          commands,
          activeIndex: 10,
          keyboardNavNonce: 1,
          loading: false,
          error: null,
          onHover,
          onSelect: vi.fn(),
        }),
      );
    });
    expect(mocked.scrollTo).toHaveBeenCalledWith({ y: 184, animated: false });
  });

  it("MentionMenu 在键盘导航触发时将可视区外成员滚入可视区", async () => {
    const sections = [
      {
        id: "team",
        title: "Team",
        isOther: false,
        items: Array.from({ length: 10 }, (_, idx) => ({
          bot: makeBot(`bot-${idx}`, `Member ${idx}`),
          teamId: "team",
          teamName: "Team",
          isLead: idx === 0,
          isRemote: false,
        })),
      },
    ];

    await act(async () => {
      tree = create(
        createElement(MentionMenu, {
          colors,
          sections,
          activeBotId: "bot-0",
          keyboardNavNonce: 0,
          onHover: vi.fn(),
          onSelect: vi.fn(),
        }),
      );
    });

    const scrollView = tree!.root.findByType("ScrollView" as never);
    const items = tree!.root.findAll((node) => node.props?.accessibilityRole === "menuitem");
    await act(async () => {
      scrollView.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
      items.forEach((item, idx) => {
        item.props.onLayout({ nativeEvent: { layout: { y: 24 + idx * 40, height: 38 } } });
      });
    });

    await act(async () => {
      tree!.update(
        createElement(MentionMenu, {
          colors,
          sections,
          activeBotId: "bot-9",
          keyboardNavNonce: 1,
          onHover: vi.fn(),
          onSelect: vi.fn(),
        }),
      );
    });
    expect(mocked.scrollTo).toHaveBeenCalledWith({ y: 226, animated: false });
  });
});

describe("v5.1 PRD 2.1 & 2.3: 群聊气泡防溢出、附件回显与归档成员只读 ModelPicker", () => {
  it("GroupChatPane 用户气泡具备强制断词与溢出限制，且同步渲染消息附件", async () => {
    const bot = makeBot("bot-a", "Alice");
    const snapshot = GroupRoomSnapshotSchema.parse({
      room: {
        id: "room-wrap",
        name: "溢出测试群",
        primaryBotId: "bot-a",
        members: [{ botId: "bot-a", status: "active", agentId: null, lastSyncedSeq: 0, joinedAt: "2026-12-03T00:00:00.000Z" }],
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
      },
      messages: [
        {
          id: "msg-1",
          roomId: "room-wrap",
          seq: 1,
          kind: "user",
          senderBotId: null,
          text: "/Users/very/long/unbroken/path/without/any/spaces/exceeding/bubble/width/file.tsx",
          mentions: [],
          threadId: null,
          attachments: [
            { kind: "image", id: "att-1", name: "shot.png", mimeType: "image/png", size: 100, data: "AAAA" },
          ],
          createdAt: "2026-12-03T10:00:00.000Z",
        },
      ],
      threads: [],
      library: [],
    });

    await act(async () => {
      tree = create(
        createElement(GroupChatPane, {
          colors,
          hostId: "local",
          roomId: "room-wrap",
          snapshot,
          loading: false,
          bots: [bot],
          groups: [],
          loopCap: 3,
          localApi: null,
          compact: false,
          bottomInset: 0,
          onRenameRoom: vi.fn(),
          onSendMessage: vi.fn(async () => {}),
          onSetPrimary: vi.fn(async () => {}),
          onToggleMemberStatus: vi.fn(async () => {}),
          onInviteMembers: vi.fn(async () => {}),
          onRemoveMember: vi.fn(async () => {}),
          onContinue1v1: vi.fn(async () => {}),
          onSteerThread: vi.fn(async () => {}),
          onStopThread: vi.fn(async () => {}),
          onContinueLoop: vi.fn(async () => {}),
        }),
      );
    });

    const userText = tree!.root
      .findAllByType("Text" as never)
      .find((node) => String(node.props.children).includes("/Users/very/long/"));
    expect(userText).toBeTruthy();
    const styles = Array.isArray(userText!.props.style) ? userText!.props.style.filter(Boolean) : [userText!.props.style];
    expect(styles.some((s: Record<string, unknown>) => s.overflowWrap === "anywhere" && s.wordBreak === "break-word")).toBe(true);
    // 图片附件缩略图在用户气泡中渲染
    expect(tree!.root.findAllByType("Image" as never).length).toBeGreaterThanOrEqual(1);
  });

  it("归档群打开右侧抽屉「成员」Tab 时展示成员列表与禁用态 ModelPicker，隐藏邀请与写操作", async () => {
    const bot = makeBot("bot-a", "Alice");
    const room = GroupRoomSnapshotSchema.parse({
      room: {
        id: "room-arch",
        name: "归档测试群",
        primaryBotId: "bot-a",
        members: [
          {
            botId: "bot-a",
            status: "active",
            agentId: "agent-1",
            lastSyncedSeq: 0,
            joinedAt: "2026-12-03T00:00:00.000Z",
            modelOverride: { provider: "claude", model: "claude-sonnet-4", thinkingOptionId: "high" },
          },
        ],
        archivedAt: "2026-12-03T12:00:00.000Z",
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T12:00:00.000Z",
      },
      messages: [],
      threads: [],
      library: [],
    }).room;

    await act(async () => {
      tree = create(
        createElement(GroupRightDrawer, {
          colors,
          mode: "members",
          readOnly: true,
          room,
          threads: [],
          library: [],
          botsById: new Map([[bot.id, bot]]),
          teamNameByBotId: new Map(),
          expandedThreadId: null,
          compact: false,
          localHost: { key: "local", isLocal: true, api: {} as never, label: "local" } as never,
          runningBotIds: [],
          onClose: vi.fn(),
          onInviteMembers: vi.fn(),
          onSetPrimary: vi.fn(),
          onToggleMemberStatus: vi.fn(),
          onContinue1v1: vi.fn(),
          onRemoveMember: vi.fn(),
          onSetMemberModel: vi.fn(async () => ({ notice: null, partialWarning: null })),
          onFocusThread: vi.fn(),
          onSteerThread: vi.fn(async () => {}),
          onStopThread: vi.fn(async () => {}),
        }),
      );
    });

    // 成员名称仍可见
    const texts = tree!.root.findAllByType("Text" as never).map((n) => String(n.props.children));
    expect(texts.some((text) => text.includes("Alice"))).toBe(true);
    // 隐藏邀请按钮
    expect(texts.some((text) => text.includes("Invite") || text.includes("邀请"))).toBe(false);
    // ModelPicker 触发胶囊存在且处于 disabled 状态
    const modelTriggers = tree!.root.findAll(
      (node) => node.props?.accessibilityRole === "button" && String(node.props?.accessibilityLabel ?? "").includes("Claude"),
    );
    expect(modelTriggers.length).toBeGreaterThanOrEqual(1);
    expect(modelTriggers[0]!.props.disabled).toBe(true);
  });
});
