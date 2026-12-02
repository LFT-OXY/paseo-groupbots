import { SettingsCard, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import type { BotDefaults } from "../shared/bot";
import { useBotHost, useProviders } from "./data";
import { useI18n } from "./i18n";

export function NewBotDefaults({ localHost, defaults, onChange, trailing }: { localHost: { id: string; label: string }; defaults: BotDefaults; onChange(patch: Partial<BotDefaults>): void; trailing?: ReactNode }) {
  const { bi } = useI18n();
  const providers = useProviders(useBotHost(null, localHost));
  const provider = providers.data?.find((entry) => entry.provider === defaults.provider);
  const models = (provider?.models ?? []).filter((model) => model.isSelectable !== false);
  const thinking = (models.find((model) => model.id === defaults.model) ?? models.find((model) => model.isDefault))?.thinkingOptions ?? [];
  return (
    <SettingsSection title={bi("Defaults for new bots", "新建 Bot 默认配置")} trailing={trailing} info={bi("The agent a new bot starts with, whether it starts blank, from a role or from a preset. Change it per bot under Model and Permissions.", "新建空白 Bot、从模板或预设创建时使用的默认代理配置。创建后可在单个 Bot 的「模型」与「安全与权限」中修改。")}>
      <SettingsCard>
        <SettingsSelect
          label={bi("Provider", "服务商")}
          hint={defaults.provider ? undefined : bi("Claude when it's ready, otherwise the first ready provider", "优先使用就绪的 Claude，否则使用首个就绪服务商")}
          value={defaults.provider}
          options={[{ label: bi("Automatic", "自动"), value: "" }, ...(providers.data ?? []).map((entry) => ({ label: (entry.label ?? entry.provider) + (entry.status === "ready" ? "" : ` (${entry.status})`), value: entry.provider }))]}
          onValueChange={(value) => onChange({ provider: value, model: null, modeId: null, thinkingOptionId: null })}
        />
        {provider ? (
          <>
            <SettingsSelect label={bi("Model", "模型")} value={defaults.model ?? ""} options={[{ label: bi("Default", "默认"), value: "" }, ...models.map((entry) => ({ label: entry.label, value: entry.id }))]} onValueChange={(value) => onChange({ model: value || null, thinkingOptionId: null })} />
            <SettingsSelect label={bi("Mode", "权限模式")} value={defaults.modeId ?? ""} options={[{ label: bi("Default", "默认"), value: "" }, ...(provider.modes ?? []).map((mode) => ({ label: mode.label, value: mode.id }))]} onValueChange={(value) => onChange({ modeId: value || null })} />
            {thinking.length ? <SettingsSelect label={bi("Thinking", "思考强度")} value={defaults.thinkingOptionId ?? ""} options={[{ label: bi("Default", "默认"), value: "" }, ...thinking.map((option) => ({ label: option.label, value: option.id }))]} onValueChange={(value) => onChange({ thinkingOptionId: value || null })} /> : null}
          </>
        ) : null}
        <SettingsSelect
          label={bi("Contact other bots", "联系其他 Bot")}
          value={defaults.contactBots}
          options={[
            { label: bi("Ask first", "先询问"), value: "ask" },
            { label: bi("Allowed", "允许"), value: "allow" },
            { label: bi("Off", "关闭"), value: "off" },
          ]}
          onValueChange={(contactBots) => onChange({ contactBots })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
