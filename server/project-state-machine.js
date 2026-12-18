import { db } from './db.js';
import { PROJECT_STATUS, isProjectClosed, leafTasks } from './domain.js';
import { toDateStr } from './date.js';
import { httpError, parseDateInput, text } from './validate.js';
import { can } from './rbac.js';
import { dataScopeOf, isProjectOwner } from './data-scope.js';
import { contextOf, auditWrite, emitActivity } from './audit-write.js';
import { createInstance, loadFlowSteps, assertInitiationApproved } from './approval-service.js';
import {
  activeStartupRound,
  deriveProjectSubState,
  initiateProjectStartup,
  launchCheck
} from './project-lifecycle.js';
import { deriveMilestones } from './milestone-service.js';

/**
 * P2a/P2b 项目状态机（契约 §3）：
 * 8 个动作统一收口到 POST /api/projects/:id/transition。
 * - direct：start / pause / resume，事务内校验 → 写状态 → 审计/事件；
 * - approval：complete / abort / restart 走 projectClose；change_* 走 projectChange；
 * - 页面只渲染服务端下发的 actions/capabilities，不复刻规则；
 * - P2b：首次启动时按一级任务派生里程碑。
 */

export const PROJECT_ACTIONS = [
  'start',
  'pause',
  'resume',
  'complete',
  'abort',
  'restart',
  'change_period',
  'change_structure'
];

export const PROJECT_ACTION_META = {
  start: {
    label: '发起启动确认',
    targetStatus: 'in_progress',
    mode: 'direct',
    requiredPermissions: ['project:settings'],
    confirm: { title: '发起启动确认', body: '发起后项目进入「进行中 · 启动确认中」，全部任务责任人确认后转为「进行中」。', danger: false }
  },
  pause: {
    label: '暂停项目',
    targetStatus: 'on_hold',
    mode: 'direct',
    requiredPermissions: ['project:settings'],
    reason: { min: 5, max: 200, label: '暂停原因' },
    confirm: { title: '暂停项目', body: '暂停后任务仍可更新，但不再计入部门按期率，逾期提醒静音。', danger: false }
  },
  resume: {
    label: '恢复项目',
    targetStatus: 'in_progress',
    mode: 'direct',
    requiredPermissions: ['project:settings'],
    confirm: { title: '恢复项目', body: '恢复后重新计算健康度与逾期提醒，项目回到「进行中」。', danger: false }
  },
  complete: {
    label: '申请结项',
    targetStatus: 'completed',
    mode: 'approval',
    flowKey: 'projectClose',
    requiredPermissions: ['project:settings'],
    confirm: { title: '申请结项', body: '结项检查通过后提交审批，审批通过才写入「已完成」。', danger: false }
  },
  abort: {
    label: '中止项目',
    targetStatus: 'aborted',
    mode: 'approval',
    flowKey: 'projectClose',
    requiredPermissions: ['project:settings'],
    reason: { min: 5, max: 300, label: '中止原因' },
    confirm: { title: '中止项目', body: '中止审批通过后取消在途启动确认与待验收申请，Issue 与需求状态保持不变。', danger: true }
  },
  restart: {
    label: '重启项目',
    targetStatus: 'planning',
    mode: 'approval',
    flowKey: 'projectClose',
    requiredPermissions: ['project:settings'],
    reason: { min: 5, max: 300, label: '重启原因' },
    confirm: { title: '重启项目', body: '重启审批通过后回到「规划中」，解除基线锁，保留任务与周期。', danger: false }
  },
  change_period: {
    label: '调整项目周期',
    targetStatus: null,
    mode: 'approval',
    flowKey: 'projectChange',
    // S3.7：状态机里的 change_* 与项目设置同权（真实负责人或 project:settings）；
    // 单独的变更申请入口 /api/projects/:id/changes 才保留 project:change。
    requiredPermissions: ['project:settings'],
    confirm: { title: '申请调整周期', body: '已锁定项目调整周期需要走项目变更审批。', danger: false }
  },
  change_structure: {
    label: '调整任务分解',
    targetStatus: null,
    mode: 'approval',
    flowKey: 'projectChange',
    requiredPermissions: ['project:settings'],
    confirm: { title: '申请调整任务分解', body: '已锁定项目调整任务结构需要走项目变更审批。', danger: false }
  }
};

const CHANGE_ACTIONS = new Set(['change_period', 'change_structure']);
const APPROVAL_ACTIONS = new Set(['complete', 'abort', 'restart']);

function fail(status, code, message, details) {
  return httpError(status, message, { code, ...(details ? { details } : {}) });
}

export function projectVersionOf(project) {
  return Number(project?.version) || 1;
}

export function projectStateOf(project) {
  const state = deriveProjectSubState(project);
  return {
    status: project.status,
    statusLabel: PROJECT_STATUS[project.status]?.label || project.status,
    subState: state.subState ?? null,
    subStateLabel: state.subStateLabel || '',
    subStateTone: state.subStateTone || 'neutral',
    changeReviewing: Boolean(state.changeReviewing)
  };
}

