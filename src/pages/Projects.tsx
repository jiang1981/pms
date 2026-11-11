import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock3,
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
import { useSession } from '../lib/session';
import { Pager } from '../components/Pager';
import SearchChips, { type SearchToken } from '../components/SearchChips';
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
import './projects.css';

type ProjectTab = 'all' | 'in_progress' | 'planning' | 'on_hold' | 'aborted' | 'completed';

const tabs: { key: ProjectTab; label: string }[] = [
  { key: 'all', label: '全部项目' },
  { key: 'in_progress', label: '进行中' },
  { key: 'planning', label: '规划中' },
  { key: 'on_hold', label: '已暂停' },
  { key: 'aborted', label: '已中止' },
  { key: 'completed', label: '已完成' }
];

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
  // ≤900 时进度列（含「已逾期 N 天」）整列隐藏，把同一句逾期信息并回首行，保证窄屏仍有唯一信号
  const overdueInline =
    !isClosedStatus(project.status) && project.daysLeft !== null && project.daysLeft < 0;

  return (
    <Link to={`/projects/${project.id}`} className={`project-row bar-${barTone}`}>
      <div className="project-main-cell">
        <div className="project-tags">
          <span className="project-code">{project.code}</span>
          <PriorityBadge priority={project.priority} />
          {project.myRole && (
            <span className="project-mine-flag" title={`你与该项目：${project.myRole}`}>
              <span className="project-flag-text">{project.myRole}</span>
            </span>
          )}
          {rowBadges.length > 0 && (
            <span className="project-status-inline">
              {rowBadges.map((badge) => (
                <Badge key={badge.label} tone={badge.tone} dot>
                  {badge.label}
                </Badge>
              ))}
            </span>
          )}
          {overdueInline && (
            <span className="project-inline-overdue">
              <Timer size={11} />
              {projectTimeLabel(project)}
            </span>
          )}
          {(project.mergedCount ?? 0) > 0 && (
            <span className="project-merge-flag" title={`由 ${project.mergedCount! + 1} 条需求合并立项`}>
              <GitMerge size={11} />
              <span className="project-flag-text">合并 {project.mergedCount! + 1} 条需求</span>
            </span>
          )}
          {!isClosedStatus(project.status) && (project.dailyCoverage?.missing ?? 0) > 0 && (
            <span
              className="project-daily-flag is-missing"
              title={`今日应报 ${project.dailyCoverage!.expected} 人，未提交：${project.dailyCoverage!.missingNames.join('、')}`}
            >
              <Users size={11} />
              <span className="project-flag-text">今日缺报 {project.dailyCoverage!.missing}</span>
            </span>
          )}
          {!isClosedStatus(project.status) && (project.dailyCoverage?.late ?? 0) > 0 && (
            <span className="project-daily-flag is-late" title="今日存在迟报日报">
              <Timer size={11} />
              <span className="project-flag-text">迟报 {project.dailyCoverage!.late}</span>
            </span>
          )}
        </div>
        <h3>{project.name}</h3>
        <p>{project.description || '暂未填写项目概述'}</p>
      </div>

      <div className="project-owner-cell">
        <Avatar name={project.owner} size={27} />
        <strong>{project.owner}</strong>
      </div>

      <div className="project-progress-cell">
        <div className="project-progress-label">
          <span>
            {project.expectedProgress ? `整体进度 · 计划 ${project.expectedProgress}%` : '整体进度'}
          </span>
          <strong>{project.progress}%</strong>
        </div>
        <ProgressBar value={project.progress} tone={progressTone} height={5} />
        <div className="project-progress-caption">
          <span>
            <CalendarDays size={11} />
            {formatDateRange(project.startDate, project.endDate)}
          </span>
          <span
            className={
              !isClosedStatus(project.status) && project.daysLeft !== null && project.daysLeft < 0
                ? 'text-danger'
                : ''
            }
          >
            <Timer size={11} />
            {projectTimeLabel(project)}
          </span>
        </div>
      </div>

      <div className="project-task-cell">
        <span>
          <ListChecks size={12} /> {taskStats.done}/{taskStats.total || 0} 任务
        </span>
        {taskStats.blocked > 0 && (
          <span className="task-stat-alert">
            <CircleAlert size={11} /> {taskStats.blocked} 阻塞
          </span>
        )}
        {taskStats.overdue > 0 && (
          <span className="task-stat-alert">
            <CircleAlert size={11} /> {taskStats.overdue} 逾期
          </span>
        )}
      </div>

      <ChevronRight size={16} className="project-chevron" />
    </Link>
  );
}

export default function Projects() {
  const { data, loading, error, reload } = useApi(() => api.getProjects(), []);
  const { can } = useSession();
  const canCreate = can('project:create');
  const [activeTab, setActiveTab] = useState<ProjectTab>('all');
  const [search, setSearch] = useState('');
  const navigate = useNavigate();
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

  const filtered = useMemo(() => {
    if (!data) return [];
    const terms = keywords.map((word) => word.toLowerCase());
    return data.projects.filter((project) => {
      const statusMatch = activeTab === 'all' || project.status === activeTab;
      if (!statusMatch) return false;
      if (!terms.length) return true;
      const haystack = [project.name, project.code, project.owner, project.description]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [data, activeTab, keywords]);

  const paging = usePagination(filtered, 6, `${activeTab}|${keywords.join('|')}`);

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
    navigate('/projects/new');
  };

  return (
    <div className="page projects-page">
      <PageHeader
        eyebrow="交付中心"
        title="项目管理"
        description="从需求立项到任务交付，持续看清项目进度、风险与团队节奏。"
        actions={
          canCreate ? (
            <button className="btn btn-primary" onClick={openCreate}>
              <Plus size={16} />
              创建项目
            </button>
          ) : undefined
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
            <span>全部项目</span>
            <strong>{counts?.all ?? 0}</strong>
          </div>
        </button>
        <button
          className={`metric ${activeTab === 'in_progress' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('in_progress')}
        >
          <span className="metric-icon icon-info">
            <Clock3 size={16} />
          </span>
          <div>
            <span>进行中</span>
            <strong>{counts?.in_progress ?? 0}</strong>
          </div>
          {riskCount > 0 && <em>{riskCount} 有风险</em>}
        </button>
        <button
          className={`metric ${activeTab === 'planning' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('planning')}
        >
          <span className="metric-icon icon-warning">
            <FolderKanban size={16} />
          </span>
          <div>
            <span>规划中 · 待启动</span>
            <strong>{counts?.planning ?? 0}</strong>
          </div>
        </button>
        <button
          className={`metric ${activeTab === 'completed' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('completed')}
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

      <div className="projects-toolbar panel">
        <div className="segmented">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              className={activeTab === tab.key ? 'active' : ''}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
              <span className="count">{data?.counts[tab.key] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="projects-toolbar-right">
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
        <div className="panel project-table-panel">
          <div className="project-table-head">
            <span>项目</span>
            <span>负责人</span>
            <span>周期 / 进度</span>
            <span>任务</span>
            <span />
          </div>
          <div className="project-list">
            {paging.items.map((project) => (
              <ProjectRow key={project.id} project={project} />
            ))}
          </div>
          <div className="project-table-footer">
            <span>项目进度按叶子任务工时加权自动计算</span>
            <Pager state={paging} unit="个项目" sizes={[6, 12, 24]} />
          </div>
        </div>
      )}
    </div>
  );
}
