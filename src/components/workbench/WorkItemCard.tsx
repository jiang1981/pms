import { Check, CheckCircle2, Clock3, GripVertical, RotateCcw } from 'lucide-react';
import type { DragEvent } from 'react';
import { Badge } from '../ui/badge';
import { cn } from '../../lib/utils';
import { canDone, doneLabelOf, dueText, sourceLabel, sourceTone } from '../../lib/workbench';
import type { WorkItem } from '../../lib/types';

/**
 * 四象限待办卡片（契约 §11.1）：
 * 类型徽标 + 标题 + 项目/截止 + 综合分 + 主操作。
 * 卡片本身可聚焦，键盘快捷键由页面统一处理；勾选框只负责批量选择。
 */
export default function WorkItemCard({
  item,
  selected,
  focused,
  selectable,
  draggable,
  stateEnabled,
  exiting,
  dropBefore,
  onOpen,
  onToggleSelect,
  onSnooze,
  onDone,
  onRestore,
  onFocus,
  onDragStart,
  onDragEnd,
  onDragOverCard,
  onDropBefore
}: {
  item: WorkItem;
  selected: boolean;
  focused: boolean;
  selectable: boolean;
  draggable: boolean;
  stateEnabled: boolean;
  exiting: boolean;
  dropBefore: boolean;
  onOpen: (item: WorkItem) => void;
  onToggleSelect: (item: WorkItem) => void;
  onSnooze: (item: WorkItem) => void;
  onDone: (item: WorkItem) => void;
  onRestore: (item: WorkItem) => void;
  onFocus: (key: string) => void;
  onDragStart: (key: string) => void;
  onDragEnd: () => void;
  onDragOverCard?: (key: string | null) => void;
  onDropBefore?: (key: string) => void;
}) {
  const doneLabel = doneLabelOf(item);
  const actionable = canDone(item) && stateEnabled;

  const handleDragStart = (event: DragEvent<HTMLElement>) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', item.key);
    onDragStart(item.key);
  };

  return (
    <article
      className={cn(
        'wb-card',
        selected && 'is-selected',
        exiting && 'is-exiting',
        item.quadrantSource === 'manual' && 'is-manual',
        dropBefore && 'is-drop-before'
      )}
      data-key={item.key}
      tabIndex={0}
      aria-label={`${item.typeLabel}：${item.title}`}
      onFocus={() => onFocus(item.key)}
      draggable={draggable && !exiting}
      onDragStart={handleDragStart}
      onDragEnd={onDragEnd}
      onDragOver={(event) => {
        if (!draggable) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        onDragOverCard?.(item.key);
      }}
      onDrop={(event) => {
        if (!draggable) return;
        event.preventDefault();
        event.stopPropagation();
        onDropBefore?.(item.key);
      }}
    >
      {selectable ? (
        <button
          type="button"
          className="wb-check"
          role="checkbox"
          aria-checked={selected}
          aria-label={selected ? `取消选择 ${item.title}` : `选择 ${item.title}`}
          onClick={(event) => {
            event.stopPropagation();
            onToggleSelect(item);
          }}
        >
          <Check size={12} strokeWidth={3} />
        </button>
      ) : draggable ? (
        <GripVertical size={14} className="wb-drag-handle" aria-hidden="true" />
      ) : (
        <span className="wb-card-lead" aria-hidden="true" />
      )}

      <button
        type="button"
        className="wb-card-main"
        onClick={() => onOpen(item)}
        title={`打开详情：${item.title}`}
      >
        <span className="wb-card-title">
          <Badge tone={sourceTone(item.source)} className="h-[18px] rounded-[4px] px-[5px]">
            {item.typeLabel}
          </Badge>
          {item.quadrantSource === 'manual' && (
            <Badge tone="info" className="h-[18px] rounded-[4px] px-[5px]">
              手动
            </Badge>
          )}
          {item.reappeared && (
            <Badge tone="warning" className="h-[18px] rounded-[4px] px-[5px]">
              重新出现
            </Badge>
          )}
          <strong>{item.title}</strong>
        </span>
        <span className="wb-card-sub">
          <span>
            {item.subtitle || sourceLabel(item.source)}
            {item.member ? ` · ${item.member.name}` : ''}
          </span>
          <i className={cn('not-italic', item.overdueDays > 0 && 'is-overdue')}>{dueText(item)}</i>
        </span>
      </button>

      <span className="wb-card-tail">
        <span
          className="wb-card-score"
          title={`重要度 ${item.importance} × 紧急度 ${item.urgency}，综合 ${item.score}`}
        >
          <b>{item.score}</b>分
        </span>
        <span className="wb-card-actions">
          {stateEnabled && (
            <>
              <button
                type="button"
                className="wb-icon-btn"
                title="稍后处理"
                aria-label={`稍后处理 ${item.title}`}
                onClick={() => onSnooze(item)}
              >
                <Clock3 size={14} />
              </button>
              {actionable ? (
                <button
                  type="button"
                  className="wb-icon-btn"
                  title={doneLabel || '完成'}
                  aria-label={`${doneLabel || '完成'}：${item.title}`}
                  onClick={() => onDone(item)}
                >
                  <CheckCircle2 size={14} />
                </button>
              ) : null}
              {item.state.state === 'snoozed' || item.state.state === 'done' ? (
                <button
                  type="button"
                  className="wb-icon-btn"
                  title="恢复待办"
                  aria-label={`恢复待办 ${item.title}`}
                  onClick={() => onRestore(item)}
                >
                  <RotateCcw size={14} />
                </button>
              ) : null}
            </>
          )}
        </span>
      </span>
    </article>
  );
}
