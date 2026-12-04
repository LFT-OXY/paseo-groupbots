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

vi.mock("../client/useBotSettings", () => ({
  useBotSettings: () => ({ settings: { status: "loading" }, latest: { current: { status: "loading" } }, commit: vi.fn() }),
}));
vi.mock("../client/chat/stream/PlanCard", () => ({ PlanCard: "PlanCard" }));

import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { GroupProposalCard } from "../client/group/GroupProposalCard";
import { GroupChatPane } from "../client/group/GroupChatPane";
import { TransferProposalCard } from "../client/chat/stream/TransferProposalCard";
import { groupRoomQueryKey } from "../client/group/data";
import { TransferProposalCardSchema } from "../shared/handoff";
import { ProposalSchema, type Proposal } from "../shared/proposals";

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


const botLead = makeBot("bot-lead", "技术总管");
const botFe = makeBot("bot-fe", "前端研发");
const card = TransferProposalCardSchema.parse({
  proposalId: "transfer-1", sourceBotId: "bot-lead", sourceAgentId: "agent-lead",
  targetBotId: "external", targetName: "群外成员", title: "交接标题", summary: "交接摘要",
  includeContext: true, createdAt: "2026-12-04T00:00:00.000Z",
});
let cache: QueryClient;
let tree: ReactTestRenderer | undefined;
let invalidate: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  mocked.rpc.mockReset().mockResolvedValue({ proposal: null });
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  invalidate = vi.spyOn(cache, "invalidateQueries");
  cache.setQueryData(groupRoomQueryKey("room-v6"), makeSnapshot());
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  cache.clear();
  tree = undefined;
});
async function mount(element: ReturnType<typeof createElement>) {
  await act(async () => { tree = create(createElement(QueryClientProvider, { client: cache }, element)); });
}
function action(pattern: RegExp) {
  const button = tree!.root.findAllByType("Pressable" as never)
    .find(node => pattern.test(String(node.props.accessibilityLabel ?? "")));
  expect(button).toBeDefined();
  return button!;
}
const openAction = /Transfer & open|确认转交并打开/;
const bgAction = /Transfer in background|后台转交/;
const dismissAction = /^Cancel$|^取消$/;
function proposal(status: Proposal["status"], notification: NonNullable<Proposal["notification"]>["status"]) {
  return ProposalSchema.parse({ id: "p1", botId: "bot-lead", agentId: "agent-lead", kind: "skill", status,
    createdAt: "2026-12-04T00:00:00.000Z", resolvedAt: status === "pending" ? null : "2026-12-04T01:00:00.000Z",
    data: { name: "sample", description: "测试技能", text: "# 测试技能" },
    notification: { status: notification, text: "决议回执", error: null },
  });
}

