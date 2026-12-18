import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Send } from 'lucide-react';
import { api } from '../lib/api';
import {
  CURRENT_USER,
  ISSUE_TYPE_META,
  ISSUE_TYPES,
  MEMBERS,
  roleOf
} from '../lib/constants';
import type { Issue, IssueType, Project } from '../lib/types';
import { useSession } from '../lib/session';
import { MemberPicker } from './MemberPicker';
import { FormField, Modal, PrioritySelect, Spinner } from './ui';
import DatePicker from './DatePicker';
import { Select } from './ui/select';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved: (issue: Issue) => void;
  issue?: Issue | null;
  boundProjectId?: number;
  boundProjectName?: string;
}

const emptyForm = {
  title: '',
  description: '',
  type: 'risk' as IssueType,
  severity: 'P1',
  owner: CURRENT_USER.name,
  verifier: '',
  dueDate: '',
  projectId: ''
};

export default function IssueFormModal({
  open,
  onClose,
  onSaved,
  issue = null,
  boundProjectId,
  boundProjectName
}: Props) {
  const [form, setForm] = useState(emptyForm);
  const [projects, setProjects] = useState<Project[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();
  const { actor } = useSession();
  const isEdit = Boolean(issue);

  useEffect(() => {
    if (!open) return;
    setError('');
    const fallbackOwner = actor?.name || CURRENT_USER.name;
    if (issue) {
      setForm({
        title: issue.title,
        description: issue.description,
        type: issue.type,
        severity: issue.severity,
        owner: issue.owner,
        verifier: issue.verifier || '',
        dueDate: issue.dueDate || '',
        projectId: issue.projectId ? String(issue.projectId) : ''
      });
    } else {
      setForm({
        ...emptyForm,
        owner: fallbackOwner,
        projectId: boundProjectId ? String(boundProjectId) : ''
      });
    }
    let active = true;
    api
      .getProjects()
      .then((result) => {
        if (!active) return;
        setProjects(result.projects);
      })
      .catch(() => {
        if (active) setProjects([]);
      });
    return () => {
      active = false;
    };
  }, [open, issue, boundProjectId, actor?.name]);

  const update = (key: keyof typeof emptyForm, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const roster = MEMBERS.map((member) => ({ name: member.name, role: roleOf(member.name) }));
  // 兼容历史 Issue 的负责人不在花名册中的情况，避免选择器出现空白值。
  const ownerOptions =
    form.owner && !roster.some((member) => member.name === form.owner)
      ? [{ name: form.owner, role: roleOf(form.owner) }, ...roster]
      : roster;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!form.owner) {
      setError('请选择负责人');
      return;
    }
    if (!isEdit && form.verifier && form.verifier === form.owner) {
      setError('验证人不能与负责人相同，请另选验证人或先设置项目测试负责人');
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        title: form.title,
        description: form.description,
        type: form.type,
        severity: form.severity,
        owner: form.owner,
        verifier: form.verifier || undefined,
        dueDate: form.dueDate,
        projectId: form.projectId ? Number(form.projectId) : null
      };
      const result = issue
        ? await api.updateIssue(issue.id, payload)
        : await api.createIssue(payload);
      toast(issue ? 'Issue 已更新' : 'Issue 已登记，等待处理');
      onSaved(result.issue);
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
      title={isEdit ? '编辑 Issue' : '登记新 Issue'}
      subtitle={
        isEdit
          ? '更新问题信息、负责人或目标解决时间。'
          : '把风险、缺陷或阻塞显性化，指定负责人并设定闭环时间。'
      }
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="issue-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Send size={14} />}
            {isEdit ? '保存修改' : '登记 Issue'}
          </button>
        </>
      }
    >
      <form id="issue-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}
        <div className="form-grid">
          <FormField label="Issue 标题" required span={2}>
            <input
              className="input"
              value={form.title}
              onChange={(event) => update('title', event.target.value)}
              placeholder="用一句话说明问题或风险"
              autoFocus
            />
          </FormField>
          <FormField label="问题描述" required span={2}>
            <textarea
              className="textarea"
              value={form.description}
              onChange={(event) => update('description', event.target.value)}
              placeholder="描述现象、影响范围、复现条件或风险来源，便于负责人快速判断。"
              rows={4}
            />
          </FormField>
          <FormField
            label="Issue 类型"
            hint={ISSUE_TYPE_META[form.type]?.description}
          >
            <Select
              value={form.type}
              options={ISSUE_TYPES.map((type) => ({
                value: type,
                label: ISSUE_TYPE_META[type].label
              }))}
              onChange={(value) => update('type', value)}
              ariaLabel="Issue 类型"
            />
          </FormField>
          <FormField label="严重程度">
            <PrioritySelect
              value={form.severity}
              onChange={(value) => update('severity', value)}
              optionLabel={(priority) =>
                `${priority} · ${priority === 'P0' ? '紧急' : priority === 'P1' ? '高' : priority === 'P2' ? '中' : '低'}`
              }
            />
          </FormField>
          <FormField
            label="负责人"
            hint="默认与提出人（当前登录用户）一致，可手动调整；更换关联项目不会重置负责人。"
          >
            <MemberPicker
              members={ownerOptions}
              value={form.owner}
              onChange={(value) => update('owner', value as string)}
              mode="single"
              placeholder="输入姓名或角色搜索负责人…"
            />
          </FormField>
          <FormField
            label="验证人"
            hint="留空时自动取项目测试负责人；负责人不能验证自己，无可用验证人时请在此指定。"
          >
            <MemberPicker
              members={roster}
              value={form.verifier}
              onChange={(value) => update('verifier', value as string)}
              mode="single"
              placeholder="自动（项目测试负责人 / 提出人）"
            />
          </FormField>
          {boundProjectId ? (
            <FormField label="关联项目" hint={`新登记的 Issue 会自动归属「${boundProjectName}」。`}>
              <Select
                value={String(boundProjectId)}
                options={[{ value: String(boundProjectId), label: boundProjectName ?? `#${boundProjectId}` }]}
                onChange={() => undefined}
                disabled
                ariaLabel="关联项目"
              />
            </FormField>
          ) : (
            <FormField label="关联项目" hint="关联后可在项目上下文中追踪问题。">
              <Select
                value={form.projectId}
                options={[
                  { value: '', label: '不关联项目' },
                  ...projects.map((project) => ({
                    value: String(project.id),
                    label: `${project.code} · ${project.name}`
                  }))
                ]}
                onChange={(value) => update('projectId', value)}
                placeholder="不关联项目"
                ariaLabel="关联项目"
              />
            </FormField>
          )}
          <FormField label="目标解决日期">
            <DatePicker
              value={form.dueDate}
              onChange={(value) => update('dueDate', value)}
              ariaLabel="目标解决日期"
              placeholder="选择目标解决日期"
            />
          </FormField>
        </div>
      </form>
    </Modal>
  );
}
