import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View, type TextInputProps } from "react-native";
import { MONO_FONT, nativeTokens, useHover, withAlpha } from "../native";
import { fieldStateStyle } from "../theme";
import { code, ui } from "../typography";
import { measureAnchor, useMenu } from "./Menu";

// 宽浮层（新建 Bot / 团队弹窗）里共用的小控件，按方向 A 小样的几何：
// 输入框 36 高、圆角 8；分段控件 surface2 底、选中项 surface0 浮起；卡片 surface1 加发丝线。

type Colors = PluginTheme["colors"];

/** 分区标题：「身份」+ 可选的计数 / 标签 + 右侧说明。 */
export function SectionHeader({ colors, title, badge, meta }: { colors: Colors; title: string; badge?: ReactNode; meta?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 20, marginBottom: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: ui(14), fontWeight: "600", color: colors.foreground }}>{title}</Text>
      {badge}
      {meta ? <Text numberOfLines={1} style={{ marginLeft: "auto", flexShrink: 1, fontSize: ui(12), color: colors.foregroundMuted }}>{meta}</Text> : null}
    </View>
  );
}

export function Card({ colors, children, padded, testID }: { colors: Colors; children: ReactNode; padded?: boolean; testID?: string }) {
  return <View testID={testID} style={{ backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, borderRadius: 12, ...(padded ? { padding: 16, gap: 16 } : {}) }}>{children}</View>;
}

/** 卡片里的一块（Skill / MCP / 应用 / 联系其他 Bot），块与块之间发丝线分隔。 */
export function Block({ colors, icon, title, count, countLabel, hint, first, children }: { colors: Colors; icon: string; title: string; count?: number; countLabel?: string; hint?: string; first?: boolean; children: ReactNode }) {
  return (
    <View style={{ padding: 16, borderTopWidth: first ? 0 : 1, borderTopColor: colors.border }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 }}>
        <Icon name={icon} size={16} color={colors.foregroundMuted} />
        <Text style={{ fontSize: ui(13), fontWeight: "500", color: colors.foreground }}>{title}</Text>
        {count !== undefined ? <CountText colors={colors} count={count} label={countLabel} /> : null}
        {hint ? <Text numberOfLines={1} style={{ marginLeft: "auto", flexShrink: 1, fontSize: ui(12), color: colors.foregroundMuted }}>{hint}</Text> : null}
      </View>
      {children}
    </View>
  );
}

/** 「已选 N」：有选中时 accent 色。 */
export function CountText({ colors, count, label }: { colors: Colors; count: number; label?: string }) {
  return <Text style={{ fontSize: ui(12), color: count ? colors.accent : colors.foregroundMuted }}>{label ?? count}</Text>;
}

/** 左侧 88 宽标签、右侧控件的表单行；窄屏改成上下排列。 */
export function FieldRow({ colors, label, narrow, first, children }: { colors: Colors; label: string; narrow?: boolean; first?: boolean; children: ReactNode }) {
  return (
    <View style={{ flexDirection: narrow ? "column" : "row", alignItems: narrow ? "stretch" : "flex-start", gap: narrow ? 8 : 16, paddingVertical: 12, paddingHorizontal: 16, borderTopWidth: first ? 0 : 1, borderTopColor: colors.border }}>
      <Text style={{ width: narrow ? undefined : 88, fontSize: ui(narrow ? 12 : 13), fontWeight: narrow ? "500" : "400", lineHeight: narrow ? 16 : 36, color: colors.foregroundMuted }}>{label}</Text>
      <View style={{ flex: narrow ? undefined : 1, minWidth: 0, alignItems: "flex-start", gap: 6 }}>{children}</View>
    </View>
  );
}

/** 带标签的受控输入框 / 多行输入。 */
export function LabeledInput({ colors, label, note, multiline, minHeight = 64, monospace, testID, ...props }: Omit<TextInputProps, "style"> & { colors: Colors; label: string; note?: string; minHeight?: number; monospace?: boolean; testID?: string }) {
  const { hovered, hoverProps } = useHover();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 8, minWidth: 0 }}>
      <Text style={{ fontSize: ui(12), lineHeight: 16, fontWeight: "500", color: colors.foregroundMuted }}>
        {label}
        {note ? <Text style={{ fontWeight: "400", color: colors.foregroundMuted }}>{`  ${note}`}</Text> : null}
      </Text>
      {/* 只为悬停描边。RN Web 的 Pressable 默认 tabIndex=0（不看 accessible/focusable），会多出一个无名 Tab 停靠点，显式设为 -1。 */}
      <Pressable accessible={false} tabIndex={-1} {...hoverProps} style={{ width: "100%" }}>
        <TextInput
          testID={testID}
          accessibilityLabel={label}
          placeholderTextColor={colors.foregroundMuted}
          multiline={multiline}
          {...props}
          onFocus={(event) => {
            setFocused(true);
            props.onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            props.onBlur?.(event);
          }}
          style={[
            {
              width: "100%",
              borderRadius: 8,
              borderWidth: 1,
              borderColor: nativeTokens(colors).borderAccent,
              backgroundColor: colors.surface0,
              color: colors.foreground,
              paddingHorizontal: 12,
              fontSize: monospace ? code() : ui(14),
              fontFamily: monospace ? MONO_FONT : undefined,
              outlineWidth: 0,
              outlineColor: "transparent",
            },
            multiline ? { minHeight, paddingVertical: 8, lineHeight: 20, textAlignVertical: "top" } : { height: 36 },
            fieldStateStyle(colors, { hovered, focused }),
          ]}
        />
      </Pressable>
    </View>
  );
}

