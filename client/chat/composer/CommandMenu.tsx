import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { scrollMenuItemIntoView, type MenuItemLayout, type ScrollableMenuRef } from "../../lib/menu-scroll";
import { nativeTokens } from "../../native";
import { ui } from "../../typography";
import { useI18n } from "../../i18n";
import type { SlashCommand } from "./logic";
import { createPointerHoverGuard } from "./mention";

type Colors = PluginTheme["colors"];

/**
 * Paseo's /command autocomplete (components/ui/autocomplete.tsx) shown 12 above the input:
 * a surface1 card with a borderAccent frame, radius 8, max 220 high, rows 36 high with the
 * command in 14pt and its description muted in 12pt.
 */
export function CommandMenu({
  colors,
  commands,
  activeIndex,
  keyboardNavNonce = 0,
  loading,
  error,
  onHover,
  onSelect,
}: {
  colors: Colors;
  commands: readonly SlashCommand[];
  activeIndex: number;
  /** 每次键盘 ArrowUp/ArrowDown 时递增，用于自动滚屏与锁定静止鼠标 hover。 */
  keyboardNavNonce?: number;
  loading: boolean;
  error: string | null;
  onHover(index: number): void;
  onSelect(command: SlashCommand): void;
}) {
  const { bi } = useI18n();
  const tokens = nativeTokens(colors);
  const hoverGuardRef = useRef(createPointerHoverGuard());
  const scrollRef = useRef<ScrollableMenuRef | null>(null);
  const scrollOffsetRef = useRef(0);
  const viewportHeightRef = useRef(220);
  const itemLayoutsRef = useRef(new Map<number, MenuItemLayout>());
  const itemRefs = useRef(new Map<number, unknown>());
  const lastScrolledNonceRef = useRef(0);

  useEffect(() => {
    if (keyboardNavNonce > 0) hoverGuardRef.current.lockKeyboard();
  }, [keyboardNavNonce]);

  useEffect(() => {
    if (keyboardNavNonce <= 0 || keyboardNavNonce === lastScrolledNonceRef.current) return;
    if (activeIndex < 0 || activeIndex >= commands.length) return;
    lastScrolledNonceRef.current = keyboardNavNonce;
    scrollMenuItemIntoView({
      itemNodeRef: itemRefs.current.get(activeIndex),
      scrollViewRef: scrollRef.current,
      itemLayout: itemLayoutsRef.current.get(activeIndex),
      scrollOffset: scrollOffsetRef.current,
      viewportHeight: viewportHeightRef.current,
    });
  }, [keyboardNavNonce, activeIndex, commands.length]);

  const webPointerMove = (index: number) =>
    Platform.OS === "web"
      ? ({
          onPointerMove: (event: { nativeEvent?: { clientX?: number; clientY?: number }; clientX?: number; clientY?: number }) => {
            const x = event.nativeEvent?.clientX ?? event.clientX;
            const y = event.nativeEvent?.clientY ?? event.clientY;
            if (typeof x === "number" && typeof y === "number" && hoverGuardRef.current.onPointerMove(x, y)) {
              onHover(index);
            }
          },
        } as object)
      : {};

  const empty = loading ? bi("Loading...", "加载中...") : error ?? bi("No results found.", "未找到匹配的命令。");
  return (
    <View
      accessibilityRole="menu"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: "100%",
        marginBottom: 12,
        maxHeight: 220,
        zIndex: 10,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: tokens.borderAccent,
        borderRadius: 8,
        overflow: "hidden",
        shadowColor: tokens.dark ? "rgba(0, 0, 0, 0.20)" : "rgba(0, 0, 0, 0.04)",
        shadowOffset: { width: 0, height: 4 },
        shadowRadius: tokens.dark ? 8 : 16,
        elevation: 8,
      }}
    >
      {commands.length === 0 ? (
        <View style={{ paddingHorizontal: 12, paddingVertical: 12 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: ui(14) }}>{empty}</Text>
        </View>
      ) : (
        <ScrollView
          ref={scrollRef as never}
          keyboardShouldPersistTaps="always"
          style={{ flexGrow: 0, flexShrink: 1 }}
          contentContainerStyle={{ paddingVertical: 4 }}
          scrollEventThrottle={16}
          onScroll={(event) => {
            scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
          }}
          onLayout={(event) => {
            viewportHeightRef.current = event.nativeEvent.layout.height;
          }}
        >
          {commands.map((command, index) => (
            <Pressable
              key={`${command.kind ?? "command"}:${command.name}`}
              ref={(node) => {
                if (node) itemRefs.current.set(index, node);
                else itemRefs.current.delete(index);
              }}
              onLayout={(event) => {
                const { y, height } = event.nativeEvent.layout;
                itemLayoutsRef.current.set(index, { y, height });
              }}
              accessibilityRole="menuitem"
              accessibilityLabel={`/${command.name}`}
              {...webPointerMove(index)}
              onHoverIn={() => {
                if (hoverGuardRef.current.canHover()) onHover(index);
              }}
              onPress={() => onSelect(command)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                minHeight: 36,
                paddingHorizontal: 12,
                paddingVertical: 8,
                backgroundColor: index === activeIndex ? colors.surface2 : "transparent",
              }}
            >
              <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: "50%", color: colors.foreground, fontSize: ui(14) }}>
                {`/${command.name}`}
                {command.argumentHint ? <Text style={{ color: colors.foregroundMuted }}>{` ${command.argumentHint}`}</Text> : null}
              </Text>
              <Text numberOfLines={1} style={{ flex: 1, color: colors.foregroundMuted, fontSize: ui(12) }}>
                {command.description}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
