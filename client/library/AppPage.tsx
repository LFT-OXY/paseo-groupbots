import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { View } from "react-native";
import { accountLabel, type AppAccount, type AppCard } from "../../shared/apps";
import type { Bot } from "../../shared/bot";
import { appsDisconnectRpc, appsRenameRpc } from "../../shared/rpc";
import { RenameDialog } from "../BotDialogs";
import { confirmDialog, errorText } from "../native";
import { Button } from "../panel/controls";
import { useAppsInvalidate } from "./apps";
import { BotsCard, PageTitle } from "./parts";
import { useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

const STATUS_TEXT: Record<AppAccount["status"], string> = {
  connected: "Connected",
  pending: "Waiting for sign-in",
  failed: "Sign-in failed or expired. Connect it again from Connected apps.",
};

interface AppPageProps {
  colors: Colors;
  app: AppCard;
  accounts: AppAccount[];
  bots: Bot[];
  showTitle: boolean;
  onToggleBot(bot: Bot, on: boolean): void;
  onDisconnected(): void;
  /** Opens a sign-in for another account of the app, named `alias`. */
  onConnect(alias: string): Promise<void>;
}

/** One connected app: its accounts (named to tell them apart) and which bots may use it. */
export function AppPage({ colors, app, accounts, bots, showTitle, onToggleBot, onDisconnected, onConnect }: AppPageProps) {
  const { bi } = useI18n();
  const disconnect = useRpc(appsDisconnectRpc);
  const rename = useRpc(appsRenameRpc);
  const invalidate = useAppsInvalidate();
  const toast = useToast();
  const [naming, setNaming] = useState<AppAccount | "new" | null>(null);
  const statusText: Record<AppAccount["status"], string> = {
    connected: bi("Connected", "已连接"),
    pending: bi("Waiting for sign-in", "等待登录"),
    failed: bi("Sign-in failed or expired. Connect it again from Connected apps.", "登录失败或已过期，请在「已连接应用」中重新连接。"),
  };

  const remove = async (account: AppAccount) => {
    const confirmed = await confirmDialog({
      title: bi("Disconnect {name}?", "断开 {name}？", { name: app.name }),
      message: bi("Bots can't use it until it's connected again. Composio revokes the sign-in.", "断开后 Bot 将无法使用该应用，Composio 会撤销授权。"),
      confirmLabel: bi("Disconnect", "断开连接"),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await disconnect({ accountId: account.id });
      await invalidate();
      if (accounts.length === 1) onDisconnected();
    } catch (error) {
      toast.error(bi("Couldn't disconnect: {error}", "断开连接失败：{error}", { error: errorText(error) }));
    }
  };

  return (
    <>
      {showTitle ? <PageTitle colors={colors} title={app.name} /> : null}
      <SettingsSection title={bi("Accounts", "账号列表")} info={bi("The sign-ins Composio keeps for this app on this host. Name them to tell them apart; bots pick an account by its name.", "该应用在本机通过 Composio 保存的登录账号。可重命名以区分不同账号。")}>
        <SettingsCard>
          {accounts.map((account) => (
            <SettingsRow key={account.id} label={accountLabel(account, app.name)} hint={[account.alias ? account.name : null, statusText[account.status]].filter(Boolean).join(" · ")}>
              <View style={{ flexDirection: "row", gap: 4 }}>
                <Button colors={colors} variant="ghost" size="xs" label={bi("Rename", "重命名")} onPress={() => setNaming(account)} />
                <Button colors={colors} variant="ghost" size="xs" label={bi("Disconnect", "断开")} onPress={() => void remove(account)} />
              </View>
            </SettingsRow>
          ))}
          <SettingsAction label={bi("Add another account", "添加另一个账号")} hint={bi("Sign in with a second account, like a work and a personal one", "登录第二个账号（如工作账号与个人账号）")} actionLabel={bi("Connect", "连接")} onPress={() => setNaming("new")} />
        </SettingsCard>
      </SettingsSection>
      <BotsCard colors={colors} bots={bots} noun="app" uses={(bot) => bot.apps.includes(app.slug)} onToggle={onToggleBot} />
      {naming ? (
        <RenameDialog
          colors={colors}
          title={naming === "new" ? bi("Add another {name} account", "添加另一个 {name} 账号", { name: app.name }) : bi("Name this account", "重命名账号")}
          initialValue={naming === "new" ? "" : (naming.alias ?? "")}
          placeholder={bi("work", "工作")}
          submitLabel={naming === "new" ? bi("Continue", "继续") : bi("Save", "保存")}
          onClose={() => setNaming(null)}
          onSubmit={async (alias) => {
            if (naming === "new") await onConnect(alias);
            else {
              await rename({ accountId: naming.id, alias });
              await invalidate();
            }
            setNaming(null);
          }}
        />
      ) : null}
    </>
  );
}
