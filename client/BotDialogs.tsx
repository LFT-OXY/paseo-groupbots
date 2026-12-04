import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, SettingsAction, SettingsCard, SettingsSection, SettingsSwitch, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Bot, BotAvatar, BotDefaults, Preset } from "../shared/bot";
import { exportBotRpc } from "../shared/rpc";
import { BOT_TEMPLATES, type BotTemplate } from "../shared/templates";
import { Avatar } from "./Avatar";
import { NewBotDefaults } from "./NewBotDefaults";
import type { LocalHost } from "./data";
import { errorText, MONO_FONT, MONO_PROPS, nativeTokens, useHover } from "./native";
import { Button, FormTextArea, SectionLink, SheetActions } from "./panel/controls";
import type { MenuEntry } from "./ui/Menu";
import { code, codeLine, ui } from "./typography";
import { t, useI18n } from "./i18n";

type Colors = PluginTheme["colors"];

// ------------------------------------------------------------------ new bot

export function NewBotDialog({
  colors,
  presets,
  defaults,
  localHost,
  onDefaultsChange,
  onDeletePreset,
  onClose,
  onCreate,
  onImport,
}: {
  colors: Colors;
  presets: readonly Preset[];
  defaults: BotDefaults;
  localHost: LocalHost;
  onDefaultsChange(patch: Partial<BotDefaults>): void;
  onDeletePreset(preset: Preset): Promise<void>;
  onClose(): void;
  onCreate(start: { template?: BotTemplate; preset?: Preset } | undefined, defaults: BotDefaults): void;
  onImport(json: string): Promise<void>;
}) {
  const [json, setJson] = useState("");
  const [importing, setImporting] = useState(false);
  const [editingDefaults, setEditingDefaults] = useState(false);
  const [managingPresets, setManagingPresets] = useState(false);
  const [pendingPreset, setPendingPreset] = useState<string | null>(null);
  const [draftDefaults, setDraftDefaults] = useState(defaults);
  const defaultsRef = useRef(defaults);
  const toast = useToast();
  const { t: tr, bi } = useI18n();
  const templateCopy = (template: BotTemplate): { title: string; description: string } => {
    switch (template.id) {
      case "assistant":
        return {
          title: bi(template.title, "通用助手"),
          description: bi(template.description, "回答问题、起草文案，处理交办的各类日常任务。"),
        };
      case "inbox":
        return {
          title: bi(template.title, "邮件分拣"),
          description: bi(template.description, "阅读收件箱、标出待处理事项，并起草待审批回复。"),
        };
      case "research":
        return {
          title: bi(template.title, "调研员"),
          description: bi(template.description, "检索网页与本地资料，输出附带来源的调研简报。"),
        };
      case "community":
        return {
          title: bi(template.title, "社区巡检"),
          description: bi(template.description, "定时巡检 Discord、Slack 或论坛动态并汇总重点。"),
        };
      case "ops":
        return {
          title: bi(template.title, "运营协调"),
          description: bi(template.description, "跟进日程、待办与催办事项，防止重要任务遗漏。"),
        };
      default:
        return { title: template.title, description: template.description };
    }
  };
  return (
    <Modal title={tr("dialog.newBot.title")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <SettingsSection title={tr("dialog.newBot.startFrom")}>
          <SettingsCard>
            <StartRow colors={colors} label={tr("dialog.newBot.blank")} hint={tr("dialog.newBot.blankHint")} onPress={() => onCreate(undefined, defaultsRef.current)} />
            {BOT_TEMPLATES.map((template) => {
              const copy = templateCopy(template);
              return <StartRow key={template.id} colors={colors} label={copy.title} hint={copy.description} avatar={{ seed: template.avatarSeed }} onPress={() => onCreate({ template }, defaultsRef.current)} />;
            })}
          </SettingsCard>
        </SettingsSection>
        {presets.length ? (
          <SettingsSection title={tr("dialog.newBot.presets")} info={tr("dialog.newBot.presetsInfo")} trailing={<SectionLink colors={colors} label={managingPresets ? tr("common.done") : tr("common.manage")} icon={managingPresets ? "Check" : "Pencil"} onPress={() => setManagingPresets(!managingPresets)} />}>
            <SettingsCard>
              {presets.map((preset) => (
                managingPresets ? <SettingsAction key={preset.id} label={preset.name} hint={preset.title || preset.description} actionLabel={pendingPreset === preset.id ? tr("common.deleting") : tr("common.delete")} disabled={pendingPreset !== null} onPress={() => {
                  if (pendingPreset) return;
                  setPendingPreset(preset.id);
                  void onDeletePreset(preset).catch((error: unknown) => toast.error(errorText(error))).finally(() => setPendingPreset(null));
                }} /> : <StartRow key={preset.id} colors={colors} label={preset.name} hint={preset.title || preset.description} avatar={preset.avatar} onPress={() => onCreate({ preset }, defaultsRef.current)} />
              ))}
            </SettingsCard>
          </SettingsSection>
        ) : null}
        {editingDefaults ? <NewBotDefaults localHost={localHost} defaults={draftDefaults} trailing={<SectionLink colors={colors} label={tr("common.done")} icon="Check" onPress={() => setEditingDefaults(false)} />} onChange={(patch) => {
          defaultsRef.current = { ...defaultsRef.current, ...patch };
          setDraftDefaults(defaultsRef.current);
          onDefaultsChange(patch);
        }} /> : <SettingsCard><SettingsAction label={tr("dialog.newBot.defaults")} hint={tr("dialog.newBot.defaultsHint")} actionLabel={tr("dialog.newBot.configure")} onPress={() => setEditingDefaults(true)} /></SettingsCard>}
        <SettingsSection title={tr("dialog.newBot.import")} info={tr("dialog.newBot.importInfo")}>
          <FormTextArea
            colors={colors}
            monospace
            accessibilityLabel={tr("dialog.newBot.importLabel")}
            value={json}
            onChangeText={setJson}
            autoCapitalize="none"
            autoCorrect={false}
            minHeight={120}
            placeholder='{"format": "paseo-bots", …}'
          />
          <SheetActions>
            <Button
              colors={colors}
              variant="default"
              label={importing ? tr("common.importing") : tr("common.import")}
              loading={importing}
              disabled={!json.trim()}
              onPress={() => {
                setImporting(true);
                void onImport(json)
                  .catch((error: unknown) => toast.error(errorText(error)))
                  .finally(() => setImporting(false));
              }}
            />
          </SheetActions>
        </SettingsSection>
      </Modal.Content>
    </Modal>
  );
}

/** A whole-row pressable settings row (settings card geometry: 16 padding, 14/12 text). */
function StartRow({ colors, label, hint, avatar, onPress }: { colors: Colors; label: string; hint: string; avatar?: Partial<BotAvatar> & { seed: string }; onPress(): void }) {
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Create ${label}`}
      accessibilityHint={hint}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingVertical: 16,
        paddingHorizontal: 16,
        backgroundColor: pressed || hovered ? colors.surface2 : "transparent",
      })}
    >
      {avatar ? (
        <Avatar avatar={avatar} size={28} dark={nativeTokens(colors).dark} />
      ) : (
        <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface2 }}>
          <Icon name="Plus" size={14} color={colors.foregroundMuted} />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: ui(14), color: colors.foreground }}>
          {label}
        </Text>
        {hint ? (
          <Text numberOfLines={2} style={{ marginTop: 4, fontSize: ui(12), color: colors.foregroundMuted }}>
            {hint}
          </Text>
        ) : null}
      </View>
      <Icon name="ChevronRight" size={14} color={hovered ? colors.foreground : colors.foregroundMuted} />
    </Pressable>
  );
}

// ------------------------------------------------------------------ rename

interface RenameDialogProps {
  colors: Colors;
  title: string;
  initialValue: string;
  placeholder?: string;
  submitLabel?: string;
  /** 允许留空提交（用于清空自定义会话名并恢复默认标题）。 */
  allowEmpty?: boolean;
  /** 是否显示“恢复默认名称”快捷操作（仅当前存在自定义名称时展示）。 */
  canReset?: boolean;
  resetLabel?: string;
  maxLength?: number;
  onClose(): void;
  onSubmit(value: string): Promise<void> | void;
}

/**
 * Paseo's AdaptiveRenameModal (components/rename-modal.tsx): the current name selected
 * in one input, the error inline, Cancel and Rename side by side. It stays open on errors.
 */
export function RenameDialog({ colors, title, initialValue, placeholder, submitLabel, allowEmpty = false, canReset = false, resetLabel, maxLength, onClose, onSubmit }: RenameDialogProps) {
  const { t: tr } = useI18n();
  const effectiveSubmitLabel = submitLabel ?? tr("common.rename");
  const [draft, setDraft] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const trimmed = draft.trim();
  const invalid = !allowEmpty && !trimmed;
  const unchanged = draft === initialValue;
  const submitDisabled = pending || unchanged || invalid;

  const submitValue = async (value: string) => {
    try {
      setPending(true);
      await onSubmit(value);
      setPending(false);
      onClose();
    } catch (err) {
      setPending(false);
      setError(err instanceof Error && err.message ? err.message : tr("common.unableToSave"));
    }
  };

  const submit = async () => {
    if (pending || unchanged) return;
    if (invalid) {
      setError(tr("common.nameRequired"));
      return;
    }
    await submitValue(trimmed);
  };
  const cancel = () => {
    if (!pending) onClose();
  };

  return (
    <Modal title={title} open onOpenChange={(open) => !open && cancel()}>
      <Modal.Content>
        <View style={{ gap: 12, paddingBottom: 8 }}>
          <TextInput
            accessibilityLabel={title}
            defaultValue={initialValue}
            maxLength={maxLength}
            onChangeText={(value) => {
              setDraft(value);
              setError(null);
            }}
            placeholder={placeholder}
            placeholderTextColor={colors.foregroundMuted}
            autoFocus
            selectTextOnFocus
            autoCapitalize="none"
            autoCorrect={false}
            editable={!pending}
            returnKeyType="done"
            onSubmitEditing={() => void submit()}
            style={{
              backgroundColor: colors.surface0,
              color: colors.foreground,
              paddingVertical: 12,
              paddingHorizontal: 12,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.border,
              fontSize: ui(14),
            }}
          />
          {canReset && allowEmpty ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={resetLabel ?? tr("dialog.renameChat.reset")}
              disabled={pending}
              onPress={() => void submitValue("")}
              style={({ pressed }) => ({ alignSelf: "flex-start", paddingVertical: 2, opacity: pending ? 0.5 : pressed ? 0.7 : 1 })}
            >
              <Text style={{ fontSize: ui(12), color: colors.accent }}>
                {resetLabel ?? tr("dialog.renameChat.reset")}
              </Text>
            </Pressable>
          ) : null}
          {error ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: ui(14) }}>{error}</Text> : null}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <DialogButton colors={colors} label={tr("common.cancel")} disabled={pending} onPress={cancel} />
            <DialogButton colors={colors} label={pending ? tr("common.saving") : effectiveSubmitLabel} primary disabled={submitDisabled} onPress={() => void submit()} />
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

/** Paseo's Button size="sm": secondary (surface3) or default (accent). */
function DialogButton({ colors, label, primary, disabled, onPress }: { colors: Colors; label: string; primary?: boolean; disabled?: boolean; onPress(): void }) {
  const fill = primary ? colors.accent : nativeTokens(colors).surface3;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        minHeight: 32,
        paddingHorizontal: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: fill,
        backgroundColor: fill,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
      })}
    >
      <Text style={{ fontSize: ui(14), color: primary ? colors.accentForeground : colors.foreground }}>{label}</Text>
    </Pressable>
  );
}

// ------------------------------------------------------------------ menus

export interface BotMenuActions {
  bot: Bot;
  /** Set when the host exposes navigation and the bot's workspace is known. */
  onOpenInPaseo?: () => void;
  onOpenSettings(): void;
  onTogglePin(): void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onRename(): void;
  onDuplicate(): Promise<void>;
  onExport(): void;
  onCopyId(): void;
  onSaveAsPreset(): void;
  onToggleArchive(): void;
  onDelete(): Promise<void>;
}

/** The bot menu, after Paseo's project menu (sidebar-workspace-list.tsx ProjectMenuItems). */
export function botMenuEntries(actions: BotMenuActions): MenuEntry[] {
  const { bot } = actions;
  const entries: MenuEntry[] = [{ label: t("menu.openBotSettings"), icon: "Settings", onSelect: actions.onOpenSettings }];
  if (actions.onOpenInPaseo) entries.push({ label: t("common.openInPaseo"), icon: "ExternalLink", onSelect: actions.onOpenInPaseo });
  entries.push({ label: bot.pinned ? t("common.unpin") : t("common.pin"), icon: bot.pinned ? "PinOff" : "Pin", onSelect: actions.onTogglePin });
  if (actions.onMoveUp || actions.onMoveDown) {
    entries.push({ label: t("common.moveUp"), icon: "ArrowUp", disabled: !actions.onMoveUp, onSelect: () => actions.onMoveUp?.() });
    entries.push({ label: t("common.moveDown"), icon: "ArrowDown", disabled: !actions.onMoveDown, onSelect: () => actions.onMoveDown?.() });
  }
  entries.push(
    { label: t("menu.renameBot"), icon: "Pencil", onSelect: actions.onRename },
    { label: t("menu.duplicate"), icon: "CopyPlus", pendingLabel: t("menu.duplicating"), onSelect: actions.onDuplicate },
    { label: t("menu.saveAsPreset"), icon: "BookmarkPlus", onSelect: actions.onSaveAsPreset },
    { label: t("common.export"), icon: "Share", onSelect: actions.onExport },
    { label: t("menu.copyBotId"), icon: "Copy", onSelect: actions.onCopyId },
    { kind: "separator" },
    { label: bot.archived ? t("menu.unarchiveBot") : t("menu.archiveBot"), icon: bot.archived ? "ArchiveRestore" : "Archive", onSelect: actions.onToggleArchive },
    { label: t("menu.deleteBot"), icon: "Trash2", destructive: true, pendingLabel: t("common.deleting"), onSelect: actions.onDelete },
  );
  return entries;
}

export interface ChatMenuActions {
  pinned: boolean;
  /** 已归档会话提供「恢复会话」与「携带上下文继续新聊」，隐藏置顶/排序/归档。 */
  archived?: boolean;
  onRename?: () => void;
  onCopyPath(): void;
  onCopyId(): void;
  onCopyTranscript(): Promise<void>;
  onTogglePin(): void;
  /** Present in manual order; undefined at an edge. `null` hides the pair (pinned chats, activity order). */
  move: { up?: () => void; down?: () => void } | null;
  onOpenInPaseo?: () => void;
  onOpenInBots?: () => void;
  onArchive(): Promise<void>;
  onRestore?: () => Promise<void>;
  onContinueNewChat?: () => Promise<void>;
  /** 由主容器负责二次确认与永久删除。 */
  onDelete?: () => Promise<void>;
}

/** The chat menu, after Paseo's workspace menu (sidebar/sidebar-workspace-menu.tsx). */
export function chatMenuEntries(actions: ChatMenuActions): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (actions.onRename) {
    entries.push({ label: t("menu.renameChat"), icon: "Pencil", onSelect: actions.onRename });
  }
  entries.push(
    { label: t("menu.copyPath"), icon: "Copy", onSelect: actions.onCopyPath },
    { label: t("menu.copyChatId"), icon: "Copy", onSelect: actions.onCopyId },
    { label: t("menu.copyTranscript"), icon: "FileText", pendingLabel: t("menu.copying"), onSelect: actions.onCopyTranscript },
  );
  if (!actions.archived) {
    entries.push({ label: actions.pinned ? t("common.unpin") : t("common.pin"), icon: actions.pinned ? "PinOff" : "Pin", onSelect: actions.onTogglePin });
    if (actions.move) {
      entries.push({ label: t("common.moveUp"), icon: "ArrowUp", disabled: !actions.move.up, onSelect: () => actions.move?.up?.() });
      entries.push({ label: t("common.moveDown"), icon: "ArrowDown", disabled: !actions.move.down, onSelect: () => actions.move?.down?.() });
    }
  }
  if (actions.onOpenInPaseo) entries.push({ label: t("common.openInPaseo"), icon: "ExternalLink", onSelect: actions.onOpenInPaseo });
  if (actions.onOpenInBots) entries.push({ label: t("common.openInBots"), icon: "MessageSquare", onSelect: actions.onOpenInBots });
  if (actions.archived) {
    if (actions.onRestore || actions.onContinueNewChat) {
      entries.push({ kind: "separator" });
      if (actions.onRestore) {
        entries.push({ label: t("archive.restore"), icon: "ArchiveRestore", pendingLabel: t("archive.restoring"), onSelect: actions.onRestore });
      }
      if (actions.onContinueNewChat) {
        entries.push({ label: t("archive.continueNewChat"), icon: "MessageSquarePlus", pendingLabel: t("archive.continuing"), onSelect: actions.onContinueNewChat });
      }
    }
  } else {
    entries.push({ label: t("common.archive"), icon: "Archive", pendingLabel: t("common.archiving"), onSelect: actions.onArchive });
  }
  if (actions.onDelete) {
    entries.push(
      { kind: "separator" },
      { label: t("menu.deleteChat"), icon: "Trash2", destructive: true, pendingLabel: t("common.deleting"), onSelect: actions.onDelete },
    );
  }
  return entries;
}

// ------------------------------------------------------------------ export

export function ExportDialog({ colors, bot, onClose }: { colors: Colors; bot: Bot; onClose(): void }) {
  const { t: tr } = useI18n();
  const exportBot = useRpc(exportBotRpc);
  const toast = useToast();
  const [includeMemory, setIncludeMemory] = useState(false);
  const [json, setJson] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setJson(null);
    exportBot({ bot, includeMemory })
      .then((result) => !cancelled && setJson(result.json))
      .catch((error: unknown) => toast.error(errorText(error)));
    return () => {
      cancelled = true;
    };
    // The bot is a snapshot for this dialog; rebuild only when the memory choice changes.
  }, [includeMemory]);
  return (
    <Modal title={tr("dialog.export.title", { name: bot.name })} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <SettingsCard>
          <SettingsSwitch
            label={tr("dialog.export.includeMemory")}
            hint={tr("dialog.export.includeMemoryHint")}
            value={includeMemory}
            onValueChange={setIncludeMemory}
          />
          <SettingsAction
            label={tr("dialog.export.copyFile")}
            hint={json ? tr("dialog.export.copyHint", { kb: (json.length / 1000).toFixed(1) }) : tr("dialog.export.building")}
            actionLabel={tr("common.copy")}
            disabled={!json}
            onPress={() => void copyText(json!).then(() => toast.show(tr("dialog.export.copied"), { variant: "success" }))}
          />
        </SettingsCard>
        <Text {...MONO_PROPS} selectable numberOfLines={16} style={{ fontFamily: MONO_FONT, fontSize: code(), lineHeight: codeLine(), color: colors.foregroundMuted }}>
          {json ?? ""}
        </Text>
      </Modal.Content>
    </Modal>
  );
}
