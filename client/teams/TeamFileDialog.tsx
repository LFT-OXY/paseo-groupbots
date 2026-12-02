import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Modal, SettingsAction, SettingsCard, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import type { Bot, BotGroup } from "../../shared/bot";
import { addImportedBots } from "../../shared/library";
import { exportTeamRpc, importTeamRpc } from "../../shared/rpc";
import { errorText } from "../native";
import { Button, CardNote, FormTextArea, SheetActions } from "../panel/controls";
import { useBotSettings } from "../useBotSettings";
import { useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

export function TeamFileDialog({ colors, onClose }: { colors: Colors; onClose(): void }) {
  const { bi } = useI18n();
  const { settings, commit } = useBotSettings();
  return <Modal title={bi("Team file", "团队文件")} open onOpenChange={(open) => !open && onClose()}>
    <Modal.Content>
      {settings.status === "ready" ? <TeamFileForm colors={colors} bots={settings.values.bots.filter((bot) => !bot.archived)} groups={settings.values.groups ?? []} commit={commit} /> : <CardNote colors={colors} text={settings.status === "loading" ? bi("Loading bots…", "正在加载 Bots…") : bi("Bot settings can't be read.", "无法读取 Bot 设置。")} loading={settings.status === "loading"} />}
    </Modal.Content>
  </Modal>;
}

/** A team file: every bot that isn't archived and the teams they're on, in one file; and adding those of one. */
function TeamFileForm({ colors, bots, groups, commit }: { colors: Colors; bots: Bot[]; groups: BotGroup[]; commit: ReturnType<typeof useBotSettings>["commit"] }) {
  const { bi } = useI18n();
  const exportTeam = useRpc(exportTeamRpc);
  const importTeam = useRpc(importTeamRpc);
  const toast = useToast();
  const [includeMemory, setIncludeMemory] = useState(false);
  const [json, setJson] = useState("");
  const [busy, setBusy] = useState<"export" | "import" | null>(null);

  const copyTeam = async () => {
    setBusy("export");
    try {
      const file = await exportTeam({ bots, groups, includeMemory });
      await copyText(file.json);
      toast.show(bi("Team file with {count} {unit} copied", "已复制包含 {count} 个 Bot 的团队文件", { count: bots.length, unit: bots.length === 1 ? "bot" : "bots" }), { variant: "success" });
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const addTeam = async () => {
    setBusy("import");
    try {
      const imported = await importTeam({ json });
      if (await commit((current) => addImportedBots(current, imported.bots, imported.teams))) {
        setJson("");
        const teams = imported.teams.length ? bi(" and {count} {unit}", " 和 {count} 个团队", { count: imported.teams.length, unit: imported.teams.length === 1 ? "team" : "teams" }) : "";
        toast.show(bi("Added {count} {unit}{teams}. Routines arrive paused and skills need a review.", "已添加 {count} 个 Bot{teams}。定时任务默认暂停，技能需复核。", { count: imported.bots.length, unit: imported.bots.length === 1 ? "bot" : "bots", teams }), { variant: "success" });
      }
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsSection title={bi("Team file", "团队文件")} info={bi("Share your bots and their teams at once. Chats, keys and each bot's host, folder, tool grants and connected apps stay behind. Imports only add bots and teams; a bot name already in use gets a number.", "一次性导出或导入所有未归档 Bot 与团队。历史会话、密钥、宿主机、目录与授权不会被导出；导入重名 Bot 时会自动编号。")}>
      <SettingsCard>
        <SettingsSwitch label={bi("Include memory", "包含长期记忆")} hint={bi("MEMORY.md and topic files. Leave off when sharing with someone else.", "包含 MEMORY.md 与主题文件，分享给他人时建议关闭。")} value={includeMemory} onValueChange={setIncludeMemory} />
        <SettingsAction
          label={bi("Copy a team file", "复制团队文件")}
          hint={bots.length ? bi("{bots} {botUnit}{groups}, all but archived ones", "共 {bots} 个 Bot{groups}（不含已归档）", { bots: bots.length, botUnit: bots.length === 1 ? "bot" : "bots", groups: groups.length ? bi(" on {count} {unit}", "，分属 {count} 个团队", { count: groups.length, unit: groups.length === 1 ? "team" : "teams" }) : "" }) : bi("No bots to share yet", "暂无可导出的 Bot")}
          actionLabel={busy === "export" ? bi("Copying...", "复制中...") : bi("Copy", "复制")}
          disabled={!bots.length || busy !== null}
          onPress={() => void copyTeam()}
        />
      </SettingsCard>
      <FormTextArea colors={colors} monospace accessibilityLabel={bi("Team file to import", "要导入的团队文件")} value={json} onChangeText={setJson} autoCapitalize="none" autoCorrect={false} minHeight={120} placeholder='{"format": "paseo-bots-team", …}' />
      <SheetActions>
        <Button colors={colors} variant="default" label={busy === "import" ? bi("Adding...", "添加中...") : bi("Add bots", "添加 Bot")} loading={busy === "import"} disabled={!json.trim() || busy !== null} onPress={() => void addTeam()} />
      </SheetActions>
    </SettingsSection>
  );
}
