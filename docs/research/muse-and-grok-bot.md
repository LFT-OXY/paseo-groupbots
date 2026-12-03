# 多 Agent / 群聊 Bot 协作竞品调研：Grok Bot 与 Meta Muse

> **调研日期**：2026-12-03  
> **服务目标**：为 `paseo-groupbots` 从“先建 Bot/Team → 1v1 单聊 + 后台委派”演进至“全局 Bot 人才库 + 协作群 + 私聊升群 + Thread 折叠”提供一手竞品设计参考与避坑依据。  
> **证据边界说明**：本文全部事实均基于截至 2026 年 12 月 3 日的公开一手官方文档、官方论坛 Staff 回复、安全与文件系统拆解报告及独立评测，不凭猜测补全未公开机制；涉及官方未明示原因的产品变更（如 Grok Bot 下线群聊）均明确区分“已证实事实”与“社区/第三方分析”。

---

## 核心结论摘要

1. **两个产品代表了 2026 年常驻 Agent 的两条截然相反的组织路线**：
   - **Grok Bot（xAI / SpaceXSI）** 是彻底的 **“以具名 Bot（岗位）为中心”**：用户维护一支可并行的 AI 专员花名册，配有 1 名统筹全局的 Primary Bot（幕僚长），曾主打“2~6 个 Bot 同群协作”。
   - **Meta Muse（Meta）** 是彻底的 **“以单一主助理为中心 + 话题分叉（Side Chat）+ 后台隐式子 Agent（Sub-agents）”**：前台不让用户管理多角色花名册，也没有多平级 Bot 群聊，而是用“1 个主 Muse + 后台并行子代理 + 目标/Activity 视图”消化复杂度。
2. **最重磅的一手警示信号：Grok Bot 已于 2026 年 11 月 30 日正式退场原生群聊功能**。自 10 月中下旬停止新建群聊后，11 月 30 日起所有存量群聊被转为**只读（Read-only）**，仅保留 `Hide from sidebar` 和 `Continue with a Bot`（带入群聊末段上下文转入 1v1 私聊），Bot 间协作退回至**后台 1v1 DM 交接**。社区实测与线索指向两大硬伤：**全群重读上下文导致的 $O(N^2)$ Token 消耗爆炸**（有重度用户群聊占周总用量 32%），以及**群聊打破单人账号/凭据权限边界**。
3. **对 `paseo-groupbots` 的直接启示**：做“多 Bot 协作群”不能照搬 Grok Bot 早期“自由发言 + 全量上下文广播”的聊天室模型，必须把 **Grok Bot 的全局 Bot 人才库 + Primary Bot 统筹 + Library 产出物** 与 **Meta Muse 的后台子任务折叠 + 异步插话 + 结构化审批/记忆分层** 结合起来，并用 **`@mention` 显式路由 + Thread 折叠隔离上下文 + 接力轮次硬上限** 堵死 $O(N^2)$ Token 黑洞。

---

## 0. 名称甄别与调研对象界定

“Muse”和“Grok Bot”在 2026 年的 AI 生态中均存在多个同名或近似产品，先做甄别并明确本文聚焦对象：

| 名称 | 候选产品 | 简要定位 | 本文处理方式 |
| :--- | :--- | :--- | :--- |
| **Grok Bot** | **xAI（现 SpaceXSI）Grok Bot**（2026-08-11 发布 Beta） | 拥有常驻云电脑的多 Bot 协作团队应用（桌面/移动端，与 Cursor 联合提供云算力），原生主打多 Bot 组织与群聊协作 | **核心调研对象** |
| Grok 其他产品 | `grok.com`（含 2026-02 Grok 4.20 多 Agent 推理模式）/ `Grok Build` | 前者是单对话框推理期内部 4~16 个匿名专家辩论（非多 Bot 产品）；后者为独立编程 Agent | 仅作区分，不混淆 |
| **Muse** | **Meta Muse**（内部代号 Hatch，2026-09-08 发布） | Meta 推出的常驻个人 AI Agent，配专属云端 Muse Secure VM、Sentinel 安全审查、主助理 + 后台 Sub-agents | **核心调研对象** |
| Muse 同名开源项目 | `Zer0Qing/Muse`（Android 本地多助手 Agent，支持 `@` 委派与群讨论）；`MuseBot`（`lishushu94/musebot` 等多 IM 平台开源 LLM Bot） | 个人开发者开源项目，分别面向 Android 本地多助手与微信/飞书/TG 等 IM 接入 | 非主流标杆产品，仅作背景备注 |
| 关联参照 | **AgentMsgr** | 跨平台 AI 群聊桥接应用，支持把 Grok Bot、Meta Muse、Claude、OpenClaw 等拉进同一个群聊（在 Grok Bot 下线群聊后成为主要替代方案） | 在“群聊路由与防刷屏”章节作为补充参照 |

