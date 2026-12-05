import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView as NativeScrollView, Text, View } from "react-native";
import { randomSeed } from "../shared/avatar";
import type { Bot, BotAvatar, BotDefaults, BotGroup, Library, Preset } from "../shared/bot";
import { groupBots, teamLogoOf } from "../shared/groups";
import { BOT_TEMPLATES, type BotTemplate } from "../shared/templates";
import { Avatar, TeamLogo } from "./Avatar";
import { useBotHost, useProviders, type LocalHost } from "./data";
import { useI18n } from "./i18n";
import { connectedApps, useAppsAccounts, useAppsCatalog, useAppsStatus } from "./library/apps";
import { MONO_FONT, MONO_PROPS, confirmDialog, errorText, nativeTokens, useHover, withAlpha } from "./native";
import { NewBotModelSection } from "./NewBotDefaults";
import { canCreateDraft, capabilityCount, draftChanged, draftFromOrigin, toggleId, usableMcpIds, usableSkillIds, type DraftOrigin, type NewBotDraft } from "./new-bot-draft";
import { Button } from "./panel/controls";
import { LibraryChecklist } from "./panel/LibraryPicker";
import { ui } from "./typography";
import { Block, Card, CountText, LabeledInput, LinkButton, SectionHeader, Segmented } from "./ui/sheet-controls";
import { SheetIconButton, WideSheet, type WideSheetFrame } from "./ui/WideSheet";

type Colors = PluginTheme["colors"];
type SectionKey = "identity" | "model" | "caps" | "team";
const SECTIONS: readonly SectionKey[] = ["identity", "model", "caps", "team"];

export interface NewBotDialogProps {
  colors: Colors;
  presets: readonly Preset[];
  defaults: BotDefaults;
  localHost: LocalHost;
  library: Library;
  groups: readonly BotGroup[];
  bots: readonly Bot[];
  onDeletePreset(preset: Preset): Promise<void>;
  onClose(): void;
  /** 点「创建 Bot」才调用，带完整草稿（身份、模型、能力、团队）；返回是否保存成功，失败时弹窗保留草稿。 */
  onCreate(draft: NewBotDraft): Promise<boolean>;
  onImport(json: string): Promise<void>;
}

function sameOrigin(a: DraftOrigin, b: DraftOrigin): boolean {
  return a.kind === b.kind && (a.kind === "custom" || (b.kind !== "custom" && a.id === b.id));
}

/**
 * 新建 Bot（方向 A 云层）：宽浮层两栏，左栏选起点、右栏配置；插件区域窄于 720 时为两步式。
 * 选起点只填充草稿，点「创建 Bot」才真正创建。
 */
