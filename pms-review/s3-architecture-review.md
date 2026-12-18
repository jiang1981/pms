# S3 架构与权限改动复评

- 复核分支：`fix/whole-system-s0`
- 复核 HEAD：`45b4de1`（S3a `bd69fd3`、S3b `bfbe983`、S3c `45b4de1`）
- 复核方式：把 `45b4de1` 整棵树导出到临时目录做静态核对，逐条对照接口实现、路由守卫、角色权限与 P0/P3/P5 契约；未启动服务、未运行 `test/s3.test.mjs`（工作区无 `node_modules`）
- 证据约定：下文 `路径:行号` 均指 `45b4de1` 树内位置；契约指 `pms-p5-contract.md` / `pms-p3-contract.md` / `pms-p0-contract.md`
- 评审性质：架构与权限复评，不是代码风格评审

---

## 0. 结论

**结论：仍需修复。**

S3 的方向是对的：门禁在提交/部署两个主路径上生效，立项审批确实接进了统一审批引擎，负责人能力集、部门周报档位、升级域角色、`managerId` 单一真相源都有实质改动，且大部分细节实现是干净的。

但有三处会让"已交付"站不住：

1. **升级门禁默认值与 P5 契约正面冲突**：契约明确"平台通用软件允许发布，仅 `projectGate.warning`"，S3a 改成默认 409；同时产品内没有把 `upgradeRequireProject` 设为 0 的入口，也没有配置审计，导致这类软件既不能按契约发布，也没有受控的豁免路径。
2. **立项审批"接上了，但不能安全使用"**：部门负责人自己建项目时，唯一候选就是发起人，过滤后为空，预检直接 400；驳回/撤回/取消是空实现，项目与需求已经 `converted` 不回退；前端完全没有承接 `initiationApproval`。
3. **回滚是"生效路径"，但没有执行新的项目归属门禁**：`rollbackRelease` 算了 gate 却从不检查，直接创建 `deploying` 发布并切通道指针；默认 `PMS_P5_ROLLBACK` 为开。

| 复核项 | 结论 | 摘要 |
|---|---|---|
| 1. 升级门禁路径 | 部分通过 | submit/deploy 已拦住；create/update 只落快照；rollback 漏检；默认值与契约冲突；0 不可配、无审计；平台通用软件无解除路径 |
| 2. 立项审批接线 | 不通过 | 负责人自建项目 400、驳回空转、前端零接线、创建与审批跨事务有崩溃窗口、specified 节点不可用 |
| 3. 权限语义 | 部分通过 | I4 覆盖 6 个主入口但有 all-scope 越权；I12 与 P3/R5 一致；I13 让 developer owner 失去审阅入口；I15 与运行时键对齐 |
| 4. I5 组织迁移 | 基本通过 | 幂等/备份/schema/失败拒绝启动达标；`managerId` 与 `dataScope`、团队管理范围未联动；成员归属仍双轨；回滚承诺不成立 |
| 5. 新越权/不一致/断点 | 有问题 | 见第 5、6 节 |

---

## 1. 升级门禁（S3a）

### 1.1 路径覆盖矩阵

| 路径 | 是否执行门禁 | 行为 | 结论 |
|---|---|---|---|
| `createRelease` 草稿创建 | 是 | 计算 `projectGate` 并落库，**不因 errors 拒绝** | 合理（草稿允许带门禁问题，提交时才拦） |
| `updateRelease` | 是 | 重算并落库，不拒绝 | 合理（同上；但 UI 必须显著展示错误） |
| `preflightRelease` | 是 | 返回 gate 供表单预检 | 合理 |
| `submitRelease` | 是 | `!gate.ok` → 409 + 第一个错误码 | 通过 |
| `deployRelease` | 是 | 部署前重算，`!gate.ok` → 409 | 通过 |
| `rolloutRelease` | 否 | 只校验比例不超过审批上限 | 可接受（状态已是 deploying，部署时已校验） |
| `pauseRelease` / `resumeRelease` / `withdrawRelease` | 否 | 状态流转 | 可接受（不产生新的现场生效） |
| `rollbackRelease` | **算了但不检查** | 创建 `deploying` 回滚发布 + 切通道指针 | **不通过** |
| 设备端 `check` / 下载 | 间接 | 只下发给通道指针指向的发布 | 依赖上游，可接受 |

