# PRD：`paseo-groupbots` 会话体验优化、Chat Polish 融合、GenUI 兼容与会话级模型切换（v2）

- **项目路径**：`/Users/oxy/Documents/code/My/paseo-groupbots`
- **文档状态**：已确认需求边界，待交接「全栈研发组 / 技术总管」实施
- **前置调研文档**：`docs/research/chat-polish-and-genui.md`
- **历史基线 PRD**：`docs/PRD-paseo-groupbots-optimization.md`（commit `b634ed1` 已落地）
- **核心测试红线**：**所有插件构建、安装与联调测试必须在 Paseo Dev 客户端中执行，严禁修改或影响用户正在使用的 Paseo 正式环境。**

---

## 1. 背景与目标

`paseo-groupbots` 已完成首轮 Web 列表稳定性、原生视图路由、Skill 导入与中文国际化优化。在继续日常高频使用 Bots 自研会话窗口时，暴露出 2 个影响基础体验的 Bug 与 3 项核心演进需求：

1. **修复 Bug 1**：用户消息气泡 hover 显示复制/引用/收藏按钮时，鼠标移入按钮引发高频闪烁，无法点击。
2. **修复 Bug 2**：发送消息后输入框立即清空，但会话界面要等几秒消息才显示，产生明显卡顿与发送延迟感。
3. **需求 1（融合 `paseo-chat-polish` 渲染效果并优化）**：保留 `paseo-groupbots` 全部既有能力（多 Bot/团队协作、交互卡片、书签、引用、语音、搜索高亮等），将 `paseo-chat-polish` 优秀的会话视觉与交互效果原生融入自研 `ChatStream`，并规避原插件 DOM 劫持脆弱性与步骤闪烁等痛点。
4. **需求 2（兼容 `paseo-plugin-genui` 渲染设置）**：在插件全局设置中新增开关，开启后可在 Bots 会话窗口直接渲染 ```` ```ui ````（内嵌 Apache-2.0 纯前端引擎）与 ```` ```app ````（断网沙箱 iframe），消除满屏原始 DSL 字符串问题。
5. **需求 3（会话级模型与思考强度切换）**：打破“Bot 模型配置仅影响新建会话、老会话无法换模型”的限制，支持每个会话独立切换模型/思考强度（同 Provider 原地切换），并在原 Provider 不可用时支持一键「跨 Provider 携带上下文续聊（Fork）」。

---

## 2. 问题根因与详细方案

### 2.1 Bug 1：用户消息气泡 hover 操作栏闪烁不可点击

#### 根因定位
- 源码：`client/chat/stream/rows.tsx`（`UserMessage` 与 `HoverArea`）、`client/chat/stream/ui.tsx`（`CopyButton`、`MessageAction`）。
- 现象链路：`HoverArea` 在 Web 端使用了 react-native-web 的 `<Pressable onHoverIn / onHoverOut>` 包裹气泡与操作栏，操作栏内又嵌套了 `<Pressable>` 按钮，且非 hover 时操作栏设置了 `pointerEvents="none"`，气泡与操作栏之间还存在 `marginTop: 8` 断层。指针进入子 `Pressable` 或间隙时，触发外层 `onHoverOut` → `pointerEvents` 变为 `"none"` → 事件穿透回外层触发 `onHoverIn` → 切回 `"auto"`，形成死循环闪烁。

#### 解决方案
1. **消除嵌套 `Pressable` 冲突**：将 `HoverArea` 在 Web 端改为原生 `<View onPointerEnter={() => onHover(true)} onPointerLeave={() => onHover(false)}>`（与 `BotSidebar.tsx` 既有稳定实践一致），或采用基于容器 `dataSet` 的纯 CSS `:hover` / `:focus-within` 显示控制。
2. **消除悬停热区断层**：将用户气泡与操作栏之间的 `marginTop: 8` 改为操作栏容器的 `paddingTop: 8`，保证指针从气泡平滑移向按钮时始终处于同一悬停区域内。
3. **避免 `pointerEvents` 抖动死循环**：操作栏保持 `pointerEvents="auto"` 或通过 CSS `opacity` + `visibility`（附带极短离开缓冲，如 80ms）控制，确保按钮可稳定悬停、显示 Tooltip 并一次点击成功。

---

### 2.2 Bug 2：发送消息后延迟几秒才上屏

