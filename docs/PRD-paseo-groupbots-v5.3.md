# PRD：paseo-groupbots v5.3 群聊渲染增强、导航体验与状态记忆专项优化

- **项目路径**：`/Users/oxy/Documents/code/My/paseo-groupbots`
- **基线版本**：`c43f7a6`（v5.1 & v5.2）
- **文档状态**：待研发评审与落地
- **适用范围**：协作群聊（`GroupChatPane` / `GroupRightDrawer`）、共享 Markdown 渲染（`client/Markdown.tsx`）、Bots 主容器状态恢复（`client/BotsSurface.tsx`）及跨端公共导航组件

---

## 1. 背景与目标

v5.1 / v5.2 完成了协作群聊的核心闭环与委派透明化，但在高频真实开发协作场景下，用户反馈了 8 项直接影响日常使用效率与观感的体验断层：
1. 群聊未接入已有的 GenUI 渲染与富文本能力，导致群内展示效果退化；
2. 群聊内容列偏窄、气泡排版偏紧促；
3. 缺少类似 Paseo 原生的左侧用户消息进度导航轨，长对话回溯成本高；
4. 发送消息后主控区域与输入框上方同时转圈，视觉冗余且引发布局抖动；
5. AI 回复中的本地文件路径与外部链接点击无响应；
6. 群成员「查看本群执行记录」入口隐藏在省略号菜单中，发现成本高；
7. 切换会话或从 Paseo 原生界面切回 Bots 后，右侧抽屉被关闭、主界面丢失当前会话落回空白页；
8. 群聊向上翻阅历史后，缺少「一键到底部」悬浮按钮；
9. 群聊系统提示（如切换主控人、邀请成员）直接暴露原始 `botId`（如 `bot-mx5iqhl18qr1`）而非可读名称；
10. 群聊与私聊目前仅支持「归档」，缺少不可恢复的「永久删除」功能。

本版本聚焦「**补齐群聊与私聊的渲染/交互能力平权 + 根治切屏状态丢失 + 补齐永久删除与细节打磨**」，全部 10 项需求均可在既有架构内干净落地，不引入破坏性变更。

---

## 2. 需求详述与源码定位

### 2.1 群聊补齐 GenUI 与 Chat Polish 渲染能力（P0）

- **现状根因**：
  - 私聊在 `client/BotsSurface.tsx:921` 将 `persistedUi.enableGenUi` 传入 `ChatPane` → `ChatStream`，通过 `client/chat/stream/model.ts` 中的 `segmentGenUiMessage` 拆分消息，并由 `client/chat/stream/rows.tsx` 渲染 `<GenUiBlock />`。
  - 群聊在 `client/BotsSurface.tsx:1009` 渲染 `<GroupChatPane />` 时未传入 `enableGenUi`，且 `client/group/GroupChatPane.tsx` 的 `BotMessageBubble` 直接渲染 `<Markdown colors={colors} text={message.text} />`，完全绕过了 GenUI 分段与沙箱渲染逻辑。
- **需求规格**：
  1. 将全局设置 `persistedUi.enableGenUi` 透传给 `GroupChatPane`。
  2. 在 `BotMessageBubble` 中：
     - 当 `enableGenUi` 为 `true` 时，调用 `segmentGenUiMessage(message.text, message.pending ? "streaming" : "complete")` 将正文拆分为文本段与 GenUI 块；
     - 文本段继续使用 `<Markdown />`（附带 `[data-pbot-md]` Chat Polish 排版增强），GenUI 块使用 `<GenUiBlock />` 渲染 ` ```ui ` 声明式视图与 ` ```app ` 沙箱微应用；
     - GenUI 块的作用域键（`blockKey` / `hostKey`）按 `hostId + roomId + message.id + segmentIndex` 严格隔离，防止跨群串态；
     - GenUI 交互按钮的 `onSendPrompt` 回调将文本作为群消息发送至当前群主线（默认路由给主控或该消息发送者）；
     - 依赖宿主 RPC 的降级块支持点击「在 Paseo 原生视图中打开」，优先跳转该消息发送成员在本群对应的 `agentId` 会话（若存在）。
  3. 当 `enableGenUi` 为 `false` 时，保持纯 Markdown 渲染，不产生额外开销。
