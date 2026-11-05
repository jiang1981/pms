import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, ShieldAlert, ShieldOff } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import type { Project } from '../lib/types';
import { formatDateRange } from '../lib/format';
import { LoadingBlock, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './lifecycle.css';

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
        <div className="launch-check">
          <div className="launch-check-summary">
            <div>
              <span>项目周期</span>
              <strong>{formatDateRange(project.startDate, project.endDate)}</strong>
            </div>
            <div>
              <span>任务条目</span>
              <strong>{check.taskCount} 项</strong>
            </div>
            <div>
              <span>当前完成</span>
              <strong>{project.progress}%</strong>
            </div>
          </div>

          {check.errors.length > 0 ? (
            <section className="launch-check-group is-error">
              <header>
                <ShieldAlert size={14} />
                <strong>需要先修正 {check.errors.length} 个问题</strong>
              </header>
              <ul>
                {check.errors.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ) : (
            <section className="launch-check-group is-pass">
              <CheckCircle2 size={14} />
              <div>
                <strong>日期检测通过</strong>
                <span>项目与任务周期衔接合理，可以发起启动确认并通知任务责任人。</span>
              </div>
            </section>
          )}

          {check.warnings.length > 0 ? (
            <section className="launch-check-group is-warning">
              <header>
                <AlertTriangle size={14} />
                <strong>{check.warnings.length} 条提醒（不影响启动）</strong>
              </header>
              <ul>
                {check.warnings.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <p className="launch-check-note">
            <ShieldOff size={13} />
            发起后项目仍处于「规划中」，全部任务责任人确认后才会进入「进行中」；期间责任人可修改自己负责任务的内容与时间。
          </p>
        </div>
      ) : null}
    </Modal>
  );
}
