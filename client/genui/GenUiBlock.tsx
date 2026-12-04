import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../i18n";
import { errorText, MONO_FONT, MONO_PROPS } from "../native";
import { code as codeSize, ui } from "../typography";
import { RenderNodes } from "./client/render";
import { clearQueue, endQueueSend, queueOf, removeQueuedEntries, setQueued, tryBeginQueueSend, useReplyQueue } from "./client/reply-queue";
import { UiRuntimeContext, type ImageUrl, type UiRuntime } from "./client/runtime";
import { readStorage, writeStorage } from "./client/web";
import { collectHostDependentReasons, collectRpcComponents, executeGenUiSend, inspectGenUiSpec, isInlineSafeImageUri, runGenUiActions } from "./inspect";
import { evaluate, formatDiagnostics, initialState, type Program } from "./shared/core";
import type { Action, Diagnostic, Value } from "./shared/core/types";

type Colors = PluginTheme["colors"];

export interface MountAppIframeOptions {
  html: string;
  colors: Colors;
  height: number;
  onHeight(height: number): void;
  onError(message: string): void;
}

export interface GenUiBlockProps {
  colors: Colors;
  language: "ui" | "app";
  code: string;
  /** 围栏本身是否已闭合。 */
  complete: boolean;
  /** 所属助手消息是否已完成流式输出（用于区分流中未闭合与终态未闭合）。 */
  messageComplete?: boolean;
  stateKey: string;
  /** 宿主标识，用于按 host + agent 隔离 GenUI 队列、组件状态与表单提交记录。 */
  hostKey?: string;
  /** 群成员的稳定回复队列标识，不随主线 Agent 换模而变化。 */
  replyQueueKey?: string;
  agentId: string | null;
  compact: boolean;
  platform: "ios" | "android" | "web";
  onSend?(text: string): Promise<void>;
  onQueue?(text: string): void;
  onOpenInPaseo?(): void;
  canRenderAppIframe?: boolean;
  mountAppIframe?: (hostRef: unknown, options: MountAppIframeOptions) => () => void;
}

function readStoredValues(storageKey: string): Record<string, Value> {
  const raw = readStorage(storageKey);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, Value>;
  } catch {
    return {};
  }
}

function readStoredAnswer(answerKey: string): string | null {
  const raw = readStorage(answerKey);
  return raw && raw.trim() ? raw : null;
}

/** 通用源码折叠区与原生视图跳转底栏。 */
function DegradedCard({
  colors,
  title,
  message,
  detail,
  source,
  onOpenInPaseo,
  isError = false,
}: {
  colors: Colors;
  title: string;
  message: string;
  detail?: string | null;
  source: string;
  onOpenInPaseo?(): void;
  isError?: boolean;
}) {
  const { t } = useI18n();
  const [showSource, setShowSource] = useState(false);

  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: isError ? colors.statusDanger : colors.border,
        backgroundColor: colors.surface1,
        padding: 12,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name={isError ? "TriangleAlert" : "Blocks"} size={14} color={isError ? colors.statusDanger : colors.foregroundMuted} />
        <Text style={{ color: colors.foreground, fontSize: ui(13), fontWeight: "600", flex: 1 }}>
          {title}
        </Text>
      </View>
      <Text style={{ color: colors.foregroundMuted, fontSize: ui(12.5), lineHeight: 18 }}>
        {message}
      </Text>
      {detail ? (
        <Text selectable {...MONO_PROPS} style={{ color: isError ? colors.statusDanger : colors.foregroundMuted, fontSize: codeSize() - 1, fontFamily: MONO_FONT }}>
          {detail}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {onOpenInPaseo ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("genui.openInNative")}
            onPress={onOpenInPaseo}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: colors.accent,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Icon name="ExternalLink" size={13} color={colors.accentForeground} />
            <Text style={{ color: colors.accentForeground, fontSize: ui(12), fontWeight: "600" }}>
              {t("genui.openInNative")}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showSource }}
          onPress={() => setShowSource((v) => !v)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: pressed ? colors.surface2 : "transparent",
          })}
        >
          <Icon name={showSource ? "ChevronUp" : "Code"} size={13} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>
            {showSource ? t("genui.hideSource") : t("genui.showSource")}
          </Text>
        </Pressable>
      </View>
      {showSource ? (
        <ScrollView
          style={{
            maxHeight: 260,
            borderRadius: 6,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
            backgroundColor: colors.surface2,
          }}
          contentContainerStyle={{ padding: 10 }}
          nestedScrollEnabled
        >
          <Text selectable {...MONO_PROPS} style={{ color: colors.foreground, fontSize: codeSize() - 1, lineHeight: 18, fontFamily: MONO_FONT }}>
            {source}
          </Text>
        </ScrollView>
      ) : null}
    </View>
  );
}

