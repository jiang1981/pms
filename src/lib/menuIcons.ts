import {
  Bell,
  BookOpenText,
  CalendarRange,
  Circle,
  CircleAlert,
  ClipboardCheck,
  Cpu,
  FolderKanban,
  Gauge,
  GitBranch,
  HeartPulse,
  Inbox,
  KeyRound,
  LayoutDashboard,
  List,
  ListTree,
  Rocket,
  BarChart3,
  Settings,
  Users,
  UsersRound,
  type LucideIcon
} from 'lucide-react';

/**
 * L6：菜单图标唯一白名单。
 * 侧栏、菜单管理表单与行内图标都从这里取，尺寸统一 16px；未知值回退 Circle。
 */
export const MENU_ICON_MAP: Record<string, LucideIcon> = {
  LayoutDashboard,
  FolderKanban,
  List,
  Inbox,
  BookOpenText,
  CalendarRange,
  CircleAlert,
  Cpu,
  Bell,
  UsersRound,
  Gauge,
  HeartPulse,
  Users,
  ClipboardCheck,
  Settings,
  GitBranch,
  ListTree,
  KeyRound,
  Rocket,
  BarChart3,
  Circle
};

export const MENU_ICON_KEYS = Object.keys(MENU_ICON_MAP);

export function menuIconOf(icon: string | null | undefined): LucideIcon {
  return (icon && MENU_ICON_MAP[icon]) || Circle;
}
