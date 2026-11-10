import { useNavigate } from 'react-router-dom';
import { ExternalLink, FolderKanban, Package } from 'lucide-react';
import { formatDate } from '../lib/format';
import { roleOf } from '../lib/constants';
import type { Requirement, RequirementStage } from '../lib/types';
import { Avatar, Badge, ProgressBar } from './ui';
import './requirement-stage-panel.css';

interface Props {
  stage: RequirementStage;
  requirement: Requirement;
  /** 由「需求流转」选中的步骤决定看立项信息还是交付产出物 */
  step: 'project' | 'delivery';
}

function dayText(value: string | null) {
  return value ? formatDate(value.slice(0, 10)) : '未设置';
}

export default function RequirementStagePanel({ stage, requirement, step }: Props) {
  const navigate = useNavigate();
  const project = stage.project;
  /** 交付完成节点已达成：需求关闭后不再展示立项事实项与交付产出提示 */
  const delivered = requirement.status === 'completed';

  if (!project) {
    return (
      <p className="req-stage-idle">
        <FolderKanban size={13} />
        {step === 'delivery'
          ? '需求还没有立项，交付产出物要等项目立项并推进到发布后才会出现在这里。'
          : requirement.status === 'approved'
            ? '评审已通过，等待立项。立项后这里会显示项目、周期与完成度。'
            : '尚未进入项目立项。'}
      </p>
    );
  }

  return (
    <>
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
        {!delivered && (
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
            {step === 'delivery' && (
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
        )}
      </div>

      {step === 'delivery' && !delivered && (
        <div className="req-stage-versions">
          <span className="req-stage-label">交付产出物 · 关联上位机版本</span>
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
    </>
  );
}
