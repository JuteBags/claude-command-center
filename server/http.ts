// HTTP + WebSocket API. Binds to loopback by default; every API call needs the owner token (cookie or Bearer),
// the Host header must be one we know (blocks DNS rebinding), and WebSocket/POST origins must match.
import os from 'node:os';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { ClaudeLogin, account, claudeSettings, claudeVersion, outputStyles, setClaudeSetting } from './claude.ts';
import { countTokens, planLimits, projectDir, tally } from './usage.ts';
import { fetchUsage } from './limits.ts';
import { WebSocketServer, type WebSocket } from 'ws';
import { DataChannel } from './datachannel.ts';
import { Links, LinkError, linkFile } from './link.ts';
import { Tickets, Throttle, peerIp, replay, refuse, grantHeaders, DIRECT_PROTO, type Grant, type RpcFrame } from './direct.ts';
import { Spools, parseUpFrame, postFile, type SpoolMeta } from './transfer.ts';
import { Blobs, SHA256 } from './blobs.ts';
import type { Config, Secrets } from './config.ts';
import { AWAY_CHOICES, PERMISSION_MODES, cleanHostLabel, saveConfigKey } from './config.ts';
import type { Store } from './db.ts';
import type { Pusher } from './push.ts';
import { AgentManager, HttpError, MAX_VOICE_SECONDS, type VoiceTake } from './agents.ts';
import type { ChatDelta } from './transcript.ts';
import { hostInfo, type HostInfo } from './host.ts';
import * as files from './files.ts';
import { agentCommands } from './commands.ts';
import { parseWav } from './voice.ts';
import * as update from './update.ts';
import * as monitor from './monitor.ts';
import { artifactRoutes } from './artifacts.ts';
import { localArtifacts } from './localart.ts';
import { findTranscript, peerEnvelope } from './transcript.ts';
import type { Duplex } from 'node:stream';
import { passkeyHandler } from './passkeys.ts';
import { Previews } from './previews.ts';
import { Procs } from './procs.ts';
import { readAuth, writeAuth, matchTotp, useRecoveryCode, Guard, SESSION_COOKIE, sessionHash, newSessionId } from './auth.ts';
import { claudeConfigDir, CCC_HOME } from './config.ts';

/** Every upload's bytes, once (see blobs.ts). */
const blobs = new Blobs();
/** Messages sent by key, lately (the database keeps them too): see the send route. */
const sentKeys = new Map<string, number>();
setInterval(() => { const old = Date.now() - 3600_000; for (const [k, t] of sentKeys) if (t < old) sentKeys.delete(k); }, 600_000).unref();
/** An idempotency key from the page: its own attachment or message id. */
/** Which listener a request came in on (the public one needs its session to own a spool). */
const onPublic = new WeakMap<http.IncomingMessage, boolean>();
/** One HTTP piece of a resumed upload, at most. */
const SPOOL_CHUNK_MAX = 8 * 1024 * 1024;
const cleanKey = (k: unknown): string | null => (typeof k === 'string' && /^[\w.-]{6,100}$/.test(k) ? k : null);

export interface RuleSet { allow: string[]; ask: string[]; deny: string[] }

/** Only the permission rule lists from a Claude settings file. Never the rest: it can hold env secrets. */
function rulesFrom(file: string): RuleSet | null {
  try {
    const p = JSON.parse(fs.readFileSync(file, 'utf8'))?.permissions ?? {};
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((r): r is string => typeof r === 'string').slice(0, 500) : []);
    return { allow: list(p.allow), ask: list(p.ask), deny: list(p.deny) };
  } catch { return null; }
}

/** Test-only switches for the web app (a forced render error for #22). Never on unless the server is started with it. */
const TEST_HOOKS = process.env.CCC_TEST_HOOKS === '1';
let clientErrs: number[] = [];
const WEB_DIST = path.resolve(import.meta.dirname, '..', 'web', 'dist');
/** The web build on disk (dist/build.json, written by the build): sent in every hello so an open page can tell it is
 *  out of date after `ccc update` and offer a reload. Re-read when the file changes. */
let buildSeen: { mtime: number; id: string | null } = { mtime: -1, id: null };
export function webBuild(dist = WEB_DIST): string | null {
  try {
    const f = path.join(dist, 'build.json');
    const m = fs.statSync(f).mtimeMs;
    if (m !== buildSeen.mtime) buildSeen = { mtime: m, id: String(JSON.parse(fs.readFileSync(f, 'utf8')).build ?? '') || null };
    return buildSeen.id;
  } catch { return null; }
}
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

function eq(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function cookie(req: http.IncomingMessage, name: string): string | undefined {
  const c = req.headers.cookie ?? '';
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(c);
  return m ? decodeURIComponent(m[1]) : undefined;
}

/**
 * JSON replies, gzipped when the browser accepts it and they are worth it. Over a phone link (Tailscale Funnel moves
 * ~80 KB/s) a chat's history is the slow part: compressed it is several times smaller.
 */
function json(res: http.ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  const gzip = text.length > 1400 && /\bgzip\b/.test(String(res.req?.headers['accept-encoding'] ?? ''));
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'accept-encoding', ...(gzip ? { 'content-encoding': 'gzip' } : {}) });
  res.end(gzip ? zlib.gzipSync(text, { level: 6 }) : text);
}

async function readRaw(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, 'body too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readBody(req: http.IncomingMessage, limit = 1_000_000): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, 'body too large');
    chunks.push(c as Buffer);
  }
  const s = Buffer.concat(chunks).toString('utf8');
  if (!s) return {};
  try { return JSON.parse(s); } catch { throw new HttpError(400, 'invalid JSON'); }
}

