import type { WeeklyReportStatus, WeeklySection, WeeklySourceType } from './types';

export const WEEKLY_STATUS_META: Record<
  WeeklyReportStatus,
  { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' }
> = {
  draft: { label: '草稿', tone: 'neutral' },
  pending_confirm: { label: '待确认', tone: 'warning' },
  confirmed: { label: '已确认', tone: 'info' },
  locked: { label: '已锁定', tone: 'success' }
};

export const WEEKLY_SECTIONS: {
  key: WeeklySection;
  label: string;
  hint: string;
  tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
}[] = [
  { key: 'completed', label: '本周完成', hint: '验收通过、进度到 100 与日报完成项', tone: 'success' },
  { key: 'delayed', label: '延期风险', hint: '到期未完成的任务、里程碑与项目风险', tone: 'warning' },
  { key: 'blocked', label: '阻塞', hint: '阻塞任务、日报阻塞项与未关闭阻塞 Issue', tone: 'danger' },
  { key: 'acceptance', label: '验收', hint: '本期新申请、退回与待验收', tone: 'info' },
  { key: 'issues', label: 'Issue', hint: '本期新增、关闭与逾期，P0/P1 单独标记', tone: 'warning' },
  { key: 'milestones', label: '里程碑', hint: '本期达成、延期与最近点检结论', tone: 'info' },
  { key: 'risks', label: '风险', hint: '健康原因、点检风险与高风险 Issue 去重', tone: 'danger' },
  { key: 'carryOver', label: '上期结转', hint: '上一期未解决的延期与阻塞条目', tone: 'neutral' }
];

/** 周报条目回链：按源实体跳转到对应详情/页签 */
export function weeklyItemHref(type: WeeklySourceType | undefined, id: string | number, projectId: number) {
  const entityId = Number(id);
  switch (type) {
    case 'issue':
      return `/issues/${entityId}`;
    case 'dailyReport':
      return `/daily-reports/${entityId}`;
    case 'task':
      return `/projects/${projectId}?tab=tasks`;
    case 'milestone':
      return `/projects/${projectId}?tab=milestones`;
    case 'acceptance':
      return `/projects/${projectId}?tab=acceptance`;
    default:
      return `/projects/${projectId}`;
  }
}

export function weeklySourceLabel(type: WeeklySourceType | undefined) {
  switch (type) {
    case 'task':
      return '任务';
    case 'acceptance':
      return '验收';
    case 'issue':
      return 'Issue';
    case 'milestone':
      return '里程碑';
    case 'dailyReport':
      return '日报';
    case 'checkin':
      return '点检';
    case 'statusUpdate':
      return '周状态';
    case 'health':
      return '健康度';
    default:
      return '手工';
  }
}

export function periodTypeLabel(type: 'weekly' | 'biweekly' | string | undefined) {
  return type === 'biweekly' ? '双周' : '周';
}

export function confirmText(progress: { confirmed: number; total: number } | undefined | null) {
  if (!progress || !progress.total) return '0/0';
  return `${progress.confirmed}/${progress.total}`;
}

export function isWeeklyManageable(
  item: { projectOwner?: string },
  identity: string,
  can: (permission: string) => boolean
) {
  return can('weekly:admin') || can('weekly:manage') || (Boolean(item.projectOwner) && item.projectOwner === identity);
}
