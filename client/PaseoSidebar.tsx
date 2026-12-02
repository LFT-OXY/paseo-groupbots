import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useI18n } from "./i18n";

/** Every Bots view belongs to one native Paseo sidebar entry. */
export function PaseoBotsSidebar({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const { t } = useI18n();
  return <SidebarRow icon="Bot" label={t("common.bots")} active={currentScreen?.screenId === "bots" || currentScreen?.screenId.startsWith("bot-")} onPress={() => openScreen({ screenId: "bots" })} />;
}
