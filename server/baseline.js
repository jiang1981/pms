import { db } from './db.js';
import { leafTasks } from './domain.js';
import { auditWork } from './work-progress.js';

/** 项目配置的每日工时，缺省 8 小时。 */
function hoursPerDay() {
  try {
    const row = db.prepare("SELECT value FROM appConfig WHERE key = 'hoursPerDay'").get();
    const parsed = Number(JSON.parse(row?.value));
    return parsed > 0 ? parsed : 8;
  } catch {
    return 8;
  }
}

/**
 * 项目基线的唯一写入实现。
 * 启动确认完成时自动调用，历史项目补建也走这里，保证数据结构只有一条路径。
 * 调用方负责事务，本函数只做写入与审计。
 */
export function lockProjectBaseline(projectId, actorName, { reason = '', now = new Date().toISOString() } = {}) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project || project.baselineLockedAt) return null;

  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(projectId);
  const leaves = leafTasks(tasks);
  if (!leaves.length) return { skipped: true, reason: '项目没有叶子任务，无法生成基线' };

  const perDay = hoursPerDay();
  // 补建/自动锁定时以当前任务估算为准：BAC 缺失按 估算天数 × 每日工时 兜底，日期缺失回落到项目周期。
  const bacOf = (task) =>
    Number(task.bacHours) > 0 ? Number(task.bacHours) : Math.max(1, Number(task.estimateDays) || 1) * perDay;
  const startOf = (task) => task.startDate || project.startDate || null;
  const dueOf = (task) => task.dueDate || project.endDate || project.startDate || null;

  const missingDate = leaves.find((task) => !startOf(task) || !dueOf(task));
  if (missingDate) return { skipped: true, reason: `任务「${missingDate.title}」缺少计划日期，无法生成基线` };

  const bacTotal = leaves.reduce((sum, task) => sum + bacOf(task), 0);
  const finishDate = leaves.reduce((max, task) => (dueOf(task) > max ? dueOf(task) : max), dueOf(leaves[0]));

  db.prepare(
    `UPDATE projects SET baselineLockedAt = ?, baselineFinishDate = ?, baselineBacHours = ?, updatedAt = ?
     WHERE id = ?`
  ).run(now, finishDate, bacTotal, now, project.id);

  const update = db.prepare(
    `UPDATE tasks SET bacHours = ?, baselineBacHours = ?, baselineStartDate = ?, baselineDueDate = ? WHERE id = ?`
  );
  leaves.forEach((task) => {
    const bac = bacOf(task);
    // BAC 缺失的任务按估算补写，保证基线、EVM 与快照取到同一口径。
    update.run(bac, bac, startOf(task), dueOf(task), task.id);
  });

  auditWork(
    'project',
    project.id,
    'baseline',
    '',
    finishDate,
    actorName,
    `${reason ? `${reason}：` : ''}基线 BAC ${bacTotal} 小时，完成日期 ${finishDate}，${leaves.length} 个叶子任务`
  );

  return { skipped: false, bacTotal, finishDate, leafCount: leaves.length };
}
