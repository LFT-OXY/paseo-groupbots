import { useHosts, useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { APPS_MCP_NAME } from "../../shared/apps";
import { botMcpServers, toolGrants } from "../../shared/bot";
import { TOOLS_MCP_NAME } from "../../shared/bot-tools";
import { commandListRpc, commandRemoveRpc } from "../../shared/rpc";
import { useAgentProfiles, useBotHost, useHostWorkspaces, usePaseoTools, useProviders } from "../data";
import { errorText } from "../native";
import type { PanelProps } from "./BotPanel";
import { AdvancedToggle, CardNote, DrillRow, InputField, SectionMeta, StatusBadge, TextAreaField } from "./controls";
import { AppsPicker } from "./AppsPicker";
import { LibraryPicker } from "./LibraryPicker";
import { useI18n } from "../i18n";

const MANAGED = "__managed__";
/** Shown by a select whose value isn't one of its options (SettingsSelect displays the raw value). */
const CUSTOM = "Custom";
const ABSOLUTE_PATH = /^(\/|~(\/|$)|[A-Za-z]:[\\/]|\\\\)/;

// ---------------------------------------------------------------- access

export function AccessSection(props: PanelProps) {
  const { bi } = useI18n();
  const { colors, bot, localHost, onPatch } = props;
  // A folder or grants already set count as in use, so they show.
  const [advanced, setAdvanced] = useState(bot.cwd !== null || bot.alwaysAllow.length > 0);
  return (
    <>
      <PaseoToolsSection colors={colors} bot={bot} localHost={localHost} />
      <LibraryPicker {...props} kind="mcp" title={bi("MCP servers", "MCP 服务")} info={bi("Added on top of the MCP servers the provider already loads. Paseo's own tools are always included. Add and edit servers in Skills & Tools.", "在模型服务商默认加载的 MCP 服务基础上额外挂载。可在「技能与工具」中添加或编辑。")} />
      <AppsPicker colors={colors} bot={bot} localHost={localHost} onPatch={onPatch} />
      <AdvancedToggle colors={colors} open={advanced} onToggle={() => setAdvanced(!advanced)} />
      {advanced ? (
        <>
          <FolderSection {...props} />
          <GrantsSection {...props} />
        </>
      ) : null}
    </>
  );
}

function FolderSection({ colors, bot, localHost, onPatch }: PanelProps) {
  const { bi } = useI18n();
  const host = useBotHost(bot.hostId, localHost);
  const workspaces = useHostWorkspaces(host);
  const [pathText, setPathText] = useState(bot.cwd ?? "");
  // Picking a folder from the list rewrites the path field; remounting resets its text.
  const [pathKey, setPathKey] = useState(0);
  const options = [
    ...(host.isLocal ? [{ label: bi("Shared", "共享目录"), value: MANAGED }] : []),
    ...(workspaces.data ?? []).map((workspace) => ({ label: workspace.label, value: workspace.directory })),
  ];
  const folderValue = bot.cwd === null ? (host.isLocal ? MANAGED : bi("Choose a folder", "选择目录")) : options.some((option) => option.value === bot.cwd) ? bot.cwd : CUSTOM;
  const pathError = pathText.trim() && !ABSOLUTE_PATH.test(pathText.trim()) ? bi("Use an absolute path", "请填写绝对路径") : null;
  return (
    <SettingsSection title={bi("Working folder", "工作目录")} info={bi("Where the bot's chats run. The shared folder keeps every bot chat in one Bots workspace.", "Bot 会话的运行目录。使用共享目录会将所有 Bot 会话归入同一个 Bots 工作区。")}>
      <SettingsCard>
        <SettingsSelect
          label={bi("Folder", "目录")}
          value={folderValue}
          options={options}
          onValueChange={(next) => {
            const cwd = next === MANAGED ? null : next;
            onPatch({ cwd });
            setPathText(cwd ?? "");
            setPathKey((key) => key + 1);
          }}
        />
        <InputField
          colors={colors}
          key={pathKey}
          label={bi("Path", "路径")}
          hint={host.isLocal ? bi("Empty uses the shared Bots folder", "留空则使用共享 Bots 目录") : bi("A folder on the bot's host", "Bot 所在宿主机上的目录路径")}
          error={pathError}
          initialValue={pathText}
          placeholder={host.isLocal ? bi("Shared Bots folder", "共享 Bots 目录") : "/Users/me/work"}
          onChangeText={(text) => {
            setPathText(text);
            const trimmed = text.trim();
            if (!trimmed) onPatch({ cwd: null });
            else if (ABSOLUTE_PATH.test(trimmed)) onPatch({ cwd: trimmed });
          }}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

function GrantsSection({ colors, bot, library, localHost, onPatch }: PanelProps) {
  const host = useBotHost(bot.hostId, localHost);
  const [allowText, setAllowText] = useState(bot.alwaysAllow.join("\n"));
  const lines = allowText.split("\n").map((line) => line.trim()).filter(Boolean);
  const servers = botMcpServers(bot, library);
  const oauthNeedsProviderApproval = bot.provider !== "claude" && servers.some((server) => server.config.type !== "stdio" && server.config.oauth);
  // Only grants for the bot's own servers are sent; Paseo rejects the rest.
  const active = new Set([...servers.map((server) => server.name), ...(host.isLocal && bot.apps.length ? [APPS_MCP_NAME] : []), ...(host.isLocal ? [TOOLS_MCP_NAME] : [])]);
  const grants = toolGrants(lines).filter((grant) => active.has(grant.server));
  const ignored = lines.length - grants.length;
  return (
    <SettingsSection
      title="Always allowed"
      info={'Tools from the bot\'s MCP servers it may use without asking, one "server/tool" per line. Only providers with exact tool grants (Claude, Codex, OpenCode) accept these.'}
      trailing={<SectionMeta colors={colors} text={`${grants.length} valid${ignored ? ` · ${ignored} ignored` : ""}`} tone={ignored ? "warning" : undefined} />}
    >
      <SettingsCard>
        {oauthNeedsProviderApproval ? <SettingsRow label="OAuth approvals" hint="With this Paseo version, automatic approval of individual OAuth tools is available only with Claude. Other providers use their normal approval prompts." /> : null}
        <TextAreaField
          colors={colors}
          monospace
          accessibilityLabel="Always allowed tools"
          value={allowText}
          onChangeText={(text) => {
            setAllowText(text);
            onPatch({ alwaysAllow: text.split("\n").map((line) => line.trim()).filter(Boolean) });
          }}
          autoCapitalize="none"
          autoCorrect={false}
          minHeight={72}
          placeholder={"gmail/search_threads\nfetch/fetch"}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

/**
 * Paseo adds its own tools (other agents, workspaces, terminals, schedules, the
 * browser) to every agent it starts, bots included. Whether it does is a host
 * setting, so this shows it and can turn it back on.
 */
function PaseoToolsSection({ colors, bot, localHost }: Pick<PanelProps, "colors" | "bot" | "localHost">) {
  const host = useBotHost(bot.hostId, localHost);
  const tools = usePaseoTools(host, bot.provider);
  const [busy, setBusy] = useState(false);
  const state = tools.state;
  const label = !state ? (tools.loading ? "Checking..." : "Couldn't read the host's settings") : state.on ? "Included in every chat" : "Turned off";
  const hint = !state
    ? null
    : state.on
      ? "Other agents, workspaces, terminals, schedules and the browser"
      : state.reason === "provider"
        ? `Off for ${bot.provider} on ${host.label}`
        : state.reason === "host"
          ? `Off for every agent on ${host.label}`
          : `Paseo's MCP server is off on ${host.label}`;
  return (
    <SettingsSection title="Paseo tools" info="Paseo gives every agent it starts its own tools, bots included. Changing this changes it for all agents on the host.">
      <SettingsCard>
        {state && !state.on && state.reason !== "mcp" ? (
          <SettingsAction
            label={label}
            hint={hint ?? undefined}
            actionLabel={busy ? "Turning on..." : "Turn on"}
            disabled={busy}
            onPress={() => {
              setBusy(true);
              void tools.turnOn().finally(() => setBusy(false));
            }}
          />
        ) : (
          <SettingsRow label={label} hint={hint ?? undefined}>
            {state?.on ? <StatusBadge colors={colors} label="On" variant="success" /> : null}
          </SettingsRow>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

// ---------------------------------------------------------------- model

export function ModelSection({ colors, bot, localHost, onPatch }: PanelProps) {
  const { bi } = useI18n();
  const host = useBotHost(bot.hostId, localHost);
  const hosts = useHosts();
  const providers = useProviders(host);
  const profiles = useAgentProfiles(host);
  const provider = providers.data?.find((entry) => entry.provider === bot.provider);
  const models = (provider?.models ?? []).filter((model) => model.isSelectable !== false);
  const model = models.find((entry) => entry.id === bot.model);
  const thinking = model?.thinkingOptions ?? models.find((entry) => entry.isDefault)?.thinkingOptions ?? [];
  const profile = (profiles.data ?? []).find((entry) => entry.provider === bot.provider && (entry.model ?? null) === bot.model);
  const providerPlaceholder = providers.isLoading ? bi("Loading...", "加载中...") : bi("Choose a provider", "选择服务商");
  // Another host counts as in use, so it shows.
  const [advanced, setAdvanced] = useState(bot.hostId !== null);

  return (
    <>
      <SettingsSection title={bi("Agent", "模型与服务商")} info={bi("The provider and model each new chat and routine run starts with.", "每次新会话和定时任务默认使用的服务商与模型。")}>
        <SettingsCard>
          <SettingsSelect
            label={bi("Provider", "服务商")}
            value={bot.provider || providerPlaceholder}
            disabled={providers.isLoading}
            options={(providers.data ?? []).map((entry) => ({ label: (entry.label ?? entry.provider) + (entry.status === "ready" ? "" : ` (${entry.status})`), value: entry.provider }))}
            onValueChange={(value) => {
              const entry = providers.data?.find((candidate) => candidate.provider === value);
              onPatch({ provider: value, model: null, modeId: entry?.defaultModeId ?? null, thinkingOptionId: null });
            }}
          />
          <SettingsSelect
            label={bi("Model", "模型")}
            value={provider ? (bot.model ?? "") : bi("Choose a provider first", "请先选择服务商")}
            disabled={!provider}
            options={provider ? [{ label: bi("Default", "默认"), value: "" }, ...models.map((entry) => ({ label: entry.label, value: entry.id }))] : []}
            onValueChange={(value) => onPatch({ model: value || null, thinkingOptionId: null })}
          />
          {thinking.length > 0 ? (
            <SettingsSelect
              label={bi("Thinking", "思考强度")}
              value={bot.thinkingOptionId ?? ""}
              options={[{ label: bi("Default", "默认"), value: "" }, ...thinking.map((option) => ({ label: option.label, value: option.id }))]}
              onValueChange={(value) => onPatch({ thinkingOptionId: value || null })}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
  
      <AdvancedToggle colors={colors} open={advanced} onToggle={() => setAdvanced(!advanced)} />
      {advanced ? (
        <SettingsSection title={bi("Where it runs", "运行位置")} info={bi("The Paseo host the bot's chats start on, and an agent profile that fills in the settings above.", "选择该 Bot 运行所在的 Paseo 宿主机，或直接套用预设代理配置。")}>
          <SettingsCard>
            <SettingsSelect
              label={bi("Host", "宿主机")}
              hint={host.isLocal ? bi("This host", "当前宿主机") : undefined}
              error={host.online ? null : bi("{host} is offline, so its providers can't be listed", "{host} 当前离线，无法获取服务商列表", { host: host.label })}
              value={bot.hostId ?? ""}
              options={[
                { label: localHost.label, value: "" },
                ...hosts
                  .filter((entry) => entry.serverId !== localHost.id)
                  .map((entry) => ({ label: `${entry.label}${entry.status === "online" ? "" : ` (${entry.status})`}`, value: entry.serverId })),
              ]}
              onValueChange={(value) => onPatch({ hostId: value || null, provider: "", model: null, modeId: null, thinkingOptionId: null, cwd: value ? bot.cwd : null })}
            />
            {(profiles.data ?? []).length > 0 ? (
              <SettingsSelect
                label={bi("Agent profile", "代理配置")}
                hint={bi("Fills in provider, model, mode and thinking", "自动填充服务商、模型、权限模式与思考强度")}
                value={profile?.id ?? CUSTOM}
                options={profiles.data!.map((entry) => ({ label: entry.name, value: entry.id }))}
                onValueChange={(id) => {
                  const chosen = profiles.data?.find((entry) => entry.id === id);
                  if (chosen) onPatch({ provider: chosen.provider, model: chosen.model ?? null, modeId: chosen.modeId ?? null, thinkingOptionId: chosen.thinkingOptionId ?? null });
                }}
              />
            ) : null}
          </SettingsCard>
        </SettingsSection>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- permissions

export function PermissionsSection({ colors, bot, localHost, onPatch }: PanelProps) {
  const { bi } = useI18n();
  const host = useBotHost(bot.hostId, localHost);
  const providers = useProviders(host);
  const provider = providers.data?.find((entry) => entry.provider === bot.provider);
  const modes = provider?.modes ?? [];
  const current = modes.find((mode) => mode.id === (bot.modeId ?? provider?.defaultModeId));
  return (
    <>
      <SettingsSection title={bi("Approval", "审批策略")} info={bi("How much the bot may do before asking you. Also applies to its routines.", "控制 Bot 执行操作前是否需要你审批，同样适用于定时任务。")}>
        <SettingsCard>
          <SettingsSelect
            label={bi("Mode", "权限模式")}
            hint={provider ? (current?.description ? `${current.label}: ${current.description}` : undefined) : bi("Pick a provider under Model to see its modes", "请先在「模型」中选择服务商")}
            value={provider ? (bot.modeId ?? "") : bi("Choose a provider first", "请先选择服务商")}
            disabled={!provider}
            options={provider ? [{ label: bi("Default", "默认"), value: "" }, ...modes.map((mode) => ({ label: mode.label, value: mode.id }))] : []}
            onValueChange={(value) => onPatch({ modeId: value || null })}
          />
        </SettingsCard>
      </SettingsSection>
      {host.isLocal ? (
        <SettingsSection title={bi("Other bots", "协作权限")} info={bi("Whether this bot may ask other bots on this host for help. Each request starts a chat under the other bot, which works with its own settings.", "控制该 Bot 是否可以向同宿主上的其他 Bot 求助。")}>
          <SettingsCard>
            <SettingsSelect
              label={bi("Contact other bots", "联系其他 Bot")}
              hint={bot.contactBots === "ask" ? bi("You approve each request, when the mode asks before using tools", "每次发起求助前询问你") : bot.contactBots === "allow" ? bi("Without asking you first", "无需询问直接发起求助") : bi("Never", "禁止联系其他 Bot")}
              value={bot.contactBots}
              options={[
                { label: bi("Ask first", "先询问"), value: "ask" },
                { label: bi("Allowed", "允许"), value: "allow" },
                { label: bi("Off", "关闭"), value: "off" },
              ]}
              onValueChange={(contactBots) => onPatch({ contactBots })}
            />
          </SettingsCard>
        </SettingsSection>
      ) : null}
      {host.isLocal ? <AllowedCommands colors={colors} bot={bot} /> : null}
    </>
  );
}

/** OpenMausBot's saved commands: each is one exact command in one folder, added from its approval card. */
function AllowedCommands({ colors, bot }: Pick<PanelProps, "colors" | "bot">) {
  const { bi } = useI18n();
  const list = useRpc(commandListRpc);
  const remove = useRpc(commandRemoveRpc);
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const key = ["paseo-bots", "commands", bot.id];
  const rules = useQuery({ queryKey: key, queryFn: () => list({ botId: bot.id }) });
  const items = rules.data?.rules ?? [];
  const info = bi("Commands this bot runs without asking you: the exact command, in the exact folder. Add one with Always allow on the command's approval card.", "该 Bot 无需再次确认即可在指定目录下运行的精确命令。可在审批卡片点击「始终允许」添加。");
  return (
    <SettingsSection title={bi("Commands", "命令白名单")} info={info}>
      <SettingsCard>
        <DrillRow colors={colors} label={bi("Allowed commands", "已允许的命令")} hint={rules.isLoading ? bi("Loading...", "加载中...") : items.length ? bi("{count} {unit}", "{count} 条命令", { count: items.length, unit: items.length === 1 ? "command" : "commands" }) : bi("None yet", "暂无")} onPress={() => setOpen(true)} />
      </SettingsCard>
      {open ? (
        <Modal title={bi("Allowed commands", "已允许的命令")} open onOpenChange={(next) => !next && setOpen(false)}>
          <Modal.Content>
            <SettingsCard>
              {items.length === 0 ? <CardNote colors={colors} text={bi("None yet. Add one with Always allow on a command's approval card.", "暂无白名单命令。可在命令审批卡片中点击「始终允许」添加。")} /> : null}
              {items.map((rule) => (
                <SettingsAction
                  key={rule.id}
                  label={rule.command}
                  hint={rule.cwd}
                  actionLabel={bi("Remove", "移除")}
                  onPress={() =>
                    void remove({ botId: bot.id, id: rule.id })
                      .then(() => queryClient.invalidateQueries({ queryKey: key }))
                      .catch((error: unknown) => toast.error(errorText(error)))
                  }
                />
              ))}
            </SettingsCard>
          </Modal.Content>
        </Modal>
      ) : null}
    </SettingsSection>
  );
}
