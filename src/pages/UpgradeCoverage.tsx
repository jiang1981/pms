import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BarChart3, Download, RefreshCw, ShieldAlert, WifiOff } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { formatDateTime } from '../lib/format';
import {
  channelLabel,
  deploymentStatus,
  friendlyError,
  percent,
  presenceStatus,
  releaseStatus
} from '../lib/upgrade';
import type { CoveragePayload } from '../lib/upgrade-types';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Select } from '../components/ui/select';
import { EmptyState, ErrorBlock, LoadingBlock, PageHeader } from '../components/ui';

export default function UpgradeCoverage() {
  const { features } = useSession();
  const enabled = features?.upgradeService !== false && features?.upgradeRelease !== false;
  const [searchParams, setSearchParams] = useSearchParams();
  const releasesApi = useApi(() => (enabled ? api.getUpgradeReleases({ size: 200 }) : Promise.resolve(null)), [enabled]);
  const [releaseId, setReleaseId] = useState(searchParams.get('release') || '');
  const coverageApi = useApi(
    () => (releaseId ? api.getReleaseCoverage(releaseId) : Promise.resolve(null)),
    [releaseId]
  );

  const releases = useMemo(() => releasesApi.data?.releases || [], [releasesApi.data]);

  useEffect(() => {
    if (releaseId || !releases.length) return;
    setReleaseId(String(releases[0].id));
  }, [releaseId, releases]);

  useEffect(() => {
    if (!releaseId) return;
    const next = new URLSearchParams(searchParams);
    next.set('release', releaseId);
    setSearchParams(next, { replace: true });
    // 只跟随发布选择同步 URL，避免覆盖其它查询参数
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [releaseId]);

  const coverage = coverageApi.data;
  const selected = releases.find((item) => String(item.id) === releaseId) || null;

  if (!enabled) {
    return (
      <div className="page up-page">
        <PageHeader title="覆盖看板" description="按发布查看设备升级覆盖与失败分布。" />
        <div className="up-card up-disabled-page">
          <div>
            <ShieldAlert size={26} />
            <h2>升级服务未启用</h2>
            <p>管理员已关闭升级服务或升级发布（PMS_P5_UPGRADE / PMS_P5_RELEASE），覆盖统计不可用。</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page up-page">
      <PageHeader
        title="覆盖看板"
        description="按发布查看已升级、待升级、失败与离线/stale；分母只保留在线且未 stale 的合格设备。"
        actions={
          <>
            <Button variant="secondary" onClick={() => coverageApi.reload()}>
              <RefreshCw size={15} />
              刷新
            </Button>
            {selected && (
              <Button asChild variant="primary">
                <Link to={`/upgrade/releases/${selected.id}`}>返回发布详情</Link>
              </Button>
            )}
          </>
        }
      />

      <div className="up-toolbar mb-[12px]">
        <span className="up-muted shrink-0">选择发布</span>
        <Select
          value={releaseId}
          options={releases.map((item) => ({
            value: String(item.id),
            label: `${item.code} · v${item.version} · ${releaseStatus(item.status).label}`
          }))}
          onChange={setReleaseId}
          placeholder={releasesApi.loading ? '加载中…' : releases.length ? '选择发布' : '还没有发布'}
          className="min-w-[260px] flex-1"
          ariaLabel="选择发布"
        />
        {selected && (
          <div className="up-chips">
            <Badge tone={releaseStatus(selected.status).tone}>{releaseStatus(selected.status).label}</Badge>
            <Badge tone="neutral">{selected.channel}</Badge>
            <Badge tone="neutral">{selected.platform}</Badge>
          </div>
        )}
      </div>

      {releasesApi.loading ? (
        <LoadingBlock label="正在加载发布…" />
      ) : releasesApi.error ? (
        <ErrorBlock message={friendlyError(releasesApi.error)} onRetry={releasesApi.reload} />
      ) : !releases.length ? (
        <div className="up-card">
          <EmptyState
            icon={BarChart3}
            title="还没有可统计的发布"
            description="创建发布、审批并部署后，这里会显示设备覆盖与失败分布。"
          />
        </div>
      ) : coverageApi.loading && !coverage ? (
        <div className="up-card">
          <LoadingBlock label="正在统计覆盖…" />
        </div>
      ) : coverageApi.error ? (
        <div className="up-card">
          <ErrorBlock message={friendlyError(coverageApi.error)} onRetry={coverageApi.reload} />
        </div>
      ) : coverage ? (
        <CoverageBody coverage={coverage} />
      ) : null}
    </div>
  );
}

function CoverageBody({ coverage }: { coverage: CoveragePayload }) {
  const { summary } = coverage;
  const todo = summary.pending + summary.offered;
  const inProgress = summary.downloading + summary.installing;
  const cards = [
    ['已升级', summary.succeeded, '成功完成安装'],
    ['待升级', todo, `待下载 ${summary.offered}`],
    ['下载中', inProgress, `安装中 ${summary.installing}`],
    ['失败', summary.failed, `失败率 ${percent(summary.failureRate)}`],
    ['离线', summary.offline, '不计入分母'],
    ['超期未上报', summary.stale, '超过 7 天未心跳']
  ] as const;

  return (
    <div className="up-stack">
      <div className="up-count-grid">
        {cards.map(([label, value, note]) => (
          <div className="up-stat" key={label} style={{ cursor: 'default' }}>
            <span>{label}</span>
            <strong>{value}</strong>
            <span className="up-muted">{note}</span>
          </div>
        ))}
      </div>

      <div className="up-detail-layout">
        <div className="up-stack">
          <section className="up-card">
            <div className="up-card-head">
              <h2>覆盖率与成功率</h2>
              <span className="sub">
                分母 {summary.eligible} 台 · 放量 {coverage.release.rolloutPercent}%
              </span>
            </div>
            <div className="up-card-body grid gap-[14px]">
              <div>
                <div className="up-section-title">
                  <span>覆盖率</span>
                  <span>{percent(summary.coverage)}</span>
                </div>
                <div className="up-meter">
                  <span style={{ width: `${Math.min(100, summary.coverage * 100)}%` }} />
                </div>
              </div>
              <div>
                <div className="up-section-title">
                  <span>成功率</span>
                  <span>{percent(summary.successRate)}</span>
                </div>
                <div className="up-meter" data-tone={summary.failureRate > 0.2 ? 'danger' : undefined}>
                  <span style={{ width: `${Math.min(100, summary.successRate * 100)}%` }} />
                </div>
              </div>
              <div className="up-coverage-grid">
                <div className="up-metric">
                  <span>已升级</span>
                  <strong>{summary.upgraded}</strong>
                  <i>覆盖分母内</i>
                </div>
                <div className="up-metric">
                  <span>待升级</span>
                  <strong>{todo}</strong>
                  <i>含待下载 {summary.offered}</i>
                </div>
                <div className="up-metric">
                  <span>下载/安装中</span>
                  <strong>{inProgress}</strong>
                  <i>进行中的设备</i>
                </div>
                <div className="up-metric">
                  <span>失败</span>
                  <strong>{summary.failed}</strong>
                  <i>失败率 {percent(summary.failureRate)}</i>
                </div>
              </div>
              <p className="up-muted">
                发布 {coverage.release.code} · v{coverage.release.version} · {channelLabel(coverage.release.channel)} /{' '}
                {coverage.release.platform}
              </p>
            </div>
          </section>

          <section className="up-card">
            <div className="up-card-head">
              <h2>设备明细</h2>
              <span className="sub">仅展示覆盖分母内设备</span>
            </div>
            {coverage.devices.length ? (
              <div className="up-table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>设备</th>
                      <th>状态</th>
                      <th>桶</th>
                      <th>尝试</th>
                      <th>错误</th>
                      <th>最近心跳</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coverage.devices.map((device) => {
                      const meta = deploymentStatus(device.status);
                      return (
                        <tr key={device.deviceId}>
                          <td>
                            <div className="up-title-cell">
                              <strong>{device.name || device.deviceKey}</strong>
                              <span className="up-code">{device.deviceKey}</span>
                            </div>
                          </td>
                          <td>
                            <div className="up-chips">
                              <Badge tone={meta.tone}>{meta.label}</Badge>
                              <Badge tone={device.presence === 'online' ? 'success' : 'warning'}>
                                {presenceStatus(device.presence).label}
                              </Badge>
                            </div>
                          </td>
                          <td>{device.bucket}</td>
                          <td>{device.attempt || '—'}</td>
                          <td className="up-code">{device.errorCode || '—'}</td>
                          <td>{device.lastSeenAt ? formatDateTime(device.lastSeenAt) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title="分母内没有设备" description="当前通道/平台没有在线且合格的设备，或还未开始放量。" />
            )}
          </section>
        </div>

        <aside className="up-stack">
          <section className="up-card">
            <div className="up-card-head">
              <h3>通道分布</h3>
            </div>
            <div className="up-card-body">
              <Dist rows={coverage.channels.map((item) => ({ label: channelLabel(item.channel), value: item.devices }))} />
            </div>
          </section>

          <section className="up-card">
            <div className="up-card-head">
              <h3>分桶分布</h3>
              <span className="sub">sha256(deviceKey:releaseId) % 100</span>
            </div>
            <div className="up-card-body">
              <Dist rows={coverage.buckets.map((item) => ({ label: item.range, value: item.devices }))} />
            </div>
          </section>

          <section className="up-card">
            <div className="up-card-head">
              <h3>失败分布</h3>
            </div>
            <div className="up-card-body">
              {coverage.failures.length ? (
                <div className="grid gap-[7px]">
                  {coverage.failures.map((failure) => (
                    <div className="up-gate-item" data-tone="danger" key={failure.errorCode}>
                      <ShieldAlert size={13} />
                      <span>
                        <b>{failure.errorCode}</b> · {failure.count} 台
                        {failure.lastMessage ? <><br />{failure.lastMessage}</> : null}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="up-muted inline-flex items-center gap-[5px]">
                  <WifiOff size={13} /> 暂无失败上报。
                </p>
              )}
            </div>
          </section>

          <section className="up-card">
            <div className="up-card-body up-muted">
              <p className="mt-0 inline-flex items-center gap-[5px]">
                <Download size={13} />
                设备下载使用 Range/ETag，失败可从断点续传；下载完成不等于成功，以 result/心跳为准。
              </p>
              <p className="mb-0">发布 {coverage.release.code} · 放量 {coverage.release.rolloutPercent}%</p>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Dist({ rows }: { rows: { label: string; value: number }[] }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  if (!rows.length) return <p className="up-muted">暂无数据。</p>;
  return (
    <div className="up-dist">
      {rows.map((row) => (
        <div className="up-dist-row" key={row.label}>
          <span>{row.label}</span>
          <div className="up-meter">
            <span style={{ width: `${(row.value / max) * 100}%` }} />
          </div>
          <em>{row.value}</em>
        </div>
      ))}
    </div>
  );
}
