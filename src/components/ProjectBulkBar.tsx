import { useMemo, useState } from 'react';
import { Archive, ArchiveRestore, Flag, UserCog, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { PRIORITIES, PRIORITY_META } from '../lib/constants';
import { loadMemberDirectory, membersForScope, useMemberDirectory } from '../lib/memberDirectory';
import type { Priority, ProjectBulkResponse } from '../lib/types';
import { Button } from './ui/button';
import { Modal, Spinner } from './ui';
import { Select } from './ui/select';
import { MemberPicker } from './MemberPicker';
import { useToast } from './Toast';
import { useSession } from '../lib/session';

type BulkAction = 'set_owner' | 'set_priority' | 'archive' | 'unarchive';
type DialogKind = BulkAction | null;

/** 批量操作条：选中项目后浮出，逐项返回成功/失败原因。 */
export function ProjectBulkBar({
  selected,
  onClear,
  onDone
}: {
  selected: number[];
  onClear: () => void;
  onDone: () => void;
}) {
  const { toast } = useToast();
  const { actor } = useSession();
  const directory = useMemberDirectory();
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [owner, setOwner] = useState('');
  const [priority, setPriority] = useState<Priority>('P2');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ProjectBulkResponse | null>(null);

  // R-B2：负责人候选来自服务端成员目录（可订阅），不缓存种子快照
  const members = useMemo(
    () =>
      membersForScope(directory.members, actor).map((member) => ({
        name: member.name,
        role: member.roleLabel,
        employeeId: member.employeeId || ''
      })),
    [directory.members, actor]
  );
  const directoryBlocked =
    directory.status === 'loading' ||
    directory.status === 'error' ||
    (directory.status === 'ready' && members.length === 0);
  const priorityOptions = PRIORITIES.map((item) => ({
    value: item,
    label: PRIORITY_META[item].label,
    dotTone: PRIORITY_META[item].tone
  }));

  if (!selected.length && !result) return null;

  const openDialog = (kind: DialogKind) => {
    setError('');
    setDialog(kind);
  };

  const run = async (action: BulkAction) => {
    setSubmitting(true);
    setError('');
    try {
      const payload =
        action === 'set_owner'
          ? { ids: selected, action, owner }
          : action === 'set_priority'
            ? { ids: selected, action, priority }
            : { ids: selected, action };
      const next = await api.bulkProjects(payload);
      setResult(next);
      setDialog(null);
      toast(
        `成功 ${next.succeeded.length} 项，失败 ${next.failed.length} 项`,
        next.failed.length ? 'error' : 'success'
      );
      // 部分失败时成功项已落库，列表必须刷新，避免界面仍显示旧负责人/优先级/归档态
      if (next.succeeded.length) onDone();
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : '操作失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const closeResult = () => {
    setResult(null);
    onDone();
    onClear();
  };

  return (
    <>
      <div className="sticky bottom-3 z-20 mt-3 rounded-[12px] border border-solid border-[var(--accent-200)] bg-[var(--surface)] px-3 py-2.5 shadow-[var(--shadow-lg)]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[length:var(--text-meta)] font-semibold text-[var(--ink-800)]">
            {selected.length ? `已选 ${selected.length} 个项目` : '批量操作结果'}
          </span>
          {selected.length > 0 && (
            <>
              <Button variant="soft" size="sm" onClick={() => openDialog('set_owner')}>
                <UserCog size={14} /> 改负责人
              </Button>
              <Button variant="soft" size="sm" onClick={() => openDialog('set_priority')}>
                <Flag size={14} /> 改优先级
              </Button>
              <Button variant="soft" size="sm" onClick={() => openDialog('archive')}>
                <Archive size={14} /> 归档
              </Button>
              <Button variant="soft" size="sm" onClick={() => openDialog('unarchive')}>
                <ArchiveRestore size={14} /> 恢复
              </Button>
            </>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm ml-auto"
            onClick={onClear}
            aria-label="清空选择"
          >
            <X size={14} /> 取消选择
          </button>
        </div>

        {result && (
          <div className="mt-2 rounded-[8px] border border-solid border-[var(--line)] bg-[var(--surface-soft)] px-2.5 py-2 text-[length:var(--text-meta)]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-[var(--ink-800)]">
                成功 {result.succeeded.length} 项，失败 {result.failed.length} 项
              </span>
              {result.unchanged > 0 && <span className="text-[var(--ink-500)]">（{result.unchanged} 项值未变化）</span>}
              <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={closeResult}>
                关闭
              </button>
            </div>
            {result.failed.length > 0 && (
              <details className="mt-1">
                <summary className="cursor-pointer text-[var(--danger-700)]">展开失败原因</summary>
                <ul className="m-0 mt-1 list-disc pl-4 text-[var(--ink-600)]">
                  {result.failed.map((item) => (
                    <li key={item.id}>
                      {item.projectCode || `#${item.id}`} {item.name || ''}：{item.message}（{item.errorCode}）
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>

      <Modal
        open={dialog === 'set_owner'}
        onClose={() => !submitting && setDialog(null)}
        title="批量调整负责人"
        subtitle="仅规划中的项目允许批量改负责人；已启动项目请走项目变更审批。"
        width={480}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)} disabled={submitting}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => run('set_owner')}
              disabled={submitting || !owner}
            >
              {submitting ? <Spinner size={15} /> : null}
              确认调整
            </Button>
          </>
        }
      >
        <MemberPicker
          members={members}
          value={owner}
          mode="single"
          onChange={(value) => setOwner(String(value))}
          placeholder={directory.status === 'loading' ? '成员加载中…' : '选择新负责人'}
          label="新负责人"
          disabled={directoryBlocked}
        />
        {(directory.status === 'error' || (directory.status === 'ready' && members.length === 0)) && (
          <p className="form-hint mt-2 flex flex-wrap items-center gap-2 text-[var(--danger-700)]">
            {directory.status === 'error'
              ? `成员目录加载失败：${directory.error || '请稍后重试'}`
              : '成员目录为空，无法调整负责人'}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadMemberDirectory()}>
              重新加载
            </button>
          </p>
        )}
        {error && <p className="form-error mt-2">{error}</p>}
      </Modal>

      <Modal
        open={dialog === 'set_priority'}
        onClose={() => !submitting && setDialog(null)}
        title="批量调整优先级"
        subtitle="终态项目与已归档项目会被逐项拒绝。"
        width={440}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)} disabled={submitting}>
              取消
            </Button>
            <Button variant="primary" onClick={() => run('set_priority')} disabled={submitting}>
              {submitting ? <Spinner size={15} /> : null}
              确认调整
            </Button>
          </>
        }
      >
        <Select<Priority>
          value={priority}
          options={priorityOptions}
          onChange={setPriority}
          ariaLabel="新优先级"
        />
        {error && <p className="form-error mt-2">{error}</p>}
      </Modal>

      <Modal
        open={dialog === 'archive' || dialog === 'unarchive'}
        onClose={() => !submitting && setDialog(null)}
        title={dialog === 'archive' ? '批量归档项目' : '批量恢复项目'}
        subtitle={
          dialog === 'archive'
            ? '只有已完成或已中止的项目可以归档；归档后默认列表不再展示。'
            : '恢复后项目会回到默认列表，归档标记被清除。'
        }
        width={440}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)} disabled={submitting}>
              取消
            </Button>
            <Button
              variant={dialog === 'archive' ? 'danger' : 'primary'}
              onClick={() => run(dialog === 'archive' ? 'archive' : 'unarchive')}
              disabled={submitting}
            >
              {submitting ? <Spinner size={15} /> : null}
              确认{dialog === 'archive' ? '归档' : '恢复'}
            </Button>
          </>
        }
      >
        <p className="m-0 text-[12.5px] text-[var(--ink-600)]">
          将对已选 {selected.length} 个项目执行操作，逐项返回结果，成功项不会因其他项失败而回滚。
        </p>
        {error && <p className="form-error mt-2">{error}</p>}
      </Modal>
    </>
  );
}

export default ProjectBulkBar;
