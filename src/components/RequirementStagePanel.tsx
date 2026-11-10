import { useNavigate } from 'react-router-dom';
import { Download, ExternalLink, FileText, FolderKanban, Package } from 'lucide-react';
import { formatDate } from '../lib/format';
import { roleOf } from '../lib/constants';
import { projectDocUrl, requirementDocUrl } from '../lib/api';
import type { ProjectDocument, Requirement, RequirementStage } from '../lib/types';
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

/** 项目文档的打开地址：上传文件走后端下载，外链直接打开 */
function docHref(doc: ProjectDocument) {
  if (doc.docStored) {
    return doc.source === 'requirement' ? requirementDocUrl(doc.docStored) : projectDocUrl(doc.docStored);
  }
  return doc.url;
}

export default function RequirementStagePanel({ stage, requirement, step }: Props) {
  const navigate = useNavigate();
  const project = stage.project;
  /** 交付完成节点已达成：需求关闭后不再展示立项事实项与交付产出提示 */
  const delivered = requirement.status === 'completed';
  const documents = stage.documents ?? [];
  const artifactCount = stage.versions.length + documents.length;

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
      {step === 'project' && !delivered && (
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
          <div className="req-stage-progress">
            <span className="req-stage-label">
              项目完成度 <b>{project.progress}%</b>
            </span>
            <span className="req-stage-progress-value">
              <ProgressBar value={project.progress} height={6} />
              <em>
                {project.taskStats.done} / {project.taskStats.total} 项
              </em>
            </span>
          </div>
        </div>
      )}

      {step === 'delivery' && !delivered && (
        <div className="req-stage-deliverables">
          <div className="req-stage-sec">
            <span className="req-stage-sec-title">交付产出物</span>
            <em>{artifactCount} 项</em>
          </div>

          {artifactCount ? (
            <div className="req-stage-list">
              {stage.versions.map((item) => (
                <button
                  className="resource-row hover-card"
                  type="button"
                  key={`v-${item.id}`}
                  onClick={() => navigate(`/software/${item.softwareId}`)}
                >
                  <span className="resource-row-icon" aria-hidden="true">
                    <Package size={14} />
                  </span>
                  <span className="resource-row-copy">
                    <strong className="resource-row-title">{item.softwareName}</strong>
                    <em className="resource-row-meta">{item.version}</em>
                  </span>
                  <span className="resource-row-tail">
                    <Badge tone={item.statusMeta.tone}>{item.statusMeta.label}</Badge>
                    <i className="resource-row-date">{dayText(item.releasedAt || item.releaseDate)}</i>
                    <ExternalLink size={13} className="resource-row-open" aria-hidden="true" />
                  </span>
                </button>
              ))}
              {documents.map((doc) => {
                const href = docHref(doc);
                const body = (
                  <>
                    <span className="resource-row-icon" aria-hidden="true">
                      <FileText size={14} />
                    </span>
                    <span className="resource-row-copy">
                      <strong className="resource-row-title">{doc.title}</strong>
                      <em className="resource-row-meta">{doc.kindLabel}</em>
                    </span>
                    <span className="resource-row-tail">
                      {doc.docStored ? (
                        <Download size={13} className="resource-row-open" aria-hidden="true" />
                      ) : (
                        <ExternalLink size={13} className="resource-row-open" aria-hidden="true" />
                      )}
                    </span>
                  </>
                );
                if (!href) {
                  return (
                    <div className="resource-row" key={`d-${doc.id}`}>
                      {body}
                    </div>
                  );
                }
                return doc.docStored ? (
                  <a className="resource-row hover-card" key={`d-${doc.id}`} href={href}>
                    {body}
                  </a>
                ) : (
                  <a
                    className="resource-row hover-card"
                    key={`d-${doc.id}`}
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {body}
                  </a>
                );
              })}
            </div>
          ) : (
            <div className="req-stage-empty">
              <p>尚未关联上位机版本或文档</p>
              <div>
                <button type="button" className="link-button" onClick={() => navigate('/software')}>
                  去关联上位机版本
                </button>
                <button type="button" className="link-button" onClick={() => navigate(`/projects/${project.id}`)}>
                  补充项目文档
                </button>
              </div>
            </div>
          )}

          {/* 项目信息降级为一条次要信息行，不再与产出物抢层级；空值不占位 */}
          <p className="req-stage-facts">
            {project.startDate && <span>立项 {dayText(project.startDate)}</span>}
            {project.endDate && <span>预计完成 {dayText(project.endDate)}</span>}
            <span>负责人 {project.owner}</span>
            <span>
              完成度 {project.progress}%（{project.taskStats.done}/{project.taskStats.total} 项任务）
            </span>
            {project.completedAt && <span>发布 {dayText(project.completedAt)}</span>}
          </p>
        </div>
      )}
    </>
  );
}
