import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useToast } from '../components/Toast';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from '../components/ui';
import './stage4.css';

function currentQuarter() {
  const now = new Date();
  return `${now.getFullYear()}Q${Math.floor(now.getMonth() / 3) + 1}`;
}

export default function RuleTuning() {
  const { toast } = useToast();
  const [period, setPeriod] = useState(currentQuarter());
  const [input, setInput] = useState(currentQuarter());
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const review = useApi(() => api.getTuningReview(period), [period]);
  const data = review.data;

  function toggle(key: string) {
    setSelected((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]));
  }

  async function apply() {
    if (!selected.length) return;
    setBusy(true);
    try {
      const result = await api.applyTuning(period, selected);
      if (result.applied.length) {
        toast(`已应用 ${result.applied.length} 项调整`);
        setSelected([]);
        review.reload();
      } else {
        toast(result.message || '没有可应用的建议', 'error');
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : '应用失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page page-stage3 page-stage4">
      <PageHeader
        title="规则调优"
        description="按季度复核预警阈值与健康度权重；只给建议，需人工勾选后应用，并留下季度快照与审计。"
        actions={
          <div className="stage3-head-actions">
            <label>
              周期
              <input
                value={input}
                placeholder="2026Q4"
                onChange={(event) => setInput(event.target.value.trim())}
                onBlur={() => /^\d{4}Q[1-4]$/.test(input) && setPeriod(input)}
              />
            </label>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => review.reload()}>
              <RefreshCw size={15} /> 刷新
            </button>
          </div>
        }
      />

      {review.loading && <LoadingBlock label="正在复核本期规则…" />}
      {review.error && <ErrorBlock message={review.error} onRetry={review.reload} />}

      {data && (
        <>
          <div className="stage3-summary">
            <div className="stage3-summary-card">
              <span>预警处理样本</span>
              <strong>{data.evidence.alerts.decisions}</strong>
              <em>
                期内 {data.evidence.alerts.total} 条，未关闭 {data.evidence.alerts.open} 条
              </em>
            </div>
            <div className="stage3-summary-card">
              <span>误报率</span>
              <strong>
                {data.evidence.alerts.falsePositiveRate == null
                  ? '—'
                  : `${Math.round(data.evidence.alerts.falsePositiveRate * 100)}%`}
              </strong>
              <em>调优线 {Math.round(data.config.falsePositiveRate * 100)}%</em>
            </div>
            <div className="stage3-summary-card">
              <span>健康历史</span>
              <strong>{data.evidence.health.days} 天</strong>
              <em>
                覆盖 {data.evidence.health.projects} 个项目，防抖维持 {data.evidence.health.flips} 次
              </em>
            </div>
            <div className="stage3-summary-card">
              <span>复核窗口</span>
              <strong>
                {data.from.slice(5)} ~ {data.to.slice(5)}
              </strong>
              <em>回看 {data.config.reviewDays} 天</em>
            </div>
          </div>

          {data.notes.length > 0 && (
            <div className="stage4-notes">
              {data.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          )}

          <div className="stage4-grid">
            <section className="panel stage4-panel">
              <header className="panel-head">
                <h3>预警证据</h3>
                <span className="muted">按规则聚合</span>
              </header>
              {data.evidence.alerts.byRule.length ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>规则</th>
                        <th>总数</th>
                        <th>未关闭</th>
                        <th>红级</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.evidence.alerts.byRule.map((row) => (
                        <tr key={row.ruleCode}>
                          <td>{row.ruleCode}</td>
                          <td>{row.total}</td>
                          <td>{row.open}</td>
                          <td>{row.red}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState title="期内没有预警" description="没有样本时不会给出阈值调整建议" />
              )}
            </section>

            <section className="panel stage4-panel">
              <header className="panel-head">
                <h3>健康度扣分占比</h3>
                <span className="muted">调优线 {Math.round(data.config.weightShareLimit * 100)}%</span>
              </header>
              {data.evidence.health.dimensions.length ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>维度</th>
                        <th>扣分</th>
                        <th>占比</th>
                        <th>当前权重</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.evidence.health.dimensions.map((row) => (
                        <tr key={row.key}>
                          <td>{row.label}</td>
                          <td>{row.deduction}</td>
                          <td className={row.share > data.config.weightShareLimit ? 'stage4-over' : ''}>
                            {Math.round(row.share * 100)}%
                          </td>
                          <td>{row.weight}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState title="期内没有健康度历史" description="健康度快照生成后这里会显示扣分结构" />
              )}
            </section>
          </div>

          <section className="panel stage4-panel">
            <header className="panel-head">
              <h3>调优建议</h3>
              <div className="stage4-head-tools">
                <span className="muted">已应用 {data.appliedKeys.length} 项</span>
                <button type="button" className="btn btn-primary btn-sm" disabled={busy || !selected.length} onClick={apply}>
                  {busy ? '应用中…' : `应用所选（${selected.length}）`}
                </button>
              </div>
            </header>
            {data.suggestions.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th />
                      <th>建议</th>
                      <th>当前 → 建议</th>
                      <th>依据</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.suggestions.map((row) => (
                      <tr key={row.key}>
                        <td>
                          <input
                            type="checkbox"
                            checked={row.applied || selected.includes(row.key)}
                            disabled={row.applied}
                            onChange={() => toggle(row.key)}
                          />
                        </td>
                        <td>
                          <strong>{row.label}</strong>
                          <div className="muted">{row.key}</div>
                        </td>
                        <td>
                          {row.current} → <strong>{row.suggested}</strong>
                        </td>
                        <td className="stage4-reason">{row.reason}</td>
                        <td>{row.applied ? <Badge tone="success">已应用</Badge> : <Badge tone="neutral">待确认</Badge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title="本期不建议调整" description="误报率或扣分结构未超过调优线" />
            )}
          </section>

          {data.history.length > 0 && (
            <section className="panel stage4-panel">
              <header className="panel-head">
                <h3>应用历史</h3>
                <span className="muted">最近 {data.history.length} 次</span>
              </header>
              <ul className="stage4-list stage4-list-tight">
                {data.history.map((row) => (
                  <li key={`${row.period}-${row.createdAt}`}>
                    <strong>{row.period}</strong> · {row.operator || '—'} · {new Date(row.createdAt).toLocaleString('zh-CN')} ·
                    应用 {row.appliedKeys.length} 项：{row.appliedKeys.join('、')}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
