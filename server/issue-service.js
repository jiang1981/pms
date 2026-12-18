import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, uploadsDir } from './db.js';
import { can } from './rbac.js';
import { auditWrite, contextOf, emitActivity } from './audit-write.js';
import { dispatchNotification } from './notification-service.js';
import { httpError } from './validate.js';
import { startOfWeek, toDateStr } from './date.js';
import {
  ACTIVE_ISSUE_STATUSES,
  SEVERITIES,
  businessMinutesBetween,
  computeSlaDeadlines,
  isIssueOverdue,
  slaView
} from './issue-sla.js';
import { p15Flag } from './p15-flags.js';

/**
 * P1.5 Issue 闭环服务（契约 pms-p1.5-contract）：
 * - 六态状态机与统一 transition；
 * - 验证人解析（项目 test_lead 优先）与禁止自证；
 * - 证据（SHA-256、类型/大小/数量限制）；
 * - SLA 计时/扫描/提醒/升级；
 * - 工作台/看板/周报共用计数口径。
 * 路由层只做参数解析与响应包装，状态与权限判定全部收敛在这里。
 */

export const ISSUE_STATUSES = {
  open: { label: '待处理', tone: 'warning' },
  in_progress: { label: '处理中', tone: 'info' },
  resolved: { label: '已解决', tone: 'success' },
  verified: { label: '已验证', tone: 'success' },
  closed: { label: '已关闭', tone: 'neutral' },
  reopened: { label: '已重开', tone: 'warning' }
};

export const CLOSE_REASONS = {
  fixed: '已修复',
  duplicate: '重复问题',
  wontfix: '不修复',
  invalid: '无效问题'
};

export const EVIDENCE_KINDS = {
  screenshot: '截图',
  log: '日志',
  report: '报告',
  other: '其他'
};

const EVIDENCE_EXTENSIONS = ['md', 'txt', 'log', 'pdf', 'png', 'jpg', 'jpeg'];
const ARCHIVE_EXTENSIONS = ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2'];

const TRANSITIONS = {
  start: { from: ['open', 'reopened'], to: 'in_progress', label: '开始处理' },
  resolve: { from: ['in_progress'], to: 'resolved', label: '标记已解决' },
  verify: { from: ['resolved'], to: 'verified', label: '验证通过' },
  close: { from: ['open', 'reopened', 'in_progress', 'verified'], to: 'closed', label: '关闭' },
  reopen: { from: ['resolved', 'verified', 'closed'], to: 'reopened', label: '重新打开' }
};

const ACTIVE = new Set(ACTIVE_ISSUE_STATUSES);

function nowIso() {
  return new Date().toISOString();
}

function configNumber(key, fallback) {
  const value = Number(db.prepare('SELECT value FROM appConfig WHERE key = ?').get(key)?.value);
  return Number.isFinite(value) ? value : fallback;
}

export function assertIssueFeatureEnabled() {
  if (!p15Flag('issue')) {
    throw httpError(404, '问题闭环增强已关闭（PMS_P15_ISSUE=0）', { code: 'ISSUE_FEATURE_DISABLED' });
  }
}

export function severityOf(value) {
  return SEVERITIES.includes(value) ? value : 'P1';
}

/* ------------------------------ 成员与角色 ------------------------------ */

function projectOf(issue) {
  if (!issue?.projectId) return null;
  return (
    db
      .prepare('SELECT id, code, name, owner, departmentId FROM projects WHERE id = ?')
      .get(Number(issue.projectId)) || null
  );
}

function activeUser(name) {
  if (!name) return null;
  return (
    db.prepare("SELECT id, name FROM systemUsers WHERE name = ? AND status = 'active'").get(String(name)) ||
    null
  );
}

