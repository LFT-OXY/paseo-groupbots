import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginDataPath } from "../server/bot-home";
import * as files from "../server/files";
import { startChat } from "../server/chats";
import { transferChat, dismissTransferProposal } from "../server/transfer";
import { proposeTransfer } from "../server/tools/bots";
import { answerMcp, type ToolCaller } from "../server/tools/mcp";
import type { Relay } from "../server/relay";
import { BOT_LABEL } from "../shared/bot";
import { ASKED_BY_LABEL, ASKED_IN_LABEL, TRANSFER_CARD, TRANSFER_PROPOSAL_CARD, TRANSFERRED_FROM_BOT_LABEL, TRANSFERRED_FROM_CHAT_LABEL, TRANSFERRED_FROM_TITLE_LABEL, TransferProposalCardSchema } from "../shared/handoff";
import { fakeHost, makeBot } from "./helpers";

vi.mock("../server/chats", () => ({ startChat: vi.fn(async () => "new-chat") }));

function setup() {
  const source = makeBot({ id: "source", name: "产品总管" });
  const target = makeBot({ id: "target", name: "技术总管" });
  const host = fakeHost([source, target]);
  const sourceAgent = { labels: { [BOT_LABEL]: source.id } as Record<string, string>, title: "产品讨论", archivedAt: null as string | null };
  const targetAgent = { labels: { [BOT_LABEL]: target.id } as Record<string, string>, title: "已有开发会话", archivedAt: null as string | null };
  const entries: { item: Record<string, unknown> }[] = [];
  const append = vi.fn(async (item: Record<string, unknown>) => {
    const index = entries.findIndex((entry) => entry.item.id === item.id);
    if (index >= 0) entries[index] = { item };
    else entries.push({ item });
  });
  const refetch = vi.fn(async (): Promise<{ entries: { item: Record<string, unknown> }[]; hasOlder: boolean; error: string | null; startCursor?: string }> => ({ entries, hasOlder: false, error: null }));
  const send = vi.fn(async () => undefined);
  const sourceRef = { refresh: vi.fn(async () => ({ agent: sourceAgent })), timeline: { append, refetch } };
  const targetRef = { refresh: vi.fn(async () => ({ agent: targetAgent })), send };
  host.attach({ agents: { ref: (id: string) => id === "source-chat" ? sourceRef : id === "target-chat" ? targetRef : { refresh: async () => null } } } as never);
  const relay = {} as Relay;
  const input = { sourceBotId: source.id, sourceAgentId: "source-chat", targetBotId: target.id, message: "开发交接", includeContext: false };
  const caller: ToolCaller = { host, relay, bot: source, agentId: "source-chat" };
  return { host, target, sourceAgent, targetAgent, entries, append, refetch, send, input, relay, caller };
}

let temporaryHome: string | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PASEO_HOME", "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  if (temporaryHome) await rm(temporaryHome, { recursive: true, force: true });
  temporaryHome = undefined;
});

