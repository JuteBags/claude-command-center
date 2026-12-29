// Processes and previews (proposal-process-manager.md §3 and §5; layout from UI-UX, 7 Dec 2026). One list, shared by
// Monitor (every agent) and an agent's Artifacts tab (that agent's, also while it sleeps): dev servers agents started,
// recorded by CCC, with Open, Pin, Close link and Kill.
// - Phone: a row shows status, name, port, uptime and RAM; Open stays inline; ⋯ (a real 44 px button) opens a strip
//   with the full command, pid, start and folder, then Pin, Close link and Hold to kill (far right). One open at a time.
// - Desktop: the same row and strip, with more room. Stopping is one step away from Open (owner, 29 Dec 2026).
// - Monitor: who it is from and who can open it; a request to make one public links to the Inbox, where it is answered.
// - Kill is honest (VISUAL.md rule 5): "Killing…", then the row turns grey with "note left for <agent>"; on failure
//   it says so and the strip stays open.
import { useEffect, useId, useState } from 'react';
import { Check, ChevronDown, Clock, Ellipsis, Pin } from 'lucide-react';
import { api } from '../api.ts';
import { getState, toast } from '../store.ts';
import type { AgentNote, PreviewInfo, ProcInfo, ShareAsk } from '../types.ts';
import { HoldButton } from '@/ui/hold-button';
import { publicFor } from '@/ui/page-lines';
import { istClock, PublicMark, ShareAskCard, ShareControl } from './Share.tsx';
import { Icon } from './Icon.tsx';
import { openIn, usePreviews } from './Previews.tsx';

export function useProcs(agentId?: string) {
  const [v, setV] = useState<{ previewsAvailable: boolean; procs: ProcInfo[] } | null>(null);
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try { const r = getState().demo ? demoProcs(agentId) : await api.procs(agentId); if (alive) setV(r); }
      catch { if (alive) setV((s) => s ?? { previewsAvailable: false, procs: [] }); }
    };
    const tick = async () => { if (document.visibilityState === 'visible') await load(); if (alive) timer = setTimeout(tick, 10_000); };
    const on = () => void load();
    window.addEventListener('ccc:procs', on);
    void tick();
    return () => { alive = false; if (timer) clearTimeout(timer); window.removeEventListener('ccc:procs', on); };
  }, [agentId]);
  return [v, setV] as const;
}

/** "3 d", "4 h", "12 min", "40 s". */
export function dur(sec: number): string {
  return sec >= 86400 ? `${Math.floor(sec / 86400)} d` : sec >= 3600 ? `${Math.floor(sec / 3600)} h` : sec >= 60 ? `${Math.floor(sec / 60)} min` : `${sec} s`;
}
const mb = (kb: number) => (kb >= 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : `${Math.max(1, Math.round(kb / 1024))} MB`);
const when = (t: number) => new Date(t).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const home = (p: string | null) => (p ? p.replace(/^\/home\/[^/]+/, '~') : '');

/** Pinned first, then public, then the rest. */
const rank = (r: ProcInfo) => (r.preview?.pinned ? 2 : 0) + (r.preview?.share ? 1 : 0);

