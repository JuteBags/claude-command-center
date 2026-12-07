// Preview links (#30): open a dev site an agent runs on the box (localhost:<port>) on the phone.
//
// Each preview gets its own origin, a fixed slot name on the direct data channel: p<n>.<box>.sslip.io, covered by the
// channel's certificate and routed by its nginx site to the data listener, which proxies it here. Its own origin means
// the app works unmodified (absolute paths, cookies, service workers) and never shares an origin with CCC.
//
// Sign-in: the app (signed in) asks for a single-use 60 s ticket and opens https://<slot>/__ccc/enter?t=…, which
// sets a host-only cookie bound to that preview and to the app's session, then redirects to /. Every request and
// WebSocket is checked against it: the preview still open, the session still valid. Without it: a bare 401.
//
// Which ports: a listener inside an agent's process tree, or one the owner adds by hand. Never CCC's own ports, ports
// under 1024, or the box's services (config previewDenyPorts). The listener is looked up again at each connection:
// the address it is bound to now (127.0.0.1 or ::1), and still in that agent's tree when it was found there.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import type { Duplex } from 'node:stream';
import type { Config } from './config.ts';
import type { Store } from './db.ts';
import { HttpError } from './agents.ts';
import {
  AccessLog, Bucket, checkCookie, checkPassword, expiryText, gatePage, gonePage, hashPassword, newToken, pageHeaders,
  PASSWORD_ABOVE_DAYS, PASSWORD_MIN, SHARE_COOKIE, SHARE_DAYS, SHARE_PATH, signCookie, Tries,
  type HitBucket, type Share, type ShareAsk, type ShareDays, type ShareView,
} from './shares.ts';
import { peerIp } from './direct.ts';

export interface Preview {
  id: string;
  slot: number;
  port: number;
  name: string;
  agentId: string | null;
  /** Found in that agent's process tree (checked again at each connection); false: added by the owner. */
  tree: boolean;
  /** The recorded process (procs.ts) it was opened for: the preview follows it, awake agent or not. */
  procId?: string | null;
  /** Never idle-closes (still behind CCC's sign-in). */
  pinned?: boolean;
  by: string;
  createdAt: number;
  lastUsed: number;
}
export interface Listener { port: number; addr: string; pid: number | null }
export interface Suggestion { agentId: string; port: number; pid: number | null }

const COOKIE = '__Host-ccc_pv';
const GEN_COOKIE = '__Host-ccc_pvid';
const ENTER = '/__ccc/enter';
const TICKET_MS = 60_000;
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

// ---------- listening sockets (Linux /proc) ----------

/** Claude Code itself (its IDE/MCP helper ports sit in every agent's tree): never a dev site to suggest. */
export function isClaude(pid: number): boolean {
  try { return fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() === 'claude'; } catch { return false; }
}


function hexIp(h: string): string {
  if (h.length === 8) return [3, 2, 1, 0].map((i) => parseInt(h.slice(i * 2, i * 2 + 2), 16)).join('.');
  // IPv6: four 32-bit words, each little-endian.
  const bytes: number[] = [];
  for (let w = 0; w < 4; w++) for (let i = 3; i >= 0; i--) bytes.push(parseInt(h.slice(w * 8 + i * 2, w * 8 + i * 2 + 2), 16));
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  const v6 = groups.join(':');
  if (v6 === '0:0:0:0:0:0:0:0') return '::';
  if (v6 === '0:0:0:0:0:0:0:1') return '::1';
  if (v6.startsWith('0:0:0:0:0:ffff:')) return [12, 13, 14, 15].map((i) => bytes[i]).join('.');
  return v6;
}

