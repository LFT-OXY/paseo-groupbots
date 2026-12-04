import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTheme } from "@getpaseo/plugin";
import { createElement } from "react";
import type { Bot } from "../shared/bot";
import {
  DEFAULT_GROUP_LOOP_CAP,
  GroupRoomSnapshotSchema,
  type GroupAutonomyMode,
  type GroupThread,
} from "../shared/group-room";

const mocked = vi.hoisted(() => ({
  menuOpen: vi.fn(),
  measureAnchor: vi.fn().mockResolvedValue({ x: 100, y: 100, width: 24, height: 24 }),
  toast: { show: vi.fn(), error: vi.fn() },
  rpc: vi.fn(),
  invalidate: vi.fn(),
  proposalData: null as { proposal: { status: string; notification: { status: string } } } | null,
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
    useQuery: (options: { queryKey: string[] }) => ({ data: options.queryKey[1] === "proposal" ? mocked.proposalData : null }),
    useQueryClient: () => ({ invalidateQueries: mocked.invalidate, setQueryData: vi.fn() }),
  };
});

vi.mock("../client/chat/stream/ProposalCard", () => ({ ProposalCard: "ProposalCard" }));

import { EN_MESSAGES, ZH_CN_MESSAGES } from "../shared/i18n";
import { GroupProposalCard } from "../client/group/GroupProposalCard";
import { groupRoomQueryKey } from "../client/group/data";
import { CreateGroupDialog } from "../client/group/GroupDialogs";
import { GroupChatPane } from "../client/group/GroupChatPane";
import { GroupRightDrawer } from "../client/group/GroupRightDrawer";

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
  mocked.proposalData = null;
});

afterEach(async () => {
  if (tree) {
    await act(async () => {
      tree!.unmount();
    });
  }
  tree = undefined;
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

function drawerProps(instructions = "") {
  return {
    colors, mode: "members" as const, room: { ...makeSnapshot().room, instructions },
    threads: [], library: [], botsById, teamNameByBotId: new Map<string, string>(),
    expandedThreadId: null, compact: false,
    onClose: vi.fn(), onInviteMembers: vi.fn(), onSetPrimary: vi.fn(),
    onToggleMemberStatus: vi.fn(), onContinue1v1: vi.fn(), onRemoveMember: vi.fn(),
    onFocusThread: vi.fn(), onSteerThread: vi.fn(async () => {}), onStopThread: vi.fn(async () => {}),
  };
}
function button(pattern: RegExp) {
  const found = tree!.root.findAllByType("Pressable" as never).find(n => pattern.test(String(n.props.accessibilityLabel ?? "")));
  expect(found).toBeTruthy();
  return found!;
}
function instructionInput() {
  return tree!.root.findAllByType("TextInput" as never).find(n => n.props.maxLength === 12000)!;
}
function texts() { return tree!.root.findAllByType("Text" as never).map(n => String(n.props.children)); }

describe("v6.1 本群指令", () => {
  it("新建群提交指令并约束输入长度", async () => {
    const onSubmit = vi.fn(async () => {});
    await act(async () => { tree = create(createElement(CreateGroupDialog, { colors, bots: [botLead], groups: [], onClose: vi.fn(), onSubmit })); });
    await act(async () => {
      tree!.root.findAllByType("TextInput" as never).find(n => n.props.maxLength !== 12000)!.props.onChangeText("前端群");
      instructionInput().props.onChangeText("仅在 Dev 环境测试");
    });
    await act(async () => { button(/Create Group|创建协作群|创建群/).props.onPress(); });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ instructions: "仅在 Dev 环境测试" }));
  });
  it("有内容显示双行摘要，编辑保存后收起并提示成功", async () => {
    const value = "测试指令".repeat(50), onSaveInstructions = vi.fn(async () => {});
    await act(async () => { tree = create(createElement(GroupRightDrawer, { ...drawerProps(value), onSaveInstructions })); });
    const preview = tree!.root.findAllByType("Text" as never).find(n => n.props.children === value.slice(0, 120) + "…")!;
    expect(preview.props.numberOfLines).toBe(2);
    await act(async () => { button(/Edit instructions|编辑指令/).props.onPress(); });
    expect(instructionInput().props.value).toBe(value);
    await act(async () => { instructionInput().props.onChangeText("新指令"); });
    await act(async () => { button(/^Save$|^保存$/).props.onPress(); });
    expect(onSaveInstructions).toHaveBeenCalledWith("新指令");
    expect(instructionInput()).toBeUndefined();
    expect(mocked.toast.show).toHaveBeenCalledWith(expect.stringMatching(/instructions updated|专属指令已更新/));
  });
  it("取消不保存，重新编辑从当前值开始", async () => {
    const onSaveInstructions = vi.fn(async () => {});
    await act(async () => { tree = create(createElement(GroupRightDrawer, { ...drawerProps("原指令"), onSaveInstructions })); });
    await act(async () => { button(/Edit instructions|编辑指令/).props.onPress(); });
    await act(async () => { instructionInput().props.onChangeText("放弃的草稿"); });
    await act(async () => { button(/^Cancel$|^取消$/).props.onPress(); });
    expect(onSaveInstructions).not.toHaveBeenCalled();
    await act(async () => { button(/Edit instructions|编辑指令/).props.onPress(); });
    expect(instructionInput().props.value).toBe("原指令");
  });
  it("空值占位；保存中锁定，失败保留草稿并可重试清空", async () => {
    let rejectSave!: (error: Error) => void;
    const onSaveInstructions = vi.fn(() => new Promise<void>((_, reject) => { rejectSave = reject; }));
    await act(async () => { tree = create(createElement(GroupRightDrawer, { ...drawerProps(), onSaveInstructions })); });
    expect(texts()).toContainEqual(expect.stringMatching(/Not set|未设置/));
    await act(async () => { button(/Edit instructions|编辑指令/).props.onPress(); });
    await act(async () => { instructionInput().props.onChangeText("保留草稿"); });
    await act(async () => { button(/^Save$|^保存$/).props.onPress(); });
    expect(button(/^Save$|^保存$/).props.disabled).toBe(true);
    expect(instructionInput().props.editable).toBe(false);
    await act(async () => { rejectSave(new Error("保存失败")); });
    expect(instructionInput().props.value).toBe("保留草稿");
    expect(mocked.toast.error).toHaveBeenCalledWith("保存失败");
    onSaveInstructions.mockResolvedValueOnce();
    await act(async () => { instructionInput().props.onChangeText(""); });
    await act(async () => { button(/^Save$|^保存$/).props.onPress(); });
    expect(onSaveInstructions).toHaveBeenLastCalledWith("");
  });
  it("只读无编辑与保存，仍可展开全文", async () => {
    const value = "完整指令".repeat(50);
    await act(async () => { tree = create(createElement(GroupRightDrawer, { ...drawerProps(value), readOnly: true, onSaveInstructions: vi.fn() })); });
    expect(tree!.root.findAllByType("Pressable" as never).some(n => /Edit instructions|编辑指令|^Save$|^保存$/.test(n.props.accessibilityLabel ?? ""))).toBe(false);
    await act(async () => { button(/Show full instructions|查看完整指令/).props.onPress(); });
    expect(texts()).toContain(value);
  });
});

