import type { RpcOutput } from "@getpaseo/plugin";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { openLocalPathRpc } from "../shared/rpc";

export type OpenLocalPathResult = Required<RpcOutput<typeof openLocalPathRpc>>;

export interface OpenLocalPathDependencies {
  launcher?: (command: string, args: string[]) => Promise<unknown>;
  platform?: NodeJS.Platform;
  existsSync?: (path: string) => boolean;
  homedir?: () => string;
}

const execute = promisify(execFile);

function launch(command: string, args: string[]): Promise<unknown> {
  return execute(command, args, { shell: false });
}

/** 校验本机路径后直接启动系统程序，不经 shell 解释路径内容。 */
export async function openLocalPath(rawPath: string, deps: OpenLocalPathDependencies = {}): Promise<OpenLocalPathResult> {
  const platform = deps.platform ?? process.platform;
  const paths = platform === "win32" ? win32 : posix;
  let resolvedPath = rawPath.trim();
  try {
    if (/^file:/i.test(resolvedPath)) resolvedPath = fileURLToPath(resolvedPath, { windows: platform === "win32" });
    else if (resolvedPath.startsWith("~/")) resolvedPath = paths.join((deps.homedir ?? homedir)(), resolvedPath.slice(2));
  } catch {
    return { ok: false, resolvedPath: null, code: "invalid_path", error: "无效的本地文件路径" };
  }
  if (!resolvedPath || resolvedPath.includes("\0") || !paths.isAbsolute(resolvedPath)) {
    return { ok: false, resolvedPath: null, code: "invalid_path", error: "无效的本地文件路径" };
  }

  const exists = deps.existsSync ?? existsSync;
  if (!exists(resolvedPath)) {
    // 冒号也可能属于文件名，只有原路径不存在且去掉行列号后存在才剥离。
    const withoutLocation = resolvedPath.replace(/:\d+(?::\d+)?$/, "");
    if (withoutLocation === resolvedPath || !exists(withoutLocation)) {
      return { ok: false, resolvedPath, code: "not_found", error: "本地文件不存在或已被移动" };
    }
    resolvedPath = withoutLocation;
  }

  const command = platform === "darwin" ? "open" : platform === "win32" ? "explorer" : "xdg-open";
  try {
    await (deps.launcher ?? launch)(command, [resolvedPath]);
    return { ok: true, resolvedPath, code: "ok", error: null };
  } catch (error) {
    return { ok: false, resolvedPath, code: "open_failed", error: error instanceof Error ? error.message : "无法打开本地文件" };
  }
}
