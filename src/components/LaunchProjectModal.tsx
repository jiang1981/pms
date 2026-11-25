import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, ShieldAlert, ShieldOff } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import type { Project } from '../lib/types';
import { formatDateRange } from '../lib/format';
import { LoadingBlock, Modal, Spinner } from './ui';
import { useToast } from './Toast';

interface Props {
  project: Project;
  onClose: () => void;
  onLaunched: () => void;
}

export default function LaunchProjectModal({ project, onClose, onLaunched }: Props) {
  const { data, loading, error, reload } = useApi(() => api.getLaunchCheck(project.id), [project.id]);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const { toast } = useToast();

  const check = data?.check ?? null;

  const launch = async () => {
    setSaving(true);
    setFailure('');
    try {
      const result = await api.launchProject(project.id);
      toast(
        result.autoLaunched
          ? '全部任务责任人均为项目负责人，已自动确认并直接进入「进行中」'
          : `已发起启动确认，等待 ${result.startup.pending} 位任务责任人确认；全部确认后项目自动进入「进行中」`
      );
      onLaunched();
      onClose();
    } catch (requestError) {
      setFailure((requestError as Error).message);
      reload();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={saving ? () => undefined : onClose}
      title="发起启动确认"
      subtitle="启动前会检测项目周期与任务日期是否合理；通过后不会立即进入进行中，需全部任务责任人确认后才正式启动并锁定周期。"
      width={640}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            className="btn btn-primary"
            type="button"
            onClick={launch}
            disabled={saving || loading || !check?.ok}
          >
            {saving ? <Spinner /> : <Play size={14} />}
            发起确认
          </button>
        </>
      }
    >
      {loading && <LoadingBlock label="正在检测项目与任务日期…" />}
      {error && <div className="form-error">{error}</div>}
      {failure && <div className="form-error">{failure}</div>}

      {check && !loading ? (
        <div className="grid gap-3">
          <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-2">
            <div className="grid gap-[3px] rounded-[10px] border border-solid border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-2">
              <span className="text-[length:var(--text-meta)] tracking-[0.04em] text-[var(--ink-500)]">项目周期</span>
              <strong className="text-[11.5px] text-[var(--ink-900)]">
                {formatDateRange(project.startDate, project.endDate)}
              </strong>
            </div>
            <div className="grid gap-[3px] rounded-[10px] border border-solid border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-2">
              <span className="text-[length:var(--text-meta)] tracking-[0.04em] text-[var(--ink-500)]">任务条目</span>
              <strong className="text-[11.5px] text-[var(--ink-900)]">{check.taskCount} 项</strong>
            </div>
            <div className="grid gap-[3px] rounded-[10px] border border-solid border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-2">
              <span className="text-[length:var(--text-meta)] tracking-[0.04em] text-[var(--ink-500)]">当前完成</span>
              <strong className="text-[11.5px] text-[var(--ink-900)]">{project.progress}%</strong>
            </div>
          </div>

          {check.errors.length > 0 ? (
            <section className="grid gap-1.5 rounded-[10px] border border-solid border-[var(--danger-100)] bg-[var(--danger-50)] px-3 py-2.5">
              <header className="flex items-center gap-1.5 text-[length:var(--text-meta)] text-[var(--danger-700)]">
                <ShieldAlert size={14} />
                <strong>需要先修正 {check.errors.length} 个问题</strong>
              </header>
              <ul className="m-0 grid gap-1 pl-4">
                {check.errors.map((item) => (
                  <li className="text-[length:var(--text-meta)] leading-[1.55] text-[var(--ink-700)]" key={item}>
                    {item}
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <section className="grid grid-cols-[auto_1fr] items-start gap-1.5 rounded-[10px] border border-solid border-[var(--accent-100)] bg-[var(--accent-50)] px-3 py-2.5 text-[var(--accent-700)]">
              <CheckCircle2 size={14} />
              <div className="grid gap-[2px]">
                <strong className="text-[length:var(--text-meta)]">日期检测通过</strong>
                <span className="text-[length:var(--text-meta)] leading-[1.55] text-[var(--ink-600)]">
                  项目与任务周期衔接合理，可以发起启动确认并通知任务责任人。
                </span>
              </div>
            </section>
          )}

          {check.warnings.length > 0 ? (
            <section className="grid gap-1.5 rounded-[10px] border border-solid border-[var(--warning-100)] bg-[var(--warning-50)] px-3 py-2.5">
              <header className="flex items-center gap-1.5 text-[length:var(--text-meta)] text-[var(--warning-700)]">
                <AlertTriangle size={14} />
                <strong>{check.warnings.length} 条提醒（不影响启动）</strong>
              </header>
              <ul className="m-0 grid gap-1 pl-4">
                {check.warnings.map((item) => (
                  <li className="text-[length:var(--text-meta)] leading-[1.55] text-[var(--ink-700)]" key={item}>
                    {item}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <p className="m-0 flex items-start gap-1.5 text-[length:var(--text-meta)] leading-[1.55] text-[var(--ink-500)]">
            <ShieldOff size={13} />
            发起后项目仍处于「规划中」，全部任务责任人确认后才会进入「进行中」；期间责任人可修改自己负责任务的内容与时间。
          </p>
        </div>
      ) : null}
    </Modal>
  );
}
