import { configValue, db } from './db.js';
import { updateConfig } from './work-progress.js';

/**
 * 阶段四：季度规则调优。
 * 只输出建议并需人工确认应用；每次应用写入 tuningReviews 与审计，
 * 避免阈值自动漂移。
 */

const ALERT_KEYS = ['spiYellow', 'spiRed', 'cpiYellow', 'cpiRed', 'milestoneDelayRedDays', 'alertDedupHours'];

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(number(value) * factor) / factor;
}

function parsePeriod(period) {
  const match = /^(\d{4})Q([1-4])$/.exec(String(period || '').trim());
  if (match) return { year: Number(match[1]), quarter: Number(match[2]), key: `${match[1]}Q${match[2]}` };
  const now = new Date();
  const quarter = Math.floor(now.getMonth() / 3) + 1;
  return { year: now.getFullYear(), quarter, key: `${now.getFullYear()}Q${quarter}` };
}

function rangeOf({ year, quarter }, reviewDays) {
  const startMonth = (quarter - 1) * 3;
  const start = `${year}-${String(startMonth + 1).padStart(2, '0')}-01`;
  const endDate = new Date(Date.UTC(year, startMonth + 3, 0));
  const end = endDate.toISOString().slice(0, 10);
  const limited = new Date(`${end}T00:00:00Z`);
  limited.setUTCDate(limited.getUTCDate() - Math.max(1, reviewDays) + 1);
  const from = limited.toISOString().slice(0, 10);
  return { from: from > start ? from : start, to: end };
}

function alertEvidence(from, to, projectIds = []) {
  const filter = projectIds.length
    ? ` AND (projectId IS NULL OR projectId IN (${projectIds.map(() => '?').join(',')}))`
    : '';
  const rows = db
    .prepare(`SELECT * FROM alerts WHERE substr(firstAt, 1, 10) BETWEEN ? AND ?${filter}`)
    .all(from, to, ...projectIds);
  const decisions = rows.filter((row) => ['handled', 'accepted', 'false_positive'].includes(row.status));
  const falsePositive = rows.filter((row) => row.status === 'false_positive');
  const waits = decisions
    .map((row) => {
      if (!row.handledAt) return null;
      const days = (new Date(row.handledAt) - new Date(row.firstAt)) / 86400000;
      return Number.isFinite(days) ? days : null;
    })
    .filter((value) => value != null);
  const byRule = rows.reduce((acc, row) => {
    if (!acc[row.ruleCode]) acc[row.ruleCode] = { ruleCode: row.ruleCode, total: 0, open: 0, red: 0 };
    acc[row.ruleCode].total += 1;
    if (row.status === 'open') acc[row.ruleCode].open += 1;
    if (row.level === 'red') acc[row.ruleCode].red += 1;
    return acc;
  }, {});
  return {
    total: rows.length,
    open: rows.filter((row) => row.status === 'open').length,
    resolved: rows.filter((row) => row.status === 'resolved' || Number(row.active) === 0).length,
    decisions: decisions.length,
    handled: rows.filter((row) => row.status === 'handled').length,
    accepted: rows.filter((row) => row.status === 'accepted').length,
    falsePositive: falsePositive.length,
    falsePositiveRate: decisions.length ? round(falsePositive.length / decisions.length, 3) : null,
    averageHandleDays: waits.length ? round(waits.reduce((sum, value) => sum + value, 0) / waits.length, 1) : null,
    byRule: Object.values(byRule).sort((a, b) => b.total - a.total),
    list: rows
      .slice()
      .sort((a, b) => String(b.firstAt).localeCompare(String(a.firstAt)))
      .slice(0, 20)
      .map((row) => ({
        id: row.id,
        ruleCode: row.ruleCode,
        level: row.level,
        status: row.status,
        title: row.title,
        projectId: row.projectId,
        firstAt: row.firstAt,
        handledAt: row.handledAt,
        resolvedAt: row.resolvedAt ?? null,
        active: row.active ?? 1
      }))
  };
}

