// One chat's MCP servers, over the chat (owner, 30 Dec 2026): /mcp or the ⋯ menu. On and off, adding and removing are
// for this chat only, and count from the agent's next start; signing in to a server is for the whole machine.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { useStore } from '../store.ts';
import type { AgentView, McpServer, McpView } from '../types.ts';
import { addProblem, FROM, mcpGroups, mcpLine, nameFrom, stateWord, transportOf } from '@/ui/mcp-words';
import { Segmented } from '@/ui/segmented';
import { ListSkeleton } from '@/ui/skeleton';
import { SwitchRow } from '@/ui/switch-row';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';
import { SignInSteps } from './SignInSteps.tsx';

// Which chat had this open, for a page the phone dropped (this tab only; closing it, or leaving the chat, forgets it).
const OPEN = 'ccc.mcpOpen';
const remember = (id: string | null) => { try { if (id) sessionStorage.setItem(OPEN, id); else sessionStorage.removeItem(OPEN); } catch { /* blocked */ } };
export const mcpWasOpen = (id: string) => { try { return sessionStorage.getItem(OPEN) === id; } catch { return false; } };

const kept = new Map<string, McpView>();
type What = Parameters<typeof api.mcpDo>[1];

function useMcp(agentId: string) {
  const [view, setView] = useState<McpView | null>(kept.get(agentId) ?? null);
  const [failed, setFailed] = useState<null | 'old' | 'error'>(null);
  const [busy, setBusy] = useState(false);
  const live = useStore((s) => s.conn === 'live');
  const turn = useRef(0), news = useRef(0);
  const put = useCallback((v: McpView) => { kept.set(agentId, v); setView(v); setFailed(null); }, [agentId]);
  const load = useCallback(async (fresh = false) => {
    const mine = ++turn.current;
    try { const v = await api.mcp(agentId, fresh); if (mine === turn.current) put(v); }
    catch (e: any) { if (mine === turn.current) setFailed(e?.status === 404 ? 'old' : 'error'); }
  }, [agentId, put]);
  useEffect(() => {
    if (!live) return;
    void load();
    const f = (e: Event) => { if ((e as CustomEvent<string>).detail === agentId) { news.current++; void load(); } };
    window.addEventListener('ccc:mcp', f);
    return () => { turn.current++; window.removeEventListener('ccc:mcp', f); };
  }, [agentId, live, load]);
  /** Make a change. False when the box refused it (it says why in a toast). */
  const act = useCallback(async (what: What, body?: Record<string, unknown>) => {
    setBusy(true);
    const was = news.current;
    try {
      const v = await api.mcpDo(agentId, what, body);
      if (Array.isArray(v?.servers)) { turn.current++; put(v as McpView); }
      // News that came while this was on its way is newer than its answer (Claude can refuse an address at once).
      if (!Array.isArray(v?.servers) || news.current !== was) await load();
      return true;
    } catch { return false; } finally { setBusy(false); }
  }, [agentId, load, put]);
  return { view, failed, busy, load, act };
}

