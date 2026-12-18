import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Download,
  Filter,
  RefreshCw,
  Search,
  ShieldOff,
  X
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  BoardProjectDrill,
  DepartmentBoardCard,
  DepartmentBoardResponse,
  ManagementCheckin
} from '../lib/types';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, Modal, PageHeader, ProgressBar } from '../components/ui';
import Drawer from '../components/Drawer';
import ProjectCard from '../components/ProjectCard';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import { formatDate } from '../lib/format';
import { ISSUE_STATUS_META } from '../lib/constants';
import type { IssueStatus } from '../lib/types';

const HEALTH_TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = {
  green: 'success',
  yellow: 'warning',
  red: 'danger',
  neutral: 'neutral'
};

const CHECKIN_LABEL: Record<string, string> = {
  done: '已点检',
  due: '待点检',
  overdue: '已逾期',
  not_started: '尚未开始',
  not_required: '无需点检'
};

const CONCLUSION_OPTIONS = [
  { value: 'on_track', label: '正常推进' },
  { value: 'at_risk', label: '需要关注' },
  { value: 'off_track', label: '存在风险' }
] as const;

function pct(value: number | null | undefined) {
  return value === null || value === undefined ? '—' : `${Math.round(value * 100)}%`;
}

function MetricCard({
  label,
  value,
  hint,
  note,
  tone = 'neutral'
}: {
  label: string;
  value: string;
  hint?: string;
  /** 口径差异等补充说明：常驻可展开小字，触屏与窄屏同样可见 */
  note?: string;
  tone?: 'neutral' | 'danger' | 'warning' | 'success';
}) {
  const color =
    tone === 'danger'
      ? 'text-[var(--danger-700)]'
      : tone === 'warning'
        ? 'text-[var(--warning-700)]'
        : tone === 'success'
          ? 'text-[var(--accent-700)]'
          : 'text-[var(--ink-900)]';
  return (
    <div className="panel min-w-0 px-4 py-3">
      <div className="text-[11px] font-[600] tracking-[0.04em] text-[var(--ink-400)]">{label}</div>
      <div className={`mt-1 text-[22px] font-[680] leading-none [font-family:var(--font-display)] ${color}`}>{value}</div>
      {hint ? <div className="mt-1.5 text-[11px] text-[var(--ink-400)]">{hint}</div> : null}
      {note ? (
        <details className="mt-1.5 text-[11px] text-[var(--ink-400)]">
          <summary className="inline-flex cursor-pointer list-none items-center gap-[3px] font-[600] text-[var(--ink-500)]">
            ⓘ 口径
          </summary>
          <div className="mt-1 leading-[1.6]">{note}</div>
        </details>
      ) : null}
    </div>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  children
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-center gap-1.5 text-[11px] font-[600] text-[var(--ink-500)]">
      {label}
      <select
        className="h-8 rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-2 text-[12px] font-[500] text-[var(--ink-800)]"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </label>
  );
}

