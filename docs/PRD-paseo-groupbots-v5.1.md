# paseo-groupbots v5.1 增量需求文档（群聊体验打磨与成员级模型切换）

- **项目路径**：`/Users/oxy/Documents/code/My/paseo-groupbots`
- **关联上游文档**：`docs/PRD-paseo-groupbots-v5.md`、`docs/PRD-paseo-groupbots-v4.md`
- **测试红线**：所有插件调试与回归验证必须在 **Paseo Dev 客户端**进行，严禁影响 Paseo 正式环境。

---

## 1. 背景与目标

v5.0 协作群上线后，实测暴露出七类影响日常高频使用的体验缺口：
1. **群聊输入框高度固定**：输入多行文字时不会随内容自动撑高，只能在一行高度内盲打。
2. **群聊消息气泡文字溢出**：长路径、长链接或宽 Markdown 内容会跨出气泡边框显示。
3. **群聊输入框能力落后于私聊**：不支持粘贴图片、上传文件、拖拽附件等私聊已具备的基础输入能力。
4. **群成员缺少独立模型调整入口**：建群时成员继承默认模型，但入群后无法针对当前群单独调整某个成员的模型与思考深度。
5. **切换会话丢失阅读位置**：切换到群聊时从第一句话（顶部）开始显示；切换到私聊时则总是重置到最后一句（底部），用户向上翻阅历史后再切回的位置无法保留。
6. **左侧边栏筛选 Tab 未持久化**：选中「群聊 / 私聊 / Needs you」后，切到原生 Paseo 再切回插件会重置回「全部」。
7. **输入框 `@` 候选浮层键盘导航不跟随滚动**：使用键盘上下方向键选择成员时，列表停留在顶部不会随当前选中项滚动，超出可视区的成员完全看不见，只能用鼠标手动滚动。

本次 v5.1 目标：一次性补齐上述七项体验，使群聊与私聊的**阅读体验、输入体验、位置记忆、键盘导航与导航状态保持**全面达到日常重度使用水准，同时提供**群内成员粒度**的独立模型切换能力。

---

## 2. 需求拆解与产品规格

### 2.1 修复群聊消息气泡文字溢出（P0 Bug）

#### 源码定位
- `client/group/GroupChatPane.tsx`：
  - 用户右侧气泡（第 584–615 行）：内层气泡容器未限制 `maxWidth: "100%"` / `overflow: "hidden"`，`<Text>` 缺少 Web 端强制断词折行样式，长文件路径、长 URL 或无空格长字符串会直接撑破气泡边界。
  - Bot 左侧气泡 `BotMessageBubble`（第 943–1025 行）：气泡容器缺少 `maxWidth: "100%"`、`minWidth: 0` 与 `overflow: "hidden"`；内部 `<Markdown>` 渲染长行内代码、长路径、长 URL、宽表格或长代码块时可能溢出气泡边框。

#### 产品规格
- **用户气泡 & Bot 气泡统一约束**：
  - 气泡外层与内层容器严格约束在最大宽度内（用户气泡 `maxWidth: "80%"`，Bot 气泡 `maxWidth: "85%"`，内层气泡 `maxWidth: "100%"`、`minWidth: 0`、`overflow: "hidden"`）。
  - 普通文本、长 URL、长文件路径、行内代码在 Web 端启用断词折行（如 `overflowWrap: "anywhere"` / `wordBreak: "break-word"`），严禁撑破气泡。
  - Markdown 代码块与宽表格保持在气泡边界内部横向滚动（对齐私聊 `Stream.tsx` / `Markdown.tsx` 行为），不得把整个气泡撑出可视区。
  - 窄屏或打开右侧抽屉（导致主聊区变窄）时，已有气泡能够随容器宽度重新折行且不溢出。

---

### 2.2 群聊输入框自适应高度 + 全面对齐私聊输入能力（P0）

#### 原则
> **私聊输入框有的能力，群聊输入框都应具备，唯独不包含「模型切换」（移至群成员列表）与单聊专属的 `ContextMeter`。**

