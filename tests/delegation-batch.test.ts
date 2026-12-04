import { describe, expect, it } from "vitest";
import { GroupThreadSchema } from "../shared/group-room";
import { delegationModel, delegationPlacement, delegationTier, isParallelDelegation, type DelegationEntry } from "../client/group/delegation-model";
import { EN_MESSAGES, ZH_CN_MESSAGES } from "../shared/i18n";

function entry(id: string, extra = {}): DelegationEntry {
  return { key: id, thread: GroupThreadSchema.parse({ id, roomId: "room-test", requesterBotId: "bot-lead", batchId: "batch-a", targetBotId: `bot-${id}`, agentId: `agent-${id}`, title: id, brief: "", createdAt: `2026-12-05T10:0${id}:00Z`, updatedAt: "2026-12-05T10:00:00Z", ...extra }) };
}
describe("v6.4 委派展示模型", () => {
  it("按 1 / 2–3 / 4+ 项分档", () => {
    expect([1, 2, 3, 4, 8].map(delegationTier)).toEqual(["single", "full", "full", "collapsed", "collapsed"]);
  });
  it("活跃项按失败 > 待审批 > 进行中排序，已结束项折叠", () => {
    const model = delegationModel([entry("0", { status: "finished" }), entry("1"), entry("2", { status: "permission" }), entry("3", { status: "error" }), entry("4", { status: "canceled" })]);
    expect(model.active.map(({ key }) => key)).toEqual(["3", "2", "1"]);
    expect(model.settled).toBe(2);
    expect(model.chronological.map(({ key }) => key)).toEqual(["0", "1", "2", "3", "4"]);
  });
  it("计数片段省略零值，包含取消，顺序与优先级一致", () => {
    expect(delegationModel([entry("0"), entry("1", { status: "finished" }), entry("2", { status: "finished" }), entry("3", { status: "canceled" })]).counts).toEqual([
      { status: "running", count: 1 }, { status: "finished", count: 2 }, { status: "canceled", count: 1 },
    ]);
  });
  it("D3：同发起人、同批次、非父子的兄弟线程才显示并行", () => {
    const siblings = [entry("0", { parentThreadId: "parent" }), entry("1", { parentThreadId: "parent" }), entry("2", { parentThreadId: "parent" })];
    expect(isParallelDelegation(siblings)).toBe(true);
    for (const extra of [{ requesterBotId: "bot-other" }, { requesterBotId: null }, { batchId: "batch-b" }, { batchId: null }, { parentThreadId: "0" }]) {
      expect(isParallelDelegation([siblings[0]!, entry("1", extra)])).toBe(false);
    }
    expect(isParallelDelegation([entry("0")])).toBe(false);
  });
  it("缺失数据保留占位，未知关系不误报并行，数据到达后使用相同 key", () => {
    const before = delegationModel([entry("0", { status: "finished" }), { key: "1" }]);
    expect(before.sorted).toHaveLength(2);
    expect(before.active).toEqual([{ key: "1" }]);
    expect(before.parallel).toBe(false);
    expect(delegationModel([entry("0"), entry("1")]).sorted.map(({ key }) => key)).toContain("1");
  });
  it("8 项仅一项进行中时只保留一条活跃行和七项已结束计数", () => {
    const model = delegationModel(Array.from({ length: 8 }, (_, index) => entry(String(index), { status: index === 3 ? "running" : "finished" })));
    expect(model.tier).toBe("collapsed"); expect(model.active.map(({ key }) => key)).toEqual(["3"]); expect(model.settled).toBe(7);
  });
  it("根层定位：底部向上弹出，最高 360，宽度不越界", () => {
    const root = { x: 100, y: 80, width: 640, height: 600 };
    const bottom = delegationPlacement(root, { x: 100, y: 640, width: 640, height: 32 }, 24);
    expect(bottom).toMatchObject({ up: true, height: 360, top: 200, left: 0, width: 640 });
    expect(delegationPlacement(root, { x: 100, y: 100, width: 640, height: 32 }, 8).up).toBe(false);
    const narrow = delegationPlacement({ ...root, width: 300, height: 200 }, { x: 90, y: 180, width: 320, height: 32 }, 24);
    expect(narrow.width).toBe(300); expect(narrow.height).toBeLessThanOrEqual(200); expect(narrow.left).toBe(0);
  });
  it("新交互和计数文案同时提供中英文", () => {
    for (const key of Object.keys(EN_MESSAGES).filter((key) => key.startsWith("group.delegation."))) {
      expect(ZH_CN_MESSAGES[key as keyof typeof ZH_CN_MESSAGES], key).toBeTruthy();
    }
  });
});
