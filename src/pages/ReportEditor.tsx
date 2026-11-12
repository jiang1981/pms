import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  ListChecks,
  Loader2,
  Plus,
  Save,
  Send,
  Trash2
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  DailyEntryStatus,
  DailyReport,
  DailyReportDraft,
  DailyReportProjectSection,
  DailyReportTask,
  TempTask
} from '../lib/types';
import { measureMethodLabel } from '../lib/constants';
import { formatDate } from '../lib/format';
import { useSession } from '../lib/session';
import { useApi } from '../hooks/useApi';
import { Avatar, ErrorBlock, LoadingBlock, PageHeader, ProjectStatusBadge } from '../components/ui';
import { Checkbox } from '../components/ui/checkbox';
import { Select } from '../components/ui/select';
import { useToast } from '../components/Toast';
import './reports.css';

type EvidenceDraft = { type: string; url: string };

type StagedItem = {
  projectId: number;
  taskId: number;
  hours: number;
  remainingAfter: string;
  remainingIncreaseReason: string;
  checkedItemIds: number[];
  countDelta: number;
  entryStatus: DailyEntryStatus;
  note: string;
  blockReason: string;
  blockParty: string;
  evidence: EvidenceDraft[];
};

type TempTaskDraft = {
  key: string;
  projectId: number | '';
  title: string;
  reason: string;
  estimateHours: string;
  assignee: string;
  planDate: string;
};

type InlineDraft = {
  hours: string;
  remainingAfter: string;
  remainingIncreaseReason: string;
  checkedItemIds: number[];
  countDelta: string;
  entryStatus: DailyEntryStatus;
  note: string;
  blockReason: string;
  blockParty: string;
  evidenceUrl: string;
};

type EditorIssue = { key: string; message: string; taskId?: number };

