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

const scoreNoteClass =
  'mb-[14px] flex items-start gap-2 rounded-[9px] border-y border-r border-[var(--warning-100)] bg-[var(--warning-50)] px-[13px] py-[10px] text-[11px] leading-[1.7] text-[color:var(--warning-700)] [border-left-color:var(--warning-500)] [border-left-width:3px]';
const grid2Class =
  'mb-[14px] grid grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-[14px] max-[1181px]:grid-cols-[minmax(0,1fr)]';
const cardHeadClass = 'flex items-start justify-between gap-3 px-[20px] pt-[18px]';
const cardTitleClass = 'text-[13px] font-[650] tracking-[-0.01em] text-[color:var(--ink-900)]';
const cardDescClass = 'mt-1 text-[10.5px] leading-[1.6] text-[color:var(--ink-500)]';
const cardBodyClass = 'px-[20px] pb-[20px] pt-4';
const chartClass = 'h-[238px] w-full';
const kpiStripClass =
  'grid grid-cols-6 gap-px overflow-hidden rounded-[11px] border border-[var(--line)] bg-[var(--line)] max-[1181px]:grid-cols-3 max-[761px]:grid-cols-2';
const kpiClass = 'bg-[var(--surface)] px-[13px] py-3';
const kpiLabelClass = 'block text-[9.5px] text-[color:var(--ink-500)]';
const kpiValueClass =
  'mt-[3px] block text-[16px] font-[650] tracking-[-0.03em] text-[color:var(--ink-950)] [font-family:var(--font-display)]';
const kpiNoteClass = 'mt-[2px] block text-[9px] not-italic text-[color:var(--ink-400)]';
const stackClass = 'flex flex-col gap-[14px]';
const emptyLineClass = 'px-1 py-[18px] text-center text-[11px] text-[color:var(--ink-400)]';
const subBlockClass =
  'border-t border-dashed border-[var(--line)] bg-[var(--surface-soft)] px-[18px] pb-[14px] pt-[10px]';
const subTitleClass = 'mb-2 text-[10.5px] font-[650] tracking-[0.02em] text-[color:var(--ink-600)]';
const subRowClass = 'flex flex-wrap items-center gap-2 py-[5px] text-[11px] text-[color:var(--ink-700)]';
const subGrowClass = 'min-w-[160px] flex-1';
const rowTopClass = 'flex flex-wrap items-center gap-2';
const rowTopStrongClass = 'text-[12.5px] font-[650] text-[color:var(--ink-900)]';
const alertMetaClass = 'mt-[7px] flex flex-wrap gap-3 text-[10px] text-[color:var(--ink-500)]';
const itemMetaClass = 'mt-1 flex flex-wrap gap-[10px] text-[10px] text-[color:var(--ink-500)]';
const tagClass = 'rounded-[5px] px-[7px] py-[2px] text-[9.5px] font-semibold';
const tagNeutralClass = 'bg-[var(--surface-muted)] text-[color:var(--ink-600)]';
const hintClass = 'text-[10px] leading-[1.6] text-[color:var(--ink-400)]';
const levelPillClass =
  "inline-flex items-center gap-[5px] rounded-[999px] px-[8px] py-[2px] text-[9.5px] font-[650] before:block before:h-[6px] before:w-[6px] before:rounded-full before:bg-current before:content-['']";
const levelRedClass = 'bg-[var(--danger-50)] text-[color:var(--danger-700)]';
const levelYellowClass = 'bg-[var(--warning-50)] text-[color:var(--warning-700)]';
const dangerValueClass = 'text-[color:var(--danger-700)]!';
const warningValueClass = 'text-[color:var(--warning-700)]!';
const successValueClass = 'text-[color:var(--accent-600)]!';

function levelClass(alert: Alert) {
  return alert.level === 'red'
    ? `${levelPillClass} ${levelRedClass}`
    : `${levelPillClass} ${levelYellowClass}`;
}

