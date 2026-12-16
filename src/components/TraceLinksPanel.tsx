import { Badge, ErrorBlock, LoadingBlock } from './ui';
import DetailKicker from './DetailKicker';
import EntityLink from './EntityLink';
import TraceBreadcrumb from './TraceBreadcrumb';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import type { EntityType } from '../lib/types';
import './trace-links.css';

/**
 * 详情页「链路关系」栏（契约 traceability §6.3）：
 * 需求 / 项目 / 问题 / 版本四类详情共用；数据来自 GET /api/entities/:type/:id/links，
 * 相邻实体已由服务端按权限裁剪，前端只渲染返回结果。
 */

const TYPE_LABELS: Record<EntityType, string> = {
  requirement: '需求',
  project: '项目',
  issue: '问题',
  version: '版本',
  task: '任务',
  milestone: '里程碑',
  software: '软件',
  approval: '审批'
};

const GROUP_ORDER: EntityType[] = [
  'requirement',
  'project',
  'issue',
  'version',
  'milestone',
  'task',
  'software',
  'approval'
];

export interface TraceLinksPanelProps {
  type: EntityType;
  id: number | string;
  title?: string;
  /** 只展示指定类型，例如 project,issue,version */
  types?: string;
  className?: string;
}

export default function TraceLinksPanel({ type, id, title = '链路关系', types, className = '' }: TraceLinksPanelProps) {
  const { data, loading, error, reload } = useApi(
    () => api.getEntityLinks(type, id, types ? { types, size: 100 } : { size: 100 }),
    [type, String(id), types]
  );

  const groups = data
    ? GROUP_ORDER.map((groupType) => ({
        type: groupType,
        items: data.links.filter((item) => item.type === groupType)
      })).filter((group) => group.items.length > 0)
    : [];

  return (
    <section className={`panel trace-panel ${className}`.trim()}>
      <div className="panel-header detail-section-head">
        <div>
          <DetailKicker text="TRACE LINKS" />
          <h2 className="panel-title">{title}</h2>
          <p>需求 → 项目 → 问题 → 版本，上下游实体可逐跳下钻</p>
        </div>
        {data && <Badge tone="neutral">{data.total} 条关联</Badge>}
      </div>

      {loading && !data && <LoadingBlock label="正在加载链路关系…" />}
      {!loading && error && <ErrorBlock message={error} onRetry={reload} />}

      {data && (
        <div className="trace-panel-body">
          <TraceBreadcrumb root={data.root} links={data.links} />
          {data.total === 0 ? (
            <div className="trace-empty">
              <strong>尚未建立链路关系</strong>
              <p>在需求、项目、问题或版本详情中关联实体后，这里会展示可回溯的上下游路径。</p>
            </div>
          ) : (
            <div className="trace-groups">
              {groups.map((group) => (
                <div className="trace-group" key={group.type}>
                  <span className="trace-group-label">
                    {TYPE_LABELS[group.type]}
                    <em>{group.items.length}</em>
                  </span>
                  <div className="trace-group-list">
                    {group.items.map((item) => (
                      <EntityLink
                        key={`${item.type}-${item.id}-${item.relation}`}
                        type={item.type}
                        id={item.id}
                        code={item.code}
                        title={item.title}
                        status={item.status}
                        href={item.href}
                        variant="block"
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
          {data.truncated && (
            <p className="trace-truncated">
              关联较多，当前只展示前 {data.links.length} 条；可在对应实体详情继续下钻。
            </p>
          )}
        </div>
      )}
    </section>
  );
}
