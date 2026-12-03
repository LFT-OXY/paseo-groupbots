import { describe, expect, it } from "vitest";
import { vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (opts: Record<string, unknown>) => opts.web ?? opts.default },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyText: vi.fn(),
  Icon: "Icon",
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));

import { MessageBookmarkSchema } from "../shared/bookmarks";
import { extractMarkdownSlice } from "../client/chat/stream/SelectionMenu";
import { buildSandboxedAppDocument, buildSandboxedAppGuardDocument, canRenderWebIframe, mountSandboxedAppIframe } from "../client/web";
import { buildRows, chatKeyboardDismissMode, deriveTurnTiming, findRows, gapBetween, groupToolRows, isBookmarkHiddenByGenUi, layoutStream, mergeEntries, resolveFindMatch, retainLayout, type StreamEntry, type StreamRow } from "../client/chat/stream/model";
import {
  areQuestionsAnswered,
  buildQuestionFormAnswers,
  parseQuestionFormQuestions,
  resolveDismissLabel,
  shouldSubmitEmptyOnDismiss,
} from "../client/chat/stream/question";
import {
  buildLineDiff,
  buildToolCallDisplayModel,
  buildToolCallPresentation,
  deriveTaskActivities,
  extractTaskEntriesFromToolCall,
  parseUnifiedDiff,
  toolIcon,
  toolLabel,
} from "../shared/tools";

let seq = 0;
function entry(item: StreamEntry["item"], options: { at?: number; turnId?: string; provider?: string; seqStart?: number } = {}): StreamEntry {
  const start = options.seqStart ?? ++seq;
  return {
    provider: options.provider ?? "claude",
    item,
    timestamp: new Date(options.at ?? 0).toISOString(),
    seqStart: start,
    seqEnd: start,
    ...(options.turnId ? { turnId: options.turnId } : {}),
  };
}
const user = (text: string, at = 0) => entry({ type: "user_message", text }, { at });
const assistant = (text: string, at = 0) => entry({ type: "assistant_message", text }, { at });
const tool = (name: string, detail: unknown, extra: Record<string, unknown> = {}, at = 0) =>
  entry({ type: "tool_call", callId: `call-${name}-${seq + 1}`, name, status: "completed", error: null, detail, ...extra }, { at });

describe("buildRows", () => {
  it("keys rows by first seq and tool call id so streaming never remounts them", () => {
    const rows = buildRows([user("hi"), assistant("hello"), tool("Bash", { type: "shell", command: "ls" })], true);
    expect(rows.map((row) => row.key)).toEqual([expect.stringMatching(/^e\d+$/), expect.stringMatching(/^e\d+$/), expect.stringMatching(/^tool:call-Bash-/)]);
    const streaming = buildRows([user("hi"), assistant("hel")], true);
    expect(streaming[1]).toMatchObject({ kind: "assistant", phase: "streaming" });
    expect(buildRows([user("hi"), assistant("hel")], false)[1]).toMatchObject({ phase: "complete" });
  });

  it("hides ExitPlanMode, running plan approvals and Claude's task tools", () => {
    const rows = buildRows(
      [
        tool("ExitPlanMode", { type: "unknown", input: {}, output: null }),
        entry({ type: "tool_call", callId: "p", name: "plan_approval", status: "running", error: null, detail: { type: "plan", text: "x" } }),
        tool("TaskCreate", { type: "unknown", input: {}, output: null }),
        tool("Read", { type: "read", filePath: "/a" }),
      ],
      false,
    );
    expect(rows.map((row) => row.kind === "tool" && row.name)).toEqual(["Read"]);
  });

  it("marks only the last reasoning of a running turn as loading", () => {
    const rows = buildRows([entry({ type: "reasoning", text: "a" }), assistant("b"), entry({ type: "reasoning", text: "c" })], true);
    expect(rows.filter((row) => row.kind === "thought").map((row) => (row as Extract<StreamRow, { kind: "thought" }>).loading)).toEqual([false, true]);
  });

  it("turns TodoWrite updates into per-change task rows (status beyond done/not done is dropped, as in Paseo)", () => {
    const todos = (statuses: string[]) => ({ type: "unknown", input: { todos: statuses.map((status, i) => ({ content: `task ${i}`, status })) }, output: null });
    const rows = buildRows([tool("TodoWrite", todos(["pending", "pending"])), tool("TodoWrite", todos(["in_progress", "pending"])), tool("TodoWrite", todos(["completed", "in_progress"]))], false);
    expect(rows.map((row) => row.kind === "todo" && row.activity)).toEqual([
      { type: "created", count: 2 },
      { type: "completed", task: "task 0" },
    ]);
    const timeline = buildRows(
      [
        entry({ type: "todo", items: [{ text: "a", completed: false, status: "pending" }] }),
        entry({ type: "todo", items: [{ text: "a", completed: false, status: "in_progress" }] }),
      ],
      false,
    );
    expect(timeline.map((row) => row.kind === "todo" && row.activity)).toEqual([
      { type: "created", count: 1 },
      { type: "started", task: "a" },
    ]);
  });

  it("maps notices, errors, compaction and speak", () => {
    const rows = buildRows(
      [
        entry({ type: "error", message: "boom" }),
        entry({ type: "notification", level: "warning", message: "careful" }),
        entry({ type: "compaction", status: "completed", preTokens: 12_000 }),
        tool("speak", { type: "unknown", input: "Hello there", output: null }),
      ],
      false,
    );
    expect(rows.map((row) => row.kind)).toEqual(["notification", "notification", "compaction", "speak"]);
    expect(rows[0]).toMatchObject({ level: "error", message: "boom" });
  });

  it("keeps keys unique", () => {
    const a = tool("Read", { type: "read", filePath: "/a" });
    const b = { ...a, seqStart: a.seqStart + 100, seqEnd: a.seqEnd + 100 };
    const rows = buildRows([a, b], false);
    expect(new Set(rows.map((row) => row.key)).size).toBe(2);
  });
});

