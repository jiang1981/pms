# PMS P5 最终验收（修复轮 + P5c）

> 评审日期：2026-12-17　材料：`pms-p3-p5-full.patch`（85 文件，SHA-256 `d62f9af4…b72c20` 实测一致）；`pms-p5fe.patch`（19 文件，SHA-256 `2b54e6e5…f347fb` 实测一致，内容为全量补丁子集）
> 验证：`ccc5519 + 全量补丁` 85/85；`npx tsc --noEmit` 0 错；`npm run build` 成功；`npm test` **152 / 151 pass / 1 skip / 0 fail**
> 结论：**P5 可交付**。UI/UX 1 阻塞与 7 重要全部闭合，D1 已修，P5c 六项落地并有动态证据；P5a/P5b 原结论继续成立，P1–P4 无回归。

---

## 1. UI/UX 1 阻塞 + 7 重要闭合

| 项 | 结论 | 证据 |
| --- | --- | --- |
| B1 放量字段错位 | **已闭合** | 前端改为 `percent: rolloutDraft`（`UpgradeReleaseDetail.tsx:161`），与后端 `body.percent` 一致；失败不回写草稿 |
| I1 暂停/撤回原因必填 | **已闭合** | 标签“必填，至少 2 个字”（`:738-740`），确认按钮 `reason.trim().length < 2` 禁用（`:660`） |
| I2 审批流 `running` 误显示 | **已闭合** | `running → 审批中 · 当前节点「…」`（`:478-479`），使用 `approvalNode/currentStepKey` 展示节点与审批人 |
| I3 暂停态放量/完成态回滚 | **已闭合** | 回滚仅 `deploying/paused`（`:124`）；放量 `allow('rollout')` 仅 deploying 且受审批上限约束（`:536` 区） |
| I4 子开关未接入 | **已闭合** | 会话下发 `upgradeDeviceTokens/upgradeRollback/upgradeRange`（`index.js:10926-10928`）；设备页 `canTokens`（`UpgradeDevices.tsx:57`）、详情 `rollback/range` 守卫（`:113-114`），关闭时给原因（`:130`） |
| I5 脏态保护 | **已闭合** | 制品抽屉 `dirty` + “放弃未上传的制品？”（`ArtifactDrawer.tsx:98,176,386`）；发布抽屉同样（`ReleaseFormDrawer.tsx:89,185`） |
| I6 错误态英文 | **已闭合** | `friendlyError` 统一网络/404 文案（`src/lib/upgrade.ts:245`），列表/详情/覆盖/设备均使用 |
| I7 内部枚举英文 | **已闭合** | `channelLabel/statusLabel/strategyLabel` 等字典（`src/lib/upgrade.ts`），列表与详情不再直出 `running/canary/quarantined` |

## 2. D1 详情开关 404

- 详情页在 `features.upgradeRelease === false` 时渲染顶部关闭提示（`UpgradeReleaseDetail.tsx:290`），并禁用提交/部署/放量/回滚按钮。
- 404 不再显示原始错误：`friendlyError(error) || '发布单不存在'`（`UpgradeReleases.tsx:101`、`UpgradeReleaseDetail.tsx:101`）。
- 实测：`PMS_P5_UPGRADE=0` 时 `/api/upgrade/check` 有无令牌均 **404 `UPGRADE_DISABLED`**（此前无令牌为 401）。

## 3. P5c 六项

| 项 | 结论 | 证据 |
| --- | --- | --- |
| 保留期清理 | **已落地** | `scripts/p5-retention.mjs`：dry-run/`--apply`、删除本地+NAS、逐条 `artifact_retention_purge` 审计；测试含 retention 用例（`test/p5.test.mjs:1591`） |
| 离线补发 | **已落地** | `checkForDevice` 接受 `deploying/completed`（`device-service.js:1151-1152`），`backfill` 标记随响应返回；实测 completed 后新设备 `updateAvailable=true, backfill=true` |
| result 版本校验 | **已落地** | success 必须带 `currentVersion`，缺 400 `VALIDATION_ERROR`，不一致 409 `VERSION_MISMATCH`；实测三种情况全部符合 |
| 错误码统一 | **已落地** | `UPGRADE_DISABLED`（404）、`DEVICE_TOKENS_DISABLED`（404，`device-service.js:187`）；实测升级关闭时有无令牌均 404 |
| 回滚文案 / 预检 | **已落地** | 回滚确认改为“已审批目标直达、设备收到降级包”（`:215`）；新建发布抽屉接入门禁预检（`ReleaseFormDrawer.tsx:118,294`） |
| 降级包 / rolled_back / NAS 巡检 | **已落地** | 回滚发布固定 `allowDowngrade=1`（`upgrade-release-service.js:1192`）；状态字典含“已回滚”（`src/lib/upgrade.ts:12,52`）；`scripts/p5-verify.mjs` 逐个 ready 制品校验本地→NAS、重算 SHA、可选验签，缺失退出码 1 |

## 4. P5a/P5b 结论与 P1–P4 回归

- P5a（制品/发布/门禁/冻结/回滚）与 P5b（设备/令牌/灰度/自动暂停/自动完成/开关）逻辑未被削弱：本轮仅新增 P5c 能力与前端修复；前两轮动态证据（SHA 不同的旧补丁）在对应代码上成立，本轮 `server/` 变更只涉及 device-service（补发、result 校验、错误码）与新增脚本。
- `npm test` 152 项（较上轮 +5）覆盖 P1–P5，0 失败；`tsc`/`build` 通过；菜单按 P3/P4/P5 开关分层隐藏，P1–P4 路由与权限未变。

## 5. 最终结论

**P5 可交付。** 无阻塞、无阻断整体交付的遗留。

剩余仅为不影响交付的体验/运维优化：UIUX 报告中的 3 条次要项（本轮未逐条复核，均非阻塞）；保留期清理与巡检为脚本而非内置定时任务（建议接入运维 cron）；离线补发已覆盖“完成后回连”，长期离线仍建议在覆盖页手工跟进。
