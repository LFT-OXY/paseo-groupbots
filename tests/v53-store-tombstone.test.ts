import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupRoomSchema } from "../shared/group-room";
import * as files from "../server/files";
import { GroupStore } from "../server/group-store";

let temporary: string;
let root: string;
let store: GroupStore;
const NOW = "2026-12-03T00:00:00.000Z";
const room = (id: string) => GroupRoomSchema.parse({ id, name: id, createdAt: NOW, updatedAt: NOW });

beforeEach(async () => {
  temporary = await mkdtemp(join(await realpath(tmpdir()), "paseo-store-tombstone-"));
  root = join(temporary, "group-rooms");
  store = new GroupStore(root);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(temporary, { recursive: true, force: true });
});

describe("v5.3 群存储删除墓碑", () => {
  it("缺失群查询无标记，标记失败且不创建目录", async () => {
    expect(await store.isDeleting("room-missing")).toBe(false);
    await expect(store.markDeleting("room-missing")).rejects.toThrow("not found");
    await expect(lstat(join(root, "room-missing"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(store.isDeleting("../outside")).rejects.toThrow();
    await expect(store.markDeleting("../outside")).rejects.toThrow();
  });

  it("旧索引不会误删未索引的新群及其已提交消息", async () => {
    await store.create(room("room-old"));
    const oldIndex = await readFile(join(root, "index.json"), "utf8");
    await store.create(room("room-new"));
    await store.mutate("room-new", snapshot => {
      store.append(snapshot, { kind: "user", text: "新群必须保留的消息" });
      store.append(snapshot, { kind: "bot", text: "已提交回复", senderBotId: "bot-one" });
    });
    const expected = await store.get("room-new");
    await writeFile(join(root, "index.json"), oldIndex);

    const reopened = new GroupStore(root);
    expect((await reopened.list(true)).map(entry => entry.id).sort()).toEqual(["room-new", "room-old"]);
    expect(await reopened.get("room-new")).toEqual(expected);
    expect(JSON.parse(await readFile(join(root, "room-new", "messages.json"), "utf8"))).toEqual(expected!.messages);
    expect(await reopened.isDeleting("room-new")).toBe(false);
  });

  it.each([false, true])("无标记的空目录在已有索引=%s 时也不删除", async indexed => {
    if (indexed) await store.list();
    await mkdir(join(root, "room-empty"), { recursive: true });
    expect(await new GroupStore(root).list(true)).toEqual([]);
    expect((await lstat(join(root, "room-empty"))).isDirectory()).toBe(true);
  });

  it("仅 removing 且已去索引的残留续删，不让事务日志复活群", async () => {
    await store.create(room("room-deleted"));
    await store.create(room("room-kept"));
    const staleSnapshot = await store.get("room-deleted");
    await store.markDeleting("room-deleted");
    await writeFile(join(root, "room-deleted", "transaction.json"), JSON.stringify(staleSnapshot));
    await writeFile(join(root, ".deleting", "room-deleted.json"), JSON.stringify({ phase: "removing", agentIds: [], updatedAt: NOW }));
    const entries = JSON.parse(await readFile(join(root, "index.json"), "utf8")) as { id: string }[];
    await writeFile(join(root, "index.json"), JSON.stringify(entries.filter(entry => entry.id !== "room-deleted")));

    const reopened = new GroupStore(root);
    // 仅查询标记不触发恢复，也不提前清理目录。
    expect(await reopened.isDeleting("room-deleted")).toBe(true);
    expect((await lstat(join(root, "room-deleted"))).isDirectory()).toBe(true);
    expect((await reopened.list(true)).map(entry => entry.id)).toEqual(["room-kept"]);
    await expect(lstat(join(root, "room-deleted"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await reopened.isDeleting("room-deleted")).toBe(false);
    expect(await reopened.get("room-deleted")).toBeNull();
  });

  it("标记阶段保留索引与可读快照，重启后冻结写入但可重复标记并续删", async () => {
    await store.create(room("room-one"));
    await store.mutate("room-one", snapshot => { store.append(snapshot, { kind: "user", text: "待归档内容" }); });
    const before = await store.get("room-one");
    const indexBefore = await readFile(join(root, "index.json"), "utf8");
    await store.markDeleting("room-one");
    expect(await readFile(join(root, "index.json"), "utf8")).toBe(indexBefore);

    const reopened = new GroupStore(root);
    expect(await reopened.isDeleting("room-one")).toBe(true);
    expect(await reopened.get("room-one")).toEqual(before);
    expect((await reopened.list(true)).map(entry => entry.id)).toEqual(["room-one"]);
    const callback = vi.fn();
    await expect(reopened.mutate("room-one", callback)).rejects.toThrow("being deleted");
    expect(callback).not.toHaveBeenCalled();
    await reopened.markDeleting("room-one");
    await reopened.markRemoving("room-one", []);
    expect(await reopened.delete("room-one")).toBe(true);
    expect(await reopened.delete("room-one")).toBe(false);
    expect(await reopened.isDeleting("room-one")).toBe(false);
    expect(await reopened.list(true)).toEqual([]);
  });

  it("delete 先持久化标记，再原子去索引，最后删除目录", async () => {
    await store.create(room("room-one"));
    const indexBefore = await readFile(join(root, "index.json"), "utf8");
    const writes: string[] = [];
    const original = files.atomicWrite;
    vi.spyOn(files, "atomicWrite").mockImplementation(async (path, text) => {
      writes.push(path);
      if (path === join(root, "index.json")) {
        expect(JSON.parse(await readFile(join(root, ".deleting", "room-one.json"), "utf8"))).toMatchObject({ phase: "removing", agentIds: [] });
        expect(await readFile(path, "utf8")).toBe(indexBefore);
        expect((await lstat(join(root, "room-one"))).isDirectory()).toBe(true);
        expect(JSON.parse(text)).toEqual([]);
      }
      return original(path, text);
    });

    expect(await store.delete("room-one")).toBe(true);
    expect(writes).toEqual([join(root, ".deleting", "room-one.json"), join(root, "index.json")]);
    await expect(lstat(join(root, "room-one"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("标记写入失败时不去索引或删除数据", async () => {
    await store.create(room("room-one"));
    const before = await store.get("room-one");
    const original = files.atomicWrite;
    vi.spyOn(files, "atomicWrite").mockImplementation(async (path, text) => {
      if (path === join(root, ".deleting", "room-one.json")) throw new Error("标记写入失败");
      return original(path, text);
    });

    await expect(store.delete("room-one")).rejects.toThrow("标记写入失败");
    expect(await store.isDeleting("room-one")).toBe(false);
    expect(await store.get("room-one")).toEqual(before);
    expect((await store.list(true)).map(entry => entry.id)).toEqual(["room-one"]);
  });

  it("归档已确认后去索引失败，重启依据 removing 继续清理", async () => {
    await store.create(room("room-one"));
    const original = files.atomicWrite;
    const writing = vi.spyOn(files, "atomicWrite").mockImplementation(async (path, text) => {
      if (path === join(root, "index.json")) throw new Error("索引写入失败");
      return original(path, text);
    });
    await expect(store.delete("room-one")).rejects.toThrow("索引写入失败");
    writing.mockRestore();

    const reopened = new GroupStore(root);
    expect(await reopened.isDeleting("room-one")).toBe(true);
    expect(await reopened.get("room-one")).toBeNull();
    expect(await reopened.list(true)).toEqual([]);
    expect(await reopened.isDeleting("room-one")).toBe(false);
    expect(await reopened.delete("room-one")).toBe(false);
  });

  it("markDeleting 等待同群修改提交，随后排队的修改不进入回调", async () => {
    await store.create(room("room-one"));
    const other = new GroupStore(root);
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const first = store.mutate("room-one", async snapshot => {
      store.append(snapshot, { kind: "user", text: "标记前提交" });
      entered();
      await held;
    });
    await started;
    const marking = other.markDeleting("room-one");
    const callback = vi.fn();
    const rejected = expect(store.mutate("room-one", callback)).rejects.toThrow("being deleted");
    release();
    await first;
    await marking;
    await rejected;
    expect(callback).not.toHaveBeenCalled();
    expect((await store.get("room-one"))!.messages.map(message => message.text)).toEqual(["标记前提交"]);
  });

  it("回调期间出现磁盘标记时也拒绝提交", async () => {
    await store.create(room("room-one"));
    await expect(store.mutate("room-one", async snapshot => {
      store.append(snapshot, { kind: "user", text: "不可提交" });
      await writeFile(join(root, "room-one", ".deleting"), "true");
    })).rejects.toThrow("being deleted");
    expect((await store.get("room-one"))!.messages).toEqual([]);
  });
});
