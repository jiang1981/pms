import { db, notify } from './db.js';
import {
  PROJECT_STATUS,
  REQUIREMENT_STATUS,
  assigneesOf,
  isTaskAssignee,
  leafTasks,
  memberOf,
  safeJson
} from './domain.js';
import { dateRangeLabel, daysBetween, toDateStr } from './date.js';
import { httpError } from './validate.js';
import { lockProjectBaseline } from './baseline.js';
import { auditWrite, emitActivity } from './audit-write.js';

export const PROJECT_TRANSITIONS = {
  planning: ['in_progress'],
  in_progress: ['on_hold', 'aborted', 'completed'],
  on_hold: ['in_progress', 'aborted', 'completed'],
  completed: [],
  aborted: []
};

export const PROJECT_LAUNCH_HINT = '请先在项目详情点击「发起启动确认」，发起后项目立即进入「进行中 · 启动确认中」，全部任务责任人确认后转为「进行中」';

export const PROJECT_SUB_STATE = {
  startup_confirming: { label: '启动确认中', tone: 'warning' },
  change_reviewing: { label: '变更审批中', tone: 'warning' },
  running: { label: '进行中', tone: 'neutral' }
};

function hasReviewingProjectChange(projectId) {
  return Boolean(
    db
      .prepare("SELECT 1 FROM projectChanges WHERE projectId = ? AND status = 'reviewing' LIMIT 1")
      .get(projectId)
  );
}

/**
 * 派生子状态：不新增数据库列，按现有启动确认与项目变更数据计算。
 * 启动确认优先于变更审批；两者并存时 changeReviewing 作为附加标记返回。
 * 终态不展示变更子状态（变更发起已被终态拦截，避免历史残留造成误导）。
 */
export function deriveProjectSubState(project, hints = {}) {
  if (!project) {
    return { subState: null, subStateLabel: '', subStateTone: 'neutral', changeReviewing: false };
  }
  const status = project.status;
  // 批量装配传入预取结果，避免逐项目查询；单项目详情不传时保持原查询
  const startup = hints.startup !== undefined ? hints.startup : activeStartupRound(project.id);
  const reviewing =
    hints.reviewing !== undefined
      ? hints.reviewing
      : status !== 'completed' && status !== 'aborted' && hasReviewingProjectChange(project.id);

  if (status === 'planning') {
    return {
      subState: null,
      subStateLabel: '规划中 · 待发起启动确认',
      subStateTone: 'neutral',
      changeReviewing: false
    };
  }
  if (status === 'in_progress') {
    if (startup) {
      return {
        subState: 'startup_confirming',
        subStateLabel: '进行中 · 启动确认中',
        subStateTone: 'warning',
        changeReviewing: reviewing
      };
    }
    if (reviewing) {
      return {
        subState: 'change_reviewing',
        subStateLabel: '进行中 · 变更审批中',
        subStateTone: 'warning',
        changeReviewing: true
      };
    }
    return {
      subState: 'running',
      subStateLabel: '进行中',
      subStateTone: 'success',
      changeReviewing: false
    };
  }
  if (status === 'on_hold') {
    if (reviewing) {
      return {
        subState: 'change_reviewing',
        subStateLabel: '已暂停 · 变更审批中',
        subStateTone: 'warning',
        changeReviewing: true
      };
    }
    return {
      subState: 'running',
      subStateLabel: '已暂停',
      subStateTone: 'warning',
      changeReviewing: false
    };
  }
  return {
    subState: null,
    subStateLabel: statusLabel(status),
    subStateTone: PROJECT_STATUS[status]?.tone || 'neutral',
    changeReviewing: false
  };
}

function statusLabel(status) {
  return PROJECT_STATUS[status]?.label || status;
}

/**
 * 「运行中」子状态的文案与配色跟随项目健康度（projectHealth），
 * 避免健康度显示「有风险」时阶段行仍写「正常推进」。
 * 启动确认中 / 变更审批中属于事件性子状态，保持自身文案。
 */
export function healthAlignedState(state, health) {
  if (!state || !health || state.subState !== 'running') return state;
  if (state.subStateLabel.startsWith('已暂停')) {
    return { ...state, subStateLabel: '已暂停', subStateTone: health.tone };
  }
  const label =
    health.key === 'healthy'
      ? '正常推进'
      : health.key === 'wrapup'
        ? '待结项'
        : health.tone === 'warning'
          ? '需要关注'
          : '存在风险';
  return { ...state, subStateLabel: `进行中 · ${label}`, subStateTone: health.tone };
}

function transitionHint(from) {
  const allowed = PROJECT_TRANSITIONS[from] || [];
  return allowed.length
    ? `当前可以切换为：${allowed.map(statusLabel).join('、')}`
    : '该项目已进入终态，状态无法再调整';
}

export function assertStatusTransition(from, to) {
  if (from === to) return;
  const allowed = PROJECT_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw httpError(
      409,
      `项目当前为「${statusLabel(from)}」，不能改为「${statusLabel(to)}」。${transitionHint(from)}`
    );
  }
}

