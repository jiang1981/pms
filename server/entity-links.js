import { db } from './db.js';
import { safeJson } from './domain.js';
import {
  dataScopeOf,
  hasGlobalScope,
  relatedIssueIds,
  relatedProjectMap,
  relatedRequirementMap,
  relatedSoftwareIds
} from './data-scope.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { httpError } from './validate.js';

/**
 * P2d 统一可追溯链路（契约 traceability §5）：
 * - 不建通用边表，按实体类型注册 resolver，从现有外键/关系表解析相邻实体；
 * - depth=1 分页 + 分组计数，depth=2 图（≤50 节点 / ≤100 边）；
 * - 相邻实体不可见时不返回、不计数，根不可见与不存在统一 404。
 */

export const ENTITY_TYPES = [
  'requirement',
  'project',
  'task',
  'issue',
  'version',
  'milestone',
  'software',
  'approval'
];

const TYPE_SET = new Set(ENTITY_TYPES);
const TYPE_PRIORITY = {
  requirement: 0,
  project: 1,
  issue: 2,
  version: 3,
  milestone: 4,
  task: 5,
  software: 6,
  approval: 7
};
const MAX_NODES = 50;
const MAX_EDGES = 100;
const MAX_SIZE = 100;

function can(req, permission) {
  return Boolean(req.actor?.permissions?.includes(permission));
}

function isClosedProject(status) {
  return ['completed', 'aborted', 'archived'].includes(status);
}

function parseIds(value) {
  return Array.isArray(value) ? value : safeJson(value, []);
}

/** 请求级可见性集合；null 表示 all 档位（只校验存在性） */
function visibilityOf(req) {
  if (req.__traceVisibility) return req.__traceVisibility;
  const scope = dataScopeOf(req);
  const global = hasGlobalScope(req);
  const projectIds = global ? null : relatedProjectMap(req.actorName, scope, req.user?.departmentId ?? null);
  const issueIds = global ? null : relatedIssueIds(req.actorName, scope);
  const softwareIds = global ? null : relatedSoftwareIds(req.actorName, scope);
  let requirementIds = null;
  if (!global) {
    requirementIds = new Set(relatedRequirementMap(req.actorName, scope).keys());
    // 需求→项目反向补全与详情可读口径一致
    for (const row of db.prepare('SELECT id, projectId FROM requirements WHERE projectId IS NOT NULL').all()) {
      if (projectIds.has(Number(row.projectId))) requirementIds.add(Number(row.id));
    }
    for (const row of db.prepare('SELECT projectId, requirementId FROM projectRequirements').all()) {
      if (projectIds.has(Number(row.projectId))) requirementIds.add(Number(row.requirementId));
    }
  }
  req.__traceVisibility = { scope, global, projectIds, issueIds, softwareIds, requirementIds };
  return req.__traceVisibility;
}

function projectVisible(req, projectId) {
  if (projectId === null || projectId === undefined) return false;
  const visibility = visibilityOf(req);
  if (visibility.projectIds === null) {
    return Boolean(db.prepare('SELECT 1 FROM projects WHERE id = ?').get(Number(projectId)));
  }
  return visibility.projectIds.has(Number(projectId));
}

function requirementVisible(req, requirementId) {
  const visibility = visibilityOf(req);
  const row = db
    .prepare('SELECT id, status, proposer FROM requirements WHERE id = ?')
    .get(Number(requirementId));
  if (!row) return false;
  if (visibility.requirementIds === null) return true;
  return visibility.requirementIds.has(Number(requirementId));
}

function issueVisible(req, issueId) {
  const visibility = visibilityOf(req);
  if (visibility.issueIds === null) {
    return Boolean(db.prepare('SELECT 1 FROM issues WHERE id = ?').get(Number(issueId)));
  }
  return visibility.issueIds.has(Number(issueId));
}

function softwareVisible(req, softwareId) {
  const visibility = visibilityOf(req);
  if (!softwareId) return false;
  if (visibility.softwareIds === null) {
    return Boolean(db.prepare('SELECT 1 FROM controlSoftware WHERE id = ?').get(Number(softwareId)));
  }
  return visibility.softwareIds.has(Number(softwareId));
}

function versionVisible(req, versionId) {
  const row = db.prepare('SELECT id, softwareId, projectId FROM softwareVersions WHERE id = ?').get(Number(versionId));
  if (!row) return false;
  if (!softwareVisible(req, row.softwareId)) return false;
  if (row.projectId && !projectVisible(req, row.projectId)) {
    // 版本所属项目不可见时仍允许软件负责人查看，避免版本详情不可达
    return softwareVisible(req, row.softwareId);
  }
  return true;
}

