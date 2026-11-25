import { useRef, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';

export type SearchToken = {
  /** 稳定 key：同一列表内不重复（关键词用词本身，项目用 project） */
  key: string;
  label: string;
  /** chip 前置图标，如关联项目用的 FolderKanban */
  icon?: ReactNode;
  /** 删除按钮的无障碍文案 */
  removeLabel: string;
  onRemove: () => void;
};

const SHELL =
  'relative flex min-h-[34px] cursor-text flex-wrap content-center items-center gap-x-1.5 gap-y-1 rounded-[9px] border border-solid border-transparent bg-[var(--surface-soft)] py-1 pr-2.5 pl-9 transition-[border-color,box-shadow,background] duration-[180ms] focus-within:border-[var(--accent-500)] focus-within:bg-[var(--surface)] focus-within:shadow-[0_0_0_3px_rgba(60,138,113,0.1)] max-[1181px]:w-auto max-[1181px]:flex-auto';

const TOKEN =
  'inline-flex h-[22px] max-w-full flex-[0_1_auto] items-center gap-[5px] whitespace-nowrap rounded-[6px] bg-[var(--accent-50)] pr-[3px] pl-[7px] text-[length:var(--text-meta)] font-semibold leading-none text-[var(--accent-700)]';

const TOKEN_REMOVE =
  "relative inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-none bg-transparent p-0 leading-none text-[var(--ink-400)] transition-[color,background] duration-[120ms] after:absolute after:-inset-1 after:rounded-full after:content-[''] hover:bg-[var(--danger-50)] hover:text-[var(--danger-700)] focus-visible:[outline-color:var(--danger-700)] focus-visible:bg-[var(--danger-50)] focus-visible:text-[var(--danger-700)] focus-visible:outline-2 focus-visible:outline-offset-1";

/**
 * 列表页统一搜索框：输入回车/空格生成条件标签，标签可单独删除。
 * Issue 与项目列表共用这一套，视觉沿用原 Issue 搜索框（235 → 有标签时 340）。
 */
export default function SearchChips({
  tokens,
  value,
  onChange,
  onCommit,
  placeholder,
  ariaLabel,
  className = ''
}: {
  tokens: SearchToken[];
  value: string;
  onChange: (value: string) => void;
  /** 回车/空格确认：由页面负责去重、写入 URL 并清空输入 */
  onCommit: () => void;
  placeholder: string;
  ariaLabel: string;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);

  return (
    <div
      className={`${SHELL} ${tokens.length ? 'w-[340px]' : 'w-[235px]'} ${className}`.trim()}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) return;
        inputRef.current?.focus();
      }}
    >
      <Search
        size={15}
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--ink-400)]"
      />
      {tokens.map((token) => (
        <span className={TOKEN} key={token.key}>
          {token.icon}
          <span className="truncate">{token.label}</span>
          <button
            type="button"
            className={TOKEN_REMOVE}
            onClick={token.onRemove}
            aria-label={token.removeLabel}
            title={token.removeLabel}
          >
            <X size={11} strokeWidth={2.4} />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        className="h-6 min-w-[46px] flex-[1_1_46px] rounded-none border-none bg-transparent p-0 text-[11px] text-[var(--ink-900)] outline-none placeholder:text-[var(--ink-300)]"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
        onKeyDown={(event) => {
          // 输入法组合中（中文候选未上屏）不提交标签
          if (event.nativeEvent.isComposing || composingRef.current) return;
          if (event.key === 'Enter' || event.key === ' ') {
            if (value.trim()) {
              event.preventDefault();
              onCommit();
            } else if (event.key === ' ') {
              // 空输入不产生空白关键词，也不让页面滚动
              event.preventDefault();
            }
            return;
          }
          // 输入框为空时退格：删除最后一个标签
          if (event.key === 'Backspace' && !value && tokens.length) {
            event.preventDefault();
            tokens[tokens.length - 1].onRemove();
          }
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
      />
    </div>
  );
}
