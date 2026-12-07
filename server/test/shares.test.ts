// Public share links (proposal §6), end to end through the preview proxy: a real dev server (HTTP and WebSocket),
// the slot dispatch the data listener does, and a clock the test moves.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { Previews } from '../previews.ts';
import { AccessLog, Bucket, checkPassword, hashPassword, Tries, SHARE_COOKIE } from '../shares.ts';

const HOST = '203-0-113-9.sslip.io';
const P1 = `p1.${HOST}`, P2 = `p2.${HOST}`;
const DAY = 86400_000;

const seen: { cookie: string | null; ip?: string; xff?: string }[] = [];
const dev = http.createServer((req, res) => {
  seen.push({ cookie: req.headers.cookie ?? null, ip: req.headers['x-real-ip'] as string, xff: req.headers['x-forwarded-for'] as string });
  res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': ['app=1; Path=/', `${SHARE_COOKIE}=evil; Path=/; Secure`] });
  res.end(`hello ${req.url}`);
});
const wss = new WebSocketServer({ server: dev });
const wsSeen: { ip?: string; xff?: string }[] = [];
wss.on('connection', (ws, rq) => { wsSeen.push({ ip: rq.headers['x-real-ip'] as string, xff: rq.headers['x-forwarded-for'] as string }); ws.send('hi'); ws.on('message', (m) => ws.send(`echo:${m}`)); });
await new Promise<void>((r) => dev.listen(0, '127.0.0.1', r));
const devPort = (dev.address() as AddressInfo).port;
const dev2 = http.createServer((_q, s) => { s.end('two'); });
await new Promise<void>((r) => dev2.listen(0, '127.0.0.1', r));
const dev2Port = (dev2.address() as AddressInfo).port;

let clock = Date.parse('2026-12-07T12:00:00Z');
const settings = new Map<string, unknown>();
const store = { setting: (k: string, f: unknown) => structuredClone(settings.get(k) ?? f), setSetting: (k: string, v: unknown) => settings.set(k, structuredClone(v)) } as any;
const audit: { actor: string; action: string }[] = [];
const ls = [{ port: devPort, addr: '127.0.0.1', pid: 4242 }, { port: dev2Port, addr: '127.0.0.1', pid: 4243 }];
const cfg = { port: 7700, publicPort: 7701, dataPort: 7702, dataPublicPort: 443, previewSlots: 2, previewDenyPorts: [3000], previewIdleHours: 12 } as any;
const make = () => new Previews(cfg, store, {
  agents: () => [{ id: 'a1', name: 'ag-hx', running: true }],
  trees: async () => new Map([['a1', new Set([4242, 4243])]]),
  audit: (actor, action) => { audit.push({ actor, action }); },
  sessionAlive: () => true,
  listeners: () => ls,
  now: () => clock,
}, () => ({ host: HOST, ready: true, why: '' }));
let pv = make();

const front = http.createServer((req, res) => {
  const slot = pv.slotOf(req.headers.host);
  if (!slot) { res.writeHead(404); return res.end(); }
  void pv.http(req, res, slot);
});
front.on('upgrade', (req, socket, head) => { const slot = pv.slotOf(req.headers.host); if (slot) void pv.upgrade(req, socket, head, slot); else socket.destroy(); });
await new Promise<void>((r) => front.listen(0, '127.0.0.1', r));
const fport = (front.address() as AddressInfo).port;
after(() => { front.close(); front.closeAllConnections(); wss.close(); dev.close(); dev.closeAllConnections(); dev2.close(); });

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string };
function req(method: string, path: string, host: string, o: { cookie?: string; ip?: string; body?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: fport, method, path, headers: {
      host, 'x-real-ip': o.ip ?? '198.51.100.7', ...(o.cookie ? { cookie: o.cookie } : {}),
      ...(o.body !== undefined ? { 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(Buffer.byteLength(o.body)) } : {}),
    } }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: b })); });
    r.on('error', reject);
    r.end(o.body);
  });
}
const get = (path: string, host = P1, o: { cookie?: string; ip?: string } = {}) => req('GET', path, host, o);
const cookieFrom = (r: Res) => (r.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]).find((c) => c.startsWith(`${SHARE_COOKIE}=`));
const pathOf = (url: string) => new URL(url).pathname;

const p1 = await pv.create({ agent: 'ag-hx', port: devPort });
const p2 = await pv.create({ agent: 'ag-hx', port: dev2Port });
assert.equal(p1.slot, 1); assert.equal(p2.slot, 2);

