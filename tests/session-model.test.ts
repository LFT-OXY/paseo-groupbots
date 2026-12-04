import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionState } from "@getpaseo/client";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyModelOverride, BOT_LABEL, EMPTY_LIBRARY } from "../shared/bot";
import { FORKED_FROM_LABEL, startBotChat } from "../shared/chat";
import { createLocalDaemonBridge, type LocalDaemonClient, type SessionDaemon } from "../server/connection";
import { deleteChatHistory, forkChatWithModel, recordChatHistory, setChatModel, setChatThinking } from "../server/session-model";
import { turnEnded } from "../server/activity";
import type { BotsHost } from "../server/host";
import type { Relay } from "../server/relay";
import { makeBot } from "./helpers";

vi.mock("../server/bot-home", () => ({ ensureBotHome: vi.fn(async () => ({ path: "/test/bots/inbox", root: "/test/bots" })), pluginDataPath: () => historyRoot }));
vi.mock("../server/memory", () => ({ appendDailyLog: vi.fn(async () => {}) }));
vi.mock("../server/prompt", () => ({ systemPrompt: vi.fn(async () => ({ systemPrompt: "测试提示词" })) }));

let historyRoot = "";
beforeEach(async () => {
  historyRoot = await mkdtemp(join(tmpdir(), "session-model-history-"));
  vi.stubEnv("PASEO_HOME", "/isolated/dev");
  vi.stubEnv("PASEO_PASSWORD", "");
});
const noFiles = async () => null;
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(historyRoot, { recursive: true, force: true });
});

function fixture() {
  const bot = makeBot({ provider: "claude", model: "old", thinkingOptionId: "medium", modeId: "old-mode" });
  const create = vi.fn(async (input: { agentId?: string }) => ({ id: input.agentId ?? "new-chat" }));
  const handle = { agents: { create } };
  const source = {
    address: { serverId: "local-daemon" },
    refresh: vi.fn(async () => ({ agent: { labels: { [BOT_LABEL]: bot.id } as Record<string, string>, title: "[Inbox] 之前的会话" as string | null } })),
    timeline: { refetch: vi.fn(async () => ({ entries: [] as { seqStart: number; timestamp: string; item: { type: string; text?: string } }[], error: null as string | null, hasOlder: false, startCursor: null as { epoch: string; seq: number } | null })) },
  };
  const paseo = {
    agents: { ref: () => source },
    workspaces: { list: vi.fn(async () => ({ entries: [] })), create: vi.fn(async () => handle) },
    projects: { list: vi.fn(async () => ({ projects: [{ projectId: "p", projectRootPath: "/test/bots" }] })) },
    providers: { snapshot: vi.fn(async () => ({ entries: [{ provider: "codex", defaultModeId: "safe", models: [{ id: "new", isDefault: true }] }] })) },
  };
  const host = {
    bot: vi.fn(async () => bot),
    requirePaseo: () => paseo,
    library: async () => EMPTY_LIBRARY,
    values: async () => null,
  };
  const daemon = {
    setAgentModel: vi.fn(async () => {}),
    setAgentThinkingOption: vi.fn<SessionDaemon["setAgentThinkingOption"]>(async () => null),
    buildAgentForkContext: vi.fn<SessionDaemon["buildAgentForkContext"]>(async () => ({
      itemCount: 2, error: null,
      attachment: { type: "text", mimeType: "text/plain", contextKind: "chat_history", title: "历史", text: "用户：问题\n助手：回答" },
    })),
  } satisfies SessionDaemon;
  const bridge = { client: vi.fn(async () => daemon), close: vi.fn(async () => {}) };
  const relay = { mountTools: vi.fn(async () => null), mountApps: vi.fn(async () => null) };
  const fork = (extra = {}) => forkChatWithModel(host as unknown as BotsHost, relay as unknown as Relay, bridge, {
    botId: bot.id, sourceAgentId: "source", provider: "codex", model: "new", thinkingOptionId: "high", ...extra,
  });
  const model = (extra = {}) => setChatModel(host as unknown as BotsHost, bridge, { agentId: "source", modelId: "new", ...extra });
  const thinking = () => setChatThinking(host as unknown as BotsHost, bridge, { agentId: "source", thinkingOptionId: "high" });
  return { bot, host, paseo, daemon, bridge, create, fork, model, thinking, source };
}

describe("临时模型配置", () => {
  it("同服务商保留未覆盖字段，跨服务商清除旧配置且不修改原 Bot", () => {
    const { bot } = fixture();
    const before = structuredClone(bot);
    expect(applyModelOverride(bot, { model: "new" })).toMatchObject({ provider: "claude", model: "new", modeId: "old-mode", thinkingOptionId: "medium" });
    expect(applyModelOverride(bot, { provider: "codex" })).toMatchObject({ provider: "codex", model: null, modeId: null, thinkingOptionId: null });
    expect(applyModelOverride(bot, { provider: "codex", model: "new", modeId: "safe", thinkingOptionId: "high" })).toMatchObject({ model: "new", modeId: "safe", thinkingOptionId: "high" });
    expect(bot).toEqual(before);
  });
  it("startBotChat 将覆盖配置用于实际新 Agent", async () => {
    const f = fixture();
    await startBotChat(f.paseo as never, { bot: f.bot, library: EMPTY_LIBRARY, placement: { path: "/test/custom", projectRoot: null }, systemPrompt: "提示", prompt: "开始", modelOverride: { provider: "codex", model: "new", modeId: "safe", thinkingOptionId: "high" } });
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ provider: "codex/new", modeId: "safe", thinkingOptionId: "high" }) }));
    expect(f.bot.model).toBe("old");
  });
});

