import { useHosts, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ActivityIndicator, Platform, Pressable, Text, TextInput, View } from "react-native";
import { APPS_MCP_NAME } from "../../shared/apps";
import { botMcpServers, toolGrants } from "../../shared/bot";
import { TOOLS_MCP_NAME } from "../../shared/bot-tools";
import { commandListRpc, commandRemoveRpc } from "../../shared/rpc";
import {
  filterProviderModels,
  formatThinkingShortLabel,
  ProviderMonogram,
  splitModelLabel,
  ThinkingDepthBars,
  thinkingDepthLevel,
  type PickerProviderEntry,
} from "../chat/composer/ModelPicker";
import { useAgentProfiles, useBotHost, useHostWorkspaces, usePaseoTools, useProviders } from "../data";
import { errorText, MONO_FONT, MONO_PROPS, nativeTokens, useHover, withAlpha } from "../native";
import { ui } from "../typography";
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
  const tokens = nativeTokens(colors);
  const host = useBotHost(bot.hostId, localHost);
  const hosts = useHosts();
  const providersQuery = useProviders(host);
  const profiles = useAgentProfiles(host);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // Another host counts as in use, so it shows.
  const [advanced, setAdvanced] = useState(bot.hostId !== null);

  const allProviders: readonly PickerProviderEntry[] = providersQuery.data ?? [];
  const provider = allProviders.find((entry) => entry.provider === bot.provider);
  const models = (provider?.models ?? []).filter((model) => model.isSelectable !== false);
  const defaultModel = models.find((entry) => entry.isDefault) ?? models[0] ?? null;
  const activeModel = (bot.model ? models.find((entry) => entry.id === bot.model) : defaultModel) ?? null;
  const thinking = activeModel?.thinkingOptions ?? defaultModel?.thinkingOptions ?? [];
  const profile = (profiles.data ?? []).find((entry) => entry.provider === bot.provider && (entry.model ?? null) === bot.model);

  const sortedProviders = useMemo(() => {
    const filtered = filterProviderModels(allProviders, searchQuery);
    return [...filtered].sort((a, b) => {
      const aCurrent = Number(a.provider === bot.provider);
      const bCurrent = Number(b.provider === bot.provider);
      if (aCurrent !== bCurrent) return bCurrent - aCurrent;
      return Number(b.status === "ready") - Number(a.status === "ready");
    });
  }, [allProviders, bot.provider, searchQuery]);

  const displayProviderLabel = provider
    ? (provider.label ?? provider.provider) + (provider.status === "ready" ? "" : ` (${provider.status})`)
    : bot.provider || (providersQuery.isLoading ? bi("Loading...", "加载中...") : bi("No provider selected", "未选择服务商"));

  const rawModelLabel = bot.model
    ? activeModel?.label ?? bot.model
    : defaultModel?.label ?? (provider ? bi("Provider default", "服务商默认") : bi("Choose a model", "请选择模型"));
  const resolvedModelId = bot.model ?? defaultModel?.id ?? null;
  const splitActive = splitModelLabel(rawModelLabel, resolvedModelId);

  const matchedThinking = bot.thinkingOptionId
    ? thinking.find((opt) => opt.id === bot.thinkingOptionId) ?? { id: bot.thinkingOptionId, label: bot.thinkingOptionId }
    : null;
  const activeThinkingLevel = thinkingDepthLevel(bot.thinkingOptionId, thinking);
  const activeThinkingShort = formatThinkingShortLabel(matchedThinking, bi("Default", "默认"));

  const handleChooseModel = (entry: PickerProviderEntry, modelId: string | null) => {
    const modeId = entry.provider === bot.provider ? bot.modeId : (entry.defaultModeId ?? null);
    onPatch({
      provider: entry.provider,
      model: modelId,
      modeId,
      thinkingOptionId: null,
    });
    setDrawerOpen(false);
    setSearchQuery("");
  };

  return (
    <>
      <SettingsSection
        title={bi("Agent", "模型与服务商")}
        info={bi("The provider and model each new chat and routine run starts with.", "每次新会话和定时任务默认使用的服务商与模型。")}
      >
        <View style={{ gap: 10 }}>
          {/* 模块卡 1：模型摘要配置卡 + 就地展开搜索与分组选择 */}
          <View
            style={{
              borderRadius: 12,
              borderWidth: 1,
              borderColor: drawerOpen ? tokens.borderAccent : colors.border,
              backgroundColor: colors.surface1,
              overflow: "hidden",
            }}
          >
            <View style={{ padding: 14, gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                  {bot.provider ? (
                    <ProviderMonogram colors={colors} providerId={bot.provider} providerLabel={provider?.label} size={18} />
                  ) : null}
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: provider?.status === "ready" ? tokens.statusDotSuccess : tokens.foregroundExtraMuted,
                      flexShrink: 0,
                    }}
                  />
                  <Text numberOfLines={1} style={{ fontSize: Math.max(11, ui(12)), fontWeight: "500", color: colors.foregroundMuted, flexShrink: 1 }}>
                    {displayProviderLabel}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: drawerOpen }}
                  disabled={providersQuery.isLoading}
                  onPress={() => {
                    setDrawerOpen((open) => !open);
                    if (drawerOpen) setSearchQuery("");
                  }}
                  style={({ pressed }) => ({
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: drawerOpen ? colors.accent : colors.border,
                    backgroundColor: pressed || drawerOpen ? colors.surface2 : colors.surface0,
                    opacity: providersQuery.isLoading ? 0.5 : 1,
                    flexShrink: 0,
                  })}
                >
                  <Text style={{ fontSize: Math.max(11, ui(11.5)), fontWeight: "500", color: drawerOpen ? colors.foreground : colors.foregroundMuted }}>
                    {drawerOpen ? bi("Close", "收起") : bi("Change model", "更换模型")}
                  </Text>
                </Pressable>
              </View>

              <View style={{ gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: Math.max(11, ui(14)), fontWeight: "500", color: colors.foreground }}>
                    {splitActive.primary}
                  </Text>
                  {provider && bot.model === null ? (
                    <View
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 1,
                        borderRadius: 4,
                        borderWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: colors.surface0,
                        flexShrink: 0,
                      }}
                    >
                      <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>
                        {bi("Provider default", "服务商默认")}
                      </Text>
                    </View>
                  ) : null}
                </View>
                {splitActive.secondary ? (
                  <Text
                    numberOfLines={1}
                    {...MONO_PROPS}
                    style={{
                      fontFamily: MONO_FONT,
                      fontSize: 11,
                      color: tokens.foregroundExtraMuted,
                    }}
                  >
                    {splitActive.secondary}
                  </Text>
                ) : null}
              </View>
            </View>

            {/* 点击「更换模型」后就地展开的同源搜索 + 服务商分组列表 */}
            {drawerOpen ? (
              <View style={{ borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface0, padding: 10, gap: 8 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 9,
                    paddingVertical: 6,
                    borderRadius: 7,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface1,
                  }}
                >
                  <Icon name="Search" size={13} color={tokens.foregroundExtraMuted} />
                  <TextInput
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    placeholder={bi("Search providers or models…", "搜索服务商或模型…")}
                    placeholderTextColor={tokens.foregroundExtraMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: Math.max(11, ui(12)),
                      color: colors.foreground,
                      paddingVertical: 0,
                      ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {}),
                    }}
                  />
                  {searchQuery.trim() ? (
                    <Pressable accessibilityRole="button" onPress={() => setSearchQuery("")}>
                      <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>{bi("Clear", "清除")}</Text>
                    </Pressable>
                  ) : null}
                </View>

                {providersQuery.isLoading ? (
                  <View style={{ paddingVertical: 16, alignItems: "center", gap: 6 }}>
                    <ActivityIndicator size="small" color={colors.foregroundMuted} />
                    <Text style={{ fontSize: Math.max(11, ui(12)), color: colors.foregroundMuted }}>{bi("Loading...", "加载中...")}</Text>
                  </View>
                ) : sortedProviders.length === 0 ? (
                  <Text style={{ fontSize: Math.max(11, ui(12)), color: tokens.foregroundExtraMuted, textAlign: "center", paddingVertical: 14 }}>
                    {bi("No matching models found", "未找到匹配模型")}
                  </Text>
                ) : (
                  <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 220 }} contentContainerStyle={{ gap: 10 }}>
                    {sortedProviders.map((entry) => {
                      const entryLabel = (entry.label ?? entry.provider) + (entry.status === "ready" ? "" : ` (${entry.status})`);
                      const entryModels = entry.models ?? [];
                      const fullEntry = allProviders.find((candidate) => candidate.provider === entry.provider);
                      const fullSelectable = (fullEntry?.models ?? []).filter((model) => model.isSelectable !== false);
                      const entryDefaultModel = fullSelectable.find((model) => model.isDefault) ?? fullSelectable[0] ?? null;
                      const needle = searchQuery.trim().toLowerCase();
                      const showDefaultRow =
                        !needle ||
                        `${entry.provider} ${entry.label ?? ""} default 默认`.toLowerCase().includes(needle);
                      const defaultSecondary = entryDefaultModel
                        ? `${bi("Follows", "跟随")}: ${splitModelLabel(entryDefaultModel.label, entryDefaultModel.id).primary}`
                        : bi("Follows provider default model", "跟随服务商默认模型");
                      return (
                        <View key={entry.provider} style={{ gap: 3 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
                            <ProviderMonogram colors={colors} providerId={entry.provider} providerLabel={entry.label} size={16} />
                            <Text numberOfLines={1} style={{ fontSize: Math.max(11, ui(11.5)), fontWeight: "500", color: colors.foregroundMuted }}>
                              {entryLabel}
                            </Text>
                          </View>
                          {showDefaultRow ? (
                            <ModelCardOptionRow
                              key={`${entry.provider}:__default__`}
                              colors={colors}
                              primary={bi("Default (follow provider)", "默认（跟随服务商）")}
                              secondary={defaultSecondary}
                              selected={bot.provider === entry.provider && bot.model === null}
                              onPress={() => handleChooseModel(entry, null)}
                            />
                          ) : null}
                          {entryModels.map((modelInfo) => {
                            const selected = bot.provider === entry.provider && bot.model === modelInfo.id;
                            const parts = splitModelLabel(modelInfo.label, modelInfo.id);
                            return (
                              <ModelCardOptionRow
                                key={`${entry.provider}:${modelInfo.id}`}
                                colors={colors}
                                primary={parts.primary}
                                secondary={parts.secondary}
                                selected={selected}
                                onPress={() => handleChooseModel(entry, modelInfo.id)}
                              />
                            );
                          })}
                        </View>
                      );
                    })}
                  </ScrollView>
                )}
              </View>
            ) : null}
          </View>

          {/* 模块卡 2：独立思考强度配置卡（当前模型支持思考选项时显示） */}
          {thinking.length > 0 ? (
            <View
              style={{
                borderRadius: 12,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                padding: 14,
                gap: 10,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                  <ThinkingDepthBars level={activeThinkingLevel} color={bot.thinkingOptionId ? colors.accent : colors.foregroundMuted} />
                  <Text style={{ fontSize: Math.max(11, ui(12.5)), fontWeight: "500", color: colors.foreground }}>
                    {bi("Default thinking", "默认思考强度")}
                  </Text>
                </View>
                <Text {...MONO_PROPS} style={{ fontFamily: MONO_FONT, fontSize: 11, color: tokens.foregroundExtraMuted }}>
                  {activeThinkingShort}
                </Text>
              </View>

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <ThinkingOptionPill
                  colors={colors}
                  label={bi("Default", "默认")}
                  level={0}
                  selected={bot.thinkingOptionId === null}
                  onPress={() => onPatch({ thinkingOptionId: null })}
                />
                {thinking.map((option) => (
                  <ThinkingOptionPill
                    key={option.id}
                    colors={colors}
                    label={formatThinkingShortLabel(option, option.label)}
                    level={thinkingDepthLevel(option.id, thinking)}
                    selected={bot.thinkingOptionId === option.id}
                    onPress={() => onPatch({ thinkingOptionId: option.id })}
                  />
                ))}
              </View>
            </View>
          ) : null}
        </View>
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

function ModelCardOptionRow({
  colors,
  primary,
  secondary,
  selected,
  onPress,
}: {
  colors: PanelProps["colors"];
  primary: string;
  secondary?: string;
  selected: boolean;
  onPress(): void;
}) {
  const { hovered, hoverProps } = useHover();
  const tokens = nativeTokens(colors);
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityState={{ selected }}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderRadius: 7,
        backgroundColor: pressed || hovered || selected ? colors.surface2 : "transparent",
      })}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={{ fontSize: Math.max(11, ui(12.5)), fontWeight: selected ? "500" : "400", color: colors.foreground }}>
          {primary}
        </Text>
        {secondary ? (
          <Text numberOfLines={1} {...MONO_PROPS} style={{ fontFamily: MONO_FONT, fontSize: 11, color: tokens.foregroundExtraMuted }}>
            {secondary}
          </Text>
        ) : null}
      </View>
      {selected ? <Icon name="Check" size={14} color={colors.accent} /> : null}
    </Pressable>
  );
}

function ThinkingOptionPill({
  colors,
  label,
  level,
  selected,
  onPress,
}: {
  colors: PanelProps["colors"];
  label: string;
  level: 0 | 1 | 2 | 3 | 4;
  selected: boolean;
  onPress(): void;
}) {
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: selected ? colors.accent : colors.border,
        backgroundColor: selected
          ? withAlpha(colors.accent, 0.12)
          : pressed || hovered
            ? colors.surface2
            : colors.surface0,
      })}
    >
      <ThinkingDepthBars level={level} color={selected ? colors.accent : colors.foregroundMuted} size="xs" />
      <Text
        numberOfLines={1}
        {...MONO_PROPS}
        style={{
          fontFamily: MONO_FONT,
          fontSize: Math.max(11, ui(11.5)),
          fontWeight: selected ? "500" : "400",
          color: selected ? colors.foreground : colors.foregroundMuted,
        }}
      >
        {label}
      </Text>
    </Pressable>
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
