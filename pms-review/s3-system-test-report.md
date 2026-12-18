# S3 系统测试报告（立项/权限/组织归属与 UI 打磨）

- 测试对象：分支 `fix/whole-system-s0`，HEAD `45b4de1`（S3a `bd69fd3`、S3b `bfbe983`、S3c `45b4de1`），父 `574100d`，未推送
- 测试日期：2026-12-18
- 测试方式：独立 worktree（`s3-test`，HEAD `45b4de1`）+ 真实升级路径（S1.0 代码 `8622f0e` 生成「已上线运行过」的库，再由 `45b4de1` 启动迁移）+ 全量 `npm test` / `npm run build` + 接口断言（56 项，含 S0–S2 冻结回归 46 项）+ I5 组织迁移专项（独立库副本，3 场景）+ 真实 Chrome 走查（33 项，CDP）
- 运行环境：Node 22.23.4；Chrome 157；验证 `PORT=3357`、预览 `PORT=3358`、组织迁移 `PORT=3359`；`PMS_AUTH_MODE=session`；`PMS_TRUSTED_CIDRS=''`；`PMS_INITIAL_PASSWORD_MODE=random`；`PMS_APPROVAL_SCAN_MS=3600000`
- 数据集：工控软件室（dept1，负责人罗川/managerId 8）、综合管理室（dept2，邵宁/12）；项目 1 已完成、2 规划中、3 进行中（dept2）、4 进行中（dept1）；需求 4 评审通过未立项；软件版本 1 released 且 `projectId=null`
- 产品代码：`s3-test` worktree `git status` 为空（分支 `s3-test`，HEAD `45b4de1`，非 detached），全程未修改产品代码

## 一、结论

**可交付。**

S3a 深链与门禁、立项审批与回滚、看板逾期口径，S3b 负责人能力集、部门周报档位、菜单与升级域权限、I5 组织归属迁移，S3c UI 打磨与评审链默认值，全部复验通过；S0–S2 冻结结论（S1 旧路由/菜单/迁移、S2 进度与覆盖率口径/CSV）无回退。

