# pms 仓库概览（存量改造基线）

> 仓库：https://github.com/jiang1981/pms，默认分支 `main`。
> 本文基于当前工作区代码静态阅读 + 实际构建/启动验证（`npm install`、`npm run build` 通过，服务端可启动并自动建库）。
> 说明：仓库当前只有 1 个提交（整体导入，无演进历史），以下结论全部来自代码本身。

## 1. 定位与形态

单仓三块：

| 部分 | 说明 |
| --- | --- |
| 前端 | `src/`，React 18 + TypeScript 单页应用（「Insight」项目管理平台） |
| 后端 | `server/`，Express + SQLite 的 JSON API，同时托管前端构建产物 |
| Agent 工具 | `mcp-server/`，独立 npm 包，stdio 方式暴露 4 个 MCP 工具，调用后端 API |

业务域是「需求 → 立项 → WBS 执行 → 日报 → 验收 → 度量/预警 → 复盘」，另含工控软件版本发布评审、Issue 管理、团队经营驾驶舱。

## 2. 技术栈

- 前端：React 18.3、react-router-dom 6（路由级 lazy）、TypeScript 5.6（`strict`）、Vite 6、Tailwind CSS v4（`@tailwindcss/vite`，**故意不引 preflight**）+ 大量手写 CSS、shadcn 风格自建 `components/ui`（Radix）、ECharts 6（按需注册）、lucide 图标。
- 状态与数据：无 Redux/React Query；`SessionProvider`（Context）+ 各页 `useApi` + 手写 `fetch` 封装（`src/lib/api.ts`，970 行、全量类型手写）。
- 后端：Node 22 + ESM、Express 4.22、`node-sqlite3-wasm`（同步 SQLite，无原生编译依赖）、单进程；无 ORM、无迁移框架。
- 数据：`data/pms.db`（运行时生成，已 gitignore），52 张表；附件落 `data/uploads/`。
- Agent：`@modelcontextprotocol/sdk` + zod，仅 stdio，无 HTTP/SSE。

## 3. 目录与模块划分

```
src/
  pages/        20 个页面（Dashboard、Requirements、Projects、ProjectDetail、Reports、
                TeamCockpit、TeamHealth、Software、Issues、Users、Roles、Flows…）
  components/   45 个组件（业务弹窗/时间线/流程面板 + ui/ 基础组件）
  lib/          api.ts(970) / types.ts(2496) / session / constants / format / export / burndown
  styles/       手写 CSS（base.css 1651 行等），另有页面级/组件级 CSS
server/
  index.js      8455 行：全部 HTTP 路由 + 大量业务逻辑（113 个 API 路径 / 136 个处理器）
  db.js         2672 行：建表 DDL、增量迁移、种子数据、通用查询辅助
  领域模块      需求变更、项目生命周期/启动确认、项目变更与基线、执行审阅、
                日报、进度计量与验收、EVM、健康度、预警、经营视角、复盘、RBAC、
                审批流配置、通知、数据范围、一次性修复脚本
mcp-server/     4 个工具：get_my_workspace / list_my_tasks / get_project / create_issue
scripts/        演示数据、软件台账种子、员工号迁移、Windows detached 启动脚本
docs/ spec/tasks/checklist/设计说明；根目录 spec.md(59KB)、tasks.md、checklist.md
```

后端各模块职责基本清晰，真正的痛点是编排层全部堆在 `index.js`；前端是「页面 + 弹窗组件」的扁平结构，无领域分层。

## 4. 构建、启动与测试

| 场景 | 命令 | 说明 |
| --- | --- | --- |
| 安装 | `npm install` | 前后端同包；`mcp-server/` 需单独 `npm install` |
| 开发 | `npm run dev` | concurrently：`node --watch server/index.js`（3001）+ `vite`（5180，`/api` 代理到 3001） |
| 构建 | `npm run build` | `tsc --noEmit && vite build`，**只检查 `src/`**，后端 JS 不参与类型检查 |
| 生产 | `npm start` | 单进程提供 `/api`，若存在 `dist/` 则静态托管并回退 `index.html` |
| 演示数据 | `node scripts/seed-demo-projects.mjs` 等 | 脚本直接用 `node:sqlite` 读写 `data/pms.db`，需 Node ≥ 22.5 |

