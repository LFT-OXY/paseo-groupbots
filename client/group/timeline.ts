/** Paseo timeline 的正文在 item 内，不在投影条目的顶层。 */
export function threadTimelineSummary(entry: { item: { type: string; text?: unknown; name?: unknown; status?: unknown; error?: unknown } }): string {
  const item = entry.item;
  const text = typeof item.text === "string" ? item.text.trim() : "";
  switch (item.type) {
    case "user_message": return `用户：${text}`;
    case "assistant_message": return `回复：${text}`;
    case "reasoning":
    case "thought": return `思考：${text}`;
    case "tool_call": return `工具：${String(item.name ?? "未知工具")} · ${String(item.status ?? "")} ${item.error ? String(item.error) : ""}`.trim();
    default: return text || item.type;
  }
}
