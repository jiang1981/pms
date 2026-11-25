import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Info } from 'lucide-react';
import { api } from '../lib/api';
import type { ProjectHealth } from '../lib/types';
import { AbbrText } from './MetricTip';
import { Badge, EmptyState } from './ui';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { useToast } from './Toast';

const LEVEL_LABEL: Record<string, string> = { green: '绿', yellow: '黄', red: '红' };
const LEVEL_TONE: Record<string, 'success' | 'warning' | 'danger'> = {
  green: 'success',
  yellow: 'warning',
  red: 'danger'
};

const cardClass = 'rounded-[14px] border border-[var(--line)] bg-[var(--surface)] shadow-[var(--shadow-sm)]';
const cardExpandedClass = 'shadow-[var(--shadow-card)]';
const cardHeadClass =
  'flex items-start justify-between gap-[14px] px-[18px] py-4 max-[721px]:flex-col';
const scoreBlockClass = 'flex min-w-0 items-center gap-[14px]';
const scoreClass =
  'inline-flex h-[58px] min-w-[78px] items-baseline justify-center gap-[2px] rounded-[12px] px-3 [font-family:var(--font-display)] text-[26px] font-[650] leading-[58px] max-[421px]:h-[50px] max-[421px]:min-w-[66px] max-[421px]:text-[22px] max-[421px]:leading-[50px]';
const scoreClassCompact =
  'h-[50px]! min-w-[72px]! text-[24px]! leading-[50px]!';
const scoreUnitClass = 'text-[11px] font-[500]';
const scoreToneClass: Record<string, string> = {
  green: 'bg-[var(--accent-50)] text-[color:var(--accent-700)]',
  yellow: 'bg-[var(--warning-50)] text-[color:var(--warning-700)]',
  red: 'bg-[var(--danger-50)] text-[color:var(--danger-700)]'
};
const headlineClass = 'flex flex-wrap items-center gap-[6px]';
const mutedClass = 'text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
const subClass = 'mt-[5px] text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
/* 等级行按逻辑块换行：块内 nowrap，窄屏最多断成「当日计算…」/「→ 暂生效…」两行，不会碎成单字 */
const levelLineClass = 'group/tip relative inline-flex flex-wrap items-center gap-x-[4px] gap-y-[2px]';
const levelChunkClass = 'inline-flex items-center gap-[3px] whitespace-nowrap';
const levelValueClass = 'text-[11px] font-[650] leading-[1.5]';
const levelToneTextClass: Record<string, string> = {
  green: 'text-[color:var(--accent-700)]',
  yellow: 'text-[color:var(--warning-700)]',
  red: 'text-[color:var(--danger-700)]'
};
const levelArrowClass = 'shrink-0 text-[color:var(--ink-400)]';
const levelTipClass = 'group/tip relative inline-flex items-center';
const levelTipButtonClass =
  'relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-0 bg-transparent p-0 text-[color:var(--ink-400)] transition-colors hover:text-[color:var(--ink-600)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-600)]';
/* 气泡从图标向左展开：图标恒在行尾，向左扩展不会越过视口右缘；whitespace-normal 抵消外层 nowrap，保证气泡内文字换行 */
const levelTipBubbleClass =
  'pointer-events-none absolute right-0 top-[calc(100%+6px)] z-30 w-[272px] max-w-[calc(100vw-130px)] whitespace-normal rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-[10px] py-[7px] text-left text-[length:var(--text-meta)] font-normal leading-[1.6] text-[color:var(--ink-600)] opacity-0 shadow-[var(--shadow-card)] transition-opacity duration-150 group-hover/tip:opacity-100 group-focus-within/tip:opacity-100';
const dimStripClass =
  'grid grid-cols-5 gap-2 px-[18px] pb-[14px] max-[721px]:grid-cols-2';
const dimChipClass =
  'flex flex-col gap-[2px] rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-[9px]';
const dimChipDisabledClass = 'border-dashed opacity-[0.72]';
const dimLabelClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const dimValueClass =
  '[font-family:var(--font-display)] text-[15px] font-[650] text-[color:var(--ink-900)]';
const dimWeightClass = 'not-italic text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const detailClass =
  'flex flex-col gap-4 border-t border-[var(--line)] px-[18px] pb-[18px] pt-4';
const detailTitleClass = 'mb-2 text-[11px] font-[650] text-[color:var(--ink-700)]';
const gridClass =
  'grid grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-[18px] max-[981px]:grid-cols-1';
