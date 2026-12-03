// Composer attachments and their wire format (Paseo's `images` and AgentAttachment).
import { z } from "zod";

export const ComposerAttachmentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("image"),
    id: z.string().min(1).max(120),
    name: z.string().max(500),
    mimeType: z.string().min(1).max(100),
    size: z.number().int().nonnegative(),
    data: z.string().min(1),
  }),
  z.object({
    kind: z.literal("text"),
    id: z.string().min(1).max(120),
    name: z.string().max(500),
    size: z.number().int().nonnegative(),
    text: z.string(),
  }),
  z.object({
    kind: z.literal("file"),
    id: z.string().min(1).max(120),
    name: z.string().max(500),
    mimeType: z.string().min(1).max(200),
    size: z.number().int().nonnegative(),
    path: z.string().min(1).max(2000),
  }),
]);
export type ComposerAttachment = z.infer<typeof ComposerAttachmentSchema>;

const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const TEXT_MAX_BYTES = 1024 * 1024;
const FILE_MAX_BYTES = 25 * 1024 * 1024;

/** Raster images Paseo sends as `images` (the provider-readable formats). */
const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const TEXT_EXTENSIONS =
  /\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|toml|xml|html?|css|scss|js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|zsh|bash|sql|log|ini|cfg|conf|env|graphql|vue|svelte)$/i;

export type AttachmentKind = "image" | "text" | "file";

export function classifyFile(name: string, mimeType: string): AttachmentKind {
  if (IMAGE_TYPES.has(mimeType.toLowerCase())) return "image";
  if (mimeType.startsWith("text/") || /^application\/(json|xml|x-yaml|yaml|javascript|typescript|sql)/.test(mimeType) || TEXT_EXTENSIONS.test(name)) return "text";
  return "file";
}

/** Classifies a file and checks its size before any bytes are read. */
export function preflightFile(name: string, mimeType: string, size: number, canUpload: boolean): { kind: AttachmentKind; reason: string | null } {
  let kind = classifyFile(name, mimeType);
  if (kind === "text" && size > TEXT_MAX_BYTES) kind = "file";
  return { kind, reason: rejectReason(kind, size, canUpload) };
}

/** Normalises clipboard/drop MIME types (`image/jpg`, parameters) the way Paseo does. */
export function normalizeMimeType(mimeType: string): string {
  const base = (mimeType.split(";", 1)[0] ?? "").trim().toLowerCase();
  return base === "image/jpg" ? "image/jpeg" : base;
}

/** Paseo's pill subtitle (attachments/file-types.ts getFileTypeLabel): the extension in capitals. */
export function getFileTypeLabel(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return null;
  const extension = base.slice(dot + 1);
  return /^[a-z0-9]+$/i.test(extension) ? extension.toUpperCase() : null;
}

/** Why a picked file can't be attached, or null. */
export function rejectReason(kind: AttachmentKind, size: number, canUpload: boolean): string | null {
  if (kind === "image" && size > IMAGE_MAX_BYTES) return "Images can be up to 10 MB.";
  if (kind === "text" && size > TEXT_MAX_BYTES) return canUpload ? null : "Text files can be up to 1 MB.";
  if (kind === "file" && !canUpload) return "Other files can only be attached for bots running on this host.";
  if (size > FILE_MAX_BYTES) return "Files can be up to 25 MB.";
  return null;
}

export const WireImageSchema = z.object({
  data: z.string().min(1),
  mimeType: z.string().min(1).max(100),
  /** 可选原文件名，供群聊消息气泡回显。 */
  name: z.string().max(500).optional(),
});
export type WireImage = z.infer<typeof WireImageSchema>;

export const WireAttachmentSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    mimeType: z.literal("text/plain"),
    contextKind: z.literal("chat_history").optional(),
    title: z.string().max(500).nullable().optional(),
    text: z.string(),
  }),
  z.object({
    type: z.literal("uploaded_file"),
    id: z.string().min(1).max(120),
    fileName: z.string().min(1).max(500),
    mimeType: z.string().min(1).max(200),
    size: z.number().int().nonnegative(),
    path: z.string().min(1).max(2000),
  }),
]);
export type WireAttachment = z.infer<typeof WireAttachmentSchema>;

export function toWire(attachments: readonly ComposerAttachment[]): { images: { data: string; mimeType: string }[]; attachments: WireAttachment[] } {
  const images: { data: string; mimeType: string }[] = [];
  const rest: WireAttachment[] = [];
  for (const attachment of attachments) {
    if (attachment.kind === "image") images.push({ data: attachment.data, mimeType: attachment.mimeType });
    else if (attachment.kind === "text") rest.push({ type: "text", mimeType: "text/plain", title: attachment.name, text: attachment.text });
    else rest.push({ type: "uploaded_file", id: attachment.id, fileName: attachment.name, mimeType: attachment.mimeType, size: attachment.size, path: attachment.path });
  }
  return { images, attachments: rest };
}

/** 群聊专用 Wire 序列化：保留图片原文件名供用户气泡回显，后端转发给 Paseo 前会剥离 name。 */
export function toGroupWire(attachments: readonly ComposerAttachment[]): { images: WireImage[]; attachments: WireAttachment[] } {
  const images: WireImage[] = [];
  const rest: WireAttachment[] = [];
  for (const attachment of attachments) {
    if (attachment.kind === "image") images.push({ data: attachment.data, mimeType: attachment.mimeType, name: attachment.name });
    else if (attachment.kind === "text") rest.push({ type: "text", mimeType: "text/plain", title: attachment.name, text: attachment.text });
    else rest.push({ type: "uploaded_file", id: attachment.id, fileName: attachment.name, mimeType: attachment.mimeType, size: attachment.size, path: attachment.path });
  }
  return { images, attachments: rest };
}

/** 将 WireImage / WireAttachment 还原为可渲染的 ComposerAttachment（用于群聊消息落盘与气泡展示）。 */
export function wireToComposerAttachments(
  images?: readonly WireImage[],
  attachments?: readonly WireAttachment[],
): ComposerAttachment[] {
  const out: ComposerAttachment[] = [];
  let imgIndex = 0;
  for (const img of images ?? []) {
    imgIndex += 1;
    const ext = img.mimeType.split("/")[1]?.replace("jpeg", "jpg") || "png";
    const size = Math.floor((img.data.length * 3) / 4);
    out.push({
      kind: "image",
      id: newAttachmentId(),
      name: img.name?.trim() || `image-${imgIndex}.${ext}`,
      mimeType: img.mimeType,
      size,
      data: img.data,
    });
  }
  for (const att of attachments ?? []) {
    if (att.type === "text") {
      out.push({
        kind: "text",
        id: newAttachmentId(),
        name: att.title?.trim() || "Pasted text",
        size: att.text.length,
        text: att.text,
      });
    } else {
      out.push({
        kind: "file",
        id: att.id,
        name: att.fileName,
        mimeType: att.mimeType,
        size: att.size,
        path: att.path,
      });
    }
  }
  return out;
}

export function newAttachmentId(): string {
  return "att-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
