# PMS P3a 复审（第二轮：B1 / B2 / I1 / I2 定向复验）

> 复审日期：2026-12-17　补丁：`current-changes-p3a.patch`（基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`，13 文件，198,108 字节）
> SHA-256 实测 `ce008860e702ff522ccd4c8e6d2ad1ea25cd98b65f1f257be205303074da1d52`，与说明一致；`git apply` 13/13 落地。
> 结论：**仍需修复**。B1 只修了 `all/bogus` 与 `department` 两个入口，**`scope=project` 不带 `projectId` 时仍返回全部周报**（含他部门草稿）；B2、I2 已修复；I1 已修复（附 1 条启动双跑次要项）。
> 只读复验，未改代码；脚本与数据在 `/tmp/review/r2*.mjs`、`/tmp/review/p3data/r2`。

---

## 1. 复核结论

| 编号 | 结论 | 一句话 |
| --- | --- | --- |
| B1 周报列表越权 | **未修完（阻塞残留）** | `scope=all/bogus` 已 400，`department` 已按项目范围过滤，`projectId` 有可见性校验；但 `scope=project` 缺 `projectId` 时仍无任何范围条件 |
| B2 日报详情跨部门 | **已修复** | 跨部门 403 `DEPARTMENT_FORBIDDEN`，本部门负责人 200 |
| I1 调度每小时重跑 | **已修复** | 去重键改为上海自然日；03:01、04:01 不再产生新的整批 run |
| I2 部门 CSV 含草稿 | **已修复** | 导出只含 submitted/reviewed/locked |
| 3 条负向用例 | **通过，但覆盖有缺口** | `P3-N1/N2/N3` 全部通过；`P3-N1` 未覆盖“`scope=project` 不带 `projectId`”这一分支 |
| 回归 | **通过** | `npm test` **102 / 101 pass / 1 skip / 0 fail**（32.0s），与刷新后的 `p3a-test-output.txt` 一致 |

---

## 2. B1（阻塞残留）

**位置**：`server/weekly-report.js:308-344`
- L311-313：白名单已生效（`mine/project/department`，其余 400 `WEEKLY_SCOPE_INVALID`）。
- L318-323：只有传了 `projectId` 才追加 `r.projectId = ?` 并做 `isProjectVisibleTo`。
- L336-344：只有 `scope === 'department'` 与 `'mine'` 有范围条件；**`scope === 'project'` 且无 `projectId` 时落到“无范围条件”**，等价于全量。

**动态证据**（同一份数据：项目 3 属综合管理室草稿、项目 4 属工控软件室待确认、项目 5）

```text
邵宁（综合管理室负责人，dataScope=department）
  ?scope=all                    -> 400 WEEKLY_SCOPE_INVALID      ✅
  ?scope=bogus                  -> 400 WEEKLY_SCOPE_INVALID      ✅
  ?scope=department             -> 200 total=0                   ✅
  ?scope=project                -> 200 total=2 [3/draft, 4/pending_confirm]   ❌ 跨部门
  ?scope=project&projectId=4    -> 404                            ✅（不可见项目）

岑野（tester，dataScope=project）
  ?scope=all / bogus            -> 400                            ✅
  ?scope=department             -> 403（无 weekly:viewDept）      ✅
  ?scope=project                -> 200 total=2 [3/draft, 4/pending_confirm]   ❌ 跨部门

周扬（工控软件室成员，dataScope=project）
  ?scope=project                -> 200 total=3 [5, 3, 4]          ❌ 跨项目、跨部门
  ?scope=project&projectId=4    -> 200 total=1 [4]                ✅
  ?scope=department&projectId=4 -> 403                            ✅
