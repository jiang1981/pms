# PMS P1.5 系统测试报告

- 测试对象：P1.5 问题闭环增强（Issue 六态状态机 / 验证人 / 证据 / SLA / 通知 / 口径统一 / 前端）
- 测试日期：2026-12-17
- 测试方式：不改产品代码；补丁应用到独立工作树，独立数据目录，API + 纯函数 + 迁移/回滚 + 浏览器 UI + 既有阶段回归
- **结论：需修复**。主流程与大部分边界通过（374/380），但发现 5 项缺陷，其中 2 项为权限/错误码语义问题、1 项证据上限不可达、1 项配置不可写、1 项 P3 回溯性回归。

---

## 1. 测试对象与材料

| 项目 | 值 |
| --- | --- |
| P1.5 全量补丁 | `pms-p3-p15-full.patch`，113 文件，SHA-256 `adce763077ca0f0b677c0763b6da41eb4d99deb3cbb682f6e521745bc12a058d`（已核对） |
| P1.5 增量补丁 | `pms-p15.patch`，28 文件，SHA-256 `88e97bf0b0eb4f464cb50bcc0dd2ae77f3eb6adf790fb711195d9ee170d230c2`（28 文件全部包含于全量补丁） |
| 基线 | `ccc5519207cecca9870f0d7e7651b27f79dda90d` |
| 契约 | `pms-requirements/pms-p1.5-contract.md` |
| 工作树 | `p15-test`（分支 `p15-test`，基于基线 + 全量补丁）；另建 `p5-base` 用于“P5 旧库升级 P1.5”验证 |
| 运行环境 | Node v22.23.4，Linux，TZ=Asia/Shanghai，SQLite |
| 服务 | `PMS_DATA_DIR=data-p15 PORT=3311 PMS_P3_SCHEDULER=0 node server/index.js` |
| 前端 | `npm run build`（tsc + vite）通过，生产产物由 3311 托管 |

`git apply --check` 通过，应用后 92 个文件变更（34 修改 + 58 新增）。`npm test` 基线复现 **163 条 / 162 通过 / 1 跳过**；其中 `test/p15.test.mjs` 11 条全部通过。

---

## 2. 结果汇总

### 2.1 P1.5 主测试矩阵

| 领域 | 用例 | 通过 | 失败 | 阻塞 | 用例编号 | 证据 |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| 状态机 | 10 | 10 | 0 | 0 | SM-01～SM-10 | [results-p15-api.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p15-api.json) |
| 验证人与自证拦截 | 9 | 8 | 1 | 0 | SV-01～SV-09（SV-09 失败） | 同上 |
| 证据 | 13 | 12 | 1 | 0 | EV-01～07、EV-09～13，补充 EV-14 | 同上 |
| SLA | 16 | 16 | 0 | 0 | SL-01～SL-16 | 同上 |
| 通知 | 9 | 9 | 0 | 0 | NT-01～NT-09 | 同上 |
| 计数口径 | 7 | 6 | 1 | 0 | CT-01～CT-07（CT-07 失败） | 同上 |
| SLA 纯函数 | 12 | 12 | 0 | 0 | UN-01～UN-12 | [results-p15-unit.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p15-unit.json) |
| 迁移 / 回滚 / 开关 | 11 | 11 | 0 | 0 | MG-01～MG-11 | [results-p15-flags.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p15-flags.json) |
| 前端浏览器 | 5 | 5 | 0 | 0 | UI-01～UI-05 | 截图见 §6 |
| P5 回归 | 57 | 57 | 0 | 0 | P5 API 49 + 100 台伪设备 8 | [results-p5-api.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p5-api.json)、[results-p5-100dev.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p5-100dev.json) |
| P4 回归 | 34 | 34 | 0 | 0 | P4 API 30 + 评分 4 | [results-p4-api.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p4-api.json)、[results-p4-unit.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p4-unit.json) |
| P3 回归 | 24 | 23 | 1 | 0 | P3-G01 失败（周报结转条目 link 为空） | [results-p3-api.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p3-api.json) |
| P2 回归（看板/状态机） | 9 | 9 | 0 | 0 | BD-01～06、SM-01～03 | [results-p2-board.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p2-board.json)、[results-p2-sm.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p2-sm.json) |
| 配置可写性（补充） | 1 | 0 | 1 | 0 | CFG-01（SLA/证据配置被 `/api/config` 拒绝） | 见 §5 D4 |
| `npm test` | 163 | 162 | 0 | 0（1 跳过） | P1.5 新增 11 条全部通过 | 命令输出 |
| **合计** | **380** | **374** | **5** | **0** | 跳过 1 | — |