证据：

- 提交拦截：`server/upgrade-release-service.js:658-671`
- 部署复核：`server/upgrade-release-service.js:812-820`
- 草稿落快照：`server/upgrade-release-service.js:478-488`
- 门禁实现：`server/upgrade-gate.js:113-140`
- 回滚：`server/upgrade-release-service.js:1172-1226`（`const gate = evaluateUpgradeGate(...)` 之后直接进事务，无 `gate.ok` 判断；1189-1195 以 `deploying` 插入，1228 起切通道指针）

### 1.2 默认值与 P5 契约冲突（阻塞）

P5 契约明确写了两条：

- §7 规则 4：**"无项目归属：平台通用软件允许发布，但 `projectGate.warning='无项目归属'`，审批人可见。"**（`pms-p5-contract.md:660`）
- §7 规则 6：**"回滚到曾审批版本不受『项目完成』限制（安全恢复优先），但仍校验制品/签名/平台。"**（`pms-p5-contract.md:662`）

S3a 把 `upgradeRequireProject` 默认设为 `'1'`（`server/p5-migration.js:34`），并把 `PROJECT_MISSING` 变成 `fatal:true, overridable:false` 的 error（`server/upgrade-gate.js:113-140`）。这等于单方面改写契约规则 4，而：

- 三个提交都没有更新 `pms-p5-contract.md`；
- `test/p5.test.mjs` 只是把"允许 + warning"改成"409"（`test/p5.test.mjs` 中 D5 段），没有覆盖"平台通用软件"这一受契约保护的场景；
- 没有产品层开关或白名单来表达"这套软件就是平台通用软件"。

**影响**：只要现场存在无项目归属的软件版本，正常发布路径被彻底封死；这不是"更严格"，而是"契约允许的场景被删除"。

### 1.3 显式设 0 的放行：不可达、不可审计（阻塞的一部分）

- `upgradeRequireProject` 只存在于 `P5_CONFIG`（`server/p5-migration.js:24-49`），**不在** `DEFAULT_CONFIG`（`server/work-progress.js:12-69`）。
- 唯一配置写入口 `PUT /api/config` 走 `updateConfig`，后者对不在 `DEFAULT_CONFIG` 的 key 直接 400"未知配置项"（`server/work-progress.js:90-95`；`server/index.js:6006-6019`）。
- 前端没有任何配置页调用 `getConfig/updateConfig`（`src` 内无引用）。

也就是说：

1. 想"显式设 0"只能直接改 `appConfig` 表，绕过 API 审计；
2. 门禁放行本身会在 `projectGate` 快照里留下 warning，提交审计也会带快照（`release_submit` 的 `after` 含 `gate`），**但"把开关改成 0"这个动作没有任何审计**；
3. 读取语义是 `String(value) === '1'`，写成 `true/false` 或空串都会关闭门禁，且无告警（`server/upgrade-gate.js:115`）。

**结论**：这个开关目前既不是可运营的配置，也不是可审计的豁免，只是代码里的一个常量。

### 1.4 对既有平台通用软件的处置

现状分三种情况：

| 数据状态 | 可做什么 | 结论 |
|---|---|---|
| 版本/发布单有 `projectId` | 不受影响 | 正常 |
| 无项目、发布单仍是 `draft` | 可在草稿里绑定 `projectId` 后提交 | 可自救 |
| 无项目、发布单已 `approved` | 只能先 `withdraw` 回草稿，再绑项目、重走审批 | 有路径但成本高 |
| 无项目、且业务上就不该有项目（平台通用软件） | `PROJECT_MISSING` 不可 override，`upgrade:override_gate` 也无效；配置 0 无入口 | **无路可走** |

建议（按优先级）：

1. 先做产品决策：R8"项目完成后可发布"与 P5 契约"平台通用软件允许发布"必须二选一，并同步修契约。
2. 若保留平台通用软件：给 `softwareVersions` 或 `controlSoftware` 增加 `projectOptional/platformGeneric` 标记（带审批/管理员设置 + 审计），门禁只对该标记放行 warning，而不是全局开关。
3. 若坚持默认拦截：新增受控的"平台通用豁免"配置 API（`system:audit` + 审计 + 二次确认），并在发布单详情显示豁免来源；同时提供存量无项目发布单的迁移报告。
4. 回滚路径单独处理：保留契约规则 6 的"不受项目完成限制"，但仍应校验项目归属（见 1.1）。

