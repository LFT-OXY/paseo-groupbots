import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearOptimisticForTests,
  commitPaneOptimisticReconcile,
  copyOptimisticTo,
  createOptimisticLedger,
  enqueueOptimistic,
  filterUnreconciledOptimistic,
  getConfirmedRealSeqs,
  getDraftStartedChatId,
  getOptimisticMessages,
  handoffOptimistic,
  maxEntrySeq,
  optimisticChatKey,
  pruneConfirmedOptimistic,
  reconcileOptimisticEntries,
  reconcileOptimisticForPane,
  reconcileOptimisticWithLedger,
  recordDraftStarted,
  registerOptimisticPane,
  removeOptimistic,
  subscribeDraftStarted,
  subscribeOptimistic,
  type OptimisticMessage,
} from "../client/chat/optimistic";
import {
  clearSentAttachmentsForTests,
  forgetSent,
  handoffSentAttachments,
  rememberSent,
  sentAttachments,
} from "../client/sent-attachments";
import type { ComposerAttachment } from "../shared/attachments";
import type { StreamEntry } from "../client/chat/stream/model";

function realUser(text: string, seq: number, extra: Record<string, unknown> = {}, at = 1_000): StreamEntry {
  return {
    provider: "claude",
    timestamp: new Date(at).toISOString(),
    seqStart: seq,
    seqEnd: seq,
    item: { type: "user_message", text, ...extra },
  };
}

function pendingMsg(overrides: Partial<OptimisticMessage> = {}): OptimisticMessage {
  return {
    messageId: "msg-1",
    text: "你好世界",
    attachments: [],
    createdAt: 1_000,
    status: "sending",
    baseMaxSeq: 0,
    ...overrides,
  };
}

const sampleImage: ComposerAttachment = {
  kind: "image",
  id: "att-1",
  name: "shot.png",
  mimeType: "image/png",
  size: 128,
  data: "aGVsbG8=",
};

