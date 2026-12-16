import { db } from './db.js';
import { daysBetween, toDateStr } from './date.js';
import { isProjectClosed, PROJECT_STATUS, safeJson, viewProject } from './domain.js';
import { projectCoverageMap } from './daily-report.js';
import { computeProjectHealthBatch } from './health.js';
import {
  assertDepartmentAllowed,
  canViewAllProjects,
  dataScopeOf,
  hasGlobalScope,
  relatedChangeIds,
  relatedProjectMap
} from './data-scope.js';
import { deriveProjectSubState, healthAlignedState } from './project-lifecycle.js';
import { rollupProject } from './work-progress.js';
import { httpError } from './validate.js';

/**
 * 项目列表查询层（P1）：
 * - 参数校验与错误码集中在 parseListQuery；
 * - 可见性先按 dataScope 收敛，再叠加筛选，保证「我的」视图不扩大范围；
 * - 健康度按需批量计算：只有 attention 排序、risk 视图、health 筛选与当前页需要完整结果。
 */

const SORT_KEYS = ['attention', 'updatedAt', 'createdAt', 'dueDate', 'progress', 'name', 'owner', 'priority'];
const PRIORITY_KEYS = ['P0', 'P1', 'P2', 'P3'];
const HEALTH_TONES = ['success', 'warning', 'danger', 'neutral', 'info'];
const MINE_KEYS = ['owner', 'involved', 'approvals', 'risk'];
const ARCHIVED_KEYS = ['0', '1', 'all'];
const STATUS_KEYS = Object.keys(PROJECT_STATUS);
const BOARD_STATUS_ORDER = ['planning', 'in_progress', 'on_hold', 'aborted', 'completed'];

/** P1 接口统一的错误信封；code 必填，field/details 可选。 */
export function queryError(status, code, message, extra = {}) {
  const error = httpError(status, message);
  error.code = code;
  if (extra.field) error.field = extra.field;
  if (extra.details) error.details = extra.details;
  return error;
}

function splitList(value) {
  return String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function hasValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

/** 带任一 P1 新参数或 page 时进入分页模式；只带 status 的旧链接仍走旧响应。 */
export function isPagedQuery(query = {}) {
  if (hasValue(query.page)) return true;
  return ['size', 'view', 'mine', 'owner', 'priority', 'health', 'archived', 'sort', 'order', 'groupBy', 'limit'].some(
    (key) => hasValue(query[key])
  ) || hasValue(query.q);
}

function parseInteger(value, { field, code, min, max, fallback }) {
  if (!hasValue(value)) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw queryError(400, code, `${field} 取值不合法，应在 ${min}–${max} 之间`, { field });
  }
  return parsed;
}

function defaultOrder(sort) {
  if (sort === 'updatedAt' || sort === 'createdAt' || sort === 'progress' || sort === 'attention') return 'desc';
  return 'asc';
}

