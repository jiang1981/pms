import { db } from './db.js';
import { httpError } from './validate.js';
import { deriveProjectSubState } from './project-lifecycle.js';

/**
 * 变更互斥的唯一定义口。
 * 现有状态枚举里只有 reviewing 属于「进行中」，approved / rejected / withdrawn 都是终态。
 * 两条规则各自独立，互不跨类型：
 * 1. 同一需求同一时间只能有一个进行中的需求变更；
 * 2. 同一项目同一时间只能有一个进行中的项目变更。
 */
export const ACTIVE_CHANGE_STATUS = 'reviewing';

/** 发起变更入口遇到冲突时统一返回 409，文案带冲突变更编号便于定位 */
export const CHANGE_CONFLICT_STATUS = 409;

function guardView(kind, reason, change) {
  return {
    blocked: Boolean(reason),
    kind: reason ? kind : null,
    conflictCode: change?.code ?? '',
    reason,
    requirementChange: kind === 'requirement_change' ? change ?? null : null,
    projectChange: kind === 'project_change' ? change ?? null : null
  };
}

export function activeRequirementChangeForRequirement(requirementId, excludeChangeId = 0) {
  const excluded = Number(excludeChangeId) || 0;
  return (
    db
      .prepare(
        `SELECT id, code, status, requirementId, applicant, createdAt
           FROM requirementChanges
          WHERE requirementId = ? AND status = ? AND id != ?
          ORDER BY id DESC LIMIT 1`
      )
      .get(requirementId, ACTIVE_CHANGE_STATUS, excluded) ?? null
  );
}

export function activeProjectChangeForProject(projectId, excludeChangeId = 0) {
  const excluded = Number(excludeChangeId) || 0;
  return (
    db
      .prepare(
        `SELECT id, code, status, projectId, applicant, createdAt
           FROM projectChanges
          WHERE projectId = ? AND status = ? AND id != ?
          ORDER BY id DESC LIMIT 1`
      )
      .get(projectId, ACTIVE_CHANGE_STATUS, excluded) ?? null
  );
}

/** 需求变更互斥：只看这条需求自身是否有进行中的变更 */
export function requirementChangeGuard(requirement, options = {}) {
  if (!requirement) return guardView('requirement_change', '', null);
  const active = activeRequirementChangeForRequirement(requirement.id, options.excludeChangeId);
  if (!active) return guardView('requirement_change', '', null);
  return guardView(
    'requirement_change',
    `该需求已有进行中的需求变更 ${active.code}，请先完成或撤回后再发起新的需求变更`,
    active
  );
}

/**
 * 项目变更互斥 + 项目状态准入。
 * - 规划中：无需变更，直接调整任务与周期；
 * - 进行中 · 启动确认中：启动未完成，暂不能发起变更；
 * - 已完成：正常归档，重启意味着新立项，禁止变更；
 * - 已中止：允许发起变更（含「重启项目」），仍受同一项目只能有一个 reviewing 变更互斥。
 */
export function projectChangeGuard(projectId, options = {}) {
  if (!projectId) return guardView('project_change', '', null);
  const project = db.prepare('SELECT id, status FROM projects WHERE id = ?').get(projectId);
  if (project) {
    if (project.status === 'planning') {
      return guardView(
        'project_change',
        '规划中的项目无需发起项目变更，可直接调整任务与项目周期',
        null
      );
    }
    if (project.status === 'in_progress' && deriveProjectSubState(project).subState === 'startup_confirming') {
      return guardView('project_change', '启动确认未完成，暂不能发起项目变更', null);
    }
    if (project.status === 'completed') {
      return guardView(
        'project_change',
        '项目已完成归档，重启意味着新立项，不能发起项目变更',
        null
      );
    }
  }
  const active = activeProjectChangeForProject(projectId, options.excludeChangeId);
  if (!active) return guardView('project_change', '', null);
  return guardView(
    'project_change',
    `该项目已有进行中的项目变更 ${active.code}，请先完成或撤回后再发起新的项目变更`,
    active
  );
}

export function assertRequirementChangeAllowed(requirement, options = {}) {
  const guard = requirementChangeGuard(requirement, options);
  if (guard.blocked) throw httpError(CHANGE_CONFLICT_STATUS, guard.reason);
  return guard;
}

export function assertProjectChangeAllowed(projectId, options = {}) {
  const guard = projectChangeGuard(projectId, options);
  if (guard.blocked) throw httpError(CHANGE_CONFLICT_STATUS, guard.reason);
  return guard;
}
