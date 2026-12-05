import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { botProblems, type Bot, type BotGroup, type HistoryEntry, type Library } from "../../shared/bot";
import { useBotHost, type LocalHost } from "../data";
import { nativeTokens, useHover } from "../native";
import { ui } from "../typography";
import { AccessSection, ModelSection, PermissionsSection } from "./AgentSections";
import { Alert, SearchField, useCompact } from "./controls";
import { IdentitySection } from "./IdentitySection";
import { MemorySection, PlaybooksSection, SkillsSection, SoulSection } from "./KnowledgeSections";
import { HistorySection, OverviewSection, UsageSection } from "./OverviewSections";
import { RoutinesSection } from "./RoutinesSection";
import { tooltip } from "../ui/Tooltip";
import { bi, useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

export type SectionId = "overview" | "identity" | "soul" | "skills" | "playbooks" | "memory" | "routines" | "access" | "model" | "permissions" | "history" | "usage";

interface SectionEntry {
  id: SectionId;
  label: string;
  labelZh: string;
  icon: string;
  /** Setting names inside the section; search matches and lists them. */
  rows: string[];
  rowsZh: string[];
  keywords: string;
  /** Browsing rather than settings: opens as a modal instead of a page. */
  modal?: boolean;
}

// OpenMausBot's order (bot-settings/sections.ts), minus sections Paseo has no equivalent for,
// grouped like Paseo's settings sidebar.
const GROUPS: { label: string; labelZh: string; sections: SectionEntry[] }[] = [
  {
    label: "Bot",
    labelZh: "Bot",
    sections: [
      { id: "overview", label: "Overview", labelZh: "概览", icon: "LayoutDashboard", rows: ["Set up with the bot", "System prompt"], rowsZh: ["与 Bot 对话初始化", "系统提示词"], keywords: "summary setup prompt preview tokens 概览 初始化 系统提示词" },
      { id: "identity", label: "Identity", labelZh: "身份与外观", icon: "IdCard", rows: ["Avatar", "Colour", "Shape", "Image URL", "Name", "Title", "Blurb", "Voice", "Read replies aloud"], rowsZh: ["头像", "颜色", "形状", "图片链接", "名称", "头衔", "简介", "语音", "自动朗读回复"], keywords: "description picture color face upload generate speech speak tts 头像 名称 简介 语音 朗读" },
      { id: "soul", label: "Soul", labelZh: "常驻指令", icon: "ScrollText", rows: ["Standing instructions"], rowsZh: ["常驻指令"], keywords: "system prompt soul behaviour behavior 常驻指令 人格 提示词" },
    ],
  },
  {
    label: "Knowledge",
    labelZh: "知识库",
    sections: [
      { id: "skills", label: "Skills", labelZh: "技能", icon: "Puzzle", rows: ["Library skills"], rowsZh: ["技能库"], keywords: "skill github SKILL.md library 技能" },
      { id: "playbooks", label: "Playbooks", labelZh: "工作流手册", icon: "BookOpenCheck", rows: ["New playbook", "Trigger words", "Steps"], rowsZh: ["新建手册", "触发词", "步骤"], keywords: "playbook process guidance triggers steps procedure 工作流 手册 触发词" },
      { id: "memory", label: "Memory", labelZh: "长期记忆", icon: "Brain", rows: ["MEMORY.md", "Topic files", "Changes", "Daily log", "New topic file"], rowsZh: ["MEMORY.md", "主题文件", "变更记录", "每日日志", "新建主题文件"], keywords: "memory notes remember undo journal log 记忆 日志" },
    ],
  },
  {
    label: "Automation",
    labelZh: "自动化",
    sections: [{ id: "routines", label: "Routines", labelZh: "定时任务", icon: "CalendarClock", rows: ["New routine", "Cadence", "Run now"], rowsZh: ["新建定时任务", "执行频率", "立即运行"], keywords: "schedule routine daily interval cron automation 定时 任务 计划" }],
  },
  {
    label: "Agent",
    labelZh: "代理配置",
    sections: [
      { id: "access", label: "Access", labelZh: "访问权限", icon: "KeyRound", rows: ["Working folder", "Paseo tools", "MCP servers", "Connected apps", "Always allowed"], rowsZh: ["工作目录", "Paseo 工具", "MCP 服务", "已连接应用", "始终允许"], keywords: "folder directory path mcp tools apps composio gmail slack grants library 目录 工具 应用" },
      { id: "model", label: "Model", labelZh: "模型", icon: "Cpu", rows: ["Host", "Agent profile", "Provider", "Model", "Thinking"], rowsZh: ["宿主机", "代理配置", "服务商", "模型", "思考强度"], keywords: "effort reasoning 模型 宿主 推理" },
      { id: "permissions", label: "Permissions", labelZh: "安全与权限", icon: "Shield", rows: ["Mode", "Contact other bots", "Allowed commands"], rowsZh: ["权限模式", "联系其他 Bot", "白名单命令"], keywords: "approval permissions ask auto bots contact delegate commands allowlist shell 审批 权限 命令" },
    ],
  },
  {
    label: "Activity",
    labelZh: "记录与统计",
    sections: [
      { id: "history", label: "History", labelZh: "修改历史", icon: "History", rows: ["Earlier versions"], rowsZh: ["历史版本"], keywords: "undo restore changes 历史 恢复", modal: true },
      { id: "usage", label: "Usage", labelZh: "用量统计", icon: "ChartNoAxesColumn", rows: ["Chats", "Tokens", "Cost"], rowsZh: ["会话数", "Token", "费用"], keywords: "usage 用量 费用", modal: true },
    ],
  },
];

const SECTIONS = GROUPS.flatMap((group) => group.sections);

export function botSectionTitle(id: string | undefined): string | null {
  const entry = SECTIONS.find((item) => item.id === id && !item.modal);
  return entry ? bi(entry.label, entry.labelZh) : null;
}

export interface PanelProps {
  colors: Colors;
  bot: Bot;
  localHost: LocalHost;
  history: HistoryEntry[];
  /** The shared skills and MCP servers the bot picks from. */
  library: Library;
  groups: readonly BotGroup[];
  onPatch(patch: Partial<Bot>): void;
  /** Saves pending edits now (routines run from the saved bot). */
  flush(): Promise<void>;
  onRestore(snapshot: Bot): void;
  onSetup(): void;
  /** Shows one of the bot's chats (a routine run). */
  onOpenChat(chatId: string): void;
}

interface BotPanelProps extends PanelProps {
  /** Open section (detail view), or null for the section list. */
  section: SectionId | null;
  onSection(section: SectionId | null): void;
  onClose(): void;
  /** The surface's compact layout; falls back to the window width. */
  compact?: boolean;
  /** The home indicator on phones. */
  bottomInset: number;
  hostHeader?: boolean;
  /** 「危险操作」区：归档 / 取消归档。 */
  onToggleArchive?: () => void;
  /** 「危险操作」区：删除 Bot（由主容器负责二次确认与删除）。 */
  onDelete?: () => Promise<void>;
}

/**
 * Bot settings as Paseo's list+detail (docs/design.md §9) in its compact form: a
 * section list, and a pushed detail page whose header carries a back arrow.
 */
export function BotPanel(props: BotPanelProps) {
  const { colors, bot, localHost, section, onSection, onClose, bottomInset } = props;
  const { locale, bi: pick } = useI18n();
  const zh = locale === "zh-CN";
  const compact = useCompact(props.compact);
  const [query, setQuery] = useState("");
  const host = useBotHost(bot.hostId, localHost);
  const problems = botProblems(bot, host.isLocal);
  const open = section ? SECTIONS.find((entry) => entry.id === section && !entry.modal) : undefined;
  const [sheet, setSheet] = useState<SectionEntry | null>(null);
  const choose = (entry: SectionEntry) => (entry.modal ? setSheet(entry) : onSection(entry.id));

  if (open) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
        {props.hostHeader ? null : <PanelHeader colors={colors} compact={compact} title={zh ? open.labelZh : open.label} onBack={() => onSection(null)} onClose={onClose} />}
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingTop: 24, paddingBottom: 32 + bottomInset }}>
          {renderSection(open.id, props)}
        </ScrollView>
      </View>
    );
  }

  const needle = query.trim().toLowerCase();
  const matches = needle
    ? SECTIONS.flatMap((entry) => {
        const displayRows = zh ? entry.rowsZh : entry.rows;
        const rows = displayRows.filter((row, index) => row.toLowerCase().includes(needle) || (entry.rows[index] ?? "").toLowerCase().includes(needle));
        const hit = rows.length > 0 || `${entry.label} ${entry.labelZh} ${entry.keywords}`.toLowerCase().includes(needle);
        return hit ? [{ entry, rows }] : [];
      })
    : [];

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      {props.hostHeader ? null : <PanelHeader colors={colors} compact={compact} title={bot.name || pick("Untitled bot", "未命名 Bot")} onClose={onClose} />}
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 24 + bottomInset }}>
        <View style={{ paddingHorizontal: 8, paddingTop: 8, gap: 8 }}>
          <SearchField colors={colors} value={query} onChangeText={setQuery} placeholder={pick("Search settings", "搜索设置")} />
          {problems.length > 0 ? <Alert colors={colors} variant="warning" title={pick("Needs attention", "需要注意")} description={problems} /> : null}
        </View>
        {needle ? (
          <View style={{ paddingVertical: 8, paddingHorizontal: 8, gap: 2 }}>
            {matches.map(({ entry, rows }) => (
              <SectionRow key={entry.id} colors={colors} compact={compact} entry={entry} label={zh ? entry.labelZh : entry.label} hint={rows.join(", ")} onPress={() => choose(entry)} />
            ))}
            {matches.length === 0 ? (
              <Text style={{ fontSize: ui(14), color: colors.foregroundMuted, textAlign: "center", paddingVertical: 32 }}>{pick('No settings match "{query}"', "未找到匹配「{query}」的设置", { query: query.trim() })}</Text>
            ) : null}
          </View>
        ) : (
          GROUPS.map((group) => (
            <View key={group.label} style={{ paddingVertical: 8, paddingHorizontal: 8, gap: 2 }}>
              <Text style={{ fontSize: ui(14), color: nativeTokens(colors).foregroundExtraMuted, paddingHorizontal: 8, paddingVertical: 4 }}>{zh ? group.labelZh : group.label}</Text>
              {group.sections.map((entry) => (
                <SectionRow key={entry.id} colors={colors} compact={compact} entry={entry} label={zh ? entry.labelZh : entry.label} onPress={() => choose(entry)} />
              ))}
            </View>
          ))
        )}
        {!needle && (props.onToggleArchive || props.onDelete) ? (
          <DangerZone colors={colors} compact={compact} archived={!!bot.archived} onToggleArchive={props.onToggleArchive} onDelete={props.onDelete} />
        ) : null}
      </ScrollView>
      {sheet ? (
        <Modal title={zh ? sheet.labelZh : sheet.label} open onOpenChange={(next) => !next && setSheet(null)}>
          <Modal.Content>{renderSection(sheet.id, props)}</Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}

function renderSection(id: SectionId, props: PanelProps): ReactNode {
  switch (id) {
    case "overview":
      return <OverviewSection {...props} />;
    case "identity":
      return <IdentitySection {...props} />;
    case "soul":
      return <SoulSection {...props} />;
    case "skills":
      return <SkillsSection {...props} />;
    case "playbooks":
      return <PlaybooksSection {...props} />;
    case "memory":
      return <MemorySection {...props} />;
    case "routines":
      return <RoutinesSection {...props} />;
    case "access":
      return <AccessSection {...props} />;
    case "model":
      return <ModelSection {...props} />;
    case "permissions":
      return <PermissionsSection {...props} />;
    case "history":
      return <HistorySection {...props} />;
    case "usage":
      return <UsageSection {...props} />;
  }
}

/**
 * Paseo's settings sidebar item (settings-screen.tsx sidebarStyles.item: 28 min height, 4/8
 * padding, radius 8, 16pt icon, muted 14pt label, surfaceSidebarHover on hover) with a
 * drill-in chevron when the detail replaces the list. Touch-sized (36) on compact.
 */
function SectionRow({ colors, compact, entry, label, hint, onPress }: { colors: Colors; compact: boolean; entry: SectionEntry; label?: string; hint?: string; onPress(): void }) {
  const { hovered, hoverProps } = useHover();
  const display = label ?? entry.label;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={display}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: compact ? 36 : 28,
        paddingVertical: 4,
        paddingHorizontal: 8,
        borderRadius: 8,
        backgroundColor: hovered || pressed ? colors.surface1 : "transparent",
      })}
    >
      <Icon name={entry.icon} size={16} color={hovered ? colors.foreground : colors.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: ui(14), color: hovered ? colors.foreground : colors.foregroundMuted }}>
          {display}
        </Text>
        {hint ? (
          <Text numberOfLines={1} style={{ fontSize: Math.max(11, ui(12)), color: colors.foregroundMuted }}>
            {hint}
          </Text>
        ) : null}
      </View>
      {entry.modal ? null : <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />}
    </Pressable>
  );
}

