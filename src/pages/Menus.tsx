import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  ListTree,
  Pencil,
  Plus,
  RefreshCw,
  ShieldOff,
  Trash2
} from 'lucide-react';
import { api, ApiError, type MenuInput } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import { Select } from '../components/ui/select';
import { MENU_ICON_KEYS, menuIconOf } from '../lib/menuIcons';
import { Checkbox } from '../components/ui/checkbox';
import { Badge, ConfirmDialog, EmptyState, ErrorBlock, FormField, LoadingBlock, Modal, PageHeader } from '../components/ui';
import { DirtyBar } from '../components/system-ui';
import { useUnsavedGuard, useGuardedClose } from '../hooks/useUnsavedGuard';
import {
  ACTIONS,
  CONFIRM_TEXT,
  INPUT,
  MUTED,
  PANEL,
  PANEL_HEAD,
  PANEL_SUB,
  PANEL_TITLE,
  TD,
  TH,
  TOOLBAR,
  TABLE,
  TABLE_WRAP
} from '../components/system-ui';
import type { MenuRow, PermissionGroup, RoleView } from '../lib/types';

const GROUP_OPTIONS = [
  { value: 'main', label: '主导航' },
  { value: 'system', label: '系统分组' }
];

const TYPE_LABEL: Record<string, string> = { group: '分组', page: '页面', action: '动作' };

interface FlatMenu extends MenuRow {
  depth: number;
}

function flatten(nodes: MenuRow[], depth = 0, expanded = new Set<string>()): FlatMenu[] {
  const result: FlatMenu[] = [];
  for (const node of nodes) {
    result.push({ ...node, depth });
    if (node.children?.length && expanded.has(node.key)) {
      result.push(...flatten(node.children, depth + 1, expanded));
    }
  }
  return result;
}

function descendantsOf(node: MenuRow): Set<string> {
  const keys = new Set<string>();
  const walk = (current: MenuRow) => {
    for (const child of current.children || []) {
      keys.add(child.key);
      walk(child);
    }
  };
  walk(node);
  return keys;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 按草稿排序号递归排序（不改变父子关系） */
function orderTree(nodes: MenuRow[], order: Record<number, number>): MenuRow[] {
  return nodes
    .map((node) => ({
      ...node,
      sortOrder: order[node.id] ?? node.sortOrder,
      children: orderTree(node.children || [], order)
    }))
    .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id);
}