环境变量：`PORT`（默认 3001）、`PMS_DATA_DIR`（隔离测试数据目录）、`VITE_API_TARGET`；MCP 服务另用 `PMS_*` 绑定身份。无 `.env` 加载、无 `engines` 约束。

测试：**没有任何自动化测试**（无 `test` 脚本、无测试文件、无 CI 配置），质量靠 `spec.md`/`tasks.md`/`checklist.md` 的人工验收清单和构建告警兜底。

启动即完成建库/迁移/种子：首次运行写入 6 需求、4 项目、28 任务、7 Issue、6 个工控软件、15 条预警、12 个账号、57 条配置，并启动快照与预警两个小时级调度。

## 5. 关键业务入口与主要流程

前端入口为 `/`（工作台），侧栏按权限渲染：需求 / 项目 / 日报 / Issue / 工控软件 / 团队驾驶舱 / 团队健康 / 成员 / 系统设置。

1. 需求主线：录入 → 评审链（节点角色、证据要求可配）→ 通过（待立项）/驳回/撤回 → 需求变更另起评审 → 立项为项目（支持多需求合并）。
2. 项目主线：规划 → 发起启动确认（逐个任务责任人确认，通过即转「进行中」）→ 进行中 / 暂停 / 完成 / 中止；状态变更可按配置要求审批。
3. 基线：`POST /api/projects/:id/baseline` 锁定计划日期与 BAC；锁定后改周期、BAC、任务结构必须走项目变更审批链。
4. 执行主线：WBS 叶子任务（计量方式 `remaining/checklist/count/zero100/fifty50`，父任务只汇总）→ 结构化日报（工时上限 12h、剩余必填、上调需理由、证据）→ 申请完成 → 验收通过/退回 → 系统重算「自报/确认」双进度（确认受 90% 上限约束）→ 项目按 BAC 加权汇总 → 每日任务/项目快照。
5. 度量与治理：EVM（PV/EV/AC/SPI/CPI/EAC）、燃尽、五维健康度（进度 30 / 里程碑 25 / 成本 15 / 风险 15 / 数据可信度 15，权重可调）、预警规则（SPI/CPI、里程碑延期、任务逾期/阻塞/停滞、验收积压、日报缺失、资源过载，带去重与升级）、团队驾驶舱与复盘报告（Markdown 导出）。
6. 工控软件：台账 → 版本 → 发布评审链（测试、室主任、产品工艺等，带检查项/附件/试流证据）→ 发布。
7. Issue：风险/缺陷/阻塞/依赖四类，含评论、附件、事件流。
8. MCP：以环境变量声明的身份调用后端，只做工作台/任务/项目读取与建 Issue。

权限模型：内置 5 个角色（团队管理、开发、测试、游客、系统管理员）+ 自定义角色，权限按 7 个分组共 24 个 key，数据范围 `all` / `involved` 两档。

## 6. 规范、配置与依赖要点

- 代码规范：前端 TS `strict`，几乎不用 `any`，命名与中文注释较统一；后端为纯 JS 无类型、无 ESLint/Prettier/EditorConfig，风格靠约定维持。
- 配置集中化：阈值、权重、时限集中在 `appConfig`（`server/work-progress.js` 的 `DEFAULT_CONFIG`，30+ 键），`GET/PUT /api/config`，写操作需 `system:audit`。这是本项目最好的设计之一，改造时应保持。
- 数据演进：全部 DDL 与 `ensureColumn` 写在 `db.js`，启动时执行（可重复跑），一次性迁移用 `data/.work-*-v1` 之类的标记文件控制，迁移前自动备份到 `data/backups/`。
- 依赖：`package-lock.json` 已入库；`express@4.22` 搭配 `@types/express@5`（类型与实现大版本不一致）；后端与脚本用了两套 SQLite 驱动。

