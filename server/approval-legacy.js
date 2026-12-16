import { db } from './db.js';
import { safeJson } from './domain.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { defaultSteps } from './flow-config.js';
import { FLOW_CATALOG, LEGACY_FLOW_ALIAS } from './approval-flow-catalog.js';

/**
 * 旧审批链路 → 统一引擎的投影（契约 approval-engine §10.2/§10.3）。
 *
 * P1 灰度期旧业务接口保持原样，写入仍落在旧表；本模块把同一批旧表数据投影成
 * `approvalInstances/approvalNodes/approvalNodeReviewers/approvalActions`，
 * 让新页面、动态与审计看到统一实例；迁移时也复用它完成历史回填。
 * 旧表在 P2 前不删除，投影可重复执行（按 legacyTable/legacyId 幂等）。
 */

export const LEGACY_STATUS_MAP = {
  reviewing: 'running',
  approved: 'approved',
  rejected: 'rejected',
  returned: 'rejected',
  withdrawn: 'withdrawn',
  cancelled: 'cancelled'
};

function nowIso() {
  return new Date().toISOString();
}

function userByName(name) {
  const value = String(name || '').trim();
  if (!value) return null;
  return db.prepare('SELECT id, name, status, departmentId FROM systemUsers WHERE name = ?').get(value) || null;
}

function departmentOfProject(projectId) {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.prepare('SELECT departmentId FROM projects WHERE id = ?').get(id)?.departmentId ?? null;
}

function nodeStatusOf(row) {
  if (Number(row.skipped) === 1) return 'skipped';
  const decision = String(row.decision ?? row.result ?? 'pending');
  if (decision === 'returned') return 'rejected';
  if (['pending', 'approved', 'rejected', 'notified', 'skipped'].includes(decision)) return decision;
  return 'pending';
}

/** 旧节点行 → 统一节点（同时用于迁移与投影） */
function mapNode(row, extra = {}) {
  const status = nodeStatusOf(row);
  return {
    stepKey: String(row.roleKey || row.stepKey || extra.stepKey || 'node'),
    label: String(row.roleLabel || row.label || extra.label || '审批节点'),
    sequence: Number(row.sequence) || 1,
    nodeType: row.nodeType === 'notify' ? 'notify' : 'approval',
    reviewers: safeJson(row.reviewers, []),
    status,
    decision:
      status === 'approved'
        ? 'approve'
        : status === 'rejected'
          ? 'reject'
          : status === 'skipped'
            ? 'skip'
            : status === 'notified'
              ? 'notify'
              : '',
    decidedBy: row.reviewer || extra.decidedBy || null,
    decidedAt: row.decidedAt || null,
    note: String(row.note || row.skipReason || row.reason || ''),
    checklist: safeJson(row.checklist, []),
    evidence: extra.evidence || {},
    createdAt: row.createdAt || extra.createdAt || nowIso()
  };
}

/** 旧流程定义（systemFlowSteps）→ 统一定义步骤 */
export function definitionStepsFromSystemFlow(flowKey) {
  const alias = Object.entries(LEGACY_FLOW_ALIAS).find(([, value]) => value === flowKey)?.[0];
  if (!alias) return null;
  const rows = db
    .prepare('SELECT * FROM systemFlowSteps WHERE flowKey = ? ORDER BY sequence, id')
    .all(alias);
  if (!rows.length) {
    return defaultSteps(alias).map((step) =>
      normalizeDefaultStep({
        stepKey: step.key,
        label: step.label,
        nodeType: step.nodeType,
        candidateSource: step.candidateSource === 'projectOwner' ? 'projectOwner' : 'specified',
        defaultReviewers: step.defaultReviewers,
        requiredPermission: step.requiredPermission,
        skippable: step.skippable,
        checklist: step.checklist,
        evidence: step.evidence
      })
    );
  }
  return rows.map((row) =>
    normalizeDefaultStep({
      stepKey: row.stepKey,
      label: row.label,
      nodeType: row.nodeType,
      candidateSource: row.candidateSource === 'projectOwner' ? 'projectOwner' : 'specified',
      defaultReviewers: safeJson(row.defaultReviewers, []),
      requiredPermission: row.requiredPermission || '',
      skippable: Number(row.skippable) === 1,
      checklist: safeJson(row.checklist, []),
      evidence: {
        attachmentRequired: row.attachmentRequired || '',
        trial: Number(row.trialRequired) === 1 ? 'required' : 'none'
      }
    })
  );
}

