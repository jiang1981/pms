import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  GripVertical,
  Inbox,
  Layers,
  ListFilter,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldOff,
  SquareCheckBig,
  X
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type {
  WorkItem,
  WorkItemCounts,
  WorkItemHistoryItem,
  WorkItemSourceStatus,
  WorkbenchPayload,
  WorkbenchQuadrant
} from '../lib/types';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import { PageHeader, EmptyState, ErrorBlock, LoadingBlock, Modal, ConfirmDialog } from '../components/ui';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Select } from '../components/ui/select';
import { Pager } from '../components/Pager';
import WorkItemCard from '../components/workbench/WorkItemCard';
import WorkItemDrawer from '../components/workbench/WorkItemDrawer';
import ApprovalQueue from '../components/ApprovalQueue';
import { cn } from '../lib/utils';
import { todayLabel, formatDateTime } from '../lib/format';
import {
  QUADRANTS,
  QUADRANT_LABEL,
  SNOOZE_PRESETS,
  canDone,
  dueText,
  healthText,
  presetToUntil,
  quadrantByIndex,
  sourceIcon,
  sourceLabel,
  sourceStatusText,
  workbenchErrorText,
  type SnoozePreset
} from '../lib/workbench';

type TabKey = 'active' | 'snoozed' | 'done';
type QuickFilter = '' | 'overdue' | 'today' | 'confirm';
type ListRow = WorkItem | WorkItemHistoryItem;

const TAB_META: { key: TabKey; label: string }[] = [
  { key: 'active', label: '进行中' },
  { key: 'snoozed', label: '已稍后' },
  { key: 'done', label: '已完成' }
];

const QUICK_FILTER_LABEL: Record<Exclude<QuickFilter, ''>, string> = {
  overdue: '只看逾期',
  today: '只看今天到期',
  confirm: '只看待确认'
};

function isActiveItem(row: ListRow): row is WorkItem {
  return 'score' in row;
}

function todayString() {
  return new Date().toISOString().slice(0, 10);
}

function maxSnoozeDate() {
  return new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
}

function notifyWorkbenchChanged() {
  window.dispatchEvent(new Event('pms:workbench-changed'));
}

/** 撤销只清个人状态，不回滚来源动作；三类动作分别说明，避免误解 */
function undoHint(kind: 'snooze' | 'done' | 'move') {
  if (kind === 'done') return '只清除完成标记，不回滚来源动作';
  if (kind === 'move') return '恢复原象限与顺序';
  return '会重新回到四象限';
}

