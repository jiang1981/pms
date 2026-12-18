# pms S1 终验报告

- 评审对象：`fix/whole-system-s0`，HEAD `b13a5ee`（父 `896999d`）
- 构建：`npm ci` → `npm run build` → `npm start`，实测 `http://localhost:3001`
- 角色：系统管理员（林一，可切部门）、部门负责人（罗川）
- 分辨率：1440×980、820×980、390×844
- 证据：`pms-review/s1-final-shots/`（截图 + 两家部门的指标 CSV）
- 未修改产品代码；演示账号密码与改密标记已复原，服务已停止。

---

## 0. 结论

**总体结论：需修复（仅剩 1 项重要问题）。**

项目、经营总览、项目热点、健康/负荷、部门报表与 CSV 已按所选部门过滤；旧书签参数全部保留；1440/820/390 无回归。唯一未通过的是**日报“应报人数”成员口径**：驾驶舱/CSV 的未交名单按团队/项目参与关系取人，含其他部门成员（工控软件室 9 人中含综合管理室林一），人员与报表按“本部门有项目的启用账号”取人（4 人）。

| 验收项 | 结果 | 级别 |
| --- | --- | --- |
| 工控软件室：泳道项目数 / 经营总览「共 N」/ 项目热点 / CSV | **完全一致**：3 / 2-of-3 / 仅本部门 3 个项目 / 2-of-3 | 通过 |
| 综合管理室：同上 | **完全一致**：1 / 1-of-1 / 客户 360 / 1-of-1 | 通过 |
| 本期结论 / 应报人数 / 日报 CSV | 结论与 CSV 一致（9），但与人员与报表“应报 4”矛盾 | **需修复** |
| `people?departmentId=1` 页头 | **通过**：工控软件室；应报 4 | 通过 |
| `health?departmentId=1` vs `=2` | **通过**：2 个项目 vs 1 个项目；矩阵、负荷、风险内容均不同 | 通过 |
| 三类旧书签（board / cockpit / department） | **通过**：query 全保留；`view/from/to/departmentId/includeSub` 均生效 | 通过 |
| CSV「统计部门」口径行 | **通过**：含下级=“工控软件室（含下级部门）”，不含下级=“工控软件室” | 通过 |
| 1440 / 820 / 390 | **通过**：四页签三档均可一屏放下，无横向溢出，无 console error | 通过 |

问题计数：**阻塞 0 / 重要 1 / 一般 3**。

---

## 1. 部门范围贯通（重点核对）

### 1.1 工控软件室（`departmentId=1`）

| 位置 | 实测值 |
| --- | --- |
| 页头 | 工控软件室 · 含下级部门 · 12/12—12/18 |
| 泳道 | 项目数 **3**（PM-2026-002/004/001），活跃 2，已完成 1 |
| 经营总览 | 在途 **2 / 共 3**，完成率 33%，项目平均进度 39% |
| 项目热点 | 仅 002 / 004 / 001，**没有**综合管理室的“客户 360° 视图升级” |
| 本期结论 | 优先处理 1 个严重 Issue、**9 人**今日未交日报 |
| 日报覆盖 | 今日 0/9 已提交；9 人名单含综合管理室林一、不含本部门沈悦（并非按人员所属部门取人） |
| 指标 CSV | 统计部门=工控软件室（含下级部门）；在途/全部=2/3；今日已交/应交=0/9 |
| 人员与报表 | 页头工控软件室；**应报人数 4**（有项目的启用账号），应报 40 人次 |
| 健康与负荷 | 项目 **2**（审批中心 2.0、合同管理 3.0），红 1/黄 1；无客户 360 |

证据：[dept1-portfolio-full.png](s1-final-shots/dept1-portfolio-full.png)、[metrics-dept1.csv](s1-final-shots/metrics-dept1.csv)、[people?departmentId=1](s1-final-shots/admin-operations_people_departmentId_1-1440.png)、[health?departmentId=1](s1-final-shots/admin-operations_health_departmentId_1-1440.png)。

### 1.2 综合管理室（`departmentId=2`）

| 位置 | 实测值 |
| --- | --- |
| 泳道 | 项目数 **1**（PM-2026-003） |
| 经营总览 | 在途 **1 / 共 1**，完成率 0%，项目热点为客户 360° 视图升级 |
| 本期结论 | **4 人**今日未交日报 |
| 日报覆盖 | 0/4；4 人名单含工控软件室周扬、顾行，不含本部门苏禾（并非按人员所属部门取人） |
| 指标 CSV | 统计部门=综合管理室（含下级部门）；在途/全部=1/1；日报 0/4 |
| 人员与报表 | **应报人数 1**（林一） |
| 健康与负荷 | 项目 **1**（客户 360），红 1 |