function isProjectMember(projectId, name) {
  if (!projectId || !name) return false;
  const project = db.prepare('SELECT owner FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) return false;
  if (project.owner === name) return true;
  return Boolean(
    db
      .prepare('SELECT 1 FROM projectMembers WHERE projectId = ? AND userName = ?')
      .get(Number(projectId), String(name))
  );
}

/** 项目测试负责人（projectMembers.role='test_lead'，仅启用账号） */
export function testLeadsOf(projectId) {
  if (!projectId) return [];
  try {
    return db
      .prepare(
        `SELECT m.userName AS name
         FROM projectMembers m JOIN systemUsers u ON u.name = m.userName
         WHERE m.projectId = ? AND m.role = 'test_lead' AND u.status = 'active'
         ORDER BY m.id`
      )
      .all(Number(projectId))
      .map((row) => row.name)
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 验证人解析（契约 §4）：显式指定 → 项目 test_lead 第一人 → 提出人 → 项目负责人。
 * 负责人不能被自动选为验证人。
 */
export function resolveVerifier({ projectId, reporter, owner, explicit }) {
  const wanted = String(explicit || '').trim();
  if (wanted) {
    const user = activeUser(wanted);
    if (!user) throw httpError(400, `验证人「${wanted}」不存在或已停用`);
    if (projectId && !isProjectMember(projectId, wanted)) {
      throw httpError(400, `验证人「${wanted}」不是该项目成员`);
    }
    return { verifier: wanted, verifierId: user.id, source: 'explicit' };
  }
  for (const lead of testLeadsOf(projectId)) {
    if (owner && lead === owner) continue;
    const user = activeUser(lead);
    if (user) return { verifier: lead, verifierId: user.id, source: 'test_lead' };
  }
  // 负责人不能验证自己：回退链全程排除负责人，避免生成卡死 Issue
  if (reporter && reporter !== owner) {
    const reporterUser = activeUser(reporter);
    if (reporterUser) return { verifier: reporter, verifierId: reporterUser.id, source: 'reporter' };
  }
  const project = projectId ? db.prepare('SELECT owner FROM projects WHERE id = ?').get(Number(projectId)) : null;
  if (project?.owner && project.owner !== owner) {
    const projectOwner = activeUser(project.owner);
    if (projectOwner) {
      return { verifier: project.owner, verifierId: projectOwner.id, source: 'project_owner' };
    }
  }
  throw httpError(400, '没有可用的验证人（负责人不能验证自己），请指定验证人或先设置项目测试负责人', {
    code: 'ISSUE_NO_VERIFIER'
  });
}

export function isVerifierOf(issue, name) {
  if (!name) return false;
  if (issue.verifier && issue.verifier === name) return true;
  return Boolean(issue.verifierId) && Number(issue.verifierId) === Number(activeUser(name)?.id);
}

function roleFacts(issue, actorName, actor) {
  const project = projectOf(issue);
  const leads = testLeadsOf(issue.projectId);
  return {
    project,
    testLeads: leads,
    isOwner: Boolean(actorName) && issue.owner === actorName,
    isReporter: Boolean(actorName) && issue.reporter === actorName,
    isVerifier: isVerifierOf(issue, actorName),
    isTestLead: Boolean(actorName) && leads.includes(actorName),
    isProjectOwner: Boolean(project?.owner) && project.owner === actorName,
    isAdmin: actor?.roleKey === 'admin' || can(actor, 'system:audit')
  };
}

/**
 * 动作准入（契约 §3.2）：身份优先；issue:* 权限码作为补充，管理员在关闭/重开上不受限。
 * 返回 { allowed, reason }，路由层据此生成 actions 列表。
 */
export function canPerform(issue, action, actorName, actor) {
  const facts = roleFacts(issue, actorName, actor);
  const perm = (key) => can(actor, key);
  switch (action) {
    case 'start':
      return facts.isOwner || facts.isTestLead || perm('issue:update')
        ? { allowed: true }
        : { allowed: false, reason: '只有负责人、测试负责人或有处理权限的人可以接单' };
    case 'resolve':
      return facts.isOwner || facts.isTestLead || facts.isAdmin
        ? { allowed: true }
        : { allowed: false, reason: '只有负责人或测试负责人可以标记已解决' };
    case 'verify':
      if (facts.isOwner) {
        // 只有「负责人 = 验证人」才是自证冲突；负责人并非验证人时属于越权
        if (issue.verifier && issue.owner && issue.verifier === issue.owner) {
          return {
            allowed: false,
            reason: '负责人不能验证自己的修复，请改派验证人',
            code: 'ISSUE_SELF_VERIFY'
          };
        }
        return {
          allowed: false,
          reason: '负责人不能验证自己的修复，请由验证人、提出人或测试负责人验证',
          code: 'ISSUE_FORBIDDEN'
        };
      }
      return facts.isVerifier || facts.isReporter || facts.isTestLead || perm('issue:verify')
        ? { allowed: true }
        : { allowed: false, reason: '只有验证人、提出人、测试负责人或有验证权限的人可以验证', code: 'ISSUE_FORBIDDEN' };
    case 'close':
      if (issue.status === 'verified') {
        return facts.isVerifier || facts.isReporter || facts.isTestLead || facts.isProjectOwner || perm('issue:close') || facts.isAdmin
          ? { allowed: true }
          : { allowed: false, reason: '只有验证人、提出人、测试负责人或项目负责人可以关闭' };
      }
      return facts.isReporter || facts.isTestLead || facts.isAdmin || perm('issue:close')
        ? { allowed: true }
        : { allowed: false, reason: '只有提出人、测试负责人或管理员可以关闭' };
    case 'reopen': {
      // 管理员不限窗口；有 issue:reopen 或身份命中者受 30 天窗口约束
      if (facts.isAdmin) return { allowed: true };
      const privileged = facts.isVerifier || facts.isReporter || facts.isTestLead || perm('issue:reopen');
      if (issue.status !== 'closed') {
        return privileged
          ? { allowed: true }
          : { allowed: false, reason: '只有验证人、提出人、测试负责人或有重开权限的人可以重开' };
      }
      if (!privileged) {
        return { allowed: false, reason: '只有提出人、测试负责人、验证人或管理员可以重开已关闭问题' };
      }
      const windowDays = configNumber('issueSlaReopenWindowDays', 30);
      const closedAt = issue.closedAt || issue.updatedAt;
      if (closedAt) {
        const elapsed = (Date.now() - new Date(closedAt).getTime()) / 86400000;
        if (elapsed > windowDays) {
          return { allowed: false, reason: `已超过 ${windowDays} 天重开窗口，请联系管理员` };
        }
      }
      return { allowed: true };
    }
    default:
      return { allowed: false, reason: '未知动作' };
  }
}

export function issueActions(issue, actorName, actor) {
  if (!p15Flag('issue')) return [];
  return Object.keys(TRANSITIONS).filter((action) => {
    if (!TRANSITIONS[action].from.includes(issue.status)) return false;
    return canPerform(issue, action, actorName, actor).allowed;
  });
}

/* ------------------------------ 通知 ------------------------------ */

function channels() {
  return p15Flag('im') ? ['inbox', 'im'] : ['inbox'];
}

function notifyIssue(issue, recipients, { kind, title, body, sender = '' }) {
  const targets = Array.from(new Set((recipients || []).filter(Boolean))).filter(
    (name) => name !== sender
  );
  if (!targets.length) return { delivered: 0 };
  const project = projectOf(issue);
  return dispatchNotification({
    recipients: targets,
    channels: channels(),
    kind,
    title,
    body,
    sender,
    link: `/issues/${issue.id}`,
    extra: {
      app: 'pms',
      event: kind,
      issue: {
        id: issue.id,
        code: issue.code,
        title: issue.title,
        severity: issue.severity,
        status: issue.status,
        url: `/issues/${issue.id}`
      }
    }
  });
}

/* ------------------------------ 数据读取 ------------------------------ */

export function issueById(id) {
  return db.prepare('SELECT * FROM issues WHERE id = ?').get(Number(id)) || null;
}

export function listIssueEvidences(issueId, { includeDeleted = false } = {}) {
  return db
    .prepare(
      `SELECT * FROM issueEvidences
       WHERE issueId = ? ${includeDeleted ? '' : "AND status = 'active'"}
       ORDER BY createdAt DESC, id DESC`
    )
    .all(Number(issueId))
    .map((row) => ({
      ...row,
      kindLabel: EVIDENCE_KINDS[row.kind] || '其他',
      url: `/api/uploads/${row.storedName}`
    }));
}

export function activeEvidenceStats(issueId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(sizeBytes), 0) AS bytes
       FROM issueEvidences WHERE issueId = ? AND status = 'active'`
    )
    .get(Number(issueId));
  return { count: Number(row?.count || 0), bytes: Number(row?.bytes || 0) };
}

function refreshEvidenceCount(issueId) {
  const { count } = activeEvidenceStats(issueId);
  db.prepare('UPDATE issues SET evidenceCount = ?, updatedAt = ? WHERE id = ?').run(
    count,
    nowIso(),
    Number(issueId)
  );
  return count;
}

/* ------------------------------ 状态机 ------------------------------ */

function eventOf(issue, actorName, action, { fromValue, toValue, detail = '', field = null } = {}) {
  db.prepare(
    `INSERT INTO issueEvents (issueId, actor, action, field, fromValue, toValue, detail, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(Number(issue.id), actorName, action, field, fromValue ?? null, toValue ?? null, detail || '', nowIso());
}

function auditOf(req, issue, action, detail, before, after) {
  auditWrite({
    ...contextOf(req),
    action,
    entityType: 'issue',
    entityId: String(issue.id),
    detail,
    before,
    after
  });
}

function activityOf(issue, actorName, type, payload) {
  emitActivity({
    scopeType: 'project',
    scopeId: String(issue.projectId || ''),
    projectId: issue.projectId || null,
    type,
    actor: actorName,
    actorType: 'user',
    payload: {
      issueId: issue.id,
      code: issue.code,
      title: issue.title,
      name: issue.title,
      ...payload
    }
  });
}

function validateTransitionPayload(action, body) {
  const resolution = String(body?.resolution || '').trim();
  const closeReason = String(body?.closeReason || '').trim();
  const reason = String(body?.reason || '').trim();
  const note = String(body?.note || '').trim().slice(0, 500);
  if (action === 'resolve' && !resolution) {
    throw httpError(400, '请填写解决说明后再标记已解决', { code: 'ISSUE_RESOLUTION_REQUIRED' });
  }
  if (action === 'close') {
    if (closeReason && !CLOSE_REASONS[closeReason]) {
      throw httpError(400, `关闭原因只能是 ${Object.keys(CLOSE_REASONS).join(' / ')}`);
    }
  }
  if (action === 'reopen' && !reason) {
    throw httpError(400, '请填写重开原因', { code: 'ISSUE_REOPEN_REASON_REQUIRED' });
  }
  return { resolution, closeReason, reason, note };
}

function evidenceIdsOf(body) {
  const raw = Array.isArray(body?.evidenceIds) ? body.evidenceIds : [];
  return raw.map((item) => Number(item)).filter((item) => Number.isInteger(item) && item > 0);
}

/**
 * 统一状态流转（契约 §8.2）：
 * - expectedStatus 不一致 → 409 ISSUE_STATUS_CONFLICT；
 * - 重复动作幂等返回当前状态，不重复写事件；
 * - 所有动作写 issueEvents + systemAuditLogs + activityEvents。
 */
export function transitionIssue({ issue, action, body = {}, req = null, actorName = '' }) {
  assertIssueFeatureEnabled();
  const name = actorName || req?.actorName || '';
  const actor = req?.actor || { name, permissions: [], roleKey: '' };
  const definition = TRANSITIONS[action];
  if (!definition) throw httpError(400, `不支持的动作：${action}`, { code: 'ISSUE_ACTION_INVALID' });
  const expected = String(body.expectedStatus || '').trim();
  if (expected && expected !== issue.status) {
    throw httpError(409, `Issue 当前状态是「${ISSUE_STATUSES[issue.status]?.label || issue.status}」，请刷新后重试`, {
      code: 'ISSUE_STATUS_CONFLICT',
      currentStatus: issue.status
    });
  }
  // 幂等：已经处于目标状态
  if (issue.status === definition.to) {
    return {
      issue,
      applied: false,
      effects: ['当前已是目标状态，未重复记录'],
      actions: issueActions(issue, name, actor)
    };
  }
  if (!definition.from.includes(issue.status)) {
    throw httpError(
      409,
      `「${ISSUE_STATUSES[issue.status]?.label || issue.status}」不能执行「${definition.label}」`,
      { code: 'ISSUE_STATUS_CONFLICT', currentStatus: issue.status, action }
    );
  }
  const verdict = canPerform(issue, action, name, actor);
  if (!verdict.allowed) {
    const code = verdict.code || (action === 'verify' ? 'ISSUE_SELF_VERIFY' : 'ISSUE_FORBIDDEN');
    throw httpError(code === 'ISSUE_SELF_VERIFY' ? 409 : 403, verdict.reason, { code });
  }
  const payload = validateTransitionPayload(action, body);
  if (action === 'close' && issue.status !== 'verified' && !payload.closeReason) {
    throw httpError(400, '请选择关闭原因', { code: 'ISSUE_CLOSE_REASON_REQUIRED' });
  }

  // 证据校验：P0/P1 resolve 必须至少 1 条证据（本次提交或历史）
  let linkedEvidence = 0;
  if (action === 'resolve') {
    const ids = evidenceIdsOf(body);
    if (ids.length) {
      const rows = db
        .prepare(
          `SELECT id FROM issueEvidences
           WHERE issueId = ? AND status = 'active' AND id IN (${ids.map(() => '?').join(',')})`
        )
        .all(Number(issue.id), ...ids);
      linkedEvidence = rows.length;
      if (linkedEvidence !== ids.length) {
        throw httpError(400, '部分证据不存在或已删除，请刷新后重试', { code: 'ISSUE_EVIDENCE_INVALID' });
      }
    }
    const required = ['P0', 'P1'].includes(issue.severity);
    const total = activeEvidenceStats(issue.id).count;
    if (required && total < 1) {
      throw httpError(409, `${issue.severity} Issue 解决前必须上传至少 1 条证据（截图/日志/报告）`, {
        code: 'ISSUE_EVIDENCE_REQUIRED'
      });
    }
  }

  const now = nowIso();
  const before = { status: issue.status };
  const effects = [];
  const updates = { status: definition.to, updatedAt: now };

  if (action === 'start') {
    updates.firstResponseAt = issue.firstResponseAt || now;
    updates.slaPausedAt = null;
  }
  if (action === 'resolve') {
    updates.resolution = payload.resolution;
    updates.resolvedAt = now;
    updates.slaPausedAt = now;
    if (!issue.firstResponseAt) updates.firstResponseAt = now;
  }
  if (action === 'verify') {
    updates.verifiedAt = now;
    updates.verifiedBy = name;
    updates.slaPausedAt = now;
    if (!issue.verifier) {
      updates.verifier = name;
      updates.verifierId = activeUser(name)?.id ?? null;
    }
  }
  if (action === 'close') {
    updates.closedAt = now;
    updates.closedBy = name;
    updates.closeReason = payload.closeReason || (issue.status === 'verified' ? 'fixed' : 'fixed');    if (!updates.resolution && !issue.resolution) updates.resolution = payload.resolution || '';
  }
  if (action === 'reopen') {
    updates.reopenedAt = now;
    updates.reopenedBy = name;
    updates.reopenCount = Number(issue.reopenCount || 0) + 1;
    updates.reopenReason = payload.reason;
    updates.verifiedAt = null;
    updates.verifiedBy = '';
    updates.closedAt = null;
    updates.closedBy = '';
    updates.closeReason = '';
    updates.slaPausedAt = null;
    updates.firstResponseAt = null;
    updates.lastSlaRemindAt = null;
    // 重开是新处理周期：解决 SLA 从当前时间重算，响应 SLA 不再考核（契约 D5）
    const deadlines = computeSlaDeadlines({ createdAt: issue.createdAt, severity: issue.severity, from: now });
    updates.responseDueAt = null;
    updates.resolveDueAt = deadlines.resolveDueAt;
  }

  const columns = Object.keys(updates);
  db.prepare(`UPDATE issues SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`).run(
    ...columns.map((column) => updates[column]),
    Number(issue.id)
  );

  const refreshed = issueById(issue.id);
  const statusLabel = ISSUE_STATUSES[definition.to]?.label || definition.to;
  const fromLabel = ISSUE_STATUSES[issue.status]?.label || issue.status;
  eventOf(refreshed, name, 'status', { field: 'status', fromValue: issue.status, toValue: definition.to });
  if (action === 'resolve') {
    eventOf(refreshed, name, 'resolution', { detail: payload.resolution });
  }
  if (action === 'verify') {
    eventOf(refreshed, name, 'verify', { detail: payload.note || '验证通过' });
  }
  if (action === 'close') {
    eventOf(refreshed, name, 'close', {
      field: 'closeReason',
      toValue: updates.closeReason,
      detail: `${CLOSE_REASONS[updates.closeReason] || updates.closeReason}${payload.note ? ` · ${payload.note}` : ''}`
    });
  }
  if (action === 'reopen') {
    eventOf(refreshed, name, 'reopen', { detail: payload.reason });
  }
  auditOf(
    req,
    refreshed,
    `issue_${action}`,
    `Issue ${issue.code} ${fromLabel} → ${statusLabel}`,
    before,
    { status: definition.to, resolution: payload.resolution, closeReason: updates.closeReason, reason: payload.reason }
  );

  const activityType =
    action === 'start'
      ? 'issue.started'
      : action === 'resolve'
        ? 'issue.resolved'
        : action === 'verify'
          ? 'issue.verified'
          : action === 'close'
            ? 'issue.closed'
            : 'issue.reopened';
  activityOf(refreshed, name, activityType, {
    summary: `Issue ${issue.code} ${fromLabel} → ${statusLabel}`,
    fromStatus: issue.status,
    status: definition.to,
    reason: payload.reason || payload.closeReason || '',
    note: payload.note || ''
  });

  const project = projectOf(refreshed);
  const leads = testLeadsOf(refreshed.projectId);
  if (action === 'start') {
    notifyIssue(refreshed, [refreshed.reporter, refreshed.verifier], {
      kind: 'issue_status_changed',
      title: `Issue 已接单：${refreshed.code} ${refreshed.title}`,
      body: `${name} 已开始处理（${refreshed.severity}）。`,
      sender: name
    });
    effects.push('已通知提出人与验证人');
  }
  if (action === 'resolve') {
    notifyIssue(refreshed, [refreshed.verifier, refreshed.reporter, ...leads], {
      kind: 'issue_status_changed',
      title: `Issue 待验证：${refreshed.code} ${refreshed.title}`,
      body: `${name} 已提交解决说明：${payload.resolution.slice(0, 80)}`,
      sender: name
    });
    effects.push('已通知验证人与提出人');
  }
  if (action === 'verify') {
    notifyIssue(refreshed, [refreshed.reporter, refreshed.owner, ...leads], {
      kind: 'issue_verified',
      title: `Issue 验证通过：${refreshed.code} ${refreshed.title}`,
      body: `${name} 验证通过，等待关闭。`,
      sender: name
    });
    effects.push('已通知提出人与负责人');
  }
  if (action === 'close') {
    notifyIssue(refreshed, [refreshed.reporter, refreshed.owner, refreshed.verifier, ...leads], {
      kind: 'issue_status_changed',
      title: `Issue 已关闭：${refreshed.code} ${refreshed.title}`,
      body: `关闭原因：${CLOSE_REASONS[updates.closeReason] || updates.closeReason}`,
      sender: name
    });
    effects.push('已通知相关成员');
  }
  if (action === 'reopen') {
    notifyIssue(refreshed, [refreshed.owner, refreshed.verifier, ...leads], {
      kind: 'issue_reopened',
      title: `Issue 已重开：${refreshed.code} ${refreshed.title}`,
      body: `重开原因：${payload.reason}`,
      sender: name
    });
    effects.push('已通知负责人与验证人');
  }

  return {
    issue: refreshed,
    applied: true,
    effects,
    actions: issueActions(refreshed, name, actor)
  };
}

/* ------------------------------ 证据 ------------------------------ */

function sanitizeFileName(value) {
  const base = path.basename(String(value || '').replace(/\\/g, '/'));
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '').trim();
  return (cleaned || 'evidence').slice(0, 120);
}

function extensionOf(name) {
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index + 1).toLowerCase() : '';
}

export function addIssueEvidence({ issue, actorName, actor, body = {}, req = null }) {
  assertIssueFeatureEnabled();
  const fileName = sanitizeFileName(body.fileName);
  const extension = extensionOf(fileName);
  const allowArchive = Number(configNumber('issueEvidenceAllowArchive', 0)) === 1;
  const allowed = allowArchive ? [...EVIDENCE_EXTENSIONS, ...ARCHIVE_EXTENSIONS] : EVIDENCE_EXTENSIONS;
  if (!allowed.includes(extension)) {
    throw httpError(400, `证据格式不支持（${extension || '无扩展名'}），请上传 ${allowed.join(' / ')}`, {
      code: 'ISSUE_EVIDENCE_TYPE'
    });
  }
  const kind = String(body.kind || 'other');
  if (!EVIDENCE_KINDS[kind]) {
    throw httpError(400, `证据类型只能是 ${Object.keys(EVIDENCE_KINDS).join(' / ')}`, {
      code: 'ISSUE_EVIDENCE_KIND'
    });
  }
  const raw = typeof body.data === 'string' ? body.data : '';
  if (!raw) throw httpError(400, '证据内容为空，请重新上传', { code: 'ISSUE_EVIDENCE_EMPTY' });
  const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length) throw httpError(400, '证据内容为空，请重新上传', { code: 'ISSUE_EVIDENCE_EMPTY' });
  const maxBytes = configNumber('issueEvidenceMaxBytes', 20 * 1024 * 1024);
  if (buffer.length > maxBytes) {
    throw httpError(413, `单条证据不能超过 ${Math.round(maxBytes / 1024 / 1024)}MB`, {
      code: 'ISSUE_EVIDENCE_TOO_LARGE'
    });
  }
  const maxCount = configNumber('issueEvidenceMaxCount', 10);
  const stats = activeEvidenceStats(issue.id);
  if (stats.count >= maxCount) {
    throw httpError(400, `每个 Issue 最多 ${maxCount} 条证据`, { code: 'ISSUE_EVIDENCE_LIMIT' });
  }
  const maxTotal = configNumber('issueEvidenceTotalBytes', 100 * 1024 * 1024);
  if (stats.bytes + buffer.length > maxTotal) {
    throw httpError(400, `证据总大小不能超过 ${Math.round(maxTotal / 1024 / 1024)}MB`, {
      code: 'ISSUE_EVIDENCE_TOTAL'
    });
  }
  const note = String(body.note || '').trim().slice(0, 200);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const duplicate = db
    .prepare("SELECT id FROM issueEvidences WHERE issueId = ? AND sha256 = ? AND status = 'active'")
    .get(Number(issue.id), sha256);

  fs.mkdirSync(uploadsDir, { recursive: true });
  const storedName = `issue-evidence-${issue.id}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${extension}`;
  fs.writeFileSync(path.join(uploadsDir, storedName), buffer);

  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO issueEvidences
       (issueId, kind, fileName, storedName, mimeType, sizeBytes, sha256, note, uploadedBy, createdAt, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`
    )
    .run(
      Number(issue.id),
      kind,
      fileName,
      storedName,
      String(body.mimeType || '').slice(0, 120),
      buffer.length,
      sha256,
      note,
      actorName,
      now
    );
  const count = refreshEvidenceCount(issue.id);
  const evidenceId = Number(result.lastInsertRowid);
  eventOf(issue, actorName, 'evidence', {
    detail: `${EVIDENCE_KINDS[kind]} ${fileName}（${(buffer.length / 1024).toFixed(1)} KB）${note ? ` · ${note}` : ''}`
  });
  auditOf(req, issue, 'issue_evidence_added', `上传证据 ${fileName}`, null, {
    evidenceId,
    sha256,
    sizeBytes: buffer.length
  });
  activityOf(issue, actorName, 'issue.evidence_added', {
    summary: `上传证据 ${fileName}`,
    evidenceId,
    kind,
    sha256,
    sizeBytes: buffer.length
  });
  notifyIssue(issue, [issue.verifier, issue.owner], {
    kind: 'issue_evidence_added',
    title: `Issue 新增证据：${issue.code} ${issue.title}`,
    body: `${actorName} 上传了${EVIDENCE_KINDS[kind]} ${fileName}`,
    sender: actorName
  });
  return {
    evidence: listIssueEvidences(issue.id).find((row) => row.id === evidenceId),
    duplicate: Boolean(duplicate),
    evidenceCount: count
  };
}

export function deleteIssueEvidence({ issue, evidenceId, actorName, actor, req = null }) {
  assertIssueFeatureEnabled();
  const row = db
    .prepare("SELECT * FROM issueEvidences WHERE id = ? AND issueId = ? AND status = 'active'")
    .get(Number(evidenceId), Number(issue.id));
  if (!row) throw httpError(404, '证据不存在或已删除', { code: 'ISSUE_EVIDENCE_NOT_FOUND' });
  const isAdmin = actor?.roleKey === 'admin' || can(actor, 'system:audit');
  if (row.uploadedBy !== actorName && !isAdmin) {
    throw httpError(403, '只有上传人或管理员可以删除证据', { code: 'ISSUE_EVIDENCE_FORBIDDEN' });
  }
  db.prepare("UPDATE issueEvidences SET status = 'deleted' WHERE id = ?").run(row.id);
  const count = refreshEvidenceCount(issue.id);
  eventOf(issue, actorName, 'evidence', { detail: `删除证据 ${row.fileName}` });
  auditOf(req, issue, 'issue_evidence_deleted', `删除证据 ${row.fileName}`, { evidenceId: row.id }, null);
  activityOf(issue, actorName, 'issue.evidence_deleted', {
    summary: `删除证据 ${row.fileName}`,
    evidenceId: row.id
  });
  return { ok: true, evidenceCount: count };
}

/* ------------------------------ 计数口径 ------------------------------ */

/** 工作台/看板/周报共用的唯一口径（契约 §7） */
export function issueCountsOf(rows, now = new Date()) {
  const weekStartMs = new Date(`${startOfWeek(now)}T00:00:00`).getTime();
  const list = Array.isArray(rows) ? rows : [];
  const isActive = (issue) => ACTIVE.has(issue.status);
  const overdue = list.filter((issue) => isIssueOverdue(issue, now));
  return {
    all: list.length,
    open: list.filter((issue) => issue.status === 'open').length,
    in_progress: list.filter((issue) => issue.status === 'in_progress').length,
    resolved: list.filter((issue) => issue.status === 'resolved').length,
    verified: list.filter((issue) => issue.status === 'verified').length,
    closed: list.filter((issue) => issue.status === 'closed').length,
    reopened: list.filter((issue) => issue.status === 'reopened').length,
    active: list.filter(isActive).length,
    pendingVerify: list.filter((issue) => issue.status === 'resolved').length,
    verifiedPendingClose: list.filter((issue) => issue.status === 'verified').length,
    critical: list.filter((issue) => isActive(issue) && issue.severity === 'P0').length,
    p0p1: list.filter((issue) => isActive(issue) && ['P0', 'P1'].includes(issue.severity)).length,
    overdue: overdue.length,
    breached: list.filter((issue) => isActive(issue) && slaView(issue, now).status === 'breached').length,
    resolvedThisWeek: list.filter(
      (issue) => issue.resolvedAt && new Date(issue.resolvedAt).getTime() >= weekStartMs
    ).length,
    verifiedThisWeek: list.filter(
      (issue) => issue.verifiedAt && new Date(issue.verifiedAt).getTime() >= weekStartMs
    ).length,
    closedThisWeek: list.filter(
      (issue) => issue.closedAt && new Date(issue.closedAt).getTime() >= weekStartMs
    ).length
  };
}

export function slaSummaryOf(rows, now = new Date()) {
  const list = Array.isArray(rows) ? rows : [];
  const counts = issueCountsOf(list, now);
  const responded = list.filter((issue) => issue.firstResponseAt && issue.createdAt);
  const responseMinutes = responded.map((issue) =>
    Math.max(0, businessMinutesBetween(new Date(issue.createdAt), new Date(issue.firstResponseAt), 'workday'))
  );
  const resolveHours = list
    .filter((issue) => issue.resolvedAt && issue.createdAt)
    .map((issue) =>
      Math.max(0, businessMinutesBetween(new Date(issue.createdAt), new Date(issue.resolvedAt), 'workday')) / 60
    );
  const avg = (values) =>
    values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10 : 0;
  const active = list.filter((issue) => ACTIVE.has(issue.status));
  const responseBreached = active.filter(
    (issue) => !issue.firstResponseAt && issue.responseDueAt && new Date(issue.responseDueAt) < now
  ).length;
  const resolveBreached = active.filter(
    (issue) => issue.resolveDueAt && new Date(issue.resolveDueAt) < now
  ).length;
  const bySeverity = SEVERITIES.map((severity) => {
    const ofSeverity = active.filter((issue) => issue.severity === severity);
    return {
      severity,
      active: ofSeverity.length,
      breached: ofSeverity.filter((issue) => slaView(issue, now).status === 'breached').length
    };
  });
  const topOverdue = active
    .map((issue) => ({ issue, view: slaView(issue, now) }))
    .filter((item) => item.view.status === 'breached' || isIssueOverdue(item.issue, now))
    .sort((a, b) => {
      const left = a.view.resolveRemainingMinutes ?? 0;
      const right = b.view.resolveRemainingMinutes ?? 0;
      return left - right;
    })
    .slice(0, 5)
    .map(({ issue, view }) => ({
      id: issue.id,
      code: issue.code,
      title: issue.title,
      owner: issue.owner,
      severity: issue.severity,
      status: issue.status,
      slaStatus: view.status,
      resolveDueAt: issue.resolveDueAt || null
    }));
  return {
    counts,
    response: {
      avgMinutes: avg(responseMinutes),
      // 响应逾期只统计“未首次响应”，不混入解决逾期
      breached: responseBreached,
      rate: active.length ? Math.round(((active.length - responseBreached) / active.length) * 100) / 100 : 1
    },
    resolve: {
      avgHours: avg(resolveHours),
      breached: resolveBreached,
      rate: active.length ? Math.round(((active.length - resolveBreached) / active.length) * 100) / 100 : 1
    },
    bySeverity,
    topOverdue
  };
}

/* ------------------------------ SLA 扫描与提醒 ------------------------------ */

function reminderSent(issueId, level, day) {
  try {
    return Boolean(
      db
        .prepare('SELECT 1 FROM issueSlaReminders WHERE issueId = ? AND level = ? AND sentOn = ?')
        .get(Number(issueId), level, day)
    );
  } catch {
    return false;
  }
}

function markReminder(issueId, level, day) {
  try {
    db.prepare(
      'INSERT OR IGNORE INTO issueSlaReminders (issueId, level, sentOn, sentAt) VALUES (?, ?, ?, ?)'
    ).run(Number(issueId), level, day, nowIso());
  } catch {
    /* 提醒去重失败不阻断主流程 */
  }
}

function departmentLeads(departmentId) {
  if (!departmentId) return [];
  // S3b / I5：部门负责人以 departments.managerId 为准；lead 仅作为未迁移部门的兜底
  const department = db
    .prepare(
      `SELECT u.name AS managerName, d.lead AS legacyLead
         FROM departments d LEFT JOIN systemUsers u ON u.id = d.managerId
        WHERE d.id = ?`
    )
    .get(Number(departmentId));
  const managers = db
    .prepare(
      `SELECT u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
       WHERE u.status = 'active' AND u.departmentId = ? AND r.key = 'teamManager'`
    )
    .all(Number(departmentId))
    .map((row) => row.name);
  const lead = department?.managerName || department?.legacyLead || '';
  return Array.from(new Set([lead, ...managers].filter(Boolean)));
}

function auditAdmins() {
  return db
    .prepare(
      `SELECT u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
       WHERE u.status = 'active' AND (r.key = 'admin' OR r.permissions LIKE '%system:audit%')`
    )
    .all()
    .map((row) => row.name);
}

function updateSlaColumns(issue, view, extra = {}) {
  db.prepare(
    `UPDATE issues SET slaStatus = ?, slaPausedAt = ?, lastSlaRemindAt = ? WHERE id = ?`
  ).run(
    view.status,
    issue.slaPausedAt || (ACTIVE.has(issue.status) ? null : nowIso()),
    extra.lastSlaRemindAt ?? issue.lastSlaRemindAt ?? null,
    Number(issue.id)
  );
}

/**
 * 每 10 分钟扫描活跃 Issue：落库 slaStatus，按 80%/逾期/1·2 工作日升级提醒。
 * 同一 Issue + 级别 + 日期最多 1 次；resolved/verified/closed 暂停。
 */
export function scanIssueSla(now = new Date()) {
  if (!p15Flag('sla')) return { enabled: false, scanned: 0, reminded: 0, escalated: 0, breached: 0 };
  const day = toDateStr(now);
  const rows = db
    .prepare(
      `SELECT i.*, p.owner AS projectOwner, p.departmentId AS projectDepartmentId
       FROM issues i LEFT JOIN projects p ON p.id = i.projectId`
    )
    .all();
  const report = { enabled: true, scanned: 0, reminded: 0, escalated: 0, breached: 0, atRisk: 0 };
  for (const issue of rows) {
    const view = slaView(issue, now);
    if (view.status !== issue.slaStatus) {
      updateSlaColumns(issue, view);
      if (view.status === 'breached' || view.status === 'at_risk') {
        eventOf(issue, '系统', 'sla_remind', {
          field: 'slaStatus',
          fromValue: issue.slaStatus || '',
          toValue: view.status,
          detail: view.status === 'breached' ? 'SLA 已逾期' : 'SLA 接近超时'
        });
      }
    }
    if (!ACTIVE.has(issue.status)) continue;
    report.scanned += 1;
    if (view.status === 'breached') report.breached += 1;
    if (view.status === 'at_risk') report.atRisk += 1;
    const project = projectOf(issue);
    const leads = testLeadsOf(issue.projectId);
    if (view.status === 'at_risk' && !reminderSent(issue.id, 'at_risk', day)) {
      markReminder(issue.id, 'at_risk', day);
      notifyIssue(issue, [issue.owner, issue.verifier], {
        kind: 'issue_sla_at_risk',
        title: `Issue 接近超时：${issue.code} ${issue.title}`,
        body: `${issue.severity} 响应/解决时限已用 80%，请尽快处理。`,
        sender: '系统'
      });
      activityOf(issue, '系统', 'issue.sla_at_risk', { summary: `SLA 接近超时：${issue.code}` });
      report.reminded += 1;
    }
    if (view.status !== 'breached') continue;
    if (!reminderSent(issue.id, 'breach', day)) {
      markReminder(issue.id, 'breach', day);
      notifyIssue(issue, [issue.owner, issue.reporter, issue.verifier, project?.owner, ...leads], {
        kind: 'issue_sla_breach',
        title: `Issue 已逾期：${issue.code} ${issue.title}`,
        body: `${issue.severity} Issue 已超过 SLA 解决时限，请立即处理。`,
        sender: '系统'
      });
      activityOf(issue, '系统', 'issue.sla_breach', { summary: `SLA 逾期：${issue.code}` });
      report.reminded += 1;
    }
    const overdueMinutes = issue.resolveDueAt
      ? businessMinutesBetween(new Date(issue.resolveDueAt), now, 'workday')
      : 0;
    const deptDays = Number(configNumber('issueSlaEscalateDeptDays', 1)) || 1;
    const deptThreshold = issue.severity === 'P0' ? 0 : deptDays * 540;
    const adminThreshold = (Number(configNumber('issueSlaEscalateAdminDays', 2)) || 2) * 540;
    if (overdueMinutes >= deptThreshold && !reminderSent(issue.id, 'escalate_dept', day)) {
      markReminder(issue.id, 'escalate_dept', day);
      const deptNames = departmentLeads(project?.departmentId);
      notifyIssue(issue, deptNames.length ? deptNames : [project?.owner], {
        kind: 'issue_sla_escalated',
        title: `SLA 升级：${issue.code} ${issue.title}`,
        body: `${issue.severity} Issue 已逾期超过 ${deptDays} 个工作日，请部门负责人介入。`,
        sender: '系统'
      });
      activityOf(issue, '系统', 'issue.sla_escalated', {
        summary: `SLA 升级至部门负责人：${issue.code}`,
        level: 'department'
      });
      report.escalated += 1;
    }
    if (overdueMinutes >= adminThreshold && !reminderSent(issue.id, 'escalate_admin', day)) {
      markReminder(issue.id, 'escalate_admin', day);
      notifyIssue(issue, auditAdmins(), {
        kind: 'issue_sla_escalated',
        title: `SLA 升级（管理员）：${issue.code} ${issue.title}`,
        body: `${issue.severity} Issue 已逾期超过 2 个工作日，请管理员关注。`,
        sender: '系统'
      });
      activityOf(issue, '系统', 'issue.sla_escalated', {
        summary: `SLA 升级至管理员：${issue.code}`,
        level: 'admin'
      });
      report.escalated += 1;
    }
  }
  if (p15Flag('autoclose')) {
    const autoCloseMinutes = (Number(configNumber('issueSlaAutoCloseWorkdays', 3)) || 3) * 540;
    const verifiedRows = db.prepare("SELECT * FROM issues WHERE status = 'verified'").all();
    for (const issue of verifiedRows) {
      if (!issue.verifiedAt) continue;
      if (businessMinutesBetween(new Date(issue.verifiedAt), now, 'workday') < autoCloseMinutes) continue;
      const closedAt = nowIso();
      db.prepare(
        "UPDATE issues SET status = 'closed', closedAt = ?, closedBy = '系统', closeReason = COALESCE(NULLIF(closeReason, ''), 'fixed'), updatedAt = ? WHERE id = ?"
      ).run(closedAt, closedAt, Number(issue.id));
      eventOf({ ...issue, status: 'verified' }, '系统', 'close', {
        field: 'status',
        fromValue: 'verified',
        toValue: 'closed',
        detail: '已验证满 3 个工作日，系统自动关闭'
      });
      auditWrite({
        actor: '系统',
        actorType: 'system',
        action: 'issue_autoclose',
        entityType: 'issue',
        entityId: String(issue.id),
        detail: `Issue ${issue.code} 已验证满 3 个工作日，自动关闭`
      });
      activityOf(issue, '系统', 'issue.closed', { summary: `Issue ${issue.code} 自动关闭` });
      notifyIssue(issue, [issue.reporter, issue.owner, issue.verifier], {
        kind: 'issue_status_changed',
        title: `Issue 已自动关闭：${issue.code} ${issue.title}`,
        body: '已验证满 3 个工作日，系统已自动关闭；如需继续跟进可重新打开。',
        sender: '系统'
      });
      report.autoClosed = (report.autoClosed || 0) + 1;
    }
  }
  return report;
}

let slaTimer = null;
export function startIssueSlaScheduler() {
  if (!p15Flag('sla')) return null;
  const interval = Number(process.env.PMS_ISSUE_SLA_SCAN_MS) || 600000;
  const run = () => {
    try {
      scanIssueSla();
    } catch (error) {
      console.warn('[p15] SLA 扫描失败：', error?.message || error);
    }
  };
  run();
  slaTimer = setInterval(run, interval);
  slaTimer.unref?.();
  return slaTimer;
}
