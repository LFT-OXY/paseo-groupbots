import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalPath } from "../server/open-local-path";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

const temporaryDirectories: string[] = [];

function dependencies(existing: string[], platform: NodeJS.Platform = "darwin") {
  return {
    platform,
    homedir: () => platform === "win32" ? "C:\\Users\\oxy" : "/Users/oxy",
    existsSync: vi.fn((path: string) => existing.includes(path)),
    launcher: vi.fn(async (_command: string, _args: string[]) => {}),
  };
}

beforeEach(() => {
  execFile.mockReset();
  execFile.mockImplementation((_command: string, _args: string[], _options: unknown, callback: (error: Error | null) => void) => callback(null));
});

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("openLocalPath", () => {
  it.each([
    ["/Users/oxy/Documents/code/foo.ts", "/Users/oxy/Documents/code/foo.ts"],
    ["/Users/oxy/Documents/project", "/Users/oxy/Documents/project"],
    ["/Users/oxy/My Files/中文说明.md", "/Users/oxy/My Files/中文说明.md"],
    ["~/Documents/code/foo.ts", "/Users/oxy/Documents/code/foo.ts"],
    ["file:///Users/oxy/My%20Files/%E4%B8%AD%E6%96%87%23%25.md", "/Users/oxy/My Files/中文#%.md"],
    ["  /Users/oxy/Documents/code/foo.ts  ", "/Users/oxy/Documents/code/foo.ts"],
  ])("opens the resolved path for %s", async (rawPath, resolvedPath) => {
    const deps = dependencies([resolvedPath]);
    await expect(openLocalPath(rawPath, deps)).resolves.toEqual({ ok: true, resolvedPath, code: "ok", error: null });
    expect(deps.launcher).toHaveBeenCalledExactlyOnceWith("open", [resolvedPath]);
  });

  it.each([":42", ":42:8"])("strips an existing file's line location %s", async (suffix) => {
    const path = "/Users/oxy/Documents/code/foo.ts";
    const deps = dependencies([path]);
    await expect(openLocalPath(path + suffix, deps)).resolves.toEqual({ ok: true, resolvedPath: path, code: "ok", error: null });
    expect(deps.existsSync.mock.calls).toEqual([[path + suffix], [path]]);
    expect(deps.launcher).toHaveBeenCalledExactlyOnceWith("open", [path]);
  });

  it("decodes a file URL before stripping a line and column", async () => {
    const path = "/Users/oxy/My Files/foo.ts";
    const deps = dependencies([path]);
    await expect(openLocalPath("file:///Users/oxy/My%20Files/foo.ts:42:8", deps)).resolves.toMatchObject({ ok: true, resolvedPath: path });
  });

  it.each(["/tmp/report:2026", "/tmp/report:42:8", "/tmp/category:report.md"])("prefers the actual colon filename %s", async (path) => {
    const deps = dependencies([path, "/tmp/report"]);
    await expect(openLocalPath(path, deps)).resolves.toMatchObject({ ok: true, resolvedPath: path });
    expect(deps.existsSync).toHaveBeenCalledExactlyOnceWith(path);
    expect(deps.launcher).toHaveBeenCalledExactlyOnceWith("open", [path]);
  });

  it("preserves a colon in the base filename when removing a location", async () => {
    const deps = dependencies(["/tmp/category:report.md"]);
    await expect(openLocalPath("/tmp/category:report.md:42:8", deps)).resolves.toMatchObject({ ok: true, resolvedPath: "/tmp/category:report.md" });
  });

  it.each(["/tmp/missing.md", "/tmp/missing.md:42", "/tmp/missing.md:42:8"])("reports a missing path without claiming to resolve a nonexistent base: %s", async (path) => {
    const deps = dependencies([]);
    await expect(openLocalPath(path, deps)).resolves.toEqual({ ok: false, resolvedPath: path, code: "not_found", error: "本地文件不存在或已被移动" });
    expect(deps.launcher).not.toHaveBeenCalled();
  });

  it.each([
    "", "   ", "foo.ts", "./foo.ts", "../foo.ts", "~", "~another/foo.ts", "C:foo.ts",
    "https://example.com/file", "mailto:user@example.com", "javascript:alert(1)", "-rf",
    "/tmp/bad\0path", "file:///tmp/bad%00path", "file:///tmp/bad%", "file:///tmp/bad%ZZ",
    "file:///tmp/bad%2Fpath", "file://[invalid]/path", "file://remote.example/path",
  ])("rejects an invalid local path %j without launching", async (path) => {
    const deps = dependencies([]);
    await expect(openLocalPath(path, deps)).resolves.toEqual({ ok: false, resolvedPath: null, code: "invalid_path", error: "无效的本地文件路径" });
    expect(deps.existsSync).not.toHaveBeenCalled();
    expect(deps.launcher).not.toHaveBeenCalled();
  });

  it.each([
    ["C:\\Users\\oxy\\Documents\\foo.ts", "C:\\Users\\oxy\\Documents\\foo.ts"],
    ["C:\\Users\\oxy\\Documents\\foo.ts:42:8", "C:\\Users\\oxy\\Documents\\foo.ts"],
    ["C:/Users/oxy/Documents/foo.ts:42", "C:/Users/oxy/Documents/foo.ts"],
    ["C:\\", "C:\\"],
    ["~/Documents/foo.ts", "C:\\Users\\oxy\\Documents\\foo.ts"],
    ["file:///C:/Users/oxy/My%20Files/foo.ts", "C:\\Users\\oxy\\My Files\\foo.ts"],
    ["\\\\server\\share\\foo.ts:42", "\\\\server\\share\\foo.ts"],
  ])("preserves Windows roots when resolving %s", async (rawPath, resolvedPath) => {
    const deps = dependencies([resolvedPath], "win32");
    await expect(openLocalPath(rawPath, deps)).resolves.toEqual({ ok: true, resolvedPath, code: "ok", error: null });
    expect(deps.launcher).toHaveBeenCalledExactlyOnceWith("explorer", [resolvedPath]);
  });

  it("rejects Windows drive-relative paths", async () => {
    const deps = dependencies([], "win32");
    await expect(openLocalPath("C:foo.ts", deps)).resolves.toMatchObject({ code: "invalid_path", error: "无效的本地文件路径" });
    expect(deps.launcher).not.toHaveBeenCalled();
  });

  it.each([
    ["darwin", "open"], ["linux", "xdg-open"], ["win32", "explorer"],
  ] as const)("selects the system opener on %s", async (platform, command) => {
    const path = platform === "win32" ? "C:\\work\\foo.ts" : "/tmp/foo.ts";
    const deps = dependencies([path], platform);
    await expect(openLocalPath(path, deps)).resolves.toMatchObject({ ok: true });
    expect(deps.launcher).toHaveBeenCalledExactlyOnceWith(command, [path]);
  });

  it.each([
    "/tmp/a; touch injected", "/tmp/$(touch injected)", "/tmp/`touch injected`",
    "/tmp/a & echo injected | cat", "/tmp/a\" ' b", "/tmp/a\ninjected",
  ])("passes shell characters only as a literal execFile argument: %j", async (path) => {
    const deps = dependencies([path]);
    await expect(openLocalPath(path, { platform: deps.platform, existsSync: deps.existsSync })).resolves.toEqual({ ok: true, resolvedPath: path, code: "ok", error: null });
    expect(execFile).toHaveBeenCalledExactlyOnceWith("open", [path], { shell: false }, expect.any(Function));
  });

  it("returns open_failed when the injected launcher rejects", async () => {
    const path = "/tmp/foo.ts";
    const deps = dependencies([path]);
    deps.launcher.mockRejectedValueOnce(new Error("启动失败"));
    await expect(openLocalPath(path, deps)).resolves.toEqual({ ok: false, resolvedPath: path, code: "open_failed", error: "启动失败" });
  });

  it("returns open_failed when the launcher throws synchronously", async () => {
    const path = "/tmp/foo.ts";
    const deps = dependencies([path]);
    deps.launcher.mockImplementationOnce(() => { throw new Error("启动失败"); });
    await expect(openLocalPath(path, deps)).resolves.toMatchObject({ ok: false, resolvedPath: path, code: "open_failed", error: "启动失败" });
  });

  it("returns a stable fallback for a non-Error launcher rejection", async () => {
    const deps = dependencies(["/tmp/foo.ts"]);
    deps.launcher.mockRejectedValueOnce(null);
    await expect(openLocalPath("/tmp/foo.ts", deps)).resolves.toMatchObject({ ok: false, code: "open_failed", error: "无法打开本地文件" });
  });

  it("propagates an execFile callback failure as open_failed", async () => {
    execFile.mockImplementationOnce((_command: string, _args: string[], _options: unknown, callback: (error: Error) => void) => callback(new Error("系统打开失败")));
    await expect(openLocalPath("/tmp/foo.ts", { platform: "darwin", existsSync: () => true })).resolves.toEqual({ ok: false, resolvedPath: "/tmp/foo.ts", code: "open_failed", error: "系统打开失败" });
  });

  it("uses the real filesystem for existing files, directories and missing files", async () => {
    const directory = mkdtempSync(join(tmpdir(), "paseo-open-local-path-"));
    temporaryDirectories.push(directory);
    const file = join(directory, "中文 notes.md");
    const folder = join(directory, "folder");
    writeFileSync(file, "content");
    mkdirSync(folder);
    const launcher = vi.fn(async (_command: string, _args: string[]) => {});
    for (const path of [file, folder]) {
      await expect(openLocalPath(pathToFileURL(path).href, { launcher })).resolves.toEqual({ ok: true, resolvedPath: path, code: "ok", error: null });
    }
    await expect(openLocalPath(`${file}:42:8`, { launcher })).resolves.toMatchObject({ ok: true, resolvedPath: file });
    await expect(openLocalPath(join(directory, "missing.md"), { launcher })).resolves.toMatchObject({ ok: false, code: "not_found", error: "本地文件不存在或已被移动" });
    expect(launcher).toHaveBeenCalledTimes(3);
  });

  it("uses the actual home directory when expanding ~/", async () => {
    const launcher = vi.fn(async (_command: string, _args: string[]) => {});
    await expect(openLocalPath("~/", { launcher })).resolves.toEqual({ ok: true, resolvedPath: join(homedir(), ""), code: "ok", error: null });
  });
});
