import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileText,
  FolderKanban,
  GitMerge,
  Inbox,
  Plus,
  X
} from 'lucide-react';
import { api } from '../lib/api';
import type { RequirementInput } from '../lib/api';
import type { RequirementFormSubmitInput } from '../components/RequirementForm';
import RequirementFlowModal from '../components/RequirementFlowModal';
import type { RequirementFlowMode } from '../components/RequirementFlowModal';
import type { RequirementFlowBrief } from '../components/RequirementFlowConfig';
import type { Requirement, RequirementFlowStep, RequirementStatus } from '../lib/types';
import { formatDate, timeAgo } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { usePagination } from '../lib/usePagination';
import { MEMBERS, REQUIREMENT_STATUS_META } from '../lib/constants';
import { useSession } from '../lib/session';
import RequirementForm from '../components/RequirementForm';
import { Pager } from '../components/Pager';
import SearchChips, { type SearchToken } from '../components/SearchChips';
import {
  Avatar,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  PriorityBadge,
  RequirementStatusBadge
} from '../components/ui';
import { Checkbox } from '../components/ui/checkbox';
import { useToast } from '../components/Toast';

type FilterTab = 'all' | RequirementStatus;

/* 需求列表列宽：1180 以下收窄，1120 隐藏提交时间，700 收成「需求 / 状态 / 箭头」，460 再压成两列 */
const TABLE_HEAD =
  'box-border grid grid-cols-[minmax(0,1fr)_145px_110px_105px_16px] items-center gap-5 border-x-0 border-t-0 border-b border-solid border-[var(--line)] bg-[var(--surface-soft)] px-[22px] py-[11px] text-[length:var(--text-meta)] font-semibold tracking-[0.05em] text-[var(--ink-400)] max-[1121px]:grid-cols-[minmax(0,1fr)_125px_100px_16px] max-[1121px]:[&>span:nth-child(4)]:hidden max-[701px]:hidden';

/* 未引入 preflight：border-solid 未声明宽度会落到 UA 的 3px，
   故只在底部保留 1px 分隔线，其余三边显式归零；悬停只改底色，焦点态用内描边 */
const TABLE_ROW =
  'group relative grid cursor-pointer grid-cols-[minmax(0,1fr)_145px_110px_105px_16px] items-center gap-5 border-x-0 border-t-0 border-b border-solid border-[var(--line)] px-[22px] py-[17px] outline-none transition-[background,box-shadow] duration-[0.16s] [--row-bar:transparent] [box-shadow:inset_2px_0_0_var(--row-bar),inset_0_0_0_1px_transparent] hover:bg-[var(--hover-surface)] focus-visible:bg-[var(--hover-surface)] focus-visible:[box-shadow:inset_2px_0_0_var(--row-bar),inset_0_0_0_1px_var(--hover-line)] last:border-b-0 max-[1121px]:grid-cols-[minmax(0,1fr)_125px_100px_16px] max-[701px]:grid-cols-[minmax(0,1fr)_auto_14px] max-[701px]:gap-2.5 max-[701px]:px-4 max-[461px]:grid-cols-[minmax(0,1fr)_14px]';

/* 选中态：背景与内描边压过 hover 规则，状态竖条颜色仍由 row-bar-* 决定 */
const TABLE_ROW_SELECTED =
  'bg-[var(--accent-100)]! [box-shadow:inset_2px_0_0_var(--row-bar),inset_0_0_0_1px_var(--accent-200)]!';

const FLAG_TAG =
  'inline-flex h-[22px] items-center gap-[3px] rounded-[4px] px-1.5 text-[length:var(--text-meta)] font-medium';

const tabs: { key: FilterTab; label: string }[] = [
  { key: 'all', label: '全部需求' },
  { key: 'draft', label: '草稿' },
  { key: 'reviewing', label: '评审中' },
  { key: 'approved', label: '待立项' },
  { key: 'converted', label: '已转项目' },
  { key: 'completed', label: '已完成' },
  { key: 'rejected', label: '已驳回' },
  { key: 'withdrawn', label: '已撤回' }
];

