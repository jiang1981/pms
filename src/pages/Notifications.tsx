import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight,
  BellRing,
  BookOpenText,
  CheckCheck,
  CircleAlert,
  ClipboardCheck,
  GitCompareArrows,
  Link2,
  MailX,
  OctagonX,
  PauseCircle,
  Play,
  Rocket,
  ShieldAlert,
  ShieldX,
  Undo2
} from 'lucide-react';
import { api } from '../lib/api';
import { refreshInbox } from '../lib/inbox';
import { useApi } from '../hooks/useApi';
import { usePagination } from '../lib/usePagination';
import { Pager } from '../components/Pager';
import { Avatar, Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from '../components/ui';
import { formatShortDateTime, timeAgo } from '../lib/format';
import type { AppNotification } from '../lib/types';
import './notifications.css';

type Filter = 'all' | 'unread';

const KIND_ICON: Record<string, typeof BellRing> = {
  review_todo: ClipboardCheck,
  review_approved: CheckCheck,
  review_rejected: ShieldX,
  req_review_todo: ClipboardCheck,
  req_review_remind: BellRing,
  req_approved: CheckCheck,
  req_rejected: ShieldX,
  change_todo: GitCompareArrows,
  change_approved: CheckCheck,
  change_rejected: ShieldX,
  change_withdrawn: Undo2,
  req_change_todo: GitCompareArrows,
  req_change_approved: CheckCheck,
  req_change_rejected: ShieldX,
  req_change_withdrawn: Undo2,
  req_change_project_todo: Rocket,
  req_change_project_linked: Link2,
  project_started: Rocket,
  project_startup_todo: ClipboardCheck,
  project_startup_rejected: ShieldX,
  project_startup_cancelled: Undo2,
  project_startup_blocked: ShieldAlert,
  project_completed: CheckCheck,
  project_in_progress: Play,
  project_on_hold: PauseCircle,
  project_aborted: OctagonX,
  project_release_hint: Rocket,
  task_assigned: ClipboardCheck,
  issue_assigned: CircleAlert,
  issue_resolved: CheckCheck,
  daily_report_published: BookOpenText
};

function linkLabel(link?: string) {
  if (!link) return '查看详情';
  if (link.startsWith('/software')) return '查看版本';
  if (link.startsWith('/requirements')) return '查看需求';
  if (link.startsWith('/projects')) return '查看项目';
  if (link.startsWith('/issues')) return '查看 Issue';
  if (link.startsWith('/daily-reports')) return '查看日报';
  return '查看详情';
}

export default function Notifications() {
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi(() => api.getNotifications(), []);
  const channels = useApi(() => api.getNotifyChannels(), []);
  const [searchParams] = useSearchParams();
  const initialFilter = searchParams.get('filter');
  const [filter, setFilter] = useState<Filter>(initialFilter === 'unread' ? 'unread' : 'all');
  const [busyId, setBusyId] = useState<number | null>(null);

  const notifications = data?.notifications ?? [];
  const visible = useMemo(() => {
    if (filter === 'unread') return notifications.filter((item) => !item.read);
    return notifications;
  }, [notifications, filter]);
  const paging = usePagination(visible, 10, filter);

  const todoCount = notifications.filter(
    (item) =>
      ['review_todo', 'change_todo', 'req_review_todo', 'req_change_todo', 'task_assigned', 'issue_assigned', 'project_startup_todo'].includes(
        item.kind
      ) && !item.read
  ).length;

  const tabs: { key: Filter; label: string; count: number }[] = [
    { key: 'all', label: '全部通知', count: data?.total ?? 0 },
    { key: 'unread', label: '未读', count: data?.unread ?? 0 }
  ];

  const openNotification = async (notification: AppNotification) => {
    setBusyId(notification.id);
    try {
      if (!notification.read) await api.markNotificationRead(notification.id);
      reload();
      refreshInbox();
      if (notification.link) navigate(notification.link);
    } catch {
      if (notification.link) navigate(notification.link);
    } finally {
      setBusyId(null);
    }
  };

  const markAll = async () => {
    setBusyId(-1);
    try {
      await api.markAllNotificationsRead();
      reload();
      refreshInbox();
    } finally {
      setBusyId(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="page">
        <div className="panel">
          <LoadingBlock label="正在加载通知…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page">
        <ErrorBlock message={error || '通知加载失败'} onRetry={reload} />
      </div>
    );
  }

  return (
    <div className="page notifications-page">
      <PageHeader
        eyebrow={
          <span>
            <BellRing size={12} /> NOTIFICATION CENTER
          </span>
        }
        title="通知中心"
        description="需求评审、版本发布、项目变更、任务分配、Issue 指派与日报提交的消息都会在这里留痕，点击通知可直达对应台账。"
        actions={
          <button className="btn btn-secondary" onClick={markAll} disabled={busyId === -1 || data.unread === 0}>
            <CheckCheck size={15} />
            全部标为已读
          </button>
        }
      />

      <div className="notification-summary">
        <div className="notification-metric">
          <span>未读通知</span>
          <strong>{data.unread}</strong>
          <em>共 {data.total} 条通知</em>
        </div>
        <div className="notification-metric is-todo">
          <span>待我处理的事项</span>
          <strong>{todoCount}</strong>
          <em>评审待办、任务分配与 Issue 指派</em>
        </div>
      </div>

      <div className="panel notification-toolbar">
        <div className="segmented">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={filter === tab.key ? 'active' : ''}
              onClick={() => setFilter(tab.key)}
            >
              {tab.label}
              <span className="count">{tab.count}</span>
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="panel">
          <EmptyState
            compact
            icon={MailX}
            title="这个筛选下还没有通知"
            description="版本评审与项目变更推进后会出现在这里。"
          />
        </div>
      ) : (
        <div className="panel notification-list">
          {paging.items.map((item) => {
            const Icon = KIND_ICON[item.kind] ?? BellRing;
            return (
              <button
                type="button"
                key={item.id}
                className={`notification-item row-bar-${item.read ? 'neutral' : 'success'} ${
                  item.read ? 'is-read' : ''
                }`}
                onClick={() => void openNotification(item)}
                disabled={busyId === item.id}
              >
                <span className={`notification-icon is-${item.kindMeta.tone}`}>
                  <Icon size={15} />
                </span>
                <div className="notification-copy">
                  <div className="notification-top">
                    <strong>{item.title}</strong>
                    <span className={`notification-kind tone-${item.kindMeta.tone}`}>
                      {item.kindMeta.label}
                    </span>
                    <span className="notification-time">{formatShortDateTime(item.createdAt)}</span>
                  </div>
                  <p>{item.body}</p>
                  <div className="notification-foot">
                    <span className="notification-people">
                      <Avatar name={item.sender} size={20} />
                      {item.sender}
                      <em>发给</em>
                      <Avatar name={item.recipient} size={20} />
                      {item.recipient}
                    </span>
                    <span className="notification-action">
                      {linkLabel(item.link)}
                      <ArrowUpRight size={12} />
                    </span>
                    <span className="notification-ago">{timeAgo(item.createdAt)}</span>
                  </div>
                </div>
                {!item.read && <span className="notification-dot" />}
              </button>
            );
          })}
          <Pager state={paging} unit="条通知" sizes={[10, 20, 50]} />
        </div>
      )}

      {channels.data && (
        <div className="notification-channels mt-[14px]">
          <div className="notification-channels-head">
            <strong>通知通道</strong>
            <Badge tone={channels.data.im.configured ? 'success' : 'neutral'}>
              {channels.data.im.configured ? 'IM 已接入' : 'IM 待接入'}
            </Badge>
          </div>
          <div className="channel-chips">
            {channels.data.channels.map((channel) => (
              <span key={channel.key} className={`channel-chip ${channel.ready ? 'is-ready' : ''}`}>
                {channel.label}
                <b>{channel.ready ? '可用' : '待接入'}</b>
              </span>
            ))}
          </div>
          <p>
            IM 通过 webhook 机器人投递，配置 <code>imWebhookUrl</code> 与 <code>imWebhookType</code> 后生效；未配置时站内通知不受影响。
            {channels.data.im.lastDelivery
              ? ` 最近一次投递：${channels.data.im.lastDelivery.ok ? '成功' : '失败'}（${channels.data.im.lastDelivery.status || channels.data.im.lastDelivery.error}）`
              : ''}
          </p>
        </div>
      )}
    </div>
  );
}
