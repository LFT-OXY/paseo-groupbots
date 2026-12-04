# PRD：paseo-groupbots v6.0 单入口全自动编排（Auto-Orchestration）协作群升级

- **项目路径**：`/Users/oxy/Documents/code/My/paseo-groupbots`
- **基线版本**：`c5257da`（v5.3）
- **文档状态**：已确认方向，待研发落地与 QA 验收
- **适用范围**：协作群编排核心（`server/group-orchestrator.ts`、`server/chats.ts`、`server/tools/group.ts`）、共享契约与数据模型（`shared/group-room.ts`、`shared/bot.ts`、`shared/i18n.ts`）、群聊前端状态条与配置（`client/group/GroupChatPane.tsx`、`client/group/GroupDialogs.tsx`、`client/group/GroupRightDrawer.tsx`）

---

## 1. 背景、痛点与目标

### 1.1 真实痛点（已证实）
在 v5.x 协作群的真实多组研发流程中，用户期望「**只和主控一个人聊，由主控与各组负责人自动拆解、自动派发、自动汇总结论并跑通闭环**」，但当前系统存在 5 个底层编排硬伤，迫使用户反复充当「人肉 `@` 传话筒」：
1. **回执错投（主元凶）**：`server/group-orchestrator.ts:1007-1011` 将所有完成的工作线程硬编码回流给 `s.room.primaryBotId`（如产品总管），无视实际派发方 `t.requesterBotId`（如技术总管），导致技术总管派出去的前端/后端完工后唤醒了产品总管，产品总管再要求用户手动 `@技术总管` 接棒。
2. **嵌套派发断链**：`shared/group-room.ts:116` 的 `GroupThreadSchema` 缺少父线程归属（`parentThreadId`）与批次汇聚标识（`batchId`）；线程 A（如技术总管）派发子线程 B/C（后端/前端）后即进入 `finished`，B/C 结束时无法自动唤醒/续跑父线程 A。
3. **群内 Bot 盲飞 + 提示词诱导停摆**：`server/chats.ts:11-16, 43-45` 仅给 `role === "main"` 追加了 4 行极简提示，既未注入「本群成员花名册（名称、分组、职责、主控）」，又在 `server/group-orchestrator.ts:1010` 写死回流指令 `请汇总：...`，直接诱导 Bot 汇报后就把接力棒甩回给用户。
4. **并行线程碎片化打断**：`server/group-orchestrator.ts:1005-1012` 每个子线程完成即独立触发一次回流，导致并行派发「后端 + 前端」时主群反复插播「后端完了、等前端」的噪音。
5. **熔断计数误杀正常流水线**：`shared/group-room.ts:11` 默认 `DEFAULT_GROUP_LOOP_CAP = 3` 且 `server/group-orchestrator.ts:735-742` 将每一次并行派发都计为 `depth++`，导致最常规的「产品 → 技术总管 → (后端+前端) → QA」在第 4 次派发必然熔断停摆。

### 1.2 本期目标
打造**单入口全自动编排协作群**：
- **谁派的活，结果精准回到谁手里**（支持主线发起与多级嵌套线程续跑）；
- **同批次并行任务自动汇聚（Batch Barrier）**，等本批全部完成后一次性打包唤醒发起者推进下一环；
- **同群零手动 `@` 传话**：全群成员动态知晓本群花名册，遵循自主编排协议直接调用 `group_delegate` 接力；
- **区分并行广度与串行深度**的合理熔断机制 + 顶部随时可接管的暂停/恢复控制；
- **双档自治模式**：默认「节点确认后全自动（`milestone_auto`）」，支持一键切换「全自动跑到底（`full_auto`）」。

### 1.3 本次不做（Non-Goals）
- 不改造 1v1 私聊 `ask_bot` / `HandoffNotifications` 的既有链路；
- 不新增跨宿主（Remote Host）群成员支持；
- 不自动跳过 Paseo 原生危险权限审批（`pendingPermissions` 仍必须由用户显式批准）；
- 不做多群之间的跨群自动编排。

---

## 2. 需求详述与技术规格

### 2.1 精准回流与多级树状续跑（P0）