export function NewBotDialog({ colors, presets, defaults, localHost, library, groups, bots, onDeletePreset, onClose, onCreate, onImport }: NewBotDialogProps) {
  const { t, bi } = useI18n();
  const toast = useToast();
  const templateCopy = (template: BotTemplate) => templateText(template, bi);
  const assemble = (origin: DraftOrigin) => draftFromOrigin(origin, { defaults, library, templates: BOT_TEMPLATES, presets, templateCopy });
  const [baseline, setBaseline] = useState<NewBotDraft>(() => assemble({ kind: "custom" }));
  const [draft, setDraft] = useState<NewBotDraft>(baseline);
  const [mode, setMode] = useState<"config" | "json">("config");
  const [step, setStep] = useState<1 | 2>(1);
  const [json, setJson] = useState("");
  const [importing, setImporting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [managingPresets, setManagingPresets] = useState(false);
  const [pendingPreset, setPendingPreset] = useState<string | null>(null);
  const [active, setActive] = useState<SectionKey>("identity");
  const scroll = useRef<NativeScrollView>(null);
  const offsets = useRef<Partial<Record<SectionKey, number>>>({});
  const [navHeight, setNavHeight] = useState(56);
  const [viewport, setViewport] = useState(0);
  const providers = useProviders(useBotHost(null, localHost));
  // 页脚的「取消」与右上角关闭走同一条确认逻辑（WideSheet 内部）。
  const requestCloseRef = useRef<(() => void) | null>(null);

  // 换步骤或宽窄切换都会重挂载配置区（滚动回到顶部），导航高亮同步回「身份」。
  const goStep = (next: 1 | 2) => {
    setStep(next);
    setActive("identity");
  };
  const patch = (next: Partial<NewBotDraft>) => {
    setCreateError(null);
    setDraft((current) => ({ ...current, ...next }));
  };
  const changed = draftChanged(draft, baseline);
  const caps = capabilityCount(draft, library);
  const ready = canCreateDraft(draft);

  const choose = async (origin: DraftOrigin) => {
    if (sameOrigin(origin, draft.origin) && mode === "config") {
      goStep(2);
      return;
    }
    if (changed && !(await confirmDialog({ title: t("newBot.switchTitle"), message: t("newBot.switchMessage"), confirmLabel: t("newBot.switchConfirm"), cancelLabel: t("common.cancel"), destructive: true }))) return;
    const next = assemble(origin);
    setBaseline(next);
    setDraft(next);
    setMode("config");
    goStep(2);
    scroll.current?.scrollTo({ y: 0, animated: false });
  };

  const originLabel = (origin: DraftOrigin): string => {
    if (origin.kind === "template") {
      const template = BOT_TEMPLATES.find((entry) => entry.id === origin.id);
      return template ? `${templateCopy(template).title} ${template.name}` : draft.name;
    }
    if (origin.kind === "preset") return presets.find((entry) => entry.id === origin.id)?.name ?? draft.name;
    return t("newBot.custom");
  };

  const jumpTo = (key: SectionKey) => {
    setActive(key);
    scroll.current?.scrollTo({ y: Math.max(0, (offsets.current[key] ?? 0) - navHeight - 8), animated: true });
  };
  const spy = (y: number) => {
    let current: SectionKey = "identity";
    for (const key of SECTIONS) if ((offsets.current[key] ?? Infinity) - navHeight - 16 <= y) current = key;
    setActive((previous) => (previous === current ? previous : current));
  };

  const create = () => {
    if (!ready || creating) return;
    setCreating(true);
    setCreateError(null);
    void onCreate(draft)
      .then((saved) => {
        if (!saved) setCreateError(t("newBot.createFailed"));
      })
      .catch((error: unknown) => setCreateError(errorText(error)))
      .finally(() => setCreating(false));
  };
  const runImport = () => {
    setImporting(true);
    void onImport(json)
      .catch((error: unknown) => toast.error(errorText(error)))
      .finally(() => setImporting(false));
  };

  const providerEntry = providers.data?.find((entry) => entry.provider === draft.provider);
  const summary = ready
    ? [
        draft.provider ? (providerEntry?.label ?? draft.provider) : t("newBot.providerAuto"),
        draft.model ? (providerEntry?.models?.find((model) => model.id === draft.model)?.label ?? draft.model) : t("newBot.defaultModel"),
        t("newBot.capsSummary", { count: caps }),
      ].join(" · ")
    : t("newBot.nameRequired");

  // ---------------------------------------------------------------- 左栏：起点

  const startList = (narrow: boolean) => (
    <>
      <GroupLabel colors={colors} label={t("newBot.groupBlank")} />
      <StartRow colors={colors} testID="start-custom" selected={mode === "config" && draft.origin.kind === "custom"} narrow={narrow} name={t("newBot.custom")} description={t("newBot.customHint")} onPress={() => void choose({ kind: "custom" })} />
      <GroupLabel colors={colors} label={t("newBot.groupTemplates")} count={BOT_TEMPLATES.length} />
      {BOT_TEMPLATES.map((template) => {
        const copy = templateCopy(template);
        const origin = { kind: "template", id: template.id } as const;
        return <StartRow key={template.id} testID={`start-template-${template.id}`} colors={colors} selected={mode === "config" && sameOrigin(origin, draft.origin)} narrow={narrow} avatar={{ seed: template.avatarSeed }} name={copy.title} sub={template.name} description={copy.description} onPress={() => void choose(origin)} />;
      })}
      {presets.length ? (
        <>
          <GroupLabel colors={colors} label={t("newBot.groupPresets")} count={presets.length} action={<LinkButton colors={colors} label={managingPresets ? t("common.done") : t("common.manage")} onPress={() => setManagingPresets(!managingPresets)} testID="presets-manage" />} />
          {presets.map((preset) => {
            const origin = { kind: "preset", id: preset.id } as const;
            if (managingPresets) {
              return (
                <View key={preset.id} style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 8 }}>
                  <Avatar avatar={preset.avatar} size={32} dark={nativeTokens(colors).dark} />
                  <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: ui(13), color: colors.foreground }}>{preset.name}</Text>
                  <LinkButton
                    colors={colors}
                    tone="danger"
                    testID={`preset-delete-${preset.id}`}
                    label={pendingPreset === preset.id ? t("common.deleting") : t("common.delete")}
                    onPress={() => {
                      if (pendingPreset) return;
                      setPendingPreset(preset.id);
                      void onDeletePreset(preset).catch((error: unknown) => toast.error(errorText(error))).finally(() => setPendingPreset(null));
                    }}
                  />
                </View>
              );
            }
            return <StartRow key={preset.id} testID={`start-preset-${preset.id}`} colors={colors} selected={mode === "config" && sameOrigin(origin, draft.origin)} narrow={narrow} avatar={preset.avatar} name={preset.name} description={preset.title || preset.description} onPress={() => void choose(origin)} />;
          })}
        </>
      ) : null}
    </>
  );

  const importLink = (narrow: boolean) => (
    <ImportLink
      colors={colors}
      narrow={narrow}
      selected={mode === "json"}
      onPress={() => {
        setMode("json");
        goStep(2);
      }}
    />
  );

  // ---------------------------------------------------------------- 右栏：配置

  const section = (key: SectionKey, content: ReactNode, last = false) => (
    <View
      key={key}
      testID={`new-bot-section-${key}`}
      onLayout={(event) => {
        offsets.current[key] = event.nativeEvent.layout.y;
      }}
      // 让最后一个分区也能滚到导航下方，滚动高亮才对得上。
      style={{ paddingTop: 24, minHeight: last ? Math.max(0, viewport - navHeight - 24) : undefined }}
    >
      {content}
    </View>
  );

  const config = (frame: WideSheetFrame) => {
    if (mode === "json") {
      return (
        <ScrollView contentContainerStyle={{ padding: frame.narrow ? 16 : 24, gap: 12 }}>
          {frame.narrow ? null : <LinkButton colors={colors} icon="ArrowLeft" label={t("newBot.backToConfig")} onPress={() => setMode("config")} />}
          <Text accessibilityRole="header" style={{ fontSize: ui(16), fontWeight: "600", color: colors.foreground }}>{t("newBot.importTitle")}</Text>
          <Text style={{ fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>{t("dialog.newBot.importInfo")}</Text>
          <LabeledInput colors={colors} testID="new-bot-json" label={t("dialog.newBot.importLabel")} multiline minHeight={280} monospace value={json} onChangeText={setJson} autoCapitalize="none" autoCorrect={false} placeholder='{"format": "paseo-bots", …}' />
        </ScrollView>
      );
    }
    const pad = frame.narrow ? 16 : 24;
    const nav = (
      <View key="nav" onLayout={(event) => setNavHeight(event.nativeEvent.layout.height)} style={{ marginHorizontal: -pad, paddingHorizontal: pad, paddingVertical: frame.narrow ? 8 : 12, backgroundColor: colors.surface0 }}>
        <Segmented
          colors={colors}
          label={t("newBot.sectionNav")}
          stretch={frame.narrow}
          value={active}
          options={SECTIONS.map((key) => ({ value: key, label: key === "caps" && caps ? `${t(`newBot.section.${key}`)} ${caps}` : t(`newBot.section.${key}`) }))}
          onChange={jumpTo}
        />
      </View>
    );
    return (
      // 用 RN 自带 ScrollView：宿主 ScrollView 在手机布局下不转发 ref，分段导航跳转会失效。
      <NativeScrollView
        ref={scroll}
        testID="new-bot-config"
        stickyHeaderIndices={[0]}
        scrollEventThrottle={32}
        onLayout={(event) => setViewport(event.nativeEvent.layout.height)}
        onScroll={(event) => spy(event.nativeEvent.contentOffset.y)}
        contentContainerStyle={{ paddingHorizontal: pad, paddingBottom: 24 }}
      >
        {nav}
        <OriginBanner colors={colors} draft={draft} label={originLabel(draft.origin)} />
        {section(
          "identity",
          <IdentitySection colors={colors} draft={draft} narrow={frame.narrow} onChange={patch} />,
        )}
        {section("model", <NewBotModelSection colors={colors} localHost={localHost} narrow={frame.narrow} value={draft} meta={t("newBot.modelFromLast")} onChange={patch} />)}
        {section("caps", <CapabilitiesSection colors={colors} draft={draft} library={library} count={caps} narrow={frame.narrow} onChange={patch} />)}
        {section("team", <TeamSection colors={colors} draft={draft} groups={groups} bots={bots} narrow={frame.narrow} onChange={patch} />, true)}
      </NativeScrollView>
    );
  };

  const footer = (frame: WideSheetFrame) => {
    if (frame.narrow && step === 1) return null;
    if (mode === "json") {
      return (
        <>
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: ui(12), color: colors.foregroundMuted }}>{json.trim() ? t("newBot.importReady") : t("newBot.importEmpty")}</Text>
          {frame.narrow ? null : <Button colors={colors} variant="outline" label={t("common.cancel")} onPress={() => void requestCloseRef.current?.()} />}
          <Button colors={colors} variant="default" label={importing ? t("common.importing") : t("common.import")} loading={importing} disabled={!json.trim()} onPress={runImport} />
        </>
      );
    }
    return (
      <>
        <View testID="new-bot-summary" style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
          {ready && !createError ? null : <Icon name="TriangleAlert" size={14} color={createError ? colors.statusDanger : nativeTokens(colors).statusDotWarning} />}
          <Text accessibilityRole={ready && !createError ? undefined : "alert"} numberOfLines={1} style={{ flexShrink: 1, fontSize: ui(12), color: createError ? colors.statusDanger : colors.foregroundMuted }}>{createError ?? summary}</Text>
        </View>
        {frame.narrow ? null : <Button colors={colors} variant="outline" label={t("common.cancel")} onPress={() => void requestCloseRef.current?.()} />}
        <Button colors={colors} variant="default" label={creating ? t("newBot.creating") : t("newBot.create")} loading={creating} disabled={!ready || creating} onPress={create} />
      </>
    );
  };

  const dirty = changed || (mode === "json" && !!json.trim());

  return (
    <WideSheet
      colors={colors}
      testID="new-bot-sheet"
      title={t("dialog.newBot.title")}
      subtitle={t("newBot.subtitle")}
      dirty={dirty}
      discard={{ title: t("newBot.discardTitle"), message: t("newBot.discardMessage"), confirmLabel: t("sheet.discard") }}
      autoFocusKey={`${step}-${mode}`}
      onClose={onClose}
      closeRef={requestCloseRef}
      onNarrowChange={(narrow) => {
        setActive("identity");
        // 宽屏里已经改过草稿再变窄：直接停在第 2 步，不退回起点列表。
        if (narrow && dirty) setStep(2);
      }}
      narrowHeader={() =>
        step === 1
          ? { subtitle: t("newBot.step1") }
          : {
              title: mode === "json" ? t("newBot.importTitle") : originLabel(draft.origin),
              subtitle: t("newBot.step2"),
              leading: <SheetIconButton colors={colors} icon="ChevronLeft" label={t("newBot.backToStart")} testID="new-bot-back" onPress={() => goStep(1)} />,
            }
      }
      footer={footer}
    >
      {(frame) =>
        frame.narrow ? (
          step === 1 ? (
            <ScrollView testID="new-bot-starts" contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: 16 }}>
              {startList(true)}
              {importLink(true)}
            </ScrollView>
          ) : (
            config(frame)
          )
        ) : (
          <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
            <View testID="new-bot-starts" style={{ width: 280, minHeight: 0, backgroundColor: colors.surface1, borderRightWidth: 1, borderRightColor: colors.border }}>
              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 }}>
                {startList(false)}
              </ScrollView>
              {importLink(false)}
            </View>
            <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>{config(frame)}</View>
          </View>
        )
      }
    </WideSheet>
  );
}

