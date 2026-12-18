import { configValue, db } from './db.js';
import { addDays, earnedValueFrom, workdayCount } from './earned-value.js';
import { isCalendarWorkday } from './calendar.js';

/**
 * 阶段三五维健康度：进度 SPI、里程碑、成本 CPI、风险、数据可信度。
 * 规则与阈值全部读 appConfig；分数可复算，扣分项可下钻到任务/成员/日报。
 */

const DIMENSION_META = {
  schedule: { label: '进度（SPI）', configKey: 'healthWeightSchedule' },
  milestone: { label: '里程碑', configKey: 'healthWeightMilestone' },
  cost: { label: '成本（CPI）', configKey: 'healthWeightCost' },
  risk: { label: '风险', configKey: 'healthWeightRisk' },
  data: { label: '数据可信度', configKey: 'healthWeightData' }
};

const LEVEL_META = {
  green: { key: 'healthy', label: '进展正常', tone: 'success' },
  yellow: { key: 'risk', label: '需关注', tone: 'warning' },
  red: { key: 'risk', label: '高风险', tone: 'danger' }
};

const CONFIG_LABELS = [
  ['healthWeightSchedule', '进度权重'],
  ['healthWeightMilestone', '里程碑权重'],
  ['healthWeightCost', '成本权重'],
  ['healthWeightRisk', '风险权重'],
  ['healthWeightData', '数据可信度权重'],
  ['healthScheduleBands', 'SPI 档位'],
  ['healthMilestoneBands', '里程碑延期档位（工作日）'],
  ['healthCostBands', 'CPI 档位'],
  ['healthRiskBands', '风险暴露档位'],
  ['healthDataBands', '数据质量档位'],
  ['healthScores', '四档得分'],
  ['healthGreenThreshold', '绿色阈值'],
  ['healthYellowThreshold', '黄色阈值'],
  ['healthStabilizeWorkdays', '防抖确认工作日'],
  ['healthMilestoneRedDays', '里程碑直接判红天数'],
  ['healthCriticalBlockDays', '关键路径阻塞判黄天数'],
  ['healthReportWindowDays', '日报提交率统计窗口'],
  ['healthReportLowRate', '数据可信度低阈值'],
  ['healthAcceptanceTimelyDays', '验收及时天数'],
  ['pvScoreFloor', 'PV 参与评分下限']
];

function config(key) {
  return configValue(key, undefined);
}

/** 叶子任务：父节点只做汇总，不参与挣值与健康度计算 */
function leafTasksOf(tasks) {
  const parentIds = new Set(tasks.filter((task) => task.parentId).map((task) => task.parentId));
  return tasks.filter((task) => !parentIds.has(task.id));
}

function groupByProject(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = Number(row.projectId);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
}

/**
 * 健康度/EVM 输入批量预取（架构评审阻塞 1）：
 * 一次读取项目、任务、依赖、Issue、验收、日报、健康历史与备注，20 个项目固定 8 条 SQL，
 * 后续逐项目计算全部在内存完成，不再产生 N+1。
 */
function emptyHealthDataset() {
  return {
    projects: new Map(),
    tasks: new Map(),
    deps: new Map(),
    issues: new Map(),
    acceptances: new Map(),
    reports: [],
    histories: new Map(),
    notes: new Map()
  };
}

function mergeHealthDataset(target, source) {
  for (const key of ['projects', 'tasks', 'deps', 'issues', 'acceptances', 'histories', 'notes']) {
    for (const [id, value] of source[key]) target[key].set(id, value);
  }
  // 日报窗口是全局数据，只保留首次加载结果，避免重复请求时数组翻倍
  if (!target.reports.length) target.reports = source.reports;
}

function loadHealthDataset(ids, day) {
  const list = Array.from(new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0)));
  const empty = emptyHealthDataset();
  if (!list.length) return empty;
  const placeholders = list.map(() => '?').join(',');
  const projects = db
    .prepare(`SELECT * FROM projects WHERE id IN (${placeholders})`)
    .all(...list);
  const tasks = db
    .prepare(`SELECT * FROM tasks WHERE projectId IN (${placeholders}) ORDER BY sortOrder, id`)
    .all(...list);
  const deps = db
    .prepare(
      `SELECT d.taskId, d.dependsOnId FROM taskDependencies d
       JOIN tasks t ON t.id = d.taskId WHERE t.projectId IN (${placeholders})`
    )
    .all(...list);
  const issues = db.prepare(`SELECT * FROM issues WHERE projectId IN (${placeholders})`).all(...list);
  const acceptances = db
    .prepare(
      `SELECT a.*, t.title AS taskTitle, t.projectId AS projectId FROM taskAcceptances a
       JOIN tasks t ON t.id = a.taskId WHERE t.projectId IN (${placeholders})`
    )
    .all(...list);
  const reports = db
    .prepare(
      `SELECT author, reportDate FROM dailyReports
       WHERE submittedAt IS NOT NULL AND reportDate >= ? AND reportDate <= ?`
    )
    .all(addDays(day, -90), day);
  const histories = db
    .prepare(
      `SELECT * FROM projectHealthHistories WHERE projectId IN (${placeholders}) AND date <= ?
       ORDER BY projectId, date DESC`
    )
    .all(...list, day);
  const notes = db.prepare(`SELECT * FROM projectHealthNotes WHERE projectId IN (${placeholders})`).all(...list);

  const depsByProject = new Map();
  const projectIdByTask = new Map(tasks.map((task) => [Number(task.id), Number(task.projectId)]));
  for (const dep of deps) {
    const projectId = projectIdByTask.get(Number(dep.taskId));
    if (!projectId) continue;
    if (!depsByProject.has(projectId)) depsByProject.set(projectId, []);
    depsByProject.get(projectId).push(dep);
  }
  return {
    projects: new Map(projects.map((row) => [Number(row.id), row])),
    tasks: groupByProject(tasks),
    deps: depsByProject,
    issues: groupByProject(issues),
    acceptances: groupByProject(acceptances),
    reports,
    histories: groupByProject(histories),
    notes: new Map(notes.map((row) => [Number(row.projectId), row]))
  };
}