---

## 2. 立项审批接线（S3a）

### 2.1 做对的部分

- 预检在项目落库前做：流程启用但无节点、或节点无候选人都直接拒绝（`server/index.js:4013-4039`）。
- 项目 + 任务 + `projectRequirements` + 需求状态在同一个事务（`server/index.js:4096-4207`）。
- 审批实例在项目事务外创建，失败后回收：删 tasks / projectRequirements / project，需求回 `approved` 且 `projectId=NULL`（`server/index.js:4209-4247`）。
- 幂等键按项目固定：`project-initiation:<projectId>`；同一项目重复创建实例会命中 `createInstance` 的幂等分支（`server/approval-service.js:1451-1467`），并有"同一业务单据只能有一个 running"约束（`:1469-1472`）。
- `by-business` 返回 `items + running`，不会把历史实例误当"当前"（`server/approval-service.js:2586-2596`），与测试断言一致。回答"是否单实例"：**运行态单实例**（`createInstance` 会拒绝同业务单据的第二个 running，`:1469-1472`），历史实例可多条；调用方必须取 `running` 而不是 `items[0]`。
- 使用统一引擎的 `getFlow/createInstance`，节点来自 `approvalFlowSteps`，与"固定流程 + 可配节点"一致（`server/index.js:4015`、`server/approval-service.js:1361-1582`）。

### 2.2 问题一：部门负责人自己无法立项（阻塞）

默认立项流只有一个审批节点，候选来源 `departmentManager`（`server/approval-flow-catalog.js:63-87`），`allowSelfApprove=0`。

- `resolveCandidates` 对 `departmentManager` 只返回该部门负责人（`server/approval-service.js:705-713`）；该分支的"无负责人回落到 `project:settings` 账号"发生在过滤之前。
- 候选人过滤会把发起人从审批节点里剔除（`server/approval-service.js:744`）。
- 预检用同一个解析函数（`server/index.js:4025-4032`），只要候选为空就 `400 APPROVAL_NO_CANDIDATE`。

因此：**部门负责人（teamManager，且拥有 `project:create`，正是最常立项的人）创建本部门项目 → 唯一候选=自己 → 被过滤 → 预检直接 400，项目创建不了。**

这比"卡在审批里"要好（失败即回滚，不会留下无审批单的项目），但功能上等于"启用立项流后，部门负责人不能立项"。测试 `S3A-3` 用 admin 发起、罗川审批，恰好避开了这个组合（`test/s3.test.mjs:237-282`）。

修复方向：过滤后若为空，回退到本部门其他 `project:create`/`project:settings` 账号；或允许 `allowSelfApprove` + 二次确认 + 审计；至少在错误信息里明确指出"你是本部门唯一审批人"。

### 2.3 问题二：驳回/撤回/取消是空实现（阻塞）

项目适配器只实现了 `onApproved`（写 `initiationApprovedAt`），`onRejected/onWithdrawn/onCancelled` 都是空函数（`server/approval-service.js:853-870`）。

后果：

- 立项被驳回：项目仍在、需求仍是 `converted`、任务照常可执行，审批没有业务效果；
- 发起人撤回：项目同样保留，且没有"未立项"状态；
- 没有任何运行时代码读取 `initiationApprovedAt`（全仓仅 `approval-service.js:861-862` 写入、`p1-migration.js:300` 建列）。

也就是说，立项审批目前是"记录型审批"，不是"准入型审批"。若产品期望"未通过不能启动/不能执行"，需要补：项目 `initiation_pending` 状态或在 `launch/transition` 上校验 `initiationApprovedAt`；驳回时回退需求到 `approved` 并解除 `projectId`（或把项目置为 `cancelled`）。

### 2.4 问题三：前端零接线（阻塞之一）

- 创建接口返回 `initiationApproval`（`server/index.js:4263`），但前端只解构 `project`：`const { project } = await api.createProject(...)`（`src/components/ProjectFormModal.tsx:651`）；
- `src` 中没有任何 `initiation` / `by-business` 引用（全量检索无命中）；
- 项目详情没有"立项审批中/已通过/被驳回"卡片，也没有入口跳到审批实例。

