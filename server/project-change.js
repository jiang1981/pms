import { db, notify } from './db.js';
import {
  PROJECT_STATUS,
  assigneeColumns,
  assigneesOf,
  isProjectClosed,
  recalcProjectDates,
  recalcTaskDatesForProject,
  safeJson,
  unknownMemberName
} from './domain.js';
import { flowChain, flowStepByKey } from './flow-config.js';
import {
  PROJECT_TRANSITIONS,
  assertStatusTransition,
  deriveProjectSubState,
  syncRequirementCompletion
} from './project-lifecycle.js';
import { httpError, parseDateInput, requireDateRange, text } from './validate.js';
import { recomputeProject, syncBacFromEstimate } from './work-progress.js';

export const LOCKED_PROJECT_STATUSES = ['in_progress', 'on_hold', 'aborted', 'completed'];

export const LOCK_PROJECT_HINT =
  '项目已推进到「进行中」，项目周期与任务分解不能直接修改，需要发起「项目变更」并通过审批';

export const STATUS_CHANGE_REVIEW_HINT =
  '项目已启动，状态变更不能直接切换，需要发起「项目变更」并通过审批链';

export const CHANGE_STATUS = {
  reviewing: { label: '审批中', tone: 'warning' },
  approved: { label: '已审批', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  withdrawn: { label: '已撤回', tone: 'neutral' }
};

export const CHANGE_ITEM_TYPES = {
  project_period: { label: '项目周期调整' },
  project_status: { label: '变更项目状态' },
  project_owner: { label: '责任人变更' },
  task_add: { label: '新增任务' },
  task_update: { label: '修改任务' },
  task_delete: { label: '删除任务' }
};

const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];

const TASK_FIELDS = {
  title: '任务名称',
  description: '任务说明',
  assignee: '主责任人',
  assignees: '责任人',
  priority: '优先级',
  estimateDays: '工期(人日)',
  startDate: '开始日期',
  dueDate: '截止日期'
};

function emptyLabel(value) {
  return value === null || value === undefined || value === '' ? '未设置' : String(value);
}

function assigneeLabel(source) {
  const names = assigneesOf(source);
  return names.length ? names.join('、') : '未设置';
}

export function isProjectLocked(project) {
  return LOCKED_PROJECT_STATUSES.includes(project.status);
}

/**
 * 任务结构是否锁定：启动确认中（进行中的子状态）仍允许项目负责人新增 / 拆解 / 删除任务，
 * 与规划期一致；启动完成后进入既有锁定 + 变更审批口径。
 */
export function isTaskStructureLocked(project) {
  if (!project) return true;
  if (project.status === 'in_progress' && deriveProjectSubState(project).subState === 'startup_confirming') {
    return false;
  }
  return isProjectLocked(project);
}

/**
 * 终态项目（已完成 / 已中止）不可再写入任何项目内数据。
 * 唯一例外是「重启项目」变更，它走变更审批链，不经过本函数。
 */
export function assertProjectWritable(project, action) {
  if (!project || !isProjectClosed(project.status)) return;
  throw httpError(
    409,
    `项目已是「${PROJECT_STATUS[project.status]?.label || project.status}」终态，不能再${action}`
  );
}

function projectStatusLabel(status) {
  return PROJECT_STATUS[status]?.label || status;
}

/** 已启动的项目（进行中 / 已暂停）改状态要走变更评审；暂停后恢复不再重复评审；中止重启需评审 */
export function statusChangeRequiresReview(project, target) {
  if (project.status === 'aborted' && target === 'planning') return true;
  if (project.status !== 'in_progress' && project.status !== 'on_hold') return false;
  if (project.status === 'on_hold' && target === 'in_progress') return false;
  return true;
}

export function reviewRequiredStatuses(project) {
  const list = [...(PROJECT_TRANSITIONS[project.status] || [])];
  // 已中止允许通过「重启项目」变更回到规划中。
  if (project.status === 'aborted') list.push('planning');
  return list.filter((status) => statusChangeRequiresReview(project, status));
}

export function changeChain(project) {
  return flowChain('projectChange', { project });
}

export function roleByKey(key) {
  return flowStepByKey('projectChange', key);
}

