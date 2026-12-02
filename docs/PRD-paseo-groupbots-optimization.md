# PRD：paseo-groupbots 稳定性修复与多语言优化

## 1. 概述（Summary）

本次优化面向 `/Users/oxy/Documents/code/My/paseo-groupbots`（基于 `paseo-bots` 的 Fork），重点解决桌面/Web 端高频使用中的 4 类核心体验缺陷（会话消息消失且无法滚动、渲染体验受限、Skill 导入上限过低、长文本输入抽搐），并新增多语言设置（支持跟随 Paseo / 简体中文 / English）。目标是让日常 Bot 协作稳定可靠，并可无缝衔接 Paseo 原生会话及 Chat Polish / Better Paseo 插件生态。

## 2. 背景（Background）

- **现状痛点**：
  1. 在 Bots 内嵌会话中，AI 运行中或切换会话标签后，经常出现消息区域空白且无法滚动；点击「Open in Paseo」在宿主原生视图打开却正常。
  2. 用户希望利用已安装的 `Chat Polish` / `Better Paseo` 优化会话渲染。源码核实表明，这两款插件通过 Paseo 宿主原生的 Timeline Transformer 与原生聊天页 DOM MutationObserver 工作，无法直接接管 `paseo-groupbots` 自绘的 `ChatStream`；但 `paseo-groupbots` 已在 `index.client.tsx` 为 Paseo 原生会话注册了全部自定义卡片（提案卡、交互卡、交接卡、应用连接卡、定时任务卡）和 `/learn` 命令，因此支持“默认在 Paseo 原生视图打开”即可直接享受二者渲染。
  3. `server/library.ts` 硬编码了 `MAX_FILES_PER_SKILL = 40`、`MAX_FILE_BYTES = 512 KB`、`MAX_LISTED_FILES = 100`（原开发者为防止串行拉取 GitHub 大仓库耗尽内存/超时而设），导致较多真实 Skill 仓库导入失败。
  4. 输入框文本达到最大高度临界点时，`client/chat/composer/height.ts` 的 `scrollEnabled` 切换与 `client/web.ts` 的 `ResizeObserver` 宽度测高形成反馈环，造成输入框剧烈抽搐。
  5. 当前客户端约 59 个 `.tsx` 文件全部硬编码英文文案，缺乏语言切换与中文支持。

## 3. 目标与关键结果（Objective & Key Results）

- **目标**：消除高频阻断性 UI Bug，放开合理的 Skill 导入能力，补齐中文体验，并在不破坏现有 Paseo 正式环境的前提下通过 Paseo Dev 客户端验证上线。
- **关键结果（KR）**：
  - **KR1**：Web/桌面端连续流式对话及频繁切换标签（≥ 20 次）场景下，消息消失与无法滚动复现率为 **0%**。
  - **KR2**：开启「默认在 Paseo 原生视图打开会话」后，点击 Bot 会话直接进入 Paseo 原生会话页，Chat Polish / Better Paseo 与所有 Bot 专属卡片均正常渲染。
  - **KR3**：导入包含 41–200 个文件（单文件 ≤ 2 MB、总计 ≤ 20 MB）的 GitHub Skill 仓库 100% 成功，且不触发超时或内存异常。
  - **KR4**：输入框在超过最大高度前后持续输入/删改，高度稳定无抽搐跳动。
  - **KR5**：设置中切换「跟随 Paseo / 简体中文 / English」即时生效并持久化，核心界面中文覆盖率达到 **100%**。

## 4. 目标用户群体（Market Segments）

- **核心群体：高频使用 Paseo 多 Bot 协作的中文开发者**
  - 每天在桌面/Web 端并行运行多个 Bot 与团队，频繁切换标签、输入长 Prompt、从 GitHub 导入开源 Skill，且已安装 `Chat Polish` 或 `Better Paseo` 等渲染增强插件。
  - **核心约束**：开发与测试必须在 **Paseo Dev 客户端** 中进行，严禁影响用户当前正在运行的 Paseo 正式环境与数据。

## 5. 价值主张（Value Proposition）

- **Who**：高频使用 Paseo Bots 进行多 Agent 协作的中文开发者。
- **Why**：希望在稳定流畅的中文界面中管理 Bot、导入丰富 Skill，并获得高质量的对话渲染体验。
- **What before**：内嵌聊天页频繁空白卡死，被迫反复点「Open in Paseo」；输入框长文本抽搐；超过 40 个文件的 Skill 直接报错无法导入；全英文界面增加阅读负担。
- **How**：在 Web 端以稳定 DOM 滚动容器重写消息列表并消除输入框高度反馈环；在全局设置中提供「默认在 Paseo 原生视图打开会话」开关与「跟随 Paseo / 简体中文 / English」语言切换；放宽 Skill 导入上限并引入并发限流与总大小保护。
- **What after**：内嵌对话稳定不丢消息、长文本输入丝滑；按需一键享用 Chat Polish / Better Paseo 渲染；主流 Skill 仓库顺畅导入；全中文界面开箱即用。
- **Alternatives**：手动逐次点「Open in Paseo」、手工复制 Skill 文件到本地目录、忍受原版英文与抽搐输入框；本方案直接在插件内根治体验断层，零额外手工步骤。