function normalizeDefaultStep(step) {
  const base = FLOW_CATALOG.taskAcceptance.defaults[0];
  return {
    ...base,
    ...step,
    candidateRoleKeys: step.candidateRoleKeys || [],
    candidatePermissions: step.candidatePermissions || [],
    candidateProjectRoles: step.candidateProjectRoles || [],
    defaultReviewers: step.defaultReviewers || [],
    checklist: step.checklist || [],
    evidence: step.evidence || { attachmentRequired: '', trial: 'none' },
    timeoutHours: step.timeoutHours ?? 48,
    remindIntervalHours: step.remindIntervalHours ?? 24,
    maxRemind: step.maxRemind ?? 3,
    approvalMode: 'any',
    active: true
  };
}

/** 六个 flowKey 的默认定义（迁移时写入 approvalFlows/approvalFlowSteps） */
export function catalogDefinitions() {
  return Object.values(FLOW_CATALOG).map((entry) => {
    const steps = entry.defaults
      ? entry.defaults.map((step) => normalizeDefaultStep(step))
      : definitionStepsFromSystemFlow(entry.flowKey) || [];
    return {
      flowKey: entry.flowKey,
      label: entry.label,
      description: entry.description,
      bizType: entry.bizType,
      enabled: entry.enabled,
      allowSelfApprove: entry.allowSelfApprove,
      allowSkip: entry.allowSkip,
      maxSteps: 8,
      steps
    };
  });
}

/* ------------------------------------------------------------------ */
/* 旧业务单据 → 统一实例                                               */
/* ------------------------------------------------------------------ */

function requirementBundle(bizId) {
  const row = db.prepare('SELECT * FROM requirements WHERE id = ?').get(Number(bizId));
  if (!row) return null;
  const nodes = db
    .prepare('SELECT * FROM requirementReviewNodes WHERE requirementId = ? ORDER BY sequence, id')
    .all(row.id)
    .map((node) => mapNode(node));
  if (!nodes.length) return null;
  return {
    flowKey: 'requirementReview',
    bizType: 'requirement',
    bizId: row.id,
    bizCode: row.code || '',
    title: `${row.code || ''} ${row.title || ''}`.trim(),
    projectId: row.projectId ?? null,
    departmentId: departmentOfProject(row.projectId) ?? userByName(row.proposer)?.departmentId ?? null,
    initiator: row.proposer || '',
    status: LEGACY_STATUS_MAP[row.status] || 'running',
    finishNote: row.reviewNote || '',
    legacyTable: 'requirementReviewNodes',
    legacyId: row.id,
    createdAt: row.createdAt,
    nodes
  };
}

function requirementChangeBundle(bizId) {
  const row = db.prepare('SELECT * FROM requirementChanges WHERE id = ?').get(Number(bizId));
  if (!row) return null;
  const requirement = db.prepare('SELECT code, title, projectId FROM requirements WHERE id = ?').get(row.requirementId);
  const nodes = db
    .prepare('SELECT * FROM requirementChangeNodes WHERE changeId = ? ORDER BY sequence, id')
    .all(row.id)
    .map((node) => mapNode(node));
  if (!nodes.length) return null;
  return {
    flowKey: 'requirementReview',
    bizType: 'requirementChange',
    bizId: row.id,
    bizCode: row.code || '',
    title: `需求变更 ${row.code || ''} ${requirement?.title || ''}`.trim(),
    projectId: row.projectId ?? requirement?.projectId ?? null,
    departmentId: departmentOfProject(row.projectId ?? requirement?.projectId) ?? userByName(row.applicant)?.departmentId ?? null,
    initiator: row.applicant || '',
    status: LEGACY_STATUS_MAP[row.status] || 'running',
    finishNote: row.applyNote || '',
    legacyTable: 'requirementChangeNodes',
    legacyId: row.id,
    createdAt: row.createdAt,
    nodes
  };
}

