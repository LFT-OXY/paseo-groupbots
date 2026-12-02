import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { newPlaybookId, SOUL_MAX_BYTES, utf8Bytes, type Playbook } from "../../shared/bot";
import { parseTriggers } from "../../shared/playbooks";
import { memoryDeleteRpc, memoryListRpc, memoryReadRpc, memoryWriteRpc } from "../../shared/rpc";
import { useBotHost } from "../data";
import { confirmDialog, errorText } from "../native";
import type { PanelProps } from "./BotPanel";
import { LibraryPicker } from "./LibraryPicker";
import { Alert, Button, CardNote, DrillRow, FormTextArea, InputField, SectionLink, SectionMeta, SheetActions, TextAreaField } from "./controls";
import { ChangesSheet, LogSheet, useDailyLog, useMemoryJournal } from "./MemoryActivity";
import { useI18n } from "../i18n";

type Colors = PanelProps["colors"];

const kb = (bytes: number) => (bytes / 1000).toFixed(1);


function LocalOnly({ colors, what }: { colors: Colors; what: string }) {
  const { bi } = useI18n();
  return (
    <View style={{ marginBottom: 24 }}>
      <Alert colors={colors} description={bi("{what} live on the host that stores this bot, so they only apply while the bot runs there.", "{what}保存在该 Bot 所在的宿主机上，仅在对应宿主机运行时生效。", { what })} />
    </View>
  );
}

// ---------------------------------------------------------------- soul

/** Paseo's "Append system prompt": a row with Edit that opens a sheet with the text, Reset and Save. */
export function SoulSection({ colors, bot, onPatch }: PanelProps) {
  const { bi } = useI18n();
  const [editing, setEditing] = useState(false);
  const bytes = utf8Bytes(bot.soul);
  return (
    <>
      <SettingsSection title={bi("Instructions", "常驻指令")} info={bi("Comes right after the bot's identity in the system prompt and outranks memory and skills.", "紧随 Bot 身份定义之后注入系统提示词，优先级高于长期记忆与技能。")}>
        <SettingsCard>
          <SettingsAction label={bi("Standing instructions", "常驻指令")} hint={bi("How the bot behaves in every chat", "控制 Bot 在每次会话中的行为准则")} actionLabel={bi("Edit", "编辑")} onPress={() => setEditing(true)} />
          <SettingsRow
            label={bi("Size", "大小")}
            hint={bytes ? `${kb(bytes)} / ${SOUL_MAX_BYTES / 1000} KB` : bi("Empty", "空")}
            error={bytes > SOUL_MAX_BYTES ? bi("Over the {max} KB limit", "超出 {max} KB 上限", { max: SOUL_MAX_BYTES / 1000 }) : null}
          />
        </SettingsCard>
      </SettingsSection>
      {editing ? (
        <SoulSheet
          colors={colors}
          saved={bot.soul}
          onClose={() => setEditing(false)}
          onSave={(soul) => {
            onPatch({ soul });
            setEditing(false);
          }}
        />
      ) : null}
    </>
  );
}

