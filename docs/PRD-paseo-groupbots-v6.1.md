# PRD：paseo-groupbots v6.1 场景化提示词隔离、本群专属指令与工具守卫

- **项目路径**：`/Users/oxy/Documents/code/My/paseo-groupbots`
- **基线版本**：`09a2501`（v6.0）
- **文档状态**：待用户确认后启动研发
- **适用范围**：提示词组装与场景裁剪（`server/prompt.ts`、`shared/groups.ts`、`shared/bot-tools.ts`、`server/chats.ts`）、工具层守卫（`server/tools/index.ts`、`server/tools/bots.ts`）、本群专属指令与群内提案卡渲染（`shared/group-room.ts`、`server/group-orchestrator.ts`、`server/proposals.ts`、`client/group/`、`shared/i18n.ts`）

---

## 1. 背景与目标

v6.0 上线后，联合源码核查与实机使用暴露出 5 项无法仅靠修改 Bot/团队配置解决的底层耦合与缺口：
1. **缺少「本群专属指令」字段**：单个项目的仓库路径、环境红线（如 Paseo Dev 约束）无处存放，只能塞进 Bot 常驻指令或团队共享指令，污染 1v1 私聊和其他协作群；
2. **提示词不区分场景**：`server/prompt.ts:87-88` 在 1v1、群主线、群工作线程中无差别注入完整团队段和 Bot 工具段，导致工作线程里同时出现「工具层禁用 `ask_bot`」与「系统提示词推荐 `ask_bot`」的矛盾，以及协作群里 `user's main contact` 与当前群主控打架；
3. **`propose_transfer` 缺少工具层同群守卫**：目前仅靠提示词禁止对同群成员调用 `propose_transfer`，工具层未拦截（而 `ask_bot` 已具备同群守卫）；
4. **群主线 Playbook 误命中**：`server/chats.ts:45` 用包含群上下文块的整段 prompt 匹配 Playbook，导致块里的 `PRD / 审查 / QA` 等词在无关闲聊时误触发手册并常驻生效；
5. **协作群无法渲染提案确认卡（`ProposalCard`）**：`propose_changes` / `propose_skill` / `propose_routine` 生成的提案目前仅在 1v1 聊天流（`client/chat/stream/rows.tsx:137`）中渲染，`GroupChatPane.tsx` 只渲染了 `pendingInteractionIds`（`show_card`），导致群内调用 `propose_changes` 后用户完全看不到确认卡。

本版本聚焦「**彻底解耦独立 Bot、团队约定与单群项目规则，补齐场景化提示词裁剪、工具守卫与群内提案卡渲染**」，全部 5 项改动克制清晰、100% 向下兼容。

### 本次不做（Non-Goals）
- 不修改 1v1 私聊下的团队花名册与 `ask_bot` / `propose_transfer` 既有行为；
- 不改变 Playbook 整词匹配规则（保留 `【标签】` 与英文整词触发，防止 1v1 误命中）；
- 不新增跨群共享配置或项目级全局配置中心。

---

## 2. 需求详述与技术规格

### 2.1 新增「本群专属指令（Room Instructions）」（P0）

- **数据模型与契约（`shared/group-room.ts`）**：
  - `GroupRoomSchema` 新增可选兼容字段：`instructions: z.string().max(12_000).default("")`（历史群快照自动默认为 `""`）。
  - `groupCreateRoomRpc` 与 `groupUpdateRoomRpc` 均支持读写 `instructions`。
- **运行时注入（`server/group-orchestrator.ts`）**：
  - 在 `buildGroupContextBlock` 中，当 `snapshot.room.instructions.trim()` 非空时，将其作为「**本群专属指令（仅在当前协作群生效）**」独立段落注入到群主线与工作线程的上下文中；
  - 群专属指令修改后，下一次主线发消息、线程派发或延期续跑自动生效（无需重建 Agent）。
- **客户端 UI（`client/group/`）**：
  - **新建协作群弹窗（`GroupDialogs.tsx`）**：新增可选多行输入框「本群专属指令（可选）」，占位提示如「例如：本群仅开发 /path/to/repo，测试必须使用 Dev 环境…」。
  - **右侧群成员抽屉顶部（`GroupRightDrawer.tsx`）**：在协作模式下方提供轻量「本群指令」折叠/编辑区（有内容时展示摘要预览，点击可展开编辑并保存，归档态只读），保存成功后写入轻量系统提示（如 `本群专属指令已更新`）。
  - 遵循 Paseo 语义主题 Token，深浅主题一致。
