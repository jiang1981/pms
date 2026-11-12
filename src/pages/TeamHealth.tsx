import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import type { HealthOverviewRow, ProjectHealth, ResourceLoadCell } from '../lib/types';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader, ProgressBar } from '../components/ui';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { HealthScoreCard } from '../components/HealthScoreCard';
import './stage3.css';

const LEVEL_TONE = { green: 'accent', yellow: 'warning', red: 'danger' } as const;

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
      className={`heat-cell band-${cell.band} ${active ? 'is-active' : ''}`}
      onClick={onClick}
      title={`计划 ${cell.plannedHours}h / 可用 ${cell.availableHours}h（${Math.round(cell.ratio * 100)}%）`}
    >
      <strong>{cell.plannedHours > 0 ? `${Math.round(cell.ratio * 100)}%` : '-'}</strong>
      <span>
        {cell.plannedHours}/{cell.availableHours}h
      </span>
      {cell.estimated && <em>估算</em>}
    </button>
  );
}

export default function TeamHealth() {
  const [date, setDate] = useState(today());
  const [healthMap, setHealthMap] = useState<Record<number, ProjectHealth>>({});
  const [expandedProject, setExpandedProject] = useState<number | null>(null);
  const [expandedCell, setExpandedCell] = useState<{ userName: string; weekStart: string } | null>(null);
  const [expandedMember, setExpandedMember] = useState<string | null>(null);

  const overview = useApi(() => api.getManagementOverview(date), [date]);
  const resources = useApi(
    () => api.getResourceLoad({ from: date, to: shift(date, 27) }),
    [date]
  );
  const effort = useApi(() => api.getEffortMix({ from: shift(date, -29), to: date }), [date]);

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
    <div className="page page-stage3">
      <PageHeader
        title="健康与负荷"
        description="五维健康度、资源负荷、工时投向、变更风险与数据质量；红色项目置顶并要求填写应对措施。"
        actions={
          <div className="stage3-head-actions">
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => overview.reload()}>
              刷新
            </button>
          </div>
        }
      />

      {overview.loading && <LoadingBlock label="正在计算团队健康度…" />}
      {overview.error && <ErrorBlock message={overview.error} onRetry={overview.reload} />}

      {summary && (
        <div className="stage3-summary">
          <div className="stage3-summary-card">
            <span>项目</span>
            <strong>{summary.total}</strong>
            <em>含暂停/收尾 {summary.lifecycle}</em>
          </div>
          <div className="stage3-summary-card tone-danger">
            <span>红</span>
            <strong>{summary.red}</strong>
          </div>
          <div className="stage3-summary-card tone-warning">
            <span>黄</span>
            <strong>{summary.yellow}</strong>
          </div>
          <div className="stage3-summary-card tone-success">
            <span>绿</span>
            <strong>{summary.green}</strong>
          </div>
          <div className="stage3-summary-card">
            <span>缺偏差说明</span>
            <strong>{summary.notesMissing}</strong>
          </div>
          <div className="stage3-summary-card">
            <span>数据可信度低</span>
            <strong>{summary.dataLow}</strong>
          </div>
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <h3>团队健康矩阵</h3>
          <span className="muted">红色置顶，同色按得分升序；分数可展开到维度与扣分项。</span>
        </div>
        <div className="health-matrix">
          {rows.map((row) => (
            <article
              key={row.projectId}
              className={`health-row ${row.lifecycle ? 'is-lifecycle' : `level-${row.level}`}`}
            >
              <button type="button" className="health-row-main" onClick={() => toggleProject(row)}>
                <span className={`health-row-score ${row.lifecycle ? 'is-lifecycle' : `level-${row.level}`}`}>
                  {row.lifecycle ? '—' : row.score.toFixed(1)}
                </span>
                <span className="health-row-title">
                  <strong>{row.name}</strong>
                  <em>
                    {row.code}｜{row.owner}｜{row.label}
                  </em>
                </span>
                <span className="health-row-dims">
                  {row.dimensions.map((dim) => (
                    <em key={dim.key} className={dim.enabled ? '' : 'is-disabled'}>
                      {dim.label.slice(0, 2)} {dim.enabled ? dim.score : '-'}
                    </em>
                  ))}
                </span>
                <span className="health-row-flags">
                  {row.pendingChange && <Badge tone="info">待变色</Badge>}
                  {row.dataLow && <Badge tone="warning">数据低</Badge>}
                  {row.notesMissing && <Badge tone="danger">缺说明</Badge>}
                  {row.forcedRules.map((rule) => (
                    <Badge key={rule.code} tone={rule.level === 'red' ? 'danger' : 'warning'}>
                      {rule.code === 'milestone_delay_red' ? '里程碑延期' : rule.code === 'critical_block_yellow' ? '关键阻塞' : '日报低'}
                    </Badge>
                  ))}
                </span>
                <span className="health-row-progress">
                  <ProgressBar value={row.progress} tone={row.lifecycle ? 'info' : LEVEL_TONE[row.level]} />
                  <em>{row.progress}%</em>
                </span>
              </button>
              <div className="health-row-meta">
                {row.lifecycle ? (
                  <span>生命周期状态：{row.label}，不参与红黄绿统计</span>
                ) : (
                  <span>
                    预计完工 {row.earned?.forecastFinishDate || '-'}｜延期 {row.earned?.delayWorkdays ?? 0} 个工作日
                  </span>
                )}
                {row.notes ? (
                  <span className="health-row-note">
                    应对：{row.notes.mitigation}
                  </span>
                ) : !row.lifecycle && row.level !== 'green' ? (
                  <span className="health-row-note is-missing">未填写偏差说明与应对措施</span>
                ) : null}
                <Link to={`/projects/${row.projectId}/cockpit`} className="link">
                  驾驶舱
                </Link>
              </div>
              {!row.lifecycle && expandedProject === row.projectId && (
                <div className="health-row-expand">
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
        <div className="panel-head">
          <h3>资源负荷热力图</h3>
          <span className="muted">
            人员 × 周｜计划工时 ÷ 可用工时｜{resourceData ? Object.values(resourceData.bands).join('｜') : '加载中'}
          </span>
        </div>
        {resources.loading && <LoadingBlock label="正在计算资源负荷…" />}
        {resources.error && <ErrorBlock message={resources.error} onRetry={resources.reload} />}
        {resourceData && (
          <>
            <div className="heat-legend">
              <span className="heat-key band-idle">空闲</span>
              <span className="heat-key band-normal">正常</span>
              <span className="heat-key band-high">偏高</span>
              <span className="heat-key band-over">过载</span>
            </div>
            <div className="heat-table-wrap">
              <Table className="heat-table">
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
                        <div className={`heat-total band-${member.totalRatio >= 1.2 ? 'over' : member.totalRatio >= 1 ? 'high' : member.totalRatio >= 0.7 ? 'normal' : 'idle'}`}>
                          {Math.round(member.totalRatio * 100)}%
                        </div>
                        <em className="muted">
                          {member.totalPlanned}/{member.totalAvailable}h
                        </em>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {selectedCell && (
              <div className="heat-detail">
                <h4>
                  {selectedCell.member.userName}｜{selectedCell.cell.label}
                  <span className="muted">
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
                  <p className="muted">部分任务缺计划日期，按项目周期/本周兜底分配并标记「估算」。</p>
                )}
              </div>
            )}
            {expandedMember && (
              <div className="heat-detail">
                <h4>{expandedMember} 的周负荷</h4>
                <div className="heat-member-bars">
                  {resourceData.members
                    .find((member) => member.userName === expandedMember)
                    ?.cells.map((cell) => (
                      <div key={cell.weekStart}>
                        <span>{cell.label}</span>
                        <div className={`heat-bar band-${cell.band}`} style={{ width: `${Math.min(100, (cell.ratio / maxRatio) * 100)}%` }} />
                        <em>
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

      <div className="stage3-two-col">
        <section className="panel">
          <div className="panel-head">
            <h3>工时投向</h3>
            <span className="muted">项目工作 / 非项目工作 / 计划外工作</span>
          </div>
          {effort.loading && <LoadingBlock label="正在汇总工时…" />}
          {effort.error && <ErrorBlock message={effort.error} onRetry={effort.reload} />}
          {effort.data && (
            <>
              <div className="effort-total">
                <div className="effort-bar">
                  <span
                    className="effort-seg project"
                    style={{ width: `${effort.data.totals.projectRatio * 100}%` }}
                    title={`项目 ${ratioText(effort.data.totals.projectRatio)}`}
                  />
                  <span
                    className="effort-seg non-project"
                    style={{ width: `${effort.data.totals.nonProjectRatio * 100}%` }}
                    title={`非项目 ${ratioText(effort.data.totals.nonProjectRatio)}`}
                  />
                  <span
                    className="effort-seg unplanned"
                    style={{ width: `${effort.data.totals.unplannedRatio * 100}%` }}
                    title={`计划外 ${ratioText(effort.data.totals.unplannedRatio)}`}
                  />
                </div>
                <div className="effort-legend">
                  <span>项目 {ratioText(effort.data.totals.projectRatio)}（{effort.data.totals.projectHours}h）</span>
                  <span>非项目 {ratioText(effort.data.totals.nonProjectRatio)}（{effort.data.totals.nonProjectHours}h）</span>
                  <span>计划外 {ratioText(effort.data.totals.unplannedRatio)}（{effort.data.totals.unplannedHours}h）</span>
                  <strong>合计 {effort.data.totals.totalHours}h</strong>
                </div>
              </div>
              <Table className="mb-[14px] [&_th]:px-[20px] [&_th]:py-[6px] [&_td]:px-[20px] [&_td]:py-[6px]">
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
          <div className="panel-head">
            <h3>数据质量</h3>
            <span className="muted">
              近 {overview.data?.dataQuality.windowDays || 5} 个工作日提交率与验收及时率
            </span>
          </div>
          {overview.data && (
            <>
              <div className="quality-summary">
                <div>
                  <span>日报提交率</span>
                  <strong>{ratioText(overview.data.dataQuality.submission.rate)}</strong>
                  <em>
                    {overview.data.dataQuality.submission.submitted}/{overview.data.dataQuality.submission.expected} 人日
                  </em>
                </div>
                <div>
                  <span>验收及时率（≤{overview.data.dataQuality.acceptance.timelyDays} 工作日）</span>
                  <strong>{ratioText(overview.data.dataQuality.acceptance.rate)}</strong>
                  <em>
                    已决 {overview.data.dataQuality.acceptance.decided}｜超时待审 {overview.data.dataQuality.acceptance.overduePending}
                  </em>
                </div>
              </div>
              <Table className="mb-[14px] [&_th]:px-[20px] [&_th]:py-[6px] [&_td]:px-[20px] [&_td]:py-[6px]">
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
                      <TableCell className="muted">{member.missingDates.slice(0, 3).join('、') || '-'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {!!overview.data.dataQuality.acceptance.items.length && (
                <ul className="quality-overdue">
                  {overview.data.dataQuality.acceptance.items.map((item) => (
                    <li key={item.id}>
                      <Link to={item.link}>{item.title}</Link>
                      <span>等待 {item.waiting} 个工作日</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h3>变更与风险清单</h3>
          <span className="muted">
            待审批基线变更 {overview.data?.changes.counts.baselineChanges || 0}｜临时任务{' '}
            {overview.data?.changes.counts.tempTasks || 0}｜未关闭预警 {overview.data?.changes.counts.alerts || 0}｜P0/P1 风险{' '}
            {overview.data?.changes.counts.issues || 0}
          </span>
        </div>
        {overview.data && (
          <div className="changes-grid">
            <div>
              <h4>待审批变更</h4>
              {[...overview.data.changes.baselineChanges, ...overview.data.changes.tempTasks].length ? (
                <ul className="risk-list">
                  {overview.data.changes.baselineChanges.map((item) => (
                    <li key={`b-${item.id}`}>
                      <Badge tone="warning">基线</Badge>
                      <Link to={item.link}>{item.projectCode}｜{item.reason}</Link>
                    </li>
                  ))}
                  {overview.data.changes.tempTasks.map((item) => (
                    <li key={`t-${item.id}`}>
                      <Badge tone="info">临时任务</Badge>
                      <Link to={item.link}>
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
              <h4>预警</h4>
              {overview.data.changes.alerts.length ? (
                <ul className="risk-list">
                  {overview.data.changes.alerts.slice(0, 8).map((item) => (
                    <li key={`a-${item.id}`}>
                      <Badge tone={item.level === 'red' ? 'danger' : 'warning'}>{item.level === 'red' ? '红' : '黄'}</Badge>
                      <Link to={item.link}>{item.title}</Link>
                      <em className="muted">{item.lastAt?.slice(0, 10)}</em>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="无未关闭预警" />
              )}
            </div>
            <div>
              <h4>P0/P1 风险</h4>
              {overview.data.changes.issues.length ? (
                <ul className="risk-list">
                  {overview.data.changes.issues.slice(0, 8).map((item) => (
                    <li key={`i-${item.id}`}>
                      <Badge tone={item.severity === 'P0' ? 'danger' : 'warning'}>{item.severity}</Badge>
                      <Link to={item.link}>{item.title}</Link>
                      <em className="muted">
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
