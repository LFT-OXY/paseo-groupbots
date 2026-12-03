import type { PluginTheme } from "@getpaseo/plugin";
import { Markdown as PaseoMarkdown } from "@getpaseo/plugin/client/ui";
import { memo, useEffect } from "react";
import { Platform, View } from "react-native";
import { ensureMarkdownStyle } from "./web";

interface MarkdownProps {
  colors: PluginTheme["colors"];
  text: string;
  streaming?: boolean;
  linkify?: boolean;
}

const isWeb = Platform.OS === "web";

/** 复用 Paseo Markdown 能力，并在 Web 端限定 [data-pbot-md] 作用域做排版增强。 */
export const Markdown = memo(function Markdown({ colors, text }: MarkdownProps) {
  useEffect(() => {
    if (isWeb) ensureMarkdownStyle(colors);
  }, [colors]);

  if (!isWeb) return <PaseoMarkdown>{text}</PaseoMarkdown>;
  return (
    <View {...({ dataSet: { pbotMd: "" } } as object)}>
      <PaseoMarkdown>{text}</PaseoMarkdown>
    </View>
  );
});
