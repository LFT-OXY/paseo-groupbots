# `paseo-groupbots` v3 技术与竞品调研报告

- **调研日期**：2026-12-03
- **调研对象**：`/Users/oxy/Documents/code/My/paseo-groupbots`（对照 `docs/PRD-paseo-groupbots-v3.md`）
- **核心范围**：① Paseo / `@getpaseo/client` / `paseo-bots` 上游技术核查；② 跨会话 `@` 转交、父子任务视图与会话归档的竞品交互借鉴；③ 对 v3 PRD 的定向修订建议。

---

## 核心结论摘要

1. **重大技术发现（直接影响 PRD §2.4 归档架构）**：
   - 本地 `node_modules/@getpaseo/client`（v0.16.0）与 npm 最新版（v0.18.2）**均无**名为 `unarchiveAgent` 的独立方法，协议层也无 `unarchive_agent_request`。
   - **但是，Paseo 宿主真正的单会话取消归档能力早已通过标准公共 SDK 暴露**：`paseo.agents.ref(id).reload()`（底层调用 `daemonClient.refreshAgent(id)` → 发送 `refresh_agent_request`）就是 Paseo 官方 App 已归档提示条中「Unarchive」按钮的真实实现。服务端收到后会执行 `unarchiveAgentState` + Provider 原生 `session.unarchive` Hook 并恢复会话。
   - 这意味着 **无需走 `LocalDaemonBridge`、且支持远端 Host**，插件就能直接对宿主已归档会话执行**真·取消归档**；而原 PRD 设计的「携带上下文继续新聊（Fork）」则从“唯一绕行方案”升级为“恢复失败或换模型时的最佳兜底”。产品总管可借此决定：是将 §2.4 **简化为单级原生归档 + 真恢复**，还是保留两级归档并增强宿主归档找回体验（详见 §3.4 方案对比）。
2. **上游 `oliexe/paseo-bots` 动态**：
   - npm 最新版仍为 `0.3.1`（与当前仓库基线一致）；`main` 仅合入了 2 个侧栏 UI 修复（`#20` 保持滚动位置、`#22` 浏览会话不改变活跃排序）。
   - 上游**尚未修复** `handoff-notifications.ts` 延迟/乱序/重复唤醒问题，也**无** `@` 提及、跨团队转交、父子关联视图或会话取消归档的 PR/Issue。v3 规划无上游冲突。
3. **竞品交互核心共识（反哺 PRD §2.2 / §2.3 / §2.4）**：
   - **`@成员` 转交**：上下文应**默认关闭完整历史或仅附精简摘要/最近 N 轮（可勾选展开）**，避免将长对话无脑塞入新总管上下文窗；发送后默认**停留在原会话 + 带「立即查看」按钮的 Toast**（Slack / Linear / Raycast 共识），仅在显式点击「确认转交并打开」时立即跳转。
   - **父子会话展示**：多项目并行时，**「子会话顶部来源面包屑 + 父会话可折叠关联任务区」明显优于「侧栏树形缩进」**（Linear / Cursor / OpenClaw 实践），能避免侧栏横向挤压与频繁跳动。
   - **归档入口与找回**：在每个 Bot 下按需展示折叠区 `已归档 (N)`（无归档时隐藏）最贴合多 Bot 场景；同时必须注意 `reload()` 后的列表刷新兜底（规避上游 `getpaseo/paseo#7231` 状态广播遗漏）。

---

## 1. Paseo / `@getpaseo/client` / `paseo-bots` 上游技术核查

### 1.1 核心问题 A：`DaemonClient` 与公共 SDK 是否支持真正的宿主取消归档？

#### 核查结论
- **没有名为 `unarchiveAgent` 的独立 API**（无论本地 `0.16.0` 还是 npm 最新 `0.18.2`）。
- **但公共 SDK 已直接提供等价的真·取消归档入口：`paseo.agents.ref(agentId).reload()`**（对应 `daemonClient.refreshAgent(agentId)` → `refresh_agent_request`）。

#### 一手代码与官方文档证据链

