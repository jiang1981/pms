import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Save, ShieldAlert, Undo2 } from 'lucide-react';
import type { DataScopeOption, PermissionGroup } from '../lib/types';
import { visiblePermissionGroups } from '../lib/constants';
import { Badge } from './ui';

/**
 * P1 系统管理页共用件：面板/工具条规格、脏态保存条、数据范围卡与权限矩阵。
 * 五个页面共用同一套类名，避免各页各写一套筛选栏与矩阵。
 */

export const PANEL = 'panel';
export const PANEL_HEAD =
  'panel-head flex flex-wrap items-start justify-between gap-3 border-b border-[var(--line)] px-5 py-[16px]';
export const PANEL_TITLE =
  'm-0 [font-family:var(--font-display)] text-[16px] font-[650] tracking-[-0.015em] text-[color:var(--ink-900)]';
export const PANEL_SUB = 'mb-0 mt-[5px] text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
export const TOOLBAR =
  'panel mb-[14px] flex flex-wrap items-center gap-[10px] rounded-[12px] px-[13px] py-[10px] shadow-[var(--shadow-sm)]';
export const INPUT = 'input h-[34px]! text-[12px]!';
export const TABLE_WRAP = 'overflow-x-auto';
export const TABLE = 'w-full min-w-[860px] border-collapse text-left';
export const TH =
  'border-b border-[var(--line)] bg-[var(--surface-soft)] px-4 py-[11px] text-[length:var(--text-meta)] font-[600] tracking-[0.06em] text-[color:var(--ink-500)]';
export const TD = 'border-b border-[var(--line)] px-4 py-[12px] align-middle text-[12px] text-[color:var(--ink-800)]';
export const MUTED = 'text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
export const ACTIONS = 'whitespace-nowrap text-right [&_.btn]:ml-[6px] [&_.icon-button]:ml-[6px]';
export const CONFIRM_TEXT =
  'm-0 flex items-start gap-[10px] text-[12px] leading-[1.7] text-[color:var(--ink-700)] [&_svg]:mt-[2px] [&_svg]:shrink-0 [&_svg]:text-[var(--danger-600)]';

export function DenyNotice({ children }: { children: React.ReactNode }) {
  return (
    <div className={`${PANEL} mb-4 flex items-start gap-[9px] px-4 py-[13px] text-[12px] leading-[1.65] text-[color:var(--ink-700)]`}>
      <ShieldAlert size={16} className="mt-px shrink-0 text-[var(--warning-600)]" />
      <span>{children}</span>
    </div>
  );
}

export function DirtyBar({
  count,
  saving,
  onSave,
  onReset,
  hint
}: {
  count: number;
  saving?: boolean;
  onSave: () => void;
  onReset: () => void;
  hint?: string;
}) {
  if (count <= 0) return null;
  return (
    <div
      className="sticky bottom-3 z-20 mt-4 flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-[var(--accent-200)] bg-[var(--surface)] px-4 py-[10px] shadow-[var(--shadow-lift)]"
      role="status"
    >
      <Badge tone="warning" dot>
        {count} 项未保存
      </Badge>
      {hint ? <span className={MUTED}>{hint}</span> : null}
      <div className="ml-auto flex items-center gap-2">
        <button className="btn btn-ghost btn-sm" onClick={onReset} disabled={saving}>
          <Undo2 size={14} />
          撤销
        </button>
        <button className="btn btn-primary btn-sm" onClick={onSave} disabled={saving}>
          <Save size={14} />
          {saving ? '保存中…' : `保存变更（${count}）`}
        </button>
      </div>
    </div>
  );
}

