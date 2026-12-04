import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { restoreArchivedAgent } from "../client/data";
import { cacheCreatedGroupRoom as cacheGroup, GROUP_ROOMS_QUERY_KEY } from "../client/group/data";
import { isGroupListSettled, resolveLastActiveView } from "../client/lib/view-memory";
import { archiveAndPersistDeletedChat, assertChatNotDeleted, isChatDeletionPending } from "../client/lib/delete-chat";
import { blockChatSends, isChatSendBlocked, runChatSend } from "../client/chat/composer/deletion";
import { listArchivedBotChats, listBotChats, listChatDelegations } from "../client/chat-directory";
import { chatTitleKey } from "../shared/chat";
import type { GroupRoomSnapshot } from "../shared/group-room";

vi.mock("react-native", () => ({ Platform: { OS: "web", select: (spec: { web?: unknown; default?: unknown }) => spec.web ?? spec.default } }));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: vi.fn(), useSettings: vi.fn() }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ useToast: vi.fn() }));

// 直接执行真实缓存/生命周期逻辑，不以源码字符串替代行为断言。
describe("v5.3 新群与失败列表回归", () => {
  it.each([
    { isSuccess: false, isFetching: true },
    { isSuccess: false, isFetching: false },
    { isSuccess: true, isFetching: true },
  ])("未成功加载完成不得判定记忆失效：%j", (query) => {
    expect(isGroupListSettled(query)).toBe(false);
  });
  it("创建前已在途的旧列表不能覆盖新群缓存", async () => {
    const client = new QueryClient();
    let resolveOld!: (rooms: unknown[]) => void;
    const request = client.fetchQuery({ queryKey: [...GROUP_ROOMS_QUERY_KEY, false], queryFn: () => new Promise<unknown[]>(resolve => { resolveOld = resolve; }) }).catch(() => undefined);
    const snapshot = {
      room: { id: "race-room", name: "新群", members: [], needsYou: false, needsYouReason: null, pinned: false, archivedAt: null, createdAt: "now", updatedAt: "now" },
      messages: [], threads: [], library: [],
    } as unknown as GroupRoomSnapshot;
    await cacheGroup(client, snapshot);
    resolveOld([]);
    await request;
    expect(client.getQueryData<Array<{ id: string }>>([...GROUP_ROOMS_QUERY_KEY, false])?.map(room => room.id)).toEqual(["race-room"]);
    client.clear();
  });
  it("新群同步写入两种列表缓存，选择时不会被不存在校验切空", async () => {
    const client = new QueryClient();
    client.setQueryData([...GROUP_ROOMS_QUERY_KEY, false], []);
    const snapshot = {
      room: { id: "new-room", name: "新群", primaryBotId: "lead", members: [], needsYou: false, needsYouReason: null, pinned: false, archivedAt: null, createdAt: "now", updatedAt: "now" },
      messages: [], threads: [], library: [],
    } as unknown as GroupRoomSnapshot;
    await cacheGroup(client, snapshot);
    for (const archived of [false, true]) {
      const rooms = client.getQueryData<Array<{ id: string }>>([...GROUP_ROOMS_QUERY_KEY, archived])!;
      expect(resolveLastActiveView({ kind: "group", roomId: "new-room" }, { roomIds: rooms.map(r => r.id), botIds: [], streamMode: true })).toEqual({ kind: "group", roomId: "new-room" });
    }
    expect(isGroupListSettled({ isSuccess: true, isFetching: false })).toBe(true);
    client.clear();
  });
});

describe("v5.3 删除闭环反例", () => {
  it("归档后墓碑失败保持待续办与发送封锁，重试无需再次归档；清理失败不阻断保存", async () => {
    const hostKey = "retry-host", chatId = "retry-chat", draftKey = "retry-draft";
    const archive = vi.fn(async () => {});
    const purge = vi.fn<() => Promise<{ ok: true; skipped: boolean }>>(async () => { throw new Error("镜像清理失败"); });
    const save = vi.fn(async () => false);
    await blockChatSends(draftKey);
    await expect(archiveAndPersistDeletedChat({ hostKey, chatId, archive, purge, save })).rejects.toThrow("重试保存删除记录");
    expect(isChatDeletionPending(hostKey, chatId)).toBe(true);
    expect(isChatSendBlocked(draftKey)).toBe(true);
    expect(() => assertChatNotDeleted(hostKey, chatId)).toThrow("无法恢复或续聊");
    await expect(runChatSend(draftKey, async () => {}, "已删除")).rejects.toThrow("已删除");
    save.mockResolvedValue(true);
    await expect(archiveAndPersistDeletedChat({ hostKey, chatId, archive, purge, save })).rejects.toThrow("重试清理历史记录");
    expect(archive).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(2);
    expect(isChatDeletionPending(hostKey, chatId)).toBe(true);
    purge.mockResolvedValue({ ok: true, skipped: false });
    await archiveAndPersistDeletedChat({ hostKey, chatId, archive, purge, save });
    expect(archive).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(2);
    expect(isChatDeletionPending(hostKey, chatId)).toBe(false);
  });
  it("最新墓碑阻止历史恢复，不调用宿主 reload", async () => {
    const ref = vi.fn();
    const keys = [chatTitleKey("host", "deleted")];
    await expect(restoreArchivedAgent({ api: { agents: { ref } } as never, queryClient: { invalidateQueries: vi.fn() }, hostKey: "host", botId: "bot", chatId: "deleted", deletedChatKeys: () => keys })).rejects.toThrow("无法恢复或续聊");
    expect(ref).not.toHaveBeenCalled();
  });
  it("恢复过程中新增的墓碑也必须阻止后续刷新和恢复反馈", async () => {
    let keys: string[] = [];
    const reload = vi.fn(async () => {
      keys = [chatTitleKey("host-race", "deleted-race")];
      return { agent: { id: "deleted-race", archivedAt: null } };
    });
    const invalidateQueries = vi.fn();
    const refreshChat = vi.fn();
    await expect(restoreArchivedAgent({ api: { agents: { ref: () => ({ reload }) } } as never, queryClient: { invalidateQueries }, hostKey: "host-race", botId: "bot", chatId: "deleted-race", deletedChatKeys: () => keys, refreshChat })).rejects.toThrow("无法恢复或续聊");
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(refreshChat).not.toHaveBeenCalled();
  });
  it.each(["active", "archived", "delegation"])("%s 查询在响应返回时读取最新墓碑", async (kind) => {
    let finish!: (value: unknown) => void;
    let keys: string[] = [];
    const list = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const api = { agents: { list } } as never;
    const pending = kind === "active" ? listBotChats(api, "bot", undefined, "host", () => keys)
      : kind === "archived" ? listArchivedBotChats(api, "bot", undefined, "host", () => keys)
      : listChatDelegations(api, "bot", "parent", undefined, "host", () => keys);
    keys = [chatTitleKey("host", "deleted")];
    finish({ entries: [{ agent: { id: "deleted", archivedAt: kind === "archived" ? "now" : null, labels: {}, updatedAt: "2026-01-01" } }], pageInfo: { hasMore: false } });
    expect(await pending).toEqual([]);
  });
});
