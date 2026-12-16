import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Archive,
  ArchiveRestore,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Clock3,
  Copy,
  Download,
  FileText,
  FolderKanban,
  FolderPlus,
  GitMerge,
  LayoutGrid,
  List,
  ListChecks,
  MoreHorizontal,
  Pencil,
  Plus,
  Sparkles,
  SlidersHorizontal,
  Timer
} from 'lucide-react';import { api, ApiError } from '../lib/api';
import type {
  ProjectBoardResponse,
  ProjectListCounts,
  ProjectListItem,
  ProjectListQuery,
  ProjectListResponse,
  ProjectListSort,
  ProjectMineView,
  ProjectStatus
} from '../lib/types';
import { formatDateRange, formatDateTime, remainingLabel } from '../lib/format';
import { useApi } from '../hooks/useApi';
import type { Pagination } from '../lib/usePagination';
import { downloadCsv } from '../lib/export';
import { useSession } from '../lib/session';
import { Pager } from '../components/Pager';
import ProjectFormModal from '../components/ProjectFormModal';
import SearchChips, { type SearchToken } from '../components/SearchChips';
import { Tabs } from '../components/Tabs';
import { SortButton } from '../components/SortButton';
import { ProjectBoard } from '../components/ProjectBoard';
import { ProjectBulkBar } from '../components/ProjectBulkBar';
import { ProjectHealthCell } from '../components/ProjectHealthCell';
import ProjectNextAction from '../components/ProjectNextAction';
import { ProjectQuickCreateModal } from '../components/ProjectQuickCreateModal';
import { useToast } from '../components/Toast';
import { Checkbox } from '../components/ui/checkbox';
import { Button } from '../components/ui/button';
import { Select } from '../components/ui/select';
import { MEMBERS, PRIORITIES, PRIORITY_META } from '../lib/constants';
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

const SORT_KEYS: ProjectListSort[] = [
  'attention',
  'updatedAt',
  'createdAt',
  'dueDate',
  'progress',
  'name',
  'owner',
  'priority'
];
const PAGE_SIZES = [24, 48, 100];
const MINE_ITEMS: { key: 'all' | ProjectMineView; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'owner', label: '我负责' },
  { key: 'involved', label: '我参与' },
  { key: 'approvals', label: '待我审批' },
  { key: 'risk', label: '有风险' }
];
const STATUS_TABS: { key: 'all' | ProjectStatus; label: string }[] = [
  { key: 'all', label: '全部项目' },
  { key: 'in_progress', label: '进行中' },
  { key: 'planning', label: '规划中' },
  { key: 'on_hold', label: '已暂停' },
  { key: 'aborted', label: '已中止' },
  { key: 'completed', label: '已完成' }
];
const HEALTH_OPTIONS = [
  { value: 'success', label: '正常', dotTone: 'success' },
  { value: 'warning', label: '需关注', dotTone: 'warning' },
  { value: 'danger', label: '高风险', dotTone: 'danger' },
  { value: 'neutral', label: '生命周期态', dotTone: 'neutral' },
  { value: 'info', label: '待收尾', dotTone: 'info' }
];

const GRID =
  'grid grid-cols-[24px_minmax(130px,1fr)_68px_96px_86px_76px_76px_58px_24px] items-center gap-1.5';
const TABLE_HEAD =
  `${GRID} border-x-0 border-t-0 border-b border-solid border-[var(--line)] bg-[var(--surface-soft)] px-3 py-2.5 text-[length:var(--text-meta)] font-semibold tracking-[0.03em] text-[var(--ink-600)]`;
const TABLE_ROW =
  `${GRID} border-x-0 border-t-0 border-b border-solid border-[var(--line)] px-3 py-3 text-inherit transition-[background] duration-150 hover:bg-[var(--hover-surface)] last:border-b-0`;

interface UrlState {
  view: 'list' | 'board';
  page: number;
  size: number;
  sort: ProjectListSort;
  order: 'asc' | 'desc' | '';
  status: string;
  q: string;
  mine: ProjectMineView | '';
  owner: string;
  priority: string;
  health: string;
  archived: '0' | '1' | 'all';
  departmentId: string;
}

function defaultOrder(sort: ProjectListSort): 'asc' | 'desc' {
  return sort === 'updatedAt' || sort === 'createdAt' || sort === 'progress' || sort === 'attention'
    ? 'desc'
    : 'asc';
}

