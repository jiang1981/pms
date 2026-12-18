import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Clock3,
  FileText,
  Plus,
  Search,
  TrendingUp,
  Users
} from 'lucide-react';
import { api } from '../lib/api';
import type { DailyReport } from '../lib/types';
import { formatDate, formatDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import {
  Avatar,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  ReportStatusBadge
} from '../components/ui';
import { Select } from '../components/ui/select';
import ReportEditorModal from '../components/ReportEditorModal';

type Tab = 'all' | 'draft' | 'submitted';
type GroupMode = 'date' | 'project' | 'owner' | 'status';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const METRIC_ICON_TONE: Record<string, string> = {
  neutral: 'text-[color:var(--ink-500)] bg-[var(--surface-muted)]',
  success: 'text-[color:var(--accent-600)] bg-[var(--accent-50)]',
  warning: 'text-[color:var(--warning-700)] bg-[var(--warning-50)]',
  info: 'text-[color:var(--info-600)] bg-[var(--info-50)]'
};

function weekdayOf(date: string) {
  return WEEKDAYS[new Date(`${date}T00:00:00`).getDay()] ?? '';
}

function shortDate(date: string) {
  const parsed = new Date(`${date}T00:00:00`);
  return `${parsed.getMonth() + 1}/${parsed.getDate()}`;
}

function dateTitle(date: string) {
  return `${formatDate(date, true)} ${weekdayOf(date)}`;
}

function projectNames(report: DailyReport, projectMap: Map<number, string>) {
  return report.projectIds.map((id) => projectMap.get(id) || `项目 #${id}`);
}

/** 补交徽标连续展示 7 天：按提交时间判断，历史补交不长期挂在列表上 */
function isMakeupVisible(report: DailyReport) {
  if (!report.makeupForPeriod) return false;
  if (!report.submittedAt) return true;
  return Date.now() - new Date(report.submittedAt).getTime() <= 7 * 24 * 60 * 60 * 1000;
}

export default function Reports() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { data, loading, error, reload } = useApi(() => api.getDailyReports(), []);
  const { data: projectData } = useApi(() => api.getProjects(), []);
  const [tab, setTab] = useState<Tab>('all');
  const [groupMode, setGroupMode] = useState<GroupMode>('date');
  const [keyword, setKeyword] = useState('');
  const [searchInput, setSearchInput] = useState('');

  /** 契约 /reports?scope=department：部门日报视图统一收敛到部门视图页 */
  useEffect(() => {
    if (searchParams.get('scope') === 'department') {
      navigate('/reports/department?view=daily', { replace: true });
    }
  }, [searchParams, navigate]);

  const projectMap = useMemo(() => {
    const map = new Map<number, string>();
    (projectData?.projects ?? []).forEach((project) => map.set(project.id, project.name));
    return map;
  }, [projectData]);

  const reports = useMemo(() => {
    const list = data?.reports ?? [];
    return list.filter((report) => {
      if (tab !== 'all' && report.status !== tab) return false;
      if (!keyword) return true;
      const haystack = [
        report.author,
        report.summary,
        report.completed,
        report.blockers,
        report.nextPlan,
        ...projectNames(report, projectMap)
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(keyword.toLowerCase());
    });
  }, [data, tab, keyword, projectMap]);

  const groups = useMemo(() => {
    const map = new Map<string, { key: string; label: string; sub: string; reports: DailyReport[] }>();
    reports.forEach((report) => {
      const keys: string[] = [];
      if (groupMode === 'date') keys.push(report.reportDate);
      if (groupMode === 'owner') keys.push(report.author);
      if (groupMode === 'status') keys.push(report.status);
      if (groupMode === 'project') {
        (report.projectIds.length ? report.projectIds : [0]).forEach((id) =>
          keys.push(String(id))
        );
      }
      keys.forEach((key) => {
        if (!map.has(key)) {
          let label = key;
          let sub = '';
          if (groupMode === 'date') {
            label = dateTitle(report.reportDate);
            sub = report.reportDate === new Date().toISOString().slice(0, 10) ? '今天' : '';
          } else if (groupMode === 'owner') {
            label = report.author;
            sub = '提交人';
          } else if (groupMode === 'status') {
            label = report.status === 'submitted' ? '已提交' : '草稿';
            sub = report.status === 'submitted' ? '已同步进度' : '未同步进度';
          } else {
            label = key === '0' ? '未关联项目' : projectMap.get(Number(key)) || `项目 #${key}`;
            sub = '项目维度';
          }
          map.set(key, { key, label, sub, reports: [] });
        }
        map.get(key)!.reports.push(report);
      });
    });
    return [...map.values()].sort((a, b) => {
      if (groupMode === 'date') return b.key.localeCompare(a.key);
      return a.label.localeCompare(b.label, 'zh-Hans-CN');
    });
  }, [reports, groupMode, projectMap]);

  const counts = data?.counts;
  const coverage = data?.coverage;
  const current = data?.currentDayReport;

  const createToday = () => openEditor();
  const openReport = (report: DailyReport) => {
    if (report.status === 'draft') openEditor(report.id);
    else navigate(`/daily-reports/${report.id}`);
  };

  /** 日报编辑弹窗由 URL 驱动：editor=new 或 editor=<id>，刷新/外部链接都能还原 */
  const editorParam = searchParams.get('editor');
  const editorOpen = editorParam !== null;
  const parsedEditorId = Number(editorParam);
  const editorReportId = editorParam && editorParam !== 'new' && Number.isInteger(parsedEditorId) ? parsedEditorId : null;
  const editorPresetProjectId = Number(searchParams.get('projectId')) || 0;
  const editorPresetTaskId = Number(searchParams.get('taskId')) || 0;

  function openEditor(reportId?: number) {
    const next = new URLSearchParams(searchParams);
    next.set('editor', reportId ? String(reportId) : 'new');
    setSearchParams(next);
  }

  const closeEditor = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('editor');
    next.delete('projectId');
    next.delete('taskId');
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow={
          <>
            <CalendarDays size={13} /> DAILY DELIVERY
          </>
        }
        title="日报"
        description="按天记录项目与任务进展；提交后自动写回任务进度，影响项目进度、健康度与燃尽图。"
        actions={
          <div className="flex items-center gap-2">
            {data?.canViewDept ? (
              <Link className="btn btn-secondary" to="/operations/people?view=daily">
                <Users size={15} /> 人员与报表
              </Link>
            ) : null}
            <button className="btn btn-primary" onClick={createToday}>
              <Plus size={15} /> 写今日日报
            </button>
          </div>
        }
      />

      <section
        className="relative mb-[18px] grid grid-cols-[minmax(0,1fr)_auto] items-center gap-[30px] overflow-hidden rounded-[18px] p-[26px_28px] text-[#edf4ef] shadow-[0_18px_42px_rgba(19,45,34,0.18)] [&_.badge]:!border-[rgba(255,255,255,0.15)] [&_.badge]:!bg-[rgba(255,255,255,0.09)] [&_.badge]:!text-[#f0e7d6] before:pointer-events-none before:absolute before:inset-0 before:bg-[linear-gradient(rgba(255,255,255,0.035)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.035)_1px,transparent_1px)] before:[background-size:34px_34px] before:[mask-image:radial-gradient(500px_240px_at_100%_0%,#000,transparent_75%)] bg-[radial-gradient(600px_260px_at_92%_-30%,rgba(194,160,100,0.26),transparent_65%),radial-gradient(500px_260px_at_5%_130%,rgba(93,161,136,0.28),transparent_70%),linear-gradient(118deg,#152f25,#1a3c2e_58%,#1f4a38)] max-[901px]:grid-cols-1 max-[901px]:gap-[18px] max-[761px]:p-[22px_20px]"
      >
        <span className="absolute bottom-[26px] left-0 top-[26px] w-[3px] rounded-r-[4px] bg-[linear-gradient(180deg,var(--gold-500),transparent_85%)] opacity-80" />
        <div className="relative z-[1] min-w-0">
          <span className="mb-[10px] inline-flex items-center gap-[6px] text-[length:var(--text-meta)] font-bold uppercase tracking-[0.08em] text-[color:var(--gold-600)]">
            <CalendarDays size={12} /> {dateTitle(new Date().toISOString().slice(0, 10))}
          </span>
          <div className="flex flex-wrap items-center gap-[10px]">
            <h2 className="text-[22px] font-semibold leading-[1.3] tracking-[-0.03em] text-[#f4f8f5] [font-family:var(--font-display)]">
              {current
                ? current.status === 'submitted'
                  ? '今天的日报已提交'
                  : '今天的日报还是草稿'
                : '今天还没有日报'}
            </h2>
            {current && <ReportStatusBadge status={current.status} />}
            {current?.late && (
              <span className="inline-flex items-center gap-[4px] whitespace-nowrap rounded-[999px] bg-[rgba(190,88,60,0.1)] px-[7px] py-[1px] text-[length:var(--text-meta)] [font-weight:650] tracking-[0.02em] text-[color:var(--danger-600,#b64b32)]">
                迟报
              </span>
            )}
          </div>
          <p className="mt-[9px] line-clamp-2 max-w-[720px] text-[11.5px] leading-[1.75] text-[rgba(231,241,235,0.72)]">
            {current
              ? current.summary || '已创建草稿，补充任务进展后提交即可同步项目进度。'
              : '写一份日报，把今天的任务进展、完成情况、阻塞风险和次日计划记录到项目上。'}
          </p>
          <div className="mt-[13px] flex flex-wrap items-center gap-[15px] text-[length:var(--text-meta)] text-[rgba(226,239,231,0.6)] [&_.avatar]:shadow-none">
            <span className="inline-flex items-center gap-[5px]">
              <Avatar name={current?.author || '陈晨'} size={20} />
              {current?.author || '我'}
            </span>
            <span className="inline-flex items-center gap-[5px]">
              <CalendarDays size={12} /> {formatDate(current?.reportDate || new Date().toISOString().slice(0, 10), true)}
            </span>
            <span className="inline-flex items-center gap-[5px]">
              <Clock3 size={12} />
              {current?.submittedAt
                ? `${formatDateTime(current.submittedAt)} 提交`
                : '提交后自动写回任务进度'}
            </span>
          </div>
        </div>
        <div className="relative z-[1] flex flex-col items-end gap-[14px] max-[901px]:flex-row max-[901px]:items-center max-[901px]:justify-between max-[761px]:flex-col max-[761px]:items-stretch">
          {current && (
            <div className="flex gap-[24px] rounded-[12px] border border-[rgba(255,255,255,0.11)] bg-[rgba(255,255,255,0.055)] p-[13px_18px] backdrop-blur-[3px] max-[761px]:justify-between max-[481px]:gap-[12px] max-[481px]:p-[11px_13px]">
              <div className="flex flex-col gap-[1px] text-center">
                <strong className="text-[19px] tracking-[-0.03em] text-white [font-family:var(--font-display)] [font-weight:650] max-[481px]:text-[17px]">
                  {current.projectIds.length}
                </strong>
                <span className="text-[length:var(--text-meta)] text-[rgba(226,239,231,0.55)]">项目</span>
              </div>
              <div className="flex flex-col gap-[1px] text-center">
                <strong className="text-[19px] tracking-[-0.03em] text-white [font-family:var(--font-display)] [font-weight:650] max-[481px]:text-[17px]">
                  {current.itemCount}
                </strong>
                <span className="text-[length:var(--text-meta)] text-[rgba(226,239,231,0.55)]">任务进展</span>
              </div>
              <div className="flex flex-col gap-[1px] text-center">
                <strong className="text-[19px] tracking-[-0.03em] text-white [font-family:var(--font-display)] [font-weight:650] max-[481px]:text-[17px]">
                  {current.completedCount}
                </strong>
                <span className="text-[length:var(--text-meta)] text-[rgba(226,239,231,0.55)]">完成项</span>
              </div>
              <div className="flex flex-col gap-[1px] text-center">
                <strong className="text-[19px] tracking-[-0.03em] text-white [font-family:var(--font-display)] [font-weight:650] max-[481px]:text-[17px]">
                  {current.averageProgress || 0}%
                </strong>
                <span className="text-[length:var(--text-meta)] text-[rgba(226,239,231,0.55)]">平均进度</span>
              </div>
            </div>
          )}
          <button
            className="btn btn-dark !border-[#f0e7d6] !bg-[#f0e7d6] !text-[#1b3529] [font-weight:650] hover:!border-[#fff7e8] hover:!bg-[#fff7e8]"
            onClick={() =>
              current
                ? openReport(current)
                : createToday()
            }
          >
            {current ? (current.status === 'draft' ? '继续编辑' : '查看日报') : '写今日日报'}
            <ArrowRight size={14} />
          </button>
        </div>
      </section>

      <div className="mb-[18px] grid grid-cols-4 gap-[12px] max-[901px]:grid-cols-2 max-[481px]:gap-[8px]">
        <div className="relative flex min-h-[74px] min-w-0 items-center gap-[11px] rounded-[13px] border border-[var(--line)] bg-[var(--surface)] p-[13px_15px] shadow-[var(--shadow-sm)] max-[481px]:min-h-[66px] max-[481px]:gap-[8px] max-[481px]:p-[10px]">
          <span className="inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[9px] text-[color:var(--accent-600)] bg-[var(--accent-50)] max-[481px]:h-[29px] max-[481px]:w-[29px]">
            <CheckCircle2 size={17} />
          </span>
          <div className="flex min-w-0 flex-col gap-[1px]">
            <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)] max-[481px]:text-[length:var(--text-meta)]">今日已提交</span>
            <strong className="text-[22px] leading-[1.15] tracking-[-0.045em] text-[color:var(--ink-950)] [font-family:var(--font-display)] [font-weight:650] max-[481px]:text-[19px]">
              {coverage?.submitted ?? 0}
            </strong>
          </div>
          <em className="absolute right-[12px] top-[12px] whitespace-nowrap text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)] max-[481px]:hidden">
            当天应报 {coverage?.expected ?? 0} 人
          </em>
        </div>
        <div className="relative flex min-h-[74px] min-w-0 items-center gap-[11px] rounded-[13px] border border-[var(--line)] bg-[var(--surface)] p-[13px_15px] shadow-[var(--shadow-sm)] max-[481px]:min-h-[66px] max-[481px]:gap-[8px] max-[481px]:p-[10px]">
          <span className="inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[9px] text-[color:var(--ink-500)] bg-[var(--surface-muted)] max-[481px]:h-[29px] max-[481px]:w-[29px]">
            <FileText size={17} />
          </span>
          <div className="flex min-w-0 flex-col gap-[1px]">
            <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)] max-[481px]:text-[length:var(--text-meta)]">草稿</span>
            <strong className="text-[22px] leading-[1.15] tracking-[-0.045em] text-[color:var(--ink-950)] [font-family:var(--font-display)] [font-weight:650] max-[481px]:text-[19px]">
              {counts?.draft ?? 0}
            </strong>
          </div>
          <em className="absolute right-[12px] top-[12px] whitespace-nowrap text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)] max-[481px]:hidden">
            待提交
          </em>
        </div>
        <div className="relative flex min-h-[74px] min-w-0 items-center gap-[11px] rounded-[13px] border border-[var(--line)] bg-[var(--surface)] p-[13px_15px] shadow-[var(--shadow-sm)] max-[481px]:min-h-[66px] max-[481px]:gap-[8px] max-[481px]:p-[10px]">
          <span className="inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[9px] text-[color:var(--warning-700)] bg-[var(--warning-50)] max-[481px]:h-[29px] max-[481px]:w-[29px]">
            <Clock3 size={17} />
          </span>
          <div className="flex min-w-0 flex-col gap-[1px]">
            <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)] max-[481px]:text-[length:var(--text-meta)]">
              {coverage?.date === new Date().toISOString().slice(0, 10) ? '今日待提交' : '缺报'}
            </span>
            <strong className="text-[22px] leading-[1.15] tracking-[-0.045em] text-[color:var(--ink-950)] [font-family:var(--font-display)] [font-weight:650] max-[481px]:text-[19px]">
              {coverage?.date === new Date().toISOString().slice(0, 10)
                ? coverage?.pending ?? 0
                : coverage?.missing ?? 0}
            </strong>
          </div>
          <em className="absolute right-[12px] top-[12px] whitespace-nowrap text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)] max-[481px]:hidden">
            {coverage?.missingNames.length ? `${coverage.missingNames.length} 人未交` : '覆盖完整'}
          </em>
        </div>
        <div className="relative flex min-h-[74px] min-w-0 items-center gap-[11px] rounded-[13px] border border-[var(--line)] bg-[var(--surface)] p-[13px_15px] shadow-[var(--shadow-sm)] max-[481px]:min-h-[66px] max-[481px]:gap-[8px] max-[481px]:p-[10px]">
          <span className="inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[9px] text-[color:var(--info-600)] bg-[var(--info-50)] max-[481px]:h-[29px] max-[481px]:w-[29px]">
            <AlertTriangle size={17} />
          </span>
          <div className="flex min-w-0 flex-col gap-[1px]">
            <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)] max-[481px]:text-[length:var(--text-meta)]">迟报</span>
            <strong className="text-[22px] leading-[1.15] tracking-[-0.045em] text-[color:var(--ink-950)] [font-family:var(--font-display)] [font-weight:650] max-[481px]:text-[19px]">
              {coverage?.late ?? 0}
            </strong>
          </div>
          <em className="absolute right-[12px] top-[12px] whitespace-nowrap text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)] max-[481px]:hidden">
            当日 24:00 后提交
          </em>
        </div>
      </div>
      <p className="mb-[18px] mt-[-6px] text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
        应报人 = 你可见范围内启用账号且至少参与一个进行中项目；此处为当天窗口，部门视图按所选部门统计。应报人规则与驾驶舱、人员与报表相同，统计时间窗可能不同。
      </p>

      {coverage && coverage.missingNames.length > 0 && (
        <div className="mb-[18px] mt-[-8px] flex flex-wrap items-center gap-[10px] rounded-[12px] border border-dashed border-[var(--line-strong,var(--line))] bg-[var(--surface-soft)] p-[10px_14px] text-[length:var(--text-meta)] text-[color:var(--ink-500)] max-[901px]:items-start">
          <span className="inline-flex items-center gap-[5px] font-semibold text-[color:var(--ink-700)]">
            <Users size={13} />
            {coverage.date === new Date().toISOString().slice(0, 10) ? '今日待提交' : '本日缺报'}
          </span>
          <div className="flex flex-wrap gap-[6px]">
            {coverage.missingNames.map((name) => (
              <span
                className="inline-flex items-center gap-[4px] rounded-[999px] border border-[var(--line)] bg-[var(--surface)] pb-[2px] pl-[3px] pr-[8px] pt-[2px] text-[length:var(--text-meta)]"
                key={name}
              >
                <Avatar name={name} size={18} /> {name}
              </span>
            ))}
          </div>
          {coverage.lateNames.length > 0 && (
            <em className="ml-auto text-[length:var(--text-meta)] not-italic text-[color:var(--danger-600,#b64b32)] max-[901px]:ml-0">
              迟报：{coverage.lateNames.join('、')}
            </em>
          )}
        </div>
      )}

      <div className="panel mb-[14px] flex flex-wrap items-center gap-x-[18px] gap-y-[9px] !rounded-[12px] p-[10px_13px] !shadow-[var(--shadow-sm)]">
        <div className="segmented segmented-strip flex-wrap">
          {(
            [
              ['all', `全部 ${counts?.all ?? 0}`],
              ['draft', `草稿 ${counts?.draft ?? 0}`],
              ['submitted', `已提交 ${counts?.submitted ?? 0}`]
            ] as [Tab, string][]
          ).map(([value, label]) => (
            <button
              key={value}
              className={tab === value ? 'active' : ''}
              onClick={() => setTab(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <Select
          className="w-[132px] flex-none"
          triggerClassName="h-[34px] pl-[10px] pr-[26px] text-[11.5px]"
          value={groupMode}
          ariaLabel="分组方式"
          options={[
            { value: 'date', label: '按日期' },
            { value: 'project', label: '按项目' },
            { value: 'owner', label: '按提交人' },
            { value: 'status', label: '按状态' }
          ]}
          onChange={(value) => setGroupMode(value as GroupMode)}
        />
        <div className="relative ml-auto flex items-center max-[561px]:ml-0 max-[561px]:w-full">
          <Search size={14} className="pointer-events-none absolute left-[11px] text-[var(--ink-400)]" />
          <input
            className="h-[34px] w-[210px] rounded-[9px] border border-[var(--field-line)] bg-[var(--field-bg)] pl-8 pr-7 text-[11.5px] text-[var(--ink-900)] placeholder:text-[var(--ink-300)] focus:border-[var(--accent-500)] focus:bg-[var(--surface)] focus:shadow-[0_0_0_3px_rgba(60,138,113,0.1)] focus:outline-none max-[561px]:w-full"
            value={searchInput}
            placeholder="搜索日报内容或项目…"
            aria-label="搜索日报"
            onChange={(event) => setSearchInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') setKeyword(searchInput.trim());
            }}
          />
          {searchInput && (
            <button
              className="absolute right-[5px] top-1/2 inline-flex h-[20px] w-[20px] -translate-y-1/2 items-center justify-center rounded-[5px] border-0 bg-transparent p-0 text-[13px] leading-none text-[var(--ink-400)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink-700)]"
              aria-label="清空搜索"
              onClick={() => {
                setSearchInput('');
                setKeyword('');
              }}
            >
              ×
            </button>
          )}
        </div>
      </div>

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在加载日报…" />
        </div>
      ) : error ? (
        <ErrorBlock message={error} onRetry={reload} />
      ) : reports.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={FileText}
            title={keyword ? '没有匹配的日报' : '还没有日报'}
            description={keyword ? '换个关键词试试，或清空搜索。' : '从今天的日报开始，把任务进展沉淀到项目上。'}
            action={
              !keyword && (
                <button className="btn btn-primary btn-sm" onClick={createToday}>
                  <Plus size={14} /> 写今日日报
                </button>
              )
            }
          />
        </div>
      ) : (
        <div className="panel !p-0">
          {groups.map((group) => (
            <section
              className="px-[14px] pb-[15px] pt-[13px] [&:not(:first-child)]:border-t [&:not(:first-child)]:border-[var(--line)]"
              key={group.key}
            >
              <header className="mb-[10px] flex items-center gap-[8px]">
                {groupMode === 'owner' ? (
                  <Avatar name={group.label} size={24} />
                ) : groupMode === 'status' ? (
                  <span
                    className={`block h-[8px] w-[8px] rounded-full ${group.key === 'submitted' ? 'bg-[var(--accent-500)]' : 'bg-[var(--ink-300)]'}`}
                  />
                ) : null}
                <h3 className="m-0 text-[13px] [font-weight:650] text-[color:var(--ink-900)]">{group.label}</h3>
                <span className="ml-auto whitespace-nowrap text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                  {group.sub ? `${group.sub} · ` : ''}
                  {group.reports.length} 份
                </span>
              </header>
              <div className="grid gap-[1px] overflow-hidden rounded-[11px] border border-[var(--line)] bg-[var(--line)]">
                {group.reports.map((report) => (
                  <div
                    className="grid cursor-pointer grid-cols-[92px_minmax(0,1fr)_112px] gap-[12px] bg-[var(--surface)] px-[12px] py-[10px] hover:bg-[var(--surface-soft)] max-[901px]:grid-cols-[84px_minmax(0,1fr)]"
                    key={`${group.key}-${report.id}`}
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      report.status === 'draft'
                        ? openReport(report)
                        : navigate(`/daily-reports/${report.id}`)
                    }
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter') return;
                      if (report.status === 'draft') openReport(report);
                      else navigate(`/daily-reports/${report.id}`);
                    }}
                  >
                    <div className="grid content-start gap-[2px]">
                      <strong className="text-[11.5px] text-[color:var(--ink-900)]">{shortDate(report.reportDate)}</strong>
                      <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{weekdayOf(report.reportDate)}</span>
                      <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{report.author}</span>
                    </div>
                    <div className="min-w-0">
                      <h4 className="m-0 text-[12.5px] font-semibold text-[color:var(--ink-800)]">
                        {report.summary || '未填写当日进展'}
                      </h4>
                      <p className="m-0 mt-[3px] line-clamp-1 text-[11px] leading-[1.5] text-[color:var(--ink-500)]">
                        {report.itemCount} 项任务进展 · 完成 {report.completedCount} 项 · 平均进度{' '}
                        {report.averageProgress || 0}%
                      </p>
                      <div className="mt-[7px] flex flex-wrap gap-[5px]">
                        {projectNames(report, projectMap).slice(0, 3).map((name) => (
                          <span
                            className="inline-flex items-center gap-[5px] rounded-[999px] border border-[var(--line)] bg-[var(--surface-soft)] px-[8px] py-[2px] text-[length:var(--text-meta)] [font-weight:550] text-[color:var(--ink-600)] before:h-[5px] before:w-[5px] before:rounded-full before:bg-[var(--ink-300)] before:content-['']"
                            key={name}
                          >
                            {name}
                          </span>
                        ))}
                        {report.projectIds.length > 3 && (
                          <span className="inline-flex items-center gap-[5px] rounded-[999px] border border-dashed border-[var(--line)] bg-[var(--surface-soft)] px-[8px] py-[2px] text-[length:var(--text-meta)] [font-weight:550] text-[color:var(--ink-400)] before:hidden">
                            +{report.projectIds.length - 3}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="grid content-start justify-items-end gap-[6px] max-[901px]:col-span-full max-[901px]:grid-flow-col max-[901px]:items-center max-[901px]:justify-start max-[901px]:justify-items-start max-[901px]:gap-[10px]">
                      <span className="text-[12px] [font-weight:650] text-[color:var(--accent-700)]">{report.averageProgress || 0}%</span>
                      <div className="flex items-center justify-between gap-[8px]">
                        <ReportStatusBadge status={report.status} />
                        {report.late && (
                          <span className="inline-flex items-center gap-[4px] whitespace-nowrap rounded-[999px] bg-[rgba(190,88,60,0.1)] px-[7px] py-[1px] text-[length:var(--text-meta)] [font-weight:650] tracking-[0.02em] text-[color:var(--danger-600,#b64b32)]">
                            迟报
                          </span>
                        )}
                        {isMakeupVisible(report) && (
                          <span className="inline-flex items-center gap-[4px] whitespace-nowrap rounded-[999px] border border-[var(--info-100)] bg-[var(--info-50)] px-[7px] py-[1px] text-[length:var(--text-meta)] [font-weight:650] text-[color:var(--info-700)]">
                            补交
                          </span>
                        )}
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={(event) => {
                            event.stopPropagation();
                            openReport(report);
                          }}
                        >
                          {report.status === 'draft' ? '继续编辑' : '查看'}
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
          <div className="flex items-center justify-between gap-[16px] border-t border-[var(--line)] bg-[var(--surface-soft)] px-[20px] py-[13px] text-[length:var(--text-meta)] text-[color:var(--ink-400)] max-[761px]:flex-col max-[761px]:items-start max-[761px]:gap-[4px]">
            <span className="inline-flex items-center gap-[5px]">
              <TrendingUp size={12} /> 提交日报会把任务进展写回项目，项目进度、健康度与燃尽图随之更新
            </span>
            <span>{reports.length} 份日报</span>
          </div>
        </div>
      )}

      {editorOpen && (
        <ReportEditorModal
          key={editorReportId ?? 'new'}
          reportId={editorReportId}
          presetProjectId={editorPresetProjectId}
          presetTaskId={editorPresetTaskId}
          onClose={closeEditor}
        />
      )}
    </div>
  );
}
