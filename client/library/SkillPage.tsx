import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { skillNeedsReview, type Bot, type LibrarySkill } from "../../shared/bot";
import { skillImportStartRpc, skillImportStatusRpc, skillReadRpc } from "../../shared/rpc";
import { errorText, MONO_FONT, MONO_PROPS } from "../native";
import { Alert, Button, CardNote, SectionLink } from "../panel/controls";
import { code, codeLine } from "../typography";
import { BotsCard, DangerZone, PageTitle } from "./parts";
import { EditSkillSheet, ReviewSkillSheet, runAsyncSkillImport, type SavedSkill } from "./SkillSheets";
import { translateServerError, useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

interface SkillPageProps {
  colors: Colors;
  skill: LibrarySkill;
  bots: Bot[];
  /** Compact layouts show the name in the back bar instead of a page title. */
  showTitle: boolean;
  onPatch(patch: Partial<LibrarySkill>): void;
  onToggleBot(bot: Bot, on: boolean): void;
  onImported(skills: SavedSkill[], skippedCount?: number, jobId?: string, seq?: number): void;
  onDelete(): void;
}

export const skillQueryKey = (id: string) => ["paseo-bots", "library-skill", id];

/** Imports stored as "github.com/owner/repo/path" update from "owner/repo/path"; links update from themselves. */
function updateSource(source: string): string | null {
  if (source.startsWith("github.com/")) return source.slice("github.com/".length);
  return /^https?:\/\//i.test(source) ? source : null;
}

export function SkillPage({ colors, skill, bots, showTitle, onPatch, onToggleBot, onImported, onDelete }: SkillPageProps) {
  const { bi } = useI18n();
  const read = useRpc(skillReadRpc);
  const startImport = useRpc(skillImportStartRpc);
  const pollStatus = useRpc(skillImportStatusRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const file = useQuery({ queryKey: skillQueryKey(skill.id), queryFn: () => read({ id: skill.id }) });
  const [editing, setEditing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [updating, setUpdating] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const source = updateSource(skill.source);
  const needsReview = skillNeedsReview(skill, file.data?.sha ?? null);
  const changedSinceReview = typeof skill.reviewedSha === "string" && needsReview;

  const update = async () => {
    if (!source) return;
    setUpdating(true);
    try {
      const result = await runAsyncSkillImport(source, startImport, pollStatus, () => !mounted.current);
      if (!result || !mounted.current) return;
      onImported(result.skills, result.skippedCount, result.jobId, result.seq);
      await queryClient.invalidateQueries({ queryKey: skillQueryKey(skill.id) });
      toast.show(
        result.skippedCount > 0
          ? bi("Skill updated ({count} skipped file(s))", "技能已更新（已跳过 {count} 个非文本或超大文件）", { count: result.skippedCount })
          : bi("Skill updated", "技能已更新"),
        { variant: "success" },
      );
    } catch (error) {
      if (mounted.current) {
        toast.error(bi("Couldn't update: {error}", "更新失败：{error}", { error: translateServerError(errorText(error)) }));
      }
    } finally {
      if (mounted.current) setUpdating(false);
    }
  };

  return (
    <>
      {showTitle ? <PageTitle colors={colors} title={skill.id} /> : null}
      {needsReview && file.data && !file.data.missing ? (
        <View style={{ marginBottom: 24, gap: 12 }}>
          <Alert
            colors={colors}
            variant="warning"
            title={changedSinceReview ? bi("SKILL.md changed since you reviewed it", "SKILL.md 在上次复核后发生了变更") : bi("Review before bots use it", "启用前请先复核内容")}
            description={changedSinceReview ? bi("Bots stop using it until you read the new version.", "在重新复核新版本之前，Bot 将暂停使用该技能。") : bi("Skills from outside arrive switched off. Read it, then turn it on.", "外部导入的技能默认关闭，阅读确认后再启用。")}
          />
          <View style={{ alignItems: "flex-start" }}>
            <Button colors={colors} variant="outline" icon="ScanEye" label={bi("Review", "复核")} onPress={() => setReviewing(true)} />
          </View>
        </View>
      ) : null}
      <SettingsSection title={bi("Skill", "技能")}>
        <SettingsCard>
          <SettingsSwitch
            label={bi("Enabled", "已启用")}
            hint={needsReview ? bi("Review it to turn it on", "复核后即可启用") : bi("When off, no bot gets this skill", "关闭后所有 Bot 都不会加载该技能")}
            value={skill.enabled && !needsReview}
            onValueChange={(enabled) => (enabled && needsReview ? setReviewing(true) : onPatch({ enabled }))}
          />
          {source ? <SettingsAction label={bi("Source", "来源")} hint={skill.source} actionLabel={updating ? bi("Updating...", "更新中...") : bi("Update", "更新")} disabled={updating} onPress={() => void update()} /> : null}
        </SettingsCard>
      </SettingsSection>

      <BotsCard colors={colors} bots={bots} noun="skill" uses={(bot) => bot.skillIds.includes(skill.id)} onToggle={onToggleBot} />

      <SettingsSection
        title="SKILL.md"
        info={bi("What a bot reads before a task this skill covers.", "Bot 在执行对应任务前会阅读此文档。")}
        trailing={file.data && !file.data.missing ? <SectionLink colors={colors} icon="Pencil" label={bi("Edit", "编辑")} onPress={() => setEditing(true)} /> : undefined}
      >
        <SettingsCard>
          {file.isLoading ? (
            <View style={{ padding: 16, alignItems: "center" }}>
              <ActivityIndicator size="small" color={colors.foregroundMuted} />
            </View>
          ) : file.data?.missing ? (
            <CardNote colors={colors} text={source ? bi("SKILL.md is missing. Update the skill to fetch it again.", "缺少 SKILL.md，请点击更新重新拉取。") : bi("SKILL.md is missing.", "缺少 SKILL.md。")} />
          ) : (
            <View style={{ padding: 16 }}>
              <Text selectable {...MONO_PROPS} style={{ fontFamily: MONO_FONT, fontSize: code(), lineHeight: codeLine(), color: colors.foreground }}>
                {file.data?.text ?? ""}
              </Text>
            </View>
          )}
        </SettingsCard>
      </SettingsSection>

      <DangerZone
        label={bi("Delete skill", "删除技能")}
        hint={bi("Removes it from the library and from every bot", "从技能库和所有 Bot 中移除")}
        actionLabel={bi("Delete", "删除")}
        confirmTitle={bi("Delete skill?", "删除技能？")}
        confirmMessage={bi('Delete "{id}"? Its files are removed and no bot will get it any more.', "确定删除「{id}」？相关文件将被移除，所有 Bot 将不再加载此技能。", { id: skill.id })}
        onConfirm={onDelete}
      />

      {editing && file.data ? (
        <EditSkillSheet
          colors={colors}
          id={skill.id}
          saved={file.data.text}
          onClose={() => setEditing(false)}
          onSaved={(description, sha) => {
            setEditing(false);
            // You wrote it, so it counts as reviewed.
            onPatch({ description, reviewedSha: sha });
            void queryClient.invalidateQueries({ queryKey: skillQueryKey(skill.id) });
          }}
        />
      ) : null}
      {reviewing && file.data?.sha ? (
        <ReviewSkillSheet
          colors={colors}
          id={skill.id}
          text={file.data.text}
          sha={file.data.sha}
          files={file.data.files}
          onClose={() => setReviewing(false)}
          onApprove={(sha) => {
            setReviewing(false);
            onPatch({ enabled: true, reviewedSha: sha });
          }}
        />
      ) : null}
    </>
  );
}
