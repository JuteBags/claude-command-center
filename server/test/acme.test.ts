import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { Acme, csr, thumbprint, newAccountKeyPem, AcmeError } from '../acme.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-acme-test-'));
const hasOpenssl = (() => { try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('CSR: a valid PKCS#10 request for a DNS name and for an IP address (checked by openssl)', { skip: !hasOpenssl && 'no openssl' }, () => {
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  for (const [name, want] of [['203-0-113-7.sslip.io', 'DNS:203-0-113-7.sslip.io'], ['203.0.113.7', 'IP Address:203.0.113.7'], ['2001:db8::7', 'IP Address:2001:DB8:0:0:0:0:0:7']]) {
    const f = path.join(tmp, 'req.der');
    fs.writeFileSync(f, csr(name, key));
    const out = execFileSync('openssl', ['req', '-inform', 'DER', '-in', f, '-noout', '-verify', '-text'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.ok(out.includes(want), `${name}: ${out}`);
  }
});

test('JWK thumbprint matches RFC 7638 (the key authorization the CA checks)', () => {
  const k = crypto.createPrivateKey(newAccountKeyPem());
  const j = crypto.createPublicKey(k).export({ format: 'jwk' }) as any;
  const want = crypto.createHash('sha256').update(`{"crv":"P-256","kty":"EC","x":"${j.x}","y":"${j.y}"}`).digest('base64url');
  assert.equal(thumbprint(k), want);
});

// ---- a whole order against Pebble (Let's Encrypt's test CA) on loopback: CCC_PEBBLE=<dir with pebble and pebble-challtestsrv> ----
const PEBBLE = process.env.CCC_PEBBLE;
const freePort = () => new Promise<number>((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
const procs: ChildProcess[] = [];
let dirUrl = '', ca = '', solverPort = 0, tokens = new Map<string, string>(), solver: http.Server;
before(async () => {
  if (!PEBBLE || !hasOpenssl) return;
  // Pebble's own HTTPS listener needs a certificate; the client trusts it through `ca`.
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-keyout', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem')], { stdio: 'ignore' });
  ca = fs.readFileSync(path.join(tmp, 'c.pem'), 'utf8');
  // The box's challenge answers: what the data listener serves at /.well-known/acme-challenge/.
  solver = http.createServer((req, res) => {
    const t = /^\/\.well-known\/acme-challenge\/([\w-]+)$/.exec(req.url ?? '')?.[1];
    const v = t ? tokens.get(t) : undefined;
    res.writeHead(v ? 200 : 404, { 'content-type': 'text/plain' }); res.end(v ?? 'no');
  });
  solverPort = await freePort();
  await new Promise<void>((r) => solver.listen(solverPort, '127.0.0.1', () => r()));
  const [acmePort, mgmt, dns, dnsMgmt] = [await freePort(), await freePort(), await freePort(), await freePort()];
  fs.writeFileSync(path.join(tmp, 'pebble.json'), JSON.stringify({ pebble: {
    listenAddress: `127.0.0.1:${acmePort}`, managementListenAddress: `127.0.0.1:${mgmt}`,
    certificate: path.join(tmp, 'c.pem'), privateKey: path.join(tmp, 'k.pem'),
    httpPort: solverPort, tlsPort: 5001, ocspResponderURL: '', externalAccountBindingRequired: false,
  } }));
  // Every name resolves to 127.0.0.1 (pebble-challtestsrv as the DNS), so validation really fetches from `solver`.
  procs.push(spawn(path.join(PEBBLE, 'pebble-challtestsrv'), ['-dnsserver', `127.0.0.1:${dns}`, '-http01', '', '-https01', '', '-tlsalpn01', '', '-doh', '', '-management', `127.0.0.1:${dnsMgmt}`, '-defaultIPv4', '127.0.0.1', '-defaultIPv6', ''], { stdio: 'ignore' }));
  // Wait for the DNS to answer (its management port is up once it is) before Pebble needs it.
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${dnsMgmt}/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  // 30 % of nonces rejected: the client must retry badNonce.
  procs.push(spawn(path.join(PEBBLE, 'pebble'), ['-config', path.join(tmp, 'pebble.json'), '-dnsserver', `127.0.0.1:${dns}`], { stdio: 'ignore', env: { ...process.env, PEBBLE_VA_NOSLEEP: '1', PEBBLE_WFE_NONCEREJECT: '30' } }));
  dirUrl = `https://127.0.0.1:${acmePort}/dir`;
  for (let i = 0; i < 50; i++) { try { await fetch(dirUrl); } catch (e: any) { if (/ECONNREFUSED/.test(String(e?.cause?.code ?? e))) { await new Promise((r) => setTimeout(r, 100)); continue; } } break; }
});
after(() => { for (const p of procs) p.kill(); solver?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const solve = { set: (t: string, k: string) => { tokens.set(t, k); }, remove: (t: string) => { tokens.delete(t); } };

test('a whole order against Pebble: account, HTTP-01 answered by the box, finalize, chain; account reused', { skip: (!PEBBLE || !hasOpenssl) && 'set CCC_PEBBLE to run against Pebble' }, async () => {
  const accountKeyPem = newAccountKeyPem();
  const acme = new Acme({ directoryUrl: dirUrl, accountKeyPem, ca });
  const name = '203-0-113-7.sslip.io';
  const { certPem, keyPem } = await acme.issue(name, solve);
  const x = new crypto.X509Certificate(certPem);
  assert.match(x.subjectAltName ?? '', /DNS:203-0-113-7\.sslip\.io/);
  assert.ok(x.checkPrivateKey(crypto.createPrivateKey(keyPem)), 'the key we kept belongs to the certificate');
  assert.equal(tokens.size, 0, 'challenge answers are taken down');
  // The same account key again (a renewal): no new account, another certificate.
  const again = await new Acme({ directoryUrl: dirUrl, accountKeyPem, ca }).issue(name, solve);
  assert.notEqual(again.certPem, certPem);
});

test('a challenge the box answers wrongly fails with the CA\'s own reason', { skip: (!PEBBLE || !hasOpenssl) && 'set CCC_PEBBLE to run against Pebble' }, async () => {
  const acme = new Acme({ directoryUrl: dirUrl, accountKeyPem: newAccountKeyPem(), ca });
  const wrong = { set: (t: string) => { tokens.set(t, 'not-the-key-authorization'); }, remove: (t: string) => { tokens.delete(t); } };
  await assert.rejects(acme.issue('198-51-100-9.sslip.io', wrong), (e: any) => e instanceof AcmeError && /unauthorized/.test(e.message));
});

test('the certificate store end to end against Pebble: issue, keep, account key kept', { skip: (!PEBBLE || !hasOpenssl) && 'set CCC_PEBBLE to run against Pebble' }, async () => {
  const { certPaths, ensureCert, acmeIssuer } = await import('../certs.ts');
  const p = certPaths(path.join(tmp, 'home'));
  const issue = acmeIssuer(p, dirUrl, solve, { ca });
  assert.equal((await ensureCert(p, '192-0-2-10.sslip.io', dirUrl, issue)).status, 'issued');
  assert.equal((await ensureCert(p, '192-0-2-10.sslip.io', dirUrl, issue)).status, 'valid');
  assert.ok(fs.existsSync(p.account) && (fs.statSync(p.account).mode & 0o077) === 0, 'account key kept, private');
});
