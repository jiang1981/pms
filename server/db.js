import fs from 'node:fs';
import path from 'node:path';
import sqlite3Wasm from 'node-sqlite3-wasm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  offsetDate,
  offsetIso,
  toDateStr
} from './date.js';
import {
  defaultSteps,
  migrateDefaultFlowChains,
  migrateDefaultReviewersColumn,
  migrateRosterRoleColumns,
  seedFlowSteps
} from './flow-config.js';
import {
  seedRbac,
  upgradeRbacGrants,
  alignRoleCatalog,
  convergeVisibilityGrants,
  grantRequirementReview,
  migrateRoleDataScopes,
  retirePermissions,
  retirePersonalViewAll,
  dropMemberRoleColumn,
  MEMBER_TEAMS,
  MEMBER_DEPARTMENTS
} from './rbac.js';
import { CURRENT_USER, assigneeColumns } from './domain.js';
import { hashPassword, randomPassword } from './password.js';
import { seedMenus } from './menus.js';
import { P1_SCHEMA_VERSIONS, runP1Migrations } from './p1-migration.js';
import { runP2bMigrations } from './p2b-migration.js';
import { runP2cMigrations } from './p2c-migration.js';
import { runP2dMigrations } from './p2d-migration.js';
import { P3_SCHEMA_VERSIONS, runP3Migrations } from './p3-migration.js';
import { P4_SCHEMA_VERSIONS, runP4Migrations } from './p4-migration.js';
import { P5_SCHEMA_VERSIONS, runP5Migrations } from './p5-migration.js';
import { P15_SCHEMA_VERSIONS, runP15Migrations } from './p15-migration.js';
import { MCP_TOOLS_SCHEMA_VERSIONS, runMcpToolsMigrations } from './mcp-tools-migration.js';
import { P25_SCHEMA_VERSIONS, runP25Migrations } from './p25-migration.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// PMS_DATA_DIR 仅用于隔离测试（迁移与接口实测），缺省仍是仓库内 data 目录
export const dataDir = process.env.PMS_DATA_DIR
  ? path.resolve(process.env.PMS_DATA_DIR)
  : path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });
export const uploadsDir = path.join(dataDir, 'uploads');

const { Database: SqliteDatabase } = sqlite3Wasm;

// 生产运行时为 Node 20，没有 node:sqlite，因此回退到 WebAssembly 版 SQLite；
// 本地 Node 22+ 仍使用原生 node:sqlite。两者参数绑定方式不同，这里统一封装。
const nodeSqlite = (() => {
  try {
    return require('node:sqlite');
  } catch {
    return null;
  }
})();
const useNodeSqlite = Boolean(nodeSqlite?.DatabaseSync);
const dbPath = path.join(dataDir, 'pms.db');
const sqlite = useNodeSqlite
  ? new nodeSqlite.DatabaseSync(dbPath)
  : new SqliteDatabase(dbPath);

const bindArgs = (args) =>
  args.length === 0 ? undefined : args.length === 1 ? args[0] : args;
const statementCache = new Map();
const call = (statement, method, args) =>
  useNodeSqlite ? statement[method](...args) : statement[method](bindArgs(args));

export const db = {
  exec(sql) {
    sqlite.exec(sql);
  },
  prepare(sql) {
    if (sqlTrace.enabled) sqlTrace.count += 1;
    let statement = statementCache.get(sql);
    if (!statement) {
      statement = sqlite.prepare(sql);
      statementCache.set(sql, statement);
    }
    return {
      run: (...args) => call(statement, 'run', args),
      get: (...args) => call(statement, 'get', args) ?? undefined,
      all: (...args) => call(statement, 'all', args)
    };
  }
};

/**
 * 真实 SQL 计数：每次 prepare（即每次语句执行）计 1，不区分是否命中语句缓存。
 * 用于 P2 聚合指标自检；只统计显式 begin/end 之间的语句。
 */
export const sqlTrace = { enabled: false, count: 0, depth: 0 };

export function beginSqlTrace() {
  sqlTrace.depth += 1;
  if (sqlTrace.depth === 1) {
    sqlTrace.count = 0;
    sqlTrace.enabled = true;
  }
}

export function sqlCount() {
  return sqlTrace.count;
}

export function endSqlTrace() {
  sqlTrace.depth = Math.max(0, sqlTrace.depth - 1);
  if (sqlTrace.depth === 0) {
    sqlTrace.enabled = false;
  }
  return sqlTrace.count;
}

if (useNodeSqlite) db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS requirements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '业务需求',
    priority TEXT NOT NULL DEFAULT 'P2',
    source TEXT NOT NULL DEFAULT '内部提出',
    proposer TEXT NOT NULL,
    businessValue TEXT NOT NULL DEFAULT '',
    acceptanceCriteria TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',
    reviewer TEXT,
    reviewNote TEXT,
    reviewedAt TEXT,
    projectId INTEGER,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    goal TEXT NOT NULL DEFAULT '',
    requirementId INTEGER,
    owner TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planning',
    priority TEXT NOT NULL DEFAULT 'P2',
    startDate TEXT,
    endDate TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parentId INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    assignee TEXT,
    assignees TEXT NOT NULL DEFAULT '[]',
    priority TEXT NOT NULL DEFAULT 'P2',
    estimateDays REAL NOT NULL DEFAULT 1,
    startDate TEXT,
    dueDate TEXT,
    progress INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'todo',
    blocked INTEGER NOT NULL DEFAULT 0,
    blocker TEXT NOT NULL DEFAULT '',
    sortOrder INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  /** 项目启动确认：规划中项目发起启动后，每个任务责任人各一条，全部确认后才真正进入进行中 */
  CREATE TABLE IF NOT EXISTS projectStartupConfirmations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    taskId INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    round INTEGER NOT NULL DEFAULT 1,
    ownerName TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    comment TEXT NOT NULL DEFAULT '',
    decidedAt TEXT,
    createdAt TEXT NOT NULL,
    UNIQUE(projectId, round, ownerName)
  );

  CREATE TABLE IF NOT EXISTS checkins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    progress INTEGER NOT NULL,
    previousProgress INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    blocker TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL,
    createdAt TEXT NOT NULL
  );

  /** 日报：按人按天一份，可覆盖多个项目；提交后才把任务进展写回任务台账 */
  CREATE TABLE IF NOT EXISTS dailyReports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reportDate TEXT NOT NULL,
    author TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    summary TEXT NOT NULL DEFAULT '',
    completed TEXT NOT NULL DEFAULT '',
    blockers TEXT NOT NULL DEFAULT '',
    nextPlan TEXT NOT NULL DEFAULT '',
    submittedAt TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    UNIQUE(author, reportDate)
  );

  CREATE TABLE IF NOT EXISTS dailyReportProjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reportId INTEGER NOT NULL REFERENCES dailyReports(id) ON DELETE CASCADE,
    projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    summary TEXT NOT NULL DEFAULT '',
    plan TEXT NOT NULL DEFAULT '',
    UNIQUE(reportId, projectId)
  );

  /** 日报中的任务进展条目；taskId 为空表示只记录项目级进展 */
  CREATE TABLE IF NOT EXISTS dailyReportItems (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reportId INTEGER NOT NULL REFERENCES dailyReports(id) ON DELETE CASCADE,
    projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    taskId INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    progressBefore INTEGER NOT NULL DEFAULT 0,
    progressAfter INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    blocker TEXT NOT NULL DEFAULT '',
    completed INTEGER NOT NULL DEFAULT 0,
    applied INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    projectId INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT 'risk',
    severity TEXT NOT NULL DEFAULT 'P1',
    status TEXT NOT NULL DEFAULT 'open',
    owner TEXT NOT NULL,
    reporter TEXT NOT NULL,
    dueDate TEXT,
    resolution TEXT NOT NULL DEFAULT '',
    resolvedAt TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS controlSoftware (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'SCADA',
    vendor TEXT NOT NULL DEFAULT '',
    currentVersion TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    owner TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    licenseType TEXT NOT NULL DEFAULT '永久授权',
    licenseExpiry TEXT,
    description TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS softwareVersions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    softwareId INTEGER NOT NULL REFERENCES controlSoftware(id) ON DELETE CASCADE,
    version TEXT NOT NULL,
    releaseDate TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    operator TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'released',
    risk TEXT NOT NULL DEFAULT '',
    rollback TEXT NOT NULL DEFAULT '',
    reviewer TEXT,
    reviewNote TEXT NOT NULL DEFAULT '',
    reviewedAt TEXT,
    releasedAt TEXT,
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS softwareReviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    softwareId INTEGER NOT NULL REFERENCES controlSoftware(id) ON DELETE CASCADE,
    versionId INTEGER NOT NULL REFERENCES softwareVersions(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'reviewing',
    initiator TEXT NOT NULL,
    notifiers TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    finishedAt TEXT
  );

  CREATE TABLE IF NOT EXISTS softwareReviewNodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reviewId INTEGER NOT NULL REFERENCES softwareReviews(id) ON DELETE CASCADE,
    roleKey TEXT NOT NULL,
    roleLabel TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    nodeType TEXT NOT NULL DEFAULT 'approval',
    skipped INTEGER NOT NULL DEFAULT 0,
    skipReason TEXT NOT NULL DEFAULT '',
    reviewers TEXT NOT NULL DEFAULT '[]',
    decision TEXT NOT NULL DEFAULT 'pending',
    reviewer TEXT,
    note TEXT NOT NULL DEFAULT '',
    checklist TEXT NOT NULL DEFAULT '[]',
    attachmentName TEXT,
    attachmentStored TEXT,
    attachmentSize INTEGER,
    trial TEXT,
    createdAt TEXT NOT NULL,
    decidedAt TEXT
  );

  CREATE TABLE IF NOT EXISTS projectChanges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'reviewing',
    applicant TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    impact TEXT NOT NULL DEFAULT '',
    notifiers TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    finishedAt TEXT,
    appliedAt TEXT,
    applyNote TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS projectChangeNodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    changeId INTEGER NOT NULL REFERENCES projectChanges(id) ON DELETE CASCADE,
    roleKey TEXT NOT NULL,
    roleLabel TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    nodeType TEXT NOT NULL DEFAULT 'approval',
    reviewers TEXT NOT NULL DEFAULT '[]',
    decision TEXT NOT NULL DEFAULT 'pending',
    reviewer TEXT,
    note TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL,
    decidedAt TEXT
  );

  CREATE TABLE IF NOT EXISTS projectChangeItems (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    changeId INTEGER NOT NULL REFERENCES projectChanges(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    summary TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS requirementChanges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requirementId INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'reviewing',
    applicant TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    before TEXT NOT NULL DEFAULT '{}',
    patch TEXT NOT NULL DEFAULT '{}',
    projectId INTEGER,
    projectChangeId INTEGER,
    projectNotice TEXT NOT NULL DEFAULT '',
    abortedNodes TEXT NOT NULL DEFAULT '[]',
    notifiers TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    finishedAt TEXT,
    appliedAt TEXT,
    applyNote TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS requirementChangeNodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    changeId INTEGER NOT NULL REFERENCES requirementChanges(id) ON DELETE CASCADE,
    roleKey TEXT NOT NULL,
    roleLabel TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    nodeType TEXT NOT NULL DEFAULT 'approval',
    reviewers TEXT NOT NULL DEFAULT '[]',
    decision TEXT NOT NULL DEFAULT 'pending',
    reviewer TEXT,
    note TEXT NOT NULL DEFAULT '',
    checklist TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    decidedAt TEXT
  );

  CREATE TABLE IF NOT EXISTS requirementNotes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requirementId INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    mentionedNames TEXT NOT NULL DEFAULT '[]',
    author TEXT NOT NULL,
    createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_requirementNotes_req ON requirementNotes(requirementId, createdAt DESC);

  CREATE TABLE IF NOT EXISTS requirementNoteAttachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    noteId INTEGER NOT NULL REFERENCES requirementNotes(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    storedName TEXT NOT NULL,
    size INTEGER NOT NULL,
    mimeType TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_noteAttachments_note ON requirementNoteAttachments(noteId);

  /** 备注回复 — 独立表，一条回复归属于一条顶层备注（noteId） */
  CREATE TABLE IF NOT EXISTS requirementNoteReplies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    noteId INTEGER NOT NULL REFERENCES requirementNotes(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    mentionedNames TEXT NOT NULL DEFAULT '[]',
    author TEXT NOT NULL,
    createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_noteReplies_note ON requirementNoteReplies(noteId, createdAt ASC);

  /** Issue 备注 — 结构与需求备注对齐，Issue 删除时级联清理备注、附件与回复 */
  CREATE TABLE IF NOT EXISTS issueNotes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issueId INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    mentionedNames TEXT NOT NULL DEFAULT '[]',
    author TEXT NOT NULL,
    createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_issueNotes_issue ON issueNotes(issueId, createdAt DESC);

  CREATE TABLE IF NOT EXISTS issueNoteAttachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    noteId INTEGER NOT NULL REFERENCES issueNotes(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    storedName TEXT NOT NULL,
    size INTEGER NOT NULL,
    mimeType TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_issueNoteAttachments_note ON issueNoteAttachments(noteId);

  CREATE TABLE IF NOT EXISTS issueNoteReplies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    noteId INTEGER NOT NULL REFERENCES issueNotes(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    mentionedNames TEXT NOT NULL DEFAULT '[]',
    author TEXT NOT NULL,
    createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_issueNoteReplies_note ON issueNoteReplies(noteId, createdAt ASC);

  /** Issue 处理记录 — 登记、状态流转、解决说明、负责人与信息编辑都会写入；Issue 删除时级联清理 */
  CREATE TABLE IF NOT EXISTS issueEvents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issueId INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    field TEXT,
    fromValue TEXT,
    toValue TEXT,
    detail TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_issueEvents_issue ON issueEvents(issueId, createdAt DESC);

  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    recipient TEXT NOT NULL,
    sender TEXT NOT NULL,
    link TEXT NOT NULL DEFAULT '',
    reviewId INTEGER,
    changeId INTEGER,
    read INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS systemRoles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT 'custom',
    permissions TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS systemUsers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    employeeId TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    roleId INTEGER NOT NULL REFERENCES systemRoles(id),
    extraPermissions TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active',
    lastActiveAt TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS departments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    lead TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS teams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    departmentId INTEGER REFERENCES departments(id),
    name TEXT NOT NULL UNIQUE,
    lead TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS teamMembers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    teamId INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    userId INTEGER NOT NULL REFERENCES systemUsers(id) ON DELETE CASCADE,
    position TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS systemFlowSteps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    flowKey TEXT NOT NULL,
    stepKey TEXT NOT NULL,
    label TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    duty TEXT NOT NULL DEFAULT '',
    candidateSource TEXT NOT NULL DEFAULT 'member',
    requiredPermission TEXT NOT NULL DEFAULT '',
    skippable INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    nodeType TEXT NOT NULL DEFAULT 'approval',
    checklist TEXT NOT NULL DEFAULT '[]',
    attachmentRequired TEXT NOT NULL DEFAULT '',
    trialRequired INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS requirementReviewNodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requirementId INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
    roleKey TEXT NOT NULL,
    roleLabel TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    nodeType TEXT NOT NULL DEFAULT 'approval',
    skipped INTEGER NOT NULL DEFAULT 0,
    skipReason TEXT NOT NULL DEFAULT '',
    reviewers TEXT NOT NULL DEFAULT '[]',
    decision TEXT NOT NULL DEFAULT 'pending',
    reviewer TEXT,
    note TEXT NOT NULL DEFAULT '',
    checklist TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    decidedAt TEXT
  );

  CREATE TABLE IF NOT EXISTS systemAuditLogs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL
  );

  /* 提醒频控：同一流程节点 30 分钟内只允许发起一次提醒 */
  CREATE TABLE IF NOT EXISTS reminderThrottle (
    scopeKey TEXT PRIMARY KEY,
    createdAt TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_requirements_status ON requirements(status);
  CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);
  CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(projectId);
  CREATE INDEX IF NOT EXISTS idx_checkins_task ON checkins(taskId);
  CREATE INDEX IF NOT EXISTS idx_project_startup ON projectStartupConfirmations(projectId, round, status);
  CREATE INDEX IF NOT EXISTS idx_daily_reports_date ON dailyReports(reportDate, author);
  CREATE INDEX IF NOT EXISTS idx_daily_report_projects ON dailyReportProjects(projectId, reportId);
  CREATE INDEX IF NOT EXISTS idx_daily_report_items ON dailyReportItems(reportId, projectId);
  CREATE INDEX IF NOT EXISTS idx_daily_report_items_task ON dailyReportItems(taskId);
  CREATE INDEX IF NOT EXISTS idx_issues_status ON issues(status);
  CREATE INDEX IF NOT EXISTS idx_issues_project ON issues(projectId);
  CREATE INDEX IF NOT EXISTS idx_software_status ON controlSoftware(status);
  CREATE INDEX IF NOT EXISTS idx_software_versions ON softwareVersions(softwareId);
  CREATE INDEX IF NOT EXISTS idx_review_nodes ON softwareReviewNodes(reviewId);
  CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient, read);
  CREATE INDEX IF NOT EXISTS idx_project_changes_project ON projectChanges(projectId, status);
  CREATE INDEX IF NOT EXISTS idx_change_nodes ON projectChangeNodes(changeId);
  CREATE INDEX IF NOT EXISTS idx_requirement_changes ON requirementChanges(requirementId, status);
  CREATE INDEX IF NOT EXISTS idx_requirement_change_nodes ON requirementChangeNodes(changeId);
  CREATE INDEX IF NOT EXISTS idx_change_items ON projectChangeItems(changeId);
  CREATE INDEX IF NOT EXISTS idx_system_users_role ON systemUsers(roleId);
  CREATE INDEX IF NOT EXISTS idx_team_members_team ON teamMembers(teamId);
  CREATE INDEX IF NOT EXISTS idx_team_members_user ON teamMembers(userId);
  CREATE INDEX IF NOT EXISTS idx_flow_steps ON systemFlowSteps(flowKey, sequence);
  CREATE INDEX IF NOT EXISTS idx_requirement_nodes ON requirementReviewNodes(requirementId);
  CREATE INDEX IF NOT EXISTS idx_audit_created ON systemAuditLogs(createdAt);

  /* ===== 阶段一：WBS 结构化执行与进度可信化 ===== */

  /** 任务责任人分摊：一个任务多人承担时，工时与剩余工时按人归集 */
  CREATE TABLE IF NOT EXISTS taskAssignees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    userName TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner',
    acHours REAL NOT NULL DEFAULT 0,
    remainingHours REAL,
    lastReportDate TEXT,
    UNIQUE(taskId, userName)
  );

  /** 检查项：checklist 计量方式的权重来源，isDod=1 表示完成定义检查项 */
  CREATE TABLE IF NOT EXISTS taskChecklistItems (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    weight REAL NOT NULL DEFAULT 0,
    isDod INTEGER NOT NULL DEFAULT 0,
    checked INTEGER NOT NULL DEFAULT 0,
    checkedAt TEXT,
    checkedBy TEXT,
    sortOrder INTEGER NOT NULL DEFAULT 0
  );

  /** 任务依赖：FS/SS/FF/SF，阶段一用于展示与启动前提示 */
  CREATE TABLE IF NOT EXISTS taskDependencies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    dependsOnId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    type TEXT NOT NULL DEFAULT 'FS',
    createdAt TEXT NOT NULL,
    UNIQUE(taskId, dependsOnId)
  );

  /** 日报条目证据：链接/附件/提交记录 */
  CREATE TABLE IF NOT EXISTS dailyReportEvidence (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    itemId INTEGER NOT NULL REFERENCES dailyReportItems(id) ON DELETE CASCADE,
    type TEXT NOT NULL DEFAULT 'link',
    url TEXT NOT NULL DEFAULT '',
    meta TEXT NOT NULL DEFAULT '{}',
    createdAt TEXT NOT NULL
  );

  /** 非项目工作：会议、支持、培训等，计入当日工时但不进项目挣值 */
  CREATE TABLE IF NOT EXISTS dailyReportNonProject (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reportId INTEGER NOT NULL REFERENCES dailyReports(id) ON DELETE CASCADE,
    category TEXT NOT NULL DEFAULT '其他',
    hours REAL NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT ''
  );

  /** 次日计划：按任务登记计划工时，供负荷与计划达成率使用 */
  CREATE TABLE IF NOT EXISTS dailyReportPlanItems (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reportId INTEGER NOT NULL REFERENCES dailyReports(id) ON DELETE CASCADE,
    taskId INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    planHours REAL NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT ''
  );

  /** 完成验收：申请 → 通过/退回，进度变化以此为准 */
  CREATE TABLE IF NOT EXISTS taskAcceptances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    reportId INTEGER REFERENCES dailyReports(id) ON DELETE SET NULL,
    itemId INTEGER REFERENCES dailyReportItems(id) ON DELETE SET NULL,
    applicant TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT 'pending',
    reason TEXT NOT NULL DEFAULT '',
    reviewer TEXT,
    appliedAt TEXT NOT NULL,
    reviewedAt TEXT,
    evidence TEXT NOT NULL DEFAULT '[]'
  );

  /** 每日任务快照：燃尽、趋势与追溯的数据基础 */
  CREATE TABLE IF NOT EXISTS taskSnapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    snapshotDate TEXT NOT NULL,
    bacHours REAL NOT NULL DEFAULT 0,
    acHours REAL NOT NULL DEFAULT 0,
    remainingHours REAL,
    selfProgress INTEGER NOT NULL DEFAULT 0,
    confirmedProgress INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'todo',
    UNIQUE(taskId, snapshotDate)
  );

  /** 每日项目快照：BAC 加权自报/确认进度与工时汇总 */
  CREATE TABLE IF NOT EXISTS projectSnapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    snapshotDate TEXT NOT NULL,
    bacTotal REAL NOT NULL DEFAULT 0,
    selfProgress INTEGER NOT NULL DEFAULT 0,
    confirmedProgress INTEGER NOT NULL DEFAULT 0,
    acHours REAL NOT NULL DEFAULT 0,
    remainingHours REAL NOT NULL DEFAULT 0,
    healthKey TEXT NOT NULL DEFAULT '',
    healthLabel TEXT NOT NULL DEFAULT '',
    UNIQUE(projectId, snapshotDate)
  );

  /** 进度审计：字段级留痕，支持追溯 */
  CREATE TABLE IF NOT EXISTS workAuditLogs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity TEXT NOT NULL,
    entityId INTEGER,
    field TEXT NOT NULL DEFAULT '',
    oldValue TEXT NOT NULL DEFAULT '',
    newValue TEXT NOT NULL DEFAULT '',
    operator TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL
  );

  /** 系统配置：阈值、权重、时限统一收口 */
  CREATE TABLE IF NOT EXISTS appConfig (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  /** 临时任务申请：日报里提出，项目负责人审核，通过后进入 WBS 并追加基线 */
  CREATE TABLE IF NOT EXISTS tempTaskRequests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reportId INTEGER REFERENCES dailyReports(id) ON DELETE SET NULL,
    itemId INTEGER REFERENCES dailyReportItems(id) ON DELETE SET NULL,
    projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    estimateHours REAL NOT NULL DEFAULT 0,
    assignee TEXT NOT NULL DEFAULT '',
    planDate TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    reviewer TEXT,
    reviewNote TEXT NOT NULL DEFAULT '',
    taskId INTEGER,
    appliedAt TEXT NOT NULL,
    decidedAt TEXT
  );

  /** 基线变更申请：审批通过才改 BAC，驳回则偏差继续体现在 EAC/CPI */
  CREATE TABLE IF NOT EXISTS baselineChanges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    taskId INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    sourceItemId INTEGER,
    source TEXT NOT NULL DEFAULT 'manual',
    reason TEXT NOT NULL DEFAULT '',
    bacBefore REAL NOT NULL DEFAULT 0,
    bacAfter REAL NOT NULL DEFAULT 0,
    remainingBefore REAL,
    remainingAfter REAL,
    finishBefore TEXT,
    finishAfter TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    applicant TEXT NOT NULL,
    approver TEXT,
    reviewNote TEXT NOT NULL DEFAULT '',
    appliedAt TEXT NOT NULL,
    decidedAt TEXT
  );

  /** 预警：同一对象同一规则只保留一条，24 小时去重后再次通知 */
  CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    targetType TEXT NOT NULL,
    targetId INTEGER,
    ruleCode TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'yellow',
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    handleNote TEXT NOT NULL DEFAULT '',
    handledBy TEXT,
    handledAt TEXT,
    firstAt TEXT NOT NULL,
    lastAt TEXT NOT NULL,
    lastNotifiedAt TEXT,
    escalatedAt TEXT,
    UNIQUE(targetType, targetId, ruleCode)
  );

  /** 阶段三：健康度每日历史。raw 为当日计算等级，final 为防抖后的生效等级 */
  CREATE TABLE IF NOT EXISTS projectHealthHistories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    rawLevel TEXT NOT NULL,
    finalLevel TEXT NOT NULL,
    score REAL NOT NULL DEFAULT 0,
    rawScore REAL NOT NULL DEFAULT 0,
    dimensions TEXT NOT NULL DEFAULT '[]',
    reasons TEXT NOT NULL DEFAULT '[]',
    forced TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    UNIQUE(projectId, date)
  );

  /** 阶段三：黄红项目必须填写的偏差说明与应对措施 */
  CREATE TABLE IF NOT EXISTS projectHealthNotes (
    projectId INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    deviation TEXT NOT NULL DEFAULT '',
    mitigation TEXT NOT NULL DEFAULT '',
    updatedBy TEXT NOT NULL DEFAULT '',
    updatedAt TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_task_assignees_task ON taskAssignees(taskId, userName);
  CREATE INDEX IF NOT EXISTS idx_task_checklist_task ON taskChecklistItems(taskId, sortOrder);
  CREATE INDEX IF NOT EXISTS idx_task_dependencies_task ON taskDependencies(taskId);
  CREATE INDEX IF NOT EXISTS idx_daily_evidence_item ON dailyReportEvidence(itemId);
  CREATE INDEX IF NOT EXISTS idx_daily_non_project ON dailyReportNonProject(reportId);
  CREATE INDEX IF NOT EXISTS idx_daily_plan_items ON dailyReportPlanItems(reportId);
  CREATE INDEX IF NOT EXISTS idx_acceptances_status ON taskAcceptances(result, taskId);
  CREATE INDEX IF NOT EXISTS idx_task_snapshots_date ON taskSnapshots(snapshotDate);
  CREATE INDEX IF NOT EXISTS idx_project_snapshots_date ON projectSnapshots(snapshotDate);
  CREATE INDEX IF NOT EXISTS idx_work_audit_entity ON workAuditLogs(entity, entityId, createdAt);
  CREATE INDEX IF NOT EXISTS idx_temp_tasks_status ON tempTaskRequests(status, projectId);
  CREATE INDEX IF NOT EXISTS idx_baseline_changes_status ON baselineChanges(status, projectId);
  CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status, projectId, level);
  CREATE INDEX IF NOT EXISTS idx_health_history_project ON projectHealthHistories(projectId, date);