/** 模板文案按界面语言取（沿用旧起点列表的中文译文）。 */
export function templateText(template: BotTemplate, bi: (en: string, zh: string) => string): { title: string; description: string } {
  switch (template.id) {
    case "assistant":
      return { title: bi(template.title, "通用助手"), description: bi(template.description, "回答问题、起草文案，处理交办的各类日常任务。") };
    case "inbox":
      return { title: bi(template.title, "邮件分拣"), description: bi(template.description, "阅读收件箱、标出待处理事项，并起草待审批回复。") };
    case "research":
      return { title: bi(template.title, "调研员"), description: bi(template.description, "检索网页与本地资料，输出附带来源的调研简报。") };
    case "community":
      return { title: bi(template.title, "社区巡检"), description: bi(template.description, "定时巡检 Discord、Slack 或论坛动态并汇总重点。") };
    case "ops":
      return { title: bi(template.title, "运营协调"), description: bi(template.description, "跟进日程、待办与催办事项，防止重要任务遗漏。") };
    default:
      return { title: template.title, description: template.description };
  }
}

// ---------------------------------------------------------------- 左栏零件

function GroupLabel({ colors, label, count, action }: { colors: Colors; label: string; count?: number; action?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 12, paddingBottom: 4, paddingHorizontal: 8, minHeight: 36 }}>
      <Text style={{ flex: 1, fontSize: ui(12), fontWeight: "500", color: colors.foregroundMuted }}>{label}</Text>
      {action}
      {count !== undefined ? <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{count}</Text> : null}
    </View>
  );
}

