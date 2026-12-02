// Login for the PUBLIC listener (Tailscale Funnel). Two ways in, nothing else:
//  - a 6-digit authenticator code (TOTP), or a one-time recovery code;
//  - a passkey (fingerprint / screen lock / Windows Hello), added from a session opened with a code.
// A 6-digit code is a small space, so guessing is fenced in hard: per-IP limits, a global growing delay, and a
// daily global failure budget after which codes are refused (passkeys and the private listener still work).
// The private listener (127.0.0.1:7700: CLI, hooks, SSH tunnel) keeps the owner token as the break-glass path.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CCC_HOME } from './config.ts';

export interface AuthFile {
  /** Who this is, for the authenticator app's label (e.g. an email). Not a sign-in. */
  label: string;
  /** Base32 TOTP secret (RFC 6238, SHA-1, 30 s, 6 digits: what every authenticator app does). File is 0600. */
  totpSecret: string;
  /** Last accepted time step: each code works once. */
  lastStep: number;
  /** Seconds per code (30 unless set up with --period; Google Authenticator only does 30). */
  period?: number;
  /** SHA-256 of unused one-time recovery codes. */
  recoveryHashes: string[];
}

const AUTH_FILE = () => path.join(CCC_HOME, 'auth.json');

export function readAuth(): AuthFile | null {
  try {
    const a = JSON.parse(fs.readFileSync(AUTH_FILE(), 'utf8')) as AuthFile;
    if (!a.totpSecret) return null;
    a.recoveryHashes ??= [];
    a.lastStep ??= 0;
    return a;
  } catch { return null; }
}