function readState(params: URLSearchParams): UrlState {
  const view = params.get('view') === 'board' ? 'board' : 'list';
  const rawPage = Number(params.get('page'));
  const rawSize = Number(params.get('size'));
  const rawSort = params.get('sort') as ProjectListSort | null;
  const rawOrder = params.get('order');
  const rawMine = params.get('mine');
  const rawArchived = params.get('archived');
  return {
    view,
    page: Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1,
    size: PAGE_SIZES.includes(rawSize) ? rawSize : 24,
    sort: rawSort && SORT_KEYS.includes(rawSort) ? rawSort : 'attention',
    order: rawOrder === 'asc' || rawOrder === 'desc' ? rawOrder : '',
    status: params.get('status') || '',
    q: params.get('q') || '',
    mine:
      rawMine === 'owner' || rawMine === 'involved' || rawMine === 'approvals' || rawMine === 'risk'
        ? rawMine
        : '',
    owner: params.get('owner') || '',
    priority: params.get('priority') || '',
    health: params.get('health') || '',
    archived: rawArchived === '1' || rawArchived === 'all' ? rawArchived : '0',
    departmentId: params.get('departmentId') || ''
  };
}

function toApiQuery(state: UrlState, view: 'list' | 'board'): ProjectListQuery {
  const query: ProjectListQuery = {
    sort: state.sort,
    archived: state.archived
  };
  if (view === 'list') {
    query.page = state.page;
    query.size = state.size;
  }
  if (state.order) query.order = state.order;
  if (state.status) query.status = state.status;
  if (state.q) query.q = state.q;
  if (state.mine) query.mine = state.mine;
  if (state.owner) query.owner = state.owner;
  if (state.priority) query.priority = state.priority;
  if (state.health) query.health = state.health;
  if (state.departmentId) query.departmentId = Number(state.departmentId);
  return query;
}

function projectHints(project: ProjectListItem) {
  const hints: string[] = [...project.riskReasons];
  const { dailyCoverage, taskStats } = project;
  if (dailyCoverage && dailyCoverage.missing > 0) hints.push(`缺报 ${dailyCoverage.missing}`);
  if (taskStats.blocked > 0) hints.push(`阻塞 ${taskStats.blocked}`);
  if (taskStats.overdue > 0) hints.push(`逾期 ${taskStats.overdue}`);
  return Array.from(new Set(hints));
}