| 复验项 | 结论 | 关键证据 |
| --- | --- | --- |
| 1. `/software?project=&projectName=` 深链 | **PASS** | `?project=4&projectName=审批中心消息聚合 2.0` 页面出现「项目：审批中心消息聚合 2.0」筛选条；点「清除项目筛选」后两个参数都被移除、筛选条消失（B22） |
| 1. 升级门禁无项目归属 | **PASS** | preflight `gate.ok=false` 且 errors 含 `PROJECT_MISSING`；提交发布单 `409 PROJECT_MISSING`；`upgradeRequireProject=0` 后 preflight `ok=true` 且降为 warning，提交 `202` 不再报该码；随后恢复 1（S3-G1） |
| 1. 立项审批与回滚 | **PASS** | 强制实例创建失败：请求 500、无残留项目、需求仍 `approved/projectId=null`；正常创建 201，`initiationApproval=running/projectInitiation/project/6`，`by-business/project/6` 返回同一实例（S3-A1） |
| 1. 看板逾期/阻塞不被镜像列放大 | **PASS** | 基线 0/0；注入 4 条叶子任务（逾期未验收 / 逾期已验收 approved / 逾期已完成 / 阻塞，`confirmedProgress` 全 0）后 = 1/1，即只计未验收且未完成的那条（S3-A2） |
| 2. 负责人能力集 | **PASS** | 测试工程师负责人：改项目 200、启动确认 200、建一级任务 201、删任务 200；同角色非负责人（可见成员）三项均 403（S3-B1） |
| 2. 部门周报档位 | **PASS** | 陈晨（involved）未授权 403；临时授予 `weekly:viewDept` 后仍 403 `WEEKLY_FORBIDDEN`；罗川（部门档）200（S3-B2） |
| 2. `/reviews` 菜单 | **PASS** | 陈晨无 `reviews`、罗川有；浏览器侧栏 罗川含「日报审阅」、周扬不含（S3-B3、B27） |
| 2. 升级域权限 | **PASS** | teamManager 具备 6 项 `upgrade:*`；developer/tester 仅 `upgrade:view`；陈晨三个升级菜单可见、GET 发布单 200、preflight 403；罗川 preflight 200（S3-B4） |
| 2. I5 组织归属迁移 | **PASS** | 失败拒绝启动（exit 1 + 日志 + managerId 仍空）；`LENIENT=1` 启动成功且能匹配的部门回填 12；修正 lead 后回填 8、二次启动幂等、`lead` 从不改写、`schemaMeta=2026.12.s3b`（I5-1~3） |
| 2. 换负责人后点检 | **PASS** | PATCH lead=邵宁 → managerId=12、lead 保持「罗川」；邵宁 `dept_checkin=ok`、罗川 `disabled`；恢复后 managerId=8（S3-B5） |
| 3. 共享 MetricCard ⓘ | **PASS** | Board/人员报表均引用 `components/ui/MetricCard`、看板无本地实现；看板卡「ⓘ 口径」可展开并显示「BAC 加权确认进度」（S3-C1、B26） |
| 3. `/projects?view=board` 命名 | **PASS** | 切换组 `aria-label=切换列表或视图`，选项为「列表 / 项目视图」，无「看板」（B23） |
| 3. 部门周报入口收敛 | **PASS** | 周报页无「部门周报」页签；人员与报表有该页签，点击后 `view=weekly` 且渲染「非草稿周报只读」列表、无 403（B24） |
| 3. 软件页「待生效/已生效」 | **PASS** | 页签为「待生效 / 已生效」，计数文案「N 套已生效」「评审通过待生效」（B25） |
| 3. 默认评审链为空 | **PASS** | 需求流 `systemFlowSteps.defaultReviewers` 全部 `[]`；`flow-config.js` 不再内置「周扬/顾行」（S3-C2） |
| 3. `reviewedAt` 只写一次 | **PASS** | `server/index.js` 使用 `reviewedAt = COALESCE(reviewedAt, ?)`（S3-C2） |
| 4. 回归 | **PASS** | `npm test` 233 项 232 通过 0 失败 1 跳过；构建 7.93s；S0–S2 冻结 46 项 + 浏览器既有 27 项全通过、控制台 0 异常 |

## 二、结果总览

| 层级 | 用例数 | 结果 | 证据 |
| --- | --- | --- | --- |
| 全量自动化测试 `npm test` | 233 | 232 PASS / 0 FAIL / 1 SKIP | [s3-npm-test.txt](../s3-npm-test.txt) |
| 生产构建 `npm run build` | 1 | 通过（`tsc --noEmit` + Vite，7.93s） | [s3-build.log](../s3-build.log) |
| 接口 / 迁移 / 权限断言 | 56 | 56 PASS | [s3-verify-run7.log](../s3-runtime/s3-verify-run7.log)、[results-s3-api.json](../s3-runtime/results-s3-api.json) |
| I5 组织归属迁移专项 | 3 | 3 PASS | [s3-org-run1.log](../s3-runtime/s3-org-run1.log)、[results-s3-org.json](../s3-runtime/results-s3-org.json) |
| 真实浏览器走查 | 33 | 33 PASS | [s3-browser-final.log](../s3-runtime/s3-browser-final.log)、[results-s3-browser.json](../s3-runtime/results-s3-browser.json)、[s3-shots](../s3-runtime/s3-shots) |

> 接口 56 项 = S0–S2 冻结 46 项（MIG/IA/CK/BR/AP/DS/S14-D/S14-R + S2 的 P/D/A/C/W）+ S3 新增 10 项（S3-G1、S3-A1、S3-A2、S3-B1~B5、S3-C1~C2）。
> 浏览器 33 项 = 既有 27 项（S1.1/S1.4/S2）+ S3 新增 6 项（B22~B27）。
> 跳过项仍为「5. 验收流程」（P2 契约），与 S3 无关。

## 三、分项证据

### 1. S3a：深链、门禁、立项审批与看板口径

