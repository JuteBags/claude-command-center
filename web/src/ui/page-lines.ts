// The sentence under a page's name (owner, 29 Dec 2026): the name never changes, this line says how things are.
import { word } from './deck-order.ts';

/** Agents: "Six awake, two asleep." */
export function agentsLine(awake: number, asleep: number): string {
  if (!awake && !asleep) return '';
  if (!awake) return `${word(asleep)} asleep.`;
  // Words for small numbers, digits for both once either is large: never "10 awake, six asleep".
  const say = awake > 9 || asleep > 9 ? String : word;
  return `${say(awake)} awake${asleep ? `, ${say(asleep).toLowerCase()} asleep` : ''}.`;
}

interface Host { cpuPct: number; memUsed: number; memTotal: number; disks: { path: string; free: number; total: number }[]; gpus: { memUsed: number; memTotal: number }[]; health: { name: string; ok: boolean }[] }
/** A service's name without its port: "grafana :3000" → "grafana". */
export const serviceName = (n: string) => n.replace(/\s*:\d+$/, '');
const list = (a: string[]) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

/** Monitor: what is off or nearly full, else that all is well. A busy GPU is normal work, so it is never news. */
export function monitorLine(h: Host | null): string {
  if (!h) return '';
  const down = h.health.filter((s) => !s.ok).map((s) => serviceName(s.name));
  const full = [
    ...(h.memTotal && h.memUsed / h.memTotal >= 0.95 ? ['Memory'] : []),
    ...h.disks.filter((d) => d.total && (d.total - d.free) / d.total >= 0.95).map((d) => (d.path === '/' ? 'The main disk' : `Disk ${d.path}`)),
  ];
  const off = down.length ? `${list(down)} ${down.length > 1 ? 'aren’t' : 'isn’t'} answering.` : '';
  const tight = full.length ? `${list(full)} ${full.length > 1 ? 'are' : 'is'} almost full.` : '';
  if (off && !tight) return `${off} The machine itself is fine.`;
  return [off, tight].filter(Boolean).join(' ') || 'Everything is running well.';
}

/** How long a public link has left: "public for 6 more days". */
export function publicFor(expiresAt: number, now = Date.now()): string {
  const h = Math.max(0, (expiresAt - now) / 3600_000);
  if (h < 1) return 'public for under an hour';
  const n = h >= 48 ? Math.floor(h / 24) : Math.floor(h);
  return `public for ${n} more ${h >= 48 ? 'days' : n === 1 ? 'hour' : 'hours'}`;
}