function projectChangeBundle(bizId) {
  const row = db.prepare('SELECT * FROM projectChanges WHERE id = ?').get(Number(bizId));
  if (!row) return null;
  const project = db.prepare('SELECT code, name, departmentId FROM projects WHERE id = ?').get(row.projectId);
  const nodes = db
    .prepare('SELECT * FROM projectChangeNodes WHERE changeId = ? ORDER BY sequence, id')
    .all(row.id)
    .map((node) => mapNode(node));
  if (!nodes.length) return null;
  return {
    flowKey: 'projectChange',
    bizType: 'projectChange',
    bizId: row.id,
    bizCode: row.code || '',
    title: `项目变更 ${row.code || ''} ${project?.name || ''}`.trim(),
    projectId: row.projectId ?? null,
    departmentId: project?.departmentId ?? userByName(row.applicant)?.departmentId ?? null,
    initiator: row.applicant || '',
    status: LEGACY_STATUS_MAP[row.status] || 'running',
    finishNote: row.applyNote || '',
    legacyTable: 'projectChangeNodes',
    legacyId: row.id,
    createdAt: row.createdAt,
    nodes
  };
}

function softwareReviewBundle(bizId) {
  const review = db
    .prepare('SELECT * FROM softwareReviews WHERE versionId = ? ORDER BY id DESC LIMIT 1')
    .get(Number(bizId));
  if (!review) return null;
  const version = db.prepare('SELECT * FROM softwareVersions WHERE id = ?').get(review.versionId);
  const software = db.prepare('SELECT name, owner FROM controlSoftware WHERE id = ?').get(review.softwareId);
  const nodes = db
    .prepare('SELECT * FROM softwareReviewNodes WHERE reviewId = ? ORDER BY sequence, id')
    .all(review.id)
    .map((node) => mapNode(node));
  if (!nodes.length) return null;
  return {
    flowKey: 'softwareRelease',
    bizType: 'softwareVersion',
    bizId: review.versionId,
    bizCode: version?.version || '',
    title: `版本评审 ${software?.name || ''} ${version?.version || ''}`.trim(),
    projectId: version?.projectId ?? null,
    departmentId: departmentOfProject(version?.projectId) ?? userByName(software?.owner)?.departmentId ?? null,
    initiator: review.initiator || '',
    status: LEGACY_STATUS_MAP[review.status] || 'running',
    finishNote: '',
    legacyTable: 'softwareReviews',
    legacyId: review.id,
    createdAt: review.createdAt,
    nodes
  };
}

function acceptanceBundle(bizId) {
  const row = db.prepare('SELECT * FROM taskAcceptances WHERE id = ?').get(Number(bizId));
  if (!row) return null;
  const task = db
    .prepare('SELECT t.title, t.projectId, p.owner AS projectOwner, p.departmentId FROM tasks t LEFT JOIN projects p ON p.id = t.projectId WHERE t.id = ?')
    .get(row.taskId);
  const reviewers = [row.reviewer || task?.projectOwner || ''].filter(Boolean);
  const node = mapNode(
    {
      roleKey: 'acceptance',
      roleLabel: '完成验收',
      sequence: 1,
      nodeType: 'approval',
      reviewers: JSON.stringify(reviewers),
      decision: row.result,
      reviewer: row.reviewer,
      note: row.reason,
      createdAt: row.appliedAt,
      decidedAt: row.reviewedAt
    },
    { evidence: { attachments: safeJson(row.evidence, []) } }
  );
  return {
    flowKey: 'taskAcceptance',
    bizType: 'taskAcceptance',
    bizId: row.id,
    bizCode: '',
    title: `任务验收 ${task?.title || ''}`.trim(),
    projectId: task?.projectId ?? null,
    departmentId: task?.departmentId ?? null,
    initiator: row.applicant || '',
    status: LEGACY_STATUS_MAP[row.result] || 'running',
    finishNote: row.reason || '',
    legacyTable: 'taskAcceptances',
    legacyId: row.id,
    createdAt: row.appliedAt,
    nodes: [node]
  };
}

