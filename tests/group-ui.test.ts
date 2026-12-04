import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, afterEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { Linking } from "react-native";
import { copyText } from "@getpaseo/plugin/client/ui";
import { act, create } from "react-test-renderer";
import { GroupRoomSnapshotSchema } from "../shared/group-room";
import type { Bot } from "../shared/bot";
import type { GroupRoomSummary } from "../shared/group-room";
import type { BotChat } from "../client/chat-directory";
import { listBotChats, listArchivedBotChats } from "../client/chat-directory";
import { ROOM_ID_LABEL } from "../shared/group-room";
import { GroupDraftStore, groupDraftKey } from "../client/group/drafts";
import { threadTimelineSummary } from "../client/group/timeline";
import {
  createPointerHoverGuard,
  filterGroupMentionMembers,
  parseMentionQuery,
  replaceMentionToken,
} from "../client/chat/composer/mention";

const rpcState = vi.hoisted(() => ({ call: vi.fn(), liveQueries: false }));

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
  useRpc: () => rpcState.call,
  useSettings: () => ({ status: "loading" }),
  usePaseo: () => ({}),
  useHosts: () => [],
  getPaseoClient: () => null,
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyText: vi.fn().mockResolvedValue(undefined),
  Icon: "Icon",
  Markdown: "Markdown",
  Modal: Object.assign("Modal", { Content: "ModalContent" }),
  ScrollView: "ScrollView",
  SettingsAction: "SettingsAction",
  SettingsCard: "SettingsCard",
  SettingsRow: "SettingsRow",
  SettingsSection: "SettingsSection",
  SettingsSwitch: "SettingsSwitch",
  TextInput: "TextInput",
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));

vi.mock("../client/ui/Menu", () => ({
  useMenu: () => ({ open: vi.fn() }),
  measureAnchor: vi.fn(),
  contextMenuProps: () => ({}),
}));
vi.mock("../client/useChat", () => ({ useChat: () => ({ entries: [], loading: false, hasOlder: false }) }));
vi.mock("../client/chat/Permission", () => ({ PermissionCard: "PermissionCard" }));
vi.mock("../client/chat/stream/InteractionCard", () => ({ InteractionCard: "InteractionCard" }));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueries: () => [],
    useQueryClient: () => rpcState.liveQueries ? actual.useQueryClient() : { invalidateQueries: vi.fn() },
    useQuery: (options: Parameters<typeof actual.useQuery>[0]) => rpcState.liveQueries
      ? actual.useQuery(options)
      : { data: { pendingPermissions: [{ id: "approval-1", kind: "tool" }] } },
  };
});
afterEach(() => { rpcState.liveQueries = false; rpcState.call.mockReset(); });

import {
  buildUnifiedStreamItems,
  countNeedsYou,
  filterStreamItems,
} from "../client/group/StreamSidebar";
import { GroupRightDrawer, LibraryPreview, toggleRightDrawer } from "../client/group/GroupRightDrawer";
import { GroupInteractionCard, findGroupInteraction } from "../client/group/GroupInteractionCard";
import { StreamSidebar } from "../client/group/StreamSidebar";
import { DEFAULT_BOT_LIST_UI } from "../shared/bot";
import { InteractionSchema } from "../shared/interaction";
import { GroupChatPane, resolveBubbleAlignment } from "../client/group/GroupChatPane";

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

