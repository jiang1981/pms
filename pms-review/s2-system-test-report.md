# S2 系统测试报告（项目进度与日报覆盖率统一口径）

- 测试对象：分支 `fix/whole-system-s0`，HEAD `2ba1ce8`（父 `6b67811`），`fix(s2): 统一项目进度与日报覆盖率口径`，未推送
- 测试日期：2026-12-18
- 测试方式：独立 worktree（`s2-test`，HEAD `2ba1ce8`）+ 真实升级路径（用 S1.0 代码 `8622f0e` 生成「已上线运行过」的库，再由 `2ba1ce8` 启动迁移）+ 全量 `npm test` / `npm run build` + 接口断言（45 项，含 S1 冻结回归 37 项）+ 真实 Chrome 走查（25 项，CDP）
- 运行环境：Node 22.23.4；Chrome 157；验证服务 `PORT=3327`，预览 `PORT=3328`；`PMS_AUTH_MODE=session`；`PMS_TRUSTED_CIDRS=''`；`PMS_INITIAL_PASSWORD_MODE=random`；`PMS_APPROVAL_SCAN_MS=3600000`
- 数据集：工控软件室（dept1，应报 4：陈晨、周扬、沈悦、顾行）、综合管理室（dept2，应报 1：林一）；项目 1「官网品牌升级」(completed/dept1)、2「合同管理 3.0 重构」(planning/dept1)、3「客户 360° 视图升级」(in_progress/dept2，12-24 到期→临期)、4「审批中心消息聚合 2.0」(in_progress/dept1)
- 产品代码：`s2-test` worktree `git status` 为空（`git rev-parse --abbrev-ref HEAD` = `s2-test`，非 detached），全程未修改产品代码；新增断言与证据脚本均在 `s2-runtime/`

## 一、结论

**仍需修复。**

S2 的四项口径目标（进度统一、覆盖率同分母、验收及时率单一实现、CSV 进度列加权）全部达成，S1 冻结结论无回退；但复验重点 4「CSV 列名与页面一致」在看板指标 CSV 上不成立：10 个指标里 4 个名称与页面不一致、1 个缺失、1 个多余，其中「风险项目 / 活跃 Issue」两行的数值也与页面不同，另有 2 行未按百分比导出。该问题为历史遗留（非 `2ba1ce8` 引入），但属于本次验收点，修复面很小（只改导出列名与取值），修完即可交付。

| 复验项 | 结论 | 关键证据 |
| --- | --- | --- |
| 1. 同一项目确认进度跨页一致 | **PASS** | 项目 2 `7/7/7`、项目 4 `37/37/37`、项目 3 `60/60/60`（看板卡片 / 项目详情 / 健康矩阵），临期列表项目 3 亦为 `60` |
| 1. 看板加权 = 按详情重算 | **PASS** | 工控 `weighted=48` = 重算 `48`（权重 464h）；综合 `60` = 重算 `60`（权重 184h） |
| 1. `averageProgress = Σ(BAC×确认进度)/ΣBAC` | **PASS** | 工控 `37` = 重算 `37`（进行中 1/1）；综合 `60` = `60`；全量 `49` = `49`（进行中 2/2） |
| 2. 应报人数四处相等 | **PASS** | 工控 `4/4/4/4/4`、综合 `1/1/1/1/1`（部门汇总、驾驶舱 writers、scope.reporters、数据质量 members、日报中心 expected），三处名单集合相同且不跨部门 |
| 2. 补「今日已交」后未交 = 应报 − 已交 | **PASS** | 陈晨今日已交后：驾驶舱 `writers=4 submitted=1 missing=3`、日报中心 `expected=4 submitted=1 pending=3`、数据质量 `members=4` |
| 2. 覆盖率「四处相等」 | **口径差异待确认** | 应报分母四处一致；覆盖率时间窗不同（驾驶舱/日报中心=当天 25%=1/4；人员与报表=近 14 天；数据质量=近 5 工作日 2/20=10%），数值不可直接相等，详见「四、2」 |
| 3. 验收及时率两处完全相等 | **PASS** | 注入 1 及时/1 超时/1 超时未审样本后：三档 `acceptance` JSON 完全相同，`decided=3 timely=1 rate=0.333 overduePending=1`，首个待审等待 13 工作日 |
| 4. CSV 进度列取加权口径 | **PASS** | `progress.weighted,平均确认进度,48,叶子任务 BAC 加权确认进度；与驾驶舱、项目详情同口径`，值 = 接口 `48`；驾驶舱 21 项 CSV 的「平均确认进度」= `37%` = 接口 |
| 4. CSV 列名与页面一致 | **FAIL（P2）** | 看板指标 CSV：`风险项目→红灯项目`（页面 2 / CSV 1）、`活跃 Issue→未闭环 Issue`（页面 3 / CSV 2）、`里程碑达成→里程碑达成率`、`周状态覆盖→周状态覆盖率`、`活跃项目` 多余、`任务风险` 缺失；按期率/点检覆盖率未按百分比导出 |
| 5. 回归 | **PASS** | `npm test` 220 项 219 通过 0 失败 1 跳过；构建通过（7.87s）；S1 冻结回归 37 项全 PASS；浏览器 25 项全 PASS、控制台 0 异常 |

