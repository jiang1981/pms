import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock3,
  Download,
  FileText,
  FolderKanban,
  FolderPlus,
  GitMerge,
  ListChecks,
  Plus,
  Timer,
  Users
} from 'lucide-react';
import { api } from '../lib/api';
import type { Project, Tone } from '../lib/types';
import { formatDateRange, remainingLabel } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { usePagination } from '../lib/usePagination';
import { useSort } from '../lib/useSort';
import { downloadCsv } from '../lib/export';
import { useSession } from '../lib/session';
import { Pager } from '../components/Pager';
import ProjectFormModal from '../components/ProjectFormModal';
import SearchChips, { type SearchToken } from '../components/SearchChips';
import { Tabs } from '../components/Tabs';
import { SortButton } from '../components/SortButton';
import { PROJECT_STATUS_META } from '../lib/constants';
import {
  Avatar,
  Badge,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  PriorityBadge,
  ProgressBar
} from '../components/ui';

type ProjectTab = 'all' | 'in_progress' | 'planning' | 'on_hold' | 'aborted' | 'completed';

/* 行首状态色条：默认 2px，悬停/聚焦加宽到 4px；中性灰与弱色在悬停时提亮 */
const ROW_BAR: Record<string, string> = {
  neutral:
    '[--row-bar:var(--line-strong)] hover:[--row-bar:var(--ink-400)] focus-visible:[--row-bar:var(--ink-400)]',
  info: '[--row-bar:var(--info-500)]',
  success: '[--row-bar:var(--accent-500)]',
  'success-weak':
    '[--row-bar:var(--accent-200)] hover:[--row-bar:var(--accent-500)] focus-visible:[--row-bar:var(--accent-500)]',
  warning: '[--row-bar:var(--warning-500)]',
  danger: '[--row-bar:var(--danger-500)]'
};

const PROJECT_ROW =
  'group relative grid grid-cols-[minmax(0,1fr)_120px_168px_104px_16px] items-center gap-5 border-x-0 border-t-0 border-b border-solid border-[var(--line)] px-[22px] py-[17px] text-inherit no-underline outline-none transition-[background,box-shadow] duration-[0.16s] [box-shadow:inset_2px_0_0_var(--row-bar),inset_0_0_0_1px_transparent] hover:bg-[var(--hover-surface)] hover:[box-shadow:inset_4px_0_0_var(--row-bar),inset_0_0_0_1px_var(--hover-line)] focus-visible:bg-[var(--hover-surface)] focus-visible:[box-shadow:inset_4px_0_0_var(--row-bar),inset_0_0_0_1px_var(--hover-line)] last:border-b-0 max-[1181px]:grid-cols-[minmax(0,1fr)_110px_150px_16px] max-[1181px]:gap-4 max-[1181px]:px-5 max-[901px]:grid-cols-[minmax(0,1fr)_105px_16px] max-[701px]:grid-cols-[minmax(0,1fr)_14px] max-[701px]:gap-2.5 max-[701px]:px-4';

const TABLE_HEAD =
  'grid grid-cols-[minmax(0,1fr)_120px_168px_104px_16px] items-center gap-5 border-x-0 border-t-0 border-b border-solid border-[var(--line)] bg-[var(--surface-soft)] px-[22px] py-[11px] text-[length:var(--text-meta)] font-semibold tracking-[0.05em] text-[var(--ink-600)] max-[1181px]:grid-cols-[minmax(0,1fr)_110px_150px_16px] max-[1181px]:gap-4 max-[1181px]:px-5 max-[1181px]:[&>span:nth-child(4)]:hidden max-[901px]:grid-cols-[minmax(0,1fr)_105px_16px] max-[901px]:[&>span:nth-child(3)]:hidden max-[701px]:hidden';

const FLAG_CHIP =
  'inline-flex h-[22px] items-center gap-[3px] rounded-[4px] border border-solid border-[var(--accent-200)] bg-[var(--accent-50)] px-1.5 text-[length:var(--text-meta)] font-medium text-[var(--accent-700)]';