- **验收标准（AC）**：
  - [ ] 开启「启用 GenUI 渲染兼容」后，群内 Bot 发送包含 ` ```ui ` 或 ` ```app ` 的回复可正常渲染为交互卡片/沙箱微应用，效果与私聊一致。
  - [ ] 关闭开关后，群内同样代码块按普通 Markdown 代码块展示。
  - [ ] 流式输出期间 GenUI 块显示加载态，闭合后完整渲染，不触发整页闪烁或崩溃。

---

### 2.2 群聊消息区加宽与气泡排版美化（P1）

- **现状根因**：
  - `client/group/GroupChatPane.tsx:846` 与 `:1069` 直接复用 `CONTENT_MAX_WIDTH = 820`（`client/native.ts:25`），而 `BotMessageBubble` 内部又叠加了 `maxWidth: "85%"`，导致宽屏桌面下 Bot 气泡实际正文宽度不足 660px，表格、代码块和长方案显得局促。
  - 气泡内边距为 `paddingHorizontal: 12, paddingVertical: 9`，段落、标题、列表、行内代码在气泡容器内的留白与层级感偏紧。
- **需求规格**：
  1. **列宽放宽**：
     - 定义群聊内容区最大宽度常量 `GROUP_CONTENT_MAX_WIDTH = 980`（同时作用于群聊消息流 `contentContainerStyle` 与底部输入框容器），宽屏桌面下充分利用可用横向空间；
     - 当右侧抽屉展开或窗口变窄时，容器通过 `width: "100%"` 自适应平滑收缩，不出现横向滚动条或内容裁切；
     - Bot 气泡最大宽度从 `85%` 提升至 `92%`（遇到包含表格、代码块或 GenUI 块的消息尤为舒展）；用户气泡维持 `80%` 右对齐。
  2. **气泡视觉与排版打磨**：
     - 适度增加气泡内边距（Bot 气泡建议 `paddingHorizontal: 16, paddingVertical: 12`，用户气泡 `paddingHorizontal: 14, paddingVertical: 10`），圆角统一柔和（`borderRadius: 14`，尾角 `4`）；
     - 在 `client/web.ts` 的 `ensureMarkdownStyle`（`[data-pbot-md]` 作用域）中优化阅读排版：
       - 标题（`h1`–`h4`）明确上下外边距与字重层级，首元素 `margin-top: 0`，末元素 `margin-bottom: 0`（避免气泡顶部/底部出现多余空行）；
       - 段落与列表项行高 `1.65`，段间距舒适（`8px`），有序/无序列表缩进清晰；
       - 行内 `code` 增加柔和背景色（`surface2`）、`1px` 细边框、`4px` 圆角与左右 `4px` 内边距，提升可读性；
       - 代码块 `pre` 增加适当内边距与柔和背景对比，表格单元格留白舒展。
     - 严格使用 Paseo 语义主题 Token，确保深色与浅色主题下对比度自然、无硬编码色值。
- **验收标准（AC）**：
  - [ ] 宽屏（≥1280px）下群聊内容列明显加宽（最大 980px），右侧抽屉打开/关闭时平滑自适应，无横向溢出。
  - [ ] 气泡内 Markdown 标题、段落、列表、行内代码、代码块与表格排版层级清晰，首尾无多余空白，深浅主题表现均美观。

---

### 2.3 左侧用户消息进度导航轨（仿 Paseo 原生）（P1）

- **现状根因**：
  - 群聊（`GroupChatPane.tsx`）和私聊（`ChatStream`）目前均无左侧回合进度导航轨，长对话中只能靠手动滚轮寻找自己之前的提问。
