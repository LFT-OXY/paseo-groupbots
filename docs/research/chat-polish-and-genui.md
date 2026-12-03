# paseo-groupbots 插件融合与兼容深度调研：Chat Polish 与 GenUI

> 调研日期：2026-12-02  
> 目标项目：`/Users/oxy/Documents/code/My/paseo-groupbots`（`@oliexe/paseo-bots` v0.3.1，SDK `@getpaseo/plugin@0.16.0`）  
> 调研对象：
> - `lthieu96/paseo-chat-polish`（v0.19.0）
> - `anh-chu/paseo-plugin-genui`（v0.3.3）

---

## 一、核心结论摘要

1. **`paseo-chat-polish` 无法直接作用于 `paseo-groupbots` 自研会话窗口，但可按层原生融合。**
   - `chat-polish` 的实现由两部分组成：官方 SDK 的 `TimelineTransformer / TimelineRenderer`（仅在 Paseo 原生聊天流运行），以及 Web/Desktop 端基于 `MutationObserver` + `<style>` 注入的 DOM 重绘层（强耦合 Paseo 私有 `data-testid`）。
   - `paseo-groupbots` 拥有独立的 `ChatStream` 渲染管线（`client/chat/Stream.tsx` + `stream/model.ts` + `stream/rows.tsx`），不会触发其他插件的 Transformer，也缺少 Paseo 原生 `data-testid`。
   - **融合策略**：不照搬 DOM 劫持，而是将 `chat-polish` 最具价值的视觉与交互能力（安静单列排版、步骤合并与淡化、密度调节、长消息折叠、统一工具详情容器、划词快捷菜单、加载器与微动效）原生内化到 `Stream.tsx` / `rows.tsx` / `ui.tsx` 与设置项中，完整保留 Bots 独有的交互卡片、书签、引用、语音播报、多 Agent 协作与页内搜索高亮。

