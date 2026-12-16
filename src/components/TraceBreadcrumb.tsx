import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { EntityLinkItem, EntityRef } from '../lib/types';

/**
 * 链路面包屑（契约 traceability §6.2）：
 * 需求 › 项目 › 问题，每段可点；末段为当前实体。
 * 窄屏折叠为「链路（N）」按钮由调用方控制，这里只负责路径渲染。
 */

function entityHref(entity: EntityRef) {
  if (entity.href) return entity.href;
  const base = {
    requirement: '/requirements',
    project: '/projects',
    issue: '/issues',
    software: '/software'
  }[entity.type as 'requirement' | 'project' | 'issue' | 'software'];
  return base ? `${base}/${entity.id}` : '/';
}

export interface TraceBreadcrumbProps {
  root: EntityRef;
  links?: EntityLinkItem[];
  className?: string;
}

export default function TraceBreadcrumb({ root, links = [], className = '' }: TraceBreadcrumbProps) {
  const segments: { type: EntityRef['type']; id: number; label: string; href: string }[] = [];
  if (root.type === 'issue' || root.type === 'version') {
    const requirement =
      links.find((item) => item.type === 'requirement' && Boolean(item.meta?.isPrimary)) ||
      links.find((item) => item.type === 'requirement');
    if (requirement) {
      segments.push({
        type: 'requirement',
        id: requirement.id,
        label: requirement.code || requirement.title,
        href: requirement.href
      });
    }
    const project = links.find((item) => item.type === 'project');
    if (project) {
      segments.push({
        type: 'project',
        id: project.id,
        label: project.code || project.title,
        href: project.href
      });
    }
  } else if (root.type === 'project' || root.type === 'milestone') {
    const requirement =
      links.find((item) => item.type === 'requirement' && Boolean(item.meta?.isPrimary)) ||
      links.find((item) => item.type === 'requirement');
    if (requirement) {
      segments.push({
        type: 'requirement',
        id: requirement.id,
        label: requirement.code || requirement.title,
        href: requirement.href
      });
    }
  }
  segments.push({
    type: root.type,
    id: root.id,
    label: root.code || root.title,
    href: entityHref(root)
  });

  return (
    <nav className={`trace-breadcrumb ${className}`.trim()} aria-label="链路路径">
      {segments.map((segment, index) => {
        const last = index === segments.length - 1;
        return (
          <span key={`${segment.type}-${segment.id}-${index}`} className="trace-seg">
            {index > 0 && <ChevronRight size={12} className="trace-seg-sep" aria-hidden="true" />}
            {last ? (
              <span className="trace-seg-current" aria-current="page">
                {segment.label}
              </span>
            ) : (
              <Link to={segment.href} className="trace-seg-link">
                {segment.label}
              </Link>
            )}
          </span>
        );
      })}
      <span className="trace-count">链路（{links.length}）</span>
    </nav>
  );
}
