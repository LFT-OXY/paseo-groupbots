import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { copyText, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Linking, Pressable, Text, TextInput, View } from "react-native";
import { groupLibraryPreviewRpc, ROOM_INSTRUCTIONS_MAX } from "../../shared/group-room";
import type { Bot, ChatModelOverride } from "../../shared/bot";
import type {
  GroupAutonomyMode,
  GroupDelegation,
  GroupLibraryItem,
  GroupLibraryKind,
  GroupRoom,
  GroupThread,
  GroupThreadStatus,
  RoomMember,
  RoomMemberStatus,
} from "../../shared/group-room";
import { groupMemberActions } from "./v53-view";
import { Avatar } from "../Avatar";
import { ModelPicker } from "../chat/composer/ModelPicker";
import type { BotHost } from "../data";
import { useI18n } from "../i18n";
import { errorText, nativeTokens, useHover, withAlpha } from "../native";
import { Button } from "../panel/controls";
import { ui } from "../typography";
import { measureAnchor, useMenu, type MenuEntry } from "../ui/Menu";
import { tooltip } from "../ui/Tooltip";

type Colors = PluginTheme["colors"];

export type GroupDrawerTab = "members" | "threads" | "library";

export function canStopGroupThread(
  thread: GroupThread,
  threads: readonly GroupThread[],
  room?: Pick<GroupRoom, "autoRelayPaused" | "relayChain" | "meta">,
): boolean {
  if (thread.status === "running" || thread.status === "permission") return true;
  if (thread.status !== "finished") return false;

  // 暂停或待续跑期间子线程虽已结束但批次尚未结算时，父线程仍处于可停止窗口（与服务端 hasPendingChildren 对齐）。
  const rt = room?.meta?.groupRuntime as {
    threadChains?: Record<string, string>;
    dispatchedBatches?: Record<string, boolean>;
    threadDispatched?: Record<string, boolean>;
    parentContinuations?: Array<{ parentThreadId: string; chainId: string; sent?: boolean; canceled?: boolean }>;
  } | undefined;
  const parentChainId = rt?.threadChains?.[thread.id];
  const activeChainId = room?.relayChain?.chainId;
  if (rt && parentChainId && (!activeChainId || parentChainId === activeChainId)) {
    if (rt.parentContinuations?.some((c) => c.parentThreadId === thread.id && c.chainId === parentChainId && !c.sent && !c.canceled)) {
      return true;
    }
    const hasUnsettledChildBatch = threads.some((child) => {
      if (child.parentThreadId !== thread.id) return false;
      if (rt.threadChains?.[child.id] !== parentChainId) return false;
      if (!child.endedAt) return true;
      if (child.status === "canceled") return false;
      if (rt.threadDispatched?.[child.id] === false && child.status === "error" && child.endedAt !== null) return false;
      const batchKey = child.batchId ? `${parentChainId}:${child.batchId}` : `legacy:${child.id}`;
      return !rt.dispatchedBatches?.[batchKey];
    });
    if (hasUnsettledChildBatch) return true;
  }

  // 父回合结束不代表子树结束；用已访问集合防止异常父子环造成死循环。
  const visited = new Set([thread.id]);
  const pending = [thread.id];
  while (pending.length > 0) {
    const parentId = pending.pop()!;
    for (const child of threads) {
      if (child.parentThreadId !== parentId || visited.has(child.id)) continue;
      if (child.status === "running" || child.status === "permission") return true;
      visited.add(child.id);
      pending.push(child.id);
    }
  }
  return false;
}
export type LibraryFilter = "all" | "doc" | "prototype" | "code";
export type MemberWorkStateKind = "permission" | "working" | "sleeping" | "idle";

export interface MemberWorkState {
  kind: MemberWorkStateKind;
  /** 正在运行或待审批的关联 thread + delegation 数量（不含主线本身）。 */
  activeTaskCount: number;
  /** 成员主线是否正在运行。 */
  mainRunning: boolean;
  /** 点击状态微标时可优先跳转的目标会话（botId + agentId）。 */
  targetSession: { botId: string; agentId: string } | null;
}

/**
 * 计算群成员实时工作态（PRD 2.1）：
 * 优先级：permission（待审批） > working（工作中） > sleeping（休眠） > idle（空闲）。
 */
export function resolveMemberWorkState(input: {
  member: Pick<RoomMember, "botId" | "status" | "agentId">;
  runningBotIds: readonly string[];
  permissionBotIds: readonly string[];
  threads: readonly Pick<GroupThread, "requesterBotId" | "targetBotId" | "agentId" | "status">[];
  delegations: readonly Pick<GroupDelegation, "requesterBotId" | "targetBotId" | "agentId" | "status">[];
}): MemberWorkState {
  const { member, runningBotIds, permissionBotIds, threads, delegations } = input;
  const isRelated = (item: { requesterBotId: string | null; targetBotId: string }) =>
    item.targetBotId === member.botId || item.requesterBotId === member.botId;

  const relatedThreads = threads.filter(isRelated);
  const relatedDelegations = delegations.filter(isRelated);

  const permThreads = relatedThreads.filter((t) => t.status === "permission");
  const permDelegations = relatedDelegations.filter((d) => d.status === "permission");
  const runningThreads = relatedThreads.filter((t) => t.status === "running");
  const runningDelegations = relatedDelegations.filter((d) => d.status === "running");

  const mainRunning = runningBotIds.includes(member.botId);
  const hasPermission =
    permissionBotIds.includes(member.botId) || permThreads.length > 0 || permDelegations.length > 0;

  if (hasPermission) {
    const firstPermThread = permThreads[0];
    const firstPermDelegation = permDelegations[0];
    const targetSession = firstPermThread
      ? { botId: firstPermThread.targetBotId, agentId: firstPermThread.agentId }
      : firstPermDelegation
        ? { botId: firstPermDelegation.targetBotId, agentId: firstPermDelegation.agentId }
        : member.agentId
          ? { botId: member.botId, agentId: member.agentId }
          : null;
    return {
      kind: "permission",
      activeTaskCount: permThreads.length + permDelegations.length + runningThreads.length + runningDelegations.length,
      mainRunning,
      targetSession,
    };
  }

  const runningTaskCount = runningThreads.length + runningDelegations.length;
  if (mainRunning || runningTaskCount > 0) {
    const ownRunningThread = runningThreads.find((t) => t.targetBotId === member.botId);
    const firstRunningThread = runningThreads[0];
    const firstRunningDelegation = runningDelegations[0];
    const targetSession = ownRunningThread
      ? { botId: ownRunningThread.targetBotId, agentId: ownRunningThread.agentId }
      : mainRunning && member.agentId
        ? { botId: member.botId, agentId: member.agentId }
        : firstRunningThread
          ? { botId: firstRunningThread.targetBotId, agentId: firstRunningThread.agentId }
          : firstRunningDelegation
            ? { botId: firstRunningDelegation.targetBotId, agentId: firstRunningDelegation.agentId }
            : member.agentId
              ? { botId: member.botId, agentId: member.agentId }
              : null;
    return {
      kind: "working",
      activeTaskCount: runningTaskCount,
      mainRunning,
      targetSession,
    };
  }

  const fallbackSession = member.agentId ? { botId: member.botId, agentId: member.agentId } : null;
  if (member.status === "sleeping") {
    return { kind: "sleeping", activeTaskCount: 0, mainRunning: false, targetSession: fallbackSession };
  }
  return { kind: "idle", activeTaskCount: 0, mainRunning: false, targetSession: fallbackSession };
}

