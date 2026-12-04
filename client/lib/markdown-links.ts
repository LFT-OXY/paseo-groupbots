export type MarkdownLink =
  | { kind: "external"; url: string }
  | { kind: "local"; path: string }
  | { kind: "blocked" };

export interface MarkdownHostContext {
  /** true 已确认本机，false 已知远程，null 当前安装宿主但设备归属未知。 */
  isLocal: boolean | null;
  hostId: string;
  rpcHostId: string;
  /** 仅对宿主 ID 匹配的未知设备请求确认；授权不写回上下文。 */
  confirmLocal?: () => Promise<boolean>;
}

export function canOpenMarkdownLocalPath(host: MarkdownHostContext | null | undefined): boolean {
  return host?.isLocal === true && !!host.hostId && host.hostId === host.rpcHostId;
}

const unsafeCharacters = /[\u0000-\u001f\u007f]/;
const absolutePath = /^(?:\/(?!\/)|~\/|[a-z]:[\\/])/i;

/** 仅识别完整路径，不把相对文件名、命令行或网络共享当成本机文件。 */
export function parseMarkdownLocalPath(raw: string, inline = false): string | null {
  const value = raw.trim();
  if (!value || value.length > 4096 || unsafeCharacters.test(value)) return null;
  let path = value;
  if (/^file:/i.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol !== "file:" || (url.hostname && url.hostname !== "localhost") || url.search || url.hash) return null;
      path = decodeURIComponent(url.pathname);
      if (/^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1);
    } catch { return null; }
  } else if (inline && /\s/.test(value)) {
    return null;
  }
  // 行列后缀也可能属于真实文件名，完整交给服务端按存在性消歧。
  if (!absolutePath.test(path) || unsafeCharacters.test(path) || /[<>|"`]/.test(path)) return null;
  // 拒绝编码后的 UNC 路径和 URL 伪装；只允许本地盘与 POSIX/家目录。
  if (path.startsWith("//") || /[\r\n]/.test(path)) return null;
  return path;
}

export function classifyMarkdownLink(raw: string): MarkdownLink {
  const value = raw.trim();
  if (!value || unsafeCharacters.test(value)) return { kind: "blocked" };
  const path = parseMarkdownLocalPath(value);
  if (path) return { kind: "local", path };
  if (!/^(?:https?:\/\/|mailto:)/i.test(value)) return { kind: "blocked" };
  try {
    const url = new URL(value);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname && !url.username && !url.password) {
      return { kind: "external", url: value };
    }
    if (url.protocol === "mailto:" && url.pathname && !/%0[ad]/i.test(value)) return { kind: "external", url: value };
  } catch { /* 不把不完整的流式 URL 交给宿主。 */ }
  return { kind: "blocked" };
}

export type MarkdownMessageKey = `markdown.${"linkBlocked" | "linkOpenFailed" | "localUnavailable" | "localNotFound" | "localOpenFailed" | "copiedPath" | "copiedLink" | "copyFailed"}`;

interface MarkdownLinkActions {
  host: MarkdownHostContext | null;
  openExternal(url: string): Promise<unknown>;
  openLocal(input: { path: string }): Promise<{ ok: boolean; code?: string }>;
  copy(text: string): Promise<void>;
  text(key: MarkdownMessageKey, params?: { reason: string }): string;
  notify(message: string): void;
}

/** 失败时自动复制；复制失败也必须可感知，不能静默吞掉异常。 */
export async function activateMarkdownLink(link: MarkdownLink, actions: MarkdownLinkActions): Promise<void> {
  if (link.kind === "blocked") {
    actions.notify(actions.text("markdown.linkBlocked"));
    return;
  }
  const fallback = async (reason: string, value: string) => {
    try {
      await actions.copy(value);
      actions.notify(actions.text(link.kind === "local" ? "markdown.copiedPath" : "markdown.copiedLink", { reason }));
    } catch {
      actions.notify(actions.text("markdown.copyFailed", { reason }));
    }
  };
  if (link.kind === "external") {
    try { await actions.openExternal(link.url); }
    catch { await fallback(actions.text("markdown.linkOpenFailed"), link.url); }
    return;
  }
  const host = actions.host;
  let authorized = canOpenMarkdownLocalPath(host);
  if (!authorized && host?.isLocal === null && !!host.hostId && host.hostId === host.rpcHostId && host.confirmLocal) {
    try {
      // 只授权此次操作；不把一次确认提升成全局本机标记。
      if (await host.confirmLocal() !== true) return;
      authorized = true;
    } catch {
      actions.notify(actions.text("markdown.localUnavailable"));
      return;
    }
  }
  if (!authorized) {
    await fallback(actions.text("markdown.localUnavailable"), link.path);
    return;
  }
  try {
    const result = await actions.openLocal({ path: link.path });
    if (!result.ok) {
      await fallback(actions.text(result.code === "not_found" ? "markdown.localNotFound" : "markdown.localOpenFailed"), link.path);
    }
  } catch { await fallback(actions.text("markdown.localOpenFailed"), link.path); }
}
