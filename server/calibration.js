import { configValue, db } from './db.js';
import { toDateStr } from './date.js';

/**
 * 阶段四：估算校准。
 * 只用带基线（baselineBacHours）的历史任务，按基线工时加权后向 1.0 收缩；
 * 没有基线的任务不计入样本，避免用估算值反推估算值。
 */

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(number(value) * factor) / factor;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function shiftDate(value, days) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function parseNames(task, rows) {
  const owners = (rows || [])
    .map((row) => ({ name: row.userName, acHours: number(row.acHours) }))
    .filter((row) => row.name);
  if (owners.length) return owners;
  let names = [];
  try {
    const parsed = JSON.parse(task.assignees || '[]');
    if (Array.isArray(parsed)) names = parsed.filter((name) => typeof name === 'string' && name.trim());
  } catch {
    names = [];
  }
  const primary = String(task.assignee || '').trim();
  if (primary && !names.includes(primary)) names.unshift(primary);
  const unique = [...new Set(names)];
  if (!unique.length) return [{ name: '未分配', acHours: 0 }];
  const share = number(task.acHours) / unique.length;
  return unique.map((name) => ({ name, acHours: share }));
}

function typeOf(task) {
  return String(task.deliverableType || '').trim() || task.measureMethod || '未分类';
}

function sampleRows(projectIds, from) {
  if (!projectIds.length) return [];
  const placeholders = projectIds.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT t.* FROM tasks t
       WHERE t.projectId IN (${placeholders})
         AND t.baselineBacHours > 0
         AND NOT EXISTS (SELECT 1 FROM tasks child WHERE child.parentId = t.id)
         AND COALESCE(t.baselineDueDate, t.dueDate, substr(t.updatedAt, 1, 10)) >= ?`
    )
    .all(...projectIds, from);
}

function ownerRows(taskIds) {
  if (!taskIds.length) return new Map();
  const placeholders = taskIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT taskId, userName, acHours FROM taskAssignees WHERE taskId IN (${placeholders})`)
    .all(...taskIds);
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.taskId)) map.set(row.taskId, []);
    map.get(row.taskId).push(row);
  }
  return map;
}

/**
 * 返回整体 / 个人 / 任务类型三组校准系数。
 * kind=actual 已完成任务（AC/BAC）；kind=forecast 未完成任务（EAC/BAC）。
 */
