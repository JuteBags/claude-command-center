import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { certPaths, ensureCert, readState, backoffMs, dueForRenewal, writePrivate, writePair, currentCert } from '../certs.ts';
import { AcmeError } from '../acme.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-certs-test-'));
after(() => fs.rmSync(home, { recursive: true, force: true }));
const hasOpenssl = (() => { try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const DIR = 'https://acme-staging.example/directory';
const DAY = 86400_000;

/** A self-signed certificate for `host`, valid `days` days from now. */
function selfSigned(host: string, days: number) {
  const d = fs.mkdtempSync(path.join(home, 'ss-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', String(days), '-subj', `/CN=${host}`,
    '-addext', `subjectAltName=DNS:${host}`, '-keyout', path.join(d, 'k'), '-out', path.join(d, 'c')], { stdio: 'ignore' });
  return { certPem: fs.readFileSync(path.join(d, 'c'), 'utf8'), keyPem: fs.readFileSync(path.join(d, 'k'), 'utf8') };
}

test('renewal window and backoff', () => {
  const c = { notBefore: 0, notAfter: 90 * DAY };
  assert.equal(dueForRenewal(c, 59 * DAY), false);
  assert.equal(dueForRenewal(c, 60 * DAY), true);
  assert.deepEqual([1, 2, 3, 4, 9].map((n) => backoffMs(n, false) / 3600_000), [1, 3, 9, 24, 24]);
  assert.equal(backoffMs(1, true), 24 * 3600_000);
});

test('issues once, keeps a valid certificate (no CA call), files are private', { skip: !hasOpenssl && 'no openssl' }, async () => {
  const p = certPaths(path.join(home, 'a'));
  let calls = 0;
  const issue = async (h: string) => { calls++; return selfSigned(h, 90); };
  const r1 = await ensureCert(p, '203-0-113-7.sslip.io', DIR, issue);
  assert.equal(r1.status, 'issued');
  const r2 = await ensureCert(p, '203-0-113-7.sslip.io', DIR, issue);
  assert.equal(r2.status, 'valid');
  assert.equal(calls, 1, 'a valid certificate is not issued again');
  for (const f of [p.key, p.cert, p.state]) assert.equal(fs.statSync(f).mode & 0o077, 0, `${f} is private`);
  // Another host name (the box's address changed): a new certificate.
  assert.equal((await ensureCert(p, '198-51-100-9.sslip.io', DIR, issue)).status, 'issued');
  assert.equal(calls, 2);
  // Inside the last third of its life: renewed.
  assert.equal((await ensureCert(p, '198-51-100-9.sslip.io', DIR, issue, Date.now() + 61 * DAY)).status, 'issued');
  assert.equal(calls, 3);
  // Another CA (a staging certificate, then production): a new certificate even though the one on disk is valid.
  assert.equal((await ensureCert(p, '198-51-100-9.sslip.io', 'https://acme-production.example/directory', issue)).status, 'issued');
  assert.equal(calls, 4);
  assert.equal((await ensureCert(p, '198-51-100-9.sslip.io', 'https://acme-production.example/directory', issue)).status, 'valid');
  assert.equal(calls, 4);
});

test('a failure backs off (no CA call until then), keeps the CA\'s words, and a rate limit waits a day', { skip: !hasOpenssl && 'no openssl' }, async () => {
  const p = certPaths(path.join(home, 'b'));
  let calls = 0;
  const failing = async () => { calls++; throw new AcmeError(403, 'urn:ietf:params:acme:error:unauthorized', 'Invalid response from http://x/.well-known/acme-challenge/t: 404'); };
  const t0 = Date.now();
  const r = await ensureCert(p, 'box.example', DIR, failing, t0);
  assert.equal(r.status, 'failed');
  assert.match(r.error!, /unauthorized: Invalid response .* 404/);
  assert.equal((await ensureCert(p, 'box.example', DIR, failing, t0 + 30 * 60_000)).status, 'waiting');
  assert.equal(calls, 1);
  assert.equal((await ensureCert(p, 'box.example', DIR, failing, t0 + 61 * 60_000)).status, 'failed');
  assert.equal(readState(p).failures, 2);
  assert.equal(readState(p).nextTry, t0 + 61 * 60_000 + 3 * 3600_000);
  const limited = async () => { throw new AcmeError(429, 'urn:ietf:params:acme:error:rateLimited', 'too many certificates already issued for "sslip.io"'); };
  const q = await ensureCert(certPaths(path.join(home, 'c')), 'box.example', DIR, limited, t0);
  assert.equal(q.nextTry, t0 + 24 * 3600_000);
  // A good certificate after failures clears them.
  assert.equal((await ensureCert(p, 'box.example', DIR, async (h) => selfSigned(h, 90), t0 + 10 * 3600_000)).status, 'issued');
  assert.equal(readState(p).failures, 0);
  assert.equal(readState(p).lastError, null);
});

test('a private file stays private even when a crash left its .tmp behind world-readable', () => {
  const p = certPaths(fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-certs-tmp-')));
  fs.mkdirSync(p.dir, { mode: 0o755 });
  fs.chmodSync(p.dir, 0o755);
  fs.writeFileSync(`${p.key}.tmp`, 'stale', { mode: 0o644 });
  fs.chmodSync(`${p.key}.tmp`, 0o644);
  writePrivate(p.key, 'secret');
  assert.equal(fs.statSync(p.key).mode & 0o777, 0o600);
  assert.equal(fs.statSync(p.dir).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(p.key, 'utf8'), 'secret');
  assert.ok(!fs.existsSync(`${p.key}.tmp`));
  fs.rmSync(path.dirname(p.dir), { recursive: true, force: true });
});

test('a valid certificate that is not due clears an error kept from an earlier try', { skip: !hasOpenssl && 'no openssl' }, async () => {
  const p = certPaths(fs.mkdtempSync(path.join(home, 'stale-')));
  const host = '9-9-9-9.sslip.io';
  const { certPem, keyPem } = selfSigned(host, 90);
  writePrivate(p.key, keyPem); writePrivate(p.cert, certPem);
  writePrivate(p.state, JSON.stringify({ host, directoryUrl: DIR, lastError: 'urn:ietf:params:acme:error:connection: timeout', failures: 2, nextTry: Date.now() + DAY }));
  let calls = 0;
  const r = await ensureCert(p, host, DIR, async () => { calls++; throw new Error('no'); });
  assert.equal(r.status, 'valid');
  assert.equal(calls, 0);
  const st = readState(p);
  assert.deepEqual([st.lastError, st.failures, st.nextTry], [null, 0, null]);
});

test('a new key and certificate land as a pair: staged first, the certificate renamed last', { skip: !hasOpenssl && 'no openssl' }, () => {
  const p = certPaths(fs.mkdtempSync(path.join(home, 'pair-')));
  const a = selfSigned('1-1-1-1.sslip.io', 30);
  writePair(p, a.keyPem, a.certPem);
  assert.ok(!fs.existsSync(`${p.key}.tmp`) && !fs.existsSync(`${p.cert}.tmp`));
  assert.ok(fs.statSync(p.cert).mtimeMs >= fs.statSync(p.key).mtimeMs);
  assert.ok(currentCert(p, '1-1-1-1.sslip.io'));
  // A key without its certificate (a reader between the two renames) is never taken for a valid pair.
  const b = selfSigned('1-1-1-1.sslip.io', 30);
  fs.writeFileSync(p.key, b.keyPem);
  assert.equal(currentCert(p, '1-1-1-1.sslip.io'), null);
});

/** Self-signed for several names (the first is the CN). */
function selfSignedMany(names: string[], days: number) {
  const d = fs.mkdtempSync(path.join(home, 'sm-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', String(days), '-subj', `/CN=${names[0]}`,
    '-addext', `subjectAltName=${names.map((n) => `DNS:${n}`).join(',')}`, '-keyout', path.join(d, 'k'), '-out', path.join(d, 'c')], { stdio: 'ignore' });
  return { certPem: fs.readFileSync(path.join(d, 'c'), 'utf8'), keyPem: fs.readFileSync(path.join(d, 'k'), 'utf8') };
}

test('preview names: one certificate for host + slots; failing slots never cost the host its certificate', { skip: !hasOpenssl && 'no openssl' }, async () => {
  const host = '203-0-113-9.sslip.io', slots = [`p1.${host}`, `p2.${host}`];
  const p = certPaths(path.join(home, 'slots'));
  // A host-only certificate, valid: adding slots asks once for all names together.
  assert.equal((await ensureCert(p, host, DIR, async (h) => selfSigned(h, 90))).status, 'issued');
  const asked: string[][] = [];
  let slotsFail = true;
  const issue = async (h: string, extra: string[] = []) => {
    asked.push([h, ...extra]);
    if (extra.length && slotsFail) throw new AcmeError(403, 'unauthorized', 'p1 not reachable');
    return selfSignedMany([h, ...extra], 365);
  };
  const t0 = Date.now();
  const r = await ensureCert(p, host, DIR, issue, t0, slots);
  assert.equal(r.status, 'failed');
  assert.deepEqual(asked, [[host, ...slots]], 'the host certificate is not due: no host-only reissue');
  assert.ok(currentCert(p, host), 'the host keeps its certificate');
  assert.equal(currentCert(p, host, slots), null);
  // Backing off: no CA call.
  assert.equal((await ensureCert(p, host, DIR, issue, t0 + 30 * 60_000, slots)).status, 'waiting');
  assert.equal(asked.length, 1);
  // Host certificate due and slots still failing: a host-only one keeps /ws alive.
  const late = t0 + 70 * DAY;
  const r2 = await ensureCert(p, host, DIR, issue, late, slots);
  assert.equal(r2.status, 'failed');
  assert.deepEqual(asked.at(-1), [host]);
  assert.ok(currentCert(p, host));
  // Slots work now: one certificate covers all.
  slotsFail = false;
  assert.equal((await ensureCert(p, host, DIR, issue, late + 30 * DAY, slots)).status, 'issued');
  assert.ok(currentCert(p, host, slots));
  assert.equal((await ensureCert(p, host, DIR, issue, late + 30 * DAY, slots)).status, 'valid');
});