**a) 软件深链（B22）**

- URL：`/software?project=4&projectName=%E5%AE%A1%E6%89%B9%E4%B8%AD%E5%BF%83%E6%B6%88%E6%81%AF%E8%81%9A%E5%90%88%202.0`
- 页面出现筛选条「项目：审批中心消息聚合 2.0」；仅传 `project` 时会用项目名回查补显示（代码路径 `projectLookup`）
- 点击「清除项目筛选」→ `location.search` 为空，筛选条消失。当前种子软件的版本都没有 `projectId`，因此按项目过滤后列表为空（`rows=0`），属数据现状，不影响参数与清除逻辑。
- 截图：[s3-software-deeplink.png](../s3-runtime/s3-shots/s3-software-deeplink.png)

**b) 升级门禁（S3-G1）**

| 场景 | preflight `gate` | 提交发布单 |
| --- | --- | --- |
| `upgradeRequireProject=1`，版本无项目 | `ok=false`，errors=`PROJECT_MISSING`（fatal，不可 override） | 创建草稿 201 → 提交 `409 PROJECT_MISSING` |
| 显式 `upgradeRequireProject=0` | `ok=true`，`PROJECT_MISSING` 降为 warning | 提交 `202`，不再报 `PROJECT_MISSING`（后续走审批流） |
| 恢复 1 | 配置读回 `1` | — |

**c) 立项审批与回滚（S3-A1）**

- 启用 `projectInitiation` 后，用数据库触发器强制 `approvalInstances` 插入失败：
  - 创建项目请求 `500`；`projects` 无残留；需求保持 `approved / projectId=null`（项目事务已提交、实例失败后按 `linked` 回收并回滚需求关联）；
- 移除触发器后正常创建 `201`：`initiationApproval = running / projectInitiation / project / bizId=6`；
- `GET /api/approvals/by-business/project/6` → 200，`running.id` 与创建返回的实例一致；
- 清理：删除实例/节点/动作、项目与关联，需求恢复 `approved`、流程开关恢复 0。

**d) 看板逾期/阻塞（S3-A2）**

| 任务（注入，`confirmedProgress` 均为 0） | 是否计入逾期 | 是否计入阻塞 |
| --- | --- | --- |
| 逾期未验收（in_progress，pending） | 是（+1） | 否 |
| 逾期已验收（in_progress，approved） | 否 | 否 |
| 逾期已完成（done） | 否 | 否 |
| 阻塞（in_progress，blocked=1） | 否 | 是（+1） |

基线 `overdue/blocked=0/0` → 注入后 `1/1`。旧实现读 `confirmedProgress` 镜像列（全 0）会把「已验收」那条也算逾期，本次复验证明已按 `confirmedProgressOf` 派生口径计数。

### 2. S3b：权限、组织归属与迁移

**a) 负责人能力集（S3-B1）**

| 操作 | 负责人（陈晨，tester） | 非负责人（沈悦，tester，已加为成员） |
| --- | --- | --- |
| PATCH 项目设置 | 200 | 403 |
| GET 启动确认 launch-check | 200 | — |
| 建一级任务 | 201 | 403 |
| 删除任务 | 200 | 403 |

**b) 部门周报档位（S3-B2）**

陈晨请求 `scope=department`：未授权 403；临时把 `weekly:viewDept` 写入 `extraPermissions` 后仍 403 `WEEKLY_FORBIDDEN`（服务层要求 dataScope ∈ all/department/departmentAndSub 兜底）；罗川 200。

**c) 菜单与升级域（S3-B3/B4、B27）**

- `/api/menus`：陈晨无 `reviews`，罗川有；侧栏实测一致（周扬亦无）。
- `systemRoles`：teamManager 6 项 upgrade 权限齐全；developer/tester 仅 `upgrade:view`。
- 运行时：陈晨可见「升级发布/升级设备/覆盖看板」三项菜单、GET `/api/upgrade/releases` 200、POST preflight 403；罗川 preflight 200。

**d) I5 组织归属迁移（I5-1~3，独立库副本 `data-org`）**

