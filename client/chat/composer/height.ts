import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Platform, type TextStyle } from "react-native";
import { createTextMeasurer, domNode, ensureComposerScrollbarStyle, observeWidth, type TextMeasurer } from "../../web";
import { clampHeight } from "./logic";

const web = Platform.OS === "web";
const HEIGHT_JITTER_PX = 2;
const MAX_HEIGHT_HYSTERESIS_PX = 2;

/**
 * 稳定化输入框测高结果：
 * 1) 忽略 < 2px 的微小像素抖动（清空回落到 minHeight 除外）；
 * 2) 达到 maxHeight 后增加迟滞保护，仅当实测高度明确低于 maxHeight - 2 时才退出 maxHeight。
 */
export function stabilizeInputHeight(current: number, measured: number, minHeight: number, maxHeight: number): number {
  const next = clampHeight(measured, minHeight, maxHeight);
  if (current >= maxHeight && measured >= maxHeight - MAX_HEIGHT_HYSTERESIS_PX) return maxHeight;
  if (Math.abs(current - next) < HEIGHT_JITTER_PX && !(next === minHeight && measured <= minHeight)) return current;
  return next;
}

/**
 * Paseo's composer height (composer/input/height.web.ts / height.native.ts): on web the
 * textarea is sized to its measured content between min and max with a stable scrollbar
 * gutter so hitting maxHeight never toggles overflow/clientWidth into a resize loop;
 * on phones the native input grows by itself within the same bounds.
 */
export function useInputHeight(
  inputRef: RefObject<unknown>,
  text: string,
  minHeight: number,
  maxHeight: number,
  fontSize: number,
  enabled = true,
): { style: TextStyle; scrollEnabled: boolean } {
  const [height, setHeight] = useState(minHeight);
  const measurer = useRef<TextMeasurer | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const lastSample = useRef<{ text: string; width: number; fontSize: number; minHeight: number; maxHeight: number } | null>(null);

  const measure = useCallback(() => {
    const node = domNode(inputRef.current);
    if (!node || node.clientWidth <= 0) return;
    const prev = lastSample.current;
    if (
      prev &&
      prev.text === textRef.current &&
      prev.fontSize === fontSize &&
      prev.minHeight === minHeight &&
      prev.maxHeight === maxHeight &&
      Math.abs(prev.width - node.clientWidth) < HEIGHT_JITTER_PX
    ) {
      return;
    }
    const measured = measurer.current?.measure(node, textRef.current);
    if (measured === null || measured === undefined) return;
    lastSample.current = { text: textRef.current, width: node.clientWidth, fontSize, minHeight, maxHeight };
    setHeight((current) => stabilizeInputHeight(current, measured, minHeight, maxHeight));
  }, [inputRef, minHeight, maxHeight, fontSize]);

  useEffect(() => {
    if (!web) return;
    ensureComposerScrollbarStyle();
    measurer.current = createTextMeasurer();
    measure();
    return () => {
      measurer.current?.dispose();
      measurer.current = null;
    };
    // The mirror lives as long as the input.
  }, []);

  useLayoutEffect(() => {
    if (web && enabled) measure();
  }, [text, fontSize, measure, enabled]);

  useEffect(() => (web && enabled ? observeWidth(domNode(inputRef.current), measure) : undefined), [inputRef, measure, enabled]);

  if (!web) return { style: { minHeight, maxHeight }, scrollEnabled: true };
  // Web 端始终保持 scrollEnabled: true，避免在 maxHeight 边界反复开关滚动条触发 clientWidth 跳变。
  return { style: { height, minHeight, maxHeight }, scrollEnabled: true };
}
