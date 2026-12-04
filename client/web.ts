import { Platform } from "react-native";
import { classifyMarkdownLink, parseMarkdownLocalPath, type MarkdownLink } from "./lib/markdown-links";
import type { MountAppIframeOptions } from "./genui";
// Web-only DOM helpers for the composer and avatars: file picking, clipboard images, drag and
// drop, picture scaling, textarea measuring and focus. Pickers are no-ops off the web.
// This plugin typechecks without the DOM library. Declare only what this module uses.

interface DomFile {
  name: string;
  type: string;
  size: number;
}
interface DomStyle {
  [property: string]: string | undefined;
}
interface DomInput {
  type: string;
  multiple: boolean;
  accept: string;
  style: { display: string };
  files: ArrayLike<DomFile> | null;
  onchange: (() => void) | null;
  addEventListener(type: "cancel", listener: () => void): void;
  click(): void;
  remove(): void;
}
interface DomTextArea {
  value: string;
  rows: number;
  readOnly: boolean;
  scrollHeight: number;
  style: DomStyle;
  setAttribute(name: string, value: string): void;
  remove(): void;
}
interface DomDiv {
  textContent: string;
  offsetWidth: number;
  offsetHeight: number;
  appendChild(node: DomDiv): void;
  style: DomStyle;
  innerHTML: string;
  setAttribute(name: string, value: string): void;
  remove(): void;
}
interface DataTransferLike {
  types?: ArrayLike<string>;
  files?: ArrayLike<DomFile>;
  items?: ArrayLike<{ kind: string; type: string; getAsFile(): DomFile | null }>;
  dropEffect?: string;
}
interface DomEvent {
  preventDefault(): void;
  stopPropagation(): void;
  clipboardData?: DataTransferLike | null;
  dataTransfer?: DataTransferLike | null;
}
/** A DOM element as far as this module is concerned. */
export interface DomElement {
  clientWidth: number;
  parentElement?: DomElement | null;
  addEventListener(type: string, listener: (event: DomEvent) => void): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void): void;
  appendChild?(node: unknown): void;
  focus?(): void;
}
interface DomImage {
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  decode(): Promise<void>;
}
interface DomStyleNode {
  id: string;
  textContent: string | null;
}
interface DomCanvas {
  width: number;
  height: number;
  getContext(type: "2d"): { imageSmoothingQuality: string; drawImage(image: DomImage, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void } | null;
  toDataURL(type: string, quality: number): string;
}
interface DomIframe {
  srcdoc: string;
  referrerPolicy: string;
  csp?: string;
  style: DomStyle;
  contentWindow: unknown;
  setAttribute(name: string, value: string): void;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
  remove(): void;
}
interface DomRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}
interface DomRange {
  commonAncestorContainer: unknown;
  startContainer?: unknown;
  startOffset?: number;
  endContainer?: unknown;
  endOffset?: number;
  setStart?(node: unknown, offset: number): void;
  setEnd?(node: unknown, offset: number): void;
  toString?(): string;
  getBoundingClientRect(): DomRect;
}
interface DomSelection {
  isCollapsed: boolean;
  rangeCount: number;
  toString(): string;
  getRangeAt(index: number): DomRange;
  removeAllRanges?(): void;
}
interface DomQueryElement {
  closest?(selector: string): DomQueryElement | null;
  contains?(other: unknown): boolean;
  getAttribute?(name: string): string | null;
  getBoundingClientRect?(): DomRect;
  firstChild?: unknown;
  removeChild?(child: unknown): void;
  appendChild?(child: unknown): void;
  clientWidth?: number;
}
interface DomMessageEvent {
  source: unknown;
  data: unknown;
}
declare const document: {
  createElement(tag: "input"): DomInput;
  createElement(tag: "textarea"): DomTextArea;
  createElement(tag: "div"): DomDiv;
  createElement(tag: "img"): DomImage;
  createElement(tag: "canvas"): DomCanvas;
  createElement(tag: "style"): DomStyleNode;
  createElement(tag: "iframe"): DomIframe;
  createRange?(): DomRange;
  getElementById(id: string): DomStyleNode | null;
  body: { appendChild(node: unknown): void };
  head: { appendChild(node: DomStyleNode): void } | null;
  activeElement: unknown;
  addEventListener(type: string, listener: (event: TooltipEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: TooltipEvent) => void, capture?: boolean): void;
};
declare const window: {
  innerWidth: number;
  innerHeight: number;
  getComputedStyle(element: unknown): DomStyle;
  matchMedia?(query: string): { matches: boolean };
  getSelection?(): DomSelection | null;
  addEventListener?(type: string, listener: (event: DomMessageEvent) => void, capture?: boolean): void;
  removeEventListener?(type: string, listener: (event: DomMessageEvent) => void, capture?: boolean): void;
};
declare const localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined;
declare class FileReader {
  result: string | null;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  readAsDataURL(file: DomFile): void;
}

const web = Platform.OS === "web";

interface WebListNode {
  scrollTop?: number;
  scrollHeight: number;
  clientHeight?: number;
  firstElementChild: unknown;
  setAttribute?(name: string, value: string): void;
  getBoundingClientRect?(): { top: number };
  querySelectorAll?(selector: string): ArrayLike<{
    getAttribute?(name: string): string | null;
    scrollIntoView?(options: { block: string; behavior: string }): void;
    getBoundingClientRect?(): { top: number };
    offsetTop?: number;
  }>;
  scroll(options: { top: number; behavior: "smooth" | "instant" }): void;
}
type WebList = { getScrollableNode(): unknown } | null;

/** Use the browser's measured end, including a footer still being laid out. */
export function scrollWebListToEnd(list: WebList, animated = false): void {
  if (!web || !list) return;
  const node = list.getScrollableNode() as WebListNode | null;
  // React Native Web replaces node.scrollTo with its {y, animated} API.
  node?.scroll({ top: node.scrollHeight, behavior: animated ? "smooth" : "instant" });
}

/** Scrolls a web ScrollView/list to a specific vertical offset without RNW's scrollTo quirk. */
export function scrollWebListToOffset(list: WebList, offset: number, animated = false): void {
  if (!web || !list) return;
  const node = list.getScrollableNode() as WebListNode | null;
  node?.scroll({ top: Math.max(0, offset), behavior: animated ? "smooth" : "instant" });
}

/** Reads the browser's live scroll metrics for a web list container. */
export function readWebListScroll(list: WebList): { top: number; height: number; viewport: number } | null {
  if (!web || !list) return null;
  const node = list.getScrollableNode() as WebListNode | null;
  if (!node) return null;
  return {
    top: typeof node.scrollTop === "number" ? node.scrollTop : 0,
    height: node.scrollHeight,
    viewport: typeof node.clientHeight === "number" ? node.clientHeight : 0,
  };
}

/** 测量渲染行 `data-row-key` 相对 Web 滚动容器内容顶部的垂直偏移（px）。 */
export function measureWebRowTop(list: WebList, rowKey: string): number | null {
  if (!web || !list || !rowKey) return null;
  const node = list.getScrollableNode() as WebListNode | null;
  if (!node?.querySelectorAll) return null;
  const rows = Array.from(node.querySelectorAll("[data-row-key]"));
  const target = rows.find((row) => row.getAttribute?.("data-row-key") === rowKey);
  if (!target) return null;
  if (typeof target.getBoundingClientRect === "function" && typeof node.getBoundingClientRect === "function") {
    const scrollTop = typeof node.scrollTop === "number" ? node.scrollTop : 0;
    return target.getBoundingClientRect().top - node.getBoundingClientRect().top + scrollTop;
  }
  return typeof target.offsetTop === "number" ? target.offsetTop : null;
}

