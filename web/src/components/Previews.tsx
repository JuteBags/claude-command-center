// Preview links (#30) on the phone: dev sites agents run on the box (Vite, Next, http.server…), each opened on its
// own https origin (p<n>.<box>.sslip.io) behind CCC's sign-in. Lives at the top of Monitor; hidden when the box has
// previews off. Suggestions come from ports an agent's processes listen on; any other port can be added by hand.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { getState, toast, useStore } from '../store.ts';
import type { PreviewsView } from '../types.ts';
import { Icon } from './Icon.tsx';
import { ProcList } from './Procs.tsx';

/** `poll` false: only on load, when the server says the list changed, and when the app comes back to the front. */
export function usePreviews(poll = true) {
  const [v, setV] = useState<PreviewsView | null>(null);
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try { const r = getState().demo ? demoPreviews() : await api.previews(); if (alive) setV(r); }
      catch { if (alive) setV((s) => s ?? null); }
    };
    // The server says when the list changes; a slow poll catches a dev server that started or stopped meanwhile.
    const tick = async () => { if (document.visibilityState === 'visible') await load(); if (alive && poll) timer = setTimeout(tick, 8000); };
    const onChange = () => void load();
    const onFront = () => { if (!poll && document.visibilityState === 'visible') void load(); };
    window.addEventListener('ccc:previews', onChange);
    document.addEventListener('visibilitychange', onFront);
    void tick();
    return () => { alive = false; if (timer) clearTimeout(timer); window.removeEventListener('ccc:previews', onChange); document.removeEventListener('visibilitychange', onFront); };
  }, []);
  return [v, setV] as const;
}

/** Agents asking to make a preview public. One answered here leaves at once, before the next refresh says so. */
export function useShareAsks() {
  const [pv] = usePreviews(false);
  const [asked, setAsked] = useState<string[]>([]);
  const asks = (pv?.asks ?? []).filter((a) => !asked.includes(`${a.previewId}@${a.at}`));
  const onAsked = (id: string) => setAsked((l) => [...l, ...asks.filter((a) => a.previewId === id).map((a) => `${id}@${a.at}`)]);
  return { asks, onAsked };
}

/** Open a tab inside the tap (iOS blocks tabs opened after an await), then point it at a fresh one-time link. */
export async function openIn(getId: () => Promise<string>) {
  const w = window.open('about:blank', '_blank');
  try {
    const id = await getId();
    const { url } = getState().demo ? { url: 'about:blank' } : await api.previewLink(id);
    if (w) w.location.href = url; else location.assign(url);
  } catch (e: any) {
    w?.close();
    toast(`Couldn’t open the preview: ${e?.message ?? 'error'}`, 'error');
  }
}

/** Add a preview for a running port (or reuse the open one on that port) and open it, all inside the tap. */
const openPort = (agent: string | null, port: number) => openIn(async () => (getState().demo ? 'demo' : (await api.addPreview({ agent, port })).id));

/** "ludo-web" (from its agent), a name the owner gave it, or "Port" (shown as "Port :8080"). The server's default name is "<agent>:<port>". */
function titleOf(p: { name: string; port: number }, agent: string | null) {
  const auto = p.name === `${agent}:${p.port}` || p.name === `port ${p.port}` || !p.name;
  return auto ? agent ?? 'Port' : p.name; // the port number itself follows the title
}

/** Agent menu: this agent's dev sites, open or just started, one tap to preview. Nothing when it has none. */
export function AgentPreviews({ agentId, onDone }: { agentId: string; onDone: () => void }) {
  const [v] = usePreviews();
  if (!v?.available) return null;
  const open = v.previews.filter((p) => p.agentId === agentId);
  const ports = v.suggested.filter((s) => s.agentId === agentId && !open.some((p) => p.port === s.port));
  if (!open.length && !ports.length) return null;
  return (
    <>
      {open.map((p) => (
        <button key={p.id} className="menu-item" onClick={() => { void openIn(async () => p.id); onDone(); }}>
          <Icon name="globe" />Open preview<span className="faint small push num">:{p.port}</span>
        </button>
      ))}
      {ports.map((s) => (
        <button key={s.port} className="menu-item" onClick={() => { void openPort(agentId, s.port); onDone(); }}>
          <Icon name="globe" />Preview its dev site<span className="faint small push num">:{s.port}</span>
        </button>
      ))}
      <div className="menu-sep" />
    </>
  );
}

/** Monitor: every agent's processes and previews (Procs.tsx), then "Preview another port". */
export function Previews() {
  const [v] = usePreviews();
  const [adding, setAdding] = useState(false);
  const [port, setPort] = useState('');
  const add = () => {
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) { toast('Type a port number, like 5173', 'warn'); return; }
    setAdding(false); setPort('');
    void openPort(null, p);
  };
  return (
    <section aria-labelledby="h-mon-pv">
      <h2 id="h-mon-pv" className="sec-h">Processes and previews</h2>
      <ProcList from="Monitor">
        {v?.available ? (adding ? (
          <form className="mon-line" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <label className="search grow"><input inputMode="numeric" pattern="[0-9]*" autoFocus value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder="Port, like 5173" aria-label="Port to preview" /></label>
            <button className="btn small pv-btn" type="submit">Open</button>
            <button className="icon-btn pv-x" type="button" onClick={() => { setAdding(false); setPort(''); }} aria-label="Cancel"><Icon name="x" size={16} /></button>
          </form>
        ) : (
          <button className="link-btn pv-add" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> Preview another port</button>
        )) : null}
      </ProcList>
      {v?.available ? <p className="faint small pad">{v.previews.length} of {v.slots} preview links open. Each opens in its own tab, signed in on this device. A link stays while its process runs, even after its agent sleeps.</p> : null}
    </section>
  );
}

function demoPreviews(): PreviewsView {
  return {
    available: true, why: null, slots: 4,
    previews: [
      { id: 'demo', slot: 1, port: 5173, name: 'ludo-web', agentId: 'a1', agentName: 'ludo-web', tree: true, by: 'owner', createdAt: Date.now(), lastUsed: Date.now(), host: 'p1.203-0-113-7.sslip.io', procId: 'd1', pinned: true },
      { id: 'demo2', slot: 2, port: 8080, name: 'kernels:8080', agentId: 'a2', agentName: 'kernels', tree: true, by: 'owner', createdAt: Date.now(), lastUsed: Date.now(), host: 'p2.203-0-113-7.sslip.io', procId: 'd2' },
      { id: 'demo3', slot: 3, port: 8790, name: 'HX panel (ag-hx)', agentId: null, agentName: null, tree: false, by: 'owner', createdAt: Date.now(), lastUsed: Date.now() - 2 * 3600_000, host: 'p3.203-0-113-7.sslip.io', pinned: true },
    ],
    suggested: [],
    asks: [{ previewId: 'demo2', by: 'a2', agentName: 'kernels', days: 3, why: 'Show the client the new benchmark charts before Friday’s call, without giving them a CCC login.', at: Date.now() - 600_000, name: 'python -m http.server :8080' }],
  };
}