describe("client/chat/optimistic", () => {
  afterEach(() => {
    clearOptimisticForTests();
    clearSentAttachmentsForTests();
  });

  it("enqueues, updates by messageId, notifies subscribers, and removes on rollback", () => {
    const key = optimisticChatKey("local", "bot-a", "chat-1");
    const listener = vi.fn();
    const unsub = subscribeOptimistic(key, listener);

    enqueueOptimistic(key, pendingMsg({ messageId: "m1", text: "第一条" }));
    expect(getOptimisticMessages(key)).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(1);

    // 相同 messageId 覆盖而不是重复追加
    enqueueOptimistic(key, pendingMsg({ messageId: "m1", text: "第一条更新" }));
    expect(getOptimisticMessages(key)).toHaveLength(1);
    expect(getOptimisticMessages(key)[0]!.text).toBe("第一条更新");

    // 失败回滚移除
    removeOptimistic(key, "m1");
    expect(getOptimisticMessages(key)).toEqual([]);
    unsub();
  });

  it("isolates multiple new-chat drafts for the same bot via draftId", () => {
    const keyA = optimisticChatKey("local", "bot-a", null, "draft-A");
    const keyB = optimisticChatKey("local", "bot-a", null, "draft-B");
    expect(keyA).not.toBe(keyB);

    enqueueOptimistic(keyA, pendingMsg({ messageId: "m-a", text: "草稿 A", status: "starting" }));
    expect(getOptimisticMessages(keyA)).toHaveLength(1);
    expect(getOptimisticMessages(keyB)).toEqual([]);
  });

  it("supports H1 two-phase handoff without flashing empty welcome screen", () => {
    const fromKey = optimisticChatKey("local", "bot-a", null, "draft-1");
    const toKey = optimisticChatKey("local", "bot-a", "agent-42");

    enqueueOptimistic(fromKey, pendingMsg({ messageId: "start-1", text: "新建首条", status: "starting" }));

    // 阶段 1：先复制到目标会话键，源键在路由切换前仍然保留
    expect(copyOptimisticTo(fromKey, toKey, "start-1")).toBe(true);
    expect(getOptimisticMessages(fromKey)).toHaveLength(1);
    expect(getOptimisticMessages(toKey)).toMatchObject([{ messageId: "start-1", text: "新建首条", status: "starting" }]);

    // 阶段 2：路由切换完成后再清理源键
    removeOptimistic(fromKey, "start-1");
    expect(getOptimisticMessages(fromKey)).toEqual([]);
    expect(getOptimisticMessages(toKey)).toHaveLength(1);
  });

  it("keeps one-step handoffOptimistic working cleanly", () => {
    const fromKey = optimisticChatKey("local", "bot-a", null);
    const toKey = optimisticChatKey("local", "bot-a", "agent-99");
    enqueueOptimistic(fromKey, pendingMsg({ messageId: "start-2", text: "首条", status: "starting" }));
    handoffOptimistic(fromKey, toKey, "start-2");
    expect(getOptimisticMessages(fromKey)).toEqual([]);
    expect(getOptimisticMessages(toKey)).toHaveLength(1);
  });

  it("appends unreconciled optimistic entries with own attachment snapshots and deduplicates by id", () => {
    const base = [realUser("历史消息", 1, { messageId: "hist-1" })];
    const p1 = pendingMsg({ messageId: "opt-1", text: "刚发的", attachments: [sampleImage], baseMaxSeq: maxEntrySeq(base) });
    const p2 = pendingMsg({ messageId: "opt-2", text: "第二条", attachments: [], baseMaxSeq: maxEntrySeq(base) });

    const appended = reconcileOptimisticEntries(base, [p1, p2]);
    expect(appended).toHaveLength(3);
    expect(appended[1]!.item).toMatchObject({
      type: "user_message",
      text: "刚发的",
      messageId: "opt-1",
      optimisticStatus: "sending",
      optimisticAttachments: [sampleImage],
    });
    expect(appended[2]!.item).toMatchObject({
      type: "user_message",
      text: "第二条",
      messageId: "opt-2",
      optimisticAttachments: [],
    });

    // 真实 timeline 命中 messageId / clientMessageId 时自动剔除，绝不重复
    const withReal = [
      ...base,
      realUser("刚发的", 2, { messageId: "opt-1" }, 1_050),
      realUser("第二条", 3, { clientMessageId: "opt-2" }, 1_100),
    ];
    expect(reconcileOptimisticEntries(withReal, [p1, p2])).toBe(withReal);
    expect(filterUnreconciledOptimistic(withReal, [p1, p2])).toEqual([]);
  });

  it("H2: never eliminates a newly sent message using an older historical message with identical text", () => {
    // 1 秒前历史里已经有相同文本 "继续"（seq=10）
    const history = [realUser("继续", 10, { messageId: "provider-old-id" }, 9_000)];
    const newlySent = pendingMsg({
      messageId: "local-new-id",
      text: "继续",
      createdAt: 10_000,
      baseMaxSeq: maxEntrySeq(history), // 10
    });

    // 历史 seq=10 <= baseMaxSeq(10)，绝不能被误消
    expect(filterUnreconciledOptimistic(history, [newlySent])).toHaveLength(1);
    const mergedBefore = reconcileOptimisticEntries(history, [newlySent]);
    expect(mergedBefore).toHaveLength(2);

    // 新消息真正落盘（seq=11 > baseMaxSeq），哪怕 provider 换了新 id 也能精确 1:1 消除
    const afterPersist = [...history, realUser("继续", 11, { messageId: "provider-new-id" }, 10_200)];
    expect(filterUnreconciledOptimistic(afterPersist, [newlySent])).toEqual([]);
    expect(reconcileOptimisticEntries(afterPersist, [newlySent])).toBe(afterPersist);
  });

  it("H2: consumes each real user_message at most once when two identical pending messages exist", () => {
    const a = pendingMsg({ messageId: "m-a", text: "ping", createdAt: 10_000, baseMaxSeq: 5 });
    const b = pendingMsg({ messageId: "m-b", text: "ping", createdAt: 10_100, baseMaxSeq: 5 });
    const real = [realUser("ping", 6, { messageId: "provider-1" }, 10_050)];

    const remaining = filterUnreconciledOptimistic(real, [a, b]);
    expect(remaining.map((item) => item.messageId)).toEqual(["m-b"]);
  });

  it("H1: notifies other mounted draft replicas when a draft creates a real chatId", () => {
    const fromKey = optimisticChatKey("local", "bot-a", null, "draft-shared");
    const listener = vi.fn();
    const unsub = subscribeDraftStarted(fromKey, listener);

    expect(getDraftStartedChatId(fromKey)).toBeNull();
    recordDraftStarted(fromKey, "agent-77");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getDraftStartedChatId(fromKey)).toBe("agent-77");
    // 重复广播同一 chatId 幂等不重复触发
    recordDraftStarted(fromKey, "agent-77");
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("H2: persistent confirmed seq ledger prevents round-1 confirmed real row from consuming round-2 identical pending text", () => {
    const chatKey = optimisticChatKey("local", "bot-a", "chat-ledger");
    // 第一轮：发送消息 A（文本 "继续"，baseMaxSeq=0）
    const msgA = pendingMsg({ messageId: "m-a", text: "继续", createdAt: 1_000, baseMaxSeq: 0 });
    enqueueOptimistic(chatKey, msgA);

    // 服务端落盘 seq=1（即使 provider 改写了 id，首轮通过文本兜底或精确匹配确认后会将 seq=1 写入跨轮账本）
    const afterA = [realUser("继续", 1, { messageId: "provider-1" }, 1_050)];
    expect(pruneConfirmedOptimistic(chatKey, afterA)).toEqual([]);
    expect(getConfirmedRealSeqs(chatKey)?.has("::1")).toBe(true);

    // 第二轮：发送同文消息 B，即使 baseMaxSeq 仍停留在旧值 0，seq=1 已入账本绝不能误消 B
    const msgB = pendingMsg({ messageId: "m-b", text: "继续", createdAt: 1_200, baseMaxSeq: 0 });
    enqueueOptimistic(chatKey, msgB);
    expect(pruneConfirmedOptimistic(chatKey, afterA).map((m) => m.messageId)).toEqual(["m-b"]);
    const mergedWhilePending = reconcileOptimisticWithLedger(chatKey, afterA);
    expect(mergedWhilePending).toHaveLength(2);
    expect(mergedWhilePending[1]!.item).toMatchObject({ messageId: "m-b", optimisticStatus: "sending" });

    // 真正落盘 seq=2 后，B 被精确消除
    const afterB = [...afterA, realUser("继续", 2, { messageId: "provider-2" }, 1_300)];
    expect(pruneConfirmedOptimistic(chatKey, afterB)).toEqual([]);
    expect(reconcileOptimisticWithLedger(chatKey, afterB)).toBe(afterB);
  });

  it("H3: scopes sentAttachments per chat, hands off first-message attachments, and binds 1:1 FIFO for identical text with/without attachments", () => {
    const scopeA = optimisticChatKey("local", "bot-a", "chat-A");
    const scopeB = optimisticChatKey("local", "bot-a", "chat-B");
    rememberSent("msg-a1", "看看这张图", [sampleImage], scopeA);

    // 会话 A 内同 id 命中并绑定 rowKey；重复渲染同一 rowKey 结果稳定
    expect(sentAttachments({ text: "看看这张图", messageId: "msg-a1", rowKey: "e1" }, scopeA)).toEqual([sampleImage]);
    expect(sentAttachments({ text: "看看这张图", rowKey: "e1" }, scopeA)).toEqual([sampleImage]);

    // 会话 B 内同文本绝不串显会话 A 的附件
    expect(sentAttachments({ text: "看看这张图", rowKey: "e1" }, scopeB)).toEqual([]);
    // 已知不同 clientMessageId 绝不按文本误配
    expect(sentAttachments({ text: "看看这张图", clientMessageId: "msg-other", rowKey: "e2" }, scopeA)).toEqual([]);

    // 发送失败后清理记录
    forgetSent("msg-a1");
    expect(sentAttachments({ text: "看看这张图", messageId: "msg-a1", rowKey: "e1" }, scopeA)).toEqual([]);
    expect(sentAttachments({ text: "看看这张图", rowKey: "e1" }, scopeA)).toEqual([]);

    // H3 反例 1：新建会话首条带附件消息经 handoffSentAttachments 迁移到新 chatId scope 后正确可见
    const draftScope = optimisticChatKey("local", "bot-a", null, "draft-first");
    const liveScope = optimisticChatKey("local", "bot-a", "agent-live-1");
    rememberSent("msg-first", "首发带图", [sampleImage], draftScope);
    expect(handoffSentAttachments(draftScope, liveScope, "msg-first")).toBe(true);
    expect(sentAttachments({ text: "首发带图", rowKey: "e1" }, draftScope)).toEqual([]);
    expect(sentAttachments({ text: "首发带图", rowKey: "e1" }, liveScope)).toEqual([sampleImage]);

    // H3 反例 2：同会话先发带附件 A（"看下"），再发无附件 B（"看下"），provider 均改写 messageId：
    // e10 稳定拿到 A 的附件，e11 稳定拿到 B 的空附件 []，绝不把 A 的附件串到 B 上。
    const fifoScope = optimisticChatKey("local", "bot-a", "chat-fifo");
    rememberSent("local-1", "看下", [sampleImage], fifoScope);
    rememberSent("local-2", "看下", [], fifoScope);

    expect(sentAttachments({ text: "看下", messageId: "prov-1", rowKey: "e10" }, fifoScope)).toEqual([sampleImage]);
    expect(sentAttachments({ text: "看下", messageId: "prov-2", rowKey: "e11" }, fifoScope)).toEqual([]);
    // 再次渲染 e10 / e11 稳定返回原绑定结果
    expect(sentAttachments({ text: "看下", messageId: "prov-1", rowKey: "e10" }, fifoScope)).toEqual([sampleImage]);
    expect(sentAttachments({ text: "看下", messageId: "prov-2", rowKey: "e11" }, fifoScope)).toEqual([]);
  });

  it("Round4 H2: isolates multi-pane optimistic reconciliation so fast pane never drops slow pane bubble", () => {
    const chatKey = optimisticChatKey("local", "bot-a", "chat-multi");
    const unregisterFast = registerOptimisticPane(chatKey, "pane-fast");
    const unregisterSlow = registerOptimisticPane(chatKey, "pane-slow");
    const fastLedger = createOptimisticLedger();
    const slowLedger = createOptimisticLedger();

    const msg = pendingMsg({ messageId: "m-multi", text: "你好", createdAt: 1_000, baseMaxSeq: 0, baseEpoch: "ep-1" });
    enqueueOptimistic(chatKey, msg);

    const fastReal = [realUser("你好", 1, { messageId: "prov-1" }, 1_050)];
    const slowReal: StreamEntry[] = [];

    // 快页面已收到 seq=1 并提交确认；慢页面仍是空的
    commitPaneOptimisticReconcile(chatKey, "pane-fast", fastReal, getOptimisticMessages(chatKey), fastLedger, "ep-1");
    expect(getOptimisticMessages(chatKey)).toHaveLength(1);

    // 快页面渲染不再重复显示乐观气泡，慢页面仍稳稳显示唯一乐观气泡
    const fastView = reconcileOptimisticForPane(fastReal, getOptimisticMessages(chatKey), fastLedger, "ep-1");
    expect(fastView.entries).toHaveLength(1);
    expect(fastView.unreconciled).toEqual([]);

    const slowView = reconcileOptimisticForPane(slowReal, getOptimisticMessages(chatKey), slowLedger, "ep-1");
    expect(slowView.entries).toHaveLength(1);
    expect(slowView.unreconciled.map((item) => item.messageId)).toEqual(["m-multi"]);

    // 慢页面收到真实条目并提交确认后，所有副本均已确认，全局队列自动回收
    commitPaneOptimisticReconcile(chatKey, "pane-slow", fastReal, getOptimisticMessages(chatKey), slowLedger, "ep-1");
    expect(getOptimisticMessages(chatKey)).toEqual([]);

    unregisterFast();
    unregisterSlow();
  });

  it("Round5 P1-1: slow pane stuck on E1 must NEVER confirm E2 pending or steal E2 attachment; real E2/seq=11 gets attachment via unified pairing", () => {
    const chatKey = optimisticChatKey("local", "bot-a", "chat-e1-e2");
    const unregisterFast = registerOptimisticPane(chatKey, "pane-fast");
    const unregisterSlow = registerOptimisticPane(chatKey, "pane-slow");
    const fastLedger = createOptimisticLedger();
    const slowLedger = createOptimisticLedger();

    // 快页面已到 E2/seq=10，发送“继续”并附带新图
    rememberSent("local-e2", "继续", [sampleImage], chatKey, { epoch: "E2", baseMaxSeq: 10 });
    enqueueOptimistic(chatKey, pendingMsg({ messageId: "local-e2", text: "继续", attachments: [sampleImage], createdAt: 2_000, baseMaxSeq: 10, baseEpoch: "E2" }));

    // 慢页面仍停留在 E1，含一条历史 seq=9 同文“继续”
    const slowE1Entries = [realUser("继续", 9, { messageId: "old-9" }, 1_000)];
    const slowBefore = reconcileOptimisticForPane(slowE1Entries, getOptimisticMessages(chatKey), slowLedger, "E1");
    expect(slowBefore.unreconciled.map((item) => item.messageId)).toEqual(["local-e2"]);
    expect(slowBefore.matchedByRowKey.size).toBe(0);
    commitPaneOptimisticReconcile(chatKey, "pane-slow", slowE1Entries, getOptimisticMessages(chatKey), slowLedger, "E1");
    expect(getOptimisticMessages(chatKey).map((item) => item.messageId)).toEqual(["local-e2"]);

    // 慢页面的旧 E1/seq=9 绝不能偷走新附件
    expect(sentAttachments({ text: "继续", messageId: "old-9", rowKey: "e9", seqStart: 9, epoch: "E1" }, chatKey)).toEqual([]);

    // 真正的 E2/seq=11 到达（provider 改写 messageId）
    const fastE2Entries = [
      realUser("旧消息", 10, { messageId: "prov-10" }, 1_500),
      realUser("继续", 11, { messageId: "prov-11" }, 2_050),
    ];
    const fastView = reconcileOptimisticForPane(fastE2Entries, getOptimisticMessages(chatKey), fastLedger, "E2");
    expect(fastView.unreconciled).toEqual([]);
    expect(fastView.matchedByRowKey.get("e11")).toBe("local-e2");
    // 通过共享配对结果，E2/seq=11 精确拿到新附件
    expect(
      sentAttachments(
        { text: "继续", messageId: "prov-11", matchedMessageId: fastView.matchedByRowKey.get("e11"), rowKey: "e11", seqStart: 11, epoch: "E2" },
        chatKey,
      ),
    ).toEqual([sampleImage]);

    // 提交快页面确认后，行绑定写入 sent-attachments，后续重渲染依然稳定拿到新附件
    commitPaneOptimisticReconcile(chatKey, "pane-fast", fastE2Entries, getOptimisticMessages(chatKey), fastLedger, "E2");
    expect(sentAttachments({ text: "继续", messageId: "prov-11", rowKey: "e11", seqStart: 11, epoch: "E2" }, chatKey)).toEqual([sampleImage]);

    unregisterFast();
    unregisterSlow();
  });

  it("Round8 P1-1: multi-client concurrent identical text across E1->E2 never misbinds attachment onto another client's row and binds strictly to clientMessageId (even with -1s host clock skew)", () => {
    const chatKey = optimisticChatKey("local", "bot-a", "chat-multi-client-e2");
    const unregister = registerOptimisticPane(chatKey, "pane-main");
    const ledger = createOptimisticLedger();

    // 在 E1 水位 50（createdAt=2000）发送带图消息 local-1
    rememberSent("local-1", "继续", [sampleImage], chatKey, { epoch: "E1", baseMaxSeq: 50, createdAt: 2_000 });
    enqueueOptimistic(
      chatKey,
      pendingMsg({ messageId: "local-1", text: "继续", attachments: [sampleImage], createdAt: 2_000, baseMaxSeq: 50, baseEpoch: "E1" }),
    );

    // 阶段 1：换到 E2 后，另一客户端的同文“继续”先落在 e1（新 provider ID、无 clientMessageId、时间戳晚于本机）
    const e2OtherClientFirst = [realUser("继续", 1, { messageId: "other-prov-1" }, 2_010)];
    const beforeOwn = reconcileOptimisticForPane(e2OtherClientFirst, getOptimisticMessages(chatKey), ledger, "E2", chatKey);
    expect(beforeOwn.unreconciled.map((item) => item.messageId)).toEqual(["local-1"]);
    expect(
      sentAttachments({ text: "继续", messageId: "other-prov-1", rowKey: "e1", seqStart: 1, epoch: "E2", timestamp: 2_010 }, chatKey),
    ).toEqual([]);

    // 阶段 2：本机消息随后落在 e2（Provider 改写 messageId 为 provider-2，但 Paseo 协议保留 clientMessageId="local-1"，
    // 且即便宿主时钟比客户端慢 1 秒 timestamp=1000 < createdAt=2000，依然精确对账无双气泡！）
    const e2WithOwn = [
      realUser("继续", 1, { messageId: "other-prov-1" }, 2_010),
      realUser("继续", 2, { messageId: "provider-2", clientMessageId: "local-1" }, 1_000),
    ];
    const afterOwn = reconcileOptimisticForPane(e2WithOwn, getOptimisticMessages(chatKey), ledger, "E2", chatKey);
    expect(afterOwn.entries.map((entry) => entry.item.messageId)).toEqual(["other-prov-1", "provider-2"]);
    expect(afterOwn.unreconciled).toEqual([]);
    expect(afterOwn.matchedByRowKey.get("e2")).toBe("local-1");
    expect(afterOwn.matchedByRowKey.has("e1")).toBe(false);

    commitPaneOptimisticReconcile(chatKey, "pane-main", e2WithOwn, getOptimisticMessages(chatKey), ledger, "E2");
    expect(getOptimisticMessages(chatKey)).toEqual([]);
    // 关键断言：e1（他端消息）附件必须为空，[sampleImage] 精确归属本机行 e2！
    expect(
      sentAttachments({ text: "继续", messageId: "other-prov-1", rowKey: "e1", seqStart: 1, epoch: "E2", timestamp: 2_010 }, chatKey),
    ).toEqual([]);
    expect(
      sentAttachments(
        { text: "继续", messageId: "provider-2", clientMessageId: "local-1", rowKey: "e2", seqStart: 2, epoch: "E2", timestamp: 1_000 },
        chatKey,
      ),
    ).toEqual([sampleImage]);

    unregister();
  });

  it("Round5 P1-1: exact messageId match still confirms across epoch reset while text fallback stays strictly same-epoch", () => {
    const chatKey = optimisticChatKey("local", "bot-a", "chat-exact-epoch");
    const ledger = createOptimisticLedger();
    rememberSent("m-exact", "继续", [sampleImage], chatKey, { epoch: "E1", baseMaxSeq: 50 });
    enqueueOptimistic(chatKey, pendingMsg({ messageId: "m-exact", text: "继续", attachments: [sampleImage], createdAt: 2_000, baseMaxSeq: 50, baseEpoch: "E1" }));

    // 精确 ID 即使跨 epoch 也能准确确认并绑定附件
    const exactEntries = [realUser("继续", 1, { clientMessageId: "m-exact" }, 2_050)];
    const view = reconcileOptimisticForPane(exactEntries, getOptimisticMessages(chatKey), ledger, "E2");
    expect(view.unreconciled).toEqual([]);
    expect(view.matchedByRowKey.get("e1")).toBe("m-exact");
    expect(sentAttachments({ text: "继续", clientMessageId: "m-exact", rowKey: "e1", seqStart: 1, epoch: "E2" }, chatKey)).toEqual([sampleImage]);
  });

  it("Round5 H3: prevents historical older-seq messages from stealing new attachments and isolates cached rowKeys across epochs", () => {
    const scope = optimisticChatKey("local", "bot-a", "chat-att-epoch");
    rememberSent("local-att-1", "重复文案", [sampleImage], scope, { baseMaxSeq: 50, epoch: "ep-1" });

    // 历史同文（seqStart=5 <= 50）绝对不能抢占新发消息的附件
    expect(sentAttachments({ text: "重复文案", messageId: "old-prov", rowKey: "e5", seqStart: 5, epoch: "ep-1" }, scope)).toEqual([]);

    // 真正的新消息（seqStart=51 > 50）拿到附件并稳定绑定
    expect(sentAttachments({ text: "重复文案", messageId: "new-prov", rowKey: "e51", seqStart: 51, epoch: "ep-1" }, scope)).toEqual([sampleImage]);
    expect(sentAttachments({ text: "重复文案", messageId: "new-prov", rowKey: "e51", seqStart: 51, epoch: "ep-1" }, scope)).toEqual([sampleImage]);

    // 若 timeline 换代至 ep-2 且 rowKey 复用 e51，不得命中 ep-1 的缓存附件
    expect(sentAttachments({ text: "重复文案", messageId: "ep2-prov", rowKey: "e51", seqStart: 51, epoch: "ep-2" }, scope)).toEqual([]);
  });
});