describe("会话内模型与思考强度", () => {
  it("切换模型且省略 thinking 时不改变强度", async () => {
    const f = fixture();
    expect(await f.model()).toEqual({ ok: true, notice: null, partialWarning: null });
    expect(f.daemon.setAgentModel).toHaveBeenCalledWith("source", "new");
    expect(f.daemon.setAgentThinkingOption).not.toHaveBeenCalled();
  });
  it("显式 null 重置 thinking 并返回提示", async () => {
    const f = fixture();
    f.daemon.setAgentThinkingOption.mockResolvedValue({ message: "已调整" });
    expect(await f.model({ thinkingOptionId: null })).toEqual({ ok: true, notice: "已调整", partialWarning: null });
    expect(f.daemon.setAgentThinkingOption).toHaveBeenCalledWith("source", null);
  });
  it("原样保留 provider 拒绝并停止后续修改", async () => {
    const f = fixture();
    const error = new Error("provider 拒绝运行中切换");
    f.daemon.setAgentModel.mockRejectedValue(error);
    await expect(f.model({ thinkingOptionId: "high" })).rejects.toBe(error);
    expect(f.daemon.setAgentThinkingOption).not.toHaveBeenCalled();
  });
  it.each([null, "已降低强度"])("独立切换返回 notice：%s", async (message) => {
    const f = fixture();
    f.daemon.setAgentThinkingOption.mockResolvedValue(message ? { message } : null);
    expect(await f.thinking()).toEqual({ ok: true, notice: message });
    expect(f.daemon.setAgentThinkingOption).toHaveBeenCalledWith("source", "high");
  });
  it.each(["非 Bot", "已删除 Bot", "远端 Host"])("拒绝%s且不访问守护进程", async (reason) => {
    const f = fixture();
    if (reason === "非 Bot") f.source.refresh.mockResolvedValue({ agent: { labels: {}, title: null } });
    else if (reason === "已删除 Bot") f.host.bot.mockResolvedValue(null as never);
    else f.bot.hostId = "remote";
    await expect(f.model()).rejects.toThrow(reason === "远端 Host" ? "远端 Host" : "现有 Bot");
    await expect(f.thinking()).rejects.toThrow();
    expect(f.bridge.client).not.toHaveBeenCalled();
  });
});

describe("跨服务商携带上下文续聊", () => {
  it("保留历史附件、来源标签、目标默认模式与原始 Bot", async () => {
    const f = fixture();
    const before = structuredClone(f.bot);
    const result = await f.fork();
    expect(result).toEqual({ agentId: expect.any(String), title: "之前的会话", itemCount: 2 });
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({
      attachments: [expect.objectContaining({ contextKind: "chat_history", text: "用户：问题\n助手：回答" })],
      labels: expect.objectContaining({ [FORKED_FROM_LABEL]: "source" }),
      config: expect.objectContaining({ provider: "codex/new", modeId: "safe", thinkingOptionId: "high" }),
    }));
    expect(f.bot).toEqual(before);
  });
  it("空历史可续聊且无附件，无标题使用回退", async () => {
    const f = fixture();
    f.source.refresh.mockResolvedValue({ agent: { labels: { [BOT_LABEL]: f.bot.id }, title: null } });
    f.daemon.buildAgentForkContext.mockResolvedValue({ itemCount: 0, error: null, attachment: null });
    expect(await f.fork()).toMatchObject({ title: "Continued chat", itemCount: 0 });
    expect(f.create.mock.calls[0]?.[0]).not.toHaveProperty("attachments");
  });
  it.each(["跨 Bot", "远端", "历史错误", "Bot 不存在"])("拒绝%s", async (kind) => {
    const f = fixture();
    if (kind === "跨 Bot") f.source.refresh.mockResolvedValue({ agent: { labels: { [BOT_LABEL]: "other" }, title: "另一个" } });
    if (kind === "远端") f.bot.hostId = "remote";
    if (kind === "Bot 不存在") f.host.bot.mockResolvedValue(null as never);
    if (kind === "历史错误") {
      f.daemon.buildAgentForkContext.mockResolvedValue({ itemCount: 0, error: "无法读取历史", attachment: null });
      f.source.timeline.refetch.mockRejectedValue(new Error("持久化历史不可读"));
    }
    await expect(f.fork()).rejects.toThrow();
    expect(f.create).not.toHaveBeenCalled();
    if (kind !== "历史错误") expect(f.daemon.buildAgentForkContext).not.toHaveBeenCalled();
  });
  it.each([undefined, null, "explicit"])("同服务商保留或显式覆盖模式 %s", async (modeId) => {
    const f = fixture();
    await f.fork({ provider: "claude", modeId, title: "a".repeat(205), prompt: "  接着说  " });
    const config = expect.objectContaining({ provider: "claude/new", ...(modeId === null ? {} : { modeId: modeId ?? "old-mode" }) });
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ title: "a".repeat(200), prompt: "接着说", config }));
    if (modeId === null) expect(f.create.mock.calls[0]?.[0]).toHaveProperty("config", expect.not.objectContaining({ modeId: expect.anything() }));
  });
  it("目标服务商快照失败不继承旧权限模式", async () => {
    const f = fixture();
    f.paseo.providers.snapshot.mockRejectedValue(new Error("离线"));
    await f.fork();
    expect(f.create.mock.calls[0]?.[0]).toHaveProperty("config", expect.not.objectContaining({ modeId: expect.anything() }));
  });
});

function fakeClient(serverId = "local-daemon") {
  let state: ConnectionState = { status: "idle" };
  let listener: Parameters<LocalDaemonClient["subscribeConnectionStatus"]>[0] | undefined;
  const client = {
    ...fixture().daemon,
    connect: vi.fn(async () => { state = { status: "connected" }; }),
    close: vi.fn(async () => { state = { status: "disposed" }; }),
    getConnectionState: () => state,
    getLastServerInfoMessage: () => ({ serverId }),
    subscribeConnectionStatus: vi.fn((callback: typeof listener) => { listener = callback; return () => { listener = undefined; }; }),
  } satisfies LocalDaemonClient;
  return { client, disconnect: () => { state = { status: "disconnected" }; listener?.(state); } };
}

