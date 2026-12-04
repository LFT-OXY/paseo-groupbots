import { randomUUID } from "node:crypto";
import { lstat, readdir, rm } from "node:fs/promises";
import { join, parse, resolve } from "node:path";
import { z } from "zod";
import {
  GroupMessageSchema,
  GroupRoomSchema,
  GroupRoomSnapshotSchema,
  GroupRoomSummarySchema,
  RoomIdSchema,
  toGroupRoomSummary,
  type GroupMessage,
  type GroupRoom,
  type GroupRoomSnapshot,
  type GroupRoomSummary,
} from "../shared/group-room";
import { pluginDataPath } from "./bot-home";
import { atomicWrite, ensureRealDirectory, missingFile, readRegularText } from "./files";

const MAX_FILE_BYTES = 128 * 1024 * 1024;
const IndexSchema = z.array(GroupRoomSummarySchema);
// 运行状态和元数据一起落盘，公开的 room 对象仍严格遵守共享契约。
const StoredRoomSchema = GroupRoomSchema.extend({ runningBotIds: GroupRoomSnapshotSchema.shape.runningBotIds, pendingInteractionIds: GroupRoomSnapshotSchema.shape.pendingInteractionIds, pendingProposalIds: GroupRoomSnapshotSchema.shape.pendingProposalIds, pendingTransferProposals: GroupRoomSnapshotSchema.shape.pendingTransferProposals });
const DeletionSchema = z.object({
  phase: z.enum(["archiving", "removing"]),
  agentIds: z.array(z.string().min(1)),
  /** 物理删除是否已启动（一旦进入 removing 不可逆，防止补登记后恢复逻辑再去读残损正文）。 */
  purgeStarted: z.boolean().optional(),
  updatedAt: z.string(),
});
type DeletionState = z.infer<typeof DeletionSchema>;
type MessageInput = Pick<GroupMessage, "kind" | "text"> & Partial<Omit<GroupMessage, "kind" | "text" | "roomId" | "seq">>;
type RootState = { locks: Map<string, Promise<unknown>>; ready: boolean };
const roots = new Map<string, RootState>();

/** 按群串行修改；提交与索引恢复统一按根目录串行，锁顺序始终为群 → 索引。 */
export class GroupStore {
  private readonly root: string;
  private readonly state: RootState;

  constructor(root = join(pluginDataPath(), "group-rooms")) {
    this.root = resolve(root);
    let state = roots.get(this.root);
    if (!state) roots.set(this.root, state = { locks: new Map(), ready: false });
    else state.ready = false;
    this.state = state;
  }

  private exclusive<T>(key: string, action: () => Promise<T>): Promise<T> {
    const next = (this.state.locks.get(key) ?? Promise.resolve()).catch(() => {}).then(action);
    this.state.locks.set(key, next);
    void next.finally(() => {
      if (this.state.locks.get(key) === next) this.state.locks.delete(key);
    }).catch(() => {});
    return next;
  }

  private directory(roomId: string): string {
    return join(this.root, RoomIdSchema.parse(roomId));
  }

  private async existsDirectory(directory: string): Promise<boolean> {
    const info = await lstat(directory).catch((error: unknown) => {
      if (missingFile(error)) return null;
      throw error;
    });
    if (!info) return false;
    await ensureRealDirectory(this.root, directory);
    return true;
  }

  private async writeJson(path: string, value: unknown): Promise<void> {
    const info = await lstat(path).catch((error: unknown) => {
      if (missingFile(error)) return null;
      throw error;
    });
    if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error(`Expected a regular file: ${path}`);
    await atomicWrite(path, JSON.stringify(value));
  }

  private validate(value: unknown, roomId: string): GroupRoomSnapshot {
    const snapshot = GroupRoomSnapshotSchema.parse(value);
    if (snapshot.room.id !== roomId) throw new Error("Group room id cannot change.");
    let previousSeq = 0;
    const ids = new Set<string>();
    const runningBotIds = new Set<string>();
    for (const message of snapshot.messages) {
      if (message.roomId !== roomId || message.seq <= previousSeq || ids.has(message.id)) {
        throw new Error("Invalid group message identity or sequence.");
      }
      previousSeq = message.seq;
      ids.add(message.id);
      if (message.kind === "bot" && message.pending && message.senderBotId) runningBotIds.add(message.senderBotId);
    }
    // 执行态只信任未结束的 Bot 消息，避免调用方遗留列表让 UI 一直显示运行中。
    snapshot.runningBotIds = [...runningBotIds];
    for (const records of [snapshot.threads, snapshot.library]) {
      const recordIds = new Set<string>();
      for (const record of records) {
        if (record.roomId !== roomId || recordIds.has(record.id)) throw new Error("Invalid group record identity.");
        recordIds.add(record.id);
      }
    }
    return snapshot;
  }