证据：[dept2-portfolio-full.png](s1-final-shots/dept2-portfolio-full.png)、[metrics-dept2.csv](s1-final-shots/metrics-dept2.csv)；人员与报表的“应报 1”来自同页按部门切换后的实测（见附录 B 复现）。

### 1.3 上轮两个具体问题：已消除

| 上轮问题 | 本轮实测 |
| --- | --- |
| 泳道 3 vs 经营总览 4 | **3 vs 2/3（共 3）**，一致 |
| 项目热点混入别部门项目 | 工控软件室不再出现客户 360；综合管理室只出现客户 360 |
| 本期结论 10 人（全部门） | 工控软件室 9 人、综合管理室 4 人，已按部门项目范围；但名单仍混入跨部门项目参与人 |
| CSV 无部门口径 | 新增“统计部门”行，并随 `includeSub` 显示“（含下级部门）” |

### 1.4 指标 CSV 细节

- 文件名：`经营指标-工控软件室-2026-12-18.csv` / `经营指标-综合管理室-2026-12-18.csv`。
- 行数：**24 行 = 1 行表头 + 统计部门 + 统计范围 + 21 项指标**。
- `includeSub=0` 时，页头与 CSV 的“统计部门”均变为“工控软件室”（不带“含下级部门”），实测通过（[metrics-dept1-nosub.csv](s1-final-shots/metrics-dept1-nosub.csv)）。

---

## 2. 人员与报表 / 健康与负荷

### 2.1 人员与报表：部门切换生效

- `?departmentId=1`：页头“工控软件室全员日报与周报只读视图”，应报 4。
- `?departmentId=2`：页头“综合管理室全员日报与周报只读视图”，应报 1。
- 从项目组合页签点击进入时，`departmentId` 保留，内容不再回落到登录人默认部门（上轮问题已修复）。

### 2.2 健康与负荷：部门切换生效

| 项目 | 工控软件室 | 综合管理室 |
| --- | --- | --- |
| 项目数 | 2（含暂停/收尾 0） | 1 |
| 红/黄/绿 | 1 / 1 / 0 | 1 / 0 / 0 |
| 矩阵项目 | 审批中心 2.0、合同管理 3.0 | 客户 360° 视图升级 |
| 资源负荷/工时投向 | 周扬、沈悦、林一 | 林一、顾行、邵宁 |

两页内容确实不同，部门筛选已进入健康矩阵、负荷、工时投向与变更风险接口。

---

## 3. 旧路由 query 透传（三个书签）

| 旧书签 | 最终 URL | 数据结果 |
| --- | --- | --- |
| `/board?departmentId=1&includeSub=0` | `/operations/portfolio?departmentId=1&includeSub=0` | 工控软件室，3 个项目 |
| `/team/cockpit?departmentId=1&includeSub=0` | `/operations/portfolio?departmentId=1&includeSub=0` | 工控软件室，2/3 |
| `/team/health?departmentId=2` | `/operations/health?departmentId=2` | 综合管理室，1 个项目 |
| `/reports/department?view=weekly&departmentId=1&includeSub=0` | `/operations/people?view=weekly&departmentId=1&includeSub=0` | 工控软件室，部门周报视图 |
| `/reports/department?view=daily&from=2026-12-01&to=2026-12-05&departmentId=1` | 原样保留 `view/from/to/departmentId` | 日期参数不再丢失（上轮残留已修） |

三类旧书签（board / cockpit / department）均无 404、无参数丢失、无默认部门回落。

---

## 4. 响应式与回归

| 区域 | 1440 | 820 | 390 |
| --- | --- | --- | --- |
| 四页签 | 单行 | 单行 | 单行，四项完整可点 |
| 本期结论 + 导出指标 | 页首卡片 | 页首卡片，按钮右对齐 | 卡片纵排，按钮独立一行 |
| 项目组合筛选 | 两行 | 四行 | 约 300px 高，指标下滚 |
| 经营面板 | 两列 | 两列压缩 | 单列堆叠，图表可读 |
| 人员与报表 | 双层页签单行 | 单行 | 两行，可用 |
| 菜单管理 | 全列 | 全列，名称单行 | 名称单行；路径列需横向滚动 |
| 横向溢出 | 无 | 无 | 无 |

- 三档均无 console error、无白屏。
- 390 下“工控软件室”页头、本期结论、应报 4 人、健康矩阵均正常显示（[390 项目组合](s1-final-shots/admin-operations_portfolio_departmentId_1-390.png)、[390 人员与报表](s1-final-shots/admin-operations_people_departmentId_1-390.png)、[390 健康](s1-final-shots/admin-operations_health_departmentId_1-390.png)）。
- 菜单管理 820/390 名称不再逐字换行，未回归；390 路径列裁切属既有窄屏表格行为。

---

## 5. 问题分级

### 5.1 阻塞（0）

无。

### 5.2 重要（1）