const gridWideClass = 'grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-[18px] max-[981px]:grid-cols-1';
const tableWrapClass = 'overflow-x-auto';
/* 五维表前三列给足固定宽度：中文列在 auto 布局里会被压到单字宽，导致「数据可信度」断成两行 */
const dimColClass = 'w-[112px] whitespace-nowrap';
/* 得分独立成列：固定宽 + 右对齐 + 等宽数字，列内右侧留白在 base.css 里与权重拉开 */
const scoreColClass = 'w-[64px] whitespace-nowrap text-right tabular-nums';
const scoreValueClass =
  '[font-family:var(--font-display)] text-[12px] font-[650] tabular-nums text-[color:var(--ink-900)]';
const weightColClass = 'w-[60px] whitespace-nowrap text-right tabular-nums';
const weightValueClass = 'text-[length:var(--text-meta)] tabular-nums text-[color:var(--ink-500)]';
const drillClass = 'mt-[5px] flex flex-wrap gap-[6px]';
const drillLinkClass =
  'rounded-[5px] border border-[var(--line)] bg-[var(--surface-soft)] px-[6px] py-px text-[length:var(--text-meta)] text-[color:var(--accent-600)] no-underline hover:border-[var(--accent-200)] hover:bg-[var(--accent-50)]';
const deductionsClass = 'm-0 flex list-none flex-col gap-2 p-0 [counter-reset:deduction]';
/* 序号独占左侧一列，正文全部从第二列起排：不再用 float，避免说明与引用标签绕着圆点错行 */
const deductionItemClass =
  'grid grid-cols-[17px_minmax(0,1fr)] gap-x-2 gap-y-[5px] rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-[11px] py-[9px] [counter-increment:deduction] before:col-start-1 before:row-start-1 before:inline-flex before:h-[17px] before:w-[17px] before:items-center before:justify-center before:rounded-full before:bg-[var(--danger-50)] before:text-[length:var(--text-meta)] before:font-[650] before:text-[color:var(--danger-700)] before:content-[counter(deduction)] [&>*]:col-start-2';
const deductionHeadClass = 'flex items-center justify-between gap-2';
const deductionNameClass = 'text-[11px] text-[color:var(--ink-800)]';
const deductionValueClass =
  'shrink-0 whitespace-nowrap text-[length:var(--text-meta)] font-[600] text-[color:var(--danger-700)]';
const rulesClass = 'm-0 flex list-none flex-col gap-[6px] p-0';
const ruleItemClass =
  'flex flex-wrap items-center gap-[7px] rounded-[8px] border border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-2 text-[length:var(--text-meta)] text-[color:var(--ink-600)]';
const ruleItemRedClass = 'border-[var(--danger-100)] bg-[var(--danger-50)]';
const ruleItemYellowClass = 'border-[var(--warning-100)] bg-[var(--warning-50)]';
const ruleDetailClass = 'min-w-[120px] flex-1 not-italic text-[color:var(--ink-500)]';
const ruleLinkClass = 'text-[length:var(--text-meta)] text-[color:var(--accent-600)]';
const trendClass = 'flex h-[92px] items-end gap-[5px] px-[2px] pt-[6px]';
const trendBarClass =
  'relative min-w-3 flex-1 rounded-t-[4px] opacity-[0.85]';
const trendBarTone: Record<string, string> = {
  green: 'bg-[var(--accent-200)]',
  yellow: 'border border-[var(--warning-500)] bg-[var(--warning-100)]',
  red: 'border border-[var(--danger-500)] bg-[var(--danger-100)]'
};
const trendValueClass =
  'absolute -top-[14px] left-1/2 -translate-x-1/2 whitespace-nowrap text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const noteLineClass = 'mt-[10px]';
const configListClass = 'flex max-h-[150px] flex-col gap-1 overflow-auto';
const configRowClass =
  'flex items-baseline justify-between gap-[10px] rounded-[6px] bg-[var(--surface-soft)] px-[7px] py-1';
const configLabelClass = 'whitespace-nowrap text-[length:var(--text-meta)] text-[color:var(--ink-600)]';
const configValueClass =
  'text-right text-[length:var(--text-meta)] text-[color:var(--ink-500)] [font-family:ui-monospace,SFMono-Regular,Menlo,monospace]';
const noteFormClass =
  'grid grid-cols-2 gap-x-[14px] gap-y-[10px] rounded-[11px] border border-[var(--warning-100)] bg-[var(--warning-50)] p-[14px] max-[981px]:grid-cols-1';