| 层级 | 来源（文件/仓库） | 核实事实 |
| --- | --- | --- |
| 本地 `@getpaseo/client@0.16.0` | `node_modules/@getpaseo/client/dist/index.d.ts:363-365`<br>`node_modules/@getpaseo/client/dist/index.js:463-468` | `PaseoAgentHandle` 直接暴露 `reload(options?)`，内部先调 `daemonClient.refreshAgent(id, options?.requestId)`，再 `fetchAgent({ agentId: id })` 更新本地 `current` 快照。 |
| 本地 `DaemonClient`（0.16.0） | `node_modules/@getpaseo/client/dist/daemon-client.d.ts:999,1034,1037`<br>`node_modules/@getpaseo/client/dist/daemon-client.js:2440-2446` | 仅有 `archiveAgent(agentId)`、`undoWorkspaceArchive(workspaceId)`（仅限 Workspace 级撤销）和 `refreshAgent(agentId)`（发送 `type: "refresh_agent_request"`），无 `unarchiveAgent`。 |
| 本地 `@getpaseo/protocol@0.16.0` | `node_modules/@getpaseo/protocol/dist/messages.js:800,931,1653` | 协议消息有 `archive_agent_request`、`workspace.archive.undo.request`、`refresh_agent_request`，无 `unarchive_agent_request`。 |
| 本地 `@getpaseo/plugin@0.16.0` | `node_modules/@getpaseo/plugin/dist/server/provider.d.ts:4,267` | 出现的 `"session.unarchive"` 是 **Provider 底层能力枚举**（供 Daemon 唤醒 Codex/Claude/Pi 原生 session 使用），不是插件客户端 API。 |
| 上游最新版 `@getpaseo/client@0.18.2` & `@getpaseo/plugin@0.18.2` | `npm pack` 拆包核查 `daemon-client-core.d.ts:1029,1067`、`index.d.ts:363` | 同样无 `unarchiveAgent`，保持 `archiveAgent` + `refreshAgent` / `handle.reload()` 设计。 |
| Paseo 上游仓库说明与服务端源码 | `getpaseo/paseo` Issue `#957`（2026-07-18/27 维护者复核）<br>`docs/agent-lifecycle.md`<br>`packages/server/src/server/agent/agent-prompt.ts:300-310,508-531` | 1. 官方确认：Paseo App 已归档提示条中的 **"Unarchive" 按钮底层调用的就是 `refresh_agent_request`**（对应 CLI `paseo agent reload <id>`）。<br>2. 服务端处理 `refresh_agent_request` / `send_agent_message` 时，会自动执行 `unarchiveAgentState()`（清除 `archivedAt`）+ Provider 原生 `session.unarchive` Hook（如 Codex `thread/unarchive`）+ 恢复会话运行时；若加载失败则安全回滚 `archivedAt`。 |

#### 工程注意事项与已知上游风险
1. **无需走 `LocalDaemonBridge`**：`paseo.agents.ref(id).reload()` 是标准 `@getpaseo/client` 公共句柄方法，**本地与远端 Host 均可直接调用**，不受 v2 `connection.ts` 本机桥接限制。
2. **注意上游 Bug `getpaseo/paseo#7231`（截至 2026-12-03 仍为 Open）**：
   - 该 Issue 指出：当通过纯 `unarchiveSnapshot` 取消归档一个已 `closed` 的 Agent 而未同步广播 stored state 时，UI 列表行可能仍显示为 archived，直到下次全量同步或重启。
   - 虽然 `reload()` 会同步 `refreshAgent`（重新加载 runtime）并紧接着 `fetchAgent`，仍建议在客户端 `reload()` 成功后**主动触发一次该 Bot 会话列表的 refetch / 状态同步**，并在 Paseo Dev 中实测验证归档行立即回到活跃列表。
3. **Provider 原生会话损坏/丢失时的兜底**：若用户手动清理了底层 CLI session 文件或原 Provider 不可用，`reload()` 可能失败；此时保留 v3 PRD 原设计的「携带上下文继续新聊（Fork）」作为降级动作非常稳妥。
4. **注意 `client/chat/Stream.tsx:715-719` 的旧注释**：原上游 `paseo-bots` 注释写着 `"the plugin API can't unarchive an agent"`，这是上游作者未注意到 `handle.reload()`（`refresh_agent_request`）语义导致的误判，我们在 v3 中可以修正。

