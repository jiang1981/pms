import { db, notify } from './db.js';
import { isProjectClosed, memberOf, PROJECT_STATUS, REQUIREMENT_STATUS, safeJson } from './domain.js';
import { flowStepByKey } from './flow-config.js';
import { httpError, text } from './validate.js';

/** 需求变更的状态：与需求本体状态解耦，需求可以已立项仍在做变更评审 */
export const REQUIREMENT_CHANGE_STATUS = {
  reviewing: { label: '审批中', tone: 'warning' },
  approved: { label: '已审批', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  withdrawn: { label: '已撤回', tone: 'neutral' }
};

const FIELD_LABELS = {
  title: '需求标题',
  description: '需求背景',
  businessValue: '业务价值',
  acceptanceCriteria: '验收标准',
  category: '需求类型',
  priority: '优先级',
  expectedDate: '期望完成时间',
  doc: '需求文档'
};

const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function show(value) {
  return oneLine(value) || '未设置';
}

/**
 * 长文本只截前 24 字会让「旧 → 新」看起来一模一样，
 * 所以定位真正改动的那一段，前后补省略号。
 */
function diffPair(current, next, limit = 34) {
  const a = oneLine(current);
  const b = oneLine(next);
  if (a.length <= limit && b.length <= limit) {
    return { from: show(a), to: show(b) };
  }
  const shared = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < shared && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < shared - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  const middle = (text) => {
    const part = text.slice(prefix, text.length - suffix);
    // 纯追加/删除时这一侧完全没有改动，不再补省略号
    if (!part) return '无改动';
    const shown = part.length > limit ? `${part.slice(0, limit)}…` : part;
    return `${prefix > 0 ? '…' : ''}${shown}${suffix > 0 ? '…' : ''}`;
  };
  return { from: middle(a), to: middle(b) };
}

function docLabel(doc) {
  if (!doc) return '未上传';
  return doc.name || doc.url || '未上传';
}

function currentDoc(requirement) {
  return {
    name: requirement.docName ?? null,
    stored: requirement.docStored ?? null,
    size: requirement.docSize ?? null,
    url: requirement.docUrl ?? ''
  };
}

function sameDoc(a, b) {
  return a.name === b.name && a.stored === b.stored && a.url === b.url;
}

/**
 * 校验变更内容并算出 before / patch / 可读差异。
 * doc 由调用方用附件能力解析后传入（不传表示文档不变）。
 */
export function buildRequirementChange(requirement, body, doc) {
  const reason = text(body.reason);
  if (reason.length < 4) throw httpError(400, '请填写变更原因，说明这条需求为什么要改');

  const before = {};
  const patch = {};
  const lines = [];
  const take = (key, next, current) => {
    if (next === undefined || next === current) return;
    before[key] = current;
    patch[key] = next;
    const pair = diffPair(current, next);
    lines.push(`${FIELD_LABELS[key]} ${pair.from} → ${pair.to}`);
  };

  if (body.title !== undefined) {
    const title = text(body.title);
    if (title.length < 2) throw httpError(400, '变更后的需求标题至少 2 个字');
    take('title', title, requirement.title);
  }
  if (body.description !== undefined) {
    const description = text(body.description);
    if (description.length < 2) throw httpError(400, '变更后的需求背景至少 2 个字');
    take('description', description, requirement.description);
  }
  if (body.businessValue !== undefined) {
    const businessValue = text(body.businessValue);
    if (businessValue.length < 2) throw httpError(400, '变更后的业务价值至少 2 个字');
    take('businessValue', businessValue, requirement.businessValue);
  }
  if (body.acceptanceCriteria !== undefined) {
    const acceptanceCriteria = text(body.acceptanceCriteria);
    if (acceptanceCriteria.length < 2) throw httpError(400, '变更后的验收标准至少 2 个字');
    take('acceptanceCriteria', acceptanceCriteria, requirement.acceptanceCriteria);
  }
  if (body.category !== undefined) {
    const category = text(body.category);
    if (!category) throw httpError(400, '请选择变更后的需求类型');
    take('category', category, requirement.category);
  }
  if (body.priority !== undefined) {
    if (!PRIORITIES.includes(body.priority)) throw httpError(400, '请选择变更后的优先级');
    take('priority', body.priority, requirement.priority);
  }
  if (body.expectedDate !== undefined && text(body.expectedDate)) {
    const expectedDate = text(body.expectedDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedDate)) throw httpError(400, '请选择变更后的期望完成时间');
    take('expectedDate', expectedDate, requirement.expectedDate || '');
  }
  if (doc) {
    const current = currentDoc(requirement);
    if (!sameDoc(current, doc)) {
      before.doc = current;
      patch.doc = doc;
      lines.push(`${FIELD_LABELS.doc} ${docLabel(current)} → ${docLabel(doc)}`);
    }
  }

  if (!Object.keys(patch).length) throw httpError(400, '没有需要变更的内容，请至少修改一个字段');
  return { reason, before, patch, summary: lines.join('；') };
}