export interface SegmentOption<Value extends string> {
  value: Value;
  label: string;
  /** 置灰时显示在选项里的小字，例如「未安装」。 */
  note?: string;
  disabled?: boolean;
}

/** 分段控件：surface2 底，选中项 surface0（深色 surface3）浮起。可换行。 */
export function Segmented<Value extends string>({ colors, value, options, onChange, label, stretch }: { colors: Colors; value: Value; options: readonly SegmentOption<Value>[]; onChange(value: Value): void; label: string; stretch?: boolean }) {
  const tokens = nativeTokens(colors);
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 2, padding: 2, borderRadius: 8, backgroundColor: colors.surface2, alignSelf: stretch ? "stretch" : "flex-start", maxWidth: "100%" }}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.note ? `${option.label} ${option.note}` : option.label}
            accessibilityState={{ checked: on, disabled: !!option.disabled }}
            aria-checked={on}
            disabled={option.disabled}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => ({
              flexGrow: stretch ? 1 : 0,
              height: 32,
              paddingHorizontal: 12,
              borderRadius: 6,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              backgroundColor: on ? (tokens.dark ? tokens.surface3 : colors.surface0) : "transparent",
              borderWidth: 1,
              borderColor: on ? colors.border : "transparent",
              opacity: option.disabled ? 0.7 : pressed ? 0.85 : 1,
            })}
          >
            <Text numberOfLines={1} style={{ fontSize: ui(13), color: option.disabled ? colors.foregroundMuted : on ? colors.foreground : colors.foregroundMuted }}>{option.label}</Text>
            {option.note ? <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{option.note}</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** 下拉选择：触发器 36 高，展开用插件的 Menu 弹层（桌面锚定，手机为底部面板）。 */
export function Dropdown({ colors, label, value, options, onChange, narrow, testID }: { colors: Colors; label: string; value: string; options: readonly { value: string; label: string; trailing?: string }[]; onChange(value: string): void; narrow?: boolean; testID?: string }) {
  const menu = useMenu();
  const ref = useRef<View>(null);
  const [width, setWidth] = useState(260);
  const { hovered, hoverProps } = useHover();
  const current = options.find((option) => option.value === value) ?? options[0];
  return (
    <View ref={ref} collapsable={false} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ width: narrow ? "100%" : 260, maxWidth: "100%" }}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${current?.label ?? ""}`}
        {...hoverProps}
        onPress={() =>
          void measureAnchor(ref).then((anchor) => {
            if (!anchor) return;
            menu.open({ anchor, width: Math.max(width, 200), title: label, entries: options.map((option) => ({ label: option.label, trailing: option.trailing, selected: option.value === value, onSelect: () => onChange(option.value) })) });
          })
        }
        style={{ height: 36, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingLeft: 12, paddingRight: 8, borderRadius: 8, borderWidth: 1, borderColor: hovered ? colors.foregroundMuted : nativeTokens(colors).borderAccent, backgroundColor: colors.surface0 }}
      >
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: ui(13), color: colors.foreground }}>{current?.label ?? ""}</Text>
        <Icon name="ChevronDown" size={16} color={colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

/** 小号文字链接按钮（「换一个」「设为负责人」）。 */
export function LinkButton({ colors, label, icon, onPress, tone, testID }: { colors: Colors; label: string; icon?: string; onPress(): void; tone?: "danger"; testID?: string }) {
  const { hovered, hoverProps } = useHover();
  const tint = tone === "danger" ? colors.statusDanger : colors.accent;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} {...hoverProps} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, paddingHorizontal: tone ? 8 : 0, borderRadius: 6, backgroundColor: tone && hovered ? withAlpha(tint, 0.1) : "transparent" }}>
      {icon ? <Icon name={icon} size={14} color={tint} /> : null}
      <Text style={{ fontSize: ui(tone ? 13 : 12), color: tint, textDecorationLine: hovered && !tone ? "underline" : "none" }}>{label}</Text>
    </Pressable>
  );
}
