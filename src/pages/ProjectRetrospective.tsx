import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Copy, Download, Printer } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useToast } from '../components/Toast';
import { Badge, ErrorBlock, LoadingBlock, PageHeader } from '../components/ui';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import './stage4.css';

const headActionsClass = 'inline-flex items-center gap-2';
const summaryGridClass =
  'grid grid-cols-6 gap-3 max-[1181px]:grid-cols-3 max-[721px]:grid-cols-2';
const summaryCardClass =
  'flex flex-col gap-[6px] rounded-[12px] border border-[var(--line)] bg-[var(--surface)] px-4 py-[14px] shadow-[var(--shadow-sm)] [&>em]:text-[length:var(--text-meta)] [&>em]:not-italic [&>em]:text-[color:var(--ink-400)] [&>span]:text-[length:var(--text-meta)] [&>span]:text-[color:var(--ink-500)] [&>strong]:[font-family:var(--font-display)] [&>strong]:text-[22px] [&>strong]:font-[650] [&>strong]:leading-none [&>strong]:text-[color:var(--ink-900)]';
const panelHeadClass =
  'panel-head flex items-start justify-between gap-[14px] border-b border-[var(--line)] px-5 py-[18px]';
const panelTitleClass =
  'm-0 [font-family:var(--font-display)] text-[13.5px] font-[650] tracking-[-0.01em] text-[color:var(--ink-900)]';
const mutedClass = 'text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';

function pct(value: number | null | undefined) {
  if (value == null) return '—';
  return `${Math.round(value * 100)}%`;
}

