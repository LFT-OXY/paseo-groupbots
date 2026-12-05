import { Icon, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import type { Bot, Library } from "../../shared/bot";
import { mcpServerTested, mcpTarget, setBotUses, type LibraryKind } from "../../shared/library";
import { useOpenLibrary } from "../navigation";
import type { PanelProps } from "./BotPanel";
import { CardNote, PressableRow, RowText, SectionLink, Switch } from "./controls";
import { useI18n } from "../i18n";
import { Pressable, Text, View } from "react-native";
import { MONO_FONT, MONO_PROPS, nativeTokens, useHover, withAlpha } from "../native";
import { ui } from "../typography";

interface LibraryPickerProps extends Pick<PanelProps, "colors" | "bot" | "library" | "onPatch"> {
  kind: LibraryKind;
  title: string;
  info: string;
}

type Bi = ReturnType<typeof useI18n>["bi"];

export interface LibraryItem {
  id: string;
  label: string;
  hint: string;
  enabled: boolean;
  /** 不可用原因：需复核 / 已关闭 / 需测试连接。 */
  offHint: string;
}

/** 资料库里的 Skill 或 MCP，带可用状态和不可用原因（设置面板与新建弹窗共用）。 */
export function libraryItems(kind: LibraryKind, library: Library, bi: Bi): LibraryItem[] {
  return kind === "skill"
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
}

/**
 * The library's skills or MCP servers with a switch each for this bot, like
 * OpenMausBot's per-bot Access cards. Items are added and edited on the
 * Skills & Tools page; a row opens its page there.
 */
export function LibraryPicker({ colors, bot, library, onPatch, kind, title, info }: LibraryPickerProps) {
  const { bi } = useI18n();
  const openLibrary = useOpenLibrary();
  const items = libraryItems(kind, library, bi);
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

/**
 * 受控版本（value + onChange），给新建 Bot 弹窗用：Skill 是两列勾选小卡，MCP 是列表行加开关。
 * 不可用的项照样显示，但置灰并写明原因（文案同上）。
 */
export function LibraryChecklist({ colors, kind, library, value, onChange, columns = 2 }: { colors: PanelProps["colors"]; kind: LibraryKind; library: Library; value: readonly string[]; onChange(next: string[]): void; columns?: 1 | 2 }) {
  const { bi } = useI18n();
  const items = libraryItems(kind, library, bi);
  const toggle = (id: string, on: boolean) => onChange(on ? [...new Set([...value, id])] : value.filter((entry) => entry !== id));
  const noun = kind === "skill" ? bi("skills", "技能") : bi("MCP servers", "MCP 服务");
  if (items.length === 0) return <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{bi("No {noun} in Skills & Tools yet", "「技能与工具」中暂无{noun}", { noun })}</Text>;
  if (kind === "skill") {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {items.map((item) => (
          <View key={item.id} style={{ width: columns === 2 ? "48%" : "100%", flexGrow: 1 }}>
            <SkillCheck colors={colors} item={item} checked={item.enabled && value.includes(item.id)} onToggle={(on) => toggle(item.id, on)} />
          </View>
        ))}
      </View>
    );
  }
  return (
    <View>
      {items.map((item, index) => (
        <View key={item.id} testID={`mcp-row-${item.id}`} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, borderTopWidth: index ? 1 : 0, borderTopColor: colors.border }}>
          <View style={{ width: 32, height: 32, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Plug" size={16} color={colors.foregroundMuted} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} {...MONO_PROPS} style={{ fontFamily: MONO_FONT, fontSize: ui(12), lineHeight: 20, color: item.enabled ? colors.foreground : colors.foregroundMuted }}>{item.label}</Text>
            <ItemHint colors={colors} item={item} />
          </View>
          <Switch colors={colors} label={bi("Use {label}", "启用 {label}", { label: item.label })} value={item.enabled && value.includes(item.id)} disabled={!item.enabled} onValueChange={(on) => toggle(item.id, on)} />
        </View>
      ))}
    </View>
  );
}

function ItemHint({ colors, item }: { colors: PanelProps["colors"]; item: LibraryItem }) {
  if (item.enabled) return item.hint ? <Text numberOfLines={2} style={{ fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>{item.hint}</Text> : null;
  return (
    <View testID={`library-off-${item.id}`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name="TriangleAlert" size={12} color={nativeTokens(colors).statusDotWarning} />
      <Text numberOfLines={2} style={{ flexShrink: 1, fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>{item.offHint}</Text>
    </View>
  );
}

function SkillCheck({ colors, item, checked, onToggle }: { colors: PanelProps["colors"]; item: LibraryItem; checked: boolean; onToggle(on: boolean): void }) {
  const { hovered, hoverProps } = useHover();
  const disabled = !item.enabled;
  return (
    <Pressable
      testID={`skill-check-${item.id}`}
      accessibilityRole="checkbox"
      accessibilityLabel={item.label}
      accessibilityState={{ checked, disabled }}
      aria-checked={checked}
      disabled={disabled}
      onPress={() => onToggle(!checked)}
      {...hoverProps}
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 12,
        padding: 12,
        minHeight: 64,
        borderRadius: 8,
        borderWidth: 1,
        borderStyle: disabled ? "dashed" : "solid",
        borderColor: checked ? withAlpha(colors.accent, 0.4) : hovered && !disabled ? nativeTokens(colors).borderAccent : colors.border,
        backgroundColor: checked ? withAlpha(colors.accent, 0.08) : disabled ? "transparent" : colors.surface0,
      }}
    >
      <CheckBox colors={colors} checked={checked} disabled={disabled} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: ui(13), lineHeight: 20, fontWeight: "500", color: disabled ? colors.foregroundMuted : colors.foreground }}>{item.label}</Text>
        <ItemHint colors={colors} item={item} />
      </View>
    </Pressable>
  );
}

/** 16×16 勾选框（选中为 accent 底加对勾）。 */
export function CheckBox({ colors, checked, disabled }: { colors: PanelProps["colors"]; checked: boolean; disabled?: boolean }) {
  return (
    <View style={{ width: 16, height: 16, marginTop: 2, borderRadius: 4, borderWidth: 1, borderColor: checked ? colors.accent : nativeTokens(colors).borderAccent, backgroundColor: checked ? colors.accent : disabled ? colors.surface2 : colors.surface0, alignItems: "center", justifyContent: "center" }}>
      {checked ? <Icon name="Check" size={12} color={colors.accentForeground} /> : null}
    </View>
  );
}
