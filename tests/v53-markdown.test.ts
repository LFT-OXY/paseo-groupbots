import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activateMarkdownLink, canOpenMarkdownLocalPath, classifyMarkdownLink, parseMarkdownLocalPath,
} from "../client/lib/markdown-links";

import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { openLocalPathRpc } from "../shared/rpc";
import { Markdown, MarkdownHostProvider } from "../client/Markdown";

const mocked = vi.hoisted(() => ({
  useRpc: vi.fn(), openLocal: vi.fn(async () => ({ ok: true })),
  show: vi.fn(), copy: vi.fn(async () => {}), openURL: vi.fn(async () => {}),
}));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: (contract: unknown) => { mocked.useRpc(contract); return mocked.openLocal; } }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Markdown: "PaseoMarkdown", copyText: mocked.copy, useToast: () => ({ show: mocked.show }),
}));
vi.mock("../client/i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("react-native", () => ({ Platform: { OS: "web" }, View: "View", Linking: { openURL: mocked.openURL } }));
import { ensureMarkdownStyle, listenForMarkdownLinks } from "../client/web";

afterEach(() => vi.unstubAllGlobals());

describe("Markdown 安全路径分类", () => {
  it.each([
    ["/Users/me/a.ts:42:3", "/Users/me/a.ts:42:3"], ["~/文档/a.txt:2", "~/文档/a.txt:2"],
    ["C:\\work\\a.ts:42", "C:\\work\\a.ts:42"], ["C:/work/a.ts:42:3", "C:/work/a.ts:42:3"],
    ["file:///Users/me/a%20b.ts:42:3", "/Users/me/a b.ts:42:3"],
    ["file://localhost/tmp/a", "/tmp/a"], ["file:///C:/work/a.ts", "C:/work/a.ts"],
  ])("识别 %s", (raw, path) => expect(parseMarkdownLocalPath(raw, true)).toBe(path));

  it.each([
    "foo.ts:42", "./foo.ts", "../foo.ts", "https://example.com/a.ts:42", "npm run test", "/tmp/a --force",
    "//server/share", "\\\\server\\share", "file://remote/tmp/a", "file:////server/share",
    "file:///tmp/a%00.txt", "file:///tmp/%ZZ", "file:///tmp/a?query", "file:///tmp/a#L2", "/tmp/a\nrm -rf /",
  ])("行内代码不误认 %s", (raw) => expect(parseMarkdownLocalPath(raw, true)).toBeNull());

  it.each(["javascript:alert(1)", "java\nscript:alert(1)", "data:text/html,test", "vbscript:test", "ftp://example.com",
    "//example.com", "https://", "https://user:pass@example.com", "mailto:a@b.com?body=%0aInjected", "#anchor",
  ])("拒绝协议或目标 %s", (raw) => expect(classifyMarkdownLink(raw)).toEqual({ kind: "blocked" }));

  it.each(["https://example.com/a?q=1", "http://localhost:3000", "mailto:me@example.com?subject=hello", "HTTPS://example.com"])(
    "允许外链 %s", (raw) => expect(classifyMarkdownLink(raw)).toEqual({ kind: "external", url: raw }),
  );
  it("本地链接允许文件名空格，但不自动识别为行内命令", () => {
    expect(classifyMarkdownLink("/tmp/my file.txt")).toEqual({ kind: "local", path: "/tmp/my file.txt" });
    expect(parseMarkdownLocalPath("/tmp/my file.txt", true)).toBeNull();
  });
});

function actions() {
  return {
    host: { isLocal: true, hostId: "local", rpcHostId: "local" },
    openExternal: vi.fn(async (_url: string) => {}),
    openLocal: vi.fn(async (_input: { path: string }) => ({ ok: true, code: "ok" })),
    copy: vi.fn(async (_value: string) => {}), notify: vi.fn(),
    text: (key: string, params?: { reason: string }) => params ? `${key}: ${params.reason}` : key,
  };
}

describe("Markdown 打开与降级", () => {
  it("只有显式本机且消息/RPC 宿主一致才能打开", () => {
    expect(canOpenMarkdownLocalPath(null)).toBe(false);
    expect(canOpenMarkdownLocalPath({ isLocal: true, hostId: "", rpcHostId: "" })).toBe(false);
    expect(canOpenMarkdownLocalPath({ isLocal: true, hostId: "remote", rpcHostId: "local" })).toBe(false);
    expect(canOpenMarkdownLocalPath({ isLocal: false, hostId: "remote", rpcHostId: "remote" })).toBe(false);
    expect(canOpenMarkdownLocalPath(actions().host)).toBe(true);
  });
  it("未知本机等待明确确认，且授权不会改变 canOpen 或后续点击", async () => {
    let decide!: (confirmed: boolean) => void;
    const confirmLocal = vi.fn(() => new Promise<boolean>(resolve => { decide = resolve; }));
    const host = { isLocal: null, hostId: "local", rpcHostId: "local", confirmLocal };
    const a = { ...actions(), host };
    const pending = activateMarkdownLink(classifyMarkdownLink("/tmp/a.ts:42"), a);
    expect(confirmLocal).toHaveBeenCalledOnce();
    expect(a.openLocal).not.toHaveBeenCalled();
    expect(canOpenMarkdownLocalPath(host)).toBe(false);
    decide(true);
    await pending;
    expect(a.openLocal).toHaveBeenCalledExactlyOnceWith({ path: "/tmp/a.ts:42" });
    expect(host.isLocal).toBeNull();
    expect(canOpenMarkdownLocalPath(host)).toBe(false);
    const next = activateMarkdownLink(classifyMarkdownLink("/tmp/b.ts"), a);
    expect(confirmLocal).toHaveBeenCalledTimes(2);
    decide(false);
    await next;
    expect(a.openLocal).toHaveBeenCalledTimes(1);
    expect(a.copy).not.toHaveBeenCalled();
  });
  it("取消确认无 RPC、复制和提示副作用", async () => {
    const a = { ...actions(), host: { isLocal: null, hostId: "local", rpcHostId: "local", confirmLocal: vi.fn(async () => false) } };
    await activateMarkdownLink(classifyMarkdownLink("/tmp/a"), a);
    expect(a.host.confirmLocal).toHaveBeenCalledOnce();
    expect(a.openLocal).not.toHaveBeenCalled(); expect(a.copy).not.toHaveBeenCalled(); expect(a.notify).not.toHaveBeenCalled();
  });
  it("确认异常安全终止并提示，不产生未处理拒绝", async () => {
    const a = { ...actions(), host: { isLocal: null, hostId: "local", rpcHostId: "local", confirmLocal: vi.fn(async () => { throw new Error("dialog failed"); }) } };
    await activateMarkdownLink(classifyMarkdownLink("/tmp/a"), a);
    expect(a.openLocal).not.toHaveBeenCalled(); expect(a.copy).not.toHaveBeenCalled();
    expect(a.notify).toHaveBeenCalledWith("markdown.localUnavailable");
  });
  it.each([
    { isLocal: false, hostId: "local", rpcHostId: "local" },
    { isLocal: null, hostId: "remote", rpcHostId: "local" },
    { isLocal: null, hostId: "", rpcHostId: "" },
  ])("已知远程、不匹配或空宿主不能通过确认绕过：%j", async (context) => {
    const confirmLocal = vi.fn(async () => true);
    const a = { ...actions(), host: { ...context, confirmLocal } };
    await activateMarkdownLink(classifyMarkdownLink("/tmp/a"), a);
    expect(confirmLocal).not.toHaveBeenCalled(); expect(a.openLocal).not.toHaveBeenCalled();
    expect(a.copy).toHaveBeenCalledWith("/tmp/a");
  });
  it("未知设备缺少确认回调时仍安全复制", async () => {
    const a = { ...actions(), host: { isLocal: null, hostId: "local", rpcHostId: "local" } };
    await activateMarkdownLink(classifyMarkdownLink("/tmp/a"), a);
    expect(a.openLocal).not.toHaveBeenCalled(); expect(a.copy).toHaveBeenCalledWith("/tmp/a");
  });
  it("已确认本机、外链和危险链接不额外请求确认", async () => {
    const confirmLocal = vi.fn(async () => true);
    const a = { ...actions(), host: { isLocal: true, hostId: "local", rpcHostId: "local", confirmLocal } };
    await activateMarkdownLink(classifyMarkdownLink("/tmp/a"), a);
    const unknown = { ...a, host: { ...a.host, isLocal: null } };
    await activateMarkdownLink(classifyMarkdownLink("https://example.com"), unknown);
    await activateMarkdownLink(classifyMarkdownLink("javascript:alert(1)"), unknown);
    expect(confirmLocal).not.toHaveBeenCalled(); expect(a.openLocal).toHaveBeenCalledOnce();
  });
  it("保留可能属于文件名的行列后缀，使用结构化 RPC 参数", async () => {
    const a = actions();
    await activateMarkdownLink(classifyMarkdownLink("/tmp/a.ts:42:3"), a);
    expect(a.openLocal).toHaveBeenCalledExactlyOnceWith({ path: "/tmp/a.ts:42:3" });
    expect(a.copy).not.toHaveBeenCalled();
  });
  it.each([null, { isLocal: false, hostId: "remote", rpcHostId: "remote" },
    { isLocal: true, hostId: "remote", rpcHostId: "local" }])("未知/远程宿主绝不调用本机 RPC", async (host) => {
    const a = { ...actions(), host };
    await activateMarkdownLink(classifyMarkdownLink("/tmp/a.ts"), a);
    expect(a.openLocal).not.toHaveBeenCalled();
    expect(a.copy).toHaveBeenCalledWith("/tmp/a.ts");
    expect(a.notify).toHaveBeenCalledWith(expect.stringContaining("markdown.copiedPath"));
  });
  it("不存在文件提供明确反馈并复制路径", async () => {
    const a = actions(); a.openLocal.mockResolvedValue({ ok: false, code: "not_found" });
    await activateMarkdownLink(classifyMarkdownLink("/tmp/missing"), a);
    expect(a.notify).toHaveBeenCalledWith("markdown.copiedPath: markdown.localNotFound");
  });
  it("RPC 抛错与复制失败均有反馈", async () => {
    const a = actions(); a.openLocal.mockRejectedValue(new Error("offline")); a.copy.mockRejectedValue(new Error("denied"));
    await activateMarkdownLink(classifyMarkdownLink("/tmp/a"), a);
    expect(a.notify).toHaveBeenCalledWith(expect.stringContaining("markdown.copyFailed"));
  });
  it("外链打开失败复制回退；危险链接不触发任何打开或复制", async () => {
    const a = actions(); a.openExternal.mockRejectedValue(new Error("denied"));
    await activateMarkdownLink(classifyMarkdownLink("https://example.com"), a);
    expect(a.copy).toHaveBeenCalledWith("https://example.com");
    a.copy.mockClear(); a.openExternal.mockClear();
    await activateMarkdownLink(classifyMarkdownLink("javascript:alert(1)"), a);
    expect(a.openExternal).not.toHaveBeenCalled(); expect(a.openLocal).not.toHaveBeenCalled(); expect(a.copy).not.toHaveBeenCalled();
  });
});

const labels = { openLocal: "点击打开本地文件", localLabel: (path: string) => `打开本地文件：${path}` };

// 最小 DOM 替身执行真实监听器与属性处理，而不是对源码字符串作断言。
class Element {
  attrs = new Map<string, string>();
  children: Element[] = [];
  parentElement: Element | null = null;
  listeners = new Map<string, (e: ReturnType<typeof event>) => void>();
  constructor(public tag: string, public textContent = "") {}
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  contains(node: unknown): boolean { return this === node || this.children.some(child => child.contains(node)); }
  closest(selector: string): Element | null {
    if (selector.split(",").some(s => s.trim() === this.tag || (s.trim() === "[data-pbot-local-path]" && this.attrs.has("data-pbot-local-path")))) return this;
    return this.parentElement?.closest(selector) ?? null;
  }
  querySelectorAll(_selector: string): Element[] { return this.children.flatMap(child => [child, ...child.querySelectorAll(_selector)]); }
  append(child: Element) { child.parentElement = this; this.children.push(child); return child; }
  addEventListener(type: string, listener: (e: ReturnType<typeof event>) => void) { this.listeners.set(type, listener); }
  removeEventListener(type: string, listener: (e: ReturnType<typeof event>) => void) { if (this.listeners.get(type) === listener) this.listeners.delete(type); }
}
function event(target: Element, key?: string) {
  return { target, key, preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn() };
}

describe("Web 捕获、安全键盘行为与流式清理", () => {
  it("拦截外链、危险协议与本地路径，代码块保持不可点击", () => {
    const root = new Element("div");
    const link = root.append(new Element("a")); link.setAttribute("href", "https://example.com");
    const unsafe = root.append(new Element("a")); unsafe.setAttribute("href", "javascript:alert(1)");
    const path = root.append(new Element("code", "/tmp/file.ts:12"));
    const pre = root.append(new Element("pre")); const block = pre.append(new Element("code", "/tmp/code.ts"));
    const activate = vi.fn(); const dispose = listenForMarkdownLinks(root, activate, labels);
    expect(unsafe.getAttribute("href")).toBeNull();
    expect(path.getAttribute("tabindex")).toBe("0"); expect(path.getAttribute("title")).toBe("点击打开本地文件");
    expect(block.getAttribute("tabindex")).toBeNull();
    const enter = event(path, "Enter"); root.listeners.get("keydown")!(enter);
    expect(enter.preventDefault).toHaveBeenCalled(); expect(activate).toHaveBeenLastCalledWith({ kind: "local", path: "/tmp/file.ts:12" });
    root.listeners.get("keydown")!(event(path, " ")); expect(activate).toHaveBeenCalledTimes(2);
    root.listeners.get("click")!(event(link)); expect(activate).toHaveBeenLastCalledWith({ kind: "external", url: "https://example.com" });
    root.listeners.get("auxclick")!(event(unsafe)); expect(activate).toHaveBeenLastCalledWith({ kind: "blocked" });
    root.listeners.get("click")!(event(block)); expect(activate).toHaveBeenCalledTimes(4);
    dispose(); expect(root.listeners.size).toBe(0); expect(path.getAttribute("tabindex")).toBeNull();
    expect(unsafe.getAttribute("href")).toBe("javascript:alert(1)");
  });
  it("监听流式新增节点，文本不再是路径时撤销装饰，并断开观察器", () => {
    let refresh = () => {}; const disconnect = vi.fn();
    vi.stubGlobal("MutationObserver", class {
      constructor(cb: () => void) { refresh = cb; }
      observe() {} disconnect = disconnect;
    });
    const root = new Element("div"); const dispose = listenForMarkdownLinks(root, vi.fn(), labels);
    const code = root.append(new Element("code", "/tmp/new")); refresh();
    expect(code.getAttribute("role")).toBe("link");
    code.textContent = "npm run test"; refresh(); expect(code.getAttribute("role")).toBeNull();
    dispose(); expect(disconnect).toHaveBeenCalledOnce();
  });
  it("拖动选中文本不触发本地打开；重复按键和外部节点不触发", () => {
    vi.stubGlobal("window", { getSelection: () => ({ isCollapsed: false, toString: () => "选区" }) });
    const root = new Element("div"); const path = root.append(new Element("code", "/tmp/a"));
    const activate = vi.fn(); const dispose = listenForMarkdownLinks(root, activate, labels);
    root.listeners.get("click")!(event(path));
    root.listeners.get("keydown")!({ ...event(path, "Enter"), repeat: true } as ReturnType<typeof event>);
    root.listeners.get("keydown")!(event(new Element("a"), "Enter"));
    expect(activate).not.toHaveBeenCalled(); dispose();
  });
});

describe("Markdown 组件 RPC 集成", () => {
  it("实际使用共享 RPC；provider 与单条消息覆盖都不能绕过远程保护", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocked.openLocal.mockClear(); mocked.copy.mockClear(); mocked.useRpc.mockClear();
    const root = new Element("div"); const code = root.append(new Element("code", "/tmp/integration.ts"));
    const colors = { border: "border", surface1: "s1", surface2: "s2", foreground: "fg", foregroundMuted: "muted", accent: "accent" } as never;
    let renderer: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(MarkdownHostProvider, {
        value: { isLocal: true, hostId: "local", rpcHostId: "local" },
      }, createElement(Markdown, { colors, text: "`/tmp/integration.ts`" })), { createNodeMock: () => root });
    });
    expect(mocked.useRpc).toHaveBeenCalledWith(openLocalPathRpc);
    await act(async () => { root.listeners.get("keydown")!(event(code, "Enter")); });
    expect(mocked.openLocal).toHaveBeenCalledExactlyOnceWith({ path: "/tmp/integration.ts" });
    await act(async () => {
      renderer!.update(createElement(MarkdownHostProvider, {
        value: { isLocal: true, hostId: "local", rpcHostId: "local" },
      }, createElement(Markdown, { colors, text: "`/tmp/integration.ts`", hostContext: null })));
    });
    await act(async () => { root.listeners.get("click")!(event(code)); });
    expect(mocked.openLocal).toHaveBeenCalledTimes(1); expect(mocked.copy).toHaveBeenCalledWith("/tmp/integration.ts");
    await act(async () => { renderer!.unmount(); });
    expect(root.listeners.size).toBe(0);
  });
});

describe("Markdown 主题排版", () => {
  it("真实注入样式，主题切换更新同一节点，不重复追加", () => {
    const styles: { id: string; textContent: string }[] = [];
    vi.stubGlobal("document", {
      createElement: () => ({ id: "", textContent: "" }), getElementById: (id: string) => styles.find(s => s.id === id),
      head: { appendChild: (node: typeof styles[number]) => styles.push(node) },
    });
    const colors = { border: "var(--border)", surface1: "var(--surface1)", surface2: "var(--surface2)", foreground: "var(--foreground)", foregroundMuted: "var(--muted)", accent: "var(--accent)" };
    ensureMarkdownStyle(colors); ensureMarkdownStyle({ ...colors, surface2: "var(--light-surface2)" });
    expect(styles).toHaveLength(1);
    const css = styles[0]!.textContent;
    expect(css).toContain("line-height: 1.65"); expect(css).toContain("padding: 10px 14px");
    expect(css).toContain("background: var(--light-surface2)"); expect(css).toContain(":focus-visible");
    expect(css).toContain("margin-top: 0"); expect(css).toContain("margin-bottom: 0");
    expect(css).not.toMatch(/#[\da-f]{3,8}\b/i);
  });
});