function validateTaskPlanFields(payload, current = {}, label = '任务') {
  const patch = {};
  if (payload.title !== undefined) {
    const title = text(payload.title);
    if (!title) throw httpError(400, '请填写任务名称');
    if (title !== current.title) patch.title = title;
  }
  if (payload.description !== undefined) {
    const description = text(payload.description);
    if (description !== (current.description ?? '')) patch.description = description;
  }
  if (payload.assignees !== undefined || payload.assignee !== undefined) {
    const columns = assigneeColumns({ assignee: payload.assignee, assignees: payload.assignees });
    const names = safeJson(columns.assignees, []);
    const invalid = unknownMemberName(names);
    if (invalid) throw httpError(400, `任务责任人 ${invalid} 不是有效成员`);
    if (columns.assignee !== (current.assignee ?? null)) patch.assignee = columns.assignee;
    const currentNames = assigneesOf(current);
    if (names.join('|') !== currentNames.join('|')) patch.assignees = columns.assignees;
  }
  if (payload.priority !== undefined) {
    const priority = PRIORITIES.includes(payload.priority) ? payload.priority : current.priority;
    if (priority !== current.priority) patch.priority = priority;
  }
  if (payload.estimateDays !== undefined) {
    const days = Number(payload.estimateDays);
    if (!Number.isFinite(days) || days <= 0) throw httpError(400, `${label}工期需大于 0`);
    if (days !== Number(current.estimateDays)) patch.estimateDays = days;
  }
  if (payload.startDate !== undefined) {
    const startDate = parseDateInput(payload.startDate, `${label}开始日期`);
    if (startDate !== (current.startDate ?? null)) patch.startDate = startDate;
  }
  if (payload.dueDate !== undefined) {
    const dueDate = parseDateInput(payload.dueDate, `${label}截止日期`);
    if (dueDate !== (current.dueDate ?? null)) patch.dueDate = dueDate;
  }
  const startDate = patch.startDate !== undefined ? patch.startDate : current.startDate ?? null;
  const dueDate = patch.dueDate !== undefined ? patch.dueDate : current.dueDate ?? null;
  requireDateRange(startDate, dueDate);
  return patch;
}

function projectTasks(projectId) {
  return db.prepare('SELECT * FROM tasks WHERE projectId = ? ORDER BY sortOrder, id').all(projectId);
}

function taskDiff(task, patch) {
  const entries = Object.entries(patch).filter(
    ([key]) => !(key === 'assignee' && patch.assignees !== undefined)
  );
  return entries.map(([key, value]) => {
    const label = TASK_FIELDS[key] || key;
    if (key === 'assignees') return `责任人 ${assigneeLabel(task)} → ${assigneeLabel({ assignees: value })}`;
    return `${label} ${emptyLabel(task[key])} → ${emptyLabel(value)}`;
  });
}

export function validateChangeItem(input, project) {
  const type = text(input?.type);
  const meta = CHANGE_ITEM_TYPES[type];
  if (!meta) throw httpError(400, '变更类型不支持，请重新选择');
  const payload = input?.payload && typeof input.payload === 'object' ? input.payload : {};
  const tasks = projectTasks(project.id);

  if (type === 'project_period') {
    const startDate = parseDateInput(payload.startDate, '项目开始日期');
    const endDate = parseDateInput(payload.endDate, '项目完成日期');
    if (!startDate && !endDate) throw httpError(400, '请填写调整后的项目日期');
    const nextStart = startDate || project.startDate;
    const nextEnd = endDate || project.endDate;
    requireDateRange(nextStart, nextEnd);
    if (nextStart === project.startDate && nextEnd === project.endDate) {
      throw httpError(400, '调整后的日期与当前项目周期一致，无需变更');
    }
    return {
      type,
      payload: { startDate: nextStart, endDate: nextEnd },
      summary: `项目周期：${emptyLabel(project.startDate)} ~ ${emptyLabel(project.endDate)} → ${nextStart} ~ ${nextEnd}`
    };
  }

  if (type === 'project_status') {
    const status = text(payload.status);
    if (!PROJECT_STATUS[status]) throw httpError(400, '请选择要变更到的项目状态');
    if (status === project.status) {
      throw httpError(400, `项目当前已是「${projectStatusLabel(status)}」，无需变更状态`);
    }
    const restart = project.status === 'aborted' && status === 'planning';
    if (!restart) assertStatusTransition(project.status, status);
    return {
      type,
      payload: { status },
      summary: restart
        ? '重启项目：已中止 → 规划中'
        : `项目状态：${projectStatusLabel(project.status)} → ${projectStatusLabel(status)}`
    };
  }

  if (type === 'project_owner') {
    const owner = text(payload.owner);
    if (!owner) throw httpError(400, '请选择新的项目负责人');
    const invalid = unknownMemberName([owner]);
    if (invalid) throw httpError(400, `新的项目负责人 ${invalid} 不是有效成员`);
    if (owner === project.owner) {
      throw httpError(400, `项目负责人已是 ${owner}，无需变更`);
    }
    return {
      type,
      payload: { owner, previousOwner: project.owner },
      summary: `项目负责人：${project.owner} → ${owner}`
    };
  }

  if (type === 'task_add') {
    const parentId = payload.parentId ? Number(payload.parentId) : null;
    if (parentId) {
      const parent = tasks.find((task) => task.id === parentId);
      if (!parent) throw httpError(400, '父任务不存在或不属于该项目');
      if (parent.parentId) throw httpError(400, '任务分解最多支持两级');
      if (Number(parent.progress) > 0) {
        throw httpError(400, `父任务「${parent.title}」已有进度，不能再挂子任务，请新增同级任务`);
      }
    }
    const patch = validateTaskPlanFields(
      {
        title: payload.title ?? '',
        description: payload.description ?? '',
        assignee: payload.assignee ?? '',
        assignees: payload.assignees ?? [],
        priority: payload.priority ?? project.priority,
        estimateDays: payload.estimateDays ?? 1,
        startDate: payload.startDate ?? '',
        dueDate: payload.dueDate ?? ''
      },
      {},
      '新任务'
    );
    if (!patch.title) throw httpError(400, '请填写新增任务名称');
    const parent = parentId ? tasks.find((task) => task.id === parentId) : null;
    return {
      type,
      payload: { parentId, ...patch },
      summary: `新增任务「${patch.title}」${parent ? `（子任务，父任务「${parent.title}」）` : ''}：` +
        `责任人 ${assigneeLabel({ assignees: patch.assignees ?? '[]' })}，工期 ${emptyLabel(patch.estimateDays)} 人日，` +
        `${emptyLabel(patch.startDate)} ~ ${emptyLabel(patch.dueDate)}`
    };
  }

  const task = tasks.find((item) => item.id === Number(payload.taskId));
  if (!task) throw httpError(400, '变更的任务不存在或不属于该项目');

  if (type === 'task_update') {
    const patch = validateTaskPlanFields(payload, task, `任务「${task.title}」`);
    if (!Object.keys(patch).length) throw httpError(400, `任务「${task.title}」没有需要修改的字段`);
    return {
      type,
      payload: { taskId: task.id, patch },
      summary: `修改任务「${task.title}」：${taskDiff(task, patch).join('；')}`
    };
  }

  const children = tasks.filter((item) => item.parentId === task.id);
  return {
    type,
    payload: { taskId: task.id },
    summary: `删除任务「${task.title}」（责任人 ${assigneeLabel(task)}，进度 ${Number(task.progress)}%，` +
      `${children.length ? `含 ${children.length} 个子任务` : '无子任务'}）`
  };
}

