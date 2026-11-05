import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  CircleDot,
  Clock3,
  FolderKanban,
  Pencil,
  Play,
  RotateCcw,
  ShieldCheck,
  Trash2
} from 'lucide-react';
import { api } from '../lib/api';
import { ISSUE_STATUS_META, ISSUE_TYPE_META } from '../lib/constants';
import { formatDate, formatDateTime } from '../lib/format';
import type { IssueEvent, IssueStatus } from '../lib/types';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import IssueFormModal from '../components/IssueFormModal';
import IssueNotes from '../components/IssueNotes';
import {
  Avatar,
  ConfirmDialog,
  ErrorBlock,
  IssueStatusBadge,
  IssueTypeBadge,
  LoadingBlock,
  Modal,
  PriorityBadge,
  Spinner
} from '../components/ui';
import { useToast } from '../components/Toast';
import './issues.css';
import '../components/change-timeline.css';

function statusLabel(value: string | null) {
  if (!value) return '未设置';
  return ISSUE_STATUS_META[value as IssueStatus]?.label ?? value;
}

/** 处理记录文案：谁（在卡片头部）+ 做了什么 + 前后状态 */
function issueEventText(event: IssueEvent) {
  switch (event.action) {
    case 'create':
      return '登记了这个 Issue';
    case 'status':
      return `将状态从 ${statusLabel(event.fromValue)} 改为 ${statusLabel(event.toValue)}`;
    case 'owner':
      return `将负责人从 ${event.fromValue || '未指派'} 改为 ${event.toValue || '未指派'}`;
    case 'resolution':
      return '更新了解决说明';
    case 'update':
      return `更新了${event.detail || 'Issue 信息'}`;
    default:
      return event.detail || '更新了 Issue';
  }
}

function dueCopy(dueDate: string | null, daysLeft: number | null, settled: boolean) {
  if (settled) return '已完成闭环';
  if (!dueDate) return '未设置目标解决日期';
  if (daysLeft === null) return formatDate(dueDate, true);
  if (daysLeft < 0) return `已逾期 ${Math.abs(daysLeft)} 天`;
  if (daysLeft === 0) return '今天到期';
  return `剩余 ${daysLeft} 天`;
}

