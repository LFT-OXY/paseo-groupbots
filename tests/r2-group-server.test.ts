import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type * as Fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { GroupOrchestrator } from "../server/group-orchestrator";
import { GroupStore } from "../server/group-store";
import * as files from "../server/files";
import * as model from "../server/session-model";
import { BOT_LABEL } from "../shared/bot";
import { ROOM_ID_LABEL, ROOM_ROLE_LABEL } from "../shared/group-room";
import { fakeHost, makeBot, NOW } from "./helpers";

const fault = vi.hoisted(() => ({ removePath: "", partial: false, onBeforeThrow: null as null | (() => Promise<void>) }));
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof Fs>();
  return {
    ...fs,
    rm: async (path: Parameters<typeof fs.rm>[0], options: Parameters<typeof fs.rm>[1]) => {
      if (path === fault.removePath) {
        if (fault.partial) {
          await fs.rm(join(String(path), ".deleting.json"), { force: true });
          await fs.rm(join(String(path), "messages.json"), { force: true });
        }
        if (fault.onBeforeThrow) await fault.onBeforeThrow();
        throw Object.assign(new Error("群目录清理失败"), { code: "EACCES" });
      }
      return fs.rm(path, options);
    },
  };
});

const BOT = "bot-author";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  fault.removePath = "";
  fault.partial = false;
  fault.onBeforeThrow = null;
  try { for (const close of cleanup.splice(0).reverse()) await close(); }
  finally { vi.restoreAllMocks(); }
});