#### 根因定位
- 源码：`client/chat/Composer.tsx`（`send` / `deliver`）、`client/BotsSurface.tsx`（`SelectedChat.start`）、`client/useChat.ts`（`schedule` / `sync`）。
- 现象链路：当前无乐观更新（Optimistic UI）。`Composer.send()` 立即清空输入框，但：
  - **已有会话**：必须等 `send()` RPC 落盘 → daemon 推事件 → `useChat.ts` 80ms 防抖 → `timeline.refetch("after")` 返回后才渲染。
  - **新建会话**：必须串行等待 `ensureHome` → `systemPrompt` → `mountServers` → `startBotChat` → `invalidateQueries` → `onStarted(id)` → `restoreCards` + `timeline.refetch("tail")`，期间一直停留在空 Bot 介绍页。

#### 解决方案（客户端乐观消息队列）
1. **数据结构与去重键**：
   - 在会话状态层维护轻量的 `pendingMessages`（按 `clientMessageId` / `messageId` 索引），包含 `{ messageId, text, attachments, createdAt, status: "sending" | "starting" }`。
   - 在 `stream/model.ts` 或 `useChat.ts` 合并输出：当真实 `entries` 中已存在同 `messageId` 或 `clientMessageId` 的 `user_message` 时，自动剔除对应的乐观条目，保证**绝不出现重复气泡**。
2. **已有会话立即上屏**：
   - 点击发送后，`Composer` 清空输入框的同时，同步向当前会话注入一条乐观 `user_message`，并立即触发 `ChatStream` 滚动到底部。
   - `send()` 完成后主动触发一次无防抖的增量同步（替代干等 80ms 定时器），缩短真实状态回填延迟。
3. **新建会话立即离开空状态**：
   - 当 `chatId === null` 发送首条消息时，`SelectedChat` / `ChatPane` 立即展示临时会话视图（渲染该乐观用户消息气泡 + 轻量「正在启动会话…」/ `WorkingIndicator` 状态），不再停留在空欢迎页。
   - `start()` 拿到真实 `newChatId` 并调用 `onStarted(newChatId)` 时，将该条乐观消息平滑交接给 `newChatId`，直到新会话 `tail` 拉回首条真实消息后无缝替换。
4. **失败回滚**：
   - 若 `deliver()` 或 `start()` 抛错，立即移除对应 `messageId` 的乐观气泡，按既有逻辑恢复草稿文本与附件并展示错误提示。

---

### 2.3 新需求 1：原生融合 `paseo-chat-polish` 会话渲染效果并优化

> 设计原则：**吸收视觉与交互精华，拒绝 DOM 劫持与全局 Monkey-Patch**。直接通过 React 组件状态、`stream/model.ts` 纯函数分组与作用域隔离 CSS（`[data-pbot-*]`）实现，同时 100% 保留 Bots 既有特性（`ProposalCard`、`ConnectCard`、`InteractionCard`、`HandoffCard`、`RoutineRunCard`、`SourceCards`、`PlanCard`、书签、整条引用、语音播报、页内搜索高亮）。

#### 核心融合与优化清单

