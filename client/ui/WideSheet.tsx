import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Animated, Easing, Platform, Pressable, Text, View } from "react-native";
import { useI18n } from "../i18n";
import { confirmDialog, nativeTokens, useHover } from "../native";
import { useReducedMotion } from "../teams/useReducedMotion";
import { ui } from "../typography";

// 宿主 Modal 不能设宽度（ModalProps 只有 title/icon/open/onOpenChange/children），
// 宽弹窗由插件自己画：仿 Menu.tsx 的绝对定位浮层，只盖住插件区域。
// 插件区域窄于 720 时铺满整个区域（调用方据此切换两步式或单列），宽度变化实时重算。

type Colors = PluginTheme["colors"];

export const WIDE_SHEET_BREAKPOINT = 720;
const SHEET_WIDTH = 920;
const SHEET_HEIGHT = 760;
const SHEET_MARGIN = 24;

export interface WideSheetFrame {
  narrow: boolean;
  width: number;
  height: number;
}

/** 浮层尺寸：宽 920（落在 880～960）且四周留 24；窄于 720 时铺满插件区域。 */
export function wideSheetFrame(area: { width: number; height: number }): WideSheetFrame {
  if (area.width < WIDE_SHEET_BREAKPOINT) return { narrow: true, width: area.width, height: area.height };
  return {
    narrow: false,
    width: Math.min(SHEET_WIDTH, area.width - SHEET_MARGIN * 2),
    height: Math.max(0, Math.min(SHEET_HEIGHT, area.height - SHEET_MARGIN * 2)),
  };
}

// 插件按无 DOM lib 做类型检查，只声明这里用到的部分。
interface DomNode {
  contains(node: unknown): boolean;
  querySelectorAll(selector: string): ArrayLike<DomNode>;
  focus(): void;
  getAttribute(name: string): string | null;
  offsetParent?: unknown;
}
interface KeyEvent {
  key: string;
  shiftKey?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}
const dom = globalThis as unknown as {
  addEventListener?: (type: "keydown", listener: (event: KeyEvent) => void, capture?: boolean) => void;
  removeEventListener?: (type: "keydown", listener: (event: KeyEvent) => void, capture?: boolean) => void;
  document?: { activeElement: DomNode | null; querySelectorAll(selector: string): ArrayLike<DomNode> };
};

/** 浮层上面还叠着别的弹层（Menu 下拉、宿主对话框）时，Esc 先交给它们关。 */
function overlayAbove(panel: DomNode | null): boolean {
  const layers = dom.document?.querySelectorAll('[role="menu"], [aria-modal="true"]');
  return !!layers && Array.from(layers).some((layer) => layer !== panel && !(panel && panel.contains(layer)));
}

const FOCUSABLE = 'input:not([disabled]), textarea:not([disabled]), button:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
const FIELDS = "input:not([disabled]):not([type=hidden]), textarea:not([disabled])";

function visible(nodes: ArrayLike<DomNode>): DomNode[] {
  return Array.from(nodes).filter((node) => node.offsetParent !== null && node.getAttribute("aria-hidden") !== "true" && node.getAttribute("aria-disabled") !== "true");
}

/** 浮层内可聚焦元素（DOM 顺序）；首个输入框优先用于自动聚焦。 */
export function focusTargets(panel: DomNode): { all: DomNode[]; firstField: DomNode | null } {
  return { all: visible(panel.querySelectorAll(FOCUSABLE)), firstField: visible(panel.querySelectorAll(FIELDS))[0] ?? null };
}

export interface WideSheetProps {
  colors: Colors;
  title: string;
  subtitle?: string;
  /** 标题左侧，例如两步式第 2 步的返回按钮。 */
  leading?: ReactNode;
  /** 有未保存的修改：Esc、点遮罩、点关闭都先确认。 */
  dirty?: boolean;
  /** 关闭前确认的文案；不传用通用的「放弃未保存的修改？」。 */
  discard?: { title: string; message: string; confirmLabel: string };
  /** 值变化时重新把焦点放到首个输入框（如两步式切到第 2 步）。 */
  autoFocusKey?: string | number;
  onClose(): void;
  /** 拿到带确认的关闭函数，给页脚「取消」用。 */
  closeRef?: MutableRefObject<(() => void) | null>;
  /** 窄屏（两步式）时替换标题栏：标题、副标题、左侧返回按钮、是否隐藏关闭。 */
  narrowHeader?: (frame: WideSheetFrame) => { title?: string; subtitle?: string; leading?: ReactNode; hideClose?: boolean } | null;
  footer?: (frame: WideSheetFrame) => ReactNode;
  /** 宽窄布局切换（跨过 720）时调用；首次测量不算切换。 */
  onNarrowChange?(narrow: boolean): void;
  children: (frame: WideSheetFrame) => ReactNode;
  testID?: string;
}

