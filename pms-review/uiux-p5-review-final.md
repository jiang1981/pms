# P5 前端评审最终复验报告（Final）

- 复验时间：2026-12-17
- 补丁：
  - 全量 `pms-p3-p5-full.patch`，85 文件，SHA-256 `e566047298605e2484b80bc4b14d2d5dd72969653f2cf3e56ce04ea607826338`（与实际文件一致）。
  - 前端增量 `pms-p5fe.patch`，19 文件，SHA-256 `b17994377bbeaf9058ea74f61ca2fa8ae4e9454b32ed739bbe9b0d1f1f284418`（与实际文件一致）；在 P5a+P5b 基线上 `git apply` 成功。
- 构建/测试：`npx tsc --noEmit` 与 `vite build` 通过；`CI=true npm test` 152 项 / 151 通过 / 1 跳过 / 0 失败。
- 环境：Chrome 1440×960、390×844；P5 测试夹具库（18 发布、14 设备、7 制品）；`p5-flags.json` 仅用于临时切开关，复验后已删除。
- 评审只做复验，未改任何实现；工作区已同步本轮补丁后的 19 个文件以便按行引用。

## 一、结论：可交付

| 级别 | 数量 | 摘要 |
| --- | --- | --- |
| 阻塞 | 0 | — |
| 重要 | 0 | `PMS_P5_RANGE` 已与灰度滑块解耦 |
| 次要 | 0 | 两个抽屉 footer 已走脏态确认；门禁枚举已中文化 |

三条修复均已在源码与运行时双向确认，且未发现回归。上一轮遗留的 1 重要 + 2 次要全部关闭，P5 前端可交付。

## 二、三项修复复验

### F1 `PMS_P5_RANGE` 不再影响灰度滑块，恢复 1% 粒度

