import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { BellRing, CheckCheck, Flag, ShieldAlert, Zap } from 'lucide-react';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, Modal, PageHeader, Spinner } from '../components/ui';
import { useToast } from '../components/Toast';
import { useApi } from '../hooks/useApi';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { formatDateTime, todayLabel } from '../lib/format';
import type { Alert } from '../lib/types';
import { Select } from '../components/ui/select';

type HandleAction = 'handled' | 'accepted' | 'false_positive';

const toolbarClass = 'mb-4 flex flex-wrap items-center gap-[10px]';
const fieldClass = 'flex flex-col gap-[4px]';
const fieldLabelClass = 'text-[10px] font-medium text-[color:var(--ink-500)]';
const selectTriggerClass = 'h-[34px]! rounded-[8px]! pl-[10px]! text-[12px]!';
const spacerClass = 'flex-1';
const hintClass = 'text-[10px] leading-[1.6] text-[color:var(--ink-400)]';
const tagClass = 'rounded-[5px] px-[7px] py-[2px] text-[9.5px] font-semibold';
const tagToneClass: Record<string, string> = {
  danger: 'bg-[var(--danger-50)] text-[color:var(--danger-700)]',
  warning: 'bg-[var(--warning-50)] text-[color:var(--warning-700)]',
  info: 'bg-[var(--info-50)] text-[color:var(--info-700)]',
  neutral: 'bg-[var(--surface-muted)] text-[color:var(--ink-600)]'
};
const levelClass =
  "inline-flex items-center gap-[5px] rounded-[999px] px-[8px] py-[2px] text-[9.5px] font-[650] before:block before:h-[6px] before:w-[6px] before:rounded-full before:bg-current before:content-['']";
const levelRedClass = 'bg-[var(--danger-50)] text-[color:var(--danger-700)]';
const levelYellowClass = 'bg-[var(--warning-50)] text-[color:var(--warning-700)]';
const rowCardClass = 'border-b border-[var(--line-soft)] px-[18px] py-[14px] last:border-b-0';
const rowTopClass = 'flex flex-wrap items-center gap-2';
const rowTopStrongClass = 'text-[12.5px] font-[650] text-[color:var(--ink-900)]';
const rowReasonClass = 'mt-2 text-[11px] leading-[1.65] text-[color:var(--ink-700)]';
const alertMetaClass = 'mt-[7px] flex flex-wrap gap-3 text-[10px] text-[color:var(--ink-500)]';
const noteClass =
  'mt-2 rounded-r-[7px] border-l-2 border-[var(--line-strong)] bg-[var(--surface-soft)] px-[10px] py-[7px] text-[10.5px] leading-[1.6] text-[color:var(--ink-600)]';
const rowActionsClass = 'mt-[10px] flex flex-wrap gap-[6px]';
const textareaClass = 'min-h-[68px] resize-y rounded-[8px]! px-[10px] py-[8px]! text-[12px]! leading-[1.6]';

const ACTION_META: Record<HandleAction, { label: string; title: string; hint: string }> = {
  handled: { label: '已处理', title: '标记为已处理', hint: '填写处理措施与结果，预警关闭。' },
  accepted: { label: '接受风险', title: '接受风险', hint: '确认风险在可接受范围，预警转为接受风险状态。' },
  false_positive: { label: '误报', title: '标记为误报', hint: '规则误判时使用，预警不再计入待处理。' }
};