结果：审批人能在"我的工作 → 审批"看到它（`server/workbench-adapters.js:34` 有 `projectInitiation` 标签），但发起人和项目成员完全无感；被驳回也没有任何提示。

补充：`canViewInstance` 对 `bizType='project'` 没有项目成员分支，只放行发起人/评审人/部门负责人/`system:flow`（`server/approval-service.js:1252-1272`）。即使前端现在想加"立项审批状态"卡，项目负责人（非发起人）调用 `by-business` 也会 404，需要先扩可见性。

### 2.5 问题四：跨事务窗口与清理边界

- 项目事务在 `4203` 提交，审批实例随后创建；进程在两者之间崩溃 → 留下"有项目、无审批单"的数据，且启动时没有任何补偿扫描。
- 清理只覆盖本次创建的四类写入（tasks、projectRequirements、projects、requirements 状态），这是完整的；但如果 `createInstance` 已提交后调用方再抛异常（例如返回体构造失败），清理会删项目却不删审批实例，形成指向已删除项目的 running 实例。概率低，但清理函数应当按 `bizType/bizId` 兜底删除实例。
- 项目创建本身没有请求级幂等键：客户端超时重试会产生两个项目、两个立项单（S3 之前就存在，但立项审批放大了后果）。

### 2.6 问题五：可配 `specified` 节点不可用

预检和 `createInstance` 都以 `reviewers: []`、`useDefaults: false` 解析候选人（`server/index.js:4025-4032`、`server/approval-service.js:1411-1419`）。对 `candidateSource='specified'` 的节点，解析结果必然为空 → 项目创建 400"没有可用审批人"。而审批流配置页允许把节点配成 `specified`。

即"可配节点"在立项创建路径上并不完全成立；要么创建向导支持选人，要么限制 `projectInitiation` 只能使用自动候选来源。

---

## 3. 权限语义（S3b）

### 3.1 I4 项目负责人能力集：覆盖到位，但有一处越权放大

已覆盖的入口（均为"owner 或权限"）：

| 入口 | 证据 |
|---|---|
| `PATCH /api/projects/:id` | `server/index.js:6468` |
| `GET /api/projects/:id/launch-check` | `server/index.js:6589` |
| `POST /api/projects/:id/launch` | `server/index.js:6619` |
| `POST /api/projects/:id/startup/withdraw` | `server/index.js:6773` |
| `POST /api/projects/:id/tasks`（一级任务） | `server/index.js:7178` |
| `DELETE /api/tasks/:id` | `server/index.js:7429` |

这些入口后面都还有 `requireWritableProject` / `assertProjectOwned` / `assertProjectWritable`，**不会**让 owner 改他人项目、也不会绕过终态不可写，`dataScope` 也没有被改变。这一点核对通过。

但 `assertProjectPermission` 的实现是：

```js
if (isProjectOwner(req, projectId)) return;
assertPermission(req, permission);
```

而 `isProjectOwner` 对 `dataScope=all` 直接返回 true（`server/data-scope.js:210-215`）。于是：

- 内置角色里只有 admin 是 `all`，admin 本来就有全部权限，**没有实际放大**；
- 但系统支持自定义角色。一个 `dataScope=all` 但只读的"高管/审计"角色，现在可以编辑任意项目、发起启动确认、创建/删除任务，不再需要 `project:settings/project:task`。这是 S3b 新引入的权限语义放大。

建议：豁免只对"真实 owner"生效（`project.owner === actor.name`），`all` 档仍按权限码判定；或单独引入 `project:manage` 能力码。

### 3.2 I12 部门周报收紧：与 R5、P3 契约一致

- 新逻辑：`scope=department` 时数据范围必须是 `all/department/departmentAndSub`，否则 403 `WEEKLY_FORBIDDEN`（`server/weekly-report.js:344-362`）。
- P3 契约第 593、597 行明确：`weekly:viewDept` 只是入口权限，`project/self` 档不能看部门周报，`department/departmentAndSub` 看本部门（含下级），`all` 看全部。实现与契约一致。
- R5"部门管理员可查看本部门所有人的日报和周报"成立：teamManager 的 `dataScope=department` + `weekly:viewDept` 正好命中。

小的遗留：

- 菜单/页面无法感知 `dataScope`：自定义角色如果只有 `weekly:viewDept` 但数据范围是 `project`，仍会看到"经营（部门）→ 周报"页签，点进去 403。建议前端按 `actor.dataScope` 隐藏页签或展示解释性空态（不是权限漏洞，是体验缺口）。

