# PRD：`paseo-groupbots` 跨组 `@` 协作转交、延迟回执根治、多会话隔离与原生归档恢复（v3.1）

- **项目路径**：`/Users/oxy/Documents/code/My/paseo-groupbots`
- **文档状态**：已结合专项调研（`docs/research/v3-cross-team-and-archive.md`）反哺修订，待用户最终确认 §2.4 简化方案后交接「全栈研发组 / 技术总管」实施
- **前置调研文档**：`docs/research/v3-cross-team-and-archive.md`
- **历史基线 PRD**：
  - `docs/PRD-paseo-groupbots-optimization.md`（v1，已落地）
  - `docs/PRD-paseo-groupbots-v2.md`（v2，Chat Polish / GenUI / 会话级模型切换）
- **核心测试红线**：**所有插件构建、安装与联调测试必须在 Paseo Dev 客户端中执行，严禁修改或影响用户正在使用的 Paseo 正式环境。**

---

## 1. 背景与目标

在多团队（如「产品与设计组」+「全栈研发组」）并行开发多个项目的日常使用中，暴露出 4 项影响协作效率与稳定性的核心问题，本迭代（v3）集中解决：

1. **P0 Bug 修复（委派完成回执延迟/乱序/重复唤醒）**：总管派单给子成员并已总结闭环后，旧回合（如 Round 4–9）积压的 `Agent message` 通知会在总管空闲后乱序涌入，反复唤醒 LLM 空转回复并刷屏。
2. **P0 跨团队协作（`@成员` 提及转发 + 一键转交卡片）**：在产品总管聊完 PRD 后，用户无需手动切换并复述给技术总管；支持输入框 `@成员` 直接把上下文转发到目标 Bot 的**正常一级会话**，以及 Bot 主动弹出「一键转交」确认卡片，确保目标总管可以满血调度其旗下成员。
3. **P1 多项目多会话隔离与关联视图**：多项目并行时，防止总管续聊串台（项目 B 误续聊项目 A 的子会话），并提供当前会话的派单清单与父子会话双向可视化跳转。
4. **P1 原生会话归档找回与真恢复**：解决“归档后找不到、且无法恢复”的痛点；经调研核实标准 SDK 的 `paseo.agents.ref(id).reload()` 即 Paseo 官方真·取消归档入口，支持每个 Bot 下按需折叠找回已归档会话、一键真恢复（含归档后 Undo Toast），并在底层 session 损坏或 `reload()` 失败时无缝降级为「携带上下文继续新聊」。

---

## 2. 详细需求与技术方案

### 2.1 P0 Bug：委派完成回执延迟、乱序与重复唤醒根治

#### 源码根因（已核实）
- `server/handoffs.ts` 监听 `agent.turn.after`，子会话每结束一个 turn 都会经由 `server/handoff-notifications.ts` 的 `HandoffNotifications.capture()` 落盘一条 `settled: false` 的通知 JSON（文件名为 `sha256(agentId, turnId).json`）。
- 存在 4 处缺陷：
  1. 父会话处于 `running` / `initializing` / `pendingPermissions` 时，`deliver()` 直接返回跳过，通知持续积压，直到总管空闲后由 30s 定时 `retry()` 或下一次 hook 集中重放。
  2. `replayPending()` 直接按 `readdir` 顺序遍历哈希文件名，导致通知**完全乱序**（如 Round 4 → 9 → 6 → 7 → 10 → 8 → 5）。
  3. 同一子会话（`targetId`）产生更新回合的完成通知时，不会作废之前积压的旧通知。
  4. `ask_bot(wait: true)` 同步等到结果或 `check_chat` 已读到最新回复时，不会核销 outbox 里对应 `targetId` 的未发通知，导致事后重复推送并反复唤醒总管 LLM。

