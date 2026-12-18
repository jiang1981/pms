# S1 终验系统测试报告

- 测试对象：分支 `fix/whole-system-s0`，HEAD `b13a5ee`（父 `896999d`），未推送
- 测试日期：2026-12-18
- 测试方式：独立 worktree（`s12-test`，HEAD `b13a5ee`）+ **真实升级路径**（用 S1.0 代码 `8622f0e` 生成「已上线运行过」的库，再由 S1.2 启动迁移）+ 全量 `npm test` / `npm run build` + 接口与数据库断言 + 真实 Chrome 走查（CDP 串行驱动）
- 运行环境：Node 22.23.4；Chrome 157；服务 `PORT=3324`；`PMS_AUTH_MODE=session`；`PMS_TRUSTED_CIDRS=''`；`PMS_INITIAL_PASSWORD_MODE=random`；`PMS_APPROVAL_SCAN_MS=3600000`
- 旧库基线：S1.0 种子 22 个菜单、81 条 `roleMenus`、2 条 `update_menu` 审计；管理员在 S1.0 库中把「日报」改名为「日报（管理员改名）」、「升级设备」排序改为 25，用于验证升级不覆盖人工调整
- 产品代码：本 worktree `git status` 为空，全程未修改产品代码

## 一、结论

**可交付。**

本轮 3 个复验重点全部达标，上一轮 S1.1 的 3 条 FAIL（旧路由丢 query）已全部转为 PASS，无功能回退。

| 复验重点 | 结论 | 关键证据 |
| --- | --- | --- |
| 1. 部门范围（S1.2） | **PASS** | 驾驶舱/泳道/看板同口径；6 条健康与管理接口随部门变化；部门日报列表与 CSV 收敛；9 条越权路径全部 403 `DEPARTMENT_FORBIDDEN` |
| 2. 旧路由 query 透传（S1.3） | **PASS** | 4 条旧入口 × 带参/尾斜杠/无 query = 12 组跳转，最终 URL query 完整；越权书签显示提示不白屏 |
| 3. 回归 | **PASS** | `npm test` 216 项 215 通过 0 失败 1 跳过；构建通过；浏览器 19 项全通过、控制台 0 异常 |

全量自动化与构建与开发侧一致：`npm test` **216 项 / 215 通过 / 0 失败 / 1 跳过**（跳过项为 P2 验收流程，与 S1 无关）；`npm run build` 成功（`✓ built in 7.75s`）。

## 二、结果总览

| 层级 | 用例数 | 结果 | 证据 |
| --- | --- | --- | --- |
| 全量自动化测试 `npm test` | 216 | 215 PASS / 0 FAIL / 1 SKIP | [s12-npm-test.txt](../s12-npm-test.txt) |
| 生产构建 `npm run build` | 1 | 通过（7.75s） | [s12-build.log](../s12-build.log) |
| 接口 / 迁移 / 权限断言 | 33 | 33 PASS | [results-s12-api.json](../s12-runtime/results-s12-api.json) |
| 真实浏览器走查 | 19 | 19 PASS | [results-s12-browser.json](../s12-runtime/results-s12-browser.json)、[s12-shots](../s12-runtime/s12-shots) |

### 上一轮结论项不回退

| 上一轮（S1.1） | 本轮结果 |
| --- | --- |
| B6b `/team/cockpit` 丢 query（FAIL） | **PASS**：`?departmentId=2&includeSub=0` 完整保留 |
| B7 `/team/health` 丢 query（FAIL） | **PASS**：`?departmentId=2` 完整保留 |
| B8 `/reports/department` 丢 `departmentId`（FAIL） | **PASS**：`?view=weekly&departmentId=1` 完整保留 |
| B6 `/board` 透传（PASS） | **PASS**：`?departmentId=1&includeSub=0` |
| MIG-7 二次启动幂等（PASS） | **PASS**：菜单字段快照 diff=0 |
| IA / CK / AP / DS 全部 PASS | **全部 PASS**（见 `results-s12-api.json`） |

## 三、分项证据

### 1. 部门范围（S1.2）

#### 1.1 驾驶舱 + 泳道 + 看板同口径（S12-D1）

