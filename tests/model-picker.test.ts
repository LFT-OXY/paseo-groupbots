import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.web ?? options.default },
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  NativeModules: {},
  TurboModuleRegistry: { get: () => null },
}));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => vi.fn() }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", Modal: "Modal", ScrollView: "ScrollView", useToast: () => ({ show: vi.fn(), error: vi.fn() }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));

import {
  computeNextNewChatOverride,
  filterProviderModels,
  formatModelPillLabel,
  formatModelTriggerTooltip,
  formatThinkingShortLabel,
  isCrossProviderSwitch,
  isSameModelAsBotDefault,
  providerMonogram,
  resolveBotDefaultModelId,
  resolveEffectiveModelSelection,
  resolveModeIdForTargetProvider,
  shortenModelLabel,
  splitModelLabel,
  thinkingDepthLevel,
  type PickerProviderEntry,
} from "../client/chat/composer/ModelPicker";

const PROVIDERS: PickerProviderEntry[] = [
  {
    provider: "claude",
    label: "Claude",
    status: "ready",
    defaultModeId: "default",
    models: [
      {
        id: "claude-sonnet-4-5-20250929",
        label: "Claude Sonnet 4.5",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ],
      },
      {
        id: "claude-opus-4-1",
        label: "Claude Opus 4.1",
        thinkingOptions: [{ id: "high", label: "High" }],
      },
    ],
  },
  {
    provider: "codex",
    label: "Codex",
    status: "ready",
    defaultModeId: "auto",
    models: [
      {
        id: "gpt-5.4",
        label: "GPT-5.4",
        isDefault: true,
        thinkingOptions: [{ id: "medium", label: "Medium" }, { id: "xhigh", label: "Extra High" }],
      },
    ],
  },
];