#### 解决方案
1. **锁粒度升级为按 `requesterId` 加锁（防竞态）**：
   - 将 `HandoffNotifications.exclusive` 从按单条 `notice.id` 加锁升级为**按 `requesterId` 维度串行加锁**，彻底消除并发 `capture()`、`acknowledge()` 与 `replayPending()` 在 Supersede 和批量合并时的竞态。
2. **同子会话 Supersede（新覆盖旧）**：
   - 在 `HandoffNotifications.capture()` 写入某 `targetId` 的新通知前，扫描该 `targetId` 下所有尚未投递（`settled: false`）的旧通知及过期 `capture-*.json` 残余文件，全部标记为 `settled: true` 或清理，确保同一子会话最多只有**最新一条**待发通知。
3. **同步消费即核销 + 晚到事件水位拦截（Acknowledge on Read）**：
   - 为 `HandoffNotifications` 新增 `acknowledge(targetId: string, opts?: { turnId?: string | null; upTo?: number })` 方法，不仅清理当前已落盘的未发通知与 `capture-*` 文件，还记录该 `targetId` 的**已核销水位（`acknowledgedUpToTurnId` / 时间戳水位）**，拦截比 `ask_bot` / `check_chat` 同步返回晚几十毫秒才触发的 `agent.turn.after` `capture()`。
   - 接入点（`server/tools/bots.ts`）：
     - `ask_bot` 在 `wait: true` 内拿到子会话 `idle` / `error` / `permission` 结果并返回给调用方时，立即调用 `acknowledge(targetId)`。
     - `check_chat` 读到子会话非 `running` 最新状态并返回给调用方时，同样调用 `acknowledge(targetId)`。
     - `continueChat` 在向子会话发送新一轮指令前，先调用 `acknowledge(targetId)` 清理上一轮残留未发回执。
4. **按时间升序重放 + 批量合并单次投递**：
   - `replayPending()` 读取待发记录后，严格按 `createdAt` 升序排列。
   - 同一 `requesterId` 下若存在多条来自不同 `targetId` 的待发通知，**合并为一条汇总消息**（含稳定去重 `messageId`，例如按参与合并的 `notice.id` 排序后计算哈希）一次性投递给父会话，只唤醒一次 LLM，投递成功后批量标记 `settled: true`。

#### 验收标准（AC-1）
- [ ] 子会话连续经历多轮（如 5 轮）且父会话全程忙碌，父会话空闲后**最多收到 1 条**该子会话的最新完成通知，绝不出现旧 Round 刷屏或乱序。
- [ ] `ask_bot(wait: true)` 在 50s 内同步拿到回复，或父会话通过 `check_chat` 读到最新回复后，即使 `agent.turn.after` 晚几十毫秒到达，也不会再收到重复的 `Agent message` 通知。
- [ ] 父会话同时派出 3 个不同子会话且在父会话忙时先后完成，父会话空闲后收到的是**合并后的 1 条汇总通知**（按完成时间排序），仅唤醒 LLM 1 次。
- [ ] `tests/handoff-notifications.test.ts` 覆盖 Supersede、同步核销+晚到拦截、并发加锁与批量合并场景并全部通过。

---

### 2.2 P0 功能：跨团队协作——`@成员` 提及转发 + 一键转交卡片

#### 设计前提与架构边界
- **为什么不走 `ask_bot` 子会话**：`server/tools/bots.ts` 的 `mayAsk()` 禁止带 `paseo-bots.asked-by` 标签的会话再次调用 `ask_bot`（防止多跳死循环）。若产品总管用 `ask_bot` 找技术总管，技术总管将无法派单给前端/后端/测试员。
- **v3 核心策略**：跨组交接在目标 Bot 下创建**正常的一级会话**（不打 `ASKED_BY_LABEL`），仅附加轻量的来源追踪标签用于 UI 互跳；同时**保留** `ask_bot` 现有的单跳防环规则，不做隐式多跳嵌套。

