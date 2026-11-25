import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Rocket } from 'lucide-react';
import { api } from '../lib/api';
import {
  CURRENT_USER,
  MEMBERS,
  SOFTWARE_RELEASE_STATUSES,
  SOFTWARE_STATUS_META,
  roleOf
} from '../lib/constants';
import type { ControlSoftware, SoftwareStatus, SoftwareVersion } from '../lib/types';
import { toDateInput } from '../lib/format';
import { FormField, Modal, Spinner } from './ui';
import DatePicker from './DatePicker';
import { MemberPicker } from './MemberPicker';
import { Select } from './ui/select';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  software: ControlSoftware;
  version: SoftwareVersion | null;
  onDone: (software: ControlSoftware) => void;
}

function initialForm(software: ControlSoftware) {
  const status: SoftwareStatus = software.status === 'published' ? 'published' : 'trial';
  return {
    releaseDate: toDateInput(new Date()),
    status,
    verify: '',
    operator: CURRENT_USER.name
  };
}

export default function VersionPublishModal({
  open,
  onClose,
  software,
  version,
  onDone
}: Props) {
  const [form, setForm] = useState(() => initialForm(software));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    setForm(initialForm(software));
    setError('');
  }, [open, software, version]);

  // 花名册候选项；兼容历史发布人不在花名册中的情况
  const roster = MEMBERS.map((member) => ({ name: member.name, role: roleOf(member.name) }));
  const operatorOptions =
    form.operator && !roster.some((member) => member.name === form.operator)
      ? [{ name: form.operator, role: roleOf(form.operator) }, ...roster]
      : roster;

  const update = <K extends keyof ReturnType<typeof initialForm>>(key: K, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!version) return;
    setError('');
    setSubmitting(true);
    try {
      const result = await api.publishSoftwareVersion(software.id, version.id, {
        releaseDate: form.releaseDate,
        status: form.status,
        verify: form.verify,
        operator: form.operator
      });
      toast(`版本 ${version.version} 已发布到现场`);
      onDone(result.software);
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
      title={`确认发布 ${version?.version ?? ''}`}
      subtitle={`${software.name} · 该版本已完成多角色顺序评审，确认现场发布日期与发布后状态。`}
      width={560}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="software-version-publish-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Rocket size={14} />}
            确认发布
          </button>
        </>
      }
    >
      <form id="software-version-publish-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        {version?.review && (
          <div className="mb-[14px] grid gap-[4px] rounded-[10px] border border-[var(--accent-100)] bg-[var(--accent-50)] px-[12px] py-[11px]">
            <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[color:var(--accent-700)]">评审留痕</span>
            <strong className="text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-900)]">
              {version.review.nodes
                .filter((node) => !node.skipped)
                .map((node) => node.roleLabel)
                .join(' → ')}
            </strong>
            <p className="flex flex-wrap items-center gap-[5px] text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]">
              发起人 {version.review.initiator} · 下发通知人 {version.review.notifiers.join('、')}
            </p>
          </div>
        )}

        <div className="form-grid">
          <FormField label="实际发布日期">
            <DatePicker
              value={form.releaseDate}
              onChange={(value) => update('releaseDate', value)}
              ariaLabel="实际发布日期"
              placeholder="选择实际发布日期"
            />
          </FormField>
          <FormField label="发布后软件状态">
            <Select
              value={form.status}
              options={SOFTWARE_RELEASE_STATUSES.map((status) => ({
                value: status,
                label: SOFTWARE_STATUS_META[status].label
              }))}
              onChange={(value) => update('status', value)}
              ariaLabel="发布后软件状态"
            />
          </FormField>
          <FormField label="现场发布人">
            <MemberPicker
              members={operatorOptions}
              value={form.operator}
              onChange={(value) => update('operator', value as string)}
              mode="single"
              placeholder="输入姓名或角色搜索现场发布人…"
            />
          </FormField>
          <FormField
            label="现场验证说明"
            span={2}
            hint="会追加到版本履历，作为现场发布留痕。"
          >
            <textarea
              className="textarea"
              value={form.verify}
              onChange={(event) => update('verify', event.target.value)}
              placeholder="例如：完成 26 个计量点回归，冗余切换验证通过。"
              rows={3}
            />
          </FormField>
        </div>
      </form>
    </Modal>
  );
}