2. **`paseo-plugin-genui` 在 `paseo-groupbots` 会话中显示原始字符串的根因有两层：**
   - **根因 A（客户端 Transformer 链绕过）**：`genui` 在客户端注册了针对 `assistant_message` 的 `TimelineTransformer`（`index.client.tsx:28`），将含 ```` ```ui ```` / ```` ```app ```` 代码块的消息拆分为 `genui-block` 和 `genui-text`。而 `paseo-groupbots` 的 `useChat.ts` 直接拉取 daemon 的 `projected` timeline，经 `stream/model.ts` 交给 `client/Markdown.tsx`（`@getpaseo/plugin/client/ui` 的 `<Markdown>`）渲染，**完全绕过了 Paseo 宿主的 Transformer/Renderer 管线**，导致 DSL 代码块被原样当成字符串渲染。
   - **根因 B（跨插件 `plugin` 条目硬过滤）**：对于 `genui` 通过 `render_ui` 工具或 `/genui-demo` 直接写入 daemon timeline 的 `type: "plugin"` 条目，`paseo-groupbots/client/chat/stream/model.ts:226` 存在硬过滤 `if (item.pluginId !== PLUGIN_ID) break;`（`PLUGIN_ID = "paseo-bots"`），导致 `pluginId: "genui"` 的记录被静默丢弃。
   - **副作用放大**：`genui/index.server.ts:79` 的 `server.before("agent.create")` 是全局 daemon 钩子，开启 `genui` 后新建的 Bot 会话也会被注入 GenUI 系统提示词，导致 Bot 主动输出 ```` ```ui ```` 原始字符串却无法渲染。

3. **`paseo-groupbots` 新增「启用/兼容 GenUI 渲染」设置开关的可行性与推荐方案：**
   - **方案 A（直接调用/复用宿主插件渲染器）**：**不可行**。核查 `@getpaseo/plugin@0.16.0` SDK 类型定义，Paseo 未暴露跨插件调用 `TimelineRenderer` / `TimelineTransformer` / 他人 RPC 的 API，也未暴露可嵌入插件页面的宿主 `AgentStream` 组件。
   - **方案 B（全量内嵌 GenUI 客户端+服务端）**：技术上可行（`genui` 为 Apache-2.0 协议且零第三方图表库依赖），但代码体量达 ~3.2 万行且需在 `paseo-groupbots` 服务端复制 20+ 个文件/Git/网络代理 RPC，维护与安全面成本偏高。
   - **推荐方案 C（分层混合方案）**：
     - **Phase 1（低成本止血 + 体验闭环）**：在 `BotListUiSchema` 新增 `genUiMode` / `enableGenUi` 设置；`stream/model.ts` 识别 ```` ```ui ```` / ```` ```app ```` 及 `pluginId === "genui"` 节点；对 ```` ```app ```` 在 Web/Desktop 直接提供受控沙箱 `iframe`（`sandbox="allow-scripts"` + 断网 CSP）渲染，对 ```` ```ui ```` 提供结构化占位卡片 +「在 Paseo 原生视图打开（查看完整 GenUI）」一键跳转（复用 `navigation.openAgent`）。
     - **Phase 2（按需演进，完整内嵌纯前端引擎）**：以 Apache-2.0 合规方式引入 `genui` 的 `shared/core` 编译器与纯交互/可视化组件子集（无需服务端 RPC 即可覆盖 ~70+ 个常用组件），数据类组件（`Load`/`Changes`/`WebSearch`）降级提示或由 `paseo-groupbots` 服务端提供最小受控只读 RPC。

---

## 二、`paseo-chat-polish`（v0.19.0）深度分析与融合建议

### 2.1 扩展机制拆解

`paseo-chat-polish` 采用**「官方插件扩展点 + Web 端 DOM/CSS 侵入式重绘」双轨架构**：

| 机制层 | 关键源码路径 | 实现方式与作用范围 |
|---|---|---|
| **Timeline 转换与自定义行渲染** | `index.client.tsx:215-268`, `client/views.tsx`, `client/steps.ts` | 注册 6 个 `addTimelineTransformer`（拦截 `tool_call`、`reasoning`、`assistant_message`、`todo`、`error`、`compaction`）和 9 个 `addTimelineRenderer`（`chat-polish-tool / plan / thought / todo / notice / images / steps / recap / html`）。跨平台（Web/Desktop/Mobile）生效，但仅作用于 Paseo 原生聊天流。 |
| **步骤合并引擎** | `client/steps.ts:135-230`, `index.client.tsx:287-308` | 因为 `TimelineTransformer` 一次只能看到单条 item，`chat-polish` 额外调用 `client.paseo.agents.ref(id).timeline` 订阅每个打开会话的完整时间线，在内存中计算连续的思考+工具调用区段（`stepRuns`），让首条 item 返回 `steps` 合并行、其余 item 返回 `{ items: [] }` 移除。 |
| **Web/Desktop DOM & CSS 注入** | `client/web/restyle.ts`, `restyle-css.ts`, `rich-text.ts`, `selectors.ts`, `window.ts` | 仅在 `Platform.OS === "web"` 运行。通过 `MutationObserver`（`watchDom`）扫描 Paseo 私有 `data-testid`（如 `assistant-message`、`user-message`、`tool-call-badge`、`turn-summary`、`scroll-to-bottom-button`）和 `.enrm-text` / `[data-paseo-markdown-tag]`，给节点打上 `data-cp-*` 属性，并向 `document.head` 注入大型 CSS 样式表；同时读取 `:root` 的 `--colors-*` 变量同步主题色。 |
| **交互增强脚本** | `client/web/user-messages.ts`, `selection-copy.ts`, `user-markdown.ts`, `image-stacks.ts`, `file-chips.ts`, `composer-mentions.ts` | 在 Web DOM 上实现：长用户消息 6 行渐隐折叠、划词弹出 `Copy (Text / Markdown) | Quote` 悬浮条、用户消息内代码块重绘、多图堆叠展开、文件路径图标 chip、原生菜单动画劫持（`Element.prototype.animate` 截断为 40ms）。 |
| **主题与设置面板** | `client/theme-registry.ts`, `client/dashboard.tsx`, `shared/timeline.ts` | 通过 `addTheme` 注册 Mariana / Ivory / Parchment / macOS / Iris / Dusk 等主题；通过 `addScreen` + `addSidebarHeaderItem` 提供带实时预览的 Dashboard，配置通过 `defineSettings` 持久化在 daemon。 |

### 2.2 核心视觉样式与交互效果清单

基于 `client/web/restyle-css.ts`、`client/web/rich-text.ts`、`client/views.tsx`、`shared/timeline.ts` 整理：

1. **消息气泡（User Message）**：
   - 气泡最大宽度限制在 `max(60%, min(100%, 360px))`（`restyle-css.ts:520`），内边距收紧为 `10px 14px`，支持 `corner-shape: squircle` 超椭圆圆角。
   - **附件分离**：图片缩略图（单图 `240x160`，多图 `104x104`）与文件卡片右对齐独立堆叠在气泡上方，气泡只包裹文本（`restyle-css.ts:523-536`）。
   - **长消息折叠**：超过 9 行时折叠至 6 行并带平滑渐隐遮罩（`linear-gradient` 多段插值避免断层），点击气泡展开/收起（框选文字不触发）（`user-messages.ts`）。
   - **用户消息内代码格式化**：识别用户发送文本中的围栏代码块和行内代码并按代码样式渲染（`user-markdown.ts`）。

2. **正文排版与富文本变体（Rich Text）**：
   - 统一 `line-height: 1.6`，通过 CSS 变量精准控制垂直节奏（`density`: `compact` / `normal` / `spacious`，控制段落间、消息与步骤间、轮次间留白，`restyle-css.ts:538-555`）。
   - 支持 8 类 Markdown 元素的 3–4 套可选视觉风格（`rich-text.ts`）：引用块（左竖线/引号卡片/缩进）、表格（边框/斑马纹/极简/网格）、代码块（顶栏语言条/浮动角标/无背景带行号）、行内代码（底色/暖色无底/细描边）、标题、列表与任务勾选框、Callout 提示框、分割线。
   - 支持界面字距（`uiTracking`）与代码字距（`codeTracking`）微调（`-5% ~ +10%`）。

3. **工具调用与步骤合并（Tool Calls & Merged Steps）**：
   - **单行化设计**：`[图标] [动词] [目标/路径(中间截断)] [耗时/元信息(等宽数字)] [悬停显露的右箭头]`（`views.tsx:287-335`）。
   - **视觉降噪（Steps Strength）**：空闲/已完成步骤支持 `dim(0.30) / faded(0.45) / soft(0.65) / full(1.0)` 四档透明度，悬停、展开或运行中恢复 100%，让用户注意力集中在对话正文；失败行保持红色状态但同样遵循降噪强度。
   - **连续步骤合并**：将两段回复之间的连续 `reasoning` + `tool_call` + `todo` 折叠为单行摘要（如「修改了 1 个文件并运行了 1 条命令」），展开后带左侧竖线导轨（rail）逐条展示；运行中用 `useSteady` 防抖平滑切换当前步骤文案。
   - **统一详情容器**：暗色主题下代码块/终端输出/Diff 坐落在比页面深 14% 的「下沉槽（`--cp-sunken`）」内，1px 细规则线（`--cp-rule`）描边，支持 Diff 自动换行开关（`diffWrap`）和双向合并滚动条。

4. **思维链（Reasoning / Thought）**：
   - 独立行 `Brain` 图标 + `Thinking / Thought`，默认折叠（可配置跟随宿主/默认折叠/默认展开），展开后以左侧 1px 细导轨 + 段落间距渲染（`views.tsx:722-751`），区别于 `paseo-groupbots` 当前把它包装成普通 `ToolCallRow(name="thinking")` 的做法。

5. **动作栏、划词悬浮条与微动效**：
   - **划词菜单**：在助手回复中选中文本，上方自动弹出 `Copy: Text | Markdown | Quote` 悬浮条，点击 `Quote` 直接以 Markdown 引用插入当前面板输入框（`selection-copy.ts`）。
   - **回到底部按钮**：从 Paseo 原生 48px 大圆球收紧为 36px 带细边框的轻量悬浮按钮（`restyle-css.ts:256-261`）。
   - **多样式加载器**：提供 7 种纯 CSS 合成器动画加载器（`dots / sparkle / spokes / dotring / orb / matrix / snake`），支持 `prefers-reduced-motion`（`restyle-css.ts:15-50`）。
   - **微交互**：按钮按压 `scale(0.97)` 反馈、新生成行 `4px` 上浮淡入（历史记录无动画）、轮次末尾时间戳/操作栏收紧并消除多余占位。

### 2.3 在 `paseo-groupbots` 自研 `ChatStream` 中的融合方案

`paseo-groupbots` 的会话渲染架构（`Stream.tsx` → `stream/model.ts` → `stream/rows.tsx` → `stream/ui.tsx` → `Markdown.tsx`）本身高度模块化，**非常容易在不破坏既有功能的前提下吸收 `chat-polish` 的精华**：

| 融合能力 | `paseo-groupbots` 落点文件 | 具体融合做法 | 与原有功能的兼容保障 |
|---|---|---|---|
| **步骤降噪 + 统一步骤合并** | `client/chat/stream/model.ts` (`groupToolRows`), `rows.tsx` (`ToolActivityGroup`, `ToolCallRow`, `ThoughtRow`) | 1) 扩展 `groupToolRows`：当前仅折叠连续 `>=3` 个成功 `tool`（`model.ts:251`），可将连续 `thought` + `tool`（以及可选的 `todo`）合并为统一摘要行（保留 `proposal`/`appSignIns`/`sources`/`error`/`plan` 不被折叠的既有安全规则）。<br>2) 为空闲步骤行增加 `faded`（0.45–0.65）默认透明度，hover/展开/running 恢复 1.0。 | 严格保留 `ProposalCard`、`ConnectCard`、`InteractionCard`、`HandoffCard`、`RoutineRunCard`、`SourceCards`、`PlanCard` 独立展示不被吞并。 |
| **独立思维链样式** | `client/chat/stream/rows.tsx` (`ThoughtRow`) | 不再复用 `ToolCallRow(name="thinking")`，改为专用轻量化 `ThoughtRow`：展开态使用 1px 左侧导轨 + 柔和正文色 + 段落间距，流式输出保留 `useRevealedText`。 | 与现有 `findRows`（搜索匹配）和 `retainLayout` 保持完全兼容。 |
| **用户气泡精致化与折叠** | `client/chat/stream/rows.tsx` (`UserMessage`) | 1) 限制气泡最大宽度（桌面端 `60%`，最小 `360px`），内边距收紧为 `10px 14px`。<br>2) 将 `images`/`files` 从气泡内移出，右对齐独立堆叠在文本气泡上方。<br>3) 纯文本超过 ~9 行时提供 6 行折叠+渐隐与「显示完整消息」切换（注意保留 `cardReply` 的「显示原始回复」按钮）。 | 完整保留 `UserMessage` 的 hover 时间戳、复制、引用（`onQuote`）、收藏书签（`onBookmark`）、图片 Lightbox 和交互卡片回执展示。 |
| **排版密度与视觉层级** | `client/chat/stream/model.ts` (`gapBetween`), `Stream.tsx`, `stream/ui.tsx` | 1) 在 `BotListUiSchema` 新增 `density: "compact" \| "normal" \| "spacious"`，动态驱动 `gapBetween` 与行内 padding。<br>2) 统一工具详情与代码块下沉底色（`sunken`）与细描边，支持 Diff 换行开关。<br>3) 将 `ScrollToBottomButton` 从 48px 优化为 36px 细描边悬浮按钮，优化 `WorkingIndicator` 动画。 | 不影响 `Stream.tsx` Web 端精密的 `olderAnchor` 锚点防抖滚动补偿逻辑与 `visible` 状态恢复逻辑。 |
| **富文本排版与代码块美化** | `client/Markdown.tsx`, `client/web.ts` | `Markdown.tsx` 底层直接调用 `@getpaseo/plugin/client/ui` 的 `<Markdown>`。可在外层包裹带专属 `dataSet={{ pbotMd: "" }}` 的 `<View>`，在 Web 端通过 `ensureStyle` 注入作用域限定在 `[data-pbot-md]` 内的轻量排版 CSS（行高 1.6、表格圆角、引用左竖线、代码块语言条），避免全局样式污染。 | 不影响 Paseo 其他页面；移动端自然回退到原生 `<Markdown>` 样式。 |
| **划词快捷操作条** | `client/chat/Stream.tsx` / 新增 `client/chat/stream/SelectionMenu.ts` | Web 端监听 `[data-pbot-assistant]` 容器内的文本选区，弹出「复制文本 / 复制 Markdown / 引用回复」悬浮条；点击「引用回复」直接复用 `ChatPane.tsx` 已有的 `onQuote` / `useDraft` 逻辑插入输入框。 | 与现有单条消息动作栏的 `Reply`（整条引用）互补，形成「整条引用 + 划词局部引用」双能力。 |

### 2.4 `paseo-chat-polish` 现有实现的痛点与可优化点

从源码实证来看，`paseo-chat-polish` 虽视觉打磨极细，但存在以下显著工程与体验痛点，`paseo-groupbots` 融合时应主动规避：

1. **强耦合宿主私有 DOM 结构，升级脆弱性高**：`selectors.ts`、`restyle-css.ts`、`window.ts` 大量依赖 Paseo 未公开的 `data-testid`、子元素顺序（如 `> div:nth-child(2)`）和 `.enrm-text` 内部结构，其作者在 `README.md` 和源码注释（`ponytail:`）中亦多次预警 Paseo 版本升级会导致样式静默失效。`paseo-groupbots` 掌控自己的组件树，应直接写进 React 组件样式而非靠 DOM 选择器反查。
2. **步骤合并的跨通道同步开销与 Key 碰撞风险**：`client/steps.ts:62-77` 为弥补 Transformer 只能看单条 item 的局限，不得不为每个打开的标签页额外订阅全量 timeline；且 `reasoning` 与 `assistant_message` 缺少稳定 ID，只能靠前 80/400 个字符拼接 `stepKey`，在长对话或相似思考前缀下存在 Key 碰撞及 50ms 延迟重算闪烁问题。而 `paseo-groupbots` 在 `model.ts` 中天然持有完整 `entries[]` 与 `seqStart`，**可一次性纯函数完成分组，零额外订阅、零闪烁**。
3. **全局副作用与 Monkey-Patch 风险**：`restyle.ts:99-109` 直接覆写了全局 `Element.prototype.animate`；`restyle-css.ts` 注入了大量无插件作用域隔离的 `!important` 全局规则，容易与其他插件或未来宿主页面冲突。
4. **移动端与桌面端体验断层**：所有富文本变体、长消息折叠、划词引用、加载器、图标替换均仅限 `Platform.OS === "web"`，移动端甚至因性能问题提供了关闭整个 `chat-polish` 行的开关（`phoneChat`）。`paseo-groupbots` 通过 React Native 原生组件实现折叠、步骤合并、降噪与密度，可天然实现 Web / Desktop / iOS / Android 一致体验。
5. **长对话下 `MutationObserver` 性能压力**：即便 `chat-polish` 专门写了 `css-guard.ts` 优化选择器性能，每次流式输出和虚拟列表滚动仍会触发 `watchDom` 遍历与重新打标；自研组件直接走 React 状态与 `memo` 更可控。

---

## 三、`paseo-plugin-genui`（v0.3.3）工作机制与不渲染根因

### 3.1 完整工作机制解析

`paseo-plugin-genui` 是一个完整的「DSL 声明式 UI + 沙箱微应用」插件，核心链路横跨 **Daemon 服务端** 与 **App 客户端**：

```text
[1. Prompt 注入 & 工具注册 (index.server.ts)]
  ├─ before("agent.create")       → 注入 GENUI_MARKER + 88 个组件 DSL 语法说明到 systemPrompt
  ├─ before("agent.session_open") → 注册 render_ui Agent Tool + 注入 PASEO_THREAD_STORAGE 环境变量
  ├─ on("agent.permission_requested") → 自动放行 render_ui 权限请求
  └─ on("agent.turn_ended")       → 校验回复中 ```ui 块，失败则自动发 1 条 [genui] 修复指令

[2. Agent 输出协议（两条路径）]
  ├─ 路径一（默认）：在 assistant_message 中输出 ```ui (DSL) 或 ```app (自包含 HTML/JS) 代码块
  └─ 路径二（工具）：调用 render_ui({ answer, spec })
                     → 服务端校验通过后调用 timeline.append 写入两条 type:"plugin" 记录：
                       kind: "genui-text"（结论句） + kind: "genui-block"（DSL 源码）

[3. 客户端拦截与渲染 (index.client.tsx + client/live-ui.tsx)]
  ├─ addTimelineTransformer(assistant_message)
  │    → splitTimelineMessage() 用 findFences() 按 ```ui / ```app 切分消息
  │    → 文本段变为 { type:"plugin", kind:"genui-text" }
  │    → 代码块变为 { type:"plugin", kind:"genui-block", data:{ language, code, complete, fenceIndex, messageId } }
  ├─ addTimelineRenderer("genui-text") → <View testID="assistant-message"><Markdown>{revealed}</Markdown></View>
  └─ addTimelineRenderer("genui-block") → TimelineBlockItem
       ├─ language === "ui"  → SpecBlockView → compileStreaming(code) → evaluate(program, state, data)
       │                       → RenderNodes 渲染 88 个纯 React Native 组件 (client/components/*.tsx)
       │                       → 本地交互状态存 localStorage；Send()/Queue() 调 paseo.agents.ref(id).send()
       │                       → 数据类组件调 20+ 个 genui.* RPC (client/loaders.ts)
       └─ language === "app" → AppBlockView
                               → Web/Desktop: mountSandboxedAppIframe() (<iframe sandbox="allow-scripts" + 断网 CSP>)
                               → Mobile: 降级展示源码文本
```

