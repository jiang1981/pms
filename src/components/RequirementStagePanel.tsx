import { useNavigate } from 'react-router-dom';
import {
  BellRing,
  CircleDot,
  Clock,
  ExternalLink,
  FileSignature,
  FolderKanban,
  Package
} from 'lucide-react';
import { formatDate, formatDateTime } from '../lib/format';
import { roleOf } from '../lib/constants';
import type { Requirement, RequirementStage } from '../lib/types';
import { Avatar, Badge, ProgressBar } from './ui';
import './requirement-stage-panel.css';

interface Props {
  stage: RequirementStage;
  requirement: Requirement;
  isProposer: boolean;
  onRemind: () => void;
}

const REVIEW_IDLE_HINTS: Record<string, string> = {
  draft: '草稿仍在你本地流转之外，提交评审后才会进入需求池。',
  pending: '评审链已就绪，由提出人本人发起后才会落到第一个节点的评审人手里。',
  withdrawn: '本次评审已由提出人撤回，修改内容后重新发起才会再次通知评审人。',
  rejected: '评审已在某个节点被驳回，本次流转结束，可在下方「评审流程」查看驳回意见。'
};

function dayText(value: string | null) {
  return value ? formatDate(value.slice(0, 10)) : '未设置';
}

export default function RequirementStagePanel({ stage, requirement, isProposer, onRemind }: Props) {
  const navigate = useNavigate();
  const review = stage.review;
  const project = stage.project;

  return (
    <section className={`req-stage-panel req-stage-${stage.key}`}>
      <div className="req-stage-head">
        <span className="req-stage-index">
          阶段 {stage.index} / 4
        </span>
        <strong>{stage.label}</strong>
        <Badge tone={stage.key === 'delivery' ? 'success' : stage.key === 'review' ? 'warning' : 'info'}>
          {stage.statusLabel}
        </Badge>
      </div>

      {stage.key === 'draft' && (
        <p className="req-stage-idle">
          <FileSignature size={13} />
          {REVIEW_IDLE_HINTS.draft}
        </p>
      )}

      {stage.key === 'review' &&
        (review ? (
          <div className="req-stage-review">
            <div className="req-stage-node">
              <span className="req-stage-node-dot">
                <CircleDot size={13} />
              </span>
              <div>
                <strong>{review.label}</strong>
                <span>
                  第 {review.sequence} / {review.nodeCount} 个节点 · 已有 {review.decidedCount} 个节点提交结论
                </span>
              </div>
            </div>
            {review.duty && <p className="req-stage-duty">{review.duty}</p>}
            <div className="req-stage-who">
              <span className="req-stage-label">当前待处理</span>
              <div className="req-stage-people">
                {review.reviewerMembers.map((member) => (
                  <span className="req-stage-person" key={member.name}>
                    <Avatar name={member.name} size={22} />
                    <em>{member.name}</em>
                    <i>{roleOf(member.name)}</i>
                  </span>
                ))}
              </div>
            </div>
            <div className="req-stage-foot">
              <span className="req-stage-wait">
                <Clock size={12} /> 已等待 {review.waitingDays} 天 · 自 {formatDateTime(review.waitingSince)}
              </span>
              {isProposer ? (
                <button className="btn btn-secondary req-stage-remind" type="button" onClick={onRemind}>
                  <BellRing size={13} /> 提醒审批人
                </button>
              ) : (
                <span className="req-stage-quiet">催办只限提出人 {requirement.proposer} 本人</span>
              )}
            </div>
          </div>
        ) : (
          <p className="req-stage-idle">
            <Clock size={13} />
            {REVIEW_IDLE_HINTS[requirement.status] || '评审流程尚未开始。'}
          </p>
        ))}

      {(stage.key === 'project' || stage.key === 'delivery') &&
        (project ? (
          <div className="req-stage-project">
            <button className="req-stage-project-main" type="button" onClick={() => navigate(`/projects/${project.id}`)}>
              <span>
                <FolderKanban size={16} />
              </span>
              <div>
                <em>关联项目</em>
                <strong>
                  {project.code} · {project.name}
                </strong>
              </div>
              <Badge tone={project.status === 'completed' ? 'success' : 'info'}>{project.statusLabel}</Badge>
              <ExternalLink size={14} />
            </button>
            <div className="req-stage-grid">
              <div>
                <span className="req-stage-label">立项时间</span>
                <strong>{dayText(project.startDate)}</strong>
              </div>
              <div>
                <span className="req-stage-label">预计完成</span>
                <strong>{dayText(project.endDate)}</strong>
              </div>
              <div>
                <span className="req-stage-label">项目负责人</span>
                <strong className="req-stage-owner">
                  <Avatar name={project.owner} size={19} />
                  {project.owner}
                  <i>{roleOf(project.owner)}</i>
                </strong>
              </div>
              {stage.key === 'delivery' && (
                <div>
                  <span className="req-stage-label">项目发布时间</span>
                  <strong>{dayText(project.completedAt)}</strong>
                </div>
              )}
              <div className="req-stage-progress">
                <span className="req-stage-label">
                  项目完成度 <b>{project.progress}%</b>
                </span>
                <ProgressBar value={project.progress} height={6} />
                <em>
                  {project.taskStats.done} / {project.taskStats.total} 项任务完成
                </em>
              </div>
            </div>
          </div>
        ) : (
          <p className="req-stage-idle">
            <FolderKanban size={13} />
            {requirement.status === 'approved'
              ? '评审已通过，等待在待立项池中创建项目；立项后这里会显示项目、周期与完成度。'
              : '尚未进入项目立项。'}
          </p>
        ))}

      {stage.key === 'delivery' && (
        <div className="req-stage-versions">
          <span className="req-stage-label">关联上位机版本</span>
          {stage.versions.length ? (
            stage.versions.map((item) => (
              <button
                className="req-stage-version"
                type="button"
                key={item.id}
                onClick={() => navigate(`/software/${item.softwareId}`)}
              >
                <span>
                  <Package size={14} />
                </span>
                <div>
                  <strong>{item.softwareName}</strong>
                  <em>{item.version}</em>
                </div>
                <Badge tone={item.statusMeta.tone}>{item.statusMeta.label}</Badge>
                <i>{dayText(item.releasedAt || item.releaseDate)}</i>
              </button>
            ))
          ) : (
            <p className="req-stage-idle">
              本次交付还没有关联上位机版本。若交付涉及上位机变更，请在「工控软件管理」提交新版本并走版本评审，
              关联后这里会显示版本号与发布时间。
            </p>
          )}
        </div>
      )}
    </section>
  );
}
