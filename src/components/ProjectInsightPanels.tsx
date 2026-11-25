import { Users } from 'lucide-react';
import EChart from './EChart';
import { AbbrText, MetricTip } from './MetricTip';
import { Badge } from './ui';
import { useChartTokens } from '../lib/chartTokens';
import { formatDate } from '../lib/format';
import type { Alert, EarnedSeries, EarnedValue, ProjectCockpitTeamRow } from '../lib/types';

/* 本文件由原项目驾驶舱拆出：项目概览页签以驾驶舱为骨架，
   EVM、工时燃尽、预警、团队今日沿用驾驶舱的图表口径与读数。 */

const blockLabelClass =
  'status-metric-label block mb-2 text-[var(--ink-400)] text-[length:var(--text-meta)] font-semibold tracking-[0.06em]';
const blockHintClass = 'text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-400)]';
const scoreNoteClass =
  'mb-[12px] flex items-start gap-2 rounded-[9px] border-y border-r border-[var(--warning-100)] bg-[var(--warning-50)] px-[13px] py-[10px] text-[11px] leading-[1.7] text-[color:var(--warning-700)] [border-left-color:var(--warning-500)] [border-left-width:3px]';
const chartBoxClass = 'overflow-hidden rounded-[11px] border border-[var(--line)] bg-[var(--surface)]';
const cardHeadClass = 'flex items-start justify-between gap-3 px-[18px] pt-[15px]';
const statRailClass = 'flex flex-wrap items-start gap-x-[20px] gap-y-[6px] max-[761px]:gap-x-[16px]';
const statItemClass = 'flex min-w-0 flex-col';
const statLabelClass = 'text-[length:var(--text-meta)] leading-[1.5] text-[color:var(--ink-500)]';
const statValueClass =
  'text-[15px] font-[650] leading-[1.25] tracking-[-0.03em] text-[color:var(--ink-950)] [font-family:var(--font-display)]';
const statNoteClass = 'text-[length:var(--text-meta)] not-italic leading-[1.4] text-[color:var(--ink-400)]';
const cardTitleClass = 'text-[12.5px] font-[650] tracking-[-0.01em] text-[color:var(--ink-900)]';
const cardDescClass = 'mt-1 text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
const cardBodyClass = 'px-[18px] pb-[16px] pt-3';
const chartClass = 'h-[238px] w-full max-[761px]:h-[196px]';
/* 图例读数行：色块图标 + 名称 + 读数同排纵向居中，读数跟在对应色块右侧 */
const legendRowClass = 'mb-[5px] flex flex-wrap items-center justify-end gap-x-[16px] gap-y-[4px]';
const legendItemClass = 'inline-flex items-center gap-[5px] whitespace-nowrap';
const legendSwatchClass = 'h-[8px] w-[8px] shrink-0 rounded-[2px]';
const legendTextClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-600)]';
const legendValueClass =
  'text-[11px] font-[650] tabular-nums text-[color:var(--ink-900)] [font-family:var(--font-display)]';
const legendNoteClass = 'text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)]';
const kpiStrip3Class =
  'grid grid-cols-3 gap-px overflow-hidden rounded-[11px] border border-[var(--line)] bg-[var(--line)] max-[481px]:grid-cols-1';
const kpiClass = 'bg-[var(--surface)] px-[13px] py-3';
const kpiLabelClass = 'block text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const kpiValueClass =
  'mt-[3px] block text-[16px] font-[650] tracking-[-0.03em] text-[color:var(--ink-950)] [font-family:var(--font-display)]';