- **数据模型扩展（`shared/group-room.ts`）**：
  在 `GroupThreadSchema` 中新增可选兼容字段（旧数据自动默认 `null`）：
  - `requesterAgentId: z.string().min(1).nullable().default(null)`：记录发起该线程时的精确 Agent ID（主线 Agent 或父线程 Agent）。
  - `parentThreadId: z.string().min(1).max(120).nullable().default(null)`：若由某个工作线程发起，记录父线程 ID；主线发起为 `null`。
  - `batchId: z.string().min(1).max(120).nullable().default(null)`：同发起者在同一回合/批次内并行派发的分组 ID，用于并行汇聚。
  - `relayRound: z.number().int().nonnegative().default(0)`：该线程所属的串行接力轮次（见 2.4）。

- **回流路由规则（`server/group-orchestrator.ts`）**：
  1. **线程发起的子线程（`parentThreadId !== null`）**：
     - 当该批次所有子线程结束时，**不再回流给 `primaryBotId`**，而是回流给 `parentThreadId` 对应的父线程（调用父线程 `ref.send(callbackPrompt, { activeTurnBehavior: "steer" })` 续跑）。
     - 续跑前将父线程状态从 `finished`（若其前序回合已结束）重新置为 `running`、`endedAt = null`、递增 `steerGeneration` 并更新 `state.threadInputs[parent.id]`，保证父线程完成后能继续正常触发它的上级回流（例如：`前端+后端` → 续跑 `技术总管` 线程 → `技术总管` 派发 `审查与测试员` 子线程 → 续跑 `技术总管` 线程 → `技术总管` 给出最终交付结论 → 回流给 `产品总管` 主线）。
     - **兜底保护**：若父线程已被用户主动 `canceled`、所属 `chainId` 已过期、群已归档或已暂停自动接力，则不唤醒父线程；若父线程底层 Agent 意外不可用（`refresh()` 为空或已归档），则降级回流给 `requesterBotId` 的主线会话并附带降级说明。
  2. **主线发起的线程（`parentThreadId === null`）**：
     - 精准回流给 `t.requesterBotId` 的主线会话（若 `requesterBotId` 已离群或为 `null`，再兜底回流给 `s.room.primaryBotId`）。
     - 仅当目标成员仍在群内、未处于 `archivedAt`、所属 `chainId` 与当前一致、且未触发暂停/熔断时入队。
  3. **多级嵌套深度上限**：
     - 为防止异常无限递归，限制线程树嵌套深度上限（如 `MAX_THREAD_TREE_DEPTH = 4`，足够覆盖 `主线 → 组长 → 专员 → 辅助核查`），超限时 `group_delegate` 返回明确错误引导当前线程直接收敛汇报。

- **验收标准（AC）**：
  - [ ] 场景 A（主控直派跨组闭环）：主控（产品总管）在主线调用 `group_delegate` 派发 `技术总管` → `技术总管` 在线程内派发 `后端工程师` 与 `前端工程师` → 二者完工后自动唤醒 `技术总管` 线程（**不唤醒产品总管**）→ `技术总管` 继续派发 `审查与测试员` → 验收完成后再次唤醒 `技术总管` → `技术总管` 输出最终验收结论后，自动回流唤醒主线 `产品总管` 向用户交付。
  - [ ] 场景 B（非主控被 `@` 后派发）：用户直接 `@技术总管` 派任务 → `技术总管` 主线派发子线程 → 子线程完成后回流给 `技术总管` 主线，**不会错发给产品总管**。
  - [ ] 场景 C（用户中途停止父线程）：若用户手动停止了父线程，其尚未结束的子线程完成后不会复活已取消的父线程。

---

### 2.2 并行汇聚（Batch Barrier）（P0）

