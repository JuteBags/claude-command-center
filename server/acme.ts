// A small ACME client (RFC 8555) for the direct data channel's certificate (#29): Let's Encrypt over HTTP-01, with
// node's own crypto. No dependency, nothing box-specific: the directory URL, the host name and where the challenge is
// answered all come from the caller.
//
// Flow: account (kept, reused) → order for one name → HTTP-01 challenge answered by `solver` → finalize with a CSR →
// download the chain. A "badNonce" is retried; pending states are polled with the server's Retry-After.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/** Let's Encrypt. Tests and dry runs use STAGING (separate, much higher limits); production only for a real box. */
export const LE_PRODUCTION = 'https://acme-v02.api.letsencrypt.org/directory';
export const LE_STAGING = 'https://acme-staging-v02.api.letsencrypt.org/directory';

export interface Solver {
  /** Serve `keyAuth` at http://<host>/.well-known/acme-challenge/<token> until remove(). */
  set(token: string, keyAuth: string): void;
  remove(token: string): void;
}
export interface AcmeOptions {
  directoryUrl: string;
  /** PEM of the account key (EC P-256). Kept by the caller, so the account is reused and not re-created. */
  accountKeyPem: string;
  /** Extra CA for the ACME server's own TLS (tests: Pebble's self-signed listener). */
  ca?: string;
  /** For logs and the CA's records; never required by Let's Encrypt. */
  contact?: string[];
  log?: (m: string) => void;
}
export class AcmeError extends Error {
  type: string; status: number;
  constructor(status: number, type: string, detail: string) { super(detail); this.status = status; this.type = type; }
}

// ---------- tiny DER writer (enough for a PKCS#10 CSR) ----------
function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const b: number[] = []; while (n > 0) { b.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | b.length, ...b]);
}
const tlv = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...parts: Buffer[]) => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]) => tlv(0x31, Buffer.concat(parts));
function oid(s: string): Buffer {
  const p = s.split('.').map(Number);
  const out = [40 * p[0] + p[1]];
  for (const v of p.slice(2)) {
    const b: number[] = [v & 0x7f]; let x = v >>> 7;
    while (x > 0) { b.unshift((x & 0x7f) | 0x80); x >>>= 7; }
    out.push(...b);
  }
  return tlv(0x06, Buffer.from(out));
}
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
const octets = (b: Buffer) => tlv(0x04, b);
const bits = (b: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));

/**
 * A PKCS#10 certificate request for one name or several (DNS names, or IP addresses), signed with `key` (EC P-256).
 * DER. The first name is the subject's CN.
 */
export function csr(names: string | string[], key: crypto.KeyObject): Buffer {
  const all = Array.isArray(names) ? names : [names];
  const name = all[0];
  const ip = net.isIP(name);
  const sanOf = (n: string) => {
    const v = net.isIP(n);
    return v ? tlv(0x87, v === 4 ? Buffer.from(n.split('.').map(Number)) : ipv6Bytes(n)) : tlv(0x82, Buffer.from(n, 'ascii'));
  };
  const ext = seq(seq(oid('2.5.29.17'), octets(seq(...all.map(sanOf)))));
  const attrs = tlv(0xa0, seq(oid('1.2.840.113549.1.9.14'), set(ext)));
  // Subject: CN=<name> for DNS names (an empty subject is fine too, but some tools show it oddly); none for an IP.
  const subject = ip ? seq() : seq(set(seq(oid('2.5.4.3'), utf8(name))));
  const spki = key.type === 'private' ? crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }) : key.export({ type: 'spki', format: 'der' });
  const info = seq(tlv(0x02, Buffer.from([0])), subject, spki, attrs);
  const sig = crypto.sign('sha256', info, { key, dsaEncoding: 'der' });
  return seq(info, seq(oid('1.2.840.10045.4.3.2')), bits(sig));
}
function ipv6Bytes(a: string): Buffer {
  const [head, tail = ''] = a.split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  return Buffer.concat(groups.map((g) => { const b = Buffer.alloc(2); b.writeUInt16BE(parseInt(g || '0', 16)); return b; }));
}

// ---------- JWS ----------
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
function jwkOf(key: crypto.KeyObject) {
  const j = crypto.createPublicKey(key).export({ format: 'jwk' }) as { crv: string; kty: string; x: string; y: string };
  return { crv: j.crv, kty: j.kty, x: j.x, y: j.y }; // the order RFC 7638 thumbprints need
}
export function thumbprint(key: crypto.KeyObject): string {
  return b64u(crypto.createHash('sha256').update(JSON.stringify(jwkOf(key))).digest());
}
export const newAccountKeyPem = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