- **需求规格**：
  1. **公共组件抽离**：新建共享组件 `client/chat/TurnProgressRail.tsx`，优先接入 `GroupChatPane`（架构上同步兼容私聊复用）。
  2. **显示策略**：
     - 仅在桌面端且消息区可用宽度足够（如非 `compact` 且容器宽度 ≥ 720px）且存在 ≥ 2 条用户消息时显示，悬浮贴合在消息滚动区左侧边缘（不侵占正文排版宽度，也不遮挡气泡）；
     - 紧凑屏 / 移动端自动隐藏。
  3. **节点与交互**：
     - 仅提取当前会话中**用户发出的消息**按时间正序映射为垂直排列的刻度线/小圆点；
     - 若用户消息过多（如超过 40 条），导航轨自身支持轻量隐藏滚动或等比紧凑排布，避免超出视口溢出；
     - **滚动联动**：监听滚动位置与各用户消息锚点的 `y` 坐标，当前视口所在回合对应的刻度高亮（采用 `colors.accent` 并略微加长/加粗）；
     - **悬浮预览**：鼠标移到任意刻度上时，弹出轻量 Tooltip，展示「`#序号` + 发送时间 + 用户消息首行摘要（截断约 36 字）」；
     - **点击跳转**：点击刻度平滑滚动至对应用户消息顶部（留出约 `16px` 顶部呼吸边距），并对目标用户气泡触发一次短暂高亮反馈（约 1.2s 柔和淡出）。
- **验收标准（AC）**：
  - [ ] 群聊发送 ≥ 2 条用户消息后，消息区左侧出现极简进度导航轨，不遮挡消息气泡。
  - [ ] 上下滚动消息流时，左侧导航轨当前高亮刻度准确跟随当前阅读回合。
  - [ ] 鼠标悬浮刻度可见用户消息摘要预览；点击刻度可准确平滑跳转到对应用户消息并出现短暂高亮反馈。

---

### 2.4 优化发送后运行态提示，消除双重转圈（P1）

- **现状根因**：
  - `client/group/GroupChatPane.tsx:1070-1091` 在输入框上方渲染了一个独立横条，当 `backgroundRunningCount > 0` 时显示 `<ActivityIndicator />` 转圈 + 文案；
  - 与此同时，消息流里的主控 pending 气泡与顶栏/成员列表也在转圈或标示运行态，导致输入框上方与消息区双重转圈，且横条频繁出现/消失会上下顶动输入框造成视觉跳动。
- **需求规格**：
  1. **移除输入框正上方的独立转圈横条**，保持消息流底边与输入框之间的高度绝对稳定，不再上下跳动。
  2. **收敛运行态指示位置**：
     - 顶栏右侧的「Threads」抽屉按钮已有活跃数量徽标（`activeWorkCount`）与高亮图标；当 `backgroundRunningCount > 0` 时，在该按钮上以**柔和的静态/呼吸状态点**代替转圈，或在输入框底部工具栏左侧（主控名称右侧）展示一个极简的**内联状态胶囊**（如 `· 2 项处理中`，点击打开 Threads 抽屉，无大号转圈 spinner）；
     - 当存在**待审批（`permissionBotIds.length > 0` 或有 `permission` 状态 Thread）**时，用醒目的警告色微胶囊提示「待审批」，点击直达对应审批或 Threads 抽屉。
- **验收标准（AC）**：
  - [ ] 发送群消息后，输入框上方不再出现独立的转圈提示条，输入框位置不发生上下抖动。
  - [ ] 后台有 Bot 或 Thread 运行时，用户仍可在顶栏/输入框底栏的紧凑状态胶囊清晰感知运行数量，点击可直接展开 Threads 抽屉查看详情。

---

### 2.5 支持点击打开 AI 回复中的本地文件与外部链接（P0）

- **现状根因**：
  - `client/Markdown.tsx` 仅包裹了 `<PaseoMarkdown>{text}</PaseoMarkdown>`，未拦截外部链接点击，也未对 AI 回复中常见的本地路径（包括 Markdown 链接 `[file](/Users/...)`、`file:///...` 以及行内代码 `` `/Users/oxy/...` ``）提供打开能力，导致点击无任何反应。