辅助基线：初始化套件 `suite.mjs` 45 条，44 通过、1 条历史已知差异（SY-09 期望 `SELF_OPERATION_FORBIDDEN`，实现返回 `USER_SELF_OPERATION`，均为 409，不计入 P1.5 缺陷）。

### 2.2 结论速览

- 六态主链路、`expectedStatus`、幂等、旧 PATCH 映射、30 天重开窗口：通过。
- 自证拦截、默认验证人（test_lead→提出人）、负责人冲突回退、转派：功能通过；非验证人错误码有缺陷（D1）。
- 证据类型/数量/单条/总量/SHA/重复提示/软删/无证据 409/下载：通过；20MB 上限不可达（D5）。
- SLA 四档时限、工作日跨周末、80% 预警、逾期与两级升级、P0 立即升级、重开重置、24×7、关闭开关、汇总接口：通过。
- 站内通知、IM 成功/HMAC/失败重试/死信/手动重试、邮件待接入、IM 开关：通过。
- 工作台/看板/项目卡/周报 active、pendingVerify、verified 口径：通过；部门负责人只读有越权（D2）；周报结转条目 link 为空（D3）。
- 前端列表、详情五步、证据区、验证动作、test_lead 卡片、工作台验证待办：通过。
- P5/P4/P2 关键集回归通过；P3 因周报新增结转汇总条目导致 1 条回溯性失败（D3）。
- 迁移幂等、P5→P1.5 升级、回滚脚本与旧四态可用：通过。

---

## 3. 状态机（SM）

用例：SM-01～SM-10，10/10 通过。

| 用例 | 验证点 | 结果 |
| --- | --- | --- |
| SM-01 | `open→in_progress→resolved→verified→closed→reopened` 全链路；`reopenCount=1`、`closeReason=fixed`、事件齐全 | 通过 |
| SM-02 | 流转写 `issueEvents` + `systemAuditLogs` + `activityEvents`（`issue.started/resolved/verified/closed/reopened`） | 通过 |
| SM-03 | `open→verify`、`resolved→start`、`resolved→close` 均 409 `ISSUE_STATUS_CONFLICT` | 通过 |
| SM-04 | `expectedStatus` 不一致 409 `ISSUE_STATUS_CONFLICT` | 通过 |
| SM-05 | 重复 `verify` `applied=false` 且事件数不变；verified 再 start 409 | 通过 |
| SM-06 | 缺 `resolution` / 缺 `closeReason` / 非法 `closeReason` / 缺 `reason` / 未知 action 均 400 | 通过 |
| SM-07 | 旧 PATCH `status` 逐步映射 start/resolve/verify/close/reopen，最终 `reopened` | 通过 |
| SM-08 | 旧 PATCH `open→resolved` 409 `ISSUE_STATUS_CONFLICT` | 通过 |
| SM-09 | `closed` 31 天后提出人重开 403；管理员重开 200 | 通过 |
| SM-10 | 详情 `actions` 按身份返回（负责人 start、提出人 close、验证人 resolved 后 verify） | 通过 |

---

## 4. 验证人、证据、SLA、通知、口径

### 4.1 验证人与自证拦截（SV）

9 条，8 通过、1 失败。

