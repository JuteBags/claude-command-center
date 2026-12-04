// Localhost previews: see a dev server an agent started (Vite, Next, a Python http.server…) on the phone.
//
// A separate listener (cfg.previewPort, loopback) that Tailscale Funnel publishes on its own HTTPS port
// (cfg.previewPublicPort, 8443 by default), so a preview never shares CCC's origin. The app asks the main API for a
// signed, expiring link for one port; opening it sets a cookie bound to that port, and every request after that is
// proxied to 127.0.0.1:<port> (or [::1]:<port>), WebSockets included, so hot reload works.
//
// Safety:
//   - only ports a process of this user is listening on, 1024 and up, and never CCC's own (private, public, data,
//     preview) or the 7700–7799 block where CCC test boxes run;
//   - no cookie or a bad/expired one: 403, nothing reaches the dev server;
//   - CCC's cookies are stripped before forwarding (cookies ignore ports), and a dev server can't set ccc* cookies.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { execFile } from 'node:child_process';
import type { Duplex } from 'node:stream';
import type { Config } from './config.ts';

export interface PreviewPort { port: number; addr: string; pid: number | null; process: string; cwd: string | null; agentId: string | null; agentName: string | null }

const COOKIE = 'ccc_pv';
const LIFETIME_S = 12 * 3600;
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'proxy-authenticate']);

/** Ports CCC itself owns: never proxied, whatever is listening there. */
export function deniedPort(cfg: Pick<Config, 'port' | 'publicPort' | 'dataPort' | 'previewPort'>, port: number): boolean {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return true;
  if (port >= 7700 && port <= 7799) return true;
  return [cfg.port, cfg.publicPort, cfg.dataPort, cfg.previewPort].includes(port);
}

/** `ss -ltnpH` lines → listening TCP ports with the owning process (ss shows `users:` only for our own processes). */
export function parseSs(out: string): { port: number; addr: string; pid: number | null; process: string }[] {
  const seen = new Map<number, { port: number; addr: string; pid: number | null; process: string }>();
  for (const line of out.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    const local = cols[3];
    const m = /^(.*):(\d+)$/.exec(local);
    if (!m) continue;
    const addr = m[1].replace(/%\w+$/, ''), port = Number(m[2]);
    // Reachable from this box's loopback: loopback itself or any-address. Tailscale-only or other interfaces are skipped.
    if (!['127.0.0.1', '0.0.0.0', '*', '[::]', '[::1]', '[::ffff:127.0.0.1]'].includes(addr)) continue;
    const u = /users:\(\("([^"]+)",pid=(\d+)/.exec(line);
    if (!u) continue; // not ours (another user's or root's process)
    if (!seen.has(port)) seen.set(port, { port, addr, pid: Number(u[2]), process: u[1] });
  }
  return [...seen.values()].sort((a, b) => a.port - b.port);
}

/** A readable name from the command line: "vite", "next", "python3 http.server"… (ss shows thread names like MainThread). */
export function nameFromArgv(argv: string[]): string | null {
  const base = (x: string) => x.split('/').pop() ?? x;
  if (!argv.length || !argv[0]) return null;
  const exe = base(argv[0]);
  if (/^(node|bun|deno|python[\d.]*)$/.test(exe)) {
    const rest = argv.slice(1).filter((a) => !a.startsWith('-'));
    if (/^python/.test(exe) && argv.includes('-m')) return `${exe} ${argv[argv.indexOf('-m') + 1] ?? ''}`.trim();
    const script = rest[0] ? base(rest[0]).replace(/\.(c|m)?js$/, '') : '';
    return script ? (script === 'cli' || script === 'index' ? base(rest[0].split('/').slice(-3, -2)[0] ?? exe) || exe : script) : exe;
  }
  return exe;
}
function procName(pid: number | null): string | null {
  if (!pid) return null;
  try { return nameFromArgv(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)); } catch { return null; }
}