/** 设置列表最底部的「危险操作」区：归档 / 取消归档与删除 Bot。 */
function DangerZone({ colors, compact, archived, onToggleArchive, onDelete }: { colors: Colors; compact: boolean; archived: boolean; onToggleArchive?: () => void; onDelete?: () => Promise<void> }) {
  const { t } = useI18n();
  const [deleting, setDeleting] = useState(false);
  return (
    <View style={{ marginTop: 8, marginHorizontal: 8, paddingTop: 8, paddingHorizontal: 0, gap: 2, borderTopWidth: 1, borderTopColor: colors.border }}>
      <Text style={{ fontSize: ui(14), color: nativeTokens(colors).foregroundExtraMuted, paddingHorizontal: 8, paddingVertical: 4 }}>{t("panel.dangerZone")}</Text>
      {onToggleArchive ? (
        <DangerRow colors={colors} compact={compact} icon={archived ? "ArchiveRestore" : "Archive"} label={archived ? t("menu.unarchiveBot") : t("menu.archiveBot")} onPress={onToggleArchive} />
      ) : null}
      {onDelete ? (
        <DangerRow
          colors={colors}
          compact={compact}
          icon="Trash2"
          destructive
          disabled={deleting}
          label={deleting ? t("common.deleting") : t("menu.deleteBot")}
          onPress={() => {
            setDeleting(true);
            // 删除成功后面板随 Bot 一起卸载；取消或失败时恢复按钮。
            void onDelete().finally(() => setDeleting(false));
          }}
        />
      ) : null}
    </View>
  );
}

