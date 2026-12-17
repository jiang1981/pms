import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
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
import { Avatar, ErrorBlock, LoadingBlock, Modal, ProjectStatusBadge } from './ui';
import { Checkbox } from './ui/checkbox';
import { Select } from './ui/select';
import { useToast } from './Toast';

const dateNavBtnClass =
  'h-6 min-w-6 cursor-pointer rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-[7px] text-[11px] text-[color:var(--ink-600)] enabled:hover:border-[var(--hover-line)] enabled:hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-45';
const dateNavCurrentClass = 'border-[var(--accent-200)] bg-[var(--accent-50)] text-[color:var(--accent-700)]';
const fieldClass =
  'flex min-w-0 flex-col gap-[6px] [&>span]:text-[11px] [&>span]:[font-weight:600] [&>span]:text-[color:var(--ink-600)] [&_.form-hint]:text-[length:var(--text-meta)]';
const scopeEmptyClass =
  'rounded-[10px] border border-dashed border-[var(--line-strong)] p-5 text-center text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const blockHeadClass = 'flex items-start gap-3 px-5 pb-[10px] pt-4 max-[761px]:px-[14px]';
const blockBodyClass = 'px-5 pb-5 pt-1 max-[761px]:px-[14px]';
const blockNoClass =
  'grid h-[26px] w-[26px] flex-none place-items-center rounded-lg bg-[var(--accent-50)] text-[11px] text-[color:var(--accent-700)] [font-family:var(--font-display)] [font-weight:600]';
const taskCaretClass =
  'flex-none text-[color:var(--ink-300)] transition-transform duration-[var(--hover-dur)] max-[761px]:order-2';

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

