import { useMemo, useRef, useState } from 'react';
import { AlertCircle, ShieldCheck } from 'lucide-react';
import { MEMBERS } from '../lib/constants';
import type { ChangeRoleConfig, RequirementFlowStep } from '../lib/types';
import { Modal, Spinner } from './ui';
import RequirementFlowConfig, {
  type RequirementFlowConfigHandle
} from './RequirementFlowConfig';
import './requirement-flow.css';

export interface ProjectChangeFlowInput {
  nodes: { roleKey: string; reviewers: string[] }[];
  notifiers: string[];
}

interface Props {
  open: boolean;
  onClose: () => void;
  roles: ChangeRoleConfig[];
  brief: { title: string; description: string; meta: string };
  notifierDefaults: string[];
  onConfirm: (input: ProjectChangeFlowInput) => Promise<unknown>;
}

/**
 * 项目变更第二步：确认审批节点与审批人。
 * 与需求变更共用 RequirementFlowConfig 的链路交互，变更场景不允许跳过节点。
 */
export default function ProjectChangeFlowModal({
  open,
  onClose,
  roles,
  brief,
  notifierDefaults,
  onConfirm
}: Props) {
  const flowRef = useRef<RequirementFlowConfigHandle>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // ChangeRoleConfig 与需求评审链节点同形，转换后复用同一套链路配置界面
  const steps = useMemo<RequirementFlowStep[]>(
    () =>
      roles.map((role) => ({
        key: role.key,
        label: role.label,
        sequence: role.sequence,
        duty: role.duty,
        candidateSource: role.candidateSource,
        requiredPermission: '',
        defaultReviewers: role.defaultReviewers,
        skippable: false,
        active: true,
        nodeType: role.nodeType,
        checklist: [],
        evidence: { attachmentRequired: '', trial: 'none' },
        candidates: role.candidates,
        trialFields: []
      })),
    [roles]
  );

  const handleConfirm = async () => {
    const flow = flowRef.current?.validate();
    if (!flow) return; // validate 内部已 setError
    setError('');
    setSubmitting(true);
    try {
      await onConfirm({
        nodes: steps.map((step, index) => ({
          roleKey: roles[index].key,
          reviewers: flow.chain[index]?.reviewers ?? []
        })),
        notifiers: flow.notifiers
      });
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="选择变更审批链路"
      subtitle="变更内容已填写完成；确认各审批节点的审批人后提交，变更评审不支持跳过节点。"
      width={900}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            className="btn btn-primary"
            type="button"
            onClick={handleConfirm}
            disabled={submitting}
          >
            {submitting ? <Spinner /> : <ShieldCheck size={14} />}
            提交变更申请
          </button>
        </>
      }
    >
      {error && (
        <div className="form-error">
          <AlertCircle size={14} /> {error}
        </div>
      )}

      <div className="grid gap-1 mt-3 px-3 py-[11px] border border-dashed border-[var(--line-strong)] rounded-[10px] bg-[var(--surface-soft)]">
        <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[var(--ink-400)]">{brief.title}</span>
        <strong className="text-[11px] font-[650] leading-[1.6] text-[var(--ink-900)]">{brief.meta}</strong>
        <p className="text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-500)]">{brief.description}</p>
      </div>

      <RequirementFlowConfig
        ref={flowRef}
        steps={steps}
        notifierOptions={MEMBERS}
        notifierDefaults={notifierDefaults}
        allowSkip={false}
        brief={null}
        resetKey={`${open ? 'open' : 'closed'}-project-change`}
      />
    </Modal>
  );
}
