# P1.5 系统测试报告（第二轮 · 修复回归）

- 日期：2026-12-17
- 基线提交：`ccc5519`
- 被测补丁：`pms-p3-p15-full.patch`（105 文件，SHA-256 `7f0ec402…6c6a33`）+ 增量 `pms-p15.patch`（32 文件，SHA-256 `47a63d08…c39051`）
- 校验结果：两个 SHA-256 与要求一致；文件数 105 / 32 一致；增量 32 文件全部包含于全量补丁（`comm -13` 无差异）
- 工作树：`/workspace/pms-28ibeemc/p15-r2`（分支 `p15-r2`，基线 ccc5519 + 全量补丁，未改产品代码）
- 运行环境：Linux / Node v22.23.4 / 无 Docker；服务 `PORT=3311`（P1.5 主数据）、`PORT=3313`（干净回归数据 `data-p15r2-reg`）
- 单元基线：`npm test` **167 条 / 166 pass / 1 skip / 0 fail**（与修复方口径一致）

## 结论

**P1.5 可交付。**

上一轮 5 条失败项全部复测通过；状态机、自证拦截、证据边界、SLA、通知死信、计数口径、P5/P4/P3/P2 关键回归均通过；迁移幂等、开关关闭、回滚与离线补发脚本通过。无新增 P1.5 缺陷，无阻塞项。仅存 1 条与 P1.5 无关的既有错误码命名差异（SY-09，见 §7）。

## 用例统计

| 套件 | 用例 | PASS | FAIL | BLOCKED |
|---|---|---:|---:|---:|
| `suite.mjs` P0/P1 初始化基线 | 45 | 44 | 0 | 0 |
| `p15-api` P1.5 接口（状态机/验证/证据/SLA/通知/口径/配置） | 71 | 71 | 0 | 0 |
| `p15-unit` SLA 纯函数 | 12 | 12 | 0 | 0 |
| `p15-flags-mig` 迁移/开关/回滚/离线补发 | 11 | 11 | 0 | 0 |
| `p3-api` 日报/周报回归 | 24 | 24 | 0 | 0 |
| `p4-api` 工作台回归（干净库） | 30 | 30 | 0 | 0 |
| `p4-unit` 评分纯函数 | 4 | 4 | 0 | 0 |
| `p5-api` 上位机发布/设备/灰度回归（干净库） | 49 | 49 | 0 | 0 |
| `p5-100dev` 100 台伪设备 | 8 | 8 | 0 | 0 |
| `p2-board` 部门看板回归 | 6 | 6 | 0 | 0 |
| `p2-sm-extra` 项目状态机补充 | 3 | 3 | 0 | 0 |
| **脚本用例合计** | **263** | **262** | **0** | **0** |
| 浏览器抽查（周报结转跳转、Issue 验证按钮/只读） | 2 | 2 | 0 | 0 |

- 唯一非 PASS 为 `SY-09`：期望 409 `SELF_OPERATION_FORBIDDEN`，实现返回 409 `USER_SELF_OPERATION`，上一轮已记录，与 P1.5 无关，不计缺陷。
- `npm test` 167 条单独统计：166 pass / 1 skip（`P2 里程碑与验收契约落地后补齐`）。

## 一、5 条重点复测（全部通过）

### 1. 部门负责人 close → 403

| 项 | 内容 |
|---|---|
| 用例 | CT-07（API）+ 浏览器权限抽查 |
| 步骤 | 陈晨建 Issue → 顾行 start/resolve → 团队管理「罗川」GET 详情、POST verify、POST close |
| 预期 | 查看 200；verify、close 均 403 |
| 实测 | `查看=200; verify=403 ISSUE_FORBIDDEN; close=403 ISSUE_FORBIDDEN` |
| 根因确认 | `rbac.js` 移除 teamManager 的 `issue:update/verify/close/reopen`；`p15-migration.js` 新增 `revokePermission()`，对**既有库**同样回收，重启后不回弹（MG-06 幂等比对含 `systemRoles.permissions`） |
| UI 证据 | 罗川登录 `/issues/155`：详情正常展示，右上角无「验证通过」「重新打开」「关闭」任何操作按钮 |

### 2. 非验证人 verify → 403；负责人=验证人 → 409