export default function Requirements() {
  const { data, loading, error, reload } = useApi(() => api.getRequirements(), []);
  const { toast } = useToast();
  const { actor: sessionActor } = useSession();
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const tabsRef = useRef<HTMLDivElement>(null);

  /* 窄屏状态标签横向滚动：切换后把选中项滚入视野 */
  useEffect(() => {
    const box = tabsRef.current;
    const active = box?.querySelector<HTMLElement>('button.active');
    if (!box || !active) return;
    const boxRect = box.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const pad = 8;
    if (activeRect.left < boxRect.left) {
      box.scrollBy({ left: activeRect.left - boxRect.left - pad, behavior: 'smooth' });
    } else if (activeRect.right > boxRect.right) {
      box.scrollBy({ left: activeRect.right - boxRect.right + pad, behavior: 'smooth' });
    }
  }, [activeTab]);
  const [search, setSearch] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  /** 关键词标签与 URL 同源：多个词用 | 分隔，命中条件为「与」，刷新/复制链接可还原 */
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
  const removeKeyword = (word: string) => {
    // 勾选合并立项期间冻结筛选，与状态分类的 changeTab 规则一致
    if (selected.length) return;
    applyKeywords(keywords.filter((item) => item !== word));
  };
  const addKeyword = () => {
    const word = search.trim();
    if (!word) return;
    if (!keywords.includes(word) && !selected.length) applyKeywords([...keywords, word]);
    setSearch('');
  };
  const clearSearch = () => {
    if (selected.length) return;
    setSearch('');
    applyKeywords([]);
  };
  const searchTokens: SearchToken[] = keywords.map((word) => ({
    key: `keyword:${word}`,
    label: word,
    removeLabel: `移除关键词 ${word}`,
    onRemove: () => removeKeyword(word)
  }));
  const [formOpen, setFormOpen] = useState(false);
  const [flowOpen, setFlowOpen] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [steps, setSteps] = useState<RequirementFlowStep[]>([]);
  const [pendingContent, setPendingContent] = useState<(Partial<RequirementInput> & { clearDoc?: boolean }) | null>(null);
  const navigate = useNavigate();

  // 打开评审链路弹窗时拉一次评审链配置
  useEffect(() => {
    if (!flowOpen) return;
    api.getRequirementReviewConfig()
      .then((res) => setSteps(res.steps))
      .catch((e) => toast(e.message, 'error'));
  }, [flowOpen, toast]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const terms = keywords.map((word) => word.toLowerCase());
    return data.requirements.filter((requirement) => {
      const statusMatches = activeTab === 'all' || (requirement.displayStatus ?? requirement.status) === activeTab;
      if (!statusMatches) return false;
      if (!terms.length) return true;
      const haystack = [
        requirement.title,
        requirement.code,
        requirement.description,
        requirement.proposer,
        requirement.source
      ]
        .join(' ')
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [data, activeTab, keywords]);

  const paging = usePagination(filtered, 6, `${activeTab}|${keywords.join('|')}`);

  // 立项入口由服务端判定：这条需求审批流里提交过结论、且账号有创建项目权限
  const mergeable = (data?.requirements || []).filter(
    (requirement) => requirement.status === 'approved' && requirement.canConvert
  );
  // 顺序按需求池排序，第一条作为项目的主需求
  const selectedList = (data?.requirements || []).filter((r) => selected.includes(r.id) && r.status === 'approved');

  const toggleSelect = (id: number) =>
    setSelected((current) => (current.includes(id) ? current.filter((v) => v !== id) : [...current, id]));

  const changeTab = (tab: FilterTab) => {
    if (selected.length) return;
    setActiveTab(tab);
  };

  const changeSearch = (value: string) => {
    if (selected.length) return;
    setSearch(value);
  };

  const counts = data?.counts;

  // 第一步：表单校验通过后存 content，打开链路选择
  const handleSubmit = async ({ content }: RequirementFormSubmitInput) => {
    setPendingContent(content);
    setFormOpen(false);
    setFlowOpen(true);
  };

  const handleSaveDraft = async (content: Parameters<typeof api.saveRequirementDraft>[0]) => {
    await api.saveRequirementDraft(content);
  };

  // 第二步：链路确认后调 API
  const handleFlowConfirm = async (flow: import('../lib/api').RequirementFlowStartInput) => {
    if (!pendingContent) return;
    const result = await api.submitRequirementDraft({
      ...(pendingContent as RequirementInput),
      ...flow
    });
    setSelected([]);
    reload();
    setFlowOpen(false);
    setPendingContent(null);
    navigate(`/requirements/${result.requirement.id}`);
  };

  const formBrief: RequirementFlowBrief | null = pendingContent ? {
    code: undefined,
    title: pendingContent.title,
    description: pendingContent.description || '',
    category: pendingContent.category || '',
    priority: pendingContent.priority || '',
    expectedDate: pendingContent.expectedDate,
    proposer: sessionActor?.name ?? ''
  } : null;
  const startMerge = () => {
    if (selected.length < 2) return;
    navigate(`/projects?new=1&requirementIds=${selectedList.map((r) => r.id).join(',')}`);
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="需求中心"
        title="需求管理"
        description="收拢来自客户与团队的真实诉求，通过评审让值得做的需求进入交付。"
        actions={
          <button className="btn btn-primary" onClick={() => setFormOpen(true)}>
            <Plus size={16} />
            录入需求
          </button>
        }
      />

      <div className="metric-row">
        <button
          className={`metric ${activeTab === 'all' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('all')}
        >
          <span className="metric-icon icon-neutral">
            <FileText size={16} />
          </span>
          <div>
            <span>全部需求</span>
            <strong>{counts?.all ?? 0}</strong>
          </div>
        </button>
        <button
          className={`metric ${activeTab === 'reviewing' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('reviewing')}
        >
          <span className="metric-icon icon-warning">
            <Clock3 size={16} />
          </span>
          <div>
            <span>评审中</span>
            <strong>{counts?.reviewing ?? 0}</strong>
          </div>
          <em>需要处理</em>
        </button>
        <button
          className={`metric ${activeTab === 'approved' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('approved')}
        >
          <span className="metric-icon icon-success">
            <CheckCircle2 size={16} />
          </span>
          <div>
            <span>待立项</span>
            <strong>{counts?.approved ?? 0}</strong>
          </div>
        </button>
        <button
          className={`metric ${activeTab === 'converted' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('converted')}
        >
          <span className="metric-icon icon-info">
            <FolderKanban size={16} />
          </span>
          <div>
            <span>已转项目</span>
            <strong>{counts?.converted ?? 0}</strong>
          </div>
        </button>
      </div>

      <div className="panel mb-4 flex items-center justify-between gap-[18px] rounded-[12px]! px-[13px] py-2.5 shadow-[var(--shadow-sm)]! max-[1181px]:flex-col max-[1181px]:items-stretch max-[1181px]:p-2.5">
        <div
          ref={tabsRef}
          className="segmented segmented-strip min-w-0 flex-wrap max-[1181px]:w-full"
        >
          {tabs.map((tab) => (
            <button
              key={tab.key}
              className={`px-2.5! ${
                activeTab === tab.key ? 'active' : ''
              }`}
              onClick={() => changeTab(tab.key)}
            >
              {tab.label}
              <span className="count">{(counts as Record<string, number> | undefined)?.[tab.key] ?? 0}</span>
            </button>
          ))}
        </div>
        {/* 关键词以标签内嵌在搜索框内，条件之间取交集；状态分类保留在原位 */}
        <SearchChips
          tokens={searchTokens}
          value={search}
          onChange={changeSearch}
          onCommit={addKeyword}
          placeholder={keywords.length ? '继续搜索，回车生成标签' : '搜索需求、编号或提出人'}
          ariaLabel="搜索需求"
        />
      </div>

      {mergeable.length > 1 ? (
        <p className="-mt-1 mb-3 flex items-center gap-1.5 text-[length:var(--text-meta)] text-[var(--ink-500)] [&>svg]:flex-none [&>svg]:text-[var(--accent-600)]">
          <GitMerge size={13} />
          同一批「待立项」需求可以勾选后合并立项，合并结果由第一个发起转化的账号确定；只有在某条需求的审批链上给出过结论的人才能勾选它。
        </p>
      ) : null}

      {selected.length > 0 && (
        <div className="panel mb-3.5 flex items-center justify-between gap-4 rounded-[12px]! border-[var(--accent-200)]! bg-[var(--accent-50)]! px-3.5 py-[11px] shadow-[var(--shadow-sm)]!">
          <div className="flex min-w-0 items-center gap-3">
            <strong className="inline-flex flex-none items-center gap-[5px] text-[11.5px] font-semibold text-[var(--accent-800)]">
              <GitMerge size={14} />
              已选 {selected.length} 条需求
            </strong>
            <span className="flex min-w-0 flex-wrap gap-1.5">
              {selectedList.map((requirement, index) => (
                <button
                  key={requirement.id}
                  className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[5px] border border-solid border-[var(--accent-200)] bg-[var(--surface)] px-[7px] py-0 text-[length:var(--text-meta)] font-semibold text-[var(--accent-800)] hover:border-[var(--danger-500)] hover:text-[var(--danger-600)]"
                  onClick={() => toggleSelect(requirement.id)}
                  title="取消选择"
                >
                  {index === 0 ? '主需求 · ' : ''}
                  {requirement.code}
                  <X size={11} />
                </button>
              ))}
            </span>
          </div>
          <div className="flex flex-none items-center gap-2">
            <button className="btn btn-ghost btn-sm" onClick={() => setSelected([])}>
              清空选择
            </button>
            <button
              className="btn btn-primary btn-sm"
              disabled={selected.length < 2}
              onClick={startMerge}
              title={selected.length < 2 ? '至少勾选两条待立项需求才能合并立项' : ''}
            >
              合并立项 <ArrowRight size={14} />
            </button>
          </div>
        </div>
      )}

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在加载需求池…" />
        </div>
      ) : error ? (
        <ErrorBlock message={error} onRetry={reload} />
      ) : filtered.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={Inbox}
            title={keywords.length ? '没有找到匹配的需求' : '当前筛选下暂无需求'}
            description={
              keywords.length
                ? '尝试更换关键词，或切换其他状态查看。'
                : '录入一条新需求，让它进入团队的评审流程。'
            }
            action={
              keywords.length ? (
                <button className="btn btn-secondary btn-sm" onClick={clearSearch}>
                  清空搜索
                </button>
              ) : (
                <button className="btn btn-primary btn-sm" onClick={() => setFormOpen(true)}>
                  <Plus size={14} /> 录入需求
                </button>
              )
            }
          />
        </div>
      ) : (
        <div className="panel overflow-hidden">
          <div className={TABLE_HEAD}>
            <span>需求</span>
            <span>提出人 / 来源</span>
            <span>状态</span>
            <span>提交时间</span>
            <span />
          </div>
          <div className="requirement-list">
            {paging.items.map((requirement) => (
              <div
                key={requirement.id}
                className={`${TABLE_ROW} row-bar-${
                  REQUIREMENT_STATUS_META[requirement.displayStatus ?? requirement.status].tone
                } ${selected.includes(requirement.id) ? TABLE_ROW_SELECTED : ''}`}
                onClick={() => navigate(`/requirements/${requirement.id}`)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') navigate(`/requirements/${requirement.id}`);
                }}
                role="link"
                tabIndex={0}
              >
                <div className="min-w-0">
                  {requirement.canConvert && (
                    <label className="mb-1.5 inline-flex cursor-pointer items-center gap-[5px] text-[length:var(--text-meta)] font-semibold text-[var(--ink-500)]" onClick={(event) => event.stopPropagation()}>
                      <Checkbox
                        className="m-0"
                        checked={selected.includes(requirement.id)}
                        onCheckedChange={() => toggleSelect(requirement.id)}
                        aria-label={`选择 ${requirement.code} 合并立项`}
                      />
                      <span>合并立项</span>
                    </label>
                  )}
                  <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                    <span className="requirement-code">{requirement.code}</span>
                    <PriorityBadge priority={requirement.priority} />
                    <span className="tag max-[461px]:hidden!">{requirement.category}</span>
                    {requirement.status === 'approved' && (
                      <span className={`${FLAG_TAG} bg-[var(--accent-50)] text-[var(--accent-700)]`}>
                        <FolderKanban size={10} /> 可立项
                      </span>
                    )}
                    {requirement.expectedDate && (
                      <span
                        className={`${FLAG_TAG} border border-solid border-[var(--accent-200)] bg-[var(--accent-50)] text-[var(--accent-800)]`}
                      >
                        <Clock3 size={10} /> 期望 {formatDate(requirement.expectedDate)}
                      </span>
                    )}
                    {(requirement.docStored || requirement.docUrl) && (
                      <span
                        className={`${FLAG_TAG} border border-solid border-[var(--line)] bg-[var(--surface-soft)] text-[var(--ink-600)]`}
                      >
                        <FileText size={10} /> 需求文档
                      </span>
                    )}
                  </div>
                  <h3 className="truncate text-[13px] font-semibold tracking-[-0.005em] text-[var(--ink-900)]">
                    {requirement.title}
                  </h3>
                  <p className="mt-1 line-clamp-1 text-[length:var(--text-meta)] leading-[1.55] text-[var(--ink-400)]">
                    {requirement.description}
                  </p>
                </div>
                <div className="flex min-w-0 items-center gap-[7px] max-[701px]:hidden">
                  <Avatar name={requirement.proposer} size={27} />
                  <div className="flex min-w-0 flex-col gap-px">
                    <strong className="text-[length:var(--text-meta)] font-medium text-[var(--ink-700)]">{requirement.proposer}</strong>
                    <span className="text-[length:var(--text-meta)] text-[var(--ink-400)]">{requirement.source}</span>
                  </div>
                </div>
                <div className="max-[701px]:self-start max-[701px]:pt-0.5 max-[461px]:col-start-1 max-[461px]:pt-0">
                  <RequirementStatusBadge status={requirement.displayStatus ?? requirement.status} />
                </div>
                <div className="flex flex-col gap-px text-[length:var(--text-meta)] text-[var(--ink-600)] max-[1121px]:hidden">
                  <span>{formatDate(requirement.createdAt.slice(0, 10))}</span>
                  <em className="text-[length:var(--text-meta)] not-italic text-[var(--ink-400)]">{timeAgo(requirement.createdAt)}</em>
                </div>
                <ChevronRight
                  size={16}
                  className="text-[var(--ink-300)] transition-[transform,color] duration-[0.16s] group-hover:translate-x-0.5 group-hover:text-[var(--accent-600)] max-[461px]:col-start-2 max-[461px]:row-start-1"
                />
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between gap-4 border-x-0 border-b-0 border-t border-solid border-[var(--line)] bg-[var(--surface-soft)] px-[22px] py-3 text-[length:var(--text-meta)] text-[var(--ink-400)] max-[761px]:flex-wrap max-[701px]:flex-col max-[701px]:items-start max-[701px]:gap-1 max-[701px]:px-4 max-[701px]:py-[11px]">
            <span>先评审，再立项，确保每一份投入都有依据</span>
            <Pager state={paging} unit="项需求" sizes={[6, 12, 24]} flush />
          </div>
        </div>
      )}

      <RequirementForm
        open={formOpen}
        onClose={() => setFormOpen(false)}
        mode="create"
        onSubmit={handleSubmit}
        onSaveDraft={handleSaveDraft}
      />

      <RequirementFlowModal
        open={flowOpen}
        onClose={() => { setFlowOpen(false); setPendingContent(null); }}
        mode={'create' as RequirementFlowMode}
        steps={steps}
        notifierOptions={MEMBERS}
        brief={formBrief}
        allowSkip
        resetKey={flowOpen ? 'requirements' : 'closed'}
        onConfirm={handleFlowConfirm}
      />
    </div>
  );
}
