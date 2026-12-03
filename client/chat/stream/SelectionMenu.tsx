import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useState } from "react";
import { Platform, Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import { quoteMessage } from "../../../shared/bookmarks";
import { useI18n } from "../../i18n";
import { errorText, nativeTokens } from "../../native";
import { ui } from "../../typography";
import { clearWebTextSelection, listenForAssistantSelection, type AssistantTextSelection } from "../../web";

type Colors = PluginTheme["colors"];
const isWeb = Platform.OS === "web";

interface PlainTextSpan {
  /** 纯文本（渲染后文本）中的字符。 */
  ch: string;
  /** 对应的原始 Markdown 源码起止偏移（[srcStart, srcEnd)）。 */
  srcStart: number;
  srcEnd: number;
}

/**
 * 构建“渲染可见纯文本字符 → 原始 Markdown 源码区间”的映射表：
 * 支持行内链接 `[label](url)`、图片 `![alt](url)`、行内代码 `` `code` ``、
 * 加粗/斜体/删除线包裹以及行首标题/引用/列表前缀。
 */
function mapMarkdownToPlainSpans(raw: string): PlainTextSpan[] {
  const spans: PlainTextSpan[] = [];
  let i = 0;
  const len = raw.length;
  let atLineStart = true;

  const pushLiteral = (start: number, end: number) => {
    for (let k = start; k < end; k++) {
      spans.push({ ch: raw[k]!, srcStart: k, srcEnd: k + 1 });
    }
  };

  while (i < len) {
    // 跳过行首的标题/引用/无序或有序列表前缀标记
    if (atLineStart) {
      atLineStart = false;
      const lineRest = raw.slice(i);
      const prefix = /^(?:[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+\.[ \t]+))+/.exec(lineRest);
      if (prefix) {
        i += prefix[0].length;
        continue;
      }
    }

    const ch = raw[i]!;
    if (ch === "\n") {
      spans.push({ ch: "\n", srcStart: i, srcEnd: i + 1 });
      i += 1;
      atLineStart = true;
      continue;
    }

    // 围栏代码块：跳过开合围栏行，保留内部代码字符的一一对应
    if (raw.startsWith("```", i) && (i === 0 || raw[i - 1] === "\n")) {
      const firstNl = raw.indexOf("\n", i);
      if (firstNl >= 0) {
        const closeFence = raw.indexOf("\n```", firstNl);
        if (closeFence >= 0) {
          pushLiteral(firstNl + 1, closeFence);
          const afterClose = raw.indexOf("\n", closeFence + 4);
          i = afterClose >= 0 ? afterClose : len;
          continue;
        }
      }
    }

    // 图片 ![alt](url) 或 链接 [label](url)：可见文字每个字符都映射到完整 Markdown 节点区间
    if (ch === "[" || (ch === "!" && raw[i + 1] === "[")) {
      const isImage = ch === "!";
      const labelStart = i + (isImage ? 2 : 1);
      const closeBracket = raw.indexOf("]", labelStart);
      if (closeBracket > labelStart && raw[closeBracket + 1] === "(") {
        const closeParen = raw.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 1) {
          const tokenEnd = closeParen + 1;
          const innerLabel = raw.slice(labelStart, closeBracket);
          // 递归剥离链接文本内的嵌套格式符，但每个字符仍锚定到整个 [label](url) 源码区间
          const innerSpans = mapMarkdownToPlainSpans(innerLabel);
          for (const inner of innerSpans) {
            spans.push({ ch: inner.ch, srcStart: i, srcEnd: tokenEnd });
          }
          i = tokenEnd;
          continue;
        }
      }
    }

    // 行内代码 `code`
    if (ch === "`") {
      let ticks = 1;
      while (raw[i + ticks] === "`") ticks++;
      const delim = "`".repeat(ticks);
      const closeIdx = raw.indexOf(delim, i + ticks);
      if (closeIdx > i + ticks) {
        const tokenEnd = closeIdx + ticks;
        for (let k = i + ticks; k < closeIdx; k++) {
          spans.push({ ch: raw[k]!, srcStart: i, srcEnd: tokenEnd });
        }
        i = tokenEnd;
        continue;
      }
    }

    // 成对行内强调符 **text** / __text__ / ~~text~~ / *text* / _text_
    const marker =
      raw.startsWith("**", i) || raw.startsWith("__", i) || raw.startsWith("~~", i)
        ? raw.slice(i, i + 2)
        : ch === "*" || ch === "_"
          ? ch
          : null;
    if (marker && raw[i + marker.length] && !/\s/.test(raw[i + marker.length]!)) {
      const closeIdx = raw.indexOf(marker, i + marker.length);
      if (closeIdx > i + marker.length && !/\s/.test(raw[closeIdx - 1]!)) {
        const tokenEnd = closeIdx + marker.length;
        const innerRaw = raw.slice(i + marker.length, closeIdx);
        const innerSpans = mapMarkdownToPlainSpans(innerRaw);
        if (innerSpans.length > 0) {
          for (let idx = 0; idx < innerSpans.length; idx++) {
            const inner = innerSpans[idx]!;
            const isFirst = idx === 0;
            const isLast = idx === innerSpans.length - 1;
            spans.push({
              ch: inner.ch,
              srcStart: isFirst ? i : i + marker.length + inner.srcStart,
              srcEnd: isLast ? tokenEnd : i + marker.length + inner.srcEnd,
            });
          }
          i = tokenEnd;
          continue;
        }
      }
    }

    spans.push({ ch, srcStart: i, srcEnd: i + 1 });
    i += 1;
  }

  return spans;
}

