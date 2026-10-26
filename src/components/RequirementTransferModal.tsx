import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, ArrowRightLeft } from 'lucide-react';
import { api } from '../lib/api';
import { MEMBERS, roleOf } from '../lib/constants';
import type { Requirement } from '../lib/types';
import { Avatar, FormField, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  onClose: () => void;
  requirement: Requirement;
  onTransferred: () => void;
}

/** 需求接收人变更责任人：把需求移交给花名册里的另一位同事跟进 */
export default function RequirementTransferModal({ open, onClose, requirement, onTransferred }: Props) {
  const [recipient, setRecipient] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (open) {
      setRecipient('');
      setReason('');
      setError('');
    }
  }, [open, requirement.id]);

  const options = MEMBERS.filter((member) => member.name !== requirement.recipient);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!recipient) {
      setError('请选择移交对象');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await api.transferRequirement(requirement.id, { recipient, reason: reason.trim() });
      toast(`已将需求责任人移交给 ${recipient}`);
      onTransferred();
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
      title="移交需求责任人"
      subtitle={`${requirement.code} · ${requirement.title}`}
      width={520}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="requirement-transfer-form" disabled={submitting}>
            {submitting ? <Spinner /> : <ArrowRightLeft size={14} />}
            确认移交
          </button>
        </>
      }
    >
      <form id="requirement-transfer-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}
        <div className="form-grid">
          <FormField label="当前责任人" span={2}>
            <div className="transfer-current">
              <Avatar name={requirement.recipient || requirement.proposer} size={24} />
              <strong>{requirement.recipient || '待指定'}</strong>
              <em>移交后该需求由新责任人组织评审与跟进</em>
            </div>
          </FormField>
          <FormField label="移交给" required span={2}>
            <select className="select" value={recipient} onChange={(event) => setRecipient(event.target.value)}>
              <option value="">请选择接收人</option>
              {options.map((member) => (
                <option key={member.name} value={member.name}>
                  {member.name} · {roleOf(member.name)}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="移交说明" span={2} hint="说明移交原因或需要对方接手的事项，随通知一并送达。">
            <textarea
              className="textarea"
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="例如：该需求以后端改造为主，交由周扬组织评审。"
            />
          </FormField>
        </div>
      </form>
    </Modal>
  );
}
