import type { ProjectBoardResponse, ProjectListItem, ProjectStatus } from '../lib/types';
import { formatDateRange } from '../lib/format';
import ProjectCard from './ProjectCard';

function dueLabel(project: ProjectListItem) {
  if (project.status === 'completed') return '已完成';
  if (project.status === 'aborted') return '已中止';
  if (project.daysLeft === null) return '未排期';
  if (project.daysLeft < 0) return `逾期 ${Math.abs(project.daysLeft)} 天`;
  if (project.daysLeft === 0) return '今天截止';
  return `剩 ${project.daysLeft} 天`;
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
      <div className="grid min-w-[1480px] grid-cols-5 items-start gap-2">
        {data.groups.map((group) => (
          <section
            key={group.key}
            className="flex min-h-[220px] flex-col gap-2 rounded-[10px] border border-solid border-[var(--line)] bg-[var(--surface-muted)] p-2"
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
                <ProjectCard key={project.id} summary={project.summary!} />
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