> **一句话价值主张**：让 `paseo-groupbots` 在 Web/桌面端拥有稳定不丢消息的对话流、顺滑的输入体验、更宽松的 Skill 导入与原生中文支持，并可按需无缝切换至 Paseo 原生视图享受 Chat Polish / Better Paseo 渲染。

## 6. 方案设计（Solution）

### 6.1 核心功能与技术改造点

#### 模块 A：Web 端消息列表重写与渲染接管开关（Bug 1 + Bug 2）
- **文件边界**：`client/chat/Stream.tsx`、`client/ChatPane.tsx`、`client/BotsSurface.tsx`、`client/web.ts`、`client/useChat.ts`、`client/useSurfaceVisibility.ts`、`shared/bot.ts`。
- **方案细节**：
  1. **Web 端重写消息列表（弃用 RNW `FlatList`）**：
     - 保留移动端（iOS/Android）既有 `FlatList` 实现不变；在 `platform === "web"` 下改用稳定 DOM 滚动容器（普通流式列表 + 稳定锚点管理），彻底消除 RNW `FlatList` 在 `display: none` 隐藏态流式更新导致的虚拟化空白与滚动锁死。
     - 补齐 `BotsSurface.tsx`、`ChatPane.tsx`、`Stream.tsx` 纵向 Flex 链路的 `minHeight: 0` 与 `overflow: "hidden"`，防止容器高度被内容撑爆导致无法滚动。
     - 结合 `useSurfaceVisibility`：容器处于隐藏态时不执行 `scrollWebListToEnd` 与高度锚定；从隐藏切回可见时，若之前处于贴底状态（`nearBottom`）则自动恢复到底部，否则保持原阅读位置。
     - 排查并加固 `useChat.ts` 中 `restoreWindow` 在 `replacement` / `staleCursor` 下的边界处理，确保不会在增量刷新时意外清空当前可见会话。
  2. **可选「默认在 Paseo 原生视图打开会话」开关**：
     - 在插件全局设置中新增布尔项 `openChatsInPaseo`（默认 `false`）。
     - 开启后，在 Bots 侧边栏点击已有会话（或新建会话创建完成后），直接调用 `navigation.openAgent({ agentId, serverId })` 在 Paseo 原生会话页打开（自动生效 Chat Polish / Better Paseo 渲染与所有已注册的 Bot 自定义卡片）；右键菜单仍保留「在 Bots 内打开 / 在 Paseo 中打开」的手动切换项。

#### 模块 B：输入框高度测算防抽搐修复（Bug 4）
- **文件边界**：`client/chat/composer/height.ts`、`client/web.ts`、`client/chat/Composer.tsx`。
- **方案细节**：
  1. 打破 `scrollEnabled` ↔ `clientWidth` ↔ `ResizeObserver` 反馈震荡环：
     - 测高镜像 `textarea` 使用稳定宽度策略（或为 Web `textarea` 固定 `overflowY: "auto"` 并配合 `scrollbar-gutter: stable` / 统一按 `border-box` 含滚动条余量测算），不再在到达 `maxHeight` 临界点时动态开关滚动条导致 `clientWidth` 跳变。
     - 对 `setHeight` 增加防抖/迟滞保护（例如仅当内容高度变化超过阈值且非由自身高度变化引起的同帧回流时更新；或对 `maxHeight` 锁定状态做单调稳定处理）。

#### 模块 C：Skill 导入限制放宽与并发保护（Bug 3）
- **文件边界**：`server/library.ts`、`tests/` 对应单测。
- **方案细节**：
  1. 调整默认上限常量：
     - `MAX_FILES_PER_SKILL`：`40` → `200`
     - `MAX_FILE_BYTES`：`512 * 1024`（512 KB）→ `2 * 1024 * 1024`（2 MB）
     - 新增 `MAX_SKILL_TOTAL_BYTES`：`20 * 1024 * 1024`（20 MB，单 Skill 总大小保护）
     - `MAX_LISTED_FILES`：`100` → `300`
  2. 下载机制优化：
     - 将串行逐个 `fetchText` 改为**有限并发下载**（如并发数 5），显著降低大 Skill 导入耗时，避免整体超时。
     - 对常见二进制扩展名（如 `.png/.jpg/.pdf/.zip/.wasm/.ttf` 等）或超过单文件上限的非文本资产，提供安全跳过并汇总提示（核心 `SKILL.md` 及文本脚本正常保留），报错文案清晰说明具体超限项与当前阈值。

