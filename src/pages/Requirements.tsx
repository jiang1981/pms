import { useEffect, useMemo, useState } from 'react';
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
import { useToast } from '../components/Toast';
import './requirements.css';

type FilterTab = 'all' | RequirementStatus;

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
    navigate(`/projects/new?requirementIds=${selectedList.map((r) => r.id).join(',')}`);
  };

  return (
    <div className="page requirements-page">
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

      <div className="requirements-toolbar panel">
        <div className="segmented">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              className={activeTab === tab.key ? 'active' : ''}
              onClick={() => changeTab(tab.key)}
            >
              {tab.label}
              <span className="count">{(counts as Record<string, number> | undefined)?.[tab.key] ?? 0}</span>
            </button>
          ))}
        </div>
        {/* 关键词以标签内嵌在搜索框内，条件之间取交集；状态分类保留在原位 */}
        <SearchChips
          className="req-search"
          tokens={searchTokens}
          value={search}
          onChange={changeSearch}
          onCommit={addKeyword}
          placeholder={keywords.length ? '继续搜索，回车生成标签' : '搜索需求、编号或提出人'}
          ariaLabel="搜索需求"
        />
      </div>

      {mergeable.length > 1 ? (
        <p className="req-merge-hint">
          <GitMerge size={13} />
          同一批「待立项」需求可以勾选后合并立项，合并结果由第一个发起转化的账号确定；只有在某条需求的审批链上给出过结论的人才能勾选它。
        </p>
      ) : null}

      {selected.length > 0 && (
        <div className="req-merge-bar panel">
          <div className="req-merge-summary">
            <strong>
              <GitMerge size={14} />
              已选 {selected.length} 条需求
            </strong>
            <span className="req-merge-chips">
              {selectedList.map((requirement, index) => (
                <button
                  key={requirement.id}
                  className="req-merge-chip"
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
          <div className="req-merge-actions">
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
        <div className="panel requirement-table-panel">
          <div className="requirement-table-head">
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
                className={`requirement-row row-bar-${
                  REQUIREMENT_STATUS_META[requirement.displayStatus ?? requirement.status].tone
                } ${selected.includes(requirement.id) ? 'is-selected' : ''}`}
                onClick={() => navigate(`/requirements/${requirement.id}`)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') navigate(`/requirements/${requirement.id}`);
                }}
                role="link"
                tabIndex={0}
              >
                <div className="requirement-main-cell">
                  {requirement.canConvert && (
                    <label className="req-merge-check" onClick={(event) => event.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selected.includes(requirement.id)}
                        onChange={() => toggleSelect(requirement.id)}
                        aria-label={`选择 ${requirement.code} 合并立项`}
                      />
                      <span>合并立项</span>
                    </label>
                  )}
                  <div className="requirement-tags">
                    <span className="requirement-code">{requirement.code}</span>
                    <PriorityBadge priority={requirement.priority} />
                    <span className="tag">{requirement.category}</span>
                    {requirement.status === 'approved' && (
                      <span className="req-ready-tag">
                        <FolderKanban size={10} /> 可立项
                      </span>
                    )}
                    {requirement.expectedDate && (
                      <span className="req-expected-tag">
                        <Clock3 size={10} /> 期望 {formatDate(requirement.expectedDate)}
                      </span>
                    )}
                    {(requirement.docStored || requirement.docUrl) && (
                      <span className="req-doc-tag">
                        <FileText size={10} /> 需求文档
                      </span>
                    )}
                  </div>
                  <h3>{requirement.title}</h3>
                  <p>{requirement.description}</p>
                </div>
                <div className="requirement-proposer">
                  <Avatar name={requirement.proposer} size={27} />
                  <div>
                    <strong>{requirement.proposer}</strong>
                    <span>{requirement.source}</span>
                  </div>
                </div>
                <div>
                  <RequirementStatusBadge status={requirement.displayStatus ?? requirement.status} />
                </div>
                <div className="requirement-date">
                  <span>{formatDate(requirement.createdAt.slice(0, 10))}</span>
                  <em>{timeAgo(requirement.createdAt)}</em>
                </div>
                <ChevronRight size={16} className="requirement-chevron" />
              </div>
            ))}
          </div>
          <div className="requirement-table-footer">
            <span>先评审，再立项，确保每一份投入都有依据</span>
            <Pager state={paging} unit="项需求" sizes={[6, 12, 24]} />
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