function StartRow({ colors, selected, narrow, avatar, name, sub, description, onPress, testID }: { colors: Colors; selected: boolean; narrow: boolean; avatar?: Partial<BotAvatar> & { seed: string }; name: string; sub?: string; description: string; onPress(): void; testID?: string }) {
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={sub ? `${name} ${sub}` : name}
      accessibilityHint={description}
      accessibilityState={{ selected }}
      aria-pressed={selected}
      onPress={onPress}
      {...hoverProps}
      style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 8, paddingRight: narrow ? 12 : 8, minHeight: narrow ? 56 : 48, marginTop: 2, borderRadius: 8, backgroundColor: selected ? withAlpha(colors.accent, 0.08) : hovered ? colors.surface2 : "transparent" }}
    >
      {selected ? <View style={{ position: "absolute", left: 0, top: 10, bottom: 10, width: 3, borderTopRightRadius: 2, borderBottomRightRadius: 2, backgroundColor: colors.accent }} /> : null}
      {avatar ? (
        <Avatar avatar={avatar} size={32} dark={nativeTokens(colors).dark} />
      ) : (
        <View style={{ width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderStyle: "dashed", borderColor: nativeTokens(colors).borderAccent, backgroundColor: colors.surface0, alignItems: "center", justifyContent: "center" }}>
          <Icon name="Plus" size={16} color={colors.foregroundMuted} />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: ui(13), lineHeight: 20, fontWeight: "500", color: colors.foreground }}>
          {name}
          {sub ? <Text {...MONO_PROPS} style={{ fontFamily: MONO_FONT, fontSize: ui(12), fontWeight: "400", color: colors.foregroundMuted }}>{`  ${sub}`}</Text> : null}
        </Text>
        {description ? <Text numberOfLines={1} style={{ fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>{description}</Text> : null}
      </View>
      {narrow ? <Icon name="ChevronRight" size={16} color={colors.foregroundMuted} /> : null}
    </Pressable>
  );
}

