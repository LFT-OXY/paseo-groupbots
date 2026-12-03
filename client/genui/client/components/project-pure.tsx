// Modified from paseo-plugin-genui v0.3.3 (Apache-2.0) for paseo-groupbots: extracted pure-frontend project views without server RPC hooks and updated SDK UI imports.
import { Icon } from "@getpaseo/plugin/client/ui";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { acceptanceVerdict, checkLabel, readAcceptance, verdictLine } from "../../shared/core/acceptance";
import { readCompare } from "../../shared/core/compare";
import { chainSummary, mismatchText, readProvenance } from "../../shared/core/provenance";
import { analyse, countsText as werCountsText, formatWer, readTracks } from "../../shared/core/transcript";
import { optionalText, type Props } from "../../shared/logic/values";
import { ErrorLine } from "../node-renderer";
import { useUiRuntime } from "../runtime";
import { LoadedImageView } from "./content";

/** 来自 paseo-plugin-genui (Apache-2.0) 的纯前端工程视图组件（无服务端 RPC 依赖）。 */
export function Acceptance({ props }: { props: Props }) {
  const { theme } = useUiRuntime();
  const parsed = useMemo(
    () => readAcceptance(props.criteria, props.columns),
    [props.criteria, props.columns],
  );
  if (!parsed.ok) return <ErrorLine message={parsed.error} />;
  const { report } = parsed;
  const verdict = acceptanceVerdict(report);

  return (
    <View style={{ gap: 8 }}>
      <View
        style={{
          padding: 10,
          borderRadius: 8,
          backgroundColor: theme.colors.surface2,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
        }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
          {verdictLine(verdict)}
        </Text>
      </View>
      <View
        style={{
          borderRadius: 8,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          overflow: "hidden",
        }}
      >
        {report.criteria.map((crit, idx) => (
          <View
            key={idx}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
              borderTopColor: theme.colors.border,
              gap: 4,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "600" }}>
              {crit.name}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {(crit.cells ?? [crit.own]).map((chk, cIdx) => {
                const color =
                  chk.status === "passed"
                    ? theme.colors.statusSuccess
                    : chk.status === "failed"
                      ? theme.colors.statusDanger
                      : chk.status === "claimed" || chk.status === "blocked"
                        ? theme.colors.statusWarning
                        : theme.colors.foregroundMuted;
                return (
                  <Text key={cIdx} style={{ color, fontSize: 11.5 }}>
                    {report.columns[cIdx] ? `${report.columns[cIdx]}: ` : ""}
                    {checkLabel(chk)}
                  </Text>
                );
              })}
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

export function Compare({ props }: { props: Props }) {
  const { theme, compact } = useUiRuntime();
  const parsed = useMemo(() => readCompare(props.images), [props.images]);
  if (!parsed.ok) return <ErrorLine message={parsed.error} />;
  const { images } = parsed;

  return (
    <View style={{ flexDirection: compact ? "column" : "row", gap: 10 }}>
      {images.map((img, idx) => (
        <View
          key={idx}
          style={{
            flex: 1,
            borderRadius: 8,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface2,
            padding: 8,
            gap: 4,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
            {img.label}
          </Text>
          <LoadedImageView src={img.src} alt={img.label} height={180} />
        </View>
      ))}
    </View>
  );
}

export function Transcript({ props }: { props: Props }) {
  const { theme, loadAudio, playAudio } = useUiRuntime();
  const parsed = useMemo(() => readTracks(props.tracks), [props.tracks]);
  const audioPath = optionalText(props.audio);
  const analysis = useMemo(() => (parsed.ok ? analyse(parsed.tracks) : null), [parsed]);
  if (!parsed.ok) return <ErrorLine message={parsed.error} />;

  return (
    <View style={{ gap: 8 }}>
      {audioPath && loadAudio && playAudio ? (
        <Pressable
          onPress={() => {
            void loadAudio(audioPath).then((res) => {
              if (res.ok) void playAudio(res.url);
            });
          }}
          style={{
            alignSelf: "flex-start",
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 6,
            backgroundColor: theme.colors.accent,
          }}
        >
          <Icon name="Play" size={12} color={theme.colors.accentForeground} />
          <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>
            Play recording
          </Text>
        </Pressable>
      ) : null}
      {parsed.tracks.map((track, idx) => {
        const comp = idx > 0 && analysis ? analysis.comparisons[idx - 1] : null;
        return (
          <View
            key={idx}
            style={{
              borderRadius: 8,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface2,
              padding: 10,
              gap: 4,
            }}
          >
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "600" }}>
                {track.name}
              </Text>
              {comp ? (
                <Text style={{ color: theme.colors.accent, fontSize: 11.5 }}>
                  {comp.wer !== null ? `WER ${formatWer(comp.wer)} · ` : ""}
                  {werCountsText(comp.counts)}
                </Text>
              ) : (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5 }}>Reference</Text>
              )}
            </View>
            <Text selectable style={{ color: theme.colors.foreground, fontSize: 12.5, lineHeight: 19 }}>
              {track.words.map((w) => w.text).join(" ")}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export function Provenance({ props }: { props: Props }) {
  const { theme } = useUiRuntime();
  const parsed = useMemo(
    () => readProvenance(props.stages, props.expected),
    [props.stages, props.expected],
  );
  if (!parsed.ok) return <ErrorLine message={parsed.error} />;
  const { provenance } = parsed;

  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "600" }}>
        {chainSummary(provenance)}
      </Text>
      {provenance.mismatches.map((m, idx) => (
        <View
          key={idx}
          style={{
            padding: 8,
            borderRadius: 6,
            backgroundColor: theme.colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: theme.colors.statusDanger,
          }}
        >
          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {mismatchText(provenance.stages, m)}
          </Text>
        </View>
      ))}
      <View style={{ gap: 6 }}>
        {provenance.stages.map((stage, idx) => (
          <View
            key={idx}
            style={{
              padding: 10,
              borderRadius: 8,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface2,
              gap: 4,
            }}
          >
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                {idx + 1}. {stage.name}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5 }}>{stage.status}</Text>
            </View>
            {stage.facts.length > 0 ? (
              <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, fontFamily: "monospace" }}>
                {stage.facts.map((f) => `${f.key}: ${f.value}`).join(" · ")}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}
