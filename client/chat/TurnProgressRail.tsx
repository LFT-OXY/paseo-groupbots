import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, View } from "react-native";
import { useI18n } from "../i18n";
import { tooltip } from "../ui/Tooltip";
import type { GroupTurnAnchor } from "../group/v53-view";

export interface TurnProgressRailProps {
  colors: PluginTheme["colors"];
  turns: readonly GroupTurnAnchor[];
  activeId: string | null;
  onJump(id: string): void;
}

/** 独立滚动的回合导航，不占正文宽度；全部节点可通过键盘聚焦。 */
export function TurnProgressRail({ colors, turns, activeId, onJump }: TurnProgressRailProps) {
  const { t } = useI18n();
  if (turns.length < 2) return null;
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 2, top: 16, bottom: 64, width: 26, justifyContent: "center" }}>
      <ScrollView showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingVertical: 4 }}>
        {turns.map((turn, index) => {
          const active = turn.id === activeId;
          const date = new Date(turn.createdAt);
          const time = Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          const summary = turn.text.split(/\r?\n/).find((line) => line.trim())?.trim() ?? t("group.turn.attachment");
          const label = `#${index + 1} ${time} ${Array.from(summary).slice(0, 36).join("")}${Array.from(summary).length > 36 ? "…" : ""}`;
          return (
            <Pressable key={turn.id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active }} {...tooltip(label)} onPress={() => onJump(turn.id)} style={({ pressed }) => ({ minHeight: 24, width: 26, alignItems: "center", justifyContent: "center", borderRadius: 4, backgroundColor: pressed ? colors.surface2 : "transparent" })}>
              <View style={{ width: active ? 18 : 10, height: active ? 3 : 2, borderRadius: 2, backgroundColor: active ? colors.accent : colors.foregroundMuted }} />
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
