import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, Text, TextInput, View } from "react-native";
import type { Bot, ChatModelOverride } from "../../../shared/bot";
import { chatForkWithModelRpc, chatSetModelRpc, chatSetThinkingRpc } from "../../../shared/rpc";
import { useProviders, useDeletedChatKeys, type BotHost } from "../../data";
import { assertChatNotDeleted } from "../../lib/delete-chat";
import { runChatSend } from "./deletion";
import { composerDraftKey } from "./logic";
import { useI18n } from "../../i18n";
import { confirmDialog, errorText, MONO_FONT, MONO_PROPS, nativeTokens, useHover, withAlpha } from "../../native";
import type { PaseoAgent } from "../../paseo";
import { ui } from "../../typography";
import { tooltip } from "../../ui/Tooltip";
import type { RefreshAgentResult } from "../../useChat";
import { listenForOutsideDismiss } from "../../web";

type Colors = PluginTheme["colors"];
type ActiveMenu = "none" | "model" | "thinking";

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

export interface SplitModelLabel {
  primary: string;
  secondary: string;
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

/**
 * 将模型展示名结构化拆分为「主名 + 副标识」：
 * - 若包含 `·` 分隔符（如 `Gemini 4 Neon · gemini-check-2026`），拆离副标识，触发器仅显示主名；
 * - 否则清理冗余服务商前缀与日期后缀作为主名，并将不同的 `modelId` 作为副标识展示在弹层与摘要卡中。
 */
export function splitModelLabel(label: string, modelId?: string | null): SplitModelLabel {
  const raw = label.trim();
  if (!raw) {
    const fallback = (modelId ?? "").trim();
    return { primary: fallback, secondary: "" };
  }
  const dotParts = raw.split(/\s*·\s*/).filter(Boolean);
  if (dotParts.length >= 2) {
    const primary = dotParts[0]!.trim();
    const secondary = dotParts.slice(1).join(" · ").trim();
    return {
      primary: primary || raw,
      secondary: secondary.toLowerCase() === primary.toLowerCase() ? "" : secondary,
    };
  }
  const primary = raw
    .replace(/^[a-z0-9_-]+\//i, "")
    .replace(/[-_](?:20\d{6}|latest)$/i, "")
    .replace(/\s*\(latest\)$/i, "")
    .trim() || raw;
  const candidateSecondary = (modelId ?? "").trim() || (primary !== raw ? raw : "");
  const secondary = candidateSecondary && candidateSecondary.toLowerCase() !== primary.toLowerCase() ? candidateSecondary : "";
  return { primary, secondary };
}

/** 生成服务商几何单字母微标（用于替代 Sparkles 等装饰性图标）。 */
export function providerMonogram(providerId: string, providerLabel?: string): string {
  const key = providerId.trim().toLowerCase();
  if (key === "codex") return "X";
  if (key === "claude" || key === "anthropic") return "C";
  if (key === "magpie" || key === "gemini" || key === "google") return key === "magpie" ? "M" : "G";
  if (key === "opencode") return "O";
  const source = (providerLabel || providerId).trim();
  return source ? source[0]!.toUpperCase() : "?";
}

/** 将思考档位映射为 0~4 格阶梯深度（0 表示默认态，1~4 表示由浅入深）。 */
export function thinkingDepthLevel(optionId: string | null, availableThinking?: readonly PickerThinkingOption[]): 0 | 1 | 2 | 3 | 4 {
  if (!optionId) return 0;
  const key = optionId.trim().toLowerCase();
  if (key === "off" || key === "none") return 0;
  if (key === "minimal" || key === "low") return 1;
  if (key === "med" || key === "medium" || key === "balanced") return 2;
  if (key === "high") return 3;
  if (key === "xhigh" || key === "extra_high" || key === "extra-high" || key === "extra high" || key === "max" || key === "ultra") return 4;

  const list = availableThinking ?? [];
  const idx = list.findIndex((item) => item.id.toLowerCase() === key);
  if (idx >= 0 && list.length > 0) {
    if (list.length === 1) return 2;
    const scaled = Math.round(((idx + 1) / list.length) * 4);
    return Math.min(4, Math.max(1, scaled)) as 1 | 2 | 3 | 4;
  }
  return 2;
}

/** 格式化右轨思考档位胶囊短标签，保证永不截断、永不折行。 */
export function formatThinkingShortLabel(option: { id: string; label: string } | null, defaultLabel: string): string {
  if (!option) return defaultLabel;
  const key = option.id.trim().toLowerCase();
  if (key === "low") return "Low";
  if (key === "medium" || key === "med") return "Med";
  if (key === "high") return "High";
  if (key === "xhigh" || key === "extra_high" || key === "extra-high" || key === "extra high") return "XHigh";
  if (key === "minimal") return "Min";
  if (key === "off" || key === "none") return "Off";
  const label = option.label.trim();
  if (!label) return defaultLabel;
  if (/^extra\s+high$/i.test(label)) return "XHigh";
  if (/^medium$/i.test(label)) return "Med";
  return label.length <= 8 ? label : `${label.slice(0, 7).trimEnd()}…`;
}

/** 按查询词即时过滤服务商与模型列表（匹配模型名、模型 ID 或服务商名）。 */
export function filterProviderModels(providers: readonly PickerProviderEntry[], query: string): PickerProviderEntry[] {
  const needle = query.trim().toLowerCase();
  const result: PickerProviderEntry[] = [];
  for (const entry of providers) {
    const selectable = (entry.models ?? []).filter((model) => model.isSelectable !== false);
    if (selectable.length === 0) continue;
    if (!needle) {
      result.push({ ...entry, models: selectable });
      continue;
    }
    const providerHaystack = `${entry.provider} ${entry.label ?? ""}`.toLowerCase();
    if (providerHaystack.includes(needle)) {
      result.push({ ...entry, models: selectable });
      continue;
    }
    const matched = selectable.filter((model) => `${model.label} ${model.id}`.toLowerCase().includes(needle));
    if (matched.length > 0) {
      result.push({ ...entry, models: matched });
    }
  }
  return result;
}

/** 格式化左轨模型胶囊的完整悬停提示：`服务商 · 模型全称 · 当前是否临时覆盖`。 */
export function formatModelTriggerTooltip(input: {
  providerLabel: string;
  modelLabel: string;
  isBotDefault: boolean;
  defaultTag: string;
  overrideTag: string;
}): string {
  const parts = [input.providerLabel.trim(), input.modelLabel.trim(), input.isBotDefault ? input.defaultTag : input.overrideTag].filter(Boolean);
  return parts.join(" · ");
}

/** 格式化工具栏模型胶囊展示文案：`模型简称` 或 `模型简称 · 思考强度`。 */
export function formatModelPillLabel(selection: { modelLabel: string; thinkingLabel: string | null; fallbackLabel?: string }): string {
  const model = selection.modelLabel.trim() ? shortenModelLabel(selection.modelLabel) : (selection.fallbackLabel ?? "Model");
  const thinking = selection.thinkingLabel?.trim();
  return thinking ? `${model} · ${thinking}` : model;
}

/** 解析 Bot 默认配置在该服务商下的实际默认模型 ID（`bot.model === null` 时回落到服务商默认模型或首个可选模型）。 */
export function resolveBotDefaultModelId(
  bot: Pick<Bot, "provider" | "model">,
  providers: readonly PickerProviderEntry[],
): string | null {
  if (bot.model) return bot.model;
  const botProvider = providers.find((entry) => entry.provider === bot.provider);
  const selectable = (botProvider?.models ?? []).filter((model) => model.isSelectable !== false);
  return selectable.find((model) => model.isDefault)?.id ?? selectable[0]?.id ?? null;
}

/** 判定当前服务商/模型是否与 Bot 默认模型一致（统一处理 `bot.model === null` 解析为服务商默认模型 ID 的场景）。 */
export function isSameModelAsBotDefault(input: {
  bot: Pick<Bot, "provider" | "model">;
  providerId: string;
  modelId: string | null;
  resolvedModelId: string | null;
  providers: readonly PickerProviderEntry[];
}): boolean {
  const { bot, providerId, modelId, resolvedModelId, providers } = input;
  if (providerId !== bot.provider) return false;
  if ((modelId ?? null) === (bot.model ?? null)) return true;
  const botDefaultModelId = resolveBotDefaultModelId(bot, providers);
  return botDefaultModelId !== null && resolvedModelId === botDefaultModelId;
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
  const resolvedModelId = modelId ?? defaultModel?.id ?? null;
  const sameModel = isSameModelAsBotDefault({ bot, providerId, modelId, resolvedModelId, providers });
  const isBotDefault =
    !snapshotPending &&
    sameModel &&
    (thinkingOptionId ?? null) === (bot.thinkingOptionId ?? null);

  return {
    providerId,
    providerLabel,
    modelId,
    resolvedModelId,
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

// ---------------------------------------------------------------- 可复用原子视觉组件（方向 C）

const DEPTH_BAR_HEIGHTS = [4, 6.5, 9, 11.5] as const;

/** 4 格思考深度阶梯指示器（纯 View 实现，跨 RN/Web 稳定渲染，无渐变/发光）。 */
export function ThinkingDepthBars({
  level,
  color,
  size = "sm",
}: {
  level: 0 | 1 | 2 | 3 | 4;
  color: string;
  size?: "sm" | "xs";
}) {
  const scale = size === "xs" ? 0.85 : 1;
  return (
    <View
      accessible={false}
      style={{
        flexDirection: "row",
        alignItems: "flex-end",
        gap: 1.5,
        height: Math.round(12 * scale),
        flexShrink: 0,
      }}
    >
      {DEPTH_BAR_HEIGHTS.map((height, index) => {
        const opacity = level === 0 ? 0.42 : index < level ? 1 : 0.22;
        return (
          <View
            key={index}
            style={{
              width: 2.2,
              height: Math.max(3, Math.round(height * scale * 10) / 10),
              borderRadius: 1,
              backgroundColor: color,
              opacity,
            }}
          />
        );
      })}
    </View>
  );
}

/** 服务商几何单字母微标（16×16 / 18×18 等宽方框，取代 Sparkles）。 */
export function ProviderMonogram({
  colors,
  providerId,
  providerLabel,
  accent = false,
  size = 16,
}: {
  colors: Colors;
  providerId: string;
  providerLabel?: string;
  accent?: boolean;
  size?: number;
}) {
  const letter = providerMonogram(providerId, providerLabel);
  return (
    <View
      accessible={false}
      style={{
        width: size,
        height: size,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: accent ? withAlpha(colors.accent, 0.45) : colors.border,
        backgroundColor: accent ? withAlpha(colors.accent, 0.12) : colors.surface2,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Text
        numberOfLines={1}
        {...MONO_PROPS}
        style={{
          fontFamily: MONO_FONT,
          fontSize: 11,
          lineHeight: 12,
          fontWeight: "600",
          color: accent ? colors.accent : colors.foregroundMuted,
        }}
      >
        {letter}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------- ModelPicker 主组件

export interface ModelPickerProps {
  colors: Colors;
  bot: Bot;
  host: BotHost;
  chatId: string | null;
  agent?: PaseoAgent | null;
  compact: boolean;
  disabled?: boolean;
  /** 新会话或群成员的临时/局部模型覆盖（chatId === null 时使用）。 */
  modelOverride?: ChatModelOverride | null;
  onModelOverrideChange?(next: ChatModelOverride | null): void;
  onRefreshAgent?(): Promise<RefreshAgentResult>;
  onOpenChatInBots?(chatId: string): void;
  /** 跨服务商续聊成功后的父层导航守卫回调（即使本组件卸载仍能由父层校验当前选中会话与可见性）。 */
  onForkedChat?(sourceAgentId: string, newAgentId: string): void;
  /** 群成员独立模型切换模式：复用全部 UI 与交互，提交走群成员 RPC 回调。 */
  overrideMode?: "group_member";
  /** 群成员在本群是否已有活跃 Agent（决定跨 Provider 时是否需要 Fork 确认）。 */
  hasActiveAgent?: boolean;
  /** 群成员模型提交回调，返回服务端提示与部分警告。 */
  onApplyGroupModelOverride?(
    next: ChatModelOverride | null,
  ): Promise<{ notice?: string | null; partialWarning?: string | null }>;
  /** 成员正在运行中时阻止跨 Provider Fork 的提示文案。 */
  crossProviderBlockedReason?: string | null;
  /** 强制使用居中 Modal 展示选择面板（适用于右侧抽屉等窄容器，避免 Popover 被裁切）。 */
  useModal?: boolean;
}

/** 输入框底部工具栏左侧的双轨模型与思考强度微胶囊 + 独立弹出面板（桌面 Popover / 移动 Modal）。 */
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
  overrideMode,
  hasActiveAgent = false,
  onApplyGroupModelOverride,
  crossProviderBlockedReason = null,
  useModal = false,
}: ModelPickerProps) {
  const { t, bi } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const providersQuery = useProviders(host);
  const deletedChatKeys = useDeletedChatKeys();
  const setChatModel = useRpc(chatSetModelRpc);
  const setChatThinking = useRpc(chatSetThinkingRpc);
  const forkChatWithModel = useRpc(chatForkWithModelRpc);
  const isGroupMemberMode = overrideMode === "group_member";
  const effectiveHasSession = isGroupMemberMode ? hasActiveAgent : chatId !== null;
  const openAsModal = compact || useModal;

  const [activeMenu, setActiveMenu] = useState<ActiveMenu>("none");
  const [switchingTarget, setSwitchingTarget] = useState<"model" | "thinking" | null>(null);
  const [otherExpanded, setOtherExpanded] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const wrapperRef = useRef<View>(null);
  const activeChatIdRef = useRef<string | null>(chatId);
  activeChatIdRef.current = chatId;
  const modelHover = useHover();
  const thinkingHover = useHover();

  const switching = switchingTarget !== null;
  const providers: readonly PickerProviderEntry[] = providersQuery.data ?? [];
  const effective = useMemo(
    () => resolveEffectiveModelSelection({ bot, agent, chatId, override: modelOverride, providers }),
    [bot, agent, chatId, modelOverride, providers],
  );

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

  const filteredCurrentModels = useMemo(() => {
    if (!currentProviderEntry) return [];
    const matched = filterProviderModels([currentProviderEntry], searchQuery);
    return matched[0]?.models ?? [];
  }, [currentProviderEntry, searchQuery]);

  const filteredOtherProviders = useMemo(
    () => filterProviderModels(otherProviders, searchQuery),
    [otherProviders, searchQuery],
  );

  const totalModelCount = useMemo(
    () => providers.reduce((sum, entry) => sum + (entry.models ?? []).filter((m) => m.isSelectable !== false).length, 0),
    [providers],
  );

  useEffect(() => {
    if (activeMenu === "none" || openAsModal) return;
    return listenForOutsideDismiss(wrapperRef.current, () => setActiveMenu("none"));
  }, [activeMenu, openAsModal]);

  // 切换会话或 Bot 时关闭面板并清空搜索，避免跨会话误操作。
  useEffect(() => {
    setActiveMenu("none");
    setOtherExpanded(false);
    setSearchQuery("");
  }, [bot.id, chatId]);

  const applyGroupOverride = async (
    next: ChatModelOverride | null,
    targetKind: "model" | "thinking",
  ) => {
    if (!onApplyGroupModelOverride) return;
    setSwitchingTarget(targetKind);
    setActiveMenu("none");
    try {
      const result = await onApplyGroupModelOverride(next);
      if (result?.partialWarning) {
        toast.show(t("model.partialWarning", { error: result.partialWarning }), { variant: "warning" });
      } else {
        toast.show(result?.notice || t("group.member.modelSwitched"), { variant: "success" });
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSwitchingTarget(null);
    }
  };

  const handleSelectSameProviderModel = async (targetModelId: string | null, explicitThinkingOptionId?: string | null) => {
    if (switching || effective.snapshotPending) return;
    const targetModel = targetModelId ? currentModels.find((m) => m.id === targetModelId) : currentModels.find((m) => m.isDefault);
    const keepThinking = Boolean(
      effective.thinkingOptionId && targetModel?.thinkingOptions?.some((opt) => opt.id === effective.thinkingOptionId),
    );
    const nextThinking =
      explicitThinkingOptionId !== undefined
        ? explicitThinkingOptionId
        : keepThinking
          ? effective.thinkingOptionId
          : null;

    if (isGroupMemberMode) {
      const next = computeNextNewChatOverride(bot, modelOverride, {
        provider: effective.providerId,
        model: targetModelId,
        thinkingOptionId: nextThinking,
      });
      await applyGroupOverride(next, "model");
      return;
    }

    if (chatId === null) {
      const next = computeNextNewChatOverride(bot, modelOverride, {
        provider: effective.providerId,
        model: targetModelId,
        thinkingOptionId: nextThinking,
      });
      onModelOverrideChange?.(next);
      setActiveMenu("none");
      return;
    }

    if (!host.isLocal) {
      toast.error(t("model.remoteUnsupported"));
      return;
    }

    const shouldSendThinking =
      explicitThinkingOptionId !== undefined || Boolean(effective.thinkingOptionId && !keepThinking);

    setSwitchingTarget("model");
    setActiveMenu("none");
    try {
      const result = await setChatModel({
        agentId: chatId,
        modelId: targetModelId,
        ...(shouldSendThinking ? { thinkingOptionId: nextThinking } : {}),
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
      setSwitchingTarget(null);
    }
  };

  const handleSelectThinking = async (thinkingOptionId: string | null) => {
    if (switching || effective.snapshotPending) return;
    if ((effective.thinkingOptionId ?? null) === thinkingOptionId) {
      setActiveMenu("none");
      return;
    }
    if (isGroupMemberMode) {
      const next = computeNextNewChatOverride(bot, modelOverride, {
        provider: effective.providerId,
        model: effective.modelId,
        thinkingOptionId,
      });
      await applyGroupOverride(next, "thinking");
      return;
    }
    if (chatId === null) {
      const next = computeNextNewChatOverride(bot, modelOverride, {
        provider: effective.providerId,
        model: effective.modelId,
        thinkingOptionId,
      });
      onModelOverrideChange?.(next);
      setActiveMenu("none");
      return;
    }

    if (!host.isLocal) {
      toast.error(t("model.remoteUnsupported"));
      return;
    }

    setSwitchingTarget("thinking");
    setActiveMenu("none");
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
      setSwitchingTarget(null);
    }
  };

  const handleSelectOtherProviderModel = async (
    providerEntry: PickerProviderEntry,
    modelInfo: PickerModelInfo,
    explicitThinkingOptionId: string | null = null,
  ) => {
    if (switching || effective.snapshotPending) return;
    const resolvedModeId = resolveModeIdForTargetProvider(bot, providerEntry.provider, providerEntry.defaultModeId);

    if (isGroupMemberMode) {
      const next = computeNextNewChatOverride(bot, modelOverride, {
        provider: providerEntry.provider,
        model: modelInfo.id,
        thinkingOptionId: explicitThinkingOptionId,
        ...(resolvedModeId !== undefined ? { modeId: resolvedModeId } : {}),
      });
      if (hasActiveAgent && effective.providerId !== providerEntry.provider) {
        setActiveMenu("none");
        if (crossProviderBlockedReason) {
          toast.show(crossProviderBlockedReason, { variant: "warning" });
          return;
        }
        const targetProviderLabel = providerEntry.label ?? providerEntry.provider;
        const confirmed = await confirmDialog({
          title: t("model.fork.title"),
          message: t("group.member.modelForkMessage", {
            oldProvider: effective.providerLabel,
            newProvider: targetProviderLabel,
            newModel: modelInfo.label,
          }),
          confirmLabel: t("model.fork.confirm"),
          cancelLabel: t("common.cancel"),
        });
        if (!confirmed) return;
      }
      await applyGroupOverride(next, "model");
      return;
    }

    if (!isCrossProviderSwitch({ chatId, currentProvider: effective.providerId, targetProvider: providerEntry.provider })) {
      // 新会话：直接写入临时覆盖，切回 bot.provider 时不覆盖 bot.modeId。
      const next = computeNextNewChatOverride(bot, modelOverride, {
        provider: providerEntry.provider,
        model: modelInfo.id,
        thinkingOptionId: explicitThinkingOptionId,
        ...(resolvedModeId !== undefined ? { modeId: resolvedModeId } : {}),
      });
      onModelOverrideChange?.(next);
      setActiveMenu("none");
      return;
    }

    if (!host.isLocal) {
      toast.error(t("model.remoteUnsupported"));
      return;
    }

    const sourceAgentId = chatId;
    if (!sourceAgentId) return;

    setActiveMenu("none");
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

    setSwitchingTarget("model");
    try {
      assertChatNotDeleted(host.key, sourceAgentId, deletedChatKeys);
      const result = await runChatSend(composerDraftKey(host.key, bot.id, sourceAgentId), () => forkChatWithModel({
        botId: bot.id,
        sourceAgentId,
        provider: providerEntry.provider,
        model: modelInfo.id,
        thinkingOptionId: explicitThinkingOptionId,
        // H7：Fork 回 bot.provider 时省略 modeId，由服务端沿用 bot.modeId，绝不覆盖专属权限模式。
        ...(resolvedModeId !== undefined ? { modeId: resolvedModeId } : {}),
        prompt: t("model.fork.prompt"),
      }), "该会话已删除，无法续聊。");
      assertChatNotDeleted(host.key, sourceAgentId, deletedChatKeys);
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
      setSwitchingTarget(null);
    }
  };

  const botDefaultModelId = useMemo(
    () => resolveBotDefaultModelId(bot, providers),
    [bot, providers],
  );
  const sameModelAsBot = useMemo(
    () =>
      isSameModelAsBotDefault({
        bot,
        providerId: effective.providerId,
        modelId: effective.modelId,
        resolvedModelId: effective.resolvedModelId,
        providers,
      }),
    [bot, effective.providerId, effective.modelId, effective.resolvedModelId, providers],
  );

  /** 覆盖态一键恢复 Bot 默认：同服务商原地切回；跨服务商沿用既有 Fork 确认流程。 */
  const handleRestoreBotDefault = async () => {
    if (switching || effective.snapshotPending || effective.isBotDefault) return;
    if (isGroupMemberMode) {
      if (hasActiveAgent && effective.providerId !== bot.provider) {
        setActiveMenu("none");
        if (crossProviderBlockedReason) {
          toast.show(crossProviderBlockedReason, { variant: "warning" });
          return;
        }
        const botProviderEntry = providers.find((entry) => entry.provider === bot.provider);
        const targetProviderLabel = botProviderEntry?.label ?? bot.provider;
        const targetModelLabel =
          (botDefaultModelId
            ? botProviderEntry?.models?.find((m) => m.id === botDefaultModelId)?.label
            : null) ??
          bot.model ??
          targetProviderLabel;
        const confirmed = await confirmDialog({
          title: t("model.fork.title"),
          message: t("group.member.modelForkMessage", {
            oldProvider: effective.providerLabel,
            newProvider: targetProviderLabel,
            newModel: targetModelLabel,
          }),
          confirmLabel: t("model.fork.confirm"),
          cancelLabel: t("common.cancel"),
        });
        if (!confirmed) return;
      }
      await applyGroupOverride(null, "model");
      return;
    }
    if (chatId === null) {
      onModelOverrideChange?.(null);
      setActiveMenu("none");
      return;
    }
    if (effective.providerId === bot.provider) {
      if (sameModelAsBot) {
        await handleSelectThinking(bot.thinkingOptionId ?? null);
      } else {
        await handleSelectSameProviderModel(bot.model ?? null, bot.thinkingOptionId ?? null);
      }
      return;
    }
    const botProviderEntry = providers.find((entry) => entry.provider === bot.provider);
    if (!botProviderEntry) {
      toast.error(bi("Bot's default provider is currently unavailable", "Bot 默认服务商当前不可用"));
      return;
    }
    const selectable = (botProviderEntry.models ?? []).filter((m) => m.isSelectable !== false);
    const botModelInfo =
      (botDefaultModelId ? selectable.find((m) => m.id === botDefaultModelId) : null) ??
      (bot.model ? { id: bot.model, label: bot.model } : selectable[0]);
    if (!botModelInfo) {
      toast.error(bi("Bot's default model is currently unavailable", "Bot 默认模型当前不可用"));
      return;
    }
    await handleSelectOtherProviderModel(botProviderEntry, botModelInfo, bot.thinkingOptionId ?? null);
  };

  const tokens = nativeTokens(colors);
  const triggerDisabled = disabled || switching || !host.api || effective.snapshotPending;

  // 字段级覆盖态：左轨仅看服务商/模型（统一解析 bot.model === null 为服务商默认模型 ID），右轨看思考档位
  const isModelOverridden = !effective.snapshotPending && !sameModelAsBot;
  const isThinkingOverridden =
    !effective.snapshotPending &&
    (effective.thinkingOptionId ?? null) !== (bot.thinkingOptionId ?? null);

  const splitCurrent = useMemo(
    () => splitModelLabel(effective.modelLabel, effective.resolvedModelId),
    [effective.modelLabel, effective.resolvedModelId],
  );
  const modelPrimaryLabel = effective.snapshotPending
    ? t("model.loading")
    : switchingTarget === "model"
      ? t("model.switching")
      : splitCurrent.primary || t("model.pickerTitle");

  const matchedThinking = useMemo(
    () => (effective.thinkingOptionId ? effective.availableThinking.find((opt) => opt.id === effective.thinkingOptionId) ?? { id: effective.thinkingOptionId, label: effective.thinkingLabel ?? effective.thinkingOptionId } : null),
    [effective.thinkingOptionId, effective.thinkingLabel, effective.availableThinking],
  );
  const thinkingShort = formatThinkingShortLabel(matchedThinking, t("model.default"));
  const thinkingLevel = thinkingDepthLevel(effective.thinkingOptionId, effective.availableThinking);
  const showThinkingRail = !effective.snapshotPending && effective.availableThinking.length > 0;

  const modelTooltipText = formatModelTriggerTooltip({
    providerLabel: effective.providerLabel,
    modelLabel: effective.modelLabel,
    isBotDefault: !isModelOverridden,
    defaultTag: t("model.botDefault"),
    overrideTag: bi("Session override", "会话临时覆盖"),
  });

  const thinkingTooltipText = `${t("model.thinking")} · ${effective.thinkingLabel ?? t("model.default")}${isThinkingOverridden ? ` · ${bi("Session override", "会话临时覆盖")}` : ""}`;

  const hasSearch = searchQuery.trim().length > 0;
  const showSearchBox = totalModelCount > 6 || hasSearch;
  const effectiveOtherExpanded = hasSearch ? filteredOtherProviders.length > 0 : otherExpanded;
  const noSearchMatches = hasSearch && filteredCurrentModels.length === 0 && filteredOtherProviders.length === 0;

  const modelPanelBody = (
    <View style={{ gap: 0 }}>
      {/* 顶部覆盖态提示条（非 Bot 默认时显示，支持一键恢复） */}
      {!effective.isBotDefault && !effective.snapshotPending ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            backgroundColor: colors.surface0,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent, flexShrink: 0 }} />
            <Text numberOfLines={1} style={{ fontSize: Math.max(11, ui(11.5)), color: colors.foregroundMuted, flexShrink: 1 }}>
              {isGroupMemberMode
                ? t("group.member.modelOverrideHint")
                : chatId === null
                  ? bi("Temporary override for this new chat", "本次新会话已临时覆盖默认配置")
                  : bi("Temporary override for this chat", "当前会话已临时覆盖默认配置")}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={switching}
            onPress={() => void handleRestoreBotDefault()}
            style={({ pressed }) => ({
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: 4,
              opacity: pressed ? 0.7 : 1,
              flexShrink: 0,
            })}
          >
            <Text style={{ fontSize: Math.max(11, ui(11.5)), fontWeight: "500", color: colors.accent }}>
              {bi("Restore default", "恢复 Bot 默认")}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* 轻量搜索框 */}
      {showSearchBox ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        >
          <Icon name="Search" size={14} color={tokens.foregroundExtraMuted} />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={bi("Search models or providers…", "搜索模型或服务商…")}
            placeholderTextColor={tokens.foregroundExtraMuted}
            autoCapitalize="none"
            autoCorrect={false}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: Math.max(11, ui(12.5)),
              color: colors.foreground,
              paddingVertical: 0,
              ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {}),
            }}
          />
          {hasSearch ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={bi("Clear search", "清除搜索")}
              onPress={() => setSearchQuery("")}
              style={{ paddingHorizontal: 4, paddingVertical: 2 }}
            >
              <Text style={{ fontSize: Math.max(11, ui(11)), color: colors.foregroundMuted }}>
                {bi("Clear", "清除")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: compact ? 420 : 320 }} contentContainerStyle={{ padding: 10, gap: 10 }}>
        {chatId !== null && !host.isLocal ? (
          <View style={{ padding: 8, borderRadius: 6, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border }}>
            <Text style={{ fontSize: Math.max(11, ui(12)), color: colors.foregroundMuted }}>{t("model.remoteUnsupported")}</Text>
          </View>
        ) : null}

        {providersQuery.isLoading ? (
          <View style={{ paddingVertical: 18, alignItems: "center", justifyContent: "center", gap: 6 }}>
            <ActivityIndicator size="small" color={colors.foregroundMuted} />
            <Text style={{ fontSize: Math.max(11, ui(12)), color: colors.foregroundMuted }}>{t("common.loading")}</Text>
          </View>
        ) : noSearchMatches ? (
          <View style={{ paddingVertical: 22, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ fontSize: Math.max(11, ui(12)), color: tokens.foregroundExtraMuted }}>
              {bi("No matching models found", "未找到匹配模型")}
            </Text>
          </View>
        ) : (
          <>
            {/* 当前服务商区块 */}
            {filteredCurrentModels.length > 0 ? (
              <View style={{ gap: 4 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 6, paddingBottom: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <ProviderMonogram colors={colors} providerId={effective.providerId} providerLabel={effective.providerLabel} size={16} />
                    <Text style={{ fontSize: Math.max(11, ui(11.5)), fontWeight: "500", color: colors.foregroundMuted }}>
                      {effective.providerLabel}
                    </Text>
                  </View>
                  <Text style={{ fontSize: Math.max(11, ui(11)), color: tokens.foregroundExtraMuted }}>
                    {!effectiveHasSession
                      ? isGroupMemberMode
                        ? bi("Applies on first reply", "首次发言生效")
                        : bi("Applies to new chat", "新会话生效")
                      : bi("Switches in place", "当前会话原地切换")}
                  </Text>
                </View>
                {filteredCurrentModels.map((modelInfo) => {
                  const isSelected = effective.resolvedModelId === modelInfo.id;
                  const isBotDef =
                    bot.provider === effective.providerId &&
                    (botDefaultModelId !== null ? modelInfo.id === botDefaultModelId : bot.model === null && Boolean(modelInfo.isDefault));
                  const parts = splitModelLabel(modelInfo.label, modelInfo.id);
                  return (
                    <ModelOptionRow
                      key={modelInfo.id}
                      colors={colors}
                      primary={parts.primary}
                      secondary={parts.secondary}
                      badge={isBotDef ? t("model.botDefault") : undefined}
                      selected={isSelected}
                      onPress={() => void handleSelectSameProviderModel(modelInfo.id)}
                    />
                  );
                })}
              </View>
            ) : null}

            {/* 其他服务商区块（默认折叠） */}
            {filteredOtherProviders.length > 0 ? (
              <View style={{ gap: 6, borderTopWidth: filteredCurrentModels.length > 0 ? 1 : 0, borderTopColor: colors.border, paddingTop: filteredCurrentModels.length > 0 ? 8 : 0 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: effectiveOtherExpanded }}
                  onPress={() => setOtherExpanded((value) => !value)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 6,
                    paddingVertical: 5,
                    borderRadius: 6,
                    backgroundColor: pressed ? colors.surface2 : "transparent",
                  })}
                >
                  <Text style={{ fontSize: Math.max(11, ui(11.5)), fontWeight: "500", color: colors.foregroundMuted }}>
                    {t("model.otherProviders")} ({filteredOtherProviders.length})
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    {effectiveHasSession ? (
                      <Text style={{ fontSize: Math.max(11, ui(11)), color: tokens.foregroundExtraMuted }}>
                        {bi("Fork chat", "Fork 续聊")}
                      </Text>
                    ) : null}
                    <Icon name={effectiveOtherExpanded ? "ChevronDown" : "ChevronRight"} size={13} color={tokens.foregroundExtraMuted} />
                  </View>
                </Pressable>

                {effectiveOtherExpanded ? (
                  <View style={{ gap: 10 }}>
                    {effectiveHasSession ? (
                      <View
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          borderRadius: 6,
                          backgroundColor: withAlpha(tokens.statusDotWarning, 0.11),
                          borderWidth: 1,
                          borderColor: withAlpha(tokens.statusDotWarning, 0.28),
                        }}
                      >
                        <Text style={{ fontSize: Math.max(11, ui(11.5)), lineHeight: 16, color: tokens.statusDotWarning }}>
                          {crossProviderBlockedReason ||
                            bi(
                              "Switching to another provider starts a continuation chat (Fork) with your current context.",
                              "切换其他服务商将携带上下文新建续聊（Fork），不影响原会话记录。",
                            )}
                        </Text>
                      </View>
                    ) : null}

                    {filteredOtherProviders.map((entry) => {
                      const models = entry.models ?? [];
                      const providerLabel = (entry.label ?? entry.provider) + (entry.status === "ready" ? "" : ` (${entry.status})`);
                      return (
                        <View key={entry.provider} style={{ gap: 3 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, paddingVertical: 2 }}>
                            <ProviderMonogram colors={colors} providerId={entry.provider} providerLabel={entry.label} size={16} />
                            <Text style={{ fontSize: Math.max(11, ui(11.5)), fontWeight: "500", color: colors.foregroundMuted }}>
                              {providerLabel}
                            </Text>
                          </View>
                          {models.map((modelInfo) => {
                            const parts = splitModelLabel(modelInfo.label, modelInfo.id);
                            const isBotDef =
                              bot.provider === entry.provider &&
                              (botDefaultModelId !== null ? modelInfo.id === botDefaultModelId : bot.model === null && Boolean(modelInfo.isDefault));
                            return (
                              <ModelOptionRow
                                key={`${entry.provider}:${modelInfo.id}`}
                                colors={colors}
                                primary={parts.primary}
                                secondary={parts.secondary}
                                badge={isBotDef ? t("model.botDefault") : undefined}
                                selected={false}
                                onPress={() => void handleSelectOtherProviderModel(entry, modelInfo)}
                              />
                            );
                          })}
                        </View>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );

  const thinkingPanelBody = (
    <View style={{ padding: 6, gap: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, paddingVertical: 5 }}>
        <Text style={{ fontSize: Math.max(11, ui(11.5)), fontWeight: "500", color: colors.foregroundMuted }}>
          {t("model.thinking")}
        </Text>
        <Text style={{ fontSize: Math.max(11, ui(11)), color: tokens.foregroundExtraMuted }}>
          {bi("Instant", "即刻生效")}
        </Text>
      </View>

      <ThinkingMenuRow
        colors={colors}
        label={t("model.default")}
        level={0}
        badge={bot.provider === effective.providerId && bot.thinkingOptionId === null ? t("model.botDefault") : undefined}
        selected={effective.thinkingOptionId === null}
        onPress={() => void handleSelectThinking(null)}
      />
      {effective.availableThinking.map((opt) => (
        <ThinkingMenuRow
          key={opt.id}
          colors={colors}
          label={opt.label}
          level={thinkingDepthLevel(opt.id, effective.availableThinking)}
          badge={bot.provider === effective.providerId && bot.thinkingOptionId === opt.id ? t("model.botDefault") : undefined}
          selected={effective.thinkingOptionId === opt.id}
          onPress={() => void handleSelectThinking(opt.id)}
        />
      ))}
    </View>
  );

  const popoverShadowStyle = {
    backgroundColor: colors.surface1,
    borderWidth: 1,
    borderColor: tokens.borderAccent,
    borderRadius: 12,
    overflow: "hidden" as const,
    shadowColor: tokens.dark ? withAlpha(colors.surface0, 0.88) : withAlpha(colors.foreground, 0.14),
    shadowOffset: { width: 0, height: 8 },
    shadowRadius: 20,
    shadowOpacity: 1,
    elevation: 10,
  };

  return (
    <View
      ref={wrapperRef}
      collapsable={false}
      style={{ position: "relative", flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}
    >
      {/* 左轨：模型微胶囊（窄宽时优先收缩） */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={modelTooltipText}
        accessibilityState={{ expanded: activeMenu === "model", disabled: triggerDisabled }}
        disabled={triggerDisabled}
        onPress={() => setActiveMenu((cur) => (cur === "model" ? "none" : "model"))}
        {...tooltip(modelTooltipText)}
        {...modelHover.hoverProps}
        style={({ pressed }) => ({
          height: 28,
          maxWidth: compact ? 164 : 230,
          minWidth: 0,
          flexShrink: 1,
          paddingHorizontal: 8,
          borderRadius: 14,
          borderWidth: 1,
          borderColor:
            activeMenu === "model"
              ? colors.accent
              : isModelOverridden
                ? withAlpha(colors.accent, 0.45)
                : colors.border,
          backgroundColor: pressed || modelHover.hovered || activeMenu === "model" ? colors.surface2 : colors.surface1,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          opacity: triggerDisabled ? 0.55 : 1,
        })}
      >
        {switchingTarget === "model" || effective.snapshotPending ? (
          <ActivityIndicator size="small" color={colors.foregroundMuted} />
        ) : (
          <ProviderMonogram
            colors={colors}
            providerId={effective.providerId}
            providerLabel={effective.providerLabel}
            accent={isModelOverridden}
            size={16}
          />
        )}
        <Text
          numberOfLines={1}
          style={{
            flexShrink: 1,
            minWidth: 0,
            fontSize: Math.max(11, ui(12)),
            color: modelHover.hovered || activeMenu === "model" || isModelOverridden ? colors.foreground : colors.foregroundMuted,
            fontWeight: isModelOverridden ? "500" : "400",
          }}
        >
          {modelPrimaryLabel}
        </Text>
        <Icon name={activeMenu === "model" ? "ChevronUp" : "ChevronDown"} size={11} color={tokens.foregroundExtraMuted} />
      </Pressable>

      {/* 右轨：思考档位独立微胶囊（flexShrink: 0，永不截断、永不折行） */}
      {showThinkingRail ? (
        <View style={{ position: "relative", flexShrink: 0 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={thinkingTooltipText}
            accessibilityState={{ expanded: activeMenu === "thinking", disabled: triggerDisabled }}
            disabled={triggerDisabled}
            onPress={() => setActiveMenu((cur) => (cur === "thinking" ? "none" : "thinking"))}
            {...tooltip(thinkingTooltipText)}
            {...thinkingHover.hoverProps}
            style={({ pressed }) => ({
              height: 28,
              flexShrink: 0,
              paddingHorizontal: 8,
              borderRadius: 14,
              borderWidth: 1,
              borderColor:
                activeMenu === "thinking"
                  ? colors.accent
                  : isThinkingOverridden
                    ? withAlpha(colors.accent, 0.45)
                    : colors.border,
              backgroundColor: pressed || thinkingHover.hovered || activeMenu === "thinking" ? colors.surface2 : colors.surface1,
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              opacity: triggerDisabled ? 0.55 : 1,
            })}
          >
            {switchingTarget === "thinking" ? (
              <ActivityIndicator size="small" color={colors.foregroundMuted} />
            ) : (
              <ThinkingDepthBars
                level={thinkingLevel}
                color={isThinkingOverridden || activeMenu === "thinking" ? colors.accent : colors.foregroundMuted}
              />
            )}
            <Text
              numberOfLines={1}
              {...MONO_PROPS}
              style={{
                fontFamily: MONO_FONT,
                fontSize: Math.max(11, ui(11.5)),
                color: thinkingHover.hovered || activeMenu === "thinking" || isThinkingOverridden ? colors.foreground : colors.foregroundMuted,
                fontWeight: isThinkingOverridden ? "500" : "400",
              }}
            >
              {thinkingShort}
            </Text>
            <Icon name={activeMenu === "thinking" ? "ChevronUp" : "ChevronDown"} size={11} color={tokens.foregroundExtraMuted} />
          </Pressable>

          {/* 右轨专属：轻量思考强度直切 Popover（桌面端 208px） */}
          {activeMenu === "thinking" && !openAsModal ? (
            <View
              accessibilityRole="menu"
              style={{
                position: "absolute",
                left: 0,
                bottom: 36,
                width: 208,
                zIndex: 60,
                ...popoverShadowStyle,
              }}
            >
              {thinkingPanelBody}
            </View>
          ) : null}
        </View>
      ) : null}

      {/* 左轨专属：模型选择 Popover（桌面端 344px） */}
      {activeMenu === "model" && !openAsModal ? (
        <View
          accessibilityRole="menu"
          style={{
            position: "absolute",
            left: 0,
            bottom: 36,
            width: 344,
            maxWidth: 368,
            zIndex: 60,
            ...popoverShadowStyle,
          }}
        >
          {modelPanelBody}
        </View>
      ) : null}

      {/* 移动端 / 窄抽屉 Modal：左轨模型选择 */}
      {activeMenu === "model" && openAsModal ? (
        <Modal title={t("model.pickerTitle")} open onOpenChange={(value) => !value && setActiveMenu("none")}>
          <Modal.Content contentContainerStyle={{ padding: 0 }}>{modelPanelBody}</Modal.Content>
        </Modal>
      ) : null}

      {/* 移动端 / 窄抽屉 Modal：右轨思考强度 */}
      {activeMenu === "thinking" && openAsModal ? (
        <Modal title={t("model.thinking")} open onOpenChange={(value) => !value && setActiveMenu("none")}>
          <Modal.Content contentContainerStyle={{ padding: 8 }}>{thinkingPanelBody}</Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- 列表行子组件

function ModelOptionRow({
  colors,
  primary,
  secondary,
  badge,
  selected,
  onPress,
}: {
  colors: Colors;
  primary: string;
  secondary?: string;
  badge?: string;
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
        paddingVertical: 7,
        borderRadius: 7,
        backgroundColor: pressed || hovered || selected ? colors.surface2 : "transparent",
      })}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{
              flexShrink: 1,
              fontSize: Math.max(11, ui(13)),
              color: colors.foreground,
              fontWeight: selected ? "500" : "400",
            }}
          >
            {primary}
          </Text>
          {badge ? (
            <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, flexShrink: 0 }}>
              <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>{badge}</Text>
            </View>
          ) : null}
        </View>
        {secondary ? (
          <Text
            numberOfLines={1}
            {...MONO_PROPS}
            style={{
              fontFamily: MONO_FONT,
              fontSize: 11,
              color: tokens.foregroundExtraMuted,
            }}
          >
            {secondary}
          </Text>
        ) : null}
      </View>
      {selected ? <Icon name="Check" size={14} color={colors.accent} /> : null}
    </Pressable>
  );
}

function ThinkingMenuRow({
  colors,
  label,
  level,
  badge,
  selected,
  onPress,
}: {
  colors: Colors;
  label: string;
  level: 0 | 1 | 2 | 3 | 4;
  badge?: string;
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
        justifyContent: "space-between",
        gap: 8,
        paddingHorizontal: 8,
        paddingVertical: 7,
        borderRadius: 7,
        backgroundColor: pressed || hovered || selected ? colors.surface2 : "transparent",
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
        <ThinkingDepthBars level={level} color={selected ? colors.accent : colors.foregroundMuted} />
        <Text
          numberOfLines={1}
          style={{
            fontSize: Math.max(11, ui(12.5)),
            color: selected ? colors.foreground : colors.foregroundMuted,
            fontWeight: selected ? "500" : "400",
            flexShrink: 1,
          }}
        >
          {label}
        </Text>
        {badge ? (
          <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, flexShrink: 0 }}>
            <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>{badge}</Text>
          </View>
        ) : null}
      </View>
      {selected ? <Icon name="Check" size={14} color={colors.accent} /> : null}
    </Pressable>
  );
}
