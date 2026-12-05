import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import type { Bot } from "../../shared/bot";
import type { GroupThreadStatus } from "../../shared/group-room";
import { Avatar } from "../Avatar";
import { isReducedMotion } from "../chat/ScrollToBottomButton";
import { useI18n } from "../i18n";
import { nativeTokens, withAlpha } from "../native";
import { ui } from "../typography";
import { measureAnchor } from "../ui/Menu";
import { DelegationPill } from "./MessageExtras";
import { delegationModel, delegationPlacement, type DelegationEntry } from "./delegation-model";

type Colors = PluginTheme["colors"];
type Node = { contains?(target: unknown): boolean; focus?(): void; querySelectorAll?(selector: string): ArrayLike<Node> };
type WebEvent = { key?: string; target?: unknown; relatedTarget?: unknown; preventDefault?(): void; stopPropagation?(): void };
const web = globalThis as unknown as {
  addEventListener?(name: string, handler: (event: WebEvent) => void, capture?: boolean): void;
  removeEventListener?(name: string, handler: (event: WebEvent) => void, capture?: boolean): void;
  matchMedia?(query: string): { matches: boolean };
};
type LayerApi = { root: RefObject<View | null>; claim(owner: string, close: () => void): void; publish(owner: string, node: ReactNode): void; remove(owner: string): void; reposition: RefObject<(() => void) | null> };
const Layer = createContext<LayerApi | null>(null);

// 浮层与 ScrollView 同级，避免消息裁切；内容和动效仍由原委派组件持有。
export function DelegationOverlayHost({ children, reposition }: { children: ReactNode; reposition: RefObject<(() => void) | null> }) {
  const root = useRef<View>(null);
  const [overlays, setOverlays] = useState<ReadonlyMap<string, ReactNode>>(() => new Map());
  const active = useRef<{ owner: string; close: () => void } | null>(null);
  const api = useMemo<LayerApi>(() => ({ root, reposition,
    claim: (owner, close) => { if (active.current?.owner !== owner) active.current?.close(); active.current = { owner, close }; },
    publish: (owner, node) => setOverlays((current) => new Map(current).set(owner, node)),
    remove: (owner) => { if (active.current?.owner === owner) active.current = null; setOverlays((current) => { if (!current.has(owner)) return current; const next = new Map(current); next.delete(owner); return next; }); },
  }), [reposition]);
  return <Layer.Provider value={api}><View ref={root} collapsable={false} onLayout={() => reposition.current?.()} style={{ flex: 1, minHeight: 0 }}>
    {children}
    {overlays.size ? <View pointerEvents="box-none" style={{ position: "absolute", inset: 0, zIndex: 1000 }}>{Array.from(overlays, ([key, node]) => <View key={key} pointerEvents="box-none" style={{ position: "absolute", inset: 0 }}>{node}</View>)}</View> : null}
  </View></Layer.Provider>;
}

function statusColor(colors: Colors, status?: GroupThreadStatus) {
  const tokens = nativeTokens(colors);
  return status === "error" ? tokens.statusTextDanger : status === "permission" ? tokens.statusTextWarning : status === "running" ? tokens.statusTextRunning : status === "finished" ? tokens.statusTextSuccess : tokens.statusTextCanceled;
}