- **需求规格**：
  1. **外部链接（`http://` / `https://` / `mailto:`）**：
     - 在 `client/Markdown.tsx` 中统一处理链接点击（Web/桌面端捕获 `[data-pbot-md]` 内 `a[href]` 点击并阻止默认空跳转，调用 `Linking.openURL` / 宿主打开；原生端透传处理）；
     - 仅允许安全协议（`http:`、`https:`、`mailto:`），阻断 `javascript:` 等危险协议；
     - 打开失败时通过 Toast 提示错误并提供复制链接兜底。
  2. **本地文件路径识别与打开**：
     - 识别 Markdown 中的本地路径：
       - `file://` 协议链接；
       - `href` 为绝对路径（如 `/Users/...`、`~/...`、Windows `C:\...`）的 Markdown 链接；
       - 行内代码（`<code>`）中形如绝对文件路径的文本（如 `/Users/oxy/Documents/code/.../foo.ts` 或带行号 `foo.ts:42`，通过正则谨慎匹配，避免误伤普通命令/URL）；
     - 为可点击的本地路径赋予统一的指针手型、悬浮下划线与 Tooltip（「点击打开本地文件」）；
     - 新增服务端 RPC `openLocalPathRpc`（位于 `shared/rpc.ts` 与 `server/`）：
       - 仅在本机宿主下可用；
       - 展开 `~` 为用户主目录，剥离可选 `:line[:col]` 后缀，使用 `fs.existsSync` 校验路径存在性；若不存在，返回明确错误，前端 Toast 提示「本地文件不存在或已被移动」；
       - 路径存在时，使用 `child_process.execFile`（严禁拼接 shell 字符串防命令注入）调用系统默认程序打开（macOS：`open <path>`；Linux：`xdg-open <path>`；Windows：`explorer <path>`）；
       - 若前端处于远程宿主（非本机），点击本地路径时不盲目报错，改为弹出 Toast 提示「远程宿主暂不支持直接打开本机文件」并自动复制路径到剪贴板。
  3. **覆盖范围**：因为改造落在共享 `client/Markdown.tsx`，群聊与私聊的 AI 回复自动同步受益。
- **验收标准（AC）**：
  - [ ] 点击 AI 回复中的 `https://...` 外部链接，可在系统浏览器正常打开。
  - [ ] 点击 AI 回复中的本机绝对路径（Markdown 链接、`file://` 链接或行内代码路径），可使用系统默认应用打开对应文件或目录。
  - [ ] 点击不存在的本地路径时，给出清晰的中文/英文 Toast 提示，不静默无反应也不崩溃。
  - [ ] 服务端打开文件严格使用 `execFile` 参数数组，不存在 shell 注入风险。

---

### 2.6 群成员卡片明面露出「查看本群执行记录」按钮（P1）

- **现状根因**：
  - `client/group/GroupRightDrawer.tsx:576-582` 与 `:717-753` 中，非归档状态下成员卡片右侧仅直接展示「1v1 私聊」、「休眠/唤醒」与「更多（`...`）」，而「查看本群执行记录」（`group.member.viewSession`）被收进「更多」下拉菜单里，用户不点开省略号就不知道可以看该成员在本群的完整执行记录。
- **需求规格**：
  1. 在 `GroupRightDrawer.tsx` 的群成员卡片中，将「查看本群执行记录」从省略号菜单中提升到明面直接展示：
     - **推荐布局**：在成员卡片顶行右侧紧凑操作区直接增加一个带 Tooltip 的快捷图标按钮（如 `FileText` / `History` / `ExternalLink`），或在卡片底部模型选择器同区域/副行增加一个清晰的文字+图标微按钮（如 `执行记录 ↗`），让用户一眼即知可点击；
     - 推荐采用**清晰的文字+图标微按钮**（或在窄宽下图标+Tooltip，副行有空间时展示「执行记录」），避免纯图标语义不清。
  2. 状态处理：
     - 当 `member.agentId` 存在且 `onOpenAgentSession` 可用时，按钮可点击，点击后直接进入该成员在本群的独立执行会话视图（并保留返回本群的顶部返回条）；
     - 当该成员刚进群、尚未在本群产生执行记录（`member.agentId` 为空）时，按钮置灰不可点（Tooltip 提示「该成员尚未在本群发言或执行任务」）或显示为不可点击的弱提示，不触发报错。
  3. 省略号菜单（`MoreHorizontal`）同步去重，仅保留低频管理动作（「设为主控」、「移出群聊」）；若菜单内已无任何项（例如只剩不可移除的主控），自动隐藏省略号按钮。