```
列表裁剪已生效（返回键无 `summary/nextPlan/risksNarrative/statsSnapshot`，详情仍返回完整叙事），所以本轮泄露面是“项目名 + 周期 + 状态 + 确认进度 + 草稿存在性”，不再是正文；但越权面与首轮同级（任意账号、任意部门），仍属阻塞。

**修复建议**（一行判定 + 一条用例）：
```js
if (scope === 'project' && !params.projectId) {
  throw httpError(400, 'scope=project 需要 projectId', { code: 'WEEKLY_PROJECT_REQUIRED', field: 'projectId' });
}
```
或把该分支视同 `mine`；同时在 `P3-N1` 补 `?scope=project`（无 projectId）应为 400/空集的断言，避免以后再次回退。

---

## 3. B2（已修复）

- `server/index.js:9120-9126`：`deptReadable` 内新增 `assertDepartmentAllowed(req, report.departmentId)`。
- 实测（同一份“工控软件室/周扬/已提交”日报）：

```text
邵宁（综合管理室负责人）  GET /api/daily-reports/:id -> 403 DEPARTMENT_FORBIDDEN（无 report 正文）
罗川（工控软件室负责人）  GET /api/daily-reports/:id -> 200，返回正文
陈晨（工控软件室普通成员）GET /api/daily-reports/:id -> 403
岑野（tester）            GET /api/daily-reports/:id -> 403
```
跨部门读阻断、本部门负责人只读放行、普通成员仍不可读，符合契约 D2/§3.3。

---

## 4. I1（已修复，附 1 条次要）

- `server/weekly-scheduler.js:24-30`：`dueOnce(key, clock, target, now)` 的键改为 `${key}:${shanghaiDateStr(now)}`（上海自然日），5 个调用点均传入 `now`。
- 伪造时钟实测（新项目 `R2-SCHED`，02:01 启动，`PMS_WEEKLY_SCAN_MS=5000`）：

```text
02:01  2026-W50/skipped/2   （启动补跑 + 首个心跳各一次，同一时刻）
03:01  2026-W50/skipped/2   （无新增）
04:01  2026-W50/skipped/2   （无新增）
weeklyReportRuns.startedAt = 2026-12-16T18:01:00Z（02:01+08）
```
按小时重复生成已消失。

**次要（新发现）**：`startWeeklyScheduler` 的启动补跑（`server/weekly-scheduler.js:101-105`）不经过 `dueOnce`，02:00–12:00 启动时首次心跳会再跑一遍，`attempts` 直接到 2（幂等、无重复通知，但每次启动多一轮全量采集）。建议补跑成功后写 `lastFired['generate']`，或让补跑也走 `dueOnce`。

---

## 5. I2（已修复）

- `server/daily-department.js:303-318`：导出 SQL 增加 `AND r.status IN ('submitted','reviewed','locked')`，与部门列表、汇总同口径。
- 实测：插入 `谭静/2026-12-16/draft` 后

```text
罗川 GET /api/daily-reports/export?from=2026-12-14&to=2026-12-17
  -> 200，含“周扬（submitted）”，不含“谭静”，不含 ",draft,"
```

---

## 6. 新增用例核查

| 用例 | 结果 | 覆盖点 | 缺口 |
| --- | --- | --- | --- |
| `P3-N1` 周报列表 scope 白名单 | 通过 | `all/bogus → 400`、空值回落 200、跨部门 `department` 不含工控软件室项目 | **未覆盖 `scope=project`（无 projectId）**，正是本轮残留 |
| `P3-N2` 跨部门日报详情 | 通过 | 403 且不返回正文 | 无 |
| `P3-N3` 部门 CSV 不含草稿 | 通过 | 含 submitted、不含草稿日期与 `,draft,` | 无 |
| 全量 | 通过 | `npm test` 102 / 101 pass / 1 skip / 0 fail | — |

---

## 7. 结论

**仍需修复**：补 `scope=project` 缺 `projectId` 的拒绝分支（1 行）+ `P3-N1` 补一条断言，其余三条已复验通过。修完即可进 P3b；启动补跑与首个心跳重复执行可随 P3 收口清理。
