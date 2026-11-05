import { useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

export interface TabItem<K extends string> {
  key: K;
  label: ReactNode;
  /** 右侧数字徽标；不传则不渲染 */
  count?: number;
  /** 额外标记，例如待处理小圆点 */
  badge?: ReactNode;
}

interface TabsProps<K extends string> {
  items: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  /** page：页头下方独立一行；panel：面板内嵌，左右内边距跟 panel-header 对齐 */
  variant?: 'page' | 'panel';
  ariaLabel?: string;
}

export function Tabs<K extends string>({
  items,
  value,
  onChange,
  variant = 'page',
  ariaLabel
}: TabsProps<K>) {
  const id = useId();
  const refs = useRef(new Map<K, HTMLButtonElement>());

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const offset = event.key === 'ArrowRight' ? 1 : -1;
    const next = items[(index + offset + items.length) % items.length];
    if (!next) return;
    onChange(next.key);
    refs.current.get(next.key)?.focus();
  };

  return (
    // 外层负责左右内缩与下间距，nav 的 border-bottom 才能随内容宽度一起内缩
    <div className={`tabs-wrap tabs-wrap--${variant}`}>
      <nav className="tabs" role="tablist" aria-label={ariaLabel}>
        {items.map((item, index) => {
          const active = item.key === value;
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              id={`${id}-${item.key}`}
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              className={active ? 'active' : ''}
              ref={(node) => {
                if (node) refs.current.set(item.key, node);
                else refs.current.delete(item.key);
              }}
              onClick={() => onChange(item.key)}
              onKeyDown={(event) => handleKeyDown(event, index)}
            >
              {item.label}
              {item.count !== undefined ? <span className="tab-count">{item.count}</span> : null}
              {item.badge}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