/** Scrolls the rendered row matching `data-row-key` into the centre of the web list. */
export function scrollWebRowIntoView(list: WebList, rowKey: string, animated = false): boolean {
  if (!web || !list || !rowKey) return false;
  const node = list.getScrollableNode() as WebListNode | null;
  if (!node?.querySelectorAll) return false;
  const rows = Array.from(node.querySelectorAll("[data-row-key]"));
  const target = rows.find((row) => row.getAttribute?.("data-row-key") === rowKey);
  if (!target?.scrollIntoView) return false;
  target.scrollIntoView({ block: "center", behavior: animated ? "smooth" : "instant" });
  return true;
}

export function watchWebListSize(list: WebList, changed: () => void): () => void {
  if (!web || !list) return () => {};
  const node = list.getScrollableNode() as WebListNode | null;
  if (!node) return () => {};
  // 为 Web 聊天流滚动容器注入 scrollbar-gutter: stable，消除滚动条出现/消失引起的 clientWidth 跳变。
  ensureChatStreamScrollbarStyle();
  node.setAttribute?.("data-pb-chat-stream", "true");
  let lastScrollHeight = typeof node.scrollHeight === "number" ? node.scrollHeight : null;
  let lastClientHeight = typeof node.clientHeight === "number" ? node.clientHeight : null;
  changed();
  if (!ResizeObserverCtor) return () => {};
  let disposed = false;
  let rafId: number | null = null;
  const runIfChanged = () => {
    rafId = null;
    if (disposed) return;
    const nextScrollHeight = typeof node.scrollHeight === "number" ? node.scrollHeight : null;
    const nextClientHeight = typeof node.clientHeight === "number" ? node.clientHeight : null;
    const hasMetrics = nextScrollHeight !== null || nextClientHeight !== null;
    if (hasMetrics && nextScrollHeight === lastScrollHeight && nextClientHeight === lastClientHeight) {
      return;
    }
    lastScrollHeight = nextScrollHeight;
    lastClientHeight = nextClientHeight;
    changed();
  };
  const schedule = () => {
    if (disposed) return;
    if (typeof requestAnimationFrame === "function") {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(runIfChanged);
      return;
    }
    runIfChanged();
  };
  const observer = new ResizeObserverCtor(schedule);
  observer.observe(node);
  if (node.firstElementChild) observer.observe(node.firstElementChild);
  return () => {
    disposed = true;
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    observer.disconnect();
  };
}

interface SidebarNode extends SurfaceElement {
  scrollTop: number;
  scrollHeight: number;
  firstElementChild: unknown;
  getBoundingClientRect(): { top: number; bottom: number };
  querySelectorAll(selector: string): ArrayLike<SidebarNode>;
  querySelector(selector: string): unknown;
  scroll(options: { top: number; behavior: "instant" }): void;
  addEventListener(type: string, callback: () => void): void;
  removeEventListener(type: string, callback: () => void): void;
}
type SidebarAnchor = { y: number; row: string | null; inset: number };
// Per plugin client/window, never shared across hosts, teams or list contexts.
const sidebarPositions = new Map<string, SidebarAnchor>();

let sidebarPositionsLoaded = false;
declare const sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined;
const SIDEBAR_POSITION_STORAGE = "paseo-bots:sidebar-positions:v1";
function loadSidebarPositions() {
  if (sidebarPositionsLoaded) return;
  sidebarPositionsLoaded = true;
  try {
    const entries: unknown = JSON.parse(typeof sessionStorage === "undefined" ? "[]" : sessionStorage.getItem(SIDEBAR_POSITION_STORAGE) ?? "[]");
    if (!Array.isArray(entries)) return;
    for (const entry of entries.slice(-80)) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [scope, anchor] = entry;
      if (typeof scope === "string" && anchor && Number.isFinite(anchor.y) && anchor.y >= 0 &&
          (anchor.row === null || typeof anchor.row === "string") && Number.isFinite(anchor.inset)) sidebarPositions.set(scope, anchor);
    }
  } catch { /* Restricted storage still permits in-memory route restoration. */ }
}
function saveSidebarPositions() {
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.setItem(SIDEBAR_POSITION_STORAGE, JSON.stringify([...sidebarPositions]));
  } catch { /* Private/restricted windows can keep using in-memory anchors. */ }
}

/** Preserve a measured row through host-owned route mounts and cached-screen Back/Forward.
 * Native has no DOM; its existing ScrollView/navigation behavior is left intact.
 */
export function trackSidebarPosition(list: WebList, scope: string): { capture(): void; dispose(): void } {
  const noop = { capture() {}, dispose() {} };
  if (!web || !list) return noop;
  const node = list.getScrollableNode() as SidebarNode | null;
  if (!node) return noop;
  loadSidebarPositions();
  let pending = sidebarPositions.get(scope);
  let visible = false;
  let disposed = false;
  const rows = () => Array.from(node.querySelectorAll('[data-testid^="bot-group-"], [data-testid^="bot-chat-"]'));
  const capture = () => {
    if (disposed || pending || !surfaceIsVisible(node)) return;
    const top = node.getBoundingClientRect().top;
    // The latest row start above the viewport is the innermost visible anchor.
    const candidates = rows().filter(row => row.getBoundingClientRect().bottom > top);
    const row = candidates.filter(row => row.getBoundingClientRect().top <= top + 1).at(-1) ?? candidates[0];
    sidebarPositions.delete(scope);
    sidebarPositions.set(scope, { y: node.scrollTop, row: row?.getAttribute?.("data-testid") ?? null,
      inset: row ? row.getBoundingClientRect().top - top : 0 });
    if (sidebarPositions.size > 80) sidebarPositions.delete(sidebarPositions.keys().next().value!);
    saveSidebarPositions();
  };
  const sync = () => {
    if (disposed) return;
    if (!surfaceIsVisible(node)) { visible = false; return; }
    if (!visible) { pending = sidebarPositions.get(scope); visible = true; }
    if (pending) {
      // Other Bot groups can still change the anchor's absolute position while
      // their initial queries replace skeletons. Never record those clamped offsets.
      if (node.querySelector('[aria-label="Loading chats"]')) return;
      const row = rows().find(row => row.getAttribute?.("data-testid") === pending!.row);
      const y = row ? node.scrollTop + row.getBoundingClientRect().top - node.getBoundingClientRect().top - pending.inset : pending.y;
      const target = Math.max(0, Math.min(y, node.scrollHeight - node.clientHeight));
      if (Math.abs(node.scrollTop - target) > 0.5) node.scroll({ top: target, behavior: "instant" });
      pending = undefined;
    }
    capture();
  };
  const changed = () => {
    // Background title/message updates may reorder rows or alter their measured height.
    if (visible && !pending) pending = sidebarPositions.get(scope);
    sync();
  };
  const stopVisibility = observeSurfaceVisibility(node, () => {
    if (surfaceIsVisible(node) !== visible) sync();
  });
  const resize = ResizeObserverCtor ? new ResizeObserverCtor(changed) : null;
  if (node.firstElementChild) resize?.observe(node.firstElementChild);
  const Mutation = (globalThis as { MutationObserver?: new (callback: () => void) => {
    observe(target: unknown, options: { childList: boolean; subtree: boolean }): void; disconnect(): void;
  } }).MutationObserver;
  const mutation = Mutation ? new Mutation(changed) : null;
  mutation?.observe(node, { childList: true, subtree: true });
  node.addEventListener("scroll", capture);
  const userInput = () => { pending = undefined; capture(); };
  node.addEventListener("wheel", userInput);
  node.addEventListener("pointerdown", userInput);
  node.addEventListener("keydown", userInput);
  sync();
  return { capture, dispose() { capture(); disposed = true; node.removeEventListener("scroll", capture);
    node.removeEventListener("wheel", userInput); node.removeEventListener("pointerdown", userInput); node.removeEventListener("keydown", userInput);
    stopVisibility(); resize?.disconnect(); mutation?.disconnect(); } };
}

export interface PickedFile {
  name: string;
  mimeType: string;
  size: number;
  /** File contents, base64 without the data: prefix. */
  base64: string;
}

/** A picked, pasted or dropped file whose size is known before its bytes are read. */
export interface FileHandle {
  name: string;
  mimeType: string;
  size: number;
  readBase64(): Promise<string>;
}

