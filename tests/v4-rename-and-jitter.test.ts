import { afterEach, describe, expect, it, vi } from "vitest";
import { BotListUiSchema, DEFAULT_BOT_LIST_UI } from "../shared/bot";
import { chatTitleKey, MAX_TITLE_CHARS, normalizeChatTitle, resolveChatTitle, setChatTitleOverride } from "../shared/chat";
import { applyPendingChatTitles, mergeSidebarUi } from "../client/ui-state";
import { chatMenuEntries } from "../client/BotDialogs";

const platform = vi.hoisted(() => ({
  OS: "web",
  select: (options: Record<string, unknown>) => options.web ?? options.default,
}));
vi.mock("react-native", () => ({
  Platform: platform,
  ActivityIndicator: "ActivityIndicator",
  Animated: { Value: class { setValue() {} }, View: "AnimatedView", timing: () => ({ start: () => {}, stop: () => {} }) },
  Image: "Image",
  Linking: { openURL: vi.fn() },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 1200, height: 800 }),
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  NativeModules: {},
  TurboModuleRegistry: { get: () => null },
}));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => vi.fn(), useSettings: () => ({ status: "loading" }) }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyText: vi.fn(),
  Icon: "Icon",
  Modal: Object.assign("Modal", { Content: "ModalContent" }),
  SettingsAction: "SettingsAction",
  SettingsCard: "SettingsCard",
  SettingsSwitch: "SettingsSwitch",
  TextInput: "TextInput",
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));

