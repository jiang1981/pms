import { useState } from 'react';
import { Download, FileText, ImagePlus, MessageCircle, Plus, X } from 'lucide-react';
import { api } from '../lib/api';
import { MEMBERS } from '../lib/constants';
import { formatDateTime } from '../lib/format';
import type { IssueNote, IssueNoteReply } from '../lib/types';
import { Avatar } from './ui';
import DetailKicker from './DetailKicker';
// 已保存附件沿用需求详情的共享类名（req-note-atts-saved / req-note-att-saved），其余样式已工具类化。
import '../pages/requirement-detail.css';

type ToastFn = (message: string, type?: 'success' | 'error') => void;

function renderWithMentions(content: string) {
  const regex = /@([^\s@，。、!！?？,.:：;；\)）\]】>"'\n]+)/g;
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = regex.exec(content)) !== null) {
    if (m.index > lastIdx) parts.push(content.slice(lastIdx, m.index));
    parts.push(
      <span
        key={`m-${key++}`}
        className="mx-[1px] inline-block rounded-[3px] bg-[color-mix(in_srgb,var(--accent-500)_14%,transparent)] px-[4px] text-[12px] font-medium text-[color:var(--accent-600,var(--accent-500))]"
      >
        {m[0]}
      </span>
    );
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < content.length) parts.push(content.slice(lastIdx));
  return parts;
}

/** 单条备注 + 回复展开/收起，交互与需求备注保持一致；展开状态由列表父级统一持有 */
function IssueNoteCard({
  note,
  issueId,
  toast,
  open,
  onToggle,
  draft,
  onDraft
}: {
  note: IssueNote;
  issueId: number;
  toast: ToastFn;
  open: boolean;
  onToggle: () => void;
  draft: string;
  onDraft: (value: string) => void;
}) {
  const [replies, setReplies] = useState<IssueNoteReply[]>(note.replies || []);
  const [replyBusy, setReplyBusy] = useState(false);

  const submitReply = async () => {
    const content = draft.trim();
    if (!content) return;
    setReplyBusy(true);
    try {
      const r = await api.addIssueNoteReply(issueId, note.id, content);
      setReplies((prev) => [...prev, r.reply]);
      onDraft('');
    } catch (error) {
      toast((error as Error)?.message || '回复失败', 'error');
    } finally {
      setReplyBusy(false);
    }
  };

  return (
    <article className="border-t border-[var(--line)] px-[2px] py-[14px] first:border-t-0 first:pt-[4px] last:pb-[2px] max-[561px]:py-[12px]">
      <header className="mb-[7px] flex items-center gap-[8px] text-[11px] text-[color:var(--ink-500)]">
        <span className="inline-flex items-center gap-[5px] text-[12px] font-semibold text-[color:var(--ink-800)]">
          <Avatar name={note.author} size={14} />
          {note.author}
        </span>
        <time className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{formatDateTime(note.createdAt)}</time>
        {note.replyCount > 0 && (
          <button
            type="button"
            className="ml-auto inline-flex cursor-pointer items-center gap-[4px] rounded-[4px] border-0 bg-transparent px-[6px] py-[2px] text-[length:var(--text-meta)] text-[color:var(--ink-400)] transition-[background-color,color] hover:bg-[var(--surface-muted)] hover:text-[color:var(--accent-600)]"
            onClick={onToggle}
          >
            <MessageCircle size={11} />
            {open ? '收起' : `${note.replyCount} 条回复`}
          </button>
        )}
      </header>
      <p className="whitespace-pre-wrap break-words text-[12.5px] leading-[1.55] text-[color:var(--ink-800)]">{renderWithMentions(note.content)}</p>
      {note.attachments.length > 0 && (
        <div className="req-note-atts-saved">
          {note.attachments.map((a) => (
            <a
              key={a.id}
              href={`/api/uploads/${a.storedName}`}
              target="_blank"
              rel="noreferrer"
              className={`req-note-att-saved ${a.mimeType.startsWith('image/') ? 'is-img' : ''}`}
              title={a.name}
            >
              {a.mimeType.startsWith('image/') && a.url ? (
                <img src={a.url} alt={a.name} loading="lazy" />
              ) : (
                <>
                  <FileText size={16} />
                  <span className="req-note-att-saved-info">
                    <strong>{a.name.length > 16 ? a.name.slice(0, 14) + '…' : a.name}</strong>
                    <small>{(a.size / 1024).toFixed(1)} KB</small>
                  </span>
                  <Download size={11} />
                </>
              )}
            </a>
          ))}
        </div>
      )}

      {open && replies.length > 0 && (
        <div className="ml-[8px] mt-[12px] flex flex-col gap-[8px] border-l-2 border-[var(--accent-200)] pl-[14px] pt-[10px]">
          {replies.map((r) => (
            <div key={r.id} className="rounded-[8px] border border-[var(--line-soft)] bg-[var(--surface-soft)] px-[11px] py-[9px]">
              <header className="mb-[4px] flex items-center gap-[6px] text-[length:var(--text-meta)]">
                <Avatar name={r.author} size={11} />
                <span className="text-[11px] font-semibold text-[color:var(--ink-800)]">{r.author}</span>
                <time className="ml-auto text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{formatDateTime(r.createdAt)}</time>
              </header>
              <p className="whitespace-pre-wrap break-words text-[11.5px] leading-[1.5] text-[color:var(--ink-800)]">{renderWithMentions(r.content)}</p>
            </div>
          ))}
        </div>
      )}

      {open && (
        <div className="mt-[8px] flex flex-col gap-[4px]">
          <textarea
            className="resize-y !rounded-[5px] px-[9px] py-[7px] !text-[11.5px] leading-[1.5] max-[561px]:px-[8px] max-[561px]:py-[6px]"
            value={draft}
            onChange={(e) => onDraft(e.target.value.slice(0, 500))}
            placeholder="回复这条备注，输入 @ 可提及成员..."
            rows={2}
            disabled={replyBusy}
          />
          <div className="flex items-center justify-between text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
            <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{draft.length}/500</span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={submitReply}
              disabled={replyBusy || !draft.trim()}
            >
              {replyBusy ? '提交中...' : '回复'}
            </button>
          </div>
        </div>
      )}

      {/* 展开时保留一个收起入口：有回复时头部已有「收起」，无回复时靠这里关闭 */}
      {(!open || note.replyCount === 0) && (
        <button
          type="button"
          className="mt-[10px] inline-flex cursor-pointer items-center gap-[4px] rounded-[12px] border border-[var(--line-soft)] bg-transparent px-[8px] py-[3px] text-[length:var(--text-meta)] text-[color:var(--ink-500)] transition-[border-color,color,background-color] hover:border-[var(--accent-500)] hover:bg-[color-mix(in_srgb,var(--accent-500)_6%,transparent)] hover:text-[color:var(--accent-600)]"
          onClick={onToggle}
        >
          <MessageCircle size={10} />
          {open ? '收起' : '回复'}
        </button>
      )}
    </article>
  );
}