- **产品规则（已确认）**：
  - 同一发起者（同一 `requesterAgentId`）在同一次回合内连续调用多次 `group_delegate`（例如同时派发后端、前端）时，自动归入同一 `batchId`。
  - **主群静默策略**：单个子线程完成后，主群折叠卡（`thread_card`）与右侧 Threads 面板**实时刷新为已完成/失败状态**，但**不产生新的主群 Bot 气泡、不唤醒发起者**。
  - **全部汇聚后单次唤醒**：仅当该 `batchId` 下所有同 `chainId` 线程均到达终态（`finished` / `error` / `canceled`，且至少有 1 条非 `canceled`）时，编排器将本批次所有线程的标题、执行者、状态与 `summaryReply` / `error` 打包为一份结构化回执，**一次性唤醒发起者**推进下一步。
  - **异常处理**：
    - 若批次中部分线程 `error`、其他线程仍在 `running`，继续等待同批其他线程结束后一并打包回流（在打包回执中醒目标注失败项与错误信息，由发起者决定重试或修复）；
    - 若某线程触发了 Paseo 权限审批（`status === "permission"`），不视为终态，正常触发 `needsYou = true (reason: "permission")` 提示用户审批，用户批准并跑完后再参与汇聚；
    - 保留 `group_delegate` 可选参数 `wait_for_batch?: boolean`（默认 `true`），以便极少数需要独立即时回调的场景可显式关闭汇聚。
  - **批次归属判定（工程约束）**：
    - `batchId` 应绑定到发起者当前的执行回合（例如基于 `requesterAgentId + 当前 turnId 或当前运行代次` 生成稳定键；或同一 `requesterAgentId` 在「尚无回流触发的同一连续派发窗口」内复用同一活跃 `batchId`，一旦该批次汇聚完成并唤醒发起者，下次派发开启新 `batchId`），避免并发竞态导致漏唤醒或重复唤醒。
    - 必须加持久化去重标记（如 `state.dispatchedBatches`），确保重启恢复或并发完成事件不会把同一批次重复回流两次。

- **验收标准（AC）**：
  - [ ] 发起者在同一回合并行派发 2~3 个子线程，第 1 个子线程完成时：主群折叠卡立即更新为 `finished`，右侧 Threads 同步更新，但发起者**不被提前唤醒**，主群不出现「A 完了、等 B」的碎片消息。
  - [ ] 最后一个子线程完成后，发起者**仅被唤醒一次**，且收到的回执包含本批次全部子线程的完整摘要与状态。
  - [ ] 即使两个子线程在毫秒级同时完成，去重锁保证发起者只收到一次汇聚回执，不重复派发。

---

### 2.3 动态注入「本群花名册」与自主编排协议（P0）

- **现状缺口**：
  - `server/chats.ts` 中仅有 4 行 `GROUP_MAIN_DELEGATION_PROMPT` 且只对 `role === "main"` 生效，线程成员完全看不到群成员列表与编排纪律。
- **需求规格**：
  1. **动态群花名册注入**：
     - 无论是群主线（`main`）还是工作线程（`thread`），在首次创建及后续 `enqueue` / 续跑时，向 Bot 注入精简、实时的**当前群上下文块**：
       - 当前群名、当前自治模式（`milestone_auto` / `full_auto`）、当前主控人名称；
       - 本群在席/休眠成员列表：`名称（所属分组）— 职责简介（来自 bot.blurb 或截断说明）`（标注谁是自己、谁是主控）。
     - 成员增删或主控切换后，下一次消息/派发自动带入最新花名册（不依赖重建 Agent）。
  2. **自主编排协议（Prompt 升级）**：
     - **严禁人肉传话**：明确指示「若下一步应由本群其他成员（含其他组的负责人，如技术总管）承接，**必须直接调用 `group_delegate` 派发**，严禁在回复中要求用户手动 `@某某` 或复制指令去触发同群成员，也不要对同群成员调用 `propose_transfer`」。
     - **组长分工纪律（Chief of Staff 专项）**：明确指示「若你是团队负责人（Chief of Staff），且本群花名册中存在对口专员（如后端/前端/设计/调研/QA），在主线或工作线程接到多模块、跨端或需独立审查的任务时，**应优先定好契约并并行 `group_delegate` 给同群对口专员执行**（编排器会自动等本批全部完成后续跑你的线程供你集成联调与验收），不要无故一人包办全部编码实现」。
     - **按自治模式执行**：
       - 在 `milestone_auto`（默认：节点确认后全自动）下：需求澄清/PRD 定稿等**跨阶段拍板节点**，使用清晰结论或 `show_card` 确认卡片请用户一键批准；一旦用户确认进入执行阶段，后续「研发拆解 → 前后端实现 → 联调 → Review/QA → 回归修复」全链路自主接力直到最终验收交付，不再中途停下让用户 `@` 任何人。
       - 在 `full_auto`（全自动跑到底）下：用户下达目标后，除非遇到阻塞性歧义、危险权限审批或最终交付，全程自主跨组推进到底。
  3. **线程回流指令升级（`server/group-orchestrator.ts`）**：
     - 将写死的 `工作线程「...」已 finished，请汇总：` 升级为行动导向指令：
       - 回流至父线程或主线时明确提示：「以下并行/委派工作线程已全部结束，请审阅交付结果并**直接推进下一环节**（若需同群成员继续联调、修复或 QA 验收，请直接调用 `group_delegate` 派发，不要让用户手动 `@`）；仅当整个任务已完全闭环交付或遇到需用户拍板的阻塞项时，再向用户做最终汇报。」

