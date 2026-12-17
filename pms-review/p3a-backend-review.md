# PMS P3a 后端评审（周报数据底座 + 日报部门化）

> 评审日期：2026-12-17　对象：`current-changes-p3a.patch`（基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`，13 文件，194,305 字节）
> 结论：**需先修**。2 个阻塞（两处跨部门数据泄露）、2 个重要、8 个次要；其余 8 项复验内容（迁移、周期、生成、确认、日报快照、调度除频率外、审计/开关/回滚、回归）实测成立。
> 只读评审，未改动仓库代码；补丁应用、P2→P3 迁移、全链路与调度实测均在 `/tmp/review/`（脚本 `d1`–`d11`，不入仓）。

---

## 0. 材料与方法

| 项 | 值 |
| --- | --- |
| 补丁 | `pms-review/current-changes-p3a.patch`，SHA-256 实测 `0bcab26dcc320f68c95e40bf1e3ac2e2dfa6beedecca2cedc772927c6e9cc4cd`，与说明一致 |
| 应用 | 干净克隆 `ccc5519`（40 位）→ `git apply`：**13/13 文件落地**（8 新增 / 5 修改），无失败 |
| 测试 | `npm test`：**99 / 98 pass / 1 skip / 0 fail**（31.3s，Node v22.23.4），与 `p3a-test-output.txt` 一致；计数口径 72 p1 + 12 smoke + 3 p2-ui + 12 p3 复核成立 |
| 类型/构建 | `npx tsc --noEmit` **0 错误**；构建按开发申报通过 |
| 动态环境 | 新建 P3 库 + 复用 P2 基线（`git worktree ccc5519`）造存量库两套；真实 HTTP 会话（登录/首登改密/CSRF）；库内校验 `node:sqlite`；P2→P3 迁移、回滚、调度均实跑 |
| 对照 | `pms-p3-contract.md` §3–§8、§10、§11（844 行） |

---

## 1. 结论摘要

| 级别 | 数量 | 关键项 |
| --- | --- | --- |
| 阻塞 | 2 | B1 周报列表 `scope` 未白名单 → 任意角色跨部门读取（含草稿、叙事与统计）；B2 日报详情 `deptReadable` 不校验部门归属 → 任意部门负责人可读他部门日报正文 |
| 重要 | 2 | I1 调度 02:00 之后**每小时**重复整批生成；I2 部门日报 CSV 导出包含他人草稿 |
| 次要 | 8 | skipped 与 409 语义、锁定后异议错误码、403 缺 code、开关每调用读盘、`p3.backfill.at` 抖动、备份 wal/shm 残留、应报人口径、列表 N+1 |

结论：两处泄露均属权限底座问题（P3 的核心是“按数据范围只读”），修完并补两条负向用例即可进 P3b；其余可不阻塞。

---

## 2. 阻塞项

### B1　周报列表 `scope` 未白名单，任何角色可跨部门读取（含草稿）

**位置**
- `server/index.js:9545-9562`：`const scope = String(req.query.scope || 'mine')` 原样透传，仅 `department` 分支补权限。
- `server/weekly-report.js:308-349`：只有 `scope==='department'` 与 `scope==='mine'` 走过滤；**其它任意值都不加范围条件**，只剩 `r.isCurrent = 1`。
- 行数据由 `reportView` 直接展开整行（`server/weekly-report.js:153-170`），因此 `summary / nextPlan / risksNarrative / statsSnapshot / projectName / projectOwner` 全部随列表返回。

**动态证据（真实 HTTP）**
```text
邵宁（部门2，teamManager，dataScope=department）
  GET /api/weekly-reports?scope=all   -> 200 total=2  [1/draft(部门1), 4/pending_confirm(部门1)]
  GET /api/weekly-reports?scope=bogus -> 200 total=2
  GET /api/weekly-reports            -> 200 total=0  （mine 正常）
  GET /api/weekly-reports/3          -> 404 WEEKLY_NOT_FOUND（详情守卫正确）

岑野（tester，dataScope=project）
  scope=all / project / bogus -> 200 total=3 [3/draft(部门2), 1/draft(部门1), 4/pending_confirm(部门1)]
  返回项字段包含：summary、nextPlan、risksNarrative、statsSnapshot
