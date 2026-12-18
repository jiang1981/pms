export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';
export type Priority = 'P0' | 'P1' | 'P2' | 'P3';
export type RequirementStatus =
  | 'draft'
  | 'reviewing'
  // 变更评审并入「评审中」档，语义区分靠 activeChange / pendingChangeCode 字段
  | 'approved'
  | 'rejected'
  | 'converted'
  | 'completed'
  | 'withdrawn';
export type ProjectStatus = 'planning' | 'in_progress' | 'on_hold' | 'aborted' | 'completed';
/** 服务端派生的进行中 / 暂停子状态，不新增数据库状态值 */
export type ProjectSubState = 'startup_confirming' | 'change_reviewing' | 'running';
export type TaskStatus = 'todo' | 'in_progress' | 'done';
export type IssueType = 'risk' | 'bug' | 'blocker' | 'dependency';
export type IssueStatus = 'open' | 'in_progress' | 'resolved' | 'verified' | 'closed' | 'reopened';
export type IssueSlaStatus = 'ok' | 'at_risk' | 'breached' | 'paused' | 'not_applicable';
export type IssueCloseReason = 'fixed' | 'duplicate' | 'wontfix' | 'invalid';
export type IssueEvidenceKind = 'screenshot' | 'log' | 'report' | 'other';
export type IssueAction = 'start' | 'resolve' | 'verify' | 'close' | 'reopen';
export type SoftwareStatus = 'pending' | 'trial' | 'published' | 'retired';
export type SoftwareVersionStatus =
  | 'pending'
  | 'reviewing'
  | 'approved'
  | 'rejected'
  | 'released';
export type ReviewNodeDecision = 'pending' | 'approved' | 'rejected' | 'skipped' | 'aborted' | 'notified';
/** 节点类型：approval=需审批决策；notify=只发通知，到达即自动完成 */
export type FlowNodeType = 'approval' | 'notify';
export type ReviewFlowStatus = 'reviewing' | 'approved' | 'rejected';

export interface Member {
  name: string;
  color: string;
  /** 账号（姓名拼音全拼），与 systemUsers.employeeId 对应 */
  employeeId?: string;
  /** P0b：主部门，用于创建项目时按部门收敛负责人候选 */
  departmentId?: number | null;
  departmentName?: string | null;
}

/** `/api/members` 返回的成员目录行（R-S7：单一类型来源） */
export interface MemberDirectoryRow {
  id: number;
  name: string;
  employeeId?: string | null;
  email?: string | null;
  departmentId?: number | null;
  departmentName?: string | null;
  roleKey?: string;
  roleLabel?: string;
}

export interface Health {
  key: string;
  label: string;
  tone: Tone;
}

export interface Requirement {
  id: number;
  code: string;
  title: string;
  description: string;
  category: string;
  priority: Priority;
  source: string;
  proposer: string;
  businessValue: string;
  acceptanceCriteria: string;
  /** 需求提出时填写的期望完成时间（YYYY-MM-DD），存量数据可能为空 */
  expectedDate?: string;
  docName?: string | null;
  docStored?: string | null;
  docSize?: number | null;
  docUrl?: string;
  status: RequirementStatus;
  /** 展示状态：有进行中变更时派生为 'reviewing'，页头徽章与列表分类按它显示 */
  displayStatus?: RequirementStatus;
  /** 进行中的需求变更编号 */
  pendingChangeCode?: string | null;
  reviewer: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  projectId: number | null;
  projectCode?: string | null;
  projectName?: string | null;
  projectStatus?: ProjectStatus | null;
  /** 关联项目的负责人，需求详情的资源链接行在辅助信息里展示 */
  projectOwner?: string | null;
  /** 转项目时目标项目的创建时间，用于需求历程的「转项目」节点排序 */
  projectCreatedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  proposerMember?: Member;
  reviewerMember?: Member | null;
  /** 服务端判定：评审通过 + 当前账号有创建项目权限且在这条需求的审批链上提交过结论 */
  canConvert?: boolean;
  /** 服务端判定：当前账号是提出人、有录入需求权限、需求已提交评审且未交付完成、关联项目没有终结、且没有进行中的变更 */
  canChange?: boolean;
  /** 与 canChange 同时由服务端给出：不能发起变更时说明原因，用于把「重新录入新需求」告诉提出人 */
  changeBlockReason?: string;
  /** 服务端给出的变更互斥判定：同一需求已有进行中的需求变更时 blocked=true */
  changeGuard?: ChangeGuard | null;
  /** 创建时可选指定参考的工控软件版本 */
  softwareVersionId?: number | null;
  softwareId?: number | null;
  softwareCode?: string | null;
  softwareName?: string | null;
  softwareVersion?: string | null;
}

export type RequirementChangeStatus = 'reviewing' | 'approved' | 'rejected' | 'withdrawn';

export interface RequirementNoteAttachment {
  id: number;
  noteId: number;
  name: string;
  storedName: string;
  size: number;
  mimeType: string;
  url?: string | null;
  createdAt: string;
}

export interface RequirementNoteReply {
  id: number;
  noteId: number;
  content: string;
  mentionedNames: string[];
  author: string;
  authorMember?: Member | null;
  createdAt: string;
}

export interface RequirementNote {
  id: number;
  requirementId: number;
  content: string;
  mentionedNames: string[];
  author: string;
  authorMember?: Member | null;
  attachments: RequirementNoteAttachment[];
  replyCount: number;
  replies: RequirementNoteReply[];
  createdAt: string;
}

/** Issue 备注复用需求备注的附件/回复结构，只是归属字段换成 issueId */
export type IssueNoteAttachment = RequirementNoteAttachment;
export type IssueNoteReply = RequirementNoteReply;

export interface IssueNote {
  id: number;
  issueId: number;
  content: string;
  mentionedNames: string[];
  author: string;
  authorMember?: Member | null;
  attachments: IssueNoteAttachment[];
  replyCount: number;
  replies: IssueNoteReply[];
  createdAt: string;
}

/** Issue 处理记录：谁在什么时候做了什么、前后值 */
export interface IssueEvent {
  id: number;
  issueId: number;
  actor: string;
  action:
    | 'create'
    | 'status'
    | 'resolution'
    | 'owner'
    | 'update'
    | 'verify'
    | 'close'
    | 'reopen'
    | 'verifier'
    | 'evidence'
    | 'sla_remind';
  field: string | null;
  fromValue: string | null;
  toValue: string | null;
  detail: string;
  createdAt: string;
  actorMember?: Member | null;
}

export interface RequirementChangeNode {
  id: number;
  changeId: number;
  roleKey: string;
  roleLabel: string;
  sequence: number;
  nodeType: FlowNodeType;
  reviewers: string[];
  reviewerMembers: Member[];
  decision: ReviewNodeDecision;
  reviewer: string | null;
  note: string;
  checklist: string[];
  roleDuty: string;
  skipped: boolean;
  skipReason: string;
  createdAt: string;
  decidedAt: string | null;
}

/** 一次变更里每个被改动的字段：from/to 为截断展示值，full 给长文本对照 */
export interface RequirementChangeDiffItem {
  key: string;
  label: string;
  from: string;
  to: string;
  full?: { from: string; to: string } | false;
}

/** 需求变更：需求本体状态不变，变更自带审批链，生效后差异才写回需求 */
export interface RequirementChange {
  id: number;
  requirementId: number;
  code: string;
  status: RequirementChangeStatus;
  statusLabel: string;
  applicant: string;
  reason: string;
  summary: string;
  before: Record<string, unknown>;
  patch: Record<string, unknown>;
  diff: RequirementChangeDiffItem[];
  notifiers: string[];
  /** 发起这次变更时被中止的原需求评审节点，变更驳回或撤回后链路恢复到那里 */
  abortedNodes: number[];
  projectId: number | null;
  projectChangeId: number | null;
  projectNotice: string;
  createdAt: string;
  finishedAt: string | null;
  appliedAt: string | null;
  applyNote: string;
  project: { id: number; code: string; name: string } | null;
  projectChange: { id: number; code: string; status: ChangeStatus } | null;
  nodes: RequirementChangeNode[];
}

/** 当前卡在谁手里：等待时长由上一个已结论节点起算 */
export interface RequirementStageReview {
  nodeId: number;
  label: string;
  duty: string;
  sequence: number;
  reviewers: string[];
  reviewerMembers: Member[];
  decidedCount: number;
  nodeCount: number;
  waitingSince: string;
  waitingDays: number;
  /** 评审现场是当前生效的变更链（原需求评审链已中止） */
  isChange?: boolean;
  changeCode?: string;
}

export interface RequirementStageProject {
  id: number;
  code: string;
  name: string;
  owner: string;
  ownerMember: Member;
  status: ProjectStatus;
  statusLabel: string;
  startDate: string;
  endDate: string;
  progress: number;
  taskStats: TaskStats;
  completedAt: string | null;
}

/** 交付阶段关联的上位机版本 */
export interface RequirementStageVersion {
  id: number;
  version: string;
  status: SoftwareVersionStatus;
  releaseDate: string;
  releasedAt: string | null;
  operator: string;
  /** 本次版本的变更说明（Release Note），来自软件版本记录的 notes */
  notes: string;
  softwareId: number;
  softwareName: string;
  softwareCode: string;
  statusMeta: { label: string; tone: Tone };
}

export type RequirementStageKey = 'draft' | 'review' | 'project' | 'delivery';

export interface RequirementStage {
  key: RequirementStageKey;
  label: string;
  index: number;
  statusLabel: string;
  review: RequirementStageReview | null;
  project: RequirementStageProject | null;
  versions: RequirementStageVersion[];
  /** 交付产出物里的项目文档（与项目详情文档列表同源） */
  documents: ProjectDocument[];
}

export interface NotifyChannel {
  key: string;
  label: string;
  ready: boolean;
}

/** 一次投递里每个通道的结果：未接通的通道只回执待接入人数 */
export interface NotifyChannelResult extends NotifyChannel {
  delivered: number;
  queued: number;
}

/** 合并立项时挂在同一条项目下的需求摘要 */
export interface RequirementBrief {
  id: number;
  code: string;
  title: string;
  status: RequirementStatus;
  category: string;
  priority: Priority;
  proposer: string;
  expectedDate: string;
  docName: string | null;
  docStored: string | null;
  docUrl: string;
}

export type MeasureMethod = 'remaining' | 'checklist' | 'count' | 'zero100' | 'fifty50';
export type AcceptanceStatus = 'none' | 'pending' | 'approved' | 'returned';
export type DailyEntryStatus = 'in_progress' | 'blocked' | 'apply_complete';

export interface TaskChecklistItem {
  id: number;
  taskId: number;
  name: string;
  weight: number;
  isDod: boolean;
  checked: boolean;
  checkedAt?: string | null;
  checkedBy?: string | null;
  sortOrder: number;
}

export interface TaskDependency {
  id: number;
  taskId: number;
  dependsOnId: number;
  dependsOnTitle?: string;
  type: string;
}

export interface TaskWorkAssignee {
  id: number;
  taskId: number;
  userName: string;
  role: string;
  acHours: number;
  remainingHours: number | null;
  lastReportDate: string | null;
}

export interface Task {
  id: number;
  projectId: number;
  parentId: number | null;
  title: string;
  description: string;
  assignee: string | null;
  assignees?: string[] | null;
  priority: Priority;
  estimateDays: number;
  startDate: string | null;
  dueDate: string | null;
  progress: number;
  status: TaskStatus;
  blocked: boolean;
  blocker: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  children?: Task[];
  wbs?: string;
  isLeaf?: boolean;
  isOverdue?: boolean;
  totalSubtasks?: number;
  doneSubtasks?: number;
  measureMethod?: MeasureMethod;
  selfProgress?: number;
  confirmedProgress?: number;
  bacHours?: number;
  acHours?: number;
  remainingHours?: number | null;
  baselineBacHours?: number | null;
  baselineStartDate?: string | null;
  baselineDueDate?: string | null;
  totalCount?: number;
  doneCount?: number;
  dod?: string;
  deliverableType?: string;
  deliverableUrl?: string;
  isCritical?: boolean;
  source?: 'plan' | 'ad_hoc';
  acceptanceStatus?: AcceptanceStatus;
  milestoneId?: number | null;
  checklist?: TaskChecklistItem[];
  dependencies?: TaskDependency[];
  workAssignees?: TaskWorkAssignee[];
}

export interface TaskStats {
  total: number;
  done: number;
  inProgress: number;
  todo: number;
  blocked: number;
  overdue: number;
}

