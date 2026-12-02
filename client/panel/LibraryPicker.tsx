import { Icon, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import type { Bot } from "../../shared/bot";
import { mcpServerTested, mcpTarget, setBotUses, type LibraryKind } from "../../shared/library";
import { useOpenLibrary } from "../navigation";
import type { PanelProps } from "./BotPanel";
import { CardNote, PressableRow, RowText, SectionLink, Switch } from "./controls";
import { useI18n } from "../i18n";

interface LibraryPickerProps extends Pick<PanelProps, "colors" | "bot" | "library" | "onPatch"> {
  kind: LibraryKind;
  title: string;
  info: string;
}

/**
 * The library's skills or MCP servers with a switch each for this bot, like
 * OpenMausBot's per-bot Access cards. Items are added and edited on the
 * Skills & Tools page; a row opens its page there.
 */
export function LibraryPicker({ colors, bot, library, onPatch, kind, title, info }: LibraryPickerProps) {
  const { bi } = useI18n();
  const openLibrary = useOpenLibrary();
  const items =
    kind === "skill"
      ? library.skills.map((skill) => ({
          id: skill.id,
          label: skill.id,
          hint: skill.description || skill.source,
          enabled: skill.enabled && skill.reviewedSha !== null,
          offHint: skill.reviewedSha === null ? bi("Needs review in Skills & Tools", "需在「技能与工具」中复核") : bi("Turned off in Skills & Tools", "已在「技能与工具」中关闭"),
        }))
      : library.mcpServers.map((server) => ({
          id: server.id,
          label: server.name,
          hint: server.description || mcpTarget(server.config),
          enabled: server.enabled,
          offHint: mcpServerTested(server) ? bi("Turned off in Skills & Tools", "已在「技能与工具」中关闭") : bi("Needs a test in Skills & Tools", "需在「技能与工具」中测试连接"),
        }));
  const used = kind === "skill" ? bot.skillIds : bot.mcpServerIds;
  const toggle = (id: string, on: boolean) => {
    const next: Bot = setBotUses(bot, kind, id, on);
    onPatch(kind === "skill" ? { skillIds: next.skillIds } : { mcpServerIds: next.mcpServerIds });
  };
  const noun = kind === "skill" ? bi("skills", "技能") : bi("MCP servers", "MCP 服务");

  return (
    <SettingsSection title={title} info={info} trailing={<SectionLink colors={colors} icon="ArrowUpRight" label={bi("Skills & Tools", "技能与工具")} onPress={() => openLibrary()} />}>
      <SettingsCard>
        {items.length === 0 ? <CardNote colors={colors} text={bi("No {noun} in Skills & Tools yet", "「技能与工具」中暂无{noun}", { noun })} /> : null}
        {items.map((item) => (
          <PressableRow key={item.id} colors={colors} accessibilityLabel={bi("Open {label} in Skills & Tools", "在「技能与工具」中打开 {label}", { label: item.label })} onPress={() => openLibrary({ kind, id: item.id })}>
            {({ hovered }) => (
              <>
                <RowText colors={colors} label={item.label} hint={item.enabled ? item.hint : item.offHint} hintLines={2} />
                <Switch colors={colors} label={bi("Use {label}", "启用 {label}", { label: item.label })} value={item.enabled && used.includes(item.id)} disabled={!item.enabled} onValueChange={(on) => toggle(item.id, on)} />
                <Icon name="ChevronRight" size={14} color={hovered ? colors.foreground : colors.foregroundMuted} />
              </>
            )}
          </PressableRow>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
