# PMS 前端一致性与风格规范 v0.1

适用：`src/pages`、`src/components`、`src/styles`。目标是让存量页面与新阶段页面看起来是同一套产品，而不是重做一套设计系统。
现状口径：Tailwind v4（无 config，主题在 `src/styles/globals.css` 的 `@theme inline`）+ 手写 CSS（`base.css` 令牌与布局、`components.css` 通用块、`pages.css` 特殊块）双轨并存；控件已有 shadcn 风格原语（`src/components/ui/*`），但页面主要还在用 `.btn` / `.input` 旧类。

---

## 1. 设计 token

### 1.1 颜色（值即现状，不新增配色）

**品牌绿（accent）**

| token | 值 | 用途 |
| --- | --- | --- |
| `--accent-900` | `#153e31` | 深色块底、水印 |
| `--accent-800` | `#194b3b` | 主按钮渐变终点、深色 hero 底 |
| `--accent-700` | `#1d5a46` | 主色：主按钮底、强调文字、焦点环 |
| `--accent-600` | `#276f58` | 图标、success 文本、进度条实色 |
| `--accent-500` | `#3c8a71` | 输入/选择器焦点描边 |
| `--accent-200` | `#c4dfd2` | 选中态、悬停描边 |
| `--accent-100` | `#e5f0e9` | 浅底描边 |
| `--accent-50` | `#f0f6f2` | 浅底、行悬停底 |

**中性（ink / surface / line）**

| 组 | 值 |
| --- | --- |
| 文字 | `--ink-950 #12201a`（标题）、`--ink-900 #19261f`（正文）、`--ink-800 #283830`、`--ink-700 #415148`（次要正文）、`--ink-600 #596a61`（说明）、`--ink-500 #56665e`、`--ink-400 #5f6f67`（弱化）、`--ink-300 #b4bdb7`（占位/箭头） |
| 背景 | `--bg #f3f4ef`、`--bg-deep #eaede6`、`--surface #ffffff`、`--surface-soft #f8f8f4`、`--surface-muted #eef1eb`、`--surface-hover #fafbf8` |
| 描边 | `--line #e3e6de`、`--line-soft #e9ece5`、`--line-strong #d4dad1` |
| 表单 | `--field-bg #fbfcfa`、`--field-line #d3d9d1`、`--field-line-hover #aab5ab` |

灰阶文字下限 5.3:1（`base.css` 已按 AA 压深），新代码不得回退到更浅的灰。

**语义状态色**（统一按 50 底 / 100 边 / 600-700 文字的成对用法）

| 语义 | 700 | 600 | 500 | 100 | 50 |
| --- | --- | --- | --- | --- | --- |
| success | 用 accent-700 `#1d5a46` | accent-600 `#276f58` | accent-500 | accent-100 | accent-50 |
| warning | `#915d1b` | `#b67826` | `#cd8c35` | `#f8eddb` | `#fcf6ec` |
| danger | `#a73f3a` | `#bf4f48` | `#d46259` | `#fae9e6` | `#fcf3f1` |
| info | `#3d6472` | `#4f7b8b` | `#6993a2` | `#e6eff2` | `#f2f7f8` |
| gold | `#7d5f26` | `#8f6d2c` | `#c2a064` | `#f6eedc` | — |

success 复用品牌绿，不另设第六种绿；浅底上的红字用 `--danger-text-on-tint #a6423c`。

**健康度（新增 3 个 token，值取现有硬编码）**

| 档 | 徽标 / 文字 | 分数环 / 进度条 | 语义 |
| --- | --- | --- | --- |
| green | accent-600 `#276f58` | `--health-green #4b8b78` | 健康 |
| yellow | warning-600 `#b67826` | `--health-yellow #d09246` | 关注 |
| red | danger-600 `#bf4f48` | `--health-red #c46d5c` | 风险 |
| none | ink-500 `#56665e` | `--surface-muted` | 未评估 / 无数据 |

环形的 3 个色值目前写在 `src/components/ui.tsx:371`，必须提为 token 后再用。

