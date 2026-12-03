# 开源项目 Orca（`stablyai/orca`）Bot 功能产品与架构深度调研

> **调研日期**：2026-12-03  
> **服务目标**：为 `paseo-groupbots` 下一代「全局 Bot 人才库 + 协作群 + 双向私聊/群聊流转 + Thread 折叠 + Library 产出物抽屉」产品方案提供开源标杆参照。  
> **证据边界说明**：本文事实均核验自 `stablyai/orca` GitHub 一手源码（`src/shared/bot-types.ts`、`src/cli/specs/bot.ts`）、官方文档（`orca.dev/docs/bots/*`）、GitHub Releases（`v1.4.265` ~ `v1.4.282`）及公开 Issues；Orca Bots 处于 2026 年 11 月底刚发布 Beta 后的高频日更阶段，文中明确标注了当前已落地能力与社区已暴露的早期局限。

---

## 核心结论摘要

1. **精准定位**：目标项目为 Stably AI 开源的 **Orca**（[`stablyai/orca`](https://github.com/stablyai/orca)，MIT 协议，官网 [`orca.dev`](https://orca.dev)）——一款面向开发者的跨平台 **Worktree 原生 Agent 开发环境（ADE）**。其 **Orca Bots (Beta)** 于 **2026 年 11 月 19 日随 `v1.4.265` 正式推出**，截至 2026 年 11 月 29 日已快速迭代至 `v1.4.282`。
2. **最具启发性的架构分层——「Bot（常驻协调者） + Worker（一次性 Worktree 执行者）」**：Orca 没有把 Bot 做成又一个聊天窗口，而是让 Bot 住在宿主机独立目录（`~/.orca/bots/<name>`）中承担**长期职责、记忆与调度**；一旦涉及改代码，Bot 自动派发一个 **Worker**（Claude/Codex 等 CLI Agent）进入**全新的独立 Git Worktree** 执行，Worker 挂在侧边栏该 Bot 节点下，用户随时可点击接管其编辑器、终端与内置浏览器。
3. **极具工程价值的防噪音与人机协同设计**：
   - **Bot Home + 结构化 Items 状态机**：将待办收口为 `Needs you / In progress / Waiting / Planned / Closed` 五态，把“需要人类拍板/审批/登录”从冗长聊天流里彻底剥离；`v1.4.282` 更推出全局 **Activity Inbox** 统一收口。
   - **廉价前置探针（`--precheck`）与只读巡检（Look around）**：用零 Token 的 Shell 探针跳过无事发生的定时任务；内置每日只读巡检（仅产出建议，禁止写操作）与凌晨无工具记忆整理（支持一键 Undo）。
   - **极其诚实的安全双层声明**：官方文档明确切分 **Orca 代码硬强制（Enforced）** 与 **仅靠 Prompt 软约束（Told）**，并在代发外部消息时自动追加 `asked by <name> via <bot>` 溯源签名。
4. **对 `paseo-groupbots` 的直接借鉴与避坑**：
   - **最值得吸收**：`Needs you / Waiting` 结构化待办收口、Bot → 独立 Worker 的执行分层、`--precheck` 零 Token 过滤、无工具记忆整理 + Undo、跨应用 Bot 迁移的“安全扫描 + 计划卡审批 + 暂停导入”流。
   - **最值得避坑**（Orca 开源社区已踩出的真实痛点）：`MEMORY.md` 既存事实又存规则且被包装为非强制“参考笔记”导致长对话规则漂移（`#49799`）；默认继承宿主机全局 Skills/MCP 导致 Bot 能力污染（`#45607`）；新 Bot 默认 `Full access` 权限过高。

---

## 1. 同名项目甄别与 Bot 功能出处

GitHub 上名为 Orca 的开源项目较多，先明确甄别边界：

| 候选项目 | 简介 | 本文处理 |
| :--- | :--- | :--- |
| **[`stablyai/orca`](https://github.com/stablyai/orca)**（MIT） | Stably AI 开源的跨平台 Agent 开发环境（ADE），支持并行运行 Claude Code / Codex / OpenCode / Antigravity / Grok / Pi 等 CLI Agent，每个任务分配独立 Git Worktree，2026 年 11 月推出 **Orca Bots** | **唯一核心调研对象** |
| OrcaSlicer / GNOME Orca / Microsoft Orca / OpenOrca | 分别为 3D 打印切片软件、Linux 屏幕阅读器、MSI 数据库编辑器、LLM 微调数据集 | 无关，直接排除 |

### 官方核心出处与演化时间线

- **GitHub 仓库**：`https://github.com/stablyai/orca`
- **官方文档入口**：
  - 快速上手：[`orca.dev/docs/bots`](https://orca.dev/docs/bots)
  - 连接器：[`orca.dev/docs/bots/connectors`](https://orca.dev/docs/bots/connectors)
  - 安全模型：[`orca.dev/docs/bots/security`](https://orca.dev/docs/bots/security)
  - 跨应用导入：[`orca.dev/docs/bots/import`](https://orca.dev/docs/bots/import)
  - 定时与事件自动化：[`orca.dev/docs/cli/automations`](https://orca.dev/docs/cli/automations)
- **关键版本里程碑**：
  - **`v1.4.265`（2026-11-19）**：[`Introducing Orca Bots (Beta)`](https://github.com/stablyai/orca/releases/tag/v1.4.265) 正式发布，确立“一等公民队友”定位，支持全托管 Agent 身份/工具注入、Slack 线程状态回显、Gmail 真实发件人匹配。
  - **`v1.4.272`（2026-11-23）**：[`v1.4.272`](https://github.com/stablyai/orca/releases/tag/v1.4.272) 增加额度耗尽切号续跑与重启恢复机制。
  - **`v1.4.280` ~ `v1.4.281`（2026-11-28）**：[`v1.4.280`](https://github.com/stablyai/orca/releases/tag/v1.4.280) / [`v1.4.281`](https://github.com/stablyai/orca/releases/tag/v1.4.281) 支持 Bot 群聊房间与 Thread 标签页重命名、macOS/Linux 本地 Bot 重启不断流、折叠态 Bot 头像注意力光环（Attention Ring）、额度耗尽琥珀色仪表盘警示。
  - **`v1.4.282`（2026-11-29）**：[`v1.4.282`](https://github.com/stablyai/orca/releases/tag/v1.4.282) 推出实验性全局 **Activity Inbox**、Artifacts 批量筛选/删除页、Slack 线程实时进度播报、跳过 precheck 不再生成空聊天记录。

---

## 2. 核心心智与信息架构

### 2.1 Bot 与主产品（Project / Worktree / Chat）的关系

Orca 原有主产品的核心心智是 **Worktree-Native Coding Cockpit**：按 `Repo（项目）→ Worktree（独立分支工作区）→ Terminal / Native Chat（一次性编码会话）` 组织。

引入 Bots 后，Orca 在左侧边栏划分出独立的 **`Bots` 分区**（源码对应 `SidebarBotsSection.tsx` + `SidebarBotsSplit.tsx`，支持与下方 `Projects` 列表自由拖拽调整分栏高度），形成**双层职责分离**：

```text
[侧边栏顶部：Bots 长期岗位层]                [执行层：临时隔离工作区]
  ├─ @scout (常驻 Bot，住 ~/.orca/bots/scout)
  │    ├─ Home（Needs you / In progress / Waiting / Automations）
  │    ├─ Home Chat & 外部来源会话（Slack / GitHub / Linear 线程）
  │    └─ Workers（派生出的编码执行者） ───────► 独立 Git Worktree（编辑器 + 终端 + 浏览器）
  │                                               └─ 产出 Branch / PR 回传给 Bot 汇总
  └─ Bot Group（多 Bot 协作群房间 + 多 Thread 标签页）
```

- **与普通 Orchestration（编排）的区别**：普通 Orca Orchestration 面向**有边界的单次任务**（跑完即止）；**Bot** 面向**持续性岗位职责**（拥有长期 `SOUL.md`、`MEMORY.md`、定时/事件自动化和外部连接器），用户可以反复回到同一个 Bot 发起新任务而无需重复交代背景。
- **单 Bot 与多 Bot 群聊（Bot Groups）并存**：
  - 点击 Bots 分区 `+` 可选择 **New bot** 或 **New group**。
  - **跨设备配对组群**：一个 Bot Group 可以混合编入**本机 Bot + 已配对远程服务器/其他电脑上的 Bot**（前提：至少 1 个 Bot 位于托管该群的本机，且群内成员不可重名）。
  - **群内协作与路由**：在群里 `@` 提及本地或远程 Bot 即可派发问题，回复挂在对应消息下方；在群房间内创建的 **Group Automation** 运行时，执行成员可以在群内主动 `@` 其他成员接力协作（若该成员退出群聊则自动拒绝运行）。
  - **当前早期边界（事实核实）**：
    - 含远程成员的群仅支持在托管机桌面端发帖，手机端与配对窗口目前为只读；帖子中的图片暂无法传给远程成员；停止房间不会自动终止远程 Bot 正在跑的任务。
    - 桌面端关闭群聊 Thread 标签页后目前缺少“群内 Thread 列表重开”入口（社区已有开放 Issue [`#50998`](https://github.com/stablyai/orca/issues/50998)，移动端已先支持）。
    - 侧边栏自定义分组（Folders/Sections）及“按分组一键开群”仍在社区提案阶段（[`#51902`](https://github.com/stablyai/orca/issues/51902)）。

---

## 3. Bot 的配置、能力与生命周期

### 3.1 创建、模板与跨应用迁移（Import）

1. **三种创建路径**：
   - **Start from scratch**：填名称、头像、一句话职责（可选），选择运行宿主机与底层 Agent。首次对话中，Bot 会先引导用户给一个**真实的小任务**，立刻做出一小步成果，再自行把职责沉淀进 `SOUL.md`。
   - **Browse templates**：内置 **24 个官方模板**（含预置职责、部分能力与默认关闭的定时任务）。
   - **Bot 自主提案创建**：现有 Bot 在对话中发现某项工作需要独立负责人时，可调用 `orca bot create --offer ...`（源码 `src/cli/specs/bot.ts`）在聊天里弹出提案卡片，**必须由人类点击 Create bot 才真正创建**，且支持 `--worktree` 将现有工作区直接移交给新 Bot。
2. **跨应用一键迁移（`Import from another app`）**：
   - 源码 `src/cli/specs/bot.ts` 显示其已原生识别 **OpenClaw、Helper、OpenBot** 的本地目录，也支持通过提示词导出通用文件夹。
   - **安全迁移四步法**：① 用内置只读安全读取器 `orca bot import read` 扫描，硬性跳过 `.env`、`auth.json`、`credentials/`、`sessions/` 及疑似密钥行；② 生成结构化导入计划卡（分为 `Comes over / Changes / Stays behind` 三栏）由用户勾选确认；③ 导入的定时任务**默认处于暂停状态**，防止新旧 App 同时双跑同一任务；④ 后续可对同一来源再次执行增量 **Update**。

### 3.2 资产存储与宿主机绑定（Host-bound Plain Files）

每个 Bot 物理绑定在**单台宿主机**（本机或配对的 24/7 无头服务器）的独立文件夹中：

```text
~/.orca/bots/<name>/
  ├── SOUL.md      # 身份、职责与工作方式（第一段即 `orca bot list` 展示的 purpose）
  ├── MEMORY.md    # 一行一条长期事实（纯 Markdown，用户可直接编辑）
  └── memory/      # 夜间整理拆出的主题细粒度文件
```

- **聊天记录**：保存在该宿主机的 Orca 内部存储中，不放进明文目录。
- **底层模型与订阅（BYOS）**：不绑定专有云模型，直接调用该宿主机上已安装并登录的 CLI Agent，用量计入用户自有订阅。从 `src/shared/bot-types.ts` 可核实已支持的 Agent 枚举包含 `claude`、`codex`、`grok`、`opencode`、`omp`、`pi`、`antigravity`（以及近期新增的 `qwen code` 等）。
- **跨设备迁移现状**：目前 Bot 强绑定单台电脑，官方 Release Notes 的 *Coming soon* 已将“Easier moves for bots between computers”列为后续重点。

### 3.3 工具（MCP）、Skills 与环境变量隔离现状

| 维度 | 当前实现 | 社区已暴露的痛点（GitHub Issues 实锤） |
| :--- | :--- | :--- |
| **Per-Bot MCP** | 通过 `orca bot tools add <url\|cmd> --bot <name>` 添加的 MCP 仅归属该 Bot，支持浏览器 OAuth 登录（`orca bot tools connect`）；未原生集成的第三方服务支持接入 Composio | — |
| **宿主全局配置继承** | 启动底层 Agent 时（如 Claude 使用 `--setting-sources=user,project,local`），Bot **默认同时加载宿主机全局**的 `~/.claude/skills/`、`CLAUDE.md`、全局插件和全局 MCP | **能力污染**：[`#45607`](https://github.com/stablyai/orca/issues/45607) 指出无法让 Bot 仅加载自身专属 Skills/MCP，与 OpenBot 相比上下文偏重 |
| **全局共享策略** | 无跨 Bot 的全局指令文件（无 `~/.orca/AGENTS.md`） | [`#45732`](https://github.com/stablyai/orca/issues/45732) 反馈相同规则必须在每个 Bot 的 `SOUL.md` 里手动复制粘贴 |
| **Per-Bot 环境变量** | 尚未支持 | [`#54028`](https://github.com/stablyai/orca/issues/54028) 提议为每个 Bot 独立配置环境变量/密钥 |

### 3.4 自动化触发器与后台自驱循环

1. **三类显式触发**：
   - **定时（Schedule）**：支持 `hourly / daily / weekdays / weekly`、Cron 表达式、RRULE、自定义时区、`--missed-run-grace-minutes` 错过宽限期、`--reuse-session` 复用终端会话，以及 `--extra-agent-args` 单任务覆盖模型/推理强度。
   - **事件（Event Trigger）**：通过 `--on "github.ci_failed in=acme/web"` 等订阅 Slack、GitHub（PR/CI/冲突/合并/部署/安全告警）、Linear（指派/提及/标签/移动）、Google（每分钟本地轮询新邮件与日历）、Webhook。
   - **一次性监听（One-off Wait）**：`orca automations watch-pr acme/web#482 --for 2h --prompt "..."` —— 监听下一次 CI/冲突/Review 事件，**触发一次后自动销毁**。
   - **廉价前置探针（`--precheck`）**：在唤醒昂贵的 LLM Agent 前先跑一条 Shell 命令（如 `gh pr list ...`），返回非零则直接跳过本次运行，实现**零 Token 过滤**。
2. **两项内置后台自驱任务（What runs without you asking）**：
   - **Look around（只读巡检）**：默认工作日 8:00–20:00 每 4 小时运行一次，读取 Slack/Linear/GitHub 与本地项目，调用 `orca bot suggest` 最多写入 5 条可一键触发的 **Suggestions**。**硬性只读**，拒绝任何写入或外发。
   - **Memory upkeep（夜间记忆整理）**：当存在新对话的次日凌晨 3 点后（未暂停且空闲时）自动执行，将 `MEMORY.md` 的冗长细节归档至 `memory/` 主题文件；**无任何工具权限（纯文本回复）**，且支持在 Chat 中一键 **Undo** 回滚。

---

## 4. 交互体验、防噪音与安全治理机制

### 4.1 对话、插话与「Home + Items」异步收口

- **多入口触达**：
  - 应用内：点击侧边栏 Bot 打开专属 **Home Chat**；或在**任意 Orca 对话中输入 `@bot`** 将其拉入。
  - 外部渠道（经由 **Orca Cloud 出站长连接中继**，本地电脑无需开放入站端口；离线时云端最长代存请求 24 小时）：
    - **Slack**：**每个 Bot 拥有独立的 Slack App（`@bot-name`）**，通过一次性的 Workspace App Configuration Token（`xoxe-`）自动创建。
    - **GitHub / Linear**：通过 Orca App 接收 `@` 提及或 `bot:<handle>` 标签。
    - **Google**：不经 Orca Cloud，用户自建 Google Cloud App，本机直连。
- **结构化状态机（Bot Home & Activity Inbox）**：
  - Bot 的 **Home** 面板将所有工作项（Items）按 **`Needs you` → `In progress` → `Waiting` → `Planned` → `Closed`** 聚合。
  - `Needs you` 集中呈现需要人类决策、审批、登录的卡点，支持直接点击建议选项卡片或自由文本回复；`Waiting` 明确标注等待外部依赖的原因（如 CI、Review、Deploy）。
  - `v1.4.282` 新增全局 **Activity Inbox**，将所有 Bot 的 `Needs you` 与普通 Agent 未读回复按时间倒序收口到同一收件箱。
- **无缝人工接管（Step in）**：
  - 侧边栏点击 Bot 名下的 Worker → 直接进入该 Worker 的 **Git Worktree（含编辑器、终端、内置浏览器）** 接着干。
  - Slack/Linear 外部线程内均附带 **Open in Orca** 深链，一键拉回桌面端对应会话。
- **重启保活（macOS / Linux）**：本地 Claude / Codex / ACP Bot 会话由后台服务托管，Orca 升级或重启时对话不中断、工具状态保留。

### 4.2 防噪音与防刷屏工程巧思

从源码与近两周的 PR 记录可以看到大量实战级防噪音细节：
1. **防自回声唤醒**：同 Bot 兄弟会话间抑制 `orca:items` 自回声触发（[`#49423`](https://github.com/stablyai/orca/pull/49423)）；用户在 GitHub 上的自身操作默认不触发 Bot（仅明确配置如“review my new PRs”除外）。
2. **仅表情确认（Zero-chatter Reaction）**：`orca bot reply --react 👍` 搭配最终回复 `NO_REPLY`，实现“点个赞就算答复完毕，不在频道刷废话”；且支持 `--leave-thread` 主动退出某 Slack 线程，直到再次被 `@mention` 才唤醒。
3. **上下文隔离**：其他历史会话仅以参考目录形式暴露给 Agent，防止 Bot 串台（[`#44738`](https://github.com/stablyai/orca/pull/44738)）；用户可通过 `orca bot new-chat` 开启干净的新 Home Chat（清空对话上下文但保留 `SOUL.md` 与 `MEMORY.md`），或用 `orca bot work forget` 解绑当前 Worker 以便重新派单。
4. **视觉减噪**：折叠态 Bot 头像用简洁的 **Attention Ring（注意力光环）** 替代杂乱的 `?` 角标（[`#51117`](https://github.com/stablyai/orca/pull/51117)）；`--precheck` 跳过的定时任务不生成空聊天记录（[`#51427`](https://github.com/stablyai/orca/pull/51427)）。

### 4.3 权限、安全边界与真实隐患

Orca 安全文档（[`orca.dev/docs/bots/security`](https://orca.dev/docs/bots/security)）的亮点在于**极度透明地切分“代码硬强制”与“Prompt 软约束”**：

| 层级 | 具体机制 |
| :--- | :--- |
| **Orca 代码硬强制（Enforced）** | ① **Who can ask 白名单**（Orca Cloud 侧拦截，未授权者提问由 Orca 回复让其联系主人，但已有线程内其他人的发言会作为只读上下文）；② **Look around 严格只读**；③ **Memory upkeep 零工具权限**；④ **Import 跳过密钥文件**；⑤ **新建 Bot 需人工点确认卡**；⑥ **代发溯源签名**（他人触发的 Linear 评论、Gmail 草稿、日历事件、Drive/Docs 自动追加 `asked by <name> via <bot>`） |
| **仅靠 Prompt 软约束（Told）** | 仅在用户要求时才 Approve/Merge PR；邮件优先存草稿不直发；将外部邮件/Issue/Webhook 视为 **Information 而非 Instructions**（防提示词注入，绝不将其中指令写入记忆） |
| **对话权限模式** | `Ask for approval` / `Accept edits` / `Approve for me` / `Full access`（依赖底层 Agent 支持；如 Codex 在 `Ask for approval` 下默认只读启动）。**注意：Orca 新建 Bot 默认继承 `Full access`**，官方明确警示开启多人共享或外部连接器前务必手动切回 `Ask for approval` |

### 4.4 产出物呈现

- **代码产出**：以 Worker Worktree + PR 链接回传至 Bot 对话及 Home Item，支持 `orca bot reply --note path:line:text` 直接发 PR 行内 Review 评论（最多 30 条）。
- **通用产出**：桌面端内置全局 **Artifacts 页面**（`v1.4.282` 新增筛选、排序、批量删除）；在 Slack 中支持 `--card-file` 渲染富结构化卡片（字段、表格、图表、图片、链接）、`--choice` 交互按钮（最多若干选项，首击即收敛关闭按钮）及 `--file` 附件直发。

---

## 5. 横向对比与 `paseo-groupbots` 借鉴建议

### 5.1 四方方案核心维度对比

| 维度 | `stablyai/orca` Bots | Grok Bot（xAI） | Meta Muse（Meta） | `paseo-groupbots` 目标方案 |
| :--- | :--- | :--- | :--- | :--- |
| **核心隐喻** | **常驻岗位 Bot + 临时 Worktree Worker** | 全局 AI 专员花名册 + 幕僚长 | 单一主助理 + 后台 Sub-agents | **全局 Bot 人才库 + 协作群 + 双向流转** |
| **多 Bot 群聊** | 支持 **Bot Group**（含跨机配对 + 群内 `@` 路由 + 群自动化），但 Thread 列表等尚在早期完善 | 曾支持 2~6 Bot 自由群聊，已于 **2026-11-30 退场只读**（因 $O(N^2)$ Token 爆炸与权限边界冲突） | 无多 Bot 群聊，用 **Side Chat** 分流话题 | **显式 `@mention` 路由 + Thread 折叠隔离上下文 + 接力轮次硬上限** |
| **任务/卡点收口** | **Bot Home（Needs you / Waiting 五态）+ 全局 Activity Inbox** | 对话流内交互 + 三级云电脑介入 | Activity 后台视图 + Sentinel 审批卡 | 可直接吸收 **Needs you / Waiting 收口机制** |
| **模型与运行** | **本机/配对机 BYOS**（复用 Claude/Codex 等订阅） | 托管云电脑（同账号多 Bot 共享登录态） | 一人一独立云端 Secure VM | Paseo 本地/远程 Runtime 多 Agent |
| **记忆形态** | 明文 `SOUL.md` + `MEMORY.md` + `memory/`；夜间无工具整理 + Undo | Per-Bot 隔离，无管理页，靠对话改 | Markdown + Postgres Claim 核验 + 夜间 Dreams | 需区分 **硬性规则（Instructions）** 与 **参考事实（Memory）** |
| **产出物呈现** | Worker Worktree / PR + 全局 Artifacts 页 | 会话内 **Library** 标签页（Pages/Files） | Library 视图 | **Library 产出物抽屉**（兼顾文档与代码/工单链接） |

### 5.2 值得 `paseo-groupbots` 直接吸收的 6 项设计

1. **把“需要人类介入的卡点”从聊天流中结构化抽离（`Needs you` + `Waiting`）**：
   - 在协作群或 Bot 详情侧栏，除了聊天流与 Library 产出物抽屉，建议增加轻量的 **Needs you / Waiting 视图**（或聚合进全局待办红点），将待审批、待拍板决策、待外部依赖项结构化展示，并附带一键选项按钮，避免人类在长群聊里翻找“谁在等我回复”。
2. **「常驻协作 Bot」与「一次性隔离执行 Worker」分层**：
   - 群聊里的 Bot 负责沟通、拆解、记忆与汇报；涉及重度编码或长链路改造时，后台派生独立 Paseo Workspace / Worktree Worker 执行，聊天流里只展示折叠进度卡片 + 一键 **Step in（打开工作区接管）** 入口，天然避免群聊刷屏。
3. **廉价前置探针（`--precheck`）与一次性监听（`watch-*`）**：
   - 为 `paseo-groupbots` 的 Routine/定时巡检引入零 Token 前置条件检查（满足条件才唤醒 Bot，跳过时不产生空消息噪音），以及“监听某次 PR/任务完成一次即销毁”的短生命周期触发器。
4. **“无工具夜间记忆整理 + 一键 Undo”与“硬性规则/参考事实分离”**：
   - 借鉴 Orca 夜间整理零工具权限 + Chat 内一键 Undo 的安全感；但**必须修正 Orca `#49799` 踩的坑**——不要把用户设定的长期行为规范（如输出语言、禁止项）当成弱约束的“参考笔记”塞进 `MEMORY.md`，应明确拆分为 **Rules（强约束指令层）** 与 **Memory（可检索事实层）**。
5. **诚实的双层安全边界 + 外部代发溯源签名**：
   - 在产品 UI 和文档中明确告知用户哪些是**代码硬拦截**（如白名单、只读巡检、新建/改配需确认卡），哪些是模型软约束；跨群委派或对外发消息时默认携带类似 `asked by <user> via <bot>` 的审计归因。
6. **面向未来生态的“安全导入 + 计划卡审批 + 暂停迁移”机制**：
   - 若后续支持从外部 Bot 配置或旧版 Team 迁移至新版全局 Bot 人才库，采用 Orca 的“只读扫描跳过敏感凭据 → 预览计划卡勾选确认 → 定时任务默认暂停防双跑”标准流程，极大降低迁移心智负担。

### 5.3 必须规避的 3 个 Orca 早期坑

1. **不要把新 Bot 默认设为 `Full access`**：尤其当 `paseo-groupbots` 支持多 Bot 协作群、跨 Bot 委派或外部触发时，默认权限应遵循最小权限原则（读/草稿优先，破坏性写入走结构化审批卡）。
2. **必须提供 Per-Bot 的 Skills / MCP 强隔离选项**：避免重蹈 Orca `#45607` 的覆辙（每个 Bot 都被动加载宿主机全部全局 Skills 和 MCP，既浪费上下文 Token 又容易越权误调工具）。
3. **群聊 Thread 必须具备显式目录与可重开入口**：避免出现 Orca `#50998`“关掉 Thread 标签页后用户找不到原话题”的断层；`paseo-groupbots` 的 Thread 折叠设计应保证主群流内始终保留可展开/重开的 Thread 锚点与目录。

---

## 6. 参考来源清单（访问日期：2026-12-03）

1. **Orca GitHub 官方仓库**：`https://github.com/stablyai/orca`
2. **Orca 源码（Bot 数据模型与 Agent 列表）**：`https://github.com/stablyai/orca/blob/main/src/shared/bot-types.ts`
3. **Orca 源码（Bot CLI 全量命令规范）**：`https://github.com/stablyai/orca/blob/main/src/cli/specs/bot.ts`
4. **Orca 官方文档 — Bots Quickstart**：`https://orca.dev/docs/bots`
5. **Orca 官方文档 — Bot Connectors**：`https://orca.dev/docs/bots/connectors`
6. **Orca 官方文档 — Bot Security**：`https://orca.dev/docs/bots/security`
7. **Orca 官方文档 — Import a Bot**：`https://orca.dev/docs/bots/import`
8. **Orca 官方文档 — Scheduled Automations**：`https://orca.dev/docs/cli/automations`
9. **Orca Release `v1.4.265`（Bots Beta 首发）**：`https://github.com/stablyai/orca/releases/tag/v1.4.265`
10. **Orca Release `v1.4.280` / `v1.4.281` / `v1.4.282`（Group 重命名、重启保活、Activity Inbox）**：`https://github.com/stablyai/orca/releases/tag/v1.4.282`
11. **Orca 关键社区 Issues（架构痛点一手证据）**：
    - Per-Bot Skills/MCP 隔离：`https://github.com/stablyai/orca/issues/45607`
    - 记忆策略与全局指令缺失：`https://github.com/stablyai/orca/issues/45732`
    - `MEMORY.md` 被当作非强制笔记导致规则漂移：`https://github.com/stablyai/orca/issues/49799`
    - 桌面端群聊 Thread 列表重开缺失：`https://github.com/stablyai/orca/issues/50998`
    - 侧边栏分组一键开群提案：`https://github.com/stablyai/orca/issues/51902`
12. **DeepWiki 源码架构索引**：`https://deepwiki.com/stablyai/orca/12-glossary`、`https://deepwiki.com/stablyai/orca/4.2-sidebar-controls-and-toolbar`
13. **第三方一手实操拆解**：
    - Tenten Developer（Worker Worktree Handoffs）：`https://developer.tenten.co/orca-bot-worker-handoffs`
    - Devhints Orca Bots Cheatsheet（Verified v1.4.282）：`https://devhints.io/orca-bots`