/** 窄屏（≤600px）只读清单：手机端不提供拖拽、稍后、完成 */
function useNarrowReadOnly() {
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 600px)').matches
  );
  useEffect(() => {
    const media = window.matchMedia('(max-width: 600px)');
    const onChange = () => setNarrow(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return narrow;
}

export default function Workbench() {
  const { features, can, actor } = useSession();
  const { toast } = useToast();
  const navigate = useNavigate();
  const narrowReadOnly = useNarrowReadOnly();

  const workbenchEnabled = features?.workbench !== false;
  const stateEnabledFlag = features?.workbenchState !== false;
  const managerEnabled = features?.managerView === true && can('workbench:viewTeam');

  const [scope, setScope] = useState<'self' | 'team' | 'department'>('self');
  const [view, setView] = useState<'quadrants' | 'list'>('quadrants');
  const [tab, setTab] = useState<TabKey>('active');
  const [q, setQ] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [quadrantFilter, setQuadrantFilter] = useState('');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('');
  const [page, setPage] = useState(1);

  const [board, setBoard] = useState<WorkbenchPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code: string | null; message: string } | null>(null);
  const [listRows, setListRows] = useState<ListRow[]>([]);
  const [listTotal, setListTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [listVersion, setListVersion] = useState(0);

  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [exiting, setExiting] = useState<Set<string>>(new Set());
  const [drawerItem, setDrawerItem] = useState<WorkItem | null>(null);

  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropQuadrant, setDropQuadrant] = useState<string | null>(null);
  const [dropBeforeKey, setDropBeforeKey] = useState<string | null>(null);

  const [snoozeTargets, setSnoozeTargets] = useState<WorkItem[] | null>(null);
  const [doneTargets, setDoneTargets] = useState<WorkItem[] | null>(null);
  const [undo, setUndo] = useState<{
    kind: 'snooze' | 'done' | 'move';
    keys: string[];
    label: string;
    crossed?: boolean;
  } | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const scopeRef = useRef(scope);
  const boardRef = useRef(board);
  scopeRef.current = scope;
  boardRef.current = board;

  /** 计数与四象限的唯一数据源：所有徽标都读这一个 payload */
  const loadBoard = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await api.getWorkbench({ scope: scopeRef.current, view: 'quadrants' });
        setBoard(data);
        setError(null);
      } catch (requestError) {
        const apiError = requestError as ApiError;
        setError({
          code: apiError.code ?? null,
          message: apiError.message || '工作台加载失败'
        });
      } finally {
        if (!silent) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    setLoading(true);
    setBoard(null);
    setSelected(new Set());
    setDrawerItem(null);
    setUndo(null);
    setFocusedKey(null);
    loadBoard(false);
  }, [scope, loadBoard]);

  // 60 秒轮询：切页签/切视图不重置计时，页面不可见时跳过
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') loadBoard(true);
    };
    const timer = window.setInterval(tick, 60000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadBoard]);

  const needList = view === 'list' || tab !== 'active';
  useEffect(() => {
    if (!needList) return undefined;
    let active = true;
    setListLoading(true);
    setListError(null);
    const loader =
      tab === 'active'
        ? api.getWorkItems({ size: 200 })
        : tab === 'snoozed'
          ? api.getWorkItems({ state: 'snoozed', size: 200 })
          : api.getWorkItemHistory({ state: 'done', size: 200 });
    loader
      .then((data) => {
        if (!active) return;
        setListRows(data.items as ListRow[]);
        setListTotal(data.total);
      })
      .catch((requestError: ApiError) => {
        if (!active) return;
        setListRows([]);
        setListTotal(0);
        setListError(workbenchErrorText(requestError.code, requestError.message));
      })
      .finally(() => {
        if (active) setListLoading(false);
      });
    return () => {
      active = false;
    };
  }, [needList, tab, listVersion]);

  const counts: WorkItemCounts | null = board?.counts || null;
  const scopeReadOnly = board?.scope.readOnly ?? scope !== 'self';
  const readOnly = scopeReadOnly || narrowReadOnly;
  const stateEnabled = stateEnabledFlag && !readOnly;

  const allItems = useMemo(() => {
    if (!board?.quadrants) return [];
    return board.quadrants.flatMap((quadrant) => quadrant.items);
  }, [board]);

  const activeListItems = useMemo(
    () => (tab === 'active' ? (listRows.filter(isActiveItem) as WorkItem[]) : []),
    [tab, listRows]
  );

  const sourceOptions = useMemo(() => {
    const sources = board?.sources || [];
    return [
      { value: '', label: '全部来源' },
      ...sources.map((source) => ({ value: source.key, label: source.label }))
    ];
  }, [board]);

  const quadrantOptions = useMemo(
    () => [
      { value: '', label: '全部象限' },
      ...QUADRANTS.map((quadrant) => ({ value: quadrant.key, label: quadrant.label }))
    ],
    []
  );

  const filteredRows = useMemo(() => {
    if (tab !== 'active') {
      return (listRows as WorkItemHistoryItem[]).filter((row) => {
        if (sourceFilter && !row.sources.includes(sourceFilter as WorkItem['source'])) return false;
        if (q) {
          const keyword = q.trim().toLowerCase();
          if (keyword && !`${row.title} ${row.subtitle}`.toLowerCase().includes(keyword)) return false;
        }
        return true;
      });
    }
    return activeListItems.filter((item) => {
      if (quadrantFilter && item.quadrant !== quadrantFilter) return false;
      if (sourceFilter && !item.sources.includes(sourceFilter as WorkItem['source'])) return false;
      if (q) {
        const keyword = q.trim().toLowerCase();
        if (keyword && !`${item.title} ${item.subtitle}`.toLowerCase().includes(keyword)) return false;
      }
      if (quickFilter === 'overdue' && item.overdueDays <= 0) return false;
      if (quickFilter === 'today' && String(item.dueAt || '').slice(0, 10) !== todayString()) return false;
      if (quickFilter === 'confirm' && !item.sources.some((source) => source === 'weekly' || source === 'acceptance')) {
        return false;
      }
      return true;
    });
  }, [tab, listRows, activeListItems, sourceFilter, q, quadrantFilter, quickFilter]);

  const pageCount = Math.max(1, Math.ceil(filteredRows.length / 20));
  const currentPage = Math.min(page, pageCount);
  const pagedRows = filteredRows.slice((currentPage - 1) * 20, currentPage * 20);

  useEffect(() => {
    setPage(1);
  }, [tab, q, sourceFilter, quadrantFilter, quickFilter, view]);

  const refreshAll = useCallback(
    async (silent = true) => {
      await loadBoard(silent);
      setListVersion((value) => value + 1);
    },
    [loadBoard]
  );

  const flashExit = useCallback((keys: string[]) => {
    setExiting((prev) => new Set([...prev, ...keys]));
    window.setTimeout(() => {
      setExiting((prev) => {
        const next = new Set(prev);
        keys.forEach((key) => next.delete(key));
        return next;
      });
    }, 260);
  }, []);

  /* ------------------------------ 动作 ------------------------------ */

  const submitSnooze = async (
    targets: WorkItem[],
    input: { preset: SnoozePreset; until?: string; note?: string }
  ) => {
    const keys = targets.map((item) => item.key);
    try {
      if (keys.length === 1) {
        await api.snoozeWorkItem(keys[0], input);
      } else {
        const result = await api.batchWorkItems({
          action: 'snooze',
          keys,
          payload: { ...input }
        });
        if (result.failed.length) {
          toast(
            `已稍后 ${result.succeeded.length} 条，失败 ${result.failed.length} 条：${result.failed[0].message}`,
            'error'
          );
        }
      }
      flashExit(keys);
      setTimeout(() => refreshAll(true), 180);
      notifyWorkbenchChanged();
      setSelected(new Set());
      setDrawerItem(null);
      setUndo({ kind: 'snooze', keys, label: `已稍后 ${keys.length} 条待办` });
      toast(keys.length > 1 ? `已稍后 ${keys.length} 条待办` : '已稍后，到期后自动回到四象限');
    } catch (requestError) {
      const apiError = requestError as ApiError;
      toast(workbenchErrorText(apiError.code, apiError.message), 'error');
      throw requestError;
    }
  };

  const submitDone = async (
    targets: WorkItem[],
    input: { note?: string; evidence?: { type: string; url: string }[] }
  ) => {
    const keys = targets.map((item) => item.key);
    try {
      if (keys.length === 1) {
        await api.doneWorkItem(keys[0], {
          ...input,
          expectedVersion: targets[0].sourceVersion
        });
      } else {
        const result = await api.batchWorkItems({ action: 'done', keys, payload: { ...input } });
        if (result.failed.length) {
          toast(
            `已完成 ${result.succeeded.length} 条，失败 ${result.failed.length} 条：${result.failed[0].message}`,
            'error'
          );
        }
      }
      flashExit(keys);
      setTimeout(() => refreshAll(true), 180);
      notifyWorkbenchChanged();
      setSelected(new Set());
      setDrawerItem(null);
      setUndo({ kind: 'done', keys, label: `已完成 ${keys.length} 条待办` });
      toast(keys.length > 1 ? `已完成 ${keys.length} 条待办` : '已完成，来源动作已同步执行');
    } catch (requestError) {
      const apiError = requestError as ApiError;
      toast(workbenchErrorText(apiError.code, apiError.message), 'error');
      throw requestError;
    }
  };

  const restoreOne = async (item: WorkItem, clear: 'done' | 'snooze' | 'quadrant' | 'rank' | 'all') => {
    try {
      await api.restoreWorkItem(item.key, { clear });
      toast(clear === 'all' ? '已恢复自动排序' : '已恢复待办');
      setDrawerItem(null);
      await refreshAll(true);
      notifyWorkbenchChanged();
    } catch (requestError) {
      const apiError = requestError as ApiError;
      toast(workbenchErrorText(apiError.code, apiError.message), 'error');
    }
  };

  const restoreHistoryRow = async (row: WorkItemHistoryItem) => {
    try {
      await api.restoreWorkItem(row.key, { clear: row.state.state === 'snoozed' ? 'snooze' : 'done' });
      toast('已恢复待办');
      await refreshAll(true);
      notifyWorkbenchChanged();
    } catch (requestError) {
      const apiError = requestError as ApiError;
      toast(workbenchErrorText(apiError.code, apiError.message), 'error');
    }
  };

  const undoLast = async () => {
    if (!undo) return;
    try {
      if (undo.kind === 'move') {
        await api.batchWorkItems({ action: 'restore', keys: undo.keys, payload: { clear: 'rank' } });
        if (undo.crossed && undo.keys[0]) {
          await api.restoreWorkItem(undo.keys[0], { clear: 'quadrant' });
        }
      } else {
        await api.batchWorkItems({
          action: 'restore',
          keys: undo.keys,
          payload: { clear: undo.kind === 'done' ? 'done' : 'snooze' }
        });
      }
      toast(undo.kind === 'done' ? '已清除完成标记，来源动作不会回滚' : undo.kind === 'move' ? '已恢复原象限与顺序' : '已恢复待办');
      setUndo(null);
      await refreshAll(true);
      notifyWorkbenchChanged();
    } catch (requestError) {
      const apiError = requestError as ApiError;
      toast(workbenchErrorText(apiError.code, apiError.message), 'error');
    }
  };

  /* ------------------------------ 拖拽与键盘 ------------------------------ */

  const quadrantItems = useCallback(
    (quadrant: string): WorkItem[] => {
      const source = boardRef.current?.quadrants?.find((group) => group.key === quadrant);
      return source?.items || [];
    },
    []
  );

  const moveItem = async (item: WorkItem, targetQuadrant: string, beforeKey: string | null) => {
    if (!stateEnabled || readOnly) return;
    const target = quadrantItems(targetQuadrant).filter((entry) => entry.key !== item.key);
    let index = beforeKey ? target.findIndex((entry) => entry.key === beforeKey) : target.length;
    if (index < 0) index = target.length;
    const ordered = [...target.slice(0, index), item, ...target.slice(index)];
    const beforeOrder = quadrantItems(item.quadrant).map((entry) => entry.key);
    const nextOrder = item.quadrant === targetQuadrant ? ordered.map((entry) => entry.key) : null;
    if (nextOrder && nextOrder.join('|') === beforeOrder.join('|')) return;
    const crossed = item.quadrant !== targetQuadrant;
    try {
      await Promise.all(
        ordered.map((entry, position) =>
          api.patchWorkItemState(entry.key, {
            ...(entry.key === item.key && crossed ? { quadrant: targetQuadrant as WorkItem['quadrant'] } : {}),
            rank: (position + 1) * 10
          })
        )
      );
      setUndo({
        kind: 'move',
        keys: ordered.map((entry) => entry.key),
        label: crossed ? `已移动到「${QUADRANT_LABEL[targetQuadrant]}」` : '已调整象限内顺序',
        crossed
      });
      await refreshAll(true);
      notifyWorkbenchChanged();
    } catch (requestError) {
      const apiError = requestError as ApiError;
      toast(workbenchErrorText(apiError.code, apiError.message), 'error');
      await refreshAll(true);
    }
  };

  const dropOnQuadrant = async (quadrant: string, beforeKey: string | null) => {
    const key = draggingKey;
    setDraggingKey(null);
    setDropQuadrant(null);
    setDropBeforeKey(null);
    if (!key) return;
    const item = allItems.find((entry) => entry.key === key);
    if (!item) return;
    await moveItem(item, quadrant, beforeKey);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const typing = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')
      );
      if (event.key === '/' && !typing) {
        event.preventDefault();
        setView('list');
        window.setTimeout(() => searchRef.current?.focus(), 0);
        return;
      }
      if (typing || snoozeTargets || doneTargets || drawerItem) return;
      const item = allItems.find((entry) => entry.key === focusedKey);
      if (!item) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        setDrawerItem(item);
        return;
      }
      if (event.key === 's' || event.key === 'S') {
        event.preventDefault();
        if (!stateEnabled) return;
        setSnoozeTargets([item]);
        return;
      }
      if (event.key === 'd' || event.key === 'D') {
        event.preventDefault();
        if (!stateEnabled) return;
        if (!canDone(item)) {
          toast('该来源需要打开详情处理，工作台不代替审批与验收', 'info');
          return;
        }
        setDoneTargets([item]);
        return;
      }
      if (['1', '2', '3', '4'].includes(event.key)) {
        event.preventDefault();
        if (!stateEnabled) return;
        const quadrant = quadrantByIndex(Number(event.key) - 1);
        if (quadrant) void moveItem(item, quadrant, null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  /* ------------------------------ 渲染辅助 ------------------------------ */

  const toggleSelect = (item: WorkItem) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(item.key)) next.delete(item.key);
      else next.add(item.key);
      return next;
    });
  };

  const selectedItems = useMemo(
    () => [...selected].map((key) => allItems.find((item) => item.key === key)).filter(Boolean) as WorkItem[],
    [selected, allItems]
  );

  const openList = (next: { tab?: TabKey; quick?: QuickFilter; quadrant?: string; source?: string }) => {
    setView('list');
    setTab(next.tab || 'active');
    setQuickFilter(next.quick || '');
    setQuadrantFilter(next.quadrant || '');
    setSourceFilter(next.source || '');
  };

  if (!workbenchEnabled) {
    return (
      <div className="page wb-page">
        <EmptyState
          icon={Inbox}
          title="我的工作未启用"
          description="当前环境关闭了工作台开关，已保留旧工作台与全部历史数据。"
          action={
            <Link className="btn btn-secondary" to="/">
              回到旧工作台
            </Link>
          }
        />
      </div>
    );
  }

  if (error && !board) {
    if (error.code === 'WORKBENCH_DISABLED') {
      return (
        <div className="page wb-page">
          <EmptyState
            icon={ShieldOff}
            title="工作台未启用"
            description="服务端开关 PMS_P4_WORKBENCH=0，当前环境回退到旧工作台。"
            action={
              <Link className="btn btn-secondary" to="/">
                回到旧工作台
              </Link>
            }
          />
        </div>
      );
    }
    if (error.code === 'WORKBENCH_SCOPE_FORBIDDEN') {
      return (
        <div className="page wb-page">
          <EmptyState
            icon={ShieldOff}
            title="不能查看该范围"
            description="当前角色没有团队工作台权限，或数据范围只覆盖本人。"
            action={
              <Button variant="secondary" onClick={() => setScope('self')}>
                回到「我的」
              </Button>
            }
          />
        </div>
      );
    }
    return (
      <div className="page wb-page">
        <ErrorBlock message={workbenchErrorText(error.code, error.message)} onRetry={() => loadBoard(false)} />
      </div>
    );
  }

  return (
    <div className="page wb-page">
      <PageHeader
        eyebrow={`我的工作 · ${todayLabel()}`}
        title="我的工作"
        description={
          readOnly
            ? `按来源与截止自动评分；${scopeReadOnly ? '管理者视图为只读，' : '移动端为只读清单，'}只能查看与打开来源，稍后、完成与拖拽已停用。`
            : '先做重要的，再做紧急的；计数、象限与来源筛选都读同一份服务端聚合。快捷键：1–4 移动、S 稍后、D 完成、Enter 打开、/ 搜索。'
        }
        actions={
          <div className="wb-toolbar">
            {managerEnabled && (
              <div className="wb-scope-switch" role="group" aria-label="查看范围">
                {[
                  { key: 'self', label: '我的' },
                  { key: 'team', label: '本团队' },
                  { key: 'department', label: '本部门' }
                ].map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    aria-pressed={scope === option.key}
                    onClick={() => setScope(option.key as typeof scope)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            )}
            <div className="segmented" role="group" aria-label="视图切换">
              <button
                type="button"
                className={view === 'quadrants' ? 'active' : undefined}
                aria-pressed={view === 'quadrants'}
                onClick={() => {
                  setView('quadrants');
                  setTab('active');
                }}
              >
                四象限
              </button>
              <button
                type="button"
                className={view === 'list' ? 'active' : undefined}
                aria-pressed={view === 'list'}
                onClick={() => setView('list')}
              >
                列表
              </button>
            </div>
            <Button variant="secondary" size="sm" onClick={() => refreshAll(false)}>
              <RefreshCw size={14} className={loading ? 'spin' : undefined} />
              刷新
            </Button>
          </div>
        }
      />

      {narrowReadOnly && (
        <div className="wb-mobile-note">
          <ShieldOff size={14} />
          <span>移动端提供只读清单：可以查看与打开来源，稍后、完成与拖拽请在桌面端操作。</span>
        </div>
      )}

      {scopeReadOnly && (
        <div className="wb-hint mb-3">
          <ShieldOff size={14} />
          <span>
            管理者视图 · 只读：可以查看「{board?.scope.label || '团队'}」范围内的待办，但不能代替成员稍后、完成或移动。
          </span>
        </div>
      )}

      {error && board && (
        <div className="wb-hint mb-3">
          <AlertTriangle size={14} />
          <span>
            {workbenchErrorText(error.code, error.message)}
            <button className="ml-2 underline" onClick={() => loadBoard(true)}>
              重试
            </button>
          </span>
        </div>
      )}

      {/* S0-5：基线变更与临时任务的审批入口（二级入口，主入口在经营（部门）→ 待我审批） */}
      <ApprovalQueue secondary />

      {!counts ? (
        <BoardSkeleton />
      ) : (
        <>
          <CountStrip
            counts={counts}
            quick={quickFilter}
            onPick={(next) => openList({ quick: next })}
          />

          <SourceStrip
            sources={board?.sources || []}
            active={sourceFilter}
            total={counts.total}
            onPick={(source) => openList({ source })}
          />

          {view === 'quadrants' && tab === 'active' ? (
            <div className="wb-quadrant-grid">
              {QUADRANTS.map((quadrant) => (
                <QuadrantColumn
                  key={quadrant.key}
                  quadrant={quadrant}
                  group={board?.quadrants?.find((entry) => entry.key === quadrant.key)}
                  selected={selected}
                  focusedKey={focusedKey}
                  selectable={!readOnly && stateEnabled}
                  draggable={stateEnabled}
                  exiting={exiting}
                  dropTarget={dropQuadrant === quadrant.key}
                  dropBeforeKey={dropQuadrant === quadrant.key ? dropBeforeKey : null}
                  readOnly={readOnly}
                  stateEnabled={stateEnabled}
                  onFocus={setFocusedKey}
                  onOpen={setDrawerItem}
                  onToggleSelect={toggleSelect}
                  onSnooze={(item) => setSnoozeTargets([item])}
                  onDone={(item) => setDoneTargets([item])}
                  onRestore={(item) => restoreOne(item, 'all')}
                  onViewAll={() => openList({ quadrant: quadrant.key })}
                  onDragStart={setDraggingKey}
                  onDragEnd={() => {
                    setDraggingKey(null);
                    setDropQuadrant(null);
                    setDropBeforeKey(null);
                  }}
                  onDragOverQuadrant={setDropQuadrant}
                  onDragOverCard={(key) => {
                    setDropQuadrant(quadrant.key);
                    setDropBeforeKey(key);
                  }}
                  onDrop={(beforeKey) => void dropOnQuadrant(quadrant.key, beforeKey)}
                />
              ))}
            </div>
          ) : (
            <ListPanel
              tab={tab}
              onTab={setTab}
              rows={pagedRows}
              total={filteredRows.length}
              truncated={listTotal > 200}
              loading={listLoading}
              error={listError}
              source={sourceFilter}
              sourceOptions={sourceOptions}
              quadrant={quadrantFilter}
              quadrantOptions={quadrantOptions}
              quick={quickFilter}
              q={q}
              searchRef={searchRef}
              selected={selected}
              readOnly={readOnly}
              stateEnabled={stateEnabled}
              onQuery={(value) => setQ(value)}
              onSource={(value) => setSourceFilter(value)}
              onQuadrant={(value) => setQuadrantFilter(value)}
              onClearQuick={() => setQuickFilter('')}
              onToggleSelect={toggleSelect}
              onOpenActive={setDrawerItem}
              onSnooze={(item) => setSnoozeTargets([item])}
              onDone={(item) => setDoneTargets([item])}
              onRestore={restoreHistoryRow}
              page={currentPage}
              pageCount={pageCount}
              onPage={setPage}
              onRetry={() => setListVersion((value) => value + 1)}
              onEmptyAction={() => navigate('/daily-reports')}
            />
          )}
        </>
      )}

      <WorkItemDrawer
        item={drawerItem}
        readOnly={readOnly}
        stateEnabled={stateEnabled}
        onClose={() => setDrawerItem(null)}
        onSnooze={(item) => setSnoozeTargets([item])}
        onDone={(item) => setDoneTargets([item])}
        onRestore={(item) => restoreOne(item, 'all')}
      />

      {snoozeTargets && (
        <SnoozeDialog
          targets={snoozeTargets}
          onClose={() => setSnoozeTargets(null)}
          onSubmit={async (input) => {
            await submitSnooze(snoozeTargets, input);
            setSnoozeTargets(null);
          }}
        />
      )}

      {doneTargets && (
        <DoneDialog
          targets={doneTargets}
          onClose={() => setDoneTargets(null)}
          onSubmit={async (input) => {
            await submitDone(doneTargets, input);
            setDoneTargets(null);
          }}
        />
      )}

      {selectedItems.length > 0 &&
        !readOnly &&
        stateEnabled &&
        createPortal(
          <div className="wb-batch-bar" role="region" aria-label="批量操作">
            <SquareCheckBig size={16} />
            <strong>已选 {selectedItems.length} 条</strong>
            <em>批量操作会上报审计</em>
            <Button size="sm" variant="secondary" onClick={() => setSnoozeTargets(selectedItems)}>
              稍后
            </Button>
            <Button
              size="sm"
              variant="soft"
              disabled={!selectedItems.every((item) => canDone(item))}
              title={
                selectedItems.every((item) => canDone(item))
                  ? '批量完成'
                  : '含审批/验收/问题等来源，需要打开详情逐条处理'
              }
              onClick={() => setDoneTargets(selectedItems)}
            >
              完成
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              取消选择
            </Button>
          </div>,
          document.body
        )}

      {undo &&
        createPortal(
          <div className="wb-undo-bar" role="status">
            <CheckCircle2 size={15} />
            <strong>{undo.label}</strong>
            <em>{undoHint(undo.kind)}</em>
            <Button size="sm" variant="secondary" onClick={undoLast}>
              撤销
            </Button>
            <button className="wb-icon-btn" aria-label="关闭撤销提示" onClick={() => setUndo(null)}>
              <X size={14} />
            </button>
          </div>,
          document.body
        )}
    </div>
  );
}

/* ------------------------------ 区块组件 ------------------------------ */

function BoardSkeleton() {
  return (
    <>
      <div className="wb-count-strip">
        {[0, 1, 2, 3].map((index) => (
          <div className="wb-skeleton" key={index}>
            <div className="wb-skeleton-line w-40" />
            <div className="wb-skeleton-line w-70" />
          </div>
        ))}
      </div>
      <div className="wb-quadrant-grid">
        {[0, 1, 2, 3].map((index) => (
          <div className="wb-skeleton" key={index}>
            <div className="wb-skeleton-line w-40" />
            <div className="wb-skeleton-line" />
            <div className="wb-skeleton-line w-70" />
            <div className="wb-skeleton-line" />
          </div>
        ))}
      </div>
    </>
  );
}

function CountStrip({
  counts,
  quick,
  onPick
}: {
  counts: WorkItemCounts;
  quick: QuickFilter;
  onPick: (next: QuickFilter) => void;
}) {
  const confirmCount = (counts.bySource.weekly || 0) + (counts.bySource.acceptance || 0);
  const cards: {
    key: QuickFilter;
    label: string;
    value: number;
    hint: string;
    icon: typeof Layers;
    tone: string;
  }[] = [
    {
      key: '',
      label: '待办总数',
      value: counts.total,
      hint: `已稍后 ${counts.snoozed} · 今日完成 ${counts.doneToday}`,
      icon: Layers,
      tone: 'accent'
    },
    {
      key: 'overdue',
      label: '已逾期',
      value: counts.overdue,
      hint: '需要优先处理',
      icon: AlertTriangle,
      tone: 'danger'
    },
    {
      key: 'today',
      label: '今天到期',
      value: counts.dueToday,
      hint: '今天必须处理',
      icon: CalendarClock,
      tone: 'warning'
    },
    {
      key: 'confirm',
      label: '待我确认',
      value: confirmCount,
      hint: '周报确认与任务验收',
      icon: ClipboardCheck,
      tone: 'accent'
    }
  ];
  return (
    <div className="wb-count-strip">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <button
            key={card.label}
            type="button"
            className={`wb-count tone-${card.tone}`}
            aria-pressed={quick === card.key}
            onClick={() => onPick(card.key)}
          >
            <span className="wb-count-icon">
              <Icon size={17} />
            </span>
            <span className="wb-count-copy">
              <span>{card.label}</span>
              <strong>{card.value}</strong>
              <em>{card.hint}</em>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function SourceStrip({
  sources,
  active,
  total,
  onPick
}: {
  sources: WorkItemSourceStatus[];
  active: string;
  total: number;
  onPick: (source: string) => void;
}) {
  return (
    <div className="wb-source-strip" aria-label="待办来源">
      <button
        type="button"
        className={cn('wb-source-chip', !active && 'is-active')}
        onClick={() => onPick('')}
      >
        全部来源 <b>{total}</b>
      </button>
      {sources.map((source) => {
        const Icon = sourceIcon(source.key);
        const disabled = source.status === 'disabled';
        const isError = source.status === 'error';
        return (
          <button
            key={source.key}
            type="button"
            className={cn(
              'wb-source-chip',
              active === source.key && 'is-active',
              isError && 'is-error',
              disabled && 'is-disabled'
            )}
            title={isError ? `${source.label}：${source.error || '暂不可用'}` : `${source.label}：${sourceStatusText(source)}`}
            disabled={disabled}
            onClick={() => onPick(source.key)}
          >
            <Icon size={13} />
            {source.label}
            {disabled ? <em className="not-italic">未启用</em> : isError ? <em className="not-italic">异常</em> : <b>{source.count}</b>}
          </button>
        );
      })}
    </div>
  );
}

function QuadrantColumn({
  quadrant,
  group,
  selected,
  focusedKey,
  selectable,
  draggable,
  exiting,
  dropTarget,
  dropBeforeKey,
  readOnly,
  stateEnabled,
  onFocus,
  onOpen,
  onToggleSelect,
  onSnooze,
  onDone,
  onRestore,
  onViewAll,
  onDragStart,
  onDragEnd,
  onDragOverQuadrant,
  onDragOverCard,
  onDrop
}: {
  quadrant: (typeof QUADRANTS)[number];
  group: WorkbenchQuadrant | undefined;
  selected: Set<string>;
  focusedKey: string | null;
  selectable: boolean;
  draggable: boolean;
  exiting: Set<string>;
  dropTarget: boolean;
  dropBeforeKey: string | null;
  readOnly: boolean;
  stateEnabled: boolean;
  onFocus: (key: string) => void;
  onOpen: (item: WorkItem) => void;
  onToggleSelect: (item: WorkItem) => void;
  onSnooze: (item: WorkItem) => void;
  onDone: (item: WorkItem) => void;
  onRestore: (item: WorkItem) => void;
  onViewAll: () => void;
  onDragStart: (key: string) => void;
  onDragEnd: () => void;
  onDragOverQuadrant: (quadrant: string | null) => void;
  onDragOverCard: (key: string | null) => void;
  onDrop: (beforeKey: string | null) => void;
}) {
  const items = group?.items || [];
  return (
    <section
      className={cn('wb-quadrant', dropTarget && 'is-drop-target')}
      data-quadrant={quadrant.key}
      onDragOver={(event) => {
        if (!draggable) return;
        event.preventDefault();
        onDragOverQuadrant(quadrant.key);
        onDragOverCard(null);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node)) return;
        onDragOverQuadrant(null);
        onDragOverCard(null);
      }}
      onDrop={(event) => {
        if (!draggable) return;
        event.preventDefault();
        onDrop(null);
      }}
    >
      <header className="wb-quadrant-head">
        <span className="wb-quadrant-dot" aria-hidden="true" />
        <h3>{quadrant.label}</h3>
        <em>{quadrant.hint}</em>
        <span className="wb-quadrant-count">{group?.count ?? 0}</span>
      </header>
      <div className="wb-quadrant-list">
        {items.length === 0 ? (
          <div className="wb-quadrant-empty">本象限已清空</div>
        ) : (
          items.map((item) => (
            <WorkItemCard
              key={item.key}
              item={item}
              selected={selected.has(item.key)}
              focused={focusedKey === item.key}
              selectable={selectable}
              draggable={draggable}
              stateEnabled={stateEnabled}
              exiting={exiting.has(item.key)}
              dropBefore={dropBeforeKey === item.key}
              onOpen={onOpen}
              onToggleSelect={onToggleSelect}
              onSnooze={onSnooze}
              onDone={onDone}
              onRestore={onRestore}
              onFocus={onFocus}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onDragOverCard={onDragOverCard}
              onDropBefore={(key) => onDrop(key)}
            />
          ))
        )}
        {(group?.count ?? 0) > items.length && (
          <button
            type="button"
            className="mt-1 inline-flex items-center justify-center gap-1 rounded-[8px] border border-[var(--line)] bg-[var(--surface-soft)] px-2 py-[6px] text-[length:var(--text-meta)] font-semibold text-[var(--ink-600)] hover:border-[var(--accent-200)] hover:text-[var(--accent-800)]"
            onClick={onViewAll}
          >
            查看全部 {group?.count} 条
          </button>
        )}
      </div>
      {!readOnly && items.length > 0 && (
        <div className="flex items-center justify-end gap-2 border-t border-[var(--line-soft)] px-3 py-1.5 text-[length:var(--text-meta)] text-[var(--ink-400)]">
          <GripVertical size={12} />
          拖拽或按 1–4 移动
        </div>
      )}
    </section>
  );
}

function ListPanel({
  tab,
  onTab,
  rows,
  total,
  truncated,
  loading,
  error,
  source,
  sourceOptions,
  quadrant,
  quadrantOptions,
  quick,
  q,
  searchRef,
  selected,
  readOnly,
  stateEnabled,
  onQuery,
  onSource,
  onQuadrant,
  onClearQuick,
  onToggleSelect,
  onOpenActive,
  onSnooze,
  onDone,
  onRestore,
  page,
  pageCount,
  onPage,
  onRetry,
  onEmptyAction
}: {
  tab: TabKey;
  onTab: (tab: TabKey) => void;
  rows: ListRow[];
  total: number;
  truncated: boolean;
  loading: boolean;
  error: string | null;
  source: string;
  sourceOptions: { value: string; label: string }[];
  quadrant: string;
  quadrantOptions: { value: string; label: string }[];
  quick: QuickFilter;
  q: string;
  searchRef: RefObject<HTMLInputElement>;
  selected: Set<string>;
  readOnly: boolean;
  stateEnabled: boolean;
  onQuery: (value: string) => void;
  onSource: (value: string) => void;
  onQuadrant: (value: string) => void;
  onClearQuick: () => void;
  onToggleSelect: (item: WorkItem) => void;
  onOpenActive: (item: WorkItem) => void;
  onSnooze: (item: WorkItem) => void;
  onDone: (item: WorkItem) => void;
  onRestore: (row: WorkItemHistoryItem) => void;
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
  onRetry: () => void;
  onEmptyAction: () => void;
}) {
  const pager = {
    page,
    pageCount,
    pageSize: 20,
    total,
    from: total ? (page - 1) * 20 + 1 : 0,
    to: Math.min(page * 20, total),
    items: rows,
    setPage: onPage,
    setPageSize: () => undefined
  };
  return (
    <div className="wb-list-panel">
      <div className="wb-list-toolbar">
        <div className="segmented" role="group" aria-label="待办状态">
          {TAB_META.map((entry) => (
            <button
              key={entry.key}
              type="button"
              className={tab === entry.key ? 'active' : undefined}
              aria-pressed={tab === entry.key}
              onClick={() => onTab(entry.key)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <div className="wb-search">
          <Search size={14} />
          <input
            ref={searchRef}
            value={q}
            placeholder="搜索标题 / 编号"
            aria-label="搜索待办"
            onChange={(event) => onQuery(event.target.value)}
          />
        </div>
        <Select
          value={source}
          options={sourceOptions}
          onChange={(value) => onSource(value)}
          size="sm"
          ariaLabel="按来源筛选"
          className="min-w-[132px] max-w-[190px]"
        />
        {tab === 'active' && (
          <Select
            value={quadrant}
            options={quadrantOptions}
            onChange={(value) => onQuadrant(value)}
            size="sm"
            ariaLabel="按象限筛选"
            className="min-w-[116px] max-w-[160px]"
          />
        )}
        {quick && (
          <button
            type="button"
            className="wb-source-chip is-active"
            onClick={onClearQuick}
            title="清除快捷筛选"
          >
            <ListFilter size={12} />
            {QUICK_FILTER_LABEL[quick]}
            <X size={12} />
          </button>
        )}
        <span className="ml-auto text-[length:var(--text-meta)] text-[var(--ink-500)]">
          共 {total} 条{truncated ? ' · 仅展示前 200 条，可用来源/象限筛选' : ''}
        </span>
      </div>

      {loading ? (
        <div className="p-3">
          <LoadingBlock label="正在加载待办…" />
        </div>
      ) : error ? (
        <div className="p-3">
          <ErrorBlock message={error} onRetry={onRetry} />
        </div>
      ) : rows.length === 0 ? (
        <div className="wb-empty">
          <EmptyState
            icon={Inbox}
            title={tab === 'done' ? '还没有已完成记录' : tab === 'snoozed' ? '没有已稍后的待办' : '没有符合条件的待办'}
            description={
              tab === 'done'
                ? '完成后会保留 90 天，可在这里恢复或回看。'
                : tab === 'snoozed'
                  ? '稍后到期的待办会自动回到四象限。'
                  : '试试清除筛选，或写一条日报记录今天的进展。'
            }
            action={
              tab === 'active' ? (
                <Button variant="secondary" onClick={onEmptyAction}>
                  去写日报
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => onTab('active')}>
                  回到进行中
                </Button>
              )
            }
          />
        </div>
      ) : (
        <div>
          {rows.map((row) =>
            isActiveItem(row) ? (
              <ActiveRow
                key={row.key}
                item={row}
                selected={selected.has(row.key)}
                readOnly={readOnly}
                stateEnabled={stateEnabled}
                onToggleSelect={onToggleSelect}
                onOpen={onOpenActive}
                onSnooze={onSnooze}
                onDone={onDone}
              />
            ) : (
              <HistoryRow
                key={row.key}
                row={row}
                readOnly={readOnly}
                stateEnabled={stateEnabled}
                onRestore={onRestore}
              />
            )
          )}
          <div className="px-3 pb-2">
            <Pager state={pager} unit="条" flush />
          </div>
        </div>
      )}
    </div>
  );
}

function ActiveRow({
  item,
  selected,
  readOnly,
  stateEnabled,
  onToggleSelect,
  onOpen,
  onSnooze,
  onDone
}: {
  item: WorkItem;
  selected: boolean;
  readOnly: boolean;
  stateEnabled: boolean;
  onToggleSelect: (item: WorkItem) => void;
  onOpen: (item: WorkItem) => void;
  onSnooze: (item: WorkItem) => void;
  onDone: (item: WorkItem) => void;
}) {
  return (
    <div className={cn('wb-row', selected && 'is-selected')}>
      {readOnly || !stateEnabled ? (
        <span className="w-[18px]" />
      ) : (
        <button
          type="button"
          className="wb-check"
          role="checkbox"
          aria-checked={selected}
          aria-label={selected ? `取消选择 ${item.title}` : `选择 ${item.title}`}
          onClick={() => onToggleSelect(item)}
        >
          <CheckCircle2 size={12} strokeWidth={3} />
        </button>
      )}
      <button type="button" className="wb-row-title text-left" onClick={() => onOpen(item)}>
        <strong>
          {item.title}
          {item.quadrantSource === 'manual' && <span className="ml-1 text-[var(--info-700)]">· 手动</span>}
        </strong>
        <span>
          {item.typeLabel} · {item.subtitle || sourceLabel(item.source)}
          {item.member ? ` · ${item.member.name}` : ''}
        </span>
      </button>
      <div className="wb-row-meta">
        <Badge tone="neutral">{QUADRANT_LABEL[item.quadrant]}</Badge>
        {item.project && (
          <span>
            {item.project.name}（{healthText(item.project.health)}）
          </span>
        )}
        <span className={item.overdueDays > 0 ? 'font-semibold text-[var(--danger-700)]' : undefined}>
          {dueText(item)}
        </span>
      </div>
      <span className="wb-card-score" title={`重要度 ${item.importance} × 紧急度 ${item.urgency}`}>
        <b>{item.score}</b>分
      </span>
      <span className="wb-row-actions">
        <Link className="wb-icon-btn" to={item.href || '/workbench'} title="打开来源" aria-label={`打开 ${item.title}`}>
          <ArrowUpRight size={14} />
        </Link>
        {!readOnly && stateEnabled && (
          <button
            type="button"
            className="wb-icon-btn"
            title="稍后处理"
            aria-label={`稍后处理 ${item.title}`}
            onClick={() => onSnooze(item)}
          >
            <Clock3 size={14} />
          </button>
        )}
        {!readOnly && stateEnabled && canDone(item) && (
          <button
            type="button"
            className="wb-icon-btn"
            title="完成"
            aria-label={`完成 ${item.title}`}
            onClick={() => onDone(item)}
          >
            <CheckCircle2 size={14} />
          </button>
        )}
      </span>
    </div>
  );
}

function HistoryRow({
  row,
  readOnly,
  stateEnabled,
  onRestore
}: {
  row: WorkItemHistoryItem;
  readOnly: boolean;
  stateEnabled: boolean;
  onRestore: (row: WorkItemHistoryItem) => void;
}) {
  const suffix =
    row.state.state === 'snoozed'
      ? `稍后至 ${formatDateTime(row.snoozedUntil)}`
      : `完成于 ${formatDateTime(row.doneAt)}`;
  return (
    <div className="wb-row">
      <span className="w-[18px]" />
      <div className="wb-row-title">
        <strong>{row.title}</strong>
        <span>
          {row.typeLabel} · {row.subtitle || sourceLabel(row.source)}
          {row.note ? ` · 备注：${row.note}` : ''}
        </span>
      </div>
      <div className="wb-row-meta">
        <Badge tone={row.state.state === 'snoozed' ? 'info' : 'success'}>
          {row.state.state === 'snoozed' ? '已稍后' : '已完成'}
        </Badge>
        <span>{suffix}</span>
      </div>
      <span />
      <span className="wb-row-actions">
        {row.href && (
          <Link className="wb-icon-btn" to={row.href} title="打开来源" aria-label={`打开 ${row.title}`}>
            <ArrowUpRight size={14} />
          </Link>
        )}
        {!readOnly && stateEnabled && (
          <button
            type="button"
            className="wb-icon-btn"
            title="恢复待办"
            aria-label={`恢复 ${row.title}`}
            onClick={() => onRestore(row)}
          >
            <RotateCcw size={14} />
          </button>
        )}
      </span>
    </div>
  );
}

/* ------------------------------ 弹窗 ------------------------------ */

function SnoozeDialog({
  targets,
  onClose,
  onSubmit
}: {
  targets: WorkItem[];
  onClose: () => void;
  onSubmit: (input: { preset: SnoozePreset; until?: string; note?: string }) => Promise<void>;
}) {
  const [preset, setPreset] = useState<SnoozePreset>('tomorrow');
  const [customDate, setCustomDate] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    setPreset('tomorrow');
    setCustomDate('');
    setNote('');
    setError(null);
    setConfirmClose(false);
  }, [targets]);

  const dirty = Boolean(note.trim()) || (preset === 'custom' && Boolean(customDate));
  const requestClose = () => {
    if (busy) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  };

  const submit = async () => {
    if (preset === 'custom' && !customDate) {
      setError('请选择自定义日期');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ preset, until: presetToUntil(preset, customDate), note: note.trim() || undefined });
    } catch (requestError) {
      const apiError = requestError as ApiError;
      setError(workbenchErrorText(apiError.code, apiError.message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <Modal
      open
      onClose={requestClose}
      title="稍后处理"
      subtitle={`将 ${targets.length} 条待办移出四象限，到期后自动回到评分位置；最长 30 天。`}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={requestClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? '正在稍后…' : '确认稍后'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="segmented flex-wrap" role="group" aria-label="稍后时长">
          {SNOOZE_PRESETS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={preset === option.value ? 'active' : undefined}
              onClick={() => setPreset(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {preset === 'custom' && (
          <label className="form-field">
            <span className="field-label">自定义日期</span>
            <input
              className="input"
              type="date"
              min={new Date().toISOString().slice(0, 10)}
              max={maxSnoozeDate()}
              value={customDate}
              onChange={(event) => setCustomDate(event.target.value)}
            />
            <span className="field-hint">按当天 09:00 回到四象限，最长 30 天。</span>
          </label>
        )}
        <label className="form-field">
          <span className="field-label">备注（可选）</span>
          <textarea
            className="input min-h-[68px]"
            value={note}
            maxLength={200}
            placeholder="例如：等客户反馈后再处理"
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        {targets.length > 1 && (
          <p className="m-0 text-[length:var(--text-meta)] text-[var(--ink-500)]">
            批量稍后：{targets.slice(0, 3).map((item) => item.title).join('、')}
            {targets.length > 3 ? ` 等 ${targets.length} 条` : ''}
          </p>
        )}
        {error && <p className="m-0 text-[length:var(--text-meta)] text-[var(--danger-700)]">{error}</p>}
      </div>
    </Modal>
    <ConfirmDialog
      open={confirmClose}
      onClose={() => setConfirmClose(false)}
      onConfirm={onClose}
      title="放弃未提交的稍后设置？"
      description="已选择的稍后时间与备注不会保存，待办仍留在四象限。"
      confirmText="放弃"
    />
    </>
  );
}

function DoneDialog({
  targets,
  onClose,
  onSubmit
}: {
  targets: WorkItem[];
  onClose: () => void;
  onSubmit: (input: { note?: string; evidence?: { type: string; url: string }[] }) => Promise<void>;
}) {
  const hasTask = targets.some((item) => item.source === 'task');
  const hasWeekly = targets.some((item) => item.source === 'weekly');
  const hasAlert = targets.some((item) => item.source === 'alert');
  const [note, setNote] = useState('');
  const [evidence, setEvidence] = useState<{ type: string; url: string }[]>([{ type: 'link', url: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    setNote('');
    setEvidence([{ type: 'link', url: '' }]);
    setError(null);
    setConfirmClose(false);
  }, [targets]);

  const dirty = Boolean(note.trim()) || evidence.some((entry) => entry.url.trim());
  const requestClose = () => {
    if (busy) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  };

  const submit = async () => {
    const validEvidence = evidence.filter((entry) => entry.url.trim());
    if (hasTask && !validEvidence.length) {
      setError('提交验收需要至少一条证据链接');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        note: note.trim() || undefined,
        evidence: validEvidence.map((entry) => ({ type: entry.type, url: entry.url.trim() }))
      });
    } catch (requestError) {
      const apiError = requestError as ApiError;
      setError(workbenchErrorText(apiError.code, apiError.message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <Modal
      open
      onClose={requestClose}
      title={hasTask ? '提交验收' : hasWeekly ? '确认周报' : hasAlert ? '标记预警已处理' : '完成待办'}
      subtitle={`共 ${targets.length} 条；完成动作会通过来源接口执行并写入审计。`}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={requestClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? '正在提交…' : hasTask ? '提交验收' : hasWeekly ? '确认并提交' : '标记已处理'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="wb-hint">
          <AlertTriangle size={14} />
          <span>
            {hasTask
              ? '任务完成后进入待验收，验收退回会重新回到四象限；工作台不直接写 100% 进度。'
              : hasWeekly
                ? '确认后周报进入锁定流程；如果有未解决异议，请先打开周报处理。'
                : '标记处理后预警关闭；规则再次触发时会重新出现。'}
          </span>
        </div>

        {hasTask && (
          <section className="flex flex-col gap-2">
            <span className="field-label">证据链接 *</span>
            {evidence.map((entry, index) => (
              <div className="flex items-center gap-2" key={index}>
                <Select
                  value={entry.type}
                  options={[
                    { value: 'link', label: '链接' },
                    { value: 'commit', label: '提交记录' },
                    { value: 'doc', label: '文档' },
                    { value: 'screenshot', label: '截图' }
                  ]}
                  onChange={(value) =>
                    setEvidence((prev) =>
                      prev.map((item, position) => (position === index ? { ...item, type: value } : item))
                    )
                  }
                  size="sm"
                  ariaLabel="证据类型"
                  className="w-[118px] flex-none"
                />
                <input
                  className="input"
                  placeholder="https://…"
                  value={entry.url}
                  onChange={(event) =>
                    setEvidence((prev) =>
                      prev.map((item, position) =>
                        position === index ? { ...item, url: event.target.value } : item
                      )
                    )
                  }
                />
                <button
                  type="button"
                  className="wb-icon-btn"
                  aria-label="删除该证据"
                  disabled={evidence.length === 1}
                  onClick={() => setEvidence((prev) => prev.filter((_, position) => position !== index))}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
            <Button
              variant="ghost"
              size="sm"
              className="self-start"
              onClick={() => setEvidence((prev) => [...prev, { type: 'link', url: '' }])}
            >
              添加一条证据
            </Button>
          </section>
        )}

        <label className="form-field">
          <span className="field-label">备注（可选）</span>
          <textarea
            className="input min-h-[68px]"
            value={note}
            maxLength={200}
            placeholder={hasWeekly ? '确认意见，例如：数据无误' : '处理说明'}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>

        {targets.length > 1 && (
          <p className="m-0 text-[length:var(--text-meta)] text-[var(--ink-500)]">
            批量完成：{targets.slice(0, 3).map((item) => item.title).join('、')}
            {targets.length > 3 ? ` 等 ${targets.length} 条` : ''}
          </p>
        )}
        {error && <p className="m-0 text-[length:var(--text-meta)] text-[var(--danger-700)]">{error}</p>}
      </div>
    </Modal>
    <ConfirmDialog
      open={confirmClose}
      onClose={() => setConfirmClose(false)}
      onConfirm={onClose}
      title="放弃未提交的完成说明？"
      description="证据链接与备注不会保存，待办不会被完成。"
      confirmText="放弃"
    />
    </>
  );
}