---

## 1. 产品定位与核心心智模型

| 对比维度 | Grok Bot（xAI / SpaceXSI） | Meta Muse（Meta） |
| :--- | :--- | :--- |
| **发布时间** | 2026-08-11（Beta）；2026-11-30 退场群聊 | 2026-09-08（美国/加拿大上线）；2026-10-27 推 Wonder（Active Memory / Focus） |
| **核心产品隐喻** | **可并行的 AI 专员团队（AI Teammates）**——卖“组织效率” | **住在安全屋里的全能私人助理**——卖“信任与安全托付” |
| **核心心智中心** | **以具名 Bot 为中心**（Named Bots as durable units of work），对话只是操作 Bot 的表面 | **以单一主助理为中心**，辅以 **Main Chat / Side Chat（议题分流）** 与 **Goals（长期目标）** |
| **一级产品对象** | 官方 2026-09-03 设计博文明确五大对象：**Bots、Chats、Prompts（含 Skills/Routines）、Tools、Artifacts** | **Main Chat / Side Chat、Goals & Scheduled Tasks、Activity（后台活动）、Library（产出物）、Connectors & Sentinel 权限** |
| **多 Agent 形态** | **显式多角色**：用户直接雇佣并命名多个岗位 Bot，配 1 个 Primary Bot | **隐式主从蜂群**：前台永远只有 1 个主 Muse，后台按需在 VM 内派生 Sub-agents 并行执行 |
| **执行环境与隔离** | 云电脑（浏览器/文件系统/终端）；**用户级共享**（同账号下多 Bot 共享一台云电脑与登录态，仅各自独立屏幕） | **Muse Secure VM**（一人一独立 Linux 云虚拟机 + 容器 + 独立进程 Sentinel 出口网关） |

**心智差异本质**：
- **Grok Bot** 把“拆解分工”显性化为组织管理：用户像管理者一样按业务专线（lane）建多个 Bot，把对话从“一次性线程”升级为“长期雇佣的岗位”。
- **Meta Muse** 认为普通用户不想管理一支团队：用户只管把事丢给 1 个最懂自己的主助理（甚至不等它回复完就可以连续插话），所有拆解、并行子代理、定时巡检全部藏在后台与 Activity 视图里。

---

## 2. 成员、角色与团队组织方式

### 2.1 Grok Bot：全局复用“花名册（Roster）”+ Primary Bot 幕僚长
根据 xAI 官方文档（`docs.x.ai/grok-bot/bots`），Grok Bot 的成员组织非常成熟，是典型的**全局持久化人才库**设计：
- **全局创建与复用**：点击侧边栏 `+` 创建具名 Bot（名称、标签/Title、头像支持形状/AI生成/上传），首次对话直接交代职责、数据源与审批边界并让其记住。**现有 Bot 也可以主动建议或创建新的专职 Bot**（当某项工作值得拥有长期负责人时）。
- **职责设定无表单化（Conversational Config）**：个人 Bot 已取消传统的 Description / Bot Settings 配置表单页——修改长期规则直接通过对话告诉 Bot 记住即可；仅团队共享的 **Team Bot** 保留了 About 描述供管理员编辑。
- **幕僚长机制（Primary Bot）**：支持指定 1 个 Bot 为 **Primary Bot**（团队共享 Bot 不可设为 Primary）。它是用户的主联络点，负责主动汇报全局动态并向其他专员 Bot 协调派活。社区最佳实践普遍将其置顶并命名为真人名字，作为“总管/Chief of Staff”。
- **花名册分组与生命周期治理**（对应“部门/项目”概念）：
  - **Sections（侧边栏分组）**：可按项目、客户或业务线将 Bot 分组，跨桌面端与 iOS 同步。
  - **Pin（置顶）** 与 **Hide from sidebar（隐藏）**：隐藏 Bot 仅从主列表移出，**不会删除数据或暂停其 Routine**，随时可从底部 `Hidden Bots` 找回。
  - **Duplicate（克隆岗位）**：移动端支持复制一个 Bot（例如按大区复制客户成功专员），**仅复制人设、技能、Routine 与头像，不复制对话历史、学到的记忆和附件**，防止上下文污染。
  - **Share as Template vs Team Bot**：既可以将 Bot 配置打包成公开/团队模板链接（接收者获得独立副本），也可以在企业版中共享同一个 **Team Bot** 供多人共同对话。
