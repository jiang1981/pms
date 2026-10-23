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
      toast(`项目已启动并锁定，状态改为「进行中」，已通知 ${result.notified} 位成员`);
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
      title="启动项目"
      subtitle="启动前会检测项目周期与任务日期是否合理；通过后项目进入「进行中」，周期与任务分解随即锁定。"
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
            确认启动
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
                <span>项目与任务周期衔接合理，可以启动并进入锁定状态。</span>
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
            启动后如需调整项目周期或任务分解，请在详情页发起「项目变更」并按审批链通过。
          </p>
        </div>
      ) : null}
    </Modal>
  );
}