/** 同一项目在途的项目变更（旧链路）与结项审批（统一引擎） */
export function runningApprovalsOf(projectId) {
  const id = Number(projectId);
  const change =
    db
      .prepare("SELECT id, code, status FROM projectChanges WHERE projectId = ? AND status = 'reviewing' ORDER BY id DESC LIMIT 1")
      .get(id) || null;
  const close =
    db
      .prepare(
        `SELECT id, flowKey, status, currentStepKey FROM approvalInstances
         WHERE projectId = ? AND flowKey = 'projectClose' AND status = 'running' ORDER BY id DESC LIMIT 1`
      )
      .get(id) || null;
  return { change, close, any: Boolean(change || close) };
}

/** P2e：批量在途审批，返回 Map<projectId, {change,close,any,changeNodeRole}>；prefetched 由摘要装配一次预取 */
export function runningApprovalsBatch(projectIds, prefetched = null) {
  const list = Array.from(
    new Set((projectIds || []).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))
  );
  const result = new Map(list.map((id) => [id, { change: null, close: null, any: false, changeNodeRole: null }]));
  if (!list.length) return result;
  const placeholders = list.map(() => '?').join(',');
  const changes = prefetched
    ? prefetched.changes || []
    : db
        .prepare(
          `SELECT id, code, status, projectId FROM projectChanges
           WHERE projectId IN (${placeholders}) AND status = 'reviewing' ORDER BY id`
        )
        .all(...list);
  const closers = prefetched
    ? prefetched.closers || []
    : db
        .prepare(
          `SELECT id, flowKey, status, currentStepKey, projectId FROM approvalInstances
           WHERE projectId IN (${placeholders}) AND flowKey = 'projectClose' AND status = 'running' ORDER BY id`
        )
        .all(...list);
  const changeIds = changes.map((row) => Number(row.id));
  const nodeRoles = new Map();
  const nodes = prefetched
    ? prefetched.nodes || []
    : changeIds.length
      ? db
          .prepare(
            `SELECT changeId, roleKey FROM projectChangeNodes
             WHERE changeId IN (${changeIds.map(() => '?').join(',')}) AND decision = 'pending'
             ORDER BY changeId, sequence, id`
          )
          .all(...changeIds)
      : [];
  for (const node of nodes) {
    if (!nodeRoles.has(Number(node.changeId))) nodeRoles.set(Number(node.changeId), node.roleKey);
  }
  for (const row of changes) {
    const entry = result.get(Number(row.projectId));
    if (entry && !entry.change) entry.change = { id: row.id, code: row.code, status: row.status };
  }
  for (const row of closers) {
    const entry = result.get(Number(row.projectId));
    if (entry && !entry.close) {
      entry.close = { id: row.id, flowKey: row.flowKey, status: row.status, currentStepKey: row.currentStepKey };
    }
  }
  for (const entry of result.values()) {
    entry.any = Boolean(entry.change || entry.close);
    entry.changeNodeRole = entry.change ? nodeRoles.get(Number(entry.change.id)) || null : null;
  }
  return result;
}

export function pendingAcceptanceCount(projectId) {  return Number(
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM taskAcceptances a
         JOIN tasks t ON t.id = a.taskId WHERE t.projectId = ? AND a.result = 'pending'`
      )
      .get(Number(projectId)).count || 0
  );
}

export function blockingIssueCount(projectId) {
  return Number(
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM issues
         WHERE projectId = ? AND status IN ('open', 'in_progress', 'reopened') AND type = 'blocker'`
      )
      .get(Number(projectId)).count || 0
  );
}

