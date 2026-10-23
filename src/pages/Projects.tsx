import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  CalendarDays,
  CircleAlert,
  FolderKanban,
  FolderPlus,
  GitCompareArrows,
  GitMerge,
  ListChecks,
  Plus,
  Search,
  Timer
} from 'lucide-react';
import { api } from '../lib/api';
import type { Project } from '../lib/types';
import { formatDate, formatDateRange, remainingLabel } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { usePagination } from '../lib/usePagination';
import { Pager } from '../components/Pager';
import {
  Avatar,
  EmptyState,
  ErrorBlock,
  HealthBadge,
  LoadingBlock,
  PageHeader,
  PriorityBadge,
  ProgressBar,
  ProjectStatusBadge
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

function projectTimeLabel(project: Project) {
  if (project.status === 'completed') return '已完成';
  if (project.status === 'aborted') return '已中止';
  const overdue = project.daysLeft !== null && project.daysLeft < 0;
  if (project.status === 'planning' && !overdue) return '待启动';
  return remainingLabel(project.daysLeft, project.endDate);
}

function ProjectCard({ project }: { project: Project }) {
  const { taskStats } = project;
  const progressTone =
    project.health.tone === 'danger' ? 'danger' : project.health.tone === 'success' ? 'accent' : 'warning';

  return (
    <Link to={`/projects/${project.id}`} className="project-card">
      <div className="project-card-top">
        <div className="project-card-ident">
          <span className="project-card-code">{project.code}</span>
          <span className="project-card-status">
            <ProjectStatusBadge status={project.status} />
          </span>
          {project.myRole && (
            <span className="project-mine-flag" title={`你与该项目：${project.myRole}`}>
              {project.myRole}
            </span>
          )}
          {project.activeChange && (
            <span className="project-change-flag" title={`变更 ${project.activeChange.code} 审批中`}>
              <GitCompareArrows size={11} /> 变更中
            </span>
          )}
          {(project.mergedCount ?? 0) > 0 && (
            <span className="project-merge-flag" title={`由 ${project.mergedCount! + 1} 条需求合并立项`}>
              <GitMerge size={11} /> 合并 {project.mergedCount! + 1} 条需求
            </span>
          )}
        </div>
        <HealthBadge health={project.health} />
      </div>
      <div className="project-card-title-line">
        <h2>{project.name}</h2>
        <PriorityBadge priority={project.priority} />
      </div>
      <p className="project-card-desc">{project.description || '暂未填写项目概述'}</p>

      <div className="project-card-people">
        <span className="owner-chip">
          <Avatar name={project.owner} size={25} />
          {project.owner}
        </span>
        <span className="project-card-period">
          <CalendarDays size={12} />
          {formatDateRange(project.startDate, project.endDate)}
        </span>
      </div>

      <div className="project-card-progress">
        <div className="project-progress-label">
          <span>整体进度</span>
          <strong>{project.progress}%</strong>
        </div>
        <ProgressBar value={project.progress} tone={progressTone} height={7} />
        <div className="project-progress-caption">
          <span>
            {project.expectedProgress ? `计划应达 ${project.expectedProgress}%` : '尚未进入执行周期'}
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

      <div className="project-card-footer">
        <div className="project-task-stats">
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
        <span className="project-open-link">
          进入项目 <ArrowUpRight size={13} />
        </span>
      </div>
    </Link>
  );
}

export default function Projects() {
  const { data, loading, error, reload } = useApi(() => api.getProjects(), []);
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

  const paging = usePagination(filtered, 4, `${activeTab}|${search}`);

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
          <button className="btn btn-primary" onClick={openCreate}>
            <Plus size={16} />
            创建项目
          </button>
        }
      />

      {data && !data.canViewAll && (
        <p className="scope-note">
          <CircleAlert size={13} />
          按角色可见范围，这里只列出你负责、承担任务或参与评审的项目（{data.projects.length} 个）。
          需要看到全部项目，请在系统设置中为你的角色勾选「项目 · 查看全部项目」。
        </p>
      )}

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
                : '可以从已通过评审的需求创建立项，也可以直接创建一个新项目。'
            }
            action={
              search ? (
                <button className="btn btn-secondary btn-sm" onClick={() => setSearch('')}>
                  清空搜索
                </button>
              ) : (
                <button className="btn btn-primary btn-sm" onClick={openCreate}>
                  <FolderPlus size={14} /> 创建项目
                </button>
              )
            }
          />
        </div>
      ) : (
        <>
          <div className="project-cards-grid">
            {paging.items.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
          </div>
          <div className="projects-list-foot">
            <span>项目进度按叶子任务工时加权自动计算</span>
            <Pager state={paging} unit="个项目" sizes={[4, 8, 12]} />
          </div>
        </>
      )}
    </div>
  );
}