describe("本机守护进程桥接", () => {
  it("懒连接、并发去重、复用并按 Dev home 查询", async () => {
    vi.stubEnv("PASEO_HOME", "/isolated/dev");
    const f = fakeClient();
    const status = vi.fn(async () => ({ listen: "unix:/test/dev.sock" }));
    const createClient = vi.fn(() => f.client);
    const bridge = createLocalDaemonBridge({ status, createClient, readText: noFiles });
    expect(status).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([bridge.client(), bridge.client()]);
    expect(a).toBe(b);
    expect(await bridge.client()).toBe(a);
    expect(status).toHaveBeenCalledExactlyOnceWith("/isolated/dev");
    expect(createClient).toHaveBeenCalledExactlyOnceWith("unix:/test/dev.sock", { localCredential: expect.any(Function) });
    await bridge.close();
    await bridge.close();
    expect(f.client.close).toHaveBeenCalledTimes(1);
    await expect(bridge.client()).rejects.toThrow("已关闭");
  });
  it("失败清理后可恢复，断线后创建新客户端", async () => {
    const first = fakeClient(), second = fakeClient(), third = fakeClient();
    first.client.connect.mockRejectedValue(new Error("连接失败"));
    const createClient = vi.fn().mockReturnValueOnce(first.client).mockReturnValueOnce(second.client).mockReturnValueOnce(third.client);
    const bridge = createLocalDaemonBridge({ status: async () => ({ listen: "test" }), createClient, readText: noFiles });
    await expect(bridge.client()).rejects.toThrow("连接失败");
    expect(first.client.close).toHaveBeenCalledTimes(1);
    expect(await bridge.client()).toBe(second.client);
    second.disconnect();
    expect(await bridge.client()).toBe(third.client);
    await bridge.close();
    expect(second.client.close).toHaveBeenCalledTimes(1);
    expect(third.client.close).toHaveBeenCalledTimes(1);
  });
  it("在查询地址期间关闭不会创建客户端", async () => {
    const status = async () => ({ listen: "test" });
    const createClient = vi.fn(() => fakeClient().client);
    const bridge = createLocalDaemonBridge({ status, createClient, readText: noFiles });
    const pending = expect(bridge.client()).rejects.toThrow("已关闭");
    const closing = bridge.close();
    await Promise.all([pending, closing]);
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("审查回归：身份、部分成功与持久化历史", () => {
  it("模型已修改但思考强度失败时返回部分成功警告", async () => {
    const f = fixture();
    f.daemon.setAgentThinkingOption.mockRejectedValue(new Error("目标模型不支持 high"));
    expect(await f.model({ thinkingOptionId: "high" })).toEqual({ ok: true, notice: null, partialWarning: "目标模型不支持 high" });
    expect(f.daemon.setAgentModel).toHaveBeenCalledWith("source", "new");
    expect(f.bridge.client).toHaveBeenCalledWith("local-daemon");
  });

  it("显式指向本机 serverId 的 Bot 可切换并 Fork", async () => {
    const f = fixture();
    f.bot.hostId = "local-daemon";
    await f.model();
    await f.thinking();
    await f.fork();
    expect(f.bridge.client).toHaveBeenCalledTimes(3);
    expect(f.bridge.client).toHaveBeenLastCalledWith("local-daemon");
    expect(f.create).toHaveBeenCalledTimes(1);
  });

  it("缺失权威 serverId 时拒绝访问桥接", async () => {
    const f = fixture();
    f.source.address.serverId = "";
    await expect(f.model()).rejects.toThrow("无法核验");
    expect(f.bridge.client).not.toHaveBeenCalled();
  });

  it("查询 daemon 异常原样传播，而非误报归属拒绝", async () => {
    const f = fixture();
    const error = new Error("daemon 网络连接失败");
    f.source.refresh.mockRejectedValue(error);
    await expect(f.model()).rejects.toBe(error);
    await expect(f.thinking()).rejects.toBe(error);
    await expect(f.fork()).rejects.toBe(error);
    expect(f.bridge.client).not.toHaveBeenCalled();
    f.source.refresh.mockResolvedValue({ agent: { labels: { [BOT_LABEL]: "other" }, title: "其他 Bot" } });
    await expect(f.fork()).rejects.toThrow("不属于此 Bot");
  });

  it("compactSnapshot 提供目标服务商默认权限模式", async () => {
    const f = fixture();
    f.paseo.providers.snapshot.mockResolvedValue({
      compactSnapshot: { entries: [{ provider: "codex", defaultModeId: "compact-safe", models: [{ id: "new" }] }], thinkingSets: [] },
    } as never);
    await f.fork();
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ modeId: "compact-safe" }) }));
  });

  it.each(["异常", "错误响应"])("原 Provider 不可用（%s）时使用持久化历史并排序去重", async (kind) => {
    const f = fixture();
    if (kind === "异常") f.daemon.buildAgentForkContext.mockRejectedValue(new Error("原 Provider 已移除"));
    else f.daemon.buildAgentForkContext.mockResolvedValue({ attachment: null, itemCount: 0, error: "原 Provider 已移除" });
    const entry = (seqStart: number, type: string, text: string) => ({ seqStart, timestamp: "2026-12-03T00:00:00Z", item: { type, text } });
    const question = entry(1, "user_message", "请记住编号 42");
    const answer = entry(2, "assistant_message", "已记住编号 42");
    f.source.timeline.refetch
      .mockResolvedValueOnce({ entries: [answer, entry(3, "assistant_message", "   ")], error: null, hasOlder: true, startCursor: { epoch: "history", seq: 2 } })
      .mockResolvedValueOnce({ entries: [answer, question], error: null, hasOlder: false, startCursor: { epoch: "history", seq: 1 } });
    expect(await f.fork()).toMatchObject({ itemCount: 2 });
    expect(f.source.timeline.refetch).toHaveBeenNthCalledWith(1, { direction: "tail", projection: "projected", limit: 200 });
    expect(f.source.timeline.refetch).toHaveBeenNthCalledWith(2, { direction: "before", cursor: { epoch: "history", seq: 2 }, projection: "projected", limit: 200 });
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ attachments: [expect.objectContaining({ type: "text", contextKind: "chat_history", title: "Prior conversation history", text: expect.stringMatching(/请记住编号 42[\s\S]*已记住编号 42/) })] }));
  });

  it.each(["抛错", "错误响应", "后续页错误"])("两条历史路径失败（%s）时不创建无上下文会话", async (kind) => {
    const f = fixture();
    f.daemon.buildAgentForkContext.mockRejectedValue(new Error("原 Provider 不可用"));
    if (kind === "抛错") f.source.timeline.refetch.mockRejectedValue(new Error("磁盘不可读"));
    else {
      if (kind === "后续页错误") f.source.timeline.refetch.mockResolvedValueOnce({ entries: [], error: null, hasOlder: true, startCursor: { epoch: "e", seq: 5 } });
      f.source.timeline.refetch.mockResolvedValue({ entries: [], error: "磁盘不可读", hasOlder: false, startCursor: null });
    }
    await expect(f.fork()).rejects.toThrow(/原 Provider 不可用.*持久化历史读取失败：磁盘不可读/);
    expect(f.create).not.toHaveBeenCalled();
  });

  it("历史回退分页有界，不超过二十个 before 页", async () => {
    const f = fixture();
    f.daemon.buildAgentForkContext.mockRejectedValue(new Error("Provider 不可用"));
    let seq = 100;
    f.source.timeline.refetch.mockImplementation(async () => ({ entries: [{ seqStart: seq, timestamp: "2026-12-03T00:00:00Z", item: { type: "user_message", text: "持久化消息" } }], error: null, hasOlder: true, startCursor: { epoch: "e", seq: seq-- } }));
    expect(await f.fork()).toMatchObject({ itemCount: 21 });
    expect(f.source.timeline.refetch).toHaveBeenCalledTimes(21);
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ attachments: [expect.objectContaining({ text: expect.stringContaining("[Note: Earlier history truncated") })] }));
  });
});