/** TCP sockets in LISTEN state, with the owning pid when it is readable (our own processes). */
export function listeners(): Listener[] {
  if (process.platform !== 'linux') return [];
  const byInode = new Map<string, { port: number; addr: string }>();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let txt = '';
    try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of txt.split('\n').slice(1)) {
      const c = line.trim().split(/\s+/);
      if (c.length < 10 || c[3] !== '0A') continue;
      const [ipHex, portHex] = c[1].split(':');
      byInode.set(c[9], { port: parseInt(portHex, 16), addr: hexIp(ipHex) });
    }
  }
  const pidOf = new Map<string, number>();
  let pids: string[] = [];
  try { pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)); } catch { /* none */ }
  for (const pid of pids) {
    let fds: string[];
    try { fds = fs.readdirSync(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      let l = '';
      try { l = fs.readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
      const m = /^socket:\[(\d+)\]$/.exec(l);
      if (m && byInode.has(m[1]) && !pidOf.has(m[1])) pidOf.set(m[1], +pid);
    }
  }
  return [...byInode].map(([inode, s]) => ({ ...s, pid: pidOf.get(inode) ?? null }));
}

/** Where to connect for a listener: loopback in the family it is bound to. */
export function connectAddr(addr: string): string {
  if (addr === '0.0.0.0' || addr === '127.0.0.1') return '127.0.0.1';
  if (addr === '::' || addr === '::1') return '::1';
  return addr;
}

// ---------- registry ----------

export interface PreviewDeps {
  /** Running agents: id, name. */
  agents: () => { id: string; name: string; running: boolean }[];
  /** agentId → every pid in its process tree. */
  trees: () => Promise<Map<string, Set<number>>>;
  audit: (actor: string, action: string, target: string | null, detail: unknown) => void;
  /** Is this session still signed in (public sessions only)? */
  sessionAlive: (hash: string) => boolean;
  /** Scanning hooks (tests replace them). */
  listeners?: () => Listener[];
  /** The process registry: a preview follows its process, not its agent. */
  procs?: {
    byPort: (port: number) => { id: string; pid: number; agentId: string | null; status: string; ports: number[] } | undefined;
    get: (id: string) => { id: string; pid: number; agentId: string | null; status: string; ports: number[]; name?: string } | undefined;
    all: () => { id: string; pid: number; agentId: string | null; status: string; ports: number[] }[];
    sweep: () => Promise<void>;
  };
  /** The clock (tests move it). */
  now?: () => number;
}

interface ShareState { list: Share[]; asks: ShareAsk[]; gone: { h: string; why: 'expired' | 'revoked'; at: number }[]; hits: Record<string, HitBucket[]> }

export class Previews extends EventEmitter {
  private cfg: Config;
  private store: Store;
  private deps: PreviewDeps;
  private list: Preview[] = [];
  private tickets = new Map<string, { previewId: string; sessionHash: string | null; exp: number }>();
  private cookies = new Map<string, { previewId: string; sessionHash: string | null; exp: number }>();
  private missing = new Map<string, number>();
  private suggested: Suggestion[] = [];
  private timer: NodeJS.Timeout | null = null;
  /** The data channel's host (null: no channel, so no previews) and whether its certificate covers the slots. */
  private host: () => { host: string | null; ready: boolean; why: string };
  // Public share links (shares.ts): persisted, so a restart keeps links and visitors' cookies working.
  private shares: Share[];
  private asks: ShareAsk[];
  private gone: ShareState['gone'];
  private hits: AccessLog;
  private shareKey: Buffer;
  private bucket: Bucket;
  private tries: Tries;
  private shareTries: Tries;
  /** Open responses and sockets of share visitors, per preview: revoking ends them at once. */
  private live = new Map<string, Set<{ destroy: () => void }>>();

  constructor(cfg: Config, store: Store, deps: PreviewDeps, host: () => { host: string | null; ready: boolean; why: string }) {
    super();
    this.cfg = cfg; this.store = store; this.deps = deps; this.host = host;
    const saved = store.setting<{ list: Preview[] }>('previews', { list: [] }).list;
    this.list = Array.isArray(saved) ? saved : [];
    const st = store.setting<ShareState>('previewShares', { list: [], asks: [], gone: [], hits: {} });
    this.shares = (st.list ?? []).filter((x) => this.list.some((p) => p.id === x.previewId));
    this.asks = (st.asks ?? []).filter((x) => this.list.some((p) => p.id === x.previewId));
    this.gone = st.gone ?? [];
    this.hits = new AccessLog(st.hits ?? {}, () => this.now());
    let key = store.setting<string>('previewShareKey', '');
    if (!/^[0-9a-f]{64}$/.test(key)) { key = crypto.randomBytes(32).toString('hex'); store.setSetting('previewShareKey', key); }
    this.shareKey = Buffer.from(key, 'hex');
    this.bucket = new Bucket(300, 30, () => this.now());
    this.tries = new Tries(8, 15 * 60_000, () => this.now());
    this.shareTries = new Tries(60, 15 * 60_000, () => this.now());
  }

  private now() { return (this.deps.now ?? Date.now)(); }

  start() { const t = setInterval(() => void this.sweep(), 15_000); t.unref(); this.timer = t; void this.sweep(); }
  stop() { if (this.timer) clearInterval(this.timer); }

  slots(): number { return Math.max(0, Math.min(20, this.cfg.previewSlots | 0)); }
  slotHost(slot: number): string | null { const h = this.host().host; return h ? `p${slot}.${h}` : null; }
  /** Every slot name (for the certificate). */
  slotNames(host: string): string[] { return Array.from({ length: this.slots() }, (_, i) => `p${i + 1}.${host}`); }
  /** The slot a Host header names, or 0. */
  slotOf(hostHeader: string | undefined): number {
    const h = (hostHeader ?? '').toLowerCase().replace(/:\d+$/, ''), base = this.host().host;
    if (!base || !this.slots()) return 0;
    const m = /^p(\d+)\.(.+)$/.exec(h);
    if (!m || m[2] !== base.toLowerCase()) return 0;
    const n = +m[1];
    return n >= 1 && n <= this.slots() ? n : 0;
  }

  denied(port: number): string | null {
    const own = [this.cfg.port, this.cfg.publicPort, this.cfg.dataPort, this.cfg.dataPublicPort].filter((x): x is number => typeof x === 'number');
    if (!Number.isInteger(port) || port < 1 || port > 65535) return 'not a port';
    if (port < 1024) return 'ports under 1024 are never previewed';
    if (own.includes(port)) return "that is one of CCC's own ports";
    if ((this.cfg.previewDenyPorts ?? []).includes(port)) return "that port is one of the box's own services (previewDenyPorts)";
    return null;
  }

  view() {
    const h = this.host();
    const agents = new Map(this.deps.agents().map((a) => [a.id, a.name]));
    return {
      available: !!h.host && h.ready && this.slots() > 0,
      why: !this.slots() ? 'previews are off on this box (box-install --previews)' : h.ready ? null : h.why,
      slots: this.slots(),
      previews: this.list.map((p) => ({ ...p, agentName: p.agentId ? agents.get(p.agentId) ?? null : null, host: this.slotHost(p.slot), share: this.shareView(p.id) })),
      asks: this.asks.map((a) => ({ ...a, agentName: agents.get(a.by) ?? a.by, name: ((p) => (p ? this.label(p) : null))(this.list.find((p) => p.id === a.previewId)) })),
      suggested: this.suggested.map((s) => ({ ...s, agentName: agents.get(s.agentId) ?? null })),
    };
  }

  private save() { this.store.setSetting('previews', { list: this.list }); this.saveShares(); this.emit('changed'); }
  private saveShares() {
    const cut = this.now() - 30 * 86400_000;
    this.gone = this.gone.filter((g) => g.at > cut).slice(-500);
    this.store.setSetting('previewShares', { list: this.shares, asks: this.asks, gone: this.gone, hits: this.hits.data } satisfies ShareState);
    this.hits.dirty = false;
  }

  async create(o: { agent?: string | null; port: number; name?: string; pinned?: boolean }, by = 'owner'): Promise<Preview> {
    if (!this.slots()) throw new HttpError(409, 'previews are off on this box (box-install --previews)');
    const port = Number(o.port);
    const why = this.denied(port);
    if (why) throw new HttpError(403, `port ${o.port}: ${why}`);
    const agent = o.agent ? this.deps.agents().find((a) => a.id === o.agent || a.name === o.agent) : null;
    if (o.agent && !agent) throw new HttpError(404, `no agent "${o.agent}"`);
    const l = (this.deps.listeners ?? listeners)().filter((x) => x.port === port);
    if (!l.length) throw new HttpError(400, `nothing is listening on port ${port}`);
    const tree = agent ? ((await this.deps.trees()).get(agent.id) ?? new Set()) : new Set<number>();
    const inTree = l.some((x) => x.pid !== null && tree.has(x.pid));
    const same = this.list.find((p) => p.port === port);
    if (same) { if (o.pinned && !same.pinned) { same.pinned = true; this.save(); } return same; }
    // The process behind the port, when CCC recorded it (an agent's dev server): the preview follows it.
    let rec = this.deps.procs?.byPort(port);
    if (!rec && this.deps.procs) { await this.deps.procs.sweep(); rec = this.deps.procs.byPort(port); }
    const used = new Set(this.list.map((p) => p.slot));
    const slot = Array.from({ length: this.slots() }, (_, i) => i + 1).find((s) => !used.has(s));
    if (!slot) throw new HttpError(409, `all ${this.slots()} preview slots are in use: close one first`);
    const now = this.now();
    const p: Preview = {
      id: crypto.randomBytes(5).toString('hex'), slot, port, name: (o.name?.trim() || (agent ? `${agent.name}:${port}` : `port ${port}`)).slice(0, 60),
      agentId: agent?.id ?? null, tree: inTree, by, createdAt: now, lastUsed: now, procId: rec?.id ?? null, pinned: !!o.pinned,
    };
    this.list.push(p);
    this.suggested = this.suggested.filter((s) => s.port !== port);
    this.deps.audit(by, 'preview-open', p.agentId, { id: p.id, port, slot, tree: inTree });
    this.save();
    return p;
  }

  close(idOrName: string, why: string, actor = 'owner'): boolean {
    const p = this.list.find((x) => x.id === idOrName || x.name === idOrName || String(x.port) === idOrName);
    if (!p) return false;
    this.list = this.list.filter((x) => x !== p);
    for (const [k, v] of this.cookies) if (v.previewId === p.id) this.cookies.delete(k);
    this.missing.delete(p.id);
    if (this.shareOf(p.id)) this.dropShare(p.id, 'revoked', actor, `preview closed: ${why}`);
    const asked = this.asks.find((a) => a.previewId === p.id);
    if (asked) this.emit('ask-answered', { by: asked.by, name: this.label(p), text: `Your request to make ${this.label(p)} public was dropped: its preview closed (${why}).` });
    this.asks = this.asks.filter((a) => a.previewId !== p.id);
    this.hits.forget(p.id);
    this.deps.audit(actor, 'preview-close', p.agentId, { id: p.id, port: p.port, why });
    this.save();
    return true;
  }

  /** Pin: a pinned preview never idle-closes. */
  pin(idOrName: string, pinned: boolean, actor = 'owner'): Preview {
    const p = this.list.find((x) => x.id === idOrName || x.name === idOrName || String(x.port) === idOrName);
    if (!p) throw new HttpError(404, 'no such preview');
    p.pinned = pinned; this.deps.audit(actor, pinned ? 'preview-pin' : 'preview-unpin', p.agentId, { id: p.id, port: p.port });
    this.save();
    return p;
  }
  find(idOrName: string): Preview | undefined { return this.list.find((x) => x.id === idOrName || x.name === idOrName || String(x.port) === idOrName); }
  /** Close every preview of a process that was stopped (Kill). */
  closeForProc(procId: string, why: string, ports: number[] = []) { for (const p of this.list.filter((x) => x.procId === procId || (!x.procId && ports.includes(x.port)))) this.close(p.id, why, 'system'); }

  // ---------- public share links (proposal §6) ----------

  /** What the owner sees as the row's title: the process's name ("vite :5173") when it follows one. */
  private label(p: Preview): string { return (p.procId ? this.deps.procs?.get(p.procId)?.name : undefined) ?? p.name; }
  private shareOf(previewId: string): Share | undefined { return this.shares.find((x) => x.previewId === previewId); }
  private shareView(previewId: string): ShareView | null {
    const s = this.shareOf(previewId);
    return s ? { days: s.days, createdAt: s.createdAt, expiresAt: s.expiresAt, password: !!s.passHash, visits: this.hits.last24h(previewId) } : null;
  }
  private shareUrlOf(p: Preview, s: Share): string {
    const host = this.slotHost(p.slot);
    if (!host) throw new HttpError(409, this.view().why ?? 'previews are not available');
    const port = this.cfg.dataPublicPort === 443 ? '' : `:${this.cfg.dataPublicPort}`;
    return `https://${host}${port}${SHARE_PATH}${s.token}`;
  }

  /**
   * Make a preview public, or extend its link (counted from now). Only the owner, from the app: http.ts checks that.
   * Over 7 days needs a password; a link that has one keeps it unless a new one is given.
   */
  share(idOrName: string, o: { days: number; password?: string | null }, actor = 'owner'): { url: string; share: ShareView } {
    const p = this.find(idOrName);
    if (!p) throw new HttpError(404, 'no such preview');
    if (!this.slotHost(p.slot)) throw new HttpError(409, this.view().why ?? 'previews are not available');
    const why = this.denied(p.port);
    if (why) throw new HttpError(403, `port ${p.port} can't be made public: ${why}`);
    const days = Number(o.days) as ShareDays;
    if (!SHARE_DAYS.includes(days)) throw new HttpError(400, `days: one of ${SHARE_DAYS.join(', ')}`);
    const pw = typeof o.password === 'string' && o.password.length ? o.password : null;
    if (pw && (pw.length < PASSWORD_MIN || pw.length > 200)) throw new HttpError(400, `the password needs at least ${PASSWORD_MIN} characters`);
    const old = this.shareOf(p.id);
    const passHash = pw ? hashPassword(pw) : old?.passHash ?? null;
    if (days > PASSWORD_ABOVE_DAYS && !passHash) throw new HttpError(400, `a ${days}-day link needs a password`);
    const now = this.now();
    const s: Share = old ?? { id: crypto.randomBytes(6).toString('hex'), previewId: p.id, token: '', tokenHash: '', days, createdAt: now, expiresAt: now, passHash: null, by: actor };
    if (!old) { s.token = newToken(); s.tokenHash = sha(s.token); this.shares.push(s); }
    s.days = days; s.expiresAt = now + days * 86400_000; s.passHash = passHash;
    const asked = this.asks.find((a) => a.previewId === p.id);
    this.asks = this.asks.filter((a) => a.previewId !== p.id);
    if (asked) this.emit('ask-answered', { by: asked.by, name: this.label(p), text: `The owner made ${this.label(p)} public for ${days} day${days === 1 ? '' : 's'}${passHash ? ' (with a password)' : ''}. The owner has the link.` });
    this.deps.audit(actor, old ? 'preview-share-extend' : 'preview-share', p.agentId, { id: p.id, port: p.port, days, password: !!passHash, expiresAt: s.expiresAt });
    this.save();
    return { url: this.shareUrlOf(p, s), share: this.shareView(p.id)! };
  }

  /** Untick: the link and every visitor's cookie stop working now, and open connections are ended. */
  unshare(idOrName: string, actor = 'owner'): boolean {
    const p = this.find(idOrName);
    if (!p || !this.shareOf(p.id)) return false;
    this.dropShare(p.id, 'revoked', actor, 'turned off');
    this.save();
    return true;
  }

  private dropShare(previewId: string, why: 'expired' | 'revoked', actor: string, detail: string) {
    const s = this.shareOf(previewId);
    if (!s) return;
    this.shares = this.shares.filter((x) => x !== s);
    this.gone.push({ h: s.tokenHash, why, at: this.now() });
    for (const c of this.live.get(previewId) ?? []) c.destroy();
    this.live.delete(previewId);
    const p = this.list.find((x) => x.id === previewId);
    // Visitors don't count as use: start the owner's idle clock now, so the preview isn't closed the moment it's private.
    if (p) p.lastUsed = this.now();
    this.deps.audit(actor, why === 'expired' ? 'preview-share-expired' : 'preview-share-revoke', p?.agentId ?? null, { id: previewId, port: p?.port, detail });
    this.emit('share-ended', { previewId, why });
    if (why === 'expired') this.save();
  }

  /** The link, for Copy link (owner only: http.ts checks that). */
  shareUrl(idOrName: string): string {
    const p = this.find(idOrName), s = p && this.shareOf(p.id);
    if (!p || !s) throw new HttpError(404, 'this preview is not public');
    return this.shareUrlOf(p, s);
  }

  /** An agent asks for its preview to be made public: a card for the owner. It can't share it itself. */
  ask(idOrName: string, o: { days?: number; why?: string }, by: string): ShareAsk {
    const p = this.find(idOrName);
    if (!p) throw new HttpError(404, 'no such preview');
    const why = this.denied(p.port);
    if (why) throw new HttpError(403, `port ${p.port} can't be made public: ${why}`);
    const days = (SHARE_DAYS.includes(Number(o.days) as ShareDays) ? Number(o.days) : 1) as ShareDays;
    const a: ShareAsk = { previewId: p.id, by, days, why: String(o.why ?? '').trim().slice(0, 300), at: this.now() };
    this.asks = [...this.asks.filter((x) => x.previewId !== p.id), a];
    this.deps.audit(by, 'preview-share-ask', p.agentId, { id: p.id, port: p.port, days });
    this.save();
    this.emit('ask', { ...a, name: this.label(p) });
    return a;
  }
  dismissAsk(idOrName: string, actor = 'owner'): ShareAsk | null {
    const p = this.find(idOrName);
    const a = p ? this.asks.find((x) => x.previewId === p.id) : undefined;
    if (!p || !a) return null;
    this.asks = this.asks.filter((x) => x !== a);
    this.deps.audit(actor, 'preview-share-ask-dismiss', p.agentId, { id: p.id, port: p.port });
    this.save();
    return a;
  }

  /** A single-use link that signs this browser into one preview. */
  enterUrl(id: string, sessionHash: string | null): string {
    const p = this.list.find((x) => x.id === id || x.name === id || String(x.port) === id);
    if (!p) throw new HttpError(404, 'no such preview');
    const host = this.slotHost(p.slot);
    if (!host || !this.view().available) throw new HttpError(409, this.view().why ?? 'previews are not available');
    const now = this.now();
    for (const [k, v] of this.tickets) if (v.exp < now) this.tickets.delete(k);
    const t = crypto.randomBytes(24).toString('base64url');
    this.tickets.set(sha(t), { previewId: p.id, sessionHash, exp: now + TICKET_MS });
    const port = this.cfg.dataPublicPort === 443 ? '' : `:${this.cfg.dataPublicPort}`;
    return `https://${host}${port}${ENTER}?t=${t}`;
  }

  /** Close previews whose agent stopped, whose listener is gone (twice in a row), or idle too long; suggest new ports. */
  async sweep() {
    if (!this.slots()) return;
    const ls = (this.deps.listeners ?? listeners)();
    const agents = this.deps.agents();
    const running = new Set(agents.filter((a) => a.running).map((a) => a.id));
    const idleMs = Math.max(1, this.cfg.previewIdleHours) * 3600_000, now = this.now();
    for (const p of [...this.list]) {
      // No "its agent closed": a preview follows its process (procs.ts), which outlives the agent's sleep.
      if (!p.procId && this.deps.procs) { const r = this.deps.procs.byPort(p.port); if (r) { p.procId = r.id; this.store.setSetting('previews', { list: this.list }); } }
      const rec = p.procId ? this.deps.procs?.get(p.procId) : undefined;
      if (rec && rec.status !== 'running') { this.close(p.id, rec.status === 'killed' ? 'its process was stopped' : 'its process exited', 'system'); continue; }
      const sh = this.shareOf(p.id);
      if (sh && sh.expiresAt <= this.now()) this.dropShare(p.id, 'expired', 'system', 'expired');
      // A public link doesn't idle-close before it expires.
      if (!p.pinned && !this.shareOf(p.id) && now - p.lastUsed > idleMs) { this.close(p.id, 'idle', 'system'); continue; }
      if (!ls.some((l) => l.port === p.port)) {
        const n = (this.missing.get(p.id) ?? 0) + 1;
        this.missing.set(p.id, n);
        if (n >= 2) this.close(p.id, 'nothing listens on its port any more', 'system');
      } else this.missing.delete(p.id);
    }
    let trees: Map<string, Set<number>>;
    try { trees = await this.deps.trees(); } catch { trees = new Map(); }
    const sug: Suggestion[] = [];
    const taken = new Set(this.list.map((p) => p.port));
    // Recorded processes first: they stay suggested while their agent sleeps.
    for (const r of this.deps.procs?.all() ?? []) {
      if (r.status !== 'running' || !r.agentId) continue;
      for (const port of r.ports) if (!taken.has(port) && !this.denied(port) && !sug.some((s) => s.port === port) && ls.some((l) => l.port === port)) sug.push({ agentId: r.agentId, port, pid: r.pid });
    }
    for (const l of ls) {
      if (l.pid === null || taken.has(l.port) || this.denied(l.port) || sug.some((s) => s.port === l.port) || isClaude(l.pid)) continue;
      for (const [agentId, pids] of trees) if (running.has(agentId) && pids.has(l.pid)) sug.push({ agentId, port: l.port, pid: l.pid });
    }
    if (JSON.stringify(sug) !== JSON.stringify(this.suggested)) { this.suggested = sug; this.emit('changed'); }
    if (this.hits.dirty) this.saveShares();
  }

  /** Where to connect for this preview right now, or why not. */
  private async target(p: Preview): Promise<{ addr: string } | { error: string }> {
    const why = this.denied(p.port);
    if (why) return { error: why };
    const ls = (this.deps.listeners ?? listeners)().filter((l) => l.port === p.port);
    if (!ls.length) return { error: `nothing is listening on port ${p.port} right now` };
    let pick = ls;
    const rec = p.procId ? this.deps.procs?.get(p.procId) : undefined;
    if (rec) {
      // Only the very process it was opened for (a port re-bound by anything else is refused), asleep agent or not.
      pick = ls.filter((l) => l.pid === rec.pid);
      if (rec.status !== 'running' || !pick.length) return { error: `port ${p.port} is no longer served by the process it was opened for` };
    } else if (p.tree && p.agentId) {
      const pids = (await this.deps.trees()).get(p.agentId) ?? new Set<number>();
      pick = ls.filter((l) => l.pid !== null && pids.has(l.pid));
      if (!pick.length) return { error: `port ${p.port} is no longer served by this agent's processes` };
    }
    const v4 = pick.find((l) => l.addr === '127.0.0.1' || l.addr === '0.0.0.0');
    return { addr: connectAddr((v4 ?? pick[0]).addr) };
  }

  // ---------- serving a slot ----------

  private grantFor(req: http.IncomingMessage, slot: number): Preview | null {
    const c = cookieOf(req, COOKIE);
    if (!c) return null;
    const g = this.cookies.get(sha(c));
    if (!g || g.exp < this.now()) return null;
    const p = this.list.find((x) => x.id === g.previewId);
    if (!p || p.slot !== slot) return null;
    if (g.sessionHash && !this.deps.sessionAlive(g.sessionHash)) { this.cookies.delete(sha(c)); return null; }
    return p;
  }

  /** A share visitor's cookie: the share still on, not expired, for this slot (and password, if it has one). */
  private shareGrantFor(req: http.IncomingMessage, slot: number): Preview | null {
    const v = cookieOf(req, SHARE_COOKIE);
    if (!v) return null;
    const s = this.shares.find((x) => x.id === v.split('.')[0]);
    const p = s && this.list.find((x) => x.id === s.previewId && x.slot === slot);
    if (!p || !checkCookie(this.shareKey, v, s, slot, this.now())) return null;
    return p;
  }
  /** Who may use this slot: the owner (app ticket), or a share visitor (rate-limited, logged). */
  private access(req: http.IncomingMessage, slot: number): { p: Preview; visitor: boolean } | { limited: true } | null {
    const p = this.grantFor(req, slot);
    if (p) return { p, visitor: false };
    const q = this.shareGrantFor(req, slot);
    if (!q) return null;
    const ip = peerIp(req);
    if (!this.bucket.take(ip)) return { limited: true };
    this.hits.hit(q.id, ip);
    return { p: q, visitor: true };
  }
  private track(previewId: string, c: { destroy: () => void }, done: { once: (e: 'close', f: () => void) => unknown }) {
    const set = this.live.get(previewId) ?? new Set();
    set.add(c); this.live.set(previewId, set);
    done.once('close', () => { set.delete(c); if (!set.size && this.live.get(previewId) === set) this.live.delete(previewId); });
  }

  /** An HTTP request for a slot host. */
  async http(req: http.IncomingMessage, res: http.ServerResponse, slot: number) {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === ENTER) return this.enter(req, res, url, slot);
    if (url.pathname.startsWith(SHARE_PATH)) return this.openShare(req, res, url, slot);
    const a = this.access(req, slot);
    if (a && 'limited' in a) { res.writeHead(429, { 'content-type': 'text/plain', 'cache-control': 'no-store', 'retry-after': '1' }); return res.end('Too many requests. Slow down.'); }
    if (!a) { res.writeHead(401, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('Open this preview from CCC.'); }
    const p = a.p;
    if (a.visitor) this.track(p.id, res, res);
    else p.lastUsed = this.now();
    const t = await this.target(p);
    if ('error' in t) { res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); return res.end(`Preview "${p.name}": ${t.error}.`); }
    const headers = forwardHeaders(req, p.port, false);
    const up = http.request({ host: t.addr, port: p.port, method: req.method, path: req.url, headers }, (r) => {
      const out: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(r.headers)) {
        if (v === undefined || HOP.has(k)) continue;
        if (k === 'set-cookie') {
          // COOKIE is a prefix of GEN_COOKIE and SHARE_COOKIE: none of CCC's cookies can be set by the dev site.
          const kept = (v as string[]).filter((c) => !c.trimStart().startsWith(COOKIE));
          if (kept.length) out[k] = kept;
        } else if (k === 'location') out[k] = localRedirect(String(v), p.port);
        else out[k] = v as string | string[];
      }
      res.writeHead(r.statusCode ?? 502, r.statusMessage, out);
      r.pipe(res);
    });
    up.on('error', (e) => {
      if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }); res.end(`Preview "${p.name}": port ${p.port} did not answer (${(e as any).code ?? e.message}).`); }
      else res.destroy();
    });
    req.pipe(up);
  }

  /** A WebSocket (or other upgrade) for a slot host: piped raw after the same checks. */
  async upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, slot: number) {
    const a = this.access(req, slot);
    if (a && 'limited' in a) { socket.end('HTTP/1.1 429 Too Many Requests\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'); return; }
    if (!a) { socket.end('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'); return; }
    const p = a.p;
    if (a.visitor) this.track(p.id, socket, socket);
    else p.lastUsed = this.now();
    const t = await this.target(p);
    if ('error' in t) { socket.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'); return; }
    const up = net.connect({ host: t.addr, port: p.port });
    up.on('connect', () => {
      const h = forwardHeaders(req, p.port, true);
      let head1 = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(h)) for (const x of Array.isArray(v) ? v : [v]) head1 += `${k}: ${x}\r\n`;
      up.write(head1 + '\r\n');
      if (head.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    const end = () => { up.destroy(); socket.destroy(); };
    up.on('error', end); socket.on('error', end); up.on('close', end); socket.on('close', end);
  }

  /**
   * /__ccc/share/<token>: a public link. No password: set the share cookie and go to the app. With one (30-day links):
   * the gate page (GET), then the password (POST), a few tries per IP and share, then a wait.
   */
  private async openShare(req: http.IncomingMessage, res: http.ServerResponse, url: URL, slot: number) {
    const token = url.pathname.slice(SHARE_PATH.length);
    const h = sha(token);
    const s = token ? this.shares.find((x) => x.tokenHash === h) : undefined;
    const p = s && this.list.find((x) => x.id === s.previewId && x.slot === slot);
    const ip = peerIp(req);
    if (!this.bucket.take(ip)) { res.writeHead(429, { 'content-type': 'text/plain', 'retry-after': '1' }); return res.end('Too many requests.'); }
    if (!s || !p || s.expiresAt <= this.now()) {
      // Expired (not yet swept, or swept and remembered) says so; anything else: "no longer shared".
      const expired = (s && p) ? true : !s && this.gone.find((x) => x.h === h)?.why === 'expired';
      res.writeHead(expired ? 410 : 404, pageHeaders());
      return res.end(gonePage(expired ? 'expired' : 'revoked'));
    }
    const pass = () => {
      const exp = s.expiresAt;
      const maxAge = Math.max(1, Math.floor((exp - this.now()) / 1000));
      const headers: Record<string, string | string[]> = {
        location: '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
        'set-cookie': [
          `${SHARE_COOKIE}=${signCookie(this.shareKey, s, slot, exp)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
          `${GEN_COOKIE}=${p.id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=31536000`,
        ],
      };
      if (cookieOf(req, GEN_COOKIE) !== p.id) headers['clear-site-data'] = '"cache", "storage"';
      this.hits.hit(p.id, ip);
      this.deps.audit('visitor', 'preview-share-open', p.agentId, { id: p.id, port: p.port, ip });
      res.writeHead(303, headers);
      res.end();
    };
    if (!s.passHash || checkCookie(this.shareKey, cookieOf(req, SHARE_COOKIE), s, slot, this.now())) return pass();
    const key = `${s.id}|${ip}`;
    const nonce = crypto.randomBytes(12).toString('base64');
    const gate = (status: number, o: { error?: string; blocked?: boolean } = {}) => {
      res.writeHead(status, pageHeaders(nonce));
      res.end(gatePage({ name: p.name, action: url.pathname, until: expiryText(s.expiresAt), nonce, ...o }));
    };
    // Per visitor IP (8 in 15 min), and per link from everyone together (60 in 15 min).
    if (this.tries.blocked(key) || this.shareTries.blocked(s.id)) return gate(429, { blocked: true });
    if (req.method !== 'POST') return gate(200);
    const body = await readSmall(req, 2048).catch(() => '');
    const pw = new URLSearchParams(body).get('password') ?? '';
    if (pw && checkPassword(pw, s.passHash)) { this.tries.ok(key); return pass(); }
    this.tries.fail(key); this.shareTries.fail(s.id);
    this.deps.audit('visitor', 'preview-share-password-failed', p.agentId, { id: p.id, ip });
    return this.tries.blocked(key) || this.shareTries.blocked(s.id) ? gate(429, { blocked: true }) : gate(401, { error: "That password didn't work." });
  }

  /** /__ccc/enter?t=…: trade a ticket for this slot's cookie, then go to the app. */
  private enter(req: http.IncomingMessage, res: http.ServerResponse, url: URL, slot: number) {
    const t = url.searchParams.get('t') ?? '';
    const k = sha(t), g = this.tickets.get(k);
    this.tickets.delete(k);
    const p = g && g.exp >= this.now() ? this.list.find((x) => x.id === g.previewId) : undefined;
    if (!g || !p || p.slot !== slot) { res.writeHead(401, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('This link was used or has expired. Open the preview again from CCC.'); }
    const c = crypto.randomBytes(24).toString('base64url');
    const maxAge = Math.round(this.cfg.previewIdleHours * 3600);
    this.cookies.set(sha(c), { previewId: p.id, sessionHash: g.sessionHash, exp: this.now() + maxAge * 1000 });
    p.lastUsed = this.now();
    this.deps.audit(g.sessionHash ? 'public' : 'owner', 'preview-enter', p.agentId, { id: p.id, port: p.port, slot });
    const headers: Record<string, string | string[]> = {
      location: '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      'set-cookie': [
        `${COOKIE}=${c}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
        `${GEN_COOKIE}=${p.id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=31536000`,
      ],
    };
    // The slot showed another app before (or we can't tell): start this one with clean storage and no service worker.
    if (cookieOf(req, GEN_COOKIE) !== p.id) headers['clear-site-data'] = '"cache", "storage"';
    res.writeHead(302, headers);
    res.end();
  }
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function readSmall(req: http.IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let n = 0; const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { reject(new Error('too big')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

function cookieOf(req: http.IncomingMessage, name: string): string | undefined {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** Request headers for the dev server: it sees itself asked as localhost:<port>; CCC's cookies are never passed on.
 *  Incoming X-Forwarded-* and X-Real-IP are dropped (a visitor could forge them); X-Real-IP and X-Forwarded-For are then
 *  set to the one address CCC trusts (peerIp: what nginx put there on loopback), so the app can log who visited. */
export function forwardHeaders(req: http.IncomingMessage, port: number, upgrade: boolean): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (!upgrade && HOP.has(k)) continue;
    if (k === 'host' || k === 'origin' || k === 'referer' || k.startsWith('x-forwarded-') || k === 'x-real-ip') continue;
    if (k === 'cookie') {
      const kept = String(v).split(';').map((s) => s.trim()).filter((s) => s && !s.startsWith(`${COOKIE}=`) && !s.startsWith(`${GEN_COOKIE}=`) && !s.startsWith(`${SHARE_COOKIE}=`));
      if (kept.length) out.cookie = kept.join('; ');
      continue;
    }
    out[k] = v;
  }
  out.host = `localhost:${port}`;
  if (req.headers.origin) out.origin = `http://localhost:${port}`;
  if (req.headers.referer) {
    try { const r = new URL(String(req.headers.referer)); out.referer = `http://localhost:${port}${r.pathname}${r.search}`; } catch { /* drop it */ }
  }
  out['x-forwarded-proto'] = 'https';
  const ip = req.socket ? peerIp(req).replace(/^::ffff:(?=\d+\.)/, '') : '';
  if (ip) { out['x-real-ip'] = ip; out['x-forwarded-for'] = ip; }
  return out;
}

/** A redirect to the dev server's own address becomes a path on the preview origin. */
export function localRedirect(loc: string, port: number): string {
  const m = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/i.exec(loc);
  if (m && (!m[2] || m[2] === `:${port}`)) return m[3] || '/';
  return loc;
}
