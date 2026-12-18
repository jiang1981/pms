import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, nextCode, notify, uploadsDir, beginSqlTrace, endSqlTrace, beginConfigSnapshot, endConfigSnapshot } from './db.js';
import {
  dailyCoverageSummary,
  dailyReportDetail,
  dailyReportView,
  generateDailyDraft,
  listDailyReports,
  localDateOf,
  projectCoverageMap,
  projectDailyCoverage,
  projectDailyReports
} from './daily-report.js';
import {
  canViewDepartmentDaily,
  dailyScope,
  departmentDailyCsv,
  departmentDailySummary,
  makeupHint,
  resolveAuthorDepartment,
  buildSubmittedSnapshot,
  visibleDepartmentIds
} from './daily-department.js';
import { p3Flag, p3Switches } from './p3-flags.js';
import { p4Flag } from './p4-flags.js';
import { p5Flag, p5GateMode } from './p5-flags.js';
import {
  artifactForDownload,
  artifactSummaryOfVersion,
  deleteArtifact,
  listArtifacts,
  uploadArtifact,
  verifyArtifact
} from './artifact-service.js';
import {
  assertReleaseEnabled,
  channelPointersOfSoftware,
  createRelease,
  deployRelease,
  listReleases,
  pauseRelease,
  preflightRelease,
  releaseDetail,
  releaseSummaryOfVersion,
  resumeRelease,
  rollbackRelease,
  rolloutRelease,
  submitRelease,
  updateRelease,
  upgradeCounters,
  withdrawRelease
} from './upgrade-release-service.js';
import {
  checkForDevice,
  createDevice,
  createDeviceGroup,
  deviceAuth,
  deviceDetail,
  enrollDevice,
  heartbeatDevice,
  issueEnrollmentToken,
  listDeviceGroups,
  listDevices,
  releaseCoverage,
  reportDeploymentResult,
  revokeDeviceTokens,
  rotateDeviceToken,
  sendDeviceDownload,
  sweepOfflineDevices,
  updateDevice,
  updateDeviceGroup
} from './device-service.js';
import {
  batchItems,
  buildScopedWorkItems,
  countsPayload,
  doneItem,
  listWorkItems,
  patchItemState,
  restoreItem,
  snoozeItem,
  sourcesPayload,
  workItemHistory,
  workbenchPayload
} from './workbench-service.js';
import {
  confirmWeeklyReport,
  exportWeeklyReport,
  generateWeeklyReport,
  listWeeklyReports,
  listWeeklyRuns,
  lockWeeklyReport,
  objectWeeklyReport,
  pendingConfirmations,
  projectReportPeriods,
  publishWeeklyReport,
  regenerateWeeklyReport,
  reopenWeeklyReport,
  remindWeeklyReport,
  resolveWeeklyObjection,
  updateProjectReportCycle,
  updateWeeklyNarrative,
  weeklyReportDetail,
  projectCycleOf
} from './weekly-report.js';
import { startWeeklyScheduler } from './weekly-scheduler.js';
import { startP5RetentionScheduler } from './p5-retention.js';
import {
  CLOSE_REASONS,
  EVIDENCE_KINDS,
  ISSUE_STATUSES,
  addIssueEvidence,
  assertIssueFeatureEnabled,
  canPerform,
  deleteIssueEvidence,
  issueActions,
  issueById,
  issueCountsOf,
  listIssueEvidences,
  resolveVerifier,
  scanIssueSla,
  slaSummaryOf,
  startIssueSlaScheduler,
  testLeadsOf,
  transitionIssue
} from './issue-service.js';
import { computeSlaDeadlines, isIssueOverdue, slaView } from './issue-sla.js';
import { p15Flag, p15Switches } from './p15-flags.js';
import { mcpContractGuard } from './mcp-tools.js';
import { createWorkspaceRouter } from './workspace-routes.js';
import { startWorkspaceScheduler } from './workspace-service.js';
import { periodKeyOfDate } from './weekly-period.js';
import {
  evaluateAlerts,
  handleAlert,
  listAlerts,
  startAlertScheduler
} from './alerts.js';
import { projectBurnWindow, projectEarnedValue, projectSeries } from './earned-value.js';
import { lockProjectBaseline } from './baseline.js';
import {
  baselineChangeFromItem,
  createBaselineChange,
  decideBaselineChange,
  decideReviewItems,
  decideTempTask,
  listBaselineChanges,
  listTempTasks,
  replaceTempTasks,
  reviewBoard
} from './execution.js';
import {
  MEASURE_METHODS,
  alignAssigneeRemaining,
  applyReportItem,
  auditWork,
  configMap,
  createAcceptance,
  decideAcceptance,
  getConfig,
  projectTaskCompletions,
  recomputeProject,
  recomputeTask,
  remainingOf,
  rollupProject,
  snapshotDay,
  startSnapshotScheduler,
  syncBacFromEstimate,
  updateConfig
} from './work-progress.js';
import {
  NOTIFY_CHANNELS,
  channelStatus,
  channelSummary,
  dispatchNotification,
  startNotificationOutboxScheduler
} from './notification-service.js';
import {
  ATTACHMENT_EXTENSIONS,
  MAX_ATTACHMENT_BYTES,
  TRIAL_FIELDS,
  attachmentLabel,
  isTrialComplete,
  nextPendingNode,
  orderedNodes,
  reviewConfig,
  roleByKey
} from './review-flow.js';
import {
  CHANGE_ITEM_TYPES,
  CHANGE_STATUS,
  LOCK_PROJECT_HINT,
  LOCKED_PROJECT_STATUSES,
  STATUS_CHANGE_REVIEW_HINT,
  applyChangeItems,
  assertProjectWritable,
  changeChain,
  isProjectLocked,
  isTaskStructureLocked,
  reviewRequiredStatuses,
  roleByKey as changeRoleByKey,
  summarizeChangeItem,
  validateChangeItem
} from './project-change.js';
import {
  REQUIREMENT_CHANGE_STATUS,
  abortRequirementReviewChain,
  applyRequirementChange,
  buildRequirementChange,
  pendingRequirementChange,
  remindProjectOwner,
  requirementChangeBlock,
  requirementChangeNodeRows,
  requirementChangeNodeView,
  requirementChangeView,
  resumeRequirementReviewChain
} from './requirement-change.js';
import {
  assertProjectChangeAllowed,
  assertRequirementChangeAllowed,
  projectChangeGuard,
  requirementChangeGuard
} from './change-guard.js';
import {
  PROJECT_LAUNCH_HINT,
  PROJECT_SUB_STATE,
  PROJECT_TRANSITIONS,
  activeStartupRound,
  confirmProjectStartup,
  deriveProjectSubState,
  healthAlignedState,
  initiateProjectStartup,
  isStartupTaskEditor,
  launchCheck,
  rejectProjectStartup,
  startupState,
  syncProjectAutoComplete,
  withdrawProjectStartup
} from './project-lifecycle.js';
import {
  blockingIssueCount,
  closeCheck,
  executeTransition,
  projectCapabilities,
  projectTransitions,
  projectVersionOf,
  unmetMilestoneCount
} from './project-state-machine.js';
import {
  assertChangeVisible,
  assertDepartmentAllowed,
  assertIssueVisible,
  assertProjectOwned,
  assertProjectVisible,
  assertRequirementVisible,
  assertSoftwareVisible,
  canViewAllDaily,
  canViewAllProjects,
  dataScopeOf,
  departmentNameOf,
  hasGlobalScope,
  isProjectOwner,
  isRealOwner,
  isProjectVisibleTo,
  managementScope,
  relatedChangeIds,
  requireProjectVisible,
  scopeHint,
  scopeIssues,
  scopeProjects,
  scopeRequirements,
  scopeSoftware
} from './data-scope.js';
import { approvalBlock, managementOverview } from './management.js';
import {
  auditSecret,
  cleanupMcpArtifacts,
  enforceServiceTokenReadonly,
  enforceTokenScopes,
  ensureServiceToken,
  issueToken,
  listTokens,
  mcpCallAudit,
  revokeToken,
  revokeUserTokens
} from './mcp-auth.js';
import {
  authContext,
  changePasswordForUser,
  csrfTokenOf,
  endSession,
  ensureCsrfCookie,
  login,
  menusFor,
  provisionAccount,
  requireCsrf,
  requirePasswordChanged,
  requireSession,
  revokeUserSessions,
  startSession,
  startSessionCleanup,
  userPayload,
  userRowById
} from './auth.js';
import { hashPassword, randomPassword } from './password.js';
import {
  boardProjects,
  isPagedQuery,
  listProjects,
  projectListItem,
  queryError
} from './projects-query.js';
import { isActiveMember, listActiveMembers } from './members.js';
import { auditContext, auditWrite, contextOf, emitActivity, listActivity } from './audit-write.js';
import { loadProjectSummary, loadProjectSummaries } from './project-summary.js';
import {
  appendCheckpoint,
  createMilestone,
  deleteMilestone,
  deriveMilestones,
  listCheckpoints,
  listMilestones,
  updateMilestone
} from './milestone-service.js';
import { getStatusUpdates, upsertStatusUpdate } from './status-updates.js';
import { p2Flag } from './p2-flags.js';
import { buildBoardProjectDrill, buildDepartmentBoard, exportDepartmentBoard, resolveBoardScope } from './board-service.js';
import {
  createManagementCheckin,
  getManagementCheckins,
  runManagementCheckinReminders
} from './management-checkin-service.js';
import {
  addProjectRequirement,
  buildEntityLinks,
  createEntityLink,
  deleteEntityLink,
  listProjectRequirements,
  removeProjectRequirement,
  validateIssueLinks
} from './entity-links.js';
import {
  allowedBizTypesOf,
  approve,
  assertInitiationApproved,
  byBusiness,
  canSeeSensitiveDetail,
  cancel,
  createDelegation,
  createInstance,
  getFlow,
  getInstance,
  getInstanceEvents,
  inbox,
  latestInitiationInstance,
  listDelegations,
  listFlows,
  listInstances,
  previewCandidates,
  redactEventPayload,
  reject,
  remind,
  removeDelegation,
  resetFlow,
  resolveCandidates,
  saveFlow,
  skip,
  transfer,
  validateFlowDraft,
  withdraw
} from './approval-service.js';
import { FLOW_CATALOG } from './approval-flow-catalog.js';
import {
  syncLatestAcceptance,
  syncLegacyBusiness,
  syncProjectChanges,
  syncRequirementChanges,
  syncSoftwareReview
} from './approval-legacy.js';
import systemAdminRouter from './system-admin.js';
import { startApprovalScheduler } from './approval-service.js';
import { computeProjectHealth, recordAllHealth, recordHealth, saveHealthNote } from './health.js';
import { classifyRows } from './evidence.js';
import { buildRetrospective } from './retrospective.js';
import { repairDuplicateReportApplications } from './repair.js';
import {
  changesAndRisks,
  dataQuality,
  effortMix,
  managementOverview as managementViewOverview,
  resourceLoad,
  teamHealthOverview
} from './management-view.js';
import {
  FLOW_META,
  flowChain,
  flowStepByKey,
  flowView,
  flowsPayload,
  memberDirectory,
  resetFlowSteps,
  saveFlowSteps
} from './flow-config.js';
import { httpError, parseDateInput, requireDateRange, text } from './validate.js';
import {
  ALL_PERMISSIONS,
  BUILTIN_ROLES,
  PERMISSION_GROUPS,
  PERMISSION_META,
  actorView,
  can,
  canManageProject,
  mergePermissions,
  normalizeDataScope,
  normalizePermissions,
  normalizeRolePermissions,
  normalizeUserExtraPermissions,
  roleView
} from './rbac.js';
import {
  CURRENT_USER,
  MEMBERS,
  PROJECT_STATUS,
  REQUIREMENT_STATUS,
  TASK_STATUS,
  WITHDRAWABLE_REQUIREMENT_STATUS,
  assigneeColumns,
  assigneesOf,
  isProjectClosed,
  isTaskAssignee,
  leafTasks,
  memberOf,
  projectProgress,
  recalcProjectDates,
  recalcTaskDatesForProject,
  requirementDisplayStatus,
  safeJson,
  setMemberNameSource,
  taskView,
  unknownMemberName,
  viewProject
} from './domain.js';
import {
  dateRangeLabel,
  daysBetween,
  endOfWeek,
  offsetDate,
  startOfWeek,
  toDateStr
} from './date.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// D2：任务/变更/验收的责任人校验统一走启用账号名单（与 /api/members 同源）
setMemberNameSource(() =>
  db
    .prepare("SELECT name FROM systemUsers WHERE status = 'active' AND COALESCE(isService, 0) = 0")
    .all()
    .map((row) => row.name)
);
const app = express();
const PORT = Number(process.env.PORT) || 3001;

// 反向代理/HTTPS 场景下由 x-forwarded-proto 判断 Secure Cookie。
// B4：只信任显式配置的跳数/网段（默认仅 loopback），不再使用 true，避免 X-Forwarded-For 伪造 req.ip。
const trustProxyRaw = String(process.env.PMS_TRUST_PROXY ?? '').trim();
const trustProxyValue =
  trustProxyRaw === ''
    ? 'loopback'
    : /^(false|0|no)$/i.test(trustProxyRaw)
      ? false
      : /^(true|1|yes)$/i.test(trustProxyRaw)
        ? true
        : /^\d+$/.test(trustProxyRaw)
          ? Number(trustProxyRaw)
          : trustProxyRaw;
app.set('trust proxy', trustProxyValue);
// P1.5：Issue 证据走独立 JSON 解析（配置上限 20MB，留出 base64 膨胀余量），
// 先于全局 16MB 解析器注册；后续 body-parser 检测到已解析会跳过。
app.use((req, res, next) => {
  if (req.method === 'POST' && /^\/api\/issues\/[^/]+\/evidences\/?$/.test(req.path)) {
    return express.json({ limit: '64mb' })(req, res, next);
  }
  return next();
});
app.use(express.json({ limit: '16mb' }));

const route = (handler) => (req, res, next) => {
  try {
    handler(req, res, next);
  } catch (error) {
    next(error);
  }
};

/**
 * P0a 身份链路：会话优先，dual/header 模式下允许受信网段的 header 兜底。
 * 业务路由统一用 req.actor / req.actorName；缺失身份不再回落到默认用户。
 */
app.use('/api', mcpCallAudit);
app.use('/api', authContext);
// 服务令牌只读：kind=service 对所有写接口一律 403 TOKEN_READONLY（不依赖 MCP 客户端拦截）
app.use('/api', enforceServiceTokenReadonly);
app.use('/api', enforceTokenScopes);
// MCP 工具契约：V2 开关、confirm、幂等、乐观锁与限流
app.use('/api', mcpContractGuard);
app.use('/api', requireSession);
app.use('/api', requireCsrf);
app.use('/api', requirePasswordChanged);
// P1：审计上下文只 enrich 不落库；旧审批链写完后投影到统一实例
app.use('/api', auditContext);
app.use('/api', legacyApprovalBridge);
// P2.5：临时工作区（只接受 Bearer 令牌；总开关关闭时统一 404）
app.use('/api/workspaces', createWorkspaceRouter());

/**
 * P0b：所有 `/api/projects/:id/**` 子资源统一走项目可见性。
 * 非数字 id（如 changes / attachments / quick）直接放行，交给各自路由。
 * 不可见与不存在都返回 404 PROJECT_NOT_FOUND，不泄露项目存在性。
 */
app.use('/api/projects/:id', (req, res, next) => {
  const projectId = Number(req.params.id);
  if (!Number.isInteger(projectId) || projectId <= 0) return next();
  try {
    requireProjectVisible(req, projectId);
    next();
  } catch (error) {
    next(error);
  }
});

/** ---------------- P0a 认证接口 ---------------- */

app.post(
  '/api/auth/login',
  route((req, res) => {
    const body = req.body || {};
    const username = text(body.username).slice(0, 64);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username || !password) {
      throw httpError(400, '请输入账号与密码', { code: 'CREDENTIALS_REQUIRED' });
    }
    if (password.length > 72) {
      throw httpError(400, '密码最多 72 位', { code: 'CREDENTIALS_REQUIRED' });
    }
    const result = login({ username, password, remember: Boolean(body.remember), req });
    const payload = startSession(req, res, result);
    const workspace = resolveWorkspace(result.user.id, result.user.activeTeamId);
    payload.workspace = workspace;
    // 主部门（P0b）优先；没有主部门时退回当前团队所属部门
    if (!payload.user.departmentName) payload.user.departmentName = workspace.current?.deptName ?? null;
    audit(
      { name: result.user.name },
      'auth_login',
      result.user.name,
      `会话登录 ${result.session.id} · ${result.user.roleLabel}`
    );
    res.json(payload);
  })
);

app.post(
  '/api/auth/logout',
  route((req, res) => {
    // B2：令牌不得登出/换出浏览器会话；无会话时幂等返回 200（I10）
    if (req.authMode === 'token') {
      throw httpError(403, '令牌不能调用登出接口', { code: 'TOKEN_NOT_ALLOWED' });
    }
    const actor = req.actor;
    endSession(req, res);
    if (actor) audit(actor, 'auth_logout', actor.name, '退出当前会话');
    res.json({ ok: true });
  })
);

app.get(
  '/api/auth/me',
  route((req, res) => {
    if (req.authMode === 'token') {
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        user: userPayload(req.user),
        session: { expiresAt: null, idleExpiresAt: null, csrfToken: null },
        auth: { mode: 'token', tokenId: req.tokenId, scopes: req.tokenScopes || [] }
      });
      return;
    }
    const workspace = resolveWorkspace(req.user.id, req.user.activeTeamId);
    const user = userPayload(req.user);
    if (!user.departmentName) user.departmentName = workspace.current?.deptName ?? null;
    // F1：CSRF Cookie 与会话同寿命，缺失时补发，保证长时间在线后写操作不会永久 403
    const csrfToken = ensureCsrfCookie(req, res, req.session);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      user,
      session: {
        expiresAt: req.session?.absoluteExpiresAt || null,
        idleExpiresAt: req.session?.idleExpiresAt || null,
        csrfToken
      },
      auth: { mode: req.authMode || 'session', expiresAt: req.session?.absoluteExpiresAt || null }
    });
  })
);

app.post(
  '/api/auth/change-password',
  route((req, res) => {
    const body = req.body || {};
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!currentPassword || !newPassword) {
      throw httpError(400, '请填写当前密码与新密码', { code: 'CREDENTIALS_REQUIRED' });
    }
    const result = changePasswordForUser(req.user, {
      currentPassword,
      newPassword,
      req,
      res,
      sessionId: req.session?.sessionId
    });
    audit({ name: req.user.name }, 'auth_change_password', req.user.name, '修改登录密码');
    res.json({ ok: true, ...result });
  })
);

/** 只读成员目录：负责人/指派人选择器数据源（F3），排除停用与服务账号 */
app.get(
  '/api/menus',
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ menus: menusFor(req.user) });
  })
);

/** P0b：部门字典（列表/看板部门筛选用），登录即可读，不含成员明细 */
app.get(
  '/api/departments',
  route((req, res) => {
    const departments = db
      .prepare(
        `SELECT d.id, d.name, d.parentId, d.managerId, u.name AS managerName
         FROM departments d LEFT JOIN systemUsers u ON u.id = d.managerId
         ORDER BY d.id`
      )
      .all();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ departments });
  })
);

function assertPermission(req, permission) {
  if (can(req.actor, permission)) return;
  const label = PERMISSION_META[permission]?.label || permission;
  throw httpError(403, `角色「${req.actor.roleLabel}」没有「${label}」权限，请联系系统管理员在系统设置中调整`);
}

function audit(actor, action, target, detail) {
  db.prepare(
    'INSERT INTO systemAuditLogs (actor, action, target, detail, createdAt) VALUES (?, ?, ?, ?, ?)'
  ).run(actor.name, action, target || '', detail || '', new Date().toISOString());
}

function activeAdminCount(excludeUserId) {
  return db
    .prepare(
      `SELECT COUNT(*) AS count FROM systemUsers u
       JOIN systemRoles r ON r.id = u.roleId
       WHERE u.status = 'active' AND r.key = 'admin' AND (? IS NULL OR u.id <> ?)`
    )
    .get(excludeUserId ?? null, excludeUserId ?? null).count;
}

const ISSUE_TYPES = {
  risk: { label: '风险' },
  bug: { label: '缺陷' },
  blocker: { label: '阻塞' },
  dependency: { label: '外部依赖' }
};

// P1.5：六态状态机（open/in_progress/resolved/verified/closed/reopened）
const ISSUE_STATUS = ISSUE_STATUSES;

// S3.1：软件状态统一为「待生效/已生效」，与前端 constants 及页面文案同一套词
const SOFTWARE_STATUS = {
  pending: { label: '待生效', tone: 'warning' },
  trial: { label: '试运行', tone: 'info' },
  published: { label: '已生效', tone: 'success' },
  retired: { label: '已停用', tone: 'neutral' }
};

const SOFTWARE_VERSION_STATUS = {
  pending: { label: '待发起评审', tone: 'neutral' },
  reviewing: { label: '评审中', tone: 'warning' },
  approved: { label: '评审通过', tone: 'info' },
  rejected: { label: '评审驳回', tone: 'danger' },
  released: { label: '已生效', tone: 'success' }
};

const SOFTWARE_CATEGORIES = ['SCADA', 'HMI', 'PLC 编程', '组态软件', 'DCS', '工业数据'];
const LICENSE_TYPES = ['永久授权', '订阅授权', '试用授权', '开源授权'];

function issueRows() {
  return db
    .prepare(
      `SELECT i.*, p.code AS projectCode, p.name AS projectName, p.status AS projectStatus,
              p.departmentId AS departmentId,
              r.code AS requirementCode, r.title AS requirementTitle, r.status AS requirementStatus,
              t.title AS taskTitle, t.status AS taskStatus,
              v.version AS versionLabel, v.status AS versionStatus
       FROM issues i
       LEFT JOIN projects p ON p.id = i.projectId
       LEFT JOIN requirements r ON r.id = i.requirementId
       LEFT JOIN tasks t ON t.id = i.taskId
       LEFT JOIN softwareVersions v ON v.id = i.softwareVersionId
       ORDER BY i.updatedAt DESC`
    )
    .all();
}

function issueView(issue) {
  const today = toDateStr();
  const sla = slaView(issue);
  return {
    ...issue,
    reporterMember: memberOf(issue.reporter),
    ownerMember: memberOf(issue.owner),
    verifierMember: issue.verifier ? memberOf(issue.verifier) : null,
    typeLabel: ISSUE_TYPES[issue.type]?.label || '风险',
    statusMeta: ISSUE_STATUS[issue.status] || ISSUE_STATUS.open,
    slaStatus: sla.status,
    slaLabel: sla.label,
    sla,
    isOverdue: isIssueOverdue(issue),
    daysLeft: issue.dueDate ? daysBetween(today, issue.dueDate) : null,
    evidenceCount: Number(issue.evidenceCount || 0),
    // 关联摘要供列表/详情直接渲染，避免首屏再发 links 请求
    links: {
      requirement: issue.requirementId
        ? {
            id: Number(issue.requirementId),
            code: issue.requirementCode || '',
            title: issue.requirementTitle || '',
            status: issue.requirementStatus || ''
          }
        : null,
      task: issue.taskId
        ? {
            id: Number(issue.taskId),
            title: issue.taskTitle || '',
            status: issue.taskStatus || '',
            projectId: issue.projectId ?? null
          }
        : null,
      version: issue.softwareVersionId
        ? {
            id: Number(issue.softwareVersionId),
            version: issue.versionLabel || '',
            status: issue.versionStatus || ''
          }
        : null
    }
  };
}

function projectIssues(req, projectId) {
  const rank = { open: 0, reopened: 1, in_progress: 2, resolved: 3, verified: 4, closed: 5 };
  return scopeIssues(req, issueRows().map(issueView))
    .filter((issue) => issue.projectId === projectId)
    .sort(
      (a, b) =>
        (rank[a.status] ?? 9) - (rank[b.status] ?? 9) ||
        a.severity.localeCompare(b.severity) ||
        b.updatedAt.localeCompare(a.updatedAt)
    );
}

function softwareRows() {
  return db
    .prepare(
      `SELECT s.*, COUNT(v.id) AS versionCount,
              COALESCE(SUM(CASE WHEN v.status IN ('pending', 'reviewing', 'approved') THEN 1 ELSE 0 END), 0) AS reviewCount
       FROM controlSoftware s
       LEFT JOIN softwareVersions v ON v.softwareId = s.id
       GROUP BY s.id
       ORDER BY s.id`
    )
    .all();
}

function softwareView(software) {
  const today = toDateStr();
  const licenseDaysLeft = software.licenseExpiry ? daysBetween(today, software.licenseExpiry) : null;
  return {
    ...software,
    ownerMember: memberOf(software.owner),
    statusMeta: SOFTWARE_STATUS[software.status] || SOFTWARE_STATUS.pending,
    licenseDaysLeft,
    licenseExpired: licenseDaysLeft !== null && licenseDaysLeft < 0,
    licenseExpiring: licenseDaysLeft !== null && licenseDaysLeft >= 0 && licenseDaysLeft <= 45,
    versionCount: Number(software.versionCount ?? 0),
    reviewCount: Number(software.reviewCount ?? 0)
  };
}

function nodeView(node) {
  const reviewers = safeJson(node.reviewers, []);
  const role = roleByKey(node.roleKey);
  return {
    ...node,
    skipped: Boolean(node.skipped),
    reviewers,
    reviewerMembers: reviewers.map(memberOf),
    checklist: safeJson(node.checklist, []),
    trial: safeJson(node.trial, null),
    reviewerMember: node.reviewer ? memberOf(node.reviewer) : null,
    roleFocus: role?.focus || '',
    roleChecklist: role?.checklist || [],
    evidence: role?.evidence || { attachmentRequired: '', trial: 'none' }
  };
}

function reviewView(review, nodes) {
  const notifiers = safeJson(review.notifiers, []);
  const active = review.status === 'reviewing' ? nextPendingNode(nodes) : null;
  return {
    id: review.id,
    softwareId: review.softwareId,
    versionId: review.versionId,
    status: review.status,
    initiator: review.initiator,
    initiatorMember: memberOf(review.initiator),
    notifiers,
    notifierMembers: notifiers.map(memberOf),
    createdAt: review.createdAt,
    finishedAt: review.finishedAt,
    nodes: nodes.map(nodeView),
    activeNode: active ? nodeView(active) : null,
    decidedCount: nodes.filter((node) => node.decision !== 'pending').length,
    nodeCount: nodes.length
  };
}

function reviewsByVersion(softwareId) {
  const rows = db
    .prepare(
      `SELECT r.* FROM softwareReviews r
       JOIN softwareVersions v ON v.id = r.versionId
       WHERE v.softwareId = ?
       ORDER BY r.id`
    )
    .all(softwareId);
  const map = new Map();
  if (!rows.length) return map;
  const nodeRows = db
    .prepare(
      `SELECT * FROM softwareReviewNodes WHERE reviewId IN (${rows.map(() => '?').join(',')})
       ORDER BY sequence, id`
    )
    .all(...rows.map((row) => row.id));
  for (const row of rows) {
    const nodes = nodeRows.filter((node) => node.reviewId === row.id);
    if (!map.has(row.versionId)) map.set(row.versionId, []);
    map.get(row.versionId).push(reviewView(row, nodes));
  }
  return map;
}

function versionView(version, reviews = []) {
  const latest = reviews.length ? reviews[reviews.length - 1] : null;
  return {
    ...version,
    statusMeta: SOFTWARE_VERSION_STATUS[version.status] || SOFTWARE_VERSION_STATUS.released,
    operatorMember: memberOf(version.operator),
    reviewerMember: version.reviewer ? memberOf(version.reviewer) : null,
    reviews,
    review: latest,
    activeNode: latest?.activeNode ?? null,
    // P5a：版本详情的制品/发布摘要（契约 §8.6）
    artifacts: artifactSummaryOfVersion(version.id),
    releases: p5Flag('release') ? releaseSummaryOfVersion(version.id) : null
  };
}

function softwareVersionsOf(softwareId, reviewMap) {
  const versions = db
    .prepare(
      `SELECT * FROM softwareVersions WHERE softwareId = ?
       ORDER BY CASE status
                  WHEN 'reviewing' THEN 0
                  WHEN 'pending' THEN 1
                  WHEN 'approved' THEN 2
                  WHEN 'released' THEN 3
                  ELSE 4
                END,
                releaseDate DESC, id DESC`
    )
    .all(softwareId);
  return versions.map((version) =>
    versionView(version, reviewMap.get(version.id) ?? [])
  );
}

function softwareDetail(id) {
  const software = softwareRows().find((item) => item.id === Number(id));
  if (!software) return null;
  const reviewMap = reviewsByVersion(software.id);
  const detail = { ...softwareView(software), versions: softwareVersionsOf(software.id, reviewMap) };
  // P5a：软件详情补通道指针与发布摘要（关闭发布开关时不暴露）
  if (p5Flag('release')) {
    detail.channelPointers = channelPointersOfSoftware(software.id);
    detail.releaseCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM upgradeReleases WHERE softwareId = ?').get(software.id).count || 0
    );
  }
  return detail;
}

function projectRows() {
  return db
    .prepare(
      `SELECT p.*, r.code AS requirementCode, r.title AS requirementTitle
       FROM projects p
       LEFT JOIN requirements r ON r.id = p.requirementId
       ORDER BY p.id`
    )
    .all();
}

function allTasks() {
  return db.prepare('SELECT * FROM tasks ORDER BY sortOrder, id').all();
}


/** 请求体里的责任人（支持多选）→ tasks 表的 assignee / assignees 两列。 */
/** 协作类通知：给责任人/提出人/参与人各写一条站内消息，排除操作者本人。 */
function notifyTeam(recipients, input) {
  const sender = input.sender || CURRENT_USER.name;
  for (const recipient of Array.from(new Set(recipients.filter(Boolean)))) {
    if (recipient === sender) continue;
    notify({ ...input, recipient, sender });
  }
}

/** 提醒频控：同一流程节点 30 分钟内只允许发起一次提醒 */
const REMIND_WINDOW_MS = 30 * 60 * 1000;

function assertRemindAllowed(scopeKey, targetLabel) {
  const row = db.prepare('SELECT createdAt FROM reminderThrottle WHERE scopeKey = ?').get(scopeKey);
  if (!row) return;
  const elapsed = Date.now() - new Date(row.createdAt).getTime();
  if (elapsed >= REMIND_WINDOW_MS) return;
  const minutes = Math.max(1, Math.ceil((REMIND_WINDOW_MS - elapsed) / 60000));
  throw httpError(429, `提醒太频繁：${targetLabel} 已在 30 分钟内被提醒过，请 ${minutes} 分钟后再试`);
}

function markReminded(scopeKey, now) {
  db.prepare(
    `INSERT INTO reminderThrottle (scopeKey, createdAt) VALUES (?, ?)
     ON CONFLICT(scopeKey) DO UPDATE SET createdAt = excluded.createdAt`
  ).run(scopeKey, now);
}

function taskAssignees(body, current) {
  if (body?.assignees === undefined && body?.assignee === undefined) {
    return {
      assignee: current?.assignee ?? null,
      assignees: JSON.stringify(current ? assigneesOf(current) : [])
    };
  }
  const columns = assigneeColumns({ assignee: body?.assignee, assignees: body?.assignees });
  const invalid = unknownMemberName(safeJson(columns.assignees, []));
  if (invalid) throw httpError(400, `任务责任人 ${invalid} 不是有效成员`);
  return columns;
}

/** 阶段一：写入 WBS 执行字段、责任人工时分摊、检查项与依赖。 */
function saveTaskWorkSetup(taskId, body, owners, { create = false } = {}) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!task) return null;
  const hoursPerDay = Number(getConfig('hoursPerDay')) || 8;
  const method = MEASURE_METHODS[body.measureMethod] ? body.measureMethod : task.measureMethod || 'remaining';
  const estimateDays = Number(task.estimateDays) > 0 ? Number(task.estimateDays) : 1;
  const bacHours =
    Number(body.bacHours) > 0
      ? Number(body.bacHours)
      : Number(task.bacHours) > 0
        ? Number(task.bacHours)
        : estimateDays * hoursPerDay;
  const remainingHours =
    body.remainingHours !== undefined && body.remainingHours !== ''
      ? Math.max(0, Number(body.remainingHours))
      : task.remainingHours == null
        ? Math.max(0, bacHours - (Number(task.acHours) || 0))
        : Number(task.remainingHours);
  const totalCount = body.totalCount !== undefined ? Math.max(0, Number(body.totalCount) || 0) : Number(task.totalCount) || 0;
  const doneCount = body.doneCount !== undefined ? Math.max(0, Number(body.doneCount) || 0) : Number(task.doneCount) || 0;
  if (method === 'count' && totalCount <= 0) {
    throw httpError(400, '数量法计量必须填写计划总量');
  }
  if (doneCount > totalCount) throw httpError(400, '完成数量不能超过计划总量');

  db.prepare(
    `UPDATE tasks
       SET measureMethod = ?, bacHours = ?, remainingHours = ?, totalCount = ?, doneCount = ?,
           dod = ?, deliverableType = ?, deliverableUrl = ?, isCritical = ?, source = ?
     WHERE id = ?`
  ).run(
    method,
    bacHours,
    remainingHours,
    totalCount,
    doneCount,
    body.dod !== undefined ? text(body.dod) : task.dod,
    body.deliverableType !== undefined ? text(body.deliverableType) : task.deliverableType,
    body.deliverableUrl !== undefined ? text(body.deliverableUrl) : task.deliverableUrl,
    body.isCritical !== undefined ? (body.isCritical ? 1 : 0) : Number(task.isCritical) ? 1 : 0,
    body.source === 'ad_hoc' ? 'ad_hoc' : task.source || 'plan',
    taskId
  );

  const names = safeJson(owners?.assignees, []);
  const existing = db.prepare('SELECT * FROM taskAssignees WHERE taskId = ?').all(taskId);
  if (create) {
    db.prepare('DELETE FROM taskAssignees WHERE taskId = ?').run(taskId);
    if (names.length) {
      const share = remainingHours / names.length;
      const insert = db.prepare(
        'INSERT INTO taskAssignees (taskId, userName, role, acHours, remainingHours) VALUES (?, ?, ?, 0, ?)'
      );
      names.forEach((name, index) =>
        insert.run(taskId, name, index === 0 ? 'owner' : 'member', index === names.length - 1 ? remainingHours - share * (names.length - 1) : share)
      );
    }
  } else {
    const insert = db.prepare(
      "INSERT OR IGNORE INTO taskAssignees (taskId, userName, role, acHours, remainingHours) VALUES (?, ?, 'member', 0, ?)"
    );
    names
      .filter((name) => !existing.some((row) => row.userName === name))
      .forEach((name) => insert.run(taskId, name, remainingHours / Math.max(1, names.length)));
  }

  if (Array.isArray(body.checklist)) {
    saveTaskChecklist(taskId, body.checklist, method);
  }
  // 任务级剩余工时是准口径，编辑后同步分摊，避免 recomputeTask 用旧分摊覆盖
  alignAssigneeRemaining(taskId, remainingHours);
  if (Array.isArray(body.dependsOn)) {
    db.prepare('DELETE FROM taskDependencies WHERE taskId = ?').run(taskId);
    const insert = db.prepare(
      'INSERT OR IGNORE INTO taskDependencies (taskId, dependsOnId, type, createdAt) VALUES (?, ?, ?, ?)'
    );
    const now = new Date().toISOString();
    body.dependsOn
      .map(Number)
      .filter((id) => id && id !== taskId)
      .forEach((id) => {
        if (!db.prepare('SELECT id FROM tasks WHERE id = ? AND projectId = ?').get(id, task.projectId)) return;
        insert.run(taskId, id, 'FS', now);
      });
  }
  return recomputeTask(taskId);
}

/** 检查项增量保存：已勾选条目不会被覆盖，缺失且未勾选的条目删除。 */
function saveTaskChecklist(taskId, list, method) {
  const incoming = list
    .map((item, index) => ({
      id: item?.id ? Number(item.id) : null,
      name: text(item?.name),
      weight: Math.max(0, Number(item?.weight) || 0),
      isDod: item?.isDod ? 1 : 0,
      sortOrder: index
    }))
    .filter((item) => item.name);
  if (method === 'checklist') {
    const total = incoming.reduce((sum, item) => sum + item.weight, 0);
    if (total <= 0) throw httpError(400, '检查项法计量至少需要一个权重为正的检查项');
  }
  const existing = db.prepare('SELECT * FROM taskChecklistItems WHERE taskId = ?').all(taskId);
  const keepIds = new Set(incoming.map((item) => item.id).filter(Boolean));
  existing.forEach((row) => {
    if (!keepIds.has(row.id) && Number(row.checked) === 0) {
      db.prepare('DELETE FROM taskChecklistItems WHERE id = ?').run(row.id);
    }
  });
  const update = db.prepare(
    'UPDATE taskChecklistItems SET name = ?, weight = ?, isDod = ?, sortOrder = ? WHERE id = ? AND taskId = ?'
  );
  const insert = db.prepare(
    `INSERT INTO taskChecklistItems (taskId, name, weight, isDod, sortOrder)
     VALUES (?, ?, ?, ?, ?)`
  );
  incoming.forEach((item) => {
    if (item.id && existing.some((row) => row.id === item.id)) {
      update.run(item.name, item.weight, item.isDod, item.sortOrder, item.id, taskId);
    } else {
      insert.run(taskId, item.name, item.weight, item.isDod, item.sortOrder);
    }
  });
}

function enrichCheckin(checkin) {
  const assignees = assigneesOf({ assignee: checkin.taskAssignee, assignees: checkin.taskAssignees });
  return {
    ...checkin,
    taskAssignee: assignees[0] ?? null,
    taskAssignees: assignees,
    authorMember: memberOf(checkin.author)
  };
}

function recentCheckins(limit = 8, projectId = null) {
  const sql = `
    SELECT c.*, t.title AS taskTitle, t.assignee AS taskAssignee, t.assignees AS taskAssignees, p.name AS projectName, p.code AS projectCode,
           p.id AS projectId
    FROM checkins c
    JOIN tasks t ON t.id = c.taskId
    JOIN projects p ON p.id = t.projectId
    ${projectId ? 'WHERE p.id = ?' : ''}
    ORDER BY c.createdAt DESC
    LIMIT ?
  `;
  const rows = projectId
    ? db.prepare(sql).all(projectId, limit)
    : db.prepare(sql).all(limit);
  return rows.map(enrichCheckin);
}

function projectWithContext(project, tasks = allTasks()) {
  const health = computeProjectHealth(project.id);
  const viewed = viewProject(
    project,
    tasks.filter((task) => task.projectId === project.id),
    { health }
  );
  const locked = isProjectLocked(project);
  const state = healthAlignedState(deriveProjectSubState(project), viewed.health);
  const mergedIds = safeJson(project.mergedRequirementIds, [])
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);
  return {
    ...viewed,
    ...state,
    mergedRequirementIds: mergedIds,
    mergedCount: mergedIds.length,
    isLocked: locked,
    structureLocked: isTaskStructureLocked(project),
    lockHint: locked ? LOCK_PROJECT_HINT : '',
    nextStatuses: PROJECT_TRANSITIONS[project.status] || [],
    reviewRequiredStatuses: reviewRequiredStatuses(project)
  };
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

function dayParam(value) {
  const raw = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : toDateStr();
}

function shiftDay(value, days) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Number(days || 0));
  return date.toISOString().slice(0, 10);
}

function assertTeamReader(req) {
  if (can(req.actor, 'team:view') || can(req.actor, 'system:audit')) return;
  throw httpError(403, `角色「${req.actor.roleLabel}」没有「查看经营驾驶舱」权限`);
}

/** includeSub 查询参数：默认含下级部门，0/false/no 关闭 */
function includeSubParam(req) {
  const raw = req.query?.includeSub;
  if (raw === undefined || raw === null || String(raw).trim() === '') return true;
  return !/^(0|false|no)$/i.test(String(raw).trim());
}

/**
 * S1.2：请求里的部门覆盖。越权（department/departmentAndSub 请求其他部门）由
 * assertDepartmentAllowed 统一抛 403 DEPARTMENT_FORBIDDEN；未传时返回 null 沿用演员范围。
 */
function requestedDepartment(req) {
  const departmentId = assertDepartmentAllowed(req, req.query?.departmentId);
  if (departmentId === null) return null;
  return { departmentId, includeSub: includeSubParam(req) };
}

/** S0-3/S0-4/S1.2：团队健康与管理视图统一按 dataScope/部门收敛，显式部门参数优先 */
function managementViewScope(req) {
  const scope = managementScope(req, requestedDepartment(req) || {});
  return {
    projectIds: scope.projectIds,
    names: scope.names ? [...scope.names] : null,
    // S2 / I9：数据质量与驾驶舱共用 dailyScope 分母，需要知道当前部门范围
    departmentIds: scope.departmentIds ? [...scope.departmentIds] : null
  };
}

/** 阶段三：团队健康矩阵（红置顶、按分数排序） */
app.get(
  '/api/health/overview',
  route((req, res) => {
    assertTeamReader(req);
    const date = dayParam(req.query.date);
    res.json({ ...teamHealthOverview(date, managementViewScope(req)), date });
  })
);

/** 阶段三：单项目健康度解释，含维度、扣分项、强制规则、趋势与配置 */
app.get(
  '/api/projects/:id/health',
  route((req, res) => {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(req.params.id));
    if (!project) throw httpError(404, '项目不存在');
    assertProjectVisible(req, project.id);
    const date = dayParam(req.query.date);
    res.json({ health: computeProjectHealth(project.id, { date }) });
  })
);

/** 阶段三：重算并记录某日健康历史，用于快照补录与防抖验证 */
app.post(
  '/api/health/run',
  route((req, res) => {
    assertPermission(req, 'system:audit');
    const date = dayParam(req.body?.date);
    const results = recordAllHealth(date);
    audit(req.actor, 'health-run', date, `重算 ${results.length} 个项目`);
    res.json({ date, count: results.length, results });
  })
);

/** 阶段三：黄/红项目偏差说明与应对措施 */
app.put(
  '/api/projects/:id/health-note',
  route((req, res) => {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(req.params.id));
    if (!project) throw httpError(404, '项目不存在');
    if (!isRealOwner(req, project.id) && !can(req.actor, 'project:settings')) {
      throw httpError(403, '只有项目负责人或具备项目设置权限的角色可以填写偏差说明');
    }
    const body = req.body || {};
    const note = saveHealthNote(project.id, {
      deviation: text(body.deviation),
      mitigation: text(body.mitigation),
      operator: req.actorName
    });
    audit(req.actor, 'health-note', `project:${project.id}`, '保存偏差说明与应对措施');
    res.json({ note, health: computeProjectHealth(project.id) });
  })
);

/** 阶段三：管理视图聚合（健康矩阵 + 数据质量 + 变更风险） */
app.get(
  '/api/management/overview',
  route((req, res) => {
    assertTeamReader(req);
    const date = dayParam(req.query.date);
    res.json({ ...managementViewOverview(date, managementViewScope(req)), date });
  })
);

app.get(
  '/api/management/resources',
  route((req, res) => {
    assertTeamReader(req);
    const from = dayParam(req.query.from);
    const to = dayParam(req.query.to || shiftDay(from, 27));
    res.json(resourceLoad({ from, to, ...managementViewScope(req) }));
  })
);

app.get(
  '/api/management/effort-mix',
  route((req, res) => {
    assertTeamReader(req);
    const to = dayParam(req.query.to);
    const from = dayParam(req.query.from || shiftDay(to, -29));
    res.json(effortMix({ from, to, ...managementViewScope(req) }));
  })
);

app.get(
  '/api/management/data-quality',
  route((req, res) => {
    assertTeamReader(req);
    res.json(dataQuality(dayParam(req.query.date), managementViewScope(req)));
  })
);

app.get(
  '/api/management/changes-risks',
  route((req, res) => {
    assertTeamReader(req);
    res.json(changesAndRisks(managementViewScope(req)));
  })
);

/** 阶段四：结项复盘（JSON 或 Markdown） */
app.get(
  '/api/projects/:id/retrospective',
  route((req, res) => {
    const projectId = Number(req.params.id);
    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
    if (!project) throw httpError(404, '项目不存在');
    assertProjectVisible(req, projectId);
    const retrospective = buildRetrospective(projectId, { asOf: dayParam(req.query.asOf) });
    if (String(req.query.format || '') === 'markdown') {
      res.type('text/markdown; charset=utf-8').send(retrospective.markdown);
      return;
    }
    res.json({ retrospective });
  })
);

/** 阶段四：通知通道状态（含 IM 投递结果） */
app.get(
  '/api/notifications/channels',
  route((req, res) => {
    res.json(channelStatus());
  })
);

app.get('/api/meta', (req, res) => {
  res.json({
    currentUser: CURRENT_USER,
    members: MEMBERS,
    today: toDateStr(),
    weekStart: startOfWeek(),
    weekEnd: endOfWeek(),
    requirementStatuses: REQUIREMENT_STATUS,
    projectStatuses: PROJECT_STATUS,
    projectSubStates: PROJECT_SUB_STATE,
    taskStatuses: TASK_STATUS,
    issueTypes: ISSUE_TYPES,
    issueStatuses: ISSUE_STATUS,
    softwareStatuses: SOFTWARE_STATUS,
    softwareVersionStatuses: SOFTWARE_VERSION_STATUS,
    softwareCategories: SOFTWARE_CATEGORIES,
    licenseTypes: LICENSE_TYPES,
    categories: ['业务需求', '产品优化', '技术需求'],
    sources: ['客户反馈', '内部提出', '市场调研', '运营反馈'],
    priorities: ['P0', 'P1', 'P2', 'P3']
  });
});

app.get(
  '/api/overview',
  route((req, res) => {
    // P4a：保留一版供回滚；新前端改读 /api/workbench（契约 §8.2）
    res.setHeader('Deprecation', 'true');
    res.setHeader('Link', '</api/workbench>; rel="successor-version"');
    const weekStart = startOfWeek();
    const weekEnd = endOfWeek();
    const weekStartMs = new Date(`${weekStart}T00:00:00`).getTime();
    const weekEndMs = new Date(`${weekEnd}T23:59:59.999`).getTime();
    const today = toDateStr();

    // 经营驾驶舱按部门全量统计，需求列表按参与方收敛
    const allRequirements = db
      .prepare(
        `SELECT r.*, p.code AS projectCode, p.name AS projectName
         FROM requirements r
         LEFT JOIN projects p ON p.id = r.projectId
         ORDER BY r.createdAt DESC`
      )
      .all();
    const requirements = scopeRequirements(req, allRequirements);
    const projects = scopeProjects(req, projectRows());
    const canViewAllProjects = hasGlobalScope(req);
    const tasks = allTasks();
    const allCheckins = db.prepare('SELECT * FROM checkins ORDER BY createdAt DESC').all();

    const viewedProjects = projects
      .map((project) => projectWithContext(project, tasks))
      .sort((a, b) => {
        const statusRank = { in_progress: 0, planning: 1, on_hold: 2, aborted: 3, completed: 4 };
        return (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) || b.progress - a.progress;
      });
    const activeChanges = activeChangeMap(req);
    for (const project of viewedProjects) project.activeChange = activeChanges.get(project.id) ?? null;
    const reviewingChanges = db
      .prepare("SELECT COUNT(*) AS count FROM projectChanges WHERE status = 'reviewing'")
      .get().count;

    const activeProjects = viewedProjects.filter((project) => project.status === 'in_progress');
    const activeProjectIds = new Set(activeProjects.map((project) => project.id));
    const leaves = leafTasks(tasks);

    const weekCheckins = allCheckins.filter((checkin) => {
      const time = new Date(checkin.createdAt).getTime();
      return time >= weekStartMs && time <= weekEndMs;
    });
    const completedTaskIds = new Set(
      weekCheckins.filter((checkin) => checkin.progress >= 100).map((checkin) => checkin.taskId)
    );

    const riskTaskIds = new Set(
      leaves
        .filter(
          (task) =>
            activeProjectIds.has(task.projectId) &&
            task.progress < 100 &&
            (task.blocked || (task.dueDate && task.dueDate < today))
        )
        .map((task) => task.id)
    );

    const dueSoon = leaves
      .filter(
        (task) =>
          activeProjectIds.has(task.projectId) &&
          task.progress < 100 &&
          task.dueDate &&
          task.dueDate >= today
      )
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .slice(0, 5)
      .map((task) => {
        const project = projects.find((item) => item.id === task.projectId);
        const viewed = taskView(task);
        return {
          ...viewed,
          projectName: project?.name,
          projectCode: project?.code,
          assigneeMember: memberOf(viewed.assignee),
          assigneeMembers: viewed.assignees.map(memberOf)
        };
      });

    const activeIssues = scopeIssues(
      req,
      issueRows().map(issueView).filter((issue) => ['open', 'in_progress', 'reopened'].includes(issue.status))
    );
    const issueRank = { P0: 0, P1: 1, P2: 2, P3: 3 };
    const highlightedIssues = [...activeIssues]
      .sort(
        (a, b) =>
          Number(b.isOverdue) - Number(a.isOverdue) ||
          (issueRank[a.severity] ?? 9) - (issueRank[b.severity] ?? 9) ||
          b.updatedAt.localeCompare(a.updatedAt)
      )
      .slice(0, 4);

    const allSoftware = softwareRows().map(softwareView);
    const visibleSoftware = scopeSoftware(req, allSoftware);
    const visibleSoftwareIds = new Set(visibleSoftware.map((item) => item.id));
    const licenseAlertCount = visibleSoftware.filter(
      (item) => item.status !== 'retired' && (item.licenseExpired || item.licenseExpiring)
    ).length;

    const versionStatusCounts = db
      .prepare('SELECT softwareId, status, COUNT(*) AS count FROM softwareVersions GROUP BY softwareId, status')
      .all()
      .filter((row) => visibleSoftwareIds.has(row.softwareId))
      .reduce((acc, row) => ({ ...acc, [row.status]: (acc[row.status] || 0) + row.count }), {});
    const pendingVersionReviews = (versionStatusCounts.pending || 0) + (versionStatusCounts.reviewing || 0);
    const reviewingVersions = versionStatusCounts.reviewing || 0;
    const approvedVersions = versionStatusCounts.approved || 0;

    const avgProgress = activeProjects.length
      ? Math.round(activeProjects.reduce((sum, project) => sum + project.progress, 0) / activeProjects.length)
      : 0;

    const reviewQueue = requirements.filter((item) => item.status === 'reviewing').slice(0, 4);
    const reviewingRequirements = requirements.filter((item) => item.status === 'reviewing').length;
    const approvedRequirements = requirements.filter((item) => item.status === 'approved').length;

    const teamLoad = (canViewAllProjects ? MEMBERS : MEMBERS.filter((member) => member.name === req.actorName))
      .map((member) => {
        const memberLeaves = leaves.filter(
          (task) =>
            isTaskAssignee(task, member.name) && task.progress < 100 && activeProjectIds.has(task.projectId)
        );
        return {
          ...member,
          openTasks: memberLeaves.length,
          blockedTasks: memberLeaves.filter((task) => task.blocked).length
        };
      })
      .filter((member) => member.openTasks > 0);

    const actorName = req.actorName;
    const projectById = new Map(projects.map((project) => [project.id, project]));

    const myOpenLeaves = leaves
      .filter(
        (task) => isTaskAssignee(task, actorName) && task.progress < 100 && activeProjectIds.has(task.projectId)
      )
      .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));

    const mapMyTask = (task) => {
      const project = projectById.get(task.projectId);
      return {
        id: task.id,
        wbs: task.wbs,
        title: task.title,
        progress: task.progress,
        status: task.status,
        priority: task.priority,
        dueDate: task.dueDate,
        blocked: Boolean(task.blocker),
        isOverdue: Boolean(task.dueDate && task.dueDate < today),
        projectId: project?.id,
        projectCode: project?.code,
        projectName: project?.name
      };
    };

    const myTasks = myOpenLeaves.slice(0, 6).map(mapMyTask);

    // 待完成的截止日期分桶：逾期单独统计，不重复计入本周 / 本月
    const todayDate = new Date(`${today}T00:00:00`);
    const monthStart = toDateStr(new Date(todayDate.getFullYear(), todayDate.getMonth(), 1));
    const monthEnd = toDateStr(new Date(todayDate.getFullYear(), todayDate.getMonth() + 1, 0));
    // 逾期口径覆盖规划 / 进行中 / 挂起项目，避免日报页待办卡下线后缺少入口
    const overdueProjectIds = new Set(
      viewedProjects
        .filter((project) => ['planning', 'in_progress', 'on_hold'].includes(project.status))
        .map((project) => project.id)
    );
    const myOverdueLeaves = leaves
      .filter(
        (task) =>
          isTaskAssignee(task, actorName) &&
          task.progress < 100 &&
          overdueProjectIds.has(task.projectId) &&
          task.dueDate &&
          task.dueDate < today
      )
      .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
    const myDueThisWeek = myOpenLeaves.filter(
      (task) => task.dueDate && task.dueDate >= today && task.dueDate >= weekStart && task.dueDate <= weekEnd
    );
    const myDueThisMonth = myOpenLeaves.filter(
      (task) => task.dueDate && task.dueDate >= today && task.dueDate >= monthStart && task.dueDate <= monthEnd
    );

    // 工作台「我的任务」三个口径：count 用全量，items 里本周 / 本月只给前 5 条，全部给全量供面板内滚动
    const myTaskTabs = {
      week: {
        count: myDueThisWeek.length,
        items: myDueThisWeek.slice(0, 5).map(mapMyTask)
      },
      month: {
        count: myDueThisMonth.length,
        items: myDueThisMonth.slice(0, 5).map(mapMyTask)
      },
      all: {
        count: myOpenLeaves.length,
        items: myOpenLeaves.map(mapMyTask)
      }
    };

    const mySoftwareReviews = [];
    for (const review of db.prepare("SELECT * FROM softwareReviews WHERE status = 'reviewing'").all()) {
      const nodes = db
        .prepare('SELECT * FROM softwareReviewNodes WHERE reviewId = ? ORDER BY sequence, id')
        .all(review.id);
      const active = nextPendingNode(orderedNodes(nodes));
      if (!active || !safeJson(active.reviewers, []).includes(actorName)) continue;
      const version = db.prepare('SELECT * FROM softwareVersions WHERE id = ?').get(review.versionId);
      const software = db.prepare('SELECT id, name FROM controlSoftware WHERE id = ?').get(review.softwareId);
      mySoftwareReviews.push({
        reviewId: review.id,
        nodeId: active.id,
        roleLabel: active.roleLabel,
        sequence: active.sequence,
        softwareId: software?.id,
        softwareName: software?.name,
        version: version?.version,
        releaseDate: version?.releaseDate,
        link: software ? `/software/${software.id}` : '/software'
      });
    }

    const myVersions = db
      .prepare(
        `SELECT v.*, s.name AS softwareName FROM softwareVersions v
         JOIN controlSoftware s ON s.id = v.softwareId
         WHERE v.operator = ? ORDER BY v.createdAt DESC LIMIT 4`
      )
      .all(actorName)
      .map((version) => {
        const review = db
          .prepare("SELECT * FROM softwareReviews WHERE versionId = ? AND status = 'reviewing'")
          .get(version.id);
        const active = review
          ? nextPendingNode(orderedNodes(db.prepare('SELECT * FROM softwareReviewNodes WHERE reviewId = ? ORDER BY sequence, id').all(review.id)))
          : null;
        return {
          id: version.id,
          softwareId: version.softwareId,
          softwareName: version.softwareName,
          version: version.version,
          status: version.status,
          releaseDate: version.releaseDate,
          currentNodeLabel: active?.roleLabel || '',
          link: `/software/${version.softwareId}`
        };
      });

    const myChangeApprovals = [];
    for (const change of db.prepare("SELECT * FROM projectChanges WHERE status = 'reviewing'").all()) {
      const nodes = db
        .prepare('SELECT * FROM projectChangeNodes WHERE changeId = ? ORDER BY sequence, id')
        .all(change.id);
      const active = nextPendingNode(orderedNodes(nodes));
      if (!active || !safeJson(active.reviewers, []).includes(actorName)) continue;
      const project = projectById.get(change.projectId);
      const itemCount = db
        .prepare('SELECT COUNT(*) AS count FROM projectChangeItems WHERE changeId = ?')
        .get(change.id).count;
      myChangeApprovals.push({
        changeId: change.id,
        nodeId: active.id,
        code: change.code,
        roleLabel: active.roleLabel,
        applicant: change.applicant,
        reason: change.reason,
        itemCount,
        projectCode: project?.code,
        projectName: project?.name,
        projectId: project?.id,
        link: project ? `/projects/${project.id}` : '/projects'
      });
    }

    const myRequirementApprovals = [];
    for (const requirement of db
      .prepare("SELECT * FROM requirements WHERE status = 'reviewing'")
      .all()) {
      const nodes = db
        .prepare('SELECT * FROM requirementReviewNodes WHERE requirementId = ? ORDER BY sequence, id')
        .all(requirement.id);
      const active = nextPendingNode(orderedNodes(nodes));
      if (!active || !safeJson(active.reviewers, []).includes(actorName)) continue;
      const step = flowStepByKey('requirement', active.roleKey);
      myRequirementApprovals.push({
        requirementId: requirement.id,
        nodeId: active.id,
        roleKey: active.roleKey,
        roleLabel: active.roleLabel,
        sequence: active.sequence,
        duty: step?.duty || '',
        checklist: safeJson(active.checklist, []),
        code: requirement.code,
        title: requirement.title,
        priority: requirement.priority,
        proposer: requirement.proposer,
        link: `/requirements/${requirement.id}`
      });
    }

    const myIssues = activeIssues
      .filter((issue) => issue.owner === actorName || issue.reporter === actorName)
      .slice(0, 5);

    const resolvedVisible = scopeIssues(
      req,
      issueRows().map(issueView).filter((issue) => issue.status === 'resolved')
    ).sort(
      (a, b) =>
        Number(b.owner === actorName || b.reporter === actorName) -
          Number(a.owner === actorName || a.reporter === actorName) ||
        b.updatedAt.localeCompare(a.updatedAt)
    );
    const verifyQueue = resolvedVisible.slice(0, 4);

    // 草稿只在需求列表的「草稿」分类里，不进工作台「我提交的需求」
    const myRequirements = requirements
      .filter((item) => item.proposer === actorName && item.status !== 'draft')
      .slice(0, 4)
      .map((item) => {
        const nodes = requirementNodeRows(item.id);
        const active = nextPendingNode(orderedNodes(nodes));
        return {
          id: item.id,
          code: item.code,
          title: item.title,
          priority: item.priority,
          source: item.source,
          status: item.status,
          statusLabel: REQUIREMENT_STATUS[item.status]?.label || item.status,
          doneSteps: nodes.filter((node) => node.decision !== 'pending').length,
          totalSteps: nodes.length,
          currentNodeLabel: active?.roleLabel || '',
          projectCode: item.projectCode,
          projectName: item.projectName,
          updatedAt: item.updatedAt,
          link: `/requirements/${item.id}`
        };
      });

    const dailyToday = toDateStr();
    const myDailyReport = db
      .prepare('SELECT * FROM dailyReports WHERE reportDate = ? AND author = ? ORDER BY id DESC LIMIT 1')
      .get(dailyToday, actorName);
    const myReportDue = can(req.actor, 'daily:write') && !myDailyReport;

    const myLeaves = myOpenLeaves;
    const myWeekCheckins = weekCheckins.filter((checkin) => checkin.author === actorName);
    const myProjectsOwned = viewedProjects.filter(
      (project) => project.owner === actorName && !isProjectClosed(project.status)
    );
    const myStats = {
      openTasks: myLeaves.length,
      overdueTasks: myOverdueLeaves.length,
      blockedTasks: myLeaves.filter((task) => task.blocked).length,
      weekCheckins: myWeekCheckins.length,
      weekCompleted: new Set(myWeekCheckins.filter((checkin) => checkin.progress >= 100).map((c) => c.taskId)).size,
      approvals:
        myRequirementApprovals.length + myChangeApprovals.length + mySoftwareReviews.length,
      requirementReviews: myRequirementApprovals.length,
      bugs: activeIssues.filter((issue) => issue.type === 'bug' && issue.owner === actorName).length,
      pendingVerification: resolvedVisible.length,
      submittedRequirements: requirements.filter((item) => item.proposer === actorName && item.status !== 'draft')
        .length,
      activeSubmittedRequirements: requirements.filter(
        (item) => item.proposer === actorName && item.status === 'reviewing'
      ).length,
      projectsOwned: myProjectsOwned.length,
      averageOwnProgress: myProjectsOwned.length
        ? Math.round(myProjectsOwned.reduce((sum, project) => sum + project.progress, 0) / myProjectsOwned.length)
        : 0
    };

    res.json({
      actor: req.actor,
      canViewAllProjects: canViewAllProjects,
      mine: {
        tasks: myTasks,
        overdueTasks: myOverdueLeaves.map(mapMyTask),
        taskTabs: myTaskTabs,
        softwareReviews: mySoftwareReviews,
        myVersions,
        changeApprovals: myChangeApprovals,
        issues: myIssues,
        verifyQueue,
        myRequirements,
        reportDue: Boolean(myReportDue),
        dailyDue: Boolean(myReportDue),
        unreadNotifications: db
          .prepare('SELECT COUNT(*) AS count FROM notifications WHERE read = 0 AND recipient = ?')
          .get(actorName).count
      },
      myStats,
      stats: {
        reviewingRequirements,
        approvedRequirements,
        activeProjects: activeProjects.length,
        totalProjects: projects.filter((project) => !isProjectClosed(project.status)).length,
        weeklyCompletedTasks: completedTaskIds.size,
        weeklyCheckins: weekCheckins.length,
        riskTasks: riskTaskIds.size,
        activeIssues: activeIssues.length,
        resolvedIssues: resolvedVisible.length,
        overdueIssues: activeIssues.filter((issue) => issue.isOverdue).length,
        criticalIssues: activeIssues.filter((issue) => issue.severity === 'P0').length,
        licenseAlerts: licenseAlertCount,
        pendingVersionReviews,
        reviewingVersions,
        activeChanges: reviewingChanges,
        unreadNotifications: db
          .prepare('SELECT COUNT(*) AS count FROM notifications WHERE read = 0 AND recipient = ?')
          .get(actorName).count,
        approvedVersions,
        averageProgress: avgProgress
      },
      projects: viewedProjects.filter((project) => !isProjectClosed(project.status)).slice(0, 5),
      reviewQueue,
      dueSoon,
      issues: highlightedIssues,
      teamLoad,
      currentDayReport: (() => {
        const row = hasGlobalScope(req)
          ? db
              .prepare(
                'SELECT * FROM dailyReports WHERE reportDate = ? ORDER BY (author = ?) DESC, id DESC LIMIT 1'
              )
              .get(dailyToday, actorName) || null
          : myDailyReport || null;
        if (!row) return null;
        const view = dailyReportView(row);
        const taskItems = view.items.filter((item) => item.taskId);
        return {
          ...view,
          averageProgress: taskItems.length
            ? Math.round(
                taskItems.reduce((sum, item) => sum + Number(item.progressAfter || 0), 0) /
                  taskItems.length
              )
            : 0
        };
      })(),
      scopeNote: hasGlobalScope(req)
        ? ''
        : '工作台只统计与你相关的需求、项目、任务、Issue 与日报，待你评审或审批的条目会始终可见。',
      approvals: approvalBlock(actorName, today),
      // P5a：待我审批的升级发布 / 生效中的升级（P4 来源之外的单列计数）
      upgrade: p5Flag('release') ? upgradeCounters(actorName) : null,
      generatedAt: new Date().toISOString()
    });
  })
);

// ---------------- Requirements ----------------
function requirementNodeRows(requirementId) {
  return db
    .prepare('SELECT * FROM requirementReviewNodes WHERE requirementId = ? ORDER BY sequence, id')
    .all(requirementId);
}

function requirementNodeView(node) {
  const role = flowStepByKey('requirement', node.roleKey);
  return {
    ...node,
    // 历史实例没有 nodeType 列值，统一按审批节点解释，避免在途流程卡住
    nodeType: node.nodeType === 'notify' ? 'notify' : 'approval',
    skipped: Boolean(node.skipped),
    reviewers: safeJson(node.reviewers, []),
    reviewerMembers: safeJson(node.reviewers, []).map(memberOf),
    checklist: safeJson(node.checklist, []),
    reviewerMember: node.reviewer ? memberOf(node.reviewer) : null,
    roleDuty: role?.duty || ''
  };
}

function requirementNodeViewRows(requirementId) {
  return requirementNodeRows(requirementId).map(requirementNodeView);
}

/**
 * 通知节点到达即自动完成：沿链路把最前面的连续通知节点标记为 notified 并推送消息，
 * 直到遇到第一个待审批节点（或链路结束）。审批节点逻辑完全不变。
 * @returns 第一个待审批节点；null 表示链路已走完
 */
function settleNotifyNodes(loadNodes, markNotified, announce) {
  let next = nextPendingNode(orderedNodes(loadNodes()));
  while (next && next.nodeType === 'notify') {
    markNotified(next);
    const following = nextPendingNode(orderedNodes(loadNodes()));
    announce(next, following);
    next = following;
  }
  return next;
}

/** 需求评审链上的通知节点自动完成 */
function settleRequirementNotifyNodes(requirement, actorName, now) {
  const mark = db.prepare(
    "UPDATE requirementReviewNodes SET decision = 'notified', decidedAt = ? WHERE id = ? AND decision = 'pending'"
  );
  return settleNotifyNodes(
    () => requirementNodeViewRows(requirement.id),
    (node) => mark.run(now, node.id),
    (node, following) => {
      for (const recipient of node.reviewers) {
        notify({
          kind: 'req_notify',
          title: `知会：${requirement.code} ${requirement.title}`,
          body:
            `「${node.roleLabel}」节点已到达：${node.roleDuty || '请知悉'}` +
            `${following ? `，后续由「${following.roleLabel}」节点继续评审。` : '，本次需求评审流程结束。'}`,
          recipient,
          sender: actorName,
          link: `/requirements/${requirement.id}`
        });
      }
    }
  );
}

/** 需求四阶段归属：提出人在详情页按阶段看当前节点的详情 */
const REQUIREMENT_STAGES = {
  draft: { key: 'draft', label: '提出需求', index: 1 },
  reviewing: { key: 'review', label: '需求评审', index: 2 },
  withdrawn: { key: 'review', label: '需求评审', index: 2 },
  rejected: { key: 'review', label: '评审结束', index: 2 },
  approved: { key: 'project', label: '项目立项', index: 3 },
  // 已转立项的需求处于「交付推进」阶段，与步骤条把「交付完成」标为当前保持一致
  converted: { key: 'delivery', label: '交付完成', index: 4 },
  completed: { key: 'delivery', label: '交付完成', index: 4 }
};

function stageProjectBrief(projectId) {
  if (!projectId) return null;
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) return null;
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);
  const view = viewProject(project, tasks, { health: computeProjectHealth(project.id) });
  return {
    id: project.id,
    code: project.code,
    name: project.name,
    owner: project.owner,
    ownerMember: memberOf(project.owner),
    status: project.status,
    statusLabel: PROJECT_STATUS[project.status]?.label || project.status,
    startDate: project.startDate || '',
    endDate: project.endDate || '',
    progress: view.progress,
    taskStats: view.taskStats,
    completedAt: project.completedAt || null
  };
}

/** 交付阶段的上位机版本：由版本记录反向关联到本项目 */
function stageVersionRows(projectId) {
  if (!projectId) return [];
  return db
    .prepare(
      `SELECT v.id, v.version, v.status, v.releaseDate, v.releasedAt, v.operator, v.notes,
              s.id AS softwareId, s.name AS softwareName, s.code AS softwareCode
       FROM softwareVersions v
       JOIN controlSoftware s ON s.id = v.softwareId
       WHERE v.projectId = ?
       ORDER BY v.id DESC`
    )
    .all(projectId)
    .map((row) => ({
      ...row,
      statusMeta: SOFTWARE_VERSION_STATUS[row.status] || SOFTWARE_VERSION_STATUS.pending
    }));
}

/** 当前卡在谁手里：等待时长从上一个已结论节点的提交时间起算，首节点用链路发起的时间 */
function chainReviewBrief(requirement, ordered, extra) {
  const active = nextPendingNode(ordered);
  if (!active) return null;
  const decided = ordered.filter((node) => node.decision !== 'pending' && node.decidedAt);
  const since = decided.length
    ? decided[decided.length - 1].decidedAt
    : ordered[0]?.createdAt || requirement.updatedAt;
  return {
    nodeId: active.id,
    label: active.roleLabel,
    duty: active.roleDuty,
    sequence: active.sequence,
    reviewers: active.reviewers,
    reviewerMembers: active.reviewerMembers,
    decidedCount: ordered.filter((node) => node.decision !== 'pending').length,
    nodeCount: ordered.length,
    waitingSince: since,
    waitingDays: Math.max(0, daysBetween(toDateStr(new Date(since)), toDateStr())),
    ...extra
  };
}

/** 有进行中变更时，评审现场就是变更链：原需求评审链已中止，不再对外报进度 */
function stageReviewBrief(requirement, nodes, liveChange) {
  if (liveChange) {
    return chainReviewBrief(requirement, orderedNodes(liveChange.nodes), {
      isChange: true,
      changeCode: liveChange.code
    });
  }
  if (requirement.status !== 'reviewing') return null;
  return chainReviewBrief(requirement, orderedNodes(nodes), { isChange: false });
}

function requirementStageView(requirement, nodes, liveChange) {
  const stage = liveChange ? REQUIREMENT_STAGES.reviewing : REQUIREMENT_STAGES[requirement.status] || REQUIREMENT_STAGES.draft;
  const projectRow = requirement.projectId
    ? db.prepare('SELECT * FROM projects WHERE id = ?').get(requirement.projectId)
    : null;
  return {
    ...stage,
    statusLabel: REQUIREMENT_STATUS[requirementDisplayStatus(requirement, liveChange)]?.label || requirement.status,
    review: stageReviewBrief(requirement, nodes, liveChange),
    project: stageProjectBrief(requirement.projectId),
    versions: stageVersionRows(requirement.projectId),
    // 交付产出物里的项目文档：与项目详情的文档列表同一来源（手动登记 + 合并需求随附）
    documents: projectRow ? projectDocumentsView(projectRow, siblingsOf(requirement)).documents : []
  };
}

/** 发起需求评审只属于这条需求的提出人 */
function assertReviewInitiator(req, requirement) {
  if (req.actorName !== requirement.proposer) {
    throw httpError(403, `只有提出人「${requirement.proposer}」本人可以发起本需求的评审`);
  }
}

/**
 * 可立项的需求集合：评审结束后，只有创建项目权限 + 在这条需求的审批链上提交过结论的账号能把需求转项目。
 * 无创建项目权限时直接空集，前端据此隐藏转项目入口。
 * requirements.reviewer 兜住早期单节点评审（没有节点记录，结论只写在需求上）。
 */
function convertibleRequirementIds(req) {
  if (!can(req.actor, 'project:create')) return new Set();
  return new Set(
    db
      .prepare(
        `SELECT DISTINCT requirementId AS id FROM requirementReviewNodes
          WHERE reviewer = ? AND decision <> 'pending'
          UNION SELECT DISTINCT rc.requirementId AS id FROM requirementChangeNodes rcn
                JOIN requirementChanges rc ON rc.id = rcn.changeId
           WHERE rcn.reviewer = ? AND rcn.decision <> 'pending'
          UNION SELECT id FROM requirements WHERE reviewer = ?`
      )
      .all(req.actorName, req.actorName, req.actorName)
      .map((row) => Number(row.id))
  );
}

/**
 * 把发起弹窗里选好的各节点评审人落成评审节点。
 * 调用方负责开事务并写入 requirements.status，这里只做校验与插入。
 */
function insertRequirementReviewNodes(requirement, body, now) {
  const chain = Array.isArray(body.chain) ? body.chain : [];
  const steps = flowChain('requirement', { excluding: [requirement.proposer] });
  if (chain.length !== steps.length) {
    throw httpError(400, '评审链路需覆盖流程配置的 ' + steps.length + ' 个节点，请在系统设置中调整审批流');
  }
  const insertNode = db.prepare(`
      INSERT INTO requirementReviewNodes
        (requirementId, roleKey, roleLabel, sequence, nodeType, skipped, skipReason, reviewers, decision, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const plans = [];
  steps.forEach((step, index) => {
    const input = chain[index] || {};
    const notifyNode = step.nodeType === 'notify';
    // 通知节点不做审批决策，也不参与跳过：到达即自动完成
    const skipped = !notifyNode && step.skippable && input.skipped === true;
    const skipReason = skipped ? text(input.skipReason) : '';
    if (skipped && skipReason.length < 2) throw httpError(400, `跳过「${step.label}」节点需要填写跳过原因`);
    const reviewers = skipped
      ? []
      : Array.from(
          new Set((Array.isArray(input.reviewers) ? input.reviewers : []).map((item) => text(item)).filter(Boolean))
        );
    if (!skipped) {
      const allowed = new Set(step.candidates.map((candidate) => candidate.name));
      if (!reviewers.length) reviewers.push(...step.defaultReviewers.filter((name) => allowed.has(name)));
      if (!reviewers.length) {
        throw httpError(
          400,
          notifyNode ? `请为通知节点「${step.label}」选择通知对象` : `请为「${step.label}」节点选择评审人`
        );
      }
      for (const reviewer of reviewers) {
        if (!allowed.has(reviewer)) {
          throw httpError(
            400,
            notifyNode
              ? `${reviewer} 不是「${step.label}」通知节点的可选通知对象`
              : `${reviewer} 不是「${step.label}」节点的可选评审人`
          );
        }
      }
    }
    insertNode.run(
      requirement.id,
      step.key,
      step.label,
      step.sequence,
      step.nodeType,
      skipped ? 1 : 0,
      skipReason,
      JSON.stringify(reviewers),
      skipped ? 'skipped' : 'pending',
      now
    );
    plans.push({ step, reviewers });
  });
  // 通知节点没有审批结论，至少保留一个有评审人的审批节点才能对需求做出结论
  const approvalPlans = plans.filter((plan) => plan.step.nodeType !== 'notify' && plan.reviewers.length > 0);
  if (!approvalPlans.length) throw httpError(400, '评审链路至少需要一个审批节点');

  const reviewNotifiers = Array.from(
    new Set(
      (Array.isArray(body.notifiers) ? body.notifiers.map((item) => text(item)).filter(Boolean) : []).concat([
        requirement.proposer
      ])
    )
  );
  return { plans, reviewNotifiers };
}

/** 评审链落地后先自动完成前置的通知节点，再通知第一个审批节点的评审人 */
function notifyFirstReviewNode(requirement, actorName) {
  settleRequirementNotifyNodes(requirement, actorName, new Date().toISOString());
  const reviewNodes = requirementNodeViewRows(requirement.id);
  const first = nextPendingNode(reviewNodes);
  if (first) {
    for (const reviewer of first.reviewers) {
      notify({
        kind: 'req_review_todo',
        title: `待评审：${requirement.code} ${requirement.title}`,
        body: `需求评审流程已发起，你是「${first.roleLabel}」节点评审人。需确认：${first.roleDuty || '给出通过或驳回结论'}。`,
        recipient: reviewer,
        sender: actorName,
        link: `/requirements/${requirement.id}`
      });
    }
  }
  return reviewNodes;
}

app.get(
  '/api/requirements/review-config',
  route((req, res) => {
    res.json({
      // 录入新需求时提出人就是当前账号，候选人要与创建接口同一口径排除本人
      steps: flowChain('requirement', { excluding: [req.actorName] }),
      statuses: REQUIREMENT_STATUS,
      members: memberDirectory()
    });
  })
);

app.get(
  '/api/requirements',
  route((req, res) => {
    const status = text(req.query.status);
    const q = text(req.query.q).toLowerCase();
    let requirements = db
      .prepare(
        `SELECT r.*, p.code AS projectCode, p.name AS projectName,
                sv.version AS softwareVersion, s.id AS softwareId, s.code AS softwareCode, s.name AS softwareName,
                (SELECT c.code FROM requirementChanges c
                  WHERE c.requirementId = r.id AND c.status = 'reviewing'
                  ORDER BY c.id DESC LIMIT 1) AS pendingChangeCode
         FROM requirements r
         LEFT JOIN projects p ON p.id = r.projectId
         LEFT JOIN softwareVersions sv ON sv.id = r.softwareVersionId
         LEFT JOIN controlSoftware s ON s.id = sv.softwareId
         ORDER BY
           CASE r.status WHEN 'draft' THEN 0 WHEN 'reviewing' THEN 1 WHEN 'approved' THEN 2 WHEN 'converted' THEN 3 ELSE 4 END,
           r.createdAt DESC`
      )
      .all();

    requirements = scopeRequirements(req, requirements).map((requirement) => ({
      ...requirement,
      // 变更评审并入「评审中」档，语义区分靠 pendingChangeCode / activeChange 字段
      displayStatus: requirement.pendingChangeCode ? 'reviewing' : requirement.status
    }));

    if (status && status !== 'all') {
      requirements = requirements.filter((requirement) => requirement.displayStatus === status);
    }
    if (q) {
      requirements = requirements.filter((requirement) =>
        [requirement.title, requirement.code, requirement.description, requirement.proposer, requirement.source]
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }

    const counts = requirements.reduce(
      (acc, requirement) => ({ ...acc, [requirement.displayStatus]: (acc[requirement.displayStatus] || 0) + 1 }),
      {
        all: 0,
        draft: 0,
        reviewing: 0,
        approved: 0,
        converted: 0,
        completed: 0,
        rejected: 0,
        withdrawn: 0
      }
    );
    counts.all = requirements.length;

    const convertible = convertibleRequirementIds(req);
    res.json({
      requirements: requirements.map((requirement) => ({
        ...requirement,
        proposerMember: memberOf(requirement.proposer),
        reviewerMember: requirement.reviewer ? memberOf(requirement.reviewer) : null,
        // 变更评审期间内容还在改，先不给出立项入口
        canConvert:
          requirement.status === 'approved' && !requirement.pendingChangeCode && convertible.has(requirement.id)
      })),
      counts,
      scopeNote: scopeHint(req, 'requirement')
    });
  })
);

app.get(
  '/api/requirements/:id',
  route((req, res) => {
    const requirement = db
      .prepare(
        `SELECT r.*, p.code AS projectCode, p.name AS projectName, p.status AS projectStatus,
                p.owner AS projectOwner,
                p.createdAt AS projectCreatedAt,
                sv.version AS softwareVersion, s.id AS softwareId, s.code AS softwareCode, s.name AS softwareName
         FROM requirements r
         LEFT JOIN projects p ON p.id = r.projectId
         LEFT JOIN softwareVersions sv ON sv.id = r.softwareVersionId
         LEFT JOIN controlSoftware s ON s.id = sv.softwareId
         WHERE r.id = ?`
      )
      .get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);
    const reviewNodes = requirementNodeViewRows(requirement.id);
    const activeChangeRow = pendingRequirementChange(requirement.id);
    const activeChange = activeChangeRow ? requirementChangeView(activeChangeRow) : null;
    const changeBlock = requirementChangeBlock(requirement);
    // 同一需求同一时间只允许一个进行中的需求变更；canChange 仍只受身份/权限/状态限制，
    // 冲突原因通过 changeGuard 返回，前端据此提示，提交时后端仍会 409 兜底
    const changeGuard = requirementChangeGuard(requirement);
    const mayProposeChange = req.actorName === requirement.proposer && can(req.actor, 'requirement:create');
    res.json({
      requirement: {
        ...requirement,
        proposerMember: memberOf(requirement.proposer),
        reviewerMember: requirement.reviewer ? memberOf(requirement.reviewer) : null,
        // 评审现场只有一个：变更评审期间需求内容在改，先不能立项
        displayStatus: requirementDisplayStatus(requirement, activeChange),
        canConvert:
          requirement.status === 'approved' && !activeChange && convertibleRequirementIds(req).has(requirement.id),
        canChange: mayProposeChange && !changeBlock,
        changeBlockReason: mayProposeChange ? changeBlock || changeGuard.reason : '',
        changeGuard
      },
      mergedWith: siblingsOf(requirement),
      reviewNodes,
      reviewFlow: flowChain('requirement', { excluding: [requirement.proposer] }),
      notifiers: safeJson(requirement.reviewNotifiers, []),
      stage: requirementStageView(requirement, reviewNodes, activeChange),
      changes: requirementChangeRows(requirement.id),
      notes: db
        .prepare('SELECT * FROM requirementNotes WHERE requirementId = ? ORDER BY id DESC')
        .all(requirement.id)
        .map((row) => noteView(row)),
      activeChange,
      activeChangeId: activeChange ? activeChange.id : null
    });
  })
);

app.post(
  '/api/requirements',
  route((req, res) => {
    assertPermission(req, 'requirement:create');
    const body = req.body || {};
    // draft：只存标题等已填内容，需求留在提出人手里，不进入评审流程
    const draft = body.draft === true;
    const title = text(body.title);
    if (title.length < 2) throw httpError(400, '请填写需求标题');
    const description = text(body.description);
    const businessValue = text(body.businessValue);
    const acceptanceCriteria = text(body.acceptanceCriteria);
    if (!draft) {
      if (!description) throw httpError(400, '请填写需求背景与描述');
      if (!businessValue) throw httpError(400, '请填写业务价值');
      if (!acceptanceCriteria) throw httpError(400, '请填写验收标准');
    }

    const now = new Date().toISOString();
    const code = nextCode('requirements', 'REQ', new Date().getFullYear());
    const priority = ['P0', 'P1', 'P2', 'P3'].includes(body.priority) ? body.priority : 'P2';
    // 提交评审即发起顺序评审，需求直接落到「评审中」；只有暂存才留在草稿
    const status = draft ? 'draft' : 'reviewing';
    const category = text(body.category) || '业务需求';
    // 期望完成时间提交评审时必填，草稿可以留空
    const parsedExpectedDate = parseDateInput(body.expectedDate, '期望完成时间');
    if (!parsedExpectedDate) {
      if (!draft) throw httpError(400, '请选择期望完成时间');
    } else if (parsedExpectedDate < toDateStr()) {
      throw httpError(400, '期望完成时间不能早于今天');
    }
    // 该列是 NOT NULL DEFAULT ''，草稿留空时写空串而不是 null
    const expectedDate = parsedExpectedDate || '';
    // 提出人固定为当前登录账号
    // 需求文档：上传文件与文档链接二选一，同时给出时以文件为准
    const docUrl = normalizeDocUrl(body.docUrl);
    const doc = text(body.attachment?.name) ? storeAttachment(body.attachment, '需求文档') : null;

    // 参考软件版本（可选）
    const softwareVersionId = body.softwareVersionId ? Number(body.softwareVersionId) : null;
    if (softwareVersionId) {
      const sw = db
        .prepare(
          `SELECT v.id, v.version, v.softwareId, s.name AS softwareName, s.status AS softwareStatus
           FROM softwareVersions v JOIN controlSoftware s ON s.id = v.softwareId
           WHERE v.id = ?`
        )
        .get(softwareVersionId);
      if (!sw) throw httpError(400, '所选版本不存在，请重新选择参考软件');
      assertSoftwareVisible(req, sw.softwareId);
    }

    // 契约 §4.2 create_requirement_draft：可选关联项目（必须可见）
    const projectId = body.projectId ? Number(body.projectId) : null;
    if (projectId) {
      const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
      if (!project) throw httpError(404, '关联项目不存在');
      assertProjectVisible(req, projectId);
    }

    // 需求与评审链路要一起落库，选人校验不过时不能留下没有节点的「评审中」需求
    let requirement;
    db.exec('BEGIN');
    try {
      const result = db
        .prepare(
          `INSERT INTO requirements
         (code, title, description, category, priority, source, proposer, businessValue, acceptanceCriteria,
          expectedDate, docName, docStored, docSize, docUrl, softwareVersionId, projectId, status, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          code,
          title,
          description,
          category,
          priority,
          text(body.source) || '内部提出',
          req.actorName,
          businessValue,
          acceptanceCriteria,
          expectedDate,
          doc?.name ?? null,
          doc?.storedName ?? null,
          doc?.size ?? null,
          doc ? '' : docUrl,
          softwareVersionId,
          projectId,
          status,
          now,
          now
        );
      requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(result.lastInsertRowid);
      if (!draft) {
        const { reviewNotifiers } = insertRequirementReviewNodes(requirement, body, now);
        db.prepare('UPDATE requirements SET reviewNotifiers = ? WHERE id = ?').run(
          JSON.stringify(reviewNotifiers),
          requirement.id
        );
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id);
    res.status(201).json({
      requirement: {
        ...requirement,
        proposerMember: memberOf(requirement.proposer)
      },
      reviewNodes: draft ? [] : notifyFirstReviewNode(requirement, req.actorName)
    });
  })
);

app.get(
  '/api/requirements/attachments/:storedName',
  route((req, res, next) => {
    const storedName = text(req.params.storedName);
    if (!/^[A-Za-z0-9._-]+$/.test(storedName)) throw httpError(400, '需求文档标识不合法');
    const record = db.prepare('SELECT id, docName FROM requirements WHERE docStored = ?').get(storedName);
    if (!record) throw httpError(404, '需求文档不存在');
    // 凭存储名反查需求后按需求可见性校验（参与该需求，或该需求所属项目可见）
    assertRequirementVisible(req, record.id);
    const file = path.join(uploadsDir, storedName);
    if (!fs.existsSync(file)) throw httpError(404, '原始需求文档已不在服务器上');
    res.download(file, record.docName || storedName, (error) => {
      if (error) next(error);
    });
  })
);

app.post(
  '/api/requirements/:id/review-flow',
  route((req, res) => {
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);
    assertReviewInitiator(req, requirement);
    if (requirement.status !== 'withdrawn') throw httpError(409, '该需求已发起过评审');

    const body = req.body || {};
    const now = new Date().toISOString();
    let reviewNotifiers;
    db.exec('BEGIN');
    try {
      // 撤回后重新发起：上一轮未走完的节点作废，按当前审批流重建链路
      db.prepare('DELETE FROM requirementReviewNodes WHERE requirementId = ?').run(requirement.id);
      ({ reviewNotifiers } = insertRequirementReviewNodes(requirement, body, now));
      db.prepare("UPDATE requirements SET status = 'reviewing', reviewNotifiers = ?, updatedAt = ? WHERE id = ?")
        .run(JSON.stringify(reviewNotifiers), now, requirement.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    const updated = db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id);
    res
      .status(201)
      .json({ requirement: updated, reviewNodes: notifyFirstReviewNode(updated, req.actorName) });
  })
);

app.post(
  '/api/requirements/:id/review-nodes/:nodeId/decision',
  route((req, res) => {
    assertPermission(req, 'requirement:review');
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);
    if (requirement.status !== 'reviewing') throw httpError(409, '该需求当前不在评审中');
    const liveChange = pendingRequirementChange(requirement.id);
    if (liveChange) {
      throw httpError(409, `「${liveChange.code}」正在做需求变更评审，原需求评审链已中止，请到变更评审链上提交结论`);
    }

    const nodes = requirementNodeRows(requirement.id).map(requirementNodeView);
    const ordered = orderedNodes(nodes);
    const node = ordered.find((item) => item.id === Number(req.params.nodeId));
    if (!node) throw httpError(404, '评审节点不存在');
    const active = nextPendingNode(ordered);
    if (!active || active.id !== node.id) throw httpError(409, '请按评审链路顺序提交结论');
    if (node.nodeType === 'notify') throw httpError(409, '通知节点无需审批，到达后会自动完成并推进流程');
    if (!node.reviewers.includes(req.actorName)) throw httpError(403, '你不是该节点的评审人');

    const decision = text(req.body?.decision);
    if (!['approved', 'rejected'].includes(decision)) throw httpError(400, '评审结论无效');
    const note = text(req.body?.note);
    if (decision === 'rejected' && note.length < 2) throw httpError(400, '驳回需求时请填写评审意见');
    const checklist = Array.isArray(req.body?.checklist) ? req.body.checklist.map((item) => text(item)) : [];
    const step = flowStepByKey('requirement', node.roleKey);
    if (decision === 'approved' && step?.checklist?.length && checklist.filter(Boolean).length < step.checklist.length) {
      throw httpError(400, '通过前需逐项确认本节点的评审要点');
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE requirementReviewNodes SET decision = ?, reviewer = ?, note = ?, checklist = ?, decidedAt = ? WHERE id = ?`
    ).run(decision, req.actorName, note, JSON.stringify(checklist), now, node.id);

    const link = `/requirements/${requirement.id}`;
    if (decision === 'rejected') {
      db.prepare(
        "UPDATE requirements SET status = 'rejected', reviewer = ?, reviewNote = ?, reviewedAt = ?, updatedAt = ? WHERE id = ?"
      ).run(req.actorName, note, now, now, requirement.id);
      notify({
        kind: 'req_rejected',
        title: `需求被驳回：${requirement.code} ${requirement.title}`,
        body: `${req.actorName}（${node.roleLabel}）驳回了该需求：${note}`,
        recipient: requirement.proposer,
        sender: req.actorName,
        link
      });
      for (const recipient of safeJson(requirement.reviewNotifiers, [])) {
        if (recipient === requirement.proposer) continue;
        notify({
          kind: 'req_rejected',
          title: `需求评审已终止：${requirement.code} ${requirement.title}`,
          body: `「${node.roleLabel}」节点由 ${req.actorName} 驳回，需求评审流程结束。`,
          recipient,
          sender: req.actorName,
          link
        });
      }
      res.json({ requirement: db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id), reviewNodes: requirementNodeViewRows(requirement.id) });
      return;
    }

    // 后续若是通知节点，到达即自动完成并继续推进，直到下一个审批节点或链路结束
    const next = settleRequirementNotifyNodes(requirement, req.actorName, now);
    if (next) {
      db.prepare('UPDATE requirements SET updatedAt = ? WHERE id = ?').run(now, requirement.id);
      for (const reviewer of next.reviewers) {
        notify({
          kind: 'req_review_todo',
          title: `待评审：${requirement.code} ${requirement.title}`,
          body: `${req.actorName} 已通过「${node.roleLabel}」节点，请完成「${next.roleLabel}」节点评审：${next.roleDuty || '给出结论'}`,
          recipient: reviewer,
          sender: req.actorName,
          link
        });
      }
    } else {
      db.prepare(
        "UPDATE requirements SET status = 'approved', reviewer = ?, reviewNote = ?, reviewedAt = ?, updatedAt = ? WHERE id = ?"
      ).run(req.actorName, note || '评审链路全部通过，进入待立项池。', now, now, requirement.id);
      const recipients = new Set([requirement.proposer, req.actorName, ...safeJson(requirement.reviewNotifiers, [])]);
      for (const recipient of recipients) {
        notify({
          kind: 'req_approved',
          title: `需求评审通过：${requirement.code} ${requirement.title}`,
          body: `${node.roleLabel}（${req.actorName}）为最后一个节点，需求已通过评审，可转为项目。`,
          recipient,
          sender: req.actorName,
          link
        });
      }
    }
    res.json({
      requirement: db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id),
      reviewNodes: requirementNodeViewRows(requirement.id)
    });
  })
);

app.post(
  '/api/requirements/:id/withdraw',
  route((req, res) => {
    assertPermission(req, 'requirement:create');
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);
    if (requirement.status === 'draft') throw httpError(409, '草稿还没有提交评审，无需撤回');
    const withdrawBlock = pendingRequirementChange(requirement.id);
    if (withdrawBlock) {
      throw httpError(409, `「${withdrawBlock.code}」正在做需求变更评审，请先撤回这次变更，再撤回需求`);
    }
    if (!WITHDRAWABLE_REQUIREMENT_STATUS.includes(requirement.status)) {
      const label = REQUIREMENT_STATUS[requirement.status]?.label || requirement.status;
      throw httpError(409, `该需求已「${label}」，评审已结束，无需撤回`);
    }
    if (req.actorName !== requirement.proposer) throw httpError(403, '只有提出人本人可以撤回该需求');

    const reason = text(req.body?.reason);
    const now = new Date().toISOString();
    db.prepare("UPDATE requirements SET status = 'withdrawn', updatedAt = ? WHERE id = ?").run(now, requirement.id);

    const active = nextPendingNode(orderedNodes(requirementNodeRows(requirement.id).map(requirementNodeView)));
    const recipients = new Set(
      [...(Array.isArray(active?.reviewers) ? active.reviewers : []), ...safeJson(requirement.reviewNotifiers, [])]
        .filter(Boolean)
    );
    recipients.delete(req.actorName);
    for (const recipient of recipients) {
      notify({
        kind: 'req_withdrawn',
        title: `需求已撤回：${requirement.code} ${requirement.title}`,
        body: `${req.actorName} 撤回了该需求${reason ? `，说明：${reason}` : ''}，评审流程到此为止。`,
        recipient,
        sender: req.actorName,
        link: `/requirements/${requirement.id}`,
        createdAt: now
      });
    }
    audit(req.actor, 'withdraw_requirement', requirement.code, reason || '提出人撤回需求');
    res.json({
      requirement: db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id),
      reviewNodes: requirementNodeViewRows(requirement.id),
      notified: recipients.size
    });
  })
);

// 提出人催评审：只提醒当前节点的评审人，邮件与信鸿通道走同一个通知服务但尚未接通
app.post(
  '/api/requirements/:id/remind',
  route((req, res) => {
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);
    if (req.actorName !== requirement.proposer) {
      throw httpError(403, `只有提出人「${requirement.proposer}」本人可以提醒本需求的评审人`);
    }
    const liveChangeRow = pendingRequirementChange(requirement.id);
    const note = text(req.body?.note).slice(0, 200);
    // 催办永远跟着当前生效的那条链：有变更在评就催变更链，不再催已中止的原链
    if (liveChangeRow) {
      const change = requirementChangeView(liveChangeRow);
      const activeChangeNode = nextPendingNode(orderedNodes(change.nodes));
      if (!activeChangeNode || !activeChangeNode.reviewers.length) {
        throw httpError(409, `变更「${change.code}」的「${activeChangeNode?.roleLabel || '当前'}」节点还没有评审人`);
      }
      const changeDecided = change.nodes.filter((node) => node.decision !== 'pending').length;
      const changeResults = dispatchNotification({
        recipients: activeChangeNode.reviewers,
        channels: req.body?.channels,
        kind: 'req_change_remind',
        title: `变更评审提醒：${requirement.code} ${change.code}`,
        body:
          `${req.actorName} 提醒你提交需求变更「${activeChangeNode.roleLabel}」节点的结论` +
          `${note ? `，附言：${note}` : ''}。前面 ${changeDecided}/${change.nodes.length} 个节点已完成评审。`,
        sender: req.actorName,
        link: `/requirements/${requirement.id}`,
        createdAt: new Date().toISOString()
      });
      const changeSummary = channelSummary(changeResults);
      audit(
        req.actor,
        'remind_requirement_change',
        `${requirement.code}/${change.code}`,
        `提醒 ${activeChangeNode.reviewers.join('、')} 完成「${activeChangeNode.roleLabel}」变更评审节点 · 站内 ${changeSummary.delivered} 人${changeSummary.note ? ` · ${changeSummary.note}` : ''}`
      );
      res.json({
        reviewers: activeChangeNode.reviewers,
        channels: changeResults,
        notified: changeSummary.delivered,
        pendingChannels: changeSummary.pendingChannels
      });
      return;
    }
    if (requirement.status !== 'reviewing') {
      throw httpError(409, '需求当前不在顺序评审中，没有需要提醒的评审人');
    }
    const nodes = requirementNodeViewRows(requirement.id);
    const active = nextPendingNode(orderedNodes(nodes));
    if (!active || !active.reviewers.length) {
      throw httpError(409, `「${active?.roleLabel || '当前'}」节点还没有评审人，请先发起顺序评审`);
    }
    const decidedCount = nodes.filter((node) => node.decision !== 'pending').length;
    const results = dispatchNotification({
      recipients: active.reviewers,
      channels: req.body?.channels,
      kind: 'req_review_remind',
      title: `评审提醒：${requirement.code} ${requirement.title}`,
      body: `${req.actorName} 提醒你提交「${active.roleLabel}」节点的结论${note ? `，附言：${note}` : ''}。前面 ${decidedCount}/${nodes.length} 个节点已完成评审。`,
      sender: req.actorName,
      link: `/requirements/${requirement.id}`,
      createdAt: new Date().toISOString()
    });
    const summary = channelSummary(results);
    audit(
      req.actor,
      'remind_requirement',
      requirement.code,
      `提醒 ${active.reviewers.join('、')} 完成「${active.roleLabel}」节点评审 · 站内 ${summary.delivered} 人${summary.note ? ` · ${summary.note}` : ''}`
    );
    res.json({
      reviewers: active.reviewers,
      channels: results,
      notified: summary.delivered,
      pendingChannels: summary.pendingChannels
    });
  })
);

/** 需求变更列表视图：按发起时间倒序，含每次变更的审批链与差异 */
function requirementChangeRows(requirementId) {
  return db
    .prepare('SELECT * FROM requirementChanges WHERE requirementId = ? ORDER BY createdAt DESC, id DESC')
    .all(requirementId)
    .map(requirementChangeView);
}

/** 需求变更评审链上的通知节点自动完成 */
function settleRequirementChangeNotifyNodes(change, requirement, actorName, now) {
  const mark = db.prepare(
    "UPDATE requirementChangeNodes SET decision = 'notified', decidedAt = ? WHERE id = ? AND decision = 'pending'"
  );
  return settleNotifyNodes(
    () => requirementChangeNodeRows(change.id).map(requirementChangeNodeView),
    (node) => mark.run(now, node.id),
    (node, following) => {
      for (const recipient of node.reviewers) {
        notify({
          kind: 'req_change_notify',
          title: `知会：需求变更 ${requirement.code} ${change.code}`,
          body:
            `「${node.roleLabel}」节点已到达：${node.roleDuty || '请知悉'}` +
            `${following ? `，后续由「${following.roleLabel}」节点继续审批。` : '，本次变更评审流程结束。'}`,
          recipient,
          sender: actorName,
          link: `/requirements/${requirement.id}`
        });
      }
    }
  );
}

// 已提交评审、尚未交付完成的需求，由提出人发起变更，重新走一遍需求评审链
app.post(
  '/api/requirements/:id/change',
  route((req, res) => {
    assertPermission(req, 'requirement:create');
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);
    if (req.actorName !== requirement.proposer) {
      throw httpError(403, `只有提出人「${requirement.proposer}」本人可以发起本需求的变更`);
    }
    const block = requirementChangeBlock(requirement);
    if (block) throw httpError(409, block);
    // 同一需求同一时间只允许一个进行中的需求变更
    assertRequirementChangeAllowed(requirement);

    const body = req.body || {};
    const docUrl = normalizeDocUrl(body.docUrl);
    const docFile = text(body.attachment?.name) ? storeAttachment(body.attachment, '需求文档') : null;
    let doc;
    if (docFile) doc = { name: docFile.name, stored: docFile.storedName, size: docFile.size, url: '' };
    else if (docUrl) doc = { name: null, stored: null, size: null, url: docUrl };
    else if (body.clearDoc) doc = { name: null, stored: null, size: null, url: '' };

    const { reason, before, patch, summary } = buildRequirementChange(requirement, body, doc);

    const steps = flowChain('requirement', { excluding: [requirement.proposer] });
    const chain = Array.isArray(body.chain) ? body.chain : [];
    if (chain.length !== steps.length) {
      throw httpError(400, `变更评审链需覆盖流程配置的 ${steps.map((step) => step.label).join('、')} 共 ${steps.length} 个节点`);
    }
    const prepared = steps.map((step, index) => {
      const notifyNode = step.nodeType === 'notify';
      const reviewers = uniqueNames(chain[index]?.reviewers);
      const allowed = new Set(step.candidates.map((candidate) => candidate.name));
      if (!reviewers.length) reviewers.push(...step.defaultReviewers.filter((name) => allowed.has(name)));
      if (!reviewers.length) {
        throw httpError(
          400,
          notifyNode ? `请为通知节点「${step.label}」选择通知对象` : `请为「${step.label}」节点选择评审人`
        );
      }
      for (const name of reviewers) {
        if (!allowed.has(name)) {
          throw httpError(
            400,
            notifyNode
              ? `${name} 不是「${step.label}」通知节点的可选通知对象`
              : `${name} 不能作为「${step.label}」节点的评审人`
          );
        }
      }
      return { step, reviewers };
    });
    if (!prepared.some((item) => item.step.nodeType !== 'notify' && item.reviewers.length)) {
      throw httpError(400, '变更评审链至少需要一个审批节点');
    }
    const notifiers = uniqueNames(body.notifiers);

    const now = new Date().toISOString();
    const code = nextCode('requirementChanges', 'RC', new Date().getFullYear());
    // 发起变更前先记住原链卡在谁手里，中止后要告诉他要评的人这次不用评了
    const suspendedNode =
      requirement.status === 'reviewing'
        ? nextPendingNode(orderedNodes(requirementNodeViewRows(requirement.id)))
        : null;
    const insertNode = db.prepare(`
      INSERT INTO requirementChangeNodes
        (changeId, roleKey, roleLabel, sequence, nodeType, reviewers, decision, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
    `);
    db.exec('BEGIN');
    let changeId;
    try {
      // 事务内再查一次，保证并发重复提交也只有一个能落库
      assertRequirementChangeAllowed(requirement);
      const created = db
        .prepare(
          `INSERT INTO requirementChanges
           (requirementId, code, status, applicant, reason, summary, before, patch, projectId, abortedNodes, notifiers, createdAt)
           VALUES (?, ?, 'reviewing', ?, ?, ?, ?, ?, ?, '[]', ?, ?)`
        )
        .run(
          requirement.id,
          code,
          req.actorName,
          reason,
          summary,
          JSON.stringify(before),
          JSON.stringify(patch),
          requirement.projectId ?? null,
          JSON.stringify(notifiers),
          now
        );
      changeId = Number(created.lastInsertRowid);
      for (const item of prepared) {
        insertNode.run(
          changeId,
          item.step.key,
          item.step.label,
          item.step.sequence,
          item.step.nodeType,
          JSON.stringify(item.reviewers),
          now
        );
      }
      const abortedNodes = abortRequirementReviewChain(requirement.id, code);
      db.prepare('UPDATE requirementChanges SET abortedNodes = ? WHERE id = ?').run(
        JSON.stringify(abortedNodes),
        changeId
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    if (suspendedNode) {
      for (const name of suspendedNode.reviewers) {
        notify({
          kind: 'req_review_suspended',
          title: `需求评审已中止：${requirement.code} ${requirement.title}`,
          body:
            `${req.actorName} 发起了需求变更 ${code}，「${suspendedNode.roleLabel}」节点不再单独评审，` +
            `改由变更评审链裁决；变更被驳回或撤回后原评审链会从该节点继续。`,
          recipient: name,
          sender: req.actorName,
          link: `/requirements/${requirement.id}`
        });
      }
    }
    const change = db.prepare('SELECT * FROM requirementChanges WHERE id = ?').get(changeId);
    const firstNode = settleRequirementChangeNotifyNodes(change, requirement, req.actorName, now);
    for (const name of firstNode?.reviewers || []) {
      notify({
        kind: 'req_change_todo',
        title: `待评审：需求变更 ${requirement.code} ${code}`,
        body:
          `${req.actorName} 对「${requirement.title}」发起变更，你是「${firstNode.roleLabel}」节点评审人。` +
          `变更原因：${reason}。改动：${summary}`,
        recipient: name,
        sender: req.actorName,
        link: `/requirements/${requirement.id}`
      });
    }
    audit(req.actor, 'create_requirement_change', `${requirement.code}/${code}`, `提出人发起需求变更：${summary}`);

    res.status(201).json({
      requirement: db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id),
      changes: requirementChangeRows(requirement.id),
      activeChangeId: changeId
    });
  })
);

app.post(
  '/api/requirements/changes/:changeId/nodes/:nodeId/decision',
  route((req, res) => {
    assertPermission(req, 'requirement:review');
    const change = db.prepare('SELECT * FROM requirementChanges WHERE id = ?').get(req.params.changeId);
    if (!change) throw httpError(404, '需求变更申请不存在');
    if (change.status !== 'reviewing') {
      const label = REQUIREMENT_CHANGE_STATUS[change.status]?.label || change.status;
      throw httpError(409, `该变更已「${label}」，不能再次提交评审结论`);
    }
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(change.requirementId);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);

    const ordered = orderedNodes(requirementChangeNodeRows(change.id).map(requirementChangeNodeView));
    const node = ordered.find((item) => item.id === Number(req.params.nodeId));
    if (!node) throw httpError(404, '评审节点不存在');
    const active = nextPendingNode(ordered);
    if (!active || active.id !== node.id) throw httpError(409, '请按变更评审链路顺序提交结论');
    if (node.nodeType === 'notify') throw httpError(409, '通知节点无需审批，到达后会自动完成并推进流程');
    if (!node.reviewers.includes(req.actorName)) throw httpError(403, '你不是该变更评审节点的评审人');

    const decision = text(req.body?.decision);
    if (!['approved', 'rejected'].includes(decision)) throw httpError(400, '评审结论无效');
    const note = text(req.body?.note);
    if (decision === 'rejected' && note.length < 2) throw httpError(400, '驳回需求变更时请填写评审意见');
    const checklist = Array.isArray(req.body?.checklist) ? req.body.checklist.map((item) => text(item)) : [];
    const step = flowStepByKey('requirement', node.roleKey);
    if (decision === 'approved' && step?.checklist?.length && checklist.filter(Boolean).length < step.checklist.length) {
      throw httpError(400, '通过前需逐项确认本节点的评审要点');
    }

    const now = new Date().toISOString();
    const link = `/requirements/${requirement.id}`;
    db.exec('BEGIN');
    try {
      db.prepare(
        'UPDATE requirementChangeNodes SET decision = ?, reviewer = ?, note = ?, checklist = ?, decidedAt = ? WHERE id = ?'
      ).run(decision, req.actorName, note, JSON.stringify(checklist), now, node.id);

      if (decision === 'rejected') {
        db.prepare("UPDATE requirementChanges SET status = 'rejected', finishedAt = ?, applyNote = ? WHERE id = ?").run(
          now,
          `【${node.roleLabel}】${req.actorName} 驳回：${note}`,
          change.id
        );
        // 需求内容没改，原评审链从断点接着评；若断点是通知节点则自动完成并继续
        let resumed = resumeRequirementReviewChain(change);
        if (resumed && requirement.status === 'reviewing') {
          resumed = settleRequirementNotifyNodes(requirement, req.actorName, now);
        }
        const resumedLabel = resumed ? `原需求评审链已从「${resumed.roleLabel}」节点继续。` : '';
        db.prepare('UPDATE requirements SET updatedAt = ? WHERE id = ?').run(now, requirement.id);
        notify({
          kind: 'req_change_rejected',
          title: `需求变更被驳回：${requirement.code} ${change.code}`,
          body: `「${node.roleLabel}」${req.actorName} 驳回了本次需求变更：${note}。需求内容维持变更前的版本。${resumedLabel}`,
          recipient: change.applicant,
          sender: req.actorName,
          link
        });
        for (const recipient of safeJson(change.notifiers, [])) {
          if (recipient === change.applicant) continue;
          notify({
            kind: 'req_change_rejected',
            title: `需求变更已终止：${requirement.code} ${change.code}`,
            body: `「${node.roleLabel}」节点由 ${req.actorName} 驳回，本次需求变更结束。${resumedLabel}`,
            recipient,
            sender: req.actorName,
            link
          });
        }
        if (resumed && requirement.status === 'reviewing') {
          for (const reviewer of resumed.reviewers) {
            notify({
              kind: 'req_review_todo',
              title: `待评审：${requirement.code} ${requirement.title}`,
              body: `需求变更 ${change.code} 被驳回，需求按原内容继续评审，轮到你作为「${resumed.roleLabel}」节点评审人。`,
              recipient: reviewer,
              sender: req.actorName,
              link
            });
          }
        }
      } else {
        // 后续若是通知节点，到达即自动完成并继续推进，直到下一个审批节点或链路结束
        const remaining = settleRequirementChangeNotifyNodes(change, requirement, req.actorName, now);
        const latest = orderedNodes(requirementChangeNodeRows(change.id).map(requirementChangeNodeView));
        if (remaining) {
          db.prepare('UPDATE requirements SET updatedAt = ? WHERE id = ?').run(now, requirement.id);
          for (const reviewer of remaining.reviewers) {
            notify({
              kind: 'req_change_todo',
              title: `待评审：需求变更 ${requirement.code} ${change.code}`,
              body: `「${node.roleLabel}」节点已通过，轮到你作为「${remaining.roleLabel}」节点评审人。`,
              recipient: reviewer,
              sender: req.actorName,
              link
            });
          }
        } else {
          const updated = applyRequirementChange(requirement, safeJson(change.patch, {}), now);
          const path = latest.map((item) => item.roleLabel).join(' → ');
          db.prepare(
            `UPDATE requirementChanges
             SET status = 'approved', finishedAt = ?, appliedAt = ?, applyNote = ? WHERE id = ?`
          ).run(
            now,
            now,
            `${latest.length} 个节点顺序走完（${path}），变更内容已写回需求：${change.summary}`,
            change.id
          );
          // 变更评审就是这条需求的重新评审：原本还在评审中的需求，通过后直接进待立项池
          let outcome = '';
          if (requirement.status === 'reviewing') {
            // S3c / G8：reviewedAt 只在首次通过时写入，变更通过不覆盖原始评审时间
            db.prepare(
              "UPDATE requirements SET status = 'approved', reviewer = ?, reviewNote = ?, reviewedAt = COALESCE(reviewedAt, ?) WHERE id = ?"
            ).run(
              req.actorName,
              `变更 ${change.code} 的评审链路全部通过，需求按变更后的内容进入待立项池。`,
              now,
              requirement.id
            );
            outcome = '需求已按变更后的内容通过评审，进入待立项池。';
          }
          const notice = remindProjectOwner({ change, requirement: updated, reviewer: req.actorName });
          const recipients = new Set([
            change.applicant,
            requirement.proposer,
            ...safeJson(change.notifiers, []),
            ...latest.flatMap((item) => item.reviewers)
          ]);
          for (const recipient of recipients) {
            notify({
              kind: 'req_change_approved',
              title: `需求变更生效：${requirement.code} ${change.code}`,
              body:
                `变更已走完 ${latest.length} 个节点（${path}）并写回需求：${change.summary}。` +
                `${outcome}${notice ? `项目影响：${notice}。` : ''}`,
              recipient,
              sender: req.actorName,
              link
            });
          }
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    audit(
      req.actor,
      decision === 'approved' ? 'approve_requirement_change' : 'reject_requirement_change',
      `${requirement.code}/${change.code}`,
      `「${node.roleLabel}」节点由 ${req.actorName} 提交${decision === 'approved' ? '通过' : '驳回'}${note ? `：${note}` : ''}`
    );

    res.json({
      requirement: db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id),
      changes: requirementChangeRows(requirement.id)
    });
  })
);

app.post(
  '/api/requirements/changes/:changeId/withdraw',
  route((req, res) => {
    assertPermission(req, 'requirement:create');
    const change = db.prepare('SELECT * FROM requirementChanges WHERE id = ?').get(req.params.changeId);
    if (!change) throw httpError(404, '需求变更申请不存在');
    if (change.status !== 'reviewing') {
      const label = REQUIREMENT_CHANGE_STATUS[change.status]?.label || change.status;
      throw httpError(409, `该变更已「${label}」，无需撤回`);
    }
    if (req.actorName !== change.applicant) throw httpError(403, '只有变更发起人本人可以撤回申请');
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(change.requirementId);
    if (!requirement) throw httpError(404, '需求不存在');

    const now = new Date().toISOString();
    db.prepare("UPDATE requirementChanges SET status = 'withdrawn', finishedAt = ? WHERE id = ?").run(now, change.id);
    // 变更撤回后需求内容还是原样，被中止的原评审链回到断点继续；断点是通知节点则自动完成
    let resumed = resumeRequirementReviewChain(change);
    if (resumed && requirement.status === 'reviewing') {
      resumed = settleRequirementNotifyNodes(requirement, req.actorName, now);
    }
    const active = nextPendingNode(orderedNodes(requirementChangeNodeRows(change.id).map(requirementChangeNodeView)));
    for (const name of active?.reviewers ?? []) {
      notify({
        kind: 'req_change_withdrawn',
        title: `需求变更已撤回：${requirement.code} ${change.code}`,
        body: `${req.actorName} 撤回了「${active.roleLabel}」节点之前的需求变更，无需继续评审。`,
        recipient: name,
        sender: req.actorName,
        link: `/requirements/${requirement.id}`
      });
    }
    if (resumed && requirement.status === 'reviewing') {
      for (const name of resumed.reviewers) {
        notify({
          kind: 'req_review_todo',
          title: `待评审：${requirement.code} ${requirement.title}`,
          body: `需求变更 ${change.code} 已由 ${req.actorName} 撤回，需求按原内容继续评审，轮到你作为「${resumed.roleLabel}」节点评审人。`,
          recipient: name,
          sender: req.actorName,
          link: `/requirements/${requirement.id}`
        });
      }
    }
    audit(req.actor, 'withdraw_requirement_change', `${requirement.code}/${change.code}`, '提出人撤回需求变更');
    res.json({
      requirement: db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id),
      changes: requirementChangeRows(requirement.id)
    });
  })
);

// ---------------- Requirements Notes ----------------

/** 从备注内容里解析 @姓名 片段，按 MEMBERS 校验后去重返回 */
function extractMentions(content) {
  if (!content) return [];
  const names = new Set();
  const regex = /@([^\s@，。、!！?？,.:：;；\)）\]】>"'\n]+)/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const name = match[1].trim();
    if (!name) continue;
    const member = MEMBERS.find((m) => m.name === name);
    if (member) names.add(name);
  }
  return [...names];
}

/** 加载一条备注及其附件 */
function noteView(row) {
  const attachments = db
    .prepare('SELECT * FROM requirementNoteAttachments WHERE noteId = ? ORDER BY id ASC')
    .all(row.id);
  const replies = db
    .prepare(
      `SELECT id, noteId, content, mentionedNames, author, createdAt
        FROM requirementNoteReplies
        WHERE noteId = ?
        ORDER BY createdAt ASC`
    )
    .all(row.id)
    .map((r) => ({
      ...r,
      mentionedNames: safeJson(r.mentionedNames, []),
      authorMember: memberOf(r.author)
    }));
  const mentionedNames = safeJson(row.mentionedNames, []);
  return {
    ...row,
    mentionedNames,
    authorMember: memberOf(row.author),
    attachments: attachments.map((a) => ({
      ...a,
      url: a.mimeType.startsWith('image/')
        ? `/api/uploads/${a.storedName}`
        : null
    })),
    replyCount: replies.length,
    replies
  };
}

/** 加载一条 Issue 备注及其附件与回复 */
function issueNoteView(row) {
  const attachments = db
    .prepare('SELECT * FROM issueNoteAttachments WHERE noteId = ? ORDER BY id ASC')
    .all(row.id);
  const replies = db
    .prepare(
      `SELECT id, noteId, content, mentionedNames, author, createdAt
        FROM issueNoteReplies
        WHERE noteId = ?
        ORDER BY createdAt ASC`
    )
    .all(row.id)
    .map((r) => ({
      ...r,
      mentionedNames: safeJson(r.mentionedNames, []),
      authorMember: memberOf(r.author)
    }));
  return {
    ...row,
    mentionedNames: safeJson(row.mentionedNames, []),
    authorMember: memberOf(row.author),
    attachments: attachments.map((a) => ({
      ...a,
      url: a.mimeType.startsWith('image/') ? `/api/uploads/${a.storedName}` : null
    })),
    replyCount: replies.length,
    replies
  };
}

/** 列出某条 Issue 的备注（能看到 Issue 就能看到备注） */
function issueNotesView(issueId) {
  return db
    .prepare('SELECT * FROM issueNotes WHERE issueId = ? ORDER BY id DESC')
    .all(issueId)
    .map(issueNoteView);
}

/** 写入一条 Issue 处理记录：谁、何时、做了什么、前后值 */
function logIssueEvent(issueId, actor, action, options = {}) {
  db.prepare(
    `INSERT INTO issueEvents (issueId, actor, action, field, fromValue, toValue, detail, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    issueId,
    actor,
    action,
    options.field ?? null,
    options.fromValue ?? null,
    options.toValue ?? null,
    options.detail ?? '',
    new Date().toISOString()
  );
}

/** 列出某条 Issue 的处理记录：时间倒序，与需求变更记录一致 */
function issueEventsView(issueId) {
  return db
    .prepare(
      `SELECT id, issueId, actor, action, field, fromValue, toValue, detail, createdAt
        FROM issueEvents
        WHERE issueId = ?
        ORDER BY createdAt DESC, id DESC`
    )
    .all(issueId)
    .map((event) => ({ ...event, actorMember: memberOf(event.actor) }));
}

/** 列出需求的备注（能看到需求就能看到备注） */
app.get(
  '/api/requirements/:id/notes',
  route((req, res) => {
    const requirement = db.prepare('SELECT id FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);
    const notes = db
      .prepare(
        `SELECT * FROM requirementNotes
          WHERE requirementId = ?
          ORDER BY id DESC`
      )
      .all(requirement.id)
      .map(noteView);
    res.json({ notes });
  })
);

/** 添加备注：需要对需求有编辑权限；支持 @提及 和附件（base64） */
app.post(
  '/api/requirements/:id/notes',
  route((req, res) => {
    assertPermission(req, 'requirement:create');
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);

    const content = text(req.body?.content);
    if (content.length < 1) throw httpError(400, '请填写备注内容');
    if (content.length > 500) throw httpError(400, '备注内容不能超过 500 字');

    // 附件处理：数组，每项 { name, data: base64, type }
    const attachmentsRaw = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (attachmentsRaw.length > 5) throw httpError(400, '每条备注最多 5 个附件');
    const totalBytesAllowed = 20 * 1024 * 1024; // 单条备注总上限 20MB
    const storedAttachments = [];
    let totalBytes = 0;
    for (const file of attachmentsRaw) {
      const name = text(file?.name);
      if (!name) throw httpError(400, '附件缺少文件名');
      const raw = typeof file?.data === 'string' ? file.data : '';
      if (!raw) throw httpError(400, `附件 ${name} 内容为空，请重新上传`);
      const extension = attachmentLabel(name);
      if (!ATTACHMENT_EXTENSIONS.includes(extension)) {
        throw httpError(
          400,
          `附件 ${name} 格式不支持，请上传 ${ATTACHMENT_EXTENSIONS.slice(0, 8).join(' / ')} 格式`
        );
      }
      const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
      const buffer = Buffer.from(base64, 'base64');
      if (!buffer.length) throw httpError(400, `附件 ${name} 内容为空，请重新上传`);
      if (buffer.length > MAX_ATTACHMENT_BYTES) {
        throw httpError(400, `附件 ${name} 超过 10MB 限制`);
      }
      totalBytes += buffer.length;
      if (totalBytes > totalBytesAllowed) {
        throw httpError(400, '单条备注附件总大小不能超过 20MB');
      }
      fs.mkdirSync(uploadsDir, { recursive: true });
      const storedName = `note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
      fs.writeFileSync(path.join(uploadsDir, storedName), buffer);
      storedAttachments.push({
        name: name.slice(0, 120),
        storedName,
        size: buffer.length,
        mimeType: text(file?.type) || ''
      });
    }

    // @提及：从 content 解析，校验后入库
    const mentionedNames = extractMentions(content);

    const now = new Date().toISOString();
    const insertNote = db
      .prepare(
        `INSERT INTO requirementNotes (requirementId, content, mentionedNames, author, createdAt)
          VALUES (?, ?, ?, ?, ?)`
      );
    const attInsert = db.prepare(
      `INSERT INTO requirementNoteAttachments (noteId, name, storedName, size, mimeType, createdAt)
        VALUES (?, ?, ?, ?, ?, ?)`
    );
    const result = insertNote.run(
      requirement.id,
      content,
      JSON.stringify(mentionedNames),
      req.actorName,
      now
    );
    const noteId = result.lastInsertRowid;
    if (storedAttachments.length) {
      for (const a of storedAttachments) {
        attInsert.run(noteId, a.name, a.storedName, a.size, a.mimeType, now);
      }
    }

    // @提及通知
    for (const name of mentionedNames) {
      if (name === req.actorName) continue; // 不通知自己
      notify({
        kind: 'note_mention',
        title: `${req.actorName} 在需求备注里 @了你`,
        body:
          `需求「${requirement.code} ${requirement.title}」的备注中 @了你。` +
          `内容：${content.slice(0, 80)}${content.length > 80 ? '…' : ''}`,
        recipient: name,
        sender: req.actorName,
        link: `/requirements/${requirement.id}`
      });
    }

    audit(req.actor, 'add_requirement_note', `需求#${requirement.id}`, content.slice(0, 60));

    const note = db.prepare('SELECT * FROM requirementNotes WHERE id = ?').get(noteId);
    res.status(201).json({ note: noteView(note) });
  })
);

/** 删除备注：已关闭（备注提交后不可删除） */
app.delete(
  '/api/requirements/notes/:noteId',
  route((req, res) => {
    throw httpError(405, '备注提交后不可删除');
  })
);

/** 添加回复：能看到需求就能回复 */
app.post(
  '/api/requirements/:id/notes/:noteId/replies',
  route((req, res) => {
    const requirement = db.prepare('SELECT id FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);

    const note = db.prepare('SELECT * FROM requirementNotes WHERE id = ?').get(req.params.noteId);
    if (!note || note.requirementId !== requirement.id) {
      throw httpError(404, '备注不存在');
    }

    const content = text(req.body?.content);
    if (content.length < 1) throw httpError(400, '请填写回复内容');
    if (content.length > 500) throw httpError(400, '回复内容不能超过 500 字');

    const mentionedNames = extractMentions(content);
    const now = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO requirementNoteReplies (noteId, content, mentionedNames, author, createdAt)
          VALUES (?, ?, ?, ?, ?)`
      )
      .run(note.id, content, JSON.stringify(mentionedNames), req.actorName, now);

    // @提及通知（和备注一致）
    for (const name of mentionedNames) {
      if (name === req.actorName) continue;
      notify({
        kind: 'note_mention',
        title: `${req.actorName} 在备注回复里 @了你`,
        body:
          `需求「${requirement.id}」的备注回复中 @了你。` +
          `内容：${content.slice(0, 80)}${content.length > 80 ? '…' : ''}`,
        recipient: name,
        sender: req.actorName,
        link: `/requirements/${requirement.id}`
      });
    }

    audit(req.actor, 'add_requirement_note_reply', `备注#${note.id}`, content.slice(0, 40));
    res.status(201).json({
      reply: {
        id: result.lastInsertRowid,
        noteId: note.id,
        content,
        mentionedNames,
        author: req.actorName,
        authorMember: memberOf(req.actorName),
        createdAt: now
      }
    });
  })
);

/** 附件下载/预览 — 纯文件名，禁止 path traversal */
app.get(
  '/api/uploads/:filename',
  route((req, res) => {
    const filename = path.basename(req.params.filename);
    if (filename !== req.params.filename) throw httpError(400, '非法文件名');
    const file = path.join(uploadsDir, filename);
    if (!fs.existsSync(file)) throw httpError(404, '附件不存在');
    res.download(file, filename);
  })
);

app.patch(
  '/api/requirements/:id',
  route((req, res) => {
    assertPermission(req, 'requirement:create');
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);
    if (req.actorName !== requirement.proposer) throw httpError(403, '只有提出人本人可以修改该需求');
    if (!['withdrawn', 'draft'].includes(requirement.status)) {
      const label = REQUIREMENT_STATUS[requirement.status]?.label || requirement.status;
      throw httpError(409, `该需求当前为「${label}」，只有草稿或已撤回的需求可以修改`);
    }
    // 草稿允许只填一部分，字段完整性在提交评审时统一校验
    const isDraft = requirement.status === 'draft';

    const body = req.body || {};
    const title = text(body.title);
    if (title.length < 2) throw httpError(400, '请填写需求标题');
    const description = text(body.description);
    const businessValue = text(body.businessValue);
    const acceptanceCriteria = text(body.acceptanceCriteria);
    if (!isDraft) {
      if (!description) throw httpError(400, '请填写需求背景与描述');
      if (!businessValue) throw httpError(400, '请填写业务价值');
      if (!acceptanceCriteria) throw httpError(400, '请填写验收标准');
    }
    const priority = ['P0', 'P1', 'P2', 'P3'].includes(body.priority) ? body.priority : requirement.priority;
    const category = text(body.category) || requirement.category;
    const source = text(body.source) || requirement.source;
    const parsedDate = parseDateInput(body.expectedDate, '期望完成时间');
    if (!parsedDate) {
      if (!isDraft) throw httpError(400, '请选择期望完成时间');
    } else if (parsedDate < toDateStr()) {
      throw httpError(400, '期望完成时间不能早于今天');
    }
    const expectedDate = parsedDate || '';

    // 需求文档三态：换新文件 / 改为链接 / 沿用原文件；clearDoc 表示只保留空文档位
    const docUrl = normalizeDocUrl(body.docUrl);
    const doc = text(body.attachment?.name) ? storeAttachment(body.attachment, '需求文档') : null;
    const nextDoc = doc
      ? { name: doc.name, stored: doc.storedName, size: doc.size, url: '' }
      : docUrl
        ? { name: null, stored: null, size: null, url: docUrl }
        : body.clearDoc
          ? { name: null, stored: null, size: null, url: '' }
          : {
              name: requirement.docName,
              stored: requirement.docStored,
              size: requirement.docSize,
              url: requirement.docUrl
            };

    // 参考软件版本：PATCH 仅在 body 里显式带这个 key 时才改
    let nextSoftwareVersionId = requirement.softwareVersionId ?? null;
    if (Object.prototype.hasOwnProperty.call(body, 'softwareVersionId')) {
      if (body.softwareVersionId == null || body.softwareVersionId === '') {
        nextSoftwareVersionId = null;
      } else {
        const parsedSvId = Number(body.softwareVersionId);
        const sw = db
          .prepare(
            `SELECT v.id, v.version, v.softwareId
             FROM softwareVersions v WHERE v.id = ?`
          )
          .get(parsedSvId);
        if (!sw) throw httpError(400, '所选版本不存在，请重新选择参考软件');
        assertSoftwareVisible(req, sw.softwareId);
        nextSoftwareVersionId = parsedSvId;
      }
    }

    // 关联项目：PATCH 仅在 body 显式带 projectId 时更新，且必须可见
    let nextProjectId = requirement.projectId ?? null;
    if (Object.prototype.hasOwnProperty.call(body, 'projectId')) {
      if (body.projectId == null || body.projectId === '') {
        nextProjectId = null;
      } else {
        const parsedProjectId = Number(body.projectId);
        const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(parsedProjectId);
        if (!project) throw httpError(404, '关联项目不存在');
        assertProjectVisible(req, parsedProjectId);
        nextProjectId = parsedProjectId;
      }
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE requirements
       SET title = ?, description = ?, category = ?, priority = ?, source = ?, businessValue = ?,
           acceptanceCriteria = ?, expectedDate = ?, docName = ?, docStored = ?, docSize = ?, docUrl = ?,
           softwareVersionId = ?, projectId = ?, updatedAt = ?
       WHERE id = ?`
    ).run(
      title,
      description,
      category,
      priority,
      source,
      businessValue,
      acceptanceCriteria,
      expectedDate,
      nextDoc.name,
      nextDoc.stored,
      nextDoc.size,
      nextDoc.url,
      nextSoftwareVersionId,
      nextProjectId,
      now,
      requirement.id
    );

    audit(
      req.actor,
      'update_requirement',
      requirement.code,
      isDraft ? '提出人完善需求草稿' : '提出人修改撤回需求，待重新发起评审'
    );
    const updated = db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id);
    res.json({
      requirement: updated,
      reviewNodes: requirementNodeViewRows(requirement.id)
    });
  })
);

app.post(
  '/api/requirements/:id/submit',
  route((req, res) => {
    assertPermission(req, 'requirement:create');
    const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id);
    if (!requirement) throw httpError(404, '需求不存在');
    assertRequirementVisible(req, requirement.id);
    if (req.actorName !== requirement.proposer) throw httpError(403, '只有提出人本人可以提交自己的草稿');
    if (requirement.status !== 'draft') {
      const label = REQUIREMENT_STATUS[requirement.status]?.label || requirement.status;
      throw httpError(409, `该需求当前为「${label}」，无需提交`);
    }
    // 草稿可以缺字段，进入评审池前必须补齐录入时的必填项
    const missing =
      requirement.title.trim().length < 2
        ? '请填写需求标题'
        : !requirement.description
          ? '请填写需求背景与描述'
          : !requirement.businessValue
            ? '请填写业务价值'
            : !requirement.acceptanceCriteria
              ? '请填写验收标准'
              : !requirement.expectedDate
                ? '请选择期望完成时间'
                : requirement.expectedDate < toDateStr()
                  ? '期望完成时间不能早于今天，请先修改草稿'
                  : '';
    if (missing) throw httpError(400, `需求还差一步：${missing}`);

    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      const { reviewNotifiers } = insertRequirementReviewNodes(requirement, req.body || {}, now);
      db.prepare("UPDATE requirements SET status = 'reviewing', reviewNotifiers = ?, updatedAt = ? WHERE id = ?")
        .run(JSON.stringify(reviewNotifiers), now, requirement.id);
      audit(req.actor, 'submit_requirement', requirement.code, '提出人提交草稿并发起顺序评审');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    const updated = db.prepare('SELECT * FROM requirements WHERE id = ?').get(requirement.id);
    res.json({
      requirement: {
        ...updated,
        proposerMember: memberOf(updated.proposer)
      },
      reviewNodes: notifyFirstReviewNode(updated, req.actorName)
    });
  })
);

// ---------------- Projects ----------------
/**
 * P2e/P2 验收：真实 SQL 计数。
 * 只统计 GET /api/projects 与 /api/projects/board 的完整请求（含列表上下文、健康度、摘要聚合），
 * 回传 meta.summarySqlCount；未开启 PMS_P2_SQL_TRACE 时不产生额外开销。
 */
const SQL_TRACE_ENABLED = String(process.env.PMS_P2_SQL_TRACE || '') === '1';

app.use(['/api/projects', '/api/projects/board'], (req, res, next) => {
  if (req.method !== 'GET') return next();
  // 配置快照：每请求只读一次 appConfig
  beginConfigSnapshot();
  const tracing = SQL_TRACE_ENABLED;
  if (tracing) beginSqlTrace();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    endConfigSnapshot();
    if (tracing) req.__requestSqlCount = endSqlTrace();
  };
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    close();
    if (tracing && body && typeof body === 'object' && !Array.isArray(body)) {
      body.meta = {
        ...(body.meta || {}),
        summarySqlCount: req.__summarySqlCount ?? 0,
        requestSqlCount: req.__requestSqlCount ?? 0
      };
    }
    return originalJson(body);
  };
  res.on('finish', close);
  next();
});

app.get(
  '/api/projects',
  route((req, res) => {
    // P1 分页模式：带 page 或任一新参数时走 projects-query；只带 status 的旧链接保持旧行为
    if (isPagedQuery(req.query)) {
      const payload = listProjects(req, req.query);
      // P2b/P2e 评审：列表项并入同一 ProjectSummary，与详情/看板逐字段 0 差异；批量装配避免逐项查询
      const models = loadProjectSummaries(
        req,
        payload.items.map((item) => item.id)
      );
      const summaryById = new Map(models.map((model) => [Number(model.summary.id), model.summary]));
      payload.items = payload.items.map((item) => ({
        ...item,
        summary: summaryById.get(Number(item.id)) ?? null
      }));
      payload.projects = payload.items;
      res.json(payload);
      return;
    }
    const status = text(req.query.status);
    const tasks = allTasks();
    const activeChanges = activeChangeMap(req);
    let projects = scopeProjects(
      req,
      projectRows()
        .filter((project) => !project.archivedAt)
        .map((project) => projectWithContext(project, tasks))
        .map((project) => ({ ...project, activeChange: activeChanges.get(project.id) ?? null }))
    ).sort((a, b) => {
      const statusRank = { in_progress: 0, planning: 1, on_hold: 2, aborted: 3, completed: 4 };
      return (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) || b.updatedAt.localeCompare(a.updatedAt);
    });
    if (status && status !== 'all') {
      projects = projects.filter((project) => project.status === status);
    }
    // P0b：旧链接也支持 departmentId，越权规则与新列表一致
    const departmentId = assertDepartmentAllowed(req, req.query.departmentId);
    if (departmentId) {
      projects = projects.filter((project) => Number(project.departmentId) === departmentId);
    }
    const coverage = projectCoverageMap(projects, toDateStr());
    projects = projects.map((project) => ({
      ...project,
      dailyCoverage: coverage.get(project.id) ?? null
    }));
    const counts = { all: projects.length };
    for (const key of Object.keys(PROJECT_STATUS)) {
      counts[key] = projects.filter((project) => project.status === key).length;
    }
    res.json({
      projects,
      counts,
      dataScope: dataScopeOf(req),
      canViewAll: canViewAllProjects(req)
    });
  })
);

// P1 静态路由必须声明在 GET /api/projects/:id 之前，否则 board 会被 :id 捕获
app.get(
  '/api/projects/board',
  route((req, res) => {
    const payload = boardProjects(req, req.query);
    // P2e：看板卡片与列表/详情共用同一 ProjectSummary，逐字段 0 差异
    const ids = payload.groups.flatMap((group) => group.items.map((item) => item.id));
    const models = loadProjectSummaries(req, ids);
    const summaryById = new Map(models.map((model) => [Number(model.summary.id), model.summary]));
    payload.groups = payload.groups.map((group) => ({
      ...group,
      items: group.items.map((item) => ({ ...item, summary: summaryById.get(Number(item.id)) ?? null }))
    }));
    res.json(payload);
  })
);

const QUICK_TASK_TITLES = ['项目立项', '方案设计', '代码开发', '集成测试'];

/**
 * P0b：项目归属部门。
 * 默认取负责人部门，负责人无部门时取操作人部门；dataScope=all 可显式指定任意部门，
 * 其他档位指定别的部门一律 403 DEPARTMENT_FORBIDDEN。
 */
function resolveProjectDepartment(req, requested, ownerName) {
  const ownerRow = db.prepare('SELECT departmentId FROM systemUsers WHERE name = ?').get(ownerName);
  const actorDepartment = req.user?.departmentId ?? null;
  const fallback = ownerRow?.departmentId ?? actorDepartment ?? null;
  if (!canViewAllProjects(req)) {
    // F3：非全局档位不得借外部门负责人绕过 DEPARTMENT_FORBIDDEN
    if (ownerRow?.departmentId != null && Number(ownerRow.departmentId) !== Number(actorDepartment)) {
      throw queryError(403, 'DEPARTMENT_FORBIDDEN', '负责人不属于你所在部门，不能跨部门创建项目', {
        field: 'owner'
      });
    }
    if (requested !== undefined && requested !== null && String(requested).trim() !== '') {
      const target = Number(requested);
      if (!Number.isInteger(target) || target !== Number(actorDepartment)) {
        throw queryError(403, 'DEPARTMENT_FORBIDDEN', '无权把项目归属到其他部门', { field: 'departmentId' });
      }
    }
  }
  if (requested === undefined || requested === null || String(requested).trim() === '') return fallback;
  const id = Number(requested);
  if (!Number.isInteger(id) || id <= 0) {
    throw queryError(400, 'INVALID_ARGUMENT', 'departmentId 取值不合法', { field: 'departmentId' });
  }
  if (!db.prepare('SELECT id FROM departments WHERE id = ?').get(id)) {
    throw queryError(404, 'DEPARTMENT_NOT_FOUND', '部门不存在', { field: 'departmentId' });
  }
  if (!canViewAllProjects(req) && Number(actorDepartment) !== id) {
    throw queryError(403, 'DEPARTMENT_FORBIDDEN', '无权把项目归属到其他部门', { field: 'departmentId' });
  }
  return id;
}

function quickDate(value, field) {
  if (!hasQuickValue(value)) return null;
  const raw = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(new Date(`${raw}T00:00:00`).getTime())) {
    throw queryError(400, 'INVALID_ARGUMENT', `${field}格式不正确，应为 YYYY-MM-DD`, { field });
  }
  return raw;
}

function hasQuickValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

app.post(
  '/api/projects/quick',
  route((req, res) => {
    if (!can(req.actor, 'project:create')) {
      throw queryError(403, 'FORBIDDEN', '当前角色没有创建项目的权限');
    }
    const body = req.body || {};
    const name = text(body.name);
    if (name.length < 2 || name.length > 80) {
      throw queryError(400, 'PROJECT_NAME_REQUIRED', '项目名称长度需在 2–80 个字符', { field: 'name' });
    }
    const owner = text(body.owner) || req.actorName;
    if (!isActiveMember(owner)) {
      throw queryError(400, 'INVALID_OWNER', `负责人 ${owner} 不是启用的成员`, { field: 'owner' });
    }
    const priority = text(body.priority) || 'P2';
    if (!['P0', 'P1', 'P2', 'P3'].includes(priority)) {
      throw queryError(400, 'INVALID_PRIORITY', `优先级 ${priority} 不合法`, { field: 'priority' });
    }
    const description = text(body.description);
    const goal = text(body.goal);
    if (description.length > 500) {
      throw queryError(400, 'INVALID_ARGUMENT', '项目概述最多 500 个字符', { field: 'description' });
    }
    if (goal.length > 500) {
      throw queryError(400, 'INVALID_ARGUMENT', '项目目标最多 500 个字符', { field: 'goal' });
    }
    const template = text(body.template) || 'standard';
    if (template !== 'standard' && template !== 'blank') {
      throw queryError(400, 'INVALID_TEMPLATE', 'template 只支持 standard / blank', { field: 'template' });
    }
    const startDate = quickDate(body.startDate, 'startDate');
    const endDate = quickDate(body.endDate, 'endDate');
    if (startDate && endDate && endDate < startDate) {
      throw queryError(400, 'INVALID_DATE_RANGE', '结束日期不能早于开始日期', { field: 'endDate' });
    }
    if (template === 'blank' && (startDate || endDate)) {
      throw queryError(400, 'INVALID_TEMPLATE_FIELDS', '空白模板不创建任务，不能填写日期', { field: 'startDate' });
    }

    const now = new Date().toISOString();
    const code = nextCode('projects', 'PM', new Date().getFullYear());
    const departmentId = resolveProjectDepartment(req, body.departmentId, owner);
    let projectId = null;
    let createdTasks = 0;

    db.exec('BEGIN');
    try {
      const inserted = db
        .prepare(
          `INSERT INTO projects
           (code, name, description, goal, owner, departmentId, status, priority, startDate, endDate, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, 'planning', ?, NULL, NULL, ?, ?)`
        )
        .run(code, name, description, goal, owner, departmentId, priority, now, now);
      projectId = Number(inserted.lastInsertRowid);

      if (template === 'standard') {
        const insertTask = db.prepare(
          `INSERT INTO tasks
           (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate,
            progress, status, blocked, blocker, sortOrder, createdAt, updatedAt)
           VALUES (?, NULL, ?, '', ?, ?, ?, 1, ?, ?, 0, 'todo', 0, '', ?, ?, ?)`
        );
        QUICK_TASK_TITLES.forEach((title, index) => {
          insertTask.run(
            projectId,
            title,
            owner,
            JSON.stringify([owner]),
            priority,
            startDate,
            endDate,
            index + 1,
            now,
            now
          );
          createdTasks += 1;
        });
      }

      recalcProjectDates(projectId);
      audit(req.actor, 'create_project', code, `快速创建（${template}，${createdTasks} 个任务）`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.status(201).json({
      project: projectListItem(req, projectId),
      createdTasks,
      redirect: `/projects/${projectId}`
    });
  })
);

app.post(
  '/api/projects/bulk',
  route((req, res) => {
    if (!can(req.actor, 'project:settings')) {
      throw queryError(403, 'FORBIDDEN', '当前角色没有批量调整项目的权限');
    }
    const body = req.body || {};
    if (!Array.isArray(body.ids)) {
      throw queryError(400, 'INVALID_ARGUMENT', 'ids 必须是数组', { field: 'ids' });
    }
    const ids = [];
    for (const raw of body.ids) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0) {
        throw queryError(400, 'INVALID_ARGUMENT', 'ids 含非法项目编号', { field: 'ids' });
      }
      if (!ids.includes(id)) ids.push(id);
    }
    if (!ids.length) {
      throw queryError(400, 'INVALID_ARGUMENT', '请至少选择一个项目', { field: 'ids' });
    }
    if (ids.length > 100) {
      throw queryError(400, 'BULK_LIMIT_EXCEEDED', '一次最多批量处理 100 个项目', { field: 'ids' });
    }

    const action = text(body.action);
    if (!['set_owner', 'set_priority', 'archive', 'unarchive'].includes(action)) {
      throw queryError(400, 'INVALID_ARGUMENT', 'action 只支持 set_owner / set_priority / archive / unarchive', {
        field: 'action'
      });
    }
    let owner = null;
    let priority = null;
    if (action === 'set_owner') {
      owner = text(body.owner);
      if (!owner) throw queryError(400, 'INVALID_OWNER', '请选择新的负责人', { field: 'owner' });
      if (!isActiveMember(owner)) {
        throw queryError(400, 'INVALID_OWNER', `负责人 ${owner} 不是启用的成员`, { field: 'owner' });
      }
    }
    if (action === 'set_priority') {
      priority = text(body.priority);
      if (!['P0', 'P1', 'P2', 'P3'].includes(priority)) {
        throw queryError(400, 'INVALID_PRIORITY', `优先级 ${priority || '（空）'} 不合法`, { field: 'priority' });
      }
    }

    const succeeded = [];
    const failed = [];
    const now = new Date().toISOString();
    const reject = (project, errorCode, message) => {
      failed.push({
        id: project.id,
        projectCode: project.code,
        name: project.name,
        errorCode,
        message
      });
    };

    for (const id of ids) {
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
      // 不可见项目与不存在项目统一 404，避免通过批量接口探测项目是否存在
      if (!project || !isProjectVisibleTo(req.actor, id)) {
        failed.push({
          id,
          projectCode: null,
          name: null,
          errorCode: 'PROJECT_NOT_FOUND',
          message: '项目不存在或不在你的可见范围'
        });
        continue;
      }
      if (!canManageProject(req.actor, project)) {
        reject(project, 'FORBIDDEN', '只有项目负责人或全局数据范围可以调整该项目');
        continue;
      }

      // P0b：非 all 档位的新负责人必须与项目同部门，跨部门调整逐项失败
      if (action === 'set_owner' && !canViewAllProjects(req)) {
        const newOwnerDepartment =
          db.prepare('SELECT departmentId FROM systemUsers WHERE name = ?').get(owner)?.departmentId ?? null;
        if (project.departmentId !== null && Number(newOwnerDepartment) !== Number(project.departmentId)) {
          reject(project, 'FORBIDDEN', '新负责人不属于项目所在部门，跨部门调整需系统管理员操作');
          continue;
        }
      }

      const archived = Boolean(project.archivedAt);
      if (action === 'set_owner' || action === 'set_priority') {
        if (archived) {
          reject(project, 'PROJECT_ARCHIVED', '项目已归档，请先恢复');
          continue;
        }
        if (action === 'set_owner' && project.status !== 'planning') {
          reject(project, 'PROJECT_LOCKED', '项目已启动，调整负责人请发起项目变更');
          continue;
        }
        if (action === 'set_priority' && isProjectClosed(project.status)) {
          reject(project, 'PROJECT_LOCKED', '项目已进入终态，不能调整优先级');
          continue;
        }
      }
      if (action === 'archive' && !isProjectClosed(project.status)) {
        reject(project, 'PROJECT_NOT_ARCHIVABLE', '只有已完成或已中止的项目可以归档');
        continue;
      }

      let changed = false;
      db.exec('BEGIN');
      try {
        if (action === 'set_owner') {
          changed = project.owner !== owner;
          if (changed) {
            db.prepare('UPDATE projects SET owner = ?, updatedAt = ? WHERE id = ?').run(owner, now, id);
          }
        } else if (action === 'set_priority') {
          changed = project.priority !== priority;
          if (changed) {
            db.prepare('UPDATE projects SET priority = ?, updatedAt = ? WHERE id = ?').run(priority, now, id);
          }
        } else if (action === 'archive') {
          changed = !archived;
          if (changed) {
            db.prepare('UPDATE projects SET archivedAt = ?, archivedBy = ?, updatedAt = ? WHERE id = ?').run(
              now,
              req.actorName,
              now,
              id
            );
          }
        } else {
          changed = archived;
          if (changed) {
            db.prepare(
              'UPDATE projects SET archivedAt = NULL, archivedBy = NULL, updatedAt = ? WHERE id = ?'
            ).run(now, id);
          }
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      succeeded.push({ id, projectCode: project.code, name: project.name, changed });
    }

    const changedCount = succeeded.filter((item) => item.changed).length;
    if (changedCount) {
      audit(req.actor, `bulk_${action}`, `projects:${ids.join(',')}`, `批量操作成功 ${changedCount} 项`);
    }
    res.json({
      action,
      requested: ids.length,
      changed: changedCount,
      unchanged: succeeded.length - changedCount,
      succeeded,
      failed
    });
  })
);

app.post(
  '/api/projects',
  route((req, res) => {
    const body = req.body || {};
    // 支持多条「评审通过」需求合并立项：第一条为主需求，其余记入 mergedRequirementIds
    const requestedIds = Array.from(
      new Set(
        [body.requirementId, ...(Array.isArray(body.requirementIds) ? body.requirementIds : [])]
          .map((value) => Number(value))
          .filter((value) => Number.isInteger(value) && value > 0)
      )
    );
    assertPermission(req, 'project:create');
    const convertible = convertibleRequirementIds(req);
    const name = text(body.name);
    if (name.length < 2) throw httpError(400, '请填写项目名称');
    // 负责人缺省时取当前操作人，避免落到与操作者无关的全局默认账号
    const owner = text(body.owner) || req.actorName;
    // R-B1：详细创建同样校验负责人是启用成员，避免任意字符串落库
    if (!isActiveMember(owner)) {
      throw httpError(400, `项目负责人 ${owner} 不是启用的成员`, { field: 'owner' });
    }
    const startDate = parseDateInput(body.startDate, '开始日期');
    const endDate = parseDateInput(body.endDate, '结束日期');
    requireDateRange(startDate, endDate);

    const linked = requestedIds.map((id) => {
      const row = db.prepare('SELECT * FROM requirements WHERE id = ?').get(id);
      if (!row) throw httpError(404, '关联需求不存在');
      if (row.status !== 'approved') {
        throw httpError(409, `需求 ${row.code} 当前不是「评审通过」状态，不能合并立项`);
      }
      if (pendingRequirementChange(row.id)) {
        throw httpError(409, `需求 ${row.code} 正在评审变更，先结束变更再立项`);
      }
      // 转项目只属于这条需求审批流里给出过结论的人
      if (!convertible.has(row.id)) {
        throw httpError(403, `只有「${row.code}」审批流中提交过结论的成员可以把它立项`);
      }
      return row;
    });
    const requirementId = linked.length ? linked[0].id : null;
    const mergedIds = linked.slice(1).map((row) => row.id);

    // S3.3：需求→项目唯一性。驳回后保留的规划项目仍带 requirementId（来源），
    // 因此同一需求不能再次转项目，避免「旧规划壳 + 新项目」重复。
    for (const row of linked) {
      const existingProject = db
        .prepare("SELECT id, code FROM projects WHERE requirementId = ? AND status <> 'aborted' LIMIT 1")
        .get(row.id);
      if (existingProject) {
        throw httpError(
          409,
          `需求「${row.code}」已关联项目 ${existingProject.code}，请在该项目上重新提交立项，不能重复转项目`,
          { code: 'REQUIREMENT_ALREADY_CONVERTED', details: { projectId: existingProject.id } }
        );
      }
      const requirementRow = db.prepare('SELECT projectId FROM requirements WHERE id = ?').get(row.id);
      if (requirementRow?.projectId) {
        throw httpError(409, `需求「${row.code}」已转为项目`, {
          code: 'REQUIREMENT_ALREADY_CONVERTED',
          details: { projectId: requirementRow.projectId }
        });
      }
    }

    const now = new Date().toISOString();
    const code = nextCode('projects', 'PM', new Date().getFullYear());
    const priority = ['P0', 'P1', 'P2', 'P3'].includes(body.priority) ? body.priority : 'P2';
    const departmentId = resolveProjectDepartment(req, body.departmentId, owner);

    // I8：立项审批流接线。流程启用时必须真的产生审批单，因此先按发起路径预检节点与候选人，
    // 避免项目已落库却发不出审批单（过去的“配了但没生效”）。
    const initiationFlow = getFlow('projectInitiation').flow;
    const initiationEnabled = Boolean(initiationFlow.enabled);
    if (initiationEnabled) {
      if (!initiationFlow.steps.length) {
        throw httpError(409, '立项审批流已启用但没有配置节点，请先到系统设置补齐', {
          code: 'APPROVAL_FLOW_INVALID'
        });
      }
      for (const step of initiationFlow.steps) {
        if (step.nodeType === 'notify') continue;
        const candidates = resolveCandidates(step, {
          flowKey: 'projectInitiation',
          projectId: null,
          departmentId,
          initiator: req.actorName,
          reviewers: [],
          useDefaults: false
        });
        if (!candidates.length) {
          throw httpError(400, `立项审批节点「${step.label}」没有可用审批人，请检查部门负责人配置`, {
            code: 'APPROVAL_NO_CANDIDATE'
          });
        }
      }
    }

    // 两步向导第二步的任务分解：可选入参，未传时保持原「自动生成 4 个一级任务」行为。
    // 显式传空数组视为用户删空了任务，直接拒绝，避免创建出没有任务的项目。
    if (body.tasks !== undefined && body.tasks !== null && !Array.isArray(body.tasks)) {
      throw httpError(400, '任务列表格式不正确');
    }
    if (Array.isArray(body.tasks) && body.tasks.length === 0) {
      throw httpError(400, '请至少保留一个任务');
    }
    const taskSeeds = Array.isArray(body.tasks)
      ? body.tasks.map((taskInput, index) => {
          const item = taskInput || {};
          const title = text(item.title);
          if (!title) throw httpError(400, `请填写第 ${index + 1} 个任务的名称`);
          const startDate = parseDateInput(item.startDate, `第 ${index + 1} 个任务的开始日期`);
          const dueDate = parseDateInput(item.dueDate, `第 ${index + 1} 个任务的截止日期`);
          requireDateRange(startDate, dueDate);
          // 草稿任务还没有数据库 id，用本数组下标声明父任务：必须指向已提交的前序任务
          let parentIndex = null;
          if (item.parentIndex !== undefined && item.parentIndex !== null && item.parentIndex !== '') {
            const parsedParent = Number(item.parentIndex);
            if (!Number.isInteger(parsedParent) || parsedParent < 0 || parsedParent >= index) {
              throw httpError(400, `第 ${index + 1} 个任务的父任务不存在或顺序错误`);
            }
            parentIndex = parsedParent;
          }
          // 任务责任人必须来自花名册；一级任务未填时沿用项目负责人，子任务沿用操作人（与运行期拆解规则一致）
          const providedAssignee = text(item.assignee);
          if (providedAssignee && !isActiveMember(providedAssignee)) {
            throw httpError(400, `任务责任人 ${providedAssignee} 不是启用的成员`);
          }
          return {
            title,
            description: text(item.description),
            assignee: providedAssignee || (parentIndex === null ? owner : req.actorName),
            priority: ['P0', 'P1', 'P2', 'P3'].includes(item.priority) ? item.priority : priority,
            estimateDays: Number(item.estimateDays) > 0 ? Number(item.estimateDays) : 1,
            startDate,
            dueDate,
            parentIndex
          };
        })
      : null;

    if (taskSeeds) {
      // 至少一个一级任务，且最多两级：父任务本身不能再有父任务
      if (!taskSeeds.some((seed) => seed.parentIndex === null)) {
        throw httpError(400, '请至少保留一个一级任务');
      }
      taskSeeds.forEach((seed, index) => {
        if (seed.parentIndex !== null && taskSeeds[seed.parentIndex].parentIndex !== null) {
          throw httpError(400, `第 ${index + 1} 个任务超过两级，任务分解最多支持两级`);
        }
      });
    }

    db.exec('BEGIN');
    let result;
    try {
      result = db
        .prepare(
          `INSERT INTO projects
           (code, name, description, goal, requirementId, mergedRequirementIds, owner, departmentId, status, priority, startDate, endDate, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          code,
          name,
          text(body.description),
          text(body.goal),
          requirementId,
          JSON.stringify(mergedIds),
          owner,
          departmentId,
          Object.keys(PROJECT_STATUS).includes(body.status) ? body.status : 'planning',
          priority,
          startDate,
          endDate,
          now,
          now
        );

      // 幂等检查：若该项目已有任何任务（防御性）则跳过默认任务创建
      const existingTaskCount = db
        .prepare('SELECT COUNT(*) AS cnt FROM tasks WHERE projectId = ?')
        .get(result.lastInsertRowid).cnt;

      if (existingTaskCount === 0) {
        const insertTask = db.prepare(
          `INSERT INTO tasks
           (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate,
            progress, status, blocked, blocker, sortOrder, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'todo', 0, '', ?, ?, ?)`
        );
        if (taskSeeds) {
          // 向导第二步提交的任务清单：与项目同一事务落库，失败整体回滚
          // 数组顺序即父子顺序，插入父任务时记录真实 id，子任务直接引用
          const insertedTaskIds = [];
          taskSeeds.forEach((seed, index) => {
            const inserted = insertTask.run(
              result.lastInsertRowid,
              seed.parentIndex === null ? null : insertedTaskIds[seed.parentIndex],
              seed.title,
              seed.description,
              seed.assignee,
              JSON.stringify([seed.assignee]),
              seed.priority,
              seed.estimateDays,
              seed.startDate,
              seed.dueDate,
              index + 1,
              now,
              now
            );
            insertedTaskIds[index] = inserted.lastInsertRowid;
          });
        } else {
          const defaults = [
            { title: '项目立项', sortOrder: 1 },
            { title: '方案设计', sortOrder: 2 },
            { title: '代码开发', sortOrder: 3 },
            { title: '集成测试', sortOrder: 4 }
          ];
          for (const d of defaults) {
            insertTask.run(
              result.lastInsertRowid,
              null,               // 一级任务，无父任务
              d.title,
              '',                 // 描述留空
              owner,
              JSON.stringify([owner]),
              priority,
              1,                  // 默认 1 人天
              null,               // startDate 留空
              null,               // dueDate 留空
              d.sortOrder,
              now,
              now
            );
          }
        }
      }

      for (const row of linked) {
        db.prepare(
          `UPDATE requirements SET status = 'converted', projectId = ?, updatedAt = ? WHERE id = ?`
        ).run(result.lastInsertRowid, now, row.id);
      }

      // P2d：关系表是唯一关系源，旧列同时双写一个迭代（契约 T2）
      const linkRequirement = db.prepare(
        `INSERT OR IGNORE INTO projectRequirements
         (projectId, requirementId, isPrimary, linkedBy, note, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, '', ?, ?)`
      );
      linked.forEach((row, index) => {
        linkRequirement.run(result.lastInsertRowid, row.id, index === 0 ? 1 : 0, req.actorName, now, now);
      });

      // 项目日期由任务日期派生：先自底向上收敛父任务，再按所有任务的最早开始/最晚截止更新项目
      recalcTaskDatesForProject(result.lastInsertRowid);
      recalcProjectDates(result.lastInsertRowid);

      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    // I8：审批实例在项目事务外创建（createInstance 自带事务）。失败则回收刚建的项目，
    // 保证“流程启用时有项目必有立项审批单”，不会留下绕过审批的项目。
    let initiationApproval = null;
    if (initiationEnabled) {
      try {
        initiationApproval = createInstance(
          {
            flowKey: 'projectInitiation',
            bizType: 'project',
            bizId: Number(result.lastInsertRowid),
            projectId: Number(result.lastInsertRowid),
            departmentId,
            title: `${code} ${name} · 立项`,
            idempotencyKey: `project-initiation:${result.lastInsertRowid}`,
            nodes: initiationFlow.steps.map((step) => ({ stepKey: step.stepKey })),
            meta: { requirementId, mergedRequirementIds: mergedIds }
          },
          approvalCtx(req)
        );
      } catch (error) {
        const projectId = Number(result.lastInsertRowid);
        db.exec('BEGIN');
        try {
          db.prepare('DELETE FROM tasks WHERE projectId = ?').run(projectId);
          db.prepare('DELETE FROM projectRequirements WHERE projectId = ?').run(projectId);
          db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
          for (const row of linked) {
            db.prepare(
              "UPDATE requirements SET status = 'approved', projectId = NULL, updatedAt = ? WHERE id = ?"
            ).run(now, row.id);
          }
          db.exec('COMMIT');
        } catch (cleanupError) {
          db.exec('ROLLBACK');
          throw cleanupError;
        }
        throw error;
      }
    }

    const project = db
      .prepare(
        `SELECT p.*, r.code AS requirementCode, r.title AS requirementTitle
         FROM projects p LEFT JOIN requirements r ON r.id = p.requirementId WHERE p.id = ?`
      )
      .get(result.lastInsertRowid);
    const merged = mergedRequirementRows(project);
    res.status(201).json({
      project: {
        ...viewProject(project, [], { withTree: true, health: computeProjectHealth(project.id) }),
        mergedRequirementIds: merged.map((row) => row.id),
        mergedCount: merged.length,
        mergedRequirements: merged
      },
      initiationApproval: initiationApproval ? initiationApproval.instance : null
    });
  })
);

/**
 * S3.2：立项审批重新提交（驳回/撤回/取消后）。
 * 与创建路径共用预检与候选人解析；项目仍是 planning 且没有在途实例时才可提交。
 */
app.post(
  '/api/projects/:id/initiation',
  route((req, res) => {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(req.params.id));
    if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
    assertProjectVisible(req, project.id);
    assertProjectOwned(req, project.id);
    const flow = getFlow('projectInitiation').flow;
    if (!flow.enabled) {
      throw httpError(409, '立项审批流未启用，无需提交', { code: 'INITIATION_DISABLED' });
    }
    if (!flow.steps.length) {
      throw httpError(409, '立项审批流已启用但没有配置节点，请先到系统设置补齐', {
        code: 'APPROVAL_FLOW_INVALID'
      });
    }
    if (project.status !== 'planning') {
      throw httpError(409, '只有规划中的项目可以提交立项审批', { code: 'PROJECT_STATUS_CONFLICT' });
    }
    // S3.5/G3：不再在路由层拦截 running——createInstance 会先按幂等键重放同一实例，
    // 不同幂等键才抛 APPROVAL_ALREADY_RUNNING，这样请求级重试不会重复插单。
    for (const step of flow.steps) {
      if (step.nodeType === 'notify') continue;
      const candidates = resolveCandidates(step, {
        flowKey: 'projectInitiation',
        projectId: project.id,
        departmentId: project.departmentId,
        initiator: req.actorName,
        reviewers: [],
        useDefaults: false
      });
      if (!candidates.length) {
        throw httpError(400, `立项审批节点「${step.label}」没有可用审批人，请检查部门负责人配置`, {
          code: 'APPROVAL_NO_CANDIDATE'
        });
      }
    }
    // S3.5/G3：客户端可传 Idempotency-Key（头或 body.idempotencyKey）实现请求级幂等；
    // S3.8：长度按「拼接前缀后的最终键」统一校验（引擎上限 80），避免先截断再拼前缀
    // 造成 60–80 字符合法键被截断后 409、以及报错信息与实际上限不符。
    const clientKey = text(req.get('Idempotency-Key') || req.body?.idempotencyKey);
    const keyPrefix = `project-initiation:${project.id}:req:`;
    const maxClientKeyLength = Math.max(1, 80 - keyPrefix.length);
    if (clientKey.length > maxClientKeyLength) {
      throw httpError(
        400,
        `幂等键过长：本项目重新提交最多 ${maxClientKeyLength} 个字符（服务端会拼接 ${keyPrefix.length} 字符前缀，总长上限 80）`,
        { code: 'INVALID_ARGUMENT', field: 'idempotencyKey' }
      );
    }
    const attempt =
      Number(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM approvalInstances WHERE flowKey = 'projectInitiation' AND bizType = 'project' AND bizId = ?"
          )
          .get(project.id).count || 0
      ) + 1;
    const result = createInstance(
      {
        flowKey: 'projectInitiation',
        bizType: 'project',
        bizId: project.id,
        projectId: project.id,
        departmentId: project.departmentId,
        title: `${project.code} ${project.name} · 立项（重新提交）`,
        idempotencyKey: clientKey ? `${keyPrefix}${clientKey}` : `project-initiation:${project.id}:${attempt}`,
        nodes: flow.steps.map((step) => ({ stepKey: step.stepKey })),
        meta: { requirementId: project.requirementId }
      },
      approvalCtx(req)
    );
    res.status(201).json({ ...projectPayload(req, project.id), approval: result.instance });
  })
);

// ---------------- Project change flow ----------------

function changeNodeRows(changeId) {
  return db
    .prepare('SELECT * FROM projectChangeNodes WHERE changeId = ? ORDER BY sequence, id')
    .all(changeId);
}

function changeItemRows(changeId) {
  return db.prepare('SELECT * FROM projectChangeItems WHERE changeId = ? ORDER BY id').all(changeId);
}

function changeNodeView(node) {
  const reviewers = safeJson(node.reviewers, []);
  return {
    ...node,
    // 历史实例没有 nodeType 列值，统一按审批节点解释，避免在途流程卡住
    nodeType: node.nodeType === 'notify' ? 'notify' : 'approval',
    reviewers,
    reviewerMembers: reviewers.map(memberOf),
    decidedByMember: node.reviewer ? memberOf(node.reviewer) : null,
    roleDuty: changeRoleByKey(node.roleKey)?.duty || ''
  };
}

/** 项目变更审批链上的通知节点自动完成 */
function settleProjectChangeNotifyNodes(change, project, actorName, now) {
  const mark = db.prepare(
    "UPDATE projectChangeNodes SET decision = 'notified', decidedAt = ? WHERE id = ? AND decision = 'pending'"
  );
  return settleNotifyNodes(
    () => changeNodeRows(change.id).map(changeNodeView),
    (node) => mark.run(now, node.id),
    (node, following) => {
      for (const recipient of node.reviewers) {
        notify({
          kind: 'change_notify',
          title: `知会：项目变更 ${project.name} ${change.code}`,
          body:
            `「${node.roleLabel}」节点已到达：${node.roleDuty || '请知悉'}` +
            `${following ? `，后续由「${following.roleLabel}」节点继续审批。` : '，本次项目变更审批流程结束。'}`,
          recipient,
          sender: actorName,
          link: `/projects/${project.id}`,
          changeId: change.id
        });
      }
    }
  );
}

function changeItemView(item) {
  return {
    id: item.id,
    type: item.type,
    typeLabel: CHANGE_ITEM_TYPES[item.type]?.label || item.type,
    summary: item.summary,
    payload: safeJson(item.payload, {})
  };
}

function changeView(change, nodes, items) {
  const notifiers = safeJson(change.notifiers, []);
  const ordered = orderedNodes(nodes);
  const active = change.status === 'reviewing' ? nextPendingNode(ordered) : null;
  const trigger = change.requirementChangeId
    ? db
        .prepare(
          `SELECT rc.id, rc.code, rc.summary, r.id AS requirementId, r.code AS requirementCode,
                  r.title AS requirementTitle, rc.applicant
           FROM requirementChanges rc JOIN requirements r ON r.id = rc.requirementId
           WHERE rc.id = ?`
        )
        .get(change.requirementChangeId)
    : null;
  const decidedNodes = ordered.filter((node) => node.decision !== 'pending' && node.decidedAt);
  const waitingSince = decidedNodes.length
    ? decidedNodes[decidedNodes.length - 1].decidedAt
    : ordered[0]?.createdAt || change.createdAt;
  const projectCode = db.prepare('SELECT code FROM projects WHERE id = ?').get(change.projectId)?.code ?? '';
  const reminders = projectCode
    ? db
        .prepare(
          `SELECT id, actor, detail, createdAt FROM systemAuditLogs
           WHERE action = 'remind_project_change' AND target = ? AND detail LIKE ?
           ORDER BY id ASC`
        )
        .all(projectCode, `%${change.code}%`)
    : [];
  return {
    ...change,
    statusMeta: CHANGE_STATUS[change.status] || CHANGE_STATUS.reviewing,
    applicantMember: memberOf(change.applicant),
    notifiers,
    notifierMembers: notifiers.map(memberOf),
    nodes: ordered.map(changeNodeView),
    items: items.map(changeItemView),
    activeNode: active ? changeNodeView(active) : null,
    waitingSince,
    waitingDays: Math.max(0, daysBetween(toDateStr(new Date(waitingSince)), toDateStr())),
    reminders,
    decidedCount: ordered.filter((node) => node.decision !== 'pending').length,
    nodeCount: ordered.length,
    requirementChange: trigger ? { ...trigger } : null
  };
}

function projectChangeRows(req, projectId) {
  const related = relatedChangeIds(req.actorName, dataScopeOf(req));
  const rows = db
    .prepare('SELECT * FROM projectChanges WHERE projectId = ? ORDER BY id DESC')
    .all(projectId)
    /**
     * 在途变更决定项目当前状态：凡是能看到该项目的人（负责人、任务责任人、旁观者）
     * 都要能看到审批链，否则状态显示「变更审批中」却没有节点可看。
     * 历史变更仍按发起 / 审批关系收敛，不向旁观者暴露他人的历史申请。
     */
    .filter((row) => row.status === 'reviewing' || hasGlobalScope(req) || related.has(row.id));
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(',');
  const nodeRows = db
    .prepare(`SELECT * FROM projectChangeNodes WHERE changeId IN (${placeholders}) ORDER BY sequence, id`)
    .all(...ids);
  const itemRows = db
    .prepare(`SELECT * FROM projectChangeItems WHERE changeId IN (${placeholders}) ORDER BY id`)
    .all(...ids);
  return rows.map((row) =>
    changeView(
      row,
      nodeRows.filter((node) => node.changeId === row.id),
      itemRows.filter((item) => item.changeId === row.id)
    )
  );
}

/** 合并立项时记录在 projects.mergedRequirementIds 里的附属需求，顺序保持录入顺序 */
function mergedRequirementRows(project) {
  const ids = safeJson(project.mergedRequirementIds, [])
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM requirements WHERE id IN (${placeholders})`).all(...ids);
  const order = new Map(ids.map((id, index) => [id, index]));
  return rows
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    .map(requirementBrief);
}

function requirementBrief(row) {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    status: row.status,
    category: row.category,
    priority: row.priority,
    proposer: row.proposer,
    expectedDate: row.expectedDate || '',
    docName: row.docName || '',
    docStored: row.docStored || '',
    docUrl: row.docUrl || ''
  };
}

/** 项目文档卡片里手动登记的类型 */
const PROJECT_DOC_KINDS = {
  design: '设计方案',
  review: '评审记录',
  deliverable: '交付输出',
  other: '其他文档'
};

function projectDocRows(project) {
  return safeJson(project.documents, []).filter(
    (doc) => doc && typeof doc === 'object' && text(doc.title)
  );
}

/** 需求随附文档（上传文件或链接）；合并立项时每条需求的文档都要汇总 */
function requirementDocEntries(project, merged) {
  const main = project.requirementId
    ? db.prepare('SELECT * FROM requirements WHERE id = ?').get(project.requirementId)
    : null;
  const entries = [];
  for (const row of [main, ...merged].filter(Boolean)) {
    if (!row.docStored && !row.docUrl) continue;
    entries.push({
      id: `requirement-${row.id}`,
      source: 'requirement',
      kind: 'requirement',
      kindLabel: '需求文档',
      title: text(row.docName) || `${row.code} 需求文档`,
      url: row.docUrl || '',
      docName: row.docName || '',
      docStored: row.docStored || '',
      docSize: Number(row.docSize || 0),
      note: `${row.code} · ${row.title}`,
      owner: row.proposer || '',
      createdAt: row.updatedAt || row.createdAt || '',
      requirementId: row.id
    });
  }
  return entries;
}

function projectDocumentsView(project, merged) {
  const manual = projectDocRows(project).map((doc) => ({
    id: String(doc.id || ''),
    source: 'project',
    kind: PROJECT_DOC_KINDS[doc.kind] ? doc.kind : 'other',
    kindLabel: PROJECT_DOC_KINDS[PROJECT_DOC_KINDS[doc.kind] ? doc.kind : 'other'],
    title: text(doc.title),
    url: doc.url || '',
    docName: doc.docName || '',
    docStored: doc.docStored || '',
    docSize: Number(doc.docSize || 0),
    note: text(doc.note),
    owner: text(doc.owner),
    createdAt: doc.createdAt || '',
    requirementId: null
  }));
  return { documents: [...requirementDocEntries(project, merged), ...manual], manualCount: manual.length };
}

/** 同一项目下的其他需求，用于在需求详情页展示合并立项的兄弟需求 */
function siblingsOf(requirement) {
  if (!requirement.projectId) return [];
  const rows = db
    .prepare('SELECT * FROM requirements WHERE projectId = ? AND id != ? ORDER BY id')
    .all(requirement.projectId, requirement.id);
  return rows.map(requirementBrief);
}

/** 已生效但还没跟进项目变更的需求变更：项目负责人从这里发起项目变更并双向挂链 */
function pendingRequirementChangeRows(projectId) {
  return db
    .prepare(
      `SELECT rc.id, rc.code, rc.summary, rc.appliedAt, rc.applicant,
              r.id AS requirementId, r.code AS requirementCode, r.title AS requirementTitle
       FROM requirementChanges rc JOIN requirements r ON r.id = rc.requirementId
       WHERE rc.projectId = ? AND rc.status = 'approved' AND rc.projectChangeId IS NULL
       ORDER BY rc.id DESC`
    )
    .all(projectId);
}

function workMapsFor(tasks) {
  const ids = tasks.map((task) => task.id);
  const checklists = new Map();
  const dependencies = new Map();
  const assignees = new Map();
  if (!ids.length) return { checklists, dependencies, assignees };
  const placeholders = ids.map(() => '?').join(',');
  db.prepare(
    `SELECT * FROM taskChecklistItems WHERE taskId IN (${placeholders}) ORDER BY sortOrder, id`
  )
    .all(...ids)
    .forEach((row) => {
      const list = checklists.get(row.taskId) ?? [];
      list.push({ ...row, checked: Boolean(row.checked), isDod: Boolean(row.isDod) });
      checklists.set(row.taskId, list);
    });
  db.prepare(
    `SELECT d.*, t.title AS dependsOnTitle FROM taskDependencies d
     JOIN tasks t ON t.id = d.dependsOnId
     WHERE d.taskId IN (${placeholders}) ORDER BY d.id`
  )
    .all(...ids)
    .forEach((row) => {
      const list = dependencies.get(row.taskId) ?? [];
      list.push(row);
      dependencies.set(row.taskId, list);
    });
  db.prepare(`SELECT * FROM taskAssignees WHERE taskId IN (${placeholders}) ORDER BY id`)
    .all(...ids)
    .forEach((row) => {
      const list = assignees.get(row.taskId) ?? [];
      list.push(row);
      assignees.set(row.taskId, list);
    });
  return { checklists, dependencies, assignees };
}

function decorateWorkTree(nodes, maps) {
  (nodes || []).forEach((node) => {
    node.checklist = maps.checklists.get(node.id) ?? [];
    node.dependencies = maps.dependencies.get(node.id) ?? [];
    node.workAssignees = maps.assignees.get(node.id) ?? [];
    decorateWorkTree(node.children, maps);
  });
}

/**
 * S3.2：立项审批状态。创建项目时若立项流启用会同步发起审批，
 * 详情页据此显示「审批中 / 已驳回 / 已通过」，驳回后允许负责人重新提交。
 */
function initiationStateOf(projectId, req = null) {
  const flow = getFlow('projectInitiation').flow;
  const steps = flow.steps.map((step) => ({ stepKey: step.stepKey, label: step.label }));
  if (!flow.enabled) {
    return { enabled: false, status: 'disabled', instanceId: null, reason: '', steps: [] };
  }
  const row = latestInitiationInstance(projectId);
  // S3.8：流程启用但项目尚无实例（历史项目/流程后开）时 row 为空，
  // 敏感判定必须先防空，否则 reviewerNamesOf(null) 抛错导致整个项目详情 500。
  // S3.7：驳回原因只对审批参与方可见；普通项目成员只看状态，不看意见原文
  const sensitive = req && row ? canSeeSensitiveDetail(req.actor, row) : false;
  return {
    enabled: true,
    status: row?.status || 'none',
    instanceId: row?.id ?? null,
    startedAt: row?.startedAt ?? null,
    finishedAt: row?.finishedAt ?? null,
    finishedBy: row?.finishedBy ?? null,
    reason: sensitive ? row?.finishNote || '' : '',
    steps
  };
}

function projectPayload(req, projectId, { includeTasks = true } = {}) {
  const project = db
    .prepare(
      `SELECT p.*, r.code AS requirementCode, r.title AS requirementTitle, r.status AS requirementStatus,
              r.proposer AS requirementProposer, r.expectedDate AS requirementExpectedDate
       FROM projects p LEFT JOIN requirements r ON r.id = p.requirementId WHERE p.id = ?`
    )
    .get(projectId);
  if (!project) throw httpError(404, '项目不存在');
  const tasks = allTasks().filter((task) => task.projectId === project.id);
  const changes = projectChangeRows(req, project.id);
  const activeChange = changes.find((change) => change.status === 'reviewing') ?? null;
  const locked = isProjectLocked(project);
  const viewed = viewProject(project, tasks, { withTree: true, health: computeProjectHealth(project.id) });
  const state = healthAlignedState(deriveProjectSubState(project), viewed.health);
  const mergedRequirements = mergedRequirementRows(project);
  const docs = projectDocumentsView(project, mergedRequirements);
  const rollup = rollupProject(tasks);
  if (includeTasks) decorateWorkTree(viewed.tasks, workMapsFor(tasks));
  const acceptanceRows = db
    .prepare(
      `SELECT a.*, t.title AS taskTitle, t.projectId FROM taskAcceptances a
       JOIN tasks t ON t.id = a.taskId WHERE t.projectId = ? ORDER BY a.appliedAt DESC`
    )
    .all(project.id);
  const pendingAcceptances = acceptanceRows
    .filter((row) => row.result === 'pending')
    .map((row) => ({
      ...row,
      evidence: classifyRows(safeJson(row.evidence, [])),
      applicantMember: memberOf(row.applicant)
    }));
  return {
    project: {
      ...viewed,
      ...(includeTasks ? {} : { tasks: undefined }),
      departmentId: project.departmentId ?? null,
      departmentName: departmentNameOf(project.departmentId),
      progress: rollup.confirmedProgress,
      selfProgress: rollup.selfProgress,
      confirmedProgress: rollup.confirmedProgress,
      bacHours: rollup.bac,
      acHours: rollup.ac,
      remainingHours: rollup.remaining,
      taskTotal: rollup.total,
      baseline: {
        lockedAt: project.baselineLockedAt || null,
        finishDate: project.baselineFinishDate || null,
        bacHours: project.baselineBacHours || null
      },
      acceptanceSummary: {
        pending: acceptanceRows.filter((row) => row.result === 'pending').length,
        approved: acceptanceRows.filter((row) => row.result === 'approved').length,
        returned: acceptanceRows.filter((row) => row.result === 'returned').length
      },
      measureMethods: MEASURE_METHODS,
      ...state,
      mergedRequirementIds: mergedRequirements.map((row) => row.id),
      mergedCount: mergedRequirements.length,
      mergedRequirements,
      isLocked: locked,
      structureLocked: isTaskStructureLocked(project),
      lockHint: locked ? LOCK_PROJECT_HINT : '',
      nextStatuses: PROJECT_TRANSITIONS[project.status] || [],
      reviewRequiredStatuses: reviewRequiredStatuses(project),
      statusReviewHint: STATUS_CHANGE_REVIEW_HINT,
      activeChange,
      changeGuard: projectChangeGuard(project.id)
    },
    checkins: recentCheckins(100, project.id),
    dailyCoverage: projectDailyCoverage(project.id, offsetDate(-6), toDateStr()),
    issues: projectIssues(req, project.id),
    releaseVersions: stageVersionRows(project.id),
    changes,
    documents: docs.documents,
    manualDocCount: docs.manualCount,
    changeRoles: changeChain(project),
    changeItemTypes: CHANGE_ITEM_TYPES,
    pendingRequirementChanges: pendingRequirementChangeRows(project.id),
    pendingAcceptances,
    startup: startupState(project.id, req.actorName),
    initiation: initiationStateOf(project.id, req)
  };
}

function activeChangeMap(req) {
  const related = relatedChangeIds(req.actorName, dataScopeOf(req));
  const rows = db
    .prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM projectChangeItems i WHERE i.changeId = c.id) AS itemCount
       FROM projectChanges c WHERE c.status = 'reviewing' ORDER BY c.id`
    )
    .all();
  const map = new Map();
  for (const row of rows) {
    if (!related.has(row.id)) continue;
    map.set(row.projectId, {
      id: row.id,
      code: row.code,
      status: row.status,
      applicant: row.applicant,
      createdAt: row.createdAt,
      itemCount: Number(row.itemCount)
    });
  }
  return map;
}

app.get(
  '/api/projects/change-config',
  route((req, res) => {
    res.json({
      roles: flowChain('projectChange', {}),
      itemTypes: CHANGE_ITEM_TYPES,
      statuses: CHANGE_STATUS,
      lockedStatuses: LOCKED_PROJECT_STATUSES,
      lockHint: LOCK_PROJECT_HINT
    });
  })
);

app.post(
  '/api/projects/:id/changes',
  route((req, res) => {
    assertPermission(req, 'project:change');
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
    if (!project) throw httpError(404, '项目不存在');
    assertProjectVisible(req, project.id);
    // S3.7：变更申请入口保留 project:change（测试/开发也可申请）；
    // 状态机 change_* 是项目设置级动作，要求真实负责人或 project:settings。
    // 规划中 / 启动确认中 / 已完成 由 guard 统一拦截；已中止允许发起（含重启项目）。
    assertProjectChangeAllowed(project.id);

    const body = req.body || {};
    submitProjectChange(req, project, { body });
    res.status(201).json(projectPayload(req, project.id));
  })
);

/**
 * P2a：项目变更创建抽成可复用函数，旧 /changes 与 transition 的 change_period/change_structure 共用。
 * allowDefaultChain=true 时（状态机入口）未传审批链/通知人，按流程定义默认候选自动补齐。
 */
function submitProjectChange(req, project, { body = {}, allowDefaultChain = false } = {}) {
    const reason = text(body.reason);
    if (reason.length < 4) throw httpError(400, '请填写变更原因，说明为什么要调整项目周期、任务分解或项目状态');
    const applicant = req.actorName;
    if (!MEMBERS.some((member) => member.name === applicant)) throw httpError(400, '变更发起人不是有效成员');
    const notifiers = uniqueNames(body.notifiers);
    if (!notifiers.length && allowDefaultChain) notifiers.push(...uniqueNames([project.owner, applicant]));
    if (!notifiers.length) throw httpError(400, '请至少选择一位变更通知人');
    for (const name of notifiers) {
      if (!MEMBERS.some((member) => member.name === name)) throw httpError(400, `通知人 ${name} 不是有效成员`);
    }

    const chain = changeChain(project);
    const inputs = Array.isArray(body.nodes) && body.nodes.length
      ? body.nodes
      : allowDefaultChain
        ? chain.map((role) => ({
            roleKey: role.key,
            reviewers: role.defaultReviewers?.length
              ? role.defaultReviewers
              : role.candidates?.slice(0, 1).map((candidate) => candidate.name) || []
          }))
        : [];
    if (inputs.length !== chain.length) {
      throw httpError(400, `变更审批链需包含 ${chain.map((role) => role.label).join('、')} 共 ${chain.length} 个节点`);
    }
    const prepared = [];
    const seen = new Set();
    for (const input of inputs) {
      const role = chain.find((item) => item.key === text(input.roleKey));
      if (!role) throw httpError(400, '审批角色不存在，请重新选择');
      if (seen.has(role.key)) throw httpError(400, `「${role.label}」重复选择`);
      seen.add(role.key);
      const reviewers = uniqueNames(input.reviewers);
      const allowed = new Set(role.candidates.map((candidate) => candidate.name));
      if (!reviewers.length) {
        reviewers.push(...role.defaultReviewers.filter((name) => allowed.has(name)));
      }
      if (!reviewers.length) {
        throw httpError(
          400,
          role.nodeType === 'notify' ? `请为通知节点「${role.label}」选择通知对象` : `请为「${role.label}」选择审批人`
        );
      }
      for (const name of reviewers) {
        if (!allowed.has(name)) {
          throw httpError(400, `${name} 不能作为「${role.label}」节点的审批人`);
        }
      }
      prepared.push({ role, reviewers });
    }
    prepared.sort((a, b) => a.role.sequence - b.role.sequence);
    if (!prepared.some((item) => item.role.nodeType !== 'notify' && item.reviewers.length)) {
      throw httpError(400, '项目变更审批链至少需要一个审批节点');
    }

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!rawItems.length) throw httpError(400, '请至少添加一条变更内容');
    const items = rawItems.map((input) => validateChangeItem(input, project));
    if (items.filter((item) => item.type === 'project_status').length > 1) {
      throw httpError(400, '一份变更申请只能包含一条项目状态变更');
    }
    if (items.filter((item) => item.type === 'project_owner').length > 1) {
      throw httpError(400, '一份变更申请只能包含一条责任人变更');
    }

    // 由需求变更触发的项目变更：双向挂链，需求侧能看到「哪次项目变更跟进了它」
    const triggerId = Number(body.requirementChangeId) || 0;
    let trigger = null;
    if (triggerId) {
      trigger = db.prepare('SELECT * FROM requirementChanges WHERE id = ?').get(triggerId);
      if (!trigger) throw httpError(404, '关联的需求变更申请不存在');
      if (trigger.status !== 'approved') {
        throw httpError(409, '只有已审批的需求变更可以关联到项目变更');
      }
      if (trigger.projectId !== project.id) {
        throw httpError(400, '这条需求变更不属于当前项目，无法关联');
      }
    }

    const now = new Date().toISOString();
    const code = nextCode('projectChanges', 'PC', new Date().getFullYear());
    let changeId = 0;
    db.exec('BEGIN');
    try {
      // 事务内再查一次，保证并发重复提交也只有一个能落库
      assertProjectChangeAllowed(project.id);
      const created = db
        .prepare(
          `INSERT INTO projectChanges
           (projectId, code, status, applicant, reason, impact, notifiers, requirementChangeId, createdAt)
           VALUES (?, ?, 'reviewing', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          project.id,
          code,
          applicant,
          reason,
          text(body.impact),
          JSON.stringify(notifiers),
          triggerId || null,
          now
        );
      changeId = Number(created.lastInsertRowid);
      const insertNode = db.prepare(`
        INSERT INTO projectChangeNodes
        (changeId, roleKey, roleLabel, sequence, nodeType, reviewers, decision, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
      `);
      for (const item of prepared) {
        insertNode.run(
          changeId,
          item.role.key,
          item.role.label,
          item.role.sequence,
          item.role.nodeType,
          JSON.stringify(item.reviewers),
          now
        );
      }
      const insertItem = db.prepare(
        `INSERT INTO projectChangeItems (changeId, type, payload, summary, createdAt) VALUES (?, ?, ?, ?, ?)`
      );
      for (const item of items) {
        insertItem.run(changeId, item.type, JSON.stringify(item.payload), item.summary, now);
      }
      db.prepare('UPDATE projects SET updatedAt = ? WHERE id = ?').run(now, project.id);

      const change = db.prepare('SELECT * FROM projectChanges WHERE id = ?').get(changeId);
      const firstNode = settleProjectChangeNotifyNodes(change, project, applicant, now);
      for (const name of firstNode?.reviewers || []) {
        notify({
          kind: 'change_todo',
          title: `待审批：${project.name} ${code}`,
          body:
            `由 ${applicant} 发起项目变更，你是「${firstNode.roleLabel}」节点审批人。` +
            `变更原因：${reason}。共 ${items.length} 条变更内容。`,
          recipient: name,
          sender: applicant,
          link: `/projects/${project.id}`,
          changeId
        });
      }
      if (trigger) {
        const notice = `${trigger.projectNotice ? `${trigger.projectNotice}；` : ''}已由项目变更 ${code} 跟进评估`;
        db
          .prepare('UPDATE requirementChanges SET projectChangeId = ?, projectNotice = ? WHERE id = ?')
          .run(changeId, notice, trigger.id);
        if (trigger.applicant !== applicant) {
          const requirement = db
            .prepare('SELECT code, title FROM requirements WHERE id = ?')
            .get(trigger.requirementId);
          notify({
            kind: 'req_change_project_linked',
            title: `项目变更已跟进需求变更：${requirement?.code || ''} ${trigger.code}`,
            body: `${applicant} 针对这次需求变更发起了项目变更 ${code}，项目周期与任务分解的调整会在项目变更审批后落地。`,
            recipient: trigger.applicant,
            sender: applicant,
            link: `/requirements/${trigger.requirementId}`,
            changeId
          });
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    const created = db.prepare('SELECT * FROM projectChanges WHERE id = ?').get(changeId);
    const firstNode = db
      .prepare('SELECT roleKey FROM projectChangeNodes WHERE changeId = ? ORDER BY sequence LIMIT 1')
      .get(changeId);
    return { ...created, id: changeId, code, currentNode: firstNode?.roleKey || null, items };
}

app.post(
  '/api/projects/changes/:changeId/nodes/:nodeId/decision',
  route((req, res) => {
    assertPermission(req, 'project:change:decide');
    const change = db.prepare('SELECT * FROM projectChanges WHERE id = ?').get(req.params.changeId);
    if (!change) throw httpError(404, '变更申请不存在');
    assertChangeVisible(req, change.id);
    if (change.status !== 'reviewing') {
      const label = CHANGE_STATUS[change.status]?.label || change.status;
      throw httpError(409, `该变更申请已「${label}」，不能再次提交审批结论`);
    }
    const node = db
      .prepare('SELECT * FROM projectChangeNodes WHERE id = ? AND changeId = ?')
      .get(req.params.nodeId, change.id);
    if (!node) throw httpError(404, '审批节点不存在');
    if (node.decision !== 'pending') throw httpError(409, `「${node.roleLabel}」节点已有审批结论`);
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(change.projectId);
    if (!project) throw httpError(404, '项目不存在');

    const siblings = orderedNodes(changeNodeRows(change.id));
    const current = nextPendingNode(siblings);
    if (!current || current.id !== node.id) {
      throw httpError(409, `变更审批需按角色顺序进行，请先完成「${current?.roleLabel ?? '上一个'}」节点`);
    }
    if (node.nodeType === 'notify') throw httpError(409, '通知节点无需审批，到达后会自动完成并推进流程');

    const body = req.body || {};
    const decision = text(body.decision);
    if (decision !== 'approve' && decision !== 'reject') throw httpError(400, '请选择审批结果');
    const reviewer = text(body.reviewer);
    if (!uniqueNames(safeJson(node.reviewers, [])).includes(reviewer)) {
      throw httpError(400, `审批人必须是「${node.roleLabel}」节点选定的审批人`);
    }
    const note = text(body.note);
    if (decision === 'reject' && note.length < 4) throw httpError(400, '驳回变更需要写明原因，便于发起人调整后重新提交');

    const now = new Date().toISOString();
    const link = `/projects/${project.id}`;
    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE projectChangeNodes SET decision = ?, reviewer = ?, note = ?, decidedAt = ? WHERE id = ?`
      ).run(decision === 'approve' ? 'approved' : 'rejected', reviewer, note, now, node.id);

      if (decision === 'reject') {
        db.prepare('UPDATE projectChanges SET status = ?, finishedAt = ?, applyNote = ? WHERE id = ?').run(
          'rejected',
          now,
          `【${node.roleLabel}】${reviewer} 驳回：${note}`,
          change.id
        );
        notify({
          kind: 'change_rejected',
          title: `变更驳回：${project.name} ${change.code}`,
          body:
            `「${node.roleLabel}」${reviewer} 驳回了本次项目变更：${note}。` +
            `请调整变更内容后重新发起。`,
          recipient: change.applicant,
          sender: reviewer,
          link,
          changeId: change.id
        });
      } else {
        // 后续若是通知节点，到达即自动完成并继续推进，直到下一个审批节点或链路结束
        const remaining = settleProjectChangeNotifyNodes(change, project, reviewer, now);
        const latest = orderedNodes(changeNodeRows(change.id));
        if (remaining) {
          const nextRole = changeRoleByKey(remaining.roleKey);
          for (const name of uniqueNames(safeJson(remaining.reviewers, []))) {
            notify({
              kind: 'change_todo',
              title: `待审批：${project.name} ${change.code}`,
              body:
                `「${node.roleLabel}」节点已通过，轮到你作为「${remaining.roleLabel}」节点审批人。` +
                `${nextRole?.duty ? `${nextRole.duty}。` : ''}`,
              recipient: name,
              sender: reviewer,
              link,
              changeId: change.id
            });
          }
        } else {
          const effects = applyChangeItems(
            project,
            changeItemRows(change.id).map((item) => ({
              type: item.type,
              payload: safeJson(item.payload, {})
            })),
            reviewer
          );
          // P2b 评审：变更生效后同步/清理派生里程碑（新增任务补里程碑，删除任务取消里程碑）
          deriveMilestones(project.id, {
            actor: reviewer,
            actorId: req.user?.id ?? null,
            requestId: req.auditContext?.requestId || ''
          });
          const approvedCount = latest.filter((item) => item.decision === 'approved').length;
          const path = latest.map((item) => item.roleLabel).join(' → ');
          db.prepare(
            `UPDATE projectChanges
             SET status = 'approved', finishedAt = ?, appliedAt = ?, applyNote = ? WHERE id = ?`
          ).run(
            now,
            now,
            `${approvedCount} 个审批节点通过（${path}），已应用：${effects.join('；')}`,
            change.id
          );
          for (const name of uniqueNames([...safeJson(change.notifiers, []), change.applicant])) {
            notify({
              kind: 'change_approved',
              title: `变更生效：${project.name} ${change.code}`,
              body:
                `变更已走完审批链（${path}），${approvedCount} 个审批节点通过并生效。` +
                `终审意见：${note || '无'}。生效内容：${effects.join('；')}`,
              recipient: name,
              sender: reviewer,
              link,
              changeId: change.id
            });
          }
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.json(projectPayload(req, project.id));
  })
);

/** P1.5 项目成员（含 test_lead 设定）：负责人维护，用于解析默认验证人 */
function projectMemberRows(projectId) {
  return db
    .prepare(
      `SELECT m.*, u.status AS accountStatus, u.employeeId
       FROM projectMembers m LEFT JOIN systemUsers u ON u.name = m.userName
       WHERE m.projectId = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 WHEN 'test_lead' THEN 2 ELSE 3 END, m.id`
    )
    .all(Number(projectId));
}

function assertProjectMemberManage(req, projectId) {
  const project = db.prepare('SELECT id, owner, name FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw httpError(404, '项目不存在');
  assertProjectVisible(req, project.id);
  if (
    project.owner !== req.actorName &&
    !can(req.actor, 'system:audit') &&
    !can(req.actor, 'system:team')
  ) {
    throw httpError(403, '只有项目负责人或系统管理员可以维护项目成员');
  }
  return project;
}

app.get(
  '/api/projects/:id/members',
  route((req, res) => {
    const project = db.prepare('SELECT id, owner FROM projects WHERE id = ?').get(Number(req.params.id));
    if (!project) throw httpError(404, '项目不存在');
    assertProjectVisible(req, project.id);
    const members = projectMemberRows(project.id).map((row) => ({
      ...row,
      roleLabel: { owner: '项目负责人', manager: '项目经理', test_lead: '测试负责人', member: '项目成员' }[row.role] || row.role
    }));
    const testLeadNames = new Set(
      members.filter((row) => row.role === 'test_lead').map((row) => row.userName)
    );
    // 候选含项目成员（用于把成员提升为 test_lead）与非成员（直接加入）
    const candidates = db
      .prepare("SELECT name, employeeId FROM systemUsers WHERE status = 'active' AND COALESCE(isService, 0) = 0 ORDER BY name")
      .all()
      .filter((row) => !testLeadNames.has(row.name));
    res.json({
      members,
      candidates,
      testLeads: members.filter((row) => row.role === 'test_lead').map((row) => row.userName),
      canManage:
        project.owner === req.actorName ||
        can(req.actor, 'system:audit') ||
        can(req.actor, 'system:team')
    });
  })
);

app.post(
  '/api/projects/:id/members',
  route((req, res) => {
    const project = assertProjectMemberManage(req, req.params.id);
    const userName = text(req.body?.userName);
    const role = text(req.body?.role) === 'test_lead' ? 'test_lead' : 'member';
    if (!userName) throw httpError(400, '请选择成员');
    const user = db
      .prepare("SELECT id FROM systemUsers WHERE name = ? AND status = 'active'")
      .get(userName);
    if (!user) throw httpError(404, '成员不存在或已停用');
    const exists = db
      .prepare('SELECT id, role FROM projectMembers WHERE projectId = ? AND userName = ?')
      .get(project.id, userName);
    const now = new Date().toISOString();
    if (exists) {
      if (exists.role === 'owner') throw httpError(400, '项目负责人不能在此调整');
      db.prepare('UPDATE projectMembers SET role = ?, updatedAt = ? WHERE id = ?').run(role, now, exists.id);
    } else {
      db.prepare(
        `INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(project.id, Number(user.id), userName, role, req.actorName, now, now);
    }
    auditWrite({
      ...req.auditContext,
      action: 'project_member_added',
      entityType: 'project',
      entityId: String(project.id),
      detail: `新增项目成员 ${userName}（${role}）`
    });
    emitActivity({
      scopeType: 'project',
      scopeId: String(project.id),
      projectId: project.id,
      type: 'project.member_changed',
      actor: req.actorName,
      actorType: 'user',
      payload: { member: userName, role, action: 'added', name: project.name }
    });
    res.status(201).json({ members: projectMemberRows(project.id) });
  })
);

app.patch(
  '/api/projects/:id/members/:memberId',
  route((req, res) => {
    const project = assertProjectMemberManage(req, req.params.id);
    const row = db
      .prepare('SELECT * FROM projectMembers WHERE id = ? AND projectId = ?')
      .get(Number(req.params.memberId), project.id);
    if (!row) throw httpError(404, '项目成员不存在');
    if (row.role === 'owner') throw httpError(400, '项目负责人角色不能在此调整');
    const role = text(req.body?.role);
    if (!['member', 'test_lead'].includes(role)) throw httpError(400, '角色只能是成员或测试负责人');
    if (role === row.role) return res.json({ members: projectMemberRows(project.id) });
    const now = new Date().toISOString();
    db.prepare('UPDATE projectMembers SET role = ?, updatedAt = ? WHERE id = ?').run(role, now, row.id);
    auditWrite({
      ...req.auditContext,
      action: 'project_member_role_changed',
      entityType: 'project',
      entityId: String(project.id),
      detail: `${row.userName} 角色 ${row.role} → ${role}`,
      before: { role: row.role },
      after: { role }
    });
    emitActivity({
      scopeType: 'project',
      scopeId: String(project.id),
      projectId: project.id,
      type: 'project.member_changed',
      actor: req.actorName,
      actorType: 'user',
      payload: { member: row.userName, role, action: 'role_changed', name: project.name }
    });
    res.json({ members: projectMemberRows(project.id) });
  })
);

app.delete(
  '/api/projects/:id/members/:memberId',
  route((req, res) => {
    const project = assertProjectMemberManage(req, req.params.id);
    const row = db
      .prepare('SELECT * FROM projectMembers WHERE id = ? AND projectId = ?')
      .get(Number(req.params.memberId), project.id);
    if (!row) throw httpError(404, '项目成员不存在');
    if (row.role === 'owner') throw httpError(400, '项目负责人不能移除');
    db.prepare('DELETE FROM projectMembers WHERE id = ?').run(row.id);
    auditWrite({
      ...req.auditContext,
      action: 'project_member_removed',
      entityType: 'project',
      entityId: String(project.id),
      detail: `移除项目成员 ${row.userName}`
    });
    emitActivity({
      scopeType: 'project',
      scopeId: String(project.id),
      projectId: project.id,
      type: 'project.member_changed',
      actor: req.actorName,
      actorType: 'user',
      payload: { member: row.userName, role: row.role, action: 'removed', name: project.name }
    });
    res.json({ members: projectMemberRows(project.id) });
  })
);

app.post(
  '/api/projects/changes/:changeId/withdraw',
  route((req, res) => {
    assertPermission(req, 'project:change');
    const change = db.prepare('SELECT * FROM projectChanges WHERE id = ?').get(req.params.changeId);
    if (!change) throw httpError(404, '变更申请不存在');
    if (change.status !== 'reviewing') {
      const label = CHANGE_STATUS[change.status]?.label || change.status;
      throw httpError(409, `该变更申请已「${label}」，无需撤回`);
    }
    const operator = req.actorName;
    if (operator !== change.applicant) throw httpError(400, '只有变更发起人本人可以撤回申请');
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(change.projectId);
    if (!project) throw httpError(404, '项目不存在');

    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      db.prepare("UPDATE projectChanges SET status = 'withdrawn', finishedAt = ? WHERE id = ?").run(
        now,
        change.id
      );
      const active = nextPendingNode(orderedNodes(changeNodeRows(change.id)));
      for (const name of uniqueNames(safeJson(active?.reviewers, []))) {
        notify({
          kind: 'change_withdrawn',
          title: `变更撤回：${project.name} ${change.code}`,
          body: `${operator} 撤回了「${active?.roleLabel ?? '当前'}」节点之前提交的项目变更，无需继续审批。`,
          recipient: name,
          sender: operator,
          link: `/projects/${project.id}`,
          changeId: change.id
        });
      }
      db.prepare('UPDATE projects SET updatedAt = ? WHERE id = ?').run(now, project.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.json(projectPayload(req, project.id));
  })
);

app.post(
  '/api/projects/changes/:changeId/remind',
  route((req, res) => {
    const change = db.prepare('SELECT * FROM projectChanges WHERE id = ?').get(req.params.changeId);
    if (!change) throw httpError(404, '变更申请不存在');
    assertChangeVisible(req, change.id);
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(change.projectId);
    if (!project) throw httpError(404, '项目不存在');
    if (change.status !== 'reviewing') {
      const label = CHANGE_STATUS[change.status]?.label || change.status;
      throw httpError(400, `该变更申请已「${label}」，当前没有待审批节点`);
    }
    const active = nextPendingNode(orderedNodes(changeNodeRows(change.id)).map(changeNodeView));
    if (!active || !active.reviewers.length) throw httpError(400, '当前没有待审批节点，无法提醒');
    if (req.actorName !== change.applicant) {
      throw httpError(403, `只有变更申请人「${change.applicant}」可以提醒审批人`);
    }
    if (active.reviewers.includes(req.actorName)) {
      throw httpError(400, '你本人就是当前节点审批人，请直接提交审批结论');
    }

    const scopeKey = `change:${change.id}:${active.id}`;
    assertRemindAllowed(scopeKey, `「${active.roleLabel}」节点`);
    const now = new Date().toISOString();
    const results = dispatchNotification({
      recipients: active.reviewers,
      channels: req.body?.channels,
      kind: 'project_change_remind',
      title: `变更审批提醒：${project.name} ${change.code}`,
      body: `${req.actorName} 提醒你提交项目变更「${active.roleLabel}」节点的审批结论，请在项目详情「当前状态」中处理。`,
      sender: req.actorName,
      link: `/projects/${project.id}`,
      createdAt: now
    });
    const summary = channelSummary(results);
    markReminded(scopeKey, now);
    audit(
      req.actor,
      'remind_project_change',
      project.code,
      `提醒 ${active.reviewers.join('、')} 完成项目变更 ${change.code}「${active.roleLabel}」节点审批 · 站内 ${summary.delivered} 人${
        summary.note ? ` · ${summary.note}` : ''
      }`
    );
    res.json({
      reviewers: active.reviewers,
      notified: summary.delivered,
      channels: results,
      pendingChannels: summary.pendingChannels,
      message: `已提醒 ${active.reviewers.join('、')}`
    });
  })
);

app.get(
  '/api/projects/:id',
  route((req, res) => {
    assertProjectVisible(req, req.params.id);
    // P2a：默认返回头 + ProjectSummary（包体可控）；?full=1 保留一个迭代的旧结构
    const full = String(req.query.full ?? '') === '1' || String(req.query.full) === 'true';
    const model = loadProjectSummary(req, req.params.id);
    if (!model) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
    if (full) {
      res.json({
        ...projectPayload(req, req.params.id),
        summary: model.summary,
        capabilities: model.capabilities,
        actions: model.actions,
        nextActions: model.nextActions,
        version: model.version
      });
      return;
    }
    res.json({
      ...projectPayload(req, req.params.id, { includeTasks: false }),
      summary: model.summary,
      capabilities: model.capabilities,
      actions: model.actions,
      nextActions: model.nextActions,
      version: model.version,
      full: false
    });
  })
);

/**
 * P2 架构验收 2：任务页签独立接口。
 * 详情默认只回头/summary（不含任务树），任务树按页签单独拉取，避免首屏背全量任务。
 */
app.get(
  '/api/projects/:id/tasks',
  route((req, res) => {
    assertProjectVisible(req, req.params.id);
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(req.params.id));
    if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
    const tasks = allTasks().filter((task) => task.projectId === project.id);
    const viewed = viewProject(project, tasks, {
      withTree: true,
      health: computeProjectHealth(project.id)
    });
    decorateWorkTree(viewed.tasks, workMapsFor(tasks));
    const rollup = rollupProject(tasks);
    res.json({
      projectId: project.id,
      items: viewed.tasks,
      tasks: viewed.tasks,
      count: tasks.length,
      taskStats: viewed.taskStats,
      rollup: {
        bac: rollup.bac,
        ac: rollup.ac,
        remaining: rollup.remaining,
        confirmedProgress: rollup.confirmedProgress,
        selfProgress: rollup.selfProgress
      },
      isLocked: isProjectLocked(project),
      structureLocked: isTaskStructureLocked(project)
    });
  })
);

/** A5：概览页签的最小数据集（结论 + 下一步 + 今日待办 + 最近动态） */
app.get(
  '/api/projects/:id/overview',
  route((req, res) => {
    const model = loadProjectSummary(req, req.params.id);
    if (!model) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
    const acceptances = db
      .prepare(
        `SELECT a.id, a.taskId, a.applicant, a.appliedAt, t.title AS taskTitle
         FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId
         WHERE t.projectId = ? AND a.result = 'pending' ORDER BY a.appliedAt ASC LIMIT 5`
      )
      .all(Number(req.params.id));
    const myTasks = db
      .prepare(
        `SELECT id, title, dueDate, progress, status FROM tasks
         WHERE projectId = ? AND progress < 100 AND (assignee = ? OR assignees LIKE ?)
         ORDER BY dueDate IS NULL, dueDate LIMIT 5`
      )
      .all(Number(req.params.id), req.actorName, `%${req.actorName}%`);
    const recentActivity = listActivity({ projectId: Number(req.params.id), limit: 5 }).map((event) =>
      redactActivityForRequest(req, event)
    );
    res.json({
      project: model.head,
      summary: model.summary,
      verdict: model.summary.verdict,
      nextActions: model.nextActions,
      capabilities: model.capabilities,
      today: {
        acceptances,
        myTasks,
        startup: startupState(Number(req.params.id), req.actorName)
      },
      recentActivity
    });
  })
);

/**
 * P2e 交付页签：验收收件箱 + 文档 + 版本，三块独立返回。
 * 批量验收沿用 /api/acceptances/:id/decision，本接口只下发可选动作。
 */
app.get(
  '/api/projects/:id/delivery',
  route((req, res) => {
    const projectId = Number(req.params.id);
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
    const merged = mergedRequirementRows(project);
    const docs = projectDocumentsView(project, merged);
    const acceptanceRows = db
      .prepare(
        `SELECT a.*, t.title AS taskTitle, t.assignee, t.confirmedProgress
         FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId
         WHERE t.projectId = ? AND a.result IN ('pending', 'returned')
         ORDER BY a.appliedAt DESC`
      )
      .all(projectId);
    const checklistStmt = db.prepare(
      'SELECT id, name, weight, isDod, checked FROM taskChecklistItems WHERE taskId = ? ORDER BY sortOrder, id'
    );
    const today = toDateStr();
    const decorate = (row) => {
      const checklist = checklistStmt.all(row.taskId);
      const evidence = classifyRows(safeJson(row.evidence, []));
      return {
        ...row,
        evidence,
        evidenceCount: evidence.length,
        missingEvidence: evidence.length === 0,
        checklist,
        daysWaiting: row.appliedAt ? Math.max(0, daysBetween(String(row.appliedAt).slice(0, 10), today)) : 0,
        applicantMember: memberOf(row.applicant)
      };
    };
    const pending = acceptanceRows.filter((row) => row.result === 'pending').map(decorate);
    const returned = acceptanceRows.filter((row) => row.result === 'returned').map(decorate);
    const approvedCount = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS count FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId
           WHERE t.projectId = ? AND a.result = 'approved'`
        )
        .get(projectId).count || 0
    );
    const canDecide =
      isProjectOwner(req, projectId) || hasGlobalScope(req) || can(req.actor, 'project:task');
    const writable = !['completed', 'aborted'].includes(project.status);
    const versions = stageVersionRows(projectId);
    res.json({
      project: {
        id: project.id,
        code: project.code,
        name: project.name,
        status: project.status,
        owner: project.owner
      },
      acceptance: {
        pending,
        returned,
        counts: { pending: pending.length, returned: returned.length, approved: approvedCount },
        capabilities: { decide: Boolean(canDecide && writable), bulk: Boolean(canDecide && writable) }
      },
      documents: docs.documents,
      manualDocCount: docs.manualCount,
      versions,
      capabilities: {
        uploadDocument: Boolean(
          (isRealOwner(req, projectId) || can(req.actor, 'project:settings')) && writable
        ),
        registerVersion: Boolean(
          (isRealOwner(req, projectId) || can(req.actor, 'project:settings')) &&
            project.status === 'completed'
        ),
        approveVersion: can(req.actor, 'software:review')
      }
    });
  })
);

const ACTIVITY_GROUP_TYPES = {
  milestone: ['milestone.created', 'milestone.updated', 'milestone.cancelled', 'milestone.checkpoint', 'milestone.achieved', 'milestone.missed'],
  checkin: ['management_checkin.created', 'management_checkin.due', 'management_checkin.overdue'],
  status: ['project.status_update'],
  task: ['task.created', 'task.updated', 'task.deleted', 'task.progress', 'task.blocked', 'task.unblocked'],
  acceptance: ['acceptance.applied', 'acceptance.approved', 'acceptance.returned', 'acceptance.cancelled'],
  issue: ['issue.created', 'issue.updated', 'issue.resolved', 'issue.closed', 'issue.linked', 'issue.unlinked'],
  version: ['version.created', 'version.updated', 'version.released', 'requirement.version_linked', 'requirement.version_unlinked'],
  approval: ['approval.created', 'approval.rejected', 'approval.withdrawn', 'approval.cancelled', 'approval.transferred', 'approval.escalated', 'approval.reminded', 'approval.node.notified', 'approval.delegation.created'],
  requirement: ['project.requirement_linked', 'project.requirement_unlinked'],
  project: ['project.transition', 'project.paused', 'project.resumed', 'project.closed', 'project.aborted', 'project.restarted', 'project.status_changed'],
  // 旧 ?tab=changes 重定向到 types=change：聚合状态迁移与审批类事件
  change: ['project.transition', 'project.paused', 'project.resumed', 'project.closed', 'project.aborted', 'project.restarted', 'project.status_changed', 'approval.created', 'approval.rejected', 'approval.withdrawn', 'approval.cancelled', 'approval.transferred', 'approval.escalated']
};
const ACTIVITY_GROUP_ORDER = ['milestone', 'checkin', 'status', 'task', 'acceptance', 'issue', 'version', 'approval', 'requirement', 'project', 'change'];
const ACTIVITY_TYPE_GROUP = new Map(
  Object.entries(ACTIVITY_GROUP_TYPES).flatMap(([group, types]) => types.map((type) => [type, group]))
);
const ACTIVITY_TYPE_LABELS = {
  'milestone.created': '里程碑创建',
  'milestone.updated': '里程碑更新',
  'milestone.cancelled': '里程碑关闭',
  'milestone.checkpoint': '里程碑点检',
  'milestone.achieved': '里程碑达成',
  'milestone.missed': '里程碑延期',
  'management_checkin.created': '部门点检',
  'management_checkin.due': '点检待办',
  'management_checkin.overdue': '点检逾期',
  'project.status_update': '周状态',
  'project.transition': '状态迁移',
  'project.paused': '项目暂停',
  'project.resumed': '项目恢复',
  'project.closed': '项目结项',
  'project.aborted': '项目中止',
  'project.restarted': '项目重启',
  'project.status_changed': '状态变更',
  'project.requirement_linked': '关联需求',
  'project.requirement_unlinked': '解除需求',
  'issue.linked': 'Issue 关联',
  'issue.unlinked': 'Issue 解除关联'
};
const ACTIVITY_GROUP_LABELS = {
  milestone: '里程碑',
  checkin: '点检',
  status: '周报·周状态',
  task: '任务',
  acceptance: '验收',
  issue: 'Issue',
  version: '版本',
  approval: '审批',
  requirement: '需求',
  project: '项目',
  change: '变更'
};

function activityGroupOf(type) {
  if (ACTIVITY_TYPE_GROUP.has(type)) return ACTIVITY_TYPE_GROUP.get(type);
  const prefix = String(type || '').split('.')[0];
  return ACTIVITY_GROUP_ORDER.includes(prefix) ? prefix : 'project';
}

function activityTarget(projectId, type, payload) {
  const group = activityGroupOf(type);
  if (group === 'issue' && payload.issueId) return { type: 'issue', id: payload.issueId, link: `/issues/${payload.issueId}` };
  if (type === 'project.requirement_linked' || type === 'project.requirement_unlinked') {
    const requirementId = payload.requirementId;
    return requirementId
      ? { type: 'requirement', id: requirementId, link: `/requirements/${requirementId}` }
      : { type: 'project', id: projectId, link: `/projects/${projectId}` };
  }
  if (group === 'milestone') {
    return { type: 'milestone', id: payload.milestoneId ?? null, link: `/projects/${projectId}?tab=tasks&view=milestone` };
  }
  if (group === 'version') return { type: 'version', id: payload.versionId ?? null, link: `/software?projectId=${projectId}` };
  if (group === 'task') return { type: 'task', id: payload.taskId ?? null, link: `/projects/${projectId}?tab=tasks` };
  if (group === 'acceptance') return { type: 'acceptance', id: payload.acceptanceId ?? null, link: `/projects/${projectId}?tab=delivery` };
  if (group === 'approval') return { type: 'approval', id: payload.approvalId ?? null, link: `/projects/${projectId}?tab=overview` };
  if (group === 'checkin' || group === 'status') return { type: 'project', id: projectId, link: `/projects/${projectId}?tab=overview` };
  return { type: 'project', id: projectId, link: `/projects/${projectId}` };
}

function activitySummary(type, payload) {
  if (type === 'project.status_update') return payload.summary || payload.state || '';
  if (type === 'management_checkin.created') return `${payload.periodStart || ''} 点检结论 ${payload.conclusion || '—'}`;
  if (type === 'milestone.checkpoint') return `${payload.result || ''} · 信心 ${payload.confidence || '—'}`;
  if (type === 'project.transition') return `${payload.from || ''} → ${payload.to || ''}`;
  if (type.startsWith('approval.')) return payload.message || payload.reason || payload.flowKey || '';
  if (type === 'issue.linked' || type === 'issue.unlinked') {
    return `${payload.field || ''} ${payload.entityType || ''}${payload.entityId ? `#${payload.entityId}` : ''}`;
  }
  return payload.summary || payload.name || payload.title || '';
}

/**
 * S3.7：审批事件的敏感字段与实例详情同一口径（canSeeSensitiveDetail）。
 * 事件带 instanceId 时按实例判断；无实例归属的普通项目事件保持原样。
 */
function eventSensitiveVisible(req, payload) {
  const instanceId = Number(payload?.instanceId || payload?.approvalId || 0);
  if (!instanceId) return true;
  const row = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(instanceId);
  return !row || canSeeSensitiveDetail(req.actor, row);
}

function redactActivityForRequest(req, event) {
  const payload = event.payload || {};
  if (eventSensitiveVisible(req, payload)) return event;
  return { ...event, payload: redactEventPayload(payload), detailRedacted: true };
}

/** P2e 动态页签：统一事件流 + 日报二级视图，类型/时间/人筛选 */
app.get(
  '/api/projects/:id/activity',
  route((req, res) => {
    const projectId = Number(req.params.id);
    const model = loadProjectSummary(req, projectId);
    if (!model) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
    const view = String(req.query.view) === 'daily' ? 'daily' : 'all';
    const range = ['7', '30', '90'].includes(String(req.query.range)) ? Number(req.query.range) : null;
    const since = range ? offsetDate(-(range - 1)) : null;
    const person = String(req.query.person || '').trim().slice(0, 60);
    const types = String(req.query.types || '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => ACTIVITY_GROUP_ORDER.includes(item));
    // 只看本链路：需求 → 项目 → 变更/审批 → Issue → 验收 → 版本
    const linked = String(req.query.linked || '') === '1';
    const page = Math.max(1, Number(req.query.page) || 1);
    const size = Math.min(Math.max(Number(req.query.size) || 50, 1), 100);

    const baseWhere = ['(projectId = ? OR (scopeType = ? AND scopeId = ?))'];
    const baseArgs = [projectId, 'project', String(projectId)];
    if (since) {
      baseWhere.push('createdAt >= ?');
      baseArgs.push(`${since}T00:00:00.000Z`);
    }
    if (person) {
      baseWhere.push('actor = ?');
      baseArgs.push(person);
    }
    let typeClause = '';
    const typeArgs = [];
    const linkedGroups = ['requirement', 'project', 'change', 'approval', 'issue', 'acceptance', 'version'];
    const effectiveTypes = linked
      ? types.length
        ? types.filter((group) => linkedGroups.includes(group))
        : linkedGroups
      : types;
    const allTypes = effectiveTypes.length
      ? effectiveTypes.flatMap((group) => ACTIVITY_GROUP_TYPES[group] || [])
      : [];
    if (linked && !allTypes.length) {
      typeClause = ' AND 1 = 0';
    } else if (!linked && types.length) {
      if (!allTypes.length) {
        typeClause = ' AND 1 = 0';
      } else {
        typeClause = ` AND type IN (${allTypes.map(() => '?').join(',')})`;
        typeArgs.push(...allTypes);
      }
    } else if (linked && allTypes.length) {
      typeClause = ` AND type IN (${allTypes.map(() => '?').join(',')})`;
      typeArgs.push(...allTypes);
    }
    const whereSql = `WHERE ${baseWhere.join(' AND ')}${typeClause}`;
    const total = Number(
      db.prepare(`SELECT COUNT(*) AS count FROM activityEvents ${whereSql}`).get(...baseArgs, ...typeArgs).count || 0
    );
    const offset = (page - 1) * size;
    const rows = db
      .prepare(`SELECT * FROM activityEvents ${whereSql} ORDER BY createdAt DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...baseArgs, ...typeArgs, size, offset);
    const items = rows.map((row) => {
      const rawPayload = safeJson(row.payload, {});
      const visible = eventSensitiveVisible(req, rawPayload);
      const payload = visible || !rawPayload || typeof rawPayload !== 'object' ? rawPayload : redactEventPayload(rawPayload);
      const group = activityGroupOf(row.type);
      return {
        id: row.id,
        type: row.type,
        group,
        groupLabel: ACTIVITY_GROUP_LABELS[group] || group,
        typeLabel: ACTIVITY_TYPE_LABELS[row.type] || ACTIVITY_GROUP_LABELS[group] || row.type,
        actor: row.actor,
        actorType: row.actorType,
        at: row.createdAt,
        summary: activitySummary(row.type, payload),
        detailRedacted: !visible,
        target: activityTarget(projectId, row.type, payload),
        backfilled: Boolean(payload.backfilled || payload.sourceTable || row.type === 'activity.backfilled')
      };
    });

    const actorRows = db
      .prepare(
        `SELECT actor, COUNT(*) AS count FROM activityEvents ${whereSql}
         GROUP BY actor ORDER BY count DESC LIMIT 20`
      )
      .all(...baseArgs, ...typeArgs);
    const payload = {
      view,
      project: model.head,
      summary: model.summary,
      items,
      total,
      page,
      size,
      truncated: offset + rows.length < total,
      filters: {
        types: types.length ? types : ACTIVITY_GROUP_ORDER,
        typeOptions: ACTIVITY_GROUP_ORDER.map((key) => ({ key, label: ACTIVITY_GROUP_LABELS[key] })),
        range: range || 0,
        person,
        linked
      },
      people: actorRows.map((row) => ({ name: row.actor, count: Number(row.count) })),
      days: []
    };
    if (view === 'daily') {
      const dailyLimit = Math.min(Math.max(Number(req.query.days) || 14, 1), 30);
      const reportRows = db
        .prepare(
          `SELECT r.id, r.reportDate, r.author, r.submittedAt, r.summary, r.completed, r.blockers, r.nextPlan, r.totalHours,
                  p.summary AS projectSummary, p.plan AS projectPlan
           FROM dailyReports r JOIN dailyReportProjects p ON p.reportId = r.id
           WHERE p.projectId = ? AND r.status = 'submitted'
           ORDER BY r.reportDate DESC, r.author LIMIT ?`
        )
        .all(projectId, dailyLimit * 8);
      const visibleReports = canViewProjectDaily(req, projectId)
        ? reportRows
        : reportRows.filter((row) => row.author === req.actorName);
      const keep = visibleReports.slice(0, dailyLimit * 4);
      const reportIds = keep.map((row) => Number(row.id));
      const itemRows = reportIds.length
        ? db
            .prepare(
              `SELECT i.reportId, i.taskId, t.title AS taskTitle, i.hours, i.remainingAfter, i.progressBefore, i.progressAfter, i.entryStatus, i.note
               FROM dailyReportItems i LEFT JOIN tasks t ON t.id = i.taskId
               WHERE i.projectId = ? AND i.reportId IN (${reportIds.map(() => '?').join(',')})`
            )
            .all(projectId, ...reportIds)
        : [];
      const itemsByReport = new Map();
      for (const row of itemRows) {
        const list = itemsByReport.get(Number(row.reportId)) || [];
        list.push(row);
        itemsByReport.set(Number(row.reportId), list);
      }
      const dayMap = new Map();
      for (const row of keep) {
        const date = row.reportDate;
        if (!dayMap.has(date)) dayMap.set(date, []);
        dayMap.get(date).push({
          id: row.id,
          author: row.author,
          submittedAt: row.submittedAt,
          summary: row.projectSummary || row.summary || '',
          completed: row.completed || '',
          blockers: row.blockers || '',
          nextPlan: row.nextPlan || row.projectPlan || '',
          totalHours: Number(row.totalHours) || 0,
          items: (itemsByReport.get(Number(row.id)) || []).map((item) => ({
            taskId: item.taskId,
            taskTitle: item.taskTitle,
            hours: Number(item.hours) || 0,
            remainingAfter: item.remainingAfter,
            progressBefore: item.progressBefore,
            progressAfter: item.progressAfter,
            entryStatus: item.entryStatus,
            note: item.note || ''
          }))
        });
      }
      payload.days = [...dayMap.entries()]
        .sort((a, b) => String(b[0]).localeCompare(String(a[0])))
        .map(([date, entries]) => ({
          date,
          entries,
          people: Array.from(new Set(entries.map((entry) => entry.author))),
          itemCount: entries.reduce((sum, entry) => sum + entry.items.length, 0)
        }));
    }
    res.json(payload);
  })
);

function requireEditableProject(req) {  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!project) throw httpError(404, '项目不存在');
  // S3.5/I7：项目设置类写操作只认真实负责人或显式 project:settings，
  // 避免 dataScope=all + 仅 project:task 的自定义角色借 isProjectOwner 放大到设置能力。
  if (!isRealOwner(req, project.id) && !can(req.actor, 'project:settings')) {
    throw httpError(403, '项目设置由项目负责人维护，需要 project:settings 权限');
  }
  return project;
}

/** 项目负责人 + 项目未进入终态，写操作统一从这里取项目 */
function requireWritableProject(req, action) {
  const project = requireEditableProject(req);
  assertProjectWritable(project, action);
  return project;
}

/**
 * S3b / I4：项目负责人能力集。负责人视为拥有 project:settings / project:task 的入口资格，
 * 避免「测试工程师当负责人」被角色权限卡死；仍然要过项目归属（assertProjectOwned）
 * 与项目可写状态，不会放大到他人项目，也不改变 dataScope 与项目成员规则。
 */
function assertProjectPermission(req, projectId, permission) {
  const project = db.prepare('SELECT owner FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  // S3.2：只有真正的项目负责人免检；all 档位也必须显式持有对应权限，
  // 否则自定义只读的 all 档角色能绕过 project:settings / project:task。
  if (project.owner === req.actorName) return;
  assertPermission(req, permission);
}

app.get(
  '/api/projects/:id/metrics',
  route((req, res) => {
    assertProjectVisible(req, req.params.id);
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
    if (!project) throw httpError(404, '项目不存在');
    const tasks = allTasks().filter((task) => task.projectId === project.id);
    const rollup = rollupProject(tasks);
    res.json({
      projectId: project.id,
      baseline: {
        lockedAt: project.baselineLockedAt || null,
        finishDate: project.baselineFinishDate || null,
        bacHours: project.baselineBacHours || null
      },
      metrics: rollup,
      earned: projectEarnedValue(project.id, toDateStr()),
      tasks: leafTasks(tasks).map((task) => ({
        id: task.id,
        title: task.title,
        measureMethod: task.measureMethod,
        bacHours: task.bacHours,
        acHours: task.acHours,
        remainingHours: task.remainingHours,
        selfProgress: task.selfProgress,
        confirmedProgress: task.confirmedProgress,
        acceptanceStatus: task.acceptanceStatus
      }))
    });
  })
);

app.get(
  '/api/projects/:id/snapshots',
  route((req, res) => {
    assertProjectVisible(req, req.params.id);
    const from = parseDateInput(req.query.from, '开始日期') || offsetDate(-29);
    const to = parseDateInput(req.query.to, '结束日期') || toDateStr();
    requireDateRange(from, to);
    const rows = db
      .prepare(
        'SELECT * FROM projectSnapshots WHERE projectId = ? AND snapshotDate BETWEEN ? AND ? ORDER BY snapshotDate'
      )
      .all(req.params.id, from, to);
    res.json({ snapshots: rows });
  })
);

app.get(
  '/api/acceptances',
  route((req, res) => {
    const status = ['pending', 'approved', 'returned'].includes(req.query.status)
      ? req.query.status
      : 'pending';
    const rows = db
      .prepare(
        `SELECT a.*, t.title AS taskTitle, t.projectId, t.assignee, p.name AS projectName, p.code AS projectCode,
                t.dod, t.deliverableType, t.deliverableUrl, t.bacHours, t.acHours, t.remainingHours,
                t.confirmedProgress, t.isCritical
         FROM taskAcceptances a
         JOIN tasks t ON t.id = a.taskId
         JOIN projects p ON p.id = t.projectId
         WHERE a.result = ? ORDER BY a.appliedAt DESC`
      )
      .all(status);
    const today = toDateStr();
    const checklistStmt = db.prepare(
      'SELECT id, name, weight, isDod, checked FROM taskChecklistItems WHERE taskId = ? ORDER BY sortOrder, id'
    );
    const visible = rows.filter((row) => {
      try {
        assertProjectVisible(req, row.projectId);
      } catch {
        return false;
      }
      // 验收材料：申请人本人、项目负责人、有任务维护权限（验收决策权限）的人或全局数据范围
      if (row.applicant === req.actorName) return true;
      if (hasGlobalScope(req)) return true;
      if (isProjectOwner(req, row.projectId)) return true;
      return can(req.actor, 'project:task');
    });
    res.json({
      acceptances: visible
        .map((row) => {
          const checklist = checklistStmt.all(row.taskId);
          const evidence = classifyRows(safeJson(row.evidence, []));
          return {
            ...row,
            evidence,
            evidenceCount: evidence.length,
            missingEvidence: evidence.length === 0,
            checklist,
            dodItems: checklist.filter((item) => item.isDod),
            daysWaiting: row.appliedAt ? Math.max(0, daysBetween(String(row.appliedAt).slice(0, 10), today)) : 0,
            applicantMember: memberOf(row.applicant)
          };
        })
        .sort(
          (a, b) =>
            Number(b.missingEvidence) - Number(a.missingEvidence) || b.daysWaiting - a.daysWaiting
        )
    });
  })
);

app.post(
  '/api/tasks/:id/apply-complete',
  route((req, res) => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
    if (!task) throw httpError(404, '任务不存在');
    assertProjectVisible(req, task.projectId);
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.projectId);
    if (!isTaskAssignee(task, req.actorName) && !isProjectOwner(req, task.projectId)) {
      throw httpError(403, '只有任务负责人或项目负责人可以申请完成');
    }
    if (project) assertProjectWritable(project, '申请完成');
    const evidence = Array.isArray(req.body?.evidence)
      ? req.body.evidence
          .map((item) => ({ type: text(item?.type) || 'link', url: text(item?.url) }))
          .filter((item) => item.url)
      : [];
    if (!evidence.length) throw httpError(400, '申请完成必须提供证据链接');
    const acceptance = createAcceptance({
      taskId: task.id,
      applicant: req.actorName,
      evidence
    });
    emitActivity({
      scopeType: 'project',
      scopeId: String(task.projectId),
      projectId: task.projectId,
      type: 'acceptance.applied',
      actor: req.actorName,
      actorType: 'user',
      payload: {
        acceptanceId: acceptance.id,
        taskId: task.id,
        taskTitle: task.title,
        name: task.title,
        summary: `提交完成申请「${task.title}」`
      }
    });
    res.status(201).json({
      acceptance: { ...acceptance, evidence: classifyRows(safeJson(acceptance.evidence, [])) },
      task: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id))
    });
  })
);

/**
 * P2a（Q2=A）：自动完成条件满足但存在未达成里程碑或阻塞 Issue 时，不直接置为已完成，
 * 而以项目负责人身份发起 projectClose 结项审批，由人工判断。
 */
function escalateAutoClose(req, projectId, operator = '') {
  if (!unmetMilestoneCount(projectId) && !blockingIssueCount(projectId)) return null;
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  if (!project || project.status !== 'in_progress' || activeStartupRound(project.id)) return null;
  const leaves = leafTasks(db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id));
  if (!leaves.length || leaves.some((task) => Number(task.progress) < 100)) return null;
  const owner = project.owner || operator;
  if (!owner) return null;
  const ownerReq = { ...req, actorName: owner };
  try {
    const result = executeTransition(
      ownerReq,
      project,
      {
        action: 'complete',
        reason: '任务已全部完成，但存在未达成里程碑或阻塞 Issue，自动转结项审批'
      },
      {}
    );
    if (result.body.mode === 'approval') {
      return { escalated: true, approvalId: result.body.approval?.id ?? null, projectId: project.id };
    }
  } catch (error) {
    // P2a 修复：有阻塞项时流程不可用必须显式失败，不能回落成 completed 绕过审批
    throw httpError(409, 'AUTO_CLOSE_APPROVAL_UNAVAILABLE', `自动转结项审批失败：${String(error?.message || error).slice(0, 200)}`, {
      projectId: project.id
    });
  }
  return null;
}

app.post(
  '/api/acceptances/:id/decision',
  route((req, res) => {
    const acceptance = db.prepare('SELECT * FROM taskAcceptances WHERE id = ?').get(req.params.id);
    if (!acceptance) throw httpError(404, '验收记录不存在');
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(acceptance.taskId);
    if (!task) throw httpError(404, '任务不存在');
    assertProjectVisible(req, task.projectId);
    if (!isProjectOwner(req, task.projectId)) assertPermission(req, 'project:task');
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.projectId);
    if (project) assertProjectWritable(project, '处理验收');
    const result = ['approved', 'returned'].includes(req.body?.result) ? req.body.result : '';
    if (!result) throw httpError(400, '请选择验收结果');
    const decided = decideAcceptance(acceptance.id, {
      result,
      reason: text(req.body?.reason),
      reviewer: req.actorName
    });
    emitActivity({
      scopeType: 'project',
      scopeId: String(task.projectId),
      projectId: task.projectId,
      type: result === 'approved' ? 'acceptance.approved' : 'acceptance.returned',
      actor: req.actorName,
      actorType: 'user',
      payload: {
        acceptanceId: acceptance.id,
        taskId: task.id,
        taskTitle: task.title,
        name: task.title,
        summary:
          result === 'approved'
            ? `验收通过「${task.title}」`
            : `验收退回「${task.title}」：${text(req.body?.reason)}`,
        reason: text(req.body?.reason)
      }
    });
    let autoCompleted = null;
    let autoCloseError = null;
    if (result === 'approved') {
      let escalated = null;
      try {
        escalated = escalateAutoClose(req, task.projectId, req.actorName);
      } catch (escalateError) {
        // 审批流程不可用时保持项目进行中，并把明确错误码回给前端
        autoCloseError = {
          code: escalateError.code || 'AUTO_CLOSE_APPROVAL_UNAVAILABLE',
          message: escalateError.message
        };
      }
      const auto = escalated || autoCloseError ? null : syncProjectAutoComplete(task.projectId, req.actorName);
      if (auto?.blocked) {
        autoCloseError = { code: auto.code, message: auto.message };
      } else if (auto) {
        autoCompleted = { projectId: auto.project.id, projectName: auto.project.name };
      }
      if (escalated) autoCompleted = { ...escalated, projectName: project?.name || '' };
    }
    res.json({
      acceptance: { ...decided, evidence: classifyRows(safeJson(decided.evidence, [])) },
      task: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id)),
      autoCompleted,
      autoCloseError
    });
  })
);

app.get(
  '/api/config',
  route((req, res) => {
    res.json({ config: configMap(), measureMethods: MEASURE_METHODS });
  })
);

app.put(
  '/api/config',
  route((req, res) => {
    assertPermission(req, 'system:audit');
    const body = req.body || {};
    const entries =
      body.key !== undefined
        ? [[text(body.key), body.value]]
        : Object.entries(body).filter(([key]) => key !== undefined);
    if (!entries.length) throw httpError(400, '请提供要调整的配置项');
    for (const [key, value] of entries) {
      updateConfig(key, value, req.actorName);
    }
    res.json({ config: configMap() });
  })
);

app.post(
  '/api/snapshots/run',
  route((req, res) => {
    assertPermission(req, 'system:audit');
    const date = parseDateInput(req.body?.date, '快照日期') || toDateStr();
    const result = snapshotDay(date);
    audit(req.actor, 'run_snapshot', result.date, `任务 ${result.tasks} 条，项目 ${result.projects} 条`);
    res.json(result);
  })
);

// ---------------- 阶段二：挣值、审阅、变更与预警 ----------------

/** 业务规则里的显式异常统一转 400，避免落到 500 的通用提示。 */
function actionError(error) {
  if (error?.status) throw error;
  throw httpError(400, error?.message || '操作失败');
}

function visibleGroup(groups, req) {
  return groups.filter((group) => {
    try {
      assertProjectVisible(req, group.projectId);
      return true;
    } catch {
      return false;
    }
  });
}

function assertProjectReviewer(req, projectId) {
  assertProjectVisible(req, projectId);
  if (isProjectOwner(req, projectId)) return;
  assertPermission(req, 'project:task');
}

/**
 * 日报正文与证据的可见范围：本人、项目负责人、拥有团队日报查看权限（或全局数据范围）的人。
 * 审阅页与日报详情共用同一口径，避免只靠项目可见性就把他人日报暴露给同项目成员。
 */
function canReadReportContent(req, author, projectId) {
  if (author && author === req.actorName) return true;
  if (hasGlobalScope(req) || canViewAllDaily(req)) return true;
  return Boolean(projectId) && isProjectOwner(req, projectId);
}

app.get(
  '/api/projects/:id/earned-value',
  route((req, res) => {
    assertProjectVisible(req, req.params.id);
    const date = parseDateInput(req.query.date, '统计日期') || toDateStr();
    const earned = projectEarnedValue(req.params.id, date);
    if (!earned) throw httpError(404, '项目不存在');
    res.json({ earned });
  })
);

app.get(
  '/api/projects/:id/earned-series',
  route((req, res) => {
    assertProjectVisible(req, req.params.id);
    const from = parseDateInput(req.query.from, '开始日期') || offsetDate(-29);
    const to = parseDateInput(req.query.to, '结束日期') || toDateStr();
    requireDateRange(from, to);
    res.json(projectSeries(req.params.id, from, to));
  })
);

app.get(
  '/api/projects/:id/cockpit',
  route((req, res) => {
    assertProjectVisible(req, req.params.id);
    const project = db
      .prepare(
        `SELECT p.*, r.expectedDate AS requirementExpectedDate
         FROM projects p LEFT JOIN requirements r ON r.id = p.requirementId WHERE p.id = ?`
      )
      .get(req.params.id);
    if (!project) throw httpError(404, '项目不存在');
    const date = toDateStr();
    const earned = projectEarnedValue(project.id, date);
    const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ? ORDER BY sortOrder, id').all(project.id);
    const leaves = leafTasks(tasks);
    const taskCompletions = projectTaskCompletions(project.id);
    const burnWindow = projectBurnWindow(project, leaves, taskCompletions.events, date);
    const burnSeries = projectSeries(project.id, burnWindow.from, burnWindow.to);
    const pendingAcceptances = db
      .prepare(
        `SELECT a.id, a.taskId, a.applicant, a.appliedAt, a.appliedAt AS appliedDate, t.title AS taskTitle, t.assignee,
                t.dod, t.deliverableType, t.deliverableUrl, t.bacHours, t.isCritical
         FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId
         WHERE a.result = 'pending' AND t.projectId = ?
         ORDER BY a.appliedAt`
      )
      .all(project.id)
      .map((row) => ({
        ...row,
        daysWaiting: Math.max(0, daysBetween(String(row.appliedAt).slice(0, 10), date))
      }));
    const alerts = listAlerts({ status: 'open', projectId: project.id });
    const todayReports = new Map(
      db
        .prepare("SELECT author, status, totalHours FROM dailyReports WHERE reportDate = ?")
        .all(date)
        .map((row) => [row.author, row])
    );
    const teamToday = [];
    const teamMap = new Map();
    leaves.forEach((task) => {
      const names = assigneesOf(task);
      names.forEach((name) => {
        if (!name) return;
        if (!teamMap.has(name)) {
          const report = todayReports.get(name);
          teamMap.set(name, {
            name,
            taskCount: 0,
            blockedCount: 0,
            remainingHours: 0,
            reportStatus: report?.status || null,
            reportHours: Number(report?.totalHours) || 0
          });
        }
        const entry = teamMap.get(name);
        entry.taskCount += 1;
        entry.remainingHours += Number(task.remainingHours) || 0;
        if (Number(task.blocked)) entry.blockedCount += 1;
      });
    });
    teamMap.forEach((entry) => teamToday.push({ ...entry, remainingHours: Math.round(entry.remainingHours * 10) / 10 }));
    teamToday.sort((a, b) => b.taskCount - a.taskCount || a.name.localeCompare(b.name));
    const series = projectSeries(project.id, offsetDate(-29), date);
    const projectView = viewProject(project, tasks, { health: computeProjectHealth(project.id) });
    res.json({
      project: projectView,
      date,
      metrics: rollupProject(tasks),
      earned,
      series,
      burnSeries,
      statusStats: {
        total: leaves.length,
        done: leaves.filter((task) => Number(task.confirmedProgress) >= 100).length,
        blocked: leaves.filter((task) => Number(task.blocked)).length,
        overdue: leaves.filter(
          (task) => task.dueDate && task.dueDate < date && Number(task.confirmedProgress) < 100
        ).length
      },
      taskCompletions,
      pendingAcceptances,
      alerts,
      teamToday
    });
  })
);

app.get(
  '/api/reviews',
  route((req, res) => {
    const date = parseDateInput(req.query.date, '审阅日期') || toDateStr();
    const projectId = Number(req.query.projectId) || null;
    if (projectId) assertProjectVisible(req, projectId);
    const board = reviewBoard(date, projectId);
    board.groups = visibleGroup(board.groups, req)
      .map((group) => {
        const items = group.items.filter((item) =>
          canReadReportContent(req, item.author, group.projectId)
        );
        const reports = group.reports.filter((report) =>
          canReadReportContent(req, report.author, group.projectId)
        );
        const nonProject = group.nonProject.filter((entry) =>
          canReadReportContent(req, entry.author, group.projectId)
        );
        const tempTasks = canReadReportContent(req, '', group.projectId) ? group.tempTasks : [];
        return {
          ...group,
          items,
          reports,
          nonProject,
          tempTasks,
          anomalyCount: items.filter((item) => item.isAnomaly).length + nonProject.length + tempTasks.length,
          pendingCount: items.filter((item) => !item.reviewResult || item.reviewResult === 'pending').length
        };
      })
      .filter((group) => group.items.length > 0 || group.nonProject.length > 0 || group.tempTasks.length > 0);
    board.summary = {
      projects: board.groups.length,
      items: board.groups.reduce((sum, group) => sum + group.items.length, 0),
      anomalies: board.groups.reduce((sum, group) => sum + group.anomalyCount, 0),
      pending: board.groups.reduce((sum, group) => sum + group.pendingCount, 0)
    };
    res.json(board);
  })
);

app.post(
  '/api/reviews/decision',
  route((req, res) => {
    const itemIds = Array.isArray(req.body?.itemIds) ? req.body.itemIds.map(Number).filter(Boolean) : [];
    if (!itemIds.length) throw httpError(400, '请选择要处理的条目');
    const rows = db
      .prepare(
        `SELECT i.id, i.projectId FROM dailyReportItems i
         WHERE i.id IN (${itemIds.map(() => '?').join(',')})`
      )
      .all(...itemIds);
    if (!rows.length) throw httpError(404, '条目不存在');
    const projectIds = [...new Set(rows.map((row) => row.projectId))];
    projectIds.forEach((projectId) => assertProjectReviewer(req, projectId));
    let result;
    try {
      result = decideReviewItems({
        itemIds,
        action: text(req.body?.action),
        comment: text(req.body?.comment),
        reviewer: req.actorName
      });
    } catch (error) {
      actionError(error);
    }
    res.json(result);
  })
);

app.get(
  '/api/temp-tasks',
  route((req, res) => {
    const projectId = Number(req.query.projectId) || null;
    if (projectId) assertProjectVisible(req, projectId);
    const list = listTempTasks({
      status: text(req.query.status) || 'pending',
      projectId
    }).filter((row) => {
      try {
        assertProjectVisible(req, row.projectId);
        return true;
      } catch {
        return false;
      }
    });
    res.json({ tempTasks: list });
  })
);

app.post(
  '/api/temp-tasks/:id/decision',
  route((req, res) => {
    const request = db.prepare('SELECT * FROM tempTaskRequests WHERE id = ?').get(req.params.id);
    if (!request) throw httpError(404, '临时任务不存在');
    assertProjectReviewer(req, request.projectId);
    const result = ['approved', 'rejected'].includes(req.body?.result) ? req.body.result : '';
    if (!result) throw httpError(400, '请选择通过或驳回');
    const note = text(req.body?.note);
    // 与前端校验对齐：驳回必须写明原因，否则通过率与基线归因都无法追溯
    if (result === 'rejected' && !note) throw httpError(400, '驳回临时任务需要填写原因');
    let decided;
    try {
      decided = decideTempTask(request.id, {
        result,
        note,
        reviewer: req.actorName
      });
    } catch (error) {
      actionError(error);
    }
    audit(req.actor, 'decide_temp_task', request.title, result === 'approved' ? '通过并追加基线' : '驳回并归入计划外工作');
    res.json(decided);
  })
);

app.get(
  '/api/baseline-changes',
  route((req, res) => {
    const projectId = Number(req.query.projectId) || null;
    if (projectId) assertProjectVisible(req, projectId);
    const list = listBaselineChanges({
      status: text(req.query.status) || 'pending',
      projectId
    }).filter((row) => {
      try {
        assertProjectVisible(req, row.projectId);
        return true;
      } catch {
        return false;
      }
    });
    res.json({ changes: list });
  })
);

app.post(
  '/api/baseline-changes',
  route((req, res) => {
    const projectId = Number(req.body?.projectId);
    if (!projectId) throw httpError(400, '请选择项目');
    assertProjectVisible(req, projectId);
    if (!isRealOwner(req, projectId)) assertPermission(req, 'project:settings');
    const taskId = Number(req.body?.taskId) || null;
    let id;
    try {
      id = createBaselineChange({
        projectId,
        taskId,
        reason: text(req.body?.reason),
        bacAfter: req.body?.bacAfter,
        remainingAfter: req.body?.remainingAfter ?? null,
        applicant: req.actorName
      });
    } catch (error) {
      actionError(error);
    }
    const change = db.prepare('SELECT * FROM baselineChanges WHERE id = ?').get(id);
    audit(req.actor, 'apply_baseline_change', `项目 ${projectId}`, `BAC ${change.bacBefore}h → ${change.bacAfter}h`);
    res.status(201).json({ change });
  })
);

app.post(
  '/api/baseline-changes/:id/decision',
  route((req, res) => {
    const change = db.prepare('SELECT * FROM baselineChanges WHERE id = ?').get(req.params.id);
    if (!change) throw httpError(404, '变更申请不存在');
    assertProjectVisible(req, change.projectId);
    if (!hasGlobalScope(req) && change.applicant === req.actorName) {
      throw httpError(403, '不能审批自己发起的基线变更');
    }
    assertPermission(req, 'project:change:decide');
    const result = ['approved', 'rejected'].includes(req.body?.result) ? req.body.result : '';
    if (!result) throw httpError(400, '请选择通过或驳回');
    const note = text(req.body?.note);
    // 与前端校验对齐：驳回必须写明原因，否则基线偏差无法归因
    if (result === 'rejected' && !note) throw httpError(400, '驳回基线变更需要填写原因');
    let decided;
    try {
      decided = decideBaselineChange(change.id, {
        result,
        note,
        approver: req.actorName
      });
    } catch (error) {
      actionError(error);
    }
    res.json(decided);
  })
);

/** 成员级预警只对本人可见；有团队口径或全局范围的人可看全员预警。项目预警仍按项目可见性。 */
function canReadAlert(req, row) {
  if (row.projectId) {
    try {
      assertProjectVisible(req, row.projectId);
      return true;
    } catch {
      return false;
    }
  }
  if (row.targetType === 'member') {
    if (hasGlobalScope(req) || can(req.actor, 'team:view') || canViewAllDaily(req)) {
      return true;
    }
    return row.memberName === req.actorName;
  }
  return true;
}

function visibleAlerts(req, query) {
  return listAlerts(query).filter((row) => canReadAlert(req, row));
}

function alertSummaryOf(rows) {
  const summary = { red: 0, yellow: 0, open: 0 };
  for (const row of rows) {
    if (row.status !== 'open' || Number(row.active) === 0) continue;
    summary.open += 1;
    if (row.level === 'red') summary.red += 1;
    else summary.yellow += 1;
  }
  return summary;
}

app.get(
  '/api/alerts',
  route((req, res) => {
    const projectId = Number(req.query.projectId) || null;
    if (projectId) assertProjectVisible(req, projectId);
    const alerts = visibleAlerts(req, {
      status: text(req.query.status) || 'open',
      projectId,
      level: text(req.query.level) || null
    });
    res.json({ alerts, summary: alertSummaryOf(visibleAlerts(req, { status: 'all' })) });
  })
);

app.get(
  '/api/alerts/summary',
  route((req, res) => {
    res.json(alertSummaryOf(visibleAlerts(req, { status: 'all' })));
  })
);

app.post(
  '/api/alerts/run',
  route((req, res) => {
    assertPermission(req, 'system:audit');
    const date = parseDateInput(req.body?.date, '评估日期') || toDateStr();
    const result = evaluateAlerts({ date });
    const managementCheckins = runManagementCheckinReminders({ date });
    audit(req.actor, 'run_alerts', date, `新建 ${result.created}，更新 ${result.updated}，升级 ${result.escalated}`);
    res.json({ ...result, managementCheckins });
  })
);

app.post(
  '/api/alerts/:id/handle',
  route((req, res) => {
    const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(req.params.id);
    if (!alert) throw httpError(404, '预警不存在');
    if (alert.projectId) {
      assertProjectVisible(req, alert.projectId);
      if (!isProjectOwner(req, alert.projectId)) assertPermission(req, 'project:task');
    } else if (alert.targetType === 'member') {
      const actor = db.prepare('SELECT id FROM systemUsers WHERE name = ?').get(req.actorName);
      if (!hasGlobalScope(req) && Number(actor?.id) !== Number(alert.targetId)) {
        throw httpError(403, '只能处理本人名下的预警');
      }
    }
    let result;
    try {
      result = handleAlert(alert.id, {
        action: text(req.body?.action),
        note: text(req.body?.note),
        actor: req.actorName
      });
    } catch (error) {
      actionError(error);
    }
    audit(req.actor, 'handle_alert', alert.title, `${result.status}${text(req.body?.note) ? `：${text(req.body?.note)}` : ''}`);
    res.json(result);
  })
);

app.patch(
  '/api/projects/:id',
  route((req, res) => {
    assertProjectPermission(req, req.params.id, 'project:settings');
    const project = requireWritableProject(req, '修改项目设置');
    const body = req.body || {};
    if (body.status !== undefined && body.status !== project.status) {
      throw httpError(
        409,
        project.status === 'planning'
          ? `项目需要通过「发起启动确认」并由全部任务责任人确认后进入进行中。${PROJECT_LAUNCH_HINT}`
          : `项目当前为「${PROJECT_STATUS[project.status]?.label || project.status}」，请使用详情页的状态操作（暂停 / 中止 / 完成）调整`
      );
    }
    const next = {
      name: body.name !== undefined ? text(body.name) : project.name,
      description: body.description !== undefined ? text(body.description) : project.description,
      goal: body.goal !== undefined ? text(body.goal) : project.goal,
      owner: body.owner !== undefined ? text(body.owner) || project.owner : project.owner,
      priority: ['P0', 'P1', 'P2', 'P3'].includes(body.priority) ? body.priority : project.priority
    };
    if (next.name.length < 2) throw httpError(400, '请填写项目名称');
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE projects SET name = ?, description = ?, goal = ?, owner = ?, priority = ?, updatedAt = ? WHERE id = ?`
    ).run(
      next.name,
      next.description,
      next.goal,
      next.owner,
      next.priority,
      now,
      project.id
    );
    // 日期由任务派生，统一重算（忽略 body.startDate/endDate）
    recalcProjectDates(project.id);
    const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
    res.json({
      project: viewProject(updated, allTasks().filter((task) => task.projectId === updated.id), {
        health: computeProjectHealth(updated.id)
      })
    });
  })
);

app.get(
  '/api/projects/attachments/:storedName',
  route((req, res, next) => {
    const storedName = text(req.params.storedName);
    if (!/^[A-Za-z0-9._-]+$/.test(storedName)) throw httpError(400, '项目文档标识不合法');
    // 凭存储名反查所属项目，再按项目可见性校验；不依赖存储名不可猜
    const target = db
      .prepare('SELECT id, documents FROM projects')
      .all()
      .map((row) => ({
        projectId: row.id,
        doc: projectDocRows({ documents: row.documents }).find((item) => item.docStored === storedName)
      }))
      .find((entry) => entry.doc);
    if (!target) throw httpError(404, '项目文档不存在');
    assertProjectVisible(req, target.projectId);
    const file = path.join(uploadsDir, storedName);
    if (!fs.existsSync(file)) throw httpError(404, '原始项目文档已不在服务器上');
    res.download(file, text(target.doc.docName) || storedName, (error) => {
      if (error) next(error);
    });
  })
);

app.post(
  '/api/projects/:id/documents',
  route((req, res) => {
    const project = requireWritableProject(req, '登记项目文档');
    const body = req.body || {};
    const title = text(body.title);
    if (title.length < 2) throw httpError(400, '请填写文档名称');
    if (title.length > 80) throw httpError(400, '文档名称不能超过 80 个字符');
    const kind = PROJECT_DOC_KINDS[body.kind] ? body.kind : '';
    if (!kind) throw httpError(400, '请选择文档类型');
    const url = normalizeDocUrl(body.url);
    const attachment = text(body.attachment?.name) ? storeAttachment(body.attachment, '项目文档') : null;
    if (!url && !attachment) throw httpError(400, '请上传项目文档或填写文档链接');

    const now = new Date().toISOString();
    const doc = {
      id: `doc-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      kind,
      title,
      url,
      docName: attachment ? attachment.name : '',
      docStored: attachment ? attachment.storedName : '',
      docSize: attachment ? attachment.size : 0,
      note: text(body.note),
      owner: req.actorName,
      createdAt: now
    };
    const documents = projectDocRows(project);
    documents.push(doc);
    db.prepare('UPDATE projects SET documents = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(documents),
      now,
      project.id
    );
    res.json({ document: doc, documents: projectPayload(req, project.id).documents });
  })
);

app.delete(
  '/api/projects/:id/documents/:docId',
  route((req, res) => {
    const project = requireWritableProject(req, '删除项目文档');
    const documents = projectDocRows(project);
    const kept = documents.filter((doc) => String(doc.id) !== req.params.docId);
    if (kept.length === documents.length) throw httpError(404, '项目文档不存在');
    const now = new Date().toISOString();
    db.prepare('UPDATE projects SET documents = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(kept),
      now,
      project.id
    );
    res.json({ documents: projectPayload(req, project.id).documents });
  })
);

app.get(
  '/api/projects/:id/launch-check',
  route((req, res) => {
    assertProjectPermission(req, req.params.id, 'project:settings');
    const project = requireEditableProject(req);
    assertInitiationApproved(project.id);
    const tasks = allTasks().filter((task) => task.projectId === project.id);
    const startup = startupState(project.id, req.actorName);
    const state = deriveProjectSubState(project);
    const hint =
      state.subState === 'startup_confirming'
        ? `启动确认未完成，仍有 ${startup.pending} 人待确认`
        : project.status === 'in_progress' && state.subState === 'running'
          ? '项目已启动，如需调整请发起项目变更'
          : project.status === 'planning'
            ? '完成日期核对后可发起启动确认'
            : '当前状态无需发起启动确认';
    res.json({
      project: projectWithContext(project, tasks),
      check: launchCheck(project, tasks),
      transitions: PROJECT_TRANSITIONS,
      startup,
      state: {
        ...state,
        canInitiate: project.status === 'planning' && !startup.active,
        hint
      }
    });
  })
);

app.post(
  '/api/projects/:id/launch',
  route((req, res) => {
    assertProjectPermission(req, req.params.id, 'project:settings');
    const project = requireEditableProject(req);
    assertInitiationApproved(project.id);
    const result = initiateProjectStartup(project, req.actorName);
    audit(
      req.actor,
      'initiate_project_startup',
      project.code,
      `发起启动确认（第 ${result.startup.round} 轮）· 邀请 ${result.ownerCount} 位任务责任人 · 通知 ${result.notified} 人`
    );
    if (result.autoConfirmed > 0) {
      audit(
        { name: project.owner },
        'auto_confirm_project_startup',
        project.code,
        `项目负责人 ${project.owner} 负责任务自动确认（${result.autoConfirmed} 条记录），无需手动操作`
      );
    }
    if (result.autoLaunched) {
      audit(
        req.actor,
        'startup_completed',
        project.code,
        `第 ${result.startup.round} 轮全部任务的负责人均为项目负责人，发起后直接完成启动，项目保持「进行中」`
      );
    }
    res.json({
      project: projectWithContext(
        db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id),
        allTasks().filter((task) => task.projectId === project.id)
      ),
      check: result.check,
      startup: result.startup,
      notified: result.notified,
      autoConfirmed: result.autoConfirmed,
      autoLaunched: result.autoLaunched
    });
  })
);

app.post(
  '/api/projects/:id/startup/confirm',
  route((req, res) => {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
    if (!project) throw httpError(404, '项目不存在');
    const result = confirmProjectStartup(project, req.actorName);
    audit(
      req.actor,
      'confirm_project_startup',
      project.code,
      result.launched
        ? `第 ${result.startup.round} 轮确认启动 · 全部任务责任人已确认，启动完成，项目保持「进行中」`
        : `第 ${result.startup.round} 轮确认启动 · 仍有 ${result.startup.pending} 位任务责任人待确认`
    );
    if (result.launched) {
      audit(
        req.actor,
        'startup_completed',
        project.code,
        `第 ${result.startup.round} 轮最后一位任务责任人确认后启动完成，项目保持「进行中」并锁定周期`
      );
    }
    res.json({
      ...result,
      project: projectWithContext(
        db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id),
        allTasks().filter((task) => task.projectId === project.id)
      )
    });
  })
);

app.post(
  '/api/projects/:id/startup/reject',
  route((req, res) => {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
    if (!project) throw httpError(404, '项目不存在');
    const result = rejectProjectStartup(project, req.actorName, req.body?.comment);
    audit(
      req.actor,
      'reject_project_startup',
      project.code,
      `第 ${result.startup.round} 轮拒绝启动 · 原因：${text(req.body?.comment)} · 通知项目负责人`
    );
    audit(
      req.actor,
      'project_status_rollback',
      project.code,
      `第 ${result.startup.round} 轮拒绝启动，项目状态由「进行中」回退为「规划中」，本轮待确认记录已清空`
    );
    res.json({
      ...result,
      project: projectWithContext(
        db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id),
        allTasks().filter((task) => task.projectId === project.id)
      )
    });
  })
);

app.post(
  '/api/projects/:id/startup/remind',
  route((req, res) => {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
    if (!project) throw httpError(404, '项目不存在');
    assertProjectVisible(req, project.id);
    const startup = startupState(project.id, req.actorName);
    if (!startup.active) throw httpError(400, '当前没有待确认的启动确认节点，无法提醒');
    if (!startup.initiator) throw httpError(403, '本轮启动确认未留下发起人留痕，无法确认提醒权限');
    if (startup.initiator !== req.actorName) {
      throw httpError(403, `只有本轮启动确认发起人「${startup.initiator}」可以提醒待确认人`);
    }
    const owner = text(req.body?.ownerName);
    const pending = startup.records.find((record) => record.ownerName === owner && record.status === 'pending');
    if (!pending) throw httpError(400, `「${owner}」不在本轮待确认名单中`);
    if (owner === req.actorName) throw httpError(400, '不能提醒自己，请直接确认启动');

    const scopeKey = `startup:${project.id}:${startup.round}:${owner}`;
    assertRemindAllowed(scopeKey, `「${owner}」`);
    const now = new Date().toISOString();
    const results = dispatchNotification({
      recipients: [owner],
      channels: req.body?.channels,
      kind: 'project_startup_remind',
      title: `启动确认提醒：${project.name} ${project.code}`,
      body: `${req.actorName} 提醒你完成第 ${startup.round} 轮启动确认${
        pending.taskTitle ? `（任务：${pending.taskTitle}）` : ''
      }，请在项目详情「当前状态」中确认。`,
      sender: req.actorName,
      link: `/projects/${project.id}`,
      createdAt: now
    });
    const summary = channelSummary(results);
    markReminded(scopeKey, now);
    audit(
      req.actor,
      'remind_project_startup',
      project.code,
      `第 ${startup.round} 轮提醒 ${owner} 完成启动确认 · 站内 ${summary.delivered} 人${
        summary.note ? ` · ${summary.note}` : ''
      }`
    );
    res.json({
      ownerName: owner,
      notified: summary.delivered,
      channels: results,
      pendingChannels: summary.pendingChannels,
      message: `已提醒 ${owner}`
    });
  })
);

app.post(
  '/api/projects/:id/startup/withdraw',
  route((req, res) => {
    assertProjectPermission(req, req.params.id, 'project:settings');
    const project = requireEditableProject(req);
    const result = withdrawProjectStartup(project, req.actorName);
    audit(
      req.actor,
      'withdraw_project_startup',
      project.code,
      `第 ${result.startup.round} 轮撤回启动确认 · 通知 ${result.notified} 位待确认责任人`
    );
    audit(
      req.actor,
      'project_status_rollback',
      project.code,
      `第 ${result.startup.round} 轮撤回启动确认，项目状态由「进行中」回退为「规划中」，本轮待确认记录已清空`
    );
    res.json({
      ...result,
      project: projectWithContext(
        db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id),
        allTasks().filter((task) => task.projectId === project.id)
      )
    });
  })
);

app.post(
  '/api/projects/:id/status',
  route(() => {
    // P2a：旧入口永久退场，统一指向 transition；不再以 405 让前端猜
    throw httpError(410, '项目状态已统一到 POST /api/projects/:id/transition，请按服务端下发的 actions 调用', {
      code: 'PROJECT_STATUS_GONE',
      details: { useTransition: '/api/projects/:id/transition' }
    });
  })
);

/** 读取项目并校验可管理入口（状态机统一入口） */
function projectForTransition(req) {
  if (!p2Flag('state')) {
    throw httpError(503, '项目状态机已关闭（PMS_P2_STATE=0）', { code: 'P2_STATE_DISABLED' });
  }
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  assertProjectVisible(req, project.id);
  return project;
}

app.post(
  '/api/projects/:id/transition',
  route((req, res) => {
    const project = projectForTransition(req);
    const action = String(req.body?.action || '');
    // P2a 修复：直接动作的状态、version、审计与事件同一事务；审计失败整体回滚
    const transactional = ['pause', 'resume'].includes(action);
    if (transactional) db.exec('BEGIN IMMEDIATE');
    try {
      const result = executeTransition(req, project, req.body || {}, {
        createChange: (request, target, input) =>
          submitProjectChange(request, target, {
            body: {
              ...(input.body || {}),
              reason: input.reason,
              items: input.items,
              notifiers: input.body?.notifiers
            },
            allowDefaultChain: true
          })
      });
      if (transactional) db.exec('COMMIT');
      res.status(result.httpStatus).json({
        ...result.body,
        transitions: projectTransitions(req, db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id))
      });
    } catch (error) {
      if (transactional) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* 保留原始错误 */
        }
      }
      throw error;
    }
  })
);

app.get(
  '/api/projects/:id/transitions',
  route((req, res) => {
    const project = projectForTransition(req);
    res.json(projectTransitions(req, project));
  })
);

app.post(
  '/api/projects/:id/close-check',
  route((req, res) => {
    const project = projectForTransition(req);
    res.json({ ...closeCheck(project.id), capabilities: projectCapabilities(req, project) });
  })
);

/** P2b：里程碑与点检；管理动作限负责人或 project:settings */
function milestoneManageAllowed(req, project) {
  return isRealOwner(req, project.id) || can(req.actor, 'project:settings');
}

function milestoneProject(req) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  return project;
}

// P2c 部门看板：关闭 PMS_P2_BOARD 后整体 404，已有点检数据保留
app.use('/api/board', (req, res, next) => {
  if (p2Flag('board')) return next();
  next(httpError(404, '部门看板已关闭', { code: 'P2_BOARD_DISABLED' }));
});
app.use('/api/management-checkins', (req, res, next) => {
  if (p2Flag('board')) return next();
  next(httpError(404, '双周点检已关闭', { code: 'P2_BOARD_DISABLED' }));
});

app.get(
  '/api/board/departments/:departmentId',
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildDepartmentBoard(req, req.params.departmentId, req.query));
  })
);

app.get(
  '/api/board/departments/:departmentId/projects/:projectId',
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      buildBoardProjectDrill(req, req.params.departmentId, req.params.projectId, {
        includeSub: String(req.query.includeSub ?? '1') !== '0'
      })
    );
  })
);

app.get(
  '/api/board/departments/:departmentId/checkins',
  route((req, res) => {
    const access = resolveBoardScope(req, req.params.departmentId, {
      includeSub: String(req.query.includeSub ?? '1') !== '0'
    });
    res.json(
      getManagementCheckins({
        departmentId: access.department.id,
        projectId: req.query.projectId || null,
        periodStart: req.query.periodStart || null,
        page: req.query.page,
        size: req.query.size
      })
    );
  })
);

app.get(
  '/api/board/departments/:departmentId/export',
  route((req, res) => {
    const result = exportDepartmentBoard(req, req.params.departmentId, req.query);
    const file = `board-${result.board.department.name}-${toDateStr().replace(/-/g, '')}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file)}`);
    res.send(result.body);
  })
);

app.get(
  '/api/management-checkins',
  route((req, res) => {
    if (!req.query.departmentId) {
      throw httpError(400, '请指定部门', { code: 'INVALID_ARGUMENT', field: 'departmentId' });
    }
    const access = resolveBoardScope(req, req.query.departmentId, {
      includeSub: String(req.query.includeSub ?? '1') !== '0'
    });
    res.json(
      getManagementCheckins({
        departmentId: access.department.id,
        projectId: req.query.projectId || null,
        periodStart: req.query.periodStart || null,
        page: req.query.page,
        size: req.query.size
      })
    );
  })
);

app.post(
  '/api/management-checkins',
  route((req, res) => {
    res.status(201).json(createManagementCheckin(req, req.body || {}));
  })
);

// P2d 可追溯链路：关闭 PMS_P2_TRACE 后新入口整体 404，已产生的数据保留
app.use('/api/entities', (req, res, next) => {
  if (p2Flag('trace')) return next();
  next(httpError(404, '可追溯链路已关闭', { code: 'P2_TRACE_DISABLED' }));
});
app.use('/api/projects/:id/requirements', (req, res, next) => {
  if (p2Flag('trace')) return next();
  next(httpError(404, '可追溯链路已关闭', { code: 'P2_TRACE_DISABLED' }));
});

app.get(
  '/api/entities/:type/:id/links',
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildEntityLinks(req, req.params.type, req.params.id, req.query));
  })
);

app.post(
  '/api/entities/:type/:id/links',
  route((req, res) => {
    res.status(201).json({
      link: createEntityLink(req, req.params.type, req.params.id, req.body || {})
    });
  })
);

app.delete(
  '/api/entities/:type/:id/links/:linkId',
  route((req, res) => {
    deleteEntityLink(req, req.params.type, req.params.id, req.params.linkId);
    res.status(204).end();
  })
);

app.get(
  '/api/projects/:id/requirements',
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(listProjectRequirements(req, req.params.id));
  })
);

app.post(
  '/api/projects/:id/requirements',
  route((req, res) => {
    res.status(201).json({ link: addProjectRequirement(req, req.params.id, req.body || {}) });
  })
);

app.delete(
  '/api/projects/:id/requirements/:requirementId',
  route((req, res) => {
    removeProjectRequirement(req, req.params.id, req.params.requirementId);
    res.status(204).end();
  })
);

// P2 回滚开关：关闭后新入口整体不可用，已产生的数据保留
app.use('/api/projects/:id/milestones', (req, res, next) => {
  if (p2Flag('milestone')) return next();
  next(httpError(404, '里程碑功能已关闭', { code: 'P2_MILESTONE_DISABLED' }));
});
app.use('/api/projects/:id/status-updates', (req, res, next) => {
  if (p2Flag('milestone')) return next();
  next(httpError(404, '项目周状态功能已关闭', { code: 'P2_MILESTONE_DISABLED' }));
});

function assertMilestoneManage(req, project) {
  if (milestoneManageAllowed(req, project)) return;
  throw httpError(403, '只有项目负责人或具备项目设置权限的角色可以维护里程碑', { code: 'FORBIDDEN' });
}

function serviceContext(req) {
  return {
    actor: req.actorName,
    actorId: req.user?.id ?? null,
    requestId: req.auditContext?.requestId || '',
    ip: req.auditContext?.ip || ''
  };
}

app.get(
  '/api/projects/:id/milestones',
  route((req, res) => {
    res.json(listMilestones(req.params.id));
  })
);

app.post(
  '/api/projects/:id/milestones/derive',
  route((req, res) => {
    const project = milestoneProject(req);
    assertMilestoneManage(req, project);
    res.json(deriveMilestones(project.id, serviceContext(req)));
  })
);

app.post(
  '/api/projects/:id/milestones',
  route((req, res) => {
    const project = milestoneProject(req);
    assertMilestoneManage(req, project);
    res.status(201).json({ milestone: createMilestone(project.id, req.body || {}, serviceContext(req)) });
  })
);

app.patch(
  '/api/projects/:id/milestones/:milestoneId',
  route((req, res) => {
    const project = milestoneProject(req);
    assertMilestoneManage(req, project);
    res.json({ milestone: updateMilestone(project.id, req.params.milestoneId, req.body || {}, serviceContext(req)) });
  })
);

app.delete(
  '/api/projects/:id/milestones/:milestoneId',
  route((req, res) => {
    const project = milestoneProject(req);
    assertMilestoneManage(req, project);
    res.json(deleteMilestone(project.id, req.params.milestoneId, serviceContext(req)));
  })
);

app.get(
  '/api/projects/:id/milestones/:milestoneId/checkpoints',
  route((req, res) => {
    res.json(
      listCheckpoints(req.params.id, req.params.milestoneId, {
        page: Number(req.query.page) || 1,
        size: Number(req.query.size) || 20
      })
    );
  })
);

app.post(
  '/api/projects/:id/milestones/:milestoneId/checkpoints',
  route((req, res) => {
    const project = milestoneProject(req);
    assertMilestoneManage(req, project);
    res.status(201).json(appendCheckpoint(project.id, req.params.milestoneId, req.body || {}, serviceContext(req)));
  })
);

/** P2b：项目周状态（一句话叙事，不覆盖健康分） */
function statusUpdateAllowed(req, project) {
  if (milestoneManageAllowed(req, project)) return true;
  return Boolean(
    db
      .prepare("SELECT 1 FROM projectMembers WHERE projectId = ? AND userName = ? AND role = 'manager'")
      .get(Number(project.id), req.actorName)
  );
}

app.get(
  '/api/projects/:id/status-updates',
  route((req, res) => {
    res.json(
      getStatusUpdates(req.params.id, {
        scope: req.query.scope === 'history' ? 'history' : 'latest',
        page: Number(req.query.page) || 1,
        size: Number(req.query.size) || 10
      })
    );
  })
);

app.post(
  '/api/projects/:id/status-updates',
  route((req, res) => {
    const project = milestoneProject(req);
    if (!statusUpdateAllowed(req, project)) {
      throw httpError(403, '只有项目负责人、项目经理或具备项目设置权限的角色可以更新周状态', { code: 'FORBIDDEN' });
    }
    res.json(upsertStatusUpdate(project.id, req.body || {}, serviceContext(req)));
  })
);

app.post(
  '/api/projects/:id/tasks',
  route((req, res) => {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
    if (!project) throw httpError(404, '项目不存在');
    const body = req.body || {};
    let parentId = body.parentId ? Number(body.parentId) : null;
    let parent = null;
    if (parentId) {
      parent = db.prepare('SELECT * FROM tasks WHERE id = ?').get(parentId);
      if (!parent || parent.projectId !== project.id) throw httpError(400, '父任务不存在');
    }
    // 拆分（新增）子任务：父任务负责人或项目负责人可操作；新增一级任务仍限项目负责人
    if (parentId) {
      if (!isTaskAssignee(parent, req.actorName) && !isProjectOwner(req, project.id)) {
        assertPermission(req, 'project:task');
        throw httpError(403, '只有任务负责人或项目负责人可以拆分任务');
      }
    } else {
      assertProjectPermission(req, project.id, 'project:task');
      assertProjectOwned(req, project.id);
    }
    assertProjectWritable(project, '新增任务');
    if (isTaskStructureLocked(project)) throw httpError(409, LOCK_PROJECT_HINT);
    const title = text(body.title);
    if (!title) throw httpError(400, '请填写任务名称');

    if (parentId) {
      if (parent.parentId) throw httpError(400, '任务分解最多支持两级');
      if (parent.progress > 0) {
        throw httpError(409, '已有进度的任务不能再添加子任务，请新建一个父级任务');
      }
    }

    const savepoint = db.prepare(
      `INSERT INTO tasks
       (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate,
        progress, status, blocked, blocker, sortOrder, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'todo', 0, '', ?, ?, ?)`
    );
    const maxOrder = db
      .prepare('SELECT COALESCE(MAX(sortOrder), 0) AS value FROM tasks WHERE projectId = ?')
      .get(project.id).value;
    const now = new Date().toISOString();
    const dueDate = parseDateInput(body.dueDate, '截止日期');
    const startDate = parseDateInput(body.startDate, '开始日期');
    requireDateRange(startDate, dueDate);
    const owners = (() => {
      const parsed = taskAssignees(body);
      // 拆解子任务未填责任人时，默认操作人本人；一级任务保持原有「未分配」行为
      if (parentId && !safeJson(parsed.assignees, []).length) {
        return taskAssignees({ assignee: req.actorName, assignees: [req.actorName] });
      }
      return parsed;
    })();
    const result = savepoint.run(
      project.id,
      parentId,
      title,
      text(body.description),
      owners.assignee,
      owners.assignees,
      ['P0', 'P1', 'P2', 'P3'].includes(body.priority) ? body.priority : project.priority,
      Number(body.estimateDays) > 0 ? Number(body.estimateDays) : 1,
      startDate,
      dueDate,
      maxOrder + 1,
      now,
      now
    );

    recalcTaskDatesForProject(project.id);
    recalcProjectDates(project.id);
    saveTaskWorkSetup(Number(result.lastInsertRowid), body, owners, { create: true });
    const task = taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(result.lastInsertRowid));
    notifyTeam(safeJson(owners.assignees, []), {
      kind: 'task_assigned',
      title: `新任务：${project.name} · ${title}`,
      body: `${req.actorName} 把你设为该任务的责任人${dueDate ? `，截止 ${dueDate}` : ''}，请在日报中填报进度。`,
      recipient: '',
      sender: req.actorName,
      link: `/projects/${project.id}`
    });
    emitActivity({
      scopeType: 'project',
      scopeId: String(project.id),
      projectId: project.id,
      type: 'task.created',
      actor: req.actorName,
      actorType: 'user',
      payload: {
        taskId: task.id,
        title,
        name: title,
        summary: `新建任务「${title}」`,
        assignee: owners.assignee || '',
        parentId: parentId || null
      },
      createdAt: now
    });
    res.status(201).json({ task });
  })
);

app.patch(
  '/api/tasks/:id',
  route((req, res) => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
    if (!task) throw httpError(404, '任务不存在');
    const taskProject = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.projectId);
    if (!taskProject) throw httpError(404, '项目不存在');
    // 启动确认进行中，任务责任人可以不依赖「项目负责人」身份修改自己任务的业务字段；
    // 项目负责人仍走原有权限口径（可改责任人、可新增/删除任务）。
    const ownerScope = isProjectOwner(req, task.projectId);
    const assigneeScope = isTaskAssignee(task, req.actorName);
    const startupEdit = isStartupTaskEditor(task, taskProject, req.actorName) && !ownerScope;
    if (!startupEdit && !ownerScope && !assigneeScope) {
      assertPermission(req, 'project:task');
      throw httpError(403, '只有项目负责人或任务责任人可以编辑该任务');
    }
    assertProjectWritable(taskProject, '编辑任务');
    const body = req.body || {};
    if (taskProject.baselineLockedAt) {
      const estimateChanged =
        body.estimateDays !== undefined && Number(body.estimateDays) > 0 && Number(body.estimateDays) !== Number(task.estimateDays);
      const bacChanged =
        body.bacHours !== undefined && Number(body.bacHours) > 0 && Number(body.bacHours) !== Number(task.bacHours);
      const startChanged =
        body.startDate !== undefined && parseDateInput(body.startDate, '开始日期') !== task.startDate;
      const dueChanged =
        body.dueDate !== undefined && parseDateInput(body.dueDate, '截止日期') !== task.dueDate;
      if (estimateChanged || bacChanged || startChanged || dueChanged) {
        throw httpError(409, '项目基线已锁定，调整工期、BAC 或计划日期请发起项目变更');
      }
    }
    const title = body.title !== undefined ? text(body.title) : task.title;
    if (!title) throw httpError(400, '请填写任务名称');
    const startDate = body.startDate !== undefined ? parseDateInput(body.startDate, '开始日期') : task.startDate;
    const dueDate = body.dueDate !== undefined ? parseDateInput(body.dueDate, '截止日期') : task.dueDate;
    requireDateRange(startDate, dueDate);
    const now = new Date().toISOString();
    const owners = taskAssignees(body, task);
    if (startupEdit) {
      const current = { assignee: task.assignee ?? null, set: new Set(assigneesOf(task)) };
      const nextSet = new Set(safeJson(owners.assignees, []));
      const sameSet =
        current.set.size === nextSet.size && Array.from(current.set).every((name) => nextSet.has(name));
      if ((owners.assignee ?? null) !== current.assignee || !sameSet) {
        throw httpError(403, '启动确认期间只能修改任务的标题、说明、优先级、工期与日期，不能调整责任人');
      }
    }
    db.prepare(
      `UPDATE tasks SET title = ?, description = ?, assignee = ?, assignees = ?, priority = ?, estimateDays = ?,
       startDate = ?, dueDate = ?, updatedAt = ? WHERE id = ?`
    ).run(
      title,
      body.description !== undefined ? text(body.description) : task.description,
      owners.assignee,
      owners.assignees,
      ['P0', 'P1', 'P2', 'P3'].includes(body.priority) ? body.priority : task.priority,
      Number(body.estimateDays) > 0 ? Number(body.estimateDays) : task.estimateDays,
      startDate,
      dueDate,
      now,
      task.id
    );
    recalcTaskDatesForProject(task.projectId);
    recalcProjectDates(task.projectId);
    // P2b：任务行内更新支持阻塞状态（进度仍由剩余工时/日报写回，不新增进度通道）
    if (body.blocked !== undefined) {
      const blocked = body.blocked ? 1 : 0;
      db.prepare('UPDATE tasks SET blocked = ?, blocker = ?, blockedAt = ?, updatedAt = ? WHERE id = ?').run(
        blocked,
        blocked ? text(body.blocker) : '',
        blocked ? now : null,
        now,
        task.id
      );
    }
    saveTaskWorkSetup(task.id, body, owners);
    // P2b 评审：叶子任务可挂到手工里程碑，挂载变更写事件，进度仍只读
    if (body.milestoneId !== undefined) {
      const raw = body.milestoneId === null || body.milestoneId === '' ? null : Number(body.milestoneId);
      let milestone = null;
      if (raw) {
        milestone = db
          .prepare('SELECT * FROM projectMilestones WHERE id = ? AND projectId = ?')
          .get(raw, task.projectId);
        if (!milestone) throw httpError(404, '里程碑不存在', { code: 'MILESTONE_NOT_FOUND' });
        if (milestone.status === 'cancelled') {
          throw httpError(409, '里程碑已取消，不能挂载任务', { code: 'MILESTONE_CANCELLED' });
        }
        const childCount = Number(
          db.prepare('SELECT COUNT(*) AS count FROM tasks WHERE parentId = ?').get(task.id).count
        );
        if (childCount) {
          throw httpError(409, '只有叶子任务可以挂到里程碑', { code: 'MILESTONE_TASK_NOT_LEAF' });
        }
      }
      if ((task.milestoneId ?? null) !== raw) {
        db.prepare('UPDATE tasks SET milestoneId = ?, updatedAt = ? WHERE id = ?').run(raw, now, task.id);
        emitActivity({
          scopeType: 'project',
          scopeId: String(task.projectId),
          projectId: task.projectId,
          type: raw ? 'milestone.task_linked' : 'milestone.task_unlinked',
          actor: req.actorName,
          actorType: 'user',
          payload: { taskId: task.id, milestoneId: raw, before: task.milestoneId ?? null },
          createdAt: now
        });
      }
    }
    // P2b：一级任务的名称/日期同步到派生里程碑（已达成/已关闭的不动）
    if (!task.parentId) {
      const synced = db
        .prepare(
          `UPDATE projectMilestones
             SET name = ?, dueDate = ?, baselineDate = COALESCE(baselineDate, ?), weight = ?, updatedAt = ?
           WHERE projectId = ? AND derivedTaskId = ? AND status NOT IN ('achieved', 'cancelled')`
        )
        .run(title, dueDate, dueDate, Number(db.prepare('SELECT bacHours FROM tasks WHERE id = ?').get(task.id).bacHours) || 0, now, task.projectId, task.id);
      if (Number(synced.changes)) {
        emitActivity({
          scopeType: 'project',
          scopeId: String(task.projectId),
          projectId: task.projectId,
          type: 'milestone.updated',
          actor: req.actorName,
          actorType: 'user',
          payload: { milestoneTaskId: task.id, name: title, dueDate, source: 'derived', syncedFromTask: true }
        });
      }
    }
    const before = assigneesOf(task);
    const after = safeJson(owners.assignees, []);
    const added = after.filter((name) => !before.includes(name));
    if (added.length) {
      const taskProject = db.prepare('SELECT name FROM projects WHERE id = ?').get(task.projectId);
      notifyTeam(added, {
        kind: 'task_assigned',
        title: `任务责任人更新：${taskProject?.name ?? '项目'} · ${title}`,
        body: `${req.actorName} 把你加入该任务的责任人${dueDate ? `，截止 ${dueDate}` : ''}。`,
        sender: req.actorName,
        link: `/projects/${task.projectId}`
      });
    }
    emitActivity({
      scopeType: 'project',
      scopeId: String(task.projectId),
      projectId: task.projectId,
      type: 'task.updated',
      actor: req.actorName,
      actorType: 'user',
      payload: {
        taskId: task.id,
        title,
        name: title,
        summary: `更新任务「${title}」`,
        blocked: body.blocked !== undefined ? Boolean(body.blocked) : Boolean(task.blocked)
      },
      createdAt: now
    });
    res.json({ task: taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id)) });
  })
);

app.delete(
  '/api/tasks/:id',
  route((req, res) => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
    if (!task) throw httpError(404, '任务不存在');
    assertProjectPermission(req, task.projectId, 'project:task');
    assertProjectOwned(req, task.projectId);
    const taskProject = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.projectId);
    if (taskProject) {
      assertProjectWritable(taskProject, '删除任务');
      if (isTaskStructureLocked(taskProject)) throw httpError(409, LOCK_PROJECT_HINT);
    }
    const children = db.prepare('SELECT COUNT(*) AS count FROM tasks WHERE parentId = ?').get(task.id).count;
    if (children > 0) throw httpError(409, '请先删除该任务下的子任务');
    // P2b：派生任务删除时同步里程碑——无点检硬删，有点检/已达成转 cancelled
    const derived = db
      .prepare('SELECT * FROM projectMilestones WHERE projectId = ? AND derivedTaskId = ?')
      .get(task.projectId, task.id);
    if (derived) {
      const checkpoints = db
        .prepare('SELECT COUNT(*) AS count FROM milestoneCheckpoints WHERE milestoneId = ?')
        .get(derived.id).count;
      if (checkpoints > 0 || derived.status === 'achieved') {
        db.prepare("UPDATE projectMilestones SET status = 'cancelled', updatedAt = ? WHERE id = ?").run(
          new Date().toISOString(),
          derived.id
        );
      } else {
        db.prepare('DELETE FROM projectMilestones WHERE id = ?').run(derived.id);
      }
      emitActivity({
        scopeType: 'project',
        scopeId: String(task.projectId),
        projectId: task.projectId,
        type: 'milestone.cancelled',
        actor: req.actorName,
        actorType: 'user',
        payload: { milestoneId: derived.id, name: derived.name, dueDate: derived.dueDate, source: 'derived', reason: 'task_deleted' }
      });
    }
    db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
    recalcTaskDatesForProject(task.projectId);
    recalcProjectDates(task.projectId);
    emitActivity({
      scopeType: 'project',
      scopeId: String(task.projectId),
      projectId: task.projectId,
      type: 'task.deleted',
      actor: req.actorName,
      actorType: 'user',
      payload: { taskId: task.id, title: task.title, name: task.title, summary: `删除任务「${task.title}」` }
    });
    res.json({ ok: true });
  })
);

/** MCP 契约：任务详情（只读） */
app.get(
  '/api/tasks/:id',
  route((req, res) => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(req.params.id));
    if (!task) throw httpError(404, '任务不存在');
    requireProjectVisible(req, task.projectId);
    const project = db
      .prepare('SELECT id, code, name, status, owner FROM projects WHERE id = ?')
      .get(task.projectId);
    // 契约 §4.1 get_task：任务字段 + 里程碑 + 验收状态 + 最近日报
    const milestones = listMilestones(task.projectId).items.filter(
      (item) => Number(item.derivedTaskId) === Number(task.id)
    );
    const acceptance =
      db.prepare('SELECT * FROM taskAcceptances WHERE taskId = ? ORDER BY id DESC LIMIT 1').get(task.id) ?? null;
    const recentDailyReports = db
      .prepare(
        `SELECT i.id, i.reportId, i.progressBefore, i.progressAfter, i.note, i.blocker, i.completed, i.createdAt,
                r.reportDate, r.author
         FROM dailyReportItems i JOIN dailyReports r ON r.id = i.reportId
         WHERE i.taskId = ? ORDER BY i.id DESC LIMIT 3`
      )
      .all(task.id);
    res.json({
      task: taskView(task),
      project: project || null,
      milestones,
      acceptance,
      recentDailyReports
    });
  })
);

/**
 * MCP 契约：任务进度写入（剩余工作 + 状态），复用 work-progress 的 recompute 服务。
 * 禁止写入 0 剩余/完成态：完成必须走验收/完成申请，MCP 只做「有变化才更新」。
 */
app.patch(
  '/api/tasks/:id/progress',
  route((req, res) => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(req.params.id));
    if (!task) throw httpError(404, '任务不存在');
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.projectId);
    if (!project) throw httpError(404, '项目不存在');
    requireProjectVisible(req, task.projectId);
    const ownerScope = isProjectOwner(req, task.projectId);
    const assigneeScope = isTaskAssignee(task, req.actorName);
    if (!ownerScope && !assigneeScope) {
      throw httpError(403, '只有项目负责人或任务责任人可以更新任务进度', {
        code: 'TASK_PROGRESS_FORBIDDEN'
      });
    }
    assertProjectWritable(project, '更新任务进度');
    // 契约 §6.2：存在待处理验收时禁止再写进度，避免验收前后进度互相覆盖
    const pendingAcceptance =
      task.acceptanceStatus === 'pending' ||
      Boolean(
        db
          .prepare("SELECT id FROM taskAcceptances WHERE taskId = ? AND result = 'pending' ORDER BY id DESC LIMIT 1")
          .get(task.id)
      );
    if (pendingAcceptance) {
      throw httpError(409, '任务存在待处理验收，验收完成前不能更新进度', {
        code: 'TASK_ACCEPTANCE_PENDING'
      });
    }
    const body = req.body || {};
    const remainingRaw = body.remainingHours;
    let remaining = null;
    if (remainingRaw !== undefined && remainingRaw !== null && String(remainingRaw).trim() !== '') {
      remaining = Number(remainingRaw);
      if (!Number.isFinite(remaining) || remaining < 0) {
        throw httpError(400, '剩余工作必须是大于 0 的数字', { code: 'VALIDATION_ERROR' });
      }
      if (remaining <= 0) {
        throw httpError(400, 'MCP 不能把任务写为 0 剩余/完成，请走完成申请与验收', {
          code: 'TASK_COMPLETION_FORBIDDEN'
        });
      }
    }
    const statusInput = text(body.status);
    if (statusInput && !['todo', 'in_progress', 'blocked'].includes(statusInput)) {
      throw httpError(400, 'MCP 只能写待开始/进行中/阻塞，完成需走验收', {
        code: 'TASK_COMPLETION_FORBIDDEN'
      });
    }
    if (remaining === null && !statusInput) {
      throw httpError(400, '请提供 remainingHours 或 status', { code: 'VALIDATION_ERROR' });
    }
    const now = new Date().toISOString();
    const note = text(body.note).slice(0, 200);
    const nextStatus = statusInput || (task.status === 'blocked' ? 'in_progress' : task.status || 'in_progress');
    const blocked = nextStatus === 'blocked' ? 1 : 0;
    const blocker = blocked ? note : '';
    db.prepare(
      `UPDATE tasks SET remainingHours = ?, status = ?, blocked = ?, blocker = ?, blockedAt = ?, updatedAt = ? WHERE id = ?`
    ).run(
      remaining === null ? task.remainingHours : remaining,
      nextStatus,
      blocked,
      blocker,
      blocked ? now : null,
      now,
      task.id
    );
    try {
      db.prepare(
        `INSERT INTO checkins (taskId, progress, previousProgress, note, blocker, author, createdAt, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'mcp')`
      ).run(
        task.id,
        Number(task.progress) || 0,
        Number(task.progress) || 0,
        note || `MCP 更新：剩余 ${remaining ?? task.remainingHours ?? '-'} 小时 / ${nextStatus}`,
        blocker,
        req.actorName,
        now
      );
    } catch {
      /* 流水写入失败不阻断进度更新 */
    }
    try {
      recomputeTask(task.id);
      recomputeProject(task.projectId);
    } catch {
      /* 重算失败由后续日报/看板任务兜底 */
    }
    const refreshed = taskView(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id));
    emitActivity({
      scopeType: 'project',
      scopeId: String(task.projectId),
      projectId: task.projectId,
      type: 'task.progress_updated',
      actor: req.actorName,
      actorType: 'user',
      payload: {
        taskId: task.id,
        name: task.title,
        summary: `MCP 更新任务「${task.title}」进度`,
        remainingHours: remaining ?? task.remainingHours,
        status: nextStatus,
        note
      }
    });
    auditWrite({
      ...contextOf(req),
      action: 'task_progress_updated',
      entityType: 'task',
      entityId: String(task.id),
      detail: `MCP 更新进度：剩余 ${remaining ?? task.remainingHours ?? '-'} 小时，状态 ${nextStatus}`,
      before: { remainingHours: task.remainingHours, status: task.status },
      after: { remainingHours: remaining ?? task.remainingHours, status: nextStatus }
    });
    res.json({ task: refreshed, expectedUpdatedAt: refreshed.updatedAt });
  })
);

// ---------------- Issues ----------------
app.get(
  '/api/issues',
  route((req, res) => {
    const status = text(req.query.status) || 'all';
    const q = text(req.query.q).toLowerCase();
    const projectId = req.query.projectId ? Number(req.query.projectId) : null;
    // S0-2：部门筛选与项目列表同口径，非全局档位不得跨部门查询
    const departmentId = assertDepartmentAllowed(req, req.query.departmentId);
    const verifier = text(req.query.verifier);
    const slaFilter = text(req.query.slaStatus);
    const overdueOnly = ['1', 'true', 'yes'].includes(String(req.query.overdue || '').toLowerCase());
    const allIssues = scopeIssues(req, issueRows().map(issueView));

    let issues = allIssues;
    if (status === 'active') {
      issues = issues.filter((issue) => ['open', 'in_progress', 'reopened'].includes(issue.status));
    } else if (status === 'pendingVerify') {
      issues = issues.filter((issue) => issue.status === 'resolved');
    } else if (status !== 'all') {
      issues = issues.filter((issue) => issue.status === status);
    }
    if (projectId) issues = issues.filter((issue) => issue.projectId === projectId);
    if (departmentId) issues = issues.filter((issue) => Number(issue.departmentId) === departmentId);
    if (verifier) issues = issues.filter((issue) => issue.verifier === verifier);
    if (slaFilter) issues = issues.filter((issue) => issue.slaStatus === slaFilter);
    if (overdueOnly) issues = issues.filter((issue) => issue.isOverdue);
    if (q) {
      issues = issues.filter((issue) =>
        [issue.title, issue.code, issue.description, issue.owner, issue.reporter, issue.verifier, issue.projectName]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }

    const statusRank = { open: 0, reopened: 1, in_progress: 2, resolved: 3, verified: 4, closed: 5 };
    const severityRank = { P0: 0, P1: 1, P2: 2, P3: 3 };
    issues = [...issues].sort((a, b) => {
      const rankDiff = (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9);
      if (rankDiff) return rankDiff;
      if (['open', 'in_progress', 'reopened'].includes(a.status)) {
        const severityDiff = (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9);
        if (severityDiff) return severityDiff;
        const dueDiff = (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31');
        if (dueDiff) return dueDiff;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });

    // 计数口径与工作台/看板/周报同源（契约 §7）
    const counts = issueCountsOf(allIssues);

    res.json({
      issues,
      counts,
      switches: p15Switches(),
      scopeNote: scopeHint(req, 'issue')
    });
  })
);

/** P1.5 SLA 汇总（契约 I8）：必须定义在 /api/issues/:id 之前 */
app.get(
  '/api/issues/sla/summary',
  route((req, res) => {
    const departmentId = assertDepartmentAllowed(req, req.query.departmentId);
    const projectId = req.query.projectId ? Number(req.query.projectId) : null;
    const severity = text(req.query.severity);
    let rows = scopeIssues(req, issueRows().map(issueView));
    if (departmentId) rows = rows.filter((issue) => Number(issue.departmentId) === departmentId);
    if (projectId) rows = rows.filter((issue) => issue.projectId === projectId);
    if (severity) rows = rows.filter((issue) => issue.severity === severity);
    res.json({ ...slaSummaryOf(rows), switches: p15Switches() });
  })
);

app.get(
  '/api/issues/:id',
  route((req, res) => {
    const issue = issueRows().find((item) => item.id === Number(req.params.id));
    if (!issue) throw httpError(404, 'Issue 不存在');
    assertIssueVisible(req, issue.id);
    // 备注与处理记录随详情一起返回，避免详情页再发请求；可见性已在上方校验。
    const view = issueView(issue);
    res.json({
      issue: view,
      notes: issueNotesView(issue.id),
      events: issueEventsView(issue.id),
      evidences: listIssueEvidences(issue.id),
      sla: slaView(issue),
      actions: issueActions(issue, req.actorName, req.actor),
      verifierOptions: testLeadsOf(issue.projectId),
      permissions: Object.fromEntries(
        ['issue:update', 'issue:verify', 'issue:close', 'issue:reopen'].map((key) => [key, can(req.actor, key)])
      ),
      switches: p15Switches()
    });
  })
);

/** P1.5 统一状态流转（契约 I5） */
app.post(
  '/api/issues/:id/transition',
  route((req, res) => {
    assertIssueFeatureEnabled();
    const issue = issueById(req.params.id);
    if (!issue) throw httpError(404, 'Issue 不存在');
    assertIssueVisible(req, issue.id);
    const body = req.body || {};
    const result = transitionIssue({
      issue,
      action: text(body.action),
      body,
      req,
      actorName: req.actorName
    });
    const fresh = issueRows().find((item) => item.id === issue.id);
    res.json({
      issue: issueView(fresh),
      applied: result.applied,
      effects: result.effects,
      actions: result.actions ?? issueActions(fresh, req.actorName, req.actor)
    });
  })
);

/** P1.5 证据上传（契约 I6）：JSON base64；multipart 由前端读取后转 base64 */
app.post(
  '/api/issues/:id/evidences',
  route((req, res) => {
    assertIssueFeatureEnabled();
    const issue = issueById(req.params.id);
    if (!issue) throw httpError(404, 'Issue 不存在');
    assertIssueVisible(req, issue.id);
    const result = addIssueEvidence({
      issue,
      actorName: req.actorName,
      actor: req.actor,
      body: req.body || {},
      req
    });
    res.status(201).json(result);
  })
);

/** P1.5 证据软删（契约 I7）：仅上传人/管理员 */
app.delete(
  '/api/issues/:id/evidences/:evidenceId',
  route((req, res) => {
    assertIssueFeatureEnabled();
    const issue = issueById(req.params.id);
    if (!issue) throw httpError(404, 'Issue 不存在');
    assertIssueVisible(req, issue.id);
    const result = deleteIssueEvidence({
      issue,
      evidenceId: req.params.evidenceId,
      actorName: req.actorName,
      actor: req.actor,
      req
    });
    res.json(result);
  })
);

app.post(
  '/api/issues',
  route((req, res) => {
    assertPermission(req, 'issue:create');
    const body = req.body || {};
    const title = text(body.title);
    if (title.length < 2) throw httpError(400, '请填写 Issue 标题');
    const description = text(body.description);
    if (!description) throw httpError(400, '请填写问题描述');

    let projectId = null;
    if (body.projectId) {
      projectId = Number(body.projectId);
      const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
      if (!project) throw httpError(404, '关联项目不存在');
      assertProjectVisible(req, projectId);
    }
    // 链路字段：只传任务时自动补项目；需求必须已关联项目；版本跨项目仅提示不阻断
    const links = validateIssueLinks(req, {
      projectId,
      requirementId: body.requirementId,
      taskId: body.taskId,
      softwareVersionId: body.softwareVersionId
    });
    projectId = links.projectId;

    const now = new Date().toISOString();
    const code = nextCode('issues', 'ISS', new Date().getFullYear());
    // 负责人：提交值优先；未提交时默认与提出人（当前会话用户）一致，避免 NOT NULL 字段为空。
    const owner = text(body.owner) || req.actorName;
    // 提出人固定取当前会话用户，作为后续「只有提出人能编辑」的判定依据。
    const reporter = req.actorName;
    const severity = ['P0', 'P1', 'P2', 'P3'].includes(body.severity) ? body.severity : 'P1';
    // P1.5：验证人默认项目 test_lead，无则提出人；开关关闭时不强制验证人
    const verifierInfo = p15Flag('issue')
      ? resolveVerifier({ projectId, reporter, owner, explicit: body.verifier })
      : { verifier: text(body.verifier) || reporter, verifierId: null, source: 'disabled' };
    const deadlines = computeSlaDeadlines({ createdAt: now, severity });
    const ownerId =
      db.prepare('SELECT id FROM systemUsers WHERE name = ?').get(owner)?.id ?? null;
    const result = db
      .prepare(
        `INSERT INTO issues
         (code, projectId, requirementId, taskId, softwareVersionId, title, description, type, severity, status, owner, ownerId,
          reporter, verifier, verifierId, dueDate, resolution, resolvedAt,
          responseDueAt, resolveDueAt, slaStatus, reopenCount, evidenceCount, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, '', NULL, ?, ?, 'ok', 0, 0, ?, ?)`
      )
      .run(
        code,
        projectId,
        links.requirementId,
        links.taskId,
        links.softwareVersionId,
        title,
        description,
        Object.keys(ISSUE_TYPES).includes(body.type) ? body.type : 'risk',
        severity,
        owner,
        ownerId,
        reporter,
        verifierInfo.verifier,
        verifierInfo.verifierId,
        parseDateInput(body.dueDate, '目标解决日期'),
        deadlines.responseDueAt,
        deadlines.resolveDueAt,
        now,
        now
      );
    if (links.requirementId || links.taskId || links.softwareVersionId) {
      emitActivity({
        scopeType: 'issue',
        scopeId: String(result.lastInsertRowid),
        projectId,
        type: 'issue.linked',
        actor: req.actorName,
        actorType: 'user',
        payload: {
          target: {
            type: links.requirementId ? 'requirement' : links.taskId ? 'task' : 'version',
            id: links.requirementId || links.taskId || links.softwareVersionId
          },
          requirementId: links.requirementId,
          taskId: links.taskId,
          softwareVersionId: links.softwareVersionId
        },
        createdAt: now
      });
      auditWrite({
        ...req.auditContext,
        action: 'link_issue_entity',
        entityType: 'issue',
        entityId: String(result.lastInsertRowid),
        detail: `创建时关联需求 ${links.requirementId || '-'} / 任务 ${links.taskId || '-'} / 版本 ${links.softwareVersionId || '-'}`
      });
    }

    const issue = issueRows().find((item) => item.id === Number(result.lastInsertRowid));
    logIssueEvent(Number(result.lastInsertRowid), req.actorName, 'create', {
      toValue: 'open',
      detail: title
    });
    dispatchNotification({
      recipients: [owner],
      channels: p15Flag('im') ? ['inbox', 'im'] : ['inbox'],
      kind: 'issue_assigned',
      title: `Issue 待处理：${code} ${title}`,
      body: `${req.actorName} 把该 Issue 指派给你（${severity}），请及时跟进。`,
      sender: req.actorName,
      link: `/issues/${Number(result.lastInsertRowid)}`,
      extra: {
        app: 'pms',
        event: 'issue_assigned',
        issue: {
          id: Number(result.lastInsertRowid),
          code,
          title,
          severity,
          status: 'open',
          url: `/issues/${Number(result.lastInsertRowid)}`
        }
      }
    });
    emitActivity({
      scopeType: 'project',
      scopeId: String(projectId || ''),
      projectId,
      type: 'issue.created',
      actor: req.actorName,
      actorType: 'user',
      payload: {
        issueId: Number(result.lastInsertRowid),
        code,
        title,
        name: title,
        summary: `提报 Issue ${code}「${title}」`,
        severity,
        owner
      },
      createdAt: now
    });
    res.status(201).json({ issue: issueView(issue) });
  })
);

app.patch(
  '/api/issues/:id',
  route((req, res) => {
    let existing = db.prepare('SELECT * FROM issues WHERE id = ?').get(req.params.id);
    if (!existing) throw httpError(404, 'Issue 不存在');
    assertIssueVisible(req, existing.id);
    const body = req.body || {};
    const p15On = p15Flag('issue');

    // P1.5 契约 D1/I4：旧 PATCH 的 status 保留一版兼容映射，内部走与 transition 相同的动作与校验。
    // 开关关闭时退回旧四态直接更新；非法迁移统一 409 ISSUE_STATUS_CONFLICT。
    const LEGACY_STATUS_ACTIONS = {
      open: { in_progress: 'start', closed: 'close' },
      reopened: { in_progress: 'start', closed: 'close' },
      in_progress: { resolved: 'resolve', closed: 'close' },
      resolved: { verified: 'verify', open: 'reopen', reopened: 'reopen' },
      verified: { closed: 'close', open: 'reopen', reopened: 'reopen' },
      closed: { open: 'reopen', reopened: 'reopen' }
    };
    const EDIT_FIELDS_FOR_STATUS = [
      'title',
      'description',
      'type',
      'severity',
      'projectId',
      'dueDate',
      'owner',
      'requirementId',
      'taskId',
      'softwareVersionId',
      'verifier'
    ];
    let legacyStatus = null;
    if (body.status !== undefined) {
      const target = text(body.status);
      if (!p15On) {
        // 开关关闭：保留旧四态，不经过 transition
        if (!['open', 'in_progress', 'resolved', 'closed'].includes(target)) {
          throw httpError(409, `不支持的目标状态「${target}」，可用 open/in_progress/resolved/closed`, {
            code: 'ISSUE_STATUS_CONFLICT'
          });
        }
        legacyStatus = target;
        delete body.status;
      } else if (target === existing.status) {
        delete body.status;
        if (!EDIT_FIELDS_FOR_STATUS.some((field) => body[field] !== undefined)) {
          return res.json({ issue: issueView(issueRows().find((item) => item.id === existing.id)), applied: false, actions: [] });
        }
      } else {
        const action = LEGACY_STATUS_ACTIONS[existing.status]?.[target];
        if (!action) {
          throw httpError(
            409,
            `不支持从「${existing.status}」直接改为「${target}」，请使用 /api/issues/:id/transition 与状态动作`,
            { code: 'ISSUE_STATUS_CONFLICT' }
          );
        }
        const result = transitionIssue({
          issue: existing,
          action,
          body: {
            ...body,
            reason: text(body.reason) || text(body.closeReason) || text(body.resolution)
          },
          req,
          actorName: req.actorName
        });
        existing = db.prepare('SELECT * FROM issues WHERE id = ?').get(existing.id);
        if (!EDIT_FIELDS_FOR_STATUS.some((field) => body[field] !== undefined)) {
          const fresh = issueRows().find((item) => item.id === existing.id);
          return res.json({ issue: issueView(fresh), applied: result.applied, actions: result.actions });
        }
        // 状态已由 transition 落库，后续只处理随附的信息字段，避免重复写状态/解决说明
        delete body.status;
        delete body.resolution;
        delete body.reason;
      }
    }

    // 字段级权限：提出人可编辑信息但不能改负责人；负责人只能改描述/严重度；
    // 改 owner/verifier 仅测试负责人或项目负责人。
    const INFO_FIELDS = [
      'title',
      'description',
      'type',
      'severity',
      'projectId',
      'dueDate',
      'requirementId',
      'taskId',
      'softwareVersionId'
    ];
    const ASSIGN_FIELDS = ['owner', 'verifier'];
    const OWNER_EDITABLE = ['description', 'severity'];
    const touchesInfo = INFO_FIELDS.some((field) => body[field] !== undefined);
    const touchesAssign = ASSIGN_FIELDS.some((field) => body[field] !== undefined);
    const ownerInput = text(body.owner);
    const touchesCollaboration = body.resolution !== undefined;
    const isReporter = req.actorName === existing.reporter;
    const isIssueOwner = req.actorName === existing.owner;
    const projectRow = existing.projectId
      ? db.prepare('SELECT owner FROM projects WHERE id = ?').get(existing.projectId)
      : null;
    const isTestLead = testLeadsOf(existing.projectId).includes(req.actorName);
    const isProjectOwner = Boolean(projectRow && projectRow.owner === req.actorName);
    const canAssign = isTestLead || isProjectOwner;
    const ownerTouchesBeyondEditable = INFO_FIELDS.some(
      (field) => body[field] !== undefined && !OWNER_EDITABLE.includes(field)
    );

    if (touchesAssign && !canAssign) {
      throw httpError(403, '只有测试负责人或项目负责人可以调整 Issue 负责人/验证人');
    }
    if (touchesInfo && !isReporter && !canAssign && !(isIssueOwner && !ownerTouchesBeyondEditable)) {
      throw httpError(
        403,
        isIssueOwner
          ? 'Issue 负责人只能修改描述与严重度，其他信息请由提出人、测试负责人或项目负责人修改'
          : `只有 Issue 提出人（${existing.reporter}）、测试负责人或项目负责人可以编辑 Issue 信息`
      );
    }
    if (touchesCollaboration) assertPermission(req, 'issue:update');

    const title = body.title !== undefined ? text(body.title) : existing.title;
    if (title.length < 2) throw httpError(400, '请填写 Issue 标题');
    const description = body.description !== undefined ? text(body.description) : existing.description;

    let projectId = existing.projectId;
    if (body.projectId !== undefined) {
      projectId = body.projectId === null || body.projectId === '' ? null : Number(body.projectId);
      if (projectId) {
        const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
        if (!project) throw httpError(404, '关联项目不存在');
        assertProjectVisible(req, projectId);
      }
    }

    const type = Object.keys(ISSUE_TYPES).includes(body.type) ? body.type : existing.type;
    const severity = ['P0', 'P1', 'P2', 'P3'].includes(body.severity) ? body.severity : existing.severity;
    // 状态：P1.5 开启时只能由 transition 落库；开关关闭时沿用旧四态直接更新。
    let status = existing.status;
    if (legacyStatus) status = legacyStatus;
    // 链路字段：与创建同一套校验；只改关联项时项目保持不变
    const links = validateIssueLinks(req, body, existing);
    projectId = links.projectId;
    // 负责人：提交值优先；未提交时保持原值，不随关联项目变化而覆盖。
    const owner = ownerInput || existing.owner;
    const ownerId =
      owner !== existing.owner
        ? db.prepare('SELECT id FROM systemUsers WHERE name = ?').get(owner)?.id ?? null
        : existing.ownerId ?? null;
    // 验证人转派：权限已在上方按 test_lead / 项目负责人收敛
    let verifier = existing.verifier || '';
    let verifierId = existing.verifierId ?? null;
    if (body.verifier !== undefined) {
      const project = existing.projectId
        ? db.prepare('SELECT owner FROM projects WHERE id = ?').get(existing.projectId)
        : null;
      const next = text(body.verifier);
      if (next && next !== verifier) {
        const user = db
          .prepare("SELECT id FROM systemUsers WHERE name = ? AND status = 'active'")
          .get(next);
        if (!user) throw httpError(400, `验证人「${next}」不存在或已停用`);
        const member =
          !existing.projectId ||
          Boolean(
            db
              .prepare('SELECT 1 FROM projectMembers WHERE projectId = ? AND userName = ?')
              .get(existing.projectId, next)
          ) ||
          project?.owner === next;
        if (!member) throw httpError(400, `验证人「${next}」不是该项目成员`);
        verifier = next;
        verifierId = Number(user.id);
      }
    }
    const dueDate =
      body.dueDate !== undefined ? parseDateInput(body.dueDate, '目标解决日期') : existing.dueDate;
    const resolution = body.resolution !== undefined ? text(body.resolution) : existing.resolution;
    if (!p15On && (status === 'resolved' || status === 'closed') && !resolution) {
      throw httpError(400, '请先填写解决说明，再关闭这个 Issue');
    }

    const now = new Date().toISOString();
    const settledStatuses = ['resolved', 'verified', 'closed'];
    const isSettled = settledStatuses.includes(status);
    const resolvedAt = isSettled ? existing.resolvedAt || now : null;
    // 严重度变化 → 重算 SLA 截止（以最近一次重开或创建时间为起点）
    let responseDueAt = existing.responseDueAt ?? null;
    let resolveDueAt = existing.resolveDueAt ?? null;
    if (severity !== existing.severity) {
      const deadlines = computeSlaDeadlines({
        createdAt: existing.createdAt,
        severity,
        from: existing.reopenedAt || existing.createdAt
      });
      responseDueAt = deadlines.responseDueAt;
      resolveDueAt = deadlines.resolveDueAt;
    }

    db.prepare(
      `UPDATE issues SET projectId = ?, requirementId = ?, taskId = ?, softwareVersionId = ?,
       title = ?, description = ?, type = ?, severity = ?, status = ?,
       owner = ?, ownerId = ?, verifier = ?, verifierId = ?, dueDate = ?, resolution = ?, resolvedAt = ?,
       responseDueAt = ?, resolveDueAt = ?, updatedAt = ? WHERE id = ?`
    ).run(
      projectId,
      links.requirementId,
      links.taskId,
      links.softwareVersionId,
      title,
      description,
      type,
      severity,
      status,
      owner,
      ownerId,
      verifier,
      verifierId,
      dueDate,
      resolution,
      resolvedAt,
      responseDueAt,
      resolveDueAt,
      now,
      existing.id
    );

    const issue = issueRows().find((item) => item.id === existing.id);

    // 处理记录：状态流转（含关闭/归档、重新打开）、解决说明、负责人与信息编辑都要留痕。
    const INFO_LABELS = {
      title: '标题',
      description: '描述',
      type: '类型',
      severity: '严重程度',
      projectId: '关联项目',
      dueDate: '目标解决日期',
      requirementId: '关联需求',
      taskId: '关联任务',
      softwareVersionId: '修复版本'
    };
    const infoChanges = [];
    if (title !== existing.title) infoChanges.push(INFO_LABELS.title);
    if (description !== existing.description) infoChanges.push(INFO_LABELS.description);
    if (type !== existing.type) infoChanges.push(INFO_LABELS.type);
    if (severity !== existing.severity) infoChanges.push(INFO_LABELS.severity);
    if (projectId !== existing.projectId) infoChanges.push(INFO_LABELS.projectId);
    if (dueDate !== existing.dueDate) infoChanges.push(INFO_LABELS.dueDate);
    if ((links.requirementId ?? null) !== (existing.requirementId ?? null)) infoChanges.push(INFO_LABELS.requirementId);
    if ((links.taskId ?? null) !== (existing.taskId ?? null)) infoChanges.push(INFO_LABELS.taskId);
    if ((links.softwareVersionId ?? null) !== (existing.softwareVersionId ?? null)) {
      infoChanges.push(INFO_LABELS.softwareVersionId);
    }
    if (infoChanges.length) {
      logIssueEvent(existing.id, req.actorName, 'update', { detail: infoChanges.join('、') });
    }
    if (
      (links.requirementId ?? null) !== (existing.requirementId ?? null) ||
      (links.taskId ?? null) !== (existing.taskId ?? null) ||
      (links.softwareVersionId ?? null) !== (existing.softwareVersionId ?? null)
    ) {
      emitActivity({
        scopeType: 'issue',
        scopeId: String(existing.id),
        projectId,
        type: 'issue.linked',
        actor: req.actorName,
        actorType: 'user',
        payload: {
          target: {
            type: links.requirementId && links.requirementId !== existing.requirementId
              ? 'requirement'
              : links.taskId && links.taskId !== existing.taskId
                ? 'task'
                : 'version',
            id: (links.requirementId !== existing.requirementId ? links.requirementId : null) ||
              (links.taskId !== existing.taskId ? links.taskId : null) ||
              links.softwareVersionId
          },
          requirementId: links.requirementId,
          taskId: links.taskId,
          softwareVersionId: links.softwareVersionId
        },
        createdAt: now
      });
      auditWrite({
        ...req.auditContext,
        action: 'link_issue_entity',
        entityType: 'issue',
        entityId: String(existing.id),
        detail: `关联变更：${infoChanges.filter((label) =>
          ['关联需求', '关联任务', '修复版本'].includes(label)
        ).join('、') || '链路字段'}`
      });
    }
    if (owner !== existing.owner) {
      logIssueEvent(existing.id, req.actorName, 'owner', {
        field: 'owner',
        fromValue: existing.owner,
        toValue: owner
      });
    }
    if (verifier !== existing.verifier) {
      logIssueEvent(existing.id, req.actorName, 'verifier', {
        field: 'verifier',
        fromValue: existing.verifier || '',
        toValue: verifier
      });
    }
    if (body.resolution !== undefined && resolution !== existing.resolution) {
      logIssueEvent(existing.id, req.actorName, 'resolution', {
        field: 'resolution',
        detail: resolution
      });
    }
    // 最后写状态：同一时刻多条记录按 id 倒序展示时，状态流转排在本次操作的最上方。
    if (existing.status !== status) {
      logIssueEvent(existing.id, req.actorName, 'status', {
        field: 'status',
        fromValue: existing.status,
        toValue: status
      });
    }

    const issueLink = `/issues/${existing.id}`;
    if (owner !== existing.owner) {
      dispatchNotification({
        recipients: [owner],
        channels: p15Flag('im') ? ['inbox', 'im'] : ['inbox'],
        kind: 'issue_assigned',
        title: `Issue 待处理：${existing.code} ${title}`,
        body: `${req.actorName} 把该 Issue 指派给你（${severity}），请及时跟进。`,
        sender: req.actorName,
        link: issueLink,
        extra: {
          app: 'pms',
          event: 'issue_assigned',
          issue: {
            id: existing.id,
            code: existing.code,
            title,
            severity,
            status: existing.status,
            url: issueLink
          }
        }
      });
    }
    if (isSettled && existing.status !== status) {
      notifyTeam([existing.reporter], {
        kind: 'issue_resolved',
        title: `Issue 已解决：${existing.code} ${title}`,
        body: `${req.actorName}（${owner}）处理完成：${resolution}`,
        sender: req.actorName,
        link: issueLink
      });
    }
    const issueEventType =
      existing.status === status
        ? 'issue.updated'
        : status === 'resolved'
          ? 'issue.resolved'
          : status === 'closed'
            ? 'issue.closed'
            : 'issue.updated';
    emitActivity({
      scopeType: 'project',
      scopeId: String(projectId || ''),
      projectId,
      type: issueEventType,
      actor: req.actorName,
      actorType: 'user',
      payload: {
        issueId: existing.id,
        code: existing.code,
        title,
        name: title,
        summary:
          existing.status === status
            ? `更新 Issue ${existing.code}「${title}」`
            : `Issue ${existing.code} 状态 ${existing.status} → ${status}`,
        status
      }
    });
    res.json({ issue: issueView(issue) });
  })
);

// ---------------- Control software ----------------
app.get(
  '/api/software',
  route((req, res) => {
    const status = text(req.query.status) || 'all';
    const category = text(req.query.category) || 'all';
    const q = text(req.query.q).toLowerCase();
    const projectId = Number(req.query.project) || null;
    const allSoftware = scopeSoftware(req, softwareRows().map(softwareView));
    // 项目详情「上位机版本」卡可带 project 直达：只保留该项目交付产生过版本的上位机
    const projectSoftwareIds = projectId
      ? new Set(
          db
            .prepare('SELECT DISTINCT softwareId FROM softwareVersions WHERE projectId = ?')
            .all(projectId)
            .map((row) => row.softwareId)
        )
      : null;
    const scopedSoftware = projectSoftwareIds
      ? allSoftware.filter((item) => projectSoftwareIds.has(item.id))
      : allSoftware;
    const visibleSoftwareIds = new Set(scopedSoftware.map((item) => item.id));

    let software = scopedSoftware;
    if (status !== 'all') {
      software = software.filter((item) => item.status === status);
    }
    if (category !== 'all') {
      software = software.filter((item) => item.category === category);
    }
    if (q) {
      software = software.filter((item) =>
        [item.name, item.code, item.vendor, item.owner, item.location, item.description]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }

    const statusRank = { pending: 0, trial: 1, published: 2, retired: 3 };
    software = [...software].sort(
      (a, b) =>
        (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) ||
        (a.licenseDaysLeft ?? 99999) - (b.licenseDaysLeft ?? 99999) ||
        a.name.localeCompare(b.name)
    );

    const reviewRows = db
      .prepare('SELECT softwareId, status, COUNT(*) AS count FROM softwareVersions GROUP BY softwareId, status')
      .all()
      .filter((row) => visibleSoftwareIds.has(row.softwareId));
    const reviewCountOf = (status) =>
      reviewRows.reduce((sum, row) => (row.status === status ? sum + row.count : sum), 0);

    const counts = {
      all: scopedSoftware.length,
      pending: scopedSoftware.filter((item) => item.status === 'pending').length,
      trial: scopedSoftware.filter((item) => item.status === 'trial').length,
      published: scopedSoftware.filter((item) => item.status === 'published').length,
      retired: scopedSoftware.filter((item) => item.status === 'retired').length,
      reviewPending: reviewCountOf('pending'),
      reviewReviewing: reviewCountOf('reviewing'),
      reviewApproved: reviewCountOf('approved'),
      licenseAlerts: scopedSoftware.filter(
        (item) => item.status !== 'retired' && (item.licenseExpired || item.licenseExpiring)
      ).length,
      expired: scopedSoftware.filter((item) => item.status !== 'retired' && item.licenseExpired).length,
      versions: scopedSoftware.reduce((sum, item) => sum + item.versionCount, 0)
    };

    res.json({ software, counts, scopeNote: scopeHint(req, 'software') });
  })
);

app.get(
  '/api/software/review-config',
  route((req, res) => {
    res.json({ ...reviewConfig(), trialFields: TRIAL_FIELDS });
  })
);

/** 需求表单下拉专用：所有可见软件 + 每个软件的版本列表（非 rejected 状态） */
app.get(
  '/api/software/options',
  route((req, res) => {
    // 需求录入候选需要全量软件；仅对拥有「录入需求」权限的账号放开，其它页面仍走数据范围
    const allScope = text(req.query.scope) === 'all' && can(req.actor, 'requirement:create');
    const source = allScope
      ? softwareRows().map(softwareView)
      : scopeSoftware(req, softwareRows().map(softwareView));
    const statusRank = { pending: 0, trial: 1, published: 2, retired: 3 };
    const sorted = [...source].sort(
      (a, b) =>
        (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) ||
        (a.licenseDaysLeft ?? 99999) - (b.licenseDaysLeft ?? 99999) ||
        a.name.localeCompare(b.name)
    );
    const softwareOptions = sorted.map((s) => {
      const versions = db
        .prepare(
          `SELECT v.id, v.version, v.status, v.releaseDate, v.releasedAt
           FROM softwareVersions v
           WHERE v.softwareId = ? AND v.status != 'rejected'
           ORDER BY COALESCE(v.releasedAt, v.releaseDate, v.createdAt) DESC, v.id DESC`
        )
        .all(s.id);
      return {
        id: s.id,
        code: s.code,
        name: s.name,
        currentVersion: s.currentVersion,
        statusMeta: s.statusMeta,
        versions
      };
    });
    res.json({ software: softwareOptions });
  })
);

app.get(
  '/api/software/:id',
  route((req, res) => {
    const software = softwareDetail(req.params.id);
    if (!software) throw httpError(404, '软件不存在');
    assertSoftwareVisible(req, software.id);
    res.json({ software });
  })
);

app.post(
  '/api/software',
  route((req, res) => {
    assertPermission(req, 'software:manage');
    const body = req.body || {};
    const name = text(body.name);
    if (name.length < 2) throw httpError(400, '请填写软件名称');
    const currentVersion = text(body.currentVersion);
    if (!currentVersion) throw httpError(400, '请填写当前版本');
    const licenseExpiry = parseDateInput(body.licenseExpiry, '授权到期日');

    const now = new Date().toISOString();
    const code = nextCode('controlSoftware', 'SW', new Date().getFullYear());
    const result = db
      .prepare(
        `INSERT INTO controlSoftware
         (code, name, category, vendor, currentVersion, status, owner, location, licenseType,
          licenseExpiry, description, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        code,
        name,
        SOFTWARE_CATEGORIES.includes(body.category) ? body.category : SOFTWARE_CATEGORIES[0],
        text(body.vendor),
        currentVersion,
        Object.keys(SOFTWARE_STATUS).includes(body.status) ? body.status : 'published',
        text(body.owner) || CURRENT_USER.name,
        text(body.location),
        LICENSE_TYPES.includes(body.licenseType) ? body.licenseType : LICENSE_TYPES[0],
        licenseExpiry,
        text(body.description),
        now,
        now
      );

    const softwareId = Number(result.lastInsertRowid);
    db.prepare(
      `INSERT INTO softwareVersions (softwareId, version, releaseDate, notes, operator, createdAt)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      softwareId,
      currentVersion,
      toDateStr(),
      text(body.versionNotes) || '完成软件首次登记，纳入统一台账管理。',
      CURRENT_USER.name,
      now
    );

    res.status(201).json({ software: softwareDetail(softwareId) });
  })
);

app.patch(
  '/api/software/:id',
  route((req, res) => {
    assertPermission(req, 'software:manage');
    const existing = db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(req.params.id);
    if (!existing) throw httpError(404, '软件不存在');
    assertSoftwareVisible(req, existing.id);
    const body = req.body || {};

    const name = body.name !== undefined ? text(body.name) : existing.name;
    if (name.length < 2) throw httpError(400, '请填写软件名称');
    const category = SOFTWARE_CATEGORIES.includes(body.category) ? body.category : existing.category;
    const status = Object.keys(SOFTWARE_STATUS).includes(body.status) ? body.status : existing.status;
    const licenseType = LICENSE_TYPES.includes(body.licenseType) ? body.licenseType : existing.licenseType;
    const licenseExpiry =
      body.licenseExpiry !== undefined
        ? parseDateInput(body.licenseExpiry, '授权到期日')
        : existing.licenseExpiry;

    db.prepare(
      `UPDATE controlSoftware SET name = ?, category = ?, vendor = ?, status = ?, owner = ?,
       location = ?, licenseType = ?, licenseExpiry = ?, description = ?, updatedAt = ? WHERE id = ?`
    ).run(
      name,
      category,
      body.vendor !== undefined ? text(body.vendor) : existing.vendor,
      status,
      body.owner !== undefined ? text(body.owner) || existing.owner : existing.owner,
      body.location !== undefined ? text(body.location) : existing.location,
      licenseType,
      licenseExpiry,
      body.description !== undefined ? text(body.description) : existing.description,
      new Date().toISOString(),
      existing.id
    );

    res.json({ software: softwareDetail(existing.id) });
  })
);

function softwareVersionRow(softwareId, versionId) {
  const version = db
    .prepare('SELECT * FROM softwareVersions WHERE id = ? AND softwareId = ?')
    .get(versionId, softwareId);
  if (!version) throw httpError(404, '版本记录不存在');
  return version;
}

app.post(
  '/api/software/:id/versions',
  route((req, res) => {
    assertPermission(req, 'software:version');
    const software = db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(req.params.id);
    if (!software) throw httpError(404, '软件不存在');
    assertSoftwareVisible(req, software.id);
    if (software.status === 'retired') throw httpError(409, '已停用的软件不再提交新版本');
    const body = req.body || {};
    const version = text(body.version);
    if (!version) throw httpError(400, '请填写版本号');
    const notes = text(body.notes);
    if (notes.length < 4) throw httpError(400, '请填写本次变更内容，供评审人判断');
    const duplicate = db
      .prepare('SELECT COUNT(*) AS count FROM softwareVersions WHERE softwareId = ? AND version = ?')
      .get(software.id, version).count;
    if (duplicate > 0) throw httpError(409, '该版本号已存在，请使用新的版本号');

    const now = new Date().toISOString();
    // 由项目交付发起的版本要记住归属项目，需求交付阶段才能显示版本号
    const linkedProjectId = Number(body.projectId);
    const projectId =
      Number.isFinite(linkedProjectId) && linkedProjectId > 0
        ? (db.prepare('SELECT id FROM projects WHERE id = ?').get(linkedProjectId)?.id ?? null)
        : null;
    db.prepare(
      `INSERT INTO softwareVersions
       (softwareId, version, releaseDate, notes, operator, status, risk, rollback, projectId, createdAt)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`
    ).run(
      software.id,
      version,
      parseDateInput(body.releaseDate, '计划发布日期') || toDateStr(),
      notes,
      req.actorName,
      text(body.risk),
      text(body.rollback),
      projectId,
      now
    );
    db.prepare('UPDATE controlSoftware SET updatedAt = ? WHERE id = ?').run(now, software.id);

    res.status(201).json({ software: softwareDetail(software.id) });
  })
);

function uniqueNames(values) {
  if (!Array.isArray(values)) return [];
  const result = [];
  for (const value of values) {
    const name = text(value);
    if (name && !result.includes(name)) result.push(name);
  }
  return result;
}

function storeAttachment(input, subject = '评审证据文件') {
  const name = text(input?.name);
  if (!name) throw httpError(400, `请上传${subject}`);
  const extension = attachmentLabel(name);
  if (!ATTACHMENT_EXTENSIONS.includes(extension)) {
    throw httpError(400, `不支持的${subject}格式 .${extension || '未知'}，请上传 ${ATTACHMENT_EXTENSIONS.slice(0, 8).join(' / ')} 格式`);
  }
  const raw = typeof input?.data === 'string' ? input.data : '';
  const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length) throw httpError(400, '附件内容为空，请重新上传');
  if (buffer.length > MAX_ATTACHMENT_BYTES) throw httpError(400, '附件大小不能超过 10MB');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const storedName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
  fs.writeFileSync(path.join(uploadsDir, storedName), buffer);
  return { name: name.slice(0, 120), storedName, size: buffer.length };
}

/** 需求文档链接：只接受 http / https，裸域名补全协议，伪协议一律拒绝 */
function normalizeDocUrl(value) {
  const raw = text(value);
  if (!raw) return '';
  if (raw.length > 500) throw httpError(400, '文档链接不能超过 500 个字符');
  const candidate = /^https?:\/\//i.test(raw)
    ? raw
    : /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+([/?#][^\s]*)?$/.test(raw)
      ? `https://${raw}`
      : '';
  if (!candidate) throw httpError(400, '请填写有效的文档链接，需以 http:// 或 https:// 开头');
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw httpError(400, '请填写有效的文档链接，需以 http:// 或 https:// 开头');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.')) {
    throw httpError(400, '文档链接仅支持 http / https 协议，且需要包含域名');
  }
  return url.toString();
}

function trialPayload(input, required) {
  const source = input && typeof input === 'object' ? input : {};
  const trial = {};
  for (const field of TRIAL_FIELDS) {
    if (field.key === 'quantity') {
      const quantity = Number(source.quantity);
      trial.quantity = Number.isFinite(quantity) && quantity > 0 ? Math.round(quantity) : 0;
    } else {
      trial[field.key] = text(source[field.key]);
    }
  }
  const filled = Object.values(trial).some((value) => (typeof value === 'number' ? value > 0 : Boolean(value)));
  if (required && !isTrialComplete(trial)) {
    throw httpError(400, `评审通过前必须完整填写试流结论：${TRIAL_FIELDS.map((field) => field.label).join('、')}`);
  }
  return filled ? trial : null;
}

app.post(
  '/api/software/:id/versions/:versionId/review-flow',
  route((req, res) => {
    assertPermission(req, 'software:version');
    const software = db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(req.params.id);
    if (!software) throw httpError(404, '软件不存在');
    assertSoftwareVisible(req, software.id);
    if (software.status === 'retired') throw httpError(409, '已停用的软件不进入评审流程');
    const version = softwareVersionRow(software.id, req.params.versionId);
    if (version.status !== 'pending' && version.status !== 'rejected') {
      const label = SOFTWARE_VERSION_STATUS[version.status]?.label || version.status;
      throw httpError(409, `版本 ${version.version} 当前为「${label}」，不能重复发起评审流程`);
    }

    const body = req.body || {};
    const initiator = text(body.initiator) || version.operator;
    if (!MEMBERS.some((member) => member.name === initiator)) throw httpError(400, '流程发起人不是有效成员');
    const notifiers = uniqueNames(body.notifiers);
    if (!notifiers.length) throw httpError(400, '请至少选择一位下发通知人');

    const chain = flowChain('softwareRelease', {});
    const inputs = Array.isArray(body.nodes) ? body.nodes : [];
    if (!inputs.length) throw httpError(400, '请至少选择一个评审角色');
    const prepared = [];
    const seen = new Set();
    for (const input of inputs) {
      const role = chain.find((item) => item.key === text(input.roleKey));
      if (!role) throw httpError(400, '评审角色不存在，请重新选择');
      if (seen.has(role.key)) throw httpError(400, `「${role.label}」重复选择`);
      seen.add(role.key);
      const skipped = role.nodeType === 'notify' ? false : Boolean(input.skip);
      const skipReason = text(input.skipReason);
      const reviewers = skipped ? [] : uniqueNames(input.reviewers);
      if (skipped && skipReason.length < 2) throw httpError(400, `跳过「${role.label}」需要写明原因`);
      if (!skipped) {
        const allowed = new Set(role.candidates.map((candidate) => candidate.name));
        if (!reviewers.length) {
          reviewers.push(...role.defaultReviewers.filter((name) => allowed.has(name)));
        }
        if (!reviewers.length) {
          throw httpError(
            400,
            role.nodeType === 'notify'
              ? `请为通知节点「${role.label}」选择通知对象`
              : `请为「${role.label}」选择评审人，或跳过该角色`
          );
        }
        for (const name of reviewers) {
          if (!allowed.has(name)) throw httpError(400, `${name} 不是「${role.label}」节点的可选评审人`);
        }
      }
      prepared.push({ role, reviewers, skipped, skipReason });
    }
    prepared.sort((a, b) => a.role.sequence - b.role.sequence);
    const active = prepared.filter((item) => !item.skipped);
    if (!active.length) throw httpError(400, '至少需要保留一个评审角色节点');
    if (!active.some((item) => item.role.nodeType !== 'notify' && item.reviewers.length)) {
      throw httpError(400, '版本评审链至少需要一个审批节点');
    }

    const now = new Date().toISOString();
    const link = `/software/${software.id}`;
    db.exec('BEGIN');
    try {
      const created = db
        .prepare(
          `INSERT INTO softwareReviews (softwareId, versionId, status, initiator, notifiers, createdAt)
           VALUES (?, ?, 'reviewing', ?, ?, ?)`
        )
        .run(software.id, version.id, initiator, JSON.stringify(notifiers), now);
      const reviewId = Number(created.lastInsertRowid);
      const insertNode = db.prepare(`
        INSERT INTO softwareReviewNodes
        (reviewId, roleKey, roleLabel, sequence, nodeType, skipped, skipReason, reviewers, decision, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of prepared) {
        insertNode.run(
          reviewId,
          item.role.key,
          item.role.label,
          item.role.sequence,
          item.role.nodeType,
          item.skipped ? 1 : 0,
          item.skipReason,
          JSON.stringify(item.reviewers),
          item.skipped ? 'skipped' : 'pending',
          now
        );
      }
      db.prepare(
        `UPDATE softwareVersions
         SET status = 'reviewing', reviewer = NULL, reviewNote = '', reviewedAt = NULL
         WHERE id = ?`
      ).run(version.id);
      db.prepare('UPDATE controlSoftware SET updatedAt = ? WHERE id = ?').run(now, software.id);

      const review = db.prepare('SELECT * FROM softwareReviews WHERE id = ?').get(reviewId);
      const firstNode = settleSoftwareReviewNotifyNodes(review, software, version, initiator, now);
      const firstRole = firstNode ? flowStepByKey('softwareRelease', firstNode.roleKey) : null;
      for (const name of safeJson(firstNode?.reviewers, [])) {
        notify({
          kind: 'review_todo',
          title: `待评审：${software.name} v${version.version}`,
          body: reviewTaskBody(firstRole, initiator),
          recipient: name,
          sender: initiator,
          link,
          reviewId
        });
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.status(201).json({ software: softwareDetail(software.id) });
  })
);

function reviewTaskBody(role, initiator) {
  const evidence = [];
  if (role.evidence.attachmentRequired) evidence.push(`通过时必须上传${role.evidence.attachmentRequired}`);
  if (role.evidence.trial === 'required') evidence.push('通过时必须提交试流结论');
  return (
    `由 ${initiator} 发起版本评审，你是「${role.label}」节点评审人。需确认：${role.checklist.join('；')}。` +
    (evidence.length ? `${evidence.join('，')}。` : '')
  );
}

function softwareReviewNodeRows(reviewId) {
  return db.prepare('SELECT * FROM softwareReviewNodes WHERE reviewId = ? ORDER BY sequence, id').all(reviewId);
}

/** 软件版本评审链上的通知节点自动完成 */
function settleSoftwareReviewNotifyNodes(review, software, version, actorName, now) {
  const mark = db.prepare(
    "UPDATE softwareReviewNodes SET decision = 'notified', decidedAt = ? WHERE id = ? AND decision = 'pending'"
  );
  return settleNotifyNodes(
    () => softwareReviewNodeRows(review.id),
    (node) => mark.run(now, node.id),
    (node, following) => {
      const roleDuty = flowStepByKey('softwareRelease', node.roleKey)?.duty || '请知悉';
      for (const recipient of safeJson(node.reviewers, [])) {
        notify({
          kind: 'review_notify',
          title: `知会：${software.name} v${version.version}`,
          body:
            `「${node.roleLabel}」节点已到达：${roleDuty}` +
            `${following ? `，后续由「${following.roleLabel}」节点继续评审。` : '，本次版本评审流程结束。'}`,
          recipient,
          sender: actorName,
          link: `/software/${software.id}`,
          reviewId: review.id
        });
      }
    }
  );
}

function reviewAdvanceBody(fromLabel, role, fallbackLabel) {
  const evidence = [];
  if (role?.evidence.attachmentRequired) evidence.push(`通过时必须上传${role.evidence.attachmentRequired}`);
  if (role?.evidence.trial === 'required') evidence.push('通过时必须提交试流结论');
  const checklist = role?.checklist || [];
  return (
    `「${fromLabel}」节点已通过，轮到你作为「${role?.label || fallbackLabel}」节点评审人。` +
    (checklist.length ? `需确认：${checklist.join('；')}。` : '') +
    (evidence.length ? `${evidence.join('，')}。` : '')
  );
}

app.post(
  '/api/software/reviews/:reviewId/nodes/:nodeId/decision',
  route((req, res) => {
    assertPermission(req, 'software:review');
    const review = db.prepare('SELECT * FROM softwareReviews WHERE id = ?').get(req.params.reviewId);
    if (!review) throw httpError(404, '评审流程不存在');
    assertSoftwareVisible(req, review.softwareId);
    if (review.status !== 'reviewing') {
      throw httpError(409, `该评审流程已${review.status === 'approved' ? '通过' : '驳回'}结束，不能再次提交结论`);
    }
    const node = db
      .prepare('SELECT * FROM softwareReviewNodes WHERE id = ? AND reviewId = ?')
      .get(req.params.nodeId, review.id);
    if (!node) throw httpError(404, '评审节点不存在');
    if (node.decision !== 'pending') throw httpError(409, `「${node.roleLabel}」节点已有评审结论`);

    const software = db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(review.softwareId);
    const version = db.prepare('SELECT * FROM softwareVersions WHERE id = ?').get(review.versionId);
    const role = roleByKey(node.roleKey);
    const siblings = orderedNodes(
      db.prepare('SELECT * FROM softwareReviewNodes WHERE reviewId = ?').all(review.id)
    );
    const current = nextPendingNode(siblings);
    if (!current || current.id !== node.id) {
      throw httpError(409, `评审需按角色顺序进行，请先完成「${current?.roleLabel ?? '上一个'}」节点`);
    }
    if (node.nodeType === 'notify') throw httpError(409, '通知节点无需评审，到达后会自动完成并推进流程');

    const body = req.body || {};
    const decision = text(body.decision);
    if (decision !== 'approve' && decision !== 'reject') throw httpError(400, '请选择评审结果');
    const reviewer = text(body.reviewer);
    if (!uniqueNames(safeJson(node.reviewers, [])).includes(reviewer)) {
      throw httpError(400, `评审人必须是「${node.roleLabel}」节点选定的评审人`);
    }
    const note = text(body.note);
    if (decision === 'reject' && note.length < 4) throw httpError(400, '驳回评审需要写明原因，便于发起人补充后重新提交');

    const confirmed = decision === 'approve' ? uniqueNames(body.checklist) : [];
    let attachment = null;
    let trial = null;
    if (decision === 'approve') {
      const missing = (role?.checklist || []).filter((item) => !confirmed.includes(item));
      if (missing.length) throw httpError(400, `请先确认评审要点：${missing[0]}`);
      if (role?.evidence.attachmentRequired && !text(body.attachment?.name)) {
        throw httpError(400, `「${node.roleLabel}」评审通过时必须上传${role.evidence.attachmentRequired}`);
      }
      trial = trialPayload(body.trial, role?.evidence.trial === 'required');
    }
    if (body.attachment && text(body.attachment.name)) attachment = storeAttachment(body.attachment);

    const now = new Date().toISOString();
    const link = `/software/${software.id}`;
    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE softwareReviewNodes
         SET decision = ?, reviewer = ?, note = ?, checklist = ?, attachmentName = ?,
             attachmentStored = ?, attachmentSize = ?, trial = ?, decidedAt = ?
         WHERE id = ?`
      ).run(
        decision === 'approve' ? 'approved' : 'rejected',
        reviewer,
        note,
        JSON.stringify(confirmed),
        attachment?.name ?? null,
        attachment?.storedName ?? null,
        attachment?.size ?? null,
        trial ? JSON.stringify(trial) : null,
        now,
        node.id
      );

      if (decision === 'reject') {
        db.prepare("UPDATE softwareReviews SET status = 'rejected', finishedAt = ? WHERE id = ?").run(
          now,
          review.id
        );
        db.prepare(
          `UPDATE softwareVersions
           SET status = 'rejected', reviewer = ?, reviewNote = ?, reviewedAt = ? WHERE id = ?`
        ).run(reviewer, `【${node.roleLabel}】${note}`, now, version.id);
        notify({
          kind: 'review_rejected',
          title: `评审驳回：${software.name} v${version.version}`,
          body: `「${node.roleLabel}」${reviewer} 驳回了本次版本评审：${note}。请补充材料后重新提交评审。`,
          recipient: review.initiator,
          sender: reviewer,
          link,
          reviewId: review.id
        });
      } else {
        // 后续若是通知节点，到达即自动完成并继续推进，直到下一个审批节点或链路结束
        const remaining = settleSoftwareReviewNotifyNodes(review, software, version, reviewer, now);
        const latest = orderedNodes(softwareReviewNodeRows(review.id));
        if (remaining) {
          const nextRole = roleByKey(remaining.roleKey);
          for (const name of uniqueNames(safeJson(remaining.reviewers, []))) {
            notify({
              kind: 'review_todo',
              title: `待评审：${software.name} v${version.version}`,
              body: reviewAdvanceBody(node.roleLabel, nextRole, remaining.roleLabel),
              recipient: name,
              sender: reviewer,
              link,
              reviewId: review.id
            });
          }
        } else {
          const decided = latest.filter((item) => item.decision === 'approved');
          const path = latest.filter((item) => !item.skipped).map((item) => item.roleLabel).join(' → ');
          db.prepare("UPDATE softwareReviews SET status = 'approved', finishedAt = ? WHERE id = ?").run(
            now,
            review.id
          );
          db.prepare(
            `UPDATE softwareVersions
             SET status = 'approved', reviewer = ?, reviewNote = ?, reviewedAt = ? WHERE id = ?`
          ).run(
            reviewer,
            `${decided.length} 个审批节点通过（${path}）${note ? `；终审意见：${note}` : ''}`,
            now,
            version.id
          );
          for (const name of uniqueNames([...safeJson(review.notifiers, []), review.initiator])) {
            notify({
              kind: 'review_approved',
              title: `评审通过：${software.name} v${version.version}`,
              body: `版本已完成 ${decided.length} 个审批节点的顺序评审并全部通过（${path}），可安排现场维护窗口发布。发起人：${review.initiator}。`,
              recipient: name,
              sender: reviewer,
              link,
              reviewId: review.id
            });
          }
        }
      }
      db.prepare('UPDATE controlSoftware SET updatedAt = ? WHERE id = ?').run(now, software.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      if (attachment) fs.rmSync(path.join(uploadsDir, attachment.storedName), { force: true });
      throw error;
    }

    res.json({ software: softwareDetail(software.id) });
  })
);

app.get(
  '/api/software/attachments/:storedName',
  route((req, res, next) => {
    const storedName = text(req.params.storedName);
    if (!/^[A-Za-z0-9._-]+$/.test(storedName)) throw httpError(400, '附件标识不合法');
    const record = db
      .prepare('SELECT attachmentName FROM softwareReviewNodes WHERE attachmentStored = ?')
      .get(storedName);
    if (!record) throw httpError(404, '附件不存在');
    const file = path.join(uploadsDir, storedName);
    if (!fs.existsSync(file)) throw httpError(404, '原始附件已不在服务器上');
    res.download(file, record.attachmentName || storedName, (error) => {
      if (error) next(error);
    });
  })
);

const NOTIFICATION_KIND = {
  review_todo: { label: '待我评审', tone: 'warning' },
  review_approved: { label: '评审通过', tone: 'success' },
  review_rejected: { label: '评审驳回', tone: 'danger' },
  change_todo: { label: '待我审批', tone: 'warning' },
  change_approved: { label: '变更生效', tone: 'success' },
  change_rejected: { label: '变更驳回', tone: 'danger' },
  change_withdrawn: { label: '变更撤回', tone: 'neutral' },
  req_review_todo: { label: '待我评审', tone: 'warning' },
  req_approved: { label: '需求通过', tone: 'success' },
  req_rejected: { label: '需求驳回', tone: 'danger' },
  req_withdrawn: { label: '需求撤回', tone: 'neutral' },
  req_completed: { label: '需求完成', tone: 'success' },
  req_review_remind: { label: '评审提醒', tone: 'warning' },
  req_change_todo: { label: '待我评审', tone: 'warning' },
  req_change_approved: { label: '变更生效', tone: 'success' },
  req_change_rejected: { label: '变更驳回', tone: 'danger' },
  req_change_withdrawn: { label: '变更撤回', tone: 'neutral' },
  req_change_project_todo: { label: '项目影响提醒', tone: 'info' },
  req_change_project_linked: { label: '项目变更跟进', tone: 'info' },
  project_started: { label: '项目启动', tone: 'info' },
  project_in_progress: { label: '项目恢复', tone: 'info' },
  project_on_hold: { label: '项目暂停', tone: 'warning' },
  project_aborted: { label: '项目中止', tone: 'danger' },
  project_completed: { label: '项目完成', tone: 'success' },
  project_release_hint: { label: '上位机发布提醒', tone: 'info' },
  task_assigned: { label: '任务分配', tone: 'info' },
  issue_assigned: { label: 'Issue 指派', tone: 'warning' },
  issue_resolved: { label: 'Issue 已解决', tone: 'success' },
  daily_report_published: { label: '日报提交', tone: 'success' }
};

function notificationView(row) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    recipient: row.recipient,
    recipientMember: memberOf(row.recipient),
    sender: row.sender,
    senderMember: memberOf(row.sender),
    link: row.link,
    reviewId: row.reviewId,
    changeId: row.changeId ?? null,
    read: Boolean(row.read),
    createdAt: row.createdAt,
    kindMeta: NOTIFICATION_KIND[row.kind] || { label: '通知', tone: 'neutral' }
  };
}

function unreadCount(req) {
  const recipient = req?.actorName || CURRENT_USER.name;
  return db
    .prepare('SELECT COUNT(*) AS count FROM notifications WHERE read = 0 AND recipient = ?')
    .get(recipient).count;
}

app.get(
  '/api/notifications',
  route((req, res) => {
    const recipient = text(req.query.recipient) || req.actorName;
    const onlyUnread = text(req.query.unread) === '1';
    const where = ['recipient = ?'];
    const args = [recipient];
    if (onlyUnread) where.push('read = 0');
    const rows = db
      .prepare(
        `SELECT * FROM notifications
         WHERE ${where.join(' AND ')}
         ORDER BY createdAt DESC, id DESC`
      )
      .all(...args);
    const limit = Number(req.query.limit) > 0 ? Number(req.query.limit) : rows.length;
    const summaryMode = text(req.query.summary) === '1';
    res.json({
      notifications: rows.slice(0, summaryMode ? Math.min(limit, 5) : limit).map(notificationView),
      unread: unreadCount(req),
      recipient,
      total: rows.length,
      ...(summaryMode
        ? { summary: { unread: unreadCount(req), total: rows.length, latest: Math.min(rows.length, 5) } }
        : {})
    });
  })
);

app.post(
  '/api/notifications/read-all',
  route((req, res) => {
    db.prepare('UPDATE notifications SET read = 1 WHERE read = 0 AND recipient = ?').run(req.actorName);
    res.json({ unread: 0 });
  })
);

app.post(
  '/api/notifications/:id/read',
  route((req, res) => {
    const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(req.params.id);
    if (!row) throw httpError(404, '通知不存在');
    if (row.recipient !== req.actorName) throw httpError(403, '只能处理自己的通知');
    if (!row.read) {
      db.prepare('UPDATE notifications SET read = 1 WHERE id = ?').run(row.id);
    }
    res.json({ notification: notificationView({ ...row, read: 1 }), unread: unreadCount(req) });
  })
);

app.post(
  '/api/software/:id/versions/:versionId/publish',
  route((req, res) => {
    assertPermission(req, 'software:release');
    const software = db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(req.params.id);
    if (!software) throw httpError(404, '软件不存在');
    assertSoftwareVisible(req, software.id);
    if (software.status === 'retired') throw httpError(409, '已停用的软件不能发布新版本');
    const version = softwareVersionRow(software.id, req.params.versionId);
    if (version.status !== 'approved') {
      const label = SOFTWARE_VERSION_STATUS[version.status]?.label || version.status;
      throw httpError(409, `版本 ${version.version} 处于「${label}」，需先通过版本评审才能发布`);
    }

    const body = req.body || {};
    const releaseDate =
      parseDateInput(body.releaseDate, '实际发布日期') || version.releaseDate || toDateStr();
    const nextStatus =
      body.status === 'trial' || body.status === 'published'
        ? body.status
        : software.status === 'pending'
          ? 'trial'
          : software.status;
    const verify = text(body.verify);
    const notes = verify ? `${version.notes}\n现场验证：${verify}`.trim() : version.notes;

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE softwareVersions
       SET status = 'released', releaseDate = ?, notes = ?, operator = ?, releasedAt = ?
       WHERE id = ?`
    ).run(releaseDate, notes, text(body.operator) || version.operator, now, version.id);
    db.prepare(
      'UPDATE controlSoftware SET currentVersion = ?, status = ?, updatedAt = ? WHERE id = ?'
    ).run(version.version, nextStatus, now, software.id);

    res.json({
      software: softwareDetail(software.id),
      // 台账发布只更新版本状态；正式部署必须创建升级发布并走 upgradePublish 审批
      hint: p5Flag('release')
        ? '台账发布已完成；正式部署请创建升级发布并提交审批'
        : '台账发布已完成'
    });
  })
);

app.delete(
  '/api/software/:id/versions/:versionId',
  route((req, res) => {
    assertPermission(req, 'software:version');
    const software = db.prepare('SELECT id FROM controlSoftware WHERE id = ?').get(req.params.id);
    if (!software) throw httpError(404, '软件不存在');
    assertSoftwareVisible(req, software.id);
    const version = softwareVersionRow(software.id, req.params.versionId);
    if (version.status === 'released') throw httpError(409, '已生效版本属于台账记录，不能删除');
    if (version.status === 'reviewing') {
      throw httpError(409, '多角色评审流程进行中，需由当前节点评审人驳回后才能撤回');
    }
    // P5a：有制品或发布单的版本不能直接删除，避免制品文件成为孤儿
    const artifactCount = Number(
      db
        .prepare("SELECT COUNT(*) AS count FROM softwareArtifacts WHERE versionId = ? AND status != 'deleted'")
        .get(version.id).count || 0
    );
    if (artifactCount) {
      throw httpError(409, '请先删除该版本的制品，再删除版本', { code: 'ARTIFACT_IN_USE' });
    }
    const releaseCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM upgradeReleases WHERE versionId = ?').get(version.id).count || 0
    );
    if (releaseCount) {
      throw httpError(409, '该版本已有升级发布单，不能删除', { code: 'RELEASE_STATUS_CONFLICT' });
    }
    db.prepare('DELETE FROM softwareVersions WHERE id = ?').run(version.id);
    db
      .prepare('UPDATE controlSoftware SET updatedAt = ? WHERE id = ?')
      .run(new Date().toISOString(), software.id);
    res.json({ ok: true });
  })
);

/* ---------------- P5a 制品（契约 §3.6 / A1–A5） ---------------- */
function p5Context(req) {
  return {
    actor: req.actorName,
    permissions: req.actor?.permissions || [],
    ctx: {
      ...contextOf(req),
      permissions: req.actor?.permissions || [],
      departmentId: req.actor?.departmentId ?? null,
      dataScope: req.actor?.dataScope
    }
  };
}

function assertArtifactVisible(req, artifactId) {
  const id = assertNumericId(artifactId, '制品不存在', 'ARTIFACT_NOT_FOUND');
  const row = db.prepare('SELECT softwareId FROM softwareArtifacts WHERE id = ?').get(id);
  if (!row) throw httpError(404, '制品不存在', { code: 'ARTIFACT_NOT_FOUND' });
  assertSoftwareVisible(req, row.softwareId);
  return row;
}

app.get(
  '/api/software/:id/versions/:versionId/artifacts',
  route((req, res) => {
    assertPermission(req, 'upgrade:view');
    assertSoftwareVisible(req, req.params.id);
    res.json(listArtifacts(req.params.id, req.params.versionId));
  })
);

app.post('/api/software/:id/versions/:versionId/artifacts', (req, res, next) => {
  try {
    assertPermission(req, 'upgrade:artifact');
    assertSoftwareVisible(req, req.params.id);
  } catch (error) {
    return next(error);
  }
  const { actor, ctx } = p5Context(req);
  uploadArtifact(req, { softwareId: req.params.id, versionId: req.params.versionId, actor, ctx })
    .then((artifact) => res.status(201).json({ artifact }))
    .catch(next);
});

app.post(
  '/api/artifacts/:id/verify',
  (req, res, next) => {
    try {
      assertPermission(req, 'upgrade:artifact');
      assertArtifactVisible(req, req.params.id);
    } catch (error) {
      return next(error);
    }
    const { actor, ctx } = p5Context(req);
    verifyArtifact(req.params.id, { actor, ctx })
      .then((artifact) => res.json({ artifact }))
      .catch(next);
  }
);

app.delete(
  '/api/artifacts/:id',
  route((req, res) => {
    assertPermission(req, 'upgrade:artifact');
    assertArtifactVisible(req, req.params.id);
    const { actor, ctx } = p5Context(req);
    const hard = String(req.query.hard || '') === '1';
    res.json(deleteArtifact(req.params.id, { hard, actor, ctx }));
  })
);

app.get(
  '/api/artifacts/:id/download',
  route((req, res, next) => {
    assertPermission(req, 'upgrade:view');
    assertArtifactVisible(req, req.params.id);
    const { artifact, absolutePath } = artifactForDownload(req.params.id);
    res.sendFile(
      absolutePath,
      {
        etag: false,
        headers: {
          ETag: `"${artifact.sha256}"`,
          'X-Checksum-Sha256': artifact.sha256,
          'Content-Disposition': `attachment; filename="${encodeURIComponent(artifact.fileName)}"`,
          'Cache-Control': 'private, max-age=0'
        }
      },
      (error) => {
        if (error && !res.headersSent) next(error);
      }
    );
  })
);

/* ---------------- P5a 发布单（契约 §4 / B1–B11） ---------------- */
function visibleSoftwareIdSet(req) {
  if (hasGlobalScope(req)) return null;
  return new Set(scopeSoftware(req, softwareRows().map((row) => ({ id: row.id }))).map((row) => row.id));
}

function assertNumericId(value, message, code) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw httpError(404, message, { code });
  return id;
}

function assertReleaseVisible(req, id) {
  const releaseId = assertNumericId(id, '发布单不存在', 'RELEASE_NOT_FOUND');
  const row = db.prepare('SELECT softwareId FROM upgradeReleases WHERE id = ?').get(releaseId);
  if (!row) throw httpError(404, '发布单不存在', { code: 'RELEASE_NOT_FOUND' });
  assertSoftwareVisible(req, row.softwareId);
  return row;
}

app.get(
  '/api/upgrade/releases',
  route((req, res) => {
    assertPermission(req, 'upgrade:view');
    res.json(
      listReleases(req.query, { visibleSoftwareIds: visibleSoftwareIdSet(req) })
    );
  })
);

app.get(
  '/api/upgrade/releases/:id',
  route((req, res) => {
    assertPermission(req, 'upgrade:view');
    assertReleaseEnabled();
    assertReleaseVisible(req, req.params.id);
    res.json(releaseDetail(req.params.id));
  })
);

/** P5c：发布表单提交前门禁预检（只读，不落库） */
app.post(
  '/api/upgrade/releases/preflight',
  route((req, res) => {
    assertPermission(req, 'upgrade:release');
    const { permissions } = p5Context(req);
    res.json(preflightRelease(req.body || {}, { permissions }));
  })
);

app.post(
  '/api/upgrade/releases',
  route((req, res) => {
    assertPermission(req, 'upgrade:release');
    if (!Number(req.body?.softwareId)) {
      throw httpError(400, '请选择软件与版本', { code: 'VALIDATION_ERROR' });
    }
    assertSoftwareVisible(req, req.body.softwareId);
    const { actor, ctx, permissions } = p5Context(req);
    const detail = createRelease(req.body || {}, { actor, ctx, permissions });
    res.status(201).json(detail);
  })
);

app.patch(
  '/api/upgrade/releases/:id',
  route((req, res) => {
    assertPermission(req, 'upgrade:release');
    assertReleaseVisible(req, req.params.id);
    const { actor, ctx, permissions } = p5Context(req);
    res.json(updateRelease(req.params.id, req.body || {}, { actor, ctx, permissions }));
  })
);

app.post(
  '/api/upgrade/releases/:id/submit',
  route((req, res) => {
    assertPermission(req, 'upgrade:release');
    assertReleaseVisible(req, req.params.id);
    const { actor, ctx, permissions } = p5Context(req);
    res.status(202).json(
      submitRelease(req.params.id, req.body || {}, {
        actor,
        ctx,
        permissions,
        actorType: ctx.actorType
      })
    );
  })
);

app.post(
  '/api/upgrade/releases/:id/deploy',
  route((req, res) => {
    assertPermission(req, 'upgrade:release');
    assertReleaseVisible(req, req.params.id);
    const { actor, ctx, permissions } = p5Context(req);
    res.json(deployRelease(req.params.id, req.body || {}, { actor, ctx, permissions }));
  })
);

app.post(
  '/api/upgrade/releases/:id/rollout',
  route((req, res) => {
    assertPermission(req, 'upgrade:release');
    assertReleaseVisible(req, req.params.id);
    const { actor, ctx, permissions } = p5Context(req);
    res.json(rolloutRelease(req.params.id, req.body || {}, { actor, ctx, permissions }));
  })
);

app.post(
  '/api/upgrade/releases/:id/pause',
  route((req, res) => {
    assertPermission(req, 'upgrade:release');
    assertReleaseVisible(req, req.params.id);
    const { actor, ctx, permissions } = p5Context(req);
    res.json(pauseRelease(req.params.id, req.body || {}, { actor, ctx, permissions }));
  })
);

app.post(
  '/api/upgrade/releases/:id/resume',
  route((req, res) => {
    assertPermission(req, 'upgrade:release');
    assertReleaseVisible(req, req.params.id);
    const { actor, ctx, permissions } = p5Context(req);
    res.json(resumeRelease(req.params.id, req.body || {}, { actor, ctx, permissions }));
  })
);

app.post(
  '/api/upgrade/releases/:id/rollback',
  route((req, res) => {
    assertPermission(req, 'upgrade:rollback');
    assertReleaseVisible(req, req.params.id);
    const { actor, ctx, permissions } = p5Context(req);
    res.json(rollbackRelease(req.params.id, req.body || {}, { actor, ctx, permissions }));
  })
);

app.post(
  '/api/upgrade/releases/:id/withdraw',
  route((req, res) => {
    assertPermission(req, 'upgrade:release');
    assertReleaseVisible(req, req.params.id);
    const { actor, ctx, permissions } = p5Context(req);
    res.json(withdrawRelease(req.params.id, req.body || {}, { actor, ctx, permissions }));
  })
);

/* ---------------- P5b 设备、设备组、设备侧与覆盖（契约 §5 / C1–D3 / E1–E6 / F1） ---------------- */
function assertDeviceVisible(req, id) {
  const deviceId = assertNumericId(id, '设备不存在', 'DEVICE_NOT_FOUND');
  const row = db.prepare('SELECT softwareId FROM upgradeDevices WHERE id = ?').get(deviceId);
  if (!row) throw httpError(404, '设备不存在', { code: 'DEVICE_NOT_FOUND' });
  assertSoftwareVisible(req, row.softwareId);
  return row;
}

app.get(
  '/api/upgrade/devices',
  route((req, res) => {
    assertPermission(req, 'upgrade:view');
    res.json(listDevices(req.query, { visibleSoftwareIds: visibleSoftwareIdSet(req) }));
  })
);

app.post(
  '/api/upgrade/devices',
  route((req, res) => {
    assertPermission(req, 'upgrade:device');
    assertSoftwareVisible(req, req.body?.softwareId);
    const { actor, ctx } = p5Context(req);
    res.status(201).json(createDevice(req.body || {}, { actor, ctx }));
  })
);

app.get(
  '/api/upgrade/devices/:id',
  route((req, res) => {
    assertPermission(req, 'upgrade:view');
    assertDeviceVisible(req, req.params.id);
    res.json(deviceDetail(req.params.id));
  })
);

app.patch(
  '/api/upgrade/devices/:id',
  route((req, res) => {
    assertPermission(req, 'upgrade:device');
    assertDeviceVisible(req, req.params.id);
    const { actor, ctx } = p5Context(req);
    res.json(updateDevice(req.params.id, req.body || {}, { actor, ctx }));
  })
);

app.post(
  '/api/upgrade/devices/:id/enrollment-token',
  route((req, res) => {
    assertPermission(req, 'upgrade:device');
    assertDeviceVisible(req, req.params.id);
    const { actor, ctx } = p5Context(req);
    res.status(201).json(issueEnrollmentToken(req.params.id, { actor, ctx, label: req.body?.label }));
  })
);

app.post(
  '/api/upgrade/devices/:id/tokens/revoke',
  route((req, res) => {
    assertPermission(req, 'upgrade:device');
    assertDeviceVisible(req, req.params.id);
    const { actor, ctx } = p5Context(req);
    res.json(revokeDeviceTokens(req.params.id, req.body || {}, { actor, ctx }));
  })
);

app.get(
  '/api/upgrade/device-groups',
  route((req, res) => {
    assertPermission(req, 'upgrade:view');
    res.json(listDeviceGroups(req.query));
  })
);

app.post(
  '/api/upgrade/device-groups',
  route((req, res) => {
    assertPermission(req, 'upgrade:device');
    const { actor, ctx } = p5Context(req);
    res.status(201).json(createDeviceGroup(req.body || {}, { actor, ctx }));
  })
);

app.patch(
  '/api/upgrade/device-groups/:id',
  route((req, res) => {
    assertPermission(req, 'upgrade:device');
    const { actor, ctx } = p5Context(req);
    res.json(updateDeviceGroup(req.params.id, req.body || {}, { actor, ctx }));
  })
);

app.get(
  '/api/upgrade/releases/:id/coverage',
  route((req, res) => {
    assertPermission(req, 'upgrade:view');
    assertReleaseVisible(req, req.params.id);
    res.json(releaseCoverage(req.params.id));
  })
);

/** E1：enroll 只用 enrollment token，不接受浏览器会话或 API 令牌 */
app.post(
  '/api/upgrade/enroll',
  route((req, res) => {
    if (req.user) throw httpError(403, '浏览器会话不能调用设备侧接口', { code: 'UPGRADE_FORBIDDEN' });
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json(enrollDevice(req.body || {}, { ip: req.ip }));
  })
);

/** E2：检查更新 */
app.get(
  '/api/upgrade/check',
  deviceAuth,
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(checkForDevice(req.device, { softwareId: req.query.softwareId }));
  })
);

/** E3：设备下载（Range/ETag/限速） */
app.get(
  '/api/upgrade/download/:artifactId',
  deviceAuth,
  (req, res, next) => {
    try {
      sendDeviceDownload(req, res, req.device, req.params.artifactId);
    } catch (error) {
      next(error);
    }
  }
);

/** E4：心跳 */
app.post(
  '/api/upgrade/heartbeat',
  deviceAuth,
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(heartbeatDevice(req.device, req.body || {}));
  })
);

/** E5：安装结果 */
app.post(
  '/api/upgrade/deployments/:id/result',
  deviceAuth,
  route((req, res) => {
    res.json(reportDeploymentResult(req.device, req.params.id, req.body || {}));
  })
);

/** E6：轮换 access token */
app.post(
  '/api/upgrade/token/rotate',
  deviceAuth,
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(rotateDeviceToken(req.device, req.body || {}));
  })
);

app.delete(
  '/api/issues/:id',
  route((req, res) => {
    const issue = db.prepare('SELECT id FROM issues WHERE id = ?').get(req.params.id);
    if (!issue) throw httpError(404, 'Issue 不存在');
    assertIssueVisible(req, issue.id);
    // 契约 §5：Issue 不开放删除；历史问题保留可追溯性，关闭请走 /transition 的 close 动作。
    throw httpError(405, 'Issue 不支持删除，请使用状态流转关闭该 Issue', {
      code: 'ISSUE_DELETE_DISABLED'
    });
  })
);

/** 添加 Issue 备注：能看到 Issue 的协作成员都可以添加，支持 @提及 与附件 */
app.post(
  '/api/issues/:id/notes',
  route((req, res) => {
    const issue = db.prepare('SELECT * FROM issues WHERE id = ?').get(req.params.id);
    if (!issue) throw httpError(404, 'Issue 不存在');
    assertIssueVisible(req, issue.id);

    const content = text(req.body?.content);
    if (content.length < 1) throw httpError(400, '请填写备注内容');
    if (content.length > 500) throw httpError(400, '备注内容不能超过 500 字');

    const attachmentsRaw = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (attachmentsRaw.length > 5) throw httpError(400, '每条备注最多 5 个附件');
    const totalBytesAllowed = 20 * 1024 * 1024;
    const storedAttachments = [];
    let totalBytes = 0;
    for (const file of attachmentsRaw) {
      const name = text(file?.name);
      if (!name) throw httpError(400, '附件缺少文件名');
      const raw = typeof file?.data === 'string' ? file.data : '';
      if (!raw) throw httpError(400, `附件 ${name} 内容为空，请重新上传`);
      const extension = attachmentLabel(name);
      if (!ATTACHMENT_EXTENSIONS.includes(extension)) {
        throw httpError(
          400,
          `附件 ${name} 格式不支持，请上传 ${ATTACHMENT_EXTENSIONS.slice(0, 8).join(' / ')} 格式`
        );
      }
      const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
      const buffer = Buffer.from(base64, 'base64');
      if (!buffer.length) throw httpError(400, `附件 ${name} 内容为空，请重新上传`);
      if (buffer.length > MAX_ATTACHMENT_BYTES) {
        throw httpError(400, `附件 ${name} 超过 10MB 限制`);
      }
      totalBytes += buffer.length;
      if (totalBytes > totalBytesAllowed) {
        throw httpError(400, '单条备注附件总大小不能超过 20MB');
      }
      fs.mkdirSync(uploadsDir, { recursive: true });
      const storedName = `issue-note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
      fs.writeFileSync(path.join(uploadsDir, storedName), buffer);
      storedAttachments.push({
        name: name.slice(0, 120),
        storedName,
        size: buffer.length,
        mimeType: text(file?.type) || ''
      });
    }

    const mentionedNames = extractMentions(content);
    const now = new Date().toISOString();
    const noteId = db
      .prepare(
        `INSERT INTO issueNotes (issueId, content, mentionedNames, author, createdAt)
          VALUES (?, ?, ?, ?, ?)`
      )
      .run(issue.id, content, JSON.stringify(mentionedNames), req.actorName, now).lastInsertRowid;
    if (storedAttachments.length) {
      const attInsert = db.prepare(
        `INSERT INTO issueNoteAttachments (noteId, name, storedName, size, mimeType, createdAt)
          VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const a of storedAttachments) {
        attInsert.run(noteId, a.name, a.storedName, a.size, a.mimeType, now);
      }
    }

    for (const name of mentionedNames) {
      if (name === req.actorName) continue;
      notify({
        kind: 'note_mention',
        title: `${req.actorName} 在 Issue 备注里 @了你`,
        body:
          `Issue「${issue.code} ${issue.title}」的备注中 @了你。` +
          `内容：${content.slice(0, 80)}${content.length > 80 ? '…' : ''}`,
        recipient: name,
        sender: req.actorName,
        link: `/issues/${issue.id}`
      });
    }

    // P1.5：负责人评论视为首次响应，停止响应 SLA 计时
    if (issue.owner === req.actorName && !issue.firstResponseAt) {
      db.prepare('UPDATE issues SET firstResponseAt = ?, updatedAt = ? WHERE id = ?').run(
        now,
        now,
        issue.id
      );
      db.prepare(
        `INSERT INTO issueEvents (issueId, actor, action, field, fromValue, toValue, detail, createdAt)
         VALUES (?, ?, 'status', 'firstResponseAt', NULL, ?, '负责人评论视为首次响应', ?)`
      ).run(issue.id, req.actorName, now, now);
    }
    audit(req.actor, 'add_issue_note', `Issue#${issue.id}`, content.slice(0, 60));
    const note = db.prepare('SELECT * FROM issueNotes WHERE id = ?').get(noteId);
    res.status(201).json({ note: issueNoteView(note) });
  })
);

/** 删除 Issue 备注：提交后不可删除 */
app.delete(
  '/api/issues/notes/:noteId',
  route((req, res) => {
    throw httpError(405, '备注提交后不可删除');
  })
);

/** 回复 Issue 备注：能看到 Issue 就可以回复 */
app.post(
  '/api/issues/:id/notes/:noteId/replies',
  route((req, res) => {
    const issue = db.prepare('SELECT id, code, title FROM issues WHERE id = ?').get(req.params.id);
    if (!issue) throw httpError(404, 'Issue 不存在');
    assertIssueVisible(req, issue.id);

    const note = db.prepare('SELECT * FROM issueNotes WHERE id = ?').get(req.params.noteId);
    if (!note || note.issueId !== issue.id) throw httpError(404, '备注不存在');

    const content = text(req.body?.content);
    if (content.length < 1) throw httpError(400, '请填写回复内容');
    if (content.length > 500) throw httpError(400, '回复内容不能超过 500 字');

    const mentionedNames = extractMentions(content);
    const now = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO issueNoteReplies (noteId, content, mentionedNames, author, createdAt)
          VALUES (?, ?, ?, ?, ?)`
      )
      .run(note.id, content, JSON.stringify(mentionedNames), req.actorName, now);

    for (const name of mentionedNames) {
      if (name === req.actorName) continue;
      notify({
        kind: 'note_mention',
        title: `${req.actorName} 在 Issue 备注回复里 @了你`,
        body:
          `Issue「${issue.code} ${issue.title}」的备注回复中 @了你。` +
          `内容：${content.slice(0, 80)}${content.length > 80 ? '…' : ''}`,
        recipient: name,
        sender: req.actorName,
        link: `/issues/${issue.id}`
      });
    }

    audit(req.actor, 'add_issue_note_reply', `Issue 备注#${note.id}`, content.slice(0, 40));
    res.status(201).json({
      reply: {
        id: result.lastInsertRowid,
        noteId: note.id,
        content,
        mentionedNames,
        author: req.actorName,
        authorMember: memberOf(req.actorName),
        createdAt: now
      }
    });
  })
);

app.delete(
  '/api/software/:id',
  route((req, res) => {
    assertPermission(req, 'software:manage');
    const software = db.prepare('SELECT id FROM controlSoftware WHERE id = ?').get(req.params.id);
    if (!software) throw httpError(404, '软件不存在');
    assertSoftwareVisible(req, software.id);
    db.prepare('DELETE FROM controlSoftware WHERE id = ?').run(software.id);
    res.json({ ok: true });
  })
);

// ---------------- Daily reports ----------------
function parseReportDate(value) {
  const reportDate = parseDateInput(value, '日报日期');
  if (!reportDate) throw httpError(400, '请选择日报日期');
  if (reportDate > toDateStr()) throw httpError(400, '日报日期不能晚于今天');
  return reportDate;
}

const DAILY_ENTRY_STATUS = ['in_progress', 'blocked', 'apply_complete'];

function normalizeEvidence(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => ({
      type: text(item?.type) || 'link',
      url: text(item?.url),
      meta: item?.meta && typeof item.meta === 'object' ? item.meta : {}
    }))
    .filter((item) => item.url)
    .slice(0, 10);
}

/** 预估条目提交后的自报进度，用于草稿展示；真正落库仍以提交时计算为准。 */
function projectedProgress(task, { hours, remainingAfter, checkedItemIds, countDelta }) {
  const method = task.measureMethod || 'remaining';
  if (task.acceptanceStatus === 'approved') return 100;
  const ac = (Number(task.acHours) || 0) + (Number(hours) || 0);
  if (method === 'checklist') {
    const items = db.prepare('SELECT id, weight, checked FROM taskChecklistItems WHERE taskId = ?').all(task.id);
    const extra = new Set((checkedItemIds || []).map(Number));
    const total = items.reduce((sum, item) => sum + (Number(item.weight) || 0), 0);
    if (total <= 0) return 0;
    const done = items
      .filter((item) => Number(item.checked) === 1 || extra.has(Number(item.id)))
      .reduce((sum, item) => sum + (Number(item.weight) || 0), 0);
    return Math.round((done / total) * 100);
  }
  if (method === 'count') {
    const total = Number(task.totalCount) || 0;
    if (total <= 0) return 0;
    return Math.min(100, Math.round((((Number(task.doneCount) || 0) + (Number(countDelta) || 0)) / total) * 100));
  }
  if (method === 'zero100') return 0;
  if (method === 'fifty50') return ac > 0 ? 50 : 0;
  const remaining = remainingAfter == null ? Math.max(0, (Number(task.bacHours) || 0) - ac) : Number(remainingAfter);
  if (ac + remaining <= 0) return ac > 0 ? 100 : 0;
  return Math.min(100, Math.max(0, Math.round((ac / (ac + remaining)) * 100)));
}

function normalizeDailyItems(rawItems, projectIds, authorName, allowDelegated = false) {
  if (rawItems == null) return { items: [], totalHours: 0 };
  if (!Array.isArray(rawItems)) throw httpError(400, '任务进展格式不正确');
  if (rawItems.length > 80) throw httpError(400, '单份日报最多填写 80 条任务进展');
  const config = configMap();
  const maxDailyHours = Number(config.maxDailyHours) || 12;
  const projectSet = new Set(projectIds);
  const seenTasks = new Set();
  const items = [];
  let totalHours = 0;

  rawItems.forEach((raw, index) => {
    const projectId = Number(raw?.projectId);
    if (!projectSet.has(projectId)) throw httpError(400, '任务进展必须属于所选项目');
    const taskId = raw?.taskId == null || raw.taskId === '' ? null : Number(raw.taskId);
    const note = text(raw?.note);
    const blocker = text(raw?.blocker);
    const evidence = normalizeEvidence(raw?.evidence);
    const entryStatus = DAILY_ENTRY_STATUS.includes(raw?.entryStatus) ? raw.entryStatus : 'in_progress';

    if (!taskId) {
      if (!note) throw httpError(400, `第 ${index + 1} 条项目进展请填写说明`);
      items.push({
        projectId,
        taskId: null,
        progressBefore: 0,
        progressAfter: 0,
        hours: 0,
        remainingBefore: null,
        remainingAfter: null,
        remainingIncreaseReason: '',
        checkedItemIds: [],
        countDelta: 0,
        entryStatus: entryStatus === 'blocked' ? 'blocked' : 'in_progress',
        blockReason: text(raw?.blockReason),
        blockParty: text(raw?.blockParty),
        flags: [],
        note: note || blocker,
        blocker,
        completed: 0,
        evidence
      });
      return;
    }

    if (seenTasks.has(taskId)) throw httpError(400, '同一任务只能填写一条日报进展');
    seenTasks.add(taskId);
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (!task) throw httpError(404, '任务不存在');
    if (task.projectId !== projectId) throw httpError(400, '任务与项目不匹配');
    const children = db.prepare('SELECT COUNT(*) AS count FROM tasks WHERE parentId = ?').get(task.id).count;
    if (children > 0) throw httpError(409, '父级任务由子任务自动汇总，请填写叶子任务进展');
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!project) throw httpError(404, '项目不存在');
    if (!allowDelegated && !isTaskAssignee(task, authorName) && project.owner !== authorName) {
      throw httpError(403, '只有任务负责人或项目负责人可以填写该任务进展');
    }

    const method = task.measureMethod || 'remaining';
    const hours = Number(raw?.hours) || 0;
    if (hours < 0 || hours > maxDailyHours) {
      throw httpError(400, `第 ${index + 1} 条工时需在 0-${maxDailyHours} 小时之间`);
    }
    totalHours += hours;
    if (totalHours > maxDailyHours) throw httpError(400, `单日工时合计不能超过 ${maxDailyHours} 小时`);

    const remainingBefore = task.remainingHours == null ? null : Number(task.remainingHours);
    let remainingAfter = null;
    const isRemaining = method === 'remaining' || method === 'fifty50';
    if (isRemaining) {
      if (raw?.remainingAfter == null || raw.remainingAfter === '') {
        throw httpError(400, `任务「${task.title}」请填写剩余工时`);
      }
      remainingAfter = Number(raw.remainingAfter);
      if (!Number.isFinite(remainingAfter) || remainingAfter < 0) {
        throw httpError(400, `任务「${task.title}」剩余工时需为不小于 0 的数字`);
      }
      if (remainingBefore != null && remainingAfter > remainingBefore && !text(raw?.remainingIncreaseReason)) {
        throw httpError(400, `任务「${task.title}」剩余工时上调必须说明原因`);
      }
    }

    let checkedItemIds = [];
    if (method === 'checklist') {
      const ids = Array.isArray(raw?.checkedItemIds) ? raw.checkedItemIds.map(Number).filter(Boolean) : [];
      const ownIds = new Set(
        db.prepare('SELECT id FROM taskChecklistItems WHERE taskId = ?').all(task.id).map((row) => row.id)
      );
      checkedItemIds = ids.filter((id) => ownIds.has(id));
    }

    let countDelta = 0;
    if (method === 'count') {
      countDelta = Number(raw?.countDelta) || 0;
      if (countDelta < 0) throw httpError(400, '完成数量不能为负');
      if ((Number(task.doneCount) || 0) + countDelta > (Number(task.totalCount) || 0)) {
        throw httpError(400, `任务「${task.title}」完成数量不能超过总量`);
      }
    }

    if (entryStatus === 'apply_complete' && !evidence.length) {
      throw httpError(400, `任务「${task.title}」申请完成必须提供证据`);
    }
    if (entryStatus === 'blocked' && !text(raw?.blockReason)) {
      throw httpError(400, `任务「${task.title}」标记阻塞必须填写原因`);
    }

    const progressBefore = Number(task.selfProgress) || 0;
    const projected = projectedProgress(task, { hours, remainingAfter, checkedItemIds, countDelta });
    items.push({
      projectId,
      taskId,
      progressBefore,
      progressAfter: projected,
      hours,
      remainingBefore,
      remainingAfter,
      remainingIncreaseReason: text(raw?.remainingIncreaseReason),
      checkedItemIds,
      countDelta,
      entryStatus,
      blockReason: text(raw?.blockReason) || blocker,
      blockParty: text(raw?.blockParty),
      flags: entryStatus === 'apply_complete' ? ['apply_complete'] : [],
      note: note || `日报填报：${hours} 小时`,
      blocker,
      completed: entryStatus === 'apply_complete' ? 1 : 0,
      evidence
    });
  });
  return { items, totalHours };
}

function replaceDailyReportItems(reportId, items) {
  db.prepare('DELETE FROM dailyReportItems WHERE reportId = ?').run(reportId);
  const insert = db.prepare(
    `INSERT INTO dailyReportItems
     (reportId, projectId, taskId, progressBefore, progressAfter, note, blocker, completed, applied, createdAt,
      hours, remainingBefore, remainingAfter, remainingIncreaseReason, checkedItemIds, countDelta,
      entryStatus, blockReason, blockParty, flags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertEvidence = db.prepare(
    'INSERT INTO dailyReportEvidence (itemId, type, url, meta, createdAt) VALUES (?, ?, ?, ?, ?)'
  );
  const now = new Date().toISOString();
  items.forEach((item) => {
    const result = insert.run(
      reportId,
      item.projectId,
      item.taskId,
      item.progressBefore,
      item.progressAfter,
      item.note,
      item.blocker,
      item.completed,
      now,
      item.hours,
      item.remainingBefore,
      item.remainingAfter,
      item.remainingIncreaseReason,
      JSON.stringify(item.checkedItemIds || []),
      item.countDelta,
      item.entryStatus,
      item.blockReason,
      item.blockParty,
      JSON.stringify(item.flags || [])
    );
    const itemId = Number(result.lastInsertRowid);
    (item.evidence || []).forEach((evidence) => {
      insertEvidence.run(itemId, evidence.type, evidence.url, JSON.stringify(evidence.meta || {}), now);
    });
  });
}

function normalizeNonProject(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const maxDailyHours = Number(configMap().maxDailyHours) || 12;
  return rawItems
    .map((raw) => ({
      category: text(raw?.category) || '其他',
      hours: Number(raw?.hours) || 0,
      note: text(raw?.note)
    }))
    .filter((item) => item.hours > 0)
    .map((item) => {
      if (item.hours > maxDailyHours) throw httpError(400, `非项目工作工时不能超过 ${maxDailyHours} 小时`);
      return item;
    })
    .slice(0, 20);
}

function replaceNonProject(reportId, items) {
  db.prepare('DELETE FROM dailyReportNonProject WHERE reportId = ?').run(reportId);
  const insert = db.prepare(
    'INSERT INTO dailyReportNonProject (reportId, category, hours, note) VALUES (?, ?, ?, ?)'
  );
  (items || []).forEach((item) => insert.run(reportId, item.category, item.hours, item.note));
}

function normalizePlanItems(rawItems, projectIds) {
  if (!Array.isArray(rawItems)) return [];
  const projectSet = new Set(projectIds);
  const maxDailyHours = Number(configMap().maxDailyHours) || 12;
  return rawItems
    .map((raw) => ({
      taskId: raw?.taskId == null || raw.taskId === '' ? null : Number(raw.taskId),
      planHours: Number(raw?.planHours) || 0,
      note: text(raw?.note)
    }))
    .filter((item) => item.taskId || item.note)
    .map((item) => {
      if (item.planHours < 0 || item.planHours > maxDailyHours) {
        throw httpError(400, `计划工时需在 0-${maxDailyHours} 小时之间`);
      }
      if (item.taskId) {
        const task = db.prepare('SELECT projectId FROM tasks WHERE id = ?').get(item.taskId);
        if (!task) throw httpError(404, '计划任务不存在');
        if (!projectSet.has(task.projectId)) throw httpError(400, '计划任务必须属于所选项目');
      }
      return item;
    })
    .slice(0, 40);
}

function replacePlanItems(reportId, items) {
  db.prepare('DELETE FROM dailyReportPlanItems WHERE reportId = ?').run(reportId);
  const insert = db.prepare(
    'INSERT INTO dailyReportPlanItems (reportId, taskId, planHours, note) VALUES (?, ?, ?, ?)'
  );
  (items || []).forEach((item) => insert.run(reportId, item.taskId, item.planHours, item.note));
}

/** 日报里的临时任务申请：只校验字段，审核通过后才真正进入 WBS。 */
function normalizeTempTasks(rawItems, projectIds) {
  if (!Array.isArray(rawItems)) return [];
  const projectSet = new Set(projectIds);
  return rawItems
    .map((raw) => ({
      projectId: Number(raw?.projectId) || projectIds[0],
      title: text(raw?.title),
      reason: text(raw?.reason),
      estimateHours: Number(raw?.estimateHours) || 0,
      assignee: text(raw?.assignee),
      planDate: parseDateInput(raw?.planDate, '计划开始日期')
    }))
    .filter((item) => item.title)
    .map((item) => {
      if (!projectSet.has(item.projectId)) throw httpError(400, '临时任务必须属于所选项目');
      if (item.estimateHours <= 0 || item.estimateHours > 200) {
        throw httpError(400, `临时任务「${item.title}」的估算工时需在 0-200 小时之间`);
      }
      return item;
    })
    .slice(0, 10);
}

/**
 * 保存日报关联项目与项目级小结/计划。
 * entries: [{ projectId, summary, plan }]；未提供文本的项目沿用库里已有值。
 */
function replaceDailyReportProjects(reportId, entries) {
  const existing = new Map(
    db
      .prepare('SELECT projectId, summary, plan FROM dailyReportProjects WHERE reportId = ?')
      .all(reportId)
      .map((row) => [row.projectId, row])
  );
  const normalized = entries.map((entry) => {
    const previous = existing.get(entry.projectId) || {};
    return {
      projectId: entry.projectId,
      summary: entry.summary !== undefined ? text(entry.summary) : previous.summary || '',
      plan: entry.plan !== undefined ? text(entry.plan) : previous.plan || ''
    };
  });
  const keep = normalized.map((entry) => entry.projectId);
  if (keep.length) {
    db.prepare(
      `DELETE FROM dailyReportProjects WHERE reportId = ? AND projectId NOT IN (${keep.map(() => '?').join(',')})`
    ).run(reportId, ...keep);
  } else {
    db.prepare('DELETE FROM dailyReportProjects WHERE reportId = ?').run(reportId);
  }
  const upsert = db.prepare(
    `INSERT INTO dailyReportProjects (reportId, projectId, summary, plan)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(reportId, projectId) DO UPDATE SET summary = excluded.summary, plan = excluded.plan`
  );
  normalized.forEach((entry) => upsert.run(reportId, entry.projectId, entry.summary, entry.plan));
}

/** 兼容两种入参：projects[{projectId,summary,plan}] 优先，其次 projectIds[]。 */
function reportProjectEntries(body, fallbackIds = []) {
  if (Array.isArray(body?.projects)) {
    return body.projects
      .map((item) => ({
        projectId: Number(item?.projectId),
        summary: item?.summary,
        plan: item?.plan
      }))
      .filter((item) => Number.isFinite(item.projectId));
  }
  const ids = Array.isArray(body?.projectIds)
    ? body.projectIds.map(Number).filter(Number.isFinite)
    : fallbackIds;
  return ids.map((projectId) => ({ projectId }));
}

function assertDailyReportProjectAccess(req, projectIds) {
  projectIds.forEach((projectId) => {
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) {
      throw httpError(404, '项目不存在');
    }
    assertProjectVisible(req, projectId);
  });
}

/** 部门负责人：管辖部门 id（departments.managerId） */
function managedDepartmentIdsOf(req) {
  const userId = req.user?.id;
  if (!userId) return [];
  return db
    .prepare('SELECT id FROM departments WHERE managerId = ?')
    .all(Number(userId))
    .map((row) => Number(row.id));
}

/** 日报可见口径：全局/看全部/项目负责人/项目所属部门负责人，口径在日报列表与动态页统一 */
function canViewProjectDaily(req, projectId) {
  if (hasGlobalScope(req) || canViewAllDaily(req) || isProjectOwner(req, projectId)) return true;
  const managed = managedDepartmentIdsOf(req);
  if (!managed.length) return false;
  const row = db.prepare('SELECT departmentId FROM projects WHERE id = ?').get(Number(projectId));
  return Boolean(row?.departmentId) && managed.includes(Number(row.departmentId));
}

app.get(
  '/api/daily-reports',
  route((req, res) => {
    const scope = ['mine', 'review', 'department'].includes(String(req.query.scope || ''))
      ? String(req.query.scope)
      : 'mine';
    if (scope === 'department' && !p3Flag('dept_daily')) {
      throw httpError(404, '部门日报视图未启用', { code: 'DAILY_DEPT_DISABLED' });
    }
    const canViewAll = hasGlobalScope(req) || canViewAllDaily(req);
    const canViewDept =
      p3Flag('dept_daily') && canViewDepartmentDaily(req.actor, req);
    if (scope === 'department' && !canViewDept) {
      throw httpError(403, '你的角色没有本部门日报视图权限', { code: 'DAILY_DEPT_FORBIDDEN' });
    }
    const managed = canViewAll ? [] : managedDepartmentIdsOf(req);
    // 部门负责人可查看本部门所有人的日报（R5），与项目动态日报视图同一口径
    const authors = managed.length
      ? new Set(
          db
            .prepare(
              `SELECT name FROM systemUsers WHERE departmentId IN (${managed.map(() => '?').join(',')})`
            )
            .all(...managed)
            .map((row) => row.name)
        )
      : null;
    // S2 / I9：部门档位先解析一次，日报列表过滤与顶部覆盖率共用同一部门范围
    const scopeDepartmentId =
      scope === 'department' && canViewDept
        ? assertDepartmentAllowed(req, req.query.departmentId) ?? (req.user?.departmentId ?? null)
        : null;
    const departmentIds = scopeDepartmentId
      ? includeSubParam(req)
        ? visibleDepartmentIds(req.actor, req, scopeDepartmentId)
        : [Number(scopeDepartmentId)]
      : [];
    let reports = listDailyReports({ actorName: req.actorName, canViewAll, authors });
    if (scope === 'department' && canViewDept) {
      reports = reports.filter(
        (report) =>
          report.author === req.actorName ||
          (report.departmentId && departmentIds.includes(Number(report.departmentId)))
      );
      // 部门视图不展示他人草稿（契约 D11）
      reports = reports.filter((report) => report.author === req.actorName || report.status !== 'draft');
    }
    const today = toDateStr();
    const currentDayReport =
      reports.find((report) => report.author === req.actorName && report.reportDate === today) || null;
    // 顶部覆盖率与驾驶舱 / 人员与报表 / 团队健康共用 dailyScope 应报人分母
    const coverageScope = departmentIds.length ? null : managementScope(req, {});
    const coverageNames = departmentIds.length
      ? dailyScope(departmentIds).names
      : coverageScope.departmentIds
        ? dailyScope(coverageScope.departmentIds).names
        : coverageScope.global
          ? dailyScope(null).names
          : coverageScope.names || new Set();
    const departmentId = req.user?.departmentId ?? null;
    const department = departmentId
      ? { id: Number(departmentId), name: departmentNameOf(departmentId) || '' }
      : null;
    res.json({
      scope,
      department,
      canViewDept,
      reports,
      currentDayReport,
      canViewAll: canViewAll || Boolean(authors),
      coverage: dailyCoverageSummary(today, coverageNames),
      counts: {
        all: reports.length,
        draft: reports.filter((report) => report.status === 'draft').length,
        submitted: reports.filter((report) => report.status === 'submitted').length,
        today: reports.filter((report) => report.reportDate === today).length
      }
    });
  })
);

app.get(
  '/api/daily-reports/coverage',
  route((req, res) => {
    const projectId = Number(req.query.projectId);
    if (!projectId) throw httpError(400, '请选择项目');
    assertProjectVisible(req, projectId);
    const to = parseDateInput(req.query.to, '结束日期') || toDateStr();
    const from = parseDateInput(req.query.from, '开始日期') || offsetDate(-6);
    requireDateRange(from, to);
    const coverage = projectDailyCoverage(projectId, from, to);
    if (!coverage) throw httpError(404, '项目不存在');
    res.json(coverage);
  })
);

/** P3-D3：部门日报汇总（应报/已交/迟报/缺报），按 dataScope 只读本部门 */
app.get(
  '/api/daily-reports/department-summary',
  route((req, res) => {
    if (!p3Flag('dept_daily')) {
      throw httpError(404, '部门日报视图未启用', { code: 'DAILY_DEPT_DISABLED' });
    }
    assertPermission(req, 'daily:viewDept');
    if (!canViewDepartmentDaily(req.actor, req)) {
      throw httpError(403, '你的数据范围不包含部门日报', { code: 'DAILY_DEPT_FORBIDDEN' });
    }
    const departmentId =
      assertDepartmentAllowed(req, req.query.departmentId) ?? (req.user?.departmentId ?? null);
    if (!departmentId) throw httpError(403, '当前账号未归属部门', { code: 'DAILY_DEPT_FORBIDDEN' });
    const to = parseDateInput(req.query.to, '结束日期') || toDateStr();
    // S2 覆盖率窗口：默认统一为当天；需要更长窗口时由调用方显式传 from/to（页面会标注「近 N 天」）
    const from = parseDateInput(req.query.from, '开始日期') || to;
    requireDateRange(from, to);
    // S1.2：includeSub=0 只统计所选部门本身，否则按 dataScope 展开下级
    const departmentIds = includeSubParam(req)
      ? visibleDepartmentIds(req.actor, req, departmentId)
      : [Number(departmentId)];
    res.json(departmentDailySummary({ departmentId, from, to, departmentIds }));
  })
);

/** P3-D4：部门日报导出 CSV */
app.get(
  '/api/daily-reports/export',
  route((req, res) => {
    if (!p3Flag('dept_daily')) {
      throw httpError(404, '部门日报视图未启用', { code: 'DAILY_DEPT_DISABLED' });
    }
    assertPermission(req, 'daily:viewDept');
    assertPermission(req, 'daily:export');
    if (!canViewDepartmentDaily(req.actor, req)) {
      throw httpError(403, '你的数据范围不包含部门日报', { code: 'DAILY_DEPT_FORBIDDEN' });
    }
    const departmentId =
      assertDepartmentAllowed(req, req.query.departmentId) ?? (req.user?.departmentId ?? null);
    if (!departmentId) throw httpError(403, '当前账号未归属部门', { code: 'DAILY_DEPT_FORBIDDEN' });
    const to = parseDateInput(req.query.to, '结束日期') || toDateStr();
    // S2 覆盖率窗口：默认统一为当天；需要更长窗口时由调用方显式传 from/to（页面会标注「近 N 天」）
    const from = parseDateInput(req.query.from, '开始日期') || to;
    requireDateRange(from, to);
    const departmentIds = includeSubParam(req)
      ? visibleDepartmentIds(req.actor, req, departmentId)
      : [Number(departmentId)];
    const csv = departmentDailyCsv({
      departmentId,
      from,
      to,
      departmentIds
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="daily-reports-${from}-${to}.csv"`);
    res.send(csv);
  })
);

/** 项目维度单日日报：项目内成员当天提交的日报及项目级小结/计划。 */
app.get(
  '/api/projects/:id/daily-reports',
  route((req, res) => {
    const projectId = Number(req.params.id);
    if (!projectId) throw httpError(400, '项目不存在');
    assertProjectVisible(req, projectId);
    const date = parseDateInput(req.query.date, '日报日期') || toDateStr();
    const data = projectDailyReports(projectId, date);
    if (!data) throw httpError(404, '项目不存在');
    // 沿用日报权限口径：全局 / 看全部 / 项目负责人 / 项目所属部门负责人可读全员
    const canReadAll = canViewProjectDaily(req, projectId);
    if (!canReadAll) {
      data.reports = data.reports.filter((report) => report.author === req.actorName);
    }
    res.json({ ...data, canReadAll, canWrite: can(req.actor, 'daily:write') });
  })
);

app.post(
  '/api/daily-reports/preview',
  route((req, res) => {
    assertPermission(req, 'daily:write');
    const reportDate = parseReportDate(req.body?.reportDate);
    const projectIds = Array.isArray(req.body?.projectIds)
      ? req.body.projectIds.map(Number).filter(Number.isFinite)
      : [];
    if (!projectIds.length) throw httpError(400, '请至少选择一个项目');
    assertDailyReportProjectAccess(req, projectIds);
    res.json(generateDailyDraft({ reportDate, projectIds }));
  })
);

app.post(
  '/api/daily-reports',
  route((req, res) => {
    assertPermission(req, 'daily:write');
    const body = req.body || {};
    const author = text(body.author) || req.actorName;
    if (author !== req.actorName && !hasGlobalScope(req)) {
      throw httpError(403, `角色「${req.actor.roleLabel}」只能以自己的名义编写日报`);
    }
    const reportDate = parseReportDate(body.reportDate);
    const existing = db
      .prepare('SELECT * FROM dailyReports WHERE author = ? AND reportDate = ?')
      .get(author, reportDate);
    if (existing) {
      throw httpError(409, `该日期已有日报（ID ${existing.id}），请直接编辑`);
    }
    const projectEntries = reportProjectEntries(body);
    const projectIds = projectEntries.map((entry) => entry.projectId);
    if (!projectIds.length) throw httpError(400, '请至少选择一个项目');
    assertDailyReportProjectAccess(req, projectIds);
    const draft = generateDailyDraft({ reportDate, projectIds });
    const normalized = normalizeDailyItems(
      body.items,
      projectIds,
      author,
      author !== req.actorName && hasGlobalScope(req)
    );
    const nonProject = normalizeNonProject(body.nonProject);
    const planItems = normalizePlanItems(body.planItems, projectIds);
    const totalHours =
      normalized.totalHours + nonProject.reduce((sum, item) => sum + item.hours, 0);
    const maxDailyHours = Number(configMap().maxDailyHours) || 12;
    if (totalHours > maxDailyHours) {
      throw httpError(400, `单日工时合计不能超过 ${maxDailyHours} 小时`);
    }
    const now = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO dailyReports
         (reportDate, author, status, summary, completed, blockers, nextPlan, submittedAt, createdAt, updatedAt, totalHours)
         VALUES (?, ?, 'draft', ?, ?, ?, ?, NULL, ?, ?, ?)`
      )
      .run(
        reportDate,
        author,
        text(body.summary) || draft.summary,
        text(body.completed) || draft.completed,
        text(body.blockers) || draft.blockers,
        text(body.nextPlan) || draft.nextPlan,
        now,
        now,
        totalHours
      );
    const reportId = Number(result.lastInsertRowid);
    replaceDailyReportProjects(reportId, projectEntries);
    replaceDailyReportItems(reportId, normalized.items);
    replaceNonProject(reportId, nonProject);
    replacePlanItems(reportId, planItems);
    replaceTempTasks(reportId, normalizeTempTasks(body.tempTasks, projectIds));
    res.status(201).json({ report: dailyReportView(db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(reportId)) });
  })
);

app.get(
  '/api/daily-reports/:id',
  route((req, res) => {
    const report = db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(req.params.id);
    if (!report) throw httpError(404, '日报不存在');
    const reportProjectIds = db
      .prepare('SELECT projectId FROM dailyReportProjects WHERE reportId = ?')
      .all(report.id)
      .map((row) => row.projectId);
    // P3-D2：部门视图可只读查看本部门已提交日报，草稿仍只限本人
    const deptReadable = (() => {
      if (!p3Flag('dept_daily') || report.author === req.actorName || report.status === 'draft') return false;
      if (!canViewDepartmentDaily(req.actor, req) || !report.departmentId) return false;
      // B2：必须校验访问者归属，department 档不能凭被访问报表的部门Id越权
      assertDepartmentAllowed(req, report.departmentId);
      return true;
    })();
    if (
      report.author !== req.actorName &&
      !deptReadable &&
      !hasGlobalScope(req) &&
      !canViewAllDaily(req) &&
      !reportProjectIds.some((projectId) => isProjectOwner(req, projectId))
    ) {
      throw httpError(403, `角色「${req.actor.roleLabel}」的数据范围仅包含本人日报`);
    }
    res.json(dailyReportDetail(report.id));
  })
);

app.patch(
  '/api/daily-reports/:id',
  route((req, res) => {
    assertPermission(req, 'daily:write');
    const report = db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(req.params.id);
    if (!report) throw httpError(404, '日报不存在');
    if (report.author !== req.actorName) throw httpError(403, '只能编辑自己的日报');
    if (report.status === 'submitted') throw httpError(409, '已提交的日报不可编辑');
    const body = req.body || {};
    const reportDate = body.reportDate ? parseReportDate(body.reportDate) : report.reportDate;
    if (reportDate !== report.reportDate) {
      const duplicate = db
        .prepare('SELECT id FROM dailyReports WHERE author = ? AND reportDate = ? AND id <> ?')
        .get(report.author, reportDate, report.id);
      if (duplicate) throw httpError(409, `该日期已有日报（ID ${duplicate.id}）`);
    }
    const projectsProvided = Array.isArray(body.projectIds) || Array.isArray(body.projects);
    const currentProjectIds = db
      .prepare('SELECT projectId FROM dailyReportProjects WHERE reportId = ? ORDER BY projectId')
      .all(report.id)
      .map((row) => row.projectId);
    const projectEntries = projectsProvided
      ? reportProjectEntries(body, currentProjectIds)
      : currentProjectIds.map((projectId) => ({ projectId }));
    const projectIds = projectEntries.map((entry) => entry.projectId);
    if (!projectIds.length) throw httpError(400, '请至少选择一个项目');
    if (projectsProvided) assertDailyReportProjectAccess(req, projectIds);
    const itemsProvided = Array.isArray(body.items);
    const normalized = itemsProvided
      ? normalizeDailyItems(body.items, projectIds, report.author, hasGlobalScope(req))
      : null;
    const nonProjectProvided = Array.isArray(body.nonProject);
    const nonProject = nonProjectProvided ? normalizeNonProject(body.nonProject) : null;
    const planProvided = Array.isArray(body.planItems);
    const planItems = planProvided ? normalizePlanItems(body.planItems, projectIds) : null;
    const existingItems = normalized
      ? normalized.items
      : db.prepare('SELECT * FROM dailyReportItems WHERE reportId = ?').all(report.id);
    const existingNonProject = nonProject
      ? nonProject
      : db.prepare('SELECT * FROM dailyReportNonProject WHERE reportId = ?').all(report.id);
    const totalHours =
      (itemsProvided
        ? normalized.totalHours
        : existingItems.reduce((sum, item) => sum + (Number(item.hours) || 0), 0)) +
      (nonProjectProvided
        ? nonProject.reduce((sum, item) => sum + item.hours, 0)
        : existingNonProject.reduce((sum, item) => sum + (Number(item.hours) || 0), 0));
    const maxDailyHours = Number(configMap().maxDailyHours) || 12;
    if (totalHours > maxDailyHours) {
      throw httpError(400, `单日工时合计不能超过 ${maxDailyHours} 小时`);
    }
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE dailyReports
       SET reportDate = ?, summary = ?, completed = ?, blockers = ?, nextPlan = ?, totalHours = ?, updatedAt = ?
       WHERE id = ?`
    ).run(
      reportDate,
      body.summary !== undefined ? text(body.summary) : report.summary,
      body.completed !== undefined ? text(body.completed) : report.completed,
      body.blockers !== undefined ? text(body.blockers) : report.blockers,
      body.nextPlan !== undefined ? text(body.nextPlan) : report.nextPlan,
      totalHours,
      now,
      report.id
    );
    if (projectsProvided) replaceDailyReportProjects(report.id, projectEntries);
    if (normalized) replaceDailyReportItems(report.id, normalized.items);
    if (nonProject) replaceNonProject(report.id, nonProject);
    if (planItems) replacePlanItems(report.id, planItems);
    if (Array.isArray(body.tempTasks)) {
      replaceTempTasks(report.id, normalizeTempTasks(body.tempTasks, projectIds));
    }
    res.json({ report: dailyReportView(db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(report.id)) });
  })
);

app.post(
  '/api/daily-reports/:id/submit',
  route((req, res) => {
    assertPermission(req, 'daily:write');
    const report = db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(req.params.id);
    if (!report) throw httpError(404, '日报不存在');
    if (report.author !== req.actorName) throw httpError(403, '只能提交自己的日报');
    // 幂等门：只有草稿可以提交；submitted/reviewed/locked 重复调用直接返回，不再写库
    if (report.status !== 'draft') {
      return res.json({ report: dailyReportView(report), effects: [], autoCompleted: null });
    }
    const projectNotes = db
      .prepare('SELECT summary, plan FROM dailyReportProjects WHERE reportId = ?')
      .all(report.id);
    const hasProjectNotes = projectNotes.some((row) => text(row.summary) || text(row.plan));
    if (!hasProjectNotes && (!text(report.summary) || !text(report.nextPlan))) {
      throw httpError(409, '请至少填写一个项目的小结或计划，或补充个人当日进展与次日计划');
    }
    const projectIds = db
      .prepare('SELECT projectId FROM dailyReportProjects WHERE reportId = ?')
      .all(report.id)
      .map((row) => row.projectId);
    if (!projectIds.length) throw httpError(400, '请至少选择一个项目');
    const items = db.prepare('SELECT * FROM dailyReportItems WHERE reportId = ? ORDER BY id').all(report.id);
    const now = new Date().toISOString();
    const projectBeforeMap = new Map();
    projectIds.forEach((projectId) => {
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
      if (!project) return;
      const projectTasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(projectId);
      projectBeforeMap.set(projectId, rollupProject(projectTasks).confirmedProgress);
    });
    const autoCompleted = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      items.forEach((item) => {
        if (!item.taskId) {
          db.prepare('UPDATE dailyReportItems SET applied = 1, appliedAt = ? WHERE id = ?').run(now, item.id);
          return;
        }
        const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(item.taskId);
        if (!task) {
          db.prepare('UPDATE dailyReportItems SET applied = 1, appliedAt = ? WHERE id = ?').run(now, item.id);
          return;
        }
        const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.projectId);
        if (project?.status === 'planning') throw httpError(409, '项目尚未启动，暂不能写回任务进展');
        if (project?.status === 'in_progress') {
          const subState = deriveProjectSubState(project).subState;
          if (subState === 'startup_confirming') throw httpError(409, '启动确认未完成，暂不能写回任务进展');
          if (subState === 'change_reviewing') throw httpError(409, '变更审批中，暂不能写回任务进展');
        }
        if (project) assertProjectWritable(project, '提交日报进度');
        if (!hasGlobalScope(req) && !isTaskAssignee(task, report.author) && project?.owner !== report.author) {
          throw httpError(403, `任务「${task.title}」只能由负责人或项目负责人写回进度`);
        }
        if (db.prepare('SELECT COUNT(*) AS count FROM tasks WHERE parentId = ?').get(task.id).count > 0) {
          throw httpError(409, `任务「${task.title}」是父级节点，请填写叶子任务进展`);
        }
        const evidence = db
          .prepare('SELECT type, url, meta FROM dailyReportEvidence WHERE itemId = ? ORDER BY id')
          .all(item.id)
          .map((row) => ({ type: row.type, url: row.url, meta: safeJson(row.meta, {}) }));
        const method = task.measureMethod || 'remaining';
        const fallbackRemaining =
          item.remainingAfter == null && (method === 'remaining' || method === 'fifty50')
            ? remainingOf(task)
            : item.remainingAfter;

        // 与 applied* 快照比较，只应用未应用或已变更的部分；AC/数量为增量，重提时传差值
        const firstApply = !Number(item.applied);
        const appliedHours = firstApply ? 0 : Number(item.appliedHours) || 0;
        const appliedCount = firstApply ? 0 : Number(item.appliedCountDelta) || 0;
        const hoursDelta = (Number(item.hours) || 0) - appliedHours;
        const countDiff = (Number(item.countDelta) || 0) - appliedCount;
        const checkedNow = safeJson(item.checkedItemIds, []).map(Number).filter(Boolean);
        const checkedApplied = new Set(
          (safeJson(item.appliedCheckedIds, []) || []).map(Number).filter(Boolean)
        );
        const newCheckedIds = checkedNow.filter((id) => !checkedApplied.has(id));
        const remainingRelevant = method === 'remaining' || method === 'fifty50';
        const sameNullableNumber = (a, b) =>
          (a == null && b == null) ||
          (a != null && b != null && Math.abs(Number(a) - Number(b)) < 0.001);
        const remainingChanged =
          remainingRelevant && !sameNullableNumber(fallbackRemaining, item.appliedRemainingAfter);
        const entryStatus = item.entryStatus || 'in_progress';
        const statusChanged = entryStatus !== (item.appliedEntryStatus || '');
        const changed =
          firstApply ||
          hoursDelta !== 0 ||
          countDiff !== 0 ||
          newCheckedIds.length > 0 ||
          remainingChanged ||
          statusChanged;
        // 未变更的条目完全跳过：不重复累计、不重复插 checkin、不重复建验收
        if (!changed) return;

        const applied = applyReportItem({
          taskId: task.id,
          hours: hoursDelta,
          remainingAfter: fallbackRemaining,
          remainingIncreaseReason: text(item.remainingIncreaseReason),
          checkedItemIds: newCheckedIds,
          countDelta: countDiff,
          entryStatus,
          blockReason: text(item.blockReason),
          blockParty: text(item.blockParty),
          operator: report.author,
          reportId: report.id,
          itemId: item.id,
          reportDate: report.reportDate
        });
        let acceptanceId = item.acceptanceId ?? null;
        if (entryStatus === 'apply_complete') {
          const existingAcceptance = acceptanceId
            ? db.prepare('SELECT id, result FROM taskAcceptances WHERE id = ?').get(acceptanceId)
            : null;
          // pending/approved 复用；仅对「已退回且本次有变更」重新发起复审
          if (!existingAcceptance || (existingAcceptance.result === 'returned' && changed)) {
            const acceptance = createAcceptance({
              taskId: task.id,
              reportId: report.id,
              itemId: item.id,
              applicant: report.author,
              evidence
            });
            acceptanceId = acceptance.id;
          }
        }
        const noteParts = [];
        if (firstApply) noteParts.push(`日报提交：${Number(item.hours) || 0} 小时`);
        if (hoursDelta !== 0) noteParts.push(`工时${hoursDelta > 0 ? '+' : ''}${hoursDelta}`);
        if (countDiff !== 0) noteParts.push(`数量${countDiff > 0 ? '+' : ''}${countDiff}`);
        if (newCheckedIds.length) noteParts.push(`检查项+${newCheckedIds.length}`);
        if (remainingChanged) noteParts.push(`剩余→${fallbackRemaining ?? '-'}`);
        if (statusChanged) noteParts.push(`状态→${entryStatus}`);
        db.prepare(
          `INSERT INTO checkins
           (taskId, progress, previousProgress, note, blocker, author, createdAt, source, dailyReportId)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'daily_report', ?)`
        ).run(
          task.id,
          applied.after.confirmedProgress,
          applied.before.confirmedProgress,
          text(item.note) || noteParts.join('，') || '日报提交',
          text(item.blockReason) || text(item.blocker),
          report.author,
          now,
          report.id
        );
        db.prepare(
          `UPDATE dailyReportItems
           SET progressBefore = ?, progressAfter = ?, completed = ?, applied = 1, acceptanceId = ?,
               appliedHours = ?, appliedCountDelta = ?, appliedCheckedIds = ?,
               appliedRemainingAfter = ?, appliedEntryStatus = ?, appliedAt = ?
           WHERE id = ?`
        ).run(
          firstApply ? applied.before.selfProgress : item.progressBefore ?? applied.before.selfProgress,
          applied.after.selfProgress,
          entryStatus === 'apply_complete' ? 1 : 0,
          acceptanceId,
          Number(item.hours) || 0,
          Number(item.countDelta) || 0,
          JSON.stringify(checkedNow),
          fallbackRemaining == null ? null : fallbackRemaining,
          entryStatus,
          now,
          item.id
        );
        db.prepare('UPDATE projects SET updatedAt = ? WHERE id = ?').run(now, task.projectId);
      });
      const totalHours =
        items.reduce((sum, item) => sum + (Number(item.hours) || 0), 0) +
        db
          .prepare('SELECT COALESCE(SUM(hours), 0) AS hours FROM dailyReportNonProject WHERE reportId = ?')
          .get(report.id).hours;
      // P3：提交时冻结部门、条目与进度变化快照；补交上一期写 late/makeupForPeriod
      const submitDate = toDateStr();
      const late = report.reportDate < submitDate;
      const department = resolveAuthorDepartment(report.author);
      const makeupProject = projectIds.length
        ? db.prepare('SELECT * FROM projects WHERE id = ?').get(projectIds[0])
        : null;
      const makeupForPeriod = late && makeupProject
        ? periodKeyOfDate(report.reportDate, projectCycleOf(makeupProject))
        : '';
      const snapshot = buildSubmittedSnapshot(
        { ...report, status: 'submitted', submittedAt: now },
        { department, makeupForPeriod, backfilled: false }
      );
      db.prepare(
        `UPDATE dailyReports
         SET status = 'submitted', submittedAt = ?, updatedAt = ?, totalHours = ?, reapplyPending = 0,
             departmentId = ?, departmentNameSnapshot = ?, submittedSnapshot = ?, lateFlag = ?,
             makeupForPeriod = ?, revision = revision + 1
         WHERE id = ?`
      ).run(
        now,
        now,
        totalHours,
        department?.id ?? report.departmentId ?? null,
        department?.name ?? report.departmentNameSnapshot ?? '',
        JSON.stringify(snapshot),
        late ? 1 : 0,
        makeupForPeriod,
        report.id
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    const effects = projectIds.map((projectId) => {
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
      if (!project) return null;
      const projectTasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(projectId);
      const before = projectBeforeMap.get(projectId) ?? 0;
      const after = rollupProject(projectTasks).confirmedProgress;
      return {
        projectId,
        projectName: project.name,
        progressBefore: before,
        progressAfter: after,
        changed: before !== after
      };
    }).filter(Boolean);

    // 剩余工时上调且原因为需求/范围变更时，自动生成基线变更申请，等审批通过才改 BAC
    const baselineChanges = [];
    db.prepare('SELECT * FROM dailyReportItems WHERE reportId = ? AND taskId IS NOT NULL ORDER BY id')
      .all(report.id)
      .forEach((item) => {
        const change = baselineChangeFromItem(item, report.author);
        if (!change?.created) return;
        baselineChanges.push(change.id);
        const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(item.taskId);
        const project = task ? db.prepare('SELECT * FROM projects WHERE id = ?').get(task.projectId) : null;
        if (project?.owner) {
          notify({
            kind: 'project',
            title: '新的基线变更申请',
            body: `${report.author} 在日报中申请调整「${task.title}」的基线：${item.remainingIncreaseReason}`,
            recipient: project.owner,
            sender: report.author,
            link: '/changes'
          });
        }
      });

    const projects = projectIds
      .map((projectId) => db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId))
      .filter(Boolean);
    notifyTeam(
      projects.map((project) => project.owner).filter(Boolean),
      {
        kind: 'daily_report_published',
        title: `日报已提交：${report.author} · ${report.reportDate}`,
        body: `${report.author} 提交了 ${report.reportDate} 的日报，涉及项目「${projects
          .map((project) => project.name)
          .join('、')}」，进度已同步到任务与项目看板。`,
        sender: req.actorName,
        link: `/daily-reports/${report.id}`
      }
    );
    const submittedRow = db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(report.id);
    res.json({
      report: dailyReportView(submittedRow),
      makeup: makeupHint(submittedRow),
      department: submittedRow.departmentId
        ? { id: Number(submittedRow.departmentId), name: submittedRow.departmentNameSnapshot || '' }
        : null,
      effects,
      baselineChanges,
      autoCompleted: autoCompleted.map((item) => ({
        projectId: item.project.id,
        projectName: item.project.name,
        releaseHint: item.releaseHint
      }))
    });
  })
);

app.delete(
  '/api/daily-reports/:id',
  route((req, res) => {
    assertPermission(req, 'daily:write');
    const report = db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(req.params.id);
    if (!report) throw httpError(404, '日报不存在');
    if (report.author !== req.actorName) throw httpError(403, '只能删除自己的日报');
    if (report.status === 'submitted') throw httpError(409, '已提交的日报不可删除');
    db.prepare('DELETE FROM dailyReports WHERE id = ?').run(report.id);
    res.json({ ok: true });
  })
);

// ---------------- P3 周报（契约 §7） ----------------
function assertWeeklyEnabled() {
  if (!p3Flag('weekly')) throw httpError(404, '周报功能未启用', { code: 'WEEKLY_DISABLED' });
}

app.get(
  '/api/weekly-reports/pending-confirmations',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(pendingConfirmations({ id: req.user?.id ?? null, name: req.actorName }));
  })
);

app.get(
  '/api/weekly-reports/runs',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:admin');
    res.json(
      listWeeklyRuns({
        status: req.query.status,
        periodKey: req.query.periodKey,
        page: req.query.page,
        size: req.query.size
      })
    );
  })
);

app.get(
  '/api/weekly-reports',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    const scope = String(req.query.scope || 'mine');
    if (scope === 'department') assertPermission(req, 'weekly:viewDept');
    const actor = {
      ...(req.actor || {}),
      id: req.user?.id ?? req.actor?.id ?? null,
      name: req.actorName,
      departmentId: req.user?.departmentId ?? req.actor?.departmentId ?? null
    };
    res.json(
      listWeeklyReports(actor, {
        scope,
        projectId: req.query.projectId,
        departmentId: req.query.departmentId,
        periodKey: req.query.periodKey,
        status: req.query.status,
        page: req.query.page,
        size: req.query.size
      })
    );
  })
);

app.get(
  '/api/weekly-reports/:id/export',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    const format = String(req.query.format || 'md').toLowerCase() === 'csv' ? 'csv' : 'md';
    const result = exportWeeklyReport(req.params.id, format, { req });
    res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(result.filename)}"`);
    res.send(result.content);
  })
);

app.get(
  '/api/weekly-reports/:id',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(weeklyReportDetail(req.params.id, { revision: req.query.revision, req }));
  })
);

app.post(
  '/api/weekly-reports/generate',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    const body = req.body || {};
    if (body.projectId) {
      try {
        return res.json(
          generateWeeklyReport({
            projectId: body.projectId,
            periodKey: body.periodKey,
            periodStart: body.periodStart,
            trigger: 'manual',
            generatedBy: 'manual',
            req
          })
        );
      } catch (error) {
        if (error.status) throw error;
        throw httpError(500, `周报生成失败：${error.message}`, { code: 'WEEKLY_GENERATION_FAILED' });
      }
    }
    assertPermission(req, 'weekly:admin');
    const today = toDateStr();
    const projects = db
      .prepare("SELECT * FROM projects WHERE status IN ('in_progress', 'on_hold') ORDER BY id LIMIT 200")
      .all();
    const results = projects.map((project) => {
      try {
        const outcome = generateWeeklyReport({
          projectId: project.id,
          periodKey: body.periodKey,
          periodStart: body.periodStart,
          trigger: 'manual',
          generatedBy: 'manual',
          req
        });
        return { projectId: project.id, result: outcome.result, reportId: outcome.report?.id };
      } catch (error) {
        return { projectId: project.id, result: 'failed', error: error.message, code: error.code };
      }
    });
    return res.json({ date: today, results });
  })
);

app.post(
  '/api/weekly-reports/:id/regenerate',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(
      regenerateWeeklyReport(req.params.id, {
        reason: req.body?.reason,
        expectedRevision: req.body?.expectedRevision,
        req
      })
    );
  })
);

app.patch(
  '/api/weekly-reports/:id',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(
      updateWeeklyNarrative(req.params.id, {
        summary: req.body?.summary,
        nextPlan: req.body?.nextPlan,
        risksNarrative: req.body?.risksNarrative,
        expectedRevision: req.body?.expectedRevision,
        req
      })
    );
  })
);

app.post(
  '/api/weekly-reports/:id/publish',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(publishWeeklyReport(req.params.id, { expectedRevision: req.body?.expectedRevision, req }));
  })
);

app.post(
  '/api/weekly-reports/:id/confirm',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(confirmWeeklyReport(req.params.id, { revision: req.body?.revision, note: req.body?.note, req }));
  })
);

app.post(
  '/api/weekly-reports/:id/object',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(
      objectWeeklyReport(req.params.id, {
        revision: req.body?.revision,
        itemId: req.body?.itemId,
        reason: req.body?.reason,
        req
      })
    );
  })
);

app.post(
  '/api/weekly-reports/:id/objections/:objectionId/resolve',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(
      resolveWeeklyObjection(req.params.id, req.params.objectionId, {
        status: req.body?.status,
        resolution: req.body?.resolution,
        req
      })
    );
  })
);

app.post(
  '/api/weekly-reports/:id/lock',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(lockWeeklyReport(req.params.id, { expectedRevision: req.body?.expectedRevision, req }));
  })
);

app.post(
  '/api/weekly-reports/:id/reopen',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(
      reopenWeeklyReport(req.params.id, {
        reason: req.body?.reason,
        regenerate: Boolean(req.body?.regenerate),
        req
      })
    );
  })
);

app.post(
  '/api/weekly-reports/:id/remind',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(remindWeeklyReport(req.params.id, { req }));
  })
);

app.put(
  '/api/projects/:id/report-cycle',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    res.json(
      updateProjectReportCycle(req.params.id, {
        cycle: req.body?.cycle,
        anchorDate: req.body?.anchorDate,
        expectedVersion: req.body?.expectedVersion,
        req
      })
    );
  })
);

app.get(
  '/api/projects/:id/report-periods',
  route((req, res) => {
    assertWeeklyEnabled();
    assertPermission(req, 'weekly:view');
    const count = Number(req.query.count) || 6;
    res.json({ periods: projectReportPeriods(req.params.id, count), switches: p3Switches() });
  })
);

app.get('/api/dashboard/range', (req, res) => {
  res.json({
    weekStart: startOfWeek(),
    weekEnd: endOfWeek(),
    rangeLabel: dateRangeLabel(startOfWeek(), endOfWeek())
  });
});

// ---------------- P4a 我的工作（契约 §8） ----------------
// 开关关闭时整组接口 404，前端回旧工作台；数据保留，重新开启继续生效。
app.use(['/api/workbench', '/api/work-items'], (req, res, next) => {
  if (p4Flag('workbench')) return next();
  next(httpError(404, '工作台未启用', { code: 'WORKBENCH_DISABLED' }));
});

function workbenchActor(req) {
  // req.actor 是展示视图，不含 userId；个人状态按 systemUsers.id 归属
  return { ...(req.actor || {}), id: req.user?.id ?? null };
}

function workbenchScopeOf(req) {
  const scope = ['self', 'team', 'department'].includes(String(req.query.scope))
    ? String(req.query.scope)
    : 'self';
  if (scope === 'self') return scope;
  if (!p4Flag('manager_view')) {
    throw httpError(403, '团队工作台未启用', { code: 'WORKBENCH_SCOPE_FORBIDDEN' });
  }
  assertPermission(req, 'workbench:viewTeam');
  const dataScope = req.actor?.dataScope;
  if (!['department', 'departmentAndSub', 'all'].includes(dataScope)) {
    throw httpError(403, '当前数据范围不能查看团队工作台', { code: 'WORKBENCH_SCOPE_FORBIDDEN' });
  }
  return scope;
}

app.get(
  '/api/workbench',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    const scope = workbenchScopeOf(req);
    const view = String(req.query.view) === 'list' ? 'list' : 'quadrants';
    const payload = workbenchPayload(workbenchActor(req), { scope, view, manager: workbenchActor(req) });
    // P5a：升级计数单独挂在 counts 之外，保持 P4「total = 四象限之和 = 来源之和」不变量
    payload.upgrade = p5Flag('release') ? upgradeCounters(req.actorName) : null;
    res.json(payload);
  })
);

app.get(
  '/api/workbench/sources',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    res.json(sourcesPayload(workbenchActor(req)));
  })
);

app.get(
  '/api/work-items/counts',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    const scope = workbenchScopeOf(req);
    const payload = countsPayload(workbenchActor(req), { scope, manager: workbenchActor(req) });
    payload.upgrade = p5Flag('release') ? upgradeCounters(req.actorName) : null;
    res.json(payload);
  })
);

app.get(
  '/api/work-items/history',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    const requested = Number(req.query.userId);
    if (Number.isInteger(requested) && requested > 0 && requested !== Number(req.user?.id)) {
      assertPermission(req, 'workbench:admin');
    }
    res.json(
      workItemHistory(workbenchActor(req), {
        state: req.query.state,
        from: req.query.from,
        to: req.query.to,
        page: req.query.page,
        size: req.query.size,
        userId: Number.isInteger(requested) && requested > 0 ? requested : null
      })
    );
  })
);

app.get(
  '/api/work-items',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    res.json(listWorkItems(workbenchActor(req), req.query));
  })
);

app.post(
  '/api/work-items/:key/snooze',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    res.json(snoozeItem(workbenchActor(req), req.params.key, req.body || {}, req));
  })
);

app.post(
  '/api/work-items/:key/done',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    res.json(doneItem(workbenchActor(req), req.params.key, req.body || {}, req));
  })
);

app.post(
  '/api/work-items/:key/restore',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    res.json(restoreItem(workbenchActor(req), req.params.key, req.body || {}, req));
  })
);

app.patch(
  '/api/work-items/:key/state',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    res.json(patchItemState(workbenchActor(req), req.params.key, req.body || {}, req));
  })
);

app.post(
  '/api/work-items/batch',
  route((req, res) => {
    assertPermission(req, 'workbench:view');
    res.json(batchItems(workbenchActor(req), req.body || {}, req));
  })
);

// ---------------- Team (团队管理) ----------------
function teamMemberNames() {
  return db
    .prepare('SELECT u.name FROM teamMembers m JOIN systemUsers u ON u.id = m.userId')
    .all()
    .map((row) => row.name);
}

function teamAccountView(row) {
  return {
    membershipId: row.membershipId,
    userId: row.userId,
    name: row.name,
    employeeId: row.employeeId || '',
    roleLabel: row.roleLabel,
    roleKey: row.roleKey,
    position: row.position || '',
    accountStatus: row.accountStatus
  };
}

/** 部门口径：系统管理员可跨部门，团队管理角色只能维护自己所属部门的团队 */
function departmentScope(req) {
  if (can(req.actor, 'system:team')) return null;
  return db
    .prepare(
      `SELECT DISTINCT t.departmentId AS departmentId
       FROM teamMembers m
       JOIN teams t ON t.id = m.teamId
       JOIN systemUsers u ON u.id = m.userId
       WHERE u.name = ? AND t.departmentId IS NOT NULL`
    )
    .all(req.actor.name)
    .map((row) => Number(row.departmentId));
}

function scopeDenied() {
  return httpError(403, '只能维护自己所属部门的团队，跨部门调整请联系系统管理员');
}

function assertTeamScope(req, departmentId) {
  const scope = departmentScope(req);
  if (!scope) return;
  if (departmentId !== null && scope.includes(Number(departmentId))) return;
  throw scopeDenied();
}

function assertTeamAccess(req) {
  if (can(req.actor, 'team:members') || can(req.actor, 'system:team')) return;
  assertPermission(req, 'team:members');
}

/** 新建团队的归属部门：管理员显式挑选，团队管理角色固定落在自己所属部门 */
function resolveTeamDepartment(req, requested) {
  const scope = departmentScope(req);
  const id = Number(requested) || null;
  if (!scope) {
    if (!id) throw httpError(400, '请选择团队所属部门');
    if (!db.prepare('SELECT id FROM departments WHERE id = ?').get(id)) throw httpError(404, '部门不存在');
    return id;
  }
  if (!scope.length) throw httpError(403, '你还不在任何团队名下，先由系统管理员把你加入团队');
  if (id && !scope.includes(id)) throw scopeDenied();
  return id || scope[0];
}

function teamViews(scope = null) {
  const departments = db.prepare('SELECT * FROM departments ORDER BY id').all();
  const managerNames = new Map(
    db.prepare('SELECT id, name FROM systemUsers').all().map((row) => [Number(row.id), row.name])
  );
  const teamRows = db
    .prepare('SELECT * FROM teams ORDER BY departmentId IS NULL, departmentId, id')
    .all();
  const members = db
    .prepare(
      `SELECT m.id AS membershipId, m.userId, m.position, m.teamId,
              u.name, u.employeeId, u.status AS accountStatus,
              r.label AS roleLabel, r.key AS roleKey
       FROM teamMembers m
       JOIN systemUsers u ON u.id = m.userId
       JOIN systemRoles r ON r.id = u.roleId
       WHERE COALESCE(u.isService, 0) = 0
       ORDER BY m.teamId, m.id`
    )
    .all();
  const unassigned = db
    .prepare(
      `SELECT u.id AS userId, u.name, u.employeeId, u.status AS accountStatus,
              r.label AS roleLabel, r.key AS roleKey
       FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
       WHERE u.id NOT IN (SELECT userId FROM teamMembers) AND COALESCE(u.isService, 0) = 0
       ORDER BY u.id`
    )
    .all();
  const visibleTeams = (scope
    ? teamRows.filter((team) => team.departmentId !== null && scope.includes(Number(team.departmentId)))
    : teamRows
  ).map((team) => ({
    ...team,
    departmentId: team.departmentId === null ? null : Number(team.departmentId),
    members: members.filter((row) => row.teamId === team.id).map(teamAccountView)
  }));
  const visibleDepartments = scope
    ? departments.filter((department) => scope.includes(Number(department.id)))
    : departments;
  return {
    departments: visibleDepartments.map((department) => {
      const owned = visibleTeams.filter((team) => team.departmentId === Number(department.id));
      const managerName = department.managerId ? managerNames.get(Number(department.managerId)) || null : null;
      return {
        ...department,
        // S3b/S3.2：managerId 是部门负责人唯一真相源；lead 是旧版本的兼容镜像字段，
        // 写入负责人时同步回写（write-through），回退旧代码仍能按 lead 读到同一负责人。
        lead: managerName || '',
        managerName,
        teamCount: owned.length,
        memberCount: owned.reduce((sum, team) => sum + team.members.length, 0)
      };
    }),
    teams: visibleTeams,
    unassigned: unassigned.map((row) => teamAccountView({ ...row, membershipId: null, position: '' }))
  };
}

app.get(
  '/api/team/members',
  route((req, res) => {
    assertTeamAccess(req);
    res.json(teamViews(departmentScope(req)));
  })
);

/**
 * S3b / I5：部门负责人只认 systemUsers.id。兼容三种入参：
 * managerId（数字）、manager / lead（姓名，旧前端字段）。空值表示清空负责人。
 */
function resolveDepartmentManager(rawValue) {
  if (rawValue === undefined) return undefined;
  // S3.2：管理端与测试会直接传数字 managerId，text() 只接受字符串，需先归一化，避免被当成空值清空负责人
  const value =
    rawValue === null ? '' : typeof rawValue === 'number' ? String(rawValue) : text(rawValue);
  if (!value) return null;
  const byId = /^\d+$/.test(value) ? Number(value) : null;
  const user = byId
    ? db.prepare('SELECT id, name, status FROM systemUsers WHERE id = ?').get(byId)
    : db.prepare('SELECT id, name, status FROM systemUsers WHERE name = ?').get(value);
  if (!user) throw httpError(400, `部门负责人「${value}」不是有效账号`, { field: 'managerId' });
  if (user.status !== 'active') {
    throw httpError(400, `部门负责人「${user.name}」账号已停用`, { field: 'managerId' });
  }
  return Number(user.id);
}

app.post(
  '/api/team/departments',
  route((req, res) => {
    assertPermission(req, 'system:team');
    const name = text(req.body?.name);
    if (name.length < 2) throw httpError(400, '请填写部门名称');
    if (db.prepare('SELECT id FROM departments WHERE name = ?').get(name)) {
      throw httpError(409, `「${name}」已经存在`);
    }
    const managerId = resolveDepartmentManager(req.body?.managerId ?? req.body?.manager ?? req.body?.lead) ?? null;
    const managerName = managerId
      ? db.prepare('SELECT name FROM systemUsers WHERE id = ?').get(managerId)?.name || ''
      : '';
    const now = new Date().toISOString();
    db
      .prepare(
        'INSERT INTO departments (name, lead, managerId, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(name, managerName, managerId, text(req.body?.description), now, now);
    audit(req.actor, 'create_department', name, '新建部门');
    res.status(201).json(teamViews(departmentScope(req)));
  })
);

app.patch(
  '/api/team/departments/:id',
  route((req, res) => {
    assertPermission(req, 'system:team');
    const department = db.prepare('SELECT * FROM departments WHERE id = ?').get(Number(req.params.id));
    if (!department) throw httpError(404, '部门不存在');
    const body = req.body || {};
    const name = body.name === undefined ? department.name : text(body.name);
    if (name.length < 2) throw httpError(400, '请填写部门名称');
    const duplicated = db
      .prepare('SELECT id FROM departments WHERE name = ? AND id <> ?')
      .get(name, department.id);
    if (duplicated) throw httpError(409, `「${name}」已经存在`);
    const resolved = resolveDepartmentManager(body.managerId ?? body.manager ?? body.lead);
    const managerId = resolved === undefined ? department.managerId ?? null : resolved;
    // S3.2：lead 与 managerId 双写，旧版本代码回退后仍读到同一负责人
    const managerName = managerId
      ? db.prepare('SELECT name FROM systemUsers WHERE id = ?').get(managerId)?.name || ''
      : '';
    db.prepare(
      'UPDATE departments SET name = ?, lead = ?, managerId = ?, description = ?, updatedAt = ? WHERE id = ?'
    ).run(
      name,
      managerName,
      managerId,
      body.description === undefined ? department.description : text(body.description),
      new Date().toISOString(),
      department.id
    );
    audit(req.actor, 'update_department', name, '调整部门信息');
    res.json(teamViews(departmentScope(req)));
  })
);

app.delete(
  '/api/team/departments/:id',
  route((req, res) => {
    assertPermission(req, 'system:team');
    const department = db.prepare('SELECT * FROM departments WHERE id = ?').get(Number(req.params.id));
    if (!department) throw httpError(404, '部门不存在');
    const teamCount = db
      .prepare('SELECT COUNT(*) AS count FROM teams WHERE departmentId = ?')
      .get(department.id).count;
    if (teamCount > 0) {
      throw httpError(409, `「${department.name}」下还有 ${teamCount} 个团队，先把它们移到其他部门`);
    }
    db.prepare('DELETE FROM departments WHERE id = ?').run(department.id);
    audit(req.actor, 'delete_department', department.name, '删除部门');
    res.json(teamViews(departmentScope(req)));
  })
);

app.post(
  '/api/team/teams',
  route((req, res) => {
    assertTeamAccess(req);
    const name = text(req.body?.name);
    if (name.length < 2) throw httpError(400, '请填写团队名称');
    if (db.prepare('SELECT id FROM teams WHERE name = ?').get(name)) {
      throw httpError(409, `「${name}」已经存在`);
    }
    const departmentId = resolveTeamDepartment(req, req.body?.departmentId);
    const departmentName = db
      .prepare('SELECT name FROM departments WHERE id = ?')
      .get(departmentId).name;
    const now = new Date().toISOString();
    db
      .prepare(
        'INSERT INTO teams (departmentId, name, lead, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(departmentId, name, text(req.body?.lead), text(req.body?.description), now, now);
    audit(req.actor, 'create_team', name, `在「${departmentName}」下新建团队`);
    res.status(201).json(teamViews(departmentScope(req)));
  })
);

app.patch(
  '/api/team/teams/:id',
  route((req, res) => {
    assertTeamAccess(req);
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(Number(req.params.id));
    if (!team) throw httpError(404, '团队不存在');
    assertTeamScope(req, team.departmentId);
    const body = req.body || {};
    const name = body.name === undefined ? team.name : text(body.name);
    if (name.length < 2) throw httpError(400, '请填写团队名称');
    const duplicated = db.prepare('SELECT id FROM teams WHERE name = ? AND id <> ?').get(name, team.id);
    if (duplicated) throw httpError(409, `「${name}」已经存在`);
    let departmentId = team.departmentId === null ? null : Number(team.departmentId);
    let departmentChanged = false;
    if (body.departmentId !== undefined) {
      const next = Number(body.departmentId) || null;
      if (next !== departmentId) {
        assertPermission(req, 'system:team');
        if (!next) throw httpError(400, '请选择目标部门');
        if (!db.prepare('SELECT id FROM departments WHERE id = ?').get(next)) {
          throw httpError(404, '部门不存在');
        }
        departmentId = next;
        departmentChanged = true;
      }
    }
    // S3.3：改团队部门同样不能绕过成员主部门校验，否则成员会同时属于两套部门口径。
    if (departmentChanged && departmentId !== null) {
      const conflicts = db
        .prepare(
          `SELECT u.id, u.name, u.departmentId
           FROM teamMembers m JOIN systemUsers u ON u.id = m.userId
           WHERE m.teamId = ? AND u.departmentId IS NOT NULL AND u.departmentId <> ?`
        )
        .all(team.id, departmentId);
      if (conflicts.length) {
        throw httpError(
          409,
          `团队中 ${conflicts.length} 名成员的主部门与目标部门不一致（${conflicts
            .map((member) => member.name)
            .join('、')}），请先调整成员主部门`,
          {
            code: 'DEPARTMENT_MISMATCH',
            details: {
              members: conflicts.map((member) => ({
                id: Number(member.id),
                name: member.name,
                departmentId: Number(member.departmentId)
              }))
            }
          }
        );
      }
    }
    db.prepare(
      'UPDATE teams SET departmentId = ?, name = ?, lead = ?, description = ?, updatedAt = ? WHERE id = ?'
    ).run(
      departmentId,
      name,
      body.lead === undefined ? team.lead : text(body.lead),
      body.description === undefined ? team.description : text(body.description),
      new Date().toISOString(),
      team.id
    );
    audit(req.actor, 'update_team', name, '调整团队信息');
    res.json(teamViews(departmentScope(req)));
  })
);

app.delete(
  '/api/team/teams/:id',
  route((req, res) => {
    assertTeamAccess(req);
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(Number(req.params.id));
    if (!team) throw httpError(404, '团队不存在');
    assertTeamScope(req, team.departmentId);
    const memberCount = db
      .prepare('SELECT COUNT(*) AS count FROM teamMembers WHERE teamId = ?')
      .get(team.id).count;
    db.prepare('DELETE FROM teams WHERE id = ?').run(team.id);
    audit(req.actor, 'delete_team', team.name, `删除团队，${memberCount} 名成员回到未分配`);
    res.json(teamViews(departmentScope(req)));
  })
);

app.post(
  '/api/team/teams/:id/members',
  route((req, res) => {
    assertTeamAccess(req);
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(Number(req.params.id));
    if (!team) throw httpError(404, '团队不存在');
    assertTeamScope(req, team.departmentId);
    const user = db.prepare('SELECT * FROM systemUsers WHERE id = ?').get(Number(req.body?.userId));
    if (!user) throw httpError(404, '成员账号不存在');
    // S3.2：主部门以 systemUsers.departmentId 为唯一真相源，团队部门只做组织分组。
    // 两者已存在且不一致时拒绝入队，避免同一人出现两套部门归属。
    if (user.departmentId && team.departmentId && Number(user.departmentId) !== Number(team.departmentId)) {
      throw httpError(
        409,
        `「${user.name}」的主部门与该团队所属部门不一致，请先在用户管理中调整主部门`,
        { code: 'DEPARTMENT_MISMATCH' }
      );
    }
    const now = new Date().toISOString();
    // 一人只归属一个团队，加入新团队即从原团队移出
    db.prepare('DELETE FROM teamMembers WHERE userId = ?').run(user.id);
    db.prepare('INSERT INTO teamMembers (teamId, userId, position, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run(
      team.id,
      user.id,
      text(req.body?.position),
      now,
      now
    );
    // S3b / I5：用户主部门以 systemUsers.departmentId 为准；未归属时按所在团队部门补齐，
    // 已显式设置的主部门不因入队被覆盖，避免「团队成员」与「用户部门」两套真相。
    if (!user.departmentId && team.departmentId) {
      db.prepare('UPDATE systemUsers SET departmentId = ?, updatedAt = ? WHERE id = ?').run(
        Number(team.departmentId),
        now,
        user.id
      );
    }
    audit(req.actor, 'add_team_member', team.name, `${user.name} 加入团队`);
    res.status(201).json(teamViews(departmentScope(req)));
  })
);

app.patch(
  '/api/team/members/:id',
  route((req, res) => {
    assertTeamAccess(req);
    const membership = db
      .prepare(
        `SELECT m.*, u.name, t.departmentId AS departmentId
         FROM teamMembers m
         JOIN systemUsers u ON u.id = m.userId
         JOIN teams t ON t.id = m.teamId
         WHERE m.id = ?`
      )
      .get(Number(req.params.id));
    if (!membership) throw httpError(404, '成员不在任何团队');
    assertTeamScope(req, membership.departmentId);
    db.prepare('UPDATE teamMembers SET position = ?, updatedAt = ? WHERE id = ?').run(
      text(req.body?.position),
      new Date().toISOString(),
      membership.id
    );
    audit(req.actor, 'update_team_position', membership.name, `岗位改为「${text(req.body?.position) || '未设定'}」`);
    res.json(teamViews(departmentScope(req)));
  })
);

app.delete(
  '/api/team/members/:id',
  route((req, res) => {
    assertTeamAccess(req);
    const membership = db
      .prepare(
        `SELECT m.*, u.name, t.departmentId AS departmentId
         FROM teamMembers m
         JOIN systemUsers u ON u.id = m.userId
         JOIN teams t ON t.id = m.teamId
         WHERE m.id = ?`
      )
      .get(Number(req.params.id));
    if (!membership) throw httpError(404, '成员不在任何团队');
    assertTeamScope(req, membership.departmentId);
    db.prepare('DELETE FROM teamMembers WHERE id = ?').run(membership.id);
    audit(req.actor, 'remove_team_member', membership.name, '移出团队');
    res.json(teamViews(departmentScope(req)));
  })
);

app.get(
  '/api/team/cockpit',
  route((req, res) => {
    assertPermission(req, 'team:view');
    const weekStart = startOfWeek();
    const weekEnd = endOfWeek();
    const today = toDateStr();
    // S0-3：成员、项目与团队数统一按 dataScope/部门收敛，页面内各指标共用同一集合
    // S1.2：显式 departmentId 覆盖演员范围（越权已由 assertDepartmentAllowed 拦截）
    const requested = requestedDepartment(req);
    const scopeView = managementScope(req, requested || {});
    const scopeDepartment = requested
      ? { id: requested.departmentId, name: departmentNameOf(requested.departmentId) || '' }
      : null;
    // S1.2：日报应到/未交/CSV 分母与人员与报表共用 dailyScope，成员不跨部门；
    // project/self 档位没有部门归属时沿用可见项目参与人口径，避免扩大到全部门
    const daily = scopeView.departmentIds
      ? dailyScope(scopeView.departmentIds)
      : scopeView.global
        ? dailyScope(null)
        : { names: scopeView.names || new Set() };
    const memberNames = scopeView.names ?? new Set(teamMemberNames());
    const isMember = (name) => Boolean(name) && memberNames.has(name);
    const inScopeProject = (projectId) =>
      scopeView.projectIds === null || scopeView.projectIds.has(Number(projectId));
    const tasks = allTasks();
    const requirements = db
      .prepare(
        `SELECT r.*, p.code AS projectCode, p.name AS projectName
         FROM requirements r
         LEFT JOIN projects p ON p.id = r.projectId
         ORDER BY r.createdAt DESC`
      )
      .all()
      .filter((row) => isMember(row.proposer));
    const tasksByProject = new Map();
    for (const task of tasks) {
      const list = tasksByProject.get(Number(task.projectId)) || [];
      list.push(task);
      tasksByProject.set(Number(task.projectId), list);
    }
    const projects = projectRows()
      // P2-1：人群与部门看板一致——排除已归档，全部状态都计入平均确认进度
      .filter((row) => !row.archivedAt && inScopeProject(row.id) && isMember(row.owner))
      .map((row) => {
        // S2 / I11：驾驶舱项目进度改取「叶子任务 BAC 加权确认进度」，与部门看板、项目详情一致
        const rollup = rollupProject(tasksByProject.get(Number(row.id)) || []);
        return {
          ...projectWithContext(row, tasks),
          confirmedProgress: rollup.confirmedProgress,
          progressWeight: rollup.weight
        };
      });
    const issues = scopeIssues(
      req,
      issueRows()
        .filter((row) => isMember(row.owner) || isMember(row.reporter))
        .map(issueView)
    );
    const software = softwareRows()
      .filter((row) => isMember(row.owner))
      .map(softwareView);
    const checkins = db
      .prepare('SELECT * FROM checkins ORDER BY createdAt DESC')
      .all()
      .filter((row) => isMember(row.author));
    const departmentIds = scopeView.departmentIds;
    const teamCount =
      departmentIds === null
        ? db.prepare('SELECT COUNT(*) AS c FROM teams').get().c
        : departmentIds.length
          ? db
              .prepare(
                `SELECT COUNT(*) AS c FROM teams WHERE departmentId IN (${departmentIds
                  .map(() => '?')
                  .join(',')})`
              )
              .get(...departmentIds).c
          : 0;

    res.json({
      scope: {
        memberCount: memberNames.size,
        teamCount,
        dataScope: dataScopeOf(req),
        departmentIds,
        // S1.2：显式按部门查看时回传部门名，供页头与 CSV 口径行使用
        department: scopeDepartment,
        includeSub: requested ? requested.includeSub : null,
        // 应报人数：与「人员与报表」应报人数同一分母
        reporters: daily.names.size
      },
      management: managementOverview({
        requirements,
        projects,
        tasks: tasks.filter((task) => assigneesOf(task).some(isMember) && inScopeProject(task.projectId)),
        issues,
        visibleSoftware: software,
        checkins,
        weekStart,
        weekEnd,
        today,
        names: memberNames,
        reportNames: daily.names
      })
    });
  })
);

// ---------------- System settings (RBAC) ----------------
function resolveWorkspace(userId, activeTeamId) {
  // 找到用户归属的所有团队（含部门信息）
  const allTeams = db
    .prepare(
      `SELECT t.id AS teamId, t.name AS teamName, t.lead, t.description,
              d.id AS deptId, d.name AS deptName,
              tm.position
       FROM teamMembers tm
       JOIN teams t ON t.id = tm.teamId
       LEFT JOIN departments d ON d.id = t.departmentId
       WHERE tm.userId = ?
       ORDER BY d.id, t.id`
    )
    .all(userId);

  if (!allTeams.length) {
    return {
      current: null,
      teams: []
    };
  }

  // 确定当前活动团队
  let currentId = activeTeamId;
  const belongs = allTeams.some((t) => t.teamId === currentId);
  if (!belongs) currentId = allTeams[0].teamId;

  const teams = allTeams.map((t) => ({
    teamId: t.teamId,
    teamName: t.teamName,
    deptId: t.deptId ?? null,
    deptName: t.deptName ?? null,
    lead: t.lead,
    description: t.description,
    position: t.position,
    isCurrent: t.teamId === currentId
  }));

  const current = teams.find((t) => t.isCurrent) || teams[0];
  return { current, teams };
}

function sessionPayload(req) {
  const workspace = resolveWorkspace(req.user.id, req.user.activeTeamId);
  const permissionsVersion = (() => {
    const roleUpdated = db.prepare('SELECT updatedAt FROM systemRoles WHERE id = ?').get(req.user.roleId)?.updatedAt || '';
    const userUpdated = req.user.updatedAt || '';
    const menuUpdated = db.prepare('SELECT MAX(updatedAt) AS value FROM menus').get()?.value || '';
    return [roleUpdated, userUpdated, menuUpdated].sort().filter(Boolean).pop() || null;
  })();
  const user = userPayload(req.user);
  if (!user.departmentName) user.departmentName = workspace.current?.deptName ?? null;
  // 花名册角色目录：只用于展示成员角色标签，不包含账号状态与会话信息
  const memberRoles = db
    .prepare(
      `SELECT u.name, r.label AS roleLabel
       FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
       WHERE u.status = 'active' ORDER BY u.id`
    )
    .all();

  return {
    actor: req.actor,
    user,
    profile: {
      employeeId: req.user.employeeId || '',
      email: req.user.email || '',
      roleLabel: req.user.roleLabel,
      departmentId: req.user.departmentId ?? null,
      departmentName: user.departmentName ?? null,
      createdAt: req.user.createdAt || '',
      lastActiveAt: req.user.lastActiveAt || ''
    },
    workspace,
    permissionGroups: PERMISSION_GROUPS,
    // P1：permissions = 有效权限码数组；permissionGroups 才是目录
    permissions: mergePermissions(req.user.rolePermissions, req.user.extraPermissions),
    permissionsVersion,
    menus: menusFor(req.user),
    // P2/P3 分阶段开关：关闭时前端同步隐藏入口（P2d/P3 UI 评审）
    // weekly 与 deptDaily 相互独立：只关一个时另一个入口与页签仍可用
    features: {
      state: p2Flag('state'),
      board: p2Flag('board'),
      trace: p2Flag('trace'),
      milestone: p2Flag('milestone'),
      weekly: p3Flag('weekly'),
      deptDaily: p3Flag('dept_daily'),
      // P4a：工作台开关随会话下发，前端 P4b 据此决定入口与只读态
      workbench: p4Flag('workbench'),
      workbenchState: p4Flag('state'),
      managerView: p4Flag('manager_view'),
      mergeInbox: p4Flag('merge_inbox'),
      // P5a：制品与发布开关随会话下发，前端据此隐藏入口
      upgradeArtifact: p5Flag('artifact'),
      upgradeRelease: p5Flag('release'),
      upgradeGateMode: p5GateMode(),
      // P5b：设备侧能力开关
      upgradeService: p5Flag('upgrade'),
      upgradeDeviceTokens: p5Flag('device_tokens'),
      upgradeRollback: p5Flag('rollback'),
      upgradeRange: p5Flag('range'),
      upgradeAutoPause: p5Flag('auto_pause')
    },
    auth: {
      mode: req.authMode,
      expiresAt: req.session?.absoluteExpiresAt || null,
      idleExpiresAt: req.session?.idleExpiresAt || null
    },
    memberRoles
  };
}

app.get(
  '/api/session',
  route((req, res) => {
    db.prepare('UPDATE systemUsers SET lastActiveAt = ? WHERE id = ?').run(
      new Date().toISOString(),
      req.user.id
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json(sessionPayload(req));
  })
);

/** 切换当前活动团队；只有归属该团队才能切过去。 */
app.post(
  '/api/session/workspace',
  route(async (req, res) => {
    const { teamId } = req.body || {};
    const targetId = Number(teamId);
    if (!targetId || !Number.isFinite(targetId)) throw httpError(400, 'teamId 必填');

    const userRow = { id: req.user.id };

    const member = db
      .prepare('SELECT teamId FROM teamMembers WHERE userId = ? AND teamId = ?')
      .get(userRow.id, targetId);
    if (!member) throw httpError(403, '你未归属该团队，无法切换');

    db.prepare('UPDATE systemUsers SET activeTeamId = ? WHERE id = ?').run(targetId, userRow.id);
    res.json({ ok: true, workspace: resolveWorkspace(userRow.id, targetId) });
  })
);

/** 个人信息面板与消息中心共用的轻量摘要：未读消息、待我处理事项、最近动态。 */
app.get(
  '/api/session/inbox',
  route((req, res) => {
    const recipient = req.actorName;
    const notificationRows = db
      .prepare(
        'SELECT * FROM notifications WHERE recipient = ? ORDER BY createdAt DESC, id DESC'
      )
      .all(recipient);
    const unread = notificationRows.filter((row) => !row.read).length;

    // 顺序评审链只轮到第一个未决策节点，后面排队的人不算「待我处理」
    const countActivePending = (table, parentTable, foreignKey, parentStatuses) => {
      const parents = db
        .prepare(`SELECT id FROM ${parentTable} WHERE status IN (${parentStatuses.map(() => '?').join(',')})`)
        .all(...parentStatuses)
        .map((row) => row.id);
      if (!parents.length) return 0;
      const nodes = db
        .prepare(
          `SELECT * FROM ${table} WHERE ${foreignKey} IN (${parents.map(() => '?').join(',')}) AND decision = 'pending'`
        )
        .all(...parents);
      const active = new Map();
      for (const node of nodes) {
        const current = active.get(node[foreignKey]);
        if (!current || node.sequence < current.sequence) active.set(node[foreignKey], node);
      }
      return [...active.values()].filter((node) => safeJson(node.reviewers, []).includes(recipient)).length;
    };

    const requirementTodos =
      countActivePending('requirementReviewNodes', 'requirements', 'requirementId', ['reviewing']) +
      countActivePending('requirementChangeNodes', 'requirementChanges', 'changeId', ['reviewing']);
    const changeTodos = countActivePending('projectChangeNodes', 'projectChanges', 'changeId', ['reviewing']);
    const versionTodos = countActivePending('softwareReviewNodes', 'softwareReviews', 'reviewId', ['reviewing']);

    const today = toDateStr(new Date());
    const myTasks = db
      .prepare(
        `SELECT COUNT(*) AS count FROM tasks t
         WHERE (t.assignee = ? OR t.assignees LIKE ?) AND t.progress < 100 AND t.dueDate IS NOT NULL AND t.dueDate < ?`
      )
      .get(recipient, `%${recipient}%`, today).count;
    const myDraftReports = db
      .prepare("SELECT COUNT(*) AS count FROM dailyReports WHERE author = ? AND status = 'draft'")
      .get(recipient).count;

    const groupCount = (prefixes) =>
      notificationRows.filter((row) => !row.read && prefixes.some((prefix) => row.kind.startsWith(prefix))).length;

    res.json({
      unread,
      total: notificationRows.length,
      groups: [
        { key: 'approval', label: '评审与审批', count: groupCount(['review_', 'req_', 'change_']), link: '/notifications?filter=unread' },
        { key: 'delivery', label: '项目与任务', count: groupCount(['project_', 'task_']), link: '/projects' },
        { key: 'issue', label: 'Issue', count: groupCount(['issue_']), link: '/issues' },
        { key: 'daily', label: '日报', count: groupCount(['daily_report_']), link: '/daily-reports' }
      ],
      todos: [
        { key: 'requirement', label: '待我评审需求', count: requirementTodos, link: '/requirements' },
        { key: 'change', label: '待我审批变更', count: changeTodos, link: '/projects' },
        { key: 'version', label: '待我评审版本', count: versionTodos, link: '/software' },
        { key: 'task', label: '我负责的逾期任务', count: myTasks, link: '/' },
        { key: 'daily', label: '我的草稿日报', count: myDraftReports, link: '/daily-reports' }
      ],
      latest: notificationRows.slice(0, 5).map(notificationView)
    });
  })
);

// ---------------- P1 审批引擎（approval-engine §11） ----------------
function approvalCtx(req) {
  return {
    actor: req.actor,
    actorId: req.user?.id ?? null,
    actorName: req.actorName,
    actorType: 'user',
    ip: req.ip,
    requestId: req.auditContext?.requestId || ''
  };
}

/** 令牌不能做审批写动作（契约 §0 第 7 条） */
function assertApprovalWrite(req) {
  if (req.authMode === 'token') {
    throw httpError(403, '令牌不能执行审批写动作，请由人工在页面处理', { code: 'TOKEN_NOT_ALLOWED' });
  }
}

/** 各流程发起所需业务权限（B1，与旧 URL 的入口口径对齐） */
const APPROVAL_CREATE_PERMISSIONS = {
  requirementReview: ['requirement:create'],
  projectChange: ['project:change'],
  softwareRelease: ['software:review'],
  taskAcceptance: ['project:task'],
  projectInitiation: ['project:create'],
  upgradePublish: ['software:release']
};

/**
 * 创建审批的业务鉴权（B1）：flowKey↔bizType 白名单 + 发起权限 + 业务实体可见性。
 * 越权与实体不可见分别返回 403 / 404，避免通过统一审批入口绕过旧业务入口。
 */
function assertApprovalCreateAllowed(req, body = {}) {
  const flowKey = text(body.flowKey);
  const flowEntry = FLOW_CATALOG[flowKey];
  if (!flowEntry) throw httpError(404, '审批流不存在', { code: 'APPROVAL_FLOW_NOT_FOUND' });
  const bizType = text(body.bizType) || flowEntry.bizType;
  if (!allowedBizTypesOf(flowKey).includes(bizType)) {
    throw httpError(400, `审批流「${flowEntry.label}」不能用于业务类型 ${bizType}`, {
      code: 'APPROVAL_BIZ_MISMATCH'
    });
  }
  const required = APPROVAL_CREATE_PERMISSIONS[flowKey] || [];
  if (required.length && !required.some((permission) => can(req.actor, permission))) {
    throw httpError(403, `角色「${req.actor.roleLabel}」没有发起该审批的权限`, { code: 'FORBIDDEN' });
  }
  const bizId = Number(body.bizId);
  if (!Number.isInteger(bizId) || bizId <= 0) return;
  if (bizType === 'requirement') {
    assertRequirementVisible(req, bizId);
  } else if (bizType === 'requirementChange') {
    const row = db.prepare('SELECT requirementId FROM requirementChanges WHERE id = ?').get(bizId);
    if (!row) throw httpError(404, '需求变更不存在', { code: 'NOT_FOUND' });
    assertRequirementVisible(req, row.requirementId);
  } else if (bizType === 'project') {
    requireProjectVisible(req, bizId);
  } else if (bizType === 'projectChange') {
    const row = db.prepare('SELECT projectId FROM projectChanges WHERE id = ?').get(bizId);
    if (!row) throw httpError(404, '项目变更不存在', { code: 'NOT_FOUND' });
    requireProjectVisible(req, row.projectId);
  } else if (bizType === 'taskAcceptance') {
    const row = db
      .prepare('SELECT t.projectId FROM taskAcceptances a LEFT JOIN tasks t ON t.id = a.taskId WHERE a.id = ?')
      .get(bizId);
    if (!row) throw httpError(404, '验收单不存在', { code: 'NOT_FOUND' });
    if (row.projectId) requireProjectVisible(req, row.projectId);
  } else if (bizType === 'softwareVersion') {
    const row = db.prepare('SELECT projectId FROM softwareVersions WHERE id = ?').get(bizId);
    if (!row) throw httpError(404, '版本不存在', { code: 'NOT_FOUND' });
    if (row.projectId) requireProjectVisible(req, row.projectId);
  }
}

function idempotencyKeyOf(req) {
  return text(req.get('Idempotency-Key') || req.get('idempotency-key'));
}

function canReadFlows(req) {
  return ['system:flow', 'system:role', 'system:user'].some((permission) => can(req.actor, permission));
}

app.get(
  '/api/system/approval-flows',
  route((req, res) => {
    if (!canReadFlows(req)) {
      throw httpError(403, `角色「${req.actor.roleLabel}」没有查看审批流的权限`, { code: 'FORBIDDEN' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(listFlows());
  })
);

app.get(
  '/api/system/approval-flows/:flowKey/candidates',
  route((req, res) => {
    assertPermission(req, 'system:flow');
    res.json(previewCandidates({ ...req.query, flowKey: text(req.params.flowKey) }, approvalCtx(req)));
  })
);

app.post(
  '/api/system/approval-flows/:flowKey/validate',
  route((req, res) => {
    assertPermission(req, 'system:flow');
    res.json(validateFlowDraft(text(req.params.flowKey), req.body || {}));
  })
);

app.get(
  '/api/system/approval-flows/:flowKey',
  route((req, res) => {
    if (!canReadFlows(req)) {
      throw httpError(403, `角色「${req.actor.roleLabel}」没有查看审批流的权限`, { code: 'FORBIDDEN' });
    }
    res.json(getFlow(text(req.params.flowKey)));
  })
);

app.put(
  '/api/system/approval-flows/:flowKey',
  route((req, res) => {
    assertPermission(req, 'system:flow');
    res.json(saveFlow(text(req.params.flowKey), req.body || {}, approvalCtx(req)));
  })
);

app.post(
  '/api/system/approval-flows/:flowKey/reset',
  route((req, res) => {
    assertPermission(req, 'system:flow');
    res.json(resetFlow(text(req.params.flowKey), approvalCtx(req)));
  })
);

app.post(
  '/api/approvals',
  route((req, res) => {
    assertApprovalWrite(req);
    const body = req.body || {};
    assertApprovalCreateAllowed(req, body);
    const result = createInstance(
      { ...body, idempotencyKey: idempotencyKeyOf(req) || text(body.idempotencyKey) },
      approvalCtx(req)
    );
    res.status(result.replayed ? 200 : 201).json(result);
  })
);

app.get(
  '/api/approvals/inbox',
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(inbox(req.actor, req.query));
  })
);

app.get(
  '/api/approvals/by-business/:bizType/:bizId',
  route((req, res) => {
    res.json(byBusiness(text(req.params.bizType), Number(req.params.bizId), req.actor, req.query));
  })
);

app.get(
  '/api/approvals',
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(listInstances(req.query, req.actor));
  })
);

app.get(
  '/api/approvals/:id/events',
  route((req, res) => {
    res.json(getInstanceEvents(Number(req.params.id), req.actor));
  })
);

app.get(
  '/api/approvals/:id',
  route((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getInstance(Number(req.params.id), req.actor));
  })
);

const APPROVAL_ACTIONS = {
  approve,
  reject,
  skip,
  withdraw,
  remind,
  transfer,
  cancel
};

for (const [action, handler] of Object.entries(APPROVAL_ACTIONS)) {
  app.post(
    `/api/approvals/:id/${action}`,
    route((req, res) => {
      if (action !== 'remind') assertApprovalWrite(req);
      const body = { ...(req.body || {}), idempotencyKey: idempotencyKeyOf(req) || text(req.body?.idempotencyKey) };
      res.json(handler(Number(req.params.id), body, approvalCtx(req)));
    })
  );
}

app.get(
  '/api/approval-delegations',
  route((req, res) => {
    res.json(listDelegations(req.actor));
  })
);

app.post(
  '/api/approval-delegations',
  route((req, res) => {
    res.status(201).json(createDelegation(req.body || {}, approvalCtx(req)));
  })
);

app.delete(
  '/api/approval-delegations/:id',
  route((req, res) => {
    res.json(removeDelegation(Number(req.params.id), approvalCtx(req)));
  })
);

// ---------------- 旧审批流配置门面（6.8：旧 URL 保持可用） ----------------
const LEGACY_FLOW_KEY_MAP = {
  requirementReview: 'requirement',
  projectChange: 'projectChange',
  softwareRelease: 'softwareRelease'
};

function legacyFlow(flow) {
  return {
    key: LEGACY_FLOW_KEY_MAP[flow.flowKey] || flow.flowKey,
    flowKey: flow.flowKey,
    label: flow.label,
    version: flow.version,
    description: flow.description || '',
    modified: Boolean(flow.modified),
    defaults: [],
    steps: flow.steps.map((step) => ({
      key: step.stepKey,
      stepKey: step.stepKey,
      label: step.label,
      sequence: step.sequence,
      duty: '',
      focus: '',
      candidateSource: step.candidateSource === 'projectOwner' ? 'projectOwner' : 'member',
      requiredPermission: step.requiredPermission || '',
      defaultReviewers: step.defaultReviewers || [],
      skippable: Boolean(step.skippable),
      active: step.active !== false,
      nodeType: step.nodeType,
      checklist: step.checklist || [],
      evidence: step.evidence || { attachmentRequired: '', trial: 'none' },
      running: step.running || 0,
      candidates: []
    }))
  };
}

function legacyFlowsPayload() {
  const payload = listFlows();
  return {
    flows: payload.flows.filter((flow) => LEGACY_FLOW_KEY_MAP[flow.flowKey]).map(legacyFlow),
    members: payload.members,
    permissionOptions: payload.permissionOptions
  };
}

function legacyFlowView(flowKey) {
  const payload = listFlows();
  const flow = payload.flows.find((item) => item.flowKey === flowKey);
  return flow ? legacyFlow(flow) : null;
}

function i18nFlowKey(input) {
  const value = text(input);
  if (FLOW_CATALOG[value]) return value;
  const found = Object.entries(LEGACY_FLOW_KEY_MAP).find(([, alias]) => alias === value);
  return found ? found[0] : value;
}

app.get(
  '/api/system/flows',
  route((req, res) => {
    if (!canReadFlows(req)) {
      throw httpError(403, `角色「${req.actor.roleLabel}」没有「审批流设置」权限`);
    }
    res.json(legacyFlowsPayload());
  })
);

app.patch(
  '/api/system/flows/:flowKey',
  route((req, res) => {
    assertPermission(req, 'system:flow');
    const flowKey = i18nFlowKey(req.params.flowKey);
    if (!FLOW_CATALOG[flowKey]) throw httpError(404, '审批流不存在', { code: 'APPROVAL_FLOW_NOT_FOUND' });
    const body = req.body || {};
    if (!Array.isArray(body.steps)) throw httpError(400, '请提交完整的节点列表', { code: 'APPROVAL_FLOW_INVALID' });
    try {
      saveFlow(
        flowKey,
        {
          steps: body.steps.map((step) => ({
            stepKey: step.stepKey ?? step.key,
            label: step.label,
            nodeType: step.nodeType,
            candidateSource: step.candidateSource === 'member' ? 'specified' : step.candidateSource,
            defaultReviewers: step.defaultReviewers,
            requiredPermission: step.requiredPermission,
            skippable: step.skippable,
            checklist: step.checklist,
            evidence: step.evidence
          }))
        },
        approvalCtx(req)
      );
    } catch (error) {
      if (error.code === 'APPROVAL_FLOW_INVALID') throw httpError(400, error.message, { code: error.code });
      if (error.code === 'APPROVAL_STEP_IN_USE') throw httpError(409, error.message, { code: error.code });
      throw error;
    }
    res.json({ flow: legacyFlowView(flowKey), flows: legacyFlowsPayload().flows });
  })
);

app.post(
  '/api/system/flows/:flowKey/reset',
  route((req, res) => {
    assertPermission(req, 'system:flow');
    const flowKey = i18nFlowKey(req.params.flowKey);
    if (!FLOW_CATALOG[flowKey]) throw httpError(404, '审批流不存在', { code: 'APPROVAL_FLOW_NOT_FOUND' });
    resetFlow(flowKey, approvalCtx(req));
    res.json({ flow: legacyFlowView(flowKey), flows: legacyFlowsPayload().flows });
  })
);

// ---------------- 旧业务审批链 → 统一实例投影 ----------------
const LEGACY_SYNC_ROUTES = [
  [/^\/api\/requirements\/(\d+)\/review-flow$/, (m) => () => syncLegacyBusiness('requirement', Number(m[1]))],
  [/^\/api\/requirements\/(\d+)\/review-nodes\/\d+\/decision$/, (m) => () => syncLegacyBusiness('requirement', Number(m[1]))],
  [/^\/api\/requirements\/(\d+)\/withdraw$/, (m) => () => syncLegacyBusiness('requirement', Number(m[1]))],
  [/^\/api\/requirements\/(\d+)\/change$/, (m) => () => syncRequirementChanges(Number(m[1]))],
  [/^\/api\/requirements\/changes\/(\d+)\/nodes\/\d+\/decision$/, (m) => () => syncLegacyBusiness('requirementChange', Number(m[1]))],
  [/^\/api\/requirements\/changes\/(\d+)\/withdraw$/, (m) => () => syncLegacyBusiness('requirementChange', Number(m[1]))],
  [/^\/api\/projects\/(\d+)\/changes$/, (m) => () => syncProjectChanges(Number(m[1]))],
  [/^\/api\/projects\/changes\/(\d+)\/(?:nodes\/\d+\/decision|withdraw)$/, (m) => () => syncLegacyBusiness('projectChange', Number(m[1]))],
  [/^\/api\/software\/\d+\/versions\/(\d+)\/review-flow$/, (m) => () => syncLegacyBusiness('softwareVersion', Number(m[1]))],
  [/^\/api\/software\/reviews\/(\d+)\/nodes\/\d+\/decision$/, (m) => () => syncSoftwareReview(Number(m[1]))],
  [/^\/api\/tasks\/(\d+)\/apply-complete$/, (m) => () => syncLatestAcceptance(Number(m[1]))],
  [/^\/api\/acceptances\/(\d+)\/decision$/, (m) => () => syncLegacyBusiness('taskAcceptance', Number(m[1]))]
];

/** 旧业务接口写完后，把旧表链路投影到统一实例（灰度期双读，P2 再切主写） */
function legacyApprovalBridge(req, res, next) {
  // 回滚开关：PMS_APPROVAL_ENGINE=legacy 时停止投影，旧链路完全独立运行
  if ((process.env.PMS_APPROVAL_ENGINE || 'unified') === 'legacy') return next();
  if (req.method !== 'POST') return next();
  const pathname = req.originalUrl.split('?')[0];
  let job = null;
  for (const [pattern, factory] of LEGACY_SYNC_ROUTES) {
    const matched = pattern.exec(pathname);
    if (!matched) continue;
    job = factory(matched);
    break;
  }
  if (!job) return next();
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    try {
      job();
    } catch (error) {
      // 投影失败不能静默：落审计留痕，供启动对账与人工排查（I2）
      console.error('[approval] 旧链路投影失败：', error);
      try {
        db.prepare(
          'INSERT INTO systemAuditLogs (actor, action, target, detail, createdAt) VALUES (?, ?, ?, ?, ?)'
        ).run(
          'system',
          'approval.projection_failed',
          pathname,
          String(error?.message || error).slice(0, 500),
          new Date().toISOString()
        );
      } catch {
        /* 审计也失败时只保留控制台日志 */
      }
    }
  });
  next();
}

// ---------------- P1 系统管理 36 接口 ----------------
app.use(systemAdminRouter);

const distDir = path.join(__dirname, '..', 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.use('/api', (req, res) => {
  res.status(404).json({ message: '接口不存在' });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error.status || (String(error.message).includes('UNIQUE constraint') ? 409 : 500);
  if (status >= 500) console.error(error);
  if (error.headers && typeof error.headers === 'object') {
    for (const [name, value] of Object.entries(error.headers)) res.setHeader(name, value);
  }
  const payload = {
    message: status >= 500 ? '服务暂时不可用，请稍后重试' : error.message
  };
  // P1 接口带 code；未知异常统一 INTERNAL_ERROR，旧接口保持只有 message 的兼容行为
  const code = error.code || (status >= 500 ? 'INTERNAL_ERROR' : undefined);
  if (code) payload.code = code;
  if (error.field) payload.field = error.field;
  if (error.details) payload.details = error.details;
  res.status(status).json(payload);
});

/**
 * 历史项目兼容：已启动但没有基线的项目，按当前任务估算补建一次基线（幂等）。
 * 无叶子任务或缺少计划日期的项目不静默跳过，启动日志会列出原因。
 */
function backfillProjectBaselines() {
  const perDay = Number(getConfig('hoursPerDay')) || 8;
  // 已启动项目里 BAC 为空的任务按估算补写，保证基线与 EVM 口径一致（幂等）。
  const synced = db
    .prepare(
      `UPDATE tasks SET bacHours = MAX(1, COALESCE(estimateDays, 1)) * ?
       WHERE (bacHours IS NULL OR bacHours <= 0)
         AND projectId IN (SELECT id FROM projects WHERE status != 'planning')`
    )
    .run(perDay);
  if (synced?.changes) console.log(`[baseline] 已按估算补齐 ${synced.changes} 个已启动项目任务的 BAC`);

  const projects = db
    .prepare(
      `SELECT * FROM projects
       WHERE baselineLockedAt IS NULL AND status IN ('in_progress', 'on_hold', 'completed', 'aborted')`
    )
    .all();
  if (!projects.length) return;
  const skipped = [];
  let locked = 0;
  db.exec('BEGIN');
  try {
    for (const project of projects) {
      const result = lockProjectBaseline(project.id, '系统', {
        reason: '历史项目补建（按当前任务估算）',
        now: new Date().toISOString()
      });
      if (result?.skipped) skipped.push(`${project.code} ${project.name}：${result.reason}`);
      else if (result) locked += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  if (locked) console.log(`[baseline] 已为 ${locked} 个已启动项目补建基线（BAC 与计划日期按当前任务估算）`);
  skipped.forEach((item) => console.log(`[baseline] 跳过补建：${item}`));
}

repairDuplicateReportApplications();
backfillProjectBaselines();
startSnapshotScheduler();
startAlertScheduler();
startSessionCleanup();
startApprovalScheduler();
startNotificationOutboxScheduler();
startWeeklyScheduler();
startP5RetentionScheduler();
startIssueSlaScheduler();
ensureServiceToken();
// 启动即生成/加载审计签名密钥，保证 MCP 客户端启动时能读到同一密钥
auditSecret();
// P2.5：临时工作区启动对账 + 定时清理（开关关闭时只打日志，不建目录）
startWorkspaceScheduler();

if (p5Flag('upgrade')) {
  const deviceSweepTimer = setInterval(() => {
    try {
      sweepOfflineDevices();
    } catch (error) {
      console.error('[upgrade] 设备离线扫描失败：', error?.message || error);
    }
  }, 5 * 60 * 1000);
  deviceSweepTimer.unref?.();
}

app.listen(PORT, () => {
  console.log(`PMS API running at http://localhost:${PORT}`);
});