#### 2.2.1 能力一：输入框 `@成员` 提及转发
1. **触发与选择器 UI（`client/chat/Composer.tsx`）**：
   - 在输入框输入 `@`（行首或空格后）触发浮层选择器，展示当前 Host 上所有未归档且非当前 Bot 的成员（排除跨 Host 无法本地启动的 Bot 或置灰提示）。
   - 列表按团队分组显示（本团队在最前，其他团队按顺序展示），每个成员显示头像、名称、头衔/简介，以及团队组长（`Crown`）徽章；支持输入关键字实时过滤（中英文名称、头衔）与键盘上下选择 / Enter 确认 / Esc 关闭。
2. **选中态转交芯片与发送行为**：
   - 选中目标后，在输入框上方/行首呈现可一键取消的**转交目标芯片条**（如 `转交给：技术总管 · [新开会话 ▾] · [✓ 附带最近 8 轮上下文] · [×]`），避免纯文本 `@` 误触或删字状态错乱。
   - **默认上下文策略**：默认附带**最近 8 轮精简尾部**（上限约 `12,000` 字符，复用 `chatTranscript` 截取逻辑，优先用 `handle.timeline.refetch` 读取源历史），用户可一键取消勾选；长对话完整交接引导优先使用 `propose_transfer` 由源 Bot 生成结构化摘要。
   - **目标会话选择**：默认「新开一级会话」；点击 `[新开会话 ▾]` 可切换为目标 Bot 的最近活跃一级会话（自动过滤已归档会话及带 `ASKED_BY_LABEL` 的委派子会话）。
   - **发送后停留与双向留痕**：
     - 输入框 `@成员` 发送后**默认停留在原会话**，弹出带「立即查看」按钮的 Toast（5–8s），避免打断用户在原会话的收尾操作；
     - 目标新会话打上来源标签：`paseo-bots.transferred-from-bot`、`paseo-bots.transferred-from-chat`、`paseo-bots.transferred-from-title`；
     - 源会话时间线追加一条轻量系统卡片（`TransferCard`），显示「已转交给 技术总管 · <新会话标题>」与「打开会话」按钮；
     - 目标会话顶部显示来源面包屑（`转交自：产品总管 / <源会话标题>`），点击可跳回源会话。

#### 2.2.2 能力二：Bot 主动发起「一键转交」卡片
1. **给各团队总管注入轻量“跨组总管花名册”**：
   - 在 `shared/groups.ts` 的 `teamPrompt()` 中，若当前 Bot 是某团队的 Chief of Staff（`isLead`）且当前 Host 存在其他团队，追加一段简短的「Other team leads」只读列表（仅含其他团队名 + 组长名 + 简介），让产品总管自然知道“技术总管”的存在与职责。
2. **新增 `propose_transfer` 工具（`server/tools/bots.ts`）**：
   - **可用范围**：所有非委派子会话（即一级会话）的 Bot 均可调用（因必须经用户点击卡片确认才会创建会话，天然无自动循环风险）。
   - 参数包括：
     - `target_bot`（目标 Bot 名称或 ID）
     - `title`（建议的新会话标题）
     - `summary`（交接摘要：背景、目标、约束、关键文件路径）
     - `include_context`（boolean，默认 `false`；摘要已足够清晰，用户可在卡片上手动勾选是否额外附带最近 8 轮上下文）
   - 调用后在当前对话渲染交互式**转交确认卡片（`TransferProposalCard`）**：展示目标 Bot（头像 + 团队名）、可编辑标题与交接正文、「附带最近 8 轮对话上下文」复选框，底部双主操作按钮：**「确认转交并打开」** / **「后台转交」** / **「取消」**。
   - 用户点击确认后调用同一个 `bots.chat.transfer` RPC，卡片更新为「已转交」并保留直达新会话按钮。

