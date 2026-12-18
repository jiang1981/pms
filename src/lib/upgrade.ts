import type { BadgeTone } from '../components/ui/badge';

export const RELEASE_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  draft: { label: '草稿', tone: 'neutral' },
  pending_approval: { label: '待审批', tone: 'warning' },
  approved: { label: '已批准', tone: 'info' },
  deploying: { label: '灰度中', tone: 'success' },
  paused: { label: '已暂停', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  withdrawn: { label: '已撤回', tone: 'neutral' },
  rolled_back: { label: '已回滚', tone: 'danger' }
};

export const CHANNEL_OPTIONS = [
  { value: 'stable', label: 'stable · 稳定' },
  { value: 'beta', label: 'beta · 灰度' },
  { value: 'canary', label: 'canary · 金丝雀' }
];

export const PLATFORM_OPTIONS = [
  { value: 'windows-x64', label: 'Windows x64' },
  { value: 'windows-x86', label: 'Windows x86' },
  { value: 'linux-x64', label: 'Linux x64' },
  { value: 'linux-arm64', label: 'Linux arm64' }
];

export const ARTIFACT_TYPE_OPTIONS = [
  { value: 'installer', label: '安装包 installer' },
  { value: 'patch', label: '补丁 patch' },
  { value: 'package', label: '整包 package' }
];

export const DEVICE_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  active: { label: '启用', tone: 'success' },
  disabled: { label: '停用', tone: 'neutral' },
  retired: { label: '退役', tone: 'danger' }
};

export const PRESENCE_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  online: { label: '在线', tone: 'success' },
  offline: { label: '离线', tone: 'warning' },
  stale: { label: '超期未上报', tone: 'neutral' }
};

export const DEPLOYMENT_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  offered: { label: '待下载', tone: 'info' },
  downloading: { label: '下载中', tone: 'info' },
  installing: { label: '安装中', tone: 'warning' },
  succeeded: { label: '成功', tone: 'success' },
  failed: { label: '失败', tone: 'danger' },
  rolled_back: { label: '已回滚', tone: 'neutral' },
  cancelled: { label: '已取消', tone: 'neutral' },
  pending: { label: '待升级', tone: 'neutral' }
};

export const TOKEN_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  active: { label: '有效', tone: 'success' },
  revoked: { label: '已吊销', tone: 'danger' },
  expired: { label: '已过期', tone: 'neutral' },
  used: { label: '已使用', tone: 'neutral' }
};

export function releaseStatus(status: string) {
  return RELEASE_STATUS[status] || { label: status || '未知', tone: 'neutral' as BadgeTone };
}

export function deviceStatus(status: string) {
  return DEVICE_STATUS[status] || { label: status || '未知', tone: 'neutral' as BadgeTone };
}

export function presenceStatus(presence: string) {
  return PRESENCE_STATUS[presence] || { label: presence || '未知', tone: 'neutral' as BadgeTone };
}

export function deploymentStatus(status: string) {
  return DEPLOYMENT_STATUS[status] || { label: status || '未知', tone: 'neutral' as BadgeTone };
}

export function tokenStatus(status: string) {
  return TOKEN_STATUS[status] || { label: status || '未知', tone: 'neutral' as BadgeTone };
}

