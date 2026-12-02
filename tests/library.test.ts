import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EMPTY_LIBRARY, parseMcpJson, type Bot, type BotMcpServer, type Library } from "../shared/bot";
import { addMcpServers, forgetItem, matchesQuery, mcpServerTested, mcpTarget, renameGrants, setBotUses, upsertSkills } from "../shared/library";

const NOW = "2026-09-27T00:00:00.000Z";

function bot(id: string, patch: Partial<Bot> = {}): Bot {
  return {
    id,
    name: id,
    title: "",
    description: "",
    avatar: { seed: id, palette: null, shape: "circle", imageUrl: null },
    hostId: null,
    provider: "claude",
    model: null,
    modeId: null,
    thinkingOptionId: null,
    soul: "",
    mcpServerIds: [],
    alwaysAllow: [],
    skillIds: [],
    apps: [],
    appRules: {},
    voice: { name: null, readReplies: false },
    contactBots: "ask",
    routines: [],
    playbooks: [],
    cwd: null,
    pinned: false,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  };
}

const fetchConfig = { type: "stdio" as const, command: "uvx", args: ["mcp-server-fetch"], env: {} };
const fetchDraft: BotMcpServer = { name: "fetch", enabled: true, config: fetchConfig };

describe("addMcpServers", () => {
  it("reuses an identical server and renames a clashing one", () => {
    const first = addMcpServers(EMPTY_LIBRARY, [fetchDraft], { now: NOW });
    const again = addMcpServers(first.library, [fetchDraft, { ...fetchDraft, config: { ...fetchConfig, args: ["other"] } }], { now: NOW });
    expect(again.ids[0]).toBe(first.ids[0]);
    expect(again.library.mcpServers.map((server) => server.name)).toEqual(["fetch", "fetch-2"]);
  });

  it("reuses any server of the same name for templates and imports", () => {
    const first = addMcpServers(EMPTY_LIBRARY, [fetchDraft], { now: NOW });
    const redacted = { ...fetchDraft, config: { ...fetchConfig, env: { KEY: "<redacted>" } } };
    const again = addMcpServers(first.library, [redacted], { reuseByName: true });
    expect(again.ids).toEqual(first.ids);
    expect(again.library.mcpServers).toHaveLength(1);
  });

  it("adds servers switched off until a test connects", () => {
    const { library } = addMcpServers(EMPTY_LIBRARY, [fetchDraft]);
    expect(library.mcpServers[0]!.enabled).toBe(false);
    expect(mcpServerTested(library.mcpServers[0]!)).toBe(false);
    expect(mcpServerTested({ tools: [], checkError: null })).toBe(true);
    expect(mcpServerTested({ tools: [], checkError: "refused" })).toBe(false);
  });
});

describe("upsertSkills", () => {
  it("adds fetched skills switched off and unreviewed, and a refresh needs a new review", () => {
    const library: Library = { ...EMPTY_LIBRARY, skills: [{ id: "pdf", description: "old", source: "a", enabled: true, reviewedSha: "abc", createdAt: NOW, updatedAt: NOW }] };
    const next = upsertSkills(library, [
      { id: "pdf", description: "new", source: "" },
      { id: "docx", description: "Word", source: "b" },
    ]);
    expect(next.skills.map((skill) => [skill.id, skill.description, skill.source, skill.enabled, skill.reviewedSha, skill.createdAt === NOW])).toEqual([
      ["pdf", "new", "a", true, null, true],
      ["docx", "Word", "b", false, null, false],
    ]);
  });

  it("switches on a skill written here, reviewed as written", () => {
    const next = upsertSkills(EMPTY_LIBRARY, [{ id: "mine", description: "d", source: "", reviewedSha: "f00" }]);
    expect(next.skills[0]).toMatchObject({ enabled: true, reviewedSha: "f00" });
  });
});

describe("bot references", () => {
  it("switches items on and off per bot and forgets deleted ones", () => {
    const a = setBotUses(bot("a"), "skill", "pdf", true);
    expect(setBotUses(a, "skill", "pdf", true)).toBe(a);
    expect(a.skillIds).toEqual(["pdf"]);
    const b = setBotUses(bot("b"), "mcp", "m1", true);
    expect(forgetItem([a, b], "skill", "pdf").map((entry) => entry.skillIds)).toEqual([[], []]);
  });

  it("rewrites always-allowed grants when a server is renamed", () => {
    const [renamed, untouched] = renameGrants([bot("a", { alwaysAllow: ["fetch/get", "fetcher/x"] }), bot("b")], "fetch", "web");
    expect(renamed!.alwaysAllow).toEqual(["web/get", "fetcher/x"]);
    expect(untouched!.alwaysAllow).toEqual([]);
  });
});

describe("display helpers", () => {
  it("describes a connection and matches searches", () => {
    expect(mcpTarget(fetchDraft.config)).toBe("uvx mcp-server-fetch");
    expect(mcpTarget({ type: "sse", url: "https://x/sse", headers: {} })).toBe("SSE · https://x/sse");
    expect(matchesQuery("FET", "fetch")).toBe(true);
    expect(matchesQuery("", "anything")).toBe(true);
    expect(matchesQuery("zz", "fetch", null)).toBe(false);
  });
});

// ---------------------------------------------------------------- server

