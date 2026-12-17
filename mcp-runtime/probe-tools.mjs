import { spawn } from 'node:child_process';

const BASE = 'http://127.0.0.1:3321';

class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {};
    if (b !== undefined) h['content-type'] = 'application/json';
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j };
  }
}

class Mcp {
  constructor(env) {
    this.p = spawn(process.execPath, ['mcp-server/dist/index.js'], {
      cwd: '/workspace/pms-28ibeemc/mcp-test',
      env: { ...process.env, PMS_API_BASE_URL: BASE, PMS_MCP_TIMEOUT_MS: '15000', ...env },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.id = 1; this.pending = new Map(); this.buf = ''; this.err = '';
    this.p.stdout.setEncoding('utf8');
    this.p.stdout.on('data', (d) => this.onData(d));
    this.p.stderr.setEncoding('utf8');
    this.p.stderr.on('data', (d) => { this.err = (this.err + d).slice(-2000); });
  }
  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id === undefined || !this.pending.has(m.id)) continue;
      const p = this.pending.get(m.id); this.pending.delete(m.id);
      if (m.error) p.reject(new Error(`${m.error.code}: ${m.error.message}`)); else p.resolve(m.result);
    }
  }
  req(method, params) {
    const id = this.id++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error('timeout ' + method + ' ' + this.err)); }, 20000);
      this.pending.set(id, { resolve: res, reject: rej, timer });
      this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async init() {
    await this.req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } });
    this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
  }
  async tools() { const r = await this.req('tools/list', {}); return r.tools || []; }
  async call(name, args = {}) {
    const r = await this.req('tools/call', { name, arguments: args });
    return { structured: r.structuredContent || {}, isError: r.isError === true, text: (r.content || []).map((x) => x.text || '').join('\n') };
  }
  close() { this.p.kill('SIGTERM'); }
}

const c = new C();
const login = await c.req('POST', '/api/auth/login', { username: 'chenchen', password: 'Passw0rd@2026' });
if (login.status !== 200) throw new Error('login ' + login.status + ' ' + JSON.stringify(login.json));
const tok = await c.req('POST', '/api/auth/tokens', { name: 'probe', scopes: ['requirement:read', 'project:read', 'issue:read', 'software:read', 'weekly:read', 'links:read'] });
console.log('token', tok.status, tok.json?.plaintext?.slice(0, 12));
const m = new Mcp({ PMS_MCP_TOKEN: tok.json.plaintext });
await m.init();
const tools = await m.tools();
for (const t of tools) {
  const props = Object.entries(t.inputSchema?.properties || {}).map(([k, v]) => `${k}${(v.required ? '!' : '')}`).join(',');
  console.log(`${t.name} | ${t.annotations?.readOnlyHint === false ? 'W' : 'R'} | ${props}`);
}
m.close();