interface Res { status: number; headers: http.IncomingHttpHeaders; body: Buffer }
function request(url: string, method: string, body: string | null, ca?: string, accept?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {
      method, ca, timeout: 30_000,
      headers: { 'user-agent': 'ccc-acme/1', ...(body !== null ? { 'content-type': 'application/jose+json' } : {}), ...(accept ? { accept } : {}) },
    }, (res) => {
      const c: Buffer[] = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(c) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`ACME request timed out: ${url}`)));
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Acme {
  private o: AcmeOptions;
  private key: crypto.KeyObject;
  private dir: Record<string, string> | null = null;
  private nonce: string | null = null;
  private kid: string | null = null;
  constructor(o: AcmeOptions) { this.o = o; this.key = crypto.createPrivateKey(o.accountKeyPem); }
  private log(m: string) { this.o.log?.(m); }

  private async directory() {
    if (this.dir) return this.dir;
    const r = await request(this.o.directoryUrl, 'GET', null, this.o.ca);
    if (r.status !== 200) throw new AcmeError(r.status, 'directory', `ACME directory answered HTTP ${r.status}`);
    return (this.dir = JSON.parse(r.body.toString()));
  }
  private async newNonce(): Promise<string> {
    if (this.nonce) { const n = this.nonce; this.nonce = null; return n; }
    const r = await request((await this.directory()).newNonce, 'HEAD', null, this.o.ca);
    const n = r.headers['replay-nonce'];
    if (typeof n !== 'string') throw new AcmeError(r.status, 'nonce', 'no Replay-Nonce from the ACME server');
    return n;
  }
  /** A signed POST (payload null = POST-as-GET). Retries once on badNonce, as RFC 8555 §6.5 asks. */
  private async post(url: string, payload: unknown, useJwk = false, accept?: string): Promise<Res & { json: any }> {
    for (let attempt = 0; ; attempt++) {
      const prot: Record<string, unknown> = { alg: 'ES256', nonce: await this.newNonce(), url };
      if (useJwk || !this.kid) prot.jwk = jwkOf(this.key); else prot.kid = this.kid;
      const p64 = b64u(JSON.stringify(prot)), body64 = payload === null ? '' : b64u(JSON.stringify(payload));
      const sig = crypto.sign('sha256', Buffer.from(`${p64}.${body64}`), { key: this.key, dsaEncoding: 'ieee-p1363' });
      const r = await request(url, 'POST', JSON.stringify({ protected: p64, payload: body64, signature: b64u(sig) }), this.o.ca, accept);
      const n = r.headers['replay-nonce']; if (typeof n === 'string') this.nonce = n;
      const ctype = String(r.headers['content-type'] ?? '');
      const json = /json/.test(ctype) ? JSON.parse(r.body.toString() || 'null') : null;
      if (r.status >= 400) {
        const type = String(json?.type ?? '');
        if (type.endsWith(':badNonce') && attempt < 6) { this.log('ACME: bad nonce, retrying'); continue; }
        throw new AcmeError(r.status, type || 'http', json?.detail ?? `HTTP ${r.status} from ${url}`);
      }
      return { ...r, json };
    }
  }
  private async account() {
    if (this.kid) return;
    const r = await this.post((await this.directory()).newAccount, { termsOfServiceAgreed: true, ...(this.o.contact?.length ? { contact: this.o.contact } : {}) }, true);
    this.kid = String(r.headers.location);
  }
  /** Poll a resource until it leaves `pending`/`processing`, at the server's pace (Retry-After), for at most `ms`. */
  private async until(url: string, done: (j: any) => boolean, ms = 120_000) {
    const end = Date.now() + ms;
    for (;;) {
      const r = await this.post(url, null);
      if (done(r.json)) return r.json;
      if (r.json?.status === 'invalid') throw new AcmeError(400, 'invalid', describe(r.json));
      if (Date.now() > end) throw new AcmeError(408, 'timeout', `still ${r.json?.status} after ${ms / 1000} s: ${url}`);
      const ra = Number(r.headers['retry-after']);
      await wait(Math.min(10_000, Math.max(1000, (Number.isFinite(ra) ? ra : 2) * 1000)));
    }
  }

  /**
   * One certificate for `names` (DNS names, or IP addresses if the CA issues those): a single order, so several names
   * cost one certificate. Returns the chain and its key (PEM).
   */
  async issue(names: string | string[], solver: Solver, profile?: string): Promise<{ certPem: string; keyPem: string }> {
    const all = Array.isArray(names) ? names : [names];
    const name = all.join(', ');
    const dir = await this.directory();
    await this.account();
    const identifiers = all.map((n) => ({ type: net.isIP(n) ? 'ip' : 'dns', value: n }));
    this.log(`ACME: ordering a certificate for ${name}`);
    const order = await this.post(dir.newOrder, { identifiers, ...(profile ? { profile } : {}) });
    const orderUrl = String(order.headers.location);
    for (const authUrl of order.json.authorizations as string[]) {
      const auth = (await this.post(authUrl, null)).json;
      if (auth.status === 'valid') continue;
      const ch = (auth.challenges as any[]).find((c) => c.type === 'http-01');
      if (!ch) throw new AcmeError(400, 'unsupported', 'the CA offered no http-01 challenge');
      const keyAuth = `${ch.token}.${thumbprint(this.key)}`;
      solver.set(ch.token, keyAuth);
      try {
        await this.post(ch.url, {});
        await this.until(authUrl, (j) => j.status === 'valid');
      } finally { solver.remove(ch.token); }
    }
    await this.until(orderUrl, (j) => j.status === 'ready' || j.status === 'valid');
    const certKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const fin = await this.post(order.json.finalize, { csr: b64u(csr(all, certKey)) });
    const done = fin.json?.status === 'valid' ? fin.json : await this.until(orderUrl, (j) => j.status === 'valid');
    const cert = await this.post(done.certificate, null, false, 'application/pem-certificate-chain');
    this.log(`ACME: certificate issued for ${name}`);
    return { certPem: cert.body.toString(), keyPem: certKey.export({ type: 'pkcs8', format: 'pem' }) as string };
  }
}

/** The CA's own words about a failed authorization or order (shown verbatim in `ccc doctor`). */
function describe(j: any): string {
  const err = j?.error ?? (j?.challenges as any[] | undefined)?.find((c) => c.error)?.error;
  return err ? `${err.type ?? ''}: ${err.detail ?? ''}`.trim() : `status ${j?.status}`;
}
