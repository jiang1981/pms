import type {
  Alert,
  AlertRunResult,
  AlertSummary,
  AppNotification,
  BaselineChange,
  ControlSoftware,
  FlowsData,
  FlowView,
  FlowNodeType,
  Issue,
  IssueAction,
  IssueCloseReason,
  IssueCounts,
  IssueEvent,
  IssueEvidence,
  IssueEvidenceKind,
  IssueNote,
  IssueNoteReply,
  IssueSlaView,
  IssueStatus,
  LaunchCheck,
  NotifyChannelResult,
  OverviewData,
  DataScope,
  DailyCoverage,
  DailyCoverageSummary,
  DailyMakeupHint,
  DailyReport,
  DailyReportsPayload,
  DepartmentDailySummary,
  ProjectReportPeriodsPayload,
  WeeklyPendingPayload,
  WeeklyReportDetailPayload,
  WeeklyReportsPayload,
  DailyReportDetailSection,
  DailyReportDraft,
  DailyReportEvidence,
  DailyReportNonProject,
  DailyReportPlanItem,
  EarnedSeries,
  EarnedValue,
  MeasureMethod,
  Project,
  ProjectBulkResponse,
  ProjectCockpitData,
  ProjectDailyReportDay,
  ProjectDetailData,
  ProjectTasksPayload,
  ProjectOverviewPayload,
  ProjectDeliveryPayload,
  ProjectActivityPayload,
  ProjectMilestone,
  MilestoneCheckpoint,
  MilestoneListPayload,
  ProjectStatusUpdatePayload,
  ProjectStatusUpdate,
  ProjectDocument,
  ProjectListQuery,
  ProjectListResponse,
  ProjectBoardResponse,
  DepartmentBoardResponse,
  BoardProjectDrill,
  ManagementCheckin,
  ProjectMetrics,
  ProjectQuickCreateInput,
  ProjectQuickCreateResponse,
  ProjectSnapshot,
  ProjectStartupState,
  ProjectStatus,
  Priority,
  Requirement,
  TaskAcceptance,
  RequirementBrief,
  RequirementChange,
  RequirementCounts,
  RequirementFlowStep,
  RequirementNote,
  RequirementNoteReply,
  RequirementReviewNode,
  RequirementStage,
  RequirementStatus,
  RbacData,
  ReviewAction,
  ReviewBoard,
  ReviewConfig,
  ReviewTrial,
  RoleView,
  SessionData,
  SessionInbox,
  AuthUser,
  AuthSessionInfo,
  LoginResult,
  MenuNode,
  MemberDirectoryRow,
  SoftwareCounts,
  Task,
  TeamCockpitData,
  TeamData,
  TempTask,
  Tone,
  Workspace,
  HealthOverview,
  ProjectHealth,
  ResourceLoadData,
  EffortMixData,
  DataQualityData,
  ChangesRisksData,
  RetrospectiveData,
  NotifyChannelStatus,
  WorkbenchPayload,
  WorkItemBatchResult,
  WorkItemCounts,
  WorkItemCountsPayload,
  WorkItemHistoryPayload,
  WorkItemLifecycle,
  WorkItemListPayload,
  WorkItemQuadrant,
  WorkItemSourceStatus,
  WorkItemStateView
} from './types';
import type {
  ApprovalFlowV2,
  ApprovalFlowsPayload,
  AuditRowV2,
  DataScopeOption,
  DepartmentOption,
  EntityGraphPayload,
  EntityLinksPayload,
  EntityType,
  LegacyMirrorResult,
  MenuPayload,
  MenuRow,
  PermissionGroup,
  ProjectRequirementsPayload,
  SystemUserRowV2,
  TokenIssuePayload,
  TokenRow,
  TokenScopeOption,
  UserDetailPayload,
  UserImpact
} from './types';
import type {
  ArtifactsPayload,
  CoveragePayload,
  DeviceDetailPayload,
  DeviceGroup,
  DeviceListPayload,
  P5Artifact,
  ReleaseDetailPayload,
  ReleaseListPayload,
  UpgradeDevice,
  UpgradeRelease
} from './upgrade-types';

export class ApiError extends Error {
  status: number;
  /** P1 接口错误码；旧接口可能为空 */
  code?: string;
  field?: string;
  details?: unknown;
  /** 423/429 等限流响应的剩余等待秒数 */
  retryAfter?: number;

  constructor(
    message: string,
    status: number,
    payload?: { code?: string; field?: string; details?: unknown } | null,
    retryAfter?: number
  ) {
    super(message);
    this.status = status;
    this.code = payload?.code;
    this.field = payload?.field;
    this.details = payload?.details;
    this.retryAfter = retryAfter;
  }
}

/** 读取非 HttpOnly 的 CSRF Cookie，写请求需要回填到 x-pms-csrf */
function readCookie(name: string): string {
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const value = part.trim();
    if (value.startsWith(prefix)) return decodeURIComponent(value.slice(prefix.length));
  }
  return '';
}

/** 当前会话的 CSRF 令牌（来自 /api/auth/me 或会话响应），Cookie 缺失时兜底 */
let csrfToken = '';
/** single-flight：并发 403 只补发一次 /auth/me，避免多标签互相覆盖令牌（R-I1） */
let csrfInFlight: Promise<string> | null = null;

export function setCsrfToken(token: string): void {
  csrfToken = token || '';
}

export function clearCsrfToken(): void {
  csrfToken = '';
  csrfInFlight = null;
}

async function refreshCsrf(): Promise<string> {
  if (csrfInFlight) return csrfInFlight;
  const attempt = (async () => {
    try {
      const response = await fetch('/api/auth/me', { credentials: 'include' });
      if (!response.ok) return '';
      const payload = await response.json().catch(() => null);
      const token = String(payload?.session?.csrfToken || readCookie('pms_csrf') || '');
      if (token) csrfToken = token;
      return token;
    } catch {
      return '';
    }
  })();
  csrfInFlight = attempt;
  try {
    return await attempt;
  } finally {
    if (csrfInFlight === attempt) csrfInFlight = null;
  }
}

const AUTH_PATHS = ['/api/auth/login', '/api/auth/me', '/api/auth/logout', '/api/auth/change-password'];

async function request<T>(url: string, options: RequestInit = {}, allowRetry = true): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {})
  };
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = readCookie('pms_csrf') || csrfToken;
    if (csrf) headers['x-pms-csrf'] = csrf;
  }

  const response = await fetch(url, {
    ...options,
    credentials: 'include',
    headers
  });

  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const retryAfterHeader = Number(response.headers.get('retry-after') || payload?.details?.retryAfter);
    const error = new ApiError(
      payload?.message || '请求失败，请稍后重试',
      response.status,
      payload,
      Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader : undefined
    );

    // 会话失效：登录/鉴权接口自身除外，其余接口统一派发事件由 SessionProvider 跳登录
    if (response.status === 401 && !AUTH_PATHS.includes(url.split('?')[0])) {
      window.dispatchEvent(new CustomEvent('pms:unauthorized'));
    }
    // CSRF 已过期：先向 /api/auth/me 换取新令牌（服务端同时续期 Cookie），拿到后才重试一次
    if (response.status === 403 && error.code === 'CSRF_FAILED' && allowRetry && method !== 'GET') {
      const token = await refreshCsrf();
      if (!token) {
        // 刷新失败统一交给会话层跳登录（R-I2），避免停在"已登录"假象里反复失败
        window.dispatchEvent(new CustomEvent('pms:unauthorized'));
        throw new ApiError('安全令牌已失效，请重新登录', 401, { code: 'SESSION_EXPIRED' });
      }
      return request<T>(url, options, false);
    }
    throw error;
  }
  return payload as T;
}

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    body: body === undefined ? undefined : JSON.stringify(body)
  };
}

/** 导出类接口：同源 Cookie 鉴权，按 Content-Disposition 落盘 */
async function downloadFile(url: string, fallbackName: string): Promise<void> {
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) {
    const payload = response.headers.get('content-type')?.includes('application/json')
      ? await response.json().catch(() => null)
      : null;
    throw new ApiError(payload?.message || '导出失败，请稍后重试', response.status, payload);
  }
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const matched = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const filename = matched ? decodeURIComponent(matched[1].trim()) : fallbackName;
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(href);
}

/** multipart 上传：沿用 Cookie + CSRF，不设置 Content-Type，交给浏览器生成 boundary。 */
async function uploadRequest<T>(url: string, form: FormData, allowRetry = true): Promise<T> {
  const csrf = readCookie('pms_csrf') || csrfToken;
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: csrf ? { 'x-pms-csrf': csrf } : {},
    body: form
  });
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json().catch(() => null) : null;
  if (!response.ok) {
    const error = new ApiError(payload?.message || '上传失败，请稍后重试', response.status, payload);
    if (response.status === 401) window.dispatchEvent(new CustomEvent('pms:unauthorized'));
    if (response.status === 403 && error.code === 'CSRF_FAILED' && allowRetry) {
      const token = await refreshCsrf();
      if (!token) throw new ApiError('安全令牌已失效，请重新登录', 401, { code: 'SESSION_EXPIRED' });
      return uploadRequest<T>(url, form, false);
    }
    throw error;
  }
  return payload as T;
}

