import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { EventEmitter, once } from "node:events";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HandoffNotifications } from "../server/handoff-notifications";
import { BOT_LABEL } from "../shared/bot";
import { ASKED_BY_LABEL, ASKED_IN_LABEL, ASK_NOTIFY_LABEL, HANDOFF_REQUEST_METADATA } from "../shared/handoff";
import { fakeHost, makeBot } from "./helpers";
import * as files from "../server/files";

let temporary: string;
beforeAll(async () => {
  const root = process.env.HS_TEMP || join(homedir(), "Temp");
  await mkdir(root, { recursive: true });
  temporary = await mkdtemp(join(root, "bots-handoff-tests-"));
});
afterAll(async () => { await rm(temporary, { recursive: true, force: true }); });

function fixture(directory: string) {
  const bots = [makeBot({ id: "lead", name: "Lead" }), makeBot({ id: "worker", name: "Worker" })];
  const host = fakeHost(bots);
  const agents: Record<string, { labels: Record<string, string>; archivedAt?: string; status?: string; pendingPermissions?: unknown[]; metadata?: Record<string, unknown> }> = {
    asking: { labels: { [BOT_LABEL]: "lead" } },
    working: { labels: { [BOT_LABEL]: "worker", [ASKED_BY_LABEL]: "lead", [ASKED_IN_LABEL]: "asking", [ASK_NOTIFY_LABEL]: "true" } },
  };
  const send = vi.fn(async (_id: string, _text: string, _options: unknown) => {});
  const timeline = vi.fn(async () => ({ entries: [
    { seqEnd: 1, turnId: "old-turn", item: { type: "assistant_message", text: "Old answer, never quote this." } },
    { seqEnd: 2, turnId: "turn-1", item: { type: "assistant_message", text: "The worker finished its task." } },
  ] }));
  const refresh = vi.fn(async (id: string) => agents[id] ? { agent: { id, ...agents[id] } } : null);
  const paseo = { agents: { ref: (id: string) => ({
    refresh: () => refresh(id),
    send: (text: string, options: unknown) => send(id, text, options), timeline: { refetch: timeline },
  }) } } as never;
  host.attach(paseo);
  const notifications = new HandoffNotifications(host, directory);
  const event = { agent: { id: "working" }, turnId: "turn-1", outcome: { kind: "completed" as const } };
  return { bots, host, agents, refresh, send, timeline, paseo, notifications, event };
}

