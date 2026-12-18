import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ChevronRight,
  Clock3,
  Cpu,
  FolderKanban,
  GitBranch,
  MapPin,
  Plus,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react';
import { api } from '../lib/api';
import { SOFTWARE_CATEGORIES, SOFTWARE_STATUS_META } from '../lib/constants';
import type { ControlSoftware, SoftwareStatus } from '../lib/types';
import { formatDate } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { usePagination } from '../lib/usePagination';
import SoftwareFormModal from '../components/SoftwareFormModal';
import { Pager } from '../components/Pager';
import SearchChips, { type SearchToken } from '../components/SearchChips';
import { Select } from '../components/ui/select';
import {
  Avatar,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  SoftwareStatusBadge
} from '../components/ui';

type FilterTab = 'all' | SoftwareStatus;

const tabs: { key: FilterTab; label: string }[] = [
  { key: 'all', label: '全部软件' },
  { key: 'pending', label: '待生效' },
  { key: 'trial', label: '试运行' },
  { key: 'published', label: '已生效' },
  { key: 'retired', label: '已停用' }
];

function licenseLabel(software: ControlSoftware) {
  if (!software.licenseExpiry) return '长期有效';
  const retired = software.status === 'retired';
  if (software.licenseDaysLeft !== null && software.licenseDaysLeft < 0) {
    return retired
      ? `到期于 ${formatDate(software.licenseExpiry)}`
      : `已过期 ${Math.abs(software.licenseDaysLeft)} 天`;
  }
  if (!retired && software.licenseDaysLeft !== null && software.licenseDaysLeft <= 45) {
    return `${software.licenseDaysLeft} 天后到期`;
  }
  return `至 ${formatDate(software.licenseExpiry)}`;
}

function licenseTone(software: ControlSoftware) {
  if (software.status === 'retired') return 'neutral';
  if (software.licenseExpired) return 'danger';
  if (software.licenseExpiring) return 'warning';
  return 'neutral';
}