  private async readIndex(): Promise<GroupRoomSummary[] | null> {
    const text = await readRegularText(join(this.root, "index.json"), MAX_FILE_BYTES);
    if (text === null) return null;
    const entries = IndexSchema.parse(JSON.parse(text));
    if (new Set(entries.map((entry) => entry.id)).size !== entries.length) throw new Error("Duplicate group index entry.");
    return entries;
  }

  private async readSnapshot(roomId: string): Promise<GroupRoomSnapshot> {
    const directory = this.directory(roomId);
    const values = await Promise.all(["room", "messages", "threads", "library"].map(async (name) => {
      const text = await readRegularText(join(directory, `${name}.json`), MAX_FILE_BYTES);
      if (text === null) throw new Error(`Missing group data: ${roomId}/${name}.json`);
      return JSON.parse(text) as unknown;
    }));
    const { runningBotIds, pendingInteractionIds, pendingProposalIds, pendingTransferProposals, ...room } = StoredRoomSchema.parse(values[0]);
    return this.validate({ room, messages: values[1], threads: values[2], library: values[3], runningBotIds, pendingInteractionIds, pendingProposalIds, pendingTransferProposals }, roomId);
  }

  private deletionPath(roomId: string): string {
    return join(this.root, ".deleting", `${RoomIdSchema.parse(roomId)}.json`);
  }

  private async writeDeletion(roomId: string, deletion: DeletionState): Promise<void> {
    await ensureRealDirectory(this.root, join(this.root, ".deleting"));
    await this.writeJson(this.deletionPath(roomId), deletion);
  }

  private async readDeletion(roomId: string): Promise<DeletionState | null> {
    const external = await readRegularText(this.deletionPath(roomId), MAX_FILE_BYTES);
    if (external !== null) return DeletionSchema.parse(JSON.parse(external));
    const directory = this.directory(roomId);
    const text = await readRegularText(join(directory, ".deleting.json"), MAX_FILE_BYTES);
    let deletion: DeletionState | null = text === null ? null : DeletionSchema.parse(JSON.parse(text));
    // 旧标记没有归档完成证明，只能作为仍待归档的冻结标记。
    if (!deletion && await readRegularText(join(directory, ".deleting"), MAX_FILE_BYTES) !== null) {
      deletion = { phase: "archiving", agentIds: [], updatedAt: new Date().toISOString() };
    }
    if (deletion) await this.writeDeletion(roomId, deletion);
    return deletion;
  }

  private async removeDirectory(roomId: string): Promise<void> {
    const directory = this.directory(roomId);
    if (await this.existsDirectory(directory)) await rm(directory, { recursive: true, force: true });
    if (await this.existsDirectory(directory)) throw new Error(`Group directory still exists: ${roomId}`);
    await rm(this.deletionPath(roomId), { force: true });
  }

  private async writeSnapshot(snapshot: GroupRoomSnapshot): Promise<void> {
    const directory = this.directory(snapshot.room.id);
    await ensureRealDirectory(this.root, directory);
    await this.writeJson(join(directory, "room.json"), { ...snapshot.room, runningBotIds: snapshot.runningBotIds, pendingInteractionIds: snapshot.pendingInteractionIds, pendingProposalIds: snapshot.pendingProposalIds, pendingTransferProposals: snapshot.pendingTransferProposals });
    await this.writeJson(join(directory, "messages.json"), snapshot.messages);
    await this.writeJson(join(directory, "threads.json"), snapshot.threads);
    await this.writeJson(join(directory, "library.json"), snapshot.library);
  }

