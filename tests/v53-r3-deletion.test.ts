import { beforeEach, expect, it, vi } from "vitest";
import { DeviceStore, type DeviceSettingsSnapshot } from "../client/device-store";

let deletion: typeof import("../client/lib/delete-chat");
beforeEach(async () => {
  vi.resetModules();
  deletion = await import("../client/lib/delete-chat");
});
const key = "@paseo-bots:pending-chat-deletions:A";
const previous = { hostKey: "A", botId: "bot", chatId: "X", needsSave: true, needsPurge: false };

it("冷启动删除 Y 只记录增量，迟到设备快照中的 X 与 Y 按键合并", async () => {
  const store = new DeviceStore();
  const save = vi.fn(async () => true);
  const binding = deletion.bindChatDeletionStorage("A", store);
  const archive = vi.fn(async () => {});
  await expect(deletion.archiveAndPersistDeletedChat({ hostKey: "A", botId: "bot", chatId: "Y", archive,
    purge: async () => ({ ok: true, skipped: false }), save: async () => false,
  })).rejects.toThrow("删除记录尚未保存");
  expect(store.readItemSync(key)).toBeNull();
  const state: DeviceSettingsSnapshot = { status: "ready", revision: "1", values: { items: {
    [key]: { value: JSON.stringify([previous]), updatedAt: 1 },
  } }, save, reload: async () => {} };
  store.update(state);
  await binding;
  await store.flush();
  const merged = JSON.parse(store.readItemSync(key)!);
  expect(merged).toEqual(expect.arrayContaining([previous, expect.objectContaining({ chatId: "Y", needsSave: true })]));
  expect(merged).toHaveLength(2);
  expect(deletion.getPendingChatDeletions("A")).toEqual(merged);
  expect(archive).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ items: expect.objectContaining({ [key]: expect.objectContaining({ value: JSON.stringify(merged) }) }) }), "1");
});

it("冷启动已完成的 X 不被迟到快照复活，未处理 Y 仍保留", async () => {
  const store = new DeviceStore();
  const binding = deletion.bindChatDeletionStorage("A", store);
  await deletion.archiveAndPersistDeletedChat({ hostKey: "A", botId: "bot", chatId: "X", archive: async () => {},
    purge: async () => ({ ok: true, skipped: false }), save: async () => true,
  });
  store.update({ status: "ready", revision: "1", values: { items: {
    [key]: { value: JSON.stringify([previous, { ...previous, chatId: "Y" }]), updatedAt: 1 },
  } }, save: async () => true, reload: async () => {} });
  await binding;
  expect(deletion.getPendingChatDeletions("A").map(entry => entry.chatId)).toEqual(["Y"]);
  expect(JSON.parse(store.readItemSync(key)!)).toEqual([{ ...previous, chatId: "Y" }]);
});

it.each([undefined, {}, { ok: false, skipped: false }, { ok: true }, { ok: true, skipped: null }])("未收到明确清理确认时不销掉待办：%j", async result => {
  await expect(deletion.archiveAndPersistDeletedChat({ hostKey: "A", botId: "bot", chatId: "X",
    archive: async () => {}, purge: async () => result, save: async () => true,
  })).rejects.toThrow("历史记录尚未清理");
  expect(deletion.getPendingChatDeletions("A")).toEqual([expect.objectContaining({ needsPurge: true, needsSave: false })]);
});

it("同宿主 skipped:true 必须保留 needsPurge，多次重试不再归档或保存", async () => {
  const archive = vi.fn(async () => {});
  const save = vi.fn(async () => true);
  const purge = vi.fn().mockResolvedValueOnce({ ok: true, skipped: true })
    .mockResolvedValueOnce({ ok: true, skipped: true }).mockResolvedValueOnce({ ok: true, skipped: false });
  const input = { hostKey: "A", botId: "bot", chatId: "X", archive, purge, save };
  await expect(deletion.archiveAndPersistDeletedChat(input)).rejects.toThrow("历史记录尚未清理");
  expect(deletion.getPendingChatDeletions("A")).toEqual([{ ...previous, needsSave: false, needsPurge: true, title: undefined }]);
  await expect(deletion.archiveAndPersistDeletedChat(input)).rejects.toThrow("历史记录尚未清理");
  await deletion.archiveAndPersistDeletedChat(input);
  expect(archive).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(purge).toHaveBeenCalledTimes(3);
  expect(deletion.getPendingChatDeletions("A")).toEqual([]);
});
