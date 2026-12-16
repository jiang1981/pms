# PMS P2 整体 UI/UX 验收（P2e 收口）

> 评审对象：`current-changes-p2-full.patch`（基线 `73ff1a6`，87 文件，SHA-256 `e40d4c90…61df7`）
> 参照：`pms-p2-contract.md`、`frontend-style-guide.md`、上轮 `uiux-p2-review.md`（4 阻塞 / 14 重要）
> 方式：**只读走查，未修改任何源码**。截图见 `uiux-p2-shots-acceptance/`（相对本文件）。
> 评审日期：2026-12-16；视口 1440×900、820×900。

## 0. 结论

**需修复。**

P2e 把上轮最有价值的三件事做成了：**四页签与旧深链重定向全部落地**、**概览首屏收敛到「结论 + 下一步 + 4 读数」且总高 ≤2000**、**项目详情的三个抽屉改为 portal + Esc + 焦点陷阱 + 脏态确认**。交付收件箱、动态日报视图、里程碑 820 表头也都能用。

但不能判「P2 可交付」，原因是 **1 个新的阻塞**：部门看板下钻抽屉的样式只存在于 `TraceLinksPanel` 的 CSS chunk，`/board` 冷加载时样式完全没加载，抽屉整块掉进文档流——没有遮罩、没有贴边、关闭按钮跑到页面中部；这是 P2 部门看板的核心入口。另有 11 项重要问题，集中在双周点检周期、验收退回/批量、动态事件覆盖、里程碑抽屉刷新、脏态保护绕过和字号收口。

---

## 1. 环境与验证口径

| 项 | 值 |
| --- | --- |
| 仓库 | `/workspace/pms-25mpraj5`，分支 `p2-acceptance`，基线 `73ff1a6` |
| 补丁 | `git apply --check` 通过；`git apply` 通过；`git status -uall` 87 个变更 |
| 构建 | `npm install` + `npm run build` 通过（6.97s；`ProjectDetail` 764.37 kB） |
| 运行 | `npm start`，`http://127.0.0.1:3001` |
| 账号 | `admin`（林一，dataScope=all）、`shaoning`（邵宁，综合管理室负责人）、`chenchen`（陈晨，开发，dataScope=project） |
| 测试数据 | 从一级任务派生 3 个里程碑；1 次里程碑点检；2 条待验收 + 1 条退回；1 份项目日报；1 次部门点检（仅用于验证表单/刷新，评审后已把 `managementCheckinAnchorDate` 恢复为 `2027-01-04`） |

---

## 2. 阻塞问题（必须修）

### B1（新） 部门看板下钻抽屉样式未随路由加载：整块掉进文档流，冷启动不可用