#### 模块 D：插件全局设置页与多语言支持（新需求 1）
- **文件边界**：`index.client.tsx`、`shared/i18n.ts`（新增）、`client/i18n.ts`（新增）、`client/SettingsScreen.tsx`（新增）、`shared/bot.ts`、`client/` 各 UI 文件。
- **方案细节**：
  1. **全局设置入口**：
     - 通过 Paseo 插件 API 注册插件设置页（并在 Bots 侧边栏底部/菜单提供直达入口），集中承载：
       - **界面语言**：`跟随 Paseo（默认）` / `简体中文` / `English`
       - **会话渲染方式**：`默认在 Paseo 原生视图打开会话` 开关（附简要说明：开启后可使用 Chat Polish / Better Paseo 渲染）
     - 设置持久化保存在插件配置中（如 `BotListUi` 或独立设备/宿主偏好字段，兼容旧版本 Schema）。
  2. **i18n 架构**：
     - 参考 `paseo-chat-polish` 的轻量模式，监听 `client.i18n`（`locale` + `subscribe`）实现「跟随 Paseo」自动响应；手动选择中文或英文时立即覆盖并全局重渲染。
     - 覆盖全部用户可见文案：侧边栏、顶部栏、团队标签、会话流状态与操作按钮、输入框占位与菜单、Bot 设置面板（`BotPanel` 各 Section）、Skill & Tools 库、弹窗/确认框/Toast 提示及服务端返回给用户的关键错误提示。

### 6.2 假设与边界（Assumptions & Non-Goals）

- **假设**：Paseo Dev 客户端的插件 SDK 版本与当前正式版一致，支持 `client.i18n`、`navigation.openAgent` 及插件设置页注册。
- **明确不做（Non-Goals）**：
  - 不在 `paseo-groupbots` 内通过 hack DOM 或耦合内部私有 API 去强行挂载 `Chat Polish` / `Better Paseo` 的代码。
  - 不改变移动端（iOS/Android）的 `FlatList` 架构（仅保持兼容不回归）。
  - 不在首期支持除简体中文、英文以外的第三种语言。

## 7. 验收标准（Acceptance Criteria）

| 编号 | 模块 | 验收标准（均在 Paseo Dev 客户端验证，不触碰正式环境） |
|---|---|---|
| **AC-1** | Bug 1（Web 消息流） | 在 Web/桌面端发送消息，AI 流式输出期间连续切换其他会话/团队标签 10 次以上再切回，消息完整可见、无空白、可正常上下滚动；贴底时自动跟随，上滚阅读历史时不被强制拉回底部。 |
| **AC-2** | Bug 2（渲染开关） | 全局设置中存在「默认在 Paseo 原生视图打开会话」开关；关闭时走 Bots 内嵌聊天；开启后点击 Bot 会话直接打开 Paseo 原生视图，且提案卡/交互卡/交接卡等自定义卡片及 Chat Polish / Better Paseo 均正常显示。 |
| **AC-3** | Bug 3（Skill 导入） | 导入含 41–200 个文件（单文件 ≤ 2 MB、总计 ≤ 20 MB）的 GitHub Skill 仓库成功落盘并可在库中列出；超过 200 文件或 20 MB 总量时返回清晰可读的错误提示；对应 `server/library.ts` 单元测试通过。 |
| **AC-4** | Bug 4（输入框防抽搐） | 在输入框粘贴或持续输入超过最大高度的多段中英文长文本，并在最大高度临界行反复回车、退格、调整窗口宽度，输入框高度平滑无闪烁/抽搐，内部滚动条正常可用。 |
| **AC-5** | 新需求（多语言） | 可在插件设置中切换「跟随 Paseo / 简体中文 / English」，无需重启即刻生效且刷新后保持；切换至简体中文后，侧边栏、会话区、输入框、Bot 设置面板、Skill 库、团队管理及常用弹窗无明显残留英文。 |
| **AC-6** | 工程质量 | `npm test`（含新增单测）与 TypeScript 类型检查全部通过；仅在 Paseo Dev 客户端安装测试，不影响正在使用的 Paseo 正式环境。 |

## 8. 研发交接与发布计划（Release & Handoff）

- **项目路径**：`/Users/oxy/Documents/code/My/paseo-groupbots`
- **建议分阶段实施**（可在同一分支按模块提交 PR/Commit）：
  1. **P0（稳定性根治）**：模块 A（Web 列表重写 + `minHeight: 0` + 可见性恢复）+ 模块 B（输入框防抽搐）+ 模块 C（Skill 导入放宽与并发）。
  2. **P1（设置与体验）**：模块 D（全局设置页 + `openChatsInPaseo` 开关 + i18n 中文化）。
- **测试要求**：所有联调与回归测试必须在 **Paseo Dev 客户端** 执行，禁止覆盖或修改 `~/.paseo/plugins/paseo-bots` 正式目录。