| 模块 | 目标效果与优化点 | 建议落点 |
|---|---|---|
| **1. 用户消息气泡精致化** | - 气泡最大宽度限制（桌面端 `max(60%, min(100%, 360px))`），内边距收紧为 `10px 14px`。<br>- **附件与文本分离**：图片缩略图与文件卡片右对齐独立展示在文本气泡上方，气泡仅包裹文本。<br>- **长消息折叠**：纯文本超 9 行默认折叠至 6 行并带底部渐隐遮罩，点击展开/收起（拖选文字时不误触）；保留 `cardReply` 的原始响应切换。<br>- 结合 Bug 1 修复，操作栏悬停稳定、视觉克制。 | `client/chat/stream/rows.tsx` |
| **2. 独立思维链样式** | - `ThoughtRow` 不再复用 `ToolCallRow(name="thinking")`，改为专用轻量化折叠行（`Brain` 图标 + `Thinking / 思考过程`）。<br>- 默认折叠（可配置），展开后使用 1px 左侧导轨 + 柔和次级色 + 段落间距；流式阶段保留 `useRevealedText`。 | `client/chat/stream/rows.tsx` |
| **3. 连续步骤合并与视觉降噪** | - 扩展 `stream/model.ts` 的 `groupToolRows`：利用本地完整 `entries[]` 纯函数合并两段回复之间连续的 `thought` + 成功 `tool`（及可选 `todo`）为单行摘要（如「完成了 N 个步骤 · Read · Edit」），**彻底规避 `chat-polish` 额外订阅与 50ms 重算闪烁问题**。<br>- 严格豁免以下特殊卡片不被吞并：`ProposalCard`、`ConnectCard`、`InteractionCard`、`HandoffCard`、`RoutineRunCard`、`SourceCards`、`PlanCard` 及失败工具调用。<br>- **降噪透明度**：已完成的步骤/工具行默认使用低视觉权重（约 `0.55–0.65` 透明度），hover/展开/running 恢复 `1.0`。 | `client/chat/stream/model.ts`<br>`client/chat/stream/rows.tsx` |
| **4. 统一工具详情下沉容器** | - 代码块、终端输出、Diff 详情统一落于比页面底色更深的下沉容器 + 1px 细描边，支持 Diff 自动换行切换。 | `client/chat/stream/details.tsx`<br>`client/chat/stream/ui.tsx` |
| **5. 排版密度与富文本美化** | - 在全局设置（`BotListUiSchema` + `SettingsScreen.tsx`）新增**会话排版密度**：`compact`（紧凑）/ `normal`（标准，默认）/ `spacious`（宽松），驱动 `gapBetween` 与行间距。<br>- 在 `client/Markdown.tsx` 外层添加专属作用域标记（`dataSet={{ pbotMd: "" }}`），Web 端通过 `ensureStyle` 注入作用域限定 CSS（正文行高 `1.6`、表格圆角与细边框、引用左竖线、代码块语言顶栏与优化滚动条），不污染 Paseo 其他界面。 | `shared/bot.ts`<br>`client/SettingsScreen.tsx`<br>`client/Markdown.tsx`<br>`client/chat/stream/model.ts` |
| **6. 划词快捷操作条（Web）** | - 在助手回复区域内选中文本，上方浮出轻量操作条：`复制文本` / `复制 Markdown` / `引用回复`。<br>- 点击「引用回复」直接复用 `ChatPane.tsx` 的 `useDraft` 将选中片段以引用格式插入输入框，与现有整条引用互补。 | `client/chat/Stream.tsx`<br>新增 `client/chat/stream/SelectionMenu.tsx` |
| **7. 轻量动效与控件打磨** | - 回到底部按钮收紧为 36px 细边框悬浮按钮；优化 `WorkingIndicator` 加载器视觉；尊重系统 `prefers-reduced-motion`。 | `client/chat/Stream.tsx`<br>`client/chat/stream/ui.tsx` |

---

### 2.4 新需求 2：兼容 `paseo-plugin-genui` 渲染（全局设置开关 + 内嵌纯前端引擎）

#### 根因与前提
- 经调研（见 `docs/research/chat-polish-and-genui.md`），`@getpaseo/plugin@0.16.0` 未暴露跨插件调用 `TimelineRenderer` 的 API；且 `paseo-groupbots` 自研 `ChatStream` 绕过了宿主 Transformer，并对 `item.pluginId !== "paseo-bots"` 做了硬过滤，导致开启 `paseo-plugin-genui` 后界面直接显示 ```` ```ui ```` / ```` ```app ```` 原始字符串。
- `paseo-plugin-genui` 采用 **Apache-2.0** 协议且运行时零第三方图表库依赖。

#### 解决方案
1. **全局设置开关**：
   - 在 `shared/bot.ts` 的 `BotListUiSchema` 新增 `enableGenUi: z.boolean().default(false)`（同步透传至 `client/ui-state.ts` 的 `mergeUiState`）。
   - 在 `client/SettingsScreen.tsx` 的「会话视图」分组下新增开关：**「启用 GenUI 渲染兼容」**（含说明：开启后在 Bots 会话内渲染 ```` ```ui ```` 声明式界面与 ```` ```app ```` 沙箱微应用；依赖本机文件/Git/外网代理的极少数块可一键跳转到 Paseo 原生视图查看）。
2. **协议识别与双路径兼容（仅开关开启时生效）**：
   - **路径 A（Markdown 围栏切分）**：在 `stream/model.ts`（或 `AssistantMessage` 渲染层）识别 `assistant_message` 中的 ```` ```ui ```` 与 ```` ```app ```` 围栏块，拆分为普通 Markdown 段落与 GenUI 块节点（兼容流式输出未闭合状态）。
   - **路径 B（跨插件 Timeline 条目放行）**：在 `stream/model.ts` 中当开关开启时，放行 `item.type === "plugin" && item.pluginId === "genui"` 的 `genui-text` 与 `genui-block` 条目。
