import type { RpcInput } from "@getpaseo/plugin";
import type { PaseoAgentHandle } from "@getpaseo/client";
import { access, chmod, constants, lstat, mkdir, readdir, rm, truncate } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { applyModelOverride, BOT_LABEL, extractProviderEntries, type Bot } from "../shared/bot";
import { displayTitle, FORKED_FROM_LABEL, startBotChat } from "../shared/chat";
import type { chatForkWithModelRpc, chatPurgeHistoryRpc, chatSetModelRpc, chatSetThinkingRpc } from "../shared/rpc";
import { newUuid } from "../shared/uuid";
import { chatScopeOf } from "../shared/groups";
import { chatTranscript } from "../shared/transcript";
import { ensureBotHome, pluginDataPath } from "./bot-home";
import { atomicWrite, ensureRealDirectory, missingFile, readRegularText } from "./files";
import type { ForkContext, LocalDaemonBridge } from "./connection";
import { localHostId, type BotsHost } from "./host";
import { systemPrompt } from "./prompt";
import type { Relay } from "./relay";

const HistoryEntrySchema = z.object({
  seqStart: z.number().int().nonnegative(),
  timestamp: z.string().max(100),
  item: z.object({
    type: z.enum(["user_message", "assistant_message", "tool_call"]),
    text: z.string().max(4000).optional(),
    name: z.string().max(500).optional(),
    status: z.string().max(50).optional(),
  }),
});
const HistorySchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  botId: z.string(),
  agentId: z.string(),
  title: z.string().max(200),
  epoch: z.string().max(200).nullable().optional().default(null),
  entries: z.array(HistoryEntrySchema).max(200),
});
type HistoryEntry = z.infer<typeof HistoryEntrySchema>;
const historyWrites = new Map<string, Promise<void>>();
/**
 * 会话镜像信任与失效状态：
 * - `verifiedMirrors`：仅记录当前进程已从宿主权威历史成功落盘验证的会话镜像；冷启动新进程默认不信任未经宿主重新验证的磁盘镜像，
 *   因此即便上一次进程因存储完全只读导致墓碑/删除/截断全部失败，恢复写权限后的冷启动也绝不会复活已撤回历史。
 * - `invalidatedMirrors`：当前进程内已确认失效的会话键，配合持久化墓碑双重拦阻。
 */
const verifiedMirrors = new Set<string>();
const invalidatedMirrors = new Set<string>();
// 永久删除与宿主历史换代失效不同：晚到的权威页也不得恢复该会话。
const purgedChats = new Set<string>();
function historyChatKey(agentId: string, botId?: string): string {
  return `${pluginDataPath()}:${botId ?? "*"}:${agentId}`;
}

/** 永久墓碑独立于可被新 epoch 解除的普通失效墓碑。 */
export async function isChatHistoryPermanentlyPurged(botId: string, agentId: string): Promise<boolean> {
  if (purgedChats.has(historyChatKey(agentId)) || purgedChats.has(historyChatKey(agentId, botId))) return true;
  if (!process.env.PASEO_HOME?.trim()) return false;
  const location = historyLocation(botId, agentId);
  for (const scope of ["_all", botId]) {
    const marker = join(location.root, "chat-history", ".purged", scope, `${agentId}.json`);
    const info = await lstat(marker).catch((error: unknown) => { if (missingFile(error)) return null; throw error; });
    if (info) return true;
  }
  return false;
}

/** 所有携带来源上下文的新建入口共用同一永久删除判定。 */
export async function assertChatHistoryNotPurged(host: BotsHost, botId: string, chatId: string, hostId: string): Promise<void> {
  const deleted = (await host.values())?.ui?.deletedChatKeys;
  if (deleted?.includes(chatId) || deleted?.includes(`${hostId}:${chatId}`) || await isChatHistoryPermanentlyPurged(botId, chatId)) {
    throw new Error("来源会话已永久删除，本地历史镜像已失效，无法携带上下文续聊。");
  }
}

