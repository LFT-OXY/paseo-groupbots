import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { View } from "react-native";
import { accountLabel, type AppAccount } from "../../shared/apps";
import type { AppRule } from "../../shared/bot";
import { appsToolsRpc } from "../../shared/rpc";
import { APPS_KEY } from "../library/apps";
import { errorText } from "../native";
import { Button, CardNote, SearchField, SectionMeta, SheetActions } from "./controls";
import { useI18n } from "../i18n";

type Colors = PluginTheme["colors"];
type Mode = "all" | "read" | "chosen";

/**
 * How one bot may use one connected app: the account it's kept to, and all of
 * the app's tools, the read-only ones or chosen ones. The relay enforces both.
 */
export function AppAccessSheet({
  colors,
  app,
  accounts,
  rule,
  onClose,
  onSave,
}: {
  colors: Colors;
  app: { slug: string; name: string };
  /** The app's connected accounts. */
  accounts: readonly AppAccount[];
  rule: AppRule | undefined;
  onClose(): void;
  onSave(rule: AppRule): void;
}) {
  const { bi } = useI18n();
  const appTools = useRpc(appsToolsRpc);
  const tools = useQuery({ queryKey: [...APPS_KEY, "tools", app.slug], queryFn: () => appTools({ slug: app.slug }), staleTime: 10 * 60_000 });
  const list = tools.data?.tools ?? [];
  // An account that has since been disconnected reads as any account.
  const [account, setAccount] = useState(accounts.some((entry) => entry.id === rule?.account) ? rule!.account : null);
  const [mode, setMode] = useState<Mode>(Array.isArray(rule?.tools) ? "chosen" : (rule?.tools ?? "all"));
  const [chosen, setChosen] = useState<string[]>(Array.isArray(rule?.tools) ? rule.tools : []);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle ? list.filter((tool) => tool.name.toLowerCase().includes(needle) || tool.slug.toLowerCase().includes(needle)) : list;
  const readOnly = list.filter((tool) => tool.readOnly);

  const pick = (next: Mode) => {
    // Choosing tools starts from the read-only ones.
    if (next === "chosen" && chosen.length === 0) setChosen(readOnly.map((tool) => tool.slug));
    setMode(next);
  };

  return (
    <Modal title={app.name} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content contentContainerStyle={{ gap: 0 }}>
        {accounts.length > 1 ? (
          <SettingsSection title={bi("Account", "账号")} info={bi("With any account, the bot picks one by its name.", "选择任意账号时，Bot 会按名称自动挑选。")}>
            <SettingsCard>
              <SettingsSelect
                label={bi("Account", "账号")}
                value={account ?? ""}
                options={[{ label: bi("Any account", "任意账号"), value: "" }, ...accounts.map((entry) => ({ label: accountLabel(entry, app.name), value: entry.id }))]}
                onValueChange={(value) => setAccount(value || null)}
              />
            </SettingsCard>
          </SettingsSection>
        ) : null}
        <SettingsSection title={bi("Tools", "工具权限")} info={bi("Read-only allows the tools Composio marks as only reading, including ones it adds later.", "仅只读模式只允许调用 Composio 标记为只读的工具。")}>
          <SettingsCard>
            <SettingsSelect
              label={bi("Allowed tools", "允许的工具")}
              hint={mode === "read" && tools.data ? bi("{read} of {total} tools", "{read} / {total} 个工具", { read: readOnly.length, total: list.length }) : undefined}
              value={mode}
              options={[
                { label: bi("All tools", "全部工具"), value: "all" },
                { label: bi("Read-only", "仅只读"), value: "read" },
                { label: bi("Chosen tools", "自定义选择"), value: "chosen" },
              ]}
              onValueChange={(value) => pick(value as Mode)}
            />
          </SettingsCard>
        </SettingsSection>
        {mode === "chosen" ? (
          <SettingsSection title={bi("Chosen tools", "已选工具")} trailing={tools.data ? <SectionMeta colors={colors} text={`${chosen.length} / ${list.length}`} /> : undefined}>
            {list.length > 12 ? (
              <View style={{ marginBottom: 12 }}>
                <SearchField colors={colors} value={query} onChangeText={setQuery} placeholder={bi("Search {name} tools", "搜索 {name} 工具", { name: app.name })} />
              </View>
            ) : null}
            <SettingsCard>
              {tools.isLoading ? <CardNote colors={colors} loading text={bi("Loading tools...", "正在加载工具...")} /> : null}
              {tools.error ? <CardNote colors={colors} text={errorText(tools.error)} /> : null}
              {tools.data && shown.length === 0 ? <CardNote colors={colors} text={needle ? bi("No tools match", "没有匹配的工具") : bi("This app has no tools", "该应用没有可用工具")} /> : null}
              {shown.map((tool) => (
                <SettingsSwitch
                  key={tool.slug}
                  label={tool.name}
                  hint={tool.readOnly ? `${tool.slug} · ${bi("read-only", "只读")}` : tool.slug}
                  value={chosen.includes(tool.slug)}
                  onValueChange={(on) => setChosen((current) => (on ? [...current, tool.slug] : current.filter((slug) => slug !== tool.slug)))}
                />
              ))}
            </SettingsCard>
          </SettingsSection>
        ) : null}
        <SheetActions>
          <Button colors={colors} variant="ghost" label={bi("Cancel", "取消")} onPress={onClose} />
          <Button colors={colors} variant="default" label={bi("Save", "保存")} disabled={mode === "chosen" && chosen.length === 0} onPress={() => onSave({ tools: mode === "chosen" ? chosen : mode, account })} />
        </SheetActions>
      </Modal.Content>
    </Modal>
  );
}
