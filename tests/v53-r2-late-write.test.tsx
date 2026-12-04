import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTheme } from "@getpaseo/plugin";
import { DEFAULT_BOT_LIST_UI, type Bot, type BotSettingsValues } from "../shared/bot";
import type { MessageBookmark } from "../shared/bookmarks";
import { addDeletedChatKey } from "../shared/chat";
import { ComposerDraftStore } from "../client/chat/composer/draft-store";
import { composerDraftKey } from "../client/chat/composer/logic";
import { archiveAndPersistDeletedChat, deleteChatUi } from "../client/lib/delete-chat";
import { blockChatSends, unblockChatSends } from "../client/chat/composer/deletion";

const state = vi.hoisted(() => ({
  settings: {} as any,
  store: null as any,
  paste: null as any,
  upload: vi.fn(),
  toast: { show: vi.fn(), error: vi.fn() },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web" }, ActivityIndicator: "ActivityIndicator", Pressable: "Pressable", Text: "Text", View: "View",
  useWindowDimensions: () => ({ width: 1200, height: 800 }),
}));
vi.mock("@getpaseo/plugin/client", () => ({ useSettings: () => state.settings, useRpc: () => state.upload }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon", Modal: Object.assign("Modal", { Content: "ModalContent" }), SettingsAction: "SettingsAction",
  SettingsCard: "SettingsCard", SettingsRow: "SettingsRow", SettingsSection: "SettingsSection", SettingsInput: "SettingsInput",
  TextInput: "TextInput", useToast: () => state.toast,
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: [] }), useQueryClient: () => ({}) }));
vi.mock("../client/native", () => ({
  nativeTokens: () => ({}), errorText: String, placeholderColor: () => "gray", useHover: () => ({}), CONTENT_MAX_WIDTH: 900,
}));
vi.mock("../client/i18n", () => ({ useI18n: () => ({ t: (key: string) => key, bi: (_en: string, zh: string) => zh }) }));
vi.mock("../client/data", () => ({ useDeletedChatKeys: () => () => state.settings.values.ui.deletedChatKeys }));
vi.mock("../client/chat/composer/storage", () => ({ useSendBehavior: () => "steer" }));
vi.mock("../client/chat/composer/drafts", async (original) => ({
  ...await original<typeof import("../client/chat/composer/drafts")>(), useDraftStore: () => state.store,
}));
vi.mock("../client/chat/composer/height", () => ({ useInputHeight: () => ({}) }));
vi.mock("../client/ui/Menu", () => ({ useMenu: () => ({}), measureAnchor: vi.fn() }));
vi.mock("../client/keyboard", () => ({ homeIndicatorInset: () => 0 }));
vi.mock("../client/AttachmentPill", () => ({ AttachmentPill: "AttachmentPill", PendingAttachmentPill: "PendingAttachmentPill" }));
vi.mock("../client/Avatar", () => ({ Avatar: "Avatar" }));
vi.mock("../client/chat/composer/ModelPicker", () => ({ ModelPicker: "ModelPicker" }));
vi.mock("../client/web", () => ({
  domNode: () => null, focusWithRetries: () => () => {}, surfaceIsVisible: () => true,
  listenForImagePaste: (_node: unknown, callback: unknown) => { state.paste = callback; return () => {}; },
  listenForFileDrop: () => () => {}, decodeUtf8: (text: string) => Buffer.from(text, "base64").toString("utf8"),
}));

import { Composer } from "../client/chat/Composer";
import { useMessageBookmarks } from "../client/chat/Bookmarks";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const host = "r2-host";
const bot = { id: "r2-bot", name: "测试", contactBots: "ask" } as Bot;
const colors = {} as PluginTheme["colors"];
let tree: ReactTestRenderer | undefined;
let serial = 0;
let chat: string;
let persisted: Record<string, string>;
let bookmarks: ReturnType<typeof useMessageBookmarks>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function BookmarkHarness() {
  bookmarks = useMessageBookmarks(bot.id, host, chat);
  return null;
}
function entry(hostId = host): MessageBookmark {
  return { botId: bot.id, hostId, chatId: chat, rowKey: "e1", role: "assistant", chatTitle: "测试", messageAt: 1, createdAt: "2026-01-01T00:00:00.000Z" };
}
async function mountComposer() {
  await act(async () => {
    tree = create(createElement(Composer, {
      colors, bot, host: { key: host, isLocal: true, api: {} } as any, agentId: chat,
      running: false, layout: { compact: false } as any, keyboardOpen: false, onStart: async () => {},
    }));
  });
}
function pasteFile(read: Promise<string>, name = "late.txt", mimeType = "text/plain") {
  state.paste([{ name, mimeType, size: 4, readBase64: () => read }]);
}
async function deleteDraft() {
  const key = composerDraftKey(host, bot.id, chat);
  await blockChatSends(key);
  const cleaned = deleteChatUi({ ui: state.settings.values.ui, bookmarks: [], hostKey: host, botId: bot.id, chatId: chat });
  state.settings.values = { ...state.settings.values, ...cleaned };
  state.store.set(key, null);
  await state.store.flush();
}
async function expectAbsent() {
  await state.store.flush();
  const key = composerDraftKey(host, bot.id, chat);
  expect(state.store.get(key)).toBeNull();
  expect(JSON.parse(persisted["@paseo-bots:composer-drafts"] ?? "{}")[key]).toBeUndefined();
}

