import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { EventEmitter } from 'node:events';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { WebSocket } from 'ws';

// #29 part 2b: the box works out its direct channel's address and certificate, and tells pages about it only when
// the proxy in front really serves that certificate.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-datachannel-test-'));
process.env.CCC_HOME = home;
const { isPublicIPv4, sslipHost, nextHost, publicIp, checkServed, DataChannel } = await import('../datachannel.ts');
const hasOpenssl = (() => { try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const freePort = () => new Promise<number>((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
const procs: ChildProcess[] = [];
const closers: (() => void)[] = [];
after(() => { for (const c of closers) c(); for (const p of procs) p.kill(); fs.rmSync(home, { recursive: true, force: true }); });

function selfSigned(name: string, dir: string, ca?: { key: string; crt: string }) {
  const k = path.join(dir, `${name}.key`), c = path.join(dir, `${name}.crt`);
  if (!ca) execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '2', '-subj', `/CN=${name}`, '-addext', `subjectAltName=DNS:${name},IP:127.0.0.1`, '-keyout', k, '-out', c], { stdio: 'ignore' });
  return { key: fs.readFileSync(k, 'utf8'), crt: fs.readFileSync(c, 'utf8') };
}

test('public addresses: private, CGNAT, documentation and IPv6 are not', () => {
  for (const ip of ['8.8.8.8', '81.2.69.160', '203.0.114.1', '198.51.101.1']) assert.equal(isPublicIPv4(ip), true, ip);
  for (const ip of ['10.0.8.2', '172.16.0.1', '192.168.1.1', '100.64.0.1', '127.0.0.1', '169.254.1.1', '203.0.113.7', '198.51.100.9', '192.0.2.10', '0.0.0.0', '224.0.0.1', '::1', '2001:db8::1', 'nonsense'])
    assert.equal(isPublicIPv4(ip), false, ip);
  assert.equal(sslipHost('81.2.69.160'), '81-2-69-160.sslip.io');
});

test('a new address is believed only when two checks in a row see it; an echo outage keeps the name', () => {
  const t = 1000;
  let h = nextHost({ host: null, ip: null, at: null, candidate: null }, '81.2.69.160', t);
  assert.equal(h.host, '81-2-69-160.sslip.io', 'the first address is taken at once');
  h = nextHost(h, null, t + 1);
  assert.equal(h.host, '81-2-69-160.sslip.io', 'no answer: same name');
  h = nextHost(h, '81.2.69.161', t + 2);
  assert.equal(h.host, '81-2-69-160.sslip.io', 'one sighting of a new address is not enough');
  h = nextHost(h, '81.2.69.160', t + 3);
  assert.equal(h.candidate, null, 'back to the old one: the candidate is forgotten');
  h = nextHost(h, '81.2.69.161', t + 4);
  h = nextHost(h, '81.2.69.161', t + 5);
  assert.equal(h.host, '81-2-69-161.sslip.io', 'twice in a row: the new name');
});

test('the public address from echo services: all that answer must agree, and it must be public', async () => {
  const echo = async (body: string, status = 200) => {
    const s = http.createServer((_q, r) => { r.writeHead(status); r.end(body); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    closers.push(() => s.close());
    return `http://127.0.0.1:${(s.address() as net.AddressInfo).port}/`;
  };
  const a = await echo('81.2.69.160\n'), b = await echo('81.2.69.160'), c = await echo('81.2.69.99'), d = await echo('10.0.8.2'), e = await echo('', 500);
  assert.deepEqual(await publicIp([a, b]), { ip: '81.2.69.160' });
  assert.deepEqual(await publicIp([a, e]), { ip: '81.2.69.160' }, 'one failing service is fine');
  assert.match((await publicIp([a, c])).why!, /disagree/);
  assert.match((await publicIp([d])).why!, /not a public/);
  assert.match((await publicIp([e, 'http://127.0.0.1:1/'])).why!, /no echo service/);
});

test('the serving check: exactly our certificate, trusted, for our name', { skip: !hasOpenssl && 'no openssl' }, async () => {
  const dir = fs.mkdtempSync(path.join(home, 'srv-'));
  const ours = selfSigned('box.example', dir), other = selfSigned('other.example', dir);
  let serve = ours;
  const srv = tls.createServer({ SNICallback: (_n, cb) => cb(null, tls.createSecureContext({ key: serve.key, cert: serve.crt })) }, (s) => s.end());
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  closers.push(() => srv.close());
  const port = (srv.address() as net.AddressInfo).port;
  assert.equal((await checkServed(port, 'box.example', ours.crt, ours.crt)).ok, true);
  assert.match((await checkServed(port, 'box.example', ours.crt)).why, /not trusted/, 'self-signed (a placeholder, or staging) is not enough');
  assert.match((await checkServed(port, 'box.example', other.crt, other.crt)).why, /another certificate/, 'the hook has not installed ours');
  serve = other;
  assert.equal((await checkServed(port, 'box.example', ours.crt, ours.crt)).ok, false);
  assert.match((await checkServed(await freePort(), 'box.example', ours.crt)).why, /nothing serves/);
});

test('off and manual modes need no address or certificate', () => {
  const base = { dataPort: 1, dataUrl: null, acmeDirectory: null, dataHost: null, dataPublicPort: 443, publicIpUrls: [] } as any;
  assert.equal(new DataChannel({ ...base, dataPort: null }, home).mode, 'off');
  assert.equal(new DataChannel(base, home).mode, 'off', 'no acmeDirectory: no certificate work, no echo services');
  const m = new DataChannel({ ...base, dataUrl: 'ws://127.0.0.1:1/ws', acmeDirectory: 'production' }, home);
  assert.equal(m.mode, 'manual', 'a dataUrl set by hand wins: nothing is detected or ordered');
  assert.equal(m.url(), 'ws://127.0.0.1:1/ws');
});

test('a restart offers the saved name and certificate at once; with nothing saved it is pending, not off', { skip: !hasOpenssl && 'no openssl' }, async () => {
  const { defaultConfig } = await import('../config.ts');
  const NAME = '192-0-2-30.sslip.io';
  const cfg = { ...defaultConfig(), dataPort: 1, acmeDirectory: 'https://127.0.0.1:1/dir', dataHost: NAME, dataPublicPort: 443, publicIpUrls: [] };
  // A certificate for the name on disk: the URL is there before any check (pages open during an update stay direct).
  const h = fs.mkdtempSync(path.join(home, 'dc-'));
  const tlsDir = path.join(h, 'tls'); fs.mkdirSync(tlsDir, { mode: 0o700 });
  selfSigned(NAME, tlsDir);
  fs.copyFileSync(path.join(tlsDir, `${NAME}.crt`), path.join(tlsDir, 'data.crt')); fs.copyFileSync(path.join(tlsDir, `${NAME}.key`), path.join(tlsDir, 'data.key'));
  const dc = new DataChannel(cfg, h, { log: () => {} });
  assert.equal(dc.url(), `wss://${NAME}/ws`);
  assert.equal(dc.pending(), false);
  // Nothing on disk: no URL yet, but pending (the ticket route answers 503 "starting", not 404).
  const h2 = fs.mkdtempSync(path.join(home, 'dc-'));
  const dc2 = new DataChannel(cfg, h2, { log: () => {} });
  assert.equal(dc2.url(), null);
  assert.equal(dc2.pending(), true);
  // Once a round has run without an address, it is no longer pending.
  const dc3 = new DataChannel({ ...cfg, dataHost: null }, fs.mkdtempSync(path.join(home, 'dc-')), { log: () => {}, problem: () => {} });
  assert.equal(dc3.pending(), true);
  await dc3.tick();
  assert.equal(dc3.pending(), false);
  assert.equal(dc3.url(), null);
  // Off and manual are never pending.
  assert.equal(new DataChannel({ ...cfg, dataPort: null }, h2).pending(), false);
});

test('problems: a failing renewal while it works, a certificate nginx never serves, a new name', { skip: !hasOpenssl && 'no openssl' }, async () => {
  const h = fs.mkdtempSync(path.join(home, 'dc-'));
  const NAME = '192-0-2-20.sslip.io';
  const tlsDir = path.join(h, 'tls'); fs.mkdirSync(tlsDir, { mode: 0o700 });
  const c = selfSigned(NAME, tlsDir);
  fs.copyFileSync(path.join(tlsDir, `${NAME}.crt`), path.join(tlsDir, 'data.crt')); fs.copyFileSync(path.join(tlsDir, `${NAME}.key`), path.join(tlsDir, 'data.key'));
  const port = await freePort();
  const proxy = tls.createServer({ key: c.key, cert: c.crt }, (s) => s.end());
  await new Promise<void>((r) => proxy.listen(port, '127.0.0.1', () => r()));
  const { defaultConfig } = await import('../config.ts');
  const cfg = { ...defaultConfig(), dataPort: 1, acmeDirectory: 'https://127.0.0.1:1/dir', dataHost: NAME, dataPublicPort: port };
  const problems: string[] = [];
  const dc = new DataChannel(cfg, h, { trustCa: c.crt, problem: (_t, b) => problems.push(b), log: () => {} });
  const st = (dc as any).st;
  st.host = NAME; st.url = `wss://${NAME}:${port}/ws`;

  // Served and working, but the renewal fails: one notification (not one per check), and the channel stays on.
  st.cert = { status: 'failed', error: 'urn:ietf:params:acme:error:connection: boom', notAfter: Date.now() + 86400_000 };
  await dc.checkServing(); await dc.checkServing();
  assert.equal(dc.url(), st.url);
  assert.equal(problems.length, 1); assert.match(problems[0], /Renewing .* boom/);

  // nginx stops serving it: pages leave the channel at once; a notification only after 10 minutes of that.
  await new Promise<void>((r) => proxy.close(() => r()));
  st.cert = { status: 'valid', notAfter: Date.now() + 86400_000 };
  await dc.checkServing();
  assert.equal(dc.url(), null); assert.equal(problems.length, 1);
  (dc as any).unservedSince = Date.now() - 11 * 60_000;
  await dc.checkServing();
  assert.equal(problems.length, 2); assert.match(problems[1], /isn't serving it: nothing serves/);

  // A new name (the address changed): not used before its own certificate is served, even if the order fails.
  proxy.listen(port, '127.0.0.1'); await new Promise((r) => proxy.once('listening', r));
  st.cert = { status: 'valid', notAfter: Date.now() + 86400_000 }; (dc as any).unservedSince = null;
  await dc.checkServing();
  assert.equal(dc.url(), st.url);
  cfg.dataHost = '192-0-2-21.sslip.io';
  await dc.tick();
  assert.equal(dc.url(), null);
  assert.equal(dc.status().url, `wss://192-0-2-21.sslip.io:${port}/ws`);
  proxy.close();
});

// ---- the whole loop against Pebble: CCC_PEBBLE=<dir with pebble and pebble-challtestsrv> ----
const PEBBLE = process.env.CCC_PEBBLE;
test('end to end against Pebble: the data listener answers the challenge, the proxy serves the certificate, pages are told', { skip: (!PEBBLE || !hasOpenssl) && 'set CCC_PEBBLE to run against Pebble' }, async () => {
  const tmp = fs.mkdtempSync(path.join(home, 'pebble-'));
  const pebbleTls = selfSigned('localhost', tmp);
  const dataPort = await freePort(), proxyPort = await freePort();
  const [acmePort, mgmt, dns, dnsMgmt] = [await freePort(), await freePort(), await freePort(), await freePort()];
  fs.writeFileSync(path.join(tmp, 'pebble.json'), JSON.stringify({ pebble: {
    listenAddress: `127.0.0.1:${acmePort}`, managementListenAddress: `127.0.0.1:${mgmt}`,
    certificate: path.join(tmp, 'localhost.crt'), privateKey: path.join(tmp, 'localhost.key'),
    // Pebble validates HTTP-01 on this port: CCC's own data listener (as nginx's port 80 would forward to it).
    httpPort: dataPort, tlsPort: 5001, ocspResponderURL: '', externalAccountBindingRequired: false,
  } }));
  procs.push(spawn(path.join(PEBBLE!, 'pebble-challtestsrv'), ['-dnsserver', `127.0.0.1:${dns}`, '-http01', '', '-https01', '', '-tlsalpn01', '', '-doh', '', '-management', `127.0.0.1:${dnsMgmt}`, '-defaultIPv4', '127.0.0.1', '-defaultIPv6', ''], { stdio: 'ignore' }));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${dnsMgmt}/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  procs.push(spawn(path.join(PEBBLE!, 'pebble'), ['-config', path.join(tmp, 'pebble.json'), '-dnsserver', `127.0.0.1:${dns}`], { stdio: 'ignore', env: { ...process.env, PEBBLE_VA_NOSLEEP: '1' } }));
  const dirUrl = `https://127.0.0.1:${acmePort}/dir`;
  for (let i = 0; i < 50; i++) { try { await new Promise<void>((res, rej) => { const c = tls.connect({ host: '127.0.0.1', port: acmePort, rejectUnauthorized: false }, () => { c.end(); res(); }); c.on('error', rej); }); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  // Pebble's root, which its certificates chain to: trusted here the way a phone trusts Let's Encrypt's.
  const root = await new Promise<string>((res, rej) => {
    (function get(n: number) {
      const req = https.get({ host: '127.0.0.1', port: mgmt, path: '/roots/0', rejectUnauthorized: false }, (r) => { let s = ''; r.on('data', (c) => (s += c)); r.on('end', () => res(s)); });
      req.on('error', (e) => (n > 0 ? setTimeout(() => get(n - 1), 100) : rej(e)));
    })(30);
  });

  // nginx's part: TLS for our name with whatever certificate is on disk now (re-read per connection), on to /ws.
  const certDir = path.join(home, 'tls');
  const proxy = tls.createServer({ SNICallback: (_n, cb) => { try { cb(null, tls.createSecureContext({ key: fs.readFileSync(path.join(certDir, 'data.key')), cert: fs.readFileSync(path.join(certDir, 'data.crt')) })); } catch (e: any) { cb(e); } } },
    (s) => { const up = net.connect(dataPort, '127.0.0.1'); s.pipe(up).pipe(s); s.on('error', () => up.destroy()); up.on('error', () => s.destroy()); });
  await new Promise<void>((r) => proxy.listen(proxyPort, '127.0.0.1', () => r()));
  closers.push(() => proxy.close());

  const { defaultConfig } = await import('../config.ts');
  const { Store } = await import('../db.ts');
  const { writeAuth, sessionHash, newSessionId, SESSION_COOKIE } = await import('../auth.ts');
  const { startServer } = await import('../http.ts');
  const HOST = 'box.example.ts.net', NAME = '192-0-2-10.sslip.io';
  const cfg = { ...defaultConfig(), port: await freePort(), publicPort: await freePort(), publicHosts: [HOST], dataPort, dataUrl: null, acmeDirectory: dirUrl, dataHost: NAME, dataPublicPort: proxyPort };
  const problems: string[] = [];
  const dc = new DataChannel(cfg, home, { acmeCa: pebbleTls.crt, trustCa: root, problem: (_t, b) => problems.push(b), log: () => {} });
  writeAuth({ label: 'owner', totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', lastStep: 0, recoveryHashes: [] });
  const store = new Store(path.join(home, 'ccc.db'));
  const mgr = new Proxy(new EventEmitter() as any, { get(t, k) { if (k in t) return typeof t[k] === 'function' ? t[k].bind(t) : t[k]; if (k === 'voice') return { available: false, reason: 'test' }; if (k === 'limits') return null; return () => []; } });
  const server = startServer(cfg, { token: 'owner-token', hookToken: 'hook', vapidPublicKey: '', vapidPrivateKey: '' }, store, mgr, { count: () => 0, send: async () => {} } as any, { dataChannel: dc });
  closers.push(() => { server.closeAllConnections(); server.close(); });
  const sid = newSessionId();
  store.addSession(sessionHash(sid), Date.now() + 3600_000, 'test', 'code', null, '127.0.0.1');
  const headers = { host: HOST, origin: `https://${HOST}`, 'x-ccc': '1', cookie: `${SESSION_COOKIE}=${sid}`, 'content-type': 'application/json' };
  const call = (method: string, p: string): Promise<{ status: number; json: any }> => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: cfg.publicPort!, method, path: p, headers }, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve({ status: res.statusCode!, json: s ? JSON.parse(s) : null })); });
    r.on('error', reject); r.end(method === 'POST' ? '{}' : undefined);
  });

  // Before the certificate: pages are not told, and there is no ticket.
  assert.equal((await call('GET', '/api/state')).json.config.direct, false);
  assert.equal((await call('POST', '/api/data-ticket')).status, 404);
  // The box orders it (Pebble fetches the challenge from the data listener), the proxy serves it, the check passes.
  for (let i = 0; i < 300 && !dc.url(); i++) await new Promise((r) => setTimeout(r, 200));
  const st = dc.status();
  assert.equal(st.cert?.status === 'issued' || st.cert?.status === 'valid', true, JSON.stringify(st.cert));
  assert.equal(st.served?.ok, true, st.served?.why);
  assert.equal(dc.url(), `wss://${NAME}:${proxyPort}/ws`);
  assert.equal((await call('GET', '/api/state')).json.config.direct, true);
  const t = await call('POST', '/api/data-ticket');
  assert.equal(t.json.url, `wss://${NAME}:${proxyPort}/ws`);
  // A page's socket through the proxy, the way a phone would open it (the name resolved to the box).
  const hello = await new Promise<any>((resolve, reject) => {
    const ws = new WebSocket(`wss://${NAME}:${proxyPort}/ws?ticket=${encodeURIComponent(t.json.ticket)}`, { headers: { origin: `https://${HOST}` }, ca: root, lookup: ((_h: string, _o: any, cb: any) => cb(null, [{ address: '127.0.0.1', family: 4 }])) as any });
    ws.once('message', (m) => { resolve(JSON.parse(String(m))); ws.close(); });
    ws.on('error', reject);
  });
  assert.equal(hello.direct, true);
  assert.deepEqual(problems, []);
});
