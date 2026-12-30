// Settings → Usage: what Claude's /usage shows (the plan's limits), with the pace against the clock, and where the
// tokens went on this machine in the last 7 days. The second part is counted from chats here: an estimate, never a
// share of the plan.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { useStore } from '../store.ts';
import type { ClaudeUsage } from '../types.ts';
import { useTick } from '../util.ts';
import { count, pace, within } from '@/ui/usage-math';
import { ListSkeleton } from '@/ui/skeleton';
import { Avatar } from './Avatar.tsx';
import { Icon } from './Icon.tsx';
import { limitTone } from './Usage.tsx';

type Limit = ClaudeUsage['limits'][number];
let kept: ClaudeUsage | null = null;

const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const moment = (t: number) => (new Date(t).toDateString() === new Date().toDateString() ? clock(t) : `${new Date(t).toLocaleDateString(undefined, { weekday: 'long' })}, ${clock(t)}`);
const nameOf = (l: Limit) => (l.kind === 'session' ? 'This session' : l.kind === 'weekly_all' ? 'This week' : l.label);
const modelName = (id: string) => { const m = /(opus|sonnet|haiku|fable)/i.exec(id)?.[1]; return m ? m[0].toUpperCase() + m.slice(1).toLowerCase() : id; };

/** The box's own word on a limit counts too, when it is graver than the number. */
const toneOf = (pct: number, severity: string | null) => limitTone(Math.max(pct, severity === 'critical' ? 95 : severity === 'warning' ? 80 : 0));

export function UsageSection() {
  const [u, setU] = useState<ClaudeUsage | null>(kept);
  const [failed, setFailed] = useState(false), [busy, setBusy] = useState(false);
  const alive = useRef(true), going = useRef(false);
  const live = useStore((s) => s.conn === 'live');
  useTick(60_000);
  const load = useCallback(async () => {
    if (going.current) return;
    going.current = true; setBusy(true);
    try { kept = await api.claudeUsage(); if (alive.current) { setU(kept); setFailed(false); } }
    catch { if (alive.current) setFailed(true); }
    finally { going.current = false; if (alive.current) setBusy(false); }
  }, []);
  useEffect(() => { alive.current = true; if (live) void load(); return () => { alive.current = false; }; }, [live, load]);
  const known = useFallback(), limits = u && u.plan !== false ? u.limits : known;
  const out = useStore((s) => s.signin?.state === 'out');
  return (
    <section aria-labelledby="h-usage">
      <h2 id="h-usage" className="sec-h">Usage</h2>
      <div className="us">
        {limits.length ? <div className="us-limits">{limits.map((l) => <LimitCard key={`${l.kind}${l.label}`} l={l} big={l.kind === 'session'} />)}</div>
          : u?.plan === false ? <div className="card"><p>{out ? 'Sign in to Claude to see your plan’s limits.' : 'Couldn’t read your plan’s limits just now.'}</p>{out ? <a className="btn" href="#/settings/claude">Sign in</a> : null}</div>
          : u ? <p className="card muted">No plan limits to show. A Console account pays per use.</p> : failed ? null : <ListSkeleton rows={3} label="Reading your usage" />}
        {limits.some((l) => pace(l, Date.now())) ? <p className="faint small us-key"><i aria-hidden="true" />The line on each bar is how much of the time has gone by.</p> : null}
        <div className="us-asof">
          <span className="faint small">{failed ? (u ? `Couldn’t refresh. From ${moment(u.at)}` : 'Couldn’t read the details from the machine.') : u ? `As of ${moment(u.at)}` : 'Reading the details…'}{u?.extra ? `. Extra usage is ${u.extra.enabled ? 'on' : 'off'}.` : ''}</span>
          <button className="link-btn" disabled={busy} onClick={() => void load()}>{busy ? <span className="spin" /> : <Icon name="refresh" size={15} />}Refresh</button>
        </div>
        {u ? <Week u={u} /> : null}
      </div>
    </section>
  );
}

/** Before the details arrive (or if they can't), what the app already knows. */
function useFallback(): Limit[] {
  const l = useStore((s) => s.limits), out: Limit[] = [];
  if (l?.fiveHour) out.push({ kind: 'session', label: '', severity: null, ...l.fiveHour });
  if (l?.week) out.push({ kind: 'weekly_all', label: '', severity: null, ...l.week });
  return out;
}