- **官方推荐分工原则**：按**业务专线（lane）**而非按**软件工具**划分（如“收件箱/报销/招聘/修 Bug 专员”，而不是“Chrome Bot”）。

### 2.2 Meta Muse：单主助理 + 后台临时 Sub-agents
- **无“多成员/部门”前台概念**：每个账号只有一个主 Muse（文件系统中对应 `/home/hatch` 下的单一 `SOUL.md`、`IDENTITY.md`、`USER.md`）。
- **按需临时派生子 Agent**：当主 Muse 接到复杂或可并行的任务时，直接在专属 Secure VM 内派生短生命周期的 **Sub-agents** 并行干活。第三方文件系统拆解（`memedata.com`）实测在其 `/home/hatch/agents/` 目录下发现了 **113 条子 Agent 的 JSONL 执行轨迹**。
- **话题隔离靠 Side Chat，不靠新建 Bot**：为了防止所有事情堆在主聊天流里变乱，Meta Muse 提供了 **Side Chat（旁路会话）**——例如单独开一个“某次旅行”或“记账”的 Side Chat，用完可删。关键在于：**所有 Side Chat 面对的仍是同一个 Muse，全局记忆完全打通**。

---

## 3. 群聊与私聊交互设计（核心调研点）

### 3.1 Grok Bot：从“群聊一等公民”到“全量退场只读”的完整演化

#### （1）原有群聊机制（2026-08 ~ 2026-10）
- **规模与路由**：支持将 **2~6 个 Bot** 拉入同一个群聊；Bot 之间依据各自的 Title、系统提示和工具描述动态路由与自发互发消息（无需人工在多窗口间复制粘贴上下文）。
- **协作范式**：典型模式是“1 个主控/协调 Bot + 多个执行专员 Bot”并行推进，只在需要人类审批或判断时拉用户介入。
- **已知能力短板**：官方 9 月 3 日设计博文已指出，Bot 向群聊的交接当时**仅限纯文本（text-only）**，且即使在群聊中仍必须保持清晰的职责归属（clear ownership）。

#### （2）群聊下线时间线与现状（截至 2026-12-03）
- **2026-10-15**：桌面端 `+` 号菜单不再提供新建群聊选项。
- **2026-10-21**：用户彻底无法创建新群聊。
- **2026-11-18**：测试版出现明确提示“Group chats going away”。
- **2026-11-30**：**所有存量群聊全面转为只读（Read-only）**。打开旧群聊会看到横幅提示：“*This group chat is now read-only. Group chats are going away. You can keep going with any Bot from this chat.*” Cursor 官方社区（Grok Bot 支持论坛）Staff 当日确认该变更属实。

