import { getPaseoClient, usePaseo, useHosts } from "@getpaseo/plugin/client";
import type { PaseoAgent, PaseoApi } from "./paseo";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useBotSettings } from "./useBotSettings";
import { assertChatNotDeleted, latestDeletedChatKeys, syncLatestDeletedChatKeys, DELETED_CHAT_KEYS_QUERY_KEY, type DeletedChatKeys } from "./lib/delete-chat";
import { isChatDeleted } from "../shared/chat";
import { extractProviderEntries, type ProviderSnapshotLike } from "../shared/bot";
import { paseoToolsState, type PaseoToolsConfig } from "../shared/paseo-tools";
import { listArchivedBotChats, listBotChats, listChatDelegations, type BotChat } from "./chat-directory";
import { observeChatActivity } from "./chat-activity";

export interface LocalHost {
  id: string;
  label: string;
}

export interface BotHost {
  api: PaseoApi | null;
  /** Stable key for queries; the local host uses its own id. */
  key: string;
  label: string;
  isLocal: boolean;
  online: boolean;
}

type HostSummaries = ReturnType<typeof useHosts>;

function resolveHost(hostId: string | null, local: LocalHost, localApi: PaseoApi, hosts: HostSummaries): BotHost {
  if (!hostId || hostId === local.id) {
    return { api: localApi, key: local.id, label: local.label, isLocal: true, online: true };
  }
  const summary = hosts.find((host) => host.serverId === hostId);
  const label = summary?.label ?? "Unknown host";
  if (summary?.status !== "online") return { api: null, key: hostId, label, isLocal: false, online: false };
  try {
    return { api: getPaseoClient(hostId), key: hostId, label, isLocal: false, online: true };
  } catch {
    return { api: null, key: hostId, label, isLocal: false, online: false };
  }
}

/** Resolves the host a bot runs on. `hostId === null` is the host that stores the bots. */
export function useBotHost(hostId: string | null, local: LocalHost): BotHost {
  const localApi = usePaseo();
  const hosts = useHosts();
  const summary = hostId ? hosts.find((host) => host.serverId === hostId) : undefined;
  const status = summary?.status;
  return useMemo(
    () => resolveHost(hostId, local, localApi, hosts),
    // Only the fields that change the result.
    [hostId, local.id, local.label, localApi, summary?.label, status],
  );
}

/** The same resolution outside render, e.g. for menu actions. */
export function useHostResolver(local: LocalHost): (hostId: string | null) => BotHost {
  const localApi = usePaseo();
  const hosts = useHosts();
  return (hostId) => resolveHost(hostId, local, localApi, hosts);
}

export function useProviders(host: BotHost) {
  return useQuery({
    queryKey: ["paseo-bots", "providers", host.key],
    enabled: !!host.api,
    staleTime: 60_000,
    queryFn: async () => {
      const snapshot = await host.api!.providers.snapshot();
      type ProviderEntry = (typeof snapshot.entries)[number];
      const entries = extractProviderEntries<ProviderEntry>(snapshot as unknown as ProviderSnapshotLike<ProviderEntry>);
      return entries.filter((entry) => entry.enabled);
    },
  });
}

export function useAgentProfiles(host: BotHost) {
  return useQuery({
    queryKey: ["paseo-bots", "profiles", host.key],
    enabled: !!host.api,
    staleTime: 60_000,
    queryFn: async () => (await host.api!.config.get()).config.agentProfiles ?? [],
  });
}

export function useHostWorkspaces(host: BotHost) {
  return useQuery({
    queryKey: ["paseo-bots", "workspaces", host.key],
    enabled: !!host.api,
    staleTime: 30_000,
    queryFn: async () => {
      const result = await host.api!.workspaces.list();
      return result.entries.map((workspace) => ({
        id: workspace.id,
        label: workspace.title || `${workspace.projectDisplayName} · ${workspace.name}`,
        directory: workspace.workspaceDirectory ?? workspace.projectRootPath,
      }));
    },
  });
}

/** 每次请求完成及渲染时读取最新墓碑，避免在途分页和旧缓存复活删除项。 */
export function useDeletedChatKeys() {
  const { latest } = useBotSettings();
  const queryClient = useQueryClient();
  const keys = latest.current.status === "ready" ? latest.current.values.ui?.deletedChatKeys : undefined;
  syncLatestDeletedChatKeys(keys);
  useEffect(() => {
    if (!keys || !queryClient.setQueryData) return;
    queryClient.setQueryData<readonly string[]>(DELETED_CHAT_KEYS_QUERY_KEY, (previous) => [...new Set([...previous ?? [], ...keys])]);
  }, [queryClient, keys]);
  return () => latestDeletedChatKeys([
    ...(latest.current.status === "ready" ? latest.current.values.ui?.deletedChatKeys ?? [] : []),
    ...queryClient.getQueryData?.<readonly string[]>(DELETED_CHAT_KEYS_QUERY_KEY) ?? [],
  ]);
}

export function useBotChats(host: BotHost, botId: string) {
  const deletedKeys = useDeletedChatKeys();
  return useQuery({
    queryKey: ["paseo-bots", "chats", host.key, botId],
    enabled: !!host.api,
    // The local host pushes agent updates (useChatInvalidation); other hosts are polled.
    refetchInterval: host.isLocal ? false : 15_000,
    queryFn: ({ signal }): Promise<BotChat[]> => listBotChats(host.api!, botId, signal, host.key, deletedKeys),
    select: (chats) => chats.filter((chat) => !isChatDeleted(deletedKeys(), host.key, chat.id)),
  });
}

