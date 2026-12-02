import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { Bot, LibraryMcpServer } from "../../shared/bot";
import { mcpServerTested, mcpTarget } from "../../shared/library";
import { mcpProbeRpc } from "../../shared/rpc";
import { relativeTime } from "../../shared/time";
import { errorText, MONO_FONT, MONO_PROPS } from "../native";
import { Alert, Button, CardNote, SectionLink, SectionMeta } from "../panel/controls";
import { code, ui } from "../typography";
import { ServerSheet, type McpDraft } from "./McpSheets";
import { McpOAuth } from "./McpOAuth";
import { BotsCard, DangerZone, PageTitle } from "./parts";
import { useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

interface McpPageProps {
  colors: Colors;
  server: LibraryMcpServer;
  bots: Bot[];
  otherNames: string[];
  showTitle: boolean;
  onPatch(patch: Partial<LibraryMcpServer>): void;
  onToggleBot(bot: Bot, on: boolean): void;
  onDelete(): void;
}

/** Keys only: values are usually secrets. */
function keysHint(server: LibraryMcpServer): string | null {
  const { config } = server;
  const keys = Object.keys(config.type === "stdio" ? config.env : config.headers);
  return keys.length ? `${config.type === "stdio" ? "Environment" : "Headers"}: ${keys.join(", ")}` : null;
}

export function McpPage({ colors, server, bots, otherNames, showTitle, onPatch, onToggleBot, onDelete }: McpPageProps) {
  const { bi } = useI18n();
  const probe = useRpc(mcpProbeRpc);
  const [editing, setEditing] = useState(false);
  const [testing, setTesting] = useState(false);
  const testRequest = useRef(0);
  const testRunning = useRef(false);
  const latest = useRef(server);
  latest.current = server;
  const configKey = JSON.stringify(server.config);
  useEffect(() => {
    testRunning.current = false;
    setTesting(false);
    return () => { testRequest.current++; };
  }, [probe]);

  /** Tests the connection; `enable` turns the server on when it connects. */
  const test = async (enable = false) => {
    if (testRunning.current) return;
    const snapshot = latest.current;
    const config = JSON.stringify(snapshot.config);
    const request = ++testRequest.current;
    testRunning.current = true;
    setTesting(true);
    try {
      // OAuth credentials are looked up against the saved server, never an unsaved draft.
      const result = await probe({ config: snapshot.config, serverId: snapshot.id });
      if (request !== testRequest.current || latest.current.id !== snapshot.id || JSON.stringify(latest.current.config) !== config) return;
      const checkedAt = new Date().toISOString();
      onPatch(result.ok ? { tools: result.tools, checkError: null, checkedAt, ...(enable ? { enabled: true } : {}) } : { checkError: result.error, checkedAt });
    } catch (error) {
      if (request === testRequest.current && latest.current.id === snapshot.id && JSON.stringify(latest.current.config) === config) onPatch({ checkError: errorText(error), checkedAt: new Date().toISOString() });
    } finally {
      if (request === testRequest.current) { testRunning.current = false; setTesting(false); }
    }
  };
  const tested = mcpServerTested(server);

  const tools = server.tools ?? [];
  const toolsMeta = testing
    ? bi("Connecting...", "连接中...")
    : server.checkedAt
      ? `${server.tools ? bi("{count} tools · ", "{count} 个工具 · ", { count: tools.length }) : ""}${bi("checked {time}", "检测于 {time}", { time: relativeTime(server.checkedAt) })}`
      : "";

  return (
    <>
      {showTitle ? <PageTitle colors={colors} title={server.name} /> : null}
      {!server.enabled && !tested ? (
        <View style={{ marginBottom: 24, gap: 12 }}>
          <Alert colors={colors} variant="warning" title={bi("Test before bots use it", "启用前请先测试连接")} description={bi("New servers arrive switched off. The test starts it on this host and lists its tools; it turns on once it connects.", "新添加的服务默认关闭。测试将在本机启动并列出可用工具，连接成功后自动启用。")} />
          <View style={{ alignItems: "flex-start" }}>
            <Button colors={colors} variant="outline" icon="PlugZap" label={testing ? bi("Testing...", "测试中...") : bi("Test and turn on", "测试并启用")} disabled={testing} onPress={() => void test(true)} />
          </View>
        </View>
      ) : null}
      <SettingsSection title={bi("Server", "服务配置")}>
        <SettingsCard>
          <SettingsSwitch
            label={bi("Enabled", "已启用")}
            hint={tested ? bi("When off, no bot gets this server", "关闭后所有 Bot 都不会加载此服务") : bi("Test it to turn it on", "请先测试连接再启用")}
            value={server.enabled}
            disabled={testing}
            onValueChange={(enabled) => (enabled && !tested ? void test(true) : onPatch({ enabled }))}
          />
          <SettingsAction label={bi("Connection", "连接配置")} hint={[mcpTarget(server.config), keysHint(server)].filter(Boolean).join("\n")} actionLabel={bi("Edit", "编辑")} onPress={() => setEditing(true)} />
        </SettingsCard>
      </SettingsSection>

      {server.config.type !== "stdio" && server.config.oauth ? <McpOAuth
        key={`${server.id}:${configKey}`}
        serverId={server.id}
        onConnected={(newConnection) => void test(newConnection)}
        onDisconnected={() => {
          testRequest.current++;
          testRunning.current = false;
          setTesting(false);
          onPatch({ enabled: false, tools: null, checkedAt: null, checkError: null });
        }}
      /> : null}

      <SettingsSection
        title={bi("Tools", "可用工具")}
        info={bi('Connects the way an agent would and lists what the server offers. Use these names for "Always allowed" in a bot\'s Access settings.', "以代理实际方式连接并列出该服务提供的工具。可将工具名添加到 Bot 权限的「始终允许」列表中。")}
        trailing={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            {toolsMeta ? <SectionMeta colors={colors} text={toolsMeta} /> : null}
            {testing ? null : <SectionLink colors={colors} icon="RefreshCw" label={server.checkedAt ? bi("Test again", "重新测试") : bi("Test connection", "测试连接")} onPress={() => void test()} />}
          </View>
        }
      >
        <SettingsCard>
          {testing ? <CardNote colors={colors} loading text={bi("Starting the server and listing its tools...", "正在启动服务并获取工具列表...")} /> : null}
          {!testing && server.checkError ? <SettingsRow label={bi("Couldn't connect", "连接失败")} error={server.checkError} /> : null}
          {!testing && !server.checkError && server.tools === null ? <CardNote colors={colors} text={bi("Test the connection to see this server's tools", "请测试连接以查看可用工具")} /> : null}
          {!testing && !server.checkError && server.tools?.length === 0 ? <CardNote colors={colors} text={bi("The server lists no tools", "该服务未提供任何工具")} /> : null}
          {!testing && !server.checkError
            ? tools.map((tool) => (
                <View key={tool.name} style={{ paddingVertical: 12, paddingHorizontal: 16, gap: 4 }}>
                  <Text selectable numberOfLines={1} {...MONO_PROPS} style={{ fontFamily: MONO_FONT, fontSize: code(), color: colors.foreground }}>
                    {server.name}/{tool.name}
                  </Text>
                  {tool.description ? (
                    <Text numberOfLines={2} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                      {tool.description}
                    </Text>
                  ) : null}
                </View>
              ))
            : null}
        </SettingsCard>
      </SettingsSection>

      <BotsCard colors={colors} bots={bots} noun="server" uses={(bot) => bot.mcpServerIds.includes(server.id)} onToggle={onToggleBot} />

      <DangerZone
        label={bi("Delete server", "删除服务")}
        hint={bi("Removes it from the library and from every bot", "从技能工具库和所有 Bot 中移除")}
        actionLabel={bi("Delete", "删除")}
        confirmTitle={bi("Delete MCP server?", "删除 MCP 服务？")}
        confirmMessage={bi("Delete \"{name}\"? No bot will get it any more.", "确定删除「{name}」？之后所有 Bot 都将无法使用该服务。", { name: server.name })}
        onConfirm={onDelete}
      />

      {editing ? (
        <ServerSheet
          colors={colors}
          initial={server}
          isNew={false}
          otherNames={otherNames}
          onClose={() => setEditing(false)}
          onSave={(draft: McpDraft) => {
            setEditing(false);
            const changed = JSON.stringify(draft.config) !== JSON.stringify(server.config);
            // Wait for the saved settings to reach this page before testing or signing in.
            // An old in-flight test cannot enable or populate a newly edited connection.
            if (changed) { testRequest.current++; testRunning.current = false; setTesting(false); }
            onPatch({ ...draft, ...(changed ? { enabled: false, tools: null, checkError: null, checkedAt: null } : {}) });
          }}
        />
      ) : null}
    </>
  );
}
