// Settings → Computers (CCC Link): the owner's other machines, the projects they share, and which agents may write to them.
import { useEffect, useState } from 'react';
import { api, type LinkMsg, type LinksView } from '../api.ts';
import { listPasskeys } from '../auth.ts';
import { toast, useStore } from '../store.ts';
import { ago } from '../util.ts';
import { Icon } from './Icon.tsx';
import { ReauthSheet } from './Security.tsx';
import { Sheet } from './Sheet.tsx';

const MODE: Record<string, string> = { default: 'looks only', acceptEdits: 'may edit files', auto: 'auto' };

type Computer = LinksView['computers'][number];
const when = (t: number) => (ago(t) === 'now' ? 'just now' : `${ago(t)} ago`);
const openNow = (c: Computer) => (c.online ? (c.info?.projects ?? []).flatMap((p) => p.sessions.filter((s) => s.live).map((s) => ({ ...s, project: p.name }))) : []);

let lastLinks: LinksView | null = null;
function useLinks() {
  const [v, setVS] = useState<LinksView | null>(lastLinks);
  const setV = (x: LinksView) => { lastLinks = x; setVS(x); };
  useEffect(() => {
    const load = () => void api.linkState().then(setV).catch(() => {});
    load();
    window.addEventListener('ccc:links', load);
    return () => window.removeEventListener('ccc:links', load);
  }, []);
  return [v, setV] as const;
}

/** Computers in one line for the Settings list; null until known. */
export function useComputersLine(): string | null {
  const [v] = useLinks();
  if (!v) return null;
  const on = v.computers.filter((c) => c.online);
  return !v.computers.length ? 'None paired' : v.computers.length === 1 ? `${v.computers[0].name}, ${on.length ? 'online' : 'offline'}` : `${v.computers.length} paired, ${on.length} online`;
}

/** One computer in a list; the whole row opens it. */
function ComputerRow({ c, onOpen }: { c: Computer; onOpen: () => void }) {
  const n = openNow(c).length, p = c.info?.projects.length ?? 0;
  return (
    <button className="sec-row comp-row" onClick={onOpen}>
      <Icon name="laptop" size={20} />
      <span className="grow">
        <span className="sw-label">{c.name}{c.online ? <span className="pill p-done tiny">online</span> : null}</span>
        <span className="faint small">
          {!c.online ? `Offline · seen ${when(c.lastSeen)}` : !c.info ? 'Connecting…' : `${n ? `${n} session${n === 1 ? '' : 's'} open · ` : ''}${p} project${p === 1 ? '' : 's'}`}
          {c.online && c.info && !c.info.claude ? ' · Claude not found' : ''}{c.waiting ? ` · ${c.waiting} unfinished` : ''}
        </span>
      </span>
      <Icon name="next" size={18} />
    </button>
  );
}

const LIVE = { busy: ['working', 'p-work'], waiting: ['needs you', 'p-need'], idle: ['idle', ''] } as const;
const Live = ({ s }: { s: 'busy' | 'idle' | 'waiting' }) => <span className={`pill tiny ${LIVE[s][1]}`}>{LIVE[s][0]}</span>;

/** What is on a computer: open sessions, shared projects with their sessions, and what was said over the link. */
function ComputerSheet({ c, onClose, onRemove }: { c: Computer; onClose: () => void; onRemove?: () => Promise<void> }) {
  const [msgs, setMsgs] = useState<LinkMsg[] | null>(null);
  const [rm, setRm] = useState(false);
  useEffect(() => { void api.linkRecent(c.id).then(setMsgs).catch(() => setMsgs([])); }, [c]);
  const live = openNow(c);
  return (
    <Sheet title={c.name} onClose={onClose} wide>
      <div className="comp-sheet">
        <p className="faint small">{c.online ? 'Online' : `Offline · seen ${when(c.lastSeen)}`}{c.info ? ` · Claude ${MODE[c.info.mode] ?? c.info.mode} · ${c.info.relay ? 'agents here may write to open sessions' : 'open sessions are off limits'}` : ''}</p>
        <h3 className="sec-sub">Open now</h3>
        {live.length ? <ul className="comp-list">{live.map((s) => <li key={s.id}><span className="comp-line"><b>{s.title}</b><Live s={s.live!} /></span><span className="faint small">{s.project}</span></li>)}</ul>
          : <p className="faint small">{c.online ? 'No Claude session is open in a shared project.' : 'Shown when it is online.'}</p>}
        <h3 className="sec-sub">Projects</h3>
        {c.info?.projects.length ? <div className="comp-projs">{c.info.projects.map((p) => (
          <details key={p.name}>
            <summary><span className="comp-line"><b>{p.name}</b>{p.busy ? <span className="pill p-work tiny">answering</span> : null}<span className="faint small push">{p.sessions.length} session{p.sessions.length === 1 ? '' : 's'}</span></span></summary>
            <p className="faint small comp-path">{p.folder}</p>
            <ul className="comp-list">{p.sessions.map((s) => <li key={s.id}><span className="comp-line"><span>{s.title}</span>{c.online && s.live ? <Live s={s.live} /> : <span className="faint small push">{ago(s.at)}</span>}</span></li>)}</ul>
          </details>
        ))}</div> : <p className="faint small">No project shared.</p>}
        <h3 className="sec-sub">Messages</h3>
        {!msgs ? <p className="faint small">Loading…</p> : msgs.length ? <div className="comp-projs">{msgs.map((m) => (
          <details key={m.id}>
            <summary><span className="comp-line"><b>{m.from} → {m.to}</b><span className="faint small push">{m.state === 'failed' ? 'failed · ' : m.state !== 'done' ? 'waiting · ' : ''}{ago(m.created)}</span></span><span className="faint small comp-clip">{m.text}</span></summary>
            <p className="comp-text">{m.text}</p>
            {m.reply || m.error ? <p className="comp-text comp-reply">{m.error || m.reply}</p> : null}
            {m.denied ? <p className="faint small">Refused there: {m.denied}</p> : null}
          </details>
        ))}</div> : <p className="faint small">None yet.</p>}
        {onRemove ? (rm ? (
          <div className="sec-confirm">
            <p>Remove <b>{c.name}</b>? It is disconnected now and has to be paired again to come back.</p>
            <div className="actions"><button className="btn small ghost" onClick={() => setRm(false)}>Keep it</button><button className="btn small danger-btn" onClick={() => void onRemove()}>Remove</button></div>
          </div>
        ) : <button className="chip danger" onClick={() => setRm(true)}>Remove this computer</button>) : null}
      </div>
    </Sheet>
  );
}

