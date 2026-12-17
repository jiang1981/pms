import {
  AlertTriangle,
  BookOpenText,
  CalendarCheck2,
  CalendarRange,
  CircleAlert,
  ClipboardCheck,
  Flag,
  GitPullRequest,
  ListChecks
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  WorkItem,
  WorkItemQuadrant,
  WorkItemSourceKey,
  WorkItemSourceStatus
} from './types';

/**
 * P4 我的工作：前端展示口径（契约 §3/§4/§6）。
 * 这里只做文案、图标与格式转换，所有计数与排序都读服务端，不在前端重算。
 */

export const QUADRANTS: {
  key: WorkItemQuadrant;
  label: string;
  hint: string;
  tone: 'danger' | 'success' | 'warning' | 'neutral';
}[] = [
  { key: 'q1_do', label: '现在做', hint: '重要且紧急', tone: 'danger' },
  { key: 'q2_schedule', label: '计划做', hint: '重要不紧急', tone: 'success' },
  { key: 'q3_quick', label: '尽快清掉', hint: '紧急不重要', tone: 'warning' },
  { key: 'q4_later', label: '有空再看', hint: '不重要不紧急', tone: 'neutral' }
];

export const QUADRANT_LABEL: Record<string, string> = Object.fromEntries(
  QUADRANTS.map((quadrant) => [quadrant.key, quadrant.label])
);

export const SOURCE_META: Record<
  WorkItemSourceKey,
  { label: string; icon: LucideIcon; doneLabel?: string }
> = {
  task: { label: '我的任务', icon: ListChecks, doneLabel: '提交验收' },
  approval: { label: '待我审批', icon: GitPullRequest },
  acceptance: { label: '待我验收', icon: ClipboardCheck },
  issue: { label: '指派给我的问题', icon: CircleAlert },
  weekly: { label: '待我确认周报', icon: CalendarRange, doneLabel: '确认周报' },
  milestone: { label: '待点检里程碑', icon: Flag },
  dept_checkin: { label: '部门双周点检', icon: CalendarCheck2 },
  alert: { label: '预警', icon: AlertTriangle, doneLabel: '标记已处理' },
  daily: { label: '日报提醒', icon: BookOpenText }
};

export const SOURCE_ORDER: WorkItemSourceKey[] = [
  'task',
  'approval',
  'acceptance',
  'issue',
  'weekly',
  'milestone',
  'dept_checkin',
  'alert',
  'daily'
];

export function sourceLabel(source: string): string {
  return SOURCE_META[source as WorkItemSourceKey]?.label || source;
}

export function sourceIcon(source: string): LucideIcon {
  return SOURCE_META[source as WorkItemSourceKey]?.icon || ListChecks;
}