function healthEvidence(from, to, projectIds = []) {
  const filter = projectIds.length
    ? ` AND projectId IN (${projectIds.map(() => '?').join(',')})`
    : '';
  const rows = db
    .prepare(`SELECT * FROM projectHealthHistories WHERE date BETWEEN ? AND ?${filter} ORDER BY date`)
    .all(from, to, ...projectIds);
  const levels = { green: 0, yellow: 0, red: 0 };
  const share = new Map();
  let flips = 0;
  for (const row of rows) {
    levels[row.finalLevel] = (levels[row.finalLevel] || 0) + 1;
    if (row.rawLevel !== row.finalLevel) flips += 1;
    let dimensions = [];
    try {
      dimensions = JSON.parse(row.dimensions || '[]');
    } catch {
      dimensions = [];
    }
    for (const dimension of dimensions) {
      if (!dimension || dimension.enabled === false) continue;
      const weight = number(dimension.effectiveWeight ?? dimension.weight);
      const deduction = ((100 - number(dimension.score)) * weight) / 100;
      const current = share.get(dimension.key) || {
        key: dimension.key,
        label: dimension.label || dimension.key,
        deduction: 0,
        weight
      };
      current.deduction += deduction;
      current.weight = weight;
      share.set(dimension.key, current);
    }
  }
  const totalDeduction = [...share.values()].reduce((sum, row) => sum + row.deduction, 0);
  const dimensions = [...share.values()]
    .map((row) => ({
      ...row,
      deduction: round(row.deduction, 1),
      share: totalDeduction > 0 ? round(row.deduction / totalDeduction, 3) : 0
    }))
    .sort((a, b) => b.share - a.share);
  return {
    days: rows.length,
    projects: new Set(rows.map((row) => row.projectId)).size,
    levels,
    flips,
    dimensions,
    note:
      rows.length === 0
        ? '期内没有健康度历史，无法评估权重。'
        : `期内 ${rows.length} 条健康历史，防抖维持 ${flips} 次。`
  };
}

export function quarterlyReview({ period, projectIds = [] } = {}) {
  const parsed = parsePeriod(period);
  const reviewDays = number(configValue('tuningReviewDays', 90), 90);
  const { from, to } = rangeOf(parsed, reviewDays);
  const minDecisions = number(configValue('tuningMinDecisions', 5), 5);
  const fpLimit = number(configValue('tuningFalsePositiveRate', 0.3), 0.3);
  const weightLimit = number(configValue('tuningWeightShareLimit', 0.4), 0.4);

  // 项目可见性：上层路由传入可见项目 ID，统计只覆盖这些项目
  const alert = alertEvidence(from, to, projectIds);
  const health = healthEvidence(from, to, projectIds);

  const suggestions = [];
  if (alert.decisions >= minDecisions && alert.falsePositiveRate != null && alert.falsePositiveRate > fpLimit) {
    const current = {
      spiYellow: number(configValue('spiYellow', 0.9), 0.9),
      spiRed: number(configValue('spiRed', 0.8), 0.8),
      cpiYellow: number(configValue('cpiYellow', 0.9), 0.9),
      cpiRed: number(configValue('cpiRed', 0.8), 0.8),
      milestoneDelayRedDays: number(configValue('milestoneDelayRedDays', 5), 5),
      alertDedupHours: number(configValue('alertDedupHours', 24), 24)
    };
    const evidence = `期内预警 ${alert.total} 条，已处理 ${alert.decisions} 条，误报 ${alert.falsePositive} 条（${Math.round(
      alert.falsePositiveRate * 100
    )}%），高于 ${Math.round(fpLimit * 100)}% 的调优线。`;
    for (const key of ['spiYellow', 'spiRed', 'cpiYellow', 'cpiRed']) {
      suggestions.push({
        key,
        group: 'alert',
        label: `${key} 阈值放宽 0.05`,
        current: current[key],
        suggested: Math.max(0.7, round(current[key] - 0.05, 2)),
        reason: evidence,
        evidence: alert.byRule.slice(0, 5)
      });
    }
    suggestions.push({
      key: 'milestoneDelayRedDays',
      group: 'alert',
      label: '里程碑判红延期阈值 +1 个工作日',
      current: current.milestoneDelayRedDays,
      suggested: Math.min(15, current.milestoneDelayRedDays + 1),
      reason: evidence,
      evidence: alert.byRule.slice(0, 5)
    });
    suggestions.push({
      key: 'alertDedupHours',
      group: 'alert',
      label: '同类预警去重窗口 +12 小时',
      current: current.alertDedupHours,
      suggested: Math.min(72, current.alertDedupHours + 12),
      reason: evidence,
      evidence: alert.byRule.slice(0, 5)
    });
  }

  const top = health.dimensions[0];
  if (top && top.share > weightLimit && health.days >= 10) {
    const weightKeys = {
      schedule: 'healthWeightSchedule',
      milestone: 'healthWeightMilestone',
      cost: 'healthWeightCost',
      risk: 'healthWeightRisk',
      data: 'healthWeightData'
    };
    const weights = Object.entries(weightKeys).map(([key, configKey]) => ({
      key,
      configKey,
      value: number(configValue(configKey, 0), 0)
    }));
    const lowest = weights.slice().sort((a, b) => a.value - b.value)[0];
    const target = weights.find((row) => row.key === top.key);
    if (target && lowest && lowest.key !== target.key && target.value > 5) {
      suggestions.push({
        key: weightKeys[target.key],
        group: 'health',
        label: `${top.label} 权重 ${target.value} → ${target.value - 5}`,
        current: target.value,
        suggested: target.value - 5,
        reason: `期内 ${top.label} 扣分占全部扣分的 ${Math.round(top.share * 100)}%，高于 ${Math.round(
          weightLimit * 100
        )}% 的调优线；等量补给占比最低的 ${lowest.key}。`,
        evidence: health.dimensions.slice(0, 5)
      });
      suggestions.push({
        key: weightKeys[lowest.key],
        group: 'health',
        label: `最低占比维度权重 ${lowest.value} → ${lowest.value + 5}`,
        current: lowest.value,
        suggested: lowest.value + 5,
        reason: `与 ${top.label} 权重调整配套，保持权重合计 100。`,
        evidence: health.dimensions.slice(0, 5)
      });
    }
  }

  const saved = db.prepare('SELECT * FROM tuningReviews WHERE period = ?').get(parsed.key);
  const appliedKeys = saved ? JSON.parse(saved.appliedKeys || '[]') : [];
  const forSuggestions = suggestions.map((row) => ({ ...row, applied: appliedKeys.includes(row.key) }));

  const notes = [];
  if (alert.decisions < minDecisions) {
    notes.push(`期内已处理预警 ${alert.decisions} 条，少于 ${minDecisions} 条，不建议调整预警阈值。`);
  } else if (alert.falsePositiveRate != null && alert.falsePositiveRate <= fpLimit) {
    notes.push(`误报率 ${Math.round(alert.falsePositiveRate * 100)}%，未超过 ${Math.round(fpLimit * 100)}% 的调优线。`);
  }
  if (health.days < 10) {
    notes.push(`期内健康历史 ${health.days} 天，样本不足，不建议调整健康度权重。`);
  } else if (!top || top.share <= weightLimit) {
    notes.push('各维度扣分占比均衡，未超过权重调优线。');
  }
  if (!forSuggestions.length) notes.push('本期没有需要应用的规则调整。');

  return {
    period: parsed.key,
    from,
    to,
    config: { reviewDays, minDecisions, falsePositiveRate: fpLimit, weightShareLimit: weightLimit },
    evidence: { alerts: alert, health, configKeys: ALERT_KEYS },
    suggestions: forSuggestions,
    appliedKeys,
    appliedAt: saved?.createdAt || null,
    appliedBy: saved?.operator || '',
    notes
  };
}