export function formatBytes(bytes: number): string {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024 ** 3).toFixed(2)} GB`;
}

export function percent(value: number): string {
  return `${Math.round((Number(value) || 0) * 1000) / 10}%`;
}

export function shortSha(value: string): string {
  return value ? `${value.slice(0, 10)}…${value.slice(-6)}` : '—';
}

export function strategyLabel(strategy: string): string {
  if (strategy === 'device_group') return '设备组';
  if (strategy === 'allowlist') return '白名单';
  return '百分比';
}

export function releaseCanEdit(status: string): boolean {
  return ['draft', 'rejected', 'withdrawn'].includes(status);
}

export function releaseCanDeploy(status: string): boolean {
  return status === 'approved';
}

export function releaseCanRollout(status: string): boolean {
  return status === 'deploying' || status === 'paused';
}

/** 门禁/结项检查里会原样回传后端枚举与错误码，统一转中文后再展示。 */
export const GATE_CODE_LABEL: Record<string, string> = {
  SOFTWARE_RETIRED: '软件已停用',
  VERSION_NOT_APPROVED: '版本未通过评审',
  ARTIFACT_NOT_READY: '制品未就绪',
  ARTIFACT_MISMATCH: '制品不匹配',
  ARTIFACT_SIGNATURE_REQUIRED: '缺少制品签名',
  CHANNEL_BUSY: '通道已有在途发布',
  PROJECT_MISSING: '无项目归属',
  PROJECT_ABORTED: '项目已中止',
  PROJECT_NOT_COMPLETED: '项目未完成',
  ACCEPTANCE_PENDING: '验收未完成',
  CLOSE_CHECK_FAILED: '结项检查未通过',
  P0_ISSUES_OPEN: 'P0 Issue 未闭环',
  TASK_UNFINISHED: '任务未完成',
  APPROVAL_IN_PROGRESS: '审批在途',
  CHANGE_IN_PROGRESS: '变更有在途审批',
  STARTUP_IN_PROGRESS: '启动确认未完成',
  ISSUE_BLOCKING: '阻塞 Issue',
  MILESTONE_UNMET: '里程碑未达成',
  NO_LEAF_TASK: '缺少叶子任务',
  LAUNCH_CHECK_FAILED: '启动检查未通过'
};

const ENUM_TEXT: Record<string, string> = {
  todo: '待开始',
  in_progress: '进行中',
  on_hold: '已挂起',
  done: '已完成',
  completed: '已完成',
  planning: '规划中',
  aborted: '已中止',
  draft: '草稿',
  pending: '待处理',
  running: '审批中',
  approved: '已通过',
  rejected: '已驳回',
  withdrawn: '已撤回',
  cancelled: '已取消',
  expired: '已过期',
  paused: '已暂停',
  deploying: '灰度中',
  rolled_back: '已回滚',
  superseded: '已替换',
  active: '生效中',
  ready: '就绪',
  uploading: '上传中',
  quarantined: '已隔离',
  scanning: '校验中'
};

/** 把文本中夹带的 snake_case 枚举逐词替换为中文，未知词保持原样。 */
export function localizeEnums(text: string): string {
  if (!text) return '';
  return text.replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*\b/g, (token) => ENUM_TEXT[token] || token);
}

export function gateCodeLabel(code: string): string {
  return GATE_CODE_LABEL[code] || code;
}

export function gateIssueText(issue: { code: string; message?: string; label?: string }): string {
  return localizeEnums(issue.message || issue.label || gateCodeLabel(issue.code));
}

/** 允许 override 的典型原因提示，避免提交少于 5 字被后端拒绝。 */
export const OVERRIDE_HINT = '请说明为什么在项目未完成时仍要发布（至少 5 个字），审批人将看到该原因。';

/* ------------------------------ 内部枚举本地化 ------------------------------ */

export const APPROVAL_STATUS: Record<string, string> = {
  draft: '未发起',
  running: '审批中',
  approved: '已通过',
  rejected: '已驳回',
  withdrawn: '已撤回',
  cancelled: '已取消',
  expired: '已过期',
  pending: '待处理'
};

export const ARTIFACT_STATUS: Record<string, string> = {
  uploading: '上传中',
  ready: '就绪',
  quarantined: '已隔离',
  deleted: '已删除',
  scanning: '校验中'
};

export const ARTIFACT_TYPE: Record<string, string> = {
  installer: '安装包',
  patch: '补丁',
  package: '整包',
  manifest: '清单'
};

export const DEVICE_TOKEN_KIND: Record<string, string> = {
  access: '访问令牌',
  enrollment: '注册令牌'
};

export const CHANNEL_LABEL: Record<string, string> = {
  stable: 'stable · 稳定',
  beta: 'beta · 灰度',
  canary: 'canary · 金丝雀'
};

export const POINTER_STATUS: Record<string, string> = {
  active: '生效中',
  paused: '已暂停',
  superseded: '已替换'
};

export const SIGNATURE_MODE: Record<string, string> = {
  required: '强制签名',
  optional: '签名可选',
  none: '不校验签名'
};

export const PROJECT_STATUS_LABEL: Record<string, string> = {
  planning: '规划中',
  in_progress: '进行中',
  on_hold: '已挂起',
  completed: '已完成',
  aborted: '已中止'
};

export function signatureModeLabel(mode: string): string {
  return SIGNATURE_MODE[mode] || mode || '未知';
}

export function projectStatusLabel(status: string): string {
  return PROJECT_STATUS_LABEL[status] || status || '未知';
}

export const UPGRADE_EVENT_LABEL: Record<string, string> = {
  'release.submitted': '发布已提交审批',
  'release.deployed': '发布开始灰度',
  'release.rolled_out': '灰度比例已调整',
  'release.paused': '发布已暂停',
  'release.resumed': '发布已恢复',
  'release.withdrawn': '发布已撤回',
  'release.rolled_back': '发布已回滚',
  'release.completed': '发布已完成',
  'release.failure_spike': '失败率超阈值',
  'artifact.verified': '制品校验通过',
  'artifact.quarantined': '制品被隔离',
  'artifact.deleted': '制品已删除',
  'deployment.offered': '已下发部署',
  'deployment.succeeded': '部署成功',
  'deployment.failed': '部署失败',
  'deployment.rolled_back': '设备已回滚',
  'device.enrolled': '设备已注册',
  'device.rotated': '设备令牌已轮换',
  'device.revoked': '设备令牌已吊销',
  'device.offline': '设备离线'
};

export function approvalStatusLabel(status: string): string {
  if (!status) return '未发起';
  return APPROVAL_STATUS[status] || status;
}

export function artifactStatusLabel(status: string): string {
  return ARTIFACT_STATUS[status] || status || '未知';
}

export function artifactTypeLabel(type: string): string {
  return ARTIFACT_TYPE[type] || type || '未知';
}

export function channelLabel(channel: string): string {
  return CHANNEL_LABEL[channel] || channel || '未知';
}

export function pointerStatusLabel(status: string): string {
  return POINTER_STATUS[status] || status || '未知';
}

export function deviceTokenKindLabel(kind: string): string {
  return DEVICE_TOKEN_KIND[kind] || kind || '令牌';
}

export function upgradeEventLabel(type: string): string {
  return UPGRADE_EVENT_LABEL[type] || type;
}

/** 网络/网关类错误统一显示中文，避免列表错误态出现 Failed to fetch */
export function friendlyError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  const text = raw.trim();
  if (!text) return '请求失败，请稍后重试';
  if (/failed to fetch|network error|load failed/i.test(text)) return '网络异常，请检查连接后重试';
  if (/timeout|timed out/i.test(text)) return '请求超时，请稍后重试';
  if (/abort/i.test(text)) return '请求已取消';
  if (/^HTTP 5\d\d$/.test(text)) return '服务暂时不可用，请稍后重试';
  return text;
}