#### 源码定位
- 私聊参考实现：`client/chat/Composer.tsx`、`client/chat/composer/height.ts`、`client/chat/composer/logic.ts`
- 群聊当前实现：`client/group/GroupChatPane.tsx`（第 799–870 行）、`shared/group-room.ts`（`groupSendRpc`）、`server/group-orchestrator.ts`（`send()`）

#### 产品规格
1. **动态自适应高度（复用 `useInputHeight`）**
   - 接入 `useInputHeight(inputRef, draft, minHeight, resolveMaxInputHeight(windowHeight), content())`。
   - 初始高度对齐私聊：Web `MIN_INPUT_HEIGHT_WEB = 46px`，Native `MIN_INPUT_HEIGHT_NATIVE = 30px`。
   - 随打字自动折行、Shift+Enter 换行、长文本粘贴平滑增高，最高至 `max(160px, 窗口高度 × 50%)`。
   - 达到上限后保持内部稳定滚动（挂载 Web 端 `dataSet={{ pbComposerInput: "true" }}`），无高度抖动；发送或清空后立即回落至初始高度；窗口宽度变化或右侧抽屉开关时自动重算高度。
2. **完整附件能力（粘贴图片 / 菜单上传 / 拖拽上传）**
   - **剪贴板粘贴图片**：接入 `listenForImagePaste`，在群聊输入框按 `Cmd/Ctrl+V` 粘贴截图/图片时，自动添加为待发送图片附件。
   - **附件按钮（`+`）**：在输入框底部左侧提供与私聊一致的 `AttachButton` 菜单——Web 端提供「添加图片」「上传文件」，移动端提供「粘贴文本」。
   - **拖拽文件上传**：接入 `listenForFileDrop`，将图片或文件拖入群聊区域即可添加为待发送附件。
   - **附件预览与管理**：复用 `AttachmentPill` / `PendingAttachmentPill`，展示缩略图、文件名与上传进度，支持点击放大预览与单个移除；附件未处理完成前防止重复/残缺发送。
   - **仅附件发送**：允许只发图片/文件不填文字（无正文时默认文案与私聊一致，如 `"See the attached files."`）。
3. **消息流附件渲染与后端透传**
   - 扩展 `GroupMessageSchema` 与 `bots.groups.send` 入参，支持携带附件（与私聊 `shared/attachments.ts` 的 `WireImage` / `WireAttachment` / `ComposerAttachment` 格式保持一致）。
   - `server/group-orchestrator.ts` 在分发用户消息给对应成员 Agent 时，无论该成员是首次启动（`startChat`）还是续聊（`ref.sendMessage`），均完整透传 `images` 与 `attachments`。
   - 群聊消息列表中的用户气泡同步展示已发送的图片缩略图（可点击预览）和文件/文本附件胶囊。
4. **输入与发送体验对齐**
   - 保留群聊现有的 `@成员` 候选菜单、主控 Bot 状态提示、非阻塞后台运行提示条。
   - 遵循用户发送快捷键设置（`useSendBehavior`）并兼容中文 IME 组合输入；发送失败时回填草稿文本与附件；草稿按群持久化。
   - **明确排除**：群聊输入框不放置 `ModelPicker` 和单聊 `ContextMeter`。

---

### 2.3 群成员独立模型切换（P0）

#### 核心规则
- **创建群 / 邀请成员入群**：成员默认使用该 Bot 自身的全局默认配置（`bot.provider` / `bot.model` / `bot.thinkingOptionId`），此时群内覆盖项为 `null`。
- **进入群后单独调整**：在右侧抽屉 **「成员（Members）」** Tab 的每个 `MemberCard` 内，直接提供与私聊一致的 `ModelPicker`（v4 已拍板的方向 C 交互：模型与思考深度双轨胶囊 + 模块化配置卡），支持对每个成员单独切换模型、思考深度甚至跨 Provider。
- **作用域严格隔离**：群内调整某成员模型**仅作用于当前群**（该成员的本群主线会话 + 该成员在本群承接的专员 Thread），**绝不修改**该 Bot 的全局设置，也不影响其他群或 1v1 私聊。

#### 状态流转与底层生效机制（对齐私聊）
在 `RoomMemberSchema`（`shared/group-room.ts`）中新增持久化字段 `modelOverride: ChatModelOverride | null`（默认 `null`），分两种场景处理：