**深色面板（侧栏 / 报表 hero / 项目标题卡）**

| token | 值 | 用途 |
| --- | --- | --- |
| `--brand-deep-900` | `#10231d` | 侧栏底 |
| `--brand-deep-800` | `#152f25` | 深色 hero 起 |
| `--brand-deep-700` | `#1a3c2e` | 深色 hero 中 |
| `--brand-deep-600` | `#1f4a38` | 深色 hero 止 |
| `--brand-gold` | `#d8bb7e` | 深色底金色小标 / 激活条 |
| `--brand-cream` | `#f7efdd` | 深色底主按钮 |
| 深底文字 | `#eef3f0` / `#d6e0db` / `#8ea49a` | 主 / 次 / 弱 |

深色区目前有 3 套绿（侧栏 `#10231d`、项目标题卡 `--hero-bg`、报表 hero `#152f25→#1f4a38`），统一到上表。

### 1.2 字号、字重、行高

| 角色 | 字号 | 字重 | 行高 / 字距 |
| --- | --- | --- | --- |
| 微排版（表头、徽标、编号、meta） | 11px | 600（表头）/ 500-600（徽标） | 1.4；表头 `+0.05em` |
| 辅助说明 | 11.5px | 400 | 1.6 |
| 控件（按钮、页签、行内选择） | 12–12.5px | 500–600 | 1.2 |
| 列表标题 / 卡片正文 | 13px | 600 / 400 | 1.4 / 1.6 |
| 卡片标题 | 16px | 650 | 1.35；`-0.015em` |
| 详情区块标题 | 17px | 650 | 1.35；`-0.02em` |
| 弹窗标题 | 18px | 650 | 1.3；`-0.02em` |
| 指标数字 | 22px | 650 | 1.15；`-0.045em` |
| 健康分 | 30px | 650 | 1.1 |
| 详情 hero 标题 | `clamp(26px, 4vw, 34px)` | 650 | 1.12；`-0.045em` |
| 页面标题 | `clamp(27px, 2.7vw, 36px)` | 650 | 1.18；`-0.035em` |
| eyebrow | 11px | 700 | `+0.13em`，大写 |

规则：只允许上表档位。现有 13.5 / 14 / 14.5 / 15 / 15.5 / 19 / 21 / 23 等半档一律归并（13.5→13，14-15→13 或 16，19-21→22）。字体栈固定 `--font-sans`，不引外部字体。

### 1.3 间距

4px 基准，只取 `4 / 6 / 8 / 10 / 12 / 14 / 16 / 18 / 22 / 24 / 28 / 36`。

- 页面：`main` 左右 `clamp(28px,4vw,58px)`，上 38 / 下 60；`.page` 间距块 18–20，页头下 28。
- 面板：内距 22（紧凑 17）；卡头 `20 22`；卡脚 `15 22`。
- 栅格：卡片间距 12，两列布局 gap 20。
- 表单：字段间 `17 18`，label 与控件 7，hint 4。
- 列表：表头 `px22 py11`，对象行 `px22 py14`，`<Table>` 单元 `px10 py9`。

### 1.4 圆角

`4` 微标签 / `6` 徽标 / `7` 小按钮 / `8` 图标按钮 / `9` 标准控件与资源行 / `10` 大按钮与图标底 / `12` 内嵌块与筛选条 / `16` 面板（`--radius-card`）/ `18` 弹窗（`--radius-modal`）/ `999` 胶囊。

不再新增 5 / 11 / 13 / 14；也不允许用 `!rounded-*` 覆盖面板圆角。

### 1.5 阴影

