import { describe, expect, it, vi } from "vitest";
import { blockChatSends, isChatSendBlocked, runChatSend, runChatSendAcross, unblockChatSends } from "../client/chat/composer/deletion";
import { GroupDraftStore } from "../client/group/drafts";

describe("v5.3 删除中的异步收敛", () => {
  it("阻止新发送并等待在途请求结束后才允许删除继续", async () => {
    let finish!: () => void;
    const send = runChatSend("deleting", () => new Promise<void>((resolve) => { finish = resolve; }), "已删除");
    let settled = false;
    const deletion = blockChatSends("deleting").then(() => { settled = true; });
    expect(isChatSendBlocked("deleting")).toBe(true);
    const action = vi.fn(async () => {});
    await expect(runChatSend("deleting", action, "已删除")).rejects.toThrow("已删除");
    expect(action).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    finish();
    await send;
    await deletion;
    expect(settled).toBe(true);
    unblockChatSends("deleting");
    await runChatSend("deleting", action, "已删除");
    expect(action).toHaveBeenCalledOnce();
  });
  it("转交同时登记来源和目标，删除目标会等待在途转交结束", async () => {
    let finish!: () => void;
    const sending = runChatSendAcross(["transfer-source", "transfer-target"], () => new Promise<void>(resolve => { finish = resolve; }), "已删除");
    let deleteReady = false;
    const deletion = blockChatSends("transfer-target").then(() => { deleteReady = true; });
    await Promise.resolve();
    expect(deleteReady).toBe(false);
    const nextTransfer = vi.fn(async () => {});
    await expect(runChatSendAcross(["transfer-source", "transfer-target"], nextTransfer, "已删除")).rejects.toThrow("已删除");
    expect(nextTransfer).not.toHaveBeenCalled();
    finish();
    await sending;
    await deletion;
    expect(deleteReady).toBe(true);
    unblockChatSends("transfer-target");
  });
  it("删除群后晚到的发送失败不能重新创建草稿", async () => {
    const store = new GroupDraftStore();
    store.patch("group", { text: "消息" });
    let fail!: (error: Error) => void;
    const sending = store.send("group", () => new Promise<void>((_resolve, reject) => { fail = reject; }));
    store.delete("group");
    fail(new Error("晚到失败"));
    await expect(sending).rejects.toThrow("晚到失败");
    expect(store.read("group")).toMatchObject({ text: "", sending: false, attachments: [] });
  });
});
