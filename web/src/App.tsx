import { flushSync } from 'react-dom';
// The shell. Phone: one region at a time, bottom tabs. Desktop: list beside the open agent.
import { useCallback, useEffect, useRef, useState } from 'react';
import { slide, useSideSwipe, type SwipeDir } from './swipe.ts';
import { api } from './api.ts';
import { pendingApprovals, useStore } from './store.ts';
import { useSyncing, ago, base, byAttention, go, pendingLabel, waitLabel, statusLine, useMedia, useRoute, useVerbosity } from './util.ts';
import { DANGER, type AgentView as AgentT } from './types.ts';
import { Avatar, agentLook } from './components/Avatar.tsx';
import { AgentView } from './components/AgentView.tsx';
import { hotkeyTarget } from './components/Cards.tsx';
import { ARRIVE_MS } from '@/ui/guard';
import { Agents } from './components/Agents.tsx';
import { Box } from './components/Box.tsx';
import { PingChip } from './components/Ping.tsx';
import { Icon } from './components/Icon.tsx';
import { Inbox } from './components/Inbox.tsx';
import { NewAgent } from '@/ui/new-agent';
import { useSideOpen } from '@/ui/side';
import { AdoptSession } from '@/ui/adopt-session';
import { Palette } from './components/Palette.tsx';
import { plain } from './components/Md.tsx';
import { PasskeyNudge, SignInGate } from './components/SignIn.tsx';
import { Logo, setBadge } from './components/Logo.tsx';
import { Files } from './components/Files.tsx';
import { Monitor } from './components/Monitor.tsx';
import { LimitsBar } from './components/Usage.tsx';
import { Skeleton } from './components/Skeleton.tsx';
import { ArtifactViewer } from './components/Artifacts.tsx';
import { WORKSPACE } from './api.ts';
import { Toaster } from '@/ui/toaster';
import { ImageViewerHost } from './ui/image-viewer.tsx';

const TAB_ORDER = ['inbox', 'agents', 'monitor', 'files', 'settings'] as const;

