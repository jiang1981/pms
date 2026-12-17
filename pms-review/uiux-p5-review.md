# P5 前端 UI/UX 评审报告

- 评审时间：2026-12-17
- 补丁：
  - 全量 `pms-p3-p5-full.patch`，82 文件，SHA-256 `d027fca72e1b9ef261aaf13ae14199a2195b0d154a4284a8b27c90421e76f54c`（基线 `ccc5519`，SHA 已核对）。
  - 前端增量 `pms-p5fe.patch`，18 文件，SHA-256 `5987c070e618a67f5b146ed20be595ef595fecab585930fb11935469414ee056`（基线 `855986c`）。
- 环境：当前沙盒已包含 P5a/P5b 后端与 P3/P4，按 `pms-p5fe.patch` 应用前端增量；同时应用共享的 `pms-p5b.patch`（8 文件）使设备/覆盖页可用。`npm run build` 通过；`npm test` 147 项 / 146 通过 / 1 跳过 / 0 失败。
- 浏览器：Chrome 1440×960、820×1180、390×844；数据库使用 P5 测试夹具（15 张发布、6 个制品、11 台设备、12 条部署），并补充软件 7 的可见性/发布暂停恢复等评审数据。
- 源码未修改；测试开关临时文件已删除。

## 一、结论：需修复

| 级别 | 数量 | 摘要 |
| --- | --- | --- |
| 阻塞 | 1 | “应用灰度比例”请求字段与后端不一致，放量操作 100% 失败 |
| 重要 | 7 | 暂停/撤回原因必填未标、审批流状态错误且无节点、暂停态放量/完成态回滚按钮不可用、P5 子开关未接入、脏态保护缺失、错误态英文、内部枚举英文 |
| 次要 | 3 | 只读制品仍显示上传卡片、390 表格操作列不可见、状态统计卡缺已完成/已回滚 |

发布/设备/覆盖主界面完成度较高，1440/820/390 无页面级横向溢出，但发布详情存在前后端契约错位和核心操作失败，按“无阻塞”口径判定 **需修复**。

## 二、阻塞（1 项）

### B1 灰度放量请求字段错误，任何放量都失败

