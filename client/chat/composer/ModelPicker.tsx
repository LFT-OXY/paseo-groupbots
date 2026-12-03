import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { Bot, ChatModelOverride } from "../../../shared/bot";
import { chatForkWithModelRpc, chatSetModelRpc, chatSetThinkingRpc } from "../../../shared/rpc";
import { useProviders, type BotHost } from "../../data";
import { useI18n } from "../../i18n";
import { confirmDialog, errorText, nativeTokens, useHover } from "../../native";
import type { PaseoAgent } from "../../paseo";
import { ui } from "../../typography";
import { tooltip } from "../../ui/Tooltip";
import type { RefreshAgentResult } from "../../useChat";
import { listenForOutsideDismiss } from "../../web";

type Colors = PluginTheme["colors"];

export interface PickerThinkingOption {
  id: string;
  label: string;
  isDefault?: boolean;
}

export interface PickerModelInfo {
  id: string;
  label: string;
  isDefault?: boolean;
  isSelectable?: boolean;
  thinkingOptions?: readonly PickerThinkingOption[];
}

export interface PickerProviderEntry {
  provider: string;
  label?: string;
  status: string;
  defaultModeId?: string | null;
  models?: readonly PickerModelInfo[];
}

export interface EffectiveModelSelection {
  providerId: string;
  providerLabel: string;
  modelId: string | null;
  resolvedModelId: string | null;
  modelLabel: string;
  thinkingOptionId: string | null;
  thinkingLabel: string | null;
  availableThinking: readonly PickerThinkingOption[];
  isBotDefault: boolean;
  /** 已有会话但 live agent 快照尚未到达时为 true，UI 应显示加载态并禁止写入切换。 */
  snapshotPending: boolean;
}