/** 变更生效：把 patch 写回需求本体，返回生效后的需求 */
export function applyRequirementChange(requirement, patch, now) {
  const doc = patch.doc;
  const columns = [];
  const values = [];
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'doc') {
      columns.push('docName = ?', 'docStored = ?', 'docSize = ?', 'docUrl = ?');
      values.push(value.name, value.stored, value.size, value.url);
      continue;
    }
    columns.push(`${key} = ?`);
    values.push(value);
  }
  columns.push('updatedAt = ?');
  values.push(now, requirement.id);
  db.prepare(`UPDATE requirements SET ${columns.join(', ')} WHERE id = ?`).run(...values);
  return db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id);
}

export function requirementChangeNodeRows(changeId) {
  return db
    .prepare('SELECT * FROM requirementChangeNodes WHERE changeId = ? ORDER BY sequence, id')
    .all(changeId);
}

export function requirementChangeNodeView(row) {
  const role = flowStepByKey('requirement', row.roleKey);
  const reviewers = safeJson(row.reviewers, []);
  return {
    ...row,
    // 历史实例没有 nodeType 列值，统一按审批节点解释，避免在途流程卡住
    nodeType: row.nodeType === 'notify' ? 'notify' : 'approval',
    reviewers,
    reviewerMembers: reviewers.map(memberOf),
    checklist: safeJson(row.checklist, []),
    skipped: false,
    skipReason: '',
    roleDuty: role?.duty || ''
  };
}

/**
 * 发起变更即中止原需求评审链：还没结论的节点作废，已经提交的结论作为历史留痕。
 * 作废后链路里没有 pending 节点，催办、待办、顺序评审守卫都会自然停下来，
 * 不需要在每个接口上再加一层「有变更就别动原链」的判断。
 */
export function abortRequirementReviewChain(requirementId, changeCode) {
  const rows = db
    .prepare(
      `SELECT id FROM requirementReviewNodes
        WHERE requirementId = ? AND decision = 'pending' AND skipped = 0
        ORDER BY sequence, id`
    )
    .all(requirementId);
  if (!rows.length) return [];
  const skipReason = `提出人发起需求变更 ${changeCode}，原需求评审链中止，改由变更评审链裁决`;
  const update = db.prepare(`UPDATE requirementReviewNodes SET decision = 'aborted', skipReason = ? WHERE id = ?`);
  for (const row of rows) update.run(skipReason, row.id);
  return rows.map((row) => row.id);
}

