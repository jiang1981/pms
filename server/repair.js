import fs from 'node:fs';
import path from 'node:path';
import { dataDir, db } from './db.js';
import { recomputeTask } from './work-progress.js';

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function audit(entityId, field, oldValue, newValue, reason) {
  db.prepare(
    `INSERT INTO workAuditLogs (entity, entityId, field, oldValue, newValue, operator, reason, createdAt)
     VALUES ('task', ?, ?, ?, ?, '系统修复', ?, ?)`
  ).run(entityId, field, String(oldValue), String(newValue), reason, new Date().toISOString());
}

/**
 * 计算某个条目多计的增量。
 * 旧代码每次提交都把条目值全量再写一遍，workAuditLogs 记录了每次的 oldValue/newValue：
 * 多计 = 所有写回增量之和 - 最后一次应保留的增量。
 * 若日志条数少于提交批次数，说明最后一次提交值为 0（0 不写审计），应保留 0。
 */
function extraOf(logs, batches, fallbackValue) {
  if (batches <= 1) return 0;
  if (!logs.length) return Math.max(0, (batches - 1) * number(fallbackValue));
  const sum = logs.reduce((acc, row) => acc + (number(row.newValue) - number(row.oldValue)), 0);
  const last = logs[logs.length - 1];
  const lastValue = logs.length < batches ? 0 : number(last.newValue) - number(last.oldValue);
  return Math.max(0, sum - lastValue);
}

/**
 * 修复历史「日报退回后重提」造成的重复计账。
 *
 * 识别口径：同一 (dailyReportId, taskId) 在 checkins 中的不同 createdAt 批次 = 提交次数 n，n>1 视为重复写回。
 * 扣减口径：优先用 workAuditLogs 中旧格式审计（reason 精确匹配 `日报 #X 条目 #Y` / `日报 #X 数量增量 ...`）
 * 还原每次写回增量，扣减「增量之和 - 最后一次增量」；无审计时退回 (n-1) 倍当前值，并在统计中标注。
 * checkins 不删除，保留审计原貌。
 */
