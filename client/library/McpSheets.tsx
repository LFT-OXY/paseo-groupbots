import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsAction, SettingsCard, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { formatPairs, joinArgs, MCP_NAME, RESERVED_MCP_NAMES, parseMcpJson, parsePairs, splitArgs, type BotMcpServer, type LibraryMcpServer, type McpServerConfig } from "../../shared/bot";
import { PASEO_MCP_NAME } from "../../shared/paseo-tools";
import { mcpSourcesRpc } from "../../shared/rpc";
import { Button, FormTextArea, InputField, SheetFooter, TextAreaField } from "../panel/controls";
import { ui } from "../typography";
import { useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

/** The editable part of a library MCP server. */
export type McpDraft = Pick<LibraryMcpServer, "name" | "description" | "config">;

export const BLANK_SERVER: McpDraft = { name: "", description: "", config: { type: "stdio", command: "", args: [], env: {} } };

const URL_PATTERN = /^https?:\/\/\S+$/i;

interface ServerSheetProps {
  colors: Colors;
  initial: McpDraft;
  isNew: boolean;
  /** Names of the library's other servers; a server name must be unique. */
  otherNames: string[];
  onClose(): void;
  onSave(server: McpDraft): void;
}

/** Adds or edits one MCP server: name, how to start or reach it, and its env vars or headers. */
export function ServerSheet({ colors, initial, isNew, otherNames, onClose, onSave }: ServerSheetProps) {
  const { bi } = useI18n();
  const [server, setServer] = useState<McpDraft>(() => JSON.parse(JSON.stringify(initial)) as McpDraft);
  const { config } = server;
  const [pairsText, setPairsText] = useState(() => formatPairs(config.type === "stdio" ? config.env : config.headers));
  const setConfig = (next: McpServerConfig) => setServer({ ...server, config: next });
  const setType = (type: McpServerConfig["type"]) => {
    if (type === config.type) return;
    const next: McpServerConfig =
      type === "stdio" ? { type, command: "", args: [], env: {} } : { type, url: config.type === "stdio" ? "" : config.url, headers: config.type === "stdio" ? {} : config.headers, ...(config.type !== "stdio" && config.oauth !== undefined ? { oauth: config.oauth } : {}) };
    setConfig(next);
    setPairsText(formatPairs(next.type === "stdio" ? next.env : next.headers));
  };

  const name = server.name.trim();
  const nameError = !name
    ? null
    : !MCP_NAME.test(name)
      ? "Use letters, numbers, dashes and underscores"
      : RESERVED_MCP_NAMES.includes(name)
        ? `"${name}" is taken by ${name === PASEO_MCP_NAME ? "Paseo's own tools" : "connected apps"}`
        : otherNames.includes(name)
          ? `"${name}" is already in the library`
          : null;
  const urlError = config.type !== "stdio" && config.url.trim() && !URL_PATTERN.test(config.url.trim()) ? "Use an http:// or https:// URL" : null;
  const complete = !!name && (config.type === "stdio" ? !!config.command.trim() : !!config.url.trim());
  const canSave = complete && !nameError && !urlError;

  return (
    <Modal title={isNew ? bi("New MCP server", "新建 MCP 服务") : bi("Edit MCP server", "编辑 MCP 服务")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content contentContainerStyle={{ gap: 0 }}>
        <View style={{ marginBottom: 24 }}>
          <SettingsCard>
            <InputField colors={colors} label={bi("Name", "名称")} hint={bi("Agents see its tools as name/tool", "代理中显示为 name/tool")} error={nameError} initialValue={server.name} placeholder="gmail" onChangeText={(text) => setServer({ ...server, name: text })} />
            <InputField colors={colors} label={bi("Description", "描述")} initialValue={server.description} placeholder={bi("What it's for", "简述用途")} onChangeText={(description) => setServer({ ...server, description })} />
            <SettingsSelect
              label={bi("Transport", "传输方式")}
              value={config.type}
              options={[
                { label: bi("Local command (stdio)", "本地命令 (stdio)"), value: "stdio" },
                { label: "Streamable HTTP", value: "http" },
                { label: "SSE", value: "sse" },
              ]}
              onValueChange={setType}
            />
            {config.type === "stdio" ? (
              <InputField colors={colors} key="command" label={bi("Command", "启动命令")} monospace autoCapitalize="none" autoCorrect={false} initialValue={config.command} placeholder="npx" onChangeText={(command) => setConfig({ ...config, command })} />
            ) : (
              <InputField colors={colors} key={`url-${config.type}`} label="URL" error={urlError} initialValue={config.url} placeholder="https://example.com/mcp" onChangeText={(url) => setConfig({ ...config, url: url.trim() })} />
            )}
            {config.type !== "stdio" ? <SettingsSelect
              label={bi("Authentication", "鉴权方式")}
              value={config.oauth ? "oauth" : "headers"}
              options={[{ label: bi("Headers or no authentication", "请求头或无鉴权"), value: "headers" }, { label: bi("OAuth sign-in", "OAuth 登录"), value: "oauth" }]}
              hint={config.oauth ? bi("Save this server, then connect your account. OAuth credentials stay on the host.", "保存后即可连接账号，OAuth 凭据仅保存在宿主机。") : bi("Add any required authentication in Headers below.", "如有需要，请在下方请求头中填写认证信息。")}
              onValueChange={(value) => setConfig({ ...config, oauth: value === "oauth" })}
            /> : null}
            {config.type === "stdio" ? (
              <InputField colors={colors}
                key="args"
                label={bi("Arguments", "命令参数")}
                monospace
                autoCapitalize="none"
                autoCorrect={false}
                hint={bi("Separated by spaces. Quote arguments that contain spaces.", "以空格分隔；包含空格的参数请用引号包裹。")}
                initialValue={joinArgs(config.args)}
                placeholder="-y @modelcontextprotocol/server-memory"
                onChangeText={(text) => setConfig({ ...config, args: splitArgs(text) })}
              />
            ) : null}
            <TextAreaField
              key={config.type === "stdio" ? "env" : "headers"}
              colors={colors}
              monospace
              label={config.type === "stdio" ? bi("Environment", "环境变量") : bi("Headers", "请求头")}
              hint={config.type !== "stdio" && config.oauth ? bi("Optional additional headers, one KEY=value per line. OAuth supplies Authorization.", "可选附加请求头，每行一个 KEY=value（OAuth 会自动注入 Authorization）。") : bi("KEY=value, one per line", "每行一个 KEY=value")}
              value={pairsText}
              onChangeText={(text) => {
                setPairsText(text);
                const pairs = parsePairs(text);
                setConfig(config.type === "stdio" ? { ...config, env: pairs } : { ...config, headers: pairs });
              }}
              autoCapitalize="none"
              autoCorrect={false}
              minHeight={72}
              placeholder={config.type === "stdio" ? "API_KEY=..." : "Authorization=Bearer ..."}
            />
          </SettingsCard>
        </View>
        <SheetFooter>
          <Button colors={colors} size="md" label={bi("Cancel", "取消")} onPress={onClose} style={{ flex: 1 }} />
          <Button
            colors={colors}
            size="md"
            variant="default"
            label={isNew ? bi("Add server", "添加服务") : bi("Save changes", "保存更改")}
            disabled={!canSave}
            onPress={() => onSave({ ...server, name, description: server.description.trim() })}
            style={{ flex: 1 }}
          />
        </SheetFooter>
      </Modal.Content>
    </Modal>
  );
}

/**
 * Adds servers from an `{"mcpServers": {...}}` block: pasted, or read from
 * Claude Code, Claude Desktop or Cursor on this computer. They arrive off.
 */
export function ImportSheet({ colors, onClose, onImport }: { colors: Colors; onClose(): void; onImport(servers: BotMcpServer[]): void }) {
  const { bi } = useI18n();
  const [json, setJson] = useState("");
  const [error, setError] = useState<string | null>(null);
  const readSources = useRpc(mcpSourcesRpc);
  const sources = useQuery({ queryKey: ["paseo-bots", "mcp-sources"], queryFn: () => readSources({}) });
  return (
    <Modal title={bi("Import MCP servers", "导入 MCP 服务")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content contentContainerStyle={{ gap: 0 }}>
        {sources.data?.sources.length ? (
          <SettingsSection title={bi("On this computer", "本机已配置")} info={bi("Servers other apps have set up here. Pick one to review its JSON before adding.", "检测到本机其他应用已配置的 MCP 服务，点击载入后可预览导入。")}>
            <SettingsCard>
              {sources.data.sources.map((source) => (
                <SettingsAction
                  key={source.label}
                  label={source.label}
                  hint={bi("{count} {unit}", "{count} 个服务", { count: source.count, unit: source.count === 1 ? "server" : "servers" })}
                  actionLabel={bi("Use", "载入")}
                  onPress={() => {
                    setJson(source.json);
                    setError(null);
                  }}
                />
              ))}
            </SettingsCard>
          </SettingsSection>
        ) : null}
        <SettingsSection title="JSON" info='Paste {"mcpServers": {...}} from Claude Code, Cursor or a .mcp.json file. Servers arrive switched off until a test connects to them; a name that is already taken gets a number added.'>
          <FormTextArea
            colors={colors}
            monospace
            accessibilityLabel="MCP JSON"
            value={json}
            onChangeText={(text) => {
              setJson(text);
              setError(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            minHeight={160}
            placeholder='{"mcpServers": {"fetch": {"command": "uvx", "args": ["mcp-server-fetch"]}}}'
          />
          {error ? (
            <Text accessibilityRole="alert" style={{ fontSize: ui(12), color: colors.statusDanger, marginLeft: 4 }}>
              {error}
            </Text>
          ) : null}
        </SettingsSection>
        <SheetFooter>
          <Button colors={colors} size="md" label={bi("Cancel", "取消")} onPress={onClose} style={{ flex: 1 }} />
          <Button
            colors={colors}
            size="md"
            variant="default"
            label={bi("Add servers", "添加服务")}
            disabled={!json.trim()}
            onPress={() => {
              try {
                onImport(parseMcpJson(json));
              } catch (caught) {
                setError((caught instanceof Error ? caught.message : String(caught)).replace(/\.$/, ""));
              }
            }}
            style={{ flex: 1 }}
          />
        </SheetFooter>
      </Modal.Content>
    </Modal>
  );
}
