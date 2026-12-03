import { collectLoads, compile, compileStreaming, evaluate, initialState, type Program } from "./shared/core";
import { readCompare } from "./shared/core/compare";
import type { Action, Diagnostic, UiNode, Value } from "./shared/core/types";
import { composeReply } from "./shared/logic/reply";
import { segmentMessage, type MessageSegment } from "./shared/segment";
/** 依赖官方 genui.* 服务端 RPC 的组件集合（无法在纯前端引擎中直接读取文件/Git/外网代理）。 */
export const RPC_ONLY_COMPONENTS: Readonly<Record<string, true>> = {
  Changes: true,
  Commits: true,
  PullRequest: true,
  Threads: true,
  Environments: true,
  ImageSearch: true,
  Map: true,
};

export type GenUiSegment = MessageSegment;

/** 按 ```ui / ```app 围栏切分助手消息，兼容流式未闭合围栏。 */
export function segmentGenUiMessage(text: string, phase: "streaming" | "complete"): GenUiSegment[] {
  return segmentMessage(text, phase);
}

/** 仅允许内联 data:/blob: 图片直接渲染；远程 HTTP(S) 与本机文件路径必须经原生代理降级。 */
export function isInlineSafeImageUri(src: string): boolean {
  return /^(data:|blob:)/i.test(src.trim());
}

/** 从求值后的 UiNode 树递归收集用到的服务端 RPC 组件名。 */
export function collectRpcComponents(roots: readonly UiNode[]): string[] {
  const found = new Set<string>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as Partial<UiNode>;
    if (node.kind === "node" && typeof node.type === "string") {
      if (RPC_ONLY_COMPONENTS[node.type]) found.add(node.type);
      if (node.props) {
        for (const prop of Object.values(node.props)) walk(prop);
      }
      return;
    }
    for (const entry of Object.values(value as Record<string, unknown>)) walk(entry);
  };
  walk(roots);
  return [...found];
}

/**
 * 从当前实际求值出的 UiNode 树收集所有依赖宿主原生 GenUI 能力的节点原因：
 * 包括 RPC 组件、所有组件（Image / Gallery / Compare / Hotspots / Entity / OptionCards 等）的远程/本机图片与音频。
 */
export function collectHostDependentReasons(roots: readonly UiNode[]): string[] {
  const found = new Set<string>();
  const checkImageSrc = (src: unknown, label: string) => {
    if (typeof src === "string" && src.trim() && !isInlineSafeImageUri(src)) {
      found.add(label);
    }
  };
  const walkValueForImages = (value: unknown, label: string) => {
    if (Array.isArray(value)) {
      for (const item of value) walkValueForImages(item, label);
      return;
    }
    if (!value || typeof value !== "object") return;
    const rec = value as Record<string, unknown>;
    if (rec.kind === "node") return;
    if (typeof rec.query === "string" && rec.query.trim()) found.add("ImageSearch");
    if (typeof rec.image === "string") checkImageSrc(rec.image, label);
    if (typeof rec.src === "string") checkImageSrc(rec.src, label);
    if (typeof rec.avatar === "string" && (/^(https?:\/\/|\/|~\/|\.\.?\/)/i.test(rec.avatar.trim()))) {
      checkImageSrc(rec.avatar, label);
    }
  };
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as Partial<UiNode>;
    if (node.kind === "node" && typeof node.type === "string") {
      if (RPC_ONLY_COMPONENTS[node.type]) found.add(node.type);
      const props = node.props ?? {};
      if (node.type === "Image") {
        checkImageSrc(props.src, "Image");
      } else if (node.type === "Hotspots" || node.type === "Entity") {
        checkImageSrc(props.image, node.type);
      } else if (node.type === "Gallery" && Array.isArray(props.images)) {
        for (const item of props.images) {
          if (typeof item === "string") checkImageSrc(item, "Gallery");
          else walkValueForImages(item, "Gallery");
        }
      } else if (node.type === "Compare") {
        const parsed = readCompare(props.images);
        if (parsed.ok) {
          for (const img of parsed.images) checkImageSrc(img.src, "Compare");
        } else {
          walkValueForImages(props.images, "Compare");
        }
      } else if (node.type === "OptionCards" && Array.isArray(props.options)) {
        walkValueForImages(props.options, "OptionCards");
      } else if (node.type === "Transcript" && typeof props.audio === "string" && props.audio.trim()) {
        found.add("Transcript(audio)");
      } else {
        if (typeof props.image === "string") checkImageSrc(props.image, node.type);
        if (typeof props.src === "string") checkImageSrc(props.src, node.type);
      }
      for (const prop of Object.values(props)) walk(prop);
      return;
    }
    for (const entry of Object.values(value as Record<string, unknown>)) walk(entry);
  };
  walk(roots);
  return [...found];
}

export interface GenUiInspection {
  program: Program | null;
  diagnostics: Diagnostic[];
  hasErrors: boolean;
  loadPaths: string[];
  rpcComponents: string[];
  hostDependentReasons: string[];
  requiresNativeView: boolean;
}