- **验收标准（AC）**：
  - [ ] 打开群成员抽屉，无需点击省略号即可在每个已执行过任务的成员卡片明面看到「执行记录 / 查看本群执行记录」按钮，点击可直达其本群执行会话。
  - [ ] 省略号菜单不再重复列出「查看本群执行记录」，且无可用菜单项时不显示空省略号图标。

---

### 2.7 群聊右侧抽屉状态记忆 & 切回 Bots 恢复原会话（P0）

- **现状根因**：
  1. **右侧抽屉状态丢失**：`client/group/GroupChatPane.tsx:161` 将抽屉状态存为组件局部 `useState<GroupDrawerTab | null>(null)`，且 `GroupChatPane` 带有按 `hostId + roomId` 变化的 `key`。切换其他群聊、私聊或切出插件后组件卸载重挂，抽屉自动复位为关闭（`null`）。
  2. **切到 Paseo 原生界面再切回 Bots 显示空白页**：`client/BotsSurface.tsx:111` 的 `activeGroupRoomId` 初始化为 `useState<string | null>(null)`，而 `selection` 仅从路由 `params.botId` 初始化。当用户切换到 Paseo 原生会话界面，宿主卸载 `BotsSurface`；再次点回 Bots 入口时 `params` 为空，`activeGroupRoomId` 与 `selection` 均为 `null`，导致 `BotsSurface.tsx:1089` 落入 `<Splash />` 空页，无法回到原本所在的群聊或私聊。
- **需求规格**：
  1. **群聊右侧抽屉状态记忆**：
     - 新增轻量状态记忆模块（如 `client/lib/view-memory.ts`，或扩展 `client/lib/scroll-memory.ts` + 同步写入 `DeviceStore`），按 `hostId + roomId` 记忆每个群聊的右侧抽屉状态（`"members" | "threads" | "library" | null`）；
     - 在 `GroupChatPaneContent` 初始化 `drawer` 时，优先读取该群记忆的抽屉 Tab；用户每次打开/切换/关闭抽屉时实时写回记忆；
     - 效果：在群 A 打开「群成员」抽屉后，切换到群 B、私聊或 Paseo 原生界面，再切回群 A 时，「群成员」抽屉仍保持打开。
  2. **Bots 当前活动会话记忆（彻底修复切回变空白）**：
     - 按 `hostId` 持久化当前用户的最后活动视图 `lastActiveView`（同时写入模块级内存缓存与 `DeviceStore`，支持跨卸载甚至跨刷新恢复）：
       - 群聊：`{ kind: "group", roomId: string }`
       - 私聊：`{ kind: "direct", botId: string, chatId: string | null }`
       - 人才库/团队地图（可选）：`{ kind: "talent" }` / `{ kind: "teamMap" }`
     - 每当用户在 Bots 内切换群聊、私聊或返回空态时，同步更新 `lastActiveView`；
     - 当 `BotsSurface` 重新挂载（例如从 Paseo 原生会话切回 Bots），且外部路由 `params` **未**显式指定 `botId` / `screen` 目标时：
       - 若 `isStreamMode` 且记忆为 `group`，自动恢复 `activeGroupRoomId`（待 `groupRoomsQuery` 就绪后校验该群仍存在，若已被删除则平滑回退到空态/首个群聊，不卡死在「未找到该协作群」）；
       - 若记忆为 `direct`，校验对应 `botId` 仍存在后自动恢复 `selection`（`botId` + `chatId`）；
       - 移动端（`layout.compact`）保持原路由返回行为不被强制拉回，桌面端（`!layout.compact`）自动无缝恢复原会话。
- **验收标准（AC）**：
  - [ ] 在群聊中打开「群成员」（或 Threads / Library）抽屉 → 切到其他群聊或私聊 → 再切回原群聊，右侧抽屉仍处于打开状态且停留在原 Tab。
  - [ ] 在群聊或私聊中 → 切换到 Paseo 原生会话界面 → 再切回 Bots，直接还原到离开前的那个群聊/私聊（含其滚动位置与右侧抽屉状态），不再显示空白/Splash 页面。
  - [ ] 若记忆中的群聊或 Bot 已被删除，切回 Bots 时优雅降级，不出现白屏或报错卡死。