/** 按需加载某 Bot 的已归档会话；默认 `enabled: false` 避免首屏性能损耗。 */
export function useArchivedBotChats(host: BotHost, botId: string, enabled = false) {
  const deletedKeys = useDeletedChatKeys();
  return useQuery({
    queryKey: ["paseo-bots", "archived-chats", host.key, botId],
    enabled: enabled && !!host.api,
    staleTime: 15_000,
    queryFn: ({ signal }): Promise<BotChat[]> => listArchivedBotChats(host.api!, botId, signal, host.key, deletedKeys),
    select: (chats) => chats.filter((chat) => !isChatDeleted(deletedKeys(), host.key, chat.id)),
  });
}

/** 查询当前父会话派出的关联子会话，随 `useChatInvalidation` 自动刷新。 */
export function useDelegations(host: BotHost, botId: string, chatId: string | null) {
  const deletedKeys = useDeletedChatKeys();
  return useQuery({
    queryKey: ["paseo-bots", "delegations", host.key, botId, chatId ?? ""],
    enabled: !!host.api && !!chatId,
    refetchInterval: host.isLocal ? false : 15_000,
    queryFn: ({ signal }): Promise<PaseoAgent[]> => listChatDelegations(host.api!, botId, chatId!, signal, host.key, deletedKeys),
    select: (chats) => chats.filter((chat) => !isChatDeleted(deletedKeys(), host.key, chat.id)),
  });
}

/** 主动刷新某 Bot 的活跃与已归档会话缓存，规避上游 #7231 状态广播遗漏。 */
export async function invalidateBotChatQueries(
  queryClient: Pick<QueryClient, "invalidateQueries">,
  hostKey: string,
  botId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["paseo-bots", "chats", hostKey, botId] }),
    queryClient.invalidateQueries({ queryKey: ["paseo-bots", "archived-chats", hostKey, botId] }),
    queryClient.invalidateQueries({ queryKey: ["paseo-bots", "delegations", hostKey] }),
  ]);
}

/** 通过官方 SDK `agents.ref(id).reload()` 真·取消归档，校验结果已解除归档后再刷新活跃/归档列表缓存。 */
export async function restoreArchivedAgent(input: {
  api: PaseoApi;
  queryClient: Pick<QueryClient, "invalidateQueries">;
  hostKey: string;
  botId: string;
  chatId: string;
  refreshChat?: () => Promise<unknown> | void;
  deletedChatKeys?: DeletedChatKeys;
}): Promise<void> {
  assertChatNotDeleted(input.hostKey, input.chatId, input.deletedChatKeys);
  const ref = input.api.agents.ref(input.chatId);
  let snapshot = await ref.reload();
  if (!snapshot && typeof ref.refresh === "function") {
    snapshot = await ref.refresh();
  }
  const agent = snapshot?.agent ?? null;
  assertChatNotDeleted(input.hostKey, input.chatId, input.deletedChatKeys);
  if (!agent || agent.archivedAt != null) {
    throw new Error("会话未能成功恢复，请稍后重试或携带上下文继续新聊。");
  }
  await invalidateBotChatQueries(input.queryClient, input.hostKey, input.botId);
  if (input.refreshChat) await input.refreshChat();
}

/** Refetches chat lists shortly after any agent update, so chats routines start show up too. */
export function useChatInvalidation() {
  const paseo = usePaseo();
  const queryClient = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let subscription: { release(): Promise<void> } | null = null;
    const unsubscribe = paseo.agents.subscribe((update) => {
      if (update.kind === "upsert" && !update.agent.archivedAt) {
        observeChatActivity(paseo.agents.ref(update.agent).address.serverId, update.agent);
      }
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void queryClient.invalidateQueries({ queryKey: ["paseo-bots", "chats"] });
        void queryClient.invalidateQueries({ queryKey: ["paseo-bots", "archived-chats"] });
        void queryClient.invalidateQueries({ queryKey: ["paseo-bots", "delegations"] });
      }, 500);
    });
    // The daemon only sends agent updates to sessions that subscribed through a list request.
    void paseo.agents
      .list({ filter: { includeBackground: true }, page: { limit: 1 }, subscribe: {} })
      .then((result) => {
        if (closed) void result.subscription.release();
        else subscription = result.subscription;
      })
      .catch(() => {});
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
      void subscription?.release();
    };
  }, [paseo, queryClient]);
}

/** The host's Paseo-tools settings for a provider, and a way to turn them on. */
export function usePaseoTools(host: BotHost, provider: string) {
  const queryClient = useQueryClient();
  const key = ["paseo-bots", "paseo-tools", host.key];
  const config = useQuery({
    queryKey: key,
    enabled: !!host.api,
    staleTime: 30_000,
    queryFn: async () => (await host.api!.config.get()).config as PaseoToolsConfig,
  });
  const state = config.data ? paseoToolsState(config.data, provider) : null;
  const turnOn = async () => {
    if (!host.api || !state || state.on) return;
    await host.api.config.patch(state.reason === "provider" ? { providers: { [provider]: { paseoTools: { enabled: true } } } } : { mcp: { injectIntoAgents: true } });
    await queryClient.invalidateQueries({ queryKey: key });
  };
  return { state, loading: config.isLoading, turnOn };
}
