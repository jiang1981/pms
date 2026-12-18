import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import type { HealthOverviewRow, ProjectHealth, ResourceLoadCell } from '../lib/types';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader, ProgressBar } from '../components/ui';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { HealthScoreCard } from '../components/HealthScoreCard';

const LEVEL_TONE = { green: 'accent', yellow: 'warning', red: 'danger' } as const;

const pageClass = 'page flex flex-col gap-4';
const headActionsClass = 'inline-flex items-center gap-2';
const dateInputClass = 'h-[34px]! rounded-[7px]! px-[9px]! text-[11.5px]! leading-[34px]';
const summaryGridClass =
  'grid grid-cols-6 gap-3 max-[1181px]:grid-cols-3 max-[721px]:grid-cols-2';
const summaryCardClass =
  'flex flex-col gap-[6px] rounded-[12px] border border-[var(--line)] bg-[var(--surface)] px-4 py-[14px] shadow-[var(--shadow-sm)]';
const summaryLabelClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const summaryValueClass =
  '[font-family:var(--font-display)] text-[22px] font-[650] leading-none';
const summaryValueToneClass: Record<string, string> = {
  neutral: 'text-[color:var(--ink-900)]',
  danger: 'text-[color:var(--danger-700)]',
  warning: 'text-[color:var(--warning-700)]',
  success: 'text-[color:var(--accent-600)]'
};
const summaryHintClass = 'not-italic text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const panelHeadClass =
  'panel-head flex flex-wrap items-start justify-between gap-[14px] border-b border-[var(--line)] px-5 py-[18px]';
const panelTitleClass =
  'm-0 flex-none [font-family:var(--font-display)] text-[13.5px] font-[650] tracking-[-0.01em] text-[color:var(--ink-900)]';
const mutedClass = 'text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
const matrixClass = 'flex flex-col';
const rowBaseClass =
  'border-b border-[var(--line-soft)] border-l-[3px] border-l-transparent last:border-b-0';
const rowToneClass: Record<string, string> = {
  red: 'border-l-[var(--danger-500)] bg-[linear-gradient(90deg,var(--danger-50),transparent_42%)]',
  yellow: 'border-l-[var(--warning-500)]',
  green: 'border-l-[var(--accent-500)]'
};
const rowLifecycleClass = 'border-l-[var(--line-strong)] bg-[var(--surface-soft)]';
const rowMainClass =
  'grid w-full grid-cols-[66px_minmax(180px,1.4fr)_minmax(260px,2fr)_minmax(160px,1.2fr)_130px] items-center gap-[14px] border-0 bg-transparent px-5 pb-[10px] pt-[14px] text-left hover:bg-[var(--hover-wash)] ' +
  'max-[1181px]:grid-cols-[62px_minmax(160px,1.4fr)_minmax(180px,1.6fr)_120px] ' +
  "max-[981px]:grid-cols-[58px_minmax(0,1fr)_minmax(0,1fr)] max-[981px]:[grid-template-areas:'score_title_flags'_'score_dims_dims'] " +
  'max-[721px]:flex max-[721px]:flex-wrap max-[721px]:gap-[8px_12px] max-[721px]:px-[14px] max-[721px]:pb-2 max-[721px]:pt-3';
const rowScoreClass =
  'inline-flex h-10 items-baseline justify-center gap-[2px] rounded-[10px] [font-family:var(--font-display)] text-[19px] font-[650] leading-[40px] max-[981px]:[grid-area:score]';
const rowScoreToneClass: Record<string, string> = {
  green: 'bg-[var(--accent-50)] text-[color:var(--accent-700)]',
  yellow: 'bg-[var(--warning-50)] text-[color:var(--warning-700)]',
  red: 'bg-[var(--danger-50)] text-[color:var(--danger-700)]'
};
const rowScoreLifecycleClass =
  'bg-[var(--surface-muted)] text-[15px] text-[color:var(--ink-500)]';
const rowTitleClass = 'flex min-w-0 flex-col gap-[3px] max-[981px]:[grid-area:title]';
const rowTitleNameClass =
  'overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] font-[650] text-[color:var(--ink-900)]';
const rowTitleMetaClass = 'not-italic text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const rowDimsClass =
  'flex flex-wrap gap-[5px] max-[981px]:[grid-area:dims] max-[421px]:hidden';