async function writePermanentTombstone(chatId: string, botId?: string): Promise<void> {
  const root = pluginDataPath();
  const directory = join(root, "chat-history", ".purged", botId ?? "_all");
  await ensureRealDirectory(root);
  for (const path of [join(root, "chat-history"), join(root, "chat-history", ".purged"), directory]) {
    await mkdir(path, { mode: 0o700 }).catch((error: unknown) => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; });
    await ensureRealDirectory(root, path);
    await chmod(path, 0o700);
  }
  await atomicWrite(join(directory, `${chatId}.json`), JSON.stringify({ version: 1, chatId, botId: botId ?? null, permanent: true, permanentlyPurged: true }));
}

/** RPC 只允许已核验为本机的目标清理本地镜像。 */
export async function purgeChatHistoryForHost(host: BotsHost, input: RpcInput<typeof chatPurgeHistoryRpc>) {
  const values = await host.values();
  const localId = localHostId(host.paseo);
  const bot = input.botId ? values?.bots.find((candidate) => candidate.id === input.botId) : undefined;
  if (!localId || (input.hostId && input.hostId !== localId) || (input.botId && (!bot || (bot.hostId && bot.hostId !== localId)))) {
    return { ok: true as const, skipped: true };
  }
  await purgeChatHistory(input.chatId, input.botId);
  return { ok: true as const, skipped: false };
}

function queueHistoryWrite(location: HistoryLocation, action: () => Promise<void>): Promise<void> {
  const work = (historyWrites.get(location.file) ?? Promise.resolve()).catch(() => {}).then(action);
  historyWrites.set(location.file, work);
  const finish = () => { if (historyWrites.get(location.file) === work) historyWrites.delete(location.file); };
  void work.then(finish, finish);
  return work;
}
function mirrorKey(botId: string, agentId: string): string {
  const scope = process.env.PASEO_HOME?.trim() ? pluginDataPath() : "";
  return `${scope}:${botId}:${agentId}`;
}

interface HistoryLocation {
  root: string;
  directory: string;
  file: string;
  tombstoneDir: string;
  tombstone: string;
}

function historyLocation(botId: string, agentId: string): HistoryLocation {
  if (!/^[a-z0-9-]{1,200}$/.test(botId) || !/^[A-Za-z0-9_-]{1,200}$/.test(agentId)) throw new Error("会话历史标识无效。");
  if (!process.env.PASEO_HOME?.trim()) throw new Error("未设置 PASEO_HOME，无法访问会话历史镜像。");
  const root = pluginDataPath();
  const directory = join(root, "chat-history", botId);
  const tombstoneDir = join(root, "chat-history-invalidated", botId);
  return {
    root,
    directory,
    file: join(directory, `${agentId}.json`),
    tombstoneDir,
    tombstone: join(tombstoneDir, `${agentId}.json`),
  };
}

async function writeTombstone(location: HistoryLocation, botId: string, agentId: string): Promise<void> {
  await ensureRealDirectory(location.root);
  for (const directory of [join(location.root, "chat-history-invalidated"), location.tombstoneDir]) {
    await mkdir(directory, { mode: 0o700 }).catch((error: unknown) => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; });
    await ensureRealDirectory(location.root, directory);
    await chmod(directory, 0o700);
  }
  await atomicWrite(location.tombstone, JSON.stringify({ version: 1, botId, agentId, invalidatedAt: new Date().toISOString() }));
}

async function clearTombstone(location: HistoryLocation): Promise<void> {
  await rm(location.tombstone, { force: true }).catch(() => {});
}

async function hasTombstone(location: HistoryLocation): Promise<boolean> {
  const info = await lstat(location.tombstone).catch((error: unknown) => {
    if (missingFile(error)) return null;
    throw error;
  });
  return info !== null;
}

async function readHistory(botId: string, agentId: string) {
  if (await isChatHistoryPermanentlyPurged(botId, agentId)) return null;
  const location = historyLocation(botId, agentId);
  for (const directory of [location.root, join(location.root, "chat-history"), location.directory]) {
    const info = await lstat(directory).catch((error: unknown) => { if (missingFile(error)) return null; throw error; });
    if (!info) return null;
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("会话历史目录不可用。");
  }
  const text = await readRegularText(location.file, 8 * 1024 * 1024);
  // 0 字节文件代表此前失效清理时目录只读仅完成了 truncate(0)，视为空失效镜像（非空损坏 JSON 仍按损坏拒绝覆盖）。
  if (text === null || text.length === 0) return null;
  const history = HistorySchema.parse(JSON.parse(text));
  if (history.botId !== botId || history.agentId !== agentId) throw new Error("会话历史镜像归属不一致。");
  if (await isChatHistoryPermanentlyPurged(botId, agentId)) return null;
  return history;
}

