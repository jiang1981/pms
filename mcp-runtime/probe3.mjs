import fs from 'node:fs';
import { spawn } from 'node:child_process';

const BASE = 'http://127.0.0.1:3321';
const fx = JSON.parse(fs.readFileSync('/workspace/pms-28ibeemc/mcp-runtime/fixtures.json', 'utf8'));
class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {}; if (b !== undefined) h['content-type'] = 'application/json';
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { j = t; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j };
  }
}
const c = new C();
await c.req('POST', '/api/auth/login', { username: 'chenchen', password: 'Passw0rd@2026' });
const tl = await c.req('GET', '/api/auth/tokens');
for (const t of tl.json?.tokens || []) {
  if (!t.revokedAt) await c.req('DELETE', `/api/auth/tokens/${t.id}`);
}
const tok = (await c.req('POST', '/api/auth/tokens', { name: `dbg-${Date.now()}`, scopes: ['issue:read', 'issue:write', 'project:read', 'requirement:read', 'software:read', 'weekly:read', 'links:read'] })).json.plaintext;
console.log('token', tok?.slice(0, 10));
const me = await fetch(BASE + '/api/auth/me', { headers: { authorization: `Bearer ${tok}` } }).then((r) => r.json());
console.log('me.raw', JSON.stringify(me).slice(0, 600));

const p = spawn(process.execPath, ['mcp-server/dist/index.js'], { cwd: '/workspace/pms-28ibeemc/mcp-test', env: { ...process.env, PMS_API_BASE_URL: BASE, PMS_MCP_TOKEN: tok }, stdio: ['pipe', 'pipe', 'pipe'] });
let buf = ''; let id = 1; const pending = new Map();
p.stdout.setEncoding('utf8');
p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; let m; try { m = JSON.parse(line); } catch { continue; } if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result || m.error); pending.delete(m.id); } } });
const req = (method, params) => new Promise((res) => { const i = id++; pending.set(i, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
await req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dbg', version: '1' } });
p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
const issue = Number(fx.issueOwnerResolved);
const r = await fetch(`${BASE}/api/issues/${issue}`, { headers: { authorization: `Bearer ${tok}` } }).then((x) => x.json());
console.log('issue', issue, r.issue?.status, r.issue?.owner, r.issue?.verifier, r.issue?.updatedAt);
const call = await req('tools/call', { name: 'verify_issue', arguments: { issueId: issue, confirm: true, idempotencyKey: `dbg-${Date.now()}`, expectedUpdatedAt: r.issue?.updatedAt } });
console.log('verify', JSON.stringify(call.structuredContent || call).slice(0, 700));
p.kill('SIGTERM');
