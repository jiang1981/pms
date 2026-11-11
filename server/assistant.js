import { configValue, db } from './db.js';
import { toDateStr } from './date.js';
import { classifyEvidence } from './evidence.js';

/**
 * 阶段四：智能辅助。
 * 只读取站内数据（任务、日报、验收证据），不请求 GitHub/飞书等外部平台；
 * 生成的是建议，不自动提交、不编造工时。
 */

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function shiftDate(value, days) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function projectFilter(projectIds) {
  if (!projectIds?.length) return { sql: ' AND 1 = 0', params: [] };
  return { sql: ` AND p.id IN (${projectIds.map(() => '?').join(',')})`, params: projectIds };
}

/** 当前用户的当日任务草稿建议：任务、已有工时、站内证据、建议说明。 */
export function reportDraft({ author, date = toDateStr(), projectIds = [] } = {}) {
  const filter = projectFilter(projectIds);
  const tasks = db
    .prepare(
      `SELECT t.*, p.code AS projectCode, p.name AS projectName
       FROM tasks t JOIN projects p ON p.id = t.projectId
       WHERE p.status IN ('planning', 'in_progress', 'on_hold')
         AND NOT EXISTS (SELECT 1 FROM tasks child WHERE child.parentId = t.id)
         AND (t.assignee = ? OR EXISTS (
           SELECT 1 FROM taskAssignees ta WHERE ta.taskId = t.id AND ta.userName = ?
         ))
         ${filter.sql}
       ORDER BY p.id, t.sortOrder, t.id`
    )
    .all(author, author, ...filter.params);

  const report = db
    .prepare('SELECT * FROM dailyReports WHERE author = ? AND reportDate = ?')
    .get(author, date);
  const items = report
    ? db.prepare('SELECT * FROM dailyReportItems WHERE reportId = ?').all(report.id)
    : [];
  const itemByTask = new Map(items.filter((item) => item.taskId).map((item) => [item.taskId, item]));

  const evidenceDays = number(configValue('assistantEvidenceDays', 7), 7);
  const recentReports = db
    .prepare(
      `SELECT id, reportDate FROM dailyReports
       WHERE author = ? AND reportDate BETWEEN ? AND ? AND submittedAt IS NOT NULL`
    )
    .all(author, shiftDate(date, -evidenceDays), date);
  const evidenceByTask = new Map();
  const evidencePool = [];
  for (const row of recentReports) {
    const rows = db
      .prepare(
        `SELECT i.taskId, i.projectId, e.type, e.url
         FROM dailyReportItems i JOIN dailyReportEvidence e ON e.itemId = i.id
         WHERE i.reportId = ?`
      )
      .all(row.id);
    for (const evidence of rows) {
      const entry = { ...evidence, reportDate: row.reportDate, classification: classifyEvidence(evidence.url, evidence.type) };
      evidencePool.push(entry);
      if (evidence.taskId) {
        if (!evidenceByTask.has(evidence.taskId)) evidenceByTask.set(evidence.taskId, []);
        evidenceByTask.get(evidence.taskId).push(entry);
      }
    }
  }

  const lines = tasks.map((task) => {
    const item = itemByTask.get(task.id);
    const linked = [...(evidenceByTask.get(task.id) || [])];
    const deliverable = String(task.deliverableUrl || '').trim();
    if (deliverable) {
      linked.push({
        type: task.deliverableType || 'link',
        url: deliverable,
        reportDate: '',
        classification: classifyEvidence(deliverable, task.deliverableType)
      });
    }
    const confirmed = Math.round(number(task.confirmedProgress));
    const remaining =
      task.remainingHours == null
        ? Math.max(0, number(task.bacHours) - number(task.acHours))
        : number(task.remainingHours);
    const reason = item
      ? '沿用当日已有条目'
      : confirmed > 0 || number(task.acHours) > 0
        ? '按当前确认进度与剩余工时补全说明'
        : '按任务计划生成说明，工时按今日实际填写';
    const noteParts = [`${task.title}：确认进度 ${confirmed}%，剩余 ${Math.round(remaining * 10) / 10}h`];
    if (linked.length) {
      noteParts.push(`证据来源 ${linked[0].classification.provider || linked[0].classification.label}`);
    }
    return {
      taskId: task.id,
      projectId: task.projectId,
      projectCode: task.projectCode,
      projectName: task.projectName,
      taskTitle: task.title,
      measureMethod: task.measureMethod || 'remaining',
      confirmedProgress: confirmed,
      remainingHours: Math.round(remaining * 10) / 10,
      hours: item && number(item.hours) > 0 ? number(item.hours) : null,
      note: noteParts.join('；'),
      reason,
      evidence: linked.slice(0, 3)
    };
  });

  const text = lines
    .map((line) => {
      const hours = line.hours == null ? '工时待填' : `${line.hours}h`;
      const proof = line.evidence[0] ? `｜证据 ${line.evidence[0].url}` : '';
      return `- ${line.projectName}｜${line.taskTitle}：${hours}，${line.note}${proof}`;
    })
    .join('\n');

  return {
    author,
    date,
    reportId: report?.id || null,
    reportStatus: report?.status || null,
    lines,
    evidence: evidencePool.slice(0, 20),
    text,
    boundary: '仅依据站内任务、日报与证据生成建议；不拉取 GitHub/飞书等外部平台，不自动提交。'
  };
}