| 查询 | 驾驶舱项目数 | 泳道合计 | 看板指标 |
| --- | --- | --- | --- |
| `departmentId=1&includeSub=0` | 3 | 3 | 3 |
| `departmentId=2&includeSub=0` | 1 | 1 | 1 |
| 不传部门（全量） | 4 | — | — |

- `scope.department={id:1,name:"工控软件室"}`、`departmentIds=[1]`、`includeSub=false`；
- 两部门项目数之和 3+1=4，等于全量口径；驾驶舱、泳道与看板三处同源。

#### 1.2 健康与负荷 / 管理视图（S12-D2）

`/api/health/overview`、`/api/management/overview|resources|effort-mix|data-quality|changes-risks` 共 6 条接口，传 `departmentId=1|2&includeSub=0`：

- 两侧均 200，响应随部门切换而变化；
- 工控软件室口径中不出现综合管理室独有项目，反之亦然；
- 健康矩阵项目全部属于所选部门（`projectId` 逐个核对）。

> 种子库没有日报，`effort-mix` 两侧会同时为空而无法区分口径。测试时向**测试库**补了两条已提交日报（陈晨 dept1 / 6h，林一 dept2 / 3h），仅用于验证聚合口径，未改产品代码；补数后 `effort-mix` 两侧结果不同且各自收敛。

#### 1.3 人员与报表（S12-D3 / S12-D4）

- `department-summary?departmentId=1`：`department={id:1,name:"工控软件室"}`，应报人 4 人，`departmentId` 全部为 1；dept2 应报人 1 人，两部门应报人无交集；
- 部门日报列表：罗川（dept1）取 dept1 列表 1 条、越界 0 条；admin 取 dept2 列表 1 条、越界 0 条；
- 部门日报 CSV 导出：dept1 1 行、dept2 1 行，逐行核对「部门」列与所选部门一致（异常 0 行）。

#### 1.4 越权与放行（S12-D5 / S12-D6）

罗川（`dataScope=department`，主部门工控软件室）请求 `departmentId=2`：

| 接口 | 结果 |
| --- | --- |
| `/api/team/cockpit` | 403 `DEPARTMENT_FORBIDDEN` |
| `/api/health/overview` | 403 `DEPARTMENT_FORBIDDEN` |
| `/api/management/overview` | 403 `DEPARTMENT_FORBIDDEN` |
| `/api/management/resources` | 403 `DEPARTMENT_FORBIDDEN` |
| `/api/management/effort-mix` | 403 `DEPARTMENT_FORBIDDEN` |
| `/api/management/data-quality` | 403 `DEPARTMENT_FORBIDDEN` |
| `/api/management/changes-risks` | 403 `DEPARTMENT_FORBIDDEN` |
| `/api/daily-reports/department-summary` | 403 `DEPARTMENT_FORBIDDEN` |
| `/api/daily-reports?scope=department` | 403 `DEPARTMENT_FORBIDDEN` |

同 8 条接口带 `departmentId=1` 时全部 200；罗川缺省范围与显式 `includeSub=1` 的项目数、`departmentIds` 完全一致。

#### 1.5 includeSub（S12-D7）

当前组织为平铺：`departments.parentId` 全部为空，且部门创建接口不接受 `parentId`，系统内不存在下级部门。因此 `includeSub=0` 与 `includeSub=1` 在本数据集上结果一致（均为 `departmentIds=[1]`、3 个项目），属预期；`includeSub` 的展开逻辑已在 `managementScope` 中按 `departmentSubtree` 实现。若后续启用部门层级，需补一条「子部门项目随 includeSub=1 计入」的用例（见残留 R-1）。

### 2. 旧路由 query 透传（S1.3）

#### 2.1 透传矩阵（B6c）

4 条旧入口 × 3 种书签形态，共 12 组跳转，最终 URL 与页面渲染全部正常：

| 旧地址 | 带参 | 尾斜杠 | 无 query |
| --- | --- | --- | --- |
| `/team/cockpit` | → `/operations/portfolio?departmentId=1&includeSub=0&view=weekly` | 同左 | → `/operations/portfolio`（干净地址） |
| `/team/health` | → `/operations/health?departmentId=1&includeSub=0&view=weekly` | 同左 | → `/operations/health` |
| `/reports/department` | → `/operations/people?departmentId=1&includeSub=0&view=weekly` | 同左 | → `/operations/people` |
| `/board` | → `/operations/portfolio?departmentId=1&includeSub=0&view=weekly` | 同左 | → `/operations/portfolio` |

