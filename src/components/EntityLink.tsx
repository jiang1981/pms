import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Bug,
  Cpu,
  FileText,
  Flag,
  FolderKanban,
  ListChecks,
  Package,
  ShieldCheck,
  X
} from 'lucide-react';
import type { EntityType } from '../lib/types';
import { ConfirmDialog } from './ui';

/**
 * 统一实体链接（契约 traceability §6.1）：
 * inline 行内 / chip 胶囊 / block 关系卡三种形态，颜色与间距全部走 token。
 * 不可见实体由接口裁剪，前端不做禁用态。
 */

const TYPE_META: Record<EntityType, { label: string; icon: ReactNode }> = {
  requirement: { label: '需求', icon: <FileText size={13} /> },
  project: { label: '项目', icon: <FolderKanban size={13} /> },
  task: { label: '任务', icon: <ListChecks size={13} /> },
  issue: { label: '问题', icon: <Bug size={13} /> },
  version: { label: '版本', icon: <Package size={13} /> },
  milestone: { label: '里程碑', icon: <Flag size={13} /> },
  software: { label: '软件', icon: <Cpu size={13} /> },
  approval: { label: '审批', icon: <ShieldCheck size={13} /> }
};

export interface EntityLinkProps {
  type: EntityType;
  id: number;
  code?: string | null;
  title: string;
  status?: string | null;
  href: string;
  variant?: 'inline' | 'chip' | 'block';
  meta?: ReactNode;
  onRemove?: () => Promise<void> | void;
}

export default function EntityLink({
  type,
  id,
  code,
  title,
  status,
  href,
  variant = 'inline',
  meta,
  onRemove
}: EntityLinkProps) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const icon = TYPE_META[type]?.icon;
  const typeLabel = TYPE_META[type]?.label || type;
  const codeText = code || `${typeLabel} #${id}`;

  const removeButton = onRemove ? (
    <button
      type="button"
      className="entity-link-remove"
      aria-label={`解除${typeLabel}关联`}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setConfirming(true);
      }}
    >
      <X size={12} />
    </button>
  ) : null;

  const dialog = onRemove ? (
    <ConfirmDialog
      open={confirming}
      onClose={() => setConfirming(false)}
      title={`解除与「${title}」的关联？`}
      description="解除后链路关系会同步移除，可在需要时重新关联。"
      loading={removing}
      onConfirm={async () => {
        setRemoving(true);
        try {
          await onRemove();
          setConfirming(false);
        } finally {
          setRemoving(false);
        }
      }}
    />
  ) : null;

  if (variant === 'chip') {
    return (
      <>
        <span className="entity-link is-chip">
          <Link to={href} title={`${codeText} · ${title}`}>
            {icon}
            <span className="entity-link-chip-code">{codeText}</span>
          </Link>
          {removeButton}
        </span>
        {dialog}
      </>
    );
  }

  if (variant === 'block') {
    return (
      <>
        <span className="entity-link is-block">
          <Link to={href} title={`${codeText} · ${title}`}>
            <span className="entity-link-icon" aria-hidden="true">
              {icon}
            </span>
            <span className="entity-link-copy">
              <strong>{title}</strong>
              <em>{codeText}</em>
            </span>
            {status ? <span className="entity-link-status">{status}</span> : null}
          </Link>
          {meta}
          {removeButton}
        </span>
        {dialog}
      </>
    );
  }

  return (
    <>
      <span className="entity-link is-inline">
        <Link to={href} title={`${codeText} · ${title}`}>
          {icon}
          <span className="entity-link-code">{codeText}</span>
          <span className="entity-link-title">{title}</span>
        </Link>
        {removeButton}
      </span>
      {dialog}
    </>
  );
}