| token | 值 |
| --- | --- |
| `--shadow-sm` | `0 1px 2px rgba(22,40,31,.04)` |
| `--shadow-card` | `0 8px 24px rgba(26,43,34,.045)` |
| `--shadow-lift` | `0 16px 40px rgba(20,42,31,.09)` |
| `--hero-shadow` | `0 10px 28px rgba(26,43,34,.05), inset 0 1px 0 rgba(255,255,255,.7)` |
| 字段焦点 | `0 0 0 3px rgba(60,138,113,.1)` |
| 浮层 | `0 20px 44px -22px rgba(9,22,16,.4), 0 8px 18px -12px rgba(9,22,16,.28)` |
| 弹窗 | `0 30px 80px rgba(7,20,14,.28)` |
| Toast | `0 14px 40px rgba(18,38,30,.16)` |

规则：静态卡片只用 `card`；悬停改边框/底色，不叠新阴影；同屏不超过两种阴影（面板 + 浮层）。

### 1.6 边框与焦点

- 默认 `1px solid var(--line)`；悬停 `--line-strong`；字段悬停 `--field-line-hover`。
- 键盘焦点统一 `outline: 2px solid var(--focus-ring)`（=accent-700），`offset: 2px`（`base.css:154`）。行级焦点用 2px 内描边。
- 字段焦点轻一档：`1px accent-500` + 3px 浅环 + 底回纯白。
- 除字段环外，不允许用 `box-shadow` 冒充焦点。

---

## 2. 基础控件规则

### Button

| 档 | 尺寸 | 字号 / 圆角 |
| --- | --- | --- |
| default | 38 高 / 左右 15 | 12px·600 / 9 |
| sm | 31 / 11 | 11px·600 / 7 |
| lg | 43 / 19 | 13px·600 / 10 |
| icon | 34×34 | — / 8 |

- 变体：`primary`（每屏 1 个主动作）、`secondary`（并列次动作）、`ghost`（弹窗取消、行内轻动作）、`soft`（弱强调）、`danger`（仅确认弹窗内）、`danger-ghost`（行内拒绝/撤回）、`dark`（仅深色底）。
- 状态：hover 改底色或抬 1px；active `translateY(1px)`；disabled `opacity .55` + `not-allowed`，不响应 hover；加载中保留原宽 + 15px spinner，文案不变。
- 禁用规则：权限不足**不渲染**；"存在但当前不可操作"才 `disabled` 并给 `title` 说明原因。
- 焦点由 `base.css:154` 的全局 2px 环兜底；`<Button>` 自身未声明焦点态，注释还写着"保持浏览器默认焦点"，与全局规则不一致；`danger-ghost` 又自写红环。三处口径需在组件内统一（默认可沿用全局环，危险变体保留红环并注明）。

### Input / Select / Textarea

- 尺寸：39 高 / 圆角 9 / 12.5px / 左右 11；带下拉箭头右侧留 32；紧凑档只有 26（分页）与 32（表格内）。
- 状态：默认 `field-bg`+`field-line` → hover `#aab5ab` → focus `accent-500`+3px 环+纯白底 → disabled `surface-muted`+`ink-400`。
- 错误：描边 `danger-500` + 字段下 `field-error` 11px 文案；表单级错误用 `form-error` 条。
- 占位符 `ink-300`；不得用 `ink-400` 以浅于规范。
- 日期/时间统一隐藏原生外观，右侧 34px 可点区。
- 禁用规则同上：权限不渲染，条件不满足才 disabled。

### Table

两种形态，按内容选：

1. `<Table>`（`src/components/ui/table.tsx`）：纯字段对比（账号、角色矩阵、成员周报、复盘）。
2. 对象行（grid + `role="table"`）：行内有标题、描述、标签、负责人、状态（需求/项目/Issue/软件列表）。

统一规格：表头 11px·600 `ink-400`、底 `surface-soft`、`px22 py11`；对象行 `px22 py14`、`1px --line` 分隔、`last` 无边框；悬停 `accent-50` + 4px 左侧状态条 + 1px `accent-200` 描边；键盘焦点 2px 内环；行尾 16px chevron。
禁用规则：整行可点时不放行内主按钮；行内图标操作 ≤2 个；行内有表单控件时该行不整行跳转。

### Tabs

