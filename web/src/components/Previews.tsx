// Preview links (#30) on the phone: dev sites agents run on the box (Vite, Next, http.server…), each opened on its
// own https origin (p<n>.<box>.sslip.io) behind CCC's sign-in. Lives at the top of Monitor; hidden when the box has
// previews off. Suggestions come from ports an agent's processes listen on; any other port can be added by hand.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { getState, toast, useStore } from '../store.ts';
import type { PreviewsView } from '../types.ts';
import { Icon } from './Icon.tsx';

function usePreviews() {
  const [v, setV] = useState<PreviewsView | null>(null);
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try { const r = getState().demo ? demoPreviews() : await api.previews(); if (alive) setV(r); }
      catch { if (alive) setV((s) => s ?? null); }
    };
    // The server says when the list changes; a slow poll catches a dev server that started or stopped meanwhile.
    const tick = async () => { if (document.visibilityState === 'visible') await load(); if (alive) timer = setTimeout(tick, 8000); };
    const onChange = () => void load();
    window.addEventListener('ccc:previews', onChange);
    void tick();
    return () => { alive = false; if (timer) clearTimeout(timer); window.removeEventListener('ccc:previews', onChange); };
  }, []);
  return [v, setV] as const;
}

/** Open a tab inside the tap (iOS blocks tabs opened after an await), then point it at a fresh one-time link. */
async function openIn(getId: () => Promise<string>) {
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

export function Previews() {
  const [v] = usePreviews();
  const agents = useStore((s) => s.agents);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [port, setPort] = useState('');
  if (!v?.available) return null;
  const nameOf = (id: string | null, fallback?: string | null) => fallback ?? agents.find((a) => a.id === id)?.name ?? null;
  const run = async (key: string, f: () => Promise<void>) => { setBusy(key); try { await f(); } finally { setBusy(null); } };

  const openNew = (agent: string | null, p: number) => run(`s${p}`, () => openPort(agent, p));
  const add = () => {
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) { toast('Type a port number, like 5173', 'warn'); return; }
    setAdding(false); setPort('');
    void openNew(null, p);
  };

  return (
    <section aria-labelledby="h-mon-pv">
      <h2 id="h-mon-pv" className="sec-h">Previews <span className="count num">{v.previews.length || ''}</span></h2>
      <div className="card mon-table">
        {v.previews.map((p) => (
          <div key={p.id} className="mon-line">
            <span className="grow min0">
              <span className="trunc"><b>{titleOf(p, nameOf(p.agentId, p.agentName))}</b> <span className="faint small num">:{p.port}</span></span>
              <span className="faint small trunc">{p.agentId ? 'Open, from its agent' : 'Open, added by hand'}</span>
            </span>
            <button className="btn small pv-btn" disabled={busy === p.id} onClick={() => void run(p.id, () => openIn(async () => p.id))} aria-label={`Open ${p.name || `port ${p.port}`}`}>
              {busy === p.id ? <span className="spin" /> : 'Open'}
            </button>
            <button className="icon-btn pv-x" disabled={busy === `x${p.id}`} aria-label={`Close preview of port ${p.port}`}
              onClick={() => void run(`x${p.id}`, async () => { if (!getState().demo) await api.closePreview(p.id); })}>
              <Icon name="x" size={16} />
            </button>
          </div>
        ))}
        {v.suggested.map((s) => (
          <div key={`${s.agentId}:${s.port}`} className="mon-line">
            <span className="grow min0">
              <span className="trunc"><b>{nameOf(s.agentId, s.agentName) ?? 'An agent'}</b> <span className="faint small num">:{s.port}</span></span>
              <span className="faint small trunc">Running, not open yet</span>
            </span>
            <button className="btn small pv-btn" disabled={busy === `s${s.port}`} onClick={() => void openNew(s.agentId, s.port)} aria-label={`Preview port ${s.port}`}>
              {busy === `s${s.port}` ? <span className="spin" /> : 'Preview'}
            </button>
          </div>
        ))}
        {!v.previews.length && !v.suggested.length ? <p className="faint small pad">No dev site running. When an agent starts one (npm run dev, python -m http.server…), it shows here.</p> : null}
        {adding ? (
          <form className="mon-line" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <label className="search grow"><input inputMode="numeric" pattern="[0-9]*" autoFocus value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder="Port, like 5173" aria-label="Port to preview" /></label>
            <button className="btn small pv-btn" type="submit">Open</button>
            <button className="icon-btn pv-x" type="button" onClick={() => { setAdding(false); setPort(''); }} aria-label="Cancel"><Icon name="x" size={16} /></button>
          </form>
        ) : (
          <button className="link-btn pv-add" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> Preview another port</button>
        )}
      </div>
      <p className="faint small pad">{v.previews.length} of {v.slots} open. Each opens in its own tab, signed in on this device; it closes when its agent sleeps or the site stops.</p>
    </section>
  );
}

function demoPreviews(): PreviewsView {
  return {
    available: true, why: null, slots: 4,
    previews: [{ id: 'demo', slot: 1, port: 5173, name: 'ludo-web', agentId: 'a1', agentName: 'ludo-web', tree: true, by: 'owner', createdAt: Date.now(), lastUsed: Date.now(), host: 'p1.203-0-113-7.sslip.io' }],
    suggested: [{ agentId: 'a2', agentName: 'kernels', port: 8080, pid: 6230 }],
  };
}