function makeRoom(overrides: Partial<GroupRoomSummary> & { id: string; name: string }): GroupRoomSummary {
  return {
    primaryBotId: "bot-pm",
    memberBotIds: ["bot-pm", "bot-dev"],
    activeMemberCount: 2,
    activeThreadCount: 0,
    libraryCount: 0,
    needsYou: false,
    needsYouReason: null,
    lastMessagePreview: "",
    pinned: false,
    archivedAt: null,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

function makeDirectChat(overrides: Partial<BotChat> & { id: string; title: string; updatedAt: string }): BotChat {
  return {
    status: "idle",
    cwd: "/tmp",
    createdAt: overrides.updatedAt,
    activityAt: overrides.updatedAt,
    pendingPermissions: [],
    archivedAt: null,
    labels: {},
    ...overrides,
  } as unknown as BotChat;
}

describe("v5 Phase 1: StreamSidebar 混排与 Needs you 过滤", () => {
  const botPm = makeBot("bot-pm", "产品总管");
  const botDev = makeBot("bot-dev", "前端工程师");
  const botsById = new Map<string, Bot>([
    [botPm.id, botPm],
    [botDev.id, botDev],
  ]);

  const rooms: GroupRoomSummary[] = [
    makeRoom({
      id: "room-launch",
      name: "v5 发布作战群",
      updatedAt: "2026-12-03T10:00:00.000Z",
      needsYou: true,
      needsYouReason: "loop_cap",
      lastMessagePreview: "已达连续接力上限",
    }),
    makeRoom({
      id: "room-pinned",
      name: "核心架构群",
      pinned: true,
      updatedAt: "2026-12-03T08:00:00.000Z",
      lastMessagePreview: "PRD 已确认",
    }),
    makeRoom({
      id: "room-archived",
      name: "已归档旧群",
      archivedAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-03T12:00:00.000Z",
    }),
  ];

  const directChats = [
    {
      bot: botDev,
      hostKey: "local",
      chat: makeDirectChat({
        id: "chat-1",
        title: "样式主题排查",
        updatedAt: "2026-12-03T11:00:00.000Z",
      }),
    },
    {
      bot: botPm,
      hostKey: "local",
      chat: makeDirectChat({
        id: "chat-2",
        title: "待审批需求评审",
        updatedAt: "2026-12-03T09:00:00.000Z",
        pendingPermissions: [{ id: "perm-1" }] as unknown as BotChat["pendingPermissions"],
      }),
    },
  ];

  it("按置顶优先 + 最近活跃时间降序混排协作群与 1v1 私聊，并忽略已归档群", () => {
    const items = buildUnifiedStreamItems({
      rooms,
      directChats,
      botsById,
      pinnedRoomIds: new Set(),
      pinnedChatIds: new Set(),
      chatTitles: {},
      fallbackChatTitle: "新会话",
    });

    expect(items.map((item) => item.key)).toEqual([
      "group:room-pinned",
      "direct:bot-dev:chat-1",
      "group:room-launch",
      "direct:bot-pm:chat-2",
    ]);
  });

  it("正确统计 Needs you 数量并支持 all / needs_you / groups / direct 过滤与搜索", () => {
    const items = buildUnifiedStreamItems({
      rooms,
      directChats,
      botsById,
      pinnedRoomIds: new Set(),
      pinnedChatIds: new Set(),
      chatTitles: {},
      fallbackChatTitle: "新会话",
    });

    expect(countNeedsYou(items)).toBe(2);
    expect(filterStreamItems(items, "needs_you", "").map((i) => i.key)).toEqual([
      "group:room-launch",
      "direct:bot-pm:chat-2",
    ]);
    expect(filterStreamItems(items, "groups", "").map((i) => i.key)).toEqual([
      "group:room-pinned",
      "group:room-launch",
    ]);
    expect(filterStreamItems(items, "direct", "").map((i) => i.key)).toEqual([
      "direct:bot-dev:chat-1",
      "direct:bot-pm:chat-2",
    ]);
    expect(filterStreamItems(items, "all", "前端工程师").map((i) => i.key)).toEqual([
      "group:room-pinned",
      "direct:bot-dev:chat-1",
      "group:room-launch",
    ]);
  });
});

describe("v5 Phase 1: 右侧三合一抽屉互斥切换", () => {
  it("打开抽屉、互斥切换到另一面板、再次点击同面板收起", () => {
    let current = toggleRightDrawer(null, "members");
    expect(current).toBe("members");

    current = toggleRightDrawer(current, "threads");
    expect(current).toBe("threads");

    current = toggleRightDrawer(current, "library");
    expect(current).toBe("library");

    current = toggleRightDrawer(current, "library");
    expect(current).toBeNull();
  });
});

describe("v5 Phase 1: 协作群主消息流气泡对齐（修订①）", () => {
  it("用户消息靠右、Bot 与 Thread 卡片靠左、系统与熔断提示居中", () => {
    expect(resolveBubbleAlignment("user")).toBe("right");
    expect(resolveBubbleAlignment("bot")).toBe("left");
    expect(resolveBubbleAlignment("thread_card")).toBe("left");
    expect(resolveBubbleAlignment("system")).toBe("center");
    expect(resolveBubbleAlignment("loop_cap_alert")).toBe("center");
  });
});

describe("v5 P1 群聊组件回归", () => {
  const colors = new Proxy({}, { get: () => "CanvasText" }) as never;
  function props(roomId: string, archived = false) {
    return {
      colors, hostId: "component-host", roomId,
      snapshot: GroupRoomSnapshotSchema.parse({
        room: { id: roomId, name: roomId, members: [{ botId: "bot-a", agentId: "agent-main", joinedAt: "2026-12-03" }], archivedAt: archived ? "2026-12-03" : null, createdAt: "2026-12-03", updatedAt: "2026-12-03" },
        messages: [], threads: [], library: [],
      }),
      loading: false, bots: [], groups: [], loopCap: 3, localApi: null,
      compact: false, bottomInset: 0,
      onRenameRoom: vi.fn(), onSendMessage: vi.fn(async () => {}),
      onSetPrimary: vi.fn(async () => {}), onToggleMemberStatus: vi.fn(async () => {}),
      onInviteMembers: vi.fn(async () => {}), onRemoveMember: vi.fn(async () => {}),
      onContinue1v1: vi.fn(async () => {}), onSteerThread: vi.fn(async () => {}),
      onStopThread: vi.fn(async () => {}), onContinueLoop: vi.fn(async () => {}),
    };
  }

  it("B 群输入切到 A 群为空，返回 B 群恢复原文且发送绑定 B 群", async () => {
    const a = props("room-component-a");
    const b = props("room-component-b");
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(createElement(GroupChatPane, b)); });
    await act(async () => { tree.root.findByType("TextInput" as never).props.onChangeText("仅发送给 B"); });
    await act(async () => { tree.update(createElement(GroupChatPane, a)); });
    expect(tree.root.findByType("TextInput" as never).props.value).toBe("");
    await act(async () => { tree.update(createElement(GroupChatPane, b)); });
    expect(tree.root.findByType("TextInput" as never).props.value).toBe("仅发送给 B");
    const send = tree.root.findAllByType("Pressable" as never).find((node) => ["发送", "Send"].includes(node.props.accessibilityLabel));
    await act(async () => { send!.props.onPress(); });
    expect(b.onSendMessage).toHaveBeenCalledWith("room-component-b", "仅发送给 B", []);
    expect(a.onSendMessage).not.toHaveBeenCalled();
    await act(async () => { tree.unmount(); });
  });

  it("主线审批卡绑定所属 Agent，归档后移除输入与审批操作但仍可打开 Library", async () => {
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(createElement(GroupChatPane, props("room-permission"))); });
    expect(tree.root.findByType("PermissionCard" as never).props.agentId).toBe("agent-main");
    await act(async () => { tree.update(createElement(GroupChatPane, props("room-permission", true))); });
    expect(tree.root.findAllByType("TextInput" as never)).toHaveLength(0);
    expect(tree.root.findAllByType("PermissionCard" as never)).toHaveLength(0);
    const library = tree.root.findAllByType("Pressable" as never).find((node) => node.findAllByType("Icon" as never).some((icon) => icon.props.name === "FolderOpen"));
    await act(async () => { library!.props.onPress(); });
    expect(tree.root.findAllByType("Text" as never).some((node) => String(node.props.children).includes("产出") || String(node.props.children).includes("Deliverables"))).toBe(true);
    await act(async () => { tree.unmount(); });
  });
});