| 用例 | 验证点 | 结果 |
| --- | --- | --- |
| SV-01 | 默认验证人 = 项目 `test_lead` 第一人（谭静） | 通过 |
| SV-02 | 显式验证人非项目成员 → 400 | 通过 |
| SV-03 | `test_lead` 与负责人重合 → 回退提出人（吴畏） | 通过 |
| SV-04 | 无 `test_lead` 项目 → 提出人 | 通过 |
| SV-05 | 负责人=验证人时本人 verify → 409 `ISSUE_SELF_VERIFY`，状态保持 resolved | 通过 |
| SV-06 | 提出人转派验证人 200 并写事件 | 通过 |
| SV-07 | 普通项目成员转派验证人 403 | 通过 |
| SV-08 | 项目 `test_lead` 可验证 | 通过 |
| SV-09 | 非验证人/非提出人/非 test_lead verify 应为 403 | **失败**：返回 409 `ISSUE_SELF_VERIFY`（D1） |

### 4.2 证据（EV）

13 条，12 通过、1 失败。

- EV-01 上传 png：SHA-256 与 service 计算一致、`sizeBytes` 正确、`evidenceCount` 递增。
- EV-02 `.exe` / `.zip`（`issueEvidenceAllowArchive=0`）/ `kind=video` / 空 data 均 400。
- EV-03 相同 SHA 再次上传 `duplicate=true`，允许保留。
- EV-04 非上传人软删 403；上传人软删 200 且计数递减。
- EV-05 软删证据不在详情 `evidences` 出现。
- EV-06 单 Issue 10 条上限，第 11 条 400 `ISSUE_EVIDENCE_LIMIT`。
- EV-07 单条 1KB 上限传 2KB → `ISSUE_EVIDENCE_TOO_LARGE`；总量 1.5KB 下再传 1KB → `ISSUE_EVIDENCE_TOTAL`。
- EV-09 P0/P1 无证据 resolve → 409 `ISSUE_EVIDENCE_REQUIRED`。
- EV-10 上传证据后 resolve 200，`evidenceIds` 关联成功。
- EV-11 `evidenceIds=[999999]` → 400。
- EV-12 证据下载 200，下载内容 SHA 与库内一致。
- EV-13 上传写 `issueEvents(action=evidence)` 与 `systemAuditLogs(action=issue_evidence_added)`。
- **EV-14（补充，失败）**：契约允许单条 ≤20MB；实际 10MB 可传（201），13MB 被全局 16MB JSON 限制拒绝（413 `request entity too large`），有效上限约 12MB（D5）。

### 4.3 SLA（SL + UN）

16 条 API 用例 + 12 条纯函数用例，全部通过。

- 四档时限（工作分钟）：P0 30/240；P1 120/1440；P2 480/4320；P3 1440/3780。
- 工作日跨周末：周五 17:30 +60m → 周一 09:30；周四 17:00 +240m → 周五 12:00；周六 10:00 +30m → 周一 09:30；节假日 12-21 跳过 → 周二 09:30。
- 80% 预警：已用 85% 落库 `at_risk`，提醒负责人+验证人（2 人）；同日二次扫描提醒仍 1 条。
- 逾期：`breached` 通知负责人/提出人/验证人/项目负责人；写 `issue.sla_breach` 动态。
- 升级：逾期约 1 工作日 `escalate_dept`；提前 5 天 `escalate_admin`；P0 逾期 1 分钟立即 `escalate_dept`。
- 重开：`responseDueAt=NULL`、`resolveDueAt` 按 P2 全量重算（4320±5 工作分钟）、`reopenCount=1`。
- 24×7：`issueSlaP0Calendar=24x7` 时响应截止=创建+30 自然分钟。
- `PMS_P15_SLA=0`：详情 `sla.status=not_applicable`，扫描 `enabled=false`。
- 逾期口径：`dueDate` 过期与 SLA breached 均进入 `overdue=1`；`resolved` 不算逾期。
- `GET /api/issues/sla/summary?projectId` 的 active/pendingVerify/verified 与列表完全一致，含 `bySeverity/topOverdue`。

