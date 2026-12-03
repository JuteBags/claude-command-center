import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';

// Uploads over the direct socket (#29 part 3a): chunks spooled on the box, resumed on a new socket after a drop,
// then handed to the ordinary upload route with the session's own rights.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-transfer-test-'));
process.env.CCC_HOME = home;
const { defaultConfig } = await import('../config.ts');
const { Store } = await import('../db.ts');
const { writeAuth, sessionHash, newSessionId, SESSION_COOKIE } = await import('../auth.ts');
const { startServer } = await import('../http.ts');
const { Spools, upFrame, parseUpFrame } = await import('../transfer.ts');

const freePort = () => new Promise<number>((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
const HOST = 'box.example.ts.net', ORIGIN = `https://${HOST}`;
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-transfer-agent-'));
let server: http.Server, store: InstanceType<typeof Store>, pubPort = 0, dataPort = 0, sid = '', sid2 = '';

const mgr = new Proxy(new EventEmitter() as any, {
  get(t, k) {
    if (k in t) return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
    if (k === 'voice') return { available: false, reason: 'test' };
    if (k === 'limits') return null;
    if (k === 'views') return () => [{ id: 'a1', name: 'agent-one', cwd }];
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
  sid = newSessionId(); sid2 = newSessionId();
  store.addSession(sessionHash(sid), Date.now() + 3600_000, 'test', 'code', null, '127.0.0.1');
  store.addSession(sessionHash(sid2), Date.now() + 3600_000, 'test', 'code', null, '127.0.0.1');
});
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true }); });

function ticket(s: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: pubPort, method: 'POST', path: '/api/data-ticket', headers: { host: HOST, origin: ORIGIN, 'x-ccc': '1', cookie: `${SESSION_COOKIE}=${s}`, 'content-type': 'application/json' } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b).ticket));
    });
    r.on('error', reject); r.end('{}');
  });
}
/** A direct socket, with its frames queued for `next`. */
async function open(s = sid) {
  const t = await ticket(s);
  const ws = new WebSocket(`ws://127.0.0.1:${dataPort}/ws?ticket=${encodeURIComponent(t)}`, { headers: { origin: ORIGIN } });
  const q: any[] = [], waiters: ((m: any) => void)[] = [];
  ws.on('message', (m, bin) => { if (bin) return; const f = JSON.parse(String(m)); const w = waiters.shift(); if (w) w(f); else q.push(f); });
  const next = (): Promise<any> => q.length ? Promise.resolve(q.shift()) : new Promise((r) => waiters.push(r));
  /** The next frame of one of these types (others, such as status pushes, are skipped). */
  const want = async (...types: string[]) => { for (;;) { const f = await next(); if (types.includes(f.type)) return f; } };
  const hello = await want('hello');
  return { ws, hello, want };
}
type Sock = Awaited<ReturnType<typeof open>>;
async function send(s: Sock, id: number, data: Buffer, from: number, upto: number, chunk = 64 * 1024) {
  let at = from;
  while (at < upto) {
    const end = Math.min(upto, at + chunk);
    s.ws.send(upFrame(id, at, data.subarray(at, end)));
    const a = await s.want('up.ack', 'up.err');
    assert.equal(a.type, 'up.ack');
    assert.equal(a.offset, end);
    at = end;
  }
}

test('frames: header round trip', () => {
  const f = parseUpFrame(upFrame(7, 2 ** 40, Buffer.from('abc')))!;
  assert.deepEqual([f.id, f.offset, String(f.data)], [7, 2 ** 40, 'abc']);
  assert.equal(parseUpFrame(Buffer.from([2, 0, 0])), null);
});

test('spools: only the exact next bytes are kept; a token resumes only for its owner, target and size; idle ones expire', () => {
  const dir = path.join(home, 'unit-spool');
  const sp = new Spools(dir, { maxSize: 100, maxTotal: 100, ttlMs: 1000, perOwner: 2 });
  const r = sp.start('me', 'a1', { name: 'x', ctype: '', size: 10 }, null, 0);
  assert.ok('token' in r);
  const t = (r as any).token;
  assert.equal(sp.write(t, 'me', 0, Buffer.from('hello'), 0), 5);
  assert.equal(sp.write(t, 'me', 0, Buffer.from('hello'), 0), 5, 'a repeat is ignored');
  assert.equal(sp.write(t, 'me', 7, Buffer.from('xyz'), 0), 5, 'a gap is ignored');
  assert.equal(sp.write(t, 'other', 5, Buffer.from('world'), 0), null, 'another owner cannot write');
  assert.equal(sp.write(t, 'me', 5, Buffer.from('world!!!'), 0), 10, 'nothing past the declared size');
  assert.equal((sp.start('other', 'a1', { name: 'x', ctype: '', size: 10 }, t, 0) as any).status, 410);
  assert.equal((sp.start('me', 'a2', { name: 'x', ctype: '', size: 10 }, t, 0) as any).status, 410);
  assert.equal((sp.start('me', 'a1', { name: 'x', ctype: '', size: 11 }, t, 0) as any).status, 410);
  assert.deepEqual(sp.start('me', 'a1', { name: 'x', ctype: '', size: 10 }, t, 500), { token: t, offset: 10, result: undefined });
  assert.equal((sp.start('me', 'a1', { name: 'y', ctype: '', size: 101 }, null, 500) as any).status, 413);
  assert.equal((sp.start('you', 'a1', { name: 'y', ctype: '', size: 95 }, null, 500) as any).status, 503, 'all spools together are capped');
  assert.ok('token' in sp.start('me', 'a1', { name: 'y', ctype: '', size: 1 }, null, 500));
  assert.equal((sp.start('me', 'a1', { name: 'z', ctype: '', size: 1 }, null, 500) as any).status, 429, 'per-session count');
  assert.equal(fs.readdirSync(dir).length, 2);
  sp.sweep(1600);
  assert.equal(sp.size, 0, 'untouched past the TTL: gone');
  assert.equal(fs.readdirSync(dir).length, 0, 'and their files with them');
  assert.equal((sp.start('me', 'a1', { name: 'x', ctype: '', size: 10 }, t, 1600) as any).status, 410, 'an expired token no longer resumes');
});

