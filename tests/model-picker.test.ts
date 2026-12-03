import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.web ?? options.default },
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  Text: "Text",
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
  formatModelPillLabel,
  isCrossProviderSwitch,
  resolveEffectiveModelSelection,
  resolveModeIdForTargetProvider,
  shortenModelLabel,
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
});
