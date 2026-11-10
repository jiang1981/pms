import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  BookOpen,
  Bug,
  CalendarCheck,
  FileText,
  Gauge,
  GitBranch,
  History,
  ListChecks,
  MessageSquare,
  Package,
  Tag,
  TriangleAlert,
  Workflow
} from 'lucide-react';

/**
 * 详情页章节小标图标：按 kicker 文案固定映射，同一文案在所有页面使用同一图标。
 * 新增章节时只允许在这里补充映射，不在页面内单独挑图标。
 */
const DETAIL_KICKER_ICONS: Record<string, LucideIcon> = {
  // 标签类：版本 / 当前对象
  'CURRENT VERSION': Tag,
  // 活动 / 进度类
  'CURRENT STATUS': Activity,
  'TASK PROGRESS': Gauge,
  // 清单 / 任务类
  TASKS: ListChecks,
  // 打卡 / 点检类
  'RECENT CHECK-INS': CalendarCheck,
  'CHECK-INS': CalendarCheck,
  // 时间线类
  'PROJECT JOURNEY': History,
  'REQUIREMENT JOURNEY': History,
  // 流程 / 审批类
  'REQUIREMENT FLOW': Workflow,
  'ROLE-BASED VERSION REVIEW': GitBranch,
  // 对话 / 备注类
  'REVIEW NOTES': MessageSquare,
  // 资料 / 发布类
  DOCUMENTS: FileText,
  'REQUIREMENT CONTENT': FileText,
  RELEASES: Package,
  // 简介 / 背景类
  'PROJECT BRIEF': BookOpen,
  // 风险 / 缺陷类
  ATTENTION: TriangleAlert,
  ISSUES: Bug
};

export default function DetailKicker({ text, className = 'detail-kicker' }: { text: string; className?: string }) {
  const Icon = DETAIL_KICKER_ICONS[text];
  return (
    <span className={className}>
      {Icon ? <Icon size={13} aria-hidden="true" className="detail-kicker-icon" /> : null}
      {text}
    </span>
  );
}
