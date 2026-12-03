import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GenUiBlock } from "../client/genui/GenUiBlock";
import { clearQueue, queueOf, setQueued } from "../client/genui/client/reply-queue";

const mocked = vi.hoisted(() => ({
  toast: { show: vi.fn(), error: vi.fn() },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: <T,>(spec: { web?: T; default?: T }) => spec.web ?? spec.default },
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  Image: "Image",
  StyleSheet: { hairlineWidth: 1, create: <T,>(styles: T) => styles },
}));

vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: vi.fn(async () => {}),
}));

vi.mock("@getpaseo/plugin/client/ui", async () => {
  const React = await import("react");
  return {
    copyText: vi.fn(async () => {}),
    Icon: ({ name }: { name: string }) => React.createElement("Icon", { name }),
    TextInput: (props: Record<string, unknown>) => React.createElement("TextInput", props),
    useToast: () => mocked.toast,
  };
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../client/i18n", () => ({
  useI18n: () => ({
    t: (key: string) => key,
    bi: (en: string) => en,
  }),
}));

const COLORS = {
  surface0: "#ffffff",
  surface1: "#f5f5f5",
  surface2: "#eeeeee",
  border: "#dddddd",
  foreground: "#111111",
  foregroundMuted: "#666666",
  accent: "#2563eb",
  accentForeground: "#ffffff",
  statusSuccess: "#16a34a",
  statusWarning: "#d97706",
  statusDanger: "#dc2626",
} as never;

describe("GenUI Other control streaming guard & atomic send (Round5 P2-1)", () => {
  let root: ReactTestRenderer | null = null;
  const scopeKey = "host-1:agent-other";

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
    clearQueue(scopeKey);
    mocked.toast.show.mockClear();
    mocked.toast.error.mockClear();
  });

  it("blocks Other -> Add to reply from writing to shared reply queue while streaming (complete === false)", async () => {
    const code = 'Stack([\n  Other(label: "其他意见")\n])';
    await act(async () => {
      root = create(
        <GenUiBlock
          colors={COLORS}
          language="ui"
          code={code}
          complete={false}
          messageComplete={false}
          stateKey="row-stream:0"
          hostKey="host-1"
          agentId="agent-other"
          compact={false}
          platform="web"
          onSend={vi.fn(async () => {})}
        />,
      );
    });

    const findButton = (text: string) =>
      root!.root.findAllByType("Pressable" as never).find((node) => node.findAllByType("Text" as never).some((t) => t.props.children === text))!;

    // 打开 Other 输入框
    await act(async () => {
      findButton("其他意见").props.onPress();
    });
    const input = root!.root.findByType("TextInput" as never);
    await act(async () => {
      input.props.onChangeText("流式半截输入");
    });

    // 点击 Add to reply，不得污染共享队列
    await act(async () => {
      findButton("Add to reply").props.onPress();
    });
    expect(queueOf(scopeKey)).toEqual([]);
  });

  it("preserves queued Other item and keeps editor open on Send failure, then sends once and clears queue on retry", async () => {
    const code = 'Stack([\n  Other(label: "其他意见")\n])';
    const sentPayloads: string[] = [];
    let attempt = 0;
    const onSend = vi.fn(async (text: string) => {
      attempt += 1;
      if (attempt === 1) throw new Error("RPC failed");
      sentPayloads.push(text);
    });

    // 先在另一条队列项中暂存 "选项A"
    setQueued(scopeKey, "host-1:agent-other:other-block:queue:A", "选项A");

    await act(async () => {
      root = create(
        <GenUiBlock
          colors={COLORS}
          language="ui"
          code={code}
          complete
          messageComplete
          stateKey="row-done:0"
          hostKey="host-1"
          agentId="agent-other"
          compact={false}
          platform="web"
          onSend={onSend}
        />,
      );
    });

    const findButton = (text: string) =>
      root!.root.findAllByType("Pressable" as never).find((node) => node.findAllByType("Text" as never).some((t) => t.props.children === text))!;

    // 先把 "旧草稿" 暂存进 Other
    await act(async () => { findButton("其他意见").props.onPress(); });
    await act(async () => { root!.root.findByType("TextInput" as never).props.onChangeText("旧草稿"); });
    await act(async () => { findButton("Add to reply").props.onPress(); });
    expect(queueOf(scopeKey).map((item) => item.text)).toEqual(["选项A", "旧草稿"]);

    // 点击 Edit 修改为 "新草稿" 后点击 Send（首次失败）
    await act(async () => { findButton("Edit").props.onPress(); });
    await act(async () => { root!.root.findByType("TextInput" as never).props.onChangeText("新草稿"); });
    await act(async () => { await findButton("Send").props.onPress(); });

    // 发送失败：原有队列项 ("选项A", "旧草稿") 完整保留，且编辑器仍保持打开，未丢失 "新草稿"
    expect(queueOf(scopeKey).map((item) => item.text)).toEqual(["选项A", "旧草稿"]);
    expect(root!.root.findAllByType("TextInput" as never)).toHaveLength(1);
    expect(mocked.toast.error).toHaveBeenCalledTimes(1);

    // 再次点击 Send（第二次成功）：只发出 "选项A\n\n新草稿"（不重复旧草稿），且队列清空
    await act(async () => { await findButton("Send").props.onPress(); });
    expect(sentPayloads).toEqual(["选项A\n\n新草稿"]);
    expect(queueOf(scopeKey)).toEqual([]);
  });
});