/** P2b 才建里程碑表；P2a 缺表时视为没有未达成里程碑 */
export function unmetMilestoneCount(projectId) {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projectMilestones' LIMIT 1")
    .get();
  if (!exists) return 0;
  return Number(
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM projectMilestones
         WHERE projectId = ? AND status IN ('planned', 'in_progress') AND dueDate < ?`
      )
      .get(Number(projectId), toDateStr()).count || 0
  );
}

/** 结项检查（A3）：只读，与 complete 动作使用同一口径 */
export function closeCheck(projectId) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw fail(404, 'PROJECT_NOT_FOUND', '项目不存在');
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);
  const leaves = leafTasks(tasks);
  const unfinished = leaves.filter((task) => Number(task.confirmedProgress ?? task.progress) < 100);
  const pending = pendingAcceptanceCount(project.id);
  const running = runningApprovalsOf(project.id);
  const errors = [];
  const warnings = [];

  if (unfinished.length) {
    errors.push({
      code: 'TASK_UNFINISHED',
      label: '任务未完成',
      count: unfinished.length,
      message: `${unfinished.length} 个叶子任务确认进度未达 100%`
    });
  }
  if (pending) {
    errors.push({
      code: 'ACCEPTANCE_PENDING',
      label: '待验收任务',
      count: pending,
      message: `还有 ${pending} 条待验收申请`
    });
  }
  if (running.any) {
    errors.push({
      code: 'APPROVAL_IN_PROGRESS',
      label: '在途审批',
      count: 1,
      message: '项目还有在途的项目变更或结项审批'
    });
  }
  const blocking = blockingIssueCount(project.id);
  if (blocking) {
    warnings.push({ code: 'ISSUE_BLOCKING', label: '阻塞 Issue', count: blocking, message: `${blocking} 个阻塞 Issue 未闭环` });
  }
  const unmet = unmetMilestoneCount(project.id);
  if (unmet) {
    warnings.push({ code: 'MILESTONE_UNMET', label: '里程碑未达成', count: unmet, message: `${unmet} 个里程碑已到期未达成` });
  }
  if (!leaves.length) {
    warnings.push({ code: 'NO_LEAF_TASK', label: '没有叶子任务', count: 0, message: '项目还没有可交付的叶子任务' });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    checkedAt: new Date().toISOString(),
    project: {
      id: project.id,
      code: project.code,
      name: project.name,
      status: project.status,
      version: projectVersionOf(project)
    },
    taskStats: { total: leaves.length, unfinished: unfinished.length },
    acceptancePending: pending
  };
}

function canManage(req, project) {
  return isProjectOwner(req, project.id) || can(req.actor, 'project:settings');
}

/**
 * S3.6：动作准入与 PROJECT_ACTION_META 单一真相源。
 * 真实负责人始终可执行；其他账号必须显式持有该动作声明的全部权限，
 * 不能用 dataScope=all + project:task 折算成负责人。
 */
function canRunAction(req, project, meta) {
  // 复用调用方已取的 project.owner，避免看板聚合按项目重复查库（P2e SQL 预算）
  const owner =
    project && project.owner !== undefined
      ? project.owner
      : db.prepare('SELECT owner FROM projects WHERE id = ?').get(Number(project?.id))?.owner;
  if (owner === req.actorName) return true;
  const permissions = Array.isArray(meta?.requiredPermissions) ? meta.requiredPermissions : [];
  return permissions.length > 0 && permissions.every((permission) => can(req.actor, permission));
}

function isDepartmentManagerOf(req, project) {
  // P2a 修复：只认 departments.managerId 指定的部门负责人，不再按 dataScope 档位放行
  const userId = req.user?.id ?? null;
  if (!userId || !project.departmentId) return false;
  return Boolean(
    db.prepare('SELECT 1 FROM departments WHERE id = ? AND managerId = ?').get(Number(project.departmentId), userId)
  );
}

function guardReason(meta, body) {
  if (!meta.reason) return '';
  const reason = text(body?.reason);
  if (reason.length < meta.reason.min || reason.length > meta.reason.max) {
    throw fail(400, 'VALIDATION_ERROR', `请填写${meta.reason.label}（${meta.reason.min}–${meta.reason.max} 字）`);
  }
  return reason;
}

function assertCanRun(req, project, action) {
  const meta = PROJECT_ACTION_META[action];
  if (!meta) throw fail(400, 'PROJECT_ACTION_INVALID', `不支持的项目动作：${action || '空'}`);
  const allowed =
    canRunAction(req, project, meta) ||
    (action === 'abort' && isDepartmentManagerOf(req, project));
  if (!allowed) {
    throw fail(
      403,
      'FORBIDDEN',
      `执行「${meta.label}」需要项目负责人或 ${meta.requiredPermissions.join(' / ')} 权限`
    );
  }
  return meta;
}

function stateMismatch(project, action, allowedStatuses) {
  return fail(
    409,
    'PROJECT_STATE_CONFLICT',
    `项目当前为「${PROJECT_STATUS[project.status]?.label || project.status}」，不能执行「${PROJECT_ACTION_META[action].label}」`,
    { status: project.status, action, allowedStatuses }
  );
}

function approvalView(instance) {
  if (!instance) return null;
  const row = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(Number(instance.id));
  if (!row) return null;
  return {
    id: row.id,
    flowKey: row.flowKey,
    status: row.status,
    currentNode: row.currentStepKey || null,
    version: Number(row.version) || 1,
    href: `/approvals/${row.id}`
  };
}

function projectBrief(project) {
  const fresh = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  const state = projectStateOf(fresh);
  return {
    id: fresh.id,
    code: fresh.code,
    name: fresh.name,
    status: fresh.status,
    statusLabel: state.statusLabel,
    subState: state.subState,
    subStateLabel: state.subStateLabel,
    version: projectVersionOf(fresh)
  };
}

function actorTypeOf(req) {
  return req.authMode === 'token' && req.user?.isService ? 'service' : 'user';
}

function writeTransitionAudit(req, project, action, meta, detail, after) {
  const ctx = contextOf(req);
  auditWrite({
    actor: ctx.actor || req.actorName,
    actorId: ctx.actorId,
    actorType: actorTypeOf(req),
    action: 'project_transition',
    entityType: 'project',
    entityId: project.id,
    target: project.code,
    detail,
    before: { status: project.status },
    after,
    requestId: ctx.requestId,
    ip: ctx.ip
  });
  emitActivity({
    scopeType: 'project',
    scopeId: String(project.id),
    projectId: project.id,
    type: 'project.transition',
    actor: req.actorName || 'system',
    actorType: actorTypeOf(req),
    payload: { action, mode: meta.mode, from: project.status, to: after?.status ?? project.status, reason: after?.reason || '' }
  });
}

/**
 * 执行一个状态动作。change_* 需要调用方注入 createChange（沿用 index.js 现有项目变更校验与通知），
 * 其余动作在本模块内完成校验、写状态、创建审批与留痕。
 */
export function executeTransition(req, project, body = {}, deps = {}) {
  const action = text(body.action);
  const meta = PROJECT_ACTION_META[action];
  if (!meta) throw fail(400, 'PROJECT_ACTION_INVALID', `action 只支持：${PROJECT_ACTIONS.join(' / ')}`);
  assertCanRun(req, project, action);
  if (req.authMode === 'token' && meta.mode === 'approval') {
    throw fail(403, 'TOKEN_NOT_ALLOWED', '审批类状态动作必须由人工在会话内发起，令牌只能执行直接动作');
  }

  const expectedStatus = text(body.expectedStatus);
  if (expectedStatus && expectedStatus !== project.status) {
    throw fail(409, 'PROJECT_STATE_CONFLICT', `项目状态已变化（当前「${project.status}」），请刷新后重试`, {
      status: project.status
    });
  }
  const expectedVersion = Number(body.expectedVersion);
  if (Number.isInteger(expectedVersion) && expectedVersion > 0 && expectedVersion !== projectVersionOf(project)) {
    throw fail(409, 'PROJECT_VERSION_CONFLICT', '项目已被其他操作更新，请刷新后重试', {
      version: projectVersionOf(project)
    });
  }

  const running = runningApprovalsOf(project.id);
  if (action === 'start') {
    if (project.status !== 'planning') throw stateMismatch(project, action, ['planning']);
    // S3.7：立项审批是 start 的硬准入，必须在这里校验；否则直接调 /transition 会绕过 launch-check/launch
    assertInitiationApproved(project.id);
    const startup = activeStartupRound(project.id);
    if (startup) throw fail(409, 'STARTUP_IN_PROGRESS', '启动确认已在进行中，请等待责任人确认或先撤回');
    const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);
    const check = launchCheck(project, tasks);
    if (!check.ok) throw fail(409, 'LAUNCH_CHECK_FAILED', `启动检测未通过：${check.errors.join('；')}`, { errors: check.errors });
    const stamp = new Date().toISOString();
    const result = initiateProjectStartup(project, req.actorName, () => {
      // 启动确认由 project-lifecycle 写状态；版本、审计、事件、派生在同一事务内补齐
      db.prepare(
        "UPDATE projects SET statusChangedAt = ?, statusReason = '发起启动确认', version = version + 1, updatedAt = ? WHERE id = ?"
      ).run(stamp, stamp, project.id);
      writeTransitionAudit(req, project, action, meta, '发起启动确认', {
        status: 'in_progress',
        subState: 'startup_confirming'
      });
      deriveMilestones(project.id, {
        actor: req.actorName,
        actorId: req.user?.id ?? null,
        requestId: contextOf(req).requestId,
        ip: contextOf(req).ip
      });
    });
    return {
      httpStatus: 200,
      body: {
        mode: 'direct',
        action,
        project: projectBrief(project),
        approval: null,
        effects: [
          `项目进入「进行中 · 启动确认中」，待确认 ${result.startup.pending} 人`,
          ...(result.autoLaunched ? ['全部责任人已自动确认，启动完成'] : [])
        ],
        warnings: result.check.warnings || [],
        startup: result.startup,
        version: projectVersionOf(db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id))
      }
    };
  }

  if (action === 'pause' || action === 'resume') {
    const expected = action === 'pause' ? 'in_progress' : 'on_hold';
    if (project.status !== expected) {
      throw stateMismatch(project, action, [expected]);
    }
    if (action === 'pause') {
      if (deriveProjectSubState(project).subState === 'startup_confirming') {
        throw fail(409, 'PROJECT_STATE_CONFLICT', '启动确认进行中不能暂停，请先确认或撤回启动');
      }
      if (running.close) throw fail(409, 'APPROVAL_IN_PROGRESS', '项目还有在途的结项审批，不能暂停');
    } else if (running.any) {
      throw fail(409, 'APPROVAL_IN_PROGRESS', '项目还有在途审批，不能恢复');
    }
    const reason = guardReason(meta, body);
    const now = new Date().toISOString();
    const result =
      action === 'pause'
        ? db
            .prepare(
              `UPDATE projects SET status = 'on_hold', pausedAt = ?, pauseReason = ?, statusChangedAt = ?,
                 statusReason = ?, updatedAt = ?, version = version + 1
               WHERE id = ? AND status = 'in_progress' AND version = ?`
            )
            .run(now, reason, now, reason, now, project.id, projectVersionOf(project))
        : db
            .prepare(
              `UPDATE projects SET status = 'in_progress', pausedAt = NULL, pauseReason = '', statusChangedAt = ?,
                 statusReason = '', updatedAt = ?, version = version + 1
               WHERE id = ? AND status = 'on_hold' AND version = ?`
            )
            .run(now, now, project.id, projectVersionOf(project));
    if (!Number(result.changes)) {
      throw fail(409, 'PROJECT_STATE_CONFLICT', '项目状态已被其他操作改变，请刷新后重试');
    }
    writeTransitionAudit(
      req,
      project,
      action,
      meta,
      action === 'pause' ? `暂停项目：${reason}` : '恢复项目',
      { status: action === 'pause' ? 'on_hold' : 'in_progress', reason }
    );
    if (action === 'pause') {
      emitActivity({
        scopeType: 'project',
        scopeId: String(project.id),
        projectId: project.id,
        type: 'project.paused',
        actor: req.actorName,
        actorType: actorTypeOf(req),
        payload: { reason, at: now }
      });
    } else {
      emitActivity({
        scopeType: 'project',
        scopeId: String(project.id),
        projectId: project.id,
        type: 'project.resumed',
        actor: req.actorName,
        actorType: actorTypeOf(req),
        payload: { reason: '', at: now }
      });
    }
    return {
      httpStatus: 200,
      body: {
        mode: 'direct',
        action,
        project: projectBrief(project),
        approval: null,
        effects: [action === 'pause' ? '项目已暂停，逾期提醒静音' : '项目已恢复，重新计算健康度与逾期'],
        warnings: [],
        version: projectVersionOf(db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id))
      }
    };
  }

  if (APPROVAL_ACTIONS.has(action)) {
    if (action === 'restart' && project.status !== 'aborted') {
      throw stateMismatch(project, action, ['aborted']);
    }
    if (action !== 'restart' && !['in_progress', 'on_hold', 'planning'].includes(project.status)) {
      throw stateMismatch(project, action, ['in_progress', 'on_hold', 'planning']);
    }
    if (action === 'complete' && project.status === 'planning') {
      throw fail(409, 'PROJECT_STATE_CONFLICT', '规划中的项目还没有进入执行，不能申请结项');
    }
    if (running.close) throw fail(409, 'APPROVAL_IN_PROGRESS', '该项目已有在途的结项审批');
    if (action !== 'restart' && running.change) {
      throw fail(409, 'APPROVAL_IN_PROGRESS', '项目还有在途的项目变更，请先完成或撤回');
    }
    const reason = guardReason(meta, body);
    const warnings = [];
    if (action === 'complete') {
      const check = closeCheck(project.id);
      if (!check.ok) {
        throw fail(409, 'CLOSE_CHECK_FAILED', `结项检查未通过：${check.errors.map((item) => item.message).join('；')}`, {
          errors: check.errors
        });
      }
      warnings.push(...check.warnings.map((item) => item.message));
    }
    const idempotencyKey =
      text(req.get?.('Idempotency-Key')) ||
      text(body.idempotencyKey) ||
      `transition:${project.id}:${action}:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const transitionCtx = {
      actor: req.actor,
      actorId: req.user?.id ?? null,
      actorType: actorTypeOf(req),
      requestId: contextOf(req).requestId,
      ip: contextOf(req).ip
    };
    // 状态迁移审计与事件写入审批创建事务，审计失败整体回滚
    transitionCtx.afterCreate = (instanceId) =>
      writeTransitionAudit(req, project, action, meta, `提交${meta.label}审批${reason ? `：${reason}` : ''}`, {
        status: project.status,
        approvalId: instanceId,
        reason
      });
    const created = createInstance(
      {
        flowKey: 'projectClose',
        bizType: 'projectClose',
        bizId: project.id,
        projectId: project.id,
        departmentId: project.departmentId ?? null,
        title: `${project.code} ${project.name} · ${meta.label}`,
        reason,
        idempotencyKey,
        nodes: loadFlowSteps('projectClose').map((step) => ({ stepKey: step.stepKey })),
        meta: { kind: action, reason }
      },
      transitionCtx
    );
    return {
      httpStatus: 202,
      body: {
        mode: 'approval',
        action,
        project: projectBrief(project),
        approval: approvalView(created.instance) || {
          id: created.instance.id,
          flowKey: 'projectClose',
          status: 'running',
          currentNode: created.instance.currentStepKey || null,
          version: created.instance.version || 1,
          href: `/approvals/${created.instance.id}`
        },
        effects: [],
        warnings,
        version: projectVersionOf(project)
      }
    };
  }

  if (CHANGE_ACTIONS.has(action)) {
    if (project.status === 'planning') {
      throw fail(409, 'PROJECT_NOT_LOCKED', '项目尚未锁定，可直接在任务页与项目设置中调整', {
        directEdit: true
      });
    }
    if (!['in_progress', 'on_hold'].includes(project.status)) {
      throw stateMismatch(project, action, ['in_progress', 'on_hold']);
    }
    if (running.change) throw fail(409, 'CHANGE_IN_PROGRESS', '项目已有在途的项目变更审批');
    if (running.close) throw fail(409, 'APPROVAL_IN_PROGRESS', '项目还有在途的结项审批');
    if (typeof deps.createChange !== 'function') {
      throw fail(500, 'INTERNAL_ERROR', '项目变更入口未就绪');
    }
    const reason = text(body.reason);
    if (reason.length < 4) throw fail(400, 'VALIDATION_ERROR', '请填写变更原因，说明为什么要调整项目周期或任务分解');
    let items;
    if (action === 'change_period') {
      const startDate = parseDateInput(body.payload?.startDate ?? body.startDate, '开始日期');
      const endDate = parseDateInput(body.payload?.endDate ?? body.endDate, '结束日期');
      if (!startDate || !endDate) throw fail(400, 'INVALID_DATE_RANGE', '请同时填写开始与结束日期');
      if (endDate < startDate) throw fail(400, 'INVALID_DATE_RANGE', '结束日期不能早于开始日期');
      items = [{ type: 'project_period', payload: { startDate, endDate } }];
    } else {
      const rawItems = Array.isArray(body.payload?.items) ? body.payload.items : Array.isArray(body.items) ? body.items : [];
      if (!rawItems.length || rawItems.length > 50) {
        throw fail(400, 'INVALID_CHANGE_ITEM', '任务结构调整需要 1–50 条变更内容');
      }
      items = rawItems;
    }
    const change = deps.createChange(req, project, { reason, items, body });
    writeTransitionAudit(req, project, action, meta, `发起项目变更 ${change.code}：${reason}`, {
      status: project.status,
      changeId: change.id
    });
    return {
      httpStatus: 202,
      body: {
        mode: 'approval',
        action,
        project: projectBrief(project),
        approval: {
          id: change.id,
          flowKey: 'projectChange',
          status: 'reviewing',
          currentNode: change.currentNode || null,
          version: 1,
          href: `/projects/${project.id}?tab=overview`
        },
        effects: [],
        warnings: [],
        change: { id: change.id, code: change.code },
        version: projectVersionOf(project)
      }
    };
  }

  throw fail(400, 'PROJECT_ACTION_INVALID', `不支持的项目动作：${action}`);
}