test('helpers: password hash, token bucket (burst, then a steady rate), gate tries, access log', () => {
  const h = hashPassword('correct horse');
  assert.ok(checkPassword('correct horse', h));
  assert.ok(!checkPassword('correct hors', h));
  let t = 0;
  const b = new Bucket(3, 2, () => t);
  assert.deepEqual([b.take('a'), b.take('a'), b.take('a'), b.take('a')], [true, true, true, false]);
  assert.ok(b.take('b'), 'another IP has its own bucket');
  t = 500; assert.ok(b.take('a'), 'refills at 2 a second'); assert.ok(!b.take('a'));
  const tr = new Tries(2, 1000, () => t);
  tr.fail('k'); assert.ok(!tr.blocked('k')); tr.fail('k'); assert.ok(tr.blocked('k'));
  t = 2000; assert.ok(!tr.blocked('k'), 'the wait ends');
  t = 0;
  const log = new AccessLog({}, () => t);
  log.hit('x', '1.1.1.1'); log.hit('x', '1.1.1.1'); log.hit('x', '2.2.2.2');
  t = 3600_000 * 5; log.hit('x', '3.3.3.3');
  assert.deepEqual(log.last24h('x'), { requests: 4, ips: 3 });
  t = 3600_000 * 26; assert.deepEqual(log.last24h('x'), { requests: 1, ips: 1 }, 'older than 24 h drops out');
});

