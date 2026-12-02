// Usage, kept quiet: the model and how full the context is (per agent), and the account's 5-hour and weekly
// limits. Green under 50%, amber from 50%, red from 70% (Shaurya's thresholds).
import { useStore } from '../store.ts';
import type { AgentView, Limits } from '../types.ts';

const tone = (p: number) => (p >= 70 ? 'hot' : p >= 50 ? 'warm' : 'cool');
const fmtTokens = (n?: number) => (!n ? '' : n >= 1e6 ? `${n / 1e6}M` : `${Math.round(n / 1e3)}k`);

function resetLabel(t: number | null | undefined) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const days = (t - now.getTime()) / 864e5;
  return days < 6 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** A tiny ring for a percentage. */
export function Ring({ pct, size = 16 }: { pct: number; size?: number }) {
  const r = 6.5, c = 2 * Math.PI * r, p = Math.max(0, Math.min(100, pct));
  return (
    <svg className={`ring-mini ${tone(p)}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={r} className="rm-base" />
      <circle cx="8" cy="8" r={r} className="rm-val" strokeDasharray={`${(p / 100) * c} ${c}`} transform="rotate(-90 8 8)" />
    </svg>
  );
}

/** Agent header chip: "Opus 5.5 · 7%". The title explains it. */
export function AgentStats({ a }: { a: AgentView }) {
  const s = a.stats;
  if (!s) return null;
  const title = `${s.model}${s.modelId ? ` (${s.modelId})` : ''} · context ${Math.round(s.contextPct)}% used${s.contextSize ? ` of ${fmtTokens(s.contextSize)}` : ''}${s.costUsd != null ? ` · $${s.costUsd.toFixed(2)} this session` : ''}`;
  return (
    <span className={`agent-stats ${tone(s.contextPct)}`} title={title} aria-label={title}>
      <Ring pct={s.contextPct} /><span>{s.model}</span><span className="faint">·</span><span className="num">{Math.round(s.contextPct)}%</span>
    </span>
  );
}

/** Two thin meters: 5-hour and weekly plan use. */
export function LimitsBar({ compact }: { compact?: boolean }) {
  const l = useStore((s) => s.limits) as Limits | null;
  if (!l || (!l.fiveHour && !l.week)) return null;
  const rows: [string, { pct: number; resetsAt: number | null } | null][] = [['5h', l.fiveHour], ['wk', l.week]];
  return (
    <div className={`limits ${compact ? 'compact' : ''}`} aria-label="Plan usage">
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <span key={k} className={`limit ${tone(v!.pct)}`} title={`${k === '5h' ? '5-hour' : 'Weekly'} limit: ${Math.round(v!.pct)}% used${v!.resetsAt ? `, resets ${resetLabel(v!.resetsAt)}` : ''}`}>
          <span className="lim-k">{k}</span>
          <span className="lim-bar"><span style={{ width: `${Math.min(100, v!.pct)}%` }} /></span>
          <span className="lim-v num">{Math.round(v!.pct)}%</span>
          {!compact && v!.resetsAt ? <span className="faint small">resets {resetLabel(v!.resetsAt)}</span> : null}
        </span>
      ))}
    </div>
  );
}
