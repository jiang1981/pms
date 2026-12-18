import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BarChart3, Plus, RefreshCw, Rocket, Search, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { formatDateTime } from '../lib/format';
import {
  approvalStatusLabel,
  channelLabel,
  CHANNEL_OPTIONS,
  friendlyError,
  PLATFORM_OPTIONS,
  percent,
  releaseStatus,
  strategyLabel
} from '../lib/upgrade';
import type { CoveragePayload, UpgradeRelease } from '../lib/upgrade-types';
import { PageHeader, EmptyState, ErrorBlock, LoadingBlock } from '../components/ui';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Select } from '../components/ui/select';
import { Input } from '../components/ui/input';
import ReleaseFormDrawer from '../components/upgrade/ReleaseFormDrawer';

const STATUS_TABS = [
  { value: 'all', label: '全部' },
  { value: 'draft', label: '草稿' },
  { value: 'pending_approval', label: '待审批' },
  { value: 'approved', label: '已批准' },
  { value: 'deploying', label: '灰度中' },
  { value: 'paused', label: '已暂停' },
  { value: 'completed', label: '已完成' },
  { value: 'rolled_back', label: '已回滚' }
];

export default function UpgradeReleases() {
  const { can, features } = useSession();
  const navigate = useNavigate();
  const [status, setStatus] = useState('all');
  const [channel, setChannel] = useState('all');
  const [platform, setPlatform] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [coverage, setCoverage] = useState<Record<number, CoveragePayload>>({});

  const enabled = features?.upgradeRelease !== false;
  const { data, loading, error, reload } = useApi(
    () =>
      enabled
        ? api.getUpgradeReleases({
            status,
            channel,
            platform: platform || undefined,
            q: q.trim() || undefined,
            page,
            size: 20
          })
        : Promise.resolve(null),
    [enabled, status, channel, platform, q, page]
  );

  useEffect(() => {
    setPage(1);
  }, [status, channel, platform, q]);

  const releases = useMemo(() => data?.releases || [], [data]);
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.size)) : 1;

  useEffect(() => {
    if (!releases.length) return;
    let active = true;
    const targets = releases.filter((item) =>
      ['deploying', 'paused', 'completed', 'rolled_back'].includes(item.status)
    );
    Promise.allSettled(targets.map((item) => api.getReleaseCoverage(item.id).then((payload) => [item.id, payload] as const)))
      .then((results) => {
        if (!active) return;
        const next: Record<number, CoveragePayload> = {};
        for (const result of results) {
          if (result.status === 'fulfilled') next[result.value[0]] = result.value[1];
        }
        setCoverage(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [releases]);

  if (!enabled) {
    return (
      <div className="page up-page">
        <PageHeader title="升级发布" description="按版本创建发布单、走审批、灰度到现场设备。" />
        <div className="up-card up-disabled-page">
          <div>
            <ShieldCheck size={26} />
            <h2>升级发布未启用</h2>
            <p>管理员已通过 PMS_P5_RELEASE 关闭升级发布。已存在的发布单与设备不受影响。</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page up-page">
      <PageHeader
        title="升级发布"
        description="一个版本可以多次发布；发布必须审批通过后才能部署与放量。"
        actions={
          <>
            <Button variant="secondary" onClick={reload}>
              <RefreshCw size={15} />
              刷新
            </Button>
            {can('upgrade:release') && (
              <Button variant="primary" onClick={() => setFormOpen(true)}>
                <Plus size={15} />
                新建发布
              </Button>
            )}
          </>
        }
      />

      <div className="up-count-grid mb-[12px]">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            className="up-stat"
            aria-pressed={status === tab.value}
            onClick={() => setStatus(tab.value)}
          >
            <span>{tab.label}</span>
            <strong>{tab.value === 'all' ? data?.total ?? 0 : data?.counts?.[tab.value] ?? 0}</strong>
          </button>
        ))}
      </div>

      <div className="up-toolbar mb-[12px]">
        <div className="grow">
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-[10px] top-[12px] text-[var(--ink-400)]" />
            <Input
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="搜索发布编号或发布说明"
              className="pl-[30px]"
            />
          </div>
        </div>
        <Select
          value={channel}
          options={[{ value: 'all', label: '全部通道' }, ...CHANNEL_OPTIONS]}
          onChange={setChannel}
          className="w-[150px]"
          ariaLabel="通道筛选"
        />
        <Select
          value={platform}
          options={[{ value: '', label: '全部平台' }, ...PLATFORM_OPTIONS]}
          onChange={setPlatform}
          className="w-[160px]"
          ariaLabel="平台筛选"
        />
        <Select
          value={status}
          options={STATUS_TABS}
          onChange={setStatus}
          className="w-[140px]"
          ariaLabel="状态筛选"
        />
      </div>

      <div className="up-card">
        {loading && !data ? (
          <LoadingBlock label="正在加载发布单…" />
        ) : error ? (
          <ErrorBlock message={friendlyError(error)} onRetry={reload} />
        ) : !releases.length ? (
          <EmptyState
            title="还没有升级发布"
            description="先在软件版本的制品抽屉上传制品，再创建发布单并提交审批。"
            action={
              can('upgrade:release') ? (
                <Button variant="primary" onClick={() => setFormOpen(true)}>
                  <Plus size={15} />
                  新建发布
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <p className="up-scroll-hint">表格可左右滑动，操作列固定在右侧。</p>
            <div className="up-table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>发布 / 版本</th>
                    <th>软件</th>
                    <th>通道 / 平台</th>
                    <th>灰度</th>
                    <th>状态</th>
                    <th>审批</th>
                    <th>覆盖概览</th>
                    <th>创建</th>
                    <th className="up-actions-col" />
                  </tr>
                </thead>
                <tbody>
                  {releases.map((release: UpgradeRelease) => {
                    const meta = releaseStatus(release.status);
                    const cov = coverage[release.id];
                    return (
                      <tr key={release.id}>
                        <td>
                          <div className="up-title-cell">
                            <Link to={`/upgrade/releases/${release.id}`} className="text-[var(--accent-700)] no-underline hover:underline">
                              <strong>{release.code}</strong>
                            </Link>
                            <span>v{release.version} · {release.kind === 'rollback' ? '回滚发布' : '普通发布'}</span>
                          </div>
                        </td>
                        <td>
                          <div className="up-title-cell">
                            <strong>{release.softwareName}</strong>
                            <span className="up-code">{release.softwareCode}</span>
                          </div>
                        </td>
                        <td>
                          <div className="up-title-cell">
                            <span>{channelLabel(release.channel)}</span>
                            <span>{release.platform}</span>
                          </div>
                        </td>
                        <td>
                          <div className="up-title-cell">
                            <strong>{release.rolloutPercent}%</strong>
                            <span>{strategyLabel(release.strategy)} · 上限 {release.approvedMaxPercent}%</span>
                          </div>
                        </td>
                        <td>
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                        </td>
                        <td>
                          <div className="up-title-cell">
                            <span>{approvalStatusLabel(release.approvalStatus || String(release.approvalSnapshot?.status || ''))}</span>
                            <span>{release.approvalExpiresAt ? `有效至 ${release.approvalExpiresAt.slice(0, 10)}` : ''}</span>
                          </div>
                        </td>
                        <td>
                          {cov ? (
                            <div className="up-title-cell">
                              <strong>{percent(cov.summary.coverage)}</strong>
                              <span>
                                {cov.summary.succeeded}/{cov.summary.eligible} 已升级
                                {cov.summary.failed ? ` · ${cov.summary.failed} 失败` : ''}
                              </span>
                            </div>
                          ) : (
                            <span className="up-muted">{release.status === 'draft' ? '未部署' : '查看详情'}</span>
                          )}
                        </td>
                        <td>
                          <div className="up-title-cell">
                            <span>{release.createdBy || '—'}</span>
                            <span>{formatDateTime(release.createdAt)}</span>
                          </div>
                        </td>
                        <td className="up-actions-col">
                          <div className="up-row-actions">
                            <Button asChild variant="ghost" size="sm">
                              <Link to={`/upgrade/releases/${release.id}`}>详情</Link>
                            </Button>
                            <Button asChild variant="ghost" size="sm">
                              <Link to={`/upgrade/coverage?release=${release.id}`}>
                                <BarChart3 size={13} />
                                覆盖
                              </Link>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="up-pager">
              <span>
                共 {data?.total ?? 0} 个发布 · 第 {data?.page ?? 1}/{pageCount} 页
              </span>
              <div className="up-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                >
                  上一页
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page >= pageCount}
                  onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
                >
                  下一页
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      <p className="up-muted mt-[10px] inline-flex items-center gap-[6px]">
        <Rocket size={13} />
        灰度百分比只增不减，且不能超过审批时冻结的上限；暂停后仍可由发布经理恢复。
      </p>

      <ReleaseFormDrawer
        open={formOpen}
        onClose={() => setFormOpen(false)}
        onCreated={(id) => {
          setFormOpen(false);
          navigate(`/upgrade/releases/${id}`);
        }}
      />
    </div>
  );
}
