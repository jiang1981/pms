import ApprovalQueue from '../components/ApprovalQueue';
import { PageHeader } from '../components/ui';

/**
 * 经营（部门）· 待我审批页签：临时任务与基线变更的处理主入口（侧栏带计数徽标）。
 * 「我的工作」里保留同名区块只为不打断个人四象限的习惯，但那里只做摘要与跳转，
 * 避免两处同名入口无差别并存。两处复用同一个 ApprovalQueue 组件，动作与接口只有一份实现。
 */
export default function OperationsApprovals() {
  return (
    <div className="page">
      <PageHeader
        eyebrow="经营（部门）"
        title="待我审批"
        description="临时任务与基线变更的集中处理入口，按你的数据范围汇总；通过后分别进入 WBS / 更新 BAC，驳回必须填写原因。"
      />
      <ApprovalQueue />
    </div>
  );
}
