import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { DEFAULT_BOT_LIST_UI, type BotListUi, type ChatDensity } from "../shared/bot";
import { DEFAULT_GROUP_LOOP_CAP, MAX_GROUP_LOOP_CAP } from "../shared/group-room";
import type { LanguagePreference } from "../shared/i18n";
import { setLanguagePreference, syncLanguagePreference, useHostI18nScope, useI18n } from "./i18n";
import { nativeTokens, withAlpha } from "./native";
import { ui, useTypeScale } from "./typography";
import { commitLanguageChange } from "./ui-state";
import { useBotSettings } from "./useBotSettings";

type WorkspaceMode = BotListUi["workspaceMode"];

const WORKSPACE_MODE_OPTIONS: readonly {
  value: WorkspaceMode;
  labelKey: "settings.workspaceMode.classic" | "settings.workspaceMode.stream";
  descKey: "settings.workspaceMode.classicDesc" | "settings.workspaceMode.streamDesc";
  icon: string;
}[] = [
  {
    value: "classic",
    labelKey: "settings.workspaceMode.classic",
    descKey: "settings.workspaceMode.classicDesc",
    icon: "LayoutGrid",
  },
  {
    value: "stream",
    labelKey: "settings.workspaceMode.stream",
    descKey: "settings.workspaceMode.streamDesc",
    icon: "MessagesSquare",
  },
];

const LOOP_CAP_PRESETS = [3, 8, 12, 20] as const;

const LANGUAGE_OPTIONS: readonly { value: LanguagePreference; labelKey: "settings.language.auto" | "settings.language.zhCN" | "settings.language.en" }[] = [
  { value: "auto", labelKey: "settings.language.auto" },
  { value: "zh-CN", labelKey: "settings.language.zhCN" },
  { value: "en", labelKey: "settings.language.en" },
];

const DENSITY_OPTIONS: readonly { value: ChatDensity; labelKey: "settings.density.compact" | "settings.density.normal" | "settings.density.spacious" }[] = [
  { value: "compact", labelKey: "settings.density.compact" },
  { value: "normal", labelKey: "settings.density.normal" },
  { value: "spacious", labelKey: "settings.density.spacious" },
];