#### （3）下线原因分析（区分事实与归因）
SpaceXSI（xAI）截至 2026-12-03 尚未发布官方复盘公告，结合官方文档说明、测试版文案与社区实测，核心归因集中在两点：
1. **$O(N^2)$ Token 消耗失控（最主要归因）**：Grok Bot 帮助文档明确写明“群里每次 Bot 回复都计入用量”，且**每个 Bot 在发言前都要重读整条群聊历史**。群里有 6 个 Bot 时，每发一条消息就会触发最多 6 次全量上下文读取，且每条回复都在拉长后续所有人的上下文。社区有用户核查发现**群聊消耗了其整周 32% 的 Grok Bot 额度**，多名重度用户评价群聊为“super token guzzlers（超级吞 Token 怪兽）”。
2. **权限与账号边界冲突**：下线前的测试版曾出现一条新提示——在群聊中 Bot 无法访问任何人的日历、邮件、支付或提醒，并引导用户回到自己的 1v1 Bot。多 Bot/多人混在一个房间内导致“以谁的身份执行副作用”难以治理。

#### （4）群聊与私聊的衔接设计（退场后保留的优秀交互）
尽管群聊房间本身被锁定，Grok Bot 的**降级衔接与后台协作**设计依然值得参考：
- **`Continue with a Bot` 一键转私聊**：只读群聊横幅提供两个按钮——`Hide from sidebar` 与 `Continue with a Bot`。点击后者会直接打开你与该群任一 Bot 的 **1v1 私聊窗口，并自动将群聊最后几行上下文预填进输入框草稿**，无缝续接工作。
- **资产不随群消失**：群聊历史可永久回看，群内产出的 Pages 和文件全部沉淀在会话详情的 **Library** 标签页中。
- **后台 1v1 DM 交接保留**：官方 `@grok` 账号确认，Bot 之间依然可以**点对点互发消息交接工作（1v1 handoff）**，只不过交接记录落在各自 Bot 的私聊里，不再广播到全员可见的群聊中。
- **三级人工介入（Intervention Levels）**：无论单聊还是协作，Grok Bot 提供三层非打扰监控——**紫色活跃状态指示器 → 固定小窗实时预览（Pinned Preview）→ 全屏接管云电脑（Take Control，用于登录/2FA/验证码）**。

### 3.2 Meta Muse：用“异步单聊 + Side Chat + Activity 折叠”回避群聊噪音
Meta Muse 不提供多平级 Bot 群聊，但在**防打扰、防上下文爆炸、长任务呈现**上有一套极其干净的交互模型：
- **非回合制异步插话（No Turn-taking）**：在主聊天里，用户无需等待 Muse 回复完毕即可继续补充指令、追加第二个任务或中途纠偏，Muse 会把连续输入合并理解并统一反馈。
- **Main Chat + Side Chat 双层隔离**：日常高频交互留在 Main Chat，复杂专项任务（如规划行程、对账）开独立 **Side Chat** 避免视觉刷屏；同时**全局记忆在主会话和所有 Side Chat 间实时互通**，不需要人工搬运背景。
- **后台子 Agent 过程彻底折叠**：100+ 次 Sub-agent 调用和定时任务不会在聊天流里刷屏，而是收口到专门的 **Activity 视图**（用户可随时查看后台进度或一键中止）。
- **确定性审批卡片（Approval Cards）**：外部副作用（支付、发外邮、敏感写入）由独立进程 **Sentinel** 拦截，在聊天流中弹出结构化卡片（`Allow once` / `Always allow` / `Deny`），而非冗长的文字确认对话。

### 3.3 补充参照：AgentMsgr 的跨平台 AI 群聊防刷屏机制
在 Grok Bot 下线群聊后，第三方群聊桥接产品 **AgentMsgr** 成为把 Meta Muse + Grok Bot + Claude 拉进同一群聊的流行方案，其两条机制非常直接地针对了群聊痛点：
- **显式 `@mention` + 首条分工**：建群后第一条消息明确各 Agent 角色，日常通过 `@mention` 指定发言权；同时向每个 Agent 注入“聊天室认知说明（还有谁在群里、只有人类能下达指令）”。
- **强制循环上限（Loop Cap）**：当 Agent 之间互相提问/核查（例如 Grok Bot 质疑后 `@OpenClaw` 核查数据）达到预设轮次上限后，系统**强制熔断停止来回对话**，防止死循环烧干额度。

---

## 4. 记忆、工具与产出物管理