### 4.4 通知（NT）

9/9 通过。

- 站内：start 后提出人、验证人各 1 条 `notifications`。
- IM 成功：本机 webhook 收到 `{"app":"pms","event":"issue_status_changed","issue":{...}}`，outbox `sent`。
- HMAC：`X-PMS-Signature: sha256=<hmac>` 与服务端计算一致。
- 失败重试：首次 `failed/attempts=1` 且有 `nextRetryAt`；两次到期扫描后 `attempts=2`、`dead/attempts=3`，写 `notification.dead_letter` 动态。
- 死信查询与手动重试：`GET /api/system/notification-outbox?status=dead` 可见；重试写 `retry_outbox` 审计。
- 邮件：9 条 `issue.*.email` 模板 `enabled=0`，`channels.email.ready=false`，未伪造“已发送”。
- `PMS_P15_IM=0`：IM 队列不增，站内通知仍落库。

### 4.5 计数口径（CT）

7 条，6 通过、1 失败。

| 用例 | 验证点 | 结果 |
| --- | --- | --- |
| CT-01 | `active=open+in_progress+reopened`、`pendingVerify=resolved`、`verifiedPendingClose=verified`，与 `status=active/pendingVerify/verified` 列表数量一致 | 通过 |
| CT-02 | 工作台三来源：负责人活跃、验证人 resolved、提出人 verified 待关闭 | 通过（含 `待验证问题` 类型文案） |
| CT-03 | 验证人工作台条目 `meta.canVerify=true`、`actions` 含 `done` | 通过 |
| CT-04 | 工作台 `done=verify` 后 Issue 变 `verified` | 通过（浏览器已实操） |
| CT-05 | 部门看板 lane、项目下钻 `issues.counts`、项目详情 `summary.issueStats` 与库内 active/pendingVerify/verified 一致 | 通过 |
| CT-06 | 周报 issues 段含新增/解决/验证/关闭/重开事件；结转 `active/pendingVerify`；resolved 不计“已关闭”（仅 1 条关闭） | 通过 |
| CT-07 | 部门负责人（罗川）查看 200，verify/close 应 403 | **失败**：verify 409 `ISSUE_SELF_VERIFY`；close **200**，可直接关闭（D1/D2） |

---

## 5. 缺陷清单

### D1（P1，权限语义）非验证人验证被当作“自证”，返回 409 而非 403

- 复现：项目成员吴畏（非验证人、非提出人、非 test_lead）对 resolved Issue 调用 `POST /api/issues/:id/transition {action:"verify"}`。
- 期望：403 `ISSUE_FORBIDDEN`。
- 实际：409 `ISSUE_SELF_VERIFY`。
- 影响：所有 verify 权限不足都被归类为“自证”，误导前端与调用方；契约只把“负责人=验证人”定义为自证 409。
- 定位：`server/issue-service.js` `transitionIssue` 的异常兜底使用 `action === 'verify' ? 'ISSUE_SELF_VERIFY' : 'ISSUE_FORBIDDEN'`，未区分 `canPerform` 的拒绝原因。
- 建议：`canPerform` 返回结构化 `{allowed,code,status}`；仅 `isOwner` 分支返回 409 `ISSUE_SELF_VERIFY`，其余 403。
- 证据：SV-09、CT-07。

### D2（P1，授权过宽）部门负责人可关闭 Issue，违反“只读”

- 复现：团队管理罗川（`teamManager`，部门 1，非提出人/验证人/test_lead）对部门内 open Issue 调用 `transition {action:"close", closeReason:"duplicate"}`。
- 期望：403（契约 §9：部门负责人只读；D10）。
- 实际：200，Issue 变 closed。
- 影响：部门负责人可越过提出人/测试负责人直接关闭问题，破坏闭环责任边界，且无项目成员身份约束。
- 定位：迁移给 `teamManager` 授予 `issue:close`，而 `close` 校验使用 `perm('issue:close')` 作为放行条件之一。
- 建议：从 `teamManager` 移除 `issue:close`（保留 `issue:view`），或 close 不再仅凭权限码放行，要求提出人/验证人/test_lead/项目负责人身份；如需保留“管理员兜底”，仅 `isAdmin` 放行。
- 证据：CT-07。