export function summarizeChangeItem(item) {
  return item.summary;
}

function notifyStatusChange(project, status, operator) {
  const label = projectStatusLabel(status);
  const restart = project.status === 'aborted' && status === 'planning';
  const recipients = new Set([
    project.owner,
    ...projectTasks(project.id).flatMap((task) => assigneesOf(task))
  ]);
  for (const recipient of recipients) {
    if (!recipient || recipient === operator) continue;
    notify({
      kind: `project_${status}`,
      title: restart
        ? `项目已重启：${project.name}`
        : `项目「${project.name}」状态更新为「${label}」`,
      body: restart
        ? `${operator} 发起的「重启项目」变更已通过审批，项目状态由「已中止」回到「规划中」，任务与周期保留，可重新发起启动确认。`
        : `${operator} 发起的项目变更已通过审批，项目状态由「${projectStatusLabel(
            project.status
          )}」调整为「${label}」。`,
      recipient,
      sender: operator,
      link: `/projects/${project.id}`,
      createdAt: new Date().toISOString()
    });
  }
  return recipients.size;
}

export function applyChangeItems(project, items, operator) {
  const now = new Date().toISOString();
  const effects = [];
  for (const item of items) {
    const payload = item.payload || {};
    if (item.type === 'project_period') {
      requireDateRange(payload.startDate, payload.endDate);
      db.prepare('UPDATE projects SET startDate = ?, endDate = ?, updatedAt = ? WHERE id = ?').run(
        payload.startDate,
        payload.endDate,
        now,
        project.id
      );
      effects.push(`项目周期调整为 ${payload.startDate} ~ ${payload.endDate}`);
      continue;
    }
    if (item.type === 'project_status') {
      const current = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
      if (!current) throw httpError(409, '变更生效失败：项目已不存在');
      if (current.status === payload.status) {
        throw httpError(409, `变更生效失败：项目已经是「${projectStatusLabel(payload.status)}」`);
      }
      const restart = current.status === 'aborted' && payload.status === 'planning';
      if (isProjectClosed(current.status) && !restart) {
        throw httpError(
          409,
          `变更生效失败：项目已进入「${projectStatusLabel(current.status)}」终态，请驳回该变更`
        );
      }
      if (!restart) assertStatusTransition(current.status, payload.status);
      db.prepare('UPDATE projects SET status = ?, updatedAt = ? WHERE id = ?').run(
        payload.status,
        now,
        project.id
      );
      effects.push(
        restart
          ? '项目重启：已中止 → 规划中'
          : `项目状态调整为「${projectStatusLabel(payload.status)}」`
      );
      notifyStatusChange(current, payload.status, operator);
      if (payload.status === 'completed') {
        const completed = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
        const count = syncRequirementCompletion(completed);
        if (count) effects.push(`${count} 条关联需求进度自动更新为「已完成」`);
      }
      continue;
    }
    if (item.type === 'project_owner') {
      const current = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
      if (!current) throw httpError(409, '变更生效失败：项目已不存在');
      if (current.owner === payload.owner) {
        effects.push(`项目负责人已是「${payload.owner}」，无需调整`);
      } else {
        db.prepare('UPDATE projects SET owner = ?, updatedAt = ? WHERE id = ?').run(
          payload.owner,
          now,
          project.id
        );
        effects.push(`项目负责人由「${current.owner}」调整为「${payload.owner}」`);
      }
      continue;
    }
    if (item.type === 'task_add') {
      const tasks = projectTasks(project.id);
      if (payload.parentId) {
        const parent = tasks.find((task) => task.id === payload.parentId);
        if (!parent) throw httpError(409, '变更引用父任务失败：新增任务的父任务已不存在');
        if (parent.parentId) throw httpError(409, '变更生效失败：任务分解最多支持两级');
      }
      const maxOrder = db
        .prepare('SELECT COALESCE(MAX(sortOrder), 0) AS value FROM tasks WHERE projectId = ?')
        .get(project.id).value;
      const owners = assigneeColumns({ assignee: payload.assignee, assignees: payload.assignees ?? [] });
      const inserted = db.prepare(
        `INSERT INTO tasks
         (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate,
          progress, status, blocked, blocker, sortOrder, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'todo', 0, '', ?, ?, ?)`
      ).run(
        project.id,
        payload.parentId || null,
        payload.title,
        payload.description ?? '',
        owners.assignee,
        owners.assignees,
        PRIORITIES.includes(payload.priority) ? payload.priority : project.priority,
        Number(payload.estimateDays) > 0 ? Number(payload.estimateDays) : 1,
        payload.startDate || null,
        payload.dueDate || null,
        maxOrder + 1,
        now,
        now
      );
      const newTaskId = Number(inserted.lastInsertRowid);
      syncBacFromEstimate(newTaskId, null, operator);
      if (project.baselineLockedAt) {
        db.prepare(
          `UPDATE tasks SET baselineBacHours = bacHours, baselineStartDate = startDate, baselineDueDate = dueDate
           WHERE id = ?`
        ).run(newTaskId);
      }
      effects.push(`新增任务「${payload.title}」`);
      continue;
    }
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(payload.taskId);
    if (!task || task.projectId !== project.id) {
      throw httpError(409, `变更生效失败：任务 #${payload.taskId} 已不存在`);
    }
    if (item.type === 'task_update') {
      const patch = validateTaskPlanFields(payload.patch, task, `任务「${task.title}」`);
      if (!Object.keys(patch).length) {
        throw httpError(409, `变更生效失败：任务「${task.title}」目标值与当前一致`);
      }
      const owners = assigneeColumns({
        assignee: patch.assignee !== undefined ? patch.assignee : task.assignee,
        assignees: patch.assignees !== undefined ? patch.assignees : assigneesOf(task)
      });
      db.prepare(
        `UPDATE tasks SET title = ?, description = ?, assignee = ?, assignees = ?, priority = ?, estimateDays = ?,
         startDate = ?, dueDate = ?, updatedAt = ? WHERE id = ?`
      ).run(
        patch.title ?? task.title,
        patch.description ?? task.description,
        owners.assignee,
        owners.assignees,
        patch.priority ?? task.priority,
        patch.estimateDays ?? task.estimateDays,
        patch.startDate !== undefined ? patch.startDate : task.startDate,
        patch.dueDate !== undefined ? patch.dueDate : task.dueDate,
        now,
        task.id
      );
      if (patch.estimateDays !== undefined && Number(patch.estimateDays) !== Number(task.estimateDays)) {
        syncBacFromEstimate(task.id, task.estimateDays, operator);
      }
      effects.push(`修改任务「${task.title}」`);
      continue;
    }
    const children = db
      .prepare('SELECT COUNT(*) AS count FROM tasks WHERE parentId = ?')
      .get(task.id).count;
    if (children > 0) throw httpError(409, `变更生效失败：请先在同一变更中删除「${task.title}」的子任务`);
    db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
    effects.push(`删除任务「${task.title}」`);
  }
  recalcTaskDatesForProject(project.id);
  recalcProjectDates(project.id);
  recomputeProject(project.id);
  return effects;
}
