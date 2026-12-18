import { db } from './db.js';
import { MEMBERS } from './domain.js';
import { PERMISSION_GROUPS } from './rbac.js';

export const TRIAL_FIELDS = [
  { key: 'time', label: '试流时间', hint: '试流实际发生的日期' },
  { key: 'machine', label: '试流机型', hint: '参与试流的产品机型' },
  { key: 'quantity', label: '试流数量', hint: '试流台数，用于判断覆盖批次' },
  { key: 'line', label: '试流线体', hint: '试流所在产线/线体编号' },
  { key: 'factory', label: '试流工厂', hint: '试流发生的工厂名称' }
];

export const FLOW_META = {
  requirement: {
    key: 'requirement',
    label: '需求评审流程',
    description: '需求进入评审队列后需要依次确认的角色，全部节点通过后需求才能转项目。',
    instanceTable: 'requirementReviewNodes'
  },
  projectChange: {
    key: 'projectChange',
    label: '项目变更评审流程',
    description: '项目锁定后调整周期或任务分解需要经过的审批角色。',
    instanceTable: 'projectChangeNodes'
  },
  softwareRelease: {
    key: 'softwareRelease',
    label: '工控软件发布流程',
    description: '版本发布评审的顺序节点，可配置确认清单、附件与试流结论要求。',
    instanceTable: 'softwareReviewNodes'
  }
};

export const FLOW_KEYS = Object.keys(FLOW_META);

const SOFTWARE_RELEASE_STEPS = [
  {
    key: 'test',
    label: '测试工程师',
    sequence: 1,
    candidateSource: 'member',
    duty: '系统测试与 SVN 结果上传',
    checklist: [
      '已参与需求评审，确认本次版本的变更范围',
      '已按变更点编写或更新测试用例',
      '已从 SVN 下载本版本并完成系统测试',
      '已将测试结果上传至软件下载 SVN 目录'
    ],
    evidence: { attachmentRequired: '系统测试报告', trial: 'none' }
  },
  {
    key: 'scadaLead',
    label: '工控软件室主任',
    sequence: 2,
    candidateSource: 'member',
    defaultReviewers: ['罗川'],
    duty: '需求评审决策与流程符合性',
    checklist: ['需求评审决策已给出明确结论', '审批流程符合性核查通过（节点、证据、留痕齐全）'],
    evidence: { attachmentRequired: '', trial: 'none' }
  },
  {
    key: 'productProcess',
    label: '产品工艺',
    sequence: 3,
    candidateSource: 'member',
    defaultReviewers: ['谭静'],
    duty: '产品需求确认与产品试制',
    checklist: [
      '已提出产品端对工控软件的需求',
      '已确认工控软件满足产品要求',
      '已完成产品试制并整理试流结论',
      '试制结果或鉴定评审结果报告已提供给工控软件工程师'
    ],
    evidence: { attachmentRequired: '', trial: 'required' }
  },
  {
    key: 'gm',
    label: '部门总经理',
    sequence: 4,
    candidateSource: 'member',
    defaultReviewers: ['邵宁'],
    duty: '流程审批',
    checklist: ['各节点评审结论与证据已查阅，同意流程审批通过'],
    evidence: { attachmentRequired: '', trial: 'none' }
  },
  {
    key: 'releaseNotice',
    label: '软件发布通知',
    sequence: 5,
    candidateSource: 'member',
    duty: '发布通知下发与现场接收确认',
    checklist: [
      '版本已走完全部评审节点，具备发布条件',
      '已向下发通知人推送版本发布通知并确认接收',
      '现场维护窗口与回滚方案已同步到位'
    ],
    evidence: { attachmentRequired: '', trial: 'none' }
  }
];

