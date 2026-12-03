import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractProviderEntries } from "../shared/bot";
import {
  collectHostDependentReasons,
  executeGenUiSend,
  inspectGenUiSpec,
  isInlineSafeImageUri,
  RPC_ONLY_COMPONENTS,
  runGenUiActions,
  segmentGenUiMessage,
  type QueuedSnapshotEntry,
} from "../client/genui/inspect";

describe("GenUI fence segmentation", () => {
  it("keeps plain markdown intact when no ui/app fences exist", () => {
    const text = "Hello\n```ts\nconst x = 1;\n```\nWorld";
    expect(segmentGenUiMessage(text, "complete")).toEqual([{ kind: "text", text }]);
  });

  it("splits ```ui and ```app fences with surrounding prose", () => {
    const text = [
      "Summary before",
      "```ui",
      'Card("Stats", [Metric("Users", "42")])',
      "```",
      "Middle text",
      "```app",
      "<div>Hello App</div>",
      "```",
      "Closing note",
    ].join("\n");
    const segments = segmentGenUiMessage(text, "complete");
    expect(segments).toEqual([
      { kind: "text", text: "Summary before" },
      {
        kind: "fence",
        language: "ui",
        code: 'Card("Stats", [Metric("Users", "42")])',
        complete: true,
        fenceIndex: 0,
      },
      { kind: "text", text: "Middle text" },
      {
        kind: "fence",
        language: "app",
        code: "<div>Hello App</div>",
        complete: true,
        fenceIndex: 1,
      },
      { kind: "text", text: "Closing note" },
    ]);
  });

  it("handles unclosed streaming ```ui fences without throwing", () => {
    const text = 'Intro\n```ui\nCard("Live", [\n  Metric("Count", "10")';
    const segments = segmentGenUiMessage(text, "streaming");
    expect(segments).toHaveLength(2);
    expect(segments[1]).toMatchObject({
      kind: "fence",
      language: "ui",
      complete: false,
      fenceIndex: 0,
    });
  });
});

