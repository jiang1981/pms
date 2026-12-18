import { Link } from 'react-router-dom';
import { CalendarDays, CircleAlert, ShieldAlert } from 'lucide-react';
import type { ProjectSummaryView } from '../lib/types';
import { formatDate } from '../lib/format';
import { Badge, ProgressBar } from './ui';

const CHECKIN_LABEL: Record<string, string> = {
  done: '已点检',
  due: '待点检',
  overdue: '已逾期',
  not_started: '尚未开始',
  not_required: '无需点检'
};

function dueLabel(summary: ProjectSummaryView) {
  if (summary.status === 'completed') return '已完成';
  if (summary.status === 'aborted') return '已中止';
  if (summary.daysLeft === null || summary.daysLeft === undefined) return '未排期';
  if (summary.daysLeft < 0) return `逾期 ${Math.abs(summary.daysLeft)} 天`;
  if (summary.daysLeft === 0) return '今天截止';
  return `剩 ${summary.daysLeft} 天`;
}

/**
 * P2e：项目卡唯一实现。
 * 看板（部门看板泳道、项目看板）与列表卡片全部读同一 ProjectSummary，
 * 不在卡片内二次计算进度/健康/下一步。
 */
export default function ProjectCard({
  summary,
  onOpen,
  className = ''
}: {
  summary: ProjectSummaryView;
  onOpen?: () => void;
  className?: string;
}) {
  const overdue = Boolean(
    summary.daysLeft !== null &&
      summary.daysLeft !== undefined &&
      summary.daysLeft < 0 &&
      summary.status !== 'completed' &&
      summary.status !== 'aborted'
  );
  const healthTone =
    summary.health?.tone === 'danger' ? 'danger' : summary.health?.tone === 'warning' ? 'warning' : 'accent';
  const checkinTone =
    summary.checkin?.status === 'overdue' ? 'danger' : summary.checkin?.status === 'due' ? 'warning' : 'neutral';
  const body = (
    <>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
        <span className="project-code">{summary.code}</span>
        <span className="inline-flex flex-wrap items-center gap-1">
          {summary.departmentName ? <Badge tone="neutral">{summary.departmentName}</Badge> : null}
          {summary.archivedAt ? <Badge tone="neutral">已归档</Badge> : null}
          <Badge tone={(summary.health?.tone ?? 'neutral') as 'success' | 'warning' | 'danger' | 'info' | 'neutral'} dot>
            {summary.health?.label ?? '未评估'}
          </Badge>
        </span>
      </div>
      <h4 className="m-0 line-clamp-2 text-[13px] font-semibold leading-[1.45] text-[var(--ink-900)] group-hover:text-[var(--accent-700)]">
        {summary.name}
      </h4>
      <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-[var(--ink-500)]">
        <span className="min-w-0 truncate">负责人 {summary.owner}</span>
        <span className={`inline-flex flex-none items-center gap-1 ${overdue ? 'text-[var(--danger-600)]' : ''}`}>
          {overdue ? <CircleAlert size={11} /> : <CalendarDays size={11} />}
          {dueLabel(summary)}
        </span>
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        <ProgressBar
          value={summary.progress?.confirmed ?? 0}
          tone={healthTone}
          height={5}
          className="flex-1"
          label={`${summary.name} 确认进度`}
        />
        <b className="flex-none text-[11px] text-[var(--ink-700)]">确认 {summary.progress?.confirmed ?? 0}%</b>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] text-[var(--ink-500)]">
        <span>
          里程碑 {summary.milestoneStats?.achieved ?? 0}/{summary.milestoneStats?.total ?? 0}
          {summary.milestoneStats?.nextDueDate ? ` · 下次 ${formatDate(summary.milestoneStats.nextDueDate)}` : ''}
        </span>
        <span className={summary.checkin?.status === 'overdue' ? 'text-[var(--danger-600)]' : ''}>
          <Badge tone={checkinTone}>{CHECKIN_LABEL[summary.checkin?.status ?? ''] ?? '无需点检'}</Badge>
          {summary.checkin?.lastBy ? ` · ${summary.checkin.lastBy}` : ''}
        </span>
        <span className={summary.issueStats?.p0p1 ? 'text-[var(--danger-600)]' : ''}>
          活跃 Issue {summary.issueStats?.open ?? 0}
          {summary.issueStats?.p0p1 ? ` · P0/P1 ${summary.issueStats.p0p1}` : ''}
          {summary.issueStats?.pendingVerify ? ` · 待验证 ${summary.issueStats.pendingVerify}` : ''}
        </span>
        <span className={summary.taskStats?.overdue ? 'text-[var(--danger-600)]' : ''}>
          <ShieldAlert size={11} className="mr-1 inline" />
          逾期任务 {summary.taskStats?.overdue ?? 0}
        </span>
      </div>
      {summary.nextActions?.[0] ? (
        <div className="mt-2 truncate border-t border-[var(--line)] pt-1.5 text-[11px] text-[var(--ink-500)]">
          下一步：{summary.nextActions[0].label}
        </div>
      ) : null}
    </>
  );
  const shell = `group block w-full min-w-[248px] max-w-[320px] rounded-[10px] border border-solid border-[var(--line)] bg-[var(--surface)] p-2.5 text-left no-underline shadow-[var(--shadow-sm)] transition-[border-color,box-shadow] hover:border-[var(--accent-300)] hover:shadow-[var(--shadow-sm)] ${className}`;
  if (onOpen) {
    return (
      <button type="button" className={shell} onClick={onOpen}>
        {body}
      </button>
    );
  }
  return (
    <Link to={`/projects/${summary.id}`} className={shell}>
      {body}
    </Link>
  );
}