/** 插件全局设置页：承载界面语言与默认会话渲染方式。 */
export function BotsSettingsScreen({ theme, host }: PluginSurfaceProps) {
  const { colors } = theme;
  useTypeScale();
  useHostI18nScope(host.id);
  const { t, bi, preference } = useI18n();
  const { settings, commit } = useBotSettings();
  const toast = useToast();
  const [savingLang, setSavingLang] = useState(false);
  const [pendingLanguage, setPendingLanguage] = useState<LanguagePreference | null>(null);

  const savedUi: BotListUi = settings.status === "ready" ? (settings.values.ui ?? DEFAULT_BOT_LIST_UI) : DEFAULT_BOT_LIST_UI;
  const tokens = nativeTokens(colors);
  const currentWorkspaceMode: WorkspaceMode = savedUi.workspaceMode ?? "classic";
  const currentLoopCap = Math.min(MAX_GROUP_LOOP_CAP, Math.max(1, savedUi.groupLoopCap ?? DEFAULT_GROUP_LOOP_CAP));
  const committedLanguageRef = useRef<LanguagePreference>(settings.status === "ready" ? savedUi.language : preference);
  const currentLanguage: LanguagePreference = pendingLanguage ?? (settings.status === "ready" ? savedUi.language : preference);

  useEffect(() => {
    if (settings.status === "ready") {
      committedLanguageRef.current = savedUi.language;
      if (!savingLang) syncLanguagePreference(savedUi.language);
    }
  }, [settings.status, savedUi.language, savingLang]);

  const updateUi = async (patch: Partial<BotListUi>): Promise<boolean> =>
    commit((values) => ({
      ...values,
      ui: { ...(values.ui ?? DEFAULT_BOT_LIST_UI), ...patch },
    }));

  const selectLanguage = async (next: LanguagePreference) => {
    if (savingLang || next === currentLanguage) return;
    setSavingLang(true);
    setPendingLanguage(next);
    try {
      const ok = await commitLanguageChange({
        next,
        committedRef: committedLanguageRef,
        applyLocal: setLanguagePreference,
        persist: (language) => updateUi({ language }),
      });
      if (!ok) {
        toast.error(bi("Couldn't save language setting", "保存语言设置失败"));
      }
    } finally {
      setPendingLanguage(null);
      setSavingLang(false);
    }
  };

  if (settings.status === "loading") {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, alignItems: "center", justifyContent: "center", gap: 8 }}>
        <ActivityIndicator size="small" color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(13), color: colors.foregroundMuted }}>{t("settings.loading")}</Text>
      </View>
    );
  }

  if (settings.status !== "ready") {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, padding: 24 }}>
        <Text style={{ fontSize: ui(14), color: colors.statusDanger }}>{t("settings.error", { error: settings.error })}</Text>
      </View>
    );
  }

  const setLoopCap = (nextCap: number) => {
    const clamped = Math.min(MAX_GROUP_LOOP_CAP, Math.max(1, Math.round(nextCap)));
    if (clamped === currentLoopCap) return;
    void updateUi({ groupLoopCap: clamped }).then((ok) => {
      if (!ok) toast.error(bi("Couldn't save setting", "保存设置失败"));
    });
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: 20, gap: 20, maxWidth: 680, width: "100%", alignSelf: "center" }}
    >
      <SettingsSection title={t("settings.workspaceMode.section")}>
        <SettingsCard>
          <SettingsRow label={t("settings.workspaceMode.label")} hint={t("settings.workspaceMode.hint")}>
            <View style={{ gap: 8, marginTop: 8 }}>
              {WORKSPACE_MODE_OPTIONS.map((option) => {
                const selected = currentWorkspaceMode === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      if (selected) return;
                      void updateUi({ workspaceMode: option.value }).then((ok) => {
                        if (!ok) toast.error(bi("Couldn't save setting", "保存设置失败"));
                      });
                    }}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      paddingVertical: 12,
                      paddingHorizontal: 12,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: selected ? colors.accent : colors.border,
                      backgroundColor: pressed
                        ? colors.surface2
                        : selected
                          ? withAlpha(colors.accent, 0.08)
                          : "transparent",
                    })}
                  >
                    <View
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 8,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: selected ? withAlpha(colors.accent, 0.16) : colors.surface2,
                      }}
                    >
                      <Icon name={option.icon} size={16} color={selected ? colors.accent : colors.foregroundMuted} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: ui(14), color: colors.foreground, fontWeight: selected ? "600" : "500" }}>
                        {t(option.labelKey)}
                      </Text>
                      <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                        {t(option.descKey)}
                      </Text>
                    </View>
                    {selected ? <Icon name="Check" size={16} color={colors.accent} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </SettingsRow>
          <SettingsRow label={t("settings.groupLoopCap.label")} hint={t("settings.groupLoopCap.hint")}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 8 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface1,
                  overflow: "hidden",
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={bi("Decrease loop cap", "减少接力上限")}
                  disabled={currentLoopCap <= 1}
                  onPress={() => setLoopCap(currentLoopCap - 1)}
                  style={({ pressed }) => ({
                    width: 32,
                    height: 30,
                    alignItems: "center",
                    justifyContent: "center",
                    opacity: currentLoopCap <= 1 ? 0.4 : 1,
                    backgroundColor: pressed ? tokens.interactionHighlight : "transparent",
                  })}
                >
                  <Icon name="Minus" size={14} color={colors.foreground} />
                </Pressable>
                <View style={{ minWidth: 36, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 }}>
                  <Text style={{ fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>
                    {currentLoopCap}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={bi("Increase loop cap", "增加接力上限")}
                  disabled={currentLoopCap >= MAX_GROUP_LOOP_CAP}
                  onPress={() => setLoopCap(currentLoopCap + 1)}
                  style={({ pressed }) => ({
                    width: 32,
                    height: 30,
                    alignItems: "center",
                    justifyContent: "center",
                    opacity: currentLoopCap >= MAX_GROUP_LOOP_CAP ? 0.4 : 1,
                    backgroundColor: pressed ? tokens.interactionHighlight : "transparent",
                  })}
                >
                  <Icon name="Plus" size={14} color={colors.foreground} />
                </Pressable>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                {LOOP_CAP_PRESETS.map((preset) => {
                  const selected = currentLoopCap === preset;
                  return (
                    <Pressable
                      key={preset}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      onPress={() => setLoopCap(preset)}
                      style={({ pressed }) => ({
                        paddingVertical: 5,
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: selected ? colors.accent : colors.border,
                        backgroundColor: pressed ? colors.surface2 : selected ? withAlpha(colors.accent, 0.12) : "transparent",
                      })}
                    >
                      <Text style={{ fontSize: ui(12), fontWeight: selected ? "600" : "400", color: selected ? colors.accent : colors.foregroundMuted }}>
                        {preset}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.language.section")}>
        <SettingsCard>
          <SettingsRow label={t("settings.language.label")} hint={t("settings.language.hint")}>
            <View style={{ gap: 6, marginTop: 8 }}>
              {LANGUAGE_OPTIONS.map((option) => {
                const selected = currentLanguage === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="radio"
                    accessibilityState={{ selected, disabled: savingLang }}
                    disabled={savingLang}
                    onPress={() => void selectLanguage(option.value)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingVertical: 10,
                      paddingHorizontal: 12,
                      borderRadius: 8,
                      borderWidth: 1,
                      opacity: savingLang && !selected ? 0.6 : 1,
                      borderColor: selected ? colors.accent : colors.border,
                      backgroundColor: pressed ? colors.surface2 : selected ? colors.surface1 : "transparent",
                    })}
                  >
                    <Text style={{ fontSize: ui(14), color: colors.foreground, fontWeight: selected ? "500" : "400" }}>
                      {t(option.labelKey)}
                    </Text>
                    {selected ? <Icon name="Check" size={16} color={colors.accent} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.chatView.section")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.openInPaseo.label")}
            hint={t("settings.openInPaseo.hint")}
            value={savedUi.openChatsInPaseo}
            onValueChange={(value) => {
              void updateUi({ openChatsInPaseo: value }).then((ok) => {
                if (!ok) toast.error(bi("Couldn't save setting", "保存设置失败"));
              });
            }}
          />
          <SettingsRow label={t("settings.density.label")} hint={t("settings.density.hint")}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
              {DENSITY_OPTIONS.map((option) => {
                const selected = savedUi.density === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      if (selected) return;
                      void updateUi({ density: option.value }).then((ok) => {
                        if (!ok) toast.error(bi("Couldn't save setting", "保存设置失败"));
                      });
                    }}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingVertical: 8,
                      paddingHorizontal: 12,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: selected ? colors.accent : colors.border,
                      backgroundColor: pressed ? colors.surface2 : selected ? colors.surface1 : "transparent",
                    })}
                  >
                    <Text style={{ fontSize: ui(13), color: colors.foreground, fontWeight: selected ? "500" : "400" }}>
                      {t(option.labelKey)}
                    </Text>
                    {selected ? <Icon name="Check" size={14} color={colors.accent} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </SettingsRow>
          <SettingsSwitch
            label={t("settings.enableGenUi.label")}
            hint={t("settings.enableGenUi.hint")}
            value={savedUi.enableGenUi}
            onValueChange={(value) => {
              void updateUi({ enableGenUi: value }).then((ok) => {
                if (!ok) toast.error(bi("Couldn't save setting", "保存设置失败"));
              });
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