const BUNDLES = {
  requirement: requirementBundle,
  requirementChange: requirementChangeBundle,
  projectChange: projectChangeBundle,
  softwareVersion: softwareReviewBundle,
  taskAcceptance: acceptanceBundle
};

export function legacyBundle(bizType, bizId) {
  const loader = BUNDLES[bizType];
  if (!loader) return null;
  return loader(bizId);
}

/** 迁移用：列出全部旧业务单据 ID（按 bizType） */
export function legacyBusinessIds(bizType) {
  switch (bizType) {
    case 'requirement':
      return db
        .prepare('SELECT DISTINCT requirementId AS id FROM requirementReviewNodes ORDER BY requirementId')
        .all()
        .map((row) => row.id);
    case 'requirementChange':
      return db
        .prepare('SELECT DISTINCT changeId AS id FROM requirementChangeNodes ORDER BY changeId')
        .all()
        .map((row) => row.id);
    case 'projectChange':
      return db
        .prepare('SELECT DISTINCT changeId AS id FROM projectChangeNodes ORDER BY changeId')
        .all()
        .map((row) => row.id);
    case 'softwareVersion':
      return db
        .prepare('SELECT DISTINCT versionId AS id FROM softwareReviews ORDER BY versionId')
        .all()
        .map((row) => row.id);
    case 'taskAcceptance':
      return db
        .prepare('SELECT id FROM taskAcceptances ORDER BY id')
        .all()
        .map((row) => row.id);
    default:
      return [];
  }
}

function insertNodeReviewers(nodeId, reviewers, delegatedFrom = {}) {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO approvalNodeReviewers (nodeId, userName, source, delegatedFrom) VALUES (?, ?, ?, ?)'
  );
  for (const name of reviewers || []) {
    if (!name) continue;
    insert.run(nodeId, String(name), 'resolved', delegatedFrom?.[name] || null);
  }
}

function currentStepOf(nodes) {
  const pending = nodes
    .filter((node) => node.nodeType === 'approval' && node.status === 'pending')
    .sort((a, b) => a.sequence - b.sequence);
  return pending[0]?.stepKey ?? null;
}

function finishedAtOf(nodes) {
  const times = nodes
    .filter((node) => node.decidedAt)
    .map((node) => node.decidedAt)
    .filter(Boolean)
    .sort();
  return times.length ? times[times.length - 1] : null;
}

