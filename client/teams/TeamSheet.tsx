import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { randomSeed } from "../../shared/avatar";
import type { Bot, BotGroup, TeamLogo as Logo } from "../../shared/bot";
import { teamLogoOf, type TeamDraft } from "../../shared/groups";
import { PALETTE_COUNT, paletteSwatch } from "../../shared/pixel";
import { Avatar, TeamLogo } from "../Avatar";
import { useI18n } from "../i18n";
import { errorText, nativeTokens, useHover, withAlpha } from "../native";
import { Button, SearchField } from "../panel/controls";
import { CheckBox } from "../panel/LibraryPicker";
import { IMAGE_URL, pickPicture } from "../panel/picture";
import { ui } from "../typography";
import { CountText, LabeledInput, LinkButton } from "../ui/sheet-controls";
import { WideSheet, type WideSheetFrame } from "../ui/WideSheet";
import { canPickFiles } from "../web";
import { matchesMember, memberOrder, otherTeam, setLead, toggleMember, type TeamMembers } from "./team-sheet-model";

type Colors = PluginTheme["colors"];

/**
 * 新建 / 编辑团队（方向 A 云层）：宽浮层两栏，左栏名称、Logo、共享指令；右栏负责人槽位和可搜索的成员列表。
 * 一个 Bot 最多属于一个团队：勾选别的团队的 Bot，保存后它会从原团队移出。插件区域窄于 720 时单列。
 */
