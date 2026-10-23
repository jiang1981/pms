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
    duty: '需求评审决策与流程符合性',
    checklist: ['需求评审决策已给出明确结论', '审批流程符合性核查通过（节点、证据、留痕齐全）'],
    evidence: { attachmentRequired: '', trial: 'none' }
  },
  {
    key: 'productProcess',
    label: '工艺设计部产品工艺人员',
    sequence: 3,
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
    key: 'device',
    label: '设备仪表部人员',
    sequence: 4,
    duty: '安装启动与仪表连接确认',
    checklist: [
      '已下载并安装工控软件，确认启动正常',
      '已确认仪表连接正常',
      '已确认上位机无设备相关问题'
    ],
    evidence: { attachmentRequired: '', trial: 'none' }
  },
  {
    key: 'factoryProcess',
    label: '工艺部工艺人员',
    sequence: 5,
    duty: '工厂需求确认与生产试流',
    checklist: [
      '已提出工厂端对工控软件的需求',
      '已确认工控软件满足生产要求',
      '已完成生产试流并整理试流报告',
      '试流报告已提供给工控软件工程师，确认上位机满足产线生产'
    ],
    evidence: { attachmentRequired: '试流报告', trial: 'required' }
  },
  {
    key: 'gm',
    label: '工艺设计部总经理',
    sequence: 6,
    duty: '流程审批',
    checklist: ['各节点评审结论与证据已查阅，同意流程审批通过'],
    evidence: { attachmentRequired: '', trial: 'none' }
  }
];

