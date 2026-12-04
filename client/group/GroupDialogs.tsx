import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, SettingsCard, SettingsSwitch, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Bot, BotGroup } from "../../shared/bot";
import { ROOM_INSTRUCTIONS_MAX, type GroupAutonomyMode } from "../../shared/group-room";
import { Avatar, TeamLogo } from "../Avatar";
import { useI18n } from "../i18n";
import { errorText, nativeTokens, withAlpha } from "../native";
import { Button, SheetFooter } from "../panel/controls";
import { ui } from "../typography";

type Colors = PluginTheme["colors"];

// ---------------------------------------------------------------- 新建协作群弹窗

export function CreateGroupDialog({
  colors,
  bots,
  groups,
  onClose,
  onSubmit,
}: {
  colors: Colors;
  bots: readonly Bot[];
  groups: readonly BotGroup[];
  onClose(): void;
  onSubmit(input: {
    name: string;
    memberBotIds: string[];
    primaryBotId: string | null;
    autonomyMode: GroupAutonomyMode;
    instructions: string;
  }): Promise<void>;
}) {
  const { t, bi } = useI18n();
  const toast = useToast();
  const activeBots = useMemo(() => bots.filter((b) => !b.archived), [bots]);
  const [name, setName] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>(() => (activeBots[0] ? [activeBots[0].id] : []));
  const [primaryBotId, setPrimaryBotId] = useState<string | null>(() => activeBots[0]?.id ?? null);
  const [autonomyMode, setAutonomyMode] = useState<GroupAutonomyMode>("milestone_auto");
  const [instructions, setInstructions] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const toggleBot = (botId: string) => {
    setSelectedIds((prev) => {
      const exists = prev.includes(botId);
      const next = exists ? prev.filter((id) => id !== botId) : [...prev, botId];
      if (!next.includes(primaryBotId ?? "")) {
        setPrimaryBotId(next[0] ?? null);
      } else if (!primaryBotId && next.length > 0) {
        setPrimaryBotId(next[0]!);
      }
      return next;
    });
  };

  const toggleTeam = (group: BotGroup) => {
    const activeSet = new Set(activeBots.map((b) => b.id));
    const teamMembers = group.memberIds.filter((id) => activeSet.has(id));
    if (teamMembers.length === 0) return;
    setSelectedIds((prev) => {
      const allSelected = teamMembers.every((id) => prev.includes(id));
      const next = allSelected
        ? prev.filter((id) => !teamMembers.includes(id))
        : [...prev, ...teamMembers.filter((id) => !prev.includes(id))];
      if (!next.includes(primaryBotId ?? "")) {
        const preferred = group.leadId && next.includes(group.leadId) ? group.leadId : next[0] ?? null;
        setPrimaryBotId(preferred);
      } else if (!primaryBotId && next.length > 0) {
        setPrimaryBotId(group.leadId && next.includes(group.leadId) ? group.leadId : next[0]!);
      }
      return next;
    });
  };

  const selectedBots = useMemo(
    () => selectedIds.map((id) => activeBots.find((b) => b.id === id)).filter((b): b is Bot => Boolean(b)),
    [selectedIds, activeBots],
  );

  const canSubmit = name.trim().length > 0 && selectedIds.length > 0 && !submitting;

  return (
    <Modal title={t("group.createTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 14 }}>
          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foregroundMuted }}>
              {t("group.promote.nameLabel")}
            </Text>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder={t("group.createNamePlaceholder")}
              placeholderTextColor={colors.foregroundMuted}
              style={{
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
                fontSize: ui(14),
                color: colors.foreground,
                backgroundColor: colors.surface1,
              }}
            />
          </View>

          <BotMultiPicker
            colors={colors}
            label={t("group.createSelectMembers")}
            bots={activeBots}
            groups={groups}
            selectedIds={selectedIds}
            onToggleBot={toggleBot}
            onToggleTeam={toggleTeam}
          />

          {selectedBots.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foregroundMuted }}>
                {t("group.createSelectPrimary")}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {selectedBots.map((bot) => {
                  const isPrimary = primaryBotId === bot.id;
                  return (
                    <Pressable
                      key={bot.id}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: isPrimary }}
                      onPress={() => setPrimaryBotId(bot.id)}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 5,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: isPrimary ? colors.accent : colors.border,
                        backgroundColor: isPrimary
                          ? withAlpha(colors.accent, 0.14)
                          : pressed
                            ? colors.surface2
                            : colors.surface1,
                      })}
                    >
                      <Avatar avatar={bot.avatar} size={18} />
                      <Text style={{ fontSize: ui(12), fontWeight: isPrimary ? "600" : "400", color: isPrimary ? colors.accent : colors.foreground }}>
                        {bot.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foregroundMuted }}>
              {t("group.autonomy.label")}
            </Text>
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={t("group.autonomy.label")}
              style={{
                flexDirection: "row",
                gap: 6,
                padding: 3,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
              }}
            >
              {(
                [
                  { mode: "milestone_auto" as const, label: t("group.autonomy.milestoneFull") },
                  { mode: "full_auto" as const, label: t("group.autonomy.fullFull") },
                ] as const
              ).map((option) => {
                const selected = autonomyMode === option.mode;
                return (
                  <Pressable
                    key={option.mode}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    aria-checked={selected}
                    onPress={() => setAutonomyMode(option.mode)}
                    style={({ pressed }) => ({
                      flex: 1,
                      alignItems: "center",
                      justifyContent: "center",
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 7,
                      borderWidth: 1,
                      borderColor: selected ? colors.accent : "transparent",
                      backgroundColor: selected
                        ? withAlpha(colors.accent, 0.14)
                        : pressed
                          ? colors.surface2
                          : "transparent",
                    })}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        fontSize: ui(12),
                        fontWeight: selected ? "600" : "400",
                        color: selected ? colors.foreground : colors.foregroundMuted,
                      }}
                    >
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
              {autonomyMode === "full_auto" ? t("group.autonomy.fullHint") : t("group.autonomy.milestoneHint")}
            </Text>
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foregroundMuted }}>{t("group.instructions.optionalLabel")}</Text>
            <TextInput
              accessibilityLabel={t("group.instructions.optionalLabel")}
              value={instructions}
              onChangeText={setInstructions}
              multiline
              maxLength={ROOM_INSTRUCTIONS_MAX}
              placeholder={t("group.instructions.placeholder")}
              placeholderTextColor={colors.foregroundMuted}
              style={{ minHeight: 88, textAlignVertical: "top", borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10, fontSize: ui(13), color: colors.foreground, backgroundColor: colors.surface1 }}
            />
          </View>

          <SheetFooter>
            <Button colors={colors} variant="secondary" label={t("common.cancel")} onPress={onClose} style={{ flex: 1 }} />
            <Button
              colors={colors}
              variant="default"
              label={submitting ? bi("Creating…", "创建中…") : t("group.createConfirm")}
              disabled={!canSubmit}
              loading={submitting}
              onPress={() => {
                if (!canSubmit) return;
                setSubmitting(true);
                void onSubmit({
                  name: name.trim(),
                  memberBotIds: selectedIds,
                  primaryBotId: primaryBotId ?? selectedIds[0] ?? null,
                  autonomyMode,
                  instructions,
                })
                  .then(() => onClose())
                  .catch((err: unknown) => toast.error(errorText(err)))
                  .finally(() => setSubmitting(false));
              }}
              style={{ flex: 1 }}
            />
          </SheetFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