export function TeamSheet({
  colors,
  group,
  groups,
  bots,
  onClose,
  onSave,
  onDelete,
}: {
  colors: Colors;
  /** Null for a new team. */
  group: BotGroup | null;
  groups: readonly BotGroup[];
  bots: readonly Bot[];
  onClose(): void;
  onSave(team: TeamDraft): void;
  onDelete?: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const initial = useMemo(() => {
    const members: TeamMembers = group ? { memberIds: [...new Set([...(group.leadId ? [group.leadId] : []), ...group.memberIds])], leadId: group.leadId ?? null } : { memberIds: [], leadId: null };
    const logo: Logo = group ? teamLogoOf(group) : { seed: randomSeed(), palette: null, imageUrl: null };
    return { name: group?.name ?? "", logo, instructions: group?.instructions ?? "", members };
  }, [group]);
  const [name, setName] = useState(initial.name);
  const [logo, setLogo] = useState<Logo>(initial.logo);
  const [instructions, setInstructions] = useState(initial.instructions);
  const [members, setMembers] = useState<TeamMembers>(initial.members);
  const [query, setQuery] = useState("");
  // 页脚「取消」与 Esc / 遮罩走同一条「有修改先确认」的关闭逻辑。
  const closeRef = useRef<(() => void) | null>(null);
  // 只在打开时排一次序，勾选时不跳行。
  const [order] = useState(() => memberOrder(bots, groups, initial.members, group?.id ?? null));
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const live = members.memberIds.filter((id) => byId.has(id) && !byId.get(id)!.archived);
  const lead = members.leadId && live.includes(members.leadId) ? byId.get(members.leadId)! : null;
  const dirty = name !== initial.name || instructions !== initial.instructions || JSON.stringify(logo) !== JSON.stringify(initial.logo) || JSON.stringify(members) !== JSON.stringify(initial.members);
  const ready = !!name.trim();

  const patchLogo = (patch: Partial<Logo>) => setLogo((current) => ({ ...current, ...patch }));
  // 「填写图片地址」：沿用改版前 PictureSource 的行为——空或合法地址才写入 Logo，非法时只提示不写入；
  // 已上传的图片（data:）只给「移除」，不显示地址框。
  const uploaded = !!logo.imageUrl?.startsWith("data:");
  const [urlOpen, setUrlOpen] = useState(() => !!initial.logo.imageUrl && !initial.logo.imageUrl.startsWith("data:"));
  const [urlText, setUrlText] = useState(() => (initial.logo.imageUrl?.startsWith("data:") ? "" : initial.logo.imageUrl ?? ""));
  const appliedUrl = useRef(initial.logo.imageUrl);
  useEffect(() => {
    if (appliedUrl.current === logo.imageUrl) return;
    appliedUrl.current = logo.imageUrl;
    setUrlText(logo.imageUrl && !logo.imageUrl.startsWith("data:") ? logo.imageUrl : "");
  }, [logo.imageUrl]);
  const urlInvalid = !!urlText.trim() && !IMAGE_URL.test(urlText.trim());
  const changeUrl = (text: string) => {
    setUrlText(text);
    const trimmed = text.trim();
    if (!trimmed || IMAGE_URL.test(trimmed)) {
      appliedUrl.current = trimmed || null;
      patchLogo({ imageUrl: trimmed || null });
    }
  };
  const upload = () =>
    void pickPicture()
      .then((imageUrl) => imageUrl && patchLogo({ imageUrl }))
      .catch((error: unknown) => toast.error(errorText(error)));
  const save = () => {
    if (!ready) return;
    onSave({ name: name.trim().slice(0, 60), logo, leadId: lead?.id ?? null, memberIds: live, instructions });
  };

  const basics = (frame: WideSheetFrame) => (
    <View style={{ gap: 20 }}>
      <LabeledInput colors={colors} testID="team-name" label={t("teamSheet.name")} note={t("newBot.required")} value={name} maxLength={60} placeholder={t("teamSheet.namePlaceholder")} onChangeText={setName} />
      <View style={{ gap: 8 }}>
        <Text style={{ fontSize: ui(12), fontWeight: "500", color: colors.foregroundMuted }}>{t("teamSheet.logo")}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
          <TeamLogo group={{ id: group?.id ?? "", logo }} size={64} dark={nativeTokens(colors).dark} />
          <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Button colors={colors} variant="outline" size="xs" icon="Shuffle" label={t("teamSheet.reroll")} onPress={() => patchLogo({ seed: randomSeed(), imageUrl: null })} />
              {canPickFiles ? <Button colors={colors} variant="outline" size="xs" icon="Upload" label={t("teamSheet.upload")} onPress={upload} /> : null}
              {urlOpen || uploaded ? null : <LinkButton colors={colors} icon="Link" label={t("teamSheet.imageUrlToggle")} testID="team-logo-url-toggle" onPress={() => setUrlOpen(true)} />}
            </View>
            {logo.imageUrl ? (
              <LinkButton colors={colors} label={t("teamSheet.removePicture")} onPress={() => patchLogo({ imageUrl: null })} />
            ) : (
              <Swatches colors={colors} value={logo.palette} onChange={(palette) => patchLogo({ palette })} />
            )}
          </View>
        </View>
        {urlOpen && !uploaded ? (
          <View style={{ alignSelf: "stretch", gap: 4 }}>
            <LabeledInput colors={colors} testID="team-logo-url" label={t("teamSheet.imageUrl")} note={t("teamSheet.imageUrlHint")} value={urlText} placeholder="https://example.com/logo.png" autoCapitalize="none" autoCorrect={false} onChangeText={changeUrl} />
            {urlInvalid ? <Text testID="team-logo-url-error" accessibilityRole="alert" style={{ fontSize: ui(12), color: colors.statusDanger }}>{t("teamSheet.imageUrlError")}</Text> : null}
          </View>
        ) : null}
      </View>
      <LabeledInput colors={colors} testID="team-instructions" label={t("teamSheet.instructions")} note={t("teamSheet.instructionsNote")} multiline minHeight={frame.narrow ? 120 : 160} value={instructions} placeholder={t("teamSheet.instructionsPlaceholder")} onChangeText={setInstructions} />
    </View>
  );

  const rows = order.filter((bot) => matchesMember(bot, query));
  const memberList = (
    <View testID="team-member-list">
      {rows.length === 0 ? <Text style={{ paddingVertical: 24, textAlign: "center", fontSize: ui(13), color: colors.foregroundMuted }}>{t("teamSheet.noMatch", { query: query.trim() })}</Text> : null}
      {rows.map((bot) => (
        <MemberRow
          key={bot.id}
          colors={colors}
          bot={bot}
          checked={live.includes(bot.id)}
          lead={lead?.id === bot.id}
          elsewhere={otherTeam(bot.id, groups, group?.id ?? null)}
          onToggle={(on) => setMembers((current) => toggleMember(current, bot.id, on))}
          onLead={() => setMembers((current) => setLead(current, bot.id))}
        />
      ))}
    </View>
  );

  const roster = (list: ReactNode) => (
    <>
      <LeadSlot colors={colors} lead={lead} onClear={() => setMembers((current) => setLead(current, null))} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginTop: 20, marginBottom: 8 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <SearchField colors={colors} value={query} onChangeText={setQuery} placeholder={t("teamSheet.search")} />
        </View>
        <CountText colors={colors} count={live.length} label={t("newBot.selected", { count: live.length })} />
      </View>
      {list}
    </>
  );

  return (
    <WideSheet
      colors={colors}
      testID="team-sheet"
      title={group ? t("teamSheet.editTitle") : t("teamSheet.newTitle")}
      subtitle={group ? t("teamSheet.editSubtitle") : t("teamSheet.newSubtitle")}
      dirty={dirty}
      onClose={onClose}
      closeRef={closeRef}
      footer={(frame) => (
        <>
          {onDelete ? (
            <View style={{ flex: 1, minWidth: 0, alignItems: "flex-start" }}>
              <LinkButton colors={colors} tone="danger" icon="Trash2" label={t("teamSheet.delete")} testID="team-delete" onPress={onDelete} />
            </View>
          ) : (
            <View testID="team-summary" style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
              {ready ? null : <Icon name="TriangleAlert" size={14} color={nativeTokens(colors).statusDotWarning} />}
              <Text accessibilityRole={ready ? undefined : "alert"} numberOfLines={1} style={{ flexShrink: 1, fontSize: ui(12), color: colors.foregroundMuted }}>
                {!ready ? t("teamSheet.nameRequired") : lead ? t("teamSheet.summaryLead", { count: live.length, lead: lead.name }) : t("teamSheet.summaryNoLead", { count: live.length })}
              </Text>
            </View>
          )}
          {frame.narrow ? null : <Button colors={colors} variant="outline" label={t("common.cancel")} onPress={() => closeRef.current?.()} />}
          <Button colors={colors} variant="default" label={group ? t("teamSheet.save") : t("teamSheet.create")} disabled={!ready} onPress={save} />
        </>
      )}
    >
      {(frame) =>
        frame.narrow ? (
          <ScrollView testID="team-sheet-single" contentContainerStyle={{ paddingBottom: 16 }}>
            <View style={{ padding: 16, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface1 }}>{basics(frame)}</View>
            <View style={{ padding: 16 }}>{roster(memberList)}</View>
          </ScrollView>
        ) : (
          <View testID="team-sheet-columns" style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
            <ScrollView style={{ width: 300, flexGrow: 0, flexShrink: 0, backgroundColor: colors.surface1, borderRightWidth: 1, borderRightColor: colors.border }} contentContainerStyle={{ padding: 20 }}>
              {basics(frame)}
            </ScrollView>
            <View style={{ flex: 1, minWidth: 0, minHeight: 0, paddingTop: 20, paddingHorizontal: 24 }}>
              {roster(
                <ScrollView style={{ flex: 1, marginHorizontal: -8 }} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 16 }}>
                  {memberList}
                </ScrollView>,
              )}
            </View>
          </View>
        )
      }
    </WideSheet>
  );
}