/** 当前可用动作与准入原因（A2） */
export function projectTransitions(req, project, hints = {}) {
  // P2 验收：批量装配传入预取结果（子状态/审批/启动确认/任务/结项检查/权限），避免逐项目 N+1
  const state = hints.state || projectStateOf(project);
  const running = hints.running || runningApprovalsOf(project.id);
  const startup = hints.startup !== undefined ? hints.startup : activeStartupRound(project.id);
  const tasks = hints.tasks || db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);
  const check = launchCheck(project, tasks);
  const close =
    project.status === 'in_progress' || project.status === 'on_hold'
      ? hints.close !== undefined
        ? hints.close
        : closeCheck(project.id)
      : null;
  const manager =
    hints.manager !== undefined
      ? hints.manager
      : canManage(req, project);
  const departmentManager =
    hints.departmentManager !== undefined
      ? hints.departmentManager
      : isDepartmentManagerOf(req, project);
  // S3.6：页面下发按动作权限计算，与 executeTransition 的准入保持同一口径
  const canSettingsAction = canRunAction(req, project, PROJECT_ACTION_META.start);
  const canChangeAction = canRunAction(req, project, PROJECT_ACTION_META.change_period);
  const canAbortAction =
    canRunAction(req, project, PROJECT_ACTION_META.abort) || departmentManager;
  const actions = [];

  const push = (action, enabled, extra = {}) => {
    const meta = PROJECT_ACTION_META[action];
    actions.push({
      action,
      label: meta.label,
      targetStatus: meta.targetStatus,
      mode: meta.mode,
      enabled: Boolean(enabled),
      // S3.8：权限准入与前置条件分开下发。页面据此决定是否展示入口：
      // allowed=false 表示没有动作权限（不展示）；allowed=true 且 enabled=false 表示权限有但当前不可执行。
      allowed: extra.allowed !== undefined ? Boolean(extra.allowed) : Boolean(enabled),
      requiredPermissions: meta.requiredPermissions,
      confirm: meta.confirm,
      reasonSpec: meta.reason || null,
      reason: extra.reason || '',
      blockers: extra.blockers || [],
      approval: meta.flowKey ? { flowKey: meta.flowKey } : null
    });
  };

  // start
  if (project.status === 'planning') {
    const blockers = [];
    if (startup) blockers.push({ code: 'STARTUP_IN_PROGRESS', count: 1 });
    for (const message of check.errors) blockers.push({ code: 'LAUNCH_CHECK_FAILED', message });
    push('start', canSettingsAction && !blockers.length, {
      allowed: canSettingsAction,
      reason: !canSettingsAction ? '只有项目负责人或项目管理权限可以发起' : blockers.length ? check.errors[0] : '',
      blockers
    });
  }
  // pause / resume
  if (project.status === 'in_progress') {
    const pauseEnabled =
      canSettingsAction && !state.changeReviewing && !running.close && state.subState !== 'startup_confirming';
    push('pause', pauseEnabled, {
      allowed: canSettingsAction,
      reason: pauseEnabled
        ? ''
        : !canSettingsAction
          ? '只有项目负责人或项目管理权限可以暂停'
          : running.close
            ? '结项审批进行中不能暂停'
            : '启动确认进行中不能暂停'
    });
  }
  if (project.status === 'on_hold') {
    const resumeEnabled = canSettingsAction && !running.any;
    push('resume', resumeEnabled, {
      allowed: canSettingsAction,
      reason: resumeEnabled ? '' : '还有在途审批，完成后才能恢复'
    });
  }
  // complete
  if (project.status === 'in_progress' || project.status === 'on_hold') {
    const blockers = close ? close.errors : [];
    const completeEnabled = canSettingsAction && !blockers.length && !running.change;
    push('complete', completeEnabled, {
      allowed: canSettingsAction,
      reason: completeEnabled
        ? ''
        : blockers.length
          ? blockers[0].message
          : running.change
            ? '项目还有在途变更'
            : '没有结项权限',
      blockers
    });
  }
  // abort
  if (['planning', 'in_progress', 'on_hold'].includes(project.status)) {
    const abortEnabled = canAbortAction && !running.close;
    push('abort', abortEnabled, { allowed: canAbortAction, reason: abortEnabled ? '' : '已有在途结项审批' });
  }
  // restart
  if (project.status === 'aborted') {
    const restartEnabled = canSettingsAction && !running.close;
    push('restart', restartEnabled, { allowed: canSettingsAction, reason: restartEnabled ? '' : '已有在途结项审批' });
  }
  // change_*
  if (['in_progress', 'on_hold'].includes(project.status)) {
    const changeEnabled = canChangeAction && !running.change && !running.close;
    const changeReason = changeEnabled
      ? ''
      : running.change
        ? '已有在途项目变更'
        : running.close
          ? '结项审批进行中'
          : '没有项目变更权限';
    push('change_period', changeEnabled, { allowed: canChangeAction, reason: changeReason });
    push('change_structure', changeEnabled, { allowed: canChangeAction, reason: changeReason });
  } else if (project.status === 'planning') {
    push('change_period', false, { reason: '项目未锁定，可直接调整周期' });
    push('change_structure', false, { reason: '项目未锁定，可直接调整任务分解' });
  }

  const blockers = [];
  if (startup) blockers.push({ code: 'STARTUP_IN_PROGRESS', label: '启动确认中', count: startup.pending || 1, href: '?tab=overview' });
  if (running.change) pushChangeBlocker(blockers, running.change);
  if (running.close) blockers.push({ code: 'APPROVAL_IN_PROGRESS', label: '结项审批中', count: 1, href: '/notifications' });
  if (close) {
    for (const item of close.errors) {
      if (item.code === 'APPROVAL_IN_PROGRESS') continue;
      blockers.push({ ...item, href: item.code === 'ACCEPTANCE_PENDING' ? '?tab=overview' : '?tab=tasks' });
    }
  }
  const warnings = close ? close.warnings.map((item) => ({ ...item, href: '?tab=tasks' })) : [];

  return {
    status: project.status,
    statusLabel: state.statusLabel,
    subState: state.subState,
    subStateLabel: state.subStateLabel,
    version: projectVersionOf(project),
    actions,
    blockers,
    warnings,
    nextActions: nextActionsOf(req, project, {
      startup,
      running,
      close,
      tasks,
      blockingIssues: hints.blockingIssues
    }),
    capabilities: projectCapabilities(req, project, {
      actions,
      running,
      startup,
      manager,
      state,
      departmentManager,
      projectManager: hints.projectManager
    })
  };
}

