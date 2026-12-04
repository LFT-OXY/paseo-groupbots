import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import type * as FsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { turnEnded } from "../server/activity";
import type { BotsHost } from "../server/host";
import type * as HistoryFiles from "../server/files";
import type { Relay } from "../server/relay";
import { forkChatWithModel, purgeChatHistory, recordChatHistory } from "../server/session-model";
import { BOT_LABEL } from "../shared/bot";
import { makeBot } from "./helpers";

let historyRoot = "";
let beforeWrite: ((path: string) => Promise<void>) | undefined;
let failingRemoval: string | undefined;
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    rm: async (...args: Parameters<typeof FsPromises.rm>) => {
      if (args[0] === failingRemoval) throw Object.assign(new Error("镜像删除被拒绝"), { code: "EACCES" });
      return actual.rm(...args);
    },
  };
});
vi.mock("../server/bot-home", () => ({ pluginDataPath: () => historyRoot }));
vi.mock("../server/memory", () => ({ appendDailyLog: vi.fn(async () => {}) }));
vi.mock("../server/files", async (importOriginal) => {
  const actual = await importOriginal<typeof HistoryFiles>();
  return {
    ...actual,
    atomicWrite: async (path: string, text: string) => {
      await beforeWrite?.(path);
      await actual.atomicWrite(path, text);
    },
  };
});

// 项目 lib 为 ES2023，尚不包含 Promise.withResolvers。
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

interface HistoryTestEntry {
  seqStart: number;
  timestamp: string;
  item: { type: string; text: string };
}

function entry(text = "敏感历史", seqStart = 1): HistoryTestEntry {
  return { seqStart, timestamp: "2026-12-03T00:00:00Z", item: { type: "user_message", text } };
}

function mirror(botId = "bot-a", chatId = "deleted-chat") {
  return join(historyRoot, "chat-history", botId, `${chatId}.json`);
}

beforeEach(async () => {
  historyRoot = await mkdtemp(join(tmpdir(), "v53-history-purge-"));
  vi.stubEnv("PASEO_HOME", historyRoot);
  beforeWrite = undefined;
  failingRemoval = undefined;
});

afterEach(async () => {
  beforeWrite = undefined;
  failingRemoval = undefined;
  vi.unstubAllEnvs();
  await rm(historyRoot, { recursive: true, force: true });
});