function queryOf(params: Record<string, string | number | undefined | null>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

export interface RequirementInput {
  title: string;
  description: string;
  category: string;
  priority: string;
  source: string;
  businessValue: string;
  acceptanceCriteria: string;
  /** 期望完成时间，必填，YYYY-MM-DD */
  expectedDate: string;
  /** 需求文档：上传文件与文档链接二选一，后端以文件优先 */
  docUrl?: string;
  attachment?: { name: string; data: string } | null;
  /** 只保存内容，不进入评审流程 */
  draft?: boolean;
  /** 可选：参考的工控软件版本 */
  softwareVersionId?: number | null;
}

export interface ProjectInput {
  name: string;
  description: string;
  goal: string;
  owner: string;
  priority: string;
  startDate: string;
  endDate: string;
  requirementId?: number | null;
  /** 合并立项：除 requirementId 之外一并转入的项目需求 */
  requirementIds?: number[];
  /** 两步向导第二步的任务分解；不传时后端维持默认生成 4 个一级任务 */
  tasks?: Array<{
    title: string;
    description?: string;
    assignee: string;
    priority: string;
    estimateDays: number;
    startDate: string;
    dueDate: string;
    /** 草稿阶段还没有任务 id，用本数组中的父任务下标表达父子关系（父项必须先于子项提交） */
    parentIndex?: number | null;
  }>;
}

export interface TaskChecklistInput {
  id?: number;
  name: string;
  weight: number;
  isDod?: boolean;
}

export interface TaskInput {
  title: string;
  description: string;
  assignee: string;
  assignees?: string[];
  priority: string;
  estimateDays: number;
  startDate: string;
  dueDate: string;
  parentId?: number | null;
  measureMethod?: MeasureMethod;
  bacHours?: number;
  remainingHours?: number;
  totalCount?: number;
  doneCount?: number;
  dod?: string;
  deliverableType?: string;
  deliverableUrl?: string;
  isCritical?: boolean;
  source?: 'plan' | 'ad_hoc';
  blocked?: boolean;
  blocker?: string;
  checklist?: TaskChecklistInput[];
  dependsOn?: number[];
}

export interface DailyReportItemInput {
  projectId: number;
  taskId?: number | null;
  note: string;
  hours: number;
  remainingAfter?: number | null;
  remainingIncreaseReason?: string;
  checkedItemIds?: number[];
  countDelta?: number;
  entryStatus?: 'in_progress' | 'blocked' | 'apply_complete';
  blockReason?: string;
  blockParty?: string;
  blocker?: string;
  evidence?: DailyReportEvidence[];
}

export interface DailyReportTempTaskInput {
  projectId: number;
  title: string;
  reason: string;
  estimateHours: number;
  assignee: string;
  planDate: string;
}

/** 项目级小结与计划：与个人跨项目小结分开填写，避免重复 */
export interface DailyReportProjectInput {
  projectId: number;
  summary?: string;
  plan?: string;
}

export interface DailyReportInput {
  reportDate: string;
  summary: string;
  completed: string;
  blockers: string;
  nextPlan: string;
  projectIds: number[];
  projects?: DailyReportProjectInput[];
  items?: DailyReportItemInput[];
  nonProject?: DailyReportNonProject[];
  planItems?: DailyReportPlanItem[];
  tempTasks?: DailyReportTempTaskInput[];
  author?: string;
}

export interface IssueInput {
  title: string;
  description: string;
  type: string;
  severity: string;
  owner: string;
  reporter?: string;
  dueDate: string;
  projectId?: number | null;
}

export interface IssueUpdateInput extends Partial<IssueInput> {
  status?: string;
  resolution?: string;
}

export interface SoftwareInput {
  name: string;
  category: string;
  vendor: string;
  currentVersion: string;
  status: string;
  owner: string;
  location: string;
  licenseType: string;
  licenseExpiry: string;
  description: string;
  versionNotes?: string;
}

export interface SoftwareUpdateInput {
  name?: string;
  category?: string;
  vendor?: string;
  status?: string;
  owner?: string;
  location?: string;
  licenseType?: string;
  licenseExpiry?: string | null;
  description?: string;
}

export interface SoftwareVersionInput {
  version: string;
  releaseDate: string;
  notes: string;
  operator?: string;
  risk?: string;
  rollback?: string;
  projectId?: number | null;
}

export interface ReviewFlowNodeInput {
  roleKey: string;
  reviewers: string[];
  skip: boolean;
  skipReason?: string;
}

export interface ReviewFlowInput {
  nodes: ReviewFlowNodeInput[];
  notifiers: string[];
  initiator?: string;
}

export interface ReviewDecisionInput {
  decision: 'approve' | 'reject';
  reviewer: string;
  note?: string;
  checklist?: string[];
  attachment?: { name: string; data: string } | null;
  trial?: Partial<ReviewTrial> | null;
}

export interface VersionPublishInput {
  releaseDate?: string;
  status?: string;
  verify?: string;
  operator?: string;
}

export interface ChangeItemInput {
  type: string;
  payload: Record<string, unknown>;
}

export interface ChangeNodeInput {
  roleKey: string;
  reviewers: string[];
}

export interface ProjectChangeInput {
  reason: string;
  impact?: string;
  notifiers: string[];
  nodes: ChangeNodeInput[];
  items: ChangeItemInput[];
  /** 由需求变更触发的项目变更挂上来源，需求侧可追回跟进的项目变更 */
  requirementChangeId?: number;
}

export interface ChangeDecisionInput {
  decision: 'approve' | 'reject';
  reviewer: string;
  note?: string;
}

export interface RoleInput {
  key?: string;
  label: string;
  description: string;
  dataScope?: DataScope;
  permissions: string[];
}

export interface TeamInput {
  name: string;
  lead?: string;
  description?: string;
  departmentId?: number | null;
}

export interface DepartmentInput {
  name: string;
  lead?: string;
  description?: string;
}

export interface AccountInput {
  name?: string;
  employeeId?: string;
  email?: string;
  roleId?: number;
  extraPermissions?: string[];
  status?: 'active' | 'disabled';
}

/** P1 用户创建/编辑入参（system-admin §S1–S9） */
export interface SystemUserInput {
  name?: string;
  username?: string;
  employeeId?: string;
  email?: string;
  roleId?: number;
  departmentId?: number | null;
  extraPermissions?: string[];
  status?: 'active' | 'disabled';
  passwordMode?: 'generate' | 'manual';
  password?: string;
}

export interface SystemUserQuery {
  keyword?: string;
  roleId?: number | null;
  departmentId?: number | null;
  status?: string;
  page?: number;
  pageSize?: number;
}

export interface MenuInput {
  key?: string;
  parentKey?: string | null;
  label?: string;
  path?: string | null;
  icon?: string;
  groupKey?: string;
  type?: 'group' | 'page' | 'action';
  permissionKeys?: string[];
  permissionMode?: 'any' | 'all';
  sortOrder?: number;
  visible?: boolean;
  status?: 'active' | 'disabled';
  roleIds?: number[];
}

export interface TokenIssueInput {
  name: string;
  scopes: string[];
  expiresInDays?: number;
}


export interface FlowStepInput {
  key: string;
  label: string;
  sequence: number;
  duty: string;
  candidateSource: 'member' | 'projectOwner';
  requiredPermission: string;
  defaultReviewers: string[];
  skippable: boolean;
  active: boolean;
  nodeType: FlowNodeType;
  checklist: string[];
  evidence: { attachmentRequired: string; trial: 'none' | 'required' };
}

export interface RequirementChainInput {
  reviewers: string[];
  skipped?: boolean;
  skipReason?: string;
}

/** 发起顺序评审时要带的链路选择：每个节点一批评审人 + 结论知会人 */
export interface RequirementFlowStartInput {
  chain: RequirementChainInput[];
  notifiers: string[];
}

/** 提交评审 = 建需求 + 立刻按这条链路进入评审中 */
export type RequirementStartInput = RequirementInput & RequirementFlowStartInput;

export type RbacMutation = RbacData & { role?: RoleView; user?: unknown };

/** S1.2：经营（部门）四个页签共用的部门范围参数 */
export type DepartmentScopeQuery = {
  departmentId?: number | string | null;
  includeSub?: boolean;
};

function scopeQuery(params: DepartmentScopeQuery = {}) {
  const query = new URLSearchParams();
  if (params.departmentId) query.set('departmentId', String(params.departmentId));
  if (params.includeSub === false) query.set('includeSub', '0');
  return query;
}

export const api = {
  getOverview: () => request<OverviewData>('/api/overview'),

  getRequirements: (params: { status?: string; q?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.q) query.set('q', params.q);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{ requirements: Requirement[]; counts: RequirementCounts; scopeNote?: string }>(
      `/api/requirements${suffix}`
    );
  },
  getRequirement: (id: number | string) =>
    request<{
      requirement: Requirement;
      mergedWith: RequirementBrief[];
      reviewNodes: RequirementReviewNode[];
      reviewFlow: RequirementFlowStep[];
      notifiers: string[];
      stage: RequirementStage;
      changes: RequirementChange[];
      notes: RequirementNote[];
      activeChangeId: number | null;
    }>(`/api/requirements/${id}`),
  getRequirementReviewConfig: () =>
    request<{
      steps: RequirementFlowStep[];
      statuses: Record<string, { label: string; tone: Tone }>;
      members: { name: string; role: string }[];
    }>('/api/requirements/review-config'),
  saveRequirementDraft: (input: RequirementInput) =>
    request<{ requirement: Requirement }>('/api/requirements', json('POST', { ...input, draft: true })),
  submitRequirementDraft: (input: RequirementStartInput) =>
    request<{ requirement: Requirement; reviewNodes: RequirementReviewNode[] }>(
      '/api/requirements',
      json('POST', input)
    ),
  updateRequirement: (id: number | string, input: RequirementInput & { clearDoc?: boolean }) =>
    request<{ requirement: Requirement }>(`/api/requirements/${id}`, json('PATCH', input)),
  submitRequirement: (id: number | string, input: RequirementFlowStartInput) =>
    request<{ requirement: Requirement; reviewNodes: RequirementReviewNode[] }>(
      `/api/requirements/${id}/submit`,
      json('POST', input)
    ),
  startRequirementReviewFlow: (id: number | string, input: RequirementFlowStartInput) =>
    request<{ requirement: Requirement; reviewNodes: RequirementReviewNode[] }>(
      `/api/requirements/${id}/review-flow`,
      json('POST', input)
    ),
  decideRequirementReviewNode: (
    id: number | string,
    nodeId: number,
    input: { decision: 'approved' | 'rejected'; note?: string; checklist?: string[] }
  ) =>
    request<{ requirement: Requirement; reviewNodes: RequirementReviewNode[] }>(
      `/api/requirements/${id}/review-nodes/${nodeId}/decision`,
      json('POST', input)
    ),
  withdrawRequirement: (id: number | string, input: { reason?: string } = {}) =>
    request<{ requirement: Requirement; reviewNodes: RequirementReviewNode[]; notified: number }>(
      `/api/requirements/${id}/withdraw`,
      json('POST', input)
    ),
  /** 提出人催办当前节点评审人：通道由服务端通知服务分发 */
  remindRequirementReviewers: (id: number | string, input: { channels: string[]; note?: string }) =>
    request<{
      reviewers: string[];
      channels: NotifyChannelResult[];
      notified: number;
      pendingChannels: string[];
    }>(`/api/requirements/${id}/remind`, json('POST', input)),

  /** 提出人发起需求变更：改动内容随评审链一起提交，生效后才写回需求 */
  createRequirementChange: (
    id: number | string,
    input: {
      reason: string;
      title?: string;
      description?: string;
      businessValue?: string;
      acceptanceCriteria?: string;
      category?: string;
      priority?: Priority;
      expectedDate?: string;
      docUrl?: string;
      attachment?: { name: string; size: number; data: string } | null;
      clearDoc?: boolean;
      chain: { reviewers: string[] }[];
      notifiers: string[];
    }
  ) =>
    request<{ requirement: Requirement; changes: RequirementChange[]; activeChangeId: number }>(
      `/api/requirements/${id}/change`,
      json('POST', input)
    ),
  decideRequirementChangeNode: (
    changeId: number,
    nodeId: number,
    input: { decision: 'approved' | 'rejected'; note?: string; checklist?: string[] }
  ) =>
    request<{ requirement: Requirement; changes: RequirementChange[] }>(
      `/api/requirements/changes/${changeId}/nodes/${nodeId}/decision`,
      json('POST', input)
    ),
  withdrawRequirementChange: (changeId: number) =>
    request<{ requirement: Requirement; changes: RequirementChange[] }>(
      `/api/requirements/changes/${changeId}/withdraw`,
      json('POST', {})
    ),

  getRequirementNotes: (id: number | string) =>
    request<{ notes: RequirementNote[] }>(`/api/requirements/${id}/notes`),
  addRequirementNote: (
    id: number | string,
    content: string,
    attachments?: { name: string; data: string; type?: string }[]
  ) =>
    request<{ note: RequirementNote }>(`/api/requirements/${id}/notes`, json('POST', { content, attachments })),
  deleteRequirementNote: (noteId: number) =>
    request<{ ok: boolean }>(`/api/requirements/notes/${noteId}`, json('DELETE', {})),

  addIssueNote: (
    id: number | string,
    content: string,
    attachments?: { name: string; data: string; type?: string }[]
  ) =>
    request<{ note: IssueNote }>(`/api/issues/${id}/notes`, json('POST', { content, attachments })),
  addIssueNoteReply: (issueId: number | string, noteId: number, content: string) =>
    request<{ reply: IssueNoteReply }>(
      `/api/issues/${issueId}/notes/${noteId}/replies`,
      json('POST', { content })
    ),

  addRequirementNoteReply: (reqId: number | string, noteId: number, content: string) =>
    request<{ reply: RequirementNoteReply }>(
      `/api/requirements/${reqId}/notes/${noteId}/replies`,
      json('POST', { content })
    ),

  getMembers: () => request<{ members: MemberDirectoryRow[] }>('/api/members'),
  getDepartments: () =>
    request<{
      departments: { id: number; name: string; parentId: number | null; managerId: number | null; managerName: string | null }[];
    }>('/api/departments'),
  getProjects: (query: ProjectListQuery = {}) => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value === undefined || value === null || String(value) === '') return;
      params.set(key, String(value));
    });
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return request<ProjectListResponse>(`/api/projects${suffix}`);
  },
  getProjectBoard: (query: ProjectListQuery & { limit?: number } = {}) => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value === undefined || value === null || String(value) === '') return;
      params.set(key, String(value));
    });
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return request<ProjectBoardResponse>(`/api/projects/board${suffix}`);
  },
  getDepartmentBoard: (departmentId: number | string, query: Record<string, string | number | undefined> = {}) => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value === undefined || value === null || String(value) === '') return;
      params.set(key, String(value));
    });
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return request<DepartmentBoardResponse>(`/api/board/departments/${departmentId}${suffix}`);
  },
  getBoardProject: (departmentId: number | string, projectId: number | string, includeSub = true) =>
    request<BoardProjectDrill>(
      `/api/board/departments/${departmentId}/projects/${projectId}?includeSub=${includeSub ? 1 : 0}`
    ),
  getManagementCheckins: (query: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value === undefined || value === null || String(value) === '') return;
      params.set(key, String(value));
    });
    return request<{ items: ManagementCheckin[]; total: number; page: number; size: number }>(
      `/api/management-checkins?${params.toString()}`
    );
  },
  createManagementCheckin: (input: {
    projectId: number;
    expectedVersion?: number;
    expectedSnapshot?: string;
    conclusion: 'on_track' | 'at_risk' | 'off_track';
    risks?: string;
    actions?: string;
    nextSteps?: string;
    note?: string;
  }) => request<{ checkin: ManagementCheckin; revision: number; next: unknown }>('/api/management-checkins', json('POST', input)),
  quickCreateProject: (input: ProjectQuickCreateInput) =>
    request<ProjectQuickCreateResponse>('/api/projects/quick', json('POST', input)),
  bulkProjects: (input: {
    ids: number[];
    action: 'set_owner' | 'set_priority' | 'archive' | 'unarchive';
    owner?: string;
    priority?: string;
  }) => request<ProjectBulkResponse>('/api/projects/bulk', json('POST', input)),
  // P2a：默认精简头 + summary（任务树走 /tasks 页签接口）；?full=1 保留一个迭代的完整详情
  getProject: (id: number | string, full = false) =>
    request<ProjectDetailData>(`/api/projects/${id}${full ? '?full=1' : ''}`),
  /** P2 架构验收：任务页签独立接口，详情默认不再背任务树 */
  getProjectTasks: (id: number | string) =>
    request<ProjectTasksPayload>(`/api/projects/${id}/tasks`),
  /** P2e：概览页签最小数据集 */
  getProjectOverview: (id: number | string) =>
    request<ProjectOverviewPayload>(`/api/projects/${id}/overview`),
  /** P2e：交付页签（验收收件箱 + 文档 + 版本） */
  getProjectDelivery: (id: number | string) =>
    request<ProjectDeliveryPayload>(`/api/projects/${id}/delivery`),
  /** P2e：动态页签（统一事件流 / 日报二级视图） */
  getProjectActivity: (
    id: number | string,
    query: { view?: 'all' | 'daily'; types?: string; range?: number | string; person?: string; linked?: boolean | number | string; size?: number; days?: number } = {}
  ) => {
    const params = new URLSearchParams();
    if (query.view) params.set('view', query.view);
    if (query.types) params.set('types', query.types);
    if (query.linked) params.set('linked', '1');
    if (query.range) params.set('range', String(query.range));
    if (query.person) params.set('person', query.person);
    if (query.size) params.set('size', String(query.size));
    if (query.days) params.set('days', String(query.days));
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return request<ProjectActivityPayload>(`/api/projects/${id}/activity${suffix}`);
  },
  createProject: (input: ProjectInput) =>
    request<{ project: Project; initiationApproval?: { id: number; status: string } | null }>(
      '/api/projects',
      json('POST', input)
    ),
  /** S3.2：立项审批被驳回/撤回后由项目负责人重新提交 */
  resubmitProjectInitiation: (id: number | string) =>
    request<{ project: Project; initiation?: import('./types').ProjectInitiationState }>(
      `/api/projects/${id}/initiation`,
      json('POST', {})
    ),
  updateProject: (id: number | string, input: Partial<ProjectInput>) =>
    request<{ project: Project }>(`/api/projects/${id}`, json('PATCH', input)),
  /** S3.8：状态动作统一入口（暂停/恢复/申请结项/中止），执行期权限与二次确认由服务端再校验 */
  transitionProject: (
    id: number | string,
    input: { action: string; reason?: string; expectedVersion?: number }
  ) =>
    request<{
      mode: string;
      action: string;
      project: Project;
      approval?: { id: number; status: string } | null;
      effects?: string[];
      warnings?: string[];
      version: number;
    }>(`/api/projects/${id}/transition`, json('POST', input)),
  getLaunchCheck: (id: number | string) =>
    request<{
      project: Project;
      check: LaunchCheck;
      transitions: Record<string, ProjectStatus[]>;
      startup: ProjectStartupState;
    }>(`/api/projects/${id}/launch-check`),
  launchProject: (id: number | string) =>
    request<{
      project: Project;
      check: LaunchCheck;
      startup: ProjectStartupState;
      notified: number;
      autoConfirmed: number;
      autoLaunched: boolean;
    }>(`/api/projects/${id}/launch`, json('POST', {})),
  confirmProjectStartup: (id: number | string) =>
    request<{
      launched: boolean;
      notified: number;
      startup: ProjectStartupState;
      check: LaunchCheck;
      project: Project;
    }>(`/api/projects/${id}/startup/confirm`, json('POST', {})),
  rejectProjectStartup: (id: number | string, comment: string) =>
    request<{ startup: ProjectStartupState; notified: number; project: Project }>(
      `/api/projects/${id}/startup/reject`,
      json('POST', { comment })
    ),
  withdrawProjectStartup: (id: number | string) =>
    request<{ startup: ProjectStartupState; notified: number; project: Project }>(
      `/api/projects/${id}/startup/withdraw`,
      json('POST', {})
    ),
  remindProjectStartup: (id: number | string, ownerName: string) =>
    request<{ message: string; ownerName: string; notified: number }>(
      `/api/projects/${id}/startup/remind`,
      json('POST', { ownerName })
    ),
  remindProjectChange: (changeId: number) =>
    request<{ message: string; reviewers: string[]; notified: number }>(
      `/api/projects/changes/${changeId}/remind`,
      json('POST', {})
    ),
  getChangeConfig: () =>
    request<{
      roles: { key: string; label: string; sequence: number; duty: string }[];
      itemTypes: Record<string, { label: string }>;
      statuses: Record<string, { label: string; tone: Tone }>;
      lockedStatuses: string[];
      lockHint: string;
    }>('/api/projects/change-config'),
  createChange: (projectId: number | string, input: ProjectChangeInput) =>
    request<ProjectDetailData>(`/api/projects/${projectId}/changes`, json('POST', input)),
  decideChangeNode: (changeId: number, nodeId: number, input: ChangeDecisionInput) =>
    request<ProjectDetailData>(`/api/projects/changes/${changeId}/nodes/${nodeId}/decision`, json('POST', input)),
  withdrawChange: (changeId: number) =>
    request<ProjectDetailData>(`/api/projects/changes/${changeId}/withdraw`, json('POST', {})),
  addProjectDocument: (
    projectId: number | string,
    input: {
      kind: string;
      title: string;
      url?: string;
      note?: string;
      attachment?: { name: string; data: string } | null;
    }
  ) =>
    request<{ document: ProjectDocument; documents: ProjectDocument[] }>(
      `/api/projects/${projectId}/documents`,
      json('POST', input)
    ),
  removeProjectDocument: (projectId: number | string, docId: string) =>
    request<{ documents: ProjectDocument[] }>(`/api/projects/${projectId}/documents/${docId}`, json('DELETE')),
  createTask: (
    projectId: number | string,
    input: TaskInput & { parentId?: number | null }
  ) => request<{ task: Task }>(`/api/projects/${projectId}/tasks`, json('POST', input)),
  updateTask: (id: number, input: TaskInput) =>
    request<{ task: Task }>(`/api/tasks/${id}`, json('PATCH', input)),
  deleteTask: (id: number) => request<{ ok: boolean }>(`/api/tasks/${id}`, json('DELETE')),
  getMilestones: (projectId: number | string) =>
    request<MilestoneListPayload>(`/api/projects/${projectId}/milestones`),
  deriveMilestones: (projectId: number | string) =>
    request<MilestoneListPayload & { created: number; updated: number }>(
      `/api/projects/${projectId}/milestones/derive`,
      json('POST', {})
    ),
  createMilestone: (
    projectId: number | string,
    input: {
      name: string;
      dueDate?: string;
      description?: string;
      owner?: string;
      weight?: number;
      confidence?: string;
      note?: string;
    }
  ) =>
    request<{ milestone: ProjectMilestone }>(
      `/api/projects/${projectId}/milestones`,
      json('POST', input)
    ),
  updateMilestone: (
    projectId: number | string,
    milestoneId: number,
    input: Partial<{
      name: string;
      dueDate: string | null;
      description: string;
      owner: string;
      weight: number;
      confidence: string;
      note: string;
    }>
  ) =>
    request<{ milestone: ProjectMilestone }>(
      `/api/projects/${projectId}/milestones/${milestoneId}`,
      json('PATCH', input)
    ),
  deleteMilestone: (projectId: number | string, milestoneId: number) =>
    request<{ deleted: boolean; milestone: ProjectMilestone | null }>(
      `/api/projects/${projectId}/milestones/${milestoneId}`,
      json('DELETE')
    ),
  getMilestoneCheckpoints: (projectId: number | string, milestoneId: number) =>
    request<{ items: MilestoneCheckpoint[]; total: number }>(
      `/api/projects/${projectId}/milestones/${milestoneId}/checkpoints`
    ),
  addMilestoneCheckpoint: (
    projectId: number | string,
    milestoneId: number,
    input: { result: string; confidence?: string; note?: string; actions?: string; source?: string }
  ) =>
    request<{ checkpoint: MilestoneCheckpoint; milestone: ProjectMilestone }>(
      `/api/projects/${projectId}/milestones/${milestoneId}/checkpoints`,
      json('POST', input)
    ),
  getStatusUpdates: (projectId: number | string, scope: 'latest' | 'history' = 'latest') =>
    request<
      ProjectStatusUpdatePayload | { items: ProjectStatusUpdate[]; total: number; window: ProjectStatusUpdatePayload['window'] }
    >(`/api/projects/${projectId}/status-updates?scope=${scope}`),
  saveStatusUpdate: (
    projectId: number | string,
    input: { state: string; summary: string; risks?: string; nextSteps?: string; periodStart?: string }
  ) =>
    request<ProjectStatusUpdatePayload>(
      `/api/projects/${projectId}/status-updates`,
      json('POST', input)
    ),
  getProjectMetrics: (projectId: number | string) =>
    request<ProjectMetrics>(`/api/projects/${projectId}/metrics`),
  getProjectSnapshots: (projectId: number | string, params: { from?: string; to?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{ snapshots: ProjectSnapshot[] }>(`/api/projects/${projectId}/snapshots${suffix}`);
  },
  applyTaskComplete: (id: number, evidence: DailyReportEvidence[]) =>
    request<{ acceptance: TaskAcceptance; task: Task }>(
      `/api/tasks/${id}/apply-complete`,
      json('POST', { evidence })
    ),

  /* ---------- 阶段二：挣值 / 日报审阅 / 变更 / 预警 ---------- */

  getEarnedValue: (projectId: number | string, date?: string) => {
    const suffix = date ? `?date=${date}` : '';
    return request<{ earned: EarnedValue }>(`/api/projects/${projectId}/earned-value${suffix}`);
  },
  getEarnedSeries: (projectId: number | string, params: { from?: string; to?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<EarnedSeries>(`/api/projects/${projectId}/earned-series${suffix}`);
  },
  getProjectCockpit: (projectId: number | string) =>
    request<ProjectCockpitData>(`/api/projects/${projectId}/cockpit`),

  getReviewBoard: (params: { date?: string; projectId?: number | string } = {}) => {
    const query = new URLSearchParams();
    if (params.date) query.set('date', params.date);
    if (params.projectId) query.set('projectId', String(params.projectId));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<ReviewBoard>(`/api/reviews${suffix}`);
  },
  decideReviewItems: (input: { itemIds: number[]; action: ReviewAction; comment?: string }) =>
    request<{ updated: number; action: ReviewAction; reviewResult: string }>(
      '/api/reviews/decision',
      json('POST', input)
    ),

  getTempTasks: (params: { status?: string; projectId?: number | string } = {}) => {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.projectId) query.set('projectId', String(params.projectId));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{ tempTasks: TempTask[] }>(`/api/temp-tasks${suffix}`);
  },
  decideTempTask: (id: number, input: { result: 'approved' | 'rejected'; note?: string }) =>
    request<{ status: 'approved' | 'rejected'; taskId?: number }>(
      `/api/temp-tasks/${id}/decision`,
      json('POST', input)
    ),

  getBaselineChanges: (params: { status?: string; projectId?: number | string } = {}) => {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.projectId) query.set('projectId', String(params.projectId));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{ changes: BaselineChange[] }>(`/api/baseline-changes${suffix}`);
  },
  createBaselineChange: (input: {
    projectId: number;
    taskId?: number | null;
    reason: string;
    bacAfter: number;
    remainingAfter?: number | null;
  }) => request<{ change: BaselineChange }>('/api/baseline-changes', json('POST', input)),
  decideBaselineChange: (id: number, input: { result: 'approved' | 'rejected'; note?: string }) =>
    request<{ status: 'approved' | 'rejected' }>(
      `/api/baseline-changes/${id}/decision`,
      json('POST', input)
    ),

  getAlerts: (params: { status?: string; level?: string; projectId?: number | string } = {}) => {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.level) query.set('level', params.level);
    if (params.projectId) query.set('projectId', String(params.projectId));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{ alerts: Alert[]; summary: AlertSummary }>(`/api/alerts${suffix}`);
  },
  runAlerts: (date?: string) =>
    request<AlertRunResult>('/api/alerts/run', json('POST', date ? { date } : {})),
  handleAlert: (id: number, input: { action: 'handled' | 'accepted' | 'false_positive'; note?: string }) =>
    request<{ id: number; status: string }>(`/api/alerts/${id}/handle`, json('POST', input)),

  decideAcceptance: (id: number, input: { result: 'approved' | 'returned'; reason?: string }) =>
    request<{ acceptance: TaskAcceptance; task: Task; autoCompleted: unknown }>(
      `/api/acceptances/${id}/decision`,
      json('POST', input)
    ),
  getAppConfig: () =>
    request<{ config: Record<string, unknown>; measureMethods: Record<string, string> }>('/api/config'),
  updateAppConfig: (input: Record<string, unknown>) =>
    request<{ config: Record<string, unknown> }>('/api/config', json('PUT', input)),
  runSnapshot: (date?: string) =>
    request<{ date: string; tasks: number; projects: number }>(
      '/api/snapshots/run',
      json('POST', date ? { date } : {})
    ),

  getIssues: (
    params: {
      status?: string;
      q?: string;
      projectId?: number | string;
      departmentId?: number;
      verifier?: string;
      slaStatus?: string;
      overdue?: boolean;
    } = {}
  ) => {
    const query = new URLSearchParams();
    if (params.status && params.status !== 'all') query.set('status', params.status);
    if (params.q) query.set('q', params.q);
    if (params.projectId) query.set('projectId', String(params.projectId));
    if (params.departmentId) query.set('departmentId', String(params.departmentId));
    if (params.verifier) query.set('verifier', params.verifier);
    if (params.slaStatus) query.set('slaStatus', params.slaStatus);
    if (params.overdue) query.set('overdue', '1');
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{
      issues: Issue[];
      counts: IssueCounts;
      switches?: { issue: boolean; sla: boolean; im: boolean; autoclose: boolean };
      scopeNote?: string;
    }>(`/api/issues${suffix}`);
  },
  getIssue: (id: number | string) =>
    request<{
      issue: Issue;
      notes: IssueNote[];
      events: IssueEvent[];
      evidences: IssueEvidence[];
      sla: IssueSlaView;
      actions: IssueAction[];
      verifierOptions: string[];
      permissions: Record<string, boolean>;
    }>(`/api/issues/${id}`),
  createIssue: (input: IssueInput) => request<{ issue: Issue }>('/api/issues', json('POST', input)),
  updateIssue: (id: number | string, input: IssueUpdateInput) =>
    request<{ issue: Issue; applied?: boolean; actions?: IssueAction[] }>(
      `/api/issues/${id}`,
      json('PATCH', input)
    ),
  deleteIssue: (id: number | string) => request<{ ok: boolean }>(`/api/issues/${id}`, json('DELETE')),
  /** P1.5 统一状态动作 */
  transitionIssue: (
    id: number | string,
    input: {
      action: IssueAction;
      expectedStatus?: IssueStatus;
      resolution?: string;
      closeReason?: IssueCloseReason;
      reason?: string;
      note?: string;
      evidenceIds?: number[];
    }
  ) =>
    request<{ issue: Issue; applied: boolean; effects: string[]; actions: IssueAction[] }>(
      `/api/issues/${id}/transition`,
      json('POST', input)
    ),
  addIssueEvidence: (
    id: number | string,
    input: { fileName: string; data: string; kind: IssueEvidenceKind; note?: string; mimeType?: string }
  ) =>
    request<{ evidence: IssueEvidence; duplicate: boolean; evidenceCount: number }>(
      `/api/issues/${id}/evidences`,
      json('POST', input)
    ),
  deleteIssueEvidence: (id: number | string, evidenceId: number) =>
    request<{ ok: boolean; evidenceCount: number }>(
      `/api/issues/${id}/evidences/${evidenceId}`,
      json('DELETE')
    ),
  getIssueSlaSummary: (params: { departmentId?: number; projectId?: number; severity?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.departmentId) query.set('departmentId', String(params.departmentId));
    if (params.projectId) query.set('projectId', String(params.projectId));
    if (params.severity) query.set('severity', params.severity);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{
      counts: IssueCounts;
      response: { avgMinutes: number; breached: number; rate: number };
      resolve: { avgHours: number; breached: number; rate: number };
      bySeverity: { severity: string; active: number; breached: number }[];
      topOverdue: {
        id: number;
        code: string;
        title: string;
        owner: string;
        severity: string;
        status: string;
        slaStatus: string;
        resolveDueAt: string | null;
      }[];
    }>(`/api/issues/sla/summary${suffix}`);
  },
  getProjectMembers: (projectId: number | string) =>
    request<{
      members: {
        id: number;
        userName: string;
        role: string;
        roleLabel: string;
        accountStatus?: string | null;
      }[];
      candidates: { name: string; employeeId?: string }[];
      testLeads: string[];
      canManage: boolean;
    }>(`/api/projects/${projectId}/members`),
  addProjectMember: (projectId: number | string, input: { userName: string; role?: string }) =>
    request<{ members: unknown[] }>(`/api/projects/${projectId}/members`, json('POST', input)),
  updateProjectMember: (projectId: number | string, memberId: number, role: string) =>
    request<{ members: unknown[] }>(
      `/api/projects/${projectId}/members/${memberId}`,
      json('PATCH', { role })
    ),
  removeProjectMember: (projectId: number | string, memberId: number) =>
    request<{ members: unknown[] }>(`/api/projects/${projectId}/members/${memberId}`, json('DELETE')),

  getSoftware: (params: { status?: string; category?: string; q?: string; project?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.status && params.status !== 'all') query.set('status', params.status);
    if (params.category && params.category !== 'all') query.set('category', params.category);
    if (params.q) query.set('q', params.q);
    if (params.project) query.set('project', String(params.project));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{ software: ControlSoftware[]; counts: SoftwareCounts; scopeNote?: string }>(
      `/api/software${suffix}`
    );
  },
  /** 需求表单下拉专用：软件列表 + 每个软件的版本；all=true 时取全量候选（需录入需求权限） */
  getSoftwareOptions: (all = false) =>
    request<{
      software: {
        id: number;
        code: string;
        name: string;
        currentVersion: string;
        versions: { id: number; version: string; status: string; releaseDate: string; releasedAt: string | null }[];
      }[];
    }>(`/api/software/options${all ? '?scope=all' : ''}`),
  getSoftwareDetail: (id: number | string) =>
    request<{ software: ControlSoftware }>(`/api/software/${id}`),
  createSoftware: (input: SoftwareInput) =>
    request<{ software: ControlSoftware }>('/api/software', json('POST', input)),
  updateSoftware: (id: number | string, input: SoftwareUpdateInput) =>
    request<{ software: ControlSoftware }>(`/api/software/${id}`, json('PATCH', input)),
  submitSoftwareVersion: (id: number | string, input: SoftwareVersionInput) =>
    request<{ software: ControlSoftware }>(`/api/software/${id}/versions`, json('POST', input)),
  getReviewConfig: () => request<ReviewConfig>('/api/software/review-config'),
  startReviewFlow: (id: number | string, versionId: number, input: ReviewFlowInput) =>
    request<{ software: ControlSoftware }>(
      `/api/software/${id}/versions/${versionId}/review-flow`,
      json('POST', input)
    ),
  decideReviewNode: (reviewId: number, nodeId: number, input: ReviewDecisionInput) =>
    request<{ software: ControlSoftware }>(
      `/api/software/reviews/${reviewId}/nodes/${nodeId}/decision`,
      json('POST', input)
    ),
  publishSoftwareVersion: (id: number | string, versionId: number, input: VersionPublishInput) =>
    request<{ software: ControlSoftware }>(
      `/api/software/${id}/versions/${versionId}/publish`,
      json('POST', input)
    ),
  deleteSoftwareVersion: (id: number | string, versionId: number) =>
    request<{ ok: boolean }>(`/api/software/${id}/versions/${versionId}`, json('DELETE')),
  deleteSoftware: (id: number | string) =>
    request<{ ok: boolean }>(`/api/software/${id}`, json('DELETE')),

  /* ---------------- P5 制品、发布、设备、覆盖 ---------------- */
  getVersionArtifacts: (softwareId: number | string, versionId: number | string) =>
    request<ArtifactsPayload>(`/api/software/${softwareId}/versions/${versionId}/artifacts`),
  uploadVersionArtifact: (
    softwareId: number | string,
    versionId: number | string,
    file: File,
    fields: {
      platform: string;
      artifactType: string;
      signature?: string;
      signatureAlgo?: string;
      signerKeyId?: string;
      clientSha256?: string;
    }
  ) => {
    const form = new FormData();
    form.append('file', file);
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== '') form.append(key, String(value));
    }
    return uploadRequest<{ artifact: P5Artifact }>(
      `/api/software/${softwareId}/versions/${versionId}/artifacts`,
      form
    );
  },
  verifyArtifact: (id: number) =>
    request<{ artifact: P5Artifact }>(`/api/artifacts/${id}/verify`, json('POST', {})),
  deleteArtifact: (id: number, hard = false) =>
    request<{ ok: boolean; artifact: P5Artifact }>(
      `/api/artifacts/${id}${hard ? '?hard=1' : ''}`,
      json('DELETE')
    ),
  artifactDownloadUrl: (id: number) => `/api/artifacts/${id}/download`,

  getUpgradeReleases: (params: {
    softwareId?: number;
    status?: string;
    channel?: string;
    platform?: string;
    q?: string;
    page?: number;
    size?: number;
  } = {}) => request<ReleaseListPayload>(`/api/upgrade/releases${queryOf(params)}`),
  getUpgradeRelease: (id: number | string) =>
    request<ReleaseDetailPayload>(`/api/upgrade/releases/${id}`),
  createUpgradeRelease: (input: {
    softwareId: number;
    versionId: number;
    artifactId: number;
    platform: string;
    channel: string;
    strategy: string;
    rolloutConfig?: Record<string, unknown>;
    rolloutPercent?: number;
    minVersion?: string;
    releaseNotes?: string;
    mandatory?: boolean;
  }) => request<ReleaseDetailPayload>('/api/upgrade/releases', json('POST', input)),
  updateUpgradeRelease: (id: number | string, input: Record<string, unknown>) =>
    request<ReleaseDetailPayload>(`/api/upgrade/releases/${id}`, json('PATCH', input)),
  submitUpgradeRelease: (id: number | string, input: Record<string, unknown> = {}) =>
    request<{ release: UpgradeRelease; approval: { id: number } }>(
      `/api/upgrade/releases/${id}/submit`,
      json('POST', input)
    ),
  preflightUpgradeRelease: (input: {
    softwareId: number;
    versionId: number;
    artifactId: number;
    platform?: string;
    channel?: string;
    projectId?: number | null;
  }) =>
    request<{
      gate: import('./upgrade-types').UpgradeGate;
      projectId: number | null;
      version: { id: number; version: string; status: string };
      artifact: { id: number; fileName: string; platform: string; status: string; signed: boolean };
    }>('/api/upgrade/releases/preflight', json('POST', input)),
  deployUpgradeRelease: (
    id: number | string,
    input: { override?: boolean; overrideReason?: string } = {}
  ) => request<{ release: UpgradeRelease }>(`/api/upgrade/releases/${id}/deploy`, json('POST', input)),
  rolloutUpgradeRelease: (
    id: number | string,
    input: { percent: number; reason?: string }
  ) => request<{ release: UpgradeRelease }>(`/api/upgrade/releases/${id}/rollout`, json('POST', input)),
  pauseUpgradeRelease: (id: number | string, input: { reason?: string } = {}) =>
    request<{ release: UpgradeRelease }>(`/api/upgrade/releases/${id}/pause`, json('POST', input)),
  resumeUpgradeRelease: (id: number | string, input: { reason?: string } = {}) =>
    request<{ release: UpgradeRelease }>(`/api/upgrade/releases/${id}/resume`, json('POST', input)),
  rollbackUpgradeRelease: (
    id: number | string,
    input: { targetReleaseId: number; reason?: string }
  ) => request<{ release: UpgradeRelease }>(`/api/upgrade/releases/${id}/rollback`, json('POST', input)),
  withdrawUpgradeRelease: (id: number | string, input: { reason?: string } = {}) =>
    request<{ release: UpgradeRelease }>(`/api/upgrade/releases/${id}/withdraw`, json('POST', input)),

  getUpgradeDevices: (params: {
    softwareId?: number;
    status?: string;
    channel?: string;
    platform?: string;
    groupId?: number;
    presence?: string;
    q?: string;
    page?: number;
    size?: number;
  } = {}) => request<DeviceListPayload>(`/api/upgrade/devices${queryOf(params)}`),
  getUpgradeDevice: (id: number | string) => request<DeviceDetailPayload>(`/api/upgrade/devices/${id}`),
  createUpgradeDevice: (input: {
    softwareId: number;
    deviceKey: string;
    name?: string;
    platform: string;
    channel?: string;
    location?: string;
    departmentId?: number | null;
    groupId?: number | null;
    notes?: string;
  }) => request<DeviceDetailPayload>('/api/upgrade/devices', json('POST', input)),
  updateUpgradeDevice: (id: number | string, input: Record<string, unknown>) =>
    request<DeviceDetailPayload>(`/api/upgrade/devices/${id}`, json('PATCH', input)),
  issueEnrollmentToken: (id: number | string) =>
    request<{ enrollmentToken: string; tokenPrefix: string; expiresAt: string }>(
      `/api/upgrade/devices/${id}/enrollment-token`,
      json('POST', {})
    ),
  revokeDeviceTokens: (id: number | string, input: { tokenId?: number; kind?: string; reason?: string } = {}) =>
    request<{ revoked: number }>(`/api/upgrade/devices/${id}/tokens/revoke`, json('POST', input)),
  getDeviceGroups: () => request<{ groups: DeviceGroup[] }>('/api/upgrade/device-groups'),
  createDeviceGroup: (input: {
    key: string;
    name: string;
    description?: string;
    ruleType: string;
    rule?: Record<string, unknown>;
  }) => request<{ group: DeviceGroup }>('/api/upgrade/device-groups', json('POST', input)),
  updateDeviceGroup: (id: number, input: Record<string, unknown>) =>
    request<{ group: DeviceGroup }>(`/api/upgrade/device-groups/${id}`, json('PATCH', input)),
  getReleaseCoverage: (id: number | string) =>
    request<CoveragePayload>(`/api/upgrade/releases/${id}/coverage`),

  getDailyReports: (params: { scope?: 'mine' | 'review' | 'department'; departmentId?: number; includeSub?: boolean } = {}) => {
    const query = new URLSearchParams();
    if (params.scope) query.set('scope', params.scope);
    if (params.departmentId) query.set('departmentId', String(params.departmentId));
    if (params.includeSub === false) query.set('includeSub', '0');
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<DailyReportsPayload>(`/api/daily-reports${suffix}`);
  },
  getDepartmentDailySummary: (params: { from: string; to: string; departmentId?: number; includeSub?: boolean }) => {
    const query = new URLSearchParams({ from: params.from, to: params.to });
    if (params.departmentId) query.set('departmentId', String(params.departmentId));
    if (params.includeSub === false) query.set('includeSub', '0');
    return request<DepartmentDailySummary>(`/api/daily-reports/department-summary?${query.toString()}`);
  },
  exportDepartmentDaily: (params: { from: string; to: string; departmentId?: number; includeSub?: boolean }) => {
    const query = new URLSearchParams({ from: params.from, to: params.to });
    if (params.departmentId) query.set('departmentId', String(params.departmentId));
    if (params.includeSub === false) query.set('includeSub', '0');
    return downloadFile(`/api/daily-reports/export?${query.toString()}`, `daily-reports-${params.from}-${params.to}.csv`);
  },
  getDailyReport: (id: number | string) =>
    request<{ report: DailyReport; projects: DailyReportDetailSection[] }>(
      `/api/daily-reports/${id}`
    ),
  previewDailyReport: (input: { reportDate: string; projectIds: number[] }) =>
    request<DailyReportDraft>('/api/daily-reports/preview', json('POST', input)),
  createDailyReport: (input: DailyReportInput) =>
    request<{ report: DailyReport }>('/api/daily-reports', json('POST', input)),
  updateDailyReport: (id: number | string, input: DailyReportInput) =>
    request<{ report: DailyReport }>(`/api/daily-reports/${id}`, json('PATCH', input)),
  submitDailyReport: (id: number | string) =>
    request<{
      report: DailyReport;
      effects: {
        projectId: number;
        projectName: string;
        progressBefore: number;
        progressAfter: number;
        changed: boolean;
      }[];
      autoCompleted: { projectId: number; projectName: string; releaseHint: string }[] | null;
      makeup?: DailyMakeupHint | null;
      department?: { id: number; name: string } | null;
    }>(`/api/daily-reports/${id}/submit`, json('POST')),
  deleteDailyReport: (id: number | string) =>
    request<{ ok: boolean }>(`/api/daily-reports/${id}`, json('DELETE')),
  getProjectDailyCoverage: (
    projectId: number | string,
    params: { from?: string; to?: string } = {}
  ) => {
    const query = new URLSearchParams({ projectId: String(projectId) });
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    return request<DailyCoverage>(`/api/daily-reports/coverage?${query.toString()}`);
  },
  /** 项目日报页签：项目成员某天提交的日报及项目级小结/计划 */
  getProjectDailyReports: (projectId: number | string, date: string) =>
    request<ProjectDailyReportDay>(
      `/api/projects/${projectId}/daily-reports?date=${encodeURIComponent(date)}`
    ),

  /* ---------------- P3 周报 ---------------- */
  getWeeklyReports: (
    params: {
      scope?: 'mine' | 'project' | 'department';
      projectId?: number | string;
      departmentId?: number | string;
      periodKey?: string;
      status?: string;
      page?: number;
      size?: number;
    } = {}
  ) => {
    const query = new URLSearchParams();
    if (params.scope) query.set('scope', params.scope);
    if (params.projectId) query.set('projectId', String(params.projectId));
    if (params.departmentId) query.set('departmentId', String(params.departmentId));
    if (params.periodKey) query.set('periodKey', params.periodKey);
    if (params.status) query.set('status', params.status);
    if (params.page) query.set('page', String(params.page));
    if (params.size) query.set('size', String(params.size));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<WeeklyReportsPayload>(`/api/weekly-reports${suffix}`);
  },
  getWeeklyReport: (id: number | string, revision?: number) =>
    request<WeeklyReportDetailPayload>(
      `/api/weekly-reports/${id}${revision ? `?revision=${revision}` : ''}`
    ),
  getWeeklyPendingConfirmations: () =>
    request<WeeklyPendingPayload>('/api/weekly-reports/pending-confirmations'),
  generateWeeklyReport: (input: { projectId: number; periodKey?: string; periodStart?: string }) =>
    request<{ result: string; report: WeeklyReportDetailPayload['report'] }>(
      '/api/weekly-reports/generate',
      json('POST', input)
    ),
  regenerateWeeklyReport: (
    id: number | string,
    input: { reason: string; expectedRevision?: number }
  ) =>
    request<WeeklyReportDetailPayload>(
      `/api/weekly-reports/${id}/regenerate`,
      json('POST', input)
    ),
  updateWeeklyNarrative: (
    id: number | string,
    input: { summary?: string; nextPlan?: string; risksNarrative?: string; expectedRevision?: number }
  ) => request<WeeklyReportDetailPayload>(`/api/weekly-reports/${id}`, json('PATCH', input)),
  publishWeeklyReport: (id: number | string, expectedRevision?: number) =>
    request<WeeklyReportDetailPayload>(
      `/api/weekly-reports/${id}/publish`,
      json('POST', { expectedRevision })
    ),
  // 确认接口返回 { result, report, confirmProgress }；页面据 report.status 区分「等待锁定」与「等待其他责任人」
  confirmWeeklyReport: (id: number | string, input: { revision: number; note?: string }) =>
    request<{
      result: 'confirmed' | 'already';
      report: WeeklyReportDetailPayload['report'];
      confirmProgress: WeeklyReportDetailPayload['report']['confirmProgress'];
    }>(`/api/weekly-reports/${id}/confirm`, json('POST', input)),
  objectWeeklyReport: (
    id: number | string,
    input: { revision: number; itemId?: number | null; reason: string }
  ) => request<WeeklyReportDetailPayload>(`/api/weekly-reports/${id}/object`, json('POST', input)),
  resolveWeeklyObjection: (
    id: number | string,
    objectionId: number,
    input: { status: 'accepted' | 'rejected'; resolution: string }
  ) =>
    request<WeeklyReportDetailPayload>(
      `/api/weekly-reports/${id}/objections/${objectionId}/resolve`,
      json('POST', input)
    ),
  lockWeeklyReport: (id: number | string, expectedRevision?: number) =>
    request<WeeklyReportDetailPayload>(
      `/api/weekly-reports/${id}/lock`,
      json('POST', { expectedRevision })
    ),
  reopenWeeklyReport: (
    id: number | string,
    input: { reason: string; regenerate?: boolean }
  ) => request<WeeklyReportDetailPayload>(`/api/weekly-reports/${id}/reopen`, json('POST', input)),
  remindWeeklyReport: (id: number | string) =>
    request<{ ok: boolean; reminded?: number }>(`/api/weekly-reports/${id}/remind`, json('POST')),
  exportWeeklyReport: (id: number | string, format: 'md' | 'csv', filename: string) =>
    downloadFile(`/api/weekly-reports/${id}/export?format=${format}`, filename),
  getProjectReportPeriods: (projectId: number | string, count = 6) =>
    request<ProjectReportPeriodsPayload>(`/api/projects/${projectId}/report-periods?count=${count}`),

  getNotifications: (params: { recipient?: string; unread?: boolean; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.recipient) query.set('recipient', params.recipient);
    if (params.unread) query.set('unread', '1');
    if (params.limit) query.set('limit', String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{ notifications: AppNotification[]; unread: number; total: number }>(
      `/api/notifications${suffix}`
    );
  },
  markNotificationRead: (id: number) =>
    request<{ notification: AppNotification; unread: number }>(
      `/api/notifications/${id}/read`,
      json('POST')
    ),
  markAllNotificationsRead: () =>
    request<{ unread: number }>('/api/notifications/read-all', json('POST')),

  getSession: () => request<SessionData>('/api/session'),
  login: (input: { username: string; password: string; remember?: boolean }) =>
    request<LoginResult>('/api/auth/login', json('POST', input)),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', json('POST')),
  getMe: () =>
    request<{ user: AuthUser; session: AuthSessionInfo }>('/api/auth/me'),
  changePassword: (input: { currentPassword: string; newPassword: string }) =>
    request<{ ok: boolean; user: AuthUser; session: AuthSessionInfo }>(
      '/api/auth/change-password',
      json('POST', input)
    ),
  getMenus: () => request<{ menus: MenuNode[] }>('/api/menus'),
  switchWorkspace: (teamId: number) =>
    request<{ ok: boolean; workspace: Workspace }>('/api/session/workspace', json('POST', { teamId })),
  getSessionInbox: () => request<SessionInbox>('/api/session/inbox'),

  getRbac: () => request<RbacData & { actor: SessionData['actor'] }>('/api/system/rbac'),
  createRole: (input: RoleInput) => request<RbacMutation>('/api/system/roles', json('POST', input)),
  updateRole: (id: number, input: Partial<RoleInput>) =>
    request<RbacMutation>(`/api/system/roles/${id}`, json('PATCH', input)),
  deleteRole: (id: number) => request<RbacData>(`/api/system/roles/${id}`, json('DELETE')),
  createUser: (input: AccountInput) => request<RbacMutation>('/api/system/users', json('POST', input)),
  updateUser: (id: number, input: AccountInput) =>
    request<RbacData>(`/api/system/users/${id}`, json('PATCH', input)),
  deleteUser: (id: number) => request<RbacData>(`/api/system/users/${id}`, json('DELETE')),

  getTeam: () => request<TeamData>('/api/team/members'),
  createTeam: (input: TeamInput) => request<TeamData>('/api/team/teams', json('POST', input)),
  updateTeam: (id: number, input: Partial<TeamInput>) =>
    request<TeamData>(`/api/team/teams/${id}`, json('PATCH', input)),
  deleteTeam: (id: number) => request<TeamData>(`/api/team/teams/${id}`, json('DELETE')),
  addTeamMember: (teamId: number, input: { userId: number; position?: string }) =>
    request<TeamData>(`/api/team/teams/${teamId}/members`, json('POST', input)),
  updateTeamMember: (membershipId: number, position: string) =>
    request<TeamData>(`/api/team/members/${membershipId}`, json('PATCH', { position })),
  removeTeamMember: (membershipId: number) => request<TeamData>(`/api/team/members/${membershipId}`, json('DELETE')),
  createDepartment: (input: DepartmentInput) => request<TeamData>('/api/team/departments', json('POST', input)),
  updateDepartment: (id: number, input: Partial<DepartmentInput>) =>
    request<TeamData>(`/api/team/departments/${id}`, json('PATCH', input)),
  deleteDepartment: (id: number) => request<TeamData>(`/api/team/departments/${id}`, json('DELETE')),
  getTeamCockpit: (params: DepartmentScopeQuery = {}) => {
    const query = scopeQuery(params).toString();
    return request<TeamCockpitData>(`/api/team/cockpit${query ? `?${query}` : ''}`);
  },

  /* ---------- 阶段三：健康度 / 管理视图 / 日报待办 ---------- */
  getHealthOverview: (date?: string, scope: DepartmentScopeQuery = {}) => {
    const query = scopeQuery(scope);
    if (date) query.set('date', date);
    return request<HealthOverview>(`/api/health/overview${query.toString() ? `?${query.toString()}` : ''}`);
  },
  getProjectHealth: (projectId: number | string, date?: string) =>
    request<{ health: ProjectHealth }>(
      `/api/projects/${projectId}/health${date ? `?date=${date}` : ''}`
    ),
  runHealth: (date: string) =>
    request<{ date: string; count: number; results: unknown[] }>('/api/health/run', json('POST', { date })),
  saveHealthNote: (projectId: number | string, input: { deviation: string; mitigation: string }) =>
    request<{ note: unknown; health: ProjectHealth }>(
      `/api/projects/${projectId}/health-note`,
      json('PUT', input)
    ),
  getManagementOverview: (date?: string, scope: DepartmentScopeQuery = {}) => {
    const query = scopeQuery(scope);
    if (date) query.set('date', date);
    return request<{ date: string; health: HealthOverview; dataQuality: DataQualityData; changes: ChangesRisksData }>(
      `/api/management/overview${query.toString() ? `?${query.toString()}` : ''}`
    );
  },
  getResourceLoad: (params: { from?: string; to?: string } & DepartmentScopeQuery = {}) => {
    const query = scopeQuery(params);
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    return request<ResourceLoadData>(`/api/management/resources${query.toString() ? `?${query.toString()}` : ''}`);
  },
  getEffortMix: (params: { from?: string; to?: string } & DepartmentScopeQuery = {}) => {
    const query = scopeQuery(params);
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    return request<EffortMixData>(`/api/management/effort-mix${query.toString() ? `?${query.toString()}` : ''}`);
  },
  getDataQuality: (date?: string, scope: DepartmentScopeQuery = {}) => {
    const query = scopeQuery(scope);
    if (date) query.set('date', date);
    return request<DataQualityData>(`/api/management/data-quality${query.toString() ? `?${query.toString()}` : ''}`);
  },
  getChangesRisks: (scope: DepartmentScopeQuery = {}) => {
    const query = scopeQuery(scope).toString();
    return request<ChangesRisksData>(`/api/management/changes-risks${query ? `?${query}` : ''}`);
  },

  getProjectRetrospective: (projectId: number, asOf?: string) =>
    request<{ retrospective: RetrospectiveData }>(
      `/api/projects/${projectId}/retrospective${asOf ? `?asOf=${asOf}` : ''}`
    ),
  getNotifyChannels: () => request<NotifyChannelStatus>('/api/notifications/channels'),

  getFlows: () => request<FlowsData>('/api/system/flows'),
  updateFlow: (flowKey: string, steps: FlowStepInput[]) =>
    request<{ flow: FlowView; flows: FlowView[] }>(`/api/system/flows/${flowKey}`, json('PATCH', { steps })),
  resetFlow: (flowKey: string) =>
    request<{ flow: FlowView; flows: FlowView[] }>(`/api/system/flows/${flowKey}/reset`, json('POST')),

  /* ---------- P1 系统管理：用户 ---------- */
  listSystemUsers: (query: SystemUserQuery = {}) => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && String(value) !== '') params.set(key, String(value));
    });
    const suffix = params.toString();
    return request<{
      items: SystemUserRowV2[];
      total: number;
      page: number;
      pageSize: number;
      roles: RoleView[];
      counts: { total: number; active: number; disabled: number; withRole: number; withoutRole: number; newThisMonth: number };
    }>(`/api/system/users${suffix ? `?${suffix}` : ''}`);
  },
  getSystemUser: (id: number) => request<UserDetailPayload>(`/api/system/users/${id}`),
  createSystemUser: (input: SystemUserInput) =>
    request<{ user: SystemUserRowV2; initialPassword: string }>('/api/system/users', json('POST', input)),
  updateSystemUser: (id: number, input: SystemUserInput) =>
    request<{ user: SystemUserRowV2 }>(`/api/system/users/${id}`, json('PATCH', input)),
  resetUserPassword: (id: number, input: { mode: 'generate' | 'manual'; password?: string }) =>
    request<{
      ok: boolean;
      userId: number;
      initialPassword?: string;
      mustChangePassword: boolean;
      sessionsRevoked: number;
      tokensRevoked: number;
    }>(`/api/system/users/${id}/reset-password`, json('POST', input)),
  getUserImpact: (id: number) =>
    request<{ impact: UserImpact; blocking: boolean }>(`/api/system/users/${id}/impact`),
  setUserStatus: (
    id: number,
    input: { status: 'active' | 'disabled'; reason?: string; transferTo?: number | null; force?: boolean }
  ) => request<{ user: SystemUserRowV2; status: string }>(`/api/system/users/${id}/status`, json('POST', input)),
  offboardUser: (id: number, input: { transferTo: number; reason?: string; scope?: string[] }) =>
    request<{ user: SystemUserRowV2; transferred: unknown; sessionsRevoked: number; tokensRevoked: number }>(
      `/api/system/users/${id}/offboard`,
      json('POST', input)
    ),
  deleteSystemUser: (id: number) => request<{ ok: boolean }>(`/api/system/users/${id}`, json('DELETE')),

  /* ---------- P1 系统管理：角色与权限 ---------- */
  listSystemRoles: () =>
    request<{
      roles: RoleView[];
      permissionGroups: PermissionGroup[];
      dataScopes: DataScopeOption[];
      tokenScopes: TokenScopeOption[];
    }>('/api/system/roles'),
  listSystemPermissions: () =>
    request<{
      groups: PermissionGroup[];
      permissionGroups: PermissionGroup[];
      dataScopes: DataScopeOption[];
      tokenScopes: TokenScopeOption[];
      permissions: string[];
    }>('/api/system/permissions'),
  createSystemRole: (input: RoleInput) =>
    request<{ role: RoleView; roles: RoleView[] }>('/api/system/roles', json('POST', input)),
  updateSystemRole: (id: number, input: Partial<RoleInput>) =>
    request<{ role: RoleView; roles: RoleView[] }>(`/api/system/roles/${id}`, json('PATCH', input)),
  updateRolePermissions: (id: number, input: { permissions: string[]; dataScope?: string }) =>
    request<{ role: RoleView; roles: RoleView[] }>(`/api/system/roles/${id}/permissions`, json('PUT', input)),
  deleteSystemRole: (id: number) => request<{ ok: boolean; roles: RoleView[] }>(`/api/system/roles/${id}`, json('DELETE')),

  /* ---------- P1 系统管理：菜单 ---------- */
  listSystemMenus: () => request<MenuPayload>('/api/system/menus'),
  createSystemMenu: (input: MenuInput) =>
    request<MenuPayload & { menu: MenuRow }>('/api/system/menus', json('POST', input)),
  updateSystemMenu: (id: number, input: MenuInput) =>
    request<MenuPayload & { menu: MenuRow }>(`/api/system/menus/${id}`, json('PATCH', input)),
  deleteSystemMenu: (id: number) => request<MenuPayload>(`/api/system/menus/${id}`, json('DELETE')),
  reorderSystemMenus: (items: { id: number; parentKey: string | null; sortOrder: number }[]) =>
    request<MenuPayload>('/api/system/menus/order', json('PUT', { items })),

  /* ---------- P1 审批流定义（7 个 flowKey） ---------- */
  listApprovalFlows: () => request<ApprovalFlowsPayload>('/api/system/approval-flows'),
  validateApprovalFlow: (flowKey: string, input: Record<string, unknown>) =>
    request<{
      ok: boolean;
      flowKey: string;
      version: number;
      issues: { stepKey: string; sequence: number; field: string; code: string; message: string }[];
    }>(`/api/system/approval-flows/${flowKey}/validate`, json('POST', input)),
  saveApprovalFlow: (flowKey: string, input: Record<string, unknown>) =>
    request<{ flow: ApprovalFlowV2; legacyMirror: LegacyMirrorResult | null }>(
      `/api/system/approval-flows/${flowKey}`,
      json('PUT', input)
    ),
  resetApprovalFlow: (flowKey: string) =>
    request<{ flow: ApprovalFlowV2; legacyMirror: LegacyMirrorResult | null }>(
      `/api/system/approval-flows/${flowKey}/reset`,
      json('POST')
    ),

  /* ---------- P1 令牌 ---------- */
  listMyTokens: () => request<{ items: TokenRow[] }>('/api/auth/tokens'),
  issueToken: (input: TokenIssueInput) =>
    request<TokenIssuePayload>('/api/auth/tokens', json('POST', input)),
  revokeMyToken: (id: number) => request<{ ok: boolean; id: number }>(`/api/auth/tokens/${id}`, json('DELETE')),
  rotateToken: (id: number, input: { expiresInDays?: number } = {}) =>
    request<TokenIssuePayload & { rotatedFrom: number }>(`/api/auth/tokens/${id}/rotate`, json('POST', input)),
  listAllTokens: (query: { userId?: number; status?: string; expiringInDays?: number; page?: number; pageSize?: number } = {}) => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && String(value) !== '') params.set(key, String(value));
    });
    const suffix = params.toString();
    return request<{ items: TokenRow[]; total: number; page: number; pageSize: number }>(
      `/api/system/tokens${suffix ? `?${suffix}` : ''}`
    );
  },
  revokeAdminToken: (id: number, reason: string) =>
    request<{ ok: boolean; id: number }>(`/api/system/tokens/${id}`, json('DELETE', { reason })),

  listAuditLogs: (query: { page?: number; pageSize?: number; entityType?: string; action?: string } = {}) => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && String(value) !== '') params.set(key, String(value));
    });
    const suffix = params.toString();
    return request<{ items: AuditRowV2[]; total: number; page: number; pageSize: number }>(
      `/api/system/audit-logs${suffix ? `?${suffix}` : ''}`
    );
  },

  /* ---------- P2d 可追溯链路 ---------- */
  getEntityLinks: (
    type: EntityType,
    id: number | string,
    query: { types?: string; direction?: 'in' | 'out' | 'both'; page?: number; size?: number } = {}
  ) => {
    const params = new URLSearchParams({ depth: '1' });
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && String(value) !== '') params.set(key, String(value));
    });
    return request<EntityLinksPayload>(`/api/entities/${type}/${id}/links?${params.toString()}`);
  },
  getEntityGraph: (type: EntityType, id: number | string, query: { types?: string } = {}) => {
    const params = new URLSearchParams({ depth: '2' });
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && String(value) !== '') params.set(key, String(value));
    });
    return request<EntityGraphPayload>(`/api/entities/${type}/${id}/links?${params.toString()}`);
  },
  createEntityLink: (
    type: EntityType,
    id: number | string,
    input: { targetType: EntityType; targetId: number; relation: string; note?: string; isPrimary?: boolean }
  ) => request<{ link: { relation: string; targetType: EntityType; targetId: number } }>(
    `/api/entities/${type}/${id}/links`,
    json('POST', input)
  ),
  deleteEntityLink: (
    type: EntityType,
    id: number | string,
    relation: string,
    targetType: EntityType,
    targetId: number
  ) =>
    request<void>(
      `/api/entities/${type}/${id}/links/${encodeURIComponent(`${relation}:${targetType}:${targetId}`)}`,
      json('DELETE')
    ),
  getProjectRequirements: (projectId: number | string) =>
    request<ProjectRequirementsPayload>(`/api/projects/${projectId}/requirements`),
  addProjectRequirement: (projectId: number | string, input: { requirementId: number; isPrimary?: boolean; note?: string }) =>
    request<{ link: { relation: string; targetType: EntityType; targetId: number } }>(
      `/api/projects/${projectId}/requirements`,
      json('POST', input)
    ),
  removeProjectRequirement: (projectId: number | string, requirementId: number) =>
    request<void>(`/api/projects/${projectId}/requirements/${requirementId}`, json('DELETE')),

  /* ---------------- P4 我的工作（契约 §8.1） ---------------- */
  getWorkbench: (params: { scope?: string; view?: 'quadrants' | 'list' } = {}) => {
    const query = new URLSearchParams();
    if (params.scope) query.set('scope', params.scope);
    if (params.view) query.set('view', params.view);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<WorkbenchPayload>(`/api/workbench${suffix}`);
  },
  getWorkbenchSources: () =>
    request<{ sources: WorkItemSourceStatus[]; counts: WorkItemCounts; generatedAt: string }>(
      '/api/workbench/sources'
    ),
  getWorkItems: (
    params: {
      quadrant?: WorkItemQuadrant | '';
      source?: string;
      state?: WorkItemLifecycle;
      q?: string;
      page?: number;
      size?: number;
    } = {}
  ) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && String(value) !== '') query.set(key, String(value));
    });
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<WorkItemListPayload>(`/api/work-items${suffix}`);
  },
  getWorkItemCounts: (scope = 'self') =>
    request<WorkItemCountsPayload>(`/api/work-items/counts?scope=${encodeURIComponent(scope)}`),
  getWorkItemHistory: (
    params: { state?: 'done' | 'snoozed'; from?: string; to?: string; page?: number; size?: number } = {}
  ) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && String(value) !== '') query.set(key, String(value));
    });
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<WorkItemHistoryPayload>(`/api/work-items/history${suffix}`);
  },
  snoozeWorkItem: (
    key: string,
    body: { preset: '1h' | 'today' | 'tomorrow' | 'next_week' | 'custom'; until?: string; note?: string }
  ) =>
    request<{ key: string; state: WorkItemStateView }>(
      `/api/work-items/${encodeURIComponent(key)}/snooze`,
      json('POST', body)
    ),
  doneWorkItem: (
    key: string,
    body: {
      note?: string;
      expectedVersion?: string;
      evidence?: { type: string; url: string }[];
    } = {}
  ) =>
    request<{ key: string; state: WorkItemStateView; result?: unknown }>(
      `/api/work-items/${encodeURIComponent(key)}/done`,
      json('POST', body)
    ),
  restoreWorkItem: (key: string, body: { clear?: 'done' | 'snooze' | 'quadrant' | 'rank' | 'all' } = {}) =>
    request<{ key: string; cleared: string; state: WorkItemStateView }>(
      `/api/work-items/${encodeURIComponent(key)}/restore`,
      json('POST', body)
    ),
  patchWorkItemState: (
    key: string,
    body: { quadrant?: WorkItemQuadrant | null; rank?: number | null; expectedUpdatedAt?: string }
  ) =>
    request<{
      key: string;
      state: WorkItemStateView;
      quadrant: WorkItemQuadrant;
      quadrantSource: 'auto' | 'manual';
    }>(`/api/work-items/${encodeURIComponent(key)}/state`, json('PATCH', body)),
  batchWorkItems: (body: {
    action: 'snooze' | 'move' | 'restore' | 'done';
    keys: string[];
    payload?: Record<string, unknown>;
  }) => request<WorkItemBatchResult>('/api/work-items/batch', json('POST', body))
};

export function attachmentUrl(storedName: string) {
  return `/api/software/attachments/${encodeURIComponent(storedName)}`;
}

/** 下载链接由浏览器直接打开，同源请求会自动携带会话 Cookie */
export function requirementDocUrl(storedName: string) {
  return `/api/requirements/attachments/${encodeURIComponent(storedName)}`;
}

export function projectDocUrl(storedName: string) {
  return `/api/projects/attachments/${encodeURIComponent(storedName)}`;
}

export type { RequirementStatus };
