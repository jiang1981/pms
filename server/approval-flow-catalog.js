/**
 * P1 审批流目录（契约 approval-engine §2.1 / §10.1）。
 * P2a 新增 projectClose（结项 / 中止 / 重启），共七个 flowKey。
 * 这里只放不依赖数据库的定义常量，实例/节点运行态由 approval-service 负责。
 */

export const FLOW_CATALOG = {
  requirementReview: {
    flowKey: 'requirementReview',
    label: '需求评审流程',
    description: '需求进入评审队列后需要依次确认的节点，全部通过后需求才能转项目。',
    bizType: 'requirement',
    enabled: 1,
    allowSelfApprove: 0,
    allowSkip: 1,
    legacyAlias: 'requirement'
  },
  projectChange: {
    flowKey: 'projectChange',
    label: '项目变更评审流程',
    description: '项目锁定后调整周期或任务分解需要经过的审批节点。',
    bizType: 'projectChange',
    enabled: 1,
    allowSelfApprove: 0,
    allowSkip: 0,
    legacyAlias: 'projectChange'
  },
  softwareRelease: {
    flowKey: 'softwareRelease',
    label: '工控软件发布流程',
    description: '版本发布评审的顺序节点，可配置确认清单、附件与试流结论要求。',
    bizType: 'softwareVersion',
    enabled: 1,
    allowSelfApprove: 1,
    allowSkip: 1,
    legacyAlias: 'softwareRelease'
  },
  taskAcceptance: {
    flowKey: 'taskAcceptance',
    label: '任务验收流程',
    description: '任务完成申请由项目负责人确认，单节点可扩展为顺序节点。',
    bizType: 'taskAcceptance',
    enabled: 1,
    allowSelfApprove: 1,
    allowSkip: 0,
    defaults: [
      {
        stepKey: 'acceptance',
        label: '完成验收',
        nodeType: 'approval',
        candidateSource: 'projectOwner',
        requiredPermission: 'project:task',
        approvalMode: 'any',
        skippable: false,
        checklist: [],
        evidence: { attachmentRequired: '', trial: 'none' },
        timeoutHours: 48,
        remindIntervalHours: 24,
        maxRemind: 3
      }
    ]
  },
  projectInitiation: {
    flowKey: 'projectInitiation',
    label: '立项审批流程',
    description: '需求转项目后的立项审批，默认未启用，由系统配置决定是否强制。',
    bizType: 'project',
    enabled: 0,
    allowSelfApprove: 0,
    allowSkip: 0,
    defaults: [
      {
        stepKey: 'departmentManager',
        label: '部门负责人立项审批',
        nodeType: 'approval',
        candidateSource: 'departmentManager',
        requiredPermission: 'project:create',
        approvalMode: 'any',
        skippable: false,
        checklist: ['立项目标与部门目标一致', '资源投入与交付节奏已确认'],
        evidence: { attachmentRequired: '', trial: 'none' },
        timeoutHours: 72,
        remindIntervalHours: 24,
        maxRemind: 3
      }
    ]
  },
  projectClose: {
    flowKey: 'projectClose',
    label: '项目结项审批流程',
    description: '结项 / 中止 / 重启共用的审批链：知会项目负责人 → 部门负责人确认 → 项目管理确认。',
    bizType: 'projectClose',
    enabled: 1,
    allowSelfApprove: 0,
    allowSkip: 0,
    defaults: [
      {
        stepKey: 'owner_submit',
        label: '知会项目负责人',
        nodeType: 'notify',
        candidateSource: 'projectOwner',
        requiredPermission: '',
        approvalMode: 'any',
        skippable: false,
        checklist: [],
        evidence: { attachmentRequired: '', trial: 'none' },
        timeoutHours: 0,
        remindIntervalHours: 24,
        maxRemind: 0
      },
      {
        stepKey: 'dept_review',
        label: '部门负责人确认',
        nodeType: 'approval',
        candidateSource: 'departmentManager',
        requiredPermission: '',
        approvalMode: 'any',
        skippable: false,
        checklist: ['结项/中止结论与项目实际状态一致'],
        evidence: { attachmentRequired: '', trial: 'none' },
        timeoutHours: 48,
        remindIntervalHours: 24,
        maxRemind: 3
      },
      {
        stepKey: 'pm_review',
        label: '项目管理确认',
        nodeType: 'approval',
        candidateSource: 'permission',
        candidatePermissions: ['project:settings'],
        requiredPermission: 'project:settings',
        approvalMode: 'any',
        skippable: false,
        checklist: ['任务、验收、Issue 已确认处理口径'],
        evidence: { attachmentRequired: '', trial: 'none' },
        timeoutHours: 48,
        remindIntervalHours: 24,
        maxRemind: 3
      }
    ]
  },
  upgradePublish: {
    flowKey: 'upgradePublish',
    label: '上位机发布审批',
    description: '上位机升级包发布前的审批：知会发布负责人 → 质量评审 → 发布经理确认；P5 启用。',
    bizType: 'upgradeRelease',
    enabled: 0,
    allowSelfApprove: 0,
    allowSkip: 0,
    defaults: [
      {
        stepKey: 'release_owner',
        label: '知会发布负责人',
        nodeType: 'notify',
        candidateSource: 'permission',
        candidatePermissions: ['software:release', 'upgrade:release'],
        requiredPermission: '',
        approvalMode: 'any',
        skippable: false,
        checklist: [],
        evidence: { attachmentRequired: '', trial: 'none' },
        timeoutHours: 24,
        remindIntervalHours: 24,
        maxRemind: 0
      },
      {
        stepKey: 'qa_review',
        label: '质量评审',
        nodeType: 'approval',
        candidateSource: 'permission',
        candidatePermissions: ['software:review'],
        requiredPermission: 'software:review',
        approvalMode: 'any',
        skippable: false,
        checklist: ['制品校验与签名有效', '回滚方案已确认'],
        evidence: { attachmentRequired: '', trial: 'none' },
        timeoutHours: 48,
        remindIntervalHours: 24,
        maxRemind: 3
      },
      {
        stepKey: 'release_manager',
        label: '发布经理确认',
        nodeType: 'approval',
        candidateSource: 'permission',
        candidatePermissions: ['software:release', 'upgrade:release'],
        requiredPermission: 'software:release',
        approvalMode: 'any',
        skippable: false,
        checklist: ['灰度范围与上限已确认', '项目门禁结论可接受'],
        evidence: { attachmentRequired: '', trial: 'none' },
        timeoutHours: 48,
        remindIntervalHours: 24,
        maxRemind: 3
      }
    ]
  }
};

