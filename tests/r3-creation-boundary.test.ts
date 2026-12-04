import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forkChatWithModel, purgeChatHistory } from "../server/session-model";
import { transferChat } from "../server/transfer";
import type { BotsHost } from "../server/host";
import type { Relay } from "../server/relay";
import { BOT_LABEL, EMPTY_LIBRARY } from "../shared/bot";
import { makeBot } from "./helpers";

vi.mock("../server/bot-home", () => ({ ensureBotHome: async () => ({ path: "/test/bot", root: "/test" }), pluginDataPath: () => home }));
vi.mock("../server/prompt", () => ({ systemPrompt: async () => ({ systemPrompt: "提示" }) }));
let home = "";
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "r3-creation-"));
  vi.stubEnv("PASEO_HOME", home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function fixture() {
  const bot = makeBot({ id: "source", model: "model", cwd: "/test/bot" });
  const target = makeBot({ id: "target", model: "model", cwd: "/test/bot" });
  const create = vi.fn(async (input: { agentId?: string }) => ({ id: input.agentId ?? "created" }));
  const workspace = { agents: { create } };
  const list = vi.fn(async () => ({ entries: [] }));
  const source = {
    address: { serverId: "local" },
    refresh: async () => ({ agent: { labels: { [BOT_LABEL]: bot.id }, title: "来源" } }),
    timeline: { refetch: async () => ({ entries: [{ item: { type: "user_message", text: "正文" } }], hasOlder: false, error: null }), append: async () => {} },
  };
  const values = { ui: { deletedChatKeys: [] as string[] } };
  const paseo = { serverId: "local", agents: { ref: () => source }, workspaces: { list, create: async () => workspace } };
  const host = { paseo, requirePaseo: () => paseo, bot: async (id: string) => id === bot.id ? bot : target, library: async () => EMPTY_LIBRARY, values: async () => values, isRemoteHost: () => false };
  const mountTools = vi.fn(async () => null);
  const relay = { mountTools, mountApps: async () => null };
  const bridge = { client: async () => ({ buildAgentForkContext: async () => ({ itemCount: 1, error: null, attachment: null }) }), close: async () => {} };
  const fork = (options = {}) => forkChatWithModel(host as unknown as BotsHost, relay as unknown as Relay, bridge as never, { botId: bot.id, sourceAgentId: "source-chat", provider: bot.provider, model: "model", thinkingOptionId: null }, options);
  const transfer = () => transferChat(host as unknown as BotsHost, relay as unknown as Relay, { sourceBotId: bot.id, sourceAgentId: "source-chat", targetBotId: target.id, message: "转交", includeContext: true });
  return { create, list, mountTools, values, fork, transfer };
}

describe("R3 创建前最后删除边界", () => {
  it.each(["fork", "transfer"] as const)("%s 在工具挂载期间永久删除后不创建 Agent", async kind => {
    const f = fixture();
    f.mountTools.mockImplementationOnce(async () => { await purgeChatHistory("source-chat", "source"); return null; });
    await expect(f[kind]()).rejects.toThrow(/永久删除/);
    expect(f.create).not.toHaveBeenCalled();
  });
  it.each(["fork", "transfer"] as const)("%s 在 workspace 查询期间永久删除后不创建 Agent", async kind => {
    const f = fixture();
    f.list.mockImplementationOnce(async () => { await purgeChatHistory("source-chat", "source"); return { entries: [] }; });
    await expect(f[kind]()).rejects.toThrow(/永久删除/);
    expect(f.create).not.toHaveBeenCalled();
  });
  it.each(["fork", "transfer"] as const)("%s 创建前读取最新 settings 墓碑", async kind => {
    const f = fixture();
    f.list.mockImplementationOnce(async () => { f.values.ui.deletedChatKeys = ["local:source-chat"]; return { entries: [] }; });
    await expect(f[kind]()).rejects.toThrow(/永久删除/);
    expect(f.create).not.toHaveBeenCalled();
  });
  it("fork 使用预登记 ID 并保留额外标签", async () => {
    const f = fixture();
    await expect(f.fork({ agentId: "reserved-id", extraLabels: { reserved: "yes" } })).resolves.toMatchObject({ agentId: "reserved-id" });
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ agentId: "reserved-id", labels: expect.objectContaining({ reserved: "yes" }) }));
    expect(f.mountTools).toHaveBeenCalledWith("source", "reserved-id");
  });
  it("永久墓碑同时落盘新旧永久标记", async () => {
    await purgeChatHistory("source-chat", "source");
    expect(JSON.parse(await readFile(join(home, "chat-history", ".purged", "source", "source-chat.json"), "utf8"))).toMatchObject({ permanent: true, permanentlyPurged: true });
  });
});