/** 变更被驳回或撤回：需求内容没变，把中止的节点放回断点，原评审链从那里继续 */
export function resumeRequirementReviewChain(change) {
  const ids = safeJson(change.abortedNodes, [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return null;
  db.prepare(
    `UPDATE requirementReviewNodes
        SET decision = 'pending', skipReason = ''
      WHERE id IN (${ids.map(() => '?').join(',')})`
  ).run(...ids);
  const active = db
    .prepare(
      `SELECT * FROM requirementReviewNodes
        WHERE requirementId = ? AND decision = 'pending' AND skipped = 0
        ORDER BY sequence, id`
    )
    .get(change.requirementId);
  if (!active) return null;
  return { ...active, reviewers: safeJson(active.reviewers, []) };
}

/** 变更差异的结构化视图：每条一个字段，前端按「旧 → 新」渲染 */
export function requirementChangeDiff(before, patch) {
  return Object.keys(patch).map((key) => {
    if (key === 'doc') {
      return {
        key,
        label: FIELD_LABELS.doc,
        from: docLabel(before?.doc),
        to: docLabel(patch.doc),
        full: false
      };
    }
    const pair = diffPair(before?.[key], patch[key]);
    return {
      key,
      label: FIELD_LABELS[key] || key,
      from: pair.from,
      to: pair.to,
      full: { from: String(before?.[key] ?? ''), to: String(patch[key] ?? '') }
    };
  });
}

export function requirementChangeView(change) {
  const before = safeJson(change.before, {});
  const patch = safeJson(change.patch, {});
  const project = change.projectId ? db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(change.projectId) : null;
  const linkedChange = change.projectChangeId
    ? db.prepare('SELECT id, code, status FROM projectChanges WHERE id = ?').get(change.projectChangeId)
    : null;
  return {
    ...change,
    before,
    patch,
    diff: requirementChangeDiff(before, patch),
    notifiers: safeJson(change.notifiers, []),
    abortedNodes: safeJson(change.abortedNodes, []),
    statusLabel: REQUIREMENT_CHANGE_STATUS[change.status]?.label || change.status,
    project: project ? { ...project } : null,
    projectChange: linkedChange ? { ...linkedChange } : null,
    nodes: requirementChangeNodeRows(change.id).map(requirementChangeNodeView)
  };
}

/**
 * 还能不能发起变更：返回拦截原因，空串表示可以。
 * 关联项目已经终结时，需求本身往往也已置为已完成，这时给「重新录入新需求」的口径
 * 比「状态不允许」更能告诉提出人下一步该做什么。
 */
export function requirementChangeBlock(requirement) {
  if (requirement.projectId) {
    // 已立项的需求：只要项目没结束就可以发起变更
    const project = db
      .prepare('SELECT code, name, status FROM projects WHERE id = ?')
      .get(requirement.projectId);
    if (!project) {
      return '关联的项目记录已丢失，请联系管理员排查';
    }
    if (isProjectClosed(project.status)) {
      const label = PROJECT_STATUS[project.status]?.label || project.status;
      return `关联项目「${project.code} ${project.name}」已${label}，不能再发起变更；如果诉求仍然成立，请到需求管理重新录入一条新需求走评审。`;
    }
    // 项目在规划中/进行中/已暂停 → 都允许
    return '';
  }
  // 未立项的需求：待立项或评审中的需求才能发起变更
  // draft 没通过评审过、rejected 被驳回、withdrawn 已撤回 → 不允许
  if (['draft', 'rejected', 'withdrawn'].includes(requirement.status)) {
    const label = REQUIREMENT_STATUS[requirement.status]?.label || requirement.status;
    return `该需求当前为「${label}」，只有已提交评审或已立项的需求可以发起变更`;
  }
  return '';
}

export function pendingRequirementChange(requirementId) {
  return db
    .prepare(
      "SELECT * FROM requirementChanges WHERE requirementId = ? AND status = 'reviewing' ORDER BY id DESC LIMIT 1"
    )
    .get(requirementId);
}

/** 取某个需求所有 reviewing 状态的变更，按发起时间倒序 */
export function allPendingRequirementChanges(requirementId) {
  return db
    .prepare(
      "SELECT * FROM requirementChanges WHERE requirementId = ? AND status = 'reviewing' ORDER BY id DESC"
    )
    .all(requirementId);
}

/** 生效后若需求已立项，提醒项目负责人去评估项目影响 */
export function remindProjectOwner({ change, requirement, reviewer }) {
  if (!requirement.projectId) return '';
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(requirement.projectId);
  if (!project) return '';
  if (['completed', 'aborted'].includes(project.status)) {
    const notice = `项目「${project.code}」已处于终态，无需再发起项目变更`;
    db.prepare('UPDATE requirementChanges SET projectId = ?, projectNotice = ? WHERE id = ?').run(
      project.id,
      notice,
      change.id
    );
    return notice;
  }
  const notice = `已提醒项目负责人 ${project.owner} 发起项目变更`;
  db.prepare('UPDATE requirementChanges SET projectId = ?, projectNotice = ? WHERE id = ?').run(
    project.id,
    notice,
    change.id
  );
  notify({
    kind: 'req_change_project_todo',
    title: `需求变更需评估项目影响：${requirement.code} ${change.code}`,
    body:
      `「${requirement.title}」的内容变更已通过评审：${change.summary}。` +
      `该项目由这条需求立项而来，请以项目变更评估周期与任务分解是否需要调整。`,
    recipient: project.owner,
    sender: reviewer,
    link: `/projects/${project.id}`
  });
  return notice;
}
