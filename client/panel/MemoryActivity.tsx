import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { dayName, journalSource, journalSummary } from "../../shared/activity";
import type { Bot } from "../../shared/bot";
import { memoryJournalRpc, memoryLogDeleteRpc, memoryLogRpc, memoryUndoRpc, type JournalRow } from "../../shared/rpc";
import { relativeTime } from "../../shared/time";
import { ToolCallDetailsContent } from "../chat/stream/details";
import { confirmDialog, errorText, MONO_FONT, MONO_PROPS } from "../native";
import { code, codeLine, ui } from "../typography";
import type { PanelProps } from "./BotPanel";
import { Button, CardNote, DrillRow, SheetActions } from "./controls";
import { useI18n } from "../i18n";

type Colors = PanelProps["colors"];

const SHOWN = 20;
const DAYS = 14;
const journalKey = (botId: string) => ["paseo-bots", "memory-journal", botId];
const logKey = (botId: string) => ["paseo-bots", "memory-log", botId];

// OpenMausBot's memory "Changes" card and daily log, each browsed in a modal from the bot's Memory section.

export function useMemoryJournal(botId: string) {
  const journal = useRpc(memoryJournalRpc);
  return useQuery({ queryKey: journalKey(botId), queryFn: () => journal({ botId }), refetchInterval: 20_000 });
}

export function useDailyLog(botId: string) {
  const log = useRpc(memoryLogRpc);
  return useQuery({ queryKey: logKey(botId), queryFn: () => log({ botId }), refetchInterval: 30_000 });
}

