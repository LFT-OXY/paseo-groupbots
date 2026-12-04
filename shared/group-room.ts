import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { ComposerAttachmentSchema, WireAttachmentSchema, WireImageSchema } from "./attachments";
import { ChatModelOverrideSchema } from "./bot";
import { TransferProposalCardSchema } from "./handoff";

/** 协作群底层 Paseo Agent 标签常量。 */
export const ROOM_ID_LABEL = "paseo-bots.room-id";
export const ROOM_ROLE_LABEL = "paseo-bots.room-role";
export const ROOM_THREAD_ID_LABEL = "paseo-bots.room-thread-id";

export const DEFAULT_GROUP_LOOP_CAP = 8;
export const MAX_GROUP_LOOP_CAP = 20;
export const MAX_THREAD_TREE_DEPTH = 4;
export const MAIN_CONTEXT_WINDOW = 12;
/** 本群专属指令最大长度（仅注入当前协作群的主线与工作线程）。 */
export const ROOM_INSTRUCTIONS_MAX = 12_000;

/** 协作群自治模式：节点确认后全自动 / 全自动跑到底。 */
export const GroupAutonomyModeSchema = z.enum(["milestone_auto", "full_auto"]);
export type GroupAutonomyMode = z.infer<typeof GroupAutonomyModeSchema>;

export const RoomIdSchema = z.string().regex(/^room-[a-z0-9-]+$/);
export const BotIdRefSchema = z.string().regex(/^[a-z0-9-]+$/);

/** 群成员在当前协作群内的参与状态。 */
export const RoomMemberStatusSchema = z.enum(["active", "sleeping"]);
export type RoomMemberStatus = z.infer<typeof RoomMemberStatusSchema>;

export const RoomMemberSchema = z.object({
  botId: BotIdRefSchema,
  status: RoomMemberStatusSchema.default("active"),
  /** 该成员在本群主线对应的持久 Paseo Agent ID（休眠或尚未发言前为 null）。 */
  agentId: z.string().min(1).nullable().default(null),
  /** 上次向该成员主线 Agent 同步过的最后一条主群消息序号，用于增量注入。 */
  lastSyncedSeq: z.number().int().nonnegative().default(0),
  /** 该成员可见的消息起始序号（不勾选同步摘要邀请进群时，设置为入群时的最新 seq，屏蔽历史与旧摘要）。 */
  visibleFromSeq: z.number().int().nonnegative().default(0),
  /** 是否允许向该成员注入入群前的滚动摘要。 */
  canReadPriorSummary: z.boolean().default(true),
  joinedAt: z.string(),
  /** 该成员在当前协作群内的独立模型/思考深度覆盖（null 表示沿用 Bot 全局默认，不影响其他会话）。 */
  modelOverride: ChatModelOverrideSchema.nullable().default(null),
  /** 已同步过群滚动摘要的主线 Agent ID（避免同长驻 Agent 每轮重复注入 16K 滚动摘要）。 */
  summarySyncedForAgentId: z.string().min(1).nullable().optional(),
  /** 已向当前主线 Agent 同步过的产出库条数（用于增量注入 Library 引用）。 */
  lastSyncedLibraryCount: z.number().int().nonnegative().optional(),
  /** Phase 2 预留：是否为临时特聘角色。 */
  temporary: z.boolean().optional(),
});
export type RoomMember = z.infer<typeof RoomMemberSchema>;

export const NeedsYouReasonSchema = z.enum(["permission", "loop_cap", "decision"]);
export type NeedsYouReason = z.infer<typeof NeedsYouReasonSchema>;

/** 1v1 升群时的来源追踪。 */
export const PromotedFromSchema = z.object({
  botId: BotIdRefSchema,
  chatId: z.string().min(1),
  title: z.string().max(200).nullable().default(null),
  promotedAt: z.string(),
});
export type PromotedFrom = z.infer<typeof PromotedFromSchema>;

