import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { offsetDate, offsetIso } from '../server/date.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const dbPath = path.join(rootDir, 'data', 'pms.db');
const backupDir = path.join(rootDir, 'data', 'backups');

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

const PROJECT_STATUS_KEYS = ['planning', 'in_progress', 'on_hold', 'aborted', 'completed'];

function pad(value) {
  return String(value).padStart(2, '0');
}

function backupDatabase() {
  fs.mkdirSync(backupDir, { recursive: true });
  const now = new Date();
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  let target = path.join(backupDir, `pms-before-demo-projects-${stamp}.db`);
  let suffix = 1;
  while (fs.existsSync(target)) {
    target = path.join(backupDir, `pms-before-demo-projects-${stamp}-${suffix}.db`);
    suffix += 1;
  }
  // VACUUM INTO 生成一致性快照，避免直接拷贝 WAL 文件时拿到写了一半的数据
  db.exec(`VACUUM INTO '${target.replace(/\\/g, '/').replace(/'/g, "''")}'`);
  return target;
}

function statusCounts() {
  const rows = db.prepare('SELECT status, COUNT(*) AS count FROM projects GROUP BY status').all();
  const counts = Object.fromEntries(PROJECT_STATUS_KEYS.map((key) => [key, 0]));
  for (const row of rows) {
    if (row.status in counts) counts[row.status] = Number(row.count);
  }
  return counts;
}

