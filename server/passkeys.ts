// Passkeys (WebAuthn) for the public login: fingerprint / face / screen lock on the phone, Windows Hello on
// the laptop. Authenticator codes (TOTP) stay as the fallback; the private listener (SSH tunnel) and the
// box-side CLI (`ccc passkeys`, `ccc sessions`, `ccc totp`) are the break-glass.
//
// Several passkeys (one per device) are fine. Adding, renaming or removing one, and ending sessions, need a
// FRESH proof (a passkey or a code within the last 5 minutes), so an unlocked phone with a long session can't
// quietly enrol someone else's passkey. Every new passkey is announced (push + audit). Removing a passkey ends
// every session opened with it. The RP ID is the public host name (the Tailscale Funnel name), so passkeys keep
// working on a new box only if it gets the same name.
import type http from 'node:http';
import {
  generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type { SessionRow, Store } from './db.ts';
import { readAuth, sessionHash, type Guard } from './auth.ts';

interface Ctx {
  store: Store;
  guard: Guard;
  readBody: (req: http.IncomingMessage, limit?: number) => Promise<any>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  session: (req: http.IncomingMessage) => SessionRow | null;
  /** Did this session prove itself (sign-in or re-check) in the last few minutes? */
  fresh: (req: http.IncomingMessage) => boolean;
  startSession: (req: http.IncomingMessage, res: http.ServerResponse, how: 'code' | 'passkey', detail?: string, passkeyId?: string | null) => void;
  hostOf: (req: http.IncomingMessage) => string;
  clientIp: (req: http.IncomingMessage) => string;
  /** Tell the owner (push) about a security event. */
  notify: (title: string, body: string) => void;
}

interface Pending { kind: 'register' | 'login'; expires: number }

/** "Android phone" / "Windows laptop" … from a user agent. */
export function deviceFromUA(ua: string): string {
  if (/Android/i.test(ua)) return 'Android phone';
  if (/iPhone|iPad/i.test(ua)) return 'iPhone or iPad';
  if (/Windows/i.test(ua)) return 'Windows computer';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'Mac';
  if (/Linux/i.test(ua)) return 'Linux computer';
  return 'Unknown device';
}

/** A session as the owner sees it (the id is a prefix of its hash, enough to revoke it). */
export function sessionView(s: SessionRow, currentHash: string | null, passkeyName: (id: string) => string | null) {
  return {
    id: s.id_hash.slice(0, 16), current: s.id_hash === currentHash, how: s.how,
    passkey: s.passkey_id ? passkeyName(s.passkey_id) : null, device: deviceFromUA(s.ua ?? ''), ua: s.ua,
    ip: s.ip, createdAt: s.created_at, lastSeen: s.last_seen, expiresAt: s.expires_at,
  };
}

export function passkeyHandler(ctx: Ctx) {
  // Outstanding challenges: one use each, 5 minutes, capped so nobody can fill memory.
  const pending = new Map<string, Pending>();
  const remember = (challenge: string, kind: Pending['kind']) => {
    const now = Date.now();
    for (const [k, v] of pending) if (v.expires < now) pending.delete(k);
    if (pending.size >= 50) pending.delete(pending.keys().next().value!);
    pending.set(challenge, { kind, expires: now + 5 * 60_000 });
  };
  const take = (kind: Pending['kind']) => (challenge: string) => {
    const p = pending.get(challenge);
    pending.delete(challenge);
    return !!p && p.kind === kind && p.expires > Date.now();
  };
  const STALE = { error: 'confirm it is you first (fingerprint or code)', reauth: true };

  /** Verify a passkey assertion. Returns the passkey row, or null. */
  async function verifyAssertion(req: http.IncomingMessage, response: any, rpID: string) {
    const cred = typeof response?.id === 'string' ? ctx.store.passkey(response.id) : undefined;
    const r = await ctx.guard.run(ctx.clientIp(req), async () => {
      if (!cred) return false;
      try {
        const v = await verifyAuthenticationResponse({
          response, expectedChallenge: take('login'), expectedOrigin: `https://${rpID}`, expectedRPID: rpID, requireUserVerification: true,
          credential: { id: cred.id, publicKey: Buffer.from(cred.public_key, 'base64url'), counter: cred.counter, transports: cred.transports ? JSON.parse(cred.transports) : undefined },
        });
        if (!v.verified) return false;
        ctx.store.usedPasskey(cred.id, v.authenticationInfo.newCounter, ctx.clientIp(req));
        return true;
      } catch { return false; }
    }, (ok) => ok);
    return { r, cred };
  }

  /** Returns false when the path isn't one of ours. */
  return async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void | false> {
    const p = url.pathname, m = req.method ?? 'GET';
    const { store, json } = ctx;
    const rpID = ctx.hostOf(req);
    const origin = `https://${rpID}`;
    const s = ctx.session(req);

    if (m === 'GET' && p === '/api/auth/status') {
      return json(res, 200, {
        signedIn: !!s, how: s?.how ?? null, passkeys: store.passkeys().length, code: !!readAuth(),
        // Sensitive actions (add/remove passkeys, end sessions) need a fresh proof; this says until when.
        freshUntil: s ? s.reauth_at + 5 * 60_000 : null,
        canAddPasskey: !!s,
      });
    }

    if (m === 'POST' && p === '/api/auth/passkey/login-options') {
      const opts = await generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 120_000 });
      remember(opts.challenge, 'login');
      return json(res, 200, opts);
    }

    // Sign in (no session) or re-confirm (signed in) with a passkey. Options come from login-options.
    if (m === 'POST' && (p === '/api/auth/passkey/login' || p === '/api/auth/passkey/reauth')) {
      const b = await ctx.readBody(req, 20_000);
      const { r, cred } = await verifyAssertion(req, b.response, rpID);
      if (!r.ok) return json(res, r.status, { error: r.error });
      if (!r.value) {
        store.audit('public', p.endsWith('reauth') ? 'reauth-failed' : 'login-failed', null, { via: 'passkey', ip: ctx.clientIp(req) });
        return json(res, 401, { error: 'that passkey was not accepted' });
      }
      if (p.endsWith('reauth')) {
        if (!s) return json(res, 401, { error: 'login required' });
        store.reauthSession(s.id_hash);
        return json(res, 200, { ok: true, freshUntil: Date.now() + 5 * 60_000 });
      }
      return ctx.startSession(req, res, 'passkey', cred!.name, cred!.id);
    }

    if (m === 'POST' && p === '/api/auth/passkey/register-options') {
      if (!s) return json(res, 401, { error: 'login required' });
      if (!ctx.fresh(req)) return json(res, 403, STALE);
      const existing = store.passkeys();
      const opts = await generateRegistrationOptions({
        rpName: 'CCC', rpID, userName: 'owner', userDisplayName: 'CCC owner',
        userID: new TextEncoder().encode('ccc-owner'),
        attestationType: 'none', timeout: 120_000,
        excludeCredentials: existing.map((k) => ({ id: k.id, transports: k.transports ? JSON.parse(k.transports) : undefined })),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      });
      remember(opts.challenge, 'register');
      return json(res, 200, opts);
    }

    if (m === 'POST' && p === '/api/auth/passkey/register') {
      if (!s) return json(res, 401, { error: 'login required' });
      if (!ctx.fresh(req)) return json(res, 403, STALE);
      const b = await ctx.readBody(req, 50_000);
      let v;
      try {
        v = await verifyRegistrationResponse({
          response: b.response, expectedChallenge: take('register'), expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        });
      } catch (e: any) { return json(res, 400, { error: `passkey not saved: ${e?.message ?? e}` }); }
      if (!v.verified) return json(res, 400, { error: 'passkey not saved' });
      const c = v.registrationInfo.credential;
      const device = deviceFromUA(String(req.headers['user-agent'] ?? ''));
      const name = String(b.name ?? '').trim().slice(0, 40) || `${device} ${store.passkeys().length + 1}`;
      store.addPasskey({
        id: c.id, name, public_key: Buffer.from(c.publicKey).toString('base64url'), counter: c.counter, device,
        transports: c.transports ? JSON.stringify(c.transports) : null, backed_up: v.registrationInfo.credentialBackedUp ? 1 : 0, created_at: Date.now(),
      });
      store.audit('owner', 'passkey:add', null, { name, device, ip: ctx.clientIp(req) });
      // Announced every time: the defence against a passkey being added quietly.
      ctx.notify('New passkey added', `"${name}" (${device}) from ${ctx.clientIp(req)}. If this wasn't you, remove it in Settings or run \`ccc passkeys rm\` on the box.`);
      return json(res, 200, { ok: true });
    }

    if (p === '/api/auth/passkeys') {
      if (!s) return json(res, 401, { error: 'login required' });
      if (m === 'GET') {
        return json(res, 200, store.passkeys().map((k) => ({
          id: k.id, name: k.name, device: k.device, createdAt: k.created_at, lastUsed: k.last_used, lastIp: k.last_ip,
          synced: !!k.backed_up, current: s.passkey_id === k.id,
        })));
      }
      if (m === 'POST') {
        const b = await ctx.readBody(req, 4096);
        if (!ctx.fresh(req)) return json(res, 403, STALE);
        const k = typeof b.id === 'string' ? store.passkey(b.id) : undefined;
        if (!k) return json(res, 404, { error: 'no such passkey' });
        if (b.action === 'rename') {
          const name = String(b.name ?? '').trim().slice(0, 40);
          if (!name) return json(res, 400, { error: 'name required' });
          store.renamePasskey(k.id, name);
          store.audit('owner', 'passkey:rename', null, { from: k.name, to: name });
          return json(res, 200, { ok: true });
        }
        if (b.action === 'delete') {
          // Never remove the last way in: without code sign-in, the last passkey stays.
          if (!readAuth() && store.passkeys().length <= 1) return json(res, 409, { error: 'this is the only way to sign in; set up codes first (ccc totp on the box)' });
          const ended = store.dropPasskey(k.id);
          store.audit('owner', 'passkey:delete', null, { name: k.name, sessionsEnded: ended });
          return json(res, 200, { ok: true, sessionsEnded: ended });
        }
        return json(res, 400, { error: 'action: rename | delete' });
      }
    }

    if (p === '/api/auth/sessions') {
      if (!s) return json(res, 401, { error: 'login required' });
      const names = (id: string) => store.passkey(id)?.name ?? null;
      if (m === 'GET') return json(res, 200, store.sessions().map((x) => sessionView(x, s.id_hash, names)));
      if (m === 'POST') {
        const b = await ctx.readBody(req, 4096);
        if (!ctx.fresh(req)) return json(res, 403, STALE);
        if (b.action === 'revoke-others') {
          const n = store.dropOtherSessions(s.id_hash);
          store.audit('owner', 'sessions:revoke-others', null, { count: n });
          return json(res, 200, { ok: true, ended: n });
        }
        if (b.action === 'revoke' && typeof b.id === 'string') {
          const n = store.dropSessionByPrefix(b.id);
          store.audit('owner', 'session:revoke', null, { id: b.id, count: n });
          return json(res, 200, { ok: true, ended: n });
        }
        return json(res, 400, { error: 'action: revoke {id} | revoke-others' });
      }
    }
    return false;
  };
}

/** For tests/CLI symmetry: the cookie hash of a session id. */
export const hashOfSession = sessionHash;
