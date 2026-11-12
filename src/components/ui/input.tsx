import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * 输入框：规格 1:1 对齐 base.css 的 .input
 * 39px 高 / 0 11px 内距 / 9px 圆角 / 12.5px 字号 / #d3d9d1 描边 / #fbfcfa 底，
 * hover 描边 #aab5ab，focus 描边 #3c8a71 + 3px rgba(60,138,113,.1) 光环并把底提回纯白。
 */
export const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<'input'>>(
  function Input({ className, type = 'text', ...props }, ref) {
    return (
      <input
        ref={ref}
        type={type}
        data-slot="input"
        className={cn(
          'w-full h-[39px] py-0 px-[11px] rounded-[9px] font-[inherit]',
          'border border-[var(--field-line)] bg-[var(--field-bg)] text-[12.5px] text-[color:var(--ink-900)] outline-none',
          'transition-[border-color,box-shadow,background-color] duration-[180ms] ease-[ease]',
          'placeholder:text-[color:var(--ink-300)]',
          'hover:border-[var(--field-line-hover)]',
          'focus:border-[var(--accent-500)] focus:bg-[var(--surface)] focus:shadow-[0_0_0_3px_rgba(60,138,113,0.1)]',
          'disabled:bg-[var(--surface-muted)] disabled:text-[color:var(--ink-400)] disabled:cursor-not-allowed',
          className
        )}
        {...props}
      />
    );
  }
);