export default function Menus() {
  const { can, refreshSoft } = useSession();
  const { toast } = useToast();
  const { data, loading, error, errorCode, reload } = useApi(() => api.listSystemMenus(), []);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<MenuRow | 'new' | null>(null);
  const [deleting, setDeleting] = useState<MenuRow | null>(null);
  const [disabling, setDisabling] = useState<MenuRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [orderDraft, setOrderDraft] = useState<Record<number, number> | null>(null);
  const [search, setSearch] = useState('');

  const roles = useApi(
    () => (can('system:role') ? api.listSystemRoles() : Promise.resolve({ roles: [] as RoleView[], permissionGroups: [], dataScopes: [], tokenScopes: [] })),
    [can('system:role')]
  );
  const permissions = useApi(
    () => (can('system:user') || can('system:role') ? api.listSystemPermissions() : Promise.resolve(null)),
    [can('system:user') || can('system:role')]
  );

  const tree = data?.tree || [];
  const items = data?.items || [];
  const roleOptions: RoleView[] = roles.data?.roles || [];
  const permissionGroups: PermissionGroup[] = permissions.data?.permissionGroups || permissions.data?.groups || [];

  const displayTree = useMemo(() => (orderDraft ? orderTree(tree, orderDraft) : tree), [tree, orderDraft]);
  const dirty = Boolean(orderDraft);
  const guard = useUnsavedGuard(dirty, '菜单顺序还有未保存的调整。');
  // 一级排序与组内排序是两套序号：表格里必须标明当前行的排序属于哪一层，
  // 否则「项目」的 30 与它子项的 10 看起来像同一列数据互相矛盾。
  const labelOfKey = useMemo(() => new Map(items.map((item) => [item.key, item.label])), [items]);

  const visibleTree = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return displayTree;
    const filterNodes = (nodes: MenuRow[]): MenuRow[] =>
      nodes
        .map((node) => ({ ...node, children: filterNodes(node.children || []) }))
        .filter((node) =>
          `${node.label}${node.key}${node.path || ''}${node.permissionKeys.join(',')}`.toLowerCase().includes(keyword)
        );
    return filterNodes(displayTree);
  }, [displayTree, search]);

  useEffect(() => {
    if (!tree.length) return;
    // 默认展开全部：菜单树通常只有两层，折叠态交给用户临时切换
    setExpanded((current) => (current.size ? current : new Set(items.filter((item) => item.parentKey === null || (item.type === 'group' && !item.parentKey)).map((item) => item.key))));
  }, [tree.length, items.length]);

  const rows = flatten(visibleTree, 0, search.trim() ? new Set(items.map((item) => item.key)) : expanded);

  const toggleExpanded = (key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const move = (row: FlatMenu, delta: number) => {
    const orderOf = (item: MenuRow) => orderDraft?.[item.id] ?? item.sortOrder;
    const siblings = items
      .filter((item) => (item.parentKey || null) === (row.parentKey || null))
      .sort((left, right) => orderOf(left) - orderOf(right) || left.id - right.id);
    const index = siblings.findIndex((item) => item.id === row.id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= siblings.length) return;
    const next = [...siblings];
    [next[index], next[target]] = [next[target], next[index]];
    setOrderDraft(() => {
      const patch: Record<number, number> = { ...(orderDraft || {}) };
      next.forEach((item, position) => {
        patch[item.id] = position + 1;
      });
      return patch;
    });
  };

  const saveOrder = async () => {
    if (!orderDraft) return;
    setBusy(true);
    try {
      await api.reorderSystemMenus(
        items.map((item) => ({
          id: item.id,
          parentKey: item.parentKey || null,
          sortOrder: orderDraft[item.id] ?? item.sortOrder
        }))
      );
      await reload();
      await refreshSoft();
      setOrderDraft(null);
      toast('菜单顺序已保存，侧栏即时刷新');
    } catch (moveError) {
      toast(errorText(moveError), 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleVisible = async (row: MenuRow) => {
    setBusy(true);
    try {
      await api.updateSystemMenu(row.id, { visible: !row.visible });
      await reload();
      refreshSoft();
      toast(`「${row.label}」已${row.visible ? '隐藏' : '显示'}`);
    } catch (toggleError) {
      toast(errorText(toggleError), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) return <LoadingBlock label="正在读取菜单树…" />;
  if (error && errorCode === 'FORBIDDEN') {
    return (
      <div className="page">
        <EmptyState
          icon={ShieldOff}
          tone="warning"
          title="没有菜单管理权限"
          description="当前角色缺少「菜单管理（system:menu）」，请联系系统管理员开放。"
        />
      </div>
    );
  }
  if (error && !data) return <ErrorBlock message={error} onRetry={reload} />;

  return (
    <div className="page">
      <PageHeader
        eyebrow="系统设置"
        title="菜单管理"
        description="维护侧栏导航的树结构、排序、可见性与角色绑定。改名或调整路径会保留，重启后不会被种子覆盖；未绑定角色的菜单只有管理员可见。"
        actions={
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary" onClick={() => reload()} disabled={loading || busy}>
              <RefreshCw size={15} />
              刷新
            </button>
            <button className="btn btn-primary" onClick={() => setEditing('new')}>
              <Plus size={15} />
              新建菜单
            </button>
          </div>
        }
      />

      <div className={TOOLBAR}>
        <div className="input-icon-wrap min-w-[200px] flex-[0_1_280px]">
          <ListTree size={15} />
          <input
            className={INPUT}
            placeholder="搜索菜单名称、标识、路径或权限码"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="搜索菜单"
          />
        </div>
        <span className={MUTED}>共 {items.length} 个菜单节点；上移/下移只影响同级顺序。</span>
        <button
          className="btn btn-ghost btn-sm ml-auto"
          onClick={() => setExpanded(new Set(items.map((item) => item.key)))}
          disabled={busy}
        >
          全部展开
        </button>
        <button className="btn btn-ghost btn-sm" onClick={() => setExpanded(new Set())} disabled={busy}>
          全部收起
        </button>
      </div>

      <section className={PANEL}>
        <header className={PANEL_HEAD}>
          <div>
            <h2 className={PANEL_TITLE}>菜单树</h2>
            <p className={PANEL_SUB}>停用的菜单不会下发到侧栏；有子菜单或角色绑定时删除会被拒绝，建议改为停用。</p>
          </div>
          <Badge tone="info">改名与路径重启后保持</Badge>
        </header>

        {rows.length === 0 ? (
          <div className="p-5">
            <EmptyState title={search ? '没有匹配的菜单' : '还没有菜单'} description={search ? '调整搜索关键词。' : '新建一个分组或页面菜单。'} />
          </div>
        ) : (
          <div className={TABLE_WRAP}>
            <table className={`${TABLE} min-w-[700px]!`}>
              <thead>
                <tr>
                  <th className={TH}>菜单</th>
                  <th className={TH}>类型</th>
                  <th className={TH}>路径</th>
                  <th className={`${TH} max-[900px]:hidden`}>权限码</th>
                  <th className={`${TH} max-[900px]:hidden`}>角色绑定</th>
                  <th className={TH}>状态</th>
                  <th className={`${TH} text-right`}>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <td className={`${TD} min-w-[210px]`}>
                      <div className="flex items-center gap-2" style={{ paddingLeft: row.depth * 18 }}>
                        {row.children?.length ? (
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={expanded.has(row.key) ? '收起子菜单' : '展开子菜单'}
                            onClick={() => toggleExpanded(row.key)}
                          >
                            {expanded.has(row.key) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          </button>
                        ) : (
                          <span className="inline-block w-[26px]" />
                        )}
                        <div className="flex min-w-0 flex-col gap-[2px]">
                          <span className="flex items-center gap-[6px] whitespace-nowrap text-[12.5px] font-[600] text-[color:var(--ink-900)]">
                            {(() => {
                              const RowIcon = menuIconOf(row.icon);
                              return <RowIcon size={16} className="shrink-0 text-[color:var(--ink-500)]" aria-hidden="true" />;
                            })()}
                            {row.label}
                            <code className="shrink-0 rounded-[4px] bg-[var(--surface-muted)] px-[5px] py-px text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                              {row.key}
                            </code>
                          </span>
                          <span className={MUTED}>
                            {row.parentKey
                              ? `组内排序 ${row.sortOrder} · 父级「${labelOfKey.get(row.parentKey) || row.parentKey}」`
                              : `一级排序 ${row.sortOrder}`}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className={TD}>
                      <Badge tone={row.type === 'group' ? 'neutral' : row.type === 'action' ? 'info' : 'success'}>
                        {TYPE_LABEL[row.type] || row.type}
                      </Badge>
                    </td>
                    <td className={TD}>
                      <span className={row.path ? '' : MUTED}>{row.path || '（无路径）'}</span>
                    </td>
                    <td className={`${TD} max-[900px]:hidden`}>
                      {row.permissionKeys.length ? (
                        <span className="flex flex-wrap gap-1">
                          {row.permissionKeys.map((key) => (
                            <code
                              key={key}
                              className="rounded-[4px] bg-[var(--surface-muted)] px-[5px] py-px text-[length:var(--text-meta)] text-[color:var(--ink-600)]"
                            >
                              {key}
                            </code>
                          ))}
                        </span>
                      ) : (
                        <span className={MUTED}>所有登录用户</span>
                      )}
                    </td>
                    <td className={`${TD} max-[900px]:hidden`}>
                      {row.roleLabels.length ? (
                        <span className="flex flex-wrap gap-1">
                          {row.roleLabels.slice(0, 2).map((label) => (
                            <Badge key={label} tone="neutral">
                              {label}
                            </Badge>
                          ))}
                          {row.roleLabels.length > 2 ? (
                            <Badge tone="neutral">+{row.roleLabels.length - 2}</Badge>
                          ) : null}
                        </span>
                      ) : (
                        <span className="text-[length:var(--text-meta)] text-[color:var(--warning-700)]">{row.bindingHint}</span>
                      )}
                    </td>
                    <td className={TD}>
                      <div className="flex flex-col gap-1">
                        <Badge tone={row.status === 'active' ? 'success' : 'warning'} dot>
                          {row.status === 'active' ? '启用' : '停用'}
                        </Badge>
                        {!row.visible ? (
                          <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)]">已隐藏</span>
                        ) : null}
                      </div>
                    </td>
                    <td className={`${TD} ${ACTIONS}`}>
                      <button
                        className="icon-button"
                        aria-label={row.visible ? '隐藏菜单' : '显示菜单'}
                        title={row.visible ? '隐藏' : '显示'}
                        disabled={busy}
                        onClick={() => toggleVisible(row)}
                      >
                        {row.visible ? <Eye size={15} /> : <EyeOff size={15} />}
                      </button>
                      <button
                        className="icon-button"
                        aria-label="上移"
                        title="上移"
                        disabled={busy}
                        onClick={() => move(row, -1)}
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        className="icon-button"
                        aria-label="下移"
                        title="下移"
                        disabled={busy}
                        onClick={() => move(row, 1)}
                      >
                        <ArrowDown size={15} />
                      </button>
                      <button className="icon-button" aria-label={`编辑 ${row.label}`} title="编辑" onClick={() => setEditing(row)}>
                        <Pencil size={15} />
                      </button>
                      <button
                        className="icon-button"
                        aria-label={`删除 ${row.label}`}
                        title="删除"
                        onClick={() => setDeleting(row)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <DirtyBar
        count={dirty ? 1 : 0}
        saving={busy}
        onSave={saveOrder}
        onReset={() => setOrderDraft(null)}
        hint="仅调整同级顺序，保存后侧栏即时刷新。"
      />
      {guard.dialog}

      <MenuFormModal
        open={editing !== null}
        menu={editing === 'new' ? null : editing}
        items={items}
        roleOptions={roleOptions}
        permissionGroups={permissionGroups}
        onClose={() => setEditing(null)}
        onSaved={async (message) => {
          setEditing(null);
          await reload();
          refreshSoft();
          toast(message);
        }}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="删除菜单"
        confirmText="确认删除"
        description={`删除「${deleting?.label || ''}」会从侧栏移除；有子菜单或角色绑定时系统会拒绝删除。`}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.deleteSystemMenu(deleting.id);
            setDeleting(null);
            await reload();
            refreshSoft();
            toast('菜单已删除');
          } catch (deleteError) {
            const apiError = deleteError as ApiError;
            if (apiError.code === 'MENU_IN_USE') {
              setDeleting(null);
              setDisabling(deleting);
              return;
            }
            toast(errorText(deleteError), 'error');
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(disabling)}
        onClose={() => setDisabling(null)}
        title="改为停用菜单"
        confirmText="确认停用"
        description={`「${disabling?.label || ''}」还有子菜单或角色绑定，不能删除。停用后它会从所有用户的侧栏移除，数据保留。`}
        onConfirm={async () => {
          if (!disabling) return;
          try {
            await api.updateSystemMenu(disabling.id, { status: 'disabled' });
            setDisabling(null);
            await reload();
            refreshSoft();
            toast('菜单已停用');
          } catch (disableError) {
            toast(errorText(disableError), 'error');
          }
        }}
      />
    </div>
  );
}

function MenuFormModal({
  open,
  menu,
  items,
  roleOptions,
  permissionGroups,
  onClose,
  onSaved
}: {
  open: boolean;
  menu: MenuRow | null;
  items: MenuRow[];
  roleOptions: RoleView[];
  permissionGroups: PermissionGroup[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    key: '',
    label: '',
    parentKey: '',
    type: 'page' as 'group' | 'page' | 'action',
    path: '',
    icon: '',
    groupKey: 'main',
    sortOrder: 0,
    visible: true,
    status: 'active' as 'active' | 'disabled',
    permissionKeys: [] as string[],
    roleIds: [] as number[]
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [initial, setInitial] = useState('');
  const formDirty = open && Boolean(initial) && JSON.stringify(form) !== initial;
  const closeGuard = useGuardedClose(formDirty, onClose, '菜单表单还有未保存的修改。');

  useEffect(() => {
    if (!open) return;
    setError(null);
    const next = menu
      ? {
          key: menu.key,
          label: menu.label,
          parentKey: menu.parentKey || '',
          type: menu.type,
          path: menu.path || '',
          icon: menu.icon || '',
          groupKey: menu.groupKey || 'main',
          sortOrder: menu.sortOrder,
          visible: menu.visible,
          status: menu.status,
          permissionKeys: [...menu.permissionKeys],
          roleIds: [...menu.roleIds]
        }
      : {
          key: '',
          label: '',
          parentKey: '',
          type: 'page' as const,
          path: '',
          icon: '',
          groupKey: 'main',
          sortOrder: 0,
          visible: true,
          status: 'active' as const,
          permissionKeys: [] as string[],
          roleIds: [] as number[]
        };
    setForm(next);
    setInitial(JSON.stringify(next));
  }, [open, menu]);

  const excludedParents = useMemo(() => {
    if (!menu) return new Set<string>();
    return new Set([menu.key, ...descendantsOf(menu)]);
  }, [menu]);

  const parentOptions = [
    { value: '', label: '顶级菜单' },
    ...items
      .filter((item) => item.type !== 'action' && !excludedParents.has(item.key))
      .map((item) => ({ value: item.key, label: item.parentKey ? `　${item.label}` : item.label }))
  ];

  const permissionList = permissionGroups.flatMap((group) =>
    group.permissions.map((permission) => ({
      key: permission.key,
      label: `${group.label} · ${permission.label}`
    }))
  );

  const update = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const submit = async () => {
    setSaving(true);
    setError(null);
    const payload: MenuInput = {
      label: form.label.trim(),
      parentKey: form.parentKey || null,
      type: form.type,
      path: form.type === 'group' ? null : form.path.trim(),
      icon: form.icon.trim(),
      groupKey: form.groupKey,
      sortOrder: Number(form.sortOrder) || 0,
      visible: form.visible,
      status: form.status,
      permissionKeys: form.permissionKeys
    };
    if (form.roleIds.length) payload.roleIds = form.roleIds;
    try {
      if (menu) {
        await api.updateSystemMenu(menu.id, payload);
        onSaved(`已更新菜单「${payload.label}」，侧栏即时刷新`);
      } else {
        await api.createSystemMenu({ ...payload, key: form.key.trim(), roleIds: form.roleIds });
        onSaved(`已创建菜单「${payload.label}」`);
      }
    } catch (saveError) {
      const apiError = saveError as ApiError;
      setError({ field: apiError.field, message: errorText(saveError) });
      if (apiError.code === 'MENU_CYCLE') {
        setError({ field: 'parentKey', message: '父子关系不能成环：不能把菜单挂到自己的子菜单下。' });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Modal
      open={open}
      onClose={closeGuard.requestClose}
      title={menu ? `编辑菜单 · ${menu.label}` : '新建菜单'}
      subtitle="页面菜单必须有路径；分组菜单无路径；动作菜单只承载权限码，不出现在侧栏。"
      width={640}
      footer={
        <>
          <button className="btn btn-ghost" onClick={closeGuard.requestClose} disabled={saving}>
            取消
          </button>
          <button
            className="btn btn-primary"
            onClick={submit}
            disabled={saving || form.label.trim().length < 2 || (!menu && !/^[a-z][a-z0-9-]{1,40}$/.test(form.key.trim()))}
          >
            {saving ? '保存中…' : menu ? '保存菜单' : '创建菜单'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="form-grid">
          <FormField label="菜单标识" required hint={menu ? '创建后不可修改' : '小写字母开头，2–41 位'}>
            <input
              className={`input ${error?.field === 'key' ? 'input-error' : ''}`}
              value={form.key}
              disabled={Boolean(menu)}
              onChange={(event) => update({ key: event.target.value })}
              placeholder="例如：system-audit"
            />
          </FormField>
          <FormField label="菜单名称" required>
            <input
              className={`input ${error?.field === 'label' ? 'input-error' : ''}`}
              value={form.label}
              onChange={(event) => update({ label: event.target.value })}
            />
          </FormField>
          <FormField label="父级菜单">
            <Select value={form.parentKey} options={parentOptions} onChange={(value) => update({ parentKey: value })} ariaLabel="父级菜单" />
          </FormField>
          <FormField label="类型">
            <Select
              value={form.type}
              options={[
                { value: 'page', label: '页面' },
                { value: 'group', label: '分组' },
                { value: 'action', label: '动作（仅权限码）' }
              ]}
              onChange={(value) => update({ type: value as typeof form.type })}
              ariaLabel="菜单类型"
            />
          </FormField>
          <FormField label="路径" hint={form.type === 'group' ? '分组菜单不需要路径' : '以 / 开头的站内路径'}>
            <input
              className={`input ${error?.field === 'path' ? 'input-error' : ''}`}
              value={form.path}
              disabled={form.type === 'group'}
              onChange={(event) => update({ path: event.target.value })}
              placeholder="/system/audit"
            />
          </FormField>
          <FormField label="图标" hint="只允许白名单内的 Lucide 图标，留空回退圆形">
            <Select
              value={form.icon}
              options={[
                { value: '', label: '默认（圆形）' },
                ...MENU_ICON_KEYS.map((key) => ({ value: key, label: key }))
              ]}
              onChange={(value) => update({ icon: value })}
              ariaLabel="菜单图标"
            />
          </FormField>
          <FormField label="分组">
            <Select value={form.groupKey} options={GROUP_OPTIONS} onChange={(value) => update({ groupKey: value })} ariaLabel="菜单分组" />
          </FormField>
          <FormField label="排序" hint={form.parentKey ? '组内升序' : '一级排序，与其他一级项比较'}>
            <input
              className="input"
              type="number"
              value={form.sortOrder}
              onChange={(event) => update({ sortOrder: Number(event.target.value) })}
            />
          </FormField>
        </div>

        <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[var(--line)] bg-[var(--field-bg)] px-3 py-[10px]">
          <label className="inline-flex items-center gap-2 text-[12px] text-[color:var(--ink-700)]">
            <Checkbox checked={form.visible} onCheckedChange={(checked) => update({ visible: checked === true })} />
            侧栏可见
          </label>
          <label className="inline-flex items-center gap-2 text-[12px] text-[color:var(--ink-700)]">
            <Checkbox
              checked={form.status === 'active'}
              onCheckedChange={(checked) => update({ status: checked === true ? 'active' : 'disabled' })}
            />
            启用（停用后不下发）
          </label>
        </div>

        <section>
          <strong className="mb-2 block text-[12px] font-[700] text-[color:var(--ink-900)]">访问权限码</strong>
          <div className="flex flex-wrap gap-2">
            {form.permissionKeys.map((key) => (
              <span
                key={key}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-200)] bg-[var(--accent-50)] px-[9px] py-[3px] text-[length:var(--text-meta)] text-[color:var(--accent-700)]"
              >
                {key}
                <button
                  type="button"
                  className="border-0 bg-transparent p-0 text-[color:var(--accent-700)]"
                  aria-label={`移除 ${key}`}
                  onClick={() => update({ permissionKeys: form.permissionKeys.filter((item) => item !== key) })}
                >
                  ×
                </button>
              </span>
            ))}
            {form.permissionKeys.length === 0 ? <span className={MUTED}>未设置权限码：所有登录用户可见。</span> : null}
          </div>
          <div className="mt-2 max-w-[320px]">
            <Select
              value=""
              options={permissionList
                .filter((permission) => !form.permissionKeys.includes(permission.key))
                .map((permission) => ({ value: permission.key, label: permission.label }))}
              onChange={(value) => value && update({ permissionKeys: [...form.permissionKeys, value] })}
              placeholder="添加权限码…"
              ariaLabel="添加权限码"
            />
          </div>
        </section>

        <section>
          <strong className="mb-2 block text-[12px] font-[700] text-[color:var(--ink-900)]">绑定角色</strong>
          <div className="flex flex-wrap gap-2">
            {form.roleIds.map((id) => {
              const role = roleOptions.find((item) => item.id === id);
              return (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--surface)] px-[9px] py-[3px] text-[length:var(--text-meta)] text-[color:var(--ink-800)]"
                >
                  {role?.label || `角色 #${id}`}
                  <button
                    type="button"
                    className="border-0 bg-transparent p-0"
                    aria-label={`移除角色 ${role?.label || id}`}
                    onClick={() => update({ roleIds: form.roleIds.filter((item) => item !== id) })}
                  >
                    ×
                  </button>
                </span>
              );
            })}
            {form.roleIds.length === 0 ? (
              <span className="text-[length:var(--text-meta)] text-[color:var(--warning-700)]">
                未绑定角色：仅管理员可见
              </span>
            ) : null}
          </div>
          <div className="mt-2 max-w-[320px]">
            <Select
              value=""
              options={roleOptions
                .filter((role) => !form.roleIds.includes(role.id))
                .map((role) => ({ value: String(role.id), label: role.label }))}
              onChange={(value) => value && update({ roleIds: [...form.roleIds, Number(value)] })}
              placeholder={canBindRoles(roleOptions) ? '添加角色…' : '角色目录不可见'}
              disabled={!roleOptions.length}
              ariaLabel="添加绑定角色"
            />
          </div>
        </section>

        {error ? (
          <p className="field-error m-0">
            {error.field === 'parentKey' ? '父子关系不能成环，请换一个父级。' : error.message}
          </p>
        ) : null}
      </div>
    </Modal>
    {closeGuard.dialog}
    </>
  );
}

function canBindRoles(roles: RoleView[]): boolean {
  return roles.length > 0;
}