const rowDimClass =
  'whitespace-nowrap rounded-[6px] border border-[var(--line)] bg-[var(--surface-soft)] px-[7px] py-[2px] not-italic text-[length:var(--text-meta)] text-[color:var(--ink-600)]';
const rowDimDisabledClass = 'border-dashed text-[color:var(--ink-300)]';
const rowFlagsClass =
  'flex flex-wrap gap-[5px] max-[981px]:justify-end max-[981px]:[grid-area:flags]';
const rowProgressClass = 'flex items-center gap-2 max-[1181px]:hidden';
const rowProgressValueClass = 'not-italic text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const rowMetaClass =
  'flex flex-wrap items-center gap-3 px-5 pb-[13px] pl-[100px] text-[length:var(--text-meta)] text-[color:var(--ink-500)] max-[1181px]:pl-[90px] max-[981px]:pl-5 max-[721px]:pb-3 max-[721px]:pl-[14px] max-[721px]:pr-[14px]';
const rowNoteClass = 'text-[color:var(--ink-600)]';
const rowNoteMissingClass = 'text-[color:var(--danger-700)]';
const rowLinkClass =
  'ml-auto text-[11px] text-[color:var(--accent-600)] no-underline hover:text-[color:var(--accent-800)] hover:underline';
const rowExpandClass = 'px-5 pb-4 max-[721px]:px-[14px] max-[721px]:pb-[14px]';

const heatLegendClass = 'flex flex-wrap gap-[10px] px-5 pt-3';
const heatKeyBaseClass =
  "inline-flex items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--ink-500)] before:h-[10px] before:w-[10px] before:rounded-[3px] before:border before:content-['']";
const heatKeySwatch: Record<string, string> = {
  idle: 'before:border-[var(--line-strong)] before:bg-[var(--surface-muted)]',
  normal: 'before:border-[var(--accent-200)] before:bg-[var(--accent-100)]',
  high: 'before:border-[var(--warning-500)] before:bg-[var(--warning-100)]',
  over: 'before:border-[var(--danger-500)] before:bg-[var(--danger-100)]'
};
function heatKeyClass(band: string) {
  return `${heatKeyBaseClass} ${heatKeySwatch[band] || ''}`;
}
const bandClass: Record<string, string> = {
  idle: 'bg-[var(--surface-muted)] text-[color:var(--ink-500)]',
  normal: 'bg-[var(--accent-100)] text-[color:var(--accent-700)]',
  high: 'bg-[var(--warning-100)] text-[color:var(--warning-700)]',
  over: 'bg-[var(--danger-100)] text-[color:var(--danger-700)]'
};
const heatTableWrapClass = 'overflow-x-auto px-5 pb-4 pt-[10px]';
const heatTableClass =
  '[&_td:first-child]:sticky [&_td:first-child]:left-0 [&_td:first-child]:z-[1] [&_td:first-child]:bg-[var(--surface)] [&_td:first-child]:text-left [&_td]:text-center [&_th:first-child]:sticky [&_th:first-child]:left-0 [&_th:first-child]:z-[1] [&_th:first-child]:bg-[var(--surface)] [&_th:first-child]:text-left [&_th]:text-center';
const heatCellClass =
  'flex w-full min-w-[58px] cursor-pointer flex-col items-center gap-px rounded-[7px] border border-transparent px-[5px] py-[6px] transition-[transform,border-color] duration-[0.12s] hover:-translate-y-px hover:border-[var(--hover-line)]';
const heatCellActiveClass =
  'border-[var(--accent-500)] shadow-[0_0_0_2px_var(--accent-100)] hover:border-[var(--accent-500)]';
const heatCellValueClass = 'text-[11px] font-[650]';
const heatCellMetaClass = 'whitespace-nowrap text-[length:var(--text-meta)] opacity-80';
const heatCellEstimateClass = 'not-italic text-[length:var(--text-meta)] opacity-75';
const heatTotalClass =
  'inline-flex min-w-[46px] justify-center rounded-[6px] px-[7px] py-[3px] text-[length:var(--text-meta)] font-[650]';