/** The list. `agentId`: one agent's (Artifacts tab); none: everyone's (Monitor). */
export function ProcList({ agentId, from, children, hideEmpty }: { agentId?: string; from: string; children?: React.ReactNode; hideEmpty?: boolean }) {
  const [v, setV] = useProcs(agentId);
  const [open, setOpen] = useState<string | null>(null);
  const [showStopped, setShowStopped] = useState(false);
  // A row just killed here stays in place, greyed ("stopped just now · note left for …"), instead of jumping away.
  const [justKilled, setJustKilled] = useState<Set<string>>(() => new Set());
  if (!v) return null;
  const live = v.procs.filter((r) => r.status === 'running' || justKilled.has(r.id)).sort((a, b) => rank(b) - rank(a));
  const stopped = v.procs.filter((r) => r.status !== 'running' && !justKilled.has(r.id));
  if (hideEmpty && !v.procs.length) return null;
  const nothing = <p className="faint small pad">Nothing running. Start a dev server (npm run dev, python -m http.server…) and it shows up here, even after its agent sleeps.</p>;
  const row = (r: ProcInfo) => (
    <ProcRow key={r.id} r={r} own={!!agentId} previews={v.previewsAvailable} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} from={from}
      onKilled={(id) => setJustKilled((k) => new Set(k).add(id))} onKilledData={(id) => setV((s) => s && { ...s, procs: s.procs.map((x) => (x.id === id ? { ...x, status: 'killed', endedAt: Date.now(), endedBy: `the owner from ${from}`, preview: null } : x)) })} />
  );
  return (
    <div className="card mon-table procs">
      {live.map(row)}
      {!agentId ? <OwnerPreviews attached={new Set(v.procs.map((r) => r.preview?.id).filter((x): x is string => !!x))} procIds={new Set(v.procs.map((r) => r.id))} empty={live.length ? null : nothing} /> : null}
      {agentId && !live.length ? nothing : null}
      {stopped.length ? (
        <>
          <button className="pr-group" aria-expanded={showStopped} onClick={() => setShowStopped(!showStopped)}>
            Stopped <span className="num">({stopped.length})</span><Icon name={showStopped ? 'up' : 'down'} size={15} />
          </button>
          {showStopped ? stopped.map(row) : null}
        </>
      ) : null}
      {children}
    </div>
  );
}

