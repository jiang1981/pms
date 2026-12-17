import { useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useToast } from './Toast';
import { Select } from './ui/select';
import { Badge, Spinner } from './ui';

/**
 * P1.5 项目测试负责人（test_lead）：
 * 项目负责人/管理员维护；Issue 创建时默认取第一位 test_lead 作为验证人。
 */
export default function ProjectTestLeads({ projectId }: { projectId: number }) {
  const { data, loading, error, reload } = useApi(() => api.getProjectMembers(projectId), [projectId]);
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState('');

  if (loading && !data) return <span className="text-[11px] text-[color:var(--ink-400)]">正在读取测试负责人…</span>;
  if (error) return <span className="text-[11px] text-[color:var(--danger-600)]">{error}</span>;

  const leads = data?.members.filter((member) => member.role === 'test_lead') ?? [];
  const candidates = data?.candidates ?? [];
  const canManage = Boolean(data?.canManage);

  const addLead = async (userName: string) => {
    if (!userName) return;
    setBusy(true);
    try {
      await api.addProjectMember(projectId, { userName, role: 'test_lead' });
      toast(`${userName} 已设为测试负责人`);
      setPick('');
      reload();
    } catch (requestError) {
      toast((requestError as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const demote = async (memberId: number, userName: string) => {
    setBusy(true);
    try {
      await api.updateProjectMember(projectId, memberId, 'member');
      toast(`${userName} 已改为项目成员`);
      reload();
    } catch (requestError) {
      toast((requestError as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!leads.length && !canManage) return null;

  return (
    <section
      className="overview-panel panel mb-[14px] min-w-0 px-[var(--overview-list-inset)] py-[11px]"
      aria-label="项目测试负责人"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="inline-flex items-center gap-1 text-[11px] font-[650] tracking-[0.04em] text-[var(--ink-400)]">
          <ShieldCheck size={12} aria-hidden="true" />
          TEST LEAD
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {leads.length ? (
            leads.map((lead) => (
              <span
                key={lead.id}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--surface-soft)] px-2 py-[3px] text-[11px] font-[600] text-[var(--ink-700)]"
              >
                {lead.userName}
                {canManage ? (
                  <button
                    type="button"
                    className="text-[color:var(--ink-300)] hover:text-[color:var(--danger-600)]"
                    title="取消测试负责人"
                    disabled={busy}
                    onClick={() => demote(lead.id, lead.userName)}
                  >
                    <X size={11} />
                  </button>
                ) : null}
              </span>
            ))
          ) : (
            <span className="text-[11px] text-[color:var(--ink-400)]">尚未设置，Issue 默认由提出人验证</span>
          )}
          {leads.length ? <Badge tone="info">Issue 默认验证人：{leads[0].userName}</Badge> : null}
        </div>
        {canManage ? (
          <div className="flex flex-none items-center gap-2">
            {busy ? <Spinner /> : null}
            <Select
              className="w-[150px]"
              value={pick}
              options={[
                { value: '', label: '添加测试负责人' },
                ...candidates.map((item) => ({ value: item.name, label: item.name }))
              ]}
              onChange={(value) => {
                setPick(value);
                void addLead(value);
              }}
              ariaLabel="添加测试负责人"
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
