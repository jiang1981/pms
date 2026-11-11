import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronDown, Save, Send } from 'lucide-react';
import { api } from '../lib/api';
import type { DailyReportItemInput } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useToast } from '../components/Toast';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader, ProgressBar } from '../components/ui';
import type { QuickReportData, QuickReportTask } from '../lib/types';
import './stage3.css';
import './stage4.css';

type RowStatus = 'in_progress' | 'blocked';

function QuickTodos({ todos }: { todos: QuickReportData['todos'] }) {
  const [open, setOpen] = useState(true);
  const total = todos.reduce((sum, item) => sum + item.count, 0);
  return (
    <section className={`quick-todos ${open ? 'is-open' : ''}`}>
      <button type="button" className="quick-todos-head" onClick={() => setOpen((value) => !value)}>
        <span>
          待办处理
          <Badge tone={total ? 'warning' : 'neutral'}>{total}</Badge>
        </span>
        <ChevronDown size={16} className="quick-todos-chevron" />
      </button>
      {open && (
        <div className="quick-todo-list">
          {todos.map((todo) => (
            <Link key={todo.key} to={todo.link} className={`quick-todo ${todo.count ? 'has-count' : ''}`}>
              <span>{todo.label}</span>
              <b>{todo.count}</b>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

interface QuickRow {
  hours: string;
  remaining: string;
  status: RowStatus;
  blockReason: string;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function needsRemaining(task: QuickReportTask) {
  return task.measureMethod === 'remaining' || task.measureMethod === 'fifty50';
}

function rowOf(task: QuickReportTask, reportItem?: { hours: number; remainingAfter: number | null; entryStatus: string; blockReason: string }): QuickRow {
  return {
    hours: reportItem ? String(reportItem.hours ?? '') : '',
    remaining:
      reportItem && reportItem.remainingAfter != null
        ? String(reportItem.remainingAfter)
        : String(task.remainingHours ?? ''),
    status: reportItem?.entryStatus === 'blocked' ? 'blocked' : 'in_progress',
    blockReason: reportItem?.blockReason || ''
  };
}

export default function QuickReport() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [date, setDate] = useState(today());
  const [rows, setRows] = useState<Record<number, QuickRow>>({});
  const [openTask, setOpenTask] = useState<number | null>(null);
  const [saving, setSaving] = useState<'draft' | 'submit' | null>(null);

  const quick = useApi(() => api.getQuickReport(date), [date]);
  const data = quick.data;

  const locked = data?.report ? data.report.status !== 'draft' : false;

  useEffect(() => {
    if (!data) return;
    const next: Record<number, QuickRow> = {};
    data.projects.forEach((project) => {
      project.tasks.forEach((task) => {
        const item = data.report?.items?.find((entry) => entry.taskId === task.id);
        next[task.id] = rowOf(task, item);
      });
    });
    setRows(next);
    setOpenTask(null);
  }, [data]);

  const totals = useMemo(() => {
    const hours = Object.values(rows).reduce((sum, row) => sum + (Number(row.hours) || 0), 0);
    const filled = Object.values(rows).filter((row) => (Number(row.hours) || 0) > 0 || row.status === 'blocked').length;
    return { hours, filled };
  }, [rows]);

  function update(taskId: number, patch: Partial<QuickRow>) {
    setRows((prev) => ({ ...prev, [taskId]: { ...prev[taskId], ...patch } }));
  }

  async function persist(mode: 'draft' | 'submit') {
    if (!data) return;
    const touched = data.projects.flatMap((project) =>
      project.tasks
        .filter((task) => {
          const row = rows[task.id];
          return row && ((Number(row.hours) || 0) > 0 || row.status === 'blocked');
        })
        .map((task) => ({ project, task, row: rows[task.id] }))
    );
    if (!touched.length) {
      toast('至少填写一条工时或阻塞状态', 'error');
      return;
    }
    const blockedMissing = touched.find((entry) => entry.row.status === 'blocked' && !entry.row.blockReason.trim());
    if (blockedMissing) {
      toast(`「${blockedMissing.task.title}」标记阻塞需要填写原因`, 'error');
      return;
    }
    const remainingMissing = touched.find(
      (entry) => needsRemaining(entry.task) && !entry.row.remaining.trim()
    );
    if (remainingMissing) {
      toast(`「${remainingMissing.task.title}」需要填写剩余工时`, 'error');
      return;
    }

    const existingItems: DailyReportItemInput[] = (data.report?.items || []).map((item) => ({
      projectId: item.projectId,
      taskId: item.taskId,
      hours: item.hours,
      remainingAfter: item.remainingAfter,
      remainingIncreaseReason: item.remainingIncreaseReason,
      checkedItemIds: item.checkedItemIds,
      countDelta: item.countDelta,
      entryStatus: item.entryStatus,
      blockReason: item.blockReason,
      note: item.note,
      evidence: item.evidence?.map((evidence) => ({
        type: evidence.type,
        url: evidence.url,
        meta: evidence.meta
      }))
    }));

    const quickItems: DailyReportItemInput[] = touched.map(({ project, task, row }) => ({
      projectId: project.id,
      taskId: task.id,
      hours: Number(row.hours) || 0,
      remainingAfter: needsRemaining(task) ? Number(row.remaining) || 0 : null,
      remainingIncreaseReason: '',
      checkedItemIds: [],
      countDelta: 0,
      entryStatus: row.status,
      blockReason: row.status === 'blocked' ? row.blockReason.trim() : '',
      note: ''
    }));

    const touchedIds = new Set(touched.map((entry) => entry.task.id));
    const items = [...existingItems.filter((item) => !touchedIds.has(Number(item.taskId))), ...quickItems];
    const projectIds = [...new Set([...(data.report?.projectIds || []), ...touched.map((entry) => entry.project.id)])];

    setSaving(mode);
    try {
      let reportId = data.report?.id;
      if (reportId) {
        await api.updateDailyReport(reportId, {
          reportDate: date,
          projectIds,
          items,
          summary: data.report?.summary || '',
          completed: data.report?.completed || '',
          blockers: data.report?.blockers || '',
          nextPlan: data.report?.nextPlan || ''
        });
      } else {
        const created = await api.createDailyReport({
          reportDate: date,
          projectIds,
          items,
          summary: '',
          completed: '',
          blockers: '',
          nextPlan: ''
        });
        reportId = created.report.id;
      }
      if (mode === 'submit') {
        await api.submitDailyReport(reportId);
        toast('日报已提交，任务进度已同步', 'success');
        navigate(`/daily-reports/${reportId}`);
      } else {
        toast('草稿已保存', 'success');
        quick.reload();
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败', 'error');
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="page page-stage3 page-quick">
      <PageHeader
        title="快速日报"
        description="移动端精简填报：只填工时、剩余与状态；证据与验收请在完整日报中补充。"
        actions={
          <div className="stage3-head-actions">
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            <Link className="btn btn-ghost btn-sm" to="/daily-reports/new">
              完整日报
            </Link>
          </div>
        }
      />

      {quick.loading && <LoadingBlock label="正在加载今日任务…" />}
      {quick.error && <ErrorBlock message={quick.error} onRetry={quick.reload} />}

      {data && locked && (
        <div className="quick-locked">
          <Badge tone="info">已提交</Badge>
          <span>该日期日报已提交，如需调整请前往完整日报查看。</span>
          <Link to={`/daily-reports/${data.report?.id}`} className="link">
            查看日报
          </Link>
        </div>
      )}

      {data && !locked && (
        <>
          {data.todos?.length > 0 && <QuickTodos todos={data.todos} />}

          <div className="quick-summary">
            <span>
              已填 {totals.filled} 条｜合计 <strong>{totals.hours}</strong>h
            </span>
            <em>{data.author}</em>
          </div>

          {data.projects.length ? (
            <div className="quick-projects">
              {data.projects.map((project) => (
                <section key={project.id} className="quick-project">
                  <header>
                    <div>
                      <strong>{project.name}</strong>
                      <span>
                        {project.code}｜{project.owner}
                      </span>
                    </div>
                    <Badge tone="neutral">{project.tasks.length} 项</Badge>
                  </header>
                  <div className="quick-tasks">
                    {project.tasks.map((task) => {
                      const row = rows[task.id] || rowOf(task);
                      const open = openTask === task.id;
                      const hasInput = (Number(row.hours) || 0) > 0 || row.status === 'blocked';
                      return (
                        <article key={task.id} className={`quick-task ${open ? 'is-open' : ''} ${hasInput ? 'is-filled' : ''}`}>
                          <button
                            type="button"
                            className="quick-task-head"
                            onClick={() => setOpenTask(open ? null : task.id)}
                          >
                            <span className="quick-task-title">
                              <strong>{task.title}</strong>
                              <em>
                                剩余 {task.remainingHours}h｜已确认 {Math.round(task.confirmedProgress)}%
                              </em>
                              <ProgressBar value={task.confirmedProgress} height={4} />
                            </span>
                            <span className="quick-task-state">
                              {row.status === 'blocked' ? <Badge tone="danger">阻塞</Badge> : null}
                              {hasInput && <b>{Number(row.hours) || 0}h</b>}
                              <ChevronDown size={16} className={open ? 'is-open' : ''} />
                            </span>
                          </button>
                          {open && (
                            <div className="quick-task-body">
                              <label>
                                <span>工时</span>
                                <input
                                  type="number"
                                  min={0}
                                  step={0.5}
                                  inputMode="decimal"
                                  value={row.hours}
                                  onChange={(event) => update(task.id, { hours: event.target.value })}
                                  placeholder="今日投入"
                                />
                              </label>
                              {needsRemaining(task) ? (
                                <label>
                                  <span>剩余</span>
                                  <input
                                    type="number"
                                    min={0}
                                    step={0.5}
                                    inputMode="decimal"
                                    value={row.remaining}
                                    onChange={(event) => update(task.id, { remaining: event.target.value })}
                                    placeholder="剩余工时"
                                  />
                                </label>
                              ) : (
                                <label>
                                  <span>剩余</span>
                                  <em className="quick-hint">{task.measureMethod} 计量，按检查项/数量自动折算</em>
                                </label>
                              )}
                              <label>
                                <span>状态</span>
                                <select
                                  value={row.status}
                                  onChange={(event) => update(task.id, { status: event.target.value as RowStatus })}
                                >
                                  <option value="in_progress">进行中</option>
                                  <option value="blocked">阻塞</option>
                                </select>
                              </label>
                              {row.status === 'blocked' && (
                                <label className="quick-block-reason">
                                  <span>阻塞原因</span>
                                  <input
                                    value={row.blockReason}
                                    onChange={(event) => update(task.id, { blockReason: event.target.value })}
                                    placeholder="谁在阻塞、需要什么"
                                  />
                                </label>
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <EmptyState title="今天没有分给你的叶子任务" description="等待项目经理分派，或前往完整日报填写项目级进展" />
          )}

          <div className="quick-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!!saving}
              onClick={() => persist('draft')}
            >
              <Save size={15} />
              {saving === 'draft' ? '保存中…' : '存草稿'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!!saving}
              onClick={() => persist('submit')}
            >
              <Send size={15} />
              {saving === 'submit' ? '提交中…' : '提交日报'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
