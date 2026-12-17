# PMS P3a 复审（第三轮：B1 残留 + 启动去重）

> 复审日期：2026-12-17　补丁：`current-changes-p3a.patch`（基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`，13 文件）
> SHA-256 实测 `5abd47093a774428c773c23c61ec08612c22c5ba4f4563d27852672ba2fe8dc7`，与说明一致；`git apply` 13/13 落地。
> 结论：**可进 P3b**。`scope=project` 缺参已按 400 拒绝、各角色列表不再泄露；启动补跑与首个心跳共用去重键，`attempts` 稳定为 1。
> 只读复验，未改代码；脚本 `/tmp/review/r2.mjs`、`r2b.mjs`，数据 `/tmp/review/p3data/r2`。

---

## 1. 复验结论

| 项 | 结论 | 证据摘要 |
| --- | --- | --- |
| `scope=project` 无 `projectId` → 400 `WEEKLY_PROJECT_REQUIRED` | **通过** | `weekly-report.js:315-325` 新增缺参判定；两种角色实测 400 |
| 各角色列表不再泄露 | **通过** | 6 种 scope × 3 种角色的矩阵无越权；授权路径仍正常 |
| 启动补跑与首心跳去重 | **通过** | `weekly-scheduler.js:100-110` 补跑走 `dueOnce`；02:01/03:01/04:01 `attempts` 恒为 1 |
| 回归 | **通过** | `npm test` **102 / 101 pass / 1 skip / 0 fail**（31.6s） |
| B2 / I2（顺带复核，未回退） | **通过** | 跨部门日报 403、本部门负责人 200；CSV 含 submitted、不含草稿 |

---

## 2. B1 残留修复

**实现**：`server/weekly-report.js:315-325`
```js
if (scope === 'project' && (params.projectId === undefined || params.projectId === null || String(params.projectId).trim() === '')) {
  throw httpError(400, 'scope=project 需指定 projectId', { code: 'WEEKLY_PROJECT_REQUIRED', field: 'projectId' });
}
```

**动态矩阵**（数据：项目 3=综合管理室草稿、项目 4=工控软件室待确认、项目 5；部门 1 工控软件室 / 部门 2 综合管理室）

```text
邵宁（综合管理室负责人，dataScope=department）
  all -> 400 WEEKLY_SCOPE_INVALID | bogus -> 400 WEEKLY_SCOPE_INVALID
  project -> 400 WEEKLY_PROJECT_REQUIRED            ← 本轮修复
  project&projectId=4 -> 404（不可见项目，不泄露存在性）
  department -> 200 total=0 | 空 -> 200 total=0（回落 mine）

岑野（tester，dataScope=project）
  all/bogus -> 400 | project -> 400 WEEKLY_PROJECT_REQUIRED
  project&projectId=4 -> 404 | department -> 403（无 weekly:viewDept）| 空 -> 200 total=0

周扬（工控软件室成员，dataScope=project）
  project -> 400 WEEKLY_PROJECT_REQUIRED
  project&projectId=4 -> 200 total=1 [4]     ← 授权路径未受影响
  department&projectId=4 -> 403

陈晨（项目 4 负责人）
  mine -> 200 total=1；详情 200，summary/statsSnapshot 仍完整返回
```
列表字段裁剪保持上一轮状态（列表无 `summary/nextPlan/risksNarrative/statsSnapshot`，详情有），未出现回退。

---

## 3. 启动补跑去重

**实现**：`server/weekly-scheduler.js:100-110` 启动补跑由无条件 `startupCatchup(new Date())` 改为 `if (dueOnce('generate', shanghaiClock(now), '02:00', now)) startupCatchup(now)`，与首个心跳共用按上海自然日的去重键。

**实测**（伪造时钟 02:01 启动、`PMS_WEEKLY_SCAN_MS=5000`、新项目 `R2-SCHED`）

```text
02:01  2026-W50/success/1
03:01  2026-W50/success/1
04:01  2026-W50/success/1
```
上一轮 02:01 即为 `attempts=2`（启动补跑 + 首心跳各一次），本轮为 1，且跨小时不再重复，两处问题同时消除。

---

## 4. 回归与遗留

- `npm test`：**102 tests / 101 pass / 1 skip / 0 fail**，与刷新后的 `p3a-test-output.txt` 一致；`P3-N1/N2/N3` 通过。
- 顺带复核：B2（`index.js:9124`）跨部门 403 `DEPARTMENT_FORBIDDEN`、本部门负责人 200；I2（`daily-department.js:315`）导出含 submitted、不含草稿。
- 首轮列出的 8 条次要项（skipped 与 409 语义、锁定后异议错误码、403 缺 code、开关读盘、`p3.backfill.at` 抖动、备份 wal/shm 残留、应报人口径、列表 N+1）均不阻塞，维持原判，可随 P3 收口清理。

---

## 5. 结论

**可进 P3b**。B1（含残留）、B2、I1、I2 四条已全部闭环并有负向用例覆盖；无新增回归。
