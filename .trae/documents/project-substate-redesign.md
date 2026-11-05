# 项目状态与子状态重设计 · 实施计划

## Context

现有 `projects.status` 只有 5 档（planning / in_progress / on_hold / completed / aborted），但「启动确认中」「变更审批中」目前分别靠 `startup.active`、`activeChange` 在页面里零散判断，导致列表徽标、统计卡、工作台计数、流程卡与项目历程各自口径不一致。而且启动确认发起后项目仍是 `planning`，语义上「已经在推进启动流程」与「规划中」混在一起。

本次不新增数据库状态列，而是在服务端根据现有数据派生 `project.subState` / `subStateLabel`，并调整启动确认状态机：**发起即进入 `in_progress`，全部确认后转为正常推进，拒绝/撤回回退 `planning`**。同时按需求重写项目详情「流程状态」卡为「当前状态」卡，并补齐演示数据覆盖 7 种可见状态。

## 一、子状态模型（服务端派生，不加列）

在 `server/project-lifecycle.js` 新增：

```js
PROJECT_SUB_STATE = {
  startup_confirming: { label: '启动确认中', tone: 'warning' },
  change_reviewing:   { label: '变更审批中', tone: 'warning' },
  running:            { label: '正常推进',   tone: 'success' }
}
```

`deriveProjectSubState(project)` 返回 `{ subState, subStateLabel, subStateTone, changeReviewing }`：

- `planning`：`subState: null`，`subStateLabel: '规划中 · 待发起启动确认'`。
- `in_progress`：
  - 最新启动确认轮仍有 `pending` 且无 `rejected` → `startup_confirming`，文案「进行中 · 启动确认中」；
  - 否则存在 `reviewing` 项目变更 → `change_reviewing`，文案「进行中 · 变更审批中」；
  - 否则 `running`，文案「进行中 · 正常推进」。
- `on_hold`：有 reviewing 变更 → `change_reviewing`（「已暂停 · 变更审批中」），否则 `running`（「已暂停 · 正常推进」）。
- `completed` / `aborted`：`subState: null`，只显示「已完成 / 已中止」，**忽略 reviewing 变更**（终态不再展示变更子状态）。
- 两个条件同时成立时 `subState` 取 `startup_confirming`，另返回 `changeReviewing: true`，前端以附加徽标「变更审批中」呈现。

挂载点：
- `server/index.js` 的 `projectWithContext()`（列表 / 工作台 / 驾驶舱 / 启动接口响应）与 `projectPayload()`（详情）在 `viewProject` 结果上展开派生字段。
- `stageProjectBrief()` 可选补 `subStateLabel`（需求详情项目阶段）。
- `/api/meta` 增加 `projectSubStates`，前端常量从类型补齐。

## 二、启动确认状态机调整

`server/project-lifecycle.js`：

1. `activeStartupRound()` / `startupState().active`：状态允许 `planning` 或 `in_progress`（兼容迁移前存量），判定仍是「最新轮有 pending 且无 rejected」。
2. `initiateProjectStartup()`：
   - 先查在途轮次 → 409「启动确认已在进行中…」（覆盖重复发起 / 在途再次发起）；
   - 再要求 `planning`，否则 409；
   - 插入确认行后**立即把项目置为 `in_progress`**；
   - 若全部责任人都是负责人（无 pending）→ 直接 `startup_completed` 语义，子状态 `running`，返回 `autoLaunched: true`。
3. `confirmProjectStartup()`：最后一人确认仍先跑 `launchCheck` 日期检测，失败回滚本轮确认并 409；成功保持 `in_progress`，子状态变 `running`。
4. `rejectProjectStartup()` / `withdrawProjectStartup()`：清空本轮 pending（拒绝时记录 rejected），**项目状态回写 `planning`**，通知文案改为「项目已回退到规划中」。
5. `requireStartupActive()` 允许 `in_progress`，错误文案区分「非规划/进行中」。
6. `isStartupTaskEditor()` 改为：项目为 `planning`，或 `in_progress` 且存在在途启动确认轮次。
7. `PROJECT_LAUNCH_HINT` 文案更新为新语义。

审计动作（`STARTUP_ACTION_META`）：
- 新增 `startup_completed: '启动完成'`、`project_status_rollback: '状态回退'`。
- 旧 `auto_launch_project` 保留，展示为「启动完成（历史动作：自动进入进行中）」，保证历史记录可读。
- 路由改写：
  - `/launch` 全自动 → 写 `startup_completed`；
  - `/startup/confirm` 最后一人 → 写 `startup_completed`；
  - `/startup/reject`、`/startup/withdraw` → 写 `project_status_rollback`（detail 含「进行中」→「规划中」及待确认人数）。