| 场景 | 用户操作 | 系统行为 |
|---|---|---|
| **成员尚未在本群启动 Agent**（`member.agentId === null`） | 选择同/跨 Provider 模型、调整思考深度、或恢复默认 | 直接更新并持久化该成员的 `modelOverride`；待该成员后续首次被唤醒/触发 `startChat` 时自动按该 `modelOverride` 启动。 |
| **成员在本群已有活跃 Agent**（`member.agentId !== null`） | **同 Provider** 切换模型或思考深度 | 复用 `bots.chat.set-model` / `bots.chat.set-thinking` 原地切换该 `agentId`，并同步持久化更新 `member.modelOverride`（保证后续重启或新开 Thread 一致）。 |
| **成员在本群已有活跃 Agent**（`member.agentId !== null`） | **跨 Provider** 切换模型 | 沿用私聊确认弹窗提示（将携带上下文 Fork 新会话）；复用 `bots.chat.fork-with-model` 携带当前上下文 Fork 出新 `agentId`，并在服务端**原子更新** `room.members` 中该成员的 `agentId` 与 `modelOverride`，保留 `ROOM_ID_LABEL` / `ROOM_ROLE_LABEL` 标签，后续群消息无缝路由至新 `agentId`。 |
| **恢复 Bot 默认** | 在选择器中点选「恢复 Bot 默认（Bot default）」 | 清空 `member.modelOverride`（置为 `null`）；若已有活跃 Agent，则按该 Bot 全局默认配置执行原地切换或跨 Provider Fork。 |

#### 边界与保护
- **只读归档群**：群已归档（`readOnly`）时，成员卡片上的模型选择器展示当前模型但禁用切换。
- **运行中保护**：若某成员正在生成回复（存在 pending / activeTurn），允许查看当前模型；涉及跨 Provider Fork 时禁用或提示等待当前轮次完成后再切，避免打断正在执行的群任务。
- **专员 Thread 一致性**：当主控 Bot 在群内委派专员 Thread 给某成员时，启动 Thread Agent 同样应用该成员在当前群的 `modelOverride`（若未设置则沿用 Bot 默认）。

---

### 2.4 会话滚动位置记忆（群聊 + 私聊统一，P0）

#### 源码定位
- **群聊**（`client/group/GroupChatPane.tsx` 第 466 行）：`<ScrollView ref={scrollRef}>` 没有任何初始化滚底逻辑，也未监听 `onScroll` 记录阅读位置，仅在发送消息时（第 311 行）调用 `scrollToEnd`，因此每次切入群聊都停在顶部第一句话。
- **私聊**（`client/chat/Stream.tsx` 第 110–270 行）：虽然内部有 `savedScrollTop` 与 `nearBottomRef`，但仅存于组件局部 `useRef` 中；切换不同会话导致组件卸载重建后状态全部丢失，切回时必定被重新拉回底部最后一句。

#### 产品规格
- **跨挂载周期的会话滚动位置缓存**：按会话唯一 Key（群聊 `group:<roomId>`、私聊 `direct:<hostKey>:<botId>:<chatId>`）在模块级缓存（建议带容量上限，如最近 200 个会话 LRU）记录每个会话的滚动状态：`{ mode: "bottom" } | { mode: "offset", scrollTop: number }`（移动端/倒序列表同理记录对应偏移）。
- **统一行为规则（群聊与私聊一致）**：
  1. **首次打开某会话（无缓存记录）**：内容渲染完成后默认定位到**最新一条消息（底部）**，并标记为贴底态。
  2. **停留在历史位置（非贴底态）**：用户向上滚动离开底部后实时更新缓存为 `offset`；切去其他会话再切回本会话时，在消息列表加载与布局完成后恢复到离开前的滚动位置，不强制拉回顶部或底部。
  3. **停留在底部（贴底态）**：离开时若处于底部阈值内（如距底部 `<= 40px`），切回时保持贴底，直接看到最新消息（包含离开期间新增的消息）。
  4. **新消息到达与主动发送**：用户在当前会话处于贴底态时，新消息/流式输出自动跟随滚底；用户正在向上翻阅历史时，新消息到达不抢焦点、不强行拉底；用户主动发送消息时滚到底部并恢复贴底态。