---

### 2.8 群聊新增「一键到底部」悬浮按钮（P1）

- **现状根因**：
  - 私聊 `client/chat/Stream.tsx:709, 753` 已有成熟的 `<ScrollToBottomButton />`（36×36 悬浮圆钮 + 淡入淡出动效 + 尊重系统减弱动效偏好）；
  - 群聊 `client/group/GroupChatPane.tsx` 仅用 `isAtBottomRef` 记录是否贴底，未暴露 React 状态也未渲染回底按钮。
- **需求规格**：
  1. 将 `client/chat/Stream.tsx` 中的 `ScrollToBottomButton` 抽离为公共组件 `client/chat/ScrollToBottomButton.tsx`，私聊与群聊共同复用。
  2. 在 `GroupChatPane.tsx` 中：
     - 新增轻量布尔状态 `nearBottom`（与 `isAtBottomRef` 同步），仅在状态翻转时 `setState`，避免滚动时高频重渲染；
     - 触发显示阈值：当距离底部超过 `80px` 且存在消息时平滑淡入展示「一键到底部」圆钮（悬浮于消息流底部居中偏上 `16px`，位于输入框上方，不遮挡消息点击）；
     - 当用户向上翻阅期间收到新消息时，可在圆钮右上角附带一个精致的 `colors.accent` 小圆点提示有新内容；
     - 点击按钮后调用 `scrollToEndNow(true)` 平滑滚动到底部，同时重置未读新消息圆点并恢复自动贴底跟随。
- **验收标准（AC）**：
  - [ ] 在群聊中向上滑动离开底部（> 80px）时，底部出现悬浮「一键到底部」按钮；贴底时平滑隐藏。
  - [ ] 点击按钮后平滑滚动到最底部，并恢复新消息自动跟随滚底。
  - [ ] 停留在上方阅读时若有新消息到达，按钮出现微弱新消息圆点提示，点击回底后消除。

---

### 2.9 群聊系统提示展示 Bot 名称而非原始 `botId`（P0）

- **现状根因**：
  - `server/group-orchestrator.ts:303` 在切换主控人时直接写入了原始 ID：`主控人已切换为 ${input.primaryBotId}`，导致界面显示「主控人已切换为 bot-mx5iqhl18qr1」；
  - 同文件 `server/group-orchestrator.ts:327` 在邀请成员时同样存在直接拼接原始 ID：`已邀请 ${botId}...`。
- **需求规格**：
  1. **服务端写入修复**：在 `server/group-orchestrator.ts` 中，所有生成 `kind: "system"` 提示消息的位置（切换主控、邀请成员、移除成员、唤醒成员等），统一通过 `bots.find(b => b.id === botId)?.name ?? botId` 解析为 Bot 的可读名称后再落盘。
  2. **前端历史消息兜底**：在 `client/group/GroupChatPane.tsx` 渲染 `kind === "system"` 系统提示气泡时，对已落盘的历史文本中出现的已知 `botId`（在 `botsById` 中可查到）自动替换为对应的 Bot 名称，使历史聊天记录中残留的 `bot-xxx` 也立即变为可读名称。
- **验收标准（AC）**：
  - [ ] 在群聊中切换主控人后，系统提示显示「主控人已切换为 产品总管」等可读名称，不再出现 `bot-xxx`。
  - [ ] 邀请成员等其他系统提示同样展示 Bot 名称。
  - [ ] 刷新后，此前已经落盘的「主控人已切换为 bot-mx5iqhl18qr1」等历史系统消息也能正确显示为对应 Bot 名称。

---

### 2.10 支持真实删除群聊与永久删除私聊（P0）

- **现状根因与技术边界**：
  - **群聊**：群聊数据完全由插件管理，存储在 `pluginDataPath()/group-rooms/<roomId>/` 及 `index.json`（`server/group-store.ts`），目前仅提供 `archived: true` 软归档，没有物理删除接口。
  - **私聊**：经核实 `@getpaseo/client/dist/index.d.ts`，Paseo 宿主客户端 SDK 的 `PaseoAgentHandle` 仅暴露 `archive()` 与 `detach()`，**不提供物理删除 Paseo 底层 Agent 数据库记录的 `delete()` API**。因此私聊的「永久删除」需在插件侧实现「彻底中止归档 + 清理全部插件关联数据 + 永久墓碑隐藏（不可恢复）」。