function writeAction({ instanceId, nodeId = null, action, actor = 'system', actorType = 'system', note = '', payload = {}, requestId = '', createdAt = '' }) {
  const exists = db
    .prepare(
      `SELECT id FROM approvalActions WHERE instanceId = ? AND action = ? AND COALESCE(nodeId, 0) = ?
         AND createdAt = ? LIMIT 1`
    )
    .get(instanceId, action, nodeId ?? 0, createdAt || '');
  if (exists) return false;
  db.prepare(
    `INSERT INTO approvalActions (instanceId, nodeId, action, actor, actorType, note, payload, requestId, ip, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
  ).run(
    instanceId,
    nodeId,
    action,
    String(actor || 'system'),
    ['user', 'service', 'system'].includes(actorType) ? actorType : 'system',
    String(note || ''),
    JSON.stringify(payload || {}),
    String(requestId || ''),
    createdAt || nowIso()
  );
  return true;
}

function replaceNodes(instanceId, nodes) {
  const existing = db
    .prepare('SELECT id, stepKey FROM approvalNodes WHERE instanceId = ?')
    .all(instanceId);
  const byStep = new Map(existing.map((row) => [row.stepKey, row.id]));
  const update = db.prepare(
    `UPDATE approvalNodes SET sequence = ?, label = ?, nodeType = ?, reviewers = ?, status = ?, decision = ?,
       decidedBy = ?, decidedAt = ?, note = ?, checklist = ?, evidence = ?, updatedAt = ? WHERE id = ?`
  );
  const insert = db.prepare(
    `INSERT INTO approvalNodes
      (instanceId, stepKey, sequence, label, nodeType, candidateSource, reviewers, delegatedFrom, status, decision,
       decidedBy, decidedAt, note, checklist, evidence, dueAt, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, 'legacy', ?, '{}', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
  );
  const stamp = nowIso();
  for (const node of nodes) {
    const checklist = JSON.stringify(node.checklist || []);
    const evidence = JSON.stringify(node.evidence || {});
    const existingId = byStep.get(node.stepKey);
    if (existingId) {
      update.run(
        node.sequence,
        node.label,
        node.nodeType,
        JSON.stringify(node.reviewers || []),
        node.status,
        node.decision,
        node.decidedBy,
        node.decidedAt,
        node.note,
        checklist,
        evidence,
        stamp,
        existingId
      );
      db.prepare('DELETE FROM approvalNodeReviewers WHERE nodeId = ?').run(existingId);
      insertNodeReviewers(existingId, node.reviewers);
      byStep.delete(node.stepKey);
    } else {
      const result = insert.run(
        instanceId,
        node.stepKey,
        node.sequence,
        node.label,
        node.nodeType,
        JSON.stringify(node.reviewers || []),
        node.status,
        node.decision,
        node.decidedBy,
        node.decidedAt,
        node.note,
        checklist,
        evidence,
        node.createdAt || stamp,
        stamp
      );
      insertNodeReviewers(Number(result.lastInsertRowid), node.reviewers);
    }
  }
  // 旧链路重建（撤回后重新发起）时，上次遗留的节点从统一视图移除
  for (const staleId of byStep.values()) {
    db.prepare('DELETE FROM approvalNodes WHERE id = ?').run(staleId);
  }
}

/**
 * 把一份旧业务单据投影成统一实例；已存在则更新状态与节点。
 * 返回实例 id。terminal 实例遇到重新发起（旧链重建）时新建一条 attempt；
 * 对账修复传 forceReuse=true 时始终回到最近一条实例上纠正（N2）。
 */
export function projectLegacyBundle(bundle, options = {}) {
  if (!bundle || !bundle.nodes.length) return null;
  if (options.transaction === false) return projectLegacyBundleInner(bundle, options);
  db.exec('BEGIN IMMEDIATE');
  try {
    const instanceId = projectLegacyBundleInner(bundle, options);
    db.exec('COMMIT');
    return instanceId;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }
}

/** D1：读取当前流程定义作为实例快照（历史投影实例补快照用） */
function flowSnapshotOf(flowKey) {
  const flow = db.prepare('SELECT * FROM approvalFlows WHERE flowKey = ?').get(String(flowKey || ''));
  const rows = db
    .prepare('SELECT * FROM approvalFlowSteps WHERE flowKey = ? AND active = 1 ORDER BY sequence, id')
    .all(String(flowKey || ''));
  if (!rows.length) return null;
  return {
    flowKey,
    flowVersion: flow ? Number(flow.version) || 1 : 1,
    allowSelfApprove: flow ? Number(flow.allowSelfApprove) === 1 : false,
    allowSkip: flow ? Number(flow.allowSkip) === 1 : false,
    steps: rows.map((row) => ({
      stepKey: row.stepKey,
      label: row.label,
      sequence: row.sequence,
      nodeType: row.nodeType === 'notify' ? 'notify' : 'approval',
      candidateSource: row.candidateSource,
      candidateRoleKeys: safeJson(row.candidateRoleKeys, []),
      candidatePermissions: safeJson(row.candidatePermissions, []),
      candidateProjectRoles: safeJson(row.candidateProjectRoles, []),
      defaultReviewers: safeJson(row.defaultReviewers, []),
      requiredPermission: row.requiredPermission || '',
      approvalMode: row.approvalMode || 'any',
      skippable: Number(row.skippable) === 1,
      checklist: safeJson(row.checklist, []),
      evidence: safeJson(row.evidence, { attachmentRequired: '', trial: 'none' }),
      timeoutHours: Number(row.timeoutHours) || 0,
      remindIntervalHours: Number(row.remindIntervalHours) || 24,
      maxRemind: Number(row.maxRemind) || 3,
      active: true
    }))
  };
}

function projectLegacyBundleInner(bundle, options = {}) {
  if (!bundle || !bundle.nodes.length) return null;
  const latest = db
    .prepare(
      `SELECT * FROM approvalInstances WHERE legacyTable = ? AND legacyId = ? ORDER BY id DESC LIMIT 1`
    )
    .get(bundle.legacyTable, bundle.legacyId);
  const reusable = latest && (options.forceReuse || latest.status === 'running' || bundle.status !== 'running');
  // D1：投影实例必须带流程快照，否则历史在途审批拿不到节点定义
  const snapshot = flowSnapshotOf(bundle.flowKey);
  let instanceId;
  const stamp = nowIso();
  const currentStepKey = bundle.status === 'running' ? currentStepOf(bundle.nodes) : null;
  const finishedAt = bundle.status === 'running' ? null : finishedAtOf(bundle.nodes) || stamp;

  if (reusable) {
    instanceId = latest.id;
    db.prepare(
      `UPDATE approvalInstances SET status = ?, currentStepKey = ?, finishedAt = ?, finishNote = ?,
         departmentId = COALESCE(departmentId, ?), projectId = COALESCE(projectId, ?), version = version + 1,
         snapshot = CASE WHEN snapshot IS NULL OR snapshot = '' OR snapshot = '{}' THEN ? ELSE snapshot END
       WHERE id = ?`
    ).run(
      bundle.status,
      currentStepKey,
      finishedAt,
      bundle.finishNote || '',
      bundle.departmentId ?? null,
      bundle.projectId ?? null,
      JSON.stringify(snapshot || {}),
      instanceId
    );
  } else {
    const initiator = userByName(bundle.initiator);
    const attempt =
      db
        .prepare('SELECT COUNT(*) AS count FROM approvalInstances WHERE legacyTable = ? AND legacyId = ?')
        .get(bundle.legacyTable, bundle.legacyId).count + 1;
    const result = db
      .prepare(
        `INSERT INTO approvalInstances
          (flowKey, flowVersion, bizType, bizId, bizCode, projectId, departmentId, title, status, currentStepKey,
           initiator, initiatorId, idempotencyKey, requestHash, version, snapshot, legacyTable, legacyId,
           createdAt, startedAt, finishedAt, finishedBy, finishNote)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 1, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        bundle.flowKey,
        bundle.bizType,
        bundle.bizId,
        bundle.bizCode || '',
        bundle.projectId ?? null,
        bundle.departmentId ?? null,
        bundle.title || '',
        bundle.status,
        currentStepKey,
        bundle.initiator || '',
        initiator?.id ?? null,
        `legacy:${bundle.legacyTable}:${bundle.legacyId}:${attempt}`,
        JSON.stringify(snapshot || {}),
        bundle.legacyTable,
        bundle.legacyId,
        bundle.createdAt || stamp,
        bundle.createdAt || stamp,
        finishedAt,
        bundle.status === 'running' ? null : bundle.nodes.find((node) => node.decidedBy)?.decidedBy || 'system',
        bundle.finishNote || ''
      );
    instanceId = Number(result.lastInsertRowid);
    writeAction({
      instanceId,
      action: 'create',
      actor: bundle.initiator || 'system',
      actorType: 'user',
      note: '旧链路迁移',
      payload: { legacyTable: bundle.legacyTable, legacyId: bundle.legacyId },
      createdAt: bundle.createdAt || stamp
    });
  }

  replaceNodes(instanceId, bundle.nodes);

  // 旧接口已经做出的节点结论也补记动作流水，保证统一时间线完整（幂等）
  const nodeActionMap = {
    approve: 'approve',
    approved: 'approve',
    reject: 'reject',
    rejected: 'reject',
    skip: 'skip',
    skipped: 'skip',
    notify: 'notify',
    notified: 'notify'
  };
  for (const node of bundle.nodes) {
    const action = nodeActionMap[node.decision];
    if (!action) continue;
    const nodeRow = db
      .prepare('SELECT id FROM approvalNodes WHERE instanceId = ? AND stepKey = ?')
      .get(instanceId, node.stepKey);
    writeAction({
      instanceId,
      nodeId: nodeRow?.id ?? null,
      action,
      actor: node.decidedBy || 'system',
      actorType: node.decidedBy ? 'user' : 'system',
      note: node.note || '',
      payload: { legacy: true, stepKey: node.stepKey },
      createdAt: node.decidedAt || stamp
    });
  }

  if (bundle.status !== 'running') {
    const terminal = bundle.status === 'approved' ? 'approve' : bundle.status === 'rejected' ? 'reject' : 'withdraw';
    writeAction({
      instanceId,
      action: terminal,
      actor: bundle.nodes.find((node) => node.decidedBy)?.decidedBy || 'system',
      actorType: 'system',
      note: bundle.finishNote || '',
      payload: { legacy: true },
      createdAt: finishedAt || stamp
    });
  }
  return instanceId;
}

/**
 * 迁移入口：投影全部历史实例，返回统计。
 * 处于迁移事务中时传 transaction:false；strict=true 时不再吞异常，
 * 聚合失败清单抛出，让调用方回滚并拒绝启动（I2）。
 */
export function projectAllLegacyInstances({ transaction = false, strict = false } = {}) {
  const stats = {};
  const failures = [];
  for (const bizType of Object.keys(BUNDLES)) {
    let count = 0;
    for (const id of legacyBusinessIds(bizType)) {
      const bundle = legacyBundle(bizType, id);
      if (!bundle) continue;
      try {
        projectLegacyBundle(bundle, { transaction });
        count += 1;
      } catch (error) {
        failures.push({ bizType, bizId: id, message: error?.message || String(error) });
        if (strict) continue;
        console.warn(`[p1] 旧链路投影失败 ${bizType}#${id}：${error?.message || error}`);
      }
    }
    stats[bizType] = count;
  }
  if (strict && failures.length) {
    const summary = failures.map((item) => `${item.bizType}#${item.bizId}：${item.message}`).join('；');
    throw new Error(`旧链路投影失败 ${failures.length} 条：${summary}`);
  }
  return stats;
}

