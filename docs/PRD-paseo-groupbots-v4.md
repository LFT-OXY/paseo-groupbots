# paseo-groupbots v4 产品需求文档（PRD）

- **项目路径**：`/Users/oxy/Documents/code/My/paseo-groupbots`
- **视觉参考（已拍板方向 C）**：`/Users/oxy/Documents/code/My/paseo-groupbots/design/model-picker/dir-c.html`（汇总对比页：`design/model-picker/index.html`）
- **版本**：v4.0
- **状态**：已确认，待交接「全栈研发组 · 技术总管」实施
- **测试红线**：开发与联调验证**必须在 Paseo Dev 客户端中进行**，严禁影响正在运行的 Paseo 正式环境。

---

## 1. 背景与本次迭代目标

本轮 v4 迭代聚焦三个直接影响日常高频体验的问题：

1. **会话重命名（P0）**：多项目并行时，仅靠系统从首条 prompt 自动生成的截断标题难以分辨会话用途，需要支持用户自定义会话名称并在全局同步展示。
2. **模型选择器视觉与交互升级 · 方向 C（P0）**：当前会话底部的模型胶囊将超长模型名与思考强度硬拼为单行，导致双重省略号截断（如 `Gemini 4 Neon · gemini-ch... · X...`）；右侧 Bot 设置页的模型配置是 3 个朴素原生下拉框，与会话界面割裂。本轮按用户拍板的**方向 C（双轨微胶囊 + 模块化配置卡）**统一升级。
3. **修复「会话进行中打开 Bot 设置面板导致聊天区抽搐」Bug（P0）**：当会话处于 `running` / `initializing` 状态且存在折叠态长消息时，打开右侧 Bot 设置面板（中间列宽收窄约 320px）会触发中间聊天界面持续上下抽搐，直到回复结束才停止。

---

## 2. 功能与修复详细规格

### 2.1 P0：会话重命名

#### 技术边界与存储方案
- `@getpaseo/client` 的 `PaseoAgentHandle` 不提供原生 `setTitle` 方法（仅 `WorkspaceHandle` 有 `setTitle`）。
- 因此采用插件自身持久化为主存储：
  - 在 `shared/bot.ts` 的 `BotListUiSchema` 新增字段：`chatTitles: z.record(z.string(), z.string()).default({})`，键格式统一为 `${hostKey}:${chatId}`（通过纯函数 `chatTitleKey(hostKey, chatId)` 生成，避免跨宿主机冲突）。
  - 通过现有 `updateUi` 机制实现乐观更新与持久化（`mergeSidebarUi` 自动保留 `chatTitles`）。
  - 统一封装 `resolveChatTitle(input: { hostKey: string; chatId: string | null; nativeTitle?: string | null; chatTitles?: Readonly<Record<string, string>>; fallback: string }): string`：
    - 优先级：**自定义名称（trim 非空） > `displayTitle(nativeTitle)` > `fallback`（"新会话"）**。
    - 长度限制：复用 `MAX_TITLE_CHARS`（与 Paseo 标题上限一致），保存前 trim。
    - 恢复默认：用户在重命名弹窗中**清空输入并提交**（或点击「恢复默认名称」操作）时，删除 `chatTitles[key]`，自动回落为系统原生标题。
  - 可选辅助同步：若宿主机支持 `entityMetadata`，保存时可异步尝试 `agent.setMetadata({ botChatTitle: name || null })`（fire-and-forget，失败静默忽略，绝不阻塞 UI）。

#### 交互入口
1. **侧边栏会话菜单（`⋮`）**：
   - 在 `client/BotDialogs.tsx` 的 `chatMenuEntries` 中新增「重命名会话」（图标 `Pencil`），放在菜单顶部易达位置。
   - 点击弹出复用现有 `RenameDialog`（标题：`重命名会话` / `Rename chat`；输入框预填当前展示名称，支持回车提交；允许留空以恢复默认标题，或提供显式清空/恢复默认按钮）。
   - 已归档会话同样允许重命名，方便归档检索。
