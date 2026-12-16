import fs from 'node:fs';
import path from 'node:path';
import { db, dataDir } from './db.js';
import { safeJson } from './domain.js';
import { auditWrite, emitActivity } from './audit-write.js';

/**
 * P2d 可追溯链路迁移（契约 traceability §3/§4/§7）：
 * - projectRequirements 关系表（唯一关系源，旧列双写一迭代）；
 * - issues 增 requirementId / taskId / softwareVersionId 三列与索引；
 * - activityEvents 补 dedupeKey 唯一索引（列由 P2b 增补）；
 * - 旧列幂等回填、Issue 唯一需求回填、逐项目对账并输出报告。
 * 只增不删，重复启动不产生重复关系与重复事件。
 */

export const P2D_SCHEMA_VERSIONS = {
  'p2.trace': '2026.12.p2.trace'
};

function columnsOf(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
}

function ensureColumn(table, name, definition) {
  if (columnsOf(table).includes(name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  return true;
}

function setSchemaValue(key, value) {
  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

function nowIso() {
  return new Date().toISOString();
}

function idList(value) {
  const list = typeof value === 'string' ? safeJson(value, []) : value;
  return Array.isArray(list)
    ? list.map((item) => Number(item)).filter((item) => Number.isInteger(item) && item > 0)
    : [];
}

/** 关系表与旧列对账：旧列集合（主需求 + 合并）与新表集合必须一致 */
export function reconcileProjectRequirements() {
  const rows = db.prepare('SELECT id, requirementId, mergedRequirementIds FROM projects ORDER BY id').all();
  const links = db
    .prepare('SELECT projectId, requirementId, isPrimary FROM projectRequirements ORDER BY id')
    .all();
  const byProject = new Map();
  for (const link of links) {
    const list = byProject.get(Number(link.projectId)) || [];
    list.push({ requirementId: Number(link.requirementId), isPrimary: Number(link.isPrimary) === 1 });
    byProject.set(Number(link.projectId), list);
  }
  const details = [];
  for (const row of rows) {
    const legacy = new Set([
      ...(Number.isInteger(Number(row.requirementId)) && Number(row.requirementId) > 0
        ? [Number(row.requirementId)]
        : []),
      ...idList(row.mergedRequirementIds)
    ]);
    const table = new Set((byProject.get(Number(row.id)) || []).map((item) => item.requirementId));
    const missing = [...legacy].filter((id) => !table.has(id));
    const extra = [...table].filter((id) => !legacy.has(id));
    const primaries = (byProject.get(Number(row.id)) || []).filter((item) => item.isPrimary).length;
    if (missing.length || extra.length || primaries > 1) {
      details.push({
        projectId: Number(row.id),
        legacy: [...legacy],
        table: [...table],
        missing,
        extra,
        primaries
      });
    }
  }
  return { projects: rows.length, mismatched: details.length, details };
}

/**
 * 回填关系表与 Issue 需求列。幂等：已有关系跳过，事件去重由 dedupeKey 保证。
 * 返回对账报告；changed 为 0 时不写审计/事件，避免每次启动产生噪音。
 */
export function backfillProjectRequirements() {
  const at = nowIso();
  const requirementIds = new Set(
    db.prepare('SELECT id FROM requirements').all().map((row) => Number(row.id))
  );
  const existing = db
    .prepare('SELECT projectId, requirementId, isPrimary FROM projectRequirements')
    .all();
  const seen = new Set(existing.map((row) => `${row.projectId}:${row.requirementId}`));
  const primaryByProject = new Map(
    existing.filter((row) => Number(row.isPrimary) === 1).map((row) => [Number(row.projectId), Number(row.requirementId)])
  );

  const report = {
    at,
    projects: 0,
    primaryInserted: 0,
    mergedInserted: 0,
    skipped: 0,
    orphans: 0,
    conflicts: 0,
    promoted: 0,
    issueBackfilled: 0
  };

  const insert = db.prepare(
    `INSERT INTO projectRequirements (projectId, requirementId, isPrimary, linkedBy, note, createdAt, updatedAt)
     VALUES (?, ?, ?, '系统回填', '', ?, ?)`
  );
  const projects = db
    .prepare('SELECT id, requirementId, mergedRequirementIds, createdAt FROM projects ORDER BY id')
    .all();

  for (const project of projects) {
    report.projects += 1;
    const primary = Number(project.requirementId);
    const createdAt = project.createdAt || at;
    if (Number.isInteger(primary) && primary > 0) {
      if (!requirementIds.has(primary)) {
        report.orphans += 1;
      } else if (primaryByProject.has(Number(project.id))) {
        if (primaryByProject.get(Number(project.id)) !== primary) report.conflicts += 1;
        else report.skipped += 1;
      } else {
        insert.run(Number(project.id), primary, 1, createdAt, at);
        primaryByProject.set(Number(project.id), primary);
        seen.add(`${project.id}:${primary}`);
        report.primaryInserted += 1;
      }
    }
    for (const requirementId of new Set(idList(project.mergedRequirementIds))) {
      if (!requirementIds.has(requirementId)) {
        report.orphans += 1;
        continue;
      }
      const key = `${project.id}:${requirementId}`;
      if (seen.has(key)) {
        report.skipped += 1;
        continue;
      }
      insert.run(Number(project.id), requirementId, 0, createdAt, at);
      seen.add(key);
      report.mergedInserted += 1;
    }
  }

  // 有序但缺主需求的旧项目：提升最早一条关系为主需求，保证「每项目至多 1 条主需求」
  for (const row of db.prepare('SELECT DISTINCT projectId FROM projectRequirements').all()) {
    const projectId = Number(row.projectId);
    if (primaryByProject.has(projectId)) continue;
    const first = db
      .prepare('SELECT id FROM projectRequirements WHERE projectId = ? ORDER BY id LIMIT 1')
      .get(projectId);
    if (!first) continue;
    db.prepare('UPDATE projectRequirements SET isPrimary = 1, updatedAt = ? WHERE id = ?').run(at, first.id);
    primaryByProject.set(projectId, 1);
    report.promoted += 1;
  }

  // Issue 仅在项目唯一需求时回填，多需求项目保持 NULL（契约 T4）
  const single = db
    .prepare(
      `SELECT projectId, MIN(requirementId) AS requirementId
       FROM projectRequirements GROUP BY projectId HAVING COUNT(*) = 1`
    )
    .all();
  for (const row of single) {
    const result = db
      .prepare('UPDATE issues SET requirementId = ? WHERE projectId = ? AND requirementId IS NULL')
      .run(Number(row.requirementId), Number(row.projectId));
    report.issueBackfilled += Number(result.changes || 0);
  }

  const reconciliation = reconcileProjectRequirements();
  report.reconciliation = reconciliation;

  const changed = report.primaryInserted + report.mergedInserted + report.promoted + report.issueBackfilled;
  if (changed > 0) {
    try {
      const outDir = path.join(dataDir, 'exports');
      fs.mkdirSync(outDir, { recursive: true });
      const file = path.join(outDir, `p2-backfill-${at.replace(/[:.]/g, '-')}.json`);
      fs.writeFileSync(file, JSON.stringify(report, null, 2));
      report.file = file;
    } catch (error) {
      console.error('[p2d] 回填报告写入失败：', error.message);
    }
    const detail = `关系新增 ${report.primaryInserted + report.mergedInserted} 条，Issue 回填 ${report.issueBackfilled} 条，对账差异 ${reconciliation.mismatched} 个项目`;
    auditWrite({
      actor: '系统',
      actorType: 'system',
      action: 'backfill_p2_links',
      entityType: 'projectRequirements',
      detail
    });
    emitActivity({
      scopeType: 'system',
      scopeId: 'p2.trace',
      type: 'activity.backfilled',
      actor: '系统',
      actorType: 'system',
      payload: {
        backfilled: true,
        primaryInserted: report.primaryInserted,
        mergedInserted: report.mergedInserted,
        issueBackfilled: report.issueBackfilled,
        mismatched: reconciliation.mismatched
      },
      createdAt: at
    });
  }
  setSchemaValue('p2.trace.backfill', JSON.stringify(report));
  return report;
}

export function runP2dMigrations() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projectRequirements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      requirementId INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
      isPrimary INTEGER NOT NULL DEFAULT 0,
      linkedBy TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_project_requirements
      ON projectRequirements(projectId, requirementId);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_project_requirements_primary
      ON projectRequirements(projectId) WHERE isPrimary = 1;
    CREATE INDEX IF NOT EXISTS idx_project_requirements_requirement
      ON projectRequirements(requirementId, createdAt DESC);
  `);

  ensureColumn('issues', 'requirementId', 'INTEGER REFERENCES requirements(id) ON DELETE SET NULL');
  ensureColumn('issues', 'taskId', 'INTEGER REFERENCES tasks(id) ON DELETE SET NULL');
  ensureColumn('issues', 'softwareVersionId', 'INTEGER REFERENCES softwareVersions(id) ON DELETE SET NULL');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_issues_requirement ON issues(requirementId);
    CREATE INDEX IF NOT EXISTS idx_issues_task ON issues(taskId);
    CREATE INDEX IF NOT EXISTS idx_issues_version ON issues(softwareVersionId);
  `);
  // dedupeKey 列由 P2b 增补；升级为部分唯一索引，历史重复键存在时保留普通索引并报告
  try {
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS ux_activity_dedupe ON activityEvents(dedupeKey) WHERE dedupeKey IS NOT NULL"
    );
  } catch {
    console.warn('[p2d] activityEvents.dedupeKey 存在历史重复值，唯一索引暂未创建');
  }

  backfillProjectRequirements();

  // UI 评审 B2：早期版本把 health.reasons 对象数组 join 成 [object Object] 写入点检快照，
  // 这里做一次可追溯的兼容清理，避免历史抽屉继续展示乱码。
  db.prepare(
    "UPDATE managementCheckins SET risks = '（历史版本结构化风险，已清理）' WHERE risks LIKE '%[object Object]%'"
  ).run();

  for (const [key, value] of Object.entries(P2D_SCHEMA_VERSIONS)) setSchemaValue(key, value);
}
