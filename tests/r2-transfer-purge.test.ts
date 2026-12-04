import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startChat } from "../server/chats";
import { purgeChatHistory } from "../server/session-model";
import { transferChat } from "../server/transfer";
import type { Relay } from "../server/relay";
import { BOT_LABEL } from "../shared/bot";
import { fakeHost, makeBot } from "./helpers";

vi.mock("../server/chats", () => ({ startChat: vi.fn(async () => "created") }));
let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "r2-transfer-purge-"));
  vi.stubEnv("PASEO_HOME", home);
  vi.clearAllMocks();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function setup() {
  const host = fakeHost([makeBot({ id: "source" }), makeBot({ id: "target" })]);
  const refetch = vi.fn(async () => ({ entries: [{ item: { type: "user_message", text: "已删除的敏感正文" } }], hasOlder: false, error: null }));
  const append = vi.fn(async () => {});
  host.attach({ serverId: "local", agents: { ref: () => ({ refresh: async () => ({ agent: { labels: { [BOT_LABEL]: "source" }, title: "来源" } }), timeline: { refetch, append } }) } } as never);
  const input = { sourceBotId: "source", sourceAgentId: "source-chat", targetBotId: "target", message: "交接", includeContext: true };
  return { host, refetch, input };
}

describe("R2-D5 转交入口的来源删除校验", () => {
  it("磁盘永久墓碑阻止读取历史和创建目标", async () => {
    const s = setup();
    await purgeChatHistory("source-chat", "source");
    await expect(transferChat(s.host, {} as Relay, s.input)).rejects.toThrow(/永久删除/);
    expect(s.refetch).not.toHaveBeenCalled();
    expect(startChat).not.toHaveBeenCalled();
  });

  it.each(["source-chat", "local:source-chat"])("配置墓碑 %s 阻止读取历史和创建目标", async key => {
    const s = setup();
    (await s.host.values())!.ui = { deletedChatKeys: [key] } as never;
    await expect(transferChat(s.host, {} as Relay, s.input)).rejects.toThrow(/永久删除/);
    expect(s.refetch).not.toHaveBeenCalled();
    expect(startChat).not.toHaveBeenCalled();
  });

  it("其他宿主的同 ID 墓碑不阻止本机合法转交", async () => {
    const s = setup();
    (await s.host.values())!.ui = { deletedChatKeys: ["remote:source-chat"] } as never;
    await expect(transferChat(s.host, {} as Relay, s.input)).resolves.toMatchObject({ agentId: "created" });
    expect(vi.mocked(startChat).mock.calls[0]![3].prompt).toContain("已删除的敏感正文");
  });
  it("读取历史期间删除来源时不创建目标", async () => {
    const s = setup();
    s.refetch.mockImplementationOnce(async () => {
      await purgeChatHistory("source-chat", "source");
      return { entries: [{ item: { type: "user_message", text: "晚到正文" } }], hasOlder: false, error: null };
    });
    await expect(transferChat(s.host, {} as Relay, s.input)).rejects.toThrow(/永久删除/);
    expect(startChat).not.toHaveBeenCalled();
  });
});