const tabs: { key: ProjectTab; label: string }[] = [
  { key: 'all', label: '全部项目' },
  { key: 'in_progress', label: '进行中' },
  { key: 'planning', label: '规划中' },
  { key: 'on_hold', label: '已暂停' },
  { key: 'aborted', label: '已中止' },
  { key: 'completed', label: '已完成' }
];

type ProjectSort = 'name' | 'owner' | 'due' | 'progress';

/* 排序口径：截止按剩余天数升序（逾期最先），空截止排最后 */
const PROJECT_SORTERS: Record<ProjectSort, (a: Project, b: Project) => number> = {
  name: (a, b) => a.name.localeCompare(b.name, 'zh'),
  owner: (a, b) => a.owner.localeCompare(b.owner, 'zh'),
  due: (a, b) => (a.daysLeft ?? Number.MAX_SAFE_INTEGER) - (b.daysLeft ?? Number.MAX_SAFE_INTEGER),
  progress: (a, b) => a.progress - b.progress
};

function isClosedStatus(status: Project['status']) {
  return status === 'completed' || status === 'aborted';
}

type RowBadge = { label: string; tone: Tone };

/**
 * 只标异常、不标常态；流程状态与健康度各自独立成徽标，不再用「 · 」拼成一条：
 * - 进行中（running）与健康「正常 / 待启动 / 待结项」不产出徽标；
 * - 非常态流程只保留规划中、启动确认中、变更审批中、已暂停、已中止、已完成；
 * - 健康度只保留 warning / danger，与流程徽标同义（含「已中止」）时去重；
 * - 两个维度可以并存，但每个徽标只表达一件事。
 */
function projectRowBadges(project: Project): RowBadge[] {
  const labels: RowBadge[] = [];
  const { health } = project;

  switch (project.status) {
    case 'planning':
      labels.push({ label: '规划中', tone: 'neutral' });
      break;
    case 'on_hold':
      labels.push({ label: '已暂停', tone: 'warning' });
      break;
    case 'completed':
      labels.push({ label: '已完成', tone: 'success' });
      break;
    case 'aborted':
      labels.push({ label: '已中止', tone: 'danger' });
      break;
    default:
      break;
  }

  if (project.subState === 'startup_confirming') {
    labels.push({ label: '启动确认中', tone: 'warning' });
  } else if (project.subState === 'change_reviewing') {
    labels.push({ label: '变更审批中', tone: 'warning' });
  }

  const healthNeedsAttention =
    (health.tone === 'warning' || health.tone === 'danger') &&
    health.key !== 'aborted' &&
    // 逾期已由行内「已逾期 N 天」表达，健康度不再重复出徽标
    health.key !== 'delayed' &&
    !labels.some((item) => item.label === health.label);
  if (healthNeedsAttention) {
    labels.push({ label: health.label, tone: health.tone });
  }

  return labels;
}

function projectTimeLabel(project: Project) {
  if (project.status === 'completed') return '已完成';
  if (project.status === 'aborted') return '已中止';
  const overdue = project.daysLeft !== null && project.daysLeft < 0;
  if (project.status === 'planning' && !overdue) return '待启动';
  return remainingLabel(project.daysLeft, project.endDate);
}

