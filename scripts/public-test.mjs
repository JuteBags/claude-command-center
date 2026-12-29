// Tests the PUBLIC listener (the Tailscale Funnel target) against a real daemon, no claude needed:
// host allowlist, no hooks / Bearer / token login, code sign-in with replay block, per-IP block,
// session cookie, WebSocket auth, passkey enrolment gating. Run: node scripts/public-test.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-public-'));
const PRIV = Number(process.env.TEST_PORT ?? 7731), PUB = PRIV + 1, HOST = 'ccc-box.example.ts.net';
fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({ port: PRIV, publicPort: PUB, publicHosts: [HOST], workRoot: HOME, backend: 'pty' }));

const { newTotpSecret, hotp, base32Decode, writeAuth, newRecoveryCodes } = await import('../server/auth.ts');
process.env.CCC_HOME = HOME;
const secret = newTotpSecret();
const rec = newRecoveryCodes(2);
fs.writeFileSync(path.join(HOME, 'auth.json'), JSON.stringify({ label: 'test', totpSecret: secret, lastStep: 0, recoveryHashes: rec.hashes }), { mode: 0o600 });
void writeAuth;
const code = (offset = 0) => hotp(base32Decode(secret), Math.floor(Date.now() / 30000) + offset);

const d = spawn(process.execPath, ['bin/ccc.mjs', 'serve'], { env: { ...process.env, CCC_HOME: HOME }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
d.stdout.on('data', (c) => { log += c; });
d.stderr.on('data', (c) => { log += c; });
await new Promise((r) => setTimeout(r, 2500));

function req(port, method, p, { headers = {}, body, host = HOST } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: {
      host, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers,
    } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch { /* not json */ } resolve({ s: res.statusCode, h: res.headers, j, b }); });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const browser = (ip, extra = {}) => ({ origin: `https://${HOST}`, 'x-ccc': '1', 'x-forwarded-for': ip, ...extra });

let pass = 0, fail = 0;
const check = (name, ok, info = '') => { if (ok) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} ${info}`); } };

try {
  const tok = JSON.parse(fs.readFileSync(path.join(HOME, 'secrets.json'), 'utf8')).token;
  let r = await req(PUB, 'GET', '/api/state', { host: 'evil.example' });
  check('unknown Host is refused (421)', r.s === 421, r.s);
  r = await req(PUB, 'GET', '/api/state', { host: '127.0.0.1' });
  check('loopback Host is not a public host (421)', r.s === 421, r.s);
  r = await req(PUB, 'POST', '/hook/abc', { headers: { 'x-ccc-token': 'x' }, body: {} });
  check('hooks are not served publicly (404)', r.s === 404, r.s);
  r = await req(PUB, 'GET', '/api/state', { headers: { authorization: `Bearer ${tok}` } });
  check('the owner token (Bearer) does not work publicly (401)', r.s === 401, r.s);
  r = await req(PUB, 'GET', `/login?token=${tok}`);
  check('token login link is not served publicly (404)', r.s === 404, r.s);
  r = await req(PUB, 'POST', '/api/login', { headers: { 'x-ccc': '1', 'x-forwarded-for': '9.9.9.1' }, body: { code: code() } });
  check('login without Origin is refused (403)', r.s === 403, r.s);
  r = await req(PUB, 'POST', '/api/login', { headers: browser('9.9.9.1', { origin: `http://${HOST}` }), body: { code: code() } });
  check('login from an http:// origin is refused (403)', r.s === 403, r.s);

  r = await req(PUB, 'GET', '/api/auth/status', { headers: browser('9.9.9.1') });
  check('auth status: signed out, code set up, no passkeys', r.s === 200 && r.j.signedIn === false && r.j.code === true && r.j.passkeys === 0, JSON.stringify(r.j));

  // CCC Link: its own socket and its two public files; nothing else opens without a sign-in.
  r = await req(PUB, 'GET', '/link/install.ps1');
  check('the link installer is served, with this https address filled in', r.s === 200 && r.b.includes(`'https://${HOST}'`) && !r.b.includes('__CCC_URL__'), r.s);
  r = await req(PUB, 'GET', '/link/ccc-link.mjs'); check('the link program is served', r.s === 200 && /CCC Link, the laptop side/.test(r.b), r.s);
  r = await req(PUB, 'GET', '/link/../server/link.ts'); check('no other file is', !/class Links/.test(r.b), r.s);
  r = await req(PUB, 'POST', '/api/links/code', { headers: browser('9.9.9.1'), body: {} }); check('a pairing code needs a sign-in (401)', r.s === 401, r.s);
  const { WebSocket: WS } = await import('ws');
  const link = (headers, first) => new Promise((res) => { const w = new WS(`ws://127.0.0.1:${PUB}/ws/link`, { headers: { host: HOST, ...headers } }); w.on('open', () => w.send(first)); w.on('message', (d) => { res(JSON.parse(String(d))); w.close(); }); w.on('error', () => res('no')); w.on('close', () => res('closed')); });
  check('link socket: a wrong token is refused', (await link({}, '{"t":"auth","id":"x","token":"y"}')).t === 'refused');
  check('link socket: no code, no pairing', (await link({}, '{"t":"pair","code":"AAAAAAAA"}')).t === 'refused');
  check('link socket: not for browsers', await link({ origin: `https://${HOST}` }, '{}') === 'no');
  check('link socket: unknown Host', await link({ host: 'evil.example' }, '{}') === 'no');
  check('and the server still runs', (await req(PUB, 'GET', '/api/auth/status', { headers: browser('9.9.9.1') })).s === 200);

  const good = code();
  r = await req(PUB, 'POST', '/api/login', { headers: browser('9.9.9.1'), body: { code: good } });
  const cookie = (r.h['set-cookie'] ?? [])[0] ?? '';
  check('a correct code signs in and sets a Secure HttpOnly __Host- cookie', r.s === 200 && /^__Host-ccc_s=/.test(cookie) && /Secure/.test(cookie) && /HttpOnly/.test(cookie) && /SameSite=Strict/.test(cookie), `${r.s} ${cookie}`);
  const sess = cookie.split(';')[0];
  r = await req(PUB, 'POST', '/api/login', { headers: browser('9.9.9.2'), body: { code: good } });
  check('the same code cannot be used twice (401)', r.s === 401, r.s);

  r = await req(PUB, 'GET', '/api/state', { headers: { cookie: sess } });
  check('the session cookie opens the API', r.s === 200 && Array.isArray(r.j?.agents), r.s);
  r = await req(PUB, 'POST', '/api/agents/x/send', { headers: { cookie: sess, 'x-ccc': '1' }, body: { text: 'hi' } });
  check('a POST without Origin is refused even when signed in (403)', r.s === 403, r.s);
  r = await req(PUB, 'GET', '/api/auth/status', { headers: { ...browser('9.9.9.1'), cookie: sess } });
  check('auth status: signed in with a code, may add a passkey', r.j?.signedIn === true && r.j?.how === 'code' && r.j?.canAddPasskey === true, JSON.stringify(r.j));
  r = await req(PUB, 'POST', '/api/auth/passkey/register-options', { headers: { ...browser('9.9.9.1'), cookie: sess }, body: {} });
  check('passkey enrolment options for a code session (rpID = public host)', r.s === 200 && r.j?.rp?.id === HOST && r.j?.authenticatorSelection?.userVerification === 'required', JSON.stringify(r.j)?.slice(0, 200));
  r = await req(PUB, 'POST', '/api/auth/passkey/register-options', { headers: browser('9.9.9.1'), body: {} });
  check('passkey enrolment refused when signed out (401)', r.s === 401, r.s);
  r = await req(PUB, 'GET', '/api/auth/sessions', { headers: { ...browser('9.9.9.1'), cookie: sess } });
  check('sessions list shows this one as current, with ip and how', r.s === 200 && r.j?.some?.((x) => x.current && x.how === 'code' && x.ip === '9.9.9.1'), JSON.stringify(r.j)?.slice(0, 200));
  r = await req(PUB, 'POST', '/api/auth/reauth', { headers: { ...browser('9.9.9.1'), cookie: sess }, body: { code: rec.codes[1] } });
  check('re-confirm with a code (fresh for sensitive actions)', r.s === 200 && r.j?.freshUntil > Date.now(), `${r.s} ${r.b}`);
  r = await req(PUB, 'POST', '/api/auth/passkeys', { headers: { ...browser('9.9.9.1'), cookie: sess }, body: { action: 'delete', id: 'nope' } });
  check('deleting an unknown passkey is a 404 (after the fresh check)', r.s === 404, r.s);
  r = await req(PUB, 'POST', '/api/auth/sessions', { headers: { ...browser('9.9.9.1'), cookie: sess }, body: { action: 'revoke-others' } });
  check('sign out all other sessions', r.s === 200 && typeof r.j?.ended === 'number', `${r.s} ${r.b}`);
  r = await req(PUB, 'POST', '/api/auth/passkey/login-options', { headers: browser('9.9.9.1'), body: {} });
  check('passkey sign-in options are offered', r.s === 200 && r.j?.rpId === HOST && r.j?.userVerification === 'required', JSON.stringify(r.j));

  // WebSocket
  const ws = (headers) => new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: PUB, path: '/ws', headers: {
      host: HOST, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), ...headers,
    } });
    r.on('upgrade', (res, sock) => { sock.destroy(); resolve(101); });
    r.on('response', (res) => resolve(res.statusCode));
    r.on('error', () => resolve(-1));
    r.end();
  });
  check('WebSocket without a session is refused', (await ws({ origin: `https://${HOST}` })) !== 101);
  check('WebSocket with a session but a foreign Origin is refused', (await ws({ origin: 'https://evil.example', cookie: sess })) !== 101);
  check('WebSocket with a session and our Origin connects', (await ws({ origin: `https://${HOST}`, cookie: sess })) === 101);

  r = await req(PUB, 'POST', '/api/logout', { headers: { ...browser('9.9.9.1'), cookie: sess }, body: {} });
  r = await req(PUB, 'GET', '/api/state', { headers: { cookie: sess } });
  check('after logout the cookie no longer works', r.s === 401, r.s);

  // Recovery code
  r = await req(PUB, 'POST', '/api/login', { headers: browser('9.9.9.3'), body: { code: rec.codes[0] } });
  check('a recovery code signs in', r.s === 200, r.s);
  r = await req(PUB, 'POST', '/api/login', { headers: browser('9.9.9.3'), body: { code: rec.codes[0] } });
  check('the same recovery code works only once', r.s === 401, r.s);

  // Per-IP block: 5 wrong in a row (one wrong already above from 9.9.9.3 → 4 more), then refused even with a good code.
  const t0 = Date.now();
  for (let i = 0; i < 4; i++) await req(PUB, 'POST', '/api/login', { headers: browser('9.9.9.3'), body: { code: '000000' } });
  r = await req(PUB, 'POST', '/api/login', { headers: browser('9.9.9.3'), body: { code: code(1) } });
  check('after 5 wrong codes the IP is blocked, even for a right code (429)', r.s === 429, `${r.s} ${r.b}`);
  console.log(`   (global delay kicked in: those attempts took ${Math.round((Date.now() - t0) / 1000)} s)`);
  r = await req(PUB, 'POST', '/api/login', { headers: browser('9.9.9.4'), body: { code: code(1) } });
  check('another IP can still sign in', r.s === 200, r.s);

  r = await req(PRIV, 'GET', '/api/state', { host: '127.0.0.1', headers: { authorization: `Bearer ${tok}` } });
  check('the private listener still works with the token', r.s === 200, r.s);
  const audit = r.s === 200 ? (await req(PRIV, 'GET', '/api/audit', { host: '127.0.0.1', headers: { authorization: `Bearer ${tok}` } })).j : [];
  check('audit log has the sign-ins, failures and the IP block', ['login', 'logout', 'login-failed', 'login-ip-blocked', 'recovery-code-used'].every((a) => audit.some((x) => x.action === a)), audit.map((x) => x.action).join(','));
} finally {
  d.kill();
  await new Promise((r) => setTimeout(r, 300));
  if (fail) console.log('\ndaemon log:\n' + log);
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* windows locks */ }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
