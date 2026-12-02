import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { matchesQuery } from "../../shared/library";
import { appsRemoveKeyRpc, appsLoginRpc, appsCancelLoginRpc } from "../../shared/rpc";
import { Button, CardNote, RowText, SearchField, SectionMeta, StatusBadge } from "../panel/controls";
import { useAppsAccounts, useAppsCatalog, useAppsInvalidate, useAppsStatus } from "./apps";
import { AppLogo, DangerZone, PageTitle } from "./parts";
import { errorText } from "../native";
import { useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

/** Rows rendered at once; the catalog runs past a thousand apps, so search narrows it. */
const SHOWN = 50;

interface AppsPageProps {
  colors: Colors;
  showTitle: boolean;
  /** App whose sign-in is open in the browser. */
  pending: string | null;
  onConnect(slug: string): void;
}

/** Composio setup, then the app catalog with a Connect button per app. */
export function AppsPage({ colors, showTitle, pending, onConnect }: AppsPageProps) {
  const { bi } = useI18n();
  const status = useAppsStatus();
  const configured = status.data?.configured ?? false;
  const invalidate = useAppsInvalidate();
  const email = status.data?.account?.email;
  const organization = status.data?.account?.organization;
  useEffect(() => {
    if (configured) void invalidate();
  }, [configured, email, organization]);
  return (
    <>
      {showTitle ? <PageTitle colors={colors} title={bi("Connected apps", "已连接应用")} /> : null}
      {status.isError ? <SettingsRow label={bi("Couldn't load Composio status", "无法加载 Composio 状态")} error={errorText(status.error)} /> : null}
      {status.isLoading ? <CardNote colors={colors} loading text={bi("Loading...", "加载中...")} /> : configured ? <Catalog colors={colors} pending={pending} onConnect={onConnect} accountLabel={status.data?.account ? `${status.data.account.email} · ${status.data.account.organization}` : null} /> : <Setup colors={colors} />}
    </>
  );
}

function Setup({ colors, legacy = false }: { colors: Colors; legacy?: boolean }) {
  const { bi } = useI18n();
  const startLogin = useRpc(appsLoginRpc);
  const cancelLogin = useRpc(appsCancelLoginRpc);
  const status = useAppsStatus();
  const invalidate = useAppsInvalidate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const login = status.data?.login;
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await startLogin({});
      await invalidate();
      await openExternalUrl(next.url);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    setBusy(true);
    setError(null);
    try {
      await cancelLogin({});
      await invalidate();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsSection
      title="Composio"
      info={legacy
        ? bi("This host uses a saved project key. Sign in to switch to your personal Composio account and its apps. Existing project connections stay in their original project.", "当前宿主机正在使用已保存的项目密钥。登录后可切换至个人 Composio 账号及其应用。")
        : bi("Sign in to your Composio account in your browser, then choose which apps your bots can use. Your credentials stay on this host.", "在浏览器中登录 Composio 账号后，即可选择供 Bot 使用的外部应用。凭据仅保存在本机。")}
    >
      <SettingsCard>
        {login ? (
          <>
            <SettingsRow label={bi("Waiting for Composio approval", "等待 Composio 授权确认")} hint={bi("Check that the browser shows code {code}. Sign-in expires at {time}.", "请核对浏览器中显示的代码 {code}，登录将于 {time} 过期。", { code: login.code, time: new Date(login.expiresAt).toLocaleTimeString() })} />
            <SettingsAction label={bi("Continue sign-in", "继续登录")} actionLabel={bi("Open browser", "打开浏览器")} onPress={() => void openExternalUrl(login.url).catch((caught) => setError(errorText(caught)))} />
            <SettingsAction label={bi("Cancel sign-in", "取消登录")} actionLabel={bi("Cancel", "取消")} disabled={busy} onPress={() => void cancel()} />
          </>
        ) : (
          <SettingsAction label={bi("Sign in to Composio", "登录 Composio")} hint={bi("Approve access in your browser", "在浏览器中完成授权")} actionLabel={busy ? bi("Opening...", "打开中...") : bi("Sign in", "登录")} disabled={busy} onPress={() => void start()} />
        )}
        {error || status.data?.loginError ? <SettingsRow label={bi("Couldn't sign in", "登录失败")} error={error ?? status.data?.loginError ?? undefined} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function Catalog({ colors, pending, onConnect, accountLabel }: { colors: Colors; pending: string | null; onConnect(slug: string): void; accountLabel: string | null }) {
  const { bi } = useI18n();
  const catalog = useAppsCatalog(true);
  const accounts = useAppsAccounts(true, pending !== null);
  const removeKey = useRpc(appsRemoveKeyRpc);
  const invalidate = useAppsInvalidate();
  const [query, setQuery] = useState("");
  const apps = catalog.data?.apps ?? [];
  const connected = new Set((accounts.data?.accounts ?? []).filter((account) => account.status === "connected").map((account) => account.slug));
  const matches = apps.filter((app) => matchesQuery(query, app.name, app.slug, app.description));
  const shown = matches.slice(0, SHOWN);

  return (
    <>
      {!accountLabel ? <Setup colors={colors} legacy /> : null}
      <View style={{ marginBottom: 12 }}>
        <SearchField colors={colors} value={query} onChangeText={setQuery} placeholder={bi("Search apps", "搜索应用")} />
      </View>
      <SettingsSection title={bi("Apps", "应用目录")} trailing={apps.length ? <SectionMeta colors={colors} text={bi("{count} apps", "{count} 个应用", { count: apps.length.toLocaleString() })} /> : undefined}>
        <SettingsCard>
          {catalog.isLoading ? <CardNote colors={colors} loading text={bi("Loading apps...", "正在加载应用...")} /> : null}
          {catalog.isError ? <SettingsRow label={bi("Couldn't load the apps", "无法加载应用列表")} error={catalog.error instanceof Error ? catalog.error.message : String(catalog.error)} /> : null}
          {!catalog.isLoading && !catalog.isError && matches.length === 0 ? <CardNote colors={colors} text={query.trim() ? bi("No apps match \"{query}\"", "没有匹配「{query}」的应用", { query: query.trim() }) : bi("No apps", "暂无应用")} /> : null}
          {shown.map((app) => (
            <View key={app.slug} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 16, minHeight: 56 }}>
              <AppLogo colors={colors} app={app} />
              <RowText colors={colors} label={app.name} hint={app.description || null} hintLines={1} />
              {connected.has(app.slug) ? (
                <StatusBadge colors={colors} label={bi("Connected", "已连接")} variant="success" />
              ) : (
                <Button colors={colors} variant="outline" label={pending === app.slug ? bi("Waiting...", "等待中...") : bi("Connect", "连接")} loading={pending === app.slug} disabled={pending !== null && pending !== app.slug} onPress={() => onConnect(app.slug)} />
              )}
            </View>
          ))}
          {matches.length > SHOWN ? <CardNote colors={colors} text={bi("Showing {shown} of {total}. Search to find more.", "当前显示 {shown} / {total} 个，请搜索查看更多。", { shown: SHOWN, total: matches.length.toLocaleString() })} /> : null}
        </SettingsCard>
      </SettingsSection>
      <DangerZone
        label={bi("Composio account", "Composio 账号")}
        hint={accountLabel ?? bi("Connected with a saved project key", "已通过项目密钥连接")}
        actionLabel={bi("Sign out", "退出登录")}
        confirmTitle={bi("Sign out of Composio?", "退出 Composio 登录？")}
        confirmMessage={bi("Bots lose access to connected apps on this host until you sign in again. Your app connections stay in Composio.", "退出后，本机 Bot 将暂时无法访问已连接应用，直到重新登录。")}
        onConfirm={() => void removeKey({}).then(invalidate)}
      />
    </>
  );
}
