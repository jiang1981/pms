import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useToast } from '../components/Toast';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from '../components/ui';
import { toDateInput } from '../lib/format';
import './stage4.css';

export default function Assistant() {
  const { toast } = useToast();
  const [date, setDate] = useState(toDateInput(new Date()));
  const [author, setAuthor] = useState('');
  const draft = useApi(() => api.getAssistantDraft({ date, author: author || undefined }), [date, author]);
  const check = useApi(() => api.getInconsistencies({ date }), [date]);

  const draftLines = draft.data?.lines || [];
  const findings = check.data?.findings || [];
  const grouped = useMemo(() => {
    const map = new Map<string, number>();
    findings.forEach((item) => map.set(item.code, (map.get(item.code) || 0) + 1));
    return map;
  }, [findings]);

  async function copyDraft() {
    if (!draft.data?.text) return;
    try {
      await navigator.clipboard.writeText(draft.data.text);
      toast('日报草稿已复制');
    } catch {
      toast('复制失败，请手动选择文本', 'error');
    }
  }

  return (
    <div className="page page-stage3 page-stage4">
      <PageHeader
        title="智能辅助"
        description="用站内任务、日报与证据生成日报草稿，并识别“描述与进度不一致”的条目。"
        actions={
          <div className="stage3-head-actions">
            <label>
              日期
              <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            </label>
            <label>
              成员
              <input
                placeholder="留空为本人"
                value={author}
                onChange={(event) => setAuthor(event.target.value.trim())}
              />
            </label>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { draft.reload(); check.reload(); }}>
              <RefreshCw size={15} /> 刷新
            </button>
          </div>
        }
      />

      <div className="stage4-grid">
        <section className="panel stage4-panel">
          <header className="panel-head">
            <h3>日报草稿建议</h3>
            <div className="stage4-head-tools">
              <Badge tone={draft.data?.reportId ? 'info' : 'neutral'}>
                {draft.data?.reportId ? `已有${draft.data.reportStatus === 'draft' ? '草稿' : '日报'}` : '当日未填报'}
              </Badge>
              <button type="button" className="btn btn-ghost btn-sm" onClick={copyDraft} disabled={!draft.data?.text}>
                <Copy size={15} /> 复制
              </button>
            </div>
          </header>
          {draft.loading && <LoadingBlock label="正在生成草稿…" />}
          {draft.error && <ErrorBlock message={draft.error} onRetry={draft.reload} />}
          {draft.data && !draftLines.length && (
            <EmptyState title="当日没有分配给我的叶子任务" description="可在项目任务里认领后再生成草稿" />
          )}
          {draftLines.length > 0 && (
            <>
              <div className="stage4-draft-list">
                {draftLines.map((line) => (
                  <article key={line.taskId} className="stage4-draft-item">
                    <div className="stage4-draft-head">
                      <Link to={`/projects/${line.projectId}`} className="stage4-draft-title">
                        {line.projectName}｜{line.taskTitle}
                      </Link>
                      <span>{line.hours == null ? '工时待填' : `${line.hours}h`}</span>
                    </div>
                    <p>{line.note}</p>
                    <div className="stage4-draft-meta">
                      <span>确认进度 {line.confirmedProgress}%</span>
                      <span>剩余 {line.remainingHours}h</span>
                      <span className="muted">{line.reason}</span>
                    </div>
                    {line.evidence.length > 0 && (
                      <div className="evidence-stack stage4-evidence-wrap">
                        {line.evidence.map((evidence) => (
                          <a key={evidence.url} className="evidence-link" href={evidence.url} target="_blank" rel="noreferrer">
                            <Badge tone="info">{evidence.classification.label}</Badge>
                            <span className="evidence-url">{evidence.url}</span>
                          </a>
                        ))}
                      </div>
                    )}
                  </article>
                ))}
              </div>
              <p className="muted stage4-boundary">{draft.data?.boundary}</p>
            </>
          )}
        </section>

        <section className="panel stage4-panel">
          <header className="panel-head">
            <h3>描述与进度不一致</h3>
            <span className="muted">
              {check.data ? `${check.data.summary.items} 条条目，${check.data.summary.total} 处提示` : '—'}
            </span>
          </header>
          {check.loading && <LoadingBlock label="正在核对日报…" />}
          {check.error && <ErrorBlock message={check.error} onRetry={check.reload} />}
          {check.data && (
            <>
              <div className="chip-row stage4-chip-row">
                {check.data.checks.map((rule) => (
                  <span key={rule.code} className={`chip ${grouped.get(rule.code) ? 'is-hit' : ''}`}>
                    {rule.label}
                    <b>{grouped.get(rule.code) || 0}</b>
                  </span>
                ))}
              </div>
              {!findings.length ? (
                <EmptyState title="未发现不一致" description="当日已提交日报的说明、状态与证据相互匹配" />
              ) : (
                <div className="stage4-findings">
                  {findings.map((finding) => (
                    <article key={`${finding.itemId}-${finding.code}`} className={`stage4-finding is-${finding.severity}`}>
                      <div className="stage4-finding-head">
                        <Badge tone={finding.severity === 'warning' ? 'warning' : 'neutral'}>{finding.label}</Badge>
                        <span className="muted">{finding.author}｜{finding.reportDate}</span>
                      </div>
                      <p>{finding.detail}</p>
                      <div className="stage4-finding-foot">
                        <Link to={finding.link}>查看日报 #{finding.reportId}</Link>
                        {finding.taskId && <Link to={`/projects/${finding.projectId}`}>项目任务</Link>}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