2. **聊天顶部 Header 快捷入口**：
   - 在 `client/ChatPane.tsx` 的 `Header` 中，当 `chatId !== null` 时：
     - 桌面端：hover 会话标题时显示轻量 `Pencil` 编辑图标（或点击/双击标题触发），点击打开同一重命名弹窗；
     - 移动端：保持通过菜单入口操作，不拥挤 Header。
   - 新建未发送的空草稿（`chatId === null`）不显示重命名入口。

#### 全局统一渲染位置
以下所有展示会话标题的位置必须统一走 `resolveChatTitle`：
- 左侧边栏会话列表（`client/BotSidebar.tsx` → `ChatRow`）
- 聊天顶部 Header（`client/ChatPane.tsx` → `Header`）
- 委派子会话条（`client/ChatPane.tsx` → `DelegationsBar`）
- 来源面包屑（`client/ChatPane.tsx` → `SourceBreadcrumbBar`）
- 书签面板中的会话标题、复制完整聊天记录（`chatTranscript`）及归档撤销条（`archiveUndo`）

---

### 2.2 P0：模型选择器美化（已拍板方向 C：双轨微胶囊 + 模块化配置卡）

> **视觉基准**：严格参考 `/Users/oxy/Documents/code/My/paseo-groupbots/design/model-picker/dir-c.html` 与 `unslop-review.md`，全部颜色走 Paseo 语义色与 `nativeTokens(colors)`（自动适配浅色/深色主题），严禁硬编码固定配色，严禁使用渐变、霓虹外发光与 `Sparkles` 图标。

#### 场景 A：会话界面底部工具栏（`client/chat/composer/ModelPicker.tsx`）
1. **触发区：左右独立双轨微胶囊**
   - **左轨 · 模型胶囊**：
     - 展示：服务商几何单字母微标（或状态点）+ **精简后的模型主名**（去除冗余日期/子标识，如 `Gemini 4 Neon · gemini-check-2026` 拆分为主名 `Gemini 4 Neon`，副标识仅在弹层与 Tooltip 中展示）+ 展开箭头。
     - 覆盖态指示：当当前会话的模型或服务商与 Bot 默认不同时，胶囊边框/圆点采用 `colors.accent` 轻量提示；Tooltip 显示完整「服务商 · 模型全称 · 当前是否临时覆盖」。
   - **右轨 · 思考档位胶囊**（仅当当前模型存在 `availableThinking.length > 0` 时显示）：
     - 独立微胶囊，展示 `4 格思考深度阶梯指示器` + 等宽/固定短标签（`默认` / `Low` / `Med` / `High` / `XHigh`）。
     - `flexShrink: 0`，**永不截断、永不折行**；在窄宽窗口或打开右侧 Bot 设置面板时，优先收缩左侧模型胶囊宽度，强制保护思考胶囊完整可读。
   - 切换中（`switching`）或快照加载中（`snapshotPending`）在对应胶囊内显示克制的 `ActivityIndicator`，禁用重复点击。
2. **左轨弹层 · 模型选择面板**（桌面端宽约 `344px` Popover / 移动端 Modal）
   - **顶部覆盖态条**：当处于非 Bot 默认配置时，顶部显示轻量提示条，支持一键「恢复 Bot 默认」（同服务商原地切回；跨服务商按原确认逻辑执行）。
   - **轻量搜索框**：模型总数 > 6 时展示（或常驻顶置），支持按模型名/ID/服务商即时过滤，无匹配时显示空态提示。
   - **当前服务商区块**：清晰分组标题 + 模型列表；每行分为「模型主名 + 等宽副标识（如有）」两层，右侧展示「Bot 默认」微标签与选中勾选。点击直接原地切换（沿用 `chatSetModelRpc`）。
   - **其他服务商区块**：默认折叠，展开后按服务商分组，顶部附带清晰提示条说明「切换其他服务商将携带上下文新建续聊（Fork）」，点击走既有二次确认与 `chatForkWithModelRpc` 流程。远端宿主机沿用不支持提示。