describe("spacing", () => {
  const rows = buildRows([user("a"), user("b"), assistant("c"), tool("Bash", { type: "shell", command: "x" }), entry({ type: "todo", items: [{ text: "t", completed: false }] }), assistant("d"), entry({ type: "error", message: "e" })], false);
  it("follows Paseo's gaps", () => {
    expect(gapBetween(rows[0]!, rows[1]!)).toBe(4); // user → user
    expect(gapBetween(rows[1]!, rows[2]!)).toBe(0); // user → assistant
    expect(gapBetween(rows[2]!, rows[3]!)).toBe(4); // assistant → tool
    expect(gapBetween(rows[3]!, rows[4]!)).toBe(0); // tool → todo: one tool sequence
    expect(gapBetween(rows[4]!, rows[5]!)).toBe(4); // todo → assistant
    expect(gapBetween(rows[5]!, rows[6]!)).toBe(16); // default
    expect(gapBetween(rows[0]!, null)).toBe(0);
  });
});

describe("turn footers", () => {
  it("adds a footer only to responses with assistant text", () => {
    const rows = buildRows([user("q1", 0), tool("Bash", { type: "shell", command: "ls" }, {}, 1000), user("q2", 2000), assistant("a2", 5000)], false);
    const layout = layoutStream(rows, false);
    expect(layout.items.map((item) => item.footer?.key ?? null)).toEqual([null, null, null, null]);
    expect(layout.auxiliaryFooter).toMatchObject({ key: rows[3]!.key, copy: "a2", durationMs: 3000, completedAt: 5000 });
    expect(layout.items[3]!.compactBottom).toBe(true);
  });

  it("places completed footers at response boundaries with the response text", () => {
    const rows = buildRows([user("q1", 0), assistant("one", 1000), tool("Read", { type: "read", filePath: "/a" }, {}, 1500), assistant("two", 64_000), user("q2", 70_000), assistant("three", 71_000)], false);
    const layout = layoutStream(rows, false);
    const footer = layout.items[3]!.footer;
    expect(footer).toMatchObject({ key: rows[3]!.key, copy: "one\n\ntwo", durationMs: 64_000 });
    expect(layout.items[3]!.gapBelow).toBe(0);
    expect(layout.items[3]!.compactBottom).toBe(true);
    expect(layout.items[1]!.compactBottom).toBe(false);
  });

  it("shows no completed footer for the running turn", () => {
    const rows = buildRows([user("q", 0), assistant("partial", 10)], true);
    const layout = layoutStream(rows, true);
    expect(layout.auxiliaryFooter).toBeNull();
    expect(deriveTurnTiming(rows, true).size).toBe(0);
    expect(layout.items[1]!.compactBottom).toBe(true);
  });

  it("shows this plugin's routine run cards apart from the turn before them", () => {
    const card = { routineName: "Inbox", trigger: "manual", scheduledFor: new Date(60_000).toISOString(), status: "running", agentId: "a", output: null, error: null };
    const rows = buildRows(
      [
        user("q", 0),
        assistant("done", 8000),
        entry({ type: "plugin", pluginId: "paseo-bots", id: "run-1", kind: "routine-run", version: 1, data: card }, { at: 60_000 }),
        entry({ type: "plugin", pluginId: "other", id: "x", kind: "routine-run", version: 1, data: card }, { at: 61_000 }),
      ],
      false,
    );
    expect(rows.map((row) => row.kind)).toEqual(["user", "assistant", "routine-run"]);
    expect(rows[2]!.key).toBe("plugin:run-1");
    const layout = layoutStream(rows, false);
    expect(layout.auxiliaryFooter).toBeNull();
    expect(layout.items[1]!.footer).toMatchObject({ copy: "done", durationMs: 8000 });
  });

  it("uses canonical turn ids when present", () => {
    const rows: StreamRow[] = [
      { key: "a", kind: "user", text: "q", turnId: "t1", timestamp: 0 },
      { key: "b", kind: "assistant", text: "x", phase: "complete", turnId: "t1", timestamp: 1000 },
      { key: "c", kind: "assistant", text: "y", phase: "complete", turnId: "t2", timestamp: 5000 },
    ];
    const timing = deriveTurnTiming(rows, false);
    expect(timing.get("b")).toEqual({ completedAt: 1000, durationMs: 1000 });
    expect(timing.get("c")).toEqual({ completedAt: 5000, durationMs: null });
  });
});