function labelTask(task) {
  return `「${task.title || '未命名任务'}」`;
}

export function launchCheck(project, tasks) {
  const today = toDateStr();
  const errors = [];
  const warnings = [];
  const leaves = leafTasks(tasks);

  if (!project.startDate || !project.endDate) {
    errors.push('请先为任务填写开始与结束日期，项目周期会据此自动计算');
  } else {
    if (project.endDate < project.startDate) {
      errors.push('项目结束日期早于开始日期，请检查任务日期是否合理');
    } else if (project.endDate < today) {
      errors.push(
        `项目周期已于 ${project.endDate} 结束（已过去 ${daysBetween(project.endDate, today)} 天），请先调整任务的结束日期`
      );
    }
    if (project.startDate > today) {
      warnings.push(`项目开始日期为 ${project.startDate}，启动后计划周期将从未来日期开始`);
    }
  }

  if (!tasks.length) {
    errors.push('项目还没有分解任务，请先创建至少一个任务再启动');
  }

  const missingDue = tasks.filter((task) => !task.dueDate);
  if (missingDue.length) {
    errors.push(
      `${missingDue.length} 个任务缺少截止日期：${missingDue.map(labelTask).join('、')}`
    );
  }

  const brokenRange = tasks.filter(
    (task) => task.startDate && task.dueDate && task.dueDate < task.startDate
  );
  if (brokenRange.length) {
    errors.push(
      `任务截止日期早于开始日期：${brokenRange.map((task) => `${labelTask(task)} ${task.startDate} → ${task.dueDate}`).join('、')}`
    );
  }

  if (project.endDate) {
    const beyond = tasks.filter((task) => task.dueDate && task.dueDate > project.endDate);
    if (beyond.length) {
      errors.push(
        `任务截止日期晚于项目结束日期（${project.endDate}）：${beyond
          .map((task) => `${labelTask(task)} ${task.dueDate}`)
          .join('、')}`
      );
    }
  }

  if (project.startDate) {
    const early = tasks.filter((task) => task.startDate && task.startDate < project.startDate);
    if (early.length) {
      errors.push(
        `任务开始日期早于项目开始日期（${project.startDate}）：${early
          .map((task) => `${labelTask(task)} ${task.startDate}`)
          .join('、')}`
      );
    }
  }

  const overdue = tasks.filter(
    (task) => task.dueDate && task.dueDate < today && Number(task.progress) < 100
  );
  if (overdue.length) {
    warnings.push(
      `${overdue.length} 个任务在启动时已经逾期：${overdue.map(labelTask).join('、')}，建议先调整任务日期或在日报中写回最新进度`
    );
  }

  const unassigned = tasks.filter((task) => assigneesOf(task).length === 0);
  if (unassigned.length) {
    warnings.push(`${unassigned.length} 个任务尚未指定责任人：${unassigned.map(labelTask).join('、')}`);
  }

  const byId = new Map(tasks.map((task) => [task.id, task]));
  const outsideParent = [];
  for (const task of tasks) {
    const parent = task.parentId ? byId.get(task.parentId) : null;
    if (!parent) continue;
    const afterParent = task.dueDate && parent.dueDate && task.dueDate > parent.dueDate;
    const beforeParent = task.startDate && parent.startDate && task.startDate < parent.startDate;
    if (afterParent || beforeParent) {
      outsideParent.push(
        `${labelTask(task)}（${task.startDate || '未设置'} → ${task.dueDate || '未设置'}）超出父任务「${parent.title}」的日期范围`
      );
    }
  }
  if (outsideParent.length) {
    warnings.push(`子任务日期与父任务不一致：${outsideParent.join('；')}`);
  }

  if (project.startDate && project.endDate && project.endDate >= project.startDate) {
    const calendarDays = daysBetween(project.startDate, project.endDate) + 1;
    const owners = new Set(leaves.flatMap((task) => assigneesOf(task)));
    const capacity = calendarDays * Math.max(1, owners.size);
    const workload = Math.round(leaves.reduce((sum, task) => sum + Number(task.estimateDays || 0), 0));
    if (workload > capacity) {
      warnings.push(
        `任务工时合计 ${workload} 人日，超过 ${owners.size || 1} 名责任人在 ${calendarDays} 个自然日内的投入上限 ${capacity} 人日，请确认范围或工期`
      );
    }
  }

  if (!leaves.length) {
    warnings.push('项目还没有可执行的叶子任务，启动后进度将保持 0%');
  }

  return { ok: errors.length === 0, errors, warnings, today, taskCount: tasks.length };
}

export const STARTUP_STATUS = {
  pending: { label: '待确认', tone: 'warning' },
  confirmed: { label: '已确认', tone: 'success' },
  rejected: { label: '已拒绝', tone: 'danger' },
  cancelled: { label: '已终止', tone: 'neutral' }
};