export interface Project {
  id: number;
  code: string;
  name: string;
  description: string;
  goal: string;
  requirementId: number | null;
  requirementCode?: string | null;
  requirementTitle?: string | null;
  requirementStatus?: RequirementStatus | null;
  requirementProposer?: string | null;
  /** 主需求提出人填写的期望完成时间（YYYY-MM-DD），存量数据可能为空 */
  requirementExpectedDate?: string | null;
  owner: string;
  status: ProjectStatus;
  /** 服务端派生的子状态；规划中 / 终态为空 */
  subState?: ProjectSubState | null;
  subStateLabel?: string;
  subStateTone?: Tone;
  /** 启动确认与变更审批同时成立时，变更作为附加徽标 */
  changeReviewing?: boolean;
  priority: Priority;
  startDate: string | null;
  endDate: string | null;
  createdAt: string;
  updatedAt: string;
  /** 项目实际完成（交付）时间，未完成时为空 */
  completedAt?: string | null;
  progress: number;
  selfProgress?: number;
  confirmedProgress?: number;
  bacHours?: number;
  acHours?: number;
  remainingHours?: number;
  taskTotal?: number;
  baseline?: {
    lockedAt: string | null;
    finishDate: string | null;
    bacHours: number | null;
  };
  acceptanceSummary?: { pending: number; approved: number; returned: number };
  measureMethods?: Record<MeasureMethod, string>;
  taskStats: TaskStats;
  health: Health;
  daysLeft: number | null;
  expectedProgress: number;
  tasks?: Task[];
  isLocked?: boolean;
  /** 启动确认中仍允许项目负责人调整任务结构；此字段与 isLocked 分开 */
  structureLocked?: boolean;
  lockHint?: string;
  nextStatuses?: ProjectStatus[];
  reviewRequiredStatuses?: ProjectStatus[];
  statusReviewHint?: string;
  myRole?: string | null;
  activeChange?: ActiveChangeBrief | null;
  /** 服务端给出的变更互斥判定：同一项目已有进行中的项目变更时 blocked=true */
  changeGuard?: ChangeGuard | null;
  mergedRequirementIds?: number[];
  mergedCount?: number;
  mergedRequirements?: RequirementBrief[];
  dailyCoverage?: {
    date: string;
    expected: number;
    submitted: number;
    missing: number;
    missingNames: string[];
    late: number;
    pending: boolean;
  } | null;
}

/* ---------------- 项目列表 P1（增量类型，不改动 Project） ---------------- */

export type ProjectListSort =
  | 'attention'
  | 'updatedAt'
  | 'createdAt'
  | 'dueDate'
  | 'progress'
  | 'name'
  | 'owner'
  | 'priority';

export type ProjectMineView = 'owner' | 'involved' | 'approvals' | 'risk';

export interface ProjectListQuery {
  page?: number;
  size?: number;
  view?: 'summary';
  status?: string;
  owner?: string;
  priority?: string;
  health?: string;
  q?: string;
  mine?: ProjectMineView | '1' | '';
  archived?: '0' | '1' | 'all';
  sort?: ProjectListSort;
  order?: 'asc' | 'desc';
  /** P0b：部门筛选；非 all 数据范围只能传本部门 */
  departmentId?: number;
}

export interface ProjectCapabilities {
  edit: boolean;
  changeOwner: boolean;
  changePriority: boolean;
  archive: boolean;
  unarchive: boolean;
}

export interface ProjectHealthSummary {
  score: number | null;
  level: 'green' | 'yellow' | 'red';
  key: string;
  label: string;
  tone: Tone;
  lifecycle: boolean;
  notesMissing: boolean;
  pendingChange: {
    level: string;
    retained: string;
    since: string;
    workdays: number;
    message: string;
  } | null;
}

export interface ProjectPendingAction {
  type: 'change' | 'startup';
  label: string;
  since: string;
  link: string;
}

export interface ProjectActiveChange {
  id: number;
  code: string;
  status: ChangeStatus;
  applicant: string;
  createdAt: string;
  itemCount: number;
  currentNode: { roleLabel: string; waitingDays: number } | null;
}

export interface ProjectListItem {
  id: number;
  code: string;
  name: string;
  description: string;
  goal: string;
  requirementId: number | null;
  owner: string;
  status: ProjectStatus;
  subState: ProjectSubState | null;
  subStateLabel: string;
  subStateTone: Tone;
  changeReviewing: boolean;
  priority: Priority;
  startDate: string | null;
  endDate: string | null;
  progress: number;
  selfProgress: number;
  confirmedProgress: number;
  expectedProgress: number;
  health: ProjectHealthSummary;
  taskStats: TaskStats;
  daysLeft: number | null;
  myRole: string | null;
  mergedCount: number;
  /** P0b：项目归属部门 */
  departmentId: number | null;
  departmentName: string | null;
  activeChange: ProjectActiveChange | null;
  pendingForMe: ProjectPendingAction | null;
  riskReasons: string[];
  dailyCoverage: {
    date: string;
    expected: number;
    submitted: number;
    missing: number;
    missingNames: string[];
    late: number;
    pending: boolean;
  } | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  capabilities: ProjectCapabilities;
  /** P2e：列表/看板项统一携带同一 ProjectSummary */
  summary?: ProjectSummaryView;
}

export interface ProjectListCounts {
  all: number;
  planning: number;
  in_progress: number;
  on_hold: number;
  aborted: number;
  completed: number;
}

export interface ProjectListResponse {
  items: ProjectListItem[];
  projects: ProjectListItem[];
  page: number;
  size: number;
  total: number;
  counts: ProjectListCounts;
  /** P0b：当前会话的数据范围；canViewAll 仅 all 档位为 true */
  dataScope?: DataScope;
  canViewAll: boolean;
  query: ProjectListQuery & { mine?: string; q?: string; status?: string; priority?: string; health?: string };
}

export interface ProjectBoardGroup {
  key: ProjectStatus;
  label: string;
  count: number;
  hasMore: boolean;
  items: ProjectListItem[];
}

export interface ProjectBoardResponse {
  groups: ProjectBoardGroup[];
  totals: ProjectListCounts;
  dataScope?: DataScope;
  canViewAll: boolean;
  query: ProjectListQuery & { groupBy: 'status'; limit: number };
}

export interface ProjectQuickCreateInput {
  name: string;
  owner?: string;
  priority?: Priority;
  description?: string;
  goal?: string;
  template?: 'standard' | 'blank';
  startDate?: string | null;
  endDate?: string | null;
}

export interface ProjectQuickCreateResponse {
  project: ProjectListItem;
  createdTasks: number;
  redirect: string;
}

export interface ProjectBulkItem {
  id: number;
  projectCode: string | null;
  name: string | null;
  changed: boolean;
}

export interface ProjectBulkFailure {
  id: number;
  projectCode: string | null;
  name: string | null;
  errorCode: string;
  message: string;
}

export interface ProjectBulkResponse {
  action: 'set_owner' | 'set_priority' | 'archive' | 'unarchive';
  requested: number;
  changed: number;
  unchanged: number;
  succeeded: ProjectBulkItem[];
  failed: ProjectBulkFailure[];
}

export interface LaunchCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  today: string;
  taskCount: number;
}

export type ProjectStartupStatus = 'pending' | 'confirmed' | 'rejected' | 'cancelled';

export interface ProjectStartupRecord {
  id: number;
  projectId: number;
  taskId: number | null;
  taskTitle: string | null;
  round: number;
  ownerName: string;
  status: ProjectStartupStatus;
  statusMeta: { label: string; tone: Tone };
  comment: string;
  decidedAt: string | null;
  createdAt: string;
  member: { name: string; color: string };
}

export interface ProjectStartupEvent {
  id: number;
  actor: string;
  action: string;
  actionLabel: string;
  actionTone: Tone;
  detail: string;
  createdAt: string;
  member: { name: string; color: string };
}

/** 项目历程按轮次展示启动确认留痕：每轮一组确认记录，records 顶层字段仍是最新一轮 */
export interface ProjectStartupRound {
  round: number;
  records: ProjectStartupRecord[];
}

export interface ProjectStartupState {
  active: boolean;
  round: number;
  total: number;
  confirmed: number;
  pending: number;
  rejected: number;
  cancelled: number;
  pendingNames: string[];
  records: ProjectStartupRecord[];
  rounds: ProjectStartupRound[];
  events: ProjectStartupEvent[];
  /** 本轮发起人（审计留痕），用于「提醒审批人」权限判定 */
  initiator?: string | null;
  waitingSince?: string | null;
  waitingDays?: number;
  myInvite: ProjectStartupRecord | null;
}

export interface AutoCompletedProject {
  projectId: number;
  projectName: string;
  /** 交付后收到「是否发布新版上位机」提醒的人数，0 表示已关联版本 */
  releaseHint?: number;
  project: Project;
}

export interface Checkin {
  id: number;
  taskId: number;
  progress: number;
  previousProgress: number;
  note: string;
  blocker: string;
  author: string;
  createdAt: string;
  authorMember: Member;
  taskTitle?: string;
  taskAssignee?: string | null;
  taskAssignees?: string[] | null;
  projectName?: string;
  projectCode?: string;
  projectId?: number;
}

export interface IssueEvidence {
  id: number;
  issueId: number;
  kind: IssueEvidenceKind;
  kindLabel: string;
  fileName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  note: string;
  uploadedBy: string;
  createdAt: string;
  status: 'active' | 'deleted';
  url: string;
}

export interface IssueSlaView {
  status: IssueSlaStatus;
  label: string;
  calendar: 'workday' | '24x7';
  responseDueAt: string | null;
  resolveDueAt: string | null;
  firstResponseAt: string | null;
  responseRemainingMinutes: number | null;
  resolveRemainingMinutes: number | null;
}

export interface Issue {
  id: number;
  code: string;
  projectId: number | null;
  projectCode?: string | null;
  projectName?: string | null;
  projectStatus?: ProjectStatus | null;
  title: string;
  description: string;
  type: IssueType;
  severity: Priority;
  status: IssueStatus;
  owner: string;
  reporter: string;
  dueDate: string | null;
  resolution: string;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  reporterMember: Member;
  ownerMember: Member;
  typeLabel: string;
  statusMeta: { label: string; tone: Tone };
  isOverdue: boolean;
  daysLeft: number | null;
  requirementId?: number | null;
  taskId?: number | null;
  softwareVersionId?: number | null;
  links?: IssueLinkSummary;
  /** P1.5 闭环字段 */
  verifier: string;
  verifierId: number | null;
  verifierMember?: Member | null;
  verifiedAt: string | null;
  verifiedBy: string;
  closedAt: string | null;
  closedBy: string;
  closeReason: IssueCloseReason | '';
  reopenedAt: string | null;
  reopenedBy: string;
  reopenReason: string;
  reopenCount: number;
  responseDueAt: string | null;
  resolveDueAt: string | null;
  firstResponseAt: string | null;
  slaStatus: IssueSlaStatus;
  slaLabel: string;
  sla: IssueSlaView;
  evidenceCount: number;
  departmentId?: number | null;
}

export interface IssueCounts {
  all: number;
  open: number;
  in_progress: number;
  resolved: number;
  verified: number;
  closed: number;
  reopened: number;
  active: number;
  pendingVerify: number;
  verifiedPendingClose: number;
  critical: number;
  p0p1: number;
  overdue: number;
  breached: number;
  resolvedThisWeek: number;
  verifiedThisWeek: number;
  closedThisWeek: number;
}

export interface TrialField {
  key: 'time' | 'machine' | 'quantity' | 'line' | 'factory';
  label: string;
  hint: string;
}

export interface ReviewEvidence {
  attachmentRequired: string;
  trial: 'none' | 'required' | 'optional';
}

export interface ReviewRoleConfig {
  key: string;
  label: string;
  sequence: number;
  focus: string;
  duty: string;
  defaultReviewers: string[];
  candidateSource: 'member' | 'projectOwner';
  checklist: string[];
  evidence: ReviewEvidence;
  trialFields: TrialField[];
  candidates: { name: string; role: string }[];
}

export interface ReviewConfig {
  roles: ReviewRoleConfig[];
  notifiers: { name: string; role: string }[];
  trialFields: TrialField[];
}

export interface ReviewTrial {
  time: string;
  machine: string;
  quantity: number;
  line: string;
  factory: string;
}

export interface ReviewNode {
  id: number;
  reviewId: number;
  roleKey: string;
  roleLabel: string;
  sequence: number;
  nodeType: FlowNodeType;
  skipped: boolean;
  skipReason: string;
  reviewers: string[];
  reviewerMembers: Member[];
  decision: ReviewNodeDecision;
  reviewer: string | null;
  reviewerMember: Member | null;
  note: string;
  checklist: string[];
  attachmentName: string | null;
  attachmentStored: string | null;
  attachmentSize: number | null;
  trial: ReviewTrial | null;
  createdAt: string;
  decidedAt: string | null;
  roleFocus: string;
  roleChecklist: string[];
  evidence: ReviewEvidence;
}