/** 活跃回合结束时保存精简尾部；携带 epoch 且在换代/权威完整页时整批替换，绝不混入已被替换的旧历史。 */
export async function recordChatHistory(
  botId: string,
  agentId: string,
  title: string,
  entries: readonly {
    seqStart: number;
    timestamp: string;
    item: { type: string; text?: unknown; name?: unknown; status?: unknown };
  }[],
  options: { epoch?: string | null; replace?: boolean } = {},
): Promise<void> {
  const location = historyLocation(botId, agentId);
  const incomingEpoch = options.epoch ?? null;
  if (await isChatHistoryPermanentlyPurged(botId, agentId)) return;
  return queueHistoryWrite(location, async () => {
    if (await isChatHistoryPermanentlyPurged(botId, agentId)) return;
    const previous = await readHistory(botId, agentId);
    // 任何 epoch 不一致（含旧 v1 无 epoch 镜像遇到首个带 epoch 的非完整页）均整批替换，绝不将旧时代条目误标为新 epoch。
    const epochMismatch = previous !== null && previous.epoch !== incomingEpoch;
    const shouldReplace = Boolean(options.replace) || epochMismatch;
    const merged = shouldReplace
      ? new Map<number, HistoryEntry>()
      : new Map<number, HistoryEntry>(previous?.entries.map((entry) => [entry.seqStart, entry]));
    for (const { seqStart, timestamp, item } of entries) {
      if (item.type !== "user_message" && item.type !== "assistant_message" && item.type !== "tool_call") continue;
      merged.set(seqStart, HistoryEntrySchema.parse({ seqStart, timestamp, item: {
        type: item.type,
        ...(typeof item.text === "string" ? { text: item.text.slice(0, 4000) } : {}),
        ...(typeof item.name === "string" ? { name: item.name.slice(0, 500) } : {}),
        ...(typeof item.status === "string" ? { status: item.status.slice(0, 50) } : {}),
      } }));
    }
    if (!merged.size) {
      if (shouldReplace) {
        verifiedMirrors.delete(mirrorKey(botId, agentId));
        invalidatedMirrors.add(mirrorKey(botId, agentId));
        await writeTombstone(location, botId, agentId).catch(() => {});
        if (previous) {
          await rm(location.file, { force: true }).catch(async () => {
            await truncate(location.file, 0).catch(() => {});
          });
        }
      }
      return;
    }
    await ensureRealDirectory(location.root);
    for (const directory of [join(location.root, "chat-history"), location.directory]) {
      await mkdir(directory, { mode: 0o700 }).catch((error: unknown) => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; });
      await ensureRealDirectory(location.root, directory);
      await chmod(directory, 0o700);
    }
    await atomicWrite(location.file, JSON.stringify({
      version: 2,
      botId,
      agentId,
      title: title.slice(0, 200),
      epoch: incomingEpoch ?? (shouldReplace ? null : (previous?.epoch ?? null)),
      entries: [...merged.values()].sort((a, b) => a.seqStart - b.seqStart).slice(-200),
    }));
    if (await isChatHistoryPermanentlyPurged(botId, agentId)) return;
    // 仅在新的可信历史成功落盘后，才标记本进程可信并解除失效状态。
    await clearTombstone(location);
    invalidatedMirrors.delete(mirrorKey(botId, agentId));
    verifiedMirrors.add(mirrorKey(botId, agentId));
  });
}