function approvalVisible(req, approvalId) {
  const row = db.prepare('SELECT bizType, bizId, projectId FROM approvalInstances WHERE id = ?').get(Number(approvalId));
  if (!row) return false;
  if (visibilityOf(req).global) return true;
  if (row.projectId && projectVisible(req, row.projectId)) return true;
  if (row.bizType === 'requirement') return requirementVisible(req, row.bizId);
  if (row.bizType === 'project') return projectVisible(req, row.bizId);
  if (row.bizType === 'softwareVersion') return versionVisible(req, row.bizId);
  return false;
}

function targetVisible(req, type, row) {
  if (!row) return false;
  switch (type) {
    case 'requirement':
      return requirementVisible(req, row.id);
    case 'project':
      return projectVisible(req, row.id);
    case 'issue':
      return issueVisible(req, row.id);
    case 'task':
    case 'milestone':
      return Boolean(row.projectId) && projectVisible(req, row.projectId);
    case 'version':
      return versionVisible(req, row.id);
    case 'software':
      return softwareVisible(req, row.id);
    case 'approval':
      return approvalVisible(req, row.id);
    default:
      return false;
  }
}

function hrefOf(type, row) {
  switch (type) {
    case 'requirement':
      return `/requirements/${row.id}`;
    case 'project':
      return `/projects/${row.id}`;
    case 'task':
      return `/projects/${row.projectId}?tab=tasks&task=${row.id}`;
    case 'issue':
      return `/issues/${row.id}`;
    case 'version':
      return `/software/${row.softwareId}?version=${row.id}`;
    case 'milestone':
      return `/projects/${row.projectId}?tab=tasks&view=milestone&milestone=${row.id}`;
    case 'software':
      return `/software/${row.id}`;
    case 'approval':
      return `/reviews?instance=${row.id}`;
    default:
      return '';
  }
}

function summaryOf(type, row) {
  const base = { type, id: Number(row.id), href: hrefOf(type, row) };
  switch (type) {
    case 'requirement':
      return { ...base, code: row.code, title: row.title, status: row.status };
    case 'project':
      return { ...base, code: row.code, title: row.name, status: row.status };
    case 'task':
      return { ...base, code: null, title: row.title, status: row.status, projectId: row.projectId };
    case 'issue':
      return { ...base, code: row.code, title: row.title, status: row.status, projectId: row.projectId };
    case 'version':
      return {
        ...base,
        code: row.version,
        title: row.softwareName ? `${row.softwareName} · ${row.version}` : row.version,
        status: row.status,
        projectId: row.projectId ?? null
      };
    case 'milestone':
      return { ...base, code: null, title: row.name, status: row.status, projectId: row.projectId };
    case 'software':
      return { ...base, code: row.code, title: row.name, status: row.status };
    case 'approval':
      return { ...base, code: row.bizCode || null, title: row.title, status: row.status };
    default:
      return base;
  }
}

const TABLE_OF = {
  requirement: 'requirements',
  project: 'projects',
  task: 'tasks',
  issue: 'issues',
  version: 'softwareVersions',
  milestone: 'projectMilestones',
  software: 'controlSoftware',
  approval: 'approvalInstances'
};

function loadRows(type, ids) {
  const table = TABLE_OF[type];
  if (!table || !ids.length) return new Map();
  const placeholders = ids.map(() => '?').join(',');
  const rows =
    type === 'version'
      ? db
          .prepare(
            `SELECT v.*, s.name AS softwareName FROM softwareVersions v
             LEFT JOIN controlSoftware s ON s.id = v.softwareId WHERE v.id IN (${placeholders})`
          )
          .all(...ids)
      : db.prepare(`SELECT * FROM ${table} WHERE id IN (${placeholders})`).all(...ids);
  return new Map(rows.map((row) => [Number(row.id), row]));
}

function link(relation, direction, type, id, meta = {}) {
  return { relation, direction, type, id: Number(id), meta };
}

