import { db } from './db.js';
import { assigneesOf, safeJson } from './domain.js';
import { DEFAULT_DATA_SCOPE, can, normalizeDataScope } from './rbac.js';
import { httpError } from './validate.js';

/** 数据范围由角色档位决定，权限键 project:viewAll 仅保留为兼容层 */
export { GLOBAL_SCOPE_PERMISSIONS, GLOBAL_SCOPE_ROLE_KEYS } from './rbac.js';

export function dataScopeOf(req) {
  return normalizeDataScope(req.actor?.dataScope, DEFAULT_DATA_SCOPE);
}

/** 兼容旧判定入口：所有模块统一按角色 dataScope === 'all' 判断全局可见 */
export function hasGlobalScope(req) {
  return dataScopeOf(req) === 'all';
}

/** P0b：只有 dataScope=all 才算全局；department 档位不得因 project:viewAll/daily:viewAll 权限位绕过 */
export function canViewAllProjects(req) {
  return dataScopeOf(req) === 'all';
}

export function canViewAllDaily(req) {
  return dataScopeOf(req) === 'all';
}

/** 用户主部门：req.user 已带 departmentId，缺省按姓名查库 */
export function departmentIdOf(actorName, known = null) {
  if (known !== null && known !== undefined) return Number(known);
  if (!actorName) return null;
  const row = db.prepare('SELECT departmentId FROM systemUsers WHERE name = ?').get(actorName);
  return row?.departmentId ?? null;
}

