import { useNavigate } from 'react-router-dom';
import { Download, ExternalLink, FileText, FolderKanban, Package } from 'lucide-react';
import { formatDate } from '../lib/format';
import { roleOf } from '../lib/constants';
import { projectDocUrl, requirementDocUrl } from '../lib/api';
import type { ProjectDocument, Requirement, RequirementStage } from '../lib/types';
import { Avatar, Badge, ProgressBar } from './ui';

/** 事实项网格：宽档单行等宽分栏（三项 1fr + 完成度 2fr），760 及以下折成 2×2。
 *  需求详情与 Issue 详情复用同一套事实项，导出后三处共用，避免样式漂移。 */
export const STAGE_GRID =
  'grid grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,2fr)] gap-x-[14px] gap-y-[11px] max-[761px]:grid-cols-[repeat(2,minmax(0,1fr))]';
export const STAGE_LABEL = 'block text-[length:var(--text-meta)] tracking-[0.02em] text-[var(--ink-400)]';
export const STAGE_FACT = 'flex min-h-[19px] items-center text-[length:var(--text-meta)] font-medium text-[var(--ink-800)]';
export const STAGE_OWNER = 'inline-flex min-h-[19px] items-center gap-1.5 text-[length:var(--text-meta)] font-medium text-[var(--ink-800)]';
export const STAGE_ROLE = 'text-[length:var(--text-meta)] not-italic text-[var(--ink-400)]';
export const STAGE_IDLE = 'flex items-start gap-[7px] text-[length:var(--text-meta)] leading-[1.7] text-[var(--ink-600)]';
export const STAGE_IDLE_ICON = 'mt-[3px] shrink-0 text-[var(--ink-400)]';
export const STAGE_CELL = 'flex min-w-0 flex-col gap-1';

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
      <p className={STAGE_IDLE}>
        <FolderKanban size={13} className={STAGE_IDLE_ICON} />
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
        <div className={`${STAGE_GRID} mt-0`}>
          <div className={STAGE_CELL}>
            <span className={STAGE_LABEL}>立项时间</span>
            <strong className={STAGE_FACT}>{dayText(project.startDate)}</strong>
          </div>
          <div className={STAGE_CELL}>
            <span className={STAGE_LABEL}>预计完成</span>
            <strong className={STAGE_FACT}>{dayText(project.endDate)}</strong>
          </div>
          <div className={STAGE_CELL}>
            <span className={STAGE_LABEL}>项目负责人</span>
            <strong className={STAGE_OWNER}>
              <Avatar name={project.owner} size={19} />
              {project.owner}
              <i className={STAGE_ROLE}>{roleOf(project.owner)}</i>
            </strong>
          </div>
          <div className={STAGE_CELL}>
            <span className={STAGE_LABEL}>
              项目完成度{' '}
              <b className="[font-family:var(--font-display)] font-semibold text-[var(--accent-700)]">
                {project.progress}%
              </b>
            </span>
            <span className="flex min-h-[19px] items-center gap-2">
              <ProgressBar value={project.progress} height={6} className="min-w-0 flex-[1_1_auto]" />
              <em className="shrink-0 whitespace-nowrap text-[length:var(--text-meta)] not-italic text-[var(--ink-400)]">
                {project.taskStats.done} / {project.taskStats.total} 项
              </em>
            </span>
          </div>
        </div>
      )}

      {step === 'delivery' && !delivered && (
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[length:var(--text-meta)] font-semibold text-[var(--ink-700)]">交付产出物</span>
            <em className="text-[length:var(--text-meta)] not-italic text-[var(--ink-400)]">{artifactCount} 项</em>
          </div>

          {artifactCount ? (
            <div className="mt-[9px] flex flex-col gap-[7px]">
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
            <div className="mt-[9px] rounded-[9px] border border-dashed border-[var(--line-strong)] bg-[var(--surface-soft)] p-3">
              <p className="text-[length:var(--text-meta)] leading-[1.6] text-[var(--ink-600)]">尚未关联上位机版本或文档</p>
              <div className="mt-1.5 flex flex-wrap gap-3">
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
          <p className="mt-2.5 flex flex-wrap gap-x-3 gap-y-[3px] text-[length:var(--text-meta)] leading-[1.6] text-[var(--ink-400)]">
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
