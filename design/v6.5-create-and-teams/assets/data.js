/* v6.5 小样共享示例数据（探索草稿，不是线上数据）。
   字段对齐 shared/bot.ts、shared/templates.ts、shared/library.ts 的真实结构。 */
window.V65 = window.V65 || {};

V65.templates = [
  { id: "assistant", name: "Assistant", title: "通用助手", description: "回答问题、起草文案，处理交办的各类日常任务。", seed: "assistant-7",
    instructions: "你是一位能干、说话直接的助手。请求有歧义时先问一个澄清问题；否则直接动手并给出结果。回复简短具体。",
    skills: [], mcp: ["paseo"], apps: [] },
  { id: "inbox", name: "Inbox", title: "邮件分拣", description: "阅读收件箱、标出待处理事项，并起草待审批回复。", seed: "inbox-5",
    instructions: "你负责管理用户的邮件。每次运行：列出未读邮件，分成「需回复 / 仅知悉 / 噪音」三类依次汇总。需要回复的先起草，未经批准绝不发送。",
    skills: [], mcp: [], apps: ["gmail"] },
  { id: "research", name: "Scout", title: "调研员", description: "检索网页与本地资料，输出附带来源的调研简报。", seed: "research-5",
    instructions: "你负责调研问题并交付简报：先给结论，再列带链接的证据，最后写无法核实的部分。优先一手来源，来源冲突时明确说明。",
    skills: ["ego-browser", "pdf"], mcp: ["grok-search", "context7"], apps: [] },
  { id: "community", name: "Watch", title: "社区巡检", description: "定时巡检 Discord、Slack 或论坛动态并汇总重点。", seed: "community",
    instructions: "你负责巡检社区频道。每次运行：读取上次以来的新消息，挑出没人回答的问题、Bug 反馈和紧急事项，附链接汇总。绝不在频道里发言。",
    skills: [], mcp: [], apps: ["slack"] },
  { id: "ops", name: "Ops", title: "运营协调", description: "跟进日程、待办与催办事项，防止重要任务遗漏。", seed: "ops-7",
    instructions: "你负责让用户这一周不掉链子。每次运行：查看日历和待办，列出今天的承诺和逾期事项，并为每项给出下一步。",
    skills: [], mcp: ["paseo"], apps: ["gcal"] },
];

V65.presets = [
  { id: "p-fe", name: "前端评审官", title: "React / RN 代码评审", seed: "preset-fe-3", provider: "claude", model: "opus-5.5", thinking: "high", mode: "default",
    description: "按项目规范审查前端改动，只提可复现的问题。", instructions: "只审查本次 diff；每条问题写清复现步骤与修改建议。",
    skills: ["frontend-design", "web-design-guidelines"], mcp: ["codebase-memory"], apps: ["github"] },
  { id: "p-weekly", name: "周报整理", title: "每周五汇总", seed: "preset-weekly-1", provider: "codex", model: "gpt-5.2", thinking: "medium", mode: "default",
    description: "汇总本周群聊与 PR，生成一页周报。", instructions: "按「完成 / 进行中 / 风险」三段输出，每段不超过 5 条。",
    skills: ["xlsx"], mcp: ["paseo"], apps: ["github", "slack"] },
];

V65.providers = [
  { id: "claude", label: "Claude", status: "ready", models: [
    { id: "opus-5.5", label: "Opus 5.5", thinking: ["low", "medium", "high", "max"] },
    { id: "sonnet-5.5", label: "Sonnet 5.5", thinking: ["low", "medium", "high"] },
    { id: "haiku-5.5", label: "Haiku 5.5", thinking: [] },
  ] },
  { id: "codex", label: "Codex", status: "ready", models: [
    { id: "gpt-5.2", label: "GPT-5.2", thinking: ["low", "medium", "high"] },
    { id: "gpt-5.2-mini", label: "GPT-5.2 mini", thinking: ["low", "medium"] },
  ] },
  { id: "opencode", label: "OpenCode", status: "not_installed", models: [] },
];
V65.thinkingLabel = { low: "低", medium: "中", high: "高", max: "最高" };
V65.modes = [
  { id: "default", label: "默认（逐项询问）" },
  { id: "acceptEdits", label: "自动接受编辑" },
  { id: "plan", label: "只做计划" },
  { id: "bypass", label: "跳过权限确认" },
];
V65.contactOptions = [{ id: "ask", label: "先询问" }, { id: "allow", label: "允许" }, { id: "off", label: "关闭" }];
/** 「上一次创建时用的值」，自定义起点默认带入 */
V65.lastDefaults = { provider: "claude", model: "sonnet-5.5", thinking: "medium", mode: "default", contact: "ask" };

