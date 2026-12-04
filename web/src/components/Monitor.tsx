// Monitor: a task manager for the machine. What's busy, which agent is using it, and a safe way to stop a
// runaway process an agent started. Polls every 3 s while on screen; never in the background.
import { useEffect, useMemo, useState } from 'react';
import { api, type Monitor as M, type PreviewPort, type Proc } from '../api.ts';
import { getState, toast, useStore } from '../store.ts';
import { go } from '../util.ts';
import { Avatar } from './Avatar.tsx';
import { Icon } from './Icon.tsx';
import { HostCard, HostHeader, HostHealth } from './Box.tsx';
import { HostTiles } from '@/ui/monitor-tiles';
import { Segmented } from '@/ui/segmented';
import { TilesSkeleton } from '@/ui/skeleton';

const kb = (k: number) => (k >= 1048576 ? `${(k / 1048576).toFixed(1)} GB` : k >= 1024 ? `${Math.round(k / 1024)} MB` : `${k} KB`);
const bytes = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : b >= 1e3 ? `${Math.round(b / 1e3)} KB` : `${Math.round(b)} B`);
const rate = (b: number) => `${bytes(b)}/s`;
/** "4.2%", "41%"; "–" with no reading. Docker reports CPU as a string ("41.23%"), so it is parsed, never assumed. */
const pct = (v: number | string | null | undefined) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? `${n < 10 ? n.toFixed(1) : Math.round(n)}%` : '–';
};
const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const upFor = (s: number) => (s > 86400 ? `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);

// The last reading, kept on this device so a repeat visit paints at once ("as of 01:52") instead of a skeleton
// while the machine is read again. Written at most every 30 s; long command lines trimmed so it stays small.
const CACHE_KEY = 'ccc.monitor.v1';
const CACHE_MAX_AGE = 24 * 3600_000;
let lastSaved = 0;
function readCache(): { at: number; m: M } | null {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    return c && c.m && Date.now() - c.at < CACHE_MAX_AGE ? c : null;
  } catch { return null; }
}
function saveCache(m: M) {
  if (Date.now() - lastSaved < 30_000 || !m.supported) return;
  lastSaved = Date.now();
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: lastSaved, m: { ...m, processes: m.processes.map((x) => (x.command.length > 160 ? { ...x, command: x.command.slice(0, 160) } : x)) } })); } catch { /* full: skip */ }
}

function useMonitor() {
  const [cached] = useState(() => (getState().demo ? null : readCache()));
  const [m, setM] = useState<M | null>(cached?.m ?? null);
  /** When `m` is still the cached reading: its time. Null once live data is in. */
  const [asOf, setAsOf] = useState<number | null>(cached?.at ?? null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try { const r = getState().demo ? demoMonitor() : await api.monitor(); if (alive) { setM(r); setAsOf(null); setErr(''); if (!getState().demo) saveCache(r); } }
        catch (e: any) { if (alive) setErr(e?.status === 404 ? 'This machine’s CCC is too old for Monitor. Update it in Settings.' : 'Couldn’t read the machine right now.'); }
      }
      if (alive) timer = setTimeout(tick, 3000);
    };
    void tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, []);
  return { m, err, asOf, hadCache: !!cached };
}

export function Monitor() {
  const { m, err, asOf, hadCache } = useMonitor();
  const [shownAt] = useState(() => hadCache);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'cpu' | 'mem'>('cpu');
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const agents = useStore((s) => s.agents);
  const host = useStore((s) => s.host);

  const procs = useMemo(() => {
    const list = (m?.processes ?? []).filter((p) => !q || `${p.name} ${p.command} ${p.pid} ${p.user}`.toLowerCase().includes(q.toLowerCase()));
    return [...list].sort((a, b) => (sort === 'cpu' ? b.cpu - a.cpu : b.rssKb - a.rssKb));
  }, [m, q, sort]);

  if (err && !m) return <div className="mon"><p className="empty muted">{err}</p></div>;
  if (!m) return <div className="mon"><TilesSkeleton /></div>;
  if (!m.supported) {
    return (
      <div className="mon">
        <HostCard />
        <div className="card mon-off"><Icon name="box" size={24} /><p className="sw-label">Monitor isn’t available here</p><p className="faint small">{m.reason ?? 'It runs on the Linux machine.'}</p></div>
      </div>
    );
  }
  const s = m.system!;
  const memUsed = s.memTotal - s.memFree;

  return (
    <div className={`mon${asOf ? ' is-cached' : ''}`}>
      {/* Painted from the cache: the line keeps its height once live data is in and only fades, so nothing jumps. */}
      {shownAt ? <p className={`mon-asof faint small${asOf ? '' : ' is-done'}`} role="status" aria-hidden={asOf ? undefined : true}>
        {asOf ? <>{err ? null : <span className="spin" aria-hidden="true" />}{err ? `Couldn’t update. Showing ${clock(asOf)}` : `Updating… showing ${clock(asOf)}`}</> : null}
      </p> : null}
      <section aria-labelledby="h-host">
        <HostHeader />
        {/* A service that is down is news: its chip sits right under the box name, above the numbers. */}
        <HostHealth />
        <HostTiles host={host} load={s.load[0] ?? 0} cpus={s.cpus} procs={m.processes.length} fromAgents={m.agents.reduce((n, a) => n + a.procs.length, 0)}
          net={{ rx: rate(s.netRxBps), tx: rate(s.netTxBps) }} io={{ r: rate(s.diskReadBps), w: rate(s.diskWriteBps) }}
          onProcs={() => document.getElementById('h-mon-proc')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })} />
      </section>

      <Previews />

      <section aria-labelledby="h-mon-agents">
        <h2 id="h-mon-agents" className="sec-h">Agents <span className="count num">{m.agents.length}</span></h2>
        <div className="list">
          {m.agents.map((a) => {
            const ag = agents.find((x) => x.id === a.agentId);
            const kids = a.procs.filter((p) => p.pid !== a.panePid);
            return (
              <div key={a.agentId} className={`mon-agent ${open === a.agentId ? 'open' : ''}`}>
                <button className="row-main" onClick={() => setOpen(open === a.agentId ? null : a.agentId)} aria-expanded={open === a.agentId}>
                  {ag ? <Avatar agent={ag} size={34} /> : <Icon name="agents" size={20} />}
                  <span className="row-text"><span className="row-name">{a.name}</span><span className="faint small">{kids.length ? `${kids.length} process${kids.length > 1 ? 'es' : ''} it started` : 'Just Claude'}</span></span>
                  <span className="mon-num num"><b>{pct(a.cpu)}</b><span className="faint small">{kb(a.rssKb)}</span></span>
                  <Icon name={open === a.agentId ? 'up' : 'down'} size={15} className="faint" />
                </button>
                {open === a.agentId ? (
                  <div className="mon-tree">
                    {a.procs.map((p) => <ProcRow key={p.pid} p={p} stoppable={p.pid !== a.panePid} claude={p.pid === a.panePid} />)}
                    <button className="link-btn" onClick={() => go(`agent/${a.agentId}`)}>Open {a.name}</button>
                  </div>
                ) : null}
              </div>
            );
          })}
          {!m.agents.length ? <p className="faint small pad">No agents running.</p> : null}
        </div>
      </section>

      {m.gpu.length ? (
        <section aria-labelledby="h-mon-gpu">
          <h2 id="h-mon-gpu" className="sec-h">GPU</h2>
          <div className="card mon-table">
            {m.gpu.map((g) => (
              <div key={g.pid} className="mon-line"><span className="grow trunc"><b>{g.name}</b>{g.container ? <span className="faint small"> · in {g.container}</span> : null}</span><span className="num">{(g.usedMiB / 1024).toFixed(1)} GB</span></div>
            ))}
          </div>
        </section>
      ) : null}

      {m.containers.list.length || m.containers.reason ? (
        <section aria-labelledby="h-mon-ct">
          <h2 id="h-mon-ct" className="sec-h">Containers <span className="count num">{m.containers.list.length || ''}</span></h2>
          {m.containers.list.length ? (
            <div className="card mon-table">
              {m.containers.list.map((c) => (
                <div key={c.id} className="mon-line">
                  <span className="grow min0"><span className="trunc"><b>{c.name}</b></span><span className="faint small trunc">{c.image} · {c.status}</span></span>
                  <span className="mon-num num"><b>{pct(c.cpu)}</b><span className="faint small">{c.mem}</span></span>
                </div>
              ))}
            </div>
          ) : <p className="faint small pad">{m.containers.reason}</p>}
        </section>
      ) : null}

      <section aria-labelledby="h-mon-proc">
        <h2 id="h-mon-proc" className="sec-h">Processes <span className="count num">{m.processes.length}</span></h2>
        <div className="toolbar">
          <label className="search"><Icon name="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a process" aria-label="Find a process" /></label>
          <Segmented label="Sort by" value={sort} onChange={setSort} className="w-auto shrink-0" itemClassName="flex-none px-3" options={[['cpu', 'CPU'], ['mem', 'Memory']] as const} />
        </div>
        <div className="list mon-procs">
          {(all || q ? procs : procs.slice(0, 15)).map((p) => <ProcRow key={p.pid} p={p} />)}
          {!all && !q && procs.length > 15 ? <button className="fold" onClick={() => setAll(true)}>Show all {procs.length}<Icon name="down" size={15} /></button> : null}
          {!procs.length ? <p className="faint small pad">Nothing matches.</p> : null}
        </div>
      </section>
    </div>
  );
}

/** Localhost previews: dev servers on the box (Vite, Next, http.server…), opened on this phone through CCC's
 *  preview port. Hidden when the box has previews off. Polls every 5 s while on screen. */
function Previews() {
  const [st, setSt] = useState<{ enabled: boolean; ports: PreviewPort[] } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try { const r = getState().demo ? demoPreviews() : await api.previews(); if (alive) setSt(r); }
        catch { if (alive) setSt((s) => s ?? { enabled: false, ports: [] }); }
      }
      if (alive) timer = setTimeout(tick, 5000);
    };
    void tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, []);
  if (!st?.enabled) return null;
  const open = async (port: number) => {
    // Open the tab inside the tap (iOS blocks pop-ups opened after an await), then point it at the signed link.
    const w = window.open('about:blank', '_blank');
    setBusy(port);
    try {
      const { url } = getState().demo ? { url: 'about:blank' } : await api.openPreview(port);
      if (w) w.location.href = url; else location.assign(url);
    } catch (e: any) { w?.close(); toast(`Couldn’t open port ${port}: ${e?.message ?? 'error'}`, 'error'); }
    finally { setBusy(null); }
  };
  return (
    <section aria-labelledby="h-mon-pv">
      <h2 id="h-mon-pv" className="sec-h">Previews <span className="count num">{st.ports.length || ''}</span></h2>
      {st.ports.length ? (
        <div className="card mon-table">
          {st.ports.map((p) => (
            <div key={p.port} className="mon-line">
              <span className="grow min0"><span className="trunc"><b className="num">:{p.port}</b> <span className="faint small">{p.process}</span></span>
                <span className="faint small trunc">{p.agentName ? `${p.agentName} · ` : ''}{p.cwd ?? ''}</span></span>
              <button className="btn small" disabled={busy === p.port} onClick={() => void open(p.port)} aria-label={`Open port ${p.port}`}>{busy === p.port ? <span className="spin" /> : 'Open'}</button>
            </div>
          ))}
        </div>
      ) : <p className="faint small pad">No dev servers running. When an agent starts one (npm run dev, python -m http.server…), it shows here.</p>}
    </section>
  );
}

function demoPreviews(): { enabled: boolean; ports: PreviewPort[] } {
  return { enabled: true, ports: [
    { port: 5173, addr: '127.0.0.1', pid: 6101, process: 'node', cwd: '~/work/ludo-web', agentId: 'a1', agentName: 'ludo-web' },
    { port: 8080, addr: '0.0.0.0', pid: 6230, process: 'python3', cwd: '~/work/kernels/report', agentId: 'a2', agentName: 'kernels' },
  ] };
}

/** One process. Stop is offered only on what an agent started; it asks first, then offers Force if it's still there. */
function ProcRow({ p, stoppable, claude }: { p: Proc; stoppable?: boolean; claude?: boolean }) {
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<'idle' | 'confirm' | 'stopping' | 'force'>('idle');
  const stop = async (force: boolean) => {
    setStage('stopping');
    try {
      if (!getState().demo) await api.stopProcess(p.pid, force);
      toast(`${force ? 'Force-stopped' : 'Stopped'} ${p.name} (${p.pid})`);
      setTimeout(() => setStage((s) => (s === 'stopping' && !force ? 'force' : 'idle')), 3500);
    } catch { setStage('idle'); }
  };
  return (
    <div className={`proc ${open ? 'open' : ''}`}>
      <button className="proc-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="grow min0"><span className="trunc"><b>{p.name}</b>{claude ? <span className="pill p-work tiny">Claude</span> : null}</span><span className="faint small num">pid {p.pid} · {p.user}</span></span>
        <span className="mon-num num"><b>{pct(p.cpu)}</b><span className="faint small">{kb(p.rssKb)}</span></span>
      </button>
      {open ? (
        <div className="proc-body">
          <pre className="out"><code>{p.command}</code></pre>
          {stoppable ? (
            stage === 'idle' ? <button className="btn small danger-btn" onClick={() => setStage('confirm')}>Stop this process</button>
            : stage === 'confirm' ? (
              <div className="sec-confirm"><p>Stop <b>{p.name}</b> (pid {p.pid})? The agent will see it end.</p>
                <div className="actions"><button className="btn small ghost" onClick={() => setStage('idle')}>Keep it</button><button className="btn small danger-btn" onClick={() => void stop(false)}>Stop</button></div></div>
            ) : stage === 'force' ? (
              <div className="sec-confirm"><p>Still running? Force it to stop.</p>
                <div className="actions"><button className="btn small ghost" onClick={() => setStage('idle')}>It’s gone</button><button className="btn small danger-btn" onClick={() => void stop(true)}>Force stop</button></div></div>
            ) : <p className="faint small"><span className="spin" /> Stopping…</p>
          ) : claude ? <p className="faint small">This is Claude itself. To stop it, use Sleep or Kill in the agent’s ⋯ menu.</p> : null}
        </div>
      ) : null}
    </div>
  );
}

// ---------- demo data ----------
function demoMonitor(): M {
  const p = (pid: number, name: string, cpu: number, rssKb: number, command: string, ppid = 1, user = 'me'): Proc => ({ pid, ppid, user, cpu: cpu + Math.random() * 3, mem: rssKb / 1310720, rssKb, elapsedSec: 3600, state: 'S', name, command });
  const claude2 = p(4120, 'claude', 2.1, 412_000, 'claude --resume 7f3e…', 4100);
  const bench = p(5531, 'python', 96.4, 2_300_000, 'python bench.py --m 4096 --n 4096', 4120);
  const pytest = p(5540, 'pytest', 12.2, 380_000, 'pytest -q tests/test_gemm.py', 4120);
  const claude1 = p(3901, 'claude', 0.4, 380_000, 'claude --resume 22ab…', 3880);
  const vllm = p(2210, 'python3', 41.0, 9_800_000, 'python3 -m vllm.entrypoints.openai.api_server --model Qwen…', 1, 'root');
  const procs = [bench, vllm, pytest, claude2, claude1, p(1200, 'node', 1.2, 210_000, 'node bin/ccc.mjs serve'), p(980, 'dockerd', 0.8, 120_000, '/usr/bin/dockerd', 1, 'root'), p(1, 'systemd', 0, 12_000, '/sbin/init', 0, 'root')];
  return {
    supported: true,
    system: { load: [3.4, 2.9, 2.1], uptimeSec: 9 * 86400 + 4 * 3600, cpus: 32, memTotal: 128e9, memFree: 57e9, netRxBps: 1.2e6, netTxBps: 220e3, diskReadBps: 4.1e6, diskWriteBps: 900e3 },
    processes: procs, topMemory: [vllm, bench],
    agents: [
      { agentId: 'a2', name: 'kernels', panePid: 4120, cpu: 110.7, rssKb: 3_092_000, procs: [claude2, bench, pytest] },
      { agentId: 'a1', name: 'ludo-web', panePid: 3901, cpu: 0.4, rssKb: 380_000, procs: [claude1] },
    ],
    gpu: [{ pid: 2210, name: 'vllm (Qwen3-32B)', usedMiB: 41200, container: 'vllm' }, { pid: 5531, name: 'python bench.py', usedMiB: 2100, container: null }],
    containers: { list: [{ id: 'c1', name: 'vllm', image: 'vllm/vllm-openai:latest', status: 'Up 9 days', cpu: 41, mem: '9.4 GiB / 125 GiB', memPct: 7.5 }], reason: null },
  };
}