| 项 | 内容 |
|---|---|
| 用例 | SV-09 / SV-05 / SV-07 / SV-08 |
| 步骤 | SV-09：非验证人（无 verify 权限、非提出人/测试负责人）对 resolved 执行 verify；SV-05：项目 test_lead 与负责人同一人时该人 verify |
| 预期 | SV-09 → 403 `ISSUE_FORBIDDEN`；SV-05 → 409 `ISSUE_SELF_VERIFY` |
| 实测 | `SV-09 403 ISSUE_FORBIDDEN`；`SV-05 409 ISSUE_SELF_VERIFY status=resolved`（状态未被改动） |
| 代码确认 | `canAct` 中 verify 分支：仅当 `verifier === owner` 返回 409 `ISSUE_SELF_VERIFY`，其余无权限统一 403 `ISSUE_FORBIDDEN`；`defaultVerifier` 回退链全程排除负责人，无可用验证人时创建返回 400 `ISSUE_NO_VERIFIER`（SV-02） |
| UI 证据 | 谭静（验证人）登录 `/issues/155` 可见「验证通过」；罗川不可见 |

### 3. 证据 20MB → 201；20MB+1 → 413

| 项 | 内容 |
|---|---|
| 用例 | EV-14 / EV-15 / EV-07 |
| 步骤 | 默认配置 `issueEvidenceMaxBytes=20971520`，分别上传 20971520B、20971521B 日志；另以 1KB 上限复测 2KB 与总量超限 |
| 预期 | 20MB → 201；20MB+1 → 413 `ISSUE_EVIDENCE_TOO_LARGE` |
| 实测 | `EV-14 201 sizeBytes=20971520`；`EV-15 413 ISSUE_EVIDENCE_TOO_LARGE`；`EV-07 单条=413 ISSUE_EVIDENCE_TOO_LARGE; 首条=201; 超总量=400 ISSUE_EVIDENCE_TOTAL` |
| 代码确认 | 新增独立 `express.json({limit:'64mb'})`，仅作用于 `POST /api/issues/:id/evidences`，先于全局 16MB 解析器注册；业务层 `buffer.length > maxBytes` 改为 413 |
| 备注 | 上传 20MB 也验证了 base64 膨胀（约 27MB 请求体）不再被全局 16MB 拦截 |

### 4. 周报 carryover link 非空且可跳转

| 项 | 内容 |
|---|---|
| 用例 | CT-08（API）+ 浏览器端到端 |
| 步骤 | 生成 2026-W50 周报 → 读取 issues 段 `status=carryover` 条目 → 按 `link.type/link.id` 直达实体 → 浏览器点「查看来源」 |
| 预期 | link 非空（project 或 issue）且目标可打开 |
| 实测 | `link={"type":"project","id":"37","label":"结转：活跃 31 · 待验证 6"}; 跳转=/api/projects/37 -> 200` |
| UI 证据 | `/reports/weekly/12` 详情页可见「结转：活跃 4 · 待验证 0」及「查看来源」链接；点击后 URL 变为 `/projects/4`，正确渲染项目「审批中心消息聚合 2.0」 |
| 代码确认 | `weekly-report.js` 结转条目取 `carryActive/pendingVerify` 首条，优先 `linkType=project`，否则回退 `issue`，均带非空 `linkId`；详情接口输出 `link:{type,id,label}` |

### 5. P1.5 配置可写 + 24×7 切换生效

| 项 | 内容 |
|---|---|
| 用例 | CFG-01~CFG-05 |
| 步骤 | 管理员 `PUT /api/config` 批量写 6 个 `issueSla*/issueEvidence*` 键 → `GET /api/config` 回读 → 校验 `workAuditLogs` → 分别用 `24x7`/`workday` 创建 P0（响应 240 分钟）比对 `responseDueAt` → 恢复默认 |
| 预期 | 写入 200、回读一致、审计落库；24×7 截止≈240 分钟，workday 明显更长 |
| 实测 | `CFG-01 PUT=200; 回读一致=true; 审计=62`；`CFG-04 24x7=240m; workday=1140m`；`CFG-05` 恢复 30/4320/80/3/10/0 成功；越权写 403、未知键 400 |
| 代码确认 | `work-progress.js` 的 `DEFAULT_CONFIG` 补齐 19 个 P1.5 键（原缺失导致 `updateConfig` 抛「未知配置项：…」400） |

## 二、状态机与自证拦截抽查（通过）