/** 检查一段 ```ui DSL：编译（支持流式与完整态）、检测 Load() 与服务端 RPC / 宿主代理依赖。 */
export function inspectGenUiSpec(code: string, complete: boolean): GenUiInspection {
  const compiled = complete ? compile(code) : compileStreaming(code);
  const program = compiled.program;
  const diagnostics = compiled.diagnostics;
  const hasErrors = diagnostics.some((d) => d.severity === "error");
  if (!program) {
    return {
      program: null,
      diagnostics,
      hasErrors: hasErrors || complete,
      loadPaths: [],
      rpcComponents: [],
      hostDependentReasons: [],
      requiresNativeView: false,
    };
  }
  const loadPaths = collectLoads(program).map((req) => req.path);
  let rpcComponents: string[] = [];
  let hostDependentReasons: string[] = [];
  try {
    const emptyData = new Map();
    const state = initialState(program, emptyData);
    const { roots } = evaluate(program, state, emptyData);
    rpcComponents = collectRpcComponents(roots);
    hostDependentReasons = collectHostDependentReasons(roots);
  } catch {
    // 静态求值若遇动态缺数，留给渲染器兜底展示降级提示
  }
  const requiresNativeView = loadPaths.length > 0 || hostDependentReasons.length > 0;
  return {
    program,
    diagnostics,
    hasErrors,
    loadPaths,
    rpcComponents,
    hostDependentReasons,
    requiresNativeView,
  };
}

export interface QueuedSnapshotEntry {
  readonly id: string;
  readonly text: string;
}
/**
 * 执行 GenUI send 动作的纯辅助：
 * 1) 共享会话级在途锁防止同一快照被并发重复提交；
 * 2) 发送前实时拍取队列快照（确保同按钮内 Queue(A) → Send(B) 必含 A）；
 * 3) 仅在 await onSend 成功送达后回调 onDelivered(answer, deliveredSnapshot)，
 *    由调用方精确移除本次已送达的条目，绝不误删发送期间用户新勾选的条目。
 */
export async function executeGenUiSend(input: {
  text: string | null;
  readLiveQueue: () => readonly QueuedSnapshotEntry[];
  /** 可选：发送载荷中排除将被 `text` 取代的旧暂存项 ID，仅在发送成功后随已送达快照一并清除。 */
  excludeQueueEntryId?: string;
  onSend?: (text: string) => Promise<void>;
  onDelivered: (answer: string, delivered: readonly QueuedSnapshotEntry[]) => void;
  lock?: { acquire(): boolean; release(): void };
}): Promise<boolean> {
  if (!input.onSend) {
    throw new Error("Current chat is not ready to send messages.");
  }
  if (input.lock && !input.lock.acquire()) {
    return false;
  }
  try {
    const liveSnapshot = input.readLiveQueue().map((item) => ({ id: item.id, text: item.text }));
    const outgoingQueue = input.excludeQueueEntryId
      ? liveSnapshot.filter((item) => item.id !== input.excludeQueueEntryId)
      : liveSnapshot;
    const outgoing = composeReply(outgoingQueue.map((item) => item.text), input.text);
    if (!outgoing.trim()) return false;
    await input.onSend(outgoing);
    input.onDelivered(input.text ?? outgoing, liveSnapshot);
    return true;
  } finally {
    input.lock?.release();
  }
}

/**
 * 执行 GenUI 动作批次的纯辅助：
 * - 流式未闭合（complete === false）时直接跳过，杜绝半截 `Button("暂存", Queue(` 被误当成 Send；
 * - 组合动作 `[Queue(A), Send(B)]` 首次发送失败后重试时保留 A 在队列中，不反选；
 * - 通过共享会话级 in-flight lock 防止同一队列快照被并发重复提交。
 */
export async function runGenUiActions(input: {
  complete: boolean;
  actions: readonly Action[];
  setValue(name: string, value: Value): void;
  copy(text: string): Promise<void>;
  openUrl(url: string): Promise<void>;
  toggleOrEnsureQueue(text: string, keepWhenPresent: boolean): Promise<void>;
  readLiveQueue(): readonly QueuedSnapshotEntry[];
  onSend?: (text: string) => Promise<void>;
  onDelivered(answer: string, delivered: readonly QueuedSnapshotEntry[]): void;
  lock?: { acquire(): boolean; release(): void };
}): Promise<void> {
  if (!input.complete) return;
  const hasSendInBatch = input.actions.some((item) => item.type === "send");
  for (const action of input.actions) {
    if (action.type === "set") {
      input.setValue(action.name, action.value);
    } else if (action.type === "copy") {
      await input.copy(action.text);
    } else if (action.type === "openUrl") {
      if (/^https?:\/\//i.test(action.url)) {
        await input.openUrl(action.url);
      }
    } else if (action.type === "queue") {
      await input.toggleOrEnsureQueue(action.text, hasSendInBatch);
    } else if (action.type === "send") {
      await executeGenUiSend({
        text: action.text,
        readLiveQueue: input.readLiveQueue,
        onSend: input.onSend,
        lock: input.lock,
        onDelivered: input.onDelivered,
      });
    }
  }
}