/**
 * 精确从助手原始 Markdown 文本中提取与选区纯文本对应的 Markdown 子串：
 * 1. 构建纯文本字符 → 原始 Markdown 源码偏移映射表，支持保留 `[label](url)`、`**bold**`、`` `code` `` 等行内语法；
 * 2. 当提供 `startOffset`（DOM 选区在当前助手消息纯文本内的真实起始偏移）时，收集所有命中位置并选择距 `startOffset` 最近的一次，
 *    彻底解决重复词（例如普通文本 `foo` 与后文 `[foo](https://b)`）总是错误命中首次出现的问题；
 * 3. 若未命中则安全回退为选中纯文本本身。
 */
export function extractMarkdownSlice(rawMarkdown: string, selectedText: string, startOffset?: number): string {
  const needle = selectedText.trim();
  if (!needle) return rawMarkdown;

  const hasOffset = typeof startOffset === "number" && Number.isFinite(startOffset) && startOffset >= 0;
  const directIdx = rawMarkdown.indexOf(needle);
  if (!hasOffset && directIdx >= 0) {
    // 未提供 DOM 偏移时，若直接命中不在行内语法标记内部，快速返回该字面片段；否则走映射表以保留完整语法。
    const before = rawMarkdown[directIdx - 1];
    const after = rawMarkdown[directIdx + needle.length];
    const insideSyntax =
      (before === "[" && after === "]") ||
      (before === "`" && after === "`") ||
      (before === "*" && after === "*") ||
      (before === "_" && after === "_") ||
      (before === "~" && after === "~");
    if (!insideSyntax) return rawMarkdown.slice(directIdx, directIdx + needle.length);
  }

  const spans = mapMarkdownToPlainSpans(rawMarkdown);
  if (spans.length === 0) return needle;

  // 将可见纯文本按单空格折叠空白，同时记录每个折叠字符对应的原始 span 索引（即纯文本字符偏移），支持跨换行/跨段与偏移定位。
  const normalizedChars: string[] = [];
  const spanIndices: number[] = [];
  let prevSpace = true;
  for (let idx = 0; idx < spans.length; idx++) {
    const ch = spans[idx]!.ch;
    if (/\s/.test(ch)) {
      if (!prevSpace) {
        normalizedChars.push(" ");
        spanIndices.push(idx);
        prevSpace = true;
      }
    } else {
      normalizedChars.push(ch);
      spanIndices.push(idx);
      prevSpace = false;
    }
  }
  const normalizedPlain = normalizedChars.join("");
  const normalizedNeedle = needle.replace(/\s+/g, " ").trim();

  if (normalizedNeedle) {
    let bestMatchIdx = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    let searchFrom = 0;
    while (searchFrom <= normalizedPlain.length - normalizedNeedle.length) {
      const foundIdx = normalizedPlain.indexOf(normalizedNeedle, searchFrom);
      if (foundIdx < 0) break;
      if (!hasOffset) {
        bestMatchIdx = foundIdx;
        break;
      }
      const plainStart = spanIndices[foundIdx]!;
      const distance = Math.abs(plainStart - startOffset);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestMatchIdx = foundIdx;
      }
      searchFrom = foundIdx + 1;
    }
    if (bestMatchIdx >= 0) {
      const startSpanIdx = spanIndices[bestMatchIdx]!;
      const endSpanIdx = spanIndices[bestMatchIdx + normalizedNeedle.length - 1]!;
      const srcStart = spans[startSpanIdx]!.srcStart;
      const srcEnd = spans[endSpanIdx]!.srcEnd;
      if (srcEnd > srcStart) {
        return rawMarkdown.slice(srcStart, srcEnd);
      }
    }
  }

  if (directIdx >= 0) return rawMarkdown.slice(directIdx, directIdx + needle.length);
  return needle;
}

