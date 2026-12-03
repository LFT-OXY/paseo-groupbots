# Unslop 视觉审校记录 · Paseo 模型选择器美化

## 1. 实际读取的 Unslop 技能与项目依据

- **Unslop 技能文件**：
  - `skills/unslop-bots/SKILL.md`
  - `skills/unslop-bots/references/signs.md`（视觉问题检查表）
  - `skills/unslop-bots/references/tokens.md`（间距、中性色阶、字号、圆角与动效参数）
  - `skills/unslop-bots/references/refs.md`（并实际拉取查看了远程参考图 `unslop-dashboard-after.webp`）
- **项目真实源码**：
  - `client/chat/composer/ModelPicker.tsx`
  - `client/panel/AgentSections.tsx`（`ModelSection`）
  - `client/chat/Composer.tsx`（工具栏真实结构）
  - `client/native.ts`（宿主主题派生 Token）
  - `client/typography.ts`（字号比例）

## 2. Unslop 五项方向

- **产品**：Paseo GroupBots 的模型与思考强度选择器（覆盖会话底部 Composer 触发器/Popover + 右侧 320px Bot 设置面板 `ModelSection`）。
- **性格**：冷静、克制、工程级利落，去掉花哨 AI 装饰，保留现代精致层次。
- **世界**：开发者与高阶用户的日常多 Agent 对话工作台（深浅双主题中性石墨基底 + 单一克制冷蓝强调）。
- **视觉重点**：让「模型主名」与「思考档位」清晰分区、永不同步截断；让「原地切换」与「跨服务商 Fork 续聊」的后果边界一目了然。
- **标志细节**：移除旧版 `Sparkles` 图标，改用几何状态点 / 服务商单字母微标 + 4 格思考深度阶梯条；覆盖态采用字段级或局部 accent 细边框与状态点，而非整块发光高亮。

## 3. 逐项去 AI 感检查与处理

1. **移除 Sparkles 图标**（原 `ModelPicker.tsx:446`）：替换为语义清晰的几何状态点（方向 A/C）或服务商单字母微标方框（方向 B）+ 4 格思考强度阶梯 SVG。
2. **杜绝渐变与霓虹发光**：三套方向全程使用 Paseo 中性石墨阶梯（`surface0/1/2/3`）+ 1px 细线边框（`border` / `borderAccent`），零紫蓝渐变、零外发光阴影、零呼吸动画。
3. **单一克制强调色**：深色 `#5b9cf6`、浅色 `#2563eb`，仅用于当前选中勾、覆盖态指示点、激活边框与主确认按钮，避免大面积染色。
4. **排版与字重克制**：正文与选项字重控制在 `400` / `500`；副模型 ID 与思考档位使用等宽字体（`tabular-nums`）；全量校验后已将 `10px` / `10.5px` 细标统一提升至 `11px` 下限，保证中文与等宽字符清晰可读。
5. **彻底解决双重截断**：将超长模型名（如 `Gemini 4 Neon · gemini-check-2026`）拆分为主名与副标识，触发器内只展示主名并保护思考档位 `shrink-0` 永不截断，完整信息通过 Hover Tooltip 与弹层等宽副标完整呈现。
6. **React Native Web 落地可行性**：全部交互样式仅依赖 1px 边框、背景阶梯、圆角与克制浮层阴影，无复杂 CSS 滤镜或玻璃拟态，可直接映射到 `View` / `Pressable` / `Text`。

## 4. 校验说明

- 已完成 `git status` 边界检查：仅在 `design/model-picker/` 新增 6 个文件，未改动任何项目源码。
- 已完成静态脚本核验：3 套小样及 `index.html` / `data.js` 的 JS 语法、DOM ID 引用完整性、零渐变/零发光/零 Sparkles、最小字号 `>= 11px` 全部通过。
- 本轮未在本地无头浏览器中逐帧截图，视觉细节请用户在浏览器打开 `design/model-picker/index.html` 实测浅/深色主题与交互后拍板选定方向。