export type AggregatedThreadItem = (
  | { kind: "thread"; id: string; status: GroupThreadStatus; updatedAt: string; thread: GroupThread }
  | { kind: "delegation"; id: string; status: GroupThreadStatus; updatedAt: string; delegation: GroupDelegation }
) & { children?: AggregatedThreadItem[] };

export function threadTreeHasStatus(item: AggregatedThreadItem, status: GroupThreadStatus): boolean {
  return item.status === status || (item.children ?? []).some((child) => threadTreeHasStatus(child, status));
}

export function threadSubtaskCount(item: AggregatedThreadItem): number {
  return (item.children ?? []).reduce((sum, child) => sum + 1 + threadSubtaskCount(child), 0);
}

export function ThreadTreeBranch({ colors, item, renderCard }: { colors: Colors; item: AggregatedThreadItem; renderCard(item: AggregatedThreadItem): ReactNode }) {
  const { t } = useI18n();
  const active = threadTreeHasStatus(item, "running") || threadTreeHasStatus(item, "permission");
  const [choice, setChoice] = useState<{ active: boolean; expanded: boolean } | null>(null);
  const expanded = choice?.active === active ? choice.expanded : active;
  const count = threadSubtaskCount(item);
  return <View style={{ gap: 6 }}>
    {renderCard(item)}
    {count > 0 ? <>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setChoice({ active, expanded: !expanded })} style={{ flexDirection: "row", alignItems: "center", gap: 4, padding: 6 }}>
        <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={12} color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>{t("group.thread.subtasksBadge", { count })}</Text>
      </Pressable>
      {expanded ? <View style={{ marginLeft: 12, gap: 6 }}>{item.children?.map((child) => <ThreadTreeBranch key={child.id} colors={colors} item={child} renderCard={renderCard} />)}</View> : null}
    </> : null}
  </View>;
}

export interface GroupedThreadItems {
  running: AggregatedThreadItem[];
  attention: AggregatedThreadItem[];
  done: AggregatedThreadItem[];
}

function parseTimestampMs(iso: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/** 聚合群工作线程与 ask_bot 委派子会话，统一按「进行中 → 待处理 → 已完成/失败」分组并按更新时间降序。 */
export function groupThreadsAndDelegations(
  threads: readonly GroupThread[],
  delegations: readonly GroupDelegation[],
): GroupedThreadItems {
  const candidates: AggregatedThreadItem[] = [
    ...threads.map(
      (thread): AggregatedThreadItem => ({
        kind: "thread",
        id: `thread:${thread.id}`,
        status: thread.status,
        updatedAt: thread.updatedAt || thread.createdAt,
        thread,
      }),
    ),
    ...delegations.map(
      (delegation): AggregatedThreadItem => ({
        kind: "delegation",
        id: `delegation:${delegation.agentId}`,
        status: delegation.status,
        updatedAt: delegation.updatedAt || delegation.createdAt,
        delegation,
      }),
    ),
  ];

  const unique = new Map<string, AggregatedThreadItem>();
  for (const item of candidates) {
    const agentId = item.kind === "thread" ? item.thread.agentId : item.delegation.agentId;
    if (!unique.has(agentId)) unique.set(agentId, item);
  }
  const items = [...unique.values()];
  items.sort((a, b) => parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt));
  const byThreadId = new Map<string, AggregatedThreadItem>();
  // 去重前的 ID 也映射到保留项，让子任务仍能找到父级。
  for (const thread of threads) byThreadId.set(thread.id, unique.get(thread.agentId)!);
  const parents = new Map<AggregatedThreadItem, AggregatedThreadItem>();
  for (const item of items) {
    if (item.kind !== "thread" || !item.thread.parentThreadId) continue;
    const parent = byThreadId.get(item.thread.parentThreadId);
    if (!parent || parent === item) continue;
    let cursor: AggregatedThreadItem | undefined = parent;
    const visited = new Set<AggregatedThreadItem>([item]);
    while (cursor && !visited.has(cursor)) { visited.add(cursor); cursor = parents.get(cursor); }
    if (cursor) continue;
    parents.set(item, parent);
    (parent.children ??= []).push(item);
  }

  const running: AggregatedThreadItem[] = [];
  const attention: AggregatedThreadItem[] = [];
  const done: AggregatedThreadItem[] = [];
  for (const item of items) {
    if (parents.has(item)) continue;
    if (threadTreeHasStatus(item, "permission")) attention.push(item);
    else if (threadTreeHasStatus(item, "running")) running.push(item);
    else done.push(item);
  }
  return { running, attention, done };
}

/** 统计活跃的群工作线程与 ask_bot 委派总数（供顶栏角标与输入框提示条同步使用）。 */
export function countActiveWorkItems(
  threads: readonly Pick<GroupThread, "status">[],
  delegations: readonly Pick<GroupDelegation, "status">[],
): { activeThreads: number; activeDelegations: number; activeTotal: number; total: number } {
  const activeThreads = threads.filter((t) => t.status === "running" || t.status === "permission").length;
  const activeDelegations = delegations.filter((d) => d.status === "running" || d.status === "permission").length;
  return {
    activeThreads,
    activeDelegations,
    activeTotal: activeThreads + activeDelegations,
    total: threads.length + delegations.length,
  };
}