export interface SelectionMenuProps {
  colors: Colors;
  containerRef: { current: View | null };
  markdownByRowKey: ReadonlyMap<string, string>;
  onQuoteDraft?(text: string): void;
}

/** Web 端助手回复划词快捷操作条：复制文本 / 复制 Markdown / 引用回复。 */
export const SelectionMenu = memo(function SelectionMenu({ colors, containerRef, markdownByRowKey, onQuoteDraft }: SelectionMenuProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [selection, setSelection] = useState<AssistantTextSelection | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);

  useEffect(() => {
    if (!isWeb) return;
    try {
      if (typeof listenForAssistantSelection !== "function") return;
      return listenForAssistantSelection(containerRef.current, setSelection);
    } catch {
      return;
    }
  }, [containerRef]);

  if (!isWeb || !selection) return null;

  const tokens = nativeTokens(colors);
  const fallbackWidth = onQuoteDraft ? 296 : 204;
  const menuWidth = measuredWidth ?? fallbackWidth;
  const half = menuWidth / 2;
  const clampedLeft = Math.max(8, Math.min(Math.max(8, selection.containerWidth - menuWidth - 8), selection.left - half));
  const top = Math.max(8, selection.top - 44);

  const onMenuLayout = (event: LayoutChangeEvent) => {
    const width = Math.ceil(event.nativeEvent.layout.width);
    if (width > 0 && width !== measuredWidth) setMeasuredWidth(width);
  };

  const dismiss = () => {
    setSelection(null);
    try {
      if (typeof clearWebTextSelection === "function") clearWebTextSelection();
    } catch {
      // 测试环境中部分 web helper 可能未提供 mock
    }
  };

  const handleCopyText = () => {
    const text = selection.text;
    dismiss();
    void copyText(text).then(() => toast.show(t("common.copied"), { variant: "success" })).catch(() => {});
  };

  const handleCopyMarkdown = () => {
    const raw = markdownByRowKey.get(selection.rowKey) ?? selection.text;
    const slice = extractMarkdownSlice(raw, selection.text, selection.startOffset);
    dismiss();
    void copyText(slice).then(() => toast.show(t("common.copied"), { variant: "success" })).catch(() => {});
  };

  const handleQuote = () => {
    const text = selection.text;
    dismiss();
    try {
      const quoted = quoteMessage(text, "assistant");
      if (quoted) onQuoteDraft?.(quoted);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <View
      onLayout={onMenuLayout}
      {...({ dataSet: { pbotSelectionMenu: "" } } as object)}
      style={{
        position: "absolute",
        left: clampedLeft,
        top,
        zIndex: 50,
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        padding: 4,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: tokens.borderAccent,
        backgroundColor: colors.surface1,
        shadowColor: tokens.dark ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.14)",
        shadowOffset: { width: 0, height: 4 },
        shadowRadius: 12,
        shadowOpacity: 1,
        elevation: 6,
      }}
    >
      <ActionPill colors={colors} icon="Copy" label={t("chat.selection.copyText")} onPress={handleCopyText} />
      <ActionPill colors={colors} icon="FileCode" label={t("chat.selection.copyMarkdown")} onPress={handleCopyMarkdown} />
      {onQuoteDraft ? <ActionPill colors={colors} icon="Reply" label={t("chat.selection.quote")} onPress={handleQuote} /> : null}
    </View>
  );
});

function ActionPill({ colors, icon, label, onPress }: { colors: Colors; icon: string; label: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: pressed ? colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={13} color={colors.foreground} />
      <Text style={{ fontSize: ui(12), color: colors.foreground, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}
