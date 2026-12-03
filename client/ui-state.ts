import type { BotListUi } from "../shared/bot";
import type { LanguagePreference } from "../shared/i18n";

/** 合并侧栏本地 UI 变更到最新持久化 ui，绝不覆盖全局设置字段（language / openChatsInPaseo / density / enableGenUi）。 */
export function mergeSidebarUi(persisted: BotListUi, sidebarNext: BotListUi): BotListUi {
  return {
    ...sidebarNext,
    language: persisted.language,
    openChatsInPaseo: persisted.openChatsInPaseo,
    density: persisted.density,
    enableGenUi: persisted.enableGenUi,
  };
}

/**
 * 串行保存语言设置并在失败时严格回滚到最后一次已确认持久化的值，
 * 防止连续点击时闭包旧值覆盖最新已保存语言。
 */
export async function commitLanguageChange(options: {
  next: LanguagePreference;
  committedRef: { current: LanguagePreference };
  applyLocal(lang: LanguagePreference): void;
  persist(lang: LanguagePreference): Promise<boolean>;
}): Promise<boolean> {
  const { next, committedRef, applyLocal, persist } = options;
  applyLocal(next);
  const ok = await persist(next);
  if (ok) {
    committedRef.current = next;
    return true;
  }
  applyLocal(committedRef.current);
  return false;
}
