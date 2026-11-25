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
    <div className="flex flex-wrap gap-[4px_10px]">
      {TRIAL_FIELD_LABELS.map((field) => {
        const value = node.trial?.[field.key];
        if (field.key === 'quantity' ? !(Number(value) > 0) : !value) return null;
        return (
          <span
            key={field.key}
            className="inline-flex items-baseline gap-[4px] rounded-[5px] border border-[var(--accent-100)] bg-[var(--accent-50)] px-[7px] py-[3px] text-[length:var(--text-meta)]"
          >
            <em className="not-italic text-[color:var(--ink-400)]">{field.label}</em>
            <strong className="[font-weight:650] text-[color:var(--accent-800)]">{String(value)}</strong>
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
    <div className="mt-[10px] grid gap-[10px] rounded-[10px] border border-[var(--line)] bg-[rgba(255,255,255,0.6)] p-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-[12px] pb-[9px] [border-bottom:1px_dashed_var(--line)]">
        <div className="flex flex-wrap items-center gap-[14px] text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
          <span className="inline-flex items-center gap-[4px]">
            <Send size={12} /> 发起人 <strong className="text-[length:var(--text-meta)] [font-weight:650] text-[color:var(--ink-800)]">{review.initiator}</strong>
          </span>
          <span className="inline-flex items-center gap-[4px]">
            <ClipboardCheck size={12} /> 进度{' '}
            <strong className="text-[length:var(--text-meta)] [font-weight:650] text-[color:var(--ink-800)]">
              {review.decidedCount} / {review.nodeCount}
            </strong>
          </span>
          <span className="inline-flex items-center gap-[4px] [&_.avatar]:ml-[2px]">
            <BellRing size={12} /> 通知人
            {review.notifierMembers.map((member) => (
              <Avatar key={member.name} name={member.name} size={18} />
            ))}
          </span>
        </div>
        <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{formatShortDateTime(review.createdAt)} 发起</span>
      </div>

      <ol className="m-0 grid list-none gap-[4px] p-0">
        {review.nodes.map((node) => {
          const meta = REVIEW_NODE_META[node.decision];
          const isActive = node.id === activeId;
          const isApproved = node.decision === 'approved';
          const isRejected = node.decision === 'rejected';
          const isSkipped = node.decision === 'skipped';
          return (
            <li
              key={node.id}
              className={`grid grid-cols-[20px_minmax(0,1fr)] gap-[8px] rounded-[8px] px-[8px] py-[7px] transition-[background,border-color] duration-[160ms] ease-[ease] ${
                isRejected ? '!bg-[var(--danger-50)]' : ''
              } ${isSkipped ? 'opacity-[0.68]' : ''} ${
                isActive ? 'border border-[var(--warning-100)] bg-[var(--warning-50)]' : ''
              }`}
            >
              <span
                className={`mt-[1px] inline-flex h-[20px] w-[20px] items-center justify-center rounded-full border border-[var(--line-strong)] bg-[var(--surface)] text-[length:var(--text-meta)] font-bold text-[color:var(--ink-400)] ${
                  isApproved
                    ? '!border-[var(--accent-200)] !bg-[var(--accent-50)] !text-[color:var(--accent-700)]'
                    : ''
                } ${
                  isRejected
                    ? '!border-[var(--danger-100)] !bg-[var(--danger-50)] !text-[color:var(--danger-600)]'
                    : ''
                } ${isActive ? '!border-[var(--warning-500)] !bg-[var(--warning-500)] !text-white' : ''}`}
              >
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
              <div className="grid min-w-0 gap-[5px]">
                <div className="flex flex-wrap items-center gap-[7px]">
                  <strong className="text-[11px] [font-weight:650] text-[color:var(--ink-900)]">{node.roleLabel}</strong>
                  <Badge tone={node.nodeType === 'notify' ? 'info' : 'neutral'}>
                    {node.nodeType === 'notify' ? '通知节点' : '审批节点'}
                  </Badge>
                  <Badge tone={meta.tone} dot>
                    {meta.label}
                  </Badge>
                  {!node.skipped && node.nodeType !== 'notify' && node.evidence.attachmentRequired && (
                    <span className="rounded-[5px] bg-[var(--warning-50)] px-[6px] py-[1px] text-[length:var(--text-meta)] font-semibold text-[color:var(--warning-700)]">需上传{node.evidence.attachmentRequired}</span>
                  )}
                  {!node.skipped && node.nodeType !== 'notify' && node.evidence.trial === 'required' && (
                    <span className="rounded-[5px] bg-[var(--warning-50)] px-[6px] py-[1px] text-[length:var(--text-meta)] font-semibold text-[color:var(--warning-700)]">需提交试流结论</span>
                  )}
                  <span className="ml-auto inline-flex flex-wrap items-center gap-[7px] max-[761px]:!ml-0 max-[761px]:w-full">
                    {node.reviewerMembers.map((member) => (
                      <span className="inline-flex items-center gap-[4px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]" key={member.name}>
                        <Avatar name={member.name} size={19} />
                        {member.name}
                      </span>
                    ))}
                  </span>
                  {isActive && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm ml-[4px]"
                      onClick={() => onDecide(node)}
                    >
                      <ClipboardCheck size={13} /> 去评审
                    </button>
                  )}
                </div>

                {node.nodeType === 'notify' && node.decision === 'notified' ? (
                  <p className="text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-400)]">
                    到达即已通知以上 {node.reviewerMembers.length} 人，流程自动推进，无需评审
                    {node.decidedAt ? ` · ${formatShortDateTime(node.decidedAt)}` : ''}
                  </p>
                ) : null}

                {!node.skipped && node.nodeType !== 'notify' && node.decision === 'pending' && node.roleFocus && (
                  <p className="text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-400)]">{node.roleFocus}</p>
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
                  <p className="text-[length:var(--text-meta)] italic text-[color:var(--ink-400)]">
                    跳过原因：{node.skipReason || '未填写'}
                  </p>
                )}

                {node.decision !== 'pending' && !node.skipped && node.nodeType !== 'notify' && (
                  <>
                    <div className="inline-flex items-center gap-[6px] text-[length:var(--text-meta)] text-[color:var(--ink-600)]">
                      <Avatar name={node.reviewer ?? ''} size={19} />
                      <strong className="[font-weight:650] text-[color:var(--ink-800)]">{node.reviewer}</strong>
                      {node.decidedAt && <em className="text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)]">{formatShortDateTime(node.decidedAt)}</em>}
                    </div>
                    {node.note && (
                      <p
                        className={`rounded-r-[6px] border-l-2 px-[9px] py-[6px] text-[length:var(--text-meta)] leading-[1.65] ${
                          isRejected
                            ? 'border-l-[var(--danger-500)] bg-[rgba(255,255,255,0.72)] text-[color:var(--danger-700)]'
                            : 'border-l-[var(--line-strong)] bg-[var(--surface-muted)] text-[color:var(--ink-700)]'
                        }`}
                      >
                        {node.note}
                      </p>
                    )}
                    <TrialSummary node={node} />
                    {node.attachmentName && (
                      <a
                        className="inline-flex w-fit items-center gap-[5px] rounded-[6px] border border-[var(--info-100)] bg-[var(--info-50)] px-[8px] py-[4px] text-[length:var(--text-meta)] text-[color:var(--info-700)] no-underline hover:border-[var(--info-500)]"
                        href={
                          node.attachmentStored ? attachmentUrl(node.attachmentStored) : undefined
                        }
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Download size={12} />
                        {node.attachmentName}
                        {node.attachmentSize ? <em className="text-[length:var(--text-meta)] not-italic text-[color:var(--info-600)]">{formatSize(node.attachmentSize)}</em> : null}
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
        <p className="mt-[2px] pt-[9px] text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-500)] [border-top:1px_dashed_var(--line)]">
          {review.status === 'approved'
            ? `全部审批节点已通过，${version.version} 已可安排现场发布，通知人已收到结论。`
            : '流程已在某个节点驳回并结束，发起人已收到通知，可补充材料后重新发起评审。'}
        </p>
      )}
    </div>
  );
}
