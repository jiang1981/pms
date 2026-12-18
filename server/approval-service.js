import crypto from 'node:crypto';
import { db } from './db.js';
import { assigneesOf, safeJson } from './domain.js';
import { sha256 } from './password.js';
import { httpError, text } from './validate.js';
import { auditWrite, contextOf, emitActivity } from './audit-write.js';
import { dispatchNotification, channelSummary } from './notification-service.js';
import { ALL_PERMISSIONS, mergePermissions } from './rbac.js';
import { findActiveMember } from './members.js';
import { emptyStep, FLOW_CATALOG } from './approval-flow-catalog.js';
import { defaultSteps as legacyDefaultSteps } from './flow-config.js';
import { applyProjectClose } from './project-lifecycle.js';

/**
 * P1 统一审批引擎（契约 approval-engine §4–§9）：
 * 固定流程 + 可配顺序节点；流程定义只影响新实例（发起时快照到实例与节点）；
 * 一条业务单据同一 flowKey 最多一个 running 实例；写动作强制幂等键与乐观锁；
 * 所有状态变化在同一事务内写 approvalActions + systemAuditLogs + activityEvents。
 */

const DAY_MS = 24 * 3600 * 1000;
const MAX_CANDIDATES = 20;
const REMIND_WINDOW_MS = 30 * 60 * 1000;

/**
 * flowKey ↔ bizType 白名单（B1）：创建实例只接受目录内的合法组合，
 * 防止把“需求评审”套到版本等其它业务实体上写回通过态。
 */
export const FLOW_BIZ_TYPES = {
  requirementReview: ['requirement', 'requirementChange'],
  projectChange: ['projectChange'],
  softwareRelease: ['softwareVersion'],
  taskAcceptance: ['taskAcceptance'],
  projectInitiation: ['project'],
  projectClose: ['projectClose'],
  upgradePublish: ['upgradeRelease']
};

export function allowedBizTypesOf(flowKey) {
  return FLOW_BIZ_TYPES[flowKey] || [];
}

function nowIso() {
  return new Date().toISOString();
}

function isoAfter(hours) {
  return new Date(Date.now() + Number(hours || 0) * 3600 * 1000).toISOString();
}

function parse(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function fail(status, code, message, details) {
  return httpError(status, message, { code, ...(details ? { details } : {}) });
}

function unique(list) {
  return Array.from(new Set((list || []).filter(Boolean)));
}

function activeAccounts() {
  return db
    .prepare(
      `SELECT u.id, u.name, u.departmentId, u.status, u.extraPermissions,
              r.key AS roleKey, r.label AS roleLabel, r.permissions AS rolePermissions
       FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
       WHERE u.status = 'active' AND COALESCE(u.isService, 0) = 0
       ORDER BY u.id`
    )
    .all()
    .map((row) => ({
      ...row,
      permissions: mergePermissions(row.rolePermissions, row.extraPermissions)
    }));
}

function departmentManagerName(departmentId) {
  const id = Number(departmentId);
  if (!Number.isInteger(id) || id <= 0) return '';
  const row = db
    .prepare(
      `SELECT u.name AS managerName, u.status AS managerStatus, d.lead
       FROM departments d LEFT JOIN systemUsers u ON u.id = d.managerId WHERE d.id = ?`
    )
    .get(id);
  if (!row) return '';
  // S3.5/I6：负责人账号停用后不能继续作为候选人，返回空串让回退链生效；
  // lead 只是 managerId 的镜像，兜底同样要求账号 active（防止直接改库留下“复活”的旧负责人）。
  if (row.managerName) return row.managerStatus === 'active' ? row.managerName : '';
  if (!row.lead) return '';
  const lead = db
    .prepare("SELECT name FROM systemUsers WHERE name = ? AND status = 'active'")
    .get(row.lead);
  return lead?.name || '';
}

/**
 * S3.2：部门负责人本人发起时不能自审，按上级部门负责人逐级上溯，
 * 找到的第一位非发起人负责人即为可审批人；到顶仍无则返回空串。
 */
function parentDepartmentManagerName(departmentId, initiator = '') {
  let current = Number(departmentId);
  for (let depth = 0; depth < 8 && Number.isInteger(current) && current > 0; depth += 1) {
    const row = db.prepare('SELECT parentId FROM departments WHERE id = ?').get(current);
    const parentId = Number(row?.parentId);
    if (!parentId) return '';
    const name = departmentManagerName(parentId);
    if (name && name !== initiator) return name;
    current = parentId;
  }
  return '';
}

function departmentSubtreeIds(departmentId, depth = 0) {
  const id = Number(departmentId);
  if (!Number.isInteger(id) || id <= 0 || depth > 8) return [];
  const ids = [id];
  for (const row of db.prepare('SELECT id FROM departments WHERE parentId = ?').all(id)) {
    ids.push(...departmentSubtreeIds(row.id, depth + 1));
  }
  return Array.from(new Set(ids));
}

/* ------------------------------------------------------------------ */
/* 流程定义                                                            */
/* ------------------------------------------------------------------ */

export function loadFlowRow(flowKey) {
  return db.prepare('SELECT * FROM approvalFlows WHERE flowKey = ?').get(String(flowKey || '')) || null;
}

export function loadFlowSteps(flowKey, { activeOnly = true } = {}) {
  const rows = db
    .prepare('SELECT * FROM approvalFlowSteps WHERE flowKey = ? ORDER BY sequence, id')
    .all(String(flowKey || ''));
  return rows
    .filter((row) => (activeOnly ? Number(row.active) === 1 : true))
    .map((row) => ({
      id: row.id,
      stepKey: row.stepKey,
      label: row.label,
      sequence: row.sequence,
      nodeType: row.nodeType === 'notify' ? 'notify' : 'approval',
      candidateSource: row.candidateSource,
      candidateRoleKeys: parse(row.candidateRoleKeys, []),
      candidatePermissions: parse(row.candidatePermissions, []),
      candidateProjectRoles: parse(row.candidateProjectRoles, []),
      defaultReviewers: parse(row.defaultReviewers, []),
      requiredPermission: row.requiredPermission || '',
      approvalMode: row.approvalMode || 'any',
      skippable: Number(row.skippable) === 1,
      checklist: parse(row.checklist, []),
      evidence: parse(row.evidence, { attachmentRequired: '', trial: 'none' }),
      timeoutHours: Number(row.timeoutHours) || 0,
      remindIntervalHours: Number(row.remindIntervalHours) || 24,
      maxRemind: Number(row.maxRemind) || 0,
      active: Number(row.active) === 1
    }));
}

function flowViewOf(row, steps) {
  const running = db
    .prepare("SELECT stepKey, COUNT(*) AS count FROM approvalNodes WHERE status = 'pending' GROUP BY stepKey")
    .all()
    .reduce((map, item) => map.set(item.stepKey, item.count), new Map());
  return {
    flowKey: row.flowKey,
    label: row.label,
    description: row.description || '',
    bizType: row.bizType || '',
    version: row.version,
    enabled: Number(row.enabled) === 1,
    maxSteps: row.maxSteps,
    allowSelfApprove: Number(row.allowSelfApprove) === 1,
    allowSkip: Number(row.allowSkip) === 1,
    modified: Boolean(row.modified),
    updatedAt: row.updatedAt,
    steps: steps.map((step) => ({ ...step, running: running.get(step.stepKey) || 0 }))
  };
}

export function listFlows() {
  const flows = db.prepare('SELECT * FROM approvalFlows ORDER BY id').all();
  const members = activeAccounts().map((account) => ({ name: account.name, role: account.roleLabel }));
  return {
    flows: flows.map((row) => flowViewOf(row, loadFlowSteps(row.flowKey, { activeOnly: false }))),
    permissionOptions: [{ key: '', label: '不限（全员可选）' }].concat(
      ALL_PERMISSIONS.map((key) => ({ key, label: key }))
    ),
    members
  };
}

export function getFlow(flowKey) {
  const row = loadFlowRow(flowKey);
  if (!row) throw fail(404, 'APPROVAL_FLOW_NOT_FOUND', '审批流不存在');
  return { flow: flowViewOf(row, loadFlowSteps(row.flowKey, { activeOnly: false })) };
}

function normalizeStepInput(raw, index) {
  const stepKey = text(raw?.stepKey ?? raw?.key);
  const label = text(raw?.label);
  const nodeType = raw?.nodeType === 'notify' ? 'notify' : 'approval';
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{1,40}$/.test(stepKey)) {
    throw fail(400, 'APPROVAL_FLOW_INVALID', `节点标识「${stepKey || '空'}」不合法`);
  }
  if (label.length < 2) throw fail(400, 'APPROVAL_FLOW_INVALID', '节点名称至少 2 个字');
  const source = String(raw?.candidateSource || 'specified');
  if (!['role', 'permission', 'projectMember', 'departmentManager', 'projectOwner', 'initiator', 'specified'].includes(source)) {
    throw fail(400, 'APPROVAL_FLOW_INVALID', `候选人来源不合法：${source}`);
  }
  const checklist = (Array.isArray(raw?.checklist) ? raw.checklist : []).map((item) => text(item)).filter(Boolean).slice(0, 8);
  const evidence = {
    attachmentRequired: text(raw?.evidence?.attachmentRequired).slice(0, 40),
    trial: raw?.evidence?.trial === 'required' ? 'required' : 'none'
  };
  const step = emptyStep({
    stepKey,
    label,
    sequence: index + 1,
    nodeType,
    candidateSource: nodeType === 'notify' ? 'specified' : source,
    candidateRoleKeys: unique(Array.isArray(raw?.candidateRoleKeys) ? raw.candidateRoleKeys.map(text) : []),
    candidatePermissions: unique(Array.isArray(raw?.candidatePermissions) ? raw.candidatePermissions.map(text) : []),
    candidateProjectRoles: unique(
      Array.isArray(raw?.candidateProjectRoles) ? raw.candidateProjectRoles.map(text) : []
    ),
    defaultReviewers: unique(Array.isArray(raw?.defaultReviewers) ? raw.defaultReviewers.map(text) : []).slice(0, 20),
    requiredPermission: nodeType === 'notify' ? '' : text(raw?.requiredPermission),
    approvalMode: 'any',
    skippable: nodeType === 'notify' ? false : raw?.skippable === true,
    checklist: nodeType === 'notify' ? [] : checklist,
    evidence: nodeType === 'notify' ? { attachmentRequired: '', trial: 'none' } : evidence,
    timeoutHours:
      raw?.timeoutHours === undefined ? 48 : Math.max(0, Number(raw.timeoutHours) || 0),
    remindIntervalHours:
      raw?.remindIntervalHours === undefined ? 24 : Math.max(1, Number(raw.remindIntervalHours) || 1),
    maxRemind: raw?.maxRemind === undefined ? 3 : Math.max(0, Number(raw.maxRemind) || 0),
    active: true
  });
  if (nodeType === 'approval' && !step.checklist.length) step.checklist = [];
  return step;
}

/**
 * L1：保存前只读校验（POST /api/system/approval-flows/:flowKey/validate）。
 * 不写库；返回可定位到节点的问题清单，PUT 保存使用同一函数防止绕过前端。
 */
export function validateFlowDraft(flowKey, input = {}) {
  const flowRow = loadFlowRow(flowKey);
  if (!flowRow) throw fail(404, 'APPROVAL_FLOW_NOT_FOUND', '审批流不存在');
  const existingSteps = loadFlowSteps(flowKey, { activeOnly: false });
  const existingKeys = new Set(existingSteps.map((step) => step.stepKey));
  const running = runningStepKeys(flowKey);
  const roleKeys = new Set(db.prepare('SELECT key FROM systemRoles').all().map((row) => row.key));
  const projectRoles = new Set(['owner', 'manager', 'member', 'test_lead']);
  const rawSteps = Array.isArray(input.steps) ? input.steps : [];
  const issues = [];
  const push = (stepKey, sequence, field, code, message) =>
    issues.push({ stepKey: stepKey || '', sequence: Number(sequence) || 0, field, code, message });

  if (!rawSteps.length) {
    push('', 0, 'steps', 'FLOW_NO_APPROVAL_NODE', '审批流至少需要一个节点');
  }
  const seen = new Set();
  rawSteps.forEach((raw, index) => {
    const stepKey = text(raw?.stepKey ?? raw?.key);
    const sequence = index + 1;
    const nodeType = raw?.nodeType === 'notify' ? 'notify' : 'approval';
    if (!stepKey) push('', sequence, 'stepKey', 'FLOW_SEQUENCE_GAP', `第 ${sequence} 个节点缺少节点标识`);
    else if (seen.has(stepKey)) push(stepKey, sequence, 'stepKey', 'FLOW_SEQUENCE_GAP', `节点标识「${stepKey}」重复`);
    seen.add(stepKey);
    if (Number(raw?.sequence) && Number(raw.sequence) !== sequence) {
      push(stepKey, sequence, 'sequence', 'FLOW_SEQUENCE_GAP', `节点序号应为 ${sequence}，当前为 ${raw.sequence}`);
    }
    if (text(raw?.label).length < 2) push(stepKey, sequence, 'label', 'APPROVAL_FLOW_INVALID', '节点名称至少 2 个字');
    const source = String(raw?.candidateSource || 'specified');
    if (!['role', 'permission', 'projectMember', 'departmentManager', 'projectOwner', 'initiator', 'specified'].includes(source)) {
      push(stepKey, sequence, 'candidateSource', 'FLOW_CANDIDATE_INVALID', `候选人来源不合法：${source}`);
    }
    if (nodeType === 'notify') {
      const polluted =
        (Array.isArray(raw?.checklist) && raw.checklist.filter(Boolean).length) ||
        text(raw?.requiredPermission) ||
        (Array.isArray(raw?.candidateRoleKeys) && raw.candidateRoleKeys.length) ||
        (Array.isArray(raw?.candidatePermissions) && raw.candidatePermissions.length) ||
        (Array.isArray(raw?.defaultReviewers) && raw.defaultReviewers.length);
      if (polluted) {
        push(stepKey, sequence, 'nodeType', 'FLOW_NOTIFY_FIELDS', '通知节点不能配置候选人、权限或评审要点');
      }
      return;
    }
    // P2a 修复：指定评审人必须给出至少一个默认候选人（第 6 类错误）
    if (source === 'specified') {
      const names = Array.isArray(raw?.defaultReviewers) ? raw.defaultReviewers.map(text).filter(Boolean) : [];
      if (!names.length) push(stepKey, sequence, 'defaultReviewers', 'FLOW_REVIEWER_EMPTY', '指定评审人时至少填写一位候选人');
    }
    if (source === 'role') {
      const keys = Array.isArray(raw?.candidateRoleKeys) ? raw.candidateRoleKeys.map(text).filter(Boolean) : [];
      if (!keys.length) push(stepKey, sequence, 'candidateRoleKeys', 'FLOW_REVIEWER_EMPTY', '按角色选人时至少选择一个角色');
      const invalid = keys.filter((key) => !roleKeys.has(key));
      if (invalid.length) push(stepKey, sequence, 'candidateRoleKeys', 'FLOW_CANDIDATE_INVALID', `角色不存在：${invalid.join('、')}`);
    }
    if (source === 'permission') {
      const keys = Array.isArray(raw?.candidatePermissions) ? raw.candidatePermissions.map(text).filter(Boolean) : [];
      if (!keys.length) push(stepKey, sequence, 'candidatePermissions', 'FLOW_REVIEWER_EMPTY', '按权限选人时至少选择一个权限码');
      const invalid = keys.filter((key) => !ALL_PERMISSIONS.includes(key));
      if (invalid.length) {
        push(stepKey, sequence, 'candidatePermissions', 'FLOW_CANDIDATE_INVALID', `权限码不存在：${invalid.join('、')}`);
      }
    }
    if (source === 'projectMember') {
      const keys = Array.isArray(raw?.candidateProjectRoles) ? raw.candidateProjectRoles.map(text).filter(Boolean) : [];
      const invalid = keys.filter((key) => !projectRoles.has(key));
      if (invalid.length) {
        push(stepKey, sequence, 'candidateProjectRoles', 'FLOW_CANDIDATE_INVALID', `项目角色不存在：${invalid.join('、')}`);
      }
    }
    const timeout = Number(raw?.timeoutHours ?? 48);
    if (!Number.isFinite(timeout) || timeout < 0) {
      push(stepKey, sequence, 'timeoutHours', 'FLOW_TIMEOUT_INVALID', '超时小时数不能小于 0');
    }
    const remind = Number(raw?.remindIntervalHours ?? 24);
    if (!Number.isFinite(remind) || remind <= 0) {
      push(stepKey, sequence, 'remindIntervalHours', 'FLOW_TIMEOUT_INVALID', '提醒间隔必须大于 0');
    }
  });
  // 运行中节点被删除：只有原有节点不在草稿里时才算删除
  for (const stepKey of existingKeys) {
    if (running.has(stepKey) && !seen.has(stepKey)) {
      const sequence = existingSteps.find((step) => step.stepKey === stepKey)?.sequence || 0;
      push(stepKey, sequence, 'steps', 'FLOW_STEP_IN_USE', `节点「${stepKey}」还有进行中的审批，不能删除`);
    }
  }
  if (!rawSteps.some((raw) => (raw?.nodeType === 'notify' ? false : true))) {
    if (!issues.some((item) => item.code === 'FLOW_NO_APPROVAL_NODE')) {
      push('', 0, 'steps', 'FLOW_NO_APPROVAL_NODE', '审批流至少需要一个审批节点');
    }
  }
  issues.sort((a, b) => a.sequence - b.sequence);
  return {
    ok: issues.length === 0,
    flowKey,
    version: Number(flowRow.version) || 1,
    issues,
    steps: rawSteps.map((raw, index) => ({
      stepKey: text(raw?.stepKey ?? raw?.key),
      label: text(raw?.label),
      sequence: index + 1,
      nodeType: raw?.nodeType === 'notify' ? 'notify' : 'approval'
    }))
  };
}