function RowMenu({
  project,
  canBulk,
  onArchive,
  onUnarchive,
  onCopy
}: {
  project: ProjectListItem;
  canBulk: boolean;
  onArchive: (project: ProjectListItem) => void;
  onUnarchive: (project: ProjectListItem) => void;
  onCopy: (project: ProjectListItem) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative flex justify-end">
      <button
        type="button"
        className="btn btn-ghost btn-sm h-7 w-7 p-0"
        aria-label={`更多操作：${project.name}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreHorizontal size={15} />
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="关闭菜单"
            className="fixed inset-0 z-10 cursor-default border-0 bg-transparent"
            onClick={() => setOpen(false)}
          />
          <div className="absolute top-8 right-0 z-20 min-w-[132px] overflow-hidden rounded-[9px] border border-solid border-[var(--line)] bg-[var(--surface)] py-1 shadow-[var(--shadow-lg)]">
            <Link
              to={`/projects/${project.id}`}
              className="flex items-center gap-2 px-3 py-1.5 text-[length:var(--text-meta)] text-[var(--ink-700)] no-underline hover:bg-[var(--hover-surface)]"
              onClick={() => setOpen(false)}
            >
              <Pencil size={12} /> 编辑 / 详情
            </Link>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-1.5 text-left text-[length:var(--text-meta)] text-[var(--ink-700)] hover:bg-[var(--hover-surface)]"
              onClick={() => {
                setOpen(false);
                onCopy(project);
              }}
            >
              <Copy size={12} /> 复制链接
            </button>
            {canBulk && project.capabilities.archive && (
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-1.5 text-left text-[length:var(--text-meta)] text-[var(--ink-700)] hover:bg-[var(--hover-surface)]"
                onClick={() => {
                  setOpen(false);
                  onArchive(project);
                }}
              >
                <Archive size={12} /> 归档
              </button>
            )}
            {canBulk && project.capabilities.unarchive && (
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-1.5 text-left text-[length:var(--text-meta)] text-[var(--ink-700)] hover:bg-[var(--hover-surface)]"
                onClick={() => {
                  setOpen(false);
                  onUnarchive(project);
                }}
              >
                <ArchiveRestore size={12} /> 恢复
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default function Projects() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { can, actor } = useSession();
  const canCreate = can('project:create');
  const canBulk = can('project:settings');

  const state = useMemo(() => readState(searchParams), [searchParams]);
  const query = useMemo(() => toApiQuery(state, state.view), [state]);
  const queryKey = useMemo(() => JSON.stringify(query), [query]);

  const { data, loading, error, errorCode, reload } = useApi<ProjectListResponse | ProjectBoardResponse>(
    () => (state.view === 'board' ? api.getProjectBoard({ ...query, limit: 20 }) : api.getProjects(query)),
    [state.view, queryKey]
  );
  // 风险指标跟随部门筛选：本部门用户不传也由服务端按部门收敛，全局用户切换部门时同步
  const risk = useApi(
    () => api.getProjects({ page: 1, size: 1, mine: 'risk', departmentId: Number(state.departmentId) || undefined }),
    [actor?.name, state.departmentId]
  );
  const departmentOptions = useApi(() => api.getDepartments(), []);

  const listData = data && 'items' in data ? data : null;
  const boardData = data && 'groups' in data ? data : null;
  const counts: ProjectListCounts | null = listData?.counts ?? boardData?.totals ?? null;
  const items = listData?.items ?? [];
  // 列表/看板切换时旧响应仍留在 data 里，按当前视图判断是否有可用数据，避免闪出错误空态
  const viewDataPending = loading && (state.view === 'board' ? !boardData : !listData);
  // P0b：只有 dataScope=all 才能切换部门筛选，本部门用户固定看自己部门
  const canFilterDepartment = Boolean(listData?.canViewAll ?? boardData?.canViewAll);

  const [selected, setSelected] = useState<number[]>([]);
  const [search, setSearch] = useState('');
  const [createMenu, setCreateMenu] = useState(false);

  useEffect(() => {
    setSelected([]);
  }, [queryKey]);

  const keywords = useMemo(
    () =>
      state.q
        .split('|')
        .map((word) => word.trim())
        .filter(Boolean),
    [state.q]
  );

  const updateParams = (patch: Record<string, string | null>, resetPage = true) => {
    const next = new URLSearchParams(searchParams);
    Object.entries(patch).forEach(([key, value]) => {
      if (!value) next.delete(key);
      else next.set(key, value);
    });
    if (resetPage) next.delete('page');
    setSearchParams(next);
  };

  const setPage = (page: number) => {
    const next = new URLSearchParams(searchParams);
    if (page <= 1) next.delete('page');
    else next.set('page', String(page));
    setSearchParams(next);
  };

  const setPageSize = (size: number) => {
    const next = new URLSearchParams(searchParams);
    if (size === 24) next.delete('size');
    else next.set('size', String(size));
    next.delete('page');
    setSearchParams(next);
  };

  const toggleSort = (field: ProjectListSort) => {
    const currentOrder = state.order || defaultOrder(state.sort);
    if (state.sort === field) {
      updateParams({ sort: field, order: currentOrder === 'asc' ? 'desc' : 'asc' });
    } else {
      updateParams({ sort: field, order: defaultOrder(field) });
    }
  };

  const applyKeywords = (nextKeywords: string[]) => {
    updateParams({ q: nextKeywords.length ? nextKeywords.join('|') : null });
  };
  const searchTokens: SearchToken[] = keywords.map((word) => ({
    key: `keyword:${word}`,
    label: word,
    removeLabel: `移除关键词 ${word}`,
    onRemove: () => applyKeywords(keywords.filter((item) => item !== word))
  }));
  const addKeyword = () => {
    const word = search.trim();
    if (!word) return;
    if (!keywords.includes(word)) applyKeywords([...keywords, word]);
    setSearch('');
  };

  const hasFilters = Boolean(
    state.status ||
      state.q ||
      state.mine ||
      state.owner ||
      state.priority ||
      state.health ||
      state.departmentId ||
      state.archived !== '0'
  );
  const moreFilterCount = [
    state.owner,
    state.priority,
    state.health,
    state.departmentId,
    state.archived !== '0' ? state.archived : ''
  ].filter(Boolean).length;

  const resetFilters = () => {
    const next = new URLSearchParams(searchParams);
    ['status', 'q', 'mine', 'owner', 'priority', 'health', 'archived', 'departmentId', 'page'].forEach((key) =>
      next.delete(key)
    );
    setSearchParams(next);
    setSearch('');
  };

  const effectiveOrder = state.order || defaultOrder(state.sort);
  const statusTabValue = (state.status || 'all') as (typeof STATUS_TABS)[number]['key'];

  const pageItems = items;
  const total = listData?.total ?? 0;
  const page = listData?.page ?? state.page;
  const pageCount = listData ? Math.max(1, Math.ceil(listData.total / listData.size)) : 1;
  const paging: Pagination<ProjectListItem> = {
    page,
    pageCount,
    pageSize: state.size,
    total,
    from: total ? (page - 1) * state.size + 1 : 0,
    to: Math.min(page * state.size, total),
    items: pageItems,
    setPage,
    setPageSize
  };

  const allSelected = pageItems.length > 0 && pageItems.every((project) => selected.includes(project.id));
  const someSelected = pageItems.some((project) => selected.includes(project.id));
  const toggleAll = (checked: boolean) => {
    if (checked) setSelected(pageItems.map((project) => project.id));
    else setSelected([]);
  };
  const toggleOne = (id: number, checked: boolean) =>
    setSelected((prev) => (checked ? [...new Set([...prev, id])] : prev.filter((item) => item !== id)));

  const runSingleArchive = async (project: ProjectListItem, action: 'archive' | 'unarchive') => {
    try {
      const result = await api.bulkProjects({ ids: [project.id], action });
      toast(
        result.failed.length
          ? result.failed[0].message
          : action === 'archive'
            ? `已归档 ${project.code}`
            : `已恢复 ${project.code}`,
        result.failed.length ? 'error' : 'success'
      );
      reload();
    } catch (requestError) {
      toast(requestError instanceof ApiError ? requestError.message : '操作失败，请稍后重试', 'error');
    }
  };

  const copyLink = async (project: ProjectListItem) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/projects/${project.id}`);
      toast('项目链接已复制');
    } catch {
      toast('复制失败，请手动复制地址栏链接', 'error');
    }
  };

  const exportCsv = () =>
    downloadCsv(
      `项目-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { label: '编号', value: (project: ProjectListItem) => project.code },
        { label: '项目名称', value: (project) => project.name },
        { label: '负责人', value: (project) => project.owner },
        { label: '状态', value: (project) => project.status },
        { label: '优先级', value: (project) => project.priority },
        { label: '进度', value: (project) => `${project.progress}%` },
        { label: '开始日期', value: (project) => project.startDate ?? '' },
        { label: '截止日期', value: (project) => project.endDate ?? '' },
        { label: '剩余/逾期', value: (project) => remainingLabel(project.daysLeft, project.endDate) },
        { label: '健康度', value: (project) => project.health.label },
        { label: '风险原因', value: (project) => project.riskReasons.join('；') }
      ],
      pageItems
    );

  const newParam = searchParams.get('new');
  const quickOpen = newParam === 'quick';
  const createOpen = newParam === '1';

  const openNewParam = (value: 'quick' | '1') => {
    const next = new URLSearchParams(searchParams);
    next.set('new', value);
    setSearchParams(next);
    setCreateMenu(false);
  };
  const closeCreate = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('new');
    next.delete('requirementId');
    next.delete('requirementIds');
    setSearchParams(next, { replace: true });
  };
  const createRequirementIds = useMemo(() => {
    const ids = (searchParams.get('requirementIds') ?? '')
      .split(',')
      .concat(searchParams.get('requirementId') ?? '')
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isInteger(value) && value > 0);
    return Array.from(new Set(ids));
  }, [searchParams]);

  const activeMetric: 'all' | 'in_progress' | 'risk' | 'completed' =
    state.mine === 'risk' ? 'risk' : state.status === 'in_progress' ? 'in_progress' : state.status === 'completed' ? 'completed' : state.status ? 'all' : 'all';

  const metricClick = (key: 'all' | 'in_progress' | 'risk' | 'completed') => {
    if (key === 'risk') updateParams({ mine: 'risk', status: null });
    else if (key === 'in_progress') updateParams({ status: 'in_progress', mine: null });
    else if (key === 'completed') updateParams({ status: 'completed', mine: null });
    else updateParams({ status: null, mine: null });
  };

  const emptyState = (() => {
    if (state.mine) {
      return {
        title: '「我的」视图下暂无项目',
        description: '换了视角或清空筛选后再看看；「我参与」不会扩大你的数据可见范围。'
      };
    }
    if (state.archived === '1') {
      return { title: '暂无已归档项目', description: '只有已完成或已中止的项目可以归档。' };
    }
    if (hasFilters) {
      return { title: '筛选无结果', description: '当前筛选条件下没有项目，试试放宽条件或重置筛选。' };
    }
    return {
      title: '还没有项目',
      description: canCreate
        ? '可以从待立项的需求创建立项，也可以快速创建一个新项目。'
        : '当前可见范围内暂无项目，可联系具备创建项目权限的成员发起立项。'
    };
  })();

  return (
    <div className="page">
      <PageHeader
        eyebrow="交付中心"
        title="项目管理"
        description="从需求立项到任务交付，持续看清项目进度、风险与团队节奏。"
        actions={
          <>
            <Button variant="secondary" onClick={exportCsv} disabled={!pageItems.length}>
              <Download size={15} />
              导出 CSV
            </Button>
            {canCreate && (
              <div className="relative inline-flex">
                <Button variant="primary" onClick={() => openNewParam('quick')}>
                  <Sparkles size={15} />
                  快速创建
                </Button>
                <Button
                  variant="primary"
                  className="ml-[-1px] rounded-l-none! px-2!"
                  aria-label="更多创建方式"
                  aria-expanded={createMenu}
                  onClick={() => setCreateMenu((value) => !value)}
                >
                  <ChevronDown size={14} />
                </Button>
                {createMenu && (
                  <>
                    <button
                      type="button"
                      aria-label="关闭创建菜单"
                      className="fixed inset-0 z-10 cursor-default border-0 bg-transparent"
                      onClick={() => setCreateMenu(false)}
                    />
                    <div className="absolute top-10 right-0 z-20 min-w-[168px] overflow-hidden rounded-[9px] border border-solid border-[var(--line)] bg-[var(--surface)] py-1 shadow-[var(--shadow-lg)]">
                      <button
                        type="button"
                        className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-2 text-left text-[length:var(--text-meta)] text-[var(--ink-700)] hover:bg-[var(--hover-surface)]"
                        onClick={() => openNewParam('quick')}
                      >
                        <Sparkles size={13} /> 快速创建
                      </button>
                      <button
                        type="button"
                        className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-2 text-left text-[length:var(--text-meta)] text-[var(--ink-700)] hover:bg-[var(--hover-surface)]"
                        onClick={() => openNewParam('1')}
                      >
                        <Plus size={13} /> 详细创建
                      </button>
                      <button
                        type="button"
                        className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-2 text-left text-[length:var(--text-meta)] text-[var(--ink-700)] hover:bg-[var(--hover-surface)]"
                        onClick={() => {
                          setCreateMenu(false);
                          navigate('/requirements?status=approved');
                        }}
                      >
                        <FolderPlus size={13} /> 从需求立项
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        }
      />

      <div className="metric-row">
        <button
          type="button"
          className={`metric ${activeMetric === 'all' ? 'is-active' : ''}`}
          onClick={() => metricClick('all')}
        >
          <span className="metric-icon icon-neutral">
            <FileText size={16} />
          </span>
          <div>
            <span>全部项目</span>
            <strong>{counts?.all ?? 0}</strong>
          </div>
        </button>
        <button
          type="button"
          className={`metric ${activeMetric === 'in_progress' ? 'is-active' : ''}`}
          onClick={() => metricClick('in_progress')}
        >
          <span className="metric-icon icon-info">
            <Clock3 size={16} />
          </span>
          <div>
            <span>进行中</span>
            <strong>{counts?.in_progress ?? 0}</strong>
          </div>
        </button>
        <button
          type="button"
          className={`metric ${activeMetric === 'risk' ? 'is-active' : ''}`}
          onClick={() => metricClick('risk')}
        >
          <span className="metric-icon icon-warning">
            <CircleAlert size={16} />
          </span>
          <div>
            <span>风险项目</span>
            <strong>{risk.data?.total ?? 0}</strong>
          </div>
        </button>
        <button
          type="button"
          className={`metric ${activeMetric === 'completed' ? 'is-active' : ''}`}
          onClick={() => metricClick('completed')}
        >
          <span className="metric-icon icon-success">
            <CheckCircle2 size={16} />
          </span>
          <div>
            <span>已完成</span>
            <strong>{counts?.completed ?? 0}</strong>
          </div>
        </button>
      </div>

      <div className="panel mb-4 flex flex-col gap-3 rounded-xl! px-3.5 py-3 shadow-[var(--shadow-sm)]!">
        <div className="flex flex-wrap items-center gap-3">
          <Tabs
            variant="segmented"
            ariaLabel="切换列表或看板"
            items={[
              { key: 'list', label: <span className="inline-flex items-center gap-1.5"><List size={13} /> 列表</span> },
              { key: 'board', label: <span className="inline-flex items-center gap-1.5"><LayoutGrid size={13} /> 看板</span> }
            ]}
            value={state.view}
            onChange={(next) => updateParams({ view: next === 'board' ? 'board' : null })}
          />
          <span className="h-5 w-px bg-[var(--line)]" />
          <div className="segmented segmented-strip inline-flex" role="radiogroup" aria-label="我的视图">
            {MINE_ITEMS.map((item) => (
              <button
                key={item.key}
                type="button"
                role="radio"
                aria-checked={(state.mine || 'all') === item.key}
                className={(state.mine || 'all') === item.key ? 'active' : ''}
                onClick={() => updateParams({ mine: item.key === 'all' ? null : item.key })}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2.5">
            <SearchChips
              className="project-search"
              tokens={searchTokens}
              value={search}
              onChange={setSearch}
              onCommit={addKeyword}
              placeholder={keywords.length ? '继续搜索，回车生成标签' : '搜索项目、编号或负责人'}
              ariaLabel="搜索项目"
            />
            <details className="relative">
              <summary className="btn btn-secondary btn-sm list-none cursor-pointer">
                <SlidersHorizontal size={13} /> 更多筛选
                {moreFilterCount > 0 && <Badge tone="info">{moreFilterCount}</Badge>}
              </summary>
              <div className="absolute top-9 right-0 z-20 w-[280px] rounded-[10px] border border-solid border-[var(--line)] bg-[var(--surface)] p-3 shadow-[var(--shadow-lg)]">
                <label className="mb-2 flex items-center justify-between gap-2 text-[length:var(--text-meta)] text-[var(--ink-600)]">
                  负责人
                  <Select
                    value={state.owner}
                    options={[{ value: '', label: '全部' }, ...MEMBERS.map((member) => ({ value: member.name, label: member.name }))]}
                    onChange={(value) => updateParams({ owner: value })}
                    ariaLabel="按负责人筛选"
                    triggerClassName="min-w-[130px]"
                  />
                </label>
                <label className="mb-2 flex items-center justify-between gap-2 text-[length:var(--text-meta)] text-[var(--ink-600)]">
                  优先级
                  <Select
                    value={state.priority}
                    options={[
                      { value: '', label: '全部' },
                      ...PRIORITIES.map((priority) => ({
                        value: priority,
                        label: PRIORITY_META[priority].label,
                        dotTone: PRIORITY_META[priority].tone
                      }))
                    ]}
                    onChange={(value) => updateParams({ priority: value })}
                    ariaLabel="按优先级筛选"
                    triggerClassName="min-w-[110px]"
                  />
                </label>
                <label className="mb-2 flex items-center justify-between gap-2 text-[length:var(--text-meta)] text-[var(--ink-600)]">
                  健康度
                  <Select
                    value={state.health}
                    options={[{ value: '', label: '全部' }, ...HEALTH_OPTIONS]}
                    onChange={(value) => updateParams({ health: value })}
                    ariaLabel="按健康度筛选"
                    triggerClassName="min-w-[120px]"
                  />
                </label>
                {canFilterDepartment && (
                  <label className="mb-2 flex items-center justify-between gap-2 text-[length:var(--text-meta)] text-[var(--ink-600)]">
                    部门
                    <Select
                      value={state.departmentId}
                      options={[
                        { value: '', label: '全部部门' },
                        ...(departmentOptions.data?.departments || []).map((department) => ({
                          value: String(department.id),
                          label: department.name
                        }))
                      ]}
                      onChange={(value) => updateParams({ departmentId: value })}
                      ariaLabel="按部门筛选"
                      triggerClassName="min-w-[130px]"
                    />
                  </label>
                )}
                <label className="flex items-center justify-between gap-2 text-[length:var(--text-meta)] text-[var(--ink-600)]">
                  归档
                  <Select
                    value={state.archived}
                    options={[
                      { value: '0', label: '未归档（默认）' },
                      { value: '1', label: '已归档' },
                      { value: 'all', label: '全部' }
                    ]}
                    onChange={(value) => updateParams({ archived: value === '0' ? null : value })}
                    ariaLabel="归档范围"
                    triggerClassName="min-w-[130px]"
                  />
                </label>
                <button type="button" className="btn btn-ghost btn-sm mt-2 w-full" onClick={resetFilters}>
                  清空筛选
                </button>
              </div>
            </details>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            variant="segmented"
            ariaLabel="按项目状态筛选"
            items={STATUS_TABS.map((tab) => ({
              key: tab.key,
              label: tab.label,
              count:
                tab.key === 'all'
                  ? counts?.all ?? 0
                  : counts?.[tab.key as keyof ProjectListCounts] ?? 0
            }))}
            value={statusTabValue}
            onChange={(key) =>
              updateParams({
                status: key === 'all' ? null : key,
                mine: state.mine === 'risk' && key !== 'all' ? null : state.mine || null
              })
            }
          />
          {hasFilters && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={resetFilters}>
              重置筛选
            </button>
          )}
        </div>
      </div>

      {viewDataPending ? (
        <div className="panel">
          <LoadingBlock label="正在加载项目…" />
        </div>
      ) : error ? (
        <div className="panel p-4">
          <ErrorBlock message={error} onRetry={reload} />
          {(errorCode?.startsWith('INVALID_') || errorCode === 'DEPARTMENT_FORBIDDEN') && (
            <div className="mt-3 text-center">
              <Button variant="secondary" size="sm" onClick={resetFilters}>
                重置筛选
              </Button>
            </div>
          )}
        </div>
      ) : state.view === 'board' ? (
        <ProjectBoard
          data={boardData}
          loading={loading}
          onOpenMore={(status) => updateParams({ status, view: null })}
        />
      ) : pageItems.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={FolderKanban}
            title={emptyState.title}
            description={emptyState.description}
            action={
              hasFilters ? (
                <Button variant="secondary" size="sm" onClick={resetFilters}>
                  重置筛选
                </Button>
              ) : canCreate ? (
                <Button variant="primary" size="sm" onClick={() => openNewParam('quick')}>
                  <FolderPlus size={14} /> 快速创建
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="panel overflow-hidden">
          <div className="overflow-x-auto">
            <div role="table" aria-label="项目列表" className="min-w-[720px]">
              <div role="row" className={TABLE_HEAD}>
                <span role="columnheader">
                  <Checkbox
                    checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                    onCheckedChange={(value) => toggleAll(value === true)}
                    aria-label="选择当前页全部项目"
                  />
                </span>
                <span role="columnheader" aria-sort={state.sort === 'name' ? (effectiveOrder === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <SortButton label="项目" active={state.sort === 'name'} dir={effectiveOrder} onClick={() => toggleSort('name')} />
                </span>
                <span role="columnheader" aria-sort={state.sort === 'owner' ? (effectiveOrder === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <SortButton label="负责人" active={state.sort === 'owner'} dir={effectiveOrder} onClick={() => toggleSort('owner')} />
                </span>
                <span role="columnheader" aria-sort={state.sort === 'dueDate' ? (effectiveOrder === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <SortButton label="周期 / 剩余" active={state.sort === 'dueDate'} dir={effectiveOrder} onClick={() => toggleSort('dueDate')} />
                </span>
                <span role="columnheader" aria-sort={state.sort === 'progress' ? (effectiveOrder === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <SortButton label="进度" active={state.sort === 'progress'} dir={effectiveOrder} onClick={() => toggleSort('progress')} />
                </span>
                <span role="columnheader">健康</span>
                <span role="columnheader">下一步</span>
                <span role="columnheader" aria-sort={state.sort === 'updatedAt' ? (effectiveOrder === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <SortButton label="更新于" active={state.sort === 'updatedAt'} dir={effectiveOrder} onClick={() => toggleSort('updatedAt')} />
                </span>
                <span role="columnheader" aria-label="行操作" />
              </div>
              <div role="rowgroup">
                {pageItems.map((project) => {
                  const hints = projectHints(project);
                  const archived = Boolean(project.archivedAt);
                  const closed = project.status === 'completed' || project.status === 'aborted';
                  return (
                    <div
                      role="row"
                      key={project.id}
                      className={`${TABLE_ROW} ${archived ? 'opacity-65' : ''} ${
                        selected.includes(project.id) ? 'bg-[var(--accent-50)]' : ''
                      }`}
                    >
                      <div role="cell" className="flex items-center">
                        <Checkbox
                          checked={selected.includes(project.id)}
                          onCheckedChange={(value) => toggleOne(project.id, value === true)}
                          aria-label={`选择项目 ${project.name}`}
                        />
                      </div>
                      <div role="cell" className="min-w-0">
                        <div className="mb-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                          <span className="project-code">{project.code}</span>
                          <PriorityBadge priority={project.priority} />
                          {project.mergedCount > 0 && (
                            <span
                              className="inline-flex items-center gap-1 rounded-[4px] border border-solid border-[var(--accent-200)] bg-[var(--accent-50)] px-1.5 text-[length:var(--text-meta)] text-[var(--accent-700)]"
                              title={`由 ${project.mergedCount + 1} 条需求合并立项`}
                            >
                              <GitMerge size={11} /> 合并 {project.mergedCount + 1}
                            </span>
                          )}
                          {archived && <Badge tone="neutral">已归档</Badge>}
                          {project.departmentName && <Badge tone="neutral">{project.departmentName}</Badge>}
                          {project.pendingForMe && <Badge tone="warning" dot>待你处理</Badge>}
                        </div>
                        <h3 className="m-0 truncate text-[13px] font-semibold text-[var(--ink-900)]">
                          <Link to={`/projects/${project.id}`} className="text-inherit no-underline hover:text-[var(--accent-700)]">
                            {project.name}
                          </Link>
                        </h3>
                        <p className="mt-0.5 line-clamp-1 text-[length:var(--text-meta)] text-[var(--ink-400)]">
                          {project.description || '暂未填写项目概述'}
                        </p>
                        {hints.length > 0 && (
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[length:var(--text-meta)] text-[var(--ink-500)]">
                            {hints.slice(0, 2).map((hint) => (
                              <span key={hint} className="inline-flex items-center gap-0.5">
                                <CircleAlert size={10} className="text-[var(--warning-600)]" /> {hint}
                              </span>
                            ))}
                            {hints.length > 2 && (
                              <span title={hints.slice(2).join('、')}>+{hints.length - 2}</span>
                            )}
                          </div>
                        )}
                      </div>
                      <div role="cell" className="flex min-w-0 items-center gap-1.5">
                        <Avatar name={project.owner} size={24} />
                        <span className="truncate text-[length:var(--text-meta)] text-[var(--ink-700)]">{project.owner}</span>
                      </div>
                      <div role="cell" className="flex min-w-0 flex-col gap-0.5 text-[length:var(--text-meta)] text-[var(--ink-500)]">
                        <span
                          className="inline-flex items-center gap-1 truncate"
                          title={formatDateRange(project.startDate, project.endDate)}
                        >
                          <CalendarDays size={11} />
                          {formatDateRange(project.startDate, project.endDate)}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 ${
                            !closed && project.daysLeft !== null && project.daysLeft < 0 ? 'text-[var(--danger-600)]' : ''
                          }`}
                          title={
                            project.status === 'completed'
                              ? '已完成'
                              : project.status === 'aborted'
                                ? '已中止'
                                : remainingLabel(project.daysLeft, project.endDate)
                          }
                        >
                          <Timer size={11} />
                          {project.status === 'completed'
                            ? '已完成'
                            : project.status === 'aborted'
                              ? '已中止'
                              : remainingLabel(project.daysLeft, project.endDate)}
                        </span>
                      </div>
                      <div role="cell" className="flex min-w-0 flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-1">
                          <strong className="text-[length:var(--text-meta)] text-[var(--ink-800)]">{project.progress}%</strong>
                          <span className="text-[length:var(--text-meta)] text-[var(--ink-400)]">
                            计划 {project.expectedProgress}%
                          </span>
                        </div>
                        <ProgressBar
                          value={project.progress}
                          tone={project.health.tone === 'danger' ? 'danger' : project.health.tone === 'warning' ? 'warning' : 'accent'}
                          height={5}
                          label={`${project.name} 确认进度`}
                        />
                        <span className="inline-flex items-center gap-1 text-[length:var(--text-meta)] text-[var(--ink-400)]">
                          <ListChecks size={10} /> {project.taskStats.done}/{project.taskStats.total || 0} 任务
                        </span>
                      </div>
                      <div role="cell" className="min-w-0">
                        <ProjectHealthCell project={project} />
                      </div>
                      <div role="cell" className="min-w-0">
                        <ProjectNextAction project={project} />
                      </div>
                      <div role="cell" className="text-[length:var(--text-meta)] text-[var(--ink-400)]">
                        {formatDateTime(project.updatedAt)}
                      </div>
                      <div role="cell">
                        <RowMenu
                          project={project}
                          canBulk={canBulk}
                          onArchive={(item) => runSingleArchive(item, 'archive')}
                          onUnarchive={(item) => runSingleArchive(item, 'unarchive')}
                          onCopy={copyLink}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-solid border-[var(--line)] bg-[var(--surface-soft)] px-4 py-3 text-[length:var(--text-meta)] text-[var(--ink-400)]">
            <span>项目进度按叶子任务工时加权自动计算</span>
            <Pager state={paging} unit="个项目" sizes={PAGE_SIZES} flush />
          </div>
        </div>
      )}

      {canBulk && state.view === 'list' && (
        <ProjectBulkBar
          selected={selected}
          onClear={() => setSelected([])}
          onDone={() => {
            setSelected([]);
            reload();
          }}
        />
      )}

      {createOpen && (
        <ProjectFormModal requirementIds={createRequirementIds} onClose={closeCreate} />
      )}

      <ProjectQuickCreateModal
        open={quickOpen}
        defaultOwner={actor?.name || ''}
        onClose={closeCreate}
        onCreated={(project) => {
          closeCreate();
          reload();
          navigate(`/projects/${project.id}`);
        }}
      />
    </div>
  );
}