export function McpSheet({ agent, onClose }: { agent: AgentView; onClose: () => void }) {
  const { view, failed, busy, load, act } = useMcp(agent.id);
  const [at, setAt] = useState<null | { add: true } | { id: string }>(null);
  const [q, setQ] = useState(''); // kept while you look at one server and come back
  useEffect(() => { remember(agent.id); return () => remember(null); }, [agent.id]);
  const login = view?.login && view.login.phase !== 'idle' && view.login.phase !== 'done' ? view.login : null;
  // A sign-in under way is where you were: open on it (once; Back still shows the list).
  const opened = useRef(false);
  useEffect(() => { if (!view || opened.current) return; opened.current = true; if (login) setAt({ id: login.id }); }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const one = at && 'id' in at ? view?.servers.find((s) => s.id === at.id) : undefined;
  const adding = !!at && 'add' in at;
  const back = <button type="button" className="mcp-back" onClick={() => setAt(null)}><Icon name="back" size={17} />All servers</button>;
  return (
    <Sheet title={adding ? 'Add a server' : one ? one.name : 'MCP servers'} onClose={onClose} wide>
      <div className="mcp">
        {adding ? <>{back}<Add have={view?.servers.flatMap((s) => [s.name, s.id]) ?? []} busy={busy} onAdd={async (b) => { if (await act('add', b)) setAt(null); }} /></>
          : one ? <>{back}<One s={one} agent={agent} checking={!!view?.checking} login={login?.id === one.id ? login : null} other={!!login && login.id !== one.id} busy={busy} act={act} onGone={() => setAt(null)} />{view?.restart ? <Restart agent={agent} busy={busy} act={act} /> : null}</>
          : view ? <>
            <p className="mcp-line mcp-now" role="status">{view.checking ? <span className="spin" /> : null}{view.checking && !view.servers.length ? `Looking for ${agent.name}’s servers` : `${agent.name}: ${mcpLine(view.servers, view.checking)}`}</p>
            {view.restart ? <Restart agent={agent} busy={busy} act={act} /> : null}
            {view.servers.length ? <List view={view} login={login} open={(id) => setAt({ id })} q={q} setQ={setQ} />
              : view.checking ? <ListSkeleton rows={4} label="Reading this chat’s servers" /> : <p className="muted mcp-none">An MCP server gives this chat new tools, such as your tickets or design files.</p>}
            <button className={`btn big${view.servers.length ? '' : ' primary'}`} onClick={() => setAt({ add: true })}><Icon name="plus" size={18} />Add a server</button>
            <p className="faint small mcp-again"><span>{failed ? 'Couldn’t refresh this list.' : 'What you change here is for this chat only.'}</span><button className="link-btn" disabled={view.checking} onClick={() => void load(true)}>Check again</button></p>
          </> : failed ? <>
            <p>{failed === 'old' ? 'This machine’s CCC can’t show MCP servers yet. Update it, then come back.' : 'Couldn’t read this chat’s servers from the machine.'}</p>
            {failed === 'old' ? <a className="btn big" href="#/settings/updates">Updates</a> : <button className="btn big" onClick={() => void load()}>Try again</button>}
          </> : <ListSkeleton rows={4} label="Reading this chat’s servers" />}
      </div>
    </Sheet>
  );
}

function List({ view, login, open, q, setQ }: { view: McpView; login: McpView['login']; open: (id: string) => void; q: string; setQ: (q: string) => void }) {
  const [unfolded, setUnfolded] = useState(false);
  const groups = mcpGroups(view.servers, q);
  return <>
    {view.servers.length > 8 ? <label className="search"><Icon name="search" size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a server" aria-label="Find a server" /></label> : null}
    {groups.map((g) => {
      const shut = g.folds && !unfolded;
      return (
        <section key={g.id} className="mcp-group" aria-label={g.title ?? 'Servers'}>
          {g.folds ? <button type="button" className="mcp-fold" aria-expanded={!shut} onClick={() => setUnfolded(shut)}><span className="grow">{g.title}</span><span className="faint">{g.sum}</span><Icon name={shut ? 'down' : 'up'} size={16} /></button>
            : g.title ? <h3 className="sec-h">{g.title}</h3> : null}
          {shut ? null : <div className="wk-list">{g.servers.map((s) => {
            const w = login?.id === s.id && login.phase === 'code' ? { text: 'Finish sign-in', tone: 'need' } : stateWord(s, view.checking);
            const sub = [!g.title || g.id === 'need' ? FROM[s.from] : '', s.on && s.tools ? `${s.tools} tool${s.tools === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
            return (
              <button key={s.id} type="button" className="wk-row mcp-row" onClick={() => open(s.id)}>
                <span className="wk-name"><span className="trunc">{s.name}</span>{sub ? <span className="wk-sub trunc">{sub}</span> : null}</span>
                <span className={`mcp-st ${w.tone}`}>{w.text}</span><Icon name="next" size={16} className="faint" />
              </button>
            );
          })}</div>}
        </section>
      );
    })}
    {!groups.length ? <p className="muted mcp-none">No server called “{q.trim()}” here.</p> : null}
  </>;
}

/** Changes count from the agent's next start. Restarting keeps the chat, but stops a turn, so then it asks. */
function Restart({ agent, busy, act }: { agent: AgentView; busy: boolean; act: (w: What, b?: Record<string, unknown>) => Promise<boolean> }) {
  const [sure, setSure] = useState(false);
  if (agent.status === 'closed') return null; // it picks them up when it wakes
  const working = agent.status === 'working' || agent.status === 'needs-you';
  return (
    <div className="mcp-restart" role="status">
      <p>{sure ? `${agent.name} is ${agent.status === 'needs-you' ? 'waiting for your answer' : 'working'}. Restarting stops what it is doing now; the chat is kept.` : `${agent.name} uses your changes after a restart. The chat is kept.`}</p>
      <div className="cl-acts">
        <button className={`btn${sure ? ' danger-btn' : ' primary'}`} disabled={busy} onClick={() => { if (working && !sure) { setSure(true); return; } void act('apply', sure ? { stopTurn: true } : {}).then((ok) => setSure(!ok && !sure)); }}>{busy ? <span className="spin" /> : null}{busy ? 'Restarting' : sure ? 'Stop and restart' : 'Restart now'}</button>
        {sure ? <button className="btn ghost" onClick={() => setSure(false)}>Later</button> : null}
      </div>
    </div>
  );
}

function One({ s, agent, checking, login, other, busy, act, onGone }: { s: McpServer; agent: AgentView; checking: boolean; login: NonNullable<McpView['login']> | null; other: boolean; busy: boolean; act: (w: What, b?: Record<string, unknown>) => Promise<boolean>; onGone: () => void }) {
  const [sure, setSure] = useState(false);
  const w = stateWord(s, checking);
  const say = s.on && s.state === 'failed' ? s.error ?? 'It didn’t answer.' : s.on && s.state === 'pending' ? 'This project asks for it, and it isn’t approved yet. Approve it in Terminal with /mcp.' : null;
  return <>
    <p className="mcp-line">{[FROM[s.from], s.host, s.tools && s.on ? `${s.tools} tools` : ''].filter(Boolean).join(', ')}</p>
    {login ? (
      <SignInSteps login={login} busy={busy} onStart={() => void act('login', { id: s.id })} onCode={(code) => void act('login/code', { code })} onCancel={() => void act('login/cancel')}
        words={{ open: `Sign in to ${s.name}`, button: 'Open its page', then: 'The last page may say it can’t be reached. That’s fine: copy its whole address and come back.', paste: 'Paste that address here', box: 'Address of the last page', who: s.name }} />
    ) : <>
      <div className="card switches-card cl-sw"><SwitchRow on={s.on} disabled={busy} onChange={(on) => void act('toggle', { id: s.id, on })} label="Use in this chat" hint={s.on ? w.tone === 'need' ? 'Needs you to sign in' : w.text : s.from === 'chat' ? 'Off' : 'Off here. Other chats still use it'} /></div>
      {say ? <p className="mcp-say">{say}</p> : null}
      {s.from === 'claude.ai' && s.on && s.state === 'needs-auth' ? <>
        <a className="btn big" href="https://claude.ai/settings/connectors" target="_blank" rel="noreferrer noopener">Connect it on claude.ai</a>
        <p className="faint small">Connectors are signed in there, for your whole Claude account.</p>
      </> : null}
      {s.canSignIn && s.on ? <>
        <button className={`btn big${s.state === 'needs-auth' ? ' primary' : ''}`} disabled={busy || other} onClick={() => void act('login', { id: s.id })}>{s.state === 'needs-auth' ? 'Sign in' : 'Sign in again'}</button>
        <p className="faint small">{other ? 'Finish the other sign-in first.' : `Signs in this whole machine: every chat that uses ${s.name} gets it.`}</p>
      </> : null}
      {s.canRemove ? (sure ? (
        <div className="cl-acts"><button className="btn danger-btn" disabled={busy} onClick={() => void act('remove', { id: s.id }).then((ok) => { if (ok) onGone(); })}>Remove from {agent.name}</button><button className="btn ghost" onClick={() => setSure(false)}>Keep it</button></div>
      ) : <button className="btn ghost mcp-rm" onClick={() => setSure(true)}>Remove from this chat</button>) : null}
    </>}
  </>;
}

function Add({ have, busy, onAdd }: { have: string[]; busy: boolean; onAdd: (b: { name: string; url: string; transport: 'http' | 'sse' }) => void }) {
  const [url, setUrl] = useState(''), [name, setName] = useState<string | null>(null), [kind, setKind] = useState<'http' | 'sse' | null>(null);
  const [tried, setTried] = useState(false);
  const n = name ?? nameFrom(url), t = kind ?? transportOf(url), wrong = addProblem(n, url, have);
  return (
    <form className="form" noValidate onSubmit={(e) => { e.preventDefault(); setTried(true); if (!wrong && !busy) onAdd({ name: n.trim(), url: url.trim(), transport: t }); }}>
      <label className="field"><span>Address</span><input autoFocus type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={2000} /></label>
      <label className="field"><span>Name</span><input value={n} onChange={(e) => setName(e.target.value)} placeholder="tickets" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={40} /></label>
      <div className="field"><span>Type</span><Segmented label="Type" value={t} onChange={setKind} options={[['http', 'HTTP'], ['sse', 'SSE (older)']] as const} /></div>
      {tried && wrong ? <p className="cl-need small" role="alert">{wrong}</p> : null}
      <button className="btn primary big" disabled={busy}>{busy ? <span className="spin" /> : null}Add to this chat</button>
      <p className="faint small">Add only servers you trust: the agent reads what they send. A server that runs a program is added in Terminal.</p>
    </form>
  );
}