## 7. 技术债与风险点

按处理优先级排列：

**P0｜身份与权限不可信**
- 无登录、无会话：身份来自客户端请求头 `x-pms-user`（前端仅 `encodeURIComponent`），缺失时回退到固定用户「陈晨」。
- 附件下载通过 `?user=` 声明身份做可见性校验，链接可被任意篡改。
- 结论：当前 RBAC 只能算「界面收敛」，不能作为安全边界；改造任何涉及权限的需求前必须先补认证。

**P0｜缺少质量网**
- 零自动化测试、零 lint、零 CI；`npm run build` 只校验前端类型，8455 行后端与全部迁移脚本无任何静态检查。
- 后果：任何重构都只能靠人工点检，回归成本高，这是「分模块改造」最大的阻碍。

**P1｜编排层单体**
- `server/index.js` 单文件 8455 行、113 个接口，权限校验、SQL、业务规则、视图拼装混在一起；`db.js` 2672 行同时承担 DDL、迁移、种子和 DAO。
- 典型症状：同一业务实体在列表/详情/工作台三处各拼一遍视图；权限断言散落在各路由。

**P1｜数据层薄弱**
- 52 张表、无版本化 schema（迁移靠 `ensureColumn` 与标记文件），无法回滚、难以审查；两个驱动（`node-sqlite3-wasm` 与实验性的 `node:sqlite`）并存，脚本与线上代码路径不一致。
- 同步 SQLite 直接跑在请求线程，重查询会阻塞事件循环；单进程无并发保护。

**P1｜前端巨型文件与包体**
- `ProjectDetail.tsx` 3933 行、`types.ts` 2496 行、`Dashboard.tsx` 1753 行、`ReportEditorModal.tsx` 1576 行；`types.ts` 已成为全站耦合中心。
- 构建产物 `ProjectDetail` chunk 722KB（超过 500KB 告警线），首屏虽已路由分割，但重型页面仍偏大。

**P2｜兼容层残留造成的双语义**
- 旧「点检」入口已下线，但 `checkins` 表仍被复用为活动流水与「本周完成」口径，同时 `tasks.progress` 作为确认进度镜像继续存在。
- 路由层保留大量重定向与「已下线」占位（`/acceptances`、`/changes`、`/alerts`、`/reports`、`/team/calendar`），前后端各有一层兼容代码。

**P2｜演示数据与生产代码耦合**
- `db.js` 内置 `seedDatabase()`，首次建库即写入虚构需求/项目/Issue/软件；另有 demo 脚本可放大到 25 项目 / 167 任务。生产部署若忘记清理会带入假数据。

**P2｜样式与工程配套**
- 手写 CSS（约 6800 行）与 Tailwind v4 两套体系并存，且刻意跳过 preflight，迁移边界不清。
- 仓库无 README、无架构说明（spec/tasks/checklist 是阶段验收记录而非上手文档）、无 Docker/部署脚本，新人上手依赖口口相传。

## 8. 建议的改造顺序（供后续按模块推进）

1. 先补「可回归」：接口冒烟脚本 + 关键流程快照数据 + ESLint/Prettier + 最小 CI（build + 冒烟）。
2. 身份收口：加真实登录/会话，把 `x-pms-user` 与 `?user=` 降级为调试开关。
3. 拆分 `server/index.js`：按域拆 router（行为不变，纯搬迁），再抽 repository 层，最后动规则。
4. 前端瘦身：先拆 `ProjectDetail` 与 `types.ts`（按域拆类型文件），再处理图表懒加载与包体。
5. 清理兼容层：下线 `checkins` 双语义、`progress` 镜像与历史重定向，同步调整统计口径。
6. 数据层治理：schema 版本化、统一驱动、演示数据移出主库初始化。
