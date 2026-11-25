import { parseLocalDate, toDateInput } from './format';
import type { Project, Task, TaskCompletion } from './types';

export interface TaskBurndownModel {
  total: number;
  planStart: string;
  planEnd: string;
  axisEnd: string;
  /** 理想线：计划起点 N 项 → 计划终点 0 项 */
  ideal: [string, number][];
  /** 实际线：按审计/验收优先的完成时点阶梯扣减，止于今天/项目收尾 */
  actual: [string, number][];
  recordedDone: number;
  doneWithoutRecord: number;
  hasHistory: boolean;
}

export interface BurndownOverdue {
  /** 逾期起点（计划终点次日），用于图内区间着色 */
  from: string;
  days: number;
}

/**
 * 任务燃尽口径：
 * - 剩余量按叶子任务计数，与卡片内任务分布、进度同口径；
 * - 理想线：计划起点（最早任务开始日/项目开始日/创建日）线性降到计划终点（最晚任务截止日/项目结束日/需求期望日）；
 * - 实际线：按后端解析的完成时点（状态/验收审计优先，快照、日报点检兜底）逐日阶梯扣减；
 *   完全查不到时点的已完成任务不编造日期，只在说明里标注数量。
 * 无叶子任务或完全没有日期基线时返回 null，由调用方给空态。
 */
export function buildTaskBurndown(
  leaves: Task[],
  completions: TaskCompletion[],
  project: Project,
  today: Date
): TaskBurndownModel | null {
  const total = leaves.length;
  if (!total) return null;
  const taskStarts = leaves.map((task) => task.startDate).filter((value): value is string => Boolean(value)).sort();
  const taskDues = leaves.map((task) => task.dueDate).filter((value): value is string => Boolean(value)).sort();
  const createdDay = toDateInput(new Date(project.createdAt));
  const planStart = taskStarts[0] || project.startDate || createdDay;
  const endCandidates = [taskDues[taskDues.length - 1], project.endDate, project.requirementExpectedDate]
    .filter((value): value is string => Boolean(value))
    .sort();
  if (!endCandidates.length) return null;
  let planEnd = endCandidates[endCandidates.length - 1];
  if (planEnd < planStart) planEnd = planStart;
  if (planEnd === planStart) {
    const next = parseLocalDate(planEnd);
    next.setDate(next.getDate() + 1);
    planEnd = toDateInput(next);
  }

  const todayKey = toDateInput(today);
  const leafIds = new Set(leaves.map((task) => task.id));
  const completedOn = new Map<number, string>();
  completions.forEach((item) => {
    if (!leafIds.has(item.taskId) || !item.date || completedOn.has(item.taskId)) return;
    completedOn.set(item.taskId, item.date);
  });
  const events = Array.from(completedOn.values())
    .map((date) => (date < planStart ? planStart : date))
    .sort();
  const recordedDone = events.length;
  const doneCount = leaves.filter((task) => task.progress >= 100 || task.status === 'done').length;
  const doneWithoutRecord = Math.max(0, doneCount - recordedDone);
  const lastEvent = events[events.length - 1] ?? planStart;
  const finished = project.status === 'completed' || project.status === 'aborted';
  const actualEnd = finished
    ? (lastEvent > planEnd ? lastEvent : planEnd)
    : (todayKey > planStart ? todayKey : planStart);

  const actual: [string, number][] = [[planStart, total]];
  let cursor = planStart;
  let remaining = total;
  events.forEach((date) => {
    if (date > actualEnd) return;
    if (date > cursor) {
      actual.push([date, remaining]);
      cursor = date;
    }
    remaining = Math.max(0, remaining - 1);
    const last = actual[actual.length - 1];
    if (last[0] === cursor) last[1] = remaining;
    else actual.push([cursor, remaining]);
  });
  if (actual[actual.length - 1][0] < actualEnd) actual.push([actualEnd, remaining]);

  // 理想线按天采样，保证 time 轴任意位置都能读到当天数值
  const ideal: [string, number][] = [];
  const startDay = parseLocalDate(planStart);
  const spanDays = Math.max(
    1,
    Math.round((parseLocalDate(planEnd).getTime() - startDay.getTime()) / 86400000)
  );
  for (let step = 0; step <= spanDays; step += 1) {
    const day = new Date(startDay);
    day.setDate(day.getDate() + step);
    ideal.push([toDateInput(day), Math.round(total * (1 - step / spanDays) * 100) / 100]);
  }

  return {
    total,
    planStart,
    planEnd,
    axisEnd: actualEnd > planEnd ? actualEnd : planEnd,
    ideal,
    actual,
    recordedDone,
    doneWithoutRecord,
    hasHistory: recordedDone > 0
  };
}

/** 逾期 = 今天晚于计划终点且项目未收尾；天数按自然日，标签与区间共用同一结果 */
export function burndownOverdue(
  planEnd: string | null | undefined,
  today: string,
  finished: boolean
): BurndownOverdue | null {
  if (!planEnd || finished || today <= planEnd) return null;
  const days = Math.max(
    0,
    Math.round((parseLocalDate(today).getTime() - parseLocalDate(planEnd).getTime()) / 86400000)
  );
  if (!days) return null;
  const next = parseLocalDate(planEnd);
  next.setDate(next.getDate() + 1);
  return { from: toDateInput(next), days };
}