function validateSteps(steps, maxSteps) {
  if (!steps.length) throw fail(400, 'APPROVAL_FLOW_INVALID', '审批流至少需要一个节点');
  if (steps.length > Math.min(Number(maxSteps) || 8, 8)) {
    throw fail(400, 'APPROVAL_FLOW_INVALID', `审批流最多支持 ${Math.min(Number(maxSteps) || 8, 8)} 个节点`);
  }
  const seen = new Set();
  for (const step of steps) {
    if (seen.has(step.stepKey)) throw fail(400, 'APPROVAL_FLOW_INVALID', `节点标识「${step.stepKey}」重复`);
    seen.add(step.stepKey);
    if (step.candidateSource === 'specified' && step.nodeType === 'approval' && !step.defaultReviewers.length) {
      // 指定人节点允许发起时再传，但默认候选为空时必须由调用方显式指定
      continue;
    }
  }
  if (!steps.some((step) => step.nodeType === 'approval')) {
    throw fail(400, 'APPROVAL_FLOW_INVALID', '审批流至少需要一个审批节点');
  }
}

function runningStepKeys(flowKey) {
  const rows = db
    .prepare(
      `SELECT DISTINCT n.stepKey FROM approvalNodes n JOIN approvalInstances i ON i.id = n.instanceId
       WHERE i.flowKey = ? AND i.status = 'running' AND n.status = 'pending'`
    )
    .all(flowKey);
  return new Set(rows.map((row) => row.stepKey));
}

function writeStep(flowId, flowKey, step, stamp) {
  db.prepare(
    `INSERT INTO approvalFlowSteps
      (flowId, flowKey, stepKey, label, sequence, nodeType, candidateSource, candidateRoleKeys,
       candidatePermissions, candidateProjectRoles, defaultReviewers, requiredPermission, approvalMode,
       skippable, checklist, evidence, timeoutHours, remindIntervalHours, maxRemind, active, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    flowId,
    flowKey,
    step.stepKey,
    step.label,
    step.sequence,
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
    step.timeoutHours || 0,
    step.remindIntervalHours || 24,
    step.maxRemind || 0,
    step.active === false ? 0 : 1,
    stamp,
    stamp
  );
}

/** 全量替换节点；版本 +1；有在途实例的节点不可删除 */
export function saveFlow(flowKey, input, ctx = {}) {
  const row = loadFlowRow(flowKey);
  if (!row) throw fail(404, 'APPROVAL_FLOW_NOT_FOUND', '审批流不存在');
  const body = input || {};
  const maxSteps = Number(body.maxSteps ?? row.maxSteps) || 8;
  const rawSteps = Array.isArray(body.steps) ? body.steps : null;
  if (!rawSteps) throw fail(400, 'APPROVAL_FLOW_INVALID', '请提交完整的节点列表');
  const steps = rawSteps.map((raw, index) => normalizeStepInput(raw, index));
  validateSteps(steps, maxSteps);
  // L1：保存前校验与 /validate 同一口径，节点级问题直接返回可定位清单
  const draftIssues = validateFlowDraft(flowKey, { steps: rawSteps });
  if (!draftIssues.ok) {
    // 在途节点被删除是状态冲突而非参数错误：只有该 conflicts 唯一时才映射 409；
    // 若同时还有其它草稿错误（如节点不合法），仍按 400 返回完整校验清单。
    const inUseIssue = draftIssues.issues.find((item) => item.code === 'FLOW_STEP_IN_USE');
    if (inUseIssue && draftIssues.issues.every((item) => item.code === 'FLOW_STEP_IN_USE')) {
      throw fail(409, 'APPROVAL_STEP_IN_USE', inUseIssue.message, { issues: draftIssues.issues });
    }
    throw fail(400, 'APPROVAL_FLOW_INVALID', draftIssues.issues[0]?.message || '审批流校验未通过', {
      issues: draftIssues.issues
    });
  }
  const inUse = runningStepKeys(flowKey);
  for (const stepKey of inUse) {
    if (!steps.some((step) => step.stepKey === stepKey)) {
      throw fail(409, 'APPROVAL_STEP_IN_USE', `节点「${stepKey}」还有进行中的审批，暂时不能删除`);
    }
  }
  const before = flowViewOf(row, loadFlowSteps(flowKey, { activeOnly: false }));
  const stamp = nowIso();
  const nextVersion = Number(row.version) + 1;
  let legacyMirror = null;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `UPDATE approvalFlows SET label = ?, description = ?, bizType = ?, version = ?, enabled = ?, maxSteps = ?,
         allowSelfApprove = ?, allowSkip = ?, updatedAt = ? WHERE id = ?`
    ).run(
      text(body.label) || row.label,
      body.description === undefined ? row.description : text(body.description),
      text(body.bizType) || row.bizType,
      nextVersion,
      (body.enabled === undefined ? Number(row.enabled) === 1 : Boolean(body.enabled)) ? 1 : 0,
      Math.min(maxSteps, 8),
      (body.allowSelfApprove === undefined ? Number(row.allowSelfApprove) === 1 : Boolean(body.allowSelfApprove)) ? 1 : 0,
      (body.allowSkip === undefined ? Number(row.allowSkip) === 1 : Boolean(body.allowSkip)) ? 1 : 0,
      stamp,
      row.id
    );
    db.prepare('DELETE FROM approvalFlowSteps WHERE flowId = ?').run(row.id);
    for (const step of steps) writeStep(row.id, flowKey, step, stamp);
    const actor = ctx.actor || ctx.actorName || 'system';
    auditWrite({
      actor,
      actorId: ctx.actorId ?? null,
      actorType: ctx.actorType || 'user',
      action: 'update_flow',
      entityType: 'flow',
      entityId: flowKey,
      target: flowKey,
      detail: `版本 ${row.version} → ${nextVersion}`,
      before,
      after: { steps: steps.map((step) => step.stepKey), version: nextVersion },
      requestId: ctx.requestId || '',
      ip: ctx.ip || '',
      createdAt: stamp
    });
    emitActivity({
      scopeType: 'system',
      scopeId: `flow:${flowKey}`,
      type: 'approval.flow.updated',
      actor,
      actorType: ctx.actorType || 'user',
      payload: { version: nextVersion, steps: steps.map((step) => step.stepKey) },
      createdAt: stamp
    });
    // 旧审批流配置表同步：只在新旧 stepKey 集合一致时镜像，否则保留旧配置（I3）
    legacyMirror = mirrorToLegacyFlow(flowKey, steps, stamp);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }
  return { flow: getFlow(flowKey).flow, legacyMirror };
}

function legacyStepKeys(alias) {
  return new Set(
    db
      .prepare('SELECT stepKey FROM systemFlowSteps WHERE flowKey = ?')
      .all(alias)
      .map((row) => row.stepKey)
  );
}

/**
 * 旧配置镜像（I3）：只在新旧 stepKey 集合完全一致时重写 systemFlowSteps；
 * 集合不一致说明旧链路在途节点仍绑定旧节点键，此时保留旧配置并返回 skipped，
 * 避免旧流程节点取不到定义、清单校验被静默跳过。
 */
function mirrorToLegacyFlow(flowKey, steps, stamp) {
  if (!FLOW_CATALOG[flowKey]) return { status: 'no-legacy' };
  const alias = { requirementReview: 'requirement', softwareRelease: 'softwareRelease', projectChange: 'projectChange' }[flowKey];
  if (!alias) return { status: 'no-legacy' };
  const current = legacyStepKeys(alias);
  if (!current.size) return { status: 'no-legacy' };
  const next = new Set(steps.map((step) => step.stepKey));
  if (current.size !== next.size || [...current].some((key) => !next.has(key))) {
    return {
      status: 'skipped',
      reason: '旧链路节点集合与当前配置不一致，已保留旧审批流配置'
    };
  }
  db.prepare('DELETE FROM systemFlowSteps WHERE flowKey = ?').run(alias);
  const insert = db.prepare(
    `INSERT INTO systemFlowSteps
      (flowKey, stepKey, label, sequence, duty, candidateSource, requiredPermission, defaultReviewers,
       skippable, active, nodeType, checklist, attachmentRequired, trialRequired, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  steps.forEach((step, index) => {
    insert.run(
      alias,
      step.stepKey,
      step.label,
      index + 1,
      step.candidateSource === 'projectOwner' ? 'projectOwner' : 'member',
      step.requiredPermission || '',
      JSON.stringify(step.defaultReviewers || []),
      step.skippable ? 1 : 0,
      1,
      step.nodeType,
      JSON.stringify(step.checklist || []),
      step.evidence?.attachmentRequired || '',
      step.evidence?.trial === 'required' ? 1 : 0,
      stamp,
      stamp
    );
  });
  return { status: 'mirrored' };
}

/**
 * S3c / G3：恢复默认时按当前账号实时推导评审人，不在代码或种子里写死姓名。
 * 规则：优先取拥有该节点 requiredPermission 的启用账号（最多 3 人）；没有再退回最早的启用账号。
 * 推导结果只作为默认值，发起人仍可按需求改选。
 */
function derivedReviewersOf(step) {
  const permission = text(step.requiredPermission || '');
  const roles = new Map(
    db
      .prepare('SELECT id, permissions FROM systemRoles')
      .all()
      .map((row) => [Number(row.id), safeJson(row.permissions, [])])
  );
  const users = db
    .prepare("SELECT id, name, roleId, extraPermissions FROM systemUsers WHERE status = 'active' ORDER BY id")
    .all();
  const holders = permission
    ? users.filter((user) =>
        mergePermissions(roles.get(Number(user.roleId)) || [], safeJson(user.extraPermissions, [])).includes(permission)
      )
    : [];
  return (holders.length ? holders : users).slice(0, 3).map((user) => user.name);
}

export function resetFlow(flowKey, ctx = {}) {
  const entry = FLOW_CATALOG[flowKey];
  if (!entry) throw fail(404, 'APPROVAL_FLOW_NOT_FOUND', '审批流不存在');
  // 旧 flow-config 用 member 表示“按默认评审人”，统一引擎用 specified；
  // 恢复默认时必须归一，否则 reset 会被 validateSteps 拒绝。
  const normalizeSource = (source) => {
    if (source === 'member') return 'specified';
    if (source === 'projectOwner') return 'projectOwner';
    if (['role', 'permission', 'projectMember', 'departmentManager', 'initiator', 'specified'].includes(source)) return source;
    return 'specified';
  };
  const defaults = entry.defaults
    ? entry.defaults
    : legacyDefaultSteps(entry.legacyAlias).map((step) => {
        const candidateSource = normalizeSource(step.candidateSource);
        const reviewers = step.defaultReviewers || [];
        return {
          stepKey: step.key,
          label: step.label,
          nodeType: step.nodeType,
          candidateSource,
          defaultReviewers:
            reviewers.length || candidateSource === 'projectOwner' ? reviewers : derivedReviewersOf(step),
          requiredPermission: step.requiredPermission,
          skippable: step.skippable,
          checklist: step.checklist,
          evidence: step.evidence
        };
      });
  const result = saveFlow(
    flowKey,
    {
      label: entry.label,
      description: entry.description,
      enabled: Boolean(entry.enabled),
      steps: defaults
    },
    ctx
  );
  const actor = ctx.actor || ctx.actorName || 'system';
  db.exec('BEGIN IMMEDIATE');
  try {
    auditWrite({
      actor,
      actorType: ctx.actorType || 'user',
      action: 'reset_flow',
      entityType: 'flow',
      entityId: flowKey,
      target: flowKey,
      detail: '恢复默认节点链路',
      requestId: ctx.requestId || '',
      ip: ctx.ip || ''
    });
    emitActivity({
      scopeType: 'system',
      scopeId: `flow:${flowKey}`,
      type: 'approval.flow.reset',
      actor,
      actorType: ctx.actorType || 'user',
      payload: { version: loadFlowRow(flowKey)?.version }
    });
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }
  return result;
}

let flowConfigDefaults = null;

/* ------------------------------------------------------------------ */
/* 候选人解析                                                          */
/* ------------------------------------------------------------------ */

function delegationMap(flowKey, stamp) {
  const rows = db
    .prepare(
      `SELECT * FROM approvalDelegations
       WHERE active = 1 AND startAt <= ? AND endAt >= ? AND (flowKey IS NULL OR flowKey = '' OR flowKey = ?)`
    )
    .all(stamp, stamp, String(flowKey || ''));
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.delegator)) map.set(row.delegator, row.delegate);
  }
  return map;
}

/**
 * 七种候选人来源统一解析（契约 §4.1/§4.2）：
 * role / permission / projectMember / departmentManager / projectOwner / initiator / specified。
 */