function SoulSheet({ colors, saved, onClose, onSave }: { colors: Colors; saved: string; onClose(): void; onSave(soul: string): void }) {
  const { bi } = useI18n();
  const [draft, setDraft] = useState(saved);
  const bytes = utf8Bytes(draft);
  const changed = draft !== saved;
  return (
    <Modal title={bi("Standing instructions", "常驻指令")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <FormTextArea
          colors={colors}
          accessibilityLabel={bi("Standing instructions", "常驻指令")}
          value={draft}
          onChangeText={setDraft}
          minHeight={320}
          placeholder={bi("You manage my email. Draft replies in my voice; never send without asking.", "输入该 Bot 的角色规范、行为约束与输出风格要求...")}
        />
        <SheetActions
          leading={
            <SectionMeta colors={colors} text={`${kb(bytes)} / ${SOUL_MAX_BYTES / 1000} KB`} tone={bytes > SOUL_MAX_BYTES ? "danger" : bytes > SOUL_MAX_BYTES * 0.8 ? "warning" : undefined} />
          }
        >
          <Button colors={colors} variant="ghost" label={bi("Reset", "重置")} disabled={!changed} onPress={() => setDraft(saved)} />
          <Button colors={colors} variant="default" label={bi("Save", "保存")} disabled={!changed || bytes > SOUL_MAX_BYTES} onPress={() => onSave(draft)} />
        </SheetActions>
      </Modal.Content>
    </Modal>
  );
}

// ---------------------------------------------------------------- skills

export function SkillsSection(props: PanelProps) {
  const { bi } = useI18n();
  const host = useBotHost(props.bot.hostId, props.localHost);
  return (
    <>
      {!host.isLocal ? <LocalOnly colors={props.colors} what={bi("Skills", "技能")} /> : null}
      <LibraryPicker {...props} kind="skill" title={bi("Skills", "技能")} info={bi("Switched-on skills are listed in the bot's prompt and read when a task needs them. Add and edit skills in Skills & Tools.", "开启的技能会注入到提示词列表中，Bot 在需要时按需读取。可在「技能与工具」中管理。")} />
    </>
  );
}

// ---------------------------------------------------------------- memory

const TOPIC_NAME = /^[A-Za-z0-9 ._-]+$/;
const MEMORY_LINES = 200;
const MEMORY_BYTES = 24_000;

export function MemorySection({ colors, bot, localHost }: PanelProps) {
  const { bi } = useI18n();
  const host = useBotHost(bot.hostId, localHost);
  const list = useRpc(memoryListRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"topic" | "changes" | "log" | null>(null);
  const files = useQuery({ queryKey: ["paseo-bots", "memory", bot.id], queryFn: () => list({ botId: bot.id }), refetchInterval: 20_000 });
  const journal = useMemoryJournal(bot.id);
  const log = useDailyLog(bot.id);
  const refresh = () =>
    Promise.all([queryClient.invalidateQueries({ queryKey: ["paseo-bots", "memory", bot.id] }), queryClient.invalidateQueries({ queryKey: ["paseo-bots", "memory-journal", bot.id] })]);

  const data = files.data;
  const mainMemory = data?.files.find((file) => !file.topic);
  const over = !!mainMemory && (mainMemory.lines > MEMORY_LINES || mainMemory.bytes > MEMORY_BYTES);
  const changes = journal.data?.entries.length ?? 0;
  const days = log.data?.days.length ?? 0;

  return (
    <>
      {!host.isLocal ? <LocalOnly colors={colors} what={bi("Memory files", "记忆文件")} /> : null}
      {files.error ? <Alert colors={colors} variant="error" title={bi("Could not load memory", "无法加载记忆文件")} description={errorText(files.error)} actionLabel={bi("Retry", "重试")} onAction={() => void files.refetch()} /> : null}
      <SettingsSection
        title={bi("Files", "文件")}
        info={bi("The bot updates these itself as it learns; edit them to correct or add facts. MEMORY.md is loaded into every chat, topic files are read on demand.", "Bot 会在对话中自行更新这些文件；你也可以直接编辑补充或纠正。MEMORY.md 每次会话都会注入，主题文件按需读取。")}
        trailing={<SectionLink colors={colors} label={bi("New topic file", "新建主题文件")} onPress={() => setSheet("topic")} />}
      >
        <SettingsCard>
          {(data?.files ?? [{ name: "MEMORY.md", bytes: 0, lines: 0, topic: false }]).map((file) => (
            <DrillRow
              key={file.name}
              colors={colors}
              label={file.topic ? `memory/${file.name}` : file.name}
              hint={
                !data
                  ? bi("Loading...", "加载中...")
                  : file.topic
                    ? bi("{lines} lines · {kb} KB", "{lines} 行 · {kb} KB", { lines: file.lines, kb: kb(file.bytes) })
                    : bi("{injectedLines} of {maxLines} lines · {injectedKb} of {maxKb} KB loaded into every chat", "每次会话注入 {injectedLines}/{maxLines} 行 · {injectedKb}/{maxKb} KB", {
                        injectedLines: data.injectedLines,
                        maxLines: MEMORY_LINES,
                        injectedKb: kb(data.injectedBytes),
                        maxKb: MEMORY_BYTES / 1000,
                      })
              }
              error={!file.topic && over ? bi("Over the budget, so the end is left out", "已超出上下文预算，末尾内容将被截断") : null}
              hintLines={2}
              onPress={() => setOpen(file.name)}
            />
          ))}
          {data ? (
            <SettingsAction
              label={bi("Folder", "所在目录")}
              hint={data.folder.replace(/^\/(?:Users|home)\/[^/]+/, "~")}
              actionLabel={bi("Copy", "复制")}
              onPress={() => void copyText(data.folder).then(() => toast.show(bi("Path copied", "路径已复制"), { variant: "success" }))}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={bi("Activity", "记忆活动")}>
        <SettingsCard>
          <DrillRow colors={colors} label={bi("Changes", "变更记录")} hint={journal.isLoading ? bi("Loading...", "加载中...") : changes ? bi("{count} {unit}, with undo", "{count} 条变更，支持撤销", { count: changes, unit: changes === 1 ? "change" : "changes" }) : bi("No changes yet", "暂无变更")} onPress={() => setSheet("changes")} />
          <DrillRow colors={colors} label={bi("Daily log", "每日日志")} hint={log.isLoading ? bi("Loading...", "加载中...") : days ? bi("{count} {unit}", "{count} 天记录", { count: days, unit: days === 1 ? "day" : "days" }) : bi("No entries yet", "暂无记录")} onPress={() => setSheet("log")} />
        </SettingsCard>
      </SettingsSection>
      {sheet === "topic" ? (
        <TopicSheet
          colors={colors}
          botId={bot.id}
          onClose={() => setSheet(null)}
          onCreated={(name) => {
            setSheet(null);
            setOpen(name);
            void refresh();
          }}
        />
      ) : null}
      {sheet === "changes" ? <ChangesSheet colors={colors} bot={bot} onUndone={() => void refresh()} onClose={() => setSheet(null)} /> : null}
      {sheet === "log" ? <LogSheet colors={colors} bot={bot} onClose={() => setSheet(null)} /> : null}
      {open ? <MemorySheet colors={colors} botId={bot.id} name={open} onChanged={() => void refresh()} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/** A new topic file: its name, then it opens to write in. */
function TopicSheet({ colors, botId, onClose, onCreated }: { colors: Colors; botId: string; onClose(): void; onCreated(name: string): void }) {
  const { bi } = useI18n();
  const write = useRpc(memoryWriteRpc);
  const toast = useToast();
  const [topic, setTopic] = useState("");
  const name = topic.trim().replace(/\.md$/, "");
  const [creating, setCreating] = useState(false);
  const createLock = useRef(false);
  const error = name && (!TOPIC_NAME.test(name) || name.length > 252) ? bi("Use up to 252 letters, numbers, spaces, dots and dashes", "最多 252 个字符，仅支持字母、数字、空格、点与横杠") : null;
  const create = () => {
    if (createLock.current) return;
    createLock.current = true; setCreating(true);
    void write({ botId, name: `${name}.md`, text: `# ${name}\n`, expectedRevision: null })
      .then(() => onCreated(`${name}.md`))
      .catch((caught: unknown) => toast.error(errorText(caught)))
      .finally(() => { createLock.current = false; setCreating(false); });
  };
  return (
    <Modal title={bi("New topic file", "新建主题文件")} open onOpenChange={(value) => !value && onClose()}>
      <Modal.Content>
        <SettingsCard>
          <InputField colors={colors} label={bi("Name", "名称")} hint={bi("Letters, numbers, spaces, dots and dashes", "支持字母、数字、空格、点与横杠")} error={error} initialValue="" placeholder="projects" onChangeText={setTopic} />
        </SettingsCard>
        <SheetActions>
          <Button colors={colors} variant="ghost" label={bi("Cancel", "取消")} onPress={onClose} />
          <Button colors={colors} variant="default" label={bi("Create", "创建")} loading={creating} disabled={!name || !!error || creating} onPress={create} />
        </SheetActions>
      </Modal.Content>
    </Modal>
  );
}

/** One memory file in a sheet. Closing with unsaved edits asks before discarding them. */
function MemorySheet({ colors, botId, name, onChanged, onClose }: { colors: Colors; botId: string; name: string; onChanged(): void; onClose(): void }) {
  const { bi } = useI18n();
  const read = useRpc(memoryReadRpc);
  const write = useRpc(memoryWriteRpc);
  const remove = useRpc(memoryDeleteRpc);
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const operationLock = useRef(false);
  const topic = name !== "MEMORY.md";
  const label = topic ? `memory/${name}` : name;
  const dirty = text !== null && text !== saved;

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    void read({ botId, name })
      .then(({ text: loaded, revision }) => {
        if (cancelled) return;
        setText(loaded);
        setSaved(loaded);
        setRevision(revision);
      })
      .catch((error: unknown) => { if (!cancelled) setLoadError(errorText(error)); });
    return () => {
      cancelled = true;
    };
  }, [botId, name, read, retry]);

  const close = async () => {
    if (dirty && !(await confirmDialog({ title: bi("Discard changes", "放弃修改"), message: bi("Discard your changes to {label}?", "确定放弃对 {label} 的修改？", { label }), confirmLabel: bi("Discard", "放弃"), destructive: true }))) return;
    onClose();
  };

  const save = async () => {
    if (text === null || operationLock.current) return;
    operationLock.current = true;
    setSaving(true);
    try {
      await write({ botId, name, text, expectedRevision: revision });
      setSaved(text);
      onChanged();
      onClose();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      operationLock.current = false;
      setSaving(false);
    }
  };

  const destroy = async () => {
    if (text === null || operationLock.current) return;
    operationLock.current = true;
    try {
      const confirmed = await confirmDialog({ title: bi("Delete topic file", "删除主题文件"), message: bi("Delete {label}? You can restore it from Memory → Changes.", "确定删除 {label}？之后仍可在「记忆 → 变更记录」中恢复。", { label }), confirmLabel: bi("Delete", "删除"), destructive: true });
      if (!confirmed) return;
      setSaving(true);
      await remove({ botId, name, expectedRevision: revision });
      onChanged(); onClose();
    } catch (error) { toast.error(errorText(error)); }
    finally { operationLock.current = false; setSaving(false); }
  };

  return (
    <Modal title={label} open onOpenChange={(value) => !value && void close()}>
      <Modal.Content>
        {loadError ? <Alert colors={colors} variant="error" title={bi("Could not read memory", "无法读取记忆文件")} description={loadError} actionLabel={bi("Retry", "重试")} onAction={() => setRetry((value) => value + 1)} /> : text === null ? (
          <SettingsCard>
            <View style={{ minHeight: 320, alignItems: "center", justifyContent: "center" }}>
              <ActivityIndicator size="small" color={colors.foregroundMuted} />
            </View>
          </SettingsCard>
        ) : (
          <FormTextArea colors={colors} monospace accessibilityLabel={bi("{label} contents", "{label} 内容", { label })} value={text} onChangeText={setText} minHeight={320} placeholder={bi("- Prefers short replies\n- Works Mon-Fri, CET", "- 偏好简短回复\n- 使用简体中文")} />
        )}
        <SheetActions leading={topic ? <Button colors={colors} variant="ghost" label={bi("Delete", "删除")} icon="Trash2" disabled={saving || text === null} onPress={() => void destroy()} /> : null}>
          <Button colors={colors} variant="ghost" label={bi("Reset", "重置")} disabled={!dirty || saving} onPress={() => setText(saved)} />
          <Button colors={colors} variant="default" label={saving ? bi("Saving...", "保存中...") : bi("Save", "保存")} disabled={!dirty || saving} onPress={() => void save()} />
        </SheetActions>
      </Modal.Content>
    </Modal>
  );
}

// ---------------------------------------------------------------- playbooks

/** OpenMausBot's playbooks: step-by-step guidance a chat gets when its first message mentions a trigger. */
export function PlaybooksSection({ colors, bot, onPatch }: PanelProps) {
  const { bi } = useI18n();
  const [editing, setEditing] = useState<Playbook | "new" | null>(null);
  const save = (playbook: Playbook) => {
    onPatch({ playbooks: bot.playbooks.some((entry) => entry.id === playbook.id) ? bot.playbooks.map((entry) => (entry.id === playbook.id ? playbook : entry)) : [...bot.playbooks, playbook] });
    setEditing(null);
  };
  const remove = async (playbook: Playbook) => {
    if (!(await confirmDialog({ title: bi("Delete playbook", "删除流程手册"), message: bi("Delete \"{name}\"? This cannot be undone.", "确定删除「{name}」？此操作不可撤销。", { name: playbook.name }), confirmLabel: bi("Delete", "删除"), destructive: true }))) return;
    onPatch({ playbooks: bot.playbooks.filter((entry) => entry.id !== playbook.id) });
    setEditing(null);
  };
  return (
    <>
      <SettingsSection
        title={bi("Playbooks", "流程手册")}
        info={bi("Steps for a kind of job. A chat gets a playbook when its first message mentions one of the playbook's trigger words, up to three at a time.", "针对特定任务的标准步骤。当新会话的首条消息命中触发词时自动加载，单次最多命中 3 个。")}
        trailing={<SectionLink colors={colors} label={bi("New playbook", "新建手册")} onPress={() => setEditing("new")} />}
      >
        <SettingsCard>
          {bot.playbooks.length === 0 ? <CardNote colors={colors} text={bi("No playbooks yet", "暂无流程手册")} /> : null}
          {bot.playbooks.map((playbook) => (
            <DrillRow
              key={playbook.id}
              colors={colors}
              label={playbook.name || bi("Untitled playbook", "未命名手册")}
              hint={playbook.triggers.length ? bi("When a chat mentions {triggers}", "当消息提及 {triggers} 时触发", { triggers: playbook.triggers.join(", ") }) : bi("No trigger words, so no chat gets it", "未设置触发词，不会自动触发")}
              onPress={() => setEditing(playbook)}
            />
          ))}
        </SettingsCard>
      </SettingsSection>
      {editing ? <PlaybookSheet colors={colors} playbook={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSave={save} onDelete={editing === "new" ? undefined : () => void remove(editing)} /> : null}
    </>
  );
}

function PlaybookSheet({ colors, playbook, onClose, onSave, onDelete }: { colors: Colors; playbook: Playbook | null; onClose(): void; onSave(playbook: Playbook): void; onDelete?: () => void }) {
  const { bi } = useI18n();
  const [name, setName] = useState(playbook?.name ?? "");
  const [triggers, setTriggers] = useState(playbook?.triggers.join(", ") ?? "");
  const [instructions, setInstructions] = useState(playbook?.instructions ?? "");
  const parsed = parseTriggers(triggers);
  const canSave = !!name.trim() && parsed.length > 0 && !!instructions.trim();
  return (
    <Modal title={playbook ? bi("Edit playbook", "编辑流程手册") : bi("New playbook", "新建流程手册")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content contentContainerStyle={{ gap: 0 }}>
        <View style={{ marginBottom: 24 }}>
          <SettingsCard>
            <InputField colors={colors} label={bi("Name", "名称")} initialValue={name} placeholder={bi("Month-end close", "例如：发版前检查")} onChangeText={setName} />
            <InputField colors={colors} label={bi("Trigger words", "触发词")} hint={bi("Comma-separated words or phrases", "以逗号分隔的关键词或短语")} initialValue={triggers} placeholder={bi("month end, close the books", "例如：发版, release")} onChangeText={setTriggers} />
            <TextAreaField colors={colors} label={bi("Steps", "执行步骤")} hint={bi("Markdown. The bot follows these when a chat matches.", "支持 Markdown，命中触发词后 Bot 会按步骤执行。")} value={instructions} onChangeText={setInstructions} minHeight={240} placeholder={bi("1. Export last month's transactions.\n2. Reconcile them against the bank statement.\n3. ...", "1. 运行类型检查与单元测试。\n2. 核对变更日志。\n3. ...")} />
          </SettingsCard>
        </View>
        <SheetActions leading={onDelete ? <Button colors={colors} variant="ghost" label={bi("Delete", "删除")} icon="Trash2" onPress={onDelete} /> : null}>
          <Button colors={colors} variant="ghost" label={bi("Cancel", "取消")} onPress={onClose} />
          <Button
            colors={colors}
            variant="default"
            label={bi("Save", "保存")}
            disabled={!canSave}
            onPress={() => onSave({ id: playbook?.id ?? newPlaybookId(), name: name.trim().slice(0, 80), triggers: parsed, instructions })}
          />
        </SheetActions>
      </Modal.Content>
    </Modal>
  );
}