function CheckinForm({
  drill,
  onDone,
  onDirtyChange
}: {
  drill: BoardProjectDrill;
  onDone: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    conclusion: 'on_track' as 'on_track' | 'at_risk' | 'off_track',
    risks: (drill.health.reasons || [])
      .slice(0, 3)
      .map((reason) => (typeof reason === 'string' ? reason : reason?.message || reason?.label || ''))
      .filter(Boolean)
      .join('；'),
    actions: '',
    nextSteps: drill.project.summary.nextActions?.[0]?.label || '',
    note: ''
  });
  const submit = async () => {
    setBusy(true);
    try {
      await api.createManagementCheckin({
        projectId: drill.project.id,
        expectedSnapshot: drill.currentSnapshot?.snapshotVersion,
        ...form
      });
      toast('点检已记录，快照已留痕');
      onDone();
    } catch (error) {
      const message = error instanceof Error ? error.message : '记录点检失败';
      toast(message, 'error');
      if (message.includes('已更新') || message.includes('刷新')) onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="rounded-[9px] border border-[var(--line)] bg-[var(--surface-muted)] p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 text-[12px] font-[650] text-[var(--ink-800)]">记录本周期点检</h3>
        <span className="text-[11px] text-[var(--ink-400)]">
          {drill.checkins.due ? `截止 ${formatDate(drill.checkins.due)}` : ''}
        </span>
      </div>
      <div className="mt-2 grid gap-2">
        <label className="flex flex-col gap-1 text-[11px] font-[600] text-[var(--ink-600)]">
          结论
          <select
            className="h-[32px] rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-2 text-[12px]"
            value={form.conclusion}
            onChange={(event) => {
              onDirtyChange?.(true);
              setForm({ ...form, conclusion: event.target.value as typeof form.conclusion });
            }}
          >
            {CONCLUSION_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        {(['risks', 'actions', 'nextSteps'] as const).map((key) => (
          <label key={key} className="flex flex-col gap-1 text-[11px] font-[600] text-[var(--ink-600)]">
            {key === 'risks' ? '风险' : key === 'actions' ? '行动项' : '下一步'}
            <textarea
              className="min-h-[44px] rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5 text-[12px]"
              maxLength={800}
              value={form[key]}
              onChange={(event) => {
                onDirtyChange?.(true);
                setForm({ ...form, [key]: event.target.value });
              }}
            />
          </label>
        ))}
        <button className="btn btn-primary h-8 text-[12px]" disabled={busy} onClick={submit}>
          {busy ? '提交中…' : '提交点检'}
        </button>
      </div>
    </section>
  );
}

function DrillDrawer({
  departmentId,
  projectId,
  includeSub,
  onClose,
  onChanged
}: {
  departmentId: number;
  projectId: number;
  includeSub: boolean;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const drill = useApi(() => api.getBoardProject(departmentId, projectId, includeSub), [departmentId, projectId, includeSub]);
  const data = drill.data;
  const [dirty, setDirty] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  /** X / 关闭按钮与 Esc、遮罩共用同一脏态拦截 */
  const requestClose = () => {
    if (!dirty) {
      onClose();
      return;
    }
    setConfirmOpen(true);
  };
  return (
    <Drawer
      open
      onClose={onClose}
      onBeforeClose={() => {
        if (!dirty) return true;
        setConfirmOpen(true);
        return false;
      }}
      title="项目下钻"
      width={560}
    >
      <>
        <header className="flex items-start justify-between gap-3 border-b border-[var(--line)] px-4 py-3">
          <div className="min-w-0">
            <div className="eyebrow">PROJECT SNAPSHOT</div>
            <h2 className="m-0 mt-0.5 truncate text-[16px] font-[680] text-[var(--ink-900)]">
              {data?.project.name || '加载中…'}
            </h2>
            {data ? (
              <div className="mt-0.5 text-[11.5px] text-[var(--ink-500)]">
                {data.project.code} · {data.project.owner} · 确认 {data.project.progress.confirmed}%
              </div>
            ) : null}
          </div>
          <button className="icon-button" onClick={requestClose} aria-label="关闭">
            <X size={16} />
          </button>
        </header>
        <div className="drawer-body px-4 py-3">
          {drill.loading ? <LoadingBlock label="加载项目快照…" /> : null}
          {drill.error ? <ErrorBlock message={drill.error} onRetry={drill.reload} /> : null}
          {data ? (
            <div className="flex flex-col gap-3">
              <section className="grid grid-cols-3 gap-2">
                {[
                  ['确认进度', `${data.project.progress.confirmed}%`],
                  ['健康分', `${data.health.score ?? 0} · ${data.health.label || ''}`],
                  ['剩余天数', data.project.daysLeft === null ? '—' : `${data.project.daysLeft} 天`]
                ].map(([label, value]) => (
                  <div key={label} className="rounded-[8px] border border-[var(--line)] px-2.5 py-2">
                    <div className="text-[11px] text-[var(--ink-400)]">{label}</div>
                    <div className="mt-0.5 text-[13px] font-[650] text-[var(--ink-800)]">{value}</div>
                  </div>
                ))}
              </section>
              <section>
                <h3 className="m-0 mb-1.5 text-[11.5px] font-[650] text-[var(--ink-700)]">问题构成</h3>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(data.issues.counts).map(([key, value]) => {
                    const label =
                      {
                        active: '活跃',
                        open: '待处理',
                        in_progress: '处理中',
                        reopened: '已重开',
                        pendingVerify: '待验证',
                        verified: '已验证待关闭',
                        closed: '已关闭',
                        p0p1: 'P0/P1',
                        overdue: '逾期',
                        breached: 'SLA 逾期'
                      }[key] || key;
                    return (
                      <Badge key={key} tone={key === 'p0p1' || key === 'overdue' || key === 'breached' ? 'danger' : 'neutral'}>
                        {label} {value}
                      </Badge>
                    );
                  })}
                </div>
                <div className="mt-1.5 flex flex-col gap-1">
                  {data.issues.recent.slice(0, 3).map((issue) => (
                    <div key={issue.id} className="truncate text-[11px] text-[var(--ink-600)]">
                      {issue.code} · {issue.title} · {issue.severity} ·{' '}
                      {ISSUE_STATUS_META[issue.status as IssueStatus]?.label ?? issue.status}
                    </div>
                  ))}
                </div>
              </section>
              <section>
                <h3 className="m-0 mb-1.5 text-[11.5px] font-[650] text-[var(--ink-700)]">里程碑</h3>
                <div className="text-[11px] text-[var(--ink-500)]">
                  达成 {data.milestones.summary?.achieved ?? 0}/{data.milestones.summary?.total ?? 0}
                  {data.milestones.summary?.nextDueDate ? ` · 下次 ${formatDate(data.milestones.summary.nextDueDate)}` : ''}
                </div>
                <div className="mt-1 flex flex-col gap-1">
                  {data.milestones.items.slice(0, 5).map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-[var(--ink-700)]">{item.name}</span>
                      <span className="shrink-0 text-[var(--ink-400)]">
                        {item.dueDate ? formatDate(item.dueDate) : '—'} · {item.progress}%
                      </span>
                    </div>
                  ))}
                </div>
              </section>
              <section>
                <h3 className="m-0 mb-1.5 text-[11.5px] font-[650] text-[var(--ink-700)]">最近点检</h3>
                {data.checkins.recent.length ? (
                  <div className="flex flex-col gap-1.5">
                    {data.checkins.recent.map((item: ManagementCheckin) => (
                      <div key={item.id} className="rounded-[7px] bg-[var(--surface-muted)] px-2 py-1.5 text-[11px]">
                        <div className="flex items-center justify-between">
                          <span className="font-[600] text-[var(--ink-700)]">{item.conclusionLabel}</span>
                          <span className="text-[var(--ink-400)]">rev {item.revision} · {item.checkinBy}</span>
                        </div>
                        <div className="mt-0.5 text-[var(--ink-500)]">{item.periodStart} ~ {item.periodEnd}</div>
                        {item.risks ? (
                          <div className="mt-0.5 text-[var(--ink-600)]">
                            风险：{String(item.risks).includes('[object Object]') ? '历史记录含结构化风险，请以最新 revision 为准' : item.risks}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] text-[var(--ink-400)]">本周期尚未点检</div>
                )}
              </section>
              <section>
                <h3 className="m-0 mb-1.5 text-[11.5px] font-[650] text-[var(--ink-700)]">周状态</h3>
                <div className="text-[11px] text-[var(--ink-600)]">
                  {data.statusUpdate?.latestSummary || '本周尚未更新'}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--ink-400)]">
                  {data.statusUpdate?.updatedAt ? `更新于 ${formatDate(data.statusUpdate.updatedAt)}` : ''}
                  {data.statusUpdate?.overdue ? ' · 已逾期' : ''}
                </div>
              </section>
              <section className="flex flex-wrap gap-2 text-[11px]">
                <Badge tone="neutral">需求 {data.links.requirements.length}</Badge>
                <Badge tone="neutral">版本 {data.links.versions.length}</Badge>
                <Badge tone="neutral">Issue {data.links.issues.count}</Badge>
              </section>
              {data.capabilities.recordCheckin && data.checkins?.status !== 'not_started' ? (
                <CheckinForm onDirtyChange={setDirty}
                  drill={data}
                  onDone={() => {
                    drill.reload();
                    onChanged?.();
                    onClose();
                  }}
                />
              ) : null}
              <Link className="btn btn-secondary h-8 justify-center text-[12px]" to={`/projects/${data.project.id}`}>
                打开项目详情
              </Link>
            </div>
          ) : null}
        </div>
      </>
      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="放弃未提交的点检？"
        subtitle="点检内容尚未提交，关闭后本次填写会丢失。"
        width={420}
        footer={
          <>
            <button className="btn btn-secondary" type="button" onClick={() => setConfirmOpen(false)}>
              继续填写
            </button>
            <button
              className="btn btn-danger"
              type="button"
              onClick={() => {
                setConfirmOpen(false);
                setDirty(false);
                onClose();
              }}
            >
              放弃并关闭
            </button>
          </>
        }
      >
        <p className="m-0 text-[12px] leading-[1.7] text-[var(--ink-600)]">
          点检提交后会生成快照并追加 revision，建议先提交再关闭。
        </p>
      </Modal>
    </Drawer>
  );
}

export default function Board({
  cockpitSummary,
  cockpitPanels
}: {
  /** 页首的经营结论与指标导出（原团队驾驶舱） */
  cockpitSummary?: ReactNode;
  /** 泳道之后的驾驶舱面板：需求 / 软件 / 交付 / 风险 */
  cockpitPanels?: ReactNode;
} = {}) {
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const departments = useApi(() => api.getDepartments(), []);
  const departmentId = Number(params.get('departmentId') || user?.departmentId || 0);
  const includeSub = params.get('includeSub') !== '0';
  const status = params.get('status') || '';
  const health = params.get('health') || '';
  const owner = params.get('owner') || '';
  const mineCheckin = params.get('mineCheckin') === '1';
  const q = params.get('q') || '';
  /** 时间窗：默认当前双周；30/60/90 影响里程碑/Issue/验收时间指标 */
  const windowKey = ['30', '60', '90'].includes(params.get('window') || '') ? params.get('window')! : 'current';
  const groupBy = params.get('groupBy') === 'owner' ? 'owner' : 'status';
  const sort = params.get('sort') || 'attention';
  const [search, setSearch] = useState(q);
  const [drillId, setDrillId] = useState<number | null>(null);

  useEffect(() => {
    setSearch(q);
  }, [q]);

  const board = useApi(
    () =>
      departmentId
        ? api.getDepartmentBoard(departmentId, {
            includeSub: includeSub ? 1 : 0,
            status,
            health,
            owner,
            mineCheckin: mineCheckin ? 1 : 0,
            q,
            window: windowKey === 'current' ? undefined : windowKey,
            groupBy,
            sort
          })
        : Promise.resolve(null),
    [departmentId, includeSub, status, health, owner, mineCheckin, q, windowKey, groupBy, sort]
  );
  const data: DepartmentBoardResponse | null = board.data;

  const update = (patch: Record<string, string | number | undefined>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([key, value]) => {
      if (value === undefined || value === '' || value === null) next.delete(key);
      else next.set(key, String(value));
    });
    setParams(next, { replace: true });
  };

  const clearFilters = () => update({ q: '', status: '', health: '', owner: '', mineCheckin: '0', window: '', from: '', to: '' });

  const departmentOptions = useMemo(() => {
    const list = departments.data?.departments || [];
    if (!data) return list;
    return list.filter((item) => data.scope.departmentIds.includes(item.id) || item.id === data.department.id);
  }, [departments.data, data]);

  const scopeKey = String(user?.dataScope || '');
  const canView = ['all', 'departmentAndSub', 'department'].includes(scopeKey);
  if (!canView) {
    return (
      <div className="page">
        <PageHeader eyebrow="经营（部门）" title="项目组合" description="按部门查看项目健康度、进度与双周点检" />
        <EmptyState
          icon={ShieldOff}
          title="没有项目组合权限"
          description="项目组合仅对部门负责人、dataScope 为部门及以上的角色开放，可返回项目列表继续查看自己参与的项目。"
          action={<Link className="btn btn-secondary" to="/projects">返回项目列表</Link>}
        />
      </div>
    );
  }

  const exportHref = (type: 'projects' | 'checkins' | 'metrics') =>
    departmentId
      ? `/api/board/departments/${departmentId}/export?${new URLSearchParams({
          type,
          includeSub: includeSub ? '1' : '0',
          status,
          health,
          owner,
          q,
          window: windowKey === 'current' ? '' : windowKey,
          groupBy,
          sort
        }).toString()}`
      : '#';

  const metrics = data?.metrics;
  const empty = data && (metrics?.projects.total ?? 0) === 0;
  const hasFilters = Boolean(status || health || owner || q);
  const filteredEmpty = data && data.lanes.every((lane) => lane.count === 0);

  return (
    <div className="page flex flex-col gap-3">
      <PageHeader
        eyebrow="经营（部门）"
        title="项目组合"
        description={
          <span>
            {data?.department?.name || '部门'} ·{' '}
            {data?.period
              ? !data.period.active
                ? `双周点检将于 ${data.period.start} 开始`
                : `双周点检截至 ${data.period.checkinDue}`
              : '加载中'}
            {' · '}指标与项目详情同源
          </span>
        }
        actions={
          <div className="flex items-center gap-2">
            <button className="btn btn-secondary h-8" onClick={board.reload}>
              <RefreshCw size={13} /> 刷新
            </button>
            <a className={`btn btn-secondary h-8 ${board.error ? 'pointer-events-none opacity-50' : ''}`} href={exportHref('projects')} download>
              <Download size={13} /> 导出 CSV
            </a>
          </div>
        }
      />

      {/* 经营驾驶舱（原 /team/cockpit）本期结论与 21 项指标 CSV：先给结论再看项目明细 */}
      {cockpitSummary}

      {data && (!data.scope.canViewAll || data.scope.dataScope !== 'all') ? (
        <div className="rounded-[8px] border border-[var(--info-100)] bg-[var(--info-50)] px-3 py-2 text-[11.5px] text-[var(--info-700)]">
          {data.scope.note}
        </div>
      ) : null}

      <div className="panel flex flex-wrap items-center gap-2 px-3 py-2.5">
        <Filter size={13} className="text-[var(--ink-400)]" />
        <FilterSelect label="部门" value={String(departmentId || '')} onChange={(value) => update({ departmentId: value })}>
          {departmentOptions.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </FilterSelect>
        <label className="flex items-center gap-1 text-[11.5px] text-[var(--ink-600)]">
          <input type="checkbox" checked={includeSub} onChange={(event) => update({ includeSub: event.target.checked ? '1' : '0' })} />
          含下级
        </label>
        <FilterSelect label="状态" value={status} onChange={(value) => update({ status: value })}>
          <option value="">全部</option>
          <option value="planning">规划中</option>
          <option value="in_progress">进行中</option>
          <option value="on_hold">已暂停</option>
          <option value="completed">已完成</option>
          <option value="aborted">已中止</option>
        </FilterSelect>
        <FilterSelect label="健康" value={health} onChange={(value) => update({ health: value })}>
          <option value="">全部</option>
          <option value="green">健康</option>
          <option value="yellow">关注</option>
          <option value="red">风险</option>
        </FilterSelect>
        <FilterSelect label="时间窗" value={windowKey} onChange={(value) => update({ window: value === 'current' ? '' : value })}>
          <option value="current">当前双周</option>
          <option value="30">近 30 天</option>
          <option value="60">近 60 天</option>
          <option value="90">近 90 天</option>
        </FilterSelect>
        <FilterSelect label="分组" value={groupBy} onChange={(value) => update({ groupBy: value })}>
          <option value="status">按状态</option>
          <option value="owner">按负责人</option>
        </FilterSelect>
        <FilterSelect label="排序" value={sort} onChange={(value) => update({ sort: value })}>
          <option value="attention">按关注度</option>
          <option value="progress">按进度</option>
          <option value="updated">按更新时间</option>
          <option value="name">按名称</option>
        </FilterSelect>
        <label className="flex items-center gap-1 text-[11.5px] text-[var(--ink-600)]">
          <input type="checkbox" checked={mineCheckin} onChange={(event) => update({ mineCheckin: event.target.checked ? '1' : '0' })} />
          只看待点检
        </label>
        <input
          className="h-[26px] w-[110px] rounded-[6px] border border-[var(--line)] bg-[var(--surface)] px-2 text-[12px] outline-none"
          placeholder="负责人"
          value={owner}
          onChange={(event) => update({ owner: event.target.value })}
        />
        <div className="ml-auto flex items-center gap-1 rounded-[7px] border border-[var(--line)] px-2">
          <Search size={12} className="text-[var(--ink-400)]" />
          <input
            className="h-[26px] w-[150px] border-0 bg-transparent text-[12px] outline-none"
            placeholder="项目名 / 编号"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') update({ q: search });
            }}
          />
          {q || status || health || owner || mineCheckin || windowKey !== 'current' ? (
            <button
              className="text-[11px] text-[var(--ink-400)] hover:text-[var(--accent-700)]"
              onClick={() => update({ q: '', status: '', health: '', owner: '', mineCheckin: '0', window: '' })}
            >
              清空
            </button>
          ) : null}
        </div>
      </div>

      {board.loading && !data ? (
        <div className="panel"><LoadingBlock label="加载部门指标…" /></div>
      ) : null}
      {board.error ? (
        /无权|需要部门负责人|不支持部门看板/.test(board.error) ? (
          <div className="panel">
            <EmptyState
              icon={ShieldOff}
              title="没有该部门的查看权限"
              description={board.error}
              action={<Link className="btn btn-secondary" to="/projects">返回项目列表</Link>}
            />
          </div>
        ) : (
          <div className="panel"><ErrorBlock message={board.error} onRetry={board.reload} /></div>
        )
      ) : null}

      {data ? (
        <>
          <div className="grid grid-cols-6 gap-2 max-[1100px]:grid-cols-3 max-[640px]:grid-cols-2">
            <MetricCard label="项目数" value={String(metrics!.projects.total)} hint={`活跃 ${metrics!.projects.active}`} />
            <MetricCard label="按期率" value={pct(metrics!.onTimeRate)} hint="进行中未逾期" tone={metrics!.onTimeRate !== null && metrics!.onTimeRate < 0.8 ? 'warning' : 'neutral'} />
            <MetricCard label="风险项目" value={String(metrics!.risk.red + metrics!.risk.yellow)} hint={`红 ${metrics!.risk.red} · 黄 ${metrics!.risk.yellow}`} tone={metrics!.risk.red ? 'danger' : 'neutral'} />
            <MetricCard label="里程碑达成" value={pct(metrics!.milestones.rate)} hint={`${metrics!.milestones.achieved} 达成 · ${metrics!.milestones.dueSoon} 将到期`} />
            <MetricCard label="点检覆盖率" value={pct(metrics!.checkins.coverage)} hint={`${metrics!.checkins.done}/${metrics!.checkins.total} 已点检`} tone={metrics!.checkins.overdue ? 'warning' : 'neutral'} />
            <MetricCard label="活跃 Issue" value={String(metrics!.issues.active ?? metrics!.issues.open)} hint={`P0/P1 ${metrics!.issues.p0p1} · 待验证 ${metrics!.issues.pendingVerify ?? 0} · 阻塞 ${metrics!.issues.blocking}`} note="口径：open + 进行中 + 重开（含窗口筛选）；驾驶舱「未关闭」为 open + 进行中，不含重开与待验证。" tone={metrics!.issues.p0p1 ? 'danger' : 'neutral'} />
          </div>
          <div className="grid grid-cols-4 gap-2 max-[900px]:grid-cols-2">
            <MetricCard label="平均确认进度" value={metrics!.progress.weighted === null ? '—' : `${metrics!.progress.weighted}%`} hint={`分段 ${metrics!.progress.buckets.join(' / ')}`} note="口径：叶子任务 BAC 加权确认进度；人群 = 当前范围内全部项目（含已完成/已终止），与驾驶舱「平均确认进度」、项目详情同口径。" />
            <MetricCard label="验收积压" value={String(metrics!.acceptance.pending)} hint={`影响 ${metrics!.acceptance.projects} 个项目`} />
            <MetricCard label="任务风险" value={String(metrics!.tasks.overdue + metrics!.tasks.blocked)} hint={`逾期 ${metrics!.tasks.overdue} · 阻塞 ${metrics!.tasks.blocked}`} tone={metrics!.tasks.blocked ? 'warning' : 'neutral'} />
            <MetricCard label="周状态覆盖" value={pct(metrics!.statusUpdate.coverage)} hint={`${metrics!.statusUpdate.done} 个项目已更新`} />
          </div>

          <div className="flex items-center justify-between text-[11px] text-[var(--ink-400)]">
            <span>
              数据截至 {metrics!.freshness ? formatDate(String(metrics!.freshness).slice(0, 10)) : '—'}
              {metrics!.filtered ? ' · 当前为筛选口径' : ' · 部门全量口径'}
            </span>
            <span>
              点检 {metrics!.checkins.periodStart} ~ {metrics!.checkins.periodEnd}
            </span>
          </div>

          {filteredEmpty && hasFilters ? (
            <EmptyState
              icon={Filter}
              title="没有符合条件的项目"
              description="调整筛选或清空搜索后再试。"
              action={
                <button className="btn btn-secondary btn-sm" type="button" onClick={clearFilters}>
                  清空筛选
                </button>
              }
            />
          ) : empty ? (
            <EmptyState icon={CalendarClock} title="本部门还没有项目" description="部门下暂无项目，或项目尚未归属部门。" />
          ) : (
            <div className="flex gap-2 overflow-x-auto pb-2">
              {data.lanes.map((lane) => (
                <section key={lane.key} className="w-[288px] shrink-0 rounded-[10px] border border-[var(--line)] bg-[var(--surface-muted)] p-2">
                  <div className="mb-2 flex items-center justify-between px-1">
                    <h2 className="m-0 text-[12px] font-[650] text-[var(--ink-800)]">{lane.label}</h2>
                    <span className="text-[11px] text-[var(--ink-400)]">{lane.count}</span>
                  </div>
                  <div className="flex flex-col gap-2">
                    {lane.items.map((card) => (
                      <ProjectCard key={card.id} summary={card.summary} onOpen={() => setDrillId(card.id)} />
                    ))}
                    {lane.hasMore ? <div className="py-1 text-center text-[11px] text-[var(--ink-400)]">还有更多，请收窄筛选</div> : null}
                  </div>
                </section>
              ))}
            </div>
          )}

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-2 text-[11px] text-[var(--ink-400)]">
            <span>口径：指标与泳道同源；点检只写快照，不改项目、任务与进度。</span>
            <span className="flex items-center gap-2">
              <a className="hover:text-[var(--accent-600)]" href={exportHref('checkins')}>导出点检</a>
              <a className="hover:text-[var(--accent-600)]" href={exportHref('metrics')}>导出指标</a>
            </span>
          </footer>
        </>
      ) : null}

      {/* 驾驶舱面板（需求 / 软件 / 交付 / 风险）跟在部门泳道之后，作为明细的下钻补充 */}
      {cockpitPanels}

      {drillId && departmentId ? (
        <DrillDrawer
          departmentId={departmentId}
          projectId={drillId}
          includeSub={includeSub}
          onClose={() => setDrillId(null)}
          onChanged={board.reload}
        />
      ) : null}
    </div>
  );
}