export function App() {
  const route = useRoute();
  const desktop = useMedia('(min-width: 900px)');
  const sideOpen = useSideOpen();
  const conn = useStore((s) => s.conn);
  const updateReady = useStore((s) => s.updateReady);
  const demo = useStore((s) => s.demo);
  const host = useStore((s) => s.config?.hostLabel ?? s.host?.label ?? '');
  const approvals = useStore(pendingApprovals);
  const dialogs = useStore((s) => s.agents.filter((a) => a.dialog && !s.approvals.some((p) => p.agentId === a.id && s.decisions[p.id]?.state !== 'sending')).length);
  const agentsCount = useStore((s) => s.agents.filter((a) => a.status !== 'closed').length);
  const needs = approvals.length + dialogs;
  const syncing = useSyncing();
  const anyAgents = useStore((s) => s.agents.length > 0);
  // If nothing (live or cached) shows after 12 s, say so with a way out, instead of a blank screen.
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!syncing || anyAgents) { setStuck(false); return; }
    const t = setTimeout(() => setStuck(true), 12000);
    return () => clearTimeout(t);
  }, [syncing, anyAgents]);
  const working = useStore((s) => s.agents.some((a) => a.status === 'working'));
  const workRoot = useStore((s) => s.config?.workRoot ?? '');
  const [sheet, setSheet] = useState<null | 'new' | 'palette' | 'adopt'>(null);
  // "Add an existing session" can be asked for from the Agents list, the palette or #/adopt.
  useEffect(() => {
    const f = () => setSheet('adopt');
    const h = () => { if (location.hash === '#/adopt') { setSheet('adopt'); history.replaceState(null, '', '#/agents'); window.dispatchEvent(new HashChangeEvent('hashchange')); } };
    window.addEventListener('ccc:adopt', f);
    window.addEventListener('hashchange', h);
    h();
    return () => { window.removeEventListener('ccc:adopt', f); window.removeEventListener('hashchange', h); };
  }, []);
  // Desktop: the list column switches on its own, so the open agent stays open beside it.
  const [deskTab, setDeskTab] = useState(route.tab);
  useEffect(() => { if (!route.agent) setDeskTab(route.tab); }, [route.tab, route.agent]);
  const tab = desktop ? deskTab : route.tab;
  const pickTab = (t: typeof tab) => (e: React.MouseEvent) => {
    if (desktop && route.agent) { e.preventDefault(); setDeskTab(t); sessionStorage.setItem('ccc.tab', t); return; }
    // Phone: the page slides sideways to the new tab (left for a tab to the right, right for one to the left),
    // like a native app (swipe.ts). Without View Transitions or with reduced motion the tab just switches.
    if (desktop || route.agent || t === route.tab) return;
    e.preventDefault();
    slideToTab(t);
  };
  const slideToTab = (t: typeof tab) => {
    slide(TAB_ORDER.indexOf(t) > TAB_ORDER.indexOf(route.tab) ? 'fwd' : 'back', () => {
      flushSync(() => { history.pushState(null, '', `#/${t}`); window.dispatchEvent(new HashChangeEvent('hashchange')); });
    });
  };
  // Swipe left/right on a tab's page: the next/previous tab.
  const pageRef = useRef<HTMLElement>(null);
  const onPageSwipe = useCallback((d: SwipeDir) => {
    const i = TAB_ORDER.indexOf(route.tab) + (d === 'left' ? 1 : -1);
    if (i >= 0 && i < TAB_ORDER.length) slideToTab(TAB_ORDER[i]);
  }, [route.tab]); // eslint-disable-line react-hooks/exhaustive-deps
  useSideSwipe(pageRef, onPageSwipe, !desktop && !route.agent);
  // Inside an agent: swipe to the next/previous awake agent (pinned first, then by name, so the order stays put).
  const agentRef = useRef<HTMLElement>(null);
  const allAgents = useStore((s) => s.agents);
  const onAgentSwipe = useCallback((d: SwipeDir) => {
    const ring = allAgents.filter((a) => a.status !== 'closed' || a.id === route.agent)
      .sort((x, y) => Number(y.pinned) - Number(x.pinned) || x.name.localeCompare(y.name));
    const i = ring.findIndex((a) => a.id === route.agent);
    const next = ring[i + (d === 'left' ? 1 : -1)];
    if (i < 0 || !next) return;
    slide(d === 'left' ? 'fwd' : 'back', () => {
      flushSync(() => { history.replaceState(null, '', `#/agent/${encodeURIComponent(next.id)}`); window.dispatchEvent(new HashChangeEvent('hashchange')); });
    });
  }, [allAgents, route.agent]);
  useSideSwipe(agentRef, onAgentSwipe, !desktop && !!route.agent);
  const openNew = useCallback(() => setSheet('new'), []);
  // The New pill steps aside (fades, 140ms) while an open Inbox decision sits under it, so it never covers
  // Deny / Hold to allow on a short screen.
  const [pillAway, setPillAway] = useState(false);
  useEffect(() => {
    if (desktop) return;
    let raf = 0;
    const check = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const pill = document.querySelector('.new-pill');
        const top = pill ? pill.getBoundingClientRect().top - 12 : window.innerHeight - 140;
        const vh = window.visualViewport ? window.visualViewport.offsetTop + window.visualViewport.height : window.innerHeight;
        const away = [...document.querySelectorAll('.inbox li[data-open]')].some((el) => { const r = el.getBoundingClientRect(); return r.bottom > top && r.top < vh; });
        setPillAway(away);
      });
    };
    const mo = new MutationObserver(check);
    const main = document.querySelector('.main');
    if (main) mo.observe(main, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-open'] });
    // The soft keyboard and pinch zoom only move the visual viewport, and the layout settles a beat after a
    // resize, so check on those too and once more after the settle.
    const vv = window.visualViewport;
    let late = 0;
    const resized = () => { check(); clearTimeout(late); late = window.setTimeout(check, 250); };
    const ro = new ResizeObserver(check);
    if (main) ro.observe(main);
    document.addEventListener('scroll', check, true); window.addEventListener('resize', resized);
    vv?.addEventListener('resize', resized); vv?.addEventListener('scroll', check); check();
    return () => {
      cancelAnimationFrame(raf); clearTimeout(late); mo.disconnect(); ro.disconnect();
      document.removeEventListener('scroll', check, true); window.removeEventListener('resize', resized);
      vv?.removeEventListener('resize', resized); vv?.removeEventListener('scroll', check);
    };
  }, [desktop, route.tab]);
  const closeSheet = useCallback(() => setSheet(null), []);

  // #/new opens the new-agent sheet (home-screen shortcut, links).
  useEffect(() => {
    const f = () => { if (location.hash === '#/new') { setSheet('new'); history.replaceState(null, '', '#/inbox'); window.dispatchEvent(new HashChangeEvent('hashchange')); } };
    f(); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f);
  }, []);
  useEffect(() => { setBadge(needs); }, [needs]);

  // Global keys. Ignored while typing.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSheet((s) => (s === 'palette' ? null : 'palette')); return; }
      if (sheet || (e.target as HTMLElement)?.closest('input, textarea, select, .xterm') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'n' || e.key === 'N') { e.preventDefault(); setSheet('new'); }
      else if (e.key === 'Escape' && route.agent && !desktop) history.back();
      else if (['1', '2', '3'].includes(e.key) && desktop) {
        // Only the approval whose full card is on screen (see hotkeyTarget), never one you can't read.
        const top = approvals.find((a) => a.id === hotkeyTarget.id);
        // A key press meant for the decision before this one must not answer it (ui/guard.ts).
        if (!top || performance.now() - hotkeyTarget.at < ARRIVE_MS) return;
        // A stray keystroke must never allow something risky: 1/2 only work on approvals with no danger tag.
        const safe = !top.risk.some((r) => DANGER.includes(r));
        if (e.key === '1' && safe) void api.decide(top.id, 'allow');
        if (e.key === '2' && safe && top.canAlways) void api.decide(top.id, 'always');
        if (e.key === '3') void api.decide(top.id, 'deny');
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [sheet, route.agent, desktop, approvals]);

  // ?demo&signin previews the public sign-in page.
  if (conn === 'login' || (demo && new URLSearchParams(location.search).has('signin'))) return <SignInGate tokenScreen={<Login />} />;

  const tabs = (
    <nav className="tabbar" aria-label="Sections">
      <a href="#/inbox" onClick={pickTab('inbox')} aria-current={tab === 'inbox' ? 'page' : undefined}>
        <span className="tb-icon"><Icon name="inbox" size={22} />{needs ? <span className="badge num">{needs}</span> : null}</span><span>Inbox</span>
      </a>
      <a href="#/agents" onClick={pickTab('agents')} aria-current={tab === 'agents' ? 'page' : undefined}>
        <span className="tb-icon"><Icon name="agents" size={22} />{agentsCount ? <span className="badge num quiet-badge" aria-label={`${agentsCount} awake`}>{agentsCount}</span> : null}</span><span>Agents</span>
      </a>
      <a href="#/monitor" onClick={pickTab('monitor')} aria-current={tab === 'monitor' ? 'page' : undefined}>
        <span className="tb-icon"><Icon name="pulse" size={22} /></span><span>Monitor</span>
      </a>
      <a href="#/files" onClick={pickTab('files')} aria-current={tab === 'files' ? 'page' : undefined}>
        <span className="tb-icon"><Icon name="folder" size={22} /></span><span>Files</span>
      </a>
      <a href="#/settings" onClick={pickTab('settings')} aria-current={tab === 'settings' ? 'page' : undefined}>
        <span className="tb-icon"><Icon name="gear" size={22} /></span><span>Settings</span>
      </a>
    </nav>
  );

  const listPane = tab === 'agents' ? <Agents selected={route.agent} />
    : tab === 'settings' ? <Box />
    : tab === 'monitor' ? <Monitor />
    : tab === 'files' ? <Files agentId={WORKSPACE} cwd={workRoot} desktop={false} />
    : <Inbox desktop={desktop} onNew={openNew} current={route.agent} />;
  const titles = { inbox: 'Inbox', agents: 'Agents', monitor: 'Monitor', files: 'Files', settings: 'Settings' } as const;

  const topbar = (
    <header className={`topbar${conn === 'offline' ? ' is-offline' : ''}`}>
      <a className="brand" href="#/inbox" aria-label="CCC, Inbox">
        <Logo size={28} working={working} waiting={needs > 0} />
        <span className="brand-name">CCC</span>
      </a>
      {/* Reconnects are quiet: only a real outage (8 s+) says anything, and only as a word, never a banner. */}
      <span className={`conn c-${conn}${syncing && conn !== 'offline' && !demo ? ' syncing' : ''}`} title={conn === 'live' ? (syncing ? 'Updating' : `Connected to ${host}`) : conn === 'offline' ? 'Offline: reconnecting' : 'Connecting'}>
        {conn === 'offline' ? <><span className="st-dot" /><span className="conn-word">offline</span></> : demo ? (desktop ? 'demo' : null) : syncing ? <><span className="st-dot sync" /><span className="conn-word">updating…</span></> : desktop && conn === 'live' ? <span className="conn-word">{host}</span> : null}
      </span>
      {updateReady ? <button className="update-chip" onClick={() => location.reload()} title="A new version of CCC is on the box">Update ready</button> : null}
      <PingChip />
      <LimitsBar compact />
      <div className="topbar-actions">
        {desktop ? <button className="icon-btn" onClick={() => setSheet('palette')} aria-label="Go to (Ctrl K)" title="Go to  ⌘K"><Icon name="search" size={19} /></button> : null}
        {/* Phone: "New agent" is the pearl pill at the bottom right (thumb zone, docs/VISUAL.md rule 1), not up here. */}
        {desktop ? <button className="btn primary small new-btn" onClick={openNew} title="New agent  N" aria-label="New agent"><Icon name="plus" size={16} /><span className="new-word">New</span></button> : null}
      </div>
    </header>
  );

  if (stuck) {
    return (
      <div className="login">
        <Logo size={56} />
        <h1>Can’t reach CCC right now</h1>
        <p className="muted">The machine may be asleep or offline. It will reconnect by itself; you can also try now.</p>
        <button className="btn primary" onClick={() => location.reload()}>Try again</button>
      </div>
    );
  }

  return (
    <div className={`app ${desktop ? 'desk' : 'phone'} ${route.agent ? 'has-agent' : ''} ${desktop && route.agent && !sideOpen ? 'side-closed' : ''}`}>
      {desktop ? (
        <>
          <aside className="side" inert={desktop && route.agent && !sideOpen ? true : undefined}>
            {topbar}
            {tabs}
            <div className="side-scroll">{listPane}</div>
          </aside>
          <main className="main">
            {route.agent ? <AgentView key={route.agent} id={route.agent} pane={route.pane} desktop /> : <Welcome onNew={openNew} needs={needs} />}
          </main>
        </>
      ) : route.agent ? (
        <main className="main" ref={agentRef}><AgentView key={route.agent} id={route.agent} pane={route.pane} desktop={false} /></main>
      ) : (
        <>
          {topbar}
          <main className={`main scroll t-${route.tab}`} ref={pageRef}><h1 className="page-title">{titles[route.tab]}</h1>{listPane}</main>
          {route.tab === 'inbox' || route.tab === 'agents' ? (
            <button type="button" className={`new-pill ${pillAway ? 'away' : ''}`} onClick={openNew} tabIndex={pillAway ? -1 : undefined} aria-label="New agent" title="New agent  N"><Icon name="plus" size={20} />New agent</button>
          ) : null}
          {tabs}
        </>
      )}
      {sheet === 'new' ? <NewAgent onClose={closeSheet} /> : null}
      {sheet === 'palette' ? <Palette onClose={closeSheet} onNew={openNew} current={route.agent} /> : null}
      {sheet === 'adopt' ? <AdoptSession onClose={closeSheet} /> : null}
      <PasskeyNudge />
      <ArtifactViewer />
      <ImageViewerHost />
      <Toaster desktop={desktop} />
    </div>
  );
}

