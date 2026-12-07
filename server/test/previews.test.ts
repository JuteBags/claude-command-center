import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { Previews, forwardHeaders, localRedirect, connectAddr } from '../previews.ts';

const HOST = '203-0-113-9.sslip.io';

// A dev server: echoes what it was asked (host, cookie, origin), redirects to its own address, and has a WebSocket.
const seen: Record<string, unknown>[] = [];
const dev = http.createServer((req, res) => {
  seen.push({ host: req.headers.host, cookie: req.headers.cookie ?? null, origin: req.headers.origin ?? null, xf: req.headers['x-forwarded-host'] ?? null });
  if (req.url === '/go') { res.writeHead(302, { location: `http://localhost:${devPort}/there` }); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': ['app=1; Path=/', '__Host-ccc_pv=evil; Path=/; Secure'] });
  res.end(`hello ${req.url}`);
});
const wss = new WebSocketServer({ server: dev });
wss.on('connection', (ws, req) => { ws.send(`origin=${req.headers.origin} host=${req.headers.host}`); ws.on('message', (m) => ws.send(`echo:${m}`)); });
await new Promise<void>((r) => dev.listen(0, '127.0.0.1', r));
const devPort = (dev.address() as AddressInfo).port;

const settings = new Map<string, unknown>();
const store = { setting: (k: string, f: unknown) => settings.get(k) ?? f, setSetting: (k: string, v: unknown) => settings.set(k, v) } as any;
const audit: string[] = [];
let running = true, alive = true;
let tree = new Set([4242]);
let ls = [{ port: devPort, addr: '127.0.0.1', pid: 4242 }, { port: 7700, addr: '127.0.0.1', pid: 1 }, { port: 8000, addr: '0.0.0.0', pid: 2 }];
const cfg = { port: 7700, publicPort: 7701, dataPort: 7702, dataPublicPort: 443, previewSlots: 2, previewDenyPorts: [3000, 8000, 9090], previewIdleHours: 12 } as any;
const pv = new Previews(cfg, store, {
  agents: () => [{ id: 'a1', name: 'ag-hx', running }],
  trees: async () => new Map([['a1', tree]]),
  audit: (_a, act) => { audit.push(act); },
  sessionAlive: () => alive,
  listeners: () => ls,
}, () => ({ host: HOST, ready: true, why: '' }));

// The data listener's part: dispatch by Host.
const front = http.createServer((req, res) => {
  const slot = pv.slotOf(req.headers.host);
  if (!slot) { res.writeHead(404); return res.end(); }
  void pv.http(req, res, slot);
});
front.on('upgrade', (req, socket, head) => { const slot = pv.slotOf(req.headers.host); if (slot) void pv.upgrade(req, socket, head, slot); else socket.destroy(); });
await new Promise<void>((r) => front.listen(0, '127.0.0.1', r));
const fport = (front.address() as AddressInfo).port;
after(() => { front.close(); front.closeAllConnections(); wss.close(); dev.close(); dev.closeAllConnections(); });

function get(path: string, host: string, cookie?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: fport, path, headers: { host, ...(cookie ? { cookie } : {}), origin: `https://${host}` } }, (r) => {
      let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => resolve({ status: r.statusCode!, headers: r.headers, body: b }));
    }).on('error', reject);
  });
}

test('helpers: loopback target, own-address redirects, forwarded headers', () => {
  assert.equal(connectAddr('0.0.0.0'), '127.0.0.1');
  assert.equal(connectAddr('::'), '::1');
  assert.equal(localRedirect('http://localhost:5173/x?y=1', 5173), '/x?y=1');
  assert.equal(localRedirect('http://127.0.0.1:5173', 5173), '/');
  assert.equal(localRedirect('https://example.com/a', 5173), 'https://example.com/a');
  const h = forwardHeaders({ headers: { host: 'p1.x', cookie: 'a=1; __Host-ccc_pv=s; __Host-ccc_pvid=i', origin: 'https://p1.x', 'x-forwarded-for': '1.2.3.4' } } as any, 5173, false);
  assert.equal(h.host, 'localhost:5173');
  assert.equal(h.cookie, 'a=1');
  assert.equal(h.origin, 'http://localhost:5173');
  assert.equal(h['x-forwarded-for'], undefined, 'no socket: nothing trusted to pass on');
  // nginx on loopback: its X-Real-IP is the one entry passed on; a forged X-Forwarded-For chain is dropped.
  const viaNginx = forwardHeaders({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'p1.x', 'x-real-ip': '203.0.113.5', 'x-forwarded-for': '1.2.3.4, 203.0.113.5' } } as any, 5173, false);
  assert.equal(viaNginx['x-real-ip'], '203.0.113.5');
  assert.equal(viaNginx['x-forwarded-for'], '203.0.113.5');
  // A peer that isn't loopback: its own headers are ignored, its address is what the app sees.
  const direct = forwardHeaders({ socket: { remoteAddress: '::ffff:192.0.2.44' }, headers: { host: 'p1.x', 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '1.2.3.4' } } as any, 5173, true);
  assert.equal(direct['x-real-ip'], '192.0.2.44');
  assert.equal(direct['x-forwarded-for'], '192.0.2.44');
});