/** 各实体类型的相邻关系解析：direction 以「根实体作为起点」标注 */
const RESOLVERS = {
  requirement(row) {
    const out = [];
    const projectIds = new Set();
    for (const linkRow of db
      .prepare('SELECT projectId, isPrimary FROM projectRequirements WHERE requirementId = ?')
      .all(row.id)) {
      projectIds.add(Number(linkRow.projectId));
      out.push(link('projectRequirement', 'in', 'project', linkRow.projectId, { isPrimary: Boolean(linkRow.isPrimary) }));
    }
    for (const legacy of db
      .prepare('SELECT id, requirementId, mergedRequirementIds FROM projects WHERE requirementId = ? OR mergedRequirementIds != ?')
      .all(row.id, '[]')) {
      if (projectIds.has(Number(legacy.id))) continue;
      const ids = [Number(legacy.requirementId), ...parseIds(legacy.mergedRequirementIds).map(Number)];
      if (!ids.includes(Number(row.id))) continue;
      projectIds.add(Number(legacy.id));
      out.push(link('projectRequirement', 'in', 'project', legacy.id, { legacy: true }));
    }
    for (const issue of db.prepare('SELECT id FROM issues WHERE requirementId = ?').all(row.id)) {
      out.push(link('issueRequirement', 'in', 'issue', issue.id));
    }
    if (row.softwareVersionId) out.push(link('requirementVersion', 'out', 'version', row.softwareVersionId));
    for (const approval of db
      .prepare("SELECT id FROM approvalInstances WHERE bizType = 'requirement' AND bizId = ?")
      .all(row.id)) {
      out.push(link('requirementApproval', 'out', 'approval', approval.id));
    }
    return out;
  },
  project(row) {
    const out = [];
    const requirementIds = new Set();
    for (const linkRow of db
      .prepare('SELECT requirementId, isPrimary FROM projectRequirements WHERE projectId = ?')
      .all(row.id)) {
      requirementIds.add(Number(linkRow.requirementId));
      out.push(
        link('projectRequirement', 'out', 'requirement', linkRow.requirementId, {
          isPrimary: Boolean(linkRow.isPrimary)
        })
      );
    }
    for (const legacyId of [row.requirementId, ...parseIds(row.mergedRequirementIds).map(Number)]) {
      const id = Number(legacyId);
      if (!Number.isInteger(id) || id <= 0 || requirementIds.has(id)) continue;
      if (!db.prepare('SELECT 1 FROM requirements WHERE id = ?').get(id)) continue;
      requirementIds.add(id);
      out.push(link('projectRequirement', 'out', 'requirement', id, { legacy: true }));
    }
    for (const issue of db.prepare('SELECT id FROM issues WHERE projectId = ?').all(row.id)) {
      out.push(link('projectIssue', 'out', 'issue', issue.id));
    }
    for (const version of db.prepare('SELECT id FROM softwareVersions WHERE projectId = ?').all(row.id)) {
      out.push(link('projectVersion', 'out', 'version', version.id));
    }
    for (const milestone of db.prepare('SELECT id FROM projectMilestones WHERE projectId = ?').all(row.id)) {
      out.push(link('projectMilestone', 'out', 'milestone', milestone.id));
    }
    for (const task of db
      .prepare('SELECT id FROM tasks WHERE projectId = ? AND parentId IS NULL ORDER BY sortOrder, id')
      .all(row.id)) {
      out.push(link('projectTask', 'out', 'task', task.id));
    }
    for (const approval of db
      .prepare("SELECT id FROM approvalInstances WHERE (bizType = 'project' AND bizId = ?) OR projectId = ?")
      .all(row.id, row.id)) {
      out.push(link('projectApproval', 'out', 'approval', approval.id));
    }
    return out;
  },
  task(row) {
    const out = [link('projectTask', 'in', 'project', row.projectId, { role: 'project' })];
    if (row.milestoneId) out.push(link('taskMilestone', 'in', 'milestone', row.milestoneId));
    for (const issue of db.prepare('SELECT id FROM issues WHERE taskId = ?').all(row.id)) {
      out.push(link('issueTask', 'in', 'issue', issue.id));
    }
    return out;
  },
  issue(row) {
    const out = [];
    if (row.projectId) out.push(link('projectIssue', 'in', 'project', row.projectId));
    if (row.requirementId) out.push(link('issueRequirement', 'out', 'requirement', row.requirementId));
    if (row.taskId) out.push(link('issueTask', 'out', 'task', row.taskId));
    if (row.softwareVersionId) out.push(link('issueVersion', 'out', 'version', row.softwareVersionId));
    return out;
  },
  version(row) {
    const out = [];
    if (row.softwareId) out.push(link('versionSoftware', 'out', 'software', row.softwareId));
    if (row.projectId) out.push(link('projectVersion', 'in', 'project', row.projectId));
    for (const requirement of db
      .prepare('SELECT id FROM requirements WHERE softwareVersionId = ?')
      .all(row.id)) {
      out.push(link('requirementVersion', 'in', 'requirement', requirement.id));
    }
    for (const issue of db.prepare('SELECT id FROM issues WHERE softwareVersionId = ?').all(row.id)) {
      out.push(link('issueVersion', 'in', 'issue', issue.id));
    }
    for (const approval of db
      .prepare("SELECT id FROM approvalInstances WHERE bizType = 'softwareVersion' AND bizId = ?")
      .all(row.id)) {
      out.push(link('versionApproval', 'out', 'approval', approval.id));
    }
    return out;
  },
  milestone(row) {
    const out = [link('projectMilestone', 'in', 'project', row.projectId)];
    for (const task of db.prepare('SELECT id FROM tasks WHERE milestoneId = ?').all(row.id)) {
      out.push(link('taskMilestone', 'out', 'task', task.id));
    }
    return out;
  },
  software(row) {
    const out = [];
    for (const version of db
      .prepare('SELECT id FROM softwareVersions WHERE softwareId = ? ORDER BY id DESC')
      .all(row.id)) {
      out.push(link('versionSoftware', 'in', 'version', version.id));
    }
    return out;
  },
  approval(row) {
    const type = row.bizType === 'softwareVersion' ? 'version' : row.bizType;
    if (!TYPE_SET.has(type)) return [];
    const relation =
      type === 'requirement'
        ? 'requirementApproval'
        : type === 'project'
          ? 'projectApproval'
          : 'versionApproval';
    return [link(relation, 'in', type, row.bizId)];
  }
};

