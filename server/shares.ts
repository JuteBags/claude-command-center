// Public share links for a preview (proposal §6): anyone with the link can open the dev site, for a set time.
//
// A share is a second kind of ticket next to the app's 60 s single-use one:
//   - a long random token in the link (/__ccc/share/<token>), stored as its sha256 plus the raw value (Copy link);
//     it can be used many times until it expires;
//   - opening it sets a cookie bound to the *share*, not to a CCC session: `<shareId>.<exp>.<hmac>`, signed with a
//     key kept in the DB, so it survives a restart. The signature also covers the slot, the preview and the password
//     hash, so a new share, another slot or a changed password all turn old cookies away;
//   - every request and WebSocket is checked against the share: still there, not expired, the preview still open.
// 30-day links need a password (owner decision, 7 Dec 2026); the visitor types it once on a gate page.
//
// Also here: the per-IP token bucket for visitors and the access log (requests and distinct IPs, hourly buckets).
import crypto from 'node:crypto';

export const SHARE_COOKIE = '__Host-ccc_pvs';
export const SHARE_PATH = '/__ccc/share/';
export const SHARE_DAYS = [1, 3, 7, 30] as const;
export type ShareDays = (typeof SHARE_DAYS)[number];
/** Links longer than this need a password. */
export const PASSWORD_ABOVE_DAYS = 7;
export const PASSWORD_MIN = 8;

export interface Share {
  id: string;
  previewId: string;
  /** The raw token (for Copy link) and its hash (for lookups). Never sent in a list view. */
  token: string;
  tokenHash: string;
  days: ShareDays;
  createdAt: number;
  expiresAt: number;
  /** scrypt$<salt>$<hash>, or null: no password. */
  passHash: string | null;
  by: string;
}

/** What the app may see of a share. */
export interface ShareView { days: number; createdAt: number; expiresAt: number; password: boolean; visits: { requests: number; ips: number } }

/** An agent asked for its preview to be made public (a card for the owner; it can't do it itself). */
export interface ShareAsk { previewId: string; by: string; days: ShareDays; why: string; at: number }

export const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const newToken = () => crypto.randomBytes(24).toString('base64url');

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw.normalize('NFC'), salt, 32);
  return `scrypt$${salt.toString('base64url')}$${h.toString('base64url')}`;
}
export function checkPassword(pw: string, stored: string): boolean {
  const [kind, s, h] = stored.split('$');
  if (kind !== 'scrypt' || !s || !h) return false;
  const want = Buffer.from(h, 'base64url');
  const got = crypto.scryptSync(pw.normalize('NFC'), Buffer.from(s, 'base64url'), want.length);
  return crypto.timingSafeEqual(got, want);
}