```
即：详情与导出有守卫，**列表没有**；`weekly:view` 已下发给包括“游客/测试”在内的所有角色（`server/rbac.js`），泄露面覆盖全站账号，且包含未发布的草稿与叙事。

**修复**：`scope` 白名单 `['mine','project','department']`，未知值回落 `mine`；`project` 分支必须带 `projectId` 且走 `isProjectVisibleTo`；`department` 已要求 `weekly:viewDept`；列表行建议只返回 `id/project/period/status/revision/confirmProgress/deadline`，叙事与 `statsSnapshot` 留给详情。

### B2　日报详情跨部门可读：`deptReadable` 未校验部门归属

**位置**
- `server/index.js:9120-9130`：`deptReadable` 用 `visibleDepartmentIds(req.actor, req, report.departmentId)` 判断。
- `server/daily-department.js:172-177`：`visibleDepartmentIds` 对 `department` 档直接返回 `[departmentId]`（即**被访问报表的部门**），从不与访问者所属部门比较。
- 对照：`server/data-scope.js:61-76` 的 `assertDepartmentAllowed` 才是正确校验，但日报详情没有调用。

**动态证据**
```text
邵宁（部门2，department）
  GET /api/daily-reports/2  （部门1，作者周扬，status=submitted） -> 200，返回日报正文/条目
  GET /api/daily-reports/department-summary?departmentId=1        -> 403 DEPARTMENT_FORBIDDEN
  GET /api/daily-reports/export?departmentId=1                    -> 403 DEPARTMENT_FORBIDDEN