---

### 2.5 左侧边栏筛选 Tab 持久化（P0）

#### 源码定位
- `client/group/StreamSidebar.tsx` 第 212 行：`const [filter, setFilter] = useState<StreamFilter>("all");` 使用纯组件局部状态，切到 Paseo 原生页面导致插件卸载再切回、或刷新页面时，都会重置为 `"all"`。

#### 产品规格
- 将左侧边栏的统一会话流筛选状态（`"all" | "needs_you" | "groups" | "direct"`）持久化存储至现有的客户端 UI 偏好（如 `listUi` / `useDeviceStorage`），默认值为 `"all"`。
- 用户点击切换「全部」「Needs you」「群聊」「私聊」任一选项后立即持久化。
- 切换到 Paseo 原生界面再切回本插件、切换会话、或重启/刷新客户端后，左侧边栏保持用户上次选中的筛选 Tab。

---

### 2.6 输入框 `@` 候选浮层（含斜杠命令菜单）键盘导航自动滚动跟随（P0）

#### 源码定位
- **群聊 `@` 菜单**：`client/group/GroupChatPane.tsx`（第 713–795 行）的 `<ScrollView>`（`maxHeight: 240`）未绑定滚动跟随逻辑，按 `ArrowDown` / `ArrowUp` 改变 `activeMentionBotId` 时列表不会滚动。
- **私聊 `@` 菜单**：`client/chat/composer/MentionMenu.tsx`（第 79–120 行）的 `<ScrollView>`（`maxHeight: 260`）存在完全相同的问题。
- **私聊 `/` 命令菜单**：`client/chat/composer/CommandMenu.tsx`（第 57–75 行）的 `<ScrollView>`（`maxHeight: 220`）同样缺少键盘导航跟随滚动。

#### 产品规格
- **键盘导航自动滚入可视区**：在群聊 `@` 菜单、私聊 `MentionMenu` 以及私聊 `CommandMenu` 中，当用户通过键盘 `ArrowUp` / `ArrowDown` 切换当前高亮项时，列表自动滚动确保该高亮项完整落在可视区域内（Web 端可使用 DOM 节点 `scrollIntoView({ block: "nearest" })`，Native/通用端可基于 `onLayout` 记录项的 `y`/`height` 并通过 `ScrollView.scrollTo` 调整偏移）。
- **首尾循环无缝跟随**：在第一项按 `ArrowUp` 循环跳到最后一项，或在最后一项按 `ArrowDown` 循环跳回第一项时，列表立即同步滚动到底部/顶部展示对应项。
- **避免与鼠标 hover 打架**：仅在键盘导航触发选中变化时执行自动滚动（如结合 `keyboardNavNonce` 触发），鼠标单纯 hover 停留在列表项上时**不**触发自动跳滚；且继续保持现有 `hoverGuardRef` 互斥机制，防止键盘滚动列表时静止鼠标意外抢回焦点。

---

## 3. 验收标准（Acceptance Criteria）

### A. 气泡文字溢出修复
- [ ] 在群聊发送超长文件路径（如 120+ 字符无空格路径）、超长 URL、长英文无空格字符串，用户右侧气泡内文字正常折行，绝不跨出气泡边界。
- [ ] Bot 回复包含长行内代码、长链接、代码块、宽 Markdown 表格时，文本折行、代码块/表格在气泡内横向滚动，均不跨出 Bot 气泡边框。
- [ ] 切换窗口宽度或展开/收起右侧抽屉时，已有消息气泡自适应重新折行，无横向溢出。

