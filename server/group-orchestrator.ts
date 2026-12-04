import { createHash, randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHookEvents, PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { lastTurn } from "../shared/activity";
import { WireAttachmentSchema, WireImageSchema, wireToComposerAttachments, type WireAttachment, type WireImage } from "../shared/attachments";
import { applyModelOverride, BOT_LABEL, type Bot, type BotGroup, type ChatModelOverride } from "../shared/bot";
import { ASKED_BY_LABEL, ASKED_IN_LABEL, type TransferProposalCard } from "../shared/handoff";
import * as groups from "../shared/group-room";
import type { GroupRoomSnapshot, GroupThread } from "../shared/group-room";
import { botDataPath } from "./bot-home";
import { startChat } from "./chats";
import type { LocalDaemonBridge } from "./connection";
import type { BotsHost } from "./host";
import type { Relay } from "./relay";
import { GroupStore } from "./group-store";
import { readRegularText } from "./files";
import { interactions, type InteractionStore } from "./interactions";
import { forkChatWithModel, setChatModel } from "./session-model";
import { roomProposalIds } from "./proposals";
import { transferDecision } from "./transfer";

type TimelinePage = Awaited<ReturnType<ReturnType<ReturnType<BotsHost["requirePaseo"]>["agents"]["ref"]>["timeline"]["refetch"]>>;

const now = () => new Date().toISOString();
const INITIAL_MESSAGE_LABEL = "paseo-bots.room-initial-message";
const ATTACHMENT_FALLBACK_TEXT = "See the attached files.";
const COMPLETION_MAX_AGE_MS = 10 * 60_000;
const COMPLETION_MAX_ATTEMPTS = 20;
function inferLegacyJobKind(prompt: string, jobId: string): "user" | "auto_relay" {
  const prefix = `群任务标识：${jobId}\n\n`;
  const body = prompt.startsWith(prefix) ? prompt.slice(prefix.length) : prompt;
  if (
    /^工作线程「[\s\S]*?」已(?:finished|error|canceled)，请汇总：/.test(body)
    || /^(?:【父线程降级回流】|本批次并行委派的 \d+ 个工作线程已全部结束：|委派工作线程「)/.test(body)
  ) {
    return "auto_relay";
  }
  return "user";
}
const JobSchema = z.object({
  id: z.string(), botId: z.string(), agentId: z.string(), prompt: z.string(), seq: z.number(),
  chainId: z.string(), sent: z.boolean().default(false), canceled: z.boolean().default(false),
  kind: z.enum(["user", "auto_relay"]).optional(),
  promptTail: z.string().optional(),
  playbookMessage: z.string().optional(),
  replyToMessageId: z.string().nullable().optional(),
  includesSummary: z.boolean().optional(),
  libraryCount: z.number().int().nonnegative().optional(),
  images: z.array(WireImageSchema).optional(),
  attachments: z.array(WireAttachmentSchema).optional(),
}).transform(job => ({
  ...job,
  kind: job.kind ?? inferLegacyJobKind(job.prompt, job.id),
}));
const CompletionSchema = z.object({
  id: z.string(), agentId: z.string(), turnId: z.string().nullable(),
  createdAt: z.string().optional(), attempts: z.number().int().nonnegative().default(0),
  outcome: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("completed") }),
    z.object({ kind: z.literal("failed"), error: z.object({ message: z.string() }) }),
    z.object({ kind: z.literal("canceled"), reason: z.string() }),
  ]),
});
const ParentContinuationSchema = z.object({
  id: z.string(),
  parentThreadId: z.string(),
  batchId: z.string(),
  prompt: z.string(),
  generation: z.number().int().nonnegative().optional(),
  receipt: z.string().optional(),
  chainId: z.string(),
  sent: z.boolean().default(false),
  canceled: z.boolean().default(false),
});
const RuntimeSchema = z.object({
  jobs: z.array(JobSchema).default([]),
  turns: z.array(z.string()).default([]),
  threadChains: z.record(z.string(), z.string()).default({}),
  threadDispatched: z.record(z.string(), z.boolean()).default({}),
  threadInputs: z.record(z.string(), z.object({ generation: z.number().int().nonnegative(), prompt: z.string() })).default({}),
  threadRequests: z.record(z.string(), z.string()).default({}),
  threadReservations: z.record(z.string(), z.boolean()).default({}),
  completions: z.array(CompletionSchema).default([]),
  retiredAgentIds: z.array(z.string()).default([]),
  pendingArchiveAgentIds: z.array(z.string()).default([]),
  activeBatches: z.record(z.string(), z.string()).default({}),
  dispatchedBatches: z.record(z.string(), z.boolean()).default({}),
  pendingLegacyThreads: z.record(z.string(), z.boolean()).default({}),
  batchRounds: z.record(z.string(), z.number().int().nonnegative()).default({}),
  parentContinuations: z.array(ParentContinuationSchema).default([]),
}).default(() => ({
  jobs: [],
  turns: [],
  threadChains: {},
  threadDispatched: {},
  threadInputs: {},
  threadRequests: {},
  threadReservations: {},
  completions: [],
  retiredAgentIds: [],
  pendingArchiveAgentIds: [],
  activeBatches: {},
  dispatchedBatches: {},
  pendingLegacyThreads: {},
  batchRounds: {},
  parentContinuations: [],
}));
function runtime(snapshot: GroupRoomSnapshot) {
  const existing = snapshot.room.meta?.groupRuntime;
  const value = RuntimeSchema.parse(existing);
  if (existing) {
    const state = existing as z.infer<typeof RuntimeSchema>;
    Object.assign(state, value);
    return state;
  }
  snapshot.room.meta = { ...snapshot.room.meta, groupRuntime: value };
  return value;
}
function mainText(snapshot: GroupRoomSnapshot, after = 0, through = Infinity) {
  return snapshot.messages.filter(m => !m.pending && m.seq > after && m.seq <= through && (m.kind === "user" || m.kind === "bot" || m.kind === "thread_card"))
    .slice(-groups.MAIN_CONTEXT_WINDOW).map(m => `${m.senderBotId ?? "用户"}：${m.text.trim() ? m.text : (m.attachments?.length ? ATTACHMENT_FALLBACK_TEXT : m.text)}`).join("\n\n");
}
function normalizeModelOverride(override: ChatModelOverride | null): ChatModelOverride | null {
  if (!override) return null;
  const next: ChatModelOverride = {};
  if (override.provider !== undefined) {
    const trimmed = override.provider.trim();
    if (trimmed) next.provider = trimmed;
  }
  if (override.model !== undefined) {
    if (override.model === null) next.model = null;
    else {
      const trimmed = override.model.trim();
      if (trimmed) next.model = trimmed;
    }
  }
  if (override.thinkingOptionId !== undefined) {
    if (override.thinkingOptionId === null) next.thinkingOptionId = null;
    else {
      const trimmed = override.thinkingOptionId.trim();
      if (trimmed) next.thinkingOptionId = trimmed;
    }
  }
  if (override.modeId !== undefined) {
    if (override.modeId === null) next.modeId = null;
    else {
      const trimmed = override.modeId.trim();
      if (trimmed) next.modeId = trimmed;
    }
  }
  return Object.keys(next).length > 0 ? next : null;
}
function agentProvider(agent: { provider?: string | null; runtimeInfo?: { provider?: string | null } | null; config?: { provider?: string | null } | null }, fallback: string): string {
  const raw = agent.runtimeInfo?.provider || agent.provider || agent.config?.provider || fallback;
  return raw.includes("/") ? raw.split("/")[0]! : raw;
}
function summary(snapshot: GroupRoomSnapshot) {
  return [snapshot.room.rollingSummary, mainText(snapshot)].filter(Boolean).join("\n\n").slice(-16_000);
}
function resetChain(snapshot: GroupRoomSnapshot, preserveDelegations = false) {
  const state = runtime(snapshot);
  const previousChainId = snapshot.room.relayChain?.chainId;
  const activeBatches = state.activeBatches;
  snapshot.room.relayChain = { chainId: randomUUID(), depth: 0, capped: false, cappedAt: null };
  snapshot.room.autoRelayPaused = false;
  state.activeBatches = {};
  if (preserveDelegations && previousChainId) {
    const chainId = snapshot.room.relayChain.chainId;
    // 整批迁移（含已完成或取消的同批成员），保留结算标记，避免漏项和重复回流。
    for (const thread of snapshot.threads) {
      if (state.threadChains[thread.id] !== previousChainId) continue;
      state.threadChains[thread.id] = chainId;
      // 旧链预占不属于新链额度，失败时不能扣减新链的 depth。
      state.threadReservations[thread.id] = false;
    }
    for (const [key, batchId] of Object.entries(activeBatches)) {
      if (key.startsWith(`${previousChainId}:`)) state.activeBatches[`${chainId}:${key.slice(previousChainId.length + 1)}`] = batchId;
    }
    for (const [key, dispatched] of Object.entries(state.dispatchedBatches)) {
      if (!key.startsWith(`${previousChainId}:`)) continue;
      state.dispatchedBatches[`${chainId}:${key.slice(previousChainId.length + 1)}`] = dispatched;
      delete state.dispatchedBatches[key];
    }
    for (const continuation of state.parentContinuations) {
      if (!continuation.sent && !continuation.canceled && continuation.chainId === previousChainId) continuation.chainId = chainId;
    }
    for (const job of state.jobs) {
      if (!job.sent && !job.canceled && job.kind === "auto_relay" && job.chainId === previousChainId) job.chainId = chainId;
    }
    // 不迁移 batchRounds：迁移后首次追加委派仍须消耗新链额度。
  }
  if (snapshot.room.needsYouReason === "loop_cap") {
    snapshot.room.needsYou = false;
    snapshot.room.needsYouReason = null;
  }
}
function requireOpen(snapshot: GroupRoomSnapshot) {
  if (snapshot.room.archivedAt) throw new Error("协作群已归档，请先恢复。");
}

function allocateUnreadSeq(snapshot: GroupRoomSnapshot): number {
  const next = Math.max(snapshot.messages.at(-1)?.seq ?? 0, snapshot.room.unreadRevision ?? 0) + 1;
  snapshot.room.unreadRevision = next;
  return next;
}

function settleMainPending(snapshot: GroupRoomSnapshot, ids: ReadonlySet<string>, text: string): string[] {
  const state = runtime(snapshot);
  const stopped: string[] = [];
  for (const message of snapshot.messages) {
    if (!ids.has(message.id) || !message.pending) continue;
    message.pending = false;
    const suffix = `\n\n（${text.replace(/[。！]$/, "")}）`;
    message.text = message.text.trim() ? `${message.text.slice(0, 60_000 - suffix.length)}${suffix}` : text;
    message.unreadSeq = allocateUnreadSeq(snapshot);
    stopped.push(message.id);
  }
  for (const job of state.jobs) if (ids.has(job.id)) job.canceled = true;
  state.jobs = state.jobs.filter(job => !ids.has(job.id));
  return stopped;
}

/** 群状态落盘先于外部派发；未确认的派发保留在群内 outbox，重载后可恢复。 */
export class GroupOrchestrator {
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly dispatchGates = new Map<string, Promise<unknown>>();
  private readonly tasks = new Set<Promise<unknown>>();
  private readonly deletedRooms = new Set<string>();
  private readonly deletions = new Map<string, Promise<void>>();
  private readonly deletingRoomIds = new Set<string>();
  private readonly roomTasks = new Map<string, Set<Promise<void>>>();
  private readonly recoveryReads = new Map<string, number>();
  private recoverySequence = 0;
  private stopped = false;
  private refreshing: Promise<void> | null = null;
  private readonly supplements = new Map<string, { delegations: groups.GroupDelegation[]; permissionBotIds: string[] }>();
  private readonly supplementReads = new Map<string, Promise<void>>();
  private readonly roomRefreshes = new Map<string, { promise: Promise<void>; rerun: boolean }>();

  constructor(
    readonly host: BotsHost,
    readonly relay: Relay,
    readonly store: GroupStore,
    private readonly interactionStore: Pick<InteractionStore, "pendingIds"> & Partial<Pick<InteractionStore, "pendingAgentIds">> = interactions,
    private readonly bridge?: LocalDaemonBridge,
    private readonly proposalStore: { pendingIds(agentIds: ReadonlySet<string>): Promise<string[]> } = { pendingIds: roomProposalIds },
  ) {}

  private requireBridge(): LocalDaemonBridge {
    if (!this.bridge) throw new Error("本机守护进程桥接未初始化，无法切换模型。");
    return this.bridge;
  }