- `page`：12.5px·500，激活 600 + 2px accent-600 下划线，间距 24。
- `segmented`：高 30、圆角 7、激活 `surface-muted`、计数 19×19 圆角 5。
- `panel`：面板内嵌，左右内距 22。
- 用法：状态分类 = segmented；内容分区 = page；卡内切换 = panel。不再手写 `.segmented` 按钮（`pages/Notifications.tsx:180` 需替换）。

### Modal / Drawer

- 宽度刻度：440（确认）/ 520 / 560 / 640（默认）/ 720 / 900（宽表、健康分）。不新增 620、460 等。
- 三段式：header `px24 pt22 pb18` + 18px·650 标题 + 11.5px 副标 + 右上 34 关闭；body `px24 py22`，`max-h calc(100vh-48px)` 内滚；footer `px24 py15` + `surface-soft` + 右对齐。
- ≤600px：贴底、圆角 16、内距 17。
- 禁用规则：提交中主按钮 spinner + 两按钮同时禁用；保存失败保留弹窗并就地报错；只有强制流程（如评审必须给结论）才禁遮罩/Esc 关闭，且需文案说明。
- Drawer：当前全站只有居中 Modal（移动端侧栏是唯一抽屉）。如新增，复用同一三段式，右侧贴边、宽 480/560、遮罩与动效同 Modal，不另起一套。

### Badge

高 23 / 圆角 6 / 左右 8 / 11px·600 / 语义 5 档；前置 5px 圆点。详情标题卡内允许 24 高。同一行徽标 ≤3 枚，超出收 `+N`（`Requirements.tsx:475` 已实现）。不得手写 22px 胶囊替代 Badge。

### Toast

右下 24px，宽 240–360，圆角 12，`3.6s` 自动消失；success / error / info 三型；一条只表达一个结果；错误必须带原因；不承载多行正文或操作按钮。

### Empty / Error / Loading

统一组件见 `src/components/ui.tsx`（`EmptyState` / `ErrorBlock` / `LoadingBlock`），规则见第 4 节。

### 分页

`src/components/Pager.tsx`：右对齐、25px 按钮 / 圆角 8、当前页 `accent-50`+`accent-500` 边；面板脚注用 `flush` 去掉自身分隔线；左侧一句口径说明 + 右侧分页。

### 筛选栏

单一形态：`panel` + 圆角 12 + `px13 py10` + `shadow-sm`；左 segmented（状态）+ 右 `SearchChips` / `Select`；1180px 以下纵向折行、内距 10。搜索条件以可删除标签内嵌，条件为「与」。

---

## 3. 页面模板

### 列表页

`PageHeader`（eyebrow / 标题 / 说明 / 右动作）→ 指标行 4 卡（`metric is-static`）→ 筛选栏 → 批量条（有勾选才出现）→ 内容面板（加载 / 空 / 错 / 行）→ 脚注（左口径 + 右 Pager）。
首屏只保留 1 个 primary 动作；导出、创建等按权限渲染。

### 详情页

返回 → 标题卡（徽标行 / 标题 / meta / 右 120px 动作栏）→ `Tabs(page)` → 两列栅格（主列 1.6fr，侧列 0.9fr）：主列按 `detail-section-head` + `DetailKicker` 排列区块，侧列放状态/关系/动态 → 底部时间线。
页签状态进 URL，刷新可还原；标题卡只在有操作时保留 120px 右栏（`is-rail-less`）。

### 表单 / 弹窗

`Modal`（宽度按刻度，标题 + 一句副标）→ `form-grid` 两列（gap 17/18，字段 `label 11.5·600 + 必填 * + hint 11`）→ footer 取消（ghost）+ 提交（primary）。
校验在字段级 inline 报错，不弹 toast 代替；提交成功后关闭并 toast，失败留在弹窗。

### 看板 / 工作台

`PageHeader` → 2×2 四象限面板：每格 = header（标题 + 计数）+ `panel-list` 行 + footer 入口；行内可内联处理。
管理驾驶舱用「结论条 + 指标 rail（分隔线，不套卡）+ 分组列表」，不再堆卡片墙。