describe("审查回归：桥接身份防护和认证", () => {
  it("握手身份不符时释放且不缓存，下一次可重新建立正确连接", async () => {
    const wrong = fakeClient("production"), right = fakeClient();
    const createClient = vi.fn().mockReturnValueOnce(wrong.client).mockReturnValueOnce(right.client);
    const bridge = createLocalDaemonBridge({ readText: noFiles, status: async () => ({ listen: "test" }), createClient });
    await expect(bridge.client("local-daemon")).rejects.toThrow("握手 serverId");
    expect(wrong.client.close).toHaveBeenCalledTimes(1);
    expect(await bridge.client("local-daemon")).toBe(right.client);
    expect(createClient).toHaveBeenCalledTimes(2);
    await bridge.close();
  });

  it("缓存连接复用前仍核验权威身份", async () => {
    const f = fakeClient();
    const bridge = createLocalDaemonBridge({ readText: noFiles, status: async () => ({ listen: "test" }), createClient: () => f.client });
    await bridge.client("local-daemon");
    await expect(bridge.client("different-daemon")).rejects.toThrow("握手 serverId");
    expect(f.client.close).toHaveBeenCalledTimes(1);
    await bridge.close();
  });

  it("PASEO_HOME/server-id 不符时不探测地址、不建立连接", async () => {
    const status = vi.fn(async () => ({ listen: "production" }));
    const createClient = vi.fn(() => fakeClient().client);
    const readText = vi.fn(async () => "production");
    const bridge = createLocalDaemonBridge({ status, createClient, readText });
    await expect(bridge.client("local-daemon")).rejects.toThrow("PASEO_HOME 的 server-id");
    expect(readText).toHaveBeenCalledExactlyOnceWith("/isolated/dev/server-id");
    expect(status).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
    await bridge.close();
  });

  it.each([undefined, "", "   "])("未显式设置 home 时零文件读取：%s", async (home) => {
    vi.stubEnv("PASEO_HOME", home);
    const status = vi.fn(async () => ({ listen: "test" }));
    const readText = vi.fn(async () => "local-daemon");
    const bridge = createLocalDaemonBridge({ status, readText, createClient: () => fakeClient().client });
    await expect(bridge.client()).rejects.toThrow("未设置 PASEO_HOME");
    await expect(bridge.client("local-daemon")).rejects.toThrow("未设置 PASEO_HOME");
    expect(readText).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
    await bridge.close();
  });

  it("使用 PASEO_PASSWORD，绝不读取 config.json 中的密码哈希", async () => {
    vi.stubEnv("PASEO_PASSWORD", "  env-secret  ");
    const readText = vi.fn(async () => "local-daemon");
    const createClient = vi.fn(() => fakeClient().client);
    const bridge = createLocalDaemonBridge({ readText, status: async () => ({ listen: "test" }), createClient });
    await bridge.client("local-daemon");
    expect(createClient).toHaveBeenCalledWith("test", { password: "env-secret" });
    expect(readText).toHaveBeenCalledExactlyOnceWith("/isolated/dev/server-id");
    await bridge.close();
  });

  it("localCredential 回调绑定同一个显式 home，且非本机端点绝不发送本地凭证", async () => {
    const localCredential = vi.fn(async () => "local-token");
    const f = fakeClient();
    const factory = vi.fn((_listen: string, options: { localCredential?: () => string | undefined | Promise<string | undefined> }) => { void options; return f.client; });
    const bridge = createLocalDaemonBridge({ readText: noFiles, status: async () => ({ listen: "127.0.0.1:4567" }), createClient: factory, localCredential });
    await bridge.client("local-daemon");
    expect(await factory.mock.calls[0]![1].localCredential?.()).toBe("local-token");
    expect(localCredential).toHaveBeenCalledWith("/isolated/dev", "127.0.0.1:4567");
    await bridge.close();

    // 非本机端点：即使注入了自定义 deps.localCredential，也绝不挂载或调用本地凭证
    const injectedCred = vi.fn(async () => "secret-local-token");
    const remoteClient = fakeClient();
    const remoteFactory = vi.fn((_listen: string, options: { localCredential?: () => string | undefined | Promise<string | undefined> }) => { void options; return remoteClient.client; });
    const remoteBridge = createLocalDaemonBridge({
      readText: noFiles,
      status: async () => ({ listen: "https://remote.example:8443" }),
      createClient: remoteFactory,
      localCredential: injectedCred,
    });
    await remoteBridge.client("local-daemon");
    expect(remoteFactory.mock.calls[0]![1].localCredential).toBeUndefined();
    expect(injectedCred).not.toHaveBeenCalled();
    await remoteBridge.close();
  });

  it.each(["password_required", "incorrect_password"])("认证失败 %s 提示正确的配置方法", async (reason) => {
    const f = fakeClient();
    f.client.connect.mockRejectedValue(Object.assign(new Error("auth failed"), { reason }));
    const bridge = createLocalDaemonBridge({ readText: noFiles, status: async () => ({ listen: "test" }), createClient: () => f.client });
    await expect(bridge.client("local-daemon")).rejects.toThrow(/认证失败.*PASEO_PASSWORD/);
    expect(f.client.close).toHaveBeenCalledTimes(1);
    await bridge.close();
  });
});