describe("v5 二轮收口：高对比度状态、决策卡与真实产出物预览", () => {
  const themes = [
    { surface0: "#101216", surface1: "#181b20", surface2: "#252a32", foreground: "#f3f4f6", foregroundMuted: "#c3c8d0", border: "#48505c", accent: "#476da5", statusDanger: "#d95660", accentForeground: "#ffffff" },
    { surface0: "#ffffff", surface1: "#f8f9fb", surface2: "#e9edf3", foreground: "#18202a", foregroundMuted: "#465364", border: "#a6afbd", accent: "#779aca", statusDanger: "#b83040", accentForeground: "#ffffff" },
  ].map((theme) => theme as unknown as PluginTheme["colors"]);
  const room = GroupRoomSnapshotSchema.parse({ room: { id: "room-review", name: "审查群", primaryBotId: "bot-review", members: [{ botId: "bot-review", joinedAt: "2026-12-03" }], createdAt: "2026-12-03", updatedAt: "2026-12-03" }, messages: [], threads: [], library: [] }).room;
  const drawerProps = {
    room, threads: [], library: [], botsById: new Map([["bot-review", makeBot("bot-review", "审查员")]]), teamNameByBotId: new Map<string, string>(), expandedThreadId: null, compact: false,
    onClose: vi.fn(), onInviteMembers: vi.fn(), onSetPrimary: vi.fn(), onToggleMemberStatus: vi.fn(), onContinue1v1: vi.fn(), onRemoveMember: vi.fn(), onFocusThread: vi.fn(), onSteerThread: vi.fn(async () => {}), onStopThread: vi.fn(async () => {}),
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
  const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

  it.each(themes)("状态小字采用不透明 surface + foreground，在主题样本中对比度 ≥ 4.5", async (colors) => {
    const luminance = (hex: string) => {
      const rgb = hex.slice(1).match(/../g)!.map((n) => parseInt(n, 16) / 255).map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
    };
    const ratio = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
    expect(ratio(colors.foreground, colors.surface2)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(colors.foreground, colors.surface1)).toBeGreaterThanOrEqual(4.5);
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(createElement(GroupRightDrawer, { ...drawerProps, colors, mode: "members", permissionBotIds: ["bot-review"] })); });
    const primary = tree.root.findAllByType("Text" as never).find((node) => ["Primary", "主控"].includes(node.props.children) && node.props.style.fontSize === 10);
    expect(primary?.props.style.color).toBe(colors.foreground);
    expect(primary?.parent?.props.style.backgroundColor).toBe(colors.surface2);
    expect(primary?.parent?.props.style.borderWidth).toBe(1);
    // v5.2 PRD 2.1: 空闲活跃态不再渲染冗余「活跃/在席」文字胶囊；待审批状态采用高对比度 foreground + surface2
    const permissionBadge = tree.root.findAllByType("Text" as never).find((node) => ["Approval needed", "待审批"].includes(node.props.children));
    expect(permissionBadge?.props.style.color).toBe(colors.foreground);
    await act(async () => { tree.update(createElement(StreamSidebar, { colors, bots: [], rooms: [makeRoom({ id: "room-pending", name: "待决策", needsYou: true })], ui: DEFAULT_BOT_LIST_UI, localHost: { id: "host", label: "local" }, activeGroupRoomId: null, selection: null, talentActive: false, bottomInset: 0, onSelectGroup: vi.fn(), onSelectDirect: vi.fn(), onNewGroup: vi.fn(), onNewDirect: vi.fn(), onOpenTalent: vi.fn(), onToggleArchived: vi.fn() })); });
    const all = tree.root.findAllByType("Text" as never).find((node) => ["All", "全部"].includes(node.props.children));
    expect(all?.props.style.color).toBe(colors.foreground);
    expect(all?.parent?.props.style({ pressed: false }).backgroundColor).toBe(colors.surface2);
    const count = tree.root.findAllByType("Text" as never).find((node) => node.props.children === 1);
    expect(count?.props.style.color).toBe(colors.foreground);
    expect(count?.parent?.props.style.backgroundColor).toBe(colors.surface1);
    await act(async () => { tree.unmount(); });
  });

  const card = InteractionSchema.parse({ id: "i-aaaaaaaaaaaaaaaaaaaaaaaa", botId: "bot-review", agentId: "agent-thread", spec: { kind: "confirm", title: "批准发布？", actions: [{ id: "approve", label: "批准" }] }, status: "pending", response: null, createdAt: "2026-12-03", resolvedAt: null, error: null });
  it("只在群内 Agent 范围解析卡片归属，不吞掉断网错误", async () => {
    const get = vi.fn().mockRejectedValueOnce(new Error("This card belongs to another chat.")).mockResolvedValueOnce({ interaction: card });
    expect(await findGroupInteraction(card.id, ["agent-main", "agent-main", "agent-thread"], get)).toEqual(card);
    expect(get.mock.calls.map(([address]) => address.agentId)).toEqual(["agent-main", "agent-thread"]);
    await expect(findGroupInteraction(card.id, ["agent-main"], async () => { throw new Error("offline"); })).rejects.toThrow("offline");
  });

  it("渲染现有 InteractionCard，答卡后立即移除并刷新群快照与 Needs you", async () => {
    rpcState.liveQueries = true;
    rpcState.call.mockResolvedValue({ interaction: card });
    const cache = client();
    const invalidate = vi.spyOn(cache, "invalidateQueries");
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(createElement(QueryClientProvider, { client: cache }, createElement(GroupInteractionCard, { colors: themes[0]!, hostId: "host", roomId: room.id, id: card.id, agentIds: ["agent-thread"], compact: false, onUseDraft: vi.fn() }))); });
    await act(async () => { await tick(); });
    expect(tree.root.findByType("InteractionCard" as never).props.initial.agentId).toBe("agent-thread");
    await act(async () => { cache.setQueryData(["paseo-bots", "interaction", card.agentId, card.id], { interaction: { ...card, status: "answered" } }); await tick(); });
    expect(tree.root.findAllByType("InteractionCard" as never)).toHaveLength(0);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["paseo-bots", "group-room", room.id] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["paseo-bots", "group-rooms"] });
    await act(async () => { tree.unmount(); });
    cache.clear();
  });

  it.each([
    { kind: "file", label: /文件内容预览|File content preview/, content: "真实文件正文", pathOrUrl: "/tmp/result.md", truncated: true },
    { kind: "url", label: /外部链接|External link/, content: "", pathOrUrl: "https://example.com/report", truncated: false },
    { kind: "excerpt", label: /来源消息摘录|Source message excerpt/, content: "仅来源消息摘录", pathOrUrl: "", truncated: false },
  ])("展开 $kind 后请求 RPC，明确标示内容来源", async (preview) => {
    rpcState.liveQueries = true;
    rpcState.call.mockResolvedValue({ ...preview, error: null, title: "产出物" });
    const cache = client();
    let tree!: ReturnType<typeof create>;
    const props = { ...drawerProps, colors: themes[0]!, mode: "library" as const, library: [{ id: "artifact", roomId: room.id, kind: "doc" as const, title: "产出物", pathOrUrl: preview.pathOrUrl, previewSnippet: "不可冒充文件的旧摘录", authorBotId: null, sourceMessageId: null, sourceThreadId: null, createdAt: "2026-12-03" }] };
    await act(async () => { tree = create(createElement(QueryClientProvider, { client: cache }, createElement(GroupRightDrawer, props))); });
    expect(rpcState.call).not.toHaveBeenCalled();
    const expand = tree.root.findAllByType("Pressable" as never).find((node) => node.findAllByType("Text" as never).some((text) => text.props.children === "产出物"));
    await act(async () => { expand!.props.onPress(); });
    await act(async () => { await tick(); });
    expect(rpcState.call).toHaveBeenCalledWith({ roomId: room.id, itemId: "artifact" });
    const text = tree.root.findAllByType("Text" as never).map((node) => String(node.props.children)).join("\n");
    expect(text).toMatch(preview.label);
    expect(text).not.toContain("不可冒充文件的旧摘录");
    if (preview.content) expect(text).toContain(preview.content);
    if (preview.truncated) expect(text).toMatch(/已截断|truncated/);
    if (preview.pathOrUrl) {
      const copy = tree.root.findAllByType("Pressable" as never).find((node) => /复制路径|复制链接|Copy path|Copy link/.test(node.props.accessibilityLabel ?? ""));
      await act(async () => { copy!.props.onPress(); });
      expect(copyText).toHaveBeenCalledWith(preview.pathOrUrl);
    }
    if (preview.kind === "url") {
      const open = tree.root.findAllByType("Pressable" as never).find((node) => /打开链接|Open link/.test(node.props.accessibilityLabel ?? ""));
      vi.mocked(Linking.openURL).mockResolvedValueOnce(undefined);
      await act(async () => { open!.props.onPress(); });
      expect(Linking.openURL).toHaveBeenCalledWith(preview.pathOrUrl);
    }
    await act(async () => { tree.unmount(); });
    cache.clear();
  });
  it("Library 请求失败显示错误和重试入口，重试成功后才显示真实文件正文", async () => {
    rpcState.liveQueries = true;
    rpcState.call.mockRejectedValueOnce(new Error("连接中断")).mockResolvedValue({ kind: "file", content: "重试正文", title: "文件", pathOrUrl: "/tmp/retry.md", truncated: false, error: null });
    const cache = client();
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(createElement(QueryClientProvider, { client: cache }, createElement(LibraryPreview, { colors: themes[0]!, roomId: room.id, itemId: "retry" }))); });
    await act(async () => { await tick(); });
    expect(tree.root.findAllByType("Text" as never).map((node) => String(node.props.children)).join(" ")).toContain("连接中断");
    const retry = tree.root.findAllByType("Pressable" as never).find((node) => /Retry|重试/.test(node.props.accessibilityLabel ?? ""));
    await act(async () => { retry!.props.onPress(); await tick(); });
    expect(tree.root.findAllByType("Text" as never).some((node) => node.props.children === "重试正文")).toBe(true);
    await act(async () => { tree.unmount(); });
    cache.clear();
  });

  it("pendingInteractionIds 去重后在群中展示，归档群不挂载答卡", async () => {
    rpcState.liveQueries = true;
    rpcState.call.mockResolvedValue({ interaction: card });
    const snapshot = GroupRoomSnapshotSchema.parse({ room: { ...room, members: [{ botId: card.botId, agentId: card.agentId, joinedAt: "2026-12-03" }] }, messages: [], threads: [], library: [], pendingInteractionIds: [card.id, card.id] });
    const props = { colors: themes[0]!, hostId: "host", roomId: room.id, snapshot, loading: false, bots: [], groups: [], loopCap: 3, localApi: null, compact: false, bottomInset: 0, onRenameRoom: vi.fn(), onSendMessage: vi.fn(async () => {}), onSetPrimary: vi.fn(async () => {}), onToggleMemberStatus: vi.fn(async () => {}), onInviteMembers: vi.fn(async () => {}), onRemoveMember: vi.fn(async () => {}), onContinue1v1: vi.fn(async () => {}), onSteerThread: vi.fn(async () => {}), onStopThread: vi.fn(async () => {}), onContinueLoop: vi.fn(async () => {}) };
    const cache = client();
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(createElement(QueryClientProvider, { client: cache }, createElement(GroupChatPane, props))); });
    await act(async () => { await tick(); });
    expect(tree.root.findAllByType("InteractionCard" as never)).toHaveLength(1);
    await act(async () => { tree.update(createElement(QueryClientProvider, { client: cache }, createElement(GroupChatPane, { ...props, snapshot: { ...snapshot, room: { ...snapshot.room, archivedAt: "2026-12-03" } } }))); });
    expect(tree.root.findAllByType("InteractionCard" as never)).toHaveLength(0);
    await act(async () => { tree.unmount(); });
    cache.clear();
  });
});