## 三、受影响链路

### 1. 点检
- 后端 `POST /api/tasks/:id/checkins`：`planning` 仍 409「项目尚未启动」；`in_progress` 且子状态非 `running` → 409「启动确认未完成，暂不能点检任务」；`on_hold` 保持允许；终态保持 409。
- 前端 `ProjectDetail.tsx`：`checkinAllowed = !isPlanning && !isClosed && !(status==='in_progress' && subState!=='running')`；四处 title / aria 文案统一为「启动确认未完成，暂不能点检任务」。

### 2. 项目变更发起
- `server/change-guard.js` 的 `projectChangeGuard(projectId)` 扩展为读项目并返回状态原因：
  - `planning` →「规划中的项目无需发起项目变更，可直接调整任务与项目周期」；
  - `in_progress` 且 `startup_confirming` →「启动确认未完成，暂不能发起项目变更」；
  - `completed` / `aborted` → 终态原因；
  - 然后才做「同一项目只能有一个 reviewing 变更」互斥。
- `POST /api/projects/:id/changes` 保留权限、可见范围、负责人校验，状态判断统一交给 `assertProjectChangeAllowed()`；`running` / `on_hold` 按现有规则允许。
- 前端 `changeBlockReason` 只读服务端 `changeGuard.reason`，删除前端对 planning 的重复文案。

### 3. 任务结构
明确取舍：**startup_confirming 期间允许结构性调整（新增一级任务、拆解子任务、删除任务）**，与现状 planning 一致；启动完成后（running / on_hold / 终态）按现有锁定 + 变更审批口径。
- 新增 `isTaskStructureLocked(project)`：`startup_confirming` 返回 false，其余沿用 `isProjectLocked`。
- `POST /api/projects/:id/tasks`、`DELETE /api/tasks/:id` 改用该判断；责任人编辑业务字段仍走 `isStartupTaskEditor`（不能改责任人）。
- 项目视图增加 `structureLocked` 字段；前端阶段卡/任务面板的结构按钮使用 `structureLocked`，`isLocked` 继续用于「发起变更」入口。

### 4. launch-check
- `launchCheck()` 本身只保留日期校验（最后一人确认时仍复用）。
- `GET /api/projects/:id/launch-check` 增加 `state: { subState, subStateLabel, canInitiate, hint }`：
  - startup_confirming →「启动确认未完成，仍有 N 人待确认」；
  - running →「项目已启动，如需调整请发起项目变更」；
  - planning → 发起前日期检测提示。
- `LaunchProjectModal.tsx` 副标题/按钮提示改为「发起后立即进入进行中·启动确认中」；全自动时提示直接转为正常推进。

### 5. 统计与筛选
- 项目列表 tab「进行中」继续按 `status === 'in_progress'` 筛选，天然包含两个子状态；`counts.in_progress` 同样包含两者，无需拆数。
- `ProjectStatusBadge`（`src/components/ui.tsx`）增加可选 `label` / `tone`，列表卡与详情页头传入 `subStateLabel` / `subStateTone`，显示「进行中 · 启动确认中」等完整文案；其它页面（报表等）保持原状态文案。
- 项目管理页统计卡「进行中」、工作台 `activeProjects`、驾驶舱 `running` 均沿用 `status === 'in_progress'` 口径，与列表一致（不把启动确认中排除）。

### 6. 生命周期横幅
- `ProjectDetail.tsx` 不再在启动确认期间隐藏横幅；`in_progress · startup_confirming` 显示「启动确认进行中」+「待确认 N 人 / 共 M 位责任人，全部确认后转为正常推进」。
- class 使用 `lifecycle-banner is-in_progress is-startup-confirming`；`project-detail.css` 参照现有 `is-planning.is-startup-confirming` 增补 `is-in_progress` 同款样式语言。

### 7. 流程卡 → 「当前状态」卡（与状态重设计一起做）
- 标题「当前状态」，副标题「项目当前所处阶段与可执行的操作」。
- 删除「无进行中流程」空态分支：正常项目始终渲染阶段行。
  - 阶段行：直接显示 `project.subStateLabel`（规划中 · 待发起启动确认 / 进行中 · 启动确认中 / 进行中 · 变更审批中 / 进行中 · 正常推进 / 已暂停 · 变更审批中 / 已暂停 · 正常推进 / 已完成 / 已中止）；启动与变更并存时阶段取启动确认中，旁边附加「变更审批中」徽标。
  - 说明行：一句状态含义（规划/启动/变更/暂停/完成/中止各一条）。
  - 关键信息行（有则显示）：启动确认 `已确认/总数` + 进度条 + 待确认人；变更编号、变更项类型、`已决/节点` + 当前节点与审批人；已完成显示 `completedAt`；中止显示最后更新时间。暂停原因当前无字段，有值才显示，不造假。
  - 按钮组按子状态显隐：规划中→发起启动确认；startup_confirming→确认/拒绝（被邀请待确认人）与撤回（负责人）；change_reviewing→去审批 / 撤回申请；running/on_hold→发起项目变更（负责人且未关闭）。无可执行操作时整个按钮组不渲染。
