import { BellRing, Check, CircleSlash, ClipboardCheck, Download, Send, X } from 'lucide-react';
import { attachmentUrl } from '../lib/api';
import { formatShortDateTime } from '../lib/format';
import { REVIEW_NODE_META, TRIAL_FIELD_LABELS } from '../lib/constants';
import type { ReviewNode, SoftwareReview, SoftwareVersion } from '../lib/types';
import { Avatar, Badge } from './ui';
import './requirement-flow.css';

function formatSize(bytes: number | null) {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function TrialSummary({ node }: { node: ReviewNode }) {
  if (!node.trial) return null;
  return (
    <div className="review-trial-summary">
      {TRIAL_FIELD_LABELS.map((field) => {
        const value = node.trial?.[field.key];
        if (field.key === 'quantity' ? !(Number(value) > 0) : !value) return null;
        return (
          <span key={field.key}>
            <em>{field.label}</em>
            <strong>{String(value)}</strong>
          </span>
        );
      })}
    </div>
  );
}

export default function ReviewTimeline({
  review,
  version,
  onDecide
}: {
  review: SoftwareReview;
  version: SoftwareVersion;
  onDecide: (node: ReviewNode) => void;
}) {
  const activeId = review.status === 'reviewing' ? review.activeNode?.id : null;

  return (
    <div className="review-flow">
      <div className="review-flow-head">
        <div className="review-flow-meta">
          <span>
            <Send size={12} /> 发起人 <strong>{review.initiator}</strong>
          </span>
          <span>
            <ClipboardCheck size={12} /> 进度{' '}
            <strong>
              {review.decidedCount} / {review.nodeCount}
            </strong>
          </span>
          <span className="review-flow-notifiers">
            <BellRing size={12} /> 通知人
            {review.notifierMembers.map((member) => (
              <Avatar key={member.name} name={member.name} size={18} />
            ))}
          </span>
        </div>
        <span className="review-flow-time">{formatShortDateTime(review.createdAt)} 发起</span>
      </div>

      <ol className="review-node-list">
        {review.nodes.map((node) => {
          const meta = REVIEW_NODE_META[node.decision];
          const isActive = node.id === activeId;
          return (
            <li key={node.id} className={`review-node is-${node.decision} ${isActive ? 'is-active' : ''}`}>
              <span className="review-node-mark">
                {node.decision === 'approved' ? (
                  <Check size={12} />
                ) : node.decision === 'rejected' ? (
                  <X size={12} />
                ) : node.decision === 'notified' ? (
                  <BellRing size={12} />
                ) : node.skipped ? (
                  <CircleSlash size={12} />
                ) : (
                  node.sequence
                )}
              </span>
              <div className="review-node-body">
                <div className="review-node-top">
                  <strong>{node.roleLabel}</strong>
                  <Badge tone={node.nodeType === 'notify' ? 'info' : 'neutral'}>
                    {node.nodeType === 'notify' ? '通知节点' : '审批节点'}
                  </Badge>
                  <Badge tone={meta.tone} dot>
                    {meta.label}
                  </Badge>
                  {!node.skipped && node.nodeType !== 'notify' && node.evidence.attachmentRequired && (
                    <span className="review-node-tag">需上传{node.evidence.attachmentRequired}</span>
                  )}
                  {!node.skipped && node.nodeType !== 'notify' && node.evidence.trial === 'required' && (
                    <span className="review-node-tag">需提交试流结论</span>
                  )}
                  <span className="review-node-people">
                    {node.reviewerMembers.map((member) => (
                      <span className="review-node-person" key={member.name}>
                        <Avatar name={member.name} size={19} />
                        {member.name}
                      </span>
                    ))}
                  </span>
                  {isActive && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm review-node-action"
                      onClick={() => onDecide(node)}
                    >
                      <ClipboardCheck size={13} /> 去评审
                    </button>
                  )}
                </div>

                {node.nodeType === 'notify' && node.decision === 'notified' ? (
                  <p className="review-node-duty">
                    到达即已通知以上 {node.reviewerMembers.length} 人，流程自动推进，无需评审
                    {node.decidedAt ? ` · ${formatShortDateTime(node.decidedAt)}` : ''}
                  </p>
                ) : null}

                {!node.skipped && node.nodeType !== 'notify' && node.decision === 'pending' && node.roleFocus && (
                  <p className="review-node-duty">{node.roleFocus}</p>
                )}

                {!node.skipped && node.nodeType !== 'notify' && node.roleChecklist?.length ? (
                  <div className="req-node-checklist">
                    {node.roleChecklist.map((item, index) => (
                      <span key={`${node.id}-${index}`}>
                        <Check size={11} />
                        {item}
                      </span>
                    ))}
                  </div>
                ) : null}

                {node.skipped && (
                  <p className="review-node-skip">
                    跳过原因：{node.skipReason || '未填写'}
                  </p>
                )}

                {node.decision !== 'pending' && !node.skipped && node.nodeType !== 'notify' && (
                  <>
                    <div className="review-node-decided">
                      <Avatar name={node.reviewer ?? ''} size={19} />
                      <strong>{node.reviewer}</strong>
                      {node.decidedAt && <em>{formatShortDateTime(node.decidedAt)}</em>}
                    </div>
                    {node.note && <p className="review-node-note">{node.note}</p>}
                    <TrialSummary node={node} />
                    {node.attachmentName && (
                      <a
                        className="review-node-attachment"
                        href={
                          node.attachmentStored ? attachmentUrl(node.attachmentStored) : undefined
                        }
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Download size={12} />
                        {node.attachmentName}
                        {node.attachmentSize ? <em>{formatSize(node.attachmentSize)}</em> : null}
                      </a>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {review.status !== 'reviewing' && (
        <p className="review-flow-foot">
          {review.status === 'approved'
            ? `全部审批节点已通过，${version.version} 已可安排现场发布，通知人已收到结论。`
            : '流程已在某个节点驳回并结束，发起人已收到通知，可补充材料后重新发起评审。'}
        </p>
      )}
    </div>
  );
}