### D3（P2，P3 回归）周报新增“结转”汇总条目 link 为空，破坏 100% 可回溯

- 复现：项目存在活跃/待验证 Issue 时生成周报，issues 段新增 `status='carryover'` 的结转条目。
- 期望：P3 契约要求每条周报条目可回溯；该条目应指向项目或筛选后的 Issue 列表。
- 实际：`link.type='issue'`、`link.id=''`，P3-G01 `links=false`（19 条中 1 条无有效 link）。
- 影响：P3 周报“每条可回溯”验收回归失败；前端点击结转条目无法下钻。
- 定位：`server/weekly-report.js` 新增结转条目时 `linkId: ''`。
- 建议：改为 `linkType:'project', linkId: projectId`，或 `linkType:'issues', linkId: 'active,pendingVerify'` 并在前端映射到问题列表筛选。
- 证据：P3-G01、[results-p3-api.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p3-api.json)。

### D4（P2，可配置性）P1.5 配置项无法通过 `/api/config` 调整

- 复现：管理员 `PUT /api/config {"issueSlaP0Calendar":"24x7"}` 或 `{"issueEvidenceMaxBytes":1024}`。
- 期望：契约要求 24×7 与证据上限可配置；应可保存并生效。
- 实际：400 `未知配置项：issueSlaP0Calendar` / `未知配置项：issueEvidenceMaxBytes`。
- 影响：管理员无法通过正式 API/系统设置切换 24×7 或调整证据限制；本次验证只能直接改库。默认值仍生效。
- 定位：`server/work-progress.js` `updateConfig` 的 `DEFAULT_CONFIG` 白名单未包含 `issueSla*` / `issueEvidence*`；迁移已写入 `appConfig`，但写入通道未开放。
- 建议：将 20 个 P1.5 键加入白名单并校验取值范围（如 `issueSlaP0Calendar ∈ {workday,24x7}`，`issueEvidenceMaxBytes ≤ 20971520`）。
- 证据：CFG-01。

### D5（P1，功能上限）20MB 证据上限不可达，>约 12MB 被 413 拒绝

- 复现：10MB 文件 base64 上传 201；13MB 文件 base64 上传 413 `request entity too large`。
- 期望：契约允许单条 ≤20MB。
- 实际：`express.json({limit:'16mb'})` 先于证据校验拦截；base64 膨胀 4/3，有效原文件上限约 12MB。
- 影响：现场 13–20MB 日志/报告无法作为证据上传；P0/P1 resolve 可能因“无证据”被 409 阻塞。
- 定位：`server/index.js` JSON body limit 与 `issueEvidenceMaxBytes=20971520` 不一致；路由仅支持 base64 JSON，未实现 multipart。
- 建议：证据路由单独放宽 body limit（如 32MB）或改 multipart/流式上传；若暂不支持 20MB，应将配置与契约下调到实际可达值并在 UI 明示。
- 证据：EV-14（13MB 413 / 10MB 201）。

---

## 6. 前端浏览器验证（UI）

5/5 通过，截图已归档至 `p15-evidence/`。

