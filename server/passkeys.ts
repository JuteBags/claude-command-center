// Passkeys (WebAuthn) for the public login: fingerprint / face / screen lock on the phone, Windows Hello on
// the laptop. Password + TOTP stays as the fallback; the private listener (SSH tunnel) is the break-glass.
//
// Enrolment: only from a session opened with an authenticator code (the first sign-in is always a code;
// then "Add fingerprint"). The RP ID is the public host name (the Tailscale Funnel name), so passkeys keep
// working on a new box only if it gets the same name.
import crypto from 'node:crypto';
import type http from 'node:http';
import {
  generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type { Store } from './db.ts';
import { readAuth, type Guard } from './auth.ts';

interface Ctx {
  store: Store;
  guard: Guard;
  readBody: (req: http.IncomingMessage, limit?: number) => Promise<any>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  /** How the request's public session was opened, or null. */
  sessionHow: (req: http.IncomingMessage) => 'code' | 'passkey' | null;
  startSession: (req: http.IncomingMessage, res: http.ServerResponse, how: 'code' | 'passkey', detail?: string) => void;
  hostOf: (req: http.IncomingMessage) => string;
  clientIp: (req: http.IncomingMessage) => string;
}

interface Pending { kind: 'register' | 'login'; expires: number }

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

  /** Returns false when the path isn't one of ours. */
  return async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void | false> {
    const p = url.pathname, m = req.method ?? 'GET';
    const { store, json } = ctx;
    const rpID = ctx.hostOf(req);
    const origin = `https://${rpID}`;

    if (m === 'GET' && p === '/api/auth/status') {
      const how = ctx.sessionHow(req);
      // canAddPasskey: only a session opened with a code may enrol a passkey.
      return json(res, 200, { signedIn: !!how, how, passkeys: store.passkeys().length, code: !!readAuth(), canAddPasskey: how === 'code' });
    }

    if (m === 'POST' && p === '/api/auth/passkey/login-options') {
      const opts = await generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 120_000 });
      remember(opts.challenge, 'login');
      return json(res, 200, opts);
    }

    if (m === 'POST' && p === '/api/auth/passkey/login') {
      const b = await ctx.readBody(req, 20_000);
      const cred = typeof b?.response?.id === 'string' ? store.passkey(b.response.id) : undefined;
      const r = await ctx.guard.run(ctx.clientIp(req), async () => {
        if (!cred) return false;
        try {
          const v = await verifyAuthenticationResponse({
            response: b.response, expectedChallenge: take('login'), expectedOrigin: origin, expectedRPID: rpID,
            requireUserVerification: true,
            credential: { id: cred.id, publicKey: Buffer.from(cred.public_key, 'base64url'), counter: cred.counter, transports: cred.transports ? JSON.parse(cred.transports) : undefined },
          });
          if (!v.verified) return false;
          store.usedPasskey(cred.id, v.authenticationInfo.newCounter);
          return true;
        } catch { return false; }
      }, (ok) => ok);
      if (!r.ok) return json(res, r.status, { error: r.error });
      if (!r.value) {
        store.audit('public', 'login-failed', null, { via: 'passkey', ip: ctx.clientIp(req) });
        return json(res, 401, { error: 'that passkey was not accepted' });
      }
      return ctx.startSession(req, res, 'passkey', cred!.name);
    }

    if (m === 'POST' && p === '/api/auth/passkey/register-options') {
      if (ctx.sessionHow(req) !== 'code') return json(res, 403, { error: 'sign in with your authenticator code first, then add a passkey' });
      const existing = store.passkeys();
      const opts = await generateRegistrationOptions({
        rpName: 'Claude Command Center', rpID, userName: 'owner', userDisplayName: 'CCC owner',
        userID: new TextEncoder().encode('ccc-owner'),
        attestationType: 'none', timeout: 120_000,
        excludeCredentials: existing.map((k) => ({ id: k.id, transports: k.transports ? JSON.parse(k.transports) : undefined })),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      });
      remember(opts.challenge, 'register');
      return json(res, 200, opts);
    }

    if (m === 'POST' && p === '/api/auth/passkey/register') {
      if (ctx.sessionHow(req) !== 'code') return json(res, 403, { error: 'sign in with your authenticator code first, then add a passkey' });
      const b = await ctx.readBody(req, 50_000);
      let v;
      try {
        v = await verifyRegistrationResponse({
          response: b.response, expectedChallenge: take('register'), expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        });
      } catch (e: any) { return json(res, 400, { error: `passkey not saved: ${e?.message ?? e}` }); }
      if (!v.verified) return json(res, 400, { error: 'passkey not saved' });
      const c = v.registrationInfo.credential;
      const name = String(b.name ?? '').trim().slice(0, 40) || `Passkey ${store.passkeys().length + 1}`;
      store.addPasskey({
        id: c.id, name, public_key: Buffer.from(c.publicKey).toString('base64url'), counter: c.counter,
        transports: c.transports ? JSON.stringify(c.transports) : null, backed_up: v.registrationInfo.credentialBackedUp ? 1 : 0, created_at: Date.now(),
      });
      store.audit('owner', 'passkey:add', null, { name, ip: ctx.clientIp(req) });
      return json(res, 200, { ok: true });
    }

    if (p === '/api/auth/passkeys') {
      if (!ctx.sessionHow(req)) return json(res, 401, { error: 'login required' });
      if (m === 'GET') return json(res, 200, store.passkeys().map((k) => ({ id: k.id, name: k.name, createdAt: k.created_at, lastUsed: k.last_used, synced: !!k.backed_up })));
      if (m === 'POST') {
        const b = await ctx.readBody(req, 4096);
        if (b.action === 'delete' && typeof b.id === 'string') {
          const k = store.passkey(b.id);
          if (!k) return json(res, 404, { error: 'no such passkey' });
          store.dropPasskey(k.id);
          store.audit('owner', 'passkey:delete', null, { name: k.name });
          return json(res, 200, { ok: true });
        }
        return json(res, 400, { error: 'action: delete' });
      }
    }
    return false;
  };
}