export const FLOW_KEYS = Object.keys(FLOW_CATALOG);

/** 旧 flowKey（systemFlowSteps）→ 新 flowKey */
export const LEGACY_FLOW_ALIAS = {
  requirement: 'requirementReview',
  projectChange: 'projectChange',
  softwareRelease: 'softwareRelease'
};

export const BIZ_FLOW = {
  requirement: 'requirementReview',
  requirementChange: 'requirementReview',
  project: 'projectInitiation',
  projectChange: 'projectChange',
  taskAcceptance: 'taskAcceptance',
  softwareVersion: 'softwareRelease',
  upgradeRelease: 'upgradePublish'
};

export const CANDIDATE_SOURCES = [
  'role',
  'permission',
  'projectMember',
  'departmentManager',
  'projectOwner',
  'initiator',
  'specified'
];

export function emptyStep(overrides = {}) {
  return {
    stepKey: '',
    label: '',
    nodeType: 'approval',
    candidateSource: 'specified',
    candidateRoleKeys: [],
    candidatePermissions: [],
    candidateProjectRoles: [],
    defaultReviewers: [],
    requiredPermission: '',
    approvalMode: 'any',
    skippable: false,
    checklist: [],
    evidence: { attachmentRequired: '', trial: 'none' },
    timeoutHours: 48,
    remindIntervalHours: 24,
    maxRemind: 3,
    active: true,
    ...overrides
  };
}