describe("client/chat/composer/ModelPicker helpers", () => {
  it("shortens model labels and formats model pill text with optional thinking", () => {
    expect(shortenModelLabel("anthropic/claude-sonnet-4-5-20250929")).toBe("claude-sonnet-4-5");
    expect(shortenModelLabel("gpt-5.4-latest")).toBe("gpt-5.4");
    expect(formatModelPillLabel({ modelLabel: "Claude Sonnet 4.5", thinkingLabel: null })).toBe("Claude Sonnet 4.5");
    expect(formatModelPillLabel({ modelLabel: "Claude Sonnet 4.5", thinkingLabel: "Medium" })).toBe("Claude Sonnet 4.5 · Medium");
    expect(formatModelPillLabel({ modelLabel: "", thinkingLabel: null, fallbackLabel: "会话模型" })).toBe("会话模型");
  });

  it("resolves effective model & thinking for existing chat from live agent snapshot", () => {
    const bot = { provider: "claude", model: null, thinkingOptionId: null };
    const agent = { provider: "claude", model: "claude-opus-4-1", thinkingOptionId: "high" };

    const result = resolveEffectiveModelSelection({
      bot,
      agent,
      chatId: "agent-1",
      override: null,
      providers: PROVIDERS,
    });

    expect(result.providerId).toBe("claude");
    expect(result.resolvedModelId).toBe("claude-opus-4-1");
    expect(result.modelLabel).toBe("Claude Opus 4.1");
    expect(result.thinkingLabel).toBe("High");
    expect(result.isBotDefault).toBe(false);
    expect(result.snapshotPending).toBe(false);
  });

  it("prioritizes agent.runtimeInfo.model and effectiveThinkingOptionId over stale top-level agent fields", () => {
    const bot = { provider: "claude", model: null, thinkingOptionId: null };
    const agent = {
      provider: "claude",
      model: "claude-sonnet-4-5-20250929",
      thinkingOptionId: "low",
      runtimeInfo: {
        model: "claude-opus-4-1",
        thinkingOptionId: "high",
      },
      effectiveThinkingOptionId: "high",
    };

    const result = resolveEffectiveModelSelection({
      bot,
      agent,
      chatId: "agent-runtime",
      override: null,
      providers: PROVIDERS,
    });
    expect(result.resolvedModelId).toBe("claude-opus-4-1");
    expect(result.modelLabel).toBe("Claude Opus 4.1");
    expect(result.thinkingOptionId).toBe("high");
    expect(result.thinkingLabel).toBe("High");

    // runtimeInfo.thinkingOptionId 在缺少 effectiveThinkingOptionId 时优先于 agent.thinkingOptionId
    const fromRuntime = resolveEffectiveModelSelection({
      bot,
      agent: {
        provider: "claude",
        model: "claude-sonnet-4-5-20250929",
        thinkingOptionId: "low",
        runtimeInfo: { model: "claude-sonnet-4-5-20250929", thinkingOptionId: "medium" },
      },
      chatId: "agent-runtime-2",
      override: null,
      providers: PROVIDERS,
    });
    expect(fromRuntime.thinkingOptionId).toBe("medium");
    expect(fromRuntime.thinkingLabel).toBe("Medium");
  });
  it("resolves new chat override without mutating bot defaults and preserves bot.modeId on A->B->A switch (H7)", () => {
    const bot = { provider: "claude", model: null, thinkingOptionId: "low", modeId: "bypassPermissions" };

    const defaultSel = resolveEffectiveModelSelection({
      bot,
      agent: null,
      chatId: null,
      override: null,
      providers: PROVIDERS,
    });
    expect(defaultSel.providerId).toBe("claude");
    expect(defaultSel.resolvedModelId).toBe("claude-sonnet-4-5-20250929");
    expect(defaultSel.thinkingLabel).toBe("Low");
    expect(defaultSel.isBotDefault).toBe(true);
    expect(defaultSel.snapshotPending).toBe(false);

    // A -> B：携带目标服务商默认模式
    const toCodex = computeNextNewChatOverride(bot, null, { provider: "codex", model: "gpt-5.4", modeId: "auto" });
    expect(toCodex).toEqual({ provider: "codex", model: "gpt-5.4", thinkingOptionId: null, modeId: "auto" });

    const overriddenSel = resolveEffectiveModelSelection({
      bot,
      agent: null,
      chatId: null,
      override: toCodex,
      providers: PROVIDERS,
    });
    expect(overriddenSel.providerId).toBe("codex");
    expect(overriddenSel.modelLabel).toBe("GPT-5.4");
    expect(overriddenSel.thinkingLabel).toBeNull();
    expect(overriddenSel.availableThinking.map((o) => o.id)).toEqual(["medium", "xhigh"]);
    expect(overriddenSel.isBotDefault).toBe(false);

    // B -> A（切换回 bot.provider 的不同模型）：绝不覆盖 bot.modeId（modeId 必须省略）
    const backToClaudeOpus = computeNextNewChatOverride(bot, toCodex, { provider: "claude", model: "claude-opus-4-1", modeId: "default" });
    expect(backToClaudeOpus).toEqual({ provider: "claude", model: "claude-opus-4-1", thinkingOptionId: null });
    expect("modeId" in (backToClaudeOpus ?? {})).toBe(false);

    // Fork 目标模式解析：切回 bot.provider 返回 undefined 以沿用 bot.modeId；切到其他服务商返回其默认 modeId
    expect(resolveModeIdForTargetProvider(bot, "claude", "default")).toBeUndefined();
    expect(resolveModeIdForTargetProvider(bot, "codex", "auto")).toBe("auto");

    // 切回与 Bot 默认一致时返回 null
    const reset = computeNextNewChatOverride(bot, { provider: "claude", model: "claude-opus-4-1", thinkingOptionId: "low" }, { model: null });
    expect(reset).toBeNull();
  });

  it("marks existing chat snapshotPending before agent loads and displays real modelId for retired models", () => {
    const bot = { provider: "claude", model: null, thinkingOptionId: null };

    const pending = resolveEffectiveModelSelection({
      bot,
      agent: null,
      chatId: "agent-loading",
      override: null,
      providers: PROVIDERS,
    });
    expect(pending.snapshotPending).toBe(true);

    const retired = resolveEffectiveModelSelection({
      bot,
      agent: { provider: "claude", model: "claude-3-retired-20240101", thinkingOptionId: null },
      chatId: "agent-old",
      override: null,
      providers: PROVIDERS,
    });
    expect(retired.snapshotPending).toBe(false);
    expect(retired.modelLabel).toBe("claude-3-retired-20240101");
    expect(retired.resolvedModelId).toBe("claude-3-retired-20240101");
  });

  it("identifies cross-provider switches only for existing chats", () => {
    expect(isCrossProviderSwitch({ chatId: null, currentProvider: "claude", targetProvider: "codex" })).toBe(false);
    expect(isCrossProviderSwitch({ chatId: "agent-1", currentProvider: "claude", targetProvider: "claude" })).toBe(false);
    expect(isCrossProviderSwitch({ chatId: "agent-1", currentProvider: "claude", targetProvider: "codex" })).toBe(true);
  });

  it("splits long model labels into clean primary name and monospace secondary identifier", () => {
    expect(splitModelLabel("Gemini 4 Neon · gemini-check-2026", "magpie/gemini-4-neon-gemini-check-2026")).toEqual({
      primary: "Gemini 4 Neon",
      secondary: "gemini-check-2026",
    });
    expect(splitModelLabel("Claude Sonnet 4.5", "claude-sonnet-4-5-20250929")).toEqual({
      primary: "Claude Sonnet 4.5",
      secondary: "claude-sonnet-4-5-20250929",
    });
    expect(splitModelLabel("anthropic/claude-sonnet-4-5-20250929")).toEqual({
      primary: "claude-sonnet-4-5",
      secondary: "anthropic/claude-sonnet-4-5-20250929",
    });
    expect(splitModelLabel("GPT-5.4", "gpt-5.4")).toEqual({
      primary: "GPT-5.4",
      secondary: "",
    });
  });

  it("maps thinking depth bars (0..4) and formats non-truncating short labels for the right rail", () => {
    const standard = [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
      { id: "xhigh", label: "Extra High" },
    ];
    expect(thinkingDepthLevel(null, standard)).toBe(0);
    expect(thinkingDepthLevel("low", standard)).toBe(1);
    expect(thinkingDepthLevel("medium", standard)).toBe(2);
    expect(thinkingDepthLevel("high", standard)).toBe(3);
    expect(thinkingDepthLevel("xhigh", standard)).toBe(4);
    expect(thinkingDepthLevel("custom-top", [{ id: "custom-a", label: "A" }, { id: "custom-top", label: "Top" }])).toBe(4);

    expect(formatThinkingShortLabel(null, "默认")).toBe("默认");
    expect(formatThinkingShortLabel({ id: "low", label: "Low" }, "默认")).toBe("Low");
    expect(formatThinkingShortLabel({ id: "medium", label: "Medium" }, "默认")).toBe("Med");
    expect(formatThinkingShortLabel({ id: "high", label: "High" }, "默认")).toBe("High");
    expect(formatThinkingShortLabel({ id: "xhigh", label: "Extra High" }, "默认")).toBe("XHigh");
  });

  it("generates provider monograms, filters models by name/id/provider, and formats trigger tooltip", () => {
    expect(providerMonogram("codex", "Codex")).toBe("X");
    expect(providerMonogram("claude", "Claude")).toBe("C");
    expect(providerMonogram("magpie", "Magpie")).toBe("M");
    expect(providerMonogram("custom-ai", "Zeta")).toBe("Z");

    // 按模型名过滤
    const byModel = filterProviderModels(PROVIDERS, "opus");
    expect(byModel).toHaveLength(1);
    expect(byModel[0]?.provider).toBe("claude");
    expect(byModel[0]?.models?.map((m) => m.id)).toEqual(["claude-opus-4-1"]);

    // 按服务商名过滤保留该服务商下全部可选模型
    const byProvider = filterProviderModels(PROVIDERS, "codex");
    expect(byProvider).toHaveLength(1);
    expect(byProvider[0]?.models?.map((m) => m.id)).toEqual(["gpt-5.4"]);

    // 无匹配返回空数组
    expect(filterProviderModels(PROVIDERS, "non-existent-model")).toEqual([]);

    expect(
      formatModelTriggerTooltip({
        providerLabel: "Magpie",
        modelLabel: "Gemini 4 Neon · gemini-check-2026",
        isBotDefault: false,
        defaultTag: "Bot 默认",
        overrideTag: "会话临时覆盖",
      }),
    ).toBe("Magpie · Gemini 4 Neon · gemini-check-2026 · 会话临时覆盖");
  });

  it("treats runtime-resolved provider default model as Bot default when bot.model is null", () => {
    const bot = { provider: "claude", model: null, thinkingOptionId: null };

    // 运行时 agent 已解析为服务商默认模型 claude-sonnet-4-5-20250929，不应误判为临时覆盖
    const resolvedDefault = resolveEffectiveModelSelection({
      bot,
      agent: {
        provider: "claude",
        model: "claude-sonnet-4-5-20250929",
        thinkingOptionId: null,
      },
      chatId: "agent-default-1",
      override: null,
      providers: PROVIDERS,
    });
    expect(resolveBotDefaultModelId(bot, PROVIDERS)).toBe("claude-sonnet-4-5-20250929");
    expect(resolvedDefault.isBotDefault).toBe(true);
    expect(
      isSameModelAsBotDefault({
        bot,
        providerId: resolvedDefault.providerId,
        modelId: resolvedDefault.modelId,
        resolvedModelId: resolvedDefault.resolvedModelId,
        providers: PROVIDERS,
      }),
    ).toBe(true);

    // 仅思考强度覆盖、模型仍是服务商默认时：左轨模型不标覆盖，整体 isBotDefault 为 false
    const thinkingOnlyOverride = resolveEffectiveModelSelection({
      bot,
      agent: {
        provider: "claude",
        model: "claude-sonnet-4-5-20250929",
        thinkingOptionId: "high",
      },
      chatId: "agent-default-2",
      override: null,
      providers: PROVIDERS,
    });
    expect(thinkingOnlyOverride.isBotDefault).toBe(false);
    expect(
      isSameModelAsBotDefault({
        bot,
        providerId: thinkingOnlyOverride.providerId,
        modelId: thinkingOnlyOverride.modelId,
        resolvedModelId: thinkingOnlyOverride.resolvedModelId,
        providers: PROVIDERS,
      }),
    ).toBe(true);

    // 切换到非默认模型时明确识别为覆盖态
    const modelOverride = resolveEffectiveModelSelection({
      bot,
      agent: {
        provider: "claude",
        model: "claude-opus-4-1",
        thinkingOptionId: null,
      },
      chatId: "agent-default-3",
      override: null,
      providers: PROVIDERS,
    });
    expect(modelOverride.isBotDefault).toBe(false);
    expect(
      isSameModelAsBotDefault({
        bot,
        providerId: modelOverride.providerId,
        modelId: modelOverride.modelId,
        resolvedModelId: modelOverride.resolvedModelId,
        providers: PROVIDERS,
      }),
    ).toBe(false);

    // 服务商模型均未显式标 isDefault 时，回落到首个可选模型
    const providersWithoutExplicitDefault: PickerProviderEntry[] = [
      {
        provider: "demo",
        label: "Demo",
        status: "ready",
        models: [
          { id: "demo-hidden", label: "Hidden", isSelectable: false },
          { id: "demo-first", label: "Demo First" },
          { id: "demo-second", label: "Demo Second" },
        ],
      },
    ];
    expect(resolveBotDefaultModelId({ provider: "demo", model: null }, providersWithoutExplicitDefault)).toBe("demo-first");
    const fallbackDefault = resolveEffectiveModelSelection({
      bot: { provider: "demo", model: null, thinkingOptionId: null },
      agent: { provider: "demo", model: "demo-first", thinkingOptionId: null },
      chatId: "agent-demo",
      override: null,
      providers: providersWithoutExplicitDefault,
    });
    expect(fallbackDefault.isBotDefault).toBe(true);
  });
});
