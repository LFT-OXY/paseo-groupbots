import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { createPaseoApi } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";
import type { ConnectionState } from "@getpaseo/client";
import type { BotsHost } from "./host";

const execute = promisify(execFile);

/** The public SDK has no plugin startup context. Borrow one when a hook/RPC
 * arrives; until then a server-owned local SDK connection keeps schedules alive
 * without an app. The CLI resolves the selected home and endpoint (including
 * sockets); no plugin IPC or credentials are read from private runtime files. */
export function connectSchedulerHost(host: BotsHost): () => Promise<void> {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let close: (() => Promise<void>) | null = null;
  let connecting: Promise<void> | null = null;
  const release = async () => {
    const current = close;
    close = null;
    await current?.();
  };
  const detach = host.onAttach(() => {
    // A hook can arrive in the middle of create(). Keep the fallback connection
    // alive until teardown so its already-running request can finish safely.
    if (host.hasPluginApi && timer) clearTimeout(timer);
  });
  const connect = async () => {
    if (stopped || host.hasPluginApi) return;
    try {
      const home = process.env.PASEO_HOME?.trim();
      if (!home) throw new Error("未设置 PASEO_HOME，已拒绝探测默认正式环境。");
      const { stdout } = await execute(process.env.PASEO_CLI?.trim() || "paseo", ["daemon", "status", "--json", "--home", home], { timeout: 15_000, maxBuffer: 256 * 1024 });
      if (stopped || host.hasPluginApi) return;
      const status = JSON.parse(stdout) as { listen?: string; connectedDaemon?: string };
      if (!status.listen || status.connectedDaemon !== "reachable") throw new Error("The local Paseo daemon is not reachable.");
      const client = createHostClient(status.listen, { clientId: "paseo-bots-scheduler", connectTimeoutMs: 10_000, reconnect: { enabled: true } });
      const api = createPaseoApi(client);
      close = async () => { await api.dispose(); await client.close(); };
      await client.connect();
      if (stopped || host.hasPluginApi) { await release(); return; }
      host.attach(api, true);
    } catch (error) {
      await release().catch(() => {});
      if (stopped || host.hasPluginApi) return;
      host.bootstrapError = `Unattended scheduler connection failed: ${error instanceof Error ? error.message : String(error)}`;
      timer = setTimeout(start, 30_000);
      timer.unref?.();
    }
  };
  const start = () => { connecting = connect(); };
  timer = setTimeout(start, 1_000);
  timer.unref?.();
  return async () => {
    stopped = true;
    detach();
    if (timer) clearTimeout(timer);
    await release().catch(() => {});
    await connecting;
  };
}

export interface ForkContext {
  attachment: { type: "text"; mimeType: "text/plain"; text: string; contextKind?: string; title?: string | null } | null;
  itemCount: number;
  error: string | null;
}
export interface SessionDaemon {
  setAgentModel(agentId: string, modelId: string | null): Promise<void>;
  setAgentThinkingOption(agentId: string, thinkingOptionId: string | null): Promise<{ message: string } | null>;
  buildAgentForkContext(agentId: string): Promise<ForkContext>;
}
export interface LocalDaemonClient extends SessionDaemon {
  connect(): Promise<void>;
  close(): Promise<void>;
  getConnectionState(): ConnectionState;
  getLastServerInfoMessage?(): { serverId: string } | null;
  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void;
}
export interface LocalDaemonBridge {
  client(expectedServerId?: string | null): Promise<SessionDaemon>;
  close(): Promise<void>;
}

export interface LocalDaemonAuth {
  password?: string;
  localCredential?: () => string | undefined | Promise<string | undefined>;
}

/** 判断 listen 端点是否为本机环回或本机 Unix Socket（绝不向非本机端点发送 localCredential）。 */
export function isLocalLoopbackEndpoint(listen: string): boolean {
  const trimmed = listen.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("unix:") || trimmed.startsWith("ws+unix:")) return true;
  const normalized = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const { hostname } = new URL(normalized);
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