const DEFAULT_STEPS = {
  requirement: [
    {
      key: 'developer',
      label: '开发工程师',
      sequence: 1,
      duty: '评估技术可行性、实现成本与依赖风险',
      checklist: [
        '需求场景与现状问题描述清楚，可直接转成开发任务',
        '技术方案可行，依赖与风险已评估',
        '实现成本与工作量已给出粗估',
        '验收口径与实现路径可以对齐'
      ],
      evidence: { attachmentRequired: '', trial: 'none' }
    },
    {
      key: 'tester',
      label: '测试工程师',
      sequence: 2,
      duty: '评估可测试性、验证方案与测试资源',
      checklist: [
        '已明确测试点与通过/失败判定标准',
        '系统测试或试流方案可执行',
        '测试环境、样机与线体资源可以安排',
        '缺陷回归与现场验证路径已确认'
      ],
      evidence: { attachmentRequired: '', trial: 'none' }
    },
    {
      key: 'roomLead',
      label: '室主任',
      sequence: 3,
      duty: '确认优先级、排期与资源投入，通过后进入立项',
      checklist: [
        '优先级与本室版本排期匹配',
        '开发、测试资源可以投入',
        '评审意见与留痕完整',
        '通过后在项目创建页关联该需求完成立项'
      ],
      evidence: { attachmentRequired: '', trial: 'none' }
    }
  ],
  projectChange: [
    {
      key: 'projectOwner',
      label: '项目负责人',
      sequence: 1,
      duty: '确认变更对交付计划、任务分工与资源投入的影响',
      candidateSource: 'projectOwner',
      requiredPermission: '',
      checklist: ['变更理由与影响范围已说明', '调整后的周期与任务分解可执行'],
      evidence: { attachmentRequired: '', trial: 'none' }
    },
    {
      key: 'productOwner',
      label: '产品负责人',
      sequence: 2,
      duty: '确认变更对需求范围、验收标准与现场承诺的影响',
      checklist: ['需求范围与验收标准未被削弱', '对客户的承诺已同步'],
      evidence: { attachmentRequired: '', trial: 'none' }
    },
    {
      key: 'scadaLead',
      label: '工控软件室主任',
      sequence: 3,
      duty: '终审：变更理由与影响评估是否成立，流程是否留痕完整',
      checklist: ['变更单内容与点检记录一致', '同意生效后由系统落地变更'],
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
    candidateRole: step.candidateRole || step.label,
    candidateSource: step.candidateSource || 'role',
    requiredPermission:
      step.requiredPermission ?? DEFAULT_REQUIRED_PERMISSION[flowKey] ?? '',
    skippable: DEFAULT_SKIPPABLE[flowKey] === true,
    active: true,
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
    candidateRole: row.candidateRole || row.label,
    candidateSource: row.candidateSource || 'role',
    requiredPermission: row.requiredPermission || '',
    skippable: row.skippable === 1,
    active: row.active === 1,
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

function roleLabels(accounts) {
  const labels = new Set();
  for (const account of accounts.values()) {
    if (account.roleLabel) labels.add(account.roleLabel);
  }
  return labels;
}

export function candidatesForStep(flowKey, step, context = {}) {
  if (!step) return [];
  let pool = [];
  if (step.candidateSource === 'projectOwner') {
    const owner = MEMBERS.find((member) => member.name === context?.project?.owner);
    pool = owner ? [owner] : MEMBERS.filter((member) => member.role === '产品负责人');
  } else {
    const accounts = permissionMap();
    const wanted = step.candidateRole || step.label;
    pool = roleLabels(accounts).has(wanted)
      ? MEMBERS.filter((member) => accounts.get(member.name)?.roleLabel === wanted)
      : MEMBERS.filter((member) => member.role === wanted);
  }
  const accounts = permissionMap();
  const excluded = new Set(context.excluding || []);
  return pool
    .filter((member) => !excluded.has(member.name))
    .filter((member) => {
      if (!step.requiredPermission) return true;
      const account = accounts.get(member.name);
      return Boolean(account && account.status === 'active' && account.permissions.has(step.requiredPermission));
    })
    .map((member) => ({ name: member.name, role: member.role }));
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

function validateSteps(flowKey, input) {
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
    const candidateSource = raw?.candidateSource === 'projectOwner' ? 'projectOwner' : 'role';
    const checklist = (Array.isArray(raw?.checklist) ? raw.checklist : [])
      .map((item) => text(item))
      .filter(Boolean)
      .slice(0, 8);
    const trial = raw?.evidence?.trial === 'required' ? 'required' : 'none';
    const attachmentRequired = text(raw?.evidence?.attachmentRequired).slice(0, 40);
    if (candidateSource === 'role' && !MEMBERS.some((member) => member.role === text(raw?.candidateRole || label))) {
      throw bad(`节点「${label}」的评审人角色在成员花名册中不存在，请调整角色名称或选人依据`);
    }
    return {
      key,
      label,
      sequence: index + 1,
      duty: text(raw?.duty).slice(0, 120),
      candidateRole: text(raw?.candidateRole || label),
      candidateSource,
      requiredPermission: text(raw?.requiredPermission),
      skippable: raw?.skippable === true,
      active: raw?.active !== false,
      checklist,
      evidence: { attachmentRequired, trial }
    };
  });
  if (!steps.some((step) => step.active)) throw bad('至少需要保留一个启用中的节点');
  return steps;
}

function bad(message) {
  const error = new Error(message);
  error.status = 400;
  throw error;
}

export function saveFlowSteps(flowKey, input) {
  if (!FLOW_META[flowKey]) throw bad('审批流不存在');
  const previous = flowSteps(flowKey);
  const steps = validateSteps(flowKey, input);
  const inUse = runningInstances(flowKey);
  for (const old of previous) {
    const next = steps.find((step) => step.key === old.key);
    const removed = !next || !next.active;
    if (removed && inUse.get(old.key)) {
      throw Object.assign(
        new Error(`节点「${old.label}」还有 ${inUse.get(old.key)} 个进行中的评审，暂时不能删除或停用`),
        { status: 409 }
      );
    }
  }

  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO systemFlowSteps
      (flowKey, stepKey, label, sequence, duty, candidateRole, candidateSource, requiredPermission,
       skippable, active, checklist, attachmentRequired, trialRequired, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM systemFlowSteps WHERE flowKey = ?').run(flowKey);
    for (const step of steps) {
      insert.run(
        flowKey,
        step.key,
        step.label,
        step.sequence,
        step.duty,
        step.candidateRole,
        step.candidateSource,
        step.requiredPermission,
        step.skippable ? 1 : 0,
        step.active ? 1 : 0,
        JSON.stringify(step.checklist),
        step.evidence.attachmentRequired,
        step.evidence.trial === 'required' ? 1 : 0,
        now,
        now
      );
    }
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
  db.prepare('DELETE FROM systemFlowSteps WHERE flowKey = ?').run(flowKey);
  return { previous, steps: defaultSteps(flowKey) };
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
        step.candidateRole,
        step.candidateSource,
        step.requiredPermission,
        step.skippable,
        step.active,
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
    memberRoles: Array.from(new Set(MEMBERS.map((member) => member.role))),
    permissionOptions: [{ key: '', label: '不限（按花名册角色选人）' }].concat(
      PERMISSION_GROUPS.flatMap((group) =>
        group.permissions.map((permission) => ({ key: permission.key, label: `${group.label} · ${permission.label}` }))
      )
    )
  };
}

const LEGACY_REQUIREMENT_KEYS = ['productOwner', 'scadaLead', 'gm'];

/** 需求评审链切换为「开发工程师 → 测试工程师 → 室主任」，旧节点保留为停用状态以维持历史留痕。 */
export function migrateRequirementReviewChain(dbInstance = db, now = new Date().toISOString()) {
  const rows = dbInstance
    .prepare("SELECT stepKey FROM systemFlowSteps WHERE flowKey = 'requirement'")
    .all();
  if (!rows.length) return false;
  const keys = new Set(rows.map((row) => row.stepKey));
  if (keys.has('developer')) return false;
  if (!LEGACY_REQUIREMENT_KEYS.some((key) => keys.has(key))) return false;

  const insert = dbInstance.prepare(`
    INSERT INTO systemFlowSteps
      (flowKey, stepKey, label, sequence, duty, candidateRole, candidateSource, requiredPermission,
       skippable, active, checklist, attachmentRequired, trialRequired, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  dbInstance.exec('BEGIN');
  try {
    dbInstance
      .prepare("UPDATE systemFlowSteps SET active = 0, updatedAt = ? WHERE flowKey = 'requirement'")
      .run(now);
    for (const step of defaultSteps('requirement')) {
      insert.run(
        'requirement',
        step.key,
        step.label,
        step.sequence,
        step.duty,
        step.candidateRole,
        step.candidateSource,
        step.requiredPermission,
        step.skippable ? 1 : 0,
        step.active ? 1 : 0,
        JSON.stringify(step.checklist),
        step.evidence.attachmentRequired,
        step.evidence.trial === 'required' ? 1 : 0,
        now,
        now
      );
    }
    dbInstance.exec('COMMIT');
  } catch (error) {
    dbInstance.exec('ROLLBACK');
    throw error;
  }
  return true;
}

export function seedFlowSteps(dbInstance = db, now = new Date().toISOString()) {
  const existing = dbInstance.prepare('SELECT COUNT(*) AS count FROM systemFlowSteps').get().count;
  if (existing > 0) return;
  const insert = dbInstance.prepare(`
    INSERT INTO systemFlowSteps
      (flowKey, stepKey, label, sequence, duty, candidateRole, candidateSource, requiredPermission,
       skippable, active, checklist, attachmentRequired, trialRequired, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          step.candidateRole,
          step.candidateSource,
          step.requiredPermission,
          step.skippable ? 1 : 0,
          step.active ? 1 : 0,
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