## 二、结果总览

| 层级 | 用例数 | 结果 | 证据 |
| --- | --- | --- | --- |
| 全量自动化测试 `npm test` | 220 | 219 PASS / 0 FAIL / 1 SKIP | [s2-npm-test.txt](../s2-npm-test.txt) |
| 生产构建 `npm run build` | 1 | 通过（`tsc --noEmit` + Vite，7.87s） | [s2-build.log](../s2-build.log) |
| 接口 / 迁移 / 权限断言 | 45 | 44 PASS / 1 FAIL（S2-C2） | [s2-verify-run5.log](../s2-runtime/s2-verify-run5.log)、[results-s14-api.json](../s2-runtime/results-s14-api.json) |
| 真实浏览器走查 | 25 | 25 PASS | [s2-browser-final.log](../s2-runtime/s2-browser-final.log)、[results-s14-browser.json](../s2-runtime/results-s14-browser.json)、[s2-shots](../s2-runtime/s2-shots) |

> 接口 45 项 = S1 冻结回归 37 项（MIG-1~9、IA-1~5、CK-1~4、BR-1~2、AP-1~2、DS-1~4、S14-D1~D7、S14-R1~R4）+ S2 新增 8 项（S2-P1~P3、S2-D1~D2、S2-A1、S2-C1~C2）。
> 浏览器 25 项 = S1.1/S1.4 原 20 项（含旧路由 12 组、菜单、徽标、控制台）+ S2 新增 5 项（B15~B19）。
> 跳过项仍为「5. 验收流程」（P2 里程碑与验收契约），与 S2 无关。

## 三、分项证据

### 1. 进度口径：确认进度全链路一致（复验重点 1）

**a) 驾驶舱 `averageProgress` 按详情重算（S2-P1）**

| 视角 | 驾驶舱进行中项目 | `averageProgress` | 按项目详情确认进度 × 叶子 BAC 权重重算 |
| --- | --- | --- | --- |
| 工控软件室 | 1 / 1（项目 4） | 37% | 37% |
| 综合管理室 | 1 / 1（项目 3） | 60% | 60% |
| 全量 | 2 / 2（项目 3、4） | 49% | 49% |

**b) 看板加权 = 按详情重算（S2-P2）**

| 部门 | 泳道卡片 / `projects.total` | `metrics.progress.weighted` | 重算 | 权重合计 |
| --- | --- | --- | --- | --- |
| 工控软件室 | 3 / 3 | 48% | 48% | 464h |
| 综合管理室 | 1 / 1 | 60% | 60% | 184h |

看板不再读取未回填的 `tasks.confirmedProgress`（测试库该列全为 0，旧实现会得到 0%），改为 `rollupProject(...).confirmedProgress`，与项目详情同源。

**c) 同一项目四处一致（S2-P3）**

| 项目 | 看板卡片 `progress.confirmed` | 项目详情 `summary.progress.confirmed` | 健康矩阵 `progress` | 临期/逾期列表 |
| --- | --- | --- | --- | --- |
| 2 合同管理 3.0 重构 | 7 | 7 | 7 | — |
| 4 审批中心消息聚合 2.0 | 37 | 37 | 37 | — |
| 1 官网品牌升级（已完成） | 90 | 90 | 不在矩阵（矩阵只统计规划中/进行中/已暂停） | — |
| 3 客户 360° 视图升级 | 60 | 60 | 60 | 60 |

**d) 真实页面（B15~B17）**

