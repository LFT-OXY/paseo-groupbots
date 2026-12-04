import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import type { ComposerDraftStore } from "./draft-store";
import { updateConversationContext, useConversationContext } from "./conversation-context";
import { useI18n } from "../../i18n";
import { ui } from "../../typography";

export function ConversationContextBar({ colors, store, draftKey }: { colors: PluginTheme["colors"]; store: ComposerDraftStore; draftKey: string }) {
  const context = useConversationContext(store, draftKey);
  const [preview, setPreview] = useState(false);
  const { t } = useI18n();
  if (!context) return null;
  const { status } = context;
  const action = (kind: "remove" | "undo" | "retry" | "dismiss") => { setPreview(false); updateConversationContext(store, draftKey, kind); };
  const button = (label: string, onPress: () => void) => <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={{ paddingHorizontal: 5, height: 32, justifyContent: "center" }}><Text style={{ fontSize: ui(11), color: colors.accent }}>{label}</Text></Pressable>;
  return <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
    <View style={{ height: 34, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, minWidth: 0 }}>
      {status === "loading" ? <ActivityIndicator size="small" color={colors.accent} /> : <Icon name={status === "error" ? "CircleAlert" : "FileText"} size={13} color={status === "error" ? colors.statusDanger : colors.foregroundMuted} />}
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: ui(11), color: status === "error" ? colors.statusDanger : colors.foregroundMuted }}>{status === "ready" ? t("chat.contextBar.loaded", { source: context.source, chars: context.summary.length }) : status === "loading" ? t("chat.contextBar.loading") : status === "error" ? t("chat.contextBar.failed") : t("chat.contextBar.removed")}</Text>
      {status === "ready" ? <>
        {button(preview ? t("chat.contextBar.hidePreview") : t("chat.contextBar.preview"), () => setPreview(!preview))}
        <Pressable accessibilityRole="button" accessibilityLabel={t("chat.contextBar.remove")} onPress={() => action("remove")} style={{ padding: 6 }}><Icon name="X" size={13} color={colors.foregroundMuted} /></Pressable>
      </> : status === "loading" ? button(t("chat.contextBar.cancel"), () => action("remove")) : status === "error" ? <>{button(t("chat.contextBar.retry"), () => action("retry"))}{button(t("chat.contextBar.dismiss"), () => action("dismiss"))}</> : button(t("chat.contextBar.undo"), () => action("undo"))}
    </View>
    {status === "ready" && preview ? <ScrollView style={{ maxHeight: 180 }} contentContainerStyle={{ padding: 10, gap: 6 }}><Text style={{ color: colors.foregroundMuted, fontSize: ui(11) }}>{t("chat.contextBar.previewHeader")}</Text><Text selectable style={{ color: colors.foreground, fontSize: ui(12) }}>{context.summary}</Text></ScrollView> : null}
  </View>;
}