---

### 1.2 核心问题 B：上游 `oliexe/paseo-bots` 近期进展核查

通过 GitHub API 与 npm 核查 `oliexe/paseo-bots`（截至 2026-12-03）：

- **npm 最新版本**：`0.3.1`（发布于 2026-11-16，`ae40671`），与当前项目 `package.json` 版本一致。
- **0.3.1 之后 `main` 仅合入 2 个 PR**（2026-11-25）：
  - `#20`（`f20836b`）：`fix: preserve sidebar position across chat navigation`（切换会话时保持侧边栏滚动位置）。
  - `#22`（`90a9cd2`）：`fix: distinguish chat activity from viewing metadata`（修复仅打开查看会话就将其顶到活跃排序最前的问题）。
- **开放 Issues / PRs 盘点**：
  - 涉及 `handoff-notifications` 延迟/乱序/重复唤醒：**无**。
  - 涉及 `@` 提及转发、跨团队交接、父子会话关联视图、会话归档恢复：**无**。
  - 仅有的其他开放项：`#16`（打开会话后绿点不消）、`#17`（桌面通知）、`#23/#24`（OMP 桥接工具名识别）、`#25/#26`（可选关闭 `MEMORY.md` 注入）、`#27`（多 Bot 切换历史加载慢）、`#28`（Windows 同名重建 Bot 提案失败）。
- **结论**：v3 PRD 的四项核心需求完全属于上游空白区域，可放心独立设计与落地；顺便一提，上游 `#22`（查看会话不触发活跃排序跳动）与我们在 v3 引入“查看已归档会话 / 跳回源会话”高度相关，实施时注意只读查看不要误触活跃排序。

---

## 2. 竞品交互细节借鉴

精选 4 组代表性产品（**Slack + Linear**、**Cursor**、**LobeChat / LobeHub**、**Raycast AI & OpenClaw**），聚焦 v3 PRD 的三个具体交互决策点：

### 2.1 `@成员` 跨会话/跨 Agent 转交：上下文策略 & 发送后跳转

| 产品 | 触发与输入形态 | 上下文默认携带策略 | 发送后行为 | 可借鉴之处 |
| --- | --- | --- | --- | --- |
| **Slack（Forward Message）** | 消息菜单「转发」或弹窗选目标频道/成员，带附言框 | 仅转发**选中的单条消息 + 源频道回链**，绝不把整条频道历史一股脑贴过去 | **停留在原频道**，顶部/底部弹出简短提示（含直达链接），不强制打断当前阅读流 | 跨频道/跨组交接默认应“精准载荷 + 源链接”，发送后优先停留原会话给 Toast 直达 |
| **Raycast AI（AI Extensions `@mention`）** | 输入框键入 `@` 弹出分组菜单，选中后变成**行内芯片（Inline Pill）** | 仅在当前指令中传递用户所选上下文/显式附带项，用户一眼可见当前激活了哪个目标 | 留在当前窗口执行；需要跨视图操作时给明确动作入口 | `@` 选中后用**芯片态**（可退格删除）比纯文本 `@技术总管` 更防误触、也更清楚当前消息是“发给当前 Bot”还是“转交” |
| **LobeHub Handoff Skill & OpenClaw Multi-Agent** | 通过 `handoff` 指令/工具把会话交给新 Agent | **强烈偏向“结构化交接摘要”（背景、关键决策、未决项、文件路径）**，或渐进压缩（progressive compaction），而非原始全量对话灌入 | 生成独立新会话或后台子任务，保留回链 | 对 LLM 而言，**精简摘要 > 最近 N 轮 > 全量历史**；无脑默认附带全量历史既耗 Token 又容易把源团队内部讨论噪音带偏目标总管 |