/** 显式失效并删除指定会话的本地明文历史镜像（同步置内存失效 + 持久化墓碑 + 尽力删文件/截断，跨进程重启仍有效）。 */
export async function deleteChatHistory(botId: string, agentId: string): Promise<void> {
  verifiedMirrors.delete(mirrorKey(botId, agentId));
  invalidatedMirrors.add(mirrorKey(botId, agentId));
  const location = historyLocation(botId, agentId);
  return queueHistoryWrite(location, async () => {
    await writeTombstone(location, botId, agentId).catch(() => {});
    try {
      await rm(location.file, { force: true });
    } catch {
      // 目录只读导致 unlink 失败时，尽力截断文件以清除明文；即使截断也失败，持久化墓碑仍跨进程阻止任何离线复用。
      await truncate(location.file, 0).catch(() => {});
    }
  });
}

/** 永久删除指定 Bot 镜像；无 Bot 的旧调用清理全部同 ID 镜像。 */
export async function purgeChatHistory(chatId: string, botId?: string): Promise<void> {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(chatId)) throw new Error("会话历史标识无效。");
  if (!process.env.PASEO_HOME?.trim()) throw new Error("未设置 PASEO_HOME，无法访问会话历史镜像。");
  if (botId) historyLocation(botId, chatId);
  const root = pluginDataPath();
  const directory = join(root, "chat-history");
  purgedChats.add(historyChatKey(chatId, botId));
  // 先持久化永久墓碑，再等待在途写入；即使没有镜像也保留删除事实。
  await writePermanentTombstone(chatId, botId);
  await Promise.all([...historyWrites].filter(([file]) => file.startsWith(`${directory}/${botId ? `${botId}/` : ""}`) && file.endsWith(`/${chatId}.json`)).map(([, work]) => work.catch(() => {})));
  const bots = botId ? [{ name: botId, isDirectory: () => true }] : await readdir(directory, { withFileTypes: true });
  await Promise.all(bots.filter((bot) => bot.isDirectory() && /^[a-z0-9-]{1,200}$/.test(bot.name)).map((bot) => {
    const location = historyLocation(bot.name, chatId);
    const key = mirrorKey(bot.name, chatId);
    verifiedMirrors.delete(key);
    invalidatedMirrors.add(key);
    return queueHistoryWrite(location, async () => {
      await writeTombstone(location, bot.name, chatId).catch(() => {});
      // 永久删除必须真正移除明文文件，失败交给调用方重试；内存墓碑仍保持有效。
      await rm(location.file, { force: true });
    });
  }));
}
async function mirroredContext(bot: Bot, agentId: string): Promise<ForkContext> {
  const key = mirrorKey(bot.id, agentId);
  if (await isChatHistoryPermanentlyPurged(bot.id, agentId) || invalidatedMirrors.has(key) || !verifiedMirrors.has(key)) {
    throw new Error("本地历史镜像已失效或尚未经当前宿主验证，请待宿主历史恢复后重试。");
  }
  const location = historyLocation(bot.id, agentId);
  await historyWrites.get(location.file)?.catch(() => {});
  if (await isChatHistoryPermanentlyPurged(bot.id, agentId) || invalidatedMirrors.has(key) || !verifiedMirrors.has(key) || (await hasTombstone(location))) {
    throw new Error("本地历史镜像已失效或尚未经当前宿主验证，请待宿主历史恢复后重试。");
  }
  const history = await readHistory(bot.id, agentId);
  const itemCount = history?.entries.filter(({ item }) => (item.type === "user_message" || item.type === "assistant_message") && item.text?.trim()).length ?? 0;
  if (!history || !itemCount) throw new Error("无可用本地历史镜像。");
  try {
    await access(location.directory, constants.W_OK);
    await access(location.file, constants.W_OK);
  } catch {
    throw new Error("本地历史镜像已处于只读不可信状态，请待宿主历史恢复后重试。");
  }
  if (await isChatHistoryPermanentlyPurged(bot.id, agentId)) throw new Error("本地历史镜像已永久删除。");
  return { itemCount, error: null, attachment: {
    type: "text", mimeType: "text/plain", contextKind: "chat_history", title: "Prior conversation history",
    text: "[Source: Plugin local history mirror; recent 200 entries only; individual entries may be shortened.]\n\n" + chatTranscript({ title: history.title, botName: bot.name, entries: history.entries, exportedAt: new Date() }),
  } };
}
function requireLocal(bot: { hostId: string | null }, localServerId: string) {
  if (bot.hostId && bot.hostId !== localServerId) throw new Error("本机守护进程桥接不支持远端 Host 的实时切换或续聊。");
}

