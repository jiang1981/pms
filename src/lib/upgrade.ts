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
  stale: { label: 'stale', tone: 'neutral' }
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

export function gateIssueText(issue: { code: string; message?: string; label?: string }): string {
  return issue.message || issue.label || issue.code;
}

/** 允许 override 的典型原因提示，避免提交少于 5 字被后端拒绝。 */
export const OVERRIDE_HINT = '请说明为什么在项目未完成时仍要发布（至少 5 个字），审批人将看到该原因。';