export const STARTUP_ACTION_META = {
  initiate_project_startup: { label: '发起启动确认', tone: 'info' },
  remind_project_startup: { label: '提醒审批人', tone: 'info' },
  auto_confirm_project_startup: { label: '项目负责人任务自动确认', tone: 'success' },
  confirm_project_startup: { label: '确认启动', tone: 'success' },
  reject_project_startup: { label: '拒绝启动', tone: 'danger' },
  withdraw_project_startup: { label: '撤回启动确认', tone: 'neutral' },
  startup_completed: { label: '启动完成', tone: 'success' },
  project_status_rollback: { label: '状态回退 · 启动未通过', tone: 'neutral' },
  // 历史动作：旧版本在全部确认后自动进入进行中时写入，保留可读映射。
  auto_launch_project: { label: '启动完成（历史动作：自动进入进行中）', tone: 'success' }
};

const STARTUP_AUDIT_ACTIONS = Object.keys(STARTUP_ACTION_META);

function startupRoundRows(projectId, round) {
  return db
    .prepare(
      `SELECT c.*, t.title AS taskTitle
       FROM projectStartupConfirmations c
       LEFT JOIN tasks t ON t.id = c.taskId
       WHERE c.projectId = ? AND c.round = ?
       ORDER BY c.id`
    )
    .all(projectId, round);
}

function latestStartupRound(projectId) {
  const maxRound = db
    .prepare('SELECT MAX(round) AS round FROM projectStartupConfirmations WHERE projectId = ?')
    .get(projectId).round;
  if (!maxRound) return { round: 0, rows: [] };
  return { round: maxRound, rows: startupRoundRows(projectId, maxRound) };
}

/** 已发起、尚未有结果（仍有待确认且没有拒绝）的启动确认。 */
export function activeStartupRound(projectId) {
  const project = db.prepare('SELECT status FROM projects WHERE id = ?').get(projectId);
  if (!project || !['planning', 'in_progress'].includes(project.status)) return null;
  const { round, rows } = latestStartupRound(projectId);
  if (!rows.length) return null;
  if (!rows.some((row) => row.status === 'pending')) return null;
  if (rows.some((row) => row.status === 'rejected')) return null;
  return { round, rows };
}

/** 项目详情展示用：最新一轮的进度、自己的邀请记录、成员信息。 */
export function startupState(projectId, actorName) {
  const { round, rows } = latestStartupRound(projectId);
  const project = db.prepare('SELECT status, code FROM projects WHERE id = ?').get(projectId);
  const active = Boolean(
    project &&
      ['planning', 'in_progress'].includes(project.status) &&
      rows.length &&
      rows.some((row) => row.status === 'pending') &&
      !rows.some((row) => row.status === 'rejected')
  );
  const recordView = (row) => ({
    ...row,
    statusMeta: STARTUP_STATUS[row.status] || STARTUP_STATUS.pending,
    member: memberOf(row.ownerName)
  });
  const records = rows.map(recordView);
  // 项目历程按轮次留痕：每轮独立一组确认记录，避免历史轮次被最新一轮覆盖。
  const rounds = db
    .prepare(
      `SELECT DISTINCT round FROM projectStartupConfirmations
       WHERE projectId = ? ORDER BY round ASC`
    )
    .all(projectId)
    .map(({ round: value }) => ({
      round: value,
      records: startupRoundRows(projectId, value).map(recordView)
    }));
  const pendingNames = rows.filter((row) => row.status === 'pending').map((row) => row.ownerName);
  // 复用现有审计留痕表，按项目编号查询全部启动确认动作，形成可查看的时间轴。
  const events = project
    ? db
        .prepare(
          `SELECT id, actor, action, detail, createdAt
           FROM systemAuditLogs
           WHERE target = ? AND action IN (${STARTUP_AUDIT_ACTIONS.map(() => '?').join(', ')})
           ORDER BY createdAt ASC, id ASC`
        )
        .all(project.code, ...STARTUP_AUDIT_ACTIONS)
        .map((event) => ({
          ...event,
          actionLabel: STARTUP_ACTION_META[event.action]?.label || event.action,
          actionTone: STARTUP_ACTION_META[event.action]?.tone || 'neutral',
          member: memberOf(event.actor)
        }))
    : [];
  return {
    active,
    round,
    total: rows.length,
    confirmed: rows.filter((row) => row.status === 'confirmed').length,
    pending: pendingNames.length,
    rejected: rows.filter((row) => row.status === 'rejected').length,
    cancelled: rows.filter((row) => row.status === 'cancelled').length,
    pendingNames,
    records,
    rounds,
    events,
    /** 本轮发起人（审计留痕）+ 等待口径，与需求评审同一格式 */
    initiator:
      [...events]
        .reverse()
        .find(
          (event) =>
            event.action === 'initiate_project_startup' &&
            (!round || new RegExp(`第\\s*${round}\\s*轮`).test(event.detail))
        )?.actor ?? null,
    waitingSince: rows[0]?.createdAt ?? null,
    waitingDays: rows[0]?.createdAt
      ? Math.max(0, daysBetween(toDateStr(new Date(rows[0].createdAt)), toDateStr()))
      : 0,
    myInvite: records.find((row) => row.ownerName === actorName) ?? null
  };
}

