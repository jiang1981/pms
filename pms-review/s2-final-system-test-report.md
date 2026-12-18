# S2 终验系统测试报告（看板 CSV 对齐 + 覆盖率窗口统一）

- 测试对象：分支 `fix/whole-system-s0`，HEAD `c14f740`（父 `574100d`），未推送
- 本轮包含自上次 S2 测试（`2ba1ce8`）以来的 3 个提交：
  - `f49def5` fix(s2.1)：看板与驾驶舱平均确认进度同人群同值（人群改为范围内全部未归档项目）
  - `574100d` fix(s2.2)：看板指标 CSV 对齐页面并统一覆盖率默认窗口（`from=to=当天`）
  - `c14f740` fix(s2.3)：健康矩阵标题与数据质量说明布局修正
- 测试日期：2026-12-18
- 测试方式：独立 worktree（`s2f-test`，HEAD `c14f740`）+ 真实升级路径（S1.0 代码 `8622f0e` 生成「已上线运行过」的库，再由 `c14f740` 启动迁移）+ 全量 `npm test` / `npm run build` + 接口断言（46 项，含 S1 冻结回归 37 项）+ 真实 Chrome 走查（27 项，CDP）
- 运行环境：Node 22.23.4；Chrome 157；验证服务 `PORT=3337`，预览 `PORT=3338`；`PMS_AUTH_MODE=session`；`PMS_TRUSTED_CIDRS=''`；`PMS_INITIAL_PASSWORD_MODE=random`；`PMS_APPROVAL_SCAN_MS=3600000`
- 数据集：工控软件室（dept1，应报 4）；综合管理室（dept2，应报 1）；项目 1 已完成、2 规划中、3 进行中（12-24 到期→临期，dept2）、4 进行中（dept1）
- 产品代码：`s2f-test` worktree `git status` 为空（分支 `s2f-test`，HEAD `c14f740`，非 detached），全程未修改产品代码

## 一、结论

**可交付。**

上一轮唯一阻断项「看板指标 CSV 列名/取值与页面不一致」已修复并复验通过；覆盖率默认窗口统一为当天、长窗口显式传参并在字段名标注；进度口径、应报人分母、验收及时率与 S1 冻结结论均无回退。

| 复验项 | 结论 | 关键证据 |
| --- | --- | --- |
| 1. CSV 列名/顺序与页面一致 | **PASS** | CSV 10 行 = 页面 10 张卡：项目数/按期率/红灯项目/里程碑达成率/点检覆盖率/未闭环 Issue/平均确认进度/验收积压/任务风险/周状态覆盖率，顺序一致 |
| 1. CSV 取值与接口同源 | **PASS** | 3 / 100% / 1 / — / 0% / 3 / 48% / 1 / 5 / 0%，逐项等于 `/api/board/departments/1`；无「活跃项目」行；百分比均为 `\d+%` |
| 1. 页面入口实测 | **PASS** | 浏览器点击页脚「导出指标」取回 CSV，标签序列与页面 DOM 顺序完全一致、取值无误（B20） |
| 2. 覆盖率默认窗口 | **PASS** | `department-summary` 默认 `from=to=2026-12-18`，应报人日=4（4 人×1 天），覆盖 0.25（1/4） |
| 2. 14 天窗口显式传参 | **PASS** | `from=2026-12-05&to=2026-12-18` → 应报人日 40、覆盖 0.05（2/40）；默认导出 1 行、区间导出 2 行 |
| 2. 页面字段名标注窗口 | **PASS** | 人员与报表「当天应报人数 / 当天提交人次 / 当天覆盖率」+ 页头「（当天）」；改日期为 13 天前 → 「近14天应报人数 / 近14天覆盖率 /（近14天）」；数据质量明示「近 5 个工作日（不是当天）」 |
| 2. 误导文案清除 | **PASS** | 驾驶舱/日报中心/团队健康页面均不再出现「同一分母」；日报中心改为「当天应报 N 人」「统计时间窗可能不同」 |
| 3. 进度口径不回退 | **PASS** | 驾驶舱=看板=详情=健康矩阵；驾驶舱 `averageProgress` 工控 48=看板 48、综合 60=60、全量 51；同一项目 7/7/7、37/37/37、60/60/60 |
| 3. 应报人四处一致 | **PASS** | 工控 `4/4/4/4/4`、综合 `1/1/1/1/1`；陈晨今日已交后 `writers=4 submitted=1 missing=3`、日报中心 `pending=3` |
| 3. 验收及时率单一实现 | **PASS** | 三档 `overview.dataQuality.acceptance` 与 `data-quality.acceptance` JSON 完全相同，`decided=3 timely=1 rate=0.333 overduePending=1` |
| 3. S1 冻结结论 | **PASS** | 部门范围、旧路由 12 组、菜单、迁移幂等共 37 项断言全 PASS |
| 4. 自动化与构建 | **PASS** | `npm test` 222 项 221 通过 0 失败 1 跳过；构建通过（8.14s）；浏览器 27 项全 PASS、控制台 0 异常 |