`);

// 工作日历已下线：历史覆盖/请假数据已备份到 data/backups/，库内不再保留
db.exec('DROP TABLE IF EXISTS workCalendarDays; DROP TABLE IF EXISTS memberLeaves;');

const SOFTWARE_VERSION_COLUMNS = {
  status: "TEXT NOT NULL DEFAULT 'released'",
  risk: "TEXT NOT NULL DEFAULT ''",
  rollback: "TEXT NOT NULL DEFAULT ''",
  reviewer: 'TEXT',
  reviewNote: "TEXT NOT NULL DEFAULT ''",
  reviewedAt: 'TEXT',
  releasedAt: 'TEXT'
};

function ensureColumn(table, name, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((column) => column.name === name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  return true;
}

function dropColumn(table, name) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((column) => column.name === name)) return;
  db.exec(`ALTER TABLE ${table} DROP COLUMN ${name}`);
}

function migrateSoftwareReleaseFlow() {
  for (const [name, definition] of Object.entries(SOFTWARE_VERSION_COLUMNS)) {
    ensureColumn('softwareVersions', name, definition);
  }

  const legacy = db
    .prepare("SELECT COUNT(*) AS count FROM controlSoftware WHERE status IN ('running', 'upgrading')")
    .get().count;
  if (legacy === 0) return;

  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE softwareVersions SET releasedAt = createdAt WHERE status = 'released' AND releasedAt IS NULL`
    ).run();
    db.prepare("UPDATE controlSoftware SET status = 'published' WHERE status = 'running'").run();
    db.prepare("UPDATE controlSoftware SET status = 'pending' WHERE status = 'upgrading'").run();

    const softwareIdOf = (name) =>
      db.prepare('SELECT id FROM controlSoftware WHERE name = ?').get(name)?.id ?? null;
    const insertVersion = db.prepare(`
      INSERT INTO softwareVersions
      (softwareId, version, releaseDate, notes, operator, status, risk, rollback,
       reviewer, reviewNote, reviewedAt, releasedAt, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const winccId = softwareIdOf('WinCC 过程监控系统');
    if (winccId) {
      insertVersion.run(
        winccId,
        '7.5 SP3',
        offsetDate(9),
        '升级冗余服务器配对机制，补充能耗趋势报表模板。',
        '周扬',
        'pending',
        '现网已稳定运行三年，SP3 需重启趋势服务，预计采集中断 15 分钟。',
        '保留 SP2 完整工程备份，异常时在维护窗口内回退至 SP2。',
        null,
        '',
        null,
        null,
        offsetIso(-2, 16, 40)
      );
    }

    const kepId = softwareIdOf('KEPServerEX 数据网关');
    if (kepId) {
      insertVersion.run(
        kepId,
        '6.15',
        offsetDate(-4),
        '升级到 6.15 以获得新版 OPC UA 客户端驱动。',
        '林一',
        'rejected',
        '网关承载 MES 实时数据，升级需与 MES 侧同步验证。',
        '回退至 6.14 安装包并恢复点位配置备份。',
        '顾行',
        '缺少 MES 侧联合验证记录，补充 48 小时稳定性数据后重新提交。',
        offsetIso(-3, 10, 20),
        null,
        offsetIso(-6, 14, 0)
      );
    }

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function nextCode(table, prefix, year) {
  const rows = db.prepare(`SELECT code FROM ${table}`).all();
  const pattern = new RegExp(`^${prefix}-${year}-(\\d+)$`);
  const highest = rows.reduce((max, row) => {
    const match = row.code?.match(pattern);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `${prefix}-${year}-${String(highest + 1).padStart(3, '0')}`;
}

function seedDatabase() {
  const count = db.prepare('SELECT COUNT(*) AS count FROM requirements').get().count;
  if (count > 0) return;

  const year = new Date().getFullYear();
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    const insertRequirement = db.prepare(`
      INSERT INTO requirements
      (code, title, description, category, priority, source, proposer, businessValue, acceptanceCriteria,
       status, reviewer, reviewNote, reviewedAt, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const requirements = [
      {
        title: '客户合同电子签章能力',
        description:
          '当前合同签署仍依赖线下打印与快递，回传周期长且归档不完整。希望接入合规电子签章服务，覆盖合同发起、双方签署、自动归档的完整链路。',
        category: '业务需求',
        priority: 'P0',
        source: '客户反馈',
        proposer: '苏禾',
        businessValue: '预计将合同平均签署周期从 5.2 天缩短至 1 天内，同时降低纸质合同管理成本。',
        acceptanceCriteria:
          '1. 支持企业主体实名与自动签章\n2. 签署过程可追溯并生成存证报告\n3. 合同完成后自动归档并通知相关人',
        status: 'draft',
        createdAt: offsetIso(-1, 9, 35)
      },
      {
        title: '移动端审批流体验优化',
        description:
          '移动端审批详情信息层级混乱，批量审批入口较深；超过 3 个附件时加载缓慢，影响管理层外出审批效率。',
        category: '产品优化',
        priority: 'P1',
        source: '内部提出',
        proposer: '林一',
        businessValue: '优化高频审批路径，减少无效操作，提升移动审批的日活与处理效率。',
        acceptanceCriteria:
          '1. 审批详情核心信息首屏可见\n2. 新增左右滑动快捷通过/驳回\n3. 附件懒加载，首屏时间低于 1.5 秒',
        status: 'draft',
        createdAt: offsetIso(-2, 14, 10)
      },
      {
        title: '项目数据大屏实时刷新',
        description:
          '管理层查看项目大屏时数据存在 30 分钟以上延迟，无法及时反映项目最新进展与风险，会议场景需要手动刷新。',
        category: '产品优化',
        priority: 'P2',
        source: '内部提出',
        proposer: '陈晨',
        businessValue: '提升管理决策时效性，让项目风险在周度会议前被及时发现。',
        acceptanceCriteria:
          '1. 核心指标支持 60 秒自动刷新\n2. 展示数据更新时间戳\n3. 异常指标支持下钻至项目详情',
        status: 'draft',
        createdAt: offsetIso(-4, 11, 5)
      },
      {
        title: '项目工时统计与成本分析',
        description:
          '需要在项目内沉淀投入工时，并按人员、项目、客户三个维度统计成本，辅助项目复盘与资源调配。',
        category: '业务需求',
        priority: 'P1',
        source: '内部提出',
        proposer: '周扬',
        businessValue: '补齐项目成本核算链路，为交付项目毛利分析提供可靠数据基础。',
        acceptanceCriteria:
          '1. 支持按天录入与补录工时\n2. 按项目自动汇总人天与成本\n3. 支持导出月度成本分析表',
        status: 'approved',
        reviewer: '陈晨',
        reviewNote: '业务价值明确，先行支持项目级工时与基础成本口径，客户级分摊后续迭代。',
        reviewedAt: offsetIso(-3, 16, 20),
        createdAt: offsetIso(-6, 10, 40)
      },
      {
        title: '客户门户多语言支持',
        description: '海外客户希望客户门户提供英文界面，并在后续支持东南亚语系。',
        category: '业务需求',
        priority: 'P2',
        source: '市场调研',
        proposer: '苏禾',
        businessValue: '支撑海外客户使用，但当前海外客户占比不足 5%。',
        acceptanceCriteria: '海外客户可切换英文界面，基础页面文案完成翻译。',
        status: 'rejected',
        reviewer: '陈晨',
        reviewNote: '当前 ROI 偏低，暂缓独立项目；新版客户门户架构预留国际化能力，Q1 后根据客户拓展情况重新评估。',
        reviewedAt: offsetIso(-7, 15, 10),
        createdAt: offsetIso(-9, 9, 20)
      },
      {
        title: '审批中心消息聚合 2.0',
        description:
          '将分散在系统通知、邮件和企业微信中的审批消息统一聚合到审批中心，支持按优先级分组、快捷处理与批量催办。',
        category: '产品优化',
        priority: 'P1',
        source: '运营反馈',
        proposer: '苏禾',
        businessValue: '减少审批人跨渠道查找消息的成本，预计审批平均处理时长降低 35%。',
        acceptanceCriteria:
          '1. 多源消息统一进入消息中心\n2. 支持优先级排序与批量已读\n3. 关键节点支持站内与企微双通道触达',
        status: 'converted',
        reviewer: '陈晨',
        reviewNote: '与本季度审批效率目标一致，批准立项，先覆盖高频审批场景。',
        reviewedAt: offsetIso(-32, 14, 0),
        createdAt: offsetIso(-35, 10, 30)
      }
    ];

    for (const requirement of requirements) {
      insertRequirement.run(
        nextCode('requirements', 'REQ', year),
        requirement.title,
        requirement.description,
        requirement.category,
        requirement.priority,
        requirement.source,
        requirement.proposer,
        requirement.businessValue,
        requirement.acceptanceCriteria,
        requirement.status,
        requirement.reviewer || null,
        requirement.reviewNote || null,
        requirement.reviewedAt || null,
        requirement.createdAt,
        requirement.reviewedAt || requirement.createdAt
      );
    }

    const insertProject = db.prepare(`
      INSERT INTO projects
      (code, name, description, goal, requirementId, owner, status, priority, startDate, endDate, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const projectSeeds = [
      {
        name: '官网品牌升级',
        description: '统一品牌视觉语言，重构官网首页与核心产品页，提升品牌专业度与线索转化效率。',
        goal: '完成品牌官网 2.0 上线，核心页面访问停留时长提升 20%。',
        requirementId: null,
        owner: '沈悦',
        status: 'completed',
        priority: 'P2',
        startDate: offsetDate(-100),
        endDate: offsetDate(-20),
        createdAt: offsetIso(-103, 10, 0)
      },
      {
        name: '合同管理 3.0 重构',
        description: '重构合同模板、审批与权限体系，解决现有合同模块扩展性不足和历史数据标准不统一的问题。',
        goal: '建立可配置的合同模板引擎，合同起草耗时降低 50%，并完成历史数据标准化迁移。',
        requirementId: null,
        owner: '周扬',
        status: 'planning',
        priority: 'P1',
        startDate: offsetDate(3),
        endDate: offsetDate(60),
        createdAt: offsetIso(-8, 14, 30)
      },
      {
        name: '客户 360° 视图升级',
        description: '打通客户基础信息、合同、商机、服务记录与行为数据，构建统一的客户全景视图。',
        goal: '让客户经理在一个页面内掌握客户全貌，客户信息检索时间减少 60%。',
        requirementId: null,
        owner: '林一',
        status: 'in_progress',
        priority: 'P0',
        startDate: offsetDate(-45),
        endDate: offsetDate(6),
        createdAt: offsetIso(-47, 9, 40)
      },
      {
        name: '审批中心消息聚合 2.0',
        description: '将分散在系统通知、邮件与企业微信中的审批消息统一聚合，提供统一处理入口与优先级视图。',
        goal: '覆盖 80% 高频审批场景，审批平均处理时长降低 35%。',
        requirementId: 6,
        owner: '陈晨',
        status: 'in_progress',
        priority: 'P1',
        startDate: offsetDate(-30),
        endDate: offsetDate(18),
        createdAt: offsetIso(-30, 10, 0)
      }
    ];

    const projectIds = [];
    for (const project of projectSeeds) {
      const result = insertProject.run(
        nextCode('projects', 'PM', year),
        project.name,
        project.description,
        project.goal,
        project.requirementId,
        project.owner,
        project.status,
        project.priority,
        project.startDate,
        project.endDate,
        project.createdAt,
        project.createdAt
      );
      projectIds.push(Number(result.lastInsertRowid));
    }

    db.prepare(`UPDATE projects SET requirementId = ? WHERE id = ?`).run(projectIds[3], 6);
    db.prepare(
      `UPDATE requirements SET projectId = ?, updatedAt = ? WHERE id = 6`
    ).run(projectIds[3], offsetIso(-30, 10, 0));

    const insertTask = db.prepare(`
      INSERT INTO tasks
      (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate,
       progress, status, blocked, blocker, sortOrder, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertCheckin = db.prepare(`
      INSERT INTO checkins (taskId, progress, previousProgress, note, blocker, author, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    function addTask(projectIndex, data, parentId = null) {
      const project = projectSeeds[projectIndex];
      const progress = data.progress ?? 0;
      const status = progress >= 100 ? 'done' : progress > 0 ? 'in_progress' : 'todo';
      const createdAt = data.createdAt || project.createdAt;
      const owners = assigneeColumns({ assignee: data.assignee, assignees: data.assignees });
      const result = insertTask.run(
        projectIds[projectIndex],
        parentId,
        data.title,
        data.description || '',
        owners.assignee,
        owners.assignees,
        data.priority || project.priority,
        data.estimateDays ?? 1,
        data.startDate || project.startDate,
        data.dueDate || project.endDate,
        progress,
        status,
        data.blocker ? 1 : 0,
        data.blocker || '',
        data.sortOrder ?? 0,
        createdAt,
        data.updatedAt || createdAt
      );
      const taskId = Number(result.lastInsertRowid);
      (data.checkins || []).forEach((checkin) => {
        insertCheckin.run(
          taskId,
          checkin.progress,
          checkin.previousProgress ?? 0,
          checkin.note,
          checkin.blocker || '',
          checkin.author || data.assignee || '陈晨',
          checkin.createdAt
        );
      });
      return taskId;
    }

    // 官网品牌升级：已全部完成
    addTask(0, {
      title: '品牌视觉规范升级',
      description: '完成品牌色彩、字体、图形与动效规范。',
      assignee: '沈悦',
      estimateDays: 6,
      startDate: offsetDate(-95),
      dueDate: offsetDate(-70),
      progress: 100,
      updatedAt: offsetIso(-70, 17, 30),
      checkins: [
        { progress: 50, note: '完成品牌关键词与视觉方向探索，输出两版风格方案。', createdAt: offsetIso(-84, 16, 0) },
        { progress: 100, note: '视觉规范定稿，已同步设计与前端团队。', createdAt: offsetIso(-70, 17, 30) }
      ]
    });
    addTask(0, {
      title: '官网首页与产品页开发',
      assignee: '林一',
      estimateDays: 10,
      startDate: offsetDate(-69),
      dueDate: offsetDate(-40),
      progress: 100,
      updatedAt: offsetIso(-40, 18, 0),
      checkins: [
        { progress: 30, note: '完成页面骨架与响应式布局。', createdAt: offsetIso(-58, 15, 0) },
        { progress: 100, note: '首页与三个产品页开发完成，进入验收。', createdAt: offsetIso(-40, 18, 0) }
      ]
    });
    addTask(0, {
      title: '内容迁移与上线验收',
      assignee: '顾行',
      estimateDays: 4,
      startDate: offsetDate(-39),
      dueDate: offsetDate(-22),
      progress: 100,
      updatedAt: offsetIso(-22, 16, 20),
      checkins: [
        { progress: 100, note: '完成全站内容迁移、链接校验与上线验收。', createdAt: offsetIso(-22, 16, 20) }
      ]
    });

    // 合同管理 3.0 重构
    addTask(1, {
      title: '合同模板引擎技术预研',
      description: '调研模板 DSL、变量替换与多版本管理方案，形成技术选型结论。',
      assignee: '周扬',
      estimateDays: 4,
      startDate: offsetDate(3),
      dueDate: offsetDate(7),
      progress: 25,
      updatedAt: offsetIso(-2, 18, 10),
      checkins: [
        { progress: 25, note: '完成两种模板引擎方案对比，待补充性能压测结果。', createdAt: offsetIso(-2, 18, 10) }
      ]
    });
    addTask(1, {
      title: '合同权限矩阵梳理',
      assignee: '陈晨',
      estimateDays: 2,
      startDate: offsetDate(5),
      dueDate: offsetDate(12),
      progress: 0
    });
    addTask(1, {
      title: '历史合同数据迁移方案',
      assignee: '周扬',
      estimateDays: 5,
      startDate: offsetDate(10),
      dueDate: offsetDate(20),
      progress: 0
    });
    addTask(1, {
      title: '新合同编辑器交互设计',
      assignee: '沈悦',
      estimateDays: 4,
      startDate: offsetDate(7),
      dueDate: offsetDate(16),
      progress: 0
    });

    // 客户 360° 视图升级
    const dataBaseParent = addTask(2, {
      title: '数据底座与标签体系',
      description: '完成客户行为数据接入与标签规则配置。',
      assignee: '周扬',
      estimateDays: 8,
      sortOrder: 1
    });
    addTask(
      2,
      {
        title: '客户行为数据接入',
        assignee: '周扬',
        estimateDays: 5,
        startDate: offsetDate(-40),
        dueDate: offsetDate(-10),
        progress: 100,
        updatedAt: offsetIso(-8, 17, 0),
        checkins: [
          { progress: 60, note: '主要埋点数据已入仓，正在校验页面浏览事件。', createdAt: offsetIso(-12, 16, 0) },
          { progress: 100, note: '行为数据接入完成，核心事件完整率达到 98%。', createdAt: offsetIso(-8, 17, 0) }
        ]
      },
      dataBaseParent
    );
    addTask(
      2,
      {
        title: '客户标签规则配置',
        assignee: '沈悦',
        estimateDays: 3,
        startDate: offsetDate(-15),
        dueDate: offsetDate(-5),
        progress: 100,
        updatedAt: offsetIso(-4, 15, 30),
        checkins: [
          { progress: 80, note: '标签规则已配置完成，等待客户运营复核。', createdAt: offsetIso(-6, 14, 0) },
          { progress: 100, note: '首批 18 个客户标签规则完成复核并生效。', createdAt: offsetIso(-4, 15, 30) }
        ]
      },
      dataBaseParent
    );

    const viewParent = addTask(2, {
      title: '客户视图重构',
      description: '重构客户概览与 360 主视图，补齐时间轴组件。',
      assignee: '林一',
      estimateDays: 10,
      sortOrder: 2
    });
    addTask(
      2,
      {
        title: '客户概览页视觉升级',
        assignee: '沈悦',
        estimateDays: 3,
        startDate: offsetDate(-16),
        dueDate: offsetDate(-3),
        progress: 100,
        updatedAt: offsetIso(-3, 16, 0),
        checkins: [
          { progress: 100, note: '概览页视觉稿与组件状态规范已交付。', createdAt: offsetIso(-3, 16, 0) }
        ]
      },
      viewParent
    );
    addTask(
      2,
      {
        title: '客户 360 主视图开发',
        description: '完成客户信息、商机、合同与服务记录的聚合展示。',
        assignee: '林一',
        assignees: ['林一', '顾行'],
        estimateDays: 5,
        startDate: offsetDate(-14),
        dueDate: offsetDate(2),
        progress: 65,
        blocked: true,
        blocker: '客户行为数据字段缺少关键埋点，时间轴暂时使用空态兜底。',
        updatedAt: offsetIso(0, 10, 20),
        checkins: [
          { progress: 45, note: '基础信息、商机与合同区块已完成联调。', createdAt: offsetIso(-3, 17, 10) },
          {
            progress: 65,
            note: '主视图布局完成，剩余行为时间轴与空态处理。',
            blocker: '客户行为数据字段缺少关键埋点，时间轴暂时使用空态兜底。',
            createdAt: offsetIso(0, 10, 20)
          }
        ]
      },
      viewParent
    );
    addTask(
      2,
      {
        title: '客户时间轴组件开发',
        assignee: '林一',
        estimateDays: 2,
        startDate: offsetDate(-6),
        dueDate: offsetDate(1),
        progress: 35,
        updatedAt: offsetIso(-1, 18, 20),
        checkins: [
          { progress: 20, note: '完成时间轴数据协议定义。', createdAt: offsetIso(-2, 17, 0) },
          { progress: 35, note: '组件基础交互完成，等待行为数据字段确认。', createdAt: offsetIso(-1, 18, 20) }
        ]
      },
      viewParent
    );

    const qaParent = addTask(2, {
      title: '测试与发布',
      description: '完成全链路测试、灰度发布及线上监控。',
      assignee: '顾行',
      estimateDays: 5,
      sortOrder: 3
    });
    addTask(
      2,
      {
        title: '全链路回归测试',
        assignee: '顾行',
        estimateDays: 3,
        startDate: offsetDate(1),
        dueDate: offsetDate(4),
        progress: 0
      },
      qaParent
    );
    addTask(
      2,
      {
        title: '灰度发布与监控',
        assignee: '顾行',
        estimateDays: 2,
        startDate: offsetDate(4),
        dueDate: offsetDate(6),
        progress: 0
      },
      qaParent
    );

    // 审批中心消息聚合 2.0
    const designParent = addTask(3, {
      title: '方案与交互设计',
      description: '明确消息聚合规则、优先级与核心交互路径。',
      assignee: '陈晨',
      estimateDays: 4,
      sortOrder: 1
    });
    addTask(
      3,
      {
        title: '消息聚合规则与优先级梳理',
        assignee: '陈晨',
        estimateDays: 2,
        startDate: offsetDate(-28),
        dueDate: offsetDate(-23),
        progress: 100,
        updatedAt: offsetIso(-23, 16, 30),
        checkins: [
          { progress: 40, note: '完成现有消息渠道与类型盘点。', createdAt: offsetIso(-26, 15, 0) },
          { progress: 100, note: '聚合规则定稿，明确 4 类优先级与批量处理策略。', createdAt: offsetIso(-23, 16, 30) }
        ]
      },
      designParent
    );
    addTask(
      3,
      {
        title: '消息中心交互原型评审',
        assignee: '沈悦',
        estimateDays: 2,
        startDate: offsetDate(-21),
        dueDate: offsetDate(-17),
        progress: 100,
        updatedAt: offsetIso(-4, 15, 20),
        checkins: [
          { progress: 70, note: '完成主流程原型，待评审确认批量操作细节。', createdAt: offsetIso(-6, 16, 0) },
          { progress: 100, note: '交互原型评审通过，补充快捷审批确认态。', createdAt: offsetIso(-4, 15, 20) }
        ]
      },
      designParent
    );

    const backendParent = addTask(3, {
      title: '后端消息中心改造',
      description: '建设统一消息聚合服务、已读同步及订阅配置能力。',
      assignee: '周扬',
      estimateDays: 9,
      sortOrder: 2
    });
    addTask(
      3,
      {
        title: '消息聚合服务与接口开发',
        description: '构建多源消息接入、去重聚合与优先级排序接口。',
        assignee: '周扬',
        estimateDays: 4,
        startDate: offsetDate(-18),
        dueDate: offsetDate(5),
        progress: 60,
        updatedAt: offsetIso(0, 9, 50),
        checkins: [
          { progress: 35, note: '完成消息接入层与基础聚合逻辑，开始处理去重规则。', createdAt: offsetIso(-6, 17, 40) },
          { progress: 45, note: '去重与优先级排序接口自测通过。', createdAt: offsetIso(-1, 16, 20) },
          { progress: 60, note: '核心接口开发完成 60%，企业微信消息源联调中。', createdAt: offsetIso(0, 9, 50) }
        ]
      },
      backendParent
    );
    addTask(
      3,
      {
        title: '已读状态多端同步',
        assignee: '周扬',
        estimateDays: 3,
        startDate: offsetDate(-9),
        dueDate: offsetDate(8),
        progress: 30,
        updatedAt: offsetIso(0, 10, 5),
        checkins: [
          { progress: 15, note: '完成已读状态存储方案与接口定义。', createdAt: offsetIso(-2, 15, 30) },
          { progress: 30, note: 'Web 端已读同步完成开发，移动端待联调。', createdAt: offsetIso(0, 10, 5) }
        ]
      },
      backendParent
    );
    addTask(
      3,
      {
        title: '消息订阅与免打扰配置',
        assignee: '林一',
        estimateDays: 2,
        startDate: offsetDate(2),
        dueDate: offsetDate(10),
        progress: 0
      },
      backendParent
    );

    const frontendParent = addTask(3, {
      title: '前端消息中心',
      description: '完成消息列表、筛选、详情和快捷审批能力。',
      assignee: '林一',
      estimateDays: 7,
      sortOrder: 3
    });
    addTask(
      3,
      {
        title: '消息列表与筛选器开发',
        assignee: '林一',
        estimateDays: 4,
        startDate: offsetDate(-8),
        dueDate: offsetDate(9),
        progress: 40,
        updatedAt: offsetIso(0, 11, 15),
        checkins: [
          { progress: 25, note: '列表框架与筛选器交互完成。', createdAt: offsetIso(-1, 17, 30) },
          { progress: 40, note: '接入聚合接口，完成分组与批量选择逻辑。', createdAt: offsetIso(0, 11, 15) }
        ]
      },
      frontendParent
    );
    addTask(
      3,
      {
        title: '消息详情与快捷审批',
        assignee: '林一',
        estimateDays: 3,
        startDate: offsetDate(4),
        dueDate: offsetDate(12),
        progress: 0
      },
      frontendParent
    );
    addTask(3, {
      title: '联调与灰度验收',
      description: '完成端到端联调、异常场景验证与灰度发布验收。',
      assignee: '顾行',
      estimateDays: 3,
      startDate: offsetDate(10),
      dueDate: offsetDate(16),
      progress: 0,
      sortOrder: 4
    });

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function seedIssues() {
  const count = db.prepare('SELECT COUNT(*) AS count FROM issues').get().count;
  if (count > 0) return;

  const year = new Date().getFullYear();
  const projects = db.prepare('SELECT id, name FROM projects').all();
  const projectIdOf = (name) => projects.find((project) => project.name === name)?.id ?? null;

  const insertIssue = db.prepare(`
    INSERT INTO issues
    (code, projectId, title, description, type, severity, status, owner, reporter, dueDate,
     resolution, resolvedAt, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const issues = [
    {
      projectName: '客户 360° 视图升级',
      title: '行为时间轴缺少关键埋点字段，主视图暂无法完整展示',
      description:
        '客户行为数据接入后，时间轴组件需要的「页面停留时长」与「关键动作来源」两个字段尚未下发，导致主视图时间轴只能使用空态兜底，影响交付验收。',
      type: 'blocker',
      severity: 'P0',
      status: 'in_progress',
      owner: '林一',
      reporter: '陈晨',
      dueDate: offsetDate(1),
      createdAt: offsetIso(-3, 10, 20),
      updatedAt: offsetIso(0, 10, 20)
    },
    {
      projectName: '审批中心消息聚合 2.0',
      title: '消息去重规则误合并不同单据，需补充业务主键校验',
      description:
        '测试环境发现同一审批人、同一类型的两个不同合同单据被聚合为一条消息，原因是去重键只使用了审批人与消息类型。需要将业务单据号纳入聚合主键。',
      type: 'bug',
      severity: 'P1',
      status: 'open',
      owner: '周扬',
      reporter: '顾行',
      dueDate: offsetDate(3),
      createdAt: offsetIso(-2, 15, 40),
      updatedAt: offsetIso(-1, 9, 10)
    },
    {
      projectName: '合同管理 3.0 重构',
      title: '模板引擎性能压测未达预期，复杂模板渲染耗时偏高',
      description:
        '在 120 个变量、8 层嵌套条件的模板场景下，单次渲染平均耗时 1.8 秒，高于 800 毫秒的目标。需确认是表达式解析还是数据绑定阶段存在性能瓶颈。',
      type: 'risk',
      severity: 'P1',
      status: 'open',
      owner: '周扬',
      reporter: '陈晨',
      dueDate: offsetDate(7),
      createdAt: offsetIso(-4, 11, 10),
      updatedAt: offsetIso(-2, 16, 0)
    },
    {
      projectName: '审批中心消息聚合 2.0',
      title: '企业微信回调偶发延迟，消息到达时间不稳定',
      description:
        '企业微信侧回调在高峰期存在 2-5 分钟延迟，导致消息进入聚合中心的时间晚于预期。已与企微技术支持确认是对方限流策略，需要补充补偿拉取任务。',
      type: 'dependency',
      severity: 'P2',
      status: 'in_progress',
      owner: '周扬',
      reporter: '顾行',
      dueDate: offsetDate(-2),
      createdAt: offsetIso(-6, 9, 30),
      updatedAt: offsetIso(-1, 17, 0)
    },
    {
      projectName: '官网品牌升级',
      title: '移动端首屏图片加载偏慢，LCP 指标超过 4 秒',
      description:
        '移动网络环境下首页主视觉图片未做响应式裁剪，首屏最大内容绘制时间超过 4 秒，影响品牌页投放转化。需要接入响应式图片并增加预加载策略。',
      type: 'bug',
      severity: 'P2',
      status: 'resolved',
      owner: '林一',
      reporter: '沈悦',
      dueDate: offsetDate(-12),
      resolution:
        '已为新版首页接入响应式图片与 WebP 格式，补充首屏预加载；移动端 LCP 降至 1.9 秒，验收通过。',
      resolvedAt: offsetIso(-10, 16, 0),
      createdAt: offsetIso(-20, 14, 20),
      updatedAt: offsetIso(-10, 16, 0)
    },
    {
      projectName: '客户 360° 视图升级',
      title: '客户标签口径与运营报表不一致，需要统一计算规则',
      description:
        '客户 360 视图中的「高价值客户」标签与运营周报口径存在差异，前者按近 12 个月合同额，后者按近 6 个月回款额。已确认以运营口径为准，并更新标签规则。',
      type: 'risk',
      severity: 'P3',
      status: 'closed',
      owner: '沈悦',
      reporter: '苏禾',
      dueDate: offsetDate(-4),
      resolution:
        '已与运营团队确认统一采用「近 6 个月回款额」口径，标签规则重新配置并完成历史数据回刷，差异清零。',
      resolvedAt: offsetIso(-5, 11, 30),
      createdAt: offsetIso(-15, 10, 0),
      updatedAt: offsetIso(-5, 11, 30)
    },
    {
      projectName: '客户 360° 视图升级',
      title: '主视图数据表在 1280 分辨率下被截断',
      description:
        '在 1280×720 的会议室投屏场景下，客户 360 主视图的数据列超出容器宽度，最后一列操作入口不可见。需要为窄屏补充横向滚动或列折叠策略。',
      type: 'bug',
      severity: 'P1',
      status: 'open',
      owner: '林一',
      reporter: '顾行',
      dueDate: offsetDate(5),
      createdAt: offsetIso(-1, 13, 50),
      updatedAt: offsetIso(-1, 13, 50)
    }
  ];

  for (const issue of issues) {
    insertIssue.run(
      nextCode('issues', 'ISS', year),
      projectIdOf(issue.projectName),
      issue.title,
      issue.description,
      issue.type,
      issue.severity,
      issue.status,
      issue.owner,
      issue.reporter,
      issue.dueDate || null,
      issue.resolution || '',
      issue.resolvedAt || null,
      issue.createdAt,
      issue.updatedAt
    );
  }
}

function seedSoftware() {
  const count = db.prepare('SELECT COUNT(*) AS count FROM controlSoftware').get().count;
  if (count > 0) return;

  const year = new Date().getFullYear();
  const insertSoftware = db.prepare(`
    INSERT INTO controlSoftware
    (code, name, category, vendor, currentVersion, status, owner, location, licenseType,
     licenseExpiry, description, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertVersion = db.prepare(`
    INSERT INTO softwareVersions
    (softwareId, version, releaseDate, notes, operator, status, risk, rollback,
     reviewer, reviewNote, reviewedAt, releasedAt, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const softwareSeeds = [
    {
      name: 'iFIX 组态监控平台',
      category: 'SCADA',
      vendor: 'GE Vernova',
      currentVersion: '6.5',
      status: 'published',
      owner: '周扬',
      location: '一号产线 · 总装控制室',
      licenseType: '永久授权',
      licenseExpiry: null,
      description:
        '负责总装段设备状态采集、报警联锁与生产看板展示，连接 4 台 PLC 与 2 套机器人控制柜。',
      createdAt: offsetIso(-430, 10, 0),
      updatedAt: offsetIso(-120, 15, 30),
      versions: [
        {
          version: '6.5',
          releaseDate: offsetDate(-120),
          notes: '升级至 6.5，补充 OPC UA 采集通道与报警分级策略。',
          operator: '周扬'
        },
        {
          version: '6.1',
          releaseDate: offsetDate(-430),
          notes: '完成历史报警归档与趋势服务迁移。',
          operator: '周扬'
        }
      ]
    },
    {
      name: 'FactoryTalk View SE',
      category: 'HMI',
      vendor: 'Rockwell Automation',
      currentVersion: '13.0',
      status: 'published',
      owner: '顾行',
      location: '二号产线 · 包装段',
      licenseType: '订阅授权',
      licenseExpiry: offsetDate(28),
      description: '包装段 HMI 监控与配方下发，覆盖 3 条灌装线的现场操作终端。',
      createdAt: offsetIso(-420, 9, 20),
      updatedAt: offsetIso(-95, 14, 10),
      versions: [
        {
          version: '13.0',
          releaseDate: offsetDate(-95),
          notes: '迁移至 View SE 13.0，统一配方权限并补充审计日志。',
          operator: '顾行'
        },
        {
          version: '12.0',
          releaseDate: offsetDate(-420),
          notes: '包装段 HMI 首次上线，完成三线画面标准化。',
          operator: '顾行'
        }
      ]
    },
    {
      name: 'TIA Portal 博途',
      category: 'PLC 编程',
      vendor: 'Siemens',
      currentVersion: 'V19',
      status: 'published',
      owner: '周扬',
      location: '全厂 · 工程站',
      licenseType: '永久授权',
      licenseExpiry: null,
      description: '全厂 S7-1500 系列 PLC 程序开发与维护，工程站统一版本管理。',
      createdAt: offsetIso(-480, 11, 0),
      updatedAt: offsetIso(-150, 16, 40),
      versions: [
        {
          version: 'V19',
          releaseDate: offsetDate(-150),
          notes: '完成 V19 升级，启用 PLCSIM Advanced 仿真环境。',
          operator: '周扬'
        },
        {
          version: 'V18',
          releaseDate: offsetDate(-480),
          notes: '全厂工程站版本基线，统一 PLC 项目结构。',
          operator: '周扬'
        }
      ]
    },
    {
      name: 'WinCC 过程监控系统',
      category: 'SCADA',
      vendor: 'Siemens',
      currentVersion: '7.5 SP2',
      status: 'pending',
      owner: '周扬',
      location: '能源管理中心',
      licenseType: '订阅授权',
      licenseExpiry: offsetDate(16),
      description: '能源介质计量与能耗分析，正在升级冗余服务器架构。',
      createdAt: offsetIso(-900, 8, 30),
      updatedAt: offsetIso(-1, 18, 20),
      versions: [
        {
          version: '7.5 SP3',
          releaseDate: offsetDate(9),
          status: 'pending',
          notes: '升级冗余服务器配对机制，补充能耗趋势报表模板。',
          operator: '周扬',
          risk: '现网已稳定运行三年，SP3 需重启趋势服务，预计采集中断 15 分钟。',
          rollback: '保留 SP2 完整工程备份，异常时在维护窗口内回退至 SP2。'
        },
        {
          version: '7.5 SP2',
          releaseDate: offsetDate(-40),
          notes: '安装 SP2 补丁并验证冗余切换，升级后观察期至本月底。',
          operator: '周扬'
        },
        {
          version: '7.5',
          releaseDate: offsetDate(-700),
          notes: '能源管理系统上线，完成 26 个计量点接入。',
          operator: '周扬'
        }
      ]
    },
    {
      name: 'KEPServerEX 数据网关',
      category: '工业数据',
      vendor: 'PTC',
      currentVersion: '6.14',
      status: 'trial',
      owner: '林一',
      location: '数据采集服务器 · DMZ',
      licenseType: '试用授权',
      licenseExpiry: offsetDate(12),
      description: '统一 OPC UA 数据采集网关，为 MES 与数据中台提供实时设备数据。',
      createdAt: offsetIso(-200, 10, 30),
      updatedAt: offsetIso(-30, 15, 0),
      versions: [
        {
          version: '6.15',
          releaseDate: offsetDate(-4),
          status: 'rejected',
          notes: '升级到 6.15 以获得新版 OPC UA 客户端驱动。',
          operator: '林一',
          risk: '网关承载 MES 实时数据，升级需与 MES 侧同步验证。',
          rollback: '回退至 6.14 安装包并恢复点位配置备份。',
          reviewer: '顾行',
          reviewNote: '缺少 MES 侧联合验证记录，补充 48 小时稳定性数据后重新提交。',
          reviewedAt: offsetIso(-3, 10, 20)
        },
        {
          version: '6.14',
          releaseDate: offsetDate(-30),
          notes: '启用 OPC UA 冗余通道，接入 1200 个采集点位。',
          operator: '林一'
        },
        {
          version: '6.13',
          releaseDate: offsetDate(-200),
          notes: '完成数据网关基线部署与点位字典梳理。',
          operator: '林一'
        }
      ]
    },
    {
      name: '组态王 KingView',
      category: '组态软件',
      vendor: '亚控科技',
      currentVersion: '7.5',
      status: 'retired',
      owner: '苏禾',
      location: '老厂区 · 中控室',
      licenseType: '永久授权',
      licenseExpiry: null,
      description: '老厂区历史监控系统，产线搬迁后停用，仅保留历史数据查询。',
      createdAt: offsetIso(-2200, 9, 0),
      updatedAt: offsetIso(-300, 10, 0),
      versions: [
        {
          version: '7.5',
          releaseDate: offsetDate(-1200),
          notes: '历史数据归档至只读库，停止新点位接入。',
          operator: '苏禾'
        },
        {
          version: '6.55',
          releaseDate: offsetDate(-2200),
          notes: '老厂区中控系统上线版本。',
          operator: '苏禾'
        }
      ]
    }
  ];

  for (const software of softwareSeeds) {
    const result = insertSoftware.run(
      nextCode('controlSoftware', 'SW', year),
      software.name,
      software.category,
      software.vendor,
      software.currentVersion,
      software.status,
      software.owner,
      software.location,
      software.licenseType,
      software.licenseExpiry,
      software.description,
      software.createdAt,
      software.updatedAt
    );
    const softwareId = Number(result.lastInsertRowid);
    for (const version of software.versions) {
      const status = version.status || 'released';
      insertVersion.run(
        softwareId,
        version.version,
        version.releaseDate,
        version.notes,
        version.operator,
        status,
        version.risk || '',
        version.rollback || '',
        version.reviewer || null,
        version.reviewNote || '',
        version.reviewedAt || null,
        status === 'released' ? software.updatedAt : null,
        software.updatedAt
      );
    }
  }
}

function seedOperationsDatabase() {
  db.exec('BEGIN');
  try {
    seedIssues();
    seedSoftware();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 部门团队与岗位：只在首次建库时按 MEMBER_TEAMS 落一次，之后交给团队管理角色维护。 */
function seedTeams() {
  if (db.prepare('SELECT COUNT(*) AS count FROM teams').get().count > 0) return;
  const now = new Date().toISOString();
  const insertTeam = db.prepare(
    'INSERT INTO teams (name, lead, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)'
  );
  const insertMember = db.prepare(
    'INSERT INTO teamMembers (teamId, userId, position, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)'
  );
  const findUser = db.prepare('SELECT id FROM systemUsers WHERE name = ?');
  db.exec('BEGIN');
  try {
    for (const team of MEMBER_TEAMS) {
      const teamId = Number(insertTeam.run(team.name, team.lead, team.description, now, now).lastInsertRowid);
      for (const [name, position] of Object.entries(team.members)) {
        const user = findUser.get(name);
        if (!user) continue;
        insertMember.run(teamId, Number(user.id), position, now, now);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 部门层级：首次引入时建两个部门并把种子团队挂上，之后全部交给界面维护。 */
function alignDepartments() {
  ensureColumn('teams', 'departmentId', 'INTEGER REFERENCES departments(id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_teams_department ON teams(departmentId)');
  if (db.prepare('SELECT COUNT(*) AS count FROM departments').get().count > 0) return;

  const now = new Date().toISOString();
  const insertDepartment = db.prepare(
    'INSERT INTO departments (name, lead, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)'
  );
  const assignTeam = db.prepare('UPDATE teams SET departmentId = ? WHERE name = ?');
  db.exec('BEGIN');
  try {
    for (const department of MEMBER_DEPARTMENTS) {
      const departmentId = Number(
        insertDepartment
          .run(department.name, department.lead, department.description, now, now)
          .lastInsertRowid
      );
      for (const teamName of department.teams) assignTeam.run(departmentId, teamName);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function notify(input) {
  const result = db
    .prepare(
      `INSERT INTO notifications
       (kind, title, body, recipient, sender, link, reviewId, changeId, read, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.kind,
      input.title,
      input.body || '',
      input.recipient,
      input.sender || CURRENT_USER.name,
      input.link || '',
      input.reviewId ?? null,
      input.changeId ?? null,
      input.read ? 1 : 0,
      input.createdAt || new Date().toISOString()
    );
  return Number(result.lastInsertRowid);
}

const SEED_REVIEWERS = {
  test: ['顾行', '岑野'],
  scadaLead: ['罗川'],
  productProcess: ['谭静'],
  gm: ['邵宁'],
  releaseNotice: ['周扬']
};

function seedVersionReviewFlow() {
  if (db.prepare('SELECT COUNT(*) AS count FROM softwareReviews').get().count > 0) return;
  const version = db
    .prepare("SELECT * FROM softwareVersions WHERE status = 'pending' ORDER BY id LIMIT 1")
    .get();
  if (!version) return;
  const software = db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(version.softwareId);
  if (!software) return;

  const startedAt = offsetIso(-2, 9, 30);
  const notifiers = ['周扬', '陈晨', '苏禾'];
  const reviewResult = db
    .prepare(
      `INSERT INTO softwareReviews (softwareId, versionId, status, initiator, notifiers, createdAt)
       VALUES (?, ?, 'reviewing', ?, ?, ?)`
    )
    .run(software.id, version.id, version.operator, JSON.stringify(notifiers), startedAt);
  const reviewId = Number(reviewResult.lastInsertRowid);

  const insertNode = db.prepare(`
    INSERT INTO softwareReviewNodes
    (reviewId, roleKey, roleLabel, sequence, skipped, skipReason, reviewers, decision,
     reviewer, note, checklist, attachmentName, attachmentStored, attachmentSize, trial,
     createdAt, decidedAt)
    VALUES (?, ?, ?, ?, 0, '', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
  `);

  const reportName = `WinCC ${version.version} 系统测试报告.md`;
  const storedName = `seed-wincc-${version.version.replace(/[^0-9A-Za-z]/g, '')}-test-report.md`;
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(
    path.join(uploadsDir, storedName),
    `# WinCC ${version.version} 系统测试报告\n\n` +
      `- 测试环境：能源管理中心冗余服务器（SP2 现网镜像）\n` +
      `- 测试用例：${'冗余配对 12 条 / 趋势采集 18 条 / 报警联锁 9 条'}\n` +
      `- 测试结果：全部通过，趋势服务重启期间采集中断 13 分 42 秒，补数机制正常。\n` +
      `- SVN 归档：/software/wincc/${version.version}/test-result/\n\n` +
      `测试工程师：顾行\n`,
    'utf8'
  );

  const nodeSeeds = [
    {
      key: 'test',
      decision: 'approved',
      reviewer: '顾行',
      note: '完成 39 条用例回归，冗余切换与趋势补数验证通过，测试结果已上传软件下载 SVN。',
      decidedAt: offsetIso(-1, 17, 5),
      attachmentName: reportName,
      attachmentStored: storedName,
      attachmentSize: fs.statSync(path.join(uploadsDir, storedName)).size
    },
    {
      key: 'scadaLead',
      decision: 'approved',
      reviewer: '罗川',
      note: '需求评审决策明确，测试与回滚证据齐全，审批流程符合性通过。',
      decidedAt: startedAt,
      attachmentName: null,
      attachmentStored: null,
      attachmentSize: null
    },
    { key: 'productProcess', decision: 'pending' },
    { key: 'gm', decision: 'pending' },
    { key: 'releaseNotice', decision: 'pending' }
  ];

  for (const seed of nodeSeeds) {
    const role = defaultSteps('softwareRelease').find((item) => item.key === seed.key);
    if (!role) continue;
    const reviewers = SEED_REVIEWERS[seed.key] || [];
    const decidedAt = seed.decidedAt || null;
    insertNode.run(
      reviewId,
      role.key,
      role.label,
      role.sequence,
      JSON.stringify(reviewers),
      seed.decision,
      seed.reviewer || null,
      seed.note || '',
      JSON.stringify(seed.decision === 'approved' ? role.checklist : []),
      seed.attachmentName || null,
      seed.attachmentStored || null,
      seed.attachmentSize ?? null,
      decidedAt ? decidedAt : startedAt,
      decidedAt
    );
  }

  db
    .prepare("UPDATE softwareVersions SET status = 'reviewing' WHERE id = ?")
    .run(version.id);

  const link = `/software/${software.id}`;
  notify({
    kind: 'review_todo',
    title: `待评审：${software.name} v${version.version}`,
    body: `由 ${version.operator} 发起版本评审，你是「测试工程师」节点评审人。需确认：系统测试完成并在软件下载 SVN 上传测试结果；通过时必须上传系统测试报告。`,
    recipient: '顾行',
    sender: version.operator,
    link,
    reviewId,
    read: true,
    createdAt: startedAt
  });
  notify({
    kind: 'review_todo',
    title: `待评审：${software.name} v${version.version}`,
    body: `测试工程师节点已通过，请确认需求评审决策与审批流程符合性。`,
    recipient: '罗川',
    sender: '顾行',
    link,
    reviewId,
    read: true,
    createdAt: offsetIso(-1, 17, 6)
  });
  notify({
    kind: 'review_todo',
    title: `待评审：${software.name} v${version.version}`,
    body: `工控软件室主任节点已通过，请完成产品试制并提交试流结论（试流时间、试流机型、试流数量、试流线体、试流工厂）。`,
    recipient: '谭静',
    sender: '罗川',
    link,
    reviewId,
    createdAt: startedAt
  });
}

/** 日报迁移：补齐点检来源字段，清理旧周报表，并改写历史周报通知。 */
function migrateDailyReports() {
  ensureColumn('checkins', 'source', "TEXT NOT NULL DEFAULT 'project'");
  ensureColumn('checkins', 'dailyReportId', 'INTEGER');
  // 项目级小结/计划：历史日报留空，读取时按未填写处理
  ensureColumn('dailyReportProjects', 'summary', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('dailyReportProjects', 'plan', "TEXT NOT NULL DEFAULT ''");

  const hasWeekly = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'weeklyReports'")
    .get();
  // P3 已重建周报五表：新表带 periodKey 列，不能再按旧兼容层删除
  const weeklyColumns = hasWeekly
    ? db.prepare('PRAGMA table_info(weeklyReports)').all().map((column) => column.name)
    : [];
  if (hasWeekly && !weeklyColumns.includes('periodKey')) {
    const rowCount = db.prepare('SELECT COUNT(*) AS count FROM weeklyReports').get().count;
    const indexRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'weeklyReports'")
      .all()
      .map((row) => row.name);
    db.exec('DROP INDEX IF EXISTS idx_reports_week');
    db.exec('DROP TABLE weeklyReports');
    console.log(`[migrate] 已删除旧周报表 weeklyReports：${rowCount} 行，索引 ${indexRows.join(', ') || '无'}`);
  }

  const legacyNotifications = db
    .prepare("SELECT COUNT(*) AS count FROM notifications WHERE kind = 'report_published'")
    .get().count;
  if (legacyNotifications) {
    db.prepare(
      `UPDATE notifications
       SET kind = 'daily_report_published',
           link = '/daily-reports',
           title = REPLACE(title, '周报', '日报'),
           body = REPLACE(body, '周报', '日报')
       WHERE kind = 'report_published'`
    ).run();
    console.log(`[migrate] 已改写旧周报通知：${legacyNotifications} 条`);
  }
}

/** 阶段一配置默认值：阈值、权重、时限统一收口，禁止散落硬编码。 */
const WORK_PROGRESS_CONFIG = {
  hoursPerDay: 8,
  standardDailyHours: 8,
  maxDailyHours: 12,
  minHoursRatio: 0.8,
  confirmProgressCap: 90,
  checklistWeightTotal: 100,
  leafMinHours: 4,
  leafMaxHours: 40,
  backfillWorkdays: 5,
  spikeThreshold: 40,
  estimateGrowthRatio: 0.3,
  reportEditCutoffHour: 10,
  reviewOverdueWorkdays: 2,
  acceptanceOverdueWorkdays: 3,
  blockOverdueWorkdays: 2,
  missingReportDays: 2,
  overloadRatio: 1.2,
  snapshotHour: 0,
  // 阶段二：挣值口径与预警阈值
  pvScoreFloor: 0.1,
  spiYellow: 0.9,
  spiRed: 0.8,
  cpiYellow: 0.9,
  cpiRed: 0.8,
  milestoneDelayRedDays: 5,
  aggregateYellowDays: 7,
  alertDedupHours: 24,
  escalateWorkdays: 3,
  longHoursThreshold: 10,
  stalledWorkdays: 3,
  weeklyCapacityHours: 40,
  forecastHorizonDays: 14,
  // 阶段三：五维健康度、防抖、负荷与管理视图
  healthWeightSchedule: 30,
  healthWeightMilestone: 25,
  healthWeightCost: 15,
  healthWeightRisk: 15,
  healthWeightData: 15,
  healthScores: [100, 70, 40, 0],
  healthScheduleBands: [1, 0.9, 0.8],
  healthMilestoneBands: [3, 5, 10],
  healthCostBands: [1, 0.9, 0.8],
  healthRiskBands: [2, 5, 8],
  healthDataBands: [0.9, 0.7, 0.5],
  healthGreenThreshold: 80,
  healthYellowThreshold: 60,
  healthStabilizeWorkdays: 2,
  healthMilestoneRedDays: 5,
  healthCriticalBlockDays: 3,
  healthReportWindowDays: 5,
  healthReportLowRate: 0.7,
  healthAcceptanceTimelyDays: 3,
  loadIdleRatio: 0.7,
  loadHighRatio: 1,
  loadOverloadRatio: 1.2,
  dailyAvailableHours: 8,
  // P2c/P2：部门双周点检周期与看板导出上限（system:audit 可改）
  managementCheckinCycleDays: 14,
  managementCheckinAnchorDate: '2027-01-04',
  managementCheckinGraceDays: 3,
  boardExportMaxRows: 5000,
  // 阶段四：IM 通道
  imWebhookUrl: '',
  imWebhookType: 'generic',
  imTimeoutMs: 3000
};

function seedWorkProgressConfig() {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO appConfig (key, value, updatedAt) VALUES (?, ?, ?)'
  );
  const now = new Date().toISOString();
  for (const [key, value] of Object.entries(WORK_PROGRESS_CONFIG)) {
    insert.run(key, JSON.stringify(value), now);
  }
}

/**
 * 请求级配置快照：一次 SELECT 读取全部 appConfig，期间所有 configValue 命中内存。
 * 批量健康度/列表/看板在入口开启，结束时恢复，避免每项目重复查配置（架构评审阻塞 1）。
 */
let configSnapshot = null;

function loadConfigSnapshot() {
  const snapshot = new Map();
  try {
    for (const row of db.prepare('SELECT key, value FROM appConfig').all()) {
      try {
        snapshot.set(row.key, JSON.parse(row.value));
      } catch {
        snapshot.set(row.key, row.value);
      }
    }
  } catch {
    // appConfig 尚未建表时退回逐项读取
  }
  return snapshot;
}

/** 请求级开启：整个请求内所有 configValue 只读一次表 */
export function beginConfigSnapshot() {
  if (!configSnapshot) configSnapshot = loadConfigSnapshot();
}

export function endConfigSnapshot() {
  configSnapshot = null;
}

export function configSnapshotActive() {
  return Boolean(configSnapshot);
}

export function withConfigSnapshot(fn) {
  if (configSnapshot) return fn(configSnapshot);
  const snapshot = loadConfigSnapshot();
  configSnapshot = snapshot;
  try {
    return fn(snapshot);
  } finally {
    configSnapshot = null;
  }
}

/** 读取配置原始值（迁移期间 appConfig 已就绪）。 */
export function configEntries() {
  return configSnapshot || loadConfigSnapshot();
}

export function configValue(key, fallback) {
  if (configSnapshot) {
    return configSnapshot.has(key) ? configSnapshot.get(key) : fallback;
  }
  const row = db.prepare('SELECT value FROM appConfig WHERE key = ?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    // 运维手工写入的裸字符串（如日期）不是合法 JSON，按原文返回
    return row.value;
  }
}

/**
 * 阶段一迁移：WBS 字段、结构化日报字段、双进度与 BAC 回填。
 * 只在首次执行时备份数据库；列与回填均幂等，可重复启动。
 */
function migrateWorkProgress() {
  const marker = path.join(dataDir, '.work-progress-v1');
  if (!fs.existsSync(marker)) {
    const backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const source = path.join(dataDir, 'pms.db');
    if (fs.existsSync(source)) {
      backupExistingDatabase(source, path.join(backupDir, `pms-${stamp}.db`));
    }
    fs.writeFileSync(marker, new Date().toISOString());
  }

  const taskColumns = {
    measureMethod: "TEXT NOT NULL DEFAULT 'remaining'",
    selfProgress: 'INTEGER NOT NULL DEFAULT 0',
    confirmedProgress: 'INTEGER NOT NULL DEFAULT 0',
    bacHours: 'REAL NOT NULL DEFAULT 0',
    acHours: 'REAL NOT NULL DEFAULT 0',
    remainingHours: 'REAL',
    baselineBacHours: 'REAL',
    baselineStartDate: 'TEXT',
    baselineDueDate: 'TEXT',
    totalCount: 'REAL NOT NULL DEFAULT 0',
    doneCount: 'REAL NOT NULL DEFAULT 0',
    dod: "TEXT NOT NULL DEFAULT ''",
    deliverableType: "TEXT NOT NULL DEFAULT ''",
    deliverableUrl: "TEXT NOT NULL DEFAULT ''",
    isCritical: 'INTEGER NOT NULL DEFAULT 0',
    source: "TEXT NOT NULL DEFAULT 'plan'",
    acceptanceStatus: "TEXT NOT NULL DEFAULT 'none'"
  };
  for (const [name, definition] of Object.entries(taskColumns)) {
    ensureColumn('tasks', name, definition);
  }

  ensureColumn('projects', 'baselineLockedAt', 'TEXT');
  ensureColumn('projects', 'baselineFinishDate', 'TEXT');
  ensureColumn('projects', 'baselineBacHours', 'REAL');
  ensureColumn('projects', 'forecastFinishDate', 'TEXT');

  ensureColumn('dailyReports', 'totalHours', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('dailyReports', 'isBackfill', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('dailyReports', 'reviewedBy', 'TEXT');
  ensureColumn('dailyReports', 'reviewedAt', 'TEXT');
  ensureColumn('dailyReports', 'reviewNote', "TEXT NOT NULL DEFAULT ''");

  const itemColumns = {
    hours: 'REAL NOT NULL DEFAULT 0',
    remainingBefore: 'REAL',
    remainingAfter: 'REAL',
    remainingIncreaseReason: "TEXT NOT NULL DEFAULT ''",
    checkedItemIds: "TEXT NOT NULL DEFAULT '[]'",
    countDelta: 'REAL NOT NULL DEFAULT 0',
    entryStatus: "TEXT NOT NULL DEFAULT 'in_progress'",
    blockReason: "TEXT NOT NULL DEFAULT ''",
    blockParty: "TEXT NOT NULL DEFAULT ''",
    flags: "TEXT NOT NULL DEFAULT '[]'",
    reviewResult: "TEXT NOT NULL DEFAULT ''",
    acceptanceId: 'INTEGER'
  };
  for (const [name, definition] of Object.entries(itemColumns)) {
    ensureColumn('dailyReportItems', name, definition);
  }

  seedWorkProgressConfig();

  // 存量回填：BAC 与旧权重口径一致（MAX(1, estimateDays)），保证迁移前后汇总不变
  const hoursPerDay = Number(configValue('hoursPerDay', 8)) || 8;
  const tasks = db
    .prepare(
      `SELECT id, projectId, estimateDays, progress, assignee, assignees, acceptanceStatus, bacHours
       FROM tasks`
    )
    .all();
  const updateTask = db.prepare(
    `UPDATE tasks
       SET bacHours = ?, acHours = ?, remainingHours = ?, selfProgress = ?, confirmedProgress = ?,
           acceptanceStatus = ?
     WHERE id = ?`
  );
  const hasAssignee = db.prepare('SELECT COUNT(*) AS count FROM taskAssignees WHERE taskId = ?');
  const insertAssignee = db.prepare(
    `INSERT INTO taskAssignees (taskId, userName, role, acHours, remainingHours)
     VALUES (?, ?, 'owner', ?, ?)`
  );

  for (const task of tasks) {
    // 已初始化的任务不再回填：重复启动时保持日报累计的 AC 与自报/确认进度
    if (Number(task.bacHours) > 0) continue;
    const bac = Math.max(1, Number(task.estimateDays) || 1) * hoursPerDay;
    const progress = Math.min(100, Math.max(0, Number(task.progress) || 0));
    const ac = bac * (progress / 100);
    const remaining = bac - ac;
    const acceptance =
      task.acceptanceStatus && task.acceptanceStatus !== 'none'
        ? task.acceptanceStatus
        : progress >= 100
          ? 'approved'
          : 'none';
    updateTask.run(bac, ac, remaining, progress, progress, acceptance, task.id);

    if (hasAssignee.get(task.id).count > 0) continue;
    let names = [];
    try {
      const parsed = JSON.parse(task.assignees || '[]');
      if (Array.isArray(parsed)) names = parsed.filter((name) => typeof name === 'string' && name.trim());
    } catch {
      names = [];
    }
    const primary = (task.assignee || '').trim();
    if (primary && !names.includes(primary)) names.unshift(primary);
    if (!names.length) continue;
    const share = 1 / names.length;
    names.forEach((name, index) => {
      const isLast = index === names.length - 1;
      const shareAc = isLast ? ac - ac * share * (names.length - 1) : ac * share;
      const shareRemaining = isLast
        ? remaining - remaining * share * (names.length - 1)
        : remaining * share;
      insertAssignee.run(task.id, name, shareAc, shareRemaining);
    });
  }
}

/**
 * 阶段二迁移：执行监控所需列。新表由 CREATE TABLE IF NOT EXISTS 建好，
 * 列补齐与配置种子幂等，可重复启动；首次执行前同样留一份备份。
 */
function migrateExecution() {
  const marker = path.join(dataDir, '.work-execution-v1');
  if (!fs.existsSync(marker)) {
    const backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const source = path.join(dataDir, 'pms.db');
    if (fs.existsSync(source)) {
      backupExistingDatabase(source, path.join(backupDir, `pms-${stamp}.db`));
    }
    fs.writeFileSync(marker, new Date().toISOString());
  }
  ensureColumn('tasks', 'blockedAt', 'TEXT');
  ensureColumn('dailyReportItems', 'reviewNote', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('dailyReportItems', 'reviewedBy', 'TEXT');
  ensureColumn('dailyReportItems', 'reviewedAt', 'TEXT');
  ensureColumn('projectSnapshots', 'pvHours', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('projectSnapshots', 'evHours', 'REAL NOT NULL DEFAULT 0');
  seedWorkProgressConfig();
}

/**
 * 日报退回重提幂等：记录每条已写回的增量快照，重提时只补差值。
 * 退回采用「标记待重算」而不是回滚：剩余工时是绝对值，回滚会覆盖后续日报的调整。
 */
function migrateReportReapply() {
  const marker = path.join(dataDir, '.work-report-reapply-v1');
  const firstRun = !fs.existsSync(marker);
  if (firstRun) {
    const backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const source = path.join(dataDir, 'pms.db');
    if (fs.existsSync(source)) {
      backupExistingDatabase(source, path.join(backupDir, `pms-${stamp}.db`));
    }
  }
  ensureColumn('dailyReports', 'reapplyPending', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('dailyReportItems', 'appliedHours', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('dailyReportItems', 'appliedCountDelta', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('dailyReportItems', 'appliedCheckedIds', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('dailyReportItems', 'appliedRemainingAfter', 'REAL');
  ensureColumn('dailyReportItems', 'appliedEntryStatus', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('dailyReportItems', 'appliedAt', 'TEXT');
  if (firstRun) {
    // 存量已应用条目：把当前值视为已写回快照，保证下一次重提只应用差值
    db.prepare(
      `UPDATE dailyReportItems
       SET appliedHours = hours,
           appliedCountDelta = countDelta,
           appliedCheckedIds = checkedItemIds,
           appliedRemainingAfter = remainingAfter,
           appliedEntryStatus = entryStatus,
           appliedAt = COALESCE(appliedAt, createdAt)
       WHERE applied = 1`
    ).run();
    fs.writeFileSync(marker, new Date().toISOString());
  }
}

/**
 * 阶段三迁移：健康度历史/说明、工作日历、请假表由主建表语句创建；
 * 这里只做首次备份、配置种子与 marker，业务数据不回填（首日按原始等级引导）。
 */
function migrateStage3Health() {
  const marker = path.join(dataDir, '.work-health-v1');
  if (!fs.existsSync(marker)) {
    const backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const source = path.join(dataDir, 'pms.db');
    if (fs.existsSync(source)) {
      backupExistingDatabase(source, path.join(backupDir, `pms-${stamp}.db`));
    }
    fs.writeFileSync(marker, new Date().toISOString());
  }
  seedWorkProgressConfig();
}

/**
 * 工作进度迁移：首次备份 + 配置种子 + marker。不回填业务数据，保证既有行数不变。
 */
function migrateWorkProgressConfig() {
  const marker = path.join(dataDir, '.work-tuning-v1');
  if (!fs.existsSync(marker)) {
    const backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const source = path.join(dataDir, 'pms.db');
    if (fs.existsSync(source)) {
      backupExistingDatabase(source, path.join(backupDir, `pms-${stamp}.db`));
    }
    fs.writeFileSync(marker, new Date().toISOString());
  }
  seedWorkProgressConfig();
}

/** 预警生命周期：active=1 表示条件仍成立；resolvedAt 记录条件消失时间。 */
function migrateAlertLifecycle() {
  const marker = path.join(dataDir, '.alert-lifecycle-v1');
  if (!fs.existsSync(marker)) {
    const backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const source = path.join(dataDir, 'pms.db');
    if (fs.existsSync(source)) {
      backupExistingDatabase(source, path.join(backupDir, `pms-${stamp}.db`));
    }
  }
  ensureColumn('alerts', 'resolvedAt', 'TEXT');
  ensureColumn('alerts', 'active', 'INTEGER NOT NULL DEFAULT 1');
  if (!fs.existsSync(marker)) {
    fs.writeFileSync(marker, new Date().toISOString());
  }
}

migrateSoftwareReleaseFlow();
ensureColumn('notifications', 'changeId', 'INTEGER');
ensureColumn('requirements', 'reviewNotifiers', "TEXT NOT NULL DEFAULT ''");
// 接收人已删除，评审由提出人自己发起
dropColumn('requirements', 'recipient');
ensureColumn('requirements', 'docName', 'TEXT');
ensureColumn('requirements', 'docStored', 'TEXT');
ensureColumn('requirements', 'docSize', 'INTEGER');
ensureColumn('requirements', 'docUrl', "TEXT NOT NULL DEFAULT ''");
ensureColumn('requirements', 'expectedDate', "TEXT NOT NULL DEFAULT ''");
// 需求创建时可选指定参考的工控软件版本
ensureColumn('requirements', 'softwareVersionId', 'INTEGER REFERENCES softwareVersions(id)');
// 需求备注 @提及字段（旧表无此列，补迁移）
ensureColumn('requirementNotes', 'mentionedNames', "TEXT NOT NULL DEFAULT '[]'");
// 各节点评审人改为只在发起评审弹窗里选，录入/修改不再预设
dropColumn('requirements', 'reviewDraft');
ensureColumn('projects', 'mergedRequirementIds', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('projects', 'documents', "TEXT NOT NULL DEFAULT '[]'");
// 需求阶段面板要读项目实际交付日，以及上位机版本归属哪个项目
ensureColumn('projects', 'completedAt', 'TEXT');
// P1 项目归档：只新增列、索引与 schema 版本，既有字段一律不改
ensureColumn('projects', 'archivedAt', 'TEXT');
ensureColumn('projects', 'archivedBy', 'TEXT');
// P2a 项目状态机：乐观锁版本、暂停留痕与状态变更原因（只增列，不改既有字段）
ensureColumn('projects', 'version', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('projects', 'pausedAt', 'TEXT');
ensureColumn('projects', 'pauseReason', "TEXT NOT NULL DEFAULT ''");
ensureColumn('projects', 'statusChangedAt', 'TEXT');
ensureColumn('projects', 'statusReason', "TEXT NOT NULL DEFAULT ''");
db.exec(`
  CREATE TABLE IF NOT EXISTS schemaMeta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_projects_archived_status ON projects(archivedAt, status);
  CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner);
  CREATE INDEX IF NOT EXISTS idx_projects_status_updated ON projects(status, updatedAt);
  CREATE INDEX IF NOT EXISTS idx_projects_status_changed ON projects(status, statusChangedAt);
`);
db.prepare(
  `INSERT INTO schemaMeta (key, value) VALUES ('projects', '2026.12.p1')
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`
).run();
ensureColumn('softwareVersions', 'projectId', 'INTEGER');
// 需求变更生效后由项目负责人发起的项目变更要能追回是哪条需求变更触发的
ensureColumn('projectChanges', 'requirementChangeId', 'INTEGER');
// 发起变更时中止的原需求评审节点，变更被驳回或撤回后按它把链路恢复到断点
ensureColumn('requirementChanges', 'abortedNodes', "TEXT NOT NULL DEFAULT '[]'");
// 变更评审与需求评审走同一套节点交互，通过前同样要逐项确认评审要点
ensureColumn('requirementChangeNodes', 'checklist', "TEXT NOT NULL DEFAULT '[]'");
backfillProjectCompletedAt();
ensureColumn('systemUsers', 'extraPermissions', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('tasks', 'assignees', "TEXT NOT NULL DEFAULT '[]'");
// 启动确认表补齐轮次与拒绝说明字段（新库由上面的 CREATE TABLE 直接建好）
ensureColumn('projectStartupConfirmations', 'round', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('projectStartupConfirmations', 'comment', "TEXT NOT NULL DEFAULT ''");
ensureColumn('projectStartupConfirmations', 'decidedAt', 'TEXT');
ensureColumn('systemFlowSteps', 'defaultReviewers', "TEXT NOT NULL DEFAULT '[]'");
// 节点类型：approval=审批节点（需决策），notify=通知节点（到达即自动完成）
ensureColumn('systemFlowSteps', 'nodeType', "TEXT NOT NULL DEFAULT 'approval'");
// 实例侧同步快照节点类型；历史节点默认按审批节点解释，保证在途流程继续可审批
ensureColumn('requirementReviewNodes', 'nodeType', "TEXT NOT NULL DEFAULT 'approval'");
ensureColumn('requirementChangeNodes', 'nodeType', "TEXT NOT NULL DEFAULT 'approval'");
ensureColumn('projectChangeNodes', 'nodeType', "TEXT NOT NULL DEFAULT 'approval'");
ensureColumn('softwareReviewNodes', 'nodeType', "TEXT NOT NULL DEFAULT 'approval'");
migrateDefaultReviewersColumn(db);
migrateRosterRoleColumns(db);
dropMemberRoleColumn(db);
migrateDailyReports();
migrateWorkProgress();
migrateExecution();
migrateReportReapply();
migrateStage3Health();
migrateWorkProgressConfig();
migrateAlertLifecycle();
seedDatabase();
seedOperationsDatabase();
seedFlowSteps(db);
seedVersionReviewFlow();
// 角色数据范围档位：仅首次建列时执行一次映射，后续以角色设置为准
const addedRoleDataScope = ensureColumn('systemRoles', 'dataScope', "TEXT NOT NULL DEFAULT 'involved'");
seedRbac(db);
alignRoleCatalog(db);
if (addedRoleDataScope) migrateRoleDataScopes(db);
upgradeRbacGrants(db);
convergeVisibilityGrants(db);
retirePersonalViewAll(db);
grantRequirementReview(db);
retirePermissions(db);
migrateDefaultFlowChains(db);
seedTeams();
alignDepartments();

/** 每个用户的当前活动团队；首次从 teamMembers 里选第一个归属初始化。 */
ensureColumn('systemUsers', 'activeTeamId', 'INTEGER REFERENCES teams(id)');
{
  const rows = db
    .prepare(
      `SELECT u.id, MIN(tm.teamId) AS firstTeam, u.activeTeamId
       FROM systemUsers u
       LEFT JOIN teamMembers tm ON tm.userId = u.id
       WHERE u.activeTeamId IS NULL AND tm.teamId IS NOT NULL
       GROUP BY u.id`
    )
    .all();
  const updater = db.prepare('UPDATE systemUsers SET activeTeamId = ? WHERE id = ?');
  for (const row of rows) updater.run(row.firstTeam, row.id);
}

/** 角色 focus 列退役：工作台不再区分关注点。 */
dropColumn('systemRoles', 'focus');

/** 提交评审即发起顺序评审，不再有「待评审」中间态；存量未发起的需求退回提出人草稿 */
db.prepare("UPDATE requirements SET status = 'draft' WHERE status = 'pending'").run();

/** 存量任务只有单个 assignee，补齐 assignees 列表，让可见性收敛能按责任人匹配。 */
function backfillTaskAssignees() {
  const rows = db
    .prepare(
      `SELECT id, assignee FROM tasks
       WHERE assignee IS NOT NULL AND assignee <> ''
         AND (assignees IS NULL OR assignees = '' OR assignees = '[]')`
    )
    .all();
  const update = db.prepare('UPDATE tasks SET assignees = ? WHERE id = ?');
  for (const row of rows) {
    update.run(JSON.stringify([row.assignee]), row.id);
  }
}

backfillTaskAssignees();

/** 存量「已完成」项目补一个交付日，取最后一次状态写入时间，供需求交付阶段展示项目发布时间。 */
function backfillProjectCompletedAt() {
  db.prepare("UPDATE projects SET completedAt = updatedAt WHERE status = 'completed' AND completedAt IS NULL").run();
}

/**
 * P0a：身份底座迁移。
 * 只新增用户凭据列、会话/登录尝试表与菜单表，不改业务表结构。
 * 幂等：已有 passwordHash 的账号不覆盖密码；重复启动不会重复打印初始密码。
 */
function migrateAuthFoundation() {
  for (const [name, definition] of Object.entries({
    username: 'TEXT',
    passwordHash: 'TEXT',
    passwordUpdatedAt: 'TEXT',
    mustChangePassword: 'INTEGER NOT NULL DEFAULT 0',
    failedLoginCount: 'INTEGER NOT NULL DEFAULT 0',
    lockedUntil: 'TEXT',
    lastLoginAt: 'TEXT',
    // 服务账号标记：1=仅用于 Agent 令牌与审计，不可登录、不参与初始密码生成
    isService: 'INTEGER NOT NULL DEFAULT 0'
  })) {
    ensureColumn('systemUsers', name, definition);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS authSessions (
      id TEXT PRIMARY KEY,
      tokenHash TEXT NOT NULL UNIQUE,
      userId INTEGER NOT NULL REFERENCES systemUsers(id) ON DELETE CASCADE,
      createdAt TEXT NOT NULL,
      lastSeenAt TEXT NOT NULL,
      lastRenewedAt TEXT NOT NULL DEFAULT '',
      idleExpiresAt TEXT NOT NULL,
      absoluteExpiresAt TEXT NOT NULL,
      revokedAt TEXT,
      ip TEXT NOT NULL DEFAULT '',
      userAgent TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_authSessions_user ON authSessions(userId, revokedAt);
    CREATE INDEX IF NOT EXISTS idx_authSessions_expiry ON authSessions(idleExpiresAt);

    CREATE TABLE IF NOT EXISTS loginAttempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      success INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_loginAttempts_user ON loginAttempts(username, createdAt);
    CREATE INDEX IF NOT EXISTS idx_loginAttempts_ip ON loginAttempts(ip, createdAt);
  `);

  // 会话滑动续期时间（R-I3）：与 lastSeenAt 解耦，避免持续活跃时永不续期
  ensureColumn('authSessions', 'lastRenewedAt', "TEXT NOT NULL DEFAULT ''");

  // 登录名回填：优先 employeeId，其次姓名；冲突追加 -<id>
  const users = db.prepare('SELECT id, name, employeeId, username FROM systemUsers ORDER BY id').all();
  const taken = new Set(
    users
      .map((user) => (user.username || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const adminRow = db
    .prepare(
      `SELECT u.id FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
       WHERE r.key = 'admin' ORDER BY u.id LIMIT 1`
    )
    .get();
  const assign = db.prepare('UPDATE systemUsers SET username = ?, updatedAt = ? WHERE id = ?');

  const claim = (row, preferred) => {
    const base = String(preferred || row.employeeId || row.name || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '');
    const fallback = base || `user-${row.id}`;
    let candidate = fallback;
    if (taken.has(candidate)) candidate = `${fallback}-${row.id}`;
    taken.add(candidate);
    assign.run(candidate, new Date().toISOString(), row.id);
  };

  const adminUsername = String(process.env.PMS_ADMIN_USERNAME || 'admin')
    .trim()
    .toLowerCase();
  for (const user of users) {
    if (user.username) continue;
    claim(user, user.id === adminRow?.id ? adminUsername : '');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_systemUsers_username ON systemUsers(username)');

  const mode = String(process.env.PMS_INITIAL_PASSWORD_MODE || 'random').toLowerCase();
  const generated = [];
  if (mode !== 'none') {
    const rows = db
      .prepare(
        `SELECT id, name, username, status, passwordHash FROM systemUsers
         WHERE passwordHash IS NULL AND status = 'active' AND COALESCE(isService, 0) = 0
           AND name NOT LIKE 'service:%' ORDER BY id`
      )
      .all();
    const updatePassword = db.prepare(
      `UPDATE systemUsers SET passwordHash = ?, passwordUpdatedAt = ?, mustChangePassword = 1,
         failedLoginCount = 0, lockedUntil = NULL, updatedAt = ? WHERE id = ?`
    );
    const stamp = new Date().toISOString();
    for (const row of rows) {
      const isAdmin = row.id === adminRow?.id;
      const englishMode = mode === 'env' ? String(process.env.PMS_INITIAL_PASSWORD || '').trim() : '';
      const password =
        (isAdmin ? String(process.env.PMS_ADMIN_INITIAL_PASSWORD || '').trim() : '') ||
        englishMode ||
        randomPassword(isAdmin ? 20 : 16);
      updatePassword.run(hashPassword(password), stamp, stamp, row.id);
      generated.push({ ...row, password, isAdmin });
    }
  }

  const adminCredential = generated.find((row) => row.isAdmin);
  if (adminCredential) {
    const line = `账号：${adminCredential.username}\n初始密码：${adminCredential.password}\n首次登录后必须修改密码，修改成功后请删除本文件。\n`;
    fs.writeFileSync(path.join(dataDir, 'initial-credentials-admin.txt'), line, { mode: 0o600 });
    try {
      fs.chmodSync(path.join(dataDir, 'initial-credentials-admin.txt'), 0o600);
    } catch {
      /* 文件系统不支持 chmod 时保持默认权限 */
    }
    console.log(
      `[auth] 种子管理员初始凭据（仅本次打印，请立即保存）：${adminCredential.username} / ${adminCredential.password}`
    );
  }

  const others = generated.filter((row) => !row.isAdmin);
  if (others.length) {
    const file = path.join(dataDir, 'initial-credentials.csv');
    // 合并而不是覆盖：后续迁移新增账号时不能冲掉已有临时密码
    const existing = new Map();
    try {
      const lines = fs.readFileSync(file, 'utf8').split('\n').slice(1);
      for (const line of lines) {
        if (!line.trim()) continue;
        const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || [];
        const values = cells.slice(0, 3).map((cell) =>
          cell.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"')
        );
        if (values[1]) existing.set(values[1], values);
      }
    } catch {
      /* 首次生成时没有历史文件 */
    }
    for (const row of others) existing.set(row.username, [row.name, row.username, row.password]);
    const quote = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const lines = ['name,username,tempPassword', ...[...existing.values()].map((row) => row.map(quote).join(','))];
    fs.writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* 文件系统不支持 chmod 时保持默认权限 */
    }
    console.log(`[auth] 已为 ${others.length} 位成员生成初始密码：data/initial-credentials.csv（0600）`);
  }

  seedMenus(db);
  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES ('p0a', '2026.12.p0a.2')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run();
}

/**
 * P0a 补丁：Agent/MCP 令牌与调用审计。
 * - apiTokens：每用户令牌或服务令牌，库里只存 SHA-256，明文只在签发时展示一次；
 * - mcpToolCalls：Agent 工具调用审计（身份、令牌、目标实体、结果、耗时）；
 * 幂等：表已存在时只补索引，不覆盖已有令牌。
 */
function migrateMcpAuth() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS apiTokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tokenHash TEXT NOT NULL UNIQUE,
      tokenPrefix TEXT NOT NULL DEFAULT '',
      userId INTEGER NOT NULL REFERENCES systemUsers(id) ON DELETE CASCADE,
      name TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'user',
      scopes TEXT NOT NULL DEFAULT '[]',
      expiresAt TEXT NOT NULL,
      revokedAt TEXT,
      revokedBy TEXT NOT NULL DEFAULT '',
      revokeReason TEXT NOT NULL DEFAULT '',
      lastUsedAt TEXT,
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_apiTokens_user ON apiTokens(userId, revokedAt);

    CREATE TABLE IF NOT EXISTS mcpToolCalls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requestId TEXT NOT NULL DEFAULT '',
      toolName TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT '',
      actorType TEXT NOT NULL DEFAULT '',
      actorUserId INTEGER,
      tokenId INTEGER,
      client TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      argsDigest TEXT NOT NULL DEFAULT '',
      entityType TEXT NOT NULL DEFAULT '',
      entityId TEXT NOT NULL DEFAULT '',
      method TEXT NOT NULL DEFAULT '',
      path TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'success',
      result TEXT NOT NULL DEFAULT '',
      httpStatus INTEGER,
      errorCode TEXT NOT NULL DEFAULT '',
      durationMs INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mcpToolCalls_token ON mcpToolCalls(tokenId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_mcpToolCalls_created ON mcpToolCalls(createdAt DESC);
  `);

  // 旧库补列（幂等）：审计与令牌契约字段
  ensureColumn('apiTokens', 'tokenPrefix', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('apiTokens', 'revokedBy', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('apiTokens', 'revokeReason', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('mcpToolCalls', 'actorType', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('mcpToolCalls', 'actorUserId', 'INTEGER');
  ensureColumn('mcpToolCalls', 'client', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('mcpToolCalls', 'ip', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('mcpToolCalls', 'result', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('mcpToolCalls', 'errorCode', "TEXT NOT NULL DEFAULT ''");
  // P2.5 审计串联：工作区任务与设计稿产物可直接按 jobId/artifactId 追溯
  ensureColumn('mcpToolCalls', 'jobId', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('mcpToolCalls', 'artifactId', 'INTEGER');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_apiTokens_expiry ON apiTokens(expiresAt);
    CREATE INDEX IF NOT EXISTS idx_mcpToolCalls_actor ON mcpToolCalls(actorUserId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_mcpToolCalls_entity ON mcpToolCalls(entityType, entityId);
    CREATE INDEX IF NOT EXISTS idx_mcpToolCalls_status ON mcpToolCalls(status, createdAt DESC);
  `);
  // 统一审计状态口径：success / failed / denied（历史行一次性归一）
  db.prepare("UPDATE mcpToolCalls SET status = 'success' WHERE status = 'ok'").run();
  db.prepare("UPDATE mcpToolCalls SET status = 'failed' WHERE status = 'error'").run();
  // 历史令牌补默认过期时间（90 天），避免存在永不过期的令牌；空作用域保持拒绝语义
  db.prepare('UPDATE apiTokens SET expiresAt = ? WHERE expiresAt IS NULL').run(
    new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString()
  );
  // N2：通配 * 令牌一律吊销（scope 层不允许"关掉开关"）
  db.prepare(
    `UPDATE apiTokens SET revokedAt = ?, revokedBy = 'migration', revokeReason = 'wildcard_scope'
     WHERE revokedAt IS NULL AND scopes LIKE '%"*"%'`
  ).run(new Date().toISOString());

  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES ('p0a.mcp', '2026.12.p0a.mcp.2')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run();
}

/**
 * P0b：部门组织与项目归属。
 * - `departments.managerId / parentId`、`systemUsers.departmentId`、`projects.departmentId`；
 * - 按 activeTeamId → 最早团队回填用户主部门；按负责人回填项目部门；
 * - 团队管理角色 dataScope 由 all 收紧为 department（仅首次迁移执行一次）；
 * - 输出 data/p0b-migration-report.txt（无部门/多部门冲突/无私部门项目/按部门项目数）。
 */
function migrateDepartmentsAndScope() {
  ensureColumn('departments', 'managerId', 'INTEGER REFERENCES systemUsers(id)');
  ensureColumn('departments', 'parentId', 'INTEGER REFERENCES departments(id)');
  ensureColumn('systemUsers', 'departmentId', 'INTEGER REFERENCES departments(id)');
  ensureColumn('projects', 'departmentId', 'INTEGER REFERENCES departments(id)');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_departments_parent ON departments(parentId);
    CREATE INDEX IF NOT EXISTS idx_systemUsers_department ON systemUsers(departmentId);
    CREATE INDEX IF NOT EXISTS idx_projects_department_status ON projects(departmentId, status);
    CREATE INDEX IF NOT EXISTS idx_teamMembers_user ON teamMembers(userId);
  `);

  // 已迁移过就不再回填/收紧角色，避免覆盖上线后的人工调整
  if (db.prepare("SELECT value FROM schemaMeta WHERE key = 'p0b'").get()) return;

  const now = new Date().toISOString();
  const departments = db.prepare('SELECT * FROM departments ORDER BY id').all();
  const users = db
    .prepare('SELECT id, name, departmentId, activeTeamId FROM systemUsers ORDER BY id')
    .all();
  const teams = new Map(db.prepare('SELECT id, departmentId FROM teams').all().map((row) => [row.id, row]));
  const memberships = db
    .prepare('SELECT userId, teamId FROM teamMembers ORDER BY teamId, id')
    .all();

  // 1. 部门负责人：departments.lead（姓名）→ managerId
  for (const department of departments) {
    if (department.managerId || !department.lead) continue;
    const manager = users.find((user) => user.name === department.lead);
    if (manager) {
      db.prepare('UPDATE departments SET managerId = ?, updatedAt = ? WHERE id = ?').run(
        manager.id,
        now,
        department.id
      );
    }
  }

  // 2. 用户主部门：activeTeamId 对应部门 → 最早团队部门
  const candidatesByUser = new Map();
  for (const membership of memberships) {
    const team = teams.get(membership.teamId);
    if (!team || team.departmentId === null) continue;
    if (!candidatesByUser.has(membership.userId)) candidatesByUser.set(membership.userId, []);
    const list = candidatesByUser.get(membership.userId);
    if (!list.includes(team.departmentId)) list.push(team.departmentId);
  }
  const updateUserDepartment = db.prepare('UPDATE systemUsers SET departmentId = ?, updatedAt = ? WHERE id = ?');
  for (const user of users) {
    if (user.departmentId) continue;
    const activeTeam = user.activeTeamId ? teams.get(user.activeTeamId) : null;
    const departmentId = activeTeam?.departmentId ?? candidatesByUser.get(user.id)?.[0] ?? null;
    if (departmentId !== null) {
      updateUserDepartment.run(departmentId, now, user.id);
      user.departmentId = departmentId;
    }
  }

  // 3. 项目部门：负责人主部门
  const departmentByUserName = new Map(
    db.prepare('SELECT name, departmentId FROM systemUsers').all().map((row) => [row.name, row.departmentId])
  );
  const projects = db.prepare('SELECT id, code, owner, departmentId FROM projects ORDER BY id').all();
  const updateProjectDepartment = db.prepare('UPDATE projects SET departmentId = ?, updatedAt = ? WHERE id = ?');
  for (const project of projects) {
    if (project.departmentId) continue;
    const departmentId = departmentByUserName.get(project.owner) ?? null;
    if (departmentId !== null) {
      updateProjectDepartment.run(departmentId, now, project.id);
      project.departmentId = departmentId;
    }
  }

  // 4. 团队管理角色收紧为本部门范围（不再 all）
  db.prepare(
    "UPDATE systemRoles SET dataScope = 'department', updatedAt = ? WHERE key = 'teamManager' AND dataScope = 'all'"
  ).run(now);

  // 5. 迁移报告
  const departmentRows = db.prepare('SELECT * FROM departments ORDER BY id').all();
  const userRows = db
    .prepare(
      `SELECT u.id, u.name, u.departmentId, d.name AS departmentName,
              r.key AS roleKey, r.dataScope
       FROM systemUsers u
       JOIN systemRoles r ON r.id = u.roleId
       LEFT JOIN departments d ON d.id = u.departmentId
       ORDER BY u.id`
    )
    .all();
  const projectRows = db
    .prepare('SELECT p.id, p.code, p.owner, p.departmentId FROM projects p ORDER BY p.id')
    .all();
  const noDepartmentUsers = userRows.filter((row) => row.departmentId === null);
  const conflicts = [...candidatesByUser.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([userId, list]) => {
      const user = userRows.find((row) => row.id === userId);
      return `${user?.name || userId}: 候选部门 [${list.join(', ')}]，主部门 ${user?.departmentId ?? 'NULL'}`;
    });
  const noDepartmentProjects = projectRows.filter((row) => row.departmentId === null);
  const lines = [
    `PMS P0b 部门迁移报告 ${now}`,
    '',
    '## 部门概览',
    ...departmentRows.map((department) => {
      const manager = userRows.find((user) => user.id === department.managerId);
      const projectCount = projectRows.filter((row) => Number(row.departmentId) === Number(department.id)).length;
      const memberCount = userRows.filter((row) => Number(row.departmentId) === Number(department.id)).length;
      return `- #${department.id} ${department.name}｜负责人 ${manager?.name || '未指定'}｜成员 ${memberCount}｜项目 ${projectCount}`;
    }),
    '',
    `## 无部门用户（${noDepartmentUsers.length}）`,
    ...noDepartmentUsers.map((row) => `- ${row.name}（${row.roleKey}/${row.dataScope}）`),
    '',
    `## 多部门冲突用户（${conflicts.length}）`,
    ...conflicts.map((line) => `- ${line}`),
    '',
    `## 无部门项目（${noDepartmentProjects.length}）`,
    ...noDepartmentProjects.map((row) => `- ${row.code} 负责人 ${row.owner}`)
  ];
  fs.writeFileSync(path.join(dataDir, 'p0b-migration-report.txt'), `${lines.join('\n')}\n`);
  console.log(
    `[p0b] 部门迁移完成：用户无部门 ${noDepartmentUsers.length}，多部门冲突 ${conflicts.length}，项目无部门 ${noDepartmentProjects.length}；报告 data/p0b-migration-report.txt`
  );

  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES ('p0b', '2026.12.p0b')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run();
}

/**
 * S3b / S3.2：部门负责人单一真相源迁移（departments.managerId）。
 * - 幂等：只补齐 managerId 为空、且 lead 能匹配到账号的部门；已有值不覆盖；
 * - 回填：managerId ← lead（姓名）；随后把 lead 反向同步为 managerId 对应姓名（write-through 镜像）；
 * - 回滚：代码层全部按 managerId 读写，lead 同步保持最新，因此回退旧版本仍读到同一负责人；
 *   需要清空时 `UPDATE departments SET managerId = NULL WHERE ...`，lead 保留原值；
 * - 失败拒绝启动：无法匹配的 lead 默认抛错，由 runP0Migrations 回滚并 exit(1)；
 *   演示/存量脏数据可用 PMS_ORG_MIGRATION_LENIENT=1 降级为告警。
 */
function migrateDepartmentManagerSource() {
  ensureColumn('departments', 'managerId', 'INTEGER REFERENCES systemUsers(id)');
  const byName = new Map(
    db.prepare('SELECT id, name FROM systemUsers ORDER BY id').all().map((row) => [row.name, Number(row.id)])
  );
  const departments = db.prepare('SELECT id, name, lead, managerId FROM departments ORDER BY id').all();
  const now = new Date().toISOString();
  const update = db.prepare('UPDATE departments SET managerId = ?, updatedAt = ? WHERE id = ?');
  const unresolved = [];
  let filled = 0;
  for (const department of departments) {
    if (department.managerId) continue;
    const lead = String(department.lead || '').trim();
    if (!lead) continue;
    const managerId = byName.get(lead);
    if (!managerId) {
      unresolved.push(`${department.name}（lead=${lead}）`);
      continue;
    }
    update.run(managerId, now, department.id);
    filled += 1;
  }
  if (unresolved.length) {
    const message = `部门负责人迁移失败：${unresolved.length} 个部门的 lead 无法匹配账号：${unresolved.join('；')}`;
    if (process.env.PMS_ORG_MIGRATION_LENIENT === '1') {
      console.warn(`[org] ${message}（PMS_ORG_MIGRATION_LENIENT=1，降级为告警）`);
    } else {
      throw new Error(message);
    }
  }
  // lead 镜像：旧版本代码只读 lead，这里保证回退后读到与 managerId 一致的负责人
  const syncLead = db.prepare('UPDATE departments SET lead = ? WHERE id = ?');
  const mirrored = db
    .prepare(
      `SELECT d.id, d.lead, u.name AS managerName
       FROM departments d LEFT JOIN systemUsers u ON u.id = d.managerId
       WHERE d.managerId IS NOT NULL`
    )
    .all()
    .filter((row) => row.managerName && String(row.lead || '') !== row.managerName);
  for (const row of mirrored) syncLead.run(row.managerName, row.id);
  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES ('org.manager', '2026.12.s3b')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run();
  if (filled || mirrored.length) {
    console.log(
      `[org] 部门负责人回填 ${filled} 条、lead 镜像 ${mirrored.length} 条；departments.managerId 为唯一真相源`
    );
  }
}

/**
 * S3c / G3：清掉需求默认评审链里的硬编码姓名（只清「仍是旧种子值」的行，管理员另行配置的保持）。
 * 幂等：重复执行不会二次改动；回滚：重新种子即可（defaultSteps 已不含姓名）。
 */
function migrateRequirementFlowDefaults() {
  const legacy = "('[\"周扬\"]', '[\"顾行\"]', '[\"罗川\"]')";
  db.prepare(
    `UPDATE systemFlowSteps SET defaultReviewers = '[]'
      WHERE flowKey = 'requirement' AND defaultReviewers IN ${legacy}`
  ).run();
  // 全新库此时还没有统一审批流表（由 P1 迁移创建），存在才清理
  const hasUnified = db
    .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'approvalFlowSteps'")
    .get().count;
  if (Number(hasUnified) > 0) {
    db.prepare(
      `UPDATE approvalFlowSteps SET defaultReviewers = '[]'
        WHERE flowKey = 'requirementReview' AND defaultReviewers IN ${legacy}`
    ).run();
  }
  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES ('flow.requirement_defaults', '2026.12.s3c')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run();
}

/**
 * S3.3/S3.6：团队成员与主部门一致性迁移（systemUsers.departmentId 为唯一真相源）。
 * - 主部门为空、团队有部门：按团队部门补齐（与入队自动补齐同规则）；
 * - 两者都有但不一致：保留主部门，移除该团队成员关系，避免同一人两套部门归属；
 * - 报告含角色与入队/建号时间，便于人工核对；
 * - PMS_ORG_MIGRATION_DRY_RUN=1 时只出报告、不改数据、不写 marker；
 * - 幂等：schemaMeta 标记；重复执行不再改动。
 */
function orgMigrationDryRun() {
  return ['1', 'true', 'yes', 'on'].includes(
    String(process.env.PMS_ORG_MIGRATION_DRY_RUN || '').trim().toLowerCase()
  );
}

export function migrateTeamMemberDepartment() {
  const now = new Date().toISOString();
  const dryRun = orgMigrationDryRun();
  const mismatches = db
    .prepare(
      `SELECT m.id AS memberId, m.createdAt AS joinedAt,
              u.name AS userName, u.createdAt AS userCreatedAt,
              u.departmentId AS userDepartmentId,
              r.key AS roleKey, r.label AS roleLabel,
              t.name AS teamName, t.departmentId AS teamDepartmentId
       FROM teamMembers m
       JOIN systemUsers u ON u.id = m.userId
       LEFT JOIN systemRoles r ON r.id = u.roleId
       JOIN teams t ON t.id = m.teamId
       WHERE t.departmentId IS NOT NULL
         AND u.departmentId IS NOT NULL
         AND u.departmentId <> t.departmentId`
    )
    .all();
  const fills = db
    .prepare(
      `SELECT m.id AS memberId, m.createdAt AS joinedAt,
              u.id AS userId, u.name AS userName, u.createdAt AS userCreatedAt,
              r.key AS roleKey, r.label AS roleLabel,
              t.name AS teamName, t.departmentId AS teamDepartmentId
       FROM teamMembers m
       JOIN systemUsers u ON u.id = m.userId
       LEFT JOIN systemRoles r ON r.id = u.roleId
       JOIN teams t ON t.id = m.teamId
       WHERE t.departmentId IS NOT NULL AND u.departmentId IS NULL`
    )
    .all();
  if (mismatches.length || fills.length) {
    // S3.5/4.3：清理前先落一份只读体检报告，便于运维核对“谁被移出了哪个团队”；
    // 迁移本身仍以 systemUsers.departmentId 为唯一真相源。
    const lines = [
      '# 团队成员与主部门一致性报告（只读）',
      `生成时间：${now}`,
      `执行模式：${dryRun ? 'dry-run（仅报告，未改动数据）' : 'apply（已按报告执行）'}`,
      '处理口径：保留 systemUsers.departmentId（主部门）；不一致成员移除团队关系，主部门为空的成员按团队部门补齐',
      ''
    ];
    if (mismatches.length) {
      lines.push(`## 将移除的团队成员关系（${mismatches.length} 条）`);
      for (const row of mismatches) {
        lines.push(
          `- ${row.userName}（角色：${row.roleLabel || row.roleKey || '未知'}；主部门 #${row.userDepartmentId}；入队 ${row.joinedAt}；建号 ${row.userCreatedAt || '—'}）` +
            ` 不在团队「${row.teamName}」（部门 #${row.teamDepartmentId}）`
        );
      }
      lines.push('');
    }
    if (fills.length) {
      lines.push(`## 将按团队部门补齐主部门的成员（${fills.length} 条）`);
      for (const row of fills) {
        lines.push(
          `- ${row.userName}（角色：${row.roleLabel || row.roleKey || '未知'}；入队 ${row.joinedAt}；建号 ${row.userCreatedAt || '—'}）` +
            ` 将主部门补为 #${row.teamDepartmentId}（团队「${row.teamName}」）`
        );
      }
      lines.push('');
    }
    try {
      fs.writeFileSync(path.join(dataDir, 'org-team-department-report.txt'), `${lines.join('\n')}\n`);
    } catch (error) {
      console.warn('[org] 写入团队成员部门一致性报告失败：', error?.message || error);
    }
  }
  if (mismatches.length || fills.length) {
    console.warn(
      `[org] 团队成员与主部门不一致：移除 ${mismatches.length} 条、补齐 ${fills.length} 条${
        dryRun ? '（dry-run，未改动数据）' : ''
      }：${mismatches
        .map((row) => `${row.userName}@${row.teamName}`)
        .concat(fills.map((row) => `${row.userName}@${row.teamName}(补部门)`))
        .join('；')}`
    );
  }
  if (!dryRun) {
    const deleteMember = db.prepare('DELETE FROM teamMembers WHERE id = ?');
    for (const row of mismatches) deleteMember.run(row.memberId);
    const fillUser = db.prepare('UPDATE systemUsers SET departmentId = ?, updatedAt = ? WHERE id = ?');
    for (const row of fills) fillUser.run(row.teamDepartmentId, now, row.userId);
    db.prepare(
      `INSERT INTO schemaMeta (key, value) VALUES ('org.teamDepartment', '2026.12.s3.3')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run();
  }
  return { removed: mismatches.length, filled: fills.length, dryRun };
}

/**
 * 启动迁移编排（契约 §2.3）：
 * 1. 每次 schema 版本升级前把当前库快照到 data/backups/（先 WAL checkpoint，再复制并校验）；
 * 2. 三段 P0 迁移放进同一个事务，任一步失败整体回滚并拒绝启动；
 * 3. `schemaMeta` 与数据变更同事务落盘，避免"半成品"状态。
 */
const P0_SCHEMA_VERSIONS = {
  p0a: '2026.12.p0a.2',
  'p0a.mcp': '2026.12.p0a.mcp.2',
  p0b: '2026.12.p0b',
  'org.manager': '2026.12.s3b',
  'org.teamDepartment': '2026.12.s3.3',
  'flow.requirement_defaults': '2026.12.s3c',
  ...P1_SCHEMA_VERSIONS,
  ...P3_SCHEMA_VERSIONS,
  ...P4_SCHEMA_VERSIONS,
  ...P5_SCHEMA_VERSIONS,
  ...P15_SCHEMA_VERSIONS,
  ...MCP_TOOLS_SCHEMA_VERSIONS,
  ...P25_SCHEMA_VERSIONS
};

/** 返回尚未达到目标版本的 schema 键；空数组表示本次启动没有 schema 升级 */
function pendingSchemaVersions() {
  const rows = db.prepare('SELECT key, value FROM schemaMeta').all();
  const current = new Map(rows.map((row) => [row.key, row.value]));
  return Object.entries(P0_SCHEMA_VERSIONS)
    .filter(([key, version]) => current.get(key) !== version)
    .map(([key]) => key);
}

/** WAL 模式下复制主库文件前必须 checkpoint，否则备份是空壳（N1） */
/** D5：首次启动库中还没有业务表，不产生 0 表空备份 */
function databaseHasUserTables() {
  try {
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .get();
    return Number(row?.count ?? 0) > 0;
  } catch {
    return false;
  }
}

/** D5：迁移备份只在库中已有业务表时落盘，首次启动不生成 0 表空备份 */
function backupExistingDatabase(source, target) {
  if (!fs.existsSync(source) || !databaseHasUserTables()) return false;
  checkpointWal();
  fs.copyFileSync(source, target);
  try {
    assertBackupUsable(target);
    return true;
  } catch (error) {
    fs.rmSync(target, { force: true });
    console.warn('[db] 跳过空库备份：', error?.message || error);
    return false;
  }
}

function checkpointWal() {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch (error) {
    console.warn('[db] WAL checkpoint 跳过：', error?.message || error);
  }
}

/** 校验备份可打开且包含业务表，校验失败拒绝启动（N1） */
function assertBackupUsable(target) {
  const size = fs.existsSync(target) ? fs.statSync(target).size : 0;
  if (size < 4096) throw new Error(`迁移前备份不可用：文件缺失或过小（${size} 字节）`);
  let probe;
  try {
    probe = useNodeSqlite ? new nodeSqlite.DatabaseSync(target, { readOnly: true }) : new SqliteDatabase(target);
    const row = probe
      .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .get();
    const count = Number(row?.count ?? 0);
    if (count < 1) throw new Error('迁移前备份不可用：备份库中没有任何业务表');
  } finally {
    try {
      probe?.close();
    } catch {
      /* 关闭失败不影响校验结论 */
    }
  }
}

function backupBeforeP0Migration() {
  const pending = pendingSchemaVersions();
  if (!pending.length) return;
  // S3.8：dry-run 只影响 org.teamDepartment 这一项，不能连带跳过其它 schema 的备份
  if (orgMigrationDryRun() && pending.length === 1 && pending[0] === 'org.teamDepartment') {
    console.warn('[org] PMS_ORG_MIGRATION_DRY_RUN 开启：跳过迁移前备份（仅 org.teamDepartment 待升级）');
    return;
  }
  const databaseFile = path.join(dataDir, 'pms.db');
  if (!fs.existsSync(databaseFile)) return;
  // D5：全新库没有任何业务表，无需也不应生成空备份
  if (!databaseHasUserTables()) return;
  const backupDir = path.join(dataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(backupDir, `pms-pre-p0-${stamp}.db`);
  checkpointWal();
  fs.copyFileSync(databaseFile, target);
  assertBackupUsable(target);
  console.log(`[db] 迁移前备份：${target}（待升级 ${pending.join(', ')}）`);
}

function runP0Migrations() {
  try {
    backupBeforeP0Migration();
  } catch (error) {
    console.error('[db] 迁移前备份校验失败，服务拒绝启动：', error);
    process.exit(1);
  }
  try {
    db.exec('BEGIN IMMEDIATE');
    migrateAuthFoundation();
    migrateMcpAuth();
    migrateDepartmentsAndScope();
    // S3b：部门负责人收敛到 managerId（lead 退役，失败拒绝启动）
    migrateDepartmentManagerSource();
    // S3.3：团队成员与主部门一致性（主部门为唯一真相源）
    migrateTeamMemberDepartment();
    // S3c：需求默认评审链去人名
    migrateRequirementFlowDefaults();
    // P1：审批引擎、系统管理、令牌与平台事件（幂等；失败整体回滚并拒绝启动）
    runP1Migrations();
    // P2b：里程碑、点检与项目周状态（只增表/列，幂等）
    runP2bMigrations();
    // P2c：部门看板与双周点检（只增表/配置，幂等）
    runP2cMigrations();
    // P2d：可追溯链路关系表、Issue 关联列与历史回填（只增表/列，幂等）
    runP2dMigrations();
    // P3：周报五表、日报部门快照、项目周期与周报模板（只增表/列，幂等）
    runP3Migrations();
    // P4a：工作台个人状态表、配置与权限码（只增表/配置，幂等）
    runP4Migrations();
    // P5a：制品、发布单、通道指针与升级事件（只增表/配置，幂等）
    runP5Migrations();
    // P1.5：Issue 六态、验证人、证据、SLA 与通知模板（只增表/列，幂等）
    runP15Migrations();
    // MCP 工具契约：写工具幂等表（只增表，幂等）
    runMcpToolsMigrations();
    // P2.5：临时工作区仓库 allowlist、任务与设计稿产物（只增表/账号，幂等）
    runP25Migrations();
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 回滚失败时保留原始错误 */
    }
    console.error('[db] P0 迁移失败，已回滚，服务拒绝启动：', error);
    process.exit(1);
  }
}

runP0Migrations();
