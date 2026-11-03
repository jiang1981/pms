import { db } from './db.js';
import { assigneesOf, safeJson } from './domain.js';
import { can } from './rbac.js';
import { httpError } from './validate.js';

/** 项目与 Issue 只有团队管理保留「查看全部」；审批类数据（需求、工控软件、项目变更）对所有人一律按参与方收敛。 */
export { GLOBAL_SCOPE_PERMISSIONS, GLOBAL_SCOPE_ROLE_KEYS } from './rbac.js';

export function hasGlobalScope(req) {
  return can(req.actor, 'project:viewAll');
}

const PROJECT_LABELS = { owner: '项目负责人', task: '承担任务', change: '发起过变更' };

export function relatedProjectMap(actorName) {
  const rows = db
    .prepare(
      `SELECT id AS projectId, 'owner' AS role FROM projects WHERE owner = ?
       UNION SELECT projectId, 'change' FROM projectChanges WHERE applicant = ?`
    )
    .all(actorName, actorName);
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.projectId)) map.set(row.projectId, PROJECT_LABELS[row.role] || row.role);
  }
  const taskRows = db.prepare('SELECT projectId, assignee, assignees FROM tasks').all();
  for (const task of taskRows) {
    if (assigneesOf(task).includes(actorName) && !map.has(task.projectId)) {
      map.set(task.projectId, PROJECT_LABELS.task);
    }
  }
  const reviewingChanges = db
    .prepare("SELECT id, projectId FROM projectChanges WHERE status = 'reviewing'")
    .all();
  for (const change of reviewingChanges) {
    const nodes = db
      .prepare("SELECT reviewers FROM projectChangeNodes WHERE changeId = ? AND decision = 'pending'")
      .all(change.id);
    for (const node of nodes) {
      if (safeJson(node.reviewers, []).includes(actorName) && !map.has(change.projectId)) {
        map.set(change.projectId, '变更审批人');
      }
    }
  }
  // 需求→项目的反向补全：参与过的需求所转化出的项目，也应可见。
  // 需求侧已有 projectLinkedRequirementIds 做了「项目 → 关联需求」的对称逻辑，
  // 这里补上需求侧参与方 → 项目的可见性，避免需求详情能看、关联项目 403。
  const linkedRequirements = db
    .prepare('SELECT id, projectId FROM requirements WHERE projectId IS NOT NULL')
    .all();
  const reqProjectById = new Map(linkedRequirements.map((r) => [r.id, r.projectId]));
  const relatedReqs = relatedRequirementMap(actorName);
  for (const [reqId] of relatedReqs) {
    const pid = reqProjectById.get(reqId);
    if (pid != null && !map.has(pid)) {
      map.set(pid, '来自你参与的需求');
    }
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
  const related = relatedProjectMap(req.actorName);
  return projects
    .filter((project) => related.has(project.id))
    .map((project) => ({ ...project, myRole: related.get(project.id) }));
}

export function assertProjectVisible(req, projectId) {
  if (hasGlobalScope(req)) return;
  if (relatedProjectMap(req.actorName).has(Number(projectId))) return;
  throw httpError(
    403,
    '该项目不在你的负责范围内（仅可见自己负责或承担任务的项目），如需查看请联系项目负责人或在系统中申请「查看全部项目」权限'
  );
}