/** 解析并校验列表/看板共用的查询参数。 */
export function parseListQuery(raw = {}, { board = false } = {}) {
  if (hasValue(raw.view) && String(raw.view) !== 'summary') {
    throw queryError(400, 'INVALID_VIEW', 'view 目前只支持 summary', { field: 'view' });
  }

  const status = splitList(raw.status);
  const invalidStatus = status.find((item) => !STATUS_KEYS.includes(item));
  if (invalidStatus) {
    throw queryError(400, 'INVALID_STATUS', `项目状态 ${invalidStatus} 不合法`, { field: 'status' });
  }

  const priority = splitList(raw.priority);
  const invalidPriority = priority.find((item) => !PRIORITY_KEYS.includes(item));
  if (invalidPriority) {
    throw queryError(400, 'INVALID_PRIORITY', `优先级 ${invalidPriority} 不合法`, { field: 'priority' });
  }

  const health = splitList(raw.health);
  const invalidHealth = health.find((item) => !HEALTH_TONES.includes(item));
  if (invalidHealth) {
    throw queryError(400, 'INVALID_HEALTH', `健康色调 ${invalidHealth} 不合法`, { field: 'health' });
  }

  let mine = String(raw.mine ?? '').trim();
  if (mine === '1') mine = 'involved';
  if (mine && !MINE_KEYS.includes(mine)) {
    throw queryError(400, 'INVALID_MINE', 'mine 只支持 owner / involved / approvals / risk', { field: 'mine' });
  }

  const archived = String(raw.archived ?? '0').trim() || '0';
  if (!ARCHIVED_KEYS.includes(archived)) {
    throw queryError(400, 'INVALID_ARGUMENT', 'archived 只支持 0 / 1 / all', { field: 'archived' });
  }

  const rawQ = String(raw.q ?? '').trim();
  if (rawQ.length > 100) {
    throw queryError(400, 'INVALID_ARGUMENT', '搜索关键词最多 100 个字符', { field: 'q' });
  }
  const keywords = rawQ
    .split('|')
    .map((word) => word.trim())
    .filter(Boolean);
  if (keywords.length > 5) {
    throw queryError(400, 'INVALID_ARGUMENT', '搜索关键词最多 5 个', { field: 'q' });
  }

  const sort = String(raw.sort ?? 'attention').trim() || 'attention';
  if (!SORT_KEYS.includes(sort)) {
    throw queryError(400, 'INVALID_SORT', `排序字段 ${sort} 不合法`, { field: 'sort' });
  }

  const order = String(raw.order ?? defaultOrder(sort)).trim() || defaultOrder(sort);
  if (order !== 'asc' && order !== 'desc') {
    throw queryError(400, 'INVALID_ORDER', '排序方向只支持 asc / desc', { field: 'order' });
  }

  const page = parseInteger(raw.page, {
    field: 'page',
    code: 'INVALID_PAGE',
    min: 1,
    max: 100000,
    fallback: 1
  });
  const size = parseInteger(raw.size, {
    field: 'size',
    code: 'INVALID_SIZE',
    min: 1,
    max: 100,
    fallback: 24
  });

  // departmentId 只做格式校验，越权判定交给 assertDepartmentAllowed（需要 req 上下文的 dataScope）
  const departmentId = parseInteger(raw.departmentId, {
    field: 'departmentId',
    code: 'INVALID_ARGUMENT',
    min: 1,
    max: 1000000,
    fallback: null
  });

  if (board) {
    const groupBy = String(raw.groupBy ?? 'status').trim() || 'status';
    if (groupBy !== 'status') {
      throw queryError(400, 'INVALID_ARGUMENT', 'groupBy 目前只支持 status', { field: 'groupBy' });
    }
    const limit = parseInteger(raw.limit, {
      field: 'limit',
      code: 'INVALID_ARGUMENT',
      min: 1,
      max: 50,
      fallback: 20
    });
    return { page: 1, size, status, priority, health, mine, archived, keywords, sort, order, groupBy, limit, departmentId };
  }

  return { page, size, status, priority, health, mine, archived, keywords, sort, order, departmentId };
}

function baseProjectSql() {
  return `SELECT p.*, r.code AS requirementCode, r.title AS requirementTitle
          FROM projects p
          LEFT JOIN requirements r ON r.id = p.requirementId`;
}

function changeNodeMap() {
  const rows = db
    .prepare(
      `SELECT n.*, c.projectId AS projectId, c.code AS changeCode, c.createdAt AS changeCreatedAt
       FROM projectChangeNodes n
       JOIN projectChanges c ON c.id = n.changeId
       WHERE n.decision = 'pending' AND c.status = 'reviewing'
       ORDER BY c.id, n.sequence, n.id`
    )
    .all();
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.changeId)) map.set(row.changeId, row);
  }
  return map;
}

