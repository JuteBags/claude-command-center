// Plan limits on demand (when the app opens), without any agent running: the same account usage endpoint
// Claude Code's own /usage screen reads, called with the Claude login already on this machine.
// Read-only use of the login: CCC never refreshes or rewrites it (refresh tokens rotate; doing it here could
// sign Claude Code out). If the access token has expired, this returns null and the last known numbers stay.
import fs from 'node:fs';
import path from 'node:path';
import { claudeConfigDir } from './config.ts';
import type { Limits } from './agents.ts';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

function accessToken(): string | null {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(claudeConfigDir(), '.credentials.json'), 'utf8'));
    const o = c?.claudeAiOauth;
    if (!o?.accessToken) return null;
    if (typeof o.expiresAt === 'number' && o.expiresAt < Date.now() + 30_000) return null; // expired: leave it to Claude Code
    return String(o.accessToken);
  } catch { return null; }
}

/** The account's whole usage answer, or null (no login, expired login, network trouble). */
export async function fetchUsage(): Promise<Record<string, any> | null> {
  const token = accessToken();
  if (!token) return null;
  try {
    const r = await fetch(USAGE_URL, {
      headers: { authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'user-agent': 'claude-command-center' },
      signal: AbortSignal.timeout(5000),
    });
    return r.ok ? await r.json() as Record<string, any> : null;
  } catch { return null; }
}

/** Current 5-hour and weekly use, or null. */
export async function fetchLimits(): Promise<Limits | null> {
  const d = await fetchUsage();
  if (!d) return null;
  try {
    const win = (w: any) => {
      const pct = typeof w?.utilization_precise === 'number' ? w.utilization_precise : typeof w?.utilization === 'number' ? w.utilization : null;
      if (pct === null) return null;
      const at = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN;
      return { pct, resetsAt: Number.isNaN(at) ? null : at };
    };
    const lim: Limits = { fiveHour: win(d.five_hour), week: win(d.seven_day), at: Date.now() };
    return lim.fiveHour || lim.week ? lim : null;
  } catch { return null; }
}