- **验收标准（AC）**：
  - [ ] 群内主线与工作线程的系统上下文/增量上下文中均包含实时准确的本群成员花名册与自治模式说明。
  - [ ] 在群内新增或移除成员后，后续派发与唤醒能立刻感知到最新成员列表。
  - [ ] 子线程完工回流后，发起者（如技术总管）收到行动导向回执并自主调用 `group_delegate` 派发下一环节（如 QA），不再输出「请 `@某某` 接棒」。

---

### 2.4 分层熔断机制与人工接管控制（P0）

- **重构 `RelayChain` 计数（`shared/group-room.ts` & `server/group-orchestrator.ts`）**：
  - **并行不重复计数**：同一 `batchId` 下的 N 个并行派发只消耗 **1 轮** `depth`（不再每派 1 人就 `+1`）。
  - **合理提高默认上限**：
    - `DEFAULT_GROUP_LOOP_CAP` 从 `3` 提升至 **`8`**；
    - `MAX_GROUP_LOOP_CAP` 从 `10` 提升至 **`20`**；
    - 兼容已有用户配置：若历史配置中 `ui.groupLoopCap` 未显式设置，自动生效新默认值 `8`；若用户曾手动设为具体数值则尊重用户值（设置页允许调至最高 `20`）。
  - **新增「自动接力暂停 / 恢复」控制**：
    - `GroupRoomSchema` 新增 `autoRelayPaused: z.boolean().default(false)`。
    - 新增或复用 `groupUpdateRoomRpc` 支持切换 `autoRelayPaused`。
    - 当群内有活跃工作线程或正在自动接力时，群聊顶部状态条展示轻量胶囊（如「自动协作中 · 第 2/8 轮 · 2 个线程运行中」），并提供一键「**暂停接力**」按钮：
      - 点击「暂停接力」后：`autoRelayPaused = true`，正在运行的线程可自然跑完（不粗暴杀进程），但**不再自动触发下一轮回流唤醒**，等待用户查看结果并手动发言或点「恢复接力」；
      - 用户在群内发送新消息时，若此前处于暂停态，自动解除暂停并开启新 `relayChain`。

- **验收标准（AC）**：
  - [ ] 单回合内并行派发 3 个成员（如后端、前端、设计师）仅增加 `relayChain.depth` 1 次，不会因并行广度触发熔断。
  - [ ] 完整跑完「产品 → 技术总管 → (后端+前端) → QA → 修复 → 复测 → 交付」（共 5~6 轮串行接力）全程顺畅不触发默认熔断。
  - [ ] 点击顶部「暂停接力」后，后续线程完工不再自动唤醒下一轮；点击「恢复接力」或用户发送新消息后恢复自动流转。

---

### 2.5 群级「自治模式」开关（P1）

- **数据模型与契约（`shared/group-room.ts`）**：
  - 新增 `GroupAutonomyModeSchema = z.enum(["milestone_auto", "full_auto"])`：
    - `milestone_auto`（默认）：**节点确认后全自动**——方案/PRD 拍板后全自动完成研发与验收闭环；
    - `full_auto`：**全自动跑到底**——下达目标后跨组全自动执行直到最终交付。
  - `GroupRoomSchema` 新增 `autonomyMode: GroupAutonomyModeSchema.default("milestone_auto")`。
  - `groupCreateRoomRpc` 与 `groupUpdateRoomRpc` 均支持读写 `autonomyMode`。