/** 按当前 PASEO_HOME 懒连接；断线后仅重建连接，不自动重放写操作。 */
export function createLocalDaemonBridge(deps: {
  status?: (home: string) => Promise<{ listen?: string; serverId?: string }>;
  createClient?: (listen: string, options: LocalDaemonAuth) => LocalDaemonClient;
  readText?: (path: string) => Promise<string | null>;
  localCredential?: (home: string, listen: string) => string | undefined | Promise<string | undefined>;
} = {}): LocalDaemonBridge {
  const status = deps.status ?? (async (home: string) => {
    const { stdout } = await execute(process.env.PASEO_CLI?.trim() || "paseo", ["daemon", "status", "--json", "--home", home], { timeout: 15_000, maxBuffer: 256 * 1024 });
    return JSON.parse(stdout) as { listen?: string; serverId?: string };
  });
  const createClient = deps.createClient ?? ((listen: string, options: LocalDaemonAuth) => createHostClient(listen, {
    clientId: "paseo-bots-session-model", connectTimeoutMs: 10_000, reconnect: { enabled: false }, ...options,
  }));
  const readText = deps.readText ?? (async (path: string) => {
    try { return await readFile(path, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  });
  const readLocalCredential = deps.localCredential ?? (async (home: string, listen: string) => {
    if (!isLocalLoopbackEndpoint(listen)) return undefined;
    const token = (await readText(join(home, "local-credential")))?.trim();
    return token || undefined;
  });
  const target = async (expectedServerId?: string | null) => {
    const home = process.env.PASEO_HOME?.trim();
    if (!home) throw new Error("未设置 PASEO_HOME，已拒绝读取或连接默认正式环境。");
    const savedServerId = (await readText(join(home, "server-id")))?.trim();
    if (expectedServerId && savedServerId !== undefined && savedServerId !== expectedServerId) {
      throw new Error("PASEO_HOME 的 server-id 与当前会话守护进程不一致，已拒绝连接。");
    }
    const password = process.env.PASEO_PASSWORD?.trim();
    return { home, password };
  };
  type Connection = { daemon: LocalDaemonClient; home: string; detach: () => void; closing?: Promise<void> };
  let current: Connection | null = null;
  let connecting: Promise<Connection> | null = null;
  let stopped = false;
  let closing: Promise<void> | null = null;
  const releases = new Set<Promise<void>>();
  const release = (connection: Connection): Promise<void> => {
    if (current === connection) current = null;
    if (connection.closing) return connection.closing;
    connection.detach();
    const work = Promise.resolve().then(() => connection.daemon.close());
    connection.closing = work;
    releases.add(work);
    void work.then(() => releases.delete(work), () => releases.delete(work));
    return work;
  };
  const connect = async (home: string, password: string | undefined, expectedServerId?: string | null): Promise<Connection> => {
    const endpoint = await status(home);
    if (stopped) throw new Error("本机守护进程桥接已关闭。");
    if (!endpoint.listen?.trim()) throw new Error("本机 Paseo 守护进程未提供监听地址。");
    if (expectedServerId && endpoint.serverId && endpoint.serverId !== expectedServerId) {
      throw new Error("守护进程状态 serverId 与当前会话不一致，已拒绝连接。");
    }
    const listen = endpoint.listen.trim();
    const loopback = isLocalLoopbackEndpoint(listen);
    const options: LocalDaemonAuth = {
      ...(password ? { password } : {}),
      // 本机环回/Unix Socket 守卫无条件生效，无论是否注入自定义 localCredential 读取器。
      ...(!password && loopback
        ? { localCredential: () => (isLocalLoopbackEndpoint(listen) ? readLocalCredential(home, listen) : undefined) }
        : {}),
    };
    const connection: Connection = { daemon: createClient(listen, options), home, detach: () => {} };
    current = connection;
    connection.detach = connection.daemon.subscribeConnectionStatus((state) => {
      if (state.status === "disconnected" || state.status === "disposed") void release(connection).catch(() => {});
    });
    try {
      await connection.daemon.connect();
      if (stopped || current !== connection || connection.daemon.getConnectionState().status !== "connected") {
        throw new Error("本机 Paseo 守护进程连接已断开。");
      }
      await verify(connection, expectedServerId);
      return connection;
    } catch (error) {
      await release(connection).catch(() => {});
      const reason = typeof error === "object" && error !== null && "reason" in error ? error.reason : null;
      if (reason === "password_required" || reason === "incorrect_password") {
        throw new Error("本机守护进程认证失败：请设置正确的 PASEO_PASSWORD，或检查本机 localCredential 认证状态。");
      }
      throw error;
    }
  };
  const verify = async (connection: Connection, expectedServerId?: string | null) => {
    if (expectedServerId && connection.daemon.getLastServerInfoMessage?.()?.serverId !== expectedServerId) {
      await release(connection).catch(() => {});
      throw new Error("守护进程握手 serverId 与当前会话不一致，已拒绝连接。");
    }
  };
  return {
    async client(expectedServerId) {
      if (stopped) throw new Error("本机守护进程桥接已关闭。");
      const { home, password } = await target(expectedServerId);
      if (stopped) throw new Error("本机守护进程桥接已关闭。");
      if (connecting) {
        const connection = await connecting;
        await verify(connection, expectedServerId);
        if (connection.home !== home) throw new Error("PASEO_HOME 在连接期间发生变化，请重试。");
        return connection.daemon;
      }
      if (current?.daemon.getConnectionState().status === "connected" && current.home === home) {
        await verify(current, expectedServerId);
        return current.daemon;
      }
      if (current) await release(current);
      if (stopped) throw new Error("本机守护进程桥接已关闭。");
      if (!connecting) connecting = connect(home, password, expectedServerId).finally(() => { connecting = null; });
      const connection = await connecting;
      await verify(connection, expectedServerId);
      return connection.daemon;
    },
    close() {
      if (closing) return closing;
      stopped = true;
      closing = (async () => {
        if (current) await release(current);
        await connecting?.catch(() => {});
        await Promise.all(releases);
      })();
      return closing;
    },
  };
}
