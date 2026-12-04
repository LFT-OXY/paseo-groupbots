import { describe, expect, it } from "vitest";
import { DeviceStore } from "../client/device-store";
import { bindViewMemoryStorage, clearDirectViewMemory, clearGroupViewMemory, getGroupDrawer, getLastActiveView, parseViewMemory, resolveLastActiveView, setGroupDrawer, setLastActiveView } from "../client/lib/view-memory";

describe("v5.3 视图记忆", () => {
  it("冷加载的其他宿主记忆仍先于旧草稿淘汰", async () => {
    const store = new DeviceStore();
    const drafts = Object.fromEntries(Array.from({ length: 99 }, (_, i) => [`draft-${i}`, { value: `草稿-${i}`, updatedAt: i }]));
    const memoryKey = "@paseo-bots:view-memory:other-host:groupDrawerStates";
    let saved: { items: Record<string, { value: string; updatedAt: number }> } = { items: { ...drafts, [memoryKey]: { value: '{"room":"members"}', updatedAt: 1000 } } };
    store.update({ status: "ready", revision: "cold-full", values: saved, save: async (next) => { saved = next; return true; }, reload: async () => {} });
    await store.writeItem("draft-new", "新草稿");
    expect(saved.items[memoryKey]).toBeUndefined();
    for (const [key, value] of Object.entries(drafts)) expect(saved.items[key]).toEqual(value);
    expect(saved.items["draft-new"]?.value).toBe("新草稿");
  });
  it("存储已有 100 条草稿时丢弃低优先级持久化，不驱逐任何草稿", async () => {
    const store = new DeviceStore();
    const drafts = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`draft-${i}`, { value: `草稿-${i}`, updatedAt: i }]));
    let saved = { items: drafts };
    store.update({ status: "ready", revision: "full", values: saved, save: async (next) => { saved = next; return true; }, reload: async () => {} });
    await bindViewMemoryStorage("full", store);
    setGroupDrawer("full", "room", "threads");
    setLastActiveView("full", { kind: "group", roomId: "room" });
    await store.flush();
    expect(saved.items).toEqual(drafts);
    expect(getGroupDrawer("full", "room")).toBe("threads");
    await store.flush();
    expect(saved.items).toEqual(drafts);
  });
  it("超过 99 个群仍只占一个抽屉条目，LRU 最多 60 项且不淘汰私聊草稿", async () => {
    const store = new DeviceStore();
    let revision = 0;
    let values = { items: { privateDrafts: { value: "未发送的重要草稿", updatedAt: 0 } } };
    const publish = () => store.update({ status: "ready", revision: String(revision), values, save: async (next) => {
      values = next as typeof values;
      revision++;
      publish();
      return true;
    }, reload: async () => {} });
    publish();
    await bindViewMemoryStorage("quota", store);
    for (let i = 0; i < 125; i++) {
      setGroupDrawer("quota", `room-${i}`, "members");
      await store.flush();
    }
    expect(store.readItemSync("privateDrafts")).toBe("未发送的重要草稿");
    expect(Object.keys(values.items)).toHaveLength(2);
    const drawers = JSON.parse(store.readItemSync("@paseo-bots:view-memory:quota:groupDrawerStates")!);
    expect(Object.keys(drawers)).toHaveLength(60);
    expect(drawers["room-0"]).toBeUndefined();
    expect(getGroupDrawer("quota", "room-65")).toBe("members");
    setGroupDrawer("quota", "room-125", "threads");
    expect(getGroupDrawer("quota", "room-66")).toBeNull();
    expect(getGroupDrawer("quota", "room-65")).toBe("members");
    await store.flush();
  });
  it("按宿主隔离抽屉和最后会话，并清理删除目标", async () => {
    const store = new DeviceStore();
    store.update({ status: "ready", revision: "1", values: { items: {} }, save: async () => true, reload: async () => {} });
    await bindViewMemoryStorage("memory-a", store);
    setGroupDrawer("memory-a", "room", "threads");
    setLastActiveView("memory-a", { kind: "group", roomId: "room" });
    expect(getGroupDrawer("memory-a", "room")).toBe("threads");
    expect(getGroupDrawer("memory-b", "room")).toBeNull();
    expect(JSON.parse(store.readItemSync("@paseo-bots:view-memory:memory-a:groupDrawerStates")!)).toEqual({ room: "threads" });
    clearGroupViewMemory("memory-a", "room");
    expect(getGroupDrawer("memory-a", "room")).toBeNull();
    expect(getLastActiveView("memory-a")).toBeNull();
    setLastActiveView("memory-a", { kind: "direct", botId: "bot", chatId: "chat" });
    clearDirectViewMemory("memory-a", "bot", "different");
    expect(getLastActiveView("memory-a")?.kind).toBe("direct");
    clearDirectViewMemory("memory-a", "bot", "chat");
    expect(getLastActiveView("memory-a")).toBeNull();
  });
  it("冷加载时选择会话不覆盖其他群的抽屉，字段写入互不覆盖", async () => {
    const items = new Map<string, string>([["@paseo-bots:view-memory:cold:groupDrawerStates", '{"room":"threads"}']]);
    let finish!: (value: string | null) => void;
    let ready = false;
    const storage = {
      readItem: () => new Promise<string | null>((resolve) => { finish = resolve; }),
      readItemSync: (key: string) => ready ? items.get(key) ?? null : null,
      writeItem: async (key: string, value: string) => { items.set(key, value); },
      subscribe: () => () => {},
    };
    const loading = bindViewMemoryStorage("cold", storage);
    setLastActiveView("cold", { kind: "direct", botId: "bot", chatId: "chat" });
    ready = true;
    finish(null);
    await loading;
    expect(getGroupDrawer("cold", "room")).toBe("threads");
    expect(getLastActiveView("cold")?.kind).toBe("direct");
    setGroupDrawer("cold", "other", "members");
    expect(JSON.parse(items.get("@paseo-bots:view-memory:cold:groupDrawerStates")!)).toEqual({ room: "threads", other: "members" });
    expect(items.get("@paseo-bots:view-memory:cold:last")).toContain('"direct"');
  });

  it("持久化恢复并拒绝非法或已删除目标", async () => {
    const store = new DeviceStore();
    store.update({ status: "ready", revision: "1", values: { items: {
      "@paseo-bots:view-memory:hydrated:groupDrawerStates": { value: JSON.stringify({ room: "library" }), updatedAt: 1 },
      "@paseo-bots:view-memory:hydrated:last": { value: JSON.stringify({ kind: "direct", botId: "bot", chatId: "chat" }), updatedAt: 1 },
    } }, save: async () => true, reload: async () => {} });
    await bindViewMemoryStorage("hydrated", store);
    expect(getGroupDrawer("hydrated", "room")).toBe("library");
    const input = { roomIds: ["room"], botIds: ["bot"], streamMode: true };
    expect(resolveLastActiveView(getLastActiveView("hydrated"), input)?.kind).toBe("direct");
    expect(resolveLastActiveView(getLastActiveView("hydrated"), { ...input, isDeleted: () => true })).toBeNull();
    expect(resolveLastActiveView({ kind: "group", roomId: "gone" }, input)).toBeNull();
    expect(resolveLastActiveView({ kind: "direct", botId: "gone", chatId: null }, input)).toBeNull();
    expect(resolveLastActiveView({ kind: "group", roomId: "room" }, { ...input, streamMode: false })).toBeNull();
    expect(parseViewMemory("{broken").lastActiveView).toBeNull();
    expect(parseViewMemory('{"drawers":{"x":"invalid"},"lastActiveView":{"kind":"direct","botId":3}}').lastActiveView).toBeNull();
  });
});