## 二、结果总览

| 层级 | 用例数 | 结果 | 证据 |
| --- | --- | --- | --- |
| 全量自动化测试 `npm test` | 222 | 221 PASS / 0 FAIL / 1 SKIP | [s2f-npm-test.txt](../s2f-npm-test.txt) |
| 生产构建 `npm run build` | 1 | 通过（`tsc --noEmit` + Vite，8.14s） | [s2f-build.log](../s2f-build.log) |
| 接口 / 迁移 / 权限断言 | 46 | 46 PASS | [s2f-verify-run2.log](../s2f-runtime/s2f-verify-run2.log)、[results-s2f-api.json](../s2f-runtime/results-s2f-api.json) |
| 真实浏览器走查 | 27 | 27 PASS | [s2f-browser-run2.log](../s2f-runtime/s2f-browser-run2.log)、[results-s2f-browser.json](../s2f-runtime/results-s2f-browser.json)、[s2f-shots](../s2f-runtime/s2f-shots) |

> 接口 46 项 = S1 冻结回归 37 项（MIG-1~9、IA-1~5、CK-1~4、BR-1~2、AP-1~2、DS-1~4、S14-D1~D7、S14-R1~R4）+ S2 口径 9 项（S2-P1~P3、S2-D1~D2、S2-A1、S2-C1~C2、S2-W1）。
> 浏览器 27 项 = 既有 20 项（菜单 / 驾驶舱 / 四页签上下文 / 旧路由 12 组 / 审批徽标 / 无 `team:view` / 角色菜单 / 控制台）+ S2 新增 7 项（B15~B21）。
> 跳过项仍为「5. 验收流程」（P2 里程碑与验收契约），与 S2 无关。

## 三、分项证据

### 1. 看板指标 CSV 与页面逐项对齐（复验重点 1）

页面源码（`src/pages/Board.tsx`）10 张 `MetricCard` 的渲染顺序与 CSV 行一一对应。真实浏览器通过页脚「导出指标」链接取回的 CSV：

```
指标键,名称,值,口径
projects.total,项目数,3,当前筛选范围内项目总数；活跃 2
onTimeRate,按期率,100%,1-逾期进行中/进行中
risk.red,红灯项目,1,健康度为风险（红）
milestones.rate,里程碑达成率,—,达成/(达成+延期)
checkins.coverage,点检覆盖率,0%,本周期已点检/活跃项目
issues.active,未闭环 Issue,3,open + 进行中 + 重开
progress.weighted,平均确认进度,48%,叶子任务 BAC 加权确认进度；人群=范围内全部项目（含已完成/已终止），与驾驶舱、项目详情同口径
acceptance.pending,验收积压,1,pending 验收数
tasks.risk,任务风险,5,逾期 5 · 阻塞 0
statusUpdate.coverage,周状态覆盖率,0%,本周已更新/活跃项目
```

| 校验点 | 结果 |
| --- | --- |
| 名称与顺序 | 与页面 10 张卡完全一致（B20：页面 DOM 顺序 + CSV 标签序列双比对） |
| 取值同源（S2-C2） | 项目数 3、按期率 100%、红灯项目 1、里程碑达成率 —、点检覆盖率 0%、未闭环 Issue 3、平均确认进度 48%、验收积压 1、任务风险 5、周状态覆盖率 0%，逐项等于 `/api/board/departments/1`；`取值不符=无` |
| 红灯项目 / 未闭环 Issue | 页面已同步改名并改用 `risk.red` / `issues.active`，与 CSV 同值（1 / 3） |
| 里程碑达成率 / 周状态覆盖率 | 名称与页面一致，空值导出 `—` |
| 任务风险 | 5 = 逾期 5 + 阻塞 0，已补齐 |
| 活跃项目 | 不再作为独立行，活跃数并入「项目数」口径说明（`活跃 2`） |
| 百分比格式 | 按期率/点检覆盖率/里程碑达成率/周状态覆盖率均为 `\d+%` 或 `—`，`百分比异常=无` |
| 进度列 | `48%` = 接口 `metrics.progress.weighted=48`，口径注明人群（S2-C1） |

证据：[board-metrics-export.csv](../s2f-runtime/board-metrics-export.csv)、[s2f-board-csv.png](../s2f-runtime/s2f-shots/s2-board-csv.png)。

驾驶舱指标 CSV 同步受影响：新增「平均确认进度人群」行、「日报覆盖率」改名「今日覆盖率」，共 22 项指标 + 2 行口径 = 24 行（B4b 实测 `rows=24 metrics=22`），「平均确认进度=48%」「今日已交/应交=1/4」「今日未交=3」与页面及接口一致（B15）。

