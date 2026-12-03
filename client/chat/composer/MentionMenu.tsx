import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { Avatar } from "../../Avatar";
import { useI18n } from "../../i18n";
import { scrollMenuItemIntoView, type MenuItemLayout, type ScrollableMenuRef } from "../../lib/menu-scroll";
import { nativeTokens } from "../../native";
import { ui } from "../../typography";
import { createPointerHoverGuard, type MentionCandidate, type MentionSection } from "./mention";

type Colors = PluginTheme["colors"];

/**
 * 输入框 `@成员` 提及转发选择浮层，与 CommandMenu 保持一致的卡片视觉与定位。
 * 内置键盘/鼠标 hover 互斥守卫：方向键移动时锁定鼠标 hover，仅在鼠标真实位移后解锁。
 */
export function MentionMenu({
  colors,
  sections,
  activeBotId,
  keyboardNavNonce = 0,
  onHover,
  onSelect,
}: {
  colors: Colors;
  sections: readonly MentionSection[];
  activeBotId: string | null;
  /** 每次键盘 ArrowUp/ArrowDown 时递增，用于锁定静止鼠标 hover 防止打架。 */
  keyboardNavNonce?: number;
  onHover(botId: string): void;
  onSelect(candidate: MentionCandidate): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const hoverGuardRef = useRef(createPointerHoverGuard());
  const scrollRef = useRef<ScrollableMenuRef | null>(null);
  const scrollOffsetRef = useRef(0);
  const viewportHeightRef = useRef(260);
  const sectionYRef = useRef(new Map<string, number>());
  const itemLayoutsRef = useRef(new Map<string, { sectionId: string; y: number; height: number }>());
  const itemRefs = useRef(new Map<string, unknown>());
  const lastScrolledNonceRef = useRef(0);

  useEffect(() => {
    if (keyboardNavNonce > 0) hoverGuardRef.current.lockKeyboard();
  }, [keyboardNavNonce]);

  useEffect(() => {
    if (keyboardNavNonce <= 0 || keyboardNavNonce === lastScrolledNonceRef.current || !activeBotId) return;
    lastScrolledNonceRef.current = keyboardNavNonce;
    const rawLayout = itemLayoutsRef.current.get(activeBotId);
    const itemLayout: MenuItemLayout | undefined = rawLayout
      ? { y: (sectionYRef.current.get(rawLayout.sectionId) ?? 0) + rawLayout.y, height: rawLayout.height }
      : undefined;
    scrollMenuItemIntoView({
      itemNodeRef: itemRefs.current.get(activeBotId),
      scrollViewRef: scrollRef.current,
      itemLayout,
      scrollOffset: scrollOffsetRef.current,
      viewportHeight: viewportHeightRef.current,
    });
  }, [keyboardNavNonce, activeBotId]);

  const webPointerMove = (botId: string) =>
    Platform.OS === "web"
      ? ({
          onPointerMove: (event: { nativeEvent?: { clientX?: number; clientY?: number }; clientX?: number; clientY?: number }) => {
            const x = event.nativeEvent?.clientX ?? event.clientX;
            const y = event.nativeEvent?.clientY ?? event.clientY;
            if (typeof x === "number" && typeof y === "number" && hoverGuardRef.current.onPointerMove(x, y)) {
              onHover(botId);
            }
          },
        } as object)
      : {};

  return (
    <View
      accessibilityRole="menu"
      accessibilityLabel={t("transfer.mentionTitle")}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: "100%",
        marginBottom: 12,
        maxHeight: 260,
        zIndex: 12,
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
      {sections.length === 0 ? (
        <View style={{ paddingHorizontal: 12, paddingVertical: 12 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: ui(14) }}>{t("transfer.mentionEmpty")}</Text>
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
          {sections.map((section) => (
            <View
              key={section.id}
              onLayout={(event) => {
                sectionYRef.current.set(section.id, event.nativeEvent.layout.y);
              }}
            >
              <View style={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 4 }}>
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: ui(11), fontWeight: "600" }}>
                  {section.isOther ? t("transfer.mentionOtherTeam") : section.title}
                </Text>
              </View>
              {section.items.map((item) => {
                const selected = !item.isRemote && activeBotId === item.bot.id;
                const subtitle = item.isRemote
                  ? t("transfer.mentionRemoteHint")
                  : [item.bot.title, item.bot.description].filter((part) => part.trim()).join(" · ");
                return (
                  <Pressable
                    key={item.bot.id}
                    ref={(node) => {
                      if (node) itemRefs.current.set(item.bot.id, node);
                      else itemRefs.current.delete(item.bot.id);
                    }}
                    onLayout={(event) => {
                      const { y, height } = event.nativeEvent.layout;
                      itemLayoutsRef.current.set(item.bot.id, { sectionId: section.id, y, height });
                    }}
                    accessibilityRole="menuitem"
                    accessibilityLabel={item.bot.name}
                    accessibilityState={{ disabled: item.isRemote }}
                    disabled={item.isRemote}
                    {...(!item.isRemote ? webPointerMove(item.bot.id) : {})}
                    onHoverIn={() => {
                      if (!item.isRemote && hoverGuardRef.current.canHover()) onHover(item.bot.id);
                    }}
                    onPress={() => {
                      if (!item.isRemote) onSelect(item);
                    }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      minHeight: 38,
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 6,
                      marginHorizontal: 4,
                      opacity: item.isRemote ? 0.45 : 1,
                      backgroundColor: selected ? tokens.surfaceSidebarSelected : "transparent",
                    }}
                  >
                    <Avatar avatar={item.bot.avatar} size={22} dark={tokens.dark} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: ui(14), fontWeight: "500", flexShrink: 1 }}>
                          {item.bot.name}
                        </Text>
                        {item.isLead ? <Icon name="Crown" size={12} color={colors.accent} /> : null}
                      </View>
                      {subtitle ? (
                        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>
                          {subtitle}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
