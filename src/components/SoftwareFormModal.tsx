import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Send } from 'lucide-react';
import { api } from '../lib/api';
import {
  CURRENT_USER,
  LICENSE_TYPES,
  MEMBERS,
  SOFTWARE_CATEGORIES,
  SOFTWARE_STATUS_META,
  SOFTWARE_STATUSES,
  roleOf
} from '../lib/constants';
import type { ControlSoftware, SoftwareStatus } from '../lib/types';
import { toDateInput } from '../lib/format';
import { FormField, Modal, Spinner } from './ui';
import DatePicker from './DatePicker';
import { MemberPicker } from './MemberPicker';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved: (software: ControlSoftware) => void;
  software?: ControlSoftware | null;
}

interface FormState {
  name: string;
  category: string;
  vendor: string;
  currentVersion: string;
  status: SoftwareStatus;
  owner: string;
  location: string;
  licenseType: string;
  licenseExpiry: string;
  description: string;
  releaseDate: string;
  versionNotes: string;
}

function emptyForm(): FormState {
  return {
    name: '',
    category: SOFTWARE_CATEGORIES[0],
    vendor: '',
    currentVersion: '',
    status: 'pending',
    owner: CURRENT_USER.name,
    location: '',
    licenseType: LICENSE_TYPES[0],
    licenseExpiry: '',
    description: '',
    releaseDate: toDateInput(new Date()),
    versionNotes: ''
  };
}

export default function SoftwareFormModal({ open, onClose, onSaved, software = null }: Props) {
  const [form, setForm] = useState<FormState>(emptyForm);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();
  const isEdit = Boolean(software);

  useEffect(() => {
    if (!open) return;
    setError('');
    if (software) {
      setForm({
        name: software.name,
        category: software.category,
        vendor: software.vendor,
        currentVersion: software.currentVersion,
        status: software.status,
        owner: software.owner,
        location: software.location,
        licenseType: software.licenseType,
        licenseExpiry: software.licenseExpiry || '',
        description: software.description,
        releaseDate: toDateInput(new Date()),
        versionNotes: ''
      });
    } else {
      setForm(emptyForm());
    }
  }, [open, software]);

  // 花名册候选项；兼容历史软件负责人不在花名册中的情况
  const roster = MEMBERS.map((member) => ({ name: member.name, role: roleOf(member.name) }));
  const ownerOptions =
    form.owner && !roster.some((member) => member.name === form.owner)
      ? [{ name: form.owner, role: roleOf(form.owner) }, ...roster]
      : roster;

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (software) {
        const result = await api.updateSoftware(software.id, {
          name: form.name,
          category: form.category,
          vendor: form.vendor,
          status: form.status,
          owner: form.owner,
          location: form.location,
          licenseType: form.licenseType,
          licenseExpiry: form.licenseExpiry || null,
          description: form.description
        });
        toast('软件信息已更新');
        onSaved(result.software);
      } else {
        const result = await api.createSoftware(form);
        toast('工控软件已登记');
        onSaved(result.software);
      }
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
      title={isEdit ? '编辑软件信息' : '登记工控软件'}
      subtitle={
        isEdit
          ? '维护软件的基础信息、发布状态与授权信息。'
          : '登记现场工控软件的版本、授权与部署位置，纳入统一资产台账。'
      }
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="software-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Send size={14} />}
            {isEdit ? '保存修改' : '登记软件'}
          </button>
        </>
      }
    >
      <form id="software-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}
        <div className="form-grid">
          <FormField label="软件名称" required span={2}>
            <input
              className="input"
              value={form.name}
              onChange={(event) => update('name', event.target.value)}
              placeholder="例如 iFIX 组态监控平台"
              autoFocus
            />
          </FormField>
          <FormField label="软件类别">
            <select
              className="select"
              value={form.category}
              onChange={(event) => update('category', event.target.value)}
            >
              {SOFTWARE_CATEGORIES.map((category) => (
                <option key={category}>{category}</option>
              ))}
            </select>
          </FormField>
          <FormField label="供应商">
            <input
              className="input"
              value={form.vendor}
              onChange={(event) => update('vendor', event.target.value)}
              placeholder="例如 Siemens"
            />
          </FormField>
          {!isEdit && (
            <FormField label="当前版本" required hint="登记后新版本需提交评审，通过后才能发布。">
              <input
                className="input"
                value={form.currentVersion}
                onChange={(event) => update('currentVersion', event.target.value)}
                placeholder="例如 7.5 SP2"
              />
            </FormField>
          )}
          <FormField label="发布状态">
            <select
              className="select"
              value={form.status}
              onChange={(event) => update('status', event.target.value as SoftwareStatus)}
            >
              {SOFTWARE_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {SOFTWARE_STATUS_META[status].label}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="负责人">
            <MemberPicker
              members={ownerOptions}
              value={form.owner}
              onChange={(value) => update('owner', value as string)}
              mode="single"
              placeholder="输入姓名或角色搜索负责人…"
            />
          </FormField>
          <FormField label="部署位置">
            <input
              className="input"
              value={form.location}
              onChange={(event) => update('location', event.target.value)}
              placeholder="例如 一号产线 · 总装控制室"
            />
          </FormField>
          <FormField label="授权方式">
            <select
              className="select"
              value={form.licenseType}
              onChange={(event) => update('licenseType', event.target.value)}
            >
              {LICENSE_TYPES.map((license) => (
                <option key={license}>{license}</option>
              ))}
            </select>
          </FormField>
          <FormField
            label="授权到期日"
            hint={form.licenseType === '永久授权' ? '永久授权可以留空。' : '到期前 45 天会进入临期提醒。'}
          >
            <DatePicker
              value={form.licenseExpiry}
              onChange={(value) => update('licenseExpiry', value)}
              ariaLabel="授权到期日"
              placeholder="选择授权到期日"
            />
          </FormField>
          {!isEdit && (
            <FormField label="首次发布日期">
              <DatePicker
                value={form.releaseDate}
                onChange={(value) => update('releaseDate', value)}
                ariaLabel="首次发布日期"
                placeholder="选择首次发布日期"
              />
            </FormField>
          )}
          <FormField label="软件说明" span={2}>
            <textarea
              className="textarea"
              value={form.description}
              onChange={(event) => update('description', event.target.value)}
              placeholder="说明软件承担的工控职责、覆盖产线或关键约束。"
              rows={3}
            />
          </FormField>
          {!isEdit && (
            <FormField label="版本说明" span={2} hint="记录当前版本的用途或变更，作为版本履历的起点。">
              <textarea
                className="textarea"
                value={form.versionNotes}
                onChange={(event) => update('versionNotes', event.target.value)}
                placeholder="例如：完成基线部署，接入 4 台 PLC 与 2 套机器人控制柜。"
                rows={3}
              />
            </FormField>
          )}
        </div>
      </form>
    </Modal>
  );
}
