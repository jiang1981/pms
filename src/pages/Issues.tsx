import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Flame,
  FolderKanban,
  Plus,
  ShieldCheck,
  TimerOff
} from 'lucide-react';
import { api } from '../lib/api';
import { ISSUE_STATUS_META, ISSUE_TYPE_META, ISSUE_TYPES } from '../lib/constants';
import type { Issue, IssueStatus, IssueType } from '../lib/types';
import { formatDate } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { usePagination } from '../lib/usePagination';
import IssueFormModal from '../components/IssueFormModal';
import { Pager } from '../components/Pager';
import SearchChips, { type SearchToken } from '../components/SearchChips';
import { Select } from '../components/ui/select';
import {
  Avatar,
  EmptyState,
  ErrorBlock,
  IssueStatusBadge,
  IssueTypeBadge,
  LoadingBlock,
  PageHeader,
  PriorityBadge
} from '../components/ui';

type FilterTab = 'all' | IssueStatus;
type TypeFilter = 'all' | IssueType;

const overdueTagClass =
  'inline-flex h-5 items-center rounded-[5px] border border-[var(--danger-100)] bg-[var(--danger-50)] px-[6px] text-[9px] font-semibold text-[color:var(--danger-700)]';

const issueGrid =
  'grid grid-cols-[minmax(0,1fr)_150px_130px_105px_100px_16px] items-center gap-[18px] max-[1181px]:grid-cols-[minmax(0,1fr)_130px_110px_100px_16px] max-[981px]:grid-cols-[minmax(0,1fr)_120px_100px_16px]';

const tabs: { key: FilterTab; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'open', label: '待处理' },
  { key: 'in_progress', label: '处理中' },
  { key: 'resolved', label: '已解决' },
  { key: 'closed', label: '已关闭' }
];

function dueLabel(issue: Issue) {
  if (issue.status === 'resolved' || issue.status === 'closed') return '已闭环';
  if (!issue.dueDate) return '未设置目标';
  if (issue.daysLeft === null) return '';
  if (issue.daysLeft < 0) return `已逾期 ${Math.abs(issue.daysLeft)} 天`;
  if (issue.daysLeft === 0) return '今天到期';
  return `剩余 ${issue.daysLeft} 天`;
}

