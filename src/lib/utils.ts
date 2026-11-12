import { clsx } from 'clsx';
import type { ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** 类名合并：clsx 处理条件类名，tailwind-merge 处理同族工具类冲突 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
