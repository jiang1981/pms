import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Send } from 'lucide-react';
import { api } from '../lib/api';
import { CURRENT_USER, MEMBERS, roleOf } from '../lib/constants';
import type { ControlSoftware } from '../lib/types';
import { toDateInput } from '../lib/format';
import { FormField, Modal, Spinner } from './ui';
import DatePicker from './DatePicker';
import { MemberPicker } from './MemberPicker';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  software: ControlSoftware | null;
  onPublished: (software: ControlSoftware) => void;
  /** 由项目交付发起的版本会记住归属项目，需求交付阶段才能显示版本号 */
  projectId?: number | null;
  projectLabel?: string;
}

function initialForm() {
  return {
    version: '',
    releaseDate: toDateInput(new Date()),
    notes: '',
    risk: '',
    rollback: '',
    operator: CURRENT_USER.name
  };
}

export default function VersionFormModal({
  open,
  onClose,
  software,
  onPublished,
  projectId = null,
  projectLabel = ''
}: Props) {
  const [form, setForm] = useState(initialForm);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    setForm(initialForm());
    setError('');
  }, [open]);

  // 花名册候选项；兼容历史申请人不在花名册中的情况
  const roster = MEMBERS.map((member) => ({ name: member.name, role: roleOf(member.name) }));
  const operatorOptions =
    form.operator && !roster.some((member) => member.name === form.operator)
      ? [{ name: form.operator, role: roleOf(form.operator) }, ...roster]
      : roster;

  const update = (key: keyof ReturnType<typeof initialForm>, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!software) return;
    setError('');
    setSubmitting(true);
    try {
      const result = await api.submitSoftwareVersion(software.id, { ...form, projectId });
      toast(
        `版本 ${form.version} 已提交评审${projectLabel ? `，并关联项目「${projectLabel}」` : ''}`
      );
      onPublished(result.software);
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
      title="提交新版本评审"
      subtitle={
        software
          ? `${software.name} · 当前版本 ${software.currentVersion}，新版本通过评审后才能发布到现场。`
          : ''
      }      width={680}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="software-version-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Send size={14} />}
            提交评审
          </button>
        </>
      }
    >
      <form id="software-version-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}
        {projectLabel && (
          <p className="version-form-note">
            本次发布由项目「{projectLabel}」的交付发起，提交后需求详情的交付阶段会显示该版本号。
          </p>
        )}
        <div className="form-grid">
          <FormField label="新版本号" required hint="版本号在同一个软件内不可重复。">
            <input
              className="input"
              value={form.version}
              onChange={(event) => update('version', event.target.value)}
              placeholder="例如 7.6 或 V20"
              autoFocus
            />
          </FormField>
          <FormField label="计划发布日期">
            <DatePicker
              value={form.releaseDate}
              onChange={(value) => update('releaseDate', value)}
              ariaLabel="计划发布日期"
              placeholder="选择计划发布日期"
            />
          </FormField>
          <FormField label="申请人">
            <MemberPicker
              members={operatorOptions}
              value={form.operator}
              onChange={(value) => update('operator', value as string)}
              mode="single"
              placeholder="输入姓名或角色搜索申请人…"
            />
          </FormField>
          <FormField label="变更内容" required span={2}>
            <textarea
              className="textarea"
              value={form.notes}
              onChange={(event) => update('notes', event.target.value)}
              placeholder="说明本版本的升级内容、修复项或现场验证计划。"
              rows={3}
            />
          </FormField>
          <FormField label="风险与影响" span={2}>
            <textarea
              className="textarea"
              value={form.risk}
              onChange={(event) => update('risk', event.target.value)}
              placeholder="例如：需要重启趋势服务，预计现场采集中断 15 分钟。"
              rows={2}
            />
          </FormField>
          <FormField label="回滚方案" span={2}>
            <textarea
              className="textarea"
              value={form.rollback}
              onChange={(event) => update('rollback', event.target.value)}
              placeholder="例如：保留上一版本完整工程备份，异常时在维护窗口内回退。"
              rows={2}
            />
          </FormField>
        </div>
      </form>
    </Modal>
  );
}
