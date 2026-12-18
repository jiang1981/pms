import ApprovalQueue from '../components/ApprovalQueue';
import { PageHeader } from '../components/ui';

/**
 * 经营（部门）· 待我审批页签：行政口径的审批入口。
 * 「我的工作」里的待我审批是个人四象限口径，这里是部门负责人按范围统一处理的口径，
 * 复用同一个 ApprovalQueue 组件，保证动作与接口只有一份实现。
 */
export default function OperationsApprovals() {
  return (
    <div className="page">
      <PageHeader
        title="待我审批"
        description="临时任务与基线变更按你的数据范围汇总；通过后分别进入 WBS / 更新 BAC，驳回必须填写原因。"
      />
      <ApprovalQueue />
    </div>
  );
}
