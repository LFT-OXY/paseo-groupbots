import { defineTranslations, useSettings, type PluginClientContext, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useEffect, type ReactNode } from "react";
import { View } from "react-native";
import { z } from "zod";
import { BotsSurface } from "./client/BotsSurface";
import { BotsSettingsScreen } from "./client/SettingsScreen";
import { bindPluginI18n, getResolvedLocale, subscribeI18n, syncLanguagePreference, t, useHostI18nScope, useI18n } from "./client/i18n";
import type { MessageKey } from "./shared/i18n";
import { BOT_SCREENS, resolveBotScreen } from "./client/screen-navigation";
import { NativeConnectCard } from "./client/chat/stream/ConnectCard";
import { ProposalCard } from "./client/chat/stream/ProposalCard";
import { RoutineRunCard } from "./client/chat/stream/RoutineRunCard";
import { InteractionCard } from "./client/chat/stream/InteractionCard";
import { InteractionRecovery } from "./client/chat/stream/InteractionRecovery";
import { INTERACTION_CARD, InteractionIdSchema, InteractionSchema, interactionIdOf } from "./shared/interaction";
import { HandoffCard } from "./client/chat/stream/HandoffCard";
import { HANDOFF_CARD, HandoffCardSchema } from "./shared/handoff";
import { requestIntent } from "./client/intent";
import { RoutinesScreen } from "./client/RoutinesScreen";
import { PaseoBotsSidebar } from "./client/PaseoSidebar";
import { BackBar } from "./client/library/parts";
import { useTypeScale } from "./client/typography";
import { installTooltips } from "./client/ui/Tooltip";
import { appSignIns } from "./shared/apps";
import { BOT_LABEL, botSettings } from "./shared/bot";
import { proposalIdOf } from "./shared/proposals";
import { APP_SIGN_IN_CARD, AppSignInSchema, helloRpc, ROUTINE_RUN_CARD, RoutineRunCardSchema } from "./shared/rpc";
import { LEARN_COMMAND, learnPrompt } from "./shared/skills";

/** The plugin's screen, under the id of the sidebar item it replaced so saved links still open it. */
const BOTS_SCREEN = "bots";

/** 供 Paseo 宿主侧边栏项动态解析的双语文案。 */
const hostMessages = defineTranslations({
  resources: {
    en: { bots: "Bots" },
    "zh-CN": { bots: "Bots" },
    zh: { bots: "Bots" },
  },
});

/** 独立入口（原生卡片、定时任务页等）按 hostId 恢复冷启动缓存，并从宿主持久化设置同步语言偏好。 */
function useScopedHostLanguage(hostId: string) {
  useHostI18nScope(hostId);
  const settings = useSettings(botSettings);
  useEffect(() => {
    if (settings.status === "ready") {
      syncLanguagePreference(settings.values.ui?.language ?? "auto");
    }
  }, [settings.status, settings.status === "ready" ? settings.values.ui?.language : null]);
}

function ScopedHost({ hostId, children }: { hostId: string; children: ReactNode }) {
  useScopedHostLanguage(hostId);
  return <>{children}</>;
}

function BotsPage({ props, titleKey, onBack, children }: { props: PluginScreenProps; titleKey: MessageKey; onBack(): void; children: ReactNode }) {
  useTypeScale();
  useScopedHostLanguage(props.host.id);
  const { t: tr } = useI18n();
  return <View style={{ flex: 1, backgroundColor: props.theme.colors.surface0 }}><BackBar colors={props.theme.colors} title={tr(titleKey)} backLabel={tr("common.backToBots")} onBack={onBack} />{children}</View>;
}

function registerBotScreen(client: PluginClientContext, definition: typeof BOT_SCREENS[number]) {
  const { id, title } = definition;
  function BotScreenPage(props: PluginScreenProps) {
    const screen = resolveBotScreen(id, props.params);
    return (
      <BotsSurface
        key={`${props.host.id}:${screen}`}
        {...props}
        screen={screen}
        openScreen={(input) => client.openScreen(input)}
        openSettings={(settingsId = "bots-settings") => client.openSettings(settingsId)}
      />
    );
  }
  client.addScreen({
    id,
    title: (params) => resolveBotScreen(id, params) === "bots" ? t("common.bots") : params.title || title,
    Component: BotScreenPage,
  });
}