export default function IssueDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi(() => api.getIssue(id!), [id]);
  const { actor, can } = useSession();
  const { toast } = useToast();
  const [editOpen, setEditOpen] = useState(false);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [resolution, setResolution] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState('');

  if (loading && !data) {
    return (
      <div className="page">
        <Link to="/issues" className="back-link">
          <ArrowLeft size={14} /> 返回 Issue 列表
        </Link>
        <div className="panel">
          <LoadingBlock label="正在加载 Issue 详情…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page">
        <Link to="/issues" className="back-link">
          <ArrowLeft size={14} /> 返回 Issue 列表
        </Link>
        <ErrorBlock message={error || 'Issue 不存在'} onRetry={reload} />
      </div>
    );
  }

  const issue = data.issue;
  const events = data.events ?? [];
  // 编辑权收口到提出人；状态流转等协作能力仍按 issue:update 权限判断。
  const isReporter = Boolean(actor && actor.name === issue.reporter);
  const canCollaborate = can('issue:update');
  const isOpen = issue.status === 'open';
  const isInProgress = issue.status === 'in_progress';
  const isResolved = issue.status === 'resolved';
  const isClosed = issue.status === 'closed';
  const isSettled = isResolved || isClosed;
  const typeMeta = ISSUE_TYPE_META[issue.type] || ISSUE_TYPE_META.risk;

  const changeStatus = async (status: IssueStatus, extra?: { resolution?: string }) => {
    setSaving(true);
    setActionError('');
    try {
      await api.updateIssue(issue.id, { status, ...extra });
      toast(
        status === 'in_progress'
          ? 'Issue 已开始处理'
          : status === 'resolved'
            ? 'Issue 已标记为已解决'
            : status === 'closed'
              ? 'Issue 已关闭归档'
              : 'Issue 已重新打开'
      );
      if (status === 'resolved') setResolveOpen(false);
      reload();
    } catch (requestError) {
      setActionError((requestError as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const openResolve = () => {
    setResolution(issue.resolution || '');
    setActionError('');
    setResolveOpen(true);
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.deleteIssue(issue.id);
      toast('Issue 已删除');
      navigate('/issues');
    } catch (requestError) {
      setActionError((requestError as Error).message);
      setDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="page issue-detail-page">
      <Link to="/issues" className="back-link">
        <ArrowLeft size={14} /> 返回 Issue 列表
      </Link>

      <header className="issue-detail-header">
        <div className="issue-detail-heading">
          <div className="issue-detail-tags">
            <span className="requirement-code">{issue.code}</span>
            <IssueTypeBadge type={issue.type} />
            <PriorityBadge priority={issue.severity} />
            <IssueStatusBadge status={issue.status} />
            {issue.isOverdue && <span className="issue-overdue-tag">已逾期</span>}
          </div>
          <h1>{issue.title}</h1>
          <div className="issue-detail-meta">
            {issue.reporter && (
              <>
                <span className="owner-chip">
                  <Avatar name={issue.reporter} size={23} />
                  {issue.reporter} · 提出人
                </span>
                <span className="meta-divider" />
              </>
            )}
            {issue.owner && issue.owner !== issue.reporter && (
              <>
                <span className="owner-chip">
                  <Avatar name={issue.owner} size={23} />
                  {issue.owner} · 负责人
                </span>
                <span className="meta-divider" />
              </>
            )}
            <span>登记于 {formatDate(issue.createdAt.slice(0, 10), true)}</span>
            <span className="meta-divider" />
            <span>更新于 {formatDateTime(issue.updatedAt)}</span>
          </div>
        </div>
        {isReporter && (
          <div className="issue-detail-actions">
            <button className="btn btn-primary" onClick={() => setEditOpen(true)}>
              <Pencil size={15} />
              编辑信息
            </button>
            <button className="btn btn-danger-soft" onClick={() => setDeleteOpen(true)}>
              <Trash2 size={15} />
              删除
            </button>
          </div>
        )}
      </header>

      {!isReporter && (
        <p className="scope-note">
          <ShieldCheck size={13} />
          该 Issue 由 {issue.reporter} 提出，你只能查看；如需调整内容请联系提出人。
        </p>
      )}

      <div className="issue-detail-grid">
        <div className="issue-detail-main">
          <section className="panel issue-paper">
            <div className="paper-section">
              <span className="paper-kicker">01 / 问题描述</span>
              <h2>发生了什么</h2>
              <p className="detail-text pre-line">{issue.description}</p>
            </div>
            <div className="issue-facts">
              <div>
                <span>Issue 类型</span>
                <strong>{typeMeta.label}</strong>
                <em>{typeMeta.description}</em>
              </div>
              <div>
                <span>目标解决日期</span>
                <strong className={issue.isOverdue ? 'text-danger' : ''}>
                  {issue.dueDate ? formatDate(issue.dueDate, true) : '未设置'}
                </strong>
                <em className={issue.isOverdue ? 'text-danger' : ''}>
                  {dueCopy(issue.dueDate, issue.daysLeft, isSettled)}
                </em>
              </div>
              <div>
                <span>严重程度</span>
                <strong>
                  <PriorityBadge priority={issue.severity} />
                </strong>
                <em>
                  {issue.severity === 'P0'
                    ? '需要立即响应'
                    : issue.severity === 'P1'
                      ? '高优先级，尽快处理'
                      : issue.severity === 'P2'
                        ? '常规优先级'
                        : '可排期跟进'}
                </em>
              </div>
            </div>
          </section>

          <section className="panel issue-progress-panel">
            <div className="issue-panel-head">
              <div>
                <span className="paper-kicker">02 / 闭环进度</span>
                <h2>从登记到关闭</h2>
              </div>
              {isSettled && (
                <span className="issue-closed-badge">
                  <ShieldCheck size={13} />
                  {isClosed ? '已归档' : '已解决'}
                </span>
              )}
            </div>
            <div className="issue-process">
              <div className="issue-process-step done">
                <span className="issue-process-dot">
                  <Check size={12} />
                </span>
                <div>
                  <strong>登记问题</strong>
                  <span>{formatDateTime(issue.createdAt)}</span>
                </div>
              </div>
              <div className={`issue-process-connector ${!isOpen ? 'done' : ''}`} />
              <div className={`issue-process-step ${isOpen ? 'current' : 'done'}`}>
                <span className="issue-process-dot">
                  {isOpen ? <CircleDot size={13} /> : <Check size={12} />}
                </span>
                <div>
                  <strong>处理中</strong>
                  <span>
                    {issue.status === 'open'
                      ? '等待负责人开始处理'
                      : isInProgress
                        ? `${issue.owner} 正在推进`
                        : `由 ${issue.owner} 处理`}
                  </span>
                </div>
              </div>
              <div className={`issue-process-connector ${isSettled ? 'done' : ''}`} />
              <div className={`issue-process-step ${isResolved ? 'current' : isClosed ? 'done' : ''}`}>
                <span className="issue-process-dot">
                  {isClosed ? (
                    <Check size={12} />
                  ) : isResolved ? (
                    <CircleDot size={13} />
                  ) : (
                    '3'
                  )}
                </span>
                <div>
                  <strong>闭环归档</strong>
                  <span>
                    {isClosed
                      ? `关闭于 ${formatDateTime(issue.resolvedAt)}`
                      : isResolved
                        ? '已解决，等待关闭归档'
                        : '尚未完成'}
                  </span>
                </div>
              </div>
            </div>
          </section>

          <section className="panel issue-resolution-panel">
            <div className="issue-panel-head">
              <div>
                <span className="paper-kicker">03 / 处理记录</span>
                <h2>动作记录</h2>
              </div>
              {issue.resolvedAt && (
                <span className="issue-resolution-date">
                  <Clock3 size={12} />
                  {formatDateTime(issue.resolvedAt)}
                </span>
              )}
            </div>

            {events.length > 0 ? (
              <ol className="change-tl is-in-panel issue-events">
                {events.map((event) => (
                  <li key={event.id} className="change-tl-node">
                    <span className="change-tl-dot" />
                    <div className="change-tl-body">
                      <div className="change-tl-head">
                        <span className="change-tl-who">
                          <Avatar name={event.actor} size={16} />
                          {event.actor}
                        </span>
                        <span className="change-tl-time">
                          <Clock3 size={11} />
                          {formatDateTime(event.createdAt)}
                        </span>
                      </div>
                      <p className="change-tl-reason">{issueEventText(event)}</p>
                      {event.action === 'resolution' && event.detail && (
                        <p className="issue-event-detail">{event.detail}</p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="issue-events-empty">
                <Clock3 size={13} />
                暂无处理记录；之后的登记、状态流转与信息变更会自动记录在这里。
              </p>
            )}

            <div className="issue-resolution-block">
              <span className="issue-resolution-kicker">解决说明</span>
              {issue.resolution ? (
                <div className="issue-resolution-note">
                  <CheckCircle2 size={18} />
                  <p className="pre-line">{issue.resolution}</p>
                </div>
              ) : (
                <div className="issue-resolution-empty">
                  <span>
                    <ShieldCheck size={18} />
                  </span>
                  <div>
                    <strong>尚未记录解决说明</strong>
                    <p>处理完成后填写原因、方案与验证结果，便于后续回溯和复盘。</p>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>

        <aside className="issue-detail-side">
          <section className="panel issue-action-card">
            <div className="issue-action-head">
              <span className="issue-action-icon">
                <ShieldCheck size={17} />
              </span>
              <div>
                <h2>
                  {isOpen
                    ? '等待开始处理'
                    : isInProgress
                      ? '推动问题闭环'
                      : isResolved
                        ? '等待关闭归档'
                        : 'Issue 已关闭'}
                </h2>
                <p>
                  {isOpen
                    ? '确认问题影响后开始处理，并让目标日期保持可见。'
                    : isInProgress
                      ? '完成处理后记录解决说明，形成可追溯的结论。'
                      : isResolved
                        ? '问题已解决，确认无误后关闭 Issue 完成归档。'
                        : '如需继续跟进，可以重新打开该 Issue。'}
                </p>
              </div>
            </div>

            {actionError && <div className="form-error">{actionError}</div>}

            {canCollaborate && (
            <div className="issue-action-buttons">
              {isOpen && (
                <>
                  <button
                    className="btn btn-primary btn-block"
                    onClick={() => changeStatus('in_progress')}
                    disabled={saving}
                  >
                    {saving ? <Spinner /> : <Play size={14} />}
                    开始处理
                  </button>
                  <button className="btn btn-secondary btn-block" onClick={openResolve} disabled={saving}>
                    <CheckCircle2 size={14} />
                    直接标记解决
                  </button>
                </>
              )}
              {isInProgress && (
                <button className="btn btn-primary btn-block" onClick={openResolve} disabled={saving}>
                  <CheckCircle2 size={14} />
                  标记已解决
                </button>
              )}
              {isResolved && (
                <>
                  <button
                    className="btn btn-primary btn-block"
                    onClick={() => changeStatus('closed')}
                    disabled={saving}
                  >
                    {saving ? <Spinner /> : <Check size={14} />}
                    关闭并归档
                  </button>
                  <button
                    className="btn btn-secondary btn-block"
                    onClick={() => changeStatus('in_progress')}
                    disabled={saving}
                  >
                    <RotateCcw size={14} />
                    重新打开
                  </button>
                </>
              )}
              {isClosed && (
                <button
                  className="btn btn-primary btn-block"
                  onClick={() => changeStatus('in_progress')}
                  disabled={saving}
                >
                  {saving ? <Spinner /> : <RotateCcw size={14} />}
                  重新打开
                </button>
              )}
            </div>
            )}
            {!canCollaborate && (
              <p className="issue-action-tip">当前角色没有处理 Issue 的权限，只能查看；如需推进状态请联系负责人或系统管理员。</p>
            )}
            <p className="issue-action-tip">
              {isSettled
                ? `由 ${issue.owner} 负责跟进，最近更新于 ${formatDate(issue.updatedAt.slice(0, 10))}`
                : `距目标日期${issue.dueDate ? '还有 ' + Math.max(0, issue.daysLeft ?? 0) + ' 天' : '尚未设置'}，请保持同步。`}
            </p>
          </section>

          {issue.projectId && (
            <button
              className="panel issue-project-link"
              onClick={() => navigate(`/projects/${issue.projectId}`)}
            >
              <span className="issue-project-link-icon">
                <FolderKanban size={17} />
              </span>
              <div>
                <em>关联项目</em>
                <strong>
                  {issue.projectCode} · {issue.projectName}
                </strong>
              </div>
              <ArrowRight size={15} />
            </button>
          )}

        </aside>
      </div>

      {/* 备注独立放在页面底部，不进入 tab 或左右栏 */}
      <IssueNotes
        issueId={issue.id}
        notes={data.notes ?? []}
        toast={toast}
        onChanged={reload}
      />

      <IssueFormModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        issue={issue}
        onSaved={() => reload()}
      />

      <Modal
        open={resolveOpen}
        onClose={() => setResolveOpen(false)}
        title="标记为已解决"
        subtitle="记录处理结论，让问题闭环有据可查。"
        width={560}
        footer={
          <>
            <button
              className="btn btn-ghost"
              onClick={() => setResolveOpen(false)}
              disabled={saving}
            >
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => changeStatus('resolved', { resolution })}
              disabled={saving}
            >
              {saving ? <Spinner /> : <CheckCircle2 size={14} />}
              确认解决
            </button>
          </>
        }
      >
        {actionError && <div className="form-error">{actionError}</div>}
        <div className="form-field">
          <span className="field-label">
            解决说明 <em>*</em>
          </span>
          <textarea
            className="textarea"
            rows={5}
            value={resolution}
            onChange={(event) => setResolution(event.target.value)}
            placeholder="说明问题原因、处理方式与验证结果，例如：已补充业务主键校验，回归通过。"
            autoFocus
          />
          <span className="field-hint">解决说明会保留在 Issue 详情中，作为后续复盘依据。</span>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="删除这条 Issue？"
        description={`「${issue.title}」的处理记录会被永久删除，删除后无法恢复。`}
        loading={deleting}
      />
    </div>
  );
}