function Welcome({ onNew, needs }: { onNew: () => void; needs: number }) {
  const agents = useStore((s) => s.agents);
  const approvals = useStore(pendingApprovals);
  const verbosity = useVerbosity();
  const working = agents.filter((a) => a.status === 'working').length;
  const awake = agents.filter((a) => a.status !== 'closed').sort(byAttention);
  const asleep = agents.filter((a) => a.status === 'closed').sort((a, b) => b.lastActive - a.lastActive);
  const syncingW = useSyncing();
  if (!agents.length && syncingW) return <div className="board"><Skeleton rows={3} /></div>;
  if (!agents.length) {
    return (
      <div className="welcome">
        <h1>No agents yet</h1>
        <p className="muted">Start one: say what it should do and pick a folder.</p>
        <div className="actions center"><button className="btn primary" onClick={onNew}><Icon name="plus" size={16} />New agent<kbd>N</kbd></button></div>
      </div>
    );
  }
  return (
    <div className="board">
      <header className="board-head">
        <h1>{needs ? `${needs} waiting on you` : working ? `${working} working` : 'All quiet'}</h1>
        <p className="muted">{[working && `${working} working`, `${awake.length} awake`, asleep.length && `${asleep.length} asleep`].filter(Boolean).join(' · ')}</p>
      </header>
      <div className="tiles">{awake.map((a) => <Tile key={a.id} a={a} waiting={approvals.some((p) => p.agentId === a.id) || !!a.dialog} line={a.unread && a.status === 'idle' ? 'New result' : statusLine(a, approvals)} detail={approvals.find((p) => p.agentId === a.id)?.summary ?? a.dialog?.options.map((o) => o.label).join(' · ')} />)}</div>
      {asleep.length ? (<>
        <h2 className="sec-h"><Icon name="moon" size={15} />Asleep <span className="count num">{asleep.length}</span></h2>
        <div className="tiles small">{asleep.map((a) => <Tile key={a.id} a={a} waiting={false} line={a.lastText ? plain(a.lastText) : 'Asleep'} />)}</div>
      </>) : null}
      {verbosity === 'minimal' ? null : <dl className="keys">
        <div><dt><kbd>⌘K</kbd></dt><dd>Go to anything</dd></div>
        <div><dt><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd></dt><dd>Allow · Always · Deny</dd></div>
        <div><dt><kbd>[</kbd><kbd>]</kbd></dt><dd>Previous · next agent</dd></div>
        <div><dt><kbd>N</kbd></dt><dd>New agent</dd></div>
      </dl>}
    </div>
  );
}

