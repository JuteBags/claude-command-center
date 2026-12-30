// What /usage shows, for Settings → Usage: the plan's limits as Claude's account reports them, and who used the tokens on
// this machine in the last 7 days (counted from the transcripts, so an estimate: other devices aren't in it).
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { claudeConfigDir } from './config.ts';
import type { Row } from './usage-worker.ts';

export interface UsageLimit { kind: string; label: string; pct: number; resetsAt: number | null; severity: string }
export interface AgentUse { id: string | null; name: string; tokens: number; output: number; models: Record<string, number> }

/** The limits in the account's answer, whatever their number; an older answer has only the two windows. */
export function planLimits(d: any): { limits: UsageLimit[]; extra: { enabled: boolean; reason: string | null } | null } {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const at = (v: unknown) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isNaN(t) ? null : t; };
  const limits: UsageLimit[] = [];
  for (const l of Array.isArray(d?.limits) ? d.limits : []) {
    const pct = num(l?.percent_precise) ?? num(l?.percent); if (pct === null) continue;
    const kind = String(l.kind ?? ''), who = l.scope?.model?.display_name;
    limits.push({ kind, label: kind === 'session' ? '5 hours' : kind === 'weekly_all' ? 'This week' : who ? `${who}, this week` : 'This week, part of the plan', pct, resetsAt: at(l.resets_at), severity: String(l.severity ?? 'normal') });
  }
  if (!limits.length) for (const [k, kind, label] of [['five_hour', 'session', '5 hours'], ['seven_day', 'weekly_all', 'This week']]) {
    const pct = num(d?.[k]?.utilization_precise) ?? num(d?.[k]?.utilization); if (pct !== null) limits.push({ kind, label, pct, resetsAt: at(d[k].resets_at), severity: 'normal' });
  }
  const e = d?.extra_usage;
  return { limits, extra: e && typeof e === 'object' ? { enabled: !!e.is_enabled, reason: typeof e.disabled_reason === 'string' ? e.disabled_reason : null } : null };
}

/** `tz`: the page's minutes from UTC (as Date.getTimezoneOffset gives them), so days are the owner's days. */
export function tally(rows: Row[], agents: { id: string; name: string; session: string; dir: string }[], now: number, tz: number) {
  const bySession = new Map(agents.map((a) => [a.session, a])), dirs = new Map<string, typeof agents>();
  for (const a of agents) dirs.set(a.dir, [...dirs.get(a.dir) ?? [], a]);
  const day = (t: number) => new Date(t - tz * 60_000).toISOString().slice(0, 10);
  const days = Array.from({ length: 7 }, (_, i) => day(now - (6 - i) * 86400e3)), first = days[0];
  const perDay = new Map(days.map((d) => [d, 0])), use = new Map<string | null, AgentUse>();
  for (const r of rows) {
    const d = day(r.at); if (d < first || !perDay.has(d)) continue;
    perDay.set(d, perDay.get(d)! + r.fresh);
    // An agent's earlier sessions (before a /clear) are its own too, when nobody else works in that folder.
    const here = dirs.get(r.dir), a = bySession.get(r.session) ?? (here?.length === 1 ? here[0] : null);
    const u = use.get(a?.id ?? null) ?? { id: a?.id ?? null, name: a?.name ?? 'Other sessions', tokens: 0, output: 0, models: {} };
    u.tokens += r.fresh; u.output += r.output; u.models[r.model] = (u.models[r.model] ?? 0) + r.fresh; use.set(a?.id ?? null, u);
  }
  return { byAgent: [...use.values()].sort((a, b) => b.tokens - a.tokens), byDay: days.map((d) => ({ day: d, tokens: perDay.get(d)! })) };
}
/** Claude's folder name for a project: every character that isn't a letter or digit becomes a dash. */
export const projectDir = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, '-');

let worker: Worker | null = null, counting: Promise<Row[]> | null = null, last: { at: number; rows: Row[] } | null = null;
/** At most one count at a time, and at most one every 30 s. */
export function countTokens(): Promise<Row[]> {
  if (last && Date.now() - last.at < 30_000) return Promise.resolve(last.rows);
  return counting ??= new Promise<Row[]>((resolve) => {
    const done = (rows: Row[]) => { clearTimeout(t); counting = null; w.off('message', got); w.off('error', bad); w.unref(); resolve(rows); };
    const got = (rows: Row[]) => { last = { at: Date.now(), rows }; done(rows); };
    const bad = (e: unknown) => { console.error('[usage]', e); worker = null; done(last?.rows ?? []); };
    const w = worker ??= new Worker(new URL('./usage-worker.ts', import.meta.url));
    const t = setTimeout(() => { void w.terminate(); bad('the count took over 60 s'); }, 60_000);
    w.ref(); w.on('message', got); w.on('error', bad); w.postMessage(path.join(claudeConfigDir(), 'projects'));
  });
}