const kpiNoteClass = 'mt-[2px] block text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)]';
const dangerValueClass = 'text-[color:var(--danger-700)]!';
const warningValueClass = 'text-[color:var(--warning-700)]!';
const successValueClass = 'text-[color:var(--accent-600)]!';
const rowTopClass = 'flex flex-wrap items-center gap-2';
const rowTopStrongClass = 'text-[12px] font-[650] text-[color:var(--ink-900)]';
const alertMetaClass = 'mt-[6px] flex flex-wrap gap-3 text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const levelPillClass =
  "inline-flex items-center gap-[5px] rounded-[999px] px-[8px] py-[2px] text-[length:var(--text-meta)] font-[650] before:block before:h-[6px] before:w-[6px] before:rounded-full before:bg-current before:content-['']";
const levelRedClass = 'bg-[var(--danger-50)] text-[color:var(--danger-700)]';
const levelYellowClass = 'bg-[var(--warning-50)] text-[color:var(--warning-700)]';
const teamRowClass = 'flex flex-col gap-[2px] py-[7px] border-b border-[var(--line)] last:border-b-0';
const teamMetaClass = 'flex flex-wrap gap-[10px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]';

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

function axisOption(tokens: ReturnType<typeof useChartTokens>, labels: string[], yName: string) {
  return {
    grid: { left: 44, right: 16, top: 30, bottom: 26 },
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
      textStyle: { color: tokens.ink, fontSize: 11 }
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: labels,
      axisLine: { lineStyle: { color: tokens.line } },
      axisTick: { show: false },
      axisLabel: { color: tokens.ink, fontSize: 11, interval: Math.max(0, Math.floor(labels.length / 8) - 1) }
    },
    yAxis: {
      type: 'value',
      name: yName,
      nameTextStyle: { color: tokens.ink, fontSize: 11 },
      splitLine: { lineStyle: { color: tokens.line, type: 'dashed' } },
      axisLabel: { color: tokens.ink, fontSize: 11 }
    }
  };
}

