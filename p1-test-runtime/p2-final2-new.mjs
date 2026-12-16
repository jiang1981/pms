import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const BASE = 'http://127.0.0.1:3311';
const RT = '/workspace/pms-28ibeemc/p1-test-runtime';
const CWD = '/workspace/pms-28ibeemc/p2-final2';
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(status.padEnd(7), id, actual);
};

class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {};
    if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) {
      const [x] = raw.split(';'); const i = x.indexOf('=');
      this.c.set(x.slice(0, i), x.slice(i + 1));
    }
    let j = null; try { j = await r.json(); } catch {}
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j };
  }
}
const code = (r) => r.json?.code || '';

/* ---------- P2U-1 批量验收决策纯函数 ---------- */
const unit = JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', `${RT}/p2-final2-unit.mjs`], { encoding: 'utf8' }).trim().split('\n').pop());
const okUnit = unit.every((x) => x.ok);
rec('P2U-1', '验收', '批量通过确认不自循环', ['import acceptanceDecision 纯函数', '多选未确认/已确认/退回无原因/单条'], '多选首次 confirm，confirmed=true 直接 run；退回无原因 need-reason；单条直接 run',
  unit.map((x) => `${x.name}=${x.got}`).join('; '), okUnit ? 'PASS' : 'FAIL');

/* ---------- 静态契约：抽屉 X 脏态 ---------- */
const board = fs.readFileSync(`${CWD}/src/pages/Board.tsx`, 'utf8');
const drawer = fs.readFileSync(`${CWD}/src/components/Drawer.tsx`, 'utf8');
const hasRequestClose = /const requestClose = \(\) => \{[\s\S]{0,220}if \(!dirty\)[\s\S]{0,160}setConfirmOpen\(true\)/.test(board);
const xUsesRequestClose = /<button[^>]*onClick=\{requestClose\}[^>]*aria-label="关闭"/.test(board) || /<button[^>]*aria-label="关闭"[\s\S]{0,160}onClick=\{requestClose\}/.test(board);
const beforeClose = /onBeforeClose=\{\(\) => \{[\s\S]{0,160}if \(!dirty\) return true;[\s\S]{0,120}setConfirmOpen\(true\);[\s\S]{0,60}return false;/.test(board);
const drawerGuards = /const requestClose = \(\) => \{[\s\S]{0,120}onBeforeClose && !onBeforeClose\(\)[\s\S]{0,60}return;/.test(drawer);
const okX = hasRequestClose && xUsesRequestClose && beforeClose && drawerGuards;
rec('P2U-2', 'UI', '看板抽屉 X 脏态拦截', ['源码契约：X onClick=requestClose', 'requestClose 脏态打开确认', 'Drawer onBeforeClose 统一拦截'],
  'X/关闭/Esc/遮罩均走脏态确认，不直接 onClose', `requestClose=${hasRequestClose}; X=${xUsesRequestClose}; onBeforeClose=${beforeClose}; drawer=${drawerGuards}`, okX ? 'PASS' : 'FAIL');

const admin = new C();
await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });

/* ---------- P2U-3 里程碑点检写回 confidence ---------- */
let ms = await admin.req('GET', '/api/projects/4/milestones');
if (!(ms.json?.items || []).length) {
  await admin.req('POST', '/api/projects/4/milestones/derive', {});
  ms = await admin.req('GET', '/api/projects/4/milestones');
}
const today = new Date().toISOString().slice(0, 10);
const target = (ms.json?.items || []).find(
  (x) => !['achieved', 'cancelled'].includes(x.status) && x.confidence !== 'low' && x.lastCheckpoint?.checkDate !== today
);
const beforeConf = target?.confidence || null;
const ck = target
  ? await admin.req('POST', `/api/projects/4/milestones/${target.id}/checkpoints`, {
      result: 'at_risk', confidence: 'low', note: 'P2U-2 点检信心回写复验'
    })
  : { status: 0 };
const after = target ? await admin.req('GET', '/api/projects/4/milestones') : { json: {} };
const afterConf = (after.json?.items || []).find((x) => x.id === target?.id)?.confidence || null;
const okConf = ck.status === 201 && Boolean(beforeConf) && beforeConf !== 'low' && afterConf === 'low';
rec('P2U-3', '里程碑', '点检写回里程碑 confidence', ['GET 里程碑', 'POST checkpoint result=at_risk confidence=low', 'GET 里程碑'], '点检 200；confidence medium → low',
  `milestone=${target?.id}; 点检=${ck.status}; before=${beforeConf}; after=${afterConf}`, okConf ? 'PASS' : 'FAIL');

/* ---------- P2U-4 补交上一期 200 / 过早周期 409 ---------- */
const su = await admin.req('GET', '/api/projects/4/status-updates');
const options = su.json?.summary?.options || [];
const prev = options.find((x) => x.key === 'previous');
const saved = prev
  ? await admin.req('POST', '/api/projects/4/status-updates', {
      periodStart: prev.periodStart, state: 'on_track', summary: 'P2U-4 补交上一期周状态复验', risks: '', nextSteps: ''
    })
  : { status: 0 };
const earlyStart = prev ? (() => {
  const d = new Date(`${prev.periodStart}T00:00:00`); d.setDate(d.getDate() - 7);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})() : '';
const early = prev
  ? await admin.req('POST', '/api/projects/4/status-updates', {
      periodStart: earlyStart, state: 'on_track', summary: 'P2U-4 过早周期应被拒绝', risks: '', nextSteps: ''
    })
  : { status: 0 };
const su2 = await admin.req('GET', '/api/projects/4/status-updates?scope=history&size=20');
const savedRow = (su2.json?.items || []).find((x) => x.periodStart === prev?.periodStart);
const okPeriod = saved.status === 200 && Boolean(savedRow) && early.status === 409 && code(early) === 'STATUS_UPDATE_PERIOD_CLOSED';
rec('P2U-4', '周状态', '补交上一期 200 与过早周期 409', ['GET 周状态 options', 'POST periodStart=上一期', 'POST periodStart=上上期'], '上一期 200 并成为 latest；更早周期 409 STATUS_UPDATE_PERIOD_CLOSED',
  `上一期=${prev?.periodStart}; 保存=${saved.status}; 历史含上一期=${Boolean(savedRow)} revision=${savedRow?.revision}; 过早=${early.status} ${code(early)}`, okPeriod ? 'PASS' : 'FAIL');

fs.writeFileSync(`${RT}/results-p2-final2-new.json`, JSON.stringify(results, null, 2));
console.log('完成', results.length, results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {}));