function ProjectRow({ project }: { project: Project }) {
  const { taskStats } = project;
  const progressTone =
    project.health.tone === 'danger' ? 'danger' : project.health.tone === 'success' ? 'accent' : 'warning';
  // 左侧色条与状态徽标同一 tone 口径；已完成用同色系的弱色，避免终态与进行中抢注意力
  const barTone = project.status === 'completed' ? 'success-weak' : project.subStateTone || 'neutral';
  const rowBadges = projectRowBadges(project);
  /* 徽标只保留前两枚异常级，其余收进 +N（title 里给出全量），避免一行七八枚同权重徽标 */
  const visibleBadges = rowBadges.slice(0, 2);
  const hiddenBadges = rowBadges.slice(2);
  // ≤900 时进度列（含「已逾期 N 天」）整列隐藏，把同一句逾期信息并回首行，保证窄屏仍有唯一信号
  const overdueInline =
    !isClosedStatus(project.status) && project.daysLeft !== null && project.daysLeft < 0;
  const missing = project.dailyCoverage?.missing ?? 0;
  const late = project.dailyCoverage?.late ?? 0;

  return (
    <div role="row" className={`${PROJECT_ROW} ${ROW_BAR[barTone] ?? ''}`}>
      <div role="cell" className="min-w-0">
        <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 overflow-hidden [&>.priority-tag]:flex-none max-[1181px]:gap-x-[5px] max-[461px]:gap-x-1">
          <span className="project-code">{project.code}</span>
          <PriorityBadge priority={project.priority} />
          {project.myRole && (
            <span className={`${FLAG_CHIP} flex-none`} title={`你与该项目：${project.myRole}`}>
              <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{project.myRole}</span>
            </span>
          )}
          {visibleBadges.length > 0 && (
            <span className="inline-flex flex-none items-center gap-1.5 [&_.badge-dot]:h-1 [&_.badge-dot]:w-1 max-[461px]:gap-1">
              {visibleBadges.map((badge) => (
                <Badge key={badge.label} tone={badge.tone} dot className="h-5 rounded-[5px] px-1.5 text-[length:var(--text-meta)] font-semibold">
                  {badge.label}
                </Badge>
              ))}
              {hiddenBadges.length > 0 && (
                <span
                  className="inline-flex h-5 flex-none items-center rounded-[5px] bg-[var(--surface-muted)] px-1.5 text-[length:var(--text-meta)] font-semibold text-[var(--ink-500)]"
                  title={hiddenBadges.map((badge) => badge.label).join('、')}
                >
                  +{hiddenBadges.length}
                </span>
              )}
            </span>
          )}
          {overdueInline && (
            <span className="hidden items-center gap-[3px] whitespace-nowrap text-[length:var(--text-meta)] font-semibold text-[var(--danger-600)] max-[901px]:inline-flex">
              <Timer size={11} />
              {projectTimeLabel(project)}
            </span>
          )}
          {(project.mergedCount ?? 0) > 0 && (
            <span
              className={`${FLAG_CHIP} min-w-0 flex-[0_1_auto] [&>svg]:flex-none`}
              title={`由 ${project.mergedCount! + 1} 条需求合并立项`}
            >
              <GitMerge size={11} />
              <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
                合并 {project.mergedCount! + 1} 条需求
              </span>
            </span>
          )}
          {!isClosedStatus(project.status) && (missing > 0 || late > 0) && (
            <span
              className="inline-flex min-w-0 flex-none items-center gap-1 whitespace-nowrap text-[length:var(--text-meta)] text-[var(--ink-500)]"
              title={[
                missing > 0
                  ? `今日应报 ${project.dailyCoverage!.expected} 人，未提交：${project.dailyCoverage!.missingNames.join('、')}`
                  : '',
                late > 0 ? '今日存在迟报日报' : ''
              ]
                .filter(Boolean)
                .join('；')}
            >
              <Users size={11} />
              {[missing > 0 ? `缺报 ${missing}` : '', late > 0 ? `迟报 ${late}` : ''].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>
        <h3
          className="truncate text-[13px] font-semibold tracking-[-0.005em] text-[var(--ink-900)] transition-colors group-hover:text-[var(--accent-700)] group-focus-within:text-[var(--accent-700)]"
          title={project.name}
        >
          <Link
            to={`/projects/${project.id}`}
            className="outline-none after:absolute after:inset-0 after:content-['']"
          >
            {project.name}
          </Link>
        </h3>
        <p
          className="mt-1 line-clamp-1 text-[length:var(--text-meta)] leading-[1.55] text-[var(--ink-400)]"
          title={project.description || '暂未填写项目概述'}
        >
          {project.description || '暂未填写项目概述'}
        </p>
      </div>

      <div role="cell" className="flex min-w-0 items-center gap-[7px] max-[701px]:hidden">
        <Avatar name={project.owner} size={27} />
        <strong className="truncate text-[length:var(--text-meta)] font-medium text-[var(--ink-700)]">{project.owner}</strong>
      </div>

      <div role="cell" className="flex min-w-0 flex-col gap-[5px] max-[901px]:hidden">
        <div className="flex items-baseline justify-between gap-1.5">
          <span className="truncate text-[length:var(--text-meta)] text-[var(--ink-400)]">
            {project.expectedProgress ? `整体进度 · 计划 ${project.expectedProgress}%` : '整体进度'}
          </span>
          <strong className="flex-none text-[length:var(--text-meta)] font-semibold text-[var(--ink-800)]">{project.progress}%</strong>
        </div>
        <ProgressBar value={project.progress} tone={progressTone} height={5} label={`${project.name} 进度`} />
        <div className="flex items-center justify-between gap-2 text-[length:var(--text-meta)] text-[var(--ink-400)]">
          <span className="inline-flex min-w-0 items-center gap-[3px] overflow-hidden text-ellipsis whitespace-nowrap">
            <CalendarDays size={11} />
            {formatDateRange(project.startDate, project.endDate)}
          </span>
          <span
            className={`inline-flex min-w-0 items-center gap-[3px] overflow-hidden text-ellipsis whitespace-nowrap ${
              !isClosedStatus(project.status) && project.daysLeft !== null && project.daysLeft < 0
                ? 'text-danger'
                : ''
            }`}
          >
            <Timer size={11} />
            {projectTimeLabel(project)}
          </span>
        </div>
      </div>

      <div role="cell" className="flex flex-col gap-[3px] text-[length:var(--text-meta)] text-[var(--ink-500)] max-[1181px]:hidden">
        <span className="inline-flex items-center gap-1">
          <ListChecks size={12} /> {taskStats.done}/{taskStats.total || 0} 任务
        </span>
        {taskStats.blocked > 0 && (
          <span className="inline-flex items-center gap-1 text-[var(--danger-600)]">
            <CircleAlert size={11} /> {taskStats.blocked} 阻塞
          </span>
        )}
        {taskStats.overdue > 0 && (
          <span className="inline-flex items-center gap-1 text-[var(--danger-600)]">
            <CircleAlert size={11} /> {taskStats.overdue} 逾期
          </span>
        )}
      </div>

      <div role="cell" aria-hidden="true" className="flex justify-end">
        <ChevronRight
          size={16}
          className="text-[var(--ink-300)] transition-[transform,color] duration-[0.16s] group-hover:translate-x-0.5 group-hover:text-[var(--accent-600)] group-focus-within:translate-x-0.5 group-focus-within:text-[var(--accent-600)]"
        />
      </div>
    </div>
  );
}

export default function Projects() {
  const { data, loading, error, reload } = useApi(() => api.getProjects(), []);
  const { can } = useSession();
  const canCreate = can('project:create');
  const [activeTab, setActiveTab] = useState<ProjectTab>('all');
  const [search, setSearch] = useState('');
  /** 关键词标签与 URL 同源：多个词用 | 分隔，命中条件为「与」，刷新/复制链接可还原 */
  const [searchParams, setSearchParams] = useSearchParams();
  const keywords = useMemo(
    () =>
      (searchParams.get('q') ?? '')
        .split('|')
        .map((word) => word.trim())
        .filter(Boolean),
    [searchParams]
  );
  const applyKeywords = (nextKeywords: string[]) => {
    const next = new URLSearchParams(searchParams);
    if (nextKeywords.length) next.set('q', nextKeywords.join('|'));
    else next.delete('q');
    setSearchParams(next);
  };
  const removeKeyword = (word: string) => applyKeywords(keywords.filter((item) => item !== word));
  const addKeyword = () => {
    const word = search.trim();
    if (!word) return;
    if (!keywords.includes(word)) applyKeywords([...keywords, word]);
    setSearch('');
  };
  const clearSearch = () => {
    setSearch('');
    applyKeywords([]);
  };
  const searchTokens: SearchToken[] = keywords.map((word) => ({
    key: `keyword:${word}`,
    label: word,
    removeLabel: `移除关键词 ${word}`,
    onRemove: () => removeKeyword(word)
  }));
  /** 工作台指标卡带 ?mine=1 进入：只看我参与的项目，作为可移除的筛选标签展示 */
  const mineOnly = searchParams.get('mine') === '1';
  if (mineOnly) {
    searchTokens.unshift({
      key: 'mine',
      label: '我参与的项目',
      icon: <Users size={11} aria-hidden="true" />,
      removeLabel: '清除“我参与的项目”筛选',
      onRemove: () => {
        const next = new URLSearchParams(searchParams);
        next.delete('mine');
        setSearchParams(next);
      }
    });
  }

  const filtered = useMemo(() => {
    if (!data) return [];
    const terms = keywords.map((word) => word.toLowerCase());
    return data.projects.filter((project) => {
      const statusMatch = activeTab === 'all' || project.status === activeTab;
      if (!statusMatch) return false;
      if (mineOnly && !project.myRole) return false;
      if (!terms.length) return true;
      const haystack = [project.name, project.code, project.owner, project.description]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [data, activeTab, keywords, mineOnly]);

  const { sorted, sort, toggle } = useSort(filtered, PROJECT_SORTERS);
  const paging = usePagination(
    sorted,
    24,
    `${activeTab}|${keywords.join('|')}|${mineOnly}|${sort.key ?? ''}|${sort.dir}`
  );

  const counts = data?.counts;
  // 风险项目：非终态且健康度偏离理想状态（有风险、进度滞后、临近交付、已暂停）
  const riskCount = data
    ? data.projects.filter(
        (project) =>
          !isClosedStatus(project.status) &&
          (project.health.tone === 'danger' ||
            project.health.tone === 'warning' ||
            project.health.key === 'paused')
      ).length
    : 0;

  const openCreate = () => {
    const next = new URLSearchParams(searchParams);
    next.set('new', '1');
    setSearchParams(next);
  };

  const closeCreate = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('new');
    next.delete('requirementId');
    next.delete('requirementIds');
    setSearchParams(next, { replace: true });
  };

  const exportCsv = () =>
    downloadCsv(
      `项目-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { label: '编号', value: (project: Project) => project.code },
        { label: '项目名称', value: (project) => project.name },
        { label: '负责人', value: (project) => project.owner },
        { label: '状态', value: (project) => PROJECT_STATUS_META[project.status]?.label ?? project.status },
        { label: '优先级', value: (project) => project.priority },
        { label: '进度', value: (project) => `${project.progress}%` },
        { label: '开始日期', value: (project) => project.startDate ?? '' },
        { label: '截止日期', value: (project) => project.endDate ?? '' },
        { label: '剩余/逾期', value: (project) => projectTimeLabel(project) },
        { label: '任务完成', value: (project) => `${project.taskStats.done}/${project.taskStats.total}` },
        { label: '阻塞任务', value: (project) => project.taskStats.blocked },
        { label: '逾期任务', value: (project) => project.taskStats.overdue }
      ],
      sorted
    );

  /** 创建弹窗由 URL 驱动：/projects/new 会重定向到 ?new=1，刷新或分享链接都能还原 */
  const createOpen = searchParams.get('new') === '1';
  const createRequirementIds = useMemo(() => {
    const ids = (searchParams.get('requirementIds') ?? '')
      .split(',')
      .concat(searchParams.get('requirementId') ?? '')
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isInteger(value) && value > 0);
    return Array.from(new Set(ids));
  }, [searchParams]);

  return (
    <div className="page">
      <PageHeader
        eyebrow="交付中心"
        title="项目管理"
        description="从需求立项到任务交付，持续看清项目进度、风险与团队节奏。"
        actions={
          <>
            <button className="btn btn-secondary" onClick={exportCsv} disabled={!sorted.length}>
              <Download size={15} />
              导出 CSV
            </button>
            {canCreate && (
              <button className="btn btn-primary" onClick={openCreate}>
                <Plus size={16} />
                创建项目
              </button>
            )}
          </>
        }
      />

      <div className="metric-row">
        <div className="metric is-static">
          <span className="metric-icon icon-neutral">
            <FileText size={16} />
          </span>
          <div>
            <span>全部项目</span>
            <strong>{counts?.all ?? 0}</strong>
          </div>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-info">
            <Clock3 size={16} />
          </span>
          <div>
            <span>进行中</span>
            <strong>{counts?.in_progress ?? 0}</strong>
          </div>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-warning">
            <CircleAlert size={16} />
          </span>
          <div>
            <span>风险项目</span>
            <strong>{riskCount}</strong>
          </div>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-success">
            <CheckCircle2 size={16} />
          </span>
          <div>
            <span>已完成</span>
            <strong>{counts?.completed ?? 0}</strong>
          </div>
        </div>
      </div>

      <div className="panel mb-5 flex flex-wrap items-center justify-between gap-[18px] rounded-xl! px-[13px] py-2.5 shadow-[var(--shadow-sm)]! max-[1181px]:flex-col max-[1181px]:items-stretch max-[1181px]:p-2.5">
        <Tabs
          variant="segmented"
          ariaLabel="按项目状态筛选"
          items={tabs.map((tab) => ({
            key: tab.key,
            label: tab.label,
            count: data?.counts[tab.key] ?? 0
          }))}
          value={activeTab}
          onChange={setActiveTab}
        />
        <div className="ml-auto flex min-w-0 flex-none items-center gap-2.5 max-[1181px]:ml-0 max-[1181px]:w-full max-[1181px]:max-w-none max-[1181px]:flex-[0_1_auto]">
          <SearchChips
            className="project-search"
            tokens={searchTokens}
            value={search}
            onChange={setSearch}
            onCommit={addKeyword}
            placeholder={
              keywords.length ? '继续搜索，回车生成标签' : '搜索项目、编号或负责人'
            }
            ariaLabel="搜索项目"
          />
        </div>
      </div>

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在加载项目…" />
        </div>
      ) : error ? (
        <ErrorBlock message={error} onRetry={reload} />
      ) : filtered.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={FolderKanban}
            title={keywords.length ? '没有找到匹配的项目' : '当前筛选下暂无项目'}
            description={
              keywords.length
                ? '尝试其他关键词，或清除搜索标签查看全部项目。'
                : canCreate
                  ? '可以从待立项的需求创建立项，也可以直接创建一个新项目。'
                  : '当前可见范围内暂无项目，可联系具备创建项目权限的成员发起立项。'
            }
            action={
              keywords.length ? (
                <button className="btn btn-secondary btn-sm" onClick={clearSearch}>
                  清空搜索
                </button>
              ) : canCreate ? (
                <button className="btn btn-primary btn-sm" onClick={openCreate}>
                  <FolderPlus size={14} /> 创建项目
                </button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="panel overflow-hidden">
          <div role="table" aria-label="项目列表" aria-rowcount={sorted.length}>
            <div role="row" className={TABLE_HEAD}>
              <span role="columnheader" aria-sort={sort.key === 'name' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <SortButton label="项目" active={sort.key === 'name'} dir={sort.dir} onClick={() => toggle('name')} />
              </span>
              <span role="columnheader" aria-sort={sort.key === 'owner' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <SortButton label="负责人" active={sort.key === 'owner'} dir={sort.dir} onClick={() => toggle('owner')} />
              </span>
              <span role="columnheader" aria-sort={sort.key === 'due' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <SortButton label="周期 / 进度" active={sort.key === 'due'} dir={sort.dir} onClick={() => toggle('due')} />
              </span>
              <span role="columnheader" aria-sort={sort.key === 'progress' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <SortButton label="任务" active={sort.key === 'progress'} dir={sort.dir} onClick={() => toggle('progress')} />
              </span>
              <span role="columnheader" aria-label="查看详情" />
            </div>
            <div role="rowgroup">
              {paging.items.map((project) => (
                <ProjectRow key={project.id} project={project} />
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-4 border-x-0 border-b-0 border-t border-solid border-[var(--line)] bg-[var(--surface-soft)] px-[22px] py-3 text-[length:var(--text-meta)] text-[var(--ink-400)] max-[701px]:flex-col max-[701px]:items-start max-[701px]:gap-1 max-[701px]:px-4 max-[701px]:py-[11px]">
            <span>项目进度按叶子任务工时加权自动计算</span>
            <Pager state={paging} unit="个项目" sizes={[24, 48, 0]} flush />
          </div>
        </div>
      )}

      {createOpen && (
        <ProjectFormModal requirementIds={createRequirementIds} onClose={closeCreate} />
      )}
    </div>
  );
}