/** Every change to the memory files, by the bot or by you; one opens with its diff and Undo. */
export function ChangesSheet({ colors, bot, onUndone, onClose }: { colors: Colors; bot: Bot; onUndone(): void; onClose(): void }) {
  const { bi } = useI18n();
  const query = useMemoryJournal(bot.id);
  const undo = useRpc(memoryUndoRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<JournalRow | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = (query.data?.entries ?? []).slice(0, SHOWN);

  const revert = async (row: JournalRow) => {
    setBusy(true);
    try {
      await undo({ botId: bot.id, id: row.id });
      await queryClient.invalidateQueries({ queryKey: journalKey(bot.id) });
      onUndone();
      setOpen(null);
    } catch (error) {
      toast.error(bi("Couldn't undo: {error}", "撤销失败：{error}", { error: errorText(error) }));
    } finally {
      setBusy(false);
    }
  };

  if (open) {
    const file = open.file === "MEMORY.md" ? open.file : `memory/${open.file}`;
    return (
      <Modal title={journalSummary(open, bot.name)} open onOpenChange={(value) => !value && !busy && onClose()}>
        <Modal.Content>
          <Text style={{ fontSize: ui(14), color: colors.foregroundMuted }}>{`${file} · ${relativeTime(open.at)} · ${journalSource(open)}`}</Text>
          {open.diff ? (
            <ToolCallDetailsContent colors={colors} detail={{ type: "edit", filePath: file, unifiedDiff: open.diff }} maxHeight={420} />
          ) : (
            <Text style={{ fontSize: ui(14), color: colors.foregroundMuted }}>{open.kind === "deleted" ? bi("The file was deleted.", "该文件已被删除。") : bi("Too large to show.", "内容过大，无法预览。")}</Text>
          )}
          {!open.canUndo ? <Text style={{ fontSize: ui(13), color: colors.foregroundMuted }}>{bi("The earlier version was too large to keep, so this can't be undone.", "历史版本过大未保留，无法撤销。")}</Text> : null}
          <SheetActions>
            <Button colors={colors} variant="ghost" label={bi("Back", "返回")} disabled={busy} onPress={() => setOpen(null)} />
            <Button colors={colors} variant="default" label={busy ? bi("Undoing...", "撤销中...") : bi("Undo", "撤销")} disabled={!open.canUndo || busy} onPress={() => void revert(open)} />
          </SheetActions>
        </Modal.Content>
      </Modal>
    );
  }

  return (
    <Modal title={bi("Memory changes", "记忆变更记录")} open onOpenChange={(value) => !value && onClose()}>
      <Modal.Content>
        <Text style={{ fontSize: ui(14), color: colors.foregroundMuted }}>{bi("Every change to the memory files, by the bot or by you. Undo puts a file back the way it was before that change.", "记录 Bot 与你对记忆文件的每次修改；点击撤销可将文件恢复至修改前状态。")}</Text>
        <SettingsCard>
          {rows.length === 0 ? <CardNote colors={colors} text={query.isLoading ? bi("Loading...", "加载中...") : bi("No changes yet", "暂无变更")} loading={query.isLoading} /> : null}
          {rows.map((row) => (
            <DrillRow key={row.id} colors={colors} label={journalSummary(row, bot.name)} hint={`${relativeTime(row.at)} · ${journalSource(row)}`} onPress={() => setOpen(row)} />
          ))}
        </SettingsCard>
      </Modal.Content>
    </Modal>
  );
}

/** The bot's daily log, a day at a time; a day can be deleted. */
export function LogSheet({ colors, bot, onClose }: { colors: Colors; bot: Bot; onClose(): void }) {
  const { bi } = useI18n();
  const query = useDailyLog(bot.id);
  const [open, setOpen] = useState<string | null>(null);
  const days = (query.data?.days ?? []).slice(0, DAYS);
  const now = new Date();

  if (open) return <LogDay colors={colors} bot={bot} day={open} onBack={() => setOpen(null)} onClose={onClose} />;
  return (
    <Modal title={bi("Daily log", "每日日志")} open onOpenChange={(value) => !value && onClose()}>
      <Modal.Content>
        <Text style={{ fontSize: ui(14), color: colors.foregroundMuted }}>
          {bi("After each finished turn the app adds a line: what the bot said and which tools it used. It isn't loaded into chats; the bot looks things up in it with search_chats.", "每轮对话结束后自动追加一条摘要；不会直接注入上下文，Bot 可通过 search_chats 按需检索。")}
        </Text>
        <SettingsCard>
          {days.length === 0 ? <CardNote colors={colors} text={query.isLoading ? bi("Loading...", "加载中...") : bi("No entries yet", "暂无记录")} loading={query.isLoading} /> : null}
          {days.map((entry) => (
            <DrillRow key={entry.day} colors={colors} label={dayName(entry.day, now)} hint={bi("{count} {unit}", "{count} 条记录", { count: entry.lines, unit: entry.lines === 1 ? "entry" : "entries" })} onPress={() => setOpen(entry.day)} />
          ))}
        </SettingsCard>
      </Modal.Content>
    </Modal>
  );
}

function LogDay({ colors, bot, day, onBack, onClose }: { colors: Colors; bot: Bot; day: string; onBack(): void; onClose(): void }) {
  const { bi } = useI18n();
  const log = useRpc(memoryLogRpc);
  const remove = useRpc(memoryLogDeleteRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const text = useQuery({ queryKey: [...logKey(bot.id), day], queryFn: () => log({ botId: bot.id, day }) });

  const destroy = async () => {
    const label = dayName(day, new Date());
    if (!(await confirmDialog({ title: bi("Delete log", "删除日志"), message: bi("Delete the log for {label}? This cannot be undone.", "确定删除 {label} 的日志？此操作不可撤销。", { label }), confirmLabel: bi("Delete", "删除"), destructive: true }))) return;
    try {
      await remove({ botId: bot.id, day });
      await queryClient.invalidateQueries({ queryKey: logKey(bot.id) });
      onBack();
    } catch (error) {
      toast.error(bi("Couldn't delete: {error}", "删除失败：{error}", { error: errorText(error) }));
    }
  };

  return (
    <Modal title={`memory/log/${day}.md`} open onOpenChange={(value) => !value && onClose()}>
      <Modal.Content>
        <View style={{ padding: 16, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, minHeight: 120 }}>
          {text.data ? (
            <Text selectable {...MONO_PROPS} style={{ fontFamily: MONO_FONT, fontSize: code(), lineHeight: codeLine(), color: colors.foreground }}>
              {text.data.text?.trim() || bi("This day's log is empty.", "当天日志为空。")}
            </Text>
          ) : (
            <ActivityIndicator size="small" color={colors.foregroundMuted} />
          )}
        </View>
        <SheetActions leading={<Button colors={colors} variant="ghost" label={bi("Delete", "删除")} icon="Trash2" onPress={() => void destroy()} />}>
          <Button colors={colors} variant="default" label={bi("Back", "返回")} onPress={onBack} />
        </SheetActions>
      </Modal.Content>
    </Modal>
  );
}