export function DataScopeCards({
  options,
  value,
  onChange,
  disabled,
  memberCount
}: {
  options: DataScopeOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  memberCount?: number;
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] gap-2 rounded-xl border border-[var(--line)] bg-[var(--field-bg)] p-[10px]">
      {options.map((option) => {
        const active = option.key === value;
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(option.key)}
            className={`grid grid-cols-[18px_minmax(0,1fr)] items-start gap-[9px] rounded-[10px] border px-[10px] py-[9px] text-left transition-[border-color,background] duration-[160ms] disabled:cursor-default disabled:opacity-70 ${
              active
                ? 'border-[var(--accent-600)] bg-[var(--accent-50)]'
                : 'border-[var(--line)] bg-[var(--surface)] enabled:hover:border-[var(--accent-200)]'
            }`}
          >
            <span
              className={`mt-px inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border ${
                active
                  ? 'border-[var(--accent-600)] bg-[var(--accent-600)] text-white'
                  : 'border-[var(--line-strong)] bg-[var(--surface)]'
              }`}
            >
              {active ? <Check size={12} /> : null}
            </span>
            <span className="flex min-w-0 flex-col gap-[2px]">
              <span className="text-[12px] font-[600] text-[color:var(--ink-900)]">{option.label}</span>
              <span className="text-[length:var(--text-meta)] leading-[1.55] text-[color:var(--ink-600)]">{option.hint}</span>
              {active && memberCount !== undefined ? (
                <span className="text-[length:var(--text-meta)] text-[var(--accent-700)]">影响 {memberCount} 名成员</span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 权限矩阵：按域折叠、可搜索、显示已选计数，支持整域全选/清空。
 * 口径与旧页面一致：project:viewAll 属于内置角色专属，不在矩阵中出现。
 */
export function PermissionMatrix({
  groups,
  value,
  onChange,
  disabled = false,
  searchable = true,
  label = '权限矩阵',
  baseline
}: {
  groups: PermissionGroup[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  searchable?: boolean;
  label?: string;
  /** 用于显示真实 diff 的基线（通常是已保存的权限） */
  baseline?: string[];
}) {
  const [query, setQuery] = useState('');
  // M5：默认全部折叠，按域查看与修改
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // L2：有基线时默认只看变更，可切回全量
  const [diffOnly, setDiffOnly] = useState(true);
  const visibleGroups = useMemo(() => visiblePermissionGroups(groups), [groups]);
  const selected = useMemo(() => new Set(value), [value]);
  const baselineSet = useMemo(() => new Set(baseline || []), [baseline]);
  const addedCount = value.filter((key) => !baselineSet.has(key)).length;
  const removedCount = (baseline || []).filter((key) => !selected.has(key)).length;
  const keyword = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    const changed = (key: string) => selected.has(key) !== baselineSet.has(key);
    const base = baseline && diffOnly
      ? visibleGroups
          .map((group) => ({ ...group, permissions: group.permissions.filter((permission) => changed(permission.key)) }))
          .filter((group) => group.permissions.length > 0)
      : visibleGroups;
    if (!keyword) return base;
    return base
      .map((group) => ({
        ...group,
        permissions: group.permissions.filter((permission) =>
          `${permission.label}${permission.hint}${permission.key}`.toLowerCase().includes(keyword)
        )
      }))
      .filter((group) => group.permissions.length > 0);
  }, [visibleGroups, keyword, baseline, diffOnly, selected, baselineSet]);

  const toggle = (key: string) => {
    if (disabled) return;
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange([...next]);
  };

  const setGroup = (group: PermissionGroup, on: boolean) => {
    if (disabled) return;
    const next = new Set(selected);
    for (const permission of group.permissions) {
      if (on) next.add(permission.key);
      else next.delete(permission.key);
    }
    onChange([...next]);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-[12px] font-[700] tracking-[0.04em] text-[color:var(--ink-900)]">{label}</strong>
        <Badge tone="success">已选 {value.length}</Badge>
        {baseline ? (
          addedCount || removedCount ? (
            <Badge tone="warning">
              变更 +{addedCount} / −{removedCount}
            </Badge>
          ) : (
            <Badge tone="neutral">与已保存一致</Badge>
          )
        ) : null}
        {baseline ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-pressed={diffOnly}
            onClick={() => setDiffOnly((current) => !current)}
          >
            {diffOnly ? '只看变更' : '查看全量'}
          </button>
        ) : null}
        {searchable ? (
          <input
            className={`${INPUT} ml-auto w-[210px] max-[760px]:w-full`}
            placeholder="搜索权限名称或权限码"
            value={query}
            disabled={disabled}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="搜索权限"
          />
        ) : null}
      </div>

      {filtered.length === 0 ? (
        <p className={`${MUTED} m-0 rounded-[10px] border border-dashed border-[var(--line)] px-3 py-4 text-center`}>
          {baseline && diffOnly && !addedCount && !removedCount
            ? '与已保存的权限一致，没有未保存的变更'
            : `没有匹配「${query}」的权限`}
        </p>
      ) : null}

      {filtered.map((group) => {
        const open = keyword || (baseline && diffOnly) ? true : expanded.has(group.key);
        const onCount = group.permissions.filter((permission) => selected.has(permission.key)).length;
        const allOn = onCount === group.permissions.length;
        const groupAdded = group.permissions.filter(
          (permission) => selected.has(permission.key) && !baselineSet.has(permission.key)
        ).length;
        const groupRemoved = group.permissions.filter(
          (permission) => !selected.has(permission.key) && baselineSet.has(permission.key)
        ).length;
        return (
          <section key={group.key} className="rounded-xl border border-[var(--line)] bg-[var(--field-bg)]">
            <header className="flex flex-wrap items-center gap-2 px-[12px] py-[10px]">
              <button
                type="button"
                className="inline-flex items-center gap-[6px] border-0 bg-transparent p-0 text-left"
                aria-expanded={open}
                onClick={() =>
                  setExpanded((current) => {
                    const next = new Set(current);
                    if (next.has(group.key)) next.delete(group.key);
                    else next.add(group.key);
                    return next;
                  })
                }
              >
                {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <span className="text-[12px] font-[700] text-[color:var(--ink-900)]">{group.label}</span>
              </button>
              <span className={MUTED}>{group.hint}</span>
              <span className="ml-auto inline-flex items-center gap-[8px]">
                <Badge tone={onCount ? 'success' : 'neutral'}>
                  {onCount}/{group.permissions.length}
                </Badge>
                {baseline && (groupAdded || groupRemoved) ? (
                  <span className="text-[length:var(--text-meta)] text-[var(--warning-700)]">
                    +{groupAdded} / −{groupRemoved}
                  </span>
                ) : null}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={disabled || allOn}
                  onClick={() => setGroup(group, true)}
                >
                  全选
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={disabled || onCount === 0}
                  onClick={() => setGroup(group, false)}
                >
                  清空
                </button>
              </span>
            </header>
            {open ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(258px,1fr))] gap-2 border-t border-[var(--line)] p-[10px]">
                {group.permissions.map((permission) => {
                  const on = selected.has(permission.key);
                  return (
                    <button
                      key={permission.key}
                      type="button"
                      aria-pressed={on}
                      disabled={disabled}
                      onClick={() => toggle(permission.key)}
                      className={`grid grid-cols-[20px_minmax(0,1fr)] items-start gap-[9px] rounded-[10px] border px-[10px] py-[9px] text-left transition-[border-color,background] duration-[160ms] disabled:cursor-default disabled:opacity-75 ${
                        on
                          ? 'border-[var(--accent-600)] bg-[var(--accent-50)]'
                          : 'border-[var(--line)] bg-[var(--surface)] enabled:hover:border-[var(--accent-200)]'
                      }`}
                    >
                      <span
                        className={`mt-px inline-flex h-[18px] w-[18px] items-center justify-center rounded-[6px] border text-white ${
                          on
                            ? 'border-[var(--accent-600)] bg-[var(--accent-600)]'
                            : 'border-[var(--line-strong)] bg-[var(--surface)]'
                        }`}
                      >
                        {on ? <Check size={12} /> : null}
                      </span>
                      <span className="flex min-w-0 flex-col gap-[2px]">
                        <span className="text-[12px] font-[600] text-[color:var(--ink-900)]">{permission.label}</span>
                        <span className="text-[length:var(--text-meta)] leading-[1.55] text-[color:var(--ink-600)]">
                          {permission.hint}
                        </span>
                        <code className="w-fit rounded-[4px] bg-[var(--surface-muted)] px-[6px] py-px text-[length:var(--text-meta)] text-[color:var(--ink-600)]">
                          {permission.key}
                        </code>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
