import * as fs from "node:fs/promises";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GroupRoomSchema } from "../shared/group-room";
import { GroupStore } from "../server/group-store";
import * as files from "../server/files";

vi.mock("node:fs/promises", async original => ({ ...await original<typeof fs>() }));

let root: string;
let store: GroupStore;
const now = "2026-12-03T00:00:00.000Z";
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "r3-group-store-"));
  store = new GroupStore(root);
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });
const create = (id: string) => store.create(GroupRoomSchema.parse({ id, name: id, createdAt: now, updatedAt: now }));
const marker = (id: string) => join(root, ".deleting", `${id}.json`);

it("最新归档清单包含并发补入的 Agent，未确认不得删除", async () => {
  await create("room-late");
  await store.markDeleting("room-late", ["first"]);
  const other = new GroupStore(root);
  await other.markDeleting("room-late", ["late"]);
  expect(await store.markRemoving("room-late", ["first"])).toEqual(["late"]);
  await expect(store.delete("room-late")).rejects.toThrow("archiv");
  expect(JSON.parse(await readFile(marker("room-late"), "utf8")).phase).toBe("archiving");
  expect(await store.markRemoving("room-late", ["first", "late"])).toEqual([]);
  expect(await store.delete("room-late")).toBe(true);
});

it.each([".deleting.json", ".deleting"])("迁移旧标记 %s 到外部清单", async legacy => {
  await create("room-legacy");
  await writeFile(join(root, "room-legacy", legacy), legacy.endsWith("json") ? JSON.stringify({ phase: "archiving", agentIds: ["old"], updatedAt: now }) : "true");
  await store.markDeleting("room-legacy", ["new"]);
  expect(JSON.parse(await readFile(marker("room-legacy"), "utf8")).agentIds).toEqual(legacy.endsWith("json") ? ["old", "new"] : ["new"]);
});

it("部分删除后外部 removing 隔离残损正文，清理失败不阻塞健康群", async () => {
  await create("room-broken");
  await create("room-healthy");
  await store.markDeleting("room-broken", ["agent"]);
  await store.markRemoving("room-broken", ["agent"]);
  await rm(join(root, "room-broken", "messages.json"));
  const original = files.ensureRealDirectory;
  vi.spyOn(files, "ensureRealDirectory").mockImplementation(async (base, path) => {
    if (path === join(root, "room-broken")) throw new Error("清理受阻");
    return original(base, path);
  });
  const reopened = new GroupStore(root);
  expect((await reopened.list()).map(entry => entry.id)).toEqual(["room-healthy"]);
  expect(await reopened.get("room-broken")).toBeNull();
  expect(await reopened.isDeleting("room-broken")).toBe(true);
  expect(JSON.parse(await readFile(marker("room-broken"), "utf8")).phase).toBe("removing");
});

it("目录已消失但外部标记仍在时可恢复收尾", async () => {
  await mkdir(join(root, ".deleting"));
  await writeFile(marker("room-gone"), JSON.stringify({ phase: "removing", agentIds: [], updatedAt: now }));
  expect(await store.isDeleting("room-gone")).toBe(true);
  expect(await store.list()).toEqual([]);
  expect(await store.isDeleting("room-gone")).toBe(false);
});

it("rm 部分删除后抛错仍保留外部证明，重启不读取破损正文", async () => {
  await create("room-partial");
  await store.markDeleting("room-partial", ["agent"]);
  await store.markRemoving("room-partial", ["agent"]);
  const original = fs.rm;
  const removing = vi.spyOn(fs, "rm").mockImplementation(async (path, options) => {
    if (path === join(root, "room-partial")) {
      await original(join(root, "room-partial", "room.json"));
      throw new Error("部分删除失败");
    }
    return original(path, options);
  });
  await expect(store.delete("room-partial")).rejects.toThrow("部分删除失败");
  expect(JSON.parse(await readFile(marker("room-partial"), "utf8")).phase).toBe("removing");
  removing.mockRestore();
  expect(await new GroupStore(root).get("room-partial")).toBeNull();
  expect(await store.isDeleting("room-partial")).toBe(false);
});

it("确认 removing 后新清单重新冻结，旧确认不能授权 delete", async () => {
  await create("room-race");
  await store.markDeleting("room-race", ["first"]);
  await store.markRemoving("room-race", ["first"]);
  await new GroupStore(root).markDeleting("room-race", ["late"]);
  await expect(store.delete("room-race")).rejects.toThrow("archiv");
  expect(await store.markRemoving("room-race", ["first"])).toEqual(["late"]);
});