  /** 每群发件门控：仅串行「二次校验+发件」与群状态变更（暂停/切链/归档），绝不跨 ref.refresh()。 */
  private dispatchGate<T>(roomId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.dispatchGates.get(roomId) ?? Promise.resolve()).catch(() => {}).then(work);
    this.dispatchGates.set(roomId, next);
    void next.finally(() => { if (this.dispatchGates.get(roomId) === next) this.dispatchGates.delete(roomId); }).catch(() => {});
    return next;
  }

  private exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
    const roomId = key.split(":")[1]!;
    const task = (this.locks.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      await this.requireWritable(roomId);
      return work();
    });
    this.locks.set(key, task);
    void task.finally(() => { if (this.locks.get(key) === task) this.locks.delete(key); }).catch(() => {});
    return task;
  }

  private async requireWritable(roomId: string): Promise<void> {
    if (this.deletedRooms.has(roomId)) throw new Error("协作群已删除。");
    if (this.deletingRoomIds.has(roomId) || await this.store.isDeleting(roomId)) throw new Error("协作群正在删除，请等待删除完成或重试删除。");
  }

  /** 删除只等待本群在途任务，不阻塞其他群的轮询或派发。 */
  private roomWork(roomId: string, work: () => Promise<void>): Promise<void> {
    if (this.deletedRooms.has(roomId) || this.deletingRoomIds.has(roomId)) return Promise.resolve();
    let pending = this.roomTasks.get(roomId);
    if (!pending) this.roomTasks.set(roomId, pending = new Set());
    const task = Promise.resolve().then(async () => {
      if (!this.deletedRooms.has(roomId) && !this.deletingRoomIds.has(roomId) && !await this.store.isDeleting(roomId)) return work();
    }).catch(error => {
      if (!this.deletedRooms.has(roomId) && !this.deletingRoomIds.has(roomId)) throw error;
    }).finally(() => {
      pending.delete(task);
      if (!pending.size) this.roomTasks.delete(roomId);
    });
    pending.add(task);
    return task;
  }

  private launch(work: () => Promise<unknown>) {
    if (this.stopped) return;
    const task = Promise.resolve().then(work);
    this.tasks.add(task);
    void task.catch(error => console.error("协作群异步派发失败，保留恢复记录", error)).finally(() => this.tasks.delete(task));
  }

  async stop() { this.stopped = true; await Promise.allSettled([...this.tasks, ...this.locks.values(), ...this.dispatchGates.values(), ...this.deletions.values(), ...[...this.roomTasks.values()].flatMap(tasks => [...tasks]), ...(this.refreshing ? [this.refreshing] : [])]); }
  async idle() { while (this.tasks.size) await Promise.allSettled([...this.tasks]); }

  private async bot(id: string): Promise<Bot> {
    const bot = await this.host.bot(id);
    if (!bot || bot.archived) throw new Error("成员不存在或已归档。");
    if (this.host.isRemoteHost(bot.hostId)) throw new Error("协作群暂不支持跨宿主成员。");
    return bot;
  }

  private async snapshot(id: string) {
    const snapshot = await this.store.get(id);
    if (!snapshot) throw new Error("协作群不存在。");
    return snapshot;
  }

  async list(input: RpcInput<typeof groups.groupListRpc>) { return { rooms: await this.store.list(input.includeArchived) }; }
  private requestRoomRefresh(roomId: string): Promise<void> {
    if (this.stopped || this.deletedRooms.has(roomId) || this.deletingRoomIds.has(roomId)) return Promise.resolve();
    const active = this.roomRefreshes.get(roomId);
    if (active) { active.rerun = true; return active.promise; }
    const entry = { promise: Promise.resolve(), rerun: false };
    entry.promise = Promise.resolve().then(async () => {
      do {
        entry.rerun = false;
        try { await this.refreshRoom(roomId); }
        catch (error) { console.error("协作群状态恢复失败", roomId, error); }
      } while (entry.rerun && !this.stopped && !this.deletedRooms.has(roomId) && !this.deletingRoomIds.has(roomId));
    }).finally(() => {
      this.roomRefreshes.delete(roomId);
      this.tasks.delete(entry.promise);
    });
    this.roomRefreshes.set(roomId, entry);
    this.tasks.add(entry.promise);
    return entry.promise;
  }

  async get(input: RpcInput<typeof groups.groupGetRpc>) {
    const initial = await this.store.get(input.roomId);
    if (!initial) return { snapshot: null };
    const refresh = this.requestRoomRefresh(input.roomId);
    // 补充查询独立于重恢复，持续超时时仍可更新审批信息；失败不覆盖最近成功结果。
    let supplement = this.supplementReads.get(input.roomId);
    if (!supplement) {
      supplement = (async () => {
        const delegations = await this.listMemberDelegations(initial);
        const permissionBotIds = await this.collectPermissionBotIds(initial, delegations);
        if (!this.deletedRooms.has(input.roomId) && !this.deletingRoomIds.has(input.roomId)) {
          this.supplements.set(input.roomId, { delegations, permissionBotIds });
        }
      })().catch(error => console.error("协作群快照补充失败", input.roomId, error))
        .finally(() => this.supplementReads.delete(input.roomId));
      this.supplementReads.set(input.roomId, supplement);
    }
    const fallback = () => ({ snapshot: { ...initial, ...(this.supplements.get(input.roomId) ?? { delegations: [], permissionBotIds: [] }) } });
    const read = (async () => {
      await Promise.all([refresh, supplement]);
      const snapshot = await this.store.get(input.roomId);
      if (!snapshot) return { snapshot: null };
      const cached = this.supplements.get(input.roomId) ?? { delegations: [], permissionBotIds: [] };
      const permissionBotIds = await this.collectPermissionBotIds(snapshot, cached.delegations);
      const result = { ...cached, permissionBotIds };
      this.supplements.set(input.roomId, result);
      return { snapshot: { ...snapshot, ...result } };
    })().catch(error => {
      console.error("协作群快照读取失败", input.roomId, error);
      return fallback();
    });
    this.tasks.add(read);
    void read.finally(() => this.tasks.delete(read));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([read, new Promise<Awaited<typeof read>>(resolve => {
        timer = setTimeout(() => resolve(fallback()), 800);
      })]);
    } finally { clearTimeout(timer); }
  }

  private async archiveAgent(agentId: string, reason = "协作群已永久删除。"): Promise<void> {
    try {
      const ref = this.host.requirePaseo().agents.ref(agentId);
      const agent = (await ref.refresh())?.agent;
      if (!agent || agent.archivedAt) return;
      try {
        const permission = agent.pendingPermissions?.[0];
        if (permission) await ref.respondToPermission({ requestId: permission.id, response: { behavior: "deny", interrupt: true, message: reason } });
        else if (agent.status === "running" || agent.status === "initializing") await ref.reload();
      } finally {
        await ref.archive();
      }
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "agent_not_found" || code === "agent_already_archived") return;
      // 通用路径/路由错误码不证明 Agent 消失；传输错误更不能按文案降级。
      if (code !== undefined && code !== "ENOENT" && code !== "not_found" && code !== "already_archived") throw error;
      const message = (error instanceof Error ? error.message : String(error)).trim().toLowerCase();
      if (message !== "agent not found" && message !== "agent already archived"
        && message !== `agent ${agentId.toLowerCase()} not found` && message !== `agent ${agentId.toLowerCase()} already archived`) throw error;
    }
  }

  async deleteRoom(roomId: string): Promise<void> {
    groups.RoomIdSchema.parse(roomId);
    const existing = this.deletions.get(roomId);
    if (existing) return existing;
    this.deletingRoomIds.add(roomId);
    const deletion = (async () => {
      const locks = [...this.locks].filter(([key]) => key.split(":")[1] === roomId);
      const gate = this.dispatchGates.get(roomId);
      await Promise.allSettled([...(this.roomTasks.get(roomId) ?? []), ...locks.map(([, task]) => task), ...(gate ? [gate] : [])]);
      // 在途换模型必须先登记新 Agent，再冻结持久化，否则删除会漏掉新会话。
      const existingDeletion = await this.store.getDeletion(roomId);
      let deletion = existingDeletion;
      if (!existingDeletion?.purgeStarted) {
        const snapshot = await this.store.get(roomId);
        if (snapshot) {
          const state = runtime(snapshot);
          const agentIds = [...snapshot.room.members.flatMap(member => member.agentId ? [member.agentId] : []),
            ...snapshot.threads.map(thread => thread.agentId), ...state.retiredAgentIds, ...state.jobs.map(job => job.agentId)];
          // 清单是归档前的提交点；索引回退也不能丢失未完成的归档责任。
          deletion = await this.store.markDeleting(roomId, agentIds);
        }
      }
      if (deletion?.phase === "archiving") {
        const archivedIds = new Set<string>();
        let pendingIds = deletion.agentIds;
        for (;;) {
          const archived = await Promise.allSettled(pendingIds.map(agentId => this.archiveAgent(agentId)));
          const failure = archived.find(result => result.status === "rejected");
          if (failure?.status === "rejected") throw failure.reason;
          for (const id of pendingIds) archivedIds.add(id);
          pendingIds = await this.store.markRemoving(roomId, [...archivedIds]);
          if (!pendingIds.length) break;
        }
      }
      await this.store.delete(roomId);
      this.deletedRooms.add(roomId);
      this.supplements.delete(roomId);
      this.deletingRoomIds.delete(roomId);
      this.roomTasks.delete(roomId);
      for (const [key] of locks) this.locks.delete(key);
    })().finally(() => this.deletions.delete(roomId));
    this.deletions.set(roomId, deletion);
    return deletion;
  }

  /** 动态聚合群内各成员主线 Agent 通过 ask_bot 派发的子会话（不落盘，单成员查询失败安全降级）。 */
  private async listMemberDelegations(snapshot: GroupRoomSnapshot): Promise<groups.GroupDelegation[]> {
    const paseo = this.host.paseo;
    if (!paseo?.agents?.list) return [];
    const members = snapshot.room.members.filter((m): m is typeof m & { agentId: string } => m.agentId !== null);
    if (!members.length) return [];
    const byId = new Map<string, groups.GroupDelegation>();
    await Promise.all(members.map(async member => {
      try {
        const page = await paseo.agents.list({
          filter: {
            labels: { [ASKED_BY_LABEL]: member.botId, [ASKED_IN_LABEL]: member.agentId },
            includeBackground: true,
          },
          sort: [{ key: "updated_at", direction: "desc" }],
          page: { limit: 50 },
        });
        for (const { agent } of page.entries) {
          if (agent.archivedAt != null) continue;
          const labels = agent.labels;
          const targetBotId = labels?.[BOT_LABEL];
          if (!targetBotId || labels?.[ASKED_BY_LABEL] !== member.botId || labels?.[ASKED_IN_LABEL] !== member.agentId) continue;
          if (byId.has(agent.id)) continue;
          const pendingPermissionCount = agent.pendingPermissions?.length ?? 0;
          const status: groups.GroupThreadStatus = pendingPermissionCount > 0
            ? "permission"
            : (agent.status === "running" || agent.status === "initializing")
              ? "running"
              : agent.status === "error"
                ? "error"
                : "finished";
          const parsed = groups.GroupDelegationSchema.safeParse({
            agentId: agent.id,
            requesterBotId: member.botId,
            targetBotId,
            title: (agent.title ?? "").slice(0, 200),
            status,
            pendingPermissionCount,
            createdAt: agent.createdAt ?? "",
            updatedAt: agent.updatedAt ?? "",
          });
          if (parsed.success) byId.set(agent.id, parsed.data);
        }
      } catch {
        for (const delegation of this.supplements.get(snapshot.room.id)?.delegations ?? []) {
          if (delegation.requesterBotId === member.botId) byId.set(delegation.agentId, delegation);
        }
      }
    }));
    return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** 精准汇总当前存在待审批权限或待确认交互的群成员 Bot ID 列表。 */
  private async collectPermissionBotIds(
    snapshot: GroupRoomSnapshot,
    delegations: readonly groups.GroupDelegation[],
  ): Promise<string[]> {
    const botIds = new Set<string>();
    const memberBotIds = new Set(snapshot.room.members.map(m => m.botId));
    const memberByAgent = new Map<string, string>();
    for (const member of snapshot.room.members) {
      if (member.agentId) memberByAgent.set(member.agentId, member.botId);
    }

    const paseo = this.host.paseo;
    if (paseo?.agents?.ref && memberByAgent.size > 0) {
      await Promise.all([...memberByAgent.entries()].map(async ([agentId, botId]) => {
        try {
          const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
          if (agent?.labels?.[groups.ROOM_ID_LABEL] === snapshot.room.id && (agent.pendingPermissions?.length ?? 0) > 0) {
            botIds.add(botId);
          }
        } catch {
          if (this.supplements.get(snapshot.room.id)?.permissionBotIds.includes(botId)) botIds.add(botId);
        }
      }));
    }

    if (snapshot.pendingInteractionIds.length > 0 && this.interactionStore.pendingAgentIds) {
      const threadByAgent = new Map<string, string>();
      for (const thread of snapshot.threads) {
        if (!thread.endedAt) threadByAgent.set(thread.agentId, thread.targetBotId);
      }
      const allAgentIds = new Set<string>([...memberByAgent.keys(), ...threadByAgent.keys()]);
      try {
        const pendingAgents = await this.interactionStore.pendingAgentIds(allAgentIds);
        for (const agentId of pendingAgents) {
          const memberBot = memberByAgent.get(agentId);
          if (memberBot) botIds.add(memberBot);
          const threadBot = threadByAgent.get(agentId);
          if (threadBot) botIds.add(threadBot);
        }
      } catch {
        for (const botId of this.supplements.get(snapshot.room.id)?.permissionBotIds ?? []) {
          if (memberBotIds.has(botId)) botIds.add(botId);
        }
      }
    }

    for (const thread of snapshot.threads) {
      if (!thread.endedAt && thread.status === "permission") {
        botIds.add(thread.targetBotId);
      }
    }

    for (const delegation of delegations) {
      if (delegation.status === "permission") {
        botIds.add(delegation.requesterBotId);
        if (memberBotIds.has(delegation.targetBotId)) {
          botIds.add(delegation.targetBotId);
        }
      }
    }

    return [...botIds];
  }

  async create(input: RpcInput<typeof groups.groupCreateRpc>) {
    const ids = [...new Set(input.memberBotIds)];
    await Promise.all(ids.map(id => this.bot(id)));
    const primary = input.primaryBotId ?? ids[0]!;
    if (!ids.includes(primary)) throw new Error("主控人必须是群成员。");
    const at = now();
    const room = groups.GroupRoomSchema.parse({
      id: groups.newRoomId(),
      name: input.name,
      instructions: input.instructions ?? "",
      primaryBotId: primary,
      autonomyMode: input.autonomyMode ?? "milestone_auto",
      members: ids.map(botId => ({ botId, joinedAt: at })),
      createdAt: at,
      updatedAt: at,
    });
    return { snapshot: await this.store.create(room) };
  }

  private async archivePendingRoomAgents(roomId: string, archiveIds: Map<string, string>, throwOnError: boolean): Promise<void> {
    if (!archiveIds.size) return;
    const entries = [...archiveIds];
    const results = await Promise.allSettled(entries.map(([agentId, threadId]) =>
      threadId
        ? this.exclusive(`thread:${roomId}:${threadId}`, () => this.archiveAgent(agentId, "协作群已归档。"))
        : this.archiveAgent(agentId, "协作群已归档。"),
    ));
    const succeeded = new Set<string>();
    let firstError: unknown = null;
    let hasError = false;
    for (let i = 0; i < results.length; i++) {
      const result = results[i]!;
      if (result.status === "fulfilled") succeeded.add(entries[i]![0]);
      else if (!hasError) { hasError = true; firstError = result.reason; }
    }
    if (succeeded.size && !this.deletedRooms.has(roomId) && !this.deletingRoomIds.has(roomId) && !await this.store.isDeleting(roomId)) {
      await this.store.mutate(roomId, s => {
        const state = runtime(s);
        state.pendingArchiveAgentIds = state.pendingArchiveAgentIds.filter(id => !succeeded.has(id));
      });
    }
    if (hasError && throwOnError) throw firstError;
  }

  async update(input: RpcInput<typeof groups.groupUpdateRpc>) {
    await this.requireWritable(input.roomId);
    const needRoster = input.primaryBotId !== undefined || input.memberStatus !== undefined || input.autoRelayPaused === false;
    const needGroups = input.autoRelayPaused === false || input.memberStatus?.status === "active";
    const bots = needRoster ? await this.host.bots() : [];
    const botGroups = needGroups ? ((await this.host.values())?.groups ?? []) : [];
    let resumedAutoRelay = false;
    const archiveIds = new Map<string, string>();
    await this.dispatchGate(input.roomId, () => this.store.mutate(input.roomId, s => {
      if (s.room.archivedAt && input.instructions !== undefined) requireOpen(s);
      if (s.room.archivedAt && input.archived !== false
        && (input.autonomyMode !== undefined || input.autoRelayPaused !== undefined || input.primaryBotId !== undefined
          || input.memberStatus !== undefined || input.name !== undefined || input.pinned !== undefined || input.instructions !== undefined)) requireOpen(s);
      if (input.name !== undefined) s.room.name = input.name;
      if (input.instructions !== undefined && input.instructions !== s.room.instructions) {
        s.room.instructions = input.instructions;
        this.store.append(s, { kind: "system", text: input.instructions ? "本群专属指令已更新" : "本群专属指令已清空" });
      }
      if (input.primaryBotId !== undefined) {
        if (!s.room.members.some(m => m.botId === input.primaryBotId)) throw new Error("主控人必须是群成员。");
        s.room.primaryBotId = input.primaryBotId;
        this.store.append(s, { kind: "system", text: `主控人已切换为 ${bots.find(bot => bot.id === input.primaryBotId)?.name ?? input.primaryBotId}` });
      }
      if (input.memberStatus) {
        const member = s.room.members.find(m => m.botId === input.memberStatus!.botId);
        if (!member) throw new Error("成员不在本群。");
        member.status = input.memberStatus.status;
        this.store.append(s, { kind: "system", text: `已${member.status === "sleeping" ? "休眠" : "唤醒"} ${bots.find(bot => bot.id === member.botId)?.name ?? member.botId}` });
      }
      if (input.autonomyMode !== undefined && input.autonomyMode !== s.room.autonomyMode) {
        s.room.autonomyMode = input.autonomyMode;
        const label = input.autonomyMode === "full_auto" ? "全自动跑到底" : "节点确认后全自动";
        this.store.append(s, { kind: "system", text: `协作模式已切换为「${label}」` });
      }
      if (input.autoRelayPaused !== undefined && input.autoRelayPaused !== s.room.autoRelayPaused) {
        const wasPaused = s.room.autoRelayPaused;
        s.room.autoRelayPaused = input.autoRelayPaused;
        this.store.append(s, {
          kind: "system",
          text: input.autoRelayPaused ? "已暂停自动接力，当前运行中的线程完成后将等待进一步指令" : "已恢复自动接力",
        });
        if (wasPaused && !input.autoRelayPaused) resumedAutoRelay = true;
      }
      if (input.pinned !== undefined) s.room.pinned = input.pinned;
      if (input.archived !== undefined) s.room.archivedAt = input.archived ? (s.room.archivedAt ?? now()) : null;
      if (input.archived === true) {
        const state = runtime(s);
        for (const thread of s.threads) {
          archiveIds.set(thread.agentId, thread.id);
          if (!state.pendingArchiveAgentIds.includes(thread.agentId)) state.pendingArchiveAgentIds.push(thread.agentId);
          if (thread.endedAt === null || this.hasPendingChildren(s, thread)) {
            thread.status = "canceled";
            thread.endedAt ??= now();
            this.threadCard(s, thread);
          }
        }
        for (const cont of state.parentContinuations) if (!cont.sent) cont.canceled = true;
        for (const job of state.jobs) {
          if (job.sent) continue;
          job.canceled = true;
          const message = s.messages.find(m => m.id === job.id);
          if (message) { message.pending = false; message.text = "派发已取消。"; }
        }
      }
      if (resumedAutoRelay || input.memberStatus?.status === "active") this.settlePendingBatches(s, bots, botGroups);
    }));
    await this.archivePendingRoomAgents(input.roomId, archiveIds, true);
    if (resumedAutoRelay || input.memberStatus?.status === "active") this.launch(() => this.flush(input.roomId));
    return { snapshot: await this.snapshot(input.roomId) };
  }

  async invite(input: RpcInput<typeof groups.groupInviteRpc>) {
    await this.requireWritable(input.roomId);
    const bots = await Promise.all(input.botIds.map(id => this.bot(id)));
    const addedBotIds = await this.store.mutate(input.roomId, s => {
      requireOpen(s);
      const added = [...new Set(input.botIds)].filter(id => !s.room.members.some(m => m.botId === id));
      if (s.room.members.length + added.length > 50) throw new Error("协作群最多容纳 50 名成员。");
      if (input.syncSummary) s.room.rollingSummary = summary(s);
      const visibleFromSeq = s.messages.at(-1)?.seq ?? 0;
      for (const botId of added) {
        s.room.members.push(groups.RoomMemberSchema.parse({ botId, joinedAt: now(),
          ...(!input.syncSummary ? { visibleFromSeq, lastSyncedSeq: visibleFromSeq, canReadPriorSummary: false } : {}) }));
        this.store.append(s, { kind: "system", text: `已邀请 ${bots.find(bot => bot.id === botId)?.name ?? botId}${input.syncSummary ? "，前文摘要将在首次响应时同步" : ""}` });
      }
      return added;
    });
    return { snapshot: await this.snapshot(input.roomId), addedBotIds };
  }

  async removeMember(input: RpcInput<typeof groups.groupRemoveMemberRpc>) {
    return this.exclusive(`main:${input.roomId}:${input.botId}`, async () => {
      const bots = await this.host.bots();
      await this.store.mutate(input.roomId, s => {
        requireOpen(s);
        if (s.threads.some(t => t.targetBotId === input.botId && (t.status === "running" || t.status === "permission")) || s.messages.some(m => m.senderBotId === input.botId && m.pending)) throw new Error("请先停止该成员正在执行的任务。");
        const agentId = s.room.members.find(m => m.botId === input.botId)?.agentId;
        if (agentId && !runtime(s).retiredAgentIds.includes(agentId)) runtime(s).retiredAgentIds.push(agentId);
        s.room.members = s.room.members.filter(m => m.botId !== input.botId);
        if (s.room.primaryBotId === input.botId) s.room.primaryBotId = s.room.members[0]?.botId ?? null;
        this.store.append(s, { kind: "system", text: `已移除 ${bots.find(bot => bot.id === input.botId)?.name ?? input.botId}` });
      });
      return { snapshot: await this.snapshot(input.roomId) };
    });
  }

  async send(input: RpcInput<typeof groups.groupSendRpc>) {
    await this.requireWritable(input.roomId);
    const text = (input.text ?? "").trim();
    const hasMedia = (input.images?.length ?? 0) > 0 || (input.attachments?.length ?? 0) > 0;
    if (!text && !hasMedia) throw new Error("消息内容与附件不能同时为空。");
    const bots = await this.host.bots();
    const botGroups = (await this.host.values())?.groups ?? [];
    const result = await this.dispatchGate(input.roomId, () => this.store.mutate(input.roomId, s => {
      requireOpen(s);
      if (input.clientMessageId && s.messages.some(m => m.kind === "user" && m.clientMessageId === input.clientMessageId)) return { dispatchedBotIds: [], awakenedBotIds: [] as string[] };
      const mentions = groups.resolveGroupMentions(text, s.room.members.map(m => ({ botId: m.botId, name: bots.find(b => b.id === m.botId)?.name ?? m.botId })), input.mentions);
      const dispatchedBotIds = groups.resolveTargetResponders(s.room, mentions);
      for (const id of dispatchedBotIds) {
        const bot = bots.find(b => b.id === id);
        if (!bot || bot.archived || this.host.isRemoteHost(bot.hostId)) throw new Error("目标成员不可用。");
      }
      resetChain(s, true);
      const messageAttachments = wireToComposerAttachments(input.images, input.attachments);
      const userMsg = this.store.append(s, {
        kind: "user",
        text,
        mentions,
        ...(messageAttachments.length ? { attachments: messageAttachments } : {}),
        ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
      });
      const awakenedBotIds: string[] = [];
      for (const id of dispatchedBotIds) {
        const member = s.room.members.find(m => m.botId === id)!;
        if (member.status === "sleeping") {
          member.status = "active"; awakenedBotIds.push(id);
          this.store.append(s, { kind: "system", text: `已唤醒 ${bots.find(b => b.id === id)?.name ?? id}` });
        }
        this.enqueue(s, id, undefined, { images: input.images, attachments: input.attachments }, bots, botGroups, "user", userMsg.id);
      }
      this.settlePendingBatches(s, bots, botGroups);
      return { dispatchedBotIds, awakenedBotIds };
    }));
    this.launch(() => this.flush(input.roomId));
    return { snapshot: await this.snapshot(input.roomId), ...result };
  }

  async setMemberModel(input: RpcInput<typeof groups.groupSetMemberModelRpc>) {
    return this.exclusive(`main:${input.roomId}:${input.botId}`, async () => {
      const current = await this.snapshot(input.roomId);
      requireOpen(current);
      const member = current.room.members.find(m => m.botId === input.botId);
      if (!member) throw new Error("成员不在本群。");
      const bot = await this.bot(input.botId);
      const normalizedOverride = normalizeModelOverride(input.modelOverride);

      const existing = member.agentId ? await this.host.requirePaseo().agents.ref(member.agentId).refresh() : null;
      if (!member.agentId || !existing) {
        await this.store.mutate(input.roomId, s => {
          requireOpen(s);
          const target = s.room.members.find(m => m.botId === input.botId);
          if (!target) throw new Error("成员不在本群。");
          target.modelOverride = normalizedOverride;
        });
        return { snapshot: await this.snapshot(input.roomId), mode: "persisted_only" as const, notice: null, partialWarning: null };
      }

      this.checkAgent(existing.agent.labels, input.roomId, bot.id, "main");
      const effectiveTarget = applyModelOverride(bot, normalizedOverride);
      const currentProvider = agentProvider(existing.agent as Parameters<typeof agentProvider>[0], bot.provider);

      if (currentProvider === effectiveTarget.provider) {
        const result = await setChatModel(this.host, this.requireBridge(), {
          agentId: member.agentId,
          modelId: effectiveTarget.model ?? null,
          thinkingOptionId: effectiveTarget.thinkingOptionId ?? null,
        });
        await this.store.mutate(input.roomId, s => {
          requireOpen(s);
          const target = s.room.members.find(m => m.botId === input.botId);
          if (!target) throw new Error("成员不在本群。");
          target.modelOverride = normalizedOverride;
        });
        return {
          snapshot: await this.snapshot(input.roomId),
          mode: "updated_in_place" as const,
          notice: result.notice,
          partialWarning: result.partialWarning,
        };
      }

      const hasPendingMessage = current.messages.some(m => m.kind === "bot" && m.senderBotId === input.botId && m.pending);
      if (
        existing.agent.status === "running" ||
        existing.agent.status === "initializing" ||
        (existing.agent.pendingPermissions?.length ?? 0) > 0 ||
        hasPendingMessage
      ) {
        throw new Error("该成员正在回复或等待审批，请等待本轮完成后再切换服务商。");
      }

      const agentId = randomUUID();
      // 创建回执可能丢失，宿主调用前先持久登记确定的 ID。
      await this.store.mutate(input.roomId, s => {
        requireOpen(s);
        if (!s.room.members.some(m => m.botId === input.botId)) throw new Error("成员不在本群。");
        runtime(s).retiredAgentIds.push(agentId);
      });
      const forkLibrary = member.canReadPriorSummary ? current.library : current.library.filter(a => current.messages.some(m => m.id === a.sourceMessageId && m.seq > member.visibleFromSeq));
      const forkContext = [
        this.buildGroupContextBlock(current, bot.id, await this.host.bots(), (await this.host.values())?.groups ?? [], "main"),
        member.canReadPriorSummary && current.room.rollingSummary && `群滚动摘要：\n${current.room.rollingSummary}`,
        forkLibrary.length && `Library 引用：\n${forkLibrary.map(a => `${a.title}: ${a.pathOrUrl}`).join("\n").slice(-8000)}`,
      ].filter(Boolean).join("\n\n");
      const forked = await forkChatWithModel(
        this.host,
        this.relay,
        this.requireBridge(),
        {
          botId: bot.id,
          sourceAgentId: member.agentId,
          provider: effectiveTarget.provider,
          model: effectiveTarget.model ?? null,
          thinkingOptionId: effectiveTarget.thinkingOptionId ?? null,
          modeId: effectiveTarget.modeId,
          title: current.room.name,
          prompt: `${forkContext}\n\nContinue from the attached conversation history. Briefly confirm you have the context and wait for my next instruction.`,
        },
        {
          agentId,
          // 首条 prompt 含群上下文块，Playbook 只按续聊提示匹配，避免块内 PRD/QA 等词误命中。
          playbookMessage: "Continue from the attached conversation history. Briefly confirm you have the context and wait for my next instruction.",
          groupContext: this.buildGroupContextBlock(current, bot.id, await this.host.bots(), (await this.host.values())?.groups ?? [], "main", { includeInstructions: false }),
          extraLabels: {
            [groups.ROOM_ID_LABEL]: input.roomId,
            [groups.ROOM_ROLE_LABEL]: "main",
          },
        },
      );
      let registered: "bound" | "missing" | "deleting" | "archived";
      try {
        registered = await this.store.mutate<typeof registered>(input.roomId, s => {
          const target = s.room.members.find(m => m.botId === input.botId);
          const unavailable = !target ? "missing" : this.deletedRooms.has(input.roomId) || this.deletingRoomIds.has(input.roomId) ? "deleting" : s.room.archivedAt ? "archived" : null;
          const retired = runtime(s).retiredAgentIds;
          if (!target || unavailable) {
            // 外部创建已经完成，先登记责任再报告竞争失败，删群等待此锁后可读到新 ID。
            for (const id of [member.agentId, forked.agentId]) if (id && !retired.includes(id)) retired.push(id);
            return unavailable ?? "missing";
          }
          if (target.agentId && !retired.includes(target.agentId)) retired.push(target.agentId);
          target.agentId = forked.agentId;
          target.modelOverride = normalizedOverride;
          target.summarySyncedForAgentId = forked.agentId;
          target.lastSyncedLibraryCount = forkLibrary.length;
          return "bound";
        });
      } catch (error) {
        // 磁盘冻结或提交失败时不能遗留未登记的新 Agent；补偿失败则冻结群并落盘待归档 ID。
        try { await this.archiveAgent(forked.agentId); }
        catch (archiveError) {
          await this.store.markDeleting(input.roomId, [member.agentId, forked.agentId]);
          throw archiveError;
        }
        throw error;
      }
      if (registered === "missing") throw new Error("成员不在本群，新会话已登记等待归档。");
      if (registered === "archived") throw new Error("协作群已归档，新会话已登记等待归档。");
      return {
        snapshot: await this.snapshot(input.roomId),
        mode: "forked" as const,
        notice: registered === "deleting" ? "协作群正在删除，新会话已登记等待归档。" : null,
        partialWarning: null,
      };
    });
  }

  private buildGroupContextBlock(
    snapshot: GroupRoomSnapshot,
    selfBotId: string,
    bots: readonly Bot[],
    botGroups: readonly BotGroup[],
    role: "main" | "thread" = "main",
    { includeInstructions = true }: { includeInstructions?: boolean } = {},
  ): string {
    const primaryBot = snapshot.room.primaryBotId ? bots.find(b => b.id === snapshot.room.primaryBotId) : null;
    const primaryName = primaryBot?.name ?? snapshot.room.primaryBotId ?? "未指定";
    const autonomyLine = snapshot.room.autonomyMode === "full_auto"
      ? "全自动跑到底（full_auto）—— 用户下达目标后，除非遇到阻塞性歧义、危险权限审批或最终交付，全程跨组自主拆解、派发并推进到底。"
      : "节点确认后全自动（milestone_auto）—— 需求澄清/方案/PRD 等跨阶段拍板节点请用户确认；一旦用户确认进入执行阶段，后续研发拆解、实现、联调、Review/QA 与回归修复全链路自主接力直到最终验收交付，不再中途停下等待用户手动流转。";
    const rosterLines = snapshot.room.members.map(member => {
      const bot = bots.find(b => b.id === member.botId);
      const name = bot?.name ?? member.botId;
      const groupNames = botGroups.filter(g => g.memberIds.includes(member.botId)).map(g => g.name);
      const groupLabel = groupNames.length ? groupNames.join("/") : "未分组";
      const statusLabel = member.status === "sleeping" ? "休眠" : "在席";
      const tags: string[] = [];
      if (member.botId === snapshot.room.primaryBotId) tags.push("主控");
      if (member.botId === selfBotId) tags.push("自己");
      const rawDesc = bot?.title?.trim() || bot?.description?.trim() || "";
      const roleDesc = rawDesc.replace(/\s+/g, " ").slice(0, 80);
      return `  - ${name}（botId: ${member.botId}｜分组: ${groupLabel}｜状态: ${statusLabel}${tags.length ? `｜${tags.join("、")}` : ""}）${roleDesc ? `：${roleDesc}` : ""}`;
    });
    const toolBoundaryRule = role === "thread"
      ? "  2. 严禁对同群成员调用 `propose_transfer`；当前处于工作线程内，已禁用 `ask_bot`，请仅使用 `group_delegate` 向同群成员派发或直接向发起方汇总结果。"
      : "  2. 严禁对同群成员调用 `propose_transfer` 或 `ask_bot`；仅当需要委派不在本群内的团队专员时，才使用 `ask_bot`。";
    return [
      "当前协作群实时上下文：",
      `- 群名：${snapshot.room.name}`,
      `- 自治模式：${autonomyLine}`,
      `- 当前主控人：${primaryName}`,
      "- 本群实时成员花名册：",
      ...rosterLines,
      "- 自主编排协议（必须严格遵守）：",
      "  1. 同群成员间流转（含跨组交接、并行派发实现/审查/测试等）必须直接调用 `group_delegate`，严禁在回复中要求用户手动 `@` 同群成员或复制指令传话。",
      toolBoundaryRule,
      "  3. 请按当前自治模式自主推进闭环；仅当整个任务已完全闭环交付、或遇到需用户拍板的阻塞项/里程碑确认节点时，再向用户汇报。",
      "  4. 若你是团队负责人（Chief of Staff），且本群花名册中存在对口专员（如后端/前端/设计/调研/QA），在主线或工作线程接到多模块、跨端或需独立审查的任务时，应优先定好契约并并行调用 `group_delegate` 给同群对口专员执行（编排器会自动等本批全部完成后续跑你的线程进行集成联调与验收），不要无故一人包办全部编码实现。",
      ...(includeInstructions ? ["", this.instructionsBlock(snapshot.room.instructions)] : []),
    ].join("\n");
  }

  private instructionsBlock(instructions: string) {
    return `本群专属指令（仅在当前协作群生效，以本条为准）：\n${instructions.trim() || "（当前未设置）"}`;
  }

  private buildBatchReceipt(batchThreads: readonly GroupThread[], bots: readonly Bot[]): string {
    const lines = batchThreads.map((item, index) => {
      const botName = bots.find(b => b.id === item.targetBotId)?.name ?? item.targetBotId;
      const statusLabel = item.status === "finished"
        ? "已完成"
        : item.status === "error"
          ? "【执行失败】"
          : "已取消";
      const detail = item.status === "error"
        ? `错误信息：${item.error || item.summaryReply || "未知错误"}`
        : item.status === "canceled"
          ? "该工作线程已取消。"
          : (item.summaryReply || "未提供回复");
      return `${index + 1}. 【${item.title}】执行者：${botName}｜状态：${statusLabel}\n${detail}`;
    });
    const header = batchThreads.length > 1
      ? `本批次并行委派的 ${batchThreads.length} 个工作线程已全部结束：`
      : `委派工作线程「${batchThreads[0]!.title}」已结束：`;
    const directive = [
      "请审阅以上交付结果并直接推进下一环节：",
      "- 若存在【执行失败】项，请评估原因并直接调用 `group_delegate` 重试或指派修复；",
      "- 若需同群成员继续联调、实现、代码审查或 QA 验收，请直接调用 `group_delegate` 派发，严禁要求用户手动 `@` 同群成员；",
      "- 仅当整个任务已完全闭环交付，或遇到需用户拍板的阻塞项/里程碑确认节点时，再向用户做最终汇报。",
    ].join("\n");
    return `${header}\n\n${lines.join("\n\n")}\n\n${directive}`;
  }

  private hasPendingChildren(s: GroupRoomSnapshot, thread: GroupThread): boolean {
    if (thread.status === "canceled") return false;
    const state = runtime(s);
    const chainId = state.threadChains[thread.id];
    if (!chainId) return false;
    if (state.parentContinuations.some(c => c.parentThreadId === thread.id && c.chainId === chainId && !c.sent && !c.canceled)) {
      return true;
    }
    return s.threads.some(child => {
      if (child.parentThreadId !== thread.id) return false;
      if (state.threadChains[child.id] !== chainId) return false;
      if (!child.endedAt) return true;
      if (child.status === "canceled") return false;
      if (!state.threadDispatched[child.id] && child.status === "error" && child.endedAt !== null) return false;
      const childBatchKey = child.batchId ? `${chainId}:${child.batchId}` : `legacy:${child.id}`;
      return !state.dispatchedBatches[childBatchKey];
    });
  }

  private isThreadSettled(s: GroupRoomSnapshot, thread: GroupThread): boolean {
    if (thread.endedAt === null) return false;
    if (thread.status !== "finished" && thread.status !== "error" && thread.status !== "canceled") return false;
    return !this.hasPendingChildren(s, thread);
  }

  private settleBatchIfReady(
    s: GroupRoomSnapshot,
    triggerThread: GroupThread,
    bots: readonly Bot[],
    botGroups: readonly BotGroup[],
  ): boolean {
    const state = runtime(s);
    const chain = s.room.relayChain;
    const threadChainId = state.threadChains[triggerThread.id];
    if (!chain || threadChainId !== chain.chainId || chain.capped || s.room.archivedAt) return false;

    const batchKey = triggerThread.batchId ? `${chain.chainId}:${triggerThread.batchId}` : `legacy:${triggerThread.id}`;
    if (state.dispatchedBatches[batchKey]) return false;
    if (triggerThread.batchId === null && !state.pendingLegacyThreads[triggerThread.id]) return false;

    const batchThreads = triggerThread.batchId
      ? s.threads.filter(item => item.batchId === triggerThread.batchId && state.threadChains[item.id] === chain.chainId)
      : [triggerThread];
    if (!batchThreads.length || !batchThreads.every(item => this.isThreadSettled(s, item))) return false;

    const clearActiveBatch = () => {
      if (!triggerThread.batchId) return;
      for (const [activeKey, activeBatchId] of Object.entries(state.activeBatches)) {
        if (activeBatchId === triggerThread.batchId) delete state.activeBatches[activeKey];
      }
    };
    const parentThreadId = triggerThread.parentThreadId ?? batchThreads.find(item => item.parentThreadId)?.parentThreadId ?? null;

    if (batchThreads.every(item => item.status === "canceled")) {
      state.dispatchedBatches[batchKey] = true;
      clearActiveBatch();
      delete state.pendingLegacyThreads[triggerThread.id];
      const parent = parentThreadId ? s.threads.find(item => item.id === parentThreadId) : null;
      if (parent && parent.status !== "canceled" && this.isThreadSettled(s, parent)) {
        return this.settleBatchIfReady(s, parent, bots, botGroups);
      }
      return false;
    }

    if (s.room.autoRelayPaused) return false;

    if (parentThreadId) {
      state.dispatchedBatches[batchKey] = true;
      clearActiveBatch();
      delete state.pendingLegacyThreads[triggerThread.id];
      const parent = s.threads.find(item => item.id === parentThreadId);
      if (!parent || parent.status === "canceled" || state.threadChains[parent.id] !== chain.chainId) return false;
      const parentMember = s.room.members.find(m => m.botId === parent.targetBotId);
      // 若父目标仍在群内，按其当前可见范围过滤子项；若已离群，仍保留 continuation 以便父会话不可用时按原发起者/主控可见范围降级。
      const visibleBatchThreads = parentMember
        ? batchThreads.filter(item => (s.messages.find(m => m.id === item.sourceMessageId)?.seq ?? 0) > parentMember.visibleFromSeq)
        : batchThreads;
      if (parentMember && !visibleBatchThreads.length) return false;
      const receipt = this.buildBatchReceipt(visibleBatchThreads, bots);
      parent.status = "running";
      parent.endedAt = null;
      parent.error = null;
      parent.steerGeneration++;
      const continuationId = randomUUID();
      const groupContext = this.buildGroupContextBlock(s, parent.targetBotId, bots, botGroups, "thread");
      const prompt = `父线程续跑代次：${parent.steerGeneration}（${continuationId}）\n\n${groupContext}\n\n${receipt}`;
      state.threadInputs[parent.id] = { generation: parent.steerGeneration, prompt };
      this.threadCard(s, parent);
      state.parentContinuations.push({
        id: continuationId,
        parentThreadId: parent.id,
        batchId: triggerThread.batchId ?? batchKey,
        prompt,
        generation: parent.steerGeneration,
        receipt,
        chainId: chain.chainId,
        sent: false,
        canceled: false,
      });
      return true;
    }

    const requesterBotId = triggerThread.requesterBotId ?? batchThreads.find(item => item.requesterBotId)?.requesterBotId ?? null;
    const targetMember = (requesterBotId ? s.room.members.find(m => m.botId === requesterBotId) : null)
      ?? s.room.members.find(m => m.botId === s.room.primaryBotId)
      ?? null;
    // 主线接收人休眠时暂缓结算批次，避免标为已派发后入队空转导致唤醒丢单。
    if (targetMember && targetMember.status === "sleeping") return false;
    state.dispatchedBatches[batchKey] = true;
    clearActiveBatch();
    delete state.pendingLegacyThreads[triggerThread.id];
    const visibleThreads = targetMember ? batchThreads.filter(item =>
      (s.messages.find(m => m.id === item.sourceMessageId)?.seq ?? 0) > targetMember.visibleFromSeq,
    ) : [];
    if (targetMember && visibleThreads.length) {
      this.enqueue(s, targetMember.botId, this.buildBatchReceipt(visibleThreads, bots), undefined, bots, botGroups, "auto_relay");
      return true;
    }
    return false;
  }

  private settlePendingBatches(s: GroupRoomSnapshot, bots: readonly Bot[], botGroups: readonly BotGroup[]): boolean {
    const state = runtime(s);
    const chainId = s.room.relayChain?.chainId;
    if (!chainId || s.room.autoRelayPaused || s.room.archivedAt || s.room.relayChain?.capped) return false;
    let settledAny = false;
    const seenBatchKeys = new Set<string>();
    for (const thread of s.threads) {
      if (state.threadChains[thread.id] !== chainId) continue;
      if (thread.batchId === null && !state.pendingLegacyThreads[thread.id]) continue;
      const batchKey = thread.batchId ? `${chainId}:${thread.batchId}` : `legacy:${thread.id}`;
      if (seenBatchKeys.has(batchKey) || state.dispatchedBatches[batchKey]) continue;
      seenBatchKeys.add(batchKey);
      if (this.settleBatchIfReady(s, thread, bots, botGroups)) settledAny = true;
    }
    return settledAny;
  }

  private enqueue(
    s: GroupRoomSnapshot,
    botId: string,
    instruction?: string,
    media?: { images?: WireImage[]; attachments?: WireAttachment[] },
    bots: readonly Bot[] = [],
    botGroups: readonly BotGroup[] = [],
    kind: z.infer<typeof JobSchema>["kind"] = "user",
    replyToMessageId?: string,
  ) {
    const member = s.room.members.find(m => m.botId === botId);
    if (!member || member.status !== "active") return;
    const state = runtime(s);
    const seq = s.messages.at(-1)?.seq ?? 0;
    member.agentId ??= randomUUID();
    const previous = Math.max(member.visibleFromSeq, state.jobs.filter(j => j.botId === botId && !j.canceled).at(-1)?.seq ?? member.lastSyncedSeq);
    const deltaText = mainText(s, previous, seq) || ((media?.images?.length || media?.attachments?.length) ? ATTACHMENT_FALLBACK_TEXT : "");
    const groupContext = this.buildGroupContextBlock(s, botId, bots, botGroups, "main");
    const promptTail = [
      instruction,
      `主群增量消息：\n${deltaText}`,
    ].filter(Boolean).join("\n\n");
    const prompt = [groupContext, promptTail].filter(Boolean).join("\n\n");
    const pending = this.store.append(s, { kind: "bot", text: "", senderBotId: botId, sourceAgentId: member.agentId ?? null, pending: true, replyToMessageId });
    state.jobs.push({
      id: pending.id,
      botId,
      agentId: member.agentId,
      prompt: `群任务标识：${pending.id}\n\n${prompt}`,
      promptTail,
      replyToMessageId,
      playbookMessage: s.messages.filter(m => !m.pending && m.kind === "user" && m.seq > previous && m.seq <= seq).map(m => m.text.trim()).filter(Boolean).join("\n\n"),
      seq,
      chainId: s.room.relayChain?.chainId ?? "",
      kind,
      sent: false,
      canceled: false,
      ...(media?.images?.length ? { images: media.images } : {}),
      ...(media?.attachments?.length ? { attachments: media.attachments } : {}),
    });
  }

  private async flush(roomId: string) {
    return this.roomWork(roomId, async () => {
    const snapshot = await this.snapshot(roomId);
    const pendingParentIds = [...new Set(
      runtime(snapshot).parentContinuations.filter(c => !c.sent && !c.canceled).map(c => c.parentThreadId),
    )];
    await Promise.all(pendingParentIds.map(parentThreadId => this.exclusive(`thread:${roomId}:${parentThreadId}`, async () => {
      for (;;) {
        if (this.stopped || this.deletedRooms.has(roomId) || this.deletingRoomIds.has(roomId)) return;
        const current = await this.snapshot(roomId);
        const cont = runtime(current).parentContinuations.find(c => c.parentThreadId === parentThreadId && !c.sent && !c.canceled);
        if (!cont) return;
        const parent = current.threads.find(t => t.id === cont.parentThreadId);
        if (
          !parent
          || parent.status === "canceled"
          || current.room.archivedAt
          || current.room.relayChain?.chainId !== cont.chainId
          || current.room.relayChain?.capped
        ) {
          await this.store.mutate(roomId, s => {
            const state = runtime(s);
            const found = state.parentContinuations.find(c => c.id === cont.id);
            if (found) found.canceled = true;
            const p = s.threads.find(t => t.id === cont.parentThreadId);
            if (p && p.status === "running" && p.endedAt === null
              && !state.parentContinuations.some(c => c.parentThreadId === p.id && !c.sent && !c.canceled)) {
              p.status = "canceled";
              p.endedAt = now();
              this.threadCard(s, p);
            }
          });
          continue;
        }
        if (current.room.autoRelayPaused) break;
        const ref = this.host.requirePaseo().agents.ref(parent.agentId);
        const existing = await ref.refresh();
        if (!existing?.agent || existing.agent.archivedAt) {
          const bots = await this.host.bots();
          const botGroups = (await this.host.values())?.groups ?? [];
          const deferred = await this.store.mutate(roomId, s => {
            const state = runtime(s);
            const found = state.parentContinuations.find(c => c.id === cont.id);
            const p = s.threads.find(t => t.id === parent.id);
            const fallbackMember = (p?.targetBotId ? s.room.members.find(m => m.botId === p.targetBotId) : null)
              ?? (p?.requesterBotId ? s.room.members.find(m => m.botId === p.requesterBotId) : null)
              ?? s.room.members.find(m => m.botId === s.room.primaryBotId)
              ?? null;
            if (p && !p.endedAt) {
              p.status = "error";
              p.error = "父线程底层会话不可用，等待降级回流主线。";
              p.endedAt = now();
              this.threadCard(s, p);
            }
            if (!found || found.sent || found.canceled) return false;
            if (!p || p.status === "canceled" || s.room.archivedAt || s.room.relayChain?.chainId !== found.chainId || s.room.relayChain?.capped) {
              found.canceled = true;
              return false;
            }
            if (s.room.autoRelayPaused || fallbackMember?.status === "sleeping") return true;
            found.canceled = true;
            const visibleThreads = fallbackMember ? s.threads.filter(t =>
              t.parentThreadId === p.id && (t.batchId ?? `legacy:${t.id}`) === cont.batchId
              && state.threadChains[t.id] === found.chainId
              && (s.messages.find(m => m.id === t.sourceMessageId)?.seq ?? 0) > fallbackMember.visibleFromSeq,
            ) : [];
            if (fallbackMember && visibleThreads.length) {
              const parentSourceSeq = s.messages.find(m => m.id === p.sourceMessageId)?.seq ?? 0;
              const parentDesc = parentSourceSeq > fallbackMember.visibleFromSeq ? `原父线程「${p.title}」` : "原父线程";
              this.enqueue(s, fallbackMember.botId,
                `【父线程降级回流】${parentDesc}的底层会话不可用（已归档或已失效），现将子线程汇总结果降级回流至你的主线会话，请继续推进：\n\n${this.buildBatchReceipt(visibleThreads, bots)}`,
                undefined, bots, botGroups, "auto_relay");
            }
            return false;
          });
          if (deferred) break;
          continue;
        }
        this.checkAgent(existing.agent.labels, roomId, parent.targetBotId, "thread", parent.id);
        const bots = await this.host.bots();
        const botGroups = (await this.host.values())?.groups ?? [];
        const outcome = await this.dispatchGate(roomId, async () => {
          if (this.stopped || this.deletedRooms.has(roomId) || this.deletingRoomIds.has(roomId)) return "stop" as const;
          const latestSnap = await this.snapshot(roomId);
          const latestState = runtime(latestSnap);
          const latestCont = latestState.parentContinuations.find(c => c.id === cont.id);
          if (!latestCont || latestCont.sent || latestCont.canceled) return "continue" as const;
          const latestParent = latestSnap.threads.find(t => t.id === cont.parentThreadId);
          const parentMember = latestParent ? latestSnap.room.members.find(m => m.botId === latestParent.targetBotId) : null;
          if (!latestParent || !parentMember || latestParent.status === "canceled" || latestSnap.room.archivedAt
            || latestSnap.room.relayChain?.chainId !== latestCont.chainId || latestSnap.room.relayChain?.capped) {
            await this.store.mutate(roomId, s => {
              const state = runtime(s);
              const found = state.parentContinuations.find(c => c.id === cont.id);
              if (found) found.canceled = true;
              const p = s.threads.find(t => t.id === cont.parentThreadId);
              if (p && p.status === "running" && p.endedAt === null
                && !state.parentContinuations.some(c => c.parentThreadId === p.id && !c.sent && !c.canceled)) {
                p.status = "canceled";
                p.endedAt = now();
                this.threadCard(s, p);
              }
            });
            return "continue" as const;
          }
          if (latestSnap.room.autoRelayPaused) return "break" as const;
          let promptToSend = latestCont.prompt;
          if (latestCont.receipt !== undefined) {
            const gen = latestCont.generation ?? latestParent.steerGeneration;
            const visibleBatch = latestSnap.threads.filter(t =>
              t.parentThreadId === latestParent.id
              && (t.batchId ?? `legacy:${t.id}`) === latestCont.batchId
              && latestState.threadChains[t.id] === latestCont.chainId
              && (latestSnap.messages.find(m => m.id === t.sourceMessageId)?.seq ?? 0) > parentMember.visibleFromSeq,
            );
            if (!visibleBatch.length) {
              await this.store.mutate(roomId, s => {
                const state = runtime(s);
                const found = state.parentContinuations.find(c => c.id === cont.id);
                if (found) found.canceled = true;
                const p = s.threads.find(t => t.id === cont.parentThreadId);
                if (p && p.status === "running" && p.endedAt === null
                  && !state.parentContinuations.some(c => c.parentThreadId === p.id && !c.sent && !c.canceled)) {
                  p.status = "canceled";
                  p.endedAt = now();
                  this.threadCard(s, p);
                }
              });
              return "continue" as const;
            }
            const receipt = this.buildBatchReceipt(visibleBatch, bots);
            const groupContext = this.buildGroupContextBlock(latestSnap, latestParent.targetBotId, bots, botGroups, "thread");
            const nextPrompt = `父线程续跑代次：${gen}（${latestCont.id}）\n\n${groupContext}\n\n${receipt}`;
            if (nextPrompt !== latestCont.prompt) {
              promptToSend = nextPrompt;
              await this.store.mutate(roomId, s => {
                const state = runtime(s);
                const found = state.parentContinuations.find(c => c.id === cont.id);
                if (found && !found.sent && !found.canceled) {
                  found.prompt = nextPrompt;
                  found.receipt = receipt;
                  state.threadInputs[latestParent.id] = { generation: gen, prompt: nextPrompt };
                }
              });
            }
          }
          await ref.send(promptToSend, { messageId: cont.id, activeTurnBehavior: "steer" });
          await this.store.mutate(roomId, s => {
            const found = runtime(s).parentContinuations.find(c => c.id === cont.id);
            if (found) found.sent = true;
          });
          return "sent" as const;
        });
        if (outcome === "stop") return;
        if (outcome === "break") break;
      }
    }).catch(error => { console.error("协作群父线程待发任务失败，保留发件记录", roomId, parentThreadId, error); })));

    const latest = await this.snapshot(roomId);
    await Promise.all(latest.room.members.map(member => this.exclusive(`main:${roomId}:${member.botId}`, async () => {
      for (;;) {
        if (this.stopped || this.deletedRooms.has(roomId) || this.deletingRoomIds.has(roomId)) return;
        const current = await this.snapshot(roomId);
        const job = runtime(current).jobs.find(j => j.botId === member.botId && !j.sent && !j.canceled);
        if (!job) return;
        if (runtime(current).jobs.some(j => j.botId === member.botId && j.sent && !j.canceled)) break;
        const target = current.room.members.find(m => m.botId === job.botId);
        if (job.kind === "auto_relay") {
          if (!target || current.room.relayChain?.chainId !== job.chainId || current.room.archivedAt || current.room.relayChain?.capped) {
            await this.store.mutate(roomId, s => {
              const found = runtime(s).jobs.find(j => j.id === job.id);
              if (found) found.canceled = true;
              const message = s.messages.find(m => m.id === job.id);
              if (message) { message.pending = false; message.text = "派发已取消。"; }
            });
            continue;
          }
          if (current.room.autoRelayPaused || target.status === "sleeping") break;
        } else if (!target || target.status === "sleeping" || current.room.archivedAt || (current.room.relayChain?.capped && job.chainId === current.room.relayChain.chainId)) {
          await this.store.mutate(roomId, s => {
            const found = runtime(s).jobs.find(j => j.id === job.id); if (found) found.canceled = true;
            const message = s.messages.find(m => m.id === job.id); if (message) { message.pending = false; message.text = "派发已取消。"; }
          });
          continue;
        }
        const [bot, bots, values] = await Promise.all([this.bot(job.botId), this.host.bots(), this.host.values()]);
        const botGroups = values?.groups ?? [];
        const ref = this.host.requirePaseo().agents.ref(job.agentId);
        const existing = await ref.refresh();
        const images = job.images?.length ? job.images.map(({ data, mimeType }) => ({ data, mimeType })) : undefined;
        const attachments = job.attachments?.length ? job.attachments : undefined;
        const outcome = await this.dispatchGate(roomId, async () => {
          if (this.stopped || this.deletedRooms.has(roomId) || this.deletingRoomIds.has(roomId)) return "stop" as const;
          const latestSnap = await this.snapshot(roomId);
          const found = runtime(latestSnap).jobs.find(j => j.id === job.id);
          if (!found || found.sent || found.canceled) return "continue" as const;
          const latestTarget = latestSnap.room.members.find(m => m.botId === found.botId);
          if (found.kind === "auto_relay") {
            if (!latestTarget || latestSnap.room.archivedAt || latestSnap.room.relayChain?.chainId !== found.chainId || latestSnap.room.relayChain?.capped) {
              await this.store.mutate(roomId, s => {
                const j = runtime(s).jobs.find(item => item.id === job.id);
                if (j) j.canceled = true;
                const message = s.messages.find(m => m.id === job.id);
                if (message) { message.pending = false; message.text = "派发已取消。"; }
              });
              return "continue" as const;
            }
            if (latestSnap.room.autoRelayPaused || latestTarget.status === "sleeping") return "break" as const;
          } else if (!latestTarget || latestTarget.status === "sleeping" || latestSnap.room.archivedAt
            || (latestSnap.room.relayChain?.capped && found.chainId === latestSnap.room.relayChain.chainId)) {
            await this.store.mutate(roomId, s => {
              const j = runtime(s).jobs.find(item => item.id === job.id);
              if (j) j.canceled = true;
              const message = s.messages.find(m => m.id === job.id);
              if (message) { message.pending = false; message.text = "派发已取消。"; }
            });
            return "continue" as const;
          }
          const groupContext = this.buildGroupContextBlock(latestSnap, found.botId, bots, botGroups, "main");
          const currentAgent = existing ?? await ref.refresh();
          const initialDelivered = currentAgent?.agent.labels?.[INITIAL_MESSAGE_LABEL] === job.id;
          if (!initialDelivered && (currentAgent?.agent.status === "running" || currentAgent?.agent.status === "initializing"
            || currentAgent?.agent.activeTurn || currentAgent?.agent.pendingPermissions?.length)) return "break" as const;
          const library = latestTarget.canReadPriorSummary ? latestSnap.library : latestSnap.library.filter(a => latestSnap.messages.some(m => m.id === a.sourceMessageId && m.seq > latestTarget.visibleFromSeq));
          const firstSync = latestTarget.summarySyncedForAgentId !== found.agentId;
          const newLibrary = library.slice(firstSync ? 0 : latestTarget.lastSyncedLibraryCount ?? 0);
          const includesSummary = !!(firstSync && latestTarget.canReadPriorSummary && latestSnap.room.rollingSummary);
          const promptToSend = initialDelivered ? found.prompt : found.promptTail === undefined ? found.prompt : `群任务标识：${found.id}\n\n${[
            groupContext,
            includesSummary && `群滚动摘要：\n${latestSnap.room.rollingSummary}`,
            found.promptTail,
            newLibrary.length && `Library 引用：\n${newLibrary.map(a => `${a.title}: ${a.pathOrUrl}`).join("\n").slice(-8000)}`,
          ].filter(Boolean).join("\n\n")}`;
          if (!initialDelivered && (promptToSend !== found.prompt || found.includesSummary !== includesSummary || found.libraryCount !== library.length)) {
            await this.store.mutate(roomId, s => {
              const j = runtime(s).jobs.find(item => item.id === job.id);
              if (j && !j.sent && !j.canceled) { j.prompt = promptToSend; j.includesSummary = includesSummary; j.libraryCount = library.length; }
            });
          }
          if (currentAgent) {
            this.checkAgent(currentAgent.agent.labels, roomId, bot.id, "main");
            // 首次创建携带不可变消息标签；恢复时不把已经原子提交的初始 prompt 再发送一次。
            if (currentAgent.agent.labels?.[INITIAL_MESSAGE_LABEL] !== job.id) {
              await ref.send(promptToSend, {
                messageId: job.id,
                activeTurnBehavior: "steer",
                ...(images ? { images } : {}),
                ...(attachments ? { attachments } : {}),
              });
            }
          } else {
            await startChat(this.host, this.relay, bot, {
              agentId: job.agentId,
              title: latestSnap.room.name,
              prompt: promptToSend,
              playbookMessage: found.playbookMessage ?? "",
              labels: { [groups.ROOM_ID_LABEL]: roomId, [groups.ROOM_ROLE_LABEL]: "main", [INITIAL_MESSAGE_LABEL]: job.id },
              ...(images ? { images } : {}),
              ...(attachments ? { attachments } : {}),
              modelOverride: latestTarget.modelOverride ?? null,
              groupContext: this.buildGroupContextBlock(latestSnap, found.botId, bots, botGroups, "main", { includeInstructions: false }),
            });
          }
          await this.store.mutate(roomId, s => {
            const j = runtime(s).jobs.find(item => item.id === job.id); if (j) j.sent = true;
            const m = s.room.members.find(item => item.botId === job.botId);
            if (m && m.agentId === job.agentId) {
              m.lastSyncedSeq = Math.max(m.lastSyncedSeq, job.seq);
              const previousCount = m.summarySyncedForAgentId === job.agentId ? m.lastSyncedLibraryCount ?? 0 : 0;
              m.summarySyncedForAgentId = job.agentId;
              m.lastSyncedLibraryCount = Math.max(previousCount, initialDelivered ? found.libraryCount ?? 0 : library.length);
            }
          });
          return "sent" as const;
        });
        if (outcome === "stop") return;
        if (outcome === "break") break;
      }
    }).catch(error => { console.error("协作群成员待发任务失败，保留发件记录", roomId, member.botId, error); })));
    });
  }

  private checkAgent(labels: Record<string, string> | undefined, roomId: string, botId: string, role: string, threadId?: string) {
    if (labels?.[BOT_LABEL] !== botId || labels[groups.ROOM_ID_LABEL] !== roomId || labels[groups.ROOM_ROLE_LABEL] !== role || (threadId && labels[groups.ROOM_THREAD_ID_LABEL] !== threadId)) throw new Error("群内会话归属不匹配。");
  }

  async delegateThread(
    caller: { botId: string; agentId: string },
    input: { bot: string; title: string; brief: string; artifact_refs?: string[]; idempotency_key?: string; wait_for_batch?: boolean },
  ): Promise<GroupThread> {
    const source = await this.host.chatOf(caller.agentId);
    const roomId = source?.labels[groups.ROOM_ID_LABEL];
    if (!roomId || source.botId !== caller.botId) throw new Error("只能在群内会话派发任务。");
    await this.requireWritable(roomId);
    if ((await this.bot(caller.botId)).contactBots === "off") throw new Error("当前成员禁止联系其他 Bot。");
    const cap = (await this.host.values())?.ui?.groupLoopCap ?? groups.DEFAULT_GROUP_LOOP_CAP;
    const target = (await this.host.bots()).find(b => b.id === input.bot || b.name === input.bot);
    if (!target || target.id === caller.botId) throw new Error("请选择同群其他成员。");
    await this.bot(target.id);
    const threadId = `thread-${randomUUID()}`;
    return this.exclusive(`delegate:${roomId}`, async () => {
      const thread = await this.store.mutate(roomId, s => {
        requireOpen(s);
        if (!s.room.members.some(m => m.botId === caller.botId) || !s.room.members.some(m => m.botId === target.id)) throw new Error("派发双方必须仍在本群。");
        const role = source.labels[groups.ROOM_ROLE_LABEL];
        const parentThreadId = role === "thread" ? (source.labels[groups.ROOM_THREAD_ID_LABEL] ?? null) : null;
        if (role === "main" && !s.room.members.some(m => m.botId === caller.botId && m.agentId === caller.agentId)) throw new Error("无效的群主线会话。");
        if (role === "thread" && (!parentThreadId || !s.threads.some(t => t.agentId === caller.agentId && t.id === parentThreadId && t.status === "running"))) throw new Error("无效的群工作线程。");
        if (role !== "main" && role !== "thread") throw new Error("无效的群角色。");

        // 线程树嵌套深度校验：主线发起为第 1 层，沿 parentThreadId 向上追溯防环。
        let treeDepth = 1;
        if (parentThreadId) {
          let cursor: string | null = parentThreadId;
          const visited = new Set<string>();
          while (cursor) {
            if (visited.has(cursor)) throw new Error("工作线程嵌套关系异常，请直接收敛汇报。");
            visited.add(cursor);
            treeDepth++;
            const parent = s.threads.find(t => t.id === cursor);
            cursor = parent?.parentThreadId ?? null;
          }
        }
        if (treeDepth > groups.MAX_THREAD_TREE_DEPTH) {
          throw new Error(`工作线程嵌套深度已达上限（${groups.MAX_THREAD_TREE_DEPTH} 层），请勿继续向下派发，请直接收敛当前结果并向上级汇报。`);
        }

        const state = runtime(s);
        if (!s.room.relayChain) resetChain(s);
        const chainId = s.room.relayChain!.chainId;
        const requestKey = createHash("sha256").update(JSON.stringify([caller.agentId, target.id, input.idempotency_key ?? [input.title, input.brief, input.artifact_refs ?? [], chainId]])).digest("hex");
        let previous = s.threads.find(t => t.id === state.threadRequests[requestKey]);
        if (previous?.endedAt && !input.idempotency_key && (previous.status !== "error" || state.threadDispatched[previous.id])) previous = undefined;
        if (previous && (input.idempotency_key || !previous.endedAt || (!state.threadDispatched[previous.id] && previous.status === "error"))) {
          if (previous.title !== input.title || previous.brief !== input.brief || JSON.stringify(previous.artifactRefs) !== JSON.stringify(input.artifact_refs ?? [])) throw new Error("幂等键已用于不同的委派任务。");
          if (previous.status !== "error" || state.threadDispatched[previous.id]) return structuredClone(previous);
        }
        if (s.room.relayChain?.capped) throw new Error("已触发协作轮次上限，请等待用户拍板。");
        const chain = role === "thread" ? state.threadChains[parentThreadId!] : chainId;
        if (chain && chain !== chainId) throw new Error("旧轮次线程不得继续自动派发。");

        // 同发起者同轮次连续派发（wait_for_batch !== false）复用同一 batchId，并行仅消耗 1 轮 depth。
        const waitForBatch = input.wait_for_batch !== false;
        const activeKey = `${chainId}:${caller.agentId}`;
        let batchId: string;
        let consumeDepth = false;
        if (previous?.batchId && !state.dispatchedBatches[`${chainId}:${previous.batchId}`]) {
          batchId = previous.batchId;
          const hasBatchPeer = s.threads.some(
            item => item.id !== previous!.id
              && item.batchId === batchId
              && state.threadChains[item.id] === chainId
              && (state.threadDispatched[item.id] || state.threadReservations[item.id] || item.status === "running" || item.status === "permission" || item.status === "finished"),
          );
          consumeDepth = !hasBatchPeer;
        } else if (waitForBatch) {
          const existingBatchId = state.activeBatches[activeKey];
          if (existingBatchId && !state.dispatchedBatches[`${chainId}:${existingBatchId}`]) {
            batchId = existingBatchId;
          } else {
            batchId = `batch-${randomUUID()}`;
            consumeDepth = true;
          }
        } else {
          batchId = `solo-${randomUUID()}`;
          consumeDepth = true;
        }

        const batchKey = `${chainId}:${batchId}`;
        consumeDepth ||= state.batchRounds[batchKey] === undefined;
        if (consumeDepth) {
          if (s.room.relayChain!.depth >= cap) {
            s.room.relayChain!.capped = true; s.room.relayChain!.cappedAt = now();
            s.room.needsYou = true; s.room.needsYouReason = "loop_cap";
            const alert = this.store.append(s, { kind: "loop_cap_alert", text: `已达 Bot 间连续协作上限（${cap} 轮），等待你拍板。` });
            alert.unreadSeq = allocateUnreadSeq(s);
            return null;
          }
          s.room.relayChain!.depth++;
          state.batchRounds[batchKey] = s.room.relayChain!.depth;
          if (waitForBatch) state.activeBatches[activeKey] = batchId;
        }
        const relayRound = state.batchRounds[batchKey] ?? s.room.relayChain!.depth;

        const member = s.room.members.find(m => m.botId === target.id)!;
        if (member.status === "sleeping") {
          member.status = "active";
          this.store.append(s, { kind: "system", text: `已唤醒 ${target.name}` });
        }
        const at = now();
        const thread = previous ?? groups.GroupThreadSchema.parse({
          id: threadId,
          roomId,
          requesterBotId: caller.botId,
          requesterAgentId: caller.agentId,
          parentThreadId,
          batchId,
          relayRound,
          targetBotId: target.id,
          agentId: randomUUID(),
          title: input.title,
          brief: input.brief,
          artifactRefs: input.artifact_refs ?? [],
          createdAt: at,
          updatedAt: at,
        });
        thread.requesterAgentId = caller.agentId;
        thread.parentThreadId = parentThreadId;
        thread.batchId = batchId;
        thread.relayRound = relayRound;
        thread.status = "running"; thread.error = null; thread.endedAt = null;
        if (!previous) {
          const message = this.store.append(s, { kind: "thread_card", text: `${thread.title} · 运行中`, senderBotId: target.id, threadId: thread.id });
          thread.sourceMessageId = message.id;
          s.threads.push(thread);
        } else this.threadCard(s, thread);
        state.threadRequests[requestKey] = thread.id;
        state.threadChains[thread.id] = chainId;
        state.threadInputs[thread.id] = { generation: thread.steerGeneration, prompt: this.threadPrompt(thread, s.room.instructions) };
        state.threadDispatched[thread.id] = false;
        state.threadReservations[thread.id] = true;
        return structuredClone(thread);
      });
      if (!thread) throw new Error("已触发协作轮次上限，请等待用户拍板。");
      await this.exclusive(`thread:${roomId}:${thread.id}`, () => this.dispatchThread(roomId, thread.id));
      return thread;
    });
  }

  private threadPrompt(thread: GroupThread, instructions?: string) { return `任务 Brief：\n${thread.brief}${thread.artifactRefs.length ? `\n\n指定产出物引用：\n${thread.artifactRefs.join("\n")}` : ""}${instructions !== undefined ? `\n\n${this.instructionsBlock(instructions)}` : ""}`; }

  private async dispatchThread(roomId: string, threadId: string) {
    const snapshot = await this.snapshot(roomId);
    const thread = snapshot.threads.find(t => t.id === threadId);
    if (!thread || thread.endedAt || runtime(snapshot).threadDispatched[threadId]) return;
    if (snapshot.room.archivedAt || runtime(snapshot).threadChains[threadId] !== snapshot.room.relayChain?.chainId) {
      await this.store.mutate(roomId, s => { const t = s.threads.find(t => t.id === threadId)!; t.status = "canceled"; t.endedAt = now(); this.threadCard(s, t); });
      return;
    }
    try {
      const target = await this.bot(thread.targetBotId);
      const member = snapshot.room.members.find(m => m.botId === thread.targetBotId);
      const ref = this.host.requirePaseo().agents.ref(thread.agentId);
      const existing = await ref.refresh();
      if (existing) this.checkAgent(existing.agent.labels, roomId, target.id, "thread", thread.id);
      else {
        const bots = await this.host.bots();
        const botGroups = (await this.host.values())?.groups ?? [];
        const prompt = await this.store.mutate(roomId, s => {
          const current = s.threads.find(t => t.id === threadId)!;
          const state = runtime(s);
          const next = this.threadPrompt(current, s.room.instructions);
          state.threadInputs[threadId] = { generation: current.steerGeneration, prompt: next };
          return next;
        });
        await startChat(this.host, this.relay, target, {
          agentId: thread.agentId,
          title: thread.title,
          prompt,
          playbookMessage: thread.brief,
          labels: { [groups.ROOM_ID_LABEL]: roomId, [groups.ROOM_ROLE_LABEL]: "thread", [groups.ROOM_THREAD_ID_LABEL]: threadId },
          modelOverride: member?.modelOverride ?? null,
          groupContext: this.buildGroupContextBlock(snapshot, thread.targetBotId, bots, botGroups, "thread", { includeInstructions: false }),
        });
      }
      await this.store.mutate(roomId, s => { runtime(s).threadDispatched[threadId] = true; });
    } catch (error) {
      const bots = await this.host.bots();
      const botGroups = (await this.host.values())?.groups ?? [];
      let settled = false;
      await this.store.mutate(roomId, s => {
        const state = runtime(s); const t = s.threads.find(t => t.id === threadId)!;
        t.status = "error"; t.error = (error instanceof Error ? error.message : String(error)).slice(0, 1000); t.endedAt = now();
        const chainId = state.threadChains[threadId];
        const hasBatchPeer = Boolean(t.batchId && chainId) && s.threads.some(
          item => item.id !== threadId
            && item.batchId === t.batchId
            && state.threadChains[item.id] === chainId
            && (state.threadDispatched[item.id] || state.threadReservations[item.id] || item.status === "running" || item.status === "permission" || item.status === "finished"),
        );
        if (state.threadReservations[threadId] && chainId === s.room.relayChain?.chainId && !hasBatchPeer) {
          s.room.relayChain!.depth = Math.max(0, s.room.relayChain!.depth - 1);
          if (t.batchId) {
            for (const [k, v] of Object.entries(state.activeBatches)) {
              if (v === t.batchId) delete state.activeBatches[k];
            }
          }
        }
        state.threadReservations[threadId] = false;
        this.threadCard(s, t);
        if (hasBatchPeer) settled = this.settleBatchIfReady(s, t, bots, botGroups);
        else {
          const batchKey = t.batchId ? `${chainId}:${t.batchId}` : `legacy:${t.id}`;
          state.dispatchedBatches[batchKey] = true;
          const parent = s.threads.find(item => item.id === t.parentThreadId);
          if (parent && parent.status !== "canceled" && this.isThreadSettled(s, parent)) {
            settled = this.settleBatchIfReady(s, parent, bots, botGroups);
          }
        }
      });
      if (settled) this.launch(() => this.flush(roomId));
      throw error;
    }
  }
  private threadCard(s: GroupRoomSnapshot, t: GroupThread) {
    const card = s.messages.find(m => m.id === t.sourceMessageId);
    const heading = `${t.title} · ${t.status}\n`;
    if ((t.status === "error" || t.status === "permission") && !card?.text.startsWith(heading)) t.attentionUnreadSeq = allocateUnreadSeq(s);
    if (card) {
      card.text = `${heading}${t.summaryReply || t.error || ""}`.slice(0, 60_000);
      if (t.attentionUnreadSeq) card.unreadSeq = t.attentionUnreadSeq;
    }
    t.updatedAt = now();
  }

  private async threadRef(roomId: string, threadId: string) {
    const snapshot = await this.snapshot(roomId); requireOpen(snapshot);
    const thread = snapshot.threads.find(t => t.id === threadId);
    if (!thread) throw new Error("工作线程不存在。");
    const ref = this.host.requirePaseo().agents.ref(thread.agentId);
    const agent = (await ref.refresh())?.agent;
    if (!agent || agent.archivedAt) throw new Error("工作线程不可用。");
    this.checkAgent(agent.labels, roomId, thread.targetBotId, "thread", threadId);
    return { thread, ref, agent };
  }

  async threadSteer(input: RpcInput<typeof groups.groupThreadSteerRpc>) {
    return this.exclusive(`thread:${input.roomId}:${input.threadId}`, async () => {
      const { thread, ref } = await this.threadRef(input.roomId, input.threadId);
      const bots = await this.host.bots();
      const botGroups = (await this.host.values())?.groups ?? [];
      const messageId = randomUUID();
      const previous = await this.store.mutate(input.roomId, s => {
        requireOpen(s);
        const state = runtime(s);
        const prior = {
          thread: structuredClone(s.threads.find(t => t.id === thread.id)!),
          marker: state.threadInputs[thread.id],
          chainId: state.threadChains[thread.id],
          chain: s.room.relayChain,
          autoRelayPaused: s.room.autoRelayPaused,
          activeBatches: { ...state.activeBatches },
          needsYou: s.room.needsYou,
          needsYouReason: s.room.needsYouReason,
        };
        resetChain(s); state.threadChains[thread.id] = s.room.relayChain!.chainId;
        const t = s.threads.find(t => t.id === thread.id)!;
        t.steerGeneration++; t.status = "running"; t.endedAt = null;
        const groupContext = this.buildGroupContextBlock(s, t.targetBotId, bots, botGroups, "thread");
        const prompt = `线程纠偏代次：${t.steerGeneration}（${messageId}）\n\n${groupContext}\n\n${input.text}`;
        state.threadInputs[t.id] = { generation: t.steerGeneration, prompt };
        this.threadCard(s, t);
        return { ...prior, prompt, newChainId: s.room.relayChain!.chainId };
      });
      try {
        await ref.send(previous.prompt, { messageId, activeTurnBehavior: "steer" });
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== "agent_request_outcome_unknown") await this.store.mutate(input.roomId, s => {
          Object.assign(s.threads.find(t => t.id === thread.id)!, previous.thread);
          const state = runtime(s);
          if (previous.marker) state.threadInputs[thread.id] = previous.marker; else delete state.threadInputs[thread.id];
          if (previous.chainId) state.threadChains[thread.id] = previous.chainId; else delete state.threadChains[thread.id];
          if (s.room.relayChain?.chainId === previous.newChainId) {
            s.room.relayChain = previous.chain;
            s.room.autoRelayPaused = previous.autoRelayPaused;
            state.activeBatches = previous.activeBatches;
            s.room.needsYou = previous.needsYou;
            s.room.needsYouReason = previous.needsYouReason;
          }
          this.threadCard(s, s.threads.find(t => t.id === thread.id)!);
          s.threads.find(t => t.id === thread.id)!.updatedAt = previous.thread.updatedAt;
        });
        throw error;
      }
      return { ok: true as const, thread: (await this.snapshot(input.roomId)).threads.find(t => t.id === thread.id)! };
    });
  }

  async threadStop(input: RpcInput<typeof groups.groupThreadStopRpc>) {
    return this.exclusive(`thread:${input.roomId}:${input.threadId}`, async () => {
      const snapshot = await this.snapshot(input.roomId);
      requireOpen(snapshot);
      const waiting = snapshot.threads.find(t => t.id === input.threadId);
      if (!waiting) throw new Error("工作线程不存在。");
      // 续跑入队时状态已置 running，但未发送的 outbox 仍属于可直接取消的等待态。
      const pendingContinuation = runtime(snapshot).parentContinuations.some(c =>
        c.parentThreadId === waiting.id && !c.sent && !c.canceled,
      );
      const pendingChildren = (waiting.status === "finished" || pendingContinuation) && this.hasPendingChildren(snapshot, waiting);
      if (!pendingChildren && waiting.status !== "running" && waiting.status !== "permission") return { ok: true as const, thread: waiting };
      if (!pendingChildren) {
        const { ref, agent } = await this.threadRef(input.roomId, input.threadId);
        const permission = agent.pendingPermissions?.[0];
        if (permission) await ref.respondToPermission({ requestId: permission.id, response: { behavior: "deny", interrupt: true, message: "用户已停止此工作线程。" } });
        else if (agent.status === "running" || agent.status === "initializing") await ref.reload();
        else throw new Error("线程已经结束，请刷新状态。");
      }
      const bots = await this.host.bots();
      const botGroups = (await this.host.values())?.groups ?? [];
      let settled = false;
      await this.dispatchGate(input.roomId, () => this.store.mutate(input.roomId, s => {
        const t = s.threads.find(t => t.id === input.threadId)!;
        t.status = "canceled";
        t.endedAt ??= now();
        for (const cont of runtime(s).parentContinuations) {
          if (cont.parentThreadId === t.id && !cont.sent) cont.canceled = true;
        }
        this.threadCard(s, t);
        settled = this.settleBatchIfReady(s, t, bots, botGroups);
      }));
      if (settled) this.launch(() => this.flush(input.roomId));
      return { ok: true as const, thread: (await this.snapshot(input.roomId)).threads.find(t => t.id === input.threadId)! };
    });
  }

  async loopContinue(input: RpcInput<typeof groups.groupLoopContinueRpc>) {
    const text = input.prompt || "用户已批准继续，请汇总当前线程交付并继续推进。";
    const result = await this.send({ roomId: input.roomId, text });
    return { snapshot: result.snapshot };
  }

  async promote(input: RpcInput<typeof groups.groupPromoteRpc>) {
    let title: string | null = null;
    const history: { kind: "user" | "bot"; text: string }[] = [];
    if (input.sourceChatId) {
      const ref = this.host.requirePaseo().agents.ref(input.sourceChatId);
      const agent = (await ref.refresh())?.agent;
      if (!agent || agent.labels?.[BOT_LABEL] !== input.sourceBotId || agent.labels[groups.ROOM_ID_LABEL] || agent.archivedAt) throw new Error("原私聊不存在、已归档或归属不匹配。");
      title = agent.title ?? null;
      let page = await ref.timeline.refetch({ direction: "tail", projection: "projected", limit: 80 });
      const seen = new Set<string>();
      for (;;) {
        if (page.error) throw new Error(`无法读取原私聊：${page.error}`);
        const messages = page.entries.flatMap(({ item }) => (item.type === "user_message" || item.type === "assistant_message") && typeof item.text === "string" && item.text.trim() ? [{ kind: item.type === "user_message" ? "user" as const : "bot" as const, text: item.text.slice(-60_000) }] : []);
        history.unshift(...messages);
        if (!page.hasOlder) break;
        const cursor = page.startCursor;
        const key = JSON.stringify(cursor);
        if (!cursor || seen.has(key)) throw new Error("无法继续读取原私聊。");
        seen.add(key); page = await ref.timeline.refetch({ direction: "before", cursor, projection: "projected", limit: 80 });
      }
    }
    const created = await this.create({ name: input.name, primaryBotId: input.sourceBotId, memberBotIds: [input.sourceBotId, ...input.inviteBotIds] });
    await this.store.mutate(created.snapshot.room.id, s => {
      for (const message of history) this.store.append(s, { ...message, senderBotId: message.kind === "bot" ? input.sourceBotId : null });
      if (input.sourceChatId) s.room.promotedFrom = { botId: input.sourceBotId, chatId: input.sourceChatId, title, promotedAt: now() };
      if (input.syncSummary) s.room.rollingSummary = summary(s);
      else for (const m of s.room.members) {
        if (m.botId === input.sourceBotId) continue;
        m.visibleFromSeq = s.messages.at(-1)?.seq ?? 0; m.lastSyncedSeq = m.visibleFromSeq; m.canReadPriorSummary = false;
      }
      this.store.append(s, { kind: "system", text: "已由私聊升级为协作群，原私聊保持不变。" });
    });
    return { snapshot: await this.snapshot(created.snapshot.room.id) };
  }

  async stopMainTurn(input: RpcInput<typeof groups.groupStopMainTurnRpc>) {
    const parsed = groups.groupStopMainTurnRpc.input.parse(input);
    await this.requireWritable(parsed.roomId);
    const initial = await this.snapshot(parsed.roomId);
    requireOpen(initial);
    if (parsed.botId && !initial.room.members.some(m => m.botId === parsed.botId)) throw new Error("成员不在本群。");
    const stoppedBotIds: string[] = [];
    const stoppedMessageIds: string[] = [];
    const completed: { event: Parameters<GroupOrchestrator["finished"]>[0]; page: TimelinePage }[] = [];
    await Promise.all(initial.room.members.filter(m => !parsed.botId || m.botId === parsed.botId).map(member =>
      this.exclusive(`main:${parsed.roomId}:${member.botId}`, async () => {
        const current = await this.snapshot(parsed.roomId);
        requireOpen(current);
        const ids = new Set([
          ...runtime(current).jobs.filter(j => j.botId === member.botId && !j.canceled && (!parsed.messageId || j.id === parsed.messageId)).map(j => j.id),
          ...current.messages.filter(m => m.kind === "bot" && m.pending && m.senderBotId === member.botId && (!parsed.messageId || m.id === parsed.messageId)).map(m => m.id),
        ]);
        const sentTarget = runtime(current).jobs.some(j => ids.has(j.id) && j.sent && !j.canceled);
        if (!ids.size && parsed.messageId) return;
        const agentId = current.room.members.find(m => m.botId === member.botId)?.agentId;
        if (agentId && (sentTarget || !parsed.messageId)) {
          const ref = this.host.requirePaseo().agents.ref(agentId);
          const agent = (await ref.refresh())?.agent;
          if (agent && !agent.archivedAt) {
            this.checkAgent(agent.labels, parsed.roomId, member.botId, "main");
            const busy = agent.status === "running" || agent.status === "initializing" || !!agent.activeTurn || !!agent.pendingPermissions?.length;
            if (!ids.size && !busy) return;
            if (!busy && sentTarget) {
              try {
                const prompts = new Map(runtime(current).jobs.filter(j => ids.has(j.id) && j.sent && !j.canceled).map(j => [j.prompt, j.id]));
                const matchedIds = new Set<string>();
                const completedTurns: typeof completed = [];
                let page = await ref.timeline.refetch({ direction: "tail", projection: "projected", limit: 20, wholeTurns: true });
                const seen = new Set<string>();
                for (;;) {
                  if (page.error) throw new Error("无法读取已完成响应。");
                  const turns = new Set(page.entries.flatMap(e => e.turnId ? [e.turnId] : []));
                  for (const turnId of turns) {
                    const entries = page.entries.filter(e => e.turnId === turnId);
                    if (!entries.some(e => e.item.type === "assistant_message") || entries.some(e => e.item.type === "error")) continue;
                    const matched = entries.flatMap(e => e.item.type === "user_message" && prompts.has(e.item.text) ? [prompts.get(e.item.text)!] : []);
                    if (!matched.length) continue;
                    for (const id of matched) matchedIds.add(id);
                    completedTurns.push({ event: { agent: { id: agentId } as PluginHookEvents["agent.turn.after"]["agent"], turnId, outcome: { kind: "completed" } }, page });
                  }
                  if (!page.hasOlder || [...prompts.values()].every(id => matchedIds.has(id))) break;
                  const cursor = page.startCursor; const key = JSON.stringify(cursor);
                  if (!cursor || seen.has(key)) throw new Error("群响应分页游标无效。");
                  seen.add(key);
                  page = await ref.timeline.refetch({ direction: "before", cursor, projection: "projected", limit: 20, wholeTurns: true });
                }
                for (const id of matchedIds) ids.delete(id);
                completed.push(...completedTurns);
              } catch {
                // 时间线不可读时继续沿用原中止语义。
              }
              if (!ids.size) return;
            }
            if (busy) {
              const hadPermissions = !!agent.pendingPermissions?.length;
              for (const permission of agent.pendingPermissions ?? []) {
                await ref.respondToPermission({ requestId: permission.id, response: { behavior: "deny", interrupt: true, message: "用户已中止本次响应。" } });
              }
              if (!hadPermissions) await ref.reload();
              const stopped = (await ref.refresh())?.agent;
              if (stopped && !stopped.archivedAt && (stopped.status === "running" || stopped.status === "initializing" || stopped.activeTurn || stopped.pendingPermissions?.length)) {
                throw new Error("宿主尚未确认停止，本次响应仍保留，可重试中止。");
              }
            }
          }
        }
        if (!ids.size && !agentId) return;
        await this.store.mutate(parsed.roomId, s => {
          requireOpen(s);
          stoppedMessageIds.push(...settleMainPending(s, ids, "本次响应已中止。"));
        });
        stoppedBotIds.push(member.botId);
      }),
    ));
    // finished 会获取同一把主线锁，必须在上面的锁释放后结算。
    for (const { event, page } of completed) {
      try { await this.finished(event, page); }
      catch (error) {
        // 已确认完成的消息保留待结算，finished 已登记恢复记录，不能改写为中止。
        console.error("协作群终止时完成结算失败，等待重试", parsed.roomId, event.turnId, error);
      }
    }
    await this.refreshPermissions(parsed.roomId).catch(() => undefined);
    this.launch(() => this.flush(parsed.roomId));
    return { ok: true as const, stoppedBotIds, stoppedMessageIds, snapshot: await this.snapshot(parsed.roomId) };
  }

  async handoffSummary(input: RpcInput<typeof groups.groupHandoffSummaryRpc>) {
    const s = await this.snapshot(input.roomId);
    if (!s.room.members.some(m => m.botId === input.targetBotId)) throw new Error("目标不在本群。");
    await this.bot(input.targetBotId);
    const summaryText = summary(s);
    return { roomName: s.room.name, summaryText, messageCount: s.messages.filter(m => m.kind === "user" || m.kind === "bot").length,
      draftText: `来自协作群「${s.room.name}」的上下文（可编辑）：\n\n${summaryText}\n\n请继续协助我处理：` };
  }

  async libraryPreview(input: RpcInput<typeof groups.groupLibraryPreviewRpc>) {
    const snapshot = await this.snapshot(input.roomId);
    const item = snapshot.library.find(entry => entry.id === input.itemId);
    if (!item) throw new Error("本群产出物不存在。");
    const excerpt = { kind: "excerpt" as const, title: item.title, pathOrUrl: item.pathOrUrl,
      content: snapshot.messages.find(m => m.id === item.sourceMessageId)?.text || item.previewSnippet, truncated: false, error: null };
    if (/^https?:\/\//i.test(item.pathOrUrl)) return { ...excerpt, kind: "url" as const, content: item.pathOrUrl };
    const author = item.authorBotId ? await this.host.bot(item.authorBotId) : null;
    const baseDir = author ? (author.cwd || botDataPath(author.id)) : null;
    if (!item.pathOrUrl) return excerpt;
    let path: string | null = null;
    if (isAbsolute(item.pathOrUrl)) {
      path = item.pathOrUrl;
    } else if (baseDir) {
      const candidate = resolve(baseDir, item.pathOrUrl);
      const rel = relative(resolve(baseDir), candidate);
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return excerpt;
      try {
        const [realBase, realTarget] = await Promise.all([realpath(baseDir), realpath(candidate)]);
        const realRel = relative(realBase, realTarget);
        if (realRel === "" || realRel.startsWith("..") || isAbsolute(realRel)) return excerpt;
        // 保持原始 candidate 交由 readRegularText 拒绝符号链接文件本身
        path = candidate;
      } catch {
        return excerpt;
      }
    }
    if (!path) return excerpt;
    try {
      const text = await readRegularText(path, 16 * 1024 + 1, true);
      if (text === null || /[\x00-\x08\x0e-\x1f]/.test(text)) return excerpt;
      const bytes = Buffer.from(text);
      const truncated = bytes.length > 16 * 1024;
      return { ...excerpt, kind: "file" as const, content: truncated ? new TextDecoder().decode(bytes.subarray(0, 16 * 1024), { stream: true }) : text, truncated };
    } catch {
      return excerpt;
    }
  }

  private extract(s: GroupRoomSnapshot, text: string, botId: string, messageId: string | null, threadId: string | null) {
    const paths = text.match(/(?:https?:\/\/[^\s<>"'`]+|(?:\.?\.?\/|\/)?[\w\p{L}@.+-]+(?:\/[\w\p{L}@.+-]+)*\.(?:md|mdx|html?|tsx?|jsx?|py|rs|go|java|sql|json|ya?ml|css|vue|svelte|pdf|zip))(?=$|[\s`"'<>),，。；;:])/gu) ?? [];
    for (const path of new Set(paths)) {
      if (path.length > 1000 || s.library.some(a => a.pathOrUrl === path)) continue;
      try {
        const url = /^https?:\/\//i.test(path) ? new URL(path) : null;
        const name = (url ? url.pathname.split("/").filter(Boolean).at(-1) || url.hostname : path.split("/").at(-1)) || path.slice(0, 80);
        const kind = /\.mdx?$/i.test(path) ? "doc" : /\.html?$/i.test(path) ? "prototype" : /\.(?:tsx?|jsx?|py|rs|go|java|sql|css|vue|svelte)$/i.test(path) ? "code" : "file";
        const parsed = groups.GroupLibraryItemSchema.safeParse({ id: randomUUID(), roomId: s.room.id, kind, title: name.slice(0, 200), pathOrUrl: path, previewSnippet: text.slice(0, 4000), authorBotId: botId, sourceMessageId: messageId, sourceThreadId: threadId, createdAt: now() });
        if (parsed.success) s.library.push(parsed.data);
      } catch {
        // 单条非法引用不能回滚已完成的回复与其他产出物。
      }
    }
  }

  async finished(event: Pick<PluginHookEvents["agent.turn.after"], "agent" | "turnId" | "outcome">, confirmedPage?: TimelinePage) {
    const chat = await this.host.chatOf(event.agent.id);
    const roomId = chat?.labels[groups.ROOM_ID_LABEL];
    if (!chat || !roomId || !await this.store.get(roomId)) return;
    return this.roomWork(roomId, async () => {
    const threadId = chat.labels[groups.ROOM_THREAD_ID_LABEL];
    // 无回合身份的旧失败/取消事件不能借用尾页新回合的身份。
    if (chat.labels[groups.ROOM_ROLE_LABEL] === "thread" && event.turnId === null && event.outcome.kind !== "completed") return;
    const key = chat.labels[groups.ROOM_ROLE_LABEL] === "thread" ? `thread:${roomId}:${threadId}` : `main:${roomId}:${chat.botId}`;
    const completionId = `${event.agent.id}:${event.turnId ?? "latest"}`;
    const open = await this.store.mutate(roomId, s => {
      if (s.room.archivedAt) return false;
      const state = runtime(s);
      if (chat.labels[groups.ROOM_ROLE_LABEL] === "thread") {
        const thread = s.threads.find(t => t.id === threadId && t.agentId === event.agent.id && t.targetBotId === chat.botId);
        if (!thread || thread.endedAt) {
          state.completions = state.completions.filter(c => c.id !== completionId);
          return false;
        }
      }
      if (!state.completions.some(c => c.id === completionId)) state.completions.push({ id: completionId, agentId: event.agent.id, turnId: event.turnId, outcome: event.outcome, createdAt: now(), attempts: 0 });
      return true;
    });
    if (!open) return;
    await this.exclusive(key, async () => {
      const ref = this.host.requirePaseo().agents.ref(event.agent.id);
      let page = confirmedPage ?? await ref.timeline.refetch({ direction: "tail", projection: "projected", limit: 1, wholeTurns: true });
      let entries = page.entries;
      const seen = new Set<string>();
      while (event.turnId && !entries.some(e => e.turnId === event.turnId) && page.hasOlder) {
        if (page.error) throw new Error(`无法读取群响应：${page.error}`);
        const cursor = page.startCursor; const id = JSON.stringify(cursor);
        if (!cursor || seen.has(id)) throw new Error("群响应分页游标无效。");
        seen.add(id); page = await ref.timeline.refetch({ direction: "before", cursor, projection: "projected", limit: 1, wholeTurns: true }); entries = page.entries;
      }
      if (page.error) throw new Error(`无法读取群响应：${page.error}`);
      const turnId = event.turnId ?? entries.findLast(e => e.turnId)?.turnId ?? null;
      const selected = turnId ? entries.filter(e => e.turnId === turnId) : entries;
      if (event.turnId && !selected.length && (event.outcome.kind === "completed" || chat.labels[groups.ROOM_ROLE_LABEL] === "thread")) throw new Error("群响应尚未出现在时间线，等待重试。");
      const inputs = new Set(selected.flatMap(e => e.item.type === "user_message" ? [e.item.text] : []));
      const reply = lastTurn(selected.map(e => e.item)).reply.slice(0, 60_000);
      const turnKey = `${event.agent.id}:${turnId ?? createHash("sha256").update(JSON.stringify(selected)).digest("hex")}`;
      const isThreadRole = chat.labels[groups.ROOM_ROLE_LABEL] === "thread";
      const bots = isThreadRole ? await this.host.bots() : [];
      const botGroups = isThreadRole ? ((await this.host.values())?.groups ?? []) : [];
      const fallbackAgent = !isThreadRole && inputs.size === 0 ? (await ref.refresh())?.agent : undefined;
      const canSettleWithoutInput = !!fallbackAgent && fallbackAgent.status !== "running" && fallbackAgent.status !== "initializing" && !fallbackAgent.activeTurn && !fallbackAgent.pendingPermissions?.length;
      await this.store.mutate(roomId, s => {
        const state = runtime(s);
        state.completions = state.completions.filter(c => c.id !== completionId);
        if (s.room.archivedAt) return;
        if (state.turns.includes(turnKey)) return;
        if (isThreadRole) {
          const t = s.threads.find(t => t.id === threadId && t.agentId === event.agent.id && t.targetBotId === chat.botId);
          if (!t || t.endedAt) return;
          const expected = state.threadInputs[t.id];
          const prompt = expected?.generation === t.steerGeneration ? expected.prompt : t.steerGeneration === 0 ? this.threadPrompt(t) : null;
          if (!prompt || !inputs.has(prompt)) { state.turns.push(turnKey); return; }
          t.summaryReply = reply.slice(0, 8000); t.stepCount += selected.filter(e => e.item.type === "tool_call").length;
          t.status = event.outcome.kind === "completed" ? "finished" : event.outcome.kind === "failed" ? "error" : "canceled";
          t.error = event.outcome.kind === "failed" ? event.outcome.error.message.slice(0, 1000) : null;
          t.endedAt = now(); this.threadCard(s, t); this.extract(s, reply, chat.botId, t.sourceMessageId, t.id);
          if (t.batchId === null) state.pendingLegacyThreads[t.id] = true;
          this.settleBatchIfReady(s, t, bots, botGroups);
        } else {
          const member = s.room.members.find(m => m.botId === chat.botId && m.agentId === event.agent.id);
          if (!member) return;
          const eligibleJobs = state.jobs.filter(j => j.agentId === event.agent.id && j.sent && !j.canceled);
          const matched = eligibleJobs.filter(j => inputs.has(j.prompt));
          if (!matched.length && (inputs.size > 0 || !canSettleWithoutInput)) { state.turns.push(turnKey); return; }
          const jobs = matched.length ? matched : eligibleJobs;
          if (!jobs.length) { state.turns.push(turnKey); return; }
          const pending = s.messages.filter(m => m.pending && jobs.some(j => j.id === m.id));
          const matchingJob = jobs.at(-1)!;
          const latestPending = pending.at(-1);
          if (event.outcome.kind !== "completed") {
            if (reply && latestPending) latestPending.text = reply;
            settleMainPending(s, new Set(jobs.map(j => j.id)), event.outcome.kind === "failed" ? "本次响应执行失败。" : "本次响应已中止。");
            state.turns.push(turnKey);
            return;
          }
          const message = latestPending ?? this.store.append(s, { kind: "bot", text: "", senderBotId: chat.botId, sourceAgentId: member.agentId ?? null, replyToMessageId: matchingJob.replyToMessageId });
          message.text = reply || "本次响应未返回文本。"; message.pending = false;
          message.unreadSeq = allocateUnreadSeq(s);
          for (const m of pending.slice(0, -1)) { m.pending = false; m.text = "已由最新回合统一响应。"; m.unreadSeq = allocateUnreadSeq(s); }
          const ids = new Set(jobs.map(j => j.id)); state.jobs = state.jobs.filter(j => !ids.has(j.id));
          this.extract(s, reply, chat.botId, message.id, null);
          if (s.messages.filter(m => m.kind === "user" || m.kind === "bot").length > groups.MAIN_CONTEXT_WINDOW) s.room.rollingSummary = summary(s);
        }
        state.turns.push(turnKey);
      });
    });
    this.launch(() => this.flush(roomId));
    await this.refreshPermissions(roomId);
    });
  }

  async permission(agentId: string) {
    const chat = await this.host.chatOf(agentId); const roomId = chat?.labels[groups.ROOM_ID_LABEL];
    if (roomId && await this.store.get(roomId)) await this.refreshPermissions(roomId);
  }

  async trackTransferProposal(roomId: string, card: TransferProposalCard): Promise<void> {
    await this.requireWritable(roomId);
    await this.store.mutate(roomId, s => {
      requireOpen(s);
      if (s.pendingTransferProposals.some(item => item.proposalId === card.proposalId)) return;
      s.pendingTransferProposals.push(card);
      s.pendingTransferProposals = s.pendingTransferProposals.slice(-50);
      s.room.needsYou = true;
      if (s.room.needsYouReason !== "permission") s.room.needsYouReason = "decision";
    });
  }

  async untrackTransferProposal(roomId: string, proposalId: string): Promise<void> {
    await this.store.mutate(roomId, s => {
      s.pendingTransferProposals = s.pendingTransferProposals.filter(card => card.proposalId !== proposalId);
      if (s.room.needsYouReason === "decision" && !s.pendingTransferProposals.length && !s.pendingProposalIds.length && !s.pendingInteractionIds.length) {
        s.room.needsYouReason = s.room.relayChain?.capped ? "loop_cap" : null;
        s.room.needsYou = s.room.needsYouReason !== null;
      }
    });
  }

  private async refreshPermissions(roomId: string) {
    return this.roomWork(roomId, async () => {
    const s = await this.snapshot(roomId);
    const ids = [...new Set([...s.room.members.flatMap(m => m.agentId ? [m.agentId] : []), ...s.threads.map(t => t.agentId)])];
    const permissions = new Set<string>();
    await Promise.all(ids.map(async id => { const agent = (await this.host.requirePaseo().agents.ref(id).refresh())?.agent; if (agent?.labels?.[groups.ROOM_ID_LABEL] === roomId && agent.pendingPermissions?.length) permissions.add(id); }));
    const pendingInteractionIds = await this.interactionStore.pendingIds(new Set(ids));
    const proposalAgentIds = new Set([...ids, ...runtime(s).retiredAgentIds]);
    const pendingProposalIds = await this.proposalStore.pendingIds(proposalAgentIds).catch(() => null);
    const decided = new Set<string>();
    await Promise.all(s.pendingTransferProposals.map(async card => {
      const decision = await transferDecision(this.host, card.sourceAgentId, card.proposalId).catch(() => null);
      if (decision) decided.add(card.proposalId);
    }));
    await this.store.mutate(roomId, current => {
      current.pendingInteractionIds = pendingInteractionIds;
      if (pendingProposalIds !== null) current.pendingProposalIds = pendingProposalIds;
      current.pendingTransferProposals = current.pendingTransferProposals.filter(card => !decided.has(card.proposalId));
      for (const thread of current.threads) {
        if (!thread.endedAt && (thread.status === "running" || thread.status === "permission")) {
          const status = permissions.has(thread.agentId) ? "permission" : "running";
          if (thread.status !== status) { thread.status = status; this.threadCard(current, thread); }
        }
      }
      const reason = permissions.size ? "permission" : pendingInteractionIds.length || current.pendingProposalIds.length || current.pendingTransferProposals.length ? "decision" : current.room.relayChain?.capped ? "loop_cap" : null;
      current.room.needsYou = reason !== null;
      current.room.needsYouReason = reason;
    });
    });
  }

  private async recoverAgent(roomId: string, agentId: string, orphanCandidates: ReadonlySet<string>) {
    const key = `${roomId}:${agentId}`;
    const sequence = ++this.recoverySequence;
    this.recoveryReads.set(key, sequence);
    try {
      const ref = this.host.requirePaseo().agents.ref(agentId);
      const agent = (await ref.refresh())?.agent;
      const settleOrphans = async (ids: ReadonlySet<string>) => {
        await this.exclusive(`main:${roomId}:${snapshot.room.members.find(m => m.agentId === agentId)?.botId}`, async () => {
          const latest = (await ref.refresh())?.agent;
          if (latest && !latest.archivedAt && (latest.status === "running" || latest.status === "initializing" || latest.activeTurn || latest.pendingPermissions?.length)) return;
          await this.store.mutate(roomId, s => {
            if (this.recoveryReads.get(key) !== sequence || !s.room.members.some(m => m.agentId === agentId)) return;
            const jobs = runtime(s).jobs;
            const remaining = new Set(s.messages.filter(m => ids.has(m.id) && m.pending && m.senderBotId === s.room.members.find(member => member.agentId === agentId)?.botId
              && (jobs.some(j => j.id === m.id && j.agentId === agentId && j.sent && !j.canceled) || !jobs.some(j => j.botId === m.senderBotId && !j.canceled))).map(m => m.id));
            settleMainPending(s, remaining, latest?.status === "error" ? "本次响应执行失败。" : "本次响应已中止。");
          });
        });
      };
      const snapshot = await this.snapshot(roomId);
      const state = runtime(snapshot);
      const sentIds = new Set(snapshot.messages.filter(m => orphanCandidates.has(m.id) && m.pending && m.senderBotId === snapshot.room.members.find(member => member.agentId === agentId)?.botId).map(m => m.id));
      if (!agent || agent.archivedAt) { await settleOrphans(sentIds); return; }
      const thread = snapshot.threads.find(t => t.agentId === agentId && !t.endedAt);
      const prompts = new Set(state.jobs.filter(j => j.agentId === agentId && j.sent && !j.canceled).map(j => j.prompt));
      if (thread) prompts.add(state.threadInputs[thread.id]?.prompt ?? this.threadPrompt(thread));
      if (!prompts.size) { await settleOrphans(sentIds); return; }
      let page = await ref.timeline.refetch({ direction: "tail", projection: "projected", limit: 20, wholeTurns: true });
      const entries = [...page.entries];
      const cursors = new Set<string>();
      for (;;) {
        if (this.recoveryReads.get(key) !== sequence) return;
        if (page.error) throw new Error(`无法恢复群响应：${page.error}`);
        const seenInputs = new Set(entries.flatMap(e => e.item.type === "user_message" ? [e.item.text] : []));
        if (!page.hasOlder || [...prompts].every(prompt => seenInputs.has(prompt))) break;
        const cursor = page.startCursor; const cursorKey = JSON.stringify(cursor);
        if (!cursor || cursors.has(cursorKey)) throw new Error("群恢复分页游标无效。");
        cursors.add(cursorKey);
        page = await ref.timeline.refetch({ direction: "before", cursor, projection: "projected", limit: 20, wholeTurns: true });
        entries.unshift(...page.entries);
      }
      const turns = new Map<string, typeof entries>();
      for (const entry of entries) {
        if (!entry.turnId) continue;
        const items = turns.get(entry.turnId) ?? []; items.push(entry); turns.set(entry.turnId, items);
      }
      const latest = entries.findLast(e => e.turnId)?.turnId;
      const busy = agent.status === "running" || agent.status === "initializing" || !!agent.pendingPermissions?.length;
      for (const [turnId, items] of turns) {
        if (this.recoveryReads.get(key) !== sequence) return;
        if (state.turns.includes(`${agentId}:${turnId}`)) continue;
        if (agent.activeTurn?.turnId === turnId || (busy && turnId === latest)) {
          const inputs = new Set(items.flatMap(e => e.item.type === "user_message" ? [e.item.text] : []));
          const job = state.jobs.find(j => j.agentId === agentId && j.sent && !j.canceled && inputs.has(j.prompt));
          const text = lastTurn(items.map(e => e.item)).reply.slice(0, 60_000);
          if (job && snapshot.messages.some(m => m.id === job.id && m.pending && m.text !== text)) {
            await this.store.mutate(roomId, current => {
              // 检查必须位于持久化锁内，避免等待锁期间被更新一代读取超越。
              if (this.recoveryReads.get(key) !== sequence) return;
              const message = current.messages.find(m => m.id === job.id && m.pending);
              if (message && runtime(current).jobs.some(j => j.id === job.id && j.sent && !j.canceled)) message.text = text;
            });
          }
          continue;
        }
        if (!items.some(e => e.item.type === "user_message" && prompts.has(e.item.text))) continue;
        const failure = items.findLast(e => e.item.type === "error");
        const agentErrored = agent.status === "error" && turnId === latest;
        if (busy || (!failure && !agentErrored && !items.some(e => e.item.type === "assistant_message"))) continue;
        await this.finished({ agent: { id: agentId } as PluginHookEvents["agent.turn.after"]["agent"], turnId,
          outcome: failure?.item.type === "error"
            ? { kind: "failed", error: { message: failure.item.message } }
            : agentErrored
              ? { kind: "failed", error: { message: "宿主会话执行异常，未能完成当前回合。" } }
              : { kind: "completed" } });
      }
      if (!turns.size && !busy && entries.some(e => e.item.type === "user_message" && prompts.has(e.item.text))
        && (agent.status === "error" || entries.some(e => e.item.type === "assistant_message" || e.item.type === "error"))) {
        const failure = entries.findLast(e => e.item.type === "error");
        await this.finished({ agent: { id: agentId } as PluginHookEvents["agent.turn.after"]["agent"], turnId: null,
          outcome: failure?.item.type === "error"
            ? { kind: "failed", error: { message: failure.item.message } }
            : agent.status === "error"
              ? { kind: "failed", error: { message: "宿主会话执行异常，未能完成当前回合。" } }
              : { kind: "completed" } });
      }
      if (!busy) await settleOrphans(sentIds);
    } finally {
      if (this.recoveryReads.get(key) === sequence) this.recoveryReads.delete(key);
    }
  }

  private async refreshRoom(roomId: string) {
    return this.roomWork(roomId, async () => {
    const initial = await this.snapshot(roomId);
    // 本轮新派发可能尚未出现在宿主快照；仅收敛刷新开始前已发送的孤儿。
    const initialJobs = runtime(initial).jobs;
    const orphanCandidates = new Set(initial.messages.filter(m => m.kind === "bot" && m.pending &&
      (initialJobs.some(j => j.id === m.id && j.sent && !j.canceled) || !initialJobs.some(j => j.botId === m.senderBotId && !j.canceled))).map(m => m.id));
    if (initial.room.archivedAt && runtime(initial).pendingArchiveAgentIds.length) {
      const threadByAgent = new Map(initial.threads.map(t => [t.agentId, t.id]));
      const pending = new Map(runtime(initial).pendingArchiveAgentIds.map(id => [id, threadByAgent.get(id) ?? ""]));
      await this.archivePendingRoomAgents(roomId, pending, false);
    }
    await this.flush(roomId);
    const queued = await this.snapshot(roomId);
    for (const thread of queued.threads) {
      try { await this.exclusive(`thread:${roomId}:${thread.id}`, () => this.dispatchThread(roomId, thread.id)); }
      catch (error) { console.error("协作群线程派发恢复失败", roomId, thread.id, error); }
    }
    // 无归属记录仍受上限约束；活动线程保留唯一终态依据，重放时仍须匹配当前代次输入。
    const completions = runtime(queued).completions.length ? await this.store.mutate(roomId, current => {
      const state = runtime(current);
      state.completions = state.completions.filter(completion => {
        completion.createdAt ??= now();
        const createdAt = Date.parse(completion.createdAt);
        const activeThread = current.threads.some(t => t.agentId === completion.agentId && !t.endedAt);
        if (!activeThread && (completion.attempts >= COMPLETION_MAX_ATTEMPTS || !Number.isFinite(createdAt) || Date.now() - createdAt >= COMPLETION_MAX_AGE_MS)) {
          console.error("协作群完成记录超过恢复上限，已清除", roomId, completion.id, completion.attempts);
          return false;
        }
        completion.attempts++;
        return true;
      });
      return [...state.completions];
    }) : [];
    for (const completion of completions) {
      try { await this.finished({ agent: { id: completion.agentId } as PluginHookEvents["agent.turn.after"]["agent"], turnId: completion.turnId, outcome: completion.outcome }); }
      catch (error) {
        if (completion.attempts <= 1 || completion.attempts % COMPLETION_MAX_ATTEMPTS === 0) {
          console.error("协作群完成记录恢复失败", roomId, completion.id, error);
        }
      }
    }
    const s = await this.snapshot(roomId);
    const ids = [...new Set([...s.room.members.filter(m => s.messages.some(message => message.pending && message.senderBotId === m.botId)).flatMap(m => m.agentId ? [m.agentId] : []), ...s.threads.filter(t => !t.endedAt).map(t => t.agentId)])];
    for (const id of ids) {
      try { await this.recoverAgent(roomId, id, orphanCandidates); }
      catch (error) { console.error("协作群 Agent 恢复失败", roomId, id, error); }
    }
    await this.store.mutate(roomId, current => {
      if (!current.messages.some(m => orphanCandidates.has(m.id) && m.pending)) return;
      const jobs = runtime(current).jobs;
      const missing = new Set(current.messages.filter(m => orphanCandidates.has(m.id) && m.pending &&
        !current.room.members.find(member => member.botId === m.senderBotId)?.agentId && !jobs.some(j => j.botId === m.senderBotId && !j.canceled)).map(m => m.id));
      settleMainPending(current, missing, "本次响应已中止。");
    });
    await this.refreshPermissions(roomId);
    });
  }

  refresh(): Promise<void> {
    if (this.stopped || !this.host.paseo) return Promise.resolve();
    this.refreshing ??= (async () => {
      for (const room of await this.store.list(true)) {
        if (this.stopped) break;
        try { if (!this.deletedRooms.has(room.id)) await this.requestRoomRefresh(room.id); }
        catch (error) { console.error("协作群状态恢复失败", room.id, error); }
      }
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
}

export function registerGroupOrchestrator(server: PluginServerContext, host: BotsHost, orchestrator: GroupOrchestrator): () => Promise<void> {
  const removers = [
    server.addHook("agent.turn.after", async (event, context) => { host.attach(context.paseo); await orchestrator.finished(event); }),
    server.addHook("agent.permission.before", async ({ agent }, context) => { host.attach(context.paseo); await orchestrator.permission(agent.id); }),
    server.addHook("agent.permission.after", async ({ agent }, context) => { host.attach(context.paseo); await orchestrator.permission(agent.id); }),
  ];
  const refresh = () => { void orchestrator.refresh().catch(error => console.error("协作群状态恢复失败", error)); };
  const detach = host.onAttach(refresh);
  const timer = setInterval(refresh, 30_000); timer.unref();
  return async () => { clearInterval(timer); detach(); for (const remove of removers) remove(); await orchestrator.stop(); };
}
