/**
 * P2 回滚开关（契约 §10.3）：
 * PMS_P2_STATE / PMS_P2_MILESTONE / PMS_P2_BOARD / PMS_P2_TRACE = 1|0，缺省开启。
 * 关闭只影响新入口，不删除已产生的数据。
 */

const DEFAULTS = {
  state: true,
  milestone: true,
  board: true,
  trace: true
};

export function p2Flag(name) {
  const key = String(name || '').toLowerCase();
  if (!(key in DEFAULTS)) return true;
  const raw = process.env[`PMS_P2_${key.toUpperCase()}`];
  if (raw === undefined || raw === '') return DEFAULTS[key];
  return !['0', 'false', 'off', 'no'].includes(String(raw).trim().toLowerCase());
}

export function p2Switches() {
  return {
    state: p2Flag('state'),
    milestone: p2Flag('milestone'),
    board: p2Flag('board'),
    trace: p2Flag('trace')
  };
}