function resolveNeighbors(type, row) {
  const resolver = RESOLVERS[type];
  if (!resolver) return [];
  return resolver(row);
}

/** 相邻关系 → 可见、带摘要的链接列表（保留 relation/direction/meta） */
function resolveVisible(req, type, row, filters = {}) {
  const neighbors = resolveNeighbors(type, row);
  const idsByType = new Map();
  for (const item of neighbors) {
    if (filters.types && !filters.types.includes(item.type)) continue;
    if (filters.direction && filters.direction !== 'both' && item.direction !== filters.direction) continue;
    const list = idsByType.get(item.type) || [];
    if (!list.includes(item.id)) list.push(item.id);
    idsByType.set(item.type, list);
  }
  const rowsByType = new Map();
  for (const [targetType, ids] of idsByType) rowsByType.set(targetType, loadRows(targetType, ids));
  return neighbors
    .filter((item) => {
      if (filters.types && !filters.types.includes(item.type)) return false;
      if (filters.direction && filters.direction !== 'both' && item.direction !== filters.direction) return false;
      return targetVisible(req, item.type, rowsByType.get(item.type)?.get(item.id));
    })
    .map((item) => ({
      ...summaryOf(item.type, rowsByType.get(item.type).get(item.id)),
      relation: item.relation,
      direction: item.direction,
      meta: item.meta
    }));
}

function parseTypes(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const list = String(raw)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (const item of list) {
    if (!TYPE_SET.has(item)) {
      throw httpError(400, `不支持的实体类型：${item}`, { code: 'INVALID_ARGUMENT', field: 'types' });
    }
  }
  return list;
}

function parseDirection(raw) {
  const value = String(raw || 'both');
  if (!['out', 'in', 'both'].includes(value)) {
    throw httpError(400, 'direction 只支持 out/in/both', { code: 'INVALID_ARGUMENT', field: 'direction' });
  }
  return value;
}

function normalizeType(type) {
  const value = String(type || '');
  if (!TYPE_SET.has(value)) {
    throw httpError(400, `不支持的实体类型：${type || '空'}`, { code: 'LINK_TYPE_INVALID' });
  }
  return value;
}

function loadRoot(req, type, id) {
  normalizeType(type);
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) {
    throw httpError(404, '实体不存在或不可见', { code: 'ENTITY_NOT_FOUND' });
  }
  const rows = loadRows(type, [numeric]);
  const row = rows.get(numeric);
  if (!row || !targetVisible(req, type, row)) {
    throw httpError(404, '实体不存在或不可见', { code: 'ENTITY_NOT_FOUND' });
  }
  return row;
}

function permissionsFor(req, type) {
  if (type === 'project') {
    return {
      canLink: can(req, 'project:settings') || hasGlobalScope(req),
      canUnlink: can(req, 'project:settings') || hasGlobalScope(req)
    };
  }
  if (type === 'issue') {
    return { canLink: can(req, 'issue:update'), canUnlink: can(req, 'issue:update') };
  }
  if (type === 'requirement') {
    return { canLink: can(req, 'project:settings'), canUnlink: can(req, 'project:settings') };
  }
  return { canLink: false, canUnlink: false };
}

function sortLinks(links) {
  return [...links].sort(
    (a, b) =>
      (TYPE_PRIORITY[a.type] ?? 9) - (TYPE_PRIORITY[b.type] ?? 9) ||
      Number(b.meta?.isPrimary || 0) - Number(a.meta?.isPrimary || 0) ||
      a.id - b.id
  );
}