同部门普通成员（岑野，部门1）读该报表 -> 403（符合预期）
```
同一角色在汇总/导出被正确拦截，却在详情放行，属于实现不一致，且泄露的是正文而非元数据。

**修复**：`deptReadable` 先 `assertDepartmentAllowed(req, report.departmentId)`，再用 `visibleDepartmentIds`；或把 `visibleDepartmentIds` 改为从 `req.user.departmentId` 推导允许集合，不接受外部传入的 `departmentId`。

---

## 3. 重要项

### I1　调度在 02:00 之后**每小时**重复整批生成

**位置**：`server/weekly-scheduler.js:24-30`
```js
const dayKey = `${key}:${clock.slice(0, 2)}`;   // ← 去重键含“小时”
if (lastFired.get(key) === dayKey) return false;
```
`lastFired` 记录到小时粒度，于是 `generate`（`startupCatchup → runWeeklyBatch`）在 02:00 后每个整点都会再次命中；`confirm-todo / deadline / overdue` 同理（内部有按天 `dedupeKey`，通知不会重复，但会重复执行查询与扫描）。

**动态证据**（伪造上海时钟，`PMS_WEEKLY_SCAN_MS=5000`，新建一个无历史报表的活跃项目）
```text
02:01  weeklyReportRuns = 2026-W50/success/1
03:01  weeklyReportRuns = 2026-W50/skipped/2
04:01  weeklyReportRuns = 2026-W50/skipped/3
```
即同一周期每小时跑一次整批生成。对 200 个项目意味着每小时一轮 `collectWeeklyItems`（每项目十余条 SQL + 健康度计算）；若期间有人补交日报或改 Issue，草稿会逐小时 `revision+1` 并产生 `weekly.regenerated` 事件与审计。

**修复**：去重键改为日期（`${key}:${shanghaiDateStr(now)}`），或在 `startupCatchup` 内以“当天已存在 `weeklyReportRuns.success/skipped`”为准。

### I2　部门日报 CSV 导出包含他人草稿

**位置**：`server/daily-department.js:303-317`，导出 SQL 只按 `departmentId + reportDate` 过滤，没有 `status != 'draft'`；列表接口（`index.js` 部门分支）与详情都已排除草稿。
**动态证据**：插入 `谭静/2026-12-17/draft/部门1` 后
```text
GET /api/daily-reports/export?from=2026-12-17&to=2026-12-17 -> 200，导出行含“谭静”
GET /api/daily-reports?scope=department                    -> 不含谭静
GET /api/daily-reports/<draftId>（部门负责人）              -> 403
```
违反契约 §3.3/D11「部门视图不展示他人草稿」。修复：导出加 `AND status IN ('submitted','reviewed','locked')`（与汇总同口径）。

---

## 4. 八项复验结果

| 项 | 结论 | 证据 |
| --- | --- | --- |
| 1 迁移：五表/唯一键/索引、六列回填、项目周期、confidence、备份、`schemaMeta.p3.*` | **通过（附带 2 条次要）** | 在 P2 基线库上：5 张 `weeklyReport*` 表、12 个周报索引、`dailyReports` 6 列、`projects` 2 列；`p3.daily/p3.weekly/p3.scheduler` 三键 + `p3.backfill`；回填 `scanned=2, departmentFilled=2, snapshotFilled=1`（只补 submitted，draft 不补），confidence `achieved→high / at_risk→low` 共 2 条，4 个项目全部 `weekly`；11 模板 / 9 配置；每轮升级前 1 份备份（校验可打开） |
| 幂等 | **通过** | 第二次启动 `departmentFilled=0 / snapshotFilled=0 / confidence=0`，日报快照长度不变、模板/配置不重复、无新备份 |
| 2 周期：ISO 53 周、双周锚点、解析对齐、窗口 | **通过** | `2026-12-28→2026-W53(12-28~01-03)`、`2025-12-29→2026-W01`、`2024-12-30→2025-W01`；`2027-01-04→B01(01-04~01-17)`、`01-18→B03`、锚点前 `2026-12-31→2026-B52(12-21~01-03)`；`periodByKey('2027-B02')`、`W54` 均 null；窗口 `sourceCutoff=周期末 23:59:59+08`、`generateDue=次日 02:00`、`confirmDeadline=次日 09:00`；周一 02:00 的 `lastCompletedPeriod` 取刚结束周，周日 23:00 取上一周 |
| 3 生成：8 章节、100% link、幂等、人工字段 | **通过（409 语义见 S1）** | 构造项目同时命中 7 个章节（completed/delayed/blocked/acceptance/issues/milestones/risks/carryOver 中 7 类，`delayed` 在上一期），13/14 条条目 **link 缺失 0**；同输入重复生成 `skipped`；新增验收后 `regenerated revision 2`；人工 `summary` 在重生成后保留且 `narrativeMeta.source=human` |
| 4 确认链路：快照、全员、异议、锁定、重开 | **通过** | 发布生成 6 名确认人（叶子任务责任人，`task_assignee`）；`1/6…6/6` 后 `confirmed` + `allConfirmed=true`；异议后本人确认 409 `WEEKLY_OBJECTION_OPEN`，解决后回 `pending` 再确认；`lock` 后 `patch/confirm/regenerate` 全部 409（`WEEKLY_ALREADY_LOCKED`），`reopen` 非负责人 403；负责人重开 → `revision+1`、状态 `pending_confirm`、6 条确认全部重置、14 条条目复制；锁定 8 天后负责人重开 409、管理员重开 200 |
| 5 日报部门化：快照、补交、汇总、只读、越权 | **部分通过** | 提交后 `lateFlag=1`、`makeupForPeriod=2026-W50`、`makeup` 提示文案与 `href` 正确（指向待确认周报）、部门快照 `工控软件室`；重复提交幂等不重写快照；部门汇总 `expectedDays=5`、`submitted/late/missing/coverage` 可复算；跨部门 summary/export 403、他人草稿详情 403。**但详情跨部门泄露（B2）、CSV 含草稿（I2）** |
| 6 调度：02:00/09:00、重试、补跑、自动锁定、升级、竞态 | **频率不成立，其余通过** | 自动锁定：confirmed 超 24h → `locked/lockedBy=system`；提醒去重：首次 `sent=1`、同日再跑 `0`；升级去重同理；失败重试：`retried=1`、run `attempts 1→2` 且置 success；并发生成：两请求同时打同一项目 → `created` + `skipped`，仅 1 行；**02:00 后每小时重复生成（I1）** |
| 7 权限、审计、outbox、事件、开关与回滚 | **基本通过（B1/B2 除外）** | 事件：`weekly.generated/regenerated/published/confirmed/objection/objection_resolved/locked/reopened` 均有落库；审计：`weekly_generate/publish/confirm/object/enforce/lock/reopen` 均有记录；回滚脚本：校验三键、导出五表+日报快照（2 条）、写三开关；重启后周报/部门汇总/runs 全部 404、我的日报 200；`PMS_P3_WEEKLY=1` 环境变量可覆盖文件开关恢复 200 |
| 8 回归：P2 154 / P3 99 | **可信（口径已澄清）** | 仓内 `npm test` 99=72+12+3+12（98 pass/1 skip），`p3a-test-output.txt` 一致；154 为系统测试独立用例数，不与 99 相加，说明成立；抽查 P2 接口（列表/看板/详情/任务/交付/动态/里程碑）均 200，无回归 |

---

## 5. 次要项

- **S1 非草稿 + 同输入返回 `skipped` 而非 409**：`server/weekly-report.js:1105-1114` 先判 `generationKey` 再判状态，实测对 `pending_confirm` 报表调用生成返回 `200 skipped`；契约 §4.5 写“非草稿且未显式强制 → 409”。建议把状态判断提前，或在文档改写“同输入 skipped 优先”。
- **S2 锁定后提异议错误码不一致**：`server/weekly-report.js:1456-1458` 先判 `status !== 'pending_confirm'`，锁定态返回 `WEEKLY_STATUS_CONFLICT`，而 patch/confirm/regenerate 返回 `WEEKLY_ALREADY_LOCKED`；实测同上。建议统一。
- **S3 部门日报 403 无 `code`**：`/api/daily-reports/department-summary` 与 `/export` 对普通成员 403 时 `code` 为 `undefined`（只有 departmentId 越权分支带 `DAILY_DEPT_FORBIDDEN`），错误信封不统一。
- **S4 开关每次调用同步读盘**：`server/p3-flags.js:28-54` 每次 `p3Flag()` 都 `readFileSync(p3-flags.json)`；列表/详情每请求调用多次。建议进程内缓存 + mtime 失效。
- **S5 `p3.backfill.at` 每次启动刷新**：`server/p3-migration.js:352` 无条件重写，计数虽稳定（0/0），但与“幂等”表述易混；建议仅首次写 `at`，或改名为 `lastCheckedAt`。
- **S6 备份旁残留 `.db-wal/.db-shm`**：`assertBackupUsable` 以只读方式打开备份库，产生 0 字节 wal 与 shm（实测每个 `pms-pre-p0-*.db` 旁各一对）。建议校验后删除临时伴生文件或改用 URI `immutable=1`。
- **S7 应报人口径风险**：`server/daily-department.js:203-235` 的 `assignees` 与 `taskNames` 未按“进行中项目”过滤（只有 `projectMembers` 分支过滤）。当前种子里所有责任人都另有活跃任务，未产生膨胀；若有人只剩已完成项目任务，会被算作应报人并计入缺报。
- **S8 周报列表 N+1**：`server/weekly-report.js:359-371` 每行 3 条查询（确认统计、未决异议、项目名），size≤100 时可接受；建议批量聚合。
- （附带）列表 `reportView` 直接返回叙事与 `statsSnapshot`，是 B1 泄露面的放大器；B1 修复后仍建议列表裁剪字段。

---

## 6. 修复清单（进 P3b 前）

1. **B1**：`scope` 白名单 + 未知回落 `mine`；`project` 必须带 `projectId`；列表行裁剪叙事/统计。
2. **B2**：日报详情加 `assertDepartmentAllowed(req, report.departmentId)`（或重写 `visibleDepartmentIds` 以 actor 部门为准）。
3. **I1**：调度去重键改按天，补“同日只跑一次”的断言（可用伪造时钟，测试里已有 Node 测试基础设施）。
4. **I2**：部门日报 CSV 加状态过滤。
5. 补 3 条负向用例：`scope` 白名单、跨部门日报详情 403、CSV 不含草稿——当前 `test/p3.test.mjs` 只覆盖了同部门 `scope=department` 与草稿列表过滤。

修完以上 4 项即可进 P3b；S1–S8 可随 P3 收口逐条清理。
