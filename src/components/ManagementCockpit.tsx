import { useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  CalendarDays,
  CircleAlert,
  Download,
  Gauge,
  Inbox,
  Layers,
  ShieldAlert
} from 'lucide-react';
import {
  ISSUE_STATUS_META,
  ISSUE_TYPE_META,
  PRIORITY_META,
  PROJECT_STATUS_META,
  REQUIREMENT_STATUS_META,
  SOFTWARE_STATUS_META,
  assigneeSummary
} from '../lib/constants';
import { formatDate } from '../lib/format';
import { downloadCsv } from '../lib/export';
import { Tabs } from './Tabs';
import type {
  ApprovalResult,
  ChartSlice,
  CockpitApprovalBlock,
  CockpitApprovalItem,
  IssueType,
  ManagementOverview,
  TeamCockpitData,
  Tone
} from '../lib/types';
import { Avatar, Badge, HealthBadge, PriorityBadge } from './ui';
import MetricCard from './ui/MetricCard';
import './cockpit.css';

interface Labeled {
  label: string;
  tone: Tone;
}

const TONE_COLOR: Record<Tone, string> = {
  success: 'var(--accent-500)',
  info: 'var(--info-500)',
  warning: 'var(--warning-500)',
  danger: 'var(--danger-500)',
  neutral: 'var(--ink-300)'
};

const ISSUE_TYPE_META_WITH_TONE: Record<IssueType, Labeled> = {
  risk: { label: ISSUE_TYPE_META.risk.label, tone: 'warning' },
  bug: { label: ISSUE_TYPE_META.bug.label, tone: 'danger' },
  blocker: { label: ISSUE_TYPE_META.blocker.label, tone: 'info' },
  dependency: { label: ISSUE_TYPE_META.dependency.label, tone: 'neutral' }
};

function entryOf<K extends string>(meta: Record<K, Labeled>, key: string): Labeled {
  return (meta as Record<string, Labeled>)[key] || { label: key, tone: 'neutral' };
}

function Donut({
  slices,
  meta,
  size = 128,
  stroke = 15,
  centerValue,
  centerLabel
}: {
  slices: ChartSlice[];
  meta: Record<string, Labeled>;
  size?: number;
  centerValue: string;
  centerLabel: string;
  stroke?: number;
}) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  let consumed = 0;
  return (
    <div className="cockpit-donut" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={centerLabel}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--surface-muted)"
          strokeWidth={stroke}
        />
        {total > 0 &&
          slices.map((slice) => {
            if (!slice.value) return null;
            const fraction = slice.value / total;
            const offset = -consumed * circumference;
            consumed += fraction;
            return (
              <circle
                key={slice.key}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={TONE_COLOR[entryOf(meta, slice.key).tone]}
                strokeWidth={stroke}
                strokeDasharray={`${fraction * circumference} ${circumference - fraction * circumference}`}
                strokeDashoffset={offset}
                transform={`rotate(-90 ${size / 2} ${size / 2})`}
              >
                <title>{`${entryOf(meta, slice.key).label} ${slice.value}`}</title>
              </circle>
            );
          })}
      </svg>
      <div className="cockpit-donut-center">
        <strong>{centerValue}</strong>
        <span>{centerLabel}</span>
      </div>
    </div>
  );
}

function StackBar({ slices, meta }: { slices: ChartSlice[]; meta: Record<string, Labeled> }) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  return (
    <div className="cockpit-stack" role="img" aria-label="分布占比">
      {slices.map((slice) => {
        const filled = Boolean(total && slice.value);
        return (
          <span
            key={slice.key}
            className={filled ? 'cockpit-stack-seg' : 'cockpit-stack-seg is-empty'}
            style={{
              flexGrow: total ? slice.value : 1,
              background: filled ? TONE_COLOR[entryOf(meta, slice.key).tone] : 'var(--surface-muted)'
            }}
            title={`${entryOf(meta, slice.key).label} ${slice.value}`}
          />
        );
      })}
    </div>
  );
}

