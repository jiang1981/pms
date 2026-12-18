import type { ProjectListItem } from '../lib/types';
import { Badge } from './ui';

/** 健康单列：徽标 + 风险原因 tooltip；风险原因同时用于行内次级提示。 */
export function ProjectHealthCell({ project }: { project: ProjectListItem }) {
  const { health, riskReasons } = project;
  // 徽标已表达了健康档位，副行只补充不同的风险原因（如逾期），避免同词重复
  const extraReasons = riskReasons.filter((reason) => reason !== health.label);
  const title = [
    health.label,
    health.score != null ? `健康分 ${Math.round(health.score)}` : '',
    ...riskReasons,
    health.pendingChange?.message || ''
  ]
    .filter(Boolean)
    .join('；');

  return (
    <span className="inline-flex min-w-0 flex-col gap-[3px]" title={title}>
      <Badge tone={health.tone} dot className="w-fit">
        {health.label}
      </Badge>
      {extraReasons.length > 0 && (
        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] text-[var(--ink-400)]">
          {extraReasons[0]}
        </span>
      )}
    </span>
  );
}

export default ProjectHealthCell;
