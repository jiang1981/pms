import { useMemo, useState } from 'react';
import { Users } from 'lucide-react';
import EChart from './EChart';
import { AbbrText, MetricTip } from './MetricTip';
import { Badge } from './ui';
import { useChartTokens } from '../lib/chartTokens';
import { buildTaskBurndown, burndownOverdue, type TaskBurndownModel } from '../lib/burndown';
import { parseLocalDate, toDateInput, formatDate } from '../lib/format';
import type {
  Alert,
  EarnedSeries,
  EarnedValue,
  Project,
  ProjectCockpitTeamRow,
  Task,
  TaskCompletion
} from '../lib/types';

/* 本文件由原项目驾驶舱拆出：项目概览页签以驾驶舱为骨架，
   EVM、工时燃尽、预警、团队今日沿用驾驶舱的图表口径与读数。 */

const blockLabelClass =
  'status-metric-label block mb-2 text-[var(--ink-400)] text-[length:var(--text-meta)] font-semibold tracking-[0.06em]';
const blockHintClass = 'text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-400)]';
const scoreNoteClass =
  'mb-[12px] flex items-start gap-2 rounded-[9px] border-y border-r border-[var(--warning-100)] bg-[var(--warning-50)] px-[13px] py-[10px] text-[11px] leading-[1.7] text-[color:var(--warning-700)] [border-left-color:var(--warning-500)] [border-left-width:3px]';
/* 图表区不再套独立卡片边框，改用分隔线与父面板对齐（避免卡中卡） */
const chartBoxClass = 'overflow-hidden border-t border-[var(--line)] bg-[var(--surface)]';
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
/* 纯分隔线栅格，不再用外框 + 白底单元形成卡中卡 */
const kpiStrip3Class =
  'grid grid-cols-3 border-y border-[var(--line)] max-[481px]:grid-cols-1 [&>*:not(:nth-child(3n+1))]:border-l [&>*:not(:nth-child(3n+1))]:border-[var(--line)] [&>*:nth-child(n+4)]:border-t [&>*:nth-child(n+4)]:border-[var(--line)] max-[481px]:[&>*:not(:nth-child(3n+1))]:border-l-0 max-[481px]:[&>*:not(:first-child)]:border-t';
const kpiClass = 'px-[13px] py-3';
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
    <div className="status-metric-block evm-block col-span-full min-w-0" id="evm-block">
      <div className={chartBoxClass}>
        {/* 区块标签、SPI/CPI/EAC/预计完工 与图卡标题原本分三处重复，合并为一行信息带 */}
        <div className="flex flex-wrap items-start justify-between gap-x-[20px] gap-y-[10px] px-[18px] pt-[14px]">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-[10px] gap-y-1">
            <h3 className={cardTitleClass}>
              <AbbrText text="EVM 挣值 · PV / EV / AC 曲线" />
            </h3>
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
          {/* 图例只表达曲线身份（色块 + 名称），读数统一由执行统计承担，避免同值重复 */}
          <div className={legendRowClass}>
            <span className={legendItemClass}>
              <i aria-hidden="true" className={legendSwatchClass} style={{ backgroundColor: tokens.info }} />
              <span className={legendTextClass}>
                <MetricTip term="PV">PV 计划价值</MetricTip>
              </span>
            </span>
            <span className={legendItemClass}>
              <i aria-hidden="true" className={legendSwatchClass} style={{ backgroundColor: tokens.accent }} />
              <span className={legendTextClass}>
                <MetricTip term="EV">EV 挣值</MetricTip>
              </span>
            </span>
            <span className={legendItemClass}>
              <i aria-hidden="true" className={legendSwatchClass} style={{ backgroundColor: tokens.warning }} />
              <span className={legendTextClass}>
                <MetricTip term="AC">AC 实际成本</MetricTip>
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

type BurndownMode = 'hours' | 'tasks';

const round1 = (value: number) => Math.round(value * 10) / 10;