describe("QA P2-4：真实提案缓存生命周期", () => {
  it.each(["sent", "unavailable"] as const)("通知 %s 后才使群快照失效", async terminal => {
    const key = ["paseo-bots", "proposal", "p1"];
    cache.setQueryData(key, { proposal: proposal("pending", "pending") });
    await mount(createElement(GroupProposalCard, { colors, compact: false, roomId: "room-v6", proposalId: "p1" }));
    expect(tree!.root.findAllByType("PlanCard" as never)).toHaveLength(1);
    expect(invalidate).not.toHaveBeenCalled();
    for (const [status, notification] of [["pending", "sent"], ["accepted", "pending"], ["accepted", "waiting"]] as const) {
      await act(async () => {
        cache.setQueryData(key, { proposal: proposal(status, notification) });
        await new Promise(resolve => setTimeout(resolve, 10));
      });
      expect(invalidate).not.toHaveBeenCalled();
      expect(cache.getQueryState(groupRoomQueryKey("room-v6"))?.isInvalidated).toBe(false);
    }
    await act(async () => {
      cache.setQueryData(key, { proposal: proposal("accepted", terminal) });
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(invalidate).toHaveBeenCalledExactlyOnceWith({ queryKey: groupRoomQueryKey("room-v6") });
    expect(cache.getQueryState(groupRoomQueryKey("room-v6"))?.isInvalidated).toBe(true);
  });
});

describe("QA P1-4：群转交卡入口", () => {
  it("传递原卡片和布局，按 proposalId 去重，优先使用原生会话回调，决议成功刷新快照", async () => {
    const snapshot = makeSnapshot();
    snapshot.pendingTransferProposals = [card, { ...card }, { ...card, proposalId: "transfer-2" }];
    const onOpenAgentSession = vi.fn(), onOpenNativeAgentSession = vi.fn();
    await mount(createElement(GroupChatPane, { ...basePaneProps(snapshot), onOpenAgentSession, onOpenNativeAgentSession }));
    const cards = tree!.root.findAllByType(TransferProposalCard);
    expect(cards.map(node => node.props.card.proposalId)).toEqual(["transfer-1", "transfer-2"]);
    expect(cards[0].props.card).toEqual(card);
    expect(cards[0].props.colors).toBe(colors);
    expect(cards[0].props.compact).toBe(false);
    mocked.rpc.mockResolvedValueOnce({ targetBotId: "external", agentId: "target-agent", title: "交接标题" });
    await act(async () => { action(openAction).props.onPress(); });
    expect(onOpenNativeAgentSession).toHaveBeenCalledExactlyOnceWith("external", "target-agent");
    expect(onOpenAgentSession).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: groupRoomQueryKey("room-v6") });
  });
  it("没有原生打开回调时回退现有会话入口", async () => {
    const snapshot = makeSnapshot(); snapshot.pendingTransferProposals = [card];
    const onOpenAgentSession = vi.fn();
    await mount(createElement(GroupChatPane, { ...basePaneProps(snapshot), onOpenAgentSession }));
    mocked.rpc.mockResolvedValueOnce({ targetBotId: "external", agentId: "target-agent", title: "交接标题" });
    await act(async () => { action(openAction).props.onPress(); });
    expect(onOpenAgentSession).toHaveBeenCalledExactlyOnceWith("external", "target-agent");
  });
  it("实际决议成功触发群快照重取，服务端移除后卡片自动消退", async () => {
    const snapshot = makeSnapshot(); snapshot.pendingTransferProposals = [card];
    cache.setQueryData(groupRoomQueryKey("room-v6"), snapshot);
    let settled = false;
    const getRoom = vi.fn(async () => ({ ...snapshot, pendingTransferProposals: settled ? [] : [card] }));
    function ConnectedPane() {
      const query = useQuery({ queryKey: groupRoomQueryKey("room-v6"), queryFn: getRoom });
      return createElement(GroupChatPane, basePaneProps(query.data!));
    }
    await mount(createElement(ConnectedPane));
    expect(tree!.root.findAllByType(TransferProposalCard)).toHaveLength(1);
    expect(getRoom).not.toHaveBeenCalled();
    mocked.rpc.mockImplementationOnce(async () => {
      settled = true;
      return { targetBotId: "external", agentId: "target-agent", title: "交接标题" };
    });
    await act(async () => {
      action(bgAction).props.onPress();
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(getRoom).toHaveBeenCalledTimes(1);
    expect(tree!.root.findAllByType(TransferProposalCard)).toHaveLength(0);
  });
  it("归档群隐藏转交卡", async () => {
    const snapshot = makeSnapshot({ archivedAt: "2026-12-05T00:00:00.000Z" });
    snapshot.pendingTransferProposals = [card];
    await mount(createElement(GroupChatPane, basePaneProps(snapshot)));
    expect(tree!.root.findAllByType(TransferProposalCard)).toHaveLength(0);
  });
  it("旧快照没有转交字段时正常渲染", async () => {
    const snapshot = makeSnapshot(); delete (snapshot as Partial<typeof snapshot>).pendingTransferProposals;
    await mount(createElement(GroupChatPane, basePaneProps(snapshot)));
    expect(tree!.root.findAllByType(TransferProposalCard)).toHaveLength(0);
  });
});

describe("QA P1-4：真实转交卡 RPC 决议", () => {
  it.each(["open", "background", "dismiss"])("%s 成功仅通知一次，且保留原交互", async mode => {
    const onSettled = vi.fn(), onOpenChat = vi.fn();
    await mount(createElement(TransferProposalCard, { colors, compact: true, card, onSettled, onOpenChat }));
    const inputs = tree!.root.findAllByType("TextInput" as never);
    await act(async () => { inputs[0].props.onChangeText(" 新标题 "); inputs[1].props.onChangeText(" 新摘要 "); });
    mocked.rpc.mockResolvedValueOnce({ targetBotId: "external", agentId: "target-agent", title: "新标题" });
    await act(async () => { action(mode === "dismiss" ? dismissAction : mode === "open" ? openAction : bgAction).props.onPress(); });
    expect(mocked.rpc).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(tree!.root.findAllByType("TextInput" as never)).toHaveLength(0);
    if (mode === "dismiss") {
      expect(mocked.rpc).toHaveBeenCalledWith({ sourceBotId: card.sourceBotId, sourceAgentId: card.sourceAgentId, proposalId: card.proposalId });
    } else {
      expect(mocked.rpc).toHaveBeenCalledWith(expect.objectContaining({ title: "新标题", message: "新摘要", includeContext: true, proposalId: card.proposalId }));
    }
    if (mode === "open") expect(onOpenChat).toHaveBeenCalledExactlyOnceWith("external", "target-agent");
    else expect(onOpenChat).not.toHaveBeenCalled();
  });
  it.each(["open", "background", "dismiss"])("%s RPC 失败不通知，保留可重试卡片", async mode => {
    const onSettled = vi.fn(), onOpenChat = vi.fn();
    await mount(createElement(TransferProposalCard, { colors, compact: false, card, onSettled, onOpenChat }));
    mocked.rpc.mockRejectedValueOnce(new Error("测试 RPC 失败"));
    await act(async () => { action(mode === "dismiss" ? dismissAction : mode === "open" ? openAction : bgAction).props.onPress(); });
    expect(onSettled).not.toHaveBeenCalled();
    expect(onOpenChat).not.toHaveBeenCalled();
    expect(mocked.toast.error).toHaveBeenCalledWith("测试 RPC 失败");
    expect(tree!.root.findAllByType("TextInput" as never)).toHaveLength(2);
    expect(action(openAction).props.disabled).toBeFalsy();
  });
  it.each(["open", "dismiss"])("1v1 不传 onSettled 仍可 %s", async mode => {
    const onOpenChat = vi.fn();
    await mount(createElement(TransferProposalCard, { colors, compact: false, card, onOpenChat }));
    mocked.rpc.mockResolvedValueOnce({ targetBotId: "external", agentId: "target-agent", title: "交接标题" });
    await act(async () => { action(mode === "open" ? openAction : dismissAction).props.onPress(); });
    expect(mocked.toast.error).not.toHaveBeenCalled();
    expect(tree!.root.findAllByType("TextInput" as never)).toHaveLength(0);
    if (mode === "open") expect(onOpenChat).toHaveBeenCalledExactlyOnceWith("external", "target-agent");
  });
});
