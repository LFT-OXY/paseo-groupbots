import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Markdown as PaseoMarkdown, useToast } from "@getpaseo/plugin/client/ui";
import { createContext, memo, useContext, useEffect, useRef } from "react";
import { Linking, Platform, View } from "react-native";
import { openLocalPathRpc } from "../shared/rpc";
import { activateMarkdownLink, type MarkdownHostContext } from "./lib/markdown-links";
import { useI18n } from "./i18n";
import { ensureMarkdownStyle, listenForMarkdownLinks } from "./web";

interface MarkdownProps {
  colors: PluginTheme["colors"];
  text: string;
  streaming?: boolean;
  linkify?: boolean;
  hostContext?: MarkdownHostContext | null;
}

/** 按消息宿主提供上下文；设备归属未知时仅通过 confirmLocal 确认授权本次打开。 */
const MarkdownHostContextValue = createContext<MarkdownHostContext | null>(null);
export const MarkdownHostProvider = MarkdownHostContextValue.Provider;
const isWeb = Platform.OS === "web";

/** 复用 Paseo Markdown 能力，并在 Web 端限定 [data-pbot-md] 作用域做排版增强。 */
export const Markdown = memo(function Markdown({ colors, text, hostContext }: MarkdownProps) {
  const inheritedHost = useContext(MarkdownHostContextValue);
  const host = hostContext === undefined ? inheritedHost : hostContext;
  const openLocal = useRpc(openLocalPathRpc);
  const toast = useToast();
  const { t } = useI18n();
  const ref = useRef<View>(null);

  useEffect(() => {
    if (isWeb) ensureMarkdownStyle(colors);
  }, [colors]);

  useEffect(() => {
    if (!isWeb) return;
    return listenForMarkdownLinks(ref.current, (link) => {
      void activateMarkdownLink(link, {
        host, openLocal, openExternal: (url) => Linking.openURL(url), copy: copyText, text: t,
        notify: (message) => toast.show(message, { variant: "warning" }),
      });
    }, { openLocal: t("markdown.openLocal"), localLabel: (path) => t("markdown.openLocalLabel", { path }) });
  }, [text, host, openLocal, toast, t]);

  if (!isWeb) return <PaseoMarkdown>{text}</PaseoMarkdown>;
  return (
    <View ref={ref} {...({ dataSet: { pbotMd: "" } } as object)}>
      <PaseoMarkdown>{text}</PaseoMarkdown>
    </View>
  );
});
