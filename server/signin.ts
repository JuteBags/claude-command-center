// Is Claude Code signed in on this machine? Signed out, every agent's turn fails, and dictation does nothing at all:
// Claude ignores the held key without a word (30 Dec 2026: four notes ended in "Claude did not start recording").
// Read-only: the login file is Claude Code's, CCC never refreshes or rewrites it. Only dates are kept, never a token.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeConfigDir } from './config.ts';

/** `until`: when the sign-in ends by itself (it can also be ended earlier, from the account). */
export interface Signin { state: 'in' | 'out' | 'unknown'; until: number | null }

/** Pure: what the login file says at `now`. No file or no claude.ai login in it: unknown (a keychain, an API key). */
export function signinOf(json: string | null, now: number): Signin {
  let o: any;
  try { o = json === null ? null : JSON.parse(json)?.claudeAiOauth; } catch { o = null; } // half-written: look again later
  if (!o || typeof o !== 'object') return { state: 'unknown', until: null };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const access = num(o.expiresAt), refresh = num(o.refreshTokenExpiresAt);
  // An expired access token is normal: Claude renews it on its next request, while the refresh token lasts.
  const usable = (!!o.accessToken && (access === null || access > now)) || (!!o.refreshToken && (refresh === null || refresh > now));
  return { state: usable ? 'in' : 'out', until: refresh };
}

export class SigninWatch {
  private file = path.join(claudeConfigDir(), '.credentials.json');
  /** The login file (by its time) Claude was refused with, though its dates look fine: signed out from the account. */
  private refused: number | null = null;
  private mtime() { try { return fs.statSync(this.file).mtimeMs; } catch { return null; } }
  /** What the file alone says: certain enough to refuse a voice note on. */
  onFile(now = Date.now()): Signin {
    let raw: string | null = null;
    try { raw = fs.readFileSync(this.file, 'utf8'); } catch { /* none */ }
    const s = signinOf(raw, now);
    return s.state === 'unknown' && this.none(raw) ? { state: 'out', until: null } : s;
  }
  /** Surely no sign-in at all: on Linux it is always in this file (after /logout it is gone), and no key is set instead. */
  private none(raw: string | null): boolean {
    if (process.platform !== 'linux') return false;
    if (raw !== null) try { JSON.parse(raw); } catch { return false; } // being written
    if (['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some((k) => process.env[k])) return false;
    const key = (f: string, k: string) => { try { return !!JSON.parse(fs.readFileSync(f, 'utf8'))?.[k]; } catch { return false; } };
    const home = process.env.CLAUDE_CONFIG_DIR ?? os.homedir();
    return !key(path.join(home, '.claude.json'), 'primaryApiKey') && !key(path.join(claudeConfigDir(), 'settings.json'), 'apiKeyHelper');
  }
  now(): Signin {
    const s = this.onFile();
    if (this.refused !== null && this.refused !== this.mtime()) this.refused = null; // signed in again, or renewed
    return this.refused !== null && s.state === 'in' ? { ...s, state: 'out' } : s;
  }
  /** A turn failed. Was it the sign-in? */
  failed(text: string) { if (/authentication_failed|login expired|sign in again|run \/login/i.test(text)) this.refused = this.mtime(); }
  /** A turn went through: the sign-in works. */
  worked() { this.refused = null; }
}