function Legend({ slices, meta }: { slices: ChartSlice[]; meta: Record<string, Labeled> }) {
  return (
    <ul className="cockpit-legend">
      {slices.map((slice) => (
        <li key={slice.key}>
          <i style={{ background: TONE_COLOR[entryOf(meta, slice.key).tone] }} />
          <span>{entryOf(meta, slice.key).label}</span>
          <strong>{slice.value}</strong>
        </li>
      ))}
    </ul>
  );
}

function MiniBars({ items }: { items: { label: string; value: number; secondary?: number; title?: string }[] }) {
  const max = Math.max(1, ...items.map((item) => item.value + (item.secondary || 0)));
  return (
    <div className="cockpit-bars">
      {items.map((item) => (
        <div className="cockpit-bar-wrap" key={item.label} title={item.title || `${item.label} · ${item.value}`}>
          <div className="cockpit-bar-track">
            {item.secondary ? (
              <span
                className="cockpit-bar-soft"
                style={{ height: `${(item.secondary / max) * 100}%` }}
              />
            ) : null}
            <span
              className="cockpit-bar-fill"
              style={{ height: `${Math.max(item.value ? 5 : 0, (item.value / max) * 100)}%` }}
            />
          </div>
          <em>{item.label}</em>
        </div>
      ))}
    </div>
  );
}

/** S3.1：驾驶舱指标改用共享 MetricCard，口径说明以常驻 ⓘ 呈现，与看板、人员与报表一致 */
function MetricRow({
  items
}: {
  items: { label: string; value: string; danger?: boolean; note?: string }[];
}) {
  return (
    <div className="grid grid-cols-4 gap-[10px] max-[901px]:grid-cols-2">
      {items.map((item) => (
        <MetricCard
          key={item.label}
          variant="plain"
          label={item.label}
          value={item.value}
          tone={item.danger ? 'danger' : 'neutral'}
          note={item.note}
        />
      ))}
    </div>
  );
}

function CockpitCard({
  icon: Icon,
  title,
  description,
  action,
  children
}: {
  icon: typeof Inbox;
  title: string;
  description: string;
  action?: { label: string; onClick: () => void };
  children: React.ReactNode;
}) {
  return (
    <section className="panel cockpit-card">
      <header className="cockpit-head">
        <span className="cockpit-icon">
          <Icon size={15} />
        </span>
        <div>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        {action && (
          <button className="cockpit-link" onClick={action.onClick}>
            {action.label} <ArrowRight size={12} />
          </button>
        )}
      </header>
      <div className="cockpit-card-body">{children}</div>
    </section>
  );
}

/**
 * 本期结论 + 21 项指标 CSV。单独拆出来，便于挂在「经营（部门）· 项目组合」的页首，
 * 让周会要用的结论与指标不必滚到页面底部。
 */