#### 对 `paseo-groupbots` v3 的交互建议
1. **区分两条路径的默认上下文策略**：
   - **`propose_transfer`（Bot 主动提案卡片）**：PRD 当前默认 `include_context: false`（因为 Bot 已写好结构化 `summary` + 文件路径）——**完全正确，建议保持**。
   - **输入框 `@成员` 直接转发**：用户往往只打一句简短指令（如 `@技术总管 按刚才定好的 PRD 开始做`），此时确实需要带上下文。但建议不要默认灌入 200 条完整历史，而是**默认附带「最近 N 轮（如最近 6–10 轮）或精简尾部」+ 明确标注条数/轮数的可勾选开关**（例如输入框上方转交栏显示：`转交给 技术总管 · [✓ 附带最近 8 轮上下文] · [新开会话 ▾]`），让用户有预期、也能一键关闭。
2. **发送后停留 vs 自动跳转**：
   - **输入框 `@成员` 发送后**：建议**默认停留在原会话 + 弹出带「立即查看」按钮的 Toast（5–8s）**，同时源会话时间线立即插入 `TransferCard`。原因：用户在产品总管处可能紧接着还要派设计/归档当前会话，强行跳走会打断心流；想看时点 Toast 或卡片一秒直达。
   - **`TransferProposalCard` 确认卡片**：保留 PRD 已有的双按钮设计（主按钮「确认转交并打开」、次按钮「后台转交」），兼顾“立刻跟进”和“后台派单”两种意图。

---

### 2.2 多项目并行：父子会话 / 委派任务的关系展示

| 产品 | 关系展示模式 | 优点 | 缺点 / 边界 |
| --- | --- | --- | --- |
| **Linear（Parent & Sub-issues）** | 1. 子任务详情页顶部显示**父级面包屑（Parent Breadcrumb）**一键回跳；<br>2. 父任务详情页内嵌**可折叠子任务列表**（带状态图标、负责人、进度计数，可隐藏已完成项）；<br>3. 列表视图默认支持筛选/折叠，不强行用深层树形挤占导航栏 | 信息密度高、层级清晰、侧边栏永远保持清爽 | 需在父任务页面内有一个不抢主内容区的轻量入口 |
| **Cursor（Agents Window / Subagents）** | 主 Agent 派出的 Subagent 归拢在对应 Agent 的任务流/详情区，避免每个临时探索子任务都污染顶层会话列表 | 多任务并行时不会让主侧栏爆炸 | 若完全隐藏在主对话里，用户有时难快速切到某子 Agent 看实时日志 |
| **OpenClaw（PR #122941）** | 子 Agent 详情在侧边抽屉/面板中打开，主会话区与子任务详情分栏联动 | 兼顾主会话上下文与子任务追踪 | 屏幕较窄时需要折叠 |

#### 对 `paseo-groupbots` v3 的交互建议
- **坚定采用 PRD 现有的「顶部来源面包屑 + 父会话可折叠关联任务区」方案，拒绝「侧栏树形缩进」**：
  - `paseo-groupbots` 侧边栏默认宽度仅 `320px`（`shared/bot.ts:245`），已有「团队 Tab → Bot 分组 → 会话列表」两级缩进，再加父子第三级树形缩进会导致标题严重截断，且子会话属于**另一个 Bot**（跨 Bot 归属），强行做侧栏树形会破坏「按 Bot 归类会话」的心智模型。
- **两处高价值微调**：
  1. **关联任务区增加“进行中”优先排序与状态汇总徽标**：例如 `关联任务 3 · 1 进行中`（有 `running` / `permission` 时高亮状态点，全部 `idle` 时呈中性灰），一眼知道有没有子成员卡在权限审批或报错上。
  2. **兼容两种来源的面包屑文案区分**：`委派自：技术总管 · <标题>`（带 `ASKED_IN_LABEL`）与 `转交自：产品总管 · <标题>`（带 `transferred-from-chat`），帮助用户区分“受限于单跳的委派子会话”和“满血一级转交会话”。

---

### 2.3 会话归档与找回：软归档 vs 真归档、入口位置