/** Native has no file picker available to plugins; web uses a hidden file input like Paseo's own composer. */
export const canPickFiles = web;

function readBase64(file: DomFile): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? "").replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error(`Couldn't read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function toHandle(file: DomFile): FileHandle {
  return { name: file.name || "file", mimeType: file.type || "application/octet-stream", size: file.size, readBase64: () => readBase64(file) };
}

/** Opens the browser's file picker. Resolves with lazy handles so sizes can be checked before reading. */
export function pickFileHandles(options: { accept?: string; multiple?: boolean } = {}): Promise<FileHandle[]> {
  if (!web) return Promise.resolve([]);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = options.multiple ?? true;
    if (options.accept) input.accept = options.accept;
    input.style.display = "none";
    let done = false;
    const finish = (files: FileHandle[]) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(files);
    };
    input.onchange = () => finish(Array.from(input.files ?? []).map(toHandle));
    input.addEventListener("cancel", () => finish([]));
    document.body.appendChild(input);
    input.click();
  });
}

/** A picture as a small square WebP data URL: its centre, scaled down to `size` pixels (avatars). */
export async function squareImage(source: string, size: number): Promise<string> {
  const image = document.createElement("img");
  image.src = source;
  await image.decode();
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!side || !context) throw new Error("That picture couldn't be read.");
  context.imageSmoothingQuality = "high";
  context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
  return canvas.toDataURL("image/webp", 0.85);
}

export function decodeUtf8(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** The DOM node behind a React Native ref on web (react-native-web refs are the host elements). */
export function domNode(ref: unknown): DomElement | null {
  if (!web || !ref || typeof ref !== "object") return null;
  const candidate = ref as Partial<DomElement> & { getNativeRef?: () => unknown };
  if (typeof candidate.addEventListener === "function") return candidate as DomElement;
  const inner = candidate.getNativeRef?.();
  return inner && typeof (inner as DomElement).addEventListener === "function" ? (inner as DomElement) : null;
}

/** Scrolls a React Native view's element to the middle of its scroller (web; list estimates can be off for tall rows). */
export function scrollIntoView(ref: unknown): void {
  const node = domNode(ref) as (DomElement & { scrollIntoView?(options: { block: string; behavior: string }): void }) | null;
  node?.scrollIntoView?.({ block: "center", behavior: "smooth" });
}

/** Calls `onFind` for ⌘F / Ctrl+F instead of the browser's own find. */
export function listenForFind(onFind: () => void): () => void {
  const target = globalThis as { addEventListener?(type: "keydown", listener: (event: KeyEventLike) => void, capture: boolean): void; removeEventListener?(type: "keydown", listener: (event: KeyEventLike) => void, capture: boolean): void };
  if (!web || !target.addEventListener) return () => {};
  const handler = (event: KeyEventLike) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "f" || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    onFind();
  };
  target.addEventListener("keydown", handler, true);
  return () => target.removeEventListener?.("keydown", handler, true);
}
interface KeyEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

// ---------------------------------------------------------------- clipboard images

function clipboardFiles(data: DataTransferLike | null | undefined): DomFile[] {
  if (!data) return [];
  const files: DomFile[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  if (files.length === 0) files.push(...Array.from(data.files ?? []));
  return files;
}

/**
 * Paseo's usePasteImagesEffect: pasting images into the textarea attaches them instead of
 * inserting anything. Text pastes are left alone.
 */
export function listenForImagePaste(element: DomElement | null, onImages: (files: FileHandle[]) => void): () => void {
  if (!web || !element) return () => {};
  const handler = (event: DomEvent) => {
    const images = clipboardFiles(event.clipboardData).filter((file) => file.type.toLowerCase().startsWith("image/"));
    if (images.length === 0) return;
    event.preventDefault();
    onImages(
      images.map((file, index) => {
        // Screenshots arrive as a generic "image.png"; name them like pasted files.
        const generic = !file.name || /^image\.\w+$/i.test(file.name);
        const extension = (file.type.split("/")[1] ?? "png").replace("jpeg", "jpg");
        return { ...toHandle(file), name: generic ? `Pasted image ${index + 1}.${extension}` : file.name };
      }),
    );
  };
  element.addEventListener("paste", handler);
  return () => element.removeEventListener("paste", handler);
}

// ---------------------------------------------------------------- drag and drop

// Lucide "upload" (Paseo's drop backdrop icon), inlined because this overlay is plain DOM.
const UPLOAD_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m17 8-5-5-5 5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/></svg>';

function hasFiles(data: DataTransferLike | null | undefined): boolean {
  return Array.from(data?.types ?? []).includes("Files");
}

/**
 * Paseo's FileDropZone for the chat pane: dragging files over `zone` dims it with the
 * "Drop files here" backdrop, and dropping hands the files over.
 */
export function listenForFileDrop(
  zone: DomElement | null,
  options: { label: string; background: string; foreground: string; isEnabled(): boolean; onFiles(files: FileHandle[]): void },
): () => void {
  if (!web || !zone || typeof zone.appendChild !== "function") return () => {};
  let depth = 0;
  let overlay: DomDiv | null = null;
  const show = () => {
    if (overlay) return;
    overlay = document.createElement("div");
    overlay.setAttribute("aria-hidden", "true");
    Object.assign(overlay.style, {
      position: "absolute",
      top: "0",
      left: "0",
      right: "0",
      bottom: "0",
      zIndex: "1000",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: "8px",
      pointerEvents: "none",
      color: options.foreground,
    });
    overlay.innerHTML = `<div style="position:absolute;inset:0;background:${options.background};opacity:0.7"></div><div style="position:relative;display:flex;flex-direction:column;align-items:center;gap:8px">${UPLOAD_SVG}<div style="font-size:14px;font-weight:500">${options.label}</div></div>`;
    zone.appendChild!(overlay);
  };
  const hide = () => {
    depth = 0;
    overlay?.remove();
    overlay = null;
  };
  const onEnter = (event: DomEvent) => {
    if (!hasFiles(event.dataTransfer) || !options.isEnabled()) return;
    event.preventDefault();
    depth += 1;
    show();
  };
  const onOver = (event: DomEvent) => {
    if (!hasFiles(event.dataTransfer) || !options.isEnabled()) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    show();
  };
  const onLeave = (event: DomEvent) => {
    if (!hasFiles(event.dataTransfer)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) hide();
  };
  const onDrop = (event: DomEvent) => {
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    hide();
    if (!options.isEnabled()) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) options.onFiles(files.map(toHandle));
  };
  zone.addEventListener("dragenter", onEnter);
  zone.addEventListener("dragover", onOver);
  zone.addEventListener("dragleave", onLeave);
  zone.addEventListener("drop", onDrop);
  return () => {
    zone.removeEventListener("dragenter", onEnter);
    zone.removeEventListener("dragover", onOver);
    zone.removeEventListener("dragleave", onLeave);
    zone.removeEventListener("drop", onDrop);
    hide();
  };
}

// ---------------------------------------------------------------- textarea height

const COPIED_STYLES = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontVariant",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
  "textIndent",
  "whiteSpace",
  "wordWrap",
  "overflowWrap",
  "wordBreak",
  "tabSize",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
] as const;

export interface TextMeasurer {
  /** Content height of `text` laid out like `source`, or null when it can't be measured yet. */
  measure(source: DomElement | null, text: string): number | null;
  dispose(): void;
}

/** Paseo's composer/input/height.web.ts: a hidden mirror textarea measures the draft's scrollHeight. */
export function createTextMeasurer(): TextMeasurer | null {
  if (!web || typeof document === "undefined") return null;
  const mirror = document.createElement("textarea");
  mirror.setAttribute("aria-hidden", "true");
  mirror.setAttribute("tabindex", "-1");
  mirror.readOnly = true;
  mirror.rows = 1;
  Object.assign(mirror.style, {
    position: "absolute",
    top: "0",
    left: "0",
    visibility: "hidden",
    pointerEvents: "none",
    overflow: "hidden",
    border: "0",
    margin: "0",
    resize: "none",
    zIndex: "-1",
    boxSizing: "border-box",
    height: "0",
  });
  document.body.appendChild(mirror);
  return {
    measure(source, text) {
      if (!source || source.clientWidth <= 0) return null;
      const computed = window.getComputedStyle(source);
      for (const property of COPIED_STYLES) mirror.style[property] = computed[property];
      mirror.style.width = `${source.clientWidth}px`;
      mirror.value = text.endsWith("\n") ? `${text} ` : text;
      return mirror.scrollHeight;
    },
    dispose: () => mirror.remove(),
  };
}

type ResizeObserverLike = { observe(target: unknown): void; disconnect(): void };
const ResizeObserverCtor = (globalThis as { ResizeObserver?: new (callback: () => void) => ResizeObserverLike }).ResizeObserver;

interface SurfaceElement {
  clientWidth: number;
  clientHeight: number;
  isConnected?: boolean;
  parentElement?: SurfaceElement | null;
  getAttribute?(name: string): string | null;
}
type MutationObserverLike = { observe(target: unknown, options: { attributes: boolean; attributeFilter: string[] }): void; disconnect(): void };

/** Layout presence, not viewport intersection: scrolling must not disconnect a surface. */
export function surfaceIsVisible(node: unknown): boolean {
  if (!node) return false;
  if (!web) return true;
  const element = node as SurfaceElement;
  if (element.isConnected === false || !(element.clientWidth > 0) || !(element.clientHeight > 0)) return false;
  for (let current: SurfaceElement | null | undefined = element; current; current = current.parentElement) {
    if (current.getAttribute?.("aria-hidden") === "true" || current.getAttribute?.("hidden") != null) return false;
    const style = window.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  }
  return true;
}

/** Expo may retain a mounted screen under a hidden ancestor after navigation. */
export function observeSurfaceVisibility(node: unknown, onChange: () => void): () => void {
  if (!web || !node) return () => {};
  const element = node as SurfaceElement;
  const resize = ResizeObserverCtor ? new ResizeObserverCtor(onChange) : null;
  resize?.observe(element);
  const MutationObserverCtor = (globalThis as { MutationObserver?: new (callback: () => void) => MutationObserverLike }).MutationObserver;
  const mutation = MutationObserverCtor ? new MutationObserverCtor(onChange) : null;
  for (let current: SurfaceElement | null | undefined = element; current; current = current.parentElement) {
    mutation?.observe(current, { attributes: true, attributeFilter: ["style", "class", "hidden", "aria-hidden"] });
  }
  return () => { resize?.disconnect(); mutation?.disconnect(); };
}

/** Calls back when the element's width changes (the draft re-wraps). */
export function observeWidth(element: DomElement | null, onChange: () => void): () => void {
  if (!web || !element || !ResizeObserverCtor) return () => {};
  let width = element.clientWidth;
  const observer = new ResizeObserverCtor(() => {
    if (Math.abs(element.clientWidth - width) < 1) return;
    width = element.clientWidth;
    onChange();
  });
  observer.observe(element);
  return () => observer.disconnect();
}

/** A touch screen is present (an iPad, a touch laptop), even next to a mouse or trackpad. */
export function hasTouchScreen(): boolean {
  if (!web || typeof window === "undefined") return false;
  const query = (window as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia?.("(any-pointer: coarse)");
  const points = (window as { navigator?: { maxTouchPoints?: number } }).navigator?.maxTouchPoints ?? 0;
  return Boolean(query?.matches) || points > 0;
}

// ---------------------------------------------------------------- focus

/** utils/web-focus.ts focusWithRetries: keeps trying for a moment while the surface mounts. */
export function focusWithRetries(element: () => DomElement | null, timeoutMs = 1500): () => void {
  if (!web) return () => {};
  let cancelled = false;
  const deadline = Date.now() + timeoutMs;
  const tick = () => {
    if (cancelled) return;
    const node = element();
    try {
      node?.focus?.();
    } catch {
      // ignore
    }
    if ((node && document.activeElement === node) || Date.now() >= deadline) return;
    requestAnimationFrame(() => requestAnimationFrame(tick));
  };
  requestAnimationFrame(tick);
  return () => {
    cancelled = true;
  };
}

// ---------------------------------------------------------------- app state and dialogs

/** A value from the browser's localStorage; null off the web or when storage can't be read. */
export function readWebStorage(key: string): string | null {
  if (!web) return null;
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Writes to the browser's localStorage; a no-op off the web or when storage refuses (quota, disabled). */
export function writeWebStorage(key: string, value: string): void {
  if (!web) return;
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // Quota exceeded or storage disabled.
  }
}

/** Adds a stylesheet to the page once, updating it when the CSS changes; a no-op off the web. */
export function ensureStyle(id: string, css: string): void {
  if (!web || typeof document === "undefined" || !document.head) return;
  const existing = document.getElementById(id);
  if (existing) {
    if (existing.textContent !== css) existing.textContent = css;
    return;
  }
  const node = document.createElement("style");
  node.id = id;
  node.textContent = css;
  document.head.appendChild(node);
}

const COMPOSER_SCROLLBAR_STYLE_ID = "paseo-bots-composer-scrollbar";
const CHAT_STREAM_SCROLLBAR_STYLE_ID = "paseo-bots-chat-stream-scrollbar";

/** 固定 Web 输入框的滚动条槽位，避免临界高度切换滚动条导致 clientWidth 跳变抽搐。 */
export function ensureComposerScrollbarStyle(): void {
  ensureStyle(
    COMPOSER_SCROLLBAR_STYLE_ID,
    'textarea[data-pb-composer-input="true"] { scrollbar-gutter: stable; overflow-y: auto; }',
  );
}

/** 固定 Web 聊天流滚动容器的滚动条槽位，避免流式输出临界高度切换滚动条导致宽度抖动。 */
export function ensureChatStreamScrollbarStyle(): void {
  ensureStyle(
    CHAT_STREAM_SCROLLBAR_STYLE_ID,
    '[data-pb-chat-stream="true"] { scrollbar-gutter: stable; }',
  );
}

/** Whether the pointer can hover, as on desktop web; false on phones, true when the browser can't say. */
export function hoverCapable(): boolean {
  if (!web) return false;
  try {
    return typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(hover: hover)").matches : true;
  } catch {
    return true;
  }
}

/** Paseo's desktop dialog bridge and the browser's confirm(). */
const webHost = globalThis as unknown as {
  paseoDesktop?: { dialog?: { ask?: (message: string, options: { title: string; okLabel: string; cancelLabel: string; kind: "warning" | "info" }) => Promise<boolean> } };
  confirm?: (message?: string) => boolean;
};

export interface WebConfirmInput {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive: boolean;
}

/** Paseo's confirmDialog on the web: the Electron dialog on desktop, confirm() in a browser. False off the web. */
export async function confirmOnWeb(input: WebConfirmInput): Promise<boolean> {
  if (!web) return false;
  (document.activeElement as { blur?: () => void } | null)?.blur?.();
  const ask = webHost.paseoDesktop?.dialog?.ask;
  if (typeof ask === "function") {
    return ask(input.message, { title: input.title, okLabel: input.confirmLabel, cancelLabel: input.cancelLabel, kind: input.destructive ? "warning" : "info" });
  }
  return webHost.confirm ? webHost.confirm(`${input.title}\n\n${input.message}`) : false;
}


// Shared DOM tooltips. The caller supplies appearance so this module never imports
// native.ts or typography.ts, which already use web helpers.
type TooltipSide = "top" | "bottom";
interface TooltipElement {
  closest(selector: string): TooltipElement | null;
  contains(node: unknown): boolean;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
}
interface TooltipEvent { target: unknown; relatedTarget: unknown; pointerType?: string; key?: string }
export interface WebTooltipAppearance {
  borderColor: string; backgroundColor: string; color: string; mutedColor: string;
  boxShadow: string; fontSize: number; detailFontSize: number;
}
const SELECTOR = "[data-pb-tip]";
const DELAY_MS = 300;
const OFFSET = 8;
const EDGE = 8;
/** Paseo's compact breakpoint (styles/unistyles.ts: md starts at 720). */
const COMPACT_WIDTH = 720;
const UI_FONT = "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";


export function webTooltipsShown(): boolean {
  return web && typeof window !== "undefined" && window.innerWidth >= COMPACT_WIDTH;
}

/** Starts the shared tooltip on web; returns its cleanup. */
export function installWebTooltips(appearance: () => WebTooltipAppearance): () => void {
  if (!web || typeof document === "undefined") return () => {};
  let anchor: TooltipElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let bubble: DomDiv | null = null;

  const hide = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    anchor = null;
    if (bubble) bubble.style.opacity = "0";
  };

  const show = (target: TooltipElement) => {
    const label = target.getAttribute("data-pb-tip");
    if (!label || !webTooltipsShown()) return;
    const look = appearance();
    bubble ??= document.createElement("div");
    Object.assign(bubble.style, {
      position: "fixed",
      zIndex: "2147483000",
      pointerEvents: "none",
      maxWidth: "280px",
      padding: "4px 8px",
      borderRadius: "12px",
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: look.borderColor,
      backgroundColor: look.backgroundColor,
      color: look.color,
      boxShadow: look.boxShadow,
      fontFamily: window.getComputedStyle(target).fontFamily || UI_FONT,
      fontSize: `${look.fontSize}px`,
      lineHeight: "1.4",
      whiteSpace: "normal",
      transition: "opacity 80ms ease-out",
      opacity: "0",
      left: "-9999px",
      top: "-9999px",
    });
    const lines = target.getAttribute("data-pb-tip-lines")?.split("\n") ?? [];
    const details = target.getAttribute("data-pb-tip-details")?.split("\n") ?? [];
    bubble.style.minWidth = details.length ? "200px" : "0";
    bubble.textContent = "";
    // Paseo's context meter tooltip: foreground 14pt lines, then muted 12pt details, 6 apart.
    [label, ...lines, ...details].forEach((text, index) => {
      const line = document.createElement("div");
      line.textContent = text;
      const detail = index > lines.length;
      Object.assign(line.style, {
        marginTop: index === 0 ? "0" : "6px",
        color: detail ? look.mutedColor : "inherit",
        fontSize: detail ? `${look.detailFontSize}px` : "inherit",
      });
      bubble?.appendChild(line);
    });
    bubble.setAttribute("role", "tooltip");
    document.body.appendChild(bubble);
    const rect = target.getBoundingClientRect();
    const width = bubble.offsetWidth;
    const height = bubble.offsetHeight;
    const wanted = (target.getAttribute("data-pb-tip-side") as TooltipSide | null) ?? "top";
    const above = rect.top - height - OFFSET;
    const below = rect.top + rect.height + OFFSET;
    // Paseo flips to the other side when the preferred one hasn't the room.
    const side: TooltipSide = wanted === "top" ? (above < EDGE && below + height <= window.innerHeight - EDGE ? "bottom" : "top") : below + height > window.innerHeight - EDGE && above >= EDGE ? "top" : "bottom";
    const left = Math.max(EDGE, Math.min(window.innerWidth - width - EDGE, rect.left + (rect.width - width) / 2));
    bubble.style.left = `${left}px`;
    bubble.style.top = `${Math.max(EDGE, Math.min(window.innerHeight - height - EDGE, side === "top" ? above : below))}px`;
    bubble.style.opacity = "1";
  };

  const over = (event: TooltipEvent) => {
    if (event.pointerType === "touch") return;
    const target = (event.target as TooltipElement | null)?.closest?.(SELECTOR) ?? null;
    if (target === anchor) return;
    hide();
    if (!target) return;
    anchor = target;
    timer = setTimeout(
      () => {
        timer = null;
        if (anchor === target) show(target);
      },
      Number(target.getAttribute("data-pb-tip-delay") ?? DELAY_MS),
    );
  };
  const out = (event: TooltipEvent) => {
    if (anchor && !anchor.contains(event.relatedTarget)) hide();
  };
  const key = (event: { key?: string }) => {
    if (event.key === "Escape") hide();
  };

  document.addEventListener("pointerover", over, true);
  document.addEventListener("pointerout", out, true);
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("keydown", key, true);
  document.addEventListener("scroll", hide, true);
  document.addEventListener("wheel", hide, true);
  return () => {
    hide();
    bubble?.remove();
    document.removeEventListener("pointerover", over, true);
    document.removeEventListener("pointerout", out, true);
    document.removeEventListener("pointerdown", hide, true);
    document.removeEventListener("keydown", key, true);
    document.removeEventListener("scroll", hide, true);
    document.removeEventListener("wheel", hide, true);
  };
}

// ---------------------------------------------------------------- v2 motion, markdown, selection & sandboxed iframe

/** 检测系统是否开启“减弱动态效果”（prefers-reduced-motion: reduce）。 */
export function prefersReducedMotion(): boolean {
  if (!web) return false;
  try {
    return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  } catch {
    return false;
  }
}

/** 检测 Web 端当前是否存在非空文本选区（用于避免拖选长消息时误触折叠/展开）。 */
export function hasWebTextSelection(): boolean {
  if (!web || typeof window === "undefined") return false;
  try {
    const selection = window.getSelection?.();
    return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0);
  } catch {
    return false;
  }
}

/** 清除当前 Web 文本选区。 */
export function clearWebTextSelection(): void {
  if (!web || typeof window === "undefined") return;
  try {
    window.getSelection?.()?.removeAllRanges?.();
  } catch {
    // 忽略浏览器选区清理异常
  }
}

const MARKDOWN_STYLE_ID = "paseo-bots-markdown-polish";

/** 仅在 [data-pbot-md] 作用域内注入富文本排版增强样式，不污染 Paseo 宿主全局样式。 */
export function ensureMarkdownStyle(colors: {
  border: string;
  surface1: string;
  surface2: string;
  foreground: string;
  foregroundMuted: string;
  accent: string;
}): void {
  const css = `
[data-pbot-md] {
  line-height: 1.65;
  color: ${colors.foreground};
  max-width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}
[data-pbot-md] p,
[data-pbot-md] li,
[data-pbot-md] a {
  line-height: 1.65;
  overflow-wrap: anywhere;
  word-break: break-word;
}
[data-pbot-md] p { margin: 0 0 8px; }
[data-pbot-md] :is(h1, h2, h3, h4, h5, h6) {
  margin: 20px 0 8px;
  font-weight: 600;
  line-height: 1.3;
  text-wrap: balance;
}
[data-pbot-md] h1 { font-size: 1.6em; font-weight: 700; }
[data-pbot-md] h2 { font-size: 1.4em; }
[data-pbot-md] h3 { font-size: 1.2em; }
[data-pbot-md] :is(h4, h5, h6) { font-size: 1em; }
[data-pbot-md] :is(ul, ol) { margin: 8px 0; padding-left: 24px; }
[data-pbot-md] li { margin: 4px 0; }
[data-pbot-md] li > p { margin: 4px 0; }
[data-pbot-md] :is(a, [data-pbot-local-path]) {
  cursor: pointer;
  text-underline-offset: 3px;
  text-decoration-thickness: 1px;
}
[data-pbot-md] a { color: ${colors.accent}; }
[data-pbot-md] [data-pbot-local-path]:hover { text-decoration: underline; }
[data-pbot-md] :is(a, [data-pbot-local-path]):focus-visible {
  outline: 2px solid ${colors.accent};
  outline-offset: 3px;
  border-radius: 4px;
}
[data-pbot-md] ::selection { background: ${colors.accent}; color: ${colors.surface1}; }
[data-pbot-md] code {
  overflow-wrap: anywhere;
  word-break: break-word;
}
[data-pbot-md] :not(pre) > code {
  background: ${colors.surface2};
  color: ${colors.foreground};
  border: 1px solid ${colors.border};
  border-radius: 4px;
  padding: 1px 4px;
}
[data-pbot-md] pre code {
  overflow-wrap: normal;
  word-break: normal;
  border: 0;
  padding: 0;
}
[data-pbot-md] blockquote {
  border: 1px solid ${colors.border};
  border-radius: 8px;
  background: ${colors.surface1};
  padding: 8px 12px;
  margin: 8px 0;
  color: ${colors.foregroundMuted};
}
[data-pbot-md] table {
  display: block;
  max-width: 100%;
  overflow-x: auto;
  border-collapse: separate;
  border-spacing: 0;
  border: 1px solid ${colors.border};
  border-radius: 8px;
  width: max-content;
  margin: 10px 0;
}
[data-pbot-md] th,
[data-pbot-md] td {
  border-bottom: 1px solid ${colors.border};
  border-right: 1px solid ${colors.border};
  padding: 10px 14px;
  line-height: 1.65;
  text-align: left;
}
[data-pbot-md] tr:last-child td {
  border-bottom: none;
}
[data-pbot-md] th:last-child,
[data-pbot-md] td:last-child {
  border-right: none;
}
[data-pbot-md] th {
  background: ${colors.surface1};
  font-weight: 600;
}
[data-pbot-md] pre {
  margin: 12px 0;
  padding: 12px 16px;
  background: ${colors.surface2};
  color: ${colors.foreground};
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid ${colors.border};
  border-radius: 8px;
  scrollbar-width: thin;
  scrollbar-color: ${colors.border} transparent;
}
[data-pbot-md] pre::-webkit-scrollbar {
  height: 6px;
  width: 6px;
}
[data-pbot-md] pre::-webkit-scrollbar-thumb {
  background: ${colors.border};
  border-radius: 3px;
}
[data-pbot-md] > :first-child,
[data-pbot-md] > div > :first-child { margin-top: 0; }
[data-pbot-md] > :last-child,
[data-pbot-md] > div > :last-child { margin-bottom: 0; }
`;
  ensureStyle(MARKDOWN_STYLE_ID, css);
}

interface MarkdownElement {
  textContent: string | null;
  parentElement?: MarkdownElement | null;
  closest(selector: string): MarkdownElement | null;
  contains(node: unknown): boolean;
  querySelectorAll(selector: string): ArrayLike<MarkdownElement>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: (event: MarkdownEvent) => void, capture: boolean): void;
  removeEventListener(type: string, listener: (event: MarkdownEvent) => void, capture: boolean): void;
}
interface MarkdownEvent {
  target: unknown;
  key?: string;
  repeat?: boolean;
  button?: number;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation?(): void;
}

/** 捕获早于宿主链接处理器；流式新增节点可键盘操作，卸载时恢复属性与监听。 */
export function listenForMarkdownLinks(
  ref: unknown,
  activate: (link: MarkdownLink) => void,
  labels: { openLocal: string; localLabel(path: string): string },
): () => void {
  if (!web) return () => {};
  const root = domNode(ref) as unknown as MarkdownElement | null;
  if (!root?.querySelectorAll) return () => {};
  const saved = new Map<MarkdownElement, Map<string, string | null>>();
  const set = (node: MarkdownElement, name: string, value: string | null) => {
    if (node.getAttribute(name) === value) return;
    let attributes = saved.get(node);
    if (!attributes) { attributes = new Map(); saved.set(node, attributes); }
    if (!attributes.has(name)) attributes.set(name, node.getAttribute(name));
    if (value === null) node.removeAttribute(name); else node.setAttribute(name, value);
  };
  const restore = () => {
    for (const [node, attributes] of saved) for (const [name, value] of attributes) {
      if (value === null) node.removeAttribute(name); else node.setAttribute(name, value);
    }
    saved.clear();
  };
  const decorate = () => {
    // 流式文本可能从路径变为普通代码，先撤销旧装饰，防止打开过期路径。
    restore();
    for (const node of Array.from(root.querySelectorAll("a, code"))) {
      const anchor = node.closest("a");
      if (anchor && anchor !== node) continue;
      const raw = anchor ? node.getAttribute("href") ?? node.getAttribute("data-pbot-link") : null;
      const path = !anchor && !node.closest("pre") ? parseMarkdownLocalPath(node.textContent ?? "", true) : null;
      const link = raw !== null ? classifyMarkdownLink(raw) : path ? { kind: "local" as const, path } : null;
      if (!link) continue;
      if (anchor && raw !== null) {
        set(node, "data-pbot-link", raw);
        if (link.kind !== "external") set(node, "href", null);
      }
      if (link.kind === "local") {
        set(node, "data-pbot-local-path", link.path);
        set(node, "title", labels.openLocal);
        set(node, "data-pb-tip", labels.openLocal);
        set(node, "aria-label", labels.localLabel(link.path));
      }
      if (anchor || path) {
        set(node, "role", "link");
        set(node, "tabindex", "0");
      }
    }
  };
  const handle = (event: MarkdownEvent) => {
    const target = event.target as MarkdownElement | null;
    const node = (typeof target?.closest === "function" ? target : target?.parentElement)
      ?.closest("a, [data-pbot-local-path]");
    if (!node || !root.contains(node)) return;
    const raw = node.getAttribute("href") ?? node.getAttribute("data-pbot-link");
    const path = node.getAttribute("data-pbot-local-path");
    const link = raw !== null ? classifyMarkdownLink(raw) : path ? { kind: "local" as const, path } : null;
    if (!link) return;
    if (event.key !== undefined && event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    if (event.repeat || (event.button !== undefined && event.button > 1)) return;
    if (event.key === undefined && hasWebTextSelection() && link.kind === "local") return;
    activate(link);
  };
  decorate();
  const Mutation = (globalThis as { MutationObserver?: new (callback: () => void) => {
    observe(target: unknown, options: { childList: boolean; subtree: boolean; characterData: boolean }): void;
    disconnect(): void;
  } }).MutationObserver;
  const observer = Mutation ? new Mutation(decorate) : null;
  observer?.observe(root, { childList: true, subtree: true, characterData: true });
  for (const type of ["click", "auxclick", "keydown"]) root.addEventListener(type, handle, true);
  return () => {
    observer?.disconnect();
    for (const type of ["click", "auxclick", "keydown"]) root.removeEventListener(type, handle, true);
    restore();
  };
}

export interface AssistantTextSelection {
  text: string;
  rowKey: string;
  /** 选区顶部中点相对 ChatStream 容器左侧的水平坐标（px）。 */
  left: number;
  /** 选区顶部相对 ChatStream 容器顶部的垂直坐标（px）。 */
  top: number;
  /** ChatStream 容器宽度（px），用于防止悬浮条溢出左右边界。 */
  containerWidth: number;
  /** 选区在当前助手消息纯文本内的真实字符起始偏移，用于区分重复词命中哪一次出现。 */
  startOffset?: number;
  /** 选区在当前助手消息纯文本内的真实字符结束偏移。 */
  endOffset?: number;
}
function resolveDomElement(node: unknown): DomQueryElement | null {
  if (!node || typeof node !== "object") return null;
  const candidate = node as DomQueryElement & { parentElement?: DomQueryElement | null };
  if (typeof candidate.closest === "function") return candidate;
  return candidate.parentElement ?? null;
}

/**
 * 监听 Web 端助手消息区域（[data-pbot-assistant]）内的文本选区，
 * 返回选区文本与相对容器坐标供划词悬浮菜单定位。
 */
export function listenForAssistantSelection(
  containerRef: unknown,
  onChange: (selection: AssistantTextSelection | null) => void,
): () => void {
  if (!web || typeof document === "undefined" || typeof window === "undefined") return () => {};
  let raf: ReturnType<typeof setTimeout> | null = null;

  const evaluate = () => {
    const container = domNode(containerRef) as DomQueryElement | null;
    if (!container || typeof container.getBoundingClientRect !== "function") {
      onChange(null);
      return;
    }
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      onChange(null);
      return;
    }
    const rawSelected = selection.toString();
    const text = rawSelected.trim();
    if (!text) {
      onChange(null);
      return;
    }
    try {
      const range = selection.getRangeAt(0);
      const anchorEl = resolveDomElement(range.commonAncestorContainer);
      const assistantEl = anchorEl?.closest?.("[data-pbot-assistant]") ?? null;
      if (!assistantEl || (typeof container.contains === "function" && !container.contains(assistantEl))) {
        onChange(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) {
        onChange(null);
        return;
      }
      const containerRect = container.getBoundingClientRect();
      const rowKey = assistantEl.getAttribute?.("data-pbot-assistant") ?? "";
      if (!rowKey) {
        onChange(null);
        return;
      }
      // 计算选区在当前助手行纯文本内的真实起始/结束字符偏移，解决重复词总是匹配首次出现的缺陷。
      let startOffset: number | undefined;
      let endOffset: number | undefined;
      if (
        typeof document.createRange === "function" &&
        range.startContainer !== undefined &&
        typeof range.startOffset === "number"
      ) {
        try {
          const prefixRange = document.createRange();
          prefixRange.setStart?.(assistantEl, 0);
          prefixRange.setEnd?.(range.startContainer, range.startOffset);
          const prefixText = prefixRange.toString?.() ?? "";
          const leadingWs = rawSelected.length - rawSelected.trimStart().length;
          startOffset = prefixText.length + leadingWs;
          endOffset = startOffset + text.length;
        } catch {
          startOffset = undefined;
          endOffset = undefined;
        }
      }
      onChange({
        text,
        rowKey,
        left: rect.left + rect.width / 2 - containerRect.left,
        top: rect.top - containerRect.top,
        containerWidth: containerRect.width || container.clientWidth || 640,
        ...(startOffset !== undefined ? { startOffset, endOffset } : {}),
      });
    } catch {
      onChange(null);
    }
  };
  const schedule = () => {
    clearTimeout(raf ?? undefined);
    raf = setTimeout(() => {
      raf = null;
      evaluate();
    }, 16);
  };

  const onPointerDown = (event: TooltipEvent) => {
    const target = resolveDomElement(event.target);
    // 点击划词悬浮条自身时不提前清空，确保按钮 onPress 能正常触发。
    if (target?.closest?.("[data-pbot-selection-menu]")) return;
    onChange(null);
  };

  const onScroll = () => onChange(null);
  const onKeyDown = (event: TooltipEvent) => {
    if (event.key === "Escape") onChange(null);
  };

  document.addEventListener("mouseup", schedule, true);
  document.addEventListener("keyup", schedule, true);
  document.addEventListener("selectionchange", schedule, false);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("scroll", onScroll, true);
  document.addEventListener("keydown", onKeyDown, true);

  return () => {
    clearTimeout(raf ?? undefined);
    document.removeEventListener("mouseup", schedule, true);
    document.removeEventListener("keyup", schedule, true);
    document.removeEventListener("selectionchange", schedule, false);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("scroll", onScroll, true);
    document.removeEventListener("keydown", onKeyDown, true);
  };
}

const APP_IFRAME_MIN_HEIGHT = 80;
const APP_IFRAME_MAX_HEIGHT = 1400;
const APP_IFRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";
const APP_GUARD_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'none'; child-src 'none'; connect-src 'none'; object-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";

function clampAppHeight(value: number): number {
  if (!Number.isFinite(value)) return 260;
  return Math.max(APP_IFRAME_MIN_HEIGHT, Math.min(APP_IFRAME_MAX_HEIGHT, Math.ceil(value)));
}

const META_REFRESH_RE = /<meta\b[^>]*\bhttp-equiv\s*=\s*(?:"[^"]*refresh[^"]*"|'[^']*refresh[^']*'|[^\s>]*refresh[^\s>]*)[^>]*>/gi;
const BLOCKED_NAV_ERROR = "Blocked external navigation inside sandboxed app.";

/**
 * 构造 ```app 断网沙箱 iframe 的 srcdoc 文档：
 * - 严禁使用正则在不可信 HTML 内寻找 <head>/<html> 插入点；
 * - 剥离/中和不可信 HTML 中的 <meta http-equiv="refresh"> 标签；
 * - 始终从第 0 字节输出固定可信文档头与强 CSP（早于任意不可信内容生效）；
 * - 在可信 bootstrap 中捕获拦截一切外部/非页内锚点 <a>/<area> 跳转并上报错误；
 * - 注入上游 paseo-plugin-genui 主题变量及别名，并通过 getBoundingClientRect/offsetHeight 双向自适应增高与回缩。
 */
export function buildSandboxedAppDocument(html: string, colors: MountAppIframeOptions["colors"]): string {
  const sanitizedHtml = html.replace(META_REFRESH_RE, "");
  const trustedHead = [
    `<!doctype html>`,
    `<head>`,
    `<meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${APP_IFRAME_CSP}">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<style>`,
    `:root{`,
    `--background:${colors.surface0};`,
    `--card:${colors.surface1};`,
    `--muted:${colors.surface2};`,
    `--border:${colors.border};`,
    `--foreground:${colors.foreground};`,
    `--muted-foreground:${colors.foregroundMuted};`,
    `--subtle-foreground:${colors.foregroundMuted};`,
    `--primary:${colors.accent};`,
    `--primary-foreground:${colors.accentForeground};`,
    `--accent:${colors.accent};`,
    `--accent-fg:${colors.accentForeground};`,
    `--success:${colors.statusSuccess};`,
    `--warning:${colors.statusWarning};`,
    `--destructive:${colors.statusDanger};`,
    `--bg:${colors.surface0};`,
    `--surface:${colors.surface1};`,
    `--surface-2:${colors.surface2};`,
    `--fg:${colors.foreground};`,
    `--fg-muted:${colors.foregroundMuted};`,
    `--danger:${colors.statusDanger};`,
    `}`,
    `html,body{margin:0;padding:0;height:auto;background:transparent;color:var(--foreground);font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;box-sizing:border-box;}`,
    `*,*::before,*::after{box-sizing:border-box;}`,
    `</style>`,
    `<script>`,
    `(function(){`,
    `var last=0;`,
    `function measure(){`,
    `var b=document.body;`,
    `if(b){return Math.ceil(Math.max(b.getBoundingClientRect().height,b.offsetHeight));}`,
    `var de=document.documentElement;`,
    `return de?Math.ceil(de.getBoundingClientRect().height):0;`,
    `}`,
    `function report(){`,
    `try{`,
    `var h=measure();`,
    `if(h>0&&h!==last){last=h;parent.postMessage({source:"genui-app",type:"height",height:h},"*");}`,
    `}catch(e){}`,
    `}`,
    `document.addEventListener("click",function(ev){`,
    `var el=ev&&ev.target;`,
    `while(el&&el.nodeType===1){`,
    `var tag=el.tagName?el.tagName.toUpperCase():"";`,
    `if(tag==="A"||tag==="AREA"){`,
    `var href=(el.getAttribute("href")||"").trim();`,
    `if(href&&href.charAt(0)!=="#"){`,
    `ev.preventDefault();`,
    `ev.stopPropagation();`,
    `try{parent.postMessage({source:"genui-app",type:"error",message:${JSON.stringify(BLOCKED_NAV_ERROR)}},"*");}catch(e){}`,
    `}`,
    `break;`,
    `}`,
    `el=el.parentElement;`,
    `}`,
    `},true);`,
    `window.addEventListener("error",function(ev){`,
    `try{parent.postMessage({source:"genui-app",type:"error",message:String(ev&&ev.message?ev.message:"Runtime error")},"*");}catch(e){}`,
    `});`,
    `window.addEventListener("unhandledrejection",function(ev){`,
    `try{parent.postMessage({source:"genui-app",type:"error",message:String(ev&&ev.reason?ev.reason:"Unhandled promise rejection")},"*");}catch(e){}`,
    `});`,
    `document.addEventListener("DOMContentLoaded",function(){`,
    `report();`,
    `if(typeof ResizeObserver!=="undefined"){`,
    `var ro=new ResizeObserver(report);`,
    `if(document.body)ro.observe(document.body);`,
    `if(document.documentElement)ro.observe(document.documentElement);`,
    `}`,
    `});`,
    `window.addEventListener("load",report);`,
    `setTimeout(report,60);`,
    `})();`,
    `</script>`,
    `</head>`,
  ].join("");
  return `${trustedHead}${sanitizedHtml}`;
}

/**
 * 构造外层可信隔离守卫文档（双层沙箱 iframe 架构）：
 * - 外层仅包含不可被不可信 HTML 污染的最小可信壳，并由浏览器标准 CSP `frame-src 'none'; child-src 'none'`
 *   在请求发出前拦截内层 iframe 的一切外部自导航（包括 `location.href` / `<a href>` / `<meta refresh>` / 表单提交）；
 * - 内层 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` 以 `srcdoc` 承载不可信 app 文档（不触发外链请求），
 *   内层 CSP 阻断一切子资源请求，外层 `frame-src 'none'` 阻断一切框架导航请求；
 * - 外层同时监听 `securitypolicyviolation` 与内层二次 `load`，拦截非法跳转并向宿主安全转发高度/错误消息。
 */
export function buildSandboxedAppGuardDocument(innerDoc: string, initialHeight = 260): string {
  const safeInner = JSON.stringify(innerDoc)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  const safeBlockedMsg = JSON.stringify(BLOCKED_NAV_ERROR);
  const startHeight = clampAppHeight(initialHeight);
  return [
    `<!doctype html>`,
    `<head>`,
    `<meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${APP_GUARD_CSP}">`,
    `<style>html,body{margin:0;padding:0;overflow:hidden;background:transparent;}#app{width:100%;border:0;display:block;background:transparent;height:${startHeight}px;}</style>`,
    `</head>`,
    `<body>`,
    `<iframe id="app" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>`,
    `<script>`,
    `(function(){`,
    `var inner=document.getElementById("app");`,
    `if(!inner)return;`,
    `var loadCount=0,disposed=false;`,
    `function post(m){try{window.parent.postMessage(m,"*");}catch(_e){}}`,
    `function kill(msg){if(disposed)return;disposed=true;try{inner.srcdoc="";inner.remove();}catch(_e){}post({source:"genui-app",type:"error",message:msg});}`,
    `window.addEventListener("message",function(ev){`,
    `if(disposed||!inner.contentWindow||ev.source!==inner.contentWindow)return;`,
    `var d=ev.data;`,
    `if(!d||typeof d!=="object"||d.source!=="genui-app")return;`,
    `if(d.type==="height"&&typeof d.height==="number"&&isFinite(d.height)){`,
    `var h=Math.max(${APP_IFRAME_MIN_HEIGHT},Math.min(${APP_IFRAME_MAX_HEIGHT},Math.ceil(d.height)));`,
    `inner.style.height=h+"px";`,
    `post({source:"genui-app",type:"height",height:h});`,
    `}else if(d.type==="error"&&typeof d.message==="string"){`,
    `post({source:"genui-app",type:"error",message:d.message});`,
    `}`,
    `},false);`,
    `window.addEventListener("securitypolicyviolation",function(ev){`,
    `var dir=(ev.effectiveDirective||ev.violatedDirective||"").toLowerCase();`,
    `if(dir.indexOf("frame-src")!==-1||dir.indexOf("child-src")!==-1){post({source:"genui-app",type:"error",message:${safeBlockedMsg}});}`,
    `},true);`,
    `inner.addEventListener("load",function(){`,
    `loadCount+=1;`,
    `if(loadCount>1){kill(${safeBlockedMsg});}`,
    `});`,
    `inner.srcdoc=${safeInner};`,
    `})();`,
    `</script>`,
    `</body>`,
  ].join("");
}

/**
 * 仅在 Web/Desktop 浏览器宿主渲染双层断网沙箱 iframe；移动端降级为源码卡片。
 * 断网承诺由外层守卫 iframe 的标准 CSP `frame-src 'none'; child-src 'none'`（请求前阻断内层自导航）
 * 与内层 `sandbox="allow-scripts"` + `default-src 'none'`（请求前阻断全部子资源）共同保证，不依赖非标准属性。
 */
export function canRenderWebIframe(): boolean {
  return web && typeof document !== "undefined" && typeof window !== "undefined";
}

/**
 * 挂载 ```app 双层断网沙箱 iframe：
 * - 外层守卫与内层内容均强制 sandbox="allow-scripts"（严禁 allow-same-origin）与 referrerPolicy="no-referrer"
 * - 外层守卫 CSP `frame-src 'none'; child-src 'none'` 在请求发出前阻断内层一切外部导航（包括脚本改写 location.href）
 * - 内层文档 CSP `default-src 'none'; connect-src 'none'; ...` 在请求发出前阻断一切外部子资源请求
 * - 校验 event.source === outer.contentWindow 与 data.source === "genui-app" 后自适应高度（80~1400px）
 */
export function mountSandboxedAppIframe(hostRef: unknown, options: MountAppIframeOptions): () => void {
  if (!canRenderWebIframe()) return () => {};
  const host = domNode(hostRef) as DomQueryElement | null;
  if (!host || typeof host.appendChild !== "function") return () => {};

  while (host.firstChild && typeof host.removeChild === "function") {
    host.removeChild(host.firstChild);
  }

  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.referrerPolicy = "no-referrer";
  iframe.style.width = "100%";
  iframe.style.border = "0";
  iframe.style.display = "block";
  iframe.style.background = "transparent";
  iframe.style.height = `${clampAppHeight(options.height)}px`;
  const innerDoc = buildSandboxedAppDocument(options.html, options.colors);
  iframe.srcdoc = buildSandboxedAppGuardDocument(innerDoc, options.height);

  let loadCount = 0;
  let disposed = false;

  const onLoad = () => {
    if (disposed) return;
    loadCount += 1;
    if (loadCount > 1) {
      disposed = true;
      iframe.removeEventListener?.("load", onLoad);
      window.removeEventListener?.("message", onMessage, false);
      iframe.srcdoc = "";
      iframe.remove();
      options.onError(BLOCKED_NAV_ERROR);
    }
  };

  const onMessage = (event: DomMessageEvent) => {
    if (disposed || !iframe.contentWindow || event.source !== iframe.contentWindow) return;
    const data = event.data as { source?: unknown; type?: unknown; height?: unknown; message?: unknown } | null;
    if (!data || typeof data !== "object" || data.source !== "genui-app") return;
    if (data.type === "height" && typeof data.height === "number" && Number.isFinite(data.height)) {
      const clamped = clampAppHeight(data.height);
      iframe.style.height = `${clamped}px`;
      options.onHeight(clamped);
    } else if (data.type === "error" && typeof data.message === "string") {
      options.onError(data.message);
    }
  };

  iframe.addEventListener?.("load", onLoad);
  window.addEventListener?.("message", onMessage, false);
  host.appendChild(iframe);

  return () => {
    disposed = true;
    iframe.removeEventListener?.("load", onLoad);
    window.removeEventListener?.("message", onMessage, false);
    iframe.remove();
  };
}

/** 监听 Web 端容器外点击与 Escape 键，用于关闭桌面端 Popover（如模型选择器）。 */
export function listenForOutsideDismiss(containerRef: unknown, onDismiss: () => void): () => void {
  if (!web || typeof document === "undefined") return () => {};
  const onPointerDown = (event: TooltipEvent) => {
    const container = domNode(containerRef) as DomQueryElement | null;
    if (container && typeof container.contains === "function" && container.contains(event.target)) return;
    onDismiss();
  };
  const onKeyDown = (event: TooltipEvent) => {
    if (event.key === "Escape") onDismiss();
  };
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
  };
}
