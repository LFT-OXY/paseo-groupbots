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
  store: null as ComposerDraftStore | null,
  menuOpen: vi.fn(),
  measureAnchor: vi.fn().mockResolvedValue({ x: 100, y: 100, width: 24, height: 24 }),
  toast: { show: vi.fn(), error: vi.fn() },
  rpc: vi.fn(),
  invalidate: vi.fn(),
  setQueryData: vi.fn(),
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
    useQueryClient: () => ({ invalidateQueries: mocked.invalidate, setQueryData: mocked.setQueryData }),
  };
});

vi.mock("../client/chat/stream/ProposalCard", () => ({ ProposalCard: "ProposalCard" }));

import { EN_MESSAGES, ZH_CN_MESSAGES } from "../shared/i18n";
import { groupRoomQueryKey, useGroupActions } from "../client/group/data";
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
  setLanguagePreference("zh-CN");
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
function texts() { return tree!.root.findAllByType("Text" as never).map(n => String(n.props.children)); }


vi.mock("../client/chat/composer/drafts", async (original) => ({ ...await original<typeof import("../client/chat/composer/drafts")>(), useDraftStore: () => mocked.store }));
vi.mock("../client/chat/composer/height", () => ({ useInputHeight: () => ({}) }));
vi.mock("../client/chat/composer/ModelPicker", () => ({ ModelPicker: "ModelPicker" }));
vi.mock("../client/keyboard", () => ({ homeIndicatorInset: () => 0 }));
vi.mock("../client/web", async (original) => ({ ...await original<typeof import("../client/web")>(), focusWithRetries: () => () => {} }));
import { setLanguagePreference } from "../client/i18n";
import { GroupThreadSchema, GroupMessageSchema, GroupRoomSummarySchema, GroupDelegationSchema } from "../shared/group-room";
import { DelegationPill } from "../client/group/MessageExtras";
import { groupThreadsAndDelegations, ThreadTreeBranch, threadSubtaskCount } from "../client/group/GroupRightDrawer";
import { advanceGroupRead, groupUnreadCount, parseReadWatermarks, useGroupUnread, GROUP_READ_KEY } from "../client/group/unread";
import { DeviceStore } from "../client/device-store";
import { ComposerDraftStore } from "../client/chat/composer/draft-store";
import { Composer } from "../client/chat/Composer";
import { composerDraftKey } from "../client/chat/composer/logic";
import { ConversationContextBar } from "../client/chat/composer/ConversationContextBar";
import { loadConversationContext, getConversationContext, updateConversationContext, consumeConversationContext, attachConversationContext, stripConversationContext } from "../client/chat/composer/conversation-context";
import { buildRows } from "../client/chat/stream/model";
import { RowContent } from "../client/chat/stream/rows";