function pushChangeBlocker(blockers, change) {
  blockers.push({ code: 'CHANGE_IN_PROGRESS', label: '项目变更审批中', count: 1, href: '?tab=overview', changeId: change.id });
}

/** 下一步最多 3 条：阻塞类优先，其次里程碑/状态，最后常规维护 */
export function nextActionsOf(req, project, context = {}) {
  const startup = context.startup !== undefined ? context.startup : activeStartupRound(project.id);
  const running = context.running !== undefined ? context.running : runningApprovalsOf(project.id);
  const close = context.close !== undefined ? context.close : closeCheck(project.id);
  const mine = context.tasks
    ? context.tasks.filter(
        (task) => Number(task.progress) < 100 && (task.assignee === req.actorName || String(task.assignees || '').includes(req.actorName))
      ).length
    : db
        .prepare(
          `SELECT COUNT(*) AS count FROM tasks t
           WHERE t.projectId = ? AND t.progress < 100
             AND (t.assignee = ? OR t.assignees LIKE ?)`
        )
        .get(project.id, req.actorName, `%${req.actorName}%`).count;
  const items = [];
  const finish = (item) => {
    if (items.length < 3 && item) items.push(item);
  };

  if (startup) {
    const minePending = startup.records?.find((record) => record.ownerName === req.actorName && record.status === 'pending');
    finish({
      key: 'startup',
      label: minePending ? '确认项目启动' : '等待责任人确认启动',
      href: '?tab=overview',
      tone: 'warning'
    });
  }
  if (running.change) {
    finish({ key: 'change', label: '处理在途项目变更', href: '?tab=overview', tone: 'warning' });
  }
  if (running.close) {
    finish({ key: 'close', label: '处理在途结项审批', href: '/notifications', tone: 'warning' });
  }
  const acceptance =
    close?.acceptancePending !== undefined
      ? close.acceptancePending
      : context.close === null && context.tasks
        ? 0
        : pendingAcceptanceCount(project.id);
  if (acceptance) {
    finish({ key: 'acceptance', label: `验收 ${acceptance} 个任务`, href: '?tab=overview', tone: 'warning' });
  }
  if (Number(mine)) {
    finish({ key: 'my-tasks', label: `更新我的 ${Number(mine)} 个任务`, href: '?tab=tasks', tone: 'info' });
  }
  const blocking =
    context.blockingIssues !== undefined ? context.blockingIssues : blockingIssueCount(project.id);
  if (blocking) {
    finish({ key: 'issue', label: `处理 ${blocking} 个阻塞 Issue`, href: '/issues', tone: 'danger' });
  }
  if (!items.length && !isProjectClosed(project.status)) {
    finish({ key: 'overview', label: '查看项目分析与趋势', href: '?tab=overview', tone: 'info' });
  }
  return items;
}

