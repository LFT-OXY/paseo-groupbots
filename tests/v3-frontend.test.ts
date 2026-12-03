import { describe, expect, it, vi } from "vitest";
import type { Bot, BotGroup } from "../shared/bot";
import {
  ASKED_BY_LABEL,
  ASKED_IN_LABEL,
  TRANSFER_CARD,
  TRANSFER_PROPOSAL_CARD,
  TRANSFERRED_FROM_BOT_LABEL,
  TRANSFERRED_FROM_CHAT_LABEL,
  TRANSFERRED_FROM_TITLE_LABEL,
} from "../shared/handoff";
import { PLUGIN_ID } from "../shared/version";
import {
  filterTransferTargetChats,
  groupMentionCandidates,
  parseMentionQuery,
  stripMentionToken,
} from "../client/chat/composer/mention";
import { buildRows, findRows, layoutStream } from "../client/chat/stream/model";
import { delegationState, listArchivedBotChats, listChatDelegations, sortDelegations } from "../client/chat-directory";
import * as chatActivity from "../client/chat-activity";
import { restoreArchivedAgent } from "../client/data";
import { chatMenuEntries } from "../client/BotDialogs";

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: <T,>(spec: { web?: T; default?: T }) => spec.web ?? spec.default },
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  Image: "Image",
  ScrollView: "ScrollView",
  FlatList: "FlatList",
  Modal: "Modal",
  ActivityIndicator: "ActivityIndicator",
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Animated: { View: "AnimatedView", Value: class {}, timing: () => ({ start: () => {}, stop: () => {} }) },
  Easing: { linear: () => 0 },
  Alert: { alert: vi.fn() },
  useWindowDimensions: () => ({ width: 1280, height: 800 }),
  AppState: { addEventListener: () => ({ remove: () => {} }) },
}));

function makeBot(overrides: Partial<Bot> & { id: string; name: string }): Bot {
  return {
    id: overrides.id,
    name: overrides.name,
    title: overrides.title ?? "",
    description: overrides.description ?? "",
    soul: "",
    provider: "claude",
    model: null,
    modeId: null,
    thinkingOptionId: null,
    cwd: null,
    hostId: overrides.hostId ?? null,
    pinned: false,
    archived: overrides.archived ?? false,
    avatar: { seed: overrides.id, palette: null, shape: "circle", imageUrl: null },
    skills: [],
    mcpServers: [],
    tools: [],
    connectedApps: [],
    routines: [],
    playbooks: [],
    voice: { enabled: false, voice: null, speed: 1 },
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  } as unknown as Bot;
}

function makeGroup(overrides: Partial<BotGroup> & { id: string; name: string; memberIds: string[] }): BotGroup {
  return {
    id: overrides.id,
    name: overrides.name,
    logo: null,
    leadId: overrides.leadId ?? null,
    memberIds: overrides.memberIds,
    instructions: "",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  };
}