export function buildEntityLinks(req, type, id, query = {}) {
  const depth = Number(query.depth || 1);
  if (![1, 2].includes(depth)) {
    throw httpError(400, 'depth 只支持 1 或 2', { code: 'INVALID_ARGUMENT', field: 'depth' });
  }
  const rootRow = loadRoot(req, type, id);
  const types = parseTypes(query.types);
  const direction = parseDirection(query.direction);
  const root = summaryOf(type, rootRow);

  if (depth === 2) {
    const filters = { types, direction };
    const nodes = new Map();
    const edges = [];
    let truncated = false;
    const first = sortLinks(resolveVisible(req, type, rootRow, filters));
    const queue = [];
    for (const item of first) {
      const key = `${item.type}:${item.id}`;
      if (nodes.has(key)) continue;
      if (nodes.size >= MAX_NODES) {
        truncated = true;
        break;
      }
      nodes.set(key, { ...summaryOf(item.type, loadRows(item.type, [item.id]).get(item.id)), depth: 1 });
      edges.push({ from: `${type}:${root.id}`, to: key, relation: item.relation });
      queue.push(item);
    }
    for (const item of queue) {
      if (nodes.size >= MAX_NODES || edges.length >= MAX_EDGES) {
        truncated = true;
        break;
      }
      const row = loadRows(item.type, [item.id]).get(item.id);
      if (!row) continue;
      const second = resolveVisible(req, item.type, row, { types, direction });
      for (const child of second) {
        const key = `${child.type}:${child.id}`;
        if (key === `${type}:${root.id}`) continue;
        if (nodes.size >= MAX_NODES || edges.length >= MAX_EDGES) {
          truncated = true;
          break;
        }
        if (!nodes.has(key)) {
          nodes.set(key, { ...summaryOf(child.type, loadRows(child.type, [child.id]).get(child.id)), depth: 2 });
        }
        const from = `${item.type}:${item.id}`;
        if (!edges.some((edge) => edge.from === from && edge.to === key)) {
          edges.push({ from, to: key, relation: child.relation });
        }
      }
    }
    return {
      root,
      nodes: [...nodes.values()],
      edges,
      truncated,
      limits: { maxNodes: MAX_NODES, maxEdges: MAX_EDGES }
    };
  }

  const all = sortLinks(resolveVisible(req, type, rootRow, { types, direction }));
  const size = Math.min(Math.max(Number(query.size) || 20, 1), MAX_SIZE);
  const page = Math.max(Number(query.page) || 1, 1);
  const start = (page - 1) * size;
  const items = all.slice(start, start + size);
  const includeCounts = String(query.includeCounts ?? '1') !== '0';
  const groups = [];
  if (includeCounts) {
    const counts = new Map();
    for (const item of all) counts.set(item.type, (counts.get(item.type) || 0) + 1);
    for (const [groupType, count] of [...counts.entries()].sort(
      (a, b) => (TYPE_PRIORITY[a[0]] ?? 9) - (TYPE_PRIORITY[b[0]] ?? 9)
    )) {
      groups.push({ type: groupType, count });
    }
  }
  return {
    root,
    links: items,
    groups,
    total: all.length,
    page,
    size,
    truncated: start + items.length < all.length,
    permissions: permissionsFor(req, type),
    generatedAt: new Date().toISOString()
  };
}

/* ------------------------------------------------------------------ */
/* 写关系：白名单 + 双写旧列 + 审计/事件                                */
/* ------------------------------------------------------------------ */

const WRITE_RELATIONS = {
  projectRequirement: { from: 'project', to: 'requirement' },
  issueRequirement: { from: 'issue', to: 'requirement' },
  issueTask: { from: 'issue', to: 'task' },
  issueVersion: { from: 'issue', to: 'version' },
  requirementVersion: { from: 'requirement', to: 'version' }
};

function assertWritable(req, type) {
  if (type === 'project' && (can(req, 'project:settings') || hasGlobalScope(req))) return;
  if (type === 'issue' && can(req, 'issue:update')) return;
  if (type === 'requirement' && can(req, 'project:settings')) return;
  throw httpError(403, '没有维护链路的权限', { code: 'FORBIDDEN' });
}

