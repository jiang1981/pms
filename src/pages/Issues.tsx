import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Flame,
  FolderKanban,
  Plus,
  Search,
  ShieldCheck,
  TimerOff,
  X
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
import { Select } from '../components/Select';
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
import './issues.css';

type FilterTab = 'all' | IssueStatus;
type TypeFilter = 'all' | IssueType;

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
  const searchRef = useRef<HTMLInputElement>(null);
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
  const composingRef = useRef(false);

  /** chip 与 URL 同源：新增/删除都直接改写查询参数，刷新与前进后退可还原 */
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
    setSearchParams(next, { replace: true });
  };
  const removeKeyword = (word: string) => applyChips(keywords.filter((item) => item !== word));
  const clearProjectFilter = () => applyChips(keywords, null);
  const addKeyword = () => {
    const word = search.trim();
    if (!word) return;
    if (!keywords.includes(word)) applyChips([...keywords, word]);
    setSearch('');
  };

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
    <div className="page issues-page">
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

      <div className="issue-toolbar panel">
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
        <div className="issue-toolbar-right">
          <Select
            className="issue-type-filter"
            value={typeFilter}
            options={[
              { value: 'all', label: '全部类型' },
              ...ISSUE_TYPES.map((type) => ({ value: type, label: ISSUE_TYPE_META[type].label }))
            ]}
            onChange={(value) => setTypeFilter(value)}
            ariaLabel="按类型筛选"
          />
          {/* 项目条件与关键词都以 chip 内嵌在搜索框内，条件之间取交集；删除 chip 即取消该条件 */}
          <div
            className={`input-icon-wrap issue-search ${
              projectFilter || keywords.length ? 'has-chips' : ''
            }`}
            onClick={(event) => {
              if ((event.target as HTMLElement).closest('button')) return;
              searchRef.current?.focus();
            }}
          >
            <Search size={15} />
            {projectFilter ? (
              <span className="issue-search-token is-project">
                <FolderKanban size={11} aria-hidden="true" />
                <span className="issue-search-token-label">项目：{projectFilterName}</span>
                <button type="button" onClick={clearProjectFilter} aria-label="清除项目筛选" title="清除项目筛选">
                  <X size={11} strokeWidth={2.4} />
                </button>
              </span>
            ) : null}
            {keywords.map((word) => (
              <span className="issue-search-token is-keyword" key={word}>
                <span className="issue-search-token-label">{word}</span>
                <button
                  type="button"
                  onClick={() => removeKeyword(word)}
                  aria-label={`移除关键词 ${word}`}
                  title={`移除关键词 ${word}`}
                >
                  <X size={11} strokeWidth={2.4} />
                </button>
              </span>
            ))}
            <input
              ref={searchRef}
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              onKeyDown={(event) => {
                // 输入法组合中（中文候选未上屏）不提交 chip
                if (event.nativeEvent.isComposing || composingRef.current) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  if (search.trim()) {
                    event.preventDefault();
                    addKeyword();
                  } else if (event.key === ' ') {
                    event.preventDefault();
                  }
                  return;
                }
                // 输入框为空时退格：先删最后一个关键词 chip，再删项目 chip
                if (event.key === 'Backspace' && !search) {
                  if (keywords.length) {
                    event.preventDefault();
                    removeKeyword(keywords[keywords.length - 1]);
                  } else if (projectFilter) {
                    event.preventDefault();
                    clearProjectFilter();
                  }
                }
              }}
              placeholder={
                projectFilter || keywords.length
                  ? '继续搜索，回车生成标签'
                  : '搜索 Issue、项目或负责人'
              }
              aria-label="搜索 Issue"
            />
          </div>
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
        <div className="panel issue-table-panel">
          <div className="issue-table-head">
            <span>Issue</span>
            <span>关联项目</span>
            <span>负责人</span>
            <span>目标日期</span>
            <span>状态</span>
            <span />
          </div>
          <div className="issue-list">
            {paging.items.map((issue) => {
              const active = issue.status === 'open' || issue.status === 'in_progress';
              return (
                <div
                  key={issue.id}
                  className={`issue-row row-bar-${ISSUE_STATUS_META[issue.status].tone} ${
                    issue.isOverdue ? 'is-overdue' : ''
                  }`}
                  onClick={() => navigate(`/issues/${issue.id}`)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') navigate(`/issues/${issue.id}`);
                  }}
                  role="link"
                  tabIndex={0}
                >
                  <div className="issue-main-cell">
                    <div className="issue-tags">
                      <span className="requirement-code">{issue.code}</span>
                      <IssueTypeBadge type={issue.type} />
                      <PriorityBadge priority={issue.severity} />
                      {issue.isOverdue && <span className="issue-overdue-tag">已逾期</span>}
                    </div>
                    <h3>{issue.title}</h3>
                    <p>{issue.description}</p>
                  </div>
                  <div className="issue-project-cell">
                    {issue.projectId ? (
                      <>
                        <span className="issue-project-name">
                          <FolderKanban size={12} />
                          {issue.projectName}
                        </span>
                        <em>{issue.projectCode}</em>
                      </>
                    ) : (
                      <span className="issue-project-empty">未关联项目</span>
                    )}
                  </div>
                  <div className="issue-owner-cell">
                    <Avatar name={issue.owner} size={27} />
                    <div>
                      <strong>{issue.owner}</strong>
                    </div>
                  </div>
                  <div className={`issue-due-cell ${issue.isOverdue ? 'is-overdue' : ''}`}>
                    <span>{issue.dueDate ? formatDate(issue.dueDate) : '未设置'}</span>
                    <em>{dueLabel(issue)}</em>
                  </div>
                  <div className="issue-status-cell">
                    <IssueStatusBadge status={issue.status} />
                    {!active && issue.resolution && (
                      <span className="issue-closed-note">已记录结论</span>
                    )}
                  </div>
                  <ChevronRight size={16} className="issue-chevron" />
                </div>
              );
            })}
          </div>
          <div className="issue-table-footer">
            <span>问题被看见，才有被解决的可能</span>
            <Pager state={paging} unit="条 Issue" sizes={[6, 12, 24]} />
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