补充逐条复验（B6b/B7/B8）：`/team/cockpit?departmentId=2&includeSub=0`、`/team/health?departmentId=2`、`/reports/department?view=weekly&departmentId=1` 的 query 均完整且页面正常加载。

#### 2.2 数据正确性

- **管理员切部门（B6d）**：`/team/cockpit?departmentId=2&includeSub=0` → 页首口径显示「综合管理室」，本期结论正常渲染，项目数与 `/api/board/departments/2?includeSub=0` 一致（1/1），无「数据加载失败」；
- **部门档越权（B6e）**：罗川用同一书签请求 dept2，重定向后 URL 参数保留，页面显示「无权限查看其他部门的项目」，不白屏、不渲染驾驶舱数据；
- **四页签上下文（B5）**：`人员与报表 → 健康与负荷 → 项目组合` 往返，三次 URL 均保留 `?departmentId=1&includeSub=0`；
- **指标 CSV（B4b）**：真实点击导出，落盘 `经营指标-工控软件室-2026-12-18.csv`，23 行 = 表头外「统计部门 + 统计范围 + 21 项指标」，首行 `统计部门,工控软件室`，含项目完成率…活跃作者。

截图：[s12-legacy-cockpit-dept2.png](../s12-runtime/s12-shots/s12-legacy-cockpit-dept2.png)、[s12-legacy-cockpit-forbidden.png](../s12-runtime/s12-shots/s12-legacy-cockpit-forbidden.png)、[s12-redirect-board.png](../s12-runtime/s12-shots/s12-redirect-board.png)、[s12-redirect-health.png](../s12-runtime/s12-shots/s12-redirect-health.png)、[s12-redirect-people.png](../s12-runtime/s12-shots/s12-redirect-people.png)、[s12-tabs-context.png](../s12-runtime/s12-shots/s12-tabs-context.png)。

### 3. 回归

| 用例 | 结果 | 证据 |
| --- | --- | --- |
| 全量 `npm test` | 216 项 / 215 通过 / 0 失败 / 1 跳过（95.1s） | [s12-npm-test.txt](../s12-npm-test.txt) |
| `npm run build` | 通过（7.75s，仅 chunk 体积提示） | [s12-build.log](../s12-build.log) |
| S1.0 → S1.2 迁移 | MIG-1～MIG-9 全 PASS：根序 10/20/30/40/50/60/70/80/85/90，问题 40、日报 50 升一级，交付 10/20/25/40，管理员改名与排序保留，roleMenus 81→81 无损，审计可解析，二次启动 diff=0 | `results-s12-api.json` |
| 新 IA 与角色过滤 | IA-1～IA-5 PASS；管理员 21 项可见；沈悦无经营/无升级项；仅看板角色只看到项目组合（B11/B12/B13） | `results-s12-api.json`、浏览器 B1/B2/B3/B11/B12/B13 |
| 驾驶舱能力 | CK-1～CK-4 PASS：21 项指标齐全、7 天序列、5 张面板、无 `team:view` 403 且前端 0 次请求 | `results-s12-api.json`、B4/B11 |
| 待我审批 | 徽标 2 = 临时任务 1 + 他人发起基线 1；本人发起不出现；工作台二级入口跳转正确 | AP-1/AP-2、B9/B10 |
| 数据范围回归 | 沈悦 4 项目 / 7 Issue（承担任务即可见口径）；无关系游客 0/0/0 且 SLA `all=0` | DS-1～DS-4 |
| 控制台 | 全流程 React/运行时异常 0 条 | B14 |

截图：[s12-admin-sidebar.png](../s12-runtime/s12-shots/s12-admin-sidebar.png)、[s12-portfolio-cockpit.png](../s12-runtime/s12-shots/s12-portfolio-cockpit.png)、[s12-approvals.png](../s12-runtime/s12-shots/s12-approvals.png)、[s12-shen-sidebar.png](../s12-runtime/s12-shots/s12-shen-sidebar.png)、[s12-shen-denied.png](../s12-runtime/s12-shots/s12-shen-denied.png)。