#### 新增服务端 RPC 与权限校验（`shared/rpc.ts`）
```ts
export const chatTransferRpc = defineRpc({
  name: "bots.chat.transfer",
  input: z.object({
    sourceBotId: BotId,
    sourceAgentId: z.string().min(1).nullable(),
    targetBotId: BotId,
    targetAgentId: z.string().min(1).nullable().optional(), // 省略则新开一级会话
    title: z.string().max(200).optional(),
    message: z.string().min(1).max(20_000),
    includeContext: z.boolean().default(false),
  }),
  output: z.object({
    targetBotId: BotId,
    agentId: z.string(),
    title: z.string(),
  }),
});
```
- **服务端强校验**：
  1. `targetBot` 必须存在、未归档且位于当前本机 Host（一期仅限同 Host，给出清晰中文错误提示）；
  2. 若提供 `sourceAgentId`，必须校验其属于 `sourceBotId`（防止越权读取其他 Bot 历史）；
  3. 若提供 `targetAgentId`（续聊已有会话），必须校验其属于 `targetBotId`、**未归档**、且**不带 `ASKED_BY_LABEL`**（防止误续入受限于单跳的委派子会话）。

#### 验收标准（AC-2）
- [ ] 在产品总管输入框键入 `@` 可弹出按团队分组的成员列表，支持搜索与键盘选择。
- [ ] 通过 `@技术总管 ...` 转发后，在技术总管侧生成的是**正常一级会话**（无 `paseo-bots.asked-by` 标签），技术总管在该会话内可正常使用 `ask_bot` 派单给前端/后端/测试员。
- [ ] 产品总管可调用 `propose_transfer` 弹出可编辑的转交卡片；用户确认后自动创建目标会话并可一键跳转，取消则不创建任何会话。
- [ ] 源会话留有可点击跳转的转交卡片，目标会话顶部显示可点击跳回的来源面包屑。
- [ ] 不允许向已归档或跨 Host Bot 发起转交，给出清晰中文错误提示。

---

### 2.3 P1 功能：多项目多会话隔离与父子关联视图

#### 源码现状与风险
- 新建派单时已打 `paseo-bots.asked-by`（发起 Bot）与 `paseo-bots.asked-in`（发起会话 ID）。
- **串台风险**：`server/tools/bots.ts` 的 `continueChat()` 仅校验了 `ASKED_BY_LABEL === caller.bot.id`，**未校验 `ASKED_IN_LABEL === caller.agentId`**，且续聊时会用 `HANDOFF_REQUEST_METADATA` 覆写 `requesterAgentId`。多项目并行时，若总管在项目 B 的会话里从记忆/历史搜到项目 A 的子会话 `chat_id` 并调用 `ask_bot(chat_id=...)`，会直接串台。
- **可见性不足**：侧边栏子会话平铺，用户与总管都缺乏按当前父会话聚合的派单视图。

#### 解决方案
1. **后端父子会话强隔离（`server/tools/bots.ts`）**：
   - `continueChat()` 增加强校验：若子会话存在 `ASKED_IN_LABEL` 且 `agent.labels[ASKED_IN_LABEL] !== caller.agentId`，**拒绝续聊**并报错提示：“该委派会话属于你的另一个对话，请勿跨会话续聊；请为当前任务省略 `chat_id` 新建委派。”
   - 兼容历史无 `ASKED_IN_LABEL` 的极早期子会话（若字段缺失，沿用原有 `ASKED_BY_LABEL` 校验）。
2. **给总管提供当前会话的派单清单工具 & `check_chat` 归属提示（`server/tools/bots.ts`）**：
   - 新增只读工具 `list_delegations`（可选参数 `include_archived?: boolean`，默认 `false`）：查询当前 Host 上 `labels[ASKED_BY_LABEL] === caller.bot.id && labels[ASKED_IN_LABEL] === caller.agentId` 的子会话（默认排除已归档），返回每个子会话的 `chat_id`、目标 Bot 名、标题、状态（running / permission / error / idle）与最近更新时间。
   - `check_chat` 返回结果中显式附带 `parent_chat_id`（若与当前会话不同则附加提示标注），防止总管误读跨项目子会话。
   - 在 `shared/bot.ts` 的 `botToolsPrompt` 中说明：需要续聊或查询本会话派出的任务时，优先调用 `list_delegations` 获取准确 `chat_id`，不要凭记忆或跨项目猜测。