- **需求规格**：
  1. **群聊真实物理删除**：
     - 新增 RPC `groupDeleteRoomRpc`（`shared/rpc.ts` / `shared/group-room.ts`）与 `GroupStore.delete(roomId)`、`GroupOrchestrator.deleteRoom(roomId)`；
     - 服务端执行顺序：
       1. 立即拒绝新的群写入，等待在途任务登记新 Agent 后写入 `group-rooms/.deleting/<roomId>.json`；兼容读取旧群目录内的 `.deleting.json` 与 `.deleting`。中止并归档当前成员、已移除成员的历史主线与工作线程 Agent，仅忽略已确认不存在或已归档的错误，瞬时错误保留群数据以便重试。跨 Provider 换模须在宿主创建前持久登记预分配 ID，创建回执丢失也能恢复归档。
       2. 在群锁保护下重读最新归档清单，仅当全部 ID 均已确认归档时推进到 `removing`；并发新增 ID 须继续归档。从 `group-rooms/index.json` 原子移除该群索引，再递归物理删除磁盘目录；`removing` 残损目录不得读取正文或重建索引，清理失败隔离该群。仅在目录确认物理消失后删除外部阶段标记。恢复旧索引时不得删除无标记的完整群数据。
     - 客户端清理：清除该群的草稿、滚动记忆、右侧抽屉记忆与最后活动视图记忆；若当前正停留在该群，自动切离并刷新列表。
  2. **私聊永久删除**：
     - 若会话正在运行先中止，再调用 `agentHandle.archive()`；
     - 在插件配置中新增永久删除墓碑集合（如 `deletedChatKeys: string[]`，格式 `${hostKey}:${chatId}`，同时可尝试在 `agentHandle.setMetadata` 写入 `{ paseoBotsDeleted: true }` 双保险）；
     - 同步清理该私聊对应的全部插件关联数据：自定义标题（`chatTitles`）、该会话下的所有收藏书签（`bookmarks`）、草稿、滚动记忆与活动视图记忆；通过 `bots.chat.purge-history` 清理明文历史镜像并屏蔽晚到的镜像写入；
     - 携带来源历史创建 fork 或转交会话时，在工具挂载、工作区准备之后、宿主 Agent 创建之前复核磁盘永久墓碑及最新 `deletedChatKeys`。永久墓碑同时写入 `permanent: true` 和 `permanentlyPurged: true`。群 Bot 消息创建时固定记录 `sourceAgentId`，不随成员后续换模改变。
     - 所有私聊列表查询与渲染（包括融合流侧栏、经典模式侧栏、「显示已归档」展开态、以及「已归档」分组）均严格过滤掉已永久删除的会话，使其在 Bots 内彻底消失且不可恢复；
     - 若当前正停留在该私聊，自动切离。
  3. **交互入口与安全确认**：
     - **入口位置**：融合流模式侧栏（`StreamSidebar`）的群聊项与私聊项、以及经典模式侧栏（`BotSidebar`）的私聊项右键 / `...` 菜单中，在活跃态与已归档态均提供红色危险操作项「删除群聊」/「删除会话」（置于菜单底部并用分割线与「归档」区隔）。注：经典模式本身不展示协作群，故无需在经典模式新增群列表入口。
     - **二次确认弹窗**：点击删除必须弹出 `confirmDialog({ destructive: true })` 二次确认，明确区分「归档（可恢复）」与「永久删除（不可恢复）」：
       - 群聊提示：「永久删除协作群「{name}」？群内所有消息、线程记录和产出物索引将被彻底删除，无法恢复。」
       - 私聊提示：「永久删除会话「{title}」？该会话将从 Bots 中永久移除，并清理关联书签、自定义标题与草稿，无法恢复。」