| 维度 | Grok Bot（xAI / SpaceXSI） | Meta Muse（Meta） |
| :--- | :--- | :--- |
| **记忆归属** | **Per-Bot 强隔离**（每 Bot 独立偏好、规则、工作日志与对话历史）；仅姓名/时区等极少“关于用户”基础事实跨 Bot 共享 | **全局统一记忆**（单主助理跨 Main Chat / Side Chat 共享，支持从其他 AI 导入记忆） |
| **记忆存储与演进** | 官方未公开底层实现；第三方逆向/插件文档发现含 `profile.md` + 按月 `YYYY-MM.md` 日志；无独立管理界面，靠对话增删改 | **Markdown + Postgres 混合架构**：`~/MEMORY.md` + 按日 `~/memory/` + `memory/bank/`；每小时后台任务做 Claim 证据核验入库（`memory.claims` 支持 `supersedes_claim_id` 覆盖与彻底遗忘重建索引）；每晚自动跑 **Dreams**（`~/dreams/` → `ALIGNMENT_SYNTHESIS.md`）提炼用户沟通偏好 |
| **记忆边界认知** | 官方明示“记忆不能替代权威数据源，安全规则应放在 Approvals 而非仅靠记忆” | 支持 `memory_search` 与 `memory_explain`（可追溯某条记忆的原始消息引用） |
| **Skills / Tools / Routines** | **分层清晰**：**Routines（何时跑）绑定在 Per-Bot**（保留最近 20 次运行记录）；**Private Skills（怎么干）与 Connected Apps/MCP 属于账号级全局共享** | 内置 `/opt/hatch/skills/` 约 68 个 `SKILL.md` + CLI 工具包，支持自主编写新工具/连接器；工具按只读/普通写/敏感写分级 |
| **安全与凭据隔离** | 凭据存 Vault / 1Password / Secure Form（对 Bot 不可见）；**但同账号多 Bot 共享同一云电脑与浏览器登录态**，存在横向越权与提示注入扩散风险 | **四层强隔离**：一人一 Secure VM + 独立进程 Sentinel 出口审查 + 凭据代理（可用不可见）+ Stripe Link 一次性支付卡号 |
| **产出物（Artifacts）呈现** | 一级对象（Pages、文档、代码、数据），统一聚合在会话详情的 **Library** 标签页；即便群聊只读，Library 仍可独立浏览 | 支持生成 PDF/PPT/表格/Markdown 乃至可运行小 Web 应用（内置 **Spaces** React/Bun 框架），聊天流内嵌展示并统一沉淀到工作区 **Library** 标签页 |

---

## 5. 对 `paseo-groupbots` 的借鉴与避坑建议

对照 `paseo-groupbots` 的演进方向——**「全局 Bot 人才库 + 协作群 + 私聊升群 + Thread 折叠」**，结合 Grok Bot 与 Meta Muse 的正反两面实战经验，提炼如下建议：

### 5.1 值得直接吸收的 5 个产品亮点

1. **采用 Grok Bot 的“记忆随 Bot、技能随账号、资产随空间”分层模型**
   - **全局 Bot 人才库**中的每个 Bot 独立持有自己的角色人设、专职记忆与 Routine（定时/自动化），同时共享账号/工作区级别的 Skills 库与 MCP/工具连接（再叠加按 Bot 的工具白名单）。
   - 借鉴 Grok Bot 的 **Duplicate（克隆岗位不带旧记忆）**、**Sections（按部门/项目分组）**、**Hide（隐藏但不停机）**，让人才库在 Bot 数量增长到 10+ 时依然整洁可控。
2. **引入 Primary Bot（总管/幕僚长）作为群聊默认调度入口**
   - 群聊里不能“群龙无首”。当用户在协作群中未显式 `@` 任何成员时，默认只路由给群内的 **主控 Bot（Chief of Staff / Group Lead）**，由它决定是否拆解任务、定向派发给专员或直接回答，既保留了“1 个对话框搞定一切”的低认知负担，又保留了群内透明可见的协作感。