## 四、复现命令

```bash
# 1) S1 终验 worktree（S1.0 旧库 worktree 复用 s10-test）
git worktree add s12-test -b s12-test b13a5ee
(cd s12-test && npm install && npm ci --prefix mcp-server && npm test && npm run build)

# 2) 用 S1.0 代码造「已上线」旧库（管理员改名/改排序并留审计）
node s12-runtime/seed-s10-db.mjs

# 3) 用 S1.2 启动升级并做迁移 / 部门范围 / 越权断言（端口 3324）
node s12-runtime/s12-verify.mjs

# 4) 启动 S1.2 服务后做浏览器走查
cd s12-test && PORT=3324 PMS_DATA_DIR=/workspace/pms-28ibeemc/s12-runtime/data-s10 \
  PMS_AUTH_MODE=session PMS_TRUSTED_CIDRS='' PMS_INITIAL_PASSWORD_MODE=random \
  PMS_APPROVAL_SCAN_MS=3600000 node server/index.js
node s12-runtime/s12-browser.mjs
```

> `s12-runtime/s12-verify.mjs` 会在测试库注入两条日报用于 `effort-mix` 与部门日报导出核对；`s12-browser.mjs` 会新建「仅看板」角色/账号验证无 `team:view` 场景。

## 五、残留问题与建议

均为低风险观察项，不阻塞交付。

### R-1（观察）：当前组织无下级部门，`includeSub` 无法在真实数据上体现差异

- `departments.parentId` 全部为空，`POST /api/team/departments` 不接受 `parentId`，因此 `includeSub=0/1` 结果一致（S12-D7）；
- 实现已按 `departmentSubtree` 预留展开逻辑，行为正确；
- 建议：启用部门层级后补一条「子部门项目随 `includeSub=1` 计入、`includeSub=0` 不计入」的自动化用例。

### R-2（观察）：部门日报列表保留「本人日报始终可见」例外

- 接口实现为 `report.author === req.actorName || 部门匹配`，因此管理员（账号本人属综合管理室）切到工控软件室时，列表会多出本人 1 条 dept2 日报（S12-D4）；
- CSV 导出没有该例外，严格按部门过滤，两者口径略有差异；与越权无关，也未影响部门档账号（罗川取本部门时越界 0 条）；
- 建议：产品确认「切换部门时是否隐藏本人跨部门日报」，如需一致，可仅在 `scope=department` 且显式 `departmentId` 时取消作者例外。

### R-3（下游适配）：指标 CSV 行数由 22 行变为 23 行

- S1.2 在 CSV 中新增「统计部门」口径行（B4b：23 行 = 统计部门 + 统计范围 + 21 项指标）；
- 若有外部脚本按固定 22 行解析，需要同步；页面内导出不受影响。

### R-4（建议）：周报列表 `departmentId` 未走统一越权断言

- `/api/weekly-reports?scope=department&departmentId=` 未调用 `assertDepartmentAllowed`，但非 `all` 档会被 `relatedProjectMap` 的项目集合交集过滤，本轮未发现跨部门泄露；
- 该接口不在本期验收条目内，建议后续与驾驶舱/健康接口统一为同一套 403 `DEPARTMENT_FORBIDDEN` 语义。

### 其他（非问题）

- 升级库中「日报」显示为管理员旧改名「日报（管理员改名）」，是迁移尊重人工调整的预期行为；全新库显示「日报」。
- 全量测试唯一跳过项为 `5. 验收流程 # SKIP P2 里程碑与验收契约落地后补齐`，与 S1 无关。

## 六、证据文件

- 全量测试日志：[s12-npm-test.txt](../s12-npm-test.txt)
- 构建日志：[s12-build.log](../s12-build.log)
- 接口 / 迁移明细：[results-s12-api.json](../s12-runtime/results-s12-api.json)
- 浏览器明细：[results-s12-browser.json](../s12-runtime/results-s12-browser.json)
- S1.0 旧库快照：[s10-snapshot.json](../s12-runtime/s10-snapshot.json)
- 导出的指标 CSV：[经营指标-工控软件室-2026-12-18.csv](../s12-runtime/downloads/经营指标-工控软件室-2026-12-18.csv)
- 截图目录：[s12-shots](../s12-runtime/s12-shots)
