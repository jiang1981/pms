import { Fragment, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  CalendarRange,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Download,
  FilePlus2,
  Inbox,
  ListChecks,
  RefreshCw,
  ShieldOff
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  ProjectReportPeriod,
  WeeklyPendingPayload,
  WeeklyReportListItem,
  WeeklyReportStatus,
  WeeklyReportsPayload
} from '../lib/types';
import { formatDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import {
  WEEKLY_STATUS_META,
  confirmText,
  isWeeklyManageable,
  periodTypeLabel
} from '../lib/weekly';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Select } from '../components/ui/select';
import { PageHeader, EmptyState, ErrorBlock, LoadingBlock } from '../components/ui';
import Drawer from '../components/Drawer';
import { Pager } from '../components/Pager';
import { useToast } from '../components/Toast';

type Scope = 'mine' | 'project' | 'pending' | 'department';

/** 列表加载失败文案：区分 404 与网络异常，避免直接暴露 Failed to fetch */
function listErrorText(code: string | null, message: string | null): string {
  if (code === 'WEEKLY_NOT_FOUND') return '周报不存在或不可见，可能已被重开或删除。';
  if (code) return message || '请求失败，请稍后重试。';
  return '无法连接服务，请检查网络后重试。';
}

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'draft', label: '草稿' },
  { value: 'pending_confirm', label: '待确认' },
  { value: 'confirmed', label: '已确认' },
  { value: 'locked', label: '已锁定' }
];

function WeeklyStatusBadge({ status, overdue }: { status: WeeklyReportStatus; overdue?: boolean }) {
  const meta = WEEKLY_STATUS_META[status] || WEEKLY_STATUS_META.draft;
  return (
    <span className="inline-flex items-center gap-[6px]">
      <Badge tone={meta.tone} dot>
        {meta.label}
      </Badge>
      {overdue ? <Badge tone="danger">逾期</Badge> : null}
    </span>
  );
}