function syncLegacyProjectRequirement(projectId, requirementId, linked, isPrimary) {
  const project = db.prepare('SELECT requirementId, mergedRequirementIds FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) return;
  if (isPrimary) {
    db.prepare('UPDATE projects SET requirementId = ?, updatedAt = ? WHERE id = ?').run(
      requirementId,
      new Date().toISOString(),
      Number(projectId)
    );
    return;
  }
  const merged = parseIds(project.mergedRequirementIds).map(Number);
  const next = linked
    ? Array.from(new Set([...merged, Number(requirementId)]))
    : merged.filter((id) => id !== Number(requirementId));
  db.prepare('UPDATE projects SET mergedRequirementIds = ?, updatedAt = ? WHERE id = ?').run(
    JSON.stringify(next),
    new Date().toISOString(),
    Number(projectId)
  );
}

function linkExists(relation, sourceId, targetId) {
  switch (relation) {
    case 'projectRequirement':
      return Boolean(
        db
          .prepare('SELECT id FROM projectRequirements WHERE projectId = ? AND requirementId = ?')
          .get(Number(sourceId), Number(targetId))
      );
    case 'issueRequirement':
      return (
        Number(db.prepare('SELECT requirementId FROM issues WHERE id = ?').get(Number(sourceId))?.requirementId) ===
        Number(targetId)
      );
    case 'issueTask':
      return (
        Number(db.prepare('SELECT taskId FROM issues WHERE id = ?').get(Number(sourceId))?.taskId) === Number(targetId)
      );
    case 'issueVersion':
      return (
        Number(db.prepare('SELECT softwareVersionId FROM issues WHERE id = ?').get(Number(sourceId))?.softwareVersionId) ===
        Number(targetId)
      );
    case 'requirementVersion':
      return (
        Number(db.prepare('SELECT softwareVersionId FROM requirements WHERE id = ?').get(Number(sourceId))?.softwareVersionId) ===
        Number(targetId)
      );
    default:
      return false;
  }
}

export function createEntityLink(req, type, id, body = {}) {
  normalizeType(type);
  const relation = String(body.relation || '');
  const spec = WRITE_RELATIONS[relation];
  if (!spec || spec.from !== type) {
    throw httpError(400, '该实体对不支持通过链路接口建立关系', { code: 'LINK_NOT_ALLOWED' });
  }
  const rootRow = loadRoot(req, type, id);
  const targetId = Number(body.targetId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw httpError(400, '请指定目标实体', { code: 'INVALID_ARGUMENT', field: 'targetId' });
  }
  if (String(body.targetType || spec.to) !== spec.to) {
    throw httpError(400, '目标类型与关系不匹配', { code: 'LINK_NOT_ALLOWED' });
  }
  const targetRow = loadRows(spec.to, [targetId]).get(targetId);
  if (!targetRow || !targetVisible(req, spec.to, targetRow)) {
    throw httpError(404, '目标实体不存在或不可见', { code: 'LINK_TARGET_NOT_FOUND' });
  }
  assertWritable(req, type);
  if (linkExists(relation, rootRow.id, targetId)) {
    throw httpError(409, '关系已存在', { code: 'LINK_EXISTS' });
  }

  const now = new Date().toISOString();
  const note = String(body.note || '').slice(0, 200);
  if (relation === 'projectRequirement') {
    if (!['approved', 'converted', 'completed'].includes(targetRow.status)) {
      throw httpError(409, '需求当前状态不允许关联项目', { code: 'REQUIREMENT_STATUS_INVALID' });
    }
    const isPrimary = Boolean(body.isPrimary);
    if (isPrimary) {
      db.prepare('UPDATE projectRequirements SET isPrimary = 0, updatedAt = ? WHERE projectId = ?').run(now, rootRow.id);
    }
    const result = db
      .prepare(
        `INSERT INTO projectRequirements (projectId, requirementId, isPrimary, linkedBy, note, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(rootRow.id, targetId, isPrimary ? 1 : 0, req.actorName, note, now, now);
    syncLegacyProjectRequirement(rootRow.id, targetId, true, isPrimary);
    db.prepare('UPDATE requirements SET projectId = ?, updatedAt = ? WHERE id = ?').run(rootRow.id, now, targetId);
    auditWrite({
      ...req.auditContext,
      action: 'link_project_requirement',
      entityType: 'project',
      entityId: String(rootRow.id),
      detail: `关联需求 ${targetRow.code}`
    });
    emitActivity({
      scopeType: 'project',
      scopeId: String(rootRow.id),
      projectId: rootRow.id,
      type: 'project.requirement_linked',
      actor: req.actorName,
      actorType: 'user',
      payload: { target: { type: 'requirement', id: targetId, code: targetRow.code, title: targetRow.title }, isPrimary },
      createdAt: now
    });
    return { id: result.lastInsertRowid, relation, targetType: spec.to, targetId };
  }

  const column =
    relation === 'issueRequirement'
      ? 'requirementId'
      : relation === 'issueTask'
        ? 'taskId'
        : relation === 'issueVersion'
          ? 'softwareVersionId'
          : 'softwareVersionId';
  const table = type === 'issue' ? 'issues' : 'requirements';
  db.prepare(`UPDATE ${table} SET ${column} = ?, updatedAt = ? WHERE id = ?`).run(targetId, now, rootRow.id);
  if (type === 'issue') {
    auditWrite({
      ...req.auditContext,
      action: 'link_issue_entity',
      entityType: 'issue',
      entityId: String(rootRow.id),
      detail: `关联 ${spec.to} #${targetId}`
    });
    emitActivity({
      scopeType: 'issue',
      scopeId: String(rootRow.id),
      projectId: rootRow.projectId ?? null,
      type: 'issue.linked',
      actor: req.actorName,
      actorType: 'user',
      payload: { target: { type: spec.to, id: targetId }, field: column },
      createdAt: now
    });
  } else {
    auditWrite({
      ...req.auditContext,
      action: 'link_requirement_version',
      entityType: 'requirement',
      entityId: String(rootRow.id),
      detail: `关联版本 #${targetId}`
    });
    emitActivity({
      scopeType: 'requirement',
      scopeId: String(rootRow.id),
      type: 'requirement.version_linked',
      actor: req.actorName,
      actorType: 'user',
      payload: { target: { type: 'version', id: targetId } },
      createdAt: now
    });
  }
  return { relation, targetType: spec.to, targetId };
}

function parseLinkId(linkId) {
  const raw = String(linkId || '');
  const relation = raw.split(':')[0];
  if (!WRITE_RELATIONS[relation]) return null;
  return relation;
}