async function readChat(host: BotsHost, agentId: string) {
  const handle = host.requirePaseo().agents.ref(agentId);
  // refresh 的网络或服务错误原样传播，不误报为归属错误。
  const snapshot = await handle.refresh();
  if (!snapshot) throw new Error("会话不存在。");
  const localServerId = handle.address.serverId;
  if (!localServerId) throw new Error("无法核验当前会话所在守护进程身份。");
  return { handle, localServerId, botId: snapshot.agent.labels?.[BOT_LABEL], title: snapshot.agent.title };
}

async function requireChat(host: BotsHost, agentId: string) {
  const chat = await readChat(host, agentId);
  const bot = chat.botId ? await host.bot(chat.botId) : null;
  if (!bot) throw new Error("只能操作属于现有 Bot 的会话。");
  requireLocal(bot, chat.localServerId);
  return chat;
}

export async function setChatModel(host: BotsHost, bridge: LocalDaemonBridge, input: RpcInput<typeof chatSetModelRpc>) {
  const chat = await requireChat(host, input.agentId);
  const daemon = await bridge.client(chat.localServerId);
  await daemon.setAgentModel(input.agentId, input.modelId);
  try {
    const notice = input.thinkingOptionId !== undefined
      ? await daemon.setAgentThinkingOption(input.agentId, input.thinkingOptionId) : null;
    return { ok: true as const, notice: notice?.message ?? null, partialWarning: null };
  } catch (error) {
    return { ok: true as const, notice: null, partialWarning: error instanceof Error ? error.message : String(error) };
  }
}

export async function setChatThinking(host: BotsHost, bridge: LocalDaemonBridge, input: RpcInput<typeof chatSetThinkingRpc>) {
  const chat = await requireChat(host, input.agentId);
  const daemon = await bridge.client(chat.localServerId);
  const notice = await daemon.setAgentThinkingOption(input.agentId, input.thinkingOptionId);
  return { ok: true as const, notice: notice?.message ?? null };
}

/** 宿主历史已权威响应但无法用于续聊（空历史或分页换代），绝不允许静默回退到过期本地镜像。 */
class AuthoritativeHistoryError extends Error {
  readonly authoritative = true;
}