function requireStartupActive(project) {
  if (!['planning', 'in_progress'].includes(project.status)) {
    throw httpError(409, '只有「规划中」或「进行中 · 启动确认中」的项目才能发起或处理启动确认');
  }
  const active = activeStartupRound(project.id);
  if (!active) throw httpError(409, '当前没有进行中的启动确认，请由项目负责人重新发起');
  return active;
}

function startupErrorText(check) {
  return `启动检测未通过：${check.errors.join('；')}`;
}

/**
 * 启动完成逻辑：最后一位责任人确认后执行，锁定周期并通知项目成员。
 * 发起启动确认时项目已进入进行中，这里只负责收尾与通知。
 * 调用方负责事务与审计记录。
 */
export function performProjectLaunch(project, actorName, tasks, check) {
  const now = new Date().toISOString();
  db.prepare("UPDATE projects SET status = 'in_progress', updatedAt = ? WHERE id = ?").run(now, project.id);
  // 启动确认通过即锁定基线，与项目进入执行处于同一事务，之后调整只能走项目变更。
  const baseline = lockProjectBaseline(project.id, actorName, {
    reason: '启动确认完成自动锁定',
    now
  });
  const recipients = new Set([project.owner, ...tasks.flatMap((task) => assigneesOf(task))]);
  recipients.delete(actorName);
  for (const recipient of recipients) {
    notify({
      kind: 'project_started',
      title: `项目启动完成：${project.name}`,
      body: `全部任务责任人已确认启动，项目保持「进行中」。周期 ${dateRangeLabel(
        project.startDate,
        project.endDate
      )}，共 ${leafTasks(tasks).length} 项任务进入执行阶段。启动后项目周期与任务分解需通过「项目变更」调整。`,
      recipient,
      link: `/projects/${project.id}`,
      createdAt: now
    });
  }
  const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  return { project: updated, notified: recipients.size, check, baseline };
}

/** 发起启动确认：按任务责任人去重建邀请，项目立即进入「进行中 · 启动确认中」。 */
export function initiateProjectStartup(project, actorName, onBeforeCommit = null) {
  if (activeStartupRound(project.id)) {
    throw httpError(409, '启动确认已在进行中，请等待责任人确认或先撤回本次启动确认');
  }
  if (project.status !== 'planning') {
    throw httpError(
      409,
      project.status === 'in_progress'
        ? '项目已启动，如需调整请发起项目变更'
        : `项目当前为「${PROJECT_STATUS[project.status]?.label || project.status}」，只有「规划中」的项目才能发起启动确认`
    );
  }
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);
  const check = launchCheck(project, tasks);
  if (!check.ok) throw httpError(409, `日期检测未通过：${check.errors.join('；')}`);

  // 每人一条：同一个责任人负责多个任务也只确认一次，taskId 记录其首个任务用于溯源。
  const owners = new Map();
  for (const task of tasks) {
    for (const name of assigneesOf(task)) {
      if (!owners.has(name)) owners.set(name, task.id);
    }
  }
  if (!owners.size) {
    throw httpError(409, '项目任务还没有指定责任人，请先分配任务责任人再发起启动确认');
  }

  const { round } = latestStartupRound(project.id);
  const nextRound = round + 1;
  const now = new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO projectStartupConfirmations
     (projectId, taskId, round, ownerName, status, comment, decidedAt, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  let autoConfirmed = 0;
  let autoLaunched = false;
  db.exec('BEGIN');
  try {
    for (const [name, taskId] of owners) {
      // 责任人即项目负责人时直接视为已确认，不再要求其手动操作或推送待确认通知。
      const auto = name === project.owner;
      if (auto) autoConfirmed += 1;
      insert.run(
        project.id,
        taskId,
        nextRound,
        name,
        auto ? 'confirmed' : 'pending',
        auto ? '项目负责人自动确认' : '',
        auto ? now : null,
        now
      );
    }
    // 发起即进入进行中：子状态由「最新轮仍有待确认」派生为 startup_confirming。
    db.prepare("UPDATE projects SET status = 'in_progress', updatedAt = ? WHERE id = ?").run(now, project.id);
    const pendingRows = startupRoundRows(project.id, nextRound).filter(
      (row) => row.status === 'pending'
    );
    if (pendingRows.length === 0) {
      performProjectLaunch(project, actorName, tasks, check);
      autoLaunched = true;
    }
    // 状态迁移的版本、审计与里程碑派生与启动确认同一事务，失败整体回滚
    if (typeof onBeforeCommit === 'function') onBeforeCommit();
    db.exec('COMMIT');
    // 更新内存中的项目状态，后续通知与返回值使用新状态。
    project.status = 'in_progress';
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  let notified = 0;
  for (const name of owners.keys()) {
    if (name === actorName || name === project.owner) continue;
    notify({
      kind: 'project_startup_todo',
      title: `待确认启动：${project.code} ${project.name}`,
      body: `${actorName} 发起了项目启动确认。请核对你负责任务的内容与时间，确认无误后点击「确认启动」；如需调整可先修改自己负责的任务。`,
      recipient: name,
      sender: actorName,
      link: `/projects/${project.id}`,
      createdAt: now
    });
    notified += 1;
  }

  return {
    startup: startupState(project.id, actorName),
    check,
    notified,
    ownerCount: owners.size,
    autoConfirmed,
    autoLaunched
  };
}

/** 任务责任人确认启动；最后一位确认时自动执行原启动逻辑。 */
export function confirmProjectStartup(project, actorName) {
  const active = requireStartupActive(project);
  const mine = active.rows.find((row) => row.ownerName === actorName);
  if (!mine) {
    throw httpError(403, '你不在本次启动确认的邀请范围内，只有任务责任人才需要确认');
  }
  if (mine.status !== 'pending') {
    throw httpError(409, `你已经处理过本次启动确认，当前状态为「${STARTUP_STATUS[mine.status]?.label || mine.status}」`);
  }

  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);
  const now = new Date().toISOString();
  let launched = false;
  let notified = 0;
  let committed = false;
  db.exec('BEGIN');
  try {
    db.prepare(
      "UPDATE projectStartupConfirmations SET status = 'confirmed', decidedAt = ? WHERE id = ?"
    ).run(now, mine.id);
    const remaining = startupRoundRows(project.id, active.round).filter(
      (row) => row.status === 'pending'
    );
    if (remaining.length === 0) {
      const check = launchCheck(project, tasks);
      if (!check.ok) {
        db.exec('ROLLBACK');
        committed = true;
        // 最后一位确认时检测未通过：本次确认不落库，保留待确认并明确告知项目负责人缺什么。
        for (const recipient of new Set([project.owner])) {
          notify({
            kind: 'project_startup_blocked',
            title: `启动确认无法完成：${project.code} ${project.name}`,
            body: `${actorName} 已确认，但${startupErrorText(check)}。请先调整任务日期，完成后由未确认的责任人重新确认。`,
            recipient,
            sender: '系统',
            link: `/projects/${project.id}`,
            createdAt: now
          });
        }
        throw httpError(409, startupErrorText(check));
      }
      const result = performProjectLaunch(project, actorName, tasks, check);
      launched = true;
      notified = result.notified;
    }
    db.exec('COMMIT');
  } catch (error) {
    if (!committed) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // 已回滚或事务未开启时忽略
      }
    }
    throw error;
  }

  return {
    launched,
    notified,
    startup: startupState(project.id, actorName),
    check: launchCheck(project, tasks)
  };
}