function activeChangeContext(req, rows) {
  const global = hasGlobalScope(req);
  const related = global ? null : relatedChangeIds(req.actorName, dataScopeOf(req));
  const changes = reqMemo(req, 'changes:reviewing', () =>
    db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM projectChangeItems i WHERE i.changeId = c.id) AS itemCount
         FROM projectChanges c WHERE c.status = 'reviewing' ORDER BY c.id`
      )
      .all()
  );
  const nodes = reqMemo(req, 'changes:nodes', () => changeNodeMap());
  const map = new Map();
  const today = toDateStr();
  for (const change of changes) {
    if (!global && !related.has(change.id)) continue;
    const node = nodes.get(change.id) || null;
    map.set(change.projectId, {
      id: change.id,
      code: change.code,
      status: change.status,
      applicant: change.applicant,
      createdAt: change.createdAt,
      itemCount: Number(change.itemCount),
      currentNode: node
        ? {
            roleLabel: node.roleLabel,
            waitingDays: Math.max(0, daysBetween(String(node.createdAt).slice(0, 10), today))
          }
        : null
    });
  }

  const pendingForMe = new Map();
  for (const change of changes) {
    if (pendingForMe.has(change.projectId)) continue;
    const node = nodes.get(change.id);
    if (!node) continue;
    if (!safeJson(node.reviewers, []).includes(req.actorName)) continue;
    pendingForMe.set(change.projectId, {
      type: 'change',
      label: `待你审批项目变更 ${change.code}`,
      since: node.createdAt,
      link: `/projects/${change.projectId}?tab=overview`
    });
  }
  const startups = db
    .prepare(
      `SELECT s.projectId, s.createdAt, p.code
       FROM projectStartupConfirmations s
       JOIN projects p ON p.id = s.projectId
       WHERE s.status = 'pending' AND s.ownerName = ?
       ORDER BY s.createdAt ASC`
    )
    .all(req.actorName);
  for (const row of startups) {
    if (pendingForMe.has(row.projectId)) continue;
    pendingForMe.set(row.projectId, {
      type: 'startup',
      label: '待你确认项目启动',
      since: row.createdAt,
      link: `/projects/${row.projectId}?tab=overview`
    });
  }

  return { map, pendingForMe };
}

function approvalProjectIds(req) {
  const ids = new Set();
  const changeRows = db
    .prepare(
      `SELECT n.reviewers AS reviewers, c.projectId AS projectId
       FROM projectChangeNodes n
       JOIN projectChanges c ON c.id = n.changeId
       WHERE n.decision = 'pending' AND c.status = 'reviewing'`
    )
    .all();
  for (const row of changeRows) {
    if (safeJson(row.reviewers, []).includes(req.actorName)) ids.add(row.projectId);
  }
  const startupRows = db
    .prepare("SELECT projectId FROM projectStartupConfirmations WHERE status = 'pending' AND ownerName = ?")
    .all(req.actorName);
  for (const row of startupRows) ids.add(row.projectId);
  return ids;
}

/** 组装一次查询所需的上下文：可见行、任务、健康度缓存、变更与待办。 */
function reqMemo(req, key, loader) {
  if (!req) return loader();
  const cache = req.__projectQueryCache || (req.__projectQueryCache = new Map());
  if (cache.has(key)) return cache.get(key);
  const value = loader();
  cache.set(key, value);
  return value;
}

function buildContext(req, rows) {
  const today = toDateStr();
  const global = hasGlobalScope(req);
  const related = global
    ? null
    : reqMemo(req, `related:${req.actorName}:${dataScopeOf(req)}`, () =>
        relatedProjectMap(req.actorName, dataScopeOf(req))
      );
  const myRole = new Map();
  let visible = rows;
  if (global) {
    for (const row of rows) myRole.set(row.id, row.owner === req.actorName ? '项目负责人' : null);
  } else {
    visible = rows.filter((row) => related.has(row.id));
    for (const row of visible) myRole.set(row.id, related.get(row.id) || null);
  }

  const tasksByProject = new Map();
  for (const task of reqMemo(req, 'tasks:all', () => db.prepare('SELECT * FROM tasks ORDER BY sortOrder, id').all())) {
    if (!tasksByProject.has(task.projectId)) tasksByProject.set(task.projectId, []);
    tasksByProject.get(task.projectId).push(task);
  }

  const changeContext = activeChangeContext(req, visible);

  const departmentNames = new Map(
    reqMemo(req, 'departments', () => db.prepare('SELECT id, name FROM departments').all()).map((row) => [
      Number(row.id),
      row.name
    ])
  );

  // 启动确认：一次读取涉及项目的最新轮次，避免 deriveProjectSubState 逐项目查询
  const startupByProject = new Map();
  const projectIds = visible.map((row) => Number(row.id));
  if (projectIds.length) {
    const startupRows = db
      .prepare(
        `SELECT projectId, round, status FROM projectStartupConfirmations
         WHERE projectId IN (${projectIds.map(() => '?').join(',')})
         ORDER BY projectId, round DESC, id DESC`
      )
      .all(...projectIds);
    const byProject = new Map();
    for (const row of startupRows) {
      if (!byProject.has(Number(row.projectId))) byProject.set(Number(row.projectId), []);
      byProject.get(Number(row.projectId)).push(row);
    }
    for (const [projectId, rows] of byProject) {
      const round = Number(rows[0].round);
      const current = rows.filter((row) => Number(row.round) === round);
      if (!current.length) continue;
      if (!current.some((row) => row.status === 'pending')) continue;
      if (current.some((row) => row.status === 'rejected')) continue;
      startupByProject.set(projectId, { round });
    }
  }

  return {
    today,
    global,
    actorName: req.actorName,
    rows: visible,
    myRole,
    req,
    departmentNames,
    startupByProject,
    tasksByProject,
    involvedIds: new Set(
      reqMemo(req, `involved:${req.actorName}`, () => relatedProjectMap(req.actorName, 'involved')).keys()
    ),
    approvalIds: reqMemo(req, 'approvalIds', () => approvalProjectIds(req)),
    activeChanges: changeContext.map,
    pendingForMe: changeContext.pendingForMe,
    healthCache: new Map(),
    progressCache: new Map()
  };
}

function slimHealth(result) {
  if (!result) {
    return {
      score: null,
      level: 'green',
      key: 'healthy',
      label: '进展正常',
      tone: 'success',
      lifecycle: false,
      notesMissing: false,
      pendingChange: null
    };
  }
  return {
    score: result.score ?? null,
    level: result.level || 'green',
    key: result.key || 'healthy',
    label: result.label || '进展正常',
    tone: result.tone || 'success',
    lifecycle: Boolean(result.lifecycle),
    notesMissing: Boolean(result.notesMissing),
    pendingChange: result.pendingChange || null
  };
}

function ensureHealth(context, rows) {
  const missing = [];
  for (const row of rows) {
    if (!context.healthCache.has(row.id)) missing.push(row.id);
  }
  if (!missing.length) return;
  const shared = context.req
    ? context.req.__projectHealthCache || (context.req.__projectHealthCache = new Map())
    : null;
  const pending = shared ? missing.filter((id) => !shared.has(id)) : missing;
  if (pending.length) {
    const batch = computeProjectHealthBatch(pending, context.today, context.req);
    if (shared) for (const [id, value] of batch) shared.set(id, value);
  }
  for (const id of missing) {
    const value = shared ? shared.get(id) : undefined;
    context.healthCache.set(id, slimHealth(value));
  }
}

function healthOf(context, row) {
  if (!context.healthCache.has(row.id)) ensureHealth(context, [row]);
  return context.healthCache.get(row.id);
}

/** 确认/自报进度：只认叶子任务 BAC 加权，加权为 0 不再回落任务 progress（与详情/看板同口径） */
function progressOf(context, row) {
  if (context.progressCache.has(row.id)) return context.progressCache.get(row.id);
  const tasks = context.tasksByProject.get(row.id) || [];
  const viewed = viewProject(row, tasks);
  const rollup = rollupProject(tasks);
  const confirmed = rollup.confirmedProgress;
  const progress = row.status === 'completed' && !tasks.length ? 100 : confirmed;
  const selfProgress = rollup.selfProgress;
  const result = { progress, selfProgress, viewed };
  context.progressCache.set(row.id, result);
  return result;
}

function riskReasons(item) {
  const reasons = [];
  const { health } = item;
  if (health.tone === 'warning' || health.tone === 'danger') reasons.push(health.label);
  if (!isProjectClosed(item.status) && item.daysLeft !== null && item.daysLeft < 0) {
    reasons.push(`已逾期 ${Math.abs(item.daysLeft)} 天`);
  }
  return reasons;
}

function capabilitiesOf(req, row) {
  const editableBase =
    !row.archivedAt && !isProjectClosed(row.status) && (contextOwner(req, row) || hasGlobalScope(req));
  return {
    edit: Boolean(editableBase),
    changeOwner: Boolean(editableBase && row.status === 'planning'),
    changePriority: Boolean(editableBase),
    archive: Boolean(isProjectClosed(row.status) && !row.archivedAt && (contextOwner(req, row) || hasGlobalScope(req))),
    unarchive: Boolean(row.archivedAt && (contextOwner(req, row) || hasGlobalScope(req)))
  };
}

function contextOwner(req, row) {
  return row.owner === req.actorName;
}

function toListItem(req, context, row, coverage) {
  const health = healthOf(context, row);
  const { progress, selfProgress, viewed } = progressOf(context, row);
  const state = healthAlignedState(
    deriveProjectSubState(row, {
      startup: context.startupByProject.get(Number(row.id)) || null,
      reviewing: row.status !== 'completed' && row.status !== 'aborted' && context.activeChanges.has(row.id)
    }),
    health
  );
  const mergedIds = safeJson(row.mergedRequirementIds, [])
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);

  const item = {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description || '',
    goal: row.goal || '',
    requirementId: row.requirementId || null,
    owner: row.owner,
    status: row.status,
    subState: state.subState ?? null,
    subStateLabel: state.subStateLabel || '',
    subStateTone: state.subStateTone || 'neutral',
    changeReviewing: Boolean(state.changeReviewing),
    priority: row.priority,
    startDate: row.startDate || null,
    endDate: row.endDate || null,
    progress,
    selfProgress,
    confirmedProgress: progress,
    expectedProgress: viewed.expectedProgress,
    health,
    taskStats: viewed.taskStats,
    daysLeft: viewed.daysLeft,
    myRole: context.myRole.get(row.id) ?? null,
    mergedCount: mergedIds.length,
    departmentId: row.departmentId ?? null,
    departmentName: row.departmentId ? context.departmentNames.get(Number(row.departmentId)) ?? null : null,
    activeChange: context.activeChanges.get(row.id) ?? null,
    pendingForMe: context.pendingForMe.get(row.id) ?? null,
    riskReasons: [],
    dailyCoverage: coverage.get(row.id) ?? null,
    archivedAt: row.archivedAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    capabilities: capabilitiesOf(req, row)
  };
  item.riskReasons = riskReasons(item);
  return item;
}

function matchesKeywords(row, keywords) {
  if (!keywords.length) return true;
  const haystack = [row.name, row.code, row.owner, row.description]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return keywords.every((word) => haystack.includes(word.toLowerCase()));
}

function applyBaseFilters(context, query) {
  let rows = context.rows;
  if (query.archived === '0') rows = rows.filter((row) => !row.archivedAt);
  else if (query.archived === '1') rows = rows.filter((row) => Boolean(row.archivedAt));

  if (query.owner) rows = rows.filter((row) => row.owner === query.owner);
  if (query.departmentId) rows = rows.filter((row) => Number(row.departmentId) === query.departmentId);
  if (query.priority.length) rows = rows.filter((row) => query.priority.includes(row.priority));
  if (query.keywords.length) rows = rows.filter((row) => matchesKeywords(row, query.keywords));

  if (query.mine === 'owner') rows = rows.filter((row) => row.owner === context.actorName);
  else if (query.mine === 'involved') rows = rows.filter((row) => context.involvedIds.has(row.id));
  else if (query.mine === 'approvals') rows = rows.filter((row) => context.approvalIds.has(row.id));

  if (query.mine === 'risk' || query.health.length) {
    ensureHealth(context, rows);
    if (query.health.length) {
      rows = rows.filter((row) => query.health.includes(healthOf(context, row).tone));
    }
    if (query.mine === 'risk') {
      rows = rows.filter((row) => {
        if (isProjectClosed(row.status)) return false;
        const health = healthOf(context, row);
        const daysLeft = row.endDate ? daysBetween(context.today, row.endDate) : null;
        return health.tone === 'warning' || health.tone === 'danger' || (daysLeft !== null && daysLeft < 0);
      });
    }
  }

  return rows;
}

function compareText(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'zh');
}

function sortRows(context, rows, query) {
  const { sort, order } = query;
  const direction = order === 'asc' ? 1 : -1;
  const healthSortRank = (row) => {
    const tone = healthOf(context, row).tone;
    return tone === 'danger' ? 0 : tone === 'warning' ? 1 : 2;
  };
  const daysLeftOf = (row) => (row.endDate ? daysBetween(context.today, row.endDate) : null);

  rows.sort((a, b) => {
    if (sort === 'attention') {
      const gap = healthSortRank(a) - healthSortRank(b);
      if (gap) return gap;
      const left = daysLeftOf(a);
      const right = daysLeftOf(b);
      if (left !== right) {
        if (left === null) return 1;
        if (right === null) return -1;
        return left - right;
      }
      return String(b.updatedAt).localeCompare(String(a.updatedAt));
    }
    if (sort === 'name' || sort === 'owner') {
      return compareText(a[sort], b[sort]) * direction;
    }
    if (sort === 'priority') {
      return (PRIORITY_KEYS.indexOf(a.priority) - PRIORITY_KEYS.indexOf(b.priority)) * direction;
    }
    if (sort === 'progress') {
      return (progressOf(context, a).progress - progressOf(context, b).progress) * direction;
    }
    if (sort === 'dueDate') {
      const left = a.endDate || '';
      const right = b.endDate || '';
      if (!left && !right) return 0;
      if (!left) return 1;
      if (!right) return -1;
      return left.localeCompare(right) * direction;
    }
    return String(a[sort] || '').localeCompare(String(b[sort] || '')) * direction;
  });
}

function countsOf(rows) {
  const counts = { all: rows.length };
  for (const key of STATUS_KEYS) counts[key] = 0;
  for (const row of rows) {
    if (counts[row.status] !== undefined) counts[row.status] += 1;
  }
  return counts;
}

function queryEcho(query, extra = {}) {
  return {
    page: query.page,
    size: query.size,
    sort: query.sort,
    order: query.order,
    archived: query.archived,
    status: query.status.join(','),
    priority: query.priority.join(','),
    health: query.health.join(','),
    mine: query.mine || '',
    owner: query.owner || '',
    q: query.keywords.join('|'),
    departmentId: query.departmentId ? String(query.departmentId) : '',
    ...extra
  };
}

function loadContext(req) {
  return buildContext(
    req,
    reqMemo(req, 'projects:all', () => db.prepare(baseProjectSql()).all())
  );
}

/** GET /api/projects（分页模式）。 */
export function listProjects(req, rawQuery) {
  const query = parseListQuery(rawQuery);
  // 部门筛选：all 可传任意部门，其他档位只能传本部门（否则 403 DEPARTMENT_FORBIDDEN）
  query.departmentId = assertDepartmentAllowed(req, rawQuery.departmentId);
  const context = loadContext(req);

  let rows = applyBaseFilters(context, query);
  const counts = countsOf(rows);
  if (query.status.length) rows = rows.filter((row) => query.status.includes(row.status));

  // attention 排序需要全量健康度；其它排序只需当前页
  if (query.sort === 'attention') ensureHealth(context, rows);
  sortRows(context, rows, query);

  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / query.size));
  const page = Math.min(query.page, pageCount);
  const start = (page - 1) * query.size;
  const pageRows = rows.slice(start, start + query.size);
  ensureHealth(context, pageRows);
  const coverage = projectCoverageMap(pageRows, context.today);
  const items = pageRows.map((row) => toListItem(req, context, row, coverage));

  return {
    items,
    projects: items,
    page,
    size: query.size,
    total,
    counts,
    dataScope: dataScopeOf(req),
    canViewAll: canViewAllProjects(req),
    query: queryEcho(query)
  };
}

/** GET /api/projects/board：固定 5 列，按状态分组。 */
export function boardProjects(req, rawQuery) {
  const query = parseListQuery(rawQuery, { board: true });
  query.departmentId = assertDepartmentAllowed(req, rawQuery.departmentId);
  const context = loadContext(req);

  let rows = applyBaseFilters(context, query);
  if (query.status.length) rows = rows.filter((row) => query.status.includes(row.status));
  ensureHealth(context, rows);
  sortRows(context, rows, query);

  const totals = countsOf(rows);
  const groups = BOARD_STATUS_ORDER.map((key) => {
    const groupRows = rows.filter((row) => row.status === key);
    const pageRows = groupRows.slice(0, query.limit);
    const coverage = projectCoverageMap(pageRows, context.today);
    const items = pageRows.map((row) => toListItem(req, context, row, coverage));
    return {
      key,
      label: PROJECT_STATUS[key].label,
      count: groupRows.length,
      hasMore: groupRows.length > items.length,
      items
    };
  });

  return {
    groups,
    totals,
    dataScope: dataScopeOf(req),
    canViewAll: canViewAllProjects(req),
    query: queryEcho(query, { groupBy: query.groupBy, limit: query.limit })
  };
}

/** 单项目 ProjectListItem：快速创建响应与批量结果复用同一装配口径。 */
export function projectListItem(req, projectId) {
  const row = db.prepare(`${baseProjectSql()} WHERE p.id = ?`).get(Number(projectId));
  if (!row) return null;
  const context = buildContext(req, [row]);
  ensureHealth(context, [row]);
  const coverage = projectCoverageMap([row], context.today);
  return toListItem(req, context, row, coverage);
}

/** P2e：一次装载多个项目行，供列表/看板/详情共用同一 summary 装配口径 */
export function projectRowsByIds(ids, req = null) {
  const list = Array.from(
    new Set((ids || []).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))
  );
  if (!list.length) return [];
  if (req) {
    // 与列表上下文共用一次全量项目读取，避免同一请求重复查询
    const all = reqMemo(req, 'projects:all', () => db.prepare(baseProjectSql()).all());
    const byId = new Map(all.map((row) => [Number(row.id), row]));
    return list.map((id) => byId.get(id)).filter(Boolean);
  }
  const placeholders = list.map(() => '?').join(',');
  const rows = db.prepare(`${baseProjectSql()} WHERE p.id IN (${placeholders})`).all(...list);
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  return list.map((id) => byId.get(id)).filter(Boolean);
}

/** P2e：同一上下文批量装配列表项，避免逐项目重复查任务、变更、部门 */
export function projectListItemsForRows(req, rows) {
  if (!rows.length) return [];
  const context = buildContext(req, rows);
  ensureHealth(context, rows);
  const coverage = projectCoverageMap(context.rows, context.today);
  return context.rows.map((row) => toListItem(req, context, row, coverage));
}
