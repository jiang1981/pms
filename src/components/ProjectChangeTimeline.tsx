import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BellRing,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  GitCompareArrows,
  RotateCcw,
  X
} from 'lucide-react';
import { CHANGE_DECISION_META, CHANGE_STATUS_META, CURRENT_USER } from '../lib/constants';
import { getIdentity } from '../lib/identity';
import { formatShortDateTime } from '../lib/format';
import type { ChangeItem, ChangeNode, ProjectChange } from '../lib/types';
import { Avatar, Badge, EmptyState } from './ui';
import './change-timeline.css';

interface Props {
  changes: ProjectChange[];
  canCreate: boolean;
  onDecide: (change: ProjectChange, node: ChangeNode) => void;
  onWithdraw: (change: ProjectChange) => void;
  onNew: () => void;
}

interface DiffRow {
  label: string;
  from?: string;
  to: string;
}

function splitArrow(value: string) {
  const [from = '', to = ''] = value.split('→');
  return { from: from.trim(), to: to.trim() };
}

function bodyAfterColon(summary: string) {
  const index = summary.indexOf('：');
  return index >= 0 ? summary.slice(index + 1).trim() : summary.trim();
}

/** 项目变更的改动项按「类型 + 字段差异」拆成可直接对照的行，避免退化成一段长文本 */
function projectItemRows(item: ChangeItem): { context: string; rows: DiffRow[] } {
  const body = bodyAfterColon(item.summary);
  const context = item.summary.includes('：') ? item.summary.slice(0, item.summary.indexOf('：')).trim() : '';

  if (item.type === 'project_period') {
    const pair = splitArrow(body);
    return { context: '', rows: [{ label: '项目周期', from: pair.from, to: pair.to }] };
  }

  if (item.type === 'project_status') {
    const pair = splitArrow(body);
    return { context: '', rows: [{ label: '项目状态', from: pair.from, to: pair.to }] };
  }

  if (item.type === 'project_owner') {
    const pair = splitArrow(body);
    return {
      context: '',
      rows: [
        {
          label: '项目负责人',
          from: item.payload.previousOwner || pair.from,
          to: item.payload.owner || pair.to
        }
      ]
    };
  }

  if (item.type === 'task_update') {
    const rows = body
      .split('；')
      .map((segment) => segment.trim())
      .filter(Boolean)
      .map((segment) => {
        const match = segment.match(/^(.+?)\s+([^→]*?)\s*→\s*(.+)$/);
        if (match) {
          return { label: match[1].trim(), from: match[2].trim(), to: match[3].trim() };
        }
        return { label: '调整', to: segment };
      });
    return { context, rows: rows.length ? rows : [{ label: '调整', to: body }] };
  }

  if (item.type === 'task_add') {
    return { context, rows: [{ label: '计划', to: body }] };
  }

  if (item.type === 'task_delete') {
    return { context: '', rows: [{ label: '删除', to: item.summary }] };
  }

  return { context: '', rows: [{ label: item.typeLabel, to: item.summary }] };
}