afterEach(() => {
  platform.OS = "web";
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("v4 P0-1: chat rename schema, helpers and menu", () => {
  it("parses BotListUiSchema backward-compatibly with default empty chatTitles", () => {
    expect(BotListUiSchema.parse({})).toMatchObject({ chatTitles: {} });
    expect(DEFAULT_BOT_LIST_UI.chatTitles).toEqual({});
    const parsed = BotListUiSchema.parse({
      chatTitles: { "local:chat-1": "项目排期讨论" },
    });
    expect(parsed.chatTitles).toEqual({ "local:chat-1": "项目排期讨论" });
  });

  it("preserves persisted chatTitles in mergeSidebarUi so stale windows cannot wipe saved titles, and applies key-level pending overrides", () => {
    const persisted = BotListUiSchema.parse({
      language: "zh-CN",
      density: "compact",
      chatTitles: { "local:chat-1": "窗口 A 已保存名称" },
    });
    const staleWindowB = BotListUiSchema.parse({
      language: "auto",
      density: "normal",
      collapsed: ["bot-1"],
      chatTitles: {},
    });
    const merged = mergeSidebarUi(persisted, staleWindowB);
    expect(merged.language).toBe("zh-CN");
    expect(merged.density).toBe("compact");
    expect(merged.collapsed).toEqual(["bot-1"]);
    // 普通侧栏折叠操作绝不能用旧快照抹掉另一窗口已保存的 chatTitles
    expect(merged.chatTitles).toEqual({
      "local:chat-1": "窗口 A 已保存名称",
    });

    // 键级乐观覆盖可独立增删目标键，不影响其他键
    const optimistic = applyPendingChatTitles(merged.chatTitles, {
      "remote:chat-2": "新自定义名",
    });
    expect(optimistic).toEqual({
      "local:chat-1": "窗口 A 已保存名称",
      "remote:chat-2": "新自定义名",
    });
    const cleared = applyPendingChatTitles(optimistic, {
      "local:chat-1": null,
    });
    expect(cleared).toEqual({
      "remote:chat-2": "新自定义名",
    });
  });

  it("resolves chat title with priority: custom > displayTitle(native) > fallback, isolated by hostKey", () => {
    const chatTitles = {
      [chatTitleKey("host-a", "chat-1")]: "Host A 定制名",
      [chatTitleKey("host-b", "chat-1")]: "Host B 定制名",
      [chatTitleKey("host-a", "chat-blank")]: "   ",
    };

    // 1. 自定义名称最高优先级且跨宿主机隔离
    expect(resolveChatTitle({ hostKey: "host-a", chatId: "chat-1", nativeTitle: "[Bot] 原生标题", chatTitles, fallback: "新会话" })).toBe("Host A 定制名");
    expect(resolveChatTitle({ hostKey: "host-b", chatId: "chat-1", nativeTitle: "[Bot] 原生标题", chatTitles, fallback: "新会话" })).toBe("Host B 定制名");

    // 2. 空白自定义名称回落原生标题（去 [Bot] 前缀）
    expect(resolveChatTitle({ hostKey: "host-a", chatId: "chat-blank", nativeTitle: "[Tech Lead] 修复构建", chatTitles, fallback: "新会话" })).toBe("修复构建");

    // 3. 无原生标题回落 fallback
    expect(resolveChatTitle({ hostKey: "host-a", chatId: "chat-missing", nativeTitle: "   ", chatTitles, fallback: "新会话" })).toBe("新会话");

    // 4. 空草稿（chatId === null）直接回落原生或 fallback，不读自定义映射
    expect(resolveChatTitle({ hostKey: "host-a", chatId: null, nativeTitle: null, chatTitles, fallback: "新会话" })).toBe("新会话");
  });

  it("sets, truncates, and deletes chat title overrides on empty submit", () => {
    const longName = `  ${"a".repeat(MAX_TITLE_CHARS + 50)}  `;
    expect(normalizeChatTitle(longName)).toHaveLength(MAX_TITLE_CHARS);

    const added = setChatTitleOverride({}, "local", "chat-1", "  联调验证  ");
    expect(added).toEqual({ "local:chat-1": "联调验证" });

    // 清空提交时删除该 key，恢复默认标题
    const cleared = setChatTitleOverride(added, "local", "chat-1", "   ");
    expect(cleared).toEqual({});
    expect("local:chat-1" in cleared).toBe(false);
  });

  it("places rename chat entry at top of chat menu for both active and archived chats", () => {
    const baseActions = {
      pinned: false,
      onRename: vi.fn(),
      onCopyPath: vi.fn(),
      onCopyId: vi.fn(),
      onCopyTranscript: vi.fn(async () => {}),
      onTogglePin: vi.fn(),
      move: null,
      onArchive: vi.fn(async () => {}),
    };

    const active = chatMenuEntries(baseActions);
    expect(active[0]).toMatchObject({ icon: "Pencil" });

    const archived = chatMenuEntries({ ...baseActions, archived: true });
    expect(archived[0]).toMatchObject({ icon: "Pencil" });
  });
});

describe("v4 P0-3: collapse remeasure guard & web list rAF coalescing", () => {
  it("never triggers remeasure when container narrows or jitters within scrollbar width, and remeasures when widened significantly", async () => {
    const {
      evaluateCollapsedWidthRemeasure,
      USER_REMEASURE_COOLDOWN_MS,
      USER_REMEASURE_WIDTH_INCREASE_PX,
    } = await import("../client/chat/stream/rows");

    // 初次记录宽度，不触发重测
    const first = evaluateCollapsedWidthRemeasure({
      prevWidth: null,
      width: 600,
      collapsed: true,
      remeasuring: false,
      lastRemeasuredAt: 0,
      now: 1000,
    });
    expect(first).toEqual({ shouldRemeasure: false, nextWidth: 600, nextRemeasuredAt: 0, cooldownRemainingMs: 0 });

    // 打开右侧 Bot 设置面板（变窄 320px）：绝不触发重测，但更新基线宽度
    const narrowed = evaluateCollapsedWidthRemeasure({
      prevWidth: 600,
      width: 280,
      collapsed: true,
      remeasuring: false,
      lastRemeasuredAt: 0,
      now: 1050,
    });
    expect(narrowed).toEqual({ shouldRemeasure: false, nextWidth: 280, nextRemeasuredAt: 0, cooldownRemainingMs: 0 });

    // 滚动条消失引起 15px 宽度微增（<= 24px）：绝不触发重测，且保持基线宽度
    const jitter = evaluateCollapsedWidthRemeasure({
      prevWidth: 280,
      width: 295,
      collapsed: true,
      remeasuring: false,
      lastRemeasuredAt: 0,
      now: 1080,
    });
    expect(jitter).toEqual({ shouldRemeasure: false, nextWidth: 280, nextRemeasuredAt: 0, cooldownRemainingMs: 0 });

    // 关闭右侧面板（宽度显著增大 > 24px）：允许触发一次重测
    const widened = evaluateCollapsedWidthRemeasure({
      prevWidth: 280,
      width: 280 + USER_REMEASURE_WIDTH_INCREASE_PX + 1,
      collapsed: true,
      remeasuring: false,
      lastRemeasuredAt: 0,
      now: 2000,
    });
    expect(widened.shouldRemeasure).toBe(true);
    expect(widened.nextWidth).toBe(280 + USER_REMEASURE_WIDTH_INCREASE_PX + 1);
    expect(widened.nextRemeasuredAt).toBe(2000);
    expect(widened.cooldownRemainingMs).toBe(0);

    // 冷却期内再次拉宽：返回剩余冷却时间以安排到期补测，不丢失最终宽度
    const cooling = evaluateCollapsedWidthRemeasure({
      prevWidth: widened.nextWidth,
      width: (widened.nextWidth ?? 0) + 80,
      collapsed: true,
      remeasuring: false,
      lastRemeasuredAt: widened.nextRemeasuredAt,
      now: 2000 + USER_REMEASURE_COOLDOWN_MS - 10,
    });
    expect(cooling.shouldRemeasure).toBe(false);
    expect(cooling.cooldownRemainingMs).toBe(10);

    // 已有重测进行中：单次重测锁拦截
    const locked = evaluateCollapsedWidthRemeasure({
      prevWidth: widened.nextWidth,
      width: (widened.nextWidth ?? 0) + 80,
      collapsed: true,
      remeasuring: true,
      lastRemeasuredAt: 0,
      now: 5000,
    });
    expect(locked.shouldRemeasure).toBe(false);
    expect(locked.cooldownRemainingMs).toBe(0);
  });

  it("injects scrollbar-gutter: stable and coalesces watchWebListSize bursts into a single rAF with height guard", async () => {
    const appended: Array<{ id: string; textContent: string | null }> = [];
    vi.stubGlobal("document", {
      getElementById: (id: string) => appended.find((node) => node.id === id) ?? null,
      createElement: () => ({ id: "", textContent: null }),
      head: { appendChild: (node: { id: string; textContent: string | null }) => appended.push(node) },
    });

    const rafQueue: Array<() => void> = [];
    const cancelRaf = vi.fn();
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", cancelRaf);

    let resize!: () => void;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          resize = cb;
        }
        observe() {}
        disconnect() {}
      },
    );

    const attrs = new Map<string, string>();
    const node = {
      scrollHeight: 1000,
      clientHeight: 500,
      firstElementChild: {},
      setAttribute: (name: string, value: string) => attrs.set(name, value),
    };

    const { watchWebListSize } = await import("../client/web");
    const changed = vi.fn();
    const stop = watchWebListSize({ getScrollableNode: () => node }, changed);

    // 注入了 chat-stream scrollbar-gutter: stable 且标记了容器节点
    expect(attrs.get("data-pb-chat-stream")).toBe("true");
    expect(appended.some((style) => style.textContent?.includes('[data-pb-chat-stream="true"]') && style.textContent?.includes("scrollbar-gutter: stable"))).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);

    // 同帧内触发 3 次 ResizeObserver，但高度未变：合并为 1 个 rAF 且因尺寸未变不触发 changed
    resize();
    resize();
    resize();
    expect(rafQueue).toHaveLength(1);
    rafQueue.shift()!();
    expect(changed).toHaveBeenCalledTimes(1);

    // 高度实际变化后，同帧内多次触发仅回调一次
    node.scrollHeight = 1120;
    resize();
    resize();
    expect(rafQueue).toHaveLength(1);
    rafQueue.shift()!();
    expect(changed).toHaveBeenCalledTimes(2);

    // dispose 时取消挂起的 rAF
    node.scrollHeight = 1200;
    resize();
    stop();
    expect(cancelRaf).toHaveBeenCalledTimes(1);
  });
});