export function DelegationBatch({ colors, entries, botsById, onOpenAgentSession }: {
  colors: Colors; entries: readonly DelegationEntry[]; botsById: ReadonlyMap<string, Bot>; onOpenAgentSession?(botId: string, agentId: string): void;
}) {
  const { t } = useI18n();
  const tokens = nativeTokens(colors);
  const host = useContext(Layer);
  const zone = useRef<View>(null);
  const anchor = useRef<View>(null);
  const panel = useRef<View>(null);
  const summary = useRef<View>(null);
  const owner = entries[0]?.key ?? "empty";
  const model = useMemo(() => delegationModel(entries), [entries]);
  const { width: windowWidth } = useWindowDimensions();
  const [width, setWidth] = useState(640);
  const compact = width < 460;
  const touch = Platform.OS !== "web" || windowWidth <= 560 || !!web.matchMedia?.("(hover: none)").matches;
  const [mounted, setMounted] = useState(false);
  const [opened, setOpened] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [placement, setPlacement] = useState<ReturnType<typeof delegationPlacement> | null>(null);
  const progress = useRef<Animated.Value | null>(null);
  if (!progress.current) progress.current = new Animated.Value(0);
  const value = progress.current;
  const intent = useRef(false);
  const pin = useRef(false);
  const suppressed = useRef(false);
  const keyboard = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animation = useRef<Animated.CompositeAnimation | null>(null);
  const afterClose = useRef<(() => void) | null>(null);
  const alive = useRef(true);
  const [nativeReduced, setNativeReduced] = useState(false);
  const reduced = Platform.OS === "web" ? isReducedMotion() : nativeReduced;
  useEffect(() => {
    if (Platform.OS === "web") return;
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => { if (live) setNativeReduced(enabled); });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setNativeReduced);
    return () => { live = false; subscription.remove(); };
  }, []);
  const clearTimer = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = null; }, []);
  const measure = useCallback(() => {
    if (!host) return;
    void Promise.all([measureAnchor(host.root), measureAnchor(anchor), measureAnchor(zone)]).then(([root, rect, area]) => {
      if (!alive.current || !root || !rect) return;
      if (rect.y + rect.height < root.y || (area?.y ?? rect.y) > root.y + root.height) {
        intent.current = false; pin.current = false; setPinned(false); setOpened(false);
        return;
      }
      setPlacement(delegationPlacement(root, rect, entries.length, area?.y));
    });
  }, [host, entries.length]);
  const open = useCallback(() => {
    clearTimer();
    if (model.tier !== "collapsed" || !host) return;
    host.claim(owner, () => { clearTimer(); intent.current = false; pin.current = false; setPinned(false); setOpened(false); });
    suppressed.current = false;
    intent.current = true;
    afterClose.current = null;
    measure();
    setMounted(true);
    setOpened(true);
  }, [clearTimer, host, measure, model.tier, owner]);
  const close = useCallback((done?: () => void, suppress = true) => {
    clearTimer();
    suppressed.current = suppress;
    intent.current = false;
    pin.current = false;
    setPinned(false);
    afterClose.current = done ?? null;
    setOpened(false);
  }, [clearTimer]);
  const enter = () => {
    clearTimer();
    if (touch || suppressed.current) return;
    // 收起中反向展开无需再等意图时间，Animated 从当前值继续。
    if (mounted) open(); else timer.current = setTimeout(open, 150);
  };
  const leave = () => {
    clearTimer();
    suppressed.current = false;
    if (!pin.current) timer.current = setTimeout(() => close(undefined, false), 300);
  };
  const toggle = () => {
    if (pin.current) close(); else { open(); pin.current = true; setPinned(true); }
  };
  useEffect(() => {
    if (!mounted || !placement) return;
    animation.current?.stop();
    const next = Animated.timing(value, { toValue: opened ? 1 : 0, duration: reduced ? 120 : 200,
      easing: opened ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic), useNativeDriver: Platform.OS !== "web" });
    animation.current = next;
    next.start(({ finished }) => {
      if (finished && !intent.current) { setMounted(false); setPlacement(null); const done = afterClose.current; afterClose.current = null; done?.(); }
    });
    return () => next.stop();
  }, [opened, mounted, !!placement, reduced, value]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; clearTimer(); animation.current?.stop(); host?.remove(owner); };
  }, [clearTimer, host, owner]);
  useEffect(() => {
    if (!mounted || !host) return;
    host.reposition.current = measure;
    const onScroll = (event: WebEvent) => { if (!(panel.current as unknown as Node)?.contains?.(event.target)) measure(); };
    web.addEventListener?.("scroll", onScroll, true);
    web.addEventListener?.("resize", measure);
    return () => { if (host.reposition.current === measure) host.reposition.current = null; web.removeEventListener?.("scroll", onScroll, true); web.removeEventListener?.("resize", measure); };
  }, [mounted, host, measure]);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onPointer = (event: WebEvent) => {
      keyboard.current = false;
      if ((intent.current || timer.current) && !(zone.current as unknown as Node)?.contains?.(event.target) && !(panel.current as unknown as Node)?.contains?.(event.target)) close(undefined, false);
    };
    const onKey = (event: WebEvent) => {
      if (event.key === "Tab") { keyboard.current = true; suppressed.current = false; }
      if (mounted && event.key === "Escape") { event.stopPropagation?.(); close(); keyboard.current = false; (summary.current as unknown as Node)?.focus?.(); }
      if (mounted && (event.key === "ArrowDown" || event.key === "ArrowUp") && ((zone.current as unknown as Node)?.contains?.(event.target) || (panel.current as unknown as Node)?.contains?.(event.target))) {
        const rows = Array.from((panel.current as unknown as Node)?.querySelectorAll?.('[role="button"]') ?? []);
        const index = rows.indexOf(event.target as Node);
        const next = event.key === "ArrowDown" ? Math.min(rows.length - 1, index + 1) : Math.max(0, index < 0 ? rows.length - 1 : index - 1);
        event.preventDefault?.(); rows[next]?.focus?.();
      }
    };
    web.addEventListener?.("pointerdown", onPointer, true); web.addEventListener?.("keydown", onKey, true);
    return () => { web.removeEventListener?.("pointerdown", onPointer, true); web.removeEventListener?.("keydown", onKey, true); };
  }, [mounted, close]);
  const row = (entry: DelegationEntry, timed = false) => {
    const thread = entry.thread;
    if (!thread) return <View key={entry.key} accessibilityLabel={t("group.delegation.loading")} style={{ height: model.tier === "single" ? 32 : 36, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 8, opacity: 0.4 }}>
      <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: colors.foregroundMuted }} /><View style={{ width: 72, height: 5, borderRadius: 3, backgroundColor: colors.foregroundMuted }} />
    </View>;
    const bot = botsById.get(thread.targetBotId);
    const color = statusColor(colors, thread.status);
    const attention = thread.status === "permission" || thread.status === "error";
    const label = thread.status === "permission" ? t("group.delegation.approve") : thread.status === "error" ? t("group.delegation.reason") : t(thread.status === "running" ? "group.thread.statusRunning" : thread.status === "canceled" ? "group.thread.statusCanceled" : "group.thread.statusFinished");
    const date = new Date(entry.createdAt ?? thread.createdAt);
    const clock = Number.isNaN(date.getTime()) ? "--:--" : `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    return <Pressable key={entry.key} accessibilityRole="button" accessibilityLabel={`${timed ? `${clock} · ` : ""}${bot?.name ?? t("group.deletedBot")} · ${thread.title} · ${label}`} disabled={!onOpenAgentSession}
      onPress={() => { const jump = () => onOpenAgentSession?.(thread.targetBotId, thread.agentId); if (mounted) close(jump); else { close(); jump(); } }}
      style={({ pressed }) => ({ height: 36, width: "100%", minWidth: 0, paddingHorizontal: compact ? 8 : 12, flexDirection: "row", alignItems: "center", gap: compact ? 5 : 8, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: pressed ? colors.surface2 : attention ? withAlpha(color, tokens.dark ? 0.13 : 0.09) : "transparent" })}>
      {timed ? <Text style={{ width: compact ? 30 : 34, flexShrink: 0, fontSize: ui(10), color: colors.foregroundMuted }}>{clock}</Text> : null}
      {thread.status === "running" ? <ActivityIndicator size="small" animating={!reduced} color={color} style={{ width: 12, height: 12, transform: [{ scale: 0.6 }] }} /> : <Icon name={thread.status === "error" ? "CircleAlert" : thread.status === "permission" ? "ShieldCheck" : thread.status === "canceled" ? "CircleSlash" : "CircleCheck"} size={12} color={color} />}
      {bot ? <Avatar avatar={bot.avatar} size={18} dark={tokens.dark} /> : <Icon name="Bot" size={18} color={colors.foregroundMuted} />}
      <Text numberOfLines={1} style={{ width: compact ? 54 : 92, flexShrink: 0, fontSize: ui(12), color: colors.foreground }}>{bot?.name ?? t("group.deletedBot")}</Text>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: ui(12), color: colors.foregroundMuted }}>{thread.title}</Text>
      <Text numberOfLines={1} style={{ width: compact ? 48 : 64, textAlign: "right", flexShrink: 0, fontSize: ui(11), color }}>{label}</Text>
      {!compact ? <Icon name="ExternalLink" size={12} color={colors.foregroundMuted} /> : null}
    </Pressable>;
  };
  const focusProps = Platform.OS === "web" ? {
    onFocus: (event: WebEvent) => {
      if (keyboard.current && !(zone.current as unknown as Node)?.contains?.(event.relatedTarget) && !(panel.current as unknown as Node)?.contains?.(event.relatedTarget)) {
        clearTimer();
        suppressed.current = false;
        timer.current = setTimeout(open, 150);
      }
    },
    onBlur: (event: WebEvent) => { if (!(zone.current as unknown as Node)?.contains?.(event.relatedTarget) && !(panel.current as unknown as Node)?.contains?.(event.relatedTarget)) leave(); },
    onMouseEnter: enter, onMouseLeave: leave,
  } : {};
  const title = t(model.parallel ? "group.delegation.parallelLabel" : "group.delegation.batchLabel", { count: entries.length });
  const counts = model.counts.map(({ status, count }) => t(`group.delegation.count.${status}`, { count })).join(" · ");
  const people = [...new Set(model.chronological.flatMap(({ thread }) => thread ? [thread.targetBotId] : []))];
  useEffect(() => {
    if (!host) return;
    if (!mounted || !placement) { host.remove(owner); return; }
    host.publish(owner, <>
      {Platform.OS !== "web" ? <Pressable accessibilityLabel={t("group.delegation.close")} onPress={() => close()} style={{ position: "absolute", inset: 0 }} /> : null}
      <Animated.View ref={panel} {...focusProps} accessibilityLabel={t("group.delegation.all", { count: entries.length })}
        {...({ dataSet: { delegationOverlay: owner, direction: placement.up ? "up" : "down", phase: opened ? "opening" : "closing" } } as object)}
        style={{ position: "absolute", top: placement.top, left: placement.left, width: placement.width, height: placement.height, opacity: value,
          transform: reduced ? [] : [{ translateY: value.interpolate({ inputRange: [0, 1], outputRange: [placement.up ? 6 : -6, 0] }) }, { scaleY: value.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] }) }],
          backgroundColor: colors.surface1, borderColor: colors.border, borderWidth: 1, borderRadius: 12, overflow: "hidden", shadowColor: tokens.dark ? colors.surface0 : colors.foreground, shadowOpacity: tokens.dark ? 0.25 : 0.1, shadowOffset: { width: 0, height: 4 }, shadowRadius: 12, elevation: 8 }}>
        <View style={{ height: 28, justifyContent: "center", paddingHorizontal: 12 }}><Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>{t("group.delegation.all", { count: entries.length })}</Text></View>
        <ScrollView style={{ flex: 1, minHeight: 0, ...(Platform.OS === "web" ? { overscrollBehavior: "contain" } : {}) }} keyboardShouldPersistTaps="always">{model.chronological.map((entry) => row(entry, true))}</ScrollView>
        <Pressable accessibilityRole="button" onPress={toggle} style={{ height: 32, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", borderTopWidth: 1, borderTopColor: colors.border }}>
          <Text numberOfLines={1} style={{ flex: 1, fontSize: ui(11), color: colors.foregroundMuted }}>{t(pinned ? "group.delegation.unpinHint" : "group.delegation.pinHint")}</Text>
          <Text style={{ fontSize: ui(10), color: colors.foregroundMuted }}>{t("group.delegation.escape")}</Text>
        </Pressable>
      </Animated.View>
    </>);
  });
  // 发布的是独立根层的元素，只有内容或状态变化时才更新；根层不反向改变委派组件。
  if (!entries.length) return null;
  if (model.tier === "single") return <View style={{ maxWidth: 640, alignSelf: "flex-start" }}>{entries[0]?.thread ? <DelegationPill colors={colors} thread={entries[0].thread} bot={botsById.get(entries[0].thread.targetBotId)} onOpenAgentSession={onOpenAgentSession} /> : row(entries[0]!)}</View>;
  return <View ref={zone} collapsable={false} {...focusProps} onLayout={(event) => { setWidth(event.nativeEvent.layout.width); if (mounted) measure(); }}
    {...({ dataSet: { delegationBatch: owner } } as object)} style={{ width: "100%", maxWidth: 640, minWidth: 0, borderWidth: 1, borderColor: colors.border, borderRadius: 12, overflow: "hidden", backgroundColor: colors.surface1 }}>
    <Pressable ref={summary} accessibilityRole="button" accessibilityLabel={`${title} · ${counts}`} accessibilityState={{ expanded: opened }} disabled={model.tier !== "collapsed"} onPress={toggle}
      style={({ pressed }) => ({ minHeight: 40, paddingHorizontal: compact ? 8 : 12, paddingVertical: 7, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, backgroundColor: pressed ? colors.surface2 : "transparent" })}>
      <Text style={{ fontSize: ui(12), fontWeight: "500", color: colors.foreground }}>{title}</Text>
      {!compact && model.tier === "collapsed" ? <View style={{ flex: 1, minWidth: 30, maxWidth: 100, height: 5, flexDirection: "row", gap: 2 }}>{model.chronological.map(({ key, thread }) => <View key={key} style={{ flex: 1, borderRadius: 2, backgroundColor: statusColor(colors, thread?.status), opacity: thread?.status === "finished" ? 0.55 : 1 }} />)}</View> : null}
      <Text style={{ fontSize: ui(11), color: colors.foregroundMuted, flexShrink: 1 }}>{model.counts.map(({ status, count }, index) => <Text key={status} style={{ color: statusColor(colors, status) }}>{index ? " · " : ""}{t(`group.delegation.count.${status}`, { count })}</Text>)}</Text>
      {!compact && model.tier === "collapsed" ? <View style={{ flexDirection: "row", alignItems: "center", marginLeft: "auto" }}>{people.slice(0, 4).map((id) => { const bot = botsById.get(id); return bot ? <View key={id} style={{ marginLeft: -3 }}><Avatar avatar={bot.avatar} size={20} dark={tokens.dark} /></View> : null; })}{people.length > 4 ? <Text style={{ fontSize: ui(10), color: colors.foregroundMuted }}>+{people.length - 4}</Text> : null}</View> : null}
      {pinned ? <Icon name="Pin" size={12} color={colors.foregroundMuted} /> : null}
    </Pressable>
    {(model.tier === "full" ? model.sorted : model.active).map((entry) => row(entry))}
    {model.tier === "collapsed" ? <View ref={anchor} collapsable={false}><Pressable accessibilityRole="button" accessibilityState={{ expanded: opened }} onPress={toggle} style={{ height: 32, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 6, borderTopWidth: 1, borderTopColor: colors.border }}>
      <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted, flex: 1 }}>{model.settled ? t("group.delegation.settled", { count: model.settled }) : t("group.delegation.all", { count: entries.length })}</Text><Icon name={opened ? "ChevronUp" : "ChevronDown"} size={12} color={colors.foregroundMuted} />
    </Pressable></View> : null}
  </View>;
}