---

## 4. 交互状态与操作规则

### 状态呈现

| 状态 | 呈现 | 位置 |
| --- | --- | --- |
| 加载 | `LoadingBlock`（min-h 220，20px spinner + "正在加载X…"） | 内容面板内 |
| 局部加载 | 15px spinner，不遮整块 | 行内 / 按钮内 |
| 空（无数据） | `EmptyState` + 创建类主按钮 | 面板内，padding 54/24 |
| 空（无匹配） | `EmptyState` + "清空筛选" | 面板内，文案区分关键词/条件 |
| 错误 | `ErrorBlock`（danger-50 底 / danger-100 边 / 圆角 12）+ 重新加载 | 面板内（不再裸放带 24px 外边距） |
| 401 | 跳登录，不显示业务页面 | 全局 |
| 无权限 | 页面级 `EmptyState`（ShieldOff + 角色说明 + 返回）；动作级直接不渲染 | `App.tsx:77` 的 `RequirePermission` 为唯一样式来源 |
| 范围收窄 | 列表顶部一条 `accent-50` 提示（"当前仅显示本部门项目"） | 筛选栏下 |

### 行操作

整行点击进详情 + 行尾 chevron；行内图标按钮 24–34px，最多 2 个；≥3 个收进下拉；危险操作不得"悬停才出现"（触屏不可达）；行内有输入控件时禁用整行跳转。

### 批量操作

勾选后在列表上方出现汇总条（`accent-50` 底 + 已选 N + 清空 + 主动作）；批量期间冻结筛选与搜索（`Requirements.tsx:115` 已有此规则）；执行前展示影响条数与后果；部分失败逐条列出失败对象，不只报"操作失败"。

### 危险操作

统一 `ConfirmDialog`：标题含对象名、正文写后果（"删除后不可恢复"）、取消在左、危险在右、默认焦点在取消、执行中双按钮禁用 + spinner。
必须确认：删除、驳回、撤回、作废/停用、发布、回滚、重置权限、清空批量。
全站禁止 `window.confirm`（现存 3 处：`ProjectDetail.tsx:2145`、`RequirementDetail.tsx:823`、`Roles.tsx:185`）。

---

## 5. 一致性审计（按影响面排序）

