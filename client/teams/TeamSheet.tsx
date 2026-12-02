import type { PluginTheme } from "@getpaseo/plugin";
import { Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { View } from "react-native";
import { randomSeed } from "../../shared/avatar";
import type { Bot, BotGroup, TeamLogo as Logo } from "../../shared/bot";
import { teamLogoOf, teamOf, type TeamDraft } from "../../shared/groups";
import { TeamLogo } from "../Avatar";
import { errorText, nativeTokens } from "../native";
import { Button, InputField, SheetActions, TextAreaField } from "../panel/controls";
import { ColourRow, pickPicture, PictureSource } from "../panel/picture";
import { canPickFiles } from "../web";
import { useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

/**
 * A team's name, logo, members, Chief of Staff and shared instructions, as
 * OpenMausBot's team settings. A bot is on one team at most: adding it here
 * takes it off its other team.
 */
export function TeamSheet({
  colors,
  group,
  groups,
  bots,
  onClose,
  onSave,
  onDelete,
}: {
  colors: Colors;
  /** Null for a new team. */
  group: BotGroup | null;
  groups: readonly BotGroup[];
  bots: readonly Bot[];
  onClose(): void;
  onSave(team: TeamDraft): void;
  onDelete?: () => void;
}) {
  const toast = useToast();
  const { bi } = useI18n();
  const [name, setName] = useState(group?.name ?? "");
  const [logo, setLogo] = useState<Logo>(() => (group ? teamLogoOf(group) : { seed: randomSeed(), palette: null, imageUrl: null }));
  const [memberIds, setMemberIds] = useState<string[]>(group ? [...new Set([...(group.leadId ? [group.leadId] : []), ...group.memberIds])] : []);
  const [leadId, setLeadId] = useState<string | null>(group?.leadId ?? null);
  const [instructions, setInstructions] = useState(group?.instructions ?? "");
  const live = bots.filter((bot) => !bot.archived);
  const members = live.filter((bot) => memberIds.includes(bot.id));
  const lead = leadId && memberIds.includes(leadId) ? leadId : null;

  const toggle = (botId: string, on: boolean) => setMemberIds((current) => (on ? [...current, botId] : current.filter((id) => id !== botId)));
  const patchLogo = (patch: Partial<Logo>) => setLogo((current) => ({ ...current, ...patch }));
  const upload = () =>
    void pickPicture()
      .then((imageUrl) => imageUrl && patchLogo({ imageUrl }))
      .catch((error: unknown) => toast.error(errorText(error)));

  return (
    <Modal title={group ? bi("Edit team", "编辑团队") : bi("New team", "新建团队")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content contentContainerStyle={{ gap: 0 }}>
        <View style={{ marginBottom: 24 }}>
          <SettingsCard>
            <InputField colors={colors} label={bi("Name", "名称")} initialValue={name} placeholder={bi("Operations", "例如：研发团队")} onChangeText={setName} />
          </SettingsCard>
        </View>
        <SettingsSection title={bi("Logo", "队徽")}>
          <SettingsCard>
            <SettingsRow label={bi("Picture", "图标")} hint={logo.imageUrl?.startsWith("data:") ? bi("Your picture", "自定义图片") : logo.imageUrl ? bi("The image from its URL", "来自链接的图片") : bi("Pixel art drawn for this team", "为此团队生成的像素图标")}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <TeamLogo group={{ id: group?.id ?? "", logo }} size={40} dark={nativeTokens(colors).dark} />
                <Button colors={colors} variant="outline" size="sm" label={bi("Reroll", "随机生成")} onPress={() => patchLogo({ seed: randomSeed(), imageUrl: null })} />
              </View>
            </SettingsRow>
            {canPickFiles ? <SettingsAction label={bi("Upload a picture", "上传图片")} hint={bi("Cropped to a square", "自动裁剪为正方形")} actionLabel={bi("Upload", "上传")} onPress={upload} /> : null}
            <ColourRow colors={colors} value={logo.palette} onChange={(palette) => patchLogo({ palette })} />
            <PictureSource colors={colors} imageUrl={logo.imageUrl} hint={bi("Optional. Replaces the pixel logo", "可选，将替换像素图标")} placeholder="https://example.com/logo.png" onChange={(imageUrl) => patchLogo({ imageUrl })} />
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title={bi("Members", "成员")} info={bi("Every member gets the roster and the shared instructions in its prompt. A bot can be on one team at a time.", "每位成员的提示词都会包含团队名单与共享指令。每个 Bot 同时只能加入一个团队。")}>
          <SettingsCard>
            {live.map((bot) => {
              const other = teamOf(bot.id, groups);
              const elsewhere = other && other.id !== group?.id ? other : null;
              return (
                <SettingsSwitch
                  key={bot.id}
                  label={bot.name}
                  hint={elsewhere ? bi("On {team}; adding moves it here", "当前在「{team}」中，添加后将移至此团队", { team: elsewhere.name || bi("another team", "其他团队") }) : bot.title || undefined}
                  value={memberIds.includes(bot.id)}
                  onValueChange={(on) => toggle(bot.id, on)}
                />
              );
            })}
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title={bi("Chief of Staff", "团队负责人")} info={bi("Your main contact for the team. It decides what to handle itself and asks teammates for the rest.", "团队的主要对接人，负责判断自行处理还是委派给其他成员。")}>
          <SettingsCard>
            <SettingsSelect
              label={bi("Lead", "负责人")}
              value={lead ?? ""}
              disabled={members.length === 0}
              options={[{ label: bi("None", "无"), value: "" }, ...members.map((bot) => ({ label: bot.name, value: bot.id }))]}
              onValueChange={(value) => setLeadId(value || null)}
            />
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title={bi("Shared instructions", "团队共享指令")} info={bi("Added to every member's prompt. Only you edit them.", "会附加到每位团队成员的提示词中，仅你可编辑。")}>
          <SettingsCard>
            <TextAreaField colors={colors} accessibilityLabel={bi("Shared instructions", "团队共享指令")} value={instructions} onChangeText={setInstructions} minHeight={160} placeholder={bi("We handle the family's paperwork. Keep anything with an account number out of replies.", "例如：本团队负责软件工程交付，所有回答统一使用简体中文。")} />
          </SettingsCard>
        </SettingsSection>
        <SheetActions leading={onDelete ? <Button colors={colors} variant="ghost" label={bi("Delete team", "删除团队")} icon="Trash2" onPress={onDelete} /> : null}>
          <Button colors={colors} variant="ghost" label={bi("Cancel", "取消")} onPress={onClose} />
          <Button
            colors={colors}
            variant="default"
            label={group ? bi("Save", "保存") : bi("Create team", "创建团队")}
            disabled={!name.trim()}
            onPress={() => onSave({ name: name.trim().slice(0, 60), logo, leadId: lead, memberIds: members.map((bot) => bot.id), instructions })}
          />
        </SheetActions>
      </Modal.Content>
    </Modal>
  );
}