**核心技术特征（来自源码核实）：**
- **协议格式**：非 XML/JSON，而是自定义类函数式 DSL（`shared/core/lexer.ts`, `parser.ts`, `evaluate.ts`），支持响应式状态变量（如 `$seats = 10`）、表达式计算、条件渲染与动作绑定（`Send()` / `Queue()` / `Set()` / `Copy()` / `OpenUrl()`），并支持**流式增量编译**（`compileStreaming` 保留上一次合法 AST 防止流式闪烁）。
- **渲染依赖**：`package.json` 显示其运行时**零第三方图表/UI 库依赖**——88 个组件全部基于 `react-native`（`View` / `Text` / `Pressable` / SVG/几何图形）与 `@getpaseo/plugin/client/ui` 实现，仅 `app` 块在 Web 端使用受控 `<iframe srcdoc>`。
- **服务端数据依赖**：`shared/rpc.ts` 与 `index.server.ts` 注册了 20+ 个私有 RPC，分为 4 类：
  1. 文件读取（`genui.load_data / load_image / load_audio`）：严格限制在 agent workspace、`PASEO_THREAD_STORAGE`、`/tmp` 与用户配置的额外目录内；
  2. 项目/Git 状态（`genui.project_changes / patches / commits / pull_request / threads / environments`）；
  3. 外网只读代理（`genui.web_image / web_search / web_geocode / web_tile`）：附带防 SSRF 地址校验（`server/web/address.ts` 拒绝环回/内网/链路本地 IP）；
  4. Gallery 与校验工具（`genui.check_ui / render_markdown / gallery_* / append_demo`）。

