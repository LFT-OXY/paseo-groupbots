import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTheme } from "@getpaseo/plugin";
import { createElement } from "react";
import type { Bot } from "../shared/bot";
import {
  DEFAULT_GROUP_LOOP_CAP,
  GroupLibraryItemSchema,
  GroupRoomSnapshotSchema,
  type GroupAutonomyMode,
  type GroupThread,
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

vi.mock("@getpaseo/plugin/client/ui", async () => {
  const { createElement } = await import("react");
  const Modal = Object.assign(
    (props: Record<string, unknown>) => createElement("Modal", props),
    { Content: (props: Record<string, unknown>) => createElement("ModalContent", props) },
  );
  return {
    copyText: vi.fn().mockResolvedValue(undefined),
    Icon: "Icon",
    Markdown: "Markdown",
    Modal,
    ScrollView: "ScrollView",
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
  useMenu: () => ({ open: mocked.menuOpen }),
  measureAnchor: mocked.measureAnchor,
  contextMenuProps: () => ({}),
}));
vi.mock("../client/useChat", () => ({ useChat: () => ({ entries: [], loading: false, hasOlder: false }) }));
vi.mock("../client/chat/Permission", () => ({ PermissionCard: "PermissionCard" }));
vi.mock("../client/chat/stream/InteractionCard", () => ({ InteractionCard: "InteractionCard" }));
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

import { CreateGroupDialog } from "../client/group/GroupDialogs";
import { GroupChatPane } from "../client/group/GroupChatPane";
import { canStopGroupThread, GroupRightDrawer } from "../client/group/GroupRightDrawer";
import { t } from "../client/i18n";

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

function makeThread(
  overrides: Partial<GroupThread> & { id: string; targetBotId: string; agentId: string },
): GroupThread {
  return {
    roomId: "room-v6",
    requesterBotId: "bot-lead",
    requesterAgentId: "agent-lead",
    parentThreadId: null,
    batchId: "batch-1",
    relayRound: 1,
    title: `Thread ${overrides.id}`,
    brief: "brief",
    artifactRefs: [],
    status: "running",
    summaryReply: "",
    error: null,
    stepCount: 0,
    steerGeneration: 0,
    sourceMessageId: null,
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:05:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

function makeSnapshot(options?: {
  autonomyMode?: GroupAutonomyMode;
  autoRelayPaused?: boolean;
  archivedAt?: string | null;
  relayDepth?: number;
  threads?: GroupThread[];
}) {
  return GroupRoomSnapshotSchema.parse({
    room: {
      id: "room-v6",
      name: "v6 自动编排群",
      primaryBotId: "bot-lead",
      autonomyMode: options?.autonomyMode ?? "milestone_auto",
      autoRelayPaused: options?.autoRelayPaused ?? false,
      archivedAt: options?.archivedAt ?? null,
      relayChain:
        options?.relayDepth !== undefined
          ? { chainId: "chain-1", depth: options.relayDepth, capped: false, cappedAt: null }
          : null,
      members: [
        { botId: "bot-lead", status: "active", agentId: "agent-lead", joinedAt: "2026-12-04T00:00:00.000Z" },
        { botId: "bot-fe", status: "active", agentId: "agent-fe", joinedAt: "2026-12-04T00:00:00.000Z" },
      ],
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    },
    messages: [],
    threads: options?.threads ?? [],
    delegations: [],
    library: [],
    runningBotIds: [],
    permissionBotIds: [],
  });
}

let tree: ReactTestRenderer | undefined;
const botLead = makeBot("bot-lead", "技术总管");
const botFe = makeBot("bot-fe", "前端研发");
const botsById = new Map<string, Bot>([
  [botLead.id, botLead],
  [botFe.id, botFe],
]);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  if (tree) {
    await act(async () => {
      tree!.unmount();
    });
  }
  tree = undefined;
});

describe("v6.0 CreateGroupDialog 协作模式选择器", () => {
  it("默认选中 milestone_auto，可切换为 full_auto 并透传给 onSubmit", async () => {
    const onSubmit = vi.fn(async () => {});
    const onClose = vi.fn();

    await act(async () => {
      tree = create(
        createElement(CreateGroupDialog, {
          colors,
          bots: [botLead, botFe],
          groups: [],
          onClose,
          onSubmit,
        }),
      );
    });

    const radioGroup = tree!.root.findByProps({ accessibilityRole: "radiogroup" });
    expect(["Collaboration mode", "协作模式"]).toContain(radioGroup.props.accessibilityLabel);
    const radios = radioGroup
      .findAllByType("Pressable" as never)
      .filter((node) => node.props.accessibilityRole === "radio");
    expect(radios).toHaveLength(2);

    const milestoneOption = radios.find((node) =>
      node
        .findAllByType("Text" as never)
        .some((text) => ["Auto after milestone approval", "节点确认后全自动"].includes(String(text.props.children))),
    );
    const fullAutoOption = radios.find((node) =>
      node
        .findAllByType("Text" as never)
        .some((text) => ["Full auto to delivery", "全自动跑到底"].includes(String(text.props.children))),
    );

    expect(milestoneOption).toBeTruthy();
    expect(fullAutoOption).toBeTruthy();
    expect(milestoneOption!.props.accessibilityState).toEqual({ checked: true });
    expect(fullAutoOption!.props.accessibilityState).toEqual({ checked: false });

    // 输入群名称
    const nameInput = tree!.root.findAllByType("TextInput" as never).find((node) => !node.props.multiline)!;
    await act(async () => {
      nameInput.props.onChangeText("v6 全自动测试群");
    });

    // 切换为 full_auto
    await act(async () => {
      fullAutoOption!.props.onPress();
    });
    expect(fullAutoOption!.props.accessibilityState).toEqual({ checked: true });
    expect(milestoneOption!.props.accessibilityState).toEqual({ checked: false });
    expect(radios.filter((node) => node.props.accessibilityState.checked === true)).toHaveLength(1);
    expect(radios.filter((node) => node.props.accessibilityState.checked === false)).toHaveLength(1);

    // 提交创建
    const submitBtn = tree!.root
      .findAllByType("Pressable" as never)
      .find((node) =>
        node
          .findAllByType("Text" as never)
          .some((text) => ["Create Group", "创建协作群"].includes(String(text.props.children))),
      );
    expect(submitBtn).toBeTruthy();
    await act(async () => {
      submitBtn!.props.onPress();
    });

    expect(onSubmit).toHaveBeenCalledWith({
      name: "v6 全自动测试群",
      instructions: "",
      memberBotIds: ["bot-lead"],
      primaryBotId: "bot-lead",
      autonomyMode: "full_auto",
    });
  });
});

function basePaneProps(snapshot: ReturnType<typeof makeSnapshot>) {
  return {
    colors,
    hostId: "local",
    roomId: "room-v6",
    snapshot,
    loading: false,
    bots: [botLead, botFe],
    groups: [],
    loopCap: DEFAULT_GROUP_LOOP_CAP,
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
  };
}

describe("v6.0 GroupChatPane 顶栏自治模式微胶囊与自动接力状态条", () => {
  it("顶栏展示自治模式微胶囊并支持一键切换，归档只读态不可切换", async () => {
    const onChangeAutonomyMode = vi.fn(async () => {});
    const snapshot = makeSnapshot({ autonomyMode: "milestone_auto" });

    await act(async () => {
      tree = create(
        createElement(GroupChatPane, {
          ...basePaneProps(snapshot),
          onChangeAutonomyMode,
        }),
      );
    });

    const autonomyPill = tree!.root
      .findAllByType("Pressable" as never)
      .find((node) => /Collaboration mode|协作模式/.test(String(node.props.accessibilityLabel ?? "")));
    expect(autonomyPill).toBeTruthy();
    expect(autonomyPill!.props.disabled).toBe(false);
    expect(
      autonomyPill!
        .findAllByType("Text" as never)
        .some((text) => ["Auto after approval", "节点后全自动"].includes(String(text.props.children))),
    ).toBe(true);

    // 点击一键切换到 full_auto
    await act(async () => {
      autonomyPill!.props.onPress();
    });
    expect(onChangeAutonomyMode).toHaveBeenCalledWith("full_auto");

    // 切换为归档只读态后，胶囊禁用且点击不触发回调
    onChangeAutonomyMode.mockClear();
    const archivedSnapshot = makeSnapshot({
      autonomyMode: "full_auto",
      archivedAt: "2026-12-04T11:00:00.000Z",
    });
    await act(async () => {
      tree!.update(
        createElement(GroupChatPane, {
          ...basePaneProps(archivedSnapshot),
          onChangeAutonomyMode,
        }),
      );
    });

    const archivedPill = tree!.root
      .findAllByType("Pressable" as never)
      .find((node) => /Collaboration mode|协作模式/.test(String(node.props.accessibilityLabel ?? "")));
    expect(archivedPill).toBeTruthy();
    expect(archivedPill!.props.disabled).toBe(true);
    await act(async () => {
      archivedPill!.props.onPress();
    });
    expect(onChangeAutonomyMode).not.toHaveBeenCalled();
  });

  it("顶部自动接力状态条：活跃态展示轮次与暂停按钮，暂停态展示恢复按钮，空闲未暂停时不渲染", async () => {
    const onToggleAutoRelayPaused = vi.fn(async () => {});

    // 1. 无活跃线程且未暂停 -> 不渲染状态条
    await act(async () => {
      tree = create(
        createElement(GroupChatPane, {
          ...basePaneProps(makeSnapshot({ autoRelayPaused: false, threads: [] })),
          onToggleAutoRelayPaused,
        }),
      );
    });
    const idleTexts = tree!.root.findAllByType("Text" as never).map((n) => String(n.props.children));
    expect(idleTexts.some((text) => /Auto-orchestrating|自动协作中|Auto-relay paused|已暂停自动接力/.test(text))).toBe(false);

    // 2. 有活跃线程 -> 展示轮次/运行中数量与「暂停接力」按钮
    const activeSnapshot = makeSnapshot({
      autoRelayPaused: false,
      relayDepth: 2,
      threads: [
        makeThread({ id: "t-1", targetBotId: "bot-fe", agentId: "ag-fe-1", status: "running" }),
        makeThread({ id: "t-2", targetBotId: "bot-fe", agentId: "ag-fe-2", status: "permission" }),
      ],
    });
    activeSnapshot.runningBotIds = ["bot-lead"];
    await act(async () => {
      tree!.update(
        createElement(GroupChatPane, {
          ...basePaneProps(activeSnapshot),
          onToggleAutoRelayPaused,
        }),
      );
    });

    const activeTexts = tree!.root.findAllByType("Text" as never).map((n) => String(n.props.children));
    expect(
      activeTexts.some(
        (text) =>
          text === "Auto-orchestrating · Round 2/8 · 2 running" ||
          text === "自动协作中 · 第 2/8 轮 · 2 个线程运行中",
      ),
    ).toBe(true);

    const pauseBtn = tree!.root
      .findAllByType("Pressable" as never)
      .find((node) => ["Pause relay", "暂停接力"].includes(String(node.props.accessibilityLabel ?? "")));
    expect(pauseBtn).toBeTruthy();
    await act(async () => {
      pauseBtn!.props.onPress();
    });
    expect(onToggleAutoRelayPaused).toHaveBeenCalledWith(true);

    // 3. 暂停态 -> 展示「已暂停自动接力」与「恢复接力」按钮
    onToggleAutoRelayPaused.mockClear();
    const pausedSnapshot = makeSnapshot({
      autoRelayPaused: true,
      relayDepth: 2,
      threads: [],
    });
    await act(async () => {
      tree!.update(
        createElement(GroupChatPane, {
          ...basePaneProps(pausedSnapshot),
          onToggleAutoRelayPaused,
        }),
      );
    });

    const pausedTexts = tree!.root.findAllByType("Text" as never).map((n) => String(n.props.children));
    expect(
      pausedTexts.some(
        (text) =>
          text === "Auto-relay paused · Round 2/8" ||
          text === "已暂停自动接力 · 第 2/8 轮",
      ),
    ).toBe(true);

    const resumeBtn = tree!.root
      .findAllByType("Pressable" as never)
      .find((node) => ["Resume relay", "恢复接力"].includes(String(node.props.accessibilityLabel ?? "")));
    expect(resumeBtn).toBeTruthy();
    await act(async () => {
      resumeBtn!.props.onPress();
    });
    expect(onToggleAutoRelayPaused).toHaveBeenCalledWith(false);
  });
});

describe("P1-07 主线接棒期间的暂停入口", () => {
  it("仅主线运行时显示运行数并可暂停，空闲及归档时隐藏", async () => {
    const snapshot = makeSnapshot({
      relayDepth: 2,
      threads: [makeThread({ id: "finished", targetBotId: "bot-fe", agentId: "ag-fe", status: "finished" })],
    });
    snapshot.runningBotIds = ["bot-lead"];
    const onToggleAutoRelayPaused = vi.fn(async () => {});
    const renderPane = () => createElement(GroupChatPane, {
      ...basePaneProps(snapshot),
      onToggleAutoRelayPaused,
    });
    const pauseButtons = () => tree!.root.findAllByType("Pressable" as never)
      .filter((node) => ["Pause relay", "暂停接力"].includes(node.props.accessibilityLabel));
    const relayTexts = () => tree!.root.findAllByType("Text" as never)
      .map((node) => String(node.props.children))
      .filter((text) => /Auto-orchestrating|自动协作中|Auto-relay paused|已暂停自动接力|Main chat|主线回复中/.test(text));

    await act(async () => { tree = create(renderPane()); });
    expect(relayTexts()).toEqual([expect.stringMatching(/Round 2\/8 · 1 replying|第 2\/8 轮 · 1 位成员回复中/)]);
    expect(pauseButtons()).toHaveLength(1);
    expect(pauseButtons()[0]!.props.disabled).toBe(false);
    await act(async () => { pauseButtons()[0]!.props.onPress(); });
    expect(onToggleAutoRelayPaused).toHaveBeenCalledExactlyOnceWith(true);

    // 普通主线回复（relayDepth=0 且无工作线程）不误显示为第 1 轮或线程运行中。
    snapshot.room.relayChain = { chainId: "chain-0", depth: 0, capped: false, cappedAt: null };
    await act(async () => { tree!.update(renderPane()); });
    expect(relayTexts()).toEqual([expect.stringMatching(/Main chat · 1 replying|主线回复中 · 1 位成员处理中/)]);
    expect(relayTexts()[0]).not.toMatch(/个线程运行中|Round 1/);

    snapshot.runningBotIds = [];
    await act(async () => { tree!.update(renderPane()); });
    expect(pauseButtons()).toHaveLength(0);
    expect(relayTexts()).toHaveLength(0);

    snapshot.runningBotIds = ["bot-lead"];
    snapshot.room.archivedAt = "2026-12-04T11:00:00.000Z";
    await act(async () => { tree!.update(renderPane()); });
    expect(pauseButtons()).toHaveLength(0);
    expect(relayTexts()).toHaveLength(0);
  });
});

describe("P1-01 等待子孙线程的停止入口", () => {
  function makeTree(status: GroupThread["status"] = "running", nested = false) {
    const parent = makeThread({ id: "parent", targetBotId: "bot-lead", agentId: "ag-parent", status: "finished" });
    const child = makeThread({ id: "child", targetBotId: "bot-fe", agentId: "ag-child", parentThreadId: parent.id, status: nested ? "finished" : status });
    const threads = [parent, child];
    if (nested) threads.push(makeThread({ id: "grandchild", targetBotId: "bot-fe", agentId: "ag-grandchild", parentThreadId: child.id, status }));
    return { parent, threads };
  }

  it.each([
    ["running", false],
    ["permission", false],
    ["running", true],
    ["permission", true],
  ] as const)("主消息流：子孙 %s（多层=%s）时微胶囊直达独立会话，停止由右侧抽屉承担", async (status, nested) => {
    const { parent, threads } = makeTree(status, nested);
    const snapshot = makeSnapshot({ threads });
    snapshot.messages = [{
      id: "parent-card", roomId: "room-v6", seq: 1, kind: "thread_card",
      senderBotId: null, text: "", mentions: [], threadId: parent.id,
      attachments: [], createdAt: parent.createdAt,
    }];
    const onStopThread = vi.fn(async () => {});
    const onOpenAgentSession = vi.fn();
    const stopButtons = () => tree!.root.findAllByType("Pressable" as never)
      .filter((node) => node.findAllByType("Text" as never)
        .some((text) => ["Stop", "停止"].includes(String(text.props.children))));

    await act(async () => {
      tree = create(createElement(GroupChatPane, { ...basePaneProps(snapshot), onStopThread, onOpenAgentSession }));
    });
    const pill = tree!.root.findAllByType("Pressable" as never)
      .find((node) => node.findAllByType("Text" as never)
        .some((text) => text.props.children === parent.title));
    expect(pill).toBeTruthy();
    await act(async () => { pill!.props.onPress(); });
    expect(onOpenAgentSession).toHaveBeenCalledExactlyOnceWith(parent.targetBotId, parent.agentId);
    expect(stopButtons()).toHaveLength(0);
    expect(onStopThread).not.toHaveBeenCalled();
    expect(canStopGroupThread(parent, snapshot.threads, snapshot.room)).toBe(true);
  });

  it.each([
    ["running", false],
    ["permission", false],
    ["running", true],
    ["permission", true],
  ] as const)("右侧抽屉：子孙 %s（多层=%s）时可停止父线程，结束后隐藏", async (status, nested) => {
    const { parent, threads } = makeTree(status, nested);
    const snapshot = makeSnapshot({ threads });
    const onStopThread = vi.fn(async () => {});
    const renderDrawer = () => createElement(GroupRightDrawer, {
      colors, mode: "threads", room: snapshot.room, threads: snapshot.threads,
      delegations: [], library: [], botsById, teamNameByBotId: new Map(),
      expandedThreadId: parent.id, compact: false, readOnly: !!snapshot.room.archivedAt,
      onClose: vi.fn(), onInviteMembers: vi.fn(), onSetPrimary: vi.fn(),
      onToggleMemberStatus: vi.fn(), onContinue1v1: vi.fn(), onRemoveMember: vi.fn(),
      onFocusThread: vi.fn(), onSteerThread: vi.fn(async () => {}), onStopThread,
    });
    const stopButtons = () => tree!.root.findAllByType("Pressable" as never)
      .filter((node) => node.findAllByType("Text" as never)
        .some((text) => ["Stop", "停止"].includes(String(text.props.children))));

    await act(async () => { tree = create(renderDrawer()); });
    expect(stopButtons()).toHaveLength(1);
    expect(stopButtons()[0]!.props.disabled).toBe(false);
    await act(async () => { stopButtons()[0]!.props.onPress(); });
    expect(onStopThread).toHaveBeenCalledExactlyOnceWith(parent.id);

    // 取消、错误和归档不能因仍有活跃子孙而出现停止入口。
    for (const parentStatus of ["canceled", "error"] as const) {
      snapshot.threads = snapshot.threads.map((thread) => thread.id === parent.id ? { ...thread, status: parentStatus } : thread);
      await act(async () => { tree!.update(renderDrawer()); });
      expect(stopButtons()).toHaveLength(0);
    }
    snapshot.threads = snapshot.threads.map((thread) => thread.id === parent.id ? { ...thread, status: "finished" } : thread);
    snapshot.room.archivedAt = "2026-12-04T11:00:00.000Z";
    await act(async () => { tree!.update(renderDrawer()); });
    expect(stopButtons()).toHaveLength(0);

    snapshot.room.archivedAt = null;
    snapshot.threads = snapshot.threads.map((thread) => ({ ...thread, status: "finished" }));
    await act(async () => { tree!.update(renderDrawer()); });
    expect(stopButtons()).toHaveLength(0);
  });

  it("异常父子环不会无限遍历，无关活跃线程不影响父线程", () => {
    const { parent, threads } = makeTree("finished");
    parent.parentThreadId = "child";
    threads.push(makeThread({ id: "unrelated", targetBotId: "bot-fe", agentId: "ag-unrelated" }));
    expect(canStopGroupThread(parent, threads)).toBe(false);
    threads[1]!.status = "permission";
    expect(canStopGroupThread(parent, threads)).toBe(true);
  });

  it("暂停期间子线程已结束但父批次尚未结算时，主消息流与右侧抽屉仍保留父线程停止入口", async () => {
    const parent = makeThread({ id: "parent", targetBotId: "bot-lead", agentId: "ag-parent", status: "finished", endedAt: "2026-12-04T10:01:00.000Z" });
    const child = makeThread({ id: "child", targetBotId: "bot-fe", agentId: "ag-child", parentThreadId: parent.id, batchId: "batch-1", status: "finished", endedAt: "2026-12-04T10:02:00.000Z" });
    const snapshot = makeSnapshot({ threads: [parent, child], autoRelayPaused: true, relayDepth: 1 });
    snapshot.room.meta = {
      groupRuntime: {
        threadChains: { [parent.id]: "chain-1", [child.id]: "chain-1" },
        dispatchedBatches: {},
        threadDispatched: { [parent.id]: true, [child.id]: true },
        parentContinuations: [],
      },
    };
    expect(canStopGroupThread(parent, snapshot.threads, snapshot.room)).toBe(true);

    // 批次已结算后不可再停止。
    snapshot.room.meta = {
      groupRuntime: {
        threadChains: { [parent.id]: "chain-1", [child.id]: "chain-1" },
        dispatchedBatches: { "chain-1:batch-1": true },
        threadDispatched: { [parent.id]: true, [child.id]: true },
        parentContinuations: [],
      },
    };
    expect(canStopGroupThread(parent, snapshot.threads, snapshot.room)).toBe(false);
  });
});

describe("移动端抽屉高度与滚动回归", () => {
  it.each([
    ["members", true], ["threads", true], ["library", true],
    ["members", false], ["threads", false], ["library", false],
  ] as const)("%s：compact=%s 时保留对应高度约束与可滚动正文", async (mode, compact) => {
    await act(async () => {
      tree = create(createElement(GroupRightDrawer, {
        colors, mode, compact, room: makeSnapshot().room,
        threads: [makeThread({ id: "thread-layout", targetBotId: "bot-fe", agentId: "agent-fe" })],
        library: [GroupLibraryItemSchema.parse({
          id: "item-layout", roomId: "room-v6", kind: "file", title: "布局回归产出物",
          createdAt: "2026-12-04T10:00:00.000Z",
        })],
        botsById, teamNameByBotId: new Map(), expandedThreadId: null,
        onClose: vi.fn(), onInviteMembers: vi.fn(), onSetPrimary: vi.fn(),
        onToggleMemberStatus: vi.fn(), onContinue1v1: vi.fn(), onRemoveMember: vi.fn(),
        onFocusThread: vi.fn(), onSteerThread: vi.fn(async () => {}), onStopThread: vi.fn(async () => {}),
      }));
    });
    const root = tree!.root.findAllByType("View" as never)[0]!;
    expect(root.props.style.width).toBe(compact ? "100%" : 320);
    expect(root.props.style.flex).toBe(compact ? 1 : undefined);
    expect(root.props.style.flexShrink).toBe(0);
    expect(root.props.style.borderLeftWidth).toBe(compact ? 0 : 1);
    const scroll = tree!.root.findByType("ScrollView" as never);
    expect(scroll.props.style).toMatchObject({ flex: 1, minHeight: 0 });
    expect(scroll.props.nestedScrollEnabled).toBe(true);
  });
});

describe("v6.0 GroupRightDrawer 成员抽屉协作模式切换", () => {
  it("成员抽屉顶部展示当前自治模式并支持一键切换，只读态仅展示不可点击", async () => {
    const onChangeAutonomyMode = vi.fn(async () => {});
    const room = makeSnapshot({ autonomyMode: "milestone_auto" }).room;

    await act(async () => {
      tree = create(
        createElement(GroupRightDrawer, {
          colors,
          mode: "members",
          room,
          threads: [],
          delegations: [],
          library: [],
          botsById,
          teamNameByBotId: new Map(),
          expandedThreadId: null,
          compact: false,
          onClose: vi.fn(),
          onInviteMembers: vi.fn(),
          onChangeAutonomyMode,
          onSetPrimary: vi.fn(),
          onToggleMemberStatus: vi.fn(),
          onContinue1v1: vi.fn(),
          onRemoveMember: vi.fn(),
          onFocusThread: vi.fn(),
          onSteerThread: vi.fn(async () => {}),
          onStopThread: vi.fn(async () => {}),
        }),
      );
    });

    const toggleBtn = tree!.root
      .findAllByType("Pressable" as never)
      .find((node) => /Collaboration mode|协作模式/.test(String(node.props.accessibilityLabel ?? "")));
    expect(toggleBtn).toBeTruthy();
    await act(async () => {
      toggleBtn!.props.onPress();
    });
    expect(onChangeAutonomyMode).toHaveBeenCalledWith("full_auto");

    // 归档只读态仅渲染静态展示，不渲染可点击切换按钮
    onChangeAutonomyMode.mockClear();
    await act(async () => {
      tree!.update(
        createElement(GroupRightDrawer, {
          colors,
          mode: "members",
          readOnly: true,
          room: makeSnapshot({ autonomyMode: "full_auto", archivedAt: "2026-12-04T11:00:00.000Z" }).room,
          threads: [],
          delegations: [],
          library: [],
          botsById,
          teamNameByBotId: new Map(),
          expandedThreadId: null,
          compact: false,
          onClose: vi.fn(),
          onInviteMembers: vi.fn(),
          onChangeAutonomyMode,
          onSetPrimary: vi.fn(),
          onToggleMemberStatus: vi.fn(),
          onContinue1v1: vi.fn(),
          onRemoveMember: vi.fn(),
          onFocusThread: vi.fn(),
          onSteerThread: vi.fn(async () => {}),
          onStopThread: vi.fn(async () => {}),
        }),
      );
    });

    const readOnlyToggleBtn = tree!.root
      .findAllByType("Pressable" as never)
      .find((node) => /Collaboration mode|协作模式/.test(String(node.props.accessibilityLabel ?? "")));
    expect(readOnlyToggleBtn).toBeUndefined();
    const readOnlyTexts = tree!.root.findAllByType("Text" as never).map((n) => String(n.props.children));
    expect(readOnlyTexts.some((text) => ["Full auto", "全自动"].includes(text))).toBe(true);
  });
});

describe("v6.5 AC-D5 已归档群中的已删除 Bot", () => {
  const DELETED = /^(Deleted bot|已删除的 Bot)$/;
  const texts = () => tree!.root.findAllByType("Text" as never).map((node) => [node.props.children].flat().join(""));

  function archivedSnapshot() {
    const thread = makeThread({ id: "t-deleted", targetBotId: "bot-lead", agentId: "ag-deleted", status: "finished", endedAt: "2026-12-04T10:06:00.000Z" });
    const snapshot = makeSnapshot({ archivedAt: "2026-12-04T11:00:00.000Z", threads: [thread] });
    snapshot.messages = [
      { id: "m-bot", roomId: "room-v6", seq: 1, kind: "bot", senderBotId: "bot-lead", text: "历史回复", mentions: [], attachments: [], createdAt: "2026-12-04T10:00:00.000Z" },
      { id: "m-card", roomId: "room-v6", seq: 2, kind: "thread_card", senderBotId: null, text: "", mentions: [], threadId: thread.id, attachments: [], createdAt: thread.createdAt },
    ] as typeof snapshot.messages;
    return snapshot;
  }

  it("消息发送人、委派卡片、顶栏主控显示「已删除的 Bot」，不露原始 ID", async () => {
    const snapshot = archivedSnapshot();
    await act(async () => {
      tree = create(createElement(GroupChatPane, { ...basePaneProps(snapshot), bots: [botFe] }));
    });
    const all = texts();
    expect(all.filter((text) => DELETED.test(text)).length).toBeGreaterThanOrEqual(2);
    expect(all.some((text) => /(Primary|主控).*(Deleted bot|已删除的 Bot)/.test(text))).toBe(true);
    expect(all.some((text) => text.includes("bot-lead"))).toBe(false);
    const pill = tree!.root.findAllByType("Pressable" as never).find((node) => String(node.props.accessibilityLabel ?? "").includes("t-deleted") || String(node.props.accessibilityLabel ?? "").includes("Thread t-deleted"));
    expect(pill?.props.accessibilityLabel).toMatch(/^(Deleted bot|已删除的 Bot) · /);
  });

  it("成员抽屉与线程抽屉显示「已删除的 Bot」", async () => {
    const snapshot = archivedSnapshot();
    const drawer = (mode: "members" | "threads") => createElement(GroupRightDrawer, {
      colors, mode, readOnly: true, compact: false, room: snapshot.room, threads: snapshot.threads, delegations: [], library: [],
      botsById: new Map([[botFe.id, botFe]]), teamNameByBotId: new Map(), expandedThreadId: null,
      onClose: vi.fn(), onInviteMembers: vi.fn(), onSetPrimary: vi.fn(), onToggleMemberStatus: vi.fn(), onContinue1v1: vi.fn(), onRemoveMember: vi.fn(),
      onFocusThread: vi.fn(), onSteerThread: vi.fn(async () => {}), onStopThread: vi.fn(async () => {}),
    });
    await act(async () => { tree = create(drawer("members")); });
    expect(texts().some((text) => DELETED.test(text))).toBe(true);
    expect(texts().some((text) => text.includes("bot-lead"))).toBe(false);
    await act(async () => { tree!.update(drawer("threads")); });
    expect(texts().some((text) => /(Deleted bot|已删除的 Bot)/.test(text))).toBe(true);
    expect(texts().some((text) => text.includes("bot-lead"))).toBe(false);
  });
});

describe("v6.5 P2-2 0 成员群的输入区", () => {
  const texts = () => tree!.root.findAllByType("Text" as never).map((node) => [node.props.children].flat().join(""));

  it("成员为 0 时不渲染输入框，显示「群里还没有成员，先邀请成员」与邀请入口；有成员时恢复输入框", async () => {
    const snapshot = makeSnapshot();
    snapshot.room.members = [];
    snapshot.room.primaryBotId = null;
    const props = basePaneProps(snapshot);
    await act(async () => { tree = create(createElement(GroupChatPane, props)); });
    expect(texts()).toContain(t("group.noMembersComposer"));
    expect(tree!.root.findAll((node) => node.props.dataSet?.pbComposerInput === "true")).toHaveLength(0);
    // 0 成员群不是已归档群，不能出现归档只读提示。
    expect(texts()).not.toContain(t("group.archivedReadOnly"));
    const invite = tree!.root.findAll((node) => node.props.accessibilityRole === "button" && node.props.accessibilityLabel === t("group.inviteTitle") && typeof node.props.onPress === "function")[0];
    expect(invite).toBeDefined();
    await act(async () => { invite!.props.onPress(); });
    expect(props.onSendMessage).not.toHaveBeenCalled();

    await act(async () => { tree!.update(createElement(GroupChatPane, basePaneProps(makeSnapshot()))); });
    expect(texts()).not.toContain(t("group.noMembersComposer"));
    expect(tree!.root.findAll((node) => node.props.dataSet?.pbComposerInput === "true").length).toBeGreaterThan(0);
  });
});
