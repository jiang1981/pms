/**
 * P4a 工作台评分与象限（契约 §3）：
 * - 重要度/紧急度各 0–100，阈值 60 分象限；
 * - score = round(0.6×重要度 + 0.4×紧急度)；
 * - 排序：象限 → 手动 rank → 分数 → 截止日升序 → 等待天数降序 → 创建时间升序。
 * 本模块是纯函数，不读库，便于单元测试。
 */

export const QUADRANT_DEFS = [
  { key: 'q1_do', label: '现在做' },
  { key: 'q2_schedule', label: '计划做' },
  { key: 'q3_quick', label: '尽快清掉' },
  { key: 'q4_later', label: '有空再看' }
];

export const QUADRANT_KEYS = QUADRANT_DEFS.map((item) => item.key);

export const QUADRANT_LABELS = Object.fromEntries(QUADRANT_DEFS.map((item) => [item.key, item.label]));

export const DEFAULT_SCORING = {
  importantThreshold: 60,
  urgentThreshold: 60,
  importanceWeight: 0.6,
  urgencyWeight: 0.4
};

const IMPORTANCE_BASE = {
  approval: 65,
  acceptance: 65,
  issue: 55,
  task: 45,
  weekly: 60,
  milestone: 55,
  dept_checkin: 55,
  alert: 50,
  daily: 40
};

const TASK_PRIORITY_BONUS = {
  urgent: 25,
  p0: 25,
  high: 18,
  p1: 18,
  medium: 8,
  p2: 8
};

const ISSUE_SEVERITY_BONUS = { p0: 35, p1: 25, p2: 10 };