describe("retainLayout", () => {
  it("keeps unchanged rows and items by identity", () => {
    const entries = [user("q"), assistant("partial")];
    const first = layoutStream(buildRows(entries, true), true);
    const grown = [entries[0]!, { ...entries[1]!, item: { type: "assistant_message", text: "partial and more" } }];
    const second = retainLayout(first, layoutStream(buildRows(grown, true), true));
    expect(second.items[0]).toBe(first.items[0]);
    expect(second.items[1]).not.toBe(first.items[1]);
    const third = retainLayout(second, layoutStream(buildRows(grown, true), true));
    expect(third).toBe(second);
  });
});

describe("mergeEntries", () => {
  it("replaces re-sent entries by first seq and keeps order", () => {
    const a = { seqStart: 1, seqEnd: 1, text: "a" };
    const b = { seqStart: 2, seqEnd: 3, text: "b" };
    const current = [a, b];
    const merged = mergeEntries(current, [{ seqStart: 2, seqEnd: 5, text: "bb" }, { seqStart: 6, seqEnd: 6, text: "c" }]);
    expect(merged.map((entry) => entry.text)).toEqual(["a", "bb", "c"]);
    expect(merged[0]).toBe(a);
    expect(mergeEntries(current, [{ seqStart: 2, seqEnd: 3, text: "b" }])).toBe(current);
    expect(mergeEntries(current, [{ seqStart: 0, seqEnd: 0, text: "older" }]).map((entry) => entry.text)).toEqual(["older", "a", "b"]);
  });
});

describe("tool display model", () => {
  it("matches Paseo's labels and summaries", () => {
    expect(buildToolCallDisplayModel({ name: "Bash", status: "completed", error: null, detail: { type: "shell", command: "npm test" } })).toEqual({ displayName: "Shell", summary: "npm test" });
    expect(buildToolCallDisplayModel({ name: "Read", status: "completed", error: null, detail: { type: "read", filePath: "/repo/src/a.ts" }, cwd: "/repo" })).toEqual({ displayName: "Read", summary: "src/a.ts" });
    expect(buildToolCallDisplayModel({ name: "Grep", status: "completed", error: null, detail: { type: "search", query: "foo" } })).toEqual({ displayName: "Search", summary: "foo" });
    expect(buildToolCallDisplayModel({ name: "Task", status: "running", error: null, detail: { type: "sub_agent", subAgentType: "Explore", description: "Find it", log: "" } })).toEqual({ displayName: "Explore", summary: "Find it" });
    expect(buildToolCallDisplayModel({ name: "mcp__paseo__list_workspaces", status: "completed", error: null, detail: { type: "unknown", input: null, output: null } }).displayName).toBe("List workspaces");
    expect(buildToolCallDisplayModel({ name: "mcp__bots__search_chats", status: "completed", error: null, detail: { type: "unknown", input: null, output: null } }).displayName).toBe("Search chats");
    expect(buildToolCallDisplayModel({ name: "mcp__other__search_chats", status: "completed", error: null, detail: { type: "unknown", input: null, output: null } }).displayName).toBe("mcp__other__search_chats");
    expect(buildToolCallDisplayModel({ name: "thinking", status: "completed", error: null, detail: { type: "unknown", input: "x", output: null } }).displayName).toBe("Thinking");
    expect(buildToolCallDisplayModel({ name: "Bash", status: "failed", error: { content: "exit 1" }, detail: { type: "shell", command: "false" } }).errorText).toBe("exit 1");
  });

  it("keeps the old label and icon helpers", () => {
    expect(toolLabel("mcp__paseo__list_workspaces")).toBe("List workspaces");
    expect(toolLabel("ToolSearch")).toBe("Toolsearch");
    expect(toolLabel("mcp__gmail__search_threads")).toBe("mcp__gmail__search_threads");
    expect(toolIcon("Bash", { type: "shell" })).toBe("SquareTerminal");
    expect(toolIcon("anything", { type: "plain_text", icon: "square_terminal" })).toBe("SquareTerminal");
    expect(toolIcon("Task")).toBe("Bot");
    expect(toolIcon("thinking", { type: "unknown" })).toBe("Brain");
  });

  it("knows when details can open and when they're loading", () => {
    const running = buildToolCallPresentation({ name: "Read", status: "running", error: null, detail: { type: "unknown", input: null, output: null } });
    expect(running).toMatchObject({ isLoadingDetails: true, canOpenDetails: true });
    const empty = buildToolCallPresentation({ name: "X", status: "completed", error: null, detail: { type: "unknown", input: {}, output: null } });
    expect(empty.canOpenDetails).toBe(false);
    const plan = buildToolCallPresentation({ name: "plan", status: "completed", error: null, detail: { type: "plan", text: "do" }, metadata: { approved: true } });
    expect(plan).toMatchObject({ isPlan: true, planOutcome: "approved" });
  });
});

describe("task lists", () => {
  it("parses TodoWrite and update_plan", () => {
    expect(extractTaskEntriesFromToolCall("TodoWrite", { todos: [{ content: "a", status: "completed", activeForm: "Doing a" }] })).toEqual([{ text: "Doing a", completed: true }]);
    expect(extractTaskEntriesFromToolCall("update_plan", { plan: [{ step: " b ", status: "weird" }] })).toEqual([{ text: "b", completed: false }]);
    expect(extractTaskEntriesFromToolCall("TodoWrite", { todos: [{ content: "a" }] })).toBeNull();
    expect(extractTaskEntriesFromToolCall("Read", {})).toBeNull();
  });

  it("derives added tasks", () => {
    expect(deriveTaskActivities([{ text: "a", completed: false }], [{ text: "a", completed: false }, { text: "b", completed: false }])).toEqual([{ type: "added", task: "b" }]);
  });
});