| # | 问题 | 位置 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| 1 | 按钮两套并存：`.btn` 213 处，`<Button>` 仅 1 个文件（ProjectFormModal）；`<Button>` 焦点态靠全局 outline 兜底、注释却称"浏览器默认"，`danger-ghost` 另写红环 | `base.css:302-439`、`ui/button.tsx:16-79` | 交互规范改一次要改两处，焦点口径三说 | 先对齐 Button 视觉与焦点，再按页替换 |
| 2 | 硬编码品牌/语义色绕过 token（侧栏 20+ 处、报表 hero、运行节点、健康环） | `Layout.tsx:40-64/118-161/252-257`、`Reports.tsx:184-260`、`Dashboard.tsx:1090`、`ReportDetail.tsx:318`、`Flows.tsx:44`、`Roles.tsx:91`、`Users.tsx:56/61`、`Software.tsx:329`、`TeamMembers.tsx:54/57`、`ui.tsx:371` | 改主色/语义色时这些区域不跟随；深色区已有 3 套绿、红字有 2 种红 | 提 `--health-*`/`--brand-deep-*`，纯替换零视觉变化 |
| 3 | 列表三套实现、行规格不一 | grid 行：`Requirements.tsx:61-71`、`Issues.tsx:392`、`Software.tsx:308-330`、`Projects.tsx`；`<Table>`：`Users.tsx:375`、`TeamHealth.tsx:400`、`ProjectRetrospective.tsx`；`Notifications.tsx:218` | 行高 9/15/17、hover 2px/4px、分隔线内外缩不一，跨模块观感跳变 | 抽 ListRow，规定 py14 + 4px 状态条 |
| 4 | 筛选栏 5 个变体 | `Requirements.tsx:323`、`Projects.tsx:497`、`Issues.tsx:291`、`Software.tsx:236`、`Reports.tsx:357`、`Flows.tsx:26` | 圆角 12/xl、内距 2.5/10·13、外边距 3.5/4/5/14 各不相同 | 抽 FilterBar，一处改全局 |
| 5 | 字阶漂移：`text-[11px]` 101 处 vs `var(--text-meta)` 47 处；出现 13.5/14.5/15.5/19 等半档 | 全站 tsx + `components.css`/`pages.css` | 排版不成体系，中文小字发糊（`base.css:66-73` 已踩过） | 锁死 1.2 的档位，新增值走评审 |
| 6 | 详情标题卡 3 套：浅色 title card / 深色项目卡 / 报表自定义渐变头 | `base.css:785-1127`、`base.css:1188+`、`ReportDetail.tsx:318` | 同一"详情"心智不同；P2 详情分层时会冲突 | P2 前择一（建议全浅色，深色只留项目） |
| 7 | 危险确认不统一：`ConfirmDialog` 仅 4 页，另有 3 处 `window.confirm` | `ProjectDetail.tsx:2145`、`RequirementDetail.tsx:823`、`Roles.tsx:185` | 不可逆操作风格与文案不可控 | 统一 DangerConfirm，清 0 处 window.confirm |
| 8 | 三态落位不一致：loading 有的包 panel 有的裸放；ErrorBlock 自带 24px margin；权限空态不在面板内；Notifications 的 Pager 未用 `flush`，在面板内又画一条分隔线与内距 | `Requirements.tsx:391`、`App.tsx:91/109`、`Notifications.tsx:249` | 同为空/错态，留白与位置不同 | 三态一律放内容面板内，脚注分页统一 `flush` |
| 9 | 徽标规格碎：23 默认 / 24 详情卡 / 22 优先级与 tag；Software 手写 22px 胶囊 | `ui/badge.tsx`、`base.css:922-943`、`Software.tsx:342-350` | 同行徽标高矮不齐 | 全部回 Badge，22px 只留 priority-tag |
| 10 | 控件高度碎：btn 38/31/43、icon 34、segmented 30/31、pager 25、select 26/32/34 | 多处 | 并排时基线不齐 | 按第 2 节固定，紧凑档只留 26/32 |
| 11 | 圆角碎（16/14/13/12/11/10/9/8/7/6/5/4 全在用）+ `!rounded` 覆盖面板 | `Requirements.tsx:323`、`Projects.tsx:497` | 组件默认值与页面预期不符，靠 important 打补丁 | 圆角收敛到 1.4，删 `!rounded` |
| 12 | 弹窗宽度无刻度：440/460/480/520/560/620/640/720/900 | 各页面 `width={}` | 同级弹窗宽度跳变 | 归并到 440/520/560/640/720/900 |
| 13 | 容器双上限：`main` 1640 与 `.page` 1380 | `Layout.tsx:881`、`base.css:187` | 大屏二次收窄，与他人页面对不齐 | 择一保留（建议 `.page` 1380） |
| 14 | 语义色组合重复定义：flag tag、授权胶囊、风险标签各写一套 | `Requirements.tsx:447-473`、`Software.tsx:342-350`、`Projects.tsx:127-133` | 同一语义不同深浅 | 抽 `SemanticTag`，底/边/字取自 1.1 |
| 15 | Notifications 手写 `.segmented`，非 tablist | `Notifications.tsx:180-190` | 键盘行为与 Tabs 不一致 | 换 `Tabs variant="segmented"` |

---

## 6. 落地方式（渐进，不做大爆炸）

**原则**：token 先行 → 组件对齐 → 新页面用新件 → 旧页面按触达替换；一个 PR 只做一类事，替换后删除旧 CSS。