3. **前端关联可视化（不做侧栏树形缩进，保持 320px 侧栏清爽）**：
   - **子会话顶部来源面包屑**（`client/ChatPane.tsx`）：区分展示 `委派自：技术总管 · <父会话标题>`（带 `ASKED_IN_LABEL`）与 `转交自：产品总管 · <源会话标题>`（带 `transferred-from-chat`），点击直接切换至源会话。
   - **总管会话「本会话关联任务」区**（`client/ChatPane.tsx` 或右侧面板 `BotPanel.tsx`）：当本会话有派出子会话时，渲染带状态汇总的折叠胶囊（如 `关联任务 3 · 1 运行中`，有 `permission` 或 `error` 时高亮提示并将异常/等待审批项置顶），展开列出所有子会话并支持一键直达。

#### 验收标准（AC-3）
- [ ] 总管在项目 A 派出前端子会话 `chat_A` 后，在项目 B 的会话里尝试 `ask_bot(bot="前端", chat_id="chat_A")` 时被后端明确拒绝，绝不串台或覆写路由。
- [ ] 总管在项目 A 调用 `list_delegations` 只返回项目 A 派出的子会话，不混入项目 B 的子会话。
- [ ] 子会话顶部展示可点击的父会话来源面包屑；父会话可查看本会话派出的全部子会话列表及状态并直达。

---

### 2.4 P1 功能：原生会话归档找回与一键真恢复（含 Fork 降级兜底）

#### 调研核实（推翻原 `Stream.tsx:716` 旧注释）
- 经核查本地 `@getpaseo/client@0.16.0`、最新 `0.18.2` 与 Paseo 服务端源码（`getpaseo/paseo#957`、`agent-prompt.ts`）：
  - 虽然没有名为 `unarchiveAgent` 的独立方法，但标准公共 SDK 的 **`paseo.agents.ref(id).reload()`**（底层 `refreshAgent(id)` → `refresh_agent_request`）**就是 Paseo 官方 App 已归档提示条「Unarchive」按钮的真实实现**，会自动清除 `archivedAt` 并触发 Provider 原生 `session.unarchive`，**无需本机 `LocalDaemonBridge` 且兼容远端 Host**。
  - 因此无需维护插件侧 `softArchivedChats` 与宿主归档两套割裂状态，可直接采用更简洁、与 Paseo 原生多端完全同步的**单级原生真归档 + `reload()` 真恢复**模型（并在 `reload()` 失败时无缝降级为「携带上下文继续新聊」）。

#### 解决方案
1. **归档与即时撤销（Undo Toast）**：
   - 会话菜单点击「归档」继续调用宿主 `agent.archive()`（同时自动取消置顶），操作成功后弹出 5 秒 Toast：**「已归档 — [撤销]」**；点击「撤销」立即调用 `paseo.agents.ref(id).reload()` 恢复。
2. **按 Bot 按需折叠找回「已归档」会话（零首屏性能损耗）**：
   - 在 `client/BotSidebar.tsx` 每个 Bot 的会话列表底部增加轻量的 **`已归档`** 折叠入口（为避免首屏对所有 Bot 全量拉取 `includeArchived: true` 拖慢加载，**默认仅在用户点击展开时按需拉取**，展开后显示数量 `已归档 (N)`）。
   - 只读点击查看已归档会话时，绝不改变活跃排序。
