import type { PluginOpenScreenInput, PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, type SettingsInputHandle } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { EMPTY_LIBRARY, pushHistory, type Bot } from "../shared/bot";
import { mergeRoutineEdits } from "../shared/routine-edit";
import { routineStatusRpc } from "../shared/rpc";
import { AvatarTheme } from "./Avatar";
import { errorText, nativeTokens } from "./native";
import { RoutinesSection } from "./panel/RoutinesSection";
import { MenuProvider } from "./ui/Menu";
import { useBotSettings } from "./useBotSettings";
import { PAGE_STYLE } from "./library/parts";
import { useHostI18nScope, useI18n } from "./i18n";

export function RoutinesScreen(props: PluginScreenProps & { openScreen(input: PluginOpenScreenInput): void }) {
  return <MenuProvider colors={props.theme.colors} compact={props.layout.compact}><AvatarTheme dark={nativeTokens(props.theme.colors).dark}><RoutinesContent {...props} /></AvatarTheme></MenuProvider>;
}

function RoutinesContent({ theme, host, navigation, openScreen, params }: PluginScreenProps & { openScreen(input: PluginOpenScreenInput): void }) {
  useHostI18nScope(host.id);
  const { bi } = useI18n();
  const colors = theme.colors;
  const { settings, commit } = useBotSettings();
  const inspect = useRpc(routineStatusRpc);
  const status = useQuery({ queryKey: ["paseo-bots", "routines"], queryFn: () => inspect({}), refetchInterval: 15_000 });
  const [selected, setSelected] = useState(params.botId ?? "");
  const [query, setQuery] = useState("");
  const searchInput = useRef<SettingsInputHandle>(null);
  const pending = useRef<Promise<boolean>>(Promise.resolve(true));
  useEffect(() => { setSelected(params.botId ?? ""); setQuery(""); }, [params.botId]);
  useEffect(() => { if (searchInput.current && searchInput.current.getText() !== query) searchInput.current.replaceText(query); }, [query]);
  if (settings.status !== "ready") return <SettingsRow label={bi("Routines", "定时任务")} hint={settings.status === "loading" ? bi("Loading routines…", "正在加载定时任务…") : undefined} error={settings.status === "loading" ? undefined : bi("Could not load bot settings.", "无法加载 Bot 设置。")} />;
  const bots = settings.values.bots.filter((bot) => !bot.archived && !bot.hostId);
  const search = query.trim().toLocaleLowerCase();
  const matches = bots.filter((bot) => !search || [bot.name, ...bot.routines.map((routine) => `${routine.name} ${routine.prompt}`)].join(" ").toLocaleLowerCase().includes(search));
  const bot = matches.find((bot) => bot.id === selected) ?? matches[0];
  const routines = bots.flatMap((bot) => bot.routines);
  const routineIds = new Set(routines.map((routine) => routine.id));
  const running = Object.entries(status.data?.routines ?? {}).filter(([id]) => routineIds.has(id)).reduce((sum, [, record]) => sum + record.runs.filter((run) => run.status === "running").length, 0);
  const patch = (patch: Partial<Bot>) => {
    if (!bot) return;
    pending.current = commit((current) => {
      const saved = current.bots.find((entry) => entry.id === bot.id);
      if (!saved) return current;
      const routines = patch.routines ? mergeRoutineEdits(saved.routines, bot.routines, patch.routines) : saved.routines;
      return { ...current, bots: current.bots.map((entry) => entry.id === bot.id ? { ...entry, ...patch, routines, updatedAt: new Date().toISOString() } : entry), history: pushHistory(current.history, saved) };
    });
  };
  return <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={PAGE_STYLE}>
    <SettingsSection title={bi("Bot routines", "Bot 定时任务")} info={bi("Scheduled work and webhooks for every bot on {host}.", "{host} 上所有 Bot 的定时任务与 Webhook。", { host: host.label })}>
      <SettingsCard>
        <SettingsRow label={bi("Overview", "概览")} hint={bi("{total} routines · {enabled} enabled · {running} running", "共 {total} 个任务 · {enabled} 个已启用 · {running} 个运行中", { total: routines.length, enabled: routines.filter((routine) => routine.enabled).length, running })} />
        {status.error || status.data?.error ? <SettingsRow label={bi("Scheduler", "调度器")} error={status.data?.error ?? errorText(status.error)} /> : null}
        <SettingsInput ref={searchInput} label={bi("Find routines", "搜索定时任务")} initialValue={query} onChangeText={setQuery} placeholder={bi("Bot name, routine name or prompt", "Bot 名称、任务名称或提示词")} />
        {matches.length ? <SettingsSelect label="Bot" value={bot?.id ?? ""} options={matches.map((entry) => ({ label: bi("{name} · {count} {unit}", "{name} · {count} 个任务", { name: entry.name, count: entry.routines.length, unit: entry.routines.length === 1 ? "routine" : "routines" }), value: entry.id }))} onValueChange={setSelected} /> : <SettingsRow label={bots.length ? bi("No matches", "无匹配结果") : bi("No bots", "暂无 Bot")} hint={bots.length ? bi("No bots or routines match this search.", "没有匹配的 Bot 或定时任务。") : bi("Create a bot on this host to give it scheduled work.", "在此宿主机创建 Bot 后即可配置定时任务。")} />}
      </SettingsCard>
    </SettingsSection>
    {bot ? <RoutinesSection key={bot.id} colors={colors} bot={bot} localHost={host} history={settings.values.history} library={settings.values.library ?? EMPTY_LIBRARY} groups={settings.values.groups ?? []} onPatch={patch} flush={async () => { if (!await pending.current) throw new Error(bi("Could not save the routine. Try again.", "保存定时任务失败，请重试。")); }} onRestore={() => {}} onSetup={() => {}} onOpenChat={(chatId) => {
      if (settings.values.ui?.openChatsInPaseo && navigation?.openAgent) {
        try {
          navigation.openAgent({ agentId: chatId, serverId: host.id });
          return;
        } catch {
          // 原生视图不可用时安全降级到内嵌聊天页
        }
      }
      openScreen({ screenId: "bot-chat", params: { botId: bot.id, chatId, title: bot.name } });
    }} /> : null}
  </ScrollView>;
}
