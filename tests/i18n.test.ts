import { afterEach, describe, expect, it, vi } from "vitest";
import { BotListUiSchema, DEFAULT_BOT_LIST_UI } from "../shared/bot";
import { commitLanguageChange, mergeSidebarUi } from "../client/ui-state";
import {
  EN_MESSAGES,
  ZH_CN_MESSAGES,
  formatMessage,
  isLanguagePreference,
  normalizeLocale,
  resolveLocale,
  translate,
  type MessageKey,
} from "../shared/i18n";
import {
  bi,
  bindPluginI18n,
  getLanguagePreference,
  getResolvedLocale,
  resetI18nForTests,
  setI18nHostScope,
  setLanguagePreference,
  syncLanguagePreference,
  t,
  translateServerError,
} from "../client/i18n";

describe("shared/i18n", () => {
  it("normalizes locale variants to en or zh-CN", () => {
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans")).toBe("zh-CN");
    expect(normalizeLocale("zh_TW")).toBe("zh-CN");
    expect(normalizeLocale("ZH")).toBe("zh-CN");
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("ja-JP")).toBe("en");
    expect(normalizeLocale("")).toBe("en");
    expect(normalizeLocale(undefined)).toBe("en");
  });

  it("resolves auto against host locale and respects explicit overrides", () => {
    expect(resolveLocale("auto", "zh-CN")).toBe("zh-CN");
    expect(resolveLocale("auto", "en-US")).toBe("en");
    expect(resolveLocale("auto", undefined)).toBe("en");
    expect(resolveLocale("zh-CN", "en-US")).toBe("zh-CN");
    expect(resolveLocale("en", "zh-CN")).toBe("en");
  });

  it("validates language preferences", () => {
    expect(isLanguagePreference("auto")).toBe(true);
    expect(isLanguagePreference("zh-CN")).toBe(true);
    expect(isLanguagePreference("en")).toBe(true);
    expect(isLanguagePreference("fr")).toBe(false);
    expect(isLanguagePreference(null)).toBe(false);
  });

  it("keeps EN_MESSAGES and ZH_CN_MESSAGES keys in sync", () => {
    const enKeys = Object.keys(EN_MESSAGES).sort();
    const zhKeys = Object.keys(ZH_CN_MESSAGES).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  it("interpolates placeholders and preserves missing ones", () => {
    expect(formatMessage("Imported {count} skills", { count: 3 })).toBe("Imported 3 skills");
    expect(formatMessage("Hello {name}, {missing}", { name: "Bot" })).toBe("Hello Bot, {missing}");
    expect(translate("zh-CN", "settings.language.label")).toBe("显示语言");
    expect(translate("en", "settings.language.label")).toBe("Interface language");
    expect(translate("en", "nonexistent.key" as MessageKey)).toBe("nonexistent.key");
  });
});

describe("client/i18n", () => {
  afterEach(() => {
    resetI18nForTests();
    vi.unstubAllGlobals();
  });

  it("defaults to auto preference and en resolved locale in test environments", () => {
    resetI18nForTests();
    expect(getLanguagePreference()).toBe("auto");
    expect(getResolvedLocale()).toBe("en");
    expect(t("common.cancel")).toBe("Cancel");
    expect(bi("Open in Bots", "在 Bots 中打开")).toBe("Open in Bots");
  });

  it("follows host i18n locale and reacts to host subscribe updates", () => {
    const listeners = new Set<() => void>();
    const host = {
      locale: "zh-CN",
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const unbind = bindPluginI18n(host);
    expect(getResolvedLocale()).toBe("zh-CN");
    expect(t("common.cancel")).toBe("取消");
    expect(bi("Open in Bots", "在 Bots 中打开")).toBe("在 Bots 中打开");

    host.locale = "en-US";
    for (const listener of listeners) listener();
    expect(getResolvedLocale()).toBe("en");
    expect(t("common.cancel")).toBe("Cancel");

    unbind();
    host.locale = "zh-CN";
    for (const listener of listeners) listener();
    expect(getResolvedLocale()).toBe("en");
  });

  it("handles host i18n without subscribe defensively", () => {
    const unbind = bindPluginI18n({ locale: "zh-Hans" });
    expect(getResolvedLocale()).toBe("zh-CN");
    expect(() => unbind()).not.toThrow();
  });

  it("switches preference manually, persists to localStorage, and syncs from settings", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    });

    setLanguagePreference("zh-CN");
    expect(getLanguagePreference()).toBe("zh-CN");
    expect(getResolvedLocale()).toBe("zh-CN");
    expect(storage.get("paseo-bots:language:v1")).toBe("zh-CN");
    expect(bi("New bot", "新建 Bot")).toBe("新建 Bot");

    syncLanguagePreference("en");
    expect(getLanguagePreference()).toBe("en");
    expect(getResolvedLocale()).toBe("en");
    expect(storage.get("paseo-bots:language:v1")).toBe("en");
    expect(bi("New bot", "新建 Bot")).toBe("New bot");
  });

  it("isolates web language cache per hostId", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    });

    setI18nHostScope("host-a");
    setLanguagePreference("zh-CN");
    expect(storage.get("paseo-bots:language:v1:host-a")).toBe("zh-CN");

    setI18nHostScope("host-b");
    expect(getLanguagePreference()).toBe("auto");
    setLanguagePreference("en");
    expect(storage.get("paseo-bots:language:v1:host-b")).toBe("en");
    expect(storage.get("paseo-bots:language:v1:host-a")).toBe("zh-CN");

    setI18nHostScope("host-a");
    expect(getLanguagePreference()).toBe("zh-CN");
  });

  it("localizes common skill server errors in zh-CN and keeps originals in en", () => {
    setLanguagePreference("en");
    expect(translateServerError("No SKILL.md found in repository")).toBe("No SKILL.md found in repository");

    setLanguagePreference("zh-CN");
    expect(translateServerError("Import job not found or expired")).toBe(
      "导入任务不存在或已过期，请刷新技能库检查是否已导入，或重新导入。",
    );
    expect(translateServerError("The repository is too large to import safely")).toBe(
      "该仓库体积过大，无法安全导入整库，请改用直链 SKILL.md 地址导入。",
    );
    expect(translateServerError("No SKILL.md found in repository")).toContain("SKILL.md");
    expect(translateServerError("Skill has over 200 files")).toContain("200");
    expect(translateServerError("File exceeds 2 MB limit")).toContain("2 MB");
    expect(translateServerError("Skill package exceeds 20 MB total size")).toContain("20 MB");
  });

  it("rolls back to the last committed language (zh-CN) when a subsequent switch to en fails", async () => {
    const committedRef = { current: "auto" as "auto" | "zh-CN" | "en" };

    const firstOk = await commitLanguageChange({
      next: "zh-CN",
      committedRef,
      applyLocal: setLanguagePreference,
      persist: async () => true,
    });
    expect(firstOk).toBe(true);
    expect(committedRef.current).toBe("zh-CN");
    expect(getLanguagePreference()).toBe("zh-CN");
    expect(getResolvedLocale()).toBe("zh-CN");

    const secondOk = await commitLanguageChange({
      next: "en",
      committedRef,
      applyLocal: setLanguagePreference,
      persist: async () => false,
    });
    expect(secondOk).toBe(false);
    expect(committedRef.current).toBe("zh-CN");
    expect(getLanguagePreference()).toBe("zh-CN");
    expect(getResolvedLocale()).toBe("zh-CN");
  });

  it("preserves persisted language, openChatsInPaseo, density, and enableGenUi when merging sidebar UI mutations", () => {
    const persisted = {
      ...DEFAULT_BOT_LIST_UI,
      language: "zh-CN" as const,
      openChatsInPaseo: true,
      density: "spacious" as const,
      enableGenUi: true,
    };
    const staleSidebar = {
      ...DEFAULT_BOT_LIST_UI,
      collapsed: ["bot-1"],
      chatSort: "activity" as const,
      language: "auto" as const,
      openChatsInPaseo: false,
      density: "compact" as const,
      enableGenUi: false,
    };
    const merged = mergeSidebarUi(persisted, staleSidebar);
    expect(merged.collapsed).toEqual(["bot-1"]);
    expect(merged.chatSort).toBe("activity");
    expect(merged.language).toBe("zh-CN");
    expect(merged.openChatsInPaseo).toBe(true);
    expect(merged.density).toBe("spacious");
    expect(merged.enableGenUi).toBe(true);
  });

  it("keeps BotListUiSchema backward compatible with language, openChatsInPaseo, density, and enableGenUi defaults", () => {
    expect(BotListUiSchema.parse({})).toMatchObject({
      openChatsInPaseo: false,
      language: "auto",
      density: "normal",
      enableGenUi: false,
    });
    expect(BotListUiSchema.parse({ language: "zh-CN", openChatsInPaseo: true, density: "compact", enableGenUi: true })).toMatchObject({
      language: "zh-CN",
      openChatsInPaseo: true,
      density: "compact",
      enableGenUi: true,
    });
  });
});
