import type { BotListUi } from "../shared/bot";
import type { LanguagePreference } from "../shared/i18n";

/** 合并侧栏本地 UI 变更到最新持久化 ui，绝不覆盖全局设置字段与独立键级持久化的 chatTitles。 */
export function mergeSidebarUi(persisted: BotListUi, sidebarNext: BotListUi): BotListUi {
  return {
    ...sidebarNext,
    language: persisted.language,
    openChatsInPaseo: persisted.openChatsInPaseo,
    density: persisted.density,
    enableGenUi: persisted.enableGenUi,
    chatTitles: persisted.chatTitles,
    // 墓碑只能追加，旧窗口的侧栏快照不能复活已删除会话。
    deletedChatKeys: [...new Set([...(persisted.deletedChatKeys ?? []), ...(sidebarNext.deletedChatKeys ?? [])])],
    workspaceMode: persisted.workspaceMode,
    groupLoopCap: persisted.groupLoopCap,
  };
}

/** 将本地单键乐观重命名覆盖（null 表示恢复默认删除该键）叠加到最新持久化 chatTitles 上。 */
export function applyPendingChatTitles(
  persisted: Readonly<Record<string, string>> | undefined,
  pending: Readonly<Record<string, string | null>>,
): Record<string, string> {
  const keys = Object.keys(pending);
  if (keys.length === 0) return { ...(persisted ?? {}) };
  const next: Record<string, string> = { ...(persisted ?? {}) };
  for (const key of keys) {
    const value = pending[key];
    if (value) next[key] = value;
    else delete next[key];
  }
  return next;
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
