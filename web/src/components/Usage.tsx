// Usage: the model and how full the context is (per agent), and the account's 5-hour and weekly limits.
// Context: green under 50%, amber from 50%, red from 70%. Plan limits (5h, wk) are coloured by value at every
// level (owner, 4 Dec 2026): blue under 20%, green to 40%, amber to 60%, red from 60%.
// Numbers are stored server-side and can be old: older than 15 min they dim and say "as of 14:20"; a window
// whose reset time has passed shows "reset" (its old % no longer applies); a sleeping agent's stats are grey.
import { useStore } from '../store.ts';
import type { AgentView, Limits } from '../types.ts';
import { useTick } from '../util.ts';

const tone = (p: number) => (p >= 70 ? 'hot' : p >= 50 ? 'warm' : 'cool');
/** Plan limits (5h, wk): one colour per band, from the state tokens (working, done, needs, failed). */
export const limitTone = (p: number) => (p >= 60 ? 'lv-red' : p >= 40 ? 'lv-amber' : p >= 20 ? 'lv-green' : 'lv-blue');
const fmtTokens = (n?: number) => (!n ? '' : n >= 1e6 ? `${n / 1e6}M` : `${Math.round(n / 1e3)}k`);
const STALE_MS = 15 * 60_000;
const clockOf = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
/** "14:20" today, "Tue 14:20" this week, else "Dec 1". */
function asOf(t: number) {
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return clockOf(t);
  if (now.getTime() - t < 6 * 864e5) return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${clockOf(t)}`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function resetLabel(t: number | null | undefined) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return clockOf(t);
  const days = (t - now.getTime()) / 864e5;
  return days < 6 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** A tiny ring for a percentage. */
export function Ring({ pct, size = 16, tint }: { pct: number; size?: number; tint?: string }) {
  const r = 6.5, c = 2 * Math.PI * r, p = Math.max(0, Math.min(100, pct));
  return (
    <svg className={`ring-mini ${tint ?? tone(p)}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={r} className="rm-base" />
      <circle cx="8" cy="8" r={r} className="rm-val" strokeDasharray={`${(p / 100) * c} ${c}`} transform="rotate(-90 8 8)" />
    </svg>
  );
}

/** Agent header chip: "Opus 5.5 · 7%". Asleep or old: greyed, with "last seen". */
export function AgentStats({ a }: { a: AgentView }) {
  useTick(60_000);
  const s = a.stats;
  if (!s) return null;
  const old = a.status === 'closed' || Date.now() - s.at > STALE_MS;
  const title = `${s.model}${s.modelId ? ` (${s.modelId})` : ''} · context ${Math.round(s.contextPct)}% used${s.contextSize ? ` of ${fmtTokens(s.contextSize)}` : ''}${s.costUsd != null ? ` · $${s.costUsd.toFixed(2)} this session` : ''}${old ? ` · last seen ${asOf(s.at)}` : ''}`;
  return (
    <span className={`agent-stats ${old ? 'stale' : tone(s.contextPct)}`} title={title} aria-label={title}>
      <Ring pct={s.contextPct} /><span>{s.model}</span><span className="faint">·</span><span className="num">{Math.round(s.contextPct)}%</span>
      {old ? <span className="faint small">· last seen {asOf(s.at)}</span> : null}
    </span>
  );
}

/** Two thin meters: 5-hour and weekly plan use. */
export function LimitsBar({ compact }: { compact?: boolean }) {
  useTick(60_000);
  const l = useStore((s) => s.limits) as Limits | null;
  if (!l || (!l.fiveHour && !l.week)) return null;
  const now = Date.now();
  const stale = now - l.at > STALE_MS;
  const rows: [string, { pct: number; resetsAt: number | null } | null][] = [['5h', l.fiveHour], ['wk', l.week]];
  return (
    <div className={`limits ${compact ? 'compact' : ''} ${stale ? 'stale' : ''}`} aria-label="Plan usage">
      {rows.filter(([, v]) => v).map(([k, v]) => {
        const reset = !!v!.resetsAt && v!.resetsAt < now;
        const name = k === '5h' ? '5-hour' : 'Weekly';
        const title = reset ? `${name} limit: reset since ${asOf(l.at)}` : `${name} limit: ${Math.round(v!.pct)}% used${v!.resetsAt ? `, resets ${resetLabel(v!.resetsAt)}` : ''}${stale ? ` · as of ${asOf(l.at)}` : ''}`;
        return (
          compact ? (
            // Top bar: a small ring per window, arc and label in the band's colour; the number from amber (40%+).
            <span key={k} className={`limit lim-ring ${reset ? 'is-reset' : limitTone(v!.pct)}`} title={title} aria-label={title}>
              <Ring pct={reset ? 0 : v!.pct} size={18} tint={reset ? 'is-reset' : limitTone(v!.pct)} />
              <span className="lim-k">{k}</span>
              {!reset && v!.pct >= 40 ? <span className="lim-v num">{Math.round(v!.pct)}%</span> : null}
            </span>
          ) :
          <span key={k} className={`limit ${reset ? 'is-reset' : limitTone(v!.pct)}`} title={title} aria-label={title}>
            <span className="lim-k">{k}</span>
            <span className="lim-bar"><span style={{ width: `${reset ? 0 : Math.min(100, v!.pct)}%` }} /></span>
            <span className="lim-v num">{reset ? 'reset' : `${Math.round(v!.pct)}%`}</span>
            {!compact && !reset && v!.resetsAt ? <span className="faint small">resets {resetLabel(v!.resetsAt)}</span> : null}
          </span>
        );
      })}
      {!compact && stale ? <span className="faint small lim-asof">as of {asOf(l.at)}</span> : null}
    </div>
  );
}