/** EVM 挣值：SPI/CPI/EAC/VAC/预计完工 + PV/EV/AC 曲线（读数并入图例） */
export function ProjectEvmBlock({ earned, series }: { earned: EarnedValue; series: EarnedSeries }) {
  const tokens = useChartTokens();
  const points = series.points;
  const labels = points.map((point) => point.date.slice(5));
  const option: Record<string, unknown> = {
    animation: false,
    color: [tokens.info, tokens.accent, tokens.warning],
    ...axisOption(tokens, labels, '工时'),
    // 图例改由 HTML 渲染，读数跟在对应色块右侧；画布内不再为图例留占位
    legend: { show: false },
    grid: { left: 44, right: 16, top: 20, bottom: 26 },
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

  return (
    <div className="status-metric-block col-span-full min-w-0">
      <div className={chartBoxClass}>
        {/* 区块标签、SPI/CPI/EAC/预计完工 与图卡标题原本分三处重复，合并为一行信息带 */}
        <div className="flex flex-wrap items-start justify-between gap-x-[20px] gap-y-[10px] px-[18px] pt-[14px]">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-[10px] gap-y-1">
            <h3 className={cardTitleClass}>EVM 挣值 · PV / EV / AC 曲线</h3>
            <p className="m-0 text-[length:var(--text-meta)] leading-[1.5] text-[color:var(--ink-400)]">
              按基线计划日期折算 PV；EV / AC 取任务日快照，未产生快照的日期留空。
            </p>
          </div>
          <div className={statRailClass} aria-label="EVM 关键指标">
            <div className={statItemClass}>
              <span className={statLabelClass}>
                <MetricTip term="SPI">SPI</MetricTip> 进度绩效
              </span>
              <strong className={`${statValueClass} ${scoreTone(earned.spi)}`}>{earned.spi ?? '—'}</strong>
            </div>
            <div className={statItemClass}>
              <span className={statLabelClass}>
                <MetricTip term="CPI">CPI</MetricTip> 成本绩效
              </span>
              <strong className={`${statValueClass} ${scoreTone(earned.cpi)}`}>{earned.cpi ?? '—'}</strong>
            </div>
            <div className={statItemClass}>
              <span className={statLabelClass}>
                <MetricTip term="EAC">EAC</MetricTip> 预计总成本
              </span>
              <strong className={`${statValueClass} ${earned.eac > earned.bac ? warningValueClass : ''}`}>
                {earned.eac}
                <span className="ml-px text-[length:var(--text-meta)] font-[500]">h</span>
              </strong>
            </div>
            <div className={statItemClass}>
              <span className={statLabelClass}>
                <MetricTip term="VAC">VAC</MetricTip> 偏差
              </span>
              <strong className={`${statValueClass} ${earned.vac < 0 ? dangerValueClass : ''}`}>
                {earned.vac}
                <span className="ml-px text-[length:var(--text-meta)] font-[500]">h</span>
              </strong>
              <span className={statNoteClass}>
                <AbbrText text="BAC − EAC" />
              </span>
            </div>
            <div className={statItemClass}>
              <span className={statLabelClass}>预计完工</span>
              <strong
                className={`${statValueClass} ${earned.forecastDelayWorkdays > 0 ? dangerValueClass : ''}`}
              >
                {formatDate(earned.forecastFinishDate, true)}
              </strong>
              <span className={statNoteClass}>
                {earned.forecastDelayWorkdays > 0
                  ? `较基线晚 ${earned.forecastDelayWorkdays} 个工作日`
                  : '按当前绩效可如期完成'}
              </span>
            </div>
          </div>
        </div>
        <div className={cardBodyClass}>
          {!earned.scoreEnabled ? (
            <div className={scoreNoteClass}>
              <strong className="font-[650]">
                <MetricTip term="PV">PV</MetricTip> 尚未达到评分门槛。
              </strong>
              <span>
                <AbbrText
                  text={`当前 PV ${earned.pv}h 仅占 BAC 的 ${Math.round(earned.pvRatio * 1000) / 10}%，SPI / CPI 仅供参考。`}
                />
              </span>
            </div>
          ) : null}
          {/* 读数并入图例：PV/EV 数值跟在色块右侧；VAC 已并入顶部指标栏；AC 与执行统计同值，只留图例不重复读数 */}
          <div className={legendRowClass}>
            <span className={legendItemClass}>
              <i aria-hidden="true" className={legendSwatchClass} style={{ backgroundColor: tokens.info }} />
              <span className={legendTextClass}>
                <MetricTip term="PV">PV</MetricTip> 计划价值
              </span>
              <strong className={legendValueClass}>{earned.pv}h</strong>
              <em className={legendNoteClass}>
                <AbbrText text={`占 BAC ${Math.round(earned.pvRatio * 1000) / 10}%`} />
              </em>
            </span>
            <span className={legendItemClass}>
              <i aria-hidden="true" className={legendSwatchClass} style={{ backgroundColor: tokens.accent }} />
              <span className={legendTextClass}>
                <MetricTip term="EV">EV</MetricTip> 挣值
              </span>
              <strong className={legendValueClass}>{earned.ev}h</strong>
              <em className={legendNoteClass}>完成 {Math.round(earned.percentComplete * 1000) / 10}%</em>
            </span>
            <span className={legendItemClass}>
              <i aria-hidden="true" className={legendSwatchClass} style={{ backgroundColor: tokens.warning }} />
              <span className={legendTextClass}>
                <MetricTip term="AC">AC</MetricTip> 实际成本
              </span>
            </span>
          </div>
          <EChart
            className={chartClass}
            option={option}
            ariaLabel={`挣值对比：计划价值 PV ${earned.pv} 工时，挣值 EV ${earned.ev} 工时，实际成本 AC ${earned.ac} 工时，完成 ${Math.round(earned.percentComplete * 1000) / 10}%`}
          />
        </div>
      </div>
    </div>
  );
}

/** 燃尽图：剩余工时实际 / 计划曲线 + 三项读数 */
export function ProjectWorkBurndownBlock({
  earned,
  series,
  metrics,
  statusStats
}: {
  earned: EarnedValue;
  series: EarnedSeries;
  metrics: { remaining: number; total: number; selfProgress: number; confirmedProgress: number };
  statusStats: { overdue: number; blocked: number };
}) {
  const tokens = useChartTokens();
  const points = series.points;
  const labels = points.map((point) => point.date.slice(5));
  const option: Record<string, unknown> = {
    animation: false,
    color: [tokens.danger, tokens.ink],
    ...axisOption(tokens, labels, '剩余工时'),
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

  return (
    <div className="status-metric-block col-span-full min-w-0">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className={`${blockLabelClass} mb-0!`}>燃尽图</span>
        <span className={blockHintClass}>实际剩余取快照；计划剩余为 BAC 减当日 PV 的线性折算</span>
      </div>
      <div className={chartBoxClass}>
        <div className={cardHeadClass}>
          <div>
            <h3 className={cardTitleClass}>剩余工时燃尽</h3>
            <p className={cardDescClass}>与驾驶舱同一口径，按任务日快照计算剩余工时。</p>
          </div>
        </div>
        <div className={cardBodyClass}>
          <EChart
            className={chartClass}
            option={option}
            ariaLabel={`剩余工时燃尽图：当前实际剩余 ${Math.round(metrics.remaining * 10) / 10} 小时，计划按 BAC ${earned.bac} 小时线性下降；已确认进度 ${Math.round(metrics.confirmedProgress * 10) / 10}%，${metrics.total} 个叶子任务中逾期 ${statusStats.overdue} 个、阻塞 ${statusStats.blocked} 个。`}
          />
          <div className={kpiStrip3Class}>
            <div className={kpiClass}>
              <span className={kpiLabelClass}>剩余工时</span>
              <strong className={kpiValueClass}>{Math.round(metrics.remaining * 10) / 10}h</strong>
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
  );
}

/** 未关闭预警行：与驾驶舱同一渲染口径 */
export function ProjectAlertRows({ alerts }: { alerts: Alert[] }) {
  const openAlerts = alerts.filter((alert) => alert.status === 'open');
  if (!openAlerts.length) return null;
  return (
    <div className="flex flex-col gap-[12px]">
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
    </div>
  );
}

/** 团队今日：按责任人聚合任务与日报提交情况 */
export function ProjectTeamTodayPanel({
  teamToday,
  date
}: {
  teamToday: ProjectCockpitTeamRow[];
  date: string;
}) {
  return (
    <section className="panel project-team-panel">
      <div className={cardHeadClass}>
        <div>
          <h2 className={cardTitleClass}>团队今日</h2>
          <p className={cardDescClass}>按任务责任人聚合今日任务数与日报提交情况。</p>
        </div>
        <Users size={16} />
      </div>
      <div className={cardBodyClass}>
        {teamToday.length === 0 ? (
          <div className="px-1 py-[18px] text-center text-[11px] text-[color:var(--ink-400)]">
            本项目还没有分配责任人的任务。
          </div>
        ) : (
          <div className="flex flex-col">
            {teamToday.map((row) => (
              <div key={row.name} className={teamRowClass}>
                <div className={rowTopClass}>
                  <strong className={rowTopStrongClass}>{row.name}</strong>
                  {row.reportStatus ? (
                    <Badge tone={row.reportStatus === 'draft' ? 'warning' : 'success'}>
                      {row.reportStatus === 'draft' ? '日报草稿' : '日报已提交'}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">未提交日报</Badge>
                  )}
                </div>
                <div className={teamMetaClass}>
                  <span>任务 {row.taskCount} 个</span>
                  <span>剩余 {row.remainingHours}h</span>
                  <span>日报 {row.reportHours}h</span>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className={`${blockHintClass} mt-[10px]`}>数据截至 {formatDate(date)}，刷新后重新计算。</div>
      </div>
    </section>
  );
}