### 3.3 I13 审阅菜单：修掉了空队列，但误伤了"开发负责人"

- 菜单键从 `['daily:viewAll','project:task']` 改为 `['daily:viewAll','daily:viewDept']`（`server/menus.js:36`），迁移只对仍是旧种子值的行生效。
- teamManager 两个键都有，admin 绕过，符合预期；developer/tester 不再看到"日报审阅"，也符合"避免空队列"的初衷。
- **问题**：项目负责人不一定是 teamManager。一个 developer 担任项目负责人时，他确实有审阅该项目的职责（`canReadReportContent` 明确允许 owner，`server/index.js:6063-6067`），但菜单被隐藏，日常入口消失。
- 更不一致的是 `/reviews` 的路由守卫仍是 `['daily:viewAll','project:task']`（`src/App.tsx:217-224`）：菜单看不到、URL 却能进。菜单与守卫两套口径。

建议：要么保留 `project:task`（接受部分空队列），要么新增"项目负责人审阅"入口（按项目聚合），并让菜单/守卫/接口三处口径一致。

### 3.4 I15 升级域角色：权限键对齐，但 S3b 的作用是"定义同步"

- 运行时使用到的键只有 6 个：`upgrade:view/artifact/release/rollback/device/override_gate`；`BUILTIN_ROLES` 给 teamManager 的正好是这 6 个（`server/rbac.js:239-251`），developer/tester 只给 `upgrade:view`（`:268-297`）。前端用到的键是 5 个（不含 `override_gate`，该键只由后端 `gate.override.allowed` 间接体现）。**键级对齐通过。**
- 需要纠正一个事实：P5 迁移本身早已把同样的 6 个键授予 teamManager、把 `upgrade:view` 授予 developer/tester（`server/p5-migration.js:51-72`）。所以在既有库上，S3b 之前 teamManager 就已经能看升级域；S3b 的价值是让 `BUILTIN_ROLES` 与运行时授权一致（新库、文档、后续角色同步），不是"否则只有 admin"。
- 一般风险：`upgradeRbacGrants` 只补不回收（`server/rbac.js:480-495`），管理员如果刻意撤销内置角色的 `upgrade:release`，重启会被重新加回。该行为不是 S3b 引入，但 S3b 扩大了受影响面。

---

## 4. I5 组织归属迁移

### 4.1 合规项（通过）

| 要求 | 实现 | 结论 |
|---|---|---|
| 幂等 | 只处理 `managerId IS NULL` 且有 `lead` 的部门，已有值不覆盖（`server/db.js:3205-3227`） | 通过 |
| 回填 | `managerId ← lead` 按姓名匹配 `systemUsers` | 通过 |
| 备份 | 新增 schema 版本 `org.manager`（`server/db.js:3271-3275`），迁移前 `backupBeforeP0Migration` 生成并校验备份（`:3350-3365`） | 通过 |
| schema 版本 | 迁移末尾写 `schemaMeta('org.manager')` | 通过 |
| 失败拒绝启动 | 未匹配 lead 抛错 → `runP0Migrations` 回滚并 `exit(1)`（`server/db.js:3404-3412`） | 通过 |
| lenient 降级 | `PMS_ORG_MIGRATION_LENIENT=1` 降级为告警 | 通过（但见 4.4） |
| 读路径收敛 | approval/issue/workbench 都优先 `managerId`，`lead` 仅兜底（`server/approval-service.js:86-99`、`server/issue-service.js:894-913`、`server/workbench-adapters.js:430-438`） | 通过 |

### 4.2 问题一：`managerId` 与 `dataScope` 未联动（重要）

`resolveDepartmentManager` 只校验"是启用账号"，不要求该账号属于这个部门（`server/index.js:11392-11405`）。于是可以出现：

- 罗川的 `systemUsers.departmentId` 仍是工控软件室，但被设为综合管理室的 `managerId`；
- 双周点检：工作台按 `managerId` 生成待办（`server/workbench-adapters.js:430-438`），提交校验也按 `managerId`（`server/management-checkin-service.js:327-331`）→ 他能提交综合管理室的点检；
- 部门看板：`departmentIdOf(actorName, req.user.departmentId)` 取的是主部门，`assertDepartmentAllowed` 只允许主部门（`server/board-service.js:71-88`、`server/data-scope.js:61-78`）→ 他**看不到**综合管理室的项目，也看不了看板。

