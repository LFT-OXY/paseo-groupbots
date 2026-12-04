import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupRoomSchema, type GroupRoom } from "../shared/group-room";
import * as files from "../server/files";
import { GroupStore } from "../server/group-store";

let temporary: string;
let root: string;
let store: GroupStore;
const NOW = "2026-12-03T00:00:00.000Z";

function room(id = "room-one"): GroupRoom {
  return GroupRoomSchema.parse({ id, name: id, createdAt: NOW, updatedAt: NOW });
}

beforeEach(async () => {
  temporary = await mkdtemp(join(await realpath(tmpdir()), "paseo-group-store-"));
  root = join(temporary, "group-rooms");
  store = new GroupStore(root);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(temporary, { recursive: true, force: true });
});

describe("GroupStore", () => {
  it("creates the required files and returns detached snapshots", async () => {
    expect(await store.get("room-missing")).toBeNull();
    expect(await store.list()).toEqual([]);
    const created = await store.create(room());
    for (const name of ["room", "messages", "threads", "library"]) {
      expect((await lstat(join(root, "room-one", `${name}.json`))).isFile()).toBe(true);
    }
    created.room.name = "not persisted";
    const loaded = (await store.get("room-one"))!;
    expect(loaded.room.name).toBe("room-one");
    loaded.room.name = "also not persisted";
    expect((await store.get("room-one"))!.room.name).toBe("room-one");
    await expect(store.create(room())).rejects.toThrow("already exists");
    await expect(store.mutate("room-missing", () => {})).rejects.toThrow("not found");
  });

  it("serializes concurrent appends across store instances without losing messages", async () => {
    await store.create(room());
    const other = new GroupStore(root);
    const messages = await Promise.all(Array.from({ length: 40 }, (_, index) => {
      const current = index % 2 ? store : other;
      return current.mutate("room-one", async (snapshot) => {
        await Promise.resolve();
        return current.append(snapshot, { kind: "user", text: `message ${index}` });
      });
    }));
    expect(messages.map((message) => message.seq)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
    expect(new Set(messages.map((message) => message.id)).size).toBe(40);
    expect(messages.every((message) => message.roomId === "room-one" && Number.isFinite(Date.parse(message.createdAt)))).toBe(true);
    const reopened = new GroupStore(root);
    expect((await reopened.get("room-one"))!.messages).toEqual(messages);
    expect((await reopened.list())[0].lastMessagePreview).toBe("message 39");
  });

  it("allocates synchronous sequence numbers and respects optional message metadata", async () => {
    await store.create(room());
    await store.mutate("room-one", (snapshot) => {
      const first = store.append(snapshot, { kind: "bot", text: "first", id: "message-custom", createdAt: NOW, senderBotId: "bot-one", pending: true });
      const second = store.append(snapshot, { kind: "system", text: "second" });
      expect(first.seq).toBe(1);
      expect(second.seq).toBe(2);
      expect(snapshot.messages).toEqual([first, second]);
    });
    expect((await store.get("room-one"))!.messages[0]).toMatchObject({ id: "message-custom", createdAt: NOW, senderBotId: "bot-one", pending: true });
  });

  it("does not overwrite other rooms in the global index", async () => {
    await Promise.all(Array.from({ length: 8 }, (_, index) => store.create(room(`room-${index}`))));
    await Promise.all(Array.from({ length: 8 }, (_, index) => store.mutate(`room-${index}`, async (snapshot) => {
      snapshot.room.name = `updated ${index}`;
      store.append(snapshot, { kind: "user", text: `last ${index}` });
      await Promise.resolve();
    })));
    const summaries = await new GroupStore(root).list();
    expect(summaries).toHaveLength(8);
    for (let index = 0; index < 8; index++) {
      expect(summaries.find((entry) => entry.id === `room-${index}`)).toMatchObject({ name: `updated ${index}`, lastMessagePreview: `last ${index}` });
    }
    expect(JSON.parse(await readFile(join(root, "index.json"), "utf8"))).toHaveLength(8);
  });

  it("allows independent room callbacks while reads wait for their room mutation", async () => {
    await store.create(room());
    await store.create(room("room-two"));
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    const mutation = store.mutate("room-one", async (snapshot) => {
      snapshot.room.name = "committed";
      started();
      await held;
    });
    await entered;
    let readCompleted = false;
    const read = store.get("room-one").then((value) => { readCompleted = true; return value; });
    try {
      await store.mutate("room-two", (snapshot) => { snapshot.room.name = "independent"; });
      expect(readCompleted).toBe(false);
    } finally {
      release();
    }
    await mutation;
    expect((await read)!.room.name).toBe("committed");
  });

  it("persists all collections and filters archived summaries", async () => {
    await store.create(room());
    await store.create(room("room-archived"));
    await store.mutate("room-one", (snapshot) => {
      store.append(snapshot, { kind: "bot", text: "working", senderBotId: "bot-one", pending: true });
      snapshot.threads.push({ id: "thread-one", roomId: "room-one", requesterBotId: null, requesterAgentId: null, parentThreadId: null, batchId: null, relayRound: 0, targetBotId: "bot-one", agentId: "agent-one", title: "Research", brief: "Brief", artifactRefs: [], status: "running", summaryReply: "", error: null, stepCount: 0, steerGeneration: 0, sourceMessageId: null, createdAt: NOW, updatedAt: NOW, endedAt: null });
      snapshot.library.push({ id: "artifact-one", roomId: "room-one", kind: "doc", title: "Result", pathOrUrl: "", previewSnippet: "", authorBotId: "bot-one", sourceMessageId: null, sourceThreadId: "thread-one", createdAt: NOW });
    });
    await store.mutate("room-archived", (snapshot) => { snapshot.room.archivedAt = NOW; });
    const reopened = new GroupStore(root);
    const snapshot = (await reopened.get("room-one"))!;
    expect(snapshot.runningBotIds).toEqual(["bot-one"]);
    expect(snapshot.threads[0].id).toBe("thread-one");
    expect(snapshot.library[0].id).toBe("artifact-one");
    expect(await reopened.list()).toHaveLength(1);
    expect((await reopened.list())[0]).toMatchObject({ activeThreadCount: 1, libraryCount: 1 });
    expect(await reopened.list(true)).toHaveLength(2);
  });

  it("derives running bots from pending bot messages and clears them when pending ends", async () => {
    await store.create(room());
    await store.mutate("room-one", (snapshot) => {
      snapshot.runningBotIds = ["bot-stale"];
      store.append(snapshot, { kind: "bot", text: "first", senderBotId: "bot-one", pending: true });
      store.append(snapshot, { kind: "bot", text: "second", senderBotId: "bot-one", pending: true });
      store.append(snapshot, { kind: "user", text: "not a bot reply", senderBotId: "bot-two", pending: true });
      store.append(snapshot, { kind: "bot", text: "no sender", pending: true });
    });
    expect((await store.get("room-one"))!.runningBotIds).toEqual(["bot-one"]);
    await store.mutate("room-one", (snapshot) => { snapshot.messages[0].pending = false; });
    expect((await store.get("room-one"))!.runningBotIds).toEqual(["bot-one"]);
    await store.mutate("room-one", (snapshot) => {
      snapshot.messages[1].pending = false;
      snapshot.runningBotIds = ["bot-stale"];
    });
    expect((await new GroupStore(root).get("room-one"))!.runningBotIds).toEqual([]);
  });

  it("does not persist callback failures or invalid mutations", async () => {
    await store.create(room());
    await expect(store.mutate("room-one", (snapshot) => {
      store.append(snapshot, { kind: "user", text: "discarded" });
      throw new Error("callback failed");
    })).rejects.toThrow("callback failed");
    await expect(store.mutate("room-one", (snapshot) => { snapshot.room.id = "room-two"; })).rejects.toThrow("cannot change");
    await expect(store.mutate("room-one", (snapshot) => {
      store.append(snapshot, { kind: "user", text: "first" });
      store.append(snapshot, { kind: "user", text: "second" }).seq = 1;
    })).rejects.toThrow("sequence");
    expect((await store.get("room-one"))!.messages).toEqual([]);
    await store.mutate("room-one", (snapshot) => { store.append(snapshot, { kind: "user", text: "valid" }); });
    expect((await store.get("room-one"))!.messages[0].seq).toBe(1);
  });

  it.each(["room.json", "messages.json", "threads.json", "library.json", "index.json"])("recovers a partial commit failing at %s", async (failedFile) => {
    await store.create(room());
    await store.create(room("room-two"));
    const original = files.atomicWrite;
    let failed = false;
    vi.spyOn(files, "atomicWrite").mockImplementation(async (path, text) => {
      if (!failed && path.endsWith(`/${failedFile}`)) {
        failed = true;
        throw new Error("interrupted commit");
      }
      return original(path, text);
    });
    await expect(store.mutate("room-one", (snapshot) => {
      snapshot.room.name = "recovered";
      store.append(snapshot, { kind: "bot", text: "durable", senderBotId: "bot-one", pending: true });
    })).rejects.toThrow("interrupted commit");
    vi.restoreAllMocks();
    const reopened = new GroupStore(root);
    const summaries = await reopened.list();
    const snapshot = (await reopened.get("room-one"))!;
    expect(snapshot.room.name).toBe("recovered");
    expect(snapshot.messages[0].text).toBe("durable");
    expect(snapshot.runningBotIds).toEqual(["bot-one"]);
    expect(summaries).toHaveLength(2);
    expect(summaries.find((entry) => entry.id === "room-one")).toMatchObject({ name: "recovered", lastMessagePreview: "durable" });
    await expect(lstat(join(root, "room-one", "transaction.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("recovers creation interrupted before the index is published", async () => {
    await store.list();
    const original = files.atomicWrite;
    vi.spyOn(files, "atomicWrite").mockImplementation(async (path, text) => {
      if (path === join(root, "index.json")) throw new Error("index unavailable");
      return original(path, text);
    });
    await expect(store.create(room())).rejects.toThrow("index unavailable");
    vi.restoreAllMocks();
    expect((await new GroupStore(root).list()).map((entry) => entry.id)).toEqual(["room-one"]);
  });

  it("rebuilds a missing index without losing committed rooms", async () => {
    await store.create(room());
    await rm(join(root, "index.json"));
    expect((await new GroupStore(root).list())[0].id).toBe("room-one");
  });

  it.each(["index.json", "room-one/room.json", "room-one/messages.json", "room-one/threads.json", "room-one/library.json", "room-one/transaction.json"])("rejects corrupt %s instead of substituting empty data", async (file) => {
    await store.create(room());
    await writeFile(join(root, file), "{corrupt");
    await expect(new GroupStore(root).list()).rejects.toThrow();
  });

  it("rejects missing committed files and cross-room records", async () => {
    await store.create(room());
    await rm(join(root, "room-one", "messages.json"));
    await expect(new GroupStore(root).get("room-one")).rejects.toThrow("Missing group data");
    await writeFile(join(root, "room-one", "messages.json"), JSON.stringify([{ id: "message-one", roomId: "room-two", seq: 1, kind: "user", text: "wrong room", createdAt: NOW }]));
    await expect(new GroupStore(root).get("room-one")).rejects.toThrow("identity");
  });

  it.each(["../outside", "room-../outside", "/room-one", "room-one\\outside", "room-one\u0000", "ROOM-one", ""])("rejects unsafe room id %j", async (id) => {
    await expect(store.get(id)).rejects.toThrow();
    await expect(store.mutate(id, () => {})).rejects.toThrow();
    await expect(store.create({ ...room(), id })).rejects.toThrow();
  });

  it("rejects symlink roots and room directories", async () => {
    const outside = join(temporary, "outside");
    await mkdir(outside);
    await symlink(outside, root, "dir");
    await expect(store.list()).rejects.toThrow();
    await rm(root);
    await store.list();
    await symlink(outside, join(root, "room-one"), "dir");
    await expect(store.get("room-one")).rejects.toThrow();
    await expect(new GroupStore(root).list()).rejects.toThrow();
  });

  it.each(["index.json", "room-one/messages.json", "room-one/transaction.json"])("rejects symlink file %s without touching its target", async (file) => {
    await store.create(room());
    const target = join(temporary, "outside.json");
    await writeFile(target, "[]");
    await rm(join(root, file), { force: true });
    await symlink(target, join(root, file), "file");
    await expect(new GroupStore(root).list()).rejects.toThrow();
    expect(await readFile(target, "utf8")).toBe("[]");
  });
});

describe("GroupStore recovery boundaries", () => {
  it("rejects a symlink ancestor before creating files outside the root", async () => {
    const outside = join(temporary, "outside");
    await mkdir(outside);
    const alias = join(temporary, "alias");
    await symlink(outside, alias, "dir");
    await expect(new GroupStore(join(alias, "rooms")).list()).rejects.toThrow();
    await expect(lstat(join(outside, "rooms"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports an index pointing at lost room data", async () => {
    await store.create(room());
    await rm(join(root, "room-one"), { recursive: true });
    await expect(new GroupStore(root).list()).rejects.toThrow("missing room data");
  });

  it("preserves an unmarked empty directory left before the creation journal was committed", async () => {
    await mkdir(join(root, "room-one"), { recursive: true });
    expect(await store.list()).toEqual([]);
    expect((await lstat(join(root, "room-one"))).isDirectory()).toBe(true);
    await expect(store.create(room())).rejects.toThrow("already exists");
  });
});