function thread(id: string, status: GroupThread["status"] = "finished", parentThreadId: string | null = null) {
  return GroupThreadSchema.parse({ id, roomId: "room-v6", targetBotId: botFe.id, agentId: "agent-" + id, title: "任务 " + id, brief: "任务说明", status, parentThreadId, createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z" });
}
function message(id: string, kind: "user" | "bot" | "thread_card", extra = {}) {
  return GroupMessageSchema.parse({ id, roomId: "room-v6", kind, text: kind === "user" ? "用户原话" : "回答", seq: 1, createdAt: "2026-12-04T00:00:00.000Z", ...extra });
}
function room(seq: number, candidates: number[] = [], archivedAt: string | null = null) {
  return GroupRoomSummarySchema.parse({ id: "room-v6", name: "群", memberBotIds: [], latestSeq: seq, unreadCandidateSeqs: candidates, archivedAt, createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z" });
}
function memoryStore() {
  const values = new Map<string, string>();
  const storage = { readItemSync: (key: string) => values.get(key) ?? null, readItem: async (key: string) => values.get(key) ?? null, writeItem: vi.fn(async (key: string, value: string) => { values.set(key, value); }), subscribe: () => () => {} };
  return { values, storage, store: new ComposerDraftStore(storage) };
}
function deferred<T>() { let resolve!: (v: T) => void; let reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

 describe("v6.2 主线终止、微胶囊、引用", () => {
  it("终止 action 调 RPC 后同步快照并刷新群列表", async () => {
    const snapshot = makeSnapshot(); mocked.rpc.mockResolvedValueOnce({ ok: true, snapshot, stoppedBotIds: [], stoppedMessageIds: [] });
    let actions!: ReturnType<typeof useGroupActions>;
    function Harness() { actions = useGroupActions(); return null; }
    await act(async () => { tree = create(createElement(Harness)); });
    await act(async () => { await actions.stopMainTurn({ roomId: snapshot.room.id, messageId: "m", botId: botFe.id }); });
    expect(mocked.rpc).toHaveBeenCalledWith({ roomId: snapshot.room.id, messageId: "m", botId: botFe.id });
    expect(mocked.setQueryData).toHaveBeenCalledWith(groupRoomQueryKey(snapshot.room.id), snapshot);
    expect(mocked.invalidate).toHaveBeenCalled();
  });
  it("pending 气泡与输入区分别终止指定响应/全部响应，归档不展示", async () => {
    const snap = makeSnapshot(); snap.messages = [message("b", "bot", { pending: true, senderBotId: botFe.id })];
    const onStopMainTurn = vi.fn(async () => {});
    await act(async () => { tree = create(createElement(GroupChatPane, { ...basePaneProps(snap), onStopMainTurn })); });
    await act(async () => { button(/^终止$/).props.onPress(); });
    expect(onStopMainTurn).toHaveBeenLastCalledWith({ messageId: "b", botId: botFe.id });
    await act(async () => { button(/^终止响应$/).props.onPress(); });
    expect(onStopMainTurn).toHaveBeenLastCalledWith({});
    await act(async () => { tree!.update(createElement(GroupChatPane, { ...basePaneProps({ ...snap, room: { ...snap.room, archivedAt: "2026-12-04" } }), onStopMainTurn })); });
    expect(texts().join(" ")).not.toMatch(/终止响应/);
    expect(texts().join(" ")).not.toMatch(/Library/);
  });
  it.each(["running", "finished", "permission", "error", "canceled"] as const)("%s 单行胶囊 32px，点击直达独立会话", async status => {
    const onOpenAgentSession = vi.fn(), task = thread("one", status);
    await act(async () => { tree = create(createElement(DelegationPill, { colors, thread: task, bot: botFe, onOpenAgentSession })); });
    const pill = tree!.root.findByType("Pressable" as never);
    expect(pill.props.style({ pressed: false }).height).toBe(32);
    expect(tree!.root.findAllByType("Text" as never).find(n => n.props.children === task.title)?.props.numberOfLines).toBe(1);
    expect(tree!.root.findAllByType("ActivityIndicator" as never)).toHaveLength(status === "running" ? 1 : 0);
    await act(async () => pill.props.onPress()); expect(onOpenAgentSession).toHaveBeenCalledWith(botFe.id, task.agentId);
  });
  it("浅深双主题五种状态的实渲染文字在默认及按下背景均满足 WCAG AA", async () => {
    const luminance = (rgb: number[]) => rgb.map(value => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
    const rgb = (color: string): number[] => color.startsWith("#")
      ? [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16))
      : color.match(/[\d.]+/g)!.map(Number);
    const light = { ...colors, surface0: "#ffffff", surface1: "#f7f8fa", surface2: "#eef0f3", foreground: "#171a21", foregroundMuted: "#5e6673", statusDanger: "#dc2626" };
    for (const palette of [light, colors]) {
      for (const status of ["running", "finished", "permission", "error", "canceled"] as const) {
        await act(async () => { tree = create(createElement(DelegationPill, { colors: palette, thread: thread("contrast", status), bot: botFe, onOpenAgentSession: vi.fn() })); });
        const pill = tree!.root.findByType("Pressable" as never);
        const label = tree!.root.findAllByType("Text" as never).find(node => node.props.style.fontSize === 11)!;
        expect(label).toBeDefined();
        for (const pressed of [false, true]) {
          const background = rgb(pill.props.style({ pressed }).backgroundColor);
          const base = rgb(palette.surface0);
          const alpha = background[3] ?? 1;
          const composite = background.slice(0, 3).map((value, index) => value * alpha + base[index]! * (1 - alpha));
          const a = luminance(rgb(label.props.style.color)), b = luminance(composite);
          expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), `${palette.surface0}/${status}/${pressed}`).toBeGreaterThanOrEqual(4.5);
        }
        await act(async () => tree!.unmount());
      }
    }
  });
  it("连续三项委派使用等宽行，无展开过程按钮", async () => {
    const tasks = [thread("a"), thread("b", "running"), thread("c", "permission")];
    const snap = makeSnapshot({ threads: tasks }); snap.messages = tasks.map(task => message(task.id, "thread_card", { threadId: task.id }));
    await act(async () => { tree = create(createElement(GroupChatPane, basePaneProps(snap))); });
    expect(tree!.root.findAllByType(DelegationPill)).toHaveLength(0);
    expect(texts().join(" ")).toContain("委派 3 项");
    for (const task of tasks) expect(button(new RegExp(task.title)).props.style({ pressed: false }).height).toBe(36);
    expect(texts().join(" ")).not.toContain("展开过程");
    expect(tree!.root.findAllByType("View" as never).some(n => n.props.style?.maxWidth === 640 && n.props.style?.width === "100%")).toBe(true);
  });
  it("引用用户原话；点击定位并高亮约 1.2 秒；不存在的引用不渲染", async () => {
    vi.useFakeTimers();
    try {
      const snap = makeSnapshot(); snap.messages = [message("u", "user"), message("b", "bot", { replyToMessageId: "u" }), message("old", "bot", { replyToMessageId: "missing" })];
      await act(async () => { tree = create(createElement(GroupChatPane, basePaneProps(snap))); });
      const original = () => tree!.root.findAllByType("View" as never).find(n => n.props.dataSet?.rowKey === "u")!;
      await act(async () => original().props.onLayout({ nativeEvent: { layout: { y: 40 } } }));
      await act(async () => button(/^回复 你/).props.onPress());
      expect(original().props.style.borderColor).toBe(colors.accent);
      await act(async () => { vi.advanceTimersByTime(1201); });
      expect(original().props.style.borderColor).toBe("transparent");
      expect(tree!.root.findAllByType("Pressable" as never).filter(n => String(n.props.accessibilityLabel).startsWith("回复 你"))).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
});

describe("v6.2 群未读持久化", () => {
  it("首次基线、不计本人/已读、当前群清零、归档不计、去重计数", () => {
    const r = room(10, [8, 10]); const base = advanceGroupRead([r], null, {});
    expect(groupUnreadCount(r, null, base)).toBe(0);
    const next = room(15, [10, 11, 12, 12, 14]); expect(groupUnreadCount(next, null, base)).toBe(3);
    expect(groupUnreadCount(next, next.id, base)).toBe(0);
    expect(groupUnreadCount({ ...next, archivedAt: "2026-12-04" }, null, base)).toBe(0);
    const cleared = advanceGroupRead([next], next.id, base); expect(cleared[next.id]).toBe(15);
    expect(groupUnreadCount(next, null, parseReadWatermarks(JSON.stringify(cleared)))).toBe(0);
    expect(parseReadWatermarks('{"bad":-1,"ok":3,"str":"9"}')).toEqual({ ok: 3 });
  });
  it.each([false, true])("已见占位后完成：停留=%s，切回和刷新均不回弹", async stay => {
    const device = new DeviceStore();
    device.update({ status: "ready", revision: "1", values: { items: {} }, save: async () => true, reload: async () => {} });
    let counts: Record<string, number> = {};
    const frames: number[] = [];
    function Harness({ r, active }: { r: ReturnType<typeof room>; active: string | null }) {
      counts = useGroupUnread(device, "pending", [r], active);
      frames.push(counts[r.id]!);
      return null;
    }
    const render = (seq: number, candidates: number[], active: string | null) => createElement(Harness, { r: room(seq, candidates), active });
    await act(async () => { tree = create(render(2, [], "room-v6")); });
    await device.flush();
    expect(parseReadWatermarks(device.readItemSync(GROUP_READ_KEY + ":pending"))["room-v6"]).toBe(2);
    if (!stay) await act(async () => tree!.update(render(2, [], null)));
    frames.length = 0;
    await act(async () => tree!.update(render(3, [3], stay ? "room-v6" : null)));
    expect(counts["room-v6"]).toBe(stay ? 0 : 1);
    if (stay) expect(frames.every(count => count === 0)).toBe(true);
    await act(async () => tree!.update(render(3, [3], "room-v6")));
    expect(counts["room-v6"]).toBe(0);
    await device.flush();
    const persisted = device.readItemSync(GROUP_READ_KEY + ":pending");
    expect(parseReadWatermarks(persisted)["room-v6"]).toBe(3);
    await act(async () => tree!.unmount());
    const refreshed = new DeviceStore();
    refreshed.update({ status: "ready", revision: "2", values: { items: { [GROUP_READ_KEY + ":pending"]: { value: persisted!, updatedAt: Date.now() } } }, save: async () => true, reload: async () => {} });
    function Refreshed() { counts = useGroupUnread(refreshed, "pending", [room(3, [3])], null); return null; }
    await act(async () => { tree = create(createElement(Refreshed)); });
    expect(counts["room-v6"]).toBe(0);
  });
  it("多挂载页面共享已读水位，旧页面不得回写倒退", async () => {
    const values = new Map<string, string>(); const listeners = new Set<() => void>();
    const storage = { readItemSync: (key: string) => values.get(key) ?? null, readItem: async (key: string) => values.get(key) ?? null,
      writeItem: async (key: string, value: string) => { values.set(key, value); for (const notify of listeners) notify(); },
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
    const counts: Record<string, number> = {};
    function Pane({ id, seq, active }: { id: string; seq: number; active: string | null }) { counts[id] = useGroupUnread(storage, "multi", [room(seq, [11, 12])], active)["room-v6"]!; return null; }
    const render = (seq: number, active: string | null) => createElement("View", {}, createElement(Pane, { id: "background", seq, active: null }), createElement(Pane, { id: "foreground", seq, active }));
    await act(async () => { tree = create(render(10, null)); });
    await act(async () => { tree!.update(render(12, "room-v6")); });
    expect(counts.background).toBe(0); expect(counts.foreground).toBe(0);
    await act(async () => { tree!.update(render(9, null)); });
    expect(parseReadWatermarks(values.get(GROUP_READ_KEY + ":multi") ?? null)["room-v6"]).toBe(12);
  });
  it("DeviceStore 实际保存水位，切群刷新后不回弹", async () => {
    let persisted = { items: {} };
    const save = vi.fn(async (values) => { persisted = values; return true; });
    const device = new DeviceStore(); device.update({ status: "ready", revision: "1", values: persisted, save, reload: async () => {} });
    let counts: Record<string, number> = {};
    function Harness({ r, active }: { r: ReturnType<typeof room>; active: string | null }) { counts = useGroupUnread(device, "dev", [r], active); return null; }
    await act(async () => { tree = create(createElement(Harness, { r: room(10), active: null })); });
    await act(async () => { tree!.update(createElement(Harness, { r: room(12, [11, 12]), active: null })); }); expect(counts["room-v6"]).toBe(2);
    await act(async () => { tree!.update(createElement(Harness, { r: room(12, [11, 12]), active: "room-v6" })); }); expect(counts["room-v6"]).toBe(0);
    await device.flush(); expect(save).toHaveBeenCalled(); expect(device.readItemSync(GROUP_READ_KEY + ":dev")).toContain('12');
    await act(async () => tree!.unmount());
    await act(async () => { tree = create(createElement(Harness, { r: room(12, [11, 12]), active: null })); }); expect(counts["room-v6"]).toBe(0);
  });
});

describe("v6.2 协作线程目录", () => {
  it("agentId 严格去重优先 thread，按父级归树并防环", () => {
    const root = thread("root"), child = thread("child", "running", root.id), dup = { ...root, id: "dup" };
    const delegation = GroupDelegationSchema.parse({ ...root, title: "重复", requesterBotId: botLead.id });
    const grouped = groupThreadsAndDelegations([root, child, dup], [delegation]);
    expect(grouped.running).toHaveLength(1); expect(grouped.running[0]!.kind).toBe("thread");
    expect(threadSubtaskCount(grouped.running[0]!)).toBe(1);
    expect(grouped.running[0]!.children![0]!.id).toBe("thread:child");
    const cycle = groupThreadsAndDelegations([thread("a", "finished", "b"), thread("b", "finished", "a")], []);
    expect(cycle.done).toHaveLength(1); expect(threadSubtaskCount(cycle.done[0]!)).toBe(1);
  });
  it("运行子树默认展开，全部完成自动折叠，点击可展开", async () => {
    const get = (status: GroupThread["status"]) => groupThreadsAndDelegations([thread("root"), thread("child", status, "root")], []);
    const renderCard = (item: { id: string }) => createElement("Text", {}, item.id);
    await act(async () => { tree = create(createElement(ThreadTreeBranch, { colors, item: get("running").running[0]!, renderCard })); });
    expect(texts()).toContain("thread:child");
    await act(async () => { tree!.update(createElement(ThreadTreeBranch, { colors, item: get("finished").done[0]!, renderCard })); });
    expect(texts()).not.toContain("thread:child"); expect(texts()).toContain("含 1 个子任务");
    await act(async () => tree!.root.findByType("Pressable" as never).props.onPress()); expect(texts()).toContain("thread:child");
  });
  it("中英抽屉标题正确，查看会话保持 agentId 独立", async () => {
    expect(ZH_CN_MESSAGES["group.drawer.threads"]).toBe("协作线程"); expect(ZH_CN_MESSAGES["group.drawer.library"]).toBe("产出库");
    expect(EN_MESSAGES["group.drawer.threads"]).toBe("Threads"); expect(EN_MESSAGES["group.drawer.library"]).toBe("Library");
    const root = thread("root"), child = thread("child", "running", "root"), open = vi.fn();
    await act(async () => { tree = create(createElement(GroupRightDrawer, { ...drawerProps(), mode: "threads", threads: [root, child], onOpenAgentSession: open })); });
    const links = tree!.root.findAllByType("Pressable" as never).filter(n => n.props.accessibilityLabel === "查看会话");
    expect(links).toHaveLength(2); await act(async () => links[1]!.props.onPress()); expect(open).toHaveBeenCalledWith(botFe.id, child.agentId);
  });
});

describe("v6.2 隐藏上下文", () => {
  it("四态、取消晚到、预览、移除撤销、失败重试与关闭", async () => {
    const { store } = memoryStore(); const key = "ctx"; const request = deferred<{ source: string; summary: string }>();
    let loading!: Promise<void>;
    await act(async () => { loading = loadConversationContext(store, key, "来源群", () => request.promise); tree = create(createElement(ConversationContextBar, { colors, store, draftKey: key })); });
    expect(texts()).toContain("正在整理主会话上下文…");
    await act(async () => button(/^取消$/).props.onPress());
    await act(async () => { request.resolve({ source: "来源群", summary: "上下文原文" }); await loading; }); expect(getConversationContext(store, key)?.status).toBe("removed");
    await act(async () => button(/^撤销$/).props.onPress());
    expect(getConversationContext(store, key)?.status).toBe("ready");
    await act(async () => button(/^预览$/).props.onPress()); expect(texts()).toContain("上下文原文");
    await act(async () => button(/^移除$/).props.onPress()); expect(texts()).toContain("已移除主会话上下文");
    await act(async () => button(/^撤销$/).props.onPress()); expect(getConversationContext(store, key)?.status).toBe("ready");
    let fail = true;
    await act(async () => { await loadConversationContext(store, key, "群", async () => { if (fail) throw new Error("bad"); return { source: "群", summary: "重试成功" }; }); });
    expect(texts()).toContain("上下文加载失败，不影响直接发消息"); fail = false;
    await act(async () => button(/^重试$/).props.onPress()); expect(getConversationContext(store, key)?.status).toBe("ready");
    await act(async () => { await loadConversationContext(store, key, "群", async () => { throw new Error("bad"); }); });
    await act(async () => button(/^关闭$/).props.onPress()); expect(getConversationContext(store, key)).toBeNull();
  });
  it("加载中自由输入并回车，等摘要完成后只发送一次并消费", async () => {
    const { store } = memoryStore(); mocked.store = store;
    const key = composerDraftKey("loading", botFe.id, null);
    const request = deferred<{ source: string; summary: string }>();
    const loading = loadConversationContext(store, key, "群", () => request.promise);
    const onStart = vi.fn(async (_message: { text: string }) => {});
    await act(async () => { tree = create(createElement(Composer, { colors, bot: botFe, host: { key: "loading", isLocal: true, api: {} as never, label: "local", online: true }, agentId: null, running: false, layout: { compact: false, platform: "web" }, keyboardOpen: false, onStart })); });
    const input = () => tree!.root.findAllByType("TextInput" as never).find(n => n.props.multiline)!;
    await act(async () => input().props.onChangeText("加载时输入的原话"));
    expect(input().props.value).toBe("加载时输入的原话");
    await act(async () => input().props.onKeyPress({ nativeEvent: { key: "Enter" }, preventDefault: vi.fn() }));
    expect(onStart).not.toHaveBeenCalled();
    await act(async () => { request.resolve({ source: "群", summary: "等待得到的摘要" }); await loading; });
    expect(onStart).toHaveBeenCalledOnce();
    expect(onStart.mock.calls[0]![0].text).toContain("等待得到的摘要");
    expect(stripConversationContext(onStart.mock.calls[0]![0].text)).toEqual({ text: "加载时输入的原话", attached: true });
    expect(getConversationContext(store, key)).toBeNull();
  });
  it.each([false, true])("加载中取消后直接发原话且旧结果不污染新草稿，发送前取消=%s", async cancelBeforeSend => {
    const { store } = memoryStore(); mocked.store = store;
    const key = composerDraftKey("cancel", botFe.id, null);
    const request = deferred<{ source: string; summary: string }>();
    const loading = loadConversationContext(store, key, "旧群", () => request.promise);
    const onStart = vi.fn(async (_message: { text: string }) => {});
    await act(async () => { tree = create(createElement(Composer, { colors, bot: botFe, host: { key: "cancel", isLocal: true, api: {} as never, label: "local", online: true }, agentId: null, running: false, layout: { compact: false, platform: "web" }, keyboardOpen: false, onStart })); });
    const input = () => tree!.root.findAllByType("TextInput" as never).find(n => n.props.multiline)!;
    await act(async () => input().props.onChangeText("不带摘要的原话"));
    if (cancelBeforeSend) await act(async () => button(/^取消$/).props.onPress());
    await act(async () => input().props.onKeyPress({ nativeEvent: { key: "Enter" }, preventDefault: vi.fn() }));
    if (!cancelBeforeSend) {
      expect(onStart).not.toHaveBeenCalled();
      await act(async () => button(/^取消$/).props.onPress());
    }
    expect(onStart).toHaveBeenCalledOnce();
    expect(onStart.mock.calls[0]![0].text).toBe("不带摘要的原话");
    expect(getConversationContext(store, key)).toBeNull();
    await act(async () => { request.resolve({ source: "旧群", summary: "迟到的旧摘要" }); await loading; });
    expect(getConversationContext(store, key)).toBeNull();
    await act(async () => input().props.onChangeText("新草稿"));
    await act(async () => input().props.onKeyPress({ nativeEvent: { key: "Enter" }, preventDefault: vi.fn() }));
    expect(onStart.mock.calls[1]![0].text).toBe("新草稿");
  });
  it.each(["timeout", "failure"] as const)("等待摘要%s后降级发原话，迟到结果不回写", async outcome => {
    vi.useFakeTimers();
    try {
      const { store } = memoryStore(); mocked.store = store;
      const key = composerDraftKey("fallback", botFe.id, null);
      const request = deferred<{ source: string; summary: string }>();
      const loading = loadConversationContext(store, key, "群", () => request.promise);
      const onStart = vi.fn(async (_message: { text: string }) => {});
      await act(async () => { tree = create(createElement(Composer, { colors, bot: botFe, host: { key: "fallback", isLocal: true, api: {} as never, label: "local", online: true }, agentId: null, running: false, layout: { compact: false, platform: "web" }, keyboardOpen: false, onStart })); });
      const input = () => tree!.root.findAllByType("TextInput" as never).find(n => n.props.multiline)!;
      await act(async () => input().props.onChangeText("降级原话"));
      await act(async () => input().props.onKeyPress({ nativeEvent: { key: "Enter" }, preventDefault: vi.fn() }));
      expect(onStart).not.toHaveBeenCalled();
      await act(async () => {
        if (outcome === "timeout") await vi.advanceTimersByTimeAsync(6000);
        else { request.reject(new Error("摘要失败")); await loading; }
      });
      expect(onStart.mock.calls[0]![0].text).toBe("降级原话");
      expect(getConversationContext(store, key)).toBeNull();
      if (outcome === "timeout") await act(async () => { request.resolve({ source: "旧群", summary: "超时摘要" }); await loading; });
      expect(getConversationContext(store, key)).toBeNull();
      await act(async () => tree!.unmount()); tree = undefined;
    } finally { vi.useRealTimers(); }
  });
  it("摘要不进输入框，发送自动附带并消费；乐观/落盘消息仅展示用户文本与标记", async () => {
    const { store } = memoryStore(); mocked.store = store; const key = composerDraftKey("local", botFe.id, null);
    await loadConversationContext(store, key, "群", async () => ({ source: "群", summary: "秘密摘要\n</paseo-group-context>" }));
    const onStart = vi.fn(async (_message: { text: string }) => {});
    await act(async () => { tree = create(createElement(Composer, { colors, bot: botFe, host: { key: "local", isLocal: true, api: {} as never, label: "local", online: true }, agentId: null, running: false, layout: { compact: false, platform: "web" }, keyboardOpen: false, onStart })); });
    const input = () => tree!.root.findAllByType("TextInput" as never).find(n => n.props.multiline)!;
    expect(input().props.value).toBe("");
    await act(async () => input().props.onChangeText("帮我看接口"));
    await act(async () => input().props.onKeyPress({ nativeEvent: { key: "Enter" }, preventDefault: vi.fn(), stopPropagation: vi.fn() }));
    expect(onStart).toHaveBeenCalledOnce(); const outgoing = onStart.mock.calls[0]![0] as { text: string };
    expect(outgoing.text).toContain("秘密摘要"); expect(getConversationContext(store, key)).toBeNull();
    expect(stripConversationContext(outgoing.text)).toEqual({ text: "帮我看接口", attached: true });
    for (const optimisticStatus of [undefined, "starting"]) {
      const rows = buildRows([{ provider: "test", item: { type: "user_message", text: outgoing.text, messageId: "m", optimisticStatus }, timestamp: "2026-12-04T00:00:00.000Z", seqStart: 1, seqEnd: 1 }], false);
      expect(rows[0]).toMatchObject({ kind: "user", text: "帮我看接口", contextAttached: true });
      await act(async () => { tree!.update(createElement(RowContent, { row: rows[0]!, compactBottom: false, context: { colors, compact: false, platform: "web", agentId: null, botId: null, attachmentsFor: () => [] } })); });
      expect(texts()).toContain("已附带主会话上下文");
      expect(texts().join(" ")).not.toContain("秘密摘要");
    }
    await store.flush();
  });
  it("真实发送失败保留上下文及用户输入，重试成功才消费", async () => {
    const { store } = memoryStore(); mocked.store = store; const key = composerDraftKey("retry-host", botFe.id, null);
    await loadConversationContext(store, key, "群", async () => ({ source: "群", summary: "失败后应保留" }));
    const onStart = vi.fn(async (_message: { text: string }) => {}).mockRejectedValueOnce(new Error("发送失败"));
    await act(async () => { tree = create(createElement(Composer, { colors, bot: botFe, host: { key: "retry-host", isLocal: true, api: {} as never, label: "local", online: true }, agentId: null, running: false, layout: { compact: false, platform: "web" }, keyboardOpen: false, onStart })); });
    const input = () => tree!.root.findAllByType("TextInput" as never).find(n => n.props.multiline)!;
    await act(async () => input().props.onChangeText("保留此消息"));
    await act(async () => input().props.onKeyPress({ nativeEvent: { key: "Enter" }, preventDefault: vi.fn() }));
    expect(getConversationContext(store, key)?.status).toBe("ready"); expect(input().props.value).toBe("保留此消息");
    await act(async () => input().props.onKeyPress({ nativeEvent: { key: "Enter" }, preventDefault: vi.fn() }));
    expect(onStart).toHaveBeenCalledTimes(2); expect(getConversationContext(store, key)).toBeNull();
    await store.flush();
  });
  it("失败不消费、移除不附带、会话隔离且旧发送不能消费新上下文", async () => {
    const { store } = memoryStore(); await loadConversationContext(store, "a", "群", async () => ({ source: "群", summary: "旧" }));
    const old = getConversationContext(store, "a")!; expect(getConversationContext(store, "b")).toBeNull();
    expect(attachConversationContext("消息", old)).toContain("旧");
    updateConversationContext(store, "a", "remove"); expect(attachConversationContext("消息", getConversationContext(store, "a"))).toBe("消息");
    await loadConversationContext(store, "a", "群", async () => ({ source: "群", summary: "新" })); consumeConversationContext(store, "a", old);
    expect(getConversationContext(store, "a")?.summary).toBe("新");
    expect(stripConversationContext("<paseo-group-context>\n非法内容")).toEqual({ text: "<paseo-group-context>\n非法内容", attached: false });
  });
});
