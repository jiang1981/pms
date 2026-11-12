import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Clock3,
  FileText,
  ListChecks,
  Plus,
  Search,
  TrendingUp,
  Users
} from 'lucide-react';
import { api } from '../lib/api';
import type { DailyReport } from '../lib/types';
import { formatDate, formatDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import {
  Avatar,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  ReportStatusBadge
} from '../components/ui';
import { Select } from '../components/ui/select';
import './reports.css';

type Tab = 'all' | 'draft' | 'submitted';
type GroupMode = 'date' | 'project' | 'owner' | 'status';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function weekdayOf(date: string) {
  return WEEKDAYS[new Date(`${date}T00:00:00`).getDay()] ?? '';
}

function shortDate(date: string) {
  const parsed = new Date(`${date}T00:00:00`);
  return `${parsed.getMonth() + 1}/${parsed.getDate()}`;
}

function dateTitle(date: string) {
  return `${formatDate(date, true)} ${weekdayOf(date)}`;
}

function projectNames(report: DailyReport, projectMap: Map<number, string>) {
  return report.projectIds.map((id) => projectMap.get(id) || `项目 #${id}`);
}

export default function Reports() {
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi(() => api.getDailyReports(), []);
  const { data: todoData } = useApi(() => api.getReportTodos(), []);
  const { data: projectData } = useApi(() => api.getProjects(), []);
  const [tab, setTab] = useState<Tab>('all');
  const [groupMode, setGroupMode] = useState<GroupMode>('date');
  const [keyword, setKeyword] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [todosOpen, setTodosOpen] = useState(false);

  const projectMap = useMemo(() => {
    const map = new Map<number, string>();
    (projectData?.projects ?? []).forEach((project) => map.set(project.id, project.name));
    return map;
  }, [projectData]);

  const reports = useMemo(() => {
    const list = data?.reports ?? [];
    return list.filter((report) => {
      if (tab !== 'all' && report.status !== tab) return false;
      if (!keyword) return true;
      const haystack = [
        report.author,
        report.summary,
        report.completed,
        report.blockers,
        report.nextPlan,
        ...projectNames(report, projectMap)
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(keyword.toLowerCase());
    });
  }, [data, tab, keyword, projectMap]);

  const groups = useMemo(() => {
    const map = new Map<string, { key: string; label: string; sub: string; reports: DailyReport[] }>();
    reports.forEach((report) => {
      const keys: string[] = [];
      if (groupMode === 'date') keys.push(report.reportDate);
      if (groupMode === 'owner') keys.push(report.author);
      if (groupMode === 'status') keys.push(report.status);
      if (groupMode === 'project') {
        (report.projectIds.length ? report.projectIds : [0]).forEach((id) =>
          keys.push(String(id))
        );
      }
      keys.forEach((key) => {
        if (!map.has(key)) {
          let label = key;
          let sub = '';
          if (groupMode === 'date') {
            label = dateTitle(report.reportDate);
            sub = report.reportDate === new Date().toISOString().slice(0, 10) ? '今天' : '';
          } else if (groupMode === 'owner') {
            label = report.author;
            sub = '提交人';
          } else if (groupMode === 'status') {
            label = report.status === 'submitted' ? '已提交' : '草稿';
            sub = report.status === 'submitted' ? '已同步进度' : '未同步进度';
          } else {
            label = key === '0' ? '未关联项目' : projectMap.get(Number(key)) || `项目 #${key}`;
            sub = '项目维度';
          }
          map.set(key, { key, label, sub, reports: [] });
        }
        map.get(key)!.reports.push(report);
      });
    });
    return [...map.values()].sort((a, b) => {
      if (groupMode === 'date') return b.key.localeCompare(a.key);
      return a.label.localeCompare(b.label, 'zh-Hans-CN');
    });
  }, [reports, groupMode, projectMap]);

  const counts = data?.counts;
  const coverage = data?.coverage;
  const current = data?.currentDayReport;
  const todos = (todoData?.todos ?? []).filter((todo) => todo.count > 0);

  const createToday = () => navigate('/daily-reports/new');
  const openReport = (report: DailyReport) => {
    navigate(report.status === 'draft' ? `/daily-reports/${report.id}/edit` : `/daily-reports/${report.id}`);
  };

  return (
    <div className="page reports-page">
      <PageHeader
        eyebrow={
          <>
            <CalendarDays size={13} /> DAILY DELIVERY
          </>
        }
        title="日报管理"
        description="按天记录项目与任务进展；提交后自动写回任务进度，影响项目进度、健康度与燃尽图。"
        actions={
          <button className="btn btn-primary" onClick={createToday}>
            <Plus size={15} /> 写今日日报
          </button>
        }
      />

      <div className="report-metric-row">
        <div className="report-metric">
          <span className="report-metric-icon metric-success">
            <CheckCircle2 size={17} />
          </span>
          <div>
            <span>今日已提交</span>
            <strong>{coverage?.submitted ?? 0}</strong>
          </div>
          <em>应报 {coverage?.expected ?? 0} 人</em>
        </div>
        <div className="report-metric">
          <span className="report-metric-icon metric-neutral">
            <FileText size={17} />
          </span>
          <div>
            <span>草稿</span>
            <strong>{counts?.draft ?? 0}</strong>
          </div>
          <em>待提交</em>
        </div>
        <div className="report-metric">
          <span className="report-metric-icon metric-warning">
            <Clock3 size={17} />
          </span>
          <div>
            <span>{coverage?.date === new Date().toISOString().slice(0, 10) ? '今日待提交' : '缺报'}</span>
            <strong>
              {coverage?.date === new Date().toISOString().slice(0, 10)
                ? coverage?.pending ?? 0
                : coverage?.missing ?? 0}
            </strong>
          </div>
          <em>{coverage?.missingNames.length ? `${coverage.missingNames.length} 人未交` : '覆盖完整'}</em>
        </div>
        <div className="report-metric">
          <span className="report-metric-icon metric-info">
            <AlertTriangle size={17} />
          </span>
          <div>
            <span>迟报</span>
            <strong>{coverage?.late ?? 0}</strong>
          </div>
          <em>当日 24:00 后提交</em>
        </div>
      </div>

      {todos.length > 0 && (
        <section className={`report-todos ${todosOpen ? 'is-open' : ''}`}>
          <button
            type="button"
            className="report-todos-head"
            aria-expanded={todosOpen}
            onClick={() => setTodosOpen((open) => !open)}
          >
            <span className="report-todos-title">
              <ListChecks size={15} />
              <strong>待办处理</strong>
            </span>
            <span className="report-todos-summary">
              {todos.map((todo) => (
                <span key={todo.key}>
                  {todo.label} <strong>{todo.count}</strong>
                </span>
              ))}
            </span>
            <ChevronDown size={15} className="report-todos-caret" />
          </button>
          {todosOpen && (
            <div className="report-todos-grid">
              {todos.map((todo) => (
                <Link className="report-todo" to={todo.link} key={todo.key}>
                  <span>{todo.label}</span>
                  <strong>{todo.count}</strong>
                  <ArrowRight size={13} />
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="report-current">
        <span className="report-current-accent" />
        <div className="report-current-main">
          <span className="report-current-kicker">
            <CalendarDays size={12} /> {dateTitle(new Date().toISOString().slice(0, 10))}
          </span>
          <div className="report-current-title-line">
            <h2>
              {current
                ? current.status === 'submitted'
                  ? '今天的日报已提交'
                  : '今天的日报还是草稿'
                : '今天还没有日报'}
            </h2>
            {current && <ReportStatusBadge status={current.status} />}
            {current?.late && <span className="report-late-badge">迟报</span>}
          </div>
          <p className="report-current-summary">
            {current
              ? current.summary || '已创建草稿，补充任务进展后提交即可同步项目进度。'
              : '写一份日报，把今天的任务进展、完成情况、阻塞风险和次日计划记录到项目上。'}
          </p>
          <div className="report-current-meta">
            <span>
              <Avatar name={current?.author || '陈晨'} size={20} />
              {current?.author || '我'}
            </span>
            <span>
              <CalendarDays size={12} /> {formatDate(current?.reportDate || new Date().toISOString().slice(0, 10), true)}
            </span>
            <span>
              <Clock3 size={12} />
              {current?.submittedAt
                ? `${formatDateTime(current.submittedAt)} 提交`
                : '提交后自动写回任务进度'}
            </span>
          </div>
        </div>
        <div className="report-current-side">
          {current && (
            <div className="report-current-stats">
              <div>
                <strong>{current.projectIds.length}</strong>
                <span>项目</span>
              </div>
              <div>
                <strong>{current.itemCount}</strong>
                <span>任务进展</span>
              </div>
              <div>
                <strong>{current.completedCount}</strong>
                <span>完成项</span>
              </div>
              <div>
                <strong>{current.averageProgress || 0}%</strong>
                <span>平均进度</span>
              </div>
            </div>
          )}
          <button
            className="btn btn-dark"
            onClick={() =>
              current
                ? openReport(current)
                : createToday()
            }
          >
            {current ? (current.status === 'draft' ? '继续编辑' : '查看日报') : '写今日日报'}
            <ArrowRight size={14} />
          </button>
        </div>
      </section>

      {coverage && coverage.missingNames.length > 0 && (
        <div className="report-coverage-note">
          <span>
            <Users size={13} />
            {coverage.date === new Date().toISOString().slice(0, 10) ? '今日待提交' : '本日缺报'}
          </span>
          <div>
            {coverage.missingNames.map((name) => (
              <span className="report-coverage-chip" key={name}>
                <Avatar name={name} size={18} /> {name}
              </span>
            ))}
          </div>
          {coverage.lateNames.length > 0 && (
            <em>迟报：{coverage.lateNames.join('、')}</em>
          )}
        </div>
      )}

      <div className="reports-toolbar panel">
        <div className="segmented">
          {(
            [
              ['all', `全部 ${counts?.all ?? 0}`],
              ['draft', `草稿 ${counts?.draft ?? 0}`],
              ['submitted', `已提交 ${counts?.submitted ?? 0}`]
            ] as [Tab, string][]
          ).map(([value, label]) => (
            <button
              key={value}
              className={tab === value ? 'active' : ''}
              onClick={() => setTab(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <Select
          className="reports-group-select"
          triggerClassName="h-[31px] pl-[10px] pr-[26px] text-[11.5px]"
          value={groupMode}
          ariaLabel="分组方式"
          options={[
            { value: 'date', label: '按日期' },
            { value: 'project', label: '按项目' },
            { value: 'owner', label: '按提交人' },
            { value: 'status', label: '按状态' }
          ]}
          onChange={(value) => setGroupMode(value as GroupMode)}
        />
        <div className="search-field report-search">
          <Search size={14} />
          <input
            value={searchInput}
            placeholder="搜索日报内容或项目…"
            aria-label="搜索日报"
            onChange={(event) => setSearchInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') setKeyword(searchInput.trim());
            }}
          />
          {searchInput && (
            <button
              className="icon-btn"
              aria-label="清空搜索"
              onClick={() => {
                setSearchInput('');
                setKeyword('');
              }}
            >
              ×
            </button>
          )}
        </div>
      </div>

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在加载日报…" />
        </div>
      ) : error ? (
        <ErrorBlock message={error} onRetry={reload} />
      ) : reports.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={FileText}
            title={keyword ? '没有匹配的日报' : '还没有日报'}
            description={keyword ? '换个关键词试试，或清空搜索。' : '从今天的日报开始，把任务进展沉淀到项目上。'}
            action={
              !keyword && (
                <button className="btn btn-primary btn-sm" onClick={createToday}>
                  <Plus size={14} /> 写今日日报
                </button>
              )
            }
          />
        </div>
      ) : (
        <div className="panel report-group-panel">
          {groups.map((group) => (
            <section className="report-group" key={group.key}>
              <header className="report-group-title">
                {groupMode === 'owner' ? (
                  <Avatar name={group.label} size={24} />
                ) : groupMode === 'status' ? (
                  <span className={`report-group-dot tone-${group.key === 'submitted' ? 'completed' : 'planning'}`} />
                ) : null}
                <h3>{group.label}</h3>
                <span className="report-group-count">
                  {group.sub ? `${group.sub} · ` : ''}
                  {group.reports.length} 份
                </span>
              </header>
              <div className="report-group-list">
                {group.reports.map((report) => (
                  <div
                    className="report-group-row"
                    key={`${group.key}-${report.id}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => navigate(`/daily-reports/${report.id}`)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') navigate(`/daily-reports/${report.id}`);
                    }}
                  >
                    <div className="report-group-week">
                      <strong>{shortDate(report.reportDate)}</strong>
                      <span>{weekdayOf(report.reportDate)}</span>
                      <span>{report.author}</span>
                    </div>
                    <div className="report-group-main">
                      <h4>
                        {report.summary || '未填写当日进展'}
                      </h4>
                      <p>
                        {report.itemCount} 项任务进展 · 完成 {report.completedCount} 项 · 平均进度{' '}
                        {report.averageProgress || 0}%
                      </p>
                      <div className="report-group-projects">
                        {projectNames(report, projectMap).slice(0, 3).map((name) => (
                          <span className="project-tag" key={name}>
                            {name}
                          </span>
                        ))}
                        {report.projectIds.length > 3 && (
                          <span className="project-tag is-count">
                            +{report.projectIds.length - 3}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="report-group-right">
                      <span className="report-group-progress">{report.averageProgress || 0}%</span>
                      <div className="report-row-actions">
                        <ReportStatusBadge status={report.status} />
                        {report.late && <span className="report-late-badge">迟报</span>}
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={(event) => {
                            event.stopPropagation();
                            openReport(report);
                          }}
                        >
                          {report.status === 'draft' ? '继续编辑' : '查看'}
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
          <div className="report-list-footer">
            <span>
              <TrendingUp size={12} /> 提交日报会把任务进展写回项目，项目进度、健康度与燃尽图随之更新
            </span>
            <span>{reports.length} 份日报</span>
          </div>
        </div>
      )}
    </div>
  );
}
