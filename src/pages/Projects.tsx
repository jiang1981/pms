import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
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
  Search,
  Timer
} from 'lucide-react';
import { api } from '../lib/api';
import type { Project, Tone } from '../lib/types';
import { formatDateRange, remainingLabel } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { usePagination } from '../lib/usePagination';
import { useSession } from '../lib/session';
import { Pager } from '../components/Pager';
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

const TONE_RANK: Record<Tone, number> = {
  neutral: 0,
  info: 1,
  success: 2,
  warning: 3,
  danger: 4
};

/**
 * 只标异常、不标常态，并把状态与健康度合并为一条文案：
 * - 进行中（running）与健康「正常 / 待启动 / 待结项」不产出徽标；
 * - 非常态流程只保留规划中、启动确认中、变更审批中、已暂停、已中止、已完成；
 * - 健康度只保留 warning / danger，与流程文案同义时去重；
 * - 多个不同维度同时存在时用「 · 」合并，避免一条风险出现两次。
 */
function projectRowBadge(project: Project): RowBadge | null {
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
    !labels.some((item) => item.label === health.label);
  if (healthNeedsAttention) {
    labels.push({ label: health.label, tone: health.tone });
  }

  if (labels.length === 0) return null;

  const tone = labels.reduce(
    (worst, item) => (TONE_RANK[item.tone] > TONE_RANK[worst] ? item.tone : worst),
    labels[0].tone
  );
  return { label: labels.map((item) => item.label).join(' · '), tone };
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
  const rowBadge = projectRowBadge(project);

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
          {rowBadge && (
            <span className="project-status-inline">
              <Badge tone={rowBadge.tone} dot>
                {rowBadge.label}
              </Badge>
            </span>
          )}
          {(project.mergedCount ?? 0) > 0 && (
            <span className="project-merge-flag" title={`由 ${project.mergedCount! + 1} 条需求合并立项`}>
              <GitMerge size={11} />
              <span className="project-flag-text">合并 {project.mergedCount! + 1} 条需求</span>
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

  const filtered = useMemo(() => {
    if (!data) return [];
    const term = search.trim().toLowerCase();
    return data.projects.filter((project) => {
      const statusMatch = activeTab === 'all' || project.status === activeTab;
      if (!statusMatch) return false;
      if (!term) return true;
      return [project.name, project.code, project.owner, project.description]
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [data, activeTab, search]);

  const paging = usePagination(filtered, 6, `${activeTab}|${search}`);

  const counts = data?.counts;
  // 风险项目：非终态且健康度偏离理想状态（延期、有风险、进度滞后、临近交付、已暂停）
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
          <div className="input-icon-wrap project-search">
            <Search size={15} />
            <input
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索项目、编号或负责人"
              aria-label="搜索项目"
            />
          </div>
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
            title={search ? '没有找到匹配的项目' : '当前筛选下暂无项目'}
            description={
              search
                ? '尝试其他关键词，或清除搜索查看全部项目。'
                : canCreate
                  ? '可以从待立项的需求创建立项，也可以直接创建一个新项目。'
                  : '当前可见范围内暂无项目，可联系具备创建项目权限的成员发起立项。'
            }
            action={
              search ? (
                <button className="btn btn-secondary btn-sm" onClick={() => setSearch('')}>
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