const RULES = [
  {
    code: 'note_says_done',
    label: '说明写“完成”但状态未申请完成',
    severity: 'warning',
    match: (context) =>
      /(已完成|完成|done|搞定|关闭)/i.test(context.note) && context.entryStatus !== 'apply_complete'
  },
  {
    code: 'remaining_zero_no_apply',
    label: '剩余为 0 但未申请完成',
    severity: 'warning',
    match: (context) =>
      context.remainingAfter != null && number(context.remainingAfter) === 0 && context.entryStatus !== 'apply_complete'
  },
  {
    code: 'progress_jump',
    label: '进度跳涨但无证据',
    severity: 'warning',
    match: (context) =>
      number(context.progressAfter) - number(context.progressBefore) >= context.jumpThreshold &&
      context.evidenceCount === 0
  },
  {
    code: 'hours_without_note',
    label: '工时较高但无说明',
    severity: 'info',
    match: (context) => number(context.hours) >= context.hoursThreshold && !String(context.note || '').trim()
  },
  {
    code: 'blocked_no_reason',
    label: '标记阻塞但未写原因',
    severity: 'warning',
    match: (context) => context.entryStatus === 'blocked' && !String(context.blockReason || '').trim()
  },
  {
    code: 'apply_complete_no_evidence',
    label: '申请完成但没有证据',
    severity: 'warning',
    match: (context) => context.entryStatus === 'apply_complete' && context.evidenceCount === 0
  }
];

/** 描述与进度不一致：逐条给出规则、说明与日报下钻。 */
export function inconsistencies({ date = toDateStr(), from = '', to = '', projectId = null, projectIds = [] } = {}) {
  const start = from || date;
  const end = to || date;
  const filter = projectFilter(projectIds);
  const params = [start, end];
  let projectSql = filter.sql;
  const projectParams = [...filter.params];
  if (projectId) {
    projectSql += ' AND p.id = ?';
    projectParams.push(Number(projectId));
  }
  const rows = db
    .prepare(
      `SELECT i.*, r.reportDate, r.author, r.status AS reportStatus,
              p.code AS projectCode, p.name AS projectName, t.title AS taskTitle
       FROM dailyReportItems i
       JOIN dailyReports r ON r.id = i.reportId
       JOIN projects p ON p.id = i.projectId
       LEFT JOIN tasks t ON t.id = i.taskId
       WHERE r.reportDate BETWEEN ? AND ? AND r.submittedAt IS NOT NULL
         ${projectSql}
       ORDER BY r.reportDate DESC, i.id`
    )
    .all(...params, ...projectParams);

  const jumpThreshold = number(configValue('assistantProgressJump', 30), 30);
  const hoursThreshold = number(configValue('assistantHoursNoNote', 6), 6);

  const findings = [];
  for (const row of rows) {
    const evidenceCount = db
      .prepare('SELECT COUNT(*) AS count FROM dailyReportEvidence WHERE itemId = ?')
      .get(row.id).count;
    const context = {
      ...row,
      evidenceCount,
      jumpThreshold,
      hoursThreshold
    };
    for (const rule of RULES) {
      if (!rule.match(context)) continue;
      findings.push({
        code: rule.code,
        label: rule.label,
        severity: rule.severity,
        detail: `${row.projectName}｜${row.taskTitle || '项目级条目'}：${row.note || '无说明'}`,
        reportId: row.reportId,
        reportDate: row.reportDate,
        author: row.author,
        projectId: row.projectId,
        projectName: row.projectName,
        taskId: row.taskId,
        taskTitle: row.taskTitle,
        itemId: row.id,
        link: `/daily-reports/${row.reportId}`
      });
    }
  }

  return {
    date,
    from: start,
    to: end,
    checks: RULES.map((rule) => ({ code: rule.code, label: rule.label, severity: rule.severity })),
    summary: {
      total: findings.length,
      warning: findings.filter((item) => item.severity === 'warning').length,
      info: findings.filter((item) => item.severity === 'info').length,
      items: rows.length
    },
    findings
  };
}
