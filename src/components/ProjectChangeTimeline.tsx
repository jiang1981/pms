import { Link } from 'react-router-dom';
import { ArrowRight, FileText, GitCompareArrows, RotateCcw, ShieldCheck, UserRound } from 'lucide-react';
import { CHANGE_DECISION_META, CURRENT_USER } from '../lib/constants';
import { getIdentity } from '../lib/identity';
import { formatDateTime, timeAgo } from '../lib/format';
import type { ChangeNode, ProjectChange } from '../lib/types';
import { Avatar, Badge, EmptyState } from './ui';
import './change.css';

interface Props {
  changes: ProjectChange[];
  onDecide: (change: ProjectChange, node: ChangeNode) => void;
  onWithdraw: (change: ProjectChange) => void;
  onNew: () => void;
}

function NodeMark({ node }: { node: ChangeNode }) {
  if (node.decision === 'approved') return <ShieldCheck size={12} />;
  if (node.decision === 'rejected') return <span>×</span>;
  return <span>{node.sequence}</span>;
}

function ChangeCard({ change, onDecide, onWithdraw }: Props & { change: ProjectChange }) {
  const me = getIdentity() || CURRENT_USER.name;
  const canDecide = change.status === 'reviewing' && change.activeNode?.reviewers.includes(me);
  const canWithdraw = change.status === 'reviewing' && change.applicant === me;

  return (
    <article className={`change-card is-${change.status}`}>
      <header className="change-card-head">
        <div className="change-card-title">
          <span className="change-code">{change.code}</span>
          <Badge tone={change.statusMeta.tone}>{change.statusMeta.label}</Badge>
          <span className="change-count">{change.items.length} 条改动</span>
        </div>
        <div className="change-card-meta">
          <span className="owner-chip">
            <Avatar name={change.applicant} size={22} />
            {change.applicant} 发起
          </span>
          <span>{formatDateTime(change.createdAt)}</span>
          <span className="change-card-age">{timeAgo(change.createdAt)}</span>
        </div>
      </header>

      <div className="change-card-reason">
        <p>{change.reason}</p>
        {change.impact && (
          <p className="change-card-impact">
            <UserRound size={12} /> 影响评估：{change.impact}
          </p>
        )}
        {change.requirementChange && (
          <Link
            className="change-card-from"
            to={`/requirements/${change.requirementChange.requirementId}`}
            title="查看来源需求与变更记录"
          >
            <FileText size={12} />
            由需求变更 {change.requirementChange.code} 触发 · {change.requirementChange.summary}
          </Link>
        )}
      </div>

      <div className="change-item-list is-readonly">
        {change.items.map((item) => (
          <div className="change-item-row" key={item.id}>
            <span className="change-item-type">{item.typeLabel}</span>
            <span className="change-item-summary">{item.summary}</span>
          </div>
        ))}
      </div>

      <div className="change-node-list">
        {change.nodes.map((node) => {
          const isActive = change.activeNode?.id === node.id;
          const meta = CHANGE_DECISION_META[node.decision];
          return (
            <div
              key={node.id}
              className={`change-node is-${node.decision} ${isActive ? 'is-active' : ''}`}
            >
              <span className="change-node-mark">
                <NodeMark node={node} />
              </span>
              <div className="change-node-body">
                <div className="change-node-top">
                  <strong>{node.roleLabel}</strong>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                  <span className="change-node-people">
                    {node.reviewers.map((name) => (
                      <span key={name} className="change-node-person">
                        <Avatar name={name} size={18} />
                        {name}
                      </span>
                    ))}
                  </span>
                  {node.decidedAt && <span className="change-node-decided">{timeAgo(node.decidedAt)}</span>}
                </div>
                {node.note ? (
                  <p className="change-node-note">
                    {node.reviewer}：{node.note}
                  </p>
                ) : (
                  <p className="change-node-duty">{isActive ? node.roleDuty : '—'}</p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <footer className="change-card-foot">
        <div className="change-notifiers">
          <span>通知人</span>
          {change.notifierMembers.map((member) => (
            <span key={member.name} className="change-node-person">
              <Avatar name={member.name} size={18} />
              {member.name}
            </span>
          ))}
        </div>
        {change.applyNote && <p className="change-apply-note">{change.applyNote}</p>}
        <div className="change-card-actions">
          {canDecide && change.activeNode && (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => onDecide(change, change.activeNode as ChangeNode)}
            >
              <GitCompareArrows size={13} /> 去审批
            </button>
          )}
          {canWithdraw && (
            <button className="btn btn-ghost btn-sm" onClick={() => onWithdraw(change)}>
              <RotateCcw size={13} /> 撤回申请
            </button>
          )}
          {!canDecide && !canWithdraw && change.status === 'reviewing' && (
            <span className="change-wait">
              等待「{change.activeNode?.roleLabel}」{change.activeNode?.reviewers.join('、')} 审批
            </span>
          )}
        </div>
      </footer>
    </article>
  );
}

export default function ProjectChangeTimeline({ changes, onDecide, onWithdraw, onNew }: Props) {
  if (!changes.length) {
    return (
      <EmptyState
        icon={GitCompareArrows}
        title="还没有项目变更"
        description="项目推进到「进行中」后，周期与任务分解的改动都需要走变更审批：提交后按项目负责人 → 产品负责人 → 工控软件室主任顺序流转，通过后自动生效。"
        action={
          <button className="btn btn-primary" onClick={onNew}>
            <GitCompareArrows size={14} /> 发起项目变更
          </button>
        }
      />
    );
  }

  const reviewing = changes.filter((change) => change.status === 'reviewing').length;

  return (
    <div className="change-list-wrap">
      {reviewing > 0 && (
        <div className="change-list-head">
          <ArrowRight size={14} />
          <span>{reviewing} 个变更正在审批中，审批通过前项目周期与任务分解保持原值</span>
        </div>
      )}
      <div className="change-list">
        {changes.map((change) => (
          <ChangeCard
            key={change.id}
            change={change}
            onDecide={onDecide}
            onWithdraw={onWithdraw}
            onNew={onNew}
            changes={changes}
          />
        ))}
      </div>
    </div>
  );
}