- `EmptyState` 仅保留给防御性极端情况：`PROJECT_STATUS_META[project.status]` 不存在且无子状态信息的异常数据；正常项目不会命中，并在代码注释说明。

### 8. 项目历程
- 启动确认轮次 `launched` 识别同时接受 `startup_completed` 与历史 `auto_launch_project`。
- 状态映射：拒绝→已拒绝；撤回→已撤回（回退规划中）；全部确认且启动完成→**启动完成**；仍有 pending→待确认（发起即进行中）。
- 结论文案：撤回/拒绝写「项目状态回退为规划中」；启动完成写「项目保持进行中，子状态转为正常推进」。
- 未归轮的审计事件按服务端 `actionLabel` 展示，旧动作历史可读。

## 四、存量迁移

在 `scripts/seed-demo-projects.mjs` 增加 `migrateLegacyStartup()`（执行前已 `VACUUM INTO` 备份）：

```sql
UPDATE projects
SET status='in_progress', updatedAt=:now
WHERE status='planning'
  AND id IN (
    SELECT projectId FROM projectStartupConfirmations
    WHERE round = (SELECT MAX(round) FROM projectStartupConfirmations c2 WHERE c2.projectId = projectId)
      AND status='pending'
  )
  AND id NOT IN (
    SELECT projectId FROM projectStartupConfirmations
    WHERE round = (SELECT MAX(round) FROM projectStartupConfirmations c2 WHERE c2.projectId = projectId)
      AND status='rejected'
  )
```

执行时打印影响行数（`changes`）。不回改历史审计，由动作映射保证可读。

## 五、测试数据（seed 脚本）

现有 5 个演示项目 + 工作台项目保留，新增/调整使覆盖率满足 7 类：

| 目标可见状态 | 数据来源 |
| --- | --- |
| planning（未发起） | 现有「供应链协同平台一期建设」 |
| in_progress · startup_confirming | 新增项目 A：负责人任务自动 confirmed，另有 2 位责任人 pending |
| in_progress · running | 现有「审批中心消息聚合 2.0」（确保 in_progress）或新增运行中项目 |
| in_progress · change_reviewing | 新增项目 B：一条 reviewing 项目变更 + 待审批节点 + 变更项 |
| on_hold | 现有「车间设备巡检移动端应用建设」 |
| completed | 现有「客户服务知识库 2.0 上线」 |
| aborted | 现有「园区能耗分析平台一期建设」 |

实现：
- 新增 `seedStartupConfirmations(projectId, seed)`：无现有轮次才插入，轮次 1，`ownerName` 与任务责任人一致，负责人行 `confirmed` + comment「项目负责人自动确认」，其余 `pending`。
- 新增 `seedProjectChangeReviewing(projectId, seed)`：无同编号变更才插入 `projectChanges`（reviewing）+ `projectChangeNodes`（首节点 pending）+ `projectChangeItems`（如 task_update），不写生效结果。
- 全部按项目名称 / 变更编号幂等；任务日期仍由 `insertTask` 的日期派生后 `recalcProjectFromTasks` 计算。
- 脚本末尾输出项目状态分布 + 各 `in_progress` 项目子状态分布（用派生 SQL 与后端同口径），便于核对管理页 / 工作台数字。

## 六、修改文件清单

后端：
- `server/project-lifecycle.js`：子状态派生、启动状态机、审计 meta、结构锁定辅助。
- `server/index.js`：projectWithContext / projectPayload 挂载 subState；checkin、task add/delete、launch-check、changes 路由；审计动作。
- `server/change-guard.js`：项目状态 + 子状态互斥文案。
- `server/project-change.js`：`isTaskStructureLocked`（或从 lifecycle 导出）。
- `server/management.js`：如需把 pipeline 补 `subStateLabel`，仅透传（计数口径不变）。
- `server/stageProjectBrief`（index.js 内）：补 `subStateLabel`。

