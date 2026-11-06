import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, CircleDashed, Inbox, Loader2, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  Health,
  IssueStatus,
  IssueType,
  Priority,
  ProjectStatus,
  RequirementStatus,
  SoftwareStatus,
  SoftwareVersionStatus,
  TaskStatus,
  Tone
} from '../lib/types';
import {
  ISSUE_STATUS_META,
  ISSUE_TYPE_META,
  PRIORITIES,
  PRIORITY_META,
  PROJECT_STATUS_META,
  REQUIREMENT_STATUS_META,
  SOFTWARE_STATUS_META,
  SOFTWARE_VERSION_STATUS_META,
  TASK_STATUS_META,
  assigneeNames,
  getMember,
  roleOf
} from '../lib/constants';
import { avatarInitial } from '../lib/format';

/** 头像尺寸档位对应的首字字号，保证各档位比例一致且居中可辨 */
export function avatarFontSize(size: number) {
  if (size >= 40) return 16;
  if (size >= 36) return 15;
  if (size >= 31) return 14;
  if (size >= 26) return 13;
  if (size >= 22) return 12;
  if (size >= 20) return 11;
  if (size >= 16) return 10;
  if (size >= 13) return 9;
  return 8;
}

/** 相对亮度（WCAG 2.x）：用于按底色自动选择头像文字颜色 */
function relativeLuminance(hex: string) {
  const raw = hex.replace('#', '');
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const channels = [0, 2, 4].map((i) => {
    const value = parseInt(full.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/**
 * 头像文字色：白字对比度 ≥ 4.5:1 时用白字，否则用黑字。
 * 白字对比度 = 1.05 / (L + 0.05)，即相对亮度 L ≤ 0.1833 时采用白字。
 */
export function avatarTextColor(background: string) {
  const luminance = relativeLuminance(background);
  return 1.05 / (luminance + 0.05) >= 4.5 ? '#ffffff' : '#000000';
}

export function Avatar({
  name,
  size = 32,
  className = ''
}: {
  name?: string | null;
  size?: number;
  className?: string;
}) {
  const member = getMember(name);
  const role = roleOf(member.name);
  const background = member.name === '未分配' ? '#c6ccc8' : member.color;
  return (
    <span
      className={`avatar ${className}`}
      title={role ? `${member.name} · ${role}` : member.name}
      style={
        {
          width: size,
          height: size,
          background,
          color: avatarTextColor(background),
          fontSize: avatarFontSize(size),
          lineHeight: 1
        } as CSSProperties
      }
    >
      {avatarInitial(member.name)}
    </span>
  );
}

export function AvatarGroup({ names, limit = 3 }: { names: string[]; limit?: number }) {
  const shown = names.slice(0, limit);
  const rest = names.length - shown.length;
  return (
    <span className="avatar-group">
      {shown.map((name) => (
        <Avatar key={name} name={name} size={26} className="avatar-stacked" />
      ))}
      {rest > 0 && <span className="avatar avatar-more">+{rest}</span>}
    </span>
  );
}

export function TaskOwnersChip({
  task,
  size = 22
}: {
  task: { assignee?: string | null; assignees?: string[] | null };
  size?: number;
}) {
  const names = assigneeNames(task);
  if (!names.length)
    return (
      <span className="unassigned">
        <CircleDashed size={12} /> 未分配
      </span>
    );
  return (
    <span className={`owner-chip ${names.length > 1 ? 'owner-chip-multi' : ''}`} title={names.join('、')}>
      <Avatar name={names[0]} size={size} />
      {names[0]}
      {names.length > 1 && <b className="assignee-more">+{names.length - 1}</b>}
    </span>
  );
}

export function Badge({
  tone = 'neutral',
  dot = false,
  children,
  className = ''
}: {
  tone?: Tone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={`badge badge-${tone} ${className}`}>
      {dot && <span className="badge-dot" />}
      {children}
    </span>
  );
}

export function PriorityBadge({ priority }: { priority: Priority }) {
  const meta = PRIORITY_META[priority] || PRIORITY_META.P3;
  return <span className={`priority-tag priority-${meta.tone}`}>{priority}</span>;
}

/**
 * 优先级下拉：自定义触发器 + portal 浮层。
 * - 收起态与项目输入框同一视觉语言（39px 高、9px 圆角、自定义 chevron）
 * - 展开面板由组件自身绘制，不再依赖浏览器原生 select 弹层
 * - 键盘：↑↓ 移动、Enter/Space 选中、Esc 关闭、Tab 收起；焦点始终留在触发器上
 * - 浮层 portal 到 body + fixed 定位，避免被 Modal 滚动容器裁切
 */
export function PrioritySelect({
  value,
  onChange,
  disabled,
  className,
  id,
  ariaLabel,
  optionLabel
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  id?: string;
  ariaLabel?: string;
  /** 选项文案扩展，例如严重程度需要「P0 · 紧急」 */
  optionLabel?: (priority: Priority) => string;
}) {
  const current = (PRIORITIES.includes(value as Priority) ? value : 'P3') as Priority;
  const meta = PRIORITY_META[current];
  const labelOf = (priority: Priority) =>
    optionLabel ? optionLabel(priority) : PRIORITY_META[priority].label;

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() => PRIORITIES.indexOf(current));
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const menuId = `${baseId}-menu`;

  const openMenu = () => {
    if (disabled) return;
    setActiveIndex(PRIORITIES.indexOf(current));
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setMenuStyle({ left: rect.left, width: rect.width, top: rect.bottom + 4, visibility: 'hidden' });
    }
    setOpen(true);
  };

  const closeMenu = (focusTrigger = false) => {
    setOpen(false);
    setMenuStyle(null);
    if (focusTrigger) triggerRef.current?.focus({ preventScroll: true });
  };

  const commit = (priority: Priority) => {
    onChange(priority);
    setOpen(false);
    setMenuStyle(null);
  };

  // 展开后测量面板实际高度并贴合控件：下方放不下且上方更宽裕时向上翻转
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const height = menuRef.current?.offsetHeight || 146;
      const gap = 4;
      const margin = 8;
      const below = window.innerHeight - rect.bottom - margin;
      const above = rect.top - margin;
      const placeUp = below < height && above > below;
      setMenuStyle({
        left: rect.left,
        width: rect.width,
        top: placeUp ? rect.top - height - gap : rect.bottom + gap,
        maxHeight: Math.max(0, placeUp ? above : below)
      });
    };
    update();
    window.addEventListener('resize', update);
    // capture 捕获 Modal 内部滚动容器的 scroll
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
        setMenuStyle(null);
      }
    };
    document.addEventListener('mousedown', handleDown);
    return () => document.removeEventListener('mousedown', handleDown);
  }, [open]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActiveIndex((index) => Math.min(index + 1, PRIORITIES.length - 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActiveIndex((index) => Math.max(index - 1, 0));
        break;
      case 'Home':
        event.preventDefault();
        setActiveIndex(0);
        break;
      case 'End':
        event.preventDefault();
        setActiveIndex(PRIORITIES.length - 1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        commit(PRIORITIES[activeIndex]);
        break;
      case 'Escape':
        event.preventDefault();
        closeMenu(true);
        break;
      case 'Tab':
        closeMenu();
        break;
      default:
        break;
    }
  };

  return (
    <div className={`priority-select ${className ?? ''}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="select priority-trigger"
        disabled={disabled}
        aria-label={ariaLabel ?? '优先级'}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={handleKeyDown}
      >
        <span className={`priority-dot priority-${meta.tone}`} aria-hidden="true" />
        <span className="priority-trigger-label">{labelOf(current)}</span>
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="listbox"
            aria-label={ariaLabel ?? '优先级'}
            className="priority-menu"
            style={menuStyle ?? { visibility: 'hidden' }}
          >
            {PRIORITIES.map((priority, index) => {
              const optionMeta = PRIORITY_META[priority];
              const selected = priority === current;
              return (
                <div
                  key={priority}
                  role="option"
                  aria-selected={selected}
                  className={`priority-option ${index === activeIndex ? 'is-active' : ''} ${
                    selected ? 'is-selected' : ''
                  }`}
                  onMouseEnter={() => setActiveIndex(index)}
                  // 保持焦点留在触发器上，避免点击选项时先触发 blur 收起
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => commit(priority)}
                >
                  <span
                    className={`priority-dot priority-${optionMeta.tone}`}
                    aria-hidden="true"
                  />
                  <span className="priority-option-label">{labelOf(priority)}</span>
                  {selected && <Check size={13} className="priority-option-check" />}
                </div>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}

export function RequirementStatusBadge({ status }: { status: RequirementStatus }) {
  const meta = REQUIREMENT_STATUS_META[status] || REQUIREMENT_STATUS_META.draft;
  return (
    <Badge tone={meta.tone} dot>
      {meta.label}
    </Badge>
  );
}

export function ProjectStatusBadge({
  status,
  label,
  tone
}: {
  status: ProjectStatus;
  /** 传入服务端派生的子状态文案与色调，例如「进行中 · 启动确认中」 */
  label?: string;
  tone?: Tone;
}) {
  const meta = PROJECT_STATUS_META[status] || PROJECT_STATUS_META.planning;
  return (
    <Badge tone={tone || meta.tone} dot>
      {label || meta.label}
    </Badge>
  );
}

export function HealthBadge({ health }: { health: Health }) {
  return <Badge tone={health.tone}>{health.label}</Badge>;
}

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const meta = TASK_STATUS_META[status] || TASK_STATUS_META.todo;
  return <Badge tone={meta.tone}>{meta.label}</Badge>;
}

export function IssueTypeBadge({ type }: { type: IssueType }) {
  const meta = ISSUE_TYPE_META[type] || ISSUE_TYPE_META.risk;
  return <span className={`issue-type-tag issue-type-${type}`}>{meta.label}</span>;
}

export function IssueStatusBadge({ status }: { status: IssueStatus }) {
  const meta = ISSUE_STATUS_META[status] || ISSUE_STATUS_META.open;
  return (
    <Badge tone={meta.tone} dot>
      {meta.label}
    </Badge>
  );
}

export function SoftwareStatusBadge({ status }: { status: SoftwareStatus }) {
  const meta = SOFTWARE_STATUS_META[status] || SOFTWARE_STATUS_META.pending;
  return (
    <Badge tone={meta.tone} dot>
      {meta.label}
    </Badge>
  );
}

export function SoftwareVersionStatusBadge({ status }: { status: SoftwareVersionStatus }) {
  const meta = SOFTWARE_VERSION_STATUS_META[status] || SOFTWARE_VERSION_STATUS_META.released;
  return (
    <Badge tone={meta.tone} dot>
      {meta.label}
    </Badge>
  );
}

export function ReportStatusBadge({ status }: { status: 'draft' | 'published' }) {
  return (
    <Badge tone={status === 'published' ? 'success' : 'warning'} dot>
      {status === 'published' ? '已发布' : '草稿'}
    </Badge>
  );
}

export function ProgressBar({
  value,
  tone = 'accent',
  height = 7,
  className = ''
}: {
  value: number;
  tone?: 'accent' | 'warning' | 'danger' | 'info';
  height?: number;
  className?: string;
}) {
  const safe = Math.max(0, Math.min(100, value));
  return (
    <div
      className={`progress-track ${className}`}
      style={{ height }}
      role="progressbar"
      aria-valuenow={safe}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <span className={`progress-fill progress-${tone}`} style={{ width: `${safe}%` }} />
    </div>
  );
}

export function ProgressRing({
  value,
  size = 104,
  stroke = 8,
  label,
  tone
}: {
  value: number;
  size?: number;
  stroke?: number;
  label?: ReactNode;
  tone?: string;
}) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const safe = Math.max(0, Math.min(100, value));
  const offset = circumference - (safe / 100) * circumference;
  const color =
    tone ||
    (safe >= 100 ? 'var(--accent-500)' : safe >= 60 ? '#4b8b78' : safe >= 30 ? '#d09246' : '#c46d5c');
  return (
    <div className="progress-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--surface-muted)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          className="progress-ring-value"
        />
      </svg>
      <div className="progress-ring-center">
        <strong>{Math.round(safe)}%</strong>
        {label && <span>{label}</span>}
      </div>
    </div>
  );
}

/**
 * 滚动锁用引用计数：内容弹窗 + 选人弹窗叠在一起时，两个弹窗会在同一次提交里一起卸载，
 * 逐个保存/恢复会让后卸载的那个把自己读到的 hidden 又写回 body，页面就再也滚不动了。
 */
let scrollLocks = 0;

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = 640
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    scrollLocks += 1;
    document.body.style.overflow = 'hidden';
    return () => {
      scrollLocks -= 1;
      if (scrollLocks === 0) document.body.style.overflow = '';
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div className="modal-overlay" onMouseDown={onClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: width }}
        role="dialog"
        aria-modal="true"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-button modal-close" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmText = '确认删除',
  loading = false
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  confirmText?: string;
  loading?: boolean;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      width={440}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={loading}>
            取消
          </button>
          <button className="btn btn-danger" onClick={onConfirm} disabled={loading}>
            {loading ? <Loader2 size={15} className="spin" /> : null}
            {confirmText}
          </button>
        </>
      }
    >
      <div className="confirm-content">
        <span className="confirm-icon">
          <AlertTriangle size={20} />
        </span>
        <p>{description}</p>
      </div>
    </Modal>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-copy">
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  compact = false
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`empty-state ${compact ? 'empty-state-compact' : ''}`}>
      <span className="empty-icon">
        <Icon size={compact ? 18 : 24} />
      </span>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function LoadingBlock({ label = '正在加载数据…' }: { label?: string }) {
  return (
    <div className="loading-block">
      <Loader2 size={20} className="spin" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-block">
      <AlertTriangle size={22} />
      <div>
        <strong>数据加载失败</strong>
        <p>{message}</p>
      </div>
      {onRetry && (
        <button className="btn btn-secondary btn-sm" onClick={onRetry}>
          重新加载
        </button>
      )}
    </div>
  );
}

export function FormField({
  label,
  required,
  hint,
  children,
  span = 1
}: {
  label: string;
  required?: boolean;
  hint?: string;
  children: ReactNode;
  span?: number;
}) {
  return (
    <label
      className={`form-field ${span > 1 ? 'form-field-span' : ''}`}
      style={{ gridColumn: `span ${span}` }}
      onClick={(event) => {
        // 人员选择器没有可直接关联的输入框（搜索框挂在 portal 上），
        // 整块 label 会把首个可聚焦的 chip 移除按钮当成标注控件，
        // 点击选择器任意位置都会隐式触发移除。这里取消该默认激活，保留选择器自身的点击逻辑。
        if ((event.target as HTMLElement).closest('.mp-picker')) event.preventDefault();
      }}
    >
      <span className="field-label">
        {label}
        {required && <em>*</em>}
      </span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <Loader2 size={size} className="spin" />;
}