function ImportLink({ colors, narrow, selected, onPress }: { colors: Colors; narrow: boolean; selected: boolean; onPress(): void }) {
  const { t } = useI18n();
  const { hovered, hoverProps } = useHover();
  const tint = hovered || selected ? colors.accent : colors.foregroundMuted;
  return (
    <Pressable
      testID="new-bot-import"
      accessibilityRole="button"
      accessibilityLabel={t("newBot.importTitle")}
      accessibilityState={{ selected }}
      onPress={onPress}
      {...hoverProps}
      style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 48, paddingHorizontal: narrow ? 8 : 20, marginTop: narrow ? 8 : 0, borderTopWidth: narrow ? 0 : 1, borderTopColor: colors.border }}
    >
      <Icon name="FileJson" size={16} color={tint} />
      <Text style={{ fontSize: ui(13), color: hovered || selected ? colors.accent : colors.foreground }}>{t("newBot.importTitle")}</Text>
      <Text numberOfLines={1} style={{ marginLeft: "auto", flexShrink: 1, fontSize: ui(12), color: colors.foregroundMuted }}>{t("newBot.importHint")}</Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------- 右栏分区

function OriginBanner({ colors, draft, label }: { colors: Colors; draft: NewBotDraft; label: string }) {
  const { t } = useI18n();
  const custom = draft.origin.kind === "custom";
  return (
    <View testID="new-bot-origin" style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: colors.surface1 }}>
      {custom ? <Icon name="Pencil" size={14} color={colors.foregroundMuted} /> : <Avatar avatar={draft.avatar} size={20} dark={nativeTokens(colors).dark} />}
      <Text style={{ flex: 1, minWidth: 0, fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>
        {custom ? t("newBot.originCustom") : t(draft.origin.kind === "template" ? "newBot.originTemplate" : "newBot.originPreset", { name: label })}
      </Text>
    </View>
  );
}