describe("v5.3 私聊明文镜像永久清理", () => {
  it("写入后清除该 chatId 的全部 Bot 镜像，保留其他会话且重复清理幂等", async () => {
    await recordChatHistory("bot-a", "deleted-chat", "删除", [entry()]);
    await recordChatHistory("bot-b", "deleted-chat", "旧归属", [entry("旧 Bot 的敏感历史")]);
    await recordChatHistory("bot-a", "kept-chat", "保留", [entry("保留的历史")]);

    await purgeChatHistory("deleted-chat");
    await purgeChatHistory("deleted-chat");

    await expect(stat(mirror())).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(mirror("bot-b"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(mirror("bot-a", "kept-chat"), "utf8")).toContain("保留的历史");
  });

  it("物理删除失败会抛错并保留屏蔽，重试成功前不能恢复明文写入", async () => {
    await recordChatHistory("bot-a", "deleted-chat", "删除", [entry()]);
    failingRemoval = mirror();
    await expect(purgeChatHistory("deleted-chat")).rejects.toMatchObject({ code: "EACCES" });
    const original = await readFile(mirror(), "utf8");
    expect(original).toContain("敏感历史");

    await recordChatHistory("bot-a", "deleted-chat", "晚到", [entry("不应写入的新明文")], { replace: true });
    expect(await readFile(mirror(), "utf8")).toBe(original);

    failingRemoval = undefined;
    await purgeChatHistory("deleted-chat");
    await expect(stat(mirror())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("即使从未有镜像，删除后的晚到写入与完整新代次页也不能重新创建文件", async () => {
    await purgeChatHistory("deleted-chat");
    await recordChatHistory("bot-a", "deleted-chat", "晚到", [entry()]);
    await recordChatHistory("bot-b", "deleted-chat", "新代次", [entry()], { epoch: "new", replace: true });
    await expect(stat(mirror())).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(mirror("bot-b"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("清理等待已开始的原子写入，阻止排队及清理期间新增写入复活明文", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    beforeWrite = async (path) => {
      if (path !== mirror()) return;
      entered.resolve();
      await release.promise;
    };
    const active = recordChatHistory("bot-a", "deleted-chat", "在途", [entry("在途历史")]);
    await entered.promise;
    const queued = recordChatHistory("bot-a", "deleted-chat", "排队", [entry("排队历史", 2)]);
    const purging = purgeChatHistory("deleted-chat");
    let completed = false;
    void purging.then(() => { completed = true; });
    try {
      await recordChatHistory("bot-a", "deleted-chat", "清理期间", [entry("晚到历史", 3)], { replace: true });
      expect(completed).toBe(false);
    } finally {
      release.resolve();
      await Promise.all([active, queued, purging]);
    }
    await expect(stat(mirror())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("回合结束已开始拉取的 timeline 在清理后返回，也不会重新写入镜像", async () => {
    const entered = deferred<void>();
    const page = deferred<{ entries: HistoryTestEntry[]; error: null; hasOlder: false }>();
    const host = {
      chatOf: async () => ({ botId: "bot-a", title: "删除", routineId: null, labels: {} }),
      paseo: { agents: { ref: () => ({ timeline: { refetch: () => { entered.resolve(); return page.promise; } } }) } },
    } as unknown as BotsHost;
    const ended = turnEnded(host, { end: vi.fn() } as never, { finished: vi.fn() }, {
      agent: { id: "deleted-chat", title: "删除" }, outcome: { kind: "completed" },
    } as never);
    await entered.promise;
    try {
      await purgeChatHistory("deleted-chat");
    } finally {
      page.resolve({ entries: [entry()], error: null, hasOlder: false });
      await ended;
    }
    await expect(stat(mirror())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("清理尚在等待磁盘写入时，离线续聊也不能读取仍在磁盘上的已删镜像", async () => {
    const bot = makeBot({ id: "bot-a" });
    await recordChatHistory(bot.id, "deleted-chat", "删除", [entry()]);
    const entered = deferred<void>();
    const release = deferred<void>();
    beforeWrite = async (path) => {
      if (path !== mirror()) return;
      entered.resolve();
      await release.promise;
    };
    const active = recordChatHistory(bot.id, "deleted-chat", "在途", [entry("后续历史", 2)]);
    await entered.promise;
    const purging = purgeChatHistory("deleted-chat");
    const create = vi.fn();
    const source = {
      address: { serverId: "local" },
      refresh: async () => ({ agent: { labels: { [BOT_LABEL]: bot.id }, title: "删除" } }),
      timeline: { refetch: async () => { throw new Error("宿主离线"); } },
    };
    const host = {
      bot: async () => bot,
      values: async () => null,
      requirePaseo: () => ({ agents: { ref: () => source, create } }),
    } as unknown as BotsHost;
    const bridge = {
      client: async () => ({ buildAgentForkContext: async () => { throw new Error("Provider 离线"); } }),
    };
    try {
      await expect(forkChatWithModel(host, {} as Relay, bridge as never, {
        botId: bot.id, sourceAgentId: "deleted-chat", provider: "codex", model: null, thinkingOptionId: null,
      })).rejects.toThrow(/本地历史镜像已失效|无可用本地历史镜像/);
      expect(create).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await Promise.all([active, purging]);
    }
    await expect(stat(mirror())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["", "../escape", "chat/escape", "chat\\escape"])("拒绝非法会话标识 %s", async (chatId) => {
    await expect(purgeChatHistory(chatId)).rejects.toThrow("会话历史标识无效");
  });
});