1. **固化 token（1 个 PR，零视觉变化）**：`base.css` 增 `--health-green/yellow/red`、`--brand-deep-900…600`、`--brand-gold/cream`、`--radius-modal: 18px`；`globals.css` 的 `@theme inline` 增健康度与深色映射；把第 5 节第 2 条的硬编码色逐个换成变量，截图逐页对比验收。
2. **对齐基础控件**：让 `<Button>` / `Input` 与 `.btn` / `.input` 逐像素一致（统一焦点口径、disabled opacity、错误态描边）；此后新代码只用组件，旧代码触达时顺手替换。
3. **抽 4 个容器**：`FilterBar`、`ListPanel`（header/body/footer + 三态）、`ListRow`（py14 / 4px 状态条 / 行尾 chevron）、`DangerConfirm`（包 `ConfirmDialog` + 标准危险文案）。先在 P2/P3 新页面使用。
4. **按页替换**：一次一页，替换后删旧规则；禁止全局搜索替换。
5. **轻量守门（可选）**：构建前 grep 检查新增 hex、`window.confirm`、`!rounded`、非刻度弹窗宽度；命中只警告不阻断，先养成习惯。

### 每阶段通用检查清单（8 条，阶段末逐项打勾）

1. 新增代码 0 处 hex/rgb 字面量（深色面板必须在 token 内）
2. 字号只取 1.2 档位，无新增任意值
3. 按钮只有一种来源；新代码用 `<Button>`
4. 列表用 `ListPanel` / `ListRow` 或 `<Table>`，行高与 hover 一致
5. 加载 / 空 / 错 / 无权限均用统一组件且在同一位置
6. 危险操作走 `DangerConfirm`；全站 0 处 `window.confirm`
7. 弹窗宽度在刻度内；表单字段走 `FormField`
8. 筛选用 `FilterBar`；分页用 `Pager`（面板脚注 `flush`）

### P0b（部门与数据范围）

- 列表 / 看板 / 详情对同一项目显示的部门、范围标识一致
- 部门筛选器位置与形态统一（segmented 或 Select 择一，全站一致）
- 范围收窄提示条出现，文案统一（"当前仅显示本部门…"）
- 无权限页面与动作隐藏口径一致，复用 `RequirePermission`
- 侧栏当前部门/团队标识与导航激活态一致
- 空态区分"本部门暂无"与"无匹配"

### P1（系统管理）

- Users / Roles / Flows 统一用 `<Table>` 或 ListRow，行内 Select 高 32
- 角色与权限矩阵用 Badge 语义，不新造胶囊
- 删除角色、重置权限走 `DangerConfirm`
- 弹窗宽度落到 520 / 640 / 720，消除 620
- 校验 inline（`field-error`），提交中禁用
- 权限变更后菜单与页面权限态即时刷新且样式一致

### P2（里程碑、部门看板、详情分层）

- 详情四页签统一 `Tabs(page)`，页签进 URL
- 里程碑视图复用任务行规格与状态徽标，不新造表
- 点检记录统一时间线（JourneyList / Timeline 择一）
- 项目标题卡与其它详情择一统一，徽标/水印尺寸一致
- 双进度共用 `ProgressBar` / `ProgressRing`，健康色走 token
- 部门看板下钻后的计数与列表口径一致

### P3（周报）

- 周报 hero 要么收进深色 token，要么降为浅色，禁止自写渐变 + `!` 覆盖
- 周报状态（草稿/待确认/已确认/已锁定）复用 Badge
- 生成中 / 生成失败 / 无数据三态齐全
- 责任人确认走二次确认，确认后按钮消失而非禁用
- 周报与日报的条目/表格规格一致

### P4（工作台）

- 四象限同构（header 标题+计数 / 行 / footer 入口）
- 每象限独立空态、加载、错误
- 稍后 / 完成有 toast 与即时移除，计数同步
- 指标数字与点进去的列表条数一致
- 象限内行可 Tab 聚焦并有 2px 焦点环

**验收方式**：每阶段末取 6 张固定截图（列表、详情、弹窗、看板、空态、错误态）与上一阶段对比，配合第 6 节 grep 清单；只允许"更一致"，不允许"新风格"。