function IdentitySection({ colors, draft, narrow, onChange }: { colors: Colors; draft: NewBotDraft; narrow: boolean; onChange(patch: Partial<NewBotDraft>): void }) {
  const { t } = useI18n();
  const tag = draft.origin.kind === "template" ? t("newBot.tagTemplate") : draft.origin.kind === "preset" ? t("newBot.tagPreset") : null;
  return (
    <>
      <SectionHeader colors={colors} title={t("newBot.section.identity")} badge={tag ? <Tag colors={colors} label={tag} /> : undefined} />
      <Card colors={colors} padded testID="new-bot-identity">
        <View style={{ flexDirection: "row", gap: 16, alignItems: "flex-start" }}>
          <View style={{ width: narrow ? 64 : 80, alignItems: "center", gap: 8, paddingTop: 8 }}>
            <Avatar avatar={draft.avatar} size={56} dark={nativeTokens(colors).dark} />
            <LinkButton colors={colors} icon="Shuffle" label={t("newBot.reroll")} testID="new-bot-reroll" onPress={() => onChange({ avatar: { ...draft.avatar, seed: randomSeed(), imageUrl: null } })} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
            <LabeledInput colors={colors} testID="new-bot-name" label={t("newBot.name")} note={t("newBot.required")} value={draft.name} maxLength={60} placeholder={t("newBot.namePlaceholder")} onChangeText={(name) => onChange({ name })} />
            <LabeledInput colors={colors} testID="new-bot-title" label={t("newBot.role")} value={draft.title} placeholder={t("newBot.rolePlaceholder")} onChangeText={(title) => onChange({ title })} />
          </View>
        </View>
        <LabeledInput colors={colors} testID="new-bot-description" label={t("newBot.description")} multiline minHeight={56} value={draft.description} placeholder={t("newBot.descriptionPlaceholder")} onChangeText={(description) => onChange({ description })} />
        <LabeledInput colors={colors} testID="new-bot-soul" label={t("newBot.instructions")} note={t("newBot.instructionsNote")} multiline minHeight={96} value={draft.soul} placeholder={t("newBot.instructionsPlaceholder")} onChangeText={(soul) => onChange({ soul })} />
      </Card>
    </>
  );
}