3. **一键真恢复（`reload()`）+ 失败兜底（「携带上下文继续新聊」）**：
   - 已归档会话的右键菜单与顶部 `ArchivedCallout` 提示条（`client/chat/Stream.tsx`，同步修正旧注释）：
     - **主操作按钮：「恢复会话（Unarchive）」** → 调用 `paseo.agents.ref(id).reload()`；成功后**主动触发一次该 Bot 会话列表的 refetch**（规避上游未关 Bug `getpaseo/paseo#7231` 导致的状态广播遗漏），使会话立即回到活跃列表并可继续对话。
     - **次操作 / 降级兜底按钮：「携带上下文继续新聊」** → 当底层 Provider session 已被清理、`reload()` 失败或用户想换模型续聊时，复用 v2 `server/session-model.ts` 上下文提取与 `FORKED_FROM_LABEL` 能力，在同 Bot 下新建活跃会话并带入原会话历史。
4. **研发前置验证门槛**：
   - Phase 3 动手前先在 Paseo Dev 客户端用 10 分钟实测 `paseo.agents.ref(id).reload()` 对本地常用 Provider（Claude / Codex / Pi）恢复稳定、历史完整且列表即时刷新；若遇特殊 Provider 兼容缺陷，自动在 UI 层引导点击「携带上下文继续新聊」。

#### 验收标准（AC-4）
- [ ] 对任意活跃会话点击「归档」，弹出带「撤销」按钮的 Toast，5 秒内点「撤销」可立即原地恢复。
- [ ] 在任意 Bot 下展开 `已归档` 折叠分组，可按需拉取并只读查看历史上所有宿主已归档会话（首屏未展开时不产生额外 `includeArchived` 请求）。
- [ ] 在已归档会话右键菜单或顶部 `ArchivedCallout` 点击「恢复会话」，调用 `reload()` 后该会话立即从 `已归档` 回到活跃列表，历史完整且可继续发送消息（且与 Paseo 原生侧栏状态一致）。
- [ ] 当 `reload()` 报错或用户主动选择时，点击「携带上下文继续新聊」可成功在同 Bot 下创建新活跃会话并带入原会话上下文。

---

## 3. 非功能与工程约束

1. **国际化（i18n）**：所有新增 UI 文案、Tooltip、Toast、卡片按钮与错误提示均需通过 `shared/i18n.ts` / `useI18n()` 提供完整中英文支持。
2. **向后兼容**：`BotListUiSchema` 新增字段必须带 `.default(...)`，不影响既有用户配置读取与 Bot/团队导出导入。
3. **测试与隔离红线**：
   - 必须补充单元测试覆盖：通知 `requesterId` 串行加锁 + Supersede + 同步核销与晚到拦截 + 排序合并、跨父会话 `continueChat` 隔离、`chatTransferRpc` 权限与目标会话校验、`reload()` 恢复与列表 refetch 兜底。
   - **禁止触碰用户正在使用的 Paseo 正式环境**；所有安装、热重载、界面与端到端联调必须在独立 **Paseo Dev** 客户端实例中进行。

---

## 4. 建议实施顺序（供研发组参考）

1. **Phase 1（P0 止血）**：模块 2.1（延迟/乱序回执根治）+ 模块 2.3 后端部分（`continueChat` 父子隔离 + `list_delegations` + `check_chat` 附带 `parent_chat_id`）。
2. **Phase 2（P0 核心协作）**：模块 2.2（`chatTransferRpc` + `propose_transfer` 一键转交卡片 + Composer `@成员` 转交芯片与最近 8 轮上下文 + 来源面包屑）。
3. **Phase 3（P1 视图与原生归档恢复）**：模块 2.3 UI 关联任务区 + 模块 2.4（先在 Paseo Dev 实测 `reload()` 恢复，再落地按需 `已归档` 折叠分组、Undo Toast、`reload()` 真恢复 + Fork 降级兜底）。
4. **Phase 4（全量验证）**：`tsc --noEmit`、全量单测、独立 Paseo Dev 客户端实机验收。