3. **补齐“私聊 ↔ 群聊”的双向低摩擦流转（借鉴 Grok Bot `Continue with a Bot`）**
   - **私聊升群**：用户与某个 Bot 单聊到需要其他专家配合时，一键“拉入其他 Bot 升级为协作群”（自动带入当前核心摘要或保留原对话作为群起点）。
   - **群聊转私聊（反向降级）**：直接吸收 Grok Bot 的 `Continue with a Bot`——在协作群内点击任意 Bot，可一键跳转到与该 Bot 的 1v1 私聊并自动预填群聊近期上下文摘要，方便就细节深入打磨而不污染群聊。
4. **吸收 Meta Muse 的“主会话清爽 + 过程折叠 + Library 产出物聚合”**
   - 将多 Bot 内部讨论、子任务执行步骤、工具调用轨迹收进 **Thread 折叠块** 或 **Activity 面板**，主群聊时间线只保留关键决策、里程碑汇报和最终交付物。
   - 为每个协作群和私聊配备独立的 **Library（产出物舱）**，把生成的 PRD、原型 HTML、调研 Markdown、代码片段等 Artifacts 从冗长聊天流中抽离出来集中预览与管理。
5. **借鉴 Meta Muse 的“非回合制异步插话”与结构化审批卡片**
   - 允许用户在多 Bot 并行执行期间随时补充指令或喊停纠偏，而不是锁死输入框等所有 Bot 跑完。
   - 涉及不可逆外部副作用（发邮件、改代码库、调生产 API、写外部系统）时，用**确定性策略引擎 + 审批卡片（允许一次 / 始终允许 / 拒绝）**拦截，而非只靠 System Prompt 叮嘱。

### 5.2 绝对不能照搬的 5 个大坑

1. **【头号红线】绝对不要做“全群消息广播 + 全员重读历史”的无约束群聊**
   - Grok Bot 11 月 30 日被迫下线群聊是最昂贵的行业前车之鉴：6 个 Bot 读同一条长上下文会造成 $O(N^2)$ Token 爆炸。
   - **替代方案**：在 `paseo-groupbots` 中，群聊发言权必须严格受控——默认仅触发被 `@` 的 Bot 或群主控 Bot；被委派的专员 Bot 在独立 **Thread** 内执行，只接收“任务 Brief + 关联 Artifact 引用”，**不喂全群闲聊历史**，完成后仅把结构化结论回写主群聊。
2. **【二号红线】禁止无上限的 Bot-to-Bot 自由接力**
   - 必须内置硬性的 **接力轮次上限（Max Hops / Loop Cap，如单次用户指令最多 2~3 轮 Bot 间互叫）** 与**单次任务预算上限**，达到阈值自动暂停并交还人类决策，防止两个 Bot 互相客套或互相质疑导致刷屏和死循环。
3. **不要只做“纯文本”群内交接**
   - Grok Bot 早期群聊被诟病“Bot-to-group transfers are text-only”。多 Bot 协作必须贯彻 **Artifact-first Handoff（交接传产出物/工单/文件引用 + 约束，而不是传一大段聊天记录）**，这与 `paseo-groupbots` 的工程落地场景高度契合。
4. **不要在群聊中静默混用所有成员的敏感凭据与工具权限**
   - Grok Bot 多 Bot 共享一台云电脑与登录态，导致安全隔离退化到用户级，且在群聊里不得不禁用日历/邮件/支付。`paseo-groupbots` 应将 **“群聊渠道可见性”** 与 **“单个 Bot 的工具/权限白名单”** 解耦——拉进群不等于获得全群工具权限。
5. **不要照搬 Grok Bot“取消记忆可视化管理页”的做法**
   - Grok Bot 要求用户靠聊天问“你记得我什么”来管理记忆，上线首日即遭社区吐槽。更优解是借鉴 **Meta Muse 的可审计 Markdown 记忆 + 溯源/覆盖机制**，提供清晰可见、可单条编辑/删除的 Bot 记忆面板，同时区分“Bot 长期记忆”与“当前群项目上下文”。

### 5.3 面向 `paseo-groupbots` 的落地机制对照表