async function syncAuthoritativeMirror(
  botId: string,
  agentId: string,
  title: string,
  entries: readonly { seqStart: number; timestamp: string; item: { type: string; text?: unknown; name?: unknown; status?: unknown } }[],
  options: { epoch: string | null; replace: boolean; empty?: boolean },
): Promise<void> {
  if (options.empty) {
    verifiedMirrors.delete(mirrorKey(botId, agentId));
    invalidatedMirrors.add(mirrorKey(botId, agentId));
    if (process.env.PASEO_HOME?.trim()) {
      await deleteChatHistory(botId, agentId);
    }
    return;
  }
  if (!process.env.PASEO_HOME?.trim()) return;
  await recordChatHistory(botId, agentId, title, entries, { epoch: options.epoch, replace: options.replace });
}
async function persistedContext(handle: PaseoAgentHandle, bot: Bot, agentId: string, title: string): Promise<ForkContext> {
  const tailPage = await handle.timeline.refetch({ direction: "tail", projection: "projected", limit: 200 });
  if (tailPage.error) throw new Error(tailPage.error);
  const pageEpoch = "epoch" in tailPage && typeof tailPage.epoch === "string" ? tailPage.epoch : null;
  const tailEpoch = tailPage.endCursor?.epoch ?? tailPage.startCursor?.epoch ?? pageEpoch;
  // 单页权威空历史：立即失效旧镜像并拒绝续聊。
  if (!tailPage.hasOlder && tailPage.entries.length === 0) {
    await syncAuthoritativeMirror(bot.id, agentId, title, [], { epoch: tailEpoch, replace: true, empty: true }).catch(() => {});
    throw new AuthoritativeHistoryError("当前会话历史为空，无法携带上下文续聊。");
  }
  const initialEpoch = tailPage.startCursor?.epoch;
  let page = tailPage;
  const bySequence = new Map(tailPage.entries.map((entry) => [entry.seqStart, entry]));
  for (let pages = 0; pages < 20 && page.hasOlder; pages++) {
    const before = page.startCursor;
    if (!before || before.epoch !== initialEpoch) {
      await syncAuthoritativeMirror(bot.id, agentId, title, [], { epoch: before?.epoch ?? null, replace: true, empty: true }).catch(() => {});
      throw new AuthoritativeHistoryError("历史分页版本发生变化，请重试。");
    }
    try {
      page = await handle.timeline.refetch({ direction: "before", cursor: before, projection: "projected", limit: 200 });
    } catch (error) {
      // 同代次下仅因网络/IO 失败导致较早页不可读：用本次已确认的 tail 页覆盖更旧代次（如 E1）镜像，再报错要求重试。
      await syncAuthoritativeMirror(bot.id, agentId, title, tailPage.entries, { epoch: tailEpoch, replace: false }).catch((syncErr: unknown) => {
        console.warn("paseo-bots: 同步会话历史尾页镜像失败", syncErr);
      });
      throw new AuthoritativeHistoryError(error instanceof Error ? error.message : String(error));
    }
    if (page.error) {
      await syncAuthoritativeMirror(bot.id, agentId, title, tailPage.entries, { epoch: tailEpoch, replace: false }).catch((syncErr: unknown) => {
        console.warn("paseo-bots: 同步会话历史尾页镜像失败", syncErr);
      });
      throw new AuthoritativeHistoryError(page.error);
    }
    if (page.startCursor?.epoch !== initialEpoch) {
      // 发现更新代次（如 E2 -> E3）：未写入未验证的 E2，且同步失效磁盘上的任何旧镜像（含持久化墓碑），防止冷启动重试复活旧历史！
      await syncAuthoritativeMirror(bot.id, agentId, title, [], { epoch: page.startCursor?.epoch ?? null, replace: true, empty: true }).catch(() => {});
      throw new AuthoritativeHistoryError("历史分页版本发生变化，请重试。");
    }
    if (!page.startCursor || page.startCursor.seq >= before.seq) {
      await syncAuthoritativeMirror(bot.id, agentId, title, [], { epoch: tailEpoch, replace: true, empty: true }).catch(() => {});
      throw new AuthoritativeHistoryError("历史分页游标未前移，无法安全读取上下文。");
    }
    for (const entry of page.entries) bySequence.set(entry.seqStart, entry);
  }
  const entries = [...bySequence.values()].sort((a, b) => a.seqStart - b.seqStart);
  const itemCount = entries.filter(({ item }) => (item.type === "user_message" || item.type === "assistant_message") && typeof item.text === "string" && item.text.trim()).length;
  if (!itemCount) {
    await syncAuthoritativeMirror(bot.id, agentId, title, [], { epoch: tailEpoch, replace: true, empty: true }).catch(() => {});
    throw new AuthoritativeHistoryError("当前会话历史为空，无法携带上下文续聊。");
  }
  await syncAuthoritativeMirror(bot.id, agentId, title, entries, { epoch: tailEpoch, replace: !page.hasOlder }).catch((syncErr: unknown) => {
    console.warn("paseo-bots: 同步会话历史镜像失败", syncErr);
  });
  const turns = entries.filter(({ item }) => item.type === "user_message").length;
  const note = page.hasOlder ? `[Note: Earlier history truncated to the most recent ${turns} turns]\n\n` : "";
  return {
    itemCount, error: null,
    attachment: { type: "text", mimeType: "text/plain", contextKind: "chat_history", title: "Prior conversation history", text: note + chatTranscript({ title, botName: bot.name, entries, exportedAt: new Date() }) },
  };
}

