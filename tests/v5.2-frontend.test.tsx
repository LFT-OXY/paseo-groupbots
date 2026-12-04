import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTheme } from "@getpaseo/plugin";
import { createElement } from "react";
import type { Bot } from "../shared/bot";
import {
  GroupRoomSnapshotSchema,
  type GroupDelegation,
  type GroupThread,
  type RoomMember,
} from "../shared/group-room";

const mocked = vi.hoisted(() => ({
  menuOpen: vi.fn(),
  measureAnchor: vi.fn().mockResolvedValue({ x: 100, y: 100, width: 24, height: 24 }),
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
  useSettings: () => ({ status: "ready", values: { bots: [] } }),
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
  useToast: () => mocked.toast,
}));

vi.mock("../client/ui/Menu", () => ({
  useMenu: () => ({ open: mocked.menuOpen }),
  measureAnchor: mocked.measureAnchor,
  contextMenuProps: () => ({}),
}));
vi.mock("../client/useChat", () => ({ useChat: () => ({ entries: [], loading: false, hasOlder: false }) }));
vi.mock("../client/chat/Permission", () => ({ PermissionCard: "PermissionCard" }));
vi.mock("../client/chat/stream/InteractionCard", () => ({ InteractionCard: "InteractionCard" }));
vi.mock("../client/chat/Composer", () => ({ Composer: "Composer" }));
vi.mock("../client/chat/Stream", () => ({ ChatStream: "ChatStream" }));
vi.mock("../client/chat/Bookmarks", () => ({
  BookmarksSheet: "BookmarksSheet",
  useMessageBookmarks: () => ({ ready: false, bookmarks: [], savedRows: new Set(), change: vi.fn() }),
}));
vi.mock("../client/data", () => ({
  useDeletedChatKeys: () => () => [],
  useDelegations: () => ({ data: [] }),
  useProviders: () => ({ isLoading: false, data: [] }),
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

import {
  countActiveWorkItems,
  GroupRightDrawer,
  groupThreadsAndDelegations,
  resolveMemberWorkState,
} from "../client/group/GroupRightDrawer";
import { GroupChatPane, type GroupChatPaneProps } from "../client/group/GroupChatPane";
import { ChatPane } from "../client/ChatPane";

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

function makeThread(overrides: Partial<GroupThread> & { id: string; targetBotId: string; agentId: string }): GroupThread {
  return {
    roomId: "room-v52",
    requesterBotId: "bot-lead",
    requesterAgentId: null,
    parentThreadId: null,
    batchId: null,
    relayRound: 0,
    title: `Thread ${overrides.id}`,
    brief: "brief",
    artifactRefs: [],
    status: "running",
    summaryReply: "",
    error: null,
    stepCount: 0,
    steerGeneration: 0,
    sourceMessageId: null,
    createdAt: "2026-12-03T10:00:00.000Z",
    updatedAt: "2026-12-03T10:05:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

function makeDelegation(
  overrides: Partial<GroupDelegation> & { agentId: string; requesterBotId: string; targetBotId: string },
): GroupDelegation {
  return {
    title: `Delegation ${overrides.agentId}`,
    status: "running",
    pendingPermissionCount: 0,
    createdAt: "2026-12-03T10:00:00.000Z",
    updatedAt: "2026-12-03T10:06:00.000Z",
    ...overrides,
  };
}

let tree: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(async () => {
  if (tree) await act(async () => { tree!.unmount(); });
  tree = undefined;
});

describe("v5.2 PRD 2.1: resolveMemberWorkState 优先级与任务计数", () => {
  const activeMember: Pick<RoomMember, "botId" | "status" | "agentId"> = {
    botId: "bot-lead",
    status: "active",
    agentId: "agent-lead-main",
  };
  const sleepingMember: Pick<RoomMember, "botId" | "status" | "agentId"> = {
    botId: "bot-qa",
    status: "sleeping",
    agentId: null,
  };

  it("严格遵循 permission > working > sleeping > idle 优先级", () => {
    // 1. 同时在 runningBotIds 与 permissionBotIds 时，permission 胜出
    const permState = resolveMemberWorkState({
      member: activeMember,
      runningBotIds: ["bot-lead"],
      permissionBotIds: ["bot-lead"],
      threads: [],
      delegations: [],
    });
    expect(permState.kind).toBe("permission");
    expect(permState.targetSession).toEqual({ botId: "bot-lead", agentId: "agent-lead-main" });

    // 2. 休眠成员若有待审批委派任务，permission 优先于 sleeping
    const sleepingPerm = resolveMemberWorkState({
      member: sleepingMember,
      runningBotIds: [],
      permissionBotIds: [],
      threads: [],
      delegations: [
        makeDelegation({
          agentId: "agent-del-perm",
          requesterBotId: "bot-qa",
          targetBotId: "bot-fe",
          status: "permission",
          pendingPermissionCount: 1,
        }),
      ],
    });
    expect(sleepingPerm.kind).toBe("permission");
    expect(sleepingPerm.targetSession).toEqual({ botId: "bot-fe", agentId: "agent-del-perm" });

    // 3. 仅主线运行 -> working + mainRunning: true + activeTaskCount: 0
    const thinkingState = resolveMemberWorkState({
      member: activeMember,
      runningBotIds: ["bot-lead"],
      permissionBotIds: [],
      threads: [],
      delegations: [],
    });
    expect(thinkingState).toMatchObject({
      kind: "working",
      mainRunning: true,
      activeTaskCount: 0,
      targetSession: { botId: "bot-lead", agentId: "agent-lead-main" },
    });

    // 4. 作为 requesterBotId 派发了 1 个运行中群线程 + 1 个运行中委派 -> working + activeTaskCount: 2
    const tasksState = resolveMemberWorkState({
      member: activeMember,
      runningBotIds: [],
      permissionBotIds: [],
      threads: [makeThread({ id: "t-1", requesterBotId: "bot-lead", targetBotId: "bot-be", agentId: "agent-be-1", status: "running" })],
      delegations: [
        makeDelegation({ agentId: "agent-fe-1", requesterBotId: "bot-lead", targetBotId: "bot-fe", status: "running" }),
        makeDelegation({ agentId: "agent-fe-done", requesterBotId: "bot-lead", targetBotId: "bot-fe", status: "finished" }),
      ],
    });
    expect(tasksState).toMatchObject({
      kind: "working",
      mainRunning: false,
      activeTaskCount: 2,
      targetSession: { botId: "bot-be", agentId: "agent-be-1" },
    });

    // 5. 休眠且无活跃任务 -> sleeping
    const sleepState = resolveMemberWorkState({
      member: sleepingMember,
      runningBotIds: [],
      permissionBotIds: [],
      threads: [],
      delegations: [],
    });
    expect(sleepState).toMatchObject({ kind: "sleeping", activeTaskCount: 0, mainRunning: false, targetSession: null });

    // 6. 在席且无活跃任务 -> idle
    const idleState = resolveMemberWorkState({
      member: activeMember,
      runningBotIds: [],
      permissionBotIds: [],
      threads: [],
      delegations: [],
    });
    expect(idleState).toMatchObject({
      kind: "idle",
      activeTaskCount: 0,
      mainRunning: false,
      targetSession: { botId: "bot-lead", agentId: "agent-lead-main" },
    });
  });
});

describe("v5.2 PRD 2.3: Threads + Delegations 聚合分组与实时计数", () => {
  it("统一按 进行中 → 待处理 → 已完成/失败 分组并按更新时间降序，且准确统计活跃数", () => {
    const threads: GroupThread[] = [
      makeThread({ id: "t-run", targetBotId: "bot-be", agentId: "ag-t-run", status: "running", updatedAt: "2026-12-03T10:01:00.000Z" }),
      makeThread({ id: "t-done", targetBotId: "bot-be", agentId: "ag-t-done", status: "finished", updatedAt: "2026-12-03T09:50:00.000Z" }),
    ];
    const delegations: GroupDelegation[] = [
      makeDelegation({ agentId: "ag-d-run", requesterBotId: "bot-lead", targetBotId: "bot-fe", status: "running", updatedAt: "2026-12-03T10:05:00.000Z" }),
      makeDelegation({ agentId: "ag-d-perm", requesterBotId: "bot-lead", targetBotId: "bot-qa", status: "permission", updatedAt: "2026-12-03T10:04:00.000Z" }),
      makeDelegation({ agentId: "ag-d-err", requesterBotId: "bot-lead", targetBotId: "bot-ops", status: "error", updatedAt: "2026-12-03T10:03:00.000Z" }),
    ];

    const grouped = groupThreadsAndDelegations(threads, delegations);
    expect(grouped.running.map((i) => i.id)).toEqual(["delegation:ag-d-run", "thread:t-run"]);
    expect(grouped.attention.map((i) => i.id)).toEqual(["delegation:ag-d-perm"]);
    expect(grouped.done.map((i) => i.id)).toEqual(["delegation:ag-d-err", "thread:t-done"]);

    expect(countActiveWorkItems(threads, delegations)).toEqual({
      activeThreads: 1,
      activeDelegations: 2,
      activeTotal: 3,
      total: 5,
    });
  });
});

describe("v5.2 UI: 成员卡片方案 A、Threads 委派透出与一键跳转/返回原群", () => {
  const botLead = makeBot("bot-lead", "技术总管");
  const botFe = makeBot("bot-fe", "前端研发");
  const botBe = makeBot("bot-be", "后端研发");
  const botsById = new Map<string, Bot>([
    [botLead.id, botLead],
    [botFe.id, botFe],
    [botBe.id, botBe],
  ]);

  it("成员卡片保留紧凑管理操作，明面展示执行记录且更多菜单去重", async () => {
    const onOpenAgentSession = vi.fn();
    const room = GroupRoomSnapshotSchema.parse({
      room: {
        id: "room-v52",
        name: "全栈研发群",
        primaryBotId: "bot-lead",
        members: [
          { botId: "bot-lead", status: "active", agentId: "agent-lead", joinedAt: "2026-12-03T00:00:00.000Z" },
          { botId: "bot-be", status: "active", agentId: "agent-be", joinedAt: "2026-12-03T00:00:00.000Z" },
        ],
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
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
          room,
          threads: [],
          delegations: [
            makeDelegation({ agentId: "agent-fe-1", requesterBotId: "bot-lead", targetBotId: "bot-fe", status: "running" }),
          ],
          library: [],
          botsById,
          teamNameByBotId: new Map(),
          expandedThreadId: null,
          compact: false,
          runningBotIds: [],
          permissionBotIds: [],
          onClose: vi.fn(),
          onInviteMembers: vi.fn(),
          onSetPrimary: vi.fn(),
          onToggleMemberStatus: vi.fn(),
          onContinue1v1: vi.fn(),
          onRemoveMember: vi.fn(),
          onFocusThread: vi.fn(),
          onSteerThread: vi.fn(async () => {}),
          onStopThread: vi.fn(async () => {}),
          onOpenAgentSession,
        }),
      );
    });

    const allTexts = tree!.root.findAllByType("Text" as never).map((n) => String(n.props.children));
    // 不再渲染冗余的「活跃/在席」胶囊，低频管理操作仍收在菜单中。
    expect(allTexts).not.toContain("在席");
    expect(allTexts).not.toContain("Active");
    expect(allTexts).not.toContain("带摘要转 1v1");
    expect(allTexts).not.toContain("移出本群");

    // 技术总管有 1 项运行中委派任务，点击状态微标直接跳转至目标委派会话
    const workingBtn = tree!.root.findAllByType("Pressable" as never).find((node) =>
      /进行中 · 1 项任务|Working · 1 tasks/.test(String(node.props.accessibilityLabel ?? "")),
    );
    expect(workingBtn).toBeTruthy();
    await act(async () => { workingBtn!.props.onPress(); });
    expect(onOpenAgentSession).toHaveBeenCalledWith("bot-fe", "agent-fe-1");

    // 执行记录提升为明面按钮，跳转成员在本群的会话，而非当前运行的委派。
    const recordButtons = tree!.root.findAllByType("Pressable" as never).filter((node) =>
      node.findAllByType("Text" as never).some((text) => text.props.children === "Execution history"),
    );
    expect(recordButtons).toHaveLength(2);
    expect(recordButtons.every((node) => node.props.disabled === false)).toBe(true);
    await act(async () => { recordButtons[1]!.props.onPress(); });
    expect(onOpenAgentSession).toHaveBeenLastCalledWith("bot-be", "agent-be");

    // 更多菜单只保留「设为主控」「移出本群」，不重复提供执行记录入口。
    const moreButtons = tree!.root.findAllByType("Pressable" as never).filter((node) =>
      ["更多操作", "More actions"].includes(String(node.props.accessibilityLabel ?? "")),
    );
    expect(moreButtons.length).toBe(2);
    await act(async () => { moreButtons[1]!.props.onPress(); });
    expect(mocked.menuOpen).toHaveBeenCalledTimes(1);
    const menuEntries = mocked.menuOpen.mock.calls[0]![0].entries as { icon?: string; destructive?: boolean }[];
    expect(menuEntries.some((e) => e.icon === "Crown")).toBe(true);
    expect(menuEntries.some((e) => e.icon === "ExternalLink" || e.icon === "FileText")).toBe(false);
    expect(menuEntries.some((e) => e.icon === "UserMinus" && e.destructive)).toBe(true);
  });

  it("Threads 聚合计数与无转圈内联状态胶囊同步，运行和待审批均可直达抽屉", async () => {
    const onOpenAgentSession = vi.fn();
    const snapshot = GroupRoomSnapshotSchema.parse({
      room: {
        id: "room-v52",
        name: "全栈研发群",
        primaryBotId: "bot-lead",
        members: [{ botId: "bot-lead", status: "active", agentId: "agent-lead", joinedAt: "2026-12-03T00:00:00.000Z" }],
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
      },
      messages: [],
      threads: [
        makeThread({ id: "t-1", requesterBotId: "bot-lead", targetBotId: "bot-be", agentId: "agent-be-thread", title: "后端接口实现", status: "running" }),
      ],
      delegations: [
        makeDelegation({ agentId: "agent-fe-del", requesterBotId: "bot-lead", targetBotId: "bot-fe", title: "前端卡片精简", status: "running" }),
      ],
      library: [],
      runningBotIds: [],
      permissionBotIds: [],
    });

    await act(async () => {
      tree = create(
        createElement(GroupChatPane, {
          colors,
          hostId: "local",
          roomId: "room-v52",
          snapshot,
          loading: false,
          bots: [botLead, botFe, botBe],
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
          onOpenAgentSession,
        }),
      );
    });

    // 顶栏 Threads 按钮 badge 显示 2/2
    const textsBefore = tree!.root.findAllByType("Text" as never).map((n) => String(n.props.children));
    expect(textsBefore).toContain("2/2");

    // 独立运行横条已移除；工具栏胶囊显示数量且不包含转圈。
    const oldHint = tree!.root.findAllByType("Pressable" as never).find((node) =>
      /2.*background|2 项任务后台运行中/.test(String(node.props.accessibilityLabel ?? "")),
    );
    expect(oldHint).toBeUndefined();
    const statusCapsule = tree!.root.findAllByType("Pressable" as never).find((node) =>
      node.props.accessibilityLabel === "2 in progress",
    );
    expect(statusCapsule).toBeTruthy();
    expect(statusCapsule!.findAllByType("ActivityIndicator" as never)).toHaveLength(0);
    expect(statusCapsule!.findByType("Text" as never).props.children).toBe("· 2 in progress");
    await act(async () => { statusCapsule!.props.onPress(); });
    expect(tree!.root.findByType(GroupRightDrawer).props.mode).toBe("threads");

    const textsAfter = tree!.root.findAllByType("Text" as never).map((n) => String(n.props.children));
    expect(textsAfter).toContain("技术总管 → 前端研发");
    expect(textsAfter).toContain("前端卡片精简");
    expect(textsAfter).toContain("后端接口实现");

    // 点击委派卡片的「查看会话」按钮
    const openSessionBtns = tree!.root.findAllByType("Pressable" as never).filter((node) =>
      ["查看会话", "View session"].includes(String(node.props.accessibilityLabel ?? "")),
    );
    expect(openSessionBtns.length).toBe(2);
    await act(async () => { openSessionBtns[0]!.props.onPress(); });
    expect(onOpenAgentSession).toHaveBeenCalledWith("bot-fe", "agent-fe-del");

    // 待审批优先于运行数量，仍在同一工具栏槽位内并直达 Threads。
    const paneProps = tree!.root.findByType(GroupChatPane).props as GroupChatPaneProps;
    await act(async () => {
      tree!.update(createElement(GroupChatPane, { ...paneProps, snapshot: { ...snapshot, permissionBotIds: ["bot-lead"] } }));
    });
    await act(async () => { tree!.root.findByType(GroupRightDrawer).props.onClose(); });
    const permissionCapsule = tree!.root.findAllByType("Pressable" as never).find((node) => node.props.accessibilityLabel === "Approval needed");
    expect(permissionCapsule).toBeTruthy();
    expect(permissionCapsule!.findByType("Text" as never).props.children).toBe("Approval needed");
    expect(permissionCapsule!.findAllByType("ActivityIndicator" as never)).toHaveLength(0);
    await act(async () => { permissionCapsule!.props.onPress(); });
    expect(tree!.root.findByType(GroupRightDrawer).props.mode).toBe("members");
  });

  it("ChatPane 在 returnToGroup 存在时显示返回原群面包屑，点击触发 onReturnToGroup", async () => {
    const onReturnToGroup = vi.fn();
    await act(async () => {
      tree = create(
        createElement(ChatPane, {
          colors,
          bot: botFe,
          host: { key: "local", label: "Local", isLocal: true, online: true, api: null },
          chat: { agent: null, entries: [], loading: false, error: null, hasOlder: false, loadingOlder: false, loadOlder: vi.fn(), retry: vi.fn(), retrying: false },
          chatId: "agent-fe-del",
          panelOpen: false,
          layout: { compact: false, platform: "web" },
          keyboardOpen: false,
          typeVersion: 1,
          onBotMenu: vi.fn(),
          onTogglePanel: vi.fn(),
          onStart: vi.fn(async () => {}),
          onOpenChat: vi.fn(),
          returnToGroup: { roomId: "room-v52", roomName: "全栈研发群" },
          onReturnToGroup,
        }),
      );
    });

    const backBtn = tree!.root.findAllByType("Pressable" as never).find((node) =>
      /返回群聊：全栈研发群|Back to group: 全栈研发群/.test(String(node.props.accessibilityLabel ?? "")),
    );
    expect(backBtn).toBeTruthy();
    await act(async () => { backBtn!.props.onPress(); });
    expect(onReturnToGroup).toHaveBeenCalledTimes(1);
  });

  it("chatScreen 路由参数透传 returnGroupId / returnGroupName 并在普通切会话时清空", async () => {
    const { chatScreen } = await import("../client/screen-navigation");
    const withReturn = chatScreen(
      { botId: "bot-fe", chatId: "agent-fe-del" },
      "前端研发",
      undefined,
      { roomId: "room-v52", roomName: "全栈研发群" },
    );
    expect(withReturn.params).toMatchObject({
      botId: "bot-fe",
      chatId: "agent-fe-del",
      returnGroupId: "room-v52",
      returnGroupName: "全栈研发群",
    });

    const withoutReturn = chatScreen({ botId: "bot-fe", chatId: "agent-fe-del" }, "前端研发");
    expect(withoutReturn.params).not.toHaveProperty("returnGroupId");
    expect(withoutReturn.params).not.toHaveProperty("returnGroupName");
  });
});
