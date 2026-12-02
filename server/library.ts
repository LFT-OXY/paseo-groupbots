import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readlink, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import type { LibrarySkill } from "../shared/bot";
import { skillImportPendingRpc } from "../shared/rpc";
import { parseSkillFrontmatter, parseSkillSource, sanitizeSkillName } from "../shared/skills";
import { botDataPath, botsHomePath, pluginDataPath } from "./bot-home";
import { atomicWrite, ensureRealDirectory, missingFile, readRegularText, safeFileParts } from "./files";

// The shared skill library: one folder per skill under plugin-data/library/skills.
// Bots that use the managed folder get a link to each of their skills in
// <bot>/skills, so the agent reads them inside its own working folder.

const MAX_SKILLS = 30;
export const MAX_FILES_PER_SKILL = 200;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SKILL_TOTAL_BYTES = 20 * 1024 * 1024;
export const MAX_LISTED_FILES = 300;
export const DOWNLOAD_CONCURRENCY = 5;

const BINARY_EXTENSION = /\.(png|jpg|jpeg|gif|webp|ico|bmp|pdf|zip|tar|gz|tgz|bz2|xz|7z|rar|wasm|ttf|otf|woff|woff2|eot|mp3|mp4|wav|mov|avi|mkv|exe|dll|so|dylib|bin|dmg|pkg|pyc|class|jar)$/i;

class FileTooLargeError extends Error {}
class InvalidTextError extends Error {}

export type ImportedSkill = Pick<LibrarySkill, "id" | "description" | "source">;

function librarySkillsPath(): string {
  return join(pluginDataPath(), "library", "skills");
}

export function librarySkillPath(id: string): string {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(id) || id === "." || id === "..") throw new Error("A skill name must be 1–128 letters, numbers, dots, dashes or underscores, and cannot be '.' or '..'.");
  return join(librarySkillsPath(), id);
}