| 设计议题 | 推荐方案（融合双方所长、避开 Grok Bot 群聊死穴） |
| :--- | :--- |
| **成员组织** | 全局 Bot 人才库（含 Sections 分组、Duplicate 克隆不带记忆、Hide 不停机）+ 协作群按需“拉人入群” |
| **发言权与路由** | 1) 显式 `@Bot` 仅唤醒目标成员；2) 无 `@` 时仅由群内 Primary/总管 Bot 响应并决定是否派单；3) 多 Bot 并发走独立 Thread，禁止全群抢答 |
| **Token 与防刷屏** | 专员执行时仅注入“群目标摘要 + 任务 Brief + Artifact”，不注入全群流水；强制 Bot 间交互轮次上限（Loop Cap）；中间过程默认折叠为 Thread/Activity 卡片 |
| **私聊 ↔ 群聊切换** | 私聊支持一键“加人升级为协作群”；群聊内任意 Bot 支持 `Continue in DM`（带入群末段摘要/指定 Artifact 转入 1v1 细聊） |
| **记忆与产出物** | Bot 长期记忆（人设/偏好）跟全局 Bot 走且支持可视化编辑；项目上下文跟群走；文档/代码/原型统一收口到群/会话级 **Library** 标签页 |

---

## 6. 参考来源清单

所有来源均于 **2026-12-03** 核查访问：

1. **xAI 官方文档 — Grok Bot Overview**：https://docs.x.ai/grok-bot/overview
2. **xAI 官方文档 — Create and Manage Bots**（Primary Bot、花名册分组、Duplicate、Template、对话式编辑）：https://docs.x.ai/grok-bot/bots
3. **xAI 官方文档 — How Grok Bot Works**（记忆分层、云电脑共享、Vault/1Password/Secure Form、Auto Review）：https://docs.x.ai/grok-bot/how-grok-bot-works
4. **Superpower Daily — xAI 2026-09-03 设计博文解读**（五大核心对象、三级人工介入、2~6 Bot 群聊与 text-only handoff）：https://superpowerdaily.com/posts/xai-explains-how-grok-bot-is-built-to-keep-agents-working-between-chats
5. **AgentMsgr — Grok Bot Group Chat Removed（2026-11-30 更新）**（群聊退场只读时间线、Cursor 论坛 Staff 确认、Continue with a Bot、周用量 32% 实测引用）：https://agentmsgr.com/blog/grok-bot-group-chat-removed
6. **Cursor Community Forum — Grok Bot 群聊停用官方回复帖**：https://forum.cursor.com/t/are-grok-bot-group-chats-being-discontinued-will-past-group-history-pages-and-documents-still-be-accessible/179593
7. **AI Agent Memory — Grok Bot Memory 深度梳理（2026-11-30 更新）**（Per-Bot vs Shared 完整归属表、生命周期规则）：https://aiagentmemory.org/articles/grok-bot-memory
8. **掘金 —《Grok Bot、Muse、Dots 深度拆解：当 Agent 拥有了一台云电脑》**（三产品定位对比、安全架构、$O(N^2)$ 群聊成本分析）：https://juejin.cn/post/7702296667311095827
9. **XiaoHu.AI — Meta 官方 Muse 指南解读**（非回合制异步插话、Main Chat vs Side Chat、Artifacts 与 Library 工作区）：https://xiaohu.ai/en/article/muse-guide-official-basics
10. **Peter James（memedata）— Meta Muse 6.8GB 文件系统拆解报告**（`/home/hatch` 结构、113 条 Sub-agents JSONL、68 个 Skills、`MEMORY.md`/Postgres Claim 溯源、Dreams 夜间总结、Spaces 应用框架）：https://memedata.com/post/147297
11. **Meta Muse 官方连接器文档 — Tool Permissions & Sentinel 审批分级**：https://platform.muse.ai/docs
12. **AI Engineer Insights — How Meta Muse Works: Architecture & Security (2026)**（Muse Secure VM 与 Sentinel 架构）：https://aiengineerinsights.com/blog/how-meta-muse-works
13. **AgentMsgr — Meta Muse & Grok Bot 跨平台群聊机制**（`@mention` 路由、聊天室认知提示、循环上限熔断）：https://agentmsgr.com/blog/meta-muse-and-grok-bot-group-chat