function clamp(value, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function datePart(value) {
  if (!value) return '';
  return String(value).slice(0, 10);
}

export function dayDiff(from, to) {
  if (!from || !to) return 0;
  const start = new Date(`${datePart(from)}T00:00:00Z`);
  const end = new Date(`${datePart(to)}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  return Math.round((end - start) / 86400000);
}

/** 重要度（§3.2） */
export function computeImportance(item = {}) {
  const source = String(item.source || '');
  let score = IMPORTANCE_BASE[source] ?? 40;
  const roleBonus = item.roleBonus === false ? 0 : 1;
  switch (source) {
    case 'approval':
    case 'acceptance':
      score += 10 * roleBonus;
      break;
    case 'issue': {
      const severity = String(item.priority || item.severity || '').toLowerCase();
      score += ISSUE_SEVERITY_BONUS[severity] || 0;
      if (String(item.issueType || '') === 'blocker') score += 10;
      break;
    }
    case 'task': {
      const priority = String(item.priority || '').toLowerCase();
      score += TASK_PRIORITY_BONUS[priority] || 0;
      if (item.blocked) score += 15;
      break;
    }
    case 'weekly':
    case 'milestone':
      score += 5 * roleBonus;
      break;
    case 'dept_checkin':
      score += 10 * roleBonus;
      break;
    case 'alert':
      if (String(item.alertLevel || '') === 'red') score += 15;
      else if (String(item.alertLevel || '') === 'yellow') score += 5;
      break;
    default:
      break;
  }
  if (String(item.projectHealth || '') === 'red') score += 15;
  else if (String(item.projectHealth || '') === 'yellow') score += 8;
  return clamp(score);
}

/** 最强截止信号（§3.3，不叠加同类） */
export function dueSignal(dueAt, today) {
  const due = datePart(dueAt);
  if (!due) return 0;
  const overdue = dayDiff(due, today);
  if (overdue >= 3) return 80 + Math.min(overdue * 2, 20);
  if (overdue >= 1) return 70;
  if (overdue === 0) return 60;
  const ahead = -overdue;
  if (ahead <= 2) return 50;
  if (ahead <= 7) return 35;
  if (ahead <= 14) return 20;
  return 10;
}

/** 紧急度（§3.3） */
export function computeUrgency(item = {}, { today = '', now = new Date() } = {}) {
  let score = dueSignal(item.dueAt || item.confirmDeadlineAt, today);
  const source = String(item.source || '');
  if (source === 'approval' || source === 'acceptance') {
    const waiting = Number(item.waitingDays) || 0;
    if (waiting > 0) score += Math.min(waiting * 2, 20);
  }
  if (source === 'weekly' && item.confirmDeadlineAt) {
    const deadline = new Date(item.confirmDeadlineAt);
    if (!Number.isNaN(deadline.getTime())) {
      const hours = (deadline.getTime() - now.getTime()) / 3600000;
      if (hours < 0) score += 35;
      else if (hours <= 24) score += 25;
    }
  }
  if (source === 'dept_checkin' && item.deptOverdue) score += 30;
  if (source === 'alert' && String(item.alertLevel || '') === 'red') score += 20;
  if (source === 'daily' && now.getHours() >= 18) score += 20;
  return clamp(score);
}

export function scoreOf(importance, urgency, weights = {}) {
  const iw = Number.isFinite(Number(weights.importanceWeight))
    ? Number(weights.importanceWeight)
    : DEFAULT_SCORING.importanceWeight;
  const uw = Number.isFinite(Number(weights.urgencyWeight))
    ? Number(weights.urgencyWeight)
    : DEFAULT_SCORING.urgencyWeight;
  return Math.round(iw * importance + uw * urgency);
}

/** 象限判定：59 归低档，60 归高档 */
export function quadrantOf(importance, urgency, thresholds = {}) {
  const it = Number.isFinite(Number(thresholds.importantThreshold))
    ? Number(thresholds.importantThreshold)
    : DEFAULT_SCORING.importantThreshold;
  const ut = Number.isFinite(Number(thresholds.urgentThreshold))
    ? Number(thresholds.urgentThreshold)
    : DEFAULT_SCORING.urgentThreshold;
  const important = Number(importance) >= it;
  const urgent = Number(urgency) >= ut;
  if (important && urgent) return 'q1_do';
  if (important) return 'q2_schedule';
  if (urgent) return 'q3_quick';
  return 'q4_later';
}

/** 给单个条目补评分；quadrantOverride 优先，quadrantSource 标记 auto/manual */
export function applyScoring(item, { today, now = new Date(), thresholds = {}, weights = {} } = {}) {
  const importance = computeImportance(item);
  const urgency = computeUrgency(item, { today, now });
  const autoQuadrant = quadrantOf(importance, urgency, thresholds);
  const override =
    item.quadrantOverride && QUADRANT_KEYS.includes(item.quadrantOverride)
      ? item.quadrantOverride
      : null;
  return {
    ...item,
    importance,
    urgency,
    score: scoreOf(importance, urgency, weights),
    autoQuadrant,
    quadrant: override || autoQuadrant,
    quadrantSource: override ? 'manual' : 'auto',
    rank: Number.isInteger(item.rankOverride) ? item.rankOverride : null
  };
}

const QUADRANT_ORDER = Object.fromEntries(QUADRANT_KEYS.map((key, index) => [key, index]));

/** 排序（§3.4）：象限 → 手动 rank 优先 → 分数 → 截止日 → 等待天数 → 创建时间 */
export function compareWorkItems(a, b) {
  const qa = QUADRANT_ORDER[a.quadrant] ?? 99;
  const qb = QUADRANT_ORDER[b.quadrant] ?? 99;
  if (qa !== qb) return qa - qb;
  const ra = Number.isInteger(a.rank) ? a.rank : null;
  const rb = Number.isInteger(b.rank) ? b.rank : null;
  if (ra !== null && rb !== null && ra !== rb) return ra - rb;
  if (ra !== null && rb === null) return -1;
  if (ra === null && rb !== null) return 1;
  if (b.score !== a.score) return b.score - a.score;
  const da = datePart(a.dueAt || a.confirmDeadlineAt);
  const db = datePart(b.dueAt || b.confirmDeadlineAt);
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    return da < db ? -1 : 1;
  }
  const wa = Number(a.waitingDays) || 0;
  const wb = Number(b.waitingDays) || 0;
  if (wb !== wa) return wb - wa;
  const ca = String(a.createdAt || '');
  const cb = String(b.createdAt || '');
  if (ca !== cb) return ca < cb ? -1 : 1;
  return String(a.key || '').localeCompare(String(b.key || ''));
}
