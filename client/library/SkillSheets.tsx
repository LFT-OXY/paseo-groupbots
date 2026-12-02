import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { skillImportStartRpc, skillImportStatusRpc, skillWriteRpc } from "../../shared/rpc";
import { parseSkillFrontmatter, parseSkillSource, sanitizeSkillName, scanSkillText, skillMarkdown } from "../../shared/skills";
import { Alert, Button, FormTextArea, InputField, SheetActions, SheetFooter, TextAreaField } from "../panel/controls";
import { code, codeLine, ui } from "../typography";
import { errorText, MONO_FONT, MONO_PROPS } from "../native";
import { translateServerError, useI18n } from "../i18n";

import { runAsyncSkillImport, type SavedSkill } from "./import-job";
export { reconcilePendingSkillImports, runAsyncSkillImport, type PendingSkillImportRecord, type SavedSkill } from "./import-job";

type Colors = PluginTheme["colors"];


function ErrorLine({ colors, text, tone = "error" }: { colors: Colors; text: string | null; tone?: "error" | "warning" }) {
  return text ? (
    <Text accessibilityRole="alert" style={{ fontSize: ui(12), color: tone === "warning" ? colors.statusWarning : colors.statusDanger, marginLeft: 4 }}>
      {text}
    </Text>
  ) : null;
}

/** Fetches one skill, or every skill in a repository or folder, into the library. */
export function ImportSkillsSheet({ colors, onClose, onImported }: { colors: Colors; onClose(): void; onImported(skills: SavedSkill[], skippedCount?: number, jobId?: string, seq?: number): void }) {
  const { bi } = useI18n();
  const startImport = useRpc(skillImportStartRpc);
  const pollStatus = useRpc(skillImportStatusRpc);
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  let sourceError: string | null = null;
  try {
    if (source.trim()) parseSkillSource(source);
  } catch (caught) {
    sourceError = translateServerError(errorText(caught));
  }
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await runAsyncSkillImport(source.trim(), startImport, pollStatus, () => !mounted.current);
      if (!result || !mounted.current) return;
      onImported(result.skills, result.skippedCount, result.jobId, result.seq);
    } catch (caught) {
      if (mounted.current) {
        setError(bi("Couldn't import: {error}", "导入失败：{error}", { error: translateServerError(errorText(caught)) }));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <Modal title={bi("Import skills", "导入技能")} open onOpenChange={(open) => !open && !busy && onClose()}>
      <Modal.Content contentContainerStyle={{ gap: 0 }}>
        <SettingsSection title={bi("From GitHub or a link", "从 GitHub 仓库或链接导入")} info={bi("A repository or folder brings in every SKILL.md inside it (up to 30). Importing a skill that's already here updates it.", "支持导入仓库或目录中的全部 SKILL.md（最多 30 个）。重复导入同名技能会自动更新。")}>
          <SettingsCard>
            <InputField colors={colors} label={bi("Source", "来源")} hint={bi('"owner/repo", a GitHub folder or a SKILL.md link', '支持 "owner/repo"、GitHub 目录地址或 SKILL.md 直链')} error={sourceError} initialValue="" placeholder="anthropics/skills/skills/pdf" onChangeText={setSource} />
          </SettingsCard>
          <ErrorLine colors={colors} text={error} />
        </SettingsSection>
        <SheetFooter>
          <Button colors={colors} size="md" label={bi("Cancel", "取消")} disabled={busy} onPress={onClose} style={{ flex: 1 }} />
          <Button colors={colors} size="md" variant="default" label={busy ? bi("Importing...", "导入中...") : bi("Import", "导入")} loading={busy} disabled={!source.trim() || !!sourceError} onPress={() => void run()} style={{ flex: 1 }} />
        </SheetFooter>
      </Modal.Content>
    </Modal>
  );
}

/** Writes a new skill here: a name, when to use it, and its instructions. */
export function NewSkillSheet({ colors, taken, onClose, onCreated }: { colors: Colors; taken: string[]; onClose(): void; onCreated(skill: SavedSkill): void }) {
  const { bi } = useI18n();
  const write = useRpc(skillWriteRpc);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = name.trim() ? sanitizeSkillName(name) : "";
  const nameError = id && taken.includes(id) ? bi('"{id}" is already in the library', "技能「{id}」已存在", { id }) : null;
  const nameHint = id && id !== name.trim() ? bi('Saved as "{id}"', "将保存为「{id}」", { id }) : bi("Lowercase letters, numbers and dashes", "仅支持小写字母、数字和短横线");
  const canCreate = !!id && !nameError && !!description.trim() && !!body.trim();

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = await write({ id, text: skillMarkdown(id, description, body) });
      onCreated({ id, description: saved.description, source: "", reviewedSha: saved.sha });
    } catch (caught) {
      setError(bi("Couldn't save: {error}", "保存失败：{error}", { error: errorText(caught) }));
      setBusy(false);
    }
  };

  return (
    <Modal title={bi("New skill", "新建技能")} open onOpenChange={(open) => !open && !busy && onClose()}>
      <Modal.Content contentContainerStyle={{ gap: 0 }}>
        <View style={{ marginBottom: 24 }}>
          <SettingsCard>
            <InputField colors={colors} label={bi("Name", "名称")} hint={nameHint} error={nameError} initialValue="" placeholder="weekly-report" onChangeText={setName} />
            <InputField colors={colors} label={bi("When to use it", "适用场景")} hint={bi("Bots see this line and decide from it", "Bot 会根据此描述判断是否使用该技能")} initialValue="" placeholder={bi("Use when asked for the weekly status report", "例如：当需要撰写周报时使用")} onChangeText={setDescription} />
            <TextAreaField
              colors={colors}
              label={bi("Instructions", "技能说明")}
              hint={bi("Markdown. Bots read it before a task the skill covers.", "Markdown 格式，Bot 在执行相关任务前会阅读此文档。")}
              value={body}
              onChangeText={setBody}
              minHeight={240}
              placeholder={"# Weekly report\n\n1. Collect the merged pull requests from the last 7 days.\n2. ..."}
            />
          </SettingsCard>
        </View>
        <ErrorLine colors={colors} text={error} />
        <SheetFooter>
          <Button colors={colors} size="md" label={bi("Cancel", "取消")} disabled={busy} onPress={onClose} style={{ flex: 1 }} />
          <Button colors={colors} size="md" variant="default" label={bi("Create skill", "创建技能")} loading={busy} disabled={!canCreate} onPress={() => void create()} style={{ flex: 1 }} />
        </SheetFooter>
      </Modal.Content>
    </Modal>
  );
}

