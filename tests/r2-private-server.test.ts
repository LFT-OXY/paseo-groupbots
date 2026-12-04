import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotsHost } from "../server/host";
import type { Relay } from "../server/relay";
import { BOT_LABEL, EMPTY_LIBRARY } from "../shared/bot";
import { makeBot } from "./helpers";
import * as history from "../server/session-model";

let root = "";
vi.mock("../server/bot-home", () => ({ pluginDataPath: () => root, ensureBotHome: async () => ({ path: "/test/bots/inbox", root: "/test/bots" }) }));
vi.mock("../server/prompt", () => ({ systemPrompt: async () => ({ systemPrompt: "测试" }) }));
const entry = { seqStart: 1, timestamp: "2026-12-04T00:00:00Z", item: { type: "user_message", text: "秘密" } };
const file = (bot = "bot-a") => join(root, "chat-history", bot, "source.json");
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "r2-private-")); vi.stubEnv("PASEO_HOME", root); });
afterEach(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });
function fixture(session = history) {
  const bot = makeBot({ id: "bot-a" });
  const create = vi.fn(async () => ({ id: "new" }));
  const timeline = vi.fn(async () => ({ entries: [entry], error: null, hasOlder: false }));
  const source = { address: { serverId: "local" }, refresh: async () => ({ agent: { labels: { [BOT_LABEL]: bot.id }, title: "来源" } }), timeline: { refetch: timeline } };
  const values = { bots: [bot], ui: { deletedChatKeys: [] as string[] } };
  const paseo = { serverId: "local", providers: { snapshot: async () => ({ entries: [{ provider: bot.provider, models: [{ id: "test-model", isDefault: true }] }] }) }, agents: { ref: () => source }, workspaces: { list: async () => ({ entries: [] }), create: async () => ({ agents: { create } }) }, projects: { list: async () => ({ projects: [{ projectId: "p", projectRootPath: "/test/bots" }] }) } };
  const host = { paseo, values: async () => values, bot: async () => bot, requirePaseo: () => paseo, library: async () => EMPTY_LIBRARY } as unknown as BotsHost;
  const native = vi.fn(async () => ({ itemCount: 1, error: null, attachment: null }));
  const bridge = { client: async () => ({ buildAgentForkContext: native }), close: async () => {} };
  const relay = { mountTools: async () => null, mountApps: async () => null } as unknown as Relay;
  const fork = () => session.forkChatWithModel(host, relay, bridge as never, { botId: bot.id, sourceAgentId: "source", provider: bot.provider, model: null, thinkingOptionId: null });
  return { bot, host, values, paseo, native, timeline, create, fork };
}
describe("R2 私聊永久删除边界", () => {
  it("远程同 ID、不匹配 host 和无法核验本机均跳过", async () => {
    const f = fixture();
    await history.recordChatHistory("bot-a", "source", "来源", [entry]);
    f.bot.hostId = "remote";
    expect(await history.purgeChatHistoryForHost(f.host, { chatId: "source", botId: f.bot.id })).toEqual({ ok: true, skipped: true });
    f.bot.hostId = null;
    expect(await history.purgeChatHistoryForHost(f.host, { chatId: "source", botId: f.bot.id, hostId: "remote" })).toEqual({ ok: true, skipped: true });
    expect(await history.purgeChatHistoryForHost(f.host, { chatId: "source", hostId: "remote" })).toEqual({ ok: true, skipped: true });
    expect(await history.purgeChatHistoryForHost({ values: f.host.values, paseo: null } as BotsHost, { chatId: "source" })).toEqual({ ok: true, skipped: true });
    expect(await readFile(file(), "utf8")).toContain("秘密");
  });
  it("指定本机 Bot 只删除其镜像，旧调用仍清除全部同 ID 镜像", async () => {
    const f = fixture();
    for (const bot of ["bot-a", "bot-b"]) await history.recordChatHistory(bot, "source", "来源", [entry]);
    expect(await history.purgeChatHistoryForHost(f.host, { chatId: "source", botId: "bot-a", hostId: "local" })).toEqual({ ok: true, skipped: false });
    await expect(stat(file())).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(file("bot-b"), "utf8")).toContain("秘密");
    await history.recordChatHistory("bot-b", "source", "仍可写入", [entry], { epoch: "next", replace: true });
    expect(await readFile(file("bot-b"), "utf8")).toContain("仍可写入");
    await history.purgeChatHistoryForHost(f.host, { chatId: "source" });
    await expect(stat(file("bot-b"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it.each([[false, false], [true, false], [false, true], [true, true]])("模块重载及新 epoch 无法恢复永久墓碑（原镜像=%s，全局=%s）", async (existing, global) => {
    if (existing) await history.recordChatHistory("bot-a", "source", "来源", [entry]);
    await history.purgeChatHistory("source", global ? undefined : "bot-a");
    vi.resetModules();
    // 必须重新加载模块，才能验证磁盘墓碑而非进程内 Set。
    const reloaded = await import("../server/session-model");
    expect(await reloaded.isChatHistoryPermanentlyPurged("bot-a", "source")).toBe(true);
    await reloaded.recordChatHistory("bot-a", "source", "晚到", [entry], { epoch: "new", replace: true });
    await expect(stat(file())).rejects.toMatchObject({ code: "ENOENT" });
    const f = fixture(reloaded);
    await expect(f.fork()).rejects.toThrow(/永久删除/);
    expect(f.native).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });
  it("上下文提取期间完成永久删除，创建前再次拒绝", async () => {
    const f = fixture();
    f.native.mockImplementation(async () => {
      await history.purgeChatHistory("source", f.bot.id);
      return { itemCount: 1, error: null, attachment: null };
    });
    await expect(f.fork()).rejects.toThrow(/永久删除/);
    expect(f.native).toHaveBeenCalledTimes(1);
    expect(f.create).not.toHaveBeenCalled();
  });
  it.each(["native", "timeline", "bare", "qualified"])("%s 路径墓碑在上下文提取前拒绝且零 create", async (kind) => {
    const f = fixture();
    if (kind === "bare" || kind === "qualified") f.values.ui.deletedChatKeys = [kind === "bare" ? "source" : "local:source"];
    else await history.purgeChatHistory("source", f.bot.id);
    if (kind === "timeline") f.native.mockRejectedValue(new Error("原生不可用"));
    await expect(f.fork()).rejects.toThrow(/永久删除/);
    expect(f.native).not.toHaveBeenCalled();
    expect(f.timeline).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });
  it.each([false, true])("正常原生及 timeline 续聊保留，其他宿主同 ID 墓碑不误伤（timeline=%s）", async (timeline) => {
    const f = fixture();
    f.values.ui.deletedChatKeys = ["remote:source"];
    if (timeline) f.native.mockRejectedValue(new Error("原生不可用"));
    await expect(f.fork()).resolves.toMatchObject({ agentId: "new" });
    expect(f.create).toHaveBeenCalledTimes(1);
  });
});
