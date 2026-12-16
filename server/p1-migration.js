import fs from 'node:fs';
import path from 'node:path';
import { db, dataDir } from './db.js';
import { catalogDefinitions, projectAllLegacyInstances, reconcileLegacyInstances } from './approval-legacy.js';

/**
 * P1 迁移（契约 pms-p1-system-contract §3.11 / approval-engine §10）：
 * 只新增表/列/索引，不删除、不改名任何既有字段；所有步骤幂等，重复启动不重复回填。
 * 由 db.js 的启动迁移编排调用，整体处于同一个事务中，失败回滚并拒绝启动。
 */

export const P1_SCHEMA_VERSIONS = {
  'p1.system': '2026.12.p1.system',
  'p1.approval': '2026.12.p1.approval',
  'p1.tokens': '2026.12.p1.tokens'
};

const NOTIFICATION_TEMPLATES = [
  ['approval.todo', '审批待办', 'inbox', '待审批：{{title}}', '{{initiator}} 提交了 {{flowLabel}}，请处理：{{link}}', ['title', 'initiator', 'flowLabel', 'link']],
  ['approval.overdue', '审批超时提醒', 'inbox', '审批超时：{{title}}', '「{{stepLabel}}」节点已超时 {{overdueHours}} 小时，请尽快处理：{{link}}', ['title', 'stepLabel', 'overdueHours', 'link']],
  ['approval.escalated', '审批升级', 'inbox', '审批升级：{{title}}', '「{{stepLabel}}」节点已提醒 {{remindCount}} 次仍未处理，请协调：{{link}}', ['title', 'stepLabel', 'remindCount', 'link']],
  ['approval.approved', '审批通过', 'inbox', '审批通过：{{title}}', '你提交的 {{flowLabel}} 已全部通过：{{link}}', ['title', 'flowLabel', 'link']],
  ['approval.rejected', '审批驳回', 'inbox', '审批驳回：{{title}}', '「{{stepLabel}}」节点驳回：{{note}}', ['title', 'stepLabel', 'note']],
  ['approval.withdrawn', '审批撤回', 'inbox', '审批已撤回：{{title}}', '{{initiator}} 撤回了 {{flowLabel}}：{{reason}}', ['title', 'initiator', 'flowLabel', 'reason']],
  ['system.user.created', '新建用户', 'inbox', '账号已创建：{{name}}', '管理员为你创建了账号 {{username}}，首次登录请修改密码。', ['name', 'username']],
  ['system.user.reset', '重置密码', 'inbox', '密码已重置：{{name}}', '管理员重置了你的登录密码，请使用一次性密码登录并立即修改。', ['name']],
  ['system.role.changed', '角色权限变更', 'inbox', '角色权限已更新：{{label}}', '角色「{{label}}」的权限矩阵已更新，请重新登录或刷新页面。', ['label']],
  ['system.flow.changed', '审批流变更', 'inbox', '审批流已更新：{{label}}', '审批流「{{label}}」已更新到版本 {{version}}。', ['label', 'version']],
  ['token.created', '令牌签发', 'inbox', 'API 令牌已签发：{{name}}', '令牌 {{tokenPrefix}} 已签发，有效期至 {{expiresAt}}。', ['name', 'tokenPrefix', 'expiresAt']],
  ['token.revoked', '令牌吊销', 'inbox', 'API 令牌已吊销：{{name}}', '令牌 {{tokenPrefix}} 已被吊销，原因：{{reason}}。', ['name', 'tokenPrefix', 'reason']],
  ['notification.dead_letter', '通知死信', 'inbox', '通知投递失败：{{templateKey}}', '收件人 {{recipient}} 的通知在 {{attempts}} 次尝试后进入死信。', ['templateKey', 'recipient', 'attempts']]
];

function nowIso() {
  return new Date().toISOString();
}

function columnsOf(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
}

