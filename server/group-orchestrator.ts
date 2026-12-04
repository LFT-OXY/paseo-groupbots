import { createHash, randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHookEvents, PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { lastTurn } from "../shared/activity";
import { WireAttachmentSchema, WireImageSchema, wireToComposerAttachments, type WireAttachment, type WireImage } from "../shared/attachments";
import { applyModelOverride, BOT_LABEL, type Bot, type ChatModelOverride } from "../shared/bot";
import { ASKED_BY_LABEL, ASKED_IN_LABEL } from "../shared/handoff";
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

const now = () => new Date().toISOString();
const INITIAL_MESSAGE_LABEL = "paseo-bots.room-initial-message";
const ATTACHMENT_FALLBACK_TEXT = "See the attached files.";
const JobSchema = z.object({
  id: z.string(), botId: z.string(), agentId: z.string(), prompt: z.string(), seq: z.number(),
  chainId: z.string(), sent: z.boolean().default(false), canceled: z.boolean().default(false),
  images: z.array(WireImageSchema).optional(),
  attachments: z.array(WireAttachmentSchema).optional(),
});
const CompletionSchema = z.object({
  id: z.string(), agentId: z.string(), turnId: z.string().nullable(),
  outcome: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("completed") }),
    z.object({ kind: z.literal("failed"), error: z.object({ message: z.string() }) }),
    z.object({ kind: z.literal("canceled"), reason: z.string() }),
  ]),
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
}).default(() => ({ jobs: [], turns: [], threadChains: {}, threadDispatched: {}, threadInputs: {}, threadRequests: {}, threadReservations: {}, completions: [], retiredAgentIds: [] }));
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
function resetChain(snapshot: GroupRoomSnapshot) {
  snapshot.room.relayChain = { chainId: randomUUID(), depth: 0, capped: false, cappedAt: null };
  if (snapshot.room.needsYouReason === "loop_cap") {
    snapshot.room.needsYou = false;
    snapshot.room.needsYouReason = null;
  }
}
function requireOpen(snapshot: GroupRoomSnapshot) {
  if (snapshot.room.archivedAt) throw new Error("协作群已归档，请先恢复。");
}

/** 群状态落盘先于外部派发；未确认的派发保留在群内 outbox，重载后可恢复。 */
export class GroupOrchestrator {
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly tasks = new Set<Promise<unknown>>();
  private readonly deletedRooms = new Set<string>();
  private readonly deletions = new Map<string, Promise<void>>();
  private readonly deletingRoomIds = new Set<string>();
  private readonly roomTasks = new Map<string, Set<Promise<void>>>();
  private readonly recoveryReads = new Map<string, number>();
  private recoverySequence = 0;
  private stopped = false;
  private refreshing: Promise<void> | null = null;

  constructor(
    readonly host: BotsHost,
    readonly relay: Relay,
    readonly store: GroupStore,
    private readonly interactionStore: Pick<InteractionStore, "pendingIds"> & Partial<Pick<InteractionStore, "pendingAgentIds">> = interactions,
    private readonly bridge?: LocalDaemonBridge,
  ) {}

