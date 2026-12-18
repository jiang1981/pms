import { getIdentity } from './identity';
import type {
  AcceptanceStatus,
  AccountOption,
  ChangeDecision,
  ChangeItemKind,
  ChangeStatus,
  DailyEntryStatus,
  DataScope,
  IssueCloseReason,
  IssueEvidenceKind,
  IssueStatus,
  IssueType,
  MeasureMethod,
  Member,
  NotifyChannel,
  PermissionGroup,
  Priority,
  ProjectDocumentKind,
  ProjectStatus,
  ProjectSubState,
  RequirementStatus,
  ReviewEvidence,
  ReviewFlowStatus,
  ReviewNodeDecision,
  ReviewTrial,
  SoftwareStatus,
  SoftwareVersionStatus,
  TaskStatus,
  Tone
} from './types';

/** 全局可见权限由内置角色承载，不在角色设置与用户附加权限的可勾选清单中展示 */
export const HIDDEN_PERMISSION_KEYS = new Set(['project:viewAll']);

/** 角色设置与用户附加权限共用的可见权限目录：过滤口径只在这里定义一次 */
export function visiblePermissionGroups(groups: PermissionGroup[]): PermissionGroup[] {
  return groups.map((group) => ({
    ...group,
    permissions: group.permissions.filter(
      (permission) => !HIDDEN_PERMISSION_KEYS.has(permission.key)
    )
  }));
}

/** 统计数据按同一份可见目录计算，避免出现「显示项比计数少」 */
export function visiblePermissionCount(keys: string[], groups: PermissionGroup[]): number {
  const visible = new Set(
    groups.flatMap((group) => group.permissions.map((permission) => permission.key))
  );
  return keys.filter((key) => visible.has(key)).length;
}

/** 角色数据范围档位：一个角色一个档位，不支持用户级覆盖 */
export const DATA_SCOPE_OPTIONS: {
  key: DataScope;
  label: string;
  description: string;
  impact: string;
}[] = [
  {
    key: 'all',
    label: '全部',
    description: '所有项目及其下属的需求、任务、Issue、变更与日报。',
    impact: '可见全公司业务数据'
  },
  {
    key: 'department',
    label: '本部门',
    description: '本部门项目，以及我负责、我承担任务、我参与需求/变更/Issue 的项目。',
    impact: '部门负责人默认口径，不含其他部门'
  },
  {
    key: 'owned',
    label: '我负责的',
    description: '我负责的项目、我承担任务的项目，以及我参与需求所转出的项目。',
    impact: '覆盖负责与参与范围'
  },
  {
    key: 'involved',
    label: '我参与的（默认）',
    description: '我承担任务、参与需求、提交或被指派 Issue、参与变更的项目。',
    impact: '普通成员默认口径'
  },
  {
    key: 'self',
    label: '仅本人相关',
    description: '我负责或承担任务的项目；需求只看我提交的，Issue 只看我登记的，日报只看本人。',
    impact: '最窄的个人范围'
  }
];

export function dataScopeLabel(scope: DataScope): string {
  return DATA_SCOPE_OPTIONS.find((option) => option.key === scope)?.label || '未知范围';
}

export function isDataScope(value: string): value is DataScope {
  return DATA_SCOPE_OPTIONS.some((option) => option.key === value);
}

/** 演示种子仅用于首屏兜底；登录后由 /api/members 覆盖为服务端真实成员目录（F3） */
const SEED_MEMBERS: Member[] = [
  { name: '陈晨', color: '#2f6b5f', employeeId: 'chenchen' },
  { name: '林一', color: '#5268b0', employeeId: 'linyi' },
  { name: '周扬', color: '#a06a21', employeeId: 'zhouyang' },
  { name: '沈悦', color: '#a45572', employeeId: 'shenyue' },
  { name: '顾行', color: '#39748d', employeeId: 'guxing' },
  { name: '苏禾', color: '#70624d', employeeId: 'suhe' },
  { name: '岑野', color: '#456f91', employeeId: 'cenye' },
  { name: '罗川', color: '#2f5f8f', employeeId: 'luochuan' },
  { name: '谭静', color: '#8d5a86', employeeId: 'tanjing' },
  { name: '吴畏', color: '#5c7a4f', employeeId: 'wuwei' },
  { name: '邹楠', color: '#9c6b3f', employeeId: 'zounan' },
  { name: '邵宁', color: '#42536b', employeeId: 'shaoning' }
];

const MEMBER_COLOR_BY_NAME = new Map(SEED_MEMBERS.map((member) => [member.name, member.color]));
const FALLBACK_COLORS = ['#2f6b5f', '#5268b0', '#a06a21', '#a45572', '#39748d', '#70624d', '#456f91'];