/**
 * 请求级健康度数据集：同一请求内多次批量计算（列表上下文 + 摘要装配）共用一次预取。
 * 缺项目时只补查缺的那部分，已加载数据不再重复查。
 */
export function ensureHealthDataset(req, projectIds, date) {
  const ids = Array.from(
    new Set((projectIds || []).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))
  );
  const day = String(date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  if (!req) return loadHealthDataset(ids, day);
  let store = req.__healthDataset;
  if (!store || store.day !== day) {
    store = { day, ids: new Set(), data: emptyHealthDataset() };
    req.__healthDataset = store;
  }
  const missing = ids.filter((id) => !store.ids.has(id));
  if (missing.length) {
    mergeHealthDataset(store.data, loadHealthDataset(missing, day));
    for (const id of missing) store.ids.add(id);
  }
  return store.data;
}

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(number(value) * factor) / factor;
}

function scoreBands() {
  const configured = config('healthScores');
  return Array.isArray(configured) && configured.length === 4 ? configured.map(Number) : [100, 70, 40, 0];
}

/** 越高越好：value >= b0 → 100；[b1,b0) → 70；[b2,b1) → 40；<b2 → 0 */
function higherBetterScore(value, bands) {
  const scores = scoreBands();
  if (value == null) return { score: scores[0], band: 0 };
  if (value >= bands[0]) return { score: scores[0], band: 0 };
  if (value >= bands[1]) return { score: scores[1], band: 1 };
  if (value >= bands[2]) return { score: scores[2], band: 2 };
  return { score: scores[3], band: 3 };
}

/** 越低越好：value < b0 → 100；[b0,b1) → 70；[b1,b2) → 40；>=b2 → 0 */
function lowerBetterScore(value, bands) {
  const scores = scoreBands();
  if (value == null) return { score: scores[0], band: 0 };
  if (value < bands[0]) return { score: scores[0], band: 0 };
  if (value < bands[1]) return { score: scores[1], band: 1 };
  if (value < bands[2]) return { score: scores[2], band: 2 };
  return { score: scores[3], band: 3 };
}

function bandsOf(key, fallback) {
  const value = config(key);
  return Array.isArray(value) && value.length === 3 ? value.map(Number) : fallback;
}

/** 数据可信度为两个四档分量的加权结果，再吸附到四档，保持「单项 100/70/40/0」口径 */
function snapScore(value) {
  const scores = scoreBands();
  let best = 0;
  let distance = Infinity;
  scores.forEach((item, index) => {
    const gap = Math.abs(value - item);
    if (gap < distance) {
      best = index;
      distance = gap;
    }
  });
  return { score: scores[best], band: best };
}

function levelOf(score) {
  const green = number(config('healthGreenThreshold'), 80);
  const yellow = number(config('healthYellowThreshold'), 60);
  if (score >= green) return 'green';
  if (score >= yellow) return 'yellow';
  return 'red';
}

function recentWorkdaysEnding(date, count) {
  const days = [];
  let cursor = date;
  let guard = 0;
  while (days.length < count && guard < 40) {
    if (isCalendarWorkday(cursor)) days.push(cursor);
    cursor = addDays(cursor, -1);
    guard += 1;
  }
  return days.reverse();
}

function memberLink(name) {
  return `/team/members?name=${encodeURIComponent(name)}`;
}

function reportLink(author, date) {
  return `/daily-reports?author=${encodeURIComponent(author)}&date=${date}`;
}

function taskLink(projectId, taskId) {
  return `/projects/${projectId}?task=${taskId}`;
}

function issueLink(issueId) {
  return `/issues/${issueId}`;
}

function closeReasonList(rows, limit = 5) {
  return rows.slice(0, limit).map((row) => ({
    id: row.id,
    title: row.title,
    detail: row.detail || '',
    link: row.link
  }));
}

function lifecycleHealth(project, progress = 0) {
  if (project.status === 'completed') {
    return { level: 'green', key: 'completed', label: '已完成', tone: 'success', lifecycle: true };
  }
  if (project.status === 'aborted') {
    return { level: 'red', key: 'aborted', label: '已终止', tone: 'danger', lifecycle: true };
  }
  if (project.status === 'on_hold') {
    return { level: 'yellow', key: 'paused', label: '已暂停', tone: 'neutral', lifecycle: true };
  }
  if (progress >= 100) {
    return { level: 'green', key: 'wrapup', label: '待收尾', tone: 'info', lifecycle: true };
  }
  return null;
}

/**
 * 验收及时率唯一口径（S2）：已决 = 已审 + 超时未审；及时 = 已审且用时 ≤ 阈值。
 * 健康度「数据」维度与团队健康「数据质量」必须共用此函数，避免同一指标两套分母。
 */