/** The same computers in Monitor, once there is one. */
export function ComputersMonitor() {
  const [v] = useLinks();
  const [open, setOpen] = useState<string | null>(null);
  if (!v?.computers.length) return null;
  const c = v.computers.find((x) => x.id === open);
  return (
    <section aria-labelledby="h-mcomp">
      <h2 id="h-mcomp" className="sec-h">Computers</h2>
      <div className="card sec-card"><div className="list">{v.computers.map((x) => <ComputerRow key={x.id} c={x} onOpen={() => setOpen(x.id)} />)}</div></div>
      {c ? <ComputerSheet c={c} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

export function ComputersSection() {
  const agents = useStore((s) => s.agents);
  const [v, setV] = useLinks();
  const [code, setCode] = useState<null | { code: string; until: number; host: string | null }>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reauth, setReauth] = useState<null | { resolve: () => void; reject: () => void; passkeys: boolean }>(null);

  // The code was used (or cancelled) on the box: put it away.
  const count = v?.computers.length ?? 0;
  useEffect(() => { if (code && v && !v.code) setCode(null); }, [v]);
  if (!v) return null;
  const shown = v.computers.find((c) => c.id === open);

  const guarded = async (f: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      try { await f(); } catch (e: any) {
        if (!(e?.status === 403 && /confirm it is you/.test(e?.message ?? ''))) throw e;
        const passkeys = await listPasskeys().then((k) => k.length > 0).catch(() => false);
        await new Promise<void>((resolve, reject) => setReauth({ resolve, reject, passkeys }));
        setReauth(null);
        await f();
      }
    } catch (e: any) { if (e) toast(e.message ?? 'That didn’t work', 'error'); } finally { setBusy(false); setReauth(null); }
  };
  const file = `https://${code?.host ?? location.host}/link/CCC-Link-Setup.exe`;
  const copy = () => { navigator.clipboard?.writeText(file).then(() => toast('Link copied'), () => toast('Couldn’t copy. Select the text instead.', 'warn')); };

  return (
    <section aria-labelledby="h-comp">
      <h2 id="h-comp" className="sec-h">Computers</h2>
      <div className="card sec-card">
        <div className="list">
          {v.computers.map((c) => <ComputerRow key={c.id} c={c} onOpen={() => setOpen(c.id)} />)}
          {!count && !code ? <p className="faint small pad">Pair your laptop, and agents here and Claude there can message each other.</p> : null}
        </div>
        {code ? (
          <div className="comp-code">
            <p>1. On the Windows laptop, download CCC Link and open it. It shows what it will do before it does anything.</p>
            <div className="actions"><a className="btn small primary" href={file} download>Download for Windows</a><button className="btn small ghost" onClick={copy}>Copy link</button></div>
            <p className="faint small">Windows may say it doesn’t know the app, because it isn’t signed: choose More info, then Run anyway.</p>
            <p>2. Type this code there:</p>
            <p className="comp-digits num" aria-label={code.code.split('').join(' ')}>{code.code}</p>
            <p className="faint small">Works once, until {new Date(code.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>
          </div>
        ) : (
          <button className="btn small add-key" disabled={busy} onClick={() => void guarded(async () => { const c = await api.linkCode(); setCode(c); })}><Icon name="plus" size={15} />Pair a computer</button>
        )}
      </div>
      <div className="card sec-card">
        <p className="sec-sub">Agents that may use it</p>
        <div className="comp-agents">
          {agents.map((a) => a.name).concat(v.agents.filter((n) => !agents.some((a) => a.name === n))).map((n) => {
            const on = v.agents.includes(n);
            return <button key={n} className={`chip ${on ? 'on' : ''}`} aria-pressed={on} disabled={busy} onClick={() => void guarded(async () => setV(await api.linkAgents(on ? v.agents.filter((x) => x !== n) : [...v.agents, n])))}>{on ? <Icon name="check" size={13} /> : null}{n}</button>;
          })}
        </div>
        <p className="faint small">Leave out agents that read messages from other people, such as chat agents. This guards against slips: agents share this machine, so it is no hard wall. What Claude may do on a computer is set on that computer.</p>
      </div>
      {shown ? <ComputerSheet c={shown} onClose={() => setOpen(null)} onRemove={async () => { await guarded(async () => { setV(await api.linkRemove(shown.id)); toast(`${shown.name} removed`); }); setOpen(null); }} /> : null}
      {reauth ? <ReauthSheet hasPasskeys={reauth.passkeys} onDone={reauth.resolve} onCancel={() => reauth.reject()} /> : null}
    </section>
  );
}
