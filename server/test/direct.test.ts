import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';

// The direct data channel (#29), end to end on real listeners: the public (Funnel) one issues tickets, the data one
// takes the socket, and API calls over it are replayed with the session's own rights.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-direct-test-'));
process.env.CCC_HOME = home;
const { defaultConfig } = await import('../config.ts');
const { Store } = await import('../db.ts');
const { writeAuth, sessionHash, newSessionId, SESSION_COOKIE } = await import('../auth.ts');
const { startServer } = await import('../http.ts');
const { Tickets } = await import('../direct.ts');

const freePort = () => new Promise<number>((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
const HOST = 'box.example.ts.net', ORIGIN = `https://${HOST}`;
let server: http.Server, store: InstanceType<typeof Store>, pubPort = 0, dataPort = 0, sid = '';

// Only what the routes used here touch; anything else answers with an empty list.
const mgr = new Proxy(new EventEmitter() as any, {
  get(t, k) {
    if (k in t) return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
    if (k === 'voice') return { available: false, reason: 'test' };
    if (k === 'limits') return null;
    return () => [];
  },
});

before(async () => {
  writeAuth({ label: 'owner', totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', lastStep: 0, recoveryHashes: [] });
  store = new Store(path.join(home, 'ccc.db'));
  const cfg = { ...defaultConfig(), port: await freePort(), publicPort: (pubPort = await freePort()), publicHosts: [HOST], dataPort: (dataPort = await freePort()), dataUrl: '' };
  cfg.dataUrl = `ws://127.0.0.1:${dataPort}/ws`;
  server = startServer(cfg, { token: 'owner-token', hookToken: 'hook', vapidPublicKey: '', vapidPrivateKey: '' }, store, mgr, { count: () => 0, send: async () => {} } as any);
  await new Promise((r) => setTimeout(r, 300));
  sid = newSessionId();
  store.addSession(sessionHash(sid), Date.now() + 3600_000, 'test', 'code', null, '127.0.0.1');
});
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(home, { recursive: true, force: true }); });

function call(port: number, method: string, p: string, headers: Record<string, string>, body?: string): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve({ status: res.statusCode!, json: s ? JSON.parse(s) : null }));
    });
    r.on('error', reject); r.end(body);
  });
}
const ticket = (cookieSid = sid) => call(pubPort, 'POST', '/api/data-ticket', { host: HOST, origin: ORIGIN, 'x-ccc': '1', cookie: `${SESSION_COOKIE}=${cookieSid}`, 'content-type': 'application/json' }, '{}');
/** Open the direct socket; resolves with it (and its hello) or the HTTP status it was refused with. */
function openDirect(t: string, origin = ORIGIN): Promise<{ ws: WebSocket; hello: any } | { refused: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${dataPort}/ws?ticket=${encodeURIComponent(t)}`, { headers: { origin } });
    ws.once('message', (m) => resolve({ ws, hello: JSON.parse(String(m)) }));
    ws.on('unexpected-response', (_q, res) => resolve({ refused: res.statusCode ?? 0 }));
    ws.on('error', () => {});
  });
}
let rid = 0;
function rpc(ws: WebSocket, method: string, p: string, body?: unknown): Promise<any> {
  const id = ++rid;
  return new Promise((resolve) => {
    const on = (m: any) => { const f = JSON.parse(String(m)); if (f.type === 'rpc.res' && f.id === id) { ws.off('message', on); resolve(f); } };
    ws.on('message', on);
    ws.send(JSON.stringify({ type: 'rpc', id, method, path: p, body }));
  });
}

test('a ticket needs a signed-in session, and the page\'s x-ccc header', async () => {
  assert.equal((await ticket('not-a-session')).status, 401);
  const r = await call(pubPort, 'POST', '/api/data-ticket', { host: HOST, origin: ORIGIN, cookie: `${SESSION_COOKIE}=${sid}` }, '{}');
  assert.equal(r.status, 403);
  const ok = await ticket();
  assert.equal(ok.status, 200);
  assert.equal(ok.json.proto, 1);
  assert.match(ok.json.url, /\/ws$/);
});

test('a ticket opens one socket, only from the Origin it was issued to, and only once', async () => {
  const t = (await ticket()).json.ticket;
  assert.deepEqual(await openDirect(t, 'https://evil.example'), { refused: 401 });
  assert.deepEqual(await openDirect(t), { refused: 401 }, 'tried once already: gone');
  const t2 = (await ticket()).json.ticket;
  const o = await openDirect(t2);
  assert.ok('ws' in o);
  assert.equal(o.hello.direct, true);
  assert.equal(o.hello.proto, 1);
  assert.deepEqual(await openDirect(t2), { refused: 401 }, 'replayed');
  assert.deepEqual(await openDirect('made-up'), { refused: 401 });
  o.ws.close();
});

test('API calls over the socket run with the session\'s rights; sign-in routes stay on Funnel', async () => {
  const o = await openDirect((await ticket()).json.ticket);
  assert.ok('ws' in o);
  const st = await rpc(o.ws, 'GET', '/api/state');
  assert.equal(st.status, 200);
  assert.ok(Array.isArray(JSON.parse(st.body).agents));
  for (const p of ['/api/logout', '/api/login', '/api/auth/passkey/register-options', '/api/data-ticket']) {
    const r = await rpc(o.ws, 'POST', p, {});
    assert.equal(r.http, true, p);
  }
  assert.equal((await rpc(o.ws, 'GET', '/hook/abc')).http, true, 'only /api/ paths');
  // Other spellings of a refused route are refused too; a path HTTP can't carry doesn't take the server down.
  for (const p of ['/api/x/../logout', '/api/%2E%2E/api/login', '//evil.example/api/state', 'http://evil.example/api/state', '/api/auth%2Fpasskey'])
    assert.equal((await rpc(o.ws, 'POST', p, {})).http ?? (await rpc(o.ws, 'POST', p, {})).status !== 200, true, p);
  for (const p of ['/api/x y', '/api/\u00ff\u2603', '/api/a\r\nX-Evil: 1']) {
    const r = await rpc(o.ws, 'GET', p);
    assert.ok(r.http === true || r.status === 404, `${p}: ${JSON.stringify(r).slice(0, 80)}`);
  }
  assert.equal((await rpc(o.ws, 'GET', '/api/state')).status, 200, 'still serving after the odd paths');
  // Signed out elsewhere: the very next call is refused, as it would be over HTTP.
  store.dropSession(sessionHash(sid));
  assert.equal((await rpc(o.ws, 'GET', '/api/state')).status, 401);
  assert.equal((await call(pubPort, 'GET', '/api/state', { host: HOST, origin: ORIGIN, cookie: `${SESSION_COOKIE}=${sid}` })).status, 401);
  o.ws.close();
  sid = newSessionId();
  store.addSession(sessionHash(sid), Date.now() + 3600_000, 'test', 'code', null, '127.0.0.1');
});

test('an ended session cannot open a socket with a ticket it got before', async () => {
  const t = (await ticket()).json.ticket;
  store.dropSession(sessionHash(sid));
  assert.deepEqual(await openDirect(t), { refused: 401 });
  sid = newSessionId();
  store.addSession(sessionHash(sid), Date.now() + 3600_000, 'test', 'code', null, '127.0.0.1');
});

test('tickets expire after a minute', () => {
  const tk = new Tickets();
  const real = Date.now;
  try {
    const { ticket: t } = tk.issue({ pub: true, host: HOST, origin: ORIGIN, sessionHash: 'x' });
    Date.now = () => real() + 61_000;
    assert.equal(tk.take(t), null);
  } finally { Date.now = real; }
});