结果：新负责人收到一个自己看不到数据的部门点检待办；"点检已提交"与"部门视图看不到该项目"同时成立。

建议：设置部门负责人时强制/提示把该账号主部门设为该部门（或允许负责人跨部门但让看板按 `managerId` 授权），并补一条集成测试：改 `managerId` 后，新负责人能同时看到看板、待办与项目。

### 4.3 问题二：成员归属仍是双轨（重要）

S3b 只在"加入团队且用户 `departmentId` 为空"时补齐主部门（`server/index.js:11571-11579`），不做一致性校验。因此以下情况仍合法：

- 用户主部门 A，被加入部门 B 的团队；
- `dataScope=department` 按主部门 A 计算（`server/data-scope.js` 的 `departmentIdOf`）；
- 团队管理范围 `departmentScope(req)` 按 `teamMembers` 算（`server/index.js:11278-11290`）；
- 部门日报应报人按主部门 A 算，团队花名册却显示在 B。

S3b 的"用户主部门以 `systemUsers.departmentId` 为准"只在管理者身上成立，普通成员仍是两套。建议二选一：

1. 团队归属为唯一真相：加入/调整团队时同步主部门（并审计），或
2. 主部门为唯一真相：`departmentScope` 改用 `systemUsers.departmentId`，团队只作为岗位分组。

### 4.4 问题三：`lead` 不改写的回滚/降级缺口（重要）

- 正确的一面：预置部门的历史 `lead` 没被清空，回退代码后旧读取路径仍能工作（测试也明确断言 `lead` 不变，`test/s3.test.mjs:460-464`）。
- 但 S3b 之后 `PATCH /api/team/departments/:id` 不再写 `lead`（`server/index.js:11434-11456`），新建部门写入 `lead=''`（`:11407-11431`）。所以：
  - 升级后改过负责人的部门，回退代码会看到**旧负责人**（`lead` 是旧值）；
  - 升级后新建的部门，回退代码会看到**空负责人**，点检、问题升级、审批候选人全部失效。
- 迁移注释"回滚只需回退代码"因此不成立。需要：
  - 过渡期双写 `lead`（推荐，成本最低），或
  - 在回滚脚本里 `UPDATE departments SET lead = (SELECT name FROM systemUsers WHERE id = managerId)`，并把这条写进 runbook。

补充：lenient 模式下未匹配的部门 `managerId` 仍为 NULL，但 `teamViews` 的 `lead` 只从 `managerName` 派生（`server/index.js:11361-11376`），会把"有 legacy lead"的部门显示成"未指定负责人"，而工作台仍按 `lead` 生成待办——同一页面/待办两套结论。建议 `lead: managerName || department.lead || ''`。

### 4.5 换负责人后的点检 / 问题推送

| 行为 | 结果 | 结论 |
|---|---|---|
| 双周点检待办 | 按 `managerId`，新人收到、旧人不再收到（测试已覆盖） | 通过 |
| 点检提交 | 按 `managerId` 校验 | 通过 |
| 部门看板可见性 | 按主部门 `departmentId` | 与点检可能错位（4.2） |
| 问题升级推送 | `managerId` 负责人 + 本部门所有 `teamManager` 角色账号（`server/issue-service.js:904-912`） | 新负责人会收到；若旧负责人仍保留 `teamManager` 角色，**仍会继续收到**。不是漏洞，但"换负责人"的语义不彻底，建议在文档中说明，或只推 `managerId` + 代理。 |

---

## 5. 新越权、数据不一致与主线断点