/** The share cookie's value: valid only for this share, slot and password, until `exp`. */
export function signCookie(key: Buffer, s: Share, slot: number, exp: number): string {
  return `${s.id}.${exp}.${mac(key, s, slot, exp)}`;
}
export function checkCookie(key: Buffer, value: string | undefined, s: Share | undefined, slot: number, now: number): boolean {
  if (!value || !s) return false;
  const [id, e, m] = value.split('.');
  const exp = Number(e);
  if (id !== s.id || !Number.isFinite(exp) || exp < now || s.expiresAt < now || !m) return false;
  const want = Buffer.from(mac(key, s, slot, exp)), got = Buffer.from(m);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
function mac(key: Buffer, s: Share, slot: number, exp: number): string {
  return crypto.createHmac('sha256', key).update(`${slot}|${s.previewId}|${s.id}|${exp}|${s.passHash ?? ''}`).digest('base64url');
}

/**
 * Per-IP token bucket: a burst (a dev server's first page load can ask for hundreds of modules at once), then a
 * steady rate. Default: 300 at once, refilled at 30 a second.
 */
export class Bucket {
  private b = new Map<string, { tokens: number; at: number }>();
  private burst: number; private perSec: number; private now: () => number;
  constructor(burst = 300, perSec = 30, now: () => number = Date.now) { this.burst = burst; this.perSec = perSec; this.now = now; }
  take(ip: string): boolean {
    const t = this.now();
    const s = this.b.get(ip) ?? { tokens: this.burst, at: t };
    s.tokens = Math.min(this.burst, s.tokens + ((t - s.at) / 1000) * this.perSec);
    s.at = t;
    const ok = s.tokens >= 1;
    if (ok) s.tokens -= 1;
    this.b.set(ip, s);
    if (this.b.size > 10_000) for (const [k, v] of this.b) if (t - v.at > 60_000) this.b.delete(k);
    return ok;
  }
}

/** Password tries on the gate: a few per IP and share, then a wait. */
export class Tries {
  private m = new Map<string, number[]>();
  private max: number; private windowMs: number; private now: () => number;
  constructor(max = 8, windowMs = 15 * 60_000, now: () => number = Date.now) { this.max = max; this.windowMs = windowMs; this.now = now; }
  blocked(k: string): boolean { return this.recent(k).length >= this.max; }
  fail(k: string) { const r = this.recent(k); r.push(this.now()); this.m.set(k, r); if (this.m.size > 5000) this.m.clear(); }
  ok(k: string) { this.m.delete(k); }
  private recent(k: string) { const t = this.now(); return (this.m.get(k) ?? []).filter((x) => t - x < this.windowMs); }
}

/** Visitor requests per preview, in hourly buckets: requests and distinct IPs over the last 24 h. */
export interface HitBucket { hour: number; n: number; ips: string[] }
export class AccessLog {
  dirty = false;
  data: Record<string, HitBucket[]>; private now: () => number;
  constructor(data: Record<string, HitBucket[]> = {}, now: () => number = Date.now) { this.data = data; this.now = now; }
  hit(previewId: string, ip: string) {
    const hour = Math.floor(this.now() / 3600_000);
    const list = (this.data[previewId] ??= []);
    let b = list[list.length - 1];
    if (!b || b.hour !== hour) { b = { hour, n: 0, ips: [] }; list.push(b); while (list.length > 25) list.shift(); }
    b.n++;
    if (b.ips.length < 2000 && !b.ips.includes(ip)) b.ips.push(ip);
    this.dirty = true;
  }
  last24h(previewId: string): { requests: number; ips: number } {
    const from = Math.floor(this.now() / 3600_000) - 23;
    const bs = (this.data[previewId] ?? []).filter((b) => b.hour >= from);
    return { requests: bs.reduce((a, b) => a + b.n, 0), ips: new Set(bs.flatMap((b) => b.ips)).size };
  }
  forget(previewId: string) { if (this.data[previewId]) { delete this.data[previewId]; this.dirty = true; } }
}

/** "Sat 14 Dec, 6:05 PM IST" (CCC_TZ, default Asia/Kolkata). */
export function expiryText(t: number): string {
  const tz = process.env.CCC_TZ || 'Asia/Kolkata';
  const d = new Date(t).toLocaleString('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  return `${d.replace(/ (am|pm)$/i, (m) => m.toUpperCase())}${tz === 'Asia/Kolkata' ? ' IST' : ''}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const PAGE_CSS = `:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:max(24px,env(safe-area-inset-top)) max(20px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left));background:#050506 radial-gradient(85% 38% at 50% -4%,rgba(255,255,255,.13),transparent) no-repeat;color:#F3F2EE;font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:100%;max-width:360px;padding:28px;border-radius:18px;background:rgba(30,32,36,.92);box-shadow:inset 0 1px 0 rgba(255,255,255,.11),0 24px 60px rgba(0,0,0,.55)}
h1{margin:0 0 6px;font-size:20px;font-weight:680;overflow-wrap:anywhere}.c{margin:0 0 20px;font-size:13px;color:#B4B5B9}
label{display:block;font-size:14px;color:#B4B5B9;margin-bottom:8px}.pw{position:relative}
input{width:100%;height:48px;padding:0 64px 0 14px;border:0;border-radius:12px;background:rgba(0,0,0,.4);color:inherit;font:inherit;font-size:16px;box-shadow:inset 0 0 0 1px rgba(255,255,255,.14)}
input:focus-visible,button:focus-visible{outline:2px solid #EEEAE2;outline-offset:2px}
.eye{position:absolute;right:2px;top:2px;height:44px;min-width:58px;border:0;border-radius:10px;background:transparent;color:#B4B5B9;font:inherit;font-size:14px}
.go{margin-top:16px;width:100%;height:44px;border:0;border-radius:14px;background:#EEEAE2;color:#0A0A0B;font:inherit;font-weight:600}
.go:disabled{opacity:.45}.err{margin:10px 0 0;color:#FF9C8F;font-size:14px}`;

/** The 30-day gate: the site's name (the visitor doesn't know CCC), a password, Open. One tiny inline script (show/hide). */
export function gatePage(o: { name: string; action: string; error?: string; blocked?: boolean; until: string; nonce: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>${esc(o.name)}</title><style>${PAGE_CSS}</style></head><body><main>
<h1>${esc(o.name)}</h1><p class="c">Shared privately · enter the password you were given</p>
<form method="post" action="${esc(o.action)}"><label for="pw">Password</label>
<div class="pw"><input id="pw" name="password" type="password" autocomplete="current-password" enterkeyhint="go" required ${o.blocked ? 'disabled' : 'autofocus'}${o.error ? ' aria-invalid="true" aria-describedby="e"' : ''}>
<button class="eye" type="button" aria-controls="pw" aria-pressed="false" ${o.blocked ? 'disabled' : ''}>Show</button></div>
${o.blocked ? `<p class="err" id="e" role="alert">Too many tries. Try again in 15 minutes.</p>` : o.error ? `<p class="err" id="e" role="alert">${esc(o.error)}</p>` : ''}
<button class="go" type="submit" ${o.blocked ? 'disabled' : ''}>Open</button></form>
<p class="c" style="margin:16px 0 0">Once you're in, this browser stays signed in until ${esc(o.until)}.</p>
</main><script nonce="${o.nonce}">document.querySelector('.eye').onclick=function(){var i=document.getElementById('pw'),s=i.type==='password';i.type=s?'text':'password';this.textContent=s?'Hide':'Show';this.setAttribute('aria-pressed',String(s));i.focus()}</script></body></html>`;
}

/** A link that no longer works, in the same card: expired, or turned off. */
export function gonePage(why: 'expired' | 'revoked'): string {
  const [h, p] = why === 'expired' ? ['This link has expired', 'Ask whoever shared it for a new one.'] : ['This link is no longer shared', 'Ask whoever shared it if you still need it.'];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>${h}</title>
<style>${PAGE_CSS}</style></head><body><main><h1>${h}</h1><p class="c" style="margin:0">${p}</p></main></body></html>`;
}

/** Headers for those pages: nothing from elsewhere, never framed, never cached, no referrer. */
export function pageHeaders(nonce?: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; ${nonce ? `script-src 'nonce-${nonce}'; ` : ''}form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  };
}
