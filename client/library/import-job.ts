import type { Library } from "../../shared/bot";
import { upsertSkills } from "../../shared/library";

const IMPORT_POLL_MS = 400;
export const ACK_BATCH_SIZE = 100;
const MAX_APPLIED_IMPORT_JOB_IDS = 200;

export interface SavedSkill {
  id: string;
  description: string;
  source: string;
  /** Set when the user wrote the text here, so it counts as reviewed. */
  reviewedSha?: string;
}

export interface PendingSkillImportRecord {
  jobId: string;
  /** 服务端单调递增消费序号；按顺序批处理完成后用于推进水位线，拒绝旧快照重放。 */
  seq?: number;
  skills: SavedSkill[];
  skipped?: { skillId: string; files: string[] }[];
}

/** 合并并去重已应用的导入任务 ID，保留最新的 200 条以匹配 Schema 上限。 */
export function appendAppliedImportJobIds(existing: readonly string[] | undefined, jobIds: readonly string[]): string[] {
  const merged = [...(existing ?? [])];
  for (const id of jobIds) {
    const index = merged.indexOf(id);
    if (index >= 0) merged.splice(index, 1);
    merged.push(id);
  }
  return merged.length > MAX_APPLIED_IMPORT_JOB_IDS ? merged.slice(merged.length - MAX_APPLIED_IMPORT_JOB_IDS) : merged;
}

/**
 * 在 settings.commit 的 mutate 内部原子执行：
 * - 依据当前最新的 `library.appliedImportWatermark` 与 `library.appliedImportJobIds` 过滤未应用记录；
 * - 任何 `seq <= appliedImportWatermark` 或已出现在 `appliedImportJobIds` 的任务一律跳过（绝不覆盖用户后续 `reviewedSha`）；
 * - 仅当 `advanceWatermark` 为真（顺序批处理恢复）时，才推进 `appliedImportWatermark` 到本批最大 `seq`。
 */
export function applyPendingSkillImportBatch(
  library: Library,
  records: readonly PendingSkillImportRecord[],
  options: { advanceWatermark?: boolean } = {},
): { library: Library; appliedSkills: SavedSkill[]; skippedCount: number } {
  const applied = new Set(library.appliedImportJobIds ?? []);
  const watermark = library.appliedImportWatermark ?? 0;
  const byId = new Map<string, SavedSkill>();
  const freshJobIds: string[] = [];
  let skippedCount = 0;
  let maxBatchSeq = watermark;
  for (const record of records) {
    if (typeof record.seq === "number" && record.seq > maxBatchSeq) maxBatchSeq = record.seq;
    if (applied.has(record.jobId)) continue;
    if (typeof record.seq === "number" && record.seq <= watermark) continue;
    freshJobIds.push(record.jobId);
    for (const skill of record.skills) byId.set(skill.id, skill);
    for (const entry of record.skipped ?? []) skippedCount += entry.files.length;
  }
  const nextWatermark = options.advanceWatermark ? Math.max(watermark, maxBatchSeq) : watermark;
  if (freshJobIds.length === 0) {
    if (nextWatermark > watermark) {
      return { library: { ...library, appliedImportWatermark: nextWatermark }, appliedSkills: [], skippedCount: 0 };
    }
    return { library, appliedSkills: [], skippedCount: 0 };
  }
  const appliedSkills = [...byId.values()];
  const updated = appliedSkills.length > 0 ? upsertSkills(library, appliedSkills) : library;
  return {
    library: {
      ...updated,
      appliedImportJobIds: appendAppliedImportJobIds(updated.appliedImportJobIds, freshJobIds),
      ...(nextWatermark > 0 ? { appliedImportWatermark: nextWatermark } : {}),
    },
    appliedSkills,
    skippedCount,
  };
}

/** 通过异步任务 RPC 启动技能导入并轮询结果，避免大仓库触发 60 秒 RPC 超时。 */
export async function runAsyncSkillImport(
  source: string,
  startImport: (input: { source: string }) => Promise<{ jobId: string }>,
  pollStatus: (input: { jobId: string }) => Promise<
    | { status: "running" }
    | { status: "done"; seq?: number; skills: SavedSkill[]; skipped?: { skillId: string; files: string[] }[] }
    | { status: "error"; error: string }
  >,
  isCancelled: () => boolean,
): Promise<{ jobId: string; seq?: number; skills: SavedSkill[]; skippedCount: number } | null> {
  const { jobId } = await startImport({ source });
  while (!isCancelled()) {
    const result = await pollStatus({ jobId });
    if (isCancelled()) return null;
    if (result.status === "done") {
      const skippedCount = (result.skipped ?? []).reduce((sum, entry) => sum + entry.files.length, 0);
      return { jobId, ...(typeof result.seq === "number" ? { seq: result.seq } : {}), skills: result.skills, skippedCount };
    }
    if (result.status === "error") {
      throw new Error(result.error);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, IMPORT_POLL_MS));
  }
  return null;
}

/** 按每批最多 100 个 ID 确认服务端待登记记录，避免超过 RPC Schema 上限。 */
export async function ackPendingInBatches(
  jobIds: readonly string[],
  ackPending: (input: { jobIds: string[] }) => Promise<{ ok: boolean }>,
): Promise<void> {
  for (let offset = 0; offset < jobIds.length; offset += ACK_BATCH_SIZE) {
    const batch = jobIds.slice(offset, offset + ACK_BATCH_SIZE);
    await ackPending({ jobIds: batch });
  }
}

/**
 * 分批认领服务端已落盘但尚未在客户端设置中登记的异步导入任务：
 * - 每批最多 100 条（<= 200 的 appliedImportJobIds 上限）；
 * - 逐批执行「在 commit 内按最新水位线 + appliedImportJobIds 原子去重并持久化 → ack 成功 → 处理下一批」；
 * - 若任意一批保存返回 false，立刻返回 `needsRetry: true` 通知 UI 继续退避重试；
 * - 返回 `hasRunning` 与 `needsRetry`，仅两者皆为 false 时 UI 才停止恢复轮询。
 */
export async function reconcilePendingSkillImports(options: {
  listPending(): Promise<{ pending: PendingSkillImportRecord[]; hasRunning?: boolean }>;
  ackPending(input: { jobIds: string[] }): Promise<{ ok: boolean }>;
  commitBatch(records: PendingSkillImportRecord[]): Promise<{ saved: boolean; appliedSkills: SavedSkill[]; skippedCount: number }>;
}): Promise<{ appliedCount: number; hasRunning: boolean; needsRetry: boolean }> {
  const { pending, hasRunning = false } = await options.listPending();
  if (pending.length === 0) return { appliedCount: 0, hasRunning, needsRetry: false };
  const ordered = [...pending].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  let appliedCount = 0;
  for (let offset = 0; offset < ordered.length; offset += ACK_BATCH_SIZE) {
    const batch = ordered.slice(offset, offset + ACK_BATCH_SIZE);
    const committed = await options.commitBatch(batch);
    if (!committed.saved) return { appliedCount, hasRunning, needsRetry: true };
    appliedCount += committed.appliedSkills.length;
    await options.ackPending({ jobIds: batch.map((record) => record.jobId) });
  }
  return { appliedCount, hasRunning, needsRetry: false };
}
