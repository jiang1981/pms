import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import type { ProjectHealth } from '../lib/types';
import { Badge, EmptyState } from './ui';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { useToast } from './Toast';

const LEVEL_LABEL: Record<string, string> = { green: '绿', yellow: '黄', red: '红' };
const LEVEL_TONE: Record<string, 'success' | 'warning' | 'danger'> = {
  green: 'success',
  yellow: 'warning',
  red: 'danger'
};

function formatScore(value: number | null | undefined) {
  return value == null ? '-' : Number(value).toFixed(1);
}

function TrendBars({ points }: { points: ProjectHealth['trend'] }) {
  if (!points.length) return <span className="muted">暂无历史</span>;
  const max = Math.max(100, ...points.map((point) => point.score));
  return (
    <div className="health-trend" aria-label="健康度趋势">
      {points.map((point) => (
        <div
          key={point.date}
          className={`health-trend-bar level-${point.level}`}
          style={{ height: `${Math.max(8, (point.score / max) * 100)}%` }}
          title={`${point.date}｜${formatScore(point.score)} 分｜${LEVEL_LABEL[point.level] || point.level}`}
        >
          <span>{formatScore(point.score)}</span>
        </div>
      ))}
    </div>
  );
}

export function HealthScoreCard({
  health,
  onSaved,
  defaultExpanded = false
}: {
  health: ProjectHealth;
  onSaved?: (next: ProjectHealth) => void;
  defaultExpanded?: boolean;
}) {
  const { toast } = useToast();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [deviation, setDeviation] = useState(health.notes?.deviation || '');
  const [mitigation, setMitigation] = useState(health.notes?.mitigation || '');
  const [saving, setSaving] = useState(false);

  const triggeredRules = useMemo(
    () => (health.forcedRules || []).filter((rule) => rule.triggered),
    [health.forcedRules]
  );

  async function saveNote() {
    setSaving(true);
    try {
      const result = await api.saveHealthNote(health.projectId, { deviation, mitigation });
      toast('偏差说明已保存', 'success');
      onSaved?.(result.health);
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={`health-card ${expanded ? 'is-expanded' : ''}`}>
      <div className="health-card-head">
        <div className="health-score-block">
          <div className={`health-score level-${health.level}`}>
            {formatScore(health.score)}
            <span>分</span>
          </div>
          <div>
            <div className="health-headline">
              <Badge tone={LEVEL_TONE[health.level]} dot>
                {health.label}
              </Badge>
              <span className="muted">
                {health.lifecycle
                  ? '生命周期状态，不参与五维评分'
                  : `生效 ${LEVEL_LABEL[health.level]}｜当日计算 ${LEVEL_LABEL[health.rawLevel]}`}
              </span>
              {health.dataLow && <Badge tone="warning">数据可信度低</Badge>}
              {health.notesMissing && <Badge tone="danger">缺偏差说明</Badge>}
            </div>
            <div className="health-sub">
              {health.lifecycle ? (
                <span>
                  {health.date}｜项目已进入「{health.label}」，健康度按生命周期展示，不再计算偏差说明。
                </span>
              ) : health.pendingChange ? (
                <span className="health-pending">{health.pendingChange.message}</span>
              ) : (
                <span>
                  {health.date}｜
                  {health.rules.pvDisabled
                    ? `PV 占比 ${(health.rules.pvRatio * 100).toFixed(1)}%，SPI/CPI 不参与评分`
                    : `SPI ${health.earned.spi ?? '-'}｜CPI ${health.earned.cpi ?? '-'}｜预计完工 ${
                        health.earned.forecastFinishDate || '-'
                      }`}
                </span>
              )}
            </div>
          </div>
        </div>
        {!health.lifecycle && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起解释' : '展开解释'}
          </button>
        )}
      </div>

      {!health.lifecycle && (
        <div className="health-dim-strip">
          {health.dimensions.map((dim) => (
            <div key={dim.key} className={`health-dim-chip ${dim.enabled ? '' : 'is-disabled'}`}>
              <span>{dim.label}</span>
              <strong>{dim.enabled ? dim.score : '不计分'}</strong>
              <em>权重 {dim.effectiveWeight}%</em>
            </div>
          ))}
        </div>
      )}

      {expanded && !health.lifecycle && (
        <div className="health-detail">
          <div className="health-grid">
            <div>
              <h4>五维拆解</h4>
              <div className="health-table-wrap">
                <Table dense>
                  <TableHeader>
                    <TableRow>
                      <TableHead>维度</TableHead>
                      <TableHead>得分</TableHead>
                      <TableHead>权重</TableHead>
                      <TableHead>计算依据</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {health.dimensions.map((dim) => (
                      <TableRow key={dim.key} className={dim.enabled ? '' : 'is-muted'}>
                        <TableCell>{dim.label}</TableCell>
                        <TableCell>
                          <strong>{dim.enabled ? dim.score : '不参与'}</strong>
                        </TableCell>
                        <TableCell>{dim.effectiveWeight}%</TableCell>
                        <TableCell>
                          <div>{dim.valueLabel}</div>
                          <div className="muted">{dim.reason}</div>
                          {!!dim.drill.length && (
                            <div className="health-drill">
                              {dim.drill.slice(0, 4).map((item) => (
                                <Link key={`${item.type}-${item.id}`} to={item.link} className="health-drill-link">
                                  {item.type === 'task' ? '任务' : item.type === 'member' ? '成员' : item.type === 'report' ? '日报' : item.type === 'issue' ? '风险' : '项目'}：
                                  {item.title}
                                </Link>
                              ))}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>

            <div>
              <h4>扣分 TOP3</h4>
              {health.deductions.length ? (
                <ol className="health-deductions">
                  {health.deductions.map((item) => (
                    <li key={item.dimension}>
                      <div>
                        <strong>{item.dimensionLabel}</strong>
                        <span className="health-minus">-{item.points} 分</span>
                      </div>
                      <div className="muted">{item.reason}</div>
                      {!!item.drill.length && (
                        <div className="health-drill">
                          {item.drill.slice(0, 3).map((drill) => (
                            <Link key={`${drill.type}-${drill.id}`} to={drill.link} className="health-drill-link">
                              {drill.title}
                            </Link>
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              ) : (
                <EmptyState title="没有扣分项" description="五维均为满分或未参与评分" />
              )}

              <h4>强制规则</h4>
              <ul className="health-rules">
                {health.forcedRules.map((rule) => (
                  <li key={rule.code} className={rule.triggered ? `is-${rule.level}` : ''}>
                    <Badge tone={rule.triggered ? (rule.level === 'red' ? 'danger' : rule.level === 'yellow' ? 'warning' : 'neutral') : 'neutral'}>
                      {rule.triggered ? '已触发' : '未触发'}
                    </Badge>
                    <span>{rule.label}</span>
                    <em>{rule.detail}</em>
                    {rule.triggered && rule.link && <Link to={rule.link}>查看</Link>}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="health-grid health-grid-wide">
            <div>
              <h4>近 10 次趋势</h4>
              <TrendBars points={health.trend} />
              <p className="muted health-note-line">
                防抖：需连续 {health.rules.stabilizeWorkdays} 个工作日满足才变色；阈值绿 ≥{health.rules.green}、黄 ≥
                {health.rules.yellow}。
              </p>
            </div>
            <div>
              <h4>规则与配置（appConfig）</h4>
              <div className="health-config-list">
                {health.rules.configs.map((item) => (
                  <div key={item.key}>
                    <span>{item.label}</span>
                    <code>
                      {item.key}={JSON.stringify(item.value)}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {health.notesRequired && (
            <div className="health-note-form">
              <h4>偏差说明与应对措施（黄/红项目必填）</h4>
              <label>
                <span>偏差说明</span>
                <textarea
                  value={deviation}
                  onChange={(event) => setDeviation(event.target.value)}
                  placeholder="说明与计划的偏差、影响范围"
                  rows={2}
                />
              </label>
              <label>
                <span>应对措施</span>
                <textarea
                  value={mitigation}
                  onChange={(event) => setMitigation(event.target.value)}
                  placeholder="责任人、完成时间、纠偏动作"
                  rows={2}
                />
              </label>
              <div className="health-note-actions">
                <span className="muted">
                  {health.notes ? `最近更新：${health.notes.updatedBy} ${health.notes.updatedAt?.slice(0, 16).replace('T', ' ')}` : '尚未填写'}
                </span>
                <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={saveNote}>
                  {saving ? '保存中…' : '保存说明'}
                </button>
              </div>
            </div>
          )}

          <div className="health-triggered">
            {triggeredRules.length ? (
              triggeredRules.map((rule) => (
                <Badge key={rule.code} tone={rule.level === 'red' ? 'danger' : 'warning'}>
                  {rule.label}：{rule.detail}
                </Badge>
              ))
            ) : (
              <span className="muted">未触发强制规则</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