describe("server library", () => {
  let home: string;
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "paseo-bots-lib-"));
    process.env.PASEO_HOME = home;
  });
  afterAll(async () => {
    delete process.env.PASEO_HOME;
    await rm(home, { recursive: true, force: true });
  });

  it("moves the old paseo-bot data folder to the new name and links it", async () => {
    const { migrateRenamedPluginData, pluginDataPath } = await import("../server/bot-home");
    const { mkdir, readlink, readFile } = await import("node:fs/promises");
    const legacy = join(home, "plugin-data", "paseo-bot");
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "composio.json"), "{}");
    migrateRenamedPluginData();
    expect(await readFile(join(pluginDataPath(), "composio.json"), "utf8")).toBe("{}");
    expect(await readlink(legacy)).toBe(pluginDataPath());
    // Running it again leaves everything as it is.
    migrateRenamedPluginData();
    expect(await readlink(legacy)).toBe(pluginDataPath());
  });

  describe("GitHub Skill 导入限制与并发", () => {
    const skillText = "---\nname: imported-limits\ndescription: 导入测试\n---\n正文\n";
    type Blob = { path: string; type: "blob"; size?: number };
    const entry = (path: string, size?: number): Blob => ({ path, type: "blob", size });
    function mockRepository(blobs: Blob[], download: (path: string, signal: AbortSignal) => Response | Promise<Response> = (path) => new Response(path === "SKILL.md" ? skillText : "脚本正文")) {
      return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
        const url = String(input);
        if (url.includes("api.github.com")) return Response.json(url.includes("/git/trees/") ? { tree: blobs, truncated: false } : { default_branch: "main" });
        const path = decodeURIComponent(new URL(url).pathname.split("/").slice(4).join("/"));
        return download(path, options!.signal!);
      });
    }
    afterEach(() => vi.restoreAllMocks());

    it("导出约定的安全上限", async () => {
      const limits = await import("../server/library");
      expect([limits.MAX_FILES_PER_SKILL, limits.MAX_FILE_BYTES, limits.MAX_SKILL_TOTAL_BYTES, limits.MAX_LISTED_FILES, limits.DOWNLOAD_CONCURRENCY])
        .toEqual([200, 2 * 1024 * 1024, 20 * 1024 * 1024, 300, 5]);
    });

    it.each([41, 200])("成功导入 %i 个文件，同时最多下载 5 个文件", async (count) => {
      const { importSkills, readSkill, DOWNLOAD_CONCURRENCY } = await import("../server/library");
      let active = 0;
      let peak = 0;
      mockRepository([entry("SKILL.md"), ...Array.from({ length: count - 1 }, (_, i) => entry(`scripts/${i}.ts`))], async (path) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active--;
        return new Response(path === "SKILL.md" ? skillText : "脚本正文");
      });
      const result = await importSkills({ source: "owner/repo" });
      expect(result).toEqual({ skills: [{ id: "imported-limits", description: "导入测试", source: "github.com/owner/repo" }] });
      expect((await readSkill({ id: "imported-limits" })).files).toHaveLength(count);
      expect(peak).toBe(DOWNLOAD_CONCURRENCY);
      expect(active).toBe(0);
    });

    it("超过 200 个文件时显示实际数量，并且不启动下载", async () => {
      const { importSkills } = await import("../server/library");
      const download = vi.fn(() => new Response(""));
      mockRepository([entry("SKILL.md"), ...Array.from({ length: 200 }, (_, i) => entry(`${i}.txt`))], download);
      await expect(importSkills({ source: "owner/repo" })).rejects.toThrow(/201.*200/);
      expect(download).not.toHaveBeenCalled();
    });

    it("已知文件总大小超过 20 MB 时按最终保留内容拒绝", async () => {
      const { importSkills, MAX_FILE_BYTES } = await import("../server/library");
      mockRepository([entry("SKILL.md", 50), ...Array.from({ length: 10 }, (_, i) => entry(`${i}.txt`, MAX_FILE_BYTES))], (path) => new Response(path === "SKILL.md" ? skillText : "a".repeat(MAX_FILE_BYTES)));
      await expect(importSkills({ source: "owner/repo" })).rejects.toThrow("20 MB");
    });

    it.each([undefined, 1])("即使 blob.size 为 %s 也按实际 UTF-8 字节检查 20 MB 总量", async (size) => {
      const { importSkills, MAX_FILE_BYTES } = await import("../server/library");
      mockRepository([entry("SKILL.md", size), ...Array.from({ length: 12 }, (_, i) => entry(`${i}.txt`, size))], (path) => {
        return new Response(path === "SKILL.md" ? skillText : "中".repeat(Math.floor(MAX_FILE_BYTES / 3)));
      });
      await expect(importSkills({ source: "owner/repo" })).rejects.toThrow("20 MB");
    });

    it("跳过二进制和超大附件，保留核心文件与文本脚本，并使用实际 Skill ID 汇总", async () => {
      const { importSkills, librarySkillPath, MAX_FILE_BYTES, MAX_SKILL_TOTAL_BYTES } = await import("../server/library");
      const download = vi.fn((path: string) => new Response(path === "folder/SKILL.md" ? skillText : "print('你好')\n"));
      const skipped = ["image.PNG", "manual.pdf", "archive.zip", "huge.txt"];
      mockRepository([entry("folder/SKILL.md"), entry("folder/scripts/run.py"), ...skipped.map((path) => entry(`folder/${path}`, path === "huge.txt" ? MAX_SKILL_TOTAL_BYTES + 1 : 32)), entry("folder/unknown.txt")], (path) => {
        if (path === "folder/unknown.txt") return new Response("x".repeat(MAX_FILE_BYTES + 1));
        return download(path);
      });
      const result = await importSkills({ source: "owner/repo" });
      expect(result.skipped).toEqual([{ skillId: "imported-limits", files: [...skipped, "unknown.txt"] }]);
      expect(download.mock.calls.map(([path]) => path).sort()).toEqual(["folder/SKILL.md", "folder/scripts/run.py"]);
      expect(await readFile(join(librarySkillPath("imported-limits"), "SKILL.md"), "utf8")).toBe(skillText);
      expect(await readFile(join(librarySkillPath("imported-limits"), "scripts/run.py"), "utf8")).toBe("print('你好')\n");
      await expect(readFile(join(librarySkillPath("imported-limits"), "image.PNG"))).rejects.toThrow();
    });

    it.each([true, false])("SKILL.md 自身超过 2 MB 时拒绝（已知大小：%s）", async (known) => {
      const { importSkills, MAX_FILE_BYTES } = await import("../server/library");
      mockRepository([entry("SKILL.md", known ? MAX_FILE_BYTES + 1 : undefined)], () => new Response("x".repeat(MAX_FILE_BYTES + 1)));
      await expect(importSkills({ source: "owner/repo" })).rejects.toThrow(/2 MB.*SKILL.md/);
    });

    it("下载错误取消在途请求、停止后续调度，且不替换原 Skill", async () => {
      const { importSkills, writeSkill, readSkill } = await import("../server/library");
      await writeSkill({ id: "imported-limits", text: "原 Skill" });
      let started = 0;
      let canceled = 0;
      mockRepository([entry("SKILL.md"), ...Array.from({ length: 20 }, (_, i) => entry(`${i}.txt`))], (path, signal) => {
        started++;
        if (path === "SKILL.md") return new Response("", { status: 503 });
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener("abort", () => { canceled++; reject(new Error("下载已取消")); }, { once: true });
        });
      });
      await expect(importSkills({ source: "owner/repo" })).rejects.toThrow("503");
      expect(started).toBe(5);
      expect(canceled).toBe(4);
      expect((await readSkill({ id: "imported-limits" })).text).toBe("原 Skill");
    });

    it("被跳过的超大、NUL 和无效 UTF-8 附件不占用保留配额", async () => {
      const { importSkills, readSkill, MAX_FILE_BYTES } = await import("../server/library");
      const kept = Array.from({ length: 9 }, (_, i) => entry(`kept-${i}.txt`, MAX_FILE_BYTES));
      const omitted = ["large.txt", "nul.dat", "invalid.dat", "image.PNG"];
      mockRepository([entry("SKILL.md"), ...omitted.map((path) => entry(path)), ...kept], (path) => {
        if (path === "SKILL.md") return new Response(skillText);
        if (path === "large.txt") {
          return new Response(new ReadableStream({ start(controller) {
            controller.enqueue(new Uint8Array(MAX_FILE_BYTES).fill(97));
            controller.enqueue(new Uint8Array([97]));
            controller.close();
          } }) as unknown as ConstructorParameters<typeof Response>[0]);
        }
        if (path === "nul.dat") return new Response(new Uint8Array(MAX_FILE_BYTES));
        if (path === "invalid.dat") return new Response(new Uint8Array(MAX_FILE_BYTES).fill(255));
        if (path === "image.PNG") throw new Error("Binary extension must not be downloaded");
        return new Response("a".repeat(MAX_FILE_BYTES));
      });
      const result = await importSkills({ source: "owner/repo" });
      expect(result.skipped).toEqual([{ skillId: "imported-limits", files: omitted }]);
      expect((await readSkill({ id: "imported-limits" })).files).toHaveLength(10);
    });

    it.each([new Uint8Array([255]), new Uint8Array([97, 0])])("无效核心文件不得覆盖已有 Skill", async (bytes) => {
      const { importSkills, writeSkill, readSkill } = await import("../server/library");
      await writeSkill({ id: "imported-limits", text: "原始内容" });
      mockRepository([entry("SKILL.md")], () => new Response(bytes));
      await expect(importSkills({ source: "owner/repo" })).rejects.toThrow(/UTF-8|NUL/);
      expect((await readSkill({ id: "imported-limits" })).text).toBe("原始内容");
    });

    it("异步任务支持 200 文件慢速下载和状态轮询", async () => {
      const { startImportSkillsJob, getImportSkillsJob, readSkill, listPendingSkillImports, ackPendingSkillImports } = await import("../server/library");
      const { skillImportStartRpc, skillImportStatusRpc, skillImportPendingRpc, skillImportAckRpc } = await import("../shared/rpc");
      vi.useFakeTimers();
      mockRepository([entry("SKILL.md"), ...Array.from({ length: 199 }, (_, i) => entry(`slow-${i}.txt`))], async (path) => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return new Response(path === "SKILL.md" ? skillText : "慢速内容");
      });
      const job = skillImportStartRpc.output.parse(startImportSkillsJob(skillImportStartRpc.input.parse({ source: "owner/repo" })));
      try {
        expect(skillImportStatusRpc.output.parse(getImportSkillsJob(job))).toEqual({ status: "running" });
        await vi.advanceTimersByTimeAsync(60_001);
        expect(skillImportStatusRpc.output.parse(getImportSkillsJob(job))).toEqual({ status: "running" });
        await vi.advanceTimersByTimeAsync(20_000);
      } finally { vi.useRealTimers(); }
      await vi.waitFor(() => {
        const result = skillImportStatusRpc.output.parse(getImportSkillsJob(skillImportStatusRpc.input.parse(job)));
        expect(result.status).toBe("done");
        if (result.status === "done") expect(result.skills[0]!.id).toBe("imported-limits");
      });
      expect((await readSkill({ id: "imported-limits" })).files).toHaveLength(200);
      const pending = skillImportPendingRpc.output.parse(await listPendingSkillImports());
      expect(pending.pending).toEqual([{ jobId: job.jobId, seq: expect.any(Number), skills: [{ id: "imported-limits", description: "导入测试", source: "github.com/owner/repo" }] }]);
      const { pluginDataPath } = await import("../server/bot-home");
      expect(JSON.parse(await readFile(join(pluginDataPath(), "library", "pending-imports.json"), "utf8")).pending).toEqual(pending.pending);
      const ack = skillImportAckRpc.input.parse({ jobIds: [job.jobId] });
      expect(skillImportAckRpc.output.parse(await ackPendingSkillImports(ack))).toEqual({ ok: true });
      expect(await ackPendingSkillImports(ack)).toEqual({ ok: true });
      expect(await listPendingSkillImports()).toEqual({ pending: [] });
      expect(getImportSkillsJob({ jobId: "unknown" })).toEqual({ status: "error", error: "Import job not found or expired." });
    });

    it("并发完成任务与确认不会丢失其他待登记记录", async () => {
      const { startImportSkillsJob, getImportSkillsJob, listPendingSkillImports, ackPendingSkillImports } = await import("../server/library");
      mockRepository([entry("SKILL.md"), entry("image.png")]);
      const jobs = Array.from({ length: 3 }, () => startImportSkillsJob({ source: "owner/repo" }));
      await vi.waitFor(() => {
        expect(jobs.map((job) => getImportSkillsJob(job).status)).toEqual(["done", "done", "done"]);
      });
      expect((await listPendingSkillImports()).pending.map((entry) => entry.jobId).sort()).toEqual(jobs.map((job) => job.jobId).sort());
      expect((await listPendingSkillImports()).pending.every((entry) => entry.skipped?.[0]?.files[0] === "image.png")).toBe(true);
      await Promise.all(jobs.slice(0, 2).map(({ jobId }) => ackPendingSkillImports({ jobIds: [jobId] })));
      expect((await listPendingSkillImports()).pending.map((entry) => entry.jobId)).toEqual([jobs[2]!.jobId]);
      await ackPendingSkillImports({ jobIds: [jobs[2]!.jobId] });
    });

    it("待登记文件损坏时保留原文且任务不误报成功，后续队列仍可用", async () => {
      const { startImportSkillsJob, getImportSkillsJob, listPendingSkillImports, ackPendingSkillImports } = await import("../server/library");
      const { pluginDataPath } = await import("../server/bot-home");
      const path = join(pluginDataPath(), "library", "pending-imports.json");
      const previous = await readFile(path, "utf8");
      const broken = "{ broken record";
      await writeFile(path, broken);
      try {
        await expect(listPendingSkillImports()).rejects.toThrow("preserved");
        await expect(ackPendingSkillImports({ jobIds: ["unknown"] })).rejects.toThrow("preserved");
        mockRepository([entry("SKILL.md")]);
        const job = startImportSkillsJob({ source: "owner/repo" });
        await vi.waitFor(() => expect(getImportSkillsJob(job)).toMatchObject({ status: "error", error: expect.stringContaining("preserved") }));
        expect(await readFile(path, "utf8")).toBe(broken);
      } finally { await writeFile(path, previous); }
      expect(await listPendingSkillImports()).toEqual({ pending: [] });
    });

    it("任务失败可轮询错误，完成后十分钟过期", async () => {
      const { startImportSkillsJob, getImportSkillsJob } = await import("../server/library");
      const { skillImportStatusRpc } = await import("../shared/rpc");
      vi.useFakeTimers();
      try {
        const job = startImportSkillsJob({ source: "" });
        await vi.advanceTimersByTimeAsync(0);
        expect(skillImportStatusRpc.output.parse(getImportSkillsJob(job)).status).toBe("error");
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000 - 1);
        expect(getImportSkillsJob(job)).not.toEqual({ status: "error", error: "Import job not found or expired." });
        await vi.advanceTimersByTimeAsync(1);
        expect(getImportSkillsJob(job)).toEqual({ status: "error", error: "Import job not found or expired." });
      } finally { vi.useRealTimers(); }
    });

    it("写入 RPC 按 UTF-8 字节校验，并可保存及读回 1 MiB 文件", async () => {
      const { writeSkill, readSkill } = await import("../server/library");
      const { skillWriteRpc } = await import("../shared/rpc");
      const input = skillWriteRpc.input.parse({ id: "rpc-large", text: "a".repeat(1024 * 1024) });
      skillWriteRpc.output.parse(await writeSkill(input));
      expect((await readSkill({ id: input.id })).text).toBe(input.text);
      expect(skillWriteRpc.input.safeParse({ id: input.id, text: "中".repeat(700_000) }).success).toBe(false);
      expect(skillWriteRpc.input.safeParse({ id: input.id, text: "a".repeat(2 * 1024 * 1024) }).success).toBe(true);
    });

    it("列出超过 100 个文件并在 300 个文件处截断", async () => {
      const { writeSkill, readSkill, librarySkillPath } = await import("../server/library");
      await writeSkill({ id: "listed-limits", text: skillText });
      const dir = librarySkillPath("listed-limits");
      await mkdir(join(dir, "scripts"));
      await Promise.all(Array.from({ length: 149 }, (_, i) => writeFile(join(dir, "scripts", `${i}.txt`), "")));
      expect((await readSkill({ id: "listed-limits" })).files).toHaveLength(150);
      await Promise.all(Array.from({ length: 170 }, (_, i) => writeFile(join(dir, `${i}.txt`), "")));
      expect((await readSkill({ id: "listed-limits" })).files).toHaveLength(300);
    });

    it("允许写入恰好 2 MB 的 SKILL.md，并拒绝超限内容", async () => {
      const { writeSkill, readSkill, MAX_FILE_BYTES } = await import("../server/library");
      const text = "a".repeat(MAX_FILE_BYTES);
      await writeSkill({ id: "write-limits", text });
      expect((await readSkill({ id: "write-limits" })).text).toBe(text);
      await expect(writeSkill({ id: "write-limits", text: text + "a" })).rejects.toThrow("2 MB");
    });

    it("客户端断连后重进技能库能自动认领 pending 导入、并发去重不撤销审核、并支持 201 条分批提交与 ack", async () => {
      const { startImportSkillsJob, getImportSkillsJob, listPendingSkillImports, ackPendingSkillImports } = await import("../server/library");
      const { applyPendingSkillImportBatch, reconcilePendingSkillImports } = await import("../client/library/import-job");
      const { skillImportAckRpc } = await import("../shared/rpc");
      const { EMPTY_LIBRARY } = await import("../shared/bot");
      let releaseDownload!: () => void;
      const downloadGate = new Promise<void>((resolve) => { releaseDownload = resolve; });
      mockRepository(
        [entry("reconcile-skill/SKILL.md"), entry("reconcile-skill/logo.png")],
        async (path) => {
          await downloadGate;
          return new Response(path.endsWith("SKILL.md") ? "---\nname: reconcile-skill\ndescription: synced\n---\n" : "bin");
        },
      );
      const { jobId } = startImportSkillsJob({ source: "acme/reconcile-repo" });

      // 1) 任务仍在运行中时重进技能库：首次查询 pending 为空但 hasRunning=true，提示 UI 继续轮询。
      const whileRunning = await reconcilePendingSkillImports({
        listPending: () => listPendingSkillImports(),
        ackPending: (input) => ackPendingSkillImports(skillImportAckRpc.input.parse(input)),
        commitBatch: async () => ({ saved: true, appliedSkills: [], skippedCount: 0 }),
      });
      expect(whileRunning).toEqual({ appliedCount: 0, hasRunning: true, needsRetry: false });

      // 放行下载并等待任务完成。
      releaseDownload();
      for (let i = 0; i < 50 && getImportSkillsJob({ jobId }).status === "running"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(getImportSkillsJob({ jobId }).status).toBe("done");

      // 2) 首次保存失败时不得提前 ack，pending 必须保留。
      let currentLibrary = EMPTY_LIBRARY;
      const failedSave = await reconcilePendingSkillImports({
        listPending: () => listPendingSkillImports(),
        ackPending: (input) => ackPendingSkillImports(skillImportAckRpc.input.parse(input)),
        commitBatch: async () => ({ saved: false, appliedSkills: [], skippedCount: 0 }),
      });
      expect(failedSave).toEqual({ appliedCount: 0, hasRunning: false, needsRetry: true });
      expect((await listPendingSkillImports()).pending).toHaveLength(1);

      // 3) 并发场景：pending 已查回，但提交前另一入口已完成登记并审核了该技能；
      // commitBatch 内基于最新 currentLibrary 原子去重，绝不覆盖 reviewedSha，且正常补 ack。
      const snapshotPending = await listPendingSkillImports();
      const firstApply = applyPendingSkillImportBatch(currentLibrary, snapshotPending.pending);
      currentLibrary = {
        ...firstApply.library,
        skills: firstApply.library.skills.map((s) => ({ ...s, reviewedSha: "sha-verified" })),
      };
      expect(firstApply.skippedCount).toBe(1);
      const concurrentReplay = await reconcilePendingSkillImports({
        listPending: async () => snapshotPending,
        ackPending: (input) => ackPendingSkillImports(skillImportAckRpc.input.parse(input)),
        commitBatch: async (records) => {
          const applied = applyPendingSkillImportBatch(currentLibrary, records);
          currentLibrary = applied.library;
          return { saved: true, appliedSkills: applied.appliedSkills, skippedCount: applied.skippedCount };
        },
      });
      expect(concurrentReplay).toEqual({ appliedCount: 0, hasRunning: false, needsRetry: false });
      expect(currentLibrary.skills[0]?.reviewedSha).toBe("sha-verified");
      expect((await listPendingSkillImports()).pending).toEqual([]);

      // 4) 从磁盘旧格式（无 seq）的 201 条 pending-imports.json 开始：
      // 首次读取由服务端在串行队列中自动分配稳定 seq 并原子持久化；
      // B 全部消费推进水位线后用户审核 skill-0，随后 A 持旧快照恢复 + 前台 done 携带 seq 迟到，均被水位线拒绝，reviewedSha 完整保留。
      const { pluginDataPath } = await import("../server/bot-home");
      const pendingFile = join(pluginDataPath(), "library", "pending-imports.json");
      const legacyBacklog = Array.from({ length: 201 }, (_, i) => ({
        jobId: `legacy-job-${i}`,
        skills: [{ id: `skill-${i}`, description: "", source: "acme/repo" }],
      }));
      await writeFile(pendingFile, JSON.stringify({ pending: legacyBacklog }), "utf8");

      const migratedA = await listPendingSkillImports();
      expect(migratedA.pending).toHaveLength(201);
      expect(migratedA.pending[0]?.seq).toBe(1);
      expect(migratedA.pending[200]?.seq).toBe(201);
      const persistedAfterMigration = JSON.parse(await readFile(pendingFile, "utf8")) as { lastSeq: number; pending: { seq?: number }[] };
      expect(persistedAfterMigration.lastSeq).toBe(201);
      expect(persistedAfterMigration.pending[0]?.seq).toBe(1);

      const clientB = await reconcilePendingSkillImports({
        listPending: () => listPendingSkillImports(),
        ackPending: (input) => ackPendingSkillImports(skillImportAckRpc.input.parse(input)),
        commitBatch: async (records) => {
          const applied = applyPendingSkillImportBatch(currentLibrary, records, { advanceWatermark: true });
          currentLibrary = applied.library;
          return { saved: true, appliedSkills: applied.appliedSkills, skippedCount: applied.skippedCount };
        },
      });
      expect(clientB).toEqual({ appliedCount: 201, hasRunning: false, needsRetry: false });
      expect(currentLibrary.appliedImportWatermark).toBe(201);
      expect((await listPendingSkillImports()).pending).toEqual([]);
      currentLibrary = {
        ...currentLibrary,
        skills: currentLibrary.skills.map((s) => (s.id === "skill-0" ? { ...s, reviewedSha: "sha-skill-0" } : s)),
      };

      // 客户端 A 持旧快照恢复：所有 seq <= 201 被水位线拒绝。
      const clientA = await reconcilePendingSkillImports({
        listPending: async () => migratedA,
        ackPending: (input) => ackPendingSkillImports(skillImportAckRpc.input.parse(input)),
        commitBatch: async (records) => {
          const applied = applyPendingSkillImportBatch(currentLibrary, records, { advanceWatermark: true });
          currentLibrary = applied.library;
          return { saved: true, appliedSkills: applied.appliedSkills, skippedCount: applied.skippedCount };
        },
      });
      expect(clientA).toEqual({ appliedCount: 0, hasRunning: false, needsRetry: false });
      expect(currentLibrary.skills.find((s) => s.id === "skill-0")?.reviewedSha).toBe("sha-skill-0");

      // 前台迟到的 done 回调携带 seq=1（即使 legacy-job-0 已被 200 条 appliedImportJobIds 淘汰）：仍被水位线拒绝，绝不清空 reviewedSha。
      const lateForeground = applyPendingSkillImportBatch(currentLibrary, [
        { jobId: "legacy-job-0", seq: 1, skills: [{ id: "skill-0", description: "", source: "acme/repo" }] },
      ]);
      expect(lateForeground.appliedSkills).toEqual([]);
      expect(lateForeground.library.skills.find((s) => s.id === "skill-0")?.reviewedSha).toBe("sha-skill-0");

      // 5) 混合格式迁移：磁盘前 100 条无 seq、末条已有 seq=1 且 lastSeq=1；
      // 迁移后保留 seq=1 且按 seq 升序排列，101 个技能全部登记、pending 清空、旧快照重放应用 0 条。
      let mixedLibrary = EMPTY_LIBRARY;
      const mixedBacklog = [
        ...Array.from({ length: 100 }, (_, i) => ({
          jobId: `mixed-legacy-${i}`,
          skills: [{ id: `mixed-skill-${i}`, description: "", source: "acme/repo" }],
        })),
        {
          jobId: "mixed-seq-1",
          seq: 1,
          skills: [{ id: "mixed-skill-100", description: "", source: "acme/repo" }],
        },
      ];
      await writeFile(pendingFile, JSON.stringify({ pending: mixedBacklog, lastSeq: 1 }), "utf8");
      const mixedSnapshot = await listPendingSkillImports();
      expect(mixedSnapshot.pending[0]?.jobId).toBe("mixed-seq-1");
      expect(mixedSnapshot.pending[0]?.seq).toBe(1);
      expect(mixedSnapshot.pending[100]?.seq).toBe(101);
      const mixedRun = await reconcilePendingSkillImports({
        listPending: () => listPendingSkillImports(),
        ackPending: (input) => ackPendingSkillImports(skillImportAckRpc.input.parse(input)),
        commitBatch: async (records) => {
          const applied = applyPendingSkillImportBatch(mixedLibrary, records, { advanceWatermark: true });
          mixedLibrary = applied.library;
          return { saved: true, appliedSkills: applied.appliedSkills, skippedCount: applied.skippedCount };
        },
      });
      expect(mixedRun).toEqual({ appliedCount: 101, hasRunning: false, needsRetry: false });
      expect(mixedLibrary.skills).toHaveLength(101);
      expect(mixedLibrary.skills.some((s) => s.id === "mixed-skill-100")).toBe(true);
      expect((await listPendingSkillImports()).pending).toEqual([]);
      const mixedReplay = await reconcilePendingSkillImports({
        listPending: async () => mixedSnapshot,
        ackPending: (input) => ackPendingSkillImports(skillImportAckRpc.input.parse(input)),
        commitBatch: async (records) => {
          const applied = applyPendingSkillImportBatch(mixedLibrary, records, { advanceWatermark: true });
          mixedLibrary = applied.library;
          return { saved: true, appliedSkills: applied.appliedSkills, skippedCount: applied.skippedCount };
        },
      });
      expect(mixedReplay).toEqual({ appliedCount: 0, hasRunning: false, needsRetry: false });

      // 6) 混合格式同名技能重复导入：先无 seq 的旧来源，再 seq=1 的新来源；最终仅保留 1 条且 source/description 为最新导入。
      let dupLibrary = EMPTY_LIBRARY;
      await writeFile(
        pendingFile,
        JSON.stringify({
          pending: [
            { jobId: "dup-legacy-old", skills: [{ id: "notes", description: "old desc", source: "github.com/acme/old" }] },
            { jobId: "dup-seq-new", seq: 1, skills: [{ id: "notes", description: "new desc", source: "github.com/acme/current" }] },
          ],
          lastSeq: 1,
        }),
        "utf8",
      );
      const dupRun = await reconcilePendingSkillImports({
        listPending: () => listPendingSkillImports(),
        ackPending: (input) => ackPendingSkillImports(skillImportAckRpc.input.parse(input)),
        commitBatch: async (records) => {
          const applied = applyPendingSkillImportBatch(dupLibrary, records, { advanceWatermark: true });
          dupLibrary = applied.library;
          return { saved: true, appliedSkills: applied.appliedSkills, skippedCount: applied.skippedCount };
        },
      });
      expect(dupRun).toEqual({ appliedCount: 1, hasRunning: false, needsRetry: false });
      expect(dupLibrary.skills).toHaveLength(1);
      expect(dupLibrary.skills[0]).toMatchObject({ id: "notes", description: "new desc", source: "github.com/acme/current" });
      expect((await listPendingSkillImports()).pending).toEqual([]);
    });
  });

  it("only gives bots skills whose SKILL.md is what the user reviewed", async () => {
    const { writeSkill, sha256 } = await import("../server/library");
    const { promptContext } = await import("../server/prompt");
    const text = "---\nname: gated\ndescription: G\n---\nBody\n";
    await writeSkill({ id: "gated", text });
    const skill = (reviewedSha: string | null | undefined) => ({ id: "gated", description: "G", source: "", enabled: true, reviewedSha, createdAt: NOW, updatedAt: NOW });
    const names = async (reviewedSha: string | null | undefined) =>
      (await promptContext(bot("gate-bot", { skillIds: ["gated"] }), true, { skills: [skill(reviewedSha)], mcpServers: [] }, false)).skills.map((entry) => entry.name);
    expect(await names(sha256(text))).toEqual(["gated"]);
    expect(await names(undefined)).toEqual(["gated"]);
    expect(await names(null)).toEqual([]);
    expect(await names(sha256("something else"))).toEqual([]);
  });

  it("writes, reads and deletes library skills", async () => {
    const { writeSkill, readSkill, deleteSkill, sha256 } = await import("../server/library");
    const written = "---\nname: notes\ndescription: Keep notes\n---\n\nBody\n";
    expect(await writeSkill({ id: "notes", text: written })).toEqual({ description: "Keep notes", sha: sha256(written) });
    const read = await readSkill({ id: "notes" });
    expect(read.missing).toBe(false);
    expect(read.files).toEqual(["SKILL.md"]);
    await deleteSkill({ id: "notes" });
    expect((await readSkill({ id: "notes" })).missing).toBe(true);
  });

  it("links a bot's skills into its folder and drops links it no longer uses", async () => {
    const { writeSkill, linkBotSkills, librarySkillPath } = await import("../server/library");
    const { botDataPath } = await import("../server/bot-home");
    await writeSkill({ id: "a", text: "---\nname: a\ndescription: A\n---\n" });
    await writeSkill({ id: "b", text: "---\nname: b\ndescription: B\n---\n" });
    const paths = await linkBotSkills("bot-x", ["a", "b"]);
    expect(paths.get("a")).toBe(join(botDataPath("bot-x"), "skills", "a", "SKILL.md"));
    expect(await readlink(join(botDataPath("bot-x"), "skills", "a"))).toBe(librarySkillPath("a"));
    expect(await readFile(paths.get("b")!, "utf8")).toContain("description: B");
    await linkBotSkills("bot-x", ["b"]);
    await expect(readlink(join(botDataPath("bot-x"), "skills", "a"))).rejects.toThrow();
  });

  it("moves skills that lived in a bot's folder into the library", async () => {
    const { migrateBotSkills, readSkill } = await import("../server/library");
    const { botDataPath } = await import("../server/bot-home");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(botDataPath("bot-old"), "skills", "legacy"), { recursive: true });
    await writeFile(join(botDataPath("bot-old"), "skills", "legacy", "SKILL.md"), "---\nname: legacy\ndescription: Old\n---\n");
    await migrateBotSkills();
    expect((await readSkill({ id: "legacy" })).text).toContain("Old");
  });

  it("exports a bot with its skills and redacted servers, and imports it back", async () => {
    const { writeSkill } = await import("../server/library");
    const { exportBot, importBot } = await import("../server/share");
    await writeSkill({ id: "shared", text: "---\nname: shared\ndescription: S\n---\n" });
    const library: Library = {
      skills: [{ id: "shared", description: "S", source: "", enabled: true, createdAt: NOW, updatedAt: NOW }],
      mcpServers: [
        { id: "m1", name: "gh", description: "", enabled: true, config: { type: "http", url: "https://x", headers: { Authorization: "Bearer secret" } }, tools: null, checkedAt: null, checkError: null, createdAt: NOW, updatedAt: NOW },
      ],
    };
    const { json } = await exportBot({ bot: bot("src", { skillIds: ["shared"], mcpServerIds: ["m1"] }), includeMemory: false }, library);
    expect(json).not.toContain("secret");
    const imported = await importBot({ botId: "bot-new", json });
    expect(imported.bot.skillIds).toEqual(["shared"]);
    expect(imported.skills.map((skill) => skill.id)).toEqual(["shared"]);
    expect(imported.mcpServers[0]).toMatchObject({ name: "gh", config: { headers: { Authorization: "<redacted>" } } });
  });

  it("still imports v1 files that kept skills and servers on the bot", async () => {
    const { importBot } = await import("../server/share");
    const v1 = {
      // Exported before the rename.
      format: "paseo-bot",
      version: 1,
      bot: { name: "Old", avatar: { seed: "s" }, provider: "claude", mcpServers: [fetchDraft], skills: [{ name: "Old Skill", description: "d", enabled: true }], routines: [] },
      files: { "skills/Old Skill/SKILL.md": "---\nname: old-skill\n---\n" },
    };
    const imported = await importBot({ botId: "bot-v1", json: JSON.stringify(v1) });
    expect(imported.bot.skillIds).toEqual(["old-skill"]);
    expect(imported.mcpServers.map((server) => server.name)).toEqual(["fetch"]);
  });
});

