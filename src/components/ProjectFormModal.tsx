import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, ArrowRight, FileInput } from 'lucide-react';
import { api } from '../lib/api';
import { CURRENT_USER, MEMBERS, PRIORITIES, roleOf } from '../lib/constants';
import { toDateInput, addDays } from '../lib/format';
import type { Project, Requirement } from '../lib/types';
import { FormField, Modal, Spinner } from './ui';
import { MemberPicker } from './MemberPicker';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  initialRequirement?: Requirement | null;
  onCreated: (project: Project) => void;
}

export default function ProjectFormModal({ open, onClose, initialRequirement, onCreated }: Props) {
  const [form, setForm] = useState({
    name: '',
    description: '',
    goal: '',
    owner: CURRENT_USER.name,
    priority: 'P1',
    startDate: toDateInput(new Date()),
    endDate: toDateInput(addDays(new Date(), 30)),
    requirementId: null as number | null
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    if (initialRequirement) {
      setForm({
        name: initialRequirement.title,
        description: initialRequirement.description,
        goal: initialRequirement.businessValue,
        owner: initialRequirement.proposer,
        priority: initialRequirement.priority,
        startDate: toDateInput(new Date()),
        endDate: toDateInput(addDays(new Date(), 30)),
        requirementId: initialRequirement.id
      });
    } else {
      setForm({
        name: '',
        description: '',
        goal: '',
        owner: CURRENT_USER.name,
        priority: 'P1',
        startDate: toDateInput(new Date()),
        endDate: toDateInput(addDays(new Date(), 30)),
        requirementId: null
      });
    }
    setError('');
  }, [open, initialRequirement]);

  // 花名册候选项；兼容需求提出人等历史数据不在花名册中的情况
  const roster = MEMBERS.map((member) => ({ name: member.name, role: roleOf(member.name) }));
  const ownerOptions =
    form.owner && !roster.some((member) => member.name === form.owner)
      ? [{ name: form.owner, role: roleOf(form.owner) }, ...roster]
      : roster;

  const update = (key: keyof typeof form, value: string | number | null) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form.owner) {
      setError('请选择项目负责人');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const result = await api.createProject(form);
      toast(
        initialRequirement ? '需求已成功转化为项目' : '项目创建成功',
        'success'
      );
      onClose();
      onCreated(result.project);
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
      title={initialRequirement ? '需求转为项目' : '创建新项目'}
      subtitle={
        initialRequirement
          ? '以评审通过的需求为起点，补充项目目标与交付周期。'
          : '明确目标、负责人和交付周期，后续可继续拆解任务。'
      }
      width={700}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="project-form" disabled={submitting}>
            {submitting ? <Spinner /> : <ArrowRight size={14} />}
            {initialRequirement ? '创建项目' : '创建项目'}
          </button>
        </>
      }
    >
      <form id="project-form" onSubmit={handleSubmit}>
        {initialRequirement && (
          <div className="linked-requirement">
            <span className="linked-requirement-icon">
              <FileInput size={16} />
            </span>
            <div>
              <span>已关联需求</span>
              <strong>
                {initialRequirement.code} · {initialRequirement.title}
              </strong>
            </div>
          </div>
        )}
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}
        <div className="form-grid">
          <FormField label="项目名称" required span={2}>
            <input
              className="input"
              value={form.name}
              onChange={(event) => update('name', event.target.value)}
              placeholder="例如：客户 360° 视图升级"
              autoFocus
            />
          </FormField>
          <FormField label="项目概述" span={2}>
            <textarea
              className="textarea"
              value={form.description}
              onChange={(event) => update('description', event.target.value)}
              placeholder="描述项目要解决的问题与范围边界"
              rows={3}
            />
          </FormField>
          <FormField label="项目目标" span={2} hint="目标越清晰，后续进度判断越准确。">
            <textarea
              className="textarea"
              value={form.goal}
              onChange={(event) => update('goal', event.target.value)}
              placeholder="例如：上线后核心流程耗时下降 50%，并完成全量用户迁移"
              rows={2}
            />
          </FormField>
          <FormField label="项目负责人" required>
            <MemberPicker
              members={ownerOptions}
              value={form.owner}
              onChange={(value) => update('owner', value as string)}
              mode="single"
              placeholder="输入姓名或角色搜索项目负责人…"
            />
          </FormField>
          <FormField label="优先级">
            <select
              className="select"
              value={form.priority}
              onChange={(event) => update('priority', event.target.value)}
            >
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {priority}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="开始日期">
            <input
              className="input"
              type="date"
              value={form.startDate}
              onChange={(event) => update('startDate', event.target.value)}
            />
          </FormField>
          <FormField label="目标完成日期">
            <input
              className="input"
              type="date"
              value={form.endDate}
              onChange={(event) => update('endDate', event.target.value)}
            />
          </FormField>
        </div>
      </form>
    </Modal>
  );
}