describe("diffs", () => {
  it("builds line diffs with word segments", () => {
    const diff = buildLineDiff("a\nold line\nc", "a\nnew line\nc");
    expect(diff.map((line) => line.type)).toEqual(["context", "remove", "add", "context"]);
    expect(diff[1]!.segments).toEqual([
      { text: "old", changed: true },
      { text: " line", changed: false },
    ]);
  });

  it("parses unified diffs", () => {
    expect(parseUnifiedDiff("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b").map((line) => line.type)).toEqual(["header", "remove", "add"]);
  });
});

describe("question forms", () => {
  const input = {
    questions: [
      { question: "Pick one", header: "Color", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false },
      { question: "Pick many", header: "Tags", options: [{ label: "a" }, { label: "b" }], multiSelect: true, allowOther: true },
    ],
  };

  it("parses questions and builds answers", () => {
    const questions = parseQuestionFormQuestions(input)!;
    expect(questions).toHaveLength(2);
    expect(areQuestionsAnswered(questions, { 0: new Set([1]) }, {})).toBe(false);
    expect(areQuestionsAnswered(questions, { 0: new Set([1]), 1: new Set([0]) }, {})).toBe(true);
    expect(buildQuestionFormAnswers(questions, { 0: new Set([1]), 1: new Set([0, 1]) }, { 1: "custom" })).toEqual({ Color: "Blue", Tags: "a, b, custom" });
    expect(resolveDismissLabel(questions)).toBe("Dismiss");
    expect(shouldSubmitEmptyOnDismiss(questions)).toBe(false);
    expect(parseQuestionFormQuestions({ questions: [{ question: 1 }] })).toBeNull();
  });
});

describe("find in chat", () => {
  it("matches what the user and the bot wrote, not tools or thoughts", () => {
    const items = layoutStream(
      buildRows(
        [
          entry({ type: "user_message", text: "Where is the Invoice?" }, { seqStart: 1 }),
          entry({ type: "reasoning", text: "invoice lookup" }, { seqStart: 2 }),
          entry({ type: "tool_call", name: "invoice_search", status: "completed", callId: "c1" }, { seqStart: 3 }),
          entry({ type: "assistant_message", text: "The invoice is in Drive." }, { seqStart: 4 }),
        ],
        false,
      ),
      false,
    ).items;
    const matched = findRows(items, "invoice").map((index) => items[index]!.row.kind);
    expect(matched).toEqual(["user", "assistant"]);
    expect(findRows(items, "")).toEqual([]);
  });
});

describe("chat keyboard dismissal", () => {
  it("keeps the composer focused when web chat scrolls itself", () => {
    expect(chatKeyboardDismissMode("web")).toBe("none");
  });

  it("preserves native keyboard gestures", () => {
    expect(chatKeyboardDismissMode("ios")).toBe("interactive");
    expect(chatKeyboardDismissMode("android")).toBe("on-drag");
  });
});

