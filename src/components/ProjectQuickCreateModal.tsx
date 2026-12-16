import { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { PRIORITIES, PRIORITY_META } from '../lib/constants';
import { loadMemberDirectory, membersForScope, useMemberDirectory } from '../lib/memberDirectory';
import type { Priority, ProjectListItem } from '../lib/types';
import { Button } from './ui/button';
import { FormField, Modal, Spinner } from './ui';
import { Input } from './ui/input';
import { Select } from './ui/select';
import { MemberPicker } from './MemberPicker';
import { useToast } from './Toast';
import { useSession } from '../lib/session';

const PRIORITY_OPTIONS = PRIORITIES.map((priority) => ({
  value: priority,
  label: PRIORITY_META[priority].label,
  dotTone: PRIORITY_META[priority].tone
}));

/** 轻量快速创建：一次请求建项目 + 可选 4 个标准任务；详细向导仍走原入口。 */
export function ProjectQuickCreateModal({
  open,
  defaultOwner,
  onClose,
  onCreated
}: {
  open: boolean;
  defaultOwner: string;
  onClose: () => void;
  onCreated: (project: ProjectListItem) => void;
}) {
  const { toast } = useToast();
  const { actor } = useSession();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [owner, setOwner] = useState(defaultOwner);
  const [priority, setPriority] = useState<Priority>('P2');
  const [template, setTemplate] = useState<'standard' | 'blank'>('standard');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [fieldError, setFieldError] = useState('');

  // R-B2：成员来自可订阅目录（服务端 active 成员），不再对种子花名册做快照；
  // F3：非全局档位只展示本部门成员，避免选到外部门负责人被服务端 403
  const directory = useMemberDirectory();
  const members = useMemo(
    () =>
      membersForScope(directory.members, actor).map((member) => ({
        name: member.name,
        role: member.roleLabel,
        employeeId: member.employeeId || ''
      })),
    [directory.members, actor]
  );
  const directoryEmpty = directory.status === 'ready' && members.length === 0;
  const directoryFailed = directory.status === 'error';

  useEffect(() => {
    if (!open) return;
    setName('');
    setOwner(defaultOwner);
    setPriority('P2');
    setTemplate('standard');
    setStartDate('');
    setEndDate('');
    setError('');
    setFieldError('');
    const timer = window.setTimeout(() => nameRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open, defaultOwner]);

  const submit = async (event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    if (submitting) return;
    if (name.trim().length < 2) {
      setFieldError('name');
      setError('项目名称至少 2 个字符');
      return;
    }
    setSubmitting(true);
    setError('');
    setFieldError('');
    try {
      const result = await api.quickCreateProject({
        name: name.trim(),
        owner,
        priority,
        template,
        startDate: template === 'standard' && startDate ? startDate : null,
        endDate: template === 'standard' && endDate ? endDate : null
      });
      toast(`已创建 ${result.project.code}，${result.createdTasks} 个任务`);
      onCreated(result.project);
    } catch (requestError) {
      const apiError = requestError instanceof ApiError ? requestError : null;
      setError(requestError instanceof Error ? requestError.message : '创建失败，请稍后重试');
      setFieldError(apiError?.field || '');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title="快速创建项目"
      subtitle="一个表单完成立项；需要拆解任务、关联需求时改用「详细创建」。"
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" onClick={submit} disabled={submitting}>
            {submitting ? <Spinner size={15} /> : <Sparkles size={15} />}
            创建项目
          </Button>
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        <FormField label="项目名称" required span={2} hint={fieldError === 'name' ? error : '2–80 个字符，允许重名'}>
          <Input
            ref={nameRef}
            value={name}
            maxLength={80}
            onChange={(event) => {
              setName(event.target.value);
              if (fieldError === 'name') setError('');
            }}
            placeholder="例如：现场试点"
            aria-invalid={fieldError === 'name'}
          />
        </FormField>

        <FormField label="负责人" hint={fieldError === 'owner' ? error : '默认当前操作人'}>
          <MemberPicker
            members={members}
            value={owner}
            mode="single"
            onChange={(value) => setOwner(String(value))}
            placeholder={directory.status === 'loading' ? '成员加载中…' : '选择负责人'}
            disabled={directory.status === 'loading' || directoryEmpty || directoryFailed}
          />
          {(directoryFailed || directoryEmpty) && (
            <p className="form-hint mt-1 flex flex-wrap items-center gap-2 text-[var(--danger-700)]">
              {directoryFailed ? `成员目录加载失败：${directory.error || '请稍后重试'}` : '成员目录为空，无法选择负责人'}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void loadMemberDirectory()}
              >
                重新加载
              </button>
            </p>
          )}
        </FormField>

        <FormField label="优先级">
          <Select<Priority>
            value={priority}
            options={PRIORITY_OPTIONS}
            onChange={setPriority}
            ariaLabel="项目优先级"
          />
        </FormField>

        <FormField label="任务模板" span={2} hint="标准模板会生成「项目立项 / 方案设计 / 代码开发 / 集成测试」4 个一级任务">
          <div className="segmented inline-flex" role="radiogroup" aria-label="任务模板">
            {[
              { key: 'standard' as const, label: '标准模板' },
              { key: 'blank' as const, label: '空白模板' }
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                role="radio"
                aria-checked={template === item.key}
                className={`cursor-pointer border-0 bg-transparent px-3 py-1.5 text-[12px] ${
                  template === item.key
                    ? 'rounded-[7px] bg-[var(--surface)] font-semibold text-[var(--ink-900)] shadow-[var(--shadow-sm)]'
                    : 'text-[var(--ink-500)]'
                }`}
                onClick={() => setTemplate(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </FormField>

        {template === 'standard' && (
          <>
            <FormField label="开始日期">
              <Input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
            </FormField>
            <FormField label="结束日期" hint={fieldError === 'endDate' ? error : '可留空，由任务日期自动派生'}>
              <Input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
            </FormField>
          </>
        )}

        {error && fieldError !== 'name' && fieldError !== 'owner' && fieldError !== 'endDate' && (
          <p className="form-error col-span-2 m-0" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

export default ProjectQuickCreateModal;