export function deleteEntityLink(req, type, id, linkId) {
  normalizeType(type);
  const relation = parseLinkId(linkId);
  if (!relation) {
    throw httpError(400, '链路标识不合法', { code: 'LINK_NOT_ALLOWED' });
  }
  const parts = String(linkId).split(':');
  const targetType = parts[1] || WRITE_RELATIONS[relation].to;
  const targetId = Number(parts[2]);
  const spec = WRITE_RELATIONS[relation];
  if (spec.from !== type || spec.to !== targetType || !Number.isInteger(targetId)) {
    throw httpError(400, '链路标识与实体不匹配', { code: 'LINK_NOT_ALLOWED' });
  }
  const rootRow = loadRoot(req, type, id);
  assertWritable(req, type);
  const now = new Date().toISOString();

  if (relation === 'projectRequirement') {
    const row = db
      .prepare('SELECT * FROM projectRequirements WHERE projectId = ? AND requirementId = ?')
      .get(rootRow.id, targetId);
    if (!row) return null;
    if (isClosedProject(rootRow.status)) {
      throw httpError(409, '项目已结束，不能解除需求关系', { code: 'PROJECT_CLOSED' });
    }
    const others = db
      .prepare('SELECT requirementId FROM projectRequirements WHERE projectId = ? AND requirementId != ?')
      .all(rootRow.id, targetId);
    if (Number(row.isPrimary) === 1 && others.length > 0) {
      throw httpError(409, '请先指定新的主需求，再解除当前主需求', { code: 'PRIMARY_REQUIREMENT_REQUIRED' });
    }
    db.prepare('DELETE FROM projectRequirements WHERE id = ?').run(row.id);
    if (Number(row.isPrimary) === 1) {
      db.prepare('UPDATE projects SET requirementId = NULL, updatedAt = ? WHERE id = ?').run(now, rootRow.id);
    } else {
      syncLegacyProjectRequirement(rootRow.id, targetId, false, false);
    }
    auditWrite({
      ...req.auditContext,
      action: 'unlink_project_requirement',
      entityType: 'project',
      entityId: String(rootRow.id),
      detail: `解除需求 #${targetId}`
    });
    emitActivity({
      scopeType: 'project',
      scopeId: String(rootRow.id),
      projectId: rootRow.id,
      type: 'project.requirement_unlinked',
      actor: req.actorName,
      actorType: 'user',
      payload: { target: { type: 'requirement', id: targetId } },
      createdAt: now
    });
    return { relation, targetType, targetId };
  }

  if (relation === 'requirementVersion') {
    db.prepare('UPDATE requirements SET softwareVersionId = NULL, updatedAt = ? WHERE id = ? AND softwareVersionId = ?').run(
      now,
      rootRow.id,
      targetId
    );
    auditWrite({
      ...req.auditContext,
      action: 'unlink_requirement_version',
      entityType: 'requirement',
      entityId: String(rootRow.id),
      detail: `解除版本 #${targetId}`
    });
    emitActivity({
      scopeType: 'requirement',
      scopeId: String(rootRow.id),
      type: 'requirement.version_unlinked',
      actor: req.actorName,
      actorType: 'user',
      payload: { target: { type: 'version', id: targetId } },
      createdAt: now
    });
    return { relation, targetType, targetId };
  }

  const column =
    relation === 'issueRequirement' ? 'requirementId' : relation === 'issueTask' ? 'taskId' : 'softwareVersionId';
  db.prepare(`UPDATE issues SET ${column} = NULL, updatedAt = ? WHERE id = ? AND ${column} = ?`).run(
    now,
    rootRow.id,
    targetId
  );
  auditWrite({
    ...req.auditContext,
    action: 'unlink_issue_entity',
    entityType: 'issue',
    entityId: String(rootRow.id),
    detail: `解除 ${targetType} #${targetId}`
  });
  emitActivity({
    scopeType: 'issue',
    scopeId: String(rootRow.id),
    projectId: rootRow.projectId ?? null,
    type: 'issue.unlinked',
    actor: req.actorName,
    actorType: 'user',
    payload: { target: { type: targetType, id: targetId }, field: column },
    createdAt: now
  });
  return { relation, targetType, targetId };
}

/* ------------------------------------------------------------------ */
/* 项目需求关系（契约 §3.3 D4–D6）                                     */
/* ------------------------------------------------------------------ */