/**
 * 启动对账（I2）：逐条比较旧表与统一实例的状态/节点数/节点结论，
 * 发现漂移（灰度期切回 unified、投影失败等）立即重投影修复。
 * N2：漂移在最近一条实例上原地纠正（不新建 attempt），并写审计与事件留痕。
 */
export function reconcileLegacyInstances({ transaction = false, strict = false } = {}) {
  let checked = 0;
  let repaired = 0;
  const failures = [];
  const repairedIds = [];
  for (const bizType of Object.keys(BUNDLES)) {
    for (const id of legacyBusinessIds(bizType)) {
      const bundle = legacyBundle(bizType, id);
      if (!bundle) continue;
      checked += 1;
      const latest = db
        .prepare('SELECT * FROM approvalInstances WHERE legacyTable = ? AND legacyId = ? ORDER BY id DESC LIMIT 1')
        .get(bundle.legacyTable, bundle.legacyId);
      const currentStepKey = bundle.status === 'running' ? currentStepOf(bundle.nodes) : null;
      const nodes = latest
        ? db.prepare('SELECT stepKey, sequence, status, decision FROM approvalNodes WHERE instanceId = ? ORDER BY sequence').all(latest.id)
        : [];
      const expected = bundle.nodes.map((node) => `${node.stepKey}:${node.status}`);
      const actual = nodes.map((node) => `${node.stepKey}:${node.status}`);
      const drifted =
        !latest ||
        latest.status !== bundle.status ||
        (latest.currentStepKey || null) !== currentStepKey ||
        expected.length !== actual.length ||
        expected.some((value, index) => value !== actual[index]);
      if (!drifted) continue;
      try {
        const instanceId = projectLegacyBundle(bundle, {
          transaction,
          // 终态漂移回到原实例纠正；只有确实不存在实例时才会新建
          forceReuse: Boolean(latest)
        });
        repaired += 1;
        if (instanceId) {
          repairedIds.push(instanceId);
          recordReconcile(bundle, latest, instanceId, { status: bundle.status, currentStepKey });
        }
      } catch (error) {
        failures.push({ bizType, bizId: id, message: error?.message || String(error) });
        if (strict) continue;
        console.warn(`[p1] 旧链路对账失败 ${bizType}#${id}：${error?.message || error}`);
      }
    }
  }
  if (strict && failures.length) {
    const summary = failures.map((item) => `${item.bizType}#${item.bizId}：${item.message}`).join('；');
    throw new Error(`旧链路对账失败 ${failures.length} 条：${summary}`);
  }
  return { checked, repaired, failures, repairedIds };
}