async function fetchText(url: string, limit = MAX_FILE_BYTES, options: { signal?: AbortSignal } = {}): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  timeout.unref();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  try {
  const signal = controller.signal;
  const response = await fetch(url, { signal, headers: { "User-Agent": "paseo-bots", Accept: "application/vnd.github+json" } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  if (!response.body) throw new Error(`${url} returned an empty response.`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (signal.aborted) throw new Error(`Download canceled: ${url}`);
      bytes += value.length;
      if (bytes > limit) throw new FileTooLargeError(`The download exceeds ${limit === MAX_FILE_BYTES ? "2 MB" : `${Math.round(limit / 1024)} KB`}: ${url}`);
      chunks.push(value);
    }
    const buffer = Buffer.concat(chunks);
    if (buffer.includes(0)) throw new InvalidTextError(`The file contains NUL bytes: ${url}`);
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
    } catch {
      throw new InvalidTextError(`The file is not valid UTF-8: ${url}`);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  return JSON.parse(await fetchText(url, 8 * 1024 * 1024)) as T;
}

const writes = new Map<string, Promise<unknown>>();
function changeSkill<T>(id: string, change: () => Promise<T>): Promise<T> {
  const key = librarySkillPath(id);
  const next = (writes.get(key) ?? Promise.resolve()).then(change);
  const settled = next.catch(() => {}).finally(() => { if (writes.get(key) === settled) writes.delete(key); });
  writes.set(key, settled);
  return next;
}

async function saveSkill(files: Map<string, string>, source: string, fallbackName: string): Promise<ImportedSkill> {
  if (!files.has("SKILL.md")) throw new Error("The skill is missing SKILL.md.");
  const meta = parseSkillFrontmatter(files.get("SKILL.md")!);
  const id = sanitizeSkillName(meta.name ?? fallbackName);
  const dir = librarySkillPath(id);
  await changeSkill(id, async () => {
    await mkdir(librarySkillsPath(), { recursive: true });
    const staged = join(librarySkillsPath(), `.import-${randomUUID()}`);
    const backup = join(librarySkillsPath(), `.backup-${randomUUID()}`);
    let backedUp = false;
    try {
      for (const [path, text] of files) {
        const target = join(staged, ...safeFileParts(path));
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, text, { encoding: "utf8", mode: 0o600 });
      }
      try { await rename(dir, backup); backedUp = true; } catch (error) { if (!missingFile(error)) throw error; }
      try { await rename(staged, dir); } catch (error) {
        if (backedUp) { await rename(backup, dir); backedUp = false; }
        throw error;
      }
      if (backedUp) { await rm(backup, { recursive: true, force: true }); backedUp = false; }
    } finally {
      await rm(staged, { recursive: true, force: true });
      // Leave a backup intact if an exceptional rollback failed.
    }
  });
  return { id, description: meta.description ?? "", source };
}

interface TreeEntry {
  path: string;
  type: "blob" | "tree";
  size?: number;
}

/** Fetches skills from "owner/repo", "owner/repo/path", a GitHub URL or a SKILL.md link into the library. */
export async function importSkills({ source: input }: { source: string }): Promise<{ skills: ImportedSkill[]; skipped?: { skillId: string; files: string[] }[] }> {
  const source = parseSkillSource(input);
  if (source.kind === "raw") {
    const text = await fetchText(source.url);
    const fallback = posix.basename(posix.dirname(new URL(source.url).pathname)) || "skill";
    return { skills: [await saveSkill(new Map([["SKILL.md", text]]), source.url, fallback)] };
  }

  const { owner, repo } = source;
  const api = `https://api.github.com/repos/${owner}/${repo}`;
  const ref = source.ref ?? (await fetchJson<{ default_branch: string }>(api)).default_branch;
  const tree = await fetchJson<{ tree: TreeEntry[]; truncated: boolean }>(`${api}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  if (tree.truncated) throw new Error("This repository is too large to import safely. Use a direct SKILL.md link.");
  const prefix = source.path ? `${source.path}/` : "";
  const skillDirs = tree.tree
    .filter((entry) => entry.type === "blob" && posix.basename(entry.path) === "SKILL.md" && (entry.path === `${prefix}SKILL.md` || entry.path.startsWith(prefix)))
    .map((entry) => posix.dirname(entry.path));
  if (skillDirs.length > MAX_SKILLS) throw new Error(`This source contains more than ${MAX_SKILLS} skills. Select a smaller subfolder.`);
  if (skillDirs.length === 0) throw new Error(`No SKILL.md found in ${owner}/${repo}${source.path ? `/${source.path}` : ""}.`);

  const downloaded: { files: Map<string, string>; origin: string; name: string; skipped: string[] }[] = [];
  for (const dir of skillDirs) {
    const base = dir === "." ? "" : `${dir}/`;
    const blobs = tree.tree
      .filter((entry) => entry.type === "blob" && entry.path.startsWith(base))
      // Nested skills are imported on their own.
      .filter((entry) => !skillDirs.some((other) => other !== dir && other.startsWith(base) && entry.path.startsWith(`${other}/`)));
    if (blobs.length > MAX_FILES_PER_SKILL) throw new Error(`Skill ${dir} contains ${blobs.length} files, exceeding the limit of ${MAX_FILES_PER_SKILL} files.`);
    const skipped = new Set<string>();
    const candidates = blobs.filter((blob) => {
      const path = blob.path.slice(base.length);
      safeFileParts(path);
      if (path === "SKILL.md") {
        if ((blob.size ?? 0) > MAX_FILE_BYTES) throw new FileTooLargeError(`SKILL.md exceeds the 2 MB limit: ${blob.path}`);
        return true;
      }
      if (BINARY_EXTENSION.test(path) || (blob.size ?? 0) > MAX_FILE_BYTES) {
        skipped.add(path);
        return false;
      }
      return true;
    });
    const checkTotal = (bytes: number) => {
      if (bytes > MAX_SKILL_TOTAL_BYTES) throw new Error(`Skill ${dir} totals ${bytes} bytes, exceeding the 20 MB limit (${MAX_SKILL_TOTAL_BYTES} bytes).`);
    };
    // 元数据无法确认文本有效性；总配额仅计入通过验证、最终保留的内容。
    const files = new Map<string, string>();
    const controller = new AbortController();
    let next = 0;
    let totalBytes = 0;
    let failure: unknown;
    const worker = async () => {
      while (!controller.signal.aborted && next < candidates.length) {
        const blob = candidates[next++]!;
        const path = blob.path.slice(base.length);
        try {
          const text = await fetchText(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${blob.path.split("/").map(encodeURIComponent).join("/")}`, MAX_FILE_BYTES, {
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          totalBytes += Buffer.byteLength(text, "utf8");
          checkTotal(totalBytes);
          files.set(path, text);
        } catch (error) {
          if ((error instanceof FileTooLargeError || error instanceof InvalidTextError) && path !== "SKILL.md" && !controller.signal.aborted) {
            skipped.add(path);
            continue;
          }
          if (!controller.signal.aborted) { failure = error; controller.abort(); }
          throw error;
        }
      }
    };
    // 等待取消后的工作协程退出，保留首个错误，避免后台请求继续运行。
    await Promise.allSettled(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, candidates.length) }, worker));
    if (controller.signal.aborted) throw failure;
    const origin = `github.com/${owner}/${repo}${dir === "." ? "" : `/${dir}`}`;
    downloaded.push({ files, origin, name: dir === "." ? repo : posix.basename(dir), skipped: blobs.map((blob) => blob.path.slice(base.length)).filter((path) => skipped.has(path)) });
  }
  const skills: ImportedSkill[] = [];
  const skipped: { skillId: string; files: string[] }[] = [];
  for (const { files, origin, name, skipped: omitted } of downloaded) {
    const skill = await saveSkill(files, origin, name);
    skills.push(skill);
    if (omitted.length) skipped.push({ skillId: skill.id, files: omitted });
  }
  return { skills, ...(skipped.length ? { skipped } : {}) };
}