const emptyInline: InlineDraft = {
  hours: '',
  remainingAfter: '',
  remainingIncreaseReason: '',
  checkedItemIds: [],
  countDelta: '',
  entryStatus: 'in_progress',
  note: '',
  blockReason: '',
  blockParty: '',
  evidenceUrl: ''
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

function stageDone(staged: StagedItem | undefined, task: DailyReportTask) {
  if (staged?.entryStatus === 'apply_complete') return true;
  if ((task.measureMethod || 'remaining') === 'checklist' && staged) {
    const items = task.checklist || [];
    const checked = new Set([
      ...items.filter((item) => item.checked).map((item) => item.id),
      ...staged.checkedItemIds
    ]);
    return items.length > 0 && checked.size >= items.length;
  }
  return (task.selfProgress ?? task.progress) >= 100;
}

export default function ReportEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const presetProjectId = Number(searchParams.get('projectId')) || 0;
  const presetTaskId = Number(searchParams.get('taskId')) || 0;
  const presetApplied = useRef(false);
  const presetTaskOpened = useRef(false);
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
  const [tempTasks, setTempTasks] = useState<TempTaskDraft[]>([]);
  const [existingTempTasks, setExistingTempTasks] = useState<TempTask[]>([]);
  const [editingTask, setEditingTask] = useState<number | null>(null);
  const [inline, setInline] = useState<InlineDraft>(emptyInline);
  const [inlineError, setInlineError] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const [saving, setSaving] = useState<'draft' | 'submit' | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadedExisting = useRef(false);
  const defaultScopeApplied = useRef(false);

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
              hours: item.hours || 0,
              remainingAfter: item.remainingAfter == null ? '' : String(item.remainingAfter),
              remainingIncreaseReason: item.remainingIncreaseReason || '',
              checkedItemIds: item.checkedItemIds || [],
              countDelta: item.countDelta || 0,
              entryStatus: item.entryStatus || 'in_progress',
              note: item.note,
              blockReason: item.blockReason || '',
              blockParty: item.blockParty || '',
              evidence: (item.evidence || []).map((evidence) => ({
                type: evidence.type,
                url: evidence.url
              }))
            };
          });
          setItems(staged);
          const loadedTemp = report.tempTasks ?? [];
          setExistingTempTasks(loadedTemp.filter((task) => task.status !== 'pending'));
          setTempTasks(
            loadedTemp
              .filter((task) => task.status === 'pending')
              .map((task) => ({
                key: `temp-${task.id}`,
                projectId: task.projectId,
                title: task.title,
                reason: task.reason,
                estimateHours: String(task.estimateHours || ''),
                assignee: task.assignee,
                planDate: task.planDate || ''
              }))
          );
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
    if (
      id ||
      defaultScopeApplied.current ||
      presetProjectId ||
      projectIds.length ||
      !projects.length ||
      !actor
    ) {
      return;
    }
    defaultScopeApplied.current = true;
    const owned = projects
      .filter((project) => project.owner === actor.name && project.status !== 'completed')
      .map((project) => project.id);
    if (owned.length) setProjectIds(owned.slice(0, 4));
  }, [id, presetProjectId, projects, projectIds.length, actor]);

  useEffect(() => {
    if (id || presetApplied.current || !presetProjectId || !projects.length) return;
    if (!projects.some((project) => project.id === presetProjectId)) return;
    presetApplied.current = true;
    setProjectIds((current) =>
      current.includes(presetProjectId) ? current : [...current, presetProjectId]
    );
  }, [id, presetProjectId, projects]);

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

  const taskEntries = useMemo(
    () =>
      sections.flatMap((section) =>
        section.tasks
          .filter((task) => allowedTask(task, section.projectId))
          .map((task) => ({ section, task }))
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sections, actor, isGlobal, projectMap]
  );

  const toggleProject = (projectId: number) => {
    setFormTouched(true);
    setShowIssues(false);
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
    setInlineError('');
    setMoreOpen(false);
    setInline({
      hours: staged ? String(staged.hours || '') : '',
      remainingAfter: staged
        ? staged.remainingAfter
        : task.remainingHours == null
          ? ''
          : String(task.remainingHours),
      remainingIncreaseReason: staged?.remainingIncreaseReason || '',
      checkedItemIds: staged?.checkedItemIds || [],
      countDelta: staged ? String(staged.countDelta || '') : '',
      entryStatus: staged?.entryStatus || 'in_progress',
      note: staged?.note || '',
      blockReason: staged?.blockReason || '',
      blockParty: staged?.blockParty || '',
      evidenceUrl: staged?.evidence?.[0]?.url || ''
    });
  };

  const saveInline = (task: DailyReportTask) => {
    const method = task.measureMethod || 'remaining';
    const hours = Number(inline.hours) || 0;
    if (hours < 0 || hours > 12) {
      setInlineError('单条工时需在 0-12 小时之间');
      return;
    }
    if (method === 'remaining' || method === 'fifty50') {
      if (inline.remainingAfter === '' || Number(inline.remainingAfter) < 0) {
        setInlineError('请填写剩余工时');
        return;
      }
      const current = task.remainingHours == null ? null : Number(task.remainingHours);
      if (current != null && Number(inline.remainingAfter) > current && !inline.remainingIncreaseReason.trim()) {
        setMoreOpen(true);
        setInlineError('剩余工时上调需要说明原因');
        return;
      }
    }
    if (inline.entryStatus === 'apply_complete' && !inline.evidenceUrl.trim()) {
      setMoreOpen(true);
      setInlineError('申请完成必须填写证据链接');
      return;
    }
    if (inline.entryStatus === 'blocked' && !inline.blockReason.trim()) {
      setMoreOpen(true);
      setInlineError('标记阻塞必须填写原因');
      return;
    }
    const checkedItemIds =
      method === 'checklist'
        ? Array.from(
            new Set([
              ...(task.checklist || []).filter((item) => item.checked).map((item) => item.id),
              ...inline.checkedItemIds
            ])
          )
        : [];
    setItems((current) => ({
      ...current,
      [task.id]: {
        projectId: task.projectId,
        taskId: task.id,
        hours,
        remainingAfter: inline.remainingAfter,
        remainingIncreaseReason: inline.remainingIncreaseReason.trim(),
        checkedItemIds,
        countDelta: Number(inline.countDelta) || 0,
        entryStatus: inline.entryStatus,
        note:
          inline.note.trim() ||
          `${hours ? `工时 ${hours}h` : ''}${inline.entryStatus === 'apply_complete' ? ' 申请完成' : ''}`.trim() ||
          '今日推进',
        blockReason: inline.blockReason.trim(),
        blockParty: inline.blockParty.trim(),
        evidence: inline.evidenceUrl.trim()
          ? [{ type: 'link', url: inline.evidenceUrl.trim() }]
          : []
      }
    }));
    setInlineError('');
    setMoreOpen(false);
    setEditingTask(null);
    setShowIssues(false);
    setFormTouched(true);
  };

  useEffect(() => {
    if (!presetTaskId || presetTaskOpened.current || !sections.length) return;
    for (const section of sections) {
      const task = section.tasks.find((item) => item.id === presetTaskId);
      if (task) {
        presetTaskOpened.current = true;
        openInline(task);
        break;
      }
    }
  }, [presetTaskId, sections]);

  const removeItem = (taskId: number) => {
    setItems((current) => {
      const next = { ...current };
      delete next[taskId];
      return next;
    });
    setShowIssues(false);
  };

  const updateForm = (key: keyof typeof form, value: string) => {
    setFormTouched(true);
    setShowIssues(false);
    setForm((current) => ({ ...current, [key]: value }));
  };

  const updateTempTask = (key: string, patch: Partial<TempTaskDraft>) => {
    setFormTouched(true);
    setShowIssues(false);
    setTempTasks((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const addTempTask = () => {
    if (!projectIds.length) {
      toast('请先选择关联项目', 'error');
      return;
    }
    setTempTasks((current) => [
      ...current,
      {
        key: `temp-${Date.now()}`,
        projectId: projectIds[0],
        title: '',
        reason: '',
        estimateHours: '',
        assignee: actor?.name || '',
        planDate: reportDate
      }
    ]);
  };

  const removeTempTask = (key: string) => {
    setTempTasks((current) => current.filter((row) => row.key !== key));
  };

  const stagedList = Object.values(items);
  const totalHours = stagedList.reduce((sum, item) => sum + (Number(item.hours) || 0), 0);
  const unfilledCount = taskEntries.filter(({ task }) => !items[task.id]).length;

  const findTask = (taskId: number) =>
    sections.flatMap((section) => section.tasks).find((task) => task.id === taskId);

  const collectIssues = (): EditorIssue[] => {
    const issues: EditorIssue[] = [];
    if (!projectIds.length) issues.push({ key: 'projects', message: '请至少选择一个关联项目' });
    stagedList.forEach((item) => {
      const task = findTask(item.taskId);
      const title = task?.title || `任务 #${item.taskId}`;
      const method = task?.measureMethod || 'remaining';
      if (!(Number(item.hours) > 0)) {
        issues.push({ key: `hours-${item.taskId}`, message: `「${title}」缺本次工时`, taskId: item.taskId });
      }
      if ((method === 'remaining' || method === 'fifty50') && item.remainingAfter === '') {
        issues.push({ key: `remaining-${item.taskId}`, message: `「${title}」缺剩余工时`, taskId: item.taskId });
      }
      if (item.entryStatus === 'blocked' && !item.blockReason.trim()) {
        issues.push({ key: `block-${item.taskId}`, message: `「${title}」阻塞未写原因`, taskId: item.taskId });
      }
      if (item.entryStatus === 'apply_complete' && !item.evidence.length) {
        issues.push({ key: `evidence-${item.taskId}`, message: `「${title}」申请完成缺证据`, taskId: item.taskId });
      }
    });
    if (!form.summary.trim()) issues.push({ key: 'summary', message: '请填写当日进展' });
    if (!form.nextPlan.trim()) issues.push({ key: 'nextPlan', message: '请填写次日计划' });
    const invalidTemp = tempTasks.find(
      (row) => row.title.trim() && !(Number(row.estimateHours) > 0)
    );
    if (invalidTemp) {
      issues.push({
        key: `temp-${invalidTemp.key}`,
        message: `计划外工作「${invalidTemp.title}」需要填写估算工时`
      });
    }
    return issues;
  };

  const canDraft = () => projectIds.length > 0;

  const persist = async (mode: 'draft' | 'submit') => {
    if (!canDraft()) {
      setShowIssues(true);
      toast('请至少选择一个项目', 'error');
      return;
    }
    if (mode === 'submit') {
      const issues = collectIssues();
      if (issues.length) {
        setShowIssues(true);
        if (issues[0].taskId) {
          const task = findTask(issues[0].taskId);
          if (task) openInline(task);
        }
        return;
      }
    }
    setShowIssues(false);
    setSaving(mode);
    try {
      const payload = {
        reportDate,
        summary: form.summary.trim(),
        completed: form.completed.trim(),
        blockers: form.blockers.trim(),
        nextPlan: form.nextPlan.trim(),
        projectIds,
        tempTasks: tempTasks
          .filter((row) => row.title.trim() && Number(row.estimateHours) > 0)
          .map((row) => ({
            projectId: row.projectId === '' ? projectIds[0] : Number(row.projectId),
            title: row.title.trim(),
            reason: row.reason.trim(),
            estimateHours: Number(row.estimateHours),
            assignee: row.assignee || actor?.name || '',
            planDate: row.planDate || reportDate
          })),
        items: Object.values(items).map((item) => {
          const task = findTask(item.taskId);
          const method = task?.measureMethod || 'remaining';
          return {
            projectId: item.projectId,
            taskId: item.taskId,
            hours: item.hours,
            remainingAfter:
              method === 'remaining' || method === 'fifty50'
                ? item.remainingAfter === ''
                  ? null
                  : Number(item.remainingAfter)
                : null,
            remainingIncreaseReason: item.remainingIncreaseReason,
            checkedItemIds: item.checkedItemIds,
            countDelta: item.countDelta,
            entryStatus: item.entryStatus,
            blockReason: item.blockReason,
            blockParty: item.blockParty,
            note: item.note,
            evidence: item.evidence
          };
        })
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

  const selectedProjects = projects.filter((project) => projectIds.includes(project.id));
  const openProjects = projects.filter((project) => project.status !== 'completed');
  const issues = showIssues ? collectIssues() : [];
  const summaryError = showIssues && !form.summary.trim();
  const nextPlanError = showIssues && !form.nextPlan.trim();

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
          <Link to="/daily-reports" className="btn btn-ghost">
            <ArrowLeft size={14} /> 返回日报中心
          </Link>
        }
      />

      <section className="report-shell">
        <header className="report-shell-head">
          <div className="report-context">
            <div className="report-context-date">
              <span className="report-context-label">日报日期</span>
              <strong>{formatDate(reportDate, true)}</strong>
              <span className="report-context-note">{reportDate === today ? '今天' : '历史日报'}</span>
              <div className="report-date-nav">
                <button type="button" aria-label="前一天" onClick={() => setReportDate(shiftDate(reportDate, -1))}>
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  className={reportDate === today ? 'is-current' : ''}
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
            <div className="report-context-owner">
              <span className="report-context-label">填报人</span>
              <span className="report-owner">
                <Avatar name={actor?.name || '我'} size={20} />
                <strong>{actor?.name || '我'}</strong>
                {actor?.roleLabel && <em>{actor.roleLabel}</em>}
              </span>
            </div>
            <div className="report-context-stats">
              <span>
                关联项目 <strong>{projectIds.length}</strong>
              </span>
              <span>
                已记 <strong>{stagedList.length}</strong> 项
              </span>
              <span>
                合计 <strong>{totalHours}h</strong>
              </span>
              <span className={unfilledCount ? 'is-warn' : ''}>
                未填写 <strong>{unfilledCount}</strong> 项
              </span>
            </div>
          </div>

          <div className="report-scope">
            <div className="report-scope-selected">
              <span className="report-context-label">当天关联项目</span>
              {selectedProjects.map((project) => (
                <span className="report-scope-chip is-selected" key={project.id}>
                  <span>{project.code}</span>
                  <strong>{project.name}</strong>
                  <button
                    type="button"
                    aria-label={`移除项目 ${project.name}`}
                    onClick={() => toggleProject(project.id)}
                  >
                    ×
                  </button>
                </span>
              ))}
              {!selectedProjects.length && <span className="form-hint">还没有关联项目</span>}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setScopeOpen((open) => !open)}
              >
                {scopeOpen ? '收起范围' : '调整范围'}
                <ChevronDown size={13} className={scopeOpen ? 'is-open' : ''} />
              </button>
            </div>
            {scopeOpen && (
              <div className="report-scope-options">
                <div className="report-scope-tools">
                  <button type="button" onClick={() => setProjectIds(openProjects.map((project) => project.id))}>
                    全选
                  </button>
                  <span />
                  <button type="button" onClick={() => setProjectIds([])}>
                    清空
                  </button>
                </div>
                <div className="report-scope-grid">
                  {openProjects.map((project) => {
                    const selected = projectIds.includes(project.id);
                    return (
                      <button
                        type="button"
                        key={project.id}
                        className={`report-scope-option ${selected ? 'is-selected' : ''}`}
                        onClick={() => toggleProject(project.id)}
                      >
                        <span className="report-scope-check">{selected && <Check size={11} />}</span>
                        <span className="report-scope-option-copy">
                          <span className="report-scope-option-top">
                            <span className="report-scope-code">{project.code}</span>
                            <ProjectStatusBadge status={project.status} />
                          </span>
                          <strong>{project.name}</strong>
                          <span className="report-scope-option-meta">
                            <Avatar name={project.owner} size={13} /> {project.owner} · {project.progress}%
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                {!openProjects.length && <div className="scope-empty">当前还没有可关联的项目。</div>}
              </div>
            )}
          </div>
          {showIssues && !projectIds.length && <p className="report-field-error">请至少选择一个关联项目</p>}
        </header>

        <section className="report-block">
          <header className="report-block-head">
            <span className="report-block-no">01</span>
            <div>
              <h2>任务进展</h2>
              <p>按任务聚合；点开条目填写今日工时、剩余与证据，提交后统一写回项目</p>
            </div>
            <span className="report-block-count">
              {stagedList.length}/{taskEntries.length} 项
            </span>
          </header>
          <div className="report-block-body">
            {draftLoading && !sections.length ? (
              <LoadingBlock label="正在加载任务…" />
            ) : sections.length ? (
              <div className="report-project-list">
                {sections.map((section) => {
                  const tasks = section.tasks.filter((task) => allowedTask(task, section.projectId));
                  if (!tasks.length) return null;
                  return (
                    <div className="report-project-group" key={section.projectId}>
                      <header className="report-project-head">
                        <span className="report-scope-code">{section.code}</span>
                        <strong>{section.name}</strong>
                        <span className="report-project-meta">
                          <Avatar name={section.owner} size={13} /> {section.owner} · 项目 {section.progress}%
                        </span>
                        <span className="report-project-count">
                          {tasks.filter((task) => items[task.id]).length}/{tasks.length}
                        </span>
                      </header>
                      <div className="report-task-list">
                        {tasks.map((task) => {
                          const staged = items[task.id];
                          const editing = editingTask === task.id;
                          const method = task.measureMethod || 'remaining';
                          const done = stageDone(staged, task);
                          return (
                            <article
                              className={`report-task-card ${staged ? 'is-staged' : ''} ${
                                editing ? 'is-open' : ''
                              } ${task.blocked ? 'is-blocked' : ''}`}
                              key={task.id}
                            >
                              <div className="report-task-head">
                                <button
                                  type="button"
                                  className="report-task-toggle"
                                  aria-expanded={editing}
                                  onClick={() => (editing ? setEditingTask(null) : openInline(task))}
                                >
                                  <span className="report-task-title">
                                    <strong>{task.title}</strong>
                                    <span className="report-task-sub">
                                      {section.code} · {section.name}
                                      <em>{task.priority}</em>
                                      <em>{measureMethodLabel(method)}</em>
                                      {task.blocked && <em className="is-risk">阻塞</em>}
                                      {task.isOverdue && <em className="is-warn">逾期</em>}
                                    </span>
                                  </span>
                                  <span className="report-task-numbers">
                                    <span>
                                      <em>计划</em>
                                      <strong>{task.bacHours ?? 0}h</strong>
                                    </span>
                                    <span>
                                      <em>已记</em>
                                      <strong>{task.acHours ?? 0}h</strong>
                                    </span>
                                    <span>
                                      <em>剩余</em>
                                      <strong>
                                        {task.remainingHours == null ? '—' : `${task.remainingHours}h`}
                                      </strong>
                                    </span>
                                  </span>
                                  {staged && (
                                    <span className={`report-task-badge ${done ? 'is-done' : ''}`}>
                                      {done ? '完成' : '已记录'}
                                    </span>
                                  )}
                                  <ChevronDown size={15} className="report-task-caret" />
                                </button>
                                {staged && !editing && (
                                  <button
                                    type="button"
                                    className="icon-btn report-task-remove"
                                    aria-label="移除进展"
                                    onClick={() => removeItem(task.id)}
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                )}
                              </div>

                              {editing && (
                                <div className="report-task-body">
                                  <div className="report-task-form">
                                    <div className="report-task-core">
                                      <label className="field">
                                        <span>本次工时（小时）</span>
                                        <input
                                          className="input"
                                          type="number"
                                          min="0"
                                          max="12"
                                          step="0.5"
                                          value={inline.hours}
                                          placeholder="例如 3"
                                          onChange={(event) => {
                                            setInlineError('');
                                            setInline((current) => ({ ...current, hours: event.target.value }));
                                          }}
                                        />
                                      </label>
                                      {(method === 'remaining' || method === 'fifty50') && (
                                        <label className="field">
                                          <span>剩余工时（小时）</span>
                                          <input
                                            className="input"
                                            type="number"
                                            min="0"
                                            step="0.5"
                                            value={inline.remainingAfter}
                                            placeholder={`当前 ${task.remainingHours ?? '—'}`}
                                            onChange={(event) => {
                                              const value = event.target.value;
                                              if (
                                                value !== '' &&
                                                Number(value) > Number(task.remainingHours ?? 0)
                                              ) {
                                                setMoreOpen(true);
                                              }
                                              setInlineError('');
                                              setInline((current) => ({ ...current, remainingAfter: value }));
                                            }}
                                          />
                                        </label>
                                      )}
                                      <label className="field">
                                        <span>条目状态</span>
                                        <Select
                                          value={inline.entryStatus}
                                          options={[
                                            { value: 'in_progress', label: '进行中' },
                                            { value: 'blocked', label: '阻塞' },
                                            { value: 'apply_complete', label: '申请完成' }
                                          ]}
                                          onChange={(value) => {
                                            const next = value as DailyEntryStatus;
                                            if (next !== 'in_progress') setMoreOpen(true);
                                            setInlineError('');
                                            setInline((current) => ({ ...current, entryStatus: next }));
                                          }}
                                          ariaLabel="条目状态"
                                        />
                                      </label>
                                    </div>

                                    <button
                                      type="button"
                                      className="report-task-more"
                                      onClick={() => setMoreOpen((open) => !open)}
                                    >
                                      {moreOpen ? '收起更多字段' : '更多字段（检查项 / 数量 / 阻塞 / 证据 / 说明）'}
                                      <ChevronDown size={13} className={moreOpen ? 'is-open' : ''} />
                                    </button>

                                    <div className={`report-task-advanced ${moreOpen ? 'is-open' : ''}`}>
                                      {(method === 'remaining' || method === 'fifty50') &&
                                        inline.remainingAfter !== '' &&
                                        Number(inline.remainingAfter) > Number(task.remainingHours ?? 0) && (
                                          <label className="field">
                                            <span>剩余工时上调原因</span>
                                            <input
                                              className="input"
                                              value={inline.remainingIncreaseReason}
                                              placeholder="为什么比原计划多"
                                              onChange={(event) =>
                                                setInline((current) => ({
                                                  ...current,
                                                  remainingIncreaseReason: event.target.value
                                                }))
                                              }
                                            />
                                          </label>
                                        )}
                                      {method === 'checklist' && (
                                        <div className="field">
                                          <span>检查项勾选</span>
                                          <div className="report-checklist">
                                            {(task.checklist || []).map((item) => {
                                              const baseChecked = item.checked;
                                              const selected = inline.checkedItemIds.includes(item.id);
                                              return (
                                                <label
                                                  key={item.id}
                                                  className={baseChecked ? 'is-checked' : ''}
                                                >
                                                  <Checkbox
                                                    disabled={baseChecked}
                                                    checked={baseChecked || selected}
                                                    onCheckedChange={(value) =>
                                                      setInline((current) => ({
                                                        ...current,
                                                        checkedItemIds: value === true
                                                          ? [...current.checkedItemIds, item.id]
                                                          : current.checkedItemIds.filter((id) => id !== item.id)
                                                      }))
                                                    }
                                                  />
                                                  <span>{item.name}</span>
                                                  <em>权重 {item.weight}</em>
                                                </label>
                                              );
                                            })}
                                            {!(task.checklist || []).length && (
                                              <span className="form-hint">该任务尚未配置检查项</span>
                                            )}
                                          </div>
                                        </div>
                                      )}
                                      {method === 'count' && (
                                        <label className="field">
                                          <span>
                                            完成数量增量（{task.doneCount ?? 0}/{task.totalCount ?? 0}）
                                          </span>
                                          <input
                                            className="input"
                                            type="number"
                                            min="0"
                                            step="1"
                                            value={inline.countDelta}
                                            onChange={(event) =>
                                              setInline((current) => ({
                                                ...current,
                                                countDelta: event.target.value
                                              }))
                                            }
                                          />
                                        </label>
                                      )}
                                      {(method === 'zero100' || method === 'fifty50') && (
                                        <div className="field">
                                          <span>计量说明</span>
                                          <div className="form-hint">
                                            {measureMethodLabel(method)}：进度由验收结果决定，日报只累计工时与证据。
                                          </div>
                                        </div>
                                      )}
                                      {inline.entryStatus === 'blocked' && (
                                        <>
                                          <label className="field">
                                            <span>阻塞原因</span>
                                            <input
                                              className="input"
                                              value={inline.blockReason}
                                              placeholder="卡在哪里"
                                              onChange={(event) =>
                                                setInline((current) => ({
                                                  ...current,
                                                  blockReason: event.target.value
                                                }))
                                              }
                                            />
                                          </label>
                                          <label className="field">
                                            <span>阻塞方</span>
                                            <input
                                              className="input"
                                              value={inline.blockParty}
                                              placeholder="等待谁 / 哪个部门"
                                              onChange={(event) =>
                                                setInline((current) => ({
                                                  ...current,
                                                  blockParty: event.target.value
                                                }))
                                              }
                                            />
                                          </label>
                                        </>
                                      )}
                                      <label className="field">
                                        <span>
                                          证据链接
                                          {inline.entryStatus === 'apply_complete' ? '（必填）' : '（可选）'}
                                        </span>
                                        <input
                                          className="input"
                                          value={inline.evidenceUrl}
                                          placeholder="提交记录、文档或截图链接"
                                          onChange={(event) => {
                                            setInlineError('');
                                            setInline((current) => ({
                                              ...current,
                                              evidenceUrl: event.target.value
                                            }));
                                          }}
                                        />
                                      </label>
                                      <label className="field report-task-note">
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

                                    {inlineError && <p className="report-field-error">{inlineError}</p>}

                                    <div className="report-task-actions">
                                      <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        onClick={() => {
                                          setEditingTask(null);
                                          setInlineError('');
                                        }}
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
                                </div>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="scope-empty">先选择关联项目，任务进展会自动带入。</div>
            )}
          </div>
        </section>

        <section className="report-block">
          <header className="report-block-head">
            <span className="report-block-no">02</span>
            <div>
              <h2>当日小结</h2>
              <p>整体进展、完成情况与阻塞风险</p>
            </div>
          </header>
          <div className="report-block-body">
            <div className="form-grid">
              <label className="field field-span-2">
                <span>当日进展</span>
                <textarea
                  className="textarea"
                  rows={3}
                  value={form.summary}
                  onChange={(event) => updateForm('summary', event.target.value)}
                  placeholder="今天推进了什么、整体节奏如何"
                />
                {summaryError && <p className="report-field-error">请填写当日进展</p>}
              </label>
              <label className="field">
                <span>完成情况</span>
                <textarea
                  className="textarea"
                  rows={3}
                  value={form.completed}
                  onChange={(event) => updateForm('completed', event.target.value)}
                  placeholder="今天收尾的任务与阶段性成果"
                />
              </label>
              <label className="field">
                <span>阻塞与风险</span>
                <textarea
                  className="textarea"
                  rows={3}
                  value={form.blockers}
                  onChange={(event) => updateForm('blockers', event.target.value)}
                  placeholder="需要团队协同或管理者支持的事项"
                />
              </label>
            </div>
          </div>
        </section>

        <section className="report-block">
          <header className="report-block-head">
            <span className="report-block-no">03</span>
            <div>
              <h2>次日计划</h2>
              <p>明天优先推进的关键任务</p>
            </div>
          </header>
          <div className="report-block-body">
            <label className="field">
              <span>次日计划</span>
              <textarea
                className="textarea"
                rows={3}
                value={form.nextPlan}
                onChange={(event) => updateForm('nextPlan', event.target.value)}
                placeholder="明天优先推进的关键任务"
              />
              {nextPlanError && <p className="report-field-error">请填写次日计划</p>}
            </label>
          </div>
        </section>

        <section className="report-block">
          <header className="report-block-head">
            <span className="report-block-no">04</span>
            <div>
              <h2>计划外工作</h2>
              <p>计划外但需要正式排期的工作；随日报提交后由项目负责人审核</p>
            </div>
          </header>
          <div className="report-block-body">
            {tempTasks.length === 0 && existingTempTasks.length === 0 && (
              <div className="scope-empty">今天没有计划外工作，可点击下方按钮添加。</div>
            )}
            {tempTasks.map((row) => (
              <div className="report-temp-row" key={row.key}>
                <div className="form-grid">
                  <label className="field">
                    <span>所属项目</span>
                    <Select
                      value={row.projectId === '' ? '__none__' : String(row.projectId)}
                      options={[
                        { value: '__none__', label: '选择项目' },
                        ...projectIds.map((projectId) => ({
                          value: String(projectId),
                          label: projectMap.get(projectId)?.name || `项目 #${projectId}`
                        }))
                      ]}
                      onChange={(value) =>
                        updateTempTask(row.key, {
                          projectId: value === '__none__' ? '' : Number(value)
                        })
                      }
                      ariaLabel="所属项目"
                    />
                  </label>
                  <label className="field">
                    <span>任务标题</span>
                    <input
                      className="input"
                      value={row.title}
                      placeholder="例如：补做 PLC 联调"
                      onChange={(event) => updateTempTask(row.key, { title: event.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>估算工时</span>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      max={200}
                      value={row.estimateHours}
                      placeholder="小时"
                      onChange={(event) => updateTempTask(row.key, { estimateHours: event.target.value })}
                    />
                    {showIssues && row.title.trim() && !(Number(row.estimateHours) > 0) && (
                      <p className="report-field-error">需要填写估算工时</p>
                    )}
                  </label>
                  <label className="field">
                    <span>负责人</span>
                    <input
                      className="input"
                      value={row.assignee}
                      onChange={(event) => updateTempTask(row.key, { assignee: event.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>计划日期</span>
                    <input
                      className="input"
                      type="date"
                      value={row.planDate}
                      onChange={(event) => updateTempTask(row.key, { planDate: event.target.value })}
                    />
                  </label>
                  <label className="field field-span-2">
                    <span>申请原因</span>
                    <input
                      className="input"
                      value={row.reason}
                      placeholder="说明为什么不在原计划内、需要正式排期"
                      onChange={(event) => updateTempTask(row.key, { reason: event.target.value })}
                    />
                  </label>
                  <div className="field">
                    <span>操作</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => removeTempTask(row.key)}
                    >
                      <Trash2 size={13} /> 移除
                    </button>
                  </div>
                </div>
              </div>
            ))}
            {existingTempTasks.length > 0 && (
              <div className="form-hint report-temp-existing">
                已审核：
                {existingTempTasks
                  .map((task) => `${task.title}（${task.status === 'approved' ? '通过' : '驳回'}）`)
                  .join('、')}
              </div>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={addTempTask}>
              <Plus size={13} /> 添加计划外工作
            </button>
            <div className="form-hint report-temp-hint">
              <ClipboardCheck size={12} /> 审核通过后自动生成任务并追加基线；驳回则归入计划外工作
            </div>
          </div>
        </section>
      </section>

      <div className="report-actionbar">
        <div className="report-actionbar-info">
          <span className="report-actionbar-stats">
            <ListChecks size={14} />
            已记录 <strong>{stagedList.length}</strong> 项 · 合计 <strong>{totalHours}h</strong> · 未填写{' '}
            <strong>{unfilledCount}</strong> 项
          </span>
          {issues.length ? (
            <span className="report-actionbar-issue">
              <CircleAlert size={13} />
              {issues[0].message}
              {issues.length > 1 ? `（共 ${issues.length} 项待补充）` : ''}
            </span>
          ) : (
            <span className="report-actionbar-ok">
              <CheckCircle2 size={13} /> 校验通过，可提交
            </span>
          )}
        </div>
        <div className="report-actionbar-actions">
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
        </div>
      </div>
    </div>
  );
}