const heatTotalMetaClass = 'mt-[2px] block text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
const heatDetailClass =
  'mx-5 mb-4 rounded-[11px] border border-[var(--line)] bg-[var(--surface-soft)] px-[15px] py-[13px]';
const heatDetailTitleClass =
  'mb-[9px] mt-0 flex flex-wrap items-baseline gap-[10px] text-[11.5px] font-[650] text-[color:var(--ink-800)]';
const memberBarsClass = 'flex flex-col gap-[7px]';
const memberBarRowClass =
  'grid grid-cols-[88px_minmax(0,1fr)_40px] items-center gap-[9px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const heatBarClass = 'h-[9px] rounded-[5px]';
const memberBarValueClass = 'text-right not-italic';
const twoColClass =
  'grid grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-4 max-[981px]:grid-cols-1';
const effortTotalClass = 'px-5 pb-[6px] pt-[14px]';
const effortBarClass = 'flex h-[14px] overflow-hidden rounded-[7px] bg-[var(--surface-muted)]';
const effortSegClass = 'h-full';
const effortSegToneClass: Record<string, string> = {
  project: 'bg-[var(--accent-500)]',
  nonProject: 'bg-[var(--info-500)]',
  unplanned: 'bg-[var(--warning-500)]'
};
const effortLegendClass = 'mt-[9px] flex flex-wrap gap-3 text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const effortTotalValueClass = 'ml-auto font-[650] text-[color:var(--ink-800)]';
const qualitySummaryClass =
  'grid grid-cols-2 gap-[10px] px-5 pb-1 pt-[14px] max-[721px]:grid-cols-1';
const qualityCardClass =
  'flex flex-col gap-[3px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-[13px] py-[11px]';
const qualityLabelClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const qualityValueClass =
  '[font-family:var(--font-display)] text-[19px] font-[650] text-[color:var(--ink-900)]';
const qualityHintClass = 'not-italic text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const qualityOverdueClass = 'mx-5 mb-4 mt-1 flex list-none flex-col gap-[5px] p-0';
const qualityOverdueItemClass =
  'flex items-center justify-between gap-[10px] rounded-[7px] bg-[var(--danger-50)] px-[9px] py-[6px] text-[length:var(--text-meta)]';
const qualityOverdueLinkClass = 'text-[color:var(--danger-700)] no-underline';
const qualityOverdueMetaClass = 'whitespace-nowrap text-[color:var(--ink-500)]';
const changesGridClass =
  'grid grid-cols-3 gap-4 px-5 pb-[18px] pt-[14px] max-[1181px]:grid-cols-2 max-[981px]:grid-cols-1';
const changesTitleClass = 'mb-2 mt-0 text-[11px] font-[650] text-[color:var(--ink-700)]';
const riskListClass = 'm-0 flex list-none flex-col gap-[5px] p-0';
const riskItemClass =
  'flex flex-wrap items-center gap-[7px] rounded-[8px] border border-[var(--line-soft)] bg-[var(--surface-soft)] px-[9px] py-[7px] text-[length:var(--text-meta)]';
const riskLinkClass =
  'min-w-[100px] flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-[color:var(--ink-700)] no-underline hover:text-[color:var(--accent-700)] hover:underline';
const riskMetaClass = 'text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
const effortTableClass =
  'mb-[14px] [&_td]:px-[20px] [&_td]:py-[6px] [&_th]:px-[20px] [&_th]:py-[6px]';

function today() {
  return new Date().toISOString().slice(0, 10);
}

function shift(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function ratioText(value: number | null | undefined) {
  if (value == null) return '-';
  return `${Math.round(value * 1000) / 10}%`;
}

function HeatCell({
  cell,
  active,
  onClick
}: {
  cell: ResourceLoadCell;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`${heatCellClass} ${bandClass[cell.band] || ''} ${active ? heatCellActiveClass : ''}`}
      onClick={onClick}
      title={`计划 ${cell.plannedHours}h / 可用 ${cell.availableHours}h（${Math.round(cell.ratio * 100)}%）`}
    >
      <strong className={heatCellValueClass}>
        {cell.plannedHours > 0 ? `${Math.round(cell.ratio * 100)}%` : '-'}
      </strong>
      <span className={heatCellMetaClass}>
        {cell.plannedHours}/{cell.availableHours}h
      </span>
      {cell.estimated && <em className={heatCellEstimateClass}>估算</em>}
    </button>
  );
}

