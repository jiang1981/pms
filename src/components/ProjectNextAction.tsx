import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ProjectListItem, Tone } from '../lib/types';

interface NextAction {
  label: string;
  tone: Tone;
  /** 有待办时直接落到详情对应区域 */
  link: string;
  actionable: boolean;
}

/** 由状态、子状态与待办派生「下一步」；列表与看板共用同一口径。 */
export function projectNextAction(project: ProjectListItem): NextAction {
  const link = project.pendingForMe?.link || `/projects/${project.id}`;
  if (project.archivedAt) {
    return { label: '已归档', tone: 'neutral', link, actionable: false };
  }
  if (project.pendingForMe) {
    return {
      label: project.pendingForMe.type === 'startup' ? '待你确认启动' : '待你审批变更',
      tone: 'warning',
      link,
      actionable: true
    };
  }
  if (project.status === 'planning') {
    return { label: '启动项目', tone: 'info', link, actionable: true };
  }
  if (project.status === 'completed') {
    return { label: '已完成', tone: 'success', link, actionable: false };
  }
  if (project.status === 'aborted') {
    return { label: '已中止', tone: 'danger', link, actionable: false };
  }
  if (project.status === 'on_hold') {
    return { label: '暂停中', tone: 'warning', link, actionable: true };
  }
  if (project.subState === 'startup_confirming') {
    return { label: '启动确认中', tone: 'warning', link, actionable: true };
  }
  if (project.changeReviewing || project.subState === 'change_reviewing') {
    return { label: '变更审批中', tone: 'warning', link, actionable: true };
  }
  if (project.health.tone === 'danger' || project.health.tone === 'warning') {
    return { label: '需要关注', tone: project.health.tone, link, actionable: true };
  }
  return { label: '推进中', tone: 'neutral', link, actionable: true };
}

export function ProjectNextAction({ project }: { project: ProjectListItem }) {
  const action = projectNextAction(project);
  return (
    <Link
      to={action.link}
      className={`inline-flex min-w-0 items-center gap-1 text-[length:var(--text-meta)] font-medium no-underline ${
        action.actionable ? 'text-[var(--accent-700)] hover:underline' : 'text-[var(--ink-400)]'
      }`}
      title={action.label}
    >
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{action.label}</span>
      {action.actionable && <ArrowRight size={12} className="flex-none" />}
    </Link>
  );
}

export default ProjectNextAction;