/** ECharts 画布不认 CSS 变量，逾期底色需要带透明度，这里把 token 色值转成 rgba */
function withAlpha(hex: string, alpha: number) {
  const raw = hex.replace('#', '').trim();
  const full = raw.length === 3 ? raw.split('').map((char) => char + char).join('') : raw;
  if (full.length !== 6) return hex;
  const [r, g, b] = [0, 2, 4].map((start) => parseInt(full.slice(start, start + 2), 16));
  return `rgba(${r},${g},${b},${alpha})`;
}

/** 两种视图共用一套坐标轴、图例语义与 tooltip 结构，只有数据与单位不同 */
function buildBurnOption({
  mode,
  tokens,
  earned,
  series,
  model,
  overdue
}: {
  mode: BurndownMode;
  tokens: ReturnType<typeof useChartTokens>;
  earned: EarnedValue;
  series: EarnedSeries;
  model: TaskBurndownModel | null;
  overdue: { from: string; days: number } | null;
}): Record<string, unknown> {
  const isHours = mode === 'hours';
  const unit = isHours ? 'h' : '项';
  const planColor = tokens.ink;
  const actualColor = tokens.accent;
  const dateLabel = (value: string) => value.slice(5).replace('-', '/');
  const pvByDate = new Map(series.points.map((point) => [point.date, point.pv]));
  const remainingByDate = new Map(series.points.map((point) => [point.date, point.remaining]));
  const idealByDate = new Map((model?.ideal ?? []).map(([date, value]) => [date, value]));
  // 两种视图共用同一组日期序列，坐标轴按日期等距排布，切换视图不改变横轴范围
  const axisDates = series.points.map((point) => point.date);
  const startKey = axisDates[0] ?? series.from;
  const endKey = axisDates[axisDates.length - 1] ?? series.to;

  const actualAt = (key: string) => {
    if (!model) return null;
    let value = model.total;
    model.actual.forEach(([date, remaining]) => {
      if (date <= key) value = remaining;
    });
    return value;
  };

  const planData = axisDates.map((date) =>
    isHours
      ? Math.max(0, round1(earned.bac - (pvByDate.get(date) ?? 0)))
      : (idealByDate.get(date) ?? null)
  );
  const actualData = isHours
    ? axisDates.map((date) => remainingByDate.get(date) ?? null)
    : model?.hasHistory
      ? axisDates.map((date) => (date < model.planStart ? null : actualAt(date)))
      : [];
  const actualPointCount = actualData.filter((value) => value !== null).length;

  const overdueFromKey = overdue ? (overdue.from < startKey ? startKey : overdue.from) : null;
  const showOverdueArea = Boolean(overdueFromKey && overdueFromKey <= endKey);

  // 刻度按跨度自适应抽样：短窗按周、中窗双周、长窗按月，避免密集日期挤成一团
  const spanDays = Math.max(
    1,
    Math.round((parseLocalDate(endKey).getTime() - parseLocalDate(startKey).getTime()) / 86400000)
  );
  const tickDays = spanDays <= 45 ? 7 : spanDays <= 120 ? 14 : 30;
  const sameYear = startKey.slice(0, 4) === endKey.slice(0, 4);
  const tickLabel = (value: string) => {
    if (tickDays >= 30) {
      const [year, month] = value.split('-');
      return sameYear ? `${Number(month)}月` : `${year}/${Number(month)}`;
    }
    return dateLabel(value);
  };

  const seriesList: Record<string, unknown>[] = [
    {
      name: '计划',
      type: 'line',
      smooth: false,
      symbol: 'none',
      data: planData,
      lineStyle: { color: planColor, width: 1.5, type: 'dashed' },
      emphasis: { disabled: true },
      z: 2,
      markArea: showOverdueArea
        ? {
            silent: true,
            itemStyle: { color: withAlpha(tokens.danger, 0.08) },
            data: [[{ xAxis: overdueFromKey }, { xAxis: endKey }]]
          }
        : undefined
    }
  ];
  if (actualData.length) {
    seriesList.push({
      name: '实际',
      type: 'line',
      step: isHours ? undefined : 'end',
      smooth: false,
      symbol: actualPointCount === 1 ? 'circle' : 'none',
      symbolSize: 4,
      connectNulls: isHours,
      areaStyle: { color: withAlpha(actualColor, 0.07) },
      data: actualData,
      lineStyle: { color: actualColor, width: 2 },
      z: 3
    });
  }

  return {
    animation: false,
    grid: { left: 34, right: 14, top: 12, bottom: 24 },
    tooltip: {
      trigger: 'axis',
      appendToBody: true,
      backgroundColor: tokens.surface,
      borderColor: tokens.lineStrong,
      borderWidth: 1,
      padding: [5, 9],
      textStyle: { color: tokens.ink700, fontSize: 11, lineHeight: 16 },
      extraCssText: 'border-radius:7px;box-shadow:0 14px 34px rgba(20,42,31,0.12);',
      axisPointer: { type: 'line', lineStyle: { color: tokens.lineStrong } },
      formatter: (params: any) => {
        const rows = Array.isArray(params) ? params : [params];
        if (!rows.length) return '';
        const raw = rows[0].axisValue ?? rows[0].value?.[0];
        const key = typeof raw === 'number' ? toDateInput(new Date(raw)) : String(raw).slice(0, 10);
        let planValue: number | null = null;
        let actualValue: number | null = null;
        if (isHours) {
          const pv = pvByDate.get(key);
          planValue = pv === undefined ? null : Math.max(0, round1(earned.bac - pv));
          actualValue = remainingByDate.get(key) ?? null;
        } else {
          planValue = idealByDate.get(key) ?? null;
          actualValue =
            model?.hasHistory && key >= model.planStart ? actualAt(key) : null;
        }
        const valueLabel = (value: number | null) => (value === null ? '—' : `${round1(value)}${unit}`);
        const row = (color: string, name: string, value: number | null) =>
          '<div style="display:flex;align-items:center;gap:6px;white-space:nowrap">' +
          `<i style="width:7px;height:7px;border-radius:2px;background:${color}"></i>` +
          `<span>${name}</span>` +
          `<b style="color:${tokens.ink700};font-weight:600;margin-left:auto">剩余 ${valueLabel(value)}</b>` +
          '</div>';
        return (
          `<div style="margin-bottom:3px;color:${tokens.ink}">${dateLabel(key)}</div>` +
          row(planColor, '计划', planValue) +
          row(actualColor, '实际', actualValue)
        );
      }
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: axisDates,
      axisLine: { lineStyle: { color: tokens.line } },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: {
        color: tokens.ink,
        fontSize: 11,
        hideOverlap: true,
        interval: (index: number) => index % tickDays === 0,
        formatter: tickLabel
      }
    },
    yAxis: {
      type: 'value',
      min: 0,
      splitNumber: 4,
      minInterval: isHours ? undefined : 1,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: tokens.ink, fontSize: 11 },
      splitLine: { lineStyle: { color: tokens.line, type: 'dashed' } }
    },
    series: seriesList
  };
}

