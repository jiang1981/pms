import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FileInput,
  Flag,
  GitMerge,
  ScrollText,
  ShieldOff,
  X
} from 'lucide-react';
import { api } from '../lib/api';
import { CURRENT_USER, MEMBERS, PRIORITIES, REQUIREMENT_STATUS_META } from '../lib/constants';
import { addDays, formatDate, toDateInput } from '../lib/format';
import type { Priority, Requirement } from '../lib/types';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import { EmptyState, FormField, LoadingBlock, PageHeader, Spinner } from '../components/ui';
import './projects.css';

const steps = [
  { icon: FileInput, title: '确认需求结论', text: '立项信息默认沿用评审通过的需求，可在此调整范围与目标。' },
  { icon: Flag, title: '明确责任与周期', text: '负责人负责推进点检，起止日期决定后续时间进度基线。' },
  { icon: ScrollText, title: '拆解任务交付', text: '创建后进入项目详情继续拆解任务、指定责任人并启动项目。' }
];

export default function ProjectCreate() {
  const [searchParams] = useSearchParams();
  const requirementId = searchParams.get('requirementId');
  const requirementIds = searchParams.get('requirementIds');
  // 合并立项时第一条为主需求，其余记为附属需求
  const linkedIds = useMemo(() => {
    const ids = (requirementIds || '').split(',').map((value) => Number(value.trim()));
    const valid = ids.filter((value) => Number.isInteger(value) && value > 0);
    const single = Number(requirementId);
    if (!valid.length && Number.isInteger(single) && single > 0) return [single];
    return valid.length ? Array.from(new Set(valid)) : [];
  }, [requirementId, requirementIds]);
  const navigate = useNavigate();
  const { toast } = useToast();
  const { actor, can } = useSession();

  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [loadingRequirement, setLoadingRequirement] = useState(linkedIds.length > 0);
  const [form, setForm] = useState({
    name: '',
    description: '',
    goal: '',
    owner: actor?.name ?? CURRENT_USER.name,
    priority: 'P1',
    startDate: toDateInput(new Date()),
    endDate: toDateInput(addDays(new Date(), 30))
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!linkedIds.length) {
      setRequirements([]);
      setLoadingRequirement(false);
      return;
    }
    let active = true;
    setLoadingRequirement(true);
    Promise.all(linkedIds.map((id) => api.getRequirement(id).then((result) => result.requirement)))
      .then((items) => {
        if (!active) return;
        const invalid = items.find((item) => item.status !== 'approved');
        if (invalid) {
          toast('该需求当前不可转为项目', 'error');
          navigate(`/requirements/${invalid.id}`, { replace: true });
          return;
        }
        const outsider = items.find((item) => !item.canConvert);
        if (outsider) {
          toast(`只有「${outsider.code}」审批流中提交过结论的成员可以把它立项`, 'error');
          navigate(`/requirements/${outsider.id}`, { replace: true });
          return;
        }
        setRequirements(items);
        const startDate = toDateInput(new Date());
        const highest = items.reduce<Priority>(
          (best, item) => (PRIORITIES.indexOf(item.priority) < PRIORITIES.indexOf(best) ? item.priority : best),
          'P3'
        );
        const expected = items
          .map((item) => item.expectedDate ?? '')
          .filter((value) => value >= startDate)
          .sort()[0];
        setForm((prev) => ({
          ...prev,
          name: items[0].title,
          description: items.map((item) => item.description).filter(Boolean).join('\n\n'),
          goal: items.map((item) => item.businessValue).filter(Boolean).join('\n'),
          owner: items[0].proposer || prev.owner,
          priority: highest,
          endDate: expected ?? prev.endDate
        }));
      })
      .catch((requestError: Error) => {
        if (!active) return;
        toast(requestError.message, 'error');
        navigate('/requirements', { replace: true });
      })
      .finally(() => {
        if (active) setLoadingRequirement(false);
      });
    return () => {
      active = false;
    };
  }, [linkedIds, navigate, toast]);

  const isMerge = requirements.length > 1;
  const mainRequirement = requirements[0] ?? null;

  const canSubmit = useMemo(() => {
    // 关联需求时以服务端判定为准：创建项目权限 + 本人在这条需求的审批链上给出过结论
    if (requirements.length) return requirements.every((item) => item.canConvert);
    return can('project:create');
  }, [can, requirements]);

  const update = (key: keyof typeof form, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const removeRequirement = (id: number) => {
    setRequirements((current) => current.filter((item) => item.id !== id));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const ids = requirements.map((item) => item.id);
      const { project } = await api.createProject({
        ...form,
        requirementId: ids[0] ?? null,
        requirementIds: ids
      });
      toast(
        ids.length > 1 ? `${ids.length} 条需求已合并立项` : ids.length ? '需求已成功转化为项目' : '项目创建成功',
        'success'
      );
      navigate(`/projects/${project.id}`, { replace: true });
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  if (linkedIds.length && loadingRequirement) {
    return (
      <div className="page projects-page">
        <LoadingBlock label="正在读取需求信息" />
      </div>
    );
  }

  if (!canSubmit) {
    return (
      <div className="page projects-page">
        <EmptyState
          icon={ShieldOff}
          title="当前角色没有立项权限"
          description={
            requirements.length
              ? '需求立项只由这条需求审批流中提交过结论、且具备 project:create 权限的成员发起。'
              : '「创建项目」需要 project:create 权限，请联系系统管理员在角色设置中开放。'
          }
          action={
            <button className="btn btn-secondary" onClick={() => navigate('/projects')}>
              返回项目管理
            </button>
          }
        />
      </div>
    );
  }

  const days = Math.max(
    1,
    Math.round(
      (new Date(form.endDate).getTime() - new Date(form.startDate).getTime()) / 86_400_000
    ) + 1
  );

  return (
    <div className="page projects-page project-create-page">
      <Link to={mainRequirement ? `/requirements/${mainRequirement.id}` : '/projects'} className="back-link">
        <ArrowLeft size={14} />
        {mainRequirement ? '返回需求详情' : '返回项目管理'}
      </Link>

      <PageHeader
        eyebrow={mainRequirement ? '需求转化' : '交付中心'}
        title={isMerge ? '多条需求合并立项' : mainRequirement ? '审核通过并关联项目' : '创建新项目'}
        description={
          mainRequirement
            ? '需求已完成评审，补充项目目标与交付周期即可立项，立项后仍可继续拆解任务。'
            : '明确目标、负责人和交付周期，创建后可继续拆解任务并安排进度点检。'
        }
        actions={
          <>
            <button className="btn btn-ghost" onClick={() => navigate(-1)} disabled={submitting}>
              取消
            </button>
            <button className="btn btn-primary" type="submit" form="project-create-form" disabled={submitting}>
              {submitting ? <Spinner /> : <ArrowRight size={14} />}
              {isMerge ? '合并并创建项目' : mainRequirement ? '转化并创建项目' : '创建项目'}
            </button>
          </>
        }
      />

      <div className="project-create-layout">
        <form id="project-create-form" className="panel project-create-form" onSubmit={handleSubmit}>
          {requirements.length > 0 && (
            <div className="linked-requirement">
              <span className="linked-requirement-icon">
                {isMerge ? <GitMerge size={16} /> : <FileInput size={16} />}
              </span>
              <div className="linked-requirement-body">
                <span>{isMerge ? `已关联 ${requirements.length} 条需求 · 合并立项` : '已关联需求'}</span>
                <ul>
                  {requirements.map((item, index) => (
                    <li key={item.id}>
                      <strong>{item.code}</strong>
                      <p>{item.title}</p>
                      <em>
                        {index === 0 ? '主需求' : REQUIREMENT_STATUS_META[item.status]?.label ?? '评审通过'}
                        {item.expectedDate ? ` · 期望 ${formatDate(item.expectedDate)}` : ''}
                      </em>
                      {isMerge && (
                        <button
                          type="button"
                          className="linked-requirement-remove"
                          onClick={() => removeRequirement(item.id)}
                          aria-label={`不纳入 ${item.code}`}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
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
            <FormField label="项目负责人" required hint="负责人可拆解任务、点检进度并提交周报。">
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
            <FormField label="目标完成日期" hint={`周期共 ${days} 天`}>
              <input
                className="input"
                type="date"
                value={form.endDate}
                onChange={(event) => update('endDate', event.target.value)}
              />
            </FormField>
          </div>
        </form>

        <aside className="project-create-aside">
          <section className="panel project-create-steps">
            <h3>
              <CheckCircle2 size={15} />
              立项三步
            </h3>
            <ol>
              {steps.map((step) => (
                <li key={step.title}>
                  <span className="project-create-step-icon">
                    <step.icon size={14} />
                  </span>
                  <div>
                    <strong>{step.title}</strong>
                    <p>{step.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <section className="panel project-create-note">
            <strong>提交后会发生什么</strong>
            <p>
              项目创建后状态为「规划中」，可继续拆解任务、指定多个责任人；点击启动项目会校验周期与任务日期，通过后锁定基线并进入「进行中」。
            </p>
            {mainRequirement && (
              <p>
                {isMerge
                  ? `${requirements.length} 条需求状态将同步为「已立项」，并在项目详情保留各自的需求评审留痕。`
                  : `需求 <strong>{mainRequirement.code}</strong> 状态将同步为「已立项」，并在项目详情保留需求评审留痕。`}
              </p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
