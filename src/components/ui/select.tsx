import * as React from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** 左侧状态点色调；不传则不画点 */
  dotTone?: string;
}

export interface SelectProps<T extends string> {
  value: T | '';
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** 触发器追加类：工具栏紧凑变体由调用点用工具类描述，不做页面级选择器覆盖 */
  triggerClassName?: string;
  /** 紧凑档：分页条「每页 N 条」用，26px 高 */
  compact?: boolean;
  /** L5：行内表格用 sm（28px），表单默认 md（32px） */
  size?: 'sm' | 'md';
  id?: string;
  ariaLabel?: string;
}

/** 状态点配色：沿用徽标同一套色彩语义 */
const DOT_BG: Record<string, string> = {
  success: 'bg-[var(--accent-600)]',
  warning: 'bg-[var(--warning-600)]',
  danger: 'bg-[var(--danger-600)]',
  info: 'bg-[var(--info-600)]',
  neutral: 'bg-[var(--ink-500)]'
};

/**
 * 下拉选择：交互层是 Radix Select（键盘 / 类型查找 / 翻转定位 / 焦点还原由原语负责），
 * 视觉层是纯 Tailwind 工具类，逐项对齐旧 `.select` + `.priority-trigger` / `.priority-option`。
 * 触发器的下拉箭头由 `[data-slot='select-trigger']` 的 background-image 提供，
 * 尺寸差异只走 compact 属性，不再依赖页面级类名覆盖。
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  className,
  triggerClassName,
  compact = false,
  size = 'md',
  id,
  ariaLabel = '请选择'
}: SelectProps<T>) {
  const current = options.find((option) => option.value === value) ?? null;

  return (
    <SelectPrimitive.Root value={value} onValueChange={(next) => onChange(next as T)} disabled={disabled}>
      <div className={cn('relative', className)}>
        <SelectPrimitive.Trigger asChild>
          <button
            id={id}
            type="button"
            aria-label={ariaLabel}
            data-slot="select-trigger"
            data-compact={compact ? '' : undefined}
            className={cn(
              'relative flex w-full cursor-pointer items-center gap-[8px] outline-none',
              'border border-[var(--field-line)] rounded-[9px] bg-[var(--field-bg)]',
              'text-left text-[12.5px] text-[color:var(--ink-900)]',
              'transition-[border-color,box-shadow,background-color] duration-[180ms]',
              'hover:border-[var(--field-line-hover)]',
              'focus:border-[var(--field-line)] focus:shadow-none',
              'focus-visible:border-[var(--accent-500)] focus-visible:shadow-[0_0_0_3px_rgba(60,138,113,0.1)]',
              'data-[state=open]:border-[var(--accent-500)] data-[state=open]:shadow-[0_0_0_3px_rgba(60,138,113,0.1)]',
              'disabled:cursor-not-allowed disabled:bg-[var(--surface-muted)] disabled:text-[color:var(--ink-400)]',
              compact
                ? 'h-[26px] w-auto rounded-[8px] py-0 pl-[9px] pr-[26px] text-[length:var(--text-meta)]'
                : size === 'sm'
                  ? 'h-[var(--control-h-sm)] py-0 pr-[30px] text-[12px]'
                  : 'h-[var(--control-h)] py-0 pr-[32px]',
              !compact && (current?.dotTone ? 'pl-[27px]' : 'pl-[13px]'),
              triggerClassName
            )}
          >
            {current?.dotTone ? (
              <span
                className={cn(
                  'pointer-events-none absolute left-[11px] top-1/2 -mt-[3.5px] h-[7px] w-[7px] rounded-full',
                  DOT_BG[current.dotTone] || DOT_BG.neutral
                )}
                aria-hidden="true"
              />
            ) : null}
            <span
              className={cn(
                'min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap',
                current ? '' : 'text-[color:var(--ink-400)]'
              )}
            >
              {current?.label ?? placeholder}
            </span>
          </button>
        </SelectPrimitive.Trigger>

        <SelectPrimitive.Portal>
          <SelectPrimitive.Content
            data-slot="select-content"
            position="popper"
            side="bottom"
            align="start"
            sideOffset={4}
            avoidCollisions
            collisionPadding={8}
            // 旧实现只关浮层、不关外层弹窗：阻止 Esc 冒泡到 Modal 的 window 监听
            onEscapeKeyDown={(event) => event.stopPropagation()}
            className={cn(
              'z-[400] overflow-y-auto',
              'w-[var(--radix-select-trigger-width)] max-h-[var(--radix-select-content-available-height)]',
              'rounded-[9px] border border-[var(--line)] bg-[var(--surface)] p-[4px]',
              'shadow-[0_20px_44px_-22px_rgba(9,22,16,0.4),0_8px_18px_-12px_rgba(9,22,16,0.28)]'
            )}
          >
            <SelectPrimitive.Viewport>
              {options.map((option) => {
                const selected = option.value === value;
                return (
                  <SelectPrimitive.Item
                    key={option.value}
                    value={option.value}
                    className={cn(
                      'flex h-[34px] cursor-pointer select-none items-center gap-[8px] rounded-[7px] px-[8px] text-[11.5px] outline-none',
                      'text-[color:var(--ink-800)] font-[weight:500]',
                      'data-[highlighted]:bg-[var(--surface-muted)]',
                      selected && 'font-[weight:600] text-[color:var(--ink-950)]'
                    )}
                  >
                    {option.dotTone ? (
                      <span
                        className={cn(
                          'h-[7px] w-[7px] shrink-0 rounded-full',
                          DOT_BG[option.dotTone] || DOT_BG.neutral
                        )}
                        aria-hidden="true"
                      />
                    ) : null}
                    <SelectPrimitive.ItemText className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
                      {option.label}
                    </SelectPrimitive.ItemText>
                    {selected && <Check size={13} className="shrink-0 text-[color:var(--accent-600)]" />}
                  </SelectPrimitive.Item>
                );
              })}
            </SelectPrimitive.Viewport>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </div>
    </SelectPrimitive.Root>
  );
}
