import { flushSync } from 'react-dom';
// The shell. Phone: one region at a time, bottom tabs. Desktop: list beside the open agent.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { slide, useSideSwipe, type SwipeDir } from './swipe.ts';
import { api } from './api.ts';
import { pendingApprovals, useStore } from './store.ts';
import { useSyncing, useMedia, useRoute } from './util.ts';
import { DANGER } from './types.ts';
import { AgentView } from './components/AgentView.tsx';
import { hotkeyTarget } from './components/Cards.tsx';
import { ARRIVE_MS } from '@/ui/guard';
import { Agents } from './components/Agents.tsx';
import { Box, settingsTitle } from './components/Box.tsx';
import { PingChip } from './components/Ping.tsx';
import { Icon } from './components/Icon.tsx';
import { Inbox } from './components/Inbox.tsx';
import { VoiceStrip } from './components/VoiceBar.tsx';
import { NewAgent } from '@/ui/new-agent';
import { useSideOpen } from '@/ui/side';
import { Sidebar } from '@/ui/sidebar';
import { inboxLine } from '@/ui/deck-order';
import { agentsLine, monitorLine } from '@/ui/page-lines';
import { AdoptSession } from '@/ui/adopt-session';
import { Palette } from './components/Palette.tsx';
import { PasskeyNudge, SignInGate } from './components/SignIn.tsx';
import { Logo, setBadge } from './components/Logo.tsx';
import { Files } from './components/Files.tsx';
import { Made } from './components/Made.tsx';
import { Monitor } from './components/Monitor.tsx';
import { LimitsBar } from './components/Usage.tsx';
import { ArtifactViewer } from './components/Artifacts.tsx';
import { WORKSPACE } from './api.ts';
import { useShareAsks } from './components/Previews.tsx';
import { Toaster } from '@/ui/toaster';
import { ImageViewerHost } from './ui/image-viewer.tsx';

