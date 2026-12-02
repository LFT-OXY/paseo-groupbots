import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { botLimits, botMcpServers, botSkills, estimateTokens, utf8Bytes, type Bot } from "../../shared/bot";
import { teamOf } from "../../shared/groups";
import { describeSchedule } from "../../shared/routines";
import { systemPromptRpc } from "../../shared/rpc";
import { relativeTime } from "../../shared/time";
import { useBotChats, useBotHost } from "../data";
import { MONO_FONT, MONO_PROPS } from "../native";
import { code, codeLine, ui } from "../typography";
import { useAppsCatalog, useAppsStatus } from "../library/apps";
import type { PanelProps } from "./BotPanel";
import { CardNote, DrillRow, SectionMeta } from "./controls";
import { useI18n } from "../i18n";

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

// ---------------------------------------------------------------- overview

function size(text: string): string {
  return `${(utf8Bytes(text) / 1000).toFixed(1)} KB · ≈${estimateTokens(text).toLocaleString()} tokens`;
}

/** "Chief of Staff of Ops", "On Ops, led by Scout" or "No team". */
function teamLine(bot: Bot, groups: PanelProps["groups"]): string {
  const group = teamOf(bot.id, groups);
  if (!group) return "No team. Put it on one from the Team map.";
  if (group.leadId === bot.id) return `Chief of Staff of ${group.name}`;
  return `On ${group.name}`;
}

