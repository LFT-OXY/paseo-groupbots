import { randomSeed } from "../shared/avatar";
import type { Bot, BotAvatar, BotDefaults, BotGroup, Library, Playbook, Preset } from "../shared/bot";
import { newBot, type BotTemplate } from "../shared/templates";

// 新建 Bot 弹窗的草稿：选起点（自定义 / 模板 / 预设）只是填充草稿，点「创建」才一次性写入。

export type DraftOrigin = { kind: "custom" } | { kind: "template"; id: string } | { kind: "preset"; id: string };

export interface NewBotDraft {
  origin: DraftOrigin;
  // 身份
  name: string;
  title: string;
  description: string;
  avatar: BotAvatar;
  soul: string;
  /** 来自预设的流程手册，弹窗里不编辑，创建时原样带上。 */
  playbooks: Playbook[];
  // 模型（provider 为空表示自动选择就绪的服务商）
  provider: string;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  // 能力
  skillIds: string[];
  mcpServerIds: string[];
  apps: string[];
  contactBots: Bot["contactBots"];
  // 团队：null 为不加入
  teamId: string | null;
}

/** 模板文案按界面语言取（与旧弹窗起点列表的文案一致）。 */
export interface TemplateCopy {
  title: string;
  description: string;
}

/** 资料库里当前能给 Bot 用的 Skill / MCP（不可用的在弹窗里置灰，不进入草稿）。 */
export function usableSkillIds(library: Library): Set<string> {
  return new Set(library.skills.filter((skill) => skill.enabled && skill.reviewedSha !== null).map((skill) => skill.id));
}
export function usableMcpIds(library: Library): Set<string> {
  return new Set(library.mcpServers.filter((server) => server.enabled).map((server) => server.id));
}

function modelFields(defaults: BotDefaults): Pick<NewBotDraft, "provider" | "model" | "modeId" | "thinkingOptionId" | "contactBots"> {
  // 模型、权限模式、思考强度只对选它们时的服务商有意义（同 applyDefaults）。
  const same = !!defaults.provider;
  return {
    provider: defaults.provider,
    model: same ? defaults.model : null,
    modeId: same ? defaults.modeId : null,
    thinkingOptionId: same ? defaults.thinkingOptionId : null,
    contactBots: defaults.contactBots,
  };
}

/**
 * 按起点组装草稿。模型部分沿用上次创建时的设置（BotDefaults）；当前预设结构不带模型，
 * 所以预设起点同样沿用默认值。
 */
export function draftFromOrigin(
  origin: DraftOrigin,
  input: { defaults: BotDefaults; library: Library; templates: readonly BotTemplate[]; presets: readonly Preset[]; templateCopy?(template: BotTemplate): TemplateCopy; seed?: string },
): NewBotDraft {
  const base = { origin, ...modelFields(input.defaults), playbooks: [] as Playbook[], skillIds: [] as string[], mcpServerIds: [] as string[], apps: [] as string[], teamId: null };
  const avatar = (seed: string, from?: Partial<BotAvatar>): BotAvatar => ({ seed, palette: null, shape: "circle", imageUrl: null, ...from });
  if (origin.kind === "template") {
    const template = input.templates.find((entry) => entry.id === origin.id);
    if (template) {
      const copy = input.templateCopy?.(template) ?? { title: template.title, description: template.description };
      return { ...base, name: template.name, title: copy.title, description: copy.description, avatar: avatar(template.avatarSeed), soul: template.soul };
    }
  }
  if (origin.kind === "preset") {
    const preset = input.presets.find((entry) => entry.id === origin.id);
    if (preset) {
      const usable = usableSkillIds(input.library);
      return {
        ...base,
        name: preset.name,
        title: preset.title,
        description: preset.description,
        avatar: { ...preset.avatar },
        soul: preset.soul,
        playbooks: preset.playbooks,
        skillIds: preset.skillIds.filter((id) => usable.has(id)),
      };
    }
  }
  return { ...base, origin: { kind: "custom" }, name: "", title: "", description: "", avatar: avatar(input.seed ?? randomSeed()), soul: "" };
}

/** 用户能改的字段有没有偏离起点；用于切换起点、关闭弹窗前的确认。 */
export function draftChanged(draft: NewBotDraft, baseline: NewBotDraft): boolean {
  const pick = ({ origin: _origin, ...fields }: NewBotDraft) => fields;
  return JSON.stringify(pick(draft)) !== JSON.stringify(pick(baseline));
}

export function canCreateDraft(draft: NewBotDraft): boolean {
  return draft.name.trim().length > 0;
}

/** 「能力 N」：选中的 Skill + MCP + 应用。只数当前可用的项。 */
export function capabilityCount(draft: Pick<NewBotDraft, "skillIds" | "mcpServerIds" | "apps">, library: Library): number {
  const skills = usableSkillIds(library);
  const servers = usableMcpIds(library);
  return draft.skillIds.filter((id) => skills.has(id)).length + draft.mcpServerIds.filter((id) => servers.has(id)).length + draft.apps.length;
}

export function toggleId(ids: readonly string[], id: string, on: boolean): string[] {
  return on ? [...new Set([...ids, id])] : ids.filter((entry) => entry !== id);
}

/** 草稿变成 Bot：身份、模型、能力一次带上。`provider` 是草稿为「自动」时实际使用的服务商。 */
export function botFromDraft(draft: NewBotDraft, provider: string): Bot {
  const chosen = draft.provider || provider;
  const same = !!draft.provider;
  return {
    ...newBot(chosen),
    name: draft.name.trim().slice(0, 60),
    title: draft.title.trim(),
    description: draft.description.trim(),
    avatar: draft.avatar,
    soul: draft.soul,
    playbooks: draft.playbooks,
    model: same ? draft.model : null,
    modeId: same ? draft.modeId : null,
    thinkingOptionId: same ? draft.thinkingOptionId : null,
    skillIds: [...draft.skillIds],
    mcpServerIds: [...draft.mcpServerIds],
    apps: [...draft.apps],
    contactBots: draft.contactBots,
  };
}

/** 下次新建时沿用的模型设置。 */
export function defaultsFromDraft(draft: NewBotDraft): BotDefaults {
  return { provider: draft.provider, model: draft.model, modeId: draft.modeId, thinkingOptionId: draft.thinkingOptionId, contactBots: draft.contactBots };
}

/** 新 Bot 加入团队：作为普通成员追加，已有负责人不变。团队不存在时原样返回。 */
export function joinTeam(groups: readonly BotGroup[], teamId: string | null, botId: string, now: string): BotGroup[] {
  if (!teamId) return [...groups];
  return groups.map((group) => (group.id === teamId && !group.memberIds.includes(botId) ? { ...group, memberIds: [...group.memberIds, botId], updatedAt: now } : group));
}