前端：
- `src/lib/types.ts`：`ProjectSubState`、`Project.subState/subStateLabel/subStateTone/changeReviewing/structureLocked`、启动状态扩充。
- `src/lib/constants.ts`：`PROJECT_SUB_STATE_META`。
- `src/components/ui.tsx`：`ProjectStatusBadge` 支持子状态文案。
- `src/pages/Projects.tsx`：列表徽标传子状态；「进行中」筛选保持。
- `src/pages/ProjectDetail.tsx`：流程卡改「当前状态」、横幅、点检禁用、历程映射、变更/任务按钮条件、toast 文案。
- `src/pages/project-detail.css`：补 `is-in-progress.is-startup-confirming` 横幅样式；流程卡复用现有样式。
- `src/components/LaunchProjectModal.tsx`：文案。
- `src/components/ProjectChangeModal.tsx`：如副标题仍写「规划中」需同步（仅文案）。

数据：
- `scripts/seed-demo-projects.mjs`：迁移 + 新增启动确认 / reviewing 变更种子 + 幂等。

## 七、验证

1. `npm run build` 通过。
2. 接口矩阵（header `x-pms-user`，只重启 3001 进程）：
   - 发起启动确认 → `in_progress` / `startup_confirming`；
   - 逐人确认，最后一员 → `running`；
   - 拒绝 → `planning`；撤回 → `planning`；
   - 在途重复发起 → 409；全自动确认 → 直接 `running`；
   - 点检：planning / startup_confirming / running / on_hold / 终态状态码与文案；
   - 变更发起：planning / startup_confirming / running / on_hold / 终态状态码与文案；
   - 任务编辑：startup_confirming 允许内容/日期与结构（增/拆/删），running 结构锁定；
   - launch-check：三种子状态的 `state.hint`。
3. 前端五档断点 1280/1024/760/480/390 用现有无头 Chrome/CDP 临时脚本截图检查无横向溢出；逐项核对 7 种状态的阶段文案、说明行、关键信息行、按钮数量，确认无「无进行中流程」。
4. 数据：脚本二次执行无重复插入；备份文件生成；迁移影响行数记录；核对项目管理页各状态数量与工作台数字；验证用临时确认/变更记录清理，演示数据保留。
5. 不执行 git，不整片杀 node 进程。

## 八、页头主操作按钮

在 `ProjectDetail.tsx` 页头右侧恢复**按状态 + 子状态 + 权限**出现的主操作区（该区域此前被删空）：

| 状态 / 子状态 | 页头按钮 | 可见身份 |
| --- | --- | --- |
| planning | 「启动项目」主按钮 → 现有 `LaunchProjectModal` | 项目负责人 / 管理者 |
| in_progress · startup_confirming | 「确认启动」主（待确认本人）；「撤回启动确认」主（发起人/负责人且非待确认本人）；同时具备时「确认启动」主 + 「撤回」次，最多 2 个 | 待确认人 / 发起人 / 负责人（管理者） |
| in_progress · running | 「发起项目变更」主 | 允许发起变更者（负责人/管理者，沿用服务端 changeGuard） |
| in_progress · change_reviewing | 「去审批」主（当前节点审批人）；「撤回变更」主（申请人）；若同时命中则「去审批」主 + 「撤回」次 | 节点审批人 / 申请人 |
| on_hold | 「发起项目变更」主 | 负责人 / 管理者 |
| completed / aborted | 不渲染、不留空槽 | — |

- **入口冲突取舍**：页头只放「当前最该做的一件事」（主 + 至多一个次），不重复「新增任务」；`拒绝启动`、`变更审批明细/节点信息`等仍只在流程卡（当前状态卡）中，避免页头误触破坏性操作。确认/撤回/发起/去审批复用现有回调与弹窗，不新增第二套逻辑。
- **change_reviewing 下旁观者**：因变更互斥只允许一个在途变更，不对旁观者显示置灰的「发起项目变更」，直接不显示，减少无效入口。
- **样式**：`btn btn-primary btn-sm` / `btn-secondary`，按钮组 `min-width` + `white-space: nowrap` 保证文案切换不抖动；≤760 页头 `flex-wrap` 纵向排列，按钮组换行且不与标题挤压；无按钮时不渲染容器。

## 九、取舍说明

- 不新增 `project.status` 枚举值，不新增数据库列；子状态全部派生，避免存量状态分裂。
- 启动确认期间保留任务结构编辑能力（与现状 planning 一致），启动完成后才进入变更审批，避免责任人确认时无法调整范围。
- 终态忽略 reviewing 变更子状态；变更发起在终态已被 409 拦截，展示层不再渲染变更子状态。
- 暂停原因无独立字段，关键信息行按「有值才显示」，不造占位。
- 子状态优先级：启动确认 > 变更审批 > 正常推进，变更并存时仅作附加徽标。
