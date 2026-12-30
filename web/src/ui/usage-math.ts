// The arithmetic behind Settings → Usage and the commands that open a page. No DOM, so it is tested (web/test).

/** 940 → "940", 48_200 → "48k", 1_240_000 → "1.2M". */
export function count(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1000) return String(Math.round(n));
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  if (n < 999_500_000) { const m = n / 1e6; return `${m < 9.95 ? m.toFixed(1).replace(/\.0$/, '') : Math.round(m)}M`; }
  return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
}

/** "in 2 h 10 min", "in 3 days", "in a minute". */
export function within(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min <= 1) return 'in a minute';
  if (min < 60) return `in ${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 24) return m && h < 10 ? `in ${h} h ${m} min` : `in ${h} h`;
  const d = Math.round(min / 1440);
  return d <= 1 ? 'in a day' : `in ${d} days`;
}

export type LimitKind = 'session' | 'weekly_all' | 'weekly_scoped';
const WINDOW: Record<LimitKind, number> = { session: 5 * 3600e3, weekly_all: 7 * 864e5, weekly_scoped: 7 * 864e5 };
export interface Pace {
  /** How much of the window has gone by, 0..100: the tick on the bar. */
  gone: number;
  /** At the pace so far the limit is reached then (before it resets); null when it lasts. */
  fullAt: number | null;
}
/** How a limit is going against its clock. null when there is nothing to go by: no reset time, a window that has only
 *  just begun (its pace says nothing yet), or one that is over. */
export function pace(l: { kind: LimitKind; pct: number; resetsAt: number | null }, now: number): Pace | null {
  const len = WINDOW[l.kind];
  if (!len || !l.resetsAt || l.resetsAt <= now) return null;
  const gone = len - (l.resetsAt - now);
  if (gone < len * 0.1) return null;
  const at = l.pct > 0 && l.pct < 100 ? now + ((100 - l.pct) * gone) / l.pct : null;
  return { gone: Math.min(100, (gone / len) * 100), fullAt: at !== null && at < l.resetsAt ? at : null };
}

/** Commands CCC has a page for: typed on their own in a chat, they open it and are not sent to Claude. */
const PAGE: Record<string, string> = { login: 'claude', logout: 'claude', config: 'claude', usage: 'usage' };
export function commandPage(text: string): string | null {
  const m = /^\/([a-z]+)$/.exec(text.trim());
  return m && Object.hasOwn(PAGE, m[1]) ? PAGE[m[1]] : null;
}

/** The address of Claude's sign-in page, only if it is a secure web address. */
export function signinHost(url: string | null): string | null {
  try { const u = new URL(url ?? ''); return u.protocol === 'https:' ? u.host : null; } catch { return null; }
}