describe("GenUI spec inspection and graceful degradation", () => {
  it("compiles pure frontend DSL specs without requiring native view", () => {
    const code = 'Card("Overview", [Row([Metric("Score", "98%", tone: "good")]), Text("Ready")])';
    const result = inspectGenUiSpec(code, true);
    expect(result.program).not.toBeNull();
    expect(result.hasErrors).toBe(false);
    expect(result.loadPaths).toEqual([]);
    expect(result.rpcComponents).toEqual([]);
    expect(result.requiresNativeView).toBe(false);
  });

  it("detects Load() data requests and flags native view degradation", () => {
    const code = 'rows = Load("data/metrics.csv")\nTable(["Name", "Value"], rows)';
    const result = inspectGenUiSpec(code, true);
    expect(result.program).not.toBeNull();
    expect(result.loadPaths).toEqual(["data/metrics.csv"]);
    expect(result.requiresNativeView).toBe(true);
  });

  it("detects server-RPC components (Changes / Commits / PullRequest / Map / ImageSearch)", () => {
    const code = 'Stack([Text("Git Status"), Changes()])';
    const result = inspectGenUiSpec(code, true);
    expect(result.program).not.toBeNull();
    expect(result.rpcComponents).toContain("Changes");
    expect(result.requiresNativeView).toBe(true);
    expect(RPC_ONLY_COMPONENTS.Changes).toBe(true);
    expect(RPC_ONLY_COMPONENTS.Map).toBe(true);
  });

  it("blocks direct remote HTTP(S) and local file image URIs (H9)", () => {
    expect(isInlineSafeImageUri("data:image/png;base64,AAAA")).toBe(true);
    expect(isInlineSafeImageUri("blob:https://example.com/123")).toBe(true);
    expect(isInlineSafeImageUri("https://example.com/pixel.png")).toBe(false);
    expect(isInlineSafeImageUri("http://127.0.0.1:8080/leak.png")).toBe(false);
    expect(isInlineSafeImageUri("/etc/passwd")).toBe(false);

    const code = 'Image("https://example.com/photo.png")';
    const result = inspectGenUiSpec(code, true);
    expect(result.requiresNativeView).toBe(true);
    expect(result.hostDependentReasons).toContain("Image");
  });

  it("detects host-dependent nodes dynamically including Entity.image and OptionCards images", () => {
    const reasons = collectHostDependentReasons([
      { kind: "node", type: "Stack", key: "s1", props: { children: [{ kind: "node", type: "Map", key: "m1", props: {} }] } },
      { kind: "node", type: "Entity", key: "e1", props: { name: "Demo", image: "https://example.com/avatar.png" } },
      {
        kind: "node",
        type: "OptionCards",
        key: "o1",
        props: { options: [{ title: "A", image: "local/photo.png" }] },
      },
    ]);
    expect(reasons).toContain("Map");
    expect(reasons).toContain("Entity");
    expect(reasons).toContain("OptionCards");
  });

  it("does not mark GenUI send as delivered when onSend rejects or is unavailable (H10)", async () => {
    let delivered: string | null = null;
    await expect(
      executeGenUiSend({
        text: "Approve plan",
        readLiveQueue: () => [{ id: "q1", text: "Note 1" }],
        onSend: async () => {
          throw new Error("Network offline");
        },
        onDelivered: (ans) => {
          delivered = ans;
        },
      }),
    ).rejects.toThrow("Network offline");
    expect(delivered).toBeNull();

    await expect(
      executeGenUiSend({
        text: "Approve plan",
        readLiveQueue: () => [],
        onSend: undefined,
        onDelivered: (ans) => {
          delivered = ans;
        },
      }),
    ).rejects.toThrow(/not ready/i);
    expect(delivered).toBeNull();
  });

  it("reads live queue for Queue(A)->Send(B) and preserves concurrent Queue(C) added while sending", async () => {
    let liveQueue: QueuedSnapshotEntry[] = [];
    let sentPayload = "";
    let deliveredAnswer: string | null = null;

    // 模拟同一按钮顺序执行 Queue(A) → Send(B)，并在 await onSend 期间用户又新勾选了 C。
    liveQueue = [...liveQueue, { id: "b1:queue:A", text: "A" }];
    await executeGenUiSend({
      text: "B",
      readLiveQueue: () => liveQueue,
      onSend: async (payload) => {
        sentPayload = payload;
        // 发送在途期间新增 C
        liveQueue = [...liveQueue, { id: "b1:queue:C", text: "C" }];
      },
      onDelivered: (ans, deliveredSnapshot) => {
        deliveredAnswer = ans;
        const deliveredById = new Map(deliveredSnapshot.map((item) => [item.id, item.text]));
        liveQueue = liveQueue.filter((item) => deliveredById.get(item.id) !== item.text);
      },
    });

    expect(sentPayload).toBe("A\n\nB");
    expect(deliveredAnswer).toBe("B");
    // A 已被精确移除，发送期间新增的 C 完整保留不丢失！
    expect(liveQueue).toEqual([{ id: "b1:queue:C", text: "C" }]);
  });

  it("reports compile diagnostics cleanly on invalid syntax when complete", () => {
    const result = inspectGenUiSpec("Card(title: ", true);
    expect(result.program).toBeNull();
    expect(result.hasErrors).toBe(true);
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });

  it("tolerates incomplete streaming DSL without throwing", () => {
    const partial = 'Stack([\n  Text("Line 1")\n  Metric("Incomplete"';
    const result = inspectGenUiSpec(partial, false);
    expect(result.program).not.toBeNull();
  });

  it("preserves Apache-2.0 LICENSE and NOTICE attribution files", () => {
    const root = resolve(process.cwd(), "client/genui");
    expect(existsSync(resolve(root, "LICENSE"))).toBe(true);
    expect(existsSync(resolve(root, "NOTICE"))).toBe(true);
    expect(readFileSync(resolve(root, "LICENSE"), "utf8")).toContain("Apache License");
    expect(readFileSync(resolve(root, "NOTICE"), "utf8")).toContain("paseo-plugin-genui");
  });

  it("Round4 H4: blocks all actions while streaming fence is incomplete (complete === false)", async () => {
    let sent = 0;
    let queued = 0;
    let setCalled = 0;
    await runGenUiActions({
      complete: false,
      actions: [
        { kind: "action", type: "set", name: "k", value: "v" },
        { kind: "action", type: "queue", text: "暂存" },
        { kind: "action", type: "send", text: "立即发送" },
      ],
      setValue: () => { setCalled += 1; },
      copy: async () => {},
      openUrl: async () => {},
      toggleOrEnsureQueue: async () => { queued += 1; },
      readLiveQueue: () => [],
      onSend: async () => { sent += 1; },
      onDelivered: () => {},
    });
    expect(sent).toBe(0);
    expect(queued).toBe(0);
    expect(setCalled).toBe(0);
  });

  it("Round4 H4: preserves queued item across [Queue(A), Send(B)] failure retry instead of toggling it off", async () => {
    const queue = new Map<string, QueuedSnapshotEntry>();
    const toggleOrEnsureQueue = async (text: string, keepWhenPresent: boolean) => {
      const id = `b1:queue:${text}`;
      if (queue.has(id) && !keepWhenPresent) {
        queue.delete(id);
      } else {
        queue.set(id, { id, text });
      }
    };
    const readLiveQueue = () => [...queue.values()];
    const sentPayloads: string[] = [];
    let attempt = 0;
    const actions = [
      { kind: "action" as const, type: "queue" as const, text: "选项A" },
      { kind: "action" as const, type: "send" as const, text: "确认提交" },
    ];

    // 第一次点击：A 入队，Send 失败抛错
    await expect(
      runGenUiActions({
        complete: true,
        actions,
        setValue: () => {},
        copy: async () => {},
        openUrl: async () => {},
        toggleOrEnsureQueue,
        readLiveQueue,
        onSend: async (payload) => {
          attempt += 1;
          if (attempt === 1) throw new Error("network down");
          sentPayloads.push(payload);
        },
        onDelivered: (_ans, delivered) => {
          for (const item of delivered) queue.delete(item.id);
        },
      }),
    ).rejects.toThrow("network down");
    expect(readLiveQueue().map((item) => item.text)).toEqual(["选项A"]);

    // 第二次重试点击：A 保持在队列中（不被反选移除），并随 "确认提交" 一起发出
    await runGenUiActions({
      complete: true,
      actions,
      setValue: () => {},
      copy: async () => {},
      openUrl: async () => {},
      toggleOrEnsureQueue,
      readLiveQueue,
      onSend: async (payload) => {
        attempt += 1;
        sentPayloads.push(payload);
      },
      onDelivered: (_ans, delivered) => {
        for (const item of delivered) queue.delete(item.id);
      },
    });
    expect(sentPayloads).toEqual(["选项A\n\n确认提交"]);
    expect(readLiveQueue()).toEqual([]);

    // 纯 Queue 按钮仍保持正常的选中/反选切换语义
    await runGenUiActions({
      complete: true,
      actions: [{ kind: "action", type: "queue", text: "纯暂存" }],
      setValue: () => {},
      copy: async () => {},
      openUrl: async () => {},
      toggleOrEnsureQueue,
      readLiveQueue,
      onDelivered: () => {},
    });
    expect(readLiveQueue().map((item) => item.text)).toEqual(["纯暂存"]);
    await runGenUiActions({
      complete: true,
      actions: [{ kind: "action", type: "queue", text: "纯暂存" }],
      setValue: () => {},
      copy: async () => {},
      openUrl: async () => {},
      toggleOrEnsureQueue,
      readLiveQueue,
      onDelivered: () => {},
    });
    expect(readLiveQueue()).toEqual([]);
  });
});