- 项目组合页：驾驶舱说明 `平均确认进度 37%`、看板指标卡 `平均确认进度 48%`、项目卡 `确认 37%` 同屏正确；
- 项目详情 `/projects/4`：页首 `确认进度 37% / 计划 63%`，与详情接口 `summary.progress.confirmed=37`、看板卡片 `37` 完全一致；
- 健康与负荷：健康矩阵行「审批中心消息聚合 2.0 … 37%」，`title="确认进度：叶子任务 BAC 加权，与部门看板、项目详情同口径"`。

截图：[s2-portfolio-progress.png](../s2-runtime/s2-shots/s2-portfolio-progress.png)、[s2-project-detail-progress.png](../s2-runtime/s2-shots/s2-project-detail-progress.png)、[s2-health-progress.png](../s2-runtime/s2-shots/s2-health-progress.png)。

### 2. 日报覆盖率：四处同分母（复验重点 2）

**a) 应报人数与名单（S2-D1）**

| 部门 | 人员与报表 `summary.people` | 驾驶舱 `reports.writers` | 驾驶舱 `scope.reporters` | 数据质量 `submission.members` | 日报中心 `coverage.expected` | 名单同集 |
| --- | --- | --- | --- | --- | --- | --- |
| 工控软件室 | 4 | 4 | 4 | 4 | 4 | 是（陈晨/周扬/沈悦/顾行） |
| 综合管理室 | 1 | 1 | 1 | 1 | 1 | 是（林一） |

两个部门名单不重叠；应报人只含所选部门的启用账号，且至少参与一个进行中项目。

**b) 补「今日已交」后的公式（S2-D2）**

| 位置 | 应报 | 今日已交 | 未交/待提交 | 名单 |
| --- | --- | --- | --- | --- |
| 驾驶舱 `reports` | 4 | 1 | 3（`missing`） | 周扬、沈悦、顾行 |
| 日报中心 `coverage` | 4 | 1 | 3（`pending` + `missingNames`） | 周扬、沈悦、顾行 |
| 数据质量 `submission.members` | 4 | — | — | 分母不变 |

`3 = 4 − 1` 成立，且未交名单不再包含陈晨；驾驶舱 `coverage=25`（百分比）= `1/4`。

**c) 真实页面（B18/B19）**

- 日报中心 `/daily-reports`（罗川，部门档）：`应报 4 人`、`今日待提交 3`、页面注明「应报人 = 你可见范围内启用账号且至少参与一个进行中项目……同一分母」，与 `/api/daily-reports` `coverage.expected=4`、`missingNames=3` 及驾驶舱 `writers=4` 同源；
- 人员与报表：`应报人数 4`，卡片说明「启用账号且参与进行中项目」。

截图：[s2-daily-reports-coverage.png](../s2-runtime/s2-shots/s2-daily-reports-coverage.png)、[s2-people-coverage.png](../s2-runtime/s2-shots/s2-people-coverage.png)。

### 3. 验收及时率：单一实现、两处完全相等（复验重点 3）

测试库原本没有验收单，先注入 3 条样本（位于项目 4 的一条任务）：超时审结（8 个工作日）、按时审结（1 个工作日）、超时未审（已等 13 个工作日）。

| 视角 | `overview.dataQuality.acceptance` | `data-quality.acceptance` | 完全相等 | `decided / timely / rate / overduePending` |
| --- | --- | --- | --- | --- |
| 工控软件室 | 同一对象 | 同一对象 | 是 | 3 / 1 / 0.333 / 1 |
| 综合管理室 | 同一对象 | 同一对象 | 是 | 0 / 0 / null / 0 |
| 全量 | 同一对象 | 同一对象 | 是 | 3 / 1 / 0.333 / 1 |

- `server/health.js` 新增 `acceptanceTimeliness` 单一实现，`management-view.js` 删除本地 `workdaysSince` 改为复用；
- `rate = round(timely/decided, 3)` 成立；超时待审清单 1 条，等待 13 个工作日；
- 页面「数据质量」显示 `验收及时率（≤3 工作日）33.3%`、`已决 3｜超时待审 1`，并列出「方案与交互设计 等待 13 个工作日」（B17）。

### 4. CSV（复验重点 4）

**a) 进度列取加权口径（S2-C1，PASS）**

`/api/board/departments/1/export?type=metrics&includeSub=0` 的对应行：

```
progress.weighted,平均确认进度,48,叶子任务 BAC 加权确认进度；与驾驶舱、项目详情同口径
```