- **验收标准（AC）**：
  - [ ] 新建群或已有群均可编辑并持久化保存 `instructions`，刷新页面后不丢失。
  - [ ] 群内主线与工作线程收到的上下文均包含最新 `instructions`；修改后下一次消息/派发立刻生效。
  - [ ] 同一 Bot 在 1v1 私聊或其他协作群中完全不会收到该群的 `instructions`。
  - [ ] 历史无 `instructions` 字段的群快照无缝加载为 `""`，归档群不可编辑。

---

### 2.2 按场景裁剪团队段与 Bot 工具段提示词（P0）

- **场景枚举（`server/prompt.ts` / `shared/groups.ts` / `shared/bot-tools.ts`）**：
  - 区分三种会话场景：`chatScope: "direct" | "group_main" | "group_thread"`（默认 `"direct"`，保持 1v1 100% 不变）。
- **裁剪规则**：
  1. **`direct`（1v1 私聊）**：完全保持现有 `teamPrompt` 与 `botToolsPrompt` 行为不变。
  2. **`group_main`（协作群主线）**：
     - 团队段：保留团队归属、团队成员花名册与 `team.instructions`，**移除**与群主控冲突的 `"and the user's main contact for it"`、以及推荐 `ask_bot` / `propose_transfer` 给同群成员的硬编码引导（由 v6 群上下文块统一给出编排协议）；
     - Bot 工具段：保留常用工具说明，明确说明同群协作使用 `group_delegate`，仅群外团队专员使用 `ask_bot` / `propose_transfer`。
  3. **`group_thread`（协作群工作线程）**：
     - 团队段：仅保留团队归属、成员花名册与 `team.instructions`，**彻底剔除** `ask_bot` 与 `propose_transfer` 的任何正向推荐话术；
     - Bot 工具段：**彻底剔除** `ask_bot` 与 `propose_transfer` 的推荐文案（与 `server/tools/index.ts` 中线程禁用 `ask_bot` 的硬规则 100% 对齐），明确线程内同群派发使用 `group_delegate`。
- **顺手清理**：移除 `server/chats.ts:11-16` 不可达的旧版 `GROUP_MAIN_DELEGATION_PROMPT` 死代码（或仅作显式降级兜底）。
- **验收标准（AC）**：
  - [ ] 完整组装交给宿主的 `systemPrompt` 中：`group_thread` 场景下**不再出现** `with ask_bot`、`ask_bot to ask one for help` 或 `use propose_transfer` 等矛盾推荐。
  - [ ] `group_main` 场景下不再出现与当前群主控冲突的 `"user's main contact"` 话术。
  - [ ] `direct`（1v1 私聊）场景下的完整 `systemPrompt` 与改动前保持一致，不回归。

---

### 2.3 `propose_transfer` 增加工具层同群守卫（P1）

- **现状缺口**：`server/tools/index.ts:14-42` 已用 `groupAwareAskBot` 拦截了群内对同群成员调用 `ask_bot` 及线程内调用 `ask_bot`，但 `proposeTransfer` 无任何群内守卫。
- **需求规格（`server/tools/index.ts`）**：
  - 参照 `groupAwareAskBot` 实现 `groupAwareProposeTransfer`：
    1. 在 `group_thread`（工作线程）中禁用 `propose_transfer`（`available` 返回 `false`，调用抛明确错误）；
    2. 在 `group_main`（群主线）中，若 `target_bot` 命中当前协作群成员，拒绝执行并返回明确错误：`「{name}」已在当前协作群内，请改用 group_delegate 工具直接派发，不要使用 propose_transfer。`；
    3. 若 `target_bot` 不在当前群内，或当前为 1v1 私聊，维持原有 `propose_transfer` 行为不变。
- **验收标准（AC）**：
  - [ ] 群主线对同群成员调用 `propose_transfer` 被工具层直接拦截并返回清晰提示。
  - [ ] 工作线程中 `propose_transfer` 不可用且调用被拦截。
  - [ ] 群主线对群外成员、以及 1v1 私聊中调用 `propose_transfer` 均正常可用。

---

### 2.4 修复群主线 Playbook 误命中（仅匹配用户增量消息）（P0）

- **现状根因**：
  - `server/chats.ts:45` 将包含「当前协作群实时上下文（内含 PRD、审查、QA、花名册等词）」的整段 `input.prompt` 传给 `systemPrompt({ message: input.prompt })` → `selectPlaybooks`，导致无关闲聊首次启动主线 Agent 时误命中多个 Playbook。