  private requireBridge(): LocalDaemonBridge {
    if (!this.bridge) throw new Error("本机守护进程桥接未初始化，无法切换模型。");
    return this.bridge;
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

  async stop() { this.stopped = true; await Promise.allSettled([...this.tasks, ...this.locks.values(), ...this.deletions.values(), ...[...this.roomTasks.values()].flatMap(tasks => [...tasks]), ...(this.refreshing ? [this.refreshing] : [])]); }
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
  async get(input: RpcInput<typeof groups.groupGetRpc>) {
    if (await this.store.get(input.roomId)) await this.refreshRoom(input.roomId);
    const snapshot = await this.store.get(input.roomId);
    if (!snapshot) return { snapshot: null };
    const delegations = await this.listMemberDelegations(snapshot);
    const permissionBotIds = await this.collectPermissionBotIds(snapshot, delegations);
    return { snapshot: { ...snapshot, delegations, permissionBotIds } };
  }

  private async archiveAgent(agentId: string): Promise<void> {
    try {
      const ref = this.host.requirePaseo().agents.ref(agentId);
      const agent = (await ref.refresh())?.agent;
      if (!agent || agent.archivedAt) return;
      try {
        const permission = agent.pendingPermissions?.[0];
        if (permission) await ref.respondToPermission({ requestId: permission.id, response: { behavior: "deny", interrupt: true, message: "协作群已永久删除。" } });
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
      await Promise.allSettled([...(this.roomTasks.get(roomId) ?? []), ...locks.map(([, task]) => task)]);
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
        // 单成员委派查询失败不影响其他成员及主群打开。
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
          // 忽略单成员权限查询失败。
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
        // 忽略交互归属查询失败。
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
    const room = groups.GroupRoomSchema.parse({ id: groups.newRoomId(), name: input.name, primaryBotId: primary,
      members: ids.map(botId => ({ botId, joinedAt: at })), createdAt: at, updatedAt: at });
    return { snapshot: await this.store.create(room) };
  }

  async update(input: RpcInput<typeof groups.groupUpdateRpc>) {
    await this.requireWritable(input.roomId);
    const bots = input.primaryBotId !== undefined || input.memberStatus ? await this.host.bots() : [];
    await this.store.mutate(input.roomId, s => {
      if (input.name !== undefined) s.room.name = input.name;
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
      if (input.pinned !== undefined) s.room.pinned = input.pinned;
      if (input.archived !== undefined) s.room.archivedAt = input.archived ? now() : null;
    });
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
    const result = await this.store.mutate(input.roomId, s => {
      requireOpen(s);
      if (input.clientMessageId && s.messages.some(m => m.kind === "user" && m.clientMessageId === input.clientMessageId)) return { dispatchedBotIds: [], awakenedBotIds: [] as string[] };
      const mentions = groups.resolveGroupMentions(text, s.room.members.map(m => ({ botId: m.botId, name: bots.find(b => b.id === m.botId)?.name ?? m.botId })), input.mentions);
      const dispatchedBotIds = groups.resolveTargetResponders(s.room, mentions);
      for (const id of dispatchedBotIds) {
        const bot = bots.find(b => b.id === id);
        if (!bot || bot.archived || this.host.isRemoteHost(bot.hostId)) throw new Error("目标成员不可用。");
      }
      resetChain(s);
      const messageAttachments = wireToComposerAttachments(input.images, input.attachments);
      this.store.append(s, {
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
        this.enqueue(s, id, undefined, { images: input.images, attachments: input.attachments });
      }
      return { dispatchedBotIds, awakenedBotIds };
    });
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
        },
        {
          agentId,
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

  private enqueue(s: GroupRoomSnapshot, botId: string, instruction?: string, media?: { images?: WireImage[]; attachments?: WireAttachment[] }) {
    const member = s.room.members.find(m => m.botId === botId);
    if (!member || member.status !== "active") return;
    const state = runtime(s);
    const seq = s.messages.at(-1)?.seq ?? 0;
    member.agentId ??= randomUUID();
    const previous = Math.max(member.visibleFromSeq, state.jobs.filter(j => j.botId === botId && !j.canceled).at(-1)?.seq ?? member.lastSyncedSeq);
    const library = member.canReadPriorSummary ? s.library : s.library.filter(a => s.messages.some(m => m.id === a.sourceMessageId && m.seq > member.visibleFromSeq));
    const deltaText = mainText(s, previous, seq) || ((media?.images?.length || media?.attachments?.length) ? ATTACHMENT_FALLBACK_TEXT : "");
    const prompt = [instruction, member.canReadPriorSummary && s.room.rollingSummary && `群滚动摘要：\n${s.room.rollingSummary}`, `主群增量消息：\n${deltaText}`,
      library.length ? `Library 引用：\n${library.map(a => `${a.title}: ${a.pathOrUrl}`).join("\n").slice(-8000)}` : ""].filter(Boolean).join("\n\n");
    const pending = this.store.append(s, { kind: "bot", text: "", senderBotId: botId, sourceAgentId: member.agentId ?? null, pending: true });
    state.jobs.push({
      id: pending.id,
      botId,
      agentId: member.agentId,
      prompt: `群任务标识：${pending.id}\n\n${prompt}`,
      seq,
      chainId: s.room.relayChain?.chainId ?? "",
      sent: false,
      canceled: false,
      ...(media?.images?.length ? { images: media.images } : {}),
      ...(media?.attachments?.length ? { attachments: media.attachments } : {}),
    });
  }

  private async flush(roomId: string) {
    return this.roomWork(roomId, async () => {
    const snapshot = await this.snapshot(roomId);
    await Promise.all(snapshot.room.members.map(member => this.exclusive(`main:${roomId}:${member.botId}`, async () => {
      for (;;) {
        if (this.stopped || this.deletedRooms.has(roomId) || this.deletingRoomIds.has(roomId)) return;
        const current = await this.snapshot(roomId);
        const job = runtime(current).jobs.find(j => j.botId === member.botId && !j.sent && !j.canceled);
        if (!job) return;
        const target = current.room.members.find(m => m.botId === job.botId);
        if (!target || target.status === "sleeping" || current.room.archivedAt || (current.room.relayChain?.capped && job.chainId === current.room.relayChain.chainId)) {
          await this.store.mutate(roomId, s => {
            const found = runtime(s).jobs.find(j => j.id === job.id); if (found) found.canceled = true;
            const message = s.messages.find(m => m.id === job.id); if (message) { message.pending = false; message.text = "派发已取消。"; }
          });
          continue;
        }
        const bot = await this.bot(job.botId);
        const ref = this.host.requirePaseo().agents.ref(job.agentId);
        const existing = await ref.refresh();
        const images = job.images?.length ? job.images.map(({ data, mimeType }) => ({ data, mimeType })) : undefined;
        const attachments = job.attachments?.length ? job.attachments : undefined;
        if (existing) {
          this.checkAgent(existing.agent.labels, roomId, bot.id, "main");
          // 首次创建携带不可变消息标签；恢复时不把已经原子提交的初始 prompt 再发送一次。
          if (existing.agent.labels?.[INITIAL_MESSAGE_LABEL] !== job.id) {
            await ref.send(job.prompt, {
              messageId: job.id,
              activeTurnBehavior: "steer",
              ...(images ? { images } : {}),
              ...(attachments ? { attachments } : {}),
            });
          }
        } else {
          await startChat(this.host, this.relay, bot, {
            agentId: job.agentId,
            title: current.room.name,
            prompt: job.prompt,
            labels: { [groups.ROOM_ID_LABEL]: roomId, [groups.ROOM_ROLE_LABEL]: "main", [INITIAL_MESSAGE_LABEL]: job.id },
            ...(images ? { images } : {}),
            ...(attachments ? { attachments } : {}),
            modelOverride: target.modelOverride ?? null,
          });
        }
        await this.store.mutate(roomId, s => {
          const found = runtime(s).jobs.find(j => j.id === job.id); if (found) found.sent = true;
          const member = s.room.members.find(m => m.botId === job.botId); if (member) member.lastSyncedSeq = Math.max(member.lastSyncedSeq, job.seq);
        });
      }
    })));
    });
  }

  private checkAgent(labels: Record<string, string> | undefined, roomId: string, botId: string, role: string, threadId?: string) {
    if (labels?.[BOT_LABEL] !== botId || labels[groups.ROOM_ID_LABEL] !== roomId || labels[groups.ROOM_ROLE_LABEL] !== role || (threadId && labels[groups.ROOM_THREAD_ID_LABEL] !== threadId)) throw new Error("群内会话归属不匹配。");
  }

  async delegateThread(caller: { botId: string; agentId: string }, input: { bot: string; title: string; brief: string; artifact_refs?: string[]; idempotency_key?: string }): Promise<GroupThread> {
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
        if (role === "main" && !s.room.members.some(m => m.botId === caller.botId && m.agentId === caller.agentId)) throw new Error("无效的群主线会话。");
        if (role === "thread" && !s.threads.some(t => t.agentId === caller.agentId && t.id === source.labels[groups.ROOM_THREAD_ID_LABEL] && t.status === "running")) throw new Error("无效的群工作线程。");
        if (role !== "main" && role !== "thread") throw new Error("无效的群角色。");
        const state = runtime(s);
        if (!s.room.relayChain) resetChain(s);
        const requestKey = createHash("sha256").update(JSON.stringify([caller.agentId, target.id, input.idempotency_key ?? [input.title, input.brief, input.artifact_refs ?? [], s.room.relayChain?.chainId ?? ""]])).digest("hex");
        let previous = s.threads.find(t => t.id === state.threadRequests[requestKey]);
        if (previous?.endedAt && !input.idempotency_key && (previous.status !== "error" || state.threadDispatched[previous.id])) previous = undefined;
        if (previous && (input.idempotency_key || !previous.endedAt || (!state.threadDispatched[previous.id] && previous.status === "error"))) {
          if (previous.title !== input.title || previous.brief !== input.brief || JSON.stringify(previous.artifactRefs) !== JSON.stringify(input.artifact_refs ?? [])) throw new Error("幂等键已用于不同的委派任务。");
          if (previous.status !== "error" || state.threadDispatched[previous.id]) return structuredClone(previous);
        }
        if (s.room.relayChain?.capped) throw new Error("已触发协作轮次上限，请等待用户拍板。");
        const chain = role === "thread" ? state.threadChains[source.labels[groups.ROOM_THREAD_ID_LABEL]!] : s.room.relayChain?.chainId;
        if (chain && chain !== s.room.relayChain?.chainId) throw new Error("旧轮次线程不得继续自动派发。");
        // 满额的三次已受理派发均可执行；第四次才熔断，回流不重复计数。
        if (s.room.relayChain!.depth >= cap) {
          s.room.relayChain!.capped = true; s.room.relayChain!.cappedAt = now();
          s.room.needsYou = true; s.room.needsYouReason = "loop_cap";
          this.store.append(s, { kind: "loop_cap_alert", text: `已达 Bot 间连续协作上限（${cap} 轮），等待你拍板。` });
          return null;
        }
        s.room.relayChain!.depth++;
        const member = s.room.members.find(m => m.botId === target.id)!;
        if (member.status === "sleeping") {
          member.status = "active";
          this.store.append(s, { kind: "system", text: `已唤醒 ${target.name}` });
        }
        const at = now();
        const thread = previous ?? groups.GroupThreadSchema.parse({ id: threadId, roomId, requesterBotId: caller.botId, targetBotId: target.id, agentId: randomUUID(), title: input.title, brief: input.brief, artifactRefs: input.artifact_refs ?? [], createdAt: at, updatedAt: at });
        thread.status = "running"; thread.error = null; thread.endedAt = null;
        if (!previous) {
          const message = this.store.append(s, { kind: "thread_card", text: `${thread.title} · 运行中`, senderBotId: target.id, threadId: thread.id });
          thread.sourceMessageId = message.id;
          s.threads.push(thread);
        } else this.threadCard(s, thread);
        state.threadRequests[requestKey] = thread.id;
        state.threadChains[thread.id] = s.room.relayChain?.chainId ?? "";
        state.threadInputs[thread.id] = { generation: thread.steerGeneration, prompt: this.threadPrompt(thread) };
        state.threadDispatched[thread.id] = false;
        state.threadReservations[thread.id] = true;
        return structuredClone(thread);
      });
      if (!thread) throw new Error("已触发协作轮次上限，请等待用户拍板。");
      await this.exclusive(`thread:${roomId}:${thread.id}`, () => this.dispatchThread(roomId, thread.id));
      return thread;
    });
  }

  private threadPrompt(thread: GroupThread) { return `任务 Brief：\n${thread.brief}${thread.artifactRefs.length ? `\n\n指定产出物引用：\n${thread.artifactRefs.join("\n")}` : ""}`; }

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
      else await startChat(this.host, this.relay, target, {
        agentId: thread.agentId,
        title: thread.title,
        prompt: this.threadPrompt(thread),
        labels: { [groups.ROOM_ID_LABEL]: roomId, [groups.ROOM_ROLE_LABEL]: "thread", [groups.ROOM_THREAD_ID_LABEL]: threadId },
        modelOverride: member?.modelOverride ?? null,
      });
      await this.store.mutate(roomId, s => { runtime(s).threadDispatched[threadId] = true; });
    } catch (error) {
      await this.store.mutate(roomId, s => {
        const state = runtime(s); const t = s.threads.find(t => t.id === threadId)!;
        t.status = "error"; t.error = (error instanceof Error ? error.message : String(error)).slice(0, 1000); t.endedAt = now();
        if (state.threadReservations[threadId] && state.threadChains[threadId] === s.room.relayChain?.chainId) s.room.relayChain!.depth = Math.max(0, s.room.relayChain!.depth - 1);
        state.threadReservations[threadId] = false;
        this.threadCard(s, t);
      });
      throw error;
    }
  }
  private threadCard(s: GroupRoomSnapshot, t: GroupThread) {
    const card = s.messages.find(m => m.id === t.sourceMessageId);
    if (card) card.text = `${t.title} · ${t.status}\n${t.summaryReply || t.error || ""}`.slice(0, 60_000);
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
      const messageId = randomUUID();
      const previous = await this.store.mutate(input.roomId, s => {
        const state = runtime(s);
        const prior = { thread: structuredClone(s.threads.find(t => t.id === thread.id)!), marker: state.threadInputs[thread.id], chainId: state.threadChains[thread.id], chain: s.room.relayChain, needsYou: s.room.needsYou, needsYouReason: s.room.needsYouReason };
        resetChain(s); state.threadChains[thread.id] = s.room.relayChain!.chainId;
        const t = s.threads.find(t => t.id === thread.id)!;
        t.steerGeneration++; t.status = "running"; t.endedAt = null;
        const prompt = `线程纠偏代次：${t.steerGeneration}（${messageId}）\n${input.text}`;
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
          if (s.room.relayChain?.chainId === previous.newChainId) { s.room.relayChain = previous.chain; s.room.needsYou = previous.needsYou; s.room.needsYouReason = previous.needsYouReason; }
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
      const { thread, ref, agent } = await this.threadRef(input.roomId, input.threadId);
      if (thread.status !== "running" && thread.status !== "permission") return { ok: true as const, thread };
      const permission = agent.pendingPermissions?.[0];
      if (permission) await ref.respondToPermission({ requestId: permission.id, response: { behavior: "deny", interrupt: true, message: "用户已停止此工作线程。" } });
      else if (agent.status === "running" || agent.status === "initializing") await ref.reload();
      else throw new Error("线程已经结束，请刷新状态。");
      await this.store.mutate(input.roomId, s => { const t = s.threads.find(t => t.id === thread.id)!; t.status = "canceled"; t.endedAt = now(); this.threadCard(s, t); });
      return { ok: true as const, thread: (await this.snapshot(input.roomId)).threads.find(t => t.id === thread.id)! };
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

  async handoffSummary(input: RpcInput<typeof groups.groupHandoffSummaryRpc>) {
    const s = await this.snapshot(input.roomId);
    if (!s.room.members.some(m => m.botId === input.targetBotId)) throw new Error("目标不在本群。");
    await this.bot(input.targetBotId);
    return { roomName: s.room.name, draftText: `来自协作群「${s.room.name}」的上下文（可编辑）：\n\n${summary(s)}\n\n请继续协助我处理：` };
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

  async finished(event: Pick<PluginHookEvents["agent.turn.after"], "agent" | "turnId" | "outcome">) {
    const chat = await this.host.chatOf(event.agent.id);
    const roomId = chat?.labels[groups.ROOM_ID_LABEL];
    if (!chat || !roomId || !await this.store.get(roomId)) return;
    return this.roomWork(roomId, async () => {
    const threadId = chat.labels[groups.ROOM_THREAD_ID_LABEL];
    // 无回合身份的旧失败/取消事件不能借用尾页新回合的身份。
    if (chat.labels[groups.ROOM_ROLE_LABEL] === "thread" && event.turnId === null && event.outcome.kind !== "completed") return;
    const key = chat.labels[groups.ROOM_ROLE_LABEL] === "thread" ? `thread:${roomId}:${threadId}` : `main:${roomId}:${chat.botId}`;
    const completionId = `${event.agent.id}:${event.turnId ?? "latest"}`;
    await this.store.mutate(roomId, s => {
      const state = runtime(s);
      if (!state.completions.some(c => c.id === completionId)) state.completions.push({ id: completionId, agentId: event.agent.id, turnId: event.turnId, outcome: event.outcome });
    });
    await this.exclusive(key, async () => {
      const ref = this.host.requirePaseo().agents.ref(event.agent.id);
      let page = await ref.timeline.refetch({ direction: "tail", projection: "projected", limit: 1, wholeTurns: true });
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
      if (event.turnId && !selected.length) throw new Error("群响应尚未出现在时间线，等待重试。");
      const inputs = new Set(selected.flatMap(e => e.item.type === "user_message" ? [e.item.text] : []));
      const reply = lastTurn(selected.map(e => e.item)).reply.slice(0, 60_000);
      const turnKey = `${event.agent.id}:${turnId ?? createHash("sha256").update(JSON.stringify(selected)).digest("hex")}`;
      await this.store.mutate(roomId, s => {
        const state = runtime(s);
        state.completions = state.completions.filter(c => c.id !== completionId);
        if (state.turns.includes(turnKey)) return;
        if (chat.labels[groups.ROOM_ROLE_LABEL] === "thread") {
          const t = s.threads.find(t => t.id === threadId && t.agentId === event.agent.id && t.targetBotId === chat.botId);
          if (!t || t.endedAt) return;
          const expected = state.threadInputs[t.id];
          const prompt = expected?.generation === t.steerGeneration ? expected.prompt : t.steerGeneration === 0 ? this.threadPrompt(t) : null;
          if (!prompt || !inputs.has(prompt)) { state.turns.push(turnKey); return; }
          t.summaryReply = reply.slice(0, 8000); t.stepCount += selected.filter(e => e.item.type === "tool_call").length;
          t.status = event.outcome.kind === "completed" ? "finished" : event.outcome.kind === "failed" ? "error" : "canceled";
          t.error = event.outcome.kind === "failed" ? event.outcome.error.message.slice(0, 1000) : null;
          t.endedAt = now(); this.threadCard(s, t); this.extract(s, reply, chat.botId, t.sourceMessageId, t.id);
          const chain = s.room.relayChain;
          if (chain && state.threadChains[t.id] === chain.chainId && !chain.capped && !s.room.archivedAt) {
            const primary = s.room.members.find(m => m.botId === s.room.primaryBotId);
            const sourceSeq = s.messages.find(m => m.id === t.sourceMessageId)?.seq ?? 0;
            if (primary && t.status !== "canceled" && sourceSeq > primary.visibleFromSeq) {
              this.enqueue(s, primary.botId, `工作线程「${t.title}」已${t.status}，请汇总：\n${t.summaryReply || t.error || "未提供回复"}`);
            }
          }
        } else {
          const member = s.room.members.find(m => m.botId === chat.botId && m.agentId === event.agent.id);
          if (!member) return;
          // 晚到的旧回合只能清除自身输入对应的占位，不能结束后续插话的 pending。
          const pending = s.messages.filter(m => m.pending && m.senderBotId === chat.botId && state.jobs.some(j => j.id === m.id && j.sent && inputs.has(j.prompt)));
          const message = pending[0] ?? this.store.append(s, { kind: "bot", text: "", senderBotId: chat.botId, sourceAgentId: member.agentId ?? null });
          message.text = reply || (event.outcome.kind === "failed" ? event.outcome.error.message : event.outcome.kind === "canceled" ? "本次响应已取消。" : "本次响应未返回文本。"); message.pending = false;
          for (const m of pending.slice(1)) { m.pending = false; m.text = "已合并到本次响应。"; }
          const ids = new Set(pending.map(m => m.id)); state.jobs = state.jobs.filter(j => !ids.has(j.id));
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

  private async refreshPermissions(roomId: string) {
    return this.roomWork(roomId, async () => {
    const s = await this.snapshot(roomId);
    const ids = [...new Set([...s.room.members.flatMap(m => m.agentId ? [m.agentId] : []), ...s.threads.map(t => t.agentId)])];
    const permissions = new Set<string>();
    await Promise.all(ids.map(async id => { const agent = (await this.host.requirePaseo().agents.ref(id).refresh())?.agent; if (agent?.labels?.[groups.ROOM_ID_LABEL] === roomId && agent.pendingPermissions?.length) permissions.add(id); }));
    const pendingInteractionIds = await this.interactionStore.pendingIds(new Set(ids));
    await this.store.mutate(roomId, current => {
      current.pendingInteractionIds = pendingInteractionIds;
      for (const thread of current.threads) {
        if (!thread.endedAt && (thread.status === "running" || thread.status === "permission")) { thread.status = permissions.has(thread.agentId) ? "permission" : "running"; this.threadCard(current, thread); }
      }
      const reason = permissions.size ? "permission" : pendingInteractionIds.length ? "decision" : current.room.relayChain?.capped ? "loop_cap" : null;
      current.room.needsYou = reason !== null;
      current.room.needsYouReason = reason;
    });
    });
  }

  private async recoverAgent(roomId: string, agentId: string) {
    const key = `${roomId}:${agentId}`;
    const sequence = ++this.recoverySequence;
    this.recoveryReads.set(key, sequence);
    try {
      const ref = this.host.requirePaseo().agents.ref(agentId);
      const agent = (await ref.refresh())?.agent;
      if (!agent) return;
      const snapshot = await this.snapshot(roomId);
      const state = runtime(snapshot);
      const thread = snapshot.threads.find(t => t.agentId === agentId && !t.endedAt);
      const prompts = new Set(state.jobs.filter(j => j.agentId === agentId && j.sent && !j.canceled).map(j => j.prompt));
      if (thread) prompts.add(state.threadInputs[thread.id]?.prompt ?? this.threadPrompt(thread));
      if (!prompts.size) return;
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
        if (!failure && !items.some(e => e.item.type === "assistant_message" && e.item.text.trim())) continue;
        await this.finished({ agent: { id: agentId } as PluginHookEvents["agent.turn.after"]["agent"], turnId,
          outcome: failure?.item.type === "error" ? { kind: "failed", error: { message: failure.item.message } } : { kind: "completed" } });
      }
      if (!turns.size && !busy && entries.some(e => e.item.type === "assistant_message" && e.item.text.trim())) {
        await this.finished({ agent: { id: agentId } as PluginHookEvents["agent.turn.after"]["agent"], turnId: null, outcome: { kind: "completed" } });
      }
    } finally {
      if (this.recoveryReads.get(key) === sequence) this.recoveryReads.delete(key);
    }
  }

  private async refreshRoom(roomId: string) {
    return this.roomWork(roomId, async () => {
    await this.flush(roomId);
    const queued = await this.snapshot(roomId);
    for (const thread of queued.threads) {
      await this.exclusive(`thread:${roomId}:${thread.id}`, () => this.dispatchThread(roomId, thread.id));
    }
    for (const completion of runtime(queued).completions) {
      await this.finished({ agent: { id: completion.agentId } as PluginHookEvents["agent.turn.after"]["agent"], turnId: completion.turnId, outcome: completion.outcome });
    }
    const s = await this.snapshot(roomId);
    const ids = [...new Set([...s.room.members.filter(m => s.messages.some(message => message.pending && message.senderBotId === m.botId)).flatMap(m => m.agentId ? [m.agentId] : []), ...s.threads.filter(t => !t.endedAt).map(t => t.agentId)])];
    for (const id of ids) await this.recoverAgent(roomId, id);
    await this.refreshPermissions(roomId);
    });
  }

  refresh(): Promise<void> {
    if (this.stopped || !this.host.paseo) return Promise.resolve();
    this.refreshing ??= (async () => { for (const room of await this.store.list(true)) { if (this.stopped) break; if (!this.deletedRooms.has(room.id)) await this.refreshRoom(room.id); } })().finally(() => { this.refreshing = null; });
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
