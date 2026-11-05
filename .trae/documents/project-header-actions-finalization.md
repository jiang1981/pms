# 项目详情页头操作区收尾计划（页头按钮样式/位置统一 + 全量验证）

## 摘要

状态/子状态重设计的主体代码已落地（子状态派生、启动确认状态机、点检/变更/任务结构/launch-check、统计筛选、横幅、当前状态卡、历程映射、aborted 重启变更、seed 覆盖）。本次收尾聚焦用户最新追加的**页头按钮样式与位置统一**，并把剩余验证、数据核对、清理和最终报告一次做完。

结论：页头按钮组已基本符合要求（主色只给「当前最该做的一件事」，撤回类为 `btn-secondary`，流程卡只保留破坏性的「拒绝启动」）。仍需修正 1 处权限口径、补强 ≤760 纵向排布，然后完成接口矩阵、五档断点、seed 幂等/备份、迁移行数与 build 验证。

## 现状盘点（已确认）

### 设计体系基准（实际代码）

| 基准页 | 页头/操作区写法 | 依据 |
| --- | --- | --- |
| 项目列表页 | 列表操作 `btn btn-secondary btn-sm`（清空搜索）/ `btn btn-primary btn-sm`（创建项目），图标 14 | `src/pages/Projects.tsx:324-330` |
| 需求详情页 | `req-detail-actions`：右对齐、`gap: 9px`、`flex: 0 0 auto`；按钮用**默认尺寸** `btn btn-primary` / `btn btn-secondary` / `btn btn-ghost` | `src/pages/requirement-detail.css:84-89`、`RequirementDetail.tsx:651-679` |
| 周报详情页 | `report-detail-actions`：`btn btn-ghost btn-sm`（删除）/ `btn-secondary btn-sm`（发布）/ `btn-primary btn-sm`（继续编辑），图标 14 | `src/pages/ReportDetail.tsx:278-305` |
| 通用按钮 | `.btn` 高 38 / padding 0 15 / 圆角 9 / 字号 12 / gap 7；`.btn-sm` 高 31 / padding 0 11 / 圆角 7 / 字号 11 / gap 5；`.btn-secondary` 为描边；`.btn-ghost` 为无边框弱操作 | `src/styles/base.css:248-352` |

结论：项目详情页头继续用 `btn-sm`（与列表页/周报页头一致），不引入新变体；破坏性弱操作沿用既有 `btn-ghost` 属于设计体系内已有用法（周报删除同款）。

### 项目详情页头现状

`src/pages/ProjectDetail.tsx:1127-1220`：

- `planning` + `isProjectManager` + 无在途轮次 → 「启动项目」`btn-primary btn-sm`。
- `in_progress · startup_confirming`：
  - 待确认本人 → 「确认启动」`btn-primary`；
  - 负责人/管理者 → 「撤回启动确认」`btn-secondary`；
  - 两者同时命中最多 2 个按钮，主 + 次。
- `in_progress` 非启动确认：
  - `change_reviewing` → 当前节点审批人「去审批」primary；申请人「撤回变更」secondary；
  - 否则 `canCreateChange` → 「发起项目变更」primary。
- `on_hold` + `canCreateChange` → 「发起项目变更」primary。
- `aborted` + `isProjectOwner` + `canCreateChange` → 「重启项目」primary + 「发起项目变更」secondary。
- 无按钮时不渲染 `.project-detail-actions`（无空槽）。

流程卡 `src/pages/ProjectDetail.tsx:1116-1125`：仅保留 `needsStartupConfirm` 时「拒绝（填原因）」`btn btn-ghost btn-sm`；页头与流程卡无同等重复入口。

样式 `src/pages/project-detail.css:1824-1877`：右侧 `justify-content: flex-end`、`margin-left: auto`、`gap: 8px`；按钮 `min-width: 104px` + `nowrap`；≤900 全宽左对齐；≤760 保持换行、按钮 `min-width: 0`。

## 待实施改动

### 1. 页头 aborted 权限口径对齐（`src/pages/ProjectDetail.tsx`）

**问题**：`aborted` 分支用的 `isProjectOwner`（仅本人或全量数据范围），而需求写的是「负责人/管理者」，且同一页 `planning` 分支用 `isProjectManager`（含 `project:settings`）。口径不一致。

**改动**：`if (project.status === 'aborted' && canCreateChange)` 内不再判断 `isProjectOwner`，改由 `canCreateChange` 与服务端 `changeGuard` 决定；同时保留按钮顺序「重启项目 primary → 发起项目变更 secondary」，最多 2 个。

**为什么**：保持「有项目变更权限者」才能看到入口，避免仅因是 owner 但无 settings 权限出现点击后才 403 的入口；仍受服务端互斥与权限二次校验。

### 2. ≤760 页头纵向排布补强（`src/pages/project-detail.css`）

**改动**：

- `@media (max-width: 760px)`：`.project-detail-header { flex-direction: column; align-items: stretch; }`；`.project-detail-actions { width: 100%; justify-content: flex-start; gap: 7px; }`；`.project-detail-actions .btn { flex: 0 1 auto; min-width: 0; }`（现有 min-width 0 保留）。
- 保留 900–761 的「全宽换行、左对齐」规则，保证 1024 仍靠右、760 以下标题在上按钮在下。
- 不新增样式类，不新增设计体系。