export function repairDuplicateReportApplications() {
  const marker = path.join(dataDir, '.repair-report-double-count-v1');
  if (fs.existsSync(marker)) return null;

  const stats = {
    reports: new Set(),
    tasks: new Set(),
    extraHours: 0,
    extraCount: 0,
    mergedAcceptances: 0,
    fallbackItems: 0,
    flagged: []
  };

  const groups = db
    .prepare(
      `SELECT dailyReportId, taskId, COUNT(DISTINCT createdAt) AS batches
       FROM checkins
       WHERE source = 'daily_report' AND dailyReportId IS NOT NULL AND taskId IS NOT NULL
       GROUP BY dailyReportId, taskId
       HAVING batches > 1`
    )
    .all();

  db.exec('BEGIN IMMEDIATE');
  try {
    groups.forEach((group) => {
      const report = db
        .prepare('SELECT id, author, reportDate FROM dailyReports WHERE id = ?')
        .get(group.dailyReportId);
      if (!report) return;
      const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(group.taskId);
      if (!task) return;
      const items = db
        .prepare('SELECT * FROM dailyReportItems WHERE reportId = ? AND taskId = ? ORDER BY id')
        .all(group.dailyReportId, group.taskId);
      if (!items.length) return;

      let taskExtraHours = 0;
      let taskExtraCount = 0;
      items.forEach((item) => {
        const reasonPrefix = `日报 #${report.id} 条目 #${item.id}`;
        const acLogs = db
          .prepare(
            `SELECT oldValue, newValue FROM workAuditLogs
             WHERE entity = 'task' AND entityId = ? AND field = 'acHours'
               AND reason = ? AND operator <> '系统修复' ORDER BY id`
          )
          .all(group.taskId, reasonPrefix);
        const countLogs = db
          .prepare(
            `SELECT oldValue, newValue FROM workAuditLogs
             WHERE entity = 'task' AND entityId = ? AND field = 'doneCount'
               AND reason LIKE ? AND reason NOT LIKE '%（幂等v2）%'
               AND operator <> '系统修复' ORDER BY id`
          )
          .all(group.taskId, `日报 #${report.id} 数量增量 %`);
        if (!acLogs.length && !countLogs.length) stats.fallbackItems += 1;
        taskExtraHours += extraOf(acLogs, group.batches, number(item.hours));
        taskExtraCount += extraOf(countLogs, group.batches, number(item.countDelta));
      });

      const reason = `修复日报 #${report.id}（${report.reportDate}）重复计账：提交 ${group.batches} 次`;
      if (taskExtraHours > 0.001) {
        const assignee = db
          .prepare('SELECT id, acHours FROM taskAssignees WHERE taskId = ? AND userName = ?')
          .get(group.taskId, report.author);
        if (assignee) {
          const next = Math.max(0, number(assignee.acHours) - taskExtraHours);
          db.prepare('UPDATE taskAssignees SET acHours = ? WHERE id = ?').run(next, assignee.id);
          audit(group.taskId, 'acHours', assignee.acHours, next, reason);
          stats.extraHours += number(assignee.acHours) - next;
        } else {
          const next = Math.max(0, number(task.acHours) - taskExtraHours);
          db.prepare('UPDATE tasks SET acHours = ? WHERE id = ?').run(next, group.taskId);
          audit(group.taskId, 'acHours', task.acHours, next, reason);
          stats.extraHours += number(task.acHours) - next;
        }
      }
      if (taskExtraCount > 0.001) {
        const next = Math.max(0, number(task.doneCount) - taskExtraCount);
        db.prepare('UPDATE tasks SET doneCount = ? WHERE id = ?').run(next, group.taskId);
        audit(group.taskId, 'doneCount', task.doneCount, next, reason);
        stats.extraCount += number(task.doneCount) - next;
      }
      if (taskExtraHours > 0.001 || taskExtraCount > 0.001) {
        recomputeTask(group.taskId);
        stats.tasks.add(group.taskId);
      }
      stats.reports.add(group.dailyReportId);
      if (taskExtraHours > 0.001 || taskExtraCount > 0.001) {
        stats.flagged.push({
          reportId: report.id,
          taskId: group.taskId,
          batches: group.batches,
          extraHours: Math.round(taskExtraHours * 100) / 100,
          extraCount: Math.round(taskExtraCount * 100) / 100
        });
      }
    });

    // 同一任务历史重复 pending 验收：保留最新一条，其余标记为已合并
    const duplicated = db
      .prepare(
        `SELECT taskId, COUNT(*) AS count FROM taskAcceptances
         WHERE result = 'pending' GROUP BY taskId HAVING count > 1`
      )
      .all();
    duplicated.forEach((row) => {
      const rows = db
        .prepare('SELECT id FROM taskAcceptances WHERE taskId = ? AND result = ? ORDER BY id DESC')
        .all(row.taskId, 'pending');
      rows.slice(1).forEach((extra) => {
        db.prepare(
          `UPDATE taskAcceptances
           SET result = 'returned', reason = ?, reviewer = '系统', reviewedAt = ?
           WHERE id = ?`
        ).run('历史重复申请已合并', new Date().toISOString(), extra.id);
        stats.mergedAcceptances += 1;
      });
    });

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  fs.writeFileSync(marker, new Date().toISOString());
  const summary = {
    reports: stats.reports.size,
    tasks: stats.tasks.size,
    extraHours: Math.round(stats.extraHours * 100) / 100,
    extraCount: Math.round(stats.extraCount * 100) / 100,
    mergedAcceptances: stats.mergedAcceptances,
    fallbackItems: stats.fallbackItems,
    groups: groups.length,
    details: stats.flagged,
    sql: `SELECT dailyReportId, taskId, COUNT(DISTINCT createdAt) AS batches
          FROM checkins WHERE source='daily_report' AND dailyReportId IS NOT NULL AND taskId IS NOT NULL
          GROUP BY dailyReportId, taskId HAVING batches > 1`
  };
  console.log('[repair] 日报重复计账修复完成', JSON.stringify(summary));
  return summary;
}