function LimitCard({ l, big }: { l: Limit; big: boolean }) {
  const now = Date.now(), over = !!l.resetsAt && l.resetsAt <= now;
  const pct = over ? 0 : Math.max(0, Math.min(100, Math.round(l.pct)));
  const p = over ? null : pace(l, now);
  const when = over ? 'Has reset since' : l.resetsAt ? `Resets ${within(l.resetsAt - now)}, ${big ? 'at ' : ''}${moment(l.resetsAt)}` : pct === 0 ? 'Not started' : '';
  const say = over ? '' : pct >= 100 ? 'Limit reached. Agents wait until it resets.'
    : p?.fullAt ? `At this pace it runs out ${within(p.fullAt - now)}, before it resets.`
    : p ? 'At this pace it lasts until it resets.' : '';
  return (
    <article className={`card us-limit ${toneOf(pct, over ? null : l.severity)}${big ? ' big' : ''}`}>
      <div className="us-top"><h3>{nameOf(l)}</h3><span className="us-pct num">{pct}<small>%</small></span></div>
      <div className="us-bar" role="meter" aria-label={`${nameOf(l)}: used`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span className="us-fill" style={{ width: `${pct}%` }} />
        {p ? <i className="us-tick" style={{ left: `${p.gone}%` }} title={`${Math.round(p.gone)}% of the time has gone by`} /> : null}
      </div>
      <p className="us-when">{when}</p>
      {say ? <p className={`us-say${pct >= 100 || p?.fullAt ? ' need' : ''}`}>{say}</p> : null}
    </article>
  );
}

function Week({ u }: { u: ClaudeUsage }) {
  const agents = useStore((s) => s.agents);
  const [day, setDay] = useState<number | null>(null);
  const total = u.byDay.reduce((n, d) => n + d.tokens, 0);
  if (!total && !u.byAgent.length) return <section><h3 className="sec-h">Last 7 days</h3><p className="card muted">Nothing yet. Tokens show up here once agents have worked.</p></section>;
  const top = Math.max(1, ...u.byDay.map((d) => d.tokens)), most = Math.max(1, ...u.byAgent.map((a) => a.tokens));
  const date = (d: string) => new Date(`${d}T12:00:00`);
  const long = (d: string) => date(d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const sel = day !== null ? u.byDay[day] : null;
  return (
    <>
      <section aria-labelledby="h-week">
        <h3 id="h-week" className="sec-h">Last 7 days on this machine</h3>
        <div className="card">
          <p className="us-total" aria-live="polite"><b className="num">{count(sel ? sel.tokens : total)}</b><span>{sel ? `tokens, ${long(sel.day)}` : 'tokens in all'}</span></p>
          <div className="us-days" role="group" aria-label="Tokens per day" onPointerLeave={(e) => { if (e.pointerType === 'mouse') setDay(null); }}>
            {u.byDay.map((d, i) => (
              <button key={d.day} type="button" className={`us-day${i === day ? ' on' : ''}${day !== null && i !== day ? ' dim' : ''}`} aria-pressed={i === day} aria-label={`${long(d.day)}: ${count(d.tokens)} tokens`}
                onPointerEnter={(e) => { if (e.pointerType === 'mouse') setDay(i); }} onClick={() => setDay(i === day ? null : i)}>
                <span className="us-col"><span style={{ height: `${d.tokens ? Math.max(3, (d.tokens / top) * 100) : 0}%` }} /></span>
                <span className="us-dn">{date(d.day).toLocaleDateString(undefined, { weekday: 'short' })}</span>
              </button>
            ))}
          </div>
        </div>
      </section>
      {u.byAgent.length ? (
        <section aria-labelledby="h-byagent">
          <h3 id="h-byagent" className="sec-h">By agent</h3>
          <div className="wk-list">
            {[...u.byAgent].sort((a, b) => b.tokens - a.tokens).map((a) => {
              const known = a.id ? agents.find((x) => x.id === a.id) : undefined;
              const models = Object.entries(a.models).sort((x, y) => y[1] - x[1]).map(([m, n]) => `${modelName(m)} ${count(n)}`).join(', ');
              const body = <>
                {known ? <Avatar agent={{ id: known.id, status: 'idle', unread: false }} size={30} /> : <span className="us-none" aria-hidden="true"><Icon name="terminal" size={16} /></span>}
                <span className="wk-name"><span className="us-name"><span className="trunc">{known?.name ?? a.name}</span><span className="num">{count(a.tokens)}</span></span>
                  <span className="us-share"><span style={{ width: `${(a.tokens / most) * 100}%` }} /></span><span className="wk-sub trunc">{models}</span></span>
              </>;
              return known ? <a key={a.id} className="wk-row us-agent" href={`#/agent/${known.id}`}>{body}</a> : <div key={a.id ?? a.name} className="wk-row us-agent">{body}</div>;
            })}
          </div>
          <p className="faint small us-note">An estimate, counted from the chats on this machine. Cached text that is read again isn’t counted. It is not a share of your plan’s limit.</p>
        </section>
      ) : null}
    </>
  );
}