- 源码：`src/` 内 `upgradeRange`、`PMS_P5_RANGE` 引用为 **0** 处；详情页 flags 只剩发布与回滚两项（[UpgradeReleaseDetail.tsx L112-L115](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L112-L115)）；滑块固定 `step={1}`，无任何开关包裹（[L544-L555](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L544-L555)）。
- 运行时（`data/p5-flags.json` 写 `{"PMS_P5_RANGE": false}`，热生效）：发布 12 仍渲染 1 个滑块，属性 `min=70 / max=100 / step=1 / value=70 / disabled=false`；键盘 ArrowRight 后为 `71`，页面保留“按 1% 粒度调整”说明，不再出现“连续滑块已关闭（PMS_P5_RANGE=0）”或“仅支持预设值”。证据：[RANGE 关闭仍可 1% 调整](computer:///workspace/pms-25mpraj5/docs/p5final-shots/01-range-off-slider.png)
- 结论：开关语义回归到契约的“下载忽略 Range”，不再误伤灰度控制。

### F2 制品/发布抽屉 footer 关闭/取消走脏态确认

- 源码：两抽屉均新增 `requestClose`，`Drawer` 的 `onBeforeClose` 与 footer 主按钮共用同一入口（[ArtifactDrawer.tsx L120-L126](file:///workspace/pms-25mpraj5/src/components/upgrade/ArtifactDrawer.tsx#L120-L126)、[L184](file:///workspace/pms-25mpraj5/src/components/upgrade/ArtifactDrawer.tsx#L184)、[L192](file:///workspace/pms-25mpraj5/src/components/upgrade/ArtifactDrawer.tsx#L192)；[ReleaseFormDrawer.tsx L180-L186](file:///workspace/pms-25mpraj5/src/components/upgrade/ReleaseFormDrawer.tsx#L180-L186)、[L193](file:///workspace/pms-25mpraj5/src/components/upgrade/ReleaseFormDrawer.tsx#L193)、[L200](file:///workspace/pms-25mpraj5/src/components/upgrade/ReleaseFormDrawer.tsx#L200)）。
- 制品抽屉实测：在版本 v1.0.0 制品抽屉选择 `up.bin` 后点击 footer「关闭」→ 弹出“放弃未上传的制品？”（drawer 仍为 1，对话框 1）；点「取消」抽屉保留（1）；再「关闭」→「放弃并关闭」后抽屉为 0。证据：[制品 footer 脏态](computer:///workspace/pms-25mpraj5/docs/p5final-shots/02-artifact-footer-dirty.png)
- 发布抽屉实测：新建发布填写“发布说明”后点击 footer「取消」→ 弹出“放弃未保存的发布单？”（drawer 1 / 对话框 1）；「取消」保留抽屉（1）；再「取消」→「放弃并关闭」后为 0。证据：[发布 footer 脏态](computer:///workspace/pms-25mpraj5/docs/p5final-shots/03-release-footer-dirty.png)
- 结论：footer、Esc、遮罩三条退出路径现已一致，上一轮 M1 关闭。

### F3 门禁枚举中文化（`in_progress` 等）

- 源码：新增 `ENUM_TEXT` 与 `localizeEnums`，对文案里的 snake_case 逐词替换（[upgrade.ts L142-L173](file:///workspace/pms-25mpraj5/src/lib/upgrade.ts#L142-L173)）；门禁错误统一走 `gateIssueText`（[L179-L181](file:///workspace/pms-25mpraj5/src/lib/upgrade.ts#L179-L181)），详情页错误/警告行均已接入。
- 运行时（发布 4，项目 P5-PROJ-UNFIN）：门禁行显示“项目完成 · P5-PROJ-UNFIN · P5 任务未完成（进行中）”“项目未完成 · 项目状态为「进行中」，未完成不能发布”，全文无 `in_progress`。证据：[门禁 error 中文化](computer:///workspace/pms-25mpraj5/docs/p5final-shots/04-gate-localized.png)
- 运行时（发布 8，待审批 + 门禁警告）：警告显示“项目状态为「进行中」，未完成不能发布”，并保留例外提示，全文无 `in_progress`。证据：[门禁 warning 中文化](computer:///workspace/pms-25mpraj5/docs/p5final-shots/05-gate-warning-localized.png)
- 结论：上一轮 M2 关闭，门禁详情不再出现英文枚举。

## 三、回归抽查（均通过）

- 暂停态（发布 13）：滑块与「应用灰度比例」均 `disabled`，title 为“暂停中不能放量，请先恢复灰度”，页面提示“暂停中不能放量”。[截图](computer:///workspace/pms-25mpraj5/docs/p5final-shots/06-regression-paused.png)
- 已完成（发布 2）：回滚按钮 `disabled`，title 为“已完成的发布不能回滚；如需降级请在部署中的发布上操作”。[截图](computer:///workspace/pms-25mpraj5/docs/p5final-shots/07-regression-completed.png)
- 待审批（发布 8）：显示“审批中 · 当前节点「质量评审」 · 审批人 …”与“审批实例 · #4 · 发起人 林一”，无“尚未发起”。[截图](computer:///workspace/pms-25mpraj5/docs/p5final-shots/08-regression-approval.png)
- 390 发布列表：操作列 `position: sticky; right: 0px`，滚动容器 358/640，文档无横向溢出（`docOverflow=0`）。[截图](computer:///workspace/pms-25mpraj5/docs/p5final-shots/09-regression-390.png)

## 四、证据截图

- [RANGE 关闭仍可 1% 调整](computer:///workspace/pms-25mpraj5/docs/p5final-shots/01-range-off-slider.png)
- [制品 footer 脏态](computer:///workspace/pms-25mpraj5/docs/p5final-shots/02-artifact-footer-dirty.png)
- [发布 footer 脏态](computer:///workspace/pms-25mpraj5/docs/p5final-shots/03-release-footer-dirty.png)
- [门禁 error 中文化](computer:///workspace/pms-25mpraj5/docs/p5final-shots/04-gate-localized.png)
- [门禁 warning 中文化](computer:///workspace/pms-25mpraj5/docs/p5final-shots/05-gate-warning-localized.png)
- [暂停态禁用](computer:///workspace/pms-25mpraj5/docs/p5final-shots/06-regression-paused.png)
- [完成态回滚禁用](computer:///workspace/pms-25mpraj5/docs/p5final-shots/07-regression-completed.png)
- [审批节点与审批人](computer:///workspace/pms-25mpraj5/docs/p5final-shots/08-regression-approval.png)
- [390 操作列吸附](computer:///workspace/pms-25mpraj5/docs/p5final-shots/09-regression-390.png)

## 五、环境与数据说明

- 复验库由 `test/p5.test.mjs` 生成（18 发布 / 14 设备 / 7 制品），以 `PMS_DATA_DIR` 隔离运行，未触碰工作区业务库。
- 为登录评审账号，仅重置了 `admin`、`zhouyang` 的测试密码并清空 `loginAttempts` 限流记录；不涉及产品代码与权限逻辑。
- `PMS_P5_RANGE=0` 通过 `data/p5-flags.json` 临时切换，复验后已删除，未留下常开/常关状态。
- 工作区 `src/`、`server/`、`scripts/`、`test/` 中 19 个文件已同步为本轮补丁后的内容，便于按行核对；评审方未做实现改动。