- **UI 交互（`client/group/`）**：
  - **新建协作群弹窗（`GroupDialogs.tsx`）**：提供轻量分段选择器（默认选中「节点确认后全自动」，可选「全自动跑到底」），附一行极简说明。
  - **群顶栏 / 右侧群成员抽屉顶部（`GroupChatPane.tsx` / `GroupRightDrawer.tsx`）**：展示当前自治模式微胶囊（如「节点后全自动」/「全自动」），点击可一键切换并写入系统提示消息（如 `协作模式已切换为「全自动跑到底」`）。
  - 遵循 Paseo 语义主题 Token，深浅主题一致，不引入额外视觉噪音。

- **验收标准（AC）**：
  - [ ] 新建协作群默认 `autonomyMode = "milestone_auto"`，创建时及创建后均可一键切换为 `full_auto` 并持久化落盘。
  - [ ] 已有历史协作群无 `autonomyMode` 字段时，自动平滑回退为 `milestone_auto`，不报错、不丢失历史数据。

---

## 3. 关键边界场景与容错要求

1. **旧快照兼容**：已有 `group-rooms/<roomId>/room.json` 缺少 `autonomyMode`、`autoRelayPaused`、`parentThreadId`、`batchId`、`requesterAgentId` 等新字段时，Zod schema 通过 `.default(...)` 无缝升级，不破坏存量群聊。
2. **进程重启 / 恢复一致**：`state.dispatchedBatches` 与 `thread.batchId`、`parentThreadId` 随快照持久化，服务重启后 `recover()` 不会重复唤醒已完成批次，也不会遗漏最后一个完工线程的汇聚回调。
3. **父线程被删除/群被删除/归档**：删群或归档时一并中止并归档所有嵌套子线程（沿用 v5.3 的物理删除与防复活锁机制）。
4. **单线程失败不卡死批次**：批次中某线程 `failed` 视为该线程已到终态，不阻塞同批次其他线程的汇聚；若整批全部失败，仍打包错误原因回流给发起者以便重试或汇报，绝不静默丢弃。
5. **模型切换与换主控兼容**：切换群主控人（`primaryBotId`）不影响正在运行中的子线程精准回流给各自的 `requesterBotId` / `parentThreadId`。

---

## 4. 验证与测试要求（红线）

1. **测试环境红线**：所有实机联调与浏览器验收**必须在隔离的 Paseo Dev 环境中执行**，严禁触碰 `~/.paseo` 正式环境或影响正在运行的正式 Paseo 客户端。
2. **自动化单测覆盖**（`npm run typecheck` + `npm test` 全部通过）：
   - 精准回流单测：验证主线非主控派发回流给 `requesterBotId`（不误发 `primaryBotId`）；
   - 多级嵌套续跑单测：验证 `主线 → 父线程 → 子线程(并行) → 续跑父线程 → 回流主线` 完整状态机与去重；
   - 并行汇聚单测：验证同 `batchId` 多个线程先后/并发完成时仅触发一次打包回流、且部分失败/权限审批边界正确；
   - 熔断计数单测：验证并行派发 3 个线程仅计 1 轮 `depth`、默认上限 8、嵌套深度超限拒绝、`autoRelayPaused` 拦截回流；
   - 花名册与模式注入单测：验证主线与线程 Prompt 均包含最新群成员名单与自治模式指引。
3. **Paseo Dev 端到端实测**：
   - 在 Paseo Dev 中新建包含「产品 + 技术 + 研发/测试」成员的协作群，实测主控派发跨组多级任务，确认全程无需用户手动 `@`，折叠卡静默刷新、并行汇聚后单次唤醒、自治模式切换与暂停/恢复均正常工作，深浅双主题 UI 无异常。

---

## 5. 交接信息

`目标：落地 paseo-groupbots v6.0 单入口全自动编排协作群（精准回流 + 多级树状续跑 + 并行汇聚 + 群花名册与自主协议 + 分层熔断与自治模式开关）｜项目路径与文档：/Users/oxy/Documents/code/My/paseo-groupbots/docs/PRD-paseo-groupbots-v6.md｜验收条件：typecheck 与全量单测（含新增 5 类编排专项单测）通过 + 隔离 Paseo Dev 端到端实测零手动 @ 跑通跨组嵌套闭环 + 独立 Code Review 与 QA 验收通过｜当前证据：已基于 commit c5257da 源码逐行定位 5 项根因并经用户确认两项产品决策｜未决项：无｜下一负责人：全栈研发组 · 技术总管`