function historyEntry(seqStart: number, text: string, type = "user_message") {
  return { seqStart, timestamp: "2026-12-03T00:00:00Z", item: { type, text } };
}

describe("最终收口：本地镜像与分页健壮性", () => {
  it("两个宿主入口均因旧 Provider 卸载失败时，从独立镜像续聊", async () => {
    const f = fixture();
    await recordChatHistory(f.bot.id, "source", "原会话", [historyEntry(1, "用户的重要上下文"), historyEntry(2, "之前的回复", "assistant_message")]);
    f.daemon.buildAgentForkContext.mockRejectedValue(new Error("provider removed"));
    f.source.timeline.refetch.mockRejectedValue(new Error("ensureAgentLoaded: provider removed"));
    expect(await f.fork()).toMatchObject({ itemCount: 2 });
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ attachments: [expect.objectContaining({
      contextKind: "chat_history", text: expect.stringMatching(/Plugin local history mirror[\s\S]*用户的重要上下文[\s\S]*之前的回复/),
    })] }));
  });

  it("镜像也不存在时诚实报错，且不借用其他 Bot 或其他会话的镜像", async () => {
    const f = fixture();
    await recordChatHistory("other-bot", "source", "他人", [historyEntry(1, "其他 Bot 的机密")]);
    await recordChatHistory(f.bot.id, "other-chat", "另一会话", [historyEntry(1, "另一会话的机密")]);
    f.daemon.buildAgentForkContext.mockRejectedValue(new Error("provider removed"));
    f.source.timeline.refetch.mockRejectedValue(new Error("provider removed"));
    await expect(f.fork()).rejects.toThrow(/无可用本地历史镜像|本地历史镜像已失效/);
    expect(f.create).not.toHaveBeenCalled();
  });

  it("镜像串行合并去重、限制最近200条并使用私有权限", async () => {
    const f = fixture();
    await recordChatHistory(f.bot.id, "source", "旧标题", Array.from({ length: 205 }, (_, index) => historyEntry(index, `消息${index}`)));
    await Promise.all([
      recordChatHistory(f.bot.id, "source", "新标题", [historyEntry(204, "更新消息"), historyEntry(205, "并发A")]),
      recordChatHistory(f.bot.id, "source", "新标题", [historyEntry(206, "并发B")]),
    ]);
    const directory = join(historyRoot, "chat-history", f.bot.id);
    const path = join(directory, "source.json");
    const saved = JSON.parse(await readFile(path, "utf8"));
    expect(saved.entries).toHaveLength(200);
    expect(saved.entries[0].seqStart).toBe(7);
    expect(saved.entries.slice(-3).map((entry: { item: { text: string } }) => entry.item.text)).toEqual(["更新消息", "并发A", "并发B"]);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(join(historyRoot, "chat-history"))).mode & 0o777).toBe(0o700);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it.each([["../escape", "source"], ["bot-safe", "../escape"], ["bot-safe", "a/b"]])("拒绝路径穿越 %s/%s", async (botId, agentId) => {
    await expect(recordChatHistory(botId!, agentId!, "标题", [historyEntry(1, "文本")])).rejects.toThrow("标识无效");
  });

  it("损坏镜像不被后续写入覆盖", async () => {
    const f = fixture();
    await recordChatHistory(f.bot.id, "source", "标题", [historyEntry(1, "文本")]);
    const path = join(historyRoot, "chat-history", f.bot.id, "source.json");
    await writeFile(path, "corrupt");
    await expect(recordChatHistory(f.bot.id, "source", "标题", [historyEntry(2, "新文本")])).rejects.toThrow();
    expect(await readFile(path, "utf8")).toBe("corrupt");
  });

  it("不写入符号链接指向的历史目录", async () => {
    await symlink(historyRoot, join(historyRoot, "chat-history"));
    await expect(recordChatHistory("bot-safe", "source", "标题", [historyEntry(1, "文本")])).rejects.toThrow("目录不可用");
  });

  it.each(["epoch", "游标停滞", "游标后退错误"])("拒绝不稳定分页：%s", async (kind) => {
    const f = fixture();
    f.daemon.buildAgentForkContext.mockRejectedValue(new Error("provider removed"));
    f.source.timeline.refetch
      .mockResolvedValueOnce({ entries: [historyEntry(10, "新消息")], error: null, hasOlder: true, startCursor: { epoch: "initial", seq: 10 } })
      .mockResolvedValueOnce({ entries: [historyEntry(5, "旧消息")], error: null, hasOlder: false, startCursor: { epoch: kind === "epoch" ? "changed" : "initial", seq: kind === "游标后退错误" ? 11 : kind === "游标停滞" ? 10 : 5 } });
    await expect(f.fork()).rejects.toThrow(kind === "epoch" ? "历史分页版本发生变化" : "游标未前移");
    expect(f.create).not.toHaveBeenCalled();
  });

  it("活跃回合结束会把已读取的 timeline 保存为独立镜像", async () => {
    const f = fixture();
    f.source.timeline.refetch.mockResolvedValue({ entries: [historyEntry(1, "当轮问题"), historyEntry(2, "当轮回答", "assistant_message")], error: null, hasOlder: false, startCursor: null });
    const host = { ...f.host, paseo: f.paseo, chatOf: async () => ({ botId: f.bot.id, title: "当轮标题", routineId: null, labels: {} }) };
    await turnEnded(host as unknown as BotsHost, { end: vi.fn() } as never, { finished: vi.fn() }, { agent: { id: "source", title: "当轮标题" }, outcome: { kind: "completed" } } as never);
    await vi.waitFor(async () => {
      const saved = JSON.parse(await readFile(join(historyRoot, "chat-history", f.bot.id, "source.json"), "utf8"));
      expect(saved.entries.map((entry: { item: { text: string } }) => entry.item.text)).toEqual(["当轮问题", "当轮回答"]);
    });
    expect(f.source.timeline.refetch).toHaveBeenCalledTimes(1);
  });

  it("镜像写入失败仅记日志，不中断回合结束", async () => {
    const f = fixture();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const host = { ...f.host, paseo: f.paseo, chatOf: async () => ({ botId: "../invalid", title: "标题", routineId: null, labels: {} }) };
    await turnEnded(host as unknown as BotsHost, { end: vi.fn() } as never, { finished: vi.fn() }, { agent: { id: "source", title: "标题" }, outcome: { kind: "completed" } } as never);
    await vi.waitFor(() => expect(warning).toHaveBeenCalled());
  });

  it("PASEO_CLI 优先于 PATH 中的命令且只接收指定 home", async () => {
    const executable = join(historyRoot, "fake-paseo");
    await writeFile(executable, '#!/bin/sh\n[ "$1" = daemon ] && [ "$2" = status ] && [ "$3" = --json ] && [ "$4" = --home ] && [ "$5" = /isolated/dev ] || exit 7\nprintf \'{"listen":"test"}\\n\'\n');
    await chmod(executable, 0o700);
    vi.stubEnv("PASEO_CLI", executable);
    const f = fakeClient();
    const bridge = createLocalDaemonBridge({ readText: noFiles, createClient: () => f.client });
    expect(await bridge.client("local-daemon")).toBe(f.client);
    await bridge.close();
  });

  it("recordChatHistory 在 epoch 换代时整批替换，绝不保留旧 epoch 幽灵历史", async () => {
    const f = fixture();
    await recordChatHistory(
      f.bot.id,
      "source",
      "旧标题",
      [
        { seqStart: 1, timestamp: new Date(1000).toISOString(), item: { type: "user_message", text: "旧时代1" } },
        { seqStart: 2, timestamp: new Date(2000).toISOString(), item: { type: "assistant_message", text: "旧时代2" } },
        { seqStart: 3, timestamp: new Date(3000).toISOString(), item: { type: "user_message", text: "旧时代3" } },
      ],
      { epoch: "ep-1" },
    );
    // 切换到新 epoch，只有 1 条消息（seqStart=1），不应残留旧 seqStart=2,3
    await recordChatHistory(
      f.bot.id,
      "source",
      "新标题",
      [{ seqStart: 1, timestamp: new Date(4000).toISOString(), item: { type: "user_message", text: "新时代1" } }],
      { epoch: "ep-2" },
    );
    const saved = JSON.parse(await readFile(join(historyRoot, "chat-history", f.bot.id, "source.json"), "utf8"));
    expect(saved.epoch).toBe("ep-2");
    expect(saved.entries.map((entry: { item: { text: string } }) => entry.item.text)).toEqual(["新时代1"]);

    // deleteChatHistory 显式清理本地镜像文件
    await deleteChatHistory(f.bot.id, "source");
    await expect(stat(join(historyRoot, "chat-history", f.bot.id, "source.json"))).rejects.toThrow();
  });

  it("recordChatHistory 在 replace=true 且新页无消息时移除过期镜像文件", async () => {
    const f = fixture();
    await recordChatHistory(
      f.bot.id,
      "source",
      "旧标题",
      [{ seqStart: 1, timestamp: new Date(1000).toISOString(), item: { type: "user_message", text: "历史" } }],
      { epoch: "ep-1" },
    );
    await recordChatHistory(f.bot.id, "source", "空页", [], { epoch: "ep-2", replace: true });
    await expect(stat(join(historyRoot, "chat-history", f.bot.id, "source.json"))).rejects.toThrow();
  });

  it("Round6 P1-2: 宿主权威返回空历史后立即失效 E1 镜像，后续宿主离线重试也绝不复活已撤回文本", async () => {
    const f = fixture();
    await recordChatHistory(
      f.bot.id,
      "source",
      "旧标题",
      [{ seqStart: 1, timestamp: new Date(1000).toISOString(), item: { type: "user_message", text: "已撤回的敏感旧文本" } }],
      { epoch: "E1" },
    );
    f.daemon.buildAgentForkContext.mockRejectedValue(new Error("原 provider 离线"));
    // 第一次 Fork：宿主权威返回 E2 空页
    f.source.timeline.refetch.mockResolvedValueOnce({
      entries: [],
      error: null,
      hasOlder: false,
      startCursor: { epoch: "E2", seq: 0 },
    });
    await expect(f.fork()).rejects.toThrow("当前会话历史为空，无法携带上下文续聊");
    expect(f.create).not.toHaveBeenCalled();
    // 旧镜像文件已被立即失效删除
    await expect(stat(join(historyRoot, "chat-history", f.bot.id, "source.json"))).rejects.toThrow();

    // 第二次 Fork：宿主暂时不可读，绝不能复活已撤回的 E1 镜像
    f.source.timeline.refetch.mockRejectedValueOnce(new Error("宿主暂时不可读"));
    await expect(f.fork()).rejects.toThrow(/本地历史镜像已失效|无可用本地历史镜像/);
    expect(f.create).not.toHaveBeenCalled();
  });

  it("Round6 P1-2: 读到非空 E2 尾页后加载较早页失败，绝不回退 E1 镜像；后续离线重试也只含 E2 不含已撤回 E1", async () => {
    const f = fixture();
    await recordChatHistory(
      f.bot.id,
      "source",
      "旧标题",
      [{ seqStart: 1, timestamp: new Date(1000).toISOString(), item: { type: "user_message", text: "旧时代E1敏感文本" } }],
      { epoch: "E1" },
    );
    f.daemon.buildAgentForkContext.mockRejectedValue(new Error("原 provider 离线"));
    // 单次请求：第 1 页成功读到非空 E2 尾页，第 2 页 before 分页报错
    f.source.timeline.refetch
      .mockResolvedValueOnce({
        entries: [{ seqStart: 201, timestamp: new Date(5000).toISOString(), item: { type: "user_message", text: "新时代E2有效消息" } }],
        error: null,
        hasOlder: true,
        startCursor: { epoch: "E2", seq: 201 },
      })
      .mockRejectedValueOnce(new Error("较早历史分页超时"));
    await expect(f.fork()).rejects.toThrow("较早历史分页超时");
    expect(f.create).not.toHaveBeenCalled();

    // 后续重试时即使宿主完全离线，镜像已被同步为 E2，最终创建参数含 E2 文本且绝不含已撤回 E1 文本
    f.source.timeline.refetch.mockRejectedValueOnce(new Error("宿主离线"));
    await f.fork();
    expect(f.create).toHaveBeenCalledTimes(1);
    const createdText = String((f.create.mock.calls[0] as unknown as [{ attachments: { text: string }[] }])[0].attachments[0]!.text);
    expect(createdText).toContain("新时代E2有效消息");
    expect(createdText).not.toContain("旧时代E1敏感文本");
  });

  it("Round7 P1-2: 宿主分页中途发现 E2->E3 换代后立即失效 E2 镜像，后续宿主离线重试也绝不复用已撤回 E2 创建会话", async () => {
    const f = fixture();
    await recordChatHistory(
      f.bot.id,
      "source",
      "旧标题",
      [{ seqStart: 1, timestamp: new Date(1000).toISOString(), item: { type: "user_message", text: "旧E1文本" } }],
      { epoch: "E1" },
    );
    f.daemon.buildAgentForkContext.mockRejectedValue(new Error("原 provider 离线"));
    f.source.timeline.refetch
      .mockResolvedValueOnce({
        entries: [{ seqStart: 201, timestamp: new Date(2000).toISOString(), item: { type: "user_message", text: "已撤回的E2标记文本" } }],
        error: null,
        hasOlder: true,
        startCursor: { epoch: "E2", seq: 201 },
      })
      .mockResolvedValueOnce({
        entries: [{ seqStart: 1, timestamp: new Date(1500).toISOString(), item: { type: "user_message", text: "换代页" } }],
        error: null,
        hasOlder: false,
        startCursor: { epoch: "E3", seq: 1 },
      });
    await expect(f.fork()).rejects.toThrow("历史分页版本发生变化");
    expect(f.create).not.toHaveBeenCalled();
    // 发现 E3 冲突后，刚写入的 E2 镜像已被立即删除失效
    await expect(stat(join(historyRoot, "chat-history", f.bot.id, "source.json"))).rejects.toThrow();

    // 未重新取得可信 E3 尾页前，宿主不可读时重试也绝不复用 E2 创建会话
    f.source.timeline.refetch.mockRejectedValueOnce(new Error("宿主暂时不可读"));
    await expect(f.fork()).rejects.toThrow(/本地历史镜像已失效|无可用本地历史镜像/);
    expect(f.create).not.toHaveBeenCalled();
  });

  it("Round10 P1-2: 整个存储只读导致墓碑/删除/截断全失败后，冷启动与恢复写权限再冷启动（阶段 A/B/C）均拒绝复用已撤回 E2；0 字节截断文件恢复权限后可重建为 E3", async () => {
    const f = fixture();
    const dir = join(historyRoot, "chat-history", f.bot.id);
    const file = join(dir, "source.json");
    // 预存一份此前已落盘的 E2 镜像
    await recordChatHistory(
      f.bot.id,
      "source",
      "E2标题",
      [{ seqStart: 201, timestamp: new Date(2000).toISOString(), item: { type: "user_message", text: "只读目录中已撤回的E2文本" } }],
      { epoch: "E2" },
    );
    f.daemon.buildAgentForkContext.mockRejectedValue(new Error("原 provider 离线"));
    f.source.timeline.refetch
      .mockResolvedValueOnce({
        entries: [{ seqStart: 201, timestamp: new Date(2000).toISOString(), item: { type: "user_message", text: "只读目录中已撤回的E2文本" } }],
        error: null,
        hasOlder: true,
        startCursor: { epoch: "E2", seq: 201 },
      })
      .mockImplementationOnce(async () => {
        // 阶段 A：在分页发现 E3 时令整个存储根、子目录与文件全部只读（墓碑无法写入，旧镜像也无法删除或截断）
        await chmod(file, 0o400);
        await chmod(dir, 0o500);
        await chmod(historyRoot, 0o500);
        return {
          entries: [{ seqStart: 1, timestamp: new Date(1500).toISOString(), item: { type: "user_message", text: "换代页" } }],
          error: null,
          hasOlder: false,
          startCursor: { epoch: "E3", seq: 1 },
        };
      });
    const relayStub = { mountTools: vi.fn(async () => null), mountApps: vi.fn(async () => null) } as unknown as Relay;
    const forkInput = { botId: f.bot.id, sourceAgentId: "source", provider: "codex", model: "new", thinkingOptionId: "high" } as const;
    try {
      // 阶段 A：进程 A 发现 E2 -> E3 换代冲突（无墓碑落盘，E2 物理文件仍在）
      await expect(f.fork()).rejects.toThrow("历史分页版本发生变化");
      expect(f.create).not.toHaveBeenCalled();
      expect(await readFile(file, "utf8")).toContain("只读目录中已撤回的E2文本");
      await expect(stat(join(historyRoot, "chat-history-invalidated", f.bot.id, "source.json"))).rejects.toThrow();

      // 阶段 B：冷启动进程 B，存储仍只读，宿主历史不可读 -> 拒绝离线复用，createCalls=0
      vi.resetModules();
      const processB = await import("../server/session-model");
      f.source.timeline.refetch.mockRejectedValueOnce(new Error("宿主暂时不可读"));
      await expect(processB.forkChatWithModel(f.host as unknown as BotsHost, relayStub, f.bridge, forkInput)).rejects.toThrow("本地历史镜像已失效");
      expect(f.create).not.toHaveBeenCalled();

      // 阶段 C：仅恢复全部写权限后再次冷启动进程 C，宿主仍不可读且未取得可信 E3 页 -> 仍必须拒绝离线复用，createCalls=0！
      await chmod(historyRoot, 0o700);
      await chmod(dir, 0o700);
      await chmod(file, 0o600);
      vi.resetModules();
      const processC = await import("../server/session-model");
      f.source.timeline.refetch.mockRejectedValueOnce(new Error("宿主依然不可读"));
      await expect(processC.forkChatWithModel(f.host as unknown as BotsHost, relayStub, f.bridge, forkInput)).rejects.toThrow("本地历史镜像已失效");
      expect(f.create).not.toHaveBeenCalled();

      // 场景 2：目录只读（0o500）但文件可写（0o600），deleteChatHistory 留下 0 字节文件；恢复目录权限后可信 E3 完整页可顺利重建镜像
      await chmod(dir, 0o500);
      await processC.deleteChatHistory(f.bot.id, "source");
      expect(await readFile(file, "utf8")).toBe("");
      await chmod(dir, 0o700);
      await processC.recordChatHistory(
        f.bot.id,
        "source",
        "E3新标题",
        [{ seqStart: 1, timestamp: new Date(9000).toISOString(), item: { type: "user_message", text: "可信E3正文" } }],
        { epoch: "E3", replace: true },
      );
      const rebuilt = JSON.parse(await readFile(file, "utf8"));
      expect(rebuilt.epoch).toBe("E3");
      expect(rebuilt.entries.map((entry: { item: { text: string } }) => entry.item.text)).toEqual(["可信E3正文"]);
    } finally {
      await chmod(historyRoot, 0o700).catch(() => {});
      await chmod(dir, 0o700).catch(() => {});
      await chmod(file, 0o600).catch(() => {});
    }
  });

  it("Round5 P1-2: 旧版 v1 无 epoch 镜像遇到首个 E2 非完整页时整批替换，绝不把旧条目误标为 E2", async () => {
    const f = fixture();
    const dir = join(historyRoot, "chat-history", f.bot.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(
      join(dir, "source.json"),
      JSON.stringify({
        version: 1,
        botId: f.bot.id,
        agentId: "source",
        title: "旧v1标题",
        entries: [{ seqStart: 1, timestamp: new Date(1000).toISOString(), item: { type: "user_message", text: "旧v1遗留条目" } }],
      }),
    );
    await recordChatHistory(
      f.bot.id,
      "source",
      "新E2标题",
      [{ seqStart: 50, timestamp: new Date(5000).toISOString(), item: { type: "user_message", text: "新E2条目" } }],
      { epoch: "E2", replace: false },
    );
    const saved = JSON.parse(await readFile(join(dir, "source.json"), "utf8"));
    expect(saved.epoch).toBe("E2");
    expect(saved.entries.map((entry: { item: { text: string } }) => entry.item.text)).toEqual(["新E2条目"]);
  });

  it("forkChatWithModel 支持合并 extraLabels 并保留 FORKED_FROM_LABEL", async () => {
    const f = fixture();
    const relayStub = { mountTools: vi.fn(async () => null), mountApps: vi.fn(async () => null) } as unknown as Relay;
    await forkChatWithModel(
      f.host as unknown as BotsHost,
      relayStub,
      f.bridge,
      { botId: f.bot.id, sourceAgentId: "source", provider: "codex", model: "new", thinkingOptionId: "high" },
      {
        extraLabels: {
          "paseo-bots.room-id": "room-demo",
          "paseo-bots.room-role": "main",
          [FORKED_FROM_LABEL]: "should-not-override",
        },
      },
    );
    expect(f.create).toHaveBeenCalledWith(
      expect.objectContaining({
        labels: expect.objectContaining({
          [BOT_LABEL]: f.bot.id,
          "paseo-bots.room-id": "room-demo",
          "paseo-bots.room-role": "main",
          [FORKED_FROM_LABEL]: "source",
        }),
      }),
    );
  });
});