export function startServer(cfg: Config, secrets: Secrets, store: Store, mgr: AgentManager, pusher: Pusher, opts: { dataChannel?: DataChannel } = {}) {
  /** A complete spool, stored as an upload (as the upload route would: once, with its key and audit line). */
  const storeUpload = async (agent: { id: string; cwd: string }, meta: SpoolMeta, body: NodeJS.ReadableStream): Promise<{ status: number; body: string }> => {
    try {
      const prev = meta.key ? keptUpload(meta.key, agent.id) : null;
      if (prev) return { status: 200, body: JSON.stringify(prev) };
      let out = await files.saveUpload(agent.cwd, meta.name, meta.ctype, body, blobs);
      if (meta.key && !store.claimUploadKey(meta.key, agent.id, out)) { fs.rmSync(out.path, { force: true }); out = keptUpload(meta.key, agent.id) ?? out; }
      store.audit('owner', 'upload', agent.id, { path: out.rel, bytes: out.bytes, kind: out.kind, sha256: out.sha256, resumed: true });
      return { status: 200, body: JSON.stringify(out) };
    } catch (e: any) { return { status: e?.status ?? 500, body: JSON.stringify({ error: String(e?.message ?? e) }) }; }
  };
  /**
   * An attachment already done under this key (for this agent), as the page was told. If its file has since gone
   * (the agent moved or trashed it) it gets a new name from its blob, never a dead path; with no blob either, the
   * key is forgotten and the page uploads it again.
   */
  const keptUpload = (key: string, agentId: string): files.Upload | null => {
    let prev: files.Upload | null = null;
    try { prev = store.uploadByKey(key, agentId) as files.Upload | null; } catch { return null; }
    if (!prev) return null;
    if (fs.existsSync(prev.path)) return prev;
    const agent = mgr.views().find((v) => v.id === agentId);
    const again = agent && prev.sha256 ? files.linkUpload(agent.cwd, path.basename(prev.path).replace(/^\d{8}T\d{6}-/, '').replace(/-[0-9a-f]{4}(?=\.|$)/, ''), '', blobs, prev.sha256, prev.bytes) : null;
    try { store.forgetUploadKey(key); if (again) store.claimUploadKey(key, agentId, again); } catch { /* db busy: the next try sorts it */ }
    return again;
  };
  // The direct data channel (#29): its address and certificate, and whether pages may use it right now.
  const dataChannel = opts.dataChannel ?? new DataChannel(cfg, CCC_HOME, { problem: (title, body) => void mgr.notifyBox({ title, body, tag: 'ccc-direct', url: '/#/settings' }) });
  // Two listeners. PRIVATE (cfg.port, loopback): owner token, CLI, Claude's hooks, SSH-tunnel access.
  // PUBLIC (cfg.publicPort, the Tailscale Funnel target): passkey or authenticator-code sessions; no hooks, no token.
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', ...cfg.allowedHosts.map((h) => h.toLowerCase())]);
  const publicHosts = new Set(cfg.publicHosts.map((h) => h.toLowerCase()));
  const hostOf = (req: http.IncomingMessage) => (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
  const hostOk = (req: http.IncomingMessage, pub: boolean) => (pub ? publicHosts : allowedHosts).has(hostOf(req));
  const sessionIdle = cfg.sessionIdleHours * 3600_000;
  // The process registry: dev servers agents start, recorded so they (and their previews) outlive the agent's sleep.
  const treesAndPanes = async () => {
    const u = await monitor.agentUsage(await monitor.processes());
    return { trees: new Map(u.map((x) => [x.agentId, new Set(x.procs.map((p) => p.pid))])), panes: new Set(u.map((x) => x.panePid)) };
  };
  const procs = new Procs(store, {
    agents: () => mgr.views().map((v) => ({ id: v.id, name: v.name, running: v.running })),
    trees: treesAndPanes,
    ownPorts: () => [cfg.port, cfg.publicPort, cfg.dataPort, cfg.dataPublicPort].filter((x): x is number => typeof x === 'number'),
    audit: (actor, action, target, detail) => store.audit(actor, action, target, detail),
  });
  // Preview links (#30): dev sites agents run, each on its own origin on the direct data channel.
  const previews = new Previews(cfg, store, {
    procs,
    agents: () => mgr.views().map((v) => ({ id: v.id, name: v.name, running: v.running })),
    trees: async () => new Map((await monitor.agentUsage(await monitor.processes())).map((u) => [u.agentId, new Set(u.procs.map((x) => x.pid))])),
    audit: (actor, action, target, detail) => store.audit(actor, action, target, detail),
    sessionAlive: (h) => !!store.checkSession(h, sessionIdle),
  }, () => dataChannel.previewHost());
  // CCC Link: the owner's other computers, each on one outgoing socket of its own (see link.ts).
  const links = new Links(store, {
    agents: () => store.agents().filter((a) => !a.archived).map((a) => ({ id: a.id, name: a.name, running: mgr.views().find((v) => v.id === a.id)?.running ?? false })),
    tell: (id, text, actor) => mgr.send(id, text, actor),
    note: (id, text) => procs.noteFor(id, text),
    audit: (actor, action, target, detail) => store.audit(actor, action, target, detail),
    alert: (title, body) => { void pusher.send({ title, body, tag: 'ccc-link', url: '/#/settings' }); mgr.emit('toast', { level: 'info', text: `${title}: ${body}` }); },
  });
  setInterval(() => links.expire(), 10 * 60_000).unref();
  const authed = (req: http.IncomingMessage, pub: boolean) => {
    if (pub) return session(req) !== null;
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    return eq(bearer, secrets.token) || eq(cookie(req, 'ccc'), secrets.token);
  };
  const originOk = (req: http.IncomingMessage, pub = false) => {
    const o = req.headers.origin;
    if (!o) return !pub; // CLI / curl on the private side; browsers always send Origin on the public side
    try {
      const u = new URL(o);
      if (pub && u.protocol !== 'https:') return false;
      return u.host.toLowerCase() === (req.headers.host ?? '').toLowerCase();
    } catch { return false; }
  };
  /** This request's public session, or null. */
  function session(req: http.IncomingMessage) {
    const sid = cookie(req, SESSION_COOKIE);
    return sid ? store.checkSession(sessionHash(sid), sessionIdle) : null;
  }
  const sessionHow = (req: http.IncomingMessage) => session(req)?.how ?? null;
  /** Sensitive actions (passkeys, sessions) need the session to have proved itself in the last 5 minutes. */
  const REAUTH_MS = 5 * 60_000;
  const fresh = (req: http.IncomingMessage) => { const s = session(req); return !!s && Date.now() - s.reauth_at < REAUTH_MS; };
  // Codes are fenced by a Guard (per-IP, global delay, daily budget). Passkeys can't be guessed, so they
  // get a separate, looser guard that only stops floods.
  const codeGuard = new Guard({ ipBlockMinutes: cfg.ipBlockMinutes });
  codeGuard.onIpBlock = (ip) => store.audit('system', 'login-ip-blocked', null, { ip, minutes: cfg.ipBlockMinutes });
  codeGuard.onLock = () => {
    store.audit('system', 'login-locked', null, { reason: 'daily wrong-code budget used up' });
    mgr.emit('toast', { level: 'warn', text: 'Code sign-in paused: too many wrong codes today' });
    void pusher.send({ title: 'CCC: too many wrong sign-in codes', body: 'Code sign-in is paused for the day. Passkeys still work. Run `ccc unlock` to reset.', tag: 'ccc-auth', url: '/' });
  };
  const passkeyGuard = new Guard({ perIp: 20, perDay: 500, queue: 8 }, null);
  // Funnel puts the real client address in X-Forwarded-For; the socket peer is always tailscaled (loopback).
  const clientIp = (req: http.IncomingMessage) => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim().slice(0, 64);

  /** Start a public session after a sign-in. Code sessions are short; passkey sessions last longer. */
  function startSession(req: http.IncomingMessage, res: http.ServerResponse, how: 'code' | 'passkey', detail?: string, passkeyId: string | null = null) {
    const sid = newSessionId();
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 200);
    const hours = how === 'passkey' ? cfg.passkeySessionHours : cfg.sessionHours;
    store.addSession(sessionHash(sid), Date.now() + hours * 3600_000, ua, how, passkeyId, clientIp(req));
    store.audit('owner', 'login', null, { via: `public:${how}`, detail, ip: clientIp(req), ua });
    res.writeHead(200, {
      'content-type': 'application/json', 'cache-control': 'no-store',
      'set-cookie': `${SESSION_COOKIE}=${sid}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${hours * 3600}`,
    });
    res.end(JSON.stringify({ ok: true, how }));
  }

  const passkeyRoutes = passkeyHandler({
    store, guard: passkeyGuard, readBody, json, hostOf, clientIp, session, fresh, startSession,
    notify: (title, body) => { void pusher.send({ title, body, tag: 'ccc-security', url: '/#/settings' }); mgr.emit('toast', { level: 'warn', text: `${title}: ${body}` }); },
  });

  /** A 6-digit authenticator code or a recovery code, checked through the guard. */
  function checkCode(req: http.IncomingMessage, raw: unknown) {
    const code = String(raw ?? '').replace(/\s/g, '').slice(0, 20);
    return codeGuard.run(clientIp(req), () => {
      const a = readAuth()!;
      const step = matchTotp(a.totpSecret, code, Date.now(), a.period ?? 30);
      if (step >= 0) {
        if (step <= a.lastStep) return false; // each code works once
        a.lastStep = step; writeAuth(a); return true;
      }
      if (useRecoveryCode(a, code)) { writeAuth(a); store.audit('owner', 'recovery-code-used', null, { left: a.recoveryHashes.length }); return true; }
      return false;
    }, (ok) => ok);
  }

  /** POST /api/login {code}: sign in with a 6-digit authenticator code, or a recovery code. */
  async function login(req: http.IncomingMessage, res: http.ServerResponse) {
    const b = await readBody(req, 4096);
    if (!readAuth()) return json(res, 503, { error: 'code sign-in is not set up; run `ccc totp` on the box' });
    const r = await checkCode(req, b.code);
    if (!r.ok) return json(res, r.status, { error: r.error });
    if (!r.value) {
      store.audit('public', 'login-failed', null, { ip: clientIp(req), ua: String(req.headers['user-agent'] ?? '').slice(0, 200) });
      return json(res, 401, { error: 'that code did not work' });
    }
    return startSession(req, res, 'code');
  }

  /** POST /api/auth/reauth {code}: a signed-in session proves itself again, for sensitive actions. */
  async function reauthCode(req: http.IncomingMessage, res: http.ServerResponse) {
    const s = session(req);
    if (!s) return json(res, 401, { error: 'login required' });
    const b = await readBody(req, 4096);
    const r = await checkCode(req, b.code);
    if (!r.ok) return json(res, r.status, { error: r.error });
    if (!r.value) { store.audit('public', 'reauth-failed', null, { ip: clientIp(req) }); return json(res, 401, { error: 'that code did not work' }); }
    store.reauthSession(s.id_hash);
    return json(res, 200, { ok: true, freshUntil: Date.now() + REAUTH_MS });
  }

  let host: HostInfo | null = null;
  const claudeLogin = new ClaudeLogin(cfg.claudeBin);
  const arts = artifactRoutes(store, secrets.hookToken);

  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const p = url.pathname;
    const m = req.method ?? 'GET';
    if (m !== 'GET') {
      // Custom header => a cross-site form/fetch can't send it without a CORS preflight we never grant.
      if (!req.headers.authorization && req.headers['x-ccc'] !== '1') throw new HttpError(403, 'missing x-ccc header');
    }
    if (m === 'GET' && p === '/api/state') {
      return json(res, 200, {
        agents: mgr.views(), approvals: mgr.approvalViews(), host, limits: mgr.limits, signin: mgr.signin,
        config: { voice: mgr.voice.available, voiceReason: mgr.voice.reason, hostLabel: cfg.hostLabel, workRoot: cfg.workRoot, defaultMode: cfg.defaultMode, modes: cfg.allowedModes, backend: cfg.backend, approvalTimeoutSec: cfg.approvalTimeoutSec, awayAfterMin: cfg.awayAfterMin, testHooks: TEST_HOOKS, direct: !!dataChannel.url() || dataChannel.pending() },
        // Shown when Bypass is picked: these "ask first" rules are skipped in bypass (deny rules still apply).
        bypassSkips: rulesFrom(path.join(claudeConfigDir(), 'settings.json'))?.ask ?? [],
        vapidPublicKey: secrets.vapidPublicKey, pushSubscriptions: pusher.count(),
      });
    }
    if (m === 'POST' && p === '/api/client-error') {
      // A crash in the web app (render error, window.onerror, unhandled rejection): log it here, with its stack,
      // so the next one arrives as a trace instead of a screenshot. Capped in size and rate.
      const b = await readBody(req, 64_000);
      const now = Date.now();
      clientErrs = clientErrs.filter((t) => now - t < 60_000);
      if (clientErrs.length >= 20) return json(res, 429, { error: 'too many error reports' });
      clientErrs.push(now);
      const s = (v: unknown, n: number) => String(v ?? '').slice(0, n);
      const rec = { at: new Date(now).toISOString(), kind: s(b.kind, 20), message: s(b.message, 500), route: s(b.route, 200), version: s(b.version, 80), ua: s(req.headers['user-agent'], 200), stack: s(b.stack, 4000), componentStack: s(b.componentStack, 4000) };
      console.error(`[client] ${rec.kind}: ${rec.message} · route ${rec.route} · app ${rec.version}\n${rec.stack}${rec.componentStack ? `\n  component stack:${rec.componentStack}` : ''}`);
      try { fs.appendFileSync(path.join(CCC_HOME, 'client-errors.log'), JSON.stringify(rec) + '\n'); } catch { /* disk full: the console line is enough */ }
      return json(res, 200, { ok: true });
    }
    if (m === 'GET' && p === '/api/rules') {
      // User-level rules, plus the project's own when an agent is given (its folder's .claude/).
      const agentId = url.searchParams.get('agent');
      const out: Record<string, RuleSet | null> = { user: rulesFrom(path.join(claudeConfigDir(), 'settings.json')) };
      if (agentId) {
        const a = mgr.views().find((v) => v.id === agentId || v.name === agentId);
        if (!a) throw new HttpError(404, 'no such agent');
        out.project = rulesFrom(path.join(a.cwd, '.claude', 'settings.json'));
        out.local = rulesFrom(path.join(a.cwd, '.claude', 'settings.local.json'));
      }
      return json(res, 200, out);
    }
    if (m === 'GET' && p === '/api/audit') return json(res, 200, store.recentAudit(200));
    if (p === '/api/previews' && m === 'GET') return json(res, 200, previews.view());
    if (p === '/api/previews' && m === 'POST') {
      const b = await readBody(req);
      return json(res, 201, await previews.create({ agent: b.agent ?? null, port: Number(b.port), name: b.name, pinned: b.pinned === true }, onPublic.get(req) ? 'public' : 'owner'));
    }
    // Processes agents started (procs.ts): list, and Kill (owner, or the agent that started it, via the CLI).
    if (p === '/api/procs' && m === 'GET') {
      const agent = url.searchParams.get('agent');
      const id = agent ? mgr.views().find((v) => v.id === agent || v.name === agent)?.id ?? '-' : null;
      const pv = previews.view();
      return json(res, 200, {
        previewsAvailable: pv.available,
        procs: procs.view(id).map((r) => {
          const prev = pv.previews.find((x) => x.procId === r.id) ?? (r.status === 'running' ? pv.previews.find((x) => !x.procId && r.ports.includes(x.port)) : undefined);
          return { ...r, preview: prev ? { id: prev.id, slot: prev.slot, pinned: !!prev.pinned, port: prev.port, lastUsed: prev.lastUsed, name: prev.name, share: prev.share, ask: pv.asks.find((a) => a.previewId === prev.id) ?? null } : null };
        }),
      });
    }
    const pk = /^\/api\/procs\/([^/]+)\/kill$/.exec(p);
    if (pk && m === 'POST') {
      const b = await readBody(req, 1024);
      // The CLI says which agent is asking (CCC_AGENT); the app is the owner. Advisory: every agent holds the token.
      const asAgent = !onPublic.get(req) && typeof req.headers['x-ccc-agent'] === 'string' ? String(req.headers['x-ccc-agent']).slice(0, 60) : null;
      const out = await procs.kill(decodeURIComponent(pk[1]), asAgent ?? 'owner', String(b.from ?? (asAgent ? 'the CLI' : 'CCC')).slice(0, 40));
      return json(res, 200, { ok: true, signal: out.signal, proc: out.rec });
    }
    if (p === '/api/notes' && m === 'GET') {
      // An agent's notes: queued ones, and those delivered in the last day (the chat shows them as event rows).
      const agent = url.searchParams.get('agent');
      const id = agent ? mgr.views().find((v) => v.id === agent || v.name === agent)?.id : undefined;
      if (!id) throw new HttpError(404, 'no such agent');
      const day = Date.now() - 86400_000;
      return json(res, 200, store.notes(id).filter((n) => n.delivered_at === null || n.delivered_at > day).map((n) => ({ id: n.id, text: n.text, at: n.created_at, deliveredAt: n.delivered_at })));
    }
    // CCC Link. Pairing, removing and choosing who may use it: the owner, from the app (as for public share links below).
    // Sending and answering: the agents the owner chose, over the CLI.
    if (p === '/api/links' && m === 'GET') return json(res, 200, links.view());
    const lr = /^\/api\/links\/recent\/([a-f0-9]{12})$/.exec(p);
    if (lr && m === 'GET') return json(res, 200, links.recent(lr[1]));
    if (p === '/api/links/sent' && m === 'GET') {
      const a = mgr.views().find((v) => v.id === url.searchParams.get('agent'));
      if (!a) throw new HttpError(404, 'no such agent');
      return json(res, 200, links.sentBy(a.name, Number(url.searchParams.get('after')) || 0));
    }
    const lk = /^\/api\/links\/(code|remove|agents|send|reply|request)$/.exec(p);
    if (lk && m === 'POST') {
      const pub = !!onPublic.get(req);
      const asAgent = !pub && typeof req.headers['x-ccc-agent'] === 'string' ? String(req.headers['x-ccc-agent']).slice(0, 60) : null;
      const b = await readBody(req, 500_000);
      try {
        if (lk[1] === 'send' || lk[1] === 'reply' || lk[1] === 'request') {
          if (!asAgent) throw new LinkError(403, 'only an agent sends over CCC Link: ask one to');
          if (lk[1] === 'reply') { links.answer(asAgent, String(b.id ?? ''), String(b.text ?? '')); return json(res, 200, { ok: true }); }
          if (lk[1] === 'request') return json(res, 201, links.request(asAgent, String(b.computer ?? ''), { kind: b.kind === 'open' ? 'open' : 'skill', name: String(b.name ?? ''), text: String(b.text ?? ''), project: typeof b.project === 'string' ? b.project : undefined, first: typeof b.first === 'string' ? b.first : undefined }));
          return json(res, 201, links.sendOut(asAgent, String(b.to ?? ''), String(b.text ?? ''), typeof b.session === 'string' ? b.session : null));
        }
        if (asAgent || (!pub && !req.headers.origin)) throw new LinkError(403, 'only the owner can do that, from the CCC app (Settings → Computers)');
        if (lk[1] !== 'remove' && pub && !fresh(req)) return json(res, 403, { error: 'confirm it is you first (fingerprint or code)', reauth: true });
        res.setHeader('cache-control', 'no-store');
        if (lk[1] === 'code') return json(res, 200, { ...links.newCode(), host: [...publicHosts][0] ?? null });
        if (lk[1] === 'remove') links.remove(String(b.id ?? '')); else links.setAllowed(b.agents);
        return json(res, 200, links.view());
      } catch (e) { if (e instanceof LinkError) throw new HttpError(e.status, e.message); throw e; }
    }
    const lm = /^\/api\/links\/messages\/([a-f0-9]{16})$/.exec(p);
    if (lm && m === 'GET') {
      const ms = Math.min(25_000, Math.max(0, Number(url.searchParams.get('wait')) || 0));
      if (ms) links.waiting.add(lm[1]);
      let gone = false; res.on('close', () => { if (!res.writableFinished) { gone = true; links.waiting.delete(lm[1]); } });
      const x = await links.wait(lm[1], ms);
      if (!gone && (!x || x.ended)) setTimeout(() => links.waiting.delete(lm[1]), 1000);
      if (!x) throw new HttpError(404, 'no such message');
      return json(res, 200, x);
    }
    // Public share links (proposal §6). Making one public, extending it and reading its link: only the owner, from the
    // app (a signed-in session that proved itself in the last 5 minutes on the public side; the browser app, not the
    // CLI, on the private side). Agents can only ask, and anyone can turn one off.
    const ps = /^\/api\/previews\/([^/]+)\/(share|unshare|share-link|ask-public|dismiss-ask)$/.exec(p);
    if (ps && m === 'POST') {
      const id = decodeURIComponent(ps[1]);
      const pub = !!onPublic.get(req);
      const asAgent = !pub && typeof req.headers['x-ccc-agent'] === 'string' ? String(req.headers['x-ccc-agent']).slice(0, 60) : null;
      // The app always sends Origin (also over the direct channel, which replays with the grant's origin); the CLI
      // never does, and says which agent it is. Advisory on the private side: every agent holds the token.
      const fromApp = pub || (!asAgent && !!req.headers.origin);
      const actor = pub ? 'public' : asAgent ?? 'owner';
      const ownerOnly = (what: string) => { if (!fromApp) throw new HttpError(403, `only the owner can ${what}, from the CCC app. An agent can ask: ccc preview ask-public <port> --days N --why "…"`); };
      if (ps[2] === 'share') {
        ownerOnly('make a preview public');
        if (pub && !fresh(req)) return json(res, 403, { error: 'confirm it is you first (fingerprint or code)', reauth: true });
        const b = await readBody(req, 1024);
        res.setHeader('cache-control', 'no-store');
        return json(res, 200, previews.share(id, { days: Number(b.days), password: typeof b.password === 'string' ? b.password : null }, actor));
      }
      if (ps[2] === 'share-link') { ownerOnly('copy a public link'); res.setHeader('cache-control', 'no-store'); return json(res, 200, { url: previews.shareUrl(id) }); }
      if (ps[2] === 'unshare') { if (!previews.unshare(id, actor)) throw new HttpError(404, 'this preview is not public'); return json(res, 200, { ok: true }); }
      if (ps[2] === 'ask-public') {
        const ag = asAgent ? mgr.views().find((v) => v.name === asAgent || v.id === asAgent) : undefined;
        if (!ag) throw new HttpError(400, 'ask from an agent (its CCC_AGENT); the owner makes it public from the app');
        const b = await readBody(req, 2048);
        const a = previews.ask(id, { days: Number(b.days), why: typeof b.why === 'string' ? b.why : '' }, ag.id);
        return json(res, 200, { ok: true, ask: a, note: 'The owner sees a card. You get a note with the answer; it stays private until then.' });
      }
      if (ps[2] === 'dismiss-ask') {
        ownerOnly('answer a request');
        const a = previews.dismissAsk(id, actor);
        if (!a) throw new HttpError(404, 'no request for this preview');
        const prev = previews.find(id);
        const label = (prev?.procId ? procs.get(prev.procId)?.name : undefined) ?? prev?.name ?? 'your preview';
        procs.noteFor(a.by, `The owner didn't make ${label} public. It stays private.`);
        return json(res, 200, { ok: true });
      }
    }
    const pv = /^\/api\/previews\/([^/]+)\/(close|enter|pin|kill)$/.exec(p);
    if (pv && m === 'POST') {
      const id = decodeURIComponent(pv[1]);
      if (pv[2] === 'pin') { const b = await readBody(req, 256); return json(res, 200, previews.pin(id, b.pinned !== false, onPublic.get(req) ? 'public' : 'owner')); }
      if (pv[2] === 'kill') {
        // Kill the process behind a preview (Monitor → Previews), then the link closes with it.
        const b = await readBody(req, 256);
        const prev = previews.find(id);
        if (!prev) throw new HttpError(404, 'no such preview');
        const rec = (prev.procId ? procs.get(prev.procId) : undefined) ?? procs.byPort(prev.port);
        if (!rec) throw new HttpError(409, "CCC didn't record the process behind this port (it wasn't started by an agent), so it won't stop it. Close the link, and stop the process where it runs.");
        const out = await procs.kill(rec.id, 'owner', String(b.from ?? 'Monitor').slice(0, 40));
        previews.close(prev.id, 'its process was stopped', onPublic.get(req) ? 'public' : 'owner');
        return json(res, 200, { ok: true, signal: out.signal, proc: out.rec });
      }
      if (pv[2] === 'close') {
        if (!previews.close(id, 'closed by the owner', onPublic.get(req) ? 'public' : 'owner')) throw new HttpError(404, 'no such preview');
        return json(res, 200, { ok: true });
      }
      const sid = onPublic.get(req) ? cookie(req, SESSION_COOKIE) : undefined;
      if (onPublic.get(req) && !sid) throw new HttpError(401, 'login required');
      res.setHeader('cache-control', 'no-store');
      return json(res, 200, { url: previews.enterUrl(id, sid ? sessionHash(sid) : null) });
    }
    if (m === 'GET' && p === '/api/artifacts') {
      // Artifacts agents published, newest first, each with an in-app preview link (valid for an hour).
      const agent = url.searchParams.get('agent');
      const id = agent ? mgr.views().find((v) => v.id === agent || v.name === agent)?.id : undefined;
      return json(res, 200, store.artifacts(id).map(arts.view));
    }
    if (m === 'GET' && p === '/api/artifacts/resolve') {
      // A claude.ai artifact link from a chat → its in-app preview, if an agent here published it.
      const a = store.artifact(String(url.searchParams.get('url') ?? ''));
      if (!a) throw new HttpError(404, 'not published by an agent here');
      return json(res, 200, arts.view(a));
    }
    // ---- Claude's own account, defaults and usage on this machine (Settings → Claude, Usage) ----
    if (m === 'GET' && p === '/api/claude') {
      return json(res, 200, { signin: mgr.signin, account: account(), version: await claudeVersion(cfg.claudeBin), login: claudeLogin.state, settings: claudeSettings(), outputStyles: outputStyles() });
    }
    if (m === 'GET' && p === '/api/claude/usage') {
      const tz = Math.max(-840, Math.min(840, Number(url.searchParams.get('tz')) || 0));
      const [plan, rows] = await Promise.all([fetchUsage(), countTokens()]);
      return json(res, 200, { at: Date.now(), plan: !!plan, ...planLimits(plan), ...tally(rows, store.agents().map((a) => ({ id: a.id, name: a.name, session: a.session_id, dir: projectDir(a.cwd) })), Date.now(), tz) });
    }
    if (m === 'POST' && p.startsWith('/api/claude/')) {
      const b = await readBody(req, 8192);
      try {
        if (p === '/api/claude/login') { if (b.method !== 'claudeai' && b.method !== 'console') throw new HttpError(400, 'method must be claudeai or console'); store.audit('owner', 'claude:login', null, { method: b.method }); return json(res, 200, { login: claudeLogin.start(b.method) }); }
        if (p === '/api/claude/login/code') return json(res, 200, { login: claudeLogin.code(b.code) });
        if (p === '/api/claude/login/cancel') return json(res, 200, { login: claudeLogin.cancel() });
        if (p === '/api/claude/logout') {
          if (b.confirm !== true) throw new HttpError(400, 'confirm it: every agent stops until you sign in again');
          store.audit('owner', 'claude:logout', null, {}); await claudeLogin.logout(); mgr.checkSignin(); return json(res, 200, { ok: true, signin: mgr.signin });
        }
        if (p === '/api/claude/settings') { const settings = setClaudeSetting(b.key, b.value ?? null); store.audit('owner', 'claude:setting', null, { key: b.key, value: b.value ?? null }); return json(res, 200, { settings }); }
      } catch (e: any) { throw e instanceof HttpError || !e?.status ? e : new HttpError(e.status, e.message); }
    }
    if (m === 'POST' && p === '/api/limits/refresh') return json(res, 200, { limits: await mgr.refreshLimits() });
    if (m === 'GET' && p === '/api/monitor') {
      // Task manager: processes, per-agent trees, GPU processes, containers, rates. Poll every 2–5 s while open.
      return json(res, 200, await monitor.snapshot(mgr.views().map((a) => ({ id: a.id, name: a.name }))));
    }
    if (m === 'POST' && p === '/api/monitor/stop') {
      const b = await readBody(req, 1024);
      const pid = Number(b.pid);
      if (!Number.isInteger(pid) || pid <= 1) throw new HttpError(400, 'pid required');
      try {
        const out = await monitor.stopProcess(pid, !!b.force);
        store.audit('owner', 'process:stop', out.agentId, { pid, force: !!b.force, command: out.name });
        return json(res, 200, { ok: true });
      } catch (e: any) {
        store.audit('owner', 'process:stop-refused', null, { pid, reason: e.message });
        throw new HttpError(403, e.message);
      }
    }
    if (p === '/api/update') {
      if (m === 'GET') return json(res, 200, await update.checkUpdate().catch((e) => ({ canUpdate: false, reason: e.message, current: update.currentVersion(), latest: null, changes: [], running: false })));
      if (m === 'POST') {
        try { update.startUpdate(); } catch (e: any) { throw new HttpError(409, e.message); }
        store.audit('owner', 'update', null);
        return json(res, 202, { ok: true, note: 'updating; the app reconnects when the service restarts' });
      }
    }
    if (m === 'POST' && p === '/api/box/label') {
      const b = await readBody(req, 1024);
      const label = cleanHostLabel(b.label);
      // Empty: back to the machine's own name (the key leaves config.json, so the default applies again).
      saveConfigKey('hostLabel', label || undefined);
      const before = cfg.hostLabel;
      cfg.hostLabel = label || os.hostname();
      store.audit('owner', 'box:label', null, { from: before, to: cfg.hostLabel });
      if (host) { host = { ...host, label: cfg.hostLabel }; broadcast('control', { type: 'host', host }); }
      return json(res, 200, { ok: true, hostLabel: cfg.hostLabel });
    }
    if (m === 'POST' && p === '/api/away') {
      // Away mode (minutes, 0 = never). Applies to requests that start waiting from now on.
      const b = await readBody(req, 256);
      const min = Number(b.min);
      if (!AWAY_CHOICES.includes(min)) throw new HttpError(400, `min must be one of ${AWAY_CHOICES.join(', ')}`);
      saveConfigKey('awayAfterMin', min || undefined);
      const before = cfg.awayAfterMin;
      cfg.awayAfterMin = min;
      store.audit('owner', 'away', null, { from: before, to: min });
      return json(res, 200, { ok: true, awayAfterMin: min });
    }
    if (m === 'GET' && p === '/api/update/log') return json(res, 200, { log: update.updateLog() });
    if (p === '/api/notify-prefs') {
      if (m === 'GET') return json(res, 200, mgr.notifyPrefs());
      if (m === 'POST') return json(res, 200, mgr.setNotifyPrefs(await readBody(req, 4096)));
    }
    if (m === 'GET' && p === '/api/fs') {
      const dir = path.resolve(url.searchParams.get('path') || cfg.workRoot);
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw new HttpError(404, `cannot read ${dir}`); }
      const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').map((e) => e.name).sort().slice(0, 300);
      return json(res, 200, { path: dir, parent: path.dirname(dir) === dir ? null : path.dirname(dir), dirs });
    }
    if (m === 'POST' && p === '/api/agents/adopt') {
      const b = await readBody(req);
      return json(res, 201, mgr.adopt({ name: b.name, cwd: b.cwd, sessionId: b.sessionId ?? b.session, mode: b.mode, model: b.model, label: b.label }));
    }
    if (m === 'POST' && p === '/api/agents') {
      const b = await readBody(req);
      return json(res, 201, mgr.create(b));
    }
    let r = /^\/api\/agents\/([^/]+)\/commands$/.exec(p);
    if (m === 'GET' && r) {
      const agent = mgr.views().find((v) => v.id === decodeURIComponent(r![1]) || v.name === decodeURIComponent(r![1]));
      if (!agent) throw new HttpError(404, 'no such agent');
      return json(res, 200, await agentCommands(cfg.claudeBin, agent.cwd));
    }
    // Local files the agent made this session (#49 part 3): web pages, documents, PDFs and images, newest first.
    r = /^\/api\/agents\/([^/]+)\/local-artifacts$/.exec(p);
    if (m === 'GET' && r) {
      const row = store.agent(decodeURIComponent(r[1])) ?? store.agentByName(decodeURIComponent(r[1]));
      if (!row) throw new HttpError(404, 'no such agent');
      const others = store.agents(true).filter((x) => x.id !== row.id).map((x) => x.cwd);
      return json(res, 200, localArtifacts(row.session_id ? findTranscript(row.session_id) : null, row.cwd, cfg.workRoot, others));
    }
    // Files: an agent's folder (/api/agents/:id/…) or the whole work folder (/api/workspace/…).
    r = /^\/api\/(?:agents\/([^/]+)|(workspace))\/(files|file|fileop)$/.exec(p);
    if (r) {
      let root: string, agentId: string | null = null;
      if (r[2]) root = cfg.workRoot;
      else {
        const agent = mgr.views().find((v) => v.id === decodeURIComponent(r![1]) || v.name === decodeURIComponent(r![1]));
        if (!agent) throw new HttpError(404, 'no such agent');
        root = agent.cwd; agentId = agent.id;
      }
      const kind = r[3];
      if (m === 'GET' && kind === 'files') return json(res, 200, files.list(root, url.searchParams.get('path'), url.searchParams.get('all') === '1'));
      if (m === 'GET' && kind === 'file') return files.read(root, url.searchParams.get('path'), res, url.searchParams.get('view') === '1', req, Number(url.searchParams.get('w')) || 0);
      if (m === 'POST' && kind === 'file') {
        const b = await readBody(req, 3_000_000);
        try {
          const out = files.write(root, String(b.path ?? ''), b.content, typeof b.hash === 'string' ? b.hash : undefined);
          store.audit('owner', 'file:write', agentId, { path: out.path, bytes: Buffer.byteLength(b.content) });
          return json(res, 200, { hash: out.hash });
        } catch (e: any) {
          if (e instanceof HttpError && e.status === 409) return json(res, 409, { error: e.message, hash: (e as HttpError & { hash?: string | null }).hash ?? null });
          throw e;
        }
      }
      if (m === 'POST' && kind === 'fileop') {
        // {op:'mkdir'|'create', path, content?} | {op:'rename', path, to} | {op:'trash', path}. Nothing is ever overwritten;
        // "delete" moves to $CCC_HOME/trash so it can be got back.
        const b = await readBody(req, 3_000_000);
        const target = String(b.path ?? '');
        let out: unknown;
        switch (b.op) {
          case 'mkdir': out = files.mkdir(root, target); break;
          case 'create': out = files.create(root, target, typeof b.content === 'string' ? b.content : ''); break;
          case 'rename': out = files.rename(root, target, String(b.to ?? '')); break;
          case 'trash': out = files.trash(root, target, path.join(CCC_HOME, 'trash')); break;
          default: throw new HttpError(400, 'op: mkdir | create | rename | trash');
        }
        store.audit('owner', `file:${b.op}`, agentId, { path: target, to: b.to });
        return json(res, 200, out);
      }
    }
    r = /^\/api\/agents\/([^/]+)\/upload(\/have)?$/.exec(p);
    if (m === 'POST' && r) {
      // A file to attach to a message (any type, ≤200 MB): raw body, x-filename. Stored once by its hash, with a
      // name in the agent's folder under .ccc/uploads; the reply says its path and kind (image / pdf: Claude reads
      // them itself). x-ccc-key: the page's key for this attachment, so a retry (after a drop, a reload) gets the
      // same answer and no second copy. /have: the page asks first (idem: that key, sha256, size): the reply is the upload
      // when the box already has it, else { need: true } and the page sends the bytes.
      const agent = mgr.views().find((v) => v.id === decodeURIComponent(r![1]) || v.name === decodeURIComponent(r![1]));
      if (!agent) throw new HttpError(404, 'no such agent');
      if (r[2]) {
        const b = await readBody(req);
        const key = cleanKey(b.idem);
        const prev = key ? keptUpload(key, agent.id) : null;
        if (prev) return json(res, 200, prev);
        const sha = typeof b.sha256 === 'string' ? b.sha256.toLowerCase() : '';
        const size = Number(b.size);
        if (!SHA256.test(sha) || !Number.isSafeInteger(size) || size <= 0) return json(res, 200, { need: true });
        const out = files.linkUpload(agent.cwd, String(b.name ?? 'upload').slice(0, 255), String(b.type ?? ''), blobs, sha, size);
        if (!out) return json(res, 200, { need: true });
        if (key && !store.claimUploadKey(key, agent.id, out)) { fs.rmSync(out.path, { force: true }); return json(res, 200, keptUpload(key, agent.id) ?? { need: true }); }
        store.audit('owner', 'upload', agent.id, { path: out.rel, bytes: out.bytes, kind: out.kind, sha256: out.sha256, had: true });
        return json(res, 200, out);
      }
      // ?spool=<token>&offset=<n>: the rest of an upload the direct socket started, over HTTP (the page moved to
      // Funnel): bytes go on the same spool from where the box has them; an empty body asks how far that is. When
      // the spool is complete it is stored like any upload, once (a direct retry later gets the same answer).
      const token = url.searchParams.get('spool');
      if (token) {
        const owner = onPublic.get(req) ? (cookie(req, SESSION_COOKIE) ? sessionHash(cookie(req, SESSION_COOKIE)!) : '') : 'owner';
        const data = await readRaw(req, SPOOL_CHUNK_MAX);
        const at = owner && spools.targetOf(token) === agent.id ? spools.write(token, owner, Number(url.searchParams.get('offset')), data) : null;
        if (at === null) return json(res, 410, { error: 'that upload can no longer be resumed' });
        const size = spools.sizeOf(token)!;
        if (at < size) return json(res, 200, { offset: at, size });
        const done = await spools.finish(token, owner, (file, meta) => storeUpload(agent, meta, fs.createReadStream(file)));
        if (!done) return json(res, 410, { error: 'that upload can no longer be resumed' });
        res.writeHead(done.status, { 'content-type': 'application/json' });
        return void res.end(done.body);
      }
      const len = Number(req.headers['content-length'] ?? 0);
      if (len > files.MAX_UPLOAD) throw new HttpError(413, 'uploads are limited to 200 MB');
      const key = cleanKey(req.headers['x-ccc-key']);
      const prev = key ? keptUpload(key, agent.id) : null;
      if (prev) { req.resume(); return json(res, 200, prev); }
      const out = await files.saveUpload(agent.cwd, decodeURIComponent(String(req.headers['x-filename'] ?? 'upload')), String(req.headers['content-type'] ?? ''), req, blobs);
      // Two tries of the same attachment at once (a retry while the first was still arriving): the first one stands.
      if (key && !store.claimUploadKey(key, agent.id, out)) { fs.rmSync(out.path, { force: true }); const won = keptUpload(key, agent.id); if (won) return json(res, 200, won); }
      store.audit('owner', 'upload', agent.id, { path: out.rel, bytes: out.bytes, kind: out.kind, sha256: out.sha256 });
      return json(res, 200, out);
    }
    r = /^\/api\/agents\/([^/]+)\/voice$/.exec(p);
    if (m === 'POST' && r) {
      // Body: a 16 kHz mono 16-bit WAV (the web app converts the phone's recording). Up to MAX_VOICE_SECONDS.
      const wav = await readRaw(req, 44 + (MAX_VOICE_SECONDS + 5) * 16000 * 2 + 1024);
      let pcm: Buffer;
      try { pcm = parseWav(wav); } catch (e: any) { throw new HttpError(415, e.message); }
      // ?reason=: what ended the recording (stop, send, cap, silence…), for the log. The words come back unsent.
      const why = (url.searchParams.get('reason') ?? '').replace(/[^a-z-]/g, '').slice(0, 20) || undefined;
      return json(res, 200, await mgr.dictate(decodeURIComponent(r[1]), pcm, 'owner', why));
    }
    r = /^\/api\/agents\/([^/]+)\/chat$/.exec(p);
    if (m === 'GET' && r) {
      // ?since=<seq>&epoch=<e>: only what a page that last saw that seq is missing ({epoch, seq, reset, …}).
      // Without since: the whole chat as a plain array (the CLI and older pages read that).
      // &limit=N (#27): a reset sends only the latest ~N items, with more:true when older ones exist.
      // ?before=<item id>&limit=N: the page of items before that one ({items, more}), for scrolling up.
      const since = url.searchParams.get('since'), before = url.searchParams.get('before');
      const limit = Math.max(0, Math.min(500, Number(url.searchParams.get('limit')) || 0)) || undefined;
      if (before !== null) return json(res, 200, mgr.chatOlder(decodeURIComponent(r[1]), before, limit ?? 50));
      if (since !== null) return json(res, 200, mgr.chatSince(decodeURIComponent(r[1]), Number(since) || 0, url.searchParams.get('epoch'), limit));
      return json(res, 200, mgr.chat(decodeURIComponent(r[1])));
    }
    r = /^\/api\/agents\/([^/]+)\/links$/.exec(p);
    if (m === 'GET' && r) return json(res, 200, { links: mgr.links(decodeURIComponent(r[1])) });
    r = /^\/api\/agents\/([^/]+)\/screen$/.exec(p);
    if (m === 'GET' && r) return json(res, 200, mgr.screenText(decodeURIComponent(r[1])));
    // The agent's MCP servers: its own list, kept by CCC (mcp.ts).
    r = /^\/api\/agents\/([^/]+)\/mcp(?:\/(toggle|add|remove|login|login\/code|login\/cancel|apply))?$/.exec(p);
    if (r && (m === 'GET') === !r[2] && (m === 'GET' || m === 'POST')) {
      const id = decodeURIComponent(r[1]);
      if (m === 'GET') return json(res, 200, mgr.mcp(id, url.searchParams.get('fresh') === '1'));
      const b = await readBody(req, 16_384);
      switch (r[2]) {
        case 'toggle': return json(res, 200, mgr.mcpToggle(id, b.id, b.on));
        case 'add': return json(res, 200, mgr.mcpAdd(id, b));
        case 'remove': return json(res, 200, mgr.mcpRemove(id, b.id));
        case 'login': return json(res, 200, mgr.mcpLogin(id, b.id));
        case 'login/code': return json(res, 200, mgr.mcpCode(id, b.code));
        case 'login/cancel': return json(res, 200, mgr.mcpCancel(id));
        case 'apply': return json(res, 200, await mgr.mcpApply(id, b.stopTurn === true));
      }
    }
    r = /^\/api\/agents\/([^/]+)\/([a-z]+)$/.exec(p);
    if (m === 'POST' && r) {
      const id = decodeURIComponent(r[1]);
      const b = await readBody(req);
      switch (r[2]) {
        case 'open': return json(res, 200, mgr.open(id, 'owner', { mode: b.mode }));
        case 'close': return json(res, 200, mgr.close(id, b.how === 'kill' ? 'kill' : 'graceful'));
        case 'send': {
          // idem: the page's id for this message, so a retry (over Funnel after the direct socket dropped with the
          // answer) is delivered once. Recorded only once it was sent; a busy database never stops a send.
          const key = cleanKey(b.idem);
          if (key && (sentKeys.has(key) || (() => { try { return store.sentKey(key); } catch { return false; } })())) return json(res, 200, { ok: true, already: true });
          // An agent waking or messaging another agent with `ccc send` (CCC_AGENT set): wrap it like Claude Code's own
          // cross-session messages, so the receiver knows it isn't the owner typing and the chat shows it as that
          // agent's message, not the owner's bubble. Advisory, like every x-ccc-agent check: all agents hold the token.
          const fromAgent = !onPublic.get(req) && typeof req.headers['x-ccc-agent'] === 'string' ? String(req.headers['x-ccc-agent']).slice(0, 60) : null;
          if (fromAgent) mgr.send(id, peerEnvelope(fromAgent, String(b.text ?? '')), fromAgent);
          else mgr.send(id, String(b.text ?? ''), 'owner', b.replace === true);
          if (key) { sentKeys.set(key, Date.now()); try { store.claimSentKey(key, id); } catch { /* kept in memory */ } }
          return json(res, 200, { ok: true });
        }
        case 'key': mgr.key(id, String(b.key ?? '')); return json(res, 200, { ok: true });
        case 'draft': await mgr.resolveDraft(id, b.action === 'send' ? 'send' : 'discard'); return json(res, 200, { ok: true });
        case 'choose': await mgr.choose(id, String(b.dialogKey ?? ''), Number(b.index ?? -1), b.action ?? 'select', 'owner', typeof b.label === 'string' ? b.label : undefined); return json(res, 200, { ok: true });
        case 'rename': mgr.rename(id, String(b.name ?? '')); return json(res, 200, { ok: true });
        case 'archive': mgr.archive(id); return json(res, 200, { ok: true });
        case 'seen': mgr.markSeen(id); return json(res, 200, { ok: true });
        case 'prefs': mgr.setPrefs(id, b); return json(res, 200, { ok: true });
        case 'settings': return json(res, 200, mgr.setSettings(id, b));
        case 'fork': return json(res, 201, mgr.fork(id, String(b.name ?? '')));
      }
    }
    r = /^\/api\/approvals\/([^/]+)$/.exec(p);
    if (m === 'POST' && r) {
      const b = await readBody(req);
      if (!['allow', 'always', 'deny'].includes(b.decision)) throw new HttpError(400, 'decision: allow | always | deny');
      mgr.decide(r[1], b.decision, b.message, !!b.interrupt, 'owner', b.answers && typeof b.answers === 'object' ? b.answers : undefined);
      return json(res, 200, { ok: true });
    }
    if (m === 'POST' && p === '/api/push/subscribe') {
      const b = await readBody(req);
      if (!b?.subscription?.endpoint) throw new HttpError(400, 'subscription required');
      pusher.subscribe(b.subscription);
      let service = '?';
      try { service = new URL(b.subscription.endpoint).host; } catch { /* odd endpoint */ }
      store.audit('owner', 'push:subscribe', null, { service, ua: String(req.headers['user-agent'] ?? '').slice(0, 200) });
      return json(res, 200, { ok: true, count: pusher.count() });
    }
    if (m === 'POST' && p === '/api/push/report') {
      // The browser could not subscribe (no push service, blocked, …): keep a trace for debugging.
      const b = await readBody(req, 4096);
      store.audit('owner', 'push:failed', null, { step: String(b.step ?? '').slice(0, 40), error: String(b.error ?? '').slice(0, 300), ua: String(req.headers['user-agent'] ?? '').slice(0, 200) });
      return json(res, 200, { ok: true });
    }
    if (m === 'POST' && p === '/api/push/unsubscribe') {
      const b = await readBody(req);
      if (b?.endpoint) pusher.unsubscribe(b.endpoint);
      return json(res, 200, { ok: true });
    }
    if (m === 'POST' && p === '/api/push/test') {
      const test = { title: 'CCC', body: 'Notifications work.', tag: 'test', url: '/' };
      broadcast('control', { type: 'notify', payload: test });
      await pusher.send(test);
      return json(res, 200, { ok: true, count: pusher.count() });
    }
    throw new HttpError(404, 'not found');
  }

  function serveStatic(res: http.ServerResponse, pathname: string) {
    let file = path.join(WEB_DIST, path.normalize(pathname).replace(/^([/\\])+/, ''));
    const missing = !file.startsWith(WEB_DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory();
    // A missing built file is a 404, never the page: a 200 HTML answer for a lazy chunk would be cached forever by
    // the service worker (hashed files are cache-first) and break that chunk until the cache is cleared.
    if (missing && /^\/assets\//.test(pathname)) { res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('not found'); }
    if (missing) file = path.join(WEB_DIST, 'index.html');
    if (!fs.existsSync(file)) {
      res.writeHead(503, { 'content-type': 'text/plain' });
      return res.end('Web UI not built. Run: npm run build');
    }
    const ext = path.extname(file);
    const immutable = /[\\/]assets[\\/]/.test(file);
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': "frame-ancestors 'self'",
    });
    fs.createReadStream(file).pipe(res);
  }

  const handler = (pub: boolean) => async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://local');
    onPublic.set(req, pub);
    if (pub) {
      res.setHeader('strict-transport-security', 'max-age=31536000');
      res.setHeader('x-frame-options', 'SAMEORIGIN');
    }
    try {
      // Claude Code's HTTP hooks. Token-checked; no cookie. Never on the public side.
      const hook = /^\/hook\/([a-f0-9]+)$/.exec(url.pathname);
      if (hook && pub) return json(res, 404, { error: 'not found' });
      // The agents' status line: model, context, 5-hour / weekly limits.
      const stat = /^\/hook\/([a-f0-9]+)\/status$/.exec(url.pathname);
      if (stat && !pub && req.method === 'POST') {
        if (!eq(req.headers['x-ccc-token'] as string | undefined, secrets.hookToken)) return json(res, 401, { error: 'bad hook token' });
        mgr.statusLine(stat[1], await readBody(req, 200_000));
        res.writeHead(204); return res.end();
      }
      if (hook && req.method === 'POST') {
        if (!eq(req.headers['x-ccc-token'] as string | undefined, secrets.hookToken)) return json(res, 401, { error: 'bad hook token' });
        const payload = await readBody(req, 5_000_000);
        const ac = new AbortController();
        res.on('close', () => { if (!res.writableFinished) ac.abort(); });
        const out = await mgr.hook(hook[1], payload, ac.signal);
        if (res.destroyed) return;
        if (out) return json(res, 200, out);
        res.writeHead(200); return res.end();
      }
      if (!hostOk(req, pub)) return json(res, 421, { error: 'unknown Host header; add it to allowedHosts in config.json' });
      // Artifact previews: authorised by a signed, expiring path (the sandboxed frame carries no cookies).
      if (req.method === 'GET' && url.pathname.startsWith('/art/') && arts.serve(req, res, url.pathname)) return;
      if (pub && url.pathname.startsWith('/api/auth/') || pub && url.pathname === '/api/login' || pub && url.pathname === '/api/logout') {
        if (req.method !== 'GET' && (!originOk(req, true) || req.headers['x-ccc'] !== '1')) return json(res, 403, { error: 'bad origin' });
        if (url.pathname === '/api/login' && req.method === 'POST') return await login(req, res);
        if (url.pathname === '/api/auth/reauth' && req.method === 'POST') return await reauthCode(req, res);
        if (url.pathname === '/api/logout' && req.method === 'POST') {
          const sid = cookie(req, SESSION_COOKIE);
          const how = sessionHow(req);
          if (sid) store.dropSession(sessionHash(sid));
          if (how) store.audit('owner', 'logout', null, { via: `public:${how}`, ip: clientIp(req), ua: String(req.headers['user-agent'] ?? '').slice(0, 200) });
          res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0` });
          return res.end('{"ok":true}');
        }
        const handled = await passkeyRoutes(req, res, url);
        if (handled !== false) return;
      }
      // The laptop side of CCC Link and its installer: the same public files as in the repo, nothing secret in them.
      if (req.method === 'GET' && url.pathname.startsWith('/link/')) {
        const f = linkFile(url.pathname, `${pub ? 'https' : 'http'}://${String(req.headers.host).toLowerCase()}`, CCC_HOME);
        if (f === null) return json(res, 404, { error: 'not found' });
        res.writeHead(200, { 'content-type': typeof f === 'string' ? 'text/plain; charset=utf-8' : 'application/octet-stream', 'content-length': Buffer.byteLength(f), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return res.end(f);
      }
      if (url.pathname === '/login') {
        if (pub) return json(res, 404, { error: 'not found' });
        if (!eq(url.searchParams.get('token') ?? undefined, secrets.token)) return json(res, 401, { error: 'bad token' });
        res.writeHead(302, {
          'set-cookie': `ccc=${encodeURIComponent(secrets.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * 30}`,
          location: '/',
        });
        store.audit('owner', 'login', null, { ua: req.headers['user-agent'] });
        return res.end();
      }
      if (url.pathname.startsWith('/api/')) {
        if (!authed(req, pub)) return json(res, 401, { error: 'login required', login: pub ? 'public' : 'token' });
        if (!originOk(req, pub && req.method !== 'GET')) return json(res, 403, { error: 'bad origin' });
        if (url.pathname === '/api/data-ticket' && req.method === 'POST') return dataTicket(req, res, pub);
        return await api(req, res, url);
      }
      return serveStatic(res, url.pathname);
    } catch (e: any) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error('[http]', e);
      if (!res.headersSent) json(res, status, { error: e?.message ?? 'error' });
    }
  };
  const server = http.createServer(handler(false));

  // ---------- WebSocket ----------
  // Separate channels, each push-only (#23): /ws/control (agents, status, approvals, toasts, notify), /ws/chat (chat
  // deltas, gap-free by seq), /ws/term (the terminal stream, open only while a Terminal tab is), and /ws/voice (one per
  // note). A busy terminal never sits in front of a chat frame. /ws is the old all-in-one socket, kept so a page loaded
  // before an update keeps working until it reloads.
  type Chan = 'control' | 'chat' | 'term';
  const CHANNELS: Record<string, Chan[]> = { '/ws': ['control', 'chat', 'term'], '/ws/control': ['control'], '/ws/chat': ['chat'], '/ws/term': ['term'] };
  // permessage-deflate (#27): chat deltas and catch-ups are JSON, several times smaller compressed on a slow phone link.
  // Frames under 1 KB (pings, status, most terminal output) go as they are; the voice socket carries PCM and stays plain.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000, perMessageDeflate: { threshold: 1024, zlibDeflateOptions: { level: 6 }, concurrencyLimit: 4 } });
  const lss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });
  // sized: the agent whose terminal this viewer resized (a phone fits it to its screen).
  interface Client { ws: WebSocket; id: string; chans: Set<Chan>; legacy: boolean; term: string | null; sized?: string | null; voice: { rid: string; take: VoiceTake } | null; alive: boolean }
  const clients = new Set<Client>();
  const RESIZE_GRACE_MS = 3000;
  /**
   * A viewer that resized a terminal is leaving it: put back the configured size, unless someone else still
   * watches (their next fit sizes it). Claude's menus are read from that screen, and the next viewer may be a
   * desktop, so a phone's narrow size must not outlive the phone.
   */
  function releaseSize(c: Client) {
    const id = c.sized;
    c.sized = null;
    if (!id) return;
    // A moment's grace: the same page often comes straight back on another socket (a reconnect, or the move from
    // Funnel to the direct channel, where the old socket's close can arrive after the new one's term.sub). Putting
    // the wide size back in between makes Claude redraw at it, and the phone shows its lines wrapped.
    setTimeout(() => {
      if ([...clients].some((o) => o !== c && o.term === id)) return;
      mgr.resize(id, cfg.terminal.cols, cfg.terminal.rows);
    }, RESIZE_GRACE_MS).unref();
  }
  const send = (c: Client, msg: unknown) => { if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg)); };
  const broadcast = (chan: Chan, msg: unknown) => {
    const s = JSON.stringify(msg);
    for (const c of clients) if (c.chans.has(chan) && c.ws.readyState === c.ws.OPEN) c.ws.send(s);
  };

  // Voice has its own socket, one per note: audio up, progress down. A busy agent's flood of screen and
  // chat events never sits in front of a voice packet, and a slow socket never stalls dictation.
  const vss = new WebSocketServer({ noServer: true, maxPayload: 256_000 });
  const voiceSocket = (ws: WebSocket, url: URL) => {
    ws.on('error', () => ws.terminate()); // see attach()
    const agentId = url.searchParams.get('agent') ?? '';
    const say = (m: unknown) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
    let take: VoiceTake;
    let ended = false;
    // ?retry=1: dictate again the note Claude didn't write down in time (its audio was kept), with no new audio.
    const onState = (s: unknown) => say({ type: 'voice.state', agentId, ...(s as object) });
    try { take = url.searchParams.get('retry') === '1' ? mgr.retryVoice(agentId, onState) : mgr.startVoice(agentId, onState); }
    catch (e: any) { say({ type: 'voice.state', agentId, state: 'error', error: e?.message ?? String(e) }); ws.close(); return; }
    // The page closes the socket once it has the result; close it ourselves a little later in case it doesn't.
    void take.result.catch(() => {}).finally(() => setTimeout(() => ws.close(), 2000));
    ws.on('message', (raw, isBinary) => {
      if (isBinary) { take.push(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer)); return; }
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.type === 'end') { ended = true; take.end(typeof m.reason === 'string' ? m.reason.slice(0, 20) : undefined); } else if (m.type === 'cancel') take.cancel();
    });
    // A page that goes away mid-note (the phone lost its connection) loses nothing: what was said is written down and
    // kept for its Retry. (A note the owner cancels says so first.)
    ws.on('close', () => { if (!ended) take.drop(); });
  };

  const upgrade = (pub: boolean) => (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://local');
    // CCC Link signs in inside the socket (its own token, nothing else accepts it) and sends no Origin: a browser does,
    // and has no business here.
    if (url.pathname === '/ws/link' && hostOk(req, pub) && !req.headers.origin) {
      lss.handleUpgrade(req, socket, head, (ws) => links.attach(ws, clientIp(req))); return;
    }
    const voice = url.pathname === '/ws/voice';
    const chans = CHANNELS[url.pathname];
    if ((!chans && !voice) || !hostOk(req, pub) || !authed(req, pub) || !originOk(req, pub)) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
    if (voice) { vss.handleUpgrade(req, socket, head, (ws) => voiceSocket(ws, url)); return; }
    wss.handleUpgrade(req, socket, head, (ws) => attach(ws, chans, url.pathname === '/ws'));
  };

  /**
   * One page's socket: the channels it carries, and its frames. `rpc`: the direct channel (#29) also runs API calls.
   */
  function attach(ws: WebSocket, chans: Chan[], legacy: boolean, extra: { rpc?: (c: Client, m: RpcFrame) => void; up?: (c: Client, m: any) => void; bin?: (c: Client, b: Buffer) => boolean; hello?: Record<string, unknown> } = {}): Client {
    // A frame ws can't read (or a broken socket) is an 'error' event, and one nobody listens to ends the whole server.
    ws.on('error', () => ws.terminate());
      const c: Client = { ws, id: crypto.randomBytes(6).toString('hex'), chans: new Set(chans), legacy, term: null, voice: null, alive: true };
      clients.add(c);
      ws.on('pong', () => { c.alive = true; });
      send(c, { type: 'hello', clientId: c.id, channels: chans, build: webBuild(), ...extra.hello });
      const has = (ch: Chan) => c.chans.has(ch);
      ws.on('message', (raw, isBinary) => {
        c.alive = true;
        // Live voice (old pages): binary frames are 16 kHz mono s16le PCM for the take this client started.
        // Direct channel (#29): binary frames that start with a known kind are file chunks.
        if (isBinary) {
          const b = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
          if (extra.bin?.(c, b)) return;
          c.voice?.take.push(b); return;
        }
        let m: any;
        try { m = JSON.parse(String(raw)); } catch { return; }
        // The page's own heartbeat: it can't see protocol pings, so it asks, and treats a missing pong as a dead socket.
        if (m.type === 'ping') { send(c, { type: 'pong', t: m.t ?? null }); return; }
        if (m.type === 'rpc' && extra.rpc) { extra.rpc(c, m as RpcFrame); return; }
        if (typeof m.type === 'string' && m.type.startsWith('up.') && extra.up) { extra.up(c, m); return; }
        if (has('chat') && m.type === 'chat.since') {
          // A page catching up after a gap or a reconnect: only what it missed, in order with the deltas that follow.
          try { send(c, { type: 'chat.sync', id: String(m.id), ...mgr.chatSince(String(m.id), Number(m.seq) || 0, typeof m.epoch === 'string' ? m.epoch : null, Math.min(500, Number(m.limit) || 0) || undefined) }); }
          catch (e: any) { send(c, { type: 'chat.sync.error', id: String(m.id), error: e?.message ?? 'error' }); }
          return;
        }
        if (has('control')) switch (m.type) {
          case 'voice.start': {
            const rid = String(m.rid ?? '').slice(0, 40), agentId = String(m.agentId ?? '');
            c.voice?.take.cancel();
            try {
              const take = mgr.startVoice(agentId, (s) => send(c, { type: 'voice.state', rid, agentId, ...s }));
              c.voice = { rid, take };
              void take.result.finally(() => { if (c.voice?.take === take) c.voice = null; }).catch(() => {});
            } catch (e: any) {
              send(c, { type: 'voice.state', rid, agentId, state: 'error', error: e?.message ?? String(e) });
            }
            return;
          }
          case 'voice.end': if (c.voice && c.voice.rid === m.rid) c.voice.take.end(); return;
          case 'voice.cancel': if (c.voice && c.voice.rid === m.rid) c.voice.take.cancel(); return;
          case 'focus': mgr.setFocus(c.id, typeof m.agentId === 'string' ? m.agentId : null); return;
        }
        if (has('term')) switch (m.type) {
          case 'term.sub': {
            if (c.term !== m.id) releaseSize(c);
            c.term = m.id;
            const snap = mgr.terminalSnapshot(m.id);
            send(c, { type: 'term.snap', id: m.id, ...(snap ?? { data: '', cols: cfg.terminal.cols, rows: cfg.terminal.rows }), running: !!snap });
            break;
          }
          case 'term.unsub': releaseSize(c); c.term = null; break;
          case 'term.in': if (typeof m.data === 'string' && m.id === c.term) mgr.input(m.id, m.data); break;
          case 'term.resize': if (m.id === c.term) { mgr.resize(m.id, Number(m.cols), Number(m.rows)); c.sized = m.id; } break;
        }
      });
      ws.on('close', () => { releaseSize(c); clients.delete(c); if (c.chans.has('control')) mgr.setFocus(c.id, null); c.voice?.take.cancel(); });
      return c;
  }
  server.on('upgrade', upgrade(false));

  mgr.on('agent', (agent) => broadcast('control', { type: 'agent', agent }));
  mgr.on('agents', () => broadcast('control', { type: 'agents', agents: mgr.views() }));
  mgr.on('approvals', () => broadcast('control', { type: 'approvals', approvals: mgr.approvalViews() }));
  mgr.on('chat', (id: string, d: ChatDelta) => broadcast('chat', { type: 'chat', id, epoch: d.epoch, prev: d.prev, seq: d.seq, added: d.added, updated: d.updated }));
  mgr.on('toast', (t) => broadcast('control', { type: 'toast', ...t }));
  claudeLogin.on('change', (s) => { if (s.phase === 'done') mgr.checkSignin(); broadcast('control', { type: 'claude.login', login: s }); });
  mgr.on('mcp', (agentId) => broadcast('control', { type: 'mcp', agentId }));
  mgr.on('signin', (signin) => broadcast('control', { type: 'signin', signin }));
  mgr.on('limits', (limits) => broadcast('control', { type: 'limits', limits }));
  mgr.on('artifacts', (agentId) => broadcast('control', { type: 'artifacts', agentId }));
  previews.on('changed', () => broadcast('control', { type: 'previews' }));
  // The owner answered an agent's request (made it public, or its preview closed): the agent gets a note.
  previews.on('ask-answered', (a: { by: string; text: string }) => procs.noteFor(a.by, a.text));
  // An agent asks to make its preview public: a decision for the owner (Inbox, and a push).
  previews.on('ask', (a: { by: string; days: number; why: string; name: string }) => {
    const who = mgr.views().find((v) => v.id === a.by)?.name ?? 'An agent';
    void pusher.send({ title: `${who} asks to make ${a.name} public`, body: `For ${a.days} day${a.days === 1 ? '' : 's'}${a.why ? `: ${a.why}` : ''}`, tag: `ccc-share-${a.name}`, url: '/#/' });
  });
  links.on('changed', () => broadcast('control', { type: 'links' }));
  links.on('message', () => broadcast('control', { type: 'links' }));
  procs.on('changed', () => broadcast('control', { type: 'procs' }));
  procs.on('killed', (r: { id: string; ports: number[] }) => previews.closeForProc(r.id, 'its process was stopped', r.ports));
  procs.on('note', (agentId: string) => broadcast('control', { type: 'notes', agentId }));
  mgr.on('notes', (agentId: string) => broadcast('control', { type: 'notes', agentId }));
  mgr.on('notify', (p) => broadcast('control', { type: 'notify', payload: p }));
  mgr.on('term', (id: string, data: string) => {
    for (const c of clients) if (c.term === id) send(c, { type: 'term', id, data });
  });

  const refreshHost = async () => {
    try { host = await hostInfo(cfg); broadcast('control', { type: 'host', host }); } catch (e) { console.warn('[host]', e); }
  };
  // Heartbeat (not a poll: no chat or status is read here). Protocol pings drop sockets a phone left half-open, and
  // keep proxies (Tailscale Funnel) from idling them out. Old all-in-one pages still get their 'tick'.
  setInterval(() => {
    for (const c of clients) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false;
      try { c.ws.ping(); } catch { /* closing */ }
      if (c.legacy) send(c, { type: 'tick' });
    }
  }, 20_000).unref();
  // Machine stats (CPU, memory, disks) for the header: sampled, since nothing pushes them. Only while someone watches.
  void refreshHost();
  setInterval(() => { if (clients.size) void refreshHost(); }, 5000).unref();

  // ---------- direct data channel (#29) ----------
  // Off unless config.json sets dataPort and dataUrl. A reverse proxy (nginx) forwards wss://<dataUrl host> here.
  const tickets = new Tickets(), throttle = new Throttle();
  // Uploads over the direct socket (#29 part 3a) spool here until complete, then go to the upload route on loopback.
  const spools = new Spools(path.join(CCC_HOME, 'spool'), { maxSize: files.MAX_UPLOAD });
  setInterval(() => spools.sweep(), 60_000).unref();
  /** POST /api/data-ticket (over Funnel): a 60 s single-use ticket for the direct socket, bound to this session and Origin. */
  function dataTicket(req: http.IncomingMessage, res: http.ServerResponse, pub: boolean) {
    const dataUrl = dataChannel.url();
    // Starting up (the first check after a restart isn't done): try again shortly, don't give up on direct.
    if (!dataUrl && dataChannel.pending()) { res.setHeader('retry-after', '3'); return json(res, 503, { error: 'the direct channel is starting', retry: true }); }
    // `off`: this box has none at all (the page stops asking for a long while); otherwise it isn't usable just now.
    if (!dataUrl) return json(res, 404, { error: 'no direct channel on this box', off: dataChannel.mode === 'off' });
    if (req.headers['x-ccc'] !== '1') return json(res, 403, { error: 'missing x-ccc header' });
    const host = String(req.headers.host ?? '');
    const sid = pub ? cookie(req, SESSION_COOKIE) : undefined;
    const grant: Grant = {
      pub, host, origin: String(req.headers.origin ?? `http://${host}`),
      ...(pub ? { cookie: `${SESSION_COOKIE}=${sid}` } : { authorization: `Bearer ${secrets.token}` }),
      sessionHash: pub && sid ? sessionHash(sid) : null,
    };
    if (pub && !grant.sessionHash) return json(res, 401, { error: 'login required' });
    res.setHeader('cache-control', 'no-store');
    return json(res, 200, { ...tickets.issue(grant), url: dataUrl, proto: DIRECT_PROTO });
  }
  if (cfg.dataPort && dataChannel.mode !== 'off') {
    // Plain HTTP here is only the ACME challenge (forwarded from port 80 by the proxy); everything else is 404.
    const dataServer = http.createServer((req, res) => {
      const t = req.method === 'GET' ? /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]{8,200})$/.exec(req.url ?? '')?.[1] : undefined;
      const answer = t ? dataChannel.challenge(t) : null;
      if (answer) { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.end(answer); return; }
      // A preview slot's name (p<n>.<host>): the dev site behind it, for a browser signed in to that preview.
      const slot = previews.slotOf(req.headers.host);
      if (slot) { void previews.http(req, res, slot).catch(() => { if (!res.headersSent) { res.writeHead(502); res.end(); } }); return; }
      res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
    });
    dataServer.on('upgrade', (req, socket: Duplex, head) => {
      const url = new URL(req.url ?? '/', 'http://local');
      const ip = peerIp(req);
      const slot = previews.slotOf(req.headers.host);
      if (slot) {
        if (!throttle.ok(ip)) return refuse(socket, 429, 'Too Many Requests');
        void previews.upgrade(req, socket, head, slot).catch(() => socket.destroy());
        return;
      }
      if (url.pathname !== '/ws' && !url.pathname.endsWith('/ws')) return refuse(socket, 404, 'Not Found');
      if (!throttle.ok(ip)) return refuse(socket, 429, 'Too Many Requests');
      const grant = tickets.take(url.searchParams.get('ticket'));
      if (!grant || req.headers.origin !== grant.origin) return refuse(socket, 401, 'Unauthorized');
      const alive = () => !grant.pub || (!!grant.sessionHash && !!store.checkSession(grant.sessionHash, sessionIdle));
      if (!alive()) return refuse(socket, 401, 'Unauthorized');
      wss.handleUpgrade(req, socket, head, (ws) => {
        const port = grant.pub ? cfg.publicPort! : cfg.port;
        // Uploads: the page's ids (u32) → the box's resume tokens, for this socket. A resumed upload gets a new id.
        const owner = grant.sessionHash ?? 'owner';
        const ups = new Map<number, string>();
        const upDone = (cl: Client, id: number, r: Promise<{ status: number; body: string }>) =>
          void r.then((x) => { ups.delete(id); send(cl, { type: 'up.done', id, status: x.status, body: x.body }); });
        const c = attach(ws, ['control', 'chat', 'term'], false, {
          hello: { proto: DIRECT_PROTO, direct: true, upload: 1 },
          rpc: (cl, f) => { void replay(port, grant, ip, f).then((r) => send(cl, r), () => send(cl, { type: 'rpc.res', id: f.id, status: 0, http: true, error: 'failed' })); },
          bin: (cl, b) => {
            const f = parseUpFrame(b);
            if (!f) return false;
            const token = ups.get(f.id);
            try {
              const at = token ? spools.write(token, owner, f.offset, f.data) : null;
              send(cl, at === null ? { type: 'up.err', id: f.id, status: 410, error: 'no such upload' } : { type: 'up.ack', id: f.id, offset: at });
            } catch (e: any) {
              // A full or unwritable disk: this upload is over (the page tries HTTP); the box carries on.
              console.warn('[upload]', e?.message ?? e);
              if (token) { ups.delete(f.id); spools.remove(token); }
              send(cl, { type: 'up.err', id: f.id, status: 507, error: 'the box could not store the upload' });
            }
            return true;
          },
          up: (cl, m) => {
            const id = Number(m.id) >>> 0;
            try { upFrameJson(cl, m, id); } catch (e: any) {
              console.warn('[upload]', e?.message ?? e);
              send(cl, { type: 'up.err', id, status: 507, error: 'the box could not store the upload' });
            }
          },
        });
        function upFrameJson(cl: Client, m: any, id: number) {
            if (m.type === 'up.cancel' && typeof m.token === 'string') { spools.cancel(m.token, owner); return; }
            if (m.type === 'up.start') {
              const agentId = String(m.agent ?? '');
              if (!mgr.views().some((v) => v.id === agentId)) return send(cl, { type: 'up.err', id, status: 404, error: 'no such agent' });
              const r = spools.start(owner, agentId, { name: String(m.name ?? 'upload').slice(0, 255), ctype: String(m.ctype ?? '').slice(0, 200), size: Number(m.size), key: cleanKey(m.key) ?? undefined }, typeof m.token === 'string' ? m.token : null);
              if ('error' in r) return send(cl, { type: 'up.err', id, status: r.status, error: r.error });
              ups.set(id, r.token);
              send(cl, { type: 'up.ack', id, token: r.token, offset: r.offset });
              if (r.result) upDone(cl, id, r.result);
              return;
            }
            const token = ups.get(id);
            if (!token) return send(cl, { type: 'up.err', id, status: 410, error: 'no such upload' });
            if (m.type === 'up.end') {
              const r = spools.finish(token, owner, (file, meta) =>
                postFile(port, `/api/agents/${encodeURIComponent(meta.target)}/upload`, grantHeaders(grant!, ip), file, meta));
              if (!r) return send(cl, { type: 'up.err', id, status: 409, error: 'the upload is not complete' });
              upDone(cl, id, r);
            } else if (m.type === 'up.cancel') { ups.delete(id); spools.cancel(token, owner); }
        }
        // Pushes aren't checked per frame: a session signed out or expired closes its socket within half a minute.
        const watch = setInterval(() => { if (!alive()) { clearInterval(watch); c.ws.close(4401, 'session ended'); } }, 30_000);
        ws.on('close', () => {
          clearInterval(watch);
          // An upload started on this socket that never got a byte: its start's answer may never have reached the
          // page (so it can't resume it). Don't hold its space for the TTL.
          for (const t of ups.values()) if (spools.held(t) === 0) spools.cancel(t, owner);
        });
      });
    });
    dataServer.listen(cfg.dataPort, cfg.dataBind);
    server.on('close', () => { dataServer.close(); dataServer.closeAllConnections(); });
    console.log(`[ccc] direct data channel on ${cfg.dataBind}:${cfg.dataPort} (${dataChannel.mode === 'manual' ? cfg.dataUrl : 'address and certificate worked out by the box'})`);
    dataChannel.start();
    server.on('close', () => dataChannel.stop());
    if (cfg.previewSlots > 0) { previews.start(); server.on('close', () => previews.stop()); }
    if (process.platform === 'linux') { procs.start(); server.on('close', () => procs.stop()); }
  }

  server.listen(cfg.port, cfg.bind);
  if (cfg.publicPort) {
    if (!readAuth() && !store.passkeys().length) console.error('[ccc] public listener NOT started: no login set up yet. Run `ccc totp`, then restart.');
    else if (!publicHosts.size) console.error('[ccc] public listener NOT started: publicHosts is empty in config.json (the Funnel name).');
    else {
      const pubServer = http.createServer(handler(true));
      pubServer.on('upgrade', upgrade(true));
      pubServer.listen(cfg.publicPort, '127.0.0.1');
      server.on('close', () => { pubServer.close(); pubServer.closeAllConnections(); });
      console.log(`[ccc] public listener on 127.0.0.1:${cfg.publicPort} for ${[...publicHosts].join(', ')}`);
    }
  }
  return server;
}