test('ports: CCC\'s own, < 1024 and the box\'s services are refused; nothing listening is refused', async () => {
  await assert.rejects(pv.create({ agent: 'ag-hx', port: 7700 }), /CCC's own/);
  await assert.rejects(pv.create({ agent: 'ag-hx', port: 8000 }), /box's own services/);
  await assert.rejects(pv.create({ agent: 'ag-hx', port: 80 }), /under 1024/);
  await assert.rejects(pv.create({ agent: 'ag-hx', port: 45999 }), /nothing is listening/);
});

test('suggested: a new port in an agent\'s process tree', async () => {
  await pv.sweep();
  assert.deepEqual(pv.view().suggested.map((s) => s.port), [devPort]);
});

let cookieJar = '';
test('sign-in handoff: one-time link → cookie → the dev site; no cookie or a used link → 401', async () => {
  const p = await pv.create({ agent: 'ag-hx', port: devPort, name: 'panel' });
  assert.equal(p.slot, 1);
  assert.equal(p.tree, true);
  assert.deepEqual(pv.view().suggested, []);
  const host = `p1.${HOST}`;
  assert.equal((await get('/', host)).status, 401, 'no cookie');
  const link = new URL(pv.enterUrl(p.id, 'sess-hash'));
  assert.equal(link.host, host);
  const enter = await get(link.pathname + link.search, host);
  assert.equal(enter.status, 302);
  assert.equal(enter.headers.location, '/');
  assert.match(String(enter.headers['clear-site-data']), /storage/, 'a slot new to this browser starts clean');
  const cookies = (enter.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]);
  assert.ok(cookies.some((c) => c.startsWith('__Host-ccc_pv=')));
  assert.ok((enter.headers['set-cookie'] ?? []).every((c) => /Secure/.test(c) && /HttpOnly/.test(c)));
  cookieJar = cookies.join('; ') + '; app=1';
  assert.equal((await get(link.pathname + link.search, host)).status, 401, 'a link works once');

  const r = await get('/page', host, cookieJar);
  assert.equal(r.status, 200);
  assert.equal(r.body, 'hello /page');
  const last = seen.at(-1)!;
  assert.equal(last.host, `localhost:${devPort}`);
  assert.equal(last.cookie, 'app=1', "CCC's cookies never reach the dev server");
  assert.equal(last.origin, `http://localhost:${devPort}`);
  assert.deepEqual(r.headers['set-cookie'], ['app=1; Path=/'], "the dev server can't set CCC's cookie");
  assert.equal((await get('/go', host, cookieJar)).headers.location, '/there');
  // The same cookie on the other slot's name: refused.
  assert.equal((await get('/', `p2.${HOST}`, cookieJar)).status, 401);
});

test('WebSocket passthrough (HMR-style), and refused without the cookie', async () => {
  const host = `p1.${HOST}`;
  const msgs: string[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${fport}/hmr`, { headers: { host, cookie: cookieJar, origin: `https://${host}` } });
  await new Promise<void>((resolve, reject) => {
    ws.on('message', (m) => { msgs.push(String(m)); if (msgs.length === 1) ws.send('ping'); else { ws.close(); resolve(); } });
    ws.on('error', reject);
  });
  assert.equal(msgs[0], `origin=http://localhost:${devPort} host=localhost:${devPort}`);
  assert.equal(msgs[1], 'echo:ping');
  const bad = new WebSocket(`ws://127.0.0.1:${fport}/hmr`, { headers: { host } });
  const status = await new Promise<number>((resolve) => { bad.on('unexpected-response', (_q, r) => resolve(r.statusCode!)); bad.on('error', () => resolve(0)); });
  assert.equal(status, 401);
});

test('the port re-bound by a process outside the agent: refused at connect time', async () => {
  const host = `p1.${HOST}`;
  tree = new Set([9999]);
  const r = await get('/', host, cookieJar);
  assert.equal(r.status, 502);
  assert.match(r.body, /no longer served by this agent/);
  tree = new Set([4242]);
  assert.equal((await get('/', host, cookieJar)).status, 200);
});

test('signed out: the preview cookie stops working', async () => {
  alive = false;
  assert.equal((await get('/', `p1.${HOST}`, cookieJar)).status, 401);
  alive = true;
});

test('lifecycle: closes when the listener is gone twice, but not when its agent sleeps (it follows the process); persisted', async () => {
  const p2 = await pv.create({ agent: 'ag-hx', port: devPort });
  assert.equal(p2.slot, 1, 'the same port is the same preview');
  assert.ok((settings.get('previews') as any).list.length === 1);
  const keep = ls;
  ls = [];
  await pv.sweep();
  assert.equal(pv.view().previews.length, 1, 'one miss is not enough');
  await pv.sweep();
  assert.equal(pv.view().previews.length, 0);
  ls = keep;
  await pv.create({ agent: 'ag-hx', port: devPort });
  running = false;
  await pv.sweep();
  assert.equal(pv.view().previews.length, 1, 'the agent sleeping no longer closes it');
  running = true;
  assert.ok(audit.includes('preview-open') && audit.includes('preview-enter') && audit.includes('preview-close'));
});

test('listeners(): finds this process\'s own listening socket and its pid (Linux)', { skip: process.platform !== 'linux' }, async () => {
  const { listeners } = await import('../previews.ts');
  const found = listeners().find((l) => l.port === devPort);
  assert.ok(found, 'dev server port listed');
  assert.equal(found!.addr, '127.0.0.1');
  assert.equal(found!.pid, process.pid);
});

test('isClaude: only a process named claude counts (its helper ports are never suggested)', async () => {
  const { isClaude } = await import('../previews.ts');
  assert.equal(isClaude(process.pid), false);
  assert.equal(isClaude(2 ** 30), false);
});
