// Modified from paseo-plugin-genui v0.3.3 (Apache-2.0) for paseo-groupbots: extracted pure-frontend Gallery/Hotspots, restricted direct image loads to inline data/blob URIs, and added RPC degradation notice.
import { Icon } from "@getpaseo/plugin/client/ui";
import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { hotspotPoints, imageRef } from "../../shared/logic/references-model";
import { asRecord, finiteNumber, list, optionalText, text, type Props } from "../../shared/logic/values";
import { ErrorLine } from "../node-renderer";
import { useUiRuntime, type ImageUrl } from "../runtime";
import { LoadedImageView } from "./content";
import { ImageLightbox } from "./image-lightbox";

/** 当组件依赖官方 genui 服务端 RPC（Git/文件/外网代理）时呈现的内联降级卡片。 */
export function RpcDegradedNotice({ componentName }: { componentName: string }) {
  const { theme } = useUiRuntime();
  return (
    <View
      style={{
        borderRadius: 8,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
        padding: 12,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="Server" size={14} color={theme.colors.foregroundMuted} />
        <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "600" }}>
          {componentName}
        </Text>
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        This component requires host data from the native Paseo GenUI runtime.
      </Text>
    </View>
  );
}

export function createRpcDegradedComponent(componentName: string) {
  return function DegradedComponent(_input: { props: Props }) {
    return <RpcDegradedNotice componentName={componentName} />;
  };
}

function GalleryLightbox({
  item,
  onClose,
}: {
  item: { src?: string; caption: string | null };
  onClose(): void;
}) {
  const { loadImage } = useUiRuntime();
  const [loaded, setLoaded] = useState<ImageUrl | null>(null);

  useEffect(() => {
    if (!item.src) return;
    if (/^(data:|blob:)/i.test(item.src.trim())) {
      setLoaded({ ok: true, url: item.src });
      return;
    }
    if (!loadImage) {
      setLoaded({ ok: false, error: "Image requires native Paseo GenUI proxy." });
      return;
    }
    let live = true;
    void loadImage(item.src).then((res) => {
      if (live) setLoaded(res);
    });
    return () => {
      live = false;
    };
  }, [item.src, loadImage]);

  useEffect(() => {
    if (loaded !== null && !loaded.ok) onClose();
  }, [loaded, onClose]);

  if (loaded === null || !loaded.ok) return null;
  return <ImageLightbox uri={loaded.url} title={item.caption ?? item.src ?? "Image"} onClose={onClose} />;
}

export function Gallery({ props }: { props: Props }) {
  const { theme, compact } = useUiRuntime();
  const rawItems = list(props.images);
  const cols = compact ? 1 : Math.max(1, Math.min(4, finiteNumber(props.columns) ?? 2));
  const [selected, setSelected] = useState<{ src?: string; caption: string | null } | null>(null);

  const items = rawItems.map((item) => {
    if (typeof item === "string") return { src: item, query: undefined, caption: null };
    const rec = asRecord(item);
    if (rec) {
      return {
        src: optionalText(rec.src) ?? undefined,
        query: optionalText(rec.query) ?? undefined,
        caption: optionalText(rec.caption),
      };
    }
    return { src: undefined, query: undefined, caption: null };
  });

  const rows: (typeof items)[] = [];
  for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols));

  return (
    <View style={{ gap: 8 }}>
      {rows.map((row, rIdx) => (
        <View key={rIdx} style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
          {row.map((item, cIdx) => (
            <Pressable
              key={cIdx}
              onPress={() => (item.src ? setSelected({ src: item.src, caption: item.caption }) : undefined)}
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
              {item.query ? (
                <RpcDegradedNotice componentName="ImageSearch" />
              ) : item.src ? (
                <LoadedImageView src={item.src} alt={item.caption} height={150} zoomable={false} />
              ) : null}
            </Pressable>
          ))}
        </View>
      ))}
      {selected ? <GalleryLightbox item={selected} onClose={() => setSelected(null)} /> : null}
    </View>
  );
}

export function Hotspots({ props }: { props: Props }) {
  const { theme } = useUiRuntime();
  const img = imageRef(text(props.image));
  const { points, problems } = hotspotPoints(list(props.points));
  const [active, setActive] = useState<number>(points[0]?.number ?? 1);

  return (
    <View style={{ gap: 8 }}>
      {img.kind === "load" ? <LoadedImageView src={img.src} height={220} /> : null}
      <View style={{ gap: 6 }}>
        {points.map((pt) => {
          const isSelected = active === pt.number;
          return (
            <Pressable
              key={pt.number}
              onPress={() => setActive(pt.number)}
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 8,
                padding: 8,
                borderRadius: 8,
                borderWidth: isSelected ? 1.5 : StyleSheet.hairlineWidth,
                borderColor: isSelected ? theme.colors.foregroundMuted : theme.colors.border,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <View
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 10,
                  backgroundColor: isSelected ? theme.colors.accent : theme.colors.surface1,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text
                  style={{
                    color: isSelected ? theme.colors.accentForeground : theme.colors.foreground,
                    fontSize: 11,
                    fontWeight: "700",
                  }}
                >
                  {pt.number}
                </Text>
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "600" }}>
                  {pt.title}
                </Text>
                {pt.text ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{pt.text}</Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
        {problems.map((p, i) => (
          <ErrorLine key={i} message={p} />
        ))}
      </View>
    </View>
  );
}