describe("probeMcpServer", () => {
  const fakeServer = `
    const rl = require("readline").createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      const msg = JSON.parse(line);
      if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } }));
      if (msg.method === "tools/list" && !msg.params.cursor) console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "Echoes\\nsecond line" }], nextCursor: "p2" } }));
      if (msg.method === "tools/list" && msg.params.cursor === "p2") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "add" }] } }));
    });`;

  it("lists a stdio server's tools across pages", async () => {
    const { probeMcpServer } = await import("../server/mcp-probe");
    const result = await probeMcpServer({ config: { type: "stdio", command: process.execPath, args: ["-e", fakeServer], env: {} } });
    expect(result).toEqual({ ok: true, tools: [{ name: "echo", description: "Echoes" }, { name: "add", description: "" }] });
  });

  it("reports a command that can't start or exits, without leaking env values", async () => {
    const { probeMcpServer } = await import("../server/mcp-probe");
    const missing = await probeMcpServer({ config: { type: "stdio", command: "definitely-not-a-command-xyz", args: [], env: {} } });
    expect(missing.ok).toBe(false);
    const exits = await probeMcpServer({ config: { type: "stdio", command: process.execPath, args: ["-e", "console.error('bad key ' + process.env.TOKEN); process.exit(3)"], env: { TOKEN: "sk-12345" } } });
    expect(exits).toMatchObject({ ok: false });
    expect(!exits.ok && exits.error).toContain("code 3");
    expect(!exits.ok && exits.error).not.toContain("sk-12345");
  });

  it("speaks streamable HTTP with a session and event-stream answers", async () => {
    const { probeMcpServer } = await import("../server/mcp-probe");
    const seen: string[] = [];
    const http = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        if (request.method !== "POST") return response.writeHead(200).end();
        seen.push(`${request.headers["mcp-session-id"] ?? "-"} ${request.headers.authorization ?? "-"}`);
        const msg = JSON.parse(body) as { id?: number; method: string };
        if (msg.id === undefined) return response.writeHead(202).end();
        if (msg.method === "initialize") {
          response.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "s1" });
          return response.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
        }
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "search", description: "Find" }] } })}\n\n`);
      });
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const { port } = http.address() as { port: number };
    try {
      const result = await probeMcpServer({ config: { type: "http", url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: "Bearer t" } } });
      expect(result).toEqual({ ok: true, tools: [{ name: "search", description: "Find" }] });
      expect(seen).toEqual(["- Bearer t", "s1 Bearer t", "s1 Bearer t"]);
    } finally {
      http.close();
    }
  });
});

describe("MCP servers on this computer", () => {
  it("reads Claude Code's and Cursor's servers and skips what isn't there", async () => {
    const { mkdtemp, mkdir, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const home = await mkdtemp(join(tmpdir(), "paseo-bots-home-"));
    const previous = process.env.HOME;
    process.env.HOME = home;
    try {
      await writeFile(join(home, ".claude.json"), JSON.stringify({ projects: { "/x": { mcpServers: { local: { command: "a" } } } }, mcpServers: { fetch: { command: "uvx", args: ["mcp-server-fetch"] } } }));
      await mkdir(join(home, ".cursor"));
      await writeFile(join(home, ".cursor", "mcp.json"), "{ not json");
      const { mcpSources } = await import("../server/mcp-sources");
      const { sources } = await mcpSources();
      expect(sources.map((source) => [source.label, source.count])).toEqual([["Claude Code", 1]]);
      expect(parseMcpJson(sources[0]!.json).map((server) => server.name)).toEqual(["fetch"]);
    } finally {
      process.env.HOME = previous;
      await rm(home, { recursive: true, force: true });
    }
  });
});