### 2. 覆盖率窗口统一为当天（复验重点 2）

**a) 接口（S2-W1）**

| 请求 | from ~ to | 应报人数 | 应报人日 | 覆盖 | 导出数据行 |
| --- | --- | --- | --- | --- | --- |
| 默认 | 2026-12-18 ~ 2026-12-18 | 4 | 4（每人 1 天） | 0.25（1/4） | 1 |
| 显式 14 天 | 2026-12-05 ~ 2026-12-18 | 4 | 40（每人 10 个工作日） | 0.05（2/40） | 2 |

- `department-summary` 与部门日报导出均改为 `from = parseDateInput(...) || to`，默认当天；
- 两个窗口应报人数不变（4），应报人日与导出数据行随窗口增长，证明显式区间按区间统计；
- 驾驶舱 `reports`（当天）与日报中心 `coverage`（当天）仍为 `writers=4 / submitted=1 / missing=3`（S2-D2）。

**b) 页面字段名（B18/B19/B21）**

| 页面 | 字段/文案 | 实测 |
| --- | --- | --- |
| 人员与报表（默认） | 「当天应报人数 / 当天提交人次 / 当天覆盖率」+ 页头「统计窗口 …（当天）」 | 当天应报人数=4、当天覆盖率可见、`（当天）` 可见 |
| 人员与报表（改为 13 天前） | 「近14天应报人数 / 近14天覆盖率」+「（近14天）」 | 真实修改日期输入后字段名即时切换，人数=4、人日=40，与接口一致 |
| 日报中心 | 「当天应报 4 人」+「此处为当天窗口……统计时间窗可能不同」 | 与驾驶舱 writers=4 同值，`同一分母` 不出现 |
| 团队健康·数据质量 | 「近 5 个工作日」「本面板统计窗口为近 5 个工作日（不是当天）」 | 33.3%、已决 3、超时待审 1 可见，`同一分母` 不出现 |
| 驾驶舱 | 「应报人规则……相同，统计窗口不同」 | 页面无「同一分母」 |

截图：[s2-people-coverage.png](../s2f-runtime/s2f-shots/s2-people-coverage.png)、[s2-people-window-14d.png](../s2f-runtime/s2f-shots/s2-people-window-14d.png)、[s2-daily-reports-coverage.png](../s2f-runtime/s2f-shots/s2-daily-reports-coverage.png)、[s2-health-progress.png](../s2f-runtime/s2f-shots/s2-health-progress.png)。

### 3. 进度与分母口径不回退（复验重点 3）

**a) 同人群同值（S2-P1/P2，含 s2.1 修正）**

| 视角 | 驾驶舱项目数 | `averageProgress` | 按详情重算 | 看板 `weighted` |
| --- | --- | --- | --- | --- |
| 工控软件室 | 3 / 3 | 48% | 48% | 48% |
| 综合管理室 | 1 / 1 | 60% | 60% | 60% |
| 全量 | 4 / 4 | 51% | 51% | — |

驾驶舱人群改为「范围内全部未归档项目（含已完成/已终止）」，与看板泳道人群一致，同屏两个「平均确认进度」不再出现 37% vs 48% 的双值；`management.js` 的 `averageProgress` 也改为对全部项目加权。

**b) 同一项目跨页一致（S2-P3 + B16/B17）**

| 项目 | 看板卡片 | 项目详情 | 健康矩阵 | 临期列表 |
| --- | --- | --- | --- | --- |
| 2 合同管理 3.0 重构 | 7 | 7 | 7 | — |
| 4 审批中心消息聚合 2.0 | 37 | 37（页面 `确认进度 37% / 计划 63%`） | 37 | — |
| 1 官网品牌升级（已完成） | 90 | 90 | 不在矩阵（只统计规划中/进行中/已暂停，页面已说明） | — |
| 3 客户 360° 视图升级 | 60 | 60 | 60 | 60 |

**c) 应报人四处一致（S2-D1/D2 + B18/B19）**

| 部门 | 人员与报表 | 驾驶舱 writers | `scope.reporters` | 数据质量 members | 日报中心 expected | 名单同集 |
| --- | --- | --- | --- | --- | --- | --- |
| 工控软件室 | 4 | 4 | 4 | 4 | 4 | 是 |
| 综合管理室 | 1 | 1 | 1 | 1 | 1 | 是 |

陈晨今日已交后：驾驶舱 `writers=4 / submitted=1 / missing=3`，日报中心 `expected=4 / submitted=1 / pending=3`，`3 = 4 − 1`，未交名单不含陈晨。

**d) 验收及时率单一实现（S2-A1）**