export function acceptanceTimeliness(rows, { date, timelyDays }) {
  const threshold = Math.max(1, number(timelyDays, 3));
  let decided = 0;
  let timely = 0;
  const late = [];
  for (const item of rows || []) {
    if (item.reviewedAt) {
      decided += 1;
      const daysUsed = Math.max(
        0,
        workdayCount(addDays(String(item.appliedAt || '').slice(0, 10), 1), String(item.reviewedAt).slice(0, 10))
      );
      if (daysUsed <= threshold) timely += 1;
      else late.push({ kind: 'reviewed', item, days: daysUsed });
    } else if (item.appliedAt) {
      const waiting = workdayCount(addDays(String(item.appliedAt).slice(0, 10), 1), date);
      if (waiting > threshold) {
        decided += 1;
        late.push({ kind: 'pending', item, days: waiting });
      }
    }
  }
  return { decided, timely, rate: decided > 0 ? timely / decided : null, timelyDays: threshold, late };
}

function reportQuality(tasks, acceptanceRows, reports, reportDay) {
  const names = [
    ...new Set(
      (tasks || []).flatMap((task) => {
        const list = [];
        if (task.assignee) list.push(task.assignee);
        try {
          const parsed = JSON.parse(task.assignees || '[]');
          if (Array.isArray(parsed)) list.push(...parsed);
        } catch {
          // 忽略异常 JSON，退回主责任人
        }
        return list.filter(Boolean);
      })
    )
  ];
  const windowDays = Math.max(1, number(config('healthReportWindowDays'), 5));
  const days = recentWorkdaysEnding(reportDay, windowDays);
  const expected = names.length * days.length;
  let submitted = 0;
  const memberRows = [];
  if (expected > 0) {
    const daySet = new Set(days);
    const nameSet = new Set(names);
    const submittedSet = new Set();
    for (const row of reports || []) {
      if (!daySet.has(row.reportDate) || !nameSet.has(row.author)) continue;
      submittedSet.add(`${row.author}|${row.reportDate}`);
    }
    submitted = submittedSet.size;
    for (const name of names) {
      const missing = days.filter((day) => !submittedSet.has(`${name}|${day}`));
      memberRows.push({
        userName: name,
        member: null,
        expectedDays: days.length,
        submittedDays: days.length - missing.length,
        rate: round((days.length - missing.length) / days.length, 3),
        missingDates: missing,
        drills: missing.slice(0, 3).map((day) => ({
          type: 'report',
          id: `${name}-${day}`,
          title: `${name} ${day} 未提交日报`,
          detail: '已提交日报才计入提交率；可进入审阅页查看当日记录',
          link: reportLink(name, day)
        }))
      });
    }
  }
  const rate = expected > 0 ? submitted / expected : null;

  const acceptances = acceptanceRows || [];
  const acceptance = acceptanceTimeliness(acceptances, {
    date: reportDay,
    timelyDays: config('healthAcceptanceTimelyDays')
  });
  const lateDrills = acceptance.late.map(({ kind, item, days }) => ({
    type: 'task',
    id: item.taskId,
    title: item.taskTitle,
    detail:
      kind === 'reviewed'
        ? `验收等待 ${days} 个工作日（阈值 ${acceptance.timelyDays}）`
        : `验收已等待 ${days} 个工作日，超过阈值 ${acceptance.timelyDays}`,
    link: `/acceptances?projectId=${item.projectId}`
  }));
  return {
    names,
    windowDays,
    days,
    expected,
    submitted,
    rate,
    memberRows,
    acceptance: {
      decided: acceptance.decided,
      timely: acceptance.timely,
      rate: acceptance.rate,
      timelyDays: acceptance.timelyDays,
      lateDrills: lateDrills.slice(0, 4)
    }
  };
}

function riskExposure(issuesInput, tasksInput, date, criticalTasks) {
  const weights = { P0: 4, P1: 3, P2: 2, P3: 1 };
  const issues = (issuesInput || []).filter((issue) => ['open', 'in_progress', 'reopened'].includes(issue.status));
  const issuePoints = issues.reduce((sum, issue) => sum + (weights[issue.severity] || 1), 0);
  const tasks = leafTasksOf(tasksInput || []);
  const blocked = tasks.filter((task) => Number(task.blocked) === 1);
  const blockedCritical = criticalTasks.filter((task) => Number(task.blocked) === 1);
  const overdueCritical = criticalTasks.filter(
    (task) => task.dueDate && task.dueDate < date && number(task.confirmedProgress) < 100
  );
  const points = issuePoints + blockedCritical.length * 3 + overdueCritical.length * 2;
  const drills = [];
  for (const issue of issues.slice(0, 3)) {
    drills.push({
      type: 'issue',
      id: issue.id,
      title: issue.title,
      detail: `${issue.severity} ${issue.type}｜负责人 ${issue.owner || '-'}`,
      link: issueLink(issue.id)
    });
  }
  for (const task of blockedCritical.slice(0, 3)) {
    drills.push({
      type: 'task',
      id: task.id,
      title: task.title,
      detail: `关键任务阻塞：${task.blocker || '未填写原因'}`,
      link: taskLink(task.projectId, task.id)
    });
  }
  for (const task of overdueCritical.slice(0, 2)) {
    drills.push({
      type: 'task',
      id: task.id,
      title: task.title,
      detail: `关键任务逾期：计划 ${task.dueDate}，确认进度 ${number(task.confirmedProgress)}%`,
      link: taskLink(task.projectId, task.id)
    });
  }
  return {
    points,
    issuePoints,
    blockedCritical: blockedCritical.length,
    overdueCritical: overdueCritical.length,
    blockedCount: blocked.length,
    issues: issues.length,
    drills
  };
}

