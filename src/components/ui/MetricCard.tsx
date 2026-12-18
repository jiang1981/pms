import type { ReactNode } from 'react';

/**
 * S3c / I10：看板、经营与人员报表共用的指标卡。
 * 口径说明用常驻可展开小字（ⓘ 口径），触屏与窄屏同样可见，避免原生 title 在移动端不可用。
 * variant=plain 用于面板内部的指标网格，不再嵌套 panel 边框。
 */

export type MetricTone = 'neutral' | 'danger' | 'warning' | 'success';

export interface MetricCardProps {
  label: string;
  value: ReactNode;
  hint?: string;
  /** 口径差异等补充说明 */
  note?: string;
  tone?: MetricTone;
  variant?: 'panel' | 'plain';
  className?: string;
}

const toneClass: Record<MetricTone, string> = {
  neutral: 'text-[var(--ink-900)]',
  danger: 'text-[var(--danger-700)]',
  warning: 'text-[var(--warning-700)]',
  success: 'text-[var(--accent-700)]'
};

export default function MetricCard({
  label,
  value,
  hint,
  note,
  tone = 'neutral',
  variant = 'panel',
  className
}: MetricCardProps) {
  const body = (
    <>
      <div className="text-[11px] font-[600] tracking-[0.04em] text-[var(--ink-400)]">{label}</div>
      <div
        className={`mt-1 text-[22px] font-[680] leading-none [font-family:var(--font-display)] ${toneClass[tone]}`}
      >
        {value}
      </div>
      {hint ? <div className="mt-1.5 text-[11px] text-[var(--ink-400)]">{hint}</div> : null}
      {note ? (
        <details className="mt-1.5 text-[11px] text-[var(--ink-400)]">
          <summary className="inline-flex cursor-pointer list-none items-center gap-[3px] font-[600] text-[var(--ink-500)]">
            ⓘ 口径
          </summary>
          <div className="mt-1 leading-[1.6]">{note}</div>
        </details>
      ) : null}
    </>
  );
  if (variant === 'plain') {
    return <div className={`min-w-0 ${className || ''}`}>{body}</div>;
  }
  return <div className={`panel min-w-0 px-4 py-3 ${className || ''}`}>{body}</div>;
}
