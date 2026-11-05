import { BellRing, Check, CircleSlash, ClipboardCheck, Clock, X } from 'lucide-react';
import { REVIEW_NODE_META } from '../lib/constants';
import { useSession } from '../lib/session';
import { formatDateTime, formatShortDateTime } from '../lib/format';
import type { ReviewChainNode, RequirementFlowStep, RequirementStageReview } from '../lib/types';
import { Avatar, Badge } from './ui';
import './requirement-flow.css';

interface Props {
  /** 当前生效的那条链：没有变更时是需求评审链，有变更时是变更评审链 */
  nodes: ReviewChainNode[];
  steps: RequirementFlowStep[];
  notifiers: string[];
  review: RequirementStageReview | null;
  isProposer: boolean;
  proposer: string;
  onRemind?: () => void;
  onDecide?: (node: ReviewChainNode) => void;
}

export default function RequirementReviewTimeline({
  nodes,
  steps,
  notifiers,
  review,
  isProposer,
  proposer,
  onRemind,
  onDecide
}: Props) {
  const { actor, can } = useSession();
  const activeId = nodes.find((node) => node.decision === 'pending' && node.nodeType !== 'notify')?.id ?? null;

  return (
    <div className="req-flow-timeline">
      <ol className="req-node-list">
        {nodes.map((node) => {
          const meta = REVIEW_NODE_META[node.decision];
          const isActive = node.id === activeId;
          const isAborted = node.decision === 'aborted';
          const canDecide = !!onDecide && isActive && can('requirement:review') && node.reviewers.includes(actor?.name ?? '');
          return (
            <li key={node.id} className={`req-node is-${node.decision} ${isActive ? 'is-active' : ''}`}>
              <span className="req-node-mark">
                {node.decision === 'approved' ? (
                  <Check size={12} />
                ) : node.decision === 'rejected' ? (
                  <X size={12} />
                ) : node.decision === 'notified' ? (
                  <BellRing size={12} />
                ) : node.skipped || isAborted ? (
                  <CircleSlash size={12} />
                ) : (
                  node.sequence
                )}
              </span>
              <div className="req-node-body">
                <div className="req-node-top">
                  <strong>{node.roleLabel}</strong>
                  <Badge tone={node.nodeType === 'notify' ? 'info' : 'neutral'}>
                    {node.nodeType === 'notify' ? '通知节点' : '审批节点'}
                  </Badge>
                  <Badge tone={meta.tone} dot>
                    {meta.label}
                  </Badge>
                  {isActive &&
                    node.nodeType !== 'notify' &&
                    (() => {
                      const step = steps.find((item) => item.key === node.roleKey);
                      return step?.checklist.length ? (
                        <span className="req-node-tag">需逐项确认 {step.checklist.length} 项</span>
                      ) : null;
                    })()}
                  <span className="req-node-people">
                    {node.reviewerMembers.map((member) => (
                      <span className="req-node-person" key={member.name}>
                        <Avatar name={member.name} size={19} />
                        {member.name}
                      </span>
                    ))}
                  </span>
                  {canDecide && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm req-node-action"
                      onClick={() => onDecide(node)}
                    >
                      <ClipboardCheck size={13} /> 去评审
                    </button>
                  )}
                </div>

                {node.skipped && <p className="req-node-skip">跳过原因：{node.skipReason || '未填写'}</p>}
                {isAborted && <p className="req-node-skip">中止原因：{node.skipReason || '已发起需求变更'}</p>}
                {node.nodeType === 'notify' && node.decision === 'notified' ? (
                  <p className="req-node-duty">
                    到达即已通知以上 {node.reviewerMembers.length} 人，流程自动推进，无需审批
                    {node.decidedAt ? ` · ${formatShortDateTime(node.decidedAt)}` : ''}
                  </p>
                ) : null}

                {!node.skipped && !isAborted && node.decision === 'pending' && node.roleDuty && (
                  <p className="req-node-duty">{node.roleDuty}</p>
                )}

                {review && node.id === review.nodeId && (
                  <div className="req-node-wait">
                    <span>
                      <Clock size={12} /> 已等待 {review.waitingDays} 天 · 自 {formatDateTime(review.waitingSince)}
                    </span>
                    {isProposer ? (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={onRemind}>
                        <BellRing size={13} /> 提醒审批人
                      </button>
                    ) : (
                      <em>催办只限提出人 {proposer} 本人</em>
                    )}
                  </div>
                )}

                {!node.skipped && !isAborted && node.nodeType !== 'notify' && node.decision !== 'pending' && (
                  <>
                    <div className="req-node-decided">
                      {node.reviewer && <Avatar name={node.reviewer} size={19} />}
                      <strong>{node.reviewer}</strong>
                      {node.decidedAt && <em>{formatShortDateTime(node.decidedAt)}</em>}
                    </div>
                    {node.checklist.length > 0 && (
                      <div className="req-node-checklist">
                        {node.checklist.map((item, index) => (
                          <span key={`${item}-${index}`}>
                            <Check size={11} />
                            {item}
                          </span>
                        ))}
                      </div>
                    )}
                    {node.note && <p className="req-node-note">{node.note}</p>}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {notifiers.length > 0 && (
        <p className="req-flow-cc">
          结论知会
          {notifiers.map((name) => (
            <span className="req-flow-cc-person" key={name}>
              <Avatar name={name} size={18} />
              {name}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