export default function ProjectRetrospective() {
  const { id } = useParams();
  const projectId = Number(id);
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const result = useApi(() => api.getProjectRetrospective(projectId), [projectId]);
  const data = result.data?.retrospective;

  async function copyMarkdown() {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(data.markdown);
      setCopied(true);
      toast('复盘 Markdown 已复制');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('复制失败，请手动选择文本', 'error');
    }
  }

  return (
    <div className="page page-stage4 stage4-retro flex flex-col gap-4">
      <PageHeader
        title={data ? `${data.project.name} · 结项复盘` : '结项复盘'}
        description={data ? `${data.project.code}｜负责人 ${data.project.owner}｜生成于 ${data.asOf}` : '汇总偏差、变更、工时投向与质量数据'}
        actions={
          <div className={headActionsClass}>
            <Link className="btn btn-ghost btn-sm" to={`/projects/${projectId}`}>
              <ArrowLeft size={15} /> 返回项目
            </Link>
            <a className="btn btn-ghost btn-sm" href={`/api/projects/${projectId}/retrospective?format=markdown`} target="_blank" rel="noreferrer">
              <Download size={15} /> Markdown
            </a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => window.print()}>
              <Printer size={15} /> 打印
            </button>
          </div>
        }
      />

      {result.loading && <LoadingBlock label="正在汇总复盘数据…" />}
      {result.error && <ErrorBlock message={result.error} onRetry={result.reload} />}

      {data && (
        <>
          <div className={summaryGridClass}>
            <div className={summaryCardClass}>
              <span>BAC / AC / EAC</span>
              <strong>
                {data.cost.bac}h / {data.cost.ac}h / {data.cost.eac}h
              </strong>
              <em>VAC {data.cost.vac}h</em>
            </div>
            <div className={summaryCardClass}>
              <span>SPI / CPI</span>
              <strong>
                {data.cost.spi ?? '—'} / {data.cost.cpi ?? '—'}
              </strong>
              <em>{data.cost.scoreEnabled ? `完成率 ${pct(data.cost.percentComplete)}` : 'PV 不足 10%，不参与评分'}</em>
            </div>
            <div className={summaryCardClass}>
              <span>工期偏差</span>
              <strong>{data.schedule.delayWorkdays} 个工作日</strong>
              <em>
                基线 {data.schedule.baselineFinishDate || '未锁定'} → 预测 {data.schedule.forecastFinishDate || '—'}
              </em>
            </div>
            <div className={summaryCardClass}>
              <span>验收一次通过率</span>
              <strong>{pct(data.acceptance.firstPassRate)}</strong>
              <em>
                通过 {data.acceptance.approved} / 退回 {data.acceptance.returned}，平均等待{' '}
                {data.acceptance.averageWaitWorkdays ?? '—'} 个工作日
              </em>
            </div>
          </div>

          <section className="panel stage4-panel">
            <header className={panelHeadClass}>
              <h3 className={panelTitleClass}>任务偏差 Top {data.variance.topTasks.length}</h3>
              <span className={mutedClass}>{data.variance.note}</span>
            </header>
            {data.variance.topTasks.length ? (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>任务</TableHead>
                      <TableHead>负责人</TableHead>
                      <TableHead>基线 BAC</TableHead>
                      <TableHead>实际/预测</TableHead>
                      <TableHead>偏差</TableHead>
                      <TableHead>偏差率</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.variance.topTasks.map((row) => (
                      <TableRow key={row.taskId}>
                        <TableCell>{row.title}</TableCell>
                        <TableCell>{row.owner || '—'}</TableCell>
                        <TableCell>{row.baselineBacHours}h</TableCell>
                        <TableCell>{row.actualHours}h</TableCell>
                        <TableCell className={row.deltaHours > 0 ? 'text-danger' : row.deltaHours < 0 ? 'text-success' : ''}>
                          {row.deltaHours > 0 ? '+' : ''}
                          {row.deltaHours}h
                        </TableCell>
                        <TableCell>{pct(row.deltaRatio)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <p className={`stage4-pad ${mutedClass}`}>没有带基线的工作任务，无法计算任务级偏差。</p>
            )}
          </section>

          <div className="stage4-grid">
            <section className="panel stage4-panel">
              <header className={panelHeadClass}>
                <h3 className={panelTitleClass}>变更记录</h3>
                <span className={mutedClass}>基线累计调整 {data.changes.baselineDeltaHours}h</span>
              </header>
              <div className="stage4-kv">
                <div>
                  <span>项目变更</span>
                  <strong>{data.changes.projectChanges.length}</strong>
                </div>
                <div>
                  <span>基线变更</span>
                  <strong>{data.changes.baselineChanges.length}</strong>
                </div>
                <div>
                  <span>临时任务</span>
                  <strong>{data.changes.tempTasks.length}</strong>
                </div>
              </div>
              <p className={`stage4-pad ${mutedClass}`}>{data.changes.note}</p>
              <ul className="stage4-list stage4-list-tight">
                {data.changes.projectChanges.slice(0, 6).map((row) => (
                  <li key={`change-${row.id}`}>
                    <Badge tone="info">{row.code}</Badge> {row.reason || '未填理由'}（{row.status}）
                  </li>
                ))}
                {data.changes.baselineChanges.slice(0, 6).map((row) => (
                  <li key={`base-${row.id}`}>
                    <Badge tone={row.deltaHours > 0 ? 'warning' : 'success'}>
                      {row.deltaHours > 0 ? '+' : ''}
                      {row.deltaHours}h
                    </Badge>{' '}
                    {row.reason || '未填理由'}（{row.status}）
                  </li>
                ))}
                {data.changes.tempTasks.slice(0, 6).map((row) => (
                  <li key={`temp-${row.id}`}>
                    <Badge tone="neutral">临时任务</Badge> {row.title} · {row.estimateHours}h（{row.status}）
                  </li>
                ))}
              </ul>
            </section>

            <section className="panel stage4-panel">
              <header className={panelHeadClass}>
                <h3 className={panelTitleClass}>工时投向</h3>
                <span className={mutedClass}>
                  {data.effort.from} ~ {data.effort.to}
                </span>
              </header>
              <div className="stage4-mix">
                <div>
                  <span>项目工作</span>
                  <b>{data.effort.projectHours}h</b>
                  <em>{pct(data.effort.mix.project)}</em>
                </div>
                <div>
                  <span>非项目工作</span>
                  <b>{data.effort.nonProjectHours}h</b>
                  <em>{pct(data.effort.mix.nonProject)}</em>
                </div>
                <div>
                  <span>计划外工作</span>
                  <b>{data.effort.unplannedHours}h</b>
                  <em>{pct(data.effort.mix.unplanned)}</em>
                </div>
              </div>
              <div className="stage4-effort-bars">
                <span style={{ width: `${Math.round(data.effort.mix.project * 100)}%` }} className="is-project" />
                <span style={{ width: `${Math.round(data.effort.mix.nonProject * 100)}%` }} className="is-nonproject" />
                <span style={{ width: `${Math.round(data.effort.mix.unplanned * 100)}%` }} className="is-unplanned" />
              </div>
              <div className="overflow-x-auto">
                <Table dense>
                  <TableHeader>
                    <TableRow>
                      <TableHead>成员</TableHead>
                      <TableHead>本项目工时</TableHead>
                      <TableHead>条目</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.effort.byMember.map((row) => (
                      <TableRow key={row.userName}>
                        <TableCell>{row.userName}</TableCell>
                        <TableCell>{row.hours}h</TableCell>
                        <TableCell>{row.entries}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>
          </div>

          <div className="stage4-grid">
            <section className="panel stage4-panel">
              <header className={panelHeadClass}>
                <h3 className={panelTitleClass}>质量与风险</h3>
                <span className={mutedClass}>{data.issues.note}</span>
              </header>
              <div className="stage4-kv">
                <div>
                  <span>验收总数</span>
                  <strong>{data.acceptance.total}</strong>
                </div>
                <div>
                  <span>退回</span>
                  <strong>{data.acceptance.returned}</strong>
                </div>
                <div>
                  <span>未关闭 Issue</span>
                  <strong>{data.issues.open}</strong>
                </div>
              </div>
              {data.issues.list.length > 0 && (
                <ul className="stage4-list stage4-list-tight">
                  {data.issues.list.slice(0, 8).map((issue) => (
                    <li key={issue.id}>
                      <Badge tone={issue.severity === 'P0' || issue.severity === 'P1' ? 'danger' : 'neutral'}>{issue.severity}</Badge>{' '}
                      {issue.title}（{issue.status}）
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="panel stage4-panel">
              <header className={panelHeadClass}>
                <h3 className={panelTitleClass}>健康度收官</h3>
                <span className={mutedClass}>
                  {data.health.latest ? `${data.health.latest.date} · ${data.health.latest.score} 分` : '暂无历史'}
                </span>
              </header>
              {data.health.latest ? (
                <>
                  <div className="stage4-health-head">
                    <span className={`stage4-health-dot is-${data.health.latest.level}`} />
                    <strong>{data.health.latest.score} 分</strong>
                    <Badge tone={data.health.latest.level === 'green' ? 'success' : data.health.latest.level === 'yellow' ? 'warning' : 'danger'}>
                      {data.health.latest.level === 'green' ? '绿' : data.health.latest.level === 'yellow' ? '黄' : '红'}
                    </Badge>
                  </div>
                  <div className="stage4-kv">
                    {data.health.trend.slice(-3).map((row) => (
                      <div key={row.date}>
                        <span>{row.date.slice(5)}</span>
                        <strong>{row.score}</strong>
                      </div>
                    ))}
                  </div>
                  {data.health.notes?.deviation && <p className="stage4-pad">偏差说明：{data.health.notes.deviation}</p>}
                  {data.health.notes?.mitigation && <p className="stage4-pad">应对措施：{data.health.notes.mitigation}</p>}
                </>
              ) : (
                <p className={`stage4-pad ${mutedClass}`}>项目没有健康度历史，无法回顾颜色变化。</p>
              )}
            </section>
          </div>

          <section className="panel stage4-panel">
            <header className={panelHeadClass}>
              <h3 className={panelTitleClass}>复盘正文</h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={copyMarkdown}>
                <Copy size={15} /> {copied ? '已复制' : '复制 Markdown'}
              </button>
            </header>
            <pre className="stage4-markdown">{data.markdown}</pre>
          </section>
        </>
      )}
    </div>
  );
}