/** 责任人只负责执行：任务分解的增删改仍限项目负责人，点检与周报另行放开。 */
export function assertProjectOwned(req, projectId) {
  if (hasGlobalScope(req)) return;
  const project = db.prepare('SELECT owner FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw httpError(404, '项目不存在');
  if (project.owner !== req.actorName) {
    throw httpError(403, '项目结构与任务分解由项目负责人维护，你可以点检自己承担的任务并填写项目周报');
  }
}

/** 我提交、我评审（含流程中被点名的节点）、或知会我的需求；在项目里担了任务不等于参与这条需求 */
export function relatedRequirementMap(actorName) {
  const map = new Map();
  const rows = db
    .prepare('SELECT id, code, title, proposer, reviewer, reviewNotifiers, status FROM requirements')
    .all();
  for (const row of rows) {
    // 草稿只属于提出人，其他同事在提交评审前看不到
    if (row.status === 'draft' && row.proposer !== actorName) continue;
    if (row.proposer === actorName) map.set(row.id, '我提交的需求');
    else if (row.reviewer === actorName) map.set(row.id, '需求评审人');
    else if (safeJson(row.reviewNotifiers, []).includes(actorName)) map.set(row.id, '评审知会人');
  }
  const nodes = db
    .prepare("SELECT requirementId, reviewers FROM requirementReviewNodes WHERE reviewers != '[]'")
    .all();
  for (const node of nodes) {
    if (safeJson(node.reviewers, []).includes(actorName) && !map.has(node.requirementId)) {
      map.set(node.requirementId, '需求评审人');
    }
  }
  // 需求变更的评审人、知会人也算这条需求的参与方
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

/** 需求是审批载体，团队管理也只看自己参与的那几条 */
export function scopeRequirements(req, requirements) {
  const related = relatedRequirementMap(req.actorName);
  return requirements.filter((requirement) => related.has(requirement.id));
}

/** 这条需求立项到的项目归我负责或我承担任务，只用于详情可读，不进列表 */
function projectLinkedRequirementIds(actorName) {
  const projectIds = new Set(relatedProjectMap(actorName).keys());
  const ids = new Set();
  for (const row of db.prepare('SELECT id, projectId FROM requirements WHERE projectId IS NOT NULL').all()) {
    if (projectIds.has(row.projectId)) ids.add(row.id);
  }
  return ids;
}

export function assertRequirementVisible(req, requirementId) {
  const id = Number(requirementId);
  if (relatedRequirementMap(req.actorName).has(id)) return;
  if (projectLinkedRequirementIds(req.actorName).has(id)) return;
  throw httpError(403, '这条需求与你无关，仅可查看自己提交、自己评审或被知会的需求');
}

/** 我登记、我负责、或来自我参与项目的 Issue */
export function relatedIssueIds(actorName) {
  const projectIds = new Set(relatedProjectMap(actorName).keys());
  const ids = new Set();
  for (const row of db.prepare('SELECT id, owner, reporter, projectId FROM issues').all()) {
    if (row.owner === actorName || row.reporter === actorName || projectIds.has(row.projectId)) {
      ids.add(row.id);
    }
  }
  return ids;
}

export function scopeIssues(req, issues) {
  if (hasGlobalScope(req)) return issues;
  const ids = relatedIssueIds(req.actorName);
  return issues.filter((issue) => ids.has(issue.id));
}

export function assertIssueVisible(req, issueId) {
  if (hasGlobalScope(req)) return;
  if (relatedIssueIds(req.actorName).has(Number(issueId))) return;
  throw httpError(403, '这个 Issue 与你无关，仅可查看自己登记、自己负责或来自你参与项目的 Issue');
}

/** 我负责的台账、我登记的版本、以及我在评审链上的软件 */
export function relatedSoftwareIds(actorName) {
  const ids = new Set();
  for (const row of db.prepare('SELECT id, owner FROM controlSoftware').all()) {
    if (row.owner === actorName) ids.add(row.id);
  }
  for (const row of db.prepare('SELECT softwareId FROM softwareVersions WHERE operator = ?').all(actorName)) {
    if (row.softwareId) ids.add(row.softwareId);
  }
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

/** 版本评审同样是审批载体，不看全局 */
export function scopeSoftware(req, items) {
  const ids = relatedSoftwareIds(req.actorName);
  return items.filter((item) => ids.has(item.id));
}

export function assertSoftwareVisible(req, softwareId) {
  if (relatedSoftwareIds(req.actorName).has(Number(softwareId))) return;
  throw httpError(403, '这套工控软件不在你的范围内，仅可查看自己负责、自己登记版本或需要自己评审的软件');
}

/** 我发起的变更，以及我在审批链上（含已给结论）的变更 */
export function relatedChangeIds(actorName) {
  const ids = new Set();
  for (const row of db.prepare('SELECT id, applicant FROM projectChanges').all()) {
    if (row.applicant === actorName) ids.add(row.id);
  }
  for (const node of db.prepare('SELECT changeId, reviewer, reviewers FROM projectChangeNodes').all()) {
    if (node.reviewer === actorName || safeJson(node.reviewers, []).includes(actorName)) ids.add(node.changeId);
  }
  return ids;
}

export function assertChangeVisible(req, changeId) {
  if (relatedChangeIds(req.actorName).has(Number(changeId))) return;
  throw httpError(403, '这条变更申请与你无关，仅可查看自己发起或需要自己审批的变更');
}

export function scopeHint(req, subject) {
  const labels = {
    requirement: '仅显示与你相关的需求（你提交的、你评审的、以及知会你的）',
    issue: '仅显示与你相关的 Issue（你登记的、你负责的、以及来自你参与项目的）',
    software: '仅显示与你相关的工控软件（你负责的、你登记版本的、以及需要你评审的）'
  };
  if (!labels[subject]) return '';
  // 审批类数据对所有角色都是个人口径，只有 Issue 仍区分「查看全部」
  if (subject === 'issue' && hasGlobalScope(req)) return '';
  return labels[subject];
}