export interface SoftwareReview {
  id: number;
  softwareId: number;
  versionId: number;
  status: ReviewFlowStatus;
  initiator: string;
  initiatorMember: Member;
  notifiers: string[];
  notifierMembers: Member[];
  createdAt: string;
  finishedAt: string | null;
  nodes: ReviewNode[];
  activeNode: ReviewNode | null;
  decidedCount: number;
  nodeCount: number;
}

export interface AppNotification {
  id: number;
  kind: string;
  title: string;
  body: string;
  recipient: string;
  recipientMember: Member;
  sender: string;
  senderMember: Member;
  link: string;
  reviewId: number | null;
  changeId?: number | null;
  read: boolean;
  createdAt: string;
  kindMeta: { label: string; tone: Tone };
}

export interface SoftwareVersion {
  id: number;
  softwareId: number;
  version: string;
  releaseDate: string;
  notes: string;
  operator: string;
  status: SoftwareVersionStatus;
  risk: string;
  rollback: string;
  reviewer: string | null;
  reviewNote: string;
  reviewedAt: string | null;
  releasedAt: string | null;
  createdAt: string;
  /** 由项目交付发起的版本会记住归属项目 */
  projectId?: number | null;
  operatorMember: Member;
  reviewerMember: Member | null;
  statusMeta: { label: string; tone: Tone };
  reviews?: SoftwareReview[];
  review?: SoftwareReview | null;
  activeNode?: ReviewNode | null;
  /** P5a：版本制品摘要（artifactCount/signedCount/sizeBytes/artifactMissing） */
  artifacts?: {
    artifactCount: number;
    signedCount: number;
    sizeBytes: number;
    artifactMissing: boolean;
  } | null;
  /** P5a：版本发布摘要；PMS_P5_RELEASE 关闭时为 null */
  releases?: {
    releaseCount: number;
    releaseCounts: Record<string, number>;
    latestRelease: {
      id: number;
      code: string;
      status: string;
      statusLabel: string;
      rolloutPercent: number;
      channel: string;
    } | null;
  } | null;
}

export interface ControlSoftware {
  id: number;
  code: string;
  name: string;
  category: string;
  vendor: string;
  currentVersion: string;
  status: SoftwareStatus;
  owner: string;
  location: string;
  licenseType: string;
  licenseExpiry: string | null;
  description: string;
  createdAt: string;
  updatedAt: string;
  ownerMember: Member;
  statusMeta: { label: string; tone: Tone };
  licenseDaysLeft: number | null;
  licenseExpired: boolean;
  licenseExpiring: boolean;
  versionCount: number;
  reviewCount: number;
  versions?: SoftwareVersion[];
}

export interface SoftwareCounts {
  all: number;
  pending: number;
  trial: number;
  published: number;
  retired: number;
  reviewPending: number;
  reviewReviewing: number;
  reviewApproved: number;
  licenseAlerts: number;
  expired: number;
  versions: number;
}

export interface OverviewStats {
  reviewingRequirements: number;
  approvedRequirements: number;
  activeProjects: number;
  totalProjects: number;
  weeklyCompletedTasks: number;
  weeklyCheckins: number;
  riskTasks: number;
  activeIssues: number;
  resolvedIssues: number;
  overdueIssues: number;
  criticalIssues: number;
  licenseAlerts: number;
  pendingVersionReviews: number;
  reviewingVersions: number;
  activeChanges: number;
  unreadNotifications: number;
  approvedVersions: number;
  averageProgress: number;
}

export interface TeamLoad extends Member {
  openTasks: number;
  blockedTasks: number;
}

export interface DailyReportEvidence {
  id?: number;
  itemId?: number;
  type: string;
  url: string;
  meta?: Record<string, unknown>;
  createdAt?: string;
  classification?: EvidenceClassification;
}

export interface DailyReportItem {
  id: number;
  reportId: number;
  projectId: number;
  taskId: number | null;
  progressBefore: number;
  progressAfter: number;
  note: string;
  blocker: string;
  completed: boolean;
  applied: boolean;
  createdAt: string;
  taskTitle?: string;
  hours: number;
  remainingBefore: number | null;
  remainingAfter: number | null;
  remainingIncreaseReason: string;
  checkedItemIds: number[];
  countDelta: number;
  entryStatus: DailyEntryStatus;
  blockReason: string;
  blockParty: string;
  flags: string[];
  reviewResult: string;
  acceptanceId?: number | null;
  evidence?: DailyReportEvidence[];
}

export interface DailyReportNonProject {
  id?: number;
  reportId?: number;
  category: string;
  hours: number;
  note: string;
}

export interface DailyReportPlanItem {
  id?: number;
  reportId?: number;
  taskId: number | null;
  planHours: number;
  note: string;
}

export interface DailyReport {
  id: number;
  reportDate: string;
  author: string;
  status: 'draft' | 'submitted' | 'reviewed' | 'locked';
  summary: string;
  completed: string;
  blockers: string;
  nextPlan: string;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
  totalHours?: number;
  isBackfill?: boolean;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string;
  projectIds: number[];
  items?: DailyReportItem[];
  nonProject?: DailyReportNonProject[];
  planItems?: DailyReportPlanItem[];
  tempTasks?: TempTask[];
  itemCount: number;
  completedCount: number;
  averageProgress: number;
  late: boolean;
  /** P3：提交时冻结的部门快照 */
  department?: NamedRef | null;
  departmentId?: number | null;
  departmentNameSnapshot?: string;
  submittedSnapshot?: Record<string, unknown>;
  lateFlag?: number;
  makeupForPeriod?: string;
  makeup?: DailyMakeupHint | null;
}

export interface TaskAcceptance {
  id: number;
  taskId: number;
  reportId: number | null;
  itemId: number | null;
  applicant: string;
  result: 'pending' | 'approved' | 'returned';
  reason: string;
  reviewer: string | null;
  appliedAt: string;
  reviewedAt: string | null;
  evidence: DailyReportEvidence[];
  taskTitle?: string;
  projectId?: number;
  projectName?: string;
  projectCode?: string;
  applicantMember?: Member;
  /** 验收页补充字段：证据条数、DoD 逐项与等待天数（服务端计算并已按缺失证据 + 等待天数排序） */
  evidenceCount?: number;
  missingEvidence?: boolean;
  checklist?: TaskChecklistItem[];
  dodItems?: TaskChecklistItem[];
  daysWaiting?: number;
  dod?: string;
  deliverableType?: string;
  deliverableUrl?: string;
  bacHours?: number;
  acHours?: number;
  remainingHours?: number | null;
  confirmedProgress?: number;
  isCritical?: number;
  assignee?: string | null;
}

export interface ProjectSnapshot {
  id: number;
  projectId: number;
  snapshotDate: string;
  bacTotal: number;
  selfProgress: number;
  confirmedProgress: number;
  acHours: number;
  remainingHours: number;
  healthKey: string;
  healthLabel: string;
}

export interface ProjectMetrics {
  projectId: number;
  baseline: {
    lockedAt: string | null;
    finishDate: string | null;
    bacHours: number | null;
  };
  metrics: {
    total: number;
    bac: number;
    ac: number;
    remaining: number;
    selfProgress: number;
    confirmedProgress: number;
  };
  tasks: {
    id: number;
    title: string;
    measureMethod: MeasureMethod;
    bacHours: number;
    acHours: number;
    remainingHours: number | null;
    selfProgress: number;
    confirmedProgress: number;
    acceptanceStatus: AcceptanceStatus;
  }[];
}

export interface DailyReportTask {
  id: number;
  projectId: number;
  title: string;
  assignee: string | null;
  assignees?: string[] | null;
  priority: Priority;
  estimateDays: number;
  dueDate: string | null;
  progress: number;
  status: TaskStatus;
  blocked: boolean;
  blocker: string;
  isOverdue: boolean;
  measureMethod?: MeasureMethod;
  bacHours?: number;
  acHours?: number;
  remainingHours?: number | null;
  selfProgress?: number;
  confirmedProgress?: number;
  acceptanceStatus?: AcceptanceStatus;
  totalCount?: number;
  doneCount?: number;
  checklist?: TaskChecklistItem[];
  checkin: {
    id: number;
    progress: number;
    previousProgress: number;
    note: string;
    blocker: string;
    author: string;
    createdAt: string;
  } | null;
}

export interface DailyReportProjectSection {
  projectId: number;
  code: string;
  name: string;
  owner: string;
  status: ProjectStatus;
  progress: number;
  checkedTasks?: number;
  stats: TaskStats;
  tasks: DailyReportTask[];
  items: {
    taskId: number | null;
    projectId: number;
    taskTitle?: string;
    progressBefore: number;
    progressAfter: number;
    note: string;
    blocker: string;
    completed: boolean;
  }[];
  completedTasks: { id: number; title: string; assignee: string | null; assignees?: string[] | null }[];
  ongoingTasks: {
    id: number;
    title: string;
    assignee: string | null;
    assignees?: string[] | null;
    progress: number;
  }[];
  pendingCount: number;
  blockers: { id: number; title: string; note: string }[];
  overdueTasks: string[];
  summary: string;
}

export interface DailyReportDetailSection {
  projectId: number;
  code: string;
  name: string;
  owner: string;
  status: ProjectStatus;
  progress: number;
  stats: TaskStats;
  /** 项目级当日小结；历史日报没有该字段时为空串 */
  summary: string;
  /** 项目级次日计划；历史日报没有该字段时为空串 */
  plan: string;
  items: DailyReportItem[];
}

/** 项目日报页签：某位成员当天针对本项目的日报摘要 */
export interface ProjectDailyReportEntry {
  id: number;
  author: string;
  submittedAt: string | null;
  late: boolean;
  /** 项目级小结，历史日报为空 */
  summary: string;
  /** 项目级次日计划，历史日报为空 */
  plan: string;
  /** 个人跨项目小结，用于历史日报回退展示 */
  globalSummary: string;
  completed: string;
  blockers: string;
  nextPlan: string;
  totalHours: number;
  itemCount: number;
  completedCount: number;
}

/** 项目维度单日日报：应报/缺报/迟报与当天已提交日报 */
export interface ProjectDailyReportDay {
  date: string;
  projectId: number;
  projectName: string;
  projectStatus: ProjectStatus;
  expected: string[];
  missing: string[];
  late: string[];
  pending: boolean;
  reports: ProjectDailyReportEntry[];
  canWrite: boolean;
}

export interface DailyReportDraft {
  reportDate: string;
  summary: string;
  completed: string;
  blockers: string;
  nextPlan: string;
  sections: DailyReportProjectSection[];
}

export interface DailyCoverageEntry {
  reportId: number;
  author: string;
  late: boolean;
}

export interface DailyCoverageDay {
  date: string;
  expected: string[];
  submitted: DailyCoverageEntry[];
  missing: string[];
  late: string[];
  pending: boolean;
  complete: boolean;
}

export interface DailyCoverage {
  projectId: number;
  from: string;
  to: string;
  expected: string[];
  days: DailyCoverageDay[];
  summary: {
    expected: number;
    submittedToday: number;
    missingToday: number;
    lateToday: number;
  };
}

export interface DailyCoverageSummary {
  date: string;
  expected: number;
  submitted: number;
  pending: number;
  missing: number;
  late: number;
  expectedNames: string[];
  missingNames: string[];
  lateNames: string[];
}

export interface ChartSlice {
  key: string;
  value: number;
}

export interface CockpitRequirementBlock {
  total: number;
  byStatus: ChartSlice[];
  reviewing: number;
  approved: number;
  converted: number;
  rejected: number;
  conversionRate: number;
  newThisWeek: number;
  avgReviewDays: number;
  stalled: {
    id: number;
    code: string;
    title: string;
    proposer: string;
    waitingDays: number;
  }[];
}

export interface CockpitProjectBlock {
  total: number;
  byStatus: ChartSlice[];
  running: number;
  planning: number;
  onHold: number;
  completed: number;
  aborted: number;
  open: number;
  completionRate: number;
  averageProgress: number;
  overdueProjects: number;
  pipeline: {
    id: number;
    code: string;
    name: string;
    owner: string;
    status: ProjectStatus;
    progress: number;
    endDate: string | null;
    daysLeft: number | null;
    health: Health;
  }[];
}

export interface CockpitTaskBlock {
  total: number;
  done: number;
  inProgress: number;
  todo: number;
  blocked: number;
  overdue: number;
  unassigned: number;
  completionRate: number;
  overdueRate: number;
  risks: {
    id: number;
    title: string;
    assignee: string | null;
    assignees?: string[] | null;
    progress: number;
    dueDate: string | null;
    overdueDays: number;
    blocker: string;
    projectId: number | null;
    projectCode: string;
    projectName: string;
  }[];
}

