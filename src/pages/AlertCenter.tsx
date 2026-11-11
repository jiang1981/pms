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
import './stage2.css';

type HandleAction = 'handled' | 'accepted' | 'false_positive';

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
              <strong>{summary.red}</strong>
              <span className="metric-note">需当日处理</span>
            </div>
          </div>
          <div className="metric is-static is-warning">
            <span className="metric-icon icon-warning">
              <BellRing size={17} />
            </span>
            <div>
              <span>黄色预警</span>
              <strong>{summary.yellow}</strong>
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
              <strong>24h</strong>
              <span className="metric-note">同对象同规则不重复通知</span>
            </div>
          </div>
        </div>
      )}

      <div className="s2-toolbar">
        <label className="s2-field">
          <span>状态</span>
          <select className="s2-select" value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="open">待处理</option>
            <option value="all">全部</option>
            <option value="handled">已处理</option>
            <option value="accepted">接受风险</option>
            <option value="false_positive">误报</option>
            <option value="resolved">已消除</option>
          </select>
        </label>
        <label className="s2-field">
          <span>级别</span>
          <select className="s2-select" value={level} onChange={(event) => setLevel(event.target.value)}>
            <option value="">全部级别</option>
            <option value="red">红色</option>
            <option value="yellow">黄色</option>
          </select>
        </label>
        <label className="s2-field">
          <span>项目</span>
          <select className="s2-select" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">全部项目</option>
            {(projectData?.projects ?? []).map((project) => (
              <option value={project.id} key={project.id}>
                {project.code} {project.name}
              </option>
            ))}
          </select>
        </label>
        <span className="s2-spacer" />
        <span className="s2-hint">已升级预警在标题前标记「升级」，升级后仍按 24 小时窗口通知。</span>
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
              <div className="s2-row-card" key={alert.id}>
                <div className="s2-row-top">
                  <span className={alert.level === 'red' ? 's2-level s2-level-red' : 's2-level s2-level-yellow'}>
                    {alert.level === 'red' ? '红色' : '黄色'}
                  </span>
                  {alert.escalatedAt && <span className="s2-tag s2-tag-danger">升级</span>}
                  <strong>{alert.title}</strong>
                  <Badge tone={alert.statusMeta.tone} dot>
                    {alert.statusMeta.label}
                  </Badge>
                  <span className="s2-tag s2-tag-neutral">{alert.ruleLabel}</span>
                  {alert.projectCode && (
                    <span className="s2-tag s2-tag-info">
                      {alert.projectCode} {alert.projectName}
                    </span>
                  )}
                  {alert.taskTitle && <span className="s2-tag s2-tag-neutral">{alert.taskTitle}</span>}
                  {alert.memberName && <span className="s2-tag s2-tag-neutral">{alert.memberName}</span>}
                </div>
                <div className="s2-row-reason">{alert.detail}</div>
                <div className="s2-alert-meta">
                  <span>首次触发 {formatDateTime(alert.firstAt)}</span>
                  <span>最近触发 {formatDateTime(alert.lastAt)}</span>
                  <span>已持续 {alert.waitingWorkdays} 个工作日</span>
                  <span>最近通知 {alert.lastNotifiedAt ? formatDateTime(alert.lastNotifiedAt) : '未通知'}</span>
                </div>
                {alert.handleNote && <div className="s2-note">处理记录：{alert.handleNote}</div>}
                {alert.resolvedAt && (
                  <div className="s2-note">条件已消失，于 {formatDateTime(alert.resolvedAt)} 自动消除</div>
                )}
                {alert.handledBy && (
                  <div className="s2-note">
                    由 {alert.handledBy} 于 {formatDateTime(alert.handledAt)} 处理
                  </div>
                )}
                {open && canHandle(alert) && (
                  <div className="s2-row-actions">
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
          className="s2-textarea"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="填写处理记录或理由"
        />
      </Modal>
    </div>
  );
}
