import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CalendarClock, CircleAlert, FileText, Gauge, RefreshCw, TrendingDown, Users } from 'lucide-react';
import EChart from '../components/EChart';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader, ProgressBar } from '../components/ui';
import { useApi } from '../hooks/useApi';
import { api } from '../lib/api';
import { useChartTokens } from '../lib/chartTokens';
import { formatDate, todayLabel } from '../lib/format';
import type { Alert } from '../lib/types';
import { HealthScoreCard } from '../components/HealthScoreCard';
import './stage2.css';
import './stage3.css';

function levelClass(alert: Alert) {
  return alert.level === 'red' ? 's2-level s2-level-red' : 's2-level s2-level-yellow';
}

function scoreTone(value: number | null) {
  if (value === null) return '';
  if (value < 0.8) return 'is-danger';
  if (value < 0.9) return 'is-warning';
  return 'is-success';
}

export default function ProjectCockpit() {
  const { id = '' } = useParams();
  const { data, loading, error, reload } = useApi(() => api.getProjectCockpit(id), [id]);
  const health = useApi(() => api.getProjectHealth(id), [id]);
  const tokens = useChartTokens();

  if (loading && !data) {
    return (
      <div className="page">
        <PageHeader eyebrow={todayLabel()} title="项目驾驶舱" description="正在汇总挣值与执行数据…" />
        <div className="panel">
          <LoadingBlock />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page">
        <PageHeader eyebrow={todayLabel()} title="项目驾驶舱" description="项目数据加载遇到问题。" />
        <ErrorBlock message={error || '暂无数据'} onRetry={reload} />
      </div>
    );
  }

  const { project, earned, series, metrics, statusStats, pendingAcceptances, alerts, teamToday } = data;
  const points = series.points;
  const labels = points.map((point) => point.date.slice(5));

  const evmOption = {
    animation: false,
    color: [tokens.info, tokens.accent, tokens.warning],
    grid: { left: 44, right: 16, top: 34, bottom: 26 },
    tooltip: {
      trigger: 'axis',
      appendToBody: true,
      backgroundColor: tokens.surface,
      borderColor: tokens.lineStrong,
      borderWidth: 1,
      textStyle: { color: tokens.ink700, fontSize: 11 },
      extraCssText: 'border-radius:8px;box-shadow:0 14px 34px rgba(20,42,31,0.12);'
    },
    legend: {
      top: 0,
      right: 0,
      icon: 'roundRect',
      itemWidth: 8,
      itemHeight: 8,
      textStyle: { color: tokens.ink, fontSize: 10 }
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: labels,
      axisLine: { lineStyle: { color: tokens.line } },
      axisTick: { show: false },
      axisLabel: { color: tokens.ink, fontSize: 9, interval: Math.max(0, Math.floor(labels.length / 8) - 1) }
    },
    yAxis: {
      type: 'value',
      name: '工时',
      nameTextStyle: { color: tokens.ink, fontSize: 9 },
      splitLine: { lineStyle: { color: tokens.line, type: 'dashed' } },
      axisLabel: { color: tokens.ink, fontSize: 9 }
    },
    series: [
      {
        name: 'PV 计划价值',
        type: 'line',
        smooth: false,
        symbol: 'none',
        data: points.map((point) => point.pv),
        lineStyle: { width: 2 }
      },
      {
        name: 'EV 挣值',
        type: 'line',
        smooth: false,
        symbol: 'none',
        connectNulls: true,
        data: points.map((point) => point.ev),
        lineStyle: { width: 2 }
      },
      {
        name: 'AC 实际成本',
        type: 'line',
        smooth: false,
        symbol: 'none',
        connectNulls: true,
        data: points.map((point) => point.ac),
        lineStyle: { width: 2 }
      }
    ]
  };

  const burndownOption = {
    animation: false,
    color: [tokens.danger, tokens.ink],
    grid: { left: 44, right: 16, top: 34, bottom: 26 },
    tooltip: {
      trigger: 'axis',
      appendToBody: true,
      backgroundColor: tokens.surface,
      borderColor: tokens.lineStrong,
      borderWidth: 1,
      textStyle: { color: tokens.ink700, fontSize: 11 },
      extraCssText: 'border-radius:8px;box-shadow:0 14px 34px rgba(20,42,31,0.12);'
    },
    legend: {
      top: 0,
      right: 0,
      icon: 'roundRect',
      itemWidth: 8,
      itemHeight: 8,
      textStyle: { color: tokens.ink, fontSize: 10 }
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: labels,
      axisLine: { lineStyle: { color: tokens.line } },
      axisTick: { show: false },
      axisLabel: { color: tokens.ink, fontSize: 9, interval: Math.max(0, Math.floor(labels.length / 8) - 1) }
    },
    yAxis: {
      type: 'value',
      name: '剩余工时',
      nameTextStyle: { color: tokens.ink, fontSize: 9 },
      splitLine: { lineStyle: { color: tokens.line, type: 'dashed' } },
      axisLabel: { color: tokens.ink, fontSize: 9 }
    },
    series: [
      {
        name: '实际剩余',
        type: 'line',
        smooth: false,
        symbol: 'none',
        connectNulls: true,
        areaStyle: { opacity: 0.08 },
        data: points.map((point) => point.remaining),
        lineStyle: { width: 2 }
      },
      {
        name: '计划剩余（BAC-PV）',
        type: 'line',
        smooth: false,
        symbol: 'none',
        data: points.map((point) => Math.max(0, Math.round((earned.bac - point.pv) * 100) / 100)),
        lineStyle: { width: 1.5, type: 'dashed' }
      }
    ]
  };

  const openAlerts = alerts.filter((alert) => alert.status === 'open');

  return (
    <div className="page">
      <PageHeader
        eyebrow={
          <>
            {todayLabel()} · {project.code}
          </>
        }
        title={`${project.name} · 驾驶舱`}
        description={`合同基线 ${earned.baseline.bacHours ?? '—'}h，负责人 ${project.owner}。指标与曲线按当日快照与基线计划实时计算。`}
        actions={
          <>
            <button className="btn btn-ghost" onClick={reload}>
              <RefreshCw size={15} />
              刷新
            </button>
            <Link className="btn btn-ghost" to={`/projects/${project.id}/retrospective`}>
              <FileText size={15} />
              结项复盘
            </Link>
            <Link className="btn btn-secondary" to={`/projects/${project.id}`}>
              <ArrowLeft size={15} />
              返回项目详情
            </Link>
          </>
        }
      />

      {health.data?.health && (
        <HealthScoreCard health={health.data.health} onSaved={(next) => health.setData({ health: next })} />
      )}

      <div className="metric-row">
        <div className={`metric is-static ${scoreTone(earned.spi)}`}>
          <span className="metric-icon icon-info">
            <Gauge size={17} />
          </span>
          <div>
            <span>SPI 进度绩效</span>
            <strong>{earned.spi ?? '—'}</strong>
            <span className="metric-note">EV {earned.ev}h / PV {earned.pv}h</span>
          </div>
        </div>
        <div className={`metric is-static ${scoreTone(earned.cpi)}`}>
          <span className="metric-icon icon-warning">
            <TrendingDown size={17} />
          </span>
          <div>
            <span>CPI 成本绩效</span>
            <strong>{earned.cpi ?? '—'}</strong>
            <span className="metric-note">EV {earned.ev}h / AC {earned.ac}h</span>
          </div>
        </div>
        <div className={`metric is-static ${earned.eac > earned.bac ? 'is-warning' : ''}`}>
          <span className="metric-icon icon-neutral">
            <CircleAlert size={17} />
          </span>
          <div>
            <span>EAC 完工估算</span>
            <strong>
              {earned.eac}
              <span className="metric-unit">h</span>
            </strong>
            <span className="metric-note">VAC {earned.vac}h</span>
          </div>
        </div>
        <div className={`metric is-static ${earned.forecastDelayWorkdays > 0 ? 'is-danger' : ''}`}>
          <span className="metric-icon icon-success">
            <CalendarClock size={17} />
          </span>
          <div>
            <span>预计完工</span>
            <strong>{formatDate(earned.forecastFinishDate)}</strong>
            <span className="metric-note">
              {earned.baseline.finishDate
                ? earned.forecastDelayWorkdays > 0
                  ? `较基线延后 ${earned.forecastDelayWorkdays} 个工作日`
                  : '不晚于基线'
                : '未锁定基线'}
            </span>
          </div>
        </div>
      </div>

      {!earned.scoreEnabled && (
        <div className="s2-score-note">
          <span>
            <strong>PV 尚未达到评分门槛。</strong>当前 PV {earned.pv}h 仅占 BAC 的{' '}
            {Math.round(earned.pvRatio * 1000) / 10}%，低于阈值 10%，SPI / CPI 只展示、不参与评分与预警。
          </span>
        </div>
      )}

      <div className="s2-grid-2">
        <div className="panel">
          <div className="s2-card-head">
            <div>
              <h2>PV / EV / AC 曲线</h2>
              <p>PV 按基线计划日期折算；EV / AC 取任务日快照，未产生快照的日期留空。</p>
            </div>
          </div>
          <div className="s2-card-body">
            <EChart className="s2-chart" option={evmOption} />
            <div className="s2-kpi-strip">
              <div className="s2-kpi">
                <span>BAC 总预算</span>
                <strong>{earned.bac}h</strong>
                <em>基线 {earned.baseline.bacHours ?? '—'}h</em>
              </div>
              <div className="s2-kpi">
                <span>PV 计划价值</span>
                <strong>{earned.pv}h</strong>
                <em>占 BAC {Math.round(earned.pvRatio * 1000) / 10}%</em>
              </div>
              <div className="s2-kpi">
                <span>EV 挣值</span>
                <strong>{earned.ev}h</strong>
                <em>完成 {Math.round(earned.percentComplete * 1000) / 10}%</em>
              </div>
              <div className="s2-kpi">
                <span>AC 实际成本</span>
                <strong>{earned.ac}h</strong>
                <em>已投入工时</em>
              </div>
              <div className="s2-kpi">
                <span>ETC 剩余</span>
                <strong>{earned.etc}h</strong>
                <em>关键路径 {earned.criticalRemainingHours}h</em>
              </div>
              <div className={`s2-kpi ${earned.vac < 0 ? 'is-danger' : ''}`}>
                <span>VAC 偏差</span>
                <strong>{earned.vac}h</strong>
                <em>BAC − EAC</em>
              </div>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="s2-card-head">
            <div>
              <h2>剩余工时燃尽</h2>
              <p>实际剩余取快照；计划剩余为 BAC 减当日 PV 的线性折算。</p>
            </div>
          </div>
          <div className="s2-card-body">
            <EChart className="s2-chart" option={burndownOption} />
            <div className="s2-kpi-strip">
              <div className="s2-kpi">
                <span>剩余工时</span>
                <strong>{metrics.remaining}h</strong>
                <em>叶子任务 {metrics.total} 个</em>
              </div>
              <div className="s2-kpi">
                <span>已确认进度</span>
                <strong>{Math.round(metrics.confirmedProgress * 10) / 10}%</strong>
                <em>自报 {Math.round(metrics.selfProgress * 10) / 10}%</em>
              </div>
              <div className={`s2-kpi ${statusStats.overdue ? 'is-danger' : ''}`}>
                <span>逾期任务</span>
                <strong>{statusStats.overdue}</strong>
                <em>阻塞 {statusStats.blocked}</em>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="s2-grid-2">
        <div className="panel">
          <div className="s2-card-head">
            <div>
              <h2>待处理</h2>
              <p>本项目未关闭的预警与待验收任务，处理入口直接跳转到对应页面。</p>
            </div>
            <Link className="btn btn-ghost btn-sm" to={`/alerts?projectId=${project.id}`}>
              全部预警
            </Link>
          </div>
          <div className="s2-card-body">
            {openAlerts.length === 0 && pendingAcceptances.length === 0 ? (
              <EmptyState compact title="没有待处理事项" description="预警与验收队列均为空。" tone="accent" />
            ) : (
              <div className="s2-stack">
                {openAlerts.slice(0, 6).map((alert) => (
                  <div key={alert.id}>
                    <div className="s2-row-top">
                      <span className={levelClass(alert)}>{alert.level === 'red' ? '红' : '黄'}</span>
                      <strong>{alert.title}</strong>
                      <Badge tone={alert.statusMeta.tone}>{alert.ruleLabel}</Badge>
                    </div>
                    <div className="s2-alert-meta">
                      <span>{alert.detail}</span>
                      <span>已持续 {alert.waitingWorkdays} 个工作日</span>
                    </div>
                  </div>
                ))}
                {pendingAcceptances.length > 0 && (
                  <div className="s2-sub-block">
                    <h4>待验收任务（{pendingAcceptances.length}）</h4>
                    {pendingAcceptances.slice(0, 6).map((row) => (
                      <div className="s2-sub-row" key={row.id}>
                        <span className="s2-grow">
                          {row.taskTitle} · {row.assignee || '未分配'}
                        </span>
                        <span className="s2-tag s2-tag-neutral">等待 {row.daysWaiting} 天</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="panel">
          <div className="s2-card-head">
            <div>
              <h2>团队今日</h2>
              <p>按任务责任人聚合今日任务数与日报提交情况。</p>
            </div>
            <Users size={16} />
          </div>
          <div className="s2-card-body">
            {teamToday.length === 0 ? (
              <div className="s2-empty-line">本项目还没有分配责任人的任务。</div>
            ) : (
              <div className="s2-stack">
                {teamToday.map((row) => (
                  <div key={row.name}>
                    <div className="s2-row-top">
                      <strong>{row.name}</strong>
                      {row.reportStatus ? (
                        <Badge tone={row.reportStatus === 'draft' ? 'warning' : 'success'}>
                          {row.reportStatus === 'draft' ? '日报草稿' : '日报已提交'}
                        </Badge>
                      ) : (
                        <Badge tone="danger" dot>
                          今日无日报
                        </Badge>
                      )}
                      {row.blockedCount > 0 && <Badge tone="danger">阻塞 {row.blockedCount}</Badge>}
                    </div>
                    <div className="s2-item-meta">
                      <span>任务 {row.taskCount} 个</span>
                      <span>剩余 {row.remainingHours}h</span>
                      <span>日报 {row.reportHours}h</span>
                    </div>
                    <ProgressBar
                      value={row.taskCount ? Math.round(((row.taskCount - row.blockedCount) / row.taskCount) * 100) : 0}
                      height={5}
                    />
                  </div>
                ))}
              </div>
            )}
            <div className="s2-hint" style={{ marginTop: 10 }}>
              数据截至 {formatDate(data.date)}，刷新后重新计算。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