/** Bot 间连续接力计数状态，用于 Loop Cap 熔断。 */
export const RelayChainSchema = z.object({
  chainId: z.string().min(1),
  depth: z.number().int().nonnegative().default(0),
  capped: z.boolean().default(false),
  cappedAt: z.string().nullable().default(null),
});
export type RelayChain = z.infer<typeof RelayChainSchema>;

/** 协作群完整元数据（存于 group-rooms/<roomId>/room.json）。 */
export const GroupRoomSchema = z.object({
  id: RoomIdSchema,
  name: z.string().min(1).max(200),
  primaryBotId: BotIdRefSchema.nullable().default(null),
  members: z.array(RoomMemberSchema).default([]),
  /** 结构化滚动摘要：供主群新成员与主控人轻量共享共识，避免全量重读历史。 */
  rollingSummary: z.string().max(16_000).default(""),
  /** 本群专属指令：仅在当前协作群主线与工作线程生效（历史快照默认为空串）。 */
  instructions: z.string().max(ROOM_INSTRUCTIONS_MAX).default(""),
  /** 协作群自治模式（默认节点确认后全自动，兼容旧快照）。 */
  autonomyMode: GroupAutonomyModeSchema.default("milestone_auto"),
  /** 是否已由用户手动暂停自动接力（暂停后正在运行的线程可自然结束，但不再触发下一轮自动回流）。 */
  autoRelayPaused: z.boolean().default(false),
  relayChain: RelayChainSchema.nullable().default(null),
  needsYou: z.boolean().default(false),
  needsYouReason: NeedsYouReasonSchema.nullable().default(null),
  promotedFrom: PromotedFromSchema.nullable().default(null),
  pinned: z.boolean().default(false),
  archivedAt: z.string().nullable().default(null),
  /** 单调递增的未读事件水位（用于 pending 完成或线程状态变更时产生高于原 seq 的未读事件）。 */
  unreadRevision: z.number().int().nonnegative().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Phase 2 预留扩展位（如智能组局目标与临时角色元数据）。 */
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type GroupRoom = z.infer<typeof GroupRoomSchema>;

/** 协作群轻量索引条目（用于左侧融合会话流毫秒级渲染）。 */
export const GroupRoomSummarySchema = z.object({
  id: RoomIdSchema,
  name: z.string().min(1).max(200),
  primaryBotId: BotIdRefSchema.nullable().default(null),
  memberBotIds: z.array(BotIdRefSchema).default([]),
  activeMemberCount: z.number().int().nonnegative().default(0),
  activeThreadCount: z.number().int().nonnegative().default(0),
  libraryCount: z.number().int().nonnegative().default(0),
  needsYou: z.boolean().default(false),
  needsYouReason: NeedsYouReasonSchema.nullable().default(null),
  lastMessagePreview: z.string().max(300).default(""),
  /** 群内最新消息 seq（用于未读水位初始化与已读推进）。 */
  latestSeq: z.number().int().nonnegative().optional(),
  /** 最新非 pending Bot/重要系统状态消息 seq。 */
  latestBotMessageSeq: z.number().int().nonnegative().optional(),
  /** 最近可计入未读的 Bot/重要系统状态消息 seq 列表（最多保留 100 条）。 */
  unreadCandidateSeqs: z.array(z.number().int().positive()).optional(),
  pinned: z.boolean().default(false),
  archivedAt: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type GroupRoomSummary = z.infer<typeof GroupRoomSummarySchema>;

/** 专员工作线程（Thread）状态与摘要（详细步骤按需查 Paseo Agent timeline）。 */
export const GroupThreadStatusSchema = z.enum([
  "running",
  "permission",
  "finished",
  "error",
  "canceled",
]);
export type GroupThreadStatus = z.infer<typeof GroupThreadStatusSchema>;

export const GroupThreadSchema = z.object({
  id: z.string().min(1).max(120),
  roomId: RoomIdSchema,
  requesterBotId: BotIdRefSchema.nullable().default(null),
  /** 发起该工作线程时的精确 Agent ID（主线 Agent 或父线程 Agent）。 */
  requesterAgentId: z.string().min(1).nullable().default(null),
  /** 若由某个工作线程发起，记录父线程 ID；主线发起为 null。 */
  parentThreadId: z.string().min(1).max(120).nullable().default(null),
  /** 同发起者在同一回合/批次内并行派发的分组 ID，用于并行汇聚（Batch Barrier）。 */
  batchId: z.string().min(1).max(120).nullable().default(null),
  /** 该线程所属的串行接力轮次（同批次并行派发共享同一轮次）。 */
  relayRound: z.number().int().nonnegative().default(0),
  targetBotId: BotIdRefSchema,
  /** 该 Thread 对应的独立 Paseo Agent ID。 */
  agentId: z.string().min(1),
  title: z.string().min(1).max(200),
  /** 专员实际收到的独立任务 Brief（绝不含全群闲聊历史）。 */
  brief: z.string().max(20_000),
  /** 显式注入的 Library 产出物或文件引用。 */
  artifactRefs: z.array(z.string()).default([]),
  status: GroupThreadStatusSchema.default("running"),
  summaryReply: z.string().max(8_000).default(""),
  error: z.string().max(1_000).nullable().default(null),
  stepCount: z.number().int().nonnegative().default(0),
  /** 每次线程内 steer 递增的执行代次，防止晚到旧回执覆盖新 steer。 */
  steerGeneration: z.number().int().nonnegative().default(0),
  sourceMessageId: z.string().nullable().default(null),
  /** 线程进入需关注状态（error / permission）时分配的未读事件水位。 */
  attentionUnreadSeq: z.number().int().positive().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  endedAt: z.string().nullable().default(null),
});
export type GroupThread = z.infer<typeof GroupThreadSchema>;

/** 本群 Library 产出物类型。 */
export const GroupLibraryKindSchema = z.enum(["doc", "prototype", "code", "file"]);
export type GroupLibraryKind = z.infer<typeof GroupLibraryKindSchema>;

export const GroupLibraryItemSchema = z.object({
  id: z.string().min(1).max(120),
  roomId: RoomIdSchema,
  kind: GroupLibraryKindSchema,
  title: z.string().min(1).max(200),
  pathOrUrl: z.string().max(1_000).default(""),
  previewSnippet: z.string().max(4_000).default(""),
  authorBotId: BotIdRefSchema.nullable().default(null),
  sourceMessageId: z.string().nullable().default(null),
  sourceThreadId: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type GroupLibraryItem = z.infer<typeof GroupLibraryItemSchema>;

/** 协作群主时间线消息。 */
export const GroupMessageKindSchema = z.enum([
  "user",
  "bot",
  "system",
  "thread_card",
  "loop_cap_alert",
]);
export type GroupMessageKind = z.infer<typeof GroupMessageKindSchema>;

export const GroupMessageSchema = z.object({
  id: z.string().min(1).max(120),
  roomId: RoomIdSchema,
  seq: z.number().int().positive(),
  kind: GroupMessageKindSchema,
  senderBotId: BotIdRefSchema.nullable().default(null),
  text: z.string().max(60_000).default(""),
  mentions: z.array(BotIdRefSchema).default([]),
  /** 当 kind === "thread_card" 时关联的 Thread ID。 */
  threadId: z.string().nullable().default(null),
  /** 当 kind === "bot" 且该消息正在流式/异步执行中时的标记。 */
  pending: z.boolean().optional(),
  /** 当 kind === "bot" 时产生该消息的真实来源 Agent ID（用于成员换模后旧降级卡精准溯源）。 */
  sourceAgentId: z.string().min(1).nullable().optional(),
  /** 当 kind === "bot" 时该回复所对应的源用户消息 ID（用于 AI 气泡顶部引用原话）。 */
  replyToMessageId: z.string().min(1).max(120).nullable().optional(),
  /** 本条消息进入可计入未读态（如 pending 收敛完成、thread_card 转入异常/审批）时分配的单调未读水位。 */
  unreadSeq: z.number().int().positive().optional(),
  /** 客户端乐观消息去重键。 */
  clientMessageId: z.string().max(120).optional(),
  /** 本条消息携带的附件（图片/文本/文件），供用户气泡渲染与历史回显。 */
  attachments: z.array(ComposerAttachmentSchema).default([]),
  createdAt: z.string(),
});
export type GroupMessage = z.infer<typeof GroupMessageSchema>;

/** 群成员通过 ask_bot 派发的外部/队内委派子会话实时摘要（动态聚合，不落盘）。 */
export const GroupDelegationSchema = z.object({
  agentId: z.string().min(1),
  requesterBotId: BotIdRefSchema,
  targetBotId: BotIdRefSchema,
  title: z.string().max(200).default(""),
  status: GroupThreadStatusSchema,
  pendingPermissionCount: z.number().int().nonnegative().default(0),
  createdAt: z.string().default(""),
  updatedAt: z.string().default(""),
});
export type GroupDelegation = z.infer<typeof GroupDelegationSchema>;

/** 单群完整快照（供 GroupChatPane 渲染）。 */
export const GroupRoomSnapshotSchema = z.object({
  room: GroupRoomSchema,
  messages: z.array(GroupMessageSchema),
  threads: z.array(GroupThreadSchema),
  library: z.array(GroupLibraryItemSchema),
  /** 当前正在执行中的主群发言 Bot ID 列表。 */
  runningBotIds: z.array(BotIdRefSchema).default([]),
  /** 本群当前存在待审批权限或待确认交互的成员 Bot ID 列表（动态聚合）。 */
  permissionBotIds: z.array(BotIdRefSchema).default([]),
  /** 本群成员通过 ask_bot 派发的活跃/历史委派子会话（通过 ASKED_IN_LABEL 动态聚合）。 */
  delegations: z.array(GroupDelegationSchema).default([]),
  /** 本群当前待用户确认的显式决策卡（Interaction）ID 列表。 */
  pendingInteractionIds: z.array(z.string()).default([]),
  /** 归属于本群主线或工作线程 Agent、仍需在群内展示的提案（propose_changes/skill/routine）ID 列表。 */
  pendingProposalIds: z.array(z.string()).default([]),
  /** 本群主线向群外成员发起、尚未确认或取消的 propose_transfer 转交卡（决议账本有结果后移除）。 */
  pendingTransferProposals: z.array(TransferProposalCardSchema).default([]),
});
export type GroupRoomSnapshot = z.infer<typeof GroupRoomSnapshotSchema>;

// ---------------------------------------------------------------- 纯函数工具

/** 生成新的协作群 ID。 */
export function newRoomId(): string {
  return `room-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 从消息文本中按成员名兜底解析 @mention（优先合并显式传入的 mentionIds）。 */
export function resolveGroupMentions(
  text: string,
  members: readonly { botId: string; name: string }[],
  explicitMentionIds?: readonly string[],
): string[] {
  const memberSet = new Set(members.map((m) => m.botId));
  const found: string[] = [];
  const add = (id: string) => {
    if (memberSet.has(id) && !found.includes(id)) found.push(id);
  };
  for (const id of explicitMentionIds ?? []) add(id);

  // 按名称长度降序匹配，避免短名字误命中长名字前缀
  const sorted = [...members]
    .filter((m) => m.name.trim().length > 0)
    .sort((a, b) => b.name.trim().length - a.name.trim().length);
  for (const member of sorted) {
    const escaped = member.name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(^|[\\s(（【\\[,])${"@"}${escaped}(?=$|[\\s,，。.:：;；!！?？)）】\\]])`, "i");
    if (regex.test(text)) add(member.botId);
  }
  return found;
}

/** 计算一条主群消息的目标发言人（严格防 O(N²) 抢答规则）。 */
export function resolveTargetResponders(
  room: Pick<GroupRoom, "primaryBotId" | "members">,
  mentionBotIds: readonly string[],
): string[] {
  const memberIds = new Set(room.members.map((m) => m.botId));
  const validMentions = mentionBotIds.filter((id, idx) => memberIds.has(id) && mentionBotIds.indexOf(id) === idx);
  if (validMentions.length > 0) return validMentions;
  if (room.primaryBotId && memberIds.has(room.primaryBotId)) return [room.primaryBotId];
  const firstActive = room.members.find((m) => m.status === "active");
  if (firstActive) return [firstActive.botId];
  return room.members[0] ? [room.members[0].botId] : [];
}

/** 从完整群数据构建轻量摘要条目。 */
export function toGroupRoomSummary(
  room: GroupRoom,
  messages: readonly GroupMessage[],
  threads: readonly GroupThread[],
  library: readonly GroupLibraryItem[],
): GroupRoomSummary {
  const lastVisible = [...messages].reverse().find((m) => m.text.trim().length > 0 || (m.attachments?.length ?? 0) > 0);
  const activeThreadCount = threads.filter((t) => t.status === "running" || t.status === "permission").length;
  const previewRaw = lastVisible?.text.trim()
    ? lastVisible.text
    : lastVisible && (lastVisible.attachments?.length ?? 0) > 0
      ? `[${lastVisible.attachments.length} attachment${lastVisible.attachments.length > 1 ? "s" : ""}]`
      : "";
  const unreadCandidateSeqs = Array.from(
    new Set(
      messages
        .filter((m) => {
          if (m.pending) return false;
          if (m.kind === "bot" || m.kind === "loop_cap_alert") return true;
          if (m.kind === "thread_card" && m.threadId) {
            const thread = threads.find((t) => t.id === m.threadId);
            return thread?.status === "error" || thread?.status === "permission";
          }
          return false;
        })
        .map((m) => {
          if (m.kind === "thread_card" && m.threadId) {
            const thread = threads.find((t) => t.id === m.threadId);
            return Math.max(m.unreadSeq ?? m.seq, thread?.attentionUnreadSeq ?? 0);
          }
          return m.unreadSeq ?? m.seq;
        }),
    ),
  )
    .sort((a, b) => a - b)
    .slice(-100);
  const latestBotMessageSeq = unreadCandidateSeqs.at(-1) ?? 0;
  const latestSeq = Math.max(messages.at(-1)?.seq ?? 0, room.unreadRevision ?? 0, latestBotMessageSeq);
  return {
    id: room.id,
    name: room.name,
    primaryBotId: room.primaryBotId,
    memberBotIds: room.members.map((m) => m.botId),
    activeMemberCount: room.members.filter((m) => m.status === "active").length,
    activeThreadCount,
    libraryCount: library.length,
    needsYou: room.needsYou,
    needsYouReason: room.needsYouReason,
    lastMessagePreview: previewRaw.replace(/\s+/g, " ").trim().slice(0, 140),
    latestSeq,
    latestBotMessageSeq,
    unreadCandidateSeqs,
    pinned: room.pinned,
    archivedAt: room.archivedAt,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  };
}

// ---------------------------------------------------------------- RPC 契约

/** 拉取所有协作群轻量索引（左侧融合会话流使用）。 */
export const groupListRpc = defineRpc({
  name: "bots.groups.list",
  input: z.object({ includeArchived: z.boolean().optional() }),
  output: z.object({ rooms: z.array(GroupRoomSummarySchema) }),
});

/** 获取单个协作群完整快照。 */
export const groupGetRpc = defineRpc({
  name: "bots.groups.get",
  input: z.object({ roomId: RoomIdSchema }),
  output: z.object({ snapshot: GroupRoomSnapshotSchema.nullable() }),
});

/** 创建新协作群。 */
export const groupCreateRpc = defineRpc({
  name: "bots.groups.create",
  input: z.object({
    name: z.string().trim().min(1).max(200),
    memberBotIds: z.array(BotIdRefSchema).min(1).max(50),
    primaryBotId: BotIdRefSchema.nullable().optional(),
    autonomyMode: GroupAutonomyModeSchema.optional(),
    instructions: z.string().trim().max(ROOM_INSTRUCTIONS_MAX).optional(),
  }),
  output: z.object({ snapshot: GroupRoomSnapshotSchema }),
});

/** 更新协作群配置（重命名、切换主控、成员在席/休眠、自治模式、暂停/恢复自动接力、置顶、归档、本群专属指令）。 */
export const groupUpdateRpc = defineRpc({
  name: "bots.groups.update",
  input: z.object({
    roomId: RoomIdSchema,
    name: z.string().trim().min(1).max(200).optional(),
    primaryBotId: BotIdRefSchema.optional(),
    memberStatus: z.object({ botId: BotIdRefSchema, status: RoomMemberStatusSchema }).optional(),
    autonomyMode: GroupAutonomyModeSchema.optional(),
    autoRelayPaused: z.boolean().optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    instructions: z.string().trim().max(ROOM_INSTRUCTIONS_MAX).optional(),
  }),
  output: z.object({ snapshot: GroupRoomSnapshotSchema }),
});

/** 随时邀请新成员进群（支持多选 Bot，可选同步前文摘要）。 */
export const groupInviteRpc = defineRpc({
  name: "bots.groups.invite",
  input: z.object({
    roomId: RoomIdSchema,
    botIds: z.array(BotIdRefSchema).min(1).max(50),
    syncSummary: z.boolean().default(true),
  }),
  output: z.object({ snapshot: GroupRoomSnapshotSchema, addedBotIds: z.array(BotIdRefSchema) }),
});

/** 将成员移出本群（仅移出群聊，不删除 Bot 及其记忆/产出物）。 */
export const groupRemoveMemberRpc = defineRpc({
  name: "bots.groups.remove-member",
  input: z.object({
    roomId: RoomIdSchema,
    botId: BotIdRefSchema,
  }),
  output: z.object({ snapshot: GroupRoomSnapshotSchema }),
});

/** 在协作群发送用户消息（非回合制异步路由：不 @ 仅主控响应，@ 仅被 @ 者响应，休眠自动唤醒，支持图片/文件附件）。 */
export const groupSendRpc = defineRpc({
  name: "bots.groups.send",
  input: z
    .object({
      roomId: RoomIdSchema,
      text: z.string().trim().max(60_000).default(""),
      mentions: z.array(BotIdRefSchema).max(20).optional(),
      clientMessageId: z.string().max(120).optional(),
      images: z.array(WireImageSchema).max(20).optional(),
      attachments: z.array(WireAttachmentSchema).max(20).optional(),
    })
    .refine(
      (value) => value.text.length > 0 || (value.images?.length ?? 0) > 0 || (value.attachments?.length ?? 0) > 0,
      { message: "消息内容与附件不能同时为空。" },
    ),
  output: z.object({
    snapshot: GroupRoomSnapshotSchema,
    dispatchedBotIds: z.array(BotIdRefSchema),
    awakenedBotIds: z.array(BotIdRefSchema),
  }),
});

/** 群内单独设置/恢复某成员的模型或思考深度（仅作用于当前群，绝不修改 Bot 全局配置）。 */
export const groupSetMemberModelRpc = defineRpc({
  name: "bots.groups.set-member-model",
  input: z.object({
    roomId: RoomIdSchema,
    botId: BotIdRefSchema,
    /** 目标模型覆盖；传 null 表示恢复该 Bot 全局默认配置。 */
    modelOverride: ChatModelOverrideSchema.nullable(),
  }),
  output: z.object({
    snapshot: GroupRoomSnapshotSchema,
    mode: z.enum(["persisted_only", "updated_in_place", "forked"]),
    notice: z.string().nullable().default(null),
    partialWarning: z.string().nullable().default(null),
  }),
});

/** 在展开的专员 Thread 内直接异步插话纠偏。 */
export const groupThreadSteerRpc = defineRpc({
  name: "bots.groups.thread-steer",
  input: z.object({
    roomId: RoomIdSchema,
    threadId: z.string().min(1).max(120),
    text: z.string().trim().min(1).max(20_000),
  }),
  output: z.object({ ok: z.literal(true), thread: GroupThreadSchema }),
});

/** 中止正在运行的专员 Thread。 */
export const groupThreadStopRpc = defineRpc({
  name: "bots.groups.thread-stop",
  input: z.object({
    roomId: RoomIdSchema,
    threadId: z.string().min(1).max(120),
  }),
  output: z.object({ ok: z.literal(true), thread: GroupThreadSchema }),
});

/** 中止协作群中正在执行的主线成员响应，并立即收敛对应 pending 气泡与排队 job。 */
export const groupStopMainTurnRpc = defineRpc({
  name: "bots.groups.stop-main-turn",
  input: z.object({
    roomId: RoomIdSchema,
    botId: BotIdRefSchema.optional(),
    messageId: z.string().min(1).max(120).optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    stoppedBotIds: z.array(BotIdRefSchema),
    stoppedMessageIds: z.array(z.string()),
    snapshot: GroupRoomSnapshotSchema,
  }),
});

/** Loop Cap 熔断后，由用户拍板重置本轮计数并解除 Needs you。 */
export const groupLoopContinueRpc = defineRpc({
  name: "bots.groups.loop-continue",
  input: z.object({
    roomId: RoomIdSchema,
    prompt: z.string().trim().max(20_000).optional(),
  }),
  output: z.object({ snapshot: GroupRoomSnapshotSchema }),
});

/** 1v1 私聊一键「+ 拉人升群」：保留原历史并向新成员注入摘要上下文。 */
export const groupPromoteRpc = defineRpc({
  name: "bots.groups.promote",
  input: z.object({
    sourceBotId: BotIdRefSchema,
    sourceChatId: z.string().min(1).nullable(),
    name: z.string().trim().min(1).max(200),
    inviteBotIds: z.array(BotIdRefSchema).min(1).max(50),
    syncSummary: z.boolean().default(true),
  }),
  output: z.object({ snapshot: GroupRoomSnapshotSchema }),
});

/** 协作群「Continue with a Bot」：提取群末段决策摘要供 1v1 续聊上下文状态条挂载。 */
export const groupHandoffSummaryRpc = defineRpc({
  name: "bots.groups.handoff-summary",
  input: z.object({
    roomId: RoomIdSchema,
    targetBotId: BotIdRefSchema,
  }),
  output: z.object({
    roomName: z.string(),
    draftText: z.string(),
    /** 纯净结构化摘要文本（不含旧输入框前后缀模板），供 v6.2 上下文状态条展示与发送时隐式附带。 */
    summaryText: z.string().optional(),
    /** 摘要覆盖的消息条数。 */
    messageCount: z.number().int().nonnegative().optional(),
  }),
});

/** 读取本群 Library 产出物的真实文件内容预览（与来源消息摘录区分）。 */
export const groupLibraryPreviewRpc = defineRpc({
  name: "bots.groups.library-preview",
  input: z.object({
    roomId: RoomIdSchema,
    itemId: z.string().min(1).max(120),
  }),
  output: z.object({
    kind: z.enum(["file", "url", "excerpt"]),
    title: z.string(),
    pathOrUrl: z.string(),
    content: z.string(),
    truncated: z.boolean().default(false),
    error: z.string().nullable().default(null),
  }),
});

/** 永久物理删除协作群：中止并归档关联 Agent，移除索引并删除磁盘目录。 */
export const groupDeleteRoomRpc = defineRpc({
  name: "bots.groups.delete",
  input: z.object({
    roomId: RoomIdSchema,
  }),
  output: z.object({
    ok: z.literal(true),
    roomId: RoomIdSchema,
  }),
});