export function listProjectRequirements(req, projectId) {
  loadRoot(req, 'project', projectId);
  const id = Number(projectId);
  const project = db.prepare('SELECT requirementId, mergedRequirementIds FROM projects WHERE id = ?').get(id);
  const rows = db
    .prepare(
      `SELECT pr.requirementId, pr.isPrimary, pr.linkedBy, pr.note, pr.createdAt,
              r.code, r.title, r.status, r.proposer, r.expectedDate
       FROM projectRequirements pr JOIN requirements r ON r.id = pr.requirementId
       WHERE pr.projectId = ? ORDER BY pr.isPrimary DESC, pr.id`
    )
    .all(id);
  const legacyMerged = parseIds(project?.mergedRequirementIds).map(Number);
  const tableIds = new Set(rows.map((row) => Number(row.requirementId)));
  const legacyIds = new Set([
    ...(Number(project?.requirementId) ? [Number(project.requirementId)] : []),
    ...legacyMerged
  ]);
  const legacy = {
    requirementId: project?.requirementId ?? null,
    mergedRequirementIds: legacyMerged,
    inSync:
      tableIds.size === legacyIds.size &&
      [...tableIds].every((requirementId) => legacyIds.has(requirementId)) &&
      rows.every((row) => {
        const id = Number(row.requirementId);
        if (Number(project?.requirementId) === id) return Number(row.isPrimary) === 1;
        return Number(row.isPrimary) === 0 && legacyMerged.includes(id);
      })
  };
  return {
    items: rows.map((row) => ({
      requirementId: Number(row.requirementId),
      code: row.code,
      title: row.title,
      status: row.status,
      isPrimary: Number(row.isPrimary) === 1,
      proposer: row.proposer,
      expectedDate: row.expectedDate || null,
      linkedBy: row.linkedBy || '',
      note: row.note || '',
      createdAt: row.createdAt
    })),
    primaryRequirementId: rows.find((row) => Number(row.isPrimary) === 1)?.requirementId ?? null,
    legacy,
    permissions: {
      canLink: can(req, 'project:settings') || hasGlobalScope(req),
      canUnlink: can(req, 'project:settings') || hasGlobalScope(req)
    }
  };
}

export function addProjectRequirement(req, projectId, body = {}) {
  const root = loadRoot(req, 'project', projectId);
  assertWritable(req, 'project');
  return createEntityLink(req, 'project', root.id, {
    relation: 'projectRequirement',
    targetType: 'requirement',
    targetId: body.requirementId,
    isPrimary: Boolean(body.isPrimary),
    note: body.note
  });
}

export function removeProjectRequirement(req, projectId, requirementId) {
  const root = loadRoot(req, 'project', projectId);
  return deleteEntityLink(req, 'project', root.id, `projectRequirement:requirement:${requirementId}`);
}

/* ------------------------------------------------------------------ */
/* Issue 关联字段校验（契约 §4.2）                                      */
/* ------------------------------------------------------------------ */

export function validateIssueLinks(req, input = {}, existing = null) {
  const value = (field) => (input[field] === undefined ? (existing?.[field] ?? null) : input[field]);
  const rawProject = value('projectId');
  let projectId = rawProject === null || rawProject === '' ? null : Number(rawProject);
  const rawRequirement = value('requirementId');
  const requirementId =
    rawRequirement === null || rawRequirement === '' || rawRequirement === undefined ? null : Number(rawRequirement);
  const rawTask = value('taskId');
  const taskId = rawTask === null || rawTask === '' || rawTask === undefined ? null : Number(rawTask);
  const rawVersion = value('softwareVersionId');
  const softwareVersionId =
    rawVersion === null || rawVersion === '' || rawVersion === undefined ? null : Number(rawVersion);

  if (requirementId) {
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirementId);
    if (!requirement || !requirementVisible(req, requirementId)) {
      throw httpError(404, '关联需求不存在或不可见', { code: 'LINK_TARGET_NOT_FOUND' });
    }
    if (projectId) {
      const linkedToProject =
        db
          .prepare('SELECT 1 FROM projectRequirements WHERE projectId = ? AND requirementId = ?')
          .get(projectId, requirementId) ||
        Number(
          db.prepare('SELECT requirementId FROM projects WHERE id = ?').get(projectId)?.requirementId
        ) === requirementId ||
        parseIds(
          db.prepare('SELECT mergedRequirementIds FROM projects WHERE id = ?').get(projectId)?.mergedRequirementIds
        )
          .map(Number)
          .includes(requirementId);
      if (!linkedToProject) {
        throw httpError(400, '需求尚未关联该项目', { code: 'ISSUE_LINK_PROJECT_MISMATCH' });
      }
    }
  }
  if (taskId) {
    const task = db.prepare('SELECT id, projectId FROM tasks WHERE id = ?').get(taskId);
    if (!task || !projectVisible(req, task.projectId)) {
      throw httpError(404, '关联任务不存在或不可见', { code: 'LINK_TARGET_NOT_FOUND' });
    }
    if (!projectId) projectId = Number(task.projectId);
    else if (Number(task.projectId) !== Number(projectId)) {
      throw httpError(400, '任务不属于所选项目', { code: 'ISSUE_LINK_PROJECT_MISMATCH' });
    }
  }
  if (softwareVersionId) {
    const version = db
      .prepare('SELECT id, softwareId, projectId FROM softwareVersions WHERE id = ?')
      .get(softwareVersionId);
    if (!version || !softwareVisible(req, version.softwareId)) {
      throw httpError(404, '关联版本不存在或不可见', { code: 'LINK_TARGET_NOT_FOUND' });
    }
  }
  return { projectId, requirementId, taskId, softwareVersionId };
}