describe("v5 P1 回归：群草稿、私聊目录与 Thread 日志", () => {
  it("按 hostId + roomId 恢复文本、mentions、菜单并隔离 sending", async () => {
    const store = new GroupDraftStore();
    const a = groupDraftKey("host-1", "room-a");
    const b = groupDraftKey("host-1", "room-b");
    const otherHost = groupDraftKey("host-2", "room-b");
    store.patch(b, { text: "B 群草稿", mentions: ["bot-b"], menuOpen: true });
    expect(store.read(a)).toMatchObject({ text: "", mentions: [], menuOpen: false });
    expect(store.read(otherHost).text).toBe("");
    expect(store.read(b)).toMatchObject({ text: "B 群草稿", mentions: ["bot-b"], menuOpen: true });
    let reject!: (error: Error) => void;
    const dispatch = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    const pending = store.send(b, dispatch);
    expect(store.read(b)).toMatchObject({ sending: true, text: "", mentions: [], menuOpen: false });
    expect(store.read(a).sending).toBe(false);
    store.patch(a, { text: "A 群新输入" });
    store.patch(b, { text: "B 群后续输入", mentions: ["bot-c"] });
    await store.send(b, dispatch);
    expect(dispatch).toHaveBeenCalledTimes(1);
    reject(new Error("离线"));
    await expect(pending).rejects.toThrow("离线");
    expect(store.read(a).text).toBe("A 群新输入");
    expect(store.read(b)).toMatchObject({ text: "B 群草稿\nB 群后续输入", mentions: ["bot-b", "bot-c"], sending: false });
  });

  it("成功发送后保留原群后续输入，不清空其他群或宿主草稿", async () => {
    const store = new GroupDraftStore();
    const key = groupDraftKey("host", "room");
    store.patch(key, { text: "原消息" });
    let finish!: () => void;
    const pending = store.send(key, () => new Promise<void>((resolve) => { finish = resolve; }));
    store.patch(key, { text: "下一条" });
    finish();
    await pending;
    expect(store.read(key)).toMatchObject({ text: "下一条", sending: false });
    expect(groupDraftKey("a:b", "c")).not.toBe(groupDraftKey("a", "b:c"));
  });

  it("活跃与归档私聊目录均剔除群主线和 Thread Agent，保留无群标签的历史私聊", async () => {
    const make = (id: string, archivedAt: string | null, labels: Record<string, string> = {}) => ({ agent: {
      ...makeDirectChat({ id, title: id, updatedAt: "2026-12-03T09:00:00.000Z" }), archivedAt, labels,
    } });
    const entries = [make("direct", null), make("old-direct", "2026-12-03"),
      make("main", null, { [ROOM_ID_LABEL]: "room-x" }),
      make("thread", null, { [ROOM_ID_LABEL]: "room-x", "paseo-bots.room-role": "thread" }),
      make("archived-thread", "2026-12-03", { [ROOM_ID_LABEL]: "room-x" })];
    const list = vi.fn().mockResolvedValue({ entries, pageInfo: { hasMore: false } });
    expect((await listBotChats({ agents: { list } } as never, "bot-x")).map((a) => a.id)).toEqual(["direct"]);
    expect((await listArchivedBotChats({ agents: { list } } as never, "bot-x")).map((a) => a.id)).toEqual(["old-direct"]);
  });

  it.each([
    ["user_message", { text: "任务 Brief" }, "用户：任务 Brief"],
    ["assistant_message", { text: "交付结论" }, "回复：交付结论"],
    ["reasoning", { text: "检查边界" }, "思考：检查边界"],
    ["thought", { text: "检查权限" }, "思考：检查权限"],
    ["tool_call", { name: "read_file", status: "completed" }, "工具：read_file · completed"],
  ])("从 entry.item 读取 %s 的真实内容", (type, payload, expected) => {
    expect(threadTimelineSummary({ item: { type, ...payload } })).toBe(expected);
  });

  it("显式开启后可找回归档群，归档群不重复计入 Needs you", () => {
    const archived = makeRoom({ id: "room-archived", name: "归档资产", archivedAt: "2026-12-03", needsYou: true });
    const input = { rooms: [archived], directChats: [], botsById: new Map(), pinnedRoomIds: new Set<string>(), pinnedChatIds: new Set<string>(), chatTitles: {}, fallbackChatTitle: "新会话" };
    expect(buildUnifiedStreamItems(input)).toEqual([]);
    const shown = buildUnifiedStreamItems({ ...input, includeArchived: true });
    expect(shown.map((item) => item.key)).toEqual(["group:room-archived"]);
    expect(countNeedsYou(shown)).toBe(0);
  });
});