| # | 类型 | 问题 | 证据 |
|---|---|---|---|
| N1 | 越权 | `dataScope=all` 的自定义只读角色可绕过 `project:settings/task` 编辑任意项目、建删任务 | `server/index.js:5738-5746`；`server/data-scope.js:210-215` |
| N2 | 数据不一致 | 部门负责人可提交自己看不到的部门点检 | `server/workbench-adapters.js:430-438`；`server/board-service.js:71-88` |
| N3 | 数据不一致 | 成员主部门与团队部门可长期不一致，影响 dataScope/日报应报/团队管理 | `server/index.js:11571-11579`、`:11278-11290` |
| N4 | 门禁绕过 | 回滚创建 `deploying` 发布并切指针，不校验 `PROJECT_MISSING` | `server/upgrade-release-service.js:1172-1226` |
| N5 | 主线断点 | 立项被驳回/撤回后，项目仍存在、需求仍 `converted`，主线无法回退 | `server/approval-service.js:853-870` |
| N6 | 主线断点 | 项目创建响应中的 `initiationApproval` 前端未使用，项目页无审批状态 | `src/components/ProjectFormModal.tsx:651`；`src` 内无 `initiation/by-business` 引用 |
| N7 | 数据风险 | 项目提交与审批实例跨事务，崩溃窗口会产生"无审批单的项目" | `server/index.js:4203` 与 `:4211` |
| N8 | 配置断点 | `specified` 节点在立项创建路径必失败，与"可配节点"承诺不符 | `server/index.js:4025-4032`；`server/approval-service.js:723-726` |
| N9 | 契约断点 | 门禁默认值与 P5 契约 §7 规则 4 冲突且未改契约 | `server/p5-migration.js:34`；`pms-p5-contract.md:660` |
| N10 | 回滚风险 | `lead` 不再回写，"回退代码即可回滚"不成立（新部门/改过的部门会丢负责人） | `server/index.js:11407-11456`；`server/db.js:3200-3204` |
| N11 | 体验/权限口径 | `/reviews` 菜单隐藏但路由守卫仍允许 `project:task`，developer owner 失去入口 | `server/menus.js:36`；`src/App.tsx:217-224` |
| N12 | 体验 | `weekly:viewDept` 但 `dataScope=project` 的自定义角色仍能看到部门周报页签，点进去 403 | `server/weekly-report.js:344-362`；`src/pages/Operations/*` 无 dataScope 判断 |

---

## 6. 分级清单

### 阻塞（交付前必须处理）

| # | 问题 | 建议 |
|---|---|---|
| B1 | 升级门禁默认值与 P5 契约 §7 规则 4 冲突：平台通用软件被硬阻断，且无产品内豁免路径/审计 | 先做产品决策并改契约；给平台通用软件加显式标记或受控豁免 API；补审计与存量迁移报告 |
| B2 | 立项审批启用后：部门负责人自建项目直接 400（唯一候选是自己被过滤）；驳回/撤回无业务效果；前端零接线 | 候选过滤后为空时回退到其他 `project:settings` 账号或允许自审+审计；补 `onRejected/onWithdrawn` 的回退或项目状态；项目页展示立项审批状态并跳转实例 |
| B3 | 回滚是生效路径，但完全跳过新门禁（含 `PROJECT_MISSING`），默认回滚开关为开 | 回滚至少校验"项目归属"（保留契约规则 6 的项目完成豁免），并在发布单/审计里记录 gate 结果 |

### 重要

| # | 问题 | 建议 |
|---|---|---|
| I1 | `dataScope=all` 自定义角色绕过 `project:settings/project:task` | 豁免只对真实 owner 生效；或新增能力码 |
| I2 | `managerId` 与主部门/看板范围未联动 | 设负责人时校验/同步主部门；看板允许按 `managerId` 授权 |
| I3 | 成员主部门与团队部门双轨（只补空不校验） | 明确唯一真相源并补一致性报告 |
| I4 | `lead` 不回写导致回滚丢负责人 | 过渡期双写，或提供回滚 SQL/脚本 |
| I5 | 立项创建与审批跨事务，崩溃窗口无补偿 | 启动补偿扫描或把审批创建并入同一事务 |
| I6 | 立项 `specified` 节点不可用 | 创建向导支持选人，或限制该 flow 的候选来源 |
| I7 | `/reviews` 对 developer 项目负责人藏入口，菜单/守卫不一致 | 统一三处口径，补"项目负责人审阅"入口 |
| I8 | lenient 模式 `teamViews` 丢弃 legacy `lead` | `lead: managerName || department.lead || ''` |
| I9 | 立项审批结果无业务约束（`initiationApprovedAt` 无人读） | 在 launch/transition 校验，或明确降级为"记录型审批"并改文案 |
| I10 | 项目创建无请求级幂等，重试会产生重复项目/立项单 | 引入 `Idempotency-Key` |

### 一般