/** 任一责任人拒绝：本轮立即终止，项目状态回退到规划中并通知项目负责人。 */
export function rejectProjectStartup(project, actorName, comment) {
  const reason = String(comment || '').trim();
  if (!reason) throw httpError(400, '请填写拒绝启动的原因');
  const active = requireStartupActive(project);
  const mine = active.rows.find((row) => row.ownerName === actorName);
  if (!mine) {
    throw httpError(403, '你不在本次启动确认的邀请范围内，只有任务责任人才需要确认');
  }
  if (mine.status !== 'pending') {
    throw httpError(409, `你已经处理过本次启动确认，当前状态为「${STARTUP_STATUS[mine.status]?.label || mine.status}」`);
  }

  const now = new Date().toISOString();
  const pendingOthers = active.rows
    .filter((row) => row.ownerName !== actorName && row.status === 'pending')
    .map((row) => row.ownerName);
  db.exec('BEGIN');
  try {
    db.prepare(
      "UPDATE projectStartupConfirmations SET status = 'rejected', comment = ?, decidedAt = ? WHERE id = ?"
    ).run(reason, now, mine.id);
    db.prepare(
      "UPDATE projectStartupConfirmations SET status = 'cancelled', decidedAt = ? WHERE projectId = ? AND round = ? AND status = 'pending'"
    ).run(now, project.id, active.round);
    // 拒绝即终止本轮：项目状态由进行中回退到规划中，等待调整后重新发起。
    db.prepare("UPDATE projects SET status = 'planning', updatedAt = ? WHERE id = ?").run(now, project.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  notify({
    kind: 'project_startup_rejected',
    title: `启动被拒绝：${project.code} ${project.name}`,
    body: `${actorName} 拒绝确认启动，原因是：${reason}。项目已回退到「规划中」，请调整任务后再发起启动确认。`,
    recipient: project.owner,
    sender: actorName,
    link: `/projects/${project.id}`,
    createdAt: now
  });
  for (const recipient of pendingOthers) {
    notify({
      kind: 'project_startup_cancelled',
      title: `启动确认已结束：${project.code} ${project.name}`,
      body: `${actorName} 拒绝确认启动，本轮启动确认已终止，无需再确认。`,
      recipient,
      sender: '系统',
      link: `/projects/${project.id}`,
      createdAt: now
    });
  }

  return { startup: startupState(project.id, actorName), notified: 1 + pendingOthers.length };
}

/** 项目负责人撤回本次启动确认：所有待确认记录终止，项目状态回退到规划中。 */
export function withdrawProjectStartup(project, actorName) {
  const active = requireStartupActive(project);
  const now = new Date().toISOString();
  const pendingNames = active.rows.filter((row) => row.status === 'pending').map((row) => row.ownerName);
  db.exec('BEGIN');
  try {
    db.prepare(
      "UPDATE projectStartupConfirmations SET status = 'cancelled', decidedAt = ? WHERE projectId = ? AND round = ? AND status = 'pending'"
    ).run(now, project.id, active.round);
    // 撤回即结束本轮：项目状态回退到规划中。
    db.prepare("UPDATE projects SET status = 'planning', updatedAt = ? WHERE id = ?").run(now, project.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  for (const recipient of pendingNames) {
    if (recipient === actorName) continue;
    notify({
      kind: 'project_startup_cancelled',
      title: `启动确认已撤回：${project.code} ${project.name}`,
      body: `${actorName} 撤回了本轮启动确认，项目已回退到「规划中」，无需再确认。`,
      recipient,
      sender: actorName,
      link: `/projects/${project.id}`,
      createdAt: now
    });
  }

  return { startup: startupState(project.id, actorName), notified: pendingNames.length };
}

/** 启动确认期间，任务责任人可以改自己任务的业务字段（由 index.js 在接口层再次限权）。 */
export function isStartupTaskEditor(task, project, actorName) {
  if (!project || !['planning', 'in_progress'].includes(project.status)) return false;
  if (!isTaskAssignee(task, actorName)) return false;
  return Boolean(activeStartupRound(project.id));
}

export function unfinishedLeaves(tasks) {
  return leafTasks(tasks).filter((task) => Number(task.progress) < 100);
}

/** P2d：关系表优先、旧列兜底，避免回填前后行为分叉 */
export function projectRequirementIds(project) {
  const ids = db
    .prepare('SELECT requirementId FROM projectRequirements WHERE projectId = ?')
    .all(project.id)
    .map((row) => Number(row.requirementId))
    .filter((value) => Number.isInteger(value) && value > 0);
  if (ids.length) return new Set(ids);
  return new Set(
    [project.requirementId, ...safeJson(project.mergedRequirementIds, [])]
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0)
  );
}

/** 项目完成时，把该项目关联（含合并立项）的需求进度自动推进为「已完成」 */
export function syncRequirementCompletion(project) {
  if (project.status !== 'completed') return 0;
  const ids = projectRequirementIds(project);
  if (!ids.size) return 0;
  const now = new Date().toISOString();
  let count = 0;
  for (const id of ids) {
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(id);
    if (!requirement || requirement.status !== 'converted') continue;
    db.prepare("UPDATE requirements SET status = 'completed', updatedAt = ? WHERE id = ?").run(now, id);
    // 需求随项目交付关闭，还在评审的变更不再推进，避免留下没人处理的待办
    for (const change of db
      .prepare("SELECT * FROM requirementChanges WHERE requirementId = ? AND status = 'reviewing'")
      .all(id)) {
      db.prepare("UPDATE requirementChanges SET status = 'withdrawn', finishedAt = ?, applyNote = ? WHERE id = ?").run(
        now,
        '关联项目已交付，需求关闭，本次变更自动结束',
        change.id
      );
      for (const recipient of new Set([change.applicant, ...safeJson(change.notifiers, [])].filter(Boolean))) {
        notify({
          kind: 'req_change_withdrawn',
          title: `需求变更已自动结束：${requirement.code} ${change.code}`,
          body: `关联项目「${project.name}」已完成交付，需求关闭，这次变更不再推进。`,
          recipient,
          sender: project.owner,
          link: `/requirements/${requirement.id}`,
          createdAt: now
        });
      }
    }
    for (const recipient of new Set([requirement.proposer].filter(Boolean))) {
      notify({
        kind: 'req_completed',
        title: `需求已完成：${requirement.code} ${requirement.title}`,
        body: `关联项目「${project.name}」已完成交付，该需求进度自动更新为「${REQUIREMENT_STATUS.completed.label}」。`,
        recipient,
        sender: project.owner,
        link: `/requirements/${requirement.id}`,
        createdAt: now
      });
    }
    count += 1;
  }
  return count;
}

/** 项目交付后若还没关联上位机版本，提醒项目负责人与需求提出人考虑发布新版上位机 */
export function notifyReleaseHint(project, operator = '') {
  const linked = db
    .prepare('SELECT COUNT(*) AS count FROM softwareVersions WHERE projectId = ?')
    .get(project.id).count;
  if (linked) return 0;
  const ids = projectRequirementIds(project);
  const recipients = new Set([project.owner].filter(Boolean));
  for (const id of ids) {
    const proposer = db.prepare('SELECT proposer FROM requirements WHERE id = ?').get(id)?.proposer;
    if (proposer) recipients.add(proposer);
  }
  recipients.delete(operator);
  const now = new Date().toISOString();
  for (const recipient of recipients) {
    notify({
      kind: 'project_release_hint',
      title: `项目已交付，是否发布新版上位机：${project.code} ${project.name}`,
      body: '本次交付若涉及上位机变更，请提交新版本并走版本评审；关联后需求详情的交付阶段会显示版本号与发布时间。',
      recipient,
      sender: operator || project.owner,
      link: `/projects/${project.id}`,
      createdAt: now
    });
  }
  return recipients.size;
}

export function syncProjectAutoComplete(projectId, operator = '') {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project || project.status !== 'in_progress') return null;
  // 启动确认未完成时不允许自动完成，避免跳过责任人确认直接归档。
  if (activeStartupRound(projectId)) return null;
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(projectId);
  const leaves = leafTasks(tasks);
  if (!leaves.length || leaves.some((task) => Number(task.progress) < 100)) return null;
  // P2a 修复：有阻塞 Issue 或到期未达成里程碑时不得自动完成，必须转结项审批
  const blocking = Number(
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM issues WHERE projectId = ? AND type = 'blocker' AND status NOT IN ('resolved', 'closed')"
      )
      .get(project.id).count || 0
  );
  const unmet = Number(
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM projectMilestones
         WHERE projectId = ? AND status IN ('planned', 'in_progress') AND dueDate < ?`
      )
      .get(project.id, toDateStr()).count || 0
  );
  if (blocking || unmet) {
    return {
      blocked: true,
      code: 'AUTO_CLOSE_APPROVAL_REQUIRED',
      message: `存在 ${blocking} 个阻塞 Issue、${unmet} 个到期未达成里程碑，需转结项审批`,
      project
    };
  }

  const now = new Date().toISOString();
  db.prepare(
    "UPDATE projects SET status = 'completed', completedAt = ?, statusChangedAt = ?, statusReason = '任务全部完成自动结项', version = version + 1, updatedAt = ? WHERE id = ?"
  ).run(now, now, now, project.id);
  emitActivity({
    scopeType: 'project',
    scopeId: String(project.id),
    projectId: project.id,
    type: 'project.closed',
    actor: operator || 'system',
    actorType: operator ? 'user' : 'system',
    payload: { reason: '全部叶子任务完成自动结项', source: 'auto' }
  });
  const recipients = new Set([project.owner, ...leaves.flatMap((task) => assigneesOf(task))]);
  for (const recipient of recipients) {
    notify({
      kind: 'project_completed',
      title: `项目「${project.name}」已自动完成`,
      body: `全部 ${leaves.length} 项规划任务进度已达 100%，项目状态自动更新为「已完成」。`,
      recipient,
      link: `/projects/${project.id}`,
      createdAt: now
    });
  }
  syncRequirementCompletion(db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id));
  const finished = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  return {
    project: finished,
    notificationCount: recipients.size,
    releaseHint: notifyReleaseHint(finished, operator)
  };
}

/* ------------------------------------------------------------------ */
/* P2a 结项 / 中止 / 重启：审批通过后的写回与级联                       */
/* ------------------------------------------------------------------ */

export const PROJECT_CLOSE_KINDS = {
  complete: { label: '结项', status: 'completed', event: 'project.closed' },
  abort: { label: '中止', status: 'aborted', event: 'project.aborted' },
  restart: { label: '重启', status: 'planning', event: 'project.restarted' }
};

/** 同一项目其它在途审批（项目变更 / 结项）统一取消，避免审批后再写回旧口径 */
function cancelSiblingApprovals(projectId, exceptId, reason, now) {
  const rows = db
    .prepare(
      `SELECT id FROM approvalInstances
       WHERE projectId = ? AND status = 'running' AND flowKey IN ('projectChange', 'projectClose') AND id <> ?`
    )
    .all(projectId, Number(exceptId) || 0);
  for (const row of rows) {
    db.prepare(
      `UPDATE approvalInstances SET status = 'cancelled', currentStepKey = NULL, finishedAt = ?, cancelledAt = ?,
         cancelReason = ?, version = version + 1 WHERE id = ?`
    ).run(now, now, reason, row.id);
    db.prepare(
      "UPDATE approvalNodes SET status = 'cancelled', note = '项目状态已变更，审批终止', updatedAt = ? WHERE instanceId = ? AND status = 'pending'"
    ).run(now, row.id);
  }
  // 旧链路（projectChanges）同步收口，避免详情仍显示「审批中」
  const legacy = db
    .prepare("SELECT id FROM projectChanges WHERE projectId = ? AND status = 'reviewing'")
    .all(projectId);
  for (const row of legacy) {
    db.prepare("UPDATE projectChanges SET status = 'withdrawn', finishedAt = ?, applyNote = ? WHERE id = ?").run(
      now,
      reason,
      row.id
    );
    db.prepare(
      "UPDATE projectChangeNodes SET decision = 'cancelled', note = ?, decidedAt = ? WHERE changeId = ? AND decision = 'pending'"
    ).run(reason, now, row.id);
  }
  return rows.length + legacy.length;
}

/**
 * 结项 / 中止 / 重启审批通过后的写回（契约 §3.6）。
 * 由 approval-service 的 projectClose 适配器在审批事务内调用：
 * 任何一步失败都让整个审批动作回滚。
 */
export function applyProjectClose(projectId, kind, { actor = 'system', actorId = null, reason = '', approvalId = null } = {}) {
  const meta = PROJECT_CLOSE_KINDS[kind];
  if (!meta) throw new Error(`未知的项目结项类型：${kind}`);
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw new Error('项目不存在');
  if (project.status === meta.status) {
    return { project, effects: [`项目已是「${PROJECT_STATUS[meta.status]?.label || meta.status}」`], notified: 0 };
  }

  const now = new Date().toISOString();
  const effects = [];
  const baseline =
    kind === 'restart'
      ? {
          lockedAt: project.baselineLockedAt || null,
          finishDate: project.baselineFinishDate || null,
          bacHours: project.baselineBacHours || null
        }
      : null;

  if (kind === 'complete') {
    db.prepare(
      `UPDATE projects SET status = 'completed', completedAt = ?, statusChangedAt = ?, statusReason = ?,
         updatedAt = ?, version = version + 1 WHERE id = ?`
    ).run(now, now, reason, now, project.id);
    effects.push('项目状态更新为「已完成」');
  } else if (kind === 'abort') {
    db.prepare(
      `UPDATE projects SET status = 'aborted', statusChangedAt = ?, statusReason = ?, updatedAt = ?,
         version = version + 1 WHERE id = ?`
    ).run(now, reason, now, project.id);
    effects.push('项目状态更新为「已中止」');
    const startups = db
      .prepare(
        "UPDATE projectStartupConfirmations SET status = 'cancelled', decidedAt = ? WHERE projectId = ? AND status = 'pending'"
      )
      .run(now, project.id).changes;
    if (Number(startups)) effects.push(`取消 ${startups} 条待确认启动记录`);
    const acceptances = db
      .prepare(
        `UPDATE taskAcceptances SET result = 'cancelled', reason = ?, reviewer = ?, reviewedAt = ?
         WHERE result = 'pending' AND taskId IN (SELECT id FROM tasks WHERE projectId = ?)`
      )
      .run(`项目中止：${reason}`, actor, now, project.id).changes;
    if (Number(acceptances)) effects.push(`取消 ${acceptances} 条待验收申请`);
  } else {
    db.prepare(
      `UPDATE projects SET status = 'planning', completedAt = NULL, pausedAt = NULL, pauseReason = '',
         baselineLockedAt = NULL, baselineFinishDate = NULL, baselineBacHours = NULL,
         statusChangedAt = ?, statusReason = ?, updatedAt = ?, version = version + 1 WHERE id = ?`
    ).run(now, reason, now, project.id);
    effects.push('项目回到「规划中」，基线锁已解除，任务与周期保留');
  }

  const cancelled = cancelSiblingApprovals(project.id, approvalId, `${meta.label}审批通过：${reason || '无补充说明'}`, now);
  if (cancelled) effects.push(`终止 ${cancelled} 条同项目在途审批`);

  const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);

  if (kind === 'complete') {
    const synced = syncRequirementCompletion(updated);
    if (synced) effects.push(`同步 ${synced} 条需求为已完成`);
    const hint = notifyReleaseHint(updated, actor);
    if (hint) effects.push(`向上位机发布提醒 ${hint} 人`);
  }

  const recipients = new Set([project.owner, ...leafTasks(tasks).flatMap((task) => assigneesOf(task))]);
  recipients.delete(actor);
  const final = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  for (const recipient of recipients) {
    notify({
      kind: kind === 'complete' ? 'project_completed' : kind === 'abort' ? 'project_aborted' : 'project_restarted',
      title: `项目${meta.label}：${final.name}`,
      body:
        kind === 'complete'
          ? `结项审批已通过，项目状态更新为「已完成」。${reason ? `结项说明：${reason}` : ''}`
          : kind === 'abort'
            ? `中止审批已通过，项目状态更新为「已中止」，在途验收与启动确认已终止。${reason ? `原因：${reason}` : ''}`
            : `重启审批已通过，项目回到「规划中」，基线锁已解除，请调整后重新发起启动确认。${reason ? `原因：${reason}` : ''}`,
      recipient,
      sender: actor,
      link: `/projects/${project.id}`,
      createdAt: now
    });
  }

  auditWrite({
    actor,
    actorId,
    actorType: 'user',
    action: 'project_transition',
    entityType: 'project',
    entityId: project.id,
    target: project.code,
    detail: `${meta.label}审批通过，状态 ${project.status} → ${meta.status}${reason ? `：${reason}` : ''}`,
    before: { status: project.status },
    after: { status: meta.status, kind, approvalId },
    createdAt: now
  });
  emitActivity({
    scopeType: 'project',
    scopeId: String(project.id),
    projectId: project.id,
    type: meta.event,
    actor,
    actorType: 'user',
    payload: { reason, approvalId, ...(baseline ? { baseline } : {}) },
    createdAt: now
  });

  return { project: final, effects, notified: recipients.size };
}