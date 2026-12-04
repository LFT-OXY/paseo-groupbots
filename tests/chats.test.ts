import { describe, expect, it, vi } from "vitest";
import { fakeHost, makeBot } from "./helpers";
import { ROOM_ID_LABEL, ROOM_ROLE_LABEL } from "../shared/group-room";
import { startChat } from "../server/chats";
import { systemPrompt } from "../server/prompt";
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

  it("透传 images、attachments 与 modelOverride，并以覆盖后的 Bot 生成 systemPrompt", async () => {
    const bot = makeBot({ hostId: "local", provider: "claude", model: "sonnet-4", thinkingOptionId: "medium" });
    const host = fakeHost([bot]);
    host.attach({ agents: { ref: () => ({ address: { serverId: "local" } }) } } as never);
    const relay = { mountTools: vi.fn(async () => null), mountApps: vi.fn(async () => null) };
    vi.mocked(startBotChat).mockClear();
    vi.mocked(systemPrompt).mockClear();

    const images = [{ data: "aGVsbG8=", mimeType: "image/png" }];
    const attachments = [{ type: "text" as const, mimeType: "text/plain" as const, title: "note.txt", text: "内容" }];
    const modelOverride = { provider: "codex", model: "gpt-5", thinkingOptionId: "high" };

    await startChat(host, relay as never, bot, {
      prompt: "查看附件",
      title: "协作群",
      labels: { "paseo-bots.room-id": "room-1" },
      agentId: "agent-1",
      images,
      attachments,
      modelOverride,
    });

    expect(vi.mocked(systemPrompt)).toHaveBeenCalledWith(
      expect.objectContaining({
        bot: expect.objectContaining({ provider: "codex", model: "gpt-5", thinkingOptionId: "high" }),
      }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(vi.mocked(startBotChat)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        bot,
        images,
        attachments,
        modelOverride,
      }),
    );
    expect(bot).toMatchObject({ provider: "claude", model: "sonnet-4", thinkingOptionId: "medium" });
  });

  it("无 groupContext 时不再追加旧群主线兜底，三场景均保留基础提示", async () => {
    const bot = makeBot({ hostId: "local" });
    const host = fakeHost([bot]);
    host.attach({ agents: { ref: () => ({ address: { serverId: "local" } }) } } as never);
    const relay = { mountTools: vi.fn(async () => null), mountApps: vi.fn(async () => null) };

    // 1. 协作群主线会话
    vi.mocked(startBotChat).mockClear();
    await startChat(host, relay as never, bot, {
      prompt: "安排任务",
      title: "协作群",
      labels: { [ROOM_ID_LABEL]: "room-1", [ROOM_ROLE_LABEL]: "main" },
      agentId: "agent-main",
    });
    const mainSystemPrompt = vi.mocked(startBotChat).mock.calls[0]?.[1].systemPrompt ?? "";
    expect(mainSystemPrompt).toBe("system");
    expect(systemPrompt).toHaveBeenLastCalledWith(expect.objectContaining({ chatScope: "group_main" }), expect.anything(), expect.anything(), expect.anything());

    // 2. 1v1 私聊
    vi.mocked(startBotChat).mockClear();
    await startChat(host, relay as never, bot, {
      prompt: "私聊",
      title: "私聊",
      labels: {},
      agentId: "agent-direct",
    });
    const directSystemPrompt = vi.mocked(startBotChat).mock.calls[0]?.[1].systemPrompt ?? "";
    expect(directSystemPrompt).toBe("system");
    expect(directSystemPrompt).not.toContain("group_delegate");

    // 3. 独立 Thread
    vi.mocked(startBotChat).mockClear();
    await startChat(host, relay as never, bot, {
      prompt: "执行子任务",
      title: "子线程",
      labels: { [ROOM_ID_LABEL]: "room-1", [ROOM_ROLE_LABEL]: "thread" },
      agentId: "agent-thread",
    });
    const threadSystemPrompt = vi.mocked(startBotChat).mock.calls[0]?.[1].systemPrompt ?? "";
    expect(threadSystemPrompt).toBe("system");
    expect(threadSystemPrompt).not.toContain("group_delegate");
  });
});