export default function contribute(client: PluginClientContext) {
  // 绑定 Paseo 宿主语言，支持「跟随 Paseo」动态响应。
  const unbindI18n = bindPluginI18n(client.i18n);
  // Hands the daemon side its Paseo API so bot routines can run.
  void client.rpc(helloRpc, {}).catch(() => {});
  const removeTooltips = installTooltips();
  for (const screen of BOT_SCREENS) {
    registerBotScreen(client, screen);
  }
  // 按当前有效解析语言注册设置页与命令中心条目；语言切换时先清理旧注册再重注册，确保手动语言即时生效。
  let dynamicCleanups: (() => void)[] = [];
  let registeredLocale = getResolvedLocale();
  const clearDynamicRegistrations = () => {
    for (const cleanup of dynamicCleanups) cleanup();
    dynamicCleanups = [];
  };
  const registerDynamicEntries = () => {
    clearDynamicRegistrations();
    registeredLocale = getResolvedLocale();
    dynamicCleanups = [
      client.addSettingsScreen({
        id: "bots-settings",
        title: t("settings.title"),
        icon: "Bot",
        Component: BotsSettingsScreen,
      }),
      client.addCommandCenterItem({
        id: "open-bots",
        title: t("entry.openBots"),
        icon: "Bot",
        keywords: ["bot", "assistant", "persona"],
        context: "global",
        onSelect({ openScreen }) {
          openScreen({ screenId: BOTS_SCREEN });
        },
      }),
      client.addCommandCenterItem({
        id: "new-bot",
        title: t("entry.newBot"),
        icon: "Plus",
        keywords: ["bot", "create", "assistant"],
        context: "global",
        onSelect({ openScreen }) {
          requestIntent({ kind: "new-bot" });
          openScreen({ screenId: BOTS_SCREEN });
        },
      }),
    ];
  };
  registerDynamicEntries();
  const unsubscribeI18n = subscribeI18n(() => {
    if (getResolvedLocale() !== registeredLocale) registerDynamicEntries();
  });

  client.addSidebarHeaderItem({ id: "bots", title: hostMessages.message("bots"), Component: PaseoBotsSidebar });
  const backToBots = () => client.openScreen({ screenId: BOTS_SCREEN });
  // Existing open tabs/bookmarks from the removed settings page return to Bots.
  function PreviousSettingsRoute() {
    useEffect(() => { void backToBots(); }, []);
    return null;
  }
  client.addScreen({ id: "bot-preferences", title: t("common.bots"), Component: PreviousSettingsRoute });
  client.addScreen({
    id: "bot-routines",
    title: t("common.bots"),
    Component: (props) => <BotsPage props={props} titleKey="entry.routines" onBack={backToBots}><RoutinesScreen {...props} openScreen={(input) => client.openScreen(input)} /></BotsPage>,
  });
  // Bot chats opened in Paseo's own agent view get the same /learn and skill cards.
  client.addSlashCommand({
    ...LEARN_COMMAND,
    context: "agent",
    async onSubmit({ agent, args, paseo }) {
      if (!agent.labels[BOT_LABEL]) throw new Error("/learn works in bot chats.");
      await paseo.agents.ref(agent.id).send(learnPrompt(args));
    },
  });
  client.addTimelineTransformer({
    id: "proposals",
    query: { itemType: "tool_call" },
    transform({ item }) {
      const proposalId = proposalIdOf(item);
      return proposalId ? { items: [{ type: "plugin", kind: "proposal", version: 1, data: { proposalId } }] } : undefined;
    },
  });
  client.addTimelineRenderer({
    kind: "proposal",
    version: 1,
    schema: z.object({ proposalId: z.string() }),
    Component: ({ item, theme, layout, host }) => <ScopedHost hostId={host.id}><ProposalCard colors={theme.colors} compact={layout.compact} proposalId={item.data.proposalId} /></ScopedHost>,
  });
  // A bot's request to connect an app, in Paseo's view too.
  client.addTimelineTransformer({
    id: "app-sign-ins",
    query: { itemType: "tool_call" },
    transform({ item }) {
      const signIns = appSignIns(item);
      return signIns.length ? { items: signIns.map((data) => ({ type: "plugin", ...APP_SIGN_IN_CARD, data })) } : undefined;
    },
  });
  client.addTimelineRenderer({
    ...APP_SIGN_IN_CARD,
    schema: AppSignInSchema,
    Component: ({ item, agentId, timestamp, theme, host }) => <ScopedHost hostId={host.id}><NativeConnectCard colors={theme.colors} signIn={item.data} since={timestamp.getTime()} agentId={agentId} /></ScopedHost>,
  });
  // A routine's results chat opened in Paseo's view shows its run cards too (no navigation there).
  client.addTimelineRenderer({
    ...ROUTINE_RUN_CARD,
    schema: RoutineRunCardSchema,
    Component: ({ item, theme, host }) => <ScopedHost hostId={host.id}><RoutineRunCard colors={theme.colors} card={item.data} /></ScopedHost>,
  });
  client.addTimelineRenderer({
    ...INTERACTION_CARD,
    schema: InteractionSchema,
    Component: ({ item, theme, layout, host }) => <ScopedHost hostId={host.id}><InteractionCard colors={theme.colors} compact={layout.compact} initial={item.data} /></ScopedHost>,
  });
  client.addTimelineTransformer({ id: "interactive-card-recovery", query: { itemType: "tool_call" }, transform({ item }) {
    const id = interactionIdOf(item);
    return id ? { items: [{ type: "plugin", kind: "interaction-reference", version: 1, data: { id } }] } : undefined;
  } });
  client.addTimelineRenderer({ kind: "interaction-reference", version: 1, schema: z.object({ id: InteractionIdSchema }), Component: ({ item, agentId, host }) => <ScopedHost hostId={host.id}><InteractionRecovery id={item.data.id} agentId={agentId} /></ScopedHost> });
  client.addTimelineRenderer({
    ...HANDOFF_CARD,
    schema: HandoffCardSchema,
    Component: ({ item, theme, layout, host }) => (
      <ScopedHost hostId={host.id}>
        <HandoffCard
          colors={theme.colors}
          compact={layout.compact}
          card={item.data}
          onOpenChat={(botId, chatId) => client.openScreen({ screenId: "bot-chat", params: { botId, chatId, handoff: "1" } })}
        />
      </ScopedHost>
    ),
  });
  return () => {
    unsubscribeI18n();
    clearDynamicRegistrations();
    removeTooltips();
    unbindI18n();
  };
}