  /** 完整快照日志是提交点；先恢复分文件，再发布索引，最后删除日志。 */
  private async ensureReady(): Promise<void> {
    await ensureRealDirectory(parse(this.root).root, this.root);
    if (this.state.ready) return;
    const before = await this.readIndex();
    const removingIds = new Set<string>();
    const purgedDeletingIds = new Set<string>();
    const summaries: GroupRoomSummary[] = [];
    const journals: string[] = [];
    const markerDirectory = join(this.root, ".deleting");
    const markerInfo = await lstat(markerDirectory).catch((error: unknown) => {
      if (missingFile(error)) return null;
      throw error;
    });
    if (markerInfo) {
      await ensureRealDirectory(this.root, markerDirectory);
      for (const name of await readdir(markerDirectory)) {
        if (!name.endsWith(".json")) continue;
        const id = RoomIdSchema.parse(name.slice(0, -5));
        const deletion = await this.readDeletion(id);
        if (deletion?.phase === "removing") removingIds.add(id);
        else if (deletion?.purgeStarted) purgedDeletingIds.add(id);
      }
    }
    for (const name of await readdir(this.root)) {
      if (!name.startsWith("room-")) continue;
      const directory = this.directory(name);
      const deletion = await this.readDeletion(name);
      if (deletion?.phase === "removing") {
        removingIds.add(name);
        continue;
      }
      if (deletion?.purgeStarted) {
        purgedDeletingIds.add(name);
        continue;
      }
      await ensureRealDirectory(this.root, directory);
      const journal = join(directory, "transaction.json");
      const text = await readRegularText(journal, MAX_FILE_BYTES);
      let snapshot: GroupRoomSnapshot;
      if (text !== null) {
        snapshot = this.validate(JSON.parse(text), name);
        await this.writeSnapshot(snapshot);
        journals.push(journal);
      } else {
        // 日志写入前留下的空目录没有已提交数据，也没有删除授权，保留但不入索引。
        if ((await readdir(directory)).length === 0) continue;
        snapshot = await this.readSnapshot(name);
      }
      summaries.push(toGroupRoomSummary(snapshot.room, snapshot.messages, snapshot.threads, snapshot.library));
    }
    const roomIds = new Set(summaries.map((entry) => entry.id));
    if (before?.some((entry) => !roomIds.has(entry.id) && !removingIds.has(entry.id) && !purgedDeletingIds.has(entry.id))) throw new Error("Group index references missing room data.");
    if (before === null || JSON.stringify(before) !== JSON.stringify(summaries)) {
      await this.writeJson(join(this.root, "index.json"), summaries);
    }
    for (const roomId of removingIds) {
      try {
        await this.removeDirectory(roomId);
      } catch (error) {
        // 单群目录清理失败只保留该群待办，不阻塞其他群恢复和写入。
        console.error("协作群目录清理失败，保留删除记录等待重试", roomId, error);
      }
    }
    for (const journal of journals) await rm(journal);
    this.state.ready = true;
  }

  private async persist(snapshot: GroupRoomSnapshot): Promise<void> {
    const directory = this.directory(snapshot.room.id);
    const journal = join(directory, "transaction.json");
    const entries = await this.readIndex();
    if (entries === null) throw new Error("Missing group index.");
    this.state.ready = false;
    await ensureRealDirectory(this.root, directory);
    await this.writeJson(journal, snapshot);
    await this.writeSnapshot(snapshot);
    const summary = toGroupRoomSummary(snapshot.room, snapshot.messages, snapshot.threads, snapshot.library);
    const at = entries.findIndex((entry) => entry.id === snapshot.room.id);
    if (at < 0) entries.push(summary);
    else entries[at] = summary;
    await this.writeJson(join(this.root, "index.json"), entries);
    await rm(journal);
    this.state.ready = true;
  }

  async list(includeArchived = false): Promise<GroupRoomSummary[]> {
    return this.exclusive("index", async () => {
      await this.ensureReady();
      const entries = await this.readIndex();
      if (entries === null) throw new Error("Missing group index.");
      return includeArchived ? entries : entries.filter((entry) => entry.archivedAt === null);
    });
  }

  async get(roomId: string): Promise<GroupRoomSnapshot | null> {
    this.directory(roomId);
    return this.exclusive(roomId, () => this.exclusive("index", async () => {
      await this.ensureReady();
      const deletion = await this.readDeletion(roomId);
      if (deletion?.phase === "removing" || deletion?.purgeStarted) return null;
      return await this.existsDirectory(this.directory(roomId)) ? this.readSnapshot(roomId) : null;
    }));
  }

  /** 冻结写入并持久化完整归档清单；重试只能合并清单，不能把未归档记录升级为已归档。 */
  async markDeleting(roomId: string, agentIds: readonly string[] = []): Promise<DeletionState> {
    return this.exclusive(roomId, () => this.exclusive("index", async () => {
      const directory = this.directory(roomId);
      const previous = await this.readDeletion(roomId);
      const purgeStarted = Boolean(previous?.purgeStarted);
      if (!purgeStarted && !await this.existsDirectory(directory)) throw new Error(`Group room not found: ${roomId}`);
      const deletion: DeletionState = {
        phase: previous?.phase === "removing" && agentIds.every(id => previous.agentIds.includes(id)) ? "removing" : "archiving",
        agentIds: [...new Set([...(previous?.agentIds ?? []), ...agentIds])],
        ...(purgeStarted ? { purgeStarted: true } : {}),
        updatedAt: new Date().toISOString(),
      };
      if (purgeStarted && deletion.phase === "archiving") {
        // 物理删除已启动后补登记新 Agent：保留 purgeStarted 防止恢复扫描去读残损正文，但暂停目录续删直到新 Agent 归档完成。
        await this.writeDeletion(roomId, deletion);
        this.state.ready = false;
        return deletion;
      }
      if (!previous) await this.ensureReady();
      if (!purgeStarted && !await this.existsDirectory(directory)) throw new Error(`Group room not found: ${roomId}`);
      await this.writeDeletion(roomId, deletion);
      return deletion;
    }));
  }