type ImportResult = Awaited<ReturnType<typeof importSkills>>;
type ImportJob = { status: "running" } | ({ status: "done"; seq?: number } & ImportResult) | { status: "error"; error: string };
const importJobs = new Map<string, ImportJob>();
type PendingSkillImport = ImportResult & { jobId: string; seq?: number };
interface PendingImportsStore {
  pending: PendingSkillImport[];
  lastSeq: number;
}
let pendingQueue: Promise<unknown> = Promise.resolve();

function pendingImportsPath(): string {
  return join(pluginDataPath(), "library", "pending-imports.json");
}

function serializePending<T>(action: () => Promise<T>): Promise<T> {
  const next = pendingQueue.then(action);
  pendingQueue = next.catch(() => {});
  return next;
}

async function readPendingStore(): Promise<PendingImportsStore> {
  const text = await readRegularText(pendingImportsPath(), MAX_SKILL_TOTAL_BYTES);
  if (text === null) return { pending: [], lastSeq: 0 };
  let parsed: { pending: PendingSkillImport[] };
  let storedLastSeq = 0;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    parsed = skillImportPendingRpc.output.parse(raw);
    storedLastSeq = typeof raw.lastSeq === "number" && Number.isInteger(raw.lastSeq) && raw.lastSeq >= 0 ? raw.lastSeq : 0;
  } catch {
    // 不将损坏记录当作空列表，避免下一次导入或确认覆盖恢复线索。
    throw new Error("Pending skill import records are invalid; the original file has been preserved.");
  }
  let lastSeq = parsed.pending.reduce((max, entry) => Math.max(max, entry.seq ?? 0), storedLastSeq);
  let migrated = false;
  const latestIndexBySkillId = new Map<string, number>();
  parsed.pending.forEach((entry, index) => {
    for (const skill of entry.skills) latestIndexBySkillId.set(skill.id, index);
  });
  const pending = parsed.pending.map((entry, index) => {
    if (typeof entry.seq === "number") return entry;
    lastSeq += 1;
    migrated = true;
    // 较早的无 seq 旧记录若与后续记录包含同名技能，剔除旧快照，防止按 seq 排序后旧来源覆盖新导入版本。
    const skills = entry.skills.filter((skill) => latestIndexBySkillId.get(skill.id) === index);
    return { ...entry, skills, seq: lastSeq };
  }).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  if (migrated) {
    // 旧格式记录首次读取时分配稳定序号、按 seq 升序规范化并原子落盘，确保水位线不越过未处理记录。
    await savePendingStore({ pending, lastSeq });
  }
  return { pending, lastSeq };
}

async function savePendingStore(store: PendingImportsStore): Promise<void> {
  const text = JSON.stringify({ pending: store.pending, lastSeq: store.lastSeq });
  if (Buffer.byteLength(text, "utf8") > MAX_SKILL_TOTAL_BYTES) throw new Error("Pending skill import records exceed the 20 MB limit.");
  await atomicWrite(pendingImportsPath(), text);
}

export function listPendingSkillImports(): Promise<{ pending: PendingSkillImport[]; hasRunning?: boolean }> {
  return serializePending(async () => {
    const { pending } = await readPendingStore();
    const hasRunning = [...importJobs.values()].some((job) => job.status === "running");
    return hasRunning ? { pending, hasRunning: true } : { pending };
  });
}

export function ackPendingSkillImports({ jobIds }: { jobIds: string[] }): Promise<{ ok: true }> {
  return serializePending(async () => {
    const store = await readPendingStore();
    const ids = new Set(jobIds);
    const remaining = store.pending.filter((entry) => !ids.has(entry.jobId));
    if (remaining.length !== store.pending.length) await savePendingStore({ pending: remaining, lastSeq: store.lastSeq });
    return { ok: true };
  });
}