| 产品 | 归档模型 | 入口位置 | 找回 / 恢复体验 |
| --- | --- | --- | --- |
| **Cursor（Agents Window）** | 原生单级归档 + 右键 `Unarchive` 直接恢复（快捷键 `Cmd/Ctrl+Shift+E`） | Agent 侧栏内提供已归档筛选/视图（注意 Cursor 2.6 曾因在浮层隐藏 Unarchive 引发大量用户抱怨） | **一键原地恢复，无额外心智负担**；用户普遍反感“归档后找不到或无法恢复” |
| **Linear（Archive & Recently Deleted）** | 归档即从活跃视图移出，随时可逆恢复；删除进入 30 天回收站，支持 `Cmd/Ctrl+Z` Undo | 团队级 Archives 视图 + 全局筛选 | 归档默认安全可逆，且支持 Toast Undo，零误操作焦虑 |
| **Slack（Archived Channels）** | 原生归档（只读）+ 支持 Unarchive 重新激活 | 频道列表默认隐藏，可通过搜索/筛选找到 | 归档后仍可检索与只读查看，需要时直接 Unarchive 恢复 |

#### 对 `paseo-groupbots` v3 的交互建议
1. **既然 Paseo 宿主原生支持 `reload()` 真·取消归档，必须给用户「一键原地恢复」**：用户最核心的痛点不是“需要两套归档概念”，而是“归档后找不回来、回不去活跃列表”。
2. **入口位置坚持「每个 Bot 下按需折叠 `已归档 (N)`」**：在多团队多 Bot 场景下，用户通常是“想找产品总管上周归档的那个 PRD 会话”，按 Bot 局部折叠找回比全局大杂烩筛选更精准；且无归档时自动隐藏，不增加视觉噪音。
3. **加入归档后简短 Undo Toast（3–5s）**：借鉴 Linear / Paseo Workspace Archive，点击归档后弹出「已归档 — [撤销]」，能极大降低误点焦虑。

---

## 3. 对 `docs/PRD-paseo-groupbots-v3.md` 的定向修订建议

对照现有 `docs/PRD-paseo-groupbots-v3.md`，按模块逐条列出**可升级/简化点**、**需补防的风险**与**交互微调**：

### 3.1 模块 2.1（延迟/乱序/重复唤醒根治）

- **风险补防 1：合并通知的 `messageId` 去重与部分失败重试**
  - PRD 提到将同一 `requesterId` 下多条待发通知合并为一条汇总消息（含稳定去重 `messageId`）。需注意：`deliver()` 合并投递成功后，应按单条写入 `settled: true`；若在批量写盘中途进程崩溃，下次重启时仅剩未落盘的那条，可能产生新的组合 `messageId` 导致该条再投一次。建议实现上**以 `requesterId` 维度加锁**（当前 `HandoffNotifications.exclusive` 是按单条 `notice.id` 加锁，`server/handoff-notifications.ts:38`），否则并发 `capture()` 与 `replayPending()` 会在“新覆盖旧（Supersede）”和“批量合并”时产生竞态！
- **风险补防 2：`ask_bot` / `check_chat` 核销时机窗口**
  - 当 `ask_bot(wait: true)` 刚拿到子会话 `idle` 结果并调用 `acknowledge(targetId)` 时，异步的 `agent.turn.after` hook 可能**晚几十毫秒才触发 `capture()`**！如果 `acknowledge()` 只清理“当前已落盘的旧通知”，那么晚到的 `capture()` 会把刚读过的那一轮重新写盘并推给总管。
  - **补防建议**：在 `HandoffNotifications` 中维护每个 `targetId` 的 `acknowledgedUpToTurnId` 或 `acknowledgedAt`（持久化或内存+时间戳水位），`capture()` 落盘前先检查该 `turnId` / 时间点是否已被同步消费核销，若已核销则直接跳过。
- **风险补防 3：重试与 `capture-*.json` 积压清理**
  - `server/handoff-notifications.ts:62-72` 在 `capture()` 抛错时会落盘 `capture-<hash>.json`，建议在 `Supersede` 与 `acknowledge` 时一并清理对应 `targetId` 的过期 `capture-*` 残余文件。

