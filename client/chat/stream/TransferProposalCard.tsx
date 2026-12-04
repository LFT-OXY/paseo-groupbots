import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { botSettings } from "../../../shared/bot";
import type { TransferProposalCard as TransferProposalData } from "../../../shared/handoff";
import { chatTransferRpc, transferProposalDismissRpc } from "../../../shared/rpc";
import { Avatar } from "../../Avatar";
import { useI18n } from "../../i18n";
import { errorText, nativeTokens, placeholderColor } from "../../native";
import { ui } from "../../typography";
import { CardButton, SecondaryButton } from "./ui";

type Colors = PluginTheme["colors"];

/** Bot 通过 propose_transfer 发起的交互式一键转交确认卡片。 */
export function TransferProposalCard({
  colors,
  compact,
  card,
  onOpenChat,
  onSettled,
}: {
  colors: Colors;
  compact: boolean;
  card: TransferProposalData;
  onOpenChat?(botId: string, chatId: string): void;
  onSettled?(): void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const tokens = nativeTokens(colors);
  const settings = useSettings(botSettings);
  const transfer = useRpc(chatTransferRpc);
  const dismiss = useRpc(transferProposalDismissRpc);

  const [status, setStatus] = useState<"pending" | "accepted" | "dismissed">(card.status);
  const [title, setTitle] = useState(card.title);
  const [summary, setSummary] = useState(card.summary);
  const [includeContext, setIncludeContext] = useState(card.includeContext);
  const [targetAgentId, setTargetAgentId] = useState<string | null>(card.targetAgentId ?? null);
  const [targetTitle, setTargetTitle] = useState<string>(card.targetTitle ?? card.title);
  const [busy, setBusy] = useState<"open" | "bg" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 服务端持久化更新卡片状态后同步到本地态
  useEffect(() => {
    setStatus(card.status);
    if (card.targetAgentId) setTargetAgentId(card.targetAgentId);
    if (card.targetTitle) setTargetTitle(card.targetTitle);
  }, [card.status, card.targetAgentId, card.targetTitle]);

  const targetBot = settings.status === "ready" ? settings.values.bots.find((entry) => entry.id === card.targetBotId) : null;
  const targetName = targetBot?.name ?? card.targetName;

  const confirmTransfer = async (openAfter: boolean) => {
    if (busy || status !== "pending") return;
    const message = summary.trim();
    if (!message) {
      setError(t("transfer.proposalSummary"));
      return;
    }
    setBusy(openAfter ? "open" : "bg");
    setError(null);
    try {
      const result = await transfer({
        sourceBotId: card.sourceBotId,
        sourceAgentId: card.sourceAgentId,
        targetBotId: card.targetBotId,
        title: title.trim() || undefined,
        message,
        includeContext,
        proposalId: card.proposalId,
      });
      setStatus("accepted");
      setTargetAgentId(result.agentId);
      setTargetTitle(result.title);
      onSettled?.();
      void queryClient.invalidateQueries({ queryKey: ["paseo-bots", "chats"] });
      toast.show(t("transfer.sentToast", { name: targetName }), { variant: "success" });
      if (openAfter) onOpenChat?.(result.targetBotId, result.agentId);
    } catch (err) {
      const msg = errorText(err);
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  const handleDismiss = async () => {
    if (busy || status !== "pending") return;
    setBusy("dismiss");
    setError(null);
    try {
      await dismiss({
        sourceBotId: card.sourceBotId,
        sourceAgentId: card.sourceAgentId,
        proposalId: card.proposalId,
      });
      setStatus("dismissed");
      onSettled?.();
    } catch (err) {
      const msg = errorText(err);
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  const isPending = status === "pending";

  return (
    <View
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor: isPending ? tokens.borderAccent : colors.border,
        backgroundColor: colors.surface1,
        padding: compact ? 12 : 16,
        gap: 12,
        opacity: status === "dismissed" ? 0.65 : 1,
      }}
    >
      {/* 头部：目标 Bot + 团队名 + 状态徽标 */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {targetBot ? (
          <Avatar avatar={targetBot.avatar} size={28} dark={tokens.dark} />
        ) : (
          <View
            style={{
              width: 28,
              height: 28,
              borderRadius: 14,
              backgroundColor: colors.surface2,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon name="Forward" size={14} color={colors.accent} />
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(14), fontWeight: "600" }}>
              {t("transfer.proposalTitle", { name: targetName })}
            </Text>
            {card.targetTeamName ? (
              <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: colors.surface2 }}>
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: ui(11) }}>
                  {card.targetTeamName}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
        {!isPending ? (
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              backgroundColor: status === "accepted" ? colors.surface2 : colors.surface0,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <Text style={{ color: status === "accepted" ? colors.accent : colors.foregroundMuted, fontSize: ui(11), fontWeight: "500" }}>
              {status === "accepted" ? t("transfer.proposalAccepted") : t("transfer.proposalDismissed")}
            </Text>
          </View>
        ) : null}
      </View>

      {isPending ? (
        <>
          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: ui(12), fontWeight: "500" }}>
              {t("transfer.proposalChatTitle")}
            </Text>
            <TextInput
              accessibilityLabel={t("transfer.proposalChatTitle")}
              value={title}
              onChangeText={setTitle}
              editable={!busy}
              placeholder={t("transfer.proposalChatTitle")}
              placeholderTextColor={placeholderColor(colors)}
              style={{
                color: colors.foreground,
                backgroundColor: colors.surface0,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
                fontSize: ui(13),
              }}
            />
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: ui(12), fontWeight: "500" }}>
              {t("transfer.proposalSummary")}
            </Text>
            <TextInput
              accessibilityLabel={t("transfer.proposalSummary")}
              value={summary}
              onChangeText={(next) => {
                setSummary(next);
                if (error) setError(null);
              }}
              editable={!busy}
              multiline
              placeholder={t("transfer.proposalSummary")}
              placeholderTextColor={placeholderColor(colors)}
              style={{
                color: colors.foreground,
                backgroundColor: colors.surface0,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
                minHeight: 88,
                fontSize: ui(13),
                textAlignVertical: "top",
              }}
            />
          </View>

          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: includeContext, disabled: !!busy }}
            disabled={!!busy}
            onPress={() => setIncludeContext((current) => !current)}
            style={{ flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start" }}
          >
            <View
              style={{
                width: 16,
                height: 16,
                borderRadius: 4,
                borderWidth: 1,
                borderColor: includeContext ? colors.accent : colors.border,
                backgroundColor: includeContext ? colors.accent : colors.surface0,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {includeContext ? <Icon name="Check" size={11} color={colors.accentForeground} /> : null}
            </View>
            <Text style={{ color: colors.foreground, fontSize: ui(13) }}>{t("transfer.includeContext")}</Text>
          </Pressable>

          {error ? (
            <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: ui(12) }}>
              {error}
            </Text>
          ) : null}

          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <CardButton
              colors={colors}
              primary
              icon="ExternalLink"
              label={busy === "open" ? t("transfer.sending") : t("transfer.proposalConfirmOpen")}
              busy={busy !== null}
              spinning={busy === "open"}
              onPress={() => void confirmTransfer(true)}
            />
            <CardButton
              colors={colors}
              icon="Forward"
              label={busy === "bg" ? t("transfer.sending") : t("transfer.proposalConfirmBg")}
              busy={busy !== null}
              spinning={busy === "bg"}
              onPress={() => void confirmTransfer(false)}
            />
            <SecondaryButton
              colors={colors}
              label={t("common.cancel")}
              disabled={busy !== null}
              onPress={() => void handleDismiss()}
            />
          </View>
        </>
      ) : (
        <View style={{ gap: 8 }}>
          {targetTitle ? (
            <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(13), fontWeight: "500" }}>
              {targetTitle}
            </Text>
          ) : null}
          {summary ? (
            <Text numberOfLines={3} style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>
              {summary}
            </Text>
          ) : null}
          {status === "accepted" && targetAgentId && onOpenChat ? (
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <SecondaryButton
                colors={colors}
                label={t("transfer.openChat")}
                onPress={() => onOpenChat(card.targetBotId, targetAgentId)}
              />
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}