| 用例 | 场景 | 结果 |
|---|---|---|
| SM-01 | open→in_progress→resolved→verified→closed→reopened 六态 | 每步 200，`reopenCount=1`，事件 10 条 |
| SM-02 | 事件/审计/动态四类落库 | 审计 5 条；`issue.created/started/resolved/verified/closed/reopened` 齐全 |
| SM-03 | 非法迁移（open→verify、resolved→start、resolved→close） | 均 409 `ISSUE_STATUS_CONFLICT` |
| SM-04 | `expectedStatus` 不一致 | 409 `ISSUE_STATUS_CONFLICT` |
| SM-05 | 幂等 | 重复 verify 返回 200 且 `applied=false`，事件数 6→6；非法重复动作 409 |
| SM-06 | 缺原因/非法动作 | resolve/close/reopen 缺原因 400，非法 action 400 `ISSUE_ACTION_INVALID` |
| SM-08 | 关单后再 open | 409 |
| SM-09 | 重开 30 天窗口 | 超窗提出人 403 `ISSUE_FORBIDDEN`，管理员 200 |
| SV-03/04 | 默认验证人 test_lead → 提出人 | 分别为吴畏 / 陈晨 |
| SV-06 | 转派验证人 | 200，事件 1→2 |
| MG-09 | `PMS_P15_ISSUE=0` 旧 PATCH 映射 | 创建 201；transition 404 `ISSUE_FEATURE_DISABLED`；旧 PATCH 200 且最终 `closed` |

## 三、SLA 抽查（通过）

- 纯函数 12/12：UN-01 周五 17:30+60m→周一 09:30；UN-02 P0 4h 跨日→周五 12:00；UN-03 24×7 自然时钟 240m；UN-04 周六起点顺延；UN-05 法定节假日跳过；UN-06 周末业务分钟=0（24×7=3780）；UN-07 85%→at_risk、70%→ok；UN-08 逾期口径；UN-10 暂停；UN-11/12 工作日 18:00 收口。
- 接口：SL-01~04 四档 SLA 值正确（P0 30/240、P1 120/1440、P2 480/4320、P3 1440/3780）；SL-05 80% 预警落库 `at_risk` 并通知负责人+验证人（通知 2 条）；SL-06 二次扫描不重复提醒；SL-07 逾期 `breached` 通知 3 人；SL-09/10/11 升级部门/管理员、P0 逾期立即升级；SL-12 重开不计响应 SLA；SL-13 无日历配置时按墙钟；SL-14 自动关闭关闭时 `not_applicable`。
- 配置联动：SL-16 与 CT-01 计数含 `slaStatus/breached`。

## 四、通知与死信（通过）

- NT-01 站内通知收件人正确（负责人/提出人/验证人）。
- NT-02 IM webhook 命中 `outbox=sent`；NT-03 签名头 `sha256=…` 校验通过。
- NT-04/NT-05 失败重试 1/5/15 分钟，第 3 次 `dead`，写死信事件 1 条（`第2次=failed/2; 第3次=dead/3`）。
- NT-07 手动重试接口 200 且仍失败；NT-09 关闭 IM 后站内仍落库。
- NT-08 邮件模板 9 条全部 `enabled=0`、`ready=false`（待接入，符合口径）。

## 五、口径一致性（通过）

| 口径 | 看板 | 下钻 | 项目卡 | DB | 结果 |
|---|---|---|---|---|---|
| active | 29 | 29 | 29 | 29 | 一致 |
| pendingVerify | 5 | 5 | 5 | 5 | 一致 |
| verified | 4 | 4 | 4 | 4 | 一致 |
| open | 29（合并口径） | 14（状态口径） | — | — | 语义分层正确 |

- CT-02 工作台负责人/验证人/提出人三类待办均可命中；CT-03 验证人 `canVerify=true`；CT-04 工作台直接验证 200。
- CT-06 周报 issues 段新增/解决/验证/关闭/重开五类齐全，`resolved` 不重复计入已关闭，结转快照 `active/pendingVerify` 正确。
- `board-service.js` 修正：看板 `open` 不再等同 `active`，下钻 `open` 仅统计 `status='open'`。

## 六、前端抽查（通过）

| 检查 | 结果 |
|---|---|
| 周报详情结转条目 | `/reports/weekly/12` 显示「结转：活跃 4 · 待验证 0」+「查看来源」，点击跳 `/projects/4` 成功 |
| Issue 详情验证入口 | 谭静（验证人）`/issues/155` 可见「验证通过」「重新打开」；负责人/验证人字段展示正确 |
| 部门负责人只读 | 罗川 `/issues/155` 无任何写操作按钮，详情可读 |
| 构建 | `npm run build`（`tsc --noEmit` + vite）通过，无类型错误 |

## 七、P5 / P4 / P3 / P2 关键回归（通过）

