import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ChevronRight,
  Clock3,
  Cpu,
  GitBranch,
  MapPin,
  Plus,
  Search,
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
import { Select } from '../components/Select';
import {
  Avatar,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  SoftwareStatusBadge
} from '../components/ui';
import './software.css';

type FilterTab = 'all' | SoftwareStatus;

const tabs: { key: FilterTab; label: string }[] = [
  { key: 'all', label: '全部软件' },
  { key: 'pending', label: '待发布' },
  { key: 'trial', label: '试运行' },
  { key: 'published', label: '已发布' },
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

  const filtered = useMemo(() => {
    if (!data) return [];
    const term = search.trim().toLowerCase();
    return data.software.filter((software) => {
      if (activeTab !== 'all' && software.status !== activeTab) return false;
      if (category !== 'all' && software.category !== category) return false;
      if (!term) return true;
      return [software.name, software.code, software.vendor, software.owner, software.location, software.description]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [data, activeTab, category, search]);

  const paging = usePagination(filtered, 6, `${activeTab}|${category}|${search}|${projectId ?? ''}`);

  const counts = data?.counts;

  return (
    <div className="page software-page">
      <PageHeader
        eyebrow="工业资产"
        title="工控软件管理"
        description="统一维护现场工控软件的版本、授权与发布状态，新版本须经评审后才能发布到现场。"
        actions={
          <button className="btn btn-primary" onClick={() => setModalOpen(true)}>
            <Plus size={16} />
            登记软件
          </button>
        }
      />

      <div className="metric-row">
        <div className="metric is-static">
          <span className="metric-icon icon-neutral">
            <Cpu size={16} />
          </span>
          <div>
            <span>软件资产</span>
            <strong>{counts?.all ?? 0}</strong>
          </div>
          <em>{counts?.published ?? 0} 套已发布</em>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-warning">
            <Clock3 size={16} />
          </span>
          <div>
            <span>待发布</span>
            <strong>{counts?.pending ?? 0}</strong>
          </div>
          <em>{counts?.trial ?? 0} 套试运行中</em>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-info">
            <GitBranch size={16} />
          </span>
          <div>
            <span>版本待评审</span>
            <strong>{counts?.reviewPending ?? 0}</strong>
          </div>
          <em>
            {counts?.reviewApproved
              ? `${counts.reviewApproved} 个评审通过待发布`
              : '评审通过后才能发布现场'}
          </em>
        </div>
        <div className="metric is-static">
          <span className="metric-icon icon-danger">
            <ShieldAlert size={16} />
          </span>
          <div>
            <span>授权临期</span>
            <strong>{counts?.licenseAlerts ?? 0}</strong>
          </div>
          <em>{counts?.expired ? `${counts.expired} 个已过期` : '45 天内到期'}</em>
        </div>
      </div>

      {projectId ? (
        <div className="software-scope-note">
          <span>{scopeName ? `仅显示项目「${scopeName}」关联的上位机` : `仅显示项目 #${projectId} 关联的上位机`}</span>
          <button type="button" className="link-button" onClick={() => setSearchParams({}, { replace: true })}>
            显示全部软件
          </button>
        </div>
      ) : null}

      <div className="software-toolbar panel">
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
        <div className="software-toolbar-right">
          <Select
            className="software-category-filter"
            value={category}
            options={[
              { value: 'all', label: '全部类别' },
              ...SOFTWARE_CATEGORIES.map((item) => ({ value: item, label: item }))
            ]}
            onChange={(value) => setCategory(value)}
            ariaLabel="按类别筛选"
          />
          <div className="input-icon-wrap software-search">
            <Search size={15} />
            <input
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索软件、供应商或负责人"
              aria-label="搜索工控软件"
            />
          </div>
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
            title={search || category !== 'all' ? '没有找到匹配的软件' : '当前筛选下暂无软件'}
            description={
              search || category !== 'all'
                ? '尝试更换关键词或类别，查看其他软件资产。'
                : '登记一套工控软件，开始维护版本与授权信息。'
            }
            action={
              search || category !== 'all' ? (
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setSearch('');
                    setCategory('all');
                  }}
                >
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
        <div className="panel software-table-panel">
          <div className="software-table-head">
            <span>软件</span>
            <span>当前版本</span>
            <span>授权状态</span>
            <span>部署位置</span>
            <span>负责人</span>
            <span>发布状态</span>
            <span />
          </div>
          <div className="software-list">
            {paging.items.map((software) => {
              const tone = licenseTone(software);
              return (
                <div
                  key={software.id}
                  className={`software-row row-bar-${SOFTWARE_STATUS_META[software.status].tone} ${
                    software.status === 'retired' ? 'is-retired' : ''
                  }`}
                  onClick={() => navigate(`/software/${software.id}`)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') navigate(`/software/${software.id}`);
                  }}
                  role="link"
                  tabIndex={0}
                >
                  <div className="software-main-cell">
                    <div className="software-tags">
                      <span className="requirement-code">{software.code}</span>
                      <span className="tag">{software.category}</span>
                      {software.reviewCount > 0 && (
                        <span className="software-alert-tag is-review">
                          {software.reviewCount} 个版本在评审
                        </span>
                      )}
                      {tone === 'danger' && (
                        <span className="software-alert-tag is-danger">授权已过期</span>
                      )}
                      {tone === 'warning' && (
                        <span className="software-alert-tag is-warning">授权临期</span>
                      )}
                    </div>
                    <h3>{software.name}</h3>
                    <p>
                      {software.vendor || '供应商未填写'}
                      {software.description ? ` · ${software.description}` : ''}
                    </p>
                  </div>
                  <div className="software-version-cell">
                    <strong>v{software.currentVersion}</strong>
                    <em>{software.versionCount} 条版本记录</em>
                  </div>
                  <div className={`software-license-cell is-${tone}`}>
                    <span>{software.licenseType}</span>
                    <em>{licenseLabel(software)}</em>
                  </div>
                  <div className="software-location-cell">
                    <span>
                      <MapPin size={11} />
                      {software.location || '未设置'}
                    </span>
                  </div>
                  <div className="software-owner-cell">
                    <Avatar name={software.owner} size={26} />
                    <div>
                      <strong>{software.owner}</strong>
                      <span>{SOFTWARE_STATUS_META[software.status].label}</span>
                    </div>
                  </div>
                  <div className="software-status-cell">
                    <SoftwareStatusBadge status={software.status} />
                  </div>
                  <ChevronRight size={16} className="software-chevron" />
                </div>
              );
            })}
          </div>
          <div className="software-table-footer">
            <span>新版本先提交评审，评审通过后再发布到现场</span>
            <Pager state={paging} unit="套软件" sizes={[6, 12, 24]} />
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