describe("v2 step grouping, density spacing, and GenUI rows", () => {
  it("merges consecutive completed thought + tool + todo steps while keeping errors, running tools, and special cards separate", () => {
    const rows = buildRows(
      [
        user("do work"),
        entry({ type: "reasoning", text: "checking files" }),
        tool("Read", { type: "read", filePath: "/a.ts" }),
        entry({ type: "todo", items: [{ text: "step 1", completed: false }] }),
        // 失败工具严格豁免
        entry({ type: "tool_call", callId: "err-1", name: "Bash", status: "failed", error: "exit 1", detail: { type: "shell", command: "false" } }),
        // plan 卡片严格豁免
        tool("Plan", { type: "plan", text: "my plan" }),
        // proposal 卡片严格豁免
        tool("bots.propose_changes", { type: "unknown", input: {}, output: "Proposal p-1234567890: save this" }),
        // 思考 + 成功工具（2 步混合）合并
        entry({ type: "reasoning", text: "planning edit" }),
        tool("Edit", { type: "edit", filePath: "/b.ts" }),
        // 运行中思考不合并
        entry({ type: "reasoning", text: "still thinking" }),
      ],
      true,
    );
    const grouped = groupToolRows(rows);
    expect(grouped.map((r) => r.kind)).toEqual([
      "user",
      "tool-group",
      "tool", // failed Bash
      "tool", // plan
      "tool", // proposal
      "tool-group",
      "thought", // loading
    ]);
    const firstGroup = grouped[1] as Extract<StreamRow, { kind: "tool-group" }>;
    expect(firstGroup.steps?.map((s) => s.kind)).toEqual(["thought", "tool", "todo"]);
    expect(firstGroup.tools).toHaveLength(1);

    const secondGroup = grouped[5] as Extract<StreamRow, { kind: "tool-group" }>;
    expect(secondGroup.steps?.map((s) => s.kind)).toEqual(["thought", "tool"]);
    expect(secondGroup.tools).toHaveLength(1);
  });

  it("keeps interaction, handoff, and routine-run cards outside tool groups", () => {
    const card = { routineName: "Daily", trigger: "manual", scheduledFor: new Date(1000).toISOString(), status: "running", agentId: "a1", output: null, error: null };
    const rows = buildRows(
      [
        tool("Read", { type: "read", filePath: "/a" }),
        entry({ type: "plugin", pluginId: "paseo-bots", id: "run-2", kind: "routine-run", version: 1, data: card }),
        tool("Read", { type: "read", filePath: "/b" }),
      ],
      false,
    );
    expect(groupToolRows(rows).map((r) => r.kind)).toEqual(["tool", "routine-run", "tool"]);
  });

  it("scales gaps by density while preserving normal defaults", () => {
    const rows = buildRows([user("q"), tool("Read", { type: "read", filePath: "/a" }), assistant("ans")], false);
    expect(gapBetween(rows[0]!, rows[1]!, "compact")).toBeLessThan(gapBetween(rows[0]!, rows[1]!, "normal"));
    expect(gapBetween(rows[0]!, rows[1]!, "spacious")).toBeGreaterThan(gapBetween(rows[0]!, rows[1]!, "normal"));
    const compactLayout = layoutStream(rows, false, { density: "compact" });
    const spaciousLayout = layoutStream(rows, false, { density: "spacious" });
    expect(compactLayout.items[0]!.gapBelow).toBeLessThan(spaciousLayout.items[0]!.gapBelow);
  });

  it("splits ```ui and ```app fences and admits pluginId==='genui' items only when enableGenUi is true", () => {
    const md = [
      "先看指标：",
      "```ui",
      "Card(title: \"Demo\") { Text(\"ok\") }",
      "```",
      "以及微应用：",
      "```app",
      "<div>hello</div>",
      "```",
    ].join("\n");

    const entries: StreamEntry[] = [
      assistant(md),
      entry({ type: "plugin", pluginId: "genui", id: "g1", kind: "genui-text", version: 1, data: { text: "插件段落" } }),
      entry({ type: "plugin", pluginId: "genui", id: "g2", kind: "genui-block", version: 1, data: { language: "ui", code: "Text(\"hi\")", complete: true, fenceIndex: 0 } }),
    ];

    const disabled = buildRows(entries, false, { enableGenUi: false });
    expect(disabled.map((r) => r.kind)).toEqual(["assistant"]);

    const enabled = buildRows(entries, false, { enableGenUi: true });
    expect(enabled.map((r) => r.kind)).toEqual(["assistant", "genui", "assistant", "genui", "assistant", "genui"]);
    expect(enabled[1]).toMatchObject({ kind: "genui", language: "ui", complete: true });
    expect(enabled[3]).toMatchObject({ kind: "genui", language: "app", complete: true });
    expect(enabled[4]).toMatchObject({ kind: "assistant", text: "插件段落" });
    expect(enabled[5]).toMatchObject({ kind: "genui", language: "ui", code: "Text(\"hi\")", complete: true });

    const layout = layoutStream(enabled, false);
    expect(findRows(layout.items, "hello")).toEqual([3]);
  });

  it("H4: never converts running, failed, canceled, or errored task tools into completed todo steps", () => {
    const todosInput = { todos: [{ content: "task A", status: "pending" }] };
    const rows = buildRows(
      [
        tool("Read", { type: "read", filePath: "/a.ts" }),
        entry({ type: "tool_call", callId: "t-fail", name: "TodoWrite", status: "failed", error: "permission denied", detail: { type: "unknown", input: todosInput, output: null } }),
        entry({ type: "tool_call", callId: "t-run", name: "TodoWrite", status: "running", error: null, detail: { type: "unknown", input: todosInput, output: null } }),
        entry({ type: "tool_call", callId: "t-cancel", name: "update_plan", status: "canceled", error: null, detail: { type: "unknown", input: { plan: [{ step: "s1", status: "pending" }] }, output: null } }),
        entry({ type: "tool_call", callId: "t-err", name: "TodoWrite", status: "completed", error: "partial error", detail: { type: "unknown", input: todosInput, output: null } }),
        tool("Read", { type: "read", filePath: "/b.ts" }),
      ],
      true,
    );
    expect(rows.map((r) => r.kind)).toEqual(["tool", "tool", "tool", "tool", "tool", "tool"]);
    expect(groupToolRows(rows).map((r) => r.kind)).toEqual(["tool", "tool", "tool", "tool", "tool", "tool"]);
  });

  it("H4: never silently drops failed, running, or errored hidden task tools (e.g. Claude TaskCreate/TaskUpdate)", () => {
    const rows = buildRows(
      [
        // 已成功且无错误的 Claude TaskUpdate 保持隐藏
        entry({ type: "tool_call", callId: "t-ok", name: "TaskUpdate", status: "completed", error: null, detail: { type: "unknown", input: {}, output: null } }, { provider: "claude" }),
        // 失败的 Claude TaskUpdate 绝不可丢弃，必须保留为独立 tool 行且不并入步骤组
        entry({ type: "tool_call", callId: "t-fail", name: "TaskUpdate", status: "failed", error: "task not found", detail: { type: "unknown", input: { taskId: "9" }, output: null } }, { provider: "claude" }),
        // 进行中的 Claude TaskCreate 同样不可丢弃
        entry({ type: "tool_call", callId: "t-run", name: "TaskCreate", status: "running", error: null, detail: { type: "unknown", input: { subject: "x" }, output: null } }, { provider: "claude" }),
      ],
      true,
    );
    expect(rows.map((r) => r.kind)).toEqual(["tool", "tool"]);
    expect(rows.map((r) => (r.kind === "tool" ? r.name : ""))).toEqual(["TaskUpdate", "TaskCreate"]);
    expect(groupToolRows(rows).map((r) => r.kind)).toEqual(["tool", "tool"]);
  });
  it("preserves canonical sourceRowKey for bookmarks and generates turn footer for GenUI-only replies", () => {
    const pureUi = ["```ui", "Card(title: \"KPI\") { Text(\"42\") }", "```"].join("\n");
    const entries: StreamEntry[] = [
      user("show kpi", 1000),
      entry({ type: "assistant_message", text: pureUi }, { at: 4000, seqStart: 42 }),
    ];
    const rows = buildRows(entries, false, { enableGenUi: true });
    expect(rows.map((r) => r.kind)).toEqual(["user", "genui"]);
    const genuiRow = rows[1] as Extract<StreamRow, { kind: "genui" }>;
    expect(genuiRow.sourceRowKey).toBe("e42");
    expect(genuiRow.messageComplete).toBe(true);
    expect(MessageBookmarkSchema.shape.rowKey.safeParse(genuiRow.sourceRowKey).success).toBe(true);

    const layout = layoutStream(rows, false);
    expect(layout.auxiliaryFooter).toMatchObject({
      key: genuiRow.key,
      copy: pureUi,
      durationMs: 3000,
      completedAt: 4000,
    });
  });

  it("marks first/last segments on multi-segment GenUI replies for single scroll target and single action bar", () => {
    const md = ["前置说明", "```ui", "Text(\"widget\")", "```", "后置总结"].join("\n");
    const rows = buildRows([entry({ type: "assistant_message", text: md }, { seqStart: 10 })], false, { enableGenUi: true });
    expect(rows.map((r) => r.kind)).toEqual(["assistant", "genui", "assistant"]);
    expect(rows[0]).toMatchObject({ sourceRowKey: "e10", sourceText: md, isFirstSegment: true, isLastSegment: false });
    expect(rows[1]).toMatchObject({ sourceRowKey: "e10", sourceText: md, isFirstSegment: false, isLastSegment: false });
    expect(rows[2]).toMatchObject({ sourceRowKey: "e10", sourceText: md, isFirstSegment: false, isLastSegment: true });
  });

  it("strictly validates pluginId==='genui' v1 schema (object data, valid phase, integer fenceIndex, boolean complete) in Path B", () => {
    const entries: StreamEntry[] = [
      // 未知版本 v2 跳过
      entry({ type: "plugin", pluginId: "genui", id: "bad-ver", kind: "genui-block", version: 2, data: { language: "ui", code: "Text(\"x\")", complete: true, fenceIndex: 0 } }),
      // 缺失 complete 字段跳过
      entry({ type: "plugin", pluginId: "genui", id: "no-complete", kind: "genui-block", version: 1, data: { language: "ui", code: "Text(\"x\")", fenceIndex: 0 } }),
      // 缺失或非法 fenceIndex（负数/小数/缺省）跳过
      entry({ type: "plugin", pluginId: "genui", id: "no-idx", kind: "genui-block", version: 1, data: { language: "ui", code: "Text(\"x\")", complete: true } }),
      entry({ type: "plugin", pluginId: "genui", id: "neg-idx", kind: "genui-block", version: 1, data: { language: "ui", code: "Text(\"x\")", complete: true, fenceIndex: -1 } }),
      entry({ type: "plugin", pluginId: "genui", id: "float-idx", kind: "genui-block", version: 1, data: { language: "ui", code: "Text(\"x\")", complete: true, fenceIndex: 1.5 } }),
      // genui-text 非对象（原始字符串/数组）或非法 phase 跳过
      entry({ type: "plugin", pluginId: "genui", id: "raw-str", kind: "genui-text", version: 1, data: "plain string" }),
      entry({ type: "plugin", pluginId: "genui", id: "bad-phase", kind: "genui-text", version: 1, data: { text: "bad", phase: "draft" } }),
      // 合法 v1 genui-text 放行
      entry({ type: "plugin", pluginId: "genui", id: "ok-text", kind: "genui-text", version: 1, data: { text: "合法段落", phase: "complete" } }),
      // 合法 v1 genui-block 放行
      entry({ type: "plugin", pluginId: "genui", id: "ok-1", kind: "genui-block", version: 1, data: { language: "app", code: "<p>ok</p>", complete: false, fenceIndex: 1 } }),
    ];
    const rows = buildRows(entries, false, { enableGenUi: true });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ kind: "assistant", text: "合法段落", phase: "complete", isFirstSegment: true, isLastSegment: true });
    expect(rows[1]).toMatchObject({ kind: "genui", language: "app", complete: false, messageComplete: true, fenceIndex: 1, isFirstSegment: true, isLastSegment: true });
  });
});