export function previews(cfg: Config, secret: string) {
  const key = crypto.createHash('sha256').update(`ccc-preview:${secret}`).digest();
  const sign = (port: number, exp: number) => crypto.createHmac('sha256', key).update(`${port}.${exp}`).digest('base64url').slice(0, 27);
  const token = (port: number) => { const exp = Math.floor(Date.now() / 1000) + LIFETIME_S; return `${port}.${exp}.${sign(port, exp)}`; };
  /** The port a token grants, or null when it is malformed, expired, forged or for a port CCC owns. */
  function check(tok: string | undefined | null): number | null {
    const m = /^(\d{4,5})\.(\d{9,11})\.([\w-]{27})$/.exec(tok ?? '');
    if (!m) return null;
    const port = Number(m[1]), exp = Number(m[2]);
    const good = Buffer.from(sign(port, exp)), got = Buffer.from(m[3]);
    if (exp < Date.now() / 1000 || good.length !== got.length || !crypto.timingSafeEqual(good, got)) return null;
    return deniedPort(cfg, port) ? null : port;
  }

  const base = () => (cfg.publicHosts[0] ? `https://${cfg.publicHosts[0]}${cfg.previewPublicPort === 443 ? '' : `:${cfg.previewPublicPort}`}` : null);
  const enabled = () => !!cfg.previewPort && !!base();

  /** Listening ports an agent (or anything of ours) could be serving a preview on, each matched to an agent by folder. */
  async function list(agents: { id: string; name: string; cwd: string }[]): Promise<PreviewPort[]> {
    if (process.platform !== 'linux') return [];
    const out = await new Promise<string>((res) => execFile('ss', ['-ltnpH'], { timeout: 3000 }, (_e, so) => res(String(so ?? ''))));
    const home = os.homedir();
    return parseSs(out).filter((p) => !deniedPort(cfg, p.port)).map((p) => ({ ...p, process: procName(p.pid) ?? p.process }))
      .filter((p) => p.process !== 'claude') // Claude Code's own helper ports (IDE/MCP bridges), not previews
      .map((p) => {
      let cwd: string | null = null;
      try { cwd = p.pid ? fs.readlinkSync(`/proc/${p.pid}/cwd`) : null; } catch { cwd = null; }
      // The agent whose folder holds the server's folder (the deepest match wins; home itself only matches exactly).
      const ag = cwd ? agents.filter((a) => cwd === a.cwd || (a.cwd !== home && cwd.startsWith(a.cwd + '/'))).sort((a, b) => b.cwd.length - a.cwd.length)[0] : undefined;
      return { ...p, cwd: cwd ? cwd.replace(home, '~') : null, agentId: ag?.id ?? null, agentName: ag?.name ?? null };
    });
  }

  /** A link that opens `port` on the phone, valid for 12 hours. */
  function link(port: number): string {
    const b = base();
    if (!cfg.previewPort || !b) throw Object.assign(new Error('previews are off on this box (previewPort / Funnel name not set)'), { status: 409 });
    if (deniedPort(cfg, port)) throw Object.assign(new Error('that port can’t be previewed (it is CCC’s own, or below 1024)'), { status: 403 });
    return `${b}/__ccc_preview/${token(port)}`;
  }

  // ---------- the preview listener ----------
  const cookieOf = (req: http.IncomingMessage) => /(?:^|;\s*)ccc_pv=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  /** The request's own cookies, minus every CCC one (session, owner token, preview grant). */
  const otherCookies = (h: string | undefined) => (h ?? '').split(/;\s*/).filter((c) => c && !/^ccc/i.test(c)).join('; ');
  function upstreamHeaders(req: http.IncomingMessage, port: number): http.OutgoingHttpHeaders {
    const h: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && v !== undefined) h[k] = v;
    const ck = otherCookies(req.headers.cookie);
    if (ck) h.cookie = ck; else delete h.cookie;
    // Dev servers check Host and Origin (Vite's allowedHosts, its WebSocket origin check): make them local.
    h.host = `localhost:${port}`;
    if (h.origin) h.origin = `http://localhost:${port}`;
    h['x-forwarded-proto'] = 'https';
    h['x-forwarded-host'] = req.headers.host ?? '';
    return h;
  }
  const deny = (res: http.ServerResponse, code: number, msg: string) => {
    res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width"><body style="font:16px system-ui;background:#0e0f11;color:#ddd;padding:24px"><p>${msg}</p></body>`);
  };

  function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = req.url ?? '/';
    const grant = /^\/__ccc_preview\/([^/?#]+)/.exec(url);
    if (grant) {
      const port = check(grant[1]);
      if (!port) return deny(res, 403, 'This preview link expired or isn’t valid. Open it again from CCC (Monitor → Previews).');
      const exp = Number(grant[1].split('.')[1]);
      res.writeHead(302, {
        location: '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
        'set-cookie': `${COOKIE}=${grant[1]}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${Math.max(0, exp - Math.floor(Date.now() / 1000))}`,
      });
      return res.end();
    }
    const port = check(cookieOf(req));
    if (!port) return deny(res, 403, 'Open this preview from CCC (Monitor → Previews).');
    forward(req, res, port, '127.0.0.1');
  }

  function forward(req: http.IncomingMessage, res: http.ServerResponse, port: number, host: string) {
    const up = http.request({ host, port, method: req.method, path: req.url, headers: upstreamHeaders(req, port) }, (r) => {
      const h: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k) && v !== undefined) h[k] = v;
      if (h['set-cookie']) h['set-cookie'] = ([] as string[]).concat(h['set-cookie'] as string[]).filter((c) => !/^\s*ccc/i.test(c));
      res.writeHead(r.statusCode ?? 502, r.statusMessage, h);
      r.pipe(res);
    });
    up.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ECONNREFUSED' && host === '127.0.0.1') return forward(req, res, port, '::1');
      if (!res.headersSent) deny(res, 502, `Nothing is answering on port ${port} right now. Is the dev server still running?`);
      else res.destroy();
    });
    req.pipe(up);
  }

  function upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    const port = check(cookieOf(req));
    if (!port) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const h = upstreamHeaders(req, port);
    h.connection = 'Upgrade'; h.upgrade = req.headers.upgrade ?? 'websocket';
    const head1 = [`${req.method} ${req.url} HTTP/1.1`, ...Object.entries(h).flatMap(([k, v]) => ([] as unknown[]).concat(v).map((x) => `${k}: ${x}`)), '', ''].join('\r\n');
    const connect = (host: string) => {
      const up = net.connect(port, host, () => { up.write(head1); if (head.length) up.write(head); up.pipe(socket); socket.pipe(up); });
      up.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'ECONNREFUSED' && host === '127.0.0.1') connect('::1'); else socket.destroy(); });
      socket.on('error', () => up.destroy());
    };
    connect('127.0.0.1');
  }

  function listen(): http.Server | null {
    if (!cfg.previewPort) return null;
    const s = http.createServer(handle);
    s.on('upgrade', upgrade);
    s.listen(cfg.previewPort, '127.0.0.1');
    return s;
  }

  return { enabled, list, link, listen, check, handle, upgrade };
}
