import { useRef, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import './search-chips.css';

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
      className={`input-icon-wrap search-chips ${tokens.length ? 'has-chips' : ''} ${className}`.trim()}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) return;
        inputRef.current?.focus();
      }}
    >
      <Search size={15} />
      {tokens.map((token) => (
        <span className="search-chips-token" key={token.key}>
          {token.icon}
          <span className="search-chips-token-label">{token.label}</span>
          <button
            type="button"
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
        className="input"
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