### B. 群聊输入框对齐私聊
- [ ] 群聊输入框初始高度为 Web `46px`（Native `30px`），输入多行文字、手动换行或粘贴长文本时随内容平滑增高，最高至 `max(160px, 窗口高度 × 50%)`；超出上限后内部稳定滚动无抖动；发送清空后立即恢复初始高度。
- [ ] 在群聊输入框按 `Cmd/Ctrl+V` 可直接粘贴剪贴板图片并展示缩略图胶囊，支持点击预览与删除。
- [ ] 点击输入框左侧 `+` 按钮可选择「添加图片」「上传文件」（移动端「粘贴文本」）；直接拖拽文件到群聊窗口可添加附件。
- [ ] 支持纯图片/纯文件发送（不输入文字）；发送后用户气泡正确展示图片缩略图与文件胶囊，且被路由到的 Bot 能实际读取到该图片/文件内容并作出正确回应。
- [ ] 群聊输入框内不出现模型选择器与单聊 ContextMeter；`@` 提及浮层与输入框增高、附件条共存时布局无遮挡、无错位。

### C. 群成员独立模型切换
- [ ] 新建群或邀请新成员进群时，各成员默认显示并运行其 Bot 全局默认模型。
- [ ] 打开右侧抽屉「成员」Tab，每个成员卡片均展示与私聊一致的模型/思考深度选择器（复用 `ModelPicker` 交互风格）。
- [ ] 对尚未发言的成员切换模型（含跨 Provider）后，`@` 该成员触发首次发言，实际运行模型与所选模型一致。
- [ ] 对已发言的成员执行同 Provider 换模型 / 调思考深度，原地生效且保留群内上下文；执行跨 Provider 切换，弹确认提示并携带上下文 Fork 成功，后续 `@` 该成员无缝续聊。
- [ ] 在群内修改成员模型后，检查该 Bot 的全局设置页、1v1 私聊及其他群，均未被修改；刷新页面或重新进入该群，群内成员模型配置保持持久化。
- [ ] 点选「恢复 Bot 默认」可清除群内覆盖并切回该 Bot 默认模型；归档群内模型选择器处于只读禁用态。

### D. 会话滚动位置记忆（群聊 + 私聊）
- [ ] **群聊首次进入**：从其他会话首次切入一个有多条历史消息的群聊，自动定位到最新一条消息（底部），不再停留在顶部第一句话。
- [ ] **群聊历史位置恢复**：在群聊 A 向上滚动停在中间某条历史消息，切去私聊或群聊 B，再切回群聊 A，恢复到之前停留的历史位置，不被重置到顶部或底部。
- [ ] **私聊历史位置恢复**：在私聊 A 向上滚动停在历史某处，切去其他私聊或群聊，再切回私聊 A，恢复到上次停留的滚动位置，不再强制重置到最后一句。
- [ ] **贴底态保持**：无论群聊还是私聊，离开时停在底部，切回后仍保持在底部并看到最新消息；用户主动发消息后自动滚底。

### E. 左侧边栏筛选 Tab 持久化
- [ ] 在左侧边栏选中「群聊」（或「私聊」「Needs you」），切换到 Paseo 原生界面（如原生会话/设置）后再切回本插件，左侧边栏仍停留在之前选中的「群聊」Tab，不再重置为「全部」。
- [ ] 刷新页面或重新打开 Paseo Dev 客户端后，左侧边栏仍记住上次选中的筛选 Tab。

### F. 输入框 `@` 提及 / `/` 命令浮层键盘导航自动滚动
- [ ] 群聊成员超过菜单可视区（`maxHeight: 240`）时，输入 `@` 并连续按 `ArrowDown` 向下选择，列表随当前高亮项自动向下滚动，底部的成员始终完整可见。
- [ ] 按 `ArrowUp` 向上选择或首尾循环跳转（首项按上键跳至末项 / 末项按下键跳回首项）时，列表立即滚动并完整展示目标项。
- [ ] 私聊 `@` 提及菜单（`MentionMenu`）与 `/` 命令菜单（`CommandMenu`）在候选项超出可视区时，同样支持键盘上下键自动滚动跟随。
- [ ] 鼠标指针静止停留在浮层上时按方向键滚屏，不会触发静止鼠标抢回高亮；用鼠标正常 hover 列表边缘项时，不会引发页面意外抖动或强行滚动。

### G. 环境与回归
- [ ] 全流程在 **Paseo Dev 客户端**验证通过，未改动或影响 Paseo 正式环境；既有单测及本次新增单测全部通过。