### 3.2 在 `paseo-groupbots` 中不渲染（显示原始字符串）的根因

经逐行排查 `paseo-groupbots` 与 `paseo-plugin-genui` 源码，确认存在**两层叠加根因**，并伴随一个**全局钩子副作用**：

1. **根因一：`paseo-groupbots` 自研 `ChatStream` 绕过了 Paseo 宿主的 `TimelineTransformer` 管线**
   - `paseo-groupbots/client/useChat.ts:116` 直接通过 `handle.timeline.refetch({ projection: "projected" })` 拉取原始时间线条目；
   - `paseo-groupbots/client/chat/stream/model.ts:171` 将 `assistant_message` 直接映射为 `{ kind: "assistant", text }`；
   - `paseo-groupbots/client/chat/stream/rows.tsx:167` 调用 `client/Markdown.tsx`（即 `@getpaseo/plugin/client/ui` 的 `<Markdown>`）渲染文本。
   - 而 `paseo-plugin-genui/index.client.tsx:28-34` 注册的 `client.addTimelineTransformer({ id: "genui-assistant", query: { itemType: "assistant_message" } })` **仅由 Paseo 宿主原生 Agent 聊天页执行**，不会介入插件自己用 `addScreen` 绘制的 `ChatStream`。因此，```` ```ui ```` 和 ```` ```app ```` 代码块直接落入 `<Markdown>`，被当作普通代码围栏以原始字符串形式展示。

