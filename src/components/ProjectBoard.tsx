import { CalendarDays, CircleAlert, ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ProjectBoardResponse, ProjectListItem, ProjectStatus } from '../lib/types';
import { formatDateRange } from '../lib/format';
import { Avatar, Badge, ProgressBar } from './ui';

function dueLabel(project: ProjectListItem) {
  if (project.status === 'completed') return '已完成';
  if (project.status === 'aborted') return '已中止';
  if (project.daysLeft === null) return '未排期';
  if (project.daysLeft < 0) return `逾期 ${Math.abs(project.daysLeft)} 天`;
  if (project.daysLeft === 0) return '今天截止';
  return `剩 ${project.daysLeft} 天`;
}

function BoardCard({ project }: { project: ProjectListItem }) {
  const overdue = project.daysLeft !== null && project.daysLeft < 0 && project.status !== 'completed' && project.status !== 'aborted';
  return (
    <Link
      to={`/projects/${project.id}`}
      className="group block rounded-[10px] border border-solid border-[var(--line)] bg-[var(--surface)] p-2.5 no-underline shadow-[var(--shadow-sm)] transition-[border-color,box-shadow] hover:border-[var(--accent-300)] hover:shadow-[var(--shadow-sm)]"
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
        <span className="project-code">{project.code}</span>
        <span className="inline-flex flex-wrap items-center gap-1">
          {project.departmentName && <Badge tone="neutral">{project.departmentName}</Badge>}
          {project.archivedAt && <Badge tone="neutral">已归档</Badge>}
          <Badge tone={project.health.tone} dot>
            {project.health.label}
          </Badge>
        </span>
      </div>
      <h4 className="m-0 line-clamp-2 text-[12.5px] font-semibold leading-[1.45] text-[var(--ink-900)] group-hover:text-[var(--accent-700)]">
        {project.name}
      </h4>
      <div className="mt-2 flex items-center justify-between gap-2 text-[length:var(--text-meta)] text-[var(--ink-500)]">
        <span className="inline-flex min-w-0 items-center gap-1">
          <Avatar name={project.owner} size={18} />
          <span className="truncate">{project.owner}</span>
        </span>
        <span className={`inline-flex flex-none items-center gap-1 ${overdue ? 'text-[var(--danger-600)]' : ''}`}>
          {overdue ? <CircleAlert size={11} /> : <CalendarDays size={11} />}
          {dueLabel(project)}
        </span>
      </div>
      {project.startDate || project.endDate ? (
        <p className="mt-1 truncate text-[length:var(--text-meta)] text-[var(--ink-400)]">
          {formatDateRange(project.startDate, project.endDate)}
        </p>
      ) : null}
      <div className="mt-2.5 flex items-center gap-2">
        <ProgressBar
          value={project.progress}
          tone={project.health.tone === 'danger' ? 'danger' : project.health.tone === 'warning' ? 'warning' : 'accent'}
          height={5}
          className="flex-1"
          label={`${project.name} 确认进度`}
        />
        <b className="flex-none text-[length:var(--text-meta)] text-[var(--ink-700)]">{project.progress}%</b>
      </div>
      {(project.taskStats.blocked > 0 || project.taskStats.overdue > 0) && (
        <div className="mt-2 flex items-center gap-3 text-[length:var(--text-meta)] text-[var(--danger-600)]">
          {project.taskStats.blocked > 0 && (
            <span className="inline-flex items-center gap-1">
              <ShieldAlert size={11} /> {project.taskStats.blocked} 阻塞
            </span>
          )}
          {project.taskStats.overdue > 0 && (
            <span className="inline-flex items-center gap-1">
              <CircleAlert size={11} /> {project.taskStats.overdue} 逾期
            </span>
          )}
        </div>
      )}
    </Link>
  );
}

export function ProjectBoard({
  data,
  loading,
  onOpenMore
}: {
  data: ProjectBoardResponse | null;
  loading: boolean;
  onOpenMore: (status: ProjectStatus) => void;
}) {
  if (!data) {
    return (
      <div className="panel px-5 py-12 text-center text-[length:var(--text-meta)] text-[var(--ink-400)]">
        {loading ? '正在加载看板…' : '暂无看板数据'}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto pb-1">
      <div className="grid min-w-[720px] grid-cols-5 items-start gap-2">
        {data.groups.map((group) => (
          <section
            key={group.key}
            className="flex min-h-[220px] flex-col gap-2 rounded-[12px] border border-solid border-[var(--line)] bg-[var(--surface-soft)] p-1.5"
            aria-label={`${group.label}（${group.count} 个）`}
          >
            <header className="flex items-center justify-between px-1 py-0.5">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-700)]">
                {group.label}
                <span className="inline-flex min-w-[19px] items-center justify-center rounded-[5px] bg-[var(--surface)] px-1 text-[length:var(--text-meta)] text-[var(--ink-500)]">
                  {group.count}
                </span>
              </span>
            </header>
            <div className="flex flex-col gap-2">
              {group.items.map((project) => (
                <BoardCard key={project.id} project={project} />
              ))}
              {group.items.length === 0 && (
                <p className="m-0 rounded-[8px] border border-dashed border-[var(--line)] px-2 py-5 text-center text-[length:var(--text-meta)] text-[var(--ink-300)]">
                  暂无项目
                </p>
              )}
            </div>
            {group.hasMore && (
              <button
                type="button"
                className="btn btn-ghost btn-sm mt-auto w-full"
                onClick={() => onOpenMore(group.key)}
              >
                查看全部（{group.count}）
              </button>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

export default ProjectBoard;
