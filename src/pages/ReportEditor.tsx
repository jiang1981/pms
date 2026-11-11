import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  FileText,
  FolderKanban,
  ListChecks,
  Loader2,
  Save,
  Send,
  Sparkles,
  Trash2,
  TrendingUp
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  DailyReport,
  DailyReportDraft,
  DailyReportProjectSection,
  DailyReportTask
} from '../lib/types';
import { formatDate } from '../lib/format';
import { useSession } from '../lib/session';
import { useApi } from '../hooks/useApi';
import { Avatar, ErrorBlock, LoadingBlock, PageHeader, ProgressBar, ProjectStatusBadge } from '../components/ui';
import { useToast } from '../components/Toast';
import './reports.css';

type StagedItem = {
  projectId: number;
  taskId: number;
  progressAfter: number;
  note: string;
  blocker: string;
};

const today = new Date().toISOString().slice(0, 10);

function shiftDate(date: string, offset: number) {
  const parsed = new Date(`${date}T00:00:00`);
  parsed.setDate(parsed.getDate() + offset);
  return parsed.toISOString().slice(0, 10);
}

function assigneeNames(task: DailyReportTask) {
  return task.assignees?.length ? task.assignees : task.assignee ? [task.assignee] : [];
}

export default function ReportEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { actor, can } = useSession();
  const { toast } = useToast();
  const { data: projectData, loading: projectsLoading } = useApi(() => api.getProjects(), []);
  const [reportId, setReportId] = useState<number | null>(id ? Number(id) : null);
  const [reportDate, setReportDate] = useState(today);
  const [projectIds, setProjectIds] = useState<number[]>([]);
  const [draft, setDraft] = useState<DailyReportDraft | null>(null);
  const [draftLoading, setDraftLoading] = useState(false);
  const [form, setForm] = useState({ summary: '', completed: '', blockers: '', nextPlan: '' });
  const [formTouched, setFormTouched] = useState(Boolean(id));
  const [items, setItems] = useState<Record<number, StagedItem>>({});
  const [editingTask, setEditingTask] = useState<number | null>(null);
  const [inline, setInline] = useState({ progressAfter: 0, note: '', blocker: '' });
  const [saving, setSaving] = useState<'draft' | 'submit' | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadedExisting = useRef(false);

  const projects = projectData?.projects ?? [];
  const projectMap = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const isGlobal = actor?.dataScope === 'all';

  useEffect(() => {
    if (id) {
      let cancelled = false;
      api
        .getDailyReport(id)
        .then(({ report }) => {
          if (cancelled) return;
          if (report.status === 'submitted') {
            navigate(`/daily-reports/${report.id}`, { replace: true });
            return;
          }
          loadedExisting.current = true;
          setReportId(report.id);
          setReportDate(report.reportDate);
          setProjectIds(report.projectIds);
          setForm({
            summary: report.summary,
            completed: report.completed,
            blockers: report.blockers,
            nextPlan: report.nextPlan
          });
          const staged: Record<number, StagedItem> = {};
          (report.items ?? []).forEach((item) => {
            if (!item.taskId) return;
            staged[item.taskId] = {
              projectId: item.projectId,
              taskId: item.taskId,
              progressAfter: item.progressAfter,
              note: item.note,
              blocker: item.blocker
            };
          });
          setItems(staged);
        })
        .catch((requestError: Error) => setLoadError(requestError.message));
      return () => {
        cancelled = true;
      };
    }
    let cancelled = false;
    api
      .getDailyReports()
      .then(({ reports }) => {
        if (cancelled || !actor) return;
        const mine = reports.find(
          (report) => report.author === actor.name && report.reportDate === today
        );
        if (mine) {
          navigate(`/daily-reports/${mine.id}/edit`, { replace: true });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [id, actor, navigate]);

  useEffect(() => {
    if (id || projectIds.length || !projects.length || !actor) return;
    const owned = projects
      .filter((project) => project.owner === actor.name && project.status !== 'completed')
      .map((project) => project.id);
    if (owned.length) setProjectIds(owned.slice(0, 4));
  }, [id, projects, projectIds.length, actor]);

  useEffect(() => {
    if (!projectIds.length) {
      setDraft({ reportDate, summary: '', completed: '', blockers: '', nextPlan: '', sections: [] });
      return;
    }
    let cancelled = false;
    setDraftLoading(true);
    api
      .previewDailyReport({ reportDate, projectIds })
      .then((result) => {
        if (cancelled) return;
        setDraft(result);
        if (!formTouched && !loadedExisting.current) {
          setForm({
            summary: result.summary,
            completed: result.completed,
            blockers: result.blockers,
            nextPlan: result.nextPlan
          });
        }
      })
      .catch((requestError: Error) => {
        if (!cancelled) toast(requestError.message, 'error');
      })
      .finally(() => {
        if (!cancelled) setDraftLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reportDate, projectIds, formTouched, toast]);

  const sections: DailyReportProjectSection[] = draft?.sections ?? [];

  const allowedTask = (task: DailyReportTask, projectId: number) => {
    if (isGlobal) return true;
    if (!actor) return false;
    const owner = projectMap.get(projectId)?.owner;
    return assigneeNames(task).includes(actor.name) || owner === actor.name;
  };

  const toggleProject = (projectId: number) => {
    setFormTouched(true);
    setProjectIds((current) => {
      if (current.includes(projectId)) {
        setItems((existing) => {
          const next = { ...existing };
          Object.values(next).forEach((item) => {
            if (item.projectId === projectId) delete next[item.taskId];
          });
          return next;
        });
        return current.filter((value) => value !== projectId);
      }
      return [...current, projectId];
    });
  };

  const openInline = (task: DailyReportTask) => {
    const staged = items[task.id];
    setEditingTask(task.id);
    setInline({
      progressAfter: staged?.progressAfter ?? task.progress,
      note: staged?.note ?? '',
      blocker: staged?.blocker ?? task.blocker ?? ''
    });
  };

  const saveInline = (task: DailyReportTask) => {
    if (inline.progressAfter < task.progress) {
      toast(`进度不能低于当前 ${task.progress}%`, 'error');
      return;
    }
    setItems((current) => ({
      ...current,
      [task.id]: {
        projectId: task.projectId,
        taskId: task.id,
        progressAfter: inline.progressAfter,
        note: inline.note.trim() || `进度更新至 ${inline.progressAfter}%`,
        blocker: inline.blocker.trim()
      }
    }));
    setEditingTask(null);
    setFormTouched(true);
  };

  const removeItem = (taskId: number) => {
    setItems((current) => {
      const next = { ...current };
      delete next[taskId];
      return next;
    });
  };

  const updateForm = (key: keyof typeof form, value: string) => {
    setFormTouched(true);
    setForm((current) => ({ ...current, [key]: value }));
  };

  const validate = () => {
    if (!projectIds.length) return '请至少选择一个项目';
    if (!form.summary.trim()) return '请填写当日进展';
    if (!form.nextPlan.trim()) return '请填写次日计划';
    return null;
  };

  const persist = async (mode: 'draft' | 'submit') => {
    const message = validate();
    if (message) {
      toast(message, 'error');
      return;
    }
    setSaving(mode);
    try {
      const payload = {
        reportDate,
        summary: form.summary.trim(),
        completed: form.completed.trim(),
        blockers: form.blockers.trim(),
        nextPlan: form.nextPlan.trim(),
        projectIds,
        items: Object.values(items).map((item) => ({
          projectId: item.projectId,
          taskId: item.taskId,
          progressAfter: item.progressAfter,
          note: item.note,
          blocker: item.blocker
        }))
      };
      let saved: DailyReport;
      if (reportId) {
        const result = await api.updateDailyReport(reportId, payload);
        saved = result.report;
      } else {
        const result = await api.createDailyReport(payload);
        saved = result.report;
        setReportId(saved.id);
      }
      if (mode === 'submit') {
        const result = await api.submitDailyReport(saved.id);
        const changes = result.effects.filter((effect) => effect.changed);
        toast(
          changes.length
            ? `日报已提交，${changes
                .map((effect) => `${effect.projectName} ${effect.progressBefore}%→${effect.progressAfter}%`)
                .join('，')}`
            : '日报已提交，任务进度已同步到项目'
        );
        navigate(`/daily-reports/${saved.id}`);
      } else {
        toast('日报草稿已保存');
        navigate(`/daily-reports/${saved.id}`);
      }
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setSaving(null);
    }
  };

  const stagedList = Object.values(items);
  const stagedDone = stagedList.filter((item) => item.progressAfter >= 100).length;
  const averageProgress = sections.length
    ? Math.round(sections.reduce((sum, section) => sum + section.progress, 0) / sections.length)
    : 0;

  if (loadError) {
    return (
      <div className="page report-editor-page">
        <ErrorBlock message={loadError} onRetry={() => navigate('/daily-reports')} />
      </div>
    );
  }

  if (projectsLoading) {
    return (
      <div className="page report-editor-page">
        <div className="panel">
          <LoadingBlock label="正在加载项目与任务…" />
        </div>
      </div>
    );
  }

  return (
    <div className="page report-editor-page">
      <PageHeader
        eyebrow={
          <>
            <CalendarDays size={13} /> DAILY REPORT
          </>
        }
        title={reportId ? '编辑日报' : '写今日日报'}
        description={
          isGlobal
            ? '以团队负责人身份记录当日进展；提交后同步任务进度、项目健康度与燃尽图。'
            : '记录你今天负责的项目与任务进展；提交后自动写回任务，草稿不会改动任何进度。'
        }
        actions={
          <>
            <Link to="/daily-reports" className="btn btn-ghost">
              <ArrowLeft size={14} /> 返回日报中心
            </Link>
            <button
              className="btn btn-secondary"
              onClick={() => persist('draft')}
              disabled={saving !== null}
            >
              {saving === 'draft' ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
              保存草稿
            </button>
            <button
              className="btn btn-primary"
              onClick={() => persist('submit')}
              disabled={saving !== null}
            >
              {saving === 'submit' ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
              提交日报
            </button>
          </>
        }
      />

      <div className="report-editor-layout">
        <div className="report-editor-main">
          <section className="panel editor-card">
            <header className="editor-card-head">
              <span className="editor-card-no">01</span>
              <div>
                <h2>报告日期与项目范围</h2>
                <p>按天记录；选择今天实际推进的项目</p>
              </div>
            </header>
            <div className="editor-card-body">
              <div className="week-scope">
                <div className="week-scope-copy">
                  <strong>{formatDate(reportDate, true)}</strong>
                  <span>
                    <CalendarDays size={12} /> {reportDate === today ? '今天' : '历史日报'}
                  </span>
                </div>
                <div className="week-nav">
                  <button type="button" aria-label="前一天" onClick={() => setReportDate(shiftDate(reportDate, -1))}>
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    className={reportDate === today ? 'week-nav-current' : ''}
                    onClick={() => setReportDate(today)}
                  >
                    今天
                  </button>
                  <button
                    type="button"
                    aria-label="后一天"
                    disabled={reportDate >= today}
                    onClick={() => setReportDate(shiftDate(reportDate, 1))}
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>

              <div className="scope-projects">
                <div className="scope-projects-head">
                  <div>
                    <strong>关联项目</strong>
                    <span className="scope-count">已选 {projectIds.length} 个</span>
                  </div>
                  <div className="scope-project-tools">
                    <button
                      type="button"
                      onClick={() =>
                        setProjectIds(
                          projects
                            .filter((project) => project.status !== 'completed')
                            .map((project) => project.id)
                        )
                      }
                    >
                      全选
                    </button>
                    <span />
                    <button type="button" onClick={() => setProjectIds([])}>
                      清空
                    </button>
                  </div>
                </div>
                <div className="scope-project-grid">
                  {projects
                    .filter((project) => project.status !== 'completed')
                    .map((project) => {
                      const selected = projectIds.includes(project.id);
                      return (
                        <label
                          key={project.id}
                          className={`scope-project ${selected ? 'is-selected' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleProject(project.id)}
                          />
                          <span className="scope-check">{selected && <Check size={11} />}</span>
                          <span className="scope-project-copy">
                            <span className="scope-project-top">
                              <span className="scope-project-code">{project.code}</span>
                              <ProjectStatusBadge status={project.status} />
                            </span>
                            <strong>{project.name}</strong>
                            <span className="scope-project-meta">
                              <Avatar name={project.owner} size={14} /> {project.owner} · {project.progress}%
                            </span>
                          </span>
                        </label>
                      );
                    })}
                </div>
                {!projects.length && (
                  <div className="scope-empty">当前还没有可关联的项目。</div>
                )}
              </div>
            </div>
          </section>

          <section className="panel editor-card">
            <header className="editor-card-head">
              <span className="editor-card-no">02</span>
              <div>
                <h2>当日任务进展</h2>
                <p>暂存在日报里；点击「提交日报」后才写回任务与项目进度</p>
              </div>
            </header>
            <div className="editor-card-body">
              <div className="editor-checkin">
                <div className="editor-checkin-bar">
                  <span className="editor-checkin-icon">
                    <ClipboardCheck size={15} />
                  </span>
                  <div className="editor-checkin-count">
                    <strong>
                      已记录 {stagedList.length} 项任务进展
                      {stagedDone > 0 ? ` · ${stagedDone} 项完成` : ''}
                    </strong>
                    <p>
                      {draftLoading
                        ? '正在读取项目任务…'
                        : '只有任务负责人或项目负责人可以写回该任务；提交前可随时修改。'}
                    </p>
                  </div>
                  <span className="checkin-group-count is-full">{stagedList.length} 条</span>
                </div>

                {draftLoading && !sections.length ? (
                  <LoadingBlock label="正在加载任务…" />
                ) : sections.length ? (
                  <div className="editor-checkin-groups">
                    {sections.map((section) => {
                      const tasks = section.tasks.filter((task) => allowedTask(task, section.projectId));
                      return (
                        <div className="checkin-group" key={section.projectId}>
                          <header className="checkin-group-head">
                            <span className="scope-project-code">{section.code}</span>
                            <div className="checkin-group-title">
                              <strong>{section.name}</strong>
                              <span>
                                <Avatar name={section.owner} size={13} /> {section.owner} · 项目{' '}
                                {section.progress}%
                              </span>
                            </div>
                            <span className="checkin-group-count">
                              {tasks.filter((task) => items[task.id]).length}/{tasks.length}
                            </span>
                          </header>
                          {tasks.length ? (
                            <div className="checkin-task-list">
                              {tasks.map((task) => {
                                const staged = items[task.id];
                                const editing = editingTask === task.id;
                                const done = (staged?.progressAfter ?? task.progress) >= 100;
                                return (
                                  <div
                                    key={task.id}
                                    className={`checkin-task ${staged ? 'is-checked' : ''} ${
                                      task.blocked ? 'is-blocked' : ''
                                    }`}
                                  >
                                    <div className="checkin-task-main">
                                      <span className="checkin-task-mark">
                                        {staged ? <Check size={12} /> : null}
                                      </span>
                                      <div className="checkin-task-copy">
                                        <div className="checkin-task-top">
                                          <strong>{task.title}</strong>
                                          <span className="checkin-task-tags">
                                            <span className="checkin-chip">{task.priority}</span>
                                            {task.blocked && <span className="checkin-chip is-risk">阻塞</span>}
                                            {task.isOverdue && <span className="checkin-chip is-warn">逾期</span>}
                                          </span>
                                        </div>
                                        <div className="checkin-task-meta">
                                          <span className="checkin-task-owner">
                                            <Avatar name={assigneeNames(task)[0] || '未分配'} size={13} />
                                            {assigneeNames(task).join('、') || '未分配'}
                                          </span>
                                          <span className="checkin-task-progress">
                                            当前 {task.progress}%
                                            {staged && staged.progressAfter !== task.progress
                                              ? ` → ${staged.progressAfter}%`
                                              : ''}
                                            {done ? ' · 完成' : ''}
                                          </span>
                                        </div>
                                        {staged ? (
                                          <p className="checkin-task-note">{staged.note}</p>
                                        ) : (
                                          <p className="checkin-task-note checkin-task-pending">
                                            {task.checkin
                                              ? `今天已由 ${task.checkin.author} 记录：${task.checkin.note}`
                                              : '未记录今日进展'}
                                          </p>
                                        )}
                                      </div>
                                      {staged && (
                                        <button
                                          type="button"
                                          className="icon-btn"
                                          aria-label="移除进展"
                                          onClick={() => removeItem(task.id)}
                                        >
                                          <Trash2 size={13} />
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        onClick={() => (editing ? setEditingTask(null) : openInline(task))}
                                      >
                                        {editing ? '收起' : staged ? '修改' : '记录进展'}
                                      </button>
                                    </div>

                                    {editing && (
                                      <div className="checkin-inline-form">
                                        <div className="checkin-inline-grid">
                                          <div className="checkin-inline-fields">
                                            <label className="field">
                                              <span>进度（{task.progress}% → {inline.progressAfter}%）</span>
                                              <input
                                                type="range"
                                                min={task.progress}
                                                max={100}
                                                step={5}
                                                value={inline.progressAfter}
                                                onChange={(event) =>
                                                  setInline((current) => ({
                                                    ...current,
                                                    progressAfter: Number(event.target.value)
                                                  }))
                                                }
                                              />
                                              <ProgressBar value={inline.progressAfter} height={5} />
                                            </label>
                                            <label className="field">
                                              <span>阻塞 / 风险（可选）</span>
                                              <input
                                                className="input"
                                                value={inline.blocker}
                                                placeholder="需要谁支持、卡在哪里"
                                                onChange={(event) =>
                                                  setInline((current) => ({
                                                    ...current,
                                                    blocker: event.target.value
                                                  }))
                                                }
                                              />
                                            </label>
                                          </div>
                                          <label className="field">
                                            <span>今日进展说明</span>
                                            <textarea
                                              className="textarea"
                                              rows={3}
                                              value={inline.note}
                                              placeholder="完成了什么、推进到哪一步"
                                              onChange={(event) =>
                                                setInline((current) => ({
                                                  ...current,
                                                  note: event.target.value
                                                }))
                                              }
                                            />
                                          </label>
                                        </div>
                                        <div className="checkin-inline-actions">
                                          <button
                                            type="button"
                                            className="btn btn-ghost btn-sm"
                                            onClick={() => setEditingTask(null)}
                                          >
                                            取消
                                          </button>
                                          <button
                                            type="button"
                                            className="btn btn-primary btn-sm"
                                            onClick={() => saveInline(task)}
                                          >
                                            <CheckCircle2 size={13} /> 记录到日报
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <div className="checkin-group-empty">
                              你当前不是该项目任何任务的责任人，暂无可填写的任务进展。
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="scope-empty">先选择关联项目，任务进展会自动带入。</div>
                )}
              </div>
            </div>
          </section>

          <section className="panel editor-card">
            <header className="editor-card-head">
              <span className="editor-card-no">03</span>
              <div>
                <h2>日报正文</h2>
                <p>当日进展、完成情况、阻塞风险与次日计划</p>
              </div>
            </header>
            <div className="editor-card-body">
              <div className="form-grid">
                <label className="field field-span-2">
                  <span>当日进展</span>
                  <textarea
                    className="textarea"
                    rows={4}
                    value={form.summary}
                    onChange={(event) => updateForm('summary', event.target.value)}
                    placeholder="今天推进了什么、整体节奏如何"
                  />
                </label>
                <label className="field">
                  <span>完成情况</span>
                  <textarea
                    className="textarea"
                    rows={4}
                    value={form.completed}
                    onChange={(event) => updateForm('completed', event.target.value)}
                    placeholder="今天收尾的任务与阶段性成果"
                  />
                </label>
                <label className="field">
                  <span>阻塞与风险</span>
                  <textarea
                    className="textarea"
                    rows={4}
                    value={form.blockers}
                    onChange={(event) => updateForm('blockers', event.target.value)}
                    placeholder="需要团队协同或管理者支持的事项"
                  />
                </label>
                <label className="field field-span-2">
                  <span>次日计划</span>
                  <textarea
                    className="textarea"
                    rows={3}
                    value={form.nextPlan}
                    onChange={(event) => updateForm('nextPlan', event.target.value)}
                    placeholder="明天优先推进的关键任务"
                  />
                </label>
              </div>
            </div>
            <div className="editor-card-foot">
              <span>
                <Sparkles size={12} /> 提交后写入任务点检，项目进度、健康度与燃尽图自动更新
              </span>
              <div>
                <button className="btn btn-secondary btn-sm" onClick={() => persist('draft')} disabled={saving !== null}>
                  <Save size={13} /> 保存草稿
                </button>
                <button className="btn btn-primary btn-sm" onClick={() => persist('submit')} disabled={saving !== null}>
                  <Send size={13} /> 提交日报
                </button>
              </div>
            </div>
          </section>
        </div>

        <aside className="report-editor-aside">
          <section className="panel snapshot-card">
            <div className="snapshot-card-head">
              <div>
                <span className="snapshot-kicker">
                  <TrendingUp size={11} /> LIVE SNAPSHOT
                </span>
                <h2>今日进展概览</h2>
              </div>
              <FileText size={16} />
            </div>
            <div className="editor-card-body">
              <div className="report-metric-row snapshot-metrics">
                <div className="report-metric">
                  <span className="report-metric-icon metric-success">
                    <FolderKanban size={16} />
                  </span>
                  <div>
                    <span>关联项目</span>
                    <strong>{projectIds.length}</strong>
                  </div>
                </div>
                <div className="report-metric">
                  <span className="report-metric-icon metric-info">
                    <ListChecks size={16} />
                  </span>
                  <div>
                    <span>任务进展</span>
                    <strong>{stagedList.length}</strong>
                  </div>
                </div>
                <div className="report-metric">
                  <span className="report-metric-icon metric-neutral">
                    <CheckCircle2 size={16} />
                  </span>
                  <div>
                    <span>完成项</span>
                    <strong>{stagedDone}</strong>
                  </div>
                </div>
                <div className="report-metric">
                  <span className="report-metric-icon metric-warning">
                    <TrendingUp size={16} />
                  </span>
                  <div>
                    <span>平均进度</span>
                    <strong>{averageProgress}%</strong>
                  </div>
                </div>
              </div>
              <div className="snapshot-tip">
                <CircleAlert size={13} />
                <p>
                  草稿只保存文字与暂存进展；点击「提交日报」才会把任务进度写回项目。
                </p>
              </div>
            </div>
          </section>

          {sections.length > 0 && (
            <section className="panel snapshot-card">
              <div className="snapshot-card-head">
                <div>
                  <span className="snapshot-kicker">
                    <FolderKanban size={11} /> PROJECTS
                  </span>
                  <h2>项目实时进度</h2>
                </div>
              </div>
              <div className="editor-card-body snapshot-projects">
                {sections.map((section) => (
                  <div key={section.projectId} className="snapshot-project-row">
                    <div>
                      <strong>{section.name}</strong>
                      <span>
                        {section.stats.done}/{section.stats.total} 项完成
                      </span>
                    </div>
                    <em>{section.progress}%</em>
                  </div>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