export default function IssueNotes({
  issueId,
  notes,
  toast,
  onChanged
}: {
  issueId: number;
  notes: IssueNote[];
  toast: ToastFn;
  onChanged: () => void;
}) {
  const [noteInput, setNoteInput] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [mentionPopup, setMentionPopup] = useState<{
    query: string;
    start: number;
    index: number;
  } | null>(null);
  const [noteAttachments, setNoteAttachments] = useState<
    { name: string; data: string; type?: string; size: number }[]
  >([]);
  /** 回复手风琴：全列表只允许一条备注处于展开/回复状态，null 表示全部收起 */
  const [openNoteId, setOpenNoteId] = useState<number | null>(null);
  /** 回复草稿按备注 id 保留，切换或收起后不丢 */
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});

  const findMention = (text: string, cursor: number) => {
    let i = cursor - 1;
    while (i >= 0) {
      const ch = text[i];
      if (ch === '@') {
        const prev = i - 1 >= 0 ? text[i - 1] : '';
        if (!prev || /[\s，。、!！?？,.:：;；\)）\]】>"'\n]/.test(prev)) {
          return { start: i, query: text.slice(i + 1, cursor) };
        }
        return null;
      }
      if (/[\s，。、!！?？,.:：;；\)）\]】>"'\n]/.test(ch)) return null;
      i--;
    }
    return null;
  };
  const mentionCandidates = mentionPopup
    ? MEMBERS.filter((m) => m.name.includes(mentionPopup.query)).slice(0, 8)
    : [];

  const pickNoteFiles = async (files: FileList | File[]) => {
    const allowedExt = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'zip'];
    const MAX = 10 * 1024 * 1024;
    const okList: { name: string; data: string; type?: string; size: number }[] = [];
    for (const f of [...files]) {
      if (noteAttachments.length + okList.length >= 5) {
        toast('每条备注最多 5 个附件', 'error');
        break;
      }
      const ext = f.name.split('.').pop()?.toLowerCase() || '';
      if (!allowedExt.includes(ext)) {
        toast(`不支持的格式 .${ext || '未知'}（仅 ${allowedExt.slice(0, 6).join('/')} 等）`, 'error');
        continue;
      }
      if (f.size > MAX) {
        toast(`${f.name} 超过 10MB`, 'error');
        continue;
      }
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(f);
      });
      okList.push({ name: f.name, data: dataUrl, type: f.type, size: f.size });
    }
    if (okList.length) setNoteAttachments((prev) => [...prev, ...okList]);
  };

  const handleAddNote = async () => {
    const content = noteInput.trim();
    if (!content) return;
    if (content.length > 500) {
      toast('备注不能超过 500 字', 'error');
      return;
    }
    setNoteBusy(true);
    try {
      await api.addIssueNote(issueId, content, noteAttachments.length ? noteAttachments : undefined);
      setNoteInput('');
      setNoteAttachments([]);
      toast('备注已添加');
      onChanged();
    } catch (error) {
      toast((error as Error)?.message || '添加备注失败', 'error');
    } finally {
      setNoteBusy(false);
    }
  };

  const insertMention = (name: string, popup: { start: number; query: string }) => {
    const newText =
      noteInput.slice(0, popup.start) +
      `@${name} ` +
      noteInput.slice(popup.start + popup.query.length + 1);
    setNoteInput(newText.slice(0, 500));
    setMentionPopup(null);
  };

  return (
    <section className="panel mt-0 p-[24px_26px] max-[761px]:p-[18px_19px] max-[561px]:p-[16px]">
      <div className="detail-section-head mb-[16px] flex items-start !gap-[8px]">
        <div>
          <DetailKicker text="ISSUE NOTES" />
          <h2>Issue 备注</h2>
        </div>
        <span className="mt-[3px] flex-none text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{notes.length} 条</span>
      </div>

      <div className="relative mb-[12px] border-b border-[var(--line-soft)] pb-[12px]">
        <textarea
          className="resize-y !rounded-[6px] px-[10px] py-[8px] leading-[1.5]"
          value={noteInput}
          onChange={(e) => setNoteInput(e.target.value.slice(0, 500))}
          onKeyDown={(e) => {
            if (!mentionPopup || mentionCandidates.length === 0) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setMentionPopup({
                ...mentionPopup,
                index: Math.min(mentionPopup.index + 1, mentionCandidates.length - 1)
              });
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setMentionPopup({ ...mentionPopup, index: Math.max(mentionPopup.index - 1, 0) });
            } else if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              insertMention(mentionCandidates[mentionPopup.index].name, mentionPopup);
            } else if (e.key === 'Escape') {
              setMentionPopup(null);
            }
          }}
          onClick={(e) => {
            const cursor = (e.target as HTMLTextAreaElement).selectionStart;
            const m = findMention(noteInput, cursor);
            if (m) {
              setMentionPopup({ start: m.start, query: m.query, index: 0 });
            } else if (mentionPopup) {
              setMentionPopup(null);
            }
          }}
          onKeyUp={(e) => {
            const cursor = (e.target as HTMLTextAreaElement).selectionStart;
            const m = findMention(noteInput, cursor);
            if (m) {
              if (!mentionPopup || mentionPopup.start !== m.start || mentionPopup.query !== m.query) {
                setMentionPopup({ start: m.start, query: m.query, index: 0 });
              }
            } else if (mentionPopup) {
              setMentionPopup(null);
            }
          }}
          placeholder="添加一条备注，输入 @ 可提及成员（最多 500 字）..."
          rows={2}
          disabled={noteBusy}
        />
        {mentionPopup && mentionCandidates.length > 0 && (
          <div className="absolute z-20 max-h-[200px] min-w-[140px] max-w-[200px] overflow-y-auto rounded-[6px] border border-[var(--line)] bg-[var(--surface)] p-[3px] shadow-[var(--shadow-card)]">
            {mentionCandidates.map((c, idx) => (
              <button
                key={c.name}
                type="button"
                className={`flex w-full cursor-pointer items-center gap-[6px] rounded-[4px] border-0 px-[8px] py-[5px] text-left text-[12px] text-[color:var(--ink-800)] ${idx === mentionPopup.index ? 'bg-[color-mix(in_srgb,var(--accent-500)_12%,var(--surface-soft))]' : 'bg-transparent hover:bg-[color-mix(in_srgb,var(--accent-500)_12%,var(--surface-soft))]'}`}
                onMouseEnter={() => setMentionPopup({ ...mentionPopup, index: idx })}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(c.name, mentionPopup);
                }}
              >
                <Avatar name={c.name} size={12} />
                <span>{c.name}</span>
              </button>
            ))}
          </div>
        )}

        {noteAttachments.length > 0 && (
          <div className="mt-[4px] flex flex-wrap gap-[6px] pb-[2px]">
            {noteAttachments.map((a, i) => (
              <div key={i} className="relative flex items-center gap-[4px] rounded-[4px] border border-[var(--line-soft)] bg-[var(--surface-soft)] py-[3px] pl-[3px] pr-[5px] text-[11px]">
                {a.data.startsWith('data:image/') ? (
                  <img src={a.data} alt={a.name} className="h-[28px] w-[28px] rounded-[3px] object-cover" />
                ) : (
                  <FileText size={18} className="text-[color:var(--ink-400)]" />
                )}
                <span className="max-w-[70px] overflow-hidden text-ellipsis whitespace-nowrap text-[color:var(--ink-700)]" title={a.name}>
                  {a.name.length > 12 ? a.name.slice(0, 10) + '…' : a.name}
                </span>
                <button
                  type="button"
                  className="inline-flex h-[16px] w-[16px] items-center justify-center rounded-[3px] border-0 bg-transparent text-[color:var(--ink-300)] hover:bg-[var(--danger-soft)] hover:text-[color:var(--danger)]"
                  onClick={() => setNoteAttachments((prev) => prev.filter((_, j) => j !== i))}
                  title="移除"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="mt-[6px] flex items-center justify-between gap-[6px] max-[561px]:flex-wrap">
          <div className="flex items-center">
            <label className="inline-flex cursor-pointer items-center gap-[3px] rounded-[4px] px-[7px] py-[3px] text-[11px] text-[color:var(--ink-500)] transition-[background-color,color] hover:bg-[var(--surface-soft)] hover:text-[color:var(--ink-700)]" title="添加附件（最多 5 个，单个 10MB）">
              <ImagePlus size={13} />
              <Plus size={11} />
              <input
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.gif,.webp,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip"
                hidden
                onChange={(e) => {
                  if (e.target.files) pickNoteFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
          <span className={`select-none text-[length:var(--text-meta)] ${noteInput.length >= 450 ? 'text-[color:var(--warning)]' : 'text-[color:var(--ink-400)]'}`}>
            {noteInput.length}/500
            {noteAttachments.length > 0 && ` · ${noteAttachments.length} 个附件`}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleAddNote}
            disabled={noteBusy || !noteInput.trim()}
          >
            {noteBusy ? '提交中...' : '添加备注'}
          </button>
        </div>
      </div>

      {!notes.length && (
        <p className="mx-0 mt-[6px] px-[2px] text-[11.5px] leading-[1.5] text-[color:var(--ink-400)]">还没有备注，上面添加一条试试～</p>
      )}

      {notes.length > 0 && (
        <div className="flex flex-col">
          {notes.map((note) => (
            <IssueNoteCard
              key={note.id}
              note={note}
              issueId={issueId}
              toast={toast}
              open={openNoteId === note.id}
              onToggle={() => setOpenNoteId((prev) => (prev === note.id ? null : note.id))}
              draft={replyDrafts[note.id] ?? ''}
              onDraft={(value) => setReplyDrafts((prev) => ({ ...prev, [note.id]: value }))}
            />
          ))}
        </div>
      )}
    </section>
  );
}
