import { db, notify } from './db.js';
import { PROJECT_STATUS, REQUIREMENT_STATUS, assigneesOf, leafTasks, safeJson } from './domain.js';
import { daysBetween, toDateStr } from './date.js';
import { httpError } from './validate.js';

export const PROJECT_TRANSITIONS = {
  planning: ['in_progress'],
  in_progress: ['on_hold', 'aborted', 'completed'],
  on_hold: ['in_progress', 'aborted', 'completed'],
  completed: [],
  aborted: []
};

export const PROJECT_LAUNCH_HINT = '请先在项目详情点击「启动项目」，通过日期合理性检测后项目才会进入「进行中」';

function statusLabel(status) {
  return PROJECT_STATUS[status]?.label || status;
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
      `${overdue.length} 个任务在启动时已经过期：${overdue.map(labelTask).join('、')}，建议先调整任务日期或补做点检`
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
    warnings.push('项目还没有可点检的叶子任务，启动后进度将保持 0%');
  }

  return { ok: errors.length === 0, errors, warnings, today, taskCount: tasks.length };
}

export function unfinishedLeaves(tasks) {
  return leafTasks(tasks).filter((task) => Number(task.progress) < 100);
}

/** 项目完成时，把该项目关联（含合并立项）的需求进度自动推进为「已完成」 */
export function syncRequirementCompletion(project) {
  if (project.status !== 'completed') return 0;
  const ids = new Set(
    [project.requirementId, ...safeJson(project.mergedRequirementIds, [])]
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0)
  );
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
  const ids = new Set(
    [project.requirementId, ...safeJson(project.mergedRequirementIds, [])]
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0)
  );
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
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(projectId);
  const leaves = leafTasks(tasks);
  if (!leaves.length || leaves.some((task) => Number(task.progress) < 100)) return null;

  const now = new Date().toISOString();
  db.prepare("UPDATE projects SET status = 'completed', completedAt = ?, updatedAt = ? WHERE id = ?").run(
    now,
    now,
    project.id
  );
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