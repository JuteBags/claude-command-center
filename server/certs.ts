// The direct data channel's certificate on disk (#29): $CCC_HOME/tls/. Issued and renewed through ACME only when
// needed, so a box never spends Let's Encrypt's limits for nothing (sslip.io is not on the Public Suffix List: every
// sslip.io user shares its weekly quota). A failure backs off for hours and is kept verbatim for `ccc doctor`.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Acme, AcmeError, newAccountKeyPem, type Solver } from './acme.ts';

export interface CertState {
  host: string | null;
  /** Names besides host on the same certificate (preview slots); absent = none. */
  extra?: string[];
  directoryUrl: string | null;
  notBefore: number | null;
  notAfter: number | null;
  /** Last attempt and its outcome; nextTry: no new attempt before this (backoff after a failure). */
  lastTry: number | null;
  lastError: string | null;
  failures: number;
  nextTry: number | null;
}
const EMPTY: CertState = { host: null, directoryUrl: null, notBefore: null, notAfter: null, lastTry: null, lastError: null, failures: 0, nextTry: null };

export interface CertPaths { dir: string; account: string; key: string; cert: string; state: string }
export const certPaths = (home: string): CertPaths => {
  const dir = path.join(home, 'tls');
  return { dir, account: path.join(dir, 'account.key'), key: path.join(dir, 'data.key'), cert: path.join(dir, 'data.crt'), state: path.join(dir, 'state.json') };
};

/**
 * Write a private file (a key, the account, the state) atomically, 0600 in a 0700 folder. A mode given to
 * writeFileSync only applies when it creates the file, so a .tmp left by a crash (perhaps 0644) is removed first and
 * the new one created exclusively (never through a link someone put there); the folder is tightened if it exists.
 */
export const writePrivate = (f: string, data: string) => { stagePrivate(f, data); fs.renameSync(`${f}.tmp`, f); };
function stagePrivate(f: string, data: string) {
  const dir = path.dirname(f), tmp = `${f}.tmp`;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
}
/**
 * A new key and certificate: both written out in full first, then renamed in place back to back, the certificate
 * last. Two renames can't be one atomic step, so every reader checks the pair (currentCert here; the root hook
 * compares public keys and is started by the certificate's change, so it runs once both are in; nginx refuses a
 * mismatched pair on reload and keeps the one it has).
 */
export function writePair(p: CertPaths, keyPem: string, certPem: string) {
  stagePrivate(p.key, keyPem);
  stagePrivate(p.cert, certPem);
  fs.renameSync(`${p.key}.tmp`, p.key);
  fs.renameSync(`${p.cert}.tmp`, p.cert);
}

export function readState(p: CertPaths): CertState {
  try { return { ...EMPTY, ...JSON.parse(fs.readFileSync(p.state, 'utf8')) }; } catch { return { ...EMPTY }; }
}

/** The certificate on disk, if it is for `host` (and each of `extra`), parses, and its key matches. */
export function currentCert(p: CertPaths, host: string, extra: string[] = []): { notBefore: number; notAfter: number } | null {
  try {
    const x = new crypto.X509Certificate(fs.readFileSync(p.cert));
    const key = crypto.createPrivateKey(fs.readFileSync(p.key));
    if (!x.checkPrivateKey(key)) return null;
    const names = (x.subjectAltName ?? '').split(',').map((s) => s.trim().replace(/^(DNS|IP Address):/, '').toLowerCase());
    if (![host, ...extra].every((n) => names.includes(n.toLowerCase()))) return null;
    return { notBefore: Date.parse(x.validFrom), notAfter: Date.parse(x.validTo) };
  } catch { return null; }
}

/** Renew when a third of the lifetime is left (30 days of a 90-day certificate; 2 days of a 6-day one). */
export function dueForRenewal(c: { notBefore: number; notAfter: number }, now: number): boolean {
  return now >= c.notAfter - (c.notAfter - c.notBefore) / 3;
}

/** After the n-th failure in a row: 1 h, 3 h, 9 h, then a day. Rate-limited by the CA: a day at once. */
export function backoffMs(failures: number, rateLimited: boolean): number {
  if (rateLimited) return 24 * 3600_000;
  return Math.min(24 * 3600_000, 3600_000 * 3 ** Math.max(0, failures - 1));
}

