import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  CalendarRange,
  Download,
  FileText,
  ShieldOff,
  Users
} from 'lucide-react';
import { api } from '../lib/api';
import type { DailyReport, WeeklyReportListItem } from '../lib/types';
import { formatDate, formatDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { WEEKLY_STATUS_META, confirmText } from '../lib/weekly';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Tabs } from '../components/Tabs';
import { PageHeader, EmptyState, ErrorBlock, LoadingBlock } from '../components/ui';
import { useToast } from '../components/Toast';

type View = 'daily' | 'weekly';

function dateStr(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

const STATUS_LABEL: Record<string, string> = {
  submitted: '已提交',
  reviewed: '已审阅',
  locked: '已锁定',
  draft: '草稿'
};

export default function DepartmentReports() {
  const { features, can, actor } = useSession();
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [from, setFrom] = useState(searchParams.get('from') || dateStr());
  const [to, setTo] = useState(searchParams.get('to') || dateStr());
  const [exporting, setExporting] = useState(false);
  const [weeklyExporting, setWeeklyExporting] = useState<number | null>(null);

  const deptDailyEnabled = features?.deptDaily !== false;
  const deptWeeklyEnabled = features?.weekly !== false;
  const canDeptDaily = can('daily:viewDept') && deptDailyEnabled;
  const canDeptWeekly = can('weekly:viewDept') && deptWeeklyEnabled;
  // 两个开关都关时属于「功能未启用」，不能误报成角色没有权限
  const deptViewDisabled = !deptDailyEnabled && !deptWeeklyEnabled;
  // 只有部门周报权限时默认落到周报页签，避免先请求一个 403 的日报汇总
  const view: View =
    searchParams.get('view') === 'weekly' && canDeptWeekly ? 'weekly' : canDeptDaily ? 'daily' : 'weekly';
  // S1.2：与项目组合/健康与负荷共用同一份 URL 部门参数，页头与内容一起跟随所选部门
  const departmentId = Number(searchParams.get('departmentId') || 0) || undefined;
  const includeSub = searchParams.get('includeSub') !== '0';
  const departments = useApi(() => api.getDepartments(), []);
  const requestedDepartmentName = departmentId
    ? (departments.data?.departments || []).find((item) => item.id === departmentId)?.name || ''
    : '';

  const summary = useApi(
    () =>
      view === 'daily'
        ? api.getDepartmentDailySummary({ from, to, departmentId, includeSub })
        : Promise.resolve(null),
    [view, from, to, departmentId, includeSub]
  );
  const daily = useApi(
    () => (view === 'daily' ? api.getDailyReports({ scope: 'department', departmentId, includeSub }) : Promise.resolve(null)),
    [view, departmentId, includeSub]
  );
  const weekly = useApi(
    () =>
      view === 'weekly'
        ? api.getWeeklyReports({ scope: 'department', size: 100, departmentId })
        : Promise.resolve(null),
    [view, departmentId]
  );

  const dailyReports = useMemo(() => {
    const reports = daily.data?.reports ?? [];
    return reports
      .filter((report) => report.reportDate >= from && report.reportDate <= to)
      .sort((a, b) => b.reportDate.localeCompare(a.reportDate) || a.author.localeCompare(b.author, 'zh-Hans-CN'));
  }, [daily.data, from, to]);
  // S2 覆盖率窗口：默认当天；选择更长区间时在字段名里显式标注「近 N 天」
  const dayCount = useMemo(() => {
    const start = new Date(`${from}T00:00:00`).getTime();
    const end = new Date(`${to}T00:00:00`).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 1;
    return Math.round((end - start) / 86400000) + 1;
  }, [from, to]);
  const windowLabel = from === to ? '当天' : `近${dayCount}天`;

  const weeklyItems = weekly.data?.items ?? [];
  // 数据范围为 all 的管理员会跨部门：标题按实际出现过的部门收敛，避免误写成“本部门=综合管理室”
  const departmentNames = new Set(
    [
      ...(daily.data?.reports ?? []).map((report) => report.department?.name || ''),
      ...weeklyItems.map((item) => item.department?.name || '')
    ].filter(Boolean)
  );
  const departmentName =
    requestedDepartmentName ||
    (departmentNames.size > 1
      ? '全部部门'
      : summary.data?.department.name ||
        daily.data?.department?.name ||
        weeklyItems[0]?.department?.name ||
        // 没有数据时按数据范围兜底，避免管理员跨部门被写成「本部门」
        (actor?.dataScope === 'all' ? '全部部门' : '本部门'));

  const setView = (next: View) => {
    const params = new URLSearchParams(searchParams);
    params.set('view', next);
    setSearchParams(params, { replace: true });
  };

  const exportDaily = async () => {
    setExporting(true);
    try {
      await api.exportDepartmentDaily({ from, to, departmentId, includeSub });
      toast('部门日报已导出 CSV');
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setExporting(false);
    }
  };

  const exportWeekly = async (item: WeeklyReportListItem) => {
    setWeeklyExporting(item.id);
    try {
      await api.exportWeeklyReport(item.id, 'md', `${item.projectCode}-${item.periodKey}.md`);
      toast('周报已导出');
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setWeeklyExporting(null);
    }
  };

  if (!canDeptDaily && !canDeptWeekly) {
    return (
      <div className="page">
        <PageHeader eyebrow={<><Users size={13} /> 经营（部门）</>} title="人员与报表" />
        <div className="panel">
          <EmptyState
            icon={ShieldOff}
            title={deptViewDisabled ? '人员与报表未启用' : '当前角色没有人员与报表权限'}
            description={
              deptViewDisabled
                ? '当前环境关闭了 PMS_P3_WEEKLY 与 PMS_P3_DEPT_DAILY；数据仍保留，管理员开启任一开关后可继续查看。'
                : '部门日报需要 daily:viewDept，部门周报需要 weekly:viewDept；请联系系统管理员在角色设置中开放。'
            }
            action={<Link to="/daily-reports" className="btn btn-secondary btn-sm">返回我的日报</Link>}
          />
        </div>
      </div>
    );
  }

  const summaryData = summary.data;
  const people = summaryData?.people ?? [];
  const totals = summaryData?.summary;
  const error = view === 'daily' ? summary.error || daily.error : weekly.error;
  const errorCode = view === 'daily' ? summary.errorCode || daily.errorCode : weekly.errorCode;
  const loading = view === 'daily' ? !summaryData && summary.loading : weekly.loading && !weekly.data;
  // 部门日报关闭时后端只回文案不带 code，这里按文案兜底识别，避免显示成“加载失败”
  const disabled =
    errorCode === 'DAILY_DEPT_DISABLED' ||
    errorCode === 'WEEKLY_DISABLED' ||
    Boolean(error && error.includes('未启用'));

  if (disabled) {
    return (
      <div className="page">
        <PageHeader eyebrow={<><Users size={13} /> 经营（部门）</>} title="人员与报表" />
        <div className="panel">
          <EmptyState
            icon={ShieldOff}
            title={
              errorCode === 'WEEKLY_DISABLED' || (error || '').includes('周报')
                ? '周报功能未启用'
                : '部门日报视图未启用'
            }
            description="当前环境关闭了对应开关；数据仍保留，管理员开启后可继续查看。"
            action={<Link to="/daily-reports" className="btn btn-secondary btn-sm">返回我的日报</Link>}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow={
          <>
            <Users size={13} /> 经营（部门）
          </>
        }
        title="人员与报表"
        description={`${departmentName}全员日报与周报只读视图；用于部门负责人核对日报覆盖与周报确认情况，不替代项目负责人处理。`}
        actions={
          view === 'daily' ? (
            <Button variant="secondary" onClick={() => void exportDaily()} disabled={exporting}>
              <Download size={15} /> {exporting ? '导出中…' : '导出日报 CSV'}
            </Button>
          ) : undefined
        }
      />

      <div className="mb-[16px] flex flex-wrap items-center gap-[10px] rounded-[12px] border border-[var(--accent-100)] bg-[var(--accent-50)] px-[14px] py-[10px] text-[11.5px] text-[color:var(--accent-800)]">
        <ShieldOff size={14} />
        人员与报表只读：可查看{departmentName}全员已提交日报与非草稿周报，不能编辑、确认或审批。
        <span className="ml-auto text-[color:var(--ink-500)]">数据范围由角色 dataScope 决定</span>
      </div>

      <Tabs
        items={[
          ...(canDeptDaily ? [{ key: 'daily' as View, label: '部门日报' }] : []),
          ...(canDeptWeekly ? [{ key: 'weekly' as View, label: '部门周报' }] : [])
        ]}
        value={view}
        onChange={setView}
        ariaLabel="人员与报表切换"
      />

      <div className="panel mb-[14px] flex flex-wrap items-end gap-x-[16px] gap-y-[10px] !rounded-[12px] p-[12px_14px] !shadow-[var(--shadow-sm)]">
        {view === 'daily' ? (
          <>
            <label className="flex flex-col gap-[5px]">
              <span className="text-[11px] font-semibold text-[color:var(--ink-500)]">开始日期</span>
              <input className="input h-[34px] w-[150px]" type="date" value={from} max={to} onChange={(event) => setFrom(event.target.value)} />
            </label>
            <label className="flex flex-col gap-[5px]">
              <span className="text-[11px] font-semibold text-[color:var(--ink-500)]">结束日期</span>
              <input className="input h-[34px] w-[150px]" type="date" value={to} min={from} onChange={(event) => setTo(event.target.value)} />
            </label>
            <span className="text-[11px] text-[color:var(--ink-400)]">
              统计窗口 {from} ~ {to}（{windowLabel}）；应报人 = 启用账号且参与进行中项目，缺报按工作日累计。
            </span>
          </>
        ) : (
          <span className="text-[11px] text-[color:var(--ink-400)]">
            仅显示非草稿周报；草稿由项目负责人补充叙事后再发布。
          </span>
        )}
        <Button
          className="ml-auto"
          size="sm"
          variant="ghost"
          onClick={() => {
            if (view === 'daily') {
              summary.reload();
              daily.reload();
            } else {
              weekly.reload();
            }
          }}
        >
          刷新
        </Button>
      </div>

      {loading ? (
        <div className="panel">
          <LoadingBlock label={view === 'daily' ? '正在加载部门日报…' : '正在加载部门周报…'} />
        </div>
      ) : error ? (
        <ErrorBlock
          message={errorCode || error.includes('失败') ? error : '无法连接服务，请检查网络后重试。'}
          onRetry={view === 'daily' ? summary.reload : weekly.reload}
        />
      ) : view === 'daily' ? (
        <div className="flex flex-col gap-[16px]">
          <div className="grid grid-cols-4 gap-[12px] max-[901px]:grid-cols-2 max-[481px]:gap-[8px]">
            {[
              [`${windowLabel}应报人数`, totals?.people ?? 0, '启用账号且参与进行中项目'],
              [`${windowLabel}提交人次`, totals?.submitted ?? 0, `应报 ${totals?.expectedDays ?? 0} 人次`],
              ['迟报', totals?.late ?? 0, '晚于报告日提交'],
              [`${windowLabel}覆盖率`, `${Math.round((totals?.coverage ?? 0) * 100)}%`, `已交人次 / 应报人次（缺报 ${totals?.missing ?? 0}）`]
            ].map(([label, value, hint]) => (
              <div className="rounded-[13px] border border-[var(--line)] bg-[var(--surface)] p-[13px_15px] shadow-[var(--shadow-sm)]" key={String(label)}>
                <span className="text-[11px] text-[color:var(--ink-500)]">{label}</span>
                <strong className="mt-[2px] block text-[22px] font-[650] leading-[1.15] tracking-[-0.045em] text-[color:var(--ink-950)] [font-family:var(--font-display)]">
                  {value}
                </strong>
                <span className="mt-[2px] block text-[11px] text-[color:var(--ink-400)]">{hint}</span>
              </div>
            ))}
          </div>

          <section className="panel !p-0">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-[20px] py-[14px]">
              <div>
                <h2 className="m-0 text-[15px] font-[650] text-[color:var(--ink-950)]">人员覆盖</h2>
                <p className="m-0 mt-1 text-[11px] text-[color:var(--ink-400)]">{from} ~ {to} · 按应报人统计</p>
              </div>
              <Badge tone="info">{people.length} 人</Badge>
            </div>
            {people.length ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[11.5px]">
                  <thead>
                    <tr className="bg-[var(--surface-soft)] text-left text-[11px] font-semibold text-[color:var(--ink-400)]">
                      {['姓名', '应报', '已交', '迟报', '缺报', '覆盖率', '最近提交'].map((head) => (
                        <th className="whitespace-nowrap border-b border-[var(--line)] px-[16px] py-[9px] font-semibold" key={head}>
                          {head}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {people.map((person) => {
                      const coverage = person.expectedDays ? person.submitted / person.expectedDays : 0;
                      return (
                        <tr className="border-b border-[var(--line)] last:border-b-0" key={person.userId}>
                          <td className="px-[16px] py-[9px] text-[color:var(--ink-800)]">{person.name}</td>
                          <td className="px-[16px] py-[9px] text-[color:var(--ink-600)]">{person.expectedDays}</td>
                          <td className="px-[16px] py-[9px] font-semibold text-[color:var(--ink-800)]">{person.submitted}</td>
                          <td className="px-[16px] py-[9px] text-[color:var(--danger-600)]">{person.late}</td>
                          <td className="px-[16px] py-[9px] text-[color:var(--warning-700)]">{person.missing}</td>
                          <td className="px-[16px] py-[9px] text-[color:var(--ink-600)]">{Math.round(coverage * 100)}%</td>
                          <td className="px-[16px] py-[9px] text-[color:var(--ink-500)]">
                            {person.lastSubmittedAt ? formatDateTime(person.lastSubmittedAt) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState compact icon={Users} title={`${departmentName}暂无应报人员`} description="应报人需为启用账号且至少参与一个进行中的项目。" />
            )}
          </section>

          <section className="panel !p-0">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-[20px] py-[14px]">
              <div>
                <h2 className="m-0 text-[15px] font-[650] text-[color:var(--ink-950)]">日报明细</h2>
                <p className="m-0 mt-1 text-[11px] text-[color:var(--ink-400)]">全部已提交状态；他人草稿不在人员与报表展示</p>
              </div>
              <Badge tone="neutral">{dailyReports.length} 份</Badge>
            </div>
            {dailyReports.length ? (
              <div className="flex flex-col">
                {dailyReports.map((report) => (
                  <DepartmentDailyRow key={report.id} report={report} />
                ))}
              </div>
            ) : (
              <EmptyState
                compact
                icon={FileText}
                title="所选区间没有日报"
                description="调整日期范围，或等待成员提交日报。"
              />
            )}
          </section>
        </div>
      ) : (
        <section className="panel !p-0">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-[20px] py-[14px]">
            <div>
              <h2 className="m-0 text-[15px] font-[650] text-[color:var(--ink-950)]">部门周报</h2>
              <p className="m-0 mt-1 text-[11px] text-[color:var(--ink-400)]">非草稿周报只读；可下钻详情与导出</p>
            </div>
            <Badge tone="neutral">{weeklyItems.length} 份</Badge>
          </div>
          {weeklyItems.length ? (
            <div className="flex flex-col">
              {weeklyItems.map((item) => (
                <div
                  className="grid grid-cols-[120px_minmax(0,1fr)_96px_78px_74px_92px] items-center gap-3 border-b border-[var(--line)] px-[20px] py-[12px] last:border-b-0 hover:bg-[var(--surface-hover)] max-[901px]:grid-cols-1 max-[901px]:gap-[6px]"
                  key={item.id}
                >
                  <div className="grid content-start gap-[2px]">
                    <strong className="text-[11.5px] text-[color:var(--ink-900)]">{item.periodKey}</strong>
                    <span className="text-[11px] text-[color:var(--ink-400)]">{item.periodStart} ~ {item.periodEnd}</span>
                  </div>
                  <div className="min-w-0">
                    <Link to={`/reports/weekly/${item.id}`} className="truncate text-[12.5px] font-semibold text-[color:var(--ink-800)] no-underline hover:text-[color:var(--accent-700)]">
                      {item.projectName}
                    </Link>
                    <p className="m-0 mt-[2px] text-[11px] text-[color:var(--ink-400)]">
                      {item.projectCode || '—'} · {item.department?.name || '未归属部门'}
                    </p>
                  </div>
                  <Badge tone={WEEKLY_STATUS_META[item.status]?.tone || 'neutral'} dot>
                    {WEEKLY_STATUS_META[item.status]?.label || item.status}
                  </Badge>
                  <span className="text-[11px] text-[color:var(--ink-600)]">确认 {confirmText(item.confirmProgress)}</span>
                  <span className={item.objections ? 'text-[11px] text-[color:var(--danger-600)]' : 'text-[11px] text-[color:var(--ink-400)]'}>
                    异议 {item.objections}
                  </span>
                  <div className="flex justify-end gap-[5px] max-[901px]:justify-start">
                    <Button
                      size="sm"
                      variant="ghost"
                      title="导出周报"
                      aria-label={`导出 ${item.projectName} ${item.periodKey} 周报`}
                      disabled={weeklyExporting === item.id}
                      onClick={() => void exportWeekly(item)}
                    >
                      <Download size={12} />
                    </Button>
                    <Button size="sm" variant="secondary" asChild>
                      <Link to={`/reports/weekly/${item.id}`}>
                        查看 <ArrowRight size={12} />
                      </Link>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              compact
              icon={CalendarRange}
              title={`${departmentName}暂无已发布周报`}
              description="周报生成后需由项目负责人发布；草稿不会出现在人员与报表。"
            />
          )}
        </section>
      )}
    </div>
  );
}

function DepartmentDailyRow({ report }: { report: DailyReport }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)_88px_84px_110px] items-center gap-3 border-b border-[var(--line)] px-[20px] py-[11px] last:border-b-0 hover:bg-[var(--surface-hover)] max-[901px]:grid-cols-1 max-[901px]:gap-[5px]">
      <div className="grid content-start gap-[2px]">
        <strong className="text-[11.5px] text-[color:var(--ink-900)]">{formatDate(report.reportDate)}</strong>
        <span className="text-[11px] text-[color:var(--ink-400)]">{report.author}</span>
      </div>
      <div className="min-w-0">
        <Link to={`/daily-reports/${report.id}`} className="line-clamp-1 text-[12px] font-semibold text-[color:var(--ink-800)] no-underline hover:text-[color:var(--accent-700)]">
          {report.summary || '未填写当日进展'}
        </Link>
        <p className="m-0 mt-[2px] line-clamp-1 text-[11px] text-[color:var(--ink-500)]">
          {report.department?.name || '未归属部门'} · {report.itemCount} 项进展 · {report.completedCount} 项完成
        </p>
      </div>
      <span className="inline-flex flex-wrap items-center gap-[5px]">
        <Badge tone={report.status === 'submitted' ? 'success' : 'neutral'}>{STATUS_LABEL[report.status] || report.status}</Badge>
        {report.late ? <Badge tone="warning">迟报</Badge> : null}
        {report.makeupForPeriod ? <Badge tone="info">补交</Badge> : null}
      </span>
      <span className="text-[11px] text-[color:var(--ink-500)]">{report.totalHours ?? 0}h</span>
      <div className="flex justify-end max-[901px]:justify-start">
        <Button size="sm" variant="ghost" asChild>
          <Link to={`/daily-reports/${report.id}`}>
            查看 <ArrowRight size={12} />
          </Link>
        </Button>
      </div>
    </div>
  );
}