export default function TeamHealth() {
  const [searchParams] = useSearchParams();
  // S1.2：与项目组合/人员与报表共用同一份 URL 部门参数，页签切换不重置
  const departmentId = Number(searchParams.get('departmentId') || 0) || undefined;
  const includeSub = searchParams.get('includeSub') !== '0';
  const [date, setDate] = useState(today());
  const [healthMap, setHealthMap] = useState<Record<number, ProjectHealth>>({});
  const [expandedProject, setExpandedProject] = useState<number | null>(null);
  const [expandedCell, setExpandedCell] = useState<{ userName: string; weekStart: string } | null>(null);
  const [expandedMember, setExpandedMember] = useState<string | null>(null);

  const overview = useApi(
    () => api.getManagementOverview(date, { departmentId, includeSub }),
    [date, departmentId, includeSub]
  );
  const resources = useApi(
    () => api.getResourceLoad({ from: date, to: shift(date, 27), departmentId, includeSub }),
    [date, departmentId, includeSub]
  );
  const effort = useApi(
    () => api.getEffortMix({ from: shift(date, -29), to: date, departmentId, includeSub }),
    [date, departmentId, includeSub]
  );

  const rows = overview.data?.health.projects || [];
  const summary = overview.data?.health.summary;
  const resourceData = resources.data;

  const selectedCell = useMemo(() => {
    if (!resourceData || !expandedCell) return null;
    const member = resourceData.members.find((item) => item.userName === expandedCell.userName);
    const cell = member?.cells.find((item) => item.weekStart === expandedCell.weekStart);
    return member && cell ? { member, cell } : null;
  }, [resourceData, expandedCell]);

  async function toggleProject(row: HealthOverviewRow) {
    if (expandedProject === row.projectId) {
      setExpandedProject(null);
      return;
    }
    setExpandedProject(row.projectId);
    if (!healthMap[row.projectId]) {
      try {
        const result = await api.getProjectHealth(row.projectId, date);
        setHealthMap((prev) => ({ ...prev, [row.projectId]: result.health }));
      } catch {
        // 展开失败时保留行摘要，不阻塞页面
      }
    }
  }

  const maxRatio = Math.max(0.4, ...(resourceData?.members || []).map((member) => member.totalRatio || 0));

  return (
    <div className={pageClass}>
      <PageHeader
        eyebrow="经营（部门）"
        title="健康与负荷"
        description="五维健康度、资源负荷、工时投向、变更风险与数据质量；红色项目置顶并要求填写应对措施。"
        actions={
          <div className={headActionsClass}>
            <input
              type="date"
              className={dateInputClass}
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => overview.reload()}>
              刷新
            </button>
          </div>
        }
      />

      {overview.loading && <LoadingBlock label="正在计算团队健康度…" />}
      {overview.error && <ErrorBlock message={overview.error} onRetry={overview.reload} />}

      {summary && (
        <div className={summaryGridClass}>
          <div className={summaryCardClass}>
            <span className={summaryLabelClass}>项目</span>
            <strong className={`${summaryValueClass} ${summaryValueToneClass.neutral}`}>{summary.total}</strong>
            <em className={summaryHintClass}>含暂停/收尾 {summary.lifecycle}</em>
          </div>
          <div className={summaryCardClass}>
            <span className={summaryLabelClass}>红</span>
            <strong className={`${summaryValueClass} ${summaryValueToneClass.danger}`}>{summary.red}</strong>
          </div>
          <div className={summaryCardClass}>
            <span className={summaryLabelClass}>黄</span>
            <strong className={`${summaryValueClass} ${summaryValueToneClass.warning}`}>{summary.yellow}</strong>
          </div>
          <div className={summaryCardClass}>
            <span className={summaryLabelClass}>绿</span>
            <strong className={`${summaryValueClass} ${summaryValueToneClass.success}`}>{summary.green}</strong>
          </div>
          <div className={summaryCardClass}>
            <span className={summaryLabelClass}>缺偏差说明</span>
            <strong className={`${summaryValueClass} ${summaryValueToneClass.neutral}`}>{summary.notesMissing}</strong>
          </div>
          <div className={summaryCardClass}>
            <span className={summaryLabelClass}>数据可信度低</span>
            <strong className={`${summaryValueClass} ${summaryValueToneClass.neutral}`}>{summary.dataLow}</strong>
          </div>
        </div>
      )}

      <section className="panel">
        <div className={panelHeadClass}>
          <h3 className={panelTitleClass}>团队健康矩阵</h3>
          <span className={mutedClass}>
            红色置顶，同色按得分升序；分数可展开到维度与扣分项。矩阵只统计规划中/进行中/已暂停的项目，已完成但未标注收尾的项目不计入。
          </span>
        </div>
        <p className={`${mutedClass} px-5 pb-[10px] pt-[10px]`}>
          行内进度为叶子任务 BAC 加权确认进度（与部门看板、项目详情同口径）。
        </p>
        <div className={matrixClass}>
          {rows.map((row) => (
            <article
              key={row.projectId}
              className={`${rowBaseClass} ${row.lifecycle ? rowLifecycleClass : rowToneClass[row.level] || ''}`}
            >
              <button type="button" className={rowMainClass} onClick={() => toggleProject(row)}>
                <span
                  className={`${rowScoreClass} ${
                    row.lifecycle ? rowScoreLifecycleClass : rowScoreToneClass[row.level] || ''
                  }`}
                >
                  {row.lifecycle ? '—' : row.score.toFixed(1)}
                </span>
                <span className={rowTitleClass}>
                  <strong className={rowTitleNameClass}>{row.name}</strong>
                  <em className={rowTitleMetaClass}>
                    {row.code}｜{row.owner}｜{row.label}
                  </em>
                </span>
                <span className={rowDimsClass}>
                  {row.dimensions.map((dim) => (
                    <em key={dim.key} className={`${rowDimClass} ${dim.enabled ? '' : rowDimDisabledClass}`}>
                      {dim.label.slice(0, 2)} {dim.enabled ? dim.score : '-'}
                    </em>
                  ))}
                </span>
                <span className={rowFlagsClass}>
                  {row.pendingChange && <Badge tone="info">待变色</Badge>}
                  {row.dataLow && <Badge tone="warning">数据低</Badge>}
                  {row.notesMissing && <Badge tone="danger">缺说明</Badge>}
                  {row.forcedRules.map((rule) => (
                    <Badge key={rule.code} tone={rule.level === 'red' ? 'danger' : 'warning'}>
                      {rule.code === 'milestone_delay_red' ? '里程碑延期' : rule.code === 'critical_block_yellow' ? '关键阻塞' : '日报低'}
                    </Badge>
                  ))}
                </span>
                <span className={rowProgressClass}>
                  <ProgressBar
                    value={row.progress}
                    tone={row.lifecycle ? 'info' : LEVEL_TONE[row.level]}
                    className="flex-1"
                  />
                  <em className={rowProgressValueClass}>{row.progress}%</em>
                </span>
              </button>
              <div className={rowMetaClass}>
                {row.lifecycle ? (
                  <span>生命周期状态：{row.label}，不参与红黄绿统计</span>
                ) : (
                  <span>
                    预计完工 {row.earned?.forecastFinishDate || '-'}｜延期 {row.earned?.delayWorkdays ?? 0} 个工作日
                  </span>
                )}
                {row.notes ? (
                  <span className={rowNoteClass}>
                    应对：{row.notes.mitigation}
                  </span>
                ) : !row.lifecycle && row.level !== 'green' ? (
                  <span className={`${rowNoteClass} ${rowNoteMissingClass}`}>未填写偏差说明与应对措施</span>
                ) : null}
                <Link to={`/projects/${row.projectId}`} className={rowLinkClass}>
                  项目详情
                </Link>
              </div>
              {!row.lifecycle && expandedProject === row.projectId && (
                <div className={rowExpandClass}>
                  {healthMap[row.projectId] ? (
                    <HealthScoreCard
                      health={healthMap[row.projectId]}
                      onSaved={(next) => setHealthMap((prev) => ({ ...prev, [row.projectId]: next }))}
                      defaultExpanded
                    />
                  ) : (
                    <LoadingBlock label="正在加载解释…" />
                  )}
                </div>
              )}
            </article>
          ))}
          {!rows.length && !overview.loading && <EmptyState title="暂无进行中的项目" />}
        </div>
      </section>

      <section className="panel">
        <div className={panelHeadClass}>
          <h3 className={panelTitleClass}>资源负荷热力图</h3>
          <span className={mutedClass}>
            人员 × 周｜计划工时 ÷ 可用工时｜{resourceData ? Object.values(resourceData.bands).join('｜') : '加载中'}
            ｜按任务承担人统计，跨部门参与项目的人会同时计入两个部门的负荷
          </span>
        </div>
        {resources.loading && <LoadingBlock label="正在计算资源负荷…" />}
        {resources.error && <ErrorBlock message={resources.error} onRetry={resources.reload} />}
        {resourceData && (
          <>
            <div className={heatLegendClass}>
              <span className={heatKeyClass('idle')}>空闲</span>
              <span className={heatKeyClass('normal')}>正常</span>
              <span className={heatKeyClass('high')}>偏高</span>
              <span className={heatKeyClass('over')}>过载</span>
            </div>
            <div className={heatTableWrapClass}>
              <Table className={heatTableClass}>
                <TableHeader>
                  <TableRow>
                    <TableHead>成员</TableHead>
                    {resourceData.weeks.map((week) => (
                      <TableHead key={week.weekStart}>{week.label}</TableHead>
                    ))}
                    <TableHead>合计</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {resourceData.members.map((member) => (
                    <TableRow key={member.userName}>
                      <TableCell>
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => setExpandedMember(expandedMember === member.userName ? null : member.userName)}
                        >
                          {member.userName}
                        </button>
                      </TableCell>
                      {member.cells.map((cell) => (
                        <TableCell key={cell.weekStart}>
                          <HeatCell
                            cell={cell}
                            active={
                              expandedCell?.userName === member.userName && expandedCell?.weekStart === cell.weekStart
                            }
                            onClick={() =>
                              setExpandedCell(
                                expandedCell?.userName === member.userName && expandedCell?.weekStart === cell.weekStart
                                  ? null
                                  : { userName: member.userName, weekStart: cell.weekStart }
                              )
                            }
                          />
                        </TableCell>
                      ))}
                      <TableCell>
                        <div
                          className={`${heatTotalClass} ${
                            bandClass[
                              member.totalRatio >= 1.2
                                ? 'over'
                                : member.totalRatio >= 1
                                  ? 'high'
                                  : member.totalRatio >= 0.7
                                    ? 'normal'
                                    : 'idle'
                            ]
                          }`}
                        >
                          {Math.round(member.totalRatio * 100)}%
                        </div>
                        <em className={heatTotalMetaClass}>
                          {member.totalPlanned}/{member.totalAvailable}h
                        </em>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {selectedCell && (
              <div className={heatDetailClass}>
                <h4 className={heatDetailTitleClass}>
                  {selectedCell.member.userName}｜{selectedCell.cell.label}
                  <span className={mutedClass}>
                    计划 {selectedCell.cell.plannedHours}h / 可用 {selectedCell.cell.availableHours}h ={' '}
                    {Math.round(selectedCell.cell.ratio * 100)}%
                  </span>
                </h4>
                {selectedCell.cell.tasks.length ? (
                  <Table dense>
                    <TableHeader>
                      <TableRow>
                        <TableHead>项目</TableHead>
                        <TableHead>任务</TableHead>
                        <TableHead>本周计划</TableHead>
                        <TableHead>截止</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {selectedCell.cell.tasks.map((task) => (
                        <TableRow key={task.taskId}>
                          <TableCell>{task.projectCode}</TableCell>
                          <TableCell>{task.title}</TableCell>
                          <TableCell>{task.hours}h</TableCell>
                          <TableCell>{task.dueDate || '未排期'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <EmptyState title="本周无计划工时" />
                )}
                {selectedCell.cell.estimated && (
                  <p className={mutedClass}>部分任务缺计划日期，按项目周期/本周兜底分配并标记「估算」。</p>
                )}
              </div>
            )}
            {expandedMember && (
              <div className={heatDetailClass}>
                <h4 className={heatDetailTitleClass}>{expandedMember} 的周负荷</h4>
                <div className={memberBarsClass}>
                  {resourceData.members
                    .find((member) => member.userName === expandedMember)
                    ?.cells.map((cell) => (
                      <div key={cell.weekStart} className={memberBarRowClass}>
                        <span>{cell.label}</span>
                        <div
                          className={`${heatBarClass} ${bandClass[cell.band] || ''}`}
                          style={{ width: `${Math.min(100, (cell.ratio / maxRatio) * 100)}%` }}
                        />
                        <em className={memberBarValueClass}>
                          {Math.round(cell.ratio * 100)}%
                        </em>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <div className={twoColClass}>
        <section className="panel">
          <div className={panelHeadClass}>
            <h3 className={panelTitleClass}>工时投向</h3>
            <span className={mutedClass}>项目工作 / 非项目工作 / 计划外工作</span>
          </div>
          {effort.loading && <LoadingBlock label="正在汇总工时…" />}
          {effort.error && <ErrorBlock message={effort.error} onRetry={effort.reload} />}
          {effort.data && (
            <>
              <div className={effortTotalClass}>
                <div className={effortBarClass}>
                  <span
                    className={`${effortSegClass} ${effortSegToneClass.project}`}
                    style={{ width: `${effort.data.totals.projectRatio * 100}%` }}
                    title={`项目 ${ratioText(effort.data.totals.projectRatio)}`}
                  />
                  <span
                    className={`${effortSegClass} ${effortSegToneClass.nonProject}`}
                    style={{ width: `${effort.data.totals.nonProjectRatio * 100}%` }}
                    title={`非项目 ${ratioText(effort.data.totals.nonProjectRatio)}`}
                  />
                  <span
                    className={`${effortSegClass} ${effortSegToneClass.unplanned}`}
                    style={{ width: `${effort.data.totals.unplannedRatio * 100}%` }}
                    title={`计划外 ${ratioText(effort.data.totals.unplannedRatio)}`}
                  />
                </div>
                <div className={effortLegendClass}>
                  <span>项目 {ratioText(effort.data.totals.projectRatio)}（{effort.data.totals.projectHours}h）</span>
                  <span>非项目 {ratioText(effort.data.totals.nonProjectRatio)}（{effort.data.totals.nonProjectHours}h）</span>
                  <span>计划外 {ratioText(effort.data.totals.unplannedRatio)}（{effort.data.totals.unplannedHours}h）</span>
                  <strong className={effortTotalValueClass}>合计 {effort.data.totals.totalHours}h</strong>
                </div>
              </div>
              <Table className={effortTableClass}>
                <TableHeader>
                  <TableRow>
                    <TableHead>成员</TableHead>
                    <TableHead>项目</TableHead>
                    <TableHead>非项目</TableHead>
                    <TableHead>计划外</TableHead>
                    <TableHead>合计</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {effort.data.members.map((member) => (
                    <TableRow key={member.userName}>
                      <TableCell>{member.userName}</TableCell>
                      <TableCell>{member.projectHours}h</TableCell>
                      <TableCell>{member.nonProjectHours}h</TableCell>
                      <TableCell>{member.unplannedHours}h</TableCell>
                      <TableCell>{member.totalHours}h</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
        </section>

        <section className="panel">
          <div className={panelHeadClass}>
            <h3 className={panelTitleClass}>数据质量</h3>
            <span className={mutedClass}>近 {overview.data?.dataQuality.windowDays || 5} 个工作日</span>
          </div>
          <p className={`${mutedClass} mt-2 px-5`}>
            应报人规则与驾驶舱、人员与报表相同；本面板统计窗口为近 {overview.data?.dataQuality.windowDays || 5}{' '}
            个工作日（不是当天）。验收及时率按已决验收中 ≤ 阈值完成的比例计算。
          </p>
          {overview.data && (
            <>
              <div className={qualitySummaryClass}>
                <div className={qualityCardClass}>
                  <span className={qualityLabelClass}>近 {overview.data.dataQuality.windowDays} 个工作日提交率</span>
                  <strong className={qualityValueClass}>{ratioText(overview.data.dataQuality.submission.rate)}</strong>
                  <em className={qualityHintClass}>
                    {overview.data.dataQuality.submission.submitted}/{overview.data.dataQuality.submission.expected} 人日
                  </em>
                </div>
                <div className={qualityCardClass}>
                  <span className={qualityLabelClass}>验收及时率（≤{overview.data.dataQuality.acceptance.timelyDays} 工作日）</span>
                  <strong className={qualityValueClass}>{ratioText(overview.data.dataQuality.acceptance.rate)}</strong>
                  <em className={qualityHintClass}>
                    已决 {overview.data.dataQuality.acceptance.decided}｜超时待审 {overview.data.dataQuality.acceptance.overduePending}
                  </em>
                </div>
              </div>
              <Table className={effortTableClass}>
                <TableHeader>
                  <TableRow>
                    <TableHead>成员</TableHead>
                    <TableHead>提交</TableHead>
                    <TableHead>缺报日期</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {overview.data.dataQuality.submission.members.map((member) => (
                    <TableRow key={member.userName}>
                      <TableCell>{member.userName}</TableCell>
                      <TableCell>
                        {member.submittedDays}/{member.expectedDays}（{ratioText(member.rate)}）
                      </TableCell>
                      <TableCell className={mutedClass}>{member.missingDates.slice(0, 3).join('、') || '-'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {!!overview.data.dataQuality.acceptance.items.length && (
                <ul className={qualityOverdueClass}>
                  {overview.data.dataQuality.acceptance.items.map((item) => (
                    <li key={item.id}>
                      <Link to={item.link} className={qualityOverdueLinkClass}>{item.title}</Link>
                      <span className={qualityOverdueMetaClass}>等待 {item.waiting} 个工作日</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
      </div>

      <section className="panel">
        <div className={panelHeadClass}>
          <h3 className={panelTitleClass}>变更与风险清单</h3>
          <span className={mutedClass}>
            待审批基线变更 {overview.data?.changes.counts.baselineChanges || 0}｜临时任务{' '}
            {overview.data?.changes.counts.tempTasks || 0}｜未关闭预警 {overview.data?.changes.counts.alerts || 0}｜P0/P1 风险{' '}
            {overview.data?.changes.counts.issues || 0}
          </span>
        </div>
        {overview.data && (
          <div className={changesGridClass}>
            <div>
              <h4 className={changesTitleClass}>待审批变更</h4>
              {[...overview.data.changes.baselineChanges, ...overview.data.changes.tempTasks].length ? (
                <ul className={riskListClass}>
                  {overview.data.changes.baselineChanges.map((item) => (
                    <li key={`b-${item.id}`} className={riskItemClass}>
                      <Badge tone="warning">基线</Badge>
                      <Link to={item.link} className={riskLinkClass}>{item.projectCode}｜{item.reason}</Link>
                    </li>
                  ))}
                  {overview.data.changes.tempTasks.map((item) => (
                    <li key={`t-${item.id}`} className={riskItemClass}>
                      <Badge tone="info">临时任务</Badge>
                      <Link to={item.link} className={riskLinkClass}>
                        {item.projectCode}｜{item.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="无待审批变更" />
              )}
            </div>
            <div>
              <h4 className={changesTitleClass}>预警</h4>
              {overview.data.changes.alerts.length ? (
                <ul className={riskListClass}>
                  {overview.data.changes.alerts.slice(0, 8).map((item) => (
                    <li key={`a-${item.id}`} className={riskItemClass}>
                      <Badge tone={item.level === 'red' ? 'danger' : 'warning'}>{item.level === 'red' ? '红' : '黄'}</Badge>
                      <Link to={item.link} className={riskLinkClass}>{item.title}</Link>
                      <em className={riskMetaClass}>{item.lastAt?.slice(0, 10)}</em>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="无未关闭预警" />
              )}
            </div>
            <div>
              <h4 className={changesTitleClass}>P0/P1 风险</h4>
              {overview.data.changes.issues.length ? (
                <ul className={riskListClass}>
                  {overview.data.changes.issues.slice(0, 8).map((item) => (
                    <li key={`i-${item.id}`} className={riskItemClass}>
                      <Badge tone={item.severity === 'P0' ? 'danger' : 'warning'}>{item.severity}</Badge>
                      <Link to={item.link} className={riskLinkClass}>{item.title}</Link>
                      <em className={riskMetaClass}>
                        {item.projectCode || '-'}｜{item.owner}
                      </em>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="无 P0/P1 风险" />
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