// S3c / G3：需求默认评审链不再内置具体姓名——跨部门需求由发起人按角色选择评审人，
// 避免默认链固定为某几个人导致其他部门的需求无法发起。
const DEFAULT_STEPS = {
  requirement: [
    {
      key: 'proposerLead',
      label: '需求提出人室主任',
      sequence: 1,
      candidateSource: 'member',
      defaultReviewers: [],
      duty: '确认需求描述属实、收益可验证',
      checklist: [
        '需求背景与现状问题属实，确为本室提出',
        '业务收益与验收标准可验证，不是口头诉求',
        '优先级与期望完成时间已和提出人对齐'
      ],
      evidence: { attachmentRequired: '', trial: 'none' }
    },
    {
      key: 'scadaEngineer',
      label: '工控软件工程师',
      sequence: 2,
      candidateSource: 'member',
      defaultReviewers: [],
      duty: '评估技术方案、实现成本与依赖风险',
      checklist: [
        '需求场景与现状问题描述清楚，可直接转成开发任务',
        '技术方案可行，与现有上位机的依赖与风险已评估',
        '实现成本与工作量已给出粗估',
        '验收口径与实现路径可以对齐'
      ],
      evidence: { attachmentRequired: '', trial: 'none' }
    },
    {
      key: 'scadaApprover',
      label: '工控软件室主任',
      sequence: 3,
      candidateSource: 'member',
      defaultReviewers: [],
      duty: '确认资源投入并批准立项',
      checklist: [
        '与部门目标一致，同意投入开发、测试资源',
        '版本排期与立项节奏已确定',
        '评审意见与留痕完整',
        '通过后在项目创建页关联该需求完成立项'
      ],
      evidence: { attachmentRequired: '', trial: 'none' }
    }
  ],
  projectChange: [
    {
      key: 'scadaLead',
      label: '工控软件室主任',
      sequence: 1,
      candidateSource: 'member',
      defaultReviewers: ['罗川'],
      duty: '终审：确认变更对交付计划、任务分工与资源投入的影响',
      checklist: [
        '变更理由与影响范围已说明，调整后的周期、状态或任务分解可执行',
        '需求范围、验收标准与现场承诺未被削弱',
        '同意生效后由系统自动写入变更内容并通知相关人'
      ],
      evidence: { attachmentRequired: '', trial: 'none' }
    }
  ],
  softwareRelease: SOFTWARE_RELEASE_STEPS
};

const DEFAULT_SKIPPABLE = {
  requirement: true,
  projectChange: false,
  softwareRelease: true
};

const DEFAULT_REQUIRED_PERMISSION = {
  requirement: 'requirement:review',
  projectChange: 'project:change:decide',
  softwareRelease: 'software:review'
};

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function parseJson(value, fallback) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function defaultSteps(flowKey) {
  const list = DEFAULT_STEPS[flowKey] || [];
  return list.map((step) => ({
    key: step.key,
    label: step.label,
    sequence: step.sequence,
    duty: step.duty || '',
    focus: step.duty || '',
    candidateSource: step.candidateSource || 'member',
    requiredPermission:
      step.requiredPermission ?? DEFAULT_REQUIRED_PERMISSION[flowKey] ?? '',
    defaultReviewers: [...(step.defaultReviewers || [])],
    skippable: DEFAULT_SKIPPABLE[flowKey] === true,
    active: true,
    nodeType: step.nodeType === 'notify' ? 'notify' : 'approval',
    checklist: [...(step.checklist || [])],
    evidence: { ...(step.evidence || { attachmentRequired: '', trial: 'none' }) }
  }));
}

function rowView(row) {
  const trial = row.trialRequired === 1 ? 'required' : 'none';
  const duty = row.duty || '';
  return {
    key: row.stepKey,
    label: row.label,
    sequence: row.sequence,
    duty,
    focus: duty,
    candidateSource: row.candidateSource === 'projectOwner' ? 'projectOwner' : 'member',
    requiredPermission: row.requiredPermission || '',
    defaultReviewers: parseJson(row.defaultReviewers, []),
    skippable: row.skippable === 1,
    active: row.active === 1,
    nodeType: row.nodeType === 'notify' ? 'notify' : 'approval',
    checklist: parseJson(row.checklist, []),
    evidence: { attachmentRequired: row.attachmentRequired || '', trial }
  };
}

function storedSteps(flowKey) {
  return db
    .prepare('SELECT * FROM systemFlowSteps WHERE flowKey = ? ORDER BY sequence, id')
    .all(flowKey)
    .map(rowView);
}

export function flowSteps(flowKey) {
  const stored = storedSteps(flowKey);
  return stored.length ? stored : defaultSteps(flowKey);
}

export function activeFlowSteps(flowKey) {
  return flowSteps(flowKey).filter((step) => step.active);
}

export function flowStepByKey(flowKey, key) {
  return flowSteps(flowKey).find((step) => step.key === key) || null;
}

function permissionMap() {
  const rows = db
    .prepare(
      `SELECT u.name AS name, u.status AS status, u.extraPermissions AS extraPermissions,
              r.permissions AS permissions, r.label AS roleLabel
       FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId`
    )
    .all();
  const map = new Map();
  for (const row of rows) {
    map.set(row.name, {
      status: row.status,
      roleLabel: row.roleLabel || '',
      permissions: new Set([...parseJson(row.permissions, []), ...parseJson(row.extraPermissions, [])])
    });
  }
  return map;
}