// ---------------------------------------------------------------- 邀请成员进群弹窗

export function InviteMembersDialog({
  colors,
  bots,
  groups,
  existingBotIds,
  onClose,
  onSubmit,
}: {
  colors: Colors;
  bots: readonly Bot[];
  groups: readonly BotGroup[];
  existingBotIds: readonly string[];
  onClose(): void;
  onSubmit(input: { botIds: string[]; syncSummary: boolean }): Promise<void>;
}) {
  const { t, bi } = useI18n();
  const toast = useToast();
  const existingSet = useMemo(() => new Set(existingBotIds), [existingBotIds]);
  const candidates = useMemo(() => bots.filter((b) => !b.archived && !existingSet.has(b.id)), [bots, existingSet]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [syncSummary, setSyncSummary] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const toggleBot = (botId: string) => {
    setSelectedIds((prev) => (prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId]));
  };

  const toggleTeam = (group: BotGroup) => {
    const candidateSet = new Set(candidates.map((b) => b.id));
    const teamMembers = group.memberIds.filter((id) => candidateSet.has(id));
    if (teamMembers.length === 0) return;
    setSelectedIds((prev) => {
      const allSelected = teamMembers.every((id) => prev.includes(id));
      return allSelected
        ? prev.filter((id) => !teamMembers.includes(id))
        : [...prev, ...teamMembers.filter((id) => !prev.includes(id))];
    });
  };

  return (
    <Modal title={t("group.inviteTitle")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 14 }}>
          {candidates.length === 0 ? (
            <Text style={{ fontSize: ui(13), color: colors.foregroundMuted }}>
              {bi("All active bots are already in this group.", "所有活跃 Bot 都已在当前协作群中。")}
            </Text>
          ) : (
            <BotMultiPicker
              colors={colors}
              label={t("group.createSelectMembers")}
              bots={candidates}
              groups={groups}
              selectedIds={selectedIds}
              onToggleBot={toggleBot}
              onToggleTeam={toggleTeam}
            />
          )}

          <SettingsCard>
            <SettingsSwitch
              label={t("group.inviteSyncSummary")}
              value={syncSummary}
              onValueChange={setSyncSummary}
            />
          </SettingsCard>

          <SheetFooter>
            <Button colors={colors} variant="secondary" label={t("common.cancel")} onPress={onClose} style={{ flex: 1 }} />
            <Button
              colors={colors}
              variant="default"
              label={t("group.inviteConfirm", { count: selectedIds.length })}
              disabled={selectedIds.length === 0 || submitting}
              loading={submitting}
              onPress={() => {
                if (selectedIds.length === 0 || submitting) return;
                setSubmitting(true);
                void onSubmit({ botIds: selectedIds, syncSummary })
                  .then(() => onClose())
                  .catch((err: unknown) => toast.error(errorText(err)))
                  .finally(() => setSubmitting(false));
              }}
              style={{ flex: 1 }}
            />
          </SheetFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

// ---------------------------------------------------------------- 1v1 一键拉人升群弹窗

export function PromoteToGroupDialog({
  colors,
  sourceBot,
  initialTitle,
  bots,
  groups,
  onClose,
  onSubmit,
}: {
  colors: Colors;
  sourceBot: Bot;
  initialTitle: string;
  bots: readonly Bot[];
  groups: readonly BotGroup[];
  onClose(): void;
  onSubmit(input: { name: string; inviteBotIds: string[]; syncSummary: boolean }): Promise<void>;
}) {
  const { t, bi } = useI18n();
  const toast = useToast();
  const candidates = useMemo(() => bots.filter((b) => !b.archived && b.id !== sourceBot.id), [bots, sourceBot.id]);
  const [name, setName] = useState(() => initialTitle.trim() || `${sourceBot.name} ${bi("Group", "协作群")}`);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [syncSummary, setSyncSummary] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const toggleBot = (botId: string) => {
    setSelectedIds((prev) => (prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId]));
  };

  const toggleTeam = (group: BotGroup) => {
    const candidateSet = new Set(candidates.map((b) => b.id));
    const teamMembers = group.memberIds.filter((id) => candidateSet.has(id));
    if (teamMembers.length === 0) return;
    setSelectedIds((prev) => {
      const allSelected = teamMembers.every((id) => prev.includes(id));
      return allSelected
        ? prev.filter((id) => !teamMembers.includes(id))
        : [...prev, ...teamMembers.filter((id) => !prev.includes(id))];
    });
  };

  const canSubmit = name.trim().length > 0 && selectedIds.length > 0 && !submitting;

  return (
    <Modal title={t("group.promote.title")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 14 }}>
          {/* 当前 1v1 源 Bot（默认首任主控） */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              padding: 10,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: withAlpha(colors.accent, 0.35),
              backgroundColor: withAlpha(colors.accent, 0.08),
            }}
          >
            <Avatar avatar={sourceBot.avatar} size={28} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>
                {sourceBot.name}
              </Text>
              <Text style={{ fontSize: ui(11), color: colors.accent }}>
                {t("group.primaryBadge")}
              </Text>
            </View>
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foregroundMuted }}>
              {t("group.promote.nameLabel")}
            </Text>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder={t("group.createNamePlaceholder")}
              placeholderTextColor={colors.foregroundMuted}
              style={{
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
                fontSize: ui(14),
                color: colors.foreground,
                backgroundColor: colors.surface1,
              }}
            />
          </View>

          {candidates.length === 0 ? (
            <Text style={{ fontSize: ui(13), color: colors.foregroundMuted }}>
              {bi("Create another bot first to invite into a group.", "请先在人才库创建更多 Bot，再拉入协作群。")}
            </Text>
          ) : (
            <BotMultiPicker
              colors={colors}
              label={t("group.createSelectMembers")}
              bots={candidates}
              groups={groups}
              selectedIds={selectedIds}
              onToggleBot={toggleBot}
              onToggleTeam={toggleTeam}
            />
          )}

          <SettingsCard>
            <SettingsSwitch
              label={t("group.promote.syncSummary")}
              value={syncSummary}
              onValueChange={setSyncSummary}
            />
          </SettingsCard>

          <SheetFooter>
            <Button colors={colors} variant="secondary" label={t("common.cancel")} onPress={onClose} style={{ flex: 1 }} />
            <Button
              colors={colors}
              variant="default"
              label={t("group.promote.confirm")}
              disabled={!canSubmit}
              loading={submitting}
              onPress={() => {
                if (!canSubmit) return;
                setSubmitting(true);
                void onSubmit({ name: name.trim(), inviteBotIds: selectedIds, syncSummary })
                  .then(() => onClose())
                  .catch((err: unknown) => toast.error(errorText(err)))
                  .finally(() => setSubmitting(false));
              }}
              style={{ flex: 1 }}
            />
          </SheetFooter>
        </View>
      </Modal.Content>
    </Modal>
  );
}