const TAB_ORDER = ['inbox', 'agents', 'files', 'monitor', 'settings'] as const;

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
  const { asks, onAsked } = useShareAsks();
  const needs = approvals.length + dialogs + asks.length;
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
  const machine = useStore((s) => s.host);
  const tab = route.tab;
  const pickTab = (t: typeof tab) => (e: React.MouseEvent) => {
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
  // Each page keeps its place: open a setting and come back to where you were; a page inside starts at its top.
  const spots = useRef<Record<string, number>>({});
  const here = `${route.tab}/${route.sub ?? ''}`;
  useLayoutEffect(() => {
    const el = pageRef.current; if (!el) return;
    el.scrollTop = route.sub ? 0 : spots.current[here] ?? 0;
    const f = () => { spots.current[here] = el.scrollTop; };
    el.addEventListener('scroll', f, { passive: true });
    return () => el.removeEventListener('scroll', f);
  }, [here, desktop, route.agent]); // eslint-disable-line react-hooks/exhaustive-deps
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

  const titles = { inbox: 'Inbox', agents: 'Agents', monitor: 'Monitor', files: 'Files', settings: 'Settings' } as const;
  const icons = { inbox: 'inbox', agents: 'agents', files: 'folder', monitor: 'pulse', settings: 'gear' } as const;
  // Phone: four sections with New agent in the middle, under the thumb. Settings is the gear in the top bar.
  const tabLink = (t: 'inbox' | 'agents' | 'files' | 'monitor') => (
    <a key={t} href={`#/${t}`} onClick={pickTab(t)} aria-current={tab === t ? 'page' : undefined}>
      <span className="tb-icon"><Icon name={icons[t]} size={22} />{t === 'inbox' && needs ? <span className="badge num">{needs}</span> : null}</span><span>{titles[t]}</span>
    </a>
  );
  const tabs = (
    <nav className="tabbar" aria-label="Sections">
      {tabLink('inbox')}{tabLink('agents')}
      <button type="button" className="tb-new" onClick={openNew} aria-label="New agent" title="New agent  N"><Icon name="plus" size={24} /></button>
      {tabLink('files')}{tabLink('monitor')}
    </nav>
  );

  const browsing = tab === 'files' && route.sub === 'all';
  const listPane = tab === 'agents' ? <Agents selected={null} />
    : tab === 'settings' ? <Box sub={route.sub} desktop={desktop} />
    : tab === 'monitor' ? <Monitor />
    : tab === 'files' ? (browsing ? <Files agentId={WORKSPACE} cwd={workRoot} desktop={desktop} /> : <Made />)
    : <Inbox desktop={desktop} onNew={openNew} asks={asks} onAsked={onAsked} />;
  // The page's name never changes; what is going on is the line under it (owner, 29 Dec 2026).
  // A page inside Settings or Files has its own name, with the way back above it.
  const inside = browsing ? 'All files' : tab === 'settings' && !desktop ? settingsTitle(route.sub) : null;
  const awake = allAgents.filter((a) => a.status !== 'closed').length;
  const line = tab === 'inbox' ? (anyAgents ? inboxLine(needs, allAgents.filter((a) => a.status === 'working').length) : '')
    : tab === 'agents' ? agentsLine(awake, allAgents.length - awake)
    : tab === 'monitor' ? monitorLine(machine)
    : tab === 'files' ? 'What your agents made, newest first.' : 'Each line shows what it is set to now.';
  const heading = (
    <header className="page-head">
      {inside ? <a className="page-back" href={`#/${tab}`}><Icon name="back" size={17} />{titles[tab]}</a> : null}
      <h1 className="page-title">{inside ?? titles[tab]}</h1>
      {!inside && line ? <p className="page-sub">{line}</p> : null}
    </header>
  );

  const brand = (<>
    <a className="brand" href="#/inbox" aria-label="CCC, Inbox">
      <Logo size={28} working={working} waiting={needs > 0} />
      <span className="brand-name">CCC</span>
    </a>
    {/* Reconnects are quiet: only a real outage (8 s+) says anything, and only as a word, never a banner. */}
    <span className={`conn c-${conn}${syncing && conn !== 'offline' && !demo ? ' syncing' : ''}`} title={conn === 'live' ? (syncing ? 'Updating' : `Connected to ${host}`) : conn === 'offline' ? 'Offline: reconnecting' : 'Connecting'}>
      {conn === 'offline' ? <><span className="st-dot" /><span className="conn-word">offline</span></> : demo ? (desktop ? 'demo' : null) : syncing ? <><span className="st-dot sync" /><span className="conn-word">updating…</span></> : desktop && conn === 'live' ? <span className="conn-word">{host}</span> : null}
    </span>
    {updateReady ? <button className="update-chip" onClick={() => location.reload()} title="A new version of CCC is on the box">Update ready</button> : null}
  </>);
  const topbar = (
    <header className={`topbar${conn === 'offline' ? ' is-offline' : ''}`}>
      {brand}
      <PingChip />
      <LimitsBar compact />
      <div className="topbar-actions">
        <a className="icon-btn" href="#/settings" onClick={pickTab('settings')} aria-label="Settings" aria-current={tab === 'settings' ? 'page' : undefined}><Icon name="gear" size={21} /></a>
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
      <VoiceStrip here={route.agent ? `agent/${route.agent}` : `${route.tab}/${route.sub ?? ''}`} />
      {desktop ? (
        <>
          <aside className="side" inert={desktop && route.agent && !sideOpen ? true : undefined}>
            <Sidebar brand={brand} current={route.agent} onNew={openNew} onFind={() => setSheet('palette')}
              sections={TAB_ORDER.map((t) => ({ id: t, label: titles[t], icon: icons[t], on: !route.agent && tab === t, count: t === 'inbox' ? needs : 0 }))} />
          </aside>
          <main className="main">
            {route.agent ? <AgentView key={route.agent} id={route.agent} pane={route.pane} desktop />
              : <div className={`desk-page t-${tab === 'files' && !browsing ? 'made' : tab}`} key={`${tab}${browsing}`}><div className="desk-in">{heading}{listPane}</div></div>}
          </main>
        </>
      ) : route.agent ? (
        <main className="main" ref={agentRef}><AgentView key={route.agent} id={route.agent} pane={route.pane} desktop={false} /></main>
      ) : (
        <>
          {topbar}
          <main className={`main scroll t-${tab === 'files' && !browsing ? 'made' : tab}`} ref={pageRef}>{heading}{listPane}</main>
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