**位置**：[Drawer.tsx#L79-L103](file:///workspace/pms-25mpraj5/src/components/Drawer.tsx#L79-L103)、[trace-links.css#L295-L356](file:///workspace/pms-25mpraj5/src/components/trace-links.css#L295-L356)、[TraceLinksPanel.tsx#L8](file:///workspace/pms-25mpraj5/src/components/TraceLinksPanel.tsx#L8)、[Board.tsx#L211-L221](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L211-L221)。

`Drawer` 本身写对了（`createPortal` 到 body、`aria-modal`、Esc、Tab 焦点陷阱、body 滚动锁），但 `.drawer-overlay / .drawer-panel / .drawer-body` 只定义在 `src/components/trace-links.css`，而该文件只被 `TraceLinksPanel.tsx` 引入。Vite 因此把抽屉样式打进 `TraceLinksPanel-*.css`，只有该组件 chunk 被加载时才生效。

实测：

- **直接打开 `/board`（含登录后从侧栏进入）**：`[stylesheet]` 中含 `drawer-overlay` 规则的数量为 **0**；打开下钻后 `.drawer-overlay` 的 `position` 计算值为 `static`，抽屉被渲染在 `<footer>` 之后，页面高度从 900 → 1547；焦点自动跳到关闭按钮，`scrollY` 从 0 直接跳到 319；820 下抽屉变成页面中部的 560×598 白块。
- **先访问 `/projects/3` 再客户端切到 `/board`**：同一条规则数量变为 **1**，抽屉 `position: fixed`、右侧 560px、`z-index 70`、遮罩正常——同一个功能「有时好、有时坏」。

**影响**：部门负责人从侧栏或收藏夹直接进看板时，下钻抽屉没有遮罩、没有贴边、关闭按钮不在视口内，首次进入会以为“点卡片没反应”；点检、项目快照、打开详情全部走不通。属于核心入口的流程中断。

**改法**：把 `.drawer-*` 从 `trace-links.css` 移到全局样式（`base.css` 或 `components.css`），或直接在 `Drawer.tsx` 内 `import './drawer.css'`。顺手加一条构建后校验：抽屉 CSS 必须出现在入口 CSS，不允许只存在于懒加载 chunk。

**证据**：

![看板下钻掉进文档流（1440 整页）](uiux-p2-shots-acceptance/board-drill-future-1440.png)
![看板下钻在 820 成为页面中部白块](uiux-p2-shots-acceptance/board-drill-820.png)
![点检表单同样掉在页脚之后](uiux-p2-shots-acceptance/board-checkin-form-full-1440.png)

---

## 3. 重要问题（P2 收口前应处理）

### I1 未来周期没有“当前周期”：双周点检在 2026-12 整体不可用

**位置**：[management-checkin-service.js#L25-L29](file:///workspace/pms-25mpraj5/server/management-checkin-service.js#L25-L29)、[#L79-L97](file:///workspace/pms-25mpraj5/server/management-checkin-service.js#L79-L97)；[Board.tsx#L473-L477](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L473-L477)。

上轮 B3 的两个破坏性点已经修掉：

- 服务端拒绝提前写入：默认锚点下 POST 返回 **409** `CHECKIN_NOT_STARTED`「双周点检尚未开始，不能提前写入」；
- 页面不再把未来周期伪装成“本周期”：页头显示「双周点检将于 **2027-01-04** 开始」，表单隐藏。

但系统日期是 2026-12-16，锚点固定 `2027-01-04`，`index` 仍被夹到 0，于是**没有当前周期**：所有项目 `not_started`、点检覆盖率恒为 0，部门负责人在 1 月 4 日前无法做任何双周点检。契约 §4.1 的 `due / overdue / not_required` 在这三周内都失真。

**改法**：`today < anchor` 时回退到“最近一个已开始周期”（允许负 index），或把种子锚点改到已开始的周一；看板仍显示“下期”，但当前周期可点检。

**证据**：

![页头显示 2027-01-04 开始、覆盖率 0%](uiux-p2-shots-acceptance/board-1440.png)

### I2 退回验收仍显示“通过 / 退回”，点击报错；批量操作会把退回项算进去

**位置**：[ProjectDetail.tsx#L4350-L4405](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4350-L4405)（收件箱合并 pending + returned，未按 result 区分动作）、[#L1336-L1357](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L1336-L1357)（批量串行、首个失败即中断）。

实测：把 3 条待验收批量通过 2 条、退回 1 条后，退回行仍渲染「通过 / 退回」；点「通过」toast 返回「该验收已处理」（服务端 409）。批量选择里也包含退回项，若混选，前面的条目会先被写入，遇到退回项即中断，只报一条错误，无法知道哪几条成功。

**影响**：退回项是不可再决策状态，界面却提供可点击动作；批量混选会造成“部分成功、整体报错”的不可解释状态。

**改法**：`result === 'returned'` 时不渲染决策按钮（或改为「重新申请」入口）；批量只收集 `pending`，逐条返回结果并列出失败对象；提交前加确认。

**证据**：

![退回行仍可点通过，报“该验收已处理”](uiux-p2-shots-acceptance/pd-delivery-returned-approve-1440.png)

### I3 批量验收无二次确认、无影响条数，动作离选择区太远

**位置**：[ProjectDetail.tsx#L4325-L4343](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4325-L4343)、[#L1336-L1357](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L1336-L1357)。

勾选 2 条后，卡片右上角出现「批量通过 2 / 批量退回」，点击**立即执行**（实测 `[role=dialog]` 数量为 0），没有规范要求的“执行前展示影响条数与后果”，也没有全选、清空选择、批量条。批量通过是写验收结论的不可逆动作。

**改法**：选择后在列表上方出现批量条（已选 N / 清空 / 主动作），执行前用 `ConfirmDialog` 展示“将通过 N 条验收，验收后任务确认进度变为 100%”；批量退回沿用现有原因框并逐条列出失败。

**证据**：

![勾选后批量按钮出现在卡头](uiux-p2-shots-acceptance/pd-delivery-bulk-selected-1440.png)

### I4 动态页事件覆盖不足：验收、任务、Issue、版本、审批、需求、项目、变更全是 0

**位置**：[ProjectDetail.tsx#L4572-L4585](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4572-L4585)（9 个事件筛选 chip）、[index.js#L4956](file:///workspace/pms-25mpraj5/server/index.js#L4956)（事件类型表承诺 `acceptance.applied/approved/returned/cancelled`）。

实测（同一项目、刚完成 2 次验收通过 + 1 次退回 + 1 份日报）：

```
total 5
milestone.created 3 · milestone.checkpoint 1 · management_checkin.created 1
task 0 · acceptance 0 · status 0 · approval 0 · issue 0 · version 0 · requirement 0 · project 0 · change 0
```

筛选条上有「任务 / 验收 / Issue / 版本 / 审批 / 需求 / 项目 / 变更」，点进去全是空态；验收决策没有 `emitActivity`。

**影响**：动态页看起来“统一事件流”，实际只有里程碑与部门点检；用户从验收/任务回来查不到刚才的动作，可追溯链路断在详情页。

**改法**：在验收决策、任务结构/进度变更、Issue 状态、版本评审/发布、审批节点、需求关联处补 `emitActivity`；无事件的类型先隐藏 chip，避免“可筛但永远为空”。

**证据**：

![动态页仅有里程碑和点检事件](uiux-p2-shots-acceptance/pd-activity-filled-1440.png)

### I5 里程碑点检保存成功，抽屉详情与「信心」不刷新

**位置**：[ProjectDetail.tsx#L1374-L1388](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L1374-L1388)（只 reload 列表与项目，不更新 `milestoneDrawer`）、[#L4811-L4857](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4811-L4857)（详情读打开时的快照）。

实测：打开第二个里程碑，选「有风险 / 信心 低」并保存，toast 显示「点检已记录」，点检历史立即出现「2026-12-16 有风险 · 林一」，但上方详情仍是「信心 中 / 进度 30% / 验收 1/3」。

**影响**：用户以为没保存，重复点检（同日第二次会报「今天已经点检过该里程碑」）；点检结果与详情矛盾。

**改法**：保存成功后用返回的里程碑或 `milestones.data.items` 中对应项 `setMilestoneDrawer` 刷新；同日重复点检时把「保存点检」改为 disabled + title，而不是提交后报错。

**证据**：

![保存成功、历史已出现，但详情仍显示信心中](uiux-p2-shots-acceptance/pd-milestone-saved-stale-1440.png)

### I6 脏态保护被「X / 关闭」按钮绕过；周状态弹窗仍会丢内容

**位置**：[ProjectDetail.tsx#L4713-L4739](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4713-L4739)（任务抽屉 X 直接 `setDrawerTask(null)`）、[#L4811-L4841](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4811-L4841)（里程碑 X）、[Board.tsx#L235-L237](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L235-L237)（看板抽屉 X 直接 `onClose`）。

`onBeforeClose` 只在 Esc 和遮罩点击时触发；右上角 X 与底部「关闭」直接清空状态。实测：里程碑抽屉输入文字后点 X，抽屉立即关闭，没有确认。周状态弹窗同样：输入 30 字后按 Esc，弹窗关闭且内容未保存（`[role=dialog]` 归零，页面无该文本）。

**改法**：所有关闭入口统一走 `requestClose()`（X、关闭按钮、Esc、遮罩）；周状态/日报编辑器接 `useUnsavedGuard`；确认文案按场景区分（点检 / 周状态 / 日报），不要复用“行内改动需要写入日报”。

**证据**：

![Esc 时能弹确认（说明守卫存在）](uiux-p2-shots-acceptance/pd-milestone-dirty-confirm-1440.png)

### I7 共用 `ProjectCard` 没有宽度策略：197px 与 1069px

**位置**：[ProjectCard.tsx#L106](file:///workspace/pms-25mpraj5/src/components/ProjectCard.tsx#L106)（`w-full`）、[ProjectBoard.tsx#L32-L36](file:///workspace/pms-25mpraj5/src/components/ProjectBoard.tsx#L32-L36)（5 列 + min 720）、[Board.tsx#L616-L618](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L616-L618)（`min-w-[270px] flex-1`）。

上轮「两套卡片」已经统一为同一个组件，这是进步；但同一张卡在两端宽度差 5 倍：

- 项目列表 · 看板：5 列，泳道 **211px**、卡片 **197px**，12.5px 标题 + 两列 11px 指标被压得很紧；
- 部门看板：只有 1 个泳道时 `flex-1` 把泳道拉到 **1087px**、卡片 **1069px**，左侧信息、右侧“确认 35%”之间出现大片空白。

另外两个泳道壳仍不同：列表看板 `rounded-[12px] bg-[var(--surface-soft)]`，部门看板 `rounded-[10px] bg-[var(--surface-muted)]`。

**改法**：给 `ProjectCard` 定 `min-w-[248px] max-w-[320px]`，泳道固定 248–300px + 横向滚动；部门看板单泳道时靠左而不是拉满；泳道壳统一成一个 `panel` 变体。

**证据**：

![列表看板卡片 197px](uiux-p2-shots-acceptance/projects-board-1440.png)
![部门看板单泳道 1069px](uiux-p2-shots-acceptance/board-1440.png)

### I8 看板筛选无结果时显示“本部门还没有项目”

**位置**：[Board.tsx#L462-L463](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L462-L463)（`empty` 只看 `metrics.projects.total === 0`）、[#L611-L614](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L611-L614)。

`?status=aborted`（本部门无已中止项目）实测：`metrics.projects.total = 0`、`lanes = []`，页面显示「本部门还没有项目」，而正确文案应是「没有符合条件的项目」+「清空筛选」。指标区同时显示“数据截至 —”与 10 个 0，进一步像“部门真的没有项目”。

**改法**：先判断 `filtered`（有筛选参数）再判断 `metrics.projects.total`；`empty && filtered` 用筛选空态，并给“清空筛选”动作。

**证据**：

![筛选无结果却提示部门没有项目](uiux-p2-shots-acceptance/board-filtered-empty-1440.png)

### I9 字号/控件仍越出规范

**位置**：[Board.tsx#L76](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L76)（指标 24px）、[#L251](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L251)（10px）、[#L96-L99](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L96-L99)（select 30px）、[#L538-L543](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L538-L543)（input 28px）；[ProjectDetail.tsx#L2883](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L2883)（14px）、[#L4735](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4735) / [#L4831](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4831)（15px）、[#L3963](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L3963)（28px 手写分段）、[#L4564](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4564)（24px 手写胶囊）。

渲染后实测：

| 页面 | 越界项 |
| --- | --- |
| `/board` | 指标数字 **24px ×10**（规范 22）；看板抽屉标签 **10px ×3**（规范 11）；select 30 / input 28（紧凑只允许 26 或 32）；卡头按钮 32px |
| `/projects/3` 概览 | 结论标题 **14px ×1**（14 不允许）；抽屉标题 15px（任务/里程碑各 1） |
| `/projects/3?tab=tasks` | 三视图「列表/看板/里程碑」是手写 28px 分段（规范 30，且内容分区应使用 `Tabs` page）；`ProjectCard` 标题 12.5（规范 13） |
| 看板抽屉 | 「问题构成」一行 **6 枚 Badge**（规范 ≤3，超出收 `+N`），且键名仍是 `open/in_progress/resolved/closed/p0p1/overdue` |

20px 圆环数字与 104px 水印是存量，不列为本轮新增。

**改法**：24→22、14→13/16、15→16、10→11；筛选控件回到 32（或 26），三视图改用 `Tabs`；Badge 收 `+N` 并中文化。

### I10 周状态仍忽略「上一期」

**位置**：[ProjectDetail.tsx#L2925-L2946](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L2925-L2946)；服务端已返回 `statusUpdate.latest`（[status-updates.js#L59-L66](file:///workspace/pms-25mpraj5/server/status-updates.js#L59-L66)），前端仍只读 `latestState / latestSummary`。

当前周期没写时，卡片显示「本周待更新」+ 占位文案；`latest` 里的上一期摘要没有任何入口。上轮 I9（周状态上一期）未关闭。

**改法**：`latestState` 为空且 `latest` 存在时显示「上期（12-07~12-13）：…」+「补交本周」；周状态弹窗用 `latest` 预填。

### I11 四页签缺少 `tabpanel` 关联

**位置**：[Tabs.tsx#L58-L90](file:///workspace/pms-25mpraj5/src/components/Tabs.tsx#L58-L90)、[ProjectDetail.tsx#L2854-L2864](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L2854-L2864)。

Radix `Tabs` 只渲染了 `TabsList/Trigger`，页签内容在组件外按 `tab` 条件渲染，没有 `TabsContent`。实测每个「概览/任务/交付/动态」的 `aria-controls` 指向的 ID **均不存在**，页面 `[role="tabpanel"]` 数量为 **0**。键盘方向键可切换（Radix roving tabindex 生效），但读屏软件找不到对应面板。

**改法**：用 `TabsContent` 包住四段内容，或给当前内容区补 `role="tabpanel"` + `aria-labelledby` 与动态 ID。

---

## 4. 次要问题

| # | 位置 | 问题 | 改法 |
| --- | --- | --- | --- |
| M1 | [ProjectDetail.tsx#L2893-L2900](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L2893-L2900) | 概览「下一步」用原生 `<a href>`，点击整页刷新（实测 `window.__marker` 丢失） | 改用 `Link` / `navigate`，保留 SPA 状态 |
| M2 | [ProjectDetail.tsx#L2859](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L2859) | 交付页签计数只算 `acceptance.pending`，退回 1 条时仍显示「交付 0」，与收件箱「退回 1」矛盾 | 计数改为 pending + returned |
| M3 | [detail-tabs.ts#L15](file:///workspace/pms-25mpraj5/src/lib/detail-tabs.ts#L15) | `?tab=documents` 重定向到 `delivery&section=documents`，但页面不消费 `section`，不定位文档区 | 读取 section 并滚动/聚焦文档面板 |
| M4 | Trace 面板链接 | 里程碑链接为 `/projects/3?tab=tasks&view=milestone&milestone=1`，页面不消费 `milestone`，只落到里程碑列表 | 打开对应里程碑抽屉 |
| M5 | [Board.tsx#L534-L543](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L534-L543) | 「负责人」是 110px 无标签 input，与左侧 label+select 不一致；搜索在 1440 被挤到第二行右侧，留下大片空白 | 统一 `FilterBar`，加 label/SearchChips/清空 |
| M6 | [Board.tsx#L569-L581](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L569-L581) | 403 页头描述仍显示「部门 · 加载中」；部门下拉仍列出无权部门；导出链接在错误态仍可聚焦 | 错误态用部门名/「—」，过滤无权部门，导出 `aria-disabled` + `tabindex=-1` |
| M7 | [Board.tsx#L258-L264](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L258-L264) | 问题构成英文枚举与 6 枚 Badge（见 I9） | 中文标签 + 收 `+N` |
| M8 | 动态页 | 「Issue」等中英混排；日报视图仍显示事件类型 chips（在日报视图无意义）；「项目动态 N 条」在日报视图指事件数 | 视图切换时隐藏不适用筛选，计数区分事件/日报 |
| M9 | 导出 CSV | 首行「数据截至」是 ISO 串 `2026-12-16T09:46:05Z`，与页面「12月16日」不一致 | 用 `formatDateTime` |
| M10 | 看板页脚 | 点检周期与页头日期格式仍混用 ISO / 中文 | 统一 `formatDate` 区间 |
| M11 | 概览 820 | 总高 1867（1440 为 1651），离 2000 只剩 133px；最近动态/链路再多两条就会超 | 820 下压缩最近动态为 3 条或折叠 |
| M12 | 看板抽屉 | 「最近点检」只显示 3 条，没有「查看全部点检」；点检表单仍缺「备注」 | 复用 `getManagementCheckins` 补历史入口与备注 |
| M13 | 里程碑 | 同日重复点检提交后才报「今天已经点检过该里程碑」 | 预估后直接 disabled + title |
| M14 | 验收收件箱 | 没有全选/清空选择；批量动作在卡头，离勾选区远 | 选择后出汇总条 |

---

## 5. 上轮 4 阻塞 + 14 重要项关闭情况

### 5.1 四个阻塞

| 编号 | 上轮问题 | 本轮结论 | 证据 |
| --- | --- | --- | --- |
| B1 | 三个抽屉 fixed 包含块 / 820 压顶栏 / 无 Esc / 无焦点 | **部分关闭**：项目详情的任务与里程碑抽屉已 portal + `z 70` + Esc + 焦点陷阱 + 无障碍；部门看板抽屉因 CSS chunk 未加载而失效，升级为本轮新阻塞 B1 | `board-drill-820.png`、`pd-task-drawer-1440.png` |
| B2 | 点检风险 `[object Object]` 入库 | **关闭**：风险预填为「5 个叶子任务确认进度未达 100%」；历史对旧数据有「历史记录含结构化风险…」兜底 | `board-checkin-form-full-1440.png` |
| B3 | 点检周期落在未来且允许写入 | **部分关闭**：写入被 409 拒绝、页头改「将于 2027-01-04 开始」；但当前没有已开始周期，见 I1 | `board-1440.png` |
| B4 | 提交点检后卡片/指标不刷新 | **关闭**：提交后卡片即时「已点检 · 邵宁」，覆盖率 0% → 100%（1/1） | `board-after-checkin-1440.png` |

### 5.2 十四项重要

| 编号 | 上轮问题 | 本轮结论 | 说明 |
| --- | --- | --- | --- |
| I1 | 看板无 PageHeader | **关闭** | H1 36px、eyebrow「交付中心 · 部门视角」、`.page-header` 均与列表一致 |
| I2 | 卡片/泳道两套、单泳道拉满 | **部分关闭** | `ProjectCard` 已共用；泳道壳仍两套，单泳道 1069px、列表卡 197px（本轮 I7） |
| I3 | 指标口径混用 | **关闭** | 全部按 `filtered` 计算，页面标注「当前为筛选口径 / 部门全量口径」；`?status=aborted` 时总数与泳道同为 0 |
| I4 | 筛选缺负责人/时间窗/排序、非规范 | **部分关闭** | 负责人、分组、排序已加；时间窗仍缺；控件 28/30px、无标签、无 chips（M5） |
| I5 | 页脚 NaN | **关闭** | 页脚显示「数据截至 12月16日」 |
| I6 | 三态裸放、403 给重试 | **大部分关闭** | 加载/错误进面板；403 与无权限改 `EmptyState` + 返回项目列表；导出仍可聚焦（M6） |
| I7 | 抽屉无 Esc/焦点，脏态丢失 | **部分关闭** | Esc/焦点/遮罩守卫已做；X/关闭绕过守卫，周状态弹窗仍丢内容（I6） |
| I8 | 行内「保存」不保存、值不带入日报 | **部分关闭** | 剩余 3h 已带入日报「剩余工时」，无需二次录入；按钮仍叫「保存」，文案仍易误解 |
| I9 | 周状态忽略上一期 | **未关闭** | 服务端已给 `latest`，前端仍未显示（I10） |
| I10 | 新增写动作在历程不可见 | **部分关闭** | 里程碑创建/点检、部门点检已进事件流；验收/任务/Issue/版本/审批等仍为 0（I4） |
| I11 | 导出三个按钮同文件 | **关闭** | 实测 projects / checkins / metrics 表头分别为项目、点检、指标 |
| I12 | 字号/控件越界 | **部分关闭** | 10.5 改成了 10/11，但仍 24×10、14、15、10×3；手写 28px 分段、6 Badge 仍在（I9） |
| I13 | 里程碑「达成」可选、保存不刷新、820 丢表头 | **部分关闭** | 「达成」在未全验收时 disabled + 提示；820 改内联标签；保存后详情/信心仍不刷新（I5） |
| I14 | 四页签未落地、链路组件缺失 | **关闭** | 四页签 + 旧深链重定向全部生效；`TraceLinksPanel` 9 条关联均可点；仅 `milestone/section` 参数未消费（M3/M4） |

---

## 6. 五项重点走查结果

### 6.1 四页签与旧深链（1440 / 820）

- 页签「概览 / 任务 / 交付 / 动态」均可用；`?tab=tasks` 刷新后保持任务页；任务三视图 `view=list|board|milestone` 可刷新、可回退。
- 旧深链实测：
  - `?tab=documents` → `?tab=delivery&section=documents`
  - `?tab=journey` → `?tab=activity`
  - `?tab=daily` → `?tab=activity&view=daily`
  - `?tab=changes` → `?tab=activity&types=change`
  - 未知 `?tab=nonsense` → `/projects/3`（概览），不报错。
- 820 四页签不横向滚动；详情页整体 `scrollWidth = clientWidth = 820`。
- 问题：`tab` 的 `aria-controls` 指向不存在面板（I11）；交付计数忽略退回（M2）；`section/milestone` 参数不消费（M3/M4）。

### 6.2 概览首屏与折叠区

- 首屏顺序为：结论 + 下一步 + 4 读数 → 周状态 → 今日待办 → 最近动态 → 折叠条 → 链路关系。
- **总高：1440 = 1651，820 = 1867，均 ≤2000**；首屏 900 内能看到结论、下一步与 4 读数（结论卡 344–443）。
- 折叠区「展开进度 / EVM / 风险」正常展开（1440 展开后总高约 4900），管理视角、进度、EVM、资源风险区块完整，无布局断裂。
- 问题：结论标题 14px（I9）；「下一步」整页刷新（M1）；820 余量仅 133px（M11）；展开后的「管理视角」与首屏结论信息重复。

![概览 1440](uiux-p2-shots-acceptance/pd-overview-final-1440.png)
![概览 820](uiux-p2-shots-acceptance/pd-overview-final-820.png)
![折叠区展开](uiux-p2-shots-acceptance/pd-overview-expanded-1440.png)

### 6.3 交付页收件箱与批量验收

- 收件箱能正确显示待验收/退回、申请人、等待天数、缺证据、退回原因；3 条待验收 → 批量通过 2 条 → 通过/退回计数实时更新 → 再退回 1 条，流程可走通。
- 问题：批量无确认、无影响条数（I3）；退回项仍可决策（I2）；无全选（M14）；页签计数不含退回（M2）。

![收件箱](uiux-p2-shots-acceptance/pd-delivery-inbox-1440.png)

### 6.4 动态页事件流与日报视图

- 事件流按时间倒序，分组标签、操作人、时间、摘要正常；「历史回填」有标记；「查看目标」可跳转。
- 日报视图按日期分组，显示人数、条数、工时、任务进展、剩余工时、阻塞；实测 1 份日报渲染正确。
- 问题：事件类型覆盖严重不足（I4）；日报视图仍显示类型 chips（M8）；「项目动态 N 条」在日报视图指事件数（M8）。

![事件流](uiux-p2-shots-acceptance/pd-activity-filled-1440.png)
![日报视图](uiux-p2-shots-acceptance/pd-activity-daily-filled-1440.png)

### 6.5 统一组件、字号、820 表头、脏态

- `ProjectCard` 已统一（部门看板与项目列表看板同一组件、同一 `ProjectSummary`），这是本轮最明显的收敛；但宽度策略缺失（I7）。
- 字号仍有 24/15/14/10 四处越界，手写分段与 6 Badge 仍在（I9）。
- 里程碑 820：表头隐藏、行内补「计划：/进度：」标签，**已修复**；「达成」在 0/3 验收时 disabled 且有说明。
- 脏态：Esc/遮罩能弹「放弃未提交的改动？」，但 X/关闭绕过；保存后里程碑详情不刷新（I5/I6）。

![里程碑 820 内联标签](uiux-p2-shots-acceptance/pd-tasks-milestone-820.png)
![任务抽屉 portal + 焦点](uiux-p2-shots-acceptance/pd-task-drawer-1440.png)
![行内剩余工时带入日报](uiux-p2-shots-acceptance/report-modal-prefill-1440.png)

---

## 7. 优先修复 5 项（建议顺序）

1. **B1 抽屉样式全局化**：`.drawer-*` 移出 `TraceLinksPanel` chunk；验收「冷加载 /board → 点项目卡」必须贴右边、有遮罩、X 在视口内、Esc 可关。
2. **I1 点检周期回到当前**：锚点在今天之后时回退到最近已开始周期；否则双周点检在 P2 验收期不可用。
3. **I2/I3 验收收件箱**：退回项只读；批量仅作用于 pending、执行前确认、逐条报结果；补全选与批量条。
4. **I4/I5 动态与里程碑**：补验收/任务/Issue/版本/审批事件；保存里程碑后刷新抽屉详情与信心。
5. **I6/I9 交互与规范收口**：X/关闭统一走 `requestClose`；24→22、14→13/16、15→16、10→11，三视图改用 `Tabs`，Badge 收 `+N`。

---

## 8. 复评清单（窄口径）

- [ ] 冷加载 `/board`：下钻抽屉 `position: fixed`、右侧 560、遮罩、`z-index 70`；820 为底部 sheet；Esc 关闭；Tab 不出抽屉。
- [ ] 今天所在双周可点检；未来周期显示“下期开始”且不可提交；提交后卡片与覆盖率即时变化。
- [ ] 退回验收只读；批量只含 pending，有确认与逐条结果；部分失败能列出对象。
- [ ] 动态页能看到验收通过/退回、任务进度、Issue、版本、审批事件；无事件类型不显示 chip。
- [ ] 里程碑点检保存后，详情「信心/进度/验收」与历史同时更新；同日重复点检提交前 disabled。
- [ ] 抽屉 X、底部关闭、Esc、遮罩四个入口都触发脏态确认；周状态弹窗 Esc 不再丢内容。
- [ ] 首屏 1440/820 总高仍 ≤2000；820 不横向滚动。
- [ ] 字号只剩 11/11.5/12–12.5/13/16/17/18/22/30（加页面/hero clamp）；筛选控件 32 或 26；三视图用 `Tabs`。
- [ ] 旧深链 `documents/journey/daily/changes` 重定向正确；`section=documents` 能定位文档区。

---

## 9. 附：评审产生的数据

- 项目 3：派生里程碑 3 个（数据底座、客户视图、测试与发布）；里程碑点检 2 次（同日不同里程碑）。
- 验收：任务 9 退回、任务 10/12 通过；交付页当前「待验收 0 · 退回 1」。
- 日报：项目 3 一份日报（林一，2h，客户行为数据接入，剩余 3h）。
- 部门点检：在临时把 `managementCheckinAnchorDate` 设为 `2026-12-07` 时写入 1 条（周期 12-07~12-20，邵宁，rev 1），用于验证风险预填与提交刷新；评审结束已把锚点恢复为 `2027-01-04`。
- 截图：`uiux-p2-shots-acceptance/`（22 张，均为 1440 或 820 实拍）。

---

## 10. 验收结论

**需修复。**

本轮不判「P2 可交付」。P2e 的页签、概览、交付收件箱、动态视图、里程碑 820 表头、日报带入均达到可验收状态；但部门看板下钻抽屉在冷加载下没有样式（阻塞 B1），加上双周点检当前无周期、退回验收仍可决策、动态事件覆盖不足、里程碑保存后不刷新、脏态关闭被绕过、字号仍越界，P2 还不能作为对外可交付版本。

修复 B1 与 I1–I4 后，按 §8 的窄口径清单复评一次即可给出「可交付」结论。评审过程未修改任何源码。