function Tag({ colors, label }: { colors: Colors; label: string }) {
  return (
    <View style={{ height: 20, paddingHorizontal: 6, borderRadius: 4, justifyContent: "center", backgroundColor: withAlpha(colors.accent, 0.1) }}>
      <Text style={{ fontSize: ui(12), color: colors.accent }}>{label}</Text>
    </View>
  );
}

function CapabilitiesSection({ colors, draft, library, count, narrow, onChange }: { colors: Colors; draft: NewBotDraft; library: Library; count: number; narrow: boolean; onChange(patch: Partial<NewBotDraft>): void }) {
  const { t } = useI18n();
  const status = useAppsStatus();
  const configured = status.data?.configured ?? false;
  const accounts = useAppsAccounts(configured);
  const catalog = useAppsCatalog(configured);
  const apps = configured ? connectedApps(accounts.data?.accounts ?? [], catalog.data?.apps ?? []).filter((app) => app.status === "connected") : [];
  const skills = usableSkillIds(library);
  const servers = usableMcpIds(library);
  const selectedSkills = draft.skillIds.filter((id) => skills.has(id)).length;
  const selectedServers = draft.mcpServerIds.filter((id) => servers.has(id)).length;
  return (
    <>
      <SectionHeader colors={colors} title={t("newBot.section.caps")} badge={<CountText colors={colors} count={count} label={t("newBot.selected", { count })} />} meta={narrow ? undefined : t("newBot.capsMeta")} />
      <Card colors={colors} testID="new-bot-caps">
        <Block colors={colors} first icon="Puzzle" title="Skill" count={selectedSkills} countLabel={t("newBot.selected", { count: selectedSkills })} hint={t("newBot.available", { count: skills.size })}>
          <LibraryChecklist colors={colors} kind="skill" library={library} columns={narrow ? 1 : 2} value={draft.skillIds} onChange={(skillIds) => onChange({ skillIds })} />
        </Block>
        <Block colors={colors} icon="Plug" title={t("newBot.mcp")} count={selectedServers} countLabel={t("newBot.selected", { count: selectedServers })}>
          <LibraryChecklist colors={colors} kind="mcp" library={library} value={draft.mcpServerIds} onChange={(mcpServerIds) => onChange({ mcpServerIds })} />
        </Block>
        {apps.length ? (
          <Block colors={colors} icon="LayoutGrid" title={t("newBot.apps")} count={draft.apps.length} countLabel={t("newBot.selected", { count: draft.apps.length })}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {apps.map((app) => (
                <Chip key={app.slug} colors={colors} label={app.name} on={draft.apps.includes(app.slug)} onPress={() => onChange({ apps: toggleId(draft.apps, app.slug, !draft.apps.includes(app.slug)) })} />
              ))}
            </View>
          </Block>
        ) : null}
        <Block colors={colors} icon="MessageSquare" title={t("newBot.contact")} hint={narrow ? undefined : t("newBot.contactHint")}>
          <Segmented
            colors={colors}
            label={t("newBot.contact")}
            value={draft.contactBots}
            options={[
              { value: "ask", label: t("newBot.contactAsk") },
              { value: "allow", label: t("newBot.contactAllow") },
              { value: "off", label: t("newBot.contactOff") },
            ]}
            onChange={(contactBots) => onChange({ contactBots })}
          />
        </Block>
      </Card>
    </>
  );
}