function writePrivate(file: string, data: string) {
  fs.mkdirSync(CCC_HOME, { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export const writeAuth = (a: AuthFile) => writePrivate(AUTH_FILE(), JSON.stringify(a, null, 2) + '\n');

// ---------- recovery codes ----------

const RC_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const recoveryHash = (c: string) => crypto.createHash('sha256').update(c.toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');

/** Ten one-time recovery codes like "k7qm-2xvd-9hpt" (~70 bits each). Show once; store only hashes. */
export function newRecoveryCodes(n = 10): { codes: string[]; hashes: string[] } {
  const group = () => Array.from({ length: 4 }, () => RC_ALPHABET[crypto.randomInt(RC_ALPHABET.length)]).join('');
  const codes = Array.from({ length: n }, () => [group(), group(), group()].join('-'));
  return { codes, hashes: codes.map(recoveryHash) };
}

/** Use up a recovery code (mutates `a`; the caller saves). */
export function useRecoveryCode(a: AuthFile, code: string): boolean {
  if (code.replace(/[^a-z0-9]/gi, '').length !== 12) return false;
  const i = a.recoveryHashes.indexOf(recoveryHash(code));
  if (i < 0) return false;
  a.recoveryHashes.splice(i, 1);
  return true;
}

// ---------- TOTP ----------

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const v = B32.indexOf(ch);
    if (v < 0) throw new Error('bad base32');
    value = (value << 5) | v; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));

/** HOTP value for a counter (RFC 4226), `digits` long. */
export function hotp(key: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** The time step this code matches (now, or ±1 step for clock drift), or -1. */
export function matchTotp(secretB32: string, code: string, t = Date.now(), period = 30): number {
  if (!/^\d{6}$/.test(code)) return -1;
  const key = base32Decode(secretB32);
  const now = Math.floor(t / 1000 / period);
  let hit = -1;
  for (const s of [now - 1, now, now + 1]) {
    if (crypto.timingSafeEqual(Buffer.from(hotp(key, s)), Buffer.from(code))) hit = s;
  }
  return hit;
}

export function otpauthUri(secretB32: string, label: string, period = 30): string {
  return `otpauth://totp/${encodeURIComponent(`CCC:${label}`)}?secret=${secretB32}&issuer=CCC&algorithm=SHA1&digits=6&period=${period}`;
}

// ---------- guessing fence ----------

export interface GuardLimits {
  /** Wrong codes in a row from one IP before that IP is blocked… */
  perIp: number;
  /** …for this many minutes. A good sign-in from the IP clears its count. */
  ipBlockMinutes: number;
  /** Failures (all IPs together) per 24 h before codes are refused until the oldest ages out or `ccc unlock`. */
  perDay: number;
  /** Max checks waiting in line. */
  queue: number;
}

export type GuardResult<T> = { ok: true; value: T } | { ok: false; status: 429 | 423; error: string };

/**
 * One check at a time for everyone; after 3 recent failures (15 min) each check waits 1, 2, 4… s (max 30 s).
 * One IP: 5 wrong codes in a row → blocked for an hour. Everyone together: 20 wrong codes per 24 h → codes
 * are refused until they age out or `ccc unlock`. With a ±1-step window a guesser's chance is then about
 * 20 × 3 / 10^6 = 0.006 % per day, however many IPs they rotate through. The daily budget survives restarts.
 */
export class Guard {
  private file: string | null;
  private fails: number[] = [];
  private byIp = new Map<string, { count: number; last: number }>();
  private chain: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  limits: GuardLimits;
  /** Called when the daily budget runs out (to alert the owner). */
  onLock: (() => void) | null = null;
  /** Called when an IP gets blocked. */
  onIpBlock: ((ip: string) => void) | null = null;

  constructor(limits: Partial<GuardLimits> = {}, file: string | null = path.join(CCC_HOME, 'guard.json')) {
    this.limits = { perIp: 5, ipBlockMinutes: 60, perDay: 20, queue: 4, ...limits };
    this.file = file;
    if (file) try { this.fails = (JSON.parse(fs.readFileSync(file, 'utf8')).fails ?? []).filter((t: unknown) => typeof t === 'number'); } catch { /* none yet */ }
  }

  private prune(now: number) {
    this.fails = this.fails.filter((t) => now - t < 24 * 3600_000);
    for (const [ip, s] of this.byIp) if (now - s.last > this.limits.ipBlockMinutes * 60_000) this.byIp.delete(ip);
  }

  delayMs(now = Date.now()): number {
    this.prune(now);
    const recent = this.fails.filter((t) => now - t < 15 * 60_000).length;
    return recent < 3 ? 0 : Math.min(30_000, 1000 * 2 ** (recent - 3));
  }

  locked(now = Date.now()): boolean { this.prune(now); return this.fails.length >= this.limits.perDay; }

  private save() { if (this.file) try { writePrivate(this.file, JSON.stringify({ fails: this.fails })); } catch { /* best effort */ } }

  ipBlocked(ip: string, now = Date.now()): boolean {
    this.prune(now);
    return (this.byIp.get(ip)?.count ?? 0) >= this.limits.perIp;
  }

  failed(ip: string, now = Date.now()) {
    this.prune(now);
    this.fails.push(now);
    const s = this.byIp.get(ip) ?? { count: 0, last: now };
    s.count++; s.last = now;
    this.byIp.set(ip, s);
    this.save();
    if (s.count === this.limits.perIp) this.onIpBlock?.(ip);
    if (this.fails.length === this.limits.perDay) this.onLock?.();
  }

  /** A good sign-in clears that IP's count. The daily budget is not refunded: only `ccc unlock` clears it. */
  succeeded(ip: string) { this.byIp.delete(ip); }

  /** Clear everything (`ccc unlock`). */
  reset() { this.fails = []; this.byIp.clear(); this.save(); }

  async run<T>(ip: string, check: () => T | Promise<T>, isOk: (v: T) => boolean): Promise<GuardResult<T>> {
    const now = Date.now();
    this.prune(now);
    if (this.locked(now)) return { ok: false, status: 423, error: 'code sign-in is paused after too many wrong codes; use a passkey, or run `ccc unlock` on the box' };
    if (this.ipBlocked(ip, now)) return { ok: false, status: 429, error: `too many wrong codes from here; try again in ${this.limits.ipBlockMinutes} minutes` };
    if (this.waiting >= this.limits.queue) return { ok: false, status: 429, error: 'too many attempts at once; wait a minute' };
    this.waiting++;
    const p = this.chain.then(async () => {
      const d = this.delayMs();
      if (d) await new Promise((r) => setTimeout(r, d));
      if (this.locked()) return { ok: false as const, status: 423 as const, error: 'code sign-in is paused after too many wrong codes; use a passkey' };
      const v = await check();
      if (isOk(v)) this.succeeded(ip); else this.failed(ip);
      return { ok: true as const, value: v };
    }).finally(() => { this.waiting--; });
    this.chain = p.catch(() => {});
    return p;
  }
}

/** Forget the guard's failure history (CLI `ccc unlock`). */
export function unlockGuard() { try { fs.rmSync(path.join(CCC_HOME, 'guard.json')); } catch { /* none */ } }

// ---------- sessions ----------

export const SESSION_COOKIE = '__Host-ccc_s';
export const sessionHash = (id: string) => crypto.createHash('sha256').update(id).digest('hex');
export const newSessionId = () => crypto.randomBytes(32).toString('base64url');