export default function ReportEditorModal({
  reportId: initialReportId = null,
  presetProjectId = 0,
  presetTaskId = 0,
  presetRemainingHours,
  presetBlocked,
  presetBlocker,
  onClose
}: {
  reportId?: number | null;
  presetProjectId?: number;
  presetTaskId?: number;
  /** P2e：任务行内保存的剩余工时/阻塞直接带入日报条目，避免二次录入 */
  presetRemainingHours?: number | null;
  presetBlocked?: boolean;
  presetBlocker?: string;
  onClose: () => void;
}) {
  // 列表页通过 URL 传入待编辑的日报 ID；新建时为 null
  const id = initialReportId ? String(initialReportId) : undefined;
  const navigate = useNavigate();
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
  // 项目级小结/计划：与个人跨项目小结分开存储，提交时随 projects 一起回写
  const [projectNotes, setProjectNotes] = useState<
    Record<number, { summary: string; plan: string }>
  >({});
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
        .then(({ report, projects: detailSections }) => {
          if (cancelled) return;
          if (report.status === 'submitted') {
            navigate(`/daily-reports/${report.id}`, { replace: true });
            return;
          }
          loadedExisting.current = true;
          setReportId(report.id);
          setReportDate(report.reportDate);
          setProjectIds(report.projectIds);
          setProjectNotes(
            Object.fromEntries(
              detailSections.map((section) => [
                section.projectId,
                { summary: section.summary || '', plan: section.plan || '' }
              ])
            )
          );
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
          navigate(`/daily-reports?editor=${mine.id}`, { replace: true });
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

  /** 新建日报时用草稿里的项目自动小结做初值；只初始化一次，用户清空后不再回填 */
  useEffect(() => {
    if (!draft || loadedExisting.current) return;
    setProjectNotes((current) => {
      const next = { ...current };
      let changed = false;
      draft.sections.forEach((section) => {
        if (!next[section.projectId]) {
          next[section.projectId] = { summary: section.summary, plan: '' };
          changed = true;
        }
      });
      return changed ? next : current;
    });
  }, [draft]);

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

  const openInline = (
    task: DailyReportTask,
    preset?: { remainingAfter?: number | null; blocked?: boolean; blocker?: string }
  ) => {
    const staged = items[task.id];
    setEditingTask(task.id);
    setInlineError('');
    setMoreOpen(false);
    setInline({
      hours: staged ? String(staged.hours || '') : '',
      remainingAfter: staged
        ? staged.remainingAfter
        : preset?.remainingAfter != null
          ? String(preset.remainingAfter)
          : task.remainingHours == null
            ? ''
            : String(task.remainingHours),
      remainingIncreaseReason: staged?.remainingIncreaseReason || '',
      checkedItemIds: staged?.checkedItemIds || [],
      countDelta: staged ? String(staged.countDelta || '') : '',
      entryStatus: staged ? staged.entryStatus : preset?.blocked ? 'blocked' : 'in_progress',
      note: staged?.note || '',
      blockReason: staged?.blockReason || (preset?.blocked ? preset?.blocker || '' : ''),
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
        openInline(task, {
          remainingAfter: presetRemainingHours,
          blocked: presetBlocked,
          blocker: presetBlocker
        });
        break;
      }
    }
  }, [presetTaskId, presetRemainingHours, presetBlocked, presetBlocker, sections]);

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

  const updateProjectNote = (
    projectId: number,
    key: 'summary' | 'plan',
    value: string
  ) => {
    setFormTouched(true);
    setShowIssues(false);
    setProjectNotes((current) => {
      const previous = current[projectId] || { summary: '', plan: '' };
      return { ...current, [projectId]: { ...previous, [key]: value } };
    });
  };

  /** 至少一个项目写了小结或计划，即可满足提交校验；全局字段不再是必填 */
  const hasProjectNotes = () =>
    projectIds.some((projectId) => {
      const note = projectNotes[projectId];
      return Boolean(note && (note.summary.trim() || note.plan.trim()));
    });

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
    if (!hasProjectNotes()) {
      if (!form.summary.trim()) {
        issues.push({
          key: 'summary',
          message: '请填写至少一个项目的小结或计划，或补充个人当日进展'
        });
      }
      if (!form.nextPlan.trim()) {
        issues.push({
          key: 'nextPlan',
          message: '请填写至少一个项目的小结或计划，或补充个人次日计划'
        });
      }
    }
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
        projects: projectIds.map((projectId) => ({
          projectId,
          summary: (projectNotes[projectId]?.summary || '').trim(),
          plan: (projectNotes[projectId]?.plan || '').trim()
        })),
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
          result.makeup?.hint
            ? result.makeup.hint
            : changes.length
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
  const summaryError = showIssues && !hasProjectNotes() && !form.summary.trim();
  const nextPlanError = showIssues && !hasProjectNotes() && !form.nextPlan.trim();

  if (loadError) {
    return (
      <Modal
        open
        onClose={onClose}
        width={1040}
        title={reportId ? '编辑日报' : '写今日日报'}
        footer={
          <button className="btn btn-secondary" onClick={onClose}>
            关闭
          </button>
        }
      >
        <ErrorBlock message={loadError} onRetry={onClose} />
      </Modal>
    );
  }

  if (projectsLoading) {
    return (
      <Modal open onClose={onClose} width={1040} title={reportId ? '编辑日报' : '写今日日报'}>
        <LoadingBlock label="正在加载项目与任务…" />
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      width={1040}
      title={reportId ? '编辑日报' : '写今日日报'}
      subtitle={
        isGlobal
          ? '以团队负责人身份记录当日进展；提交后同步任务进度、项目健康度与燃尽图。'
          : '记录你今天负责的项目与任务进展；提交后自动写回任务，草稿不会改动任何进度。'
      }
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-[6px_16px]">
            <span className="inline-flex items-center gap-[5px] text-[11px] text-[color:var(--ink-500)] [&_strong]:text-[12.5px] [&_strong]:text-[color:var(--ink-900)]">
              <ListChecks size={13} />
              已记录 <strong>{stagedList.length}</strong> 项 · 合计 <strong>{totalHours}h</strong> · 未填写{' '}
              <strong>{unfilledCount}</strong> 项
            </span>
            {issues.length ? (
              <span className="inline-flex items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--danger-600)]">
                <CircleAlert size={12} />
                {issues[0].message}
                {issues.length > 1 ? `（共 ${issues.length} 项待补充）` : ''}
              </span>
            ) : (
              <span className="inline-flex items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--accent-700)]">
                <CheckCircle2 size={12} /> 校验通过，可提交
              </span>
            )}
          </div>
          <div className="flex flex-none gap-2 max-[561px]:w-full max-[561px]:[&_.btn]:flex-1 max-[561px]:[&_.btn]:justify-center">
            <button className="btn btn-secondary" onClick={() => persist('draft')} disabled={saving !== null}>
              {saving === 'draft' ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
              保存草稿
            </button>
            <button className="btn btn-primary" onClick={() => persist('submit')} disabled={saving !== null}>
              {saving === 'submit' ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
              提交日报
            </button>
          </div>
        </div>
      }
    >
      <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface)]">
        <header className="border-b border-[var(--line)] bg-[var(--surface-soft)] p-[18px_20px] max-[761px]:px-[14px]">
          <div className="flex flex-wrap items-center gap-[14px_28px] max-[761px]:gap-3">
            <div>
              <span className="mb-1 block text-[length:var(--text-meta)] tracking-[0.04em] text-[color:var(--ink-400)]">日报日期</span>
              <strong className="mr-2 text-[17px] text-[color:var(--ink-900)]">{formatDate(reportDate, true)}</strong>
              <span className="text-[11px] text-[color:var(--ink-500)]">{reportDate === today ? '今天' : '历史日报'}</span>
              <div className="ml-[10px] inline-flex items-center gap-1 align-middle">
                <button
                  type="button"
                  aria-label="前一天"
                  className={dateNavBtnClass}
                  onClick={() => setReportDate(shiftDate(reportDate, -1))}
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  className={`${dateNavBtnClass} ${reportDate === today ? dateNavCurrentClass : ''}`}
                  onClick={() => setReportDate(today)}
                >
                  今天
                </button>
                <button
                  type="button"
                  aria-label="后一天"
                  className={dateNavBtnClass}
                  disabled={reportDate >= today}
                  onClick={() => setReportDate(shiftDate(reportDate, 1))}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
            <div>
              <span className="mb-1 block text-[length:var(--text-meta)] tracking-[0.04em] text-[color:var(--ink-400)]">填报人</span>
              <span className="inline-flex items-center gap-[7px] text-[12.5px] text-[color:var(--ink-800)]">
                <Avatar name={actor?.name || '我'} size={20} />
                <strong>{actor?.name || '我'}</strong>
                {actor?.roleLabel && (
                  <em className="text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)]">{actor.roleLabel}</em>
                )}
              </span>
            </div>
            <div className="ml-auto flex flex-wrap gap-[8px_18px] text-[11.5px] text-[color:var(--ink-500)] [&_.is-warn>strong]:text-[color:var(--warning-700)] [&_strong]:text-[14px] [&_strong]:text-[color:var(--ink-900)] max-[761px]:ml-0 max-[761px]:w-full max-[761px]:justify-between max-[761px]:border-x-0 max-[761px]:border-b-0 max-[761px]:border-t max-[761px]:border-dashed max-[761px]:border-[var(--line)] max-[761px]:pt-[10px] max-[481px]:gap-[6px_10px] max-[481px]:text-[length:var(--text-meta)] max-[481px]:[&_strong]:text-[12.5px]">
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

          {reportDate < today ? (
            <div className="mt-[13px] rounded-[10px] border border-[var(--info-100)] bg-[var(--info-50)] px-[12px] py-[9px] text-[11px] leading-[1.7] text-[color:var(--info-700)]">
              <strong className="mr-1 font-semibold">补交上一期说明</strong>
              提交后按该期周报状态处理：① 周报未生成时，生成会纳入；② 已生成未锁定时，负责人可重新生成，确认进度会重置；③ 已锁定则不写入，可在下一期「上期结转」查看。
            </div>
          ) : null}

          <div className="mt-[14px] border-x-0 border-b-0 border-t border-dashed border-[var(--line)] pt-[14px]">
            <div className="flex flex-wrap items-center gap-[7px]">
              <span className="mr-1 block text-[length:var(--text-meta)] tracking-[0.04em] text-[color:var(--ink-400)]">当天关联项目</span>
              {selectedProjects.map((project) => (
                <span
                  className="inline-flex items-center gap-[6px] rounded-full border border-[var(--accent-200)] bg-[var(--accent-50)] py-1 pl-[9px] pr-[6px] text-[11px] text-[color:var(--ink-600)] [&>span]:text-[length:var(--text-meta)] [&>span]:tracking-[0.04em] [&>span]:text-[color:var(--accent-700)] [&>span]:[font-family:var(--font-display)] [&_button]:h-[17px] [&_button]:w-[17px] [&_button]:cursor-pointer [&_button]:rounded-full [&_button]:border-0 [&_button]:bg-transparent [&_button]:leading-none [&_button]:text-[color:var(--ink-400)] [&_button:hover]:bg-[var(--surface-muted)] [&_button:hover]:text-[color:var(--danger-600)] [&_strong]:text-[11.5px] [&_strong]:text-[color:var(--ink-800)] [&_strong]:[font-weight:600]"
                  key={project.id}
                >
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
                <ChevronDown size={13} className={scopeOpen ? 'rotate-180' : ''} />
              </button>
            </div>
            {scopeOpen && (
              <div className="mt-3 rounded-[10px] border border-[var(--line-soft)] bg-[var(--surface)] p-3">
                <div className="mb-[10px] flex items-center gap-[10px] [&>span]:h-[10px] [&>span]:w-px [&>span]:bg-[var(--line)] [&_button]:cursor-pointer [&_button]:border-0 [&_button]:bg-transparent [&_button]:p-0 [&_button]:text-[11px] [&_button]:text-[color:var(--accent-700)]">
                  <button type="button" onClick={() => setProjectIds(openProjects.map((project) => project.id))}>
                    全选
                  </button>
                  <span />
                  <button type="button" onClick={() => setProjectIds([])}>
                    清空
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2 max-[901px]:grid-cols-2 max-[761px]:grid-cols-1">
                  {openProjects.map((project) => {
                    const selected = projectIds.includes(project.id);
                    return (
                      <button
                        type="button"
                        key={project.id}
                        className={`flex cursor-pointer items-start gap-2 rounded-[9px] border p-[9px_10px] text-left transition-colors ${
                          selected
                            ? 'border-[var(--accent-200)] bg-[var(--accent-50)]'
                            : 'border-[var(--line)] bg-[var(--surface)] hover:border-[var(--hover-line)] hover:bg-[var(--surface-hover)]'
                        }`}
                        onClick={() => toggleProject(project.id)}
                      >
                        <span
                          className={`mt-[2px] grid h-[15px] w-[15px] flex-none place-items-center rounded-[4px] border text-[var(--surface)] ${
                            selected
                              ? 'border-[var(--accent-600)] bg-[var(--accent-600)]'
                              : 'border-[var(--field-line)]'
                          }`}
                        >
                          {selected && <Check size={11} />}
                        </span>
                        <span className="flex min-w-0 flex-col gap-[3px]">
                          <span className="flex items-center gap-[6px]">
                            <span className="text-[length:var(--text-meta)] tracking-[0.04em] text-[color:var(--accent-700)] [font-family:var(--font-display)]">
                              {project.code}
                            </span>
                            <ProjectStatusBadge status={project.status} />
                          </span>
                          <strong className="text-[12px] text-[color:var(--ink-800)] [font-weight:600]">
                            {project.name}
                          </strong>
                          <span className="inline-flex items-center gap-1 text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                            <Avatar name={project.owner} size={13} /> {project.owner} · {project.progress}%
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                {!openProjects.length && <div className={scopeEmptyClass}>当前还没有可关联的项目。</div>}
              </div>
            )}
          </div>
          {showIssues && !projectIds.length && (
            <p className="m-0 text-[length:var(--text-meta)] leading-[1.5] text-[color:var(--danger-600)]">
              请至少选择一个关联项目
            </p>
          )}
        </header>

        <section className="border-t border-[var(--line)] [&:first-of-type]:border-t-0">
          <header className={blockHeadClass}>
            <span className={blockNoClass}>01</span>
            <div>
              <h2 className="m-0 text-[14px] text-[color:var(--ink-900)]">任务进展</h2>
              <p className="mt-[3px] text-[11px] leading-[1.6] text-[color:var(--ink-400)]">
                按任务聚合；点开条目填写今日工时、剩余与证据，提交后统一写回项目
              </p>
            </div>
            <span className="ml-auto flex-none text-[11px] text-[color:var(--ink-500)]">
              {stagedList.length}/{taskEntries.length} 项
            </span>
          </header>
          <div className={blockBodyClass}>
            {draftLoading && !sections.length ? (
              <LoadingBlock label="正在加载任务…" />
            ) : sections.length ? (
              <div className="flex flex-col gap-4">
                {sections.map((section) => {
                  const tasks = section.tasks.filter((task) => allowedTask(task, section.projectId));
                  if (!tasks.length) return null;
                  return (
                    <div key={section.projectId}>
                      <header className="flex items-center gap-2 border-b border-[var(--line-soft)] px-[2px] pb-2 pt-[6px]">
                        <span className="text-[length:var(--text-meta)] tracking-[0.04em] text-[color:var(--accent-700)] [font-family:var(--font-display)]">
                          {section.code}
                        </span>
                        <strong className="text-[12.5px] text-[color:var(--ink-800)]">{section.name}</strong>
                        <span className="inline-flex items-center gap-1 text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                          <Avatar name={section.owner} size={13} /> {section.owner} · 项目 {section.progress}%
                        </span>
                        <span className="ml-auto text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                          {tasks.filter((task) => items[task.id]).length}/{tasks.length}
                        </span>
                      </header>
                      <div className="flex flex-col">
                        {tasks.map((task) => {
                          const staged = items[task.id];
                          const editing = editingTask === task.id;
                          const method = task.measureMethod || 'remaining';
                          const done = stageDone(staged, task);
                          return (
                            <article
                              className={`border-b border-[var(--line-soft)] last:border-b-0 ${
                                editing ? 'bg-[var(--surface-hover)]' : ''
                              }`}
                              key={task.id}
                            >
                              <div className="flex items-stretch gap-1">
                                <button
                                  type="button"
                                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-[14px] border-0 bg-transparent p-[11px_4px] text-left max-[761px]:flex-wrap max-[761px]:gap-2"
                                  aria-expanded={editing}
                                  onClick={() => (editing ? setEditingTask(null) : openInline(task))}
                                >
                                  <span className="flex min-w-0 flex-1 flex-col gap-1 max-[761px]:flex-[1_1_100%]">
                                    <strong className="text-[12.5px] leading-[1.45] text-[color:var(--ink-800)] [font-weight:600]">
                                      {task.title}
                                    </strong>
                                    <span className="flex flex-wrap items-center gap-[6px] text-[length:var(--text-meta)] text-[color:var(--ink-400)] [&_em.is-risk]:bg-[var(--danger-50)] [&_em.is-risk]:text-[color:var(--danger-600)] [&_em.is-warn]:bg-[var(--warning-50)] [&_em.is-warn]:text-[color:var(--warning-700)] [&_em]:rounded-full [&_em]:bg-[var(--surface-muted)] [&_em]:px-[6px] [&_em]:py-[1px] [&_em]:text-[length:var(--text-meta)] [&_em]:not-italic [&_em]:text-[color:var(--ink-500)]">
                                      {section.code} · {section.name}
                                      <em>{task.priority}</em>
                                      <em>{measureMethodLabel(method)}</em>
                                      {task.blocked && <em className="is-risk">阻塞</em>}
                                      {task.isOverdue && <em className="is-warn">逾期</em>}
                                    </span>
                                  </span>
                                  <span className="flex flex-none items-center gap-4 max-[761px]:order-3 max-[761px]:w-full max-[761px]:justify-between max-[761px]:gap-2 max-[761px]:border-x-0 max-[761px]:border-b-0 max-[761px]:border-t max-[761px]:border-dashed max-[761px]:border-[var(--line-soft)] max-[761px]:pt-[6px] [&>span]:flex [&>span]:flex-col [&>span]:items-end [&>span]:gap-[2px] max-[761px]:[&>span]:items-start">
                                    <span>
                                      <em className="text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)]">计划</em>
                                      <strong className="text-[12.5px] text-[color:var(--ink-800)] [font-variant-numeric:tabular-nums] [font-weight:600] max-[481px]:text-[12px]">
                                        {task.bacHours ?? 0}h
                                      </strong>
                                    </span>
                                    <span>
                                      <em className="text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)]">已记</em>
                                      <strong className="text-[12.5px] text-[color:var(--ink-800)] [font-variant-numeric:tabular-nums] [font-weight:600] max-[481px]:text-[12px]">
                                        {task.acHours ?? 0}h
                                      </strong>
                                    </span>
                                    <span>
                                      <em className="text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)]">剩余</em>
                                      <strong className="text-[12.5px] text-[color:var(--ink-800)] [font-variant-numeric:tabular-nums] [font-weight:600] max-[481px]:text-[12px]">
                                        {task.remainingHours == null ? '—' : `${task.remainingHours}h`}
                                      </strong>
                                    </span>
                                  </span>
                                  {staged && (
                                    <span
                                      className={`flex-none whitespace-nowrap rounded-full px-[7px] py-[2px] text-[length:var(--text-meta)] max-[761px]:order-2 max-[761px]:ml-auto ${
                                        done
                                          ? 'bg-[var(--accent-600)] text-white'
                                          : 'bg-[var(--accent-50)] text-[color:var(--accent-700)]'
                                      }`}
                                    >
                                      {done ? '完成' : '已记录'}
                                    </span>
                                  )}
                                  <ChevronDown
                                    size={15}
                                    className={`${taskCaretClass} ${editing ? 'rotate-180' : ''}`}
                                  />
                                </button>
                                {staged && !editing && (
                                  <button
                                    type="button"
                                    className="mr-[2px] inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center self-center rounded-[6px] border-0 bg-transparent p-0 text-[var(--ink-400)] transition-[background,color] duration-[160ms] hover:bg-[var(--surface-muted)] hover:text-[var(--ink-700)]"
                                    aria-label="移除进展"
                                    onClick={() => removeItem(task.id)}
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                )}
                              </div>

                              {editing && (
                                <div className="px-1 pb-4 pt-[2px]">
                                  <div className="flex flex-col gap-3 border-x-0 border-b-0 border-t border-dashed border-[var(--line)] pt-[14px]">
                                    <div className="grid grid-cols-3 gap-3 max-[901px]:grid-cols-2 max-[761px]:grid-cols-1">
                                      <label className={fieldClass}>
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
                                        <label className={fieldClass}>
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
                                      <label className={fieldClass}>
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
                                      className="hidden cursor-pointer items-center gap-[5px] self-start border-0 bg-transparent p-0 text-[11px] text-[color:var(--accent-700)] max-[761px]:inline-flex"
                                      onClick={() => setMoreOpen((open) => !open)}
                                    >
                                      {moreOpen ? '收起更多字段' : '更多字段（检查项 / 数量 / 阻塞 / 证据 / 说明）'}
                                      <ChevronDown
                                        size={13}
                                        className={`transition-transform duration-150 ${moreOpen ? 'rotate-180' : ''}`}
                                      />
                                    </button>

                                    <div
                                      className={`grid grid-cols-2 gap-3 max-[761px]:hidden max-[761px]:grid-cols-1 ${
                                        moreOpen ? 'max-[761px]:!grid' : ''
                                      }`}
                                    >
                                      {(method === 'remaining' || method === 'fifty50') &&
                                        inline.remainingAfter !== '' &&
                                        Number(inline.remainingAfter) > Number(task.remainingHours ?? 0) && (
                                          <label className={fieldClass}>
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
                                        <div className={fieldClass}>
                                          <span>检查项勾选</span>
                                          <div className="flex flex-col gap-[6px] [&_label.is-checked]:opacity-55 [&_label_em]:ml-auto [&_label_em]:text-[length:var(--text-meta)] [&_label_em]:not-italic [&_label_em]:text-[color:var(--ink-400)] [&_label]:flex [&_label]:items-center [&_label]:gap-[7px] [&_label]:text-[11.5px] [&_label]:text-[color:var(--ink-600)]">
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
                                        <label className={fieldClass}>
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
                                        <div className={fieldClass}>
                                          <span>计量说明</span>
                                          <div className="form-hint">
                                            {measureMethodLabel(method)}：进度由验收结果决定，日报只累计工时与证据。
                                          </div>
                                        </div>
                                      )}
                                      {inline.entryStatus === 'blocked' && (
                                        <>
                                          <label className={fieldClass}>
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
                                          <label className={fieldClass}>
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
                                      <label className={fieldClass}>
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
                                      <label className={`${fieldClass} col-span-2 max-[761px]:col-span-1`}>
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

                                    {inlineError && (
                                      <p className="m-0 text-[length:var(--text-meta)] leading-[1.5] text-[color:var(--danger-600)]">
                                        {inlineError}
                                      </p>
                                    )}

                                    <div className="flex justify-end gap-2 pt-[2px]">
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
              <div className={scopeEmptyClass}>先选择关联项目，任务进展会自动带入。</div>
            )}
          </div>
        </section>

        <section className="border-t border-[var(--line)] [&:first-of-type]:border-t-0">
          <header className={blockHeadClass}>
            <span className={blockNoClass}>02</span>
            <div>
              <h2 className="m-0 text-[14px] text-[color:var(--ink-900)]">项目小结与计划</h2>
              <p className="mt-[3px] text-[11px] leading-[1.6] text-[color:var(--ink-400)]">
                按项目分别填写当日小结与次日计划；项目日报页签直接取这里的内容
              </p>
            </div>
          </header>
          <div className={blockBodyClass}>
            {!selectedProjects.length ? (
              <div className={scopeEmptyClass}>先选择关联项目，再填写每个项目的小结与计划。</div>
            ) : (
              <div className="flex flex-col gap-4">
                {selectedProjects.map((project) => {
                  const note = projectNotes[project.id] || { summary: '', plan: '' };
                  const generated = sections.find(
                    (section) => section.projectId === project.id
                  )?.summary;
                  return (
                    <div
                      className="rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] p-3"
                      key={project.id}
                    >
                      <div className="mb-2 flex flex-wrap items-center gap-[7px]">
                        <span className="text-[length:var(--text-meta)] tracking-[0.04em] text-[color:var(--accent-700)] [font-family:var(--font-display)]">
                          {project.code}
                        </span>
                        <strong className="text-[12.5px] text-[color:var(--ink-800)] [font-weight:600]">
                          {project.name}
                        </strong>
                        <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                          整体进度 {project.progress}%
                        </span>
                      </div>
                      <div className="form-grid">
                        <label className={fieldClass}>
                          <span>该项目当日小结</span>
                          <textarea
                            className="textarea"
                            rows={3}
                            value={note.summary}
                            onChange={(event) =>
                              updateProjectNote(project.id, 'summary', event.target.value)
                            }
                            placeholder="该项目今天推进了什么、完成了什么、有什么风险"
                          />
                        </label>
                        <label className={fieldClass}>
                          <span>该项目次日计划</span>
                          <textarea
                            className="textarea"
                            rows={3}
                            value={note.plan}
                            onChange={(event) =>
                              updateProjectNote(project.id, 'plan', event.target.value)
                            }
                            placeholder="该项目明天优先推进的任务"
                          />
                        </label>
                      </div>
                      {generated && note.summary === generated && (
                        <p className="m-0 mt-[6px] text-[length:var(--text-meta)] leading-[1.5] text-[color:var(--ink-400)]">
                          小结已按当天点检自动生成，可直接修改；不需要时可清空。
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <section className="border-t border-[var(--line)] [&:first-of-type]:border-t-0">
          <header className={blockHeadClass}>
            <span className={blockNoClass}>03</span>
            <div>
              <h2 className="m-0 text-[14px] text-[color:var(--ink-900)]">个人当日小结（跨项目）</h2>
              <p className="mt-[3px] text-[11px] leading-[1.6] text-[color:var(--ink-400)]">
                项目进展已在上方按项目填写，这里只补充跨项目的整体节奏、完成情况与阻塞风险，避免重复
              </p>
            </div>
          </header>
          <div className={blockBodyClass}>
            <div className="form-grid">
              <label className={fieldClass}>
                <span>个人当日进展</span>
                <textarea
                  className="textarea"
                  rows={3}
                  value={form.summary}
                  onChange={(event) => updateForm('summary', event.target.value)}
                  placeholder="跨项目的整体节奏；只负责一个项目且已写项目小结时可留空"
                />
                {summaryError && <p className="m-0 text-[length:var(--text-meta)] leading-[1.5] text-[color:var(--danger-600)]">请填写至少一个项目的小结或计划，或补充个人当日进展</p>}
              </label>
              <label className={fieldClass}>
                <span>完成情况</span>
                <textarea
                  className="textarea"
                  rows={3}
                  value={form.completed}
                  onChange={(event) => updateForm('completed', event.target.value)}
                  placeholder="今天收尾的任务与阶段性成果"
                />
              </label>
              <label className={fieldClass}>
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

        <section className="border-t border-[var(--line)] [&:first-of-type]:border-t-0">
          <header className={blockHeadClass}>
            <span className={blockNoClass}>04</span>
            <div>
              <h2 className="m-0 text-[14px] text-[color:var(--ink-900)]">个人次日计划（跨项目）</h2>
              <p className="mt-[3px] text-[11px] leading-[1.6] text-[color:var(--ink-400)]">
                项目级次日计划已在上方填写，这里只补充跨项目的个人安排
              </p>
            </div>
          </header>
          <div className={blockBodyClass}>
            <label className={fieldClass}>
              <span>个人次日计划</span>
              <textarea
                className="textarea"
                rows={3}
                value={form.nextPlan}
                onChange={(event) => updateForm('nextPlan', event.target.value)}
                placeholder="跨项目的个人安排；项目计划已写时可留空"
              />
              {nextPlanError && <p className="m-0 text-[length:var(--text-meta)] leading-[1.5] text-[color:var(--danger-600)]">请填写至少一个项目的小结或计划，或补充个人次日计划</p>}
            </label>
          </div>
        </section>

        <section className="border-t border-[var(--line)] [&:first-of-type]:border-t-0">
          <header className={blockHeadClass}>
            <span className={blockNoClass}>05</span>
            <div>
              <h2 className="m-0 text-[14px] text-[color:var(--ink-900)]">计划外工作</h2>
              <p className="mt-[3px] text-[11px] leading-[1.6] text-[color:var(--ink-400)]">计划外但需要正式排期的工作；随日报提交后由项目负责人审核</p>
            </div>
          </header>
          <div className={blockBodyClass}>
            {tempTasks.length === 0 && existingTempTasks.length === 0 && (
              <div className={scopeEmptyClass}>今天没有计划外工作，可点击下方按钮添加。</div>
            )}
            {tempTasks.map((row) => (
              <div className="border-x-0 border-t-0 border-b border-dashed border-[var(--line-soft)] py-[14px] first:pt-1" key={row.key}>
                <div className="form-grid">
                  <label className={fieldClass}>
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
                  <label className={fieldClass}>
                    <span>任务标题</span>
                    <input
                      className="input"
                      value={row.title}
                      placeholder="例如：补做 PLC 联调"
                      onChange={(event) => updateTempTask(row.key, { title: event.target.value })}
                    />
                  </label>
                  <label className={fieldClass}>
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
                      <p className="m-0 text-[length:var(--text-meta)] leading-[1.5] text-[color:var(--danger-600)]">需要填写估算工时</p>
                    )}
                  </label>
                  <label className={fieldClass}>
                    <span>负责人</span>
                    <input
                      className="input"
                      value={row.assignee}
                      onChange={(event) => updateTempTask(row.key, { assignee: event.target.value })}
                    />
                  </label>
                  <label className={fieldClass}>
                    <span>计划日期</span>
                    <input
                      className="input"
                      type="date"
                      value={row.planDate}
                      onChange={(event) => updateTempTask(row.key, { planDate: event.target.value })}
                    />
                  </label>
                  <label className={fieldClass}>
                    <span>申请原因</span>
                    <input
                      className="input"
                      value={row.reason}
                      placeholder="说明为什么不在原计划内、需要正式排期"
                      onChange={(event) => updateTempTask(row.key, { reason: event.target.value })}
                    />
                  </label>
                  <div className={fieldClass}>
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
              <div className="my-[10px] form-hint">
                已审核：
                {existingTempTasks
                  .map((task) => `${task.title}（${task.status === 'approved' ? '通过' : '驳回'}）`)
                  .join('、')}
              </div>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={addTempTask}>
              <Plus size={13} /> 添加计划外工作
            </button>
            <div className="form-hint mt-[10px] inline-flex items-center gap-[5px]">
              <ClipboardCheck size={12} /> 审核通过后自动生成任务并追加基线；驳回则归入计划外工作
            </div>
          </div>
        </section>
      </section>
    </Modal>
  );
}