describe("v6.1 群提案", () => {
  it("按 ID 去重渲染，归档隐藏，兼容旧快照，服务端移除后消退", async () => {
    const snapshot = makeSnapshot(); snapshot.pendingProposalIds = ["p1", "p2", "p1"];
    await act(async () => { tree = create(createElement(GroupChatPane, basePaneProps(snapshot))); });
    expect(tree!.root.findAllByType("ProposalCard" as never).map(n => n.props.proposalId)).toEqual(["p1", "p2"]);
    await act(async () => { tree!.update(createElement(GroupChatPane, basePaneProps({ ...snapshot, pendingProposalIds: ["p2"] }))); });
    expect(tree!.root.findAllByType("ProposalCard" as never).map(n => n.props.proposalId)).toEqual(["p2"]);
    await act(async () => { tree!.update(createElement(GroupChatPane, basePaneProps({ ...snapshot, room: { ...snapshot.room, archivedAt: "2026-12-05T00:00:00.000Z" } }))); });
    expect(tree!.root.findAllByType("ProposalCard" as never)).toHaveLength(0);
    const legacy = { ...snapshot }; delete (legacy as Partial<typeof legacy>).pendingProposalIds;
    await act(async () => { tree!.update(createElement(GroupChatPane, basePaneProps(legacy))); });
    expect(tree!.root.findAllByType("ProposalCard" as never)).toHaveLength(0);
  });
  it.each(["sent", "unavailable"])("待决定及已决定待通知时保留，通知 %s 后刷新群快照", async notificationStatus => {
    const render = () => createElement(GroupProposalCard, { colors, compact: false, roomId: "room-v6", proposalId: "p1" });
    mocked.proposalData = { proposal: { status: "pending", notification: { status: "pending" } } };
    await act(async () => { tree = create(render()); });
    expect(mocked.invalidate).not.toHaveBeenCalled();
    mocked.proposalData = { proposal: { status: "accepted", notification: { status: "waiting" } } };
    await act(async () => { tree!.update(render()); });
    expect(mocked.invalidate).not.toHaveBeenCalled();
    expect(tree!.root.findAllByType("ProposalCard" as never)).toHaveLength(1);
    mocked.proposalData = { proposal: { status: "accepted", notification: { status: notificationStatus } } };
    await act(async () => { tree!.update(render()); });
    expect(mocked.invalidate).toHaveBeenCalledWith({ queryKey: groupRoomQueryKey("room-v6") });
  });
});

it("本群指令 i18n 中英 key 齐全", () => {
  const keys = Object.keys(EN_MESSAGES).filter(key => key.startsWith("group.instructions.")) as Array<keyof typeof EN_MESSAGES>;
  expect(keys).toHaveLength(8);
  for (const key of keys) { expect(EN_MESSAGES[key]).toBeTruthy(); expect(ZH_CN_MESSAGES[key]).toBeTruthy(); }
});