| 用例 | 页面 | 验证点 | 结果 | 截图 |
| --- | --- | --- | --- | --- |
| UI-01 | `/issues`（chenchen） | 7 个状态页签（全部14/待处理5/处理中3/待验证4/已验证1/已关闭1/已重开0）；点击“待验证”显示 3 条 P15T；行内“验证 谭静”、SLA“已逾期”；无控制台错误 | 通过 | [issues_overview.jpg](file:///workspace/pms-28ibeemc/p15-evidence/issues_overview.jpg)、[issues_pending_verification.jpg](file:///workspace/pms-28ibeemc/p15-evidence/issues_pending_verification.jpg)、[issues_tanjing_row.jpg](file:///workspace/pms-28ibeemc/p15-evidence/issues_tanjing_row.jpg) |
| UI-02 | `/issues/96`（guxing） | 五步状态栏（登记→处理中→已解决→已验证→关闭）当前“已解决”；证据区 `ui-screenshot.png` 0.1KB；历程 5 条含证据变更与状态流转 | 通过 | [issue96_status_bar.jpg](file:///workspace/pms-28ibeemc/p15-evidence/issue96_status_bar.jpg)、[issue96_history.jpg](file:///workspace/pms-28ibeemc/p15-evidence/issue96_history.jpg) |
| UI-03 | `/issues/96`（tanjing） | 验证人可见“验证通过/重新打开”；填写说明确认后状态变“已验证”，可关闭/重开 | 通过 | [issue96_verified.jpg](file:///workspace/pms-28ibeemc/p15-evidence/issue96_verified.jpg) |
| UI-04 | `/workbench`（tanjing） | 出现“P15T-8-越权验证 · 待验证问题”；卡片“完成”动作经来源接口执行，Issue 变“已验证”，待办 15→14、今日完成 0→1 | 通过 | [p15t8-list-view.jpg](file:///workspace/pms-28ibeemc/p15-evidence/p15t8-list-view.jpg)、[p15t8-verification-dialog.jpg](file:///workspace/pms-28ibeemc/p15-evidence/p15t8-verification-dialog.jpg) |
| UI-05 | `/projects/32`（chenchen） | “项目测试负责人”卡片显示 谭静、`Issue 默认验证人：谭静`；“添加测试负责人”下拉与“取消测试负责人”X 按钮均存在 | 通过 | [project32_testlead.jpg](file:///workspace/pms-28ibeemc/p15-evidence/project32_testlead.jpg)、[project32_fullpage.jpg](file:///workspace/pms-28ibeemc/p15-evidence/project32_fullpage.jpg) |

说明：首轮并行浏览器会话因共用浏览器 Cookie 导致身份串号（工作台显示他人待办、项目卡片未显示管理控件）；改为串行登录后两项均通过，非产品缺陷。工作台按钮文案为“完成”（通过 `done=verify` 执行验证），未单独标注“验证”，属文案观察项，不阻断。

---

## 7. 回归与迁移

### 7.1 既有阶段回归

| 阶段 | 关键集 | 结果 |
| --- | --- | --- |
| P5 | 制品/发布/审批/灰度/门禁/设备安全 API 49 条；100 台伪设备心跳/下载/结果/覆盖率 8 条 | 57/57 通过 |
| P4 | 唯一计数、九源去重、评分边界、批量、权限、稍后/完成、开关 30 条；评分纯函数 4 条 | 34/34 通过 |
| P3 | 周报章节/条目/确认/版本/权限 24 条 | 23/24；P3-G01 因 P1.5 结转条目 link 为空失败（D3） |
| P2 | 11 项指标、范围、跨部门、列表/下钻一致、CSV BOM、导出超限 6 条；项目状态机 3 条 | 9/9 通过 |
| P1 基线 | 初始化套件 45 条 | 44 通过；SY-09 历史错误码差异（409 `USER_SELF_OPERATION` vs 期望 409 `SELF_OPERATION_FORBIDDEN`），非 P1.5 引入 |

### 7.2 迁移 / 回滚（MG，11/11）

- MG-01：`issues` 19 个新列、`issueEvidences/issueSlaReminders/workCalendarHolidays` 3 表、3 索引、4 条 `p1.5.*` schemaMeta、9 站内 + 9 邮件模板。
- MG-02：teamManager/tester 有 `issue:verify/close/reopen`；developer/guest 有 `issue:view`；email 模板全部 `enabled=0`。
- MG-03：SLA/证据配置 20 项种子（含 `issueSlaP0Calendar=workday`）。
- MG-04：历史 Issue 全部回填 `verifier` 与 `responseDueAt/resolveDueAt`；closed 均有 `closedAt`。
- MG-05：证据元数据与 `uploads` 文件一致，`evidenceCount` 对齐。
- MG-06：同目录连续启动两次，列/表/模板/权限/配置/schemaMeta 结构完全一致（仅 backfill 时间戳变化）。
- MG-07：`PMS_P15_AUTOCLOSE=0` 时 verified 4 个工作日不自动关闭；开启后下一次扫描关闭。
- MG-08：`scripts/rollback-p15.mjs` 退出码 0，导出 issues/evidences/reminders/schemaMeta，并写 4 个开关 false。
- MG-09：回滚后 `transition` 404 `ISSUE_FEATURE_DISABLED`，列表 200，旧 PATCH `open→in_progress→resolved→closed` 全部 200，详情 SLA `not_applicable`。
- MG-10：`--export-only` 只导出不写开关。
- MG-11：P5 旧库（7 条 Issue、无 P1.5 schema）启动 P1.5 后补齐列与 schemaMeta，7 条全部回填验证人与 SLA，列表 200/7 条。

---

## 8. 非阻断观察

1. **邮件通道**：模板登记 `pending_integration`，页面显示“邮件待接入”，未伪造发送，符合契约。
2. **工作台文案**：验证类待办的完成按钮统一为“完成”，实际执行 `done=verify`；建议后续按来源显示“验证通过”，降低误操作。
3. **配置入口**：D4 修复前，24×7 与证据上限只能通过数据库调整，运维需注意。
4. **证据传输**：当前仅 base64 JSON，无 multipart；与 D5 一并修复更佳。
5. **部门负责人权限码**：迁移同时给 teamManager 授予 `issue:verify/close/reopen`；即使 D1 修复，若保留 `issue:close` 仍会越权，需与 D2 一并处理。

---

## 9. 结论与建议

**结论：需修复。**

修复优先级建议：

1. **D2**（部门负责人 close 越权）与 **D1**（verify 错误码）——同一权限判定链路，先修 `issue-service` 的 `canPerform` 结构化返回，并收紧 teamManager 权限。
2. **D5**（20MB 证据不可达）——影响 P0/P1 证据闭环，需调整 body limit 或支持 multipart。
3. **D3**（周报结转 link 为空）——恢复 P3 回溯性验收。
4. **D4**（配置不可写）——开放 20 个 P1.5 配置键并做范围校验。

修复后建议回归：SV-09、CT-07、EV-14、P3-G01、CFG-01 及 P5/P4/P3/P2 关键集；主链路 SM-01、SL-05/07/09/12、CT-01、UI-03/04 保持通过即可判定 P1.5 可交付。

---

## 10. 证据索引

- 本报告：[p15-system-test-report.md](computer:///workspace/pms-28ibeemc/p15-system-test-report.md)
- 全部用例明细：[results-p15-api.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p15-api.json)、[results-p15-unit.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p15-unit.json)、[results-p15-flags.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p15-flags.json)
- 回归明细：[results-p5-api.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p5-api.json)、[results-p5-100dev.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p5-100dev.json)、[results-p4-api.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p4-api.json)、[results-p4-unit.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p4-unit.json)、[results-p3-api.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p3-api.json)、[results-p2-board.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p2-board.json)、[results-p2-sm.json](file:///workspace/pms-28ibeemc/p15-evidence/results-p2-sm.json)
- 初始化基线：[results-part1.json](file:///workspace/pms-28ibeemc/p15-evidence/results-part1.json)
- 浏览器截图：[p15-evidence](file:///workspace/pms-28ibeemc/p15-evidence)
- 测试脚本：`p1-test-runtime/p15-api.mjs`、`p15-unit.mjs`、`p15-flags-mig.mjs`、`p2-board-p15.mjs`（工作区内，未改产品代码）