/** 花名册成员的身份标签一律取自系统角色 */
export function memberDirectory() {
  const accounts = permissionMap();
  return MEMBERS.map((member) => ({ name: member.name, role: accounts.get(member.name)?.roleLabel || '' }));
}

export function candidatesForStep(flowKey, step, context = {}) {
  if (!step) return [];
  const accounts = permissionMap();
  let pool = [];
  if (step.candidateSource === 'projectOwner') {
    const owner = MEMBERS.find((member) => member.name === context?.project?.owner);
    // 项目负责人缺位时退回可立项的账号（持有创建项目权限）
    pool = owner
      ? [owner]
      : MEMBERS.filter((member) => {
          const account = accounts.get(member.name);
          return Boolean(account && account.status === 'active' && account.permissions.has('project:create'));
        });
  } else {
    // 阶段命名不与岗位绑定，评审人由提出人在发起时挑选
    pool = MEMBERS;
  }
  const excluded = new Set(context.excluding || []);
  return pool
    .filter((member) => !excluded.has(member.name))
    .filter((member) => {
      // 通知节点只负责发消息，不按审批权限筛人
      if (step.nodeType === 'notify') return true;
      if (!step.requiredPermission) return true;
      const account = accounts.get(member.name);
      return Boolean(account && account.status === 'active' && account.permissions.has(step.requiredPermission));
    })
    .map((member) => ({ name: member.name, role: accounts.get(member.name)?.roleLabel || '' }));
}

export function flowChain(flowKey, context = {}) {
  return activeFlowSteps(flowKey).map((step) => ({
    ...step,
    candidates: candidatesForStep(flowKey, step, context),
    trialFields: step.evidence.trial === 'none' ? [] : TRIAL_FIELDS
  }));
}

function runningInstances(flowKey) {
  const table = FLOW_META[flowKey]?.instanceTable;
  if (!table) return new Map();
  const rows = db
    .prepare(`SELECT roleKey, COUNT(*) AS count FROM ${table} WHERE decision = 'pending' GROUP BY roleKey`)
    .all();
  return rows.reduce((map, row) => map.set(row.roleKey, (map.get(row.roleKey) || 0) + row.count), new Map());
}

function validateSteps(input) {
  if (!Array.isArray(input) || input.length === 0) throw bad('审批流至少需要一个评审节点');
  if (input.length > 8) throw bad('审批流最多支持 8 个节点');
  const seen = new Set();
  const steps = input.map((raw, index) => {
    const key = text(raw?.key);
    const label = text(raw?.label);
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{1,40}$/.test(key)) throw bad('节点标识需要以字母开头，且只包含字母、数字、下划线或短横线');
    if (seen.has(key)) throw bad(`节点标识「${key}」重复`);
    seen.add(key);
    if (label.length < 2) throw bad('请填写评审角色名称');
    const candidateSource = raw?.candidateSource === 'projectOwner' ? 'projectOwner' : 'member';
    const checklist = (Array.isArray(raw?.checklist) ? raw.checklist : [])
      .map((item) => text(item))
      .filter(Boolean)
      .slice(0, 8);
    const trial = raw?.evidence?.trial === 'required' ? 'required' : 'none';
    const attachmentRequired = text(raw?.evidence?.attachmentRequired).slice(0, 40);
    // 通知节点只发通知、不需要任何人决策，因此不保留审批权限、跳过与证据配置
    const nodeType = raw?.nodeType === 'notify' ? 'notify' : 'approval';
    const notifyNode = nodeType === 'notify';
    const defaultReviewers = [
      ...new Set(
        (Array.isArray(raw?.defaultReviewers) ? raw.defaultReviewers : [])
          .map((name) => text(name))
          .filter(Boolean)
      )
    ].slice(0, 5);
    for (const name of defaultReviewers) {
      if (!MEMBERS.some((member) => member.name === name)) {
        throw bad(`节点「${label}」的默认候选人「${name}」不在成员花名册中`);
      }
    }
    return {
      key,
      label,
      sequence: index + 1,
      duty: text(raw?.duty).slice(0, 120),
      candidateSource: notifyNode ? 'member' : candidateSource,
      requiredPermission: notifyNode ? '' : text(raw?.requiredPermission),
      defaultReviewers,
      skippable: notifyNode ? false : raw?.skippable === true,
      // 审批流表只保存当前链路，不再保留停用节点
      active: true,
      nodeType,
      checklist: notifyNode ? [] : checklist,
      evidence: notifyNode ? { attachmentRequired: '', trial: 'none' } : { attachmentRequired, trial }
    };
  });
  // 通知节点不产生审批结论，整条链全是通知节点会让需求/变更无审自动通过
  if (!steps.some((step) => step.nodeType === 'approval')) {
    throw bad('审批流至少需要一个审批节点');
  }
  return steps;
}

