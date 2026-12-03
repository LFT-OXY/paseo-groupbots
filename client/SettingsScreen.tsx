import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { DEFAULT_BOT_LIST_UI, type BotListUi, type ChatDensity } from "../shared/bot";
import type { LanguagePreference } from "../shared/i18n";
import { setLanguagePreference, syncLanguagePreference, useHostI18nScope, useI18n } from "./i18n";
import { ui, useTypeScale } from "./typography";
import { commitLanguageChange } from "./ui-state";
import { useBotSettings } from "./useBotSettings";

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

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: 20, gap: 20, maxWidth: 680, width: "100%", alignSelf: "center" }}
    >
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
