import fs from 'node:fs';
import { spawn } from 'node:child_process';

const BASE = 'http://127.0.0.1:3321';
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
const tok = (await c.req('POST', '/api/auth/tokens', { name: 'probe2', scopes: ['requirement:read', 'project:read', 'issue:read', 'software:read', 'weekly:read', 'links:read', 'requirement:write', 'issue:write', 'project:write'] })).json.plaintext;

const p = spawn(process.execPath, ['mcp-server/dist/index.js'], {
  cwd: '/workspace/pms-28ibeemc/mcp-test',
  env: { ...process.env, PMS_API_BASE_URL: BASE, PMS_MCP_TOKEN: tok },
  stdio: ['pipe', 'pipe', 'pipe']
});
let buf = ''; let id = 1; const pending = new Map();
p.stdout.setEncoding('utf8');
p.stdout.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue; let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result || m.error); pending.delete(m.id); }
  }
});
p.stderr.setEncoding('utf8'); let err = ''; p.stderr.on('data', (d) => { err += d; });
const req = (method, params) => new Promise((res) => { const i = id++; pending.set(i, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
await req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'p2', version: '1' } });
p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
const tools = (await req('tools/list', {})).tools;
const dump = (n) => JSON.stringify(tools.find((t) => t.name === n).inputSchema.properties, null, 0);
console.log('schema.list_requirements', dump('list_requirements'));
const call = async (name, args) => { const r = await req('tools/call', { name, arguments: args }); return r; };
for (const [name, args] of [
  ['list_my_tasks', { size: 3 }],
  ['get_software_version', { softwareId: 1, versionId: 1 }],
  ['get_software_version', { softwareId: 1, version: '6.5' }],
  ['list_upgrade_releases', { size: 3 }],
  ['get_upgrade_release', { releaseId: 1 }],
  ['create_requirement_draft', { title: 'PROBE 草稿', description: 'x', confirm: true, idempotencyKey: 'probe2-key-1' }]
]) {
  const r = await call(name, args);
  console.log('==', name, JSON.stringify(r.structuredContent).slice(0, 600));
}
console.log('stderr', err.slice(0, 300));
p.kill('SIGTERM');