function bad(message) {
  const error = new Error(message);
  error.status = 400;
  throw error;
}

let insertStepStmt = null;

// db.js 与本模块互相引用，语句只能在首次使用时准备
function insertStep(flowKey, step, now) {
  insertStepStmt =
    insertStepStmt ||
    db.prepare(`
      INSERT INTO systemFlowSteps
        (flowKey, stepKey, label, sequence, duty, candidateSource, requiredPermission, defaultReviewers,
         skippable, active, nodeType, checklist, attachmentRequired, trialRequired, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  insertStepStmt.run(
    flowKey,
    step.key,
    step.label,
    step.sequence,
    step.duty,
    step.candidateSource,
    step.requiredPermission,
    JSON.stringify(step.defaultReviewers),
    step.skippable ? 1 : 0,
    step.active ? 1 : 0,
    step.nodeType,
    JSON.stringify(step.checklist),
    step.evidence.attachmentRequired,
    step.evidence.trial === 'required' ? 1 : 0,
    now,
    now
  );
}

export function saveFlowSteps(flowKey, input) {
  if (!FLOW_META[flowKey]) throw bad('审批流不存在');
  const previous = flowSteps(flowKey);
  const steps = validateSteps(input);
  const inUse = runningInstances(flowKey);
  for (const old of previous) {
    // 本次提交中消失的节点会被删除，仍有在跑实例时不允许摘除
    if (!steps.some((step) => step.key === old.key) && inUse.get(old.key)) {
      throw Object.assign(
        new Error(`节点「${old.label}」还有 ${inUse.get(old.key)} 个进行中的评审，暂时不能删除`),
        { status: 409 }
      );
    }
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM systemFlowSteps WHERE flowKey = ?').run(flowKey);
    for (const step of steps) insertStep(flowKey, step, now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { previous, steps };
}

export function resetFlowSteps(flowKey) {
  if (!FLOW_META[flowKey]) throw bad('审批流不存在');
  const previous = flowSteps(flowKey);
  const steps = defaultSteps(flowKey);
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM systemFlowSteps WHERE flowKey = ?').run(flowKey);
    for (const step of steps) insertStep(flowKey, step, now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { previous, steps };
}

export function flowView(flowKey) {
  const meta = FLOW_META[flowKey];
  const stored = storedSteps(flowKey);
  const steps = stored.length ? stored : defaultSteps(flowKey);
  const inUse = runningInstances(flowKey);
  const signature = (list) =>
    JSON.stringify(
      list.map((step) => [
        step.key,
        step.label,
        step.sequence,
        step.duty,
        step.candidateSource,
        step.requiredPermission,
        step.defaultReviewers,
        step.skippable,
        step.active,
        step.nodeType,
        step.checklist,
        step.evidence
      ])
    );
  return {
    key: meta.key,
    label: meta.label,
    description: meta.description,
    modified: signature(steps) !== signature(defaultSteps(flowKey)),
    defaults: defaultSteps(flowKey),
    steps: steps.map((step) => ({
      ...step,
      candidates: candidatesForStep(flowKey, step, {}),
      running: inUse.get(step.key) || 0
    }))
  };
}

export function flowsPayload() {
  return {
    flows: FLOW_KEYS.map(flowView),
    members: memberDirectory(),
    permissionOptions: [{ key: '', label: '不限（全员可选）' }].concat(
      PERMISSION_GROUPS.flatMap((group) =>
        group.permissions.map((permission) => ({ key: permission.key, label: `${group.label} · ${permission.label}` }))
      )
    )
  };
}

const PREVIOUS_DEFAULT_CHAINS = {
  requirement: [['productOwner', 'scadaLead', 'gm'], ['developer', 'tester', 'roomLead']],
  projectChange: [['projectOwner', 'productOwner', 'scadaLead']],
  softwareRelease: [['test', 'scadaLead', 'productProcess', 'device', 'factoryProcess', 'gm']]
};

/** 默认候选人由单人改为多人：旧单值列迁成 JSON 数组列后删除。 */
export function migrateDefaultReviewersColumn(dbInstance = db) {
  const columns = dbInstance.prepare('PRAGMA table_info(systemFlowSteps)').all().map((column) => column.name);
  if (!columns.includes('defaultReviewer')) return false;
  const rows = dbInstance
    .prepare("SELECT id, defaultReviewer FROM systemFlowSteps WHERE defaultReviewer <> ''")
    .all();
  const update = dbInstance.prepare('UPDATE systemFlowSteps SET defaultReviewers = ? WHERE id = ?');
  for (const row of rows) update.run(JSON.stringify([row.defaultReviewer]), row.id);
  dbInstance.exec('ALTER TABLE systemFlowSteps DROP COLUMN defaultReviewer');
  return true;
}

/**
 * 花名册岗位退役后只按阶段命名或项目负责人选人：
 * 存量「按花名册角色」的节点统一转成阶段命名，候选角色列随之删除。
 */
export function migrateRosterRoleColumns(dbInstance = db) {
  dbInstance
    .prepare("UPDATE systemFlowSteps SET candidateSource = 'member' WHERE candidateSource <> 'projectOwner'")
    .run();
  const columns = dbInstance.prepare('PRAGMA table_info(systemFlowSteps)').all().map((column) => column.name);
  if (!columns.includes('candidateRole')) return false;
  dbInstance.exec('ALTER TABLE systemFlowSteps DROP COLUMN candidateRole');
  return true;
}

/**
 * 三条审批流的默认链统一改为阶段命名节点（候选人取自花名册），并把不再属于默认链的节点定义直接删除，
 * 不保留停用行——历史评审记录靠节点自身的角色快照展示。
 * 仅在存量链仍是已知的旧默认链时覆盖，管理员自定义过的不动。
 */
export function migrateDefaultFlowChains(dbInstance = db, now = new Date().toISOString()) {
  const insert = dbInstance.prepare(`
    INSERT INTO systemFlowSteps
      (flowKey, stepKey, label, sequence, duty, candidateSource, requiredPermission, defaultReviewers,
       skippable, active, nodeType, checklist, attachmentRequired, trialRequired, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let changed = false;
  dbInstance.exec('BEGIN');
  try {
    dbInstance.prepare('DELETE FROM systemFlowSteps WHERE active = 0').run();
    for (const [flowKey, chains] of Object.entries(PREVIOUS_DEFAULT_CHAINS)) {
      const keys = new Set(
        dbInstance
          .prepare('SELECT stepKey FROM systemFlowSteps WHERE flowKey = ?')
          .all(flowKey)
          .map((row) => row.stepKey)
      );
      if (!keys.size) continue;
      if (!chains.some((chain) => chain.every((key) => keys.has(key)))) continue;
      dbInstance.prepare('DELETE FROM systemFlowSteps WHERE flowKey = ?').run(flowKey);
      for (const step of defaultSteps(flowKey)) {
        insert.run(
          flowKey,
          step.key,
          step.label,
          step.sequence,
          step.duty,
          step.candidateSource,
          step.requiredPermission,
          JSON.stringify(step.defaultReviewers),
          step.skippable ? 1 : 0,
          step.active ? 1 : 0,
          step.nodeType,
          JSON.stringify(step.checklist),
          step.evidence.attachmentRequired,
          step.evidence.trial === 'required' ? 1 : 0,
          now,
          now
        );
      }
      changed = true;
    }
    dbInstance.exec('COMMIT');
  } catch (error) {
    dbInstance.exec('ROLLBACK');
    throw error;
  }
  return changed;
}

export function seedFlowSteps(dbInstance = db, now = new Date().toISOString()) {
  const existing = dbInstance.prepare('SELECT COUNT(*) AS count FROM systemFlowSteps').get().count;
  if (existing > 0) return;
  const insert = dbInstance.prepare(`
    INSERT INTO systemFlowSteps
      (flowKey, stepKey, label, sequence, duty, candidateSource, requiredPermission, defaultReviewers,
       skippable, active, nodeType, checklist, attachmentRequired, trialRequired, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  dbInstance.exec('BEGIN');
  try {
    for (const flowKey of FLOW_KEYS) {
      for (const step of defaultSteps(flowKey)) {
        insert.run(
          flowKey,
          step.key,
          step.label,
          step.sequence,
          step.duty,
          step.candidateSource,
          step.requiredPermission,
          JSON.stringify(step.defaultReviewers),
          step.skippable ? 1 : 0,
          step.active ? 1 : 0,
          step.nodeType,
          JSON.stringify(step.checklist),
          step.evidence.attachmentRequired,
          step.evidence.trial === 'required' ? 1 : 0,
          now,
          now
        );
      }
    }
    dbInstance.exec('COMMIT');
  } catch (error) {
    dbInstance.exec('ROLLBACK');
    throw error;
  }
}