### 3.2 模块 2.2（跨团队 `@成员` 提及转发 + 一键转交卡片）

- **交互微调 1：明确 `@成员` 的默认上下文范围，避免长对话 Token 爆炸**
  - PRD 当前写“默认开启附带当前对话上下文”，未限定默认长度。建议改为：**默认附带最近 N 轮（如最近 8 轮，或由 `chatTranscript` 截取尾部上限如 12,000 字符）并在输入框转交条上明确提示可开关**；长对话若需要完整交接，引导优先使用 `propose_transfer` 由源 Bot 生成结构化摘要（含关键文件路径）。
- **交互微调 2：输入框 `@成员` 选中态采用“转交目标芯片”+ 发送后默认停留 Toast**
  - 选中目标后在输入框上方/行首呈现可删除的芯片（如 `转交给：技术总管 [新开会话 ▾] [✓ 附带上下文] [×]`），避免用户删掉 `@` 后状态错乱；发送后默认停留在原会话并弹出带「立即查看」的 Toast（与 `TransferProposalCard` 的「确认转交并打开」形成合理区分）。
- **风险补防 1：`chatTransferRpc` 的权限与归属校验**
  - `chatTransferRpc` 接收 `sourceBotId`、`sourceAgentId`、`targetBotId`、`targetAgentId`。服务端必须校验：① `targetBot` 存在且未归档；② 若提供 `sourceAgentId`，校验其确实属于 `sourceBotId`（防止越权读取其他 Bot 历史）；③ 若提供 `targetAgentId`（续到已有会话），校验其属于 `targetBotId`、**未归档**、且**不带 `ASKED_BY_LABEL`**（防止误续到一个受限于单跳的委派子会话，导致目标总管无法派单！）。
- **风险补防 2：目标会话“已归档或跨 Host”的边界**
  - 跨 Host 的 Bot 能否转发？若仅使用标准 `paseo.agents.create`（而非本机 `LocalDaemonBridge`），**不带 `includeContext` 或仅用 `persistedContext`（`handle.timeline.refetch`）其实可以兼容远端 Host**；仅在依赖 `daemon.buildAgentForkContext` 时才受限于本机。建议 PRD 明确：一期仅限同 Host（报错提示清晰），架构上 `chatTransferRpc` 优先用 `handle.timeline.refetch` 读源历史，为后续跨 Host 留余地。
- **风险补防 3：`propose_transfer` 与 `mayAsk` / 团队配置联动**
  - 确认是否仅允许 `isLead`（团队组长）或所有 Bot 都能调用 `propose_transfer`。PRD 目前仅给 `isLead` 注入了「Other team leads」花名册，但未限定非组长 Bot 能否调用 `propose_transfer`。建议明确：所有非委派子会话（或至少所有一级会话）的 Bot 均可调用 `propose_transfer`（因为必须经用户点击卡片确认才会创建会话，天然无自动死循环风险）。

### 3.3 模块 2.3（多项目多会话隔离与父子关联视图）

- **风险补防 1：`continueChat()` 隔离之外，同步检查 `check_chat`**
  - 当前 `server/tools/bots.ts:161` 的 `check_chat` 允许检查 `ASKED_BY_LABEL === bot.id` 的任意子会话。这在只读场景下无破坏性，但为了防止总管在项目 B 误读项目 A 的子会话结果，建议在 `check_chat` 返回结果中显式附带 `parent_chat_id`（即 `ASKED_IN_LABEL`）或在跨父会话读取时附加一条提示标注，同时 `list_delegations` 严格按 `ASKED_IN_LABEL === caller.agentId` 过滤。
- **风险补防 2：历史只读/旧版本无 `ASKED_IN_LABEL` 的兼容**
  - PRD 已考虑无 `ASKED_IN_LABEL` 的早期子会话回退沿用 `ASKED_BY_LABEL` 校验，非常好；补充一点：`list_delegations` 应默认排除 `archivedAt != null` 的子会话（或提供 `include_archived` 可选参数，默认 `false`），避免已归档的历史项目子会话污染列表。