/* 资料库：state = ok | review(需复核，不可勾) | off(已在技能与工具中关闭) | untested(MCP 需测试) */
V65.skills = [
  { id: "frontend-design", desc: "有意图的前端视觉设计指引", state: "ok" },
  { id: "web-design-guidelines", desc: "按 Web 界面规范审查 UI", state: "ok" },
  { id: "unslop-bots", desc: "去除界面 AI 感的检查流程", state: "ok" },
  { id: "ego-browser", desc: "用浏览器打开网页、截图、填表", state: "ok" },
  { id: "playwright-cli", desc: "脚本化浏览器测试", state: "ok" },
  { id: "pdf", desc: "读取、合并、拆分 PDF", state: "ok" },
  { id: "xlsx", desc: "读写电子表格", state: "review" },
  { id: "deep-research", desc: "多来源调研并写成报告", state: "off" },
];
V65.mcp = [
  { id: "paseo", name: "paseo", desc: "Paseo 智能体、终端、浏览器", state: "ok" },
  { id: "context7", name: "context7", desc: "查询库的最新文档", state: "ok" },
  { id: "codebase-memory", name: "codebase-memory", desc: "代码知识图谱检索", state: "ok" },
  { id: "grok-search", name: "grok-search", desc: "中文网页搜索与抓取", state: "ok" },
  { id: "dbx", name: "dbx", desc: "数据库只读查询", state: "untested" },
];
V65.apps = [
  { id: "github", name: "GitHub" }, { id: "gmail", name: "Gmail" }, { id: "gcal", name: "Google 日历" }, { id: "slack", name: "Slack" },
];

/* Bot 与团队。status: running | needs_input | failed | idle */
V65.bots = [
  { id: "b-pm", name: "产品总管", title: "PM Lead", seed: "pm-lead-2", model: "Opus 5.5", provider: "Claude", status: "running" },
  { id: "b-ui", name: "UI/原型设计师", title: "UI Prototyper", seed: "ui-proto-9", model: "Opus 5.5", provider: "Claude", status: "running" },
  { id: "b-rs", name: "技术与竞品调研员", title: "Researcher", seed: "research-5", model: "Sonnet 5.5", provider: "Claude", status: "idle" },
  { id: "b-tl", name: "技术总管", title: "Tech Lead", seed: "tech-lead-4", model: "Opus 5.5", provider: "Claude", status: "needs_input" },
  { id: "b-fe", name: "前端工程师", title: "Frontend Dev", seed: "fe-dev-1", model: "Sonnet 5.5", provider: "Claude", status: "running" },
  { id: "b-be", name: "后端工程师", title: "Backend Dev", seed: "be-dev-8", model: "GPT-5.2", provider: "Codex", status: "idle" },
  { id: "b-qa", name: "审查与测试员", title: "Reviewer & QA", seed: "qa-6", model: "Opus 5.5", provider: "Claude", status: "failed" },
  { id: "b-hm", name: "家务管家", title: "家庭事务负责人", seed: "home-3", model: "Sonnet 5.5", provider: "Claude", status: "idle" },
  { id: "b-in", name: "Inbox", title: "邮件分拣", seed: "inbox-5", model: "Haiku 5.5", provider: "Claude", status: "running" },
  { id: "b-op", name: "Ops", title: "运营协调", seed: "ops-7", model: "Sonnet 5.5", provider: "Claude", status: "idle" },
  { id: "b-wt", name: "Watch", title: "社区巡检", seed: "community", model: "GPT-5.2 mini", provider: "Codex", status: "idle" },
  { id: "b-as", name: "Assistant", title: "通用助手", seed: "assistant-7", model: "Sonnet 5.5", provider: "Claude", status: "idle" },
  { id: "b-tr", name: "翻译官", title: "中英互译", seed: "translate-2", model: "Haiku 5.5", provider: "Claude", status: "idle" },
];
V65.teams = [
  { id: "t-pd", name: "产品与设计组", seed: "team-pd-1", leadId: "b-pm", memberIds: ["b-ui", "b-rs"],
    instructions: "本团队负责从 0 到 1 的需求澄清、事实调研、交互原型与视觉打磨，所有产出服务于下游研发落地。统一简体中文，结论先行。" },
  { id: "t-dev", name: "全栈研发组", seed: "team-dev-6", leadId: "b-tl", memberIds: ["b-fe", "b-be", "b-qa"],
    instructions: "按 PRD 验收标准实现；改动先过审查与测试员；未经用户确认不 commit / push。" },
  { id: "t-home", name: "生活助理组", seed: "team-home-2", leadId: "b-hm", memberIds: ["b-in", "b-op", "b-wt"],
    instructions: "处理家庭事务与日常沟通。涉及账号、卡号的内容不要写进回复。" },
];
V65.statusLabel = { running: "工作中", needs_input: "等你回复", failed: "失败", idle: "空闲" };
V65.bot = (id) => V65.bots.find((b) => b.id === id);
V65.teamOf = (botId) => V65.teams.find((t) => t.leadId === botId || t.memberIds.includes(botId)) || null;
V65.looseBots = () => V65.bots.filter((b) => !V65.teamOf(b.id));