export function CockpitSummary({
  data,
  scope
}: {
  data: ManagementOverview;
  /** S1.2：所选部门口径（与泳道、人员与报表同一 scope），进 CSV 口径行 */
  scope?: TeamCockpitData['scope'];
}) {
  const { projects, tasks, issues, reports, software, delivery } = data;

  /* 顶部先给结论与统计范围 */
  const headline = [
    projects.overdueProjects > 0 ? `${projects.overdueProjects} 个项目逾期` : '',
    issues.critical > 0 ? `${issues.critical} 个严重 Issue` : '',
    tasks.overdue > 0 ? `${tasks.overdue} 项任务逾期` : '',
    reports.missing.length > 0 ? `${reports.missing.length} 人今日未交日报` : ''
  ].filter(Boolean);
  const periodStart = reports.series[0]?.date ?? reports.date;
  const scopeLabel = scope?.department
    ? `${scope.department.name}${scope.includeSub === false ? '' : '（含下级部门）'}`
    : '全部部门';

  const exportSummary = () =>
    downloadCsv(
      `经营指标-${scope?.department ? `${scope.department.name}-` : ''}${reports.date}.csv`,
      [
        { label: '指标', value: (row: { metric: string; value: string | number }) => row.metric },
        { label: '数值', value: (row) => row.value }
      ],
      [
        { metric: '统计部门', value: scopeLabel },
        { metric: '统计范围', value: `${periodStart} 至 ${reports.date}` },
        { metric: '项目完成率', value: `${projects.completionRate}%` },
        { metric: '在途 / 全部项目', value: `${projects.open}/${projects.total}` },
        { metric: '逾期项目', value: projects.overdueProjects },
        { metric: '平均确认进度', value: `${projects.averageProgress}%` },
        { metric: '平均确认进度人群', value: '统计范围内全部项目（含已完成/已终止）' },
        { metric: '任务完成率', value: `${tasks.completionRate}%` },
        { metric: '逾期任务', value: tasks.overdue },
        { metric: '阻塞任务', value: tasks.blocked },
        { metric: '未分配任务', value: tasks.unassigned },
        { metric: '未关闭 Issue', value: issues.active },
        { metric: '严重 Issue', value: issues.critical },
        { metric: '逾期 Issue', value: issues.overdue },
        { metric: '本周新增 Issue', value: issues.newThisWeek },
        { metric: '本周解决 Issue', value: issues.resolvedThisWeek },
        { metric: '今日已交 / 应交日报', value: `${reports.submitted}/${reports.writers}` },
        { metric: '今日未交日报人数', value: reports.missing.length },
        { metric: '今日覆盖率', value: `${reports.coverage}%` },
        { metric: '软件版本总数', value: software.total },
        { metric: '许可告警', value: software.licenseAlerts },
        { metric: '本周写回', value: delivery.weekCheckins },
        { metric: '本周完成任务', value: delivery.weekCompleted },
        { metric: '活跃作者', value: delivery.activeAuthors }
      ]
    );

  return (
    <section className="panel mb-5 flex flex-wrap items-start justify-between gap-4 px-5 py-4 max-[761px]:px-[15px] max-[761px]:py-3.5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--text-meta)] text-[var(--ink-500)]">
          <span>{scopeLabel}</span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1">
            <CalendarDays size={12} aria-hidden="true" />
            统计范围 {formatDate(periodStart)} — {formatDate(reports.date)}
          </span>
          <span aria-hidden="true">·</span>
          <span>日报与 Issue 按近 7 天，其余为当前快照</span>
        </div>
        <p className="mt-1.5 text-[13px] font-semibold leading-[1.6] text-[var(--ink-900)]">
          {headline.length
            ? `本期结论：优先处理${headline.join('、')}。`
            : '本期结论：团队整体按节奏推进，未出现逾期项目与严重 Issue。'}
        </p>
      </div>
      <button className="btn btn-secondary" onClick={exportSummary}>
        <Download size={15} />
        导出指标 CSV
      </button>
    </section>
  );
}