export default function Issues() {
  const { data, loading, error, reload } = useApi(() => api.getIssues(), []);
  const { can } = useSession();
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const navigate = useNavigate();
  /** 项目详情「查看全部」带 ?project=<id>[&projectName=<名称>] 进入，只保留该项目下的 Issue */
  const [searchParams, setSearchParams] = useSearchParams();
  const projectFilter = searchParams.get('project');
  const projectFilterId = Number(projectFilter) || null;
  const urlProjectName = searchParams.get('projectName')?.trim() ?? '';
  /** URL 未带名称（直接粘贴/外部链接）时按 id 回查项目，避免退化成「当前项目」这类占位 */
  const { data: projectLookup } = useApi(
    () => (projectFilterId ? api.getProject(projectFilterId) : Promise.resolve(null)),
    [projectFilterId]
  );
  /** 名称优先级：URL 参数 → Issue 列表自带的项目名 → 接口回查 → 事实性编号兜底 */
  const projectFilterName =
    urlProjectName ||
    (data?.issues ?? []).find((issue) => String(issue.projectId) === projectFilter)?.projectName ||
    projectLookup?.project.name ||
    (projectFilterId ? `项目 #${projectFilterId}` : '');
  /** 回查拿到名称后写回 URL，保证刷新、前进后退和复制链接都带得上真实项目名 */
  useEffect(() => {
    if (!projectFilterId || urlProjectName || !projectLookup?.project.name) return;
    const next = new URLSearchParams(searchParams);
    next.set('projectName', projectLookup.project.name);
    setSearchParams(next, { replace: true });
  }, [projectFilterId, urlProjectName, projectLookup, searchParams, setSearchParams]);
  /** 关键词 chip 来自 URL：多个词用 | 分隔，命中条件为「与」 */
  const keywords = useMemo(
    () =>
      (searchParams.get('q') ?? '')
        .split('|')
        .map((word) => word.trim())
        .filter(Boolean),
    [searchParams]
  );
  /**
   * chip 与 URL 同源：新增/删除都直接改写查询参数，
   * 写入历史（push）以便前进后退按条件步进，复制链接/刷新都能还原。
   */
  const applyChips = (nextKeywords: string[], project: string | null = projectFilter) => {
    const next = new URLSearchParams(searchParams);
    if (project) {
      next.set('project', project);
      // 名称与 id 同行，删除项目 chip 时一起清掉，避免残留指向错误项目
      if (projectFilterName) next.set('projectName', projectFilterName);
      else next.delete('projectName');
    } else {
      next.delete('project');
      next.delete('projectName');
    }
    if (nextKeywords.length) next.set('q', nextKeywords.join('|'));
    else next.delete('q');
    setSearchParams(next);
  };
  const removeKeyword = (word: string) => applyChips(keywords.filter((item) => item !== word));
  const clearProjectFilter = () => applyChips(keywords, null);
  const addKeyword = () => {
    const word = search.trim();
    if (!word) return;
    if (!keywords.includes(word)) applyChips([...keywords, word]);
    setSearch('');
  };
  /** 项目条件在前、关键词按加入顺序，二者共用同一套标签 */
  const searchTokens: SearchToken[] = [
    ...(projectFilter
      ? [
          {
            key: 'project',
            label: `项目：${projectFilterName}`,
            icon: <FolderKanban size={11} aria-hidden="true" />,
            removeLabel: '清除项目筛选',
            onRemove: clearProjectFilter
          }
        ]
      : []),
    ...keywords.map((word) => ({
      key: `keyword:${word}`,
      label: word,
      removeLabel: `移除关键词 ${word}`,
      onRemove: () => removeKeyword(word)
    }))
  ];

  const filtered = useMemo(() => {
    if (!data) return [];
    const terms = keywords.map((word) => word.toLowerCase());
    return data.issues.filter((issue) => {
      if (projectFilter && String(issue.projectId) !== projectFilter) return false;
      if (activeTab !== 'all' && issue.status !== activeTab) return false;
      if (typeFilter !== 'all' && issue.type !== typeFilter) return false;
      if (!terms.length) return true;
      const haystack = [
        issue.title,
        issue.code,
        issue.description,
        issue.owner,
        issue.reporter,
        issue.projectName
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [data, projectFilter, activeTab, typeFilter, keywords]);

  const paging = usePagination(
    filtered,
    6,
    `${projectFilter ?? ''}|${activeTab}|${typeFilter}|${keywords.join('|')}`
  );
  const hasFilter = !!projectFilter || keywords.length > 0 || typeFilter !== 'all';

  const counts = data?.counts;

  return (
    <div className="page">
      <PageHeader
        eyebrow="风险与问题"
        title="Issue 管理"
        description="把风险、缺陷和阻塞摆到台面上，明确负责人与解决时限，推动每一个问题闭环。"
        actions={
          can('issue:create') ? (
            <button className="btn btn-primary" onClick={() => setModalOpen(true)}>
              <Plus size={16} />
              登记 Issue
            </button>
          ) : null
        }
      />

      <div className="metric-row">
        <div className="metric is-static">
          <span className="metric-icon icon-warning">
            <CircleAlert size={16} />
          </span>
          <div>
            <span>未关闭</span>
            <strong>{counts?.active ?? 0}</strong>
          </div>
          <em>{counts?.open ?? 0} 条待处理</em>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-danger">
            <Flame size={16} />
          </span>
          <div>
            <span>P0 高优</span>
            <strong>{counts?.critical ?? 0}</strong>
          </div>
          <em>需要优先响应</em>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-danger-soft">
            <TimerOff size={16} />
          </span>
          <div>
            <span>已逾期</span>
            <strong>{counts?.overdue ?? 0}</strong>
          </div>
          <em>超过目标日期</em>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-success">
            <CheckCircle2 size={16} />
          </span>
          <div>
            <span>本周解决</span>
            <strong>{counts?.resolvedThisWeek ?? 0}</strong>
          </div>
          <em>持续闭环</em>
        </div>
      </div>

      <div className="panel mb-[14px] flex items-center justify-between gap-[18px] rounded-[12px] p-[10px_13px] shadow-[var(--shadow-sm)] max-[1181px]:flex-col max-[1181px]:items-stretch max-[1181px]:p-[10px] [&_.segmented_button.active]:!bg-[var(--surface-muted)] [&_.segmented_button.active]:!shadow-none [&_.segmented]:!bg-transparent [&_.segmented]:!p-0 [&_.segmented]:flex-wrap [&_.segmented_button]:!h-[31px] [&_.segmented_button]:!px-[10px] max-[1181px]:[&_.segmented]:flex-nowrap max-[1181px]:[&_.segmented]:overflow-x-auto max-[1181px]:[&_.segmented]:pb-[2px]">
        <div className="segmented">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              className={activeTab === tab.key ? 'active' : ''}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
              <span className="count">{counts?.[tab.key] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="flex min-w-0 flex-none flex-wrap items-center gap-2 max-[1181px]:w-full max-[561px]:flex-col max-[561px]:items-stretch">
          <Select
            className="w-[112px] flex-none max-[561px]:w-full"
            triggerClassName="h-[34px] pl-[11px] border-transparent bg-[var(--surface-soft)] text-[11px] hover:border-transparent focus:bg-[var(--surface)] data-[state=open]:bg-[var(--surface)]"
            value={typeFilter}
            options={[
              { value: 'all', label: '全部类型' },
              ...ISSUE_TYPES.map((type) => ({ value: type, label: ISSUE_TYPE_META[type].label }))
            ]}
            onChange={(value) => setTypeFilter(value)}
            ariaLabel="按类型筛选"
          />
          {/* 项目条件与关键词都以标签内嵌在搜索框内，条件之间取交集；删除标签即取消该条件 */}
          <SearchChips
            tokens={searchTokens}
            value={search}
            onChange={setSearch}
            onCommit={addKeyword}
            placeholder={
              projectFilter || keywords.length
                ? '继续搜索，回车生成标签'
                : '搜索 Issue、项目或负责人'
            }
            ariaLabel="搜索 Issue"
          />
        </div>
      </div>

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在加载 Issue 列表…" />
        </div>
      ) : error ? (
        <ErrorBlock message={error} onRetry={reload} />
      ) : filtered.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={ShieldCheck}
            title={hasFilter ? '没有找到匹配的 Issue' : '当前筛选下暂无 Issue'}
            description={
              hasFilter
                ? '尝试更换关键词、类型或项目，查看其他问题。'
                : '登记风险、缺陷或阻塞，让团队第一时间看到并处理。'
            }
            action={
              hasFilter ? (
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setSearch('');
                    setTypeFilter('all');
                    applyChips([], null);
                  }}
                >
                  清空筛选
                </button>
              ) : can('issue:create') ? (
                <button className="btn btn-primary btn-sm" onClick={() => setModalOpen(true)}>
                  <Plus size={14} /> 登记 Issue
                </button>
              ) : null
            }
          />
        </div>
      ) : (
        <div className="panel overflow-hidden">
          <div className={`${issueGrid} border-b border-[var(--line)] bg-[var(--surface-soft)] px-[22px] py-[11px] text-[9.5px] font-semibold tracking-[0.05em] text-[color:var(--ink-400)] max-[1181px]:[&>*:nth-child(2)]:hidden max-[981px]:[&>*:nth-child(4)]:hidden max-[761px]:hidden`}>
            <span>Issue</span>
            <span>关联项目</span>
            <span>负责人</span>
            <span>目标日期</span>
            <span>状态</span>
            <span />
          </div>
          <div>
            {paging.items.map((issue) => {
              const active = issue.status === 'open' || issue.status === 'in_progress';
              return (
                <div
                  key={issue.id}
                  className={`group ${issueGrid} cursor-pointer border-b border-[var(--line)] px-[22px] py-[17px] outline-none shadow-[inset_2px_0_0_var(--row-bar),inset_0_0_0_1px_transparent] transition-[background,box-shadow] duration-[0.16s] last:border-b-0 hover:bg-[var(--hover-surface)] hover:shadow-[inset_4px_0_0_var(--row-bar),inset_0_0_0_1px_var(--hover-line)] focus-visible:bg-[var(--hover-surface)] focus-visible:shadow-[inset_4px_0_0_var(--row-bar),inset_0_0_0_1px_var(--hover-line)] row-bar-${ISSUE_STATUS_META[issue.status].tone} ${
                    issue.isOverdue ? '[--row-bar:var(--danger-500)]!' : ''
                  } max-[1181px]:[&>*:nth-child(2)]:hidden max-[981px]:[&>*:nth-child(4)]:hidden max-[761px]:grid-cols-[minmax(0,1fr)_auto_14px] max-[761px]:gap-[10px] max-[761px]:px-4 max-[761px]:py-[15px] max-[761px]:[&>*:nth-child(3)]:hidden max-[461px]:grid-cols-[minmax(0,1fr)_14px] max-[461px]:[&>*:nth-child(5)]:col-start-1 max-[461px]:[&>*:nth-child(5)]:flex-row max-[461px]:[&>*:nth-child(5)]:items-center max-[461px]:[&>*:nth-child(5)]:pt-0 max-[461px]:[&>*:nth-child(6)]:col-start-2 max-[461px]:[&>*:nth-child(6)]:row-start-1`}
                  onClick={() => navigate(`/issues/${issue.id}`)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') navigate(`/issues/${issue.id}`);
                  }}
                  role="link"
                  tabIndex={0}
                >
                  <div className="min-w-0">
                    <div className="mb-[6px] flex flex-wrap items-center gap-[6px] max-[461px]:[&_.tag]:hidden">
                      <span className="requirement-code">{issue.code}</span>
                      <IssueTypeBadge type={issue.type} />
                      <PriorityBadge priority={issue.severity} />
                      {issue.isOverdue && <span className={overdueTagClass}>已逾期</span>}
                    </div>
                    <h3 className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-semibold tracking-[-0.005em] text-[color:var(--ink-900)]">{issue.title}</h3>
                    <p className="mt-1 line-clamp-1 text-[10.5px] leading-[1.55] text-[color:var(--ink-400)]">{issue.description}</p>
                  </div>
                  <div className="flex min-w-0 flex-col gap-[2px]">
                    {issue.projectId ? (
                      <>
                        <span className="inline-flex items-center gap-1 overflow-hidden text-ellipsis whitespace-nowrap text-[10.5px] font-medium text-[color:var(--ink-700)] [&_svg]:flex-none [&_svg]:text-[color:var(--ink-400)]">
                          <FolderKanban size={12} />
                          {issue.projectName}
                        </span>
                        <em className="text-[9px] not-italic tracking-[0.03em] text-[color:var(--ink-400)] [font-family:var(--font-display)]">{issue.projectCode}</em>
                      </>
                    ) : (
                      <span className="text-[10px] text-[color:var(--ink-300)]">未关联项目</span>
                    )}
                  </div>
                  <div className="flex min-w-0 items-center gap-[7px]">
                    <Avatar name={issue.owner} size={27} />
                    <div className="flex min-w-0 flex-col gap-px">
                      <strong className="text-[10.5px] font-medium text-[color:var(--ink-700)]">{issue.owner}</strong>
                    </div>
                  </div>
                  <div
                    className={`flex flex-col gap-px text-[10px] text-[color:var(--ink-600)] ${
                      issue.isOverdue ? 'text-[color:var(--danger-600)] [&_em]:text-[color:var(--danger-600)]' : ''
                    }`}
                  >
                    <span>{issue.dueDate ? formatDate(issue.dueDate) : '未设置'}</span>
                    <em className="text-[9px] not-italic text-[color:var(--ink-400)]">{dueLabel(issue)}</em>
                  </div>
                  <div className="flex flex-col items-start gap-1 max-[761px]:self-start max-[761px]:pt-[2px]">
                    <IssueStatusBadge status={issue.status} />
                    {!active && issue.resolution && (
                      <span className="text-[8.5px] text-[color:var(--ink-400)]">已记录结论</span>
                    )}
                  </div>
                  <ChevronRight
                    size={16}
                    className="text-[color:var(--ink-300)] transition-all duration-150 group-hover:translate-x-[2px] group-hover:text-[color:var(--accent-600)]"
                  />
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-4 bg-[var(--surface-soft)] px-[22px] py-3 text-[9.5px] text-[color:var(--ink-400)] max-[761px]:flex-col max-[761px]:items-start max-[761px]:gap-1 max-[761px]:px-4 max-[761px]:py-[11px]">
            <span>问题被看见，才有被解决的可能</span>
            <Pager state={paging} unit="条 Issue" sizes={[6, 12, 24]} flush />
          </div>
        </div>
      )}

      <IssueFormModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSaved={(issue) => navigate(`/issues/${issue.id}`)}
      />
    </div>
  );
}