test('rules: 1/3/7/30 days only; over 7 days needs a password (8+); a denied port is never public; nothing secret in the view', () => {
  assert.throws(() => pv.share(p1.id, { days: 2 }), /days: one of 1, 3, 7, 30/);
  assert.throws(() => pv.share(p1.id, { days: 30 }), /30-day link needs a password/);
  assert.throws(() => pv.share(p1.id, { days: 30, password: 'short' }), /at least 8/);
  cfg.previewDenyPorts.push(devPort);
  assert.throws(() => pv.share(p1.id, { days: 1 }), /can't be made public/);
  assert.throws(() => pv.ask(p1.id, { days: 1 }, 'a1'), /can't be made public/);
  cfg.previewDenyPorts.pop();
  const { url, share } = pv.share(p1.id, { days: 3 }, 'owner');
  assert.match(url, new RegExp(`^https://${P1.replace(/\./g, '\\.')}/__ccc/share/[A-Za-z0-9_-]{32}$`));
  assert.equal(share.expiresAt, clock + 3 * DAY);
  assert.equal(share.password, false);
  const v = JSON.stringify(pv.view());
  const token = url.split('/').pop()!;
  assert.ok(!v.includes(token), 'the token never appears in the list view');
  assert.ok(!v.includes('tokenHash') && !v.includes('scrypt'), 'nor its hash or a password hash');
  assert.equal(pv.shareUrl(p1.id), url, 'Copy link gives the same link');
  pv.unshare(p1.id);
});

test('a link: unguessable, multi-use, sets a share cookie for that slot only; the dev site never sees it', async () => {
  assert.equal((await get('/')).status, 401, 'p1 without anything: 401');
  const { url } = pv.share(p1.id, { days: 1 });
  assert.equal((await get('/__ccc/share/not-the-token')).status, 404);
  const a = await get(pathOf(url), P1, { ip: '198.51.100.1' });
  assert.equal(a.status, 303);
  assert.equal(a.headers.location, '/');
  const c = cookieFrom(a)!;
  assert.ok(c, 'sets the share cookie');
  assert.match((a.headers['set-cookie'] ?? []).join('\n'), /__Host-ccc_pvs=[^;]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=86400/);
  const b = await get(pathOf(url), P1, { ip: '198.51.100.2' });
  assert.equal(b.status, 303, 'a second visitor can use the same link');
  const ok = await get('/page', P1, { cookie: `${c}; app=1` });
  assert.equal(ok.status, 200);
  assert.equal(ok.body, 'hello /page');
  assert.equal(seen.at(-1)!.cookie, 'app=1', 'the share cookie is not passed to the dev site');
  assert.ok(!(ok.headers['set-cookie'] ?? []).some((x) => x.startsWith(SHARE_COOKIE)), 'and the dev site cannot set it');
  assert.equal((await get('/', P2, { cookie: c })).status, 401, 'the cookie is for p1 only');
  assert.equal((await get(pathOf(url), P2)).status, 404, 'the link on another slot: no');
  const vis = pv.view().previews.find((p) => p.id === p1.id)!.share!.visits;
  assert.ok(vis.requests >= 3 && vis.ips === 3, `visits counted: ${JSON.stringify(vis)}`);
  assert.ok(audit.some((x) => x.actor === 'visitor' && x.action === 'preview-share-open'));
});

test('turning it off: the cookie stops, an open WebSocket is ended, the link says it is no longer shared', async () => {
  const { url } = pv.share(p1.id, { days: 1 });
  const c = cookieFrom(await get(pathOf(url)))!;
  const ws = new WebSocket(`ws://127.0.0.1:${fport}/hmr`, { headers: { host: P1, cookie: c, 'x-real-ip': '198.51.100.3' } });
  const first = await new Promise<string>((r, j) => { ws.once('message', (m) => r(String(m))); ws.once('error', j); });
  assert.equal(first, 'hi');
  const closed = new Promise<void>((r) => ws.once('close', () => r()));
  assert.ok(pv.unshare(p1.id));
  await closed;
  assert.equal((await get('/', P1, { cookie: c })).status, 401);
  const gone = await get(pathOf(url));
  assert.equal(gone.status, 404);
  assert.match(gone.body, /no longer shared/);
  assert.match(String(gone.headers['content-security-policy']), /default-src 'none'/);
});

test('expiry: checked on every request, then the sweep ends it ("expired" page); a public preview never idle-closes', async () => {
  const { url } = pv.share(p1.id, { days: 1 });
  const c = cookieFrom(await get(pathOf(url)))!;
  clock += 13 * 3600_000; // past the 12 h idle limit, inside the day
  await pv.sweep();
  assert.ok(pv.find(p1.id), 'not idle-closed while public');
  assert.equal((await get('/', P1, { cookie: c })).status, 200);
  clock += 12 * 3600_000; // past expiry, before any sweep
  assert.equal((await get('/', P1, { cookie: c })).status, 401, 'expired at the request, not at the next sweep');
  const e = await get(pathOf(url));
  assert.equal(e.status, 410);
  assert.match(e.body, /has expired/);
  await pv.sweep();
  assert.equal(pv.view().previews.find((p) => p.id === p1.id)?.share ?? null, null);
  assert.ok(audit.some((x) => x.action === 'preview-share-expired'));
  assert.match((await get(pathOf(url))).body, /has expired/, 'the gone link still says why');
  assert.ok(pv.find(p1.id), 'not closed the moment it is private again: the idle clock starts now');
  clock += 13 * 3600_000;
  await pv.sweep();
  assert.ok(!pv.find(p1.id), 'then the idle rule applies');
});

test('30 days: a password gate (CCC-free page), wrong tries counted, remembered on that browser; a new password signs everyone out', async () => {
  const p = await pv.create({ agent: 'ag-hx', port: devPort });
  const { url } = pv.share(p.id, { days: 30, password: 'tangerine-42' });
  const path = pathOf(url);
  const g = await get(path, P1, { ip: '203.0.113.50' });
  assert.equal(g.status, 200);
  assert.match(g.body, /type="password"/);
  assert.ok(!/CCC/.test(g.body), 'the visitor page does not mention CCC');
  assert.equal(cookieFrom(g), undefined, 'no cookie before the password');
  const bad = await req('POST', path, P1, { ip: '203.0.113.50', body: 'password=nope' });
  assert.equal(bad.status, 401);
  assert.match(bad.body, /That password didn&#39;t work|That password didn't work/);
  const good = await req('POST', path, P1, { ip: '203.0.113.50', body: 'password=tangerine-42' });
  assert.equal(good.status, 303);
  const c = cookieFrom(good)!;
  assert.equal((await get('/', P1, { cookie: c })).status, 200);
  assert.equal((await get(path, P1, { cookie: c })).status, 303, 'the gate remembers this browser');
  // Restart: the link and the visitor's cookie still work (key and shares are in the DB).
  pv = make();
  assert.equal((await get('/', P1, { cookie: c })).status, 200, 'still signed in after a restart');
  // Extend with a new password: the old cookie no longer works.
  pv.share(p.id, { days: 30, password: 'grapefruit-77' });
  assert.equal((await get('/', P1, { cookie: c })).status, 401);
  // Extending without a new password keeps the one it has.
  assert.equal(pv.share(p.id, { days: 7 }).share.password, true);
  // Too many wrong tries from one IP: locked out for a while (others aren't).
  for (let i = 0; i < 8; i++) await req('POST', path, P1, { ip: '203.0.113.66', body: 'password=wrong' });
  const locked = await req('POST', path, P1, { ip: '203.0.113.66', body: 'password=grapefruit-77' });
  assert.equal(locked.status, 429);
  assert.match(locked.body, /Too many tries/);
  assert.equal((await req('POST', path, P1, { ip: '203.0.113.67', body: 'password=grapefruit-77' })).status, 303);
  pv.close(p.id, 'test');
});

test('Close and Kill revoke the link; a visitor flooding the box gets 429', async () => {
  const p = await pv.create({ agent: 'ag-hx', port: devPort });
  const { url } = pv.share(p.id, { days: 1 });
  const c = cookieFrom(await get(pathOf(url), P1, { ip: '192.0.2.9' }))!;
  let last = 0;
  for (let i = 0; i < 305 && last !== 429; i++) last = (await get('/', P1, { cookie: c, ip: '192.0.2.9' })).status;
  assert.equal(last, 429, 'over the burst, one IP is slowed down');
  assert.equal((await get('/', P1, { cookie: c, ip: '192.0.2.10' })).status, 200, 'another IP is not');
  pv.closeForProc('none', 'its process was stopped', [devPort]); // what Kill does
  assert.ok(!pv.find(p.id));
  assert.equal((await get('/', P1, { cookie: c, ip: '192.0.2.10' })).status, 401);
  assert.match((await get(pathOf(url))).body, /no longer shared/);
});

test('an agent can only ask: the request is a card until the owner answers', async () => {
  const p = await pv.create({ agent: 'ag-hx', port: devPort });
  const a = pv.ask(p.id, { days: 3, why: 'show the client the new layout' }, 'a1');
  assert.equal(a.days, 3);
  assert.deepEqual(pv.view().asks.map((x) => [x.previewId, x.agentName, x.days, x.why]), [[p.id, 'ag-hx', 3, 'show the client the new layout']]);
  assert.equal(pv.view().previews.find((x) => x.id === p.id)!.share, null, 'asking shares nothing');
  assert.ok(pv.dismissAsk(p.id));
  assert.equal(pv.view().asks.length, 0);
  const answered: string[] = [];
  pv.on('ask-answered', (x: { text: string }) => answered.push(x.text));
  pv.ask(p.id, { days: 7 }, 'a1');
  pv.share(p.id, { days: 7 });
  assert.equal(pv.view().asks.length, 0, 'making it public answers the request');
  assert.match(answered[0], /made .* public for 7 days\. The owner has the link\./);
  assert.ok(!answered[0].includes('/__ccc/share/'), 'the note never carries the link');
  pv.ask(p.id, { days: 1 }, 'a1');
  pv.close(p.id, 'test');
  assert.match(answered[1], /was dropped: its preview closed/);
});

test('the dev site sees the visitor\'s real IP (one trusted entry), never a forged X-Forwarded-For; WebSocket too', async () => {
  const p = await pv.create({ agent: 'ag-hx', port: devPort });
  const H = `p${p.slot}.${HOST}`;
  const { url } = pv.share(p.id, { days: 1 });
  const c = cookieFrom(await get(pathOf(url), H, { ip: '198.51.100.21' }))!;
  const r = await new Promise<number>((resolve, reject) => {
    const q = http.request({ host: '127.0.0.1', port: fport, path: '/who', headers: { host: H, cookie: c, 'x-real-ip': '198.51.100.21', 'x-forwarded-for': '1.2.3.4' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode!)); });
    q.on('error', reject); q.end();
  });
  assert.equal(r, 200);
  assert.deepEqual({ ip: seen.at(-1)!.ip, xff: seen.at(-1)!.xff }, { ip: '198.51.100.21', xff: '198.51.100.21' });
  const ws = new WebSocket(`ws://127.0.0.1:${fport}/hmr`, { headers: { host: H, cookie: c, 'x-real-ip': '198.51.100.22', 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } });
  await new Promise<void>((resolve, reject) => { ws.once('message', () => resolve()); ws.once('error', reject); });
  assert.deepEqual(wsSeen.at(-1), { ip: '198.51.100.22', xff: '198.51.100.22' });
  ws.close();
  pv.unshare(p.id);
});
