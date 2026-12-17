# PMS P4a 复审（第二轮：I1 里程碑基准日 / I2 部门点检锚点）

> 复审日期：2026-12-17　补丁：`pms-p3-p4-full.patch`（基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`，54 文件，SHA-256 `a151d9df97eaef80c30c13a33a83d7cbc84c656b90df48388c1dd3ee4a45447c` 实测一致）；P4b 增量 `pms-p4b.patch` 15 文件，SHA-256 `b461c7f8d4e01f54dcba2d79d2665f6e4c24ddc94a722173ab5037f5b2b03ae6` 实测一致。
> 应用：干净 `ccc5519` 树上 `git apply` **54/54** 落地。
> 结论：**可进 P4b**。I1、I2 均按预期修复并有动态证据；计数同源与 P3 回归未受影响。

---

## 1. 复验结论

| 项 | 结论 | 证据摘要 |
| --- | --- | --- |
| I1 从未点检的旧里程碑 | **已修复** | 旧里程碑 `dueAt=2026-11-15`（创建 2026-11-01 +14）、overdue 32 天；创建 3 天的未点检里程碑不出现 |
| I2 锚点前不生成未来周期 | **已修复** | 锚点 2027-01-04 时罗川 `dept_checkin count=0 / status=ok`；锚点前移到 2026-12-07 后出现 1 条，`due=2026-12-23` |
| 计数同源 | **未受影响** | workbench / counts / list 三处 `counts` 完全相等；`total=20=q1+q2+q3+q4=Σ bySource` |
| P3 回归 | **未受影响** | `npm test` **119 / 118 pass / 1 skip / 0 fail**；周报/日报/部门看板接口 200 |

---

## 2. I1 里程碑基准日

**实现**（`server/workbench-adapters.js:375-383`）：`baseDate = lastCheckDate ? … : (planStartDate || createdAt)`，`checkinDue = baseDate + 14`。

**动态证据**（项目 4，`in_progress`，负责人陈晨；今天 2026-12-17）
```text
milestone:1  “旧里程碑-从未点检”  创建 2026-11-01，无点检
  -> 出现  due=2026-11-15  overdue=32   （= 创建日 +14，符合预期）

milestone:2  “新里程碑-未满14天”  创建 2026-12-14，无点检
  -> 不出现（due=2026-12-28 > 今天+3）

milestone:3  “已点检里程碑”      最近点检 2026-12-05
  -> 出现  due=2026-12-19  overdue=0
```
修复前 `milestone:1` 这类历史里程碑永不出现的问题已消除；新建未满 14 天不打扰的预期保持不变。

---

## 3. I2 部门点检锚点

**实现**（`server/workbench-adapters.js:417-419`）：`const period = checkinPeriodAt(ctx.today); if (!period.active) return { status:'ok', items: [] };`

**动态证据**（罗川，部门 1 负责人）
```text
managementCheckinAnchorDate = 2027-01-04（未来）
  checkinPeriodAt('2026-12-17').active = false
  sources.dept_checkin -> count 0, status ok；待办中无 dept_checkin 项

把锚点前移为 2026-12-07 并重启
  -> count 1，key = dept_checkin:1:4:2026-12-07，due = 2026-12-23（周期末 12-20 + 宽限 3 天）
```
未来周期不再生成幻影待办；锚点进入过去后按「当前周期缺记录」正常出现。

---

## 4. 计数与回归

```text
workbench.counts === /api/work-items/counts      true
/api/work-items?state=active  total 20  == counts.total 20
q1+q2+q3+q4 = 20   Σ bySource = 20

npm test: # tests 119  # pass 118  # fail 0  # skipped 1  (41.7s)
P3 接口抽查：weekly-reports 200 / daily-reports 200 / board/departments/1 200
```

P4a 首轮列出的次要项保持原状（历史 403 无 `code`、周报副标题 `periodName`、`restore` 的 dept_checkin 映射、预警合并不加分、保留清理、管理者视图容量），均不阻塞；I1/I2 修复未引入新问题。

---

## 5. 结论

**可进 P4b**。两项重要修复均有代码位置与动态证据，计数不变量与 P3 回归保持，无新增阻塞或回退。