export function OverviewSection({ colors, bot, library, groups, localHost, onSetup }: PanelProps) {
  const { bi } = useI18n();
  const host = useBotHost(bot.hostId, localHost);
  const compose = useRpc(systemPromptRpc);
  const promptBot = useDebounced(bot, 600);
  const prompt = useQuery({
    // The server reads skills and teams from the saved settings, so changes there recompose too.
    queryKey: ["paseo-bots", "prompt", JSON.stringify(promptBot), host.isLocal, JSON.stringify(library.skills), JSON.stringify(groups)],
    queryFn: () => compose({ bot: promptBot, local: host.isLocal }),
    // Keep the previous composition while edits recompose it, so the card doesn't jump.
    placeholderData: (previous) => previous,
  });
  const [sheet, setSheet] = useState<"summary" | "prompt" | null>(null);

  const appsStatus = useAppsStatus();
  const appNames = new Map((useAppsCatalog(appsStatus.data?.configured ?? false).data?.apps ?? []).map((app) => [app.slug, app.name]));
  const tools = [
    ...botMcpServers(bot, library).map((server) => server.name),
    ...botSkills(bot, library).map((skill) => `${skill.id} (skill)`),
    ...(appsStatus.data?.configured && host.isLocal ? bot.apps.map((slug) => `${appNames.get(slug) ?? slug} (app)`) : []),
  ];
  const sections = prompt.data?.sections ?? [];

  return (
    <>
      <SettingsSection title={bi("Setup", "初始化")}>
        <SettingsCard>
          <SettingsAction label={bi("Set up with the bot", "与 Bot 对话初始化")} hint={bi("Starts a chat where the bot interviews you and proposes its own instructions and memory", "发起一段引导对话，由 Bot 询问你的偏好并生成常驻指令与初始记忆")} actionLabel={bi("Start", "开始")} onPress={onSetup} />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={bi("About this bot", "关于此 Bot")}>
        <SettingsCard>
          <DrillRow colors={colors} label={bi("Summary", "能力摘要")} hint={bi("What it does, reaches and won't do", "职责、可用工具与限制边界")} onPress={() => setSheet("summary")} />
          <DrillRow colors={colors} label={bi("System prompt", "系统提示词")} hint={prompt.data ? size(prompt.data.systemPrompt) : prompt.isError ? bi("Unable to compose the prompt", "无法生成系统提示词") : bi("Loading...", "加载中...")} onPress={() => setSheet("prompt")} />
        </SettingsCard>
      </SettingsSection>
      {sheet === "summary" ? (
        <Modal title={bi("Summary", "能力摘要")} open onOpenChange={(next) => !next && setSheet(null)}>
          <Modal.Content>
            <SettingsCard>
              <SettingsRow label={bi("Does", "职责")} hint={bot.title || bot.description || bi("No title yet. Add one under Identity.", "尚未填写头衔，可在「身份与外观」中添加。")} />
              <SettingsRow label={bi("Team", "所属团队")} hint={teamLine(bot, groups)} />
              <SettingsRow label={bi("Can reach", "可用能力")} hint={tools.length ? tools.join(", ") : bi("Only its provider's built-in tools and Paseo's tools", "仅可使用模型自带工具与 Paseo 内置工具")} />
              <SettingsRow label={bi("Runs", "运行方式")} hint={bot.routines.length ? bot.routines.map((routine) => `${routine.name}: ${describeSchedule(routine.schedule)}${routine.enabled ? "" : bi(" (paused)", "（已暂停）")}`).join("\n") : bi("Only when you message it", "仅在你发消息时响应")} />
              <SettingsRow label={bi("Won't", "限制")} hint={botLimits(bot, { local: host.isLocal, appsConfigured: !!appsStatus.data?.configured }).join("\n")} />
            </SettingsCard>
          </Modal.Content>
        </Modal>
      ) : null}
      {sheet === "prompt" ? (
        <Modal title={bi("System prompt", "系统提示词")} open onOpenChange={(next) => !next && setSheet(null)}>
          <Modal.Content>
            <Text style={{ fontSize: ui(14), color: colors.foregroundMuted }}>{bi("Sent with every new chat", "每次新会话都会附带以下内容")}{prompt.data ? `: ${size(prompt.data.systemPrompt)}` : "."}</Text>
            {sections.length === 0 ? <CardNote colors={colors} text={prompt.isError ? bi("Unable to compose the prompt", "无法生成系统提示词") : bi("Loading...", "加载中...")} loading={!prompt.isError} /> : null}
            {sections.map((section) => (
              <View key={section.title} style={{ gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                  <Text style={{ fontSize: ui(14), color: colors.foreground }}>{section.title}</Text>
                  <SectionMeta colors={colors} text={size(section.text)} />
                </View>
                <View style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
                  <Text selectable {...MONO_PROPS} style={{ fontFamily: MONO_FONT, fontSize: code(), lineHeight: codeLine(), color: colors.foreground }}>
                    {section.text}
                  </Text>
                </View>
              </View>
            ))}
          </Modal.Content>
        </Modal>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- history

function summarize(before: Bot, after: Bot): string {
  const labels: [keyof Bot, string][] = [
    ["name", "name"],
    ["title", "title"],
    ["description", "blurb"],
    ["avatar", "avatar"],
    ["soul", "standing instructions"],
    ["skillIds", "skills"],
    ["routines", "routines"],
    ["playbooks", "playbooks"],
    ["mcpServerIds", "MCP servers"],
    ["apps", "connected apps"],
    ["alwaysAllow", "always-allowed tools"],
    ["contactBots", "contact with other bots"],
    ["cwd", "folder"],
    ["hostId", "host"],
    ["provider", "provider"],
    ["model", "model"],
    ["modeId", "mode"],
    ["thinkingOptionId", "thinking"],
  ];
  const changed = labels.filter(([key]) => JSON.stringify(before[key]) !== JSON.stringify(after[key])).map(([, label]) => label);
  return changed.length ? `Changed since: ${changed.join(", ")}` : "Same as now";
}

export function HistorySection({ colors, bot, history, onRestore }: PanelProps) {
  const { bi } = useI18n();
  const mine = history.filter((entry) => entry.botId === bot.id).reverse();
  return (
    <SettingsSection title={bi("Earlier versions", "历史版本")} info={bi("Each burst of edits is kept so you can undo it. Restoring keeps the current version here too.", "每次编辑都会自动保留快照，随时可恢复；恢复时也会保留当前版本。")}>
      <SettingsCard>
        {mine.length === 0 ? <CardNote colors={colors} text={bi("No earlier versions yet", "暂无历史版本")} /> : null}
        {mine.map((entry) => (
          <SettingsAction key={entry.at} label={bi("Version from {time}", "{time} 的版本", { time: relativeTime(entry.at) })} hint={summarize(entry.snapshot, bot)} actionLabel={bi("Restore", "恢复")} onPress={() => onRestore(entry.snapshot)} />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

// ---------------------------------------------------------------- usage

export function UsageSection({ bot, localHost }: PanelProps) {
  const { bi } = useI18n();
  const host = useBotHost(bot.hostId, localHost);
  const chats = useBotChats(host, bot.id);
  const list = chats.data ?? [];
  const sum = (pick: (usage: NonNullable<(typeof list)[number]["lastUsage"]>) => number | undefined) =>
    list.reduce((total, chat) => total + (chat.lastUsage ? (pick(chat.lastUsage) ?? 0) : 0), 0);
  const input = sum((usage) => usage.inputTokens);
  const output = sum((usage) => usage.outputTokens);
  const cost = sum((usage) => usage.totalCostUsd);
  const working = list.filter((chat) => chat.status === "running").length;
  const loading = chats.isLoading;
  return (
    <SettingsSection title={bi("All chats", "全部会话")} info={bi("From each chat's latest turn as reported by the provider. Archived chats aren't counted.", "统计各会话最新一轮由模型服务商上报的数据，不包含已归档会话。")}>
      <SettingsCard>
        <SettingsRow label={bi("Chats", "会话数")} hint={loading ? bi("Loading...", "加载中...") : working ? bi("{total} open, {working} working now", "{total} 个进行中，{working} 个正在响应", { total: list.length, working }) : bi("{total} open", "{total} 个会话", { total: list.length })} />
        <SettingsRow label={bi("Tokens", "Token 用量")} hint={loading ? bi("Loading...", "加载中...") : bi("{input} in · {output} out", "输入 {input} · 输出 {output}", { input: input.toLocaleString(), output: output.toLocaleString() })} />
        <SettingsRow label={bi("Cost", "费用")} hint={loading ? bi("Loading...", "加载中...") : cost > 0 ? `$${cost.toFixed(2)}` : bi("Not reported by this provider", "当前服务商未上报费用")} />
      </SettingsCard>
    </SettingsSection>
  );
}