- 在 `UR-2026-012`（灰度 70%，上限 100%）把滑块调到 80% 后确认，弹窗文案为“灰度比例从 70% 调整为 80%”，但返回 `400 灰度比例必须是 0-100 的整数`；卡片背景仍显示 80%，实际未生效。证据：[放量确认](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/09-rollout-confirm.png)、[放量失败](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/10-rollout-error.png)
- 前端发送 `{ rolloutPercent: 80 }`（[UpgradeReleaseDetail.tsx L131-L135](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L131-L135)、[api.ts L1301-L1304](file:///workspace/pms-25mpraj5/src/lib/api.ts#L1301-L1304)）；后端读取 `body.percent`（[upgrade-release-service.js L793](file:///workspace/pms-25mpraj5/server/upgrade-release-service.js#L793)）。P5 后端测试直接传 `percent`，因此测试未覆盖到该前端错位。
- 建议：前端改为 `{ percent: rolloutDraft, reason }`，并保留“失败后不回写草稿值”的处理。

## 三、重要（7 项）

### I1 暂停/撤回原因实为必填，界面标注“可选”

- `暂停原因（可选）`、`说明（可选）` 在弹窗中未做必填校验；直接确认分别返回 `400 暂停必须填写原因`、`400 撤回必须填写原因`。证据：[空白暂停原因](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/11-pause-confirm.png)、[暂停失败](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/12-pause-error.png)、[撤回失败](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/14-withdraw-error.png)
- 前端标签与 `confirmDisabled` 未校验原因（[UpgradeReleaseDetail.tsx L603-L607](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L603-L607)、[L678-L679](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L678-L679)）；后端要求 ≥2 字（[upgrade-release-service.js L848-L849](file:///workspace/pms-25mpraj5/server/upgrade-release-service.js#L848-L849)）。
- 建议：标签改为必填，少于 2 字时禁用确认并给行内提示。

### I2 审批流：`running` 被显示为“尚未发起”，且无节点/审批人

- `UR-2026-008` 已有审批实例 #4，卡片头部显示 `running · 有效期至 —`，但下一行却是“审批状态 · 尚未发起 upgradePublish 审批”。证据：[审批流状态矛盾](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/24-release-pending-full.png)
- 前端只把 `pending` 当作进行中（[UpgradeReleaseDetail.tsx L427-L453](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L427-L453)），而后端实例状态为 `running`；同时没有使用 `approval.currentStepKey` / `approval.snapshot.steps` 展示当前节点、审批人、已过节点。
- 影响：待审批发布单会被误认为“未提交审批”，运营无法判断卡在“质量评审”还是“发布经理”，也无法在详情页确认下一步找谁。
- 建议：映射 `running → 审批中`，展示节点时间线与当前审批人；无实例时才显示“尚未发起”。

### I3 暂停态可放量、完成态可回滚，点击均被后端拒绝

- 暂停 `UR-2026-012` 后，滑块仍可拖动，“应用灰度比例”仍可点，说明文案明确写“暂停时也可调整，恢复后生效”；确认后返回 `409 当前状态「已暂停」不能放量`。证据：[暂停态放量失败](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/25-paused-rollout-error.png)
- `UR-2026-014` 已完成，详情页仍显示“回滚”，选择目标后返回 `409 当前状态「已完成」不能回滚`。证据：[完成态回滚失败](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/34-rollback-completed-error.png)
- 前端允许 `paused` 放量（[UpgradeReleaseDetail.tsx L505](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L505)、[L528](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L528)），后端只允许 `deploying`（[upgrade-release-service.js L789](file:///workspace/pms-25mpraj5/server/upgrade-release-service.js#L789)）；前端回滚包含 `completed`（[L245](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L245)），后端只允许 `deploying/paused`（[L1021](file:///workspace/pms-25mpraj5/server/upgrade-release-service.js#L1021)）。
- 建议：前后端二选一对齐：要么允许暂停态调量、完成态回滚，要么前端隐藏/禁用并改写说明。

### I4 部分 `PMS_P5_*` 子开关未接入前端

- `PMS_P5_ROLLBACK=0`：已完成发布详情仍显示“回滚”按钮。证据：[回滚开关关闭](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/26-rollback-flag-off.png)
- `PMS_P5_DEVICE_TOKENS=0`：设备页仍显示“预注册设备”和每行“重签”，无任何关闭提示；点击才会 403。证据：[令牌开关关闭](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/27-tokens-flag-off.png)
- `PMS_P5_RANGE=0`：覆盖看板仍完整展示覆盖率、通道/分桶分布，无占位。证据：[覆盖开关关闭](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/28-range-flag-off.png)
- `PMS_P5_RELEASE=0`：详情顶部提示“只能查看历史发布，不能提交、部署或放量”，但“暂停 / 回滚 / 应用灰度比例”按钮仍在。证据：[发布开关关闭详情](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/41-release-flag-detail.png)
- 会话已下发 `upgradeDeviceTokens / upgradeRange / upgradeAutoPause`（[index.js L10897-L10905](file:///workspace/pms-25mpraj5/server/index.js#L10897-L10905)），但前端除 `upgradeService/upgradeRelease/upgradeArtifact` 外均未使用；`rollback` 甚至未下发。
- 建议：把四个子开关补进 `useSession` 守卫；关闭时隐藏或禁用对应操作并在页面顶部给出关闭原因。

### I5 抽屉/表单脏态保护缺失

- 制品抽屉选择文件后直接点“关闭”，抽屉立即关闭，无确认（实测 `drawer count 0 / confirm 0`）；已选文件与签名内容丢失。证据：[制品抽屉](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/15-artifact-drawer-full-1440.png)
- 新建发布抽屉只修改“初始灰度”为 20% 后直接关闭，同样无确认；`dirty` 只包含软件/版本/制品/备注/最低版本（[ReleaseFormDrawer.tsx L87](file:///workspace/pms-25mpraj5/src/components/upgrade/ReleaseFormDrawer.tsx#L87)），未包含通道、策略、初始比例。
- 制品抽屉没有任何脏态判断（[ArtifactDrawer.tsx L146-L154](file:///workspace/pms-25mpraj5/src/components/upgrade/ArtifactDrawer.tsx#L146-L154)）。
- 建议：两处关闭前检查文件/通道/比例等字段，使用 `ConfirmDialog`“放弃未提交内容？”。

### I6 错误态直接显示 `Failed to fetch`

- 发布列表接口失败时显示“数据加载失败 / Failed to fetch / 重新加载”，其余区域空白。证据：[发布列表错误态](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/36-releases-error.png)
- `ErrorBlock` 直接接收 `useApi` 的原始错误（[UpgradeReleases.tsx L173](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleases.tsx#L173)），没有像 P4 工作台那样统一网络错误文案。
- 建议：统一“网络异常，请检查连接后重试”，并保留重试；404 文案“发布单不存在”可保留。

### I7 内部英文枚举直接暴露在中文界面

- 发布列表“审批”列显示 `running`、`approved`、`withdrawn`（[UpgradeReleases.tsx L241](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleases.tsx#L241)）。证据：[发布列表](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/03-releases-1440.png)
- 详情页显示 `canary`、`stable`、`running`、`in_progress`、`completed`、`ready`；门禁行出现“项目状态为「in_progress」”。证据：[待审批详情](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/24-release-pending-full.png)
- 制品抽屉显示 `quarantined`、`optional`（[ArtifactDrawer.tsx L269](file:///workspace/pms-25mpraj5/src/components/upgrade/ArtifactDrawer.tsx#L269)、[L152](file:///workspace/pms-25mpraj5/src/components/upgrade/ArtifactDrawer.tsx#L152)）；设备抽屉显示 `device.enrolled`、`access`、`enrollment`。证据：[制品抽屉](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/15-artifact-drawer-full-1440.png)
- 建议：建立统一枚举字典（通道、审批、发布、制品、令牌、设备事件），中文展示、原值只用于接口与标题提示。

## 四、次要（3 项）

| # | 问题 | 证据/位置 | 建议 |
| --- | --- | --- | --- |
| M1 | 只读制品抽屉仍保留“上传新制品 + 签名可选”空卡片；表单体已隐藏，但看起来像可上传入口 | [只读制品抽屉](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/17-artifact-drawer-readonly.png)；[ArtifactDrawer.tsx L189-L196](file:///workspace/pms-25mpraj5/src/components/upgrade/ArtifactDrawer.tsx#L189-L196) | `canManage=false` 时整段隐藏或换成“只读”说明，只保留下载列表 |
| M2 | 390 发布列表/设备列表仅横向滚动表格，操作列与覆盖概览在首屏外，且无“横向滑动”提示/吸附列 | [390 发布列表](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/32-releases-390.png)、[390 设备列表](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/32-devices-390.png) | 操作列 sticky 到右侧，或窄屏改卡片/行内“更多操作”，并加滚动提示 |
| M3 | 发布统计卡只渲染前 6 个状态（`slice(0,6)`），缺“已完成 / 已回滚 / 已撤回”，而表格中存在这些状态，统计与筛选不一致 | [发布列表](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/03-releases-1440.png)；[UpgradeReleases.tsx L120](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleases.tsx#L120) | 补全状态卡或改为可换行的完整状态筛选；至少保证已完成可一键筛选 |

## 五、通过项（按评审范围）

### 1. 软件详情 + 制品抽屉

- 版本卡片显示制品数、已签名数、总大小、发布数；1.0.0 版本显示“制品 4 · 已签名 1 · 79 B”，0.9.0 显示“制品 0 · 待上传”。证据：[软件详情](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/01-software-detail-1440.png)
- 抽屉配额 92 B / 50.00 GB、上传表单（平台/类型/签名 Base64/密钥 ID）、5 条制品、已签名/未签名、隔离、校验、下载、删除均在；重复同平台同类型上传会提示“该版本同平台同类型已有制品…”。证据：[制品抽屉](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/15-artifact-drawer-full-1440.png)
- 删除为软删，确认文案明确“发布单与设备下载记录不受影响”；只读账号无校验/删除/下载以外操作（但空上传卡见 M1）。证据：[删除确认](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/16-artifact-delete-confirm.png)、[只读](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/17-artifact-drawer-readonly.png)
- 390 抽屉宽 366.6px，占满视口，无横向溢出。证据：[390 制品](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/33-artifact-390.png)

### 2. 发布列表 / 详情

- 列表有状态统计卡、搜索、通道/平台/状态筛选、分页、覆盖概览列；表格含 15 条发布。证据：[发布列表](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/03-releases-1440.png)
- 详情门禁五行（项目完成/任务验收/结项检查/版本评审/制品签名）+ 错误汇总、发布字段、通道指针、制品冻结信息齐全；`PMS_P5_RELEASE=0` 时列表为“升级发布未启用”占位且菜单项隐藏。证据：[发布详情](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/04-release-deploying-1440.png)、[发布关闭](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/30-release-flag-off.png)
- 灰度滑块最小值为当前比例、上限为审批上限；低于当前与超过上限的预设禁用；提交/撤回/部署/暂停/恢复/回滚均使用 ConfirmDialog，回滚需要选择目标并展示“重新走审批”。证据：[灰度控制](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/04-release-deploying-1440.png)
- 390 详情卡片堆叠、按钮换行，无页面级横向溢出。证据：[390 发布详情](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/32-detail-390.png)

### 3. 设备 / 设备组

- 统计（总数/启用/停用/在线/离线/stale）、设备/设备组切换、搜索与通道/状态筛选齐全。证据：[设备页](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/07-devices-1440.png)
- 预注册设备成功，一次性 enrollment token 明文弹窗（`pmse_…`），明确“关闭后无法再次查看明文”，可复制/我已保存。证据：[预注册](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/21-register-device.png)、[一次性令牌](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/22-register-token.png)
- 行内“重签”生成新 enrollment token；详情抽屉含设备信息、5 条令牌（active/used/revoked）、最近部署、7 条事件；吊销有“全部令牌立即失效、需重新 enroll”的确认。证据：[设备抽屉](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/18-device-drawer.png)、[重签令牌](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/20-enrollment-token.png)、[吊销确认](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/19-device-revoke-confirm.png)
- 设备组可新建/编辑，成员数、类型、说明可见。证据：[设备组](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/23-device-groups.png)
- 390 设备页统计 2 列，表格横向滚动，页面无溢出。证据：[390 设备](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/32-devices-390.png)

### 4. 覆盖看板

- 统计卡（已升级/待升级/下载中/失败/离线/stale）、覆盖率 33.3%、成功率 100%、通道分布、分桶分布、失败分布、设备明细致齐。证据：[覆盖看板](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/08-coverage-1440.png)
- 分母口径说明“只保留在线且未 stale 的合格设备”，离线/ stale 不计入分母；390 卡片与图表堆叠正常。证据：[390 覆盖](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/32-coverage-390.png)

### 5. 权限与开关

- 新建发布、暂停、回滚等按 `upgrade:release` 收敛；预注册/重签/吊销按 `upgrade:device` 收敛；制品上传/校验/删除按 `upgrade:artifact` 收敛。
- `PMS_P5_UPGRADE=0`：侧栏“升级”整组隐藏，发布/设备页均为关闭占位。证据：[升级关闭-发布](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/31-upgrade-flag-off-releases.png)、[升级关闭-设备](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/31-upgrade-flag-off-devices.png)
- `PMS_P5_RELEASE=0` 列表占位；`PMS_P5_ARTIFACT=0` 制品按钮隐藏（0 个）。其余子开关问题见 I4。

### 6. 三态、断点与风格

- 加载骨架、空态（“还没有升级发布”“还没有注册设备”）、404（“发布单不存在”）均正常；错误态见 I6。证据：[空态](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/35-releases-empty.png)、[404](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/37-release-404.png)
- 820/390 的 `document.scrollWidth === innerWidth`；列表/设备/覆盖表格在容器内横向滚动（820：1040/778；390：640/358），无整页横向溢出。证据：[390 发布](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/32-releases-390.png)、[820 发布](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/32-releases-820.png)
- 未发现 `window.confirm`；P5 新文件无新增 hex；P5 新样式无 10/11px 字面量；确认弹窗焦点、按钮层级与既有页面一致。

## 六、证据截图

- [软件详情](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/01-software-detail-1440.png)
- [制品抽屉](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/15-artifact-drawer-full-1440.png)
- [只读制品抽屉](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/17-artifact-drawer-readonly.png)
- [发布列表](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/03-releases-1440.png)
- [发布详情](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/04-release-deploying-1440.png)
- [待审批详情（审批流矛盾）](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/24-release-pending-full.png)
- [放量确认](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/09-rollout-confirm.png)
- [放量失败](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/10-rollout-error.png)
- [暂停原因为空失败](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/12-pause-error.png)
- [暂停态放量失败](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/25-paused-rollout-error.png)
- [完成态回滚失败](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/34-rollback-completed-error.png)
- [设备页](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/07-devices-1440.png)
- [设备抽屉](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/18-device-drawer.png)
- [一次性令牌](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/22-register-token.png)
- [覆盖看板](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/08-coverage-1440.png)
- [回滚开关关闭](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/26-rollback-flag-off.png)
- [令牌开关关闭](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/27-tokens-flag-off.png)
- [覆盖开关关闭](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/28-range-flag-off.png)
- [发布开关关闭详情](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/41-release-flag-detail.png)
- [发布列表错误态](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/36-releases-error.png)
- [390 发布列表](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/32-releases-390.png)
- [390 发布详情](computer:///workspace/pms-25mpraj5/docs/p5-uiux-shots/32-detail-390.png)

## 七、环境与数据说明

- 当前沙盒基线已含 P5a/P5b 后端，故应用 `pms-p5fe.patch` 前端增量；为覆盖设备/覆盖页，额外应用 `pms-p5b.patch`（8 文件）。全量补丁 SHA 与文件数已核对。
- 评审库来自 `test/p5.test.mjs` 夹具（15 发布、6 制品、11 设备、12 部署）；为验证只读制品，将软件 `SW-2026-007` 负责人临时改为周扬；为验证暂停态，暂停并恢复 `UR-2026-012` 一次；新增 1 台测试设备与 1 个 enrollment token；未删除既有制品。
- 临时 `p5-flags.json` 已删除；源码未改，工作区为补丁文件 + 本报告与截图目录。