function gate() {
  // ES2023 尚不支持 Promise.withResolvers。
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

type Agent = { id: string; provider: string; status: "idle" | "running"; archivedAt: string | null; labels: Record<string, string>; pendingPermissions: never[] };
type Row = { turnId: string; item: { type: "user_message" | "assistant_message"; text: string } };
type Page = { entries: Row[]; hasOlder: boolean; error: null };
type Handle = {
  refresh: Mock<() => Promise<{ agent: Agent } | null>>;
  reload: Mock<() => Promise<void>>;
  archive: Mock<() => Promise<void>>;
  send: Mock<(prompt: string) => Promise<void>>;
  timeline: { refetch: Mock<() => Promise<Page>> };
};
const page = (entries: Row[]): Page => ({ entries, hasOlder: false, error: null });

async function fixture() {
  const temporary = await mkdtemp(join(await realpath(tmpdir()), "groups-r2-"));
  cleanup.push(() => rm(temporary, { recursive: true, force: true }));
  const root = join(temporary, "group-rooms");
  const store = new GroupStore(root);
  const host = fakeHost([makeBot({ id: BOT, name: "主笔" }), makeBot({ id: "bot-chair", name: "协调员" })]);
  const agents = new Map<string, Agent>();
  const handles = new Map<string, Handle>();
  function ref(id: string) {
    let handle = handles.get(id);
    if (!handle) {
      handle = {
        refresh: vi.fn(async () => agents.has(id) ? { agent: structuredClone(agents.get(id)!) } : null),
        reload: vi.fn(async () => { agents.get(id)!.status = "idle"; }),
        archive: vi.fn(async () => { agents.get(id)!.archivedAt = NOW; }),
        send: vi.fn(async (_prompt: string) => { agents.get(id)!.status = "running"; }),
        timeline: { refetch: vi.fn(async () => page([])) },
      };
      handles.set(id, handle);
    }
    return handle;
  }
  host.attach({ agents: { ref, list: vi.fn(async () => ({ entries: [] })) } } as never);
  function service(disk = store) {
    const orchestrator = new GroupOrchestrator(host, {} as never, disk, { pendingIds: async () => [] }, {} as never);
    cleanup.push(() => orchestrator.stop());
    return orchestrator;
  }
  const orchestrator = service();
  async function room(name: string, primaryBotId = BOT) {
    return (await orchestrator.create({ name, primaryBotId, memberBotIds: [BOT, "bot-chair"] })).snapshot.room.id;
  }
  function add(roomId: string, id: string, provider = "claude") {
    agents.set(id, { id, provider, status: "idle", archivedAt: null, pendingPermissions: [],
      labels: { [BOT_LABEL]: BOT, [ROOM_ID_LABEL]: roomId, [ROOM_ROLE_LABEL]: "main" } });
  }
  async function seed(roomId: string, id: string) {
    add(roomId, id);
    await store.mutate(roomId, snapshot => { snapshot.room.members.find(member => member.botId === BOT)!.agentId = id; });
  }
  const marker = (roomId: string) => join(root, ".deleting", `${roomId}.json`);
  return { root, store, orchestrator, service, room, agents, ref, add, seed, marker };
}

describe("R2 群删除事务与正文乱序", () => {
  it("R2-G1：旧索引不能把待归档的新群当成已完成删除", async () => {
    const f = await fixture();
    const survivor = await f.room("保留群");
    const index = join(f.root, "index.json");
    const oldIndex = await readFile(index);
    const roomId = await f.room("待重试群");
    await f.seed(roomId, "live");
    await f.store.mutate(roomId, snapshot => { f.store.append(snapshot, { kind: "user", text: "归档前不得丢失" }); });
    const messages = await readFile(join(f.root, roomId, "messages.json"));
    f.ref("live").archive.mockRejectedValueOnce(new Error("临时归档失败"));
    await expect(f.orchestrator.deleteRoom(roomId)).rejects.toThrow("临时归档失败");
    expect(JSON.parse(await readFile(f.marker(roomId), "utf8"))).toEqual({ phase: "archiving", agentIds: ["live"], updatedAt: expect.any(String) });
    await writeFile(index, oldIndex);
    const disk = new GroupStore(f.root);
    await disk.list(true);
    expect(await readFile(join(f.root, roomId, "messages.json"))).toEqual(messages);
    expect(f.agents.get("live")!.archivedAt).toBeNull();
    await f.service(disk).deleteRoom(roomId);
    expect(f.agents.get("live")!.archivedAt).toBe(NOW);
    expect(await disk.get(roomId)).toBeNull();
    expect((await disk.list(true)).map(room => room.id)).toEqual([survivor]);
  });

  it("R2-G1：旧空标记仅冻结群，不证明已归档；重试仍使用快照中的 Agent", async () => {
    const f = await fixture();
    const roomId = await f.room("旧格式");
    await f.seed(roomId, "legacy");
    await writeFile(join(f.root, roomId, ".deleting"), "");
    await writeFile(join(f.root, "index.json"), "[]");
    const disk = new GroupStore(f.root);
    await disk.list(true);
    expect(await disk.get(roomId)).not.toBeNull();
    await expect(disk.mutate(roomId, () => {})).rejects.toThrow("being deleted");
    await f.service(disk).deleteRoom(roomId);
    expect(f.ref("legacy").archive).toHaveBeenCalledTimes(1);
  });

  it("R2-G1：归档清单原子落盘先于外部归档，全部确认后才进入 removing", async () => {
    const f = await fixture();
    const roomId = await f.room("分阶段");
    await f.seed(roomId, "main");
    f.add(roomId, "retired");
    await f.store.mutate(roomId, snapshot => { snapshot.room.meta = { groupRuntime: { retiredAgentIds: ["retired"] } }; });
    const archive = f.ref("main").archive.getMockImplementation()!;
    f.ref("main").archive.mockImplementation(async () => {
      expect(JSON.parse(await readFile(f.marker(roomId), "utf8"))).toMatchObject({ phase: "archiving", agentIds: ["main", "retired"] });
      await archive();
    });
    const original = files.atomicWrite;
    vi.spyOn(files, "atomicWrite").mockImplementation(async (path, text) => {
      if (path === join(f.root, "index.json") && !JSON.parse(text).some((room: { id: string }) => room.id === roomId)) {
        expect(JSON.parse(await readFile(f.marker(roomId), "utf8"))).toMatchObject({ phase: "removing", agentIds: ["main", "retired"] });
        expect([...f.agents.values()].every(agent => agent.archivedAt !== null)).toBe(true);
      }
      return original(path, text);
    });
    await f.orchestrator.deleteRoom(roomId);
  });

  it.each([
    Object.assign(new Error("upstream endpoint not found"), { code: "UNAVAILABLE" }),
    Object.assign(new Error("endpoint not found"), { code: "not_found" }),
    Object.assign(new Error("agent not found"), { code: "UNAVAILABLE" }),
    new Error("upstream endpoint already archived"),
  ])("R2-G2：不把路由或传输错误吞成归档成功：%s", async error => {
    const f = await fixture();
    const roomId = await f.room("保留重试");
    await f.seed(roomId, "live");
    f.ref("live").archive.mockRejectedValueOnce(error);
    await expect(f.orchestrator.deleteRoom(roomId)).rejects.toBe(error);
    expect(await f.store.get(roomId)).not.toBeNull();
    expect(JSON.parse(await readFile(f.marker(roomId), "utf8"))).toMatchObject({ phase: "archiving", agentIds: ["live"] });
    await f.service(new GroupStore(f.root)).deleteRoom(roomId);
    expect(f.agents.get("live")!.archivedAt).toBe(NOW);
  });

  it.each(["agent_not_found", "agent_already_archived"])("R2-G2：明确的 Agent 终态代码 %s 可完成删除", async code => {
    const f = await fixture();
    const roomId = await f.room("明确终态");
    await f.seed(roomId, "gone");
    f.ref("gone").refresh.mockRejectedValueOnce(Object.assign(new Error("宿主已确认终态"), { code }));
    await f.orchestrator.deleteRoom(roomId);
    expect(await f.store.get(roomId)).toBeNull();
  });

  it("R2-G3：延迟返回的 Fork 与移除成员串行，重启删群不漏新旧 Agent", async () => {
    const f = await fixture();
    const roomId = await f.room("成员交错", "bot-chair");
    await f.seed(roomId, "origin");
    const created = gate(), release = gate();
    vi.spyOn(model, "forkChatWithModel").mockImplementationOnce(async () => {
      f.add(roomId, "fork", "codex");
      created.open();
      await release.wait;
      return { agentId: "fork", title: "fork", itemCount: 1 };
    });
    const changing = f.orchestrator.setMemberModel({ roomId, botId: BOT, modelOverride: { provider: "codex" } });
    await created.wait;
    const removing = f.orchestrator.removeMember({ roomId, botId: BOT });
    release.open();
    await changing;
    await removing;
    expect((await f.store.get(roomId))!.room.members.map(member => member.botId)).toEqual(["bot-chair"]);
    await f.service(new GroupStore(f.root)).deleteRoom(roomId);
    expect([...f.agents.values()].every(agent => agent.archivedAt !== null)).toBe(true);
  });

  it("R2-G3：成员在外部创建期间已消失时，新 ID 仍持久登记供重启清理", async () => {
    const f = await fixture();
    const roomId = await f.room("创建后核实", "bot-chair");
    await f.seed(roomId, "origin");
    const created = gate(), release = gate();
    vi.spyOn(model, "forkChatWithModel").mockImplementationOnce(async () => {
      f.add(roomId, "orphan", "codex");
      created.open();
      await release.wait;
      return { agentId: "orphan", title: "orphan", itemCount: 1 };
    });
    const changing = f.orchestrator.setMemberModel({ roomId, botId: BOT, modelOverride: { provider: "codex" } });
    const rejected = expect(changing).rejects.toThrow("成员不在本群");
    await created.wait;
    await f.store.mutate(roomId, snapshot => {
      snapshot.room.members = snapshot.room.members.filter(member => member.botId !== BOT);
      snapshot.room.meta = { groupRuntime: { retiredAgentIds: ["origin"] } };
    });
    release.open();
    await rejected;
    await f.service(new GroupStore(f.root)).deleteRoom(roomId);
    expect([...f.agents.values()].every(agent => agent.archivedAt !== null)).toBe(true);
  });

  it("R2-G3：删除等待换模与排队移除，不死锁且登记晚到的新 ID", async () => {
    const f = await fixture();
    const roomId = await f.room("删除等待", "bot-chair");
    await f.seed(roomId, "origin");
    const created = gate(), release = gate();
    vi.spyOn(model, "forkChatWithModel").mockImplementationOnce(async () => {
      f.add(roomId, "late", "codex");
      created.open();
      await release.wait;
      return { agentId: "late", title: "late", itemCount: 1 };
    });
    const changing = f.orchestrator.setMemberModel({ roomId, botId: BOT, modelOverride: { provider: "codex" } });
    await created.wait;
    const removal = expect(f.orchestrator.removeMember({ roomId, botId: BOT })).rejects.toThrow("正在删除");
    const deleting = f.orchestrator.deleteRoom(roomId);
    release.open();
    await changing;
    await removal;
    await deleting;
    expect([...f.agents.values()].every(agent => agent.archivedAt !== null)).toBe(true);
    expect(await f.store.get(roomId)).toBeNull();
  });

  it("R2-G3：群在创建期间冻结且补偿归档失败，新 ID 必须加入持久清单", async () => {
    const f = await fixture();
    const roomId = await f.room("补偿重试");
    await f.seed(roomId, "origin");
    const created = gate(), release = gate();
    vi.spyOn(model, "forkChatWithModel").mockImplementationOnce(async () => {
      f.add(roomId, "unbound", "codex");
      created.open();
      await release.wait;
      return { agentId: "unbound", title: "unbound", itemCount: 1 };
    });
    const changing = f.orchestrator.setMemberModel({ roomId, botId: BOT, modelOverride: { provider: "codex" } });
    const failed = expect(changing).rejects.toThrow("补偿归档失败");
    await created.wait;
    await f.store.markDeleting(roomId, ["origin"]);
    f.ref("unbound").archive.mockRejectedValueOnce(new Error("补偿归档失败"));
    release.open();
    await failed;
    expect(JSON.parse(await readFile(f.marker(roomId), "utf8"))).toMatchObject({ phase: "archiving", agentIds: ["origin", "unbound"] });
    await f.service(new GroupStore(f.root)).deleteRoom(roomId);
    expect([...f.agents.values()].every(agent => agent.archivedAt !== null)).toBe(true);
  });

  it("R2-G1：removing 新增归档责任后必须回到 archiving，不能沿用旧确认", async () => {
    const f = await fixture();
    const roomId = await f.room("晚到责任");
    await f.seed(roomId, "late");
    await writeFile(join(f.root, roomId, ".deleting.json"), JSON.stringify({ phase: "removing", agentIds: [], updatedAt: NOW }));
    await f.store.markDeleting(roomId, ["late"]);
    const disk = new GroupStore(f.root);
    await disk.list(true);
    expect(await disk.get(roomId)).not.toBeNull();
    expect(JSON.parse(await readFile(f.marker(roomId), "utf8"))).toMatchObject({ phase: "archiving", agentIds: ["late"] });
    await f.service(disk).deleteRoom(roomId);
    expect(f.ref("late").archive).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("R2/R3-G4：removing 部分清理=%s 持续 EACCES 不妨碍健康群派发", async partial => {
    const f = await fixture();
    const blocked = await f.room("清理受阻");
    const healthy = await f.room("健康群");
    await f.seed(healthy, "healthy-agent");
    fault.partial = partial;
    fault.removePath = join(f.root, blocked);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(f.orchestrator.deleteRoom(blocked)).rejects.toMatchObject({ code: "EACCES" });
    expect(JSON.parse(await readFile(f.marker(blocked), "utf8"))).toMatchObject({ phase: "removing" });
    const disk = new GroupStore(f.root);
    const service = f.service(disk);
    await service.send({ roomId: healthy, text: "不被别群阻断" });
    await service.idle();
    expect((await disk.get(healthy))!.messages.some(message => message.text === "不被别群阻断")).toBe(true);
    expect(f.ref("healthy-agent").send).toHaveBeenCalledTimes(1);
    expect((await disk.list(true)).map(room => room.id)).toEqual([healthy]);
    expect(logged).toHaveBeenCalled();
    fault.removePath = "";
    expect((await new GroupStore(f.root).list(true)).map(room => room.id)).toEqual([healthy]);
    await expect(lstat(join(f.root, blocked))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([false, true])("R2-S1：较早发起的 timeline 晚到不回写较旧正文（终态=%s）", async terminal => {
    const f = await fixture();
    const roomId = await f.room("正文乱序");
    await f.seed(roomId, "author");
    await f.orchestrator.send({ roomId, text: "生成卡片" });
    await f.orchestrator.idle();
    const pending = (await f.store.get(roomId))!.messages.find(message => message.pending)!;
    const prompt = f.ref("author").send.mock.calls[0]![0];
    const partial = "预览\n```ui\n{";
    const complete = partial + '"type":"card"}\n```';
    const turn = (text: string) => page([
      { turnId: "turn-r2", item: { type: "user_message", text: prompt } },
      { turnId: "turn-r2", item: { type: "assistant_message", text } },
    ]);
    const captured = gate(), release = gate();
    f.ref("author").timeline.refetch.mockImplementationOnce(async () => {
      captured.open();
      await release.wait;
      return turn(partial);
    }).mockImplementation(async () => turn(complete));
    const older = f.orchestrator.refresh();
    await captured.wait;
    if (terminal) f.agents.get("author")!.status = "idle";
    // get 现在合并按群刷新；直接注入更新一代 Agent 恢复，保留乱序读取的防回退覆盖。
    const recovery = f.orchestrator as unknown as { recoverAgent(roomId: string, agentId: string, candidates: ReadonlySet<string>): Promise<void> };
    await recovery.recoverAgent(roomId, "author", new Set([pending.id])).finally(release.open);
    await older;
    const newer = await f.store.get(roomId);
    expect(newer!.messages.find(message => message.id === pending.id)).toMatchObject({ text: complete, pending: !terminal });
    const messages = (await new GroupStore(f.root).get(roomId))!.messages.filter(message => message.kind === "bot");
    expect(messages).toEqual([expect.objectContaining({ id: pending.id, text: complete, pending: !terminal })]);
  });

  it("R3-G1：归档期间新增清单必须归档后才能删除", async () => {
    const f = await fixture();
    const roomId = await f.room("并发清单");
    await f.seed(roomId, "origin");
    f.add(roomId, "late");
    const entered = gate(), release = gate();
    f.ref("origin").archive.mockImplementationOnce(async () => {
      entered.open();
      await release.wait;
      f.agents.get("origin")!.archivedAt = NOW;
    });
    const deleting = f.orchestrator.deleteRoom(roomId);
    await entered.wait;
    await f.store.markDeleting(roomId, ["late"]);
    release.open();
    await deleting;
    expect(f.agents.get("late")!.archivedAt).toBe(NOW);
    expect(await new GroupStore(f.root).get(roomId)).toBeNull();
  });

  it.each([false, true])("R3-G3：预分配 ID 在创建前落盘，回执丢失后仍可清理（已创建=%s）", async created => {
    const f = await fixture();
    const roomId = await f.room("丢失回执");
    await f.seed(roomId, "origin");
    let reserved = "";
    vi.spyOn(model, "forkChatWithModel").mockImplementationOnce(async (_host, _relay, _bridge, _input, options) => {
      reserved = options?.agentId ?? "";
      expect(reserved).not.toBe("");
      const snapshot = await new GroupStore(f.root).get(roomId);
      expect(snapshot!.room.meta!.groupRuntime).toMatchObject({ retiredAgentIds: expect.arrayContaining([reserved]) });
      if (created) f.add(roomId, reserved, "codex");
      throw new Error("创建回执丢失");
    });
    await expect(f.orchestrator.setMemberModel({ roomId, botId: BOT, modelOverride: { provider: "codex" } })).rejects.toThrow("创建回执丢失");
    await f.service(new GroupStore(f.root)).deleteRoom(roomId);
    expect(f.agents.get("origin")!.archivedAt).toBe(NOW);
    expect(f.ref(reserved).refresh).toHaveBeenCalled();
    if (created) expect(f.agents.get(reserved)!.archivedAt).toBe(NOW);
  });

  it("R3：pending 与最终消息均保留来源 Agent，不随成员换模改变", async () => {
    const f = await fixture();
    const roomId = await f.room("历史来源");
    await f.seed(roomId, "author");
    await f.orchestrator.send({ roomId, text: "生成回复" });
    await f.orchestrator.idle();
    const pending = (await f.store.get(roomId))!.messages.find(message => message.pending)!;
    expect(pending.sourceAgentId).toBe("author");
    const prompt = f.ref("author").send.mock.calls[0]![0];
    f.ref("author").timeline.refetch.mockResolvedValue(page([
      { turnId: "source-turn", item: { type: "user_message", text: prompt } },
      { turnId: "source-turn", item: { type: "assistant_message", text: "完成" } },
    ]));
    f.agents.get("author")!.status = "idle";
    await f.orchestrator.get({ roomId });
    await f.store.mutate(roomId, snapshot => { snapshot.room.members.find(member => member.botId === BOT)!.agentId = "replacement"; });
    expect((await new GroupStore(f.root).get(roomId))!.messages.find(message => message.id === pending.id)).toMatchObject({ pending: false, text: "完成", sourceAgentId: "author" });
  });

  it("R4-G1/G4：物理删除启动并删掉 messages.json 后并发补登记 late，不拖垮健康群且重试可收敛", async () => {
    const f = await fixture();
    const doomed = await f.room("待删群A");
    const healthy = await f.room("健康群B");
    await f.seed(doomed, "origin");
    await f.seed(healthy, "healthy-agent");
    f.add(doomed, "late");
    const paused = gate();
    const release = gate();
    fault.removePath = join(f.root, doomed);
    fault.partial = true;
    fault.onBeforeThrow = async () => { paused.open(); await release.wait; };
    const deleting = f.orchestrator.deleteRoom(doomed);
    await paused.wait;
    // 在 delete() 已删除 messages.json、仍持有群锁期间提交补登记，等待 rm EACCES 退出后落盘。
    const registering = f.store.markDeleting(doomed, ["late"]);
    release.open();
    await expect(deleting).rejects.toMatchObject({ code: "EACCES" });
    const marker = await registering;
    expect(marker).toMatchObject({ phase: "archiving", purgeStarted: true, agentIds: expect.arrayContaining(["origin", "late"]) });

    // 解除故障并冷重开存储与编排器。
    fault.removePath = "";
    fault.partial = false;
    fault.onBeforeThrow = null;
    const disk = new GroupStore(f.root);
    const service = f.service(disk);
    const rooms = await disk.list(true);
    expect(rooms.map(room => room.id)).toEqual([healthy]);
    expect(await disk.get(doomed)).toBeNull();
    await service.send({ roomId: healthy, text: "健康群继续正常发送" });
    await service.idle();
    expect(f.ref("healthy-agent").send).toHaveBeenCalledTimes(1);

    // 重试 deleteRoom(doomed) 归档 late 并彻底清除目录与外部标记。
    await service.deleteRoom(doomed);
    expect(f.agents.get("late")!.archivedAt).toBe(NOW);
    await expect(lstat(join(f.root, doomed))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(f.marker(doomed))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