export default function Software() {
  const [searchParams, setSearchParams] = useSearchParams();
  /** 项目详情「上位机版本」卡直达：?project=<id> 只看该项目交付过的软件 */
  const projectId = Number(searchParams.get('project')) || null;
  const projectName = searchParams.get('projectName') || '';
  const { data, loading, error, reload } = useApi(
    () => api.getSoftware(projectId ? { project: projectId } : {}),
    [projectId]
  );
  /** 直接粘贴 ?project=<id> 且未带名称时按 id 回查，避免提示条只剩编号 */
  const { data: projectLookup } = useApi(
    () => (projectId ? api.getProject(projectId) : Promise.resolve(null)),
    [projectId]
  );
  const scopeName = projectName || projectLookup?.project.name || '';
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const navigate = useNavigate();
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
  const removeKeyword = (word: string) => applyKeywords(keywords.filter((item) => item !== word));
  const addKeyword = () => {
    const word = search.trim();
    if (!word) return;
    if (!keywords.includes(word)) applyKeywords([...keywords, word]);
    setSearch('');
  };
  /** 项目条件与关键词同处标签区：删除项目标签即退出项目范围，回到全部软件 */
  const clearProject = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('project');
    next.delete('projectName');
    setSearchParams(next);
  };
  const clearAll = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('q');
    next.delete('project');
    next.delete('projectName');
    setSearchParams(next);
    setSearch('');
    setCategory('all');
  };
  const searchTokens: SearchToken[] = [
    ...(projectId
      ? [
          {
            key: 'project',
            label: `项目：${scopeName || `#${projectId}`}`,
            icon: <FolderKanban size={11} aria-hidden="true" />,
            removeLabel: '清除项目筛选',
            onRemove: clearProject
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
  const hasFilter = keywords.length > 0 || category !== 'all' || Boolean(projectId);

  const filtered = useMemo(() => {
    if (!data) return [];
    const terms = keywords.map((word) => word.toLowerCase());
    return data.software.filter((software) => {
      if (activeTab !== 'all' && software.status !== activeTab) return false;
      if (category !== 'all' && software.category !== category) return false;
      if (!terms.length) return true;
      const haystack = [
        software.name,
        software.code,
        software.vendor,
        software.owner,
        software.location,
        software.description
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [data, activeTab, category, keywords]);

  const paging = usePagination(
    filtered,
    6,
    `${activeTab}|${category}|${keywords.join('|')}|${projectId ?? ''}`
  );

  const counts = data?.counts;

  return (
    <div className="page">
      <PageHeader
        eyebrow="交付 · 上位机软件"
        title="上位机软件"
        description="统一维护现场工控软件的版本、授权与生效状态；新版本须经评审后登记，再创建升级发布（现场部署）。"
        actions={
          <button className="btn btn-primary" onClick={() => setModalOpen(true)}>
            <Plus size={16} />
            登记软件
          </button>
        }
      />

      <div className="metric-row max-[981px]:!grid-cols-2 max-[561px]:!gap-[8px]">
        <div className="metric is-static max-[561px]:!min-h-[66px] max-[561px]:!gap-[8px] max-[561px]:!p-[10px]">
          <span className="metric-icon icon-neutral max-[561px]:!h-[29px] max-[561px]:!w-[29px]">
            <Cpu size={16} />
          </span>
          <div>
            <span className="max-[561px]:!text-[length:var(--text-meta)]">软件资产</span>
            <strong className="max-[561px]:!text-[19px]">{counts?.all ?? 0}</strong>
          </div>
          <em className="max-[561px]:!hidden">{counts?.published ?? 0} 套已生效</em>
        </div>
        <div className="metric is-static max-[561px]:!min-h-[66px] max-[561px]:!gap-[8px] max-[561px]:!p-[10px]">
          <span className="metric-icon icon-warning max-[561px]:!h-[29px] max-[561px]:!w-[29px]">
            <Clock3 size={16} />
          </span>
          <div>
            <span className="max-[561px]:!text-[length:var(--text-meta)]">待生效</span>
            <strong className="max-[561px]:!text-[19px]">{counts?.pending ?? 0}</strong>
          </div>
          <em className="max-[561px]:!hidden">{counts?.trial ?? 0} 套试运行中</em>
        </div>
        <div className="metric is-static max-[561px]:!min-h-[66px] max-[561px]:!gap-[8px] max-[561px]:!p-[10px]">
          <span className="metric-icon icon-info max-[561px]:!h-[29px] max-[561px]:!w-[29px]">
            <GitBranch size={16} />
          </span>
          <div>
            <span className="max-[561px]:!text-[length:var(--text-meta)]">版本待评审</span>
            <strong className="max-[561px]:!text-[19px]">{counts?.reviewPending ?? 0}</strong>
          </div>
          <em className="max-[561px]:!hidden">
            {counts?.reviewApproved
              ? `${counts.reviewApproved} 个评审通过待生效`
              : '评审通过后才能创建升级发布'}
          </em>
        </div>
        <div className="metric is-static max-[561px]:!min-h-[66px] max-[561px]:!gap-[8px] max-[561px]:!p-[10px]">
          <span className="metric-icon icon-danger max-[561px]:!h-[29px] max-[561px]:!w-[29px]">
            <ShieldAlert size={16} />
          </span>
          <div>
            <span className="max-[561px]:!text-[length:var(--text-meta)]">授权临期</span>
            <strong className="max-[561px]:!text-[19px]">{counts?.licenseAlerts ?? 0}</strong>
          </div>
          <em className="max-[561px]:!hidden">
            {counts?.expired ? `${counts.expired} 个已过期` : '45 天内到期'}
          </em>
        </div>
      </div>

      <div className="panel mb-[14px] flex items-center justify-between gap-[18px] !rounded-[12px] p-[10px_13px] !shadow-[var(--shadow-sm)] max-[1181px]:flex-col max-[1181px]:items-stretch max-[1181px]:p-[10px]">
        <div className="segmented segmented-strip flex-wrap">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              className={`!px-[10px] ${
                activeTab === tab.key ? 'active' : ''
              }`}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
              <span className="count">{counts?.[tab.key] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-[8px] max-[1181px]:w-full max-[561px]:flex-col max-[561px]:items-stretch">
          <Select
            className="w-[118px] shrink-0 max-[561px]:w-full"
            triggerClassName="h-[34px] pl-[11px] border-transparent bg-[var(--surface-soft)] text-[11px] hover:border-transparent focus:bg-[var(--surface)] data-[state=open]:bg-[var(--surface)]"
            value={category}
            options={[
              { value: 'all', label: '全部类别' },
              ...SOFTWARE_CATEGORIES.map((item) => ({ value: item, label: item }))
            ]}
            onChange={(value) => setCategory(value)}
            ariaLabel="按类别筛选"
          />
          {/* 项目条件与关键词都以标签内嵌在搜索框内，条件之间取交集；类别下拉保留原位 */}
          <SearchChips
            className=""
            tokens={searchTokens}
            value={search}
            onChange={setSearch}
            onCommit={addKeyword}
            placeholder={
              searchTokens.length ? '继续搜索，回车生成标签' : '搜索软件、供应商或负责人'
            }
            ariaLabel="搜索工控软件"
          />
        </div>
      </div>

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在加载工控软件台账…" />
        </div>
      ) : error ? (
        <ErrorBlock message={error} onRetry={reload} />
      ) : filtered.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={ShieldCheck}
            title={hasFilter ? '没有找到匹配的软件' : '当前筛选下暂无软件'}
            description={
              hasFilter
                ? '尝试更换关键词、类别或项目范围，查看其他软件资产。'
                : '登记一套工控软件，开始维护版本与授权信息。'
            }
            action={
              hasFilter ? (
                <button className="btn btn-secondary btn-sm" onClick={clearAll}>
                  清空筛选
                </button>
              ) : (
                <button className="btn btn-primary btn-sm" onClick={() => setModalOpen(true)}>
                  <Plus size={14} /> 登记软件
                </button>
              )
            }
          />
        </div>
      ) : (
        <div className="panel overflow-hidden" role="table" aria-label="软件清单" aria-rowcount={paging.items.length}>
          <div
            className="grid grid-cols-[minmax(0,1fr)_105px_140px_155px_110px_95px_16px] items-center gap-[18px] border-b border-[var(--line)] bg-[var(--surface-soft)] px-[22px] py-[11px] text-[length:var(--text-meta)] font-semibold tracking-[0.05em] text-[color:var(--ink-400)] max-[1241px]:grid-cols-[minmax(0,1fr)_105px_140px_110px_95px_16px] max-[1061px]:grid-cols-[minmax(0,1fr)_100px_135px_90px_16px] max-[781px]:hidden"
            role="row"
          >
            <span role="columnheader">软件</span>
            <span role="columnheader">当前版本</span>
            <span role="columnheader">授权状态</span>
            <span role="columnheader" className="max-[1241px]:hidden">部署位置</span>
            <span role="columnheader" className="max-[1061px]:hidden">负责人</span>
            <span role="columnheader">生效状态</span>
            <span role="columnheader" aria-label="查看详情" />
          </div>
          <div>
            {paging.items.map((software) => {
              const tone = licenseTone(software);
              const retired = software.status === 'retired';
              return (
                <div
                  key={software.id}
                  className={`group relative grid grid-cols-[minmax(0,1fr)_105px_140px_155px_110px_95px_16px] cursor-pointer items-center gap-[18px] border-b border-[var(--line)] px-[22px] py-[17px] outline-none shadow-[inset_2px_0_0_var(--row-bar),inset_0_0_0_1px_transparent] transition-[background,box-shadow] duration-[160ms] ease-[ease] last:border-b-0 hover:bg-[var(--hover-surface)] hover:shadow-[inset_4px_0_0_var(--row-bar),inset_0_0_0_1px_var(--hover-line)] focus-within:bg-[var(--hover-surface)] focus-within:shadow-[inset_4px_0_0_var(--row-bar),inset_0_0_0_1px_var(--hover-line)] row-bar-${SOFTWARE_STATUS_META[software.status].tone} ${
                    retired ? 'bg-[#fbfbf9]' : ''
                  } max-[1241px]:grid-cols-[minmax(0,1fr)_105px_140px_110px_95px_16px] max-[1061px]:grid-cols-[minmax(0,1fr)_100px_135px_90px_16px] max-[781px]:grid-cols-[minmax(0,1fr)_auto_14px] max-[781px]:gap-[10px] max-[781px]:px-[16px] max-[781px]:py-[15px] max-[461px]:grid-cols-[minmax(0,1fr)_14px]`}
                  role="row"
                >
                  <div className="min-w-0" role="cell">
                    <div className="mb-[6px] flex flex-wrap items-center gap-[6px]">
                      <span className="requirement-code">{software.code}</span>
                      <span className="tag">{software.category}</span>
                      {software.reviewCount > 0 && (
                        <span className="inline-flex h-[22px] items-center rounded-[4px] border border-[var(--accent-100)] bg-[var(--accent-50)] px-[6px] text-[length:var(--text-meta)] font-semibold text-[color:var(--accent-700)]">
                          {software.reviewCount} 个版本在评审
                        </span>
                      )}
                      {tone === 'danger' && (
                        <span className="inline-flex h-[22px] items-center rounded-[4px] border border-[var(--danger-100)] bg-[var(--danger-50)] px-[6px] text-[length:var(--text-meta)] font-semibold text-[color:var(--danger-700)]">
                          授权已过期
                        </span>
                      )}
                      {tone === 'warning' && (
                        <span className="inline-flex h-[22px] items-center rounded-[4px] border border-[var(--warning-100)] bg-[var(--warning-50)] px-[6px] text-[length:var(--text-meta)] font-semibold text-[color:var(--warning-700)]">
                          授权临期
                        </span>
                      )}
                    </div>
                    <h3
                      title={software.name}
                      className={`truncate text-[13px] font-semibold tracking-[-0.005em] ${
                        retired ? 'text-[color:var(--ink-500)]' : 'text-[color:var(--ink-900)]'
                      }`}
                    >
                      <Link
                        to={`/software/${software.id}`}
                        className="outline-none after:absolute after:inset-0 after:content-['']"
                      >
                        {software.name}
                      </Link>
                    </h3>
                    <p className="mt-[4px] truncate text-[length:var(--text-meta)] leading-[1.55] text-[color:var(--ink-400)]">
                      {software.vendor || '供应商未填写'}
                      {software.description ? ` · ${software.description}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-col gap-[2px] max-[781px]:hidden" role="cell">
                    <strong className="text-[13px] [font-family:var(--font-display)] [font-weight:650] tracking-[-0.015em] text-[color:var(--ink-800)]">
                      v{software.currentVersion}
                    </strong>
                    <em className="text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)]">
                      {software.versionCount} 条版本记录
                    </em>
                  </div>
                  <div className="flex min-w-0 flex-col gap-[2px] max-[781px]:hidden" role="cell">
                    <span className="text-[length:var(--text-meta)] text-[color:var(--ink-600)]">
                      {software.licenseType}
                    </span>
                    <em
                      className={`truncate text-[length:var(--text-meta)] not-italic ${
                        tone === 'danger'
                          ? 'font-semibold text-[color:var(--danger-600)]'
                          : tone === 'warning'
                            ? 'font-semibold text-[color:var(--warning-700)]'
                            : 'text-[color:var(--ink-400)]'
                      }`}
                    >
                      {licenseLabel(software)}
                    </em>
                  </div>
                  <div className="min-w-0 max-[1241px]:hidden" role="cell">
                    <span className="inline-flex max-w-full items-center gap-[4px] overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] text-[color:var(--ink-500)] [&_svg]:shrink-0 [&_svg]:text-[color:var(--ink-300)]">
                      <MapPin size={11} />
                      {software.location || '未设置'}
                    </span>
                  </div>
                  <div className="flex min-w-0 items-center gap-[7px] max-[1061px]:hidden" role="cell">
                    <Avatar name={software.owner} size={26} />
                    <div className="flex min-w-0 flex-col gap-[1px]">
                      <strong className="text-[length:var(--text-meta)] font-medium text-[color:var(--ink-700)]">
                        {software.owner}
                      </strong>
                      <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                        {SOFTWARE_STATUS_META[software.status].label}
                      </span>
                    </div>
                  </div>
                  <div
                    className="flex max-[781px]:self-start max-[781px]:pt-[2px] max-[461px]:col-start-1 max-[461px]:!pt-0"
                    role="cell"
                  >
                    <SoftwareStatusBadge status={software.status} />
                  </div>
                  <span
                    role="cell"
                    aria-hidden="true"
                    className="flex max-[461px]:col-start-2 max-[461px]:row-start-1"
                  >
                    <ChevronRight
                      size={16}
                      className="text-[color:var(--ink-300)] transition-[transform,color] duration-[160ms] ease-[ease] group-hover:translate-x-[2px] group-hover:text-[color:var(--accent-600)]"
                    />
                  </span>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-[16px] bg-[var(--surface-soft)] px-[22px] py-[12px] text-[length:var(--text-meta)] text-[color:var(--ink-400)] max-[781px]:flex-col max-[781px]:items-start max-[781px]:gap-[4px] max-[781px]:px-[16px] max-[781px]:py-[11px] max-[761px]:flex-wrap">
            <span>新版本先提交评审，评审通过后登记生效，再创建升级发布（现场部署）</span>
            <Pager state={paging} unit="套软件" sizes={[6, 12, 24]} flush />
          </div>
        </div>
      )}

      <SoftwareFormModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSaved={(software) => navigate(`/software/${software.id}`)}
      />
    </div>
  );
}