// ---------------------------------------------------------------- 选择 1v1 私聊 Bot 弹窗

export function PickDirectBotDialog({
  colors,
  bots,
  onClose,
  onPick,
}: {
  colors: Colors;
  bots: readonly Bot[];
  onClose(): void;
  onPick(bot: Bot): void;
}) {
  const { t, bi } = useI18n();
  const activeBots = useMemo(() => bots.filter((b) => !b.archived), [bots]);
  return (
    <Modal title={t("stream.newDirect")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: 8 }}>
          {activeBots.length === 0 ? (
            <Text style={{ fontSize: ui(13), color: colors.foregroundMuted }}>
              {bi("No bots available yet.", "暂无可用 Bot，请先前往人才库新建。")}
            </Text>
          ) : (
            activeBots.map((bot) => (
              <Pressable
                key={bot.id}
                accessibilityRole="button"
                onPress={() => {
                  onClose();
                  onPick(bot);
                }}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  padding: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.surface2 : colors.surface1,
                })}
              >
                <Avatar avatar={bot.avatar} size={28} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>
                    {bot.name}
                  </Text>
                  {bot.title || bot.description ? (
                    <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                      {bot.title || bot.description}
                    </Text>
                  ) : null}
                </View>
                <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
              </Pressable>
            ))
          )}
        </View>
      </Modal.Content>
    </Modal>
  );
}

