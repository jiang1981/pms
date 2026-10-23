import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Send } from 'lucide-react';
import { api } from '../lib/api';
import {
  CURRENT_USER,
  ISSUE_TYPE_META,
  ISSUE_TYPES,
  MEMBERS,
  PRIORITIES
} from '../lib/constants';
import type { Issue, IssueType, Project } from '../lib/types';
import { FormField, Modal, Spinner } from './ui';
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
  reporter: CURRENT_USER.name,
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
  const isEdit = Boolean(issue);

  useEffect(() => {
    if (!open) return;
    setError('');
    if (issue) {
      setForm({
        title: issue.title,
        description: issue.description,
        type: issue.type,
        severity: issue.severity,
        owner: issue.owner,
        reporter: issue.reporter,
        dueDate: issue.dueDate || '',
        projectId: issue.projectId ? String(issue.projectId) : ''
      });
    } else {
      setForm({ ...emptyForm, projectId: boundProjectId ? String(boundProjectId) : '' });
    }
    let active = true;
    api
      .getProjects()
      .then((result) => {
        if (active) setProjects(result.projects);
      })
      .catch(() => {
        if (active) setProjects([]);
      });
    return () => {
      active = false;
    };
  }, [open, issue, boundProjectId]);

  const update = (key: keyof typeof emptyForm, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const payload = {
        title: form.title,
        description: form.description,
        type: form.type,
        severity: form.severity,
        owner: form.owner,
        reporter: form.reporter,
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
            <select
              className="select"
              value={form.type}
              onChange={(event) => update('type', event.target.value)}
            >
              {ISSUE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {ISSUE_TYPE_META[type].label}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="严重程度">
            <select
              className="select"
              value={form.severity}
              onChange={(event) => update('severity', event.target.value)}
            >
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {priority}
                  {priority === 'P0' ? ' · 紧急' : priority === 'P1' ? ' · 高' : priority === 'P2' ? ' · 中' : ' · 低'}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="负责人">
            <select
              className="select"
              value={form.owner}
              onChange={(event) => update('owner', event.target.value)}
            >
              {MEMBERS.map((member) => (
                <option key={member.name}>{member.name}</option>
              ))}
            </select>
          </FormField>
          <FormField label="提出人">
            <select
              className="select"
              value={form.reporter}
              onChange={(event) => update('reporter', event.target.value)}
            >
              {MEMBERS.map((member) => (
                <option key={member.name}>{member.name}</option>
              ))}
            </select>
          </FormField>
          {boundProjectId ? (
            <FormField label="关联项目" hint={`新登记的 Issue 会自动归属「${boundProjectName}」。`}>
              <select className="select" value={String(boundProjectId)} disabled>
                <option value={String(boundProjectId)}>{boundProjectName}</option>
              </select>
            </FormField>
          ) : (
            <FormField label="关联项目" hint="关联后可在项目上下文中追踪问题。">
              <select
                className="select"
                value={form.projectId}
                onChange={(event) => update('projectId', event.target.value)}
              >
                <option value="">不关联项目</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.code} · {project.name}
                  </option>
                ))}
              </select>
            </FormField>
          )}
          <FormField label="目标解决日期">
            <input
              className="input"
              type="date"
              value={form.dueDate}
              onChange={(event) => update('dueDate', event.target.value)}
            />
          </FormField>
        </div>
      </form>
    </Modal>
  );
}