3. **右轨弹层 · 思考强度直切菜单**（桌面端宽约 `208px` 轻量 Popover / 移动端 Modal）
   - 展示 `默认` + 所有可用档位，每项附带 4 格阶梯深度指示与选中态，点选即刻生效（沿用 `chatSetThinkingRpc`），一步完成高频切换。
   - 两个弹层互斥打开，点击外部区域或按 `Esc` 关闭。

#### 场景 B：右侧 Bot 设置面板（`client/panel/AgentSections.tsx` → `ModelSection`，宽约 320px）
替换掉原有的 3 个平铺 `<SettingsSelect>` 下拉框，与方向 C 保持统一视觉语言：
1. **模型摘要配置卡**：
   - 卡片内展示当前已选服务商微标 + 服务商名 + 模型主名 + 模型 ID 副文本，右上角提供「更换模型」按钮。
   - 点击「更换模型」后就地平滑展开（或弹出）同源搜索 + 服务商分组模型列表，选中后直接调用 `onPatch({ provider, model, modeId, thinkingOptionId: null })` 并收起。
2. **独立思考强度配置卡**（当前模型支持思考选项时显示）：
   - 与方向 C 统一的档位选择控件（支持 `默认` + 各档位 + 深度阶梯/清晰选中态），单步点选即触发 `onPatch({ thinkingOptionId })`。
3. **高级选项折叠区**：
   - 保持现有 `AdvancedToggle` 折叠「宿主机（Host）」与「代理配置（Agent profile）」，不破坏原有功能。

---

### 2.3 P0 Bug 修复：会话进行中打开「Bot 设置」导致聊天界面抽搐

#### 根因分析（源码已定位）
打开右侧「Bot 设置」后中间列收窄约 `320px`，触发两重布局震荡：
1. **主因：`UserMessage` 折叠重测 × 垂直滚动条开关死循环**（`client/chat/stream/rows.tsx:238-255`）
   - `onMeasureBoxLayout` 只要检测到 `width !== prevWidth` 且消息处于折叠态，就会调用 `setRemeasuring(true)` 取消 `numberOfLines` 展开全文重测。
   - 会话运行中时，底部 `WorkingIndicator`（24px）与流式步骤把列表总高度推至滚动条出现/消失临界点：展开全文 → 出现滚动条（内容区再窄 ~15px）→ `width !== prevWidth` 再次触发 → 重测结束折回 6 行 → 滚动条消失（内容区又宽 +15px）→ 再次触发 `setRemeasuring(true)`，形成无限震荡。
   - `ChatStream` Web 端 `<ScrollView>` 未配置 `scrollbar-gutter: stable`。
2. **放大器：`Stream.tsx` Web 端三路无防抖贴底滚动**（`client/chat/Stream.tsx:192-239`、`client/web.ts:238-249`）
   - `onContentSizeChange`、`onLayout`、`watchWebListSize`（`ResizeObserver`）同步高频调用 `scrollWebListToEnd`，没有任何帧合并（`requestAnimationFrame`）或高度变化守卫。

#### 根治改造要求
1. **修复 `UserMessage` 宽变重测策略**（`client/chat/stream/rows.tsx`）：
   - **禁止在容器变窄时触发 `setRemeasuring(true)`**：已超过阈值被折叠的消息在容器变窄时只会折成更多行，绝不可能低于阈值。
   - 仅当容器宽度**显著增大**（例如 `width > prevWidth + 24`）时才允许触发重测，并增加冷却防抖（如 150ms）与单次重测锁，杜绝临界宽度下的来回抖动；更优做法是在 Web 端使用隐藏镜像节点测高，完全不在可见 DOM 中取消 `numberOfLines` 撑开布局。
2. **稳定聊天列表滚动条槽位**（`client/web.ts` & `client/chat/Stream.tsx`）：
   - 参照 `ensureComposerScrollbarStyle` 方案，为 `ChatStream` Web 端滚动容器注入 `scrollbar-gutter: stable`（仅作用于聊天流容器），彻底消除滚动条出现/消失引起的 `clientWidth` 跳变。