/** N2：对账修复写 systemAuditLogs + approval.projection_reconciled 事件，保留旧/新实例 id */
function recordReconcile(bundle, latest, instanceId, after) {
  const stamp = nowIso();
  const before = latest
    ? {
        instanceId: latest.id,
        status: latest.status,
        currentStepKey: latest.currentStepKey || null
      }
    : null;
  const detail = before
    ? `旧链路对账修正实例 #${latest.id}：${latest.status || '未知'} → ${after.status}`
    : `旧链路对账补建实例 #${instanceId}（${after.status}）`;
  auditWrite({
    actor: 'system',
    actorType: 'system',
    action: 'reconcile_legacy_instance',
    entityType: 'approval',
    entityId: String(instanceId),
    target: `${bundle.bizType}#${bundle.bizId}`,
    detail,
    before,
    after: { instanceId, ...after },
    createdAt: stamp
  });
  emitActivity({
    scopeType: 'approval',
    scopeId: `approval:${instanceId}`,
    type: 'approval.projection_reconciled',
    actor: 'system',
    actorType: 'system',
    payload: {
      legacyTable: bundle.legacyTable,
      legacyId: bundle.legacyId,
      previousInstanceId: before?.instanceId ?? null,
      instanceId,
      before,
      after
    },
    createdAt: stamp
  });
}