export default function WeeklyReports() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { identity, can, features, actor } = useSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const scope = (['mine', 'project', 'pending', 'department'].includes(String(searchParams.get('scope')))
    ? String(searchParams.get('scope'))
    : 'mine') as Scope;
  const status = String(searchParams.get('status') || '');
  const projectId = Number(searchParams.get('projectId')) || 0;
  const periodKey = String(searchParams.get('period') || '');
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const size = 20;

  const [generateOpen, setGenerateOpen] = useState(false);
  const [generateProject, setGenerateProject] = useState('');
  const [generatePeriod, setGeneratePeriod] = useState('');
  const [generating, setGenerating] = useState(false);
  const [exportingId, setExportingId] = useState<number | null>(null);

  const weeklyDisabled = features?.weekly === false;
  // 数据范围为 all 的管理员会跨部门，页签与提示不能写成「本部门」
  const crossDepartment = actor?.dataScope === 'all' || can('weekly:admin');
  const deptLabel = crossDepartment ? '全部部门' : '本部门';

  const { data: projectData } = useApi(() => api.getProjects(), []);
  const projects = useMemo(() => projectData?.projects ?? [], [projectData]);
  const manageableProjects = useMemo(
    () =>
      projects.filter(
        (project) => can('weekly:admin') || can('weekly:manage') || project.owner === identity
      ),
    [projects, can, identity]
  );

  const { data: periodData } = useApi(
    () => (projectId ? api.getProjectReportPeriods(projectId, 12) : Promise.resolve(null)),
    [projectId]
  );
  const periods = periodData?.periods ?? [];

  const pendingState = useApi(
    () => (scope === 'pending' ? api.getWeeklyPendingConfirmations() : Promise.resolve(null)),
    [scope]
  );
  const pendingData = pendingState.data;

  const listState = useApi(
    () =>
      scope === 'pending'
        ? Promise.resolve<WeeklyReportsPayload>({ items: [], page, size, total: 0 })
        : api.getWeeklyReports({
            scope: scope === 'department' ? 'department' : scope === 'project' ? 'project' : 'mine',
            projectId: projectId || undefined,
            status: status || undefined,
            periodKey: periodKey || undefined,
            page,
            size
          }),
    [scope, projectId, status, periodKey, page]
  );

  const setParam = (patch: Record<string, string | number | null>, resetPage = true) => {
    const next = new URLSearchParams(searchParams);
    Object.entries(patch).forEach(([key, value]) => {
      if (value === null || value === '' || value === 0) next.delete(key);
      else next.set(key, String(value));
    });
    if (resetPage) next.delete('page');
    setSearchParams(next, { replace: true });
  };

  const items = listState.data?.items ?? [];
  const total = listState.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / size));

  const metrics = useMemo(() => {
    if (scope === 'pending' && pendingData) {
      return {
        all: pendingData.items.length,
        pending: pendingData.summary.pending,
        overdue: pendingData.summary.overdue,
        objections: pendingData.summary.objected
      };
    }
    // 指标口径：以服务端按当前 scope 过滤后的全局计数为准，不能用当前页 20 条推算
    const summary = listState.data?.summary;
    return {
      all: summary?.total ?? total,
      pending: summary?.pending ?? 0,
      overdue: summary?.overdue ?? 0,
      objections: summary?.objected ?? 0
    };
  }, [scope, pendingData, listState.data, total]);

  const openGenerate = () => {
    const preset = manageableProjects[0]?.id;
    setGenerateProject(preset ? String(preset) : '');
    setGeneratePeriod('');
    setGenerateOpen(true);
  };

  const { data: generatePeriods } = useApi(
    () => (generateProject ? api.getProjectReportPeriods(Number(generateProject), 12) : Promise.resolve(null)),
    [generateProject]
  );

  const submitGenerate = async () => {
    if (!generateProject) {
      toast('请选择要生成周报的项目', 'error');
      return;
    }
    setGenerating(true);
    try {
      const result = await api.generateWeeklyReport({
        projectId: Number(generateProject),
        periodKey: generatePeriod || undefined
      });
      toast(result.result === 'skipped' ? '该周期周报已存在，未重复生成' : '周报已生成');
      setGenerateOpen(false);
      if (result.report?.id) navigate(`/reports/weekly/${result.report.id}`);
      else listState.reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setGenerating(false);
    }
  };

  const exportMd = async (item: WeeklyReportListItem) => {
    setExportingId(item.id);
    try {
      await api.exportWeeklyReport(item.id, 'md', `${item.projectCode}-${item.periodKey}.md`);
      toast('周报已导出');
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setExportingId(null);
    }
  };

  const errorCode = scope === 'pending' ? pendingState.errorCode : listState.errorCode;
  const loading =
    scope === 'pending' ? pendingState.loading && !pendingData : listState.loading && !listState.data;

  if (weeklyDisabled || errorCode === 'WEEKLY_DISABLED') {
    return (
      <div className="page">
        <PageHeader
          eyebrow={
            <>
              <CalendarRange size={13} /> WEEKLY REPORT
            </>
          }
          title="周报"
          description="按项目周期汇总本周交付、延期、阻塞与风险，由任务责任人确认后落盘。"
        />
        <div className="panel">
          <EmptyState
            icon={ShieldOff}
            title="周报功能未启用"
            description="当前环境关闭了 P3 周报入口；数据仍保留，管理员开启 PMS_P3_WEEKLY 后可见。"
            action={
              <Link to="/daily-reports" className="btn btn-secondary btn-sm">
                返回日报
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow={
          <>
            <CalendarRange size={13} /> WEEKLY REPORT
          </>
        }
        title="周报"
        description="按项目周期把日报、任务、验收、里程碑与 Issue 汇总成结构化周报；人工只补叙事，确认不等于审批。"
        actions={
          manageableProjects.length && scope !== 'department' ? (
            <Button onClick={openGenerate}>
              <FilePlus2 size={15} /> 生成周报
            </Button>
          ) : undefined
        }
      />

      {scope === 'department' ? (
        <div className="mb-[18px] flex flex-wrap items-center gap-[8px] rounded-[12px] border border-[var(--accent-100)] bg-[var(--accent-50)] px-[14px] py-[10px] text-[11.5px] text-[color:var(--accent-800)]">
          <ShieldOff size={14} />
          当前仅显示{deptLabel}非草稿周报，视图只读；可查看详情并导出。
          <Link
            to="/operations/people?view=weekly"
            className="ml-auto inline-flex items-center gap-[3px] font-[600] underline underline-offset-2 hover:text-[color:var(--accent-900)]"
          >
            前往「经营（部门）· 人员与报表」 <ArrowRight size={12} />
          </Link>
        </div>
      ) : null}

      <div className="mb-[18px] grid grid-cols-4 gap-[12px] max-[901px]:grid-cols-2 max-[481px]:gap-[8px]">
        {[
          { label: '周报总数', value: metrics.all, icon: ListChecks, tone: 'accent' },
          { label: '待确认', value: metrics.pending, icon: Clock3, tone: 'warning' },
          { label: '逾期', value: metrics.overdue, icon: CircleAlert, tone: 'danger' },
          { label: '未解决异议', value: metrics.objections, icon: Inbox, tone: 'info' }
        ].map((metric) => {
          const Icon = metric.icon;
          return (
            <div
              className="flex min-h-[74px] items-center gap-[11px] rounded-[13px] border border-[var(--line)] bg-[var(--surface)] p-[13px_15px] shadow-[var(--shadow-sm)]"
              key={metric.label}
            >
              <span
                className={`inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[9px] ${
                  metric.tone === 'accent'
                    ? 'bg-[var(--accent-50)] text-[color:var(--accent-600)]'
                    : metric.tone === 'warning'
                      ? 'bg-[var(--warning-50)] text-[color:var(--warning-700)]'
                      : metric.tone === 'danger'
                        ? 'bg-[var(--danger-50)] text-[color:var(--danger-600)]'
                        : 'bg-[var(--info-50)] text-[color:var(--info-600)]'
                }`}
              >
                <Icon size={17} />
              </span>
              <div className="flex min-w-0 flex-col gap-[1px]">
                <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)]">{metric.label}</span>
                <strong className="text-[22px] leading-[1.15] tracking-[-0.045em] text-[color:var(--ink-950)] [font-family:var(--font-display)] [font-weight:650]">
                  {metric.value}
                </strong>
              </div>
            </div>
          );
        })}
      </div>

      <div className="panel mb-[14px] flex flex-wrap items-center gap-x-[14px] gap-y-[9px] !rounded-[12px] p-[10px_13px] !shadow-[var(--shadow-sm)]">
        <div className="segmented segmented-strip flex-wrap">
          {(
            // S3c / I2：部门周报只在「经营（部门）· 人员与报表」维护一个入口，
            // 这里不再重复页签；旧链接 ?scope=department 仍可打开（只读兼容）。
            [
              ['mine', '我的周报'],
              ['project', '项目周报'],
              ['pending', '待我确认']
            ] as [Scope, string][]
          ).map(([value, label]) => (
            <button
              key={value}
              className={scope === value ? 'active' : ''}
              onClick={() => setParam({ scope: value })}
            >
              {label}
              {value === 'pending' && pendingData?.summary.pending ? (
                <span className="ml-[4px] text-[length:var(--text-meta)] text-[color:var(--accent-700)]">
                  {pendingData.summary.pending}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        {scope !== 'pending' ? (
          <>
            <Select
              className="w-[132px] flex-none"
              triggerClassName="h-[34px] pl-[10px] pr-[26px] text-[11.5px]"
              value={status}
              ariaLabel="周报状态"
              options={STATUS_OPTIONS}
              onChange={(value) => setParam({ status: value })}
            />
            <Select
              className="w-[210px] flex-none"
              triggerClassName="h-[34px] pl-[10px] pr-[26px] text-[11.5px]"
              value={projectId ? String(projectId) : ''}
              ariaLabel="项目筛选"
              options={[
                { value: '', label: '全部项目' },
                ...projects.map((project) => ({ value: String(project.id), label: project.name }))
              ]}
              onChange={(value) => setParam({ projectId: value, period: '' })}
            />
            {projectId ? (
              <Select
                className="w-[168px] flex-none"
                triggerClassName="h-[34px] pl-[10px] pr-[26px] text-[11.5px]"
                value={periodKey}
                ariaLabel="周期筛选"
                options={[
                  { value: '', label: '全部周期' },
                  ...periods.map((period: ProjectReportPeriod) => ({
                    value: period.periodKey,
                    label: `${period.periodKey}${period.isCurrent ? '（当前）' : ''}`
                  }))
                ]}
                onChange={(value) => setParam({ period: value })}
              />
            ) : null}
          </>
        ) : null}
        <span className="ml-auto inline-flex items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--ink-400)] max-[761px]:ml-0">
          <RefreshCw size={12} /> 次周一 02:00 生成、09:00 截止确认
        </span>
      </div>

      {errorCode === 'WEEKLY_NOT_FOUND' ? (
        <div className="panel">
          <EmptyState icon={ShieldOff} title="周报不存在或不可见" description="换一个视图或联系项目负责人确认你的数据范围。" />
        </div>
      ) : loading ? (
        <div className="panel">
          <LoadingBlock label={scope === 'pending' ? '正在加载待确认收件箱…' : '正在加载周报…'} />
        </div>
      ) : scope === 'pending' ? pendingState.error ? (
        <ErrorBlock
          message={listErrorText(pendingState.errorCode, pendingState.error)}
          onRetry={pendingState.reload}
        />
      ) : (
        <PendingPanel data={pendingData} navigate={navigate} />
      ) : listState.error ? (
        <ErrorBlock
          message={listErrorText(listState.errorCode, listState.error)}
          onRetry={listState.reload}
        />
      ) : items.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={CalendarRange}
            title={
              scope === 'department'
                ? `${deptLabel}暂无已发布周报`
                : projectId || status || periodKey
                  ? '没有匹配的周报'
                  : '本期还没有周报'
            }
            description={
              scope === 'department'
                ? '人员与报表只展示非草稿周报；草稿由项目负责人补充叙事后再发布。'
                : projectId || status || periodKey
                  ? '调整项目、周期或状态筛选后再试。'
                  : '负责人可生成上一周期周报；生成后这里会出现草稿。'
            }
            action={
              manageableProjects.length && scope !== 'department' ? (
                <Button size="sm" onClick={openGenerate}>
                  <FilePlus2 size={14} /> 生成周报
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="panel !p-0">
          <div className="grid grid-cols-[116px_minmax(0,1fr)_104px_92px_60px_142px_76px] items-center gap-[12px] border-b border-[var(--line)] bg-[var(--surface-soft)] px-[18px] py-[10px] text-[11px] font-semibold tracking-[0.04em] text-[color:var(--ink-400)] max-[1181px]:grid-cols-[104px_minmax(0,1fr)_92px_84px_52px_120px_72px] max-[901px]:hidden">
            <span>周期</span>
            <span>项目</span>
            <span>状态</span>
            <span>责任人确认</span>
            <span>异议</span>
            <span>截止 / 更新</span>
            <span className="text-right">操作</span>
          </div>
          {items.map((item) => {
            const manageable = isWeeklyManageable(item, identity, can) && scope !== 'department';
            return (
              <div
                className="grid cursor-pointer grid-cols-[116px_minmax(0,1fr)_104px_92px_60px_142px_76px] items-center gap-[12px] border-b border-[var(--line)] px-[18px] py-[13px] transition last:border-b-0 hover:bg-[var(--surface-hover)] max-[1181px]:grid-cols-[104px_minmax(0,1fr)_92px_84px_52px_120px_72px] max-[901px]:grid-cols-1 max-[901px]:gap-[6px]"
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={() => navigate(`/reports/weekly/${item.id}`)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  navigate(`/reports/weekly/${item.id}`);
                }}
              >
                <div className="grid content-start gap-[2px]">
                  <strong className="text-[11.5px] text-[color:var(--ink-900)]">{item.periodKey}</strong>
                  <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                    {periodTypeLabel(item.periodType)} · {item.periodStart.slice(5)}~{item.periodEnd.slice(5)}
                  </span>
                </div>
                <div className="min-w-0">
                  <h3 className="m-0 truncate text-[12.5px] font-semibold text-[color:var(--ink-800)]">
                    {item.projectName || `项目 #${item.projectId}`}
                  </h3>
                  <p className="m-0 mt-[3px] flex flex-wrap items-center gap-x-[8px] gap-y-[2px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                    <span>{item.projectCode || '—'}</span>
                    {item.department?.name ? <span>{item.department.name}</span> : null}
                    <span>v{item.revision}</span>
                  </p>
                </div>
                <WeeklyStatusBadge status={item.status} overdue={item.overdue} />
                <span className="text-[11.5px] font-semibold text-[color:var(--ink-800)]">
                  <span className="hidden max-[901px]:inline">责任人确认 </span>
                  {confirmText(item.confirmProgress)}
                </span>
                <span className={item.objections ? 'text-[11.5px] text-[color:var(--danger-600)]' : 'text-[11.5px] text-[color:var(--ink-400)]'}>
                  <span className="hidden max-[901px]:inline">异议 </span>
                  {item.objections}
                </span>
                <span className="grid content-start gap-[2px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                  <span>
                    <span className="hidden max-[901px]:inline">截止 </span>
                    {item.confirmDeadlineAt ? formatDateTime(item.confirmDeadlineAt) : '未安排确认'}
                  </span>
                  <span className="text-[color:var(--ink-400)]">更新 {formatDateTime(item.updatedAt)}</span>
                </span>
                {/* 操作列收成图标按钮：≤1181 也不隐藏，靠 aria-label/title 与全局 focus-visible 环保证可达 */}
                <div className="flex items-center justify-end gap-[4px] max-[901px]:justify-start">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-[28px] w-[28px] px-0"
                    aria-label={`导出 ${item.projectName || `项目 #${item.projectId}`} ${item.periodKey} 周报`}
                    title="导出 Markdown"
                    disabled={exportingId === item.id}
                    onClick={(event) => {
                      event.stopPropagation();
                      void exportMd(item);
                    }}
                  >
                    <Download size={14} />
                  </Button>
                  <Button
                    size="sm"
                    variant={manageable && item.status === 'draft' ? 'primary' : 'secondary'}
                    className="h-[28px] w-[28px] px-0"
                    aria-label={`${manageable && item.status === 'draft' ? '继续编辑' : '查看'} ${item.projectName || `项目 #${item.projectId}`} ${item.periodKey} 周报`}
                    title={manageable && item.status === 'draft' ? '继续编辑' : '查看详情'}
                    onClick={(event) => {
                      event.stopPropagation();
                      navigate(`/reports/weekly/${item.id}`);
                    }}
                  >
                    <ArrowRight size={14} />
                  </Button>
                </div>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center justify-between gap-[12px] border-t border-[var(--line)] bg-[var(--surface-soft)] px-[20px] py-[12px] text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
            <span className="inline-flex items-center gap-[5px]">
              <CheckCircle2 size={12} /> 周报是只读汇总，仅叙事可人工编辑；确认需任务责任人逐一完成
            </span>
            <Pager
              flush
              unit="份"
              state={{
                items,
                page,
                pageCount,
                pageSize: size,
                total,
                from: total ? (page - 1) * size + 1 : 0,
                to: Math.min(page * size, total),
                setPage: (next) => setParam({ page: next }, false),
                setPageSize: () => undefined
              }}
            />
          </div>
        </div>
      )}

      {generateOpen ? (
        <GenerateModal
          projects={manageableProjects.map((project) => ({ value: String(project.id), label: project.name }))}
          project={generateProject}
          onProjectChange={(value) => {
            setGenerateProject(value);
            setGeneratePeriod('');
          }}
          periods={generatePeriods?.periods ?? []}
          period={generatePeriod}
          onPeriodChange={setGeneratePeriod}
          loading={generating}
          onClose={() => setGenerateOpen(false)}
          onSubmit={submitGenerate}
        />
      ) : null}
    </div>
  );
}

function GenerateModal({
  projects,
  project,
  onProjectChange,
  periods,
  period,
  onPeriodChange,
  loading,
  onClose,
  onSubmit
}: {
  projects: { value: string; label: string }[];
  project: string;
  onProjectChange: (value: string) => void;
  periods: ProjectReportPeriod[];
  period: string;
  onPeriodChange: (value: string) => void;
  loading: boolean;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const closedPeriods = periods.filter((item) => item.closed);
  return (
    <Drawer
      open
      onClose={onClose}
      title="生成周报"
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            取消
          </Button>
          <Button onClick={onSubmit} disabled={loading || !project}>
            {loading ? '生成中…' : '生成周报'}
          </Button>
        </>
      }
    >
      <header className="border-b border-[var(--line)] px-6 pt-[22px] pb-[18px]">
        <h2 className="m-0 text-[18px] font-[650] tracking-[-0.02em] text-[color:var(--ink-950)]">生成周报</h2>
        <p className="m-0 mt-1 text-[11.5px] leading-[1.6] text-[color:var(--ink-500)]">
          按项目周期汇总源数据；同一周期输入未变化时不会重复生成。
        </p>
      </header>
      <div className="drawer-body flex flex-col gap-[17px] px-6 py-5">
        <label className="flex flex-col gap-[7px]">
          <span className="text-[11.5px] font-semibold text-[color:var(--ink-700)]">项目</span>
          <Select
            value={project}
            ariaLabel="生成周报的项目"
            placeholder="选择项目"
            options={projects}
            onChange={onProjectChange}
          />
        </label>
        <label className="flex flex-col gap-[7px]">
          <span className="text-[11.5px] font-semibold text-[color:var(--ink-700)]">周期</span>
          <Select
            value={period}
            ariaLabel="生成周报的周期"
            placeholder={project ? '默认最近已结束周期' : '请先选择项目'}
            options={closedPeriods.map((item) => ({
              value: item.periodKey,
              label: `${item.periodKey} · ${item.periodStart}~${item.periodEnd}`
            }))}
            onChange={onPeriodChange}
          />
          <span className="text-[11px] leading-[1.6] text-[color:var(--ink-400)]">
            只能生成最近 12 周内、且周期已结束的周报。
          </span>
        </label>
      </div>
    </Drawer>
  );
}

function PendingPanel({ data, navigate }: { data: WeeklyPendingPayload | null; navigate: (path: string) => void }) {
  if (!data?.items.length) {
    return (
      <div className="panel">
        <EmptyState
          icon={CheckCircle2}
          title="没有待确认的周报"
          description="本周需要你确认的周报都已处理；有异议的周报会单独标记。"
        />
      </div>
    );
  }
  return (
    <div className="panel !p-0">
      <div className="grid grid-cols-[minmax(0,1fr)_110px_112px_86px_92px] items-center gap-3 border-b border-[var(--line)] bg-[var(--surface-soft)] px-[18px] py-[10px] text-[11px] font-semibold tracking-[0.04em] text-[color:var(--ink-400)] max-[901px]:hidden">
        <span>项目 / 周期</span>
        <span>截止</span>
        <span>剩余确认</span>
        <span>异议</span>
        <span className="text-right">操作</span>
      </div>
      {[
        // 有异议的需要先处理，置顶分组，避免混在普通待确认里被忽略
        { key: 'objected', label: '有异议 · 需先处理', rows: data.items.filter((item) => item.confirmStatus === 'objected') },
        { key: 'pending', label: '待确认', rows: data.items.filter((item) => item.confirmStatus !== 'objected') }
      ]
        .filter((group) => group.rows.length > 0)
        .map((group) => (
          <Fragment key={group.key}>
            <div className="flex items-center gap-[6px] border-b border-[var(--line)] bg-[var(--surface-soft)] px-[18px] py-[7px] text-[11px] font-semibold tracking-[0.03em] text-[color:var(--ink-500)]">
              {group.label}
              <span className="font-normal text-[color:var(--ink-400)]">{group.rows.length} 份</span>
            </div>
            {group.rows.map((item) => (
              <div
                className="grid grid-cols-[minmax(0,1fr)_110px_112px_86px_92px] items-center gap-3 border-b border-[var(--line)] px-[18px] py-[13px] last:border-b-0 hover:bg-[var(--surface-hover)] max-[901px]:grid-cols-1 max-[901px]:gap-[6px]"
                key={item.id}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-[7px]">
                    <strong className="truncate text-[12.5px] font-semibold text-[color:var(--ink-900)]">{item.projectName}</strong>
                    {item.confirmStatus === 'objected' ? <Badge tone="warning">已提异议</Badge> : null}
                    {item.overdue ? <Badge tone="danger">逾期</Badge> : null}
                  </div>
                  <span className="mt-[3px] block text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                    {item.projectCode || '—'} · {item.periodKey}
                  </span>
                </div>
                <span className="text-[11.5px] text-[color:var(--ink-600)]">{item.deadline ? formatDateTime(item.deadline) : '—'}</span>
                <span className="text-[11.5px] font-semibold text-[color:var(--ink-800)]">{item.remainingConfirmers} 人</span>
                <span className={item.objections ? 'text-[11.5px] text-[color:var(--danger-600)]' : 'text-[11.5px] text-[color:var(--ink-400)]'}>
                  {item.objections}
                </span>
                <div className="flex justify-end max-[901px]:justify-start">
                  <Button size="sm" onClick={() => navigate(item.href)}>
                    去确认
                    <ArrowRight size={13} />
                  </Button>
                </div>
              </div>
            ))}
          </Fragment>
        ))}
      <div className="flex items-center justify-between gap-3 border-t border-[var(--line)] bg-[var(--surface-soft)] px-[20px] py-[12px] text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
        <span>共 {data.items.length} 份待处理 · 逾期 {data.summary.overdue} 份</span>
        <span>确认后进度即时更新；全部确认后等待锁定</span>
      </div>
    </div>
  );
}
