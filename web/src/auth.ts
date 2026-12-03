// Sign-in on the PUBLIC address (Tailscale Funnel): a passkey (fingerprint / screen lock) first, a 6-digit
// authenticator code (or a recovery code) as the fallback. On the private address (localhost / SSH tunnel)
// the owner-token link is used instead and none of this applies: authStatus() then returns null.
import { clearAttachments } from './attachments.ts';
import { clearCache } from './store.ts';
import { startAuthentication, startRegistration, browserSupportsWebAuthn } from '@simplewebauthn/browser';

export interface AuthStatus {
  signedIn: boolean;
  how: 'code' | 'passkey' | null;
  /** How many passkeys are enrolled on the box. */
  passkeys: number;
  /** Code sign-in is set up (`ccc totp`). */
  code: boolean;
  /** Signed in: may add a passkey (after a fresh proof). */
  canAddPasskey: boolean;
  /** Until when sensitive actions are allowed without re-confirming (ms epoch), or null. */
  freshUntil?: number | null;
}

export interface Passkey { id: string; name: string; device?: string | null; createdAt: number; lastUsed: number | null; lastIp?: string | null; synced: boolean; current?: boolean }

export class AuthError extends Error { status: number; constructor(s: number, m: string) { super(m); this.status = s; } }

async function post<T = any>(path: string, body: unknown = {}): Promise<T> {
  const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-ccc': '1' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new AuthError(r.status, j?.error ?? `HTTP ${r.status}`);
  return j as T;
}

/** Null on the private listener (token login), otherwise the public sign-in state. */
export async function authStatus(): Promise<AuthStatus | null> {
  const r = await fetch('/api/auth/status', { credentials: 'same-origin' });
  if (r.status === 404 || r.status === 401) return null;
  if (!r.ok) return null;
  return r.json();
}

export const passkeysSupported = () => typeof window !== 'undefined' && window.isSecureContext && browserSupportsWebAuthn();

/** Fingerprint / screen-lock sign-in. Throws AuthError (401 not accepted, 429/423 slowed down) or a DOMException if cancelled. */
export async function signInWithPasskey(): Promise<void> {
  const options = await post('/api/auth/passkey/login-options');
  const response = await startAuthentication({ optionsJSON: options });
  await post('/api/auth/passkey/login', { response });
}

/** 6-digit authenticator code, or a recovery code like "k7qm-2xvd-9hpt". */
export async function signInWithCode(code: string): Promise<void> {
  await post('/api/login', { code: code.trim() });
}

export async function signOut(): Promise<void> {
  // The chats kept on this device go first (#27), before the page reloads.
  await Promise.race([Promise.all([clearCache(), clearAttachments()]), new Promise((r) => setTimeout(r, 1500))]);
  await post('/api/logout');
}

/** Add this device's passkey. Only after signing in with a code. `name` e.g. "Pixel" or "Laptop". */
export async function addPasskey(name: string): Promise<void> {
  const options = await post('/api/auth/passkey/register-options');
  const response = await startRegistration({ optionsJSON: options });
  await post('/api/auth/passkey/register', { response, name });
}

export async function listPasskeys(): Promise<Passkey[]> {
  const r = await fetch('/api/auth/passkeys', { credentials: 'same-origin' });
  if (!r.ok) throw new AuthError(r.status, 'could not list passkeys');
  return r.json();
}

export const removePasskey = (id: string) => post('/api/auth/passkeys', { action: 'delete', id });

/** A short default name for the passkey from this device. */
export function deviceName(): string {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'Android phone';
  if (/iPhone|iPad/i.test(ua)) return 'iPhone';
  if (/Windows/i.test(ua)) return 'Windows laptop';
  if (/Mac OS/i.test(ua)) return 'Mac';
  return 'This device';
}

// ---------- sensitive actions: devices, sessions ----------
// Adding / renaming / removing a passkey and ending sessions need a FRESH proof: this session signed in, or
// re-confirmed, within 5 minutes (AuthStatus.freshUntil). Otherwise these calls fail with AuthError 403 and
// `reauth: true`: ask for a fingerprint (reauthWithPasskey) or a code (reauthWithCode), then retry.

export interface SessionInfo {
  id: string; current: boolean; how: 'code' | 'passkey'; passkey: string | null; device: string; ua: string | null;
  ip: string | null; createdAt: number; lastSeen: number; expiresAt: number;
}

export async function reauthWithPasskey(): Promise<void> {
  const options = await post('/api/auth/passkey/login-options');
  const response = await startAuthentication({ optionsJSON: options });
  await post('/api/auth/passkey/reauth', { response });
}

export async function reauthWithCode(code: string): Promise<void> {
  await post('/api/auth/reauth', { code: code.trim() });
}

export const renamePasskey = (id: string, name: string) => post('/api/auth/passkeys', { action: 'rename', id, name });

export async function listSessions(): Promise<SessionInfo[]> {
  const r = await fetch('/api/auth/sessions', { credentials: 'same-origin' });
  if (!r.ok) throw new AuthError(r.status, 'could not list sessions');
  return r.json();
}

export const revokeSession = (id: string) => post<{ ended: number }>('/api/auth/sessions', { action: 'revoke', id });
export const revokeOtherSessions = () => post<{ ended: number }>('/api/auth/sessions', { action: 'revoke-others' });

/** True when a failed call only needs a fresh proof (then retry). */
export const needsReauth = (e: unknown) => e instanceof AuthError && e.status === 403 && /confirm it is you/.test(e.message);