export function projectCapabilities(req, project, context = {}) {
  const manager = context.manager !== undefined ? context.manager : canManage(req, project);
  const settingsAction = canRunAction(req, project, PROJECT_ACTION_META.start);
  const changeAction = canRunAction(req, project, PROJECT_ACTION_META.change_period);
  const abortAction =
    canRunAction(req, project, PROJECT_ACTION_META.abort) ||
    (context.departmentManager !== undefined
      ? context.departmentManager
      : isDepartmentManagerOf(req, project));
  const closed = isProjectClosed(project.status);
  const running = context.running !== undefined ? context.running : runningApprovalsOf(project.id);
  const startup = context.startup !== undefined ? context.startup : activeStartupRound(project.id);
  const state = context.state || deriveProjectSubState(project);
  // 与 actions 单一判定：页面看到的 capabilities 必须与 transition 准入完全一致
  const actionMap = new Map((context.actions || []).map((item) => [item.action, Boolean(item.enabled)]));
  const enabledOf = (action, fallback) => (context.actions ? actionMap.get(action) === true : fallback);
  return {
    view: true,
    editSettings: settingsAction && !closed,
    editPlan: manager && project.status === 'planning' && !closed,
    manageTasks: manager && !closed,
    manageMilestones: manager && !closed,
    start: enabledOf('start', project.status === 'planning' && settingsAction && !startup),
    pause: enabledOf(
      'pause',
      project.status === 'in_progress' &&
        settingsAction &&
        !startup &&
        !running.close &&
        state.subState !== 'startup_confirming'
    ),
    resume: enabledOf('resume', project.status === 'on_hold' && settingsAction && !running.any),
    complete: enabledOf(
      'complete',
      ['in_progress', 'on_hold'].includes(project.status) &&
        settingsAction &&
        !running.change &&
        !running.close
    ),
    abort: enabledOf(
      'abort',
      ['planning', 'in_progress', 'on_hold'].includes(project.status) && abortAction
    ),
    restart: enabledOf('restart', project.status === 'aborted' && settingsAction && !running.close),
    changePeriod: enabledOf(
      'change_period',
      ['in_progress', 'on_hold'].includes(project.status) && changeAction && !running.change && !running.close
    ),
    changeStructure: enabledOf(
      'change_structure',
      ['in_progress', 'on_hold'].includes(project.status) && changeAction && !running.change && !running.close
    ),
    recordStatus:
    !closed && (manager || (context.projectManager !== undefined ? context.projectManager : hasProjectManagerRole(req, project.id))),
    archive: closed && manager && !project.archivedAt
  };
}

/** 项目成员中的项目经理（projectMembers.role=manager）也可写周状态 */
function hasProjectManagerRole(req, projectId) {
  return Boolean(
    db
      .prepare("SELECT 1 FROM projectMembers WHERE projectId = ? AND userName = ? AND role = 'manager'")
      .get(Number(projectId), req.actorName)
  );
}

/** 供 P2b+ 复用：项目状态写回时统一带乐观锁 */
export function updateProjectState(project, patch = {}) {
  const sets = [];
  const args = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!['status', 'pausedAt', 'pauseReason', 'statusReason'].includes(key)) continue;
    sets.push(`${key} = ?`);
    args.push(value);
  }
  if (!sets.length) return false;
  sets.push('statusChangedAt = ?', 'updatedAt = ?', 'version = version + 1');
  const now = new Date().toISOString();
  args.push(now, now, project.id, project.status, projectVersionOf(project));
  const result = db
    .prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ? AND status = ? AND version = ?`)
    .run(...args);
  return Number(result.changes) > 0;
}
