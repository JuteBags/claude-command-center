import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { WebSocketServer, WebSocket } from 'ws';
import { previews, parseSs, deniedPort, nameFromArgv } from '../preview.ts';
import type { Config } from '../config.ts';

const cfg = { port: 7700, publicPort: 7701, dataPort: 7702, previewPort: 0, previewPublicPort: 8443, publicHosts: ['box.example.ts.net'] } as unknown as Config;

test('deniedPort: CCC ports, the 77xx block and low ports are never proxied', () => {
  for (const p of [80, 443, 1023, 7700, 7701, 7702, 7721, 7799, 70000]) assert.equal(deniedPort(cfg, p), true, String(p));
  for (const p of [3000, 5173, 8080, 7800]) assert.equal(deniedPort(cfg, p), false, String(p));
});

test('parseSs: keeps loopback/any listeners owned by us, skips root-owned and other interfaces', () => {
  const out = [
    'LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=6101,fd=20))',
    'LISTEN 0 511 0.0.0.0:8000 0.0.0.0:*',
    'LISTEN 0 511 [::1]:3001 [::]:* users:(("next-server",pid=7000,fd=21))',
    'LISTEN 0 511 100.107.86.1%tailscale0:46999 0.0.0.0:* users:(("x",pid=1,fd=1))',
    'LISTEN 0 5 0.0.0.0:8080 0.0.0.0:* users:(("python3",pid=6230,fd=3))',
  ].join('\n');
  assert.deepEqual(parseSs(out).map((p) => [p.port, p.process]), [[3001, 'next-server'], [5173, 'node'], [8080, 'python3']]);
});

// A fake dev server: echoes what it received, sets cookies, and speaks WebSocket (like Vite's HMR).
const dev = http.createServer((req, res) => {
  res.setHeader('set-cookie', ['app=1; Path=/', 'ccc_sess=evil; Path=/']);
  res.end(JSON.stringify({ host: req.headers.host, cookie: req.headers.cookie ?? null, origin: req.headers.origin ?? null, url: req.url }));
});
const wss = new WebSocketServer({ server: dev });
wss.on('connection', (ws, req) => ws.send(`hello ${req.headers.host}`));
dev.listen(0, '127.0.0.1');
await once(dev, 'listening');
const devPort = (dev.address() as net.AddressInfo).port;

const pv = previews(cfg, 'secret-for-tests');
const proxy = http.createServer(pv.handle);
proxy.on('upgrade', pv.upgrade);
proxy.listen(0, '127.0.0.1');
await once(proxy, 'listening');
const proxyPort = (proxy.address() as net.AddressInfo).port;
(cfg as any).previewPort = proxyPort; // link() needs it set; the proxy's own port is then denied too
after(() => { proxy.close(); proxy.closeAllConnections(); wss.close(); dev.close(); dev.closeAllConnections(); });

function get(path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((res, rej) => {
    http.get({ host: '127.0.0.1', port: proxyPort, path, headers }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res({ status: r.statusCode!, headers: r.headers, body: b })); }).on('error', rej);
  });
}

test('without a grant nothing reaches the dev server', async () => {
  assert.equal((await get('/')).status, 403);
  assert.equal((await get('/', { cookie: 'ccc_pv=5173.9999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAA' })).status, 403);
  assert.equal((await get('/__ccc_preview/garbage')).status, 403);
});

test('links: refuse CCC ports; the grant sets a port-bound cookie, then requests are proxied with CCC cookies stripped', async () => {
  assert.throws(() => pv.link(7700), /can’t be previewed/);
  assert.throws(() => pv.link(proxyPort), /can’t be previewed/);
  const url = pv.link(devPort);
  assert.match(url, /^https:\/\/box\.example\.ts\.net:8443\/__ccc_preview\//);
  const g = await get(new URL(url).pathname);
  assert.equal(g.status, 302);
  const set = String(g.headers['set-cookie']);
  assert.match(set, /^ccc_pv=[^;]+; HttpOnly; Secure; SameSite=Lax/);
  const grant = set.split(';')[0];
  const r = await get('/some/page?x=1', { cookie: `${grant}; ccc_sess=SESSION; ccc=OWNER; app=1`, origin: 'https://box.example.ts.net:8443' });
  assert.equal(r.status, 200);
  const seen = JSON.parse(r.body);
  assert.equal(seen.host, `localhost:${devPort}`);
  assert.equal(seen.cookie, 'app=1');
  assert.equal(seen.origin, `http://localhost:${devPort}`);
  assert.equal(seen.url, '/some/page?x=1');
  assert.deepEqual(r.headers['set-cookie'], ['app=1; Path=/'], 'a dev server cannot set ccc* cookies');

  // Hot reload: the WebSocket goes through with the grant, and is refused without it.
  const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/`, { headers: { cookie: grant } });
  const [msg] = await once(ws, 'message');
  assert.equal(String(msg), `hello localhost:${devPort}`);
  ws.close();
  const bad = new WebSocket(`ws://127.0.0.1:${proxyPort}/`);
  const [err] = await once(bad, 'error');
  assert.match(String((err as Error).message), /403/);
});

test('a grant for one port cannot be edited into another', async () => {
  const tok = new URL(pv.link(devPort)).pathname.split('/').pop()!;
  const forged = tok.replace(/^\d+/, '5173');
  assert.equal(pv.check(forged), null);
  assert.equal(pv.check(tok), devPort);
});

test('nameFromArgv: readable process names for common dev servers', () => {
  assert.equal(nameFromArgv(['/usr/bin/node', '/w/vt/node_modules/.bin/vite', '--port', '5173']), 'vite');
  assert.equal(nameFromArgv(['node', '/w/app/node_modules/next/dist/bin/next', 'dev']), 'next');
  assert.equal(nameFromArgv(['python3', '-m', 'http.server', '8080']), 'python3 http.server');
  assert.equal(nameFromArgv(['/home/u/.local/bin/claude']), 'claude');
  assert.equal(nameFromArgv(['uvicorn', 'app:app']), 'uvicorn');
});
