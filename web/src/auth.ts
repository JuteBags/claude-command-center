// Sign-in on the PUBLIC address (Tailscale Funnel): a passkey (fingerprint / screen lock) first, a 6-digit
// authenticator code (or a recovery code) as the fallback. On the private address (localhost / SSH tunnel)
// the owner-token link is used instead and none of this applies: authStatus() then returns null.
import { startAuthentication, startRegistration, browserSupportsWebAuthn } from '@simplewebauthn/browser';

export interface AuthStatus {
  signedIn: boolean;
  how: 'code' | 'passkey' | null;
  /** How many passkeys are enrolled on the box. */
  passkeys: number;
  /** Code sign-in is set up (`ccc totp`). */
  code: boolean;
  /** Only a session opened with a code may add a passkey. */
  canAddPasskey: boolean;
}

export interface Passkey { id: string; name: string; createdAt: number; lastUsed: number | null; synced: boolean }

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