/** 旧接口写完业务后调用：按业务实体同步统一实例 */
export function syncLegacyBusiness(bizType, bizId) {
  const bundle = legacyBundle(bizType, bizId);
  if (!bundle) return null;
  return projectLegacyBundle(bundle);
}

/** 需求下全部变更（新增变更时父级只有需求 ID） */
export function syncRequirementChanges(requirementId) {
  const ids = db
    .prepare('SELECT id FROM requirementChanges WHERE requirementId = ? ORDER BY id')
    .all(Number(requirementId))
    .map((row) => row.id);
  let count = 0;
  for (const id of ids) {
    if (syncLegacyBusiness('requirementChange', id)) count += 1;
  }
  return count;
}

/** 项目下全部变更（新增变更时父级只有项目 ID） */
export function syncProjectChanges(projectId) {
  const ids = db
    .prepare('SELECT id FROM projectChanges WHERE projectId = ? ORDER BY id')
    .all(Number(projectId))
    .map((row) => row.id);
  let count = 0;
  for (const id of ids) {
    if (syncLegacyBusiness('projectChange', id)) count += 1;
  }
  return count;
}

/** 版本评审决策只有 reviewId，需要先找到版本 */
export function syncSoftwareReview(reviewId) {
  const review = db.prepare('SELECT versionId FROM softwareReviews WHERE id = ?').get(Number(reviewId));
  if (!review) return null;
  return syncLegacyBusiness('softwareVersion', review.versionId);
}

/** 任务完成申请只有 taskId，取该任务最新一条验收单 */
export function syncLatestAcceptance(taskId) {
  const row = db
    .prepare('SELECT id FROM taskAcceptances WHERE taskId = ? ORDER BY id DESC LIMIT 1')
    .get(Number(taskId));
  if (!row) return null;
  return syncLegacyBusiness('taskAcceptance', row.id);
}
