import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, View } from "react-native";
import { nativeTokens } from "../native";
import { useI18n } from "../i18n";
import { tooltip } from "../ui/Tooltip";
import { prefersReducedMotion } from "../web";
type Colors = PluginTheme["colors"];

export function isReducedMotion(): boolean {
  try {
    return typeof prefersReducedMotion === "function" && prefersReducedMotion();
  } catch {
    return false;
  }
}

/** 精致化回到底部按钮：36x36 细边框悬浮圆钮，尊重系统减弱动效偏好。 */
export function ScrollToBottomButton({ colors, visible, hasUnreadDot = false, onPress }: { colors: Colors; visible: boolean; hasUnreadDot?: boolean; onPress(): void }) {
  const { t } = useI18n();
  const reduced = isReducedMotion();
  const opacity = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const [mounted, setMounted] = useState(visible);
  useEffect(() => {
    if (visible) setMounted(true);
    if (Platform.OS === "android" || reduced) {
      opacity.setValue(visible ? 1 : 0);
      if (!visible) setMounted(false);
      return;
    }
    const animation = Animated.timing(opacity, { toValue: visible ? 1 : 0, duration: 160, useNativeDriver: Platform.OS !== "web" });
    animation.start(({ finished }) => finished && !visible && setMounted(false));
    return () => animation.stop();
  }, [visible, opacity, reduced]);
  if (!mounted) return null;
  const tokens = nativeTokens(colors);
  return (
    <View pointerEvents={visible ? "box-none" : "none"} style={{ position: "absolute", left: 0, right: 0, bottom: 16, alignItems: "center" }}>
      <Animated.View style={{ opacity }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("chat.scrollToBottom")}
          {...tooltip(t("chat.scrollToBottom"))}
          onPress={onPress}
          style={({ pressed }) => ({
            width: 36,
            height: 36,
            borderRadius: 18,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: pressed ? colors.surface2 : colors.surface1,
            alignItems: "center",
            justifyContent: "center",
            shadowColor: colors.foreground,
            shadowOffset: { width: 0, height: 2 },
            shadowRadius: tokens.dark ? 6 : 8,
            shadowOpacity: tokens.dark ? 0.2 : 0.08,
            elevation: 2,
          })}
        >
          <Icon name="ChevronDown" size={18} color={colors.foreground} />
          {hasUnreadDot ? <View style={{ position: "absolute", right: 0, top: 0, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent, borderWidth: 1, borderColor: colors.surface1 }} /> : null}
        </Pressable>
      </Animated.View>
    </View>
  );
}