/** 驾驶舱面板：健康与负荷 → 风险 → 交付，挂在项目组合的泳道之后作为下钻与指标补充 */
export function CockpitPanels({
  data,
  riskSlot
}: {
  data: ManagementOverview;
  riskSlot?: ReactNode;
}) {
  const navigate = useNavigate();
  const { requirements, projects, tasks, issues, reports, software, delivery } = data;

  return (
    <>
    <div className="cockpit-section">
      <h2 className="cockpit-section-title">经营总览</h2>
      <div className="cockpit-band">
        <CockpitCard
          icon={Gauge}
          title="项目组合与完成比例"
          description={`在途 ${projects.open} 个 / 共 ${projects.total} 个，逾期项目 ${projects.overdueProjects} 个`}
          action={{ label: '项目视图', onClick: () => navigate('/projects?view=board') }}
        >
          <div className="cockpit-row">
            <Donut
              slices={projects.byStatus}
              meta={PROJECT_STATUS_META}
              centerValue={`${projects.completionRate}%`}
              centerLabel="项目完成率"
            />
            <div className="cockpit-split-side">
              <Legend slices={projects.byStatus} meta={PROJECT_STATUS_META} />
              <p className="cockpit-note">
                平均确认进度 {projects.averageProgress}%：统计范围内全部项目（含已完成/已终止）的叶子任务按 BAC
                加权确认进度，与部门看板、项目详情同一口径；叶子任务完成 {tasks.completionRate}%。
              </p>
            </div>
          </div>
          <div className="cockpit-subtitle">临期与逾期项目</div>
          {projects.pipeline.length === 0 ? (
            <p className="cockpit-empty">没有 14 天内到期或已逾期的项目，交付节奏平稳。</p>
          ) : (
            <div className="cockpit-project-list">
              {projects.pipeline.map((project) => (
                <button key={project.id} onClick={() => navigate(`/projects/${project.id}`)}>
                  <div className="cockpit-project-line">
                    <span className="project-code">{project.code}</span>
                    {project.health.key !== 'delayed' ? <HealthBadge health={project.health} /> : null}
                  </div>
                  <strong>{project.name}</strong>
                  <div className="cockpit-project-meta">
                    <Avatar name={project.owner} size={20} />
                    <span>{project.owner}</span>
                    <em>
                      {project.daysLeft === null
                        ? '未设置截止'
                        : project.daysLeft < 0
                          ? `已逾期 ${Math.abs(project.daysLeft)} 天`
                          : `${formatDate(project.endDate)} 交付 · 剩 ${project.daysLeft} 天`}
                    </em>
                  </div>
                  <div className="cockpit-meter">
                    <span style={{ width: `${project.progress}%` }} />
                  </div>
                </button>
              ))}
            </div>
          )}
        </CockpitCard>

        <CockpitCard
          icon={Activity}
          title="日报覆盖与交付节奏"
          description={`今日 ${reports.submitted}/${reports.writers} 人已提交，近 7 天 ${delivery.weekCheckins} 条进度写回`}
          action={{ label: '日报中心', onClick: () => navigate('/daily-reports') }}
        >
          <div className="cockpit-subtitle">近 7 天日报提交</div>
          <MiniBars
            items={reports.series.map((day) => ({
              label: day.label,
              value: day.submitted,
              secondary: day.drafts,
              title: `${day.label} · 已提交 ${day.submitted} 份 / 草稿 ${day.drafts} 份 / 迟报 ${day.late} 份 · 覆盖率 ${day.coverage}%`
            }))}
          />
          <MetricRow
            items={[
              {
                label: '今日覆盖率',
                value: `${reports.coverage}%`,
                danger: reports.coverage < 60,
                note: '已提交人数 / 应报人数；应报口径与「人员与报表」「团队健康·数据质量」相同，窗口为当天。'
              },
              { label: '今日草稿', value: `${reports.drafts}` },
              { label: '今日迟报', value: `${reports.late}`, danger: reports.late > 0 },
              { label: '本周完成任务', value: `${delivery.weekCompleted}`, note: '本周内完成并写回进度的任务数。' }
            ]}
          />
          <div className="cockpit-subtitle">近 7 天进度写回</div>
          <MiniBars
            items={delivery.days.map((day) => ({
              label: String(new Date(`${day.date}T00:00:00`).getDate()),
              value: day.checkins,
              secondary: day.completed,
              title: `${day.date} · ${day.checkins} 条进度写回，完成 ${day.completed} 项`
            }))}
          />
          <p className="cockpit-note">
            {reports.missing.length
              ? `${reports.missing.length} 人今天还未提交日报：${reports.missing.join('、')}。`
              : '全员今日日报已提交。'}
            应报人 = 所选部门内启用账号且至少参与一个进行中项目；此处按当天统计，应报人规则与「人员与报表」「团队健康·数据质量」相同，统计窗口不同。
          </p>
        </CockpitCard>

      </div>
    </div>

    <div className="cockpit-section">
      <h2 className="cockpit-section-title">风险</h2>
      {riskSlot}
      <div className="cockpit-band">
        <CockpitCard
          icon={Layers}
          title="Issue 数量与分布"
          description={`未关闭 ${issues.active} 个（open + 进行中，不含待验证），逾期 ${issues.overdue} 个，本周新增 ${issues.newThisWeek} 个`}
          action={{ label: 'Issue 管理', onClick: () => navigate('/issues') }}
        >
          <div className="cockpit-subtitle">严重程度（未关闭）</div>
          <StackBar slices={issues.bySeverity} meta={PRIORITY_META} />
          <div className="cockpit-subtitle">类型分布</div>
          <StackBar slices={issues.byType} meta={ISSUE_TYPE_META_WITH_TONE} />
          <div className="cockpit-row">
            <Legend slices={issues.byStatus} meta={ISSUE_STATUS_META} />
            <div className="cockpit-split-side">
              <div className="cockpit-rate">
                <strong>{issues.resolveRate}%</strong>
                <span>整体解决率</span>
              </div>
              <p className="cockpit-note">
                {issues.critical > 0
                  ? `${issues.critical} 个 P0 仍未关闭，建议本周内给出结论。`
                  : '暂无 P0 紧急问题，本周解决 ' + issues.resolvedThisWeek + ' 个。'}
              </p>
            </div>
          </div>
          <div className="cockpit-subtitle">项目热点</div>
          {issues.hotspots.length === 0 ? (
            <p className="cockpit-empty">暂无活跃 Issue。</p>
          ) : (
            <ul className="cockpit-hotspots">
              {issues.hotspots.map((hotspot) => (
                <li key={hotspot.key}>
                  <span>{hotspot.projectName}</span>
                  <em>
                    {hotspot.active} 个在办{hotspot.overdue > 0 ? ` · ${hotspot.overdue} 个逾期` : ''}
                  </em>
                  <i>
                    <b style={{ width: `${Math.min(100, hotspot.active * 25)}%` }} />
                  </i>
                </li>
              ))}
            </ul>
          )}
        </CockpitCard>

      </div>
    </div>

    <div className="cockpit-section">
      <h2 className="cockpit-section-title">交付</h2>
      <div className="cockpit-band">
        <CockpitCard
          icon={Inbox}
          title="需求状态与评审效率"
          description={`共 ${requirements.total} 条需求，转化率反映立项质量`}
          action={{ label: '需求中心', onClick: () => navigate('/requirements') }}
        >
          <StackBar slices={requirements.byStatus} meta={REQUIREMENT_STATUS_META} />
          <div className="cockpit-row">
            <Legend slices={requirements.byStatus} meta={REQUIREMENT_STATUS_META} />
            <div className="cockpit-split-side">
              <div className="cockpit-rate">
                <strong>{requirements.conversionRate}%</strong>
                <span>立项转化率</span>
              </div>
              <p className="cockpit-note">
                本周新增 {requirements.newThisWeek} 条，平均 {requirements.avgReviewDays} 天出评审结论。
              </p>
            </div>
          </div>
          {requirements.stalled.length > 0 && (
            <ul className="cockpit-stalled">
              {requirements.stalled.map((item) => (
                <li key={item.id} onClick={() => navigate(`/requirements/${item.id}`)}>
                  <CircleAlert size={13} className="text-danger" />
                  <span className="project-code">{item.code}</span>
                  <strong>{item.title}</strong>
                  <em>
                    {item.proposer} 提出，评审 {item.waitingDays} 天没有新结论
                  </em>
                </li>
              ))}
            </ul>
          )}
        </CockpitCard>

        <CockpitCard
          icon={ShieldAlert}
          title="工控软件与授权"
          description={`共 ${software.total} 套软件 · ${software.versions} 个在管版本`}
          action={{ label: '软件中心', onClick: () => navigate('/software') }}
        >
          <StackBar slices={software.byStatus} meta={SOFTWARE_STATUS_META} />
          <div className="cockpit-row">
            <Legend slices={software.byStatus} meta={SOFTWARE_STATUS_META} />
            <div className="cockpit-split-side">
              <div className="cockpit-rate">
                <strong className={software.licenseAlerts ? 'text-danger' : ''}>{software.licenseAlerts}</strong>
                <span>授权临期或过期</span>
              </div>
              <p className="cockpit-note">
                {software.licenseAlerts
                  ? `${software.licenseAlerts} 套在用软件的授权临期或已过期，需确认续期或替换方案。`
                  : '在用软件的授权均在有效期内。'}
              </p>
            </div>
          </div>
        </CockpitCard>
      </div>
    </div>
    </>
  );
}