function Tile({ a, waiting, line, detail }: { a: AgentT; waiting: boolean; line: string; detail?: string }) {
  const v = useVerbosity();
  const approvals = useStore(pendingApprovals);
  const n = approvals.filter((p) => p.agentId === a.id).length;
  if (v === 'minimal') {
    return (
      <button className={`tile mini ${waiting ? 'wait' : ''} st-${a.status}`} onClick={() => go(`agent/${a.id}`)} style={{ ['--h' as string]: agentLook(a.id).hue }}>
        <Avatar agent={a} size={48} waiting={waiting} />
        <span className="row-name">{a.name}{a.notify === false ? <span className="muted-glyph" title="Muted" aria-label="Muted"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 16V11a6 6 0 019.5-4.9M18 11v5l1.5 2H8M10 20.5h4M4 4l16 16" /></svg></span> : null}</span>
        {waiting ? <span className="pill p-need">{waitLabel(a) || 'needs you'}</span>
          : a.status === 'working' ? <span className="pill p-work">working</span>
          : a.unread ? <span className="pill p-done">new</span>
          : <span className="faint small">{a.status === 'closed' ? 'asleep' : 'idle'}</span>}
      </button>
    );
  }
  return (
    <button className={`tile ${waiting ? 'wait' : ''} st-${a.status}`} onClick={() => go(`agent/${a.id}`)} style={{ ['--h' as string]: agentLook(a.id).hue }}>
      <span className="tile-top">
        <Avatar agent={a} size={44} waiting={waiting} />
        <span className="tile-name">
          <span className="row-name">{a.name}</span>
          <span className="faint small trunc">{base(a.cwd)} · {ago(a.lastActive)}</span>
        </span>
      </span>
      <span className={`tile-line ${waiting ? 'wait' : a.unread && a.status === 'idle' ? 'fresh' : ''}`}>{line}</span>
      {waiting && detail ? <span className="tile-cmd">{detail}</span> : a.lastText && a.status !== 'closed' ? <span className="tile-last">{plain(a.lastText)}</span> : null}
    </button>
  );
}

function Login() {
  return (
    <div className="login">
      <Logo size={64} />
      <h1>CCC</h1>
      <p className="muted">Open the login link the daemon printed, or run:</p>
      <pre className="cmd"><code>node bin/ccc.mjs url</code></pre>
      <p className="faint small">Or try it with sample data: <a href="/?demo">demo mode</a>.</p>
    </div>
  );
}