function Swatches({ colors, value, onChange }: { colors: Colors; value: number | null; onChange(palette: number | null): void }) {
  const { t } = useI18n();
  const ring = (on: boolean) => (on ? { outlineWidth: 2, outlineColor: colors.accent, outlineOffset: 2, outlineStyle: "solid" as const } : {});
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={t("teamSheet.colour")} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Pressable
        accessibilityRole="radio"
        accessibilityLabel={t("teamSheet.colourAuto")}
        accessibilityState={{ checked: value === null }}
        onPress={() => onChange(null)}
        style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 1, borderStyle: "dashed", borderColor: nativeTokens(colors).borderAccent, alignItems: "center", justifyContent: "center", ...ring(value === null) }}
      >
        <Icon name="Sparkles" size={10} color={colors.foregroundMuted} />
      </Pressable>
      {Array.from({ length: PALETTE_COUNT }, (_, index) => (
        <Pressable
          key={index}
          accessibilityRole="radio"
          accessibilityLabel={t("teamSheet.colourN", { n: index + 1 })}
          accessibilityState={{ checked: value === index }}
          onPress={() => onChange(index)}
          style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: paletteSwatch(index), ...ring(value === index) }}
        />
      ))}
    </View>
  );
}

function LeadSlot({ colors, lead, onClear }: { colors: Colors; lead: Bot | null; onClear(): void }) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  return (
    <View testID="team-lead-slot">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 }}>
        <Icon name="Crown" size={14} color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(12), fontWeight: "500", color: colors.foregroundMuted }}>{t("teamSheet.lead")}</Text>
      </View>
      {lead ? (
        <View testID="team-lead-card" style={{ flexDirection: "row", alignItems: "center", gap: 16, padding: 16, borderRadius: 12, borderWidth: 2, borderColor: colors.accent, backgroundColor: withAlpha(colors.accent, 0.08) }}>
          <View>
            <Avatar avatar={lead.avatar} size={56} dark={tokens.dark} />
            <View style={{ position: "absolute", right: -6, top: -6, width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: colors.surface0, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" }}>
              <Icon name="Crown" size={12} color={colors.accentForeground} />
            </View>
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={{ fontSize: ui(16), lineHeight: 24, fontWeight: "600", color: colors.foreground }}>{lead.name}</Text>
            {lead.title ? <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{lead.title}</Text> : null}
          </View>
          <Button colors={colors} variant="outline" label={t("teamSheet.clearLead")} onPress={onClear} />
        </View>
      ) : (
        <View testID="team-lead-empty" style={{ flexDirection: "row", alignItems: "center", gap: 16, padding: 16, borderRadius: 12, borderWidth: 1.5, borderStyle: "dashed", borderColor: tokens.borderAccent }}>
          <View style={{ width: 56, height: 56, borderRadius: 28, borderWidth: 1.5, borderStyle: "dashed", borderColor: tokens.borderAccent, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Crown" size={20} color={colors.foregroundMuted} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: ui(14), fontWeight: "500", color: colors.foreground }}>{t("teamSheet.noLead")}</Text>
            <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("teamSheet.noLeadHint")}</Text>
          </View>
        </View>
      )}
    </View>
  );
}

function MemberRow({ colors, bot, checked, lead, elsewhere, onToggle, onLead }: { colors: Colors; bot: Bot; checked: boolean; lead: boolean; elsewhere: BotGroup | null; onToggle(on: boolean): void; onLead(): void }) {
  const { t } = useI18n();
  const { hovered, hoverProps } = useHover();
  const tokens = nativeTokens(colors);
  const teamName = elsewhere ? elsewhere.name || t("newBot.untitledTeam") : "";
  // 行点击区与「设为负责人」是兄弟节点：RN Web 上嵌套 Pressable 会把内层点击漏给外层。
  return (
    <View testID={`team-member-${bot.id}`} style={{ marginTop: 2, borderRadius: 8, backgroundColor: lead ? withAlpha(colors.accent, 0.08) : hovered ? colors.surface1 : "transparent" }}>
      <Pressable
        testID={`team-member-toggle-${bot.id}`}
        accessibilityRole="checkbox"
        accessibilityLabel={bot.name}
        accessibilityState={{ checked }}
        aria-checked={checked}
        onPress={() => onToggle(!checked)}
        {...hoverProps}
        style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, padding: 8, paddingRight: 112 }}
      >
        <CheckBox colors={colors} checked={checked} />
        <Avatar avatar={bot.avatar} size={32} dark={tokens.dark} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ fontSize: ui(13), lineHeight: 20, fontWeight: "500", color: colors.foreground }}>
            {bot.name}
            {bot.title ? <Text style={{ fontSize: ui(12), fontWeight: "400", color: colors.foregroundMuted }}>{`  ${bot.title}`}</Text> : null}
          </Text>
          {elsewhere ? (
            <View testID={`team-member-note-${bot.id}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 4 }}>
              {checked ? <Icon name="TriangleAlert" size={12} color={tokens.statusDotWarning} /> : null}
              <Text style={{ flexShrink: 1, fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>{checked ? t("teamSheet.willMove", { team: teamName }) : t("teamSheet.onTeam", { team: teamName })}</Text>
            </View>
          ) : null}
        </View>
      </Pressable>
      <View pointerEvents="box-none" style={{ position: "absolute", right: 8, top: 0, bottom: 0, justifyContent: "center" }}>
        {lead ? (
          <View testID={`team-member-lead-${bot.id}`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Icon name="Crown" size={14} color={colors.accent} />
            <Text style={{ fontSize: ui(12), fontWeight: "500", color: colors.accent }}>{t("teamSheet.lead")}</Text>
          </View>
        ) : checked ? (
          <LinkButton colors={colors} testID={`team-member-setlead-${bot.id}`} label={t("teamSheet.setLead")} onPress={onLead} />
        ) : null}
      </View>
    </View>
  );
}