function scoreTone(value: number | null) {
  if (value === null) return '';
  if (value < 0.8) return dangerValueClass;
  if (value < 0.9) return warningValueClass;
  return successValueClass;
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
        <div className="metric is-static">
          <span className="metric-icon icon-info">
            <Gauge size={17} />
          </span>
          <div>
            <span>SPI 进度绩效</span>
            <strong className={scoreTone(earned.spi)}>{earned.spi ?? '—'}</strong>
            <span className="metric-note">EV {earned.ev}h / PV {earned.pv}h</span>
          </div>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-warning">
            <TrendingDown size={17} />
          </span>
          <div>
            <span>CPI 成本绩效</span>
            <strong className={scoreTone(earned.cpi)}>{earned.cpi ?? '—'}</strong>
            <span className="metric-note">EV {earned.ev}h / AC {earned.ac}h</span>
          </div>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-neutral">
            <CircleAlert size={17} />
          </span>
          <div>
            <span>EAC 完工估算</span>
            <strong className={earned.eac > earned.bac ? warningValueClass : ''}>
              {earned.eac}
              <span className="metric-unit">h</span>
            </strong>
            <span className="metric-note">VAC {earned.vac}h</span>
          </div>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-success">
            <CalendarClock size={17} />
          </span>
          <div>
            <span>预计完工</span>
            <strong className={earned.forecastDelayWorkdays > 0 ? dangerValueClass : ''}>
              {formatDate(earned.forecastFinishDate)}
            </strong>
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
        <div className={scoreNoteClass}>
          <span>
            <strong className="font-[650]">PV 尚未达到评分门槛。</strong>当前 PV {earned.pv}h 仅占 BAC 的{' '}
            {Math.round(earned.pvRatio * 1000) / 10}%，低于阈值 10%，SPI / CPI 只展示、不参与评分与预警。
          </span>
        </div>
      )}

      <div className={grid2Class}>
        <div className="panel">
          <div className={cardHeadClass}>
            <div>
              <h2 className={cardTitleClass}>PV / EV / AC 曲线</h2>
              <p className={cardDescClass}>PV 按基线计划日期折算；EV / AC 取任务日快照，未产生快照的日期留空。</p>
            </div>
          </div>
          <div className={cardBodyClass}>
            <EChart className={chartClass} option={evmOption} />
            <div className={kpiStripClass}>
              <div className={kpiClass}>
                <span className={kpiLabelClass}>BAC 总预算</span>
                <strong className={kpiValueClass}>{earned.bac}h</strong>
                <em className={kpiNoteClass}>基线 {earned.baseline.bacHours ?? '—'}h</em>
              </div>
              <div className={kpiClass}>
                <span className={kpiLabelClass}>PV 计划价值</span>
                <strong className={kpiValueClass}>{earned.pv}h</strong>
                <em className={kpiNoteClass}>占 BAC {Math.round(earned.pvRatio * 1000) / 10}%</em>
              </div>
              <div className={kpiClass}>
                <span className={kpiLabelClass}>EV 挣值</span>
                <strong className={kpiValueClass}>{earned.ev}h</strong>
                <em className={kpiNoteClass}>完成 {Math.round(earned.percentComplete * 1000) / 10}%</em>
              </div>
              <div className={kpiClass}>
                <span className={kpiLabelClass}>AC 实际成本</span>
                <strong className={kpiValueClass}>{earned.ac}h</strong>
                <em className={kpiNoteClass}>已投入工时</em>
              </div>
              <div className={kpiClass}>
                <span className={kpiLabelClass}>ETC 剩余</span>
                <strong className={kpiValueClass}>{earned.etc}h</strong>
                <em className={kpiNoteClass}>关键路径 {earned.criticalRemainingHours}h</em>
              </div>
              <div className={kpiClass}>
                <span className={kpiLabelClass}>VAC 偏差</span>
                <strong className={`${kpiValueClass} ${earned.vac < 0 ? dangerValueClass : ''}`}>{earned.vac}h</strong>
                <em className={kpiNoteClass}>BAC − EAC</em>
              </div>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className={cardHeadClass}>
            <div>
              <h2 className={cardTitleClass}>剩余工时燃尽</h2>
              <p className={cardDescClass}>实际剩余取快照；计划剩余为 BAC 减当日 PV 的线性折算。</p>
            </div>
          </div>
          <div className={cardBodyClass}>
            <EChart className={chartClass} option={burndownOption} />
            <div className={kpiStripClass}>
              <div className={kpiClass}>
                <span className={kpiLabelClass}>剩余工时</span>
                <strong className={kpiValueClass}>{metrics.remaining}h</strong>
                <em className={kpiNoteClass}>叶子任务 {metrics.total} 个</em>
              </div>
              <div className={kpiClass}>
                <span className={kpiLabelClass}>已确认进度</span>
                <strong className={kpiValueClass}>{Math.round(metrics.confirmedProgress * 10) / 10}%</strong>
                <em className={kpiNoteClass}>自报 {Math.round(metrics.selfProgress * 10) / 10}%</em>
              </div>
              <div className={kpiClass}>
                <span className={kpiLabelClass}>逾期任务</span>
                <strong className={`${kpiValueClass} ${statusStats.overdue ? dangerValueClass : ''}`}>
                  {statusStats.overdue}
                </strong>
                <em className={kpiNoteClass}>阻塞 {statusStats.blocked}</em>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className={grid2Class}>
        <div className="panel">
          <div className={cardHeadClass}>
            <div>
              <h2 className={cardTitleClass}>待处理</h2>
              <p className={cardDescClass}>本项目未关闭的预警与待验收任务，处理入口直接跳转到对应页面。</p>
            </div>
            <Link className="btn btn-ghost btn-sm" to={`/alerts?projectId=${project.id}`}>
              全部预警
            </Link>
          </div>
          <div className={cardBodyClass}>
            {openAlerts.length === 0 && pendingAcceptances.length === 0 ? (
              <EmptyState compact title="没有待处理事项" description="预警与验收队列均为空。" tone="accent" />
            ) : (
              <div className={stackClass}>
                {openAlerts.slice(0, 6).map((alert) => (
                  <div key={alert.id}>
                    <div className={rowTopClass}>
                      <span className={levelClass(alert)}>{alert.level === 'red' ? '红' : '黄'}</span>
                      <strong className={rowTopStrongClass}>{alert.title}</strong>
                      <Badge tone={alert.statusMeta.tone}>{alert.ruleLabel}</Badge>
                    </div>
                    <div className={alertMetaClass}>
                      <span>{alert.detail}</span>
                      <span>已持续 {alert.waitingWorkdays} 个工作日</span>
                    </div>
                  </div>
                ))}
                {pendingAcceptances.length > 0 && (
                  <div className={subBlockClass}>
                    <h4 className={subTitleClass}>待验收任务（{pendingAcceptances.length}）</h4>
                    {pendingAcceptances.slice(0, 6).map((row) => (
                      <div className={subRowClass} key={row.id}>
                        <span className={subGrowClass}>
                          {row.taskTitle} · {row.assignee || '未分配'}
                        </span>
                        <span className={`${tagClass} ${tagNeutralClass}`}>等待 {row.daysWaiting} 天</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="panel">
          <div className={cardHeadClass}>
            <div>
              <h2 className={cardTitleClass}>团队今日</h2>
              <p className={cardDescClass}>按任务责任人聚合今日任务数与日报提交情况。</p>
            </div>
            <Users size={16} />
          </div>
          <div className={cardBodyClass}>
            {teamToday.length === 0 ? (
              <div className={emptyLineClass}>本项目还没有分配责任人的任务。</div>
            ) : (
              <div className={stackClass}>
                {teamToday.map((row) => (
                  <div key={row.name}>
                    <div className={rowTopClass}>
                      <strong className={rowTopStrongClass}>{row.name}</strong>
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
                    <div className={itemMetaClass}>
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
            <div className={hintClass} style={{ marginTop: 10 }}>
              数据截至 {formatDate(data.date)}，刷新后重新计算。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