export default function AlertCenter() {
  const { toast } = useToast();
  const { actor, can } = useSession();
  const [searchParams] = useSearchParams();
  const [status, setStatus] = useState(searchParams.get('status') || 'open');
  const [level, setLevel] = useState('');
  const [projectId, setProjectId] = useState(searchParams.get('projectId') || '');
  const [handling, setHandling] = useState<{ alert: Alert; action: HandleAction } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const { data, loading, error, reload } = useApi(
    () => api.getAlerts({ status, level: level || undefined, projectId: projectId || undefined }),
    [status, level, projectId]
  );
  const { data: projectData } = useApi(() => api.getProjects(), []);

  const handle = async () => {
    if (!handling) return;
    setBusy(true);
    try {
      await api.handleAlert(handling.alert.id, { action: handling.action, note: note.trim() });
      toast(`已标记为「${ACTION_META[handling.action].label}」`);
      setHandling(null);
      setNote('');
      reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const runEvaluation = async () => {
    setBusy(true);
    try {
      const result = await api.runAlerts();
      toast(
        `预警评估完成：新建 ${result.created} 条，刷新 ${result.updated} 条，通知 ${result.notified} 条，升级 ${result.escalated} 条，消除 ${result.resolved ?? 0} 条`
      );
      reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const alerts = data?.alerts ?? [];
  const summary = data?.summary;

  /** 与写接口一致：项目预警需要任务维护权限，成员预警只有本人能处理。 */
  const canHandle = (alert: Alert) => {
    if (alert.projectId) return can('project:task');
    if (alert.targetType === 'member') return Boolean(actor) && alert.memberName === actor?.name;
    return false;
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow={todayLabel()}
        title="预警中心"
        description="按规则评估项目健康度：红 / 黄分级、同一对象 24 小时内去重通知、超时未处理自动升级。"
        actions={
          can('system:audit') ? (
            <button className="btn btn-secondary" onClick={runEvaluation} disabled={busy}>
              <Zap size={15} />
              立即评估
            </button>
          ) : undefined
        }
      />

      {summary && (
        <div className="metric-row">
          <div className="metric is-static is-danger">
            <span className="metric-icon icon-danger">
              <ShieldAlert size={17} />
            </span>
            <div>
              <span>红色预警</span>
              <strong className="text-[color:var(--danger-700)]!">{summary.red}</strong>
              <span className="metric-note">需当日处理</span>
            </div>
          </div>
          <div className="metric is-static is-warning">
            <span className="metric-icon icon-warning">
              <BellRing size={17} />
            </span>
            <div>
              <span>黄色预警</span>
              <strong className="text-[color:var(--warning-700)]!">{summary.yellow}</strong>
              <span className="metric-note">按计划跟进</span>
            </div>
          </div>
          <div className="metric is-static">
            <span className="metric-icon icon-neutral">
              <Flag size={17} />
            </span>
            <div>
              <span>待处理</span>
              <strong>{summary.open}</strong>
              <span className="metric-note">含升级前预警</span>
            </div>
          </div>
          <div className="metric is-static is-success">
            <span className="metric-icon icon-success">
              <CheckCheck size={17} />
            </span>
            <div>
              <span>去重窗口</span>
              <strong className="text-[color:var(--accent-600)]!">24h</strong>
              <span className="metric-note">同对象同规则不重复通知</span>
            </div>
          </div>
        </div>
      )}

      <div className={toolbarClass}>
        <label className={fieldClass}>
          <span className={fieldLabelClass}>状态</span>
          <Select
            value={status}
            options={[
              { value: 'open', label: '待处理' },
              { value: 'all', label: '全部' },
              { value: 'handled', label: '已处理' },
              { value: 'accepted', label: '接受风险' },
              { value: 'false_positive', label: '误报' },
              { value: 'resolved', label: '已消除' }
            ]}
            onChange={(value) => setStatus(value)}
            ariaLabel="按状态筛选"
            triggerClassName={selectTriggerClass}
          />
        </label>
        <label className={fieldClass}>
          <span className={fieldLabelClass}>级别</span>
          <Select
            value={level}
            options={[
              { value: '', label: '全部级别' },
              { value: 'red', label: '红色' },
              { value: 'yellow', label: '黄色' }
            ]}
            onChange={(value) => setLevel(value)}
            ariaLabel="按级别筛选"
            triggerClassName={selectTriggerClass}
          />
        </label>
        <label className={fieldClass}>
          <span className={fieldLabelClass}>项目</span>
          <Select
            value={projectId}
            options={[
              { value: '', label: '全部项目' },
              ...(projectData?.projects ?? []).map((project) => ({
                value: String(project.id),
                label: `${project.code} ${project.name}`
              }))
            ]}
            onChange={(value) => setProjectId(value)}
            ariaLabel="按项目筛选"
            triggerClassName={selectTriggerClass}
          />
        </label>
        <span className={spacerClass} />
        <span className={hintClass}>已升级预警在标题前标记「升级」，升级后仍按 24 小时窗口通知。</span>
        <button className="btn btn-ghost btn-sm" onClick={reload}>
          刷新
        </button>
      </div>

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在读取预警…" />
        </div>
      ) : error || !data ? (
        <ErrorBlock message={error || '暂无数据'} onRetry={reload} />
      ) : alerts.length === 0 ? (
        <div className="panel">
          <EmptyState
            title="当前筛选条件下没有预警"
            description="点击「立即评估」按最新快照重跑全部规则。"
            tone="accent"
          />
        </div>
      ) : (
        <div className="panel">
          {alerts.map((alert) => {
            const open = alert.status === 'open' && alert.active !== 0;
            return (
              <div className={rowCardClass} key={alert.id}>
                <div className={rowTopClass}>
                  <span className={alert.level === 'red' ? `${levelClass} ${levelRedClass}` : `${levelClass} ${levelYellowClass}`}>
                    {alert.level === 'red' ? '红色' : '黄色'}
                  </span>
                  {alert.escalatedAt && <span className={`${tagClass} ${tagToneClass.danger}`}>升级</span>}
                  <strong className={rowTopStrongClass}>{alert.title}</strong>
                  <Badge tone={alert.statusMeta.tone} dot>
                    {alert.statusMeta.label}
                  </Badge>
                  <span className={`${tagClass} ${tagToneClass.neutral}`}>{alert.ruleLabel}</span>
                  {alert.projectCode && (
                    <span className={`${tagClass} ${tagToneClass.info}`}>
                      {alert.projectCode} {alert.projectName}
                    </span>
                  )}
                  {alert.taskTitle && <span className={`${tagClass} ${tagToneClass.neutral}`}>{alert.taskTitle}</span>}
                  {alert.memberName && <span className={`${tagClass} ${tagToneClass.neutral}`}>{alert.memberName}</span>}
                </div>
                <div className={rowReasonClass}>{alert.detail}</div>
                <div className={alertMetaClass}>
                  <span>首次触发 {formatDateTime(alert.firstAt)}</span>
                  <span>最近触发 {formatDateTime(alert.lastAt)}</span>
                  <span>已持续 {alert.waitingWorkdays} 个工作日</span>
                  <span>最近通知 {alert.lastNotifiedAt ? formatDateTime(alert.lastNotifiedAt) : '未通知'}</span>
                </div>
                {alert.handleNote && <div className={noteClass}>处理记录：{alert.handleNote}</div>}
                {alert.resolvedAt && (
                  <div className={noteClass}>条件已消失，于 {formatDateTime(alert.resolvedAt)} 自动消除</div>
                )}
                {alert.handledBy && (
                  <div className={noteClass}>
                    由 {alert.handledBy} 于 {formatDateTime(alert.handledAt)} 处理
                  </div>
                )}
                {open && canHandle(alert) && (
                  <div className={rowActionsClass}>
                    {(['handled', 'accepted', 'false_positive'] as HandleAction[]).map((action) => (
                      <button
                        key={action}
                        className={`btn btn-sm ${action === 'handled' ? 'btn-primary' : 'btn-ghost'}`}
                        disabled={busy}
                        onClick={() => {
                          setNote('');
                          setHandling({ alert, action });
                        }}
                      >
                        {ACTION_META[action].label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(handling)}
        onClose={() => setHandling(null)}
        title={handling ? ACTION_META[handling.action].title : ''}
        subtitle={handling ? ACTION_META[handling.action].hint : ''}
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setHandling(null)} disabled={busy}>
              取消
            </button>
            <button className="btn btn-primary" onClick={handle} disabled={busy}>
              {busy && <Spinner size={14} />}
              确认
            </button>
          </>
        }
      >
        <textarea
          className={textareaClass}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="填写处理记录或理由"
        />
      </Modal>
    </div>
  );
}
