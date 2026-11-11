import { useState } from 'react';
import { Download, FileText, ImagePlus, MessageCircle, Plus, X } from 'lucide-react';
import { api } from '../lib/api';
import { MEMBERS } from '../lib/constants';
import { formatDateTime } from '../lib/format';
import type { IssueNote, IssueNoteReply } from '../lib/types';
import { Avatar } from './ui';
import DetailKicker from './DetailKicker';
// 复用需求备注的共享样式类名（req-note-* / req-mention-*），不新增一套 CSS。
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
      <span key={`m-${key++}`} className="mention">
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
    <article className="req-note-item">
      <header className="req-note-item-head">
        <span className="req-note-author">
          <Avatar name={note.author} size={14} />
          {note.author}
        </span>
        <time>{formatDateTime(note.createdAt)}</time>
        {note.replyCount > 0 && (
          <button
            type="button"
            className="req-note-reply-toggle"
            onClick={onToggle}
          >
            <MessageCircle size={11} />
            {open ? '收起' : `${note.replyCount} 条回复`}
          </button>
        )}
      </header>
      <p className="req-note-content">{renderWithMentions(note.content)}</p>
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
        <div className="req-note-replies">
          {replies.map((r) => (
            <div key={r.id} className="req-note-reply">
              <header className="req-note-reply-head">
                <Avatar name={r.author} size={11} />
                <span className="req-note-reply-author">{r.author}</span>
                <time>{formatDateTime(r.createdAt)}</time>
              </header>
              <p className="req-note-reply-content">{renderWithMentions(r.content)}</p>
            </div>
          ))}
        </div>
      )}

      {open && (
        <div className="req-note-reply-input">
          <textarea
            value={draft}
            onChange={(e) => onDraft(e.target.value.slice(0, 500))}
            placeholder="回复这条备注，输入 @ 可提及成员..."
            rows={2}
            disabled={replyBusy}
          />
          <div className="req-note-reply-foot">
            <span className="req-note-count">{draft.length}/500</span>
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
        <button type="button" className="req-note-reply-entry" onClick={onToggle}>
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
    <section className="panel req-notes is-in-overview">
      <div className="req-notes-head detail-section-head">
        <div>
          <DetailKicker text="ISSUE NOTES" />
          <h2>Issue 备注</h2>
        </div>
        <span className="req-notes-count">{notes.length} 条</span>
      </div>

      <div className="req-note-input">
        <textarea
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
          <div className="req-mention-popup">
            {mentionCandidates.map((c, idx) => (
              <button
                key={c.name}
                type="button"
                className={`req-mention-item ${idx === mentionPopup.index ? 'is-active' : ''}`}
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
          <div className="req-note-atts">
            {noteAttachments.map((a, i) => (
              <div key={i} className="req-note-att-preview">
                {a.data.startsWith('data:image/') ? (
                  <img src={a.data} alt={a.name} />
                ) : (
                  <FileText size={18} />
                )}
                <span className="req-note-att-name" title={a.name}>
                  {a.name.length > 12 ? a.name.slice(0, 10) + '…' : a.name}
                </span>
                <button
                  type="button"
                  className="req-note-att-rm"
                  onClick={() => setNoteAttachments((prev) => prev.filter((_, j) => j !== i))}
                  title="移除"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="req-note-input-foot">
          <div className="req-note-input-foot-left">
            <label className="req-note-attach-btn" title="添加附件（最多 5 个，单个 10MB）">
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
          <span className={`req-note-count ${noteInput.length >= 450 ? 'is-near' : ''}`}>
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

      {!notes.length && <p className="req-notes-empty">还没有备注，上面添加一条试试～</p>}

      {notes.length > 0 && (
        <div className="req-notes-list">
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