test('an upload over the socket survives a dropped socket, resumes from the box\'s offset, and lands like an HTTP upload', async () => {
  const data = crypto.randomBytes(700 * 1024 + 123);
  const a = await open();
  assert.equal(a.hello.upload, 1);
  a.ws.send(JSON.stringify({ type: 'up.start', id: 1, agent: 'a1', name: 'big file.bin', ctype: 'application/octet-stream', size: data.length }));
  const s1 = await a.want('up.ack', 'up.err');
  assert.equal(s1.offset, 0);
  const token = s1.token;
  await send(a, 1, data, 0, 300 * 1024);
  a.ws.terminate(); // the phone changes networks mid-file

  // Another session can't pick it up.
  const o = await open(sid2);
  o.ws.send(JSON.stringify({ type: 'up.start', id: 1, agent: 'a1', name: 'big file.bin', size: data.length, token }));
  assert.equal((await o.want('up.ack', 'up.err')).status, 410);
  o.ws.close();

  const b = await open();
  b.ws.send(JSON.stringify({ type: 'up.start', id: 9, agent: 'a1', name: 'big file.bin', ctype: 'application/octet-stream', size: data.length, token }));
  const s2 = await b.want('up.ack', 'up.err');
  assert.equal(s2.offset, 300 * 1024, 'carries on from what the box acknowledged');
  await send(b, 9, data, s2.offset, data.length, 256 * 1024);
  b.ws.send(JSON.stringify({ type: 'up.end', id: 9 }));
  const done = await b.want('up.done', 'up.err');
  assert.equal(done.status, 200, done.body);
  const up = JSON.parse(done.body);
  assert.equal(up.bytes, data.length);
  const saved = fs.readFileSync(path.join(cwd, up.rel));
  assert.equal(crypto.createHash('sha256').update(saved).digest('hex'), crypto.createHash('sha256').update(data).digest('hex'));
  assert.ok((store.recentAudit(10) as any[]).some((r) => r.action === 'upload' && r.agent_id === 'a1'), 'recorded like any upload');
  assert.equal(fs.readdirSync(path.join(home, 'spool')).length, 0, 'the spool file is gone once handed on');

  // Asking again with the same token (the reply was lost with a socket) gets the same answer, not a second file.
  b.ws.send(JSON.stringify({ type: 'up.start', id: 10, agent: 'a1', name: 'big file.bin', size: data.length, token }));
  await b.want('up.ack');
  const again = await b.want('up.done');
  assert.equal(JSON.parse(again.body).rel, up.rel);
  b.ws.close();
});

test('refused before any bytes: too big, unknown agent; ending an incomplete upload says so', async () => {
  const s = await open();
  s.ws.send(JSON.stringify({ type: 'up.start', id: 1, agent: 'a1', name: 'huge', size: 201 * 1024 * 1024 }));
  assert.equal((await s.want('up.err')).status, 413);
  s.ws.send(JSON.stringify({ type: 'up.start', id: 2, agent: 'nope', name: 'x', size: 10 }));
  assert.equal((await s.want('up.err')).status, 404);
  s.ws.send(JSON.stringify({ type: 'up.start', id: 3, agent: 'a1', name: 'x', size: 10 }));
  await s.want('up.ack');
  s.ws.send(JSON.stringify({ type: 'up.end', id: 3 }));
  assert.equal((await s.want('up.err')).status, 409);
  s.ws.send(JSON.stringify({ type: 'up.cancel', id: 3 }));
  s.ws.send(upFrame(3, 0, Buffer.from('0123456789')));
  assert.equal((await s.want('up.err', 'up.ack')).status, 410, 'cancelled: gone');
  s.ws.close();
});

test('a ping is answered while chunks are being acknowledged', async () => {
  const s = await open();
  const data = crypto.randomBytes(512 * 1024);
  s.ws.send(JSON.stringify({ type: 'up.start', id: 1, agent: 'a1', name: 'p', size: data.length }));
  await s.want('up.ack');
  s.ws.send(upFrame(1, 0, data.subarray(0, 256 * 1024)));
  s.ws.send(JSON.stringify({ type: 'ping', t: 1 }));
  const first = await s.want('up.ack', 'pong');
  const second = await s.want('up.ack', 'pong');
  assert.deepEqual([first.type, second.type], ['up.ack', 'pong'], 'in order, nothing held back');
  s.ws.send(JSON.stringify({ type: 'up.cancel', id: 1 }));
  s.ws.close();
});