2. **根因二：`stream/model.ts` 对非自身插件的 `plugin` 时间线条目执行了硬过滤**
   - 即便 Agent 调用 `render_ui` 工具或用户执行 `/genui-demo`，在 daemon 时间线中直接写入了 `type: "plugin", pluginId: "genui", kind: "genui-block"` 的条目：
   - `paseo-groupbots/client/chat/stream/model.ts:225-226`：
     ```ts
     case "plugin": {
       if (item.pluginId !== PLUGIN_ID) break;
     ```
   - 由于 `PLUGIN_ID` 为 `"paseo-bots"`，所有 `pluginId === "genui"` 的条目在进入布局前就被直接丢弃，在会话流中彻底不可见。

3. **加剧体验割裂的副作用**：
   - `paseo-plugin-genui/index.server.ts:79` 的 `server.before("agent.create")` 对所有新创建的 Paseo Agent 全局生效。由于 `paseo-groupbots` 的每个 Bot 对话底层都是 Paseo Agent，只要用户安装了 `genui` 且开启了自动指令，Bot 就会收到 GenUI 提示词并主动输出 ```` ```ui ```` 原始 DSL 字符串，从而在 `paseo-groupbots` 窗口中频繁出现“满屏原始代码”的破损观感。

---

## 四、`paseo-groupbots` 接入 GenUI 的开关可行性与技术方案对比

### 4.1 设置开关落点分析

在 `paseo-groupbots` 中新增全局开关非常平滑，可完全沿用现有 `openChatsInPaseo` 的持久化与状态同步模式：
- **Schema 定义**：`shared/bot.ts:206` 的 `BotListUiSchema` 中新增字段（例如 `enableGenUi: z.boolean().default(false)` 或枚举模式）。
- **状态保护**：`client/ui-state.ts:4-12` 的 `mergeUiState` 需同步透传该字段，防止侧栏拖拽/折叠写回时覆盖全局设置。
- **设置页 UI**：`client/SettingsScreen.tsx:126` 的 `settings.chatView.section` 卡片内直接增加 `SettingsSwitch`（位于现有「在 Paseo 原生视图中打开会话」开关下方）。

### 4.2 三套技术方案深度对比

| 评估维度 | 方案 A：调用/复用宿主插件渲染器 | 方案 B：在 `paseo-groupbots` 全量内嵌 GenUI 渲染层 | 方案 C：分层混合方案（推荐） |
|---|---|---|---|
| **核心实现方式** | 在 `ChatStream` 中直接渲染 `genui` 注册的 `TimelineRenderer`，或嵌入 Paseo 宿主 `AgentStream`。 | 依据 Apache-2.0 协议将 `genui` 的 `shared/core` 编译器、88 个组件及服务端 20+ RPC 完整移植/同步进 `paseo-groupbots`。 | **Phase 1**：`model.ts` 解析 ```` ```ui ```` / ```` ```app ```` 与 `pluginId==="genui"`；Web 端直接沙箱渲染 ```` ```app ````，```` ```ui ```` 渲染结构化预览卡片并支持一键「在 Paseo 原生视图打开」；<br>**Phase 2**：按需内嵌 `genui` 纯前端编译与核心组件子集（无外部 RPC 依赖的 ~70 个组件），数据类组件优雅降级或逐步补齐最小只读 RPC。 |
| **技术可行性** | **当前不可行**。核查 `@getpaseo/plugin@0.16.0`（`dist/client/contracts.d.ts` 与 `ui.d.ts`），SDK 无跨插件调用 `TimelineRenderer` / `TimelineTransformer` / 他人 RPC 的接口，也无宿主 `AgentStream` 导出组件。唯一官方路径是通过 `navigation.openAgent` 跳转整个页面（即现有 `openChatsInPaseo`）。 | **可行，但工程与维护成本高**。`genui` 前端+核心共 ~3.2 万行代码、88 个组件，且 `client/loaders.ts` 硬依赖 `genui.*` 20+ 个私有 RPC，需在 `paseo-groupbots/index.server.ts` 重复维护文件沙箱、Git/PR 读取、Wikimedia/OSM 外网代理与防 SSRF 校验。 | **高度可行，成本可控、演进平滑**。Phase 1 仅需数百行代码即可彻底消除「原始字符串泄露」痛点；Phase 2 可精准引入 Apache-2.0 的 `shared/core` + 纯 UI 组件，零重复维护高风险网络代理。 |
| **能力覆盖范围** | 若走 `openChatsInPaseo` 整页跳转，GenUI 100% 可用，但会**丢失 Bots 自研会话体验**（侧栏多 Bot 切换、书签、Bot 专属引用、语音播报、团队协作面板）。 | 覆盖 100%（`ui`、`app`、`render_ui`、文件/Git/地图）。 | Phase 1 覆盖 `app` 实时渲染 + `ui` 友好卡片/源码折叠/一键原生打开；Phase 2 覆盖绝大多数交互表单、图表、计划、决策、流程图、代码 Diff 等高频组件，保留 Bots 全部原生能力。 |
| **跨平台表现（Web/Desktop/Mobile）** | 依赖宿主 `navigation.openAgent`（旧宿主可能未提供）。 | `ui` 组件纯 React Native，全平台可用；`app` 仅 Web/Desktop（iframe），Mobile 降级源码。 | Phase 1：`app` 在 Web/Desktop 沙箱运行、Mobile 降级源码；`ui` 全平台展示卡片+原生打开入口。<br>Phase 2：`ui` 核心组件全平台原生运行，`app` 同左。 |
| **安全边界** | 复用宿主隔离，无新增攻击面。 | **攻击面显著扩大**：需自行维护 `Load()` 路径逃逸防护、`app` iframe CSP 沙箱、`web_image` 防 SSRF 代理、`gh`/git 子进程调用安全。 | **安全边界清晰可控**：Phase 1 的 `app` 严格复刻 `sandbox="allow-scripts"` + `referrerPolicy="no-referrer"` + `default-src 'none'` 断网 CSP（禁止 `allow-same-origin`）；Phase 2 纯前端 DSL 编译器无 `eval`/`Function`，不引入文件与外网代理攻击面。 |
| **与 `paseo-plugin-genui` 协作** | 强依赖用户已安装 `genui`。 | 与独立 `genui` 插件并存时可能出现提示词/工具重复注册，需检测 `GENUI_MARKER` 去重。 | **天然兼容**：用户只需正常安装官方 `genui` 负责提示词与工具，`paseo-groupbots` 仅作为渲染兼容层，不抢占提示词和工具注册，避免冲突。 |

### 4.3 推荐落地结论

建议产品与研发采用 **方案 C（分层混合方案）**，分两阶段纳入 PRD：

1. **阶段一（推荐立即落地，纳入当前优化迭代）**：
   - 在 `BotListUiSchema` 与 `SettingsScreen.tsx` 增加开关：**「兼容 GenUI 渲染」**（默认关闭或检测到 `genui` 块时引导开启）。
   - 开启后，`stream/model.ts` 对 `assistant_message` 复用 `findFences` 逻辑切分 ```` ```ui ```` / ```` ```app ````，并放行 `item.pluginId === "genui"` 的 `genui-block` / `genui-text` 条目。
   - 对 ```` ```app ```` 块：在 Web/Desktop 内置零依赖的受控沙箱 `iframe` 组件（强制 `sandbox="allow-scripts"` + 断网 CSP + `postMessage` 高度自适应，参照 `genui/client/web.ts`），Mobile 端折叠展示源码。
   - 对 ```` ```ui ```` 块：先渲染轻量「GenUI 交互卡片占位」（解析顶层组件名/标题 + 折叠源码 + 「在 Paseo 原生视图中打开」按钮，点击调用 `navigation.openAgent` 直达完整 GenUI 交互）；同时支持从聊天页顶部一键切回 Bots。

2. **阶段二（按使用频次决定是否投入）**：
   - 若高频需要在 Bots 内嵌窗口直接操作 GenUI 表单/图表/计划而不跳出，则引入 `paseo-plugin-genui`（Apache-2.0，保留 LICENSE 归属）的 `shared/core` 编译器与无后端依赖的纯 UI 组件集（Layout / Content / Data / Inputs / Widgets / Diagram）。
   - 对触发 `Load()` / `Changes()` / `Map` 等需要 `genui.*` 服务端 RPC 的块，提供明确的降级提示与「在 Paseo 原生视图打开」快捷按钮，避免在 `paseo-groupbots` 服务端重复维护高风险文件系统与网络代理层。
   - 同步向 Paseo 上游反馈 SDK 诉求：期望未来 `@getpaseo/plugin` 提供 `<HostTimelineItem>` 或跨插件 `renderTimelineItem(item)` API，届时可直接切换至真正的方案 A，彻底消除兼容层维护成本。

---

## 五、关键源码依据清单

- **`paseo-groupbots`（本地仓库 `/Users/oxy/Documents/code/My/paseo-groupbots`）**
  - `client/useChat.ts:116` — 直接拉取 `projection: "projected"` timeline
  - `client/chat/Stream.tsx` — Web `ScrollView` / Mobile `FlatList` 双策略与 `olderAnchor` 防抖滚动
  - `client/chat/stream/model.ts:171, 225-242, 251-265` — `assistant_message` 映射、`if (item.pluginId !== PLUGIN_ID) break;` 硬过滤、`groupToolRows`
  - `client/chat/stream/rows.tsx:167, 297-302` — `<Markdown>` 调用与 `ThoughtRow` 复用 `ToolCallRow`
  - `client/Markdown.tsx` — 透传 `@getpaseo/plugin/client/ui` 的 `Markdown`
  - `client/SettingsScreen.tsx:126-140` & `shared/bot.ts:206-228` — `BotListUiSchema` 与设置页开关结构
  - `node_modules/@getpaseo/plugin/dist/client/contracts.d.ts` & `ui.d.ts` — SDK 0.16.0 公开能力边界核实

- **`lthieu96/paseo-chat-polish`（v0.19.0）**
  - `index.client.tsx:215-268, 355-363` — 6 个 `TimelineTransformer` 与 9 个 `TimelineRenderer` 注册
  - `client/steps.ts:62-77, 135-155` — 步骤合并、独立 timeline 订阅与 `hasUiFence` 兼容
  - `client/views.tsx:287-335, 722-751` — 单行 `Row`、降噪透明度与 `ThoughtItem`
  - `client/web/selectors.ts`, `restyle.ts`, `restyle-css.ts`, `rich-text.ts`, `user-messages.ts`, `selection-copy.ts` — Web DOM 侵入重绘、气泡折叠、富文本变体、划词菜单与 `Element.prototype.animate` 补丁
  - `shared/timeline.ts` — 完整 `prefsSchema` 配置清单

- **`anh-chu/paseo-plugin-genui`（v0.3.3，Apache-2.0）**
  - `index.server.ts:79-145` — `agent.create` 提示词注入、`agent.session_open` 工具注册、`agent.turn_ended` 自动修复、`agent.permission_requested` 自动放行
  - `index.client.tsx:28-47` — `genui-assistant` Transformer 与 `genui-block` / `genui-text` Renderer 注册
  - `shared/segment.ts` — `segmentMessage` 与 `splitTimelineMessage` 围栏切分协议
  - `server/render-tool.ts` — `render_ui` 工具写入 `type: "plugin"` 时间线条目
  - `client/live-ui.tsx`, `client/render.tsx`, `client/loaders.ts`, `client/web.ts` — 流式编译、88 组件注册、20+ 私有 RPC 加载器、`app` 块沙箱 `iframe` 与断网 CSP 实现
