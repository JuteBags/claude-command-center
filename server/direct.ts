// Direct data channel (#29): one WebSocket straight to the box for everything live, so a phone skips Tailscale
// Funnel's slow relays. Funnel keeps serving the app and the sign-in, and hands the page a short, single-use ticket;
// the page opens wss://<dataUrl>?ticket=… with it.
//
// The socket carries what /ws carries (control, chat and term frames) plus API calls as request/response frames.
// Each API frame is replayed as a real HTTP request on loopback, to the listener the ticket came from, with that
// session's own credentials. So a call over the socket has exactly the rights and checks it has over Funnel
// (revocation, idle expiry, fresh-sign-in for sensitive actions), and nothing here re-implements a route.
import crypto from 'node:crypto';
import http from 'node:http';
import type { Duplex } from 'node:stream';

/** Bumped when the frames change: a page cached by its service worker that speaks another version uses Funnel. */
export const DIRECT_PROTO = 1;
const TICKET_MS = 60_000;
/** API replies bigger than this, or not JSON/text, are not tunnelled: the page fetches them over HTTP (#29c moves
 *  files to chunked binary frames). One big reply must not sit in front of chat deltas and pongs. */
export const RPC_MAX = 256 * 1024;
/** Never over the socket: signing in and out, and getting tickets, stay on Funnel. */
const RPC_DENY = /^\/api\/(auth\/|login$|logout$|data-ticket$)/;

/** Who a ticket (and the socket opened with it) acts as: the credentials the ticket request carried. */
export interface Grant {
  pub: boolean;
  /** The Host and Origin the ticket was asked from: replayed calls carry them, the socket's Origin must match. */
  host: string;
  origin: string;
  /** Replayed as is: the session cookie (public side) or the owner token (private side). */
  cookie?: string;
  authorization?: string;
  /** The public session this socket belongs to; the socket closes when it ends. */
  sessionHash: string | null;
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export class Tickets {
  private map = new Map<string, { grant: Grant; exp: number }>();
  issue(grant: Grant): { ticket: string; expiresIn: number } {
    const now = Date.now();
    for (const [k, v] of this.map) if (v.exp < now) this.map.delete(k);
    if (this.map.size > 1000) this.map.clear(); // a flood: forget them all rather than grow
    const ticket = crypto.randomBytes(24).toString('base64url');
    this.map.set(sha(ticket), { grant, exp: now + TICKET_MS });
    return { ticket, expiresIn: TICKET_MS / 1000 };
  }
  /** Single use: a ticket is gone once tried, valid or not. */
  take(ticket: string | null): Grant | null {
    if (!ticket) return null;
    const k = sha(ticket), t = this.map.get(k);
    this.map.delete(k);
    return t && t.exp >= Date.now() ? t.grant : null;
  }
}

/** Per-IP limit on socket attempts (a ticket can't be guessed, but each try costs a hash and a handshake). */
export class Throttle {
  private hits = new Map<string, number[]>();
  private max: number; private windowMs: number;
  constructor(max = 30, windowMs = 60_000) { this.max = max; this.windowMs = windowMs; }
  ok(ip: string): boolean {
    const now = Date.now();
    const h = (this.hits.get(ip) ?? []).filter((t) => now - t < this.windowMs);
    h.push(now); this.hits.set(ip, h);
    if (this.hits.size > 5000) this.hits.clear();
    return h.length <= this.max;
  }
}

/** The address of whoever opened the socket: nginx in front (loopback peer) says it in X-Real-IP / X-Forwarded-For. */
export function peerIp(req: http.IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? '';
  const local = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const fwd = local ? String(req.headers['x-real-ip'] ?? req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
  return (fwd || peer).slice(0, 64);
}

export interface RpcFrame { type: 'rpc'; id: number; method: string; path: string; body?: unknown }
export type RpcReply = { type: 'rpc.res'; id: number; status: number; body?: string; ctype?: string } | { type: 'rpc.res'; id: number; status: 0; http: true; error: string };

/** The headers a call replayed for a socket carries: its session's credentials, Host and Origin, and who sent it. */
export function grantHeaders(grant: Grant, ip: string): Record<string, string> {
  const headers: Record<string, string> = { host: grant.host, origin: grant.origin, 'x-forwarded-for': ip, 'x-ccc': '1', 'accept-encoding': 'identity' };
  if (grant.cookie) headers.cookie = grant.cookie;
  if (grant.authorization) headers.authorization = grant.authorization;
  return headers;
}

/**
 * Run one API call for a socket: a loopback HTTP request to `port` (the listener the ticket came from) with the
 * grant's credentials. `http: true` in the reply = do this one over HTTP instead (too big, not JSON, or refused here).
 */
export function replay(port: number, grant: Grant, ip: string, f: RpcFrame): Promise<RpcReply> {
  const id = f.id;
  const method = f.method === 'POST' ? 'POST' : f.method === 'GET' ? 'GET' : null;
  // Normalised the way the HTTP handler will read it (new URL resolves ../ and %-escapes), so the refused routes
  // can't be reached by another spelling, and a path http.request would throw on never gets there.
  let path = '';
  try { const u = new URL(typeof f.path === 'string' ? f.path : '', 'http://local'); if (u.host === 'local') path = u.pathname + u.search; } catch { /* stays empty */ }
  const no = (error: string): Promise<RpcReply> => Promise.resolve({ type: 'rpc.res', id, status: 0, http: true, error });
  if (!method || !path.startsWith('/api/') || RPC_DENY.test(path.split('?')[0])) return no('not over the direct channel');
  const body = method === 'POST' ? Buffer.from(JSON.stringify(f.body ?? {})) : null;
  if (body && body.length > RPC_MAX) return Promise.resolve({ type: 'rpc.res', id, status: 0, http: true, error: 'too big' });
  return new Promise<RpcReply>((resolve) => {
    const headers = grantHeaders(grant, ip);
    if (body) { headers['content-type'] = 'application/json'; headers['content-length'] = String(body.length); }
    let req: http.ClientRequest;
    try {
    req = http.request({ host: '127.0.0.1', port, method, path, headers, timeout: 120_000 }, (res) => {
      const ctype = String(res.headers['content-type'] ?? '');
      if (!/^(application\/json|text\/)/.test(ctype)) { res.destroy(); return resolve({ type: 'rpc.res', id, status: 0, http: true, error: 'not JSON' }); }
      const chunks: Buffer[] = []; let n = 0;
      res.on('data', (c: Buffer) => { n += c.length; if (n > RPC_MAX) { res.destroy(); resolve({ type: 'rpc.res', id, status: 0, http: true, error: 'too big' }); } else chunks.push(c); });
      res.on('end', () => resolve({ type: 'rpc.res', id, status: res.statusCode ?? 500, ctype, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => resolve({ type: 'rpc.res', id, status: 0, http: true, error: 'cut off' }));
    });
    } catch (e: any) { return resolve({ type: 'rpc.res', id, status: 0, http: true, error: String(e?.message ?? e) }); }
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ type: 'rpc.res', id, status: 0, http: true, error: e.message }));
    req.end(body ?? undefined);
  }).catch((e) => ({ type: 'rpc.res' as const, id, status: 0 as const, http: true as const, error: String(e?.message ?? e) }));
}

/** Refuse an upgrade with a status line and close. */
export function refuse(socket: Duplex, code: number, why: string) {
  socket.write(`HTTP/1.1 ${code} ${why}\r\nconnection: close\r\n\r\n`);
  socket.destroy();
}