export function departmentNameOf(departmentId) {
  const id = Number(departmentId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.prepare('SELECT name FROM departments WHERE id = ?').get(id)?.name ?? null;
}

/** 部门及下级（递归深度上限 8，防环） */
export function departmentSubtree(departmentId, depth = 0) {
  const id = Number(departmentId);
  if (!Number.isInteger(id) || id <= 0 || depth > 8) return [];
  const root = db.prepare('SELECT id, parentId, name, status FROM departments WHERE id = ?').get(id);
  if (!root) return [];
  const rows = [root];
  for (const child of db.prepare('SELECT id, parentId, name, status FROM departments WHERE parentId = ?').all(id)) {
    rows.push(...departmentSubtree(child.id, depth + 1));
  }
  return rows;
}

/** 用户通过 departments.managerId 担任负责人的部门（S3.2：与看板范围、点检权限同源） */
export function managedDepartmentIds(userId) {
  if (!Number.isInteger(Number(userId)) || Number(userId) <= 0) return [];
  return db
    .prepare('SELECT id FROM departments WHERE managerId = ? ORDER BY id')
    .all(Number(userId))
    .map((row) => Number(row.id));
}

/**
 * departmentId 查询参数校验（P0b/P1）：
 * - 省略 → null（不额外过滤）；
 * - all 档位可传任意部门；
 * - department 档位只能传本部门，departmentAndSub 可传本部门及下级；
 * - 负责人可传自己 managerId 管辖的部门（含下级，按档位）；
 * - 其他档位不支持部门筛选，传值即 403 DEPARTMENT_FORBIDDEN。
 */
export function assertDepartmentAllowed(req, requested) {
  if (requested === undefined || requested === null || String(requested).trim() === '') return null;
  const id = Number(requested);
  if (!Number.isInteger(id) || id <= 0) {
    throw httpError(400, 'departmentId 取值不合法', { code: 'INVALID_ARGUMENT', field: 'departmentId' });
  }
  if (!db.prepare('SELECT id FROM departments WHERE id = ?').get(id)) {
    throw httpError(404, '部门不存在', { code: 'DEPARTMENT_NOT_FOUND' });
  }
  if (canViewAllProjects(req)) return id;
  const scope = dataScopeOf(req);
  const mine = departmentIdOf(req.actorName, req.user?.departmentId ?? null);
  if (mine !== null && id === Number(mine)) return id;
  if (mine !== null && scope === 'departmentAndSub') {
    const subtree = departmentSubtree(mine).map((row) => Number(row.id));
    if (subtree.includes(id)) return id;
  }
  // S3.2：负责人对自己管辖的部门与下级可见，即使其主部门字段指向别处
  const managed = managedDepartmentIds(req.user?.id);
  if (managed.includes(id)) return id;
  if (scope === 'departmentAndSub') {
    for (const managedId of managed) {
      if (departmentSubtree(managedId).some((row) => Number(row.id) === id)) return id;
    }
  }
  throw httpError(403, '无权查看其他部门的项目', { code: 'DEPARTMENT_FORBIDDEN' });
}

const PROJECT_LABELS = { owner: '项目负责人', task: '承担任务', change: '发起过变更' };

/**
 * 各档位可见项目集合（P1 五档）：
 * - all：全部项目
 * - departmentAndSub：本部门及下级项目 + 我是负责人/承担任务/参与的需求、Issue、变更
 * - department：本部门项目 + 个人关系
 * - project：我负责 + 承担任务 + 参与的需求/Issue/变更
 * - self：只有我负责的项目 + 我承担任务的项目
 */
export function relatedProjectMap(actorName, scope = DEFAULT_DATA_SCOPE, departmentId = null) {
  const map = new Map();
  // 本部门（及下级）先占位；负责人/任务等个人关系标签稍后覆盖
  if (scope === 'department' || scope === 'departmentAndSub') {
    const department = departmentIdOf(actorName, departmentId);
    if (department !== null) {
      const ids =
        scope === 'departmentAndSub'
          ? departmentSubtree(department).map((row) => row.id)
          : [department];
      for (const id of ids) {
        for (const row of db.prepare('SELECT id FROM projects WHERE departmentId = ?').all(id)) {
          map.set(row.id, '本部门项目');
        }
      }
    }
    // S3.3：管辖部门（departments.managerId）并入可见项目，保证看板、项目详情、
    // 部门周报使用同一份范围，避免「看板能看、详情 404、周报为空」。
    const actorId = db.prepare('SELECT id FROM systemUsers WHERE name = ?').get(actorName)?.id;
    for (const managedId of managedDepartmentIds(actorId)) {
      const ids =
        scope === 'departmentAndSub'
          ? departmentSubtree(managedId).map((row) => row.id)
          : [managedId];
      for (const id of ids) {
        for (const row of db.prepare('SELECT id FROM projects WHERE departmentId = ?').all(id)) {
          if (!map.has(row.id)) map.set(row.id, '管辖部门项目');
        }
      }
    }
  }
  const setRole = (projectId, label) => {
    const current = map.get(projectId);
    if (!map.has(projectId) || current === '本部门项目' || current === '管辖部门项目') {
      map.set(projectId, label);
    }
  };
  const rows = db
    .prepare(`SELECT id AS projectId, 'owner' AS role FROM projects WHERE owner = ?`)
    .all(actorName);
  for (const row of rows) {
    map.set(row.projectId, PROJECT_LABELS[row.role] || row.role);
  }
  const taskRows = db.prepare('SELECT projectId, assignee, assignees FROM tasks').all();
  for (const task of taskRows) {
    if (assigneesOf(task).includes(actorName)) setRole(task.projectId, PROJECT_LABELS.task);
  }
  if (scope === 'self') return map;

  if (scope === 'project' || scope === 'department' || scope === 'departmentAndSub') {
    for (const row of db.prepare('SELECT projectId FROM projectChanges WHERE applicant = ?').all(actorName)) {
      setRole(row.projectId, PROJECT_LABELS.change);
    }
    const reviewingChanges = db
      .prepare("SELECT id, projectId FROM projectChanges WHERE status = 'reviewing'")
      .all();
    for (const change of reviewingChanges) {
      const nodes = db
        .prepare("SELECT reviewers FROM projectChangeNodes WHERE changeId = ? AND decision = 'pending'")
        .all(change.id);
      for (const node of nodes) {
        if (safeJson(node.reviewers, []).includes(actorName)) setRole(change.projectId, '变更审批人');
      }
    }
    for (const row of db
      .prepare('SELECT projectId FROM issues WHERE (reporter = ? OR owner = ?) AND projectId IS NOT NULL')
      .all(actorName, actorName)) {
      setRole(row.projectId, '我参与的 Issue');
    }
  }
  const memberRows = db
    .prepare('SELECT projectId FROM projectMembers WHERE userName = ?')
    .all(actorName);
  for (const row of memberRows) setRole(row.projectId, '项目成员');

  // 需求→项目的反向补全：除了 self 档位都保留「参与需求」口径
  const linkedRequirements = db
    .prepare('SELECT id, projectId FROM requirements WHERE projectId IS NOT NULL')
    .all();
  const reqProjectById = new Map(linkedRequirements.map((r) => [r.id, r.projectId]));
  for (const [reqId] of relatedRequirementMap(actorName, scope)) {
    const pid = reqProjectById.get(reqId);
    if (pid != null) setRole(pid, '来自你参与的需求');
  }
  return map;
}

export function scopeProjects(req, projects) {
  if (hasGlobalScope(req)) {
    return projects.map((project) => ({
      ...project,
      myRole: project.owner === req.actorName ? '项目负责人' : null
    }));
  }
  const related = relatedProjectMap(req.actorName, dataScopeOf(req), req.user?.departmentId ?? null);
  return projects
    .filter((project) => related.has(project.id))
    .map((project) => ({ ...project, myRole: related.get(project.id) }));
}

/**
 * 项目可见性（P0b）：不可见与不存在统一 404，避免泄露项目存在性。
 * all：全部项目；department：本部门 ∪ 我负责 ∪ 我参与；owned/involved/self 沿用关系口径。
 */
export function requireProjectVisible(req, projectId) {
  const id = Number(projectId);
  const project =
    Number.isInteger(id) && id > 0
      ? db.prepare('SELECT id FROM projects WHERE id = ?').get(id)
      : null;
  if (!project) throw httpError(404, '项目不存在或不在你的可见范围', { code: 'PROJECT_NOT_FOUND' });
  if (hasGlobalScope(req)) return;
  if (relatedProjectMap(req.actorName, dataScopeOf(req), req.user?.departmentId ?? null).has(id)) return;
  throw httpError(404, '项目不存在或不在你的可见范围', { code: 'PROJECT_NOT_FOUND' });
}

/** 兼容旧调用名；语义已收敛为 404 PROJECT_NOT_FOUND */
export function assertProjectVisible(req, projectId) {
  requireProjectVisible(req, projectId);
}

/**
 * 批量操作逐项可见性：actor 为 {name, dataScope, departmentId}。
 * 不可见项目与不存在项目在调用方统一按 404 处理，避免泄露存在性。
 */
export function isProjectVisibleTo(actor, projectId) {
  if (!actor?.name) return false;
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) return false;
  const scope = normalizeDataScope(actor.dataScope, DEFAULT_DATA_SCOPE);
  if (scope === 'all') {
    return Boolean(db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id));
  }
  return relatedProjectMap(actor.name, scope, actor.departmentId ?? null).has(id);
}

