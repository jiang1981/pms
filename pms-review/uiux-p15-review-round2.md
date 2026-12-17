# PMS P1.5 前端复验报告（Round 2）

- 复验时间：2026-12-17
- 补丁：
  - 全量 `pms-p3-p15-full.patch`，105 文件，SHA-256 `7f0ec402d0b9dba422e95394c12c8d33d776ce0e0055742a30138622648c6a33`（与实际文件一致）。
  - 增量 `pms-p15.patch`，32 文件，SHA-256 `47a63d08928cc043adfe35097a10c1cee8b42b8858388ba4cb3f662165c39051`（与实际文件一致）；在 P5 最终态（`50e466f`）基线上 `git apply` 成功。
- 构建/测试：`npm run build` 通过；`CI=true npm test` 167 项 / 166 通过 / 1 跳过 / 0 失败。
- 环境：Chrome 1440×960；沿用上一轮种子数据（8 条 Issue、4 个项目、证据/周报/测试负责人已就绪），配置键与验证人状态在复验后已还原。
- 评审只做复验，未改实现。

## 一、结论：可交付

| 级别 | 数量 | 摘要 |
| --- | --- | --- |
| 阻塞 | 0 | 列表行容器已加 `relative`，页签/搜索/登记按钮均不再跳详情 |
| 重要 | 0 | 开发者与团队管理写动作已收敛；越权 403、自证 409；看板活跃/待处理分开 |
| 次要 | 0 | 错误中文、链路枚举、弹窗脏态与必填禁用、周报结转链接全部修复 |

上一轮 1 阻塞 + 3 重要 + 3 次要全部关闭，未发现回归。

## 二、六项复核

### 1. 阻塞修复：列表点击不再跳详情

