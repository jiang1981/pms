import { useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { Member, RequirementFlowStep } from '../lib/types';
import type { RequirementFlowStartInput } from '../lib/api';
import { Modal, Spinner } from './ui';
import RequirementFlowConfig, {
  type RequirementFlowBrief,
  type RequirementFlowConfigHandle
} from './RequirementFlowConfig';
import './requirement-flow.css';

export type RequirementFlowMode = 'create' | 'draft' | 'change' | 'resubmit';

export interface RequirementFlowModalProps {
  open: boolean;
  onClose: () => void;
  mode: RequirementFlowMode;
  steps: RequirementFlowStep[];
  brief: RequirementFlowBrief | null;
  notifierOptions?: Member[];
  /** create/draft/resubmit 允许跳过；change 不允许 */
  allowSkip?: boolean;
  /** 外部强制重置 key：变化时重建内部状态（例如打开新需求时） */
  resetKey?: string | number;
  /** 校验通过后调用：父组件负责调 API */
  onConfirm: (flow: RequirementFlowStartInput) => Promise<unknown>;
}

const titleMap: Record<RequirementFlowMode, string> = {
  create: '选择评审链路',
  draft: '选择评审链路',
  change: '选择变更评审链路',
  resubmit: '重新发起评审'
};

const subtitleMap: Record<RequirementFlowMode, string> = {
  create: '已带出审批流默认候选人；检查各节点评审人，确认后正式发起评审。',
  draft: '草稿完善完毕；选择各节点评审人，确认后需求直接进入评审中。',
  change: '变更评审不支持跳过节点；确认后按这条链路发起变更评审。',
  resubmit: '撤回后重新发起评审；检查默认评审人，可改选或调整。'
};

const confirmLabelMap: Record<RequirementFlowMode, string> = {
  create: '发起评审',
  draft: '发起评审',
  change: '发起变更评审',
  resubmit: '发起评审'
};

export default function RequirementFlowModal({
  open,
  onClose,
  mode,
  steps,
  brief,
  notifierOptions,
  allowSkip,
  resetKey,
  onConfirm
}: RequirementFlowModalProps) {
  const flowRef = useRef<RequirementFlowConfigHandle>(null);
  const [submitting, setSubmitting] = useState(false);

  const canSkip = allowSkip ?? mode !== 'change';

  const handleConfirm = async () => {
    const flow = flowRef.current?.validate();
    if (!flow) return; // validate 内部已 setError

    setSubmitting(true);
    try {
      await onConfirm(flow);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={titleMap[mode]}
      subtitle={subtitleMap[mode]}
      width={900}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          <button className="btn btn-primary" onClick={handleConfirm} disabled={submitting} type="button">
            {submitting ? <Spinner /> : <ShieldCheck size={14} />}
            {confirmLabelMap[mode]}
          </button>
        </>
      }
    >
      <RequirementFlowConfig
        ref={flowRef}
        steps={steps}
        notifierOptions={notifierOptions}
        allowSkip={canSkip}
        brief={brief}
        resetKey={`${resetKey ?? ''}-${open ? 'open' : 'closed'}-${mode}`}
      />
    </Modal>
  );
}
