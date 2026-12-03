// 浮层菜单键盘导航自动滚动辅助：纯函数计算偏移 + Web/Native 统一滚入可视区。
import { Platform } from "react-native";
import { domNode } from "../web";

export interface MenuItemLayout {
  y: number;
  height: number;
}

export interface ScrollableMenuRef {
  scrollTo?: (options: { y: number; animated?: boolean }) => void;
}

/**
 * 计算让目标项完整落入可视区所需的最小滚动偏移（对齐 CSS scrollIntoView block: "nearest"）。
 * 若目标项已在可视区内则返回 null，不触发多余滚动。
 */
export function computeNearestScrollOffset(input: {
  item: MenuItemLayout;
  scrollOffset: number;
  viewportHeight: number;
  padding?: number;
}): number | null {
  const { item, scrollOffset, viewportHeight, padding = 4 } = input;
  if (viewportHeight <= 0 || item.height <= 0) return null;
  const itemTop = item.y;
  const itemBottom = item.y + item.height;
  if (itemTop < scrollOffset) {
    return Math.max(0, itemTop - padding);
  }
  if (itemBottom > scrollOffset + viewportHeight) {
    return Math.max(0, itemBottom - viewportHeight + padding);
  }
  return null;
}

/**
 * 将菜单中当前键盘高亮项滚入可视区：
 * - Web 端优先调用 DOM 节点的 `scrollIntoView({ block: "nearest" })`；
 * - Native 或未命中 DOM 节点时，基于 `onLayout` 测得的 `{ y, height }` 与当前偏移调用 `ScrollView.scrollTo`。
 */
export function scrollMenuItemIntoView(input: {
  itemNodeRef: unknown;
  scrollViewRef: ScrollableMenuRef | null;
  itemLayout: MenuItemLayout | undefined;
  scrollOffset: number;
  viewportHeight: number;
}): boolean {
  if (Platform.OS === "web") {
    const node = domNode(input.itemNodeRef) as { scrollIntoView?: (options: { block: string; behavior?: string }) => void } | null;
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
      return true;
    }
  }
  if (!input.itemLayout || !input.scrollViewRef?.scrollTo) return false;
  const targetY = computeNearestScrollOffset({
    item: input.itemLayout,
    scrollOffset: input.scrollOffset,
    viewportHeight: input.viewportHeight,
  });
  if (targetY === null) return false;
  input.scrollViewRef.scrollTo({ y: targetY, animated: false });
  return true;
}