- **验收标准（AC）**：
  - [ ] 点击群聊菜单「删除群聊」并确认后，群聊从列表立即消失，且磁盘 `group-rooms/<roomId>/` 目录与 `index.json` 记录被彻底物理删除，即使开启「显示已归档」也不再出现。
  - [ ] 点击私聊菜单「删除会话」并确认后，会话立即从列表移除，即使开启「显示已归档」也不再出现，且其书签、自定义标题与草稿同步被清除。
  - [ ] 取消确认弹窗时，不产生任何删除或归档副作用。
  - [ ] 删除当前正在查看的群聊或私聊后，界面自动安全切离，不出现报错或残留空白。

---

## 3. 建议的模块拆分与复用清单

| 模块 / 文件 | 改动内容 | 复用说明 |
|---|---|---|
| `client/chat/ScrollToBottomButton.tsx`（新建） | 从 `client/chat/Stream.tsx` 抽离悬浮回底按钮，支持可选 `hasUnreadDot` | 私聊与群聊共用 |
| `client/chat/TurnProgressRail.tsx`（新建） | 左侧用户消息进度导航轨组件（滚动联动、悬浮摘要、点击跳转与高亮） | 群聊优先接入，接口兼容私聊 |
| `client/lib/view-memory.ts`（新建） | 群聊右侧抽屉状态记忆 + Bots 宿主最后活动视图记忆（内存 + `DeviceStore`） | 跨组件卸载持久化 |
| `client/Markdown.tsx` & `client/web.ts` | 外部链接与本地路径识别/点击拦截、`[data-pbot-md]` 气泡排版美化 | 群聊与私聊共用 |
| `shared/rpc.ts` & `server/files.ts`（或新文件） | 新增 `openLocalPathRpc`，安全校验并用 `execFile` 打开本机文件 | 仅本机宿主执行 |
| `client/group/GroupChatPane.tsx` | 接入 `enableGenUi` + `GenUiBlock`、`GROUP_CONTENT_MAX_WIDTH`、气泡排版、进度轨、移除顶部双转圈条、抽屉状态记忆、一键到底部按钮、历史系统消息 `botId` 名称兜底 | 核心改动 |
| `client/group/GroupRightDrawer.tsx` | 成员卡片明面露出「查看本群执行记录」按钮，省略号菜单去重 | 核心改动 |
| `client/BotsSurface.tsx` & `StreamSidebar.tsx` & `BotDialogs.tsx` | 透传 `enableGenUi`、持久化恢复 `lastActiveView`、群聊/私聊菜单新增「永久删除」与二次确认及本地状态清理 | 核心改动 |
| `server/group-orchestrator.ts` & `server/group-store.ts` | 系统提示消息改用 Bot 名称；新增 `GroupStore.delete` 与 `GroupOrchestrator.deleteRoom` 真实物理删除群聊 | 核心改动 |
| `shared/bot.ts` & `shared/group-room.ts` & `shared/rpc.ts` | 新增 `groupDeleteRoomRpc`、私聊永久删除墓碑字段（`deletedChatKeys`）与 `openLocalPathRpc` | 契约定义 |

---

## 4. 非功能与测试红线

1. **测试环境隔离红线**：开发与回归验证插件时**必须使用 Paseo Dev 客户端**，严禁影响正在使用的 Paseo 正式环境。
2. **主题适配**：所有新增 UI 元素（进度轨、状态胶囊、执行记录微按钮、悬浮回底钮、排版增强样式）必须 100% 使用 Paseo 语义主题 Token，验证深色与浅色主题。
3. **自动化测试**：为以下关键逻辑补充单测/组件测试并通过全量 `npm test`：
   - 群聊开启/关闭 `enableGenUi` 时的分段与渲染；
   - 本地路径识别正则与 `openLocalPathRpc` 安全校验（无 shell 拼接、不存在路径报错）；
   - `view-memory` 的抽屉状态读写与切回恢复（含失效目标降级）；
   - `GroupRightDrawer` 成员卡片明面按钮渲染与省略号菜单去重；
   - `TurnProgressRail` 节点映射与点击回调、回底按钮显隐逻辑；
   - 切换主控/邀请成员系统消息显示 Bot 名称（含历史 `botId` 兜底替换）；
   - 群聊物理删除（目录与索引彻底清除）与私聊永久删除（墓碑过滤 + 书签/标题/草稿联动清理）。
