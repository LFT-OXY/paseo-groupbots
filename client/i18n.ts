import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  formatMessage,
  isLanguagePreference,
  resolveLocale,
  translate,
  type LanguagePreference,
  type MessageKey,
  type ResolvedLocale,
} from "../shared/i18n";

const STORAGE_KEY_PREFIX = "paseo-bots:language:v1";

interface StorageLike {
  getItem?(key: string): string | null;
  setItem?(key: string, value: string): void;
}

let activeHostId: string | null = null;

function storageKey(hostId: string | null = activeHostId): string {
  return hostId ? `${STORAGE_KEY_PREFIX}:${hostId}` : STORAGE_KEY_PREFIX;
}

function webStorage(): StorageLike | null {
  const scope = globalThis as { localStorage?: StorageLike; window?: { localStorage?: StorageLike } };
  return scope.window?.localStorage ?? scope.localStorage ?? null;
}

function readCachedLanguage(hostId: string | null = activeHostId): string | null {
  try {
    const store = webStorage();
    if (!store?.getItem) return null;
    return store.getItem(storageKey(hostId)) ?? (hostId ? store.getItem(STORAGE_KEY_PREFIX) : null);
  } catch {
    return null;
  }
}

function writeCachedLanguage(value: string, hostId: string | null = activeHostId): void {
  try {
    webStorage()?.setItem?.(storageKey(hostId), value);
  } catch {
    // 忽略隐私模式或受限环境下的 localStorage 写入失败
  }
}

interface PluginI18nLike {
  readonly locale?: string;
  subscribe?(listener: () => void): () => void;
}

interface I18nSnapshot {
  preference: LanguagePreference;
  hostLocale: string;
  locale: ResolvedLocale;
}

function readCachedPreference(): LanguagePreference {
  const stored = readCachedLanguage();
  return isLanguagePreference(stored) ? stored : "auto";
}

let preference: LanguagePreference = readCachedPreference();
let hostLocale = "en";
let snapshot: I18nSnapshot = {
  preference,
  hostLocale,
  locale: resolveLocale(preference, hostLocale),
};

const listeners = new Set<() => void>();
let unbindHost: (() => void) | null = null;

function emit() {
  const nextLocale = resolveLocale(preference, hostLocale);
  if (snapshot.preference === preference && snapshot.hostLocale === hostLocale && snapshot.locale === nextLocale) return;
  snapshot = { preference, hostLocale, locale: nextLocale };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): I18nSnapshot {
  return snapshot;
}

/** 绑定 Paseo 宿主提供的 client.i18n，监听宿主语言变化。 */
export function bindPluginI18n(i18n: PluginI18nLike | null | undefined): () => void {
  unbindHost?.();
  unbindHost = null;
  if (!i18n) return () => {};
  const syncHost = () => {
    const next = typeof i18n.locale === "string" && i18n.locale.trim() ? i18n.locale : "en";
    if (next !== hostLocale) {
      hostLocale = next;
      emit();
    }
  };
  syncHost();
  if (typeof i18n.subscribe === "function") {
    const off = i18n.subscribe(syncHost);
    unbindHost = () => {
      off();
      unbindHost = null;
    };
    return unbindHost;
  }
  return () => {};
}

/** 订阅有效语言/偏好变化，供插件注册点（设置页、命令中心等）动态刷新标题。 */
export function subscribeI18n(listener: () => void): () => void {
  return subscribe(listener);
}

/** 切换当前宿主作用域，按 hostId 隔离 Web 冷启动语言缓存。 */
export function setI18nHostScope(hostId: string | null | undefined): void {
  const next = typeof hostId === "string" && hostId.trim() ? hostId.trim() : null;
  if (next === activeHostId) return;
  activeHostId = next;
  const cached = readCachedPreference();
  if (cached !== preference) {
    preference = cached;
    emit();
  }
}

/** 独立入口组件使用：按 hostId 同步冷启动语言缓存。 */
export function useHostI18nScope(hostId: string | null | undefined): void {
  useEffect(() => {
    setI18nHostScope(hostId);
  }, [hostId]);
}