function DangerRow({ colors, compact, icon, label, destructive, disabled, onPress }: { colors: Colors; compact: boolean; icon: string; label: string; destructive?: boolean; disabled?: boolean; onPress(): void }) {
  const { hovered, hoverProps } = useHover();
  const tint = destructive ? colors.statusDanger : hovered ? colors.foreground : colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: compact ? 36 : 28,
        paddingVertical: 4,
        paddingHorizontal: 8,
        borderRadius: 8,
        opacity: disabled ? 0.6 : 1,
        backgroundColor: hovered || pressed ? colors.surface1 : "transparent",
      })}
    >
      <Icon name={icon} size={16} color={tint} />
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: ui(14), color: tint }}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * One header row: the bot name on the list, a back arrow and the section title on a
 * detail page (BackHeader), and the close button. 36 high on desktop, 48 on compact;
 * the title is ScreenTitle (14pt, weight 300 desktop / 400 compact).
 */
function PanelHeader({ colors, compact, title, onBack, onClose }: { colors: Colors; compact: boolean; title: string; onBack?: () => void; onClose(): void }) {
  const { bi: pick } = useI18n();
  return (
    <View
      style={{
        height: compact ? 56 : 36,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: onBack ? 4 : compact ? 16 : 12,
        paddingRight: compact ? 8 : 4,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        backgroundColor: colors.surface0,
      }}
    >
      {onBack ? <HeaderButton colors={colors} compact={compact} icon="ArrowLeft" label={pick("Back to bot settings", "返回 Bot 设置")} iconSize={20} onPress={onBack} /> : null}
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: ui(14), fontWeight: compact ? "400" : "300", color: colors.foreground }}>
        {title}
      </Text>
      <HeaderButton colors={colors} compact={compact} icon="X" label={pick("Close bot settings", "关闭 Bot 设置")} iconSize={18} onPress={onClose} />
    </View>
  );
}

/** Header control: 34 box on desktop, 32 on compact; interactionHighlight on hover and press. */
function HeaderButton({ colors, compact, icon, label, iconSize, onPress }: { colors: Colors; compact: boolean; icon: string; label: string; iconSize: number; onPress(): void }) {
  const { hovered, hoverProps } = useHover();
  const box = compact ? 32 : 34;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...tooltip(label, "bottom")}
      hitSlop={8}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        width: box,
        height: box,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered || pressed ? nativeTokens(colors).interactionHighlight : "transparent",
      })}
    >
      <Icon name={icon} size={iconSize} color={hovered ? colors.foreground : colors.foregroundMuted} />
    </Pressable>
  );
}