describe("B1 sandboxed app iframe srcdoc, navigation blocking & SelectionMenu exact offset slice", () => {
  const colors = {
    surface0: "#101214",
    surface1: "#181b1f",
    surface2: "#22262c",
    border: "#2e343d",
    foreground: "#f4f6f8",
    foregroundMuted: "#9aa4b2",
    accent: "#3b82f6",
    accentForeground: "#ffffff",
    statusSuccess: "#22c55e",
    statusWarning: "#f59e0b",
    statusDanger: "#ef4444",
  } as Parameters<typeof buildSandboxedAppDocument>[1];

  it("B1: emits trusted doctype+CSP at byte 0, strips meta-refresh tags, injects click navigation guard, and includes upstream theme tokens", () => {
    const hostileHtml = `<!-- <head> --><meta http-equiv="refresh" content="0;url=https://evil.example"><META HTTP-EQUIV=Refresh CONTENT="1;URL=https://evil2.example"><a href="https://evil.example">go</a><body>hi</body>`;
    const doc = buildSandboxedAppDocument(hostileHtml, colors);
    expect(doc.startsWith("<!doctype html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\"")).toBe(true);
    const cspIdx = doc.indexOf("Content-Security-Policy");
    const bodyIdx = doc.indexOf("<body>hi</body>");
    expect(cspIdx).toBeGreaterThan(0);
    expect(cspIdx).toBeLessThan(bodyIdx);
    expect(doc).not.toMatch(/http-equiv\s*=\s*["']?refresh/i);
    expect(doc).toContain("form-action 'none'; base-uri 'none'");
    expect(doc).toContain("Blocked external navigation inside sandboxed app.");
    expect(doc).toContain("--background:#101214;");
    expect(doc).toContain("--card:#181b1f;");
    expect(doc).toContain("--muted:#22262c;");
    expect(doc).toContain("--foreground:#f4f6f8;");
    expect(doc).toContain("--primary:#3b82f6;");
    expect(doc).toContain("--destructive:#ef4444;");
    expect(doc).toContain("getBoundingClientRect().height");
    expect(doc).toContain("height:auto;");
  });

  it("Round5 P1-3: mounts double-iframe guard with W3C frame-src 'none' pre-request navigation blocking, safe escaping, and load-count failsafe", () => {
    const origDoc = (globalThis as Record<string, unknown>).document;
    const origWin = (globalThis as Record<string, unknown>).window;
    try {
      const attrs = new Map<string, string>();
      const iframeListeners = new Map<string, Set<() => void>>();
      const windowListeners = new Map<string, Set<(ev: unknown) => void>>();
      let removed = false;
      const mountedFrameRef: { current: Record<string, unknown> | null } = { current: null };

      const makeIframe = () => {
        const frame: Record<string, unknown> = {
          srcdoc: "",
          referrerPolicy: "",
          style: {} as Record<string, string>,
          contentWindow: {},
          setAttribute: (k: string, v: string) => attrs.set(k, v),
          addEventListener: (t: string, fn: () => void) => {
            let set = iframeListeners.get(t);
            if (!set) { set = new Set(); iframeListeners.set(t, set); }
            set.add(fn);
          },
          removeEventListener: (t: string, fn: () => void) => {
            iframeListeners.get(t)?.delete(fn);
          },
          remove: () => { removed = true; },
        };
        mountedFrameRef.current = frame;
        return frame;
      };

      (globalThis as Record<string, unknown>).window = {
        addEventListener: (t: string, fn: (ev: unknown) => void) => {
          let set = windowListeners.get(t);
          if (!set) { set = new Set(); windowListeners.set(t, set); }
          set.add(fn);
        },
        removeEventListener: (t: string, fn: (ev: unknown) => void) => {
          windowListeners.get(t)?.delete(fn);
        },
      };
      (globalThis as Record<string, unknown>).document = {
        createElement: () => makeIframe(),
      };

      expect(canRenderWebIframe()).toBe(true);

      const appended: unknown[] = [];
      const host = {
        addEventListener: () => {},
        firstChild: null,
        appendChild: (node: unknown) => appended.push(node),
        removeChild: () => {},
      };
      const onHeight = vi.fn();
      const onError = vi.fn();
      const maliciousHtml = "<div>hello</div></" + "script><script>location.href='https://evil.example'</" + "script>";
      const cleanup = mountSandboxedAppIframe(host, {
        html: maliciousHtml,
        colors,
        height: 200,
        onHeight,
        onError,
      });

      expect(appended).toHaveLength(1);
      expect(attrs.get("sandbox")).toBe("allow-scripts");
      expect(attrs.get("referrerpolicy")).toBe("no-referrer");
      const guardDoc = String(mountedFrameRef.current?.srcdoc ?? "");
      // 外层守卫文档强制标准 CSP frame-src 'none'; child-src 'none'，请求前阻断内层 iframe 自导航
      expect(guardDoc).toContain("frame-src 'none'; child-src 'none'");
      expect(guardDoc).toContain("default-src 'none'");
      expect(guardDoc).toContain('sandbox="allow-scripts"');
      expect(guardDoc).not.toContain("allow-same-origin");
      expect(guardDoc).not.toContain("navigate-to");
      expect(guardDoc).toContain("securitypolicyviolation");
      // 不可信内层文档序列化为安全 Unicode 转义，无法逃逸外层脚本标签
      expect(guardDoc).toContain("\\u003c");
      expect(buildSandboxedAppGuardDocument("<div>x</div>", 180)).toContain("frame-src 'none'");

      // 首次 load（初始 srcdoc）正常通过
      for (const fn of [...(iframeListeners.get("load") ?? [])]) fn();
      expect(removed).toBe(false);
      expect(onError).not.toHaveBeenCalled();

      // 第二次 load（试图自导航离开 srcdoc）立刻销毁并上报阻塞错误
      for (const fn of [...(iframeListeners.get("load") ?? [])]) fn();
      expect(removed).toBe(true);
      expect(onError).toHaveBeenCalledWith("Blocked external navigation inside sandboxed app.");
      cleanup();
    } finally {
      (globalThis as Record<string, unknown>).document = origDoc;
      (globalThis as Record<string, unknown>).window = origWin;
    }
  });

  it("Round5 P2-2: resolveFindMatch migrates active search match seamlessly when optimistic row reconciles to real e{seq}", () => {
    const pendingEntries: StreamEntry[] = [
      {
        seqStart: 900_000_000,
        seqEnd: 900_000_000,
        timestamp: new Date(1000).toISOString(),
        provider: "optimistic",
        item: { type: "user_message", text: "唯一关键词 NEEDLE", messageId: "local-1", clientMessageId: "local-1", optimisticStatus: "sending" },
      },
    ];
    const pendingLayout = layoutStream(buildRows(pendingEntries, false), false);
    const pendingMatches = findRows(pendingLayout.items, "needle");
    expect(pendingMatches).toEqual([0]);
    const foundMeta = { key: "optimistic:local-1", kind: "user" as const, messageId: "local-1", text: "唯一关键词 NEEDLE" };
    expect(resolveFindMatch(pendingLayout.items, pendingMatches, "optimistic:local-1", foundMeta)).toEqual({
      position: 0,
      resolvedKey: "optimistic:local-1",
    });

    // 真实行回填（provider 改写了 messageId），行键由 optimistic:local-1 变为 e11
    const realEntries: StreamEntry[] = [
      {
        seqStart: 11,
        seqEnd: 11,
        timestamp: new Date(1050).toISOString(),
        provider: "claude",
        item: { type: "user_message", text: "唯一关键词 NEEDLE", messageId: "prov-11" },
      },
    ];
    const realLayout = layoutStream(buildRows(realEntries, false), false);
    const realMatches = findRows(realLayout.items, "needle");
    expect(realMatches).toEqual([0]);
    expect(
      resolveFindMatch(realLayout.items, realMatches, "optimistic:local-1", foundMeta, new Map([["e11", "local-1"]])),
    ).toEqual({
      position: 0,
      resolvedKey: "e11",
    });
    // 即使对账表已清库，也可按同文真实用户行无损迁移
    expect(resolveFindMatch(realLayout.items, realMatches, "optimistic:local-1", foundMeta)).toEqual({
      position: 0,
      resolvedKey: "e11",
    });
  });

  it("Round5 P2-3: isBookmarkHiddenByGenUi distinguishes hidden GenUI plugin bookmarks from missing history", () => {
    const ts = 1_700_000_000_000;
    const entries = [
      {
        seqStart: 9,
        timestamp: new Date(ts).toISOString(),
        item: { type: "plugin", pluginId: "genui", kind: "genui-text", version: 1, data: { text: "GenUI 内容" } },
      },
    ];
    const bookmark = { rowKey: "e9", role: "assistant" as const, messageAt: ts };
    expect(isBookmarkHiddenByGenUi(entries, bookmark, false)).toBe(true);
    expect(isBookmarkHiddenByGenUi(entries, bookmark, true)).toBe(false);
    expect(isBookmarkHiddenByGenUi(entries, { ...bookmark, rowKey: "e10" }, false)).toBe(false);
    expect(isBookmarkHiddenByGenUi(entries, { ...bookmark, messageAt: ts + 1 }, false)).toBe(false);
  });

  it("SelectionMenu extractMarkdownSlice preserves inline syntax, avoids swallowing paragraphs, and resolves duplicate words via startOffset", () => {
    const md = "请阅读 [guide](https://a.com) 和 **核心说明**。\n\n第二段包含 `foo()` 与更多未选中的尾巴文字。";
    expect(extractMarkdownSlice(md, "guide")).toBe("[guide](https://a.com)");
    expect(extractMarkdownSlice(md, "核心说明")).toBe("**核心说明**");
    expect(extractMarkdownSlice(md, "foo()")).toBe("`foo()`");

    // 跨两段只选中末尾两个词与第二段开头，不能把第一段开头和第二段尾巴吞进来
    const cross = extractMarkdownSlice(md, "核心说明。\n第二段包含 foo()");
    expect(cross).toBe("**核心说明**。\n\n第二段包含 `foo()`");
    expect(cross).not.toContain("请阅读");
    expect(cross).not.toContain("尾巴文字");

    // 重复词反例：纯文本中第一个 foo（普通词）偏移 3，第二个 foo（链接）偏移 13
    const dupMd = "先看 foo 说明，再点击 [foo](https://b.example) 链接。";
    expect(extractMarkdownSlice(dupMd, "foo", 3)).toBe("foo");
    expect(extractMarkdownSlice(dupMd, "foo", 13)).toBe("[foo](https://b.example)");
  });
});