/** 更新语言偏好并写入 Web localStorage 冷启动缓存（按当前 hostId 隔离）。 */
export function setLanguagePreference(next: LanguagePreference): void {
  if (!isLanguagePreference(next)) return;
  writeCachedLanguage(next);
  if (next === preference) return;
  preference = next;
  emit();
}

/** 从持久化 botSettings.ui.language 同步当前偏好（仅变更时触发重渲染）。 */
export function syncLanguagePreference(next: LanguagePreference | null | undefined): void {
  if (!isLanguagePreference(next)) return;
  setLanguagePreference(next);
}

export function getLanguagePreference(): LanguagePreference {
  return snapshot.preference;
}

export function getResolvedLocale(): ResolvedLocale {
  return snapshot.locale;
}

/** 非 Hook 场景使用的即时翻译函数（命令中心、回调、Toast 等）。 */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return translate(snapshot.locale, key, params);
}

/** 非 Hook 场景使用的内联双语文案选择（自动按当前解析语言返回英文或简体中文）。 */
export function bi(en: string, zh: string, params?: Record<string, string | number>): string {
  return formatMessage(snapshot.locale === "zh-CN" ? zh : en, params);
}

/** 将常见服务端错误文案按当前语言本地化（英文模式原样返回）。 */
export function translateServerError(message: string): string {
  const text = message.trim();
  if (!text || snapshot.locale !== "zh-CN") return message;
  const lower = text.toLowerCase();
  if (/import job not found|job not found or expired|import job.*expired/.test(lower)) {
    return "导入任务不存在或已过期，请刷新技能库检查是否已导入，或重新导入。";
  }
  if (/no\s+skill\.md|missing\s+skill\.md|skill\.md\s+not\s+found/.test(lower)) {
    return "未找到 SKILL.md 文件，请检查仓库路径或链接是否正确。";
  }
  if (/repository is too large to import safely|truncated|repository.*too large|tree.*too large/.test(lower)) {
    return "该仓库体积过大，无法安全导入整库，请改用直链 SKILL.md 地址导入。";
  }
  if (/(over|more than|exceeds?|limit|maximum|at most)[^.\n]*200[^.\n]*files?|too many files/.test(lower)) {
    return "技能包含的文件数量超过 200 个上限，请精简目录后重试。";
  }
  if (/(20\s*mb|20,\s*000|total[^.\n]*size|package[^.\n]*too large|skill[^.\n]*too large)/.test(lower)) {
    return "技能总大小超过 20 MB 上限，无法导入。";
  }
  if (/(2\s*mb|file[^.\n]*too large|single file[^.\n]*limit)/.test(lower)) {
    return "存在超过 2 MB 单文件大小上限的文件，无法导入。";
  }
  if (/rate limit|403/.test(lower)) {
    return "GitHub API 访问频率受限，请稍后重试。";
  }
  if (/not found|404/.test(lower)) {
    return "未找到目标仓库或路径，请确认地址存在且可公开访问。";
  }
  if (/timed?\s*out|timeout/.test(lower)) {
    return "导入请求超时，请检查网络连接后重试。";
  }
  return message;
}

/** 仅供单测重置模块状态使用。 */
export function resetI18nForTests(): void {
  unbindHost?.();
  unbindHost = null;
  activeHostId = null;
  preference = "auto";
  hostLocale = "en";
  snapshot = { preference: "auto", hostLocale: "en", locale: "en" };
  for (const listener of listeners) listener();
}

export function useI18n() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const tr = useCallback(
    (key: MessageKey, params?: Record<string, string | number>) => translate(state.locale, key, params),
    [state.locale],
  );
  const pick = useCallback(
    (en: string, zh: string, params?: Record<string, string | number>) =>
      formatMessage(state.locale === "zh-CN" ? zh : en, params),
    [state.locale],
  );
  return {
    locale: state.locale,
    preference: state.preference,
    t: tr,
    bi: pick,
    setPreference: setLanguagePreference,
  };
}
