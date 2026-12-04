import { describe, expect, it } from "vitest";
import { activeGroupTurn, GROUP_CONTENT_MAX_WIDTH, groupGenUiScope, groupMemberActions, groupMessageSegments, groupNearBottom, groupSystemText, groupTurnAnchors } from "../client/group/v53-view";

const messages = [
  { id: "u1", kind: "user", text: "第一问", createdAt: "2026-01-01T00:00:00Z" },
  { id: "b1", kind: "bot", text: "回答", createdAt: "2026-01-01T00:00:01Z" },
  { id: "u2", kind: "user", text: "第二问", createdAt: "2026-01-01T00:00:02Z" },
];

describe("v5.3 群聊渲染纯逻辑", () => {
  it("关闭 GenUI 保持原始 Markdown，开启后复用 ui/app 分段", () => {
    const text = "正文\n```ui\nText(\"卡片\")\n```\n```app\n<div>应用</div>\n```";
    expect(groupMessageSegments(text, false, false)).toEqual([{ kind: "text", text }]);
    expect(groupMessageSegments(text, false, true).map((part) => part.kind)).toEqual(["text", "fence", "fence"]);
    expect(groupMessageSegments(text, false, true)[2]).toMatchObject({ language: "app", complete: true });
    expect(groupMessageSegments("```ui\nText(", true, true)[0]).toMatchObject({ language: "ui", complete: false });
  });
  it("GenUI 作用域每个维度均隔离，分隔符不会造成碰撞", () => {
    const base = groupGenUiScope("h", "r", "m", 0);
    expect(new Set([base, groupGenUiScope("h2", "r", "m", 0), groupGenUiScope("h", "r2", "m", 0), groupGenUiScope("h", "r", "m2", 0), groupGenUiScope("h", "r", "m", 1)]).size).toBe(5);
    expect(groupGenUiScope("h:r", "x", "m", 0)).not.toBe(groupGenUiScope("h", "r:x", "m", 0));
  });
  it("仅映射用户回合，按锚点顶部与16px留白确定活跃节点", () => {
    const turns = groupTurnAnchors(messages);
    expect(turns.map((turn) => turn.id)).toEqual(["u1", "u2"]);
    const positions = new Map([["u1", 20], ["u2", 200]]);
    expect(activeGroupTurn(turns, positions, 0)).toBe("u1");
    expect(activeGroupTurn(turns, positions, 183)).toBe("u1");
    expect(activeGroupTurn(turns, positions, 184)).toBe("u2");
    expect(activeGroupTurn([], positions, 500)).toBeNull();
  });
  it("980px 列宽，回底显示以80px为严格边界且短内容保持贴底", () => {
    expect(GROUP_CONTENT_MAX_WIDTH).toBe(980);
    expect(groupNearBottom(520, 1000, 400)).toBe(true);
    expect(groupNearBottom(519, 1000, 400)).toBe(false);
    expect(groupNearBottom(0, 100, 400)).toBe(true);
  });
  it("历史系统文本替换完整已知ID，不替换未知ID或递归污染名称", () => {
    const bots = new Map([["bot-a", { name: "总管 bot-b" }], ["bot-b", { name: "开发" }]]);
    expect(groupSystemText("主控 bot-a，邀请 bot-b，bot-a-more / bot-unknown", bots)).toBe("主控 总管 bot-b，邀请 开发，bot-a-more / bot-unknown");
  });
  it("实际 ID 集合支持非 bot 前缀、转义和两侧边界", () => {
    const bots = new Map([["lead", { name: "主控" }], ["dev.a", { name: "开发" }], ["bot-a", { name: "甲" }], ["bot-a-more", { name: "乙" }]]);
    expect(groupSystemText("邀请lead，dev.a / bot-a-more bot-a", bots)).toBe("邀请主控，开发 / 乙 甲");
    expect(groupSystemText("mislead lead-extra xlead lead_2 devXa bot-a-other", bots)).toBe("mislead lead-extra xlead lead_2 devXa bot-a-other");
    expect(groupSystemText("lead", new Map())).toBe("lead");
  });
  it("执行记录不计入管理菜单，归档和不可移除主控没有空菜单", () => {
    expect(groupMemberActions(true, false, true)).toEqual({ setPrimary: false, remove: false });
    expect(groupMemberActions(false, true, false)).toEqual({ setPrimary: false, remove: false });
    expect(groupMemberActions(false, false, true)).toEqual({ setPrimary: true, remove: true });
  });
});
