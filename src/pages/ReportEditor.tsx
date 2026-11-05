import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  FileLock2,
  Layers,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  TrendingUp
} from 'lucide-react';
import { api } from '../lib/api';
import type { ReportProjectSection, ReportSectionTask, ReportSnapshot } from '../lib/types';
import { CURRENT_USER, MEMBERS, roleOf } from '../lib/constants';
import { getIdentity } from '../lib/identity';
import { useSession } from '../lib/session';
import {
  addDays,
  endOfWeek,
  formatDateRange,
  startOfWeek,
  timeAgo,
  toDateInput,
  weekLabel
} from '../lib/format';
import { useApi } from '../hooks/useApi';
import {
  Avatar,
  ErrorBlock,
  FormField,
  LoadingBlock,
  PageHeader,
  ProgressBar,
  ProjectStatusBadge,
  ReportStatusBadge,
  Spinner
} from '../components/ui';
import ReportCheckinPanel from '../components/ReportCheckinPanel';
import { MemberPicker } from '../components/MemberPicker';
import { useToast } from '../components/Toast';
import './reports.css';

interface EditorForm {
  title: string;
  weekStart: string;
  weekEnd: string;
  author: string;
  projectIds: number[];
  summary: string;
  nextPlan: string;
  risks: string;
}

interface AutoDraft {
  summary: string;
  nextPlan: string;
  risks: string;
}

function createInitialForm(): EditorForm {
  return {
    title: '',
    weekStart: startOfWeek(),
    weekEnd: endOfWeek(),
    author: getIdentity() || CURRENT_USER.name,
    projectIds: [],
    summary: '',
    nextPlan: '',
    risks: ''
  };
}