/** 已按 projectId、date DESC 预先排序的健康历史；全部在内存中查找 */
function previousHistoryOf(histories, date) {
  return (histories || []).find((row) => row.date < date) || null;
}

function todayHistoryOf(histories, date) {
  return (histories || []).find((row) => row.date === date) || null;
}

function historyTrendOf(histories, date, limit = 10) {
  return (histories || [])
    .filter((row) => row.date <= date)
    .slice(0, limit)
    .reverse()
    .map((row) => ({ date: row.date, score: row.score, rawLevel: row.rawLevel, level: row.finalLevel }));
}

function applyStabilization(histories, date, rawLevel, score) {
  const existing = todayHistoryOf(histories, date);
  if (existing && existing.rawLevel === rawLevel) {
    return { finalLevel: existing.finalLevel, pendingChange: null, previous: previousHistoryOf(histories, date) };
  }
  const previous = previousHistoryOf(histories, date);
  if (!previous) return { finalLevel: rawLevel, pendingChange: null, previous: null };
  if (rawLevel === previous.finalLevel) {
    return { finalLevel: rawLevel, pendingChange: null, previous };
  }
  const stabilize = Math.max(1, number(config('healthStabilizeWorkdays'), 2));
  if (stabilize > 1 && previous.rawLevel === rawLevel) {
    return { finalLevel: rawLevel, pendingChange: null, previous };
  }
  return {
    finalLevel: previous.finalLevel,
    previous,
    pendingChange: {
      level: rawLevel,
      retained: previous.finalLevel,
      since: previous.date,
      workdays: stabilize,
      message: `当日计算为${levelWord(rawLevel)}，上一工作日为${levelWord(previous.finalLevel)}；需连续 ${stabilize} 个工作日满足才变色，暂维持${
        levelWord(previous.finalLevel)
      }`
    }
  };
}

function levelWord(level) {
  return { green: '绿', yellow: '黄', red: '红' }[level] || level;
}

/**
 * 单项目健康度核心：所有输入来自批内数据集，函数内部不再产生 SQL。
 * computeProjectHealth / computeProjectHealthBatch 共用同一实现，保证单查与批量 0 差异。
 */
