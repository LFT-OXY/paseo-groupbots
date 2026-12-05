import type { Bot } from "../shared/bot";

/** 只取显示名需要的字段，兼容 providers.snapshot 的条目结构。 */
export interface ProviderLabelEntry {
  provider: string;
  label?: string | null;
  models?: readonly { id: string; label?: string | null }[] | null;
}

/**
 * Bot 卡片上的模型显示名：provider 返回了模型 label 就用 label，取不到回退到模型 ID；
 * 没选模型时显示服务商名（同样优先 label），都没有时用 fallback。
 */
export function modelDisplayName(bot: Pick<Bot, "provider" | "model">, providers: readonly ProviderLabelEntry[] | null | undefined, fallback: string): string {
  const entry = providers?.find((candidate) => candidate.provider === bot.provider);
  if (bot.model) return entry?.models?.find((model) => model.id === bot.model)?.label || bot.model;
  if (bot.provider) return entry?.label || bot.provider;
  return fallback;
}