function ProcRow({ r, own, previews, open, onToggle, from, onKilled, onKilledData }: {
  r: ProcInfo; own: boolean; previews: boolean; open: boolean; onToggle: () => void; from: string; onKilled: (id: string) => void; onKilledData: (id: string) => void;
}) {
  const strip = useId();
  const [busy, setBusy] = useState<'' | 'open' | 'pin' | 'close' | 'kill'>('');
  const [err, setErr] = useState('');
  const running = r.status === 'running';
  const port = r.preview?.port ?? r.ports[0];
  const agent = r.agentName ?? 'its agent';
  const meta = running
    // Monitor (all agents) leads with the agent, so a narrow row never cuts it; its own Artifacts tab leaves it out.
    // RAM is its own span: below a 360 px list it is dropped (CSS), never cut mid-number.
    ? !own ? <>{r.preview?.share ? `${publicFor(r.preview.share.expiresAt)}, ` : ''}from {agent}{r.preview?.share ? '' : port && previews ? ', only you' : `, running ${dur(r.uptimeSec ?? 0)}`}</> : <>{`running ${dur(r.uptimeSec ?? 0)}`}<span className="pr-ram"> · {mb(r.rssKb)}</span>{r.preview?.pinned && r.preview.lastUsed ? ` · last opened ${ago(r.preview.lastUsed)}` : ''}</>
    : r.status === 'killed'
      ? `stopped ${ago(r.endedAt)} · note left for ${agent}`
      : `exited ${ago(r.endedAt)} · note left for ${agent}`;
  const doOpen = () => { setBusy('open'); void openIn(async () => (r.preview ? r.preview.id : getState().demo ? 'demo' : (await api.addPreview({ agent: r.agentId, port })).id)).finally(() => setBusy('')); };
  const doPin = async () => {
    setBusy('pin');
    try {
      if (getState().demo) return;
      if (r.preview) await api.pinPreview(r.preview.id, !r.preview.pinned);
      else await api.addPreview({ agent: r.agentId, port, pinned: true });
    } catch { /* toasted */ } finally { setBusy(''); }
  };
  const doClose = async () => { if (!r.preview) return; setBusy('close'); try { if (!getState().demo) await api.closePreview(r.preview.id); } catch { /* toasted */ } finally { setBusy(''); } };
  const doKill = async () => {
    setBusy('kill'); setErr('');
    try {
      if (!getState().demo) await api.killProc(r.id, from);
      onKilled(r.id); onKilledData(r.id);
      toast(`Killed ${r.name}`);
    } catch (e: any) {
      setErr(e?.status === 409 && /already/.test(e?.message ?? '') ? `${e.message}.` : `Kill didn't reach the box. It's still running.${e?.message ? ` (${e.message})` : ''}`);
    } finally { setBusy(''); }
  };
  const canOpen = running && previews && !!port;
  const pinned = !!r.preview?.pinned;
  const actions = (
    <>
      {canOpen ? (
        <button className="btn small ghost pv-btn" aria-pressed={pinned} disabled={busy === 'pin'} onClick={() => void doPin()} title={pinned ? 'Pinned: never idle-closes. Tap to unpin.' : 'Pin: the link never idle-closes'}>
          <Pin size={15} className={pinned ? 'pr-pin on' : 'pr-pin'} aria-hidden="true" />{pinned ? 'Pinned' : 'Pin'}
        </button>
      ) : null}
      {r.preview ? <button className="btn small ghost pv-btn" disabled={busy === 'close'} onClick={() => void doClose()}>Close link</button> : null}
      {running ? (
        <HoldButton className="btn small pr-kill" label={`Hold to kill ${r.name}, started by ${agent}`} onConfirm={() => void doKill()} disabled={busy === 'kill'}>
          {busy === 'kill' ? <><span className="spin" />Killing…</> : 'Hold to kill'}
        </HoldButton>
      ) : null}
    </>
  );
  return (
    <div className={`pr-row${running ? '' : ' is-stopped'}${open ? ' is-open' : ''}`}>
      <div className="pr-main">
        <span className={`pr-dot s-${r.status}`} aria-hidden="true" />
        <span className="grow min0 pr-text" onClick={onToggle}>
          <span className="pr-title"><b title={r.name}>{r.name.replace(/ :\d+$/, '')}</b>{port ? <span className="pr-port faint small num">:{port}</span> : null}{pinned ? <Pin size={12} className="pr-pin on inline" aria-label="pinned" /> : null}</span>
          <span className="faint small trunc num">{busy === 'kill' ? 'Killing…' : <>{own && running && r.preview?.share ? <PublicMark share={r.preview.share} /> : null}{meta}</>}</span>
        </span>
        {canOpen ? (
          <button className="btn small pv-btn" disabled={busy === 'open'} onClick={doOpen} aria-label={`Open ${r.name}`}>{busy === 'open' ? <span className="spin" /> : 'Open'}</button>
        ) : null}
        <button className="icon-btn pv-x pr-more" aria-expanded={open} aria-controls={strip} aria-label={`More for ${r.name}`} onClick={onToggle}><Ellipsis size={20} strokeWidth={2.25} aria-hidden /></button>
      </div>
      {running && r.preview?.ask ? (own ? <ShareAskCard ask={r.preview.ask} /> : <AskLink ask={r.preview.ask} />) : null}
      <div className="pr-strip" id={strip} hidden={!open}>
        <p className="pr-full mono">{r.command}</p>
        <p className="faint small num">pid {r.pid} · started {when(r.startedAt)}{running && !own ? ` · running ${dur(r.uptimeSec ?? 0)} · ${mb(r.rssKb)}` : ''}{r.preview?.pinned && r.preview.lastUsed && !own ? ` · last opened ${ago(r.preview.lastUsed)}` : ''}{r.cwd ? ` · ${home(r.cwd)}` : ''}</p>
        {running ? (
          <>
            {canOpen ? (
              <ShareControl previewId={r.preview?.id ?? null} name={r.name} share={r.preview?.share}
                ensurePreview={async () => (await api.addPreview({ agent: r.agentId, port })).id} />
            ) : null}
            <div className="pr-acts">{actions}</div>
            <p className="faint small">Kill stops it{r.preview?.share ? ' and turns its public link off' : ''}. {agent} gets a note the next time it's messaged.</p>
          </>
        ) : r.endedBy ? <p className="faint small">Stopped by {r.endedBy}.</p> : <p className="faint small">It exited by itself: first seen gone at {r.endedAt ? new Date(r.endedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'the last check'} (CCC didn't stop it).</p>}
        {err ? <p className="pr-err small" role="alert">{err} <button className="link-btn" onClick={() => void doKill()}>Try again</button></p> : null}
      </div>
      {err && !open ? <p className="pr-err small pad" role="alert">{err}</p> : null}
    </div>
  );
}

function ago(t: number | null): string {
  if (!t) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 45 ? 'just now' : `${dur(s)} ago`;
}

/** Owner-added previews that follow no recorded process ("Preview another port"): the same row as a process
 *  (name and subtitle full width, Open plus ⋯), with Public, Pin and Close link in the strip. No Kill: CCC has no pid. */
export function OwnerPreviews({ procIds, attached, empty = null }: { procIds: Set<string>; attached: Set<string>; empty?: React.ReactNode }) {
  const [v] = usePreviews();
  const [open, setOpen] = useState<string | null>(null);
  if (!v?.available) return <>{empty}</>;
  const mine = v.previews.filter((p) => !attached.has(p.id) && (!p.procId || !procIds.has(p.procId)));
  if (!mine.length) return <>{empty}</>;
  return <>{mine.map((p) => <OwnerRow key={p.id} p={p} ask={v.asks?.find((a) => a.previewId === p.id) ?? null} open={open === p.id} onToggle={() => setOpen(open === p.id ? null : p.id)} />)}</>;
}

/** In Monitor a request to go public is a line that leads to the Inbox, where every decision is made. */
const AskLink = ({ ask }: { ask: ShareAsk }) => <a className="pr-ask" href="#/inbox" title={ask.why}>Asks to go public. Answer in Inbox</a>;

function OwnerRow({ p, ask, open, onToggle }: { p: PreviewInfo; ask: ShareAsk | null; open: boolean; onToggle: () => void }) {
  const strip = useId();
  const title = p.agentName ?? (p.name.startsWith('port ') ? 'Port' : p.name);
  const pin = () => void api.pinPreview(p.id, !p.pinned).catch(() => {});
  const close = () => void api.closePreview(p.id).catch(() => {});
  return (
    <div className={`pr-row${open ? ' is-open' : ''}`}>
      <div className="pr-main">
        <span className="pr-dot s-running" aria-hidden="true" />
        <span className="grow min0 pr-text" onClick={onToggle}>
          <span className="pr-title"><b title={p.name}>{title}</b><span className="pr-port faint small num">:{p.port}</span>{p.pinned ? <Pin size={12} className="pr-pin on inline" aria-label="pinned" /> : null}</span>
          <span className="faint small trunc">{p.share ? `${publicFor(p.share.expiresAt)}, added by you` : 'added by you, only you'}</span>
        </span>
        <button className="btn small pv-btn" onClick={() => void openIn(async () => p.id)} aria-label={`Open ${p.name}`}>Open</button>
        <button className="icon-btn pv-x pr-more" aria-expanded={open} aria-controls={strip} aria-label={`More for ${p.name}`} onClick={onToggle}><Ellipsis size={20} strokeWidth={2.25} aria-hidden /></button>
      </div>
      {ask ? <AskLink ask={ask} /> : null}
      <div className="pr-strip" id={strip} hidden={!open}>
        <p className="faint small">Added by hand: CCC didn't record the process behind port {p.port}, so it can't stop it. Closing the link leaves the process running.{p.lastUsed ? ` Last opened ${ago(p.lastUsed)}.` : ''}</p>
        <ShareControl previewId={p.id} name={p.name} share={p.share} ensurePreview={async () => p.id} />
        <div className="pr-acts">
          <button className="btn small ghost pv-btn" aria-pressed={!!p.pinned} onClick={pin}><Pin size={15} className={p.pinned ? 'pr-pin on' : 'pr-pin'} aria-hidden="true" />{p.pinned ? 'Pinned' : 'Pin'}</button>
          <button className="btn small ghost pv-btn" onClick={close}>Close link</button>
        </div>
      </div>
    </div>
  );
}

function demoProcs(agentId?: string): { previewsAvailable: boolean; procs: ProcInfo[] } {
  const now = Date.now();
  const all: ProcInfo[] = [
    { id: 'd1', agentId: 'a1', agentName: 'ludo-web', pid: 41822, command: 'node /home/demo/ludo/node_modules/vite/bin/vite.js --port 5173', cwd: '/home/demo/ludo', ports: [5173], name: 'vite :5173', startedAt: now - 3 * 86400_000, status: 'running', endedAt: null, endedBy: null, rssKb: 412_000, uptimeSec: 3 * 86400, preview: { id: 'demo', slot: 1, pinned: true, port: 5173, lastUsed: now - 7200_000, share: { days: 7, createdAt: now - 86400_000, expiresAt: now + 6 * 86400_000 + 3600_000, password: false, visits: { requests: 412, ips: 3 } } } },
    { id: 'd2', agentId: 'a2', agentName: 'kernels', pid: 6230, command: 'python3 -m http.server 8080 --directory out', cwd: '/home/demo/kernels', ports: [8080], name: 'python -m http.server :8080', startedAt: now - 4 * 3600_000, status: 'running', endedAt: null, endedBy: null, rssKb: 21_000, uptimeSec: 4 * 3600, preview: { id: 'demo2', slot: 2, pinned: false, port: 8080, ask: { previewId: 'demo2', by: 'a2', agentName: 'kernels', days: 3, why: 'Show the client the new benchmark charts before Friday’s call, without giving them a CCC login.', at: now - 600_000, name: 'python -m http.server :8080' } } },
    { id: 'd3', agentId: 'a1', agentName: 'ludo-web', pid: 39001, command: 'node server.js --port 8790', cwd: '/home/demo/ludo', ports: [8790], name: 'server :8790', startedAt: now - 9 * 3600_000, status: 'killed', endedAt: now - 2 * 3600_000, endedBy: 'the owner from Monitor', rssKb: 0, uptimeSec: null, preview: null },
  ];
  return { previewsAvailable: true, procs: all.filter((r) => !agentId || r.agentId === agentId) };
}

/** An agent's Artifacts tab: its processes and previews, also while it sleeps. Nothing when it never started one. */
export function AgentProcs({ agentId }: { agentId: string }) {
  const [v] = useProcs(agentId), waiting = useNotes(agentId).filter((n) => !n.deliveredAt);
  if (!v?.procs.length) return null;
  return (
    <section className="arts-procs" aria-labelledby={`h-procs-${agentId}`}>
      <h2 id={`h-procs-${agentId}`} className="sec-h">Processes and previews</h2>
      <ProcList agentId={agentId} from="the Work tab" />
      {waiting.length ? <details className="notes-wait"><summary>Goes along with your next message ({waiting.length})</summary><ul>{waiting.map((n) => <li key={n.id}>{shortNote(n.text)}</li>)}</ul></details> : null}
    </section>
  );
}

/** An agent's notes (a process of its stopped): queued ones, and those delivered in the last day. */
export function useNotes(agentId: string) {
  const [notes, setNotes] = useState<AgentNote[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => { if (!getState().demo) void api.notes(agentId).then((n) => { if (alive) setNotes(n); }).catch(() => {}); };
    const on = (e: Event) => { if ((e as CustomEvent).detail === agentId) load(); };
    window.addEventListener('ccc:notes', on);
    load();
    return () => { alive = false; window.removeEventListener('ccc:notes', on); };
  }, [agentId]);
  return notes;
}

const NOTES = /^(?:While you were asleep|Since your last message):\n((?:- .*\n)+)\n/;
/** The owner's message without the notes CCC typed in front of it. */
export function stripNotes(text: string): string {
  const m = NOTES.exec(text);
  return m ? text.slice(m[0].length) : text;
}
/** What those notes said, in short: "link-test :39159 exited at 17:19 IST". */
export function notesIn(text: string): string[] {
  return (NOTES.exec(text)?.[1] ?? '').split('\n').filter(Boolean).map(shortNote);
}
// The agent gets the whole text (command, pid); the owner sees the short form.
function shortNote(t: string) {
  return t.replace(/^- /, '').replace(/ \(`[^`]*`, pid \d+\)/, '').replace(/^(.*?) was stopped by the owner/, '$1 stopped by you').replace(" (CCC didn't stop it)", '').replace(/ exited at /, ' finished at ').replace(/\.$/, '');
}

/** Routine news about an agent's processes went along with this message: a quiet word beside its time, opened only by who
 *  looks for it. */
export function NotesTab({ text, agentId }: { text: string; agentId: string }) {
  const [open, setOpen] = useState(false);
  const l = notesIn(text);
  if (!l.length) return null;
  return (
    <>
      <button className="notes-tab" onClick={() => setOpen(!open)} aria-expanded={open}>{l.length} background {l.length === 1 ? 'update' : 'updates'}<ChevronDown size={12} aria-hidden="true" /></button>
      {open ? (
        <div className="notes-list">
          <ul>{l.map((t, i) => <li key={i}>{t}</li>)}</ul>
          <a href={`#/agent/${agentId}/work`}>All its processes</a>
        </div>
      ) : null}
    </>
  );
}