- **交互微调**：父会话关联任务区胶囊按钮增加活跃状态计数（如 `关联任务 3 · 1 运行中`），并在某子会话处于 `permission`（等待审批）或 `error` 时优先置顶高亮，提升多项目并行时的异常感知速度。

### 3.4 模块 2.4（会话归档与找回）—— 重点架构升级建议

基于 §1.1 核实的一手技术事实（`paseo.agents.ref(id).reload()` 即 Paseo 官方真·取消归档），建议产品总管在以下两种方案中做明确决策：

| 对比维度 | 方案 A：单级原生真归档 + `reload()` 真恢复（推荐简化） | 方案 B：保留 PRD 两级归档，升级宿主归档主按钮为 `reload()` 恢复 |
| --- | --- | --- |
| **核心机制** | 直接调用宿主 `agent.archive()` 归档；在每个 Bot 下的 `已归档 (N)` 折叠区拉取 `includeArchived: true` 展示；点击「恢复会话」调用 `paseo.agents.ref(id).reload()` 真取消归档；若 `reload()` 失败则自动降级提示「携带上下文继续新聊」。 | 保留插件侧 `softArchivedChats`（软归档，不触发宿主归档），二级菜单提供「彻底归档」调宿主 `archive()`；宿主已归档会话顶部 `ArchivedCallout` 主按钮改为 **「恢复会话（Unarchive）」**（调 `reload()`），次按钮为「携带上下文继续新聊」。 |
| **状态一致性** | **极佳**：与 Paseo 原生侧栏、CLI、移动端多端归档状态完全同步，不会出现“插件里归档了、Paseo 主界面还开着”的割裂。 | 中等：`softArchivedChats` 仅存于插件设置，Paseo 原生界面/CLI 仍视其为活跃会话，后台资源也不会释放。 |
| **工程复杂度** | **显著降低**：无需新增 `softArchivedChats` Schema、无需处理 `mergeSidebarUi` 合并与清理僵尸 ID、无需维护“软归档/硬归档”两套视觉状态与菜单。 | 较高：需维护两套状态、两套菜单与去重合并逻辑。 |
| **风险与权衡** | 1. 依赖宿主 `reload()` 稳定性（需在 Paseo Dev 实测验证 `#7231` 是否影响列表即时刷新，并用主动 refetch 兜底）；<br>2. 归档会关闭 Provider 进程，恢复时有短暂 reload 耗时（秒级）。 | 软归档切换零延迟、不释放 Provider 进程；但用户要理解“归档（可恢复）”与“彻底归档（其实也能恢复）”的概念重叠。 |

**定向建议**：
- **优先推荐方案 A**（前提是在 Phase 1/Phase 3 先用 10 分钟在 Paseo Dev 上实测验证 `paseo.agents.ref(id).reload()` 对本地常用 Provider（如 Claude/Codex/Pi）恢复稳定且无历史丢失）。若实测通过，PRD §2.4 复杂度可砍半，且体验与 Cursor / Slack / Paseo 原生完全一致。
- **若因担心某些自定义 Provider 的 `reload()` 耗时或兼容性而保留方案 B**：也强烈建议把 PRD §2.4 中“彻底归档（不可恢复）”的文案修正为更准确的描述，并在宿主已归档提示条（`ArchivedCallout`）中**将「恢复会话（Unarchive）」设为首选按钮、「携带上下文继续新聊」设为次选/兜底按钮**。
- **补防细节（A/B 均适用）**：
  - `server/session-model.ts` 的 `readChat()`（第 218-226 行）目前不拦截 `archivedAt != null`，但 `forkChatWithModel()` 会先调 `daemon.buildAgentForkContext()` 再回退 `persistedContext()`。需在 Paseo Dev 实测确认对已归档会话调用 `buildAgentForkContext` 或 `timeline.refetch` 时是否均能正常返回历史（若 `buildAgentForkContext` 对已归档会话报错，当前代码已会自动降级到 `persistedContext`，这是加分项）。
  - 折叠区 `已归档 (N)` 的数量徽标 `(N)`：若不想在侧边栏初始化时对所有 Bot 都发起 `includeArchived: true` 全量拉取（避免拖慢首屏，参考上游 `#27`），可以仅显示无数字的 `已归档` 折叠入口，**点击展开时再按需拉取**（展开后显示实际数量）。