export async function forkChatWithModel(
  host: BotsHost,
  relay: Relay,
  bridge: LocalDaemonBridge,
  input: RpcInput<typeof chatForkWithModelRpc>,
  options: { extraLabels?: Record<string, string>; agentId?: string; groupContext?: string; playbookMessage?: string } = {},
) {
  const bot = await host.bot(input.botId);
  if (!bot) throw new Error("Bot 不存在。");
  const sourceChat = await readChat(host, input.sourceAgentId);
  requireLocal(bot, sourceChat.localServerId);
  if (sourceChat.botId !== bot.id) throw new Error("来源会话不属于此 Bot，无法提取上下文。");
  await assertChatHistoryNotPurged(host, bot.id, input.sourceAgentId, sourceChat.localServerId);
  const daemon = await bridge.client(sourceChat.localServerId);
  let forkContext: ForkContext;
  try {
    forkContext = await daemon.buildAgentForkContext(input.sourceAgentId);
    if (forkContext.error) throw new Error(forkContext.error);
  } catch (forkError) {
    try {
      forkContext = await persistedContext(sourceChat.handle, bot, input.sourceAgentId, sourceChat.title || "Continued chat");
    } catch (historyError) {
      // 宿主权威返回空历史、分页换代冲突或已读到新 tail 后的后续分页失败，均严禁回退旧镜像复活已撤回文本。
      if (historyError instanceof AuthoritativeHistoryError) {
        throw new Error(`无法携带上下文续聊：原生提取：${forkError instanceof Error ? forkError.message : String(forkError)}；持久化历史读取失败：${historyError.message}`);
      }
      try {
        forkContext = await mirroredContext(bot, input.sourceAgentId);
      } catch (mirrorError) {
        throw new Error(`无法携带上下文续聊：原 Provider 或宿主历史不可用，且无可用本地历史镜像。原生提取：${forkError instanceof Error ? forkError.message : String(forkError)}；持久化历史读取失败：${historyError instanceof Error ? historyError.message : String(historyError)}；镜像：${mirrorError instanceof Error ? mirrorError.message : String(mirrorError)}`);
      }
    }
  }
  const title = (input.title?.trim() || (sourceChat.title?.trim() ? displayTitle(sourceChat.title) : "Continued chat")).slice(0, 200);
  const paseo = host.requirePaseo();
  let modeId = input.modeId;
  if (modeId === undefined) {
    modeId = input.provider === bot.provider ? bot.modeId : null;
    if (input.provider !== bot.provider) {
      try {
        const entries = extractProviderEntries(await paseo.providers.snapshot());
        modeId = entries.find((entry) => entry.provider === input.provider)?.defaultModeId ?? null;
      } catch {
        // 快照不可用时不携带旧服务商的权限模式。
      }
    }
  }
  const override = { provider: input.provider, model: input.model, thinkingOptionId: input.thinkingOptionId, modeId };
  const effectiveBot = applyModelOverride(bot, override);
  const library = await host.library();
  const home = await ensureBotHome({ botId: bot.id });
  const prompt = input.prompt?.trim() || "Continue from the attached conversation history. Briefly confirm you have the context and wait for my next instruction.";
  const { systemPrompt: system } = await systemPrompt({ bot: effectiveBot, local: true, message: options.playbookMessage ?? prompt, chatScope: chatScopeOf(options.extraLabels) }, library, paseo, await host.values());
  const agentId = options.agentId ?? newUuid();
  // 提取上下文期间也可能完成删除，创建前再次读取权威墓碑。
  await assertChatHistoryNotPurged(host, bot.id, input.sourceAgentId, sourceChat.localServerId);
  const createdId = await startBotChat(paseo, {
    bot, library, agentId, modelOverride: override,
    placement: bot.cwd ? { path: bot.cwd, projectRoot: null } : { path: home.path, projectRoot: home.root },
    plugin: { tools: await relay.mountTools(bot.id, agentId), apps: bot.apps.length ? await relay.mountApps(bot.id) : null },
    systemPrompt: options.groupContext ? `${system}\n\n${options.groupContext}` : system, prompt, title,
    attachments: forkContext.attachment ? [{ ...forkContext.attachment, contextKind: "chat_history" }] : undefined,
    labels: { ...options.extraLabels, [FORKED_FROM_LABEL]: input.sourceAgentId },
    beforeCreate: () => assertChatHistoryNotPurged(host, bot.id, input.sourceAgentId, sourceChat.localServerId),
  });
  return { agentId: createdId, title, itemCount: forkContext.itemCount };
}