export function startImportSkillsJob(input: { source: string }): { jobId: string } {
  const jobId = randomUUID();
  importJobs.set(jobId, { status: "running" });
  void importSkills(input).then(async (result) => {
    const seq = await serializePending(async () => {
      const store = await readPendingStore();
      const nextSeq = store.lastSeq + 1;
      await savePendingStore({
        pending: [...store.pending.filter((entry) => entry.jobId !== jobId), { jobId, seq: nextSeq, ...result }],
        lastSeq: nextSeq,
      });
      return nextSeq;
    });
    importJobs.set(jobId, { status: "done", seq, ...result });
  }).catch((error: unknown) => {
    importJobs.set(jobId, { status: "error", error: error instanceof Error ? error.message : String(error) });
  }).finally(() => {
    const timer = setTimeout(() => importJobs.delete(jobId), 10 * 60 * 1000);
    timer.unref();
  });
  return { jobId };
}

export function getImportSkillsJob({ jobId }: { jobId: string }): ImportJob {
  return importJobs.get(jobId) ?? { status: "error", error: "Import job not found or expired." };
}

async function listFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= MAX_LISTED_FILES) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.push(relative(root, path).split(sep).join("/"));
    }
  };
  await walk(root);
  return files.sort((a, b) => (a === "SKILL.md" ? -1 : b === "SKILL.md" ? 1 : a.localeCompare(b)));
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** SHA-256 of a library skill's SKILL.md, or null when it's missing. */
export async function skillSha(id: string): Promise<string | null> {
  const text = await readRegularText(join(librarySkillPath(id), "SKILL.md"), MAX_FILE_BYTES);
  return text === null ? null : sha256(text);
}

export async function readSkill({ id }: { id: string }) {
  const dir = librarySkillPath(id);
  const text = await readRegularText(join(dir, "SKILL.md"), MAX_FILE_BYTES);
  return { text: text ?? "", sha: text === null ? null : sha256(text), missing: text === null, path: join(dir, "SKILL.md"), files: await listFiles(dir) };
}

/** Writes SKILL.md, creating the skill folder if needed. Returns its frontmatter description and hash. */
export async function writeSkill({ id, text }: { id: string; text: string }) {
  const dir = librarySkillPath(id);
  if (Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES) throw new Error("A skill file must be at most 2 MB.");
  await changeSkill(id, async () => {
    await ensureRealDirectory(dir);
    await atomicWrite(join(dir, "SKILL.md"), text);
  });
  return { description: parseSkillFrontmatter(text).description ?? "", sha: sha256(text) };
}

export async function deleteSkill({ id }: { id: string }) {
  await changeSkill(id, () => rm(librarySkillPath(id), { recursive: true, force: true }));
  return { ok: true };
}

/**
 * Before the library, skills lived in each bot's skills folder. Moves them into
 * the library (the first copy of a name wins; later ones stay where they are).
 */
export async function migrateBotSkills(): Promise<void> {
  const bots = await readdir(botsHomePath(), { withFileTypes: true }).catch(() => []);
  for (const bot of bots) {
    if (!bot.isDirectory()) continue;
    const skillsDir = join(botsHomePath(), bot.name, "skills");
    const skills = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
    for (const skill of skills) {
      if (!skill.isDirectory()) continue;
      const target = librarySkillPath(skill.name);
      if (await lstat(target).catch(() => null)) continue;
      await mkdir(librarySkillsPath(), { recursive: true });
      await rename(join(skillsDir, skill.name), target);
    }
  }
}

/**
 * Points <bot>/skills/<id> at each library skill the bot uses and removes links
 * to skills it no longer uses. Returns the SKILL.md path to give the agent for
 * each skill: the link, or the library copy when a link can't be made.
 */
export async function linkBotSkills(botId: string, ids: readonly string[]): Promise<Map<string, string>> {
  const dir = join(botDataPath(botId), "skills");
  const paths = new Map<string, string>();
  await mkdir(dir, { recursive: true }).catch(() => {});
  const existing = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of existing) {
    if (entry.isSymbolicLink() && !ids.includes(entry.name)) await unlink(join(dir, entry.name)).catch(() => {});
  }
  for (const id of ids) {
    const target = librarySkillPath(id);
    const link = join(dir, id);
    const info = await lstat(link).catch(() => null);
    let linked = false;
    if (info?.isSymbolicLink()) {
      linked = (await readlink(link).catch(() => "")) === target;
      if (!linked) await unlink(link).catch(() => {});
    }
    if (!info || (info.isSymbolicLink() && !linked)) {
      // "junction" lets Windows link folders without admin rights; other systems ignore it.
      linked = await symlink(target, link, "junction").then(
        () => true,
        () => false,
      );
    }
    paths.set(id, join(linked ? link : target, "SKILL.md"));
  }
  return paths;
}