export function resolveCandidates(step, ctx = {}) {
  const flow = loadFlowRow(ctx.flowKey) || { allowSelfApprove: 0 };
  const accounts = activeAccounts();
  const byName = new Map(accounts.map((account) => [account.name, account]));
  const nodeType = step.nodeType === 'notify' ? 'notify' : 'approval';
  const source = step.candidateSource || 'specified';
  let names = [];
  const stamp = nowIso();

  if (source === 'role') {
    const roles = new Set(step.candidateRoleKeys || []);
    names = accounts.filter((account) => roles.has(account.roleKey)).map((account) => account.name);
  } else if (source === 'permission') {
    const wanted = step.candidatePermissions || [];
    names = accounts
      .filter((account) => wanted.some((permission) => account.permissions.includes(permission)))
      .map((account) => account.name);
  } else if (source === 'projectMember') {
    const projectId = Number(ctx.projectId);
    const roles = step.candidateProjectRoles?.length ? step.candidateProjectRoles : ['owner', 'manager', 'member', 'test_lead'];
    let rows = [];
    if (Number.isInteger(projectId) && projectId > 0) {
      rows = db
        .prepare(
          `SELECT userName FROM projectMembers WHERE projectId = ? AND role IN (${roles.map(() => '?').join(',')})`
        )
        .all(projectId, ...roles);
    }
    names = rows.map((row) => row.userName);
    if (!names.length && Number.isInteger(projectId) && projectId > 0) {
      const owner = db.prepare('SELECT owner FROM projects WHERE id = ?').get(projectId)?.owner;
      if (owner) names = [owner];
    }
  } else if (source === 'departmentManager') {
    const name = departmentManagerName(ctx.departmentId);
    if (name && name !== ctx.initiator) names = [name];
    // 回退 1：负责人本人发起时上溯上级部门负责人；
    // 回退 2：仍无候选则取项目:settings 账号（管理员），并排除发起人，避免预检通过但发起时被自审规则清空。
    if (!names.length) {
      const parent = parentDepartmentManagerName(ctx.departmentId, ctx.initiator);
      if (parent) names = [parent];
    }
    if (!names.length) {
      names = accounts
        .filter(
          (account) =>
            account.permissions.includes('project:settings') && account.name !== ctx.initiator
        )
        .map((account) => account.name);
    }
  } else if (source === 'projectOwner') {
    const projectId = Number(ctx.projectId);
    if (Number.isInteger(projectId) && projectId > 0) {
      const owner = db.prepare('SELECT owner FROM projects WHERE id = ?').get(projectId)?.owner;
      if (owner) names = [owner];
    }
  } else if (source === 'initiator') {
    names = ctx.initiator ? [ctx.initiator] : [];
  } else {
    // specified（B1）：发起时必须显式传评审人，创建路径不再回退 defaultReviewers；
    // 仅预览候选（useDefaults !== false）时把默认人作为建议展示。
    const explicit = unique(ctx.reviewers || []);
    names = ctx.useDefaults === false ? explicit : unique([...explicit, ...(step.defaultReviewers || [])]);
  }

  const excluding = new Set(ctx.excluding || []);
  const delegations = delegationMap(ctx.flowKey, stamp);
  const delegatedFrom = {};
  const picked = [];
  for (const raw of names) {
    const name = text(raw);
    if (!name || excluding.has(name)) continue;
    const account = byName.get(name);
    if (!account) continue;
    let effective = name;
    const delegate = delegations.get(name);
    if (delegate && byName.has(delegate) && delegate !== name) {
      effective = delegate;
      delegatedFrom[delegate] = name;
    }
    if (nodeType === 'approval' && effective === ctx.initiator && Number(flow.allowSelfApprove) !== 1) continue;
    if (nodeType === 'approval' && step.requiredPermission) {
      const target = byName.get(effective);
      if (!target || !target.permissions.includes(step.requiredPermission)) continue;
    }
    if (picked.some((item) => item.name === effective)) continue;
    picked.push({
      name: effective,
      role: byName.get(effective)?.roleLabel || '',
      departmentId: byName.get(effective)?.departmentId ?? null,
      source,
      delegatedFrom: delegatedFrom[effective] || ''
    });
  }
  return picked.slice(0, MAX_CANDIDATES);
}

export function previewCandidates(query, ctx = {}) {
  const flow = loadFlowRow(query.flowKey);
  if (!flow) throw fail(404, 'APPROVAL_FLOW_NOT_FOUND', '审批流不存在');
  const steps = loadFlowSteps(query.flowKey, { activeOnly: false });
  const step = steps.find((item) => item.stepKey === query.stepKey) || steps[0];
  if (!step) throw fail(400, 'APPROVAL_FLOW_INVALID', '审批流还没有节点');
  let projectId = Number(query.projectId) || null;
  let departmentId = Number(query.departmentId) || ctx.actor?.departmentId || null;
  if (!projectId && query.bizType && query.bizId) {
    const biz = adapterOf(query.bizType)?.load(Number(query.bizId));
    projectId = biz?.projectId ?? null;
    departmentId = biz?.departmentId ?? departmentId;
  }
  return {
    candidates: resolveCandidates(step, {
      flowKey: query.flowKey,
      projectId,
      departmentId,
      initiator: ctx.actor?.name || '',
      reviewers: query.reviewers
    })
  };
}

/* ------------------------------------------------------------------ */
/* 业务适配器                                                          */
/* ------------------------------------------------------------------ */

/**
 * S3.3：立项审批未通过（驳回/撤回/取消）时回滚立项状态：
 * - 项目保留（可修正后重新提交立项审批），projects.requirementId 作为来源保留，防止丢失需求来源；
 * - 需求恢复为 approved 且 requirements.projectId 置空，关系表 projectRequirements 清理；
 * - 由于项目仍带 requirementId 且未中止，重复转项目会被创建接口拦截，不会产生「旧壳 + 新项目」。
 */
function rollbackInitiation(instance, biz, reason) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(biz?.id));
  if (!project) return false;
  const requirementIds = new Set();
  if (project.requirementId) requirementIds.add(Number(project.requirementId));
  for (const id of safeJson(project.mergedRequirementIds, [])) requirementIds.add(Number(id));
  for (const row of db.prepare('SELECT id FROM requirements WHERE projectId = ?').all(project.id)) {
    requirementIds.add(Number(row.id));
  }
  if (project.status !== 'planning') {
    auditWrite({
      actor: instance.finishedBy || 'system',
      actorId: null,
      actorType: 'user',
      action: 'initiation_rollback_skipped',
      entityType: 'project',
      entityId: String(project.id),
      target: project.code,
      detail: `${reason}；项目状态为「${project.status}」，保留项目与需求关联`,
      requestId: '',
      ip: ''
    });
    return false;
  }
  const stamp = nowIso();
  db.prepare('DELETE FROM projectRequirements WHERE projectId = ?').run(project.id);
  for (const id of requirementIds) {
    db.prepare(
      "UPDATE requirements SET status = 'approved', projectId = NULL, updatedAt = ? WHERE id = ?"
    ).run(stamp, id);
  }
  db.prepare('UPDATE projects SET updatedAt = ? WHERE id = ?').run(stamp, project.id);
  auditWrite({
    actor: instance.finishedBy || 'system',
    actorId: null,
    actorType: 'user',
    action: 'initiation_rolled_back',
    entityType: 'project',
    entityId: String(project.id),
    target: project.code,
    detail: `${reason}；已解除需求关联，需求 ${[...requirementIds].map((id) => `#${id}`).join('、') || '（无）'} 恢复为待立项，项目保留来源等待重新提交`,
    before: {
      project: { id: project.id, code: project.code, status: project.status },
      requirementIds: [...requirementIds]
    },
    after: { requirementUnlinked: true, requirementStatus: 'approved', projectKept: true },
    requestId: '',
    ip: ''
  });
  return true;
}