export function ChangeNodeList({ change }: { change: ProjectChange }) {
  return (
    <div className="mt-[2px] pt-2 border-x-0 border-b-0 border-t border-dashed border-[var(--line)]">
      <p className="mb-[2px] mt-0 text-[length:var(--text-meta)] font-semibold tracking-[0.04em] text-[var(--ink-400)]">
        审批链路 · {change.decidedCount}/{change.nodeCount} 节点已完成
      </p>
      <ol className="req-node-list">
        {change.nodes.map((node) => {
          const isActive = change.activeNode?.id === node.id;
          const meta = CHANGE_DECISION_META[node.decision];
          const isNotify = node.nodeType === 'notify';
          return (
            <li
              key={node.id}
              className={`req-node is-${node.decision}${isActive ? ' is-active' : ''}`}
            >
              <span className="req-node-mark">
                {node.decision === 'approved' ? (
                  <Check size={12} />
                ) : node.decision === 'rejected' ? (
                  <X size={12} />
                ) : node.decision === 'notified' ? (
                  <BellRing size={12} />
                ) : (
                  node.sequence
                )}
              </span>
              <div className="req-node-body">
                <div className="req-node-top">
                  <strong>{node.roleLabel}</strong>
                  <Badge tone={isNotify ? 'info' : 'neutral'}>
                    {isNotify ? '通知节点' : '审批节点'}
                  </Badge>
                  <Badge tone={meta.tone} dot>
                    {meta.label}
                  </Badge>
                  <span className="req-node-people">
                    {node.reviewers.map((name) => (
                      <span key={name} className="req-node-person">
                        <Avatar name={name} size={19} />
                        {name}
                      </span>
                    ))}
                  </span>
                </div>
                {isNotify || (node.decision !== 'pending' && node.decidedAt) ? (
                  <div className="req-node-decided">
                    {!isNotify && node.reviewer ? <Avatar name={node.reviewer} size={19} /> : null}
                    <strong>{isNotify ? '通知时间' : node.reviewer ?? '—'}</strong>
                    <em>{formatShortDateTime(node.decidedAt ?? node.createdAt)}</em>
                  </div>
                ) : null}
                {node.decision === 'pending' ? (
                  <p className="req-node-duty">{node.roleDuty || '—'}</p>
                ) : null}
                {node.decision !== 'pending' && node.note ? (
                  <p className="req-node-note">{node.note}</p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export default function ProjectChangeTimeline({ changes, canCreate, onDecide, onWithdraw, onNew }: Props) {
  const [expandedIds, setExpandedIds] = useState<number[]>([]);
  const me = getIdentity() || CURRENT_USER.name;

  if (!changes.length) {
    return (
      <EmptyState
        icon={GitCompareArrows}
        title="还没有项目变更"
        description={
          canCreate
            ? '项目推进到「进行中」后，周期与任务分解的改动都需要走变更审批：提交后按项目负责人 → 产品负责人 → 工控软件室主任顺序流转，通过后自动生效。'
            : '项目推进到「进行中」后，周期与任务分解的改动由项目负责人发起变更审批，通过后自动生效。'
        }
        action={
          canCreate ? (
            <button className="btn btn-primary" onClick={onNew}>
              <GitCompareArrows size={14} /> 发起项目变更
            </button>
          ) : undefined
        }
      />
    );
  }

  const ordered = [...changes].sort((a, b) => {
    const rank = (change: ProjectChange) => (change.status === 'reviewing' ? 0 : 1);
    return rank(a) - rank(b) || (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
  });

  const toggleExpanded = (id: number) => {
    setExpandedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
  };

  return (
    <ol className="change-tl is-in-panel">
      {ordered.map((change) => {
        const statusMeta = CHANGE_STATUS_META[change.status];
        const activeNode = change.status === 'reviewing' ? change.activeNode : null;
        const canDecide = Boolean(activeNode?.reviewers.includes(me));
        const canWithdraw = change.status === 'reviewing' && change.applicant === me;
        const rejectedNode = change.nodes.find((node) => node.decision === 'rejected');
        const lastDecided = [...change.nodes]
          .filter((node) => node.decision !== 'pending')
          .sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? ''))[0];
        const expanded = expandedIds.includes(change.id);

        return (
          <li
            key={change.id}
            className={`change-tl-node ${change.status === 'reviewing' ? 'is-active' : `is-${change.status}`}`}
          >
            <span className="change-tl-dot" />
            <div className="change-tl-body">
              <div className="change-tl-head">
                <span className="project-code">{change.code}</span>
                <Badge tone={statusMeta.tone} dot>
                  {statusMeta.label}
                </Badge>
                <span className="change-tl-who">
                  <Avatar name={change.applicant} size={16} />
                  {change.applicant} 发起
                </span>
                <span className="change-tl-time">
                  <Clock size={11} /> {formatShortDateTime(change.createdAt)}
                </span>
              </div>

              <p className="change-tl-reason">{change.reason}</p>

              {change.requirementChange && (
                <Link
                  className="inline-flex w-fit max-w-full items-center gap-1 rounded-[7px] border border-solid border-[var(--accent-200)] bg-[var(--accent-50)] px-[9px] py-1 text-[length:var(--text-meta)] leading-[1.5] text-[var(--accent-700)]! no-underline hover:border-[var(--accent-500)] hover:text-[var(--accent-800)]!"
                  to={`/requirements/${change.requirementChange.requirementId}`}
                  title="查看来源需求与变更记录"
                >
                  <FileText size={11} />
                  由需求变更 {change.requirementChange.code} 触发 · {change.requirementChange.summary}
                  <ArrowRight size={11} />
                </Link>
              )}

              <div className="grid gap-[7px]">
                {change.items.map((item) => {
                  const { context, rows } = projectItemRows(item);
                  return (
                    <div className="grid min-w-0 gap-1.5" key={item.id}>
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="px-2 py-[2px] border border-solid border-[var(--accent-200)] rounded-[6px] bg-[var(--accent-50)] text-[length:var(--text-meta)] font-[650] whitespace-nowrap text-[var(--accent-800)]">{item.typeLabel}</span>
                        {context && (
                          <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] font-semibold text-[var(--ink-700)]">{context}</span>
                        )}
                      </div>
                      <ul className="change-diff is-compact">
                        {rows.map((row, index) => (
                          <li key={`${item.id}-${index}`} className={row.from === undefined ? 'is-single' : ''}>
                            <span>{row.label}</span>
                            {row.from !== undefined && <p className="is-from">{row.from || '未设置'}</p>}
                            <p className="is-to">{row.to || '未设置'}</p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>

              {activeNode && (
                <p className="change-tl-note">
                  <Clock size={11} /> 等待「{activeNode.roleLabel}」{activeNode.reviewers.join('、')} 审批
                </p>
              )}

              <div className="change-tl-footer">
                {change.status === 'approved' && (
                  <span className="change-tl-stat is-ok">
                    <Check size={11} />
                    {change.decidedCount}/{change.nodeCount} 节点完成
                  </span>
                )}
                {change.status === 'rejected' && (
                  <span className="change-tl-stat is-reject">
                    <X size={11} />
                    {rejectedNode?.roleLabel || '某节点'}驳回
                    {lastDecided?.reviewer && ` · ${lastDecided.reviewer}`}
                  </span>
                )}
                {change.applyNote && <span className="change-tl-applied">{change.applyNote}</span>}

                <div className="change-tl-actions">
                  <button type="button" className="change-tl-link" onClick={() => toggleExpanded(change.id)}>
                    {expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                    {expanded ? '收起审批详情' : '展开审批详情'}
                  </button>
                  {canDecide && activeNode && (
                    <button className="btn btn-primary btn-sm" onClick={() => onDecide(change, activeNode)}>
                      <GitCompareArrows size={13} /> 去审批
                    </button>
                  )}
                  {canWithdraw && (
                    <button className="btn btn-ghost btn-sm" onClick={() => onWithdraw(change)}>
                      <RotateCcw size={13} /> 撤回申请
                    </button>
                  )}
                </div>
              </div>

              {expanded && <ChangeNodeList change={change} />}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