/** Edits SKILL.md as text; the description is read back from its frontmatter. */
export function EditSkillSheet({ colors, id, saved, onClose, onSaved }: { colors: Colors; id: string; saved: string; onClose(): void; onSaved(description: string, sha: string): void }) {
  const { bi } = useI18n();
  const write = useRpc(skillWriteRpc);
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = draft !== saved;
  const meta = parseSkillFrontmatter(draft);
  const warning = !meta.description ? bi("Add a description: line to the frontmatter so bots know when to use it", "请在 frontmatter 中添加 description 字段，以便 Bot 知道何时使用") : meta.name && meta.name !== id ? bi('The name in the frontmatter should be "{id}"', "frontmatter 中的 name 应为「{id}」", { id }) : null;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await write({ id, text: draft });
      onSaved(result.description, result.sha);
    } catch (caught) {
      setError(bi("Couldn't save: {error}", "保存失败：{error}", { error: errorText(caught) }));
      setBusy(false);
    }
  };

  return (
    <Modal title={`${id} · SKILL.md`} open onOpenChange={(open) => !open && !busy && onClose()}>
      <Modal.Content>
        <FormTextArea colors={colors} monospace accessibilityLabel="SKILL.md" value={draft} onChangeText={setDraft} autoCapitalize="none" autoCorrect={false} minHeight={360} />
        {error ? <ErrorLine colors={colors} text={error} /> : <ErrorLine colors={colors} text={warning} tone="warning" />}
        <SheetActions>
          <Button colors={colors} variant="ghost" label={bi("Reset", "重置")} disabled={!changed || busy} onPress={() => setDraft(saved)} />
          <Button colors={colors} variant="default" label={bi("Save", "保存")} loading={busy} disabled={!changed} onPress={() => void save()} />
        </SheetActions>
      </Modal.Content>
    </Modal>
  );
}

/**
 * OpenMausBot's "Review before enabling": the whole SKILL.md, anything that
 * looks risky, and the files that come with it. Turning the skill on records
 * the hash of exactly this text.
 */
export function ReviewSkillSheet({ colors, id, text, sha, files, onClose, onApprove }: { colors: Colors; id: string; text: string; sha: string; files: string[]; onClose(): void; onApprove(sha: string): void }) {
  const { bi } = useI18n();
  const warnings = scanSkillText(text);
  const others = files.filter((file) => file !== "SKILL.md");
  return (
    <Modal title={bi("Review {id}", "复核技能 {id}", { id })} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        {warnings.length ? <Alert colors={colors} variant="warning" title={bi("Check these first", "请先检查以下提示")} description={warnings} /> : null}
        <Text style={{ fontSize: ui(14), color: colors.foregroundMuted }}>
          {bi("Bots read this before a task it covers and follow it like instructions. Turn it on only if you trust all of it.", "Bot 在执行相关任务前会阅读并遵循以下内容，请仅在完全信任时启用。")}
          {others.length ? bi(" {count} other file(s) come with it ({list}), which bots can read too.", " 该技能还附带 {count} 个文件（{list}），Bot 同样可以读取。", { count: others.length, list: `${others.slice(0, 4).join(", ")}${others.length > 4 ? ", ..." : ""}` }) : ""}
        </Text>
        <View style={{ padding: 16, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
          <Text selectable {...MONO_PROPS} style={{ fontFamily: MONO_FONT, fontSize: code(), lineHeight: codeLine(), color: colors.foreground }}>
            {text}
          </Text>
        </View>
        <SheetFooter>
          <Button colors={colors} size="md" label={bi("Not now", "暂不启用")} onPress={onClose} style={{ flex: 1 }} />
          <Button colors={colors} size="md" variant="default" label={bi("Turn on", "确认启用")} onPress={() => onApprove(sha)} style={{ flex: 1 }} />
        </SheetFooter>
      </Modal.Content>
    </Modal>
  );
}