function computeHealthFromDataset(project, day, data, { record = false } = {}) {
  const projectId = Number(project.id);
  const allTasks = data.tasks.get(projectId) || [];
  const tasks = leafTasksOf(allTasks);
  const deps = data.deps.get(projectId) || [];
  const issues = data.issues.get(projectId) || [];
  const acceptanceRows = data.acceptances.get(projectId) || [];
  const histories = data.histories.get(projectId) || [];
  const healthNotes = data.notes.get(projectId) || null;
  const earned = earnedValueFrom(project, allTasks, deps, day);
  const lifecycle = lifecycleHealth(project, earned?.bac > 0 ? (number(earned.ev) / number(earned.bac)) * 100 : 0);
  if (lifecycle) {
    const result = {
      projectId,
      projectCode: project.code,
      projectName: project.name,
      date: day,
      score: lifecycle.level === 'green' ? 100 : lifecycle.level === 'yellow' ? 60 : 0,
      rawScore: null,
      level: lifecycle.level,
      rawLevel: lifecycle.level,
      ...LEVEL_META[lifecycle.level],
      key: lifecycle.key,
      label: lifecycle.label,
      tone: lifecycle.tone,
      lifecycle: true,
      dimensions: [],
      deductions: [],
      deductionsCount: 0,
      forcedRules: [],
      changed: false,
      previousLevel: null,
      dataLow: false,
      notes: healthNotes,
      notesRequired: false,
      notesMissing: false,
      trend: historyTrendOf(histories, day),
      pendingChange: null,
      earned: {
        bac: earned?.bac ?? 0,
        pv: earned?.pv ?? 0,
        ev: earned?.ev ?? 0,
        ac: earned?.ac ?? 0,
        spi: earned?.spi ?? null,
        cpi: earned?.cpi ?? null,
        eac: earned?.eac ?? null,
        forecastFinishDate: earned?.forecastFinishDate ?? null,
        baselineFinishDate: project.baselineFinishDate || null,
        delayWorkdays: 0
      },
      rules: {
        weights: Object.fromEntries(
          Object.entries(DIMENSION_META).map(([key, metaItem]) => [key, number(config(metaItem.configKey), 0)])
        ),
        weightTotal: 100,
        pvDisabled: !earned?.scoreEnabled,
        pvRatio: earned?.pvRatio ?? 0,
        pvScoreFloor: number(config('pvScoreFloor'), 0.1),
        scores: scoreBands(),
        green: number(config('healthGreenThreshold'), 80),
        yellow: number(config('healthYellowThreshold'), 60),
        stabilizeWorkdays: number(config('healthStabilizeWorkdays'), 2),
        milestoneBands: bandsOf('healthMilestoneBands', [3, 5, 10]),
        scheduleBands: bandsOf('healthScheduleBands', [1, 0.9, 0.8]),
        costBands: bandsOf('healthCostBands', [1, 0.9, 0.8]),
        riskBands: bandsOf('healthRiskBands', [2, 5, 8]),
        dataBands: bandsOf('healthDataBands', [0.9, 0.7, 0.5]),
        configs: CONFIG_LABELS.map(([key, label]) => ({ key, label, value: config(key) }))
      }
    };
    if (record) recordHealth(projectId, day, result);
    return result;
  }

  const criticalIds = new Set(earned?.criticalTaskIds || []);
  const criticalTasks = tasks.filter((task) => criticalIds.has(task.id) || Number(task.isCritical) === 1);

  const scheduleBands = bandsOf('healthScheduleBands', [1, 0.9, 0.8]);
  const costBands = bandsOf('healthCostBands', [1, 0.9, 0.8]);
  const milestoneBands = bandsOf('healthMilestoneBands', [3, 5, 10]);
  const riskBands = bandsOf('healthRiskBands', [2, 5, 8]);
  const dataBands = bandsOf('healthDataBands', [0.9, 0.7, 0.5]);

  const pvDisabled = !earned?.scoreEnabled;
  const dimensions = [];

  // 进度
  if (pvDisabled) {
    dimensions.push({
      key: 'schedule',
      label: DIMENSION_META.schedule.label,
      weight: number(config('healthWeightSchedule'), 30),
      effectiveWeight: 0,
      enabled: false,
      score: null,
      value: earned?.spi ?? null,
      valueLabel: `SPI ${earned?.spi ?? '-'}`,
      reason: `PV 仅占 BAC 的 ${round(number(earned?.pvRatio) * 100, 1)}%，低于 ${round(
        number(config('pvScoreFloor'), 0.1) * 100,
        0
      )}%，SPI 不参与评分`,
      drill: [{ type: 'project', id: projectId, title: project.name, detail: '查看挣值曲线', link: `/projects/${projectId}/cockpit` }]
    });
  } else {
    const scored = higherBetterScore(earned?.spi, scheduleBands);
    const lateTasks = tasks
      .filter((task) => task.dueDate && task.dueDate < day && number(task.confirmedProgress) < 100)
      .sort((a, b) => (a.dueDate > b.dueDate ? 1 : -1))
      .slice(0, 4)
      .map((task) => ({
        type: 'task',
        id: task.id,
        title: task.title,
        detail: `计划 ${task.dueDate}，确认进度 ${number(task.confirmedProgress)}%`,
        link: taskLink(projectId, task.id)
      }));
    dimensions.push({
      key: 'schedule',
      label: DIMENSION_META.schedule.label,
      weight: number(config('healthWeightSchedule'), 30),
      effectiveWeight: number(config('healthWeightSchedule'), 30),
      enabled: true,
      score: scored.score,
      band: scored.band,
      value: earned?.spi ?? null,
      valueLabel: `SPI ${earned?.spi ?? '-'}（PV ${earned?.pv} / EV ${earned?.ev}）`,
      reason:
        scored.band === 0
          ? 'SPI 不低于 1.0，进度符合计划'
          : `SPI ${earned?.spi} 落入第 ${scored.band + 1} 档，低于计划进度`,
      drill: lateTasks
    });
  }

  // 里程碑
  const referenceFinish = project.baselineFinishDate || project.endDate || null;
  const forecastFinish = earned?.forecastFinishDate || null;
  const milestoneDelay =
    referenceFinish && forecastFinish && forecastFinish > referenceFinish
      ? workdayCount(addDays(referenceFinish, 1), forecastFinish)
      : 0;
  const milestoneScored = lowerBetterScore(milestoneDelay, milestoneBands);
  const milestoneDrills = criticalTasks
    .filter((task) => task.dueDate && forecastFinish && task.dueDate < forecastFinish && number(task.confirmedProgress) < 100)
    .sort((a, b) => (a.dueDate > b.dueDate ? 1 : -1))
    .slice(0, 4)
    .map((task) => ({
      type: 'task',
      id: task.id,
      title: task.title,
      detail: `关键任务计划 ${task.dueDate}，预计完工 ${forecastFinish}`,
      link: taskLink(projectId, task.id)
    }));
  dimensions.push({
    key: 'milestone',
    label: DIMENSION_META.milestone.label,
    weight: number(config('healthWeightMilestone'), 25),
    effectiveWeight: number(config('healthWeightMilestone'), 25),
    enabled: true,
    score: milestoneScored.score,
    band: milestoneScored.band,
    value: milestoneDelay,
    valueLabel: `预计延期 ${milestoneDelay} 个工作日（基准 ${referenceFinish || '未设'} → 预计 ${forecastFinish || '-'}）`,
    reason:
      milestoneDelay === 0
        ? '关键里程碑预计不晚于基准'
        : `关键里程碑预计延期 ${milestoneDelay} 个工作日，落入第 ${milestoneScored.band + 1} 档`,
    drill: milestoneDrills
  });

  // 成本
  if (pvDisabled) {
    dimensions.push({
      key: 'cost',
      label: DIMENSION_META.cost.label,
      weight: number(config('healthWeightCost'), 15),
      effectiveWeight: 0,
      enabled: false,
      score: null,
      value: earned?.cpi ?? null,
      valueLabel: `CPI ${earned?.cpi ?? '-'}`,
      reason: `PV 低于 BAC 的 ${round(number(config('pvScoreFloor'), 0.1) * 100, 0)}%，CPI 不参与评分`,
      drill: []
    });
  } else {
    const noAc = !earned || number(earned.ac) <= 0;
    const scored = noAc ? { score: scoreBands()[0], band: 0 } : higherBetterScore(earned?.cpi, costBands);
    const overTasks = tasks
      .filter((task) => number(task.acHours) > 0)
      .sort((a, b) => number(b.acHours) - number(a.acHours))
      .slice(0, 4)
      .map((task) => ({
        type: 'task',
        id: task.id,
        title: task.title,
        detail: `AC ${number(task.acHours)}h / BAC ${number(task.bacHours)}h / 确认 ${number(task.confirmedProgress)}%`,
        link: taskLink(projectId, task.id)
      }));
    dimensions.push({
      key: 'cost',
      label: DIMENSION_META.cost.label,
      weight: number(config('healthWeightCost'), 15),
      effectiveWeight: number(config('healthWeightCost'), 15),
      enabled: true,
      score: scored.score,
      band: scored.band,
      value: earned?.cpi ?? null,
      valueLabel: noAc ? '尚无实际工时' : `CPI ${earned?.cpi}（EV ${earned?.ev} / AC ${earned?.ac}）`,
      reason: noAc
        ? '尚无 AC，成本维度按满分计并标注'
        : scored.band === 0
          ? 'CPI 不低于 1.0，成本效率正常'
          : `CPI ${earned?.cpi} 落入第 ${scored.band + 1} 档，实际成本高于挣值`,
      drill: overTasks
    });
  }

  // 风险
  const risk = riskExposure(issues, allTasks, day, criticalTasks);
  const riskScored = lowerBetterScore(risk.points, riskBands);
  dimensions.push({
    key: 'risk',
    label: DIMENSION_META.risk.label,
    weight: number(config('healthWeightRisk'), 15),
    effectiveWeight: number(config('healthWeightRisk'), 15),
    enabled: true,
    score: riskScored.score,
    band: riskScored.band,
    value: risk.points,
    valueLabel: `风险暴露 ${risk.points} 分（未关闭 ${risk.issues} 个，阻塞关键任务 ${risk.blockedCritical} 个，逾期关键任务 ${risk.overdueCritical} 个）`,
    reason:
      risk.points === 0
        ? '无未关闭风险、无阻塞/逾期关键任务'
        : `风险暴露 ${risk.points} 分，落入第 ${riskScored.band + 1} 档`,
    drill: risk.drills
  });

  // 数据可信度
  const quality = reportQuality(tasks, acceptanceRows, data.reports, day);
  const reportScore = quality.rate == null ? scoreBands()[0] : higherBetterScore(quality.rate, dataBands).score;
  const acceptanceScore =
    quality.acceptance.rate == null ? scoreBands()[0] : higherBetterScore(quality.acceptance.rate, dataBands).score;
  const dataScored = snapScore(reportScore * 0.6 + acceptanceScore * 0.4);
  const lowData = quality.rate != null && quality.rate < number(config('healthReportLowRate'), 0.7);
  const dataDrills = [
    ...quality.memberRows
      .filter((row) => row.rate < 1)
      .slice(0, 4)
      .map((row) => ({
        type: 'member',
        id: row.userName,
        title: `${row.userName} 近 ${quality.windowDays} 个工作日提交 ${row.submittedDays}/${row.expectedDays}`,
        detail: row.missingDates.length ? `缺报：${row.missingDates.join('、')}` : '',
        link: memberLink(row.userName)
      })),
    ...quality.acceptance.lateDrills
  ];
  dimensions.push({
    key: 'data',
    label: DIMENSION_META.data.label,
    weight: number(config('healthWeightData'), 15),
    effectiveWeight: number(config('healthWeightData'), 15),
    enabled: true,
    score: dataScored.score,
    band: dataScored.band,
    value: quality.rate,
    valueLabel: `项目责任人日报提交率 ${quality.rate == null ? '无责任人' : `${round(quality.rate * 100, 0)}%`}，验收及时率 ${
      quality.acceptance.rate == null ? '暂无验收' : `${round(quality.acceptance.rate * 100, 0)}%`
    }`,
    reason: lowData
      ? `近 ${quality.windowDays} 个工作日日报提交率 ${round(quality.rate * 100, 0)}%，低于 ${round(
          number(config('healthReportLowRate'), 0.7) * 100,
          0
        )}%，数据可信度低`
      : '日报与验收记录基本完整',
    low: lowData,
    drill: dataDrills
  });

  // 权重分摊：PV 不足 10% 时剔除 SPI/CPI，剩余维度按比例放大到 100%
  const rawWeights = dimensions.reduce((sum, dim) => sum + dim.weight, 0) || 100;
  const disabledWeights = dimensions.filter((dim) => !dim.enabled).reduce((sum, dim) => sum + dim.weight, 0);
  const enabledWeights = rawWeights - disabledWeights;
  let effective = 0;
  for (const dim of dimensions) {
    if (!dim.enabled) {
      dim.effectiveWeight = 0;
      continue;
    }
    dim.effectiveWeight = disabledWeights > 0 ? round((dim.weight / enabledWeights) * 100, 2) : dim.weight;
    effective += dim.effectiveWeight;
  }
  if (disabledWeights > 0) {
    const enabledDims = dimensions.filter((dim) => dim.enabled);
    const last = enabledDims[enabledDims.length - 1];
    if (last) {
      const delta = round(100 - effective, 2);
      last.effectiveWeight = round(last.effectiveWeight + delta, 2);
      effective = 100;
    }
  }
  const weightTotal = Math.round(effective * 100) / 100;

  let score = 0;
  for (const dim of dimensions) {
    if (!dim.enabled || dim.score == null) continue;
    score += dim.score * dim.effectiveWeight;
  }
  const composite = round(score / 100, 1);

  // 强制规则
  const forcedRules = [];
  const redDays = number(config('healthMilestoneRedDays'), 5);
  if (milestoneDelay > redDays) {
    forcedRules.push({
      code: 'milestone_delay_red',
      label: '关键里程碑预计延期直接判红',
      triggered: true,
      level: 'red',
      detail: `预计延期 ${milestoneDelay} 个工作日，超过阈值 ${redDays}`,
      link: `/projects/${projectId}/cockpit`
    });
  } else {
    forcedRules.push({
      code: 'milestone_delay_red',
      label: '关键里程碑预计延期直接判红',
      triggered: false,
      level: 'red',
      detail: `当前延期 ${milestoneDelay} 个工作日，阈值 ${redDays}`
    });
  }
  const blockDays = number(config('healthCriticalBlockDays'), 3);
  const blockedLong = criticalTasks
    .filter((task) => Number(task.blocked) === 1)
    .map((task) => ({
      task,
      days: task.blockedAt ? workdayCount(addDays(String(task.blockedAt).slice(0, 10), 1), day) : null
    }))
    .filter((item) => item.days != null && item.days > blockDays);
  if (blockedLong.length) {
    forcedRules.push({
      code: 'critical_block_yellow',
      label: '关键路径阻塞超过阈值至少判黄',
      triggered: true,
      level: 'yellow',
      detail: blockedLong
        .slice(0, 3)
        .map((item) => `${item.task.title} 已阻塞 ${item.days} 个工作日`)
        .join('；'),
      link: taskLink(projectId, blockedLong[0].task.id)
    });
  } else {
    forcedRules.push({
      code: 'critical_block_yellow',
      label: '关键路径阻塞超过阈值至少判黄',
      triggered: false,
      level: 'yellow',
      detail: `无阻塞超过 ${blockDays} 个工作日的关键任务`
    });
  }
  forcedRules.push({
    code: 'report_low',
    label: '近 5 个工作日日报提交率低于 70% 加注数据可信度低',
    triggered: Boolean(lowData),
    level: 'info',
    detail: lowData
      ? `提交率 ${round(quality.rate * 100, 0)}%，已加注「数据可信度低」`
      : `提交率 ${quality.rate == null ? '无责任人' : `${round(quality.rate * 100, 0)}%`}`
  });

  let rawLevel = levelOf(composite);
  for (const rule of forcedRules) {
    if (!rule.triggered) continue;
    if (rule.level === 'red') rawLevel = 'red';
    if (rule.level === 'yellow' && rawLevel === 'green') rawLevel = 'yellow';
  }

  const stabilization = applyStabilization(histories, day, rawLevel, composite);
  const finalLevel = stabilization.finalLevel;
  const meta = LEVEL_META[finalLevel];

  // 扣分项：按有效权重×(100-分)/100 倒序取前 3
  const deductions = dimensions
    .filter((dim) => dim.enabled && dim.score != null && dim.score < 100)
    .map((dim) => ({
      dimension: dim.key,
      dimensionLabel: dim.label,
      points: round((dim.effectiveWeight * (100 - dim.score)) / 100, 1),
      score: dim.score,
      reason: dim.reason,
      drill: dim.drill
    }))
    .sort((a, b) => b.points - a.points)
    .slice(0, 3);

  const notes = healthNotes;
  const rules = {
    weights: Object.fromEntries(
      Object.entries(DIMENSION_META).map(([key, metaItem]) => [key, number(config(metaItem.configKey), 0)])
    ),
    weightTotal,
    pvDisabled,
    pvRatio: earned?.pvRatio ?? 0,
    pvScoreFloor: number(config('pvScoreFloor'), 0.1),
    scores: scoreBands(),
    green: number(config('healthGreenThreshold'), 80),
    yellow: number(config('healthYellowThreshold'), 60),
    stabilizeWorkdays: number(config('healthStabilizeWorkdays'), 2),
    milestoneBands,
    scheduleBands,
    costBands,
    riskBands,
    dataBands,
    configs: CONFIG_LABELS.map(([key, label]) => ({ key, label, value: config(key) }))
  };

  const result = {
    projectId,
    projectCode: project.code,
    projectName: project.name,
    date: day,
    score: composite,
    rawScore: composite,
    level: finalLevel,
    rawLevel,
    key: meta.key,
    label: meta.label,
    tone: meta.tone,
    lifecycle: false,
    changed: stabilization.previous ? finalLevel !== stabilization.previous.finalLevel : false,
    pendingChange: stabilization.pendingChange,
    previousLevel: stabilization.previous?.finalLevel || null,
    dimensions,
    deductions,
    deductionsCount: deductions.length,
    forcedRules,
    dataLow: lowData,
    notes,
    notesRequired: finalLevel !== 'green',
    notesMissing: finalLevel !== 'green' && !(notes?.deviation && notes?.mitigation),
    trend: historyTrendOf(histories, day),
    earned: {
      bac: earned?.bac ?? 0,
      pv: earned?.pv ?? 0,
      ev: earned?.ev ?? 0,
      ac: earned?.ac ?? 0,
      spi: earned?.spi ?? null,
      cpi: earned?.cpi ?? null,
      eac: earned?.eac ?? null,
      forecastFinishDate: forecastFinish,
      baselineFinishDate: project.baselineFinishDate || null,
      delayWorkdays: milestoneDelay
    },
    rules
  };

  if (record) recordHealth(projectId, day, result);
  return result;
}

