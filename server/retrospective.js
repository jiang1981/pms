import { db } from './db.js';
import { toDateStr } from './date.js';
import {
  projectEarnedValue,
  projectLeafTasks,
  remainingOfTask,
  workdayCount
} from './earned-value.js';

/**
 * 阶段四：结项复盘。
 * 汇总挣值偏差、变更、工时投向、验收与健康历史；数据缺失时明确标注，不做推断。
 */

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(number(value) * factor) / factor;
}

function ratio(value, total) {
  return total > 0 ? round(value / total, 3) : 0;
}

function safeJson(value, fallback) {
  try {
    const parsed = JSON.parse(value || '');
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function dayOf(iso) {
  return iso ? String(iso).slice(0, 10) : '';
}

function acceptanceStats(projectId) {
  const rows = db
    .prepare(
      `SELECT a.* FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId
       WHERE t.projectId = ? ORDER BY a.appliedAt`
    )
    .all(projectId);
  const approved = rows.filter((row) => row.result === 'approved');
  const returned = rows.filter((row) => row.result === 'returned');
  const firstPass = new Set();
  const returnedTasks = new Set();
  for (const row of rows) {
    if (row.result === 'returned') returnedTasks.add(row.taskId);
    if (row.result === 'approved' && !returnedTasks.has(row.taskId)) firstPass.add(row.taskId);
  }
  const waits = approved
    .map((row) => {
      const start = dayOf(row.appliedAt);
      const end = dayOf(row.reviewedAt) || start;
      return start && end ? workdayCount(start, end) : 0;
    })
    .filter((value) => value >= 0);
  return {
    total: rows.length,
    approved: approved.length,
    returned: returned.length,
    pending: rows.filter((row) => row.result === 'pending').length,
    firstPassRate: approved.length ? round(firstPass.size / approved.length, 3) : null,
    averageWaitWorkdays: waits.length ? round(waits.reduce((sum, value) => sum + value, 0) / waits.length, 1) : null
  };
}

function effortStats(project) {
  const items = db
    .prepare(
      `SELECT i.*, r.author, r.reportDate, t.deliverableType
       FROM dailyReportItems i
       JOIN dailyReports r ON r.id = i.reportId
       LEFT JOIN tasks t ON t.id = i.taskId
       WHERE i.projectId = ? AND r.submittedAt IS NOT NULL
       ORDER BY r.reportDate`
    )
    .all(project.id);
  const byMember = new Map();
  const byType = new Map();
  const members = new Set();
  const dates = items.map((item) => item.reportDate).filter(Boolean);
  for (const item of items) {
    const hours = number(item.hours);
    members.add(item.author);
    const member = byMember.get(item.author) || { userName: item.author, hours: 0, entries: 0 };
    member.hours += hours;
    member.entries += 1;
    byMember.set(item.author, member);
    const type = String(item.deliverableType || '').trim() || '未分类';
    const bucket = byType.get(type) || { type, hours: 0, entries: 0 };
    bucket.hours += hours;
    bucket.entries += 1;
    byType.set(type, bucket);
  }
  const assignees = db
    .prepare(
      `SELECT DISTINCT ta.userName FROM taskAssignees ta JOIN tasks t ON t.id = ta.taskId WHERE t.projectId = ?`
    )
    .all(project.id);
  assignees.forEach((row) => members.add(row.userName));

  const from = dates.length ? [...dates].sort()[0] : project.startDate || dayOf(project.createdAt);
  const to = dates.length ? [...dates].sort().at(-1) : project.completedAt || project.endDate || toDateStr();
  let nonProjectHours = 0;
  let unplannedHours = 0;
  const placeholders = [...members].filter(Boolean);
  if (placeholders.length) {
    const rows = db
      .prepare(
        `SELECT n.* FROM dailyReportNonProject n JOIN dailyReports r ON r.id = n.reportId
         WHERE r.submittedAt IS NOT NULL AND r.reportDate BETWEEN ? AND ?
           AND r.author IN (${placeholders.map(() => '?').join(',')})`
      )
      .all(from, to, ...placeholders);
    for (const row of rows) {
      if (String(row.category).includes('计划外')) unplannedHours += number(row.hours);
      else nonProjectHours += number(row.hours);
    }
  }
  const projectHours = items.reduce((sum, item) => sum + number(item.hours), 0);
  const total = projectHours + nonProjectHours + unplannedHours;
  return {
    from,
    to,
    totalHours: round(total, 1),
    projectHours: round(projectHours, 1),
    nonProjectHours: round(nonProjectHours, 1),
    unplannedHours: round(unplannedHours, 1),
    mix: {
      project: ratio(projectHours, total),
      nonProject: ratio(nonProjectHours, total),
      unplanned: ratio(unplannedHours, total)
    },
    byMember: [...byMember.values()]
      .map((row) => ({ ...row, hours: round(row.hours, 1) }))
      .sort((a, b) => b.hours - a.hours),
    byType: [...byType.values()]
      .map((row) => ({ ...row, hours: round(row.hours, 1) }))
      .sort((a, b) => b.hours - a.hours)
  };
}

function healthStats(projectId, asOf) {
  const histories = db
    .prepare(
      `SELECT date, score, finalLevel, rawLevel, dimensions, reasons FROM projectHealthHistories
       WHERE projectId = ? AND date <= ? ORDER BY date DESC LIMIT 30`
    )
    .all(projectId, asOf);
  const notes = db.prepare('SELECT * FROM projectHealthNotes WHERE projectId = ?').get(projectId) || null;
  const latest = histories[0] || null;
  return {
    latest: latest
      ? {
          date: latest.date,
          score: number(latest.score),
          level: latest.finalLevel,
          rawLevel: latest.rawLevel,
          dimensions: safeJson(latest.dimensions, []),
          reasons: safeJson(latest.reasons, [])
        }
      : null,
    trend: histories
      .slice()
      .reverse()
      .map((row) => ({ date: row.date, score: number(row.score), level: row.finalLevel })),
    notes: notes
      ? { deviation: notes.deviation, mitigation: notes.mitigation, updatedBy: notes.updatedBy, updatedAt: notes.updatedAt }
      : null
  };
}

function markdownOf(model) {
  const lines = [];
  lines.push(`# ${model.project.name} 结项复盘`);
  lines.push('');
  lines.push(`- 项目编号：${model.project.code}`);
  lines.push(`- 项目负责人：${model.project.owner}`);
  lines.push(`- 项目状态：${model.project.status}`);
  lines.push(`- 周期：${model.project.startDate || '未填'} ~ ${model.project.endDate || '未填'}`);
  lines.push(
    `- 基线完工：${model.schedule.baselineFinishDate || '未锁定'}；预测完工：${model.schedule.forecastFinishDate}；实际交付：${model.schedule.actualFinishDate || '未登记'}`
  );
  lines.push('');
  lines.push('## 一、偏差');
  lines.push('');
  lines.push(
    `- BAC ${model.cost.bac}h，AC ${model.cost.ac}h，EAC ${model.cost.eac}h，VAC ${model.cost.vac}h`
  );
  lines.push(
    `- SPI ${model.cost.spi ?? '—'}，CPI ${model.cost.cpi ?? '—'}，完成率 ${Math.round(model.cost.percentComplete * 100)}%`
  );
  lines.push(`- 基线延期：${model.schedule.delayWorkdays} 个工作日`);
  lines.push('');
  lines.push('## 二、任务偏差 Top');
  lines.push('');
  lines.push('| 任务 | 基线 BAC | 实际/预测 | 偏差 | 偏差率 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const row of model.variance.topTasks) {
    lines.push(
      `| ${row.title} | ${row.baselineBacHours}h | ${row.actualHours}h | ${row.deltaHours}h | ${Math.round(
        row.deltaRatio * 100
      )}% |`
    );
  }
  lines.push('');
  lines.push('## 三、变更');
  lines.push('');
  lines.push(
    `- 项目变更 ${model.changes.projectChanges.length} 次，基线变更 ${model.changes.baselineChanges.length} 次，临时任务 ${model.changes.tempTasks.length} 项`
  );
  lines.push(`- 基线累计调整 ${model.changes.baselineDeltaHours}h：${model.changes.note}`);
  lines.push('');
  lines.push('## 四、工时投向');
  lines.push('');
  lines.push(
    `- 项目工作 ${model.effort.projectHours}h（${Math.round(model.effort.mix.project * 100)}%），非项目 ${model.effort.nonProjectHours}h，计划外 ${model.effort.unplannedHours}h`
  );
  for (const row of model.effort.byMember.slice(0, 10)) {
    lines.push(`- ${row.userName}：${row.hours}h（${row.entries} 条）`);
  }
  lines.push('');
  lines.push('## 五、质量与健康');
  lines.push('');
  lines.push(
    `- 验收 ${model.acceptance.total} 次，通过 ${model.acceptance.approved}，退回 ${model.acceptance.returned}，一次通过率 ${model.acceptance.firstPassRate == null ? '—' : Math.round(model.acceptance.firstPassRate * 100) + '%'}`
  );
  lines.push(`- Issue：${model.issues.note}`);
  lines.push(
    `- 最新健康度：${model.health.latest ? `${model.health.latest.score} 分 / ${model.health.latest.level}` : '暂无历史'}`
  );
  if (model.health.notes?.deviation) lines.push(`- 偏差说明：${model.health.notes.deviation}`);
  if (model.health.notes?.mitigation) lines.push(`- 应对措施：${model.health.notes.mitigation}`);
  lines.push('');
  lines.push(`> 生成时间：${model.asOf}；数据来源：站内日报、验收、变更、健康历史。`);
  return lines.join('\n');
}

export function buildRetrospective(projectId, { asOf = toDateStr() } = {}) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) return null;
  const earned = projectEarnedValue(project.id, asOf);
  const tasks = projectLeafTasks(project.id);
  const baselineBac = number(project.baselineBacHours);

  const topTasks = tasks
    .filter((task) => number(task.baselineBacHours) > 0)
    .map((task) => {
      const base = number(task.baselineBacHours);
      const actual = task.acceptanceStatus === 'approved' || task.status === 'done'
        ? number(task.acHours)
        : number(task.acHours) + remainingOfTask(task);
      return {
        taskId: task.id,
        title: task.title,
        owner: task.assignee || '',
        baselineBacHours: round(base, 1),
        actualHours: round(actual, 1),
        deltaHours: round(actual - base, 1),
        deltaRatio: base > 0 ? round((actual - base) / base, 3) : 0
      };
    })
    .sort((a, b) => Math.abs(b.deltaHours) - Math.abs(a.deltaHours))
    .slice(0, 10);

  const projectChanges = db
    .prepare('SELECT * FROM projectChanges WHERE projectId = ? ORDER BY id')
    .all(project.id)
    .map((row) => ({
      id: row.id,
      code: row.code,
      status: row.status,
      applicant: row.applicant,
      reason: row.reason,
      createdAt: row.createdAt,
      finishedAt: row.finishedAt,
      appliedAt: row.appliedAt
    }));
  const baselineChanges = db
    .prepare('SELECT * FROM baselineChanges WHERE projectId = ? ORDER BY id')
    .all(project.id)
    .map((row) => ({
      id: row.id,
      source: row.source,
      status: row.status,
      applicant: row.applicant,
      approver: row.approver,
      reason: row.reason,
      bacBefore: round(number(row.bacBefore), 1),
      bacAfter: round(number(row.bacAfter), 1),
      deltaHours: round(number(row.bacAfter) - number(row.bacBefore), 1),
      appliedAt: row.appliedAt,
      decidedAt: row.decidedAt
    }));
  const tempTasks = db
    .prepare('SELECT * FROM tempTaskRequests WHERE projectId = ? ORDER BY id')
    .all(project.id)
    .map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      estimateHours: round(number(row.estimateHours), 1),
      applicant: row.assignee,
      reviewer: row.reviewer,
      appliedAt: row.appliedAt,
      decidedAt: row.decidedAt
    }));
  const baselineDelta = baselineChanges
    .filter((row) => row.status === 'applied' || row.status === 'approved')
    .reduce((sum, row) => sum + row.deltaHours, 0);

  const issueRows = db.prepare('SELECT * FROM issues WHERE projectId = ?').all(project.id);
  const openIssues = issueRows.filter((row) => row.status !== 'closed' && row.status !== 'resolved');
  const issues = {
    total: issueRows.length,
    open: openIssues.length,
    byStatus: issueRows.reduce((acc, row) => {
      acc[row.status] = (acc[row.status] || 0) + 1;
      return acc;
    }, {}),
    byType: issueRows.reduce((acc, row) => {
      acc[row.type] = (acc[row.type] || 0) + 1;
      return acc;
    }, {}),
    list: issueRows.slice(0, 20),
    note:
      issueRows.length === 0
        ? '未登记 Issue'
        : `共 ${issueRows.length} 条，未关闭 ${openIssues.length} 条`
  };

  const schedule = {
    baselineFinishDate: project.baselineFinishDate || null,
    forecastFinishDate: earned?.forecastFinishDate || null,
    actualFinishDate: project.completedAt ? dayOf(project.completedAt) : project.endDate || null,
    delayWorkdays: earned?.forecastDelayWorkdays ?? 0,
    baselineBacHours: baselineBac || null,
    bacHours: earned?.bac ?? 0
  };
  const cost = {
    bac: earned?.bac ?? 0,
    ac: earned?.ac ?? 0,
    eac: earned?.eac ?? 0,
    vac: earned?.vac ?? 0,
    spi: earned?.spi ?? null,
    cpi: earned?.cpi ?? null,
    percentComplete: earned?.percentComplete ?? 0,
    scoreEnabled: earned?.scoreEnabled ?? false
  };

  const model = {
    asOf,
    project: {
      id: project.id,
      code: project.code,
      name: project.name,
      owner: project.owner,
      status: project.status,
      priority: project.priority,
      startDate: project.startDate || null,
      endDate: project.endDate || null,
      baselineLockedAt: project.baselineLockedAt || null
    },
    schedule,
    cost,
    variance: {
      topTasks,
      note:
        tasks.filter((task) => number(task.baselineBacHours) > 0).length === 0
          ? '没有带基线的工作任务，无法计算任务级偏差。'
          : `按 |实际/预测 − 基线| 排序，取前 ${topTasks.length} 项。`
    },
    changes: {
      projectChanges,
      baselineChanges,
      tempTasks,
      baselineDeltaHours: round(baselineDelta, 1),
      note:
        baselineDelta === 0
          ? '基线未发生调整，偏差完整保留。'
          : `基线累计调整 ${round(baselineDelta, 1)}h，复盘时需区分“真实偏差”和“被变更吸收的偏差”。`
    },
    effort: effortStats(project),
    acceptance: acceptanceStats(project.id),
    issues,
    health: healthStats(project.id, asOf)
  };
  return { ...model, markdown: markdownOf(model) };
}