export type Issue = (host: string, extra?: string[]) => Promise<{ certPem: string; keyPem: string }>;
export interface EnsureResult { status: 'valid' | 'issued' | 'waiting' | 'failed'; notAfter?: number; error?: string; nextTry?: number }

/**
 * Make sure $CCC_HOME/tls holds a valid certificate for `host`: keep the one there, renew it when due, or issue one.
 * Never asks the CA while backing off after a failure. `issue` is the ACME call (injected for tests).
 */
export async function ensureCert(p: CertPaths, host: string, directoryUrl: string, issue: Issue, now = Date.now(), extra: string[] = []): Promise<EnsureResult> {
  const st = readState(p);
  const cur = currentCert(p, host, extra);
  // Valid for host alone: what keeps the /ws channel working while a certificate with more names can't be had.
  const hostOnly = extra.length ? currentCert(p, host) : cur;
  // A change of name, of the extra names, or of CA (staging → production) needs a new certificate, and starts the
  // backoff afresh.
  const same = st.host === host && st.directoryUrl === directoryUrl && (st.extra ?? []).join() === extra.join();
  if (cur && same && !dueForRenewal(cur, now)) {
    // A valid certificate that isn't due: an error kept from an earlier try (a renewal that failed before this one
    // was issued, or one put on disk some other way) is history. Clear it, so nothing shows a failure beside it.
    if (st.lastError || st.failures || st.nextTry) writePrivate(p.state, JSON.stringify({ ...st, lastError: null, failures: 0, nextTry: null, host, extra, directoryUrl }, null, 2) + '\n');
    return { status: 'valid', notAfter: cur.notAfter };
  }
  if (same && st.nextTry && now < st.nextTry) return { status: 'waiting', error: st.lastError ?? undefined, nextTry: st.nextTry, notAfter: hostOnly?.notAfter };
  const save = (s: Partial<CertState>) => writePrivate(p.state, JSON.stringify({ ...st, ...s, host, extra, directoryUrl }, null, 2) + '\n');
  try {
    const { certPem, keyPem } = await issue(host, extra);
    writePair(p, keyPem, certPem);
    const c = currentCert(p, host, extra)!;
    save({ notBefore: c.notBefore, notAfter: c.notAfter, lastTry: now, lastError: null, failures: 0, nextTry: null });
    return { status: 'issued', notAfter: c.notAfter };
  } catch (e: any) {
    const failures = (same ? st.failures : 0) + 1;
    const error = e instanceof AcmeError ? `${e.type ? `${e.type}: ` : ''}${e.message}` : String(e?.message ?? e);
    const rateLimited = /rateLimited/i.test(error);
    const nextTry = now + backoffMs(failures, rateLimited);
    // The extra names failed (say nginx doesn't route them yet) and the channel's own certificate is missing or due:
    // get one for host alone, so /ws never runs out because of the extras. The extras keep their backoff.
    let kept = hostOnly;
    if (extra.length && !rateLimited && (!hostOnly || dueForRenewal(hostOnly, now))) {
      try {
        const { certPem, keyPem } = await issue(host, []);
        writePair(p, keyPem, certPem);
        kept = currentCert(p, host);
      } catch { /* both failed: the error saved is the one with the extras */ }
    }
    save({ lastTry: now, lastError: error, failures, nextTry, ...(kept ? { notBefore: kept.notBefore, notAfter: kept.notAfter } : {}) });
    return { status: 'failed', error, nextTry, notAfter: kept?.notAfter };
  }
}

/** The ACME call for ensureCert: the account key is created once and kept in $CCC_HOME/tls/account.key. */
export function acmeIssuer(p: CertPaths, directoryUrl: string, solver: Solver, opts: { ca?: string; log?: (m: string) => void } = {}): Issue {
  return (host, extra = []) => {
    let accountKeyPem: string;
    try { accountKeyPem = fs.readFileSync(p.account, 'utf8'); } catch { accountKeyPem = newAccountKeyPem(); writePrivate(p.account, accountKeyPem); }
    return new Acme({ directoryUrl, accountKeyPem, ca: opts.ca, log: opts.log }).issue([host, ...extra], solver);
  };
}
