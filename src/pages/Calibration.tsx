import { useState } from 'react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useToast } from '../components/Toast';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from '../components/ui';
import type { CalibrationRow, CalibrationSuggestion } from '../lib/types';
import './stage4.css';

function confidenceBadge(row: CalibrationRow) {
  if (row.confidence === 'ok') return <Badge tone="success">样本充足</Badge>;
  if (row.confidence === 'low') return <Badge tone="warning">样本不足</Badge>;
  return <Badge tone="neutral">无样本</Badge>;
}

function ratioText(row: CalibrationRow) {
  if (!row.baselineHours) return '-';
  return `${Math.round((row.actualHours / row.baselineHours) * 1000) / 10}%`;
}

function Table({ title, rows, empty }: { title: string; rows: CalibrationRow[]; empty: string }) {
  return (
    <section className="panel stage4-panel">
      <header className="panel-head">
        <h3>{title}</h3>
        <span className="muted">{rows.length} 组</span>
      </header>
      {rows.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{title.includes('个人') ? '成员' : '任务类型'}</th>
                <th>样本</th>
                <th>基线工时</th>
                <th>实际/预测</th>
                <th>偏差比</th>
                <th>修正系数</th>
                <th>置信度</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <td>
                    <strong>{row.label}</strong>
                  </td>
                  <td>
                    {row.samples}
                    {row.completed ? <span className="muted">（完成 {row.completed}）</span> : null}
                  </td>
                  <td>{row.baselineHours}h</td>
                  <td>{row.actualHours}h</td>
                  <td>{ratioText(row)}</td>
                  <td>
                    <strong className="stage4-coefficient">
                      {row.coefficient == null ? '—' : `× ${row.coefficient.toFixed(2)}`}
                    </strong>
                  </td>
                  <td>{confidenceBadge(row)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState title={empty} description="基线锁定后完成任务，下一次打开会自动累积样本" />
      )}
    </section>
  );
}

export default function Calibration() {
  const { toast } = useToast();
  const [lookback, setLookback] = useState(180);
  const [hours, setHours] = useState('8');
  const [person, setPerson] = useState('');
  const [taskType, setTaskType] = useState('');
  const [suggestion, setSuggestion] = useState<CalibrationSuggestion | null>(null);
  const [busy, setBusy] = useState(false);
  const model = useApi(() => api.getCalibration(lookback), [lookback]);
  const data = model.data;

  async function calculate() {
    const base = Number(hours);
    if (!(base > 0)) {
      toast('基准工时需大于 0', 'error');
      return;
    }
    setBusy(true);
    try {
      const result = await api.suggestBac({ hours: base, userName: person, taskType });
      setSuggestion(result);
    } catch (error) {
      toast(error instanceof Error ? error.message : '计算失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page page-stage3 page-stage4">
      <PageHeader
        title="估算校准"
        description="用带基线的历史任务反推个人与任务类型的估算偏差；只做加权参考，不自动改写任何 BAC。"
        actions={
          <div className="stage3-head-actions">
            <label>
              回看
              <select value={lookback} onChange={(event) => setLookback(Number(event.target.value))}>
                <option value={90}>90 天</option>
                <option value={180}>180 天</option>
                <option value={365}>365 天</option>
              </select>
            </label>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => model.reload()}>
              刷新
            </button>
          </div>
        }
      />

      {model.loading && <LoadingBlock label="正在统计历史偏差…" />}
      {model.error && <ErrorBlock message={model.error} onRetry={model.reload} />}

      {data && (
        <>
          <div className="stage3-summary">
            <div className="stage3-summary-card">
              <span>整体修正系数</span>
              <strong>{data.overall.coefficient == null ? '—' : `× ${data.overall.coefficient.toFixed(2)}`}</strong>
              <em>{data.samples} 个基线任务样本</em>
            </div>
            <div className="stage3-summary-card">
              <span>样本区间</span>
              <strong>{data.from.slice(5)} ~ {data.asOf.slice(5)}</strong>
              <em>回看 {data.config.lookbackDays} 天</em>
            </div>
            <div className="stage3-summary-card">
              <span>收缩先验</span>
              <strong>{data.config.priorHours}h</strong>
              <em>系数钳制 {data.config.minRatio}–{data.config.maxRatio}</em>
            </div>
          </div>

          {data.note && <div className="stage4-note">{data.note}</div>}

          <div className="stage4-grid">
            <Table title="按个人" rows={data.byPerson} empty="暂无可归集的个人样本" />
            <Table title="按任务类型" rows={data.byType} empty="暂无可归集的任务类型样本" />
          </div>

          <div className="stage4-grid">
            <section className="panel stage4-panel">
              <header className="panel-head">
                <h3>估算计算器</h3>
                <span className="muted">个人 → 类型 → 整体，依次取第一个可用系数</span>
              </header>
              <div className="stage4-calc">
                <label>
                  <span>基准工时</span>
                  <input type="number" min={0.5} step={0.5} value={hours} onChange={(event) => setHours(event.target.value)} />
                </label>
                <label>
                  <span>责任人</span>
                  <select value={person} onChange={(event) => setPerson(event.target.value)}>
                    <option value="">不指定</option>
                    {data.byPerson.map((row) => (
                      <option key={row.key} value={row.label}>
                        {row.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>任务类型</span>
                  <select value={taskType} onChange={(event) => setTaskType(event.target.value)}>
                    <option value="">不指定</option>
                    {data.byType.map((row) => (
                      <option key={row.key} value={row.label}>
                        {row.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={calculate}>
                  {busy ? '计算中…' : '计算建议 BAC'}
                </button>
              </div>
              {suggestion && (
                <div className="stage4-suggestion">
                  {suggestion.suggestedBacHours == null ? (
                    <span>{suggestion.note || '样本不足，暂不给出建议'}</span>
                  ) : (
                    <>
                      <strong>{suggestion.suggestedBacHours}h</strong>
                      <span>
                        {suggestion.baseHours}h × {suggestion.coefficient?.toFixed(2)}（{suggestion.source}，样本{' '}
                        {suggestion.samples ?? 0} 个）
                      </span>
                      {suggestion.note && <em>{suggestion.note}</em>}
                    </>
                  )}
                </div>
              )}
            </section>

            <section className="panel stage4-panel">
              <header className="panel-head">
                <h3>计算口径</h3>
                <span className="muted">可复算</span>
              </header>
              <ul className="stage4-list">
                {data.basis.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <p className="muted stage4-boundary">
                没有基线工时的历史任务不进入样本；系数只用于新建任务时的人工参考，不会回写既有任务与项目基线。
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