| 场景 | 结果 |
| --- | --- |
| lead=「查无此人」且 managerId 为空，默认启动 | 进程 `exit=1`，日志含「部门负责人迁移失败」，managerId 仍空（事务回滚，未半写） |
| 同数据 + `PMS_ORG_MIGRATION_LENIENT=1` | 服务健康；工控 managerId 仍空、综合回填 12；两个 `lead` 原值不变 |
| 修正 lead=罗川 后启动 | managerId=8、lead 保持「罗川」；`schemaMeta: org.manager=2026.12.s3b` |
| 再次启动 | managerId=8 不变（幂等） |

**e) 换负责人后的点检（S3-B5）**

PATCH `/api/team/departments/1 {lead:'邵宁'}` → 200，`managerId=12`、`lead` 仍是「罗川」（旧字段不回写）；邵宁工作台 `sources.dept_checkin.status=ok`，罗川变为 `disabled`；恢复后 managerId=8。

### 3. S3c：UI 打磨与评审链

| 项 | 证据 |
| --- | --- |
| 共享 MetricCard | `Board.tsx`/`DepartmentReports.tsx` 引用 `components/ui/MetricCard`；看板无本地 `function MetricCard`；`MetricCard.tsx` 含「ⓘ 口径」`<details>`；B26 点击展开后可见「BAC 加权确认进度」说明 |
| 项目视图命名 | 切换组 `aria-label=切换列表或视图`，选项「列表 / 项目视图」（B23），源码不再出现 `> 看板<` |
| 部门周报入口 | 周报页无「部门周报」页签；人员与报表该页签点击后 `?view=weekly`，渲染「非草稿周报只读；可下钻详情与导出」列表（B24） |
| 软件状态文案 | 页签「待生效 / 已生效」，计数「N 套已生效」「评审通过待生效」（B25） |
| 需求默认评审链 | `systemFlowSteps` 需求流 3 个节点 `defaultReviewers=[]`；`flow-config.js` 无「周扬/顾行」默认人名 |
| reviewedAt | `server/index.js` 使用 `reviewedAt = COALESCE(reviewedAt, ?)`，变更通过不覆盖首次评审时间 |

截图：[s3-projects-board.png](../s3-runtime/s3-shots/s3-projects-board.png)、[s3-people-weekly-tab.png](../s3-runtime/s3-shots/s3-people-weekly-tab.png)、[s3-software-status.png](../s3-runtime/s3-shots/s3-software-status.png)、[s3-metriccard-info.png](../s3-runtime/s3-shots/s3-metriccard-info.png)。

### 4. 回归（S0–S2 冻结）

- S1 冻结 37 项全 PASS：根序/直达项/管理员改名与排序保留/roleMenus 81 条不断链/二次启动 diff=0；21 项可见与角色过滤；驾驶舱与看板断言；部门范围 6 接口 + 5 条健康接口 403 `DEPARTMENT_FORBIDDEN`、includeSub、project/self 档 writers=7。
- S2 冻结 9 项全 PASS：驾驶舱=看板=详情=健康矩阵（工控 48、综合 60）、同项目 7/7/7、37/37/37、60/60/60；应报人 4/1 四处一致、补交后 missing=3；验收及时率两接口 JSON 相同（decided=3/timely=1/rate=0.333）；看板 CSV 10 行名称/顺序/取值与页面一致、进度列 `48%`；覆盖率默认当天/14 天区间。
- 浏览器既有 27 项全 PASS：旧路由 12 组（带参/尾斜杠/无 query）、菜单根序、驾驶舱 CSV 24 行、四页签上下文、审批徽标、无 `team:view` 不取数、14 天窗口字段名；控制台 0 条 React/运行时异常。
- `npm test` 233 项 / 232 通过 / 0 失败 / 1 跳过（新增 S3A/S3B/S3C 用例）；`npm run build` 通过（7.93s，仅既有 chunk 体积提示）。

## 四、残留与说明（不阻断交付）