function nextProjectCode() {
  const year = new Date().getFullYear();
  const rows = db.prepare('SELECT code FROM projects').all();
  const pattern = new RegExp(`^PM-${year}-(\\d+)$`);
  const highest = rows.reduce((max, row) => {
    const match = row.code?.match(pattern);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `PM-${year}-${String(highest + 1).padStart(3, '0')}`;
}

function nextChangeCode() {
  const year = new Date().getFullYear();
  const rows = db.prepare('SELECT code FROM projectChanges').all();
  const pattern = new RegExp(`^PC-${year}-(\\d+)$`);
  const highest = rows.reduce((max, row) => {
    const match = row.code?.match(pattern);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `PC-${year}-${String(highest + 1).padStart(3, '0')}`;
}

/**
 * 存量迁移：旧版本发起启动确认后项目仍是 planning，但已有在途轮次。
 * 新区义要求发起即 in_progress · startup_confirming，因此把这类项目修正为进行中。
 * 迁移前已通过 VACUUM INTO 备份，返回受影响行数。
 */
function migrateLegacyStartup() {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE projects
       SET status = 'in_progress', updatedAt = ?
       WHERE status = 'planning'
         AND id IN (
           SELECT projectId FROM projectStartupConfirmations
           WHERE round = (SELECT MAX(round) FROM projectStartupConfirmations c2 WHERE c2.projectId = projectStartupConfirmations.projectId)
             AND status = 'pending'
         )
         AND id NOT IN (
           SELECT projectId FROM projectStartupConfirmations
           WHERE round = (SELECT MAX(round) FROM projectStartupConfirmations c2 WHERE c2.projectId = projectStartupConfirmations.projectId)
             AND status = 'rejected'
         )`
    )
    .run(now);
  return Number(result.changes) || 0;
}

/** 幂等补齐启动确认演示数据：责任人仍 pending，项目负责人任务已自动确认。 */
function seedStartupForProject(seed) {
  const project = db
    .prepare('SELECT id, code, name, owner, status FROM projects WHERE name = ?')
    .get(seed.name);
  if (!project) return { status: 'missing', projectName: seed.name };
  const existing = db
    .prepare('SELECT COUNT(*) AS count FROM projectStartupConfirmations WHERE projectId = ?')
    .get(project.id);
  if (Number(existing.count) > 0) {
    return { status: 'exists', project, projectName: seed.name };
  }
  const assignees = db
    .prepare(`SELECT DISTINCT assignee FROM tasks WHERE projectId = ? AND assignee IS NOT NULL AND assignee <> ''`)
    .all(project.id)
    .map((row) => row.assignee)
    .filter(Boolean);
  if (!assignees.length) assignees.push(project.owner);
  const now = new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO projectStartupConfirmations (projectId, taskId, round, ownerName, status, comment, decidedAt, createdAt)
     VALUES (?, NULL, 1, ?, ?, ?, ?, ?)`
  );
  db.exec('BEGIN');
  try {
    for (const name of assignees) {
      const isOwner = name === project.owner;
      insert.run(
        project.id,
        name,
        isOwner ? 'confirmed' : 'pending',
        isOwner ? '项目负责人自动确认' : '',
        isOwner ? now : null,
        now
      );
    }
    if (project.status === 'planning') {
      db.prepare("UPDATE projects SET status = 'in_progress', updatedAt = ? WHERE id = ?").run(
        now,
        project.id
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {
    status: 'created',
    project: { ...project, status: 'in_progress' },
    projectName: seed.name,
    pendingCount: assignees.filter((name) => name !== project.owner).length
  };
}

/** 幂等补齐「进行中 · 变更审批中」演示数据：一条 reviewing 变更 + 待审批节点。 */
function seedReviewingChange(projectName, reason) {
  const project = db
    .prepare('SELECT id, code, name, owner, status, startDate, endDate FROM projects WHERE name = ?')
    .get(projectName);
  if (!project) return { status: 'missing', projectName };
  if (project.status !== 'in_progress') {
    return { status: 'inactive', projectName, statusValue: project.status };
  }
  const reviewing = db
    .prepare("SELECT id, code FROM projectChanges WHERE projectId = ? AND status = 'reviewing'")
    .get(project.id);
  if (reviewing) return { status: 'exists', projectName, code: reviewing.code };

  const now = new Date().toISOString();
  const code = nextChangeCode();
  db.exec('BEGIN');
  try {
    const result = db
      .prepare(
        `INSERT INTO projectChanges
         (projectId, code, status, applicant, reason, impact, notifiers, createdAt)
         VALUES (?, ?, 'reviewing', ?, ?, ?, ?, ?)`
      )
      .run(
        project.id,
        code,
        project.owner,
        reason,
        '客户提出提前交付窗口，需要同步压缩开发与集成测试排期，不影响一期范围。',
        JSON.stringify([project.owner]),
        now
      );
    const changeId = Number(result.lastInsertRowid);
    db.prepare(
      `INSERT INTO projectChangeItems (changeId, type, payload, summary, createdAt)
       VALUES (?, 'project_period', ?, ?, ?)`
    ).run(
      changeId,
      JSON.stringify({
        startDate: offsetDate(20),
        endDate: offsetDate(75),
        previousStartDate: project.startDate,
        previousEndDate: project.endDate
      }),
      `项目周期：${project.startDate || '—'} ~ ${project.endDate || '—'} → 提前至 ${offsetDate(
        20
      )} ~ ${offsetDate(75)}`,
      now
    );
    db.prepare(
      `INSERT INTO projectChangeNodes
       (changeId, roleKey, roleLabel, sequence, reviewers, decision, createdAt, nodeType)
       VALUES (?, 'scadaLead', '工控软件室主任', 1, ?, 'pending', ?, 'approval')`
    ).run(changeId, JSON.stringify(['罗川']), now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { status: 'created', projectName, code };
}

function taskStatus(progress) {
  return progress >= 100 ? 'done' : progress > 0 ? 'in_progress' : 'todo';
}

function weightedProgress(tasks) {
  if (!tasks.length) return 0;
  const totalWeight = tasks.reduce((sum, task) => sum + Math.max(1, Number(task.estimateDays) || 0), 0);
  const weighted = tasks.reduce(
    (sum, task) => sum + Number(task.progress) * Math.max(1, Number(task.estimateDays) || 0),
    0
  );
  return Math.round(weighted / totalWeight);
}

function groupRange(children) {
  const starts = children.map((child) => child.startDate).filter(Boolean).sort();
  const dues = children.map((child) => child.dueDate).filter(Boolean).sort();
  return { startDate: starts[0] ?? null, dueDate: dues[dues.length - 1] ?? null };
}

// 与现有演示数据保持一致：4 个一级任务固定顺序，子任务带日期与进度，日期向上派生
const PROJECT_SEEDS = [
  {
    name: '车间设备巡检移动端应用建设',
    description:
      '面向冲压与装配车间的日常点检场景，建设移动端巡检应用，支持扫码定位设备、离线填写巡检项、异常拍照上报与巡检记录自动归档，替代现有纸质点检表。',
    goal: '覆盖一车间 120 台关键设备的日常点检，单次巡检录入时间由 25 分钟缩短至 12 分钟以内，异常项 30 分钟内可追溯。',
    owner: '顾行',
    status: 'on_hold',
    priority: 'P1',
    createdAt: offsetIso(-46, 10, 20),
    updatedAt: offsetIso(-10, 17, 40),
    tasks: [
      {
        title: '项目立项',
        description: '明确巡检范围、现场约束与一期交付边界。',
        assignee: '陈晨',
        children: [
          {
            title: '需求范围与现场调研',
            description: '走访一车间与装配线，梳理设备台账、巡检项与现有纸质表单。',
            assignee: '顾行',
            estimateDays: 3,
            startDate: offsetDate(-45),
            dueDate: offsetDate(-41),
            progress: 100,
            checkins: [
              {
                progress: 60,
                note: '完成 3 条产线访谈与设备台账核对，整理出 46 项巡检点。',
                createdAt: offsetIso(-43, 16, 0)
              },
              {
                progress: 100,
                note: '调研纪要与需求边界确认，排除非一期范围设备 32 台。',
                createdAt: offsetIso(-41, 17, 30)
              }
            ]
          },
          {
            title: '立项评审与预算确认',
            description: '汇总投入产出与实施计划，完成立项评审。',
            assignee: '陈晨',
            estimateDays: 2,
            startDate: offsetDate(-40),
            dueDate: offsetDate(-38),
            progress: 100,
            checkins: [
              {
                progress: 100,
                note: '立项评审通过，一期预算与人力投入确认。',
                createdAt: offsetIso(-38, 15, 0)
              }
            ]
          }
        ]
      },
      {
        title: '方案设计',
        description: '完成巡检流程、表单模型和移动端交互方案。',
        assignee: '沈悦',
        children: [
          {
            title: '巡检流程与原型设计',
            description: '设计扫码、表单填写、异常上报和记录归档的完整流程。',
            assignee: '沈悦',
            estimateDays: 3,
            startDate: offsetDate(-37),
            dueDate: offsetDate(-33),
            progress: 100,
            checkins: [
              {
                progress: 50,
                note: '主流程原型完成，待确认离线场景的表单暂存方式。',
                createdAt: offsetIso(-35, 17, 0)
              },
              {
                progress: 100,
                note: '巡检流程与交互稿评审通过，补充异常拍照后补录说明。',
                createdAt: offsetIso(-33, 16, 30)
              }
            ]
          },
          {
            title: '移动端技术方案评审',
            description: '确定移动端框架、离线缓存和接口协议方案。',
            assignee: '周扬',
            estimateDays: 2,
            startDate: offsetDate(-32),
            dueDate: offsetDate(-30),
            progress: 100,
            checkins: [
              {
                progress: 100,
                note: '技术方案评审通过，离线同步采用增量队列方案。',
                createdAt: offsetIso(-30, 17, 20)
              }
            ]
          }
        ]
      },
      {
        title: '代码开发',
        description: '按巡检表单、后端接口与离线同步三块推进。',
        assignee: '林一',
        children: [
          {
            title: '移动端巡检表单开发',
            description: '完成设备扫码、巡检项分组、拍照上传与异常项联动校验。',
            assignee: '林一',
            estimateDays: 6,
            startDate: offsetDate(-29),
            dueDate: offsetDate(1),
            progress: 55,
            checkins: [
              {
                progress: 30,
                note: '设备扫码、巡检项分组与拍照上传已完成。',
                createdAt: offsetIso(-22, 18, 0)
              },
              {
                progress: 55,
                note: '表单主流程完成 55%，异常项联动校验待补充；项目暂停后进度冻结。',
                createdAt: offsetIso(-10, 17, 30)
              }
            ]
          },
          {
            title: '后端巡检数据接口开发',
            description: '提供设备台账、巡检记录、异常上报与附件上传接口。',
            assignee: '周扬',
            estimateDays: 5,
            startDate: offsetDate(-25),
            dueDate: offsetDate(3),
            progress: 40,
            checkins: [
              {
                progress: 20,
                note: '设备台账与巡检记录接口完成基础 CRUD。',
                createdAt: offsetIso(-19, 16, 0)
              },
              {
                progress: 40,
                note: '异常上报接口联调通过，附件签名与权限校验待补。',
                createdAt: offsetIso(-10, 17, 0)
              }
            ]
          },
          {
            title: '离线缓存与同步机制',
            description: '实现断网填写、本地暂存与恢复网络后的增量同步。',
            assignee: '林一',
            estimateDays: 4,
            startDate: offsetDate(2),
            dueDate: offsetDate(12),
            progress: 0
          }
        ]
      },
      {
        title: '集成测试',
        description: '完成接口联调、现场回归与灰度验收。',
        assignee: '顾行',
        children: [
          {
            title: '现场联调与回归测试',
            description: '在车间现场验证扫码、离线填写和异常上报全链路。',
            assignee: '顾行',
            estimateDays: 4,
            startDate: offsetDate(5),
            dueDate: offsetDate(10),
            progress: 0
          },
          {
            title: '灰度上线与验收',
            description: '选取一条产线灰度试用，收集点检员反馈后完成验收。',
            assignee: '顾行',
            estimateDays: 2,
            startDate: offsetDate(12),
            dueDate: offsetDate(15),
            progress: 0
          }
        ]
      }
    ]
  },
  {
    name: '园区能耗分析平台一期建设',
    description:
      '打通园区电、水、气三类计量表数据，建设能耗采集与分项分析平台，先覆盖 A/B 两栋厂房与动力站，为后续能耗考核与节能改造提供数据底座。',
    goal: '完成 86 块计量表接入，实现日/周能耗分项统计与异常用能预警，月度能耗报表自动生成。',
    owner: '周扬',
    status: 'aborted',
    priority: 'P2',
    createdAt: offsetIso(-125, 9, 50),
    updatedAt: offsetIso(-70, 16, 20),
    tasks: [
      {
        title: '项目立项',
        description: '盘点园区计量表现状，确认一期接入范围与预算。',
        assignee: '周扬',
        children: [
          {
            title: '能耗现状盘点与接入清单',
            description: '核对电、水、气计量表台账，标记可接入与需改造表计。',
            assignee: '周扬',
            estimateDays: 3,
            startDate: offsetDate(-120),
            dueDate: offsetDate(-116),
            progress: 100,
            checkins: [
              {
                progress: 60,
                note: '完成 A/B 两栋厂房与动力站表计盘点，整理 92 块待接入表计。',
                createdAt: offsetIso(-118, 17, 0)
              },
              {
                progress: 100,
                note: '接入清单确认，一期范围收敛到 86 块计量表。',
                createdAt: offsetIso(-116, 16, 30)
              }
            ]
          },
          {
            title: '一期立项评审',
            description: '按接入范围与数据口径完成立项决策。',
            assignee: '陈晨',
            estimateDays: 2,
            startDate: offsetDate(-115),
            dueDate: offsetDate(-113),
            progress: 100,
            checkins: [
              {
                progress: 100,
                note: '一期立项评审通过，采集改造与平台开发预算确认。',
                createdAt: offsetIso(-113, 15, 10)
              }
            ]
          }
        ]
      },
      {
        title: '方案设计',
        description: '设计计量表接入方式和能耗分项统计口径。',
        assignee: '周扬',
        children: [
          {
            title: '计量表接入方案设计',
            description: '确定网关选型、通信协议与采集频率。',
            assignee: '周扬',
            estimateDays: 3,
            startDate: offsetDate(-112),
            dueDate: offsetDate(-108),
            progress: 100,
            checkins: [
              {
                progress: 50,
                note: '完成网关选型与 Modbus 采集方案草案。',
                createdAt: offsetIso(-110, 17, 20)
              },
              {
                progress: 100,
                note: '接入方案定稿，明确 15 分钟采集频率与断点续传策略。',
                createdAt: offsetIso(-108, 16, 0)
              }
            ]
          },
          {
            title: '能耗分项口径评审',
            description: '确认按楼栋、车间、设备三级分项统计口径。',
            assignee: '陈晨',
            estimateDays: 2,
            startDate: offsetDate(-107),
            dueDate: offsetDate(-105),
            progress: 100,
            checkins: [
              {
                progress: 100,
                note: '分项口径评审通过，照明、动力与空调三类分项明确。',
                createdAt: offsetIso(-105, 17, 10)
              }
            ]
          }
        ]
      },
      {
        title: '代码开发',
        description: '建设能耗采集服务、分析接口与报表导出能力。',
        assignee: '周扬',
        children: [
          {
            title: '能耗采集服务开发',
            description: '接入园区网关，完成表计数据解析、清洗与入库。',
            assignee: '周扬',
            estimateDays: 8,
            startDate: offsetDate(-94),
            dueDate: offsetDate(-75),
            progress: 100,
            checkins: [
              {
                progress: 45,
                note: '完成 3 个网关接入与电表数据解析，水表协议适配中。',
                createdAt: offsetIso(-86, 18, 0)
              },
              {
                progress: 80,
                note: '水、气表数据接入完成，开始做异常值清洗。',
                createdAt: offsetIso(-79, 17, 30)
              },
              {
                progress: 100,
                note: '采集服务上线测试环境，86 块表计数据入库稳定。',
                createdAt: offsetIso(-75, 16, 40)
              }
            ]
          },
          {
            title: '能耗分析接口开发',
            description: '提供分项统计、趋势查询与异常用能判定接口。',
            assignee: '周扬',
            estimateDays: 7,
            startDate: offsetDate(-80),
            dueDate: offsetDate(-55),
            progress: 50,
            checkins: [
              {
                progress: 25,
                note: '完成分项统计基础查询，趋势聚合逻辑调试中。',
                createdAt: offsetIso(-74, 17, 0)
              },
              {
                progress: 50,
                note: '日/周分项统计接口完成 50%；项目中止后未继续推进。',
                createdAt: offsetIso(-70, 16, 0)
              }
            ]
          },
          {
            title: '能耗报表导出开发',
            description: '生成月度能耗报表，支持按楼栋与分项导出。',
            assignee: '林一',
            estimateDays: 5,
            startDate: offsetDate(-74),
            dueDate: offsetDate(-45),
            progress: 10,
            checkins: [
              {
                progress: 10,
                note: '完成报表模板与字段映射，导出任务调度尚未实现。',
                createdAt: offsetIso(-70, 15, 40)
              }
            ]
          }
        ]
      },
      {
        title: '集成测试',
        description: '完成计量表联调、数据核对与试运行验收。',
        assignee: '顾行',
        children: [
          {
            title: '计量表联调与数据核对',
            description: '逐表核对采集值与现场读数，验证异常告警。',
            assignee: '顾行',
            estimateDays: 4,
            startDate: offsetDate(-60),
            dueDate: offsetDate(-45),
            progress: 0
          },
          {
            title: '试运行与验收',
            description: '在动力站试运行两周后组织业务验收。',
            assignee: '顾行',
            estimateDays: 2,
            startDate: offsetDate(-40),
            dueDate: offsetDate(-20),
            progress: 0
          }
        ]
      }
    ]
  },
  {
    name: '客户服务知识库 2.0 上线',
    description:
      '整合客服工单、产品手册与常见问题，建设统一知识库与检索问答入口，让一线客服在一个页面内完成知识查找、答案引用与工单回复，减少重复咨询和口头经验依赖。',
    goal: '覆盖 6 类高频客服场景，知识检索命中率提升至 85%，首次响应平均时长降低 30%。',
    owner: '陈晨',
    status: 'completed',
    priority: 'P2',
    createdAt: offsetIso(-150, 9, 40),
    completedAt: offsetIso(-34, 16, 30),
    updatedAt: offsetIso(-34, 16, 30),
    tasks: [
      {
        title: '项目立项',
        description: '梳理客服高频问题与知识缺口，确认一期建设范围。',
        assignee: '陈晨',
        children: [
          {
            title: '客服场景与知识梳理',
            description: '盘点工单高频问题、现有手册与坐席经验，形成知识清单。',
            assignee: '苏禾',
            estimateDays: 3,
            startDate: offsetDate(-145),
            dueDate: offsetDate(-141),
            progress: 100,
            checkins: [
              {
                progress: 60,
                note: '完成近三个月工单抽样与高频问题归类，整理 128 条候选知识。',
                createdAt: offsetIso(-143, 15, 30)
              },
              {
                progress: 100,
                note: '知识清单与一期范围确认，聚焦 6 类高频客服场景。',
                createdAt: offsetIso(-141, 17, 0)
              }
            ]
          },
          {
            title: '立项与范围评审',
            description: '按知识覆盖范围与投入产出完成立项决策。',
            assignee: '陈晨',
            estimateDays: 2,
            startDate: offsetDate(-140),
            dueDate: offsetDate(-138),
            progress: 100,
            checkins: [
              {
                progress: 100,
                note: '立项评审通过，一期知识库与检索入口范围确认。',
                createdAt: offsetIso(-138, 16, 20)
              }
            ]
          }
        ]
      },
      {
        title: '方案设计',
        description: '设计知识分类、检索方式和客服工作台交互。',
        assignee: '沈悦',
        children: [
          {
            title: '知识分类与检索方案设计',
            description: '确定知识分类层级、标签规则与关键词检索方案。',
            assignee: '沈悦',
            estimateDays: 3,
            startDate: offsetDate(-137),
            dueDate: offsetDate(-133),
            progress: 100,
            checkins: [
              {
                progress: 50,
                note: '完成知识分类树与标签规则草案，检索排序策略待评审。',
                createdAt: offsetIso(-135, 17, 0)
              },
              {
                progress: 100,
                note: '分类与检索方案定稿，补充同义词与热门问题权重规则。',
                createdAt: offsetIso(-133, 16, 40)
              }
            ]
          },
          {
            title: '技术方案评审',
            description: '确认知识库存储、检索服务与工作台集成方式。',
            assignee: '周扬',
            estimateDays: 2,
            startDate: offsetDate(-132),
            dueDate: offsetDate(-130),
            progress: 100,
            checkins: [
              {
                progress: 100,
                note: '技术方案评审通过，检索服务采用独立索引并预留增量同步。',
                createdAt: offsetIso(-130, 17, 10)
              }
            ]
          }
        ]
      },
      {
        title: '代码开发',
        description: '建设知识库服务、检索推荐前端与移动端问答入口。',
        assignee: '林一',
        children: [
          {
            title: '知识库后端服务开发',
            description: '完成知识条目管理、版本记录、标签与检索接口。',
            assignee: '周扬',
            estimateDays: 6,
            startDate: offsetDate(-129),
            dueDate: offsetDate(-119),
            progress: 100,
            checkins: [
              {
                progress: 40,
                note: '知识条目模型与基础管理接口完成。',
                createdAt: offsetIso(-124, 17, 30)
              },
              {
                progress: 80,
                note: '标签、版本记录与检索接口联调通过。',
                createdAt: offsetIso(-121, 16, 20)
              },
              {
                progress: 100,
                note: '知识库服务开发完成，128 条一期知识完成导入校验。',
                createdAt: offsetIso(-119, 17, 0)
              }
            ]
          },
          {
            title: '检索与推荐前端开发',
            description: '完成客服工作台知识检索、答案引用与推荐区域。',
            assignee: '林一',
            estimateDays: 5,
            startDate: offsetDate(-121),
            dueDate: offsetDate(-111),
            progress: 100,
            checkins: [
              {
                progress: 50,
                note: '检索结果列表与分类筛选完成，答案引用交互开发中。',
                createdAt: offsetIso(-116, 17, 20)
              },
              {
                progress: 100,
                note: '工作台检索与推荐区域开发完成，支持一键引用到工单回复。',
                createdAt: offsetIso(-111, 16, 50)
              }
            ]
          },
          {
            title: '移动端问答入口开发',
            description: '在移动客服端提供知识搜索与快捷问答入口。',
            assignee: '林一',
            estimateDays: 6,
            startDate: offsetDate(-118),
            dueDate: offsetDate(-101),
            progress: 100,
            checkins: [
              {
                progress: 60,
                note: '移动端搜索入口与历史记录完成，热门问题卡片调试中。',
                createdAt: offsetIso(-108, 15, 40)
              },
              {
                progress: 100,
                note: '移动端问答入口开发完成，与工作台检索服务完成联调。',
                createdAt: offsetIso(-101, 17, 10)
              }
            ]
          }
        ]
      },
      {
        title: '集成测试',
        description: '完成全量知识导入、回归测试与灰度验收。',
        assignee: '顾行',
        children: [
          {
            title: '全量知识导入与回归测试',
            description: '导入一期知识并验证检索命中、权限与答案引用链路。',
            assignee: '顾行',
            estimateDays: 4,
            startDate: offsetDate(-90),
            dueDate: offsetDate(-60),
            progress: 100,
            checkins: [
              {
                progress: 50,
                note: '完成 6 类场景回归，检索命中率 78%，补齐 12 条缺失知识。',
                createdAt: offsetIso(-72, 16, 30)
              },
              {
                progress: 100,
                note: '全量回归通过，检索命中率达到 87%，无阻塞缺陷。',
                createdAt: offsetIso(-60, 17, 20)
              }
            ]
          },
          {
            title: '灰度上线与验收',
            description: '在两个客服班组灰度试用后完成业务验收。',
            assignee: '顾行',
            estimateDays: 3,
            startDate: offsetDate(-50),
            dueDate: offsetDate(-35),
            progress: 100,
            checkins: [
              {
                progress: 60,
                note: '两个班组灰度一周，知识引用率稳步提升。',
                createdAt: offsetIso(-42, 16, 10)
              },
              {
                progress: 100,
                note: '业务验收通过，首次响应平均时长下降 32%，项目交付完成。',
                createdAt: offsetIso(-35, 17, 30)
              }
            ]
          }
        ]
      }
    ]
  },
  {
    name: '供应链协同平台一期建设',
    description:
      '面向采购与仓储协同场景，建设供应商准入、订单协同与到货预约平台，打通采购计划、供应商门户和仓储收货三个环节，减少线下邮件与表格对账。',
    goal: '一期覆盖 40 家核心供应商，订单协同处理时长降低 40%，到货预约准确率达到 90%。',
    owner: '陈晨',
    status: 'planning',
    priority: 'P1',
    createdAt: offsetIso(-7, 10, 0),
    updatedAt: offsetIso(-7, 10, 0),
    tasks: [
      {
        title: '项目立项',
        description: '梳理供应商协同现状，确认一期范围与投入。',
        assignee: '陈晨',
        children: [
          {
            title: '供应商协同需求调研',
            description: '访谈采购、仓储与核心供应商，梳理订单协同和到货预约流程。',
            assignee: '陈晨',
            estimateDays: 3,
            startDate: offsetDate(5),
            dueDate: offsetDate(9),
            progress: 0
          },
          {
            title: '一期立项与范围评审',
            description: '确认一期供应商范围、功能边界与实施计划。',
            assignee: '陈晨',
            estimateDays: 2,
            startDate: offsetDate(10),
            dueDate: offsetDate(12),
            progress: 0
          }
        ]
      },
      {
        title: '方案设计',
        description: '设计供应商准入流程、订单协同接口与门户交互。',
        assignee: '林一',
        children: [
          {
            title: '供应商准入流程设计',
            description: '完成准入资料、审核节点和供应商分级规则设计。',
            assignee: '林一',
            estimateDays: 4,
            startDate: offsetDate(13),
            dueDate: offsetDate(18),
            progress: 0
          },
          {
            title: '订单协同接口方案评审',
            description: '确认采购订单下发、变更回传和到货预约接口协议。',
            assignee: '林一',
            estimateDays: 4,
            startDate: offsetDate(19),
            dueDate: offsetDate(22),
            progress: 0
          }
        ]
      },
      {
        title: '代码开发',
        description: '建设供应商门户与订单协同服务。',
        assignee: '周扬',
        children: [
          {
            title: '供应商门户开发',
            description: '完成供应商注册、订单查看与到货预约页面。',
            assignee: '周扬',
            estimateDays: 7,
            startDate: offsetDate(23),
            dueDate: offsetDate(34),
            progress: 0
          },
          {
            title: '订单协同服务开发',
            description: '完成订单下发、变更回传与预约校验服务。',
            assignee: '周扬',
            estimateDays: 7,
            startDate: offsetDate(35),
            dueDate: offsetDate(45),
            progress: 0
          }
        ]
      },
      {
        title: '集成测试',
        description: '完成供应链全链路联调与灰度验收。',
        assignee: '顾行',
        children: [
          {
            title: '供应链全链路联调',
            description: '验证采购计划、供应商门户和仓储收货的完整链路。',
            assignee: '顾行',
            estimateDays: 5,
            startDate: offsetDate(46),
            dueDate: offsetDate(51),
            progress: 0
          },
          {
            title: '灰度上线与验收',
            description: '选取 5 家供应商灰度试用后完成业务验收。',
            assignee: '顾行',
            estimateDays: 4,
            startDate: offsetDate(52),
            dueDate: offsetDate(55),
            progress: 0
          }
        ]
      }
    ]
  },
  {
    name: '质量体系数字化看板上线',
    description:
      '将质量目标、过程审核和问题关闭情况集中到统一看板，按部门与产线展示质量指标趋势，支撑月度质量例会和现场改进跟踪。',
    goal: '覆盖 8 个生产部门的质量指标，月度质量例会准备时间缩短 50%，问题闭环率提升至 95%。',
    owner: '陈晨',
    status: 'planning',
    priority: 'P2',
    createdAt: offsetIso(-5, 14, 20),
    updatedAt: offsetIso(-5, 14, 20),
    tasks: [
      {
        title: '项目立项',
        description: '盘点质量指标与数据来源，确认看板一期范围。',
        assignee: '陈晨',
        children: [
          {
            title: '质量指标与数据源盘点',
            description: '梳理质量目标、过程审核和问题闭环指标及现有数据来源。',
            assignee: '陈晨',
            estimateDays: 3,
            startDate: offsetDate(3),
            dueDate: offsetDate(7),
            progress: 0
          },
          {
            title: '一期立项评审',
            description: '确认看板覆盖部门、指标清单与实施排期。',
            assignee: '陈晨',
            estimateDays: 2,
            startDate: offsetDate(8),
            dueDate: offsetDate(10),
            progress: 0
          }
        ]
      },
      {
        title: '方案设计',
        description: '设计看板指标布局、下钻路径与数据口径。',
        assignee: '陈晨',
        children: [
          {
            title: '看板指标与布局设计',
            description: '完成部门总览、产线明细和问题趋势的页面布局。',
            assignee: '陈晨',
            estimateDays: 4,
            startDate: offsetDate(11),
            dueDate: offsetDate(16),
            progress: 0
          },
          {
            title: '质量数据口径评审',
            description: '确认指标计算公式、统计周期和部门归属规则。',
            assignee: '陈晨',
            estimateDays: 3,
            startDate: offsetDate(17),
            dueDate: offsetDate(20),
            progress: 0
          }
        ]
      },
      {
        title: '代码开发',
        description: '建设质量数据采集服务与看板前端。',
        assignee: '陈晨',
        children: [
          {
            title: '质量数据采集服务开发',
            description: '完成质量数据抽取、指标计算与缓存服务。',
            assignee: '陈晨',
            estimateDays: 8,
            startDate: offsetDate(21),
            dueDate: offsetDate(32),
            progress: 0
          },
          {
            title: '质量看板前端开发',
            description: '完成部门总览、产线明细与问题趋势页面。',
            assignee: '陈晨',
            estimateDays: 8,
            startDate: offsetDate(33),
            dueDate: offsetDate(42),
            progress: 0
          }
        ]
      },
      {
        title: '集成测试',
        description: '完成指标核对、回归测试与上线验收。',
        assignee: '陈晨',
        children: [
          {
            title: '指标核对与回归测试',
            description: '逐项核对指标计算结果并验证看板下钻链路。',
            assignee: '陈晨',
            estimateDays: 4,
            startDate: offsetDate(43),
            dueDate: offsetDate(47),
            progress: 0
          },
          {
            title: '上线验收',
            description: '质量例会试用后完成业务验收。',
            assignee: '陈晨',
            estimateDays: 3,
            startDate: offsetDate(48),
            dueDate: offsetDate(50),
            progress: 0
          }
        ]
      }
    ]
  },
  {
    name: '设备预测性维护平台一期建设',
    description:
      '面向关键机加工与装配设备建设预测性维护平台，采集振动、温度与运行时长，建立异常预警与检修工单联动，减少非计划停机。',
    goal: '覆盖 45 台关键设备，异常预警提前 48 小时触达，非计划停机时长下降 20%。',
    owner: '陈晨',
    status: 'in_progress',
    priority: 'P1',
    createdAt: offsetIso(-12, 9, 30),
    updatedAt: offsetIso(-1, 16, 20),
    tasks: [
      {
        title: '项目立项',
        description: '确认设备范围、数据采集方式与一期交付边界。',
        assignee: '陈晨',
        children: [
          {
            title: '设备清单与采集方案调研',
            description: '梳理关键设备清单，确认传感器安装与数据回传条件。',
            assignee: '林一',
            estimateDays: 4,
            startDate: offsetDate(-11),
            dueDate: offsetDate(-7),
            progress: 70
          },
          {
            title: '一期范围与预算评审',
            description: '按设备范围与投入产出完成一期立项评审。',
            assignee: '陈晨',
            estimateDays: 2,
            startDate: offsetDate(-6),
            dueDate: offsetDate(-4),
            progress: 100
          }
        ]
      },
      {
        title: '平台开发',
        description: '建设数据采集、预警规则与检修工单联动能力。',
        assignee: '周扬',
        children: [
          {
            title: '采集服务与预警规则开发',
            description: '实现设备数据接入、阈值与趋势预警规则。',
            assignee: '周扬',
            estimateDays: 8,
            startDate: offsetDate(-3),
            dueDate: offsetDate(6),
            progress: 30
          },
          {
            title: '预警与工单联调',
            description: '打通预警推送与检修工单创建，完成现场联调。',
            assignee: '陈晨',
            estimateDays: 5,
            startDate: offsetDate(7),
            dueDate: offsetDate(12),
            progress: 0
          }
        ]
      }
    ]
  }
];

function insertTask(projectId, parentId, task, priority, fallbackCreatedAt, sortOrder) {
  const progress = Math.min(100, Math.max(0, Number(task.progress) || 0));
  const assignees = JSON.stringify([task.assignee]);
  const lastCheckinAt = (task.checkins || []).at(-1)?.createdAt;
  const updatedAt = task.updatedAt || lastCheckinAt || fallbackCreatedAt;
  const result = db
    .prepare(
      `INSERT INTO tasks
       (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate,
        progress, status, blocked, blocker, sortOrder, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?, ?)`
    )
    .run(
      projectId,
      parentId,
      task.title,
      task.description || '',
      task.assignee,
      assignees,
      priority,
      Number(task.estimateDays) || 1,
      task.startDate || null,
      task.dueDate || null,
      progress,
      taskStatus(progress),
      sortOrder,
      fallbackCreatedAt,
      updatedAt
    );
  const taskId = Number(result.lastInsertRowid);
  const insertCheckin = db.prepare(
    `INSERT INTO checkins (taskId, progress, previousProgress, note, blocker, author, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  let previous = 0;
  for (const checkin of task.checkins || []) {
    const value = Math.min(100, Math.max(0, Number(checkin.progress) || 0));
    insertCheckin.run(
      taskId,
      value,
      checkin.previousProgress ?? previous,
      checkin.note || '',
      checkin.blocker || '',
      checkin.author || task.assignee,
      checkin.createdAt
    );
    previous = value;
  }
  return taskId;
}

function insertProject(seed) {
  const code = nextProjectCode();
  const result = db
    .prepare(
      `INSERT INTO projects
       (code, name, description, goal, requirementId, mergedRequirementIds, owner, status, completedAt, priority,
        startDate, endDate, documents, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, NULL, '[]', ?, ?, ?, ?, NULL, NULL, '[]', ?, ?)`
    )
    .run(
      code,
      seed.name,
      seed.description,
      seed.goal,
      seed.owner,
      seed.status,
      seed.completedAt || null,
      seed.priority,
      seed.createdAt,
      seed.updatedAt
    );
  const projectId = Number(result.lastInsertRowid);

  seed.tasks.forEach((group, index) => {
    const leaves = group.children;
    const range = groupRange(leaves);
    const progress = weightedProgress(leaves);
    const parentId = insertTask(
      projectId,
      null,
      {
        ...group,
        startDate: range.startDate,
        dueDate: range.dueDate,
        progress,
        estimateDays: leaves.reduce((sum, child) => sum + (Number(child.estimateDays) || 1), 0),
        updatedAt: seed.updatedAt
      },
      seed.priority,
      seed.createdAt,
      index + 1
    );
    leaves.forEach((leaf, leafIndex) => {
      insertTask(projectId, parentId, leaf, seed.priority, seed.createdAt, leafIndex + 1);
    });
  });

  // 项目起止日期由任务派生，与 recalcProjectDates 保持一致
  const range = db
    .prepare(
      `SELECT MIN(startDate) AS startDate, MAX(dueDate) AS endDate
       FROM tasks WHERE projectId = ?`
    )
    .get(projectId);
  db.prepare('UPDATE projects SET startDate = ?, endDate = ?, updatedAt = ? WHERE id = ?').run(
    range.startDate || null,
    range.endDate || null,
    seed.updatedAt,
    projectId
  );

  return { id: projectId, code, name: seed.name, status: seed.status };
}

function descendantLeaves(node) {
  return node.children?.length ? node.children.flatMap(descendantLeaves) : [node];
}

function insertTaskTree(projectId, node, priority, fallbackCreatedAt, parentId, sortOrder) {
  const leaves = descendantLeaves(node);
  const hasChildren = Boolean(node.children?.length);
  const data = hasChildren
    ? {
        ...node,
        ...groupRange(leaves),
        progress: weightedProgress(leaves),
        estimateDays: leaves.reduce((sum, child) => sum + (Number(child.estimateDays) || 1), 0),
        updatedAt: fallbackCreatedAt
      }
    : node;
  const taskId = insertTask(projectId, parentId, data, priority, fallbackCreatedAt, sortOrder);
  if (hasChildren) {
    node.children.forEach((child, index) => {
      insertTaskTree(projectId, child, priority, fallbackCreatedAt, taskId, index + 1);
    });
  }
  return taskId;
}

// 与 server/domain.js 的 recalcProjectDates 保持一致：项目周期由任务日期派生
function recalcProjectFromTasks(projectId, updatedAt) {
  const rows = db.prepare('SELECT startDate, dueDate FROM tasks WHERE projectId = ?').all(projectId);
  let startDate = null;
  let endDate = null;
  for (const row of rows) {
    if (row.startDate && (!startDate || row.startDate < startDate)) startDate = row.startDate;
    if (row.dueDate && (!endDate || row.dueDate > endDate)) endDate = row.dueDate;
  }
  db.prepare('UPDATE projects SET startDate = ?, endDate = ?, updatedAt = ? WHERE id = ?').run(
    startDate,
    endDate,
    updatedAt,
    projectId
  );
  return { startDate, endDate };
}

const DASHBOARD_PROJECT_NAME = '审批中心消息聚合 2.0';
const DASHBOARD_TASK_GROUP = {
  title: '客户交付与运维待办',
  description: '工作台本周、本月与逾期待办演示，挂在项目交付与运维阶段。',
  assignee: '陈晨',
  children: [
    {
      title: '本周交付跟进',
      description: '本周需要跟进的客户反馈与交付事项。',
      assignee: '陈晨',
      children: [
        {
          title: '客户反馈周报整理与回复',
          description: '汇总本周客户反馈，整理回复口径并同步给客服班组。',
          assignee: '陈晨',
          estimateDays: 2,
          startDate: offsetDate(-5),
          dueDate: offsetDate(0),
          progress: 40
        },
        {
          title: '审批流异常工单回访',
          description: '回访审批流异常工单用户，确认问题是否恢复并补充记录。',
          assignee: '陈晨',
          estimateDays: 2,
          startDate: offsetDate(-2),
          dueDate: offsetDate(1),
          progress: 0
        },
        {
          title: '消息聚合规则补充说明',
          description: '补充消息聚合规则说明，降低客服与业务方的理解偏差。',
          assignee: '陈晨',
          estimateDays: 2,
          startDate: offsetDate(-1),
          dueDate: offsetDate(2),
          progress: 20
        },
        {
          title: '本周运营数据核对',
          description: '核对本周消息触达、已读与审批处理数据，输出周报口径。',
          assignee: '陈晨',
          estimateDays: 2,
          startDate: offsetDate(1),
          dueDate: offsetDate(4),
          progress: 0
        }
      ]
    },
    {
      title: '本月计划跟进',
      description: '本月内需要完成但不落在本周的交付与运营事项。',
      assignee: '陈晨',
      children: [
        {
          title: '11 月版本发布计划确认',
          description: '确认 11 月版本发布范围、依赖与灰度窗口。',
          assignee: '陈晨',
          estimateDays: 3,
          startDate: offsetDate(2),
          dueDate: offsetDate(8),
          progress: 0
        },
        {
          title: '多端消息同步压测准备',
          description: '准备多端消息同步压测方案、测试账号与监控指标。',
          assignee: '陈晨',
          estimateDays: 3,
          startDate: offsetDate(6),
          dueDate: offsetDate(14),
          progress: 0
        },
        {
          title: '免打扰策略运营配置',
          description: '梳理免打扰时段规则，完成运营配置并验证生效。',
          assignee: '陈晨',
          estimateDays: 3,
          startDate: offsetDate(12),
          dueDate: offsetDate(20),
          progress: 0
        },
        {
          title: '11 月客户满意度复盘',
          description: '汇总 11 月客户满意度数据，输出复盘结论与改进项。',
          assignee: '陈晨',
          estimateDays: 3,
          startDate: offsetDate(16),
          dueDate: offsetDate(26),
          progress: 0
        }
      ]
    },
    {
      title: '逾期补做',
      description: '已经逾期但仍需补做完成的事项。',
      assignee: '陈晨',
      children: [
        {
          title: '客户工单升级路径复盘',
          description: '复盘客户工单升级路径，补齐遗漏的处理节点。',
          assignee: '陈晨',
          estimateDays: 2,
          startDate: offsetDate(-15),
          dueDate: offsetDate(-5),
          progress: 30
        },
        {
          title: '消息订阅权限差异核对',
          description: '核对各业务角色的消息订阅权限差异，输出调整清单。',
          assignee: '陈晨',
          estimateDays: 2,
          startDate: offsetDate(-9),
          dueDate: offsetDate(-3),
          progress: 50
        }
      ]
    }
  ]
};

function seedDashboardTasks() {
  const project = db
    .prepare('SELECT id, code, name, status, owner FROM projects WHERE name = ?')
    .get(DASHBOARD_PROJECT_NAME);
  if (!project) {
    return { status: 'missing', projectName: DASHBOARD_PROJECT_NAME };
  }
  if (project.status !== 'in_progress') {
    return { status: 'inactive', project, projectName: DASHBOARD_PROJECT_NAME };
  }
  const existing = db
    .prepare('SELECT id FROM tasks WHERE projectId = ? AND title = ?')
    .get(project.id, DASHBOARD_TASK_GROUP.title);
  if (existing) {
    return { status: 'exists', project, projectName: DASHBOARD_PROJECT_NAME };
  }

  const now = new Date().toISOString();
  const maxSort = db
    .prepare('SELECT MAX(sortOrder) AS value FROM tasks WHERE projectId = ? AND parentId IS NULL')
    .get(project.id).value;
  const topId = insertTaskTree(
    project.id,
    DASHBOARD_TASK_GROUP,
    'P1',
    now,
    null,
    Number(maxSort || 0) + 1
  );
  const dates = recalcProjectFromTasks(project.id, now);
  return {
    status: 'created',
    project,
    projectName: DASHBOARD_PROJECT_NAME,
    taskId: topId,
    leafCount: descendantLeaves(DASHBOARD_TASK_GROUP).length,
    dates
  };
}

console.log('== 造数前项目状态分布 ==');
console.log(statusCounts());

const backupPath = backupDatabase();
console.log(`数据库已备份：${path.relative(rootDir, backupPath)}`);

const migratedRows = migrateLegacyStartup();
console.log(`存量迁移：planning 且有在途启动确认的项目修正为 in_progress，影响 ${migratedRows} 行。`);

const existingNames = new Set(db.prepare('SELECT name FROM projects').all().map((row) => row.name));
const created = [];
const skipped = [];
let dashboardResult = null;

db.exec('BEGIN');
try {
  for (const seed of PROJECT_SEEDS) {
    if (existingNames.has(seed.name)) {
      skipped.push(seed.name);
      continue;
    }
    created.push(insertProject(seed));
  }
  dashboardResult = seedDashboardTasks();
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

console.log('== 本次执行结果 ==');
for (const project of created) {
  console.log(`新增：${project.code} ${project.name}（${project.status}）`);
}
for (const name of skipped) {
  console.log(`跳过已存在项目：${name}`);
}
if (dashboardResult?.status === 'created') {
  console.log(
    `新增工作台待办：${dashboardResult.project.code} ${dashboardResult.projectName} · ` +
      `一级任务「${DASHBOARD_TASK_GROUP.title}」· ${dashboardResult.leafCount} 条叶子任务 · ` +
      `项目周期 ${dashboardResult.dates.startDate} ~ ${dashboardResult.dates.endDate}`
  );
} else if (dashboardResult?.status === 'exists') {
  console.log(`跳过已存在工作台待办：${dashboardResult.projectName}`);
} else if (dashboardResult?.status === 'inactive') {
  console.log(`跳过工作台待办：${dashboardResult.projectName} 当前不是进行中项目`);
} else if (dashboardResult?.status === 'missing') {
  console.log(`跳过工作台待办：未找到项目 ${dashboardResult.projectName}`);
}

// 启动确认 / 变更审批演示数据（各函数内部幂等，单独事务）
const startupSeedResult = seedStartupForProject({ name: '设备预测性维护平台一期建设' });
if (startupSeedResult.status === 'created') {
  console.log(
    `启动确认演示：${startupSeedResult.projectName} · 第 1 轮 · 负责人已自动确认，待确认 ${startupSeedResult.pendingCount} 人（进行中 · 启动确认中）`
  );
} else {
  console.log(`启动确认演示：${startupSeedResult.projectName} 已存在记录或项目不可用，跳过`);
}
const reviewingSeedResult = seedReviewingChange(
  DASHBOARD_PROJECT_NAME,
  '客户要求提前两周交付关键看板，申请调整项目周期'
);
if (reviewingSeedResult.status === 'created') {
  console.log(
    `变更审批演示：${reviewingSeedResult.projectName} · ${reviewingSeedResult.code} · 1 个待审批节点（进行中 · 变更审批中）`
  );
} else {
  console.log(`变更审批演示：${reviewingSeedResult.projectName} 已有 reviewing 变更或项目不可用，跳过`);
}

if (!created.length) console.log('没有需要新增的项目，脚本已幂等退出。');

console.log('== 造数后项目状态分布 ==');
console.log(statusCounts());
console.log('== 造数后项目状态 / 子状态分布 ==');
const distribution = db
  .prepare(
    `SELECT p.status,
       CASE
         WHEN p.status = 'in_progress' AND EXISTS (
           SELECT 1 FROM projectStartupConfirmations s
           WHERE s.projectId = p.id AND s.status = 'pending'
             AND s.round = (SELECT MAX(round) FROM projectStartupConfirmations c WHERE c.projectId = p.id)
         ) AND NOT EXISTS (
           SELECT 1 FROM projectStartupConfirmations s
           WHERE s.projectId = p.id AND s.status = 'rejected'
             AND s.round = (SELECT MAX(round) FROM projectStartupConfirmations c WHERE c.projectId = p.id)
         ) THEN 'startup_confirming'
         WHEN p.status IN ('in_progress','on_hold') AND EXISTS (
           SELECT 1 FROM projectChanges ch WHERE ch.projectId = p.id AND ch.status = 'reviewing'
         ) THEN 'change_reviewing'
         WHEN p.status IN ('in_progress','on_hold') THEN 'running'
         ELSE '(空)'
       END AS subState,
       COUNT(*) AS count
     FROM projects p
     GROUP BY p.status, subState
     ORDER BY p.status, subState`
  )
  .all();
for (const row of distribution) {
  console.log(`${row.status} · ${row.subState}：${row.count}`);
}

db.close();
