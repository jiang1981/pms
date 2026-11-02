import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  CircleAlert,
  CircleDot,
  ClipboardCheck,
  Clock,
  FileText,
  Link2,
  Undo2
} from 'lucide-react';
import { REVIEW_NODE_META } from '../lib/constants';
import { formatDateTime, formatShortDateTime } from '../lib/format';
import { useSession } from '../lib/session';
import type { RequirementChange } from '../lib/types';
import { Avatar, Badge } from './ui';
import './requirement-flow.css';

interface Props {
  changes: RequirementChange[];
  activeChangeId: number | null;
  /** 服务端判定当前提出人不能发起变更时给出的原因 */
  blockReason?: string;
  onDecide: (change: RequirementChange, nodeId: number) => void;
  onWithdraw: (change: RequirementChange) => void;
}

/** 需求变更记录：每一次变更的改动内容、逐节点结论和落地结果都留在这里 */
export default function RequirementChangeRecords({
  changes,
  activeChangeId,
  blockReason,
  onDecide,
  onWithdraw
}: Props) {
  const { actor, can } = useSession();
  const navigate = useNavigate();
  if (!changes.length && !blockReason) return null;

  return (
    <section className="panel req-change-records">
      <div className="req-change-records-head">
        <div>
          <h2>变更记录</h2>
          <p>
            {changes.length
              ? `${changes.length} 次需求变更，改动内容、评审留痕与落地结果全程可追溯`
              : '这条需求还没有发起过变更'}
          </p>
        </div>
      </div>

      {blockReason && (
        <p className="req-change-block">
          <CircleAlert size={13} />
          {blockReason}
        </p>
      )}

      <div className="req-change-list">
        {changes.map((change) => {
          const activeNode =
            change.status === 'reviewing'
              ? change.nodes.find((node) => node.decision === 'pending') ?? null
              : null;
          const canDecide = Boolean(
            activeNode && can('requirement:review') && activeNode.reviewers.includes(actor?.name ?? '')
          );
          const canWithdraw =
            change.status === 'reviewing' && change.applicant === actor?.name && change.id === activeChangeId;
          return (
            <article key={change.id} className={`req-change-item is-${change.status}`}>
              <div className="req-change-item-head">
                <span className="requirement-code">{change.code}</span>
                <Badge tone={change.status === 'approved' ? 'success' : change.status === 'rejected' ? 'danger' : change.status === 'withdrawn' ? 'neutral' : 'warning'} dot>
                  {change.statusLabel}
                </Badge>
                <span className="req-change-item-who">
                  <Avatar name={change.applicant} size={19} />
                  {change.applicant} 发起
                </span>
                <span className="req-change-item-time">
                  <Clock size={11} /> {formatDateTime(change.createdAt)}
                </span>
              </div>

              <p className="req-change-item-reason">
                <span>变更原因</span>
                {change.reason}
              </p>

              <ul className="req-change-diff is-compact">
                {change.diff.map((item) => (
                  <li key={item.key}>
                    <span>{item.label}</span>
                    <p className="is-from">{item.from}</p>
                    <p className="is-to">{item.to}</p>
                  </li>
                ))}
              </ul>

              <ol className="req-node-list req-change-nodes">
                {change.nodes.map((node) => {
                  const meta = REVIEW_NODE_META[node.decision];
                  const isActive = activeNode?.id === node.id;
                  return (
                    <li key={node.id} className={`req-node is-${node.decision} ${isActive ? 'is-active' : ''}`}>
                      <span className="req-node-mark">
                        {node.decision === 'approved' ? (
                          <Check size={12} />
                        ) : node.decision === 'rejected' ? (
                          <Undo2 size={12} />
                        ) : isActive ? (
                          <CircleDot size={13} />
                        ) : (
                          node.sequence
                        )}
                      </span>
                      <div className="req-node-body">
                        <div className="req-node-top">
                          <strong>{node.roleLabel}</strong>
                          <Badge tone={meta.tone} dot>
                            {meta.label}
                          </Badge>
                          <span className="req-node-people">
                            {node.reviewers.map((name) => (
                              <span className="req-node-person" key={name}>
                                <Avatar name={name} size={18} />
                                {name}
                              </span>
                            ))}
                          </span>
                          {isActive && canDecide && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm req-node-action"
                              onClick={() => onDecide(change, node.id)}
                            >
                              <ClipboardCheck size={13} /> 去评审
                            </button>
                          )}
                        </div>
                        {node.decision !== 'pending' && (
                          <>
                            <div className="req-node-decided">
                              {node.reviewer && <Avatar name={node.reviewer} size={18} />}
                              <strong>{node.reviewer}</strong>
                              {node.decidedAt && <em>{formatShortDateTime(node.decidedAt)}</em>}
                            </div>
                            {node.note && <p className="req-node-note">{node.note}</p>}
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>

              {change.status === 'reviewing' && (
                <p className="req-change-item-tip">
                  {activeNode
                    ? `正在「${activeNode.roleLabel}」节点评审，通过后才会写回需求内容。`
                    : '评审链路已全部提交，等待生效。'}
                  {canWithdraw ? '发起人在评审结束前可以撤回本次变更。' : ''}
                </p>
              )}

              {change.applyNote && change.status !== 'reviewing' && (
                <p className="req-change-item-applied">{change.applyNote}</p>
              )}

              {(change.project || change.projectChange || change.projectNotice) && (
                <div className="req-change-item-links">
                  {change.project && (
                    <button type="button" className="req-change-link" onClick={() => navigate(`/projects/${change.project?.id}`)}>
                      <Link2 size={12} />
                      关联项目 {change.project.code}
                      <ArrowRight size={12} />
                    </button>
                  )}
                  {change.projectChange && (
                    <button
                      type="button"
                      className="req-change-link is-change"
                      onClick={() => navigate(`/projects/${change.project?.id}?tab=changes`)}
                    >
                      <FileText size={12} />
                      由本次变更触发的项目变更 {change.projectChange.code}
                      <ArrowRight size={12} />
                    </button>
                  )}
                  {!change.projectChange && change.projectNotice && (
                    <span className="req-change-notice">{change.projectNotice}</span>
                  )}
                </div>
              )}

              {change.notifiers.length > 0 && (
                <p className="req-flow-cc">
                  结论知会
                  {change.notifiers.map((name) => (
                    <span className="req-flow-cc-person" key={name}>
                      <Avatar name={name} size={18} />
                      {name}
                    </span>
                  ))}
                </p>
              )}

              {canWithdraw && (
                <div className="req-change-item-actions">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => onWithdraw(change)}>
                    <Undo2 size={13} /> 撤回本次变更
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
