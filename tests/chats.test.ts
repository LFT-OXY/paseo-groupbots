import { describe, expect, it, vi } from "vitest";
import { fakeHost, makeBot } from "./helpers";
import { startChat } from "../server/chats";
import { startBotChat } from "../shared/chat";
import type * as ChatModule from "../shared/chat";

vi.mock("../server/bot-home", () => ({ ensureBotHome: vi.fn(async () => ({ path: "/bot", root: "/bots" })) }));
vi.mock("../server/prompt", () => ({ systemPrompt: vi.fn(async () => ({ systemPrompt: "system" })) }));
vi.mock("../shared/chat", async (original) => ({ ...await original<typeof ChatModule>(), startBotChat: vi.fn(async () => "created") }));

describe("后端会话宿主路由", () => {
  it("允许显式本机成员创建会话，并在创建前拒绝远程成员", async () => {
    const bot = makeBot({ hostId: "local" });
    const host = fakeHost([bot]);
    host.attach({ agents: { ref: () => ({ address: { serverId: "local" } }) } } as never);
    const relay = { mountTools: vi.fn(async () => null), mountApps: vi.fn(async () => null) };
    const input = { prompt: "Hello", title: "Task", labels: {}, agentId: "created" };
    vi.mocked(startBotChat).mockClear();
    expect(await startChat(host, relay as never, bot, input)).toBe("created");
    expect(startBotChat).toHaveBeenCalledOnce();
    bot.hostId = "remote";
    await expect(startChat(host, relay as never, bot, input)).rejects.toThrow("another host");
    expect(startBotChat).toHaveBeenCalledOnce();
  });
});