值 `48` 与 `/api/board/departments/1` 的 `metrics.progress.weighted=48`、页面卡片一致；口径说明已从「叶子任务 BAC 加权」更新为「BAC 加权确认进度」。

**b) 驾驶舱 21 项指标 CSV（B15，PASS）**

真实点击「导出指标 CSV」（罗川 / dept1）：23 行（统计部门 + 统计范围 + 21 项指标），其中

- `平均确认进度 = 37%` = 接口 `management.projects.averageProgress`；
- `今日已交 / 应交日报 = 1/4`、`今日未交日报人数 = 3` = 接口 `reports.submitted / writers / missing.length`；
- 列名与页面指标一致（该 CSV 与页面共用同一份指标数组）。

**c) 看板指标 CSV 列名与页面不一致（S2-C2，FAIL）**

| 页面 MetricCard | 页面值 | CSV 行名 | CSV 值 | 判定 |
| --- | --- | --- | --- | --- |
| 项目数 | 3（hint 活跃 2） | 项目数 + 活跃项目（额外一行） | 3 / 2 | 多 1 行 |
| 按期率 | 100% | 按期率 | 1 | 数值同、格式不同（未按百分比） |
| 风险项目 | **2**（红 1 + 黄 1） | 红灯项目 | **1**（仅红） | 名称+取值不一致 |
| 里程碑达成 | — | 里程碑达成率 | — | 名称不一致 |
| 点检覆盖率 | 0% | 点检覆盖率 | 0 | 名称一致、格式不同 |
| 活跃 Issue | **3**（`active`） | 未闭环 Issue | **2**（`open`） | 名称+取值不一致 |
| 平均确认进度 | 48% | 平均确认进度 | 48 | 一致（本次修复项） |
| 验收积压 | 1 | 验收积压 | 1 | 一致 |
| 任务风险 | 5（逾期 5 + 阻塞 0） | — | — | **CSV 缺失** |
| 周状态覆盖 | 0% | 周状态覆盖率 | 0 | 名称不一致 |

证据：[board-metrics-export.csv](../s2-runtime/board-metrics-export.csv)（原样保存的导出文件）。

### 5. 回归（复验重点 5）

- 全量 `npm test`：220 项 / 219 通过 / 0 失败 / 1 跳过（跳过项「5. 验收流程」为既有 P2 待办），与开发侧一致；[s2-npm-test.txt](../s2-npm-test.txt)
- `npm run build`：`tsc --noEmit` + Vite 通过（7.87s，仅既有 chunk 体积提示）；[s2-build.log](../s2-build.log)
- S1 冻结结论无回退（同一轮 37 项全 PASS）：
  - 部门范围：`S14-D1~D7`（泳道/看板/驾驶舱同口径、六条管理接口按部门收敛、两部门互补、列表与 CSV 不越界、五条健康接口 403 `DEPARTMENT_FORBIDDEN`、admin 可切部门、includeSub 平铺组织无差异）；
  - 旧路由：浏览器 12 组（`/team/cockpit`、`/team/health`、`/reports/department`、`/board` × 带参/尾斜杠/无 query）全部保留 query 并正确渲染，department 档越权提示、admin 切部门正常；
  - 菜单：`MIG-1~9` + `IA-1~5`（新根序 10/20/30/40/50/60/70/80/90、问题/日报升一级、管理员改名与排序保留、roleMenus 81 条不断链、二次启动幂等、21 项可见、角色过滤）；
  - 迁移：S1.0→S1.1 幂等，`MIG-7` 二次启动 diff=0。
- 浏览器 25 项全 PASS，控制台 0 条 React/运行时异常（B14）。

## 四、问题与残留

### 1. P2：看板指标 CSV 列名与页面不一致（需修复）

- 位置：`server/board-service.js` 的 `exportDepartmentBoard`（`type=metrics` 分支），入口为看板页脚「导出指标」。
- 现象：见「三、4.c」表格，4 个名称不一致、1 个指标缺失、1 个多余，2 行取值不同（风险项目 2→1、活跃 Issue 3→2），2 行未按百分比导出（按期率 100%→1、点检覆盖率 0%→0）。
- 影响：管理者导出的 Excel 与屏幕看到的口径不一致，恰好与 S2「统一口径」目标相反；不阻断页面与其它导出。
- 建议：让 CSV 行直接复用页面 10 张卡片的名称与取值（`risk.red + risk.yellow`、`issues.active`、补 `tasks.overdue + tasks.blocked`、去掉 `活跃项目`），并把口径列同步为页面 tooltip 文案。修复后 S2-C2 即可转 PASS。