describe("delegation completion notifications", () => {
  it("wakes exactly the asking chat with a bounded turn-specific answer and stable receipt", async () => {
    const f = fixture(join(temporary, "completed"));
    await Promise.all([f.notifications.finished(f.event, f.paseo), f.notifications.finished(f.event, f.paseo)]);
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send).toHaveBeenCalledWith("asking", expect.stringContaining("Worker finished (chat working)"), {
      sourceAgentId: "working", messageId: expect.stringMatching(/^bots-handoff-[a-f0-9]{64}$/), activeTurnBehavior: "steer",
    });
    expect(f.send.mock.calls[0]![1]).toContain("The worker finished its task.");
    expect(f.send.mock.calls[0]![1]).not.toContain("Old answer");
    await f.notifications.stop();
    const restarted = new HandoffNotifications(f.host, join(temporary, "completed"));
    await restarted.retry();
    await restarted.finished(f.event, f.paseo);
    expect(f.send).toHaveBeenCalledOnce();
    await restarted.stop();
  });

  it("replays the identical frozen payload after an ambiguous send error and restart", async () => {
    const directory = join(temporary, "retry");
    const f = fixture(directory);
    f.send.mockRejectedValueOnce(new Error("Connection lost after accepting the message"));
    await expect(f.notifications.finished(f.event, f.paseo)).rejects.toThrow("Connection lost");
    const original = f.send.mock.calls[0];
    await f.notifications.stop();
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 3, turnId: "turn-2", item: { type: "assistant_message", text: "Different later answer" } }] });
    const restarted = new HandoffNotifications(f.host, directory);
    await restarted.retry();
    expect(f.send).toHaveBeenCalledTimes(2);
    expect(f.send.mock.calls[1]).toEqual(original);
    const files = await readdir(directory);
    expect(JSON.parse(await readFile(join(directory, files[0]!), "utf8")).settled).toBe(true);
    await restarted.stop();
  });

  it.each(["false", undefined])("does not notify opted-out or legacy chats (%s)", async (notify) => {
    const f = fixture(join(temporary, `opt-out-${notify}`));
    if (notify) f.agents.working!.labels[ASK_NOTIFY_LABEL] = notify;
    else delete f.agents.working!.labels[ASK_NOTIFY_LABEL];
    await f.notifications.finished(f.event, f.paseo);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.timeline).not.toHaveBeenCalled();
    await f.notifications.stop();
  });

  it.each(["foreign", "missing", "archived", "deleted-bot", "archived-bot", "archived-worker"])("never revives an unavailable or foreign requester: %s", async (kind) => {
    const f = fixture(join(temporary, kind));
    if (kind === "foreign") f.agents.asking!.labels[BOT_LABEL] = "stranger";
    if (kind === "missing") delete f.agents.asking;
    if (kind === "archived") f.agents.asking!.archivedAt = "2026-01-01";
    if (kind === "deleted-bot") f.bots.shift();
    if (kind === "archived-bot") f.bots[0]!.archived = true;
    if (kind === "archived-worker") f.agents.working!.archivedAt = "2026-01-01";
    await f.notifications.finished(f.event, f.paseo);
    expect(f.send).not.toHaveBeenCalled();
    await f.notifications.stop();
  });

  it("reports failure and cancellation, but never presents a stale turn as the answer", async () => {
    const f = fixture(join(temporary, "outcomes"));
    f.timeline.mockResolvedValue({ entries: [] });
    await f.notifications.finished({ ...f.event, turnId: "turn-failed", outcome: { kind: "failed", error: { message: "Provider disconnected" } } }, f.paseo);
    await f.notifications.finished({ ...f.event, turnId: "turn-canceled", outcome: { kind: "canceled", reason: "user" } }, f.paseo);
    expect(f.send.mock.calls[0]![1]).toContain("stopped with an error: Provider disconnected");
    expect(f.send.mock.calls[1]![1]).toContain("was stopped before completing the request");
    for (const [, text] of f.send.mock.calls) expect(text).not.toContain("The worker finished its task.");
    await f.notifications.stop();
  });

  it("时间线暂不可用时保留事件，恢复后再读取正文投递", async () => {
    const f = fixture(join(temporary, "timeline-failed"));
    f.timeline.mockRejectedValueOnce(new Error("timeline unavailable"));
    await expect(f.notifications.finished(f.event, f.paseo)).rejects.toThrow("timeline unavailable");
    expect(f.send).not.toHaveBeenCalled();
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledWith("asking", expect.stringContaining("The worker finished its task."), expect.anything());
    await f.notifications.stop();
  });

  it("bounds large replies and isolates malformed receipts without following symlinks", async () => {
    const directory = join(temporary, "bounded");
    const f = fixture(directory);
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 2, turnId: "turn-1", item: { type: "assistant_message", text: "a".repeat(30_000) } }] });
    await f.notifications.finished(f.event, f.paseo);
    expect(f.send.mock.calls[0]![1].length).toBeLessThan(7000);
    expect(f.send.mock.calls[0]![1]).toContain("Reply shortened");
    const outside = join(temporary, "outside.json");
    await writeFile(outside, "must not be read or replaced");
    await symlink(outside, join(directory, `${"a".repeat(64)}.json`));
    await writeFile(join(directory, `${"b".repeat(64)}.json`), "invalid");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await f.notifications.retry();
    expect(log).toHaveBeenCalledTimes(2);
    expect(await readFile(outside, "utf8")).toBe("must not be read or replaced");
    log.mockRestore();
    await f.notifications.stop();
  });

  it("does not send after disposal", async () => {
    const f = fixture(join(temporary, "stopped"));
    await f.notifications.stop();
    await f.notifications.finished(f.event, f.paseo);
    await f.notifications.retry();
    expect(f.send).not.toHaveBeenCalled();
  });

  it("rechecks ownership before retrying a pending completion", async () => {
    const f = fixture(join(temporary, "revoked"));
    f.send.mockRejectedValueOnce(new Error("offline"));
    await expect(f.notifications.finished(f.event, f.paseo)).rejects.toThrow("offline");
    f.agents.asking!.labels[BOT_LABEL] = "different-bot";
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    await f.notifications.stop();
  });

  it("retains a pending completion while settings are unavailable", async () => {
    const f = fixture(join(temporary, "settings-unavailable"));
    const read = vi.spyOn(f.host.settings, "read");
    read.mockResolvedValue({ status: "invalid", issues: [] } as never);
    await f.notifications.finished(f.event, f.paseo);
    expect(f.send).not.toHaveBeenCalled();
    read.mockRestore();
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    await f.notifications.stop();
  });

  it.each(["running", "initializing", "permission"])("waits for an idle requester without interrupting %s", async (status) => {
    const f = fixture(join(temporary, `busy-${status}`));
    f.agents.asking!.status = status === "permission" ? "idle" : status;
    f.agents.asking!.pendingPermissions = status === "permission" ? [{}] : [];
    await f.notifications.finished(f.event, f.paseo);
    expect(f.send).not.toHaveBeenCalled();
    f.agents.asking!.status = "idle";
    f.agents.asking!.pendingPermissions = [];
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    await f.notifications.stop();
  });

  it.each(["refresh", "settings"])("recovers a pre-receipt %s failure after a plugin reload", async (failure) => {
    const directory = join(temporary, `capture-${failure}`);
    const f = fixture(directory);
    const read = vi.spyOn(f.host.settings, "read");
    if (failure === "refresh") f.refresh.mockRejectedValueOnce(new Error("offline"));
    else read.mockRejectedValueOnce(new Error("offline"));
    await expect(f.notifications.finished(f.event, f.paseo)).rejects.toThrow("offline");
    expect((await readdir(directory)).some((name) => name.startsWith("capture-"))).toBe(true);
    await f.notifications.stop();
    read.mockRestore();
    const restarted = new HandoffNotifications(f.host, directory);
    await restarted.retry();
    expect(f.send).toHaveBeenCalledOnce();
    expect((await readdir(directory)).some((name) => name.startsWith("capture-"))).toBe(false);
    await restarted.stop();
  });

  it("notifies each completed turn once, even when a chat has several turns", async () => {
    const f = fixture(join(temporary, "multi-turn"));
    await f.notifications.finished(f.event, f.paseo);
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 3, turnId: "turn-2", item: { type: "assistant_message", text: "第二轮回复" } }] });
    await f.notifications.finished({ ...f.event, turnId: "turn-2" }, f.paseo);
    await f.notifications.finished(f.event, f.paseo);
    expect(f.send).toHaveBeenCalledTimes(2);
    expect(f.send.mock.calls[0]![2]).not.toEqual(f.send.mock.calls[1]![2]);
    await f.notifications.stop();
  });

  it("routes a continued conversation to its new requesting chat", async () => {
    const f = fixture(join(temporary, "continued"));
    f.agents.second = { labels: { [BOT_LABEL]: "lead" } };
    f.agents.working!.metadata = { [HANDOFF_REQUEST_METADATA]: { requesterBotId: "lead", requesterAgentId: "second", notify: true } };
    await f.notifications.finished(f.event, f.paseo);
    expect(f.send).toHaveBeenCalledWith("second", expect.any(String), expect.anything());
    await f.notifications.stop();
  });

  it("uses the ended turn's captured requester instead of newer mutable metadata", async () => {
    const f = fixture(join(temporary, "captured-requester"));
    f.agents.second = { labels: { [BOT_LABEL]: "lead" } };
    const request = { requesterBotId: "lead", requesterAgentId: "second", notify: true };
    f.agents.working!.metadata = { [HANDOFF_REQUEST_METADATA]: { ...request, requesterAgentId: "asking", notify: false } };
    await f.notifications.finished({ ...f.event, agent: { id: "working", metadata: { [HANDOFF_REQUEST_METADATA]: request } } }, f.paseo);
    expect(f.send).toHaveBeenCalledWith("second", expect.any(String), expect.anything());
    await f.notifications.stop();
  });

  it.each([false, true])("applies each follow-up's notify override (%s) to the initial label", async (notify) => {
    const f = fixture(join(temporary, `continued-notify-${notify}`));
    f.agents.working!.labels[ASK_NOTIFY_LABEL] = String(!notify);
    f.agents.working!.metadata = { [HANDOFF_REQUEST_METADATA]: { requesterBotId: "lead", requesterAgentId: "asking", notify } };
    await f.notifications.finished(f.event, f.paseo);
    expect(f.send).toHaveBeenCalledTimes(notify ? 1 : 0);
    await f.notifications.stop();
  });

  it("fails closed for metadata pointing at another bot's requester", async () => {
    const f = fixture(join(temporary, "foreign-metadata"));
    f.agents.working!.metadata = { [HANDOFF_REQUEST_METADATA]: { requesterBotId: "someone-else", requesterAgentId: "asking", notify: true } };
    await f.notifications.finished(f.event, f.paseo);
    expect(f.send).not.toHaveBeenCalled();
    await f.notifications.stop();
  });

  it("preserves captured continuation routing across a failed refresh and plugin reload", async () => {
    const directory = join(temporary, "continued-reload");
    const f = fixture(directory);
    f.agents.second = { labels: { [BOT_LABEL]: "lead" } };
    f.refresh.mockRejectedValueOnce(new Error("offline"));
    await expect(f.notifications.finished({ ...f.event, agent: { id: "working", metadata: {
      [HANDOFF_REQUEST_METADATA]: { requesterBotId: "lead", requesterAgentId: "second", notify: true },
    } } }, f.paseo)).rejects.toThrow("offline");
    await f.notifications.stop();
    const restarted = new HandoffNotifications(f.host, directory);
    await restarted.retry();
    expect(f.send).toHaveBeenCalledWith("second", expect.any(String), expect.anything());
    await restarted.stop();
  });

  it("仅重放同一子会话的最新待发回执", async () => {
    const directory = join(temporary, "supersede");
    const f = fixture(directory);
    f.agents.asking!.status = "running";
    await f.notifications.finished({ ...f.event, capturedAt: 100 }, f.paseo);
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 3, turnId: "turn-2", item: { type: "assistant_message", text: "第二轮回复" } }] });
    await f.notifications.finished({ ...f.event, turnId: "turn-2", capturedAt: 200 }, f.paseo);
    const records = await Promise.all((await readdir(directory)).map(async (name) => JSON.parse(await readFile(join(directory, name), "utf8"))));
    expect(records.filter((record) => !record.settled).map((record) => record.turnId)).toEqual(["turn-2"]);
    f.agents.asking!.status = "idle";
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send.mock.calls[0]![1]).not.toContain("The worker finished its task.");
    await f.notifications.stop();
  });

  it("按完成时间合并不同子会话并在重试时保持去重标识", async () => {
    const f = fixture(join(temporary, "batch"));
    f.agents.asking!.status = "running";
    f.agents.second = { labels: { ...f.agents.working!.labels } };
    f.agents.third = { labels: { ...f.agents.working!.labels } };
    await f.notifications.finished({ ...f.event, agent: { id: "third" }, capturedAt: 300 }, f.paseo);
    await f.notifications.finished({ ...f.event, agent: { id: "working" }, capturedAt: 100 }, f.paseo);
    await f.notifications.finished({ ...f.event, agent: { id: "second" }, capturedAt: 200 }, f.paseo);
    f.agents.asking!.status = "idle";
    f.send.mockRejectedValueOnce(new Error("offline"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await f.notifications.retry();
    await f.notifications.retry();
    log.mockRestore();
    expect(f.send).toHaveBeenCalledTimes(2);
    expect(f.send.mock.calls[0]).toEqual(f.send.mock.calls[1]);
    const text = f.send.mock.calls[1]![1];
    expect(text.indexOf("chat working")).toBeLessThan(text.indexOf("chat second"));
    expect(text.indexOf("chat second")).toBeLessThan(text.indexOf("chat third"));
    expect(f.send.mock.calls[1]![2]).toMatchObject({ messageId: expect.stringMatching(/^bots-handoff-batch-[a-f0-9]{64}$/) });
    await f.notifications.stop();
  });

  it("核销已读回合及晚到事件且同毫秒的新回合仍可通知", async () => {
    const directory = join(temporary, "acknowledged");
    const f = fixture(directory);
    f.agents.asking!.status = "running";
    await f.notifications.finished({ ...f.event, capturedAt: 100 }, f.paseo);
    await f.notifications.acknowledge("working", { turnId: "turn-1", upTo: 200, requesterId: "asking" });
    f.agents.asking!.status = "idle";
    await f.notifications.finished({ ...f.event, capturedAt: 250 }, f.paseo);
    await f.notifications.retry();
    expect(f.send).not.toHaveBeenCalled();
    await f.notifications.stop();
    const restarted = new HandoffNotifications(f.host, directory);
    await restarted.finished({ ...f.event, capturedAt: 300 }, f.paseo);
    expect(f.send).not.toHaveBeenCalled();
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 3, turnId: "new-turn", item: { type: "assistant_message", text: "新回复" } }] });
    await restarted.finished({ ...f.event, turnId: "new-turn", capturedAt: 200 }, f.paseo);
    expect(f.send).toHaveBeenCalledOnce();
    await restarted.stop();
  });

  it("续聊前的时间水位仅拦截旧事件", async () => {
    const f = fixture(join(temporary, "continuation-watermark"));
    await f.notifications.acknowledge("working", { upTo: 200, requesterId: "asking" });
    await f.notifications.finished({ ...f.event, capturedAt: 199 }, f.paseo);
    expect(f.send).not.toHaveBeenCalled();
    await f.notifications.finished({ ...f.event, turnId: "new-turn", capturedAt: 200 }, f.paseo);
    expect(f.send).toHaveBeenCalledOnce();
    await f.notifications.stop();
  });

  it("同一父会话的并发完成、核销和重放不重复唤醒", async () => {
    const f = fixture(join(temporary, "concurrent-ack"));
    f.agents.asking!.status = "running";
    await Promise.all([
      f.notifications.finished(f.event, f.paseo),
      f.notifications.finished(f.event, f.paseo),
      f.notifications.acknowledge("working", { turnId: "turn-1", requesterId: "asking" }),
      f.notifications.retry(),
    ]);
    f.agents.asking!.status = "idle";
    await f.notifications.retry();
    expect(f.send).not.toHaveBeenCalled();
    await f.notifications.stop();
  });

  it("恢复暂存事件后先合并再投递且核销会清除暂存事件", async () => {
    const directory = join(temporary, "capture-batch-ack");
    const f = fixture(directory);
    f.agents.second = { labels: { ...f.agents.working!.labels } };
    f.refresh.mockRejectedValueOnce(new Error("offline"));
    await expect(f.notifications.finished({ ...f.event, capturedAt: 100 }, f.paseo)).rejects.toThrow("offline");
    await f.notifications.acknowledge("working", { turnId: "turn-1", upTo: 150, requesterId: "asking" });
    expect((await readdir(directory)).filter((name) => name.startsWith("capture-"))).toEqual([]);
    f.refresh.mockRejectedValueOnce(new Error("offline"));
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 3, turnId: "turn-2", item: { type: "assistant_message", text: "第二轮回复" } }] });
    await expect(f.notifications.finished({ ...f.event, turnId: "turn-2", capturedAt: 200 }, f.paseo)).rejects.toThrow("offline");
    f.refresh.mockRejectedValueOnce(new Error("offline"));
    await expect(f.notifications.finished({ ...f.event, agent: { id: "second" }, capturedAt: 300 }, f.paseo)).rejects.toThrow("offline");
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send.mock.calls[0]![1]).toContain("chat working");
    expect(f.send.mock.calls[0]![1]).toContain("chat second");
    expect(f.send.mock.calls[0]![2]).toMatchObject({ messageId: expect.stringContaining("bots-handoff-batch-") });
    await f.notifications.stop();
  });

  it("恢复写入失败时保留原始暂存事件", async () => {
    const directory = join(temporary, "capture-write-failed");
    const f = fixture(directory);
    f.refresh.mockRejectedValueOnce(new Error("offline"));
    await expect(f.notifications.finished(f.event, f.paseo)).rejects.toThrow("offline");
    const settings = vi.spyOn(f.host.settings, "read").mockRejectedValueOnce(new Error("settings offline"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await f.notifications.retry();
    expect((await readdir(directory)).some((name) => name.startsWith("capture-"))).toBe(true);
    settings.mockRestore();
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    log.mockRestore();
    await f.notifications.stop();
  });

  it("批量发送成功后部分核销落盘失败不再次唤醒", async () => {
    const directory = join(temporary, "batch-partial-settle");
    const f = fixture(directory);
    f.agents.asking!.status = "running";
    f.agents.second = { labels: { ...f.agents.working!.labels } };
    await f.notifications.finished({ ...f.event, capturedAt: 100 }, f.paseo);
    await f.notifications.finished({ ...f.event, agent: { id: "second" }, capturedAt: 200 }, f.paseo);
    f.agents.asking!.status = "idle";
    const original = files.atomicWrite;
    let failed = false;
    const write = vi.spyOn(files, "atomicWrite").mockImplementation(async (path, text) => {
      const record = JSON.parse(text);
      if (!failed && record.targetId === "second" && record.settled) { failed = true; throw new Error("disk full"); }
      return original(path, text);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await f.notifications.retry();
    write.mockRestore();
    await f.notifications.stop();
    const restarted = new HandoffNotifications(f.host, directory);
    await restarted.retry();
    expect(failed).toBe(true);
    expect(f.send).toHaveBeenCalledOnce();
    log.mockRestore();
    await restarted.stop();
  });

  it("慢核销只消费读取快照不吞掉后续回合", async () => {
    const f = fixture(join(temporary, "ack-snapshot"));
    f.agents.asking!.status = "running";
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    f.refresh.mockImplementationOnce(async (id) => { await pending; return { agent: { id, ...f.agents[id]! } }; });
    const ack = f.notifications.acknowledge("working", { turnId: "turn-1", upTo: 100, requesterId: "asking" });
    await f.notifications.finished({ ...f.event, turnId: "turn-2", capturedAt: 200 }, f.paseo);
    release();
    await ack;
    f.agents.asking!.status = "idle";
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    await f.notifications.stop();
  });

  it("同毫秒旧回合较晚完成读取时不覆盖新回合", async () => {
    const f = fixture(join(temporary, "same-ms-reordering"));
    f.agents.asking!.status = "running";
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    f.refresh.mockImplementationOnce(async (id) => { await pending; return { agent: { id, ...f.agents[id]! } }; });
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 3, turnId: "turn-2", item: { type: "assistant_message", text: "第二轮回复" } }] });
    const old = f.notifications.finished({ ...f.event, capturedAt: 100 }, f.paseo);
    await f.notifications.finished({ ...f.event, turnId: "turn-2", capturedAt: 100 }, f.paseo);
    release();
    await old;
    f.agents.asking!.status = "idle";
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send.mock.calls[0]![1]).not.toContain("The worker finished its task.");
    await f.notifications.stop();
  });

  it("无 turnId 的晚到事件使用时间线时间且不拦截后续完成", async () => {
    const f = fixture(join(temporary, "null-turn-watermark"));
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 1, turnId: "old", timestamp: new Date(100).toISOString(), item: { type: "assistant_message", text: "旧回复" } }] } as never);
    await f.notifications.acknowledge("working", { turnId: null, upTo: 200, requesterId: "asking" });
    await f.notifications.finished({ ...f.event, turnId: null, capturedAt: 300 }, f.paseo);
    expect(f.send).not.toHaveBeenCalled();
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 2, turnId: "new", timestamp: new Date(201).toISOString(), item: { type: "assistant_message", text: "新回复" } }] } as never);
    await f.notifications.finished({ ...f.event, turnId: null, capturedAt: 400 }, f.paseo);
    expect(f.send).toHaveBeenCalledOnce();
    await f.notifications.stop();
  });

  it.each(["ack", "archived", "superseded"])("失败批次中 %s 的旧成员不重发且其他成员不丢失", async (change) => {
    const f = fixture(join(temporary, `batch-cancel-${change}`));
    f.agents.asking!.status = "running";
    f.agents.second = { labels: { ...f.agents.working!.labels } };
    await f.notifications.finished({ ...f.event, capturedAt: 100, outcome: { kind: "canceled", reason: "old" } }, f.paseo);
    await f.notifications.finished({ ...f.event, agent: { id: "second" }, capturedAt: 200 }, f.paseo);
    f.agents.asking!.status = "idle";
    f.send.mockRejectedValueOnce(new Error("offline before acceptance"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await f.notifications.retry();
    f.agents.asking!.status = "running";
    if (change === "ack") await f.notifications.acknowledge("working", { turnId: "turn-1", upTo: 1000, requesterId: "asking" });
    else if (change === "archived") f.agents.working!.archivedAt = "2026-01-01";
    else {
      f.timeline.mockResolvedValue({ entries: [{ seqEnd: 3, turnId: "new-turn", item: { type: "assistant_message", text: "新回复" } }] });
      await f.notifications.finished({ ...f.event, turnId: "new-turn", capturedAt: 1100 }, f.paseo);
    }
    f.agents.asking!.status = "idle";
    f.send.mockClear();
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send.mock.calls[0]![1]).toContain("chat second");
    expect(f.send.mock.calls[0]![1]).not.toContain("was stopped before completing");
    if (change === "superseded") expect(f.send.mock.calls[0]![1]).toContain("chat working");
    else expect(f.send.mock.calls[0]![1]).not.toContain("chat working");
    log.mockRestore();
    await f.notifications.stop();
  });
  it("新回合先入队后首次收到尾页之外的旧 hook 不覆盖新回复", async () => {
    const f = fixture(join(temporary, "late-old-hook"));
    f.agents.asking!.status = "running";
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 20, turnId: "turn-2", item: { type: "assistant_message", text: "保留最新答案" } }] });
    await f.notifications.finished({ ...f.event, turnId: "turn-2", capturedAt: 100 }, f.paseo);
    await f.notifications.finished({ ...f.event, capturedAt: 200 }, f.paseo);
    f.agents.asking!.status = "idle";
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send.mock.calls[0]![1]).toContain("保留最新答案");
    await f.notifications.stop();
  });

  it("第三个完成事件在父会话空闲时与已排队两条一起投递", async () => {
    const f = fixture(join(temporary, "live-flush-all"));
    f.agents.asking!.status = "running";
    f.agents.second = { labels: { ...f.agents.working!.labels } };
    f.agents.third = { labels: { ...f.agents.working!.labels } };
    await f.notifications.finished({ ...f.event, capturedAt: 100 }, f.paseo);
    await f.notifications.finished({ ...f.event, agent: { id: "second" }, capturedAt: 200 }, f.paseo);
    f.agents.asking!.status = "idle";
    await f.notifications.finished({ ...f.event, agent: { id: "third" }, capturedAt: 300 }, f.paseo);
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    const text = f.send.mock.calls[0]![1];
    expect(text).toContain("chat working");
    expect(text).toContain("chat second");
    expect(text).toContain("chat third");
    expect(text.indexOf("chat working")).toBeLessThan(text.indexOf("chat second"));
    expect(text.indexOf("chat second")).toBeLessThan(text.indexOf("chat third"));
    await f.notifications.stop();
  });

  it("其他父会话不能核销真正父会话的通知", async () => {
    const f = fixture(join(temporary, "foreign-ack"));
    f.agents.asking!.status = "running";
    await f.notifications.finished(f.event, f.paseo);
    await f.notifications.acknowledge("working", { requesterId: "stranger", turnId: "turn-1" });
    f.agents.asking!.status = "idle";
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    await f.notifications.stop();
  });
  it.each(["throw", "page-error"])("新回合时间线失败后先恢复最新答案再投递：%s", async (failure) => {
    const directory = join(temporary, `timeline-order-${failure}`);
    const f = fixture(directory);
    f.agents.asking!.status = "running";
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 1, turnId: "turn-1", item: { type: "assistant_message", text: "answer-one" } }] });
    await f.notifications.finished({ ...f.event, capturedAt: 100 }, f.paseo);
    if (failure === "throw") f.timeline.mockRejectedValueOnce(new Error("timeline offline"));
    else f.timeline.mockResolvedValueOnce({ error: "timeline offline", entries: [] } as never);
    await expect(f.notifications.finished({ ...f.event, turnId: "turn-2", capturedAt: 200 }, f.paseo)).rejects.toThrow("timeline offline");
    expect((await readdir(directory)).some((name) => name.startsWith("capture-"))).toBe(true);
    f.agents.asking!.status = "idle";
    f.timeline.mockRejectedValueOnce(new Error("still offline"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await f.notifications.retry();
      expect(f.send).not.toHaveBeenCalled();
      expect((await readdir(directory)).some((name) => name.startsWith("capture-"))).toBe(true);
      f.timeline.mockResolvedValue({ entries: [{ seqEnd: 2, turnId: "turn-2", item: { type: "assistant_message", text: "answer-two" } }] });
      await f.notifications.retry();
      expect(f.send).toHaveBeenCalledOnce();
      expect(f.send.mock.calls[0]![1]).toContain("answer-two");
      expect(f.send.mock.calls[0]![1]).not.toContain("answer-one");
      expect((await readdir(directory)).some((name) => name.startsWith("capture-"))).toBe(false);
    } finally {
      log.mockRestore();
      await f.notifications.stop();
    }
  });

  it("只清理超过30天的已投递回执，不删除旧的待投递记录", async () => {
    const directory = join(temporary, "receipt-retention");
    const f = fixture(directory);
    await f.notifications.finished(f.event, f.paseo);
    const name = (await readdir(directory)).find((name) => /^[a-f0-9]{64}\.json$/.test(name))!;
    const record = JSON.parse(await readFile(join(directory, name), "utf8"));
    const expired = { ...record, createdAt: Date.now() - 31 * 86400_000 };
    const pendingId = "b".repeat(64);
    const recentId = "c".repeat(64);
    await writeFile(join(directory, name), JSON.stringify(expired));
    await writeFile(join(directory, `${pendingId}.json`), JSON.stringify({ ...expired, id: pendingId, turnId: "pending", settled: false }));
    await writeFile(join(directory, `${recentId}.json`), JSON.stringify({ ...record, id: recentId }));
    f.agents.asking!.status = "running";
    await f.notifications.retry();
    const remaining = await readdir(directory);
    expect(remaining).not.toContain(name);
    expect(remaining).toContain(`${pendingId}.json`);
    expect(remaining).toContain(`${recentId}.json`);
    expect(JSON.parse(await readFile(join(directory, `${pendingId}.json`), "utf8")).settled).toBe(false);
    await f.notifications.stop();
  });
  it("恢复事件尚未落盘时并发重放也不能抢发旧答案", async () => {
    const f = fixture(join(temporary, "capture-before-persist"));
    f.agents.asking!.status = "running";
    await f.notifications.finished({ ...f.event, capturedAt: 100 }, f.paseo);
    f.agents.asking!.status = "idle";
    const events = new EventEmitter();
    const entered = once(events, "entered");
    const released = once(events, "release");
    f.refresh.mockImplementationOnce(async (id) => ({ agent: { id, ...f.agents[id]! } }));
    f.refresh.mockImplementationOnce(async (id) => {
      events.emit("entered");
      await released;
      return { agent: { id, ...f.agents[id]! } };
    });
    f.timeline.mockRejectedValueOnce(new Error("timeline offline"));
    const capture = expect(f.notifications.finished({ ...f.event, turnId: "turn-2", capturedAt: 200 }, f.paseo)).rejects.toThrow("timeline offline");
    await entered;
    await f.notifications.retry();
    expect(f.send).not.toHaveBeenCalled();
    events.emit("release");
    await capture;
    f.timeline.mockResolvedValue({ entries: [{ seqEnd: 3, turnId: "turn-2", item: { type: "assistant_message", text: "最终新答案" } }] });
    await f.notifications.retry();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send.mock.calls[0]![1]).toContain("最终新答案");
    expect(f.send.mock.calls[0]![1]).not.toContain("The worker finished its task.");
    await f.notifications.stop();
  });
  it.each([false, true])("重放已开始后新回合失败也不能抢发旧答案，已有批次：%s", async (batch) => {
    const f = fixture(join(temporary, `capture-during-delivery-${batch}`));
    f.agents.asking!.status = "running";
    await f.notifications.finished({ ...f.event, capturedAt: 100 }, f.paseo);
    if (batch) {
      f.agents.second = { labels: { ...f.agents.working!.labels } };
      await f.notifications.finished({ ...f.event, agent: { id: "second" }, capturedAt: 110 }, f.paseo);
    }
    f.agents.asking!.status = "idle";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      if (batch) {
        f.send.mockRejectedValueOnce(new Error("发送失败"));
        await f.notifications.retry();
        f.send.mockClear();
      }
      const events = new EventEmitter();
      const entered = once(events, "entered");
      const released = once(events, "release");
      const failed = once(events, "failed");
      let paused = false;
      f.refresh.mockImplementation(async (id) => {
        if (id === "asking" && !paused) {
          paused = true;
          events.emit("entered");
          await released;
        }
        return { agent: { id, ...f.agents[id]! } };
      });
      const retry = f.notifications.retry();
      await entered;
      f.timeline.mockImplementationOnce(async () => { events.emit("failed"); throw new Error("timeline offline"); });
      const capture = expect(f.notifications.finished({ ...f.event, turnId: "turn-2", capturedAt: 200 }, f.paseo)).rejects.toThrow("timeline offline");
      await failed;
      events.emit("release");
      await retry;
      await capture;
      expect(f.send).not.toHaveBeenCalled();
      f.timeline.mockResolvedValue({ entries: [{ seqEnd: 3, turnId: "turn-2", item: { type: "assistant_message", text: "临界区之后的新答案" } }] });
      await f.notifications.retry();
      expect(f.send).toHaveBeenCalledOnce();
      expect(f.send.mock.calls[0]![1]).toContain("临界区之后的新答案");
      expect(f.send.mock.calls[0]![1]).not.toContain("chat working).\n\nThe worker finished its task.");
    } finally {
      log.mockRestore();
      await f.notifications.stop();
    }
  });

  it("三子会话交错：重放 A/B 时 C 瞬时失败被拦截后，恢复只合并投递一次 A/B/C", async () => {
    const f = fixture(join(temporary, "three-children-interleaved-batch"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      f.agents.asking!.status = "running";
      f.agents.second = { labels: { ...f.agents.working!.labels } };
      f.agents.third = { labels: { ...f.agents.working!.labels } };
      f.timeline
        .mockResolvedValueOnce({ entries: [{ seqEnd: 2, turnId: "turn-a", item: { type: "assistant_message", text: "answer-A" } }] })
        .mockResolvedValueOnce({ entries: [{ seqEnd: 2, turnId: "turn-b", item: { type: "assistant_message", text: "answer-B" } }] });
      await f.notifications.finished({ ...f.event, turnId: "turn-a", capturedAt: 100 }, f.paseo);
      await f.notifications.finished({ ...f.event, agent: { id: "second" }, turnId: "turn-b", capturedAt: 200 }, f.paseo);

      f.agents.asking!.status = "idle";
      const events = new EventEmitter();
      const entered = new Promise<void>((resolve) => events.once("entered", resolve));
      const failed = new Promise<void>((resolve) => events.once("failed", resolve));
      const release = new Promise<void>((resolve) => events.once("release", resolve));
      const baseRefresh = f.refresh.getMockImplementation()!;
      let paused = false;
      f.refresh.mockImplementation(async (id) => {
        if (id === "second" && !paused) {
          paused = true;
          events.emit("entered");
          await release;
        }
        return baseRefresh(id);
      });

      const retry = f.notifications.retry();
      await entered;
      f.timeline.mockImplementationOnce(async () => { events.emit("failed"); throw new Error("timeline offline"); });
      const captureC = expect(f.notifications.finished({ ...f.event, agent: { id: "third" }, turnId: "turn-c", capturedAt: 300 }, f.paseo)).rejects.toThrow("timeline offline");
      await failed;
      events.emit("release");
      await retry;
      await captureC;
      expect(f.send).not.toHaveBeenCalled();

      f.timeline.mockResolvedValue({ entries: [{ seqEnd: 2, turnId: "turn-c", item: { type: "assistant_message", text: "answer-C" } }] });
      await f.notifications.retry();
      expect(f.send).toHaveBeenCalledOnce();
      const body = f.send.mock.calls[0]![1];
      expect(body).toContain("answer-A");
      expect(body).toContain("answer-B");
      expect(body).toContain("answer-C");
    } finally {
      log.mockRestore();
      await f.notifications.stop();
    }
  });
});
