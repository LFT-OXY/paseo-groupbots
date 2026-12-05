import type { PluginTheme } from "@getpaseo/plugin";
import { Text } from "react-native";
import type { BotDefaults } from "../shared/bot";
import { useBotHost, useProviders } from "./data";
import { useI18n } from "./i18n";
import { ui } from "./typography";
import { Card, Dropdown, FieldRow, Segmented, SectionHeader } from "./ui/sheet-controls";

type Colors = PluginTheme["colors"];
export type ModelValue = Pick<BotDefaults, "provider" | "model" | "modeId" | "thinkingOptionId">;

/**
 * 新建 Bot 弹窗右栏常驻的「模型」分区：服务商、模型、思考强度（所选模型支持时才显示）、权限模式。
 * 默认值来自上次创建时的设置（BotDefaults），由调用方在创建时写回。
 */
export function NewBotModelSection({ colors, localHost, value, onChange, narrow, meta }: { colors: Colors; localHost: { id: string; label: string }; value: ModelValue; onChange(patch: Partial<ModelValue>): void; narrow?: boolean; meta?: string }) {
  const { t } = useI18n();
  const providers = useProviders(useBotHost(null, localHost));
  const entries = providers.data ?? [];
  const provider = entries.find((entry) => entry.provider === value.provider);
  const models = (provider?.models ?? []).filter((model) => model.isSelectable !== false);
  const thinking = (models.find((model) => model.id === value.model) ?? models.find((model) => model.isDefault))?.thinkingOptions ?? [];
  const notReady = entries.filter((entry) => entry.status !== "ready");
  return (
    <>
      <SectionHeader colors={colors} title={t("newBot.section.model")} meta={meta} />
      <Card colors={colors} testID="new-bot-model">
        <FieldRow colors={colors} label={t("newBot.provider")} narrow={narrow} first>
          <Segmented
            colors={colors}
            label={t("newBot.provider")}
            value={value.provider}
            options={[
              { value: "", label: t("newBot.providerAuto") },
              ...entries.map((entry) => ({ value: entry.provider, label: entry.label ?? entry.provider, disabled: entry.status !== "ready", note: entry.status === "ready" ? undefined : t("newBot.providerUnavailable") })),
            ]}
            onChange={(next) => onChange({ provider: next, model: null, modeId: null, thinkingOptionId: null })}
          />
          {!value.provider ? <Hint colors={colors} text={t("newBot.providerAutoHint")} /> : null}
          {notReady.length ? <Hint colors={colors} text={t("newBot.providerUnavailableHint", { names: notReady.map((entry) => entry.label ?? entry.provider).join(t("newBot.listSeparator")) })} /> : null}
        </FieldRow>
        {provider ? (
          <>
            <FieldRow colors={colors} label={t("newBot.model")} narrow={narrow}>
              <Dropdown
                colors={colors}
                testID="new-bot-model-select"
                label={t("newBot.model")}
                narrow={narrow}
                value={value.model ?? ""}
                options={[{ value: "", label: t("newBot.defaultOption") }, ...models.map((model) => ({ value: model.id, label: model.label ?? model.id }))]}
                onChange={(next) => onChange({ model: next || null, thinkingOptionId: null })}
              />
            </FieldRow>
            {thinking.length ? (
              <FieldRow colors={colors} label={t("newBot.thinking")} narrow={narrow}>
                <Segmented
                  colors={colors}
                  label={t("newBot.thinking")}
                  value={value.thinkingOptionId ?? ""}
                  options={[{ value: "", label: t("newBot.defaultOption") }, ...thinking.map((option) => ({ value: option.id, label: option.label }))]}
                  onChange={(next) => onChange({ thinkingOptionId: next || null })}
                />
              </FieldRow>
            ) : null}
            <FieldRow colors={colors} label={t("newBot.mode")} narrow={narrow}>
              <Dropdown
                colors={colors}
                testID="new-bot-mode-select"
                label={t("newBot.mode")}
                narrow={narrow}
                value={value.modeId ?? ""}
                options={[{ value: "", label: t("newBot.defaultOption") }, ...(provider.modes ?? []).map((mode) => ({ value: mode.id, label: mode.label }))]}
                onChange={(next) => onChange({ modeId: next || null })}
              />
            </FieldRow>
          </>
        ) : null}
      </Card>
    </>
  );
}

function Hint({ colors, text }: { colors: Colors; text: string }) {
  return <Text style={{ fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>{text}</Text>;
}