---

## 4. 一手来源清单（访问日期：2026-12-03）

### 本地源码与已安装包核查
1. `/Users/oxy/Documents/code/My/paseo-groupbots/docs/PRD-paseo-groupbots-v3.md`
2. `/Users/oxy/Documents/code/My/paseo-groupbots/package.json`（`@getpaseo/client@0.16.0`、`@getpaseo/plugin@0.16.0`、`@oliexe/paseo-bots@0.3.1`）
3. `/Users/oxy/Documents/code/My/paseo-groupbots/node_modules/@getpaseo/client/dist/index.d.ts`（L350-400，`PaseoAgentHandle.reload`）
4. `/Users/oxy/Documents/code/My/paseo-groupbots/node_modules/@getpaseo/client/dist/index.js`（L454-505，`reload` 调用 `daemonClient.refreshAgent`）
5. `/Users/oxy/Documents/code/My/paseo-groupbots/node_modules/@getpaseo/client/dist/daemon-client.d.ts`（L999, 1034, 1037）与 `daemon-client.js`（L2440-2465）
6. `/Users/oxy/Documents/code/My/paseo-groupbots/node_modules/@getpaseo/protocol/dist/messages.js`（L800, 929-932, 1653）
7. `/Users/oxy/Documents/code/My/paseo-groupbots/node_modules/@getpaseo/plugin/dist/server/provider.d.ts`（L4, 267）
8. `/Users/oxy/Documents/code/My/paseo-groupbots/server/handoff-notifications.ts`、`server/session-model.ts`、`server/connection.ts`、`server/tools/bots.ts`、`shared/bot.ts`、`client/chat/Stream.tsx`、`client/chat-directory.ts`

### 外部一手来源与竞品资料
1. npm 官方包（通过 `npm view` / `npm pack` 实测拆包）：`@getpaseo/client@0.18.2`、`@getpaseo/plugin@0.18.2`、`@getpaseo/protocol@0.18.2`、`@oliexe/paseo-bots@0.3.1`
2. `getpaseo/paseo` Issue #957（CLI: add agent unarchive，确认 App Unarchive 按钮调用 `refresh_agent_request`）：https://github.com/getpaseo/paseo/issues/957
3. `getpaseo/paseo` Issue #7231（unarchiving a closed agent 状态广播遗漏）：https://github.com/getpaseo/paseo/issues/7231
4. `getpaseo/paseo` 官方文档 `docs/agent-lifecycle.md`：https://github.com/getpaseo/paseo/blob/main/docs/agent-lifecycle.md
5. `getpaseo/paseo` 服务端源码 `packages/server/src/server/agent/agent-prompt.ts`（`unarchiveAgentState`、`sendPreparedPromptToAgent`）与 `packages/server/src/server/session/owned-subscriptions/replies.ts`
6. `oliexe/paseo-bots` GitHub 仓库 Commits 与 Issues/PRs：https://github.com/oliexe/paseo-bots
7. Slack 官方帮助文档（Forward messages in Slack）：https://slack.com/help/articles/203274767-Forward-messages-in-Slack
8. Linear 官方文档（Parent and sub-issues / Delete and archive issues）：https://linear.app/docs/parent-and-sub-issues 、https://linear.app/docs/delete-archive-issues
9. Cursor 官方文档与社区（Agents Window release notes / Unarchive chat）：https://cursor.com/docs/release-notes/agents-window 、https://forum.cursor.com/t/how-to-unarchive-a-chat-in-the-newest-agents-interface/157523
10. Raycast AI 官方手册（AI Extensions `@mention`）：https://manual.raycast.com/ai-extensions
11. OpenClaw 多 Agent 侧栏 PR #122941：https://github.com/openclaw/openclaw/pull/122941
12. LobeHub Handoff Skill：https://lobehub.com/skills/snowfluke-my-tech-lead-flow-handoff