describe("跨团队转交", () => {
  it("创建正常一级会话并在源会话留痕", async () => {
    const s = setup();
    const result = await transferChat(s.host, s.relay, { ...s.input, title: "  实施方案  " });
    expect(result).toEqual({ targetBotId: "target", agentId: "new-chat", title: "实施方案" });
    const options = vi.mocked(startChat).mock.calls[0]![3];
    expect(options).toMatchObject({ prompt: "开发交接", title: "实施方案", labels: {
      [TRANSFERRED_FROM_BOT_LABEL]: "source", [TRANSFERRED_FROM_CHAT_LABEL]: "source-chat", [TRANSFERRED_FROM_TITLE_LABEL]: "产品讨论",
    } });
    expect(options.labels).not.toHaveProperty(ASKED_BY_LABEL);
    expect(options.labels).not.toHaveProperty(ASKED_IN_LABEL);
    expect(s.entries[0]!.item).toMatchObject({ ...TRANSFER_CARD, id: "transfer:new-chat", data: { targetAgentId: "new-chat", targetTitle: "实施方案", summary: "开发交接" } });
  });

  it("续发到合规一级会话并返回真实标题", async () => {
    const s = setup();
    expect(await transferChat(s.host, s.relay, { ...s.input, targetAgentId: "target-chat" })).toMatchObject({ agentId: "target-chat", title: "已有开发会话" });
    expect(startChat).not.toHaveBeenCalled();
    expect(s.send).toHaveBeenCalledWith("开发交接", { messageId: expect.stringMatching(/^bots-transfer-/), activeTurnBehavior: "steer" });
  });

  it.each(["delegated", "archived", "foreign", "missing"])("拒绝不合规目标会话：%s", async (kind) => {
    const s = setup();
    if (kind === "delegated") s.targetAgent.labels[ASKED_BY_LABEL] = "source";
    if (kind === "archived") s.targetAgent.archivedAt = "2026-01-01";
    if (kind === "foreign") s.targetAgent.labels[BOT_LABEL] = "another";
    await expect(transferChat(s.host, s.relay, { ...s.input, targetAgentId: kind === "missing" ? "absent" : "target-chat" })).rejects.toThrow(/目标会话|委派子会话/);
    expect(s.send).not.toHaveBeenCalled();
    expect(startChat).not.toHaveBeenCalled();
  });

  it.each(["archived", "remote", "missing"])("拒绝无效目标成员：%s", async (kind) => {
    const s = setup();
    if (kind === "archived") s.target.archived = true;
    if (kind === "remote") s.target.hostId = "other-host";
    await expect(transferChat(s.host, s.relay, { ...s.input, targetBotId: kind === "missing" ? "absent" : "target" })).rejects.toThrow(/目标成员/);
    expect(startChat).not.toHaveBeenCalled();
  });

  it("拒绝越权读取源会话，包括不附带上下文时", async () => {
    const s = setup();
    s.sourceAgent.labels[BOT_LABEL] = "another";
    await expect(transferChat(s.host, s.relay, { ...s.input, includeContext: true })).rejects.toThrow("不属于当前成员");
    await expect(transferChat(s.host, s.relay, s.input)).rejects.toThrow("不属于当前成员");
    expect(s.refetch).not.toHaveBeenCalled();
    expect(startChat).not.toHaveBeenCalled();
  });

  it("仅截取最近八轮用户和助手对话，不包含工具结果", async () => {
    const s = setup();
    for (let i = 0; i < 10; i++) s.entries.push(
      { item: { type: "user_message", text: `问题-${i}` } },
      { item: { type: "tool_call", text: "私有工具输出" } },
      { item: { type: "assistant_message", text: `回答-${i}` } },
    );
    await transferChat(s.host, s.relay, { ...s.input, includeContext: true });
    const prompt = vi.mocked(startChat).mock.calls[0]![3].prompt;
    expect(s.refetch).toHaveBeenCalledWith({ direction: "tail", projection: "projected", limit: 64 });
    expect(prompt).not.toContain("问题-1");
    expect(prompt).not.toContain("私有工具输出");
    for (let i = 2; i < 10; i++) { expect(prompt).toContain(`问题-${i}`); expect(prompt).toContain(`回答-${i}`); }
  });

  it("最新64条都是工具记录时仍向前读取对话上下文", async () => {
    const s = setup();
    s.refetch.mockResolvedValueOnce({ entries: Array.from({ length: 64 }, () => ({ item: { type: "tool_call", text: "工具输出" } })), hasOlder: true, error: null, startCursor: "older" });
    s.refetch.mockResolvedValueOnce({ entries: [{ item: { type: "user_message", text: "较早的问题" } }, { item: { type: "assistant_message", text: "较早的决策" } }], hasOlder: false, error: null });
    await transferChat(s.host, s.relay, { ...s.input, includeContext: true });
    expect(s.refetch).toHaveBeenNthCalledWith(2, { direction: "before", cursor: "older", projection: "projected", limit: 64 });
    const prompt = vi.mocked(startChat).mock.calls[0]![3].prompt;
    expect(prompt).toContain("用户：较早的问题");
    expect(prompt).toContain("助手：较早的决策");
    expect(prompt).not.toContain("工具输出");
  });

  it.each(["repeated", "endless"])("历史分页限制阻止游标循环：%s", async (kind) => {
    const s = setup();
    let count = 0;
    s.refetch.mockImplementation(async () => ({ entries: Array.from({ length: 64 }, () => ({ item: { type: "tool_call", text: "工具输出" } })), hasOlder: true, error: null, startCursor: kind === "repeated" ? "same" : `page-${count++}` }));
    await transferChat(s.host, s.relay, { ...s.input, includeContext: true });
    if (kind === "endless") {
      const prompt = vi.mocked(startChat).mock.calls[0]![3].prompt;
      expect(prompt).toContain("超出回溯扫描范围");
      expect(prompt).toContain("请直接打开源会话查看完整上下文");
      expect(prompt).not.toContain("工具输出");
    }
    expect(s.refetch).toHaveBeenCalledTimes(kind === "repeated" ? 2 : 20);
  });

  it("上下文至多12000字符且保留最新决策", async () => {
    const s = setup();
    s.entries.push({ item: { type: "user_message", text: "旧".repeat(15_000) } }, { item: { type: "assistant_message", text: "最新决策" } });
    await transferChat(s.host, s.relay, { ...s.input, includeContext: true });
    const prompt = vi.mocked(startChat).mock.calls[0]![3].prompt;
    const context = prompt.split("仅供参考）---\n")[1]!.split("\n--- 上下文结束 ---")[0]!;
    expect(context.length).toBe(12_000);
    expect(context).toContain("助手：最新决策");
  });

  it("源会话展示写入失败不否定已完成的转交", async () => {
    const s = setup();
    s.append.mockRejectedValue(new Error("写盘失败"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try { expect(await transferChat(s.host, s.relay, s.input)).toMatchObject({ agentId: "new-chat" }); }
    finally { warn.mockRestore(); }
  });
});

describe("转交提案", () => {
  async function propose(s: { caller: ToolCaller; entries: { item: Record<string, unknown> }[] }) {
    await proposeTransfer.run(proposeTransfer.input.parse({ target_bot: "技术总管", title: "实施方案", summary: "背景和约束" }), s.caller);
    return TransferProposalCardSchema.parse(s.entries[0]!.item.data);
  }

  it.each([false, true])("卡片更新失败重试不会重复转交，续发模式：%s", async (existing) => {
    const s = setup();
    const card = await propose(s);
    const input = { ...s.input, proposalId: card.proposalId, ...(existing ? { targetAgentId: "target-chat" } : {}) };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    s.append.mockRejectedValueOnce(new Error("卡片写入失败"));
    try {
      const first = await transferChat(s.host, s.relay, input);
      expect(s.entries[0]!.item.data).toMatchObject({ status: "pending" });
      expect(await transferChat(s.host, s.relay, input)).toEqual(first);
      expect(startChat).toHaveBeenCalledTimes(existing ? 0 : 1);
      expect(s.send).toHaveBeenCalledTimes(existing ? 1 : 0);
      expect(s.entries[0]!.item.data).toMatchObject({ status: "accepted" });
    } finally { warn.mockRestore(); }
  });

  it("未配置存储目录时，不同宿主的内存决议互不污染", async () => {
    const first = setup();
    const card = await propose(first);
    await transferChat(first.host, first.relay, { ...first.input, proposalId: card.proposalId });
    const second = setup();
    second.entries.push({ item: { type: "plugin", id: `transfer-proposal:${card.proposalId}`, ...TRANSFER_PROPOSAL_CARD, data: card } });
    await transferChat(second.host, second.relay, { ...second.input, proposalId: card.proposalId });
    expect(startChat).toHaveBeenCalledTimes(2);
  });

  it("磁盘记账失败后同进程重试先补账，不重复创建目标", async () => {
    temporaryHome = await mkdtemp(join(tmpdir(), "transfer-ledger-failure-"));
    vi.stubEnv("PASEO_HOME", temporaryHome);
    const s = setup();
    const card = await propose(s);
    const input = { ...s.input, proposalId: card.proposalId };
    const write = vi.spyOn(files, "atomicWrite").mockRejectedValueOnce(new Error("磁盘故障"));
    try {
      await expect(transferChat(s.host, s.relay, input)).rejects.toThrow("磁盘故障");
      await expect(transferChat(s.host, s.relay, input)).resolves.toMatchObject({ agentId: "new-chat" });
      expect(startChat).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledTimes(2);
      expect(s.entries[0]!.item.data).toMatchObject({ status: "accepted" });
    } finally { write.mockRestore(); }
  });

  it.each(["accepted", "dismissed"])("重载后从磁盘恢复%s决议，不依赖卡片写入", async (status) => {
    temporaryHome = await mkdtemp(join(tmpdir(), "transfer-decisions-"));
    vi.stubEnv("PASEO_HOME", temporaryHome);
    const s = setup();
    const card = await propose(s);
    const input = { ...s.input, proposalId: card.proposalId };
    s.append.mockRejectedValue(new Error("卡片写入失败"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      if (status === "accepted") await transferChat(s.host, s.relay, input);
      else await expect(dismissTransferProposal(s.host, input)).rejects.toThrow("卡片写入失败");
      const directory = join(pluginDataPath(), "transfer-proposals");
      const files = await readdir(directory);
      expect(files).toHaveLength(1);
      expect(JSON.parse(await readFile(join(directory, files[0]!), "utf8"))).toMatchObject({ status, proposalId: card.proposalId });
      // 此测试专门验证模块重载边界；静态导入会复用旧账本缓存，不能模拟重启。
      vi.resetModules();
      const restored = await import("../server/transfer");
      const fresh = setup();
      fresh.entries.push({ item: { type: "plugin", id: `transfer-proposal:${card.proposalId}`, ...TRANSFER_PROPOSAL_CARD, data: card } });
      if (status === "accepted") {
        await expect(restored.transferChat(fresh.host, fresh.relay, input)).resolves.toMatchObject({ agentId: "new-chat" });
        expect(startChat).toHaveBeenCalledTimes(1);
        expect(fresh.entries[0]!.item.data).toMatchObject({ status: "accepted" });
      } else {
        await expect(restored.transferChat(fresh.host, fresh.relay, input)).rejects.toThrow("已取消");
        expect(startChat).not.toHaveBeenCalled();
      }
      // 文件名不能替代账本内的归属校验。
      await writeFile(join(directory, files[0]!), JSON.stringify({ ...card, status: "dismissed", sourceBotId: "other" }));
      const foreign = setup();
      await expect(restored.transferChat(foreign.host, foreign.relay, input)).rejects.toThrow("不属于");
    } finally { warn.mockRestore(); }
  });

  it("合法控制字符摘要转义超过64KiB后仍能从账本恢复", async () => {
    temporaryHome = await mkdtemp(join(tmpdir(), "transfer-large-decision-"));
    vi.stubEnv("PASEO_HOME", temporaryHome);
    const s = setup();
    const card = await propose(s);
    const input = { ...s.input, proposalId: card.proposalId, message: "\u0001".repeat(20_000), title: "大摘要" };
    const first = await transferChat(s.host, s.relay, input);
    vi.resetModules();
    // 静态导入会复用内存决议，重新加载模块才能验证磁盘恢复。
    const restored = await import("../server/transfer");
    const fresh = setup();
    fresh.entries.push({ item: { type: "plugin", id: `transfer-proposal:${card.proposalId}`, ...TRANSFER_PROPOSAL_CARD, data: card } });
    expect(await restored.transferChat(fresh.host, fresh.relay, input)).toEqual(first);
    expect(startChat).toHaveBeenCalledOnce();
  });
  it("一级会话展示待确认卡，不自动创建会话；委派会话不可调用", async () => {
    const s = setup();
    expect(await proposeTransfer.available!(s.caller)).toBe(true);
    const card = await propose(s);
    expect(card).toMatchObject({ status: "pending", includeContext: false, sourceAgentId: "source-chat", targetBotId: "target" });
    expect(startChat).not.toHaveBeenCalled();
    s.sourceAgent.labels[ASKED_BY_LABEL] = "parent";
    expect(await proposeTransfer.available!(s.caller)).toBe(false);
    const reply = await answerMcp({ id: 1, method: "tools/call", params: { name: "propose_transfer", arguments: {} } }, [proposeTransfer], s.caller);
    expect(reply?.error?.code).toBe(-32602);
  });

  it("取消后拒绝确认且不创建目标", async () => {
    const s = setup();
    const card = await propose(s);
    const input = { sourceBotId: "source", sourceAgentId: "source-chat", proposalId: card.proposalId };
    expect(await dismissTransferProposal(s.host, input)).toEqual({ ok: true });
    expect(s.entries[0]!.item).toMatchObject({ id: `transfer-proposal:${card.proposalId}`, data: { status: "dismissed", summary: "背景和约束" } });
    await expect(transferChat(s.host, s.relay, { ...s.input, proposalId: card.proposalId })).rejects.toThrow("已取消");
    expect(startChat).not.toHaveBeenCalled();
  });

  it("并发确认仅创建一次并幂等返回原目标及标题，取消不能覆盖确认", async () => {
    const s = setup();
    const card = await propose(s);
    const input = { ...s.input, proposalId: card.proposalId, title: "原始标题" };
    const [first, second] = await Promise.all([
      transferChat(s.host, s.relay, input),
      transferChat(s.host, s.relay, { ...input, title: "修改标题" }),
    ]);
    expect(startChat).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ targetBotId: "target", agentId: "new-chat", title: "原始标题" });
    expect(second).toEqual(first);
    await dismissTransferProposal(s.host, { sourceBotId: "source", sourceAgentId: "source-chat", proposalId: card.proposalId });
    expect(s.entries[0]!.item).toMatchObject({ ...TRANSFER_PROPOSAL_CARD, data: { status: "accepted", targetAgentId: "new-chat" } });
  });

  it("并发取消先取得锁时拒绝后续确认", async () => {
    const s = setup();
    const card = await propose(s);
    const cancel = dismissTransferProposal(s.host, { sourceBotId: "source", sourceAgentId: "source-chat", proposalId: card.proposalId });
    const confirm = transferChat(s.host, s.relay, { ...s.input, proposalId: card.proposalId });
    await expect(cancel).resolves.toEqual({ ok: true });
    await expect(confirm).rejects.toThrow("已取消");
    expect(startChat).not.toHaveBeenCalled();
  });

  it("失败的确认释放锁，后续合法确认仍可完成", async () => {
    const s = setup();
    const card = await propose(s);
    await expect(transferChat(s.host, s.relay, { ...s.input, targetBotId: "other", proposalId: card.proposalId })).rejects.toThrow("转交提案不存在或不属于");
    await expect(transferChat(s.host, s.relay, { ...s.input, proposalId: card.proposalId })).resolves.toMatchObject({ agentId: "new-chat" });
    expect(startChat).toHaveBeenCalledTimes(1);
  });

  it.each(["missing", "source", "target"])("创建前验证提案存在及归属：%s", async (kind) => {
    const s = setup();
    const card = await propose(s);
    if (kind !== "missing") s.entries[0]!.item.data = { ...card, ...(kind === "source" ? { sourceBotId: "other" } : { targetBotId: "other" }) };
    await expect(transferChat(s.host, s.relay, { ...s.input, proposalId: kind === "missing" ? "absent" : card.proposalId })).rejects.toThrow("转交提案不存在或不属于");
    expect(startChat).not.toHaveBeenCalled();
  });

  it("取消时校验源会话归属", async () => {
    const s = setup();
    await expect(dismissTransferProposal(s.host, { sourceBotId: "other", sourceAgentId: "source-chat", proposalId: "p" })).rejects.toThrow("不属于当前成员");
    expect(s.append).not.toHaveBeenCalled();
  });

  it.each(["remote", "archived", "self", "ambiguous"])("拒绝不合规工具目标：%s", async (kind) => {
    const s = setup();
    if (kind === "remote") s.target.hostId = "elsewhere";
    if (kind === "archived") s.target.archived = true;
    if (kind === "ambiguous") {
      const values = await s.host.values();
      if (!values) throw new Error("测试设置未就绪");
      values.bots.push(makeBot({ id: "duplicate", name: s.target.name }));
    }
    await expect(proposeTransfer.run(proposeTransfer.input.parse({ target_bot: kind === "self" ? "source" : "技术总管", title: "方案", summary: "摘要" }), s.caller)).rejects.toThrow();
    expect(s.append).not.toHaveBeenCalled();
  });
});