export function WideSheet({ colors, title, subtitle, leading, dirty = false, discard, autoFocusKey, onClose, closeRef, narrowHeader, footer, onNarrowChange, children, testID }: WideSheetProps) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const reduced = useReducedMotion();
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  const panelRef = useRef<View>(null);
  const confirming = useRef(false);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const [enter] = useState(() => new Animated.Value(reduced ? 1 : 0));

  const requestClose = useCallback(async () => {
    if (confirming.current) return;
    if (dirtyRef.current) {
      confirming.current = true;
      try {
        const ok = await confirmDialog({
          title: discard?.title ?? t("sheet.discardTitle"),
          message: discard?.message ?? t("sheet.discardMessage"),
          confirmLabel: discard?.confirmLabel ?? t("sheet.discard"),
          cancelLabel: t("common.cancel"),
          destructive: true,
        });
        if (!ok) return;
      } finally {
        confirming.current = false;
      }
    }
    onClose();
  }, [discard, onClose, t]);

  if (closeRef) closeRef.current = () => void requestClose();
  const frame = area ? wideSheetFrame(area) : null;
  const measured = !!frame;
  const footerNode = frame ? footer?.(frame) : null;
  const header = { title, subtitle, leading, hideClose: false, ...(frame?.narrow ? narrowHeader?.(frame) ?? {} : {}) };

  useEffect(() => {
    if (!measured) return;
    if (reduced) {
      enter.setValue(1);
      return;
    }
    Animated.timing(enter, { toValue: 1, duration: 200, easing: Easing.bezier(0.22, 1, 0.36, 1), useNativeDriver: false }).start();
  }, [measured]);

  // Esc 关闭 + Tab 焦点循环。捕获阶段：宿主自己的快捷键会先吞掉 Escape（同 Menu.tsx）。
  useEffect(() => {
    if (Platform.OS !== "web" || !dom.addEventListener) return;
    const onKey = (event: KeyEvent) => {
      if (event.key === "Escape") {
        if (overlayAbove(panelRef.current as unknown as DomNode | null)) return;
        event.stopPropagation();
        void requestClose();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current as unknown as DomNode | null;
      if (!panel) return;
      const { all } = focusTargets(panel);
      if (!all.length) return;
      const active = dom.document?.activeElement ?? null;
      const index = active ? all.indexOf(active) : -1;
      const inside = !!active && panel.contains(active);
      if (!inside || (event.shiftKey ? index === 0 : index === all.length - 1)) {
        event.preventDefault();
        (event.shiftKey ? all[all.length - 1] : all[0])!.focus();
      }
    };
    dom.addEventListener("keydown", onKey, true);
    return () => dom.removeEventListener?.("keydown", onKey, true);
  }, [requestClose]);

  // 打开（及 autoFocusKey 变化）时聚焦首个输入框；关闭后把焦点还给打开前的元素。
  useEffect(() => {
    if (!measured || Platform.OS !== "web") return;
    const timer = setTimeout(() => {
      const panel = panelRef.current as unknown as DomNode | null;
      if (!panel) return;
      const { all, firstField } = focusTargets(panel);
      (firstField ?? all[0])?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [measured, autoFocusKey, frame?.narrow]);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const previous = dom.document?.activeElement ?? null;
    return () => previous?.focus();
  }, []);

  const narrow = frame?.narrow ?? false;
  const onNarrowChangeRef = useRef(onNarrowChange);
  onNarrowChangeRef.current = onNarrowChange;
  const lastNarrow = useRef<boolean | null>(null);
  useEffect(() => {
    if (!measured) return;
    const previous = lastNarrow.current;
    lastNarrow.current = narrow;
    if (previous !== null && previous !== narrow) onNarrowChangeRef.current?.(narrow);
  }, [measured, narrow]);

  return (
    <View
      testID={testID}
      collapsable={false}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setArea((current) => (current && current.width === width && current.height === height ? current : { width, height }));
      }}
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 900, alignItems: "center", justifyContent: "center" }}
    >
      <Pressable
        testID="wide-sheet-scrim"
        accessibilityLabel={t("common.close")}
        onPress={() => void requestClose()}
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: tokens.dark ? "rgba(0, 0, 0, 0.5)" : "rgba(17, 24, 39, 0.24)" }}
      />
      {frame ? (
        <Animated.View
          ref={panelRef as never}
          testID="wide-sheet-panel"
          accessibilityRole={"dialog" as never}
          aria-modal
          accessibilityLabel={title}
          style={{
            width: frame.width,
            height: frame.height,
            backgroundColor: colors.surface0,
            borderWidth: narrow ? 0 : 1,
            borderColor: colors.border,
            borderRadius: narrow ? 0 : 16,
            overflow: "hidden",
            shadowColor: "#000000",
            shadowOpacity: narrow ? 0 : tokens.dark ? 0.56 : 0.18,
            shadowRadius: 32,
            shadowOffset: { width: 0, height: 24 },
            elevation: 16,
            opacity: enter,
            transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: narrow ? 56 : 64, paddingVertical: 12, paddingHorizontal: narrow ? 16 : 20, borderBottomWidth: 1, borderBottomColor: colors.border }}>
            {header.leading}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text accessibilityRole="header" numberOfLines={1} style={{ fontSize: ui(16), lineHeight: 24, fontWeight: "600", color: colors.foreground }}>
                {header.title}
              </Text>
              {header.subtitle ? (
                <Text numberOfLines={1} style={{ fontSize: ui(12), lineHeight: 16, color: colors.foregroundMuted }}>
                  {header.subtitle}
                </Text>
              ) : null}
            </View>
            {header.hideClose ? null : <SheetIconButton colors={colors} icon="X" label={t("common.close")} onPress={() => void requestClose()} testID="wide-sheet-close" />}
          </View>
          <View style={{ flex: 1, minHeight: 0 }}>{children(frame)}</View>
          {footerNode ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 12, paddingHorizontal: narrow ? 16 : 20, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface0 }}>
              {footerNode}
            </View>
          ) : null}
        </Animated.View>
      ) : null}
    </View>
  );
}

/** 浮层标题栏里的 32×32 图标按钮（关闭、返回）。 */
export function SheetIconButton({ colors, icon, label, onPress, testID }: { colors: Colors; icon: string; label: string; onPress(): void; testID?: string }) {
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => ({ width: 32, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: hovered || pressed ? colors.surface2 : "transparent" })}
    >
      <Icon name={icon} size={18} color={hovered ? colors.foreground : colors.foregroundMuted} />
    </Pressable>
  );
}