/** 项目燃尽：工时 / 任务件数同一张图切换，计划虚线、实际实线，逾期区间着色并在头部标注 */
export function ProjectBurndownBlock({
  earned,
  series,
  burnSeries,
  metrics,
  statusStats,
  leaves,
  completions,
  project,
  today
}: {
  earned: EarnedValue;
  series: EarnedSeries;
  burnSeries: EarnedSeries;
  metrics: { remaining: number; total: number; selfProgress: number; confirmedProgress: number };
  statusStats: { overdue: number; blocked: number };
  leaves: Task[];
  completions: TaskCompletion[];
  project: Project;
  today: string;
}) {
  const tokens = useChartTokens();
  const [mode, setMode] = useState<BurndownMode>('hours');
  const [windowMode, setWindowMode] = useState<'full' | '30d'>('full');
  // 两种视图共用同一档时间窗：全周期与近 30 天只换序列范围，不随视图切换
  const activeSeries = windowMode === 'full' ? burnSeries : series;
  const taskModel = useMemo(
    () => buildTaskBurndown(leaves, completions, project, parseLocalDate(today)),
    [leaves, completions, project, today]
  );

  const finished = project.status === 'completed' || project.status === 'aborted';
  const hoursOverdue = burndownOverdue(activeSeries.baselineFinishDate || earned.actualDates.endDate, today, finished);
  const taskOverdue = taskModel ? burndownOverdue(taskModel.planEnd, today, finished) : null;
  const overdue = mode === 'hours' ? hoursOverdue : taskOverdue;
  const option = buildBurnOption({ mode, tokens, earned, series: activeSeries, model: taskModel, overdue });

  const doneCount = leaves.filter((task) => task.progress >= 100 || task.status === 'done').length;
  const remainingTasks = Math.max(0, leaves.length - doneCount);
  const windowLabel = `${formatDate(activeSeries.from)}至${formatDate(activeSeries.to)}`;
  /** 指标带只承载当前燃尽视图自身的读数；切换视图时三格语义整体自洽，不混入全局进度或风险统计 */
  const burnedHours = Math.max(0, round1(earned.bac - metrics.remaining));
  const remainingHoursPercent = earned.bac
    ? Math.round((metrics.remaining / earned.bac) * 1000) / 10
    : 0;
  const recordedDone = taskModel?.recordedDone ?? 0;
  const tabClass = (active: boolean) =>
    `relative rounded-full border-0 px-[9px] py-[3px] text-[length:var(--text-meta)] font-semibold leading-[1.4] transition-colors after:absolute after:inset-x-0 after:-inset-y-[2px] after:content-[''] ${
      active
        ? 'bg-[var(--surface)] text-[color:var(--ink-900)] shadow-[0_1px_2px_rgba(20,42,31,0.10)]'
        : 'text-[color:var(--ink-500)] hover:text-[color:var(--ink-700)]'
    }`;

  return (
    <div className="status-metric-block burndown-block col-span-full min-w-0" id="burndown-block">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className={`${blockLabelClass} mb-0!`}>项目燃尽</span>
        <span className={blockHintClass}>计划虚线 · 实际实线；工时取日快照，任务件数取完成时点</span>
      </div>
      <div className={chartBoxClass}>
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-[18px] pt-[15px]">
          <div className="min-w-0">
            <h3 className={cardTitleClass}>{mode === 'hours' ? '剩余工时燃尽' : '剩余任务燃尽'}</h3>
            <p className={cardDescClass}>计划为虚线、实际为实线；阴影区为计划终点后的逾期区间。</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {overdue ? (
              <span
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-[var(--danger-50)] px-[7px] py-[2px] text-[length:var(--text-meta)] font-semibold leading-[1.4] text-[color:var(--danger-700)]"
                aria-label={`已超期 ${overdue.days} 天`}
              >
                已超期 {overdue.days} 天
              </span>
            ) : null}
            <div
              role="group"
              aria-label="燃尽视图切换"
              className="inline-flex shrink-0 rounded-full border border-[var(--line)] bg-[var(--surface-soft)] p-[2px]"
            >
              <button type="button" aria-pressed={mode === 'hours'} className={tabClass(mode === 'hours')} onClick={() => setMode('hours')}>
                工时
              </button>
              <button type="button" aria-pressed={mode === 'tasks'} className={tabClass(mode === 'tasks')} onClick={() => setMode('tasks')}>
                任务件数
              </button>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-[14px] gap-y-2 px-[18px] pt-[10px]">
          <div className="flex flex-wrap items-center gap-x-[14px] gap-y-1">
            <span className={legendItemClass}>
              <i className="block h-0 w-[14px] shrink-0 border-t-[1.5px] border-dashed" style={{ borderColor: tokens.ink }} />
              <span className={legendTextClass}>计划</span>
            </span>
            <span className={legendItemClass}>
              <i className="block h-[2px] w-[14px] shrink-0 rounded-full" style={{ background: tokens.accent }} />
              <span className={legendTextClass}>实际</span>
            </span>
          </div>
          <div
            role="group"
            aria-label="燃尽时间窗切换"
            className="inline-flex shrink-0 rounded-full border border-[var(--line)] bg-[var(--surface-soft)] p-[2px]"
          >
            <button
              type="button"
              aria-pressed={windowMode === 'full'}
              className={tabClass(windowMode === 'full')}
              onClick={() => setWindowMode('full')}
            >
              全周期
            </button>
            <button
              type="button"
              aria-pressed={windowMode === '30d'}
              className={tabClass(windowMode === '30d')}
              onClick={() => setWindowMode('30d')}
            >
              近 30 天
            </button>
          </div>
        </div>
        <div className={cardBodyClass}>
          {mode === 'tasks' && !taskModel ? (
            <div className={`${chartClass} flex items-center justify-center text-[length:var(--text-meta)] text-[color:var(--ink-500)]`}>
              任务缺少计划日期，暂无燃尽基线
            </div>
          ) : (
            <EChart
              className={chartClass}
              option={option}
              ariaLabel={
                mode === 'hours'
                  ? `剩余工时燃尽图：计划按 BAC ${earned.bac} 小时线性下降，当前实际剩余 ${round1(metrics.remaining)} 小时（占计划 ${remainingHoursPercent}%），已燃尽 ${burnedHours} 小时。时间窗 ${windowLabel}。${
                      hoursOverdue ? `已超期 ${hoursOverdue.days} 天。` : ''
                    }`
                  : `剩余任务燃尽图：共 ${taskModel?.total ?? 0} 项，实际剩余 ${remainingTasks} 项，已完成 ${doneCount} 项，其中 ${recordedDone} 项有完成时点计入实际曲线。时间窗 ${windowLabel}。${
                      taskOverdue ? `已超期 ${taskOverdue.days} 天。` : ''
                    }`
              }
            />
          )}
          {/* 三格全部来自当前燃尽视图：工时视图＝剩余/已燃尽/剩余占比，任务视图＝剩余/已完成/有时点 */}
          <div className={kpiStrip3Class}>
            {mode === 'hours' ? (
              <>
                <div className={kpiClass}>
                  <span className={kpiLabelClass}>剩余工时</span>
                  <strong className={kpiValueClass}>{round1(metrics.remaining)}h</strong>
                  <em className={kpiNoteClass}>计划 {earned.bac}h</em>
                </div>
                <div className={kpiClass}>
                  <span className={kpiLabelClass}>已燃尽</span>
                  <strong className={kpiValueClass}>{burnedHours}h</strong>
                  <em className={kpiNoteClass}>BAC − 剩余工时</em>
                </div>
                <div className={kpiClass}>
                  <span className={kpiLabelClass}>剩余占比</span>
                  <strong className={kpiValueClass}>{remainingHoursPercent}%</strong>
                  <em className={kpiNoteClass}>剩余 / 计划总工时</em>
                </div>
              </>
            ) : (
              <>
                <div className={kpiClass}>
                  <span className={kpiLabelClass}>剩余任务</span>
                  <strong className={kpiValueClass}>{remainingTasks} 项</strong>
                  <em className={kpiNoteClass}>共 {leaves.length} 项</em>
                </div>
                <div className={kpiClass}>
                  <span className={kpiLabelClass}>已完成</span>
                  <strong className={kpiValueClass}>{doneCount} 项</strong>
                  <em className={kpiNoteClass}>剩余自 {leaves.length} 项扣减</em>
                </div>
                <div className={kpiClass}>
                  <span className={kpiLabelClass}>有时点</span>
                  <strong className={kpiValueClass}>{recordedDone} 项</strong>
                  <em className={kpiNoteClass}>计入实际燃尽曲线</em>
                </div>
              </>
            )}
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
