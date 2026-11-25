import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * 表格：基类逐项对应旧 .table（11px、折叠边框），th/td 的线色与前缀内距也沿用；
 * dense 对应旧 .table-compact（6px 8px 内距）。额外的业务类仍可透传。
 */
function Table({
  className,
  dense = false,
  ...props
}: React.ComponentProps<'table'> & { dense?: boolean }) {
  return (
    <table
      data-slot="table"
      className={cn(
        'w-full border-collapse text-[11px]',
        dense && '[&_th]:px-[8px] [&_th]:py-[6px] [&_td]:px-[8px] [&_td]:py-[6px]',
        className
      )}
      {...props}
    />
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return <thead data-slot="table-header" className={className} {...props} />;
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return <tbody data-slot="table-body" className={className} {...props} />;
}

function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return <tr data-slot="table-row" className={className} {...props} />;
}

function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'whitespace-nowrap border-b border-[var(--line)] px-[10px] py-[8px]',
        'text-left text-[length:var(--text-meta)] font-[weight:600] text-[color:var(--ink-600)]',
        className
      )}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        'border-b border-[var(--line-soft)] px-[10px] py-[9px] align-top text-[color:var(--ink-700)]',
        '[tr:last-child_&]:border-b-0',
        className
      )}
      {...props}
    />
  );
}

export { Table, TableHeader, TableBody, TableRow, TableHead, TableCell };