3. **合并 Web 端贴底滚动调度**（`client/web.ts` & `client/chat/Stream.tsx`）：
   - `watchWebListSize` 与 `Stream.tsx` 的贴底逻辑通过 `requestAnimationFrame` 合并同帧内的多次触发，且记录上一次 `scrollHeight` / `clientHeight`，无实际尺寸变化时不重复强写 `scrollTop`。
4. **实测排查兜底**：
   - 在 Paseo Dev 客户端复现「存在折叠态长用户消息 + 会话运行中 + 反复开关右侧 Bot 设置面板」场景，确认中间列（Header / Stream / Composer）全程零抖动；若复现中发现 `BotsSurface` `onLayout` 或 `WorkingIndicator` 存在额外触发源，一并修复。

---

## 3. 验收标准（Acceptance Criteria）

### AC-1：会话重命名
- [ ] 在左侧边栏会话 `⋮` 菜单点击「重命名会话」，输入新名称回车保存后，侧边栏、顶部 Header、委派/来源条、书签与复制聊天记录均立即显示新名称，刷新页面后持久化保留。
- [ ] 在桌面端聊天顶部 Header 点击重命名入口可正常修改；清空名称提交后恢复系统原始标题。
- [ ] 同一宿主机下多个 Bot 及跨宿主机同名会话互不串名；新建空草稿（`chatId === null`）不出现重命名入口。
- [ ] 单元测试覆盖 `resolveChatTitle` 优先级、空值恢复默认、`BotListUiSchema` 兼容旧数据解析。

### AC-2：模型选择器（方向 C）
- [ ] 会话底部工具栏拆分为「模型胶囊」与「思考档位胶囊」双轨：在超长模型名（如 `Gemini 4 Neon · gemini-check-2026`）+ `XHigh` 场景下，仅模型主名优雅截断，思考档位永不截断为 `X...`。
- [ ] 打开右侧 Bot 设置面板导致中间列变窄时，底部双轨胶囊仍保持单行不折行、思考胶囊完整可见。
- [ ] 模型弹层支持搜索过滤、当前服务商原地切换、跨服务商折叠分组 + Fork 提示与二次确认、非默认态一键恢复 Bot 默认；思考弹层支持一步直切档位，两弹层互斥且支持点击外部/`Esc` 关闭。
- [ ] 右侧 Bot 设置面板 `ModelSection` 升级为模型摘要卡（点击展开搜索/分组选择）+ 独立思考强度配置卡，保留高级选项（宿主机/代理配置）折叠功能。
- [ ] 全量移除 `Sparkles` 图标、渐变与硬编码色值，在 Paseo 浅色与深色主题下视觉对比度、边框与悬停态均正常。
- [ ] 既有 `tests/model-picker.test.ts` 与 `tests/session-model.test.ts` 全量通过并补充新交互用例。

### AC-3：运行中打开 Bot 设置抽搐修复
- [ ] 构造复现场景（含折叠态长用户消息 + 正在运行中的会话），在 Paseo Dev 客户端反复打开/关闭右侧 Bot 设置面板及拖拽列宽，中间聊天区域全程稳定无上下抽搐、无闪烁。
- [ ] 折叠态长消息在窗口**拉宽**至不再超阈值时仍能正确取消折叠按钮；在窗口**变窄**时不发生全文闪现撑开。
- [ ] 补充针对 `UserMessage` 宽度收窄不触发重测、以及 `watchWebListSize` 帧合并的单元测试。

### AC-4：通用质量门禁
- [ ] `npm test`（或项目现有测试脚本）与 TypeScript 类型检查全量通过。
- [ ] `design/` 目录下原型文件不打包进生产插件产物（或按仓库规范处理）。
- [ ] 仅在 Paseo Dev 客户端验证，未触碰正式环境配置与数据。
