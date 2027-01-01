---
name: Skills & MCP 多 Harness 统一管理页
description: 在 DSH 设置页里用「条目 × 端」矩阵查看 5 个内置端（及自定义端）的 Skills、MCP 与插件，把 Skill 同步到其他端或逐端移除，添加 / 编辑 / 移除 MCP，并管理规则
colors:
  host-accent: "#386bdd"
  host-error: "#b32f35"
  host-success: "#18704a"
  amber-warn: "#c47f17"
  ink: "#202631"
  slate-muted: "#5c6573"
  hairline: "#d9dfe7"
  panel: "#fafbfc"
typography:
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.55
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.55
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: "20px"
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.55
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.6
rounded:
  seg: "6px"
  icon: "7px"
  control: "8px"
  callout: "9px"
  card: "12px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
  2xl: "20px"
components:
  switch-on:
    backgroundColor: "color-mix(in srgb, #386bdd 16%, transparent)"
    textColor: "{colors.host-accent}"
    rounded: "{rounded.control}"
    height: "34px"
  switch-off:
    backgroundColor: "transparent"
    textColor: "{colors.slate-muted}"
    rounded: "{rounded.control}"
    height: "34px"
  switch-broken:
    backgroundColor: "color-mix(in srgb, #c47f17 14%, transparent)"
    textColor: "{colors.amber-warn}"
    rounded: "{rounded.control}"
    height: "34px"
  filter-chip:
    backgroundColor: "transparent"
    textColor: "{colors.slate-muted}"
    rounded: "{rounded.pill}"
    height: "30px"
    padding: "0 12px"
  filter-chip-selected:
    backgroundColor: "color-mix(in srgb, #386bdd 14%, transparent)"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    height: "30px"
  icon-button:
    backgroundColor: "transparent"
    textColor: "{colors.slate-muted}"
    rounded: "{rounded.icon}"
    size: "32px"
  input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "36px"
    padding: "7px 10px"
  matrix-card:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.card}"
---

# Skills / MCP / 插件 / 规则 多 Harness 统一管理页（dsh-agent-packages）

定位：查看 Codex、Claude Code、Antigravity、DSH 原生 4 个 Harness 各有哪些 Skills、MCP 与插件；Skill 可在页面同步到其他端（软链）或逐端移除；MCP 可在页面添加、编辑、移除；规则（全局指令）由片段拼接写入各端。Skills 与插件由用户在各端手工安装，插件页面只读。

## Overview

**Creative North Star: "配线架 Patch Bay"**

页面是一块配线架：每个 Skill、MCP、插件或规则片段是一排插孔，右侧每端一列，端列表自动取自 provider 的注册目录（包括 Codex、Claude Code、Antigravity、DSH 原生、Pi、OpenCode 与自定义端），点亮一格表示这一端接通（插件的格子只显示接通情况；Skill 与 MCP 可在多端视图点已接通的格子或单端视图点行末移除，Skill 可用行末「同步到其他端」接到还没接的端，MCP 接入走「添加 / 编辑」表单）。所有视觉决定都服务于「一眼看清哪些端接通、哪些没接、哪些坏了」，其余元素退到中性色里。

这是 DSH 设置页里的一个分类（Operate 场景），与宿主融为一体：颜色全部来自宿主主题变量 `--dsw-alias-*`，亮色和暗色主题共用同一套规则；不引入自有字体、阴影或装饰图形。密度中等偏紧，常见面板宽度约 585px，也要在 390px 窄屏和 1120px 宽屏下成立。

**Key Characteristics:**
- 条目 × 端矩阵是唯一的主结构，5 个视图共用，端列在所有行严格对齐。
- 状态用「形状 + 颜色」双重编码，从不只靠颜色。
- 中性色为底，主题色只出现在已接通的格子、选中态和每个区域唯一的主操作上。
- 平面分层，无阴影；层次靠细边框和浅色分组底区分。

## Colors

中性的宿主底色加一种主题色，另有成功、错误、警示三种状态色；表中十六进制是 `src/client.css` 里宿主变量的兜底值，DSH 中运行时以宿主主题为准。