// ---------------------------------------------------------------- 通用多选成员控件（支持按 Team 整组勾选）

function BotMultiPicker({
  colors,
  label,
  bots,
  groups,
  selectedIds,
  onToggleBot,
  onToggleTeam,
}: {
  colors: Colors;
  label: string;
  bots: readonly Bot[];
  groups: readonly BotGroup[];
  selectedIds: readonly string[];
  onToggleBot(botId: string): void;
  onToggleTeam(group: BotGroup): void;
}) {
  const tokens = nativeTokens(colors);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const candidateSet = useMemo(() => new Set(bots.map((b) => b.id)), [bots]);
  const relevantGroups = useMemo(
    () => groups.filter((group) => group.memberIds.some((id) => candidateSet.has(id))),
    [groups, candidateSet],
  );

  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foregroundMuted }}>{label}</Text>

      {relevantGroups.length > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {relevantGroups.map((group) => {
            const members = group.memberIds.filter((id) => candidateSet.has(id));
            const allSelected = members.length > 0 && members.every((id) => selectedSet.has(id));
            return (
              <Pressable
                key={group.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: allSelected }}
                onPress={() => onToggleTeam(group)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: allSelected ? colors.accent : colors.border,
                  backgroundColor: allSelected
                    ? withAlpha(colors.accent, 0.14)
                    : pressed
                      ? tokens.interactionHighlight
                      : colors.surface1,
                })}
              >
                <TeamLogo group={group} size={16} />
                <Text style={{ fontSize: ui(12), fontWeight: allSelected ? "600" : "400", color: allSelected ? colors.accent : colors.foreground }}>
                  {group.name}
                </Text>
                <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>{members.length}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <View style={{ gap: 6 }}>
        {bots.map((bot) => {
          const checked = selectedSet.has(bot.id);
          return (
            <Pressable
              key={bot.id}
              accessibilityRole="checkbox"
              accessibilityState={{ checked }}
              onPress={() => onToggleBot(bot.id)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: checked ? colors.accent : colors.border,
                backgroundColor: checked
                  ? withAlpha(colors.accent, 0.1)
                  : pressed
                    ? colors.surface2
                    : colors.surface1,
              })}
            >
              <Avatar avatar={bot.avatar} size={24} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: ui(13), fontWeight: checked ? "600" : "400", color: colors.foreground }}>
                  {bot.name}
                </Text>
                {bot.title ? (
                  <Text numberOfLines={1} style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                    {bot.title}
                  </Text>
                ) : null}
              </View>
              <View
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 4,
                  borderWidth: 1,
                  borderColor: checked ? colors.accent : colors.border,
                  backgroundColor: checked ? colors.accent : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {checked ? <Icon name="Check" size={12} color={colors.accentForeground} /> : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