describe("v3 frontend: @mention transfer logic", () => {
  it("parses @mention only at line start or after whitespace and ignores emails", () => {
    expect(parseMentionQuery("@技术")).toEqual({ query: "技术", start: 0, end: 3 });
    expect(parseMentionQuery("请转发给 @tech")).toEqual({ query: "tech", start: 5, end: 10 });
    expect(parseMentionQuery("第一行\n@")).toEqual({ query: "", start: 4, end: 5 });
    expect(parseMentionQuery("test@example.com")).toBeNull();
    expect(parseMentionQuery("@tech 后面有空格")).toBeNull();
  });

  it("strips mention token cleanly without leaving stray spaces", () => {
    const match = parseMentionQuery("帮我看下 @技术总管")!;
    expect(stripMentionToken("帮我看下 @技术总管", match)).toBe("帮我看下");
    const head = parseMentionQuery("@技术")!;
    expect(stripMentionToken("@技术", head)).toBe("");
  });

  it("groups candidates with current team first, excludes self/archived, marks lead and remote host", () => {
    const bots = [
      makeBot({ id: "pm-lead", name: "产品总管", title: "Product Lead" }),
      makeBot({ id: "ui-dev", name: "设计师", title: "UI Designer" }),
      makeBot({ id: "tech-lead", name: "技术总管", title: "Tech Lead" }),
      makeBot({ id: "fe-dev", name: "前端工程师", title: "Frontend Dev" }),
      makeBot({ id: "remote-bot", name: "远端助手", hostId: "remote-host-2" }),
      makeBot({ id: "archived-bot", name: "旧成员", archived: true }),
      makeBot({ id: "solo-bot", name: "独立助手", title: "Helper" }),
    ];
    const groups = [
      makeGroup({ id: "g-dev", name: "全栈研发组", leadId: "tech-lead", memberIds: ["tech-lead", "fe-dev"] }),
      makeGroup({ id: "g-pm", name: "产品与设计组", leadId: "pm-lead", memberIds: ["pm-lead", "ui-dev"] }),
    ];

    const sections = groupMentionCandidates({
      bots,
      groups,
      currentBotId: "pm-lead",
      localHostId: "local-host-1",
      query: "",
    });

    // 本团队（产品与设计组）排第一，其他团队按序，无团队放最后
    expect(sections.map((s) => s.id)).toEqual(["g-pm", "g-dev", "__other__"]);
    expect(sections[0]!.items.map((i) => i.bot.id)).toEqual(["ui-dev"]);
    expect(sections[1]!.items.map((i) => ({ id: i.bot.id, lead: i.isLead }))).toEqual([
      { id: "tech-lead", lead: true },
      { id: "fe-dev", lead: false },
    ]);
    expect(sections[2]!.isOther).toBe(true);
    expect(sections[2]!.items.map((i) => ({ id: i.bot.id, remote: i.isRemote }))).toEqual([
      { id: "remote-bot", remote: true },
      { id: "solo-bot", remote: false },
    ]);

    // 关键字同时匹配中英文名称和头衔
    const filtered = groupMentionCandidates({
      bots,
      groups,
      currentBotId: "pm-lead",
      localHostId: "local-host-1",
      query: "frontend",
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.items.map((i) => i.bot.id)).toEqual(["fe-dev"]);
  });

  it("filters out archived chats and delegated sub-chats from transfer target list", () => {
    const chats: Array<{ id: string; archivedAt: string | null; labels: Record<string, string> }> = [
      { id: "top-1", archivedAt: null, labels: { "paseo-bots.bot": "tech-lead" } },
      { id: "sub-1", archivedAt: null, labels: { "paseo-bots.bot": "tech-lead", [ASKED_BY_LABEL]: "pm-lead" } },
      { id: "arch-1", archivedAt: "2026-11-20T00:00:00.000Z", labels: { "paseo-bots.bot": "tech-lead" } },
    ];
    expect(filterTransferTargetChats(chats).map((c) => c.id)).toEqual(["top-1"]);
  });
});

describe("v3 frontend: TransferCard and TransferProposalCard stream parsing", () => {
  it("parses transfer and transfer-proposal plugin items and makes them searchable", () => {
    const entries = [
      {
        seqStart: 1,
        seqEnd: 1,
        timestamp: "2026-12-01T10:00:00.000Z",
        item: {
          type: "plugin",
          pluginId: PLUGIN_ID,
          kind: TRANSFER_CARD.kind,
          version: TRANSFER_CARD.version,
          data: {
            sourceBotId: "pm-lead",
            sourceAgentId: "chat-src",
            targetBotId: "tech-lead",
            targetAgentId: "chat-dst",
            targetName: "技术总管",
            targetTitle: "v3 架构评审",
            summary: "请推进 PRD v3 落地",
            createdAt: "2026-12-01T10:00:00.000Z",
          },
        },
      },
      {
        seqStart: 2,
        seqEnd: 2,
        timestamp: "2026-12-01T10:01:00.000Z",
        item: {
          type: "plugin",
          pluginId: PLUGIN_ID,
          kind: TRANSFER_PROPOSAL_CARD.kind,
          version: TRANSFER_PROPOSAL_CARD.version,
          data: {
            proposalId: "tp-001",
            sourceBotId: "pm-lead",
            sourceAgentId: "chat-src",
            targetBotId: "tech-lead",
            targetName: "技术总管",
            targetTeamName: "全栈研发组",
            title: "实施跨组转交",
            summary: "包含前后端联调与测试清单",
            includeContext: true,
            createdAt: "2026-12-01T10:01:00.000Z",
            status: "pending",
          },
        },
      },
    ];

    const rows = buildRows(entries as never, false);
    expect(rows.map((r) => r.kind)).toEqual(["transfer", "transfer-proposal"]);

    const layout = layoutStream(rows, false);
    expect(findRows(layout.items, "架构评审")).toEqual([0]);
    expect(findRows(layout.items, "全栈研发组")).toEqual([1]);
    expect(findRows(layout.items, "联调与测试")).toEqual([1]);
  });
});

describe("v3 frontend: archived chat listing, delegations, and reload restore", () => {
  it("lists only archived chats sorted by archivedAt desc without calling observeChatActivity", async () => {
    const spy = vi.spyOn(chatActivity, "observeChatActivity");
    const list = vi.fn().mockResolvedValueOnce({
      entries: [
        { agent: { id: "active-1", updatedAt: "2026-12-02T10:00:00.000Z", archivedAt: null } },
        { agent: { id: "arch-old", updatedAt: "2026-12-01T10:00:00.000Z", archivedAt: "2026-12-01T12:00:00.000Z" } },
        { agent: { id: "arch-new", updatedAt: "2026-12-01T09:00:00.000Z", archivedAt: "2026-12-02T15:00:00.000Z" } },
      ],
      pageInfo: { hasMore: false, nextCursor: null },
    });

    const result = await listArchivedBotChats({ agents: { list } } as never, "tech-lead");
    expect(result.map((c) => c.id)).toEqual(["arch-new", "arch-old"]);
    expect(list.mock.calls[0]?.[0]).toMatchObject({
      filter: { labels: { "paseo-bots.bot": "tech-lead" }, includeBackground: true, includeArchived: true },
    });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("sorts delegations with permission and error before running and idle, excluding archived", async () => {
    const list = vi.fn().mockResolvedValueOnce({
      entries: [
        { agent: { id: "idle-1", status: "idle", pendingPermissions: [], updatedAt: "2026-12-02T12:00:00.000Z", archivedAt: null } },
        { agent: { id: "run-1", status: "running", pendingPermissions: [], updatedAt: "2026-12-02T11:00:00.000Z", archivedAt: null } },
        { agent: { id: "err-1", status: "error", pendingPermissions: [], updatedAt: "2026-12-02T10:00:00.000Z", archivedAt: null } },
        { agent: { id: "perm-1", status: "idle", pendingPermissions: [{ id: "p1" }], updatedAt: "2026-12-02T09:00:00.000Z", archivedAt: null } },
        { agent: { id: "arch-1", status: "idle", pendingPermissions: [], updatedAt: "2026-12-02T13:00:00.000Z", archivedAt: "2026-12-02T13:01:00.000Z" } },
      ],
      pageInfo: { hasMore: false, nextCursor: null },
    });

    const result = await listChatDelegations({ agents: { list } } as never, "tech-lead", "parent-1");
    expect(result.map((a) => a.id)).toEqual(["perm-1", "err-1", "run-1", "idle-1"]);
    expect(result.map((a) => delegationState(a))).toEqual(["permission", "error", "running", "idle"]);
    expect(list.mock.calls[0]?.[0]).toMatchObject({
      filter: { labels: { [ASKED_BY_LABEL]: "tech-lead", [ASKED_IN_LABEL]: "parent-1" }, includeBackground: true },
    });
    expect(sortDelegations(result).map((a) => a.id)).toEqual(["perm-1", "err-1", "run-1", "idle-1"]);
  });

  it("calls reload() and invalidates active/archived/delegation queries on restore", async () => {
    const order: string[] = [];
    const reload = vi.fn().mockImplementation(async () => {
      order.push("reload");
      return { agent: { id: "chat-1", archivedAt: null } };
    });
    const invalidateQueries = vi.fn().mockImplementation(async (args: { queryKey: unknown[] }) => {
      order.push(`invalidate:${args.queryKey.join("/")}`);
    });
    const refreshChat = vi.fn().mockImplementation(async () => {
      order.push("refreshChat");
    });

    await restoreArchivedAgent({
      api: { agents: { ref: () => ({ reload }) } } as never,
      queryClient: { invalidateQueries },
      hostKey: "local",
      botId: "tech-lead",
      chatId: "chat-1",
      refreshChat,
    });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(order[0]).toBe("reload");
    expect(order).toContain("invalidate:paseo-bots/chats/local/tech-lead");
    expect(order).toContain("invalidate:paseo-bots/archived-chats/local/tech-lead");
    expect(order[order.length - 1]).toBe("refreshChat");
  });

  it("propagates reload() failure without invalidating caches so UI can offer fork fallback", async () => {
    const reload = vi.fn().mockRejectedValue(new Error("session corrupted"));
    const invalidateQueries = vi.fn();

    await expect(
      restoreArchivedAgent({
        api: { agents: { ref: () => ({ reload }) } } as never,
        queryClient: { invalidateQueries },
        hostKey: "local",
        botId: "tech-lead",
        chatId: "chat-broken",
      }),
    ).rejects.toThrow("session corrupted");
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  it("throws when reload() and refresh() both return null instead of reporting false success", async () => {
    const reload = vi.fn().mockResolvedValue(null);
    const refresh = vi.fn().mockResolvedValue(null);
    const invalidateQueries = vi.fn();
    const refreshChat = vi.fn();

    await expect(
      restoreArchivedAgent({
        api: { agents: { ref: () => ({ reload, refresh }) } } as never,
        queryClient: { invalidateQueries },
        hostKey: "local",
        botId: "tech-lead",
        chatId: "chat-null",
        refreshChat,
      }),
    ).rejects.toThrow("会话未能成功恢复");

    expect(reload).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(refreshChat).not.toHaveBeenCalled();
  });

  it("throws when reload() returns an agent that is still archived", async () => {
    const reload = vi.fn().mockResolvedValue({
      agent: { id: "chat-still-archived", archivedAt: "2026-12-03T00:00:00.000Z" },
    });
    const refresh = vi.fn();
    const invalidateQueries = vi.fn();
    const refreshChat = vi.fn();

    await expect(
      restoreArchivedAgent({
        api: { agents: { ref: () => ({ reload, refresh }) } } as never,
        queryClient: { invalidateQueries },
        hostKey: "local",
        botId: "tech-lead",
        chatId: "chat-still-archived",
        refreshChat,
      }),
    ).rejects.toThrow("会话未能成功恢复");

    expect(reload).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(refreshChat).not.toHaveBeenCalled();
  });

  it("falls back to refresh() when reload() returns null and succeeds if agent is unarchived", async () => {
    const reload = vi.fn().mockResolvedValue(null);
    const refresh = vi.fn().mockResolvedValue({
      agent: { id: "chat-refreshed", archivedAt: null },
    });
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    const refreshChat = vi.fn().mockResolvedValue(undefined);

    await restoreArchivedAgent({
      api: { agents: { ref: () => ({ reload, refresh }) } } as never,
      queryClient: { invalidateQueries },
      hostKey: "remote-1",
      botId: "tech-lead",
      chatId: "chat-refreshed",
      refreshChat,
    });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(invalidateQueries).toHaveBeenCalledTimes(3);
    expect(refreshChat).toHaveBeenCalledTimes(1);
  });

  it("renders restore and continue-new-chat entries instead of archive for archived chats", () => {
    const noop = () => {};
    const noopAsync = async () => {};
    const archivedEntries = chatMenuEntries({
      pinned: false,
      archived: true,
      onCopyPath: noop,
      onCopyId: noop,
      onCopyTranscript: noopAsync,
      onTogglePin: noop,
      move: null,
      onArchive: noopAsync,
      onRestore: noopAsync,
      onContinueNewChat: noopAsync,
    });
    const icons = archivedEntries.map((e) => ("icon" in e ? e.icon : e.kind));
    expect(icons).toContain("ArchiveRestore");
    expect(icons).toContain("MessageSquarePlus");
    expect(icons).not.toContain("Archive");
    expect(icons).not.toContain("Pin");
  });

  it("hides continue-new-chat for remote archived chats when onContinueNewChat is omitted", () => {
    const noop = () => {};
    const noopAsync = async () => {};
    const remoteArchivedEntries = chatMenuEntries({
      pinned: false,
      archived: true,
      onCopyPath: noop,
      onCopyId: noop,
      onCopyTranscript: noopAsync,
      onTogglePin: noop,
      move: null,
      onArchive: noopAsync,
      onRestore: noopAsync,
    });
    const icons = remoteArchivedEntries.map((e) => ("icon" in e ? e.icon : e.kind));
    expect(icons).toContain("ArchiveRestore");
    expect(icons).not.toContain("MessageSquarePlus");
    expect(icons).not.toContain("Archive");
    expect(icons).not.toContain("Pin");
  });
});

describe("v3 frontend: source breadcrumb resolution", () => {
  it("resolves delegated and transferred breadcrumbs from agent labels", async () => {
    // 延迟导入确保 react-native mock 已生效
    const { resolveSourceBreadcrumb } = await import("../client/ChatPane");
    const bots = [
      { id: "pm-lead", name: "产品总管" },
      { id: "tech-lead", name: "技术总管" },
    ];

    expect(
      resolveSourceBreadcrumb(
        { [ASKED_BY_LABEL]: "tech-lead", [ASKED_IN_LABEL]: "parent-chat-1" },
        bots,
      ),
    ).toEqual({
      kind: "delegated",
      botId: "tech-lead",
      botName: "技术总管",
      chatId: "parent-chat-1",
      title: null,
    });

    expect(
      resolveSourceBreadcrumb(
        {
          [TRANSFERRED_FROM_BOT_LABEL]: "pm-lead",
          [TRANSFERRED_FROM_CHAT_LABEL]: "src-chat-9",
          [TRANSFERRED_FROM_TITLE_LABEL]: "PRD v3 讨论",
        },
        bots,
      ),
    ).toEqual({
      kind: "transferred",
      botId: "pm-lead",
      botName: "产品总管",
      chatId: "src-chat-9",
      title: "PRD v3 讨论",
    });

    expect(resolveSourceBreadcrumb({}, bots)).toBeNull();
  });
});
