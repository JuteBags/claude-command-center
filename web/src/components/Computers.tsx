// Settings → Computers (CCC Link): the owner's other machines, the projects they share, and which agents may write to them.
import { useEffect, useState } from 'react';
import { api, type LinksView } from '../api.ts';
import { listPasskeys } from '../auth.ts';
import { toast, useStore } from '../store.ts';
import { ago } from '../util.ts';
import { Icon } from './Icon.tsx';
import { ReauthSheet } from './Security.tsx';

const MODE: Record<string, string> = { default: 'looks only', acceptEdits: 'may edit files', auto: 'auto' };

export function ComputersSection() {
  const agents = useStore((s) => s.agents);
  const [v, setV] = useState<LinksView | null>(null);
  const [code, setCode] = useState<null | { code: string; until: number; host: string | null }>(null);
  const [rm, setRm] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reauth, setReauth] = useState<null | { resolve: () => void; reject: () => void; passkeys: boolean }>(null);

  useEffect(() => {
    const load = () => void api.linkState().then(setV).catch(() => {});
    load();
    window.addEventListener('ccc:links', load);
    return () => window.removeEventListener('ccc:links', load);
  }, []);
  // The code was used (or cancelled) on the box: put it away.
  const count = v?.computers.length ?? 0;
  useEffect(() => { if (code && v && !v.code) setCode(null); }, [v]);
  if (!v) return null;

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
  const command = `irm https://${code?.host ?? location.host}/link/install.ps1 | iex`;
  const copy = () => { navigator.clipboard?.writeText(command).then(() => toast('Command copied'), () => toast('Couldn’t copy. Select the text instead.', 'warn')); };

  return (
    <section aria-labelledby="h-comp">
      <h2 id="h-comp" className="sec-h">Computers</h2>
      <div className="card sec-card">
        <div className="list">
          {v.computers.map((c) => (
            <div key={c.id} className="sec-row-wrap">
              <div className="sec-row">
                <Icon name="laptop" size={20} />
                <span className="grow">
                  <span className="sw-label">{c.name}{c.online ? <span className="pill p-done tiny">online</span> : null}</span>
                  <span className="faint small">
                    {c.online ? '' : `Offline · seen ${ago(c.lastSeen) === 'now' ? 'just now' : `${ago(c.lastSeen)} ago`} · `}
                    {c.info ? `${c.info.projects.length} project${c.info.projects.length === 1 ? '' : 's'} · ${MODE[c.info.mode] ?? c.info.mode}` : 'not connected yet'}
                    {c.info && !c.info.claude ? ' · Claude not found' : ''}
                    {c.waiting ? ` · ${c.waiting} unfinished` : ''}
                  </span>
                </span>
                <button className="icon-btn" onClick={() => { setOpen(open === c.id ? null : c.id); setRm(null); }} aria-label={`Details of ${c.name}`} aria-expanded={open === c.id}><Icon name="more" size={18} /></button>
              </div>
              {open === c.id ? (rm === c.id ? (
                <div className="sec-confirm">
                  <p>Remove <b>{c.name}</b>? It is disconnected now and has to be paired again to come back.</p>
                  <div className="actions"><button className="btn small ghost" onClick={() => setRm(null)}>Keep it</button>
                    <button className="btn small danger-btn" disabled={busy} onClick={() => void guarded(async () => { setV(await api.linkRemove(c.id)); setRm(null); toast(`${c.name} removed`); })}>Remove</button></div>
                </div>
              ) : (
                <div className="comp-more">
                  {c.info?.projects.length ? <ul className="comp-projects">{c.info.projects.map((p) => (
                    <li key={p.name}><b>{p.name}</b>{p.busy ? <span className="pill p-done tiny">working</span> : null}<span className="faint small">{p.folder} · {p.sessions.length} session{p.sessions.length === 1 ? '' : 's'}</span></li>
                  ))}</ul> : <p className="faint small">No project shared.</p>}
                  {c.info?.relay ? <p className="faint small">Can also write to any session open there.</p> : null}
                  <button className="chip danger" onClick={() => setRm(c.id)}>Remove this computer</button>
                </div>
              )) : null}
            </div>
          ))}
          {!count && !code ? <p className="faint small pad">Pair your laptop, and agents here and Claude there can message each other.</p> : null}
        </div>
        {code ? (
          <div className="comp-code">
            <p>1. On the Windows laptop, open PowerShell and run:</p>
            <pre className="cmd"><code>{command}</code></pre>
            <button className="btn small ghost" onClick={copy}>Copy command</button>
            <p>2. When it asks, type this code:</p>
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
      {reauth ? <ReauthSheet hasPasskeys={reauth.passkeys} onDone={reauth.resolve} onCancel={() => reauth.reject()} /> : null}
    </section>
  );
}