export interface CockpitIssueBlock {
  total: number;
  byStatus: ChartSlice[];
  bySeverity: ChartSlice[];
  byType: ChartSlice[];
  active: number;
  overdue: number;
  critical: number;
  resolvedThisWeek: number;
  newThisWeek: number;
  resolveRate: number;
  hotspots: {
    key: string;
    projectName: string;
    active: number;
    overdue: number;
  }[];
}

export type ApprovalKind = 'requirement' | 'reqChange' | 'change' | 'software';

export type ApprovalResult = 'approved' | 'rejected' | 'withdrawn';

export interface CockpitApprovalItem {
  kind: ApprovalKind;
  id: number;
  code: string;
  title: string;
  applicant: string;
  roleLabel: string;
  sequence: number;
  totalNodes: number;
  waitingDays: number;
  mine: boolean;
  reviewers: string[];
  link: string;
  projectCode?: string;
  reason?: string;
  itemCount?: number;
  /** 需求变更条目：本次改动的可读差异 */
  summary?: string;
  priority?: Priority;
}

/** 已审结的审批：我只保留自己参与过的链路 */
export interface CockpitApprovalDoneItem {
  kind: ApprovalKind;
  id: number;
  code: string;
  title: string;
  applicant: string;
  result: ApprovalResult;
  createdAt: string;
  decidedAt: string;
  durationDays: number;
  totalNodes: number;
  decidedCount: number;
  myRoleLabel: string;
  myDecision: 'approved' | 'rejected' | 'skipped' | '';
  queued: boolean;
  link: string;
  itemCount?: number;
  summary?: string;
  priority?: Priority;
}

export interface CockpitApprovalBlock {
  total: number;
  mine: number;
  byKind: Record<ApprovalKind, number>;
  avgWaitingDays: number;
  blockedOverWeek: number;
  items: CockpitApprovalItem[];
  done: CockpitApprovalDoneItem[];
}

export interface CockpitReportBlock {
  date: string;
  writers: number;
  submitted: number;
  drafts: number;
  coverage: number;
  late: number;
  missing: string[];
  series: {
    date: string;
    label: string;
    submitted: number;
    drafts: number;
    late: number;
    coverage: number;
  }[];
}

export interface CockpitSoftwareBlock {
  total: number;
  byStatus: ChartSlice[];
  licenseAlerts: number;
  versions: number;
}

export interface CockpitDeliveryBlock {
  weekCheckins: number;
  weekCompleted: number;
  activeAuthors: number;
  days: {
    date: string;
    checkins: number;
    completed: number;
  }[];
}

export interface ManagementOverview {
  requirements: CockpitRequirementBlock;
  projects: CockpitProjectBlock;
  tasks: CockpitTaskBlock;
  issues: CockpitIssueBlock;
  reports: CockpitReportBlock;
  software: CockpitSoftwareBlock;
  delivery: CockpitDeliveryBlock;
}

export interface OverviewData {
  stats: OverviewStats;
  projects: Project[];
  reviewQueue: Requirement[];
  dueSoon: (Task & {
    projectName?: string;
    projectCode?: string;
    assigneeMember: Member;
    assigneeMembers?: Member[];
  })[];
  teamLoad: TeamLoad[];
  issues: Issue[];
  currentDayReport: DailyReport | null;
  generatedAt: string;
  actor?: Actor;
  canViewAllProjects?: boolean;
  mine?: MyWorkbench;
  myStats?: MyStats;
  /** 审批台账对所有角色都按本人参与口径下发 */
  approvals?: CockpitApprovalBlock;
  scopeNote?: string;
}

export interface MyTaskBrief {
  id: number;
  wbs: string;
  title: string;
  progress: number;
  status: TaskStatus;
  priority: Priority;
  dueDate: string | null;
  blocked: boolean;
  isOverdue: boolean;
  projectId?: number;
  projectCode?: string;
  projectName?: string;
}

export interface MyTaskTab {
  /** 全量计数，不受列表条数上限影响 */
  count: number;
  items: MyTaskBrief[];
}

export interface MyWorkbench {
  tasks: MyTaskBrief[];
  /** 我负责的全部逾期叶子任务（不受 tasks 截断影响） */
  overdueTasks: MyTaskBrief[];
  /** 工作台「我的任务」的三个口径，切换 tab 不再重新请求 */
  taskTabs: {
    week: MyTaskTab;
    month: MyTaskTab;
    all: MyTaskTab;
  };
  softwareReviews: {
    reviewId: number;
    nodeId: number;
    roleLabel: string;
    sequence: number;
    softwareId?: number;
    softwareName: string;
    version: string;
    releaseDate?: string | null;
    link: string;
  }[];
  changeApprovals: {
    changeId: number;
    nodeId: number;
    roleLabel: string;
    sequence?: number;
    code: string;
    applicant: string;
    reason: string;
    itemCount: number;
    projectCode?: string;
    projectName?: string;
    projectId?: number;
    link: string;
  }[];
  myVersions: {
    id: number;
    softwareId: number;
    softwareName: string;
    version: string;
    status: SoftwareVersionStatus;
    releaseDate: string;
    currentNodeLabel: string;
    link: string;
  }[];
  myRequirements: {
    id: number;
    code: string;
    title: string;
    priority: Priority;
    source: string;
    status: RequirementStatus;
    statusLabel: string;
    doneSteps: number;
    totalSteps: number;
    currentNodeLabel: string;
    projectCode?: string | null;
    projectName?: string | null;
    updatedAt: string;
    link: string;
  }[];
  issues: Issue[];
  verifyQueue: Issue[];
  dailyDue: boolean;
  unreadNotifications: number;
}

export interface MyStats {
  openTasks: number;
  overdueTasks: number;
  blockedTasks: number;
  weekCheckins: number;
  weekCompleted: number;
  approvals: number;
  requirementReviews: number;
  bugs: number;
  pendingVerification: number;
  submittedRequirements: number;
  activeSubmittedRequirements: number;
  projectsOwned: number;
  averageOwnProgress: number;
}

export interface RequirementCounts {
  all: number;
  draft: number;
  reviewing: number;
  approved: number;
  converted: number;
  completed: number;
  rejected: number;
  withdrawn: number;
}

export type ChangeStatus = 'reviewing' | 'approved' | 'rejected' | 'withdrawn';
export type ChangeItemKind =
  | 'project_period'
  | 'project_status'
  | 'project_owner'
  | 'task_add'
  | 'task_update'
  | 'task_delete';
export type ChangeDecision = 'pending' | 'approved' | 'rejected' | 'notified';

export interface ChangeItemPayload {
  /** 项目状态变更项的目标状态 */
  status?: ProjectStatus;
  startDate?: string | null;
  endDate?: string | null;
  owner?: string;
  previousOwner?: string;
  parentId?: number | null;
  taskId?: number;
  patch?: Record<string, unknown>;
  title?: string;
  description?: string;
  assignee?: string | null;
  assignees?: string[] | null;
  priority?: Priority;
  estimateDays?: number;
  dueDate?: string | null;
}

export interface ChangeItem {
  id: number;
  type: ChangeItemKind;
  typeLabel: string;
  summary: string;
  payload: ChangeItemPayload;
}

export interface ChangeNode {
  id: number;
  changeId: number;
  roleKey: string;
  roleLabel: string;
  sequence: number;
  nodeType: FlowNodeType;
  reviewers: string[];
  reviewerMembers: Member[];
  decision: ChangeDecision;
  reviewer: string | null;
  note: string;
  createdAt: string;
  decidedAt: string | null;
  decidedByMember: Member | null;
  roleDuty: string;
}

export interface ProjectChange {
  id: number;
  projectId: number;
  code: string;
  status: ChangeStatus;
  applicant: string;
  applicantMember: Member;
  reason: string;
  impact: string;
  notifiers: string[];
  notifierMembers: Member[];
  createdAt: string;
  finishedAt: string | null;
  appliedAt: string | null;
  applyNote: string;
  nodes: ChangeNode[];
  items: ChangeItem[];
  activeNode: ChangeNode | null;
  decidedCount: number;
  nodeCount: number;
  /** 当前待审节点已等待时长，口径与需求评审一致：上一节点决策时间，否则首节点创建时间 */
  waitingSince?: string | null;
  waitingDays?: number;
  /** 本变更的提醒留痕，按项目编号 + 变更编号从审计表回读 */
  reminders?: { id: number; actor: string; detail: string; createdAt: string }[];
  statusMeta: { label: string; tone: Tone };
  /** 由哪次需求变更触发，项目变更与需求变更双向可追 */
  requirementChangeId?: number | null;
  requirementChange?: {
    id: number;
    code: string;
    summary: string;
    requirementId: number;
    requirementCode: string;
    requirementTitle: string;
    applicant: string;
  } | null;
}

export interface ActiveChangeBrief {
  id: number;
  code: string;
  status: ChangeStatus;
  applicant: string;
  createdAt: string;
  itemCount: number;
}

/** 变更互斥判定结果：前端只读，展示文案与冲突编号，不在前端自行推算 */
export interface ChangeGuard {
  blocked: boolean;
  kind: 'requirement_change' | 'project_change' | null;
  conflictCode: string;
  reason: string;
  requirementChange: {
    id: number;
    code: string;
    status: RequirementChangeStatus;
    applicant: string;
    createdAt: string;
  } | null;
  projectChange: {
    id: number;
    code: string;
    status: ChangeStatus;
    applicant: string;
    createdAt: string;
  } | null;
}

export interface ChangeRoleConfig {
  key: string;
  label: string;
  sequence: number;
  nodeType: FlowNodeType;
  duty: string;
  defaultReviewers: string[];
  candidateSource: 'member' | 'projectOwner';
  candidates: { name: string; role: string }[];
}

export type ProjectDocumentKind = 'requirement' | 'design' | 'review' | 'deliverable' | 'other';

export interface ProjectDocument {
  id: string;
  source: 'requirement' | 'project';
  kind: ProjectDocumentKind;
  kindLabel: string;
  title: string;
  url: string;
  docName: string;
  docStored: string;
  docSize: number;
  note: string;
  owner: string;
  createdAt: string;
  requirementId: number | null;
}

/** 项目侧待跟进的需求变更：已审批但还没发起项目变更 */
export interface PendingRequirementChange {
  id: number;
  code: string;
  summary: string;
  appliedAt: string | null;
  applicant: string;
  requirementId: number;
  requirementCode: string;
  requirementTitle: string;
}

export type MilestoneStatus = 'planned' | 'in_progress' | 'achieved' | 'missed' | 'cancelled';
export type MilestoneConfidence = 'high' | 'medium' | 'low';
export type CheckpointResult = 'on_track' | 'at_risk' | 'achieved' | 'missed';

export interface MilestoneCheckpoint {
  id: number;
  milestoneId: number;
  projectId: number;
  checkDate: string;
  result: CheckpointResult;
  confidence: MilestoneConfidence;
  progressSnapshot: number;
  note: string;
  actions: string;
  actor: string;
  actorId: number | null;
  source: string;
  createdAt: string;
}