function formatShortTime(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 右侧三合一抽屉互斥切换纯函数：点击已打开的 Tab 收起，点击其他 Tab 切换。 */
export function toggleRightDrawer(
  current: GroupDrawerTab | null,
  target: GroupDrawerTab,
): GroupDrawerTab | null {
  return current === target ? null : target;
}

export interface GroupRightDrawerProps {
  colors: Colors;
  mode: GroupDrawerTab;
  readOnly?: boolean;
  room: GroupRoom;
  threads: readonly GroupThread[];
  delegations?: readonly GroupDelegation[];
  library: readonly GroupLibraryItem[];
  botsById: ReadonlyMap<string, Bot>;
  teamNameByBotId: ReadonlyMap<string, string>;
  expandedThreadId: string | null;
  compact: boolean;
  localHost?: BotHost | null;
  runningBotIds?: readonly string[];
  permissionBotIds?: readonly string[];
  onClose(): void;
  onInviteMembers(): void;
  onChangeAutonomyMode?(mode: GroupAutonomyMode): Promise<void>;
  onSaveInstructions?(text: string): Promise<void>;
  onSetPrimary(botId: string): void;
  onToggleMemberStatus(botId: string, nextStatus: RoomMemberStatus): void;
  onContinue1v1(botId: string): void;
  onRemoveMember(botId: string): void;
  onSetMemberModel?(
    botId: string,
    modelOverride: ChatModelOverride | null,
  ): Promise<{ notice?: string | null; partialWarning?: string | null }>;
  onFocusThread(threadId: string): void;
  onSteerThread(threadId: string, text: string): Promise<void>;
  onStopThread(threadId: string): Promise<void>;
  onOpenAgentSession?(botId: string, agentId: string): void;
  onOpenThreads?(): void;
}

export function GroupRightDrawer({
  colors,
  mode,
  readOnly = false,
  room,
  threads,
  delegations = [],
  library,
  botsById,
  teamNameByBotId,
  expandedThreadId,
  compact,
  localHost = null,
  runningBotIds = [],
  permissionBotIds = [],
  onClose,
  onInviteMembers,
  onChangeAutonomyMode,
  onSaveInstructions,
  onSetPrimary,
  onToggleMemberStatus,
  onContinue1v1,
  onRemoveMember,
  onSetMemberModel,
  onFocusThread,
  onSteerThread,
  onStopThread,
  onOpenAgentSession,
  onOpenThreads,
}: GroupRightDrawerProps) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);

  const headerTitle =
    mode === "members"
      ? t("group.drawer.members")
      : mode === "threads"
        ? t("group.drawer.threads")
        : t("group.drawer.library");

  const headerIcon = mode === "members" ? "Users" : mode === "threads" ? "GitBranch" : "FolderOpen";

  return (
    <View
      style={{
        width: compact ? "100%" : 320,
        // 覆盖层已限定高度，原生布局仍需让抽屉占满父级才能分配正文滚动空间。
        ...(compact ? { flex: 1 } : {}),
        flexShrink: 0,
        minHeight: 0,
        backgroundColor: tokens.surfaceSidebar,
        borderLeftWidth: compact ? 0 : 1,
        borderLeftColor: colors.border,
      }}
    >
      {/* 抽屉顶部栏 */}
      <View
        style={{
          height: 40,
          paddingHorizontal: 12,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          backgroundColor: colors.surface0,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name={headerIcon} size={14} color={colors.accent} />
          <Text style={{ fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>{headerTitle}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("common.close")}
          onPress={onClose}
          style={({ pressed }) => ({
            width: 26,
            height: 26,
            borderRadius: 6,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? tokens.interactionHighlight : "transparent",
          })}
        >
          <Icon name="X" size={14} color={colors.foregroundMuted} />
        </Pressable>
      </View>

      {mode === "members" ? (
        <MembersDrawerBody
          colors={colors}
          room={room}
          threads={threads}
          delegations={delegations}
          botsById={botsById}
          teamNameByBotId={teamNameByBotId}
          localHost={localHost}
          runningBotIds={runningBotIds}
          permissionBotIds={permissionBotIds}
          compact={compact}
          readOnly={readOnly}
          onInviteMembers={onInviteMembers}
          onChangeAutonomyMode={onChangeAutonomyMode}
          onSaveInstructions={onSaveInstructions}
          onSetPrimary={onSetPrimary}
          onToggleMemberStatus={onToggleMemberStatus}
          onContinue1v1={onContinue1v1}
          onRemoveMember={onRemoveMember}
          onSetMemberModel={onSetMemberModel}
          onOpenAgentSession={onOpenAgentSession}
          onOpenThreads={onOpenThreads}
        />
      ) : mode === "threads" ? (
        <ThreadsDrawerBody
          colors={colors}
          room={room}
          threads={threads}
          delegations={delegations}
          botsById={botsById}
          expandedThreadId={expandedThreadId}
          readOnly={readOnly}
          onFocusThread={onFocusThread}
          onSteerThread={onSteerThread}
          onStopThread={onStopThread}
          onOpenAgentSession={onOpenAgentSession}
        />
      ) : (
        <LibraryDrawerBody roomId={room.id} colors={colors} library={library} botsById={botsById} />
      )}
    </View>
  );
}

function RoomInstructions({ colors, value, readOnly, onSave }: {
  colors: Colors;
  value: string;
  readOnly: boolean;
  onSave?(text: string): Promise<void>;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const save = async () => {
    if (!onSave || readOnly || saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    try {
      await onSave(draft);
      setEditing(false);
      toast.show(t("group.instructions.updated"));
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foregroundMuted }}>{t("group.instructions.label")}</Text>
        {!readOnly && onSave && !editing ? <Button colors={colors} size="sm" variant="secondary" label={t("group.instructions.edit")} onPress={() => { setDraft(value); setEditing(true); }} /> : null}
      </View>
      {editing && !readOnly ? <>
        <TextInput
          accessibilityLabel={t("group.instructions.label")}
          value={draft}
          onChangeText={setDraft}
          editable={!saving}
          multiline
          maxLength={ROOM_INSTRUCTIONS_MAX}
          placeholder={t("group.instructions.placeholder")}
          placeholderTextColor={colors.foregroundMuted}
          style={{ minHeight: 120, textAlignVertical: "top", borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 8, fontSize: ui(12), color: colors.foreground, backgroundColor: colors.surface0 }}
        />
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button colors={colors} size="sm" label={t("common.save")} loading={saving} disabled={saving} onPress={() => void save()} />
          <Button colors={colors} size="sm" variant="secondary" label={t("common.cancel")} disabled={saving} onPress={() => setEditing(false)} />
        </View>
      </> : <>
        <Text numberOfLines={expanded ? undefined : 2} style={{ fontSize: ui(12), color: value ? colors.foreground : colors.foregroundMuted }}>
          {value ? expanded || value.length <= 120 ? value : value.slice(0, 120) + "…" : t("group.instructions.empty")}
        </Text>
        {value ? <Button colors={colors} size="sm" variant="secondary" label={t(expanded ? "group.instructions.collapse" : "group.instructions.expand")} onPress={() => setExpanded(!expanded)} /> : null}
      </>}
    </View>
  );
}

// ---------------------------------------------------------------- 群成员面板

function MembersDrawerBody({
  colors,
  room,
  threads,
  delegations,
  botsById,
  teamNameByBotId,
  localHost,
  runningBotIds,
  permissionBotIds,
  compact,
  readOnly,
  onInviteMembers,
  onChangeAutonomyMode,
  onSaveInstructions,
  onSetPrimary,
  onToggleMemberStatus,
  onContinue1v1,
  onRemoveMember,
  onSetMemberModel,
  onOpenAgentSession,
  onOpenThreads,
}: {
  colors: Colors;
  room: GroupRoom;
  threads: readonly GroupThread[];
  delegations: readonly GroupDelegation[];
  botsById: ReadonlyMap<string, Bot>;
  teamNameByBotId: ReadonlyMap<string, string>;
  localHost: BotHost | null;
  runningBotIds: readonly string[];
  permissionBotIds: readonly string[];
  compact: boolean;
  readOnly: boolean;
  onInviteMembers(): void;
  onChangeAutonomyMode?(mode: GroupAutonomyMode): Promise<void>;
  onSaveInstructions?(text: string): Promise<void>;
  onSetPrimary(botId: string): void;
  onToggleMemberStatus(botId: string, nextStatus: RoomMemberStatus): void;
  onContinue1v1(botId: string): void;
  onRemoveMember(botId: string): void;
  onSetMemberModel?(
    botId: string,
    modelOverride: ChatModelOverride | null,
  ): Promise<{ notice?: string | null; partialWarning?: string | null }>;
  onOpenAgentSession?(botId: string, agentId: string): void;
  onOpenThreads?(): void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [switchingAutonomy, setSwitchingAutonomy] = useState(false);
  const isFullAuto = room.autonomyMode === "full_auto";
  const autonomyLabel = isFullAuto ? t("group.autonomy.full") : t("group.autonomy.milestone");
  const canToggleAutonomy = !readOnly && Boolean(onChangeAutonomyMode) && !switchingAutonomy;

  const handleToggleAutonomy = () => {
    if (!canToggleAutonomy || !onChangeAutonomyMode) return;
    const nextMode: GroupAutonomyMode = isFullAuto ? "milestone_auto" : "full_auto";
    setSwitchingAutonomy(true);
    void onChangeAutonomyMode(nextMode)
      .catch((err: unknown) => toast.error(errorText(err)))
      .finally(() => setSwitchingAutonomy(false));
  };

  const { primaryMember, activeMembers, sleepingMembers } = useMemo(() => {
    let primary: RoomMember | null = null;
    const active: RoomMember[] = [];
    const sleeping: RoomMember[] = [];
    for (const member of room.members) {
      if (member.botId === room.primaryBotId) {
        primary = member;
      } else if (member.status === "sleeping") {
        sleeping.push(member);
      } else {
        active.push(member);
      }
    }
    return { primaryMember: primary, activeMembers: active, sleepingMembers: sleeping };
  }, [room.members, room.primaryBotId]);

  const canRemove = room.members.length > 1;

  const renderSection = (title: string, members: readonly RoomMember[]) => {
    if (members.length === 0) return null;
    return (
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foregroundMuted, paddingHorizontal: 2 }}>
          {`${title} (${members.length})`}
        </Text>
        {members.map((member) => {
          const bot = botsById.get(member.botId);
          const isPrimary = member.botId === room.primaryBotId;
          const teamName = teamNameByBotId.get(member.botId);
          const workState = resolveMemberWorkState({
            member,
            runningBotIds,
            permissionBotIds,
            threads,
            delegations,
          });
          return (
            <MemberCard
              key={member.botId}
              colors={colors}
              member={member}
              bot={bot}
              teamName={teamName}
              isPrimary={isPrimary}
              canRemove={canRemove}
              localHost={localHost}
              workState={workState}
              compact={compact}
              readOnly={readOnly}
              onSetPrimary={() => onSetPrimary(member.botId)}
              onToggleStatus={() => onToggleMemberStatus(member.botId, member.status === "active" ? "sleeping" : "active")}
              onContinue1v1={() => onContinue1v1(member.botId)}
              onRemove={() => onRemoveMember(member.botId)}
              onSetMemberModel={onSetMemberModel ? (next) => onSetMemberModel(member.botId, next) : undefined}
              onOpenAgentSession={onOpenAgentSession}
              onOpenThreads={onOpenThreads}
            />
          );
        })}
      </View>
    );
  };

  return (
    <ScrollView nestedScrollEnabled style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: 12, gap: 14 }}>
      {/* 当前群协作模式微胶囊切换行 */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderRadius: 10,
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor: colors.border,
        }}
      >
        <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foregroundMuted }}>
          {t("group.autonomy.label")}
        </Text>
        {!readOnly && onChangeAutonomyMode ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t("group.autonomy.label")}: ${autonomyLabel}`}
            accessibilityState={{ disabled: !canToggleAutonomy }}
            disabled={!canToggleAutonomy}
            {...tooltip(isFullAuto ? t("group.autonomy.fullHint") : t("group.autonomy.milestoneHint"))}
            onPress={handleToggleAutonomy}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: isFullAuto ? colors.accent : colors.border,
              backgroundColor: isFullAuto
                ? withAlpha(colors.accent, 0.14)
                : pressed
                  ? colors.surface2
                  : colors.surface0,
              opacity: switchingAutonomy ? 0.6 : 1,
            })}
          >
            <Icon
              name={isFullAuto ? "Zap" : "ShieldCheck"}
              size={11}
              color={isFullAuto ? colors.accent : colors.foregroundMuted}
            />
            <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foreground }}>
              {autonomyLabel}
            </Text>
          </Pressable>
        ) : (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: isFullAuto ? withAlpha(colors.accent, 0.45) : colors.border,
              backgroundColor: isFullAuto ? withAlpha(colors.accent, 0.1) : colors.surface0,
            }}
          >
            <Icon
              name={isFullAuto ? "Zap" : "ShieldCheck"}
              size={11}
              color={isFullAuto ? colors.accent : colors.foregroundMuted}
            />
            <Text style={{ fontSize: ui(11), fontWeight: "500", color: colors.foregroundMuted }}>
              {autonomyLabel}
            </Text>
          </View>
        )}
      </View>

      <RoomInstructions key={room.id} colors={colors} value={room.instructions ?? ""} readOnly={readOnly} onSave={onSaveInstructions} />

      {readOnly ? (
        <View
          style={{
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 8,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
            {t("group.member.archivedReadOnly")}
          </Text>
        </View>
      ) : (
        <Button
          colors={colors}
          variant="default"
          size="sm"
          icon="UserPlus"
          label={t("group.inviteMembers")}
          onPress={onInviteMembers}
        />
      )}
      {primaryMember ? renderSection(t("group.member.sectionPrimary"), [primaryMember]) : null}
      {renderSection(t("group.member.sectionActive"), activeMembers)}
      {renderSection(t("group.member.sectionSleeping"), sleepingMembers)}
    </ScrollView>
  );
}

function MemberCard({
  colors,
  member,
  bot,
  teamName,
  isPrimary,
  canRemove,
  localHost,
  workState,
  compact,
  readOnly,
  onSetPrimary,
  onToggleStatus,
  onContinue1v1,
  onRemove,
  onSetMemberModel,
  onOpenAgentSession,
  onOpenThreads,
}: {
  colors: Colors;
  member: RoomMember;
  bot: Bot | undefined;
  teamName: string | undefined;
  isPrimary: boolean;
  canRemove: boolean;
  localHost: BotHost | null;
  workState: MemberWorkState;
  compact: boolean;
  readOnly: boolean;
  onSetPrimary(): void;
  onToggleStatus(): void;
  onContinue1v1(): void;
  onRemove(): void;
  onSetMemberModel?(
    next: ChatModelOverride | null,
  ): Promise<{ notice?: string | null; partialWarning?: string | null }>;
  onOpenAgentSession?(botId: string, agentId: string): void;
  onOpenThreads?(): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const menu = useMenu();
  const moreRef = useRef<View>(null);
  const sleeping = member.status === "sleeping";
  const isWorking = workState.kind === "working";
  const isPermission = workState.kind === "permission";
  const actions = groupMemberActions(readOnly, isPrimary, canRemove);
  const canViewSession = Boolean(member.agentId && onOpenAgentSession);

  const handleWorkStatusPress = () => {
    if (workState.targetSession && onOpenAgentSession) {
      onOpenAgentSession(workState.targetSession.botId, workState.targetSession.agentId);
      return;
    }
    onOpenThreads?.();
  };

  const openMoreMenu = () => {
    void measureAnchor(moreRef).then((anchor) => {
      if (!anchor) return;
      const entries: MenuEntry[] = [];
      if (actions.setPrimary) {
        entries.push({
          label: t("group.member.setPrimary"),
          icon: "Crown",
          onSelect: onSetPrimary,
        });
      }
      if (actions.remove) {
        if (entries.length > 0) entries.push({ kind: "separator" });
        entries.push({
          label: t("group.member.remove"),
          icon: "UserMinus",
          destructive: true,
          onSelect: onRemove,
        });
      }
      if (entries.length === 0) return;
      menu.open({
        anchor,
        align: "end",
        width: 210,
        title: bot?.name ?? t("group.deletedBot"),
        entries,
      });
    });
  };

  const hasMoreMenuItems = actions.setPrimary || actions.remove;

  const workingLabel =
    workState.activeTaskCount > 0
      ? t("group.member.statusTasks", { count: workState.activeTaskCount })
      : t("group.member.statusThinking");

  return (
    <View
      style={{
        padding: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: isPermission
          ? withAlpha(tokens.statusDotWarning, 0.55)
          : isPrimary
            ? withAlpha(colors.accent, 0.4)
            : colors.border,
        backgroundColor: colors.surface1,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        {/* 头像 + 右下角实时工作态角标 */}
        <View style={{ position: "relative", width: 28, height: 28, flexShrink: 0, opacity: workState.kind === "sleeping" ? 0.6 : 1 }}>
          {bot ? (
            <Avatar avatar={bot.avatar} size={28} />
          ) : (
            <View
              style={{
                width: 28,
                height: 28,
                borderRadius: 14,
                backgroundColor: colors.surface2,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon name="Bot" size={14} color={colors.foregroundMuted} />
            </View>
          )}
          {isWorking ? (
            <View
              style={{
                position: "absolute",
                right: -2,
                bottom: -2,
                width: 12,
                height: 12,
                borderRadius: 6,
                backgroundColor: withAlpha(tokens.statusDotRunning, 0.3),
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <View
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 4,
                  backgroundColor: tokens.statusDotRunning,
                  borderWidth: 1,
                  borderColor: colors.surface1,
                }}
              />
            </View>
          ) : (
            <View
              style={{
                position: "absolute",
                right: -1,
                bottom: -1,
                width: 9,
                height: 9,
                borderRadius: 5,
                backgroundColor: isPermission
                  ? tokens.statusDotWarning
                  : workState.kind === "sleeping"
                    ? colors.foregroundMuted
                    : tokens.statusDotSuccess,
                borderWidth: 1.5,
                borderColor: colors.surface1,
              }}
            />
          )}
        </View>

        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          {/* 顶行：成员名 + 主控微标 + 右侧精简操作图标（方案 A） */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 5, opacity: workState.kind === "sleeping" ? 0.68 : 1 }}>
              <Text numberOfLines={1} style={{ fontSize: ui(13), fontWeight: "600", color: colors.foreground, flexShrink: 1 }}>
                {bot?.name ?? t("group.deletedBot")}
              </Text>
              {isPrimary ? (
                <View
                  style={{
                    paddingHorizontal: 5,
                    paddingVertical: 1,
                    borderRadius: 999,
                    backgroundColor: colors.surface2,
                    borderWidth: 1,
                    borderColor: colors.accent,
                    flexShrink: 0,
                  }}
                >
                  <Text style={{ fontSize: ui(10), fontWeight: "600", color: colors.foreground }}>
                    {t("group.primaryBadge")}
                  </Text>
                </View>
              ) : null}
            </View>

            {/* 顶部右侧紧凑操作区：非归档露出 1v1 + 休眠/唤醒 + 更多菜单；归档仅保留只读查看入口 */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
              {!readOnly ? (
                <>
                  <CompactIconButton
                    colors={colors}
                    icon="MessageSquare"
                    label={t("group.member.tooltipDirect")}
                    onPress={onContinue1v1}
                  />
                  <CompactIconButton
                    colors={colors}
                    icon={sleeping ? "Sun" : "Moon"}
                    label={sleeping ? t("group.member.tooltipWake") : t("group.member.tooltipSleep")}
                    onPress={onToggleStatus}
                  />
                  {hasMoreMenuItems ? (
                    <View ref={moreRef} collapsable={false}>
                      <CompactIconButton
                        colors={colors}
                        icon="MoreHorizontal"
                        label={t("group.member.moreActions")}
                        onPress={openMoreMenu}
                      />
                    </View>
                  ) : null}
                </>
              ) : null}
            </View>
          </View>

          {/* 副行：团队名 + 实时工作态（待审批 / 工作中 / 休眠；空闲态不渲染冗余「活跃」胶囊） */}
          {teamName || isPermission || isWorking || workState.kind === "sleeping" ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              {teamName ? (
                <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foregroundMuted, flexShrink: 1 }}>
                  {teamName}
                </Text>
              ) : null}
              {isPermission ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("group.member.statusPermission")}
                  onPress={handleWorkStatusPress}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 5,
                    paddingVertical: 1,
                    borderRadius: 4,
                    backgroundColor: pressed ? colors.surface1 : colors.surface2,
                    borderWidth: 1,
                    borderColor: tokens.statusDotWarning,
                  })}
                >
                  <Icon name="AlertCircle" size={10} color={tokens.statusDotWarning} />
                  <Text style={{ fontSize: ui(10), fontWeight: "600", color: colors.foreground }}>
                    {t("group.member.statusPermission")}
                  </Text>
                </Pressable>
              ) : isWorking ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={workingLabel}
                  onPress={handleWorkStatusPress}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 5,
                    paddingVertical: 1,
                    borderRadius: 4,
                    backgroundColor: pressed ? colors.surface1 : colors.surface2,
                    borderWidth: 1,
                    borderColor: withAlpha(tokens.statusDotRunning, 0.45),
                  })}
                >
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: tokens.statusDotRunning,
                    }}
                  />
                  <Text style={{ fontSize: ui(10), fontWeight: "500", color: colors.foreground }}>
                    {workingLabel}
                  </Text>
                </Pressable>
              ) : workState.kind === "sleeping" ? (
                <Text
                  style={{
                    fontSize: ui(10),
                    fontWeight: "500",
                    color: colors.foregroundMuted,
                    backgroundColor: colors.surface2,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 4,
                    paddingHorizontal: 4,
                  }}
                >
                  {t("group.member.sleeping")}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("group.member.viewSession")}
          accessibilityState={{ disabled: !canViewSession }}
          disabled={!canViewSession}
          {...tooltip(canViewSession ? t("group.member.viewSession") : t("group.member.noExecutionHistory"))}
          onPress={() => { if (member.agentId) onOpenAgentSession?.(member.botId, member.agentId); }}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 28, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: canViewSession ? 1 : 0.5 })}
        >
          <Icon name="FileText" size={12} color={canViewSession ? colors.accent : colors.foregroundMuted} />
          <Text style={{ fontSize: ui(11), color: canViewSession ? colors.foreground : colors.foregroundMuted }}>{t("group.member.executionHistory")}</Text>
        </Pressable>
      </View>
      {bot && localHost ? (
        <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0 }}>
          <ModelPicker
            colors={colors}
            bot={bot}
            host={localHost}
            chatId={null}
            compact={compact}
            disabled={readOnly || !onSetMemberModel}
            modelOverride={member.modelOverride ?? null}
            overrideMode="group_member"
            hasActiveAgent={Boolean(member.agentId)}
            useModal
            crossProviderBlockedReason={workState.mainRunning ? t("group.member.modelRunningBlocked") : null}
            onApplyGroupModelOverride={onSetMemberModel}
          />
        </View>
      ) : null}
    </View>
  );
}

/** 24×24 紧凑图标按钮（带 hover 背景与 Tooltip）。 */
function CompactIconButton({
  colors,
  icon,
  label,
  onPress,
}: {
  colors: Colors;
  icon: string;
  label: string;
  onPress(): void;
}) {
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...tooltip(label)}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        width: 24,
        height: 24,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed || hovered ? colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={13} color={hovered ? colors.foreground : colors.foregroundMuted} />
    </Pressable>
  );
}

// ---------------------------------------------------------------- Threads 目录面板（全量聚合群线程 + ask_bot 委派）

function ThreadsDrawerBody({
  colors,
  room,
  threads,
  delegations,
  botsById,
  expandedThreadId,
  readOnly,
  onFocusThread,
  onSteerThread,
  onStopThread,
  onOpenAgentSession,
}: {
  colors: Colors;
  room: GroupRoom;
  threads: readonly GroupThread[];
  delegations: readonly GroupDelegation[];
  botsById: ReadonlyMap<string, Bot>;
  expandedThreadId: string | null;
  readOnly: boolean;
  onFocusThread(threadId: string): void;
  onSteerThread(threadId: string, text: string): Promise<void>;
  onStopThread(threadId: string): Promise<void>;
  onOpenAgentSession?(botId: string, agentId: string): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const toast = useToast();
  const [steerDrafts, setSteerDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const grouped = useMemo(
    () => groupThreadsAndDelegations(threads, delegations),
    [threads, delegations],
  );

  if (threads.length === 0 && delegations.length === 0) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 }}>
        <Icon name="GitBranch" size={20} color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(12), color: colors.foregroundMuted, textAlign: "center" }}>
          {t("group.thread.empty")}
        </Text>
      </View>
    );
  }

  const statusMeta = (status: GroupThreadStatus) => {
    switch (status) {
      case "running":
        return { color: tokens.statusDotRunning, label: t("group.thread.statusRunning") };
      case "permission":
        return { color: tokens.statusDotWarning, label: t("group.thread.statusPermission") };
      case "error":
        return { color: colors.statusDanger, label: t("group.thread.statusError") };
      case "canceled":
        return { color: colors.foregroundMuted, label: t("group.thread.statusCanceled") };
      default:
        return { color: tokens.statusDotSuccess, label: t("group.thread.statusFinished") };
    }
  };

  const renderCard = (item: AggregatedThreadItem) => {
          if (item.kind === "delegation") {
            const { delegation } = item;
            const requesterBot = botsById.get(delegation.requesterBotId);
            const targetBot = botsById.get(delegation.targetBotId);
            const meta = statusMeta(delegation.status);
            const updatedClock = formatShortTime(delegation.updatedAt || delegation.createdAt);
            return (
              <View
                key={item.id}
                style={{
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor:
                    delegation.status === "permission"
                      ? withAlpha(tokens.statusDotWarning, 0.55)
                      : colors.border,
                  backgroundColor: colors.surface1,
                  padding: 10,
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  {targetBot ? (
                    <Avatar avatar={targetBot.avatar} size={22} />
                  ) : (
                    <Icon name="GitBranch" size={15} color={colors.accent} />
                  )}
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>
                    {delegation.title.trim() || t("group.thread.delegationUntitled")}
                  </Text>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: meta.color }} />
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <View
                    style={{
                      paddingHorizontal: 5,
                      paddingVertical: 1,
                      borderRadius: 4,
                      backgroundColor: colors.surface2,
                      borderWidth: 1,
                      borderColor: withAlpha(colors.accent, 0.35),
                    }}
                  >
                    <Text style={{ fontSize: ui(10), fontWeight: "600", color: colors.foreground }}>
                      {t("group.thread.sourceDelegation")}
                    </Text>
                  </View>
                  <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foregroundMuted, flexShrink: 1 }}>
                    {`${requesterBot?.name ?? t("group.deletedBot")} → ${targetBot?.name ?? t("group.deletedBot")}`}
                  </Text>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text style={{ fontSize: ui(11), fontWeight: "500", color: colors.foreground }}>
                      {meta.label}
                    </Text>
                    {updatedClock ? (
                      <Text style={{ fontSize: ui(10), color: colors.foregroundMuted }}>
                        {updatedClock}
                      </Text>
                    ) : null}
                  </View>
                  {onOpenAgentSession ? (
                    <OpenSessionButton
                      colors={colors}
                      label={t("group.thread.openSession")}
                      onPress={() => onOpenAgentSession(delegation.targetBotId, delegation.agentId)}
                    />
                  ) : null}
                </View>
              </View>
            );
          }

          const { thread } = item;
          const targetBot = botsById.get(thread.targetBotId);
          const requesterBot = thread.requesterBotId ? botsById.get(thread.requesterBotId) : null;
          const selected = expandedThreadId === thread.id;
          const draft = steerDrafts[thread.id] ?? "";
          const meta = statusMeta(thread.status);
          return (
            <View
              key={item.id}
              style={{
                borderRadius: 10,
                borderWidth: 1,
                borderColor: selected ? colors.accent : colors.border,
                backgroundColor: colors.surface1,
                padding: 10,
                gap: 8,
              }}
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => onFocusThread(thread.id)}
                style={{ gap: 6 }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  {targetBot ? <Avatar avatar={targetBot.avatar} size={22} /> : null}
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>
                    {thread.title}
                  </Text>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: meta.color }} />
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <View
                    style={{
                      paddingHorizontal: 5,
                      paddingVertical: 1,
                      borderRadius: 4,
                      backgroundColor: colors.surface2,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Text style={{ fontSize: ui(10), fontWeight: "600", color: colors.foreground }}>
                      {t("group.thread.sourceThread")}
                    </Text>
                  </View>
                  <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                    {requesterBot
                      ? `${requesterBot.name} → ${targetBot?.name ?? t("group.deletedBot")}`
                      : targetBot?.name ?? t("group.deletedBot")}
                  </Text>
                  {thread.stepCount > 0 ? (
                    <Text style={{ fontSize: ui(10), color: colors.foregroundMuted }}>
                      {`${thread.stepCount} steps`}
                    </Text>
                  ) : null}
                </View>
                {thread.summaryReply ? (
                  <Text numberOfLines={2} style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                    {thread.summaryReply}
                  </Text>
                ) : null}
              </Pressable>

              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Text style={{ fontSize: ui(11), fontWeight: "500", color: colors.foreground }}>
                  {meta.label}
                </Text>
                {onOpenAgentSession ? (
                  <OpenSessionButton
                    colors={colors}
                    label={t("group.thread.openSession")}
                    onPress={() => onOpenAgentSession(thread.targetBotId, thread.agentId)}
                  />
                ) : null}
              </View>

              {selected && !readOnly ? (
                <View style={{ gap: 6, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <TextInput
                      value={draft}
                      onChangeText={(value) => setSteerDrafts((prev) => ({ ...prev, [thread.id]: value }))}
                      placeholder={t("group.thread.steerPlaceholder")}
                      placeholderTextColor={colors.foregroundMuted}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: ui(12),
                        color: colors.foreground,
                        backgroundColor: colors.surface0,
                        borderWidth: 1,
                        borderColor: colors.border,
                        borderRadius: 8,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                      }}
                    />
                    <Pressable
                      accessibilityRole="button"
                      disabled={!draft.trim() || busyId === thread.id}
                      onPress={() => {
                        const text = draft.trim();
                        if (!text) return;
                        setBusyId(thread.id);
                        void onSteerThread(thread.id, text)
                          .then(() => setSteerDrafts((prev) => ({ ...prev, [thread.id]: "" })))
                          .catch((err: unknown) => toast.error(errorText(err)))
                          .finally(() => setBusyId(null));
                      }}
                      style={({ pressed }) => ({
                        width: 28,
                        height: 28,
                        borderRadius: 8,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: colors.accent,
                        opacity: !draft.trim() || busyId === thread.id ? 0.4 : pressed ? 0.85 : 1,
                      })}
                    >
                      <Icon name="Send" size={12} color={colors.accentForeground} />
                    </Pressable>
                  </View>
                  {canStopGroupThread(thread, threads, room) ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={busyId === thread.id}
                      onPress={() => {
                        setBusyId(thread.id);
                        void onStopThread(thread.id)
                          .catch((err: unknown) => toast.error(errorText(err)))
                          .finally(() => setBusyId(null));
                      }}
                      style={({ pressed }) => ({
                        alignSelf: "flex-start",
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: withAlpha(colors.statusDanger, 0.4),
                        backgroundColor: pressed ? colors.surface2 : colors.surface1,
                      })}
                    >
                      <Icon name="Square" size={10} color={colors.statusDanger} />
                      <Text style={{ fontSize: ui(11), fontWeight: "500", color: colors.foreground }}>
                        {t("group.thread.stop")}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
  };
  const renderGroup = (label: string, items: readonly AggregatedThreadItem[]) => items.length ? (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foregroundMuted }}>{`${label} (${items.length})`}</Text>
      {items.map((item) => <ThreadTreeBranch key={item.id} colors={colors} item={item} renderCard={renderCard} />)}
    </View>
  ) : null;

  return (
    <ScrollView nestedScrollEnabled style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: 12, gap: 14 }}>
      {renderGroup(t("group.thread.groupRunning"), grouped.running)}
      {renderGroup(t("group.thread.groupAttention"), grouped.attention)}
      {renderGroup(t("group.thread.groupDone"), grouped.done)}
    </ScrollView>
  );
}

/** 醒目的「查看会话（↗）」按钮。 */
function OpenSessionButton({
  colors,
  label,
  onPress,
}: {
  colors: Colors;
  label: string;
  onPress(): void;
}) {
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: withAlpha(colors.accent, 0.45),
        backgroundColor: pressed || hovered ? withAlpha(colors.accent, 0.18) : colors.surface2,
      })}
    >
      <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foreground }}>
        {label}
      </Text>
      <Icon name="ExternalLink" size={11} color={colors.accent} />
    </Pressable>
  );
}

// ---------------------------------------------------------------- Library 产出物面板

function matchesLibraryFilter(kind: GroupLibraryKind, filter: LibraryFilter): boolean {
  if (filter === "all") return true;
  if (filter === "code") return kind === "code" || kind === "file";
  return kind === filter;
}

function LibraryDrawerBody({
  roomId,
  colors,
  library,
  botsById,
}: {
  roomId: string;
  colors: Colors;
  library: readonly GroupLibraryItem[];
  botsById: ReadonlyMap<string, Bot>;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const toast = useToast();
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(
    () => library.filter((item) => matchesLibraryFilter(item.kind, filter)),
    [library, filter],
  );

  const tabs: readonly { id: LibraryFilter; label: string }[] = [
    { id: "all", label: t("group.library.all") },
    { id: "doc", label: t("group.library.doc") },
    { id: "prototype", label: t("group.library.prototype") },
    { id: "code", label: t("group.library.code") },
  ];

  const iconForKind = (kind: GroupLibraryKind) => {
    if (kind === "doc") return "FileText";
    if (kind === "prototype") return "Layout";
    if (kind === "code") return "FileCode";
    return "File";
  };

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        {tabs.map((tab) => {
          const active = filter === tab.id;
          return (
            <Pressable
              key={tab.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => setFilter(tab.id)}
              style={({ pressed }) => ({
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: active ? colors.accent : colors.border,
                backgroundColor: active
                  ? colors.surface2
                  : pressed
                    ? tokens.interactionHighlight
                    : "transparent",
              })}
            >
              <Text style={{ fontSize: ui(11), fontWeight: active ? "600" : "400", color: active ? colors.foreground : colors.foregroundMuted }}>
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {filtered.length === 0 ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 }}>
          <Icon name="FolderOpen" size={20} color={colors.foregroundMuted} />
          <Text style={{ fontSize: ui(12), color: colors.foregroundMuted, textAlign: "center" }}>
            {t("group.library.empty")}
          </Text>
        </View>
      ) : (
        <ScrollView nestedScrollEnabled style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: 12, gap: 8 }}>
          {filtered.map((item) => {
            const expanded = expandedId === item.id;
            const author = item.authorBotId ? botsById.get(item.authorBotId) : null;
            return (
              <View
                key={item.id}
                style={{
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: expanded ? colors.accent : colors.border,
                  backgroundColor: colors.surface1,
                  padding: 10,
                  gap: 6,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setExpandedId(expanded ? null : item.id)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                >
                  <Icon name={iconForKind(item.kind)} size={15} color={colors.accent} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={{ fontSize: ui(13), fontWeight: "500", color: colors.foreground }}>
                      {item.title}
                    </Text>
                    {author ? (
                      <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                        {author.name}
                      </Text>
                    ) : null}
                  </View>
                  <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
                </Pressable>

                {item.pathOrUrl ? (
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(11), color: colors.foregroundMuted }}>
                      {item.pathOrUrl}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("common.copy")}
                      onPress={() => {
                        void copyText(item.pathOrUrl)
                          .then(() => toast.show(t("common.copied"), { variant: "success" }))
                          .catch((err: unknown) => toast.error(errorText(err)));
                      }}
                      style={({ pressed }) => ({
                        paddingHorizontal: 6,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: pressed ? colors.surface2 : "transparent",
                      })}
                    >
                      <Icon name="Copy" size={12} color={colors.foregroundMuted} />
                    </Pressable>
                  </View>
                ) : null}

                {expanded ? <LibraryPreview key={`${roomId}:${item.id}`} colors={colors} roomId={roomId} itemId={item.id} /> : null}
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

/** 仅展开条目时请求真实内容，按返回类型标示来源，绝不将 HTML 当页面执行。 */
export function LibraryPreview({ colors, roomId, itemId }: { colors: Colors; roomId: string; itemId: string }) {
  const { t, bi } = useI18n();
  const toast = useToast();
  const getPreview = useRpc(groupLibraryPreviewRpc);
  const query = useQuery({
    queryKey: ["paseo-bots", "group-library-preview", roomId, itemId],
    queryFn: () => getPreview({ roomId, itemId }),
    staleTime: 0,
  });
  if (query.isError) return <View style={{ gap: 6 }}>
    <Text style={{ color: colors.foreground }}>{bi("Preview unavailable", "预览加载失败")}：{errorText(query.error)}</Text>
    <Button colors={colors} label={t("common.retry")} onPress={() => { void query.refetch(); }} />
  </View>;
  if (!query.data) return <Text style={{ color: colors.foregroundMuted }}>{t("common.loading")}</Text>;
  const preview = query.data;
  const title = preview.kind === "file" ? bi("File content preview", "文件内容预览") : preview.kind === "url" ? bi("External link", "外部链接") : bi("Source message excerpt", "来源消息摘录");
  const copyLabel = preview.kind === "url" ? bi("Copy link", "复制链接") : bi("Copy path", "复制路径");
  const copy = () => { void copyText(preview.pathOrUrl).then(() => toast.show(t("common.copied"), { variant: "success" })).catch((error: unknown) => toast.error(errorText(error))); };
  const canOpen = preview.kind === "url" && /^https?:\/\//i.test(preview.pathOrUrl);
  return <View style={{ marginTop: 4, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, gap: 8 }}>
    <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foreground }}>{title}</Text>
    {preview.error ? <Text style={{ color: colors.foreground }}>{preview.error}</Text> : null}
    {preview.kind === "url" ? <Text selectable style={{ color: colors.foreground }}>{preview.pathOrUrl}</Text> : <ScrollView nestedScrollEnabled style={{ maxHeight: 320 }}><Text selectable style={{ fontSize: ui(12), color: colors.foreground }}>{preview.content}</Text></ScrollView>}
    {preview.truncated ? <Text style={{ color: colors.foregroundMuted }}>{bi("Content truncated; open the file for the full version.", "内容已截断，请打开原文件查看完整版。")}</Text> : null}
    {preview.pathOrUrl ? <Button colors={colors} icon="Copy" label={copyLabel} onPress={copy} /> : null}
    {canOpen ? <Button colors={colors} icon="ExternalLink" label={bi("Open link", "打开链接")} onPress={() => { void Linking.openURL(preview.pathOrUrl).catch((error: unknown) => toast.error(errorText(error))); }} /> : null}
  </View>;
}