**为什么**：现有 header 是 `flex-wrap` + `align-items: flex-start`，标题 `flex: 1 1 320px` 在 390 下与按钮组同排的概率取决于内容宽度；显式 `column` 可确保「标题下方、宽度不被挤压、无横向挤出」。

### 3. 流程卡按钮口径复核（不改逻辑）

- 「拒绝（填原因）」保留在流程卡，页头不出现拒绝；撤回启动确认/撤回变更只在页头。
- 流程卡 `btn-ghost btn-sm` 与周报删除同款，符合「破坏性操作不做主色实心」。
- 复核 `flowActionButtons` 为 `null` 时 `.flow-actions` 容器不渲染（现有 `hasFlowActions` 已保证）。

### 4. 演示数据与迁移（按现状，不新增可选样例）

- 保持 `scripts/seed-demo-projects.mjs` 现有覆盖：planning、startup_confirming、running、change_reviewing、on_hold、completed、aborted 七类。
- **不新增「已中止且重启变更审批中」样例**：aborted 为终态，服务端派生会忽略 reviewing 变更，该样例在界面上仍显示「已中止」，但页头因 `activeChange` 存在而隐藏「重启项目/发起项目变更」，反而让 aborted 的恢复入口不可见；aborted 项目本身已能演示重启入口，保持演示数据直观。
- 迁移 `migrateLegacyStartup()` 保留，执行时打印影响行数；不新增数据库列。

### 5. 计划文档同步

把本计划要点（页头样式基准、aborted 权限口径、断点规则、验证清单）合并回 `project-substate-redesign.md` 的 §8，最终报告按用户要求补「页头按钮样式与位置统一」一节。

## 七状态 + aborted 入口对照（目标）

| 状态 / 子状态 | 页头主按钮（primary） | 页头次按钮（secondary） | 流程卡按钮 | 可见身份 |
| --- | --- | --- | --- | --- |
| planning | 启动项目 | — | — | 负责人/管理者 |
| in_progress · startup_confirming | 确认启动 | 撤回启动确认 | 拒绝（填原因，ghost） | 待确认人 / 负责人·管理者 |
| in_progress · running | 发起项目变更 | — | — | 负责人/管理者 |
| in_progress · change_reviewing | 去审批 | 撤回变更 | — | 节点审批人 / 申请人；旁观者无入口 |
| on_hold | 发起项目变更 | — | — | 负责人/管理者 |
| completed | 不渲染 | — | — | — |
| aborted | 重启项目 | 发起项目变更 | — | 负责人/管理者；旁观者无 |

原则：同一操作不在页头与流程卡并列；破坏性「拒绝启动」只留流程卡，撤回类一律描边次按钮且只在页头；无按钮时不渲染容器。

## 验证步骤

1. **接口状态机矩阵**（`%TEMP%\pms-verify\matrix.mjs`，Node fetch + `encodeURIComponent` header）：
   - 发起启动确认 → `in_progress` / `startup_confirming`；重复发起 409；逐人确认最后一员 → `running`；拒绝/撤回 → `planning`；全自动确认 → `running`（`autoLaunched`）。
   - 点检：planning 409「项目尚未启动」；startup_confirming 409「启动确认未完成」；change_reviewing 409「变更审批中」；running 200。
   - 变更发起：planning / startup_confirming 409（文案区分）；running / on_hold / aborted 允许；completed 409；已有 reviewing 变更 409。
   - 任务：startup_confirming 允许内容/日期与增/拆/删；running 结构锁定 409。
   - launch-check：三种子状态 `state.hint` 文案。
   - aborted 重启：POST `project_status` 变更 `aborted → planning` → 走审批 → 通过后回到 planning，审计与历程含「项目重启 · 已中止 → 规划中」。
   - 结束后清理临时项目的 checkins / changes / nodes / items / startup confirmations / notifications / tasks / audit logs / projects；保留演示数据。
2. **seed 幂等与备份**：`node scripts/seed-demo-projects.mjs` 二次执行不重复插入；确认 `data/backups/pms-before-demo-projects-*.db` 生成；记录迁移影响行数（现有 1 行）。
3. **页面数字核对**：项目管理页各状态卡片数量、工作台/驾驶舱计数与 seed 输出状态分布一致，七类状态均可见。
4. **前端断点**：1280 / 1024 / 760 / 480 / 390 逐档检查页头按钮右对齐/纵向排列、无空槽、无横向溢出；确认页头与流程卡同类按钮外观一致（primary 实心 vs secondary 描边）。
5. **七状态卡片**：逐项记录阶段文案、说明行、关键信息行、按钮数量，确认无「无进行中流程」，EmptyState 仅在异常状态 key 时出现。
6. `npm run build` 通过（`tsc --noEmit && vite build`）。
7. 不执行 git、不整片杀 node 进程；后台运行中的命令不重复启动。

## 假设与取舍

- 页头按钮尺寸沿用 `btn-sm`（列表/周报页头基准），不改需求详情页的默认尺寸，避免跨页大改。
- 图标统一 13px、组内全部带图标；不新增图标与样式体系。
- `change_reviewing` 下旁观者不显示置灰的「发起项目变更」（互斥只有一个在途变更，置灰入口只会造成误触与噪音）。
- aborted 的「重启项目」为 primary，「发起项目变更」为 secondary；两者均受 reviewing 互斥约束。
- 终态不显示变更子状态（completed/aborted 即使存在 reviewing 变更，派生仍只显示终态）。