beforeEach(() => {
  vi.clearAllMocks();
  chat = `r2-late-${++serial}`;
  persisted = {};
  state.store = new ComposerDraftStore({
    readItemSync: (key) => persisted[key] ?? null,
    readItem: async (key) => persisted[key] ?? null,
    writeItem: async (key, value) => { persisted[key] = value; },
    subscribe: () => () => {},
  });
  state.settings = { status: "ready", revision: 1, values: { bots: [], bookmarks: [], ui: { ...DEFAULT_BOT_LIST_UI } },
    save: vi.fn(async (values: BotSettingsValues) => { state.settings.values = values; return true; }), reload: vi.fn(async () => {}) };
});
afterEach(async () => {
  if (tree) await act(async () => { tree!.unmount(); });
  tree = undefined;
  await state.store.flush();
  unblockChatSends(composerDraftKey(host, bot.id, chat));
});

describe("R2-D7 最终写入防护", () => {
  it.each([false, true])("书签提交冲突后晚到：%s 表示仅 pending，不能复活或提示已收藏", async (pendingOnly) => {
    const firstSave = deferred<boolean>();
    state.settings.save.mockImplementationOnce(() => firstSave.promise);
    await act(async () => { tree = create(createElement(BookmarkHarness)); });
    let change!: Promise<void>;
    await act(async () => { change = bookmarks.change(entry(), true); });
    expect(state.settings.save).toHaveBeenCalledOnce();
    if (pendingOnly) {
      await expect(archiveAndPersistDeletedChat({ hostKey: host, chatId: chat, archive: async () => {}, purge: async () => {}, save: async () => false })).rejects.toThrow();
    } else {
      state.settings = { ...state.settings, revision: 2, values: { ...state.settings.values, ui: { ...DEFAULT_BOT_LIST_UI,
        deletedChatKeys: addDeletedChatKey([], host, chat) } } };
    }
    await act(async () => { tree!.update(createElement(BookmarkHarness)); });
    await act(async () => { firstSave.resolve(false); await change; });
    expect(state.settings.values.bookmarks).toEqual([]);
    expect(state.toast.show).not.toHaveBeenCalled();
  });

  it("正常书签及不同宿主同 ID 不受墓碑影响", async () => {
    state.settings.values.ui.deletedChatKeys = addDeletedChatKey([], "another-host", chat);
    await act(async () => { tree = create(createElement(BookmarkHarness)); });
    await act(async () => { await bookmarks.change(entry(), true); });
    expect(state.settings.values.bookmarks).toHaveLength(1);
    await act(async () => { await bookmarks.change(entry(), false); });
    expect(state.settings.values.bookmarks).toEqual([]);
  });

  it.each([false, true])("附件读完晚于删除，组件卸载=%s，不重建持久化草稿", async (unmount) => {
    await mountComposer();
    const read = deferred<string>();
    await act(async () => { pasteFile(read.promise); });
    await act(async () => { await deleteDraft(); if (unmount) { tree!.unmount(); tree = undefined; } });
    await act(async () => { read.resolve("bGF0ZQ=="); });
    await expectAbsent();
  });

  it("上传 RPC 晚到及删除失败后解封，都不能让旧附件写回", async () => {
    await mountComposer();
    const upload = deferred<{ path: string; size: number }>();
    state.upload.mockReturnValueOnce(upload.promise);
    await act(async () => { pasteFile(Promise.resolve("ZGF0YQ=="), "late.pdf", "application/pdf"); });
    expect(state.upload).toHaveBeenCalledOnce();
    await act(async () => { await blockChatSends(composerDraftKey(host, bot.id, chat)); });
    unblockChatSends(composerDraftKey(host, bot.id, chat));
    await act(async () => { upload.resolve({ path: "/fake/late.pdf", size: 4 }); });
    await expectAbsent();
    // 解封后的新附件仍可正常写入。
    await act(async () => { pasteFile(Promise.resolve("bmV3")); });
    await state.store.flush();
    expect(state.store.get(composerDraftKey(host, bot.id, chat))?.attachments).toHaveLength(1);
  });

  it("存储载入期间删除，最终 mutation 回调不能写回", async () => {
    await mountComposer();
    const read = deferred<string>();
    await act(async () => { pasteFile(read.promise); tree!.unmount(); tree = undefined; });
    const load = deferred<void>();
    const loadSpy = vi.spyOn(state.store, "load").mockImplementationOnce(() => load.promise);
    await act(async () => { read.resolve("bGF0ZQ=="); });
    expect(loadSpy).toHaveBeenCalledOnce();
    await deleteDraft();
    await act(async () => { load.resolve(); });
    await expectAbsent();
  });

  it("仅有最新墓碑而无本地封锁时仍拦截晚到附件", async () => {
    await mountComposer();
    const read = deferred<string>();
    await act(async () => { pasteFile(read.promise); });
    state.settings.values.ui.deletedChatKeys = addDeletedChatKey([], host, chat);
    await act(async () => { read.resolve("bGF0ZQ=="); });
    await expectAbsent();
  });

  it("不同宿主同 ID 的墓碑不影响正常附件持久化", async () => {
    state.settings.values.ui.deletedChatKeys = addDeletedChatKey([], "another-host", chat);
    await mountComposer();
    await act(async () => { pasteFile(Promise.resolve("bmV3")); });
    await state.store.flush();
    const key = composerDraftKey(host, bot.id, chat);
    expect(JSON.parse(persisted["@paseo-bots:composer-drafts"]!)[key].attachments).toHaveLength(1);
  });

  it("另一视图只有 pending 删除记录时，也阻止附件持久化", async () => {
    await mountComposer();
    const read = deferred<string>();
    await act(async () => { pasteFile(read.promise); });
    await expect(archiveAndPersistDeletedChat({ hostKey: host, chatId: chat, archive: async () => {}, purge: async () => {}, save: async () => false })).rejects.toThrow();
    await act(async () => { read.resolve("bGF0ZQ=="); });
    await expectAbsent();
  });
});