const APPROVAL_KIND_LABEL: Record<CockpitApprovalItem['kind'], string> = {
  requirement: '需求评审',
  reqChange: '需求变更',
  change: '变更审批',
  software: '版本评审'
};

const APPROVAL_RESULT_META: Record<ApprovalResult, { label: string; tone: Tone }> = {
  approved: { label: '已通过', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  withdrawn: { label: '已撤回', tone: 'neutral' }
};

const MY_DECISION_WORD: Record<string, string> = {
  approved: '给出通过',
  rejected: '给出驳回',
  skipped: '选择跳过'
};

/** 只统计本人参与过的审批链路，三种工作台焦点共用 */
export function ApprovalLedger({ approvals }: { approvals: CockpitApprovalBlock }) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<'active' | 'done'>('active');
  const done = approvals.done;
  const myDecided = done.filter((item) => item.myDecision).length;

  return (
    <section className="panel cockpit-panel">
      <header className="cockpit-head">
        <span className="cockpit-icon">
          <Inbox size={15} />
        </span>
        <div>
          <h2>审批台账</h2>
          <p>
            {tab === 'active'
              ? `${approvals.total} 条与你相关 · 待你 ${approvals.mine} 条 · 平均等待 ${approvals.avgWaitingDays} 天` +
                (approvals.blockedOverWeek > 0 ? ` · ${approvals.blockedOverWeek} 条超一周` : '')
              : `${done.length} 条你参与过的已审结 · 其中 ${myDecided} 条由你给出结论`}
          </p>
        </div>
      </header>
      <Tabs
        variant="panel"
        ariaLabel="审批台账视图"
        items={[
          { key: 'active', label: '待审', count: approvals.total },
          { key: 'done', label: '已完成', count: done.length }
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'active' ? (
        approvals.items.length === 0 ? (
          <p className="cockpit-empty pad">
            没有轮到你、也没有你发起或接收的待审条目，流程很干净。
          </p>
        ) : (
          <div className="cockpit-approvals panel-list">
            {approvals.items.map((item) => (
              <button
                key={`${item.kind}-${item.id}`}
                className={item.mine ? 'cockpit-approval is-mine' : 'cockpit-approval'}
                onClick={() => navigate(item.link)}
              >
                <div className="cockpit-approval-top">
                  <span className="cockpit-approval-kind">{APPROVAL_KIND_LABEL[item.kind]}</span>
                  <span className="project-code">{item.code}</span>
                  {item.priority ? <PriorityBadge priority={item.priority} /> : null}
                  {item.mine ? <em className="cockpit-approval-mine">待你审批</em> : null}
                </div>
                <strong>{item.title}</strong>
                <p>
                  {item.applicant} 发起
                  {item.summary
                    ? ` · ${item.summary}`
                    : item.itemCount
                      ? ` · ${item.itemCount} 项改动`
                      : ''}
                  {item.totalNodes
                    ? ` · 当前在「${item.roleLabel}」第 ${item.sequence}/${item.totalNodes} 节点`
                    : ` · ${item.roleLabel}`}
                  {item.reviewers.length ? ` · ${item.reviewers.join('、')}` : ''}
                </p>
                <span className={item.waitingDays >= 7 ? 'cockpit-approval-wait is-long' : 'cockpit-approval-wait'}>
                  已等 {item.waitingDays} 天
                </span>
              </button>
            ))}
          </div>
        )
      ) : done.length === 0 ? (
        <p className="cockpit-empty pad">你参与过的评审都还在途，结束后会留在这里。</p>
      ) : (
        <>
          <div className="cockpit-approvals panel-list">
            {done.map((item) => {
              const meta = APPROVAL_RESULT_META[item.result];
              return (
                <button key={`${item.kind}-${item.id}`} className="cockpit-approval" onClick={() => navigate(item.link)}>
                  <div className="cockpit-approval-top">
                    <span className="cockpit-approval-kind">{APPROVAL_KIND_LABEL[item.kind]}</span>
                    <span className="project-code">{item.code}</span>
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                    {item.priority ? <PriorityBadge priority={item.priority} /> : null}
                    {item.queued ? <em className="cockpit-approval-mine">未轮到你</em> : null}
                  </div>
                  <strong>{item.title}</strong>
                  <p>
                    {item.applicant} 发起
                    {item.summary
                      ? ` · ${item.summary}`
                      : item.itemCount
                        ? ` · ${item.itemCount} 项改动`
                        : ''}
                    {item.myDecision
                      ? ` · 我在「${item.myRoleLabel}」节点${MY_DECISION_WORD[item.myDecision]}`
                      : item.myRoleLabel
                        ? ` · 你被指派在「${item.myRoleLabel}」节点`
                        : ' · 由你发起'}
                    {item.totalNodes ? ` · ${item.decidedCount}/${item.totalNodes} 节点有结论` : ''}
                  </p>
                  <span className="cockpit-approval-wait">
                    {item.durationDays > 0 ? `用时 ${item.durationDays} 天` : '当日审结'}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

export function TaskRiskBoard({ data }: { data: ManagementOverview }) {
  const navigate = useNavigate();
  const tasks = data.tasks;
  return (
    <section className="panel cockpit-panel">
      <header className="cockpit-head">
        <span className="cockpit-icon">
          <Gauge size={15} />
        </span>
        <div>
          <h2>任务逾期与阻塞</h2>
          <p>
            {tasks.total} 项叶子任务 · 完成 {tasks.done} · 逾期 {tasks.overdue} · 阻塞 {tasks.blocked}
          </p>
        </div>
      </header>
      <MetricRow
        items={[
          {
            label: '任务完成率',
            value: `${tasks.completionRate}%`,
            note: '已完成叶子任务 / 叶子任务总数；项目进度按叶子任务 BAC 加权确认进度汇总。'
          },
          {
            label: `逾期任务（${tasks.overdueRate}%）`,
            value: `${tasks.overdue}`,
            danger: tasks.overdue > 0,
            note: '按派生确认进度与截止日判定，已验收或已完成的任务不计入。'
          },
          { label: '进行中', value: `${tasks.inProgress}` },
          {
            label: '未分配',
            value: `${tasks.unassigned}`,
            danger: tasks.unassigned > 0,
            note: '没有责任人的叶子任务。'
          }
        ]}
      />
      {tasks.risks.length === 0 ? (
        <p className="cockpit-empty pad">没有逾期或阻塞任务，团队按节奏推进。</p>
      ) : (
        <div className="cockpit-risks">
          {tasks.risks.map((task) => (
            <button
              key={task.id}
              className="cockpit-risk"
              onClick={() => {
                if (task.projectId) navigate(`/projects/${task.projectId}`);
              }}
            >
              <div className="cockpit-risk-top">
                <strong>{task.title}</strong>
                {task.overdueDays > 0 ? <em className="cockpit-risk-over">逾期 {task.overdueDays} 天</em> : null}
                {task.blocker ? <em className="cockpit-risk-block">阻塞</em> : null}
              </div>
              <div className="cockpit-risk-meta">
                <span>{task.projectCode || task.projectName || '未关联项目'}</span>
                <Avatar name={task.assignee} size={19} />
                <span>{assigneeSummary(task)}</span>
                <em>{task.dueDate ? `应于 ${formatDate(task.dueDate)}` : '未设置截止'}</em>
              </div>
              <div className="cockpit-meter">
                <span style={{ width: `${task.progress}%` }} />
              </div>
              {task.blocker ? <p className="cockpit-risk-note">{task.blocker}</p> : null}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