export interface ProjectMilestone {
  id: number;
  projectId: number;
  name: string;
  description: string;
  status: MilestoneStatus;
  source: 'derived' | 'manual';
  derivedTaskId: number | null;
  dueDate: string | null;
  baselineDate: string | null;
  actualDate: string | null;
  owner: string;
  weight: number;
  confidence: MilestoneConfidence;
  sortOrder: number;
  progress: number;
  leafCount: number;
  acceptedCount: number;
  leafTasks: {
    id: number;
    title: string;
    status: string;
    assignee: string;
    confirmedProgress: number;
    dueDate: string | null;
  }[];
  lastCheckpoint: Pick<MilestoneCheckpoint, 'checkDate' | 'result' | 'confidence' | 'actor' | 'note'> | null;
  checkinDue: string;
  nextAction: string;
  note: string;
  achievedAt: string | null;
  achievedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MilestoneListPayload {
  items: ProjectMilestone[];
  summary: {
    total: number;
    achieved: number;
    missed: number;
    dueSoon: number;
    nextDueDate: string | null;
    nextName: string | null;
  };
}

export interface ProjectStatusUpdate {
  id: number;
  projectId: number;
  periodStart: string;
  periodEnd: string;
  state: 'on_track' | 'at_risk' | 'off_track';
  summary: string;
  risks: string;
  nextSteps: string;
  healthSource: string;
  narrativeState: string;
  actor: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface StatusUpdateSummary {
  latestState: ProjectStatusUpdate['state'] | null;
  latestSummary: string;
  updatedAt: string | null;
  due: boolean;
  overdue: boolean;
  periodStart: string;
  periodEnd: string;
  expectedAt: string;
  options?: { key: 'previous' | 'current'; label: string; periodStart: string; periodEnd: string }[];
  latest: {
    state: ProjectStatusUpdate['state'];
    summary: string;
    periodStart: string;
    updatedAt: string;
  } | null;
}

export interface ProjectStatusUpdatePayload {
  item: ProjectStatusUpdate | null;
  window: { periodStart: string; periodEnd: string; expectedAt: string; overdueAt: string; due: boolean; overdue: boolean };
  summary: StatusUpdateSummary;
}

export interface ProjectSummaryView {
  id: number;
  code: string;
  name: string;
  owner: string;
  departmentId?: number | null;
  departmentName?: string | null;
  archivedAt?: string | null;
  status: string;
  statusLabel: string;
  subState?: string | null;
  subStateLabel?: string;
  priority?: string;
  startDate?: string | null;
  endDate?: string | null;
  daysLeft?: number | null;
  progress: { confirmed: number; self: number; expected: number | null };
  health?: { tone: string; label: string; score?: number } | null;
  taskStats?: { total: number; done: number; overdue: number };
  milestoneStats?: {
    total: number;
    achieved: number;
    missed: number;
    dueSoon: number;
    nextDueDate?: string | null;
    nextName?: string | null;
  };
  issueStats?: {
    open: number;
    active?: number;
    blocking: number;
    overdue: number;
    breached?: number;
    p0p1: number;
    pendingVerify?: number;
    verified?: number;
  };
  acceptance?: { pending: number; returned: number };
  checkin?: {
    status: 'done' | 'due' | 'overdue' | 'not_required';
    periodStart?: string;
    periodEnd?: string;
    due?: string;
    lastAt?: string | null;
    lastBy?: string | null;
    revision?: number;
    conclusion?: string | null;
  };
  statusUpdate?: StatusUpdateSummary;
  verdict?: { tone: string; label: string; title: string; detail: string };
  nextActions?: { key: string; label: string; href: string; tone: string }[];
  capabilities?: Record<string, boolean>;
  actions?: {
    action: string;
    label: string;
    enabled: boolean;
    /** S3.8：权限准入（与 enabled 分开：有权限但前置条件不满足时 allowed=true / enabled=false） */
    allowed?: boolean;
    reason?: string;
    mode: string;
    requiredPermissions?: string[];
    reasonSpec?: { min: number; max: number; label: string } | null;
    confirm?: { title: string; body: string; danger?: boolean };
    blockers?: { code: string; message?: string; count?: number }[];
  }[];
  version?: number;
}

export interface DepartmentBoardCard {
  id: number;
  code: string;
  name: string;
  departmentId: number | null;
  departmentName: string | null;
  owner: string;
  status: string;
  statusLabel: string;
  subState?: string | null;
  progress: { confirmed: number; self: number; expected: number };
  health: { score: number; level: 'green' | 'yellow' | 'red' | 'neutral'; label: string };
  milestone: { total: number; achieved: number; nextDueDate?: string | null; nextName?: string | null };
  checkin: { status: string; statusLabel: string; lastAt?: string | null; lastBy?: string | null; due?: string | null };
  issue: { open: number; p0p1: number; overdue: number; blocking: number };
  statusUpdate: { state: string | null; summary: string; updatedAt: string | null; due: boolean; overdue: boolean };
  nextAction: { key: string; label: string; href?: string; tone?: string } | null;
  daysLeft: number | null;
  endDate: string | null;
  updatedAt: string;
  version: number;
  summary: ProjectSummaryView;
}

export interface ManagementCheckin {
  id: number;
  projectId: number;
  periodStart: string;
  periodEnd: string;
  revision: number;
  conclusion: 'on_track' | 'at_risk' | 'off_track';
  conclusionLabel: string;
  risks: string;
  actions: string;
  nextSteps: string;
  note: string;
  progressSnapshot: { confirmed?: number; self?: number; expected?: number; taskDone?: number; taskTotal?: number };
  healthSnapshot: { score?: number; level?: string; reasons?: string[] };
  milestoneSnapshot: { total?: number; achieved?: number; missed?: number };
  issueSnapshot: { open?: number; blocking?: number; overdue?: number };
  checkinBy: string;
  createdAt: string;
}

export interface DepartmentBoardResponse {
  department: { id: number; name: string; parentId: number | null; manager: string | null; status: string };
  scope: { dataScope: string; departmentIds: number[]; includeSub: boolean; canViewAll: boolean; note: string };
  period: { start: string; end: string; cycle: string; checkinDue: string; overdue: boolean; active: boolean };
  metrics: {
    projects: { total: number; planning: number; in_progress: number; on_hold: number; completed: number; aborted: number; active: number };
    onTimeRate: number | null;
    risk: { red: number; yellow: number; top: { id: number; code: string; name: string; level: string; score: number }[] };
    progress: { weighted: number | null; buckets: number[] };
    milestones: { achieved: number; missed: number; rate: number | null; dueSoon: number };
    checkins: { coverage: number | null; done: number; due: number; overdue: number; total: number; periodStart: string; periodEnd: string; checkinDue: string; status?: string };
    issues: {
      open: number;
      active: number;
      p0p1: number;
      overdue: number;
      breached: number;
      pendingVerify: number;
      verified: number;
      blocking: number;
    };
    acceptance: { pending: number; projects: number };
    statusUpdate: { coverage: number | null; done: number };
    tasks: { overdue: number; blocked: number };
    generatedAt: string;
    /** 时间窗：current=当前双周（不过滤），30/60/90/custom 影响里程碑/Issue/验收 */
    window?: { key: string; from: string; to: string; applied: boolean };
    freshness: string | null;
    basis?: 'filtered' | 'all';
    filtered?: boolean;
  };
  lanes: { key: string; label: string; count: number; hasMore: boolean; items: DepartmentBoardCard[] }[];
  query: Record<string, unknown>;
  capabilities: { recordCheckin: boolean; export: boolean };
  generatedAt: string;
}

export interface BoardProjectDrill {
  project: {
    id: number;
    code: string;
    name: string;
    owner: string;
    status: string;
    subState?: string | null;
    progress: { confirmed: number; self: number; expected: number | null };
    daysLeft: number | null;
    version: number;
    summary: ProjectSummaryView;
  };
  health: {
    score?: number;
    level: string;
    label?: string;
    reasons: Array<string | { code?: string; label?: string; message?: string; count?: number; href?: string }>;
    dimensions?: { key: string; label: string; score: number }[];
  };
  evm: { bac: number; ac: number; pv: number; ev: number; spi: number | null; cpi: number | null; eac: number; forecastFinishDate?: string } | null;
  issues: { counts: Record<string, number>; recent: { id: number; code: string; title: string; severity: string; status: string }[] };
  milestones: { summary: ProjectSummaryView['milestoneStats']; items: ProjectMilestone[] };
  checkins: { status: string; due: string; recent: ManagementCheckin[] };
  statusUpdate: StatusUpdateSummary;
  links: {
    requirements: { id: number; code: string; title: string }[];
    versions: { id: number; version: string; status: string }[];
    issues: { count: number };
  };
  currentSnapshot: Record<string, unknown> & { snapshotVersion?: string; snapshotRevision?: number };
  capabilities: { recordCheckin: boolean; openProject: boolean };
}

/** S3.2：立项审批状态（创建时同步发起，详情页展示与重新提交） */
export interface ProjectInitiationState {
  enabled: boolean;
  status: 'disabled' | 'none' | 'running' | 'approved' | 'rejected' | 'withdrawn' | 'cancelled';
  instanceId: number | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  finishedBy?: string | null;
  reason: string;
  steps: { stepKey: string; label: string }[];
}

export interface ProjectDetailData {
  project: Project;
  checkins: Checkin[];
  dailyCoverage: DailyCoverage;
  issues: Issue[];
  changes: ProjectChange[];
  changeRoles: ChangeRoleConfig[];
  changeItemTypes: Record<ChangeItemKind, { label: string }>;
  documents: ProjectDocument[];
  manualDocCount: number;
  releaseVersions: RequirementStageVersion[];
  pendingRequirementChanges: PendingRequirementChange[];
  pendingAcceptances: TaskAcceptance[];
  startup: ProjectStartupState;
  /** S3.2：立项审批状态 */
  initiation?: ProjectInitiationState;
  /** P2a：详情头 + 概览骨架，服务端统一装配 */
  summary?: ProjectSummaryView;
  capabilities?: Record<string, boolean>;
  nextActions?: ProjectSummaryView['nextActions'];
  actions?: ProjectSummaryView['actions'];
  version?: number;
}

/** P2 架构验收：任务页签独立接口（详情默认不再下发任务树） */
export interface ProjectTasksPayload {
  projectId: number;
  items: Task[];
  tasks: Task[];
  count: number;
  taskStats: TaskStats;
  rollup: {
    bac: number;
    ac: number;
    remaining: number;
    confirmedProgress: number;
    selfProgress: number;
  };
  isLocked: boolean;
  structureLocked: boolean;
}

/** P2e 概览页签：结论 + 下一步 + 今日待办 + 最近动态 */
export interface ProjectOverviewPayload {
  project: ProjectSummaryView | Project;
  summary: ProjectSummaryView;
  verdict?: ProjectSummaryView['verdict'];
  nextActions: ProjectSummaryView['nextActions'];
  capabilities: Record<string, boolean>;
  today: {
    acceptances: { id: number; taskId: number; taskTitle: string; applicant: string; appliedAt: string }[];
    myTasks: { id: number; title: string; dueDate?: string | null; progress: number; status: TaskStatus }[];
    startup: ProjectStartupState | null;
  };
  recentActivity: {
    id: number;
    type: string;
    actor: string;
    actorType?: string;
    createdAt: string;
    payload?: Record<string, unknown>;
  }[];
}

/** P2e 交付页签：验收收件箱 + 文档 + 版本 */
export interface ProjectDeliveryPayload {
  project: { id: number; code: string; name: string; status: string; owner: string };
  acceptance: {
    pending: (TaskAcceptance & { taskTitle: string; assignee?: string; daysWaiting?: number })[];
    returned: (TaskAcceptance & { taskTitle: string; assignee?: string; daysWaiting?: number })[];
    counts: { pending: number; returned: number; approved: number };
    capabilities: { decide: boolean; bulk: boolean };
  };
  documents: ProjectDocument[];
  manualDocCount: number;
  versions: RequirementStageVersion[];
  capabilities: {
    uploadDocument: boolean;
    registerVersion: boolean;
    approveVersion: boolean;
  };
}

/** P2e 动态页签：统一事件流 + 日报二级视图 */
export interface ProjectActivityEvent {
  id: number;
  type: string;
  group: string;
  groupLabel: string;
  typeLabel: string;
  actor: string;
  actorType: string;
  at: string;
  summary: string;
  target: { type: string; id?: number | null; link: string };
  backfilled: boolean;
}

export interface ProjectActivityDay {
  date: string;
  people: string[];
  itemCount: number;
  entries: {
    id: number;
    author: string;
    submittedAt?: string | null;
    summary: string;
    completed: string;
    blockers: string;
    nextPlan: string;
    totalHours: number;
    items: {
      taskId: number;
      taskTitle: string;
      hours: number;
      remainingAfter?: number | null;
      progressBefore?: number | null;
      progressAfter?: number | null;
      entryStatus?: string;
      note?: string;
    }[];
  }[];
}

export interface ProjectActivityPayload {
  view: 'all' | 'daily';
  project: ProjectSummaryView;
  summary: ProjectSummaryView;
  items: ProjectActivityEvent[];
  total: number;
  page: number;
  size: number;
  truncated: boolean;
  filters: {
    types: string[];
    typeOptions: { key: string; label: string }[];
    range: number;
    person: string;
  };
  people: { name: string; count: number }[];
  days: ProjectActivityDay[];
}

export interface PermissionMeta {  key: string;
  label: string;
  hint: string;
  group: string;
  groupLabel: string;
}

export interface PermissionGroup {
  key: string;
  label: string;
  hint: string;
  permissions: PermissionMeta[];
}

/** 五档数据范围：all / department / owned / involved / self（P0b 起前端与服务端一致） */
export type DataScope = 'all' | 'department' | 'owned' | 'involved' | 'self';

export interface Actor {
  name: string;
  color: string;
  roleKey: string;
  roleLabel: string;
  dataScope: DataScope;
  permissions: string[];
  departmentId: number | null;
  departmentName: string | null;
  accountStatus: 'active' | 'disabled' | 'unassigned' | 'service';
}

export interface AccountOption {
  name: string;
  status: string;
  roleKey: string;
  roleLabel: string;
}

export interface SessionProfile {
  employeeId: string;
  email: string;
  roleLabel: string;
  /** P0b 后为真实主部门；P0a 先返回 null */
  departmentId?: number | null;
  departmentName?: string | null;
  createdAt: string;
  lastActiveAt: string;
}

/** 服务端下发的菜单节点；path 为空表示纯分组 */
export interface MenuNode {
  key: string;
  parentKey: string | null;
  label: string;
  path: string | null;
  icon: string | null;
  groupKey?: string;
  sortOrder?: number;
  permissionKeys: string[];
  permissionMode?: 'any' | 'all';
  children: MenuNode[];
}

/** 会话用户：登录接口与 /api/auth/me 的返回结构 */
export interface AuthUser {
  id: number;
  name: string;
  username: string;
  roleKey: string;
  roleLabel: string;
  dataScope: DataScope;
  permissions: string[];
  departmentId: number | null;
  departmentName: string | null;
  mustChangePassword: boolean;
}

export interface AuthSessionInfo {
  expiresAt: string | null;
  idleExpiresAt: string | null;
  csrfToken?: string;
}

export interface LoginResult {
  user: AuthUser;
  session: AuthSessionInfo;
  menus: MenuNode[];
  workspace: Workspace;
}

export interface WorkspaceTeam {
  teamId: number;
  teamName: string;
  deptId: number | null;
  deptName: string | null;
  lead: string;
  description: string;
  position: string;
  isCurrent: boolean;
}

export interface Workspace {
  current: WorkspaceTeam | null;
  teams: WorkspaceTeam[];
}

export interface SessionInbox {
  unread: number;
  total: number;
  groups: { key: string; label: string; count: number; link: string }[];
  todos: { key: string; label: string; count: number; link: string }[];
  latest: AppNotification[];
}

export interface SessionData {
  actor: Actor;
  user: AuthUser;
  profile: SessionProfile | null;
  workspace: Workspace;
  permissionGroups: PermissionGroup[];
  permissions: string[];
  menus: MenuNode[];
  features?: Record<string, boolean>;
  auth: { mode: 'session' | 'header' | null; expiresAt: string | null; idleExpiresAt: string | null };
  /** 花名册角色目录：只用于展示成员角色标签，不含账号状态 */
  memberRoles: { name: string; roleLabel: string }[];
}

export interface RoleView {
  id: number;
  key: string;
  label: string;
  description: string;
  scope: 'system' | 'custom';
  dataScope: DataScope;
  permissions: string[];
  permissionCount: number;
  createdAt?: string;
  updatedAt?: string;
  members?: { name: string; status: string; roleKey: string }[];
  memberCount?: number;
  activeCount?: number;
}

export interface SystemUserRow {
  id: number;
  name: string;
  employeeId: string;
  email: string;
  roleId: number;
  roleKey?: string;
  roleLabel?: string;
  extraPermissions?: string[];
  permissionKeys?: string[];
  status: 'active' | 'disabled';
  lastActiveAt: string | null;
  inRoster?: boolean;
}

export interface AuditLogRow {
  id: number;
  actor: string;
  action: string;
  target: string;
  detail: string;
  createdAt: string;
}

export interface RbacData {
  permissionGroups: PermissionGroup[];
  roles: RoleView[];
  users: SystemUserRow[];
  audit: AuditLogRow[];
}

export interface TeamMemberRow {
  membershipId: number | null;
  userId: number;
  name: string;
  employeeId: string;
  roleLabel: string;
  roleKey: string;
  position: string;
  accountStatus: 'active' | 'disabled' | 'unassigned';
}

export interface TeamRow {
  id: number;
  departmentId: number | null;
  name: string;
  lead: string;
  description: string;
  members: TeamMemberRow[];
}

export interface TeamDepartment {
  id: number;
  name: string;
  lead: string;
  description: string;
  teamCount: number;
  memberCount: number;
}

export interface TeamData {
  departments: TeamDepartment[];
  teams: TeamRow[];
  unassigned: TeamMemberRow[];
}

export interface TeamCockpitData {
  /** S1.2：显式按部门查看时回传所选部门（departmentId/includeSub），未传沿用演员数据范围 */
  scope: {
    memberCount: number;
    teamCount: number;
    dataScope?: string;
    departmentIds?: number[] | null;
    department?: { id: number; name: string } | null;
    includeSub?: boolean | null;
    /** 应报人数：应报人规则与「人员与报表」相同（统计窗口按调用方） */
    reporters?: number;
  };
  management: ManagementOverview;
}

export interface FlowEvidence {
  attachmentRequired: string;
  trial: 'none' | 'required';
}

export interface FlowStep {
  key: string;
  label: string;
  sequence: number;
  duty: string;
  focus?: string;
  candidateSource: 'member' | 'projectOwner';
  requiredPermission: string;
  defaultReviewers: string[];
  skippable: boolean;
  active: boolean;
  nodeType: FlowNodeType;
  checklist: string[];
  evidence: FlowEvidence;
  candidates?: { name: string; role: string }[];
  running?: number;
  trialFields?: { key: string; label: string; hint: string }[];
}

export interface FlowView {
  key: string;
  label: string;
  description: string;
  modified: boolean;
  defaults: FlowStep[];
  steps: FlowStep[];
}

export interface RequirementFlowStep extends FlowStep {
  candidates: { name: string; role: string }[];
  trialFields: TrialField[];
}

export interface FlowsData {
  flows: FlowView[];
  members: { name: string; role: string }[];
  permissionOptions: { key: string; label: string }[];
}

/** 需求评审链与变更评审链的节点视图同形，详情页用同一套时间线渲染当前生效的那条 */
export type ReviewChainNode = RequirementReviewNode | RequirementChangeNode;

export interface RequirementReviewNode {
  id: number;
  requirementId: number;
  roleKey: string;
  roleLabel: string;
  sequence: number;
  nodeType: FlowNodeType;
  skipped: boolean;
  skipReason: string;
  reviewers: string[];
  reviewerMembers: Member[];
  decision: ReviewNodeDecision;
  reviewer: string | null;
  reviewerMember: Member | null;
  note: string;
  checklist: string[];
  roleDuty: string;
  createdAt: string;
  decidedAt: string | null;
}

/* ---------- 阶段二：挣值 / 审阅 / 变更 / 预警 ---------- */

export type AlertLevel = 'red' | 'yellow';
export type AlertStatus = 'open' | 'handled' | 'accepted' | 'false_positive' | 'resolved';
export type ReviewAction = 'through' | 'comment' | 'request_change';
export type TempTaskStatus = 'pending' | 'approved' | 'rejected';
export type BaselineChangeStatus = 'pending' | 'approved' | 'rejected';

/** 挣值指标：PV 不足 BAC 的 10% 时 scoreEnabled=false，只展示不评分 */
export interface EarnedValue {
  projectId: number;
  date: string;
  baseline: { lockedAt: string | null; finishDate: string | null; bacHours: number | null };
  actualDates: { startDate: string | null; endDate: string | null };
  bac: number;
  pv: number;
  ev: number;
  ac: number;
  remaining: number;
  spi: number | null;
  cpi: number | null;
  scoreEnabled: boolean;
  pvRatio: number;
  percentComplete: number;
  eac: number;
  etc: number;
  vac: number;
  forecastFinishDate: string;
  forecastDelayWorkdays: number;
  criticalRemainingHours: number;
  criticalTaskIds: number[];
}

export interface EarnedSeriesPoint {
  date: string;
  pv: number;
  ev: number | null;
  ac: number | null;
  remaining: number | null;
}

export interface EarnedSeries {
  projectId: number;
  from: string;
  to: string;
  baselineFinishDate: string | null;
  points: EarnedSeriesPoint[];
}

export type TaskCompletionSource = 'auditStatus' | 'auditAcceptance' | 'acceptance' | 'snapshot' | 'checkin';

/** 叶子任务完成时点：审计/验收优先，快照与日报点检兜底 */
export interface TaskCompletion {
  taskId: number;
  date: string;
  source: TaskCompletionSource;
}

export interface ProjectTaskCompletions {
  total: number;
  done: number;
  dated: number;
  undated: number;
  events: TaskCompletion[];
  sources: Partial<Record<TaskCompletionSource, number>>;
}

export interface ProjectCockpitPendingAcceptance {
  id: number;
  taskId: number;
  applicant: string;
  appliedAt: string;
  appliedDate: string;
  taskTitle: string;
  assignee: string | null;
  dod: string;
  deliverableType: string;
  deliverableUrl: string;
  bacHours: number;
  isCritical: number;
  daysWaiting: number;
}

export interface ProjectCockpitTeamRow {
  name: string;
  taskCount: number;
  blockedCount: number;
  remainingHours: number;
  reportStatus: string | null;
  reportHours: number;
}

export interface ProjectCockpitData {
  project: Project;
  date: string;
  metrics: {
    total: number;
    bac: number;
    ac: number;
    remaining: number;
    selfProgress: number;
    confirmedProgress: number;
  };
  earned: EarnedValue;
  series: EarnedSeries;
  /** 燃尽全周期序列：与 series 同一口径，范围由项目计划起止推导 */
  burnSeries: EarnedSeries;
  statusStats: { total: number; done: number; blocked: number; overdue: number };
  taskCompletions: ProjectTaskCompletions;
  pendingAcceptances: ProjectCockpitPendingAcceptance[];
  alerts: Alert[];
  teamToday: ProjectCockpitTeamRow[];
}

export interface Alert {
  id: number;
  projectId: number | null;
  targetType: string;
  targetId: number;
  ruleCode: string;
  ruleLabel: string;
  level: AlertLevel;
  title: string;
  detail: string;
  status: AlertStatus;
  statusMeta: { label: string; tone: Tone };
  firstAt: string;
  lastAt: string;
  lastNotifiedAt: string | null;
  escalatedAt: string | null;
  handledBy: string | null;
  handledAt: string | null;
  handleNote: string;
  active: number;
  resolvedAt: string | null;
  waitingWorkdays: number;
  projectCode?: string | null;
  projectName?: string | null;
  taskTitle?: string | null;
  memberName?: string | null;
}

export interface AlertSummary {
  red: number;
  yellow: number;
  open: number;
}

export interface AlertRunResult {
  date: string;
  created: number;
  updated: number;
  notified: number;
  escalated: number;
  resolved?: number;
}

export interface ReviewAnomaly {
  code: string;
  label: string;
  tone: Tone;
}

export interface ReviewBoardItem extends DailyReportItem {
  author: string;
  projectCode: string;
  projectName: string;
  projectOwner: string;
  taskTitle?: string;
  taskBac?: number | null;
  reportStatus: string;
  submittedAt: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  anomalies: ReviewAnomaly[];
  isAnomaly: boolean;
  report: {
    id: number;
    author: string;
    status: string;
    totalHours: number;
    reviewNote: string;
    reviewedBy: string | null;
    reviewedAt: string | null;
  } | null;
}

export interface ReviewBoardGroup {
  projectId: number;
  projectCode: string;
  projectName: string;
  reports: {
    id: number;
    author: string;
    status: string;
    totalHours: number;
    reviewNote: string;
    reviewedBy: string | null;
    reviewedAt: string | null;
  }[];
  items: ReviewBoardItem[];
  nonProject: {
    id: number;
    reportId: number;
    category: string;
    hours: number;
    note: string;
    author: string;
    anomalies: ReviewAnomaly[];
  }[];
  tempTasks: TempTask[];
  anomalyCount: number;
  pendingCount: number;
}

export interface ReviewBoard {
  date: string;
  groups: ReviewBoardGroup[];
  summary: { projects: number; items: number; anomalies: number; pending: number };
}

export interface TempTask {
  id: number;
  reportId: number | null;
  itemId: number | null;
  projectId: number;
  title: string;
  reason: string;
  estimateHours: number;
  assignee: string;
  planDate: string | null;
  status: TempTaskStatus;
  reviewer: string | null;
  reviewNote: string;
  taskId: number | null;
  appliedAt: string;
  decidedAt: string | null;
  projectCode?: string;
  projectName?: string;
  reportDate?: string | null;
  waitingWorkdays?: number;
}

export interface BaselineChange {
  id: number;
  projectId: number;
  taskId: number | null;
  sourceItemId: number | null;
  source: string;
  reason: string;
  bacBefore: number;
  bacAfter: number;
  remainingBefore: number | null;
  remainingAfter: number | null;
  finishBefore: string | null;
  finishAfter: string | null;
  status: BaselineChangeStatus;
  applicant: string;
  approver: string | null;
  reviewNote: string;
  appliedAt: string;
  decidedAt: string | null;
  projectCode?: string;
  projectName?: string;
  taskTitle?: string | null;
  waitingWorkdays?: number;
}

/* ---------- 阶段三：健康度、管理视图、日报待办 ---------- */

export type HealthLevel = 'green' | 'yellow' | 'red';

export interface EvidenceClassification {
  kind: 'commit' | 'doc' | 'design' | 'issue' | 'test' | 'attachment' | 'other';
  label: string;
  provider: string;
  note: string;
}

export interface HealthDrill {
  type: 'task' | 'member' | 'report' | 'project' | 'issue';
  id: number | string;
  title: string;
  detail?: string;
  link: string;
}

export interface HealthDimension {
  key: 'schedule' | 'milestone' | 'cost' | 'risk' | 'data';
  label: string;
  weight: number;
  effectiveWeight: number;
  enabled: boolean;
  score: number | null;
  band?: number;
  value: number | null;
  valueLabel: string;
  reason: string;
  low?: boolean;
  drill: HealthDrill[];
}

export interface HealthDeduction {
  dimension: string;
  dimensionLabel: string;
  points: number;
  score: number;
  reason: string;
  drill: HealthDrill[];
}

export interface HealthForcedRule {
  code: string;
  label: string;
  triggered: boolean;
  level: 'red' | 'yellow' | 'info';
  detail: string;
  link?: string;
}

export interface HealthNote {
  projectId: number;
  deviation: string;
  mitigation: string;
  updatedBy: string;
  updatedAt: string;
}

export interface HealthTrendPoint {
  date: string;
  score: number;
  level: HealthLevel;
  rawLevel?: HealthLevel;
}

export interface HealthConfigItem {
  key: string;
  label: string;
  value: unknown;
}

export interface ProjectHealth {
  projectId: number;
  projectCode: string;
  projectName: string;
  date: string;
  score: number;
  rawScore: number | null;
  level: HealthLevel;
  rawLevel: HealthLevel;
  key: string;
  label: string;
  tone: Tone;
  lifecycle: boolean;
  changed: boolean;
  pendingChange: {
    level: HealthLevel;
    retained: HealthLevel;
    since: string;
    workdays: number;
    message: string;
  } | null;
  previousLevel: HealthLevel | null;
  dimensions: HealthDimension[];
  deductions: HealthDeduction[];
  forcedRules: HealthForcedRule[];
  dataLow: boolean;
  notes: HealthNote | null;
  notesRequired: boolean;
  notesMissing: boolean;
  trend: HealthTrendPoint[];
  earned: {
    bac: number;
    pv: number;
    ev: number;
    ac: number;
    spi: number | null;
    cpi: number | null;
    eac: number | null;
    forecastFinishDate: string | null;
    baselineFinishDate: string | null;
    delayWorkdays: number;
  };
  rules: {
    weights: Record<string, number>;
    weightTotal: number;
    pvDisabled: boolean;
    pvRatio: number;
    pvScoreFloor: number;
    scores: number[];
    green: number;
    yellow: number;
    stabilizeWorkdays: number;
    milestoneBands: number[];
    scheduleBands: number[];
    costBands: number[];
    riskBands: number[];
    dataBands: number[];
    configs: HealthConfigItem[];
  };
}

export interface HealthOverviewRow {
  projectId: number;
  code: string;
  name: string;
  owner: string;
  status: ProjectStatus;
  priority: Priority;
  startDate: string | null;
  endDate: string | null;
  progress: number;
  score: number;
  level: HealthLevel;
  rawLevel: HealthLevel;
  label: string;
  tone: Tone;
  key: string;
  lifecycle: boolean;
  pendingChange: ProjectHealth['pendingChange'];
  forcedRules: HealthForcedRule[];
  dimensions: { key: string; label: string; score: number | null; weight: number; enabled: boolean; valueLabel: string }[];
  deductions: HealthDeduction[];
  notes: HealthNote | null;
  notesMissing: boolean;
  dataLow: boolean;
  earned: ProjectHealth['earned'] | null;
  trend: HealthTrendPoint[];
}

export interface HealthOverview {
  date: string;
  summary: {
    total: number;
    red: number;
    yellow: number;
    green: number;
    lifecycle: number;
    notesMissing: number;
    dataLow: number;
  };
  projects: HealthOverviewRow[];
}

export interface ResourceLoadCell {
  weekStart: string;
  weekEnd: string;
  label: string;
  plannedHours: number;
  availableHours: number;
  ratio: number;
  band: 'idle' | 'normal' | 'high' | 'over';
  estimated: boolean;
  tasks: {
    taskId: number;
    title: string;
    projectId: number;
    projectCode: string;
    hours: number;
    estimated: boolean;
    dueDate: string | null;
  }[];
}

export interface ResourceLoadMember {
  userName: string;
  cells: ResourceLoadCell[];
  totalPlanned: number;
  totalAvailable: number;
  totalRatio: number;
}

export interface ResourceLoadData {
  from: string;
  to: string;
  weeks: { weekStart: string; weekEnd: string; label: string }[];
  bands: Record<string, string>;
  members: ResourceLoadMember[];
}

export interface EffortMixData {
  from: string;
  to: string;
  totals: {
    projectHours: number;
    nonProjectHours: number;
    unplannedHours: number;
    totalHours: number;
    projectRatio: number;
    nonProjectRatio: number;
    unplannedRatio: number;
  };
  members: {
    userName: string;
    projectHours: number;
    nonProjectHours: number;
    unplannedHours: number;
    totalHours: number;
    projectRatio: number;
    nonProjectRatio: number;
    unplannedRatio: number;
  }[];
}

export interface DataQualityData {
  date: string;
  windowDays: number;
  days: string[];
  submission: {
    rate: number;
    submitted: number;
    expected: number;
    members: { userName: string; expectedDays: number; submittedDays: number; rate: number; missingDates: string[] }[];
  };
  acceptance: {
    timelyDays: number;
    decided: number;
    timely: number;
    rate: number | null;
    overduePending: number;
    items: {
      id: number;
      taskId: number;
      projectId: number;
      title: string;
      waiting: number;
      applicant: string;
      link: string;
    }[];
  };
}

export interface ChangesRisksData {
  counts: { baselineChanges: number; tempTasks: number; alerts: number; issues: number };
  baselineChanges: { id: number; projectId: number; projectCode: string; projectName: string; reason: string; createdAt: string; link: string }[];
  tempTasks: { id: number; projectId: number; projectCode: string; title: string; createdAt: string; link: string }[];
  alerts: { id: number; projectId: number | null; projectCode: string | null; level: string; title: string; detail: string; ruleCode: string; lastAt: string; link: string }[];
  issues: { id: number; projectId: number | null; projectCode: string | null; title: string; severity: string; status: string; owner: string; dueDate: string | null; link: string }[];
}

export interface RetrospectiveTaskVariance {
  taskId: number;
  title: string;
  owner: string;
  baselineBacHours: number;
  actualHours: number;
  deltaHours: number;
  deltaRatio: number;
}

export interface RetrospectiveData {
  asOf: string;
  project: {
    id: number;
    code: string;
    name: string;
    owner: string;
    status: string;
    priority: string;
    startDate: string | null;
    endDate: string | null;
    baselineLockedAt: string | null;
  };
  schedule: {
    baselineFinishDate: string | null;
    forecastFinishDate: string | null;
    actualFinishDate: string | null;
    delayWorkdays: number;
    baselineBacHours: number | null;
    bacHours: number;
  };
  cost: {
    bac: number;
    ac: number;
    eac: number;
    vac: number;
    spi: number | null;
    cpi: number | null;
    percentComplete: number;
    scoreEnabled: boolean;
  };
  variance: { topTasks: RetrospectiveTaskVariance[]; note: string };
  changes: {
    projectChanges: { id: number; code: string; status: string; applicant: string; reason: string; createdAt: string; finishedAt: string | null; appliedAt: string | null }[];
    baselineChanges: { id: number; source: string; status: string; applicant: string; approver: string | null; reason: string; bacBefore: number; bacAfter: number; deltaHours: number; appliedAt: string; decidedAt: string | null }[];
    tempTasks: { id: number; title: string; status: string; estimateHours: number; applicant: string; reviewer: string | null; appliedAt: string; decidedAt: string | null }[];
    baselineDeltaHours: number;
    note: string;
  };
  effort: {
    from: string;
    to: string;
    totalHours: number;
    projectHours: number;
    nonProjectHours: number;
    unplannedHours: number;
    mix: { project: number; nonProject: number; unplanned: number };
    byMember: { userName: string; hours: number; entries: number }[];
    byType: { type: string; hours: number; entries: number }[];
  };
  acceptance: {
    total: number;
    approved: number;
    returned: number;
    pending: number;
    firstPassRate: number | null;
    averageWaitWorkdays: number | null;
  };
  issues: {
    total: number;
    open: number;
    byStatus: Record<string, number>;
    byType: Record<string, number>;
    list: { id: number; title: string; severity: string; status: string; type: string; owner: string }[];
    note: string;
  };
  health: {
    latest: { date: string; score: number; level: string; rawLevel: string; dimensions: unknown[]; reasons: unknown[] } | null;
    trend: { date: string; score: number; level: string }[];
    notes: { deviation: string; mitigation: string; updatedBy: string; updatedAt: string } | null;
  };
  markdown: string;
}

export interface NotifyChannelStatus {
  channels: { key: string; label: string; ready: boolean }[];
  im: {
    key: string;
    label: string;
    configured: boolean;
    type: string;
    timeoutMs: number;
    lastDelivery: { at: string; ok: boolean; status: number; error: string; kind: string } | null;
  };
}



/* ------------------------------------------------------------------ */
/* P1 系统管理（契约 pms-p1-system-contract）                          */
/* ------------------------------------------------------------------ */

/** P1 五档数据范围 */
export type DataScopeV2 = 'all' | 'departmentAndSub' | 'department' | 'project' | 'self';

export interface DataScopeOption {
  key: DataScopeV2;
  label: string;
  hint: string;
}

export interface TokenScopeOption {
  key: string;
  label: string;
  hint: string;
}

export interface SystemUserRowV2 {
  id: number;
  name: string;
  username: string;
  employeeId: string;
  email: string;
  roleId: number;
  roleKey: string;
  roleLabel: string;
  departmentId: number | null;
  departmentName: string | null;
  status: 'active' | 'disabled' | 'service';
  dataScope: DataScopeV2;
  extraPermissions: string[];
  permissionKeys: string[];
  /** 服务端按全量启用账号计算的最后管理员标记 */
  lastAdmin: boolean;
  isService: boolean;
  mustChangePassword: boolean;
  lastActiveAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  offboardedAt: string | null;
  offboardedBy: string;
  offboardReason: string;
  inRoster: boolean;
}

export interface UserImpact {
  ownedProjects: { id: number; code: string; name: string; status: string }[];
  openTasks: number;
  pendingApprovals: number;
  managedDepartments: { id: number; name: string }[];
  ownedIssues: number;
  projectMemberships: number;
  tokens: number;
  sessions: number;
}

export interface AuditRowV2 {
  id: number;
  actor: string;
  actorId: number | null;
  actorType: string;
  action: string;
  target: string;
  entityType: string;
  entityId: string;
  detail: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  ip: string;
  requestId: string;
  createdAt: string;
}

export interface UserDetailPayload {
  user: SystemUserRowV2;
  impact: UserImpact;
  blocking: boolean;
  audit: AuditRowV2[];
}

export interface DepartmentOption {
  id: number;
  name: string;
  parentId?: number | null;
  managerId?: number | null;
  managerName?: string | null;
}

export interface MenuRow {
  id: number;
  key: string;
  parentKey: string | null;
  label: string;
  path: string | null;
  icon: string | null;
  groupKey: string;
  type: 'group' | 'page' | 'action';
  permissionKeys: string[];
  permissionMode: 'any' | 'all';
  sortOrder: number;
  visible: boolean;
  status: 'active' | 'disabled';
  roleIds: number[];
  roleKeys: string[];
  roleLabels: string[];
  bindingHint: string;
  createdAt: string;
  updatedAt: string;
  children?: MenuRow[];
}

export interface MenuPayload {
  items: MenuRow[];
  tree: MenuRow[];
  /** L6：服务端下发的图标白名单 */
  iconOptions?: string[];
}

export interface TokenRow {
  id: number;
  name: string;
  tokenPrefix: string;
  userId: number;
  userName: string;
  kind: string;
  scopes: string[];
  status: 'active' | 'expired' | 'revoked';
  expiresAt: string;
  revokedAt: string | null;
  revokedBy: string;
  revokeReason: string;
  lastUsedAt: string | null;
  rotatedFrom: number | null;
  createdAt: string;
}

export interface TokenIssuePayload {
  ok: boolean;
  id: number;
  token: { id: number; name: string; tokenPrefix: string; scopes: string[]; expiresAt: string };
  plaintext: string;
  warning: string;
  note?: string;
}

export interface ApprovalFlowStepV2 {
  stepKey: string;
  label: string;
  sequence: number;
  nodeType: 'approval' | 'notify';
  candidateSource:
    | 'role'
    | 'permission'
    | 'projectMember'
    | 'departmentManager'
    | 'projectOwner'
    | 'initiator'
    | 'specified';
  candidateRoleKeys: string[];
  candidatePermissions: string[];
  candidateProjectRoles: string[];
  defaultReviewers: string[];
  requiredPermission: string;
  approvalMode: 'any';
  skippable: boolean;
  checklist: string[];
  evidence: FlowEvidence;
  timeoutHours: number;
  remindIntervalHours: number;
  maxRemind: number;
  active: boolean;
  running?: number;
}

export interface ApprovalFlowV2 {
  flowKey: string;
  label: string;
  description: string;
  bizType: string;
  version: number;
  enabled: boolean;
  maxSteps: number;
  allowSelfApprove: boolean;
  allowSkip: boolean;
  modified: boolean;
  updatedAt: string;
  steps: ApprovalFlowStepV2[];
}

export interface ApprovalFlowsPayload {
  flows: ApprovalFlowV2[];
  permissionOptions: { key: string; label: string }[];
  members: { name: string; role: string }[];
}

export interface LegacyMirrorResult {
  status: 'mirrored' | 'skipped' | 'no-legacy';
  reason?: string;
}

/* ---------- P2d 可追溯链路 ---------- */

export type EntityType =
  | 'requirement'
  | 'project'
  | 'task'
  | 'issue'
  | 'version'
  | 'milestone'
  | 'software'
  | 'approval';

export interface EntityRef {
  type: EntityType;
  id: number;
  code?: string | null;
  title: string;
  status?: string | null;
  href: string;
  projectId?: number | null;
}

export interface EntityLinkItem extends EntityRef {
  relation: string;
  direction: 'in' | 'out';
  meta: Record<string, unknown>;
}

export interface EntityLinkGroups {
  type: EntityType;
  count: number;
}

export interface EntityLinksPayload {
  root: EntityRef;
  links: EntityLinkItem[];
  groups: EntityLinkGroups[];
  total: number;
  page: number;
  size: number;
  truncated: boolean;
  permissions: { canLink: boolean; canUnlink: boolean };
  generatedAt: string;
}

export interface EntityGraphPayload {
  root: EntityRef;
  nodes: (EntityRef & { depth: number })[];
  edges: { from: string; to: string; relation: string }[];
  truncated: boolean;
  limits: { maxNodes: number; maxEdges: number };
}

export interface ProjectRequirementItem {
  requirementId: number;
  code: string;
  title: string;
  status: string;
  isPrimary: boolean;
  proposer: string;
  expectedDate: string | null;
  linkedBy: string;
  note: string;
  createdAt: string;
}

export interface ProjectRequirementsPayload {
  items: ProjectRequirementItem[];
  primaryRequirementId: number | null;
  legacy: { requirementId: number | null; mergedRequirementIds: number[]; inSync: boolean };
  permissions: { canLink: boolean; canUnlink: boolean };
}

/** Issue 关联摘要随详情/列表一起返回 */
export interface IssueLinkSummary {
  requirement: { id: number; code: string; title: string; status: string } | null;
  task: { id: number; title: string; status: string; projectId: number | null } | null;
  version: { id: number; version: string; status: string } | null;
}

/* ---------------- P3 周报与部门日报 ---------------- */

export interface NamedRef {
  id: number;
  name: string;
}

/** 日报补交提示：提交后按该期周报状态返回可执行文案（契约 §3.4） */
export interface DailyMakeupHint {
  isMakeup: boolean;
  periodKey: string;
  weeklyReportId: number | null;
  weeklyStatus: 'missing' | WeeklyReportStatus;
  hint: string;
  href: string;
}

export interface DailyReportsPayload {
  scope: 'mine' | 'review' | 'department';
  department: NamedRef | null;
  canViewDept: boolean;
  reports: DailyReport[];
  currentDayReport: DailyReport | null;
  canViewAll: boolean;
  coverage: DailyCoverageSummary;
  counts: { all: number; draft: number; submitted: number; today: number };
}

export interface DepartmentDailyPerson {
  userId: number;
  name: string;
  departmentId: number;
  expectedDays: number;
  submitted: number;
  late: number;
  missing: number;
  lastSubmittedAt: string | null;
}

export interface DepartmentDailySummary {
  department: NamedRef;
  from: string;
  to: string;
  people: DepartmentDailyPerson[];
  summary: {
    people: number;
    expectedDays: number;
    submitted: number;
    late: number;
    missing: number;
    coverage: number;
  };
}

export type WeeklyReportStatus = 'draft' | 'pending_confirm' | 'confirmed' | 'locked';

export type WeeklySection =
  | 'completed'
  | 'delayed'
  | 'blocked'
  | 'acceptance'
  | 'issues'
  | 'milestones'
  | 'risks'
  | 'carryOver';

export type WeeklySourceType =
  | 'task'
  | 'acceptance'
  | 'issue'
  | 'milestone'
  | 'dailyReport'
  | 'checkin'
  | 'statusUpdate'
  | 'health'
  | 'manual';

export interface WeeklyConfirmProgress {
  total: number;
  confirmed: number;
  objected: number;
  pending: number;
}

export interface WeeklyStatsSnapshot {
  empty?: boolean;
  progress?: { confirmed?: number; self?: number; expected?: number };
  tasks?: { done?: number; total?: number };
  acceptance?: { pending?: number };
  issues?: { open?: number; p0p1?: number };
  milestones?: { achieved?: number; total?: number };
  [key: string]: unknown;
}

export interface WeeklyNarrativeMeta {
  source: 'auto_prefill' | 'human';
  updatedBy?: string;
  updatedAt?: string;
}

export interface WeeklyReportListItem {
  id: number;
  projectId: number;
  departmentId: number | null;
  department: NamedRef | null;
  projectCode: string;
  projectName: string;
  projectOwner: string;
  periodType: 'weekly' | 'biweekly';
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  revision: number;
  isCurrent: boolean;
  status: WeeklyReportStatus;
  summary: string;
  nextPlan: string;
  risksNarrative: string;
  narrativeMeta: Record<string, WeeklyNarrativeMeta>;
  statsSnapshot: WeeklyStatsSnapshot;
  generateDueAt: string | null;
  confirmDeadlineAt: string | null;
  generatedAt: string | null;
  generatedBy: string;
  publishedAt: string | null;
  confirmedAt: string | null;
  lockedAt: string | null;
  reopenedAt: string | null;
  reopenReason: string;
  createdAt: string;
  updatedAt: string;
  confirmProgress: WeeklyConfirmProgress;
  objections: number;
  overdue: boolean;
}

export interface WeeklyReportItem {
  id: number;
  section: WeeklySection;
  title: string;
  detail: string;
  owner: string;
  status: string;
  occurredAt: string | null;
  link: { type: WeeklySourceType; id: string; label: string } | null;
  snapshot: Record<string, unknown>;
}

export interface WeeklyConfirmation {
  userId: number;
  userName: string;
  role: 'task_assignee' | 'project_owner' | 'fallback' | string;
  status: 'pending' | 'confirmed' | 'objected';
  confirmedAt: string | null;
  objectionId: number | null;
  note: string;
}

export interface WeeklyObjection {
  id: number;
  reportId: number;
  revision: number;
  itemId: number | null;
  raisedBy: string;
  raisedById: number | null;
  reason: string;
  status: 'open' | 'resolved' | 'rejected';
  resolvedBy: string;
  resolution: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface WeeklyCapabilities {
  canEditNarrative: boolean;
  canPublish: boolean;
  canRegenerate: boolean;
  canLock: boolean;
  canReopen: boolean;
  canConfirm: boolean;
  canObject: boolean;
  canExport: boolean;
}

export interface WeeklyVersion {
  id: number;
  revision: number;
  status: WeeklyReportStatus;
  isCurrent: boolean;
  createdAt: string;
  lockedAt: string | null;
}

export interface WeeklyReportDetailPayload {
  report: WeeklyReportListItem & {
    openObjections: number;
    allConfirmed: boolean;
  };
  items: WeeklyReportItem[];
  confirmations: WeeklyConfirmation[];
  objections: WeeklyObjection[];
  capabilities: WeeklyCapabilities;
  versions: WeeklyVersion[];
  links: {
    project: { id: number; code: string; name: string };
    dailyReports: number;
    milestones: number;
  };
}

export interface WeeklyReportsPayload {
  items: WeeklyReportListItem[];
  page: number;
  size: number;
  total: number;
  summary?: {
    total: number;
    pending: number;
    overdue: number;
    objected: number;
  };
}

export interface WeeklyPendingConfirmation {
  id: number;
  projectId: number;
  projectCode: string;
  projectName: string;
  periodKey: string;
  status: WeeklyReportStatus;
  confirmStatus: 'pending' | 'objected';
  deadline: string | null;
  overdue: boolean;
  remainingConfirmers: number;
  objections: number;
  href: string;
}

export interface WeeklyPendingPayload {
  items: WeeklyPendingConfirmation[];
  summary: { pending: number; overdue: number; objected: number };
}

export interface ProjectReportPeriod {
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  generateDueAt: string;
  confirmDeadlineAt: string;
  isCurrent: boolean;
  closed: boolean;
}

export interface ProjectReportPeriodsPayload {
  periods: ProjectReportPeriod[];
  switches: { weekly: boolean; deptDaily: boolean; scheduler: boolean };
}

/* ---------------- P4 我的工作（契约 §3–§6） ---------------- */

export type WorkItemQuadrant = 'q1_do' | 'q2_schedule' | 'q3_quick' | 'q4_later';
export type WorkItemSourceKey =
  | 'task'
  | 'approval'
  | 'acceptance'
  | 'issue'
  | 'weekly'
  | 'milestone'
  | 'dept_checkin'
  | 'alert'
  | 'daily';
export type WorkItemLifecycle = 'active' | 'snoozed' | 'done';

export interface WorkItemStateView {
  snoozedUntil: string | null;
  doneAt: string | null;
  note: string;
  state: WorkItemLifecycle;
  updatedAt: string | null;
}

export interface WorkItemProject {
  id: number;
  code: string;
  name: string;
  health: 'green' | 'yellow' | 'red' | string;
}

export interface WorkItem {
  key: string;
  source: WorkItemSourceKey;
  sourceId: string;
  sources: WorkItemSourceKey[];
  typeLabel: string;
  title: string;
  subtitle: string;
  project: WorkItemProject | null;
  owner: string;
  actorRole: string;
  dueAt: string | null;
  overdueDays: number;
  waitingDays: number;
  priority: string | null;
  severity: string | null;
  importance: number;
  urgency: number;
  score: number;
  quadrant: WorkItemQuadrant;
  autoQuadrant: WorkItemQuadrant;
  quadrantSource: 'auto' | 'manual';
  rank: number | null;
  reasons: string[];
  actions: string[];
  href: string;
  sourceVersion: string;
  state: WorkItemStateView;
  reappeared?: boolean;
  member?: { id: number; name: string };
  meta: Record<string, unknown>;
  updatedAt: string | null;
}

export interface WorkItemCounts {
  total: number;
  q1: number;
  q2: number;
  q3: number;
  q4: number;
  overdue: number;
  dueToday: number;
  snoozed: number;
  doneToday: number;
  unreadNotifications: number;
  bySource: Record<string, number>;
}

export interface WorkItemSourceStatus {
  key: WorkItemSourceKey;
  label: string;
  count: number;
  status: 'ok' | 'error' | 'disabled';
  error: string | null;
}

export interface WorkbenchScope {
  key: 'self' | 'team' | 'department';
  label: string;
  readOnly: boolean;
}

export interface WorkbenchQuadrant {
  key: WorkItemQuadrant;
  label: string;
  count: number;
  items: WorkItem[];
}

export interface WorkbenchPayload {
  scope: WorkbenchScope;
  counts: WorkItemCounts;
  sources: WorkItemSourceStatus[];
  generatedAt: string;
  quadrants?: WorkbenchQuadrant[];
  items?: WorkItem[];
}

export interface WorkItemCountsPayload {
  scope: WorkbenchScope;
  counts: WorkItemCounts;
  generatedAt: string;
}

export interface WorkItemListPayload {
  items: WorkItem[];
  page: number;
  size: number;
  total: number;
  state: WorkItemLifecycle;
  counts: WorkItemCounts;
}

export interface WorkItemHistoryItem {
  key: string;
  source: WorkItemSourceKey;
  sourceId: string;
  sources: WorkItemSourceKey[];
  typeLabel: string;
  title: string;
  subtitle: string;
  project: WorkItemProject | null;
  dueAt: string | null;
  href: string;
  note: string;
  state: WorkItemStateView;
  doneAt: string | null;
  snoozedUntil: string | null;
  updatedAt: string | null;
}

export interface WorkItemHistoryPayload {
  state: 'done' | 'snoozed';
  items: WorkItemHistoryItem[];
  page: number;
  size: number;
  total: number;
  retentionDays: number;
}

export interface WorkItemActionResult {
  key: string;
  state: WorkItemStateView;
}

export interface WorkItemBatchResult {
  action: 'snooze' | 'move' | 'restore' | 'done';
  total: number;
  succeeded: string[];
  failed: { key: string; code: string; message: string }[];
}
