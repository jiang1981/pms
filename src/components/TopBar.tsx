import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bell, Check, Inbox, ListTodo } from 'lucide-react';
import { api } from '../lib/api';
import { refreshInbox, useInbox } from '../lib/inbox';
import { useSession } from '../lib/session';
import { timeAgo } from '../lib/format';
import type { AppNotification, MenuNode } from '../lib/types';

/**
 * 顶栏收件箱（契约 §7.1）：消息从一级菜单降到顶栏。
 * 未读数与待办数分开：未读读通知，待办读 /api/work-items/counts，
 * 两者都不在前端相加，也不合并成「消息 18」。
 */
export default function TopBar() {
  const { menus, features, identity, can } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const inbox = useInbox(identity);
  const workbenchEnabled = features?.workbench !== false && can('workbench:view');

  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [todoCount, setTodoCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const loadNotifications = useCallback(async () => {
    try {
      const data = await api.getNotifications({ limit: 5 });
      setNotifications(data.notifications);
      setUnread(data.unread);
    } catch {
      /* 顶栏失败不阻塞页面，下一轮轮询再试 */
    }
  }, []);

  const loadTodos = useCallback(async () => {
    if (!workbenchEnabled) return;
    try {
      const data = await api.getWorkItemCounts('self');
      setTodoCount(data.counts.total);
    } catch {
      /* 工作台未启用或网络异常时保留上一次计数 */
    }
  }, [workbenchEnabled]);

  const refresh = useCallback(async () => {
    setLoading(true);
    await Promise.all([loadNotifications(), loadTodos()]);
    setLoading(false);
  }, [loadNotifications, loadTodos]);

  useEffect(() => {
    refresh();
  }, [refresh, location.pathname]);

  useEffect(() => {
    const onChange = () => {
      void loadTodos();
      void loadNotifications();
    };
    window.addEventListener('pms:workbench-changed', onChange);
    window.addEventListener('pms:notifications-changed', onChange);
    return () => {
      window.removeEventListener('pms:workbench-changed', onChange);
      window.removeEventListener('pms:notifications-changed', onChange);
    };
  }, [loadTodos, loadNotifications]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 60000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const title = useMemo(() => {
    const flat: MenuNode[] = [];
    const walk = (nodes: MenuNode[]) => {
      nodes.forEach((node) => {
        flat.push(node);
        walk(node.children);
      });
    };
    walk(menus);
    const matched = flat
      .filter((node) => node.path && location.pathname.startsWith(node.path))
      .sort((a, b) => (b.path?.length || 0) - (a.path?.length || 0))[0];
    if (matched?.label) return matched.label;
    // 菜单未下发（例如合并收件箱后消息入口隐藏）时按路由兜底，未知路由回退到工作空间
    if (location.pathname === '/notifications') return '通知中心';
    if (location.pathname === '/workbench') return '我的工作';
    if (location.pathname.startsWith('/upgrade/releases')) return '升级发布';
    if (location.pathname.startsWith('/upgrade/devices')) return '升级设备';
    if (location.pathname.startsWith('/upgrade/coverage')) return '覆盖看板';
    if (location.pathname === '/') return features?.workbench === false ? '工作台' : '我的工作';
    return '工作空间';
  }, [menus, location.pathname, features?.workbench]);

  const openNotification = async (notification: AppNotification) => {
    if (!notification.read) {
      try {
        await api.markNotificationRead(notification.id);
      } catch {
        /* 标记失败仍然跳转，用户不会卡在面板里 */
      }
    }
    setOpen(false);
    await Promise.all([loadNotifications(), loadTodos()]);
    refreshInbox(identity);
    window.dispatchEvent(new Event('pms:notifications-changed'));
    navigate(notification.link || '/notifications');
  };

  const readAll = async () => {
    try {
      await api.markAllNotificationsRead();
      await loadNotifications();
      refreshInbox(identity);
      window.dispatchEvent(new Event('pms:notifications-changed'));
    } catch {
      /* 失败时保留未读，用户可重试 */
    }
  };

  return (
    <div className="app-topbar">
      <div className="app-topbar-title">
        {title === '工作空间' ? (
          <strong>工作空间</strong>
        ) : (
          <>
            <span>工作空间</span>
            <span aria-hidden="true">/</span>
            <strong>{title}</strong>
          </>
        )}
      </div>
      <div className="app-topbar-actions">
        {workbenchEnabled && (
          <Link to="/workbench" className="wb-todo-chip" title="打开我的工作四象限">
            <ListTodo size={14} />
            待办
            <b>{todoCount}</b>
          </Link>
        )}
        <div className="relative" ref={panelRef}>
          <button
            type="button"
            className="inbox-button"
            aria-label={unread ? `收件箱，${unread} 条未读` : '收件箱，全部已读'}
            aria-expanded={open}
            onClick={() => {
              setOpen((value) => !value);
              if (!open) void refresh();
            }}
          >
            <Bell size={16} />
            {unread > 0 && <span className="inbox-badge">{unread > 99 ? '99+' : unread}</span>}
          </button>

          {open && (
            <div className="inbox-panel" role="dialog" aria-label="收件箱">
              <header className="inbox-panel-head">
                <div>
                  <strong>收件箱</strong>
                  <p>消息与待办分开计数，未读不等于要做。</p>
                </div>
                {loading && <span className="ml-auto text-[length:var(--text-meta)] text-[var(--ink-400)]">刷新中…</span>}
              </header>
              <div className="inbox-stats">
                <div className="inbox-stat">
                  <span>未读消息</span>
                  <strong>{unread}</strong>
                </div>
                <div className="inbox-stat">
                  <span>我的待办</span>
                  <strong>{workbenchEnabled ? todoCount : '—'}</strong>
                </div>
              </div>
              {notifications.length ? (
                <ul className="inbox-list">
                  {notifications.map((notification) => (
                    <li key={notification.id}>
                      <button className="inbox-item" onClick={() => void openNotification(notification)}>
                        <span className={`inbox-dot ${notification.read ? '' : 'is-unread'}`} />
                        <span className="inbox-item-copy">
                          <strong>{notification.title}</strong>
                          <em>
                            {notification.kindMeta.label} · {timeAgo(notification.createdAt)}
                            {notification.read ? '' : ' · 未读'}
                          </em>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="m-0 px-[14px] py-3 text-[length:var(--text-meta)] leading-[1.7] text-[var(--ink-500)]">
                  还没有消息。审批、验收、Issue 与点检通知会出现在这里。
                </p>
              )}
              <footer className="inbox-panel-footer">
                <Link className="btn btn-secondary btn-sm" to="/notifications" onClick={() => setOpen(false)}>
                  <Inbox size={14} />
                  全部通知
                </Link>
                {unread > 0 && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={readAll}>
                    <Check size={14} />
                    全部已读
                  </button>
                )}
                <span className="spacer" />
                {inbox && <span className="text-[length:var(--text-meta)] text-[var(--ink-400)]">共 {inbox.total} 条</span>}
              </footer>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
