import type { CSSProperties, ReactNode } from 'react';
import { AlertTriangle, CircleDashed, Inbox, Loader2 } from 'lucide-react';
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
  MEMBERS,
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
import { Select } from './ui/select';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import {
  Dialog,
  DialogBody,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from './ui/dialog';

/** 空态图标语义档：与徽标同一套色彩语义，中性档保留灰阶 */
export type EmptyTone = 'neutral' | 'accent' | 'warning' | 'danger';

/** 头像尺寸档位对应的首字字号，保证各档位比例一致且居中可辨 */
export function avatarFontSize(size: number) {
  if (size >= 40) return 16;
  if (size >= 36) return 15;
  if (size >= 31) return 14;
  if (size >= 26) return 13;
  if (size >= 22) return 12;
  return 11;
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

/**
 * 头像底色唯一取色入口：
 * - 花名册成员用各自的身份色（均为深色档，首字一律白字）；
 * - 花名册外的姓名按姓名哈希稳定落到同一组深色档，避免出现无彩灰底 + 深灰字；
 * - 未分配用中性浅底，作为色彩体系里唯一的中性档。
 */
const AVATAR_NEUTRAL = '#c6ccc8';
const AVATAR_TONES = MEMBERS.map((member) => member.color);

function nameHash(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash;
}

export function avatarBackground(name?: string | null) {
  const clean = (name ?? '').trim();
  if (!clean || clean === '未分配') return AVATAR_NEUTRAL;
  const member = MEMBERS.find((item) => item.name === clean);
  return member ? member.color : AVATAR_TONES[nameHash(clean) % AVATAR_TONES.length];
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
  const background = avatarBackground(name);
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

export { Badge } from './ui/badge';

export function PriorityBadge({ priority }: { priority: Priority }) {
  const meta = PRIORITY_META[priority] || PRIORITY_META.P3;
  return <span className={`priority-tag priority-${meta.tone}`}>{priority}</span>;
}


/**
 * 优先级下拉：薄包装通用 Select，保留原有调用签名（默认 P3），
 * 触发器、浮层定位与键盘行为全部复用 Select。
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
  onChange: (value: Priority) => void;
  disabled?: boolean;
  className?: string;
  id?: string;
  ariaLabel?: string;
  /** 选项与触发器的文案改写，例如按语言展示 */
  optionLabel?: (priority: Priority) => string;
}) {
  const current = (PRIORITIES.includes(value as Priority) ? value : 'P3') as Priority;
  return (
    <Select
      value={current}
      options={PRIORITIES.map((priority) => ({
        value: priority,
        label: optionLabel ? optionLabel(priority) : PRIORITY_META[priority].label,
        dotTone: PRIORITY_META[priority].tone
      }))}
      onChange={onChange}
      disabled={disabled}
      className={className}
      id={id}
      ariaLabel={ariaLabel ?? '优先级'}
    />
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

/**
 * 健康度只在异常时出现：正常 / 待启动 / 待结项、以及已中止这类终态都由状态徽标表达，
 * 避免「进行中 · 存在风险」与「有风险」同屏重复。
 */
export function HealthBadge({
  health,
  className = '',
  dot = false
}: {
  health: Health;
  className?: string;
  dot?: boolean;
}) {
  const abnormal =
    (health.tone === 'warning' || health.tone === 'danger') && health.key !== 'aborted';
  if (!abnormal) return null;
  return (
    <Badge tone={health.tone} className={className} dot={dot}>
      {health.label}
    </Badge>
  );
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

export function ReportStatusBadge({
  status
}: {
  status: 'draft' | 'submitted' | 'reviewed' | 'locked';
}) {
  const meta = {
    draft: { tone: 'warning' as const, label: '草稿' },
    submitted: { tone: 'success' as const, label: '已提交' },
    reviewed: { tone: 'info' as const, label: '已审阅' },
    locked: { tone: 'neutral' as const, label: '已锁定' }
  }[status];
  return (
    <Badge tone={meta.tone} dot>
      {meta.label}
    </Badge>
  );
}

export function ProgressBar({
  value,
  tone = 'accent',
  height = 7,
  className = '',
  label
}: {
  value: number;
  tone?: 'accent' | 'warning' | 'danger' | 'info';
  height?: number;
  className?: string;
  /** 进度条的无障碍名称；不传时退化为“完成进度”，避免只有数字没有说明 */
  label?: string;
}) {
  const safe = Math.max(0, Math.min(100, value));
  return (
    <div
      className={`progress-track ${className}`}
      style={{ height }}
      role="progressbar"
      aria-label={label ?? '完成进度'}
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
 * 内容弹窗：交互层交给 Radix Dialog（Esc、遮罩点击、滚动锁、焦点捕获与还原都由原语负责），
 * 视觉沿用旧 .modal-* 的尺寸与配色，对外签名保持不变，调用点无需改动。
 */
export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = 640,
  dismissible = true
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  /** B3：一次性明文等场景禁止遮罩/Esc 关闭 */
  dismissible?: boolean;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !dismissible) return;
        if (!next) onClose();
      }}
    >
      <DialogContent
        style={{ maxWidth: width }}
        onEscapeKeyDown={(event) => {
          if (!dismissible) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (!dismissible) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (!dismissible) event.preventDefault();
        }}
      >
        <DialogHeader>
          <div>
            <DialogTitle>{title}</DialogTitle>
            {subtitle && <DialogDescription>{subtitle}</DialogDescription>}
          </div>
          {dismissible ? <DialogCloseButton className="-mt-[2px]" /> : null}
        </DialogHeader>
        <DialogBody>{children}</DialogBody>
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmText = '确认删除',
  loading = false,
  tone = 'danger',
  confirmDisabled = false,
  children
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  confirmText?: string;
  loading?: boolean;
  /** 非破坏性操作使用 primary；默认保持原有 danger 观感 */
  tone?: 'danger' | 'primary';
  confirmDisabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            取消
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            disabled={loading || confirmDisabled}
          >
            {loading ? <Loader2 size={15} className="spin" /> : null}
            {confirmText}
          </Button>
        </>
      }
    >
      <div className="confirm-content">
        <span className="confirm-icon">
          <AlertTriangle size={20} />
        </span>
        <p>{description}</p>
      </div>
      {children ? <div className="mt-[14px]">{children}</div> : null}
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
  compact = false,
  tone = 'accent'
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
  /** 图标语义档：默认主色，风险/异常场景显式指定 warning、danger */
  tone?: EmptyTone;
}) {
  return (
    <div className={`empty-state empty-tone-${tone} ${compact ? 'empty-state-compact' : ''}`}>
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

function localizedError(message: string): string {
  const value = String(message || '').trim();
  if (!value) return '加载失败，请稍后重试';
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(value)) {
    return '网络异常，请检查网络连接后重试';
  }
  if (/timeout|timed out/i.test(value)) return '请求超时，请稍后重试';
  if (/401|unauthorized|未登录/i.test(value)) return '登录已过期，请重新登录';
  if (/403|forbidden/i.test(value)) return '没有访问权限，请联系管理员';
  if (/404|not found/i.test(value)) return '数据不存在或已被删除';
  if (/\b5\d\d\b|internal server error/i.test(value)) return '服务暂时不可用，请稍后重试';
  return value;
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-block">
      <AlertTriangle size={22} />
      <div>
        <strong>数据加载失败</strong>
        <p>{localizedError(message)}</p>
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
        // 人员选择器 / 工控软件组合框没有可直接关联的输入框（搜索框挂在 portal 上），
        // 整块 label 会把首个可聚焦的 chip 移除按钮 / 清除按钮当成标注控件，
        // 点击选择器任意位置都会隐式触发移除。这里取消该默认激活，保留选择器自身的点击逻辑。
        if ((event.target as HTMLElement).closest('[data-picker="member"], [data-picker="software"]')) event.preventDefault();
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