### 2. 待确认口径：覆盖率「四处相等」的时间窗

应报人数（分母）四处一致已达成；但覆盖率的分母时间窗在不同入口本就不同：

| 入口 | 窗口 | 工控软件室示例 |
| --- | --- | --- |
| 驾驶舱 `reports.coverage` | 当天 | 25%（1/4） |
| 日报中心 `coverage` | 当天 | 已交 1 / 应报 4、待提交 3 |
| 人员与报表 `department-summary.summary.coverage` | 日期区间（默认近 14 天） | 已交人日 / 应报人日 |
| 团队健康 `data-quality.submission.rate` | 近 5 个工作日 | 2/20 = 10% |

同一窗口（当天）的驾驶舱与日报中心数值同源；跨窗口的百分比无法相等。若验收要求「覆盖率四处数值相等」，需把产品口径统一为同一天窗口（建议当日），否则建议把需求表述改为「应报人数四处一致、同窗口覆盖率一致」。本轮按后者判定 PASS，并列为待产品确认项。

### 3. 其它说明（非缺陷）

- 健康矩阵只统计规划中/进行中/已暂停项目，已完成项目 1 不出现在矩阵（页面已有说明），因此 S2-P3 对该项目只比对看板与详情。
- 验收及时率的 3 条样本为测试注入数据（`reason` 以「S2 验收样本」开头，脚本可重复清理/重建），真实库当前为 `decided=0 / rate=null`；综合管理室无验收单，仅验证「两处相等」。
- 测试库中 `tasks.confirmedProgress` 全为 0（未回填），正好覆盖「看板不得读取该列」的修复点。
- `s2-runtime` 由 `s14-runtime` 脚本复制改造，日志文件名/用例前缀保留 `s14` 字样，属测试资产命名，不影响产品。

## 五、复现步骤

```bash
# 1) 检出并安装（S2 测试 worktree）
git -C /workspace/pms-28ibeemc worktree add s2-test -b s2-test 2ba1ce8
cd /workspace/pms-28ibeemc/s2-test && npm install && npm ci --prefix mcp-server
npm test            # 220 项 / 219 pass / 0 fail / 1 skip
npm run build       # tsc --noEmit + vite build

# 2) 用 S1.0 代码生成旧库，再由 2ba1ce8 启动迁移并跑接口断言（含 S1 冻结回归 + S2 新增）
cd /workspace/pms-28ibeemc/s2-runtime && node seed-s10-db.mjs && node s2-verify.mjs

# 3) 起预览服务并做真实浏览器走查（Chrome CDP 9222）
cd /workspace/pms-28ibeemc/s2-test && \
  PORT=3328 PMS_DATA_DIR=/workspace/pms-28ibeemc/s2-runtime/data-s10 PMS_AUTH_MODE=session \
  PMS_TRUSTED_CIDRS='' PMS_INITIAL_PASSWORD_MODE=random PMS_APPROVAL_SCAN_MS=3600000 node server/index.js &
cd /workspace/pms-28ibeemc/s2-runtime && node s2-browser.mjs
```

脚本：[seed-s10-db.mjs](../s2-runtime/seed-s10-db.mjs)、[s2-verify.mjs](../s2-runtime/s2-verify.mjs)、[s2-browser.mjs](../s2-runtime/s2-browser.mjs)。

## 六、证据文件

- 自动化与构建：[s2-npm-test.txt](../s2-npm-test.txt)、[s2-build.log](../s2-build.log)
- 接口断言：[s2-verify-run5.log](../s2-runtime/s2-verify-run5.log)、[results-s14-api.json](../s2-runtime/results-s14-api.json)
- 浏览器走查：[s2-browser-final.log](../s2-runtime/s2-browser-final.log)、[results-s14-browser.json](../s2-runtime/results-s14-browser.json)
- 导出文件：[board-metrics-export.csv](../s2-runtime/board-metrics-export.csv)
- 截图目录：[s2-shots](../s2-runtime/s2-shots)（新增 `s2-portfolio-progress.png`、`s2-project-detail-progress.png`、`s2-health-progress.png`、`s2-daily-reports-coverage.png`、`s2-people-coverage.png`；其余为 S1.1/S1.4 回归截图）
