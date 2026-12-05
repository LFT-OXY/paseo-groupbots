import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { isReducedMotion } from "../chat/ScrollToBottomButton";

/** 「减少动态效果」：Web 读 prefers-reduced-motion，原生监听系统开关（同 group/DelegationBatch.tsx 的写法）。 */
export function useReducedMotion(): boolean {
  const [nativeReduced, setNativeReduced] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") return;
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => { if (live) setNativeReduced(enabled); });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setNativeReduced);
    return () => { live = false; subscription.remove(); };
  }, []);
  return Platform.OS === "web" ? isReducedMotion() : nativeReduced;
}