describe("extractProviderEntries wire compactSnapshot decoding (H5)", () => {
  it("expands compactSnapshot thinkingSets when entries is empty", () => {
    const wirePayload = {
      entries: [],
      fetchedAt: { claude: "2026-12-03T00:00:00Z" },
      compactSnapshot: {
        thinkingSets: [
          {
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "High", isDefault: true },
            ],
            defaultOptionId: "high",
          },
        ],
        entries: [
          {
            provider: "claude",
            label: "Claude",
            enabled: true,
            status: "ready",
            defaultModeId: "auto",
            models: [{ id: "claude-sonnet-4", label: "Claude Sonnet 4", isDefault: true, thinkingSet: 0 }],
          },
        ],
      },
    };
    const entries = extractProviderEntries<{
      provider: string;
      enabled: boolean;
      fetchedAt?: string;
      models?: { id: string; provider?: string; thinkingOptions?: { id: string; label: string }[]; defaultThinkingOptionId?: string }[];
    }>(wirePayload);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      provider: "claude",
      enabled: true,
      fetchedAt: "2026-12-03T00:00:00Z",
    });
    expect(entries[0]!.models?.[0]).toMatchObject({
      id: "claude-sonnet-4",
      provider: "claude",
      defaultThinkingOptionId: "high",
      thinkingOptions: [
        { id: "low", label: "Low" },
        { id: "high", label: "High", isDefault: true },
      ],
    });
  });
});