const ADAPTERS = {
  requirement: {
    load(bizId) {
      const row = db.prepare('SELECT * FROM requirements WHERE id = ?').get(Number(bizId));
      if (!row) throw fail(404, 'NOT_FOUND', '需求不存在');
      return { ...row, projectId: row.projectId ?? null, departmentId: null, code: row.code, title: row.title };
    },
    onApproved(instance, biz) {
      db.prepare(
        "UPDATE requirements SET status = 'approved', reviewer = ?, reviewNote = ?, reviewedAt = ?, updatedAt = ? WHERE id = ?"
      ).run(instance.finishedBy || 'system', instance.finishNote || '审批通过', nowIso(), nowIso(), biz.id);
    },
    onRejected(instance, biz, node, note) {
      db.prepare(
        "UPDATE requirements SET status = 'rejected', reviewer = ?, reviewNote = ?, reviewedAt = ?, updatedAt = ? WHERE id = ?"
      ).run(node?.decidedBy || 'system', note || '', nowIso(), nowIso(), biz.id);
    },
    onWithdrawn(instance, biz, reason) {
      db.prepare("UPDATE requirements SET status = 'withdrawn', updatedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    onCancelled(instance, biz) {
      db.prepare("UPDATE requirements SET status = 'withdrawn', updatedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    link(instance, biz) {
      return `/requirements/${biz.id}`;
    }
  },
  requirementChange: {
    load(bizId) {
      const row = db.prepare('SELECT * FROM requirementChanges WHERE id = ?').get(Number(bizId));
      if (!row) throw fail(404, 'NOT_FOUND', '需求变更不存在');
      const requirement = db.prepare('SELECT projectId, title FROM requirements WHERE id = ?').get(row.requirementId);
      return {
        ...row,
        projectId: row.projectId ?? requirement?.projectId ?? null,
        departmentId: null,
        code: row.code,
        title: requirement?.title || ''
      };
    },
    onApproved(instance, biz) {
      db.prepare("UPDATE requirementChanges SET status = 'approved', finishedAt = ?, applyNote = ? WHERE id = ?").run(
        nowIso(),
        instance.finishNote || '',
        biz.id
      );
    },
    onRejected(instance, biz, node, note) {
      db.prepare("UPDATE requirementChanges SET status = 'rejected', finishedAt = ?, applyNote = ? WHERE id = ?").run(
        nowIso(),
        note || '',
        biz.id
      );
    },
    onWithdrawn(instance, biz) {
      db.prepare("UPDATE requirementChanges SET status = 'withdrawn', finishedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    onCancelled(instance, biz) {
      db.prepare("UPDATE requirementChanges SET status = 'withdrawn', finishedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    link(instance, biz) {
      return `/requirements/${biz.requirementId}`;
    }
  },
  project: {
    load(bizId) {
      const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(bizId));
      if (!row) throw fail(404, 'NOT_FOUND', '项目不存在');
      return { ...row, projectId: row.id, departmentId: row.departmentId ?? null, code: row.code, title: row.name };
    },
    onApproved(instance, biz) {
      const columns = db.prepare('PRAGMA table_info(projects)').all().map((column) => column.name);
      if (columns.includes('initiationApprovedAt')) {
        db.prepare('UPDATE projects SET initiationApprovedAt = ?, updatedAt = ? WHERE id = ?').run(nowIso(), nowIso(), biz.id);
      }
      // S3.3：立项通过时重建需求关联。驳回期间只解除 requirements.projectId，
      // projects.requirementId 仍作为「来源」保留，避免重新提交后永久丢失需求来源。
      const requirementIds = unique([
        biz.requirementId,
        ...parse(biz.mergedRequirementIds, [])
      ])
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0);
      if (!requirementIds.length) return;
      const stamp = nowIso();
      db.prepare('DELETE FROM projectRequirements WHERE projectId = ?').run(biz.id);
      const link = db.prepare(
        `INSERT INTO projectRequirements (projectId, requirementId, isPrimary, linkedBy, note, createdAt, updatedAt)
         VALUES (?, ?, ?, 'system', '', ?, ?)`
      );
      requirementIds.forEach((requirementId, index) => {
        db.prepare("UPDATE requirements SET status = 'converted', projectId = ?, updatedAt = ? WHERE id = ?").run(
          biz.id,
          stamp,
          requirementId
        );
        link.run(biz.id, requirementId, index === 0 ? 1 : 0, stamp, stamp);
      });
      db.prepare('UPDATE projects SET updatedAt = ? WHERE id = ?').run(stamp, biz.id);
    },
    onRejected(instance, biz, node, note) {
      rollbackInitiation(instance, biz, `立项审批驳回${note ? `：${note}` : ''}`);
    },
    onWithdrawn(instance, biz) {
      rollbackInitiation(instance, biz, '立项审批撤回');
    },
    onCancelled(instance, biz) {
      rollbackInitiation(instance, biz, '立项审批取消');
    },
    link(instance, biz) {
      return `/projects/${biz.id}`;
    }
  },
  projectChange: {
    load(bizId) {
      const row = db.prepare('SELECT * FROM projectChanges WHERE id = ?').get(Number(bizId));
      if (!row) throw fail(404, 'NOT_FOUND', '项目变更不存在');
      const project = db.prepare('SELECT departmentId, name FROM projects WHERE id = ?').get(row.projectId);
      return { ...row, projectId: row.projectId, departmentId: project?.departmentId ?? null, code: row.code, title: project?.name || '' };
    },
    onApproved(instance, biz) {
      db.prepare("UPDATE projectChanges SET status = 'approved', finishedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    onRejected(instance, biz, node, note) {
      db.prepare("UPDATE projectChanges SET status = 'rejected', finishedAt = ?, applyNote = ? WHERE id = ?").run(
        nowIso(),
        note || '',
        biz.id
      );
    },
    onWithdrawn(instance, biz) {
      db.prepare("UPDATE projectChanges SET status = 'withdrawn', finishedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    onCancelled(instance, biz) {
      db.prepare("UPDATE projectChanges SET status = 'withdrawn', finishedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    link(instance, biz) {
      return `/projects/${biz.projectId}`;
    }
  },
  projectClose: {
    load(bizId) {
      const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(bizId));
      if (!row) throw fail(404, 'NOT_FOUND', '项目不存在');
      return {
        ...row,
        projectId: row.id,
        departmentId: row.departmentId ?? null,
        code: row.code,
        title: row.name
      };
    },
    onApproved(instance, biz) {
      // 结项 / 中止 / 重启共用一个 flowKey，具体动作从实例快照的 meta.kind 读取
      const snapshot = parse(instance.snapshot, {});
      const kind = ['complete', 'abort', 'restart'].includes(snapshot?.meta?.kind)
        ? snapshot.meta.kind
        : 'complete';
      applyProjectClose(biz.id, kind, {
        actor: instance.finishedBy || 'system',
        actorId: instance.initiatorId ?? null,
        reason: snapshot?.meta?.reason || instance.finishNote || '',
        approvalId: instance.id
      });
    },
    onRejected() {},
    onWithdrawn() {},
    onCancelled() {},
    link(instance, biz) {
      return `/projects/${biz.id}`;
    }
  },
  softwareVersion: {
    load(bizId) {
      const row = db.prepare('SELECT * FROM softwareVersions WHERE id = ?').get(Number(bizId));
      if (!row) throw fail(404, 'NOT_FOUND', '版本不存在');
      const software = db.prepare('SELECT name FROM controlSoftware WHERE id = ?').get(row.softwareId);
      return {
        ...row,
        projectId: row.projectId ?? null,
        departmentId: null,
        code: row.version,
        title: software?.name || ''
      };
    },
    onApproved(instance, biz) {
      db.prepare("UPDATE softwareVersions SET status = 'approved', updatedAt = ? WHERE id = ?").run(nowIso(), biz.id);
      db.prepare("UPDATE softwareReviews SET status = 'approved', finishedAt = ? WHERE versionId = ? AND status = 'reviewing'").run(
        nowIso(),
        biz.id
      );
    },
    onRejected(instance, biz, node, note) {
      db.prepare("UPDATE softwareVersions SET status = 'rejected', updatedAt = ? WHERE id = ?").run(nowIso(), biz.id);
      db.prepare("UPDATE softwareReviews SET status = 'rejected', finishedAt = ? WHERE versionId = ? AND status = 'reviewing'").run(
        nowIso(),
        biz.id
      );
    },
    onWithdrawn(instance, biz) {
      db.prepare("UPDATE softwareVersions SET status = 'pending', updatedAt = ? WHERE id = ?").run(nowIso(), biz.id);
      db.prepare("UPDATE softwareReviews SET status = 'withdrawn', finishedAt = ? WHERE versionId = ? AND status = 'reviewing'").run(
        nowIso(),
        biz.id
      );
    },
    onCancelled(instance, biz) {
      db.prepare("UPDATE softwareVersions SET status = 'pending', updatedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    link(instance, biz) {
      return `/software/${biz.softwareId}`;
    }
  },
  taskAcceptance: {
    load(bizId) {
      const row = db.prepare('SELECT * FROM taskAcceptances WHERE id = ?').get(Number(bizId));
      if (!row) throw fail(404, 'NOT_FOUND', '验收单不存在');
      const task = db
        .prepare('SELECT t.title, t.projectId, p.departmentId FROM tasks t LEFT JOIN projects p ON p.id = t.projectId WHERE t.id = ?')
        .get(row.taskId);
      return {
        ...row,
        projectId: task?.projectId ?? null,
        departmentId: task?.departmentId ?? null,
        code: '',
        title: task?.title || ''
      };
    },
    onApproved(instance, biz) {
      db.prepare("UPDATE taskAcceptances SET result = 'approved', reviewedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    onRejected(instance, biz, node, note) {
      db.prepare("UPDATE taskAcceptances SET result = 'returned', reason = ?, reviewer = ?, reviewedAt = ? WHERE id = ?").run(
        note || '',
        node?.decidedBy || '',
        nowIso(),
        biz.id
      );
    },
    onWithdrawn(instance, biz) {
      db.prepare("UPDATE taskAcceptances SET result = 'withdrawn', reviewedAt = ? WHERE id = ?").run(nowIso(), biz.id);
    },
    onCancelled() {},
    link(instance, biz) {
      return `/projects/${biz.projectId}`;
    }
  },
  upgradeRelease: {
    load(bizId) {
      const row = db.prepare('SELECT * FROM upgradeReleases WHERE id = ?').get(Number(bizId));
      if (!row) throw fail(404, 'NOT_FOUND', '发布单不存在');
      const software = db
        .prepare('SELECT id, name, code, owner FROM controlSoftware WHERE id = ?')
        .get(row.softwareId);
      const version = db
        .prepare('SELECT version, projectId FROM softwareVersions WHERE id = ?')
        .get(row.versionId);
      const projectId = row.projectId ?? version?.projectId ?? null;
      const project = projectId
        ? db.prepare('SELECT departmentId FROM projects WHERE id = ?').get(projectId)
        : null;
      return {
        ...row,
        projectId,
        departmentId: project?.departmentId ?? null,
        code: row.code,
        title: `${software?.name || ''} ${version?.version || ''}`.trim(),
        softwareName: software?.name || ''
      };
    },
    onApproved(instance, biz) {
      // 审批通过：冻结通道/平台/灰度上限（契约 §4.5）
      const snapshot = safeJson(biz.approvalSnapshot, {});
      const days = Number(
        db.prepare("SELECT value FROM appConfig WHERE key = 'upgradeApprovalExpiresDays'").get()?.value || 7
      ) || 7;
      const stamp = nowIso();
      db.prepare(
        `UPDATE upgradeReleases SET status = 'approved', approvedMaxPercent = ?, approvalExpiresAt = ?,
           updatedAt = ? WHERE id = ? AND status = 'pending_approval'`
      ).run(
        Math.min(100, Math.max(1, Number(snapshot.maxPercent) || biz.approvedMaxPercent || 100)),
        new Date(Date.now() + days * 86400000).toISOString(),
        stamp,
        biz.id
      );
      insertUpgradeEvent({
        entityType: 'release',
        entityId: biz.id,
        type: 'release.approved',
        actor: instance.finishedBy || 'system',
        payload: { instanceId: instance.id, approvedMaxPercent: snapshot.maxPercent }
      });
    },
    onRejected(instance, biz, node, note) {
      const stamp = nowIso();
      db.prepare(
        `UPDATE upgradeReleases SET status = 'rejected', statusReason = ?, updatedAt = ?
         WHERE id = ? AND status = 'pending_approval'`
      ).run(String(note || '审批驳回').slice(0, 500), stamp, biz.id);
      insertUpgradeEvent({
        entityType: 'release',
        entityId: biz.id,
        type: 'release.rejected',
        actor: instance.finishedBy || 'system',
        payload: { instanceId: instance.id, nodeId: node?.id ?? null, note: note || '' }
      });
    },
    onWithdrawn(instance, biz, reason) {
      const stamp = nowIso();
      db.prepare(
        `UPDATE upgradeReleases SET status = 'withdrawn', statusReason = ?, updatedAt = ?
         WHERE id = ? AND status IN ('pending_approval', 'approved')`
      ).run(String(reason || '审批撤回').slice(0, 500), stamp, biz.id);
      insertUpgradeEvent({
        entityType: 'release',
        entityId: biz.id,
        type: 'release.withdrawn',
        actor: instance.finishedBy || 'system',
        payload: { instanceId: instance.id, reason: reason || '' }
      });
    },
    onCancelled(instance, biz, reason) {
      const stamp = nowIso();
      db.prepare(
        `UPDATE upgradeReleases SET status = 'withdrawn', statusReason = ?, updatedAt = ?
         WHERE id = ? AND status IN ('pending_approval', 'approved')`
      ).run(String(reason || '审批取消').slice(0, 500), stamp, biz.id);
      insertUpgradeEvent({
        entityType: 'release',
        entityId: biz.id,
        type: 'release.withdrawn',
        actor: instance.finishedBy || 'system',
        payload: { instanceId: instance.id, cancelled: true, reason: reason || '' }
      });
    },
    link(instance, biz) {
      return `/software/${biz.softwareId}`;
    }
  }
};

function adapterOf(bizType) {
  return ADAPTERS[bizType] || null;
}

/* ------------------------------------------------------------------ */
/* 创建与推进                                                          */
/* ------------------------------------------------------------------ */

function ensureIdempotencyKey(value) {
  const key = text(value);
  if (!key) throw fail(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少 Idempotency-Key 请求头');
  if (key.length > 80) throw fail(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key 最长为 80 字符');
  return key;
}

function requestHashOf(payload) {
  return sha256(JSON.stringify(payload));
}

function insertAction({ instanceId, nodeId = null, action, actor = 'system', actorType = 'system', note = '', payload = {}, requestId = '', ip = '', createdAt = '' }) {
  const stamp = createdAt || nowIso();
  try {
    const result = db
      .prepare(
        `INSERT INTO approvalActions (instanceId, nodeId, action, actor, actorType, note, payload, requestId, ip, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        instanceId,
        nodeId,
        action,
        String(actor || 'system'),
        ['user', 'service', 'system'].includes(actorType) ? actorType : 'system',
        String(note || ''),
        JSON.stringify(payload || {}),
        String(requestId || ''),
        String(ip || ''),
        stamp
      );
    return Number(result.lastInsertRowid);
  } catch (error) {
    if (String(error?.message || '').includes('UNIQUE')) {
      throw fail(409, 'APPROVAL_IDEMPOTENCY_CONFLICT', '同一幂等键已用于不同结论');
    }
    throw error;
  }
}

function insertNodeReviewers(nodeId, reviewers, delegatedFrom = {}) {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO approvalNodeReviewers (nodeId, userName, source, delegatedFrom) VALUES (?, ?, ?, ?)'
  );
  for (const name of reviewers || []) {
    insert.run(nodeId, String(name), delegatedFrom[name] ? 'delegated' : 'resolved', delegatedFrom[name] || null);
  }
}

function nodeView(row) {
  return {
    id: row.id,
    instanceId: row.instanceId,
    stepKey: row.stepKey,
    label: row.label,
    sequence: row.sequence,
    nodeType: row.nodeType,
    status: row.status,
    decision: row.decision || '',
    decidedBy: row.decidedBy || null,
    decidedAt: row.decidedAt || null,
    reviewers: parse(row.reviewers, []),
    delegatedFrom: parse(row.delegatedFrom, {}),
    checklist: parse(row.checklist, []),
    evidence: parse(row.evidence, {}),
    note: row.note || '',
    dueAt: row.dueAt || null,
    overdue: Boolean(row.dueAt && row.status === 'pending' && Date.parse(row.dueAt) < Date.now()),
    remindCount: Number(row.remindCount) || 0,
    createdAt: row.createdAt
  };
}

function instanceView(row) {
  const current = row.currentStepKey
    ? db.prepare('SELECT * FROM approvalNodes WHERE instanceId = ? AND stepKey = ?').get(row.id, row.currentStepKey)
    : null;
  const steps = db.prepare('SELECT COUNT(*) AS c FROM approvalNodes WHERE instanceId = ?').get(row.id).c;
  const decided = db
    .prepare("SELECT COUNT(*) AS c FROM approvalNodes WHERE instanceId = ? AND status IN ('approved','skipped','notified')")
    .get(row.id).c;
  return {
    id: row.id,
    flowKey: row.flowKey,
    flowVersion: row.flowVersion,
    bizType: row.bizType,
    bizId: row.bizId,
    bizCode: row.bizCode || '',
    projectId: row.projectId ?? null,
    departmentId: row.departmentId ?? null,
    title: row.title,
    status: row.status,
    currentStepKey: row.currentStepKey || null,
    initiator: row.initiator,
    version: row.version,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    finishedBy: row.finishedBy,
    finishNote: row.finishNote || '',
    withdrawReason: row.withdrawReason || '',
    cancelReason: row.cancelReason || '',
    dueAt: current?.dueAt || null,
    overdue: Boolean(current?.dueAt && Date.parse(current.dueAt) < Date.now() && row.status === 'running'),
    progress: steps ? { decided, total: steps } : { decided: 0, total: 0 }
  };
}

function reviewerNamesOf(instanceId) {
  return db
    .prepare(
      `SELECT DISTINCT r.userName FROM approvalNodeReviewers r JOIN approvalNodes n ON n.id = r.nodeId
       WHERE n.instanceId = ?`
    )
    .all(instanceId)
    .map((row) => row.userName);
}

function isDepartmentManagerOf(actor, departmentId) {
  const id = Number(departmentId);
  if (!Number.isInteger(id) || id <= 0) return false;
  if (!actor?.id) {
    const row = db.prepare('SELECT id FROM systemUsers WHERE name = ?').get(actor?.name || '');
    if (!row) return false;
    return departmentManagerName(id) === actor.name;
  }
  return departmentManagerName(id) === actor.name;
}

function isActiveDelegateOf(actorName, delegatorName, flowKey) {
  if (!actorName || !delegatorName) return false;
  const stamp = nowIso();
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM approvalDelegations
         WHERE active = 1 AND startAt <= ? AND endAt >= ? AND delegate = ? AND delegator = ?
           AND (flowKey IS NULL OR flowKey = '' OR flowKey = ?)`
      )
      .get(stamp, stamp, actorName, delegatorName, String(flowKey || ''))
  );
}

function canViewInstance(actor, row) {
  if (!actor?.name) return false;
  if ((actor.permissions || []).includes('system:flow')) return true;
  if (row.initiator === actor.name) return true;
  const reviewers = reviewerNamesOf(row.id);
  if (reviewers.includes(actor.name)) return true;
  // 代理期内的被委托人继承委托人的实例可见性（I10）
  if (reviewers.some((name) => isActiveDelegateOf(actor.name, name, row.flowKey))) return true;
  if (isDepartmentManagerOf(actor, row.departmentId)) return true;
  // S3.5/G5：有项目归属的实例（立项审批等）对项目负责人、项目成员与任务承担人可见，
  // 不只依赖适配器里的申请人字段；成员需要能看到节点与进度。
  const instanceProjectId = Number(row.projectId);
  if (Number.isInteger(instanceProjectId) && instanceProjectId > 0) {
    const project = db.prepare('SELECT owner FROM projects WHERE id = ?').get(instanceProjectId);
    if (project?.owner === actor.name) return true;
    if (
      db
        .prepare('SELECT 1 FROM projectMembers WHERE projectId = ? AND userName = ?')
        .get(instanceProjectId, actor.name)
    ) {
      return true;
    }
    const tasks = db
      .prepare('SELECT assignee, assignees FROM tasks WHERE projectId = ?')
      .all(instanceProjectId);
    if (tasks.some((task) => assigneesOf(task).includes(actor.name))) return true;
  }
  const adapter = adapterOf(row.bizType);
  if (!adapter) return false;
  try {
    const biz = adapter.load(row.bizId);
    if (row.bizType === 'requirement') return biz.proposer === actor.name;
    if (row.bizType === 'requirementChange') return biz.applicant === actor.name;
    if (row.bizType === 'projectChange') return biz.applicant === actor.name;
    if (row.bizType === 'taskAcceptance') return biz.applicant === actor.name;
    return false;
  } catch {
    return false;
  }
}

export function assertInstanceVisible(id, actor) {
  const row = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(Number(id));
  if (!row || !canViewInstance(actor, row)) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在或不可见');
  return row;
}

/**
 * S3.6：可见 ≠ 可见审批意见。项目成员能看到实例与节点进度，
 * 但驳回意见、结项/中止原因等敏感文本只对审批参与方（发起人、审批人、部门负责人、流程管理员）开放。
 */
function canSeeSensitiveDetail(actor, row) {
  if (!actor?.name || !row?.id) return false;
  if ((actor.permissions || []).includes('system:flow')) return true;
  if (row.initiator === actor.name) return true;
  const reviewers = reviewerNamesOf(row.id);
  if (reviewers.includes(actor.name)) return true;
  if (reviewers.some((name) => isActiveDelegateOf(actor.name, name, row.flowKey))) return true;
  if (isDepartmentManagerOf(actor, row.departmentId)) return true;
  // S3.8：代建项目（发起人是管理员、负责人是他人）驳回后只有负责人能重新提交，
  // 必须让他看到驳回原因；项目负责人与审批参与方同权。
  const instanceProjectId = Number(row.projectId);
  if (Number.isInteger(instanceProjectId) && instanceProjectId > 0) {
    const project = db.prepare('SELECT owner FROM projects WHERE id = ?').get(instanceProjectId);
    if (project?.owner === actor.name) return true;
  }
  const adapter = adapterOf(row.bizType);
  if (!adapter) return false;
  try {
    const biz = adapter.load(row.bizId);
    if (row.bizType === 'requirement') return biz.proposer === actor.name;
    if (['requirementChange', 'projectChange', 'taskAcceptance'].includes(row.bizType)) {
      return biz.applicant === actor.name;
    }
    return false;
  } catch {
    return false;
  }
}

export { canSeeSensitiveDetail };

const SENSITIVE_PAYLOAD_KEYS = ['reason', 'note', 'comment', 'message', 'finishNote', 'withdrawReason', 'cancelReason'];

function redactInstanceView(view) {
  return { ...view, finishNote: '', withdrawReason: '', cancelReason: '' };
}

function redactNodes(nodes) {
  return nodes.map((node) => ({ ...node, note: '' }));
}

function redactActions(actions) {
  return actions.map((action) => ({ ...action, note: '', payload: {} }));
}

function redactEventPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const next = { ...payload };
  for (const key of SENSITIVE_PAYLOAD_KEYS) {
    if (key in next) next[key] = '';
  }
  return next;
}

export { redactEventPayload };

/** 立项审批最新实例；项目详情与启动准入共用同一查询口径 */
export function latestInitiationInstance(projectId) {
  return (
    db
      .prepare(
        `SELECT * FROM approvalInstances
         WHERE flowKey = 'projectInitiation' AND bizType = 'project' AND bizId = ?
         ORDER BY id DESC LIMIT 1`
      )
      .get(Number(projectId)) || null
  );
}

/**
 * S3.7：立项审批是启动的硬准入。流程启用时，start 动作执行期必须校验最新实例已通过；
 * 不能只依赖 launch-check/launch（直接调 /transition 会绕过）。
 */
export function assertInitiationApproved(projectId) {
  const flow = loadFlowRow('projectInitiation');
  if (!flow || Number(flow.enabled) !== 1) return;
  const row = latestInitiationInstance(projectId);
  if (row?.status === 'approved') return;
  const status = row?.status || 'none';
  const message =
    status === 'running'
      ? '立项审批进行中，通过后才能启动项目'
      : status === 'rejected'
        ? '立项审批已被驳回，请修正后重新提交并通过审批再启动'
        : '项目尚未通过立项审批，不能启动';
  throw fail(409, 'INITIATION_NOT_APPROVED', message, {
    details: { status, instanceId: row?.id ?? null }
  });
}

function currentNodeOf(instanceId) {
  return db
    .prepare(
      `SELECT * FROM approvalNodes WHERE instanceId = ? AND nodeType = 'approval' AND status = 'pending'
       ORDER BY sequence, id LIMIT 1`
    )
    .get(instanceId);
}

/** P5：审批适配器写升级事件（与审批事务同库同事务，失败整体回滚） */
function insertUpgradeEvent({ entityType, entityId, type, actor = 'system', payload = {} }) {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'upgradeEvents' LIMIT 1")
    .get();
  if (!exists) return;
  db.prepare(
    `INSERT INTO upgradeEvents (entityType, entityId, type, actorType, actor, payload, createdAt)
     VALUES (?, ?, ?, 'user', ?, ?, ?)`
  ).run(
    String(entityType),
    Number(entityId),
    String(type),
    String(actor || 'system').slice(0, 120),
    JSON.stringify(payload || {}),
    nowIso()
  );
}

function notifyApproval({ recipients, kind, title, body, link, actor = 'system' }) {
  const targets = unique(recipients).filter((name) => name && name !== actor);
  if (!targets.length) return 0;
  // 审批通知固定生产站内；IM 等外发通道仅在接通后入队（N1，未接通不计入死信）
  dispatchNotification({
    recipients: targets,
    channels: ['inbox', 'im'],
    kind,
    title,
    body,
    sender: actor,
    link: link || ''
  });
  return targets.length;
}

function flowLabelOf(flowKey) {
  return loadFlowRow(flowKey)?.label || flowKey;
}

function snapshotOf(flowRow, steps) {
  return {
    flowKey: flowRow.flowKey,
    flowVersion: flowRow.version,
    allowSelfApprove: Number(flowRow.allowSelfApprove) === 1,
    allowSkip: Number(flowRow.allowSkip) === 1,
    steps: steps.map((step) => ({ ...step }))
  };
}

/** 节点顺序与定义合法性：sequence 递增、stepKey 唯一、审批节点必须有名称（B1） */
function assertStepDefinitionOrder(steps) {
  const seen = new Set();
  let last = 0;
  for (const step of steps) {
    if (seen.has(step.stepKey)) {
      throw fail(400, 'APPROVAL_FLOW_INVALID', `流程定义中节点「${step.stepKey}」重复`);
    }
    seen.add(step.stepKey);
    const sequence = Number(step.sequence);
    if (!Number.isInteger(sequence) || sequence <= last) {
      throw fail(400, 'APPROVAL_FLOW_INVALID', '流程节点顺序不连续，请重新保存审批流');
    }
    last = sequence;
    if (!text(step.label)) throw fail(400, 'APPROVAL_FLOW_INVALID', '流程节点名称不能为空');
  }
}

/**
 * 创建实例（A6）。业务入口可以复用同一实现，chain 来自流程定义；
 * 请求必须覆盖定义中的全部 active 节点且顺序一致。
 */
export function createInstance(input, ctx = {}) {
  const idempotencyKey = ensureIdempotencyKey(input?.idempotencyKey);
  const flowKey = text(input?.flowKey);
  const flowRow = loadFlowRow(flowKey);
  if (!flowRow) throw fail(404, 'APPROVAL_FLOW_NOT_FOUND', '审批流不存在');
  if (Number(flowRow.enabled) !== 1) throw fail(409, 'APPROVAL_FLOW_DISABLED', '该审批流已停用');
  const steps = loadFlowSteps(flowKey);
  if (!steps.length) throw fail(400, 'APPROVAL_FLOW_INVALID', '审批流还没有配置节点');
  assertStepDefinitionOrder(steps);
  const bizType = text(input?.bizType) || flowRow.bizType;
  const bizId = Number(input?.bizId);
  if (!bizType || !Number.isInteger(bizId) || bizId <= 0) {
    throw fail(400, 'VALIDATION_ERROR', 'bizType 与 bizId 必填');
  }
  const allowedBizTypes = allowedBizTypesOf(flowKey);
  if (!allowedBizTypes.length) {
    throw fail(400, 'APPROVAL_FLOW_INVALID', `审批流「${flowRow.label}」未登记业务类型`);
  }
  if (!allowedBizTypes.includes(bizType)) {
    throw fail(400, 'APPROVAL_BIZ_MISMATCH', `审批流「${flowRow.label}」不能用于业务类型 ${bizType}`);
  }
  const adapter = adapterOf(bizType);
  if (!adapter) throw fail(400, 'NOT_FOUND', `不支持的业务类型：${bizType}`);
  const biz = adapter.load(bizId);
  const projectId = input?.projectId ?? biz.projectId ?? null;
  const departmentId =
    input?.departmentId ?? biz.departmentId ?? ctx.actor?.departmentId ?? null;
  // 发起人只取会话身份（B1）：请求体里的 initiator 一律忽略，避免伪造他人发起
  const initiator = text(ctx.actor?.name);
  if (!initiator) throw fail(401, 'UNAUTHORIZED', '缺少登录身份，无法发起审批');

  const requested = Array.isArray(input?.nodes) ? input.nodes : [];
  if (requested.length !== steps.length) {
    throw fail(400, 'APPROVAL_CHAIN_MISMATCH', '发起节点与流程定义不一致');
  }
  const chain = [];
  const excluded = Array.isArray(input?.excluding) ? input.excluding : [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    const node = requested[index] || {};
    if (text(node.stepKey) !== step.stepKey) {
      throw fail(400, 'APPROVAL_CHAIN_MISMATCH', `第 ${index + 1} 个节点应为「${step.label}」`);
    }
    const skipped = step.nodeType === 'notify' ? false : node.skipped === true;
    if (skipped && (!step.skippable || !Number(flowRow.allowSkip))) {
      throw fail(409, 'APPROVAL_STATE_INVALID', `节点「${step.label}」不允许跳过`);
    }
    if (skipped && text(node.skipReason).length < 2) {
      throw fail(400, 'APPROVAL_NOTE_REQUIRED', '跳过节点必须填写原因');
    }
    const candidates = resolveCandidates(step, {
      flowKey,
      projectId,
      departmentId,
      initiator,
      reviewers: Array.isArray(node.reviewers) ? node.reviewers : [],
      excluding: excluded,
      useDefaults: false
    });
    if (!candidates.length) {
      throw fail(400, 'APPROVAL_NO_CANDIDATE', `节点「${step.label}」没有可用评审人`);
    }
    chain.push({
      step,
      candidateNames: candidates.map((item) => item.name),
      delegatedFrom: candidates.reduce((map, item) => {
        if (item.delegatedFrom) map[item.name] = item.delegatedFrom;
        return map;
      }, {}),
      skipped,
      skipReason: text(node.skipReason)
    });
  }

  const approvalNodesInChain = chain.filter((item) => item.step.nodeType === 'approval');
  if (!approvalNodesInChain.length) {
    throw fail(400, 'APPROVAL_FLOW_INVALID', '审批流至少需要一个审批节点');
  }
  if (approvalNodesInChain.every((item) => item.skipped)) {
    // 禁止“发起即通过”：全部审批节点被跳过会绕过内控
    throw fail(400, 'APPROVAL_STATE_INVALID', '至少保留一个需要审批的节点，不能全部跳过');
  }

  const hash = requestHashOf({
    flowKey,
    bizType,
    bizId,
    chain: chain.map((item) => ({ stepKey: item.step.stepKey, reviewers: item.candidateNames, skipped: item.skipped })),
    reason: text(input?.reason)
  });
  const existing = db
    .prepare(
      'SELECT * FROM approvalInstances WHERE flowKey = ? AND bizType = ? AND bizId = ? AND idempotencyKey = ?'
    )
    .get(flowKey, bizType, bizId, idempotencyKey);
  let effectiveKey = idempotencyKey;
  if (existing) {
    if (existing.requestHash && existing.requestHash !== hash) {
      throw fail(409, 'APPROVAL_IDEMPOTENCY_CONFLICT', '同一幂等键提交了不同内容');
    }
    // P2b 评审：同一幂等键重放一律返回同一实例（含已通过/驳回/撤回），不再派生新实例
    return {
      replayed: true,
      replaied: true,
      instance: instanceView(existing),
      nodes: nodesOf(existing.id)
    };
  }
  const running = db
    .prepare("SELECT * FROM approvalInstances WHERE flowKey = ? AND bizType = ? AND bizId = ? AND status = 'running'")
    .get(flowKey, bizType, bizId);
  if (running) throw fail(409, 'APPROVAL_ALREADY_RUNNING', '该业务单据已有进行中的审批');

  const stamp = nowIso();
  // P2a：业务补充信息（如结项 kind=complete|abort|restart）随快照落盘，适配器写回时读取
  const snapshot = {
    ...snapshotOf(flowRow, steps),
    ...(input?.meta && typeof input.meta === 'object' && !Array.isArray(input.meta) ? { meta: input.meta } : {})
  };
  const title = text(input?.title) || `${biz.code || ''} ${biz.title || ''}`.trim() || `${flowRow.label} #${bizId}`;
  let instanceId;
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = db
      .prepare(
        `INSERT INTO approvalInstances
          (flowKey, flowVersion, bizType, bizId, bizCode, projectId, departmentId, title, status, currentStepKey,
           initiator, initiatorId, idempotencyKey, requestHash, version, snapshot, createdAt, startedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      )
      .run(
        flowKey,
        flowRow.version,
        bizType,
        bizId,
        biz.code || '',
        projectId,
        departmentId,
        title,
        null,
        initiator,
        ctx.actor?.id ?? null,
        effectiveKey,
        hash,
        JSON.stringify(snapshot),
        stamp,
        stamp
      );
    instanceId = Number(result.lastInsertRowid);

    let firstApproval = null;
    for (const item of chain) {
      const status = item.skipped ? 'skipped' : 'pending';
      const nodeResult = db
        .prepare(
          `INSERT INTO approvalNodes
            (instanceId, stepKey, sequence, label, nodeType, candidateSource, reviewers, delegatedFrom,
             status, decision, note, checklist, evidence, dueAt, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '{}', NULL, ?, ?)`
        )
        .run(
          instanceId,
          item.step.stepKey,
          item.step.sequence,
          item.step.label,
          item.step.nodeType,
          item.step.candidateSource,
          JSON.stringify(item.candidateNames),
          JSON.stringify(item.delegatedFrom),
          status,
          item.skipped ? 'skip' : '',
          item.skipReason,
          stamp,
          stamp
        );
      insertNodeReviewers(Number(nodeResult.lastInsertRowid), item.candidateNames, item.delegatedFrom);
      if (!item.skipped && item.step.nodeType === 'approval' && !firstApproval) firstApproval = item.step;
    }

    insertAction({
      instanceId,
      action: 'create',
      actor: initiator,
      actorType: ctx.actorType || 'user',
      note: text(input?.reason),
      payload: { flowKey, bizType, bizId, idempotencyKey },
      requestId: idempotencyKey,
      ip: ctx.ip || '',
      createdAt: stamp
    });
    auditWrite({
      actor: initiator,
      actorId: ctx.actorId ?? null,
      actorType: ctx.actorType || 'user',
      action: 'approval.create',
      entityType: 'approval',
      entityId: instanceId,
      target: title,
      detail: `${flowRow.label} · ${chain.map((item) => item.step.label).join(' → ')}`,
      requestId: ctx.requestId || '',
      ip: ctx.ip || '',
      createdAt: stamp
    });
    emitActivity({
      scopeType: bizType,
      scopeId: String(bizId),
      projectId,
      type: 'approval.created',
      actor: initiator,
      actorType: ctx.actorType || 'user',
      payload: { instanceId, flowKey, currentStepKey: firstApproval?.stepKey || null, initiator },
      createdAt: stamp
    });

    // 起始的连续通知节点立即完成，直到第一个审批节点
    advanceNotifyNodes(instanceId, { actor: initiator, actorType: ctx.actorType || 'user', ip: ctx.ip });
    if (firstApproval) activateNode(instanceId, firstApproval, { actor: initiator, link: adapter.link({ id: instanceId }, biz) });
    else finishInstance(instanceId, 'approved', { actor: initiator, actorType: ctx.actorType || 'user', note: '' });

    // 调用方补充留痕（如项目状态迁移审计/事件）也在同一事务内，失败整体回滚
    if (typeof ctx.afterCreate === 'function') ctx.afterCreate(instanceId);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    // 并发创建撞唯一索引（M4）：回读已有实例并返回明确错误码
    if (String(error?.message || '').includes('UNIQUE constraint')) {
      const raced = db
        .prepare("SELECT * FROM approvalInstances WHERE flowKey = ? AND bizType = ? AND bizId = ? AND status = 'running'")
        .get(flowKey, bizType, bizId);
      if (raced) {
        throw fail(409, 'APPROVAL_ALREADY_RUNNING', '该业务单据已有进行中的审批', {
          instanceId: raced.id,
          instance: instanceView(raced)
        });
      }
      const sameKey = db
        .prepare('SELECT * FROM approvalInstances WHERE flowKey = ? AND bizType = ? AND bizId = ? AND idempotencyKey = ?')
        .get(flowKey, bizType, bizId, idempotencyKey);
      if (sameKey) {
        throw fail(409, 'APPROVAL_IDEMPOTENCY_CONFLICT', '同一幂等键已被并发提交', { instanceId: sameKey.id });
      }
    }
    throw error;
  }
  return {
    replaied: false,
    replayed: false,
    instance: instanceView(db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(instanceId)),
    nodes: nodesOf(instanceId)
  };
}

function nodesOf(instanceId) {
  return db
    .prepare('SELECT * FROM approvalNodes WHERE instanceId = ? ORDER BY sequence, id')
    .all(instanceId)
    .map(nodeView);
}

function actionsOf(instanceId) {
  return db
    .prepare('SELECT * FROM approvalActions WHERE instanceId = ? ORDER BY createdAt, id')
    .all(instanceId)
    .map((row) => ({
      id: row.id,
      action: row.action,
      actor: row.actor,
      actorType: row.actorType,
      note: row.note,
      payload: parse(row.payload, {}),
      requestId: row.requestId,
      createdAt: row.createdAt
    }));
}

/** 连续通知节点按顺序自动完成；遇到审批节点停止 */
function advanceNotifyNodes(instanceId, ctx = {}) {
  const rows = db
    .prepare("SELECT * FROM approvalNodes WHERE instanceId = ? AND nodeType = 'notify' AND status = 'pending' ORDER BY sequence")
    .all(instanceId);
  const instance = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(instanceId);
  if (!rows.length) return;
  const current = currentNodeOf(instanceId);
  for (const node of rows) {
    if (current && node.sequence > current.sequence) break;
    const stamp = nowIso();
    db.prepare(
      "UPDATE approvalNodes SET status = 'notified', decision = 'notify', decidedAt = ?, updatedAt = ? WHERE id = ? AND status = 'pending'"
    ).run(stamp, stamp, node.id);
    insertAction({
      instanceId,
      nodeId: node.id,
      action: 'notify',
      actor: ctx.actor || 'system',
      actorType: ctx.actorType || 'system',
      note: '通知节点到达',
      payload: { reviewers: parse(node.reviewers, []) },
      ip: ctx.ip || '',
      createdAt: stamp
    });
    const reviewers = parse(node.reviewers, []);
    emitActivity({
      scopeType: instance.bizType,
      scopeId: String(instance.bizId),
      projectId: instance.projectId,
      type: 'approval.node.notified',
      actor: ctx.actor || 'system',
      actorType: ctx.actorType || 'system',
      payload: { instanceId, nodeId: node.id, stepKey: node.stepKey, reviewers },
      createdAt: stamp
    });
    if (reviewers.length) {
      const adapter = adapterOf(instance.bizType);
      let link = '';
      try {
        link = adapter ? adapter.link(instance, adapter.load(instance.bizId)) : '';
      } catch {
        link = '';
      }
      notifyApproval({
        recipients: reviewers,
        kind: 'approval_notify',
        title: `知会：${instance.title}`,
        body: `「${node.label}」节点已到达，请知悉。`,
        link,
        actor: ctx.actor || 'system'
      });
    }
  }
}

/** 激活一个审批节点：写 dueAt 并通知评审人 */
function activateNode(instanceId, step, ctx = {}) {
  if (!step?.stepKey) {
    // D1 防御：快照缺失且流程定义也找不到节点时不再写 undefined 参数导致 500
    console.warn(`[approval] 实例 ${instanceId} 的当前节点缺少定义，跳过激活`);
    return;
  }
  const instance = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(instanceId);
  const node = db.prepare('SELECT * FROM approvalNodes WHERE instanceId = ? AND stepKey = ?').get(instanceId, step.stepKey);
  if (!node) return;
  const stamp = nowIso();
  const dueAt = Number(step.timeoutHours) > 0 ? isoAfter(step.timeoutHours) : null;
  db.prepare('UPDATE approvalInstances SET currentStepKey = ? WHERE id = ?').run(step.stepKey, instanceId);
  db.prepare('UPDATE approvalNodes SET dueAt = ?, updatedAt = ? WHERE id = ?').run(dueAt, stamp, node.id);
  const reviewers = parse(node.reviewers, []);
  if (reviewers.length) {
    notifyApproval({
      recipients: reviewers,
      kind: 'approval_todo',
      title: `待审批：${instance.title}`,
      body: `${instance.initiator} 提交了「${step.label}」节点，请处理。`,
      link: ctx.link || '',
      actor: instance.initiator
    });
  }
}

/** 实例终态：剩余 pending 节点取消，适配器写业务，写事件与通知 */
function finishInstance(instanceId, status, ctx = {}) {
  const instance = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(instanceId);
  const stamp = nowIso();
  db.prepare(
    `UPDATE approvalInstances SET status = ?, currentStepKey = NULL, finishedAt = ?, finishedBy = ?,
       finishNote = ?, version = version + 1 WHERE id = ?`
  ).run(status, stamp, ctx.actor || 'system', ctx.note || '', instanceId);
  db.prepare(
    "UPDATE approvalNodes SET status = 'cancelled', note = '流程终止', updatedAt = ? WHERE instanceId = ? AND status = 'pending'"
  ).run(stamp, instanceId);
  const adapter = adapterOf(instance.bizType);
  let biz = null;
  try {
    biz = adapter ? adapter.load(instance.bizId) : null;
  } catch {
    biz = null;
  }
  if (adapter && biz) {
    const node = db
      .prepare('SELECT * FROM approvalNodes WHERE instanceId = ? AND status IN (?, ?, ?) ORDER BY sequence DESC LIMIT 1')
      .get(instanceId, 'approved', 'rejected', 'skipped');
    // 用更新后的实例调用适配器，business.reviewer 必须落真实决策人（I5）
    const finished = {
      ...instance,
      status,
      currentStepKey: null,
      finishedAt: stamp,
      finishedBy: ctx.actor || 'system',
      finishNote: ctx.note || ''
    };
    if (status === 'approved') adapter.onApproved(finished, biz, node ? nodeView(node) : null);
    if (status === 'rejected') adapter.onRejected(finished, biz, node ? nodeView(node) : null, ctx.note || '');
  }
  const type = status === 'approved' ? 'approval.approved' : status === 'rejected' ? 'approval.rejected' : 'approval.withdrawn';
  emitActivity({
    scopeType: instance.bizType,
    scopeId: String(instance.bizId),
    projectId: instance.projectId,
    type,
    actor: ctx.actor || 'system',
    actorType: ctx.actorType || 'system',
    payload: { instanceId, flowKey: instance.flowKey, note: ctx.note || '', finishedAt: stamp },
    createdAt: stamp
  });
  const title =
    status === 'approved'
      ? `审批通过：${instance.title}`
      : status === 'rejected'
        ? `审批驳回：${instance.title}`
        : `审批结束：${instance.title}`;
  const recipients = new Set([instance.initiator, ...reviewerNamesOf(instanceId)]);
  notifyApproval({
    recipients: [...recipients],
    kind: `approval_${status}`,
    title,
    body: ctx.note || `流程已${status === 'approved' ? '通过' : '结束'}`,
    link: biz && adapter ? adapter.link(instance, biz) : '',
    actor: ctx.actor || 'system'
  });
}

function validateChecklistAndEvidence(step, payload) {
  const required = step?.checklist || [];
  if (required.length) {
    const given = Array.isArray(payload?.checklist) ? payload.checklist.map((item) => text(item)).filter(Boolean) : [];
    const missing = required.filter((item) => !given.includes(item));
    if (missing.length) {
      throw fail(400, 'APPROVAL_CHECKLIST_INCOMPLETE', `请逐项确认评审要点：${missing.join('、')}`);
    }
  }
  const evidence = step?.evidence || {};
  if (evidence.attachmentRequired) {
    const attachments = payload?.evidence?.attachments;
    if (!Array.isArray(attachments) || !attachments.length) {
      throw fail(400, 'APPROVAL_EVIDENCE_REQUIRED', `请上传「${evidence.attachmentRequired}」`);
    }
  }
  if (evidence.trial === 'required') {
    const trial = payload?.evidence?.trial;
    if (!trial || (typeof trial === 'object' && !Object.keys(trial).length)) {
      throw fail(400, 'APPROVAL_EVIDENCE_REQUIRED', '请填写试流结论');
    }
  }
}

function snapshotSteps(instance) {
  const snapshot = parse(instance.snapshot, {});
  if (Array.isArray(snapshot.steps) && snapshot.steps.length) return snapshot.steps;
  // D1：历史实例快照可能为 {}（P1 迁移前创建）；退回当前流程定义，避免 500 并让在途可继续
  return loadFlowSteps(instance.flowKey);
}

function stepOf(instance, stepKey) {
  return snapshotSteps(instance).find((step) => step.stepKey === stepKey) || null;
}

function actionReplay(instance, requestId) {
  if (!requestId) return null;
  return db
    .prepare('SELECT * FROM approvalActions WHERE instanceId = ? AND requestId = ?')
    .get(instance.id, requestId);
}

/**
 * 当前账号在该节点上的有效评审身份（I10）：
 * 直接评审人，或代理期内被委托人（返回 delegator 供审计留痕）。
 */
function reviewerIdentity(instance, node, actorName) {
  const reviewers = parse(node.reviewers, []);
  if (!actorName || !reviewers.length) return null;
  if (reviewers.includes(actorName)) return { name: actorName, delegatedFrom: '' };
  const stamp = nowIso();
  const row = db
    .prepare(
      `SELECT delegator FROM approvalDelegations
       WHERE active = 1 AND startAt <= ? AND endAt >= ? AND delegate = ?
         AND (flowKey IS NULL OR flowKey = '' OR flowKey = ?)
         AND delegator IN (${reviewers.map(() => '?').join(',')})
       ORDER BY id DESC LIMIT 1`
    )
    .get(stamp, stamp, actorName, String(instance.flowKey || ''), ...reviewers);
  return row ? { name: actorName, delegatedFrom: row.delegator } : null;
}

/** 通过 / 驳回 / 跳过（A10–A12） */
export function decide(instanceId, action, payload = {}, ctx = {}) {
  const requestId = ensureIdempotencyKey(payload?.idempotencyKey);
  const row = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(Number(instanceId));
  if (!row) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在');
  if (!canViewInstance(ctx.actor, row)) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在或不可见');
  const replay = actionReplay(row, requestId);
  if (replay) {
    if (replay.action === action) {
      return { replayed: true, instance: instanceView(row), nodes: nodesOf(row.id), actions: actionsOf(row.id) };
    }
    throw fail(409, 'APPROVAL_IDEMPOTENCY_CONFLICT', '同一幂等键已用于不同动作');
  }
  const expected = payload?.expectedVersion;
  if (expected !== undefined && expected !== null && Number(expected) !== Number(row.version)) {
    throw fail(409, 'APPROVAL_STALE', '审批已被他人处理，请刷新后重试', {
      instance: instanceView(row),
      nodes: nodesOf(row.id)
    });
  }
  if (row.status !== 'running') {
    // 并发下先完成的一方已推进实例：仍返回 409 + 最新状态，便于前端刷新
    throw fail(
      409,
      expected !== undefined && expected !== null ? 'APPROVAL_STALE' : 'APPROVAL_STATE_INVALID',
      '该审批已结束',
      expected !== undefined && expected !== null
        ? { instance: instanceView(row), nodes: nodesOf(row.id) }
        : undefined
    );
  }
  const nodeId = Number(payload?.nodeId) || currentNodeOf(row.id)?.id;
  const node = db.prepare('SELECT * FROM approvalNodes WHERE id = ? AND instanceId = ?').get(nodeId, row.id);
  if (!node) throw fail(404, 'APPROVAL_NOT_FOUND', '审批节点不存在');
  const current = currentNodeOf(row.id);
  if (!current || current.id !== node.id) throw fail(409, 'APPROVAL_NODE_NOT_ACTIVE', '不是当前审批节点');
  if (node.status !== 'pending') throw fail(409, 'APPROVAL_ALREADY_DECIDED', '该节点已决策');
  const reviewers = parse(node.reviewers, []);
  const identity = reviewerIdentity(row, node, ctx.actor?.name);
  if (!identity) throw fail(403, 'APPROVAL_NOT_CANDIDATE', '你不是该节点的评审人');
  // 自审判定读实例快照，避免改配置放宽/收紧在途实例（M3）
  const snapshot = parse(row.snapshot, {});
  const allowSelfApprove =
    snapshot.allowSelfApprove === undefined ? Number(loadFlowRow(row.flowKey)?.allowSelfApprove) === 1 : Boolean(snapshot.allowSelfApprove);
  const allowSkip =
    snapshot.allowSkip === undefined ? Number(loadFlowRow(row.flowKey)?.allowSkip) === 1 : Boolean(snapshot.allowSkip);
  if (row.initiator === ctx.actor?.name && !allowSelfApprove) {
    throw fail(403, 'APPROVAL_SELF_FORBIDDEN', '不能审批自己发起的单据');
  }
  const step = stepOf(row, node.stepKey) || {};
  if (step.requiredPermission && !(ctx.actor?.permissions || []).includes(step.requiredPermission)) {
    throw fail(403, 'FORBIDDEN', `缺少「${step.requiredPermission}」权限`);
  }
  const note = text(payload?.note);
  if (action === 'reject' && note.length < 2) throw fail(400, 'APPROVAL_NOTE_REQUIRED', '驳回必须填写意见');
  if (action === 'skip') {
    if (!step.skippable || !allowSkip) throw fail(409, 'APPROVAL_STATE_INVALID', '该节点不允许跳过');
    if (text(payload?.reason).length < 2) throw fail(400, 'APPROVAL_NOTE_REQUIRED', '跳过必须填写原因');
  }
  if (action === 'approve') validateChecklistAndEvidence(step, payload);

  const stamp = nowIso();
  const decisionMap = { approve: 'approved', reject: 'rejected', skip: 'skipped' };
  const decisionCode = { approve: 'approve', reject: 'reject', skip: 'skip' }[action];
  db.exec('BEGIN IMMEDIATE');
  try {
    const update = db
      .prepare(
        `UPDATE approvalNodes SET status = ?, decision = ?, decidedBy = ?, decidedAt = ?, note = ?, checklist = ?,
           evidence = ?, updatedAt = ? WHERE id = ? AND status = 'pending'`
      )
      .run(
        decisionMap[action],
        decisionCode,
        ctx.actor?.name || '',
        stamp,
        note || text(payload?.reason),
        JSON.stringify(Array.isArray(payload?.checklist) ? payload.checklist : []),
        JSON.stringify(payload?.evidence || {}),
        stamp,
        node.id
      );
    if (!Number(update.changes)) throw fail(409, 'APPROVAL_ALREADY_DECIDED', '该节点已被处理');
    insertAction({
      instanceId: row.id,
      nodeId: node.id,
      action,
      actor: ctx.actor?.name || '',
      actorType: 'user',
      note: note || text(payload?.reason),
      payload: { stepKey: node.stepKey, checklist: payload?.checklist || [], delegatedFrom: identity.delegatedFrom || '' },
      requestId,
      ip: ctx.ip || '',
      createdAt: stamp
    });
    auditWrite({
      actor: ctx.actor?.name || '',
      actorId: ctx.actor?.id ?? null,
      actorType: 'user',
      action: `approval.${action}`,
      entityType: 'approval',
      entityId: row.id,
      target: row.title,
      detail: `节点「${node.label}」${decisionMap[action]}${note ? `：${note}` : ''}`,
      requestId: ctx.requestId || '',
      ip: ctx.ip || '',
      createdAt: stamp
    });
    emitActivity({
      scopeType: row.bizType,
      scopeId: String(row.bizId),
      projectId: row.projectId,
      type: action === 'reject' ? 'approval.node.rejected' : action === 'skip' ? 'approval.node.skipped' : 'approval.node.approved',
      actor: ctx.actor?.name || '',
      actorType: 'user',
      payload: { instanceId: row.id, nodeId: node.id, stepKey: node.stepKey, stepLabel: node.label, note },
      createdAt: stamp
    });

    if (action === 'reject') {
      db.prepare(
        `UPDATE approvalInstances SET status = 'rejected', currentStepKey = NULL, finishedAt = ?, finishedBy = ?,
           finishNote = ?, version = version + 1 WHERE id = ?`
      ).run(stamp, ctx.actor?.name || '', note, row.id);
      db.prepare(
        "UPDATE approvalNodes SET status = 'cancelled', note = '流程终止', updatedAt = ? WHERE instanceId = ? AND status = 'pending'"
      ).run(stamp, row.id);
      const adapter = adapterOf(row.bizType);
      let biz = null;
      try {
        biz = adapter ? adapter.load(row.bizId) : null;
      } catch {
        biz = null;
      }
      if (adapter && biz) adapter.onRejected(row, biz, nodeView(node), note);
      emitActivity({
        scopeType: row.bizType,
        scopeId: String(row.bizId),
        projectId: row.projectId,
        type: 'approval.rejected',
        actor: ctx.actor?.name || '',
        actorType: 'user',
        payload: { instanceId: row.id, flowKey: row.flowKey, nodeId: node.id, note },
        createdAt: stamp
      });
      notifyApproval({
        recipients: [row.initiator, ...reviewers],
        kind: 'approval_rejected',
        title: `审批驳回：${row.title}`,
        body: `${ctx.actor?.name || ''} 在「${node.label}」驳回：${note}`,
        link: biz && adapter ? adapter.link(row, biz) : '',
        actor: ctx.actor?.name || ''
      });
    } else {
      advanceNotifyNodes(row.id, { actor: ctx.actor?.name, actorType: 'user', ip: ctx.ip });
      const next = currentNodeOf(row.id);
      if (next) {
        const nextStep = stepOf(row, next.stepKey) || {};
        activateNode(row.id, nextStep, { link: '' });
        db.prepare('UPDATE approvalInstances SET version = version + 1 WHERE id = ?').run(row.id);
      } else {
        finishInstance(row.id, 'approved', { actor: ctx.actor?.name || '', actorType: 'user', note: note });
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }
  const fresh = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(row.id);
  return { replayed: false, instance: instanceView(fresh), nodes: nodesOf(row.id), actions: actionsOf(row.id) };
}

export function approve(instanceId, payload, ctx) {
  return decide(instanceId, 'approve', payload, ctx);
}
export function reject(instanceId, payload, ctx) {
  return decide(instanceId, 'reject', payload, ctx);
}
export function skip(instanceId, payload, ctx) {
  return decide(instanceId, 'skip', payload, ctx);
}

/** 撤回（A13）：仅 running；发起人本人或 system:flow */
export function withdraw(instanceId, payload = {}, ctx = {}) {
  const row = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(Number(instanceId));
  if (!row) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在');
  if (!canViewInstance(ctx.actor, row)) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在或不可见');
  if (row.status !== 'running') throw fail(409, 'APPROVAL_STATE_INVALID', '该审批已结束，不能撤回');
  const isAdmin = (ctx.actor?.permissions || []).includes('system:flow');
  if (row.initiator !== ctx.actor?.name && !isAdmin) throw fail(403, 'FORBIDDEN', '只有发起人或审批流管理员可以撤回');
  const reason = text(payload?.reason);
  if (reason.length < 2) throw fail(400, 'APPROVAL_NOTE_REQUIRED', '撤回必须填写原因');
  const requestId = text(payload?.idempotencyKey);
  const stamp = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `UPDATE approvalInstances SET status = 'withdrawn', currentStepKey = NULL, finishedAt = ?, finishedBy = ?,
         withdrawnAt = ?, withdrawReason = ?, version = version + 1 WHERE id = ?`
    ).run(stamp, ctx.actor?.name || '', stamp, reason, row.id);
    db.prepare(
      "UPDATE approvalNodes SET status = 'cancelled', note = '流程终止', updatedAt = ? WHERE instanceId = ? AND status = 'pending'"
    ).run(stamp, row.id);
    insertAction({
      instanceId: row.id,
      action: 'withdraw',
      actor: ctx.actor?.name || '',
      actorType: 'user',
      note: reason,
      payload: {},
      requestId,
      ip: ctx.ip || '',
      createdAt: stamp
    });
    auditWrite({
      actor: ctx.actor?.name || '',
      actorId: ctx.actor?.id ?? null,
      actorType: 'user',
      action: 'approval.withdraw',
      entityType: 'approval',
      entityId: row.id,
      target: row.title,
      detail: reason,
      requestId: ctx.requestId || '',
      ip: ctx.ip || '',
      createdAt: stamp
    });
    emitActivity({
      scopeType: row.bizType,
      scopeId: String(row.bizId),
      projectId: row.projectId,
      type: 'approval.withdrawn',
      actor: ctx.actor?.name || '',
      actorType: 'user',
      payload: { instanceId: row.id, flowKey: row.flowKey, reason },
      createdAt: stamp
    });
    const adapter = adapterOf(row.bizType);
    let biz = null;
    try {
      biz = adapter ? adapter.load(row.bizId) : null;
    } catch {
      biz = null;
    }
    if (adapter && biz) adapter.onWithdrawn(row, biz, reason);
    notifyApproval({
      recipients: [row.initiator, ...reviewerNamesOf(row.id)],
      kind: 'approval_withdrawn',
      title: `审批已撤回：${row.title}`,
      body: `${ctx.actor?.name || ''} 撤回了审批：${reason}`,
      link: biz && adapter ? adapter.link(row, biz) : '',
      actor: ctx.actor?.name || ''
    });
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }
  return { instance: instanceView(db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(row.id)), nodes: nodesOf(row.id) };
}

/** 取消（A16）：仅 system:flow 或系统适配器 */
export function cancel(instanceId, payload = {}, ctx = {}) {
  const row = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(Number(instanceId));
  if (!row) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在');
  const isAdmin = (ctx.actor?.permissions || []).includes('system:flow');
  if (!isAdmin && ctx.actorType !== 'system') throw fail(403, 'FORBIDDEN', '只有审批流管理员可以取消');
  if (row.status !== 'running') throw fail(409, 'APPROVAL_STATE_INVALID', '该审批已结束');
  const reason = text(payload?.reason) || '业务单据已作废';
  const stamp = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `UPDATE approvalInstances SET status = 'cancelled', currentStepKey = NULL, finishedAt = ?, cancelledAt = ?,
         cancelReason = ?, version = version + 1 WHERE id = ?`
    ).run(stamp, stamp, reason, row.id);
    db.prepare(
      "UPDATE approvalNodes SET status = 'cancelled', note = '流程终止', updatedAt = ? WHERE instanceId = ? AND status = 'pending'"
    ).run(stamp, row.id);
    insertAction({
      instanceId: row.id,
      action: 'cancel',
      actor: ctx.actor?.name || 'system',
      actorType: isAdmin ? 'user' : 'system',
      note: reason,
      payload: {},
      requestId: text(payload?.idempotencyKey),
      ip: ctx.ip || '',
      createdAt: stamp
    });
    auditWrite({
      actor: ctx.actor?.name || 'system',
      actorType: isAdmin ? 'user' : 'system',
      action: 'approval.cancel',
      entityType: 'approval',
      entityId: row.id,
      target: row.title,
      detail: reason,
      requestId: ctx.requestId || '',
      ip: ctx.ip || '',
      createdAt: stamp
    });
    emitActivity({
      scopeType: row.bizType,
      scopeId: String(row.bizId),
      projectId: row.projectId,
      type: 'approval.cancelled',
      actor: ctx.actor?.name || 'system',
      actorType: isAdmin ? 'user' : 'system',
      payload: { instanceId: row.id, flowKey: row.flowKey, reason },
      createdAt: stamp
    });
    const adapter = adapterOf(row.bizType);
    let biz = null;
    try {
      biz = adapter ? adapter.load(row.bizId) : null;
    } catch {
      biz = null;
    }
    if (adapter && biz) adapter.onCancelled(row, biz, reason);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }
  return { instance: instanceView(db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(row.id)), nodes: nodesOf(row.id) };
}

/** 人工催办（A14）：30 分钟频控，写动作流水 */
export function remind(instanceId, payload = {}, ctx = {}) {
  const row = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(Number(instanceId));
  if (!row) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在');
  if (!canViewInstance(ctx.actor, row)) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在或不可见');
  if (row.status !== 'running') throw fail(409, 'APPROVAL_STATE_INVALID', '该审批已结束，无需催办');
  const node = currentNodeOf(row.id);
  if (!node) throw fail(409, 'APPROVAL_STATE_INVALID', '当前没有待处理节点');
  const isReviewer = parse(node.reviewers, []).includes(ctx.actor?.name);
  const isInitiator = row.initiator === ctx.actor?.name;
  const isAdmin = (ctx.actor?.permissions || []).includes('system:flow');
  const isManager = isDepartmentManagerOf(ctx.actor, row.departmentId);
  if (!isReviewer && !isInitiator && !isAdmin && !isManager) {
    throw fail(403, 'FORBIDDEN', '只有发起人、当前评审人、部门负责人或审批流管理员可以催办');
  }
  const throttleKey = `approval:${node.id}`;
  const recent = db.prepare('SELECT createdAt FROM reminderThrottle WHERE scopeKey = ?').get(throttleKey);
  const now = Date.now();
  if (recent && now - Date.parse(recent.createdAt) < REMIND_WINDOW_MS) {
    const nextAllowedAt = new Date(Date.parse(recent.createdAt) + REMIND_WINDOW_MS).toISOString();
    throw fail(429, 'REMIND_TOO_FREQUENT', '同一节点 30 分钟内只能催办一次', { nextAllowedAt });
  }
  const reviewers = parse(node.reviewers, []);
  const note = text(payload?.note).slice(0, 200);
  const results = dispatchNotification({
    recipients: reviewers,
    channels: Array.isArray(payload?.channels) && payload.channels.length ? payload.channels : ['inbox'],
    kind: 'approval_remind',
    title: `催办：${row.title}`,
    body: `${ctx.actor?.name || ''} 提醒你处理「${node.label}」节点${note ? `：${note}` : ''}`,
    sender: ctx.actor?.name || '',
    link: ''
  });
  const summary = channelSummary(results);
  const stamp = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `INSERT INTO reminderThrottle (scopeKey, createdAt) VALUES (?, ?)
       ON CONFLICT(scopeKey) DO UPDATE SET createdAt = excluded.createdAt`
    ).run(throttleKey, stamp);
    db.prepare('UPDATE approvalNodes SET remindedAt = ?, updatedAt = ? WHERE id = ?').run(stamp, stamp, node.id);
    insertAction({
      instanceId: row.id,
      nodeId: node.id,
      action: 'remind',
      actor: ctx.actor?.name || '',
      actorType: 'user',
      note,
      payload: { reviewers, channels: results.map((item) => item.key) },
      requestId: text(payload?.idempotencyKey),
      ip: ctx.ip || '',
      createdAt: stamp
    });
    auditWrite({
      actor: ctx.actor?.name || '',
      actorType: 'user',
      action: 'approval.remind',
      entityType: 'approval',
      entityId: row.id,
      target: row.title,
      detail: `提醒 ${reviewers.join('、')}`,
      requestId: ctx.requestId || '',
      ip: ctx.ip || '',
      createdAt: stamp
    });
    emitActivity({
      scopeType: row.bizType,
      scopeId: String(row.bizId),
      projectId: row.projectId,
      type: 'approval.reminded',
      actor: ctx.actor?.name || '',
      actorType: 'user',
      payload: { instanceId: row.id, nodeId: node.id, channels: results.map((item) => item.key) },
      createdAt: stamp
    });
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }
  return {
    reviewers,
    channels: results,
    notified: summary.delivered,
    pendingChannels: summary.pendingChannels,
    nextAllowedAt: new Date(now + REMIND_WINDOW_MS).toISOString()
  };
}

/** 转办（A15）：同一节点只能转办一次 */
export function transfer(instanceId, payload = {}, ctx = {}) {
  const row = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(Number(instanceId));
  if (!row) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在');
  if (!canViewInstance(ctx.actor, row)) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在或不可见');
  if (row.status !== 'running') throw fail(409, 'APPROVAL_STATE_INVALID', '该审批已结束');
  const nodeId = Number(payload?.nodeId) || currentNodeOf(row.id)?.id;
  const node = db.prepare('SELECT * FROM approvalNodes WHERE id = ? AND instanceId = ?').get(nodeId, row.id);
  if (!node) throw fail(404, 'APPROVAL_NOT_FOUND', '审批节点不存在');
  const current = currentNodeOf(row.id);
  if (!current || current.id !== node.id) throw fail(409, 'APPROVAL_NODE_NOT_ACTIVE', '不是当前审批节点');
  const reviewers = parse(node.reviewers, []);
  const identity = reviewerIdentity(row, node, ctx.actor?.name);
  if (!identity) throw fail(403, 'APPROVAL_NOT_CANDIDATE', '你不是该节点的评审人');
  const already = db.prepare("SELECT id FROM approvalActions WHERE nodeId = ? AND action = 'transfer'").get(node.id);
  if (already) throw fail(409, 'APPROVAL_TRANSFER_LIMIT', '同一节点只能转办一次');
  const to = text(payload?.to);
  const target = findActiveMember(to);
  if (!target) throw fail(400, 'APPROVAL_NO_CANDIDATE', `「${to || '空'}」不是有效账号`);
  const flow = loadFlowRow(row.flowKey) || { allowSelfApprove: 0 };
  if (to === row.initiator && Number(flow.allowSelfApprove) !== 1) {
    throw fail(403, 'APPROVAL_SELF_FORBIDDEN', '不能转办给发起人');
  }
  const step = stepOf(row, node.stepKey) || {};
  if (step.requiredPermission) {
    const account = activeAccounts().find((item) => item.name === to);
    if (!account || !account.permissions.includes(step.requiredPermission)) {
      throw fail(400, 'APPROVAL_NO_CANDIDATE', `「${to}」不具备「${step.requiredPermission}」权限`);
    }
  }
  const reason = text(payload?.reason);
  if (reason.length < 2) throw fail(400, 'APPROVAL_NOTE_REQUIRED', '转办必须填写原因');
  const delegatedFrom = parse(node.delegatedFrom, {});
  delegatedFrom[to] = ctx.actor?.name || '';
  const stamp = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE approvalNodes SET reviewers = ?, delegatedFrom = ?, updatedAt = ? WHERE id = ? AND status = ?').run(
      JSON.stringify([to]),
      JSON.stringify(delegatedFrom),
      stamp,
      node.id,
      'pending'
    );
    db.prepare('DELETE FROM approvalNodeReviewers WHERE nodeId = ?').run(node.id);
    // D7：转办来源标记为 transferred，区别于代理产生的 delegated
    db.prepare(
      "INSERT OR IGNORE INTO approvalNodeReviewers (nodeId, userName, source, delegatedFrom) VALUES (?, ?, 'transferred', ?)"
    ).run(node.id, to, ctx.actor?.name || '');
    insertAction({
      instanceId: row.id,
      nodeId: node.id,
      action: 'transfer',
      actor: ctx.actor?.name || '',
      actorType: 'user',
      note: reason,
      payload: { from: ctx.actor?.name || '', to },
      requestId: text(payload?.idempotencyKey),
      ip: ctx.ip || '',
      createdAt: stamp
    });
    auditWrite({
      actor: ctx.actor?.name || '',
      actorType: 'user',
      action: 'approval.transfer',
      entityType: 'approval',
      entityId: row.id,
      target: row.title,
      detail: `${ctx.actor?.name || ''} → ${to}：${reason}`,
      requestId: ctx.requestId || '',
      ip: ctx.ip || '',
      createdAt: stamp
    });
    emitActivity({
      scopeType: row.bizType,
      scopeId: String(row.bizId),
      projectId: row.projectId,
      type: 'approval.transferred',
      actor: ctx.actor?.name || '',
      actorType: 'user',
      payload: { instanceId: row.id, nodeId: node.id, from: ctx.actor?.name || '', to, reason },
      createdAt: stamp
    });
    notifyApproval({
      recipients: [to],
      kind: 'approval_todo',
      title: `待审批（转办）：${row.title}`,
      body: `${ctx.actor?.name || ''} 将「${node.label}」节点转办给你：${reason}`,
      link: '',
      actor: ctx.actor?.name || ''
    });
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }
  return { instance: instanceView(db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(row.id)), nodes: nodesOf(row.id) };
}

/* ------------------------------------------------------------------ */
/* 查询                                                                */
/* ------------------------------------------------------------------ */

function capabilityOf(actor, row, nodes) {
  const current = currentNodeOf(row.id);
  // 代理期内被委托人同样具备评审能力（I10）
  const identity = current ? reviewerIdentity(row, current, actor?.name) : null;
  const isReviewer = Boolean(identity);
  const isInitiator = row.initiator === actor?.name;
  const isAdmin = (actor?.permissions || []).includes('system:flow');
  const step = current ? stepOf(row, current.stepKey) || {} : {};
  const running = row.status === 'running';
  return {
    approve: running && isReviewer,
    reject: running && isReviewer,
    skip: running && isReviewer && Boolean(step.skippable),
    withdraw: running && (isInitiator || isAdmin),
    remind: running && (isReviewer || isInitiator || isAdmin || isDepartmentManagerOf(actor, row.departmentId)),
    transfer: running && isReviewer,
    cancel: running && isAdmin
  };
}

export function getInstance(instanceId, actor) {
  const row = assertInstanceVisible(instanceId, actor);
  const nodes = nodesOf(row.id);
  const actions = actionsOf(row.id);
  const sensitive = canSeeSensitiveDetail(actor, row);
  return {
    instance: sensitive ? instanceView(row) : redactInstanceView(instanceView(row)),
    nodes: sensitive ? nodes : redactNodes(nodes),
    actions: sensitive ? actions : redactActions(actions),
    capabilities: capabilityOf(actor, row, nodes),
    detailRedacted: !sensitive
  };
}

export function getInstanceEvents(instanceId, actor) {
  const row = assertInstanceVisible(instanceId, actor);
  const sensitive = canSeeSensitiveDetail(actor, row);
  return {
    actions: sensitive ? actionsOf(row.id) : redactActions(actionsOf(row.id)),
    detailRedacted: !sensitive,
    events: db
      .prepare('SELECT * FROM activityEvents WHERE scopeType = ? AND scopeId = ? ORDER BY createdAt DESC, id DESC LIMIT 200')
      .all(row.bizType, String(row.bizId))
      .map((event) => {
        const payload = parse(event.payload, {});
        return { ...event, payload: sensitive ? payload : redactEventPayload(payload) };
      })
  };
}

function scopeClause(actor) {
  if ((actor?.permissions || []).includes('system:flow')) return { sql: '1 = 1', args: [] };
  const managed = db
    .prepare('SELECT d.id FROM departments d JOIN systemUsers u ON u.id = d.managerId WHERE u.name = ?')
    .all(actor?.name || '')
    .map((row) => row.id);
  const clauses = [
    'i.initiator = ?',
    'EXISTS (SELECT 1 FROM approvalNodeReviewers r JOIN approvalNodes n ON n.id = r.nodeId WHERE n.instanceId = i.id AND r.userName = ?)',
    // 代理期内被委托人可见委托人参与过的实例（I10）
    `EXISTS (SELECT 1 FROM approvalNodeReviewers r2 JOIN approvalNodes n2 ON n2.id = r2.nodeId
             JOIN approvalDelegations d ON d.delegator = r2.userName AND d.active = 1
               AND d.startAt <= ? AND d.endAt >= ? AND d.delegate = ?
               AND (d.flowKey IS NULL OR d.flowKey = '' OR d.flowKey = i.flowKey)
             WHERE n2.instanceId = i.id)`
  ];
  const nowStamp = nowIso();
  const args = [actor?.name || '', actor?.name || '', nowStamp, nowStamp, actor?.name || ''];
  if (managed.length) {
    clauses.push(`i.departmentId IN (${managed.map(() => '?').join(',')})`);
    args.push(...managed);
  }
  return { sql: `(${clauses.join(' OR ')})`, args };
}

export function listInstances(query = {}, actor = {}) {
  const statuses = String(query.status || 'running')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const where = [];
  const args = [];
  if (statuses.length && !statuses.includes('all')) {
    where.push(`i.status IN (${statuses.map(() => '?').join(',')})`);
    args.push(...statuses);
  }
  if (query.flowKey) {
    where.push('i.flowKey = ?');
    args.push(text(query.flowKey));
  }
  if (query.bizType) {
    where.push('i.bizType = ?');
    args.push(text(query.bizType));
  }
  if (query.projectId) {
    where.push('i.projectId = ?');
    args.push(Number(query.projectId));
  }
  if (query.departmentId) {
    where.push('i.departmentId = ?');
    args.push(Number(query.departmentId));
  }
  if (query.mine === 'initiator') {
    where.push('i.initiator = ?');
    args.push(actor?.name || '');
  }
  if (query.mine === 'reviewer') {
    where.push(
      'EXISTS (SELECT 1 FROM approvalNodeReviewers r JOIN approvalNodes n ON n.id = r.nodeId WHERE n.instanceId = i.id AND r.userName = ?)'
    );
    args.push(actor?.name || '');
  }
  if (query.keyword) {
    where.push('(i.title LIKE ? OR i.bizCode LIKE ?)');
    args.push(`%${text(query.keyword)}%`, `%${text(query.keyword)}%`);
  }
  const scope = scopeClause(actor);
  where.push(scope.sql);
  args.push(...scope.args);
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS c FROM approvalInstances i ${clause}`).get(...args).c;
  const rows = db
    .prepare(`SELECT i.* FROM approvalInstances i ${clause} ORDER BY i.createdAt DESC, i.id DESC LIMIT ? OFFSET ?`)
    .all(...args, pageSize, (page - 1) * pageSize);
  const items = rows.map((row) => {
    const current = currentNodeOf(row.id);
    const waitingHours = current?.dueAt
      ? Math.max(0, Math.round(((Date.now() - Date.parse(row.startedAt || row.createdAt)) / 3600000) * 10) / 10)
      : null;
    return {
      ...instanceView(row),
      flowLabel: flowLabelOf(row.flowKey),
      currentNode: current
        ? { stepKey: current.stepKey, label: current.label, sequence: current.sequence }
        : null,
      waitingHours,
      actions: capabilityOf(actor, row, [])
    };
  });
  return { items, total, page, pageSize };
}

export function inbox(actor, query = {}) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
  const stamp = nowIso();
  const where = [
    "i.status = 'running'",
    "n.status = 'pending'",
    "n.nodeType = 'approval'",
    'n.stepKey = i.currentStepKey',
    // 直接评审人或代理期内的被委托人（I10）；已转办的历史行不计入待办
    `(r.userName = ? OR EXISTS (
        SELECT 1 FROM approvalDelegations d
        WHERE d.active = 1 AND d.startAt <= ? AND d.endAt >= ? AND d.delegate = ?
          AND d.delegator = r.userName AND (d.flowKey IS NULL OR d.flowKey = '' OR d.flowKey = i.flowKey)
      ))`
    // 转办后旧评审人行已删除，transferred 行就是当前待办，不能再排除（D7）
  ];
  const args = [actor?.name || '', stamp, stamp, actor?.name || ''];
  if (query.flowKey) {
    where.push('i.flowKey = ?');
    args.push(text(query.flowKey));
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const base = `FROM approvalNodeReviewers r
    JOIN approvalNodes n ON n.id = r.nodeId
    JOIN approvalInstances i ON i.id = n.instanceId`;
  const total = db.prepare(`SELECT COUNT(*) AS c ${base} ${clause}`).get(...args).c;
  const rows = db
    .prepare(`SELECT i.*, n.id AS nodeId, n.label AS nodeLabel, n.stepKey AS nodeStep, n.sequence AS nodeSeq, n.dueAt AS nodeDueAt, r.userName AS reviewerName ${base} ${clause} ORDER BY i.createdAt DESC, i.id DESC LIMIT ? OFFSET ?`)
    .all(...args, pageSize, (page - 1) * pageSize);
  return {
    items: rows.map((row) => ({
      ...instanceView(row),
      // D6：收件箱条目显式返回 instanceId（契约 A8），兼容旧字段 id
      instanceId: row.id,
      flowLabel: flowLabelOf(row.flowKey),
      currentNode: { stepKey: row.nodeStep, label: row.nodeLabel, sequence: row.nodeSeq },
      dueAt: row.nodeDueAt || null,
      overdue: Boolean(row.nodeDueAt && Date.parse(row.nodeDueAt) < Date.now()),
      delegated: row.reviewerName !== actor?.name,
      delegatedFrom: row.reviewerName !== actor?.name ? row.reviewerName : '',
      waitingHours: Math.max(
        0,
        Math.round(((Date.now() - Date.parse(row.startedAt || row.createdAt)) / 3600000) * 10) / 10
      ),
      actions: {
        approve: true,
        reject: true,
        skip: Boolean(stepOf(row, row.nodeStep)?.skippable),
        remind: true,
        transfer: true,
        withdraw: row.initiator === actor?.name
      }
    })),
    total,
    page,
    pageSize
  };
}

export function byBusiness(bizType, bizId, actor, query = {}) {
  const rows = db
    .prepare('SELECT * FROM approvalInstances WHERE bizType = ? AND bizId = ? ORDER BY createdAt DESC, id DESC')
    .all(text(bizType), Number(bizId));
  const visible = rows.filter((row) => canViewInstance(actor, row));
  if (!visible.length) throw fail(404, 'APPROVAL_NOT_FOUND', '审批实例不存在或不可见');
  const runningRow = visible.find((row) => row.status === 'running');
  return {
    items: visible.map((row) => ({ ...instanceView(row), flowLabel: flowLabelOf(row.flowKey) })),
    running: runningRow ? instanceView(runningRow) : null
  };
}

/* ------------------------------------------------------------------ */
/* 代理                                                                */
/* ------------------------------------------------------------------ */

export function listDelegations(actor) {
  const isAdmin = (actor?.permissions || []).includes('system:flow');
  const rows = isAdmin
    ? db.prepare('SELECT * FROM approvalDelegations ORDER BY id DESC').all()
    : db.prepare('SELECT * FROM approvalDelegations WHERE delegator = ? ORDER BY id DESC').all(actor?.name || '');
  return { items: rows.map(delegationView) };
}

function delegationView(row) {
  return {
    id: row.id,
    delegator: row.delegator,
    delegate: row.delegate,
    flowKey: row.flowKey || null,
    startAt: row.startAt,
    endAt: row.endAt,
    reason: row.reason,
    active: Number(row.active) === 1,
    createdBy: row.createdBy,
    createdAt: row.createdAt
  };
}

export function createDelegation(payload = {}, ctx = {}) {
  const delegate = text(payload?.delegate);
  const delegator = ctx.actor?.name || '';
  if (!delegate) throw fail(400, 'VALIDATION_ERROR', '请选择代理人');
  if (delegate === delegator) throw fail(400, 'VALIDATION_ERROR', '不能代理给自己');
  const target = findActiveMember(delegate);
  if (!target) throw fail(400, 'APPROVAL_NO_CANDIDATE', `「${delegate}」不是有效账号`);
  const startAt = text(payload?.startAt) || nowIso();
  const endAt = text(payload?.endAt) || new Date(Date.parse(startAt) + 7 * DAY_MS).toISOString();
  if (Number.isNaN(Date.parse(startAt)) || Number.isNaN(Date.parse(endAt))) {
    throw fail(400, 'VALIDATION_ERROR', '代理时间格式不正确');
  }
  if (Date.parse(endAt) <= Date.parse(startAt)) throw fail(400, 'VALIDATION_ERROR', '代理结束时间必须晚于开始时间');
  const reason = text(payload?.reason);
  if (reason.length < 2) throw fail(400, 'VALIDATION_ERROR', '请填写代理原因');
  const flowKey = text(payload?.flowKey) || null;
  const overlap = db
    .prepare(
      `SELECT id FROM approvalDelegations WHERE delegator = ? AND active = 1
         AND COALESCE(flowKey, '') = COALESCE(?, '') AND startAt < ? AND endAt > ?`
    )
    .get(delegator, flowKey, endAt, startAt);
  if (overlap) throw fail(409, 'CONFLICT', '同一流程在该时间段已有代理');
  const stamp = nowIso();
  const result = db
    .prepare(
      `INSERT INTO approvalDelegations (delegator, delegate, flowKey, startAt, endAt, reason, active, createdBy, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    )
    .run(delegator, delegate, flowKey, startAt, endAt, reason, delegator, stamp, stamp);
  auditWrite({
    actor: delegator,
    actorType: 'user',
    action: 'approval.create_delegation',
    entityType: 'approval',
    entityId: Number(result.lastInsertRowid),
    target: delegator,
    detail: `${delegator} → ${delegate}：${reason}`,
    requestId: ctx.requestId || '',
    ip: ctx.ip || '',
    createdAt: stamp
  });
  emitActivity({
    scopeType: 'system',
    scopeId: `delegation:${delegator}`,
    type: 'approval.delegation.created',
    actor: delegator,
    actorType: 'user',
    payload: { delegate, flowKey, startAt, endAt },
    createdAt: stamp
  });
  return { delegation: delegationView(db.prepare('SELECT * FROM approvalDelegations WHERE id = ?').get(result.lastInsertRowid)) };
}

export function removeDelegation(id, ctx = {}) {
  const row = db.prepare('SELECT * FROM approvalDelegations WHERE id = ?').get(Number(id));
  if (!row) throw fail(404, 'NOT_FOUND', '代理设置不存在');
  const isAdmin = (ctx.actor?.permissions || []).includes('system:flow');
  if (row.delegator !== ctx.actor?.name && !isAdmin) throw fail(403, 'FORBIDDEN', '只能取消自己的代理');
  db.prepare('UPDATE approvalDelegations SET active = 0, updatedAt = ? WHERE id = ?').run(nowIso(), row.id);
  auditWrite({
    actor: ctx.actor?.name || '',
    actorType: 'user',
    action: 'approval.remove_delegation',
    entityType: 'approval',
    entityId: row.id,
    target: row.delegator,
    detail: `取消代理 ${row.delegator} → ${row.delegate}`,
    requestId: ctx.requestId || '',
    ip: ctx.ip || '',
    createdAt: nowIso()
  });
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 超时提醒与升级                                                      */
/* ------------------------------------------------------------------ */

export function scanApprovalTimeouts(now = new Date()) {
  const stamp = now.toISOString();
  const nodes = db
    .prepare(
      `SELECT n.*, i.title, i.flowKey, i.bizType, i.bizId, i.projectId, i.initiator, i.snapshot
       FROM approvalNodes n JOIN approvalInstances i ON i.id = n.instanceId
       WHERE i.status = 'running' AND n.status = 'pending' AND n.nodeType = 'approval'
         AND n.dueAt IS NOT NULL AND n.dueAt <= ? AND n.stepKey = i.currentStepKey
       ORDER BY n.dueAt`
    )
    .all(stamp);
  let reminded = 0;
  let escalated = 0;
  for (const node of nodes) {
    const snapshot = parse(node.snapshot, {});
    const step = (snapshot.steps || []).find((item) => item.stepKey === node.stepKey) || {};
    const maxRemind = Number(step.maxRemind) || 0;
    const interval = Number(step.remindIntervalHours) || 24;
    const reviewers = parse(node.reviewers, []);
    const remindCount = Number(node.remindCount) || 0;
    if (remindCount < maxRemind) {
      const nextDue = new Date(Date.now() + interval * 3600 * 1000).toISOString();
      const stampNow = nowIso();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          'UPDATE approvalNodes SET remindCount = remindCount + 1, remindedAt = ?, dueAt = ?, updatedAt = ? WHERE id = ?'
        ).run(stampNow, nextDue, stampNow, node.id);
        insertAction({
          instanceId: node.instanceId,
          nodeId: node.id,
          action: 'remind',
          actor: 'system',
          actorType: 'system',
          note: '超时自动提醒',
          payload: { reviewers, auto: true },
          createdAt: stampNow
        });
        emitActivity({
          scopeType: node.bizType,
          scopeId: String(node.bizId),
          projectId: node.projectId,
          type: 'approval.reminded',
          actor: 'system',
          actorType: 'system',
          payload: { instanceId: node.instanceId, nodeId: node.id, actorType: 'system' },
          createdAt: stampNow
        });
        db.exec('COMMIT');
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* 保留原始错误 */
        }
        throw error;
      }
      notifyApproval({
        recipients: reviewers,
        kind: 'approval_overdue',
        title: `审批超时：${node.title}`,
        body: `「${node.label}」节点已超时，请尽快处理。`,
        link: '',
        actor: 'system'
      });
      reminded += 1;
      continue;
    }
    if (!node.escalatedAt) {
      const stampNow = nowIso();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE approvalNodes SET escalatedAt = ?, updatedAt = ? WHERE id = ?').run(stampNow, stampNow, node.id);
        insertAction({
          instanceId: node.instanceId,
          nodeId: node.id,
          action: 'escalate',
          actor: 'system',
          actorType: 'system',
          note: '达到提醒上限，升级部门负责人',
          payload: { reviewers },
          createdAt: stampNow
        });
        emitActivity({
          scopeType: node.bizType,
          scopeId: String(node.bizId),
          projectId: node.projectId,
          type: 'approval.escalated',
          actor: 'system',
          actorType: 'system',
          payload: { instanceId: node.instanceId, nodeId: node.id, remindCount },
          createdAt: stampNow
        });
        db.exec('COMMIT');
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* 保留原始错误 */
        }
        throw error;
      }
      const instance = db.prepare('SELECT departmentId FROM approvalInstances WHERE id = ?').get(node.instanceId);
      const manager = departmentManagerName(instance?.departmentId);
      notifyApproval({
        recipients: [manager, node.initiator].filter(Boolean),
        kind: 'approval_escalated',
        title: `审批升级：${node.title}`,
        body: `「${node.label}」节点提醒 ${remindCount} 次仍未处理，请协调。`,
        link: '',
        actor: 'system'
      });
      escalated += 1;
    }
  }
  return { scanned: nodes.length, reminded, escalated };
}

let timeoutTimer = null;
export function startApprovalScheduler() {
  const interval = Number(process.env.PMS_APPROVAL_SCAN_MS) || 600000;
  const run = () => {
    try {
      scanApprovalTimeouts();
    } catch (error) {
      console.warn('[approval] 超时扫描失败：', error?.message || error);
    }
  };
  run();
  timeoutTimer = setInterval(run, interval);
  timeoutTimer.unref?.();
  return timeoutTimer;
}
