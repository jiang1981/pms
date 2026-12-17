import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock3, RotateCcw, X } from 'lucide-react';
import Drawer from '../Drawer';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { dueText, healthText, sourceLabel, sourceTone } from '../../lib/workbench';
import { formatDateTime } from '../../lib/format';
import type { WorkItem } from '../../lib/types';

/**
 * 待办详情抽屉（契约 §11.1）：
 * 看来源、看“为什么在这里”，操作只做稍后/完成/恢复；审批与验收永远回到来源页。
 */
export default function WorkItemDrawer({
  item,
  readOnly,
  stateEnabled,
  onClose,
  onSnooze,
  onDone,
  onRestore
}: {
  item: WorkItem | null;
  readOnly: boolean;
  stateEnabled: boolean;
  onClose: () => void;
  onSnooze: (item: WorkItem) => void;
  onDone: (item: WorkItem) => void;
  onRestore: (item: WorkItem) => void;
}) {
  return (
    <Drawer
      open={Boolean(item)}
      onClose={onClose}
      width={560}
      title="待办详情"
      footer={
        item ? (
          <div className="wb-drawer-footer">
            <Button asChild variant="primary">
              <Link to={item.href || '/workbench'}>
                <ArrowUpRight size={15} />
                打开来源
              </Link>
            </Button>
            {!readOnly && (
              <>
                <Button variant="secondary" disabled={!stateEnabled} onClick={() => onSnooze(item)}>
                  <Clock3 size={15} />
                  稍后
                </Button>
                {item.actions.includes('done') && (
                  <Button variant="soft" disabled={!stateEnabled} onClick={() => onDone(item)}>
                    <CheckCircle2 size={15} />
                    {doneText(item)}
                  </Button>
                )}
                {(item.quadrantSource === 'manual' || item.rank !== null) && (
                  <Button variant="ghost" disabled={!stateEnabled} onClick={() => onRestore(item)}>
                    <RotateCcw size={15} />
                    恢复自动
                  </Button>
                )}
              </>
            )}
            <span className="spacer" />
            <Button variant="ghost" onClick={onClose}>
              关闭
            </Button>
          </div>
        ) : null
      }
    >
      {item ? (
        <>
          <header className="wb-drawer-head">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-wrap items-center gap-[5px]">
                <Badge tone={sourceTone(item.source)}>{item.typeLabel}</Badge>
                {item.quadrantSource === 'manual' && <Badge tone="info">手动摆位</Badge>}
                {item.reappeared && <Badge tone="warning">重新出现</Badge>}
                {readOnly && <Badge tone="neutral">管理者视图 · 只读</Badge>}
              </div>
              <button type="button" className="wb-icon-btn" aria-label="关闭详情" onClick={onClose}>
                <X size={16} />
              </button>
            </div>
            <h2>{item.title}</h2>
            <p>{item.subtitle || sourceLabel(item.source)}</p>
          </header>

          <div className="wb-drawer-body">
            <section className="wb-drawer-section">
              <h4>为什么在这里</h4>
              <div className="wb-score-grid">
                <div className="wb-score-cell">
                  <span>重要度</span>
                  <strong>{item.importance}</strong>
                </div>
                <div className="wb-score-cell">
                  <span>紧急度</span>
                  <strong>{item.urgency}</strong>
                </div>
                <div className="wb-score-cell">
                  <span>综合分</span>
                  <strong>{item.score}</strong>
                </div>
              </div>
              <div className="wb-reason-list mt-[8px]">
                {item.reasons.length ? (
                  item.reasons.map((reason) => (
                    <Badge key={reason} tone="neutral">
                      {reason}
                    </Badge>
                  ))
                ) : (
                  <span className="text-[length:var(--text-meta)] text-[var(--ink-400)]">按来源与截止时间自动评分。</span>
                )}
              </div>
            </section>

            <section className="wb-drawer-section">
              <h4>来源与上下文</h4>
              <dl className="wb-kv">
                <dt>来源</dt>
                <dd>{item.sources.map((source) => sourceLabel(source)).join(' + ')}</dd>
                <dt>项目</dt>
                <dd>
                  {item.project ? (
                    <Link
                      to={`/projects/${item.project.id}`}
                      className="text-[var(--accent-700)] no-underline hover:underline"
                    >
                      {item.project.code ? `${item.project.code} · ` : ''}
                      {item.project.name}
                      <span className="ml-1 text-[var(--ink-400)]">（{healthText(item.project.health)}）</span>
                    </Link>
                  ) : (
                    '未关联项目'
                  )}
                </dd>
                <dt>负责人</dt>
                <dd>{item.owner || '—'}</dd>
                <dt>我的角色</dt>
                <dd>{roleText(item.actorRole)}</dd>
                <dt>截止</dt>
                <dd className={item.overdueDays > 0 ? 'text-[var(--danger-700)]' : undefined}>
                  {item.dueAt ? `${String(item.dueAt).slice(0, 10)} · ${dueText(item)}` : '无截止时间'}
                </dd>
                <dt>所在象限</dt>
                <dd>{item.quadrantSource === 'manual' ? '手动摆放' : '自动评分'}</dd>
                <dt>最近更新</dt>
                <dd>{formatDateTime(item.updatedAt)}</dd>
              </dl>
            </section>

            {item.state.state !== 'active' ? (
              <section className="wb-drawer-section">
                <h4>个人状态</h4>
                <p className="m-0 text-[12px] leading-[1.7] text-[var(--ink-600)]">
                  {item.state.state === 'snoozed'
                    ? `已稍后至 ${formatDateTime(item.state.snoozedUntil)}`
                    : `已完成于 ${formatDateTime(item.state.doneAt)}`}
                  {item.state.note ? ` · 备注：${item.state.note}` : ''}
                </p>
              </section>
            ) : null}

            {!readOnly && !stateEnabled && (
              <div className="wb-hint">
                <AlertTriangle size={14} />
                <span>状态操作已停用（PMS_P4_STATE=0），当前只能查看四象限与来源。</span>
              </div>
            )}
            {readOnly && (
              <div className="wb-hint">
                <AlertTriangle size={14} />
                <span>管理者视图只读：可以查看范围内的待办，但不能代替成员稍后、完成或移动。</span>
              </div>
            )}
          </div>
        </>
      ) : null}
    </Drawer>
  );
}

function roleText(role: string): string {
  switch (role) {
    case 'assignee':
      return '责任人';
    case 'reviewer':
      return '评审 / 验收人';
    case 'projectOwner':
      return '项目负责人';
    case 'confirmer':
      return '确认人';
    case 'owner':
      return '负责人';
    case 'departmentLead':
      return '部门负责人';
    case 'author':
      return '提报人';
    default:
      return '关注人';
  }
}

function doneText(item: WorkItem): string {
  if (item.source === 'task') return '提交验收';
  if (item.source === 'weekly') return '确认周报';
  if (item.source === 'alert') return '标记已处理';
  return '完成';
}