const noteFormTitleClass =
  'col-span-full m-0 text-[11px] font-[650] text-[color:var(--warning-700)]';
const noteFieldClass = 'flex flex-col gap-[5px]';
const noteFieldLabelClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-600)]';
const noteTextareaClass =
  'min-h-[58px] resize-y rounded-[8px]! px-[9px]! py-[7px]! text-[11px]! leading-[1.6]';
const noteActionsClass = 'col-span-full flex items-center justify-between gap-3';
const triggeredClass =
  'flex flex-wrap items-start gap-[6px] [&>.badge]:h-auto [&>.badge]:min-h-[23px] [&>.badge]:py-[2px] [&>.badge]:text-left [&>.badge]:leading-[1.5] [&>.badge]:whitespace-normal';

function formatScore(value: number | null | undefined) {
  return value == null ? '-' : Number(value).toFixed(1);
}

function TrendBars({ points }: { points: ProjectHealth['trend'] }) {
  if (!points.length) return <span className={mutedClass}>暂无历史</span>;
  const max = Math.max(100, ...points.map((point) => point.score));
  return (
    <div className={trendClass} aria-label="健康度趋势">
      {points.map((point) => (
        <div
          key={point.date}
          className={`${trendBarClass} ${trendBarTone[point.level] || ''}`}
          style={{ height: `${Math.max(8, (point.score / max) * 100)}%` }}
          title={`${point.date}｜${formatScore(point.score)} 分｜${LEVEL_LABEL[point.level] || point.level}`}
        >
          <span className={trendValueClass}>{formatScore(point.score)}</span>
        </div>
      ))}
    </div>
  );
}

