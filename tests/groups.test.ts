import { describe, expect, it } from "vitest";
import { promptSections, type BotGroup } from "../shared/bot";
import { groupBots, OTHER_BOTS_TAB, saveTeam, tabOf, teamLogoOf, teamOf, teamPrompt, teamTabs, withoutBot } from "../shared/groups";
import { LOGO_SIZE, MOTIF_NAMES, teamLogo, type TeamLogoImage } from "../shared/team-logo";
import { makeBot } from "./helpers";
import { systemPrompt } from "../server/prompt";

const NOW = "2026-09-27T00:00:00.000Z";
const team = (patch: Partial<BotGroup> = {}): BotGroup => ({ id: "t1", name: "Ops", logo: null, leadId: "chief", memberIds: ["chief", "scout", "inbox"], instructions: "", createdAt: NOW, updatedAt: NOW, ...patch });
const bots = [makeBot({ id: "chief", name: "Chief", title: "Runs the house" }), makeBot({ id: "scout", name: "Scout", title: "Researcher" }), makeBot({ id: "inbox", name: "Inbox", archived: true }), makeBot({ id: "solo", name: "Solo" })];

describe("teams", () => {
  it("finds a bot's team and its live members", () => {
    expect(teamOf("scout", [team()])?.id).toBe("t1");
    expect(teamOf("solo", [team()])).toBeNull();
    const { lead, members } = groupBots(team(), bots);
    expect(lead?.name).toBe("Chief");
    expect(members.map((bot) => bot.name)).toEqual(["Scout"]);
  });

  it("tells the lead to coordinate and members who leads", () => {
    const withInstructions = team({ instructions: "Keep account numbers out of replies." });
    const chief = teamPrompt(withInstructions, bots[0]!, bots);
    expect(chief).toMatch(/^You are the Chief of Staff of the "Ops" team and the user's main contact for it\./);
    expect(chief).toContain("Teammates:\n- Scout: Researcher");
    expect(chief).toContain("Shared instructions for the team. The user manages them for every bot on the team; you can't edit them.\nKeep account numbers out of replies.");
    const scout = teamPrompt(withInstructions, bots[1]!, bots);
    expect(scout).toMatch(/^You're on the "Ops" team\. Chief leads it\./);
    expect(scout).toContain("- Chief (Chief of Staff): Runs the house");
    expect(promptSections(bots[1]!, { memory: "", memoryPath: null, recentWork: [], playbooks: [], team: scout, skills: [], paseoTools: false, botTools: false, apps: [] }).map((section) => section.title)).toEqual(["Persona", "Team"]);
  });

  it("仅向组长注入本机其他团队的有效组长", () => {
    const remote = makeBot({ id: "remote", name: "远程总管", hostId: "remote-host" });
    const local = makeBot({ id: "local", name: "研发总管", title: "研发实施" });
    const allBots = [...bots, remote, local];
    const groups = [team(), team({ id: "dev", name: "研发", leadId: "local", memberIds: ["local"] }), team({ id: "remote-team", name: "异地", leadId: "remote", memberIds: ["remote"] }), team({ id: "archived-team", name: "归档", leadId: "inbox", memberIds: ["inbox"] }), team({ id: "missing-team", leadId: "missing", memberIds: [] })];
    const prompt = teamPrompt(groups[0]!, bots[0]!, allBots, groups);
    expect(prompt).toContain("Other team leads");
    expect(prompt).toContain("研发 · 研发总管: 研发实施");
    expect(prompt).not.toContain("远程总管");
    expect(prompt).not.toContain("归档 ·");
    expect(prompt).not.toContain("Ops · Chief");
    expect(teamPrompt(groups[0]!, bots[1]!, allBots, groups)).not.toContain("Other team leads");
  });

  it("显式本机组长可见，未知宿主时仍保守过滤", async () => {
    const local = makeBot({ id: "local", name: "本机总管", hostId: "this-host" });
    const remote = makeBot({ id: "remote", name: "远程总管", hostId: "other-host" });
    const allBots = [...bots, local, remote];
    const groups = [team(), team({ id: "local-team", name: "本机", leadId: local.id, memberIds: [local.id] }), team({ id: "remote-team", name: "异地", leadId: remote.id, memberIds: [remote.id] })];
    expect(teamPrompt(groups[0]!, bots[0]!, allBots, groups, "this-host")).toContain("本机 · 本机总管");
    expect(teamPrompt(groups[0]!, bots[0]!, allBots, groups, "this-host")).not.toContain("远程总管");
    expect(teamPrompt(groups[0]!, bots[0]!, allBots, groups)).not.toContain("本机总管");

    // 从真实入口传递 API 标识，不读取本机记忆或技能目录。
    const settings = { bots: allBots, groups, history: [], library: { skills: [], mcpServers: [] } };
    for (const api of [{ serverId: "this-host" }, { agents: { ref: () => ({ address: { serverId: "this-host" } }) } }]) {
      const result = await systemPrompt({ bot: bots[0]!, local: false }, settings.library, api as never, settings);
      expect(result.systemPrompt).toContain("本机 · 本机总管");
      expect(result.systemPrompt).not.toContain("远程总管");
    }
  });

  it("keeps a bot on one team and drops leads that aren't members", () => {
    const other = team({ id: "t2", name: "Home", leadId: "solo", memberIds: ["solo"] });
    const moved = saveTeam([team(), other], null, { name: "New", logo: null, leadId: "scout", memberIds: ["scout", "solo"], instructions: "" }, "t3", NOW);
    expect(moved.map((group) => [group.id, group.leadId, group.memberIds])).toEqual([
      ["t1", "chief", ["chief", "inbox"]],
      ["t2", null, []],
      ["t3", "scout", ["scout", "solo"]],
    ]);
    expect(saveTeam([team()], "t1", { name: "Ops", logo: null, leadId: "ghost", memberIds: ["chief"], instructions: "" }, "x", NOW)[0]!.leadId).toBeNull();
    expect(withoutBot([team()], "chief", NOW)[0]).toMatchObject({ leadId: null, memberIds: ["scout", "inbox"] });
  });
});

describe("team tabs", () => {
  it("has none without teams", () => {
    expect(teamTabs([], bots)).toEqual([]);
  });

  it("gives each team a tab, lead first, then the bots without a team", () => {
    const listed = bots.filter((bot) => !bot.archived);
    const tabs = teamTabs([team({ memberIds: ["scout", "chief"] })], listed);
    expect(tabs.map((tab) => [tab.id, tab.bots.map((bot) => bot.id)])).toEqual([
      ["t1", ["chief", "scout"]],
      [OTHER_BOTS_TAB, ["solo"]],
    ]);
    expect(tabOf("scout", [team()])).toBe("t1");
    expect(tabOf("solo", [team()])).toBe(OTHER_BOTS_TAB);
  });

  it("leaves out Other bots when every bot is on a team", () => {
    expect(teamTabs([team({ memberIds: ["chief", "scout", "inbox", "solo"] })], bots).map((tab) => tab.id)).toEqual(["t1"]);
  });
});

describe("team logos", () => {
  it("draws older teams from their id", () => {
    expect(teamLogoOf(team())).toEqual({ seed: "t1", palette: null, imageUrl: null });
    const logo = { seed: "abc", palette: 2, imageUrl: null };
    expect(teamLogoOf(team({ logo }))).toBe(logo);
  });

  it("is deterministic and follows the pinned colour", () => {
    expect(teamLogo("abc")).toEqual(teamLogo("abc"));
    expect(teamLogo("abc", 3).motif).toBe(teamLogo("abc", 7).motif);
    expect(teamLogo("abc", 3).background).not.toBe(teamLogo("abc", 7).background);
    expect(teamLogo("abc", 3, { dark: true }).rows).toEqual(teamLogo("abc", 3).rows);
  });

  it("reaches every motif and fits each in the grid with a free edge for the rounded tile", () => {
    const logos = new Map<string, TeamLogoImage>();
    for (let seed = 0; logos.size < MOTIF_NAMES.length && seed < 5000; seed++) {
      const logo = teamLogo(`seed-${seed}`, 0);
      if (!logos.has(logo.motif)) logos.set(logo.motif, logo);
    }
    expect([...logos.keys()].sort()).toEqual([...MOTIF_NAMES].sort());
    for (const [motif, { rows }] of logos) {
      expect(rows).toHaveLength(LOGO_SIZE);
      for (const runs of rows) expect(runs.reduce((width, run) => width + run.width, 0)).toBe(LOGO_SIZE);
      for (const y of [0, LOGO_SIZE - 1]) expect(rows[y]!.every((run) => run.color === null), `${motif} row ${y}`).toBe(true);
      for (const runs of rows) expect(runs[0]!.x === 0 && runs[0]!.color === null && runs[runs.length - 1]!.color === null, motif).toBe(true);
    }
  });
});