| # | 问题 | 证据/建议 |
|---|---|---|
| G1 | `upgradeRequireProject` 非 `'1'` 即关闭，语义宽泛且无审计 | `server/upgrade-gate.js:115`；改为严格 `0/1` 校验并审计 |
| G2 | 内置角色被撤销的权限重启后自动补回 | `server/rbac.js:480-495`；属既有行为，建议保留"管理员显式撤销"标记 |
| G3 | lenient 环境变量无文档 | `server/db.js:3219-3223`；写入运维手册/.env 示例 |
| G4 | S3 测试以文件正则为主，缺运行时用例 | 补：回滚门禁、负责人自建项目、驳回回退、specified 节点 |
| G5 | 带 fatal gate 的草稿允许创建 | 合理，但前端需在列表/详情显著标红，避免误以为可提交 |
| G6 | S3b 注释"否则只有 admin 能看升级"与实际 P5 授权不符 | `server/rbac.js:239-251` 注释；修正文档认知 |

---

## 7. 交付建议

### 7.1 判定

**仍需修复。** 不建议以"可交付"结项。

如果必须切一个"部分可交付"，可以这样切：

- S3b 的 I12/I13/I15、组织迁移主逻辑可以交付（附 I2/I3/I4/I8 的修复项）；
- S3a 的立项审批与升级门禁必须补齐 B1/B2/B3 后才能交付。
- 若产品确认现场不存在"平台通用软件"且愿意改契约，B1 可降为重要；但"默认值改了、契约没改、开关不可配"这三件事必须同时收口。

### 7.2 最小修复集（建议顺序）

1. **B1 先定性**：产品确认"平台通用软件"是否仍允许发布；若要保留，落"软件/版本级标记 + 豁免审计"，并把 `upgradeRequireProject` 纳入受审计配置；若不允许，更新 P5 契约、补存量发布单迁移方案与公告。
2. **B2 立项审批闭环**：候选过滤后为空时回退到其他 `project:create/settings` 账号；补驳回/撤回的项目与需求回退；项目详情接 `by-business` 展示状态；创建成功提示"已提交立项审批"。
3. **B3 回滚补门禁**：`rollbackRelease` 在创建 deploying 前校验项目归属（仅 `PROJECT_MISSING`），保留"项目完成"豁免。
4. **I1 权限收口**：`assertProjectPermission` 只用真实 owner，不用 `isProjectOwner` 的 all 分支。
5. **I2/I3/I4 组织一致性**：负责人主部门校验、成员归属唯一化、`lead` 双写或回滚脚本。
6. **I7 审阅入口**：菜单、路由守卫、接口三处统一，并给 owner 留入口。
7. 其余一般项随迭代清理。

### 7.3 复验清单

- [ ] 平台通用软件（无项目版本）能按最终决策正常发布，或收到可执行的阻断说明；豁免动作在审计中可查。
- [ ] 部门负责人自建项目：立项审批能正常产生并流转（有补位审批人，或明确允许自审）；无候选时在创建前给出可操作提示。
- [ ] 立项驳回/撤回：项目与需求回到可重新立项的状态，项目页可见结果。
- [ ] 回滚到无项目历史版本被拦（或按决策显式豁免），回滚到有项目历史版本在项目中止时仍可执行。
- [ ] `dataScope=all` 的只读自定义角色不能编辑项目/建删任务。
- [ ] 改 `managerId` 后：新负责人同时能看到部门看板、收到点检待办并能提交；旧负责人不再收到待办。
- [ ] 加入部门 B 团队但主部门 A 的成员：给出校验或明确归属，不应同时出现在两套统计里。
- [ ] 回退代码后，改过负责人的部门与新建部门仍能显示正确负责人（`lead` 双写或回滚脚本）。
- [ ] developer 担任项目负责人时，能看到并处理本项目的日报审阅。
- [ ] `test/s3.test.mjs` 全绿，并新增第 7.2 节对应的运行时用例。

---

## 8. 复核边界

- 本次为静态复核，未运行服务与测试；行号会随后续提交漂移，结论以 `45b4de1` 为准。
- 未复核 S1/S2 已合并的经营视图范围收敛、看板聚合口径（只核对了 S3a 的门禁/立项/S3b 权限/迁移），如需端到端验收请另起一轮。
- 本报告不修改任何产品代码。
