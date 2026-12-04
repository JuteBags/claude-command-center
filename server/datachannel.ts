// The direct data channel's address and certificate, worked out and kept up by the box itself (#29, part 2b).
//
// Name: <public IPv4 with dashes>.sslip.io (sslip.io answers any such name with that address), or config's dataHost.
// The box may be behind NAT, so its public address comes from an echo service. A new address is only believed when
// two checks in a row agree: each new name costs a certificate from Let's Encrypt's shared sslip.io quota.
//
// Certificate: certs.ts (ACME, HTTP-01: the data listener answers the challenge, a proxy in front forwards port 80's
// /.well-known/acme-challenge/ to it). The proxy (nginx) gets its root-owned copy through a privileged hook.
//
// Pages are told about the channel only when it really works from outside the box's point of view: the proxy at
// 127.0.0.1:<dataPublicPort>, asked for our name, must present exactly our certificate, and it must be trusted. A
// staging certificate, a placeholder, or a copy the hook refused never reaches a phone.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { acmeIssuer, certPaths, currentCert, ensureCert, readState, type CertPaths, type EnsureResult } from './certs.ts';
import { LE_PRODUCTION, LE_STAGING, type Solver } from './acme.ts';
import type { Config } from './config.ts';

/** A public, routable IPv4 address (not private, CGNAT, loopback, link-local, multicast or reserved). */
export function isPublicIPv4(ip: string): boolean {
  if (net.isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF, documentation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if ((a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return false; // documentation
  return true;
}
export const sslipHost = (ip: string) => `${ip.replace(/\./g, '-')}.sslip.io`;

export function directoryUrl(v: string | null): string | null {
  if (!v) return null;
  if (v === 'production') return LE_PRODUCTION;
  if (v === 'staging') return LE_STAGING;
  return v;
}

/** One echo service's answer: the caller's address as text, over IPv4 only. */
function askIp(url: string, timeoutMs = 5000): Promise<string | null> {
  return new Promise((resolve) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { family: 4, timeout: timeoutMs, headers: { 'user-agent': 'ccc' } }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (s.length < 100) s += c; });
      res.on('end', () => resolve(res.statusCode === 200 ? s.trim() : null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

/** The box's public IPv4 from the echo services: every one that answers must agree. */
export async function publicIp(urls: string[]): Promise<{ ip: string | null; why?: string }> {
  const answers = (await Promise.all(urls.map((u) => askIp(u)))).filter((a): a is string => !!a);
  if (!answers.length) return { ip: null, why: 'no echo service answered' };
  const ips = [...new Set(answers)];
  if (ips.length > 1) return { ip: null, why: `echo services disagree (${ips.join(', ')})` };
  if (!isPublicIPv4(ips[0])) return { ip: null, why: `not a public IPv4 address: ${ips[0].slice(0, 40)}` };
  return { ip: ips[0] };
}

interface HostState { host: string | null; ip: string | null; at: number | null; candidate: { ip: string; seen: number } | null }
const hostFile = (p: CertPaths) => path.join(p.dir, 'host.json');
function readHost(p: CertPaths): HostState {
  try { return { host: null, ip: null, at: null, candidate: null, ...JSON.parse(fs.readFileSync(hostFile(p), 'utf8')) }; } catch { return { host: null, ip: null, at: null, candidate: null }; }
}
function writeHost(p: CertPaths, h: HostState) {
  fs.mkdirSync(p.dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${hostFile(p)}.tmp`, JSON.stringify(h, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(`${hostFile(p)}.tmp`, hostFile(p));
}

/**
 * The name to use now. A first address is taken at once; a different one only once two checks in a row saw it.
 * When the echo services fail, the last name stays (an outage is not a reason to turn the channel off).
 */
export function nextHost(prev: HostState, ip: string | null, now: number): HostState {
  if (!ip) return prev;
  if (!prev.ip) return { host: sslipHost(ip), ip, at: now, candidate: null };
  if (ip === prev.ip) return { ...prev, candidate: null };
  if (prev.candidate?.ip === ip && prev.candidate.seen >= 1) return { host: sslipHost(ip), ip, at: now, candidate: null };
  return { ...prev, candidate: { ip, seen: 1 } };
}

export interface Served { ok: boolean; why: string; fingerprint?: string }
/**
 * What the proxy presents for `host` at 127.0.0.1:port: ok when it is exactly the certificate on disk and a browser
 * would trust it for that name (with `extraCa`: also trusting that CA, for tests and staging runs).
 */
export function checkServed(port: number, host: string, diskCertPem: string | null, extraCa?: string): Promise<Served> {
  return new Promise((resolve) => {
    const ca = extraCa ? [...tls.rootCertificates, extraCa] : undefined;
    const s = tls.connect({ host: '127.0.0.1', port, servername: host, rejectUnauthorized: false, ca, timeout: 5000 });
    const done = (r: Served) => { s.destroy(); resolve(r); };
    s.on('timeout', () => done({ ok: false, why: `no TLS answer on 127.0.0.1:${port}` }));
    s.on('error', (e: any) => done({ ok: false, why: `nothing serves 127.0.0.1:${port} (${e?.code ?? e?.message})` }));
    s.on('secureConnect', () => {
      const peer = s.getPeerCertificate();
      const fp = peer?.fingerprint256;
      const disk = diskCertPem ? new crypto.X509Certificate(diskCertPem).fingerprint256 : null;
      if (!fp) return done({ ok: false, why: 'the proxy presented no certificate' });
      if (fp !== disk) return done({ ok: false, why: 'the proxy presents another certificate than CCC\'s (the hook has not installed it yet, or refused it)', fingerprint: fp });
      if (!s.authorized) return done({ ok: false, why: `the certificate is not trusted: ${s.authorizationError}`, fingerprint: fp });
      const idErr = tls.checkServerIdentity(host, peer);
      if (idErr) return done({ ok: false, why: `the certificate is not for ${host}`, fingerprint: fp });
      done({ ok: true, why: 'the proxy serves CCC\'s certificate', fingerprint: fp });
    });
  });
}

/** The root hook's last run failed (it leaves its unit failed). null: not installed, or no systemd. */
export function hookFailed(): boolean | null {
  try { execFileSync('systemctl', ['cat', 'ccc-data-tls.service'], { stdio: 'ignore', timeout: 3000 }); } catch { return null; }
  try { execFileSync('systemctl', ['is-failed', '--quiet', 'ccc-data-tls.service'], { stdio: 'ignore', timeout: 3000 }); return true; } catch { return false; }
}

export interface DataStatus {
  mode: 'off' | 'manual' | 'auto';
  host: string | null;
  ip: string | null;
  ipWhy?: string;
  url: string | null;
  cert: EnsureResult | null;
  served: Served | null;
  hookFailed: boolean | null;
  ready: boolean;
  checkedAt: number | null;
}

const HOUR = 3600_000;
/** The hook copies a new certificate within seconds; after this long unserved, it is a problem. */
const UNSERVED_MS = 10 * 60_000;
/**
 * Keeps the channel's name and certificate current, and says when pages may use it. Off unless config.json has
 * dataPort and either dataUrl (manual: as given, nothing checked) or acmeDirectory (auto).
 */
export class DataChannel {
  private cfg: Config;
  private p: CertPaths;
  private tokens = new Map<string, string>();
  private st: DataStatus;
  private timers: NodeJS.Timeout[] = [];
  private running = false;
  private log: (m: string) => void;
  private problem: (title: string, body: string) => void;
  private lastProblem = '';
  /** Since when a certificate is on disk but the proxy doesn't serve it (the hook or site missing, or not run yet). */
  private unservedSince: number | null = null;
  /** Extra CA to trust (tests: Pebble's) for the ACME server's TLS, and for the served-certificate check. */
  private acmeCa?: string; private trustCa?: string;

  constructor(cfg: Config, home: string, opts: { log?: (m: string) => void; problem?: (title: string, body: string) => void; acmeCa?: string; trustCa?: string } = {}) {
    this.cfg = cfg;
    this.p = certPaths(home);
    this.log = opts.log ?? ((m) => console.log(`[ccc] ${m}`));
    this.problem = opts.problem ?? (() => {});
    this.acmeCa = opts.acmeCa; this.trustCa = opts.trustCa;
    const mode = !cfg.dataPort ? 'off' : cfg.dataUrl ? 'manual' : directoryUrl(cfg.acmeDirectory) ? 'auto' : 'off';
    const h = readHost(this.p);
    this.st = { mode, host: cfg.dataHost ?? h.host, ip: h.ip, url: mode === 'manual' ? cfg.dataUrl : null, cert: null, served: null, hookFailed: null, ready: mode === 'manual', checkedAt: null };
    // A restart: what worked last time (the saved name and a valid certificate for it) is offered at once, and the
    // first round checks it in the background. Pages open during an update stay on the direct channel.
    if (mode === 'auto' && this.st.host) {
      const c = currentCert(this.p, this.st.host);
      if (c && c.notAfter > Date.now()) { this.st.url = this.urlFor(this.st.host); this.st.ready = true; }
    }
  }
  private urlFor(host: string) { return `wss://${host}${this.cfg.dataPublicPort === 443 ? '' : `:${this.cfg.dataPublicPort}`}/ws`; }

  /** Configured but not known yet either way (the first round after a start hasn't finished): pages should retry soon. */
  pending(): boolean { return this.st.mode === 'auto' && !this.st.ready && this.st.checkedAt === null; }

  get mode() { return this.st.mode; }
  /** The URL pages may open now, or null (pages use Funnel for everything). */
  url(): string | null { return this.st.ready ? this.st.url : null; }
  status(): DataStatus { return { ...this.st }; }

  /** Preview slot names on the certificate with the channel's own name (#30): p1.<host> … (none when previews are off). */
  slotNames(host: string): string[] { return Array.from({ length: Math.max(0, Math.min(20, this.cfg.previewSlots | 0)) }, (_, i) => `p${i + 1}.${host}`); }
  /** Can previews be served now: the channel works and its certificate covers every slot name? */
  previewHost(): { host: string | null; ready: boolean; why: string } {
    const host = this.st.mode === 'auto' ? this.st.host : null;
    if (!host) return { host: null, ready: false, why: 'previews need the direct data channel (box-install --data-channel)' };
    if (!this.st.ready) return { host, ready: false, why: 'the direct data channel is not working right now' };
    if (!currentCert(this.p, host, this.slotNames(host))) return { host, ready: false, why: `waiting for a certificate that covers the preview names${this.st.cert?.error ? `: ${this.st.cert.error}` : ''}` };
    return { host, ready: true, why: '' };
  }

  /** The data listener answers GET /.well-known/acme-challenge/<token> from this. */
  challenge(token: string): string | null { return this.tokens.get(token) ?? null; }
  private solver: Solver = { set: (t, k) => { this.tokens.set(t, k); }, remove: (t) => { this.tokens.delete(t); } };

  start() {
    if (this.st.mode !== 'auto') return;
    const every = (ms: number, f: () => void) => { const t = setInterval(f, ms); t.unref(); this.timers.push(t); };
    const first = setTimeout(() => void this.tick(), 2000); first.unref(); this.timers.push(first);
    every(HOUR, () => void this.tick());
    // Until it works (the hook copies the certificate a moment after it is written): look again every half minute.
    every(30_000, () => { if (!this.st.ready && this.st.cert && (this.st.cert.status === 'valid' || this.st.cert.status === 'issued')) void this.checkServing(); });
  }
  stop() { for (const t of this.timers) clearTimeout(t); this.timers = []; }

  /** One round: the name (public address), the certificate, then whether the proxy serves it. */
  async tick() {
    if (this.running || this.st.mode !== 'auto') return;
    this.running = true;
    try {
      if (this.cfg.dataHost) this.st.host = this.cfg.dataHost;
      else {
        const r = await publicIp(this.cfg.publicIpUrls);
        this.st.ipWhy = r.why;
        const prev = readHost(this.p);
        const next = nextHost(prev, r.ip, Date.now());
        if (JSON.stringify(next) !== JSON.stringify(prev)) writeHost(this.p, next);
        if (next.host !== prev.host && prev.host) this.log(`direct channel: the box's address changed (${prev.ip} → ${next.ip}): ${next.host}`);
        this.st.host = next.host; this.st.ip = next.ip;
      }
      const host = this.st.host;
      if (!host) { this.st.ready = false; this.st.url = null; this.st.checkedAt = Date.now(); this.raise('no address', `The direct channel has no address: ${this.st.ipWhy ?? 'unknown'}. Pages use Funnel.`); return; }
      const url = this.urlFor(host);
      // A new name has no certificate served yet: stop telling pages about the channel until it is checked again.
      if (url !== this.st.url) { if (this.st.ready) this.log(`direct channel not used until ${host} is served`); this.st.ready = false; this.unservedSince = null; }
      this.st.url = url;
      const dir = directoryUrl(this.cfg.acmeDirectory)!;
      this.st.cert = await ensureCert(this.p, host, dir, acmeIssuer(this.p, dir, this.solver, { ca: this.acmeCa, log: this.log }), Date.now(), this.slotNames(host));
      if (this.st.cert.status === 'issued') this.log(`direct channel: certificate issued for ${host}, valid until ${new Date(this.st.cert.notAfter!).toISOString()}`);
      if (this.st.cert.status === 'failed') this.log(`direct channel: no certificate for ${host}: ${this.st.cert.error} (next try ${new Date(this.st.cert.nextTry!).toISOString()})`);
      await this.checkServing();
    } catch (e: any) {
      this.log(`direct channel: ${e?.message ?? e}`);
      this.st.checkedAt ??= Date.now(); // not pending any more: pages stop waiting for it
    } finally { this.running = false; }
  }

  /** Is the proxy serving our certificate for our name? Only then do pages hear of the channel. */
  async checkServing() {
    const host = this.st.host;
    if (!host) return;
    let pem: string | null = null;
    try { pem = currentCert(this.p, host) ? fs.readFileSync(this.p.cert, 'utf8') : null; } catch { /* none */ }
    this.st.served = await checkServed(this.cfg.dataPublicPort, host, pem, this.trustCa);
    this.st.hookFailed = hookFailed();
    this.st.checkedAt = Date.now();
    const was = this.st.ready;
    this.st.ready = !!pem && this.st.served.ok;
    if (this.st.ready !== was) this.log(`direct channel ${this.st.ready ? `ready: ${this.st.url}` : `not used: ${this.st.served.why}`}`);
    const c = this.st.cert;
    const failing = (c?.status === 'failed' || c?.status === 'waiting') && !!c.error;
    const haveCert = !!pem;
    if (this.st.ready || !haveCert) this.unservedSince = null;
    else this.unservedSince ??= Date.now();
    let problem: [string, string] | null = null;
    if (this.st.ready) {
      // Still working on the current certificate, but renewing it fails: say so well before it runs out.
      if (failing) problem = ['renew', `Renewing the direct channel's certificate failed: ${c!.error}. It works until ${new Date(c!.notAfter ?? 0).toISOString().slice(0, 10)}; CCC keeps trying.`];
    } else if (this.st.hookFailed) problem = ['hook', 'Installing the direct channel\'s certificate into nginx failed (journalctl -t ccc-data-tls). Pages use Funnel.'];
    else if (!haveCert && (c?.status === 'failed' || c?.status === 'waiting')) problem = ['cert', `No certificate for the direct channel yet: ${c.error ?? 'waiting'}. Pages use Funnel.`];
    else if (this.unservedSince && Date.now() - this.unservedSince >= UNSERVED_MS) problem = ['unserved', `The direct channel has its certificate, but nginx isn't serving it: ${this.st.served?.why}. Is the nginx site and its hook installed (ccc doctor)? Pages use Funnel.`];
    if (problem) this.raise(...problem); else this.lastProblem = '';
  }

  /** A problem notification, once per distinct problem (not on every check). */
  private raise(key: string, body: string) {
    if (this.lastProblem === `${key}:${body}`) return;
    this.lastProblem = `${key}:${body}`;
    this.problem('Direct channel off', body);
  }

  /** For `ccc doctor`: what is on disk, without the daemon. */
  static onDisk(home: string) {
    const p = certPaths(home);
    return { paths: p, host: readHost(p), state: readState(p) };
  }
}