1. 立项审批与验收及时率的部分数据为测试注入（`S3 验收样本`、`S3T-*` 项目/需求/任务、`S3T-*` 制品），脚本执行后已清理；`projectInitiation` 流程复验后恢复为停用。
2. 看板逾期/阻塞在种子库基线为 0，结论依赖注入样本的增量（+1/+1），已在报告中说明；镜像列 `confirmedProgress` 仍全 0，正好覆盖 S3a 修复点。
3. 软件深链按项目过滤后列表为空（种子软件版本均无 `projectId`），仅验证参数、筛选条与清除逻辑；等有项目交付版本后可再走查一次数据态。
4. `approvalFlowSteps/systemFlowSteps` 中 `projectChange`、`softwareRelease` 仍有具名默认评审人（属既有业务配置，S3 只要求需求默认链去人名）；若后续要全面去人名需单独评审。
5. S1.0 种子依赖的 `s10-test` worktree 在本轮被环境清理，已重建为 `s10-t3`（8622f0e）；`s3-runtime` 脚本沿用 `s14/s2` 前缀命名，属测试资产。
6. 本轮新增的 3 条 I5 场景在 `data-org` 副本上执行，不污染主测试库 `data-s10`。

## 五、复现步骤

```bash
# 1) 检出并安装
git -C /workspace/pms-28ibeemc worktree add s3-test -b s3-test 45b4de1
cd /workspace/pms-28ibeemc/s3-test && npm install && npm ci --prefix mcp-server
npm test            # 233 项 / 232 pass / 0 fail / 1 skip
npm run build

# 2) S1.0 旧库 + 升级到 S3 + 接口断言（含 S0–S2 冻结回归）
git -C /workspace/pms-28ibeemc worktree add s10-test -b s10-t3 8622f0e
cd /workspace/pms-28ibeemc/s10-test && npm install
cd /workspace/pms-28ibeemc/s3-runtime && node seed-s10-db.mjs && node s3-verify.mjs

# 3) I5 组织归属迁移（独立副本，含失败/降级/幂等）
cd /workspace/pms-28ibeemc/s3-runtime && node s3-org.mjs

# 4) 预览与浏览器走查（Chrome CDP 9222）
cd /workspace/pms-28ibeemc/s3-test && \
  PORT=3358 PMS_DATA_DIR=/workspace/pms-28ibeemc/s3-runtime/data-s10 PMS_AUTH_MODE=session \
  PMS_TRUSTED_CIDRS='' PMS_INITIAL_PASSWORD_MODE=random PMS_APPROVAL_SCAN_MS=3600000 node server/index.js &
cd /workspace/pms-28ibeemc/s3-runtime && node s3-browser.mjs
```

脚本：[seed-s10-db.mjs](../s3-runtime/seed-s10-db.mjs)、[s3-verify.mjs](../s3-runtime/s3-verify.mjs)、[s3-org.mjs](../s3-runtime/s3-org.mjs)、[s3-browser.mjs](../s3-runtime/s3-browser.mjs)。

## 六、证据文件

- 自动化与构建：[s3-npm-test.txt](../s3-npm-test.txt)、[s3-build.log](../s3-build.log)
- 接口断言：[s3-verify-run7.log](../s3-runtime/s3-verify-run7.log)、[results-s3-api.json](../s3-runtime/results-s3-api.json)
- I5 迁移：[s3-org-run1.log](../s3-runtime/s3-org-run1.log)、[results-s3-org.json](../s3-runtime/results-s3-org.json)
- 浏览器走查：[s3-browser-final.log](../s3-runtime/s3-browser-final.log)、[results-s3-browser.json](../s3-runtime/results-s3-browser.json)
- 导出文件：[board-metrics-export.csv](../s3-runtime/board-metrics-export.csv)
- 截图目录：[s3-shots](../s3-runtime/s3-shots)（新增 `s3-software-deeplink.png`、`s3-projects-board.png`、`s3-people-weekly-tab.png`、`s3-software-status.png`、`s3-metriccard-info.png`；其余为 S2/S1 回归截图）