function ensureColumn(table, name, definition) {
  const columns = columnsOf(table);
  if (columns.includes(name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  return true;
}

function schemaValue(key) {
  try {
    return db.prepare('SELECT value FROM schemaMeta WHERE key = ?').get(key)?.value ?? null;
  } catch {
    return null;
  }
}

function setSchemaValue(key, value) {
  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

function createTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS approvalFlows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flowKey TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      bizType TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      maxSteps INTEGER NOT NULL DEFAULT 8,
      allowSelfApprove INTEGER NOT NULL DEFAULT 0,
      allowSkip INTEGER NOT NULL DEFAULT 1,
      createdBy TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS approvalFlowSteps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flowId INTEGER NOT NULL REFERENCES approvalFlows(id) ON DELETE CASCADE,
      flowKey TEXT NOT NULL,
      stepKey TEXT NOT NULL,
      label TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      nodeType TEXT NOT NULL DEFAULT 'approval',
      candidateSource TEXT NOT NULL DEFAULT 'specified',
      candidateRoleKeys TEXT NOT NULL DEFAULT '[]',
      candidatePermissions TEXT NOT NULL DEFAULT '[]',
      candidateProjectRoles TEXT NOT NULL DEFAULT '[]',
      defaultReviewers TEXT NOT NULL DEFAULT '[]',
      requiredPermission TEXT NOT NULL DEFAULT '',
      approvalMode TEXT NOT NULL DEFAULT 'any',
      skippable INTEGER NOT NULL DEFAULT 0,
      checklist TEXT NOT NULL DEFAULT '[]',
      evidence TEXT NOT NULL DEFAULT '{}',
      timeoutHours INTEGER NOT NULL DEFAULT 48,
      remindIntervalHours INTEGER NOT NULL DEFAULT 24,
      maxRemind INTEGER NOT NULL DEFAULT 3,
      active INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_approvalSteps_flow_step ON approvalFlowSteps(flowKey, stepKey);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_approvalSteps_flow_seq ON approvalFlowSteps(flowId, sequence);
    CREATE INDEX IF NOT EXISTS idx_approvalSteps_flow ON approvalFlowSteps(flowKey, active, sequence);

    CREATE TABLE IF NOT EXISTS approvalInstances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flowKey TEXT NOT NULL,
      flowVersion INTEGER NOT NULL DEFAULT 1,
      bizType TEXT NOT NULL,
      bizId INTEGER NOT NULL,
      bizCode TEXT NOT NULL DEFAULT '',
      projectId INTEGER,
      departmentId INTEGER,
      title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'running',
      currentStepKey TEXT,
      initiator TEXT NOT NULL DEFAULT '',
      initiatorId INTEGER,
      idempotencyKey TEXT NOT NULL DEFAULT '',
      requestHash TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      snapshot TEXT NOT NULL DEFAULT '{}',
      legacyTable TEXT,
      legacyId INTEGER,
      createdAt TEXT NOT NULL,
      startedAt TEXT,
      finishedAt TEXT,
      finishedBy TEXT,
      finishNote TEXT NOT NULL DEFAULT '',
      withdrawnAt TEXT,
      withdrawReason TEXT NOT NULL DEFAULT '',
      cancelledAt TEXT,
      cancelReason TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_approvalInstances_idem
      ON approvalInstances(flowKey, bizType, bizId, idempotencyKey) WHERE idempotencyKey <> '';
    CREATE UNIQUE INDEX IF NOT EXISTS ux_approvalInstances_running
      ON approvalInstances(flowKey, bizType, bizId) WHERE status = 'running';
    CREATE INDEX IF NOT EXISTS idx_approvalInstances_biz ON approvalInstances(bizType, bizId);
    CREATE INDEX IF NOT EXISTS idx_approvalInstances_initiator ON approvalInstances(initiator, status, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_approvalInstances_project ON approvalInstances(projectId, status);
    CREATE INDEX IF NOT EXISTS idx_approvalInstances_dept ON approvalInstances(departmentId, status, createdAt DESC);

    CREATE TABLE IF NOT EXISTS approvalNodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      instanceId INTEGER NOT NULL REFERENCES approvalInstances(id) ON DELETE CASCADE,
      stepKey TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      nodeType TEXT NOT NULL DEFAULT 'approval',
      candidateSource TEXT NOT NULL DEFAULT '',
      reviewers TEXT NOT NULL DEFAULT '[]',
      delegatedFrom TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      decision TEXT NOT NULL DEFAULT '',
      decidedBy TEXT,
      decidedAt TEXT,
      note TEXT NOT NULL DEFAULT '',
      checklist TEXT NOT NULL DEFAULT '[]',
      evidence TEXT NOT NULL DEFAULT '{}',
      dueAt TEXT,
      remindedAt TEXT,
      remindCount INTEGER NOT NULL DEFAULT 0,
      escalatedAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_approvalNodes_instance ON approvalNodes(instanceId, sequence);
    CREATE INDEX IF NOT EXISTS idx_approvalNodes_status_due ON approvalNodes(status, dueAt);
    CREATE INDEX IF NOT EXISTS idx_approvalNodes_decided ON approvalNodes(decidedBy, decidedAt DESC);

    CREATE TABLE IF NOT EXISTS approvalNodeReviewers (
      nodeId INTEGER NOT NULL REFERENCES approvalNodes(id) ON DELETE CASCADE,
      userName TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'resolved',
      delegatedFrom TEXT,
      PRIMARY KEY (nodeId, userName)
    );
    CREATE INDEX IF NOT EXISTS idx_approvalNodeReviewers_user ON approvalNodeReviewers(userName, nodeId);

    CREATE TABLE IF NOT EXISTS approvalActions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      instanceId INTEGER NOT NULL REFERENCES approvalInstances(id) ON DELETE CASCADE,
      nodeId INTEGER,
      action TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT '',
      actorType TEXT NOT NULL DEFAULT 'user',
      note TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      requestId TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_approvalActions_instance ON approvalActions(instanceId, createdAt);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_approvalActions_request
      ON approvalActions(instanceId, requestId) WHERE requestId <> '';

    CREATE TABLE IF NOT EXISTS approvalDelegations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delegator TEXT NOT NULL,
      delegate TEXT NOT NULL,
      flowKey TEXT,
      startAt TEXT NOT NULL,
      endAt TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      createdBy TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_approvalDelegations_delegator ON approvalDelegations(delegator, active, startAt, endAt);
    CREATE INDEX IF NOT EXISTS idx_approvalDelegations_delegate ON approvalDelegations(delegate, active);

    CREATE TABLE IF NOT EXISTS activityEvents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scopeType TEXT NOT NULL DEFAULT 'system',
      scopeId TEXT NOT NULL DEFAULT '',
      projectId INTEGER,
      type TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT '',
      actorType TEXT NOT NULL DEFAULT 'user',
      payload TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_activity_scope ON activityEvents(scopeType, scopeId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_project ON activityEvents(projectId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_type ON activityEvents(type, createdAt DESC);

    CREATE TABLE IF NOT EXISTS projectMembers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      userId INTEGER,
      userName TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'member',
      addedBy TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_projectMembers_project_user ON projectMembers(projectId, userId)
      WHERE userId IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS ux_projectMembers_project_name ON projectMembers(projectId, userName);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_projectMembers_owner ON projectMembers(projectId) WHERE role = 'owner';
    CREATE INDEX IF NOT EXISTS idx_projectMembers_user ON projectMembers(userId, role);

    CREATE TABLE IF NOT EXISTS notificationTemplates (
      key TEXT PRIMARY KEY,
      label TEXT NOT NULL DEFAULT '',
      channel TEXT NOT NULL DEFAULT 'inbox',
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      variables TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      updatedBy TEXT NOT NULL DEFAULT '',
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notificationPreferences (
      userId INTEGER NOT NULL,
      kind TEXT NOT NULL,
      channels TEXT NOT NULL DEFAULT '["inbox"]',
      quietHoursStart TEXT,
      quietHoursEnd TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      updatedAt TEXT NOT NULL,
      PRIMARY KEY (userId, kind)
    );
    CREATE INDEX IF NOT EXISTS idx_notificationPrefs_user ON notificationPreferences(userId);

    CREATE TABLE IF NOT EXISTS notificationOutbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL DEFAULT 'im',
      recipient TEXT NOT NULL DEFAULT '',
      templateKey TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      lastError TEXT NOT NULL DEFAULT '',
      nextRetryAt TEXT,
      createdAt TEXT NOT NULL,
      sentAt TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_status ON notificationOutbox(status, nextRetryAt);
    CREATE INDEX IF NOT EXISTS idx_outbox_recipient ON notificationOutbox(recipient, createdAt DESC);
  `);

  // 既有表增列（幂等）
  ensureColumn('departments', 'code', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('departments', 'status', "TEXT NOT NULL DEFAULT 'active'");
  ensureColumn('departments', 'sortOrder', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('systemUsers', 'offboardedAt', 'TEXT');
  ensureColumn('systemUsers', 'offboardedBy', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('systemUsers', 'offboardReason', "TEXT NOT NULL DEFAULT ''");
  // 立项审批通过时间（projectInitiation，默认未启用）
  ensureColumn('projects', 'initiationApprovedAt', 'TEXT');
  ensureColumn('menus', 'type', "TEXT NOT NULL DEFAULT 'page'");
  ensureColumn('menus', 'status', "TEXT NOT NULL DEFAULT 'active'");
  ensureColumn('systemAuditLogs', 'actorId', 'INTEGER');
  ensureColumn('systemAuditLogs', 'actorType', "TEXT NOT NULL DEFAULT 'user'");
  ensureColumn('systemAuditLogs', 'entityType', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('systemAuditLogs', 'entityId', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('systemAuditLogs', 'requestId', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('systemAuditLogs', 'ip', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('systemAuditLogs', 'beforeJson', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn('systemAuditLogs', 'afterJson', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn('apiTokens', 'rotatedFrom', 'INTEGER');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_departments_manager ON departments(managerId);
    CREATE INDEX IF NOT EXISTS idx_systemUsers_status ON systemUsers(status);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON systemAuditLogs(entityType, entityId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_actor ON systemAuditLogs(actorId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_action ON systemAuditLogs(action, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_menus_parent ON menus(parentKey, sortOrder);
  `);
}

/** 六个 flowKey 的定义：缺什么补什么，不覆盖管理员已保存的版本 */
function seedDefinitions() {
  const stamp = nowIso();
  const insertFlow = db.prepare(
    `INSERT INTO approvalFlows (flowKey, label, description, bizType, version, enabled, maxSteps,
       allowSelfApprove, allowSkip, createdBy, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 'migration', ?, ?)`
  );
  const insertStep = db.prepare(
    `INSERT INTO approvalFlowSteps
      (flowId, flowKey, stepKey, label, sequence, nodeType, candidateSource, candidateRoleKeys,
       candidatePermissions, candidateProjectRoles, defaultReviewers, requiredPermission, approvalMode,
       skippable, checklist, evidence, timeoutHours, remindIntervalHours, maxRemind, active, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  );
  let created = 0;
  for (const definition of catalogDefinitions()) {
    const existing = db.prepare('SELECT id FROM approvalFlows WHERE flowKey = ?').get(definition.flowKey);
    if (existing) continue;
    const result = insertFlow.run(
      definition.flowKey,
      definition.label,
      definition.description,
      definition.bizType,
      definition.enabled,
      definition.maxSteps,
      definition.allowSelfApprove,
      definition.allowSkip,
      stamp,
      stamp
    );
    const flowId = Number(result.lastInsertRowid);
    definition.steps.forEach((step, index) => {
      insertStep.run(
        flowId,
        definition.flowKey,
        step.stepKey,
        step.label,
        index + 1,
        step.nodeType,
        step.candidateSource,
        JSON.stringify(step.candidateRoleKeys || []),
        JSON.stringify(step.candidatePermissions || []),
        JSON.stringify(step.candidateProjectRoles || []),
        JSON.stringify(step.defaultReviewers || []),
        step.requiredPermission || '',
        step.approvalMode || 'any',
        step.skippable ? 1 : 0,
        JSON.stringify(step.checklist || []),
        JSON.stringify(step.evidence || {}),
        Number(step.timeoutHours) || 48,
        Number(step.remindIntervalHours) || 24,
        Number(step.maxRemind) || 3,
        stamp,
        stamp
      );
    });
    created += 1;
  }
  return created;
}

function seedNotificationTemplates() {
  const stamp = nowIso();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO notificationTemplates (key, label, channel, subject, body, variables, enabled, updatedBy, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, 1, 'migration', ?)`
  );
  for (const [key, label, channel, subject, body, variables] of NOTIFICATION_TEMPLATES) {
    insert.run(key, label, channel, subject, body, JSON.stringify(variables), stamp);
  }
}

/** 每个项目一条 owner 成员行；不写任务责任人（默认不写，契约 §3.11 第 5 步） */
function backfillProjectMembers() {
  const projects = db.prepare('SELECT id, owner FROM projects ORDER BY id').all();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
     SELECT ?, (SELECT id FROM systemUsers WHERE name = ?), ?, 'owner', 'migration', ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM projectMembers WHERE projectId = ? AND role = 'owner')`
  );
  const stamp = nowIso();
  let count = 0;
  for (const project of projects) {
    if (!project.owner) continue;
    insert.run(project.id, project.owner, project.owner, stamp, stamp, project.id);
    count += 1;
  }
  return count;
}

function normalizeDataScopes() {
  const rows = db.prepare('SELECT id, key, dataScope FROM systemRoles').all();
  const update = db.prepare('UPDATE systemRoles SET dataScope = ?, updatedAt = ? WHERE id = ?');
  const stamp = nowIso();
  let changed = 0;
  for (const row of rows) {
    const current = String(row.dataScope || '').trim();
    let next = current;
    if (current === 'involved' || current === 'owned') next = current === 'owned' ? 'self' : 'project';
    else if (!['all', 'departmentAndSub', 'department', 'project', 'self'].includes(current)) next = 'project';
    if (next === current) continue;
    update.run(next, stamp, row.id);
    changed += 1;
  }
  return changed;
}

function backfillMenuTypes() {
  db.prepare("UPDATE menus SET type = 'group' WHERE path IS NULL AND type = 'page'").run();
  db.prepare("UPDATE menus SET status = 'active' WHERE status IS NULL OR status = ''").run();
}

function parsedList(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parsedObject(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 用当前流程定义构造实例快照（与 approval-service 的 snapshotOf 结构一致） */
function definitionSnapshot(flowKey) {
  const flow = db.prepare('SELECT * FROM approvalFlows WHERE flowKey = ?').get(flowKey);
  if (!flow) return null;
  const steps = db
    .prepare('SELECT * FROM approvalFlowSteps WHERE flowId = ? AND active = 1 ORDER BY sequence')
    .all(flow.id)
    .map((step) => ({
      stepKey: step.stepKey,
      label: step.label,
      sequence: step.sequence,
      nodeType: step.nodeType,
      candidateSource: step.candidateSource,
      candidateRoleKeys: parsedList(step.candidateRoleKeys),
      candidatePermissions: parsedList(step.candidatePermissions),
      candidateProjectRoles: parsedList(step.candidateProjectRoles),
      defaultReviewers: parsedList(step.defaultReviewers),
      requiredPermission: step.requiredPermission,
      approvalMode: step.approvalMode,
      skippable: Number(step.skippable) === 1,
      checklist: parsedList(step.checklist),
      evidence: parsedObject(step.evidence),
      timeoutHours: step.timeoutHours,
      remindIntervalHours: step.remindIntervalHours,
      maxRemind: step.maxRemind
    }));
  if (!steps.length) return null;
  return {
    flowKey,
    flowVersion: flow.version,
    allowSelfApprove: Number(flow.allowSelfApprove) === 1,
    allowSkip: Number(flow.allowSkip) === 1,
    steps
  };
}

/**
 * 幂等修复：旧链路投影出来的实例没有快照，补齐后清单校验、跳过开关、超时提醒
 * 才能按定义生效；已有快照的实例不覆盖（保证在途流程不受改配置影响）。
 */
export function ensureInstanceSnapshots() {
  let repaired = 0;
  const cache = new Map();
  for (const row of db.prepare('SELECT id, flowKey, snapshot FROM approvalInstances').all()) {
    const current = parsedObject(row.snapshot);
    if (Array.isArray(current.steps) && current.steps.length) continue;
    if (!cache.has(row.flowKey)) cache.set(row.flowKey, definitionSnapshot(row.flowKey));
    const snapshot = cache.get(row.flowKey);
    if (!snapshot) continue;
    db.prepare('UPDATE approvalInstances SET snapshot = ? WHERE id = ?').run(JSON.stringify(snapshot), row.id);
    repaired += 1;
  }
  return repaired;
}

function writeReport(lines) {
  try {
    fs.writeFileSync(path.join(dataDir, 'p1-migration-report.txt'), `${lines.join('\n')}\n`);
  } catch (error) {
    console.warn('[p1] 迁移报告写入失败：', error?.message || error);
  }
}

/**
 * 幂等修复：旧链路投影出的实例，其节点已有结论时补记 approvalActions，
 * 让统一时间线完整（旧接口在 P1 灰度期仍会写旧表，投影层负责补流水）。
 */
export function backfillLegacyActions() {
  const actionMap = {
    approve: 'approve',
    approved: 'approve',
    reject: 'reject',
    rejected: 'reject',
    skip: 'skip',
    skipped: 'skip',
    notify: 'notify',
    notified: 'notify'
  };
  let inserted = 0;
  const rows = db
    .prepare(
      `SELECT n.id AS nodeId, n.instanceId, n.stepKey, n.decision, n.decidedBy, n.decidedAt, n.note
       FROM approvalNodes n JOIN approvalInstances i ON i.id = n.instanceId
       WHERE i.legacyTable IS NOT NULL
         AND n.decision IN ('approve', 'approved', 'reject', 'rejected', 'skip', 'skipped', 'notify', 'notified')`
    )
    .all();
  for (const row of rows) {
    const action = actionMap[row.decision];
    const exists = db
      .prepare('SELECT id FROM approvalActions WHERE instanceId = ? AND action = ? AND COALESCE(nodeId, 0) = ?')
      .get(row.instanceId, action, row.nodeId);
    if (exists) continue;
    db.prepare(
      `INSERT INTO approvalActions (instanceId, nodeId, action, actor, actorType, note, payload, requestId, ip, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', '', ?)`
    ).run(
      row.instanceId,
      row.nodeId,
      action,
      row.decidedBy || 'system',
      row.decidedBy ? 'user' : 'system',
      row.note || '',
      JSON.stringify({ legacy: true, stepKey: row.stepKey }),
      row.decidedAt || nowIso()
    );
    inserted += 1;
  }
  return inserted;
}

/**
 * 执行 P1 迁移。返回 { createdFlows, projected, members } 供启动日志与测试断言。
 * 调用方负责事务（BEGIN IMMEDIATE / COMMIT）。
 */
export function runP1Migrations() {
  createTables();

  const firstRun = !schemaValue('p1.approval') && !schemaValue('p1.system');
  const createdFlows = seedDefinitions();
  seedNotificationTemplates();
  backfillMenuTypes();
  const repairedSnapshots = ensureInstanceSnapshots();
  if (repairedSnapshots > 0) console.log(`[p1] 已补齐 ${repairedSnapshots} 个旧实例的流程快照`);
  const repairedActions = backfillLegacyActions();
  if (repairedActions > 0) console.log(`[p1] 已补记 ${repairedActions} 条旧链路审批动作`);

  let projected = {};
  let members = 0;
  let scopeChanges = 0;
  if (firstRun) {
    // 迁移事务内投影：异常不再吞掉，失败整体回滚并拒绝启动（I2）
    projected = projectAllLegacyInstances({ transaction: false, strict: true });
  }
  // 每次启动对账旧表与统一实例，修复灰度期漂移（切回 unified 前的一致性校验）
  const reconcile = reconcileLegacyInstances({ transaction: false, strict: true });
  if (firstRun) {
    members = backfillProjectMembers();
    scopeChanges = normalizeDataScopes();
  }

  for (const [key, value] of Object.entries(P1_SCHEMA_VERSIONS)) setSchemaValue(key, value);

  if (firstRun) {
    const total = Object.values(projected).reduce((sum, value) => sum + value, 0);
    console.log(
      `[p1] 迁移完成：新增流程定义 ${createdFlows} 个，投影旧实例 ${total} 条，项目成员 ${members} 条，数据范围归一 ${scopeChanges} 个角色`
    );
    writeReport([
      `PMS P1 迁移报告 ${nowIso()}`,
      '',
      `新增流程定义：${createdFlows}`,
      `旧实例投影：${JSON.stringify(projected)}`,
      `启动对账：检查 ${reconcile.checked} 条，修复 ${reconcile.repaired} 条${
        reconcile.repairedIds?.length ? `（实例 ${reconcile.repairedIds.join('、')}）` : ''
      }`,
      `项目 owner 成员行：${members}`,
      `dataScope 归一角色数：${scopeChanges}`,
      '',
      '说明：旧表与旧列全部保留；PMS_APPROVAL_ENGINE=legacy 可回滚读写。'
    ]);
  } else if (reconcile.repaired > 0) {
    console.log(
      `[p1] 旧链路对账：检查 ${reconcile.checked} 条，修复 ${reconcile.repaired} 条漂移实例${
        reconcile.repairedIds?.length ? `（实例 ${reconcile.repairedIds.join('、')}）` : ''
      }`
    );
  }
  return { createdFlows, projected, members, scopeChanges, firstRun, reconcile };
}