export default function ReportEditor() {
  const { id } = useParams();
  const isEditing = Boolean(id);
  const navigate = useNavigate();
  const { toast } = useToast();
  const { actor, can } = useSession();

  const reportQuery = useApi(
    () => (id ? api.getReport(id) : Promise.resolve(null)),
    [id]
  );
  const projectQuery = useApi(() => api.getProjects(), []);

  const [form, setForm] = useState<EditorForm>(createInitialForm);
  const [snapshot, setSnapshot] = useState<ReportSnapshot | null>(null);
  const [autoDraft, setAutoDraft] = useState<AutoDraft | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [snapshotStale, setSnapshotStale] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState<'draft' | 'publish' | null>(null);
  const [error, setError] = useState('');
  const autoPreviewRequested = useRef(false);
  const autoTitleRef = useRef('');

  const report = reportQuery.data?.report ?? null;
  const projects = projectQuery.data?.projects ?? [];
  const isPublished = report?.status === 'published';
  const loading = (!initialized && isEditing && reportQuery.loading) || projectQuery.loading;

  useEffect(() => {
    if (!isEditing || initialized || !report) return;
    setForm({
      title: report.title,
      weekStart: report.weekStart,
      weekEnd: report.weekEnd,
      author: report.author,
      projectIds: report.projectIds,
      summary: report.summary,
      nextPlan: report.nextPlan,
      risks: report.risks
    });
    setSnapshot(report.snapshot);
    setInitialized(true);
  }, [isEditing, initialized, report]);

  async function requestPreview(
    projectIds: number[],
    weekStart: string,
    weekEnd: string,
    initial = false,
    doneLabel?: string
  ) {
    if (!projectIds.length) {
      setError('请至少选择一个项目后再汇总数据');
      return;
    }
    setPreviewing(true);
    setError('');
    try {
      const draft = await api.previewReport({ weekStart, weekEnd, projectIds });
      setSnapshot(draft.snapshot);
      setAutoDraft({
        summary: draft.summary,
        nextPlan: draft.nextPlan,
        risks: draft.risks
      });
      const nextTitle = draft.defaultTitle || `${weekLabel(weekStart)} · 项目周报`;
      const previousAutoTitle = autoTitleRef.current;
      autoTitleRef.current = nextTitle;
      setForm((prev) => {
        const titleUntouched =
          !prev.title.trim() || Boolean(previousAutoTitle && prev.title === previousAutoTitle);
        const summaryUntouched = !prev.summary.trim() || prev.summary === autoDraft?.summary;
        const nextPlanUntouched = !prev.nextPlan.trim() || prev.nextPlan === autoDraft?.nextPlan;
        const risksUntouched = !prev.risks.trim() || prev.risks === autoDraft?.risks;
        return {
          ...prev,
          title: titleUntouched ? nextTitle : prev.title,
          summary: initial || summaryUntouched ? draft.summary : prev.summary,
          nextPlan: initial || nextPlanUntouched ? draft.nextPlan : prev.nextPlan,
          risks: initial || risksUntouched ? draft.risks : prev.risks
        };
      });
      setSnapshotStale(false);
      toast(doneLabel ?? (initial ? '已根据项目数据生成周报草稿' : '数据快照已重新汇总'));
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setPreviewing(false);
    }
  }

  useEffect(() => {
    if (isEditing || !projectQuery.data || autoPreviewRequested.current) return;
    const available = projectQuery.data.projects;
    const active = available.filter(
      (project) => project.status === 'in_progress' || project.status === 'planning'
    );
    const ids = (active.length ? active : available).map((project) => project.id);
    if (!ids.length) return;
    autoPreviewRequested.current = true;
    setForm((prev) => ({ ...prev, projectIds: ids }));
    void requestPreview(ids, form.weekStart, form.weekEnd, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing, projectQuery.data]);

  const updateForm = (patch: Partial<EditorForm>) => {
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const updateScope = (patch: Partial<EditorForm>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setSnapshotStale(true);
  };

  const shiftWeek = (offset: number) => {
    updateScope({
      weekStart: toDateInput(addDays(form.weekStart, offset * 7)),
      weekEnd: toDateInput(addDays(form.weekEnd, offset * 7))
    });
  };

  const resetWeek = () => {
    updateScope({ weekStart: startOfWeek(), weekEnd: endOfWeek() });
  };

  const toggleProject = (projectId: number) => {
    const selected = form.projectIds.includes(projectId);
    updateScope({
      projectIds: selected
        ? form.projectIds.filter((item) => item !== projectId)
        : [...form.projectIds, projectId]
    });
  };

  const selectAllProjects = () => {
    updateScope({ projectIds: projects.map((project) => project.id) });
  };

  const applyAutoDraft = () => {
    if (!autoDraft) return;
    setForm((prev) => ({ ...prev, ...autoDraft }));
    toast('已填入自动汇总文案');
  };

  const handleCheckedIn = (task: ReportSectionTask) => {
    void requestPreview(
      form.projectIds,
      form.weekStart,
      form.weekEnd,
      false,
      `已记录「${task.title}」的进度点检`
    );
  };

  const validate = (forPublish: boolean) => {
    if (!form.weekStart || !form.weekEnd) return '请选择完整的统计周期';
    if (form.weekEnd < form.weekStart) return '结束日期不能早于开始日期';
    if (!form.projectIds.length) return '请至少选择一个项目';
    if (!form.summary.trim()) return '请填写本周综述，或先自动汇总数据';
    if (forPublish && !form.nextPlan.trim()) return '发布前请先完善下周计划';
    return '';
  };

  const handleSubmit = async (publish: boolean) => {
    const problem = validate(publish);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(publish ? 'publish' : 'draft');
    setError('');
    try {
      const payload = {
        title: form.title.trim() || `${weekLabel(form.weekStart)} · 项目周报`,
        weekStart: form.weekStart,
        weekEnd: form.weekEnd,
        summary: form.summary,
        nextPlan: form.nextPlan,
        risks: form.risks,
        projectIds: form.projectIds,
        author: form.author
      };
      const saved = isEditing
        ? (await api.updateReport(id!, payload)).report
        : (await api.createReport(payload)).report;
      if (publish) {
        await api.publishReport(saved.id);
        toast('周报已发布，内容与数据快照已归档');
      } else {
        toast('周报草稿已保存');
      }
      navigate(`/reports/${saved.id}`);
    } catch (requestError) {
      setError((requestError as Error).message);
      setSaving(null);
    }
  };

  const currentWeek = weekLabel(form.weekStart);
  const coveredProjects = projects.filter((project) => form.projectIds.includes(project.id));
  // 撰写人候选与后端数据范围一致：非「全部」档位只能以自己的名义编写
  const selfName = actor?.name ?? CURRENT_USER.name;
  const roster = actor?.dataScope === 'all'
    ? MEMBERS.map((member) => ({ name: member.name, role: roleOf(member.name) }))
    : [{ name: selfName, role: roleOf(selfName) }];
  // 兼容历史周报撰写人不在候选中的情况
  const authorOptions =
    form.author && !roster.some((member) => member.name === form.author)
      ? [{ name: form.author, role: roleOf(form.author) }, ...roster]
      : roster;

  if (loading) {
    return (
      <div className="page report-editor-page">
        <div className="report-editor-loading">
          <Link to="/reports" className="report-back">
            <ArrowLeft size={14} /> 返回周报中心
          </Link>
        </div>
        <div className="panel">
          <LoadingBlock label="正在准备周报编辑环境…" />
        </div>
      </div>
    );
  }

  if (reportQuery.error || projectQuery.error) {
    return (
      <div className="page report-editor-page">
        <div className="report-editor-loading">
          <Link to="/reports" className="report-back">
            <ArrowLeft size={14} /> 返回周报中心
          </Link>
        </div>
        <ErrorBlock
          message={reportQuery.error || projectQuery.error || '加载失败'}
          onRetry={() => {
            reportQuery.reload();
            projectQuery.reload();
          }}
        />
      </div>
    );
  }

  if (isEditing && isPublished) {
    return (
      <div className="page report-editor-page">
        <div className="report-editor-loading">
          <Link to="/reports" className="report-back">
            <ArrowLeft size={14} /> 返回周报中心
          </Link>
        </div>
        <section className="panel report-locked">
          <span className="report-locked-icon">
            <FileLock2 size={24} />
          </span>
          <h2>这份周报已经发布</h2>
          <p>已发布的周报内容与数据快照已锁定，无法继续编辑。你仍然可以查看或删除它。</p>
          <div>
            <Link to="/reports" className="btn btn-secondary">
              返回列表
            </Link>
            <Link to={`/reports/${report?.id}`} className="btn btn-primary">
              查看周报
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="page report-editor-page">
      <div className="report-editor-loading">
        <Link to={isEditing ? `/reports/${id}` : '/reports'} className="report-back">
          <ArrowLeft size={14} /> {isEditing ? '返回周报详情' : '返回周报中心'}
        </Link>
      </div>

      <PageHeader
        eyebrow={isEditing ? '编辑周报' : '新建周报'}
        title={isEditing ? '完善本周周报' : '撰写项目周报'}
        description="先圈定统计范围并点检细分任务进度，再补充判断、计划与风险，形成一份有结论的周报。"
        actions={
          <>
            <button
              className="btn btn-secondary"
              onClick={() => handleSubmit(false)}
              disabled={Boolean(saving)}
            >
              {saving === 'draft' ? <Spinner /> : <Save size={15} />}
              保存草稿
            </button>
            <button
              className="btn btn-primary"
              onClick={() => handleSubmit(true)}
              disabled={Boolean(saving)}
            >
              {saving === 'publish' ? <Spinner /> : <Send size={15} />}
              保存并发布
            </button>
          </>
        }
      />

      {error && (
        <div className="form-error report-editor-error">
          <AlertCircle size={14} /> {error}
        </div>
      )}

      <div className="report-editor-layout">
        <div className="report-editor-main">
          <section className="panel editor-card">
            <div className="editor-card-head">
              <span className="editor-card-no">01</span>
              <div>
                <h2>统计范围</h2>
                <p>周报的数据快照将从所选周期与项目中自动提取</p>
              </div>
            </div>
            <div className="editor-card-body">
              <div className="week-scope">
                <div className="week-nav">
                  <button type="button" onClick={() => shiftWeek(-1)} aria-label="上一周">
                    <ChevronLeft size={15} />
                  </button>
                  <button type="button" className="week-nav-current" onClick={resetWeek}>
                    本周
                  </button>
                  <button type="button" onClick={() => shiftWeek(1)} aria-label="下一周">
                    <ChevronRight size={15} />
                  </button>
                </div>
                <div className="week-scope-copy">
                  <strong>{currentWeek}</strong>
                  <span>
                    <CalendarDays size={12} /> {formatDateRange(form.weekStart, form.weekEnd)}
                  </span>
                </div>
              </div>

              <div className="form-grid week-date-grid">
                <FormField label="周开始日期" required>
                  <input
                    className="input"
                    type="date"
                    value={form.weekStart}
                    onChange={(event) => updateScope({ weekStart: event.target.value })}
                  />
                </FormField>
                <FormField label="周结束日期" required hint="通常为周一至周日，可按实际汇报周期调整。">
                  <input
                    className="input"
                    type="date"
                    value={form.weekEnd}
                    onChange={(event) => updateScope({ weekEnd: event.target.value })}
                  />
                </FormField>
              </div>

              <div className="scope-projects">
                <div className="scope-projects-head">
                  <div>
                    <span className="field-label">参与项目</span>
                    <span className="scope-count">
                      已选 {form.projectIds.length} / {projects.length}
                    </span>
                  </div>
                  <div className="scope-project-tools">
                    <button type="button" onClick={selectAllProjects}>
                      全选
                    </button>
                    <span />
                    <button type="button" onClick={() => updateScope({ projectIds: [] })}>
                      清空
                    </button>
                  </div>
                </div>
                {projects.length ? (
                  <div className="scope-project-grid">
                    {projects.map((project) => {
                      const selected = form.projectIds.includes(project.id);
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
                          <div className="scope-project-copy">
                            <span className="scope-project-top">
                              <span className="scope-project-code">{project.code}</span>
                              <ProjectStatusBadge status={project.status} />
                            </span>
                            <strong>{project.name}</strong>
                            <span className="scope-project-meta">
                              <Avatar name={project.owner} size={17} />
                              {project.owner} · 当前 {project.progress}%
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <div className="scope-empty">还没有可统计的项目，请先创建项目并拆解任务。</div>
                )}
              </div>

              <div className="scope-preview-bar">
                <div className="scope-preview-copy">
                  <span className="scope-preview-icon">
                    <Sparkles size={15} />
                  </span>
                  <div>
                    <strong>{snapshot ? '数据快照已生成' : '自动汇总项目数据'}</strong>
                    <p>
                      {snapshot
                        ? '统计范围变更后请重新汇总，保存时会再次生成最新快照。'
                        : '提取周期内的点检、完成任务与风险，自动起草综述和下周计划。'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-dark btn-sm"
                  onClick={() => requestPreview(form.projectIds, form.weekStart, form.weekEnd)}
                  disabled={previewing || !form.projectIds.length}
                >
                  {previewing ? <Spinner /> : <RefreshCw size={14} />}
                  {snapshot ? '重新汇总' : '生成周报草稿'}
                </button>
              </div>
              {snapshotStale && (
                <div className="scope-stale">
                  <CircleAlert size={13} />
                  统计周期或项目选择已变化，建议重新汇总后再保存。
                </div>
              )}
            </div>
          </section>

          <section className="panel editor-card">
            <div className="editor-card-head">
              <span className="editor-card-no">02</span>
              <div>
                <h2>任务进度点检</h2>
                <p>逐项确认细分任务的最新进展，点检会写回任务台账并同步刷新数据快照</p>
              </div>
            </div>
            <div className="editor-card-body">
              <ReportCheckinPanel
                sections={snapshot?.projects ?? []}
                stale={snapshotStale}
                refreshing={previewing}
                onRefresh={() => requestPreview(form.projectIds, form.weekStart, form.weekEnd)}
                onCheckedIn={handleCheckedIn}
              />
            </div>
          </section>

          <section className="panel editor-card">
            <div className="editor-card-head">
              <span className="editor-card-no">03</span>
              <div>
                <h2>周报正文</h2>
                <p>数据自动汇总之后，用你的判断补上结论与下一步</p>
              </div>
            </div>
            <div className="editor-card-body">
              <div className="form-grid">
                <FormField label="周报标题" required span={2} hint="留空时会自动使用「年份 · 第 N 周 · 项目周报」。">
                  <input
                    className="input"
                    value={form.title}
                    onChange={(event) => updateForm({ title: event.target.value })}
                    placeholder={`${currentWeek} · 项目周报`}
                  />
                </FormField>
                <FormField label="撰写人">
                  <MemberPicker
                    members={authorOptions}
                    value={form.author}
                    onChange={(value) => updateForm({ author: value as string })}
                    mode="single"
                    placeholder="输入姓名或角色搜索撰写人…"
                  />
                </FormField>
                <div className="form-field">
                  <span className="field-label">自动汇总</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm editor-apply-btn"
                    onClick={applyAutoDraft}
                    disabled={!autoDraft}
                  >
                    <Sparkles size={13} /> 填入自动生成文案
                  </button>
                </div>
                <FormField label="本周综述" required span={2}>
                  <div className="editor-textarea">
                    <textarea
                      className="textarea"
                      rows={5}
                      value={form.summary}
                      onChange={(event) => updateForm({ summary: event.target.value })}
                      placeholder="总结本周的整体推进、关键结果与结论…"
                    />
                    <span>{form.summary.length} 字</span>
                  </div>
                </FormField>
                <FormField label="下周计划" required span={2}>
                  <div className="editor-textarea">
                    <textarea
                      className="textarea"
                      rows={5}
                      value={form.nextPlan}
                      onChange={(event) => updateForm({ nextPlan: event.target.value })}
                      placeholder="列出下周优先推进的关键任务与目标…"
                    />
                    <span>{form.nextPlan.length} 字</span>
                  </div>
                </FormField>
                <FormField label="风险与关注" span={2} hint="写明阻塞原因、影响范围与需要的支持。">
                  <div className="editor-textarea">
                    <textarea
                      className="textarea"
                      rows={4}
                      value={form.risks}
                      onChange={(event) => updateForm({ risks: event.target.value })}
                      placeholder="本周暂无明显风险，或补充需要协同的事项…"
                    />
                    <span>{form.risks.length} 字</span>
                  </div>
                </FormField>
              </div>
            </div>
            <div className="editor-card-foot">
              <span>
                保存草稿不会通知团队，发布后内容与快照将被锁定。
              </span>
              <div>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleSubmit(false)}
                  disabled={Boolean(saving)}
                >
                  {saving === 'draft' ? <Spinner /> : <Save size={14} />} 保存草稿
                </button>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => handleSubmit(true)}
                  disabled={Boolean(saving)}
                >
                  {saving === 'publish' ? <Spinner /> : <Send size={14} />} 保存并发布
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
                  <Layers size={12} /> 数据快照
                </span>
                <h2>本期自动汇总</h2>
              </div>
              {report ? <ReportStatusBadge status={report.status} /> : <span className="snapshot-new">未保存</span>}
            </div>

            {previewing ? (
              <div className="snapshot-loading">
                <Spinner size={18} />
                <span>正在汇总项目数据…</span>
              </div>
            ) : snapshot ? (
              <>
                <div className="snapshot-meeting">
                  <span>
                    {weekLabel(form.weekStart)} · {formatDateRange(form.weekStart, form.weekEnd)}
                  </span>
                  <em>{timeAgo(snapshot.generatedAt)}生成</em>
                </div>
                <div className="snapshot-metrics">
                  <div>
                    <span>
                      <Layers size={12} /> 项目
                    </span>
                    <strong>{snapshot.metrics.projects}</strong>
                  </div>
                  <div>
                    <span>
                      <CheckCircle2 size={12} /> 完成
                    </span>
                    <strong>{snapshot.metrics.tasksCompleted}</strong>
                  </div>
                  <div>
                    <span>
                      <ClipboardCheck size={12} /> 任务点检
                    </span>
                    <strong>
                      {snapshot.metrics.tasksCheckedIn ?? 0}/{snapshot.metrics.tasksTotal ?? 0}
                    </strong>
                  </div>
                  <div>
                    <span>
                      <TrendingUp size={12} /> 均进度
                    </span>
                    <strong>{snapshot.metrics.averageProgress}%</strong>
                  </div>
                </div>
                {(snapshot.metrics.blockedCount > 0 || snapshot.metrics.overdueCount > 0) && (
                  <div className="snapshot-risk">
                    <CircleAlert size={13} />
                    {snapshot.metrics.blockedCount} 项阻塞 · {snapshot.metrics.overdueCount} 项逾期
                  </div>
                )}
                <div className="snapshot-projects">
                  {snapshot.projects.map((section: ReportProjectSection) => (
                    <div className="snapshot-project" key={section.projectId}>
                      <div className="snapshot-project-head">
                        <span>{section.code}</span>
                        <strong>{section.name}</strong>
                        <em>{section.progress}%</em>
                      </div>
                      <ProgressBar value={section.progress} height={4} />
                      <div className="snapshot-project-tags">
                        <span>完成 {section.completedTasks.length}</span>
                        <span>
                          点检 {section.checkedTasks ?? 0}/{section.tasks?.length ?? 0}
                        </span>
                        {section.blockers.length > 0 && (
                          <span className="snapshot-tag-risk">阻塞 {section.blockers.length}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="snapshot-footnote">
                  保存时会按当前统计范围重新生成快照，确保周报数据可回溯。
                </div>
              </>
            ) : (
              <div className="snapshot-empty">
                <span className="snapshot-empty-icon">
                  <Sparkles size={19} />
                </span>
                <h3>还没有数据快照</h3>
                <p>选择统计周期和项目后，点击「生成周报草稿」自动汇总。</p>
                <button
                  type="button"
                  className="btn btn-soft btn-sm"
                  onClick={() => requestPreview(form.projectIds, form.weekStart, form.weekEnd)}
                  disabled={!form.projectIds.length || previewing}
                >
                  <RefreshCw size={13} /> 立即汇总
                </button>
              </div>
            )}
          </section>

          {coveredProjects.length > 0 && (
            <section className="snapshot-covered">
              <span>本期覆盖 · {coveredProjects.length} 个项目</span>
              <div>
                {coveredProjects.map((project) => (
                  <span key={project.id} className="covered-chip">
                    <Avatar name={project.owner} size={17} />
                    {project.name}
                  </span>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