/** 真实项目负责人：只看 projects.owner，不把数据范围或权限位折算成负责人（S3.5/I7）。 */
export function isRealOwner(req, projectId) {
  const project = db.prepare('SELECT owner FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw httpError(404, '项目不存在');
  return project.owner === req.actorName;
}

/** 项目负责人（含 dataScope=all 的全局角色），沿用现有项目数据口径。 */
export function isProjectOwner(req, projectId) {
  const project = db.prepare('SELECT owner FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw httpError(404, '项目不存在');
  if (project.owner === req.actorName) return true;
  // S3.2：all 档位不再默认等同负责人；必须显式持有项目设置或任务权限，
  // 避免自定义只读的 all 档角色绕过 project:settings / project:task。
  return hasGlobalScope(req) && (can(req.actor, 'project:settings') || can(req.actor, 'project:task'));
}

/** 责任人只负责执行：任务分解的增删改仍限项目负责人，日报写回另行放开。 */
export function assertProjectOwned(req, projectId) {
  if (isProjectOwner(req, projectId)) return;
  throw httpError(403, '项目结构与任务分解由项目负责人维护，你可以填写自己承担任务的日报');
}

/** 我提交、我评审（含流程中被点名的节点）、或知会我的需求；self 档位只保留我提交的需求 */
export function relatedRequirementMap(actorName, scope = DEFAULT_DATA_SCOPE) {
  const map = new Map();
  const rows = db
    .prepare('SELECT id, code, title, proposer, reviewer, reviewNotifiers, status FROM requirements')
    .all();
  for (const row of rows) {
    if (row.status === 'draft' && row.proposer !== actorName) continue;
    if (row.proposer === actorName) map.set(row.id, '我提交的需求');
    else if (scope === 'self') continue;
    else if (row.reviewer === actorName) map.set(row.id, '需求评审人');
    else if (safeJson(row.reviewNotifiers, []).includes(actorName)) map.set(row.id, '评审知会人');
  }
  if (scope === 'self') return map;
  const nodes = db
    .prepare("SELECT requirementId, reviewers FROM requirementReviewNodes WHERE reviewers != '[]'")
    .all();
  for (const node of nodes) {
    if (safeJson(node.reviewers, []).includes(actorName) && !map.has(node.requirementId)) {
      map.set(node.requirementId, '需求评审人');
    }
  }
  for (const row of db
    .prepare(
      `SELECT rc.requirementId AS requirementId, rc.notifiers AS notifiers, rcn.reviewers AS reviewers
       FROM requirementChanges rc
       LEFT JOIN requirementChangeNodes rcn ON rcn.changeId = rc.id`
    )
    .all()) {
    if (map.has(row.requirementId)) continue;
    if (safeJson(row.reviewers, []).includes(actorName)) map.set(row.requirementId, '需求变更评审人');
    else if (safeJson(row.notifiers, []).includes(actorName)) map.set(row.requirementId, '需求变更知会人');
  }
  return map;
}

/** all：全部需求；self：只看我提交的；owned / involved：沿用参与口径 */
export function scopeRequirements(req, requirements) {
  if (hasGlobalScope(req)) {
    return requirements.filter((requirement) => requirement.status !== 'draft' || requirement.proposer === req.actorName);
  }
  const related = relatedRequirementMap(req.actorName, dataScopeOf(req));
  return requirements.filter((requirement) => related.has(requirement.id));
}

/** 这条需求立项到的项目归我负责或我承担任务，只用于详情可读，不进列表 */
function projectLinkedRequirementIds(actorName, scope = DEFAULT_DATA_SCOPE, departmentId = null) {
  const projectIds = new Set(relatedProjectMap(actorName, scope, departmentId).keys());
  const ids = new Set();
  for (const row of db.prepare('SELECT id, projectId FROM requirements WHERE projectId IS NOT NULL').all()) {
    if (projectIds.has(row.projectId)) ids.add(row.id);
  }
  return ids;
}

/**
 * 不可见实体的错误：MCP 令牌统一 404，避免通过 403/404 差异探测实体是否存在；
 * 浏览器会话保持原有 403 语义。
 */
function invisible(req, message) {
  if (req?.authMode === 'token') {
    throw httpError(404, '目标不存在或不在你的数据范围内', { code: 'MCP_NOT_FOUND' });
  }
  throw httpError(403, message);
}

export function assertRequirementVisible(req, requirementId) {
  const id = Number(requirementId);
  const row = db.prepare('SELECT status, proposer FROM requirements WHERE id = ?').get(id);
  if (hasGlobalScope(req)) {
    if (!row || row.status !== 'draft' || row.proposer === req.actorName) return;
    invisible(req, '这条需求还在他人草稿中，无法查看');
  }
  const scope = dataScopeOf(req);
  const departmentId = req.user?.departmentId ?? null;
  if (relatedRequirementMap(req.actorName, scope).has(id)) return;
  if (projectLinkedRequirementIds(req.actorName, scope, departmentId).has(id)) return;
  invisible(req, '这条需求不在你的数据范围内，无法查看');
}

/**
 * Issue 可见性按档位收敛：
 * - self：只看我登记的 Issue
 * - owned / involved：可见项目下的 Issue + 我提出的 Issue
 * 未关联项目的历史 Issue 仅提出人/负责人本人可见。
 */
export function relatedIssueIds(actorName, scope = DEFAULT_DATA_SCOPE, departmentId = null) {
  const ids = new Set();
  const projectIds =
    scope === 'self' ? [] : Array.from(relatedProjectMap(actorName, scope, departmentId).keys());
  if (projectIds.length) {
    const placeholders = projectIds.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT id FROM issues WHERE projectId IN (${placeholders})`)
      .all(...projectIds);
    for (const row of rows) ids.add(row.id);
  }
  if (actorName) {
    const rows = db
      .prepare('SELECT id FROM issues WHERE reporter = ? OR (projectId IS NULL AND owner = ?)')
      .all(actorName, actorName);
    for (const row of rows) ids.add(row.id);
  }
  return ids;
}

export function scopeIssues(req, issues) {
  if (hasGlobalScope(req)) return issues;
  const ids = relatedIssueIds(req.actorName, dataScopeOf(req), req.user?.departmentId ?? null);
  return issues.filter((issue) => ids.has(issue.id));
}

export function assertIssueVisible(req, issueId) {
  if (hasGlobalScope(req)) return;
  if (relatedIssueIds(req.actorName, dataScopeOf(req), req.user?.departmentId ?? null).has(Number(issueId)))
    return;
  invisible(req, '这个 Issue 不在你的数据范围内，无法查看');
}

/**
 * 工控软件可见性：
 * - self：只看我负责的台账
 * - owned：负责人 + 我登记的版本
 * - involved：再含我发起或参与评审的软件
 */
export function relatedSoftwareIds(actorName, scope = DEFAULT_DATA_SCOPE) {
  const ids = new Set();
  for (const row of db.prepare('SELECT id, owner FROM controlSoftware').all()) {
    if (row.owner === actorName) ids.add(row.id);
  }
  if (scope === 'self') return ids;
  for (const row of db.prepare('SELECT softwareId FROM softwareVersions WHERE operator = ?').all(actorName)) {
    if (row.softwareId) ids.add(row.softwareId);
  }
  if (scope === 'owned') return ids;
  for (const row of db.prepare('SELECT softwareId FROM softwareReviews WHERE initiator = ?').all(actorName)) {
    if (row.softwareId) ids.add(row.softwareId);
  }
  const nodes = db
    .prepare(
      `SELECT n.reviewers AS reviewers, r.softwareId AS softwareId
       FROM softwareReviewNodes n
       JOIN softwareReviews r ON r.id = n.reviewId
       WHERE n.reviewers != '[]'`
    )
    .all();
  for (const node of nodes) {
    if (safeJson(node.reviewers, []).includes(actorName) && node.softwareId) ids.add(node.softwareId);
  }
  return ids;
}

export function scopeSoftware(req, items) {
  if (hasGlobalScope(req)) return items;
  const ids = relatedSoftwareIds(req.actorName, dataScopeOf(req));
  return items.filter((item) => ids.has(item.id));
}

export function assertSoftwareVisible(req, softwareId) {
  if (hasGlobalScope(req)) return;
  if (relatedSoftwareIds(req.actorName, dataScopeOf(req)).has(Number(softwareId))) return;
  invisible(req, '这套工控软件不在你的数据范围内，无法查看');
}

/** 变更可见性：self 只看我发起的；owned / involved 沿用「我发起 + 我审批」 */
export function relatedChangeIds(actorName, scope = DEFAULT_DATA_SCOPE) {
  const ids = new Set();
  for (const row of db.prepare('SELECT id, applicant FROM projectChanges').all()) {
    if (row.applicant === actorName) ids.add(row.id);
  }
  if (scope === 'self') return ids;
  for (const node of db.prepare('SELECT changeId, reviewer, reviewers FROM projectChangeNodes').all()) {
    if (node.reviewer === actorName || safeJson(node.reviewers, []).includes(actorName)) ids.add(node.changeId);
  }
  return ids;
}

export function assertChangeVisible(req, changeId) {
  if (hasGlobalScope(req)) return;
  if (relatedChangeIds(req.actorName, dataScopeOf(req)).has(Number(changeId))) return;
  throw httpError(403, '这条变更申请不在你的数据范围内，无法查看');
}

/** 项目参与人姓名：负责人 + 项目成员 + 任务承担人（去重，过滤空值） */
function projectParticipantNames(projectIds) {
  const ids = [...projectIds];
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const names = new Set();
  for (const row of db
    .prepare(`SELECT owner AS name FROM projects WHERE id IN (${placeholders})`)
    .all(...ids)) {
    if (row.name) names.add(row.name);
  }
  for (const row of db
    .prepare(`SELECT DISTINCT userName AS name FROM projectMembers WHERE projectId IN (${placeholders})`)
    .all(...ids)) {
    if (row.name) names.add(row.name);
  }
  for (const row of db
    .prepare(`SELECT assignee, assignees FROM tasks WHERE projectId IN (${placeholders})`)
    .all(...ids)) {
    for (const name of assigneesOf(row)) if (name) names.add(name);
  }
  return [...names];
}

/** 部门集合 → 项目 / 人员口径（S1.2：驾驶舱与团队健康共用同一份收敛结果） */
function departmentScopeSets(departmentIds) {
  if (!departmentIds.length) {
    return { global: false, projectIds: new Set(), names: new Set(), departmentIds: [] };
  }
  const placeholders = departmentIds.map(() => '?').join(',');
  const projectIds = new Set(
    db
      .prepare(`SELECT id FROM projects WHERE departmentId IN (${placeholders})`)
      .all(...departmentIds)
      .map((row) => Number(row.id))
  );
  const names = new Set(
    db
      .prepare(
        `SELECT DISTINCT u.name AS name
         FROM teamMembers m
         JOIN systemUsers u ON u.id = m.userId
         JOIN teams t ON t.id = m.teamId
         WHERE t.departmentId IN (${placeholders}) AND COALESCE(u.isService, 0) = 0`
      )
      .all(...departmentIds)
      .map((row) => row.name)
  );
  // 部门内项目的负责人/成员/任务承担人也进入人员口径，避免「项目在、人员不在」
  for (const name of projectParticipantNames(projectIds)) names.add(name);
  return { global: false, projectIds, names, departmentIds };
}

/**
 * 管理视图（团队驾驶舱 / 团队健康）统一收敛口径（S0-3 / S0-4 / S1.2）：
 * - all：global=true，不过滤；
 * - department / departmentAndSub：本部门（及下级）的项目与本部门团队成员，并补上项目参与人；
 * - project / self：我可见的项目及其参与人。
 * 传入 departmentId 时强制按该部门收敛（调用方已用 assertDepartmentAllowed 校验越权）：
 * 只有 all / departmentAndSub 允许 includeSub 扩展到下级部门，department 档位仍限本部门。
 * 返回的 Set 由各聚合共用，保证同一页面的人员、项目、Issue、日报口径一致。
 */
export function managementScope(req, { departmentId = null, includeSub = true } = {}) {
  const requested = Number(departmentId);
  if (Number.isInteger(requested) && requested > 0) {
    const scope = dataScopeOf(req);
    const allowSub = scope === 'all' || scope === 'departmentAndSub';
    const departmentIds = (includeSub && allowSub ? departmentSubtree(requested) : [{ id: requested }]).map(
      (row) => Number(row.id)
    );
    return departmentScopeSets(departmentIds);
  }
  const scope = dataScopeOf(req);
  if (scope === 'all') return { global: true, projectIds: null, names: null, departmentIds: null };
  if (scope === 'department' || scope === 'departmentAndSub') {
    const mine = departmentIdOf(req.actorName, req.user?.departmentId ?? null);
    if (mine === null) return departmentScopeSets([]);
    return departmentScopeSets(
      (scope === 'departmentAndSub' ? departmentSubtree(mine) : [{ id: mine }]).map((row) => Number(row.id))
    );
  }
  const projectIds = new Set(
    relatedProjectMap(req.actorName, scope, req.user?.departmentId ?? null).keys()
  );
  const names = new Set(projectParticipantNames(projectIds));
  if (req.actorName) names.add(req.actorName);
  return { global: false, projectIds, names, departmentIds: null };
}

export function scopeHint(req, subject) {
  if (hasGlobalScope(req)) return '';
  const scope = dataScopeOf(req);
  const labels = {
    requirement: {
      self: '仅显示你提交的需求',
      departmentAndSub: '仅显示本部门及下级相关与你参与的需求（你提交、评审或被知会的）',
      department: '仅显示本部门相关与你参与的需求（你提交、评审或被知会的）',
      project: '仅显示你参与的需求（你提交、评审或被知会的）'
    },
    issue: {
      self: '仅显示你登记的 Issue',
      departmentAndSub: '仅显示本部门及下级项目下的 Issue，以及你提出或被指派的 Issue',
      department: '仅显示本部门项目下的 Issue，以及你提出或被指派的 Issue',
      project: '仅显示你参与项目下的 Issue，以及你提出或被指派的 Issue'
    },
    software: {
      self: '仅显示你负责的工控软件',
      departmentAndSub: '仅显示与你相关的工控软件（你负责的、你登记版本的、以及需要你评审的）',
      department: '仅显示与你相关的工控软件（你负责的、你登记版本的、以及需要你评审的）',
      project: '仅显示与你相关的工控软件（你负责的、你登记版本的、以及需要你评审的）'
    }
  };
  return labels[subject]?.[scope] || '';
}
