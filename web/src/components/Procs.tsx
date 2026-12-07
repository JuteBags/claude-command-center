// Processes and previews (proposal-process-manager.md §3 and §5; layout from UI-UX, 7 Dec 2026). One list, shared by
// Monitor (every agent) and an agent's Artifacts tab (that agent's, also while it sleeps): dev servers agents started,
// recorded by CCC, with Open, Pin, Close link and Kill.
// - Phone: a row shows status, name, port, uptime and RAM; Open stays inline; ⋯ (a real 44 px button) opens a strip
//   with the full command, pid, start and folder, then Pin, Close link and Hold to kill (far right). One open at a time.
// - Desktop (≥1024): everything inline, no ⋯.
// - Kill is honest (VISUAL.md rule 5): "Killing…", then the row turns grey with "note left for <agent>"; on failure
//   it says so and the strip stays open.
import { useEffect, useId, useState } from 'react';
import { Check, Clock, Ellipsis, Pin } from 'lucide-react';
import { api } from '../api.ts';
import { getState, toast } from '../store.ts';
import type { AgentNote, ProcInfo } from '../types.ts';
import { HoldButton } from '@/ui/hold-button';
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

/** The list. `agentId`: one agent's (Artifacts tab); none: everyone's (Monitor). */
export function ProcList({ agentId, from, children, hideEmpty }: { agentId?: string; from: string; children?: React.ReactNode; hideEmpty?: boolean }) {
  const [v, setV] = useProcs(agentId);
  const [open, setOpen] = useState<string | null>(null);
  const [showStopped, setShowStopped] = useState(false);
  // A row just killed here stays in place, greyed ("stopped just now · note left for …"), instead of jumping away.
  const [justKilled, setJustKilled] = useState<Set<string>>(() => new Set());
  if (!v) return null;
  const live = v.procs.filter((r) => r.status === 'running' || justKilled.has(r.id)).sort((a, b) => Number(!!b.preview?.pinned) - Number(!!a.preview?.pinned));
  const stopped = v.procs.filter((r) => r.status !== 'running' && !justKilled.has(r.id));
  if (hideEmpty && !v.procs.length) return null;
  const row = (r: ProcInfo) => (
    <ProcRow key={r.id} r={r} own={!!agentId} previews={v.previewsAvailable} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} from={from}
      onKilled={(id) => setJustKilled((k) => new Set(k).add(id))} onKilledData={(id) => setV((s) => s && { ...s, procs: s.procs.map((x) => (x.id === id ? { ...x, status: 'killed', endedAt: Date.now(), endedBy: `the owner from ${from}`, preview: null } : x)) })} />
  );
  return (
    <div className="card mon-table procs">
      {live.map(row)}
      {!agentId ? <OwnerPreviews attached={new Set(v.procs.map((r) => r.preview?.id).filter((x): x is string => !!x))} procIds={new Set(v.procs.map((r) => r.id))} /> : null}
      {!live.length ? <p className="faint small pad">Nothing running. Start a dev server (npm run dev, python -m http.server…) and it shows up here, even after its agent sleeps.</p> : null}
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
    ? [own ? null : r.agentName, `running ${dur(r.uptimeSec ?? 0)}`, mb(r.rssKb), r.preview?.pinned && r.preview.lastUsed ? `last opened ${ago(r.preview.lastUsed)}` : null].filter(Boolean).join(' · ')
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
  const actions = (inline: boolean) => (
    <>
      {canOpen ? (
        <button className={`btn small ${inline ? '' : 'ghost'} pv-btn`} aria-pressed={pinned} disabled={busy === 'pin'} onClick={() => void doPin()} title={pinned ? 'Pinned: never idle-closes. Tap to unpin.' : 'Pin: the link never idle-closes'}>
          <Pin size={15} className={pinned ? 'pr-pin on' : 'pr-pin'} aria-hidden="true" />{inline ? null : pinned ? 'Pinned' : 'Pin'}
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
          <span className="trunc"><b>{r.name.replace(/ :\d+$/, '')}</b>{port ? <span className="faint small num"> :{port}</span> : null}{pinned ? <Pin size={12} className="pr-pin on inline" aria-label="pinned" /> : null}</span>
          <span className="faint small trunc num">{busy === 'kill' ? 'Killing…' : meta}</span>
          <span className="pr-cmd mono trunc" title={r.command}>{r.command}</span>
        </span>
        {canOpen ? (
          <button className="btn small pv-btn" disabled={busy === 'open'} onClick={doOpen} aria-label={`Open ${r.name}`}>{busy === 'open' ? <span className="spin" /> : 'Open'}</button>
        ) : null}
        <span className="pr-inline">{actions(true)}</span>
        <button className="icon-btn pv-x pr-more" aria-expanded={open} aria-controls={strip} aria-label={`More for ${r.name}`} onClick={onToggle}><Ellipsis size={20} strokeWidth={2.25} aria-hidden /></button>
      </div>
      <div className="pr-strip" id={strip} hidden={!open}>
        <p className="pr-full mono">{r.command}</p>
        <p className="faint small num">pid {r.pid} · started {when(r.startedAt)}{r.cwd ? ` · ${home(r.cwd)}` : ''}</p>
        {running ? (
          <>
            <div className="pr-acts">{actions(false)}</div>
            <p className="faint small">Kill stops it. {agent} gets a note the next time it's messaged.</p>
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

/** Owner-added previews that follow no recorded process ("Preview another port"): Open, Pin, Close link. */
export function OwnerPreviews({ procIds, attached }: { procIds: Set<string>; attached: Set<string> }) {
  const [v] = usePreviews();
  if (!v?.available) return null;
  const mine = v.previews.filter((p) => !attached.has(p.id) && (!p.procId || !procIds.has(p.procId)));
  if (!mine.length) return null;
  return (
    <>
      {mine.map((p) => (
        <div key={p.id} className="pr-row">
          <div className="pr-main">
            <span className="pr-dot s-running" aria-hidden="true" />
            <span className="grow min0 pr-text">
              <span className="trunc"><b>{p.agentName ?? (p.name.startsWith('port ') ? 'Port' : p.name)}</b><span className="faint small num"> :{p.port}</span>{p.pinned ? <Pin size={12} className="pr-pin on inline" aria-label="pinned" /> : null}</span>
              <span className="faint small trunc">Added by hand · its process isn't recorded</span>
            </span>
            <button className="btn small pv-btn" onClick={() => void openIn(async () => p.id)}>Open</button>
            <button className="btn small ghost pv-btn" aria-pressed={!!p.pinned} onClick={() => void api.pinPreview(p.id, !p.pinned).catch(() => {})} title={p.pinned ? 'Unpin' : 'Pin: never idle-closes'}><Pin size={15} className={p.pinned ? 'pr-pin on' : 'pr-pin'} aria-hidden="true" /></button>
            <button className="btn small ghost pv-btn" onClick={() => void api.closePreview(p.id).catch(() => {})}>Close link</button>
          </div>
        </div>
      ))}
    </>
  );
}

function demoProcs(agentId?: string): { previewsAvailable: boolean; procs: ProcInfo[] } {
  const now = Date.now();
  const all: ProcInfo[] = [
    { id: 'd1', agentId: 'a1', agentName: 'ludo-web', pid: 41822, command: 'node /home/demo/ludo/node_modules/vite/bin/vite.js --port 5173', cwd: '/home/demo/ludo', ports: [5173], name: 'vite :5173', startedAt: now - 3 * 86400_000, status: 'running', endedAt: null, endedBy: null, rssKb: 412_000, uptimeSec: 3 * 86400, preview: { id: 'demo', slot: 1, pinned: true, port: 5173 } },
    { id: 'd2', agentId: 'a2', agentName: 'kernels', pid: 6230, command: 'python3 -m http.server 8080 --directory out', cwd: '/home/demo/kernels', ports: [8080], name: 'python -m http.server :8080', startedAt: now - 4 * 3600_000, status: 'running', endedAt: null, endedBy: null, rssKb: 21_000, uptimeSec: 4 * 3600, preview: null },
    { id: 'd3', agentId: 'a1', agentName: 'ludo-web', pid: 39001, command: 'node server.js --port 8790', cwd: '/home/demo/ludo', ports: [8790], name: 'server :8790', startedAt: now - 9 * 3600_000, status: 'killed', endedAt: now - 2 * 3600_000, endedBy: 'the owner from Monitor', rssKb: 0, uptimeSec: null, preview: null },
  ];
  return { previewsAvailable: true, procs: all.filter((r) => !agentId || r.agentId === agentId) };
}

/** An agent's Artifacts tab: its processes and previews, also while it sleeps. Nothing when it never started one. */
export function AgentProcs({ agentId }: { agentId: string }) {
  const [v] = useProcs(agentId);
  if (!v?.procs.length) return null;
  return (
    <section className="arts-procs" aria-labelledby={`h-procs-${agentId}`}>
      <h2 id={`h-procs-${agentId}`} className="sec-h">Processes and previews</h2>
      <ProcList agentId={agentId} from="the Artifacts tab" />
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

/** A centred event line in the chat (UI-UX): "Note for ag-hx: … · queued", or "· delivered 18:40". Never amber. */
export function NoteRow({ n, agent }: { n: AgentNote; agent: string }) {
  const t = (x: number) => new Date(x).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  // The agent gets the whole text (command, pid); the owner sees the short form: "vite :5173 stopped by you from Monitor at 18:05 IST".
  const text = n.text.replace(/ \(`[^`]*`, pid \d+\)/, '').replace(/^(.*?) was stopped by the owner/, '$1 stopped by you').replace(/\.$/, '');
  return (
    <div className={`note-row${n.deliveredAt ? ' is-delivered' : ''}`} role="note" title={n.text}>
      <span className="note-text">{n.deliveredAt ? <Check size={14} aria-hidden="true" /> : <Clock size={14} aria-hidden="true" />}Note for {agent}: {text}</span>
      <span className="note-chip">{n.deliveredAt ? `delivered ${t(n.deliveredAt)}` : 'queued · goes with its next message'}</span>
    </div>
  );
}

/** The owner's message without the notes CCC typed in front of it (they show as their own "delivered" rows). */
export function stripNotes(text: string): string {
  const m = /^(While you were asleep|Since your last message):\n(- .*\n)+\n/.exec(text);
  return m ? text.slice(m[0].length) : text;
}