/** 精简模型展示名称，去除冗余日期后缀与服务商前缀。 */
export function shortenModelLabel(label: string, maxChars = 26): string {
  const cleaned = label
    .trim()
    .replace(/^[a-z0-9_-]+\//i, "")
    .replace(/[-_](?:20\d{6}|latest)$/i, "")
    .replace(/\s*\(latest\)$/i, "")
    .trim();
  const text = cleaned || label.trim();
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** 格式化工具栏模型胶囊展示文案：`模型简称` 或 `模型简称 · 思考强度`。 */
export function formatModelPillLabel(selection: { modelLabel: string; thinkingLabel: string | null; fallbackLabel?: string }): string {
  const model = selection.modelLabel.trim() ? shortenModelLabel(selection.modelLabel) : (selection.fallbackLabel ?? "Model");
  const thinking = selection.thinkingLabel?.trim();
  return thinking ? `${model} · ${thinking}` : model;
}

/** 解析当前会话（已有会话或新会话临时覆盖）实际生效的服务商、模型与思考强度。 */
export function resolveEffectiveModelSelection(input: {
  bot: Pick<Bot, "provider" | "model" | "thinkingOptionId">;
  agent?:
    | (Pick<PaseoAgent, "provider" | "model" | "thinkingOptionId"> & {
        runtimeInfo?: { provider?: string | null; model?: string | null; thinkingOptionId?: string | null } | null;
        effectiveThinkingOptionId?: string | null;
      })
    | null;
  chatId: string | null;
  override?: ChatModelOverride | null;
  providers: readonly PickerProviderEntry[];
}): EffectiveModelSelection {
  const { bot, agent, chatId, override, providers } = input;
  const snapshotPending = chatId !== null && !agent;

  let providerId: string;
  let modelId: string | null;
  let thinkingOptionId: string | null;

  if (chatId !== null && agent) {
    providerId = agent.runtimeInfo?.provider || agent.provider || bot.provider;
    modelId = agent.runtimeInfo?.model ?? agent.model ?? null;
    thinkingOptionId = agent.effectiveThinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ?? agent.thinkingOptionId ?? null;
  } else {
    providerId = override?.provider?.trim() || bot.provider;
    const providerChanged = providerId !== bot.provider;
    modelId = override?.model !== undefined ? override.model : providerChanged ? null : bot.model;
    thinkingOptionId = override?.thinkingOptionId !== undefined ? override.thinkingOptionId : providerChanged ? null : bot.thinkingOptionId;
  }
  const providerEntry = providers.find((entry) => entry.provider === providerId);
  const selectableModels = (providerEntry?.models ?? []).filter((model) => model.isSelectable !== false);
  const defaultModel = selectableModels.find((model) => model.isDefault) ?? selectableModels[0] ?? null;
  const explicitMatch = modelId ? selectableModels.find((model) => model.id === modelId) ?? null : null;
  // 若显式存在 modelId 但不在当前可选列表中（例如已下架模型），必须展示真实 modelId 而非误显示 defaultModel.label。
  const effectiveModelInfo = modelId ? explicitMatch : defaultModel;
  const availableThinking = effectiveModelInfo?.thinkingOptions ?? [];
  const matchedThinking = thinkingOptionId ? availableThinking.find((opt) => opt.id === thinkingOptionId) : null;

  const providerLabel = providerEntry?.label ?? providerId;
  const modelLabel = modelId ? (explicitMatch?.label ?? modelId) : (defaultModel?.label ?? providerLabel);
  const thinkingLabel = thinkingOptionId ? (matchedThinking?.label ?? thinkingOptionId) : null;
  const isBotDefault =
    !snapshotPending &&
    providerId === bot.provider &&
    (modelId ?? null) === (bot.model ?? null) &&
    (thinkingOptionId ?? null) === (bot.thinkingOptionId ?? null);

  return {
    providerId,
    providerLabel,
    modelId,
    resolvedModelId: modelId ?? defaultModel?.id ?? null,
    modelLabel,
    thinkingOptionId,
    thinkingLabel,
    availableThinking,
    isBotDefault,
    snapshotPending,
  };
}

/** 判定目标切换是否属于已有会话的跨服务商切换（需要携带上下文续聊 Fork）。 */
export function isCrossProviderSwitch(input: { chatId: string | null; currentProvider: string; targetProvider: string }): boolean {
  return Boolean(input.chatId && input.currentProvider && input.targetProvider && input.currentProvider !== input.targetProvider);
}

/**
 * 计算目标服务商对应的 modeId：
 * - 切回或停留在 `bot.provider` 时，严格保留 `bot.modeId`（返回 undefined 交由 applyModelOverride/服务端保留 Bot 专属权限模式）；
 * - 仅切换到非 `bot.provider` 时才采用目标服务商默认模式 `targetProviderDefaultModeId`。
 */
export function resolveModeIdForTargetProvider(
  bot: Pick<Bot, "provider" | "modeId">,
  targetProvider: string,
  targetProviderDefaultModeId?: string | null,
): string | null | undefined {
  if (targetProvider === bot.provider) return undefined;
  return targetProviderDefaultModeId ?? null;
}

/** 纯函数：计算新会话（chatId === null）的下一份临时覆盖配置；与 Bot 默认一致时返回 null，且切回 bot.provider 时恢复 bot.modeId。 */
export function computeNextNewChatOverride(
  bot: Pick<Bot, "provider" | "model" | "thinkingOptionId" | "modeId">,
  current: ChatModelOverride | null | undefined,
  patch: { provider?: string; model?: string | null; thinkingOptionId?: string | null; modeId?: string | null },
): ChatModelOverride | null {
  const prevProvider = current?.provider?.trim() || bot.provider;
  const nextProvider = patch.provider !== undefined ? patch.provider.trim() : prevProvider;
  const providerChanged = nextProvider !== prevProvider;
  const backToBotProvider = nextProvider === bot.provider;

  const prevModel = current?.model !== undefined ? current.model : prevProvider === bot.provider ? bot.model : null;
  const nextModel = patch.model !== undefined ? patch.model : providerChanged ? null : prevModel;

  const prevThinking = current?.thinkingOptionId !== undefined ? current.thinkingOptionId : prevProvider === bot.provider ? bot.thinkingOptionId : null;
  const nextThinking = patch.thinkingOptionId !== undefined ? patch.thinkingOptionId : providerChanged ? null : prevThinking;

  // H7：切回 bot.provider 时不携带覆盖 modeId，确保保留 Bot 专属权限模式（bot.modeId）。
  const nextMode = backToBotProvider
    ? undefined
    : patch.modeId !== undefined
      ? patch.modeId
      : providerChanged
        ? null
        : current?.modeId;

  if (
    backToBotProvider &&
    (nextModel ?? null) === (bot.model ?? null) &&
    (nextThinking ?? null) === (bot.thinkingOptionId ?? null) &&
    nextMode === undefined
  ) {
    return null;
  }

  return {
    provider: nextProvider,
    model: nextModel ?? null,
    thinkingOptionId: nextThinking ?? null,
    ...(nextMode !== undefined ? { modeId: nextMode } : {}),
  };
}

export interface ModelPickerProps {
  colors: Colors;
  bot: Bot;
  host: BotHost;
  chatId: string | null;
  agent?: PaseoAgent | null;
  compact: boolean;
  disabled?: boolean;
  /** 新会话临时覆盖（仅 chatId === null 使用）。 */
  modelOverride?: ChatModelOverride | null;
  onModelOverrideChange?(next: ChatModelOverride | null): void;
  onRefreshAgent?(): Promise<RefreshAgentResult>;
  onOpenChatInBots?(chatId: string): void;
  /** 跨服务商续聊成功后的父层导航守卫回调（即使本组件卸载仍能由父层校验当前选中会话与可见性）。 */
  onForkedChat?(sourceAgentId: string, newAgentId: string): void;
}

/** 输入框底部工具栏左侧的模型与思考强度选择胶囊 + 弹出面板（桌面 Popover / 移动 Modal）。 */
export function ModelPicker({
  colors,
  bot,
  host,
  chatId,
  agent,
  compact,
  disabled = false,
  modelOverride,
  onModelOverrideChange,
  onRefreshAgent,
  onOpenChatInBots,
  onForkedChat,
}: ModelPickerProps) {
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const providersQuery = useProviders(host);
  const setChatModel = useRpc(chatSetModelRpc);
  const setChatThinking = useRpc(chatSetThinkingRpc);
  const forkChatWithModel = useRpc(chatForkWithModelRpc);

  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [otherExpanded, setOtherExpanded] = useState(false);
  const wrapperRef = useRef<View>(null);
  const activeChatIdRef = useRef<string | null>(chatId);
  activeChatIdRef.current = chatId;
  const { hovered, hoverProps } = useHover();

  const providers: readonly PickerProviderEntry[] = providersQuery.data ?? [];
  const effective = useMemo(
    () => resolveEffectiveModelSelection({ bot, agent, chatId, override: modelOverride, providers }),
    [bot, agent, chatId, modelOverride, providers],
  );
  const pillLabel = effective.snapshotPending
    ? t("model.loading")
    : formatModelPillLabel({
        modelLabel: effective.modelLabel,
        thinkingLabel: effective.thinkingLabel,
        fallbackLabel: t("model.pickerTitle"),
      });

  const currentProviderEntry = useMemo(
    () => providers.find((entry) => entry.provider === effective.providerId) ?? null,
    [providers, effective.providerId],
  );
  const currentModels = useMemo(
    () => (currentProviderEntry?.models ?? []).filter((model) => model.isSelectable !== false),
    [currentProviderEntry],
  );
  const otherProviders = useMemo(
    () =>
      providers
        .filter((entry) => entry.provider !== effective.providerId && (entry.models ?? []).some((m) => m.isSelectable !== false))
        .sort((a, b) => Number(b.status === "ready") - Number(a.status === "ready")),
    [providers, effective.providerId],
  );

  useEffect(() => {
    if (!open || compact) return;
    return listenForOutsideDismiss(wrapperRef.current, () => setOpen(false));
  }, [open, compact]);

  // 切换会话或 Bot 时关闭面板，避免跨会话误操作。
  useEffect(() => {
    setOpen(false);
    setOtherExpanded(false);
  }, [bot.id, chatId]);

  const handleSelectSameProviderModel = async (targetModelId: string | null) => {
    if (switching || effective.snapshotPending) return;
    if (chatId === null) {
      const targetModel = targetModelId ? currentModels.find((m) => m.id === targetModelId) : currentModels.find((m) => m.isDefault);
      const supportsCurrentThinking = Boolean(
        effective.thinkingOptionId && targetModel?.thinkingOptions?.some((opt) => opt.id === effective.thinkingOptionId),
      );
      const next = computeNextNewChatOverride(bot, modelOverride, {
        provider: effective.providerId,
        model: targetModelId,
        thinkingOptionId: supportsCurrentThinking ? effective.thinkingOptionId : null,
      });
      onModelOverrideChange?.(next);
      setOpen(false);
      return;
    }

    if (!host.isLocal) {
      toast.error(t("model.remoteUnsupported"));
      return;
    }
    const targetModel = targetModelId ? currentModels.find((m) => m.id === targetModelId) : currentModels.find((m) => m.isDefault);
    const keepThinking = Boolean(
      effective.thinkingOptionId && targetModel?.thinkingOptions?.some((opt) => opt.id === effective.thinkingOptionId),
    );
    const shouldResetThinking = Boolean(effective.thinkingOptionId && !keepThinking);

    setSwitching(true);
    setOpen(false);
    try {
      const result = await setChatModel({
        agentId: chatId,
        modelId: targetModelId,
        ...(shouldResetThinking ? { thinkingOptionId: null } : {}),
      });
      const refreshed = onRefreshAgent ? await onRefreshAgent() : { ok: true, agent: null };
      if (result.partialWarning) {
        toast.show(t("model.partialWarning", { error: result.partialWarning }), { variant: "warning" });
      } else if (!refreshed.ok) {
        toast.show(t("model.refreshUnconfirmed"), { variant: "warning" });
      } else {
        toast.show(result.notice || t("model.switched"), { variant: "success" });
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSwitching(false);
    }
  };

  const handleSelectThinking = async (thinkingOptionId: string | null) => {
    if (switching || effective.snapshotPending) return;
    if ((effective.thinkingOptionId ?? null) === thinkingOptionId) {
      setOpen(false);
      return;
    }
    if (chatId === null) {
      const next = computeNextNewChatOverride(bot, modelOverride, {
        provider: effective.providerId,
        model: effective.modelId,
        thinkingOptionId,
      });
      onModelOverrideChange?.(next);
      setOpen(false);
      return;
    }

    if (!host.isLocal) {
      toast.error(t("model.remoteUnsupported"));
      return;
    }

    setSwitching(true);
    setOpen(false);
    try {
      const result = await setChatThinking({ agentId: chatId, thinkingOptionId });
      const refreshed = onRefreshAgent ? await onRefreshAgent() : { ok: true, agent: null };
      if (!refreshed.ok) {
        toast.show(t("model.refreshUnconfirmed"), { variant: "warning" });
      } else {
        toast.show(result.notice || t("model.thinkingSwitched"), { variant: "success" });
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSwitching(false);
    }
  };

  const handleSelectOtherProviderModel = async (providerEntry: PickerProviderEntry, modelInfo: PickerModelInfo) => {
    if (switching || effective.snapshotPending) return;
    const resolvedModeId = resolveModeIdForTargetProvider(bot, providerEntry.provider, providerEntry.defaultModeId);

    if (!isCrossProviderSwitch({ chatId, currentProvider: effective.providerId, targetProvider: providerEntry.provider })) {
      // 新会话：直接写入临时覆盖，切回 bot.provider 时不覆盖 bot.modeId。
      const next = computeNextNewChatOverride(bot, modelOverride, {
        provider: providerEntry.provider,
        model: modelInfo.id,
        thinkingOptionId: null,
        ...(resolvedModeId !== undefined ? { modeId: resolvedModeId } : {}),
      });
      onModelOverrideChange?.(next);
      setOpen(false);
      return;
    }

    if (!host.isLocal) {
      toast.error(t("model.remoteUnsupported"));
      return;
    }

    const sourceAgentId = chatId;
    if (!sourceAgentId) return;

    setOpen(false);
    const targetProviderLabel = providerEntry.label ?? providerEntry.provider;
    const confirmed = await confirmDialog({
      title: t("model.fork.title"),
      message: t("model.fork.message", {
        oldProvider: effective.providerLabel,
        newProvider: targetProviderLabel,
        newModel: modelInfo.label,
      }),
      confirmLabel: t("model.fork.confirm"),
      cancelLabel: t("common.cancel"),
    });
    if (!confirmed || activeChatIdRef.current !== sourceAgentId) return;

    setSwitching(true);
    try {
      const result = await forkChatWithModel({
        botId: bot.id,
        sourceAgentId,
        provider: providerEntry.provider,
        model: modelInfo.id,
        thinkingOptionId: null,
        // H7：Fork 回 bot.provider 时省略 modeId，由服务端沿用 bot.modeId，绝不覆盖专属权限模式。
        ...(resolvedModeId !== undefined ? { modeId: resolvedModeId } : {}),
        prompt: t("model.fork.prompt"),
      });
      void queryClient.invalidateQueries({ queryKey: ["paseo-bots", "chats", host.key, bot.id] });
      toast.show(t("model.fork.success", { model: modelInfo.label }), { variant: "success" });
      // 优先交由父层（BotsSurface）校验最新 selectionRef 与 surfaceVisibility 决定是否跳转，防止旧组件卸载后残留 ref 抢跳。
      if (onForkedChat) {
        onForkedChat(sourceAgentId, result.agentId);
      } else if (activeChatIdRef.current === sourceAgentId) {
        onOpenChatInBots?.(result.agentId);
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSwitching(false);
    }
  };

  const tokens = nativeTokens(colors);
  const triggerDisabled = disabled || switching || !host.api || effective.snapshotPending;

  const pickerBody = (
    <View style={{ gap: 10 }}>
      <Text style={{ fontSize: ui(12), color: colors.foregroundMuted, lineHeight: 17 }}>
        {chatId === null ? t("model.newChatHint") : t("model.sessionHint")}
      </Text>
      {chatId !== null && !host.isLocal ? (
        <View style={{ padding: 8, borderRadius: 6, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border }}>
          <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("model.remoteUnsupported")}</Text>
        </View>
      ) : null}

      {providersQuery.isLoading ? (
        <View style={{ paddingVertical: 16, alignItems: "center", justifyContent: "center", gap: 6 }}>
          <ActivityIndicator size="small" color={colors.foregroundMuted} />
          <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("common.loading")}</Text>
        </View>
      ) : (
        <>
          {effective.availableThinking.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: ui(11.5), fontWeight: "600", color: colors.foregroundMuted }}>
                {t("model.thinking")}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <ThinkingChip
                  colors={colors}
                  label={t("model.default")}
                  selected={effective.thinkingOptionId === null}
                  onPress={() => void handleSelectThinking(null)}
                />
                {effective.availableThinking.map((opt) => (
                  <ThinkingChip
                    key={opt.id}
                    colors={colors}
                    label={opt.label}
                    selected={effective.thinkingOptionId === opt.id}
                    onPress={() => void handleSelectThinking(opt.id)}
                  />
                ))}
              </View>
            </View>
          ) : null}

          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: ui(11.5), fontWeight: "600", color: colors.foregroundMuted }}>
              {t("model.currentProvider")} · {effective.providerLabel}
            </Text>
            {currentModels.map((modelInfo) => {
              const isSelected = effective.resolvedModelId === modelInfo.id;
              const isBotDef = bot.provider === effective.providerId && ((bot.model ?? null) === modelInfo.id || (bot.model === null && Boolean(modelInfo.isDefault)));
              return (
                <ModelOptionRow
                  key={modelInfo.id}
                  colors={colors}
                  label={modelInfo.label}
                  badge={isBotDef ? t("model.botDefault") : undefined}
                  selected={isSelected}
                  onPress={() => void handleSelectSameProviderModel(modelInfo.id)}
                />
              );
            })}
          </View>

          {otherProviders.length > 0 ? (
            <View style={{ gap: 4, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: otherExpanded }}
                onPress={() => setOtherExpanded((value) => !value)}
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 4 }}
              >
                <Text style={{ fontSize: ui(11.5), fontWeight: "600", color: colors.foregroundMuted }}>
                  {t("model.otherProviders")} ({otherProviders.length})
                </Text>
                <Icon name={otherExpanded ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
              </Pressable>
              {otherExpanded ? (
                <View style={{ gap: 8, paddingTop: 2 }}>
                  {otherProviders.map((entry) => {
                    const models = (entry.models ?? []).filter((m) => m.isSelectable !== false);
                    const providerLabel = (entry.label ?? entry.provider) + (entry.status === "ready" ? "" : ` (${entry.status})`);
                    return (
                      <View key={entry.provider} style={{ gap: 2 }}>
                        <Text style={{ fontSize: ui(11), color: colors.foregroundMuted, paddingHorizontal: 8, paddingVertical: 2 }}>
                          {providerLabel}
                        </Text>
                        {models.map((modelInfo) => (
                          <ModelOptionRow
                            key={`${entry.provider}:${modelInfo.id}`}
                            colors={colors}
                            label={modelInfo.label}
                            badge={bot.provider === entry.provider && bot.model === modelInfo.id ? t("model.botDefault") : undefined}
                            selected={false}
                            onPress={() => void handleSelectOtherProviderModel(entry, modelInfo)}
                          />
                        ))}
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </View>
  );

  return (
    <View ref={wrapperRef} collapsable={false} style={{ position: "relative", flexShrink: 1, minWidth: 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("model.pickerTooltip")}
        accessibilityState={{ expanded: open, disabled: triggerDisabled }}
        disabled={triggerDisabled}
        onPress={() => setOpen((value) => !value)}
        {...tooltip(t("model.pickerTooltip"))}
        {...hoverProps}
        style={({ pressed }) => ({
          height: 28,
          maxWidth: compact ? 180 : 260,
          paddingHorizontal: 9,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: open ? colors.accent : colors.border,
          backgroundColor: pressed || hovered || open ? colors.surface2 : "transparent",
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          opacity: triggerDisabled ? 0.5 : 1,
        })}
      >
        {switching || effective.snapshotPending ? (
          <ActivityIndicator size="small" color={colors.foregroundMuted} />
        ) : (
          <Icon name="Sparkles" size={12} color={effective.isBotDefault ? colors.foregroundMuted : colors.accent} />
        )}
        <Text
          numberOfLines={1}
          style={{
            flexShrink: 1,
            fontSize: ui(12),
            color: hovered || open ? colors.foreground : colors.foregroundMuted,
            fontWeight: effective.isBotDefault ? "400" : "500",
          }}
        >
          {switching ? t("model.switching") : pillLabel}
        </Text>
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={12} color={colors.foregroundMuted} />
      </Pressable>

      {open && !compact ? (
        <View
          accessibilityRole="menu"
          style={{
            position: "absolute",
            left: 0,
            bottom: 36,
            width: 320,
            maxWidth: 360,
            maxHeight: 400,
            zIndex: 60,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: tokens.borderAccent,
            borderRadius: 10,
            overflow: "hidden",
            shadowColor: tokens.dark ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.14)",
            shadowOffset: { width: 0, height: 6 },
            shadowRadius: 16,
            shadowOpacity: 1,
            elevation: 10,
          }}
        >
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 12 }}>
            {pickerBody}
          </ScrollView>
        </View>
      ) : null}

      {open && compact ? (
        <Modal title={t("model.pickerTitle")} open onOpenChange={(value) => !value && setOpen(false)}>
          <Modal.Content contentContainerStyle={{ padding: 14, gap: 10 }}>
            {pickerBody}
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}

function ThinkingChip({ colors, label, selected, onPress }: { colors: Colors; label: string; selected: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: selected ? colors.accent : colors.border,
        backgroundColor: pressed ? colors.surface2 : selected ? colors.surface2 : "transparent",
      })}
    >
      <Text style={{ fontSize: ui(12), color: selected ? colors.foreground : colors.foregroundMuted, fontWeight: selected ? "600" : "400" }}>
        {label}
      </Text>
    </Pressable>
  );
}

function ModelOptionRow({
  colors,
  label,
  badge,
  selected,
  onPress,
}: {
  colors: Colors;
  label: string;
  badge?: string;
  selected: boolean;
  onPress(): void;
}) {
  const { hovered, hoverProps } = useHover();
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
        paddingVertical: 7,
        borderRadius: 6,
        backgroundColor: pressed || hovered || selected ? colors.surface2 : "transparent",
      })}
    >
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: ui(13), color: colors.foreground, fontWeight: selected ? "600" : "400" }}>
          {label}
        </Text>
        {badge ? (
          <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, borderWidth: 1, borderColor: colors.border }}>
            <Text style={{ fontSize: ui(10.5), color: colors.foregroundMuted }}>{badge}</Text>
          </View>
        ) : null}
      </View>
      {selected ? <Icon name="Check" size={14} color={colors.accent} /> : null}
    </Pressable>
  );
}
