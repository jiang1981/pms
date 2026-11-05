import { useNavigate } from 'react-router-dom';
import { ArrowRight, Check, CircleAlert, CircleDot, Clock, Link2, X } from 'lucide-react';
import { CHANGE_STATUS_META } from '../lib/constants';
import { formatShortDateTime } from '../lib/format';
import type { RequirementChange } from '../lib/types';
import { Avatar, Badge } from './ui';
import './change-timeline.css';
import './requirement-flow.css';

interface Props {
  changes: RequirementChange[];
  activeChangeId: number | null;
  /** 服务端判定当前提出人不能发起变更时给出的原因 */
  blockReason?: string;
}

/** 需求变更记录：时间轴样式，activeChange 在顶端，历史变更倒序 */
export default function RequirementChangeRecords({ changes, activeChangeId, blockReason }: Props) {
  const navigate = useNavigate();

  const historyChanges = changes
    .filter((c) => !(c.id === activeChangeId && c.status === 'reviewing'))
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  const activeHere = changes.find((c) => c.id === activeChangeId && c.status === 'reviewing') ?? null;

  if (!historyChanges.length && !blockReason && !activeHere) return null;

  return (
    <section className="panel req-change-records">
      <div className="req-change-records-head">
        <div>
          <h2>历史变更</h2>
          <p>
            {activeHere
              ? `「${activeHere.code}」审批进行中，以下共 ${historyChanges.length} 次已结束变更`
              : `${historyChanges.length} 次已结束变更`}
          </p>
        </div>
      </div>

      {blockReason && (
        <p className="req-change-block">
          <CircleAlert size={13} />
          {blockReason}
        </p>
      )}

      <ol className="change-tl">
        {activeHere && (
          <li className="change-tl-node is-active">
            <span className="change-tl-dot" />
            <div className="change-tl-body">
              <div className="change-tl-head">
                <span className="requirement-code">{activeHere.code}</span>
                <Badge tone="warning" dot>{CHANGE_STATUS_META.reviewing.label}</Badge>
                <span className="change-tl-time">
                  <Clock size={11} /> {formatShortDateTime(activeHere.createdAt)}
                </span>
              </div>
              <p className="change-tl-reason">{activeHere.reason}</p>
              {activeHere.diff.length > 0 && (
                <ul className="change-diff is-compact">
                  {activeHere.diff.map((item) => (
                    <li key={item.key}>
                      <span>{item.label}</span>
                      <p className="is-from">{item.from}</p>
                      <p className="is-to">{item.to}</p>
                    </li>
                  ))}
                </ul>
              )}
              <p className="change-tl-note">
                <CircleDot size={11} /> 评审现场在左侧「需求流转 · 变更评审」
              </p>
            </div>
          </li>
        )}

        {historyChanges.map((change) => {
          const approvedNodes = change.nodes.filter((n) => n.decision === 'approved');
          const rejectedNodes = change.nodes.filter((n) => n.decision === 'rejected');
          const lastDecided = [...change.nodes]
            .filter((n) => n.decision !== 'pending')
            .sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? ''))[0];

          return (
            <li key={change.id} className={`change-tl-node is-${change.status}`}>
              <span className="change-tl-dot" />
              <div className="change-tl-body">
                <div className="change-tl-head">
                  <span className="requirement-code">{change.code}</span>
                  <Badge
                    tone={CHANGE_STATUS_META[change.status].tone}
                    dot
                  >
                    {CHANGE_STATUS_META[change.status].label}
                  </Badge>
                  <span className="change-tl-who">
                    <Avatar name={change.applicant} size={16} />
                    {change.applicant}
                  </span>
                  <span className="change-tl-time">
                    <Clock size={11} /> {formatShortDateTime(change.createdAt)}
                  </span>
                </div>

                <p className="change-tl-reason">{change.reason}</p>

                {change.diff.length > 0 && (
                  <ul className="change-diff is-compact">
                    {change.diff.map((item) => (
                      <li key={item.key}>
                        <span>{item.label}</span>
                        <p className="is-from">{item.from}</p>
                        <p className="is-to">{item.to}</p>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="change-tl-footer">
                  {change.status === 'approved' && (
                    <span className="change-tl-stat is-ok">
                      <Check size={11} />
                      {approvedNodes.length}/{change.nodes.length} 节点通过
                    </span>
                  )}
                  {change.status === 'rejected' && (
                    <span className="change-tl-stat is-reject">
                      <X size={11} />
                      {rejectedNodes[0]?.roleLabel || '某节点'}驳回
                      {lastDecided?.reviewer && ` · ${lastDecided.reviewer}`}
                    </span>
                  )}
                  {change.applyNote && (
                    <span className="change-tl-applied">{change.applyNote}</span>
                  )}
                  {(change.project || change.projectChange) && (
                    <button
                      type="button"
                      className="change-tl-link"
                      onClick={() => navigate(`/projects/${change.project?.id}`)}
                    >
                      <Link2 size={11} />
                      查看关联
                      <ArrowRight size={11} />
                    </button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