/** 类型徽标色调：沿用徽标的五档语义色，不新增配色 */
export function sourceTone(source: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  switch (source) {
    case 'task':
      return 'success';
    case 'approval':
    case 'milestone':
      return 'info';
    case 'acceptance':
    case 'dept_checkin':
      return 'warning';
    case 'issue':
    case 'alert':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** 完成动作按来源区分：任务=提交验收、周报=本人确认、预警=标记处理，其余只跳转 */
export function doneLabelOf(item: Pick<WorkItem, 'source'>): string | null {
  return SOURCE_META[item.source]?.doneLabel || null;
}

export function canDone(item: Pick<WorkItem, 'source' | 'actions'>): boolean {
  return item.actions.includes('done') && Boolean(doneLabelOf(item));
}

export const SNOOZE_PRESETS = [
  { value: '1h', label: '1 小时后', hint: '处理手头的事再回来' },
  { value: 'today', label: '今天 18:00', hint: '今天必须再看一眼' },
  { value: 'tomorrow', label: '明天 09:00', hint: '默认延后一天' },
  { value: 'next_week', label: '下周一 09:00', hint: '本周不处理' },
  { value: 'custom', label: '自定义时间', hint: '最长 30 天' }
] as const;

export type SnoozePreset = (typeof SNOOZE_PRESETS)[number]['value'];

export function presetToUntil(preset: SnoozePreset, customDate: string): string | undefined {
  if (preset !== 'custom') return undefined;
  if (!customDate) return undefined;
  return `${customDate}T09:00:00+08:00`;
}

/** 截止/逾期文案：优先说人话，不直接抛 ISO 时间 */
export function dueText(item: Pick<WorkItem, 'dueAt' | 'overdueDays'>): string {
  if (!item.dueAt) return '无截止时间';
  const date = String(item.dueAt).slice(0, 10);
  if (item.overdueDays > 0) return `已逾期 ${item.overdueDays} 天`;
  const today = new Date().toISOString().slice(0, 10);
  if (date === today) return '今天到期';
  const target = new Date(`${date}T00:00:00+08:00`);
  if (Number.isNaN(target.getTime())) return date;
  const now = new Date(`${today}T00:00:00+08:00`);
  const days = Math.round((target.getTime() - now.getTime()) / 86400000);
  if (days === 1) return '明天到期';
  if (days > 1 && days <= 7) return `${days} 天后到期`;
  return `${date.slice(5).replace('-', '/')} 到期`;
}

export function healthText(health?: string): string {
  if (health === 'red') return '红灯';
  if (health === 'yellow') return '黄灯';
  return '绿灯';
}

export function scoreTone(score: number): 'danger' | 'warning' | 'success' | 'neutral' {
  if (score >= 75) return 'danger';
  if (score >= 60) return 'warning';
  if (score >= 40) return 'success';
  return 'neutral';
}

/** 接口错误码 → 用户能理解的一句话（不暴露原始英文与堆栈） */
export function workbenchErrorText(code: string | null | undefined, message?: string | null): string {
  switch (code) {
    case 'WORKBENCH_DISABLED':
      return '我的工作未启用，已回退到旧工作台。';
    case 'WORKBENCH_STATE_DISABLED':
      return '状态操作已停用，当前只能查看四象限。';
    case 'WORKBENCH_SCOPE_FORBIDDEN':
      return '当前角色没有团队工作台权限，已回到「我的」。';
    case 'WORKBENCH_SOURCE_DEGRADED':
      return '待办来源暂时不可用，请稍后重试。';
    case 'WORK_ITEM_NOT_FOUND':
      return '该待办已不存在或不在你的范围内。';
    case 'WORK_ITEM_STALE':
      return '源数据已变化，已为你刷新。';
    case 'WORK_ITEM_STATE_CONFLICT':
      return '个人状态已变化，已为你刷新。';
    case 'WORK_ITEM_SOURCE_CLOSED':
      return '来源已关闭，不能恢复。';
    case 'WORK_ITEM_ALREADY_DONE':
      return '该待办已经完成。';
    case 'WORK_ITEM_SNOOZE_LIMIT':
      return '稍后最长 30 天，请选择更近的时间。';
    case 'WORK_ITEM_ACTION_UNSUPPORTED':
      return '该来源需要打开详情处理，工作台不代替审批与验收。';
    case 'WORK_ITEM_EVIDENCE_REQUIRED':
      return '提交验收前需要至少一条证据链接。';
    case 'WORK_ITEM_BATCH_TOO_LARGE':
      return '单次批量最多 50 条，请分批处理。';
    case 'FORBIDDEN':
      return '当前账号没有执行该操作的权限。';
    default:
      // 不把浏览器原始的 Failed to fetch 之类英文抛给用户
      if (!message || /failed to fetch|networkerror|load failed|fetch failed/i.test(message)) {
        return '网络异常，请检查连接后重试。';
      }
      return message;
  }
}

export function sourceStatusText(source: WorkItemSourceStatus): string {
  if (source.status === 'error') return '该来源暂不可用，稍后重试';
  if (source.status === 'disabled') return '当前未启用';
  return `${source.count} 条`;
}

/** 一键移动时的象限顺序；键盘 1–4 与拖拽共用 */
export function quadrantByIndex(index: number): WorkItemQuadrant | null {
  return QUADRANTS[index]?.key || null;
}