export function HealthScoreCard({
  health,
  onSaved,
  defaultExpanded = false,
  compact = false,
  bare = false
}: {
  health: ProjectHealth;
  onSaved?: (next: ProjectHealth) => void;
  defaultExpanded?: boolean;
  /** 项目概览首屏用：收起五维条，维度拆解仍可在「展开解释」中查看 */
  compact?: boolean;
  /** 嵌入其他面板时去掉自身卡片外框与内边距 */
  bare?: boolean;
}) {
  const { toast } = useToast();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [deviation, setDeviation] = useState(health.notes?.deviation || '');
  const [mitigation, setMitigation] = useState(health.notes?.mitigation || '');
  const [saving, setSaving] = useState(false);

  const triggeredRules = useMemo(
    () => (health.forcedRules || []).filter((rule) => rule.triggered),
    [health.forcedRules]
  );

  /* 防抖天数取自后端规则配置，文案里的「需连续 N 个工作日」与计算一致 */
  const stabilizeWorkdays = health.rules.stabilizeWorkdays || 2;
  const stabilizeTip = `健康度每日重算：「当日计算」是今天按五维数据算出的等级，「生效」是页面实际采用的等级。等级变化要连续 ${stabilizeWorkdays} 个工作日保持才切换，避免单日波动让颜色反复；今天刚变化、还没满 ${stabilizeWorkdays} 天时两者会不一致。`;

  async function saveNote() {
    setSaving(true);
    try {
      const result = await api.saveHealthNote(health.projectId, { deviation, mitigation });
      toast('偏差说明已保存', 'success');
      onSaved?.(result.health);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={`${bare ? '' : cardClass} ${expanded && !bare ? cardExpandedClass : ''} ${expanded && !health.lifecycle ? 'health-expanded' : ''}`}>
      <div className={`${cardHeadClass}${compact ? ' py-3!' : ''}${bare ? ' px-0! py-0!' : ''}`}>
        <div className={scoreBlockClass}>
          <div className={`${scoreClass} ${compact ? scoreClassCompact : ''} ${scoreToneClass[health.level] || ''}`}>
            {formatScore(health.score)}
            <span className={scoreUnitClass}>分</span>
          </div>
          <div>
            <div className={headlineClass}>
              <Badge tone={LEVEL_TONE[health.level]} dot>
                {health.label}
              </Badge>
              <span className={levelLineClass}>
                {health.lifecycle ? (
                  <span className={`${levelChunkClass} ${mutedClass}`}>生命周期状态，不参与五维评分</span>
                ) : (
                  <>
                    <span className={levelChunkClass}>
                      <span className={mutedClass}>当日计算</span>
                      <b className={`${levelValueClass} ${levelToneTextClass[health.rawLevel] || ''}`}>
                        {LEVEL_LABEL[health.rawLevel]}
                      </b>
                      <span className={mutedClass}>（{formatScore(health.score)} 分）</span>
                    </span>
                    {health.level === health.rawLevel ? (
                      <span className={levelChunkClass}>
                        <span className={mutedClass}>已生效</span>
                        <span className={levelTipClass}>
                          <button type="button" className={levelTipButtonClass} aria-label={stabilizeTip}>
                            <Info size={11} aria-hidden="true" />
                          </button>
                          <span role="tooltip" aria-hidden="true" className={levelTipBubbleClass}>
                            {stabilizeTip}
                          </span>
                        </span>
                      </span>
                    ) : (
                      <span className={levelChunkClass}>
                        <ArrowRight size={11} aria-hidden="true" className={levelArrowClass} />
                        <span className={mutedClass}>暂生效</span>
                        <b className={`${levelValueClass} ${levelToneTextClass[health.level] || ''}`}>
                          {LEVEL_LABEL[health.level]}
                        </b>
                        <span className={mutedClass}>（需连续 {stabilizeWorkdays} 个工作日）</span>
                        <span className={levelTipClass}>
                          <button type="button" className={levelTipButtonClass} aria-label={stabilizeTip}>
                            <Info size={11} aria-hidden="true" />
                          </button>
                          <span role="tooltip" aria-hidden="true" className={levelTipBubbleClass}>
                            {stabilizeTip}
                          </span>
                        </span>
                      </span>
                    )}
                  </>
                )}
              </span>
              {health.dataLow && <Badge tone="warning">数据可信度低</Badge>}
              {health.notesMissing && <Badge tone="danger">缺偏差说明</Badge>}
            </div>
            <div className={subClass}>
              {health.lifecycle ? (
                <span>
                  {health.date}｜项目已进入「{health.label}」，健康度按生命周期展示，不再计算偏差说明。
                </span>
              ) : (
                <span>
                  {health.date}
                  {health.rules.pvDisabled ? (
                    <AbbrText
                      text={`｜PV 占比 ${(health.rules.pvRatio * 100).toFixed(1)}%，SPI/CPI 不参与评分`}
                    />
                  ) : (
                    ''
                  )}
                </span>
              )}
            </div>
          </div>
        </div>
        {!health.lifecycle && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起解释' : '展开解释'}
          </button>
        )}
      </div>

      {!health.lifecycle && !compact && (
        <div className={dimStripClass}>
          {health.dimensions.map((dim) => (
            <div
              key={dim.key}
              className={`${dimChipClass} ${dim.enabled ? '' : dimChipDisabledClass}`}
            >
              <span className={dimLabelClass}>
                <AbbrText text={dim.label} />
              </span>
              <strong className={dimValueClass}>{dim.enabled ? dim.score : '不计分'}</strong>
              <em className={dimWeightClass}>权重 {dim.effectiveWeight}%</em>
            </div>
          ))}
        </div>
      )}

      {expanded && !health.lifecycle && (
        <div className={detailClass}>
          <div>
            <h4 className={detailTitleClass}>五维拆解</h4>
            <div className={`${tableWrapClass} health-dim-table`}>
              <Table dense>
                <TableHeader>
                  <TableRow>
                    <TableHead className={dimColClass}>维度</TableHead>
                    <TableHead className={scoreColClass}>得分</TableHead>
                    <TableHead className={weightColClass}>权重</TableHead>
                    <TableHead>计算依据</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {health.dimensions.map((dim) => (
                    <TableRow key={dim.key}>
                      <TableCell className={dimColClass}>
                        <AbbrText text={dim.label} />
                      </TableCell>
                      <TableCell className={scoreColClass}>
                        <strong className={scoreValueClass}>{dim.enabled ? dim.score : '不参与'}</strong>
                      </TableCell>
                      <TableCell className={weightColClass}>
                        <span className={weightValueClass}>{dim.effectiveWeight}%</span>
                      </TableCell>
                      <TableCell>
                        <div>
                          <AbbrText text={dim.valueLabel} />
                        </div>
                        <div className={mutedClass}>
                          <AbbrText text={dim.reason} />
                        </div>
                        {!!dim.drill.length && (
                          <div className={drillClass}>
                            {dim.drill.slice(0, 4).map((item) => (
                              <Link key={`${item.type}-${item.id}`} to={item.link} className={drillLinkClass}>
                                {item.type === 'task' ? '任务' : item.type === 'member' ? '成员' : item.type === 'report' ? '日报' : item.type === 'issue' ? '风险' : '项目'}：
                                {item.title}
                              </Link>
                            ))}
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>

          <div className={gridClass}>
            <div>
              <h4 className={detailTitleClass}>扣分 TOP3</h4>
              {health.deductions.length ? (
                <ol className={deductionsClass}>
                  {health.deductions.map((item) => (
                    <li key={item.dimension} className={deductionItemClass}>
                      <div className={deductionHeadClass}>
                        <strong className={deductionNameClass}>
                          <AbbrText text={item.dimensionLabel} />
                        </strong>
                        <span className={deductionValueClass}>-{item.points} 分</span>
                      </div>
                      <div className={mutedClass}>
                        <AbbrText text={item.reason} />
                      </div>
                      {!!item.drill.length && (
                        <div className={drillClass}>
                          {item.drill.slice(0, 3).map((drill) => (
                            <Link key={`${drill.type}-${drill.id}`} to={drill.link} className={drillLinkClass}>
                              {drill.title}
                            </Link>
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              ) : (
                <EmptyState title="没有扣分项" description="五维均为满分或未参与评分" />
              )}

              <h4 className={detailTitleClass}>强制规则</h4>
              <ul className={rulesClass}>
                {health.forcedRules.map((rule) => (
                  <li
                    key={rule.code}
                    className={`${ruleItemClass} ${
                      rule.triggered
                        ? rule.level === 'red'
                          ? ruleItemRedClass
                          : rule.level === 'yellow'
                            ? ruleItemYellowClass
                            : ''
                        : ''
                    }`}
                  >
                    <Badge tone={rule.triggered ? (rule.level === 'red' ? 'danger' : rule.level === 'yellow' ? 'warning' : 'neutral') : 'neutral'}>
                      {rule.triggered ? '已触发' : '未触发'}
                    </Badge>
                    <span>{rule.label}</span>
                    <em className={ruleDetailClass}>{rule.detail}</em>
                    {rule.triggered && rule.link && (
                      <Link to={rule.link} className={ruleLinkClass}>
                        查看
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className={gridWideClass}>
            <div>
              <h4 className={detailTitleClass}>近 10 次趋势</h4>
              <TrendBars points={health.trend} />
              <p className={`${mutedClass} ${noteLineClass}`}>
                防抖：需连续 {health.rules.stabilizeWorkdays} 个工作日满足才变色；阈值绿 ≥{health.rules.green}、黄 ≥
                {health.rules.yellow}。
              </p>
            </div>
            <div>
              <h4 className={detailTitleClass}>规则与配置（appConfig）</h4>
              <div className={configListClass}>
                {health.rules.configs.map((item) => (
                  <div key={item.key} className={configRowClass}>
                    <span className={configLabelClass}>
                      <AbbrText text={item.label} />
                    </span>
                    <code className={configValueClass}>
                      {item.key}={JSON.stringify(item.value)}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {health.notesRequired && (
            <div className={noteFormClass}>
              <h4 className={noteFormTitleClass}>偏差说明与应对措施（黄/红项目必填）</h4>
              <label className={noteFieldClass}>
                <span className={noteFieldLabelClass}>偏差说明</span>
                <textarea
                  className={noteTextareaClass}
                  value={deviation}
                  onChange={(event) => setDeviation(event.target.value)}
                  placeholder="说明与计划的偏差、影响范围"
                  rows={2}
                />
              </label>
              <label className={noteFieldClass}>
                <span className={noteFieldLabelClass}>应对措施</span>
                <textarea
                  className={noteTextareaClass}
                  value={mitigation}
                  onChange={(event) => setMitigation(event.target.value)}
                  placeholder="责任人、完成时间、纠偏动作"
                  rows={2}
                />
              </label>
              <div className={noteActionsClass}>
                <span className={mutedClass}>
                  {health.notes ? `最近更新：${health.notes.updatedBy} ${health.notes.updatedAt?.slice(0, 16).replace('T', ' ')}` : '尚未填写'}
                </span>
                <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={saveNote}>
                  {saving ? '保存中…' : '保存说明'}
                </button>
              </div>
            </div>
          )}

          <div className={triggeredClass}>
            {triggeredRules.length ? (
              triggeredRules.map((rule) => (
                <Badge key={rule.code} tone={rule.level === 'red' ? 'danger' : 'warning'}>
                  {rule.label}：{rule.detail}
                </Badge>
              ))
            ) : (
              <span className={mutedClass}>未触发强制规则</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