function SourceBar({
  colors,
  source,
  diagnostics,
  requiresNativeView,
  rpcLabel,
  onOpenInPaseo,
}: {
  colors: Colors;
  source: string;
  diagnostics: readonly Diagnostic[];
  requiresNativeView?: boolean;
  rpcLabel?: string;
  onOpenInPaseo?(): void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  return (
    <View style={{ gap: 6, marginTop: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((v) => !v)}
          style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 2 }}
        >
          <Icon name={open ? "ChevronUp" : "Code"} size={12} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foregroundMuted, fontSize: ui(11.5) }}>
            {open ? t("genui.hideSource") : t("genui.showSource")}
          </Text>
        </Pressable>
        {requiresNativeView && onOpenInPaseo ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("genui.openInNative")}
            onPress={onOpenInPaseo}
            style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 2 }}
          >
            <Icon name="ExternalLink" size={12} color={colors.accent} />
            <Text style={{ color: colors.accent, fontSize: ui(11.5), fontWeight: "500" }}>
              {t("genui.openInNative")}{rpcLabel ? ` (${rpcLabel})` : ""}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <View
          style={{
            borderRadius: 8,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
            backgroundColor: colors.surface2,
            padding: 10,
            gap: 8,
          }}
        >
          {diagnostics.length > 0 ? (
            <Text selectable {...MONO_PROPS} style={{ color: colors.statusWarning, fontSize: codeSize() - 1, fontFamily: MONO_FONT }}>
              {formatDiagnostics(diagnostics)}
            </Text>
          ) : null}
          <ScrollView style={{ maxHeight: 240 }} nestedScrollEnabled>
            <Text selectable {...MONO_PROPS} style={{ color: colors.foreground, fontSize: codeSize() - 1, lineHeight: 18, fontFamily: MONO_FONT }}>
              {source}
            </Text>
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

/** 渲染 ```app 断网沙箱 iframe（仅受支持的宿主）或源码降级卡片（移动端 / 不保证导航约束的浏览器 / 终态未闭合）。 */
function AppSandboxView({
  colors,
  html,
  complete,
  messageComplete = true,
  platform,
  canRenderAppIframe,
  mountAppIframe,
  onOpenInPaseo,
}: {
  colors: Colors;
  html: string;
  complete: boolean;
  messageComplete?: boolean;
  platform: "ios" | "android" | "web";
  canRenderAppIframe?: boolean;
  mountAppIframe?: (hostRef: unknown, options: MountAppIframeOptions) => () => void;
  onOpenInPaseo?(): void;
}) {
  const { t } = useI18n();
  const hostRef = useRef<View | null>(null);
  const [height, setHeight] = useState(260);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const webReady = platform === "web" && Boolean(canRenderAppIframe) && Boolean(mountAppIframe);

  useEffect(() => {
    setRuntimeError(null);
    if (!complete || !webReady || !mountAppIframe) return;
    return mountAppIframe(hostRef.current, {
      html,
      colors,
      height,
      onHeight: (next) => setHeight(next),
      onError: (message) => setRuntimeError(message),
    });
  }, [complete, html, colors, webReady, mountAppIframe]);

  if (!complete && messageComplete) {
    return (
      <DegradedCard
        colors={colors}
        title={t("genui.appTitle")}
        message={t("genui.unclosedBlock")}
        source={html}
        onOpenInPaseo={onOpenInPaseo}
      />
    );
  }

  if (!complete) {
    return (
      <View
        style={{
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          padding: 12,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        }}
      >
        <Icon name="AppWindow" size={14} color={colors.foregroundMuted} />
        <Text style={{ color: colors.foregroundMuted, fontSize: ui(12.5) }}>{t("genui.streaming")}</Text>
      </View>
    );
  }

  if (!webReady) {
    return (
      <DegradedCard
        colors={colors}
        title={t("genui.appTitle")}
        message={t("genui.appMobileFallback")}
        source={html}
        onOpenInPaseo={onOpenInPaseo}
      />
    );
  }

  return (
    <View style={{ gap: 6 }}>
      <View
        style={{
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          overflow: "hidden",
        }}
      >
        <View ref={hostRef} collapsable={false} style={{ width: "100%", minHeight: height }} />
      </View>
      {runtimeError ? (
        <Text style={{ color: colors.statusDanger, fontSize: ui(12) }}>{runtimeError}</Text>
      ) : null}
      <SourceBar colors={colors} source={html} diagnostics={[]} onOpenInPaseo={onOpenInPaseo} />
    </View>
  );
}