### Primary
- **宿主激活蓝 Host Accent** (#386bdd)：分段按钮、Tab 下划线、链接按钮、焦点环。来自 `--dsw-alias-state-active-primary`。

### Neutral
- **墨色 Ink** (#202631)：正文与名称。来自 `--dsw-alias-label-primary`。
- **石板灰 Slate Muted** (#5c6573)：说明行、列头、计数、未接通格子的图标。来自 `--dsw-alias-label-secondary`。
- **细线灰 Hairline** (#d9dfe7)：卡片、输入框、矩阵边框；行间分隔线用它的 60% 透明度。来自 `--dsw-alias-border-l2`。
- **面板底 Panel** (#fafbfc)：卡片与输入框底色；分组标题行在它上面叠 3% 墨色。来自 `--dsw-alias-bg-layer-1`。

### Status
- **成功绿 Host Success** (#18704a)：完成的提示条、「已同步」、执行成功。
- **错误红 Host Error** (#b32f35)：确认条边框、行内错误、写入失败、执行失败。
- **琥珀警示 Amber Warn** (#c47f17)：损坏的格子（失效软链）、部分失败的提示条、规则视图「待同步」徽标。用作文字时与墨色按 65:35 混合（`--ap-warn-text`），亮色主题更深、暗色主题更亮，两种主题在琥珀浅底上都不低于 4.5:1。

### Named Rules
**The Connected-Only Rule.** 主题蓝只表示「已接通 / 已选中 / 主操作」。不要用它做装饰、分组标题或普通链接以外的强调。

**The Never-Color-Alone Rule.** 每种状态都同时有形状：✓ 接通、+ 可开启、短横 没有 / 不可用、✕ 损坏、◇ 待同步、转圈执行中。去掉颜色后状态仍然可读。

## Typography

**Body Font:** 系统字体栈（-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif）
**Label/Mono Font:** ui-monospace, SFMono-Regular, Menlo, monospace

**Character:** 沿用宿主的系统字体，不引入品牌字体；等宽字体只用在名称、路径、命令和配置上，标记「这是机器读的东西」。

### Hierarchy
- **Title** (600, 16px)：表单标题（添加 MCP、编辑 MCP）。
- **Headline** (600, 15px)：规则预览等侧栏标题。
- **Body** (400, 14px, 1.55)：Tab、正文、条目名称（名称用 600）。
- **Label** (600, 13px, 20px)：矩阵分组标题；与端名列头同行时按 20px 行高顶部对齐。
- **Caption** (400, 12px)：说明行、帮助文字、端名列头（11.5px）。
- **Mono** (400, 12px)：Skill / MCP 名称、路径、命令、配置预览、执行记录输出。

### Named Rules
**The One-Line Name Rule.** 条目名称和徽章保持一行；空间不足时只截断名称（悬停看全名），徽章完整保留。

## Layout

根节点是 `inline-size` 容器，按插件实际宽度（不是窗口宽度）分三档：

- **宽（≥ 760px）**：端列 96px，列头显示端名全称。
- **常规面板（≈ 585px）**：端列 48px，列头显示简称（Codex / Claude / Agy / DSH）；搜索、端选择、刷新、主操作保持一行；≤ 560px 时 Tab 徽标只显示数字。
- **窄（≤ 460px，手机）**：隐藏列头，4 个格子换到第二行、等分宽度并带端名，整格 36px 高可点；行末图标按钮布局仍 32px，可点区域向外扩 6px；路径条两列。工具栏里搜索独占一行，端选择靠左、刷新与主操作靠右。Tab 间距收到 12px，容器 ≤ 300px 时再收到 6px，五个 Tab 始终完整一行、名称不截断。任何宽度都不出现横向溢出。

矩阵是三列网格（信息 / 各端 / 行末动作；没有行末动作的视图如插件为两列），每行用 `subgrid` 继承列宽；有行末动作的视图把动作列固定为 40px（Skills 多端一个图标、单端两个图标 76px；MCP 多端 76px、单端 112px；规则视图 88px（多端横滚布局也含两侧内边距）），使同一视图里的多个矩阵端列对齐。表单和规则视图是「主区 + 侧栏」：主区 `flex: 999 1 320–520px`、侧栏 `flex: 1 1 240–280px`，放不下时侧栏落到下方。

间距节奏为 4 / 6 / 8 / 12 / 16 / 20px；条目行紧凑：最小行高 44px，行内上下 4px、左 14px（窄屏上下 6px）；内容多时随内容撑高。

### 动态端目录与自定义端扩展

每次刷新和操作读取宿主 `harness.harnessCatalog({})`，以其顺序、ID、名称和类型生成各视图的统一端列表；不按 CLI 安装或会话选择器的隐藏状态过滤。自定义端的目录仍从 `harness-plugin.customHarnesses` 的有效配置解析。旧 provider 不提供目录接口时回退六种已适配端及自定义配置，调用失败显示错误而不是继续使用过期目录。未知类型以读取警示说明尚未适配，不猜测文件格式；原所选端被移除后优先回到仍存在的 Claude Code，否则选择第一个有效端；片段保留已移除端的 ID，不删除本机文件。各视图复用对应类型的现有能力。超过四端时（六种已适配端全部显示时默认即进入此布局），所有宽度均使用固定端列（`60px`，表头用简称，完整名称保留在悬停与无障碍标签中），表头与状态始终一端一列、不换行；仅在实际溢出时才启用矩阵内部横向滚动，矩阵上方不放控制栏：悬停表头或按住 Shift 用滚轮横移，并用较深边界细线提示可滚方向；细暗色原生滚动条平时隐藏、只在横向滚动时覆盖底边显示（停下约 0.8 秒后隐藏），可拖动且不占列表高度，底部不预留空白或增加分隔线，显示与隐藏时卡片高度不变；名称与行末操作固定两侧，矩阵与覆盖滚动条均用 `overscroll-behavior-x: none` 禁止 iOS 横向边缘回弹带动两侧列，页面上下滚动不受限制；固定区铺满整行高度，表头操作占位与数据行同宽；插件等没有行末操作的视图不画右侧空操作列竖线，普通和悬停底色与整行一致，页面本身不横向溢出。纵向滚动时首行表头吸顶，横向滚动时表头与数据列继续共用同一滚动位置；吸顶不改变左右固定列、表头按钮或原生滚动条行为。四端及以下保留原有响应式布局。端选择浮层限制高度且可滚动，多端表单和规则预览的端按钮可换行；长名称截断，完整名称保留在悬停与无障碍标签中。

## Elevation & Depth

完全平面，没有阴影。层次靠三样东西：细线边框（Hairline）、分组标题行的 3% 墨色底、侧栏与执行记录的同一浅底（Subtle）。状态区块（确认条、行内错误、警示框、提示条）用对应状态色的 45% 边框加 6–8% 浅底，而不是投影。

### Named Rules
**The Flat-Panel Rule.** 不加 box-shadow。需要突出某块时换边框颜色和浅底，不抬高它。

## Shapes

小圆角、细边框。控件统一 8px（输入框、开关格悬停底、代码块），图标按钮 7px，分段按钮内项 6px，状态区块 9px，卡片与矩阵外框 12px，徽章用全圆角胶囊。状态格（开关与只读）都不画边框和底色，只显示图形。

## Components

**基调：安静、精确。** 中性色为底，只有状态和主操作带颜色；边框细、圆角小，一眼能读出状态，与宿主 DSH 设置页融为一体。

### 端开关格（Signature）
- **外观与只读状态格统一**：只显示图形，不画边框和底色。宽 `min(列宽 - 6px, 56px)`、高 34px；手机（≤ 460px）上换到第二行等分、高 36px 并显示端名，带状态文字的只读格高 52px，`role="switch"`。
- **接通**：成功绿 ✓。**可开启**：灰色 ＋。**损坏**：错误红 ✕。**执行中**：主题蓝转圈。
- **不可用**：淡灰短横（60% 不透明），原因写在 `aria-label` 与 `title`；只是没有该条目、也不能在这里开启的格子（如 MCP 不做同步）用静态短横。
- **可点的提示**：悬停显示 6% 墨色浅底并加深图形颜色，键盘聚焦显示主题蓝焦点环。

### 只读状态格
插件已安装用 ✓（成功绿），未安装或不可用用短横（灰）；未纳管文件用文档图标（琥珀）。规则文件状态不再单列展示，预览端按钮保留状态悬停提示和待处理圆点，写入失败保留警示与重试。

### Buttons
- **主操作**：宿主 `Button variant="primary"`，每个区域只有一个（添加 MCP、新建片段、保存并写入 N 端、重试 N 端）。
- **次要**：宿主 `Button variant="outline"`（刷新、取消、同步 N 端、纳管）。
- **行末图标按钮**：32px、7px 圆角、灰色图标，悬停 6% 墨色底；删除类悬停变错误红。名称写在 `aria-label` 与 `title`。

### Chips
- **端选择下拉**：见「交互规则」。

### Inputs / Fields
- **Style**：36px 高、8px 圆角、细线边框、面板底；名称类输入用等宽字体。
- **Focus**：2px 主题蓝外环，偏移 2px。
- **Error**：边框变错误红，下方 12px 错误文字（`role="alert"`）。
- **分段单选**：外框 9px 圆角，内项 6px，选中项 18% 主题蓝底。
- **端卡片复选框**：9px 圆角卡片，名称 + 一行现状说明；选中主题蓝边框 + 7% 浅底；不可用斜纹底。

### Navigation
- **Tab**：下划线样式，42px 高；未选中灰字，选中墨色字 + 2px 主题蓝下划线；名称后跟数量（Skills / MCP / 插件按所选的端统计）；规则视图有待同步的端时加琥珀徽标「N 待同步」。

### Cards / Containers
- **矩阵与表单卡片**：12px 圆角、细线边框、面板底、无阴影；内边距 16px（矩阵行 8px / 14px）。

## Do's and Don'ts

### Do:
- **Do** 让同一视图里所有端列严格对齐：新增矩阵时沿用三列网格 + `subgrid`，并固定行末动作列宽。
- **Do** 每种新状态同时给出形状和颜色，并在 `aria-label` 写明「端名：状态」。
- **Do** 颜色一律从 `--dsw-alias-*` 派生（`color-mix`），确保亮色和暗色主题都成立。
- **Do** 在 585px、390px、320px 与 ≥ 760px 四个宽度下检查布局。

### Don't:
- **Don't** 加阴影、渐变或装饰图形。
- **Don't** 在页面内重复「Skills & MCP」标题，宿主已经显示。
- **Don't** 用主题蓝表示「已接通 / 选中 / 主操作」以外的含义。
- **Don't** 在一个区域放第二个 `primary` 按钮。
- **Don't** 在页面上显示 MCP 环境变量或其他字符串配置的值，只显示名称。

## 核心原则

- **本机配置即真相**：不维护清单与锁文件。页面每次按 provider 目录读取各端的真实目录与配置文件，列出已有的 Skills / MCP / 插件；手工安装的条目刷新后即出现，没有「纳管」步骤。只有规则片段由本插件存储（`<DSH_HOME>/dsh-agent-packages/instructions/snippets.json`）。
- **跨端同步只加不删**：Skill 只有「同步到其他端」——在还没有该 Skill 的端的 Skills 目录建软链指向同步源，已有该 Skill 的端（含插件带来的）不覆盖、不删除；同步时优先使用「设置 → Harness → 会话 → 共享技能目录」指定的自定义来源。没有自定义来源时，依次选用各端的实体目录、有效软链目标，以及默认共享目录 `~/.agents/skills/` 中的目录型技能。切换目录只影响后续读取和同步，已有链接保持原样。插件带来的 Skill 不能作同步源（插件升级后目录会变，需要在其他端用请在该端装插件）；目标端是失效软链时只删这条死链再重建。插件只读；MCP 只有「添加」「编辑」「移除」：添加可一次写入多个所选端，但 key 在其中任一端已存在就拒绝（不覆盖）；编辑只改一个端；格子只能移除，不能点亮从其他端复制。不从 GitHub 下载或解析仓库。各家插件框架（清单位置、组件类型、MCP 文件名、市场机制）不一致，很难做到所有端都兼容，因此插件由用户用各端原生命令手工安装。展示上也不区分 Skill / MCP 是否由插件带来，统一按各端目录与配置文件的实际内容展示（只有 Skill 同步源会排除插件条目）。
- **不做的事**：不从 GitHub 安装 Skills / MCP、不解析仓库、不调用 AI 分析、不管理 CLI 工具（如 codegraph）的安装升级、不查 Skills / MCP 的远端版本。手工装的东西由其来源工具自行更新；插件的安装、更新、卸载与市场管理都用各端原生命令。

## 挂载与整体风格

- 使用 DSH 正式设置分类插槽 `settings.section`（`id: 'dsh-agent-packages'`，`order: 28`，标签 `Skills & MCP`）；服务端关闭自动配置页（`settings.configure({ auto: false })`）。
- 复用 DSH 主题变量（`--dsw-alias-*`，其余颜色由它们 `color-mix` 派生，亮色 / 暗色主题通用）与 `@deepseek-ai/dsh-client-ui-primitives` 的 `Button`：每个区域只有一个主操作用 `primary`（如「添加 MCP」「新建片段」「保存并写入」「重试 N 端」），其余用 `outline`；行末次要动作用图标按钮（名称写在 `aria-label` 与 `title`）。所有字段有可访问 `<label>`；错误 `role="alert"`；结果 `role="status"`；按钮文案不折行；二选一用分段单选，多选端用卡片式复选框（写明该端的现状或不可用原因）。
- 页面结构：下划线 Tab（名称 + 数量；规则视图另有「N 待同步」徽标）→ 提示条（成功提示 3 秒后自动消失；失败或需要核对的警示提示保留到手动关闭）→ 工具栏（搜索、端选择下拉、刷新、主操作；规则视图无工具栏）→ 列表 → 执行记录。宿主设置页已有「Skills & MCP」标题，页面内不再重复；视图不放说明文字，不做「需处理 / N 端一致」分组与筛选，不放「各端内容不同 / 各端配置不同」之类的一致性徽章与对比说明。
- **端选择下拉**（Skills / MCP / Hooks / 插件共用一个选择，切换视图不变）：工具栏里与「刷新」同款的描边按钮，文字为所选端名、「N 端对比」或「全部端」，右侧箭头展开时翻转。浮层相对整条工具栏定位：右边与工具栏右边缘对齐，宽度不超过工具栏（上限 480px），长路径在框内换行，不能伸出插件区域。浮层第一行「全部」勾选框（勾上选中全部端，取消回到 Claude Code），下面每端一行：勾选框加入 / 移出对比（至少保留一个端），点端名只看该端；端名下方小字为该端本视图的目录、配置文件或命令（完整路径，过长换行）；手机（≤ 460px）上浮层只列端名、不显示路径，每行 44px 高，整层不超过一屏（路径到展开的条目或规则视图的预览区里看）。点页面别处或按 Esc 收起，原生 `<details>` 实现。所选端存于本机浏览器 `localStorage`（`dsh-agent-packages:harnesses`），首次默认 Claude Code，存储不可用时只在本次生效。规则视图不放顶部工具栏与「本机路径」下拉，目标文件路径在右侧「最终写入预览」查看。
- **单端与多端**：只选一个端时，列表只列该端有的条目，不显示状态格与端名表头，展开查看该端的路径 / 命令 / 版本；选多个端时列出任一所选端有的条目，右侧按所选端显示状态格与表头，可展开逐端对比（只含所选端）。
- 根节点是 `inline-size` 容器，按插件实际宽度（容器查询）切换布局：`>= 760px` 时端列 96px、表头显示端名全称；一般面板端列 48px、表头显示简称；`<= 460px` 时隐藏端名表头，格子换到第二行、4 格等分并显示端名（整格 36px 高，带状态文字的 52px），行末图标可点区域向外扩 6px，工具栏搜索独占一行，不出现横向溢出。Tab 间距随容器收窄（`<= 460px` 为 12px、`<= 300px` 为 6px），五个 Tab 始终完整一行。

## 结构主线：条目 × 端矩阵

- 5 个视图「Skills｜MCP｜Hooks｜插件｜规则」共用同一种矩阵：每行一个条目；多端视图右侧按所选端对齐状态列（三列网格 + `subgrid`），端名并入第一个标题行；规则视图固定显示全部指令文件，共用同一文件的端并成一列。
- 每个列表的第一行（标题 + 端名列头）沿最近的纵向滚动区域顶部吸顶（底部 1px 分隔线），整页与设置弹窗内部滚动均保持列名可见；只固定表头，不固定 Tab 或搜索工具栏。超过四端时将原表头放在表体横滚容器外，由浏览器原生 `position: sticky; top: 0` 处理纵向吸顶，不使用 scroll 事件、requestAnimationFrame 或 transform 追赶纵向位置，避免 iOS 连续滚动时表头消失或漂移；不复制表头，表头与表体沿用相同列宽并双向同步横向位置。表头背景盖住经过的数据行，到矩阵底部后随列表离开，不遮挡后续内容。四端及以下仍用原有 CSS sticky；外框圆角裁剪不得增加阻断纵向吸顶的 overflow 容器。
- **格子**：插件是只读状态格（`MatrixCells`，`role="img"`），没有该条目的端显示短横。Skills、MCP 与规则的格子是开关（`role="switch"`）：Skills 与 MCP 只有已有该条目的端可点，点了先在行内确认再从该端移除（插件自带的 Skill 置灰禁用，不可删除）；没有该条目的端显示静态短横（Skills 同步走行末图标，MCP 写入走「编辑 / 添加」）；规则开关决定片段写入哪些端。只有该端操作成功才翻转，失败时保持原状并在行内与执行记录里写明原因。不可用的端置灰并说明原因（如「某端没有可写入的 MCP 配置文件」「由插件 X 提供，请在该端管理插件」）。
- 格子只显示图形，开关与只读状态格同一外观：绿色 ✓＝存在，灰色 ＋＝不存在（可开启，规则用），灰色短横＝没有或不可用，红色 ✕＝损坏（失效软链），旋转圈＝执行中；可点的格子悬停有浅底；只读状态格（插件、未纳管文件）用 ✓ / 短横 / 文档图标。每格 `aria-label` 写明端名与状态。
- 行信息列：展开箭头 + 名称（悬停显示全名）+ 必要徽章，保持一行，空间不足只截断名称；Skills、MCP、插件与规则展开后显示详细说明。行末是图标按钮：Skills「同步到其他端」（单端视图再加「移除」）、MCP「编辑 / 添加到其他端」（单端视图再加「移除」）、规则仅「删除」，不提供排序操作；没有「更多」菜单。
- 执行中：被点的格子 / 按钮显示进行时；写操作串行，执行期间其他写操作禁用。提示条与执行记录只属于触发它们的视图；执行记录默认折叠为一行摘要，失败时自动展开。

## 各视图

1. **Skills**：可同步到其他端，也可逐端移除。行按 `SKILL.md` 的 `name` 合并，未声明时回退目录名；目录必须含 `SKILL.md`，空目录和普通分组目录不算安装。递归发现嵌套 Skill，遇到 Skill 后不再深入其支持文件；DSH 与其原生文件系统提供者一致，只查根目录一级。Pi 与 DSH 还识别根目录有 description 的平铺 Markdown Skill。跳过隐藏目录与 node_modules（DSH 保留其原生隐藏目录行为，用户目录跳过 `.system`），以真实路径防止软链循环。同端普通目录优先，坏链不遮住其他来源的有效同名项。
   - **全局来源**：各端配置目录的 `skills/`；Codex 额外包含其进程 HOME 下的 `~/.agents/skills`、`/etc/codex/skills` 和用户 Skills 下的 `.system`（自定义 Codex 使用自己的 HOME）；Claude/Codex 插件读取清单的 skills 字符串或数组，Claude 在无默认 skills/ 且无 skills 声明时支持根 `SKILL.md`，声明路径不可越出插件目录；Antigravity 保留默认插件目录并只读兼容 `~/.gemini/skills`。Pi 遵循 `PI_CODING_AGENT_DIR`，扫描其 `skills/`、`~/.agents/skills`、全局 `settings.json.skills`、资源包 `pi.skills` 声明（支持 glob）或默认 `skills/`；读取已安装 Git、托管 npm、本地包，尊重包 skills: []、autoload 与 !/+/- 筛选，不执行包或扩展。DSH 默认扫描 `$DSH_HOME/skills` 与共享目录（`DSH_AGENTS_HOME`，缺省 `~/.agents/skills`），并读取宿主可寻址 `@deepseek-ai/dsh-skill-filesystem` 的有效配置中的 dshHome、agentsHome、customSkillDirs、includeDefaultRoots、bundledSkillDir，内置目录也可取 `DSH_BUNDLED_SKILL_DIR`；默认目录未启用时拒绝向它同步。项目级、会话启动参数、临时包及动态提供者注入不列。本页表示本地发现，不保证各端运行时实际加载。
   - **只读与失败**：当前共享目录（默认 `~/.agents/skills/`）中的目录型 Skill 可通过「同步到其他端」给缺少该技能的端建软链。自定义目录随 Harness 服务实时读取，只为 DSH 增加发现来源，其他端继续按原生目录扫描。已自动读取的端不重复建链，也不能从该端删除共享源。其他共享目录（含自定义 HOME 和自定义 `agentsHome`）、管理员与内置目录、Pi 额外配置路径、包内资源及软链集合下的子 Skill 仍只读且不作为同步源。平铺文件与失效软链也不可作同步源。普通目录以外的来源沿用「共享目录 / 插件」标签，展开显示实际路径；平铺文件显示「文件」。插件启用状态沿用 Claude enabledPlugins、Codex 插件 enabled、Antigravity plugins.<名称>.enabled；停用或仅项目级安装的插件不列。单个来源读取或解析失败保留其他来源，并在该端读取错误中显示原因；JSON/YAML 解析报错不带原始配置正文。
   - 行末「同步到其他端」（复制图标，只在有同步源且还有端没有该 Skill 时出现，否则留同宽空位）：在行下方展开勾选面板，写明软链指向的源目录；每端一格，默认勾选还没有该 Skill 的端（含失效软链，标「替换失效软链」），已有的端置灰标「已有」或标明来源。与同步源一致的共享技能标「已有（共享目录）」，完整路径只在面板顶部显示一次。按钮为「同步到 N 端」与「取消」。横向滚动端列时，同步面板保持在可见宽度内，路径自动换行。服务端 `skill.sync` 逐端执行，单端失败不影响其他端，结果写进执行记录；全部成功提示条自动消失，部分失败用警示提示。
   - 移除（`skill.remove`）：多端视图点击已接通的 `✓` 或失效软链 `✕` 格，单端视图点击行末「移除」按钮，均先在行内确认（插件自带 Skill 禁用/不提供移除）。软链与失效软链直接删除（不动源目录）；普通实体目录或平铺文件移入 `<DSH_HOME>/dsh-agent-packages/trash/` 回收目录并展示路径，可手工恢复；删除与重建死链使用扫描到的实际路径，不按显示名称重新拼路径，拒绝穿过软链祖先修改外部内容；若实体目录仍被其他端引用，则阻止删除并提示依赖端，要求先移除那些端的引用。
   - 展开只列所选端中有记录的端，包含失效软链。首行左对齐显示端名与来源（如「插件 X」「软链」），下一行以等宽字显示完整路径（有效软链显示目标）。端列横滚时详情留在可见面板内，长文本换行。失效软链保留「失效软链」徽章，多端视图格子显示 ✕；单端和多端视图均可展开。
2. **MCP**：行 = 各端 MCP 配置里出现过的 Server key（Codex `config.toml`、Claude Code `.claude.json`、Antigravity `mcp_config.json`、DSH 原生的两层 `cordis.patch.yml`、Pi `~/.pi/agent/mcp.json`）。Pi 的 `mcpServers` 与 Claude 同形但省略 `type`（由 `command` / `url` 推断），只支持 stdio 与 Streamable HTTP（直接编辑时 `type` 限 `stdio`、`http`、`streamable-http`）；key 只能含字母、数字、`_`、`-`，不符合时表单像 DSH 原生一样提示并禁止勾选 Pi 保存。
   - 选中 DSH 原生且该端已有配置时，在展开详情的对比表上方显示「允许共享」开关。支持此设置的 provider 默认允许单项共享，仍受全局「共享 DSH MCP 工具」控制。关闭即禁止桥接查询与调用，不改变各端原生配置。
   - DSH 原生：MCP 统一由 DSH 自带的 `@deepseek-ai/dsh-mcp-manager` 管理，DSH 会加载两层补丁：全局 `<DSH_HOME>/cordis.patch.yml` 与当前 profile 的 `<DSH_HOME>/profiles/<名字>/cordis.patch.yml`（改动后 DSH 立即热重载；profile 取 DSH 后台进程工作目录，不在 DSH 里运行时按 `profiles/desktop`），两份都读，全局在前、profile 在后，同名时后者覆盖。识别两种声明方式：独立行 `name: '@deepseek-ai/dsh-mcp-manager/server'`（key 取 `config.serverName`）与 `@deepseek-ai/dsh-mcp-manager` / `id: mcp` 下的 `config.servers.<key>` 字典（`stdio` 读写 command / args / env，`streamable-http` 读写 url / headers；cwd、超时、toolLoading 等其他字段编辑时原样保留）。用 `yaml` 库的 Document API 局部修改（构建时打进服务端包），注释、标记块与其他插件配置的内容保留，但格式会按 yaml 库规整（如 flow 列表写成 `[ a, b ]`、文末注释前空一行；DSH 自己写这些文件时也是这种格式）；`!!js` 表达式读出为文本「!!js …」，写回时还原为标签，不执行；引用宿主机变量写成 `!!js process.env.KEY ?? ''`（变量名必须是合法标识符；变量缺失时取空串，因为 DSH MCP 的 env 只收字符串，`undefined` 会让整条配置校验失败），读到同名的这种写法（带或不带 `?? ''`）视为变量引用。文件不存在视为没有，解析失败在列表上方报读取错误且不写入。
     - 添加写入当前 profile 的补丁（用户决定）：统一写入 `@deepseek-ai/dsh-mcp-manager/server` 独立行（与 DSH 官方连接器格式一致），追加到该文件里已有 MCP 条目所在的 `insert` 段末尾，没有就在文件末尾新增一段；条目 id 取 `mcp-server-<key>`，与两层补丁里已有 id 重名时加 `-2`、`-3`。DSH 要求 serverName 匹配 `^[A-Za-z0-9_-]{1,32}$`，比其他端严：勾选 DSH 时 key 不符合，DSH 卡片标「key 只能含字母、数字、_ 和 -，最长 32 位」、右侧报错并禁用保存，服务端同样拒绝。预览按补丁里 `config:` 的 YAML 显示，文件写 profile 补丁路径。
     - 编辑改条目所在的文件（两层都有时改 profile 那份，与列表显示一致），独立行只替换 `config`（id 与 name 不变），`config.servers` 字典条目仅更新对应键（不写入 `serverName`）。
     - 移除删掉两层补丁里所有同名条目（只删一层会让另一层的露出来），确认文案写明这一点；独立行删空 `insert` 段后整段移除并保留上方注释，`config.servers` 字典条目仅删对应键。
   - 「编辑」只对所选端里有该 key 的可写端开放，避免改到当前没在看的端。
   - 移除：点亮的格子点击后行内确认，从该端配置移除这个 key（`mcp.remove`，局部修改，不动其他条目）。没有该 key 的端不能点亮，写入其他端用「编辑」勾选。
   - 「添加 MCP」表单手工填写（key、传输方式、命令与参数或 URL、Key-Value 环境变量、写入哪些端），写入时翻译成各端格式（command / args / env / url / headers 互通，环境变量引用 `${KEY}` 与 Codex `env_vars` 互转）。端卡片写明「将新增」；key 已在某个勾选的端存在时卡片标「已有该 key，请用编辑修改」、右侧报错并禁用保存，服务端 `mcp.save`（`mode: 'add'`，缺省即按 add 处理）同样拒绝。环境变量每行可切换「各端相同 / 按端不同」：按端不同时每个勾选的端各填一个值（如 `HINDSIGHT_MCP_HARNESS`），保存时按端发送各自的定义（`specs`）。主按钮「添加到 N 端」。
   - 行末「添加到其他端」（复制图标，只在还有没这个 key 的可写端时出现）：打开添加表单，key 锁定，用第一个所选且有该 key 的端的配置预填（保存前可修改），默认勾选还没有该 key 的可写端，已有该 key 的端不能勾选；保存走 `mode: 'add'`，不覆盖已有的端。
   - 行末「编辑」只改一个端（`mcp.save` 的 `mode: 'edit'`，服务端要求恰好一个已有该 key 的端）：默认第一个所选且有该 key 的端，该 key 在多端都有时表单顶部「修改哪一端」单选切换，切换后底稿换成那一端的配置；没有「写入到」与「按端不同」。写回时保留该端原有的未建模字段（如 `alwaysLoad`），其他端不动。主按钮「保存到 X」。表单右侧「将写入」放宽列宽（`flex: 1 1 320px`）并提供可直接编辑的配置区（与服务端共用 `src/mcp-render.mjs` 渲染、解析与校验，Codex 以 TOML 编辑、DSH 原生以 YAML 编辑、其余端以 JSON 编辑），支持直接修改 `headers`、`timeout` 等字段、实时语法与字段校验、单端编辑时与左侧表单双向联动（删除的额外字段也会记住）及按端「还原」；手机上它落到表单下方并默认收起为一行，点标题行才展开（原生 `<details>`，桌面宽度下由样式强制常开），错误提示留在折叠区外。
   - 平铺列表按 key 排序。展开行逐字段对比所选端（传输方式、命令、参数、地址、环境变量、其他字段），不同的字段高亮；环境变量只显示变量名，不在页面显示值。行末图标固定顺序：「编辑」「添加到其他端」（单端视图再加「移除」，先确认；多端视图移除点该端格子）；某行已在所有可写端都有时，「添加到其他端」位置留同宽空位，各行图标列对齐。新增表单默认勾选所选端里可写入 MCP 的端，都不可写时勾选全部可写端。
   - 页面不提示「各端配置是否一致」，只在展开对比里高亮不同的字段。
3. **Hooks**：各端事件名与命令都不同（如 Claude Code 的 `UserPromptSubmit` 与 Antigravity 的 `PreInvocation`），不跨端对比。按所选的端分组，每组标题为端名与条数，各组默认收起，标题右侧「展开 / 收起」（同内置插件组的写法，展开状态只在本次页面有效）；有搜索词时各组自动展开并隐藏该按钮；DSH 原生标题旁写「没有 hooks 机制。」，不可展开；每行一条 hook：标题为事件名，后跟匹配规则（matcher），下方为「来源 · 命令 · 超时」，展开看完整命令与所在文件。搜索匹配事件、匹配规则、命令与来源。
   - 增删改只针对用户级配置：工具栏「添加 Hook」一次写入一个端（端单选；事件可填或从该端常用事件里选；匹配规则、命令、超时；Antigravity 另有「来源名」，可选已有组或新建，默认 `user`）。用户配置的行末有「编辑」「删除」（删除先确认）；插件自带的 hooks 只读，行末留空。服务端 `hook.save`（无 `ref` 为新增，带 `ref` 与 `expect` 为修改）/ `hook.remove`：按 ref（来源组、事件、列表序号、组内序号）定位并核对命令，配置在别处变过就拒绝并提示刷新；修改保留该条其他字段（如 `statusMessage`、`commandWindows`），事件或匹配规则变了就移到对应分组；同事件同匹配规则的新 hook 并进已有分组，Antigravity 无匹配规则时直接放一条；删空的分组、事件、Antigravity 来源组一并清理；Claude Code `settings.json` 其他设置原样保留；文件损坏时拒绝写入；原子写入。修改后 Codex 可能要求重新信任该 hook（`config.toml` 的 `hooks.state` 记录了哈希）。
   - 来源：Claude Code 账号目录 `settings.json` 的 `hooks`；Codex `~/.codex/hooks.json`；Antigravity `~/.gemini/config/hooks.json`（外层是来源名，如 `coding-agents`，来源列写该名字）；DSH 原生没有 hooks 机制；Pi 的 hooks 由 TS 扩展实现、没有配置文件，分组标题旁写「没有 hooks 机制」，「添加 Hook」的端单选里不列 Pi。用户配置的来源列写「用户配置」。
   - 插件自带的 hooks 只列各端已启用的插件（启用判断同 Skills），来源写「插件 X」：取插件清单（Claude Code `.claude-plugin/plugin.json`，Codex 先 `.codex-plugin/` 再 `.claude-plugin/`，Antigravity 先 `.antigravity-plugin/plugin.json` 再根目录 `plugin.json`）的 `hooks` 字段，可为文件路径、路径数组或直接写在清单里；没有该字段时用默认文件（`hooks/hooks.json`，Antigravity 另含根目录 `hooks.json`）。列表项可以是 `{ matcher, hooks: [...] }` 分组，也可以直接是一条 hook；MCP 工具型 hook 显示为「MCP 工具 server · tool」。项目级 hooks（各项目目录里的配置）不列。
4. **插件**：只读。插件由用户用各端原生命令手工安装（「本机路径」下拉给出各端命令：`codex plugin`、`claude plugin`（取配置的 claudeCommand）、`agy plugin`；DSH 原生不纳入此页；Pi 只读展示资源包与本地扩展），页面不提供安装、卸载、更新，也不提供市场的添加、移除、刷新与浏览。
   - **已安装**组：行 = 任一端已装的插件（名称一行，所属市场在下一行用说明文字显示，两者不抢同一行；Antigravity 没有市场名，按名称并入），版本取自各端记录（Claude Code `installed_plugins.json`、Codex `config.toml` 的 `[plugins."…"]` 与插件缓存、Antigravity `~/.gemini/config/plugins/`、Pi 资源的本地 `package.json`），只读文件，不调用任何插件 CLI。各端格子是只读状态格（`MatrixCells`，`role="img"`）：已安装显示 ✓（标签写明版本），未安装与 DSH 原生显示短横（标签写明「未安装」或「没有插件机制」），不出现可开启的「+」。没有行末动作，矩阵用两列网格。
   - **发现与作用域**：按端类型选择读取器，按实例 ID 与目录读取。一次刷新内，插件详情、Skills、Hooks 共用发现结果，操作前与下次刷新重新读取。Claude Code 只列用户级、受管理及旧版无作用域的全局记录，排除仅项目级的安装。Codex 存在配置但没有有效缓存目录时，在该端读取错误中提示插件名，不生成已安装格、不计数。优先选择 `local`，其余有效目录在两侧均为语义版本时按语义版本比较，否则按目录名比较。
   - **展开详情**：仅列所选且已安装的端。逐端显示端名、版本和「已启用 / 已停用 / 未记录启用状态」，列出本地发现的 Skills 名称、Hooks 事件名和 MCP 服务名，空项省略。停用插件仍可查看内容，但不计入全局 Skills 和 Hooks。Claude Code、Antigravity 启用配置损坏时保留可读安装记录，提示「启用状态未知」与错误，暂不将其资源计入全局。插件提供的同名 Skill 即使被用户目录覆盖也保留在该插件详情中。插件 MCP 只显示服务名，不返回命令、地址、环境变量或凭据，不进入全局 MCP 列表和编辑流程。端列横滚时详情在面板宽度内换行，长名称不截断。
   - **清单来源**：常规 Codex 插件统一优先使用 `.codex-plugin/plugin.json`，缺失时回退 Claude 清单。MCP 按清单的 `mcpServers` 读取，未声明时用 `.mcp.json`。Claude Code 合并 `.mcp.json` 与清单内联声明、文件及数组。Antigravity 优先 `.antigravity-plugin/plugin.json` 再读根清单，MCP 用 `mcp_config.json`。Codex、Antigravity 的可移植插件按 Agent Plugins 规范从 `mcp.json` 取名。声明路径限插件目录内，损坏、缺失的显式声明按端报错，保留其他可读来源。Pi 只收录筛选后的包内 Skills，不把其他端的清单当作 Pi 或 OpenCode 运行时注册的 Hooks、MCP。
   - Codex 内置市场（`openai-bundled`、`openai-primary-runtime`）的插件归入单独的折叠组，不与第三方插件混排。
   - **Pi**：只读全局 `settings.json` 的 `packages`（字符串与 `{ source, ... }`）和 `extensions`，以及全局 `extensions/` 的一层自动发现；配置目录遵循 `PI_CODING_AGENT_DIR`，缺省 `~/.pi/agent`。Git 包从 `git/<host>/<仓库路径>`、npm 包从托管目录 `npm/node_modules`、本地包从配置所在目录解析，只展示确有本地文件的资源；不执行包、扩展、CLI 或联网安装，不读取项目配置或临时 `-e` 包，也不展示 `builtin:` 内置扩展。资源包按插件清单名或仓库名并入第一个同名非内置行，避免覆盖已有 Pi 条目；本地扩展独立列出，按真实路径去重，名称与版本优先读所属包元数据。没有市场名时第二行显示「资源包 / 本地扩展」，展开显示来源及本地路径；Pi 下拉展示配置文件而非虚构的 `pi plugin` 命令。缺失资源和损坏配置在列表上方报错，不显示为已安装；勾选仅表示本地已发现，不保证运行时加载成功。
5. **规则**：规则由多条片段组成，开关决定写入哪些端，各端文件严格等于开启片段按顺序拼接（去首尾空行、空行分隔）。
   - 展开片段编辑标题与正文；删除（行内确认），不提供上移 / 下移；保留现有片段拼接顺序，新片段追加到末尾。「新建片段」紧凑主操作按钮在表头右侧 88px 操作列内水平、垂直居中，删除按钮也在列内居中。
   - **共用文件**：目标路径相同的端（如 Claude Code 与未设独立目录的 AgentOne）并成一列、一个预览标签和一行未纳管记录，表头逐行列出端名，预览路径下注明「X、Y 共用此文件」。任一端开启即整组开启；开关、纳管、同步对整组生效，文件只写一次，「N 待同步」按文件计。保存时补齐整组的端 ID，之后改为独立目录会自动拆成两列并保留片段。只比较配置路径，文件本身是软链的端仍单独一列。Skills、MCP、Hooks、插件视图仍按端显示。
   - 只写拼接结果因本次操作而变化的端；某端没有开启的片段时不改动该端文件；会覆盖外部修改时先确认。
   - 矩阵不显示「写入状态」行；有待同步或写入失败的端时，在「最终写入预览」的目标路径下提供「同步 N 端」（先确认）和「重试写入」，没有待处理项时不占位。
   - 布局为左矩阵 + 右侧常驻「最终写入预览」（分段按钮切端，待同步的端带点）；预览的端有外部修改时并列「纳管为片段」与「同步覆盖」。
   - 本机指令文件与片段不一致（或没有片段）时可「纳管」：全文导入为只对该端开启的片段并关闭该端其他片段，文件内容不变；软链文件写入时拆分为独立文件，原链接目标不受影响。
   - 旧的「公共 + 私有」内容自动迁移为片段，拼接结果逐字节不变，旧文件保留；旧格式只覆盖最初四端，Pi 不自动接收迁移内容。

## OpenCode 适配

- 沿用现有矩阵、选择器、MCP 表单、插件只读格和规则预览，不新增独立页面。显示名称跟随 provider，Hooks 无配置文件，不提供编辑入口。
- 用户配置目录为 `OPENCODE_CONFIG_DIR` 或 `$XDG_CONFIG_HOME/opencode`（缺省 `~/.config/opencode`），规则为该目录的 `AGENTS.md`。读取 `opencode.json`、`opencode.jsonc`、显式 `OPENCODE_CONFIG`；不纳入项目级、临时内联、系统/MDM 配置或运行时策略。
- Skills：自有 `skills/` 可同步及移除，递归最多六层，也识别根目录 Markdown；兼容 `~/.claude/skills`、`~/.agents/skills` 和配置的绝对/`~/` 额外路径，均只读。其中仅当前用户的 `~/.agents/skills` 可作为备用同步源。Claude 兼容目录尊重禁用环境变量。相对配置路径依赖运行时工作目录，不猜测为配置目录；不下载远程目录。同路径被兼容来源重复发现不构成软链依赖，真实跨路径软链仍阻止实体移除。
- MCP：兼容 V2 `mcp.servers` 与已有旧版 `mcp.<key>`，空配置默认 V2；本地 `type: local` 使用 command 数组和 environment，远端 `type: remote` 使用 url/headers，`{env:KEY}` 与统一引用互转。预览与服务端共用转换和校验；JSONC 局部修改保留注释、其他字段与同端额外设置，编辑回到条目所在文件，移除清掉所有用户配置层的同名条目，损坏配置拒写。删除确认须说明会清理多个用户配置文件。
- 插件：只读本机 `plugin/`、`plugins/` 及本地、npm、Git 配置项。每份配置依次读取 `plugin` 和 `plugins` 两个数组，按真实安装路径去重，一个字段格式错误时保留另一字段的有效条目。npm 作用域包先查分层目录 `@scope/name@版本`，再查旧目录 `@scope_name@版本`。缓存按当前未 rejected 的安装代取版本，缺失 npm 包时提示包名，缺失资源报错，不执行、安装或联网。沿用「资源包 / 本地扩展」说明与展开路径，表示本地发现而非保证运行时加载。
- OpenCode 不自动接收旧四端规则迁移内容，规则片段的端开关仍由用户明确选择。

## 失败与重试

- 前端能判断的错误不发请求：如 MCP 表单的必填项与 key 格式，错误写在对应输入框下方；服务端仍返回 400 时把 message 放到同一位置，不只显示在页面顶部。
- 逐端执行的动作（如规则写入多端）一端失败不影响另一端；结果 `ok: false` 时用警示提示，失败的端在行内标明原因，主按钮变为「重试 N 端」，只重试失败的端，成功的端不重复执行。
- 规则：`rules.save` 返回 `saved`（片段已存储，草稿即可清除）与 `ok`（所有需要写入的端都成功）；`rules.sync` 同样返回 `ok`。某端写入失败时提示条用警示色，「最终写入预览」保留失败详情和「重试写入」，只对失败的端调用 `rules.sync`，下一次写入成功后清除失败提示。
- 纳管读取失败（`rules.import` 抛错）时什么都没改，错误显示在该行内：文件不存在或失效软链给「刷新」，其余给「重试」。
- 有失败时执行记录自动展开，失败的步骤排在最前；部分失败的提示条用警示色。

## 设计边界

- 对 `config.toml`、`.claude.json`、`mcp_config.json` 的写入采用局部合并与原子替换，绝不覆盖无关配置，也绝不删除用户没有关闭的条目。
- Skills 同步只在用户勾选的、还没有该 Skill 的端新建软链（失效软链先删死链再重建）；移除软链或失效软链只删软链本身不动源目录，移除实体目录先校验无其他端软链依赖后移入回收目录 `<DSH_HOME>/dsh-agent-packages/trash/`，不直接永久删除实体目录。
- 插件只读取各端记录，不调用任何插件 CLI，也不改写各端插件记录与 hooks 配置。
- 规则文件写入严格等于开启片段的拼接；软链目标原子拆分为独立文件；没有开启片段时跳过写入。
- 浏览器与本地后台交互仅限本机回环地址，写操作强制校验会话令牌 `x-agent-pkg-key` 且串行排队。页面状态里包含各端 MCP 配置中的环境变量值（编辑表单需要），只经本机回环地址传给本页面。
- 唯一的外部命令是 reclaude 账号探测（`reclaude status --json`，只读、带超时）；`state()` 只读文件，不调用插件或其他 CLI。