- 源码：行容器已是 `group relative`（[Issues.tsx L394](file:///workspace/pms-25mpraj5/src/pages/Issues.tsx#L394)），行内链接覆盖层只作用于本行（[L415](file:///workspace/pms-25mpraj5/src/pages/Issues.tsx#L415)）。
- 运行时：`elementFromPoint` 命中「已验证」页签中心为 `BUTTON|tab`（修复前为 `A|/issues/3`）；真实点击后 URL 为 `/issues?status=verified`，列表只剩 ISS-2026-005。证据：[页签筛选](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/01-tab-filter-1440.png)
- 搜索框点击后 URL 保持 `/issues` 且输入框获得焦点；`登记 Issue` 点击后 URL 不变并打开弹窗。证据：[登记弹窗](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/02-register-modal.png)

### 2. 权限：开发者/团队管理收敛，越权与自证返回正确状态码

- 源码：`resolve` 仅放行负责人、测试负责人、管理员，不再接受 `issue:update`（[issue-service.js L204-L207](file:///workspace/pms-25mpraj5/server/issue-service.js#L204-L207)）；`verify` 对负责人区分「自证 409」与「越权 403」（[L208-L226](file:///workspace/pms-25mpraj5/server/issue-service.js#L208-L226)）；teamManager 默认权限已去掉 `issue:update/verify/close/reopen`（[rbac.js L204-L221](file:///workspace/pms-25mpraj5/server/rbac.js#L204-L221)）。
- 运行时：
  - 周扬（开发）在 ISS-2026-001 的动作按钮为 `[]`；`POST resolve` 返回 `403 ISSUE_FORBIDDEN`「只有负责人或测试负责人可以标记已解决」；`POST verify`（ISS-2026-008）返回 `403`「只有验证人、提出人或测试负责人可以验证」。证据：[开发者详情](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/03-dev-no-resolve.png)
  - 罗川（团队管理）在 ISS-2026-004 的动作按钮为 `[]`；`start`/`resolve` 均返回 `403`。证据：[团队管理只读](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/04-team-manager-readonly.png)
  - 把 ISS-2026-008 验证人临时改为负责人林一后，负责人 `verify` 返回 `409 ISSUE_SELF_VERIFY`「负责人不能验证自己的修复，请改派验证人」；复验后已还原验证人沈悦。

### 3. 看板：`open` 与 `active` 分开，不再重复计数

- 源码：列表聚合 `open` 只统计 `status='open'`，`active` 单独统计 open/in_progress/reopened（[board-service.js L196-L197](file:///workspace/pms-25mpraj5/server/board-service.js#L196-L197)）；项目下钻同样分开（[L602-L603](file:///workspace/pms-25mpraj5/server/board-service.js#L602-L603)）。
- 运行时项目「客户 360° 视图升级」问题构成：活跃 3 · 待处理 1 · 处理中 1 · 已重开 1 · 待验证 1 · 已验证待关闭 0 · 已关闭 0，分状态之和 3 = 活跃 3，无重复。证据：[看板问题构成](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/05-board-composition.png)

### 4. 证据：20MB 可达、超限 413、配置键可改

- 源码：上限读取 `issueEvidenceMaxBytes`（默认 20MB），超限抛 `413 ISSUE_EVIDENCE_TOO_LARGE`（[issue-service.js L672-L675](file:///workspace/pms-25mpraj5/server/issue-service.js#L672-L675)）；证据路由请求体上限 64MB，可容纳 20MB 的 base64（[index.js L471](file:///workspace/pms-25mpraj5/server/index.js#L471)）。
- 运行时：
  - 恰好 20MiB 上传 `201`，返回 `sizeBytes=20971520`、SHA-256 已计算；随后已软删清理。
  - 20MiB+1 字节上传 `413`「单条证据不能超过 20MB」。
  - `PUT /api/config {key:'issueEvidenceMaxBytes', value:1048576}` 后 `GET /api/config` 读到 `1048576`，上传 2MB 返回 `413`「单条证据不能超过 1MB」；随后已还原为 `20971520`。

### 5. 次要修复：错误中文、链路枚举、弹窗脏态与必填禁用

- 错误态：请求中断后显示「数据加载失败 / 网络异常，请检查网络连接后重试」（统一 `localizedError`，[ui.tsx L580-L592](file:///workspace/pms-25mpraj5/src/components/ui.tsx#L580-L592)）。证据：[中文错误态](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/06-error-cn.png)
- 链路枚举：`EntityLink` 增加状态映射（[EntityLink.tsx L24-L36](file:///workspace/pms-25mpraj5/src/components/EntityLink.tsx#L24-L36)、[L166](file:///workspace/pms-25mpraj5/src/components/EntityLink.tsx#L166)），实测关联项目状态显示「进行中」。证据：[链路中文](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/07-trace-status.png)
- 弹窗脏态：解决/验证/关闭/重开共用「放弃本次填写？」确认（[IssueDetail.tsx L1400-L1412](file:///workspace/pms-25mpraj5/src/pages/IssueDetail.tsx#L1400-L1412)）；实测输入后 Esc 弹确认，点「取消」弹窗与已填内容均保留。证据：[放弃确认](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/08-dialog-dirty.png)、[重开脏态](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/11-reopen-dirty.png)
- 必填禁用：解决说明为空时「确认解决」禁用（[L1262](file:///workspace/pms-25mpraj5/src/pages/IssueDetail.tsx#L1262)），重开原因为空时「确认重开」禁用（[L1373](file:///workspace/pms-25mpraj5/src/pages/IssueDetail.tsx#L1373)）。实测 `disabled=true`。证据：[重开禁用](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/09-reopen-disabled.png)

### 6. 周报 carryover 链接非空

- 源码：结转条目优先指向项目、其次首条活跃 Issue，`linkType/linkId` 随条目落库（[weekly-report.js L826-L846](file:///workspace/pms-25mpraj5/server/weekly-report.js#L826-L846)），接口返回 `link` 对象（[L196](file:///workspace/pms-25mpraj5/server/weekly-report.js#L196)）。
- 运行时：重新生成周报后，DB 中最新结转条目为 `linkType=project / linkId=3`；详情接口返回 `link:{"type":"project","id":"3","label":"结转：活跃 3 · 待验证 1"}`；页面「查看来源」指向 `/projects/3`，点击后跳转成功。证据：[结转跳转](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/10-carry-link.png)

## 三、回归与数据

- 构建通过；`npm test` 167 / 166 pass / 1 skip，与来件一致。
- 列表七页签计数与流转后状态一致：全部 8 · 待处理 2 · 处理中 2 · 待验证 1 · 已验证 1 · 已关闭 1 · 已重开 1。
- 复验产生的临时数据已还原：证据上限配置恢复 20MB、20MB 证据软删、ISS-2026-008 验证人恢复沈悦。

## 四、观察（不计入问题）

- 证据区提示文案固定写「单条不超过 20MB」（[IssueDetail.tsx L1118](file:///workspace/pms-25mpraj5/src/pages/IssueDetail.tsx#L1118)）；当运维调整 `issueEvidenceMaxBytes` 时，界面提示不会同步。后续可改为读取配置或加「以系统配置为准」说明。

## 五、证据截图

- [页签筛选](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/01-tab-filter-1440.png)
- [登记弹窗](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/02-register-modal.png)
- [开发者无解决动作](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/03-dev-no-resolve.png)
- [团队管理只读](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/04-team-manager-readonly.png)
- [看板问题构成](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/05-board-composition.png)
- [中文错误态](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/06-error-cn.png)
- [链路状态中文](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/07-trace-status.png)
- [放弃填写确认](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/08-dialog-dirty.png)
- [重开必填禁用](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/09-reopen-disabled.png)
- [结转查看来源](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/10-carry-link.png)
- [重开脏态](computer:///workspace/pms-25mpraj5/docs/p15r2-shots/11-reopen-dirty.png)

## 六、环境与数据说明

- 工作区以 P5 最终态为基线应用 `pms-p15.patch`（32 文件）并重建 `dist`；评审方未改实现。
- 为账号走查重新登录了 admin / 沈悦 / 周扬 / 罗川 / 苏禾；配置键与验证人临时变更均已还原。
- 补丁 SHA 与测试结果均与来件一致。