/** 渲染 ```ui 声明式交互界面（纯前端 Apache-2.0 编译与求值引擎）。 */
function UiSpecView({
  colors,
  code,
  complete,
  messageComplete = true,
  stateKey,
  hostKey,
  replyQueueKey,
  agentId,
  compact,
  platform,
  onSend,
  onQueue,
  onOpenInPaseo,
}: {
  colors: Colors;
  code: string;
  complete: boolean;
  messageComplete?: boolean;
  stateKey: string;
  hostKey?: string;
  replyQueueKey?: string;
  agentId: string | null;
  compact: boolean;
  platform: "ios" | "android" | "web";
  onSend?(text: string): Promise<void>;
  onQueue?(text: string): void;
  onOpenInPaseo?(): void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const theme = useMemo<PluginTheme>(() => ({ colors }), [colors]);
  const scopePrefix = hostKey ? `${hostKey}:` : "";
  const scopedBlockKey = `${scopePrefix}${stateKey}`;
  const storageKey = `paseo-bots:genui:v1:${scopedBlockKey}`;
  const answerKey = `paseo-bots:genui:answer:v1:${scopedBlockKey}`;
  const queueScopeKey = replyQueueKey ?? (agentId ? `${hostKey ?? "local"}:${agentId}` : null);
  const lastGoodRef = useRef<Program | null>(null);

  // 终态但围栏未闭合：不再用流式补全渲染可能截断的交互按钮，直接降级展示源码与原生跳转。
  const terminalUnclosed = !complete && messageComplete;
  const inspection = useMemo(
    () => (terminalUnclosed ? null : inspectGenUiSpec(code, complete)),
    [code, complete, terminalUnclosed],
  );
  const activeProgram = terminalUnclosed
    ? null
    : (inspection?.program ?? (!complete && !messageComplete ? lastGoodRef.current : null));
  useEffect(() => {
    if (inspection?.program) lastGoodRef.current = inspection.program;
  }, [inspection?.program]);

  const [stored, setStored] = useState<Record<string, Value>>(() => readStoredValues(storageKey));
  useEffect(() => {
    setStored(readStoredValues(storageKey));
  }, [storageKey]);

  const [answer, setAnswer] = useState<string | null>(() => readStoredAnswer(answerKey));
  useEffect(() => {
    setAnswer(readStoredAnswer(answerKey));
  }, [answerKey]);

  const [sendingQueued, setSendingQueued] = useState(false);
  const queue = useReplyQueue(queueScopeKey);

  const emptyData = useMemo(() => new Map(), []);
  const state = useMemo(() => {
    if (!activeProgram) return {};
    const defaults = initialState(activeProgram, emptyData);
    return { ...defaults, ...stored };
  }, [activeProgram, emptyData, stored]);

  const evaluated = useMemo(() => {
    if (!activeProgram) return null;
    try {
      return evaluate(activeProgram, state, emptyData);
    } catch (error) {
      return {
        roots: [],
        diagnostics: [
          {
            severity: "error" as const,
            line: 1,
            column: 1,
            message: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
  }, [activeProgram, state, emptyData]);

  // 基于当前实际求值出的渲染树动态判定宿主 RPC/代理依赖（覆盖交互后才显现的节点）。
  const activeRpcComponents = useMemo(
    () => (evaluated ? collectRpcComponents(evaluated.roots) : []),
    [evaluated],
  );
  const activeHostReasons = useMemo(
    () => (evaluated ? collectHostDependentReasons(evaluated.roots) : []),
    [evaluated],
  );

  const setValue = useCallback(
    (name: string, value: Value) => {
      setStored((prev) => {
        const next = { ...prev, [name]: value };
        try {
          writeStorage(storageKey, JSON.stringify(next));
        } catch {
          // 忽略配额或序列化异常，保留内存态
        }
        return next;
      });
    },
    [storageKey],
  );

  const setQueuedForBlock = useCallback(
    (id: string, text: string | null) => {
      // 流式未闭合期间严禁任何控件（含 Other -> Add to reply）写入共享回复队列。
      if (!complete || !queueScopeKey) return;
      setQueued(queueScopeKey, `${scopedBlockKey}:${id}`, text);
    },
    [complete, queueScopeKey, scopedBlockKey],
  );

  const queuedForBlock = useCallback(
    (id: string) => {
      if (!queueScopeKey) return null;
      const target = `${scopedBlockKey}:${id}`;
      return queueOf(queueScopeKey).find((item) => item.id === target)?.text ?? null;
    },
    [queueScopeKey, scopedBlockKey, queue],
  );

  const persistAnswer = useCallback(
    (value: string) => {
      setAnswer(value);
      try {
        writeStorage(answerKey, value);
      } catch {
        // 忽略配额异常
      }
    },
    [answerKey],
  );

  const sendLock = useMemo(
    () =>
      queueScopeKey
        ? { acquire: () => tryBeginQueueSend(queueScopeKey), release: () => endQueueSend(queueScopeKey) }
        : { acquire: () => true, release: () => {} },
    [queueScopeKey],
  );

  const run = useCallback(
    async (actions: readonly Action[]) => {
      try {
        await runGenUiActions({
          complete,
          actions,
          setValue,
          copy: async (text) => {
            await copyText(text);
            toast.show(t("common.copied"), { variant: "success" });
          },
          openUrl: async (url) => {
            await openExternalUrl(url);
          },
          toggleOrEnsureQueue: async (text, keepWhenPresent) => {
            if (queueScopeKey) {
              const entryId = `queue:${text}`;
              const already = queueOf(queueScopeKey).some((item) => item.id === `${scopedBlockKey}:${entryId}`);
              setQueuedForBlock(entryId, already && !keepWhenPresent ? null : text);
            } else if (onQueue) {
              onQueue(text);
              toast.show(t("common.done"), { variant: "info" });
            } else {
              await copyText(text);
              toast.show(t("common.copied"), { variant: "success" });
            }
          },
          readLiveQueue: () => (queueScopeKey ? queueOf(queueScopeKey) : []),
          onSend,
          lock: sendLock,
          onDelivered: (deliveredAnswer, deliveredSnapshot) => {
            persistAnswer(deliveredAnswer);
            if (queueScopeKey) removeQueuedEntries(queueScopeKey, deliveredSnapshot);
          },
        });
      } catch (error) {
        toast.error(t("genui.sendFailed", { error: errorText(error) }));
      }
    },
    [complete, onQueue, onSend, persistAnswer, queueScopeKey, scopedBlockKey, sendLock, setQueuedForBlock, setValue, t, toast],
  );

  const sendReplacingQueued = useCallback(
    async (id: string, text: string): Promise<boolean> => {
      if (!complete) return false;
      try {
        return await executeGenUiSend({
          text,
          readLiveQueue: () => (queueScopeKey ? queueOf(queueScopeKey) : []),
          excludeQueueEntryId: queueScopeKey ? `${scopedBlockKey}:${id}` : undefined,
          onSend,
          lock: sendLock,
          onDelivered: (deliveredAnswer, deliveredSnapshot) => {
            persistAnswer(deliveredAnswer);
            if (queueScopeKey) removeQueuedEntries(queueScopeKey, deliveredSnapshot);
          },
        });
      } catch (error) {
        toast.error(t("genui.sendFailed", { error: errorText(error) }));
        return false;
      }
    },
    [complete, onSend, persistAnswer, queueScopeKey, scopedBlockKey, sendLock, t, toast],
  );

  const sendQueuedOnly = useCallback(async () => {
    if (!complete || !queueScopeKey || sendingQueued) return;
    setSendingQueued(true);
    try {
      await executeGenUiSend({
        text: null,
        readLiveQueue: () => queueOf(queueScopeKey),
        onSend,
        lock: sendLock,
        onDelivered: (_deliveredAnswer, deliveredSnapshot) => {
          removeQueuedEntries(queueScopeKey, deliveredSnapshot);
        },
      });
    } catch (error) {
      toast.error(t("genui.sendFailed", { error: errorText(error) }));
    } finally {
      setSendingQueued(false);
    }
  }, [complete, onSend, queueScopeKey, sendLock, sendingQueued, t, toast]);

  // H9：禁止直接由设备发起未代理的远程 HTTP(S) 图片请求，仅允许内联 data:/blob: URI。
  const loadImage = useCallback(async (src: string): Promise<ImageUrl> => {
    if (isInlineSafeImageUri(src)) return { ok: true, url: src };
    return { ok: false, error: t("genui.degradedRpc") };
  }, [t]);

  const runtime = useMemo<UiRuntime>(
    () => ({
      setValue,
      run,
      openFile: null,
      loadImage,
      readText: null,
      loadAudio: null,
      playAudio: null,
      answer,
      queue,
      setQueued: setQueuedForBlock,
      queued: queuedForBlock,
      streaming: !complete,
      sendReplacingQueued,
      superseded: false,
      agentId,
      blockKey: scopedBlockKey,
      theme,
      compact,
      platform,
    }),
    [agentId, answer, compact, complete, loadImage, platform, queue, queuedForBlock, run, scopedBlockKey, sendReplacingQueued, setQueuedForBlock, setValue, theme],
  );
  if (terminalUnclosed) {
    return (
      <DegradedCard
        colors={colors}
        title={t("genui.title")}
        message={t("genui.unclosedBlock")}
        source={code}
        onOpenInPaseo={onOpenInPaseo}
      />
    );
  }

  // 流式未闭合且尚无首个可用 AST 时，展示柔和加载态不白屏、不报语法错
  if (!activeProgram && !complete && !messageComplete) {
    return (
      <View
        style={{
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          padding: 12,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        }}
      >
        <Icon name="Sparkles" size={14} color={colors.foregroundMuted} />
        <Text style={{ color: colors.foregroundMuted, fontSize: ui(12.5) }}>{t("genui.streaming")}</Text>
      </View>
    );
  }

  // 完整态编译失败：降级卡片 + 可展开源码 + 原生视图跳转
  if (!activeProgram || !inspection) {
    return (
      <DegradedCard
        colors={colors}
        title={t("genui.title")}
        message={t("genui.degradedError")}
        detail={inspection && inspection.diagnostics.length > 0 ? formatDiagnostics(inspection.diagnostics) : null}
        source={code}
        onOpenInPaseo={onOpenInPaseo}
        isError
      />
    );
  }

  // 依赖 Load() 数据 RPC 或整块均为服务端 RPC 组件时直接给出清晰降级卡片
  const allRootsRpc =
    Boolean(evaluated) &&
    evaluated!.roots.length > 0 &&
    activeRpcComponents.length > 0 &&
    evaluated!.roots.every((node) => activeRpcComponents.includes(node.type));

  if (inspection.loadPaths.length > 0 || allRootsRpc) {
    const missingItems = [
      ...activeRpcComponents,
      ...inspection.loadPaths.map((p) => `Load("${p}")`),
    ];
    return (
      <DegradedCard
        colors={colors}
        title={t("genui.title")}
        message={t("genui.degradedRpc")}
        detail={missingItems.length > 0 ? missingItems.join(", ") : null}
        source={code}
        onOpenInPaseo={onOpenInPaseo}
      />
    );
  }

  const allDiagnostics = [...inspection.diagnostics, ...(evaluated?.diagnostics ?? [])];
  if (!evaluated || (evaluated.roots.length === 0 && allDiagnostics.some((d) => d.severity === "error"))) {
    return (
      <DegradedCard
        colors={colors}
        title={t("genui.title")}
        message={t("genui.degradedError")}
        detail={allDiagnostics.length > 0 ? formatDiagnostics(allDiagnostics) : null}
        source={code}
        onOpenInPaseo={onOpenInPaseo}
        isError
      />
    );
  }

  const combinedReasons = [...new Set([...inspection.hostDependentReasons, ...activeHostReasons])];
  const needsNative = inspection.requiresNativeView || combinedReasons.length > 0;
  const blockQueuedCount = queue.filter((item) => item.id.startsWith(`${scopedBlockKey}:`)).length;

  return (
    <UiRuntimeContext.Provider value={runtime}>
      <View style={{ gap: 6, marginVertical: 4 }}>
        <RenderNodes nodes={evaluated.roots} isolate />
        {blockQueuedCount > 0 && queueScopeKey ? (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderRadius: 8,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: ui(12) }}>
              {t("genui.queuedCount", { count: queue.length })}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Pressable
                accessibilityRole="button"
                disabled={sendingQueued}
                onPress={() => clearQueue(queueScopeKey)}
                style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border }}
              >
                <Text style={{ color: colors.foregroundMuted, fontSize: ui(11.5) }}>{t("genui.clearQueued")}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={sendingQueued || !onSend}
                onPress={() => void sendQueuedOnly()}
                style={({ pressed }) => ({
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: colors.accent,
                  opacity: sendingQueued || !onSend ? 0.5 : pressed ? 0.85 : 1,
                })}
              >
                <Text style={{ color: colors.accentForeground, fontSize: ui(11.5), fontWeight: "600" }}>
                  {t("genui.sendQueued")}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        <SourceBar
          colors={colors}
          source={code}
          diagnostics={allDiagnostics}
          requiresNativeView={needsNative}
          rpcLabel={combinedReasons.join(", ")}
          onOpenInPaseo={onOpenInPaseo}
        />
      </View>
    </UiRuntimeContext.Provider>
  );
}

/** 统一渲染 Bots 会话中的 GenUI ```ui / ```app 块。 */
export const GenUiBlock = memo(function GenUiBlock(props: GenUiBlockProps) {
  if (props.language === "app") {
    return (
      <AppSandboxView
        colors={props.colors}
        html={props.code}
        complete={props.complete}
        messageComplete={props.messageComplete}
        platform={props.platform}
        canRenderAppIframe={props.canRenderAppIframe}
        mountAppIframe={props.mountAppIframe}
        onOpenInPaseo={props.onOpenInPaseo}
      />
    );
  }
  return (
    <UiSpecView
      colors={props.colors}
      code={props.code}
      complete={props.complete}
      messageComplete={props.messageComplete}
      stateKey={props.stateKey}
      hostKey={props.hostKey}
      replyQueueKey={props.replyQueueKey}
      agentId={props.agentId}
      compact={props.compact}
      platform={props.platform}
      onSend={props.onSend}
      onQueue={props.onQueue}
      onOpenInPaseo={props.onOpenInPaseo}
    />
  );
});
