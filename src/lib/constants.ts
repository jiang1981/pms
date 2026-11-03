import type {
  AccountOption,
  ChangeDecision,
  ChangeItemKind,
  ChangeStatus,
  IssueStatus,
  IssueType,
  Member,
  NotifyChannel,
  Priority,
  ProjectDocumentKind,
  ProjectStatus,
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

// 花名册只保留姓名与头像色，人员身份一律取自系统角色
export const MEMBERS: Member[] = [
  { name: '陈晨', color: '#2f6b5f' },
  { name: '林一', color: '#5268b0' },
  { name: '周扬', color: '#a06a21' },
  { name: '沈悦', color: '#a45572' },
  { name: '顾行', color: '#39748d' },
  { name: '苏禾', color: '#70624d' },
  { name: '岑野', color: '#4a7fa6' },
  { name: '罗川', color: '#2f5f8f' },
  { name: '谭静', color: '#8d5a86' },
  { name: '吴畏', color: '#5c7a4f' },
  { name: '邹楠', color: '#9c6b3f' },
  { name: '邵宁', color: '#42536b' }
];

export const CURRENT_USER = MEMBERS[0];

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
  changing: { label: '变更评审中', tone: 'warning' },
  approved: { label: '已通过', tone: 'success' },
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
  closed: { label: '已关闭', tone: 'neutral' }
};

export const SOFTWARE_STATUS_META: Record<SoftwareStatus, { label: string; tone: Tone }> = {
  pending: { label: '待发布', tone: 'warning' },
  trial: { label: '试运行', tone: 'info' },
  published: { label: '已发布', tone: 'success' },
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
  aborted: { label: '已中止', tone: 'neutral' }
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
  rejected: { label: '已驳回', tone: 'danger' }
};

export const CHANGE_ITEM_TYPE_META: Record<ChangeItemKind, { label: string; hint: string }> = {
  project_period: { label: '项目周期调整', hint: '顺延或提前项目的开始/完成日期' },
  project_status: { label: '变更项目状态', hint: '暂停、恢复、中止或结项，审批通过后自动生效' },
  task_add: { label: '新增任务', hint: '在任务分解中补充一级或二级任务' },
  task_update: { label: '修改任务', hint: '调整任务的责任人、工期或日期' },
  task_delete: { label: '删除任务', hint: '从任务分解中移除尚未展开的任务' }
};

export const CHANGE_ITEM_TYPES: ChangeItemKind[] = [
  'project_period',
  'project_status',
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

const accountRoles = new Map<string, AccountOption>();

/** 会话加载后写入，人员身份一律取自系统角色 */
export function setAccountRoles(accounts: AccountOption[]) {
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