/** 原地替换，保持各处 `import { MEMBERS }` 的引用仍然有效 */
export const MEMBERS: Member[] = [...SEED_MEMBERS];

export function setMemberDirectory(
  rows: { name: string; employeeId?: string | null; departmentId?: number | null; departmentName?: string | null }[]
): void {
  if (!Array.isArray(rows) || !rows.length) return;
  const next = rows.map((row, index) => ({
    name: row.name,
    employeeId: row.employeeId || '',
    departmentId: row.departmentId ?? null,
    departmentName: row.departmentName ?? null,
    color: MEMBER_COLOR_BY_NAME.get(row.name) || FALLBACK_COLORS[index % FALLBACK_COLORS.length]
  }));
  MEMBERS.splice(0, MEMBERS.length, ...next);
}

/** 按姓名取账号（姓名拼音全拼）；历史/外部人员不在花名册时返回空字符串 */
export function employeeIdOf(name: string): string {
  return MEMBERS.find((member) => member.name === name)?.employeeId ?? '';
}

/** 当前登录用户：姓名取会话身份，头像色与工号从成员目录动态取（匿名态不冒充任何人） */
export const CURRENT_USER: Member = {
  get name() {
    return getIdentity() || '';
  },
  get color() {
    return MEMBERS.find((member) => member.name === getIdentity())?.color || '#56665e';
  },
  get employeeId() {
    return employeeIdOf(getIdentity());
  }
};

export const CATEGORIES = ['业务需求', '产品优化', '技术需求'];
export const SOURCES = ['客户反馈', '内部提出', '市场调研', '运营反馈'];
export const PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3'];

export const PRIORITY_META: Record<Priority, { label: string; tone: Tone }> = {
  P0: { label: 'P0', tone: 'danger' },
  P1: { label: 'P1', tone: 'warning' },
  P2: { label: 'P2', tone: 'info' },
  P3: { label: 'P3', tone: 'neutral' }
};

export const REQUIREMENT_STATUS_META: Record<
  RequirementStatus,
  { label: string; tone: Tone }