注入 1 及时 / 1 超时 / 1 超时未审样本后，工控与全量 `decided=3 timely=1 rate=0.333 overduePending=1`（首个待审等待 13 个工作日），综合为 `0/null`；三档 `overview.dataQuality.acceptance` 与 `data-quality.acceptance` JSON 完全相等。

### 4. 回归（复验重点 3/4）

- S1 冻结 37 项全 PASS：
  - 迁移 `MIG-1~9`：根序 10/20/30/40/50/60/70/80/90、问题/日报升一级、管理员改名与排序保留、`roleMenus` 81 条不断链、二次启动 diff=0；
  - 菜单 `IA-1~5`：21 项可见、角色过滤（沈悦无经营、交付无升级三项）；
  - 驾驶舱与看板 `CK-1~4`、`BR-1~2`、`AP-1~2`、`DS-1~4`；
  - 部门范围 `S14-D1~D7`：六条管理接口与部门日报按部门收敛、两部门列表/CSV 不越界、五条健康接口 403 `DEPARTMENT_FORBIDDEN`、admin 可切部门、includeSub 平铺组织一致；
  - `S14-R1~R4`：应报/未交/人员与报表同口径，`project/self` 档位不扩大（writers=7）。
- 浏览器 27 项全 PASS：旧路由 12 组（带参/尾斜杠/无 query）query 完整透传，越权提示与 admin 切部门正常；侧栏根序与直达项正确；无 `team:view` 不请求驾驶舱；控制台 0 条 React/运行时异常。
- `npm test` 222 项 / 221 通过 / 0 失败 / 1 跳过（新增 S2-5、S2-6 两条）；`npm run build` 通过（8.14s）。

## 四、残留与说明（不阻断交付）

1. 验收及时率样本为测试注入数据（`reason` 以「S2 验收样本」开头，脚本每次重建），真实库当前 `decided=0`；综合管理室无验收单，仅验证两处相等。
2. 健康矩阵只统计规划中/进行中/已暂停项目，已完成项目 1（90%）不出现在矩阵；页面已有说明，属设计口径。
3. 「同一分母」字样仍出现在 4 处**服务端代码注释**（`server/index.js`、`server/management.js`、`server/daily-department.js`），用户界面已全部清除；不影响交付，可在后续清理注释时顺手统一措辞。
4. 驾驶舱指标 CSV 由 21 项增至 22 项（新增「平均确认进度人群」辅助行），若外部有按 21 行解析的脚本需同步。
5. 测试脚本沿用 `s14-*` 命名与 `results-s14-*` 历史文件名改造，属测试资产命名，不影响产品。

## 五、复现步骤

```bash
# 1) 检出并安装
git -C /workspace/pms-28ibeemc worktree add s2f-test -b s2f-test c14f740
cd /workspace/pms-28ibeemc/s2f-test && npm install && npm ci --prefix mcp-server
npm test          # 222 项 / 221 pass / 0 fail / 1 skip
npm run build     # tsc --noEmit + vite build

# 2) 旧库升级 + 接口断言（含 S1 冻结回归与 S2 口径）
cd /workspace/pms-28ibeemc/s2f-runtime && node seed-s10-db.mjs && node s2f-verify.mjs

# 3) 预览与浏览器走查（Chrome CDP 9222）
cd /workspace/pms-28ibeemc/s2f-test && \
  PORT=3338 PMS_DATA_DIR=/workspace/pms-28ibeemc/s2f-runtime/data-s10 PMS_AUTH_MODE=session \
  PMS_TRUSTED_CIDRS='' PMS_INITIAL_PASSWORD_MODE=random PMS_APPROVAL_SCAN_MS=3600000 node server/index.js &
cd /workspace/pms-28ibeemc/s2f-runtime && node s2f-browser.mjs
```

脚本：[seed-s10-db.mjs](../s2f-runtime/seed-s10-db.mjs)、[s2f-verify.mjs](../s2f-runtime/s2f-verify.mjs)、[s2f-browser.mjs](../s2f-runtime/s2f-browser.mjs)。

## 六、证据文件

- 自动化与构建：[s2f-npm-test.txt](../s2f-npm-test.txt)、[s2f-build.log](../s2f-build.log)
- 接口断言：[s2f-verify-run2.log](../s2f-runtime/s2f-verify-run2.log)、[results-s2f-api.json](../s2f-runtime/results-s2f-api.json)
- 浏览器走查：[s2f-browser-run2.log](../s2f-runtime/s2f-browser-run2.log)、[results-s2f-browser.json](../s2f-runtime/results-s2f-browser.json)
- 导出文件：[board-metrics-export.csv](../s2f-runtime/board-metrics-export.csv)
- 截图目录：[s2f-shots](../s2f-runtime/s2f-shots)（新增 `s2-board-csv.png`、`s2-people-window-14d.png`，其余为 S2/S1 回归截图）