3. **内嵌纯前端引擎（Apache-2.0 合规归属）**：
   - 在 `paseo-groupbots` 独立目录（如 `client/genui/`，附带 Apache-2.0 版权声明与来源说明）引入 `paseo-plugin-genui` 的：
     - **流式 DSL 编译器与求值器**（`shared/core`：lexer / parser / compileStreaming / evaluate，纯计算、无 `eval`/`Function`）；
     - **纯前端无 RPC 依赖核心组件集**（布局、文本/指标卡、表单输入、交互按钮、图表、流程图、计划/对比/决策卡片等；交互动作 `Send()` / `Queue()` 对接当前 Bot 会话的发送/草稿能力，`Copy()` / `OpenUrl()` 对接插件 UI 能力）。
   - **```` ```app ```` 沙箱渲染**：Web/Desktop 使用受控 `<iframe srcdoc>`，强制 `sandbox="allow-scripts"`（**严禁 `allow-same-origin`**）、`referrerPolicy="no-referrer"` 与断网 CSP（`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:`），支持 `postMessage` 高度自适应；移动端降级为可折叠源码卡片。
4. **服务端数据类组件优雅降级**：
   - 当 DSL 中引用需要 `genui.*` 服务端 RPC 的数据节点（如 `Load()`、`Changes()`、`Commits()`、`PullRequest()`、`WebImage()`、`Map` 等）或遇到解析错误时：
     - 不白屏、不崩溃，渲染清晰的状态提示卡片 + 可折叠原始 DSL 查看；
     - 提供**「在 Paseo 原生视图中打开」**按钮（复用 `navigation.openAgent`），让用户一键查看完整服务端数据渲染。
5. **不抢占提示词与工具**：
   - `paseo-groupbots` 仅作为渲染兼容层，不重复注入 GenUI 系统提示词、不重复注册 `render_ui` 工具，避免与用户已安装的官方 `paseo-plugin-genui` 冲突。

---

### 2.5 新需求 3：会话级模型切换（同 Provider 原地切换 + 跨 Provider 续聊）

#### 现状与技术约束
- 现状：Bot 侧边面板 `AgentSections.tsx` 修改的是 Bot 实体上的默认 `provider` / `model` / `thinkingOptionId`，仅在新建会话或定时任务启动时生效，无法调控已存在的会话。
- SDK/协议核实：
  - `@getpaseo/client` 底层 `DaemonClient` 提供了 `setAgentModel(agentId, modelId)`、`setAgentThinkingOption(agentId, thinkingOptionId)`、`setAgentMode(agentId, modeId)` 与 `buildAgentForkContext(agentId, options)`。
  - Paseo 底层架构中，**单个已创建的 Agent 会话绑定其创建时的 Provider**，不支持原地跨 Provider 变更；但同 Provider 下支持实时原地切换模型与思考强度。
  - 当前 `paseo-groupbots` 服务端（`server/connection.ts`）已具备通过 `@getpaseo/client/node` 连接本地 daemon 的能力。

#### 交互与架构方案
1. **UI 入口（Composer 工具栏）**：
   - 在 `client/chat/Composer.tsx` 底部工具栏左侧（附件按钮旁）新增紧凑的**模型选择胶囊（Model Pill）**，展示当前生效的模型简称（以及如有思考强度则展示简标，如 `Claude Sonnet · Medium`）。
   - 点击弹出选择器面板（桌面端 Popover/Menu，移动端 Bottom Sheet），清晰展示：
     - 当前会话所属 Provider 与可用模型列表（标识当前选中项与 Bot 默认项）；
     - 当前模型支持的**思考强度（Thinking Option）**切换；
     - 其他可用 Provider 列表（用于新会话选择或老会话跨商续聊）。
   - 运行中（`running` / `initializing`）时根据底层支持情况处理：若切换被 provider 拒绝则给出清晰中文提示并回滚显示。

2. **三种场景行为定义**：
   - **场景 A：新会话发送首条消息前（`chatId === null`）**
     - 用户可自由切换任意可用 **Provider、Model、Thinking**，作为**本次新会话的临时覆盖配置**（存入当前草稿/视图临时态，**不修改** Bot 默认配置）。
     - 发送首条消息调用 `startBotChat` 时，优先使用本次会话覆盖配置，未覆盖则沿用 Bot 默认配置。
   - **场景 B：已有会话 — 同 Provider 切换模型 / 思考强度**
     - 用户选择当前会话所属 Provider 下的其他模型或思考强度时：
     - 前端调用 `paseo-groupbots` 新增的服务端 RPC（如 `bots.chat.setModel` / `bots.chat.setThinking`），由服务端通过 `DaemonClient` 调用 `setAgentModel(agentId, modelId)` / `setAgentThinkingOption(agentId, thinkingOptionId)`。
     - 切换成功后刷新当前 agent 快照，胶囊即时更新为新模型；**仅作用于当前会话**，不影响同 Bot 的其他会话或 Bot 默认设置；失败时 Toast 展示底层 provider 错误原因并回滚 UI。
   - **场景 C：已有会话 — 跨 Provider 切换（原模型/原服务商不可用兜底）**
     - 当用户在已有会话中选择了**另一个 Provider** 下的模型时，弹窗/二次确认说明：
       > 「当前会话绑定在 `{旧 Provider}`，无法原地更换服务商。是否携带当前会话上下文，用 `{新 Provider} / {新模型}` 在当前 Bot 下开启续聊会话？」
     - 用户确认后：
       1. 调用服务端 RPC（`bots.chat.forkWithModel`），底层调用 `DaemonClient.buildAgentForkContext(agentId)` 提取上下文；
       2. 在当前 Bot 下复用 Bot 的 systemPrompt、skills、MCP 与 workspace，以新的 `provider / model / thinkingOptionId` 创建新会话并写入续聊上下文（标题默认沿用原会话标题并可区分，如 `原标题` 或带续聊来源提示）；
       3. 自动切换当前视图到新会话，同时保留原历史会话记录不删除。
   - **远端 Host 降级说明**：若 Bot 运行在非本地远端 Host 且当前服务端直连仅覆盖本地 daemon，需检测能力并在不可用时给出清晰提示（或通过对应 Host 的 client 透传）。

---

## 3. 文件边界与架构约束

| 范围 | 涉及文件 / 目录 | 说明 |
|---|---|---|
| **共享 Schema 与 RPC 契约** | `shared/bot.ts`, `shared/rpc.ts`, `shared/i18n.ts` | 新增 UI 偏好字段（`density`, `enableGenUi`）、会话模型切换/续聊 RPC 契约、中英文文案 |
| **客户端会话流与渲染** | `client/chat/Stream.tsx`, `client/chat/stream/model.ts`, `client/chat/stream/rows.tsx`, `client/chat/stream/ui.tsx`, `client/chat/stream/details.tsx`, `client/Markdown.tsx`, 新增 `client/chat/stream/SelectionMenu.tsx` | Bug 1 修复、Bug 2 乐观消息合并、Chat Polish 原生融合 |
| **客户端发送与模型选择器** | `client/chat/Composer.tsx`, `client/ChatPane.tsx`, `client/BotsSurface.tsx`, `client/useChat.ts`, 新增 `client/chat/composer/ModelPicker.tsx` | Bug 2 乐观发送队列、需求 3 会话级模型/思考强度切换与跨商续聊 UI |
| **客户端 GenUI 兼容层** | 新增 `client/genui/**`（含 Apache-2.0 LICENSE/NOTICE）、`client/SettingsScreen.tsx`, `client/ui-state.ts` | 需求 2 开关、围栏切分、内嵌纯前端 DSL 引擎与 `app` 沙箱 iframe |
| **服务端 Daemon 桥接** | `index.server.ts`, `server/connection.ts`, 新增 `server/session-model.ts` | 需求 3 `setAgentModel` / `setAgentThinkingOption` / `buildAgentForkContext` RPC 实现 |
| **单元测试** | `tests/**` | 覆盖乐观消息去重与失败回滚、步骤合并规则、GenUI 围栏解析与降级、会话模型覆盖逻辑 |

**红线约束**：
- 严禁修改宿主 Paseo 全局样式或 Monkey-Patch 浏览器原生原型（如 `Element.prototype.animate`）。
- 严禁在测试/联调过程中触碰用户正在使用的 Paseo 正式环境数据或插件目录，**仅使用 Paseo Dev 客户端**。

---

## 4. 验收标准（Acceptance Criteria）

### AC-1：Bug 1 — 用户消息气泡 hover 操作栏
- [ ] Web/Desktop 端鼠标悬停在用户消息气泡上，时间戳与复制/引用/收藏按钮平滑出现。
- [ ] 鼠标从气泡移动到操作栏及各个按钮之间往返滑动，按钮**零闪烁、不消失**，Tooltip 正常显示。
- [ ] 分别点击「复制」「引用回复」「收藏」，一次点击即可准确触发对应功能。

### AC-2：Bug 2 — 发送消息乐观上屏
- [ ] **已有会话**：输入文本或附件点击发送，输入框清空的**同一帧（<50ms 体感）**会话流底部立即出现用户消息气泡并自动滚动到底部；服务端回传真实 entry 后无缝替换，**不出现双份重复气泡**。
- [ ] **新建会话**：在空 Bot 页输入首条消息发送，**立即**离开空欢迎页展示首条用户气泡与轻量启动态，待新会话创建完成后无缝承接，无回跳空白页现象。
- [ ] **失败回滚**：模拟发送失败（如断网/RPC 报错），乐观气泡自动撤回，原文本与附件恢复回输入框并显示错误提示。

### AC-3：需求 1 — Chat Polish 视觉与交互融合
- [ ] 用户气泡具备最大宽度约束、附件独立分离在气泡上方、超过 9 行纯文本默认 6 行折叠+渐隐且点击可展开（拖选文字不误触发）。
- [ ] 思维链（`ThoughtRow`）采用独立折叠行与左侧 1px 导轨样式；连续的思考+成功工具步骤合并为单行摘要，空闲步骤呈低透明度降噪，hover/展开/运行中恢复 100%。
- [ ] `ProposalCard`、`ConnectCard`、`InteractionCard`、`HandoffCard`、`RoutineRunCard`、`SourceCards`、`PlanCard` 及失败工具调用均**不被折叠吞并**，交互完全正常。
- [ ] 设置页可切换排版密度（紧凑/标准/宽松）并实时生效；Web 端助手回复支持划词弹出「复制文本 / 复制 Markdown / 引用回复」悬浮条。
- [ ] 所有原有功能（书签定位、页内搜索高亮、语音播报、队列发送、移动端兼容）回归通过。

### AC-4：需求 2 — GenUI 兼容设置与渲染
- [ ] 设置页「会话视图」分组中存在「启用 GenUI 渲染兼容」开关，状态持久化且不被侧栏操作覆盖。
- [ ] 开关**关闭**时：保持默认 Markdown 渲染，不影响普通代码块性能与表现。
- [ ] 开关**开启**时：
  - 助手回复中的 ```` ```ui ```` 块与 `pluginId === "genui"` 条目在 Bots 会话内直接渲染为可交互 UI（布局、表单、图表、卡片等），流式输出不白屏、不闪烁。
  - ```` ```app ```` 块在 Web/Desktop 以断网沙箱 `iframe`（无 `allow-same-origin`）安全渲染并自适应高度；移动端降级为可折叠源码卡片。
  - 遇到依赖 `genui.*` 服务端 RPC 的数据组件或语法异常时，展示清晰降级卡片、可展开源码，并提供「在 Paseo 原生视图中打开」一键跳转按钮。
  - 代码中保留 `paseo-plugin-genui` 的 Apache-2.0 版权与许可声明。

### AC-5：需求 3 — 会话级模型切换
- [ ] 输入框工具栏展示当前会话生效的模型（及思考强度）胶囊，中英文切换正常。
- [ ] **新会话（空态）**：可临时切换 Provider / 模型 / 思考强度并按所选配置创建首条会话，且**不改动** Bot 默认配置。
- [ ] **已有会话（同 Provider）**：在当前会话切换模型或思考强度后立即生效，后续对话使用新模型；切换回同 Bot 的其他会话时，其他会话仍保持各自的模型不受影响；Bot 默认模型不受影响。
- [ ] **已有会话（跨 Provider）**：选择其他 Provider 模型时弹出明确确认提示，确认后携带当前会话上下文在同 Bot 下创建并跳转到新会话继续对话，原会话历史完整保留。
- [ ] 切换被底层 Provider 拒绝或失败时，UI 自动回滚并给出清晰错误提示。

### AC-6：测试环境与工程质量
- [ ] 所有新增逻辑均具备对应单元测试，`npm test` 与 TypeScript 类型检查全部通过。
- [ ] 实机验收全程在 **Paseo Dev 客户端** 完成，未对用户正在使用的 Paseo 正式环境产生任何配置或数据影响。
