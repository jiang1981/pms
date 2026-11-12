import * as React from 'react';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { Check } from 'lucide-react';
import { cn } from '../../lib/utils';

/**
 * 勾选框：以 Radix Checkbox 替换原生 input[type=checkbox]。
 * 尺寸与原生保持一致（13×13，含 UA 默认外边距 3px 3px 3px 4px），
 * 避免迁移后行高、间距发生位移；勾选态统一用主色。
 */
const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      'peer m-[3px_3px_3px_4px] inline-flex h-[13px] w-[13px] shrink-0 cursor-pointer items-center justify-center rounded-[2px] border border-[#767676] bg-white outline-none',
      'data-[state=checked]:border-[var(--accent-600)] data-[state=checked]:bg-[var(--accent-600)]',
      'data-[state=indeterminate]:border-[var(--accent-600)] data-[state=indeterminate]:bg-[var(--accent-600)]',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-600)]',
      'disabled:cursor-not-allowed disabled:opacity-55',
      className
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator className="flex items-center justify-center text-white">
      <Check size={10} strokeWidth={3.2} />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
));
Checkbox.displayName = 'Checkbox';

export { Checkbox };