export function calibrationModel({ projectIds = [], lookbackDays, asOf = toDateStr() } = {}) {
  const config = {
    lookbackDays: number(lookbackDays || configValue('calibrationLookbackDays', 180), 180),
    minSamples: number(configValue('calibrationMinSamples', 3), 3),
    priorHours: number(configValue('calibrationPriorHours', 24), 24),
    minRatio: number(configValue('calibrationMinRatio', 0.5), 0.5),
    maxRatio: number(configValue('calibrationMaxRatio', 2), 2)
  };
  const from = shiftDate(asOf, -config.lookbackDays);
  const tasks = sampleRows(projectIds, from);
  const owners = ownerRows(tasks.map((task) => task.id));

  const groups = new Map();
  const ensure = (key, label, kind) => {
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        label,
        kind,
        samples: 0,
        completed: 0,
        baselineHours: 0,
        actualHours: 0,
        coefficient: null,
        confidence: 'none'
      });
    }
    return groups.get(key);
  };
  const add = (group, base, actual, completed) => {
    group.samples += 1;
    group.completed += completed ? 1 : 0;
    group.baselineHours += base;
    group.actualHours += actual;
  };

  const all = ensure('overall', '整体', 'mixed');
  for (const task of tasks) {
    const base = number(task.baselineBacHours);
    if (base <= 0) continue;
    const completed = task.acceptanceStatus === 'approved' || task.status === 'done';
    const actual = completed
      ? number(task.acHours)
      : number(task.acHours) + Math.max(0, number(task.remainingHours, base - number(task.acHours)));
    if (!(actual > 0)) continue;

    add(all, base, actual, completed);
    const type = typeOf(task);
    add(ensure(`type:${type}`, type, completed ? 'actual' : 'forecast'), base, actual, completed);

    const names = parseNames(task, owners.get(task.id));
    const totalAc = names.reduce((sum, row) => sum + Math.max(0, row.acHours), 0);
    names.forEach((owner) => {
      const share =
        totalAc > 0
          ? Math.max(0, owner.acHours) / totalAc
          : 1 / names.length;
      const person = ensure(`person:${owner.name}`, owner.name, completed ? 'actual' : 'forecast');
      person.baselineHours += base * share;
      person.actualHours += actual * share;
      person.completed += completed ? 1 : 0;
    });
  }

  const finalize = (group) => {
    const pretotal = group.baselineHours + config.priorHours;
    const coefficient =
      pretotal > 0 ? clamp((group.actualHours + config.priorHours) / pretotal, config.minRatio, config.maxRatio) : null;
    const confidence =
      group.samples >= config.minSamples ? 'ok' : group.samples > 0 ? 'low' : 'none';
    return {
      ...group,
      baselineHours: round(group.baselineHours, 1),
      actualHours: round(group.actualHours, 1),
      coefficient: coefficient == null ? null : round(coefficient, 2),
      confidence
    };
  };

  // 个人维度按“任务数”重新计数，避免多责任人任务被重复累计
  const personSamples = new Map();
  for (const task of tasks) {
    const names = parseNames(task, owners.get(task.id)).map((row) => row.name);
    for (const name of names) personSamples.set(name, (personSamples.get(name) || 0) + 1);
  }
  const rows = [...groups.values()].map((group) => {
    if (group.key.startsWith('person:')) {
      group.samples = personSamples.get(group.label) || 0;
    }
    return finalize(group);
  });

  const overall = rows.find((row) => row.key === 'overall');
  const byPerson = rows
    .filter((row) => row.key.startsWith('person:'))
    .sort((a, b) => b.samples - a.samples || a.label.localeCompare(b.label));
  const byType = rows
    .filter((row) => row.key.startsWith('type:'))
    .sort((a, b) => b.samples - a.samples || a.label.localeCompare(b.label));

  return {
    asOf,
    from,
    config,
    overall,
    byPerson,
    byType,
    samples: overall.samples,
    basis: [
      '样本：带基线工时（baselineBacHours>0）的叶子任务',
      '已完成任务取 AC/BAC；未完成任务取 EAC（AC+剩余）/BAC',
      `系数 = (Σ实际 + ${config.priorHours}h) ÷ (Σ基线 + ${config.priorHours}h)，钳制在 ${config.minRatio}–${config.maxRatio}`,
      `回看窗口 ${config.lookbackDays} 天；个人维度按任务责任份额归集`
    ],
    note:
      overall.samples === 0
        ? '暂无带基线的历史任务，样本不足，暂不给出修正系数。'
        : overall.samples < config.minSamples
          ? `当前仅 ${overall.samples} 个样本，低于 ${config.minSamples} 个，系数仅供参考。`
          : ''
  };
}

/** 按基准工时给出建议 BAC；优先个人，其次任务类型，最后整体。 */
export function suggestBac({ hours, userName = '', taskType = '', projectIds = [] } = {}) {
  const base = number(hours);
  if (!(base > 0)) {
    return { baseHours: base, coefficient: null, suggestedBacHours: null, source: '', confidence: 'none', note: '基准工时需大于 0' };
  }
  const model = calibrationModel({ projectIds });
  const person = model.byPerson.find((row) => row.label === userName);
  const type = model.byType.find((row) => row.label === taskType);
  const picks = [
    { row: person, source: '个人历史偏差' },
    { row: type, source: '任务类型历史偏差' },
    { row: model.overall, source: '整体历史偏差' }
  ].filter((item) => item.row && item.row.coefficient != null);
  if (!picks.length) {
    return { baseHours: base, coefficient: null, suggestedBacHours: null, source: '', confidence: 'none', note: '样本不足，暂不给出建议' };
  }
  const pick = picks[0];
  return {
    baseHours: base,
    coefficient: pick.row.coefficient,
    suggestedBacHours: round(base * pick.row.coefficient, 1),
    source: pick.source,
    confidence: pick.row.confidence,
    samples: pick.row.samples,
    note: pick.row.confidence === 'ok' ? '' : `该维度仅 ${pick.row.samples} 个样本，建议仅供参考`
  };
}