- **P5**：`p5-api` 49/49（制品 SHA/签名/篡改隔离、发布单三节点审批、审批冻结上限、部署切指针、enroll/check/Range 下载/heartbeat/result、灰度分桶与放量、失败率自动暂停、门禁与 override、设备令牌吊销 401、设备 Bearer 不写 `mcpToolCalls`）；`p5-100dev` 8/8（100 台心跳/下载/结果，覆盖率 0.95、offline/stale 分母正确、完成态置 completed）。
- **P4**：`p4-api` 30/30 + `p4-unit` 4/4（九源覆盖、去重与合并、计数三处一致、象限排序、批量完成限制、部门双周点检来源）。首轮在 P1.5 主数据目录出现 `P4-S03`（issue 源 4 条 vs 基线 2 条），经排查为 P15T 夹具 Issue 污染该用户工作台；在干净目录复跑 30/30，判定为测试数据隔离问题而非产品缺陷。
- **P3**：`p3-api` 24/24（日报提报/汇总、周报生成/确认/人工结论覆盖、部门视图、对象与锁定）。
- **P2**：`p2-board` 6/6（双周窗口、部门范围 403、下钻一致性、BOM 导出、超限 413）；`p2-sm-extra` 3/3（8 个动作与 approval 模式、change_period 发起/撤回、非法变更项 400。首轮缺 `restart` 因库内无 aborted 项目，补夹具后通过）。
- **迁移/回滚**：`p15-flags-mig` 11/11——19 列/3 表/3 索引/4 schemaMeta/9+9 模板/20 配置齐全；历史回填无验证人缺失、无 SLA 缺失、closed 无时间 0；证据文件与元数据对齐；重复启动幂等（列/表/模板/权限/配置/schema 完全一致）；`PMS_P15_AUTOCLOSE` 关闭时 verify 后停留 `verified`、开启后 `closed`；回滚脚本导出 issues/evidences/reminders 并落 flags；升级库离线补发 `backfill.issues=7` 后无验证人/SLA 缺失。

## 八、本轮测试脚本调整（透明说明）

首次执行时 6 处断言失败均定位为**测试脚本与修复后实现口径不一致或夹具/数据隔离问题**，非产品缺陷；修正脚本后全部通过：

| 用例 | 首轮现象 | 判定与处理 |
|---|---|---|
| EV-07 | 期望 400，实测 413 | 修复按契约改为 413，更新断言并新增 EV-14/15 覆盖 20MB 边界 |
| MG-02 | 断言 teamManager 有 verify/close/reopen | 修复要求部门负责人只读，断言改为「tester 有、teamManager 无」，并校验既有库回收 |
| MG-03 | 配置值比较 `'workday'` 失败 | `appConfig` 以 JSON 存储（`"workday"`），断言改为去引号比较 |
| CFG-01 | 审计计数 0 | 配置审计写 `workAuditLogs`（key 在 `field` 列），修正查询 |
| P4-S03 | issue 源 4 vs 2 | P15T 夹具污染工作台，改在干净数据目录 `data-p15r2-reg` 执行，30/30 |
| SM-10 | 缺 `restart` | `restart` 仅对 aborted 项目可用，补一个 aborted 项目夹具后 3/3 |

## 九、已知非阻断差异

1. **SY-09**：409 错误码 `USER_SELF_OPERATION` vs 契约 `SELF_OPERATION_FORBIDDEN`，P0 起既有命名差异，不影响行为与判定，建议后续统一。
2. **邮件通道**：模板 `enabled=0`、`ready=false`，属「待接入」既定范围。
3. **IM webhook**：验收使用本地模拟端点与签名校验，真实企业 IM 端点需现场联调。
4. **时间相关用例**：`CFG-04` 依赖当前处于工作时段（本次 16:xx 执行，workday=1140m），非工作时段执行时 workday 差值可能等于 240m，需要调整时间夹具。

## 十、证据清单

工作区 `/workspace/pms-28ibeemc/p1-test-runtime/`（并已复制到共享 `pms-review/p15-evidence-r2/`）：

- `results-part1.json`（45）、`results-p15-api.json`（71）、`results-p15-unit.json`（12）、`results-p15-flags.json`（11）
- `results-p3-api.json`（24）、`results-p4-api.json`（30）、`results-p4-unit.json`（4）
- `results-p5-api.json`（49）、`results-p5-100dev.json`（8）、`results-p2-board.json`（6）、`results-p2-sm.json`（3）
- `r2-npm-test.txt`（167 条 / 166 pass / 1 skip）
- 脚本：`p15-api-p15r2.mjs`、`p15-unit-p15r2.mjs`、`p15-flags-mig-p15r2.mjs`、`p3-api-p15r2.mjs`、`p4-api-p15r2-reg.mjs`、`p4-unit-p15r2.mjs`、`p5-api-p15r2-reg.mjs`、`p5-100dev-p15r2-reg.mjs`、`p2-board-p15r2-reg.mjs`、`p2-sm-extra-p15r2-reg.mjs`

## 十一、结论

5 条失败项全部修复并复测通过；P1.5 主链路（状态机/验证/证据/SLA/通知/口径/配置）与 P5/P4/P3/P2 关键集无回归；迁移幂等、开关降级、回滚导出与离线补发均可用。

**结论：P1.5 可交付。**