/**
 * 单项目健康度：与批量共用同一数据集与核心算法，仅在入口预取 1 个项目的数据。
 * record=true 时把当日结果写入历史（供每日快照与手工重算）。
 */
export function computeProjectHealth(projectOrId, { date, record = false } = {}) {
  const projectId = typeof projectOrId === 'object' ? Number(projectOrId.id) : Number(projectOrId);
  if (!Number.isInteger(projectId) || projectId <= 0) return null;
  const day = String(date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const data = loadHealthDataset([projectId], day);
  const project = data.projects.get(projectId);
  if (!project) return null;
  return computeHealthFromDataset(project, day, data, { record });
}

/**
 * 批量健康度：列表页 attention 排序、mine=risk 与 health 筛选使用。
 * 8 条 SQL 预取全部输入，逐项目在内存计算；完成/中止/暂停直接短路。
 * 返回 Map<projectId, health>，不写历史快照。
 */
export function computeProjectHealthBatch(projectIds, date, req = null) {
  const ids = Array.from(
    new Set((projectIds || []).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))
  );
  const day = String(date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const result = new Map();
  if (!ids.length) return result;
  const data = ensureHealthDataset(req, ids, day);
  for (const id of ids) {
    const project = data.projects.get(id);
    if (!project) {
      result.set(id, null);
      continue;
    }
    const status = project.status;
    const lifecycle =
      status === 'completed'
        ? { score: 100, level: 'green', key: 'completed', label: '已完成', tone: 'success', lifecycle: true }
        : status === 'aborted'
          ? { score: 0, level: 'red', key: 'aborted', label: '已终止', tone: 'danger', lifecycle: true }
          : status === 'on_hold'
            ? { score: 60, level: 'yellow', key: 'paused', label: '已暂停', tone: 'neutral', lifecycle: true }
            : null;
    if (lifecycle) {
      result.set(id, { ...lifecycle, notesMissing: false, pendingChange: null });
      continue;
    }
    result.set(id, computeHealthFromDataset(project, day, data));
  }
  return result;
}

export function recordHealth(projectId, date, resultInput = null) {
  const day = String(date || '').slice(0, 10);
  const result = resultInput || computeProjectHealth(projectId, { date: day });
  if (!result || !day) return result;
  db.prepare(
    `INSERT INTO projectHealthHistories
       (projectId, date, rawLevel, finalLevel, score, rawScore, dimensions, reasons, forced, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(projectId, date) DO UPDATE SET
       rawLevel = excluded.rawLevel, finalLevel = excluded.finalLevel,
       score = excluded.score, rawScore = excluded.rawScore,
       dimensions = excluded.dimensions, reasons = excluded.reasons,
       forced = excluded.forced`
  ).run(
    result.projectId ?? projectId,
    day,
    result.rawLevel,
    result.level,
    result.score,
    result.rawScore ?? result.score,
    JSON.stringify(result.dimensions.map((dim) => ({
      key: dim.key,
      label: dim.label,
      weight: dim.weight,
      effectiveWeight: dim.effectiveWeight,
      enabled: dim.enabled,
      score: dim.score,
      value: dim.value,
      valueLabel: dim.valueLabel,
      reason: dim.reason
    }))),
    JSON.stringify(result.deductions),
    JSON.stringify(result.forcedRules),
    new Date().toISOString()
  );
  return result;
}

export function recordAllHealth(date) {
  const day = String(date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const projects = db.prepare('SELECT id FROM projects ORDER BY id').all();
  return projects
    .map((project) => recordHealth(project.id, day))
    .filter(Boolean)
    .map((item) => ({
      projectId: item.projectId,
      projectCode: item.projectCode,
      projectName: item.projectName,
      score: item.score,
      rawLevel: item.rawLevel,
      level: item.level,
      pendingChange: item.pendingChange
    }));
}

export function saveHealthNote(projectId, { deviation, mitigation, operator }) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) {
    const error = new Error('项目不存在');
    error.status = 404;
    throw error;
  }
  const health = computeProjectHealth(projectId);
  if (health?.notesRequired) {
    if (!String(deviation || '').trim() || !String(mitigation || '').trim()) {
      const error = new Error('黄/红项目必须同时填写偏差说明与应对措施');
      error.status = 400;
      throw error;
    }
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO projectHealthNotes (projectId, deviation, mitigation, updatedBy, updatedAt)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(projectId) DO UPDATE SET
       deviation = excluded.deviation, mitigation = excluded.mitigation,
       updatedBy = excluded.updatedBy, updatedAt = excluded.updatedAt`
  ).run(Number(projectId), String(deviation || ''), String(mitigation || ''), operator || '', now);
  return {
    projectId: Number(projectId),
    deviation: String(deviation || ''),
    mitigation: String(mitigation || ''),
    updatedBy: operator || '',
    updatedAt: now
  };
}

export { DIMENSION_META, LEVEL_META, LEVEL_META as HEALTH_LEVEL_META };