- **需求规格（`server/chats.ts` & `server/group-orchestrator.ts`）**：
  - `startChat` 新增可选参数 `playbookMessage?: string`（未传时回退 `input.prompt`，保持 1v1 与其他调用方兼容）；
  - 协作群主线首次创建 Agent 时，仅将**纯用户增量消息正文**（不含群上下文块、群滚动摘要、Library 引用与任务标识）作为 `playbookMessage` 传入；
  - 协作群工作线程创建时，继续使用纯任务 `Brief`（`thread.brief`）作为 `playbookMessage`，确保 `【验收】`、`【复验】`、`【实现】` 等标签精准命中。
- **验收标准（AC）**：
  - [ ] 群主线首次收到普通闲聊（如「你好」「看看状态」）时，即使群花名册或自主协议包含 `PRD`、`审查`、`QA` 等字样，**不会**误命中对应 Playbook。
  - [ ] 群主线收到包含 `【PRD】` 的用户消息，或工作线程 Brief 开头带 `【复验】` 时，准确命中对应 Playbook。

---

### 2.5 协作群支持追踪并渲染提案确认卡（`ProposalCard`）（P0）

- **现状根因**：
  - `propose_changes` / `propose_skill` / `propose_routine` 将提案写入 `proposals.json`（含 `agentId`），1v1 界面通过解析 tool row 的 `proposalIdOf(row)` 渲染 `<ProposalCard />`；
  - 协作群快照（`GroupRoomSnapshot`）仅追踪了 `pendingInteractionIds`（对应 `show_card`），未追踪归属于本群主线或工作线程 `agentId` 的 pending 提案，导致在协作群内调用 `propose_changes` 后前端无任何卡片展示。
- **需求规格（`shared/group-room.ts`、`server/proposals.ts`、`server/group-orchestrator.ts`、`client/group/GroupChatPane.tsx`）**：
  - `GroupRoomSnapshotSchema` 新增可选兼容字段：`pendingProposalIds: z.array(z.string()).default([])`；
  - 服务端在刷新群快照时，筛选归属于本群主线或群内工作线程 `agentId` 且状态为 `pending`（或刚处理完仍在本群上下文中）的提案 ID 列表写入 `pendingProposalIds`（并在有 pending 提案时同步推送快照更新）；
  - `GroupChatPane.tsx` 在与 `GroupInteractionCard` 同级区域复用现有 `<ProposalCard colors={colors} compact={...} proposalId={id} />` 渲染所有 `pendingProposalIds`（归档只读态不展示可操作按钮），用户点击「应用/取消」后自动更新状态并从待处理区消退。
- **验收标准（AC）**：
  - [ ] 在协作群内调用 `propose_changes`、`propose_skill` 或 `propose_routine` 后，群聊界面即时渲染对应的 `<ProposalCard />` 确认卡，展示完整变更摘要与明细。
  - [ ] 用户在群内点击「应用 / 取消」后生效，刷新页面不会重复弹出已处理的卡片。
  - [ ] 归档群只读态不误渲染可操作提案卡；1v1 私聊原有 `ProposalCard` 行为不受影响。

---

## 3. 验证与 QA 收敛要求（红线）

1. **隔离测试红线**：所有实机验证仅在隔离 **Paseo Dev**（`--home /Users/oxy/paseo-test`）执行，严禁触碰 `~/.paseo` 正式环境。
2. **自动化测试**：`npm run typecheck` 与 `npm test` 100% 通过，补齐 5 项需求对应的专项单测（含完整 `systemPrompt` 断言、Playbook 误命中防回归、同群 `propose_transfer` 守卫、本群指令持久化与 UI 渲染、群内 `pendingProposalIds` 与 `ProposalCard` 渲染）。
3. **QA 轮次上限（严格遵守）**：最多 2 轮（首轮全量审查 + 如有 P0/P1 则 1 轮定点复验，复验不发散新造极端边界项）。

---

## 4. 交接信息

`目标：落地 paseo-groupbots v6.1（本群专属指令 + 场景化提示词裁剪 + propose_transfer 同群守卫 + 修复群主线 Playbook 误命中 + 协作群 ProposalCard 渲染）｜项目路径与文档：/Users/oxy/Documents/code/My/paseo-groupbots/docs/PRD-paseo-groupbots-v6.1.md｜验收条件：typecheck 与全量单测（含 5 项专项回归）通过 + 隔离 Paseo Dev 实机验证深浅双主题 UI、本群指令与群内提案卡生效 + 独立 QA 通过（上限 2 轮）｜当前证据：已由产品总管与技术总管联合完成源码逐行核查并经用户立项确认｜未决项：待用户确认本 PRD 后启动研发｜下一负责人：全栈研发组 · 技术总管`