function Chip({ colors, label, on, onPress }: { colors: Colors; label: string; on: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      aria-checked={on}
      onPress={onPress}
      style={{ height: 32, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 6, borderWidth: 1, borderColor: on ? withAlpha(colors.accent, 0.4) : nativeTokens(colors).borderAccent, backgroundColor: on ? withAlpha(colors.accent, 0.08) : colors.surface0 }}
    >
      <Icon name={on ? "Check" : "Plus"} size={14} color={on ? colors.accent : colors.foregroundMuted} />
      <Text style={{ fontSize: ui(13), color: on ? colors.foreground : colors.foregroundMuted }}>{label}</Text>
    </Pressable>
  );
}

function TeamSection({ colors, draft, groups, bots, narrow, onChange }: { colors: Colors; draft: NewBotDraft; groups: readonly BotGroup[]; bots: readonly Bot[]; narrow: boolean; onChange(patch: Partial<NewBotDraft>): void }) {
  const { t } = useI18n();
  const options = [
    { id: null, name: t("newBot.teamNone"), meta: t("newBot.teamNoneHint"), group: null },
    ...groups.map((group) => {
      const { lead, members } = groupBots(group, bots);
      const count = members.length + (lead ? 1 : 0);
      return { id: group.id, name: group.name || t("newBot.untitledTeam"), meta: lead ? t("newBot.teamMeta", { count, lead: lead.name }) : t("newBot.teamMetaNoLead", { count }), group };
    }),
  ];
  return (
    <>
      <SectionHeader colors={colors} title={t("newBot.section.team")} meta={narrow ? undefined : t("newBot.teamMetaHint")} />
      <Card colors={colors} testID="new-bot-team">
        <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 12 }}>
          {options.map((option) => (
            <TeamOption key={option.id ?? "none"} colors={colors} narrow={narrow} selected={draft.teamId === option.id} name={option.name} meta={option.meta} group={option.group} onPress={() => onChange({ teamId: option.id })} />
          ))}
        </View>
      </Card>
    </>
  );
}

function TeamOption({ colors, narrow, selected, name, meta, group, onPress }: { colors: Colors; narrow: boolean; selected: boolean; name: string; meta: string; group: BotGroup | null; onPress(): void }) {
  const { hovered, hoverProps } = useHover();
  const tokens = nativeTokens(colors);
  return (
    <Pressable
      testID={`team-option-${group?.id ?? "none"}`}
      accessibilityRole="radio"
      accessibilityLabel={name}
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      onPress={onPress}
      {...hoverProps}
      style={{ width: narrow ? "100%" : "48%", flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 8, borderWidth: selected ? 2 : 1, margin: selected ? 0 : 1, borderColor: selected ? colors.accent : hovered ? tokens.borderAccent : colors.border, backgroundColor: colors.surface0 }}
    >
      {group ? (
        <TeamLogo group={{ id: group.id, logo: teamLogoOf(group) }} size={28} dark={tokens.dark} />
      ) : (
        <View style={{ width: 28, height: 28, borderRadius: 6, borderWidth: 1, borderStyle: "dashed", borderColor: tokens.borderAccent, alignItems: "center", justifyContent: "center" }}>
          <Icon name="Minus" size={14} color={colors.foregroundMuted} />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: ui(13), lineHeight: 20, fontWeight: "500", color: colors.foreground }}>{name}</Text>
        <Text numberOfLines={1} style={{ fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>{meta}</Text>
      </View>
      <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: selected ? 5 : 1, borderColor: selected ? colors.accent : tokens.borderAccent }} />
    </Pressable>
  );
}