describe("v5 Phase 1: 零硬编码色值红线断言（100% 绑定 Paseo 语义主题 Token）", () => {
  it("client/group/* 与 client/SettingsScreen.tsx 中不得出现任何硬编码 #hex 或 rgb()/rgba() 色值", () => {
    const root = path.resolve(__dirname, "..");
    const groupDir = path.join(root, "client", "group");
    const files = fs
      .readdirSync(groupDir)
      .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
      .map((name) => path.join(groupDir, name));
    files.push(path.join(root, "client", "SettingsScreen.tsx"));

    const hardcodedColorPattern = /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(/;
    const violations: string[] = [];

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content).not.toContain("foregroundExtraMuted");
      const lines = content.split("\n");
      lines.forEach((line, index) => {
        if (hardcodedColorPattern.test(line)) {
          violations.push(`${path.relative(root, filePath)}:${index + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations).toEqual([]);
  });
});

describe("v5 Phase 1: 群聊输入框对齐原版样式 + @筛选/上下键导航/键盘鼠标 hover 防打架", () => {
  it("filterGroupMentionMembers 支持按 @query 实时筛选并按主控→在席→休眠排序", () => {
    const bots = new Map<string, Bot>([
      ["bot-a", makeBot("bot-a", "Alice")],
      ["bot-b", makeBot("bot-b", "Bob")],
      ["bot-c", makeBot("bot-c", "Alex")],
    ]);
    const members = [
      { botId: "bot-c", status: "sleeping" },
      { botId: "bot-b", status: "active" },
      { botId: "bot-a", status: "active" },
    ];
    const all = filterGroupMentionMembers({ members, botsById: bots, primaryBotId: "bot-b", query: "" });
    expect(all.map((m) => m.botId)).toEqual(["bot-b", "bot-a", "bot-c"]);

    const filtered = filterGroupMentionMembers({ members, botsById: bots, primaryBotId: "bot-b", query: "al" });
    expect(filtered.map((m) => m.botId)).toEqual(["bot-a", "bot-c"]);

    const match = parseMentionQuery("请让 @al")!;
    expect(replaceMentionToken("请让 @al", match, "Alice")).toBe("请让 @Alice ");
  });

  it("createPointerHoverGuard 键盘导航期间锁定静止鼠标 hover，仅在真实位移后解锁", () => {
    const guard = createPointerHoverGuard();
    expect(guard.canHover()).toBe(true);
    expect(guard.onPointerMove(100, 200)).toBe(true);

    guard.lockKeyboard();
    expect(guard.canHover()).toBe(false);
    // 相同坐标不解锁，防止滚动或重渲染时静止光标抢夺高亮
    expect(guard.onPointerMove(100, 200)).toBe(false);
    expect(guard.canHover()).toBe(false);

    // 真实移动鼠标后解锁
    expect(guard.onPointerMove(104, 200)).toBe(true);
    expect(guard.canHover()).toBe(true);
  });

  it("GroupChatPane 不再渲染 @ 按钮、关闭输入框焦点粗框，且支持 @a 筛选与上下键+回车选中", async () => {
    const bots = [makeBot("bot-a", "Alice"), makeBot("bot-b", "Bob"), makeBot("bot-c", "Alex")];
    const snapshot = GroupRoomSnapshotSchema.parse({
      room: {
        id: "room-mention-ui",
        name: "提及测试群",
        primaryBotId: "bot-b",
        members: [
          { botId: "bot-a", status: "active", agentId: null, lastSyncedSeq: 0, joinedAt: "2026-12-03T00:00:00.000Z" },
          { botId: "bot-b", status: "active", agentId: null, lastSyncedSeq: 0, joinedAt: "2026-12-03T00:00:00.000Z" },
          { botId: "bot-c", status: "sleeping", agentId: null, lastSyncedSeq: 0, joinedAt: "2026-12-03T00:00:00.000Z" },
        ],
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
      },
      messages: [],
      threads: [],
      library: [],
    });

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

    const onSendMessage = vi.fn().mockResolvedValue(undefined);
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        createElement(GroupChatPane, {
          hostId: "host-mention",
          roomId: "room-mention-ui",
          colors,
          snapshot,
          loading: false,
          bots,
          groups: [],
          loopCap: 3,
          localApi: null,
          compact: false,
          bottomInset: 0,
          onRenameRoom: vi.fn().mockResolvedValue(undefined),
          onSendMessage,
          onSetPrimary: vi.fn().mockResolvedValue(undefined),
          onToggleMemberStatus: vi.fn().mockResolvedValue(undefined),
          onInviteMembers: vi.fn().mockResolvedValue(undefined),
          onRemoveMember: vi.fn().mockResolvedValue(undefined),
          onContinue1v1: vi.fn().mockResolvedValue(undefined),
          onSteerThread: vi.fn().mockResolvedValue(undefined),
          onStopThread: vi.fn().mockResolvedValue(undefined),
          onContinueLoop: vi.fn().mockResolvedValue(undefined),
        }),
      );
    });

    // 不再显示 @ 图标按钮
    expect(tree.root.findAll((node) => node.props?.accessibilityLabel === "@mention")).toHaveLength(0);

    // TextInput 关闭默认焦点粗框
    const input = tree.root.findByType("TextInput" as never);
    const styles = Array.isArray(input.props.style) ? input.props.style.filter(Boolean) : [input.props.style];
    expect(styles.some((s: Record<string, unknown>) => s.outlineWidth === 0 && s.outlineStyle === "none")).toBe(true);

    // 输入 @al 实时筛选出 Alice 和 Alex（排除 Bob）
    await act(async () => {
      input.props.onChangeText("@al");
    });
    const items = tree.root.findAll((node) => node.props?.accessibilityRole === "menuitem");
    expect(items.map((item) => item.props.accessibilityLabel)).toEqual(["Alice", "Alex"]);

    // 按 ArrowDown 切到第二项 Alex，再按 Enter 选中并替换 @al 为 @Alex
    await act(async () => {
      input.props.onKeyPress({ nativeEvent: { key: "ArrowDown" }, preventDefault: vi.fn() });
    });
    await act(async () => {
      input.props.onKeyPress({ nativeEvent: { key: "Enter", shiftKey: false }, preventDefault: vi.fn() });
    });
    expect(tree.root.findByType("TextInput" as never).props.value).toBe("@Alex ");
  });
});