export function applySuggestions({ period, keys = [], operator = '', projectIds = [] } = {}) {
  const review = quarterlyReview({ period, projectIds });
  const allowed = new Map(review.suggestions.map((row) => [row.key, row]));
  const picked = keys.filter((key) => allowed.has(key));
  if (!picked.length) {
    return { period: review.period, applied: [], message: '没有可应用的建议（仅允许应用本次复核返回的建议键）。' };
  }
  const applied = [];
  db.exec('BEGIN');
  try {
    for (const key of picked) {
      const suggestion = allowed.get(key);
      updateConfig(key, suggestion.suggested, operator);
      applied.push({ key, from: suggestion.current, to: suggestion.suggested, label: suggestion.label });
    }
    const now = new Date().toISOString();
    const snapshot = JSON.stringify({
      from: review.from,
      to: review.to,
      alerts: {
        total: review.evidence.alerts.total,
        decisions: review.evidence.alerts.decisions,
        falsePositiveRate: review.evidence.alerts.falsePositiveRate
      },
      health: {
        days: review.evidence.health.days,
        levels: review.evidence.health.levels,
        dimensions: review.evidence.health.dimensions
      }
    });
    const suggestionSnapshot = JSON.stringify(review.suggestions);
    const existing = db.prepare('SELECT * FROM tuningReviews WHERE period = ?').get(review.period);
    if (existing) {
      const merged = [...new Set([...JSON.parse(existing.appliedKeys || '[]'), ...picked])];
      db.prepare(
        'UPDATE tuningReviews SET snapshot = ?, suggestions = ?, appliedKeys = ?, operator = ?, createdAt = ? WHERE period = ?'
      ).run(snapshot, suggestionSnapshot, JSON.stringify(merged), operator, now, review.period);
    } else {
      db.prepare(
        'INSERT INTO tuningReviews (period, snapshot, suggestions, appliedKeys, operator, createdAt) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(review.period, snapshot, suggestionSnapshot, JSON.stringify(picked), operator, now);
    }
    db.exec('COMMIT');
    return { period: review.period, applied, appliedAt: now, operator };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function tuningHistory(limit = 8) {
  return db
    .prepare('SELECT * FROM tuningReviews ORDER BY createdAt DESC LIMIT ?')
    .all(limit)
    .map((row) => ({
      period: row.period,
      appliedKeys: JSON.parse(row.appliedKeys || '[]'),
      operator: row.operator,
      createdAt: row.createdAt
    }));
}