> = {
  draft: { label: '草稿', tone: 'neutral' },
  reviewing: { label: '评审中', tone: 'info' },
  approved: { label: '待立项', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  converted: { label: '已转项目', tone: 'info' },
  completed: { label: '已完成', tone: 'success' },
  withdrawn: { label: '已撤回', tone: 'neutral' }
};

export const PROJECT_STATUS_META: Record<ProjectStatus, { label: string; tone: Tone }> = {
  planning: { label: '规划中', tone: 'neutral' },
  in_progress: { label: '进行中', tone: 'info' },
  on_hold: { label: '已暂停', tone: 'warning' },
  aborted: { label: '已中止', tone: 'danger' },
  completed: { label: '已完成', tone: 'success' }
};

export const PROJECT_SUB_STATE_META: Record<ProjectSubState, { label: string; tone: Tone }> = {
  startup_confirming: { label: '启动确认中', tone: 'warning' },
  change_reviewing: { label: '变更审批中', tone: 'warning' },
  running: { label: '进行中', tone: 'neutral' }
};

export const TASK_STATUS_META: Record<TaskStatus, { label: string; tone: Tone }> = {
  todo: { label: '待开始', tone: 'neutral' },
  in_progress: { label: '进行中', tone: 'info' },
  done: { label: '已完成', tone: 'success' }
};

export const ISSUE_TYPE_META: Record<IssueType, { label: string; description: string }> = {
  risk: { label: '风险', description: '可能影响交付目标的不确定因素' },
  bug: { label: '缺陷', description: '功能、数据或体验与预期不符' },
  blocker: { label: '阻塞', description: '当前工作无法继续推进' },
  dependency: { label: '外部依赖', description: '依赖外部团队或第三方能力' }
};

export const ISSUE_STATUS_META: Record<IssueStatus, { label: string; tone: Tone }> = {
  open: { label: '待处理', tone: 'warning' },
  in_progress: { label: '处理中', tone: 'info' },
  resolved: { label: '已解决', tone: 'success' },
  verified: { label: '已验证', tone: 'success' },
  closed: { label: '已关闭', tone: 'neutral' },
  reopened: { label: '已重开', tone: 'warning' }
};

/** P1.5 关闭原因与证据类型（与服务端 CLOSE_REASONS / EVIDENCE_KINDS 同源） */
export const ISSUE_CLOSE_REASONS: { value: IssueCloseReason; label: string }[] = [
  { value: 'fixed', label: '已修复' },
  { value: 'duplicate', label: '重复问题' },
  { value: 'wontfix', label: '不修复' },
  { value: 'invalid', label: '无效问题' }
];

export const ISSUE_EVIDENCE_KINDS: { value: IssueEvidenceKind; label: string }[] = [
  { value: 'screenshot', label: '截图' },
  { value: 'log', label: '日志' },
  { value: 'report', label: '报告' },
  { value: 'other', label: '其他' }
];

export const ISSUE_SLA_META: Record<string, { label: string; tone: Tone }> = {
  ok: { label: 'SLA 正常', tone: 'success' },
  at_risk: { label: '接近超时', tone: 'warning' },
  breached: { label: 'SLA 已逾期', tone: 'danger' },
  paused: { label: 'SLA 暂停', tone: 'neutral' },
  not_applicable: { label: 'SLA 未启用', tone: 'neutral' }
};

export const SOFTWARE_STATUS_META: Record<SoftwareStatus, { label: string; tone: Tone }> = {
  pending: { label: '待生效', tone: 'warning' },
  trial: { label: '试运行', tone: 'info' },
  published: { label: '已生效', tone: 'success' },
  retired: { label: '已停用', tone: 'neutral' }
};

export const SOFTWARE_VERSION_STATUS_META: Record<
  SoftwareVersionStatus,
  { label: string; tone: Tone }
> = {
  pending: { label: '待发起评审', tone: 'neutral' },
  reviewing: { label: '评审中', tone: 'warning' },
  approved: { label: '评审通过', tone: 'info' },
  rejected: { label: '评审驳回', tone: 'danger' },
  released: { label: '已发布', tone: 'success' }
};

export const REVIEW_NODE_META: Record<
  ReviewNodeDecision,
  { label: string; tone: Tone }
> = {
  pending: { label: '待评审', tone: 'neutral' },
  approved: { label: '已通过', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  skipped: { label: '已跳过', tone: 'neutral' },
  // 发起需求变更后原评审链上未结论的节点
  aborted: { label: '已中止', tone: 'neutral' },
  // 通知节点到达即自动完成，不产生审批结论
  notified: { label: '已通知', tone: 'info' }
};

export const REVIEW_FLOW_STATUS_META: Record<
  ReviewFlowStatus,
  { label: string; tone: Tone }
> = {
  reviewing: { label: '评审中', tone: 'warning' },
  approved: { label: '评审通过', tone: 'success' },
  rejected: { label: '评审驳回', tone: 'danger' }
};

/** 通知通道注册表，需与 server/notification-service.js 的 NOTIFY_CHANNELS 保持一致 */
export const NOTIFY_CHANNELS: NotifyChannel[] = [
  { key: 'inbox', label: '站内通知', ready: true },
  { key: 'email', label: '邮件通知', ready: false },
  { key: 'xinhong', label: '信鸿通知', ready: false }
];

export const TRIAL_FIELD_LABELS: { key: keyof ReviewTrial; label: string }[] = [
  { key: 'time', label: '试流时间' },
  { key: 'machine', label: '试流机型' },
  { key: 'quantity', label: '试流数量' },
  { key: 'line', label: '试流线体' },
  { key: 'factory', label: '试流工厂' }
];

export function reviewEvidenceText(evidence: ReviewEvidence): string {
  const parts: string[] = [];
  if (evidence.attachmentRequired) parts.push(`通过需上传${evidence.attachmentRequired}`);
  if (evidence.trial === 'required') parts.push('通过需提交试流结论');
  return parts.join(' · ');
}

export const CHANGE_STATUS_META: Record<ChangeStatus, { label: string; tone: Tone }> = {
  reviewing: { label: '审批中', tone: 'warning' },
  approved: { label: '已审批', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  withdrawn: { label: '已撤回', tone: 'neutral' }
};

export const CHANGE_DECISION_META: Record<ChangeDecision, { label: string; tone: Tone }> = {
  pending: { label: '待审批', tone: 'neutral' },
  approved: { label: '已通过', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  // 通知节点到达即自动完成，不阻塞审批
  notified: { label: '已通知', tone: 'info' }
};

export const CHANGE_ITEM_TYPE_META: Record<ChangeItemKind, { label: string; hint: string }> = {
  project_period: { label: '项目周期调整', hint: '顺延或提前项目的开始/完成日期' },
  project_status: { label: '变更项目状态', hint: '暂停、恢复、中止或结项，审批通过后自动生效' },
  project_owner: { label: '责任人变更', hint: '更换项目负责人，审批通过后才正式切换，变更理由使用上方「变更原因」' },
  task_add: { label: '新增任务', hint: '在任务分解中补充一级或二级任务' },
  task_update: { label: '修改任务', hint: '调整任务的责任人、工期或日期' },
  task_delete: { label: '删除任务', hint: '从任务分解中移除尚未展开的任务' }
};

export const CHANGE_ITEM_TYPES: ChangeItemKind[] = [
  'project_period',
  'project_status',
  'project_owner',
  'task_add',
  'task_update',
  'task_delete'
];

/** 项目文档卡片里手动登记的类型；需求文档由系统自动汇总，不在这里选择 */
export const PROJECT_DOC_KINDS: Record<Exclude<ProjectDocumentKind, 'requirement'>, string> = {
  design: '设计方案',
  review: '评审记录',
  deliverable: '交付输出',
  other: '其他文档'
};

export const ISSUE_TYPES: IssueType[] = ['risk', 'bug', 'blocker', 'dependency'];
export const ISSUE_STATUSES: IssueStatus[] = ['open', 'in_progress', 'resolved', 'closed'];
export const SOFTWARE_STATUSES: SoftwareStatus[] = ['pending', 'trial', 'published', 'retired'];
export const SOFTWARE_RELEASE_STATUSES: SoftwareStatus[] = ['trial', 'published'];
export const SOFTWARE_CATEGORIES = ['SCADA', 'HMI', 'PLC 编程', '组态软件', 'DCS', '工业数据'];
export const LICENSE_TYPES = ['永久授权', '订阅授权', '试用授权', '开源授权'];

export function getMember(name?: string | null): Member {
  return (
    MEMBERS.find((member) => member.name === name) || {
      name: name || '未分配',
      color: '#7c857f'
    }
  );
}

const accountRoles = new Map<string, { name: string; roleLabel: string }>();

/** 会话加载后写入成员角色标签，只用于展示，不代表登录身份 */
export function setAccountRoles(accounts: { name: string; roleLabel: string }[]) {
  accountRoles.clear();
  accounts.forEach((account) => accountRoles.set(account.name, account));
}

export function roleOf(name?: string | null): string {
  if (!name) return '';
  return accountRoles.get(name)?.roleLabel || '';
}

export function memberOptions() {
  return MEMBERS;
}

/** 任务责任人列表：兼容只有单个 assignee 的历史数据。 */
export function assigneeNames(
  task?: { assignee?: string | null; assignees?: string[] | null } | null
): string[] {
  const list = (task?.assignees || []).filter((name): name is string => Boolean(name));
  const primary = task?.assignee;
  if (primary && !list.includes(primary)) return [primary, ...list];
  return list;
}

export function assigneeSummary(task?: { assignee?: string | null; assignees?: string[] | null } | null): string {
  const names = assigneeNames(task);
  if (!names.length) return '未分配';
  return names.length === 1 ? names[0] : `${names[0]} 等 ${names.length} 人`;
}

/** 计量方式：进度只由系统按这些口径计算，不再人工填百分比 */
export const MEASURE_METHOD_OPTIONS: {
  key: MeasureMethod;
  label: string;
  hint: string;
}[] = [
  { key: 'remaining', label: '剩余工时法', hint: '按已发生工时 ÷（已发生 + 剩余）计算，最常用' },
  { key: 'checklist', label: '检查项法', hint: '按检查项权重勾选进度计算，适合有明确 DoD 的任务' },
  { key: 'count', label: '数量法', hint: '按完成数量 ÷ 计划总量计算，适合批量交付' },
  { key: 'zero100', label: '零一百法', hint: '验收通过前保持 0，适合里程碑或阶段交付' },
  { key: 'fifty50', label: '五十五十法', hint: '开工即 50，验收通过 100，适合短周期任务' }
];

export function measureMethodLabel(method?: MeasureMethod | null): string {
  return MEASURE_METHOD_OPTIONS.find((item) => item.key === method)?.label || '剩余工时法';
}

export const ENTRY_STATUS_OPTIONS: { key: DailyEntryStatus; label: string; tone: Tone }[] = [
  { key: 'in_progress', label: '进行中', tone: 'info' },
  { key: 'blocked', label: '阻塞', tone: 'danger' },
  { key: 'apply_complete', label: '申请完成', tone: 'success' }
];

export function entryStatusMeta(status?: DailyEntryStatus | null) {
  return ENTRY_STATUS_OPTIONS.find((item) => item.key === status) || ENTRY_STATUS_OPTIONS[0];
}

export const ACCEPTANCE_STATUS_META: Record<AcceptanceStatus, { label: string; tone: Tone }> = {
  none: { label: '无需验收', tone: 'neutral' },
  pending: { label: '待验收', tone: 'warning' },
  approved: { label: '已验收', tone: 'success' },
  returned: { label: '已退回', tone: 'danger' }
};

export const DELIVERABLE_TYPES = [
  '文档',
  '代码/版本',
  '图纸',
  '测试报告',
  '现场交付',
  '其他'
];