**I-01 日报“应报人数”与驾驶舱/CSV 的“未交人数”不是同一口径，同页互相矛盾**

| 部门 | 人员与报表“应报人数” | 驾驶舱/本期结论/CSV“未交日报” |
| --- | --- | --- |
| 工控软件室 | **4**（本部门有项目的启用账号：陈晨、周扬、沈悦、顾行） | **9**（名单含综合管理室林一，不含沈悦） |
| 综合管理室 | **1**（林一） | **4**（名单含工控软件室周扬、顾行，不含苏禾） |

- 两组数字都做了部门过滤（跨部门全量问题已修），但成员集合不同：人员与报表按“本部门有项目账号”，驾驶舱按团队/项目参与关系取人，会把其他部门的参与者带进来。本期结论直接写“9 人今日未交日报”，而人员与报表只要求 4 人提交，管理者无法判断到底该催几个人；综合管理室名单里甚至有 2 名工控软件室成员。
- 证据：[dept1-portfolio-full.png](s1-final-shots/dept1-portfolio-full.png)（结论 9 人）、[people?departmentId=1](s1-final-shots/admin-operations_people_departmentId_1-1440.png)（应报 4）、[metrics-dept1.csv](s1-final-shots/metrics-dept1.csv)（`今日已交 / 应交日报,0/9`）。
- 建议：统一一个 `dailyScope`。若日报要求“项目参与人提交”，人员与报表应展示同一批人（并注明部门）；若要求“本部门有项目账号提交”，驾驶舱、结论、CSV 全部改用该集合。

### 5.3 一般（3）

| ID | 问题 | 建议 |
| --- | --- | --- |
| G-01 | 健康与负荷“项目 2”与项目组合“项目数 3”不一致，页面只写“含暂停/收尾 0”，未说明不含已完成 | 副标题补“不含已完成”，或与泳道口径对齐 |
| G-02 | 资源负荷/工时投向按“项目参与”统计，未标注部门归属，跨部门参与者会同时出现在两个部门（工控软件室出现综合管理室林一；综合管理室出现工控软件室顾行） | 卡片标注“按项目参与统计”，或增加人员所属部门列 |
| G-03 | 同页近似指标数值不同：看板“活跃 Issue 3” vs 面板“未关闭 5”；“平均确认进度 2%” vs “项目平均进度 39%” | 加口径 tooltip，或统一命名（活跃/未关闭、确认进度/综合进度） |

---

## 6. 验收结论与建议

**可交付的部分**：项目组合泳道、经营总览“共 N 个”、项目热点、健康矩阵、资源负荷、工时投向、部门报表与 21 项指标 CSV 均已按所选部门过滤；CSV 有统计部门/统计范围口径行；`includeSub` 生效；三类旧书签 query 全保留；1440/820/390 无回归。

**唯一需要修复**：I-01 的日报应报口径不一致。修完后即可交付，不需要再动 IA。

**建议验收用例（补一条自动化）**：对每个部门，`人员与报表.应报人数 === 经营总览.应交日报 === CSV.今日已交/应交的分母 === 本期结论.未交人数`。

---

## 附录 A 证据

| 主题 | 文件 |
| --- | --- |
| 工控软件室整页 | `s1-final-shots/dept1-portfolio-full.png` |
| 综合管理室整页 | `s1-final-shots/dept2-portfolio-full.png` |
| 指标 CSV（含下级） | `s1-final-shots/metrics-dept1.csv`、`metrics-dept2.csv` |
| 指标 CSV（不含下级） | `s1-final-shots/metrics-dept1-nosub.csv` |
| 人员与报表 | `s1-final-shots/admin-operations_people_departmentId_1-1440.png` |
| 健康与负荷 | `s1-final-shots/admin-operations_health_departmentId_1-1440.png`、`..._2-1440.png` |
| 响应式 | `s1-final-shots/admin-operations_portfolio_departmentId_1-820.png`、`-390.png` |
| 菜单管理 | `s1-final-shots/admin-system_menus-1440.png`、`-820.png`、`-390.png` |

## 附录 B 复现

```bash
npm ci
npm run build
npm start          # http://localhost:3001
```

- 分支：`fix/whole-system-s0` @ `b13a5ee`（父 `896999d`）
- 关键复现：
  1. `/operations/portfolio?departmentId=1`：泳道 3、经营总览 2/3、CSV 统计部门=工控软件室（含下级部门）
  2. `/operations/people?departmentId=1`：页头工控软件室、应报 4
  3. `/operations/health?departmentId=1` 与 `=2`：2 个项目 vs 1 个项目
  4. `/board?departmentId=1&includeSub=0`、`/team/cockpit?...`、`/reports/department?view=weekly&departmentId=1&includeSub=0`：query 全保留
  5. `经营指标 CSV`：0/9 与人员与报表 4 人对比 → I-01