  /** 直接读取磁盘删除记录，不触发恢复或正文读取。 */
  async getDeletion(roomId: string): Promise<DeletionState | null> {
    this.directory(roomId);
    return this.exclusive(roomId, () => this.exclusive("index", async () => {
      return await this.readDeletion(roomId);
    }));
  }

  /** 直接读取磁盘记录，不触发恢复或清理。 */
  async isDeleting(roomId: string): Promise<boolean> {
    return this.exclusive(roomId, () => this.exclusive("index", async () => {
      return await this.readDeletion(roomId) !== null;
    }));
  }

  /** 锁内复核最新归档清单，防止归档期间补入的 Agent 被漏掉。 */
  async markRemoving(roomId: string, archivedAgentIds: readonly string[]): Promise<string[]> {
    return this.exclusive(roomId, () => this.exclusive("index", async () => {
      const previous = await this.readDeletion(roomId);
      if (!previous) throw new Error(`Group room is not marked for archiving: ${roomId}`);
      const archived = new Set(archivedAgentIds);
      const missing = previous.agentIds.filter(id => !archived.has(id));
      await this.writeDeletion(roomId, {
        ...previous,
        phase: missing.length ? "archiving" : "removing",
        updatedAt: new Date().toISOString(),
      });
      return missing;
    }));
  }

  async delete(roomId: string): Promise<boolean> {
    return this.exclusive(roomId, () => this.exclusive("index", async () => {
      const directory = this.directory(roomId);
      let deletion = await this.readDeletion(roomId);
      if (!deletion) {
        await this.ensureReady();
        if (!await this.existsDirectory(directory)) return false;
        const snapshot = await this.readSnapshot(roomId);
        if (snapshot.room.members.length || snapshot.threads.length) throw new Error("Group agents must be archived before deletion.");
        deletion = { phase: "removing", agentIds: [], purgeStarted: true, updatedAt: new Date().toISOString() };
        await this.writeDeletion(roomId, deletion);
      }
      if (deletion.phase !== "removing") throw new Error("Group agents must be archived before deletion.");
      if (!deletion.purgeStarted) {
        deletion = { ...deletion, purgeStarted: true, updatedAt: new Date().toISOString() };
        await this.writeDeletion(roomId, deletion);
      }
      const existed = await this.existsDirectory(directory);
      const entries = await this.readIndex();
      if (entries === null) throw new Error("Missing group index.");
      this.state.ready = false;
      await this.writeJson(join(this.root, "index.json"), entries.filter((entry) => entry.id !== roomId));
      await this.removeDirectory(roomId);
      return existed;
    }));
  }

  async create(room: GroupRoom): Promise<GroupRoomSnapshot> {
    const snapshot = this.validate({ room, messages: [], threads: [], library: [], runningBotIds: [] }, room.id);
    return this.exclusive(room.id, () => this.exclusive("index", async () => {
      await this.ensureReady();
      if (await this.existsDirectory(this.directory(room.id))) throw new Error(`Group room already exists: ${room.id}`);
      await this.persist(snapshot);
      return snapshot;
    }));
  }

  async mutate<T>(roomId: string, action: (snapshot: GroupRoomSnapshot) => T | Promise<T>): Promise<T> {
    this.directory(roomId);
    return this.exclusive(roomId, async () => {
      const snapshot = await this.exclusive("index", async () => {
        await this.ensureReady();
        if (!await this.existsDirectory(this.directory(roomId))) throw new Error(`Group room not found: ${roomId}`);
        if (await this.readDeletion(roomId)) {
          throw new Error(`Group room is being deleted: ${roomId}`);
        }
        return this.readSnapshot(roomId);
      });
      const before = JSON.stringify(snapshot);
      const result = await action(snapshot);
      const validated = this.validate(snapshot, roomId);
      if (JSON.stringify(validated) === before) return result;
      await this.exclusive("index", async () => {
        await this.ensureReady();
        if (await this.readDeletion(roomId)) {
          throw new Error(`Group room is being deleted: ${roomId}`);
        }
        await this.persist(validated);
      });
      return result;
    });
  }

  /** 必须在 mutate 回调内调用；这里只修改传入快照，不单独写盘。 */
  append(snapshot: GroupRoomSnapshot, input: MessageInput): GroupMessage {
    const message = GroupMessageSchema.parse({
      ...input,
      id: input.id ?? `message-${randomUUID()}`,
      roomId: snapshot.room.id,
      seq: (snapshot.messages.at(-1)?.seq ?? 0) + 1,
      createdAt: input.createdAt ?? new Date().toISOString(),
    });
    snapshot.messages.push(message);
    snapshot.room.updatedAt = new Date().toISOString();
    return message;
  }
}
