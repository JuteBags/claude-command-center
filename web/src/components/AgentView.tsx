// Depth 1: one agent. Header (who, what it's doing), panes Chat · Work · Terminal, then what waits on
// you docked above the composer so your thumb finds it in the same place every time.
import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAttachments, loadDraft, saveDraft, attach as attachFiles, take as takeAttachments, remove as removeAttachment, retry as retryAttachment } from '../attachments.ts';
import { api, attachmentText, loadChat, loadOlder, setFocus, type Upload } from '../api.ts';
import { getState, pendingApprovals, toast, useStore } from '../store.ts';
import { MODE_LABEL, MODE_HINT, type AgentView as A, type ChatItem, type PermissionMode } from '../types.ts';
import { ago, base, byAttention, changes, clock, diffCount, getVoiceSilence, useVoiceCap, go, kTokens, pendingLabel, waitLabel, doingLine, prettyActivity, shortPath, statusLine, toolDiff, useMedia, useTick, useVerbosity, useSyncing } from '../util.ts';
import { unframe } from '../frames.ts';
import { insertAt, mirrorBox, type Span } from '../sync.ts';
import { Avatar } from './Avatar.tsx';
import { DialogCard, Diff } from './Cards.tsx';
import { DockedDecision, headTitle } from '@/ui/decision';
import { Icon } from './Icon.tsx';
import { reportEvent } from '../report.ts';
import { Reply } from './Mdx.tsx';
import { Md } from './Md.tsx';
import { PingChip } from './Ping.tsx';
import { NotesTab, stripNotes } from './Procs.tsx';
import { Copyable } from './Code.tsx';
import { AgentPreviews } from './Previews.tsx';
import { AgentHeader, AgentTabs } from '@/ui/agent-header';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { PanelRightClose } from 'lucide-react';
import { toggleSide } from '@/ui/side';
import { Sheet } from './Sheet.tsx';
import { Files } from './Files.tsx';
import { useArtifactList, type Artifact } from './Artifacts.tsx';
import { MadeLinks, Work } from './Work.tsx';
import { CAP_WARN_MS, HINT_MS, UPLOAD_CAP_MIN } from '../silence.ts';
import { VoiceRefused, retryLiveVoice, startLiveVoice, startRecording, voiceSupported, type LiveVoice, type LiveVoiceState, type Recorder } from '../voice.ts';
import { ChatSkeleton } from '@/ui/skeleton';
const TerminalLazy = lazy(() => import('./Terminal.tsx').then((m) => ({ default: m.Terminal })));
const Terminal = (p: { id: string; running: boolean; onWake: () => void }) => <Suspense fallback={<div className="term-wrap" />}><TerminalLazy {...p} /></Suspense>;

type Pane = 'chat' | 'work' | 'files' | 'terminal';
/** Laptop: what sits beside the chat. Remembered; "chat only" is remembered too. */
type Beside = 'work' | 'term' | 'none';
const besideNow = (): Beside => { const v = localStorage.getItem('ccc.beside'); return v === 'work' || v === 'term' || v === 'none' ? v : localStorage.getItem('ccc.split') === '1' ? 'term' : 'work'; };

function splitLayout() {
  try { const l = JSON.parse(localStorage.getItem('ccc.splitLayout') ?? ''); return l && typeof l.main === 'number' && typeof l.term === 'number' ? l : undefined; } catch { return undefined; }
}
/** The width dragged for Work, in percent; null: the default. */
function workWidth() { const n = Number(localStorage.getItem('ccc.workWidth')); return n > 5 && n < 80 ? n : null; }

export function AgentView({ id, pane, desktop }: { id: string; pane: Pane; desktop: boolean }) {
  const syncing = useSyncing();
  useTick();
  const agent = useStore((s) => s.agents.find((a) => a.id === id || a.name === id));
  const all = useStore((s) => s.agents);
  const approvals = useStore(pendingApprovals);
  const held = useStore((s) => (agent ? s.chats[agent.id] : undefined));
  // Messages as the owner reads them, without the frames meant for Claude (frames.ts).
  const chat = useMemo(() => held?.map((c) => unframe(c, stripNotes)), [held]);
  const timeout = useStore((s) => s.config?.approvalTimeoutSec);
  const wide = useMedia('(min-width: 1360px)');
  const roomy = useMedia('(min-width: 1180px)');
  const [menu, setMenu] = useState(false);
  const v = useVerbosity();
  const [beside, setBesideS] = useState<Beside>(besideNow);
  const setBeside = (b: Beside) => { setBesideS(b); localStorage.setItem('ccc.beside', b); };
  const [viewing, setViewing] = useState(false); // a picture, page or diff is open in Work

  useEffect(() => {
    if (!agent) return;
    setFocus(agent.id);
    if (!chat) void loadChat(agent.id);
    if (agent.unread) void api.seen(agent.id);
    return () => setFocus(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent?.id]);

  // Replies that arrive while you're reading are already seen.
  useEffect(() => { if (agent?.unread && document.visibilityState === 'visible') void api.seen(agent.id); }, [agent?.unread, agent?.id]);

  // Peers for ‹ ›: the same order as the roster, waiting first.
  const peers = useMemo(() => all.filter((a) => a.status !== 'closed' || a.id === agent?.id).sort(byAttention), [all, agent?.id]);
  const idx = agent ? peers.findIndex((p) => p.id === agent.id) : -1;
  const step = (d: number) => { if (peers.length > 1) go(`agent/${peers[(idx + d + peers.length) % peers.length].id}${pane !== 'chat' ? `/${pane}` : ''}`, true); };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      // Ctrl/⌘+B toggles the sidebar from anywhere but the terminal (Ctrl+B belongs to the TUI there).
      if (desktop && (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'b' && !(e.target as HTMLElement)?.closest('.xterm')) { e.preventDefault(); toggleSide(); return; }
      if ((e.target as HTMLElement)?.closest('input, textarea, .xterm') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (desktop && (e.key === 'b' || e.key === 'B')) { toggleSide(); return; }
      if (e.key === '[') step(-1);
      else if (e.key === ']') step(1);
      else if (e.key === 't' || e.key === 'T') setPaneTo(pane === 'terminal' ? 'chat' : 'terminal');
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  // Every hook stays above the early returns below: a page opened straight on #/agent/<id> renders first
  // without the agent (still syncing), then with it, and React needs the same hooks both times.
  // The tab's count is the list it shows (the box's files too), refreshed as turns end.
  const turns = useMemo(() => (chat ?? []).filter((i) => i.kind === 'turn').length, [chat]);
  const arts = useArtifactList(agent?.id ?? '', agent?.cwd ?? '', chat, pane === 'work' ? chat?.length ?? 0 : turns);
  // Waking: from Wake, or from a message sent while asleep. "Starting…" until it's really up (10–30 s on a
  // long conversation). Messages sent meanwhile show as pending until they land in the conversation.
  const [waking, setWaking] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]);
  const up = agent?.status === 'idle' || agent?.status === 'working' || agent?.status === 'needs-you';
  useEffect(() => { if (up) setWaking(false); }, [up]);
  useEffect(() => {
    if (!pending.length || !chat) return;
    const sent = new Set(chat.filter((c) => c.kind === 'user' || c.kind === 'command').map((c) => stripNotes((c as { text: string }).text).trim()));
    setPending((p) => p.filter((x) => x.voice || !sent.has(x.text.trim())));
  }, [chat]); // eslint-disable-line react-hooks/exhaustive-deps
  // Queued text that Claude put back into its input box (after Stop) is shown by the draft card instead.
  useEffect(() => {
    const d = agent?.draft?.replace(/\s+/g, ' ');
    if (d) setPending((p) => p.filter((x) => x.voice || !d.includes(x.text.trim().replace(/\s+/g, ' ').slice(0, 200))));
  }, [agent?.draft]); // eslint-disable-line react-hooks/exhaustive-deps

  // The dock shows one at a time, oldest first, including one whose answer is on its way (it reads "Allowing").
  // A hook, so it stays above the early returns (tester: React #310 when the page opens before the agent syncs).
  // useStore keeps the old array when the new one is shallow-equal, so the fresh filter doesn't re-render.
  const docked = useStore((s) => s.approvals.filter((p) => p.agentId === agent?.id).sort((a, b) => a.createdAt - b.createdAt));

  if (!agent && syncing) return <div className="agent"><ChatSkeleton /></div>;
  if (!agent) {
    return <div className="agent-missing"><p className="muted">No agent “{id}”. It may have been archived.</p><button className="btn" onClick={() => go('agents')}>All agents</button></div>;
  }

  const mine = approvals.filter((p) => p.agentId === agent.id).sort((a, b) => a.createdAt - b.createdAt);
  const dockTotal = docked.length + (agent.dialog && !docked.length ? 1 : 0);
  const files = changes(chat ?? []);
  const canBeside = (b: Beside) => desktop && (b === 'term' ? wide : b === 'work' ? roomy : false);
  const setPaneTo = (p: Pane) => {
    const b: Beside | null = p === 'terminal' ? 'term' : p === 'work' ? 'work' : null;
    // With room, Terminal and Work open beside the chat, and the same tab closes them again.
    if (b && canBeside(b)) {
      if (pane === 'chat') setBeside(beside === b ? 'none' : b);
      else { setBeside(b); if (pane !== 'files' || b === 'work') go(`agent/${agent.id}`, true); }
      return;
    }
    // Chat only (owner, 6 Dec 2026): Chat while the chat is already the main pane closes what is beside it.
    if (p === 'chat' && pane === 'chat' && canBeside(beside)) { setBeside('none'); return; }
    if (p === 'work') { sessionStorage.removeItem(`ccc.art.${agent.id}`); setViewing(false); }
    go(`agent/${agent.id}${p === 'chat' ? '' : `/${p}`}`, true);
  };
  const showSplit = beside === 'term' && canBeside('term');
  const showWork = beside === 'work' && canBeside('work') && pane === 'chat';
  // The tab bar shows the main pane; the Terminal tab carries an "open beside" mark while the split is on.
  const starting = !up && (waking || agent.status === 'starting');
  const wake = () => { setWaking(true); navigator.vibrate?.(10); void api.open(agent.id, undefined, agent.name).catch(() => setWaking(false)); };
  const onQueued = (text: string, voice = false) => {
    const at = Date.now() + Math.random();
    setPending((p) => [...p, { text, at, voice }]);
    if (!voice && agent.status !== 'working') setWaking(true);
    return at;
  };
  const dropPending = (at: number) => setPending((p) => p.filter((x) => x.at !== at));

  return (
    <div className={`agent ${showSplit ? 'split' : ''}`}>
      <AgentHeader agent={agent} onSide={desktop ? toggleSide : undefined} mine={mine} approvals={approvals} desktop={desktop} starting={starting}
        onBack={() => (history.length > 1 ? history.back() : go('inbox'))} onWake={wake} onMenu={() => setMenu(true)} />

      {v !== 'minimal' ? <div className="ah-meta">
        <span title={agent.cwd}><Icon name="folder" size={14} />{base(agent.cwd)}</span>
        <span className={`mode-chip m-${agent.mode}`}>{MODE_LABEL[agent.mode]}</span>
        {agent.model ? <span>{agent.model}</span> : null}
        {agent.stats?.costUsd != null ? <span className="num" title="Cost of this session">${agent.stats.costUsd.toFixed(2)}</span> : agent.usage.contextTokens ? <span className="num" title="Context in use">{kTokens(agent.usage.contextTokens)} ctx</span> : null}
        {agent.subagents.length ? <span>{agent.subagents.length} sub-agent{agent.subagents.length > 1 ? 's' : ''}</span> : null}
        {agent.background ? <span>{agent.background}</span> : null}
      </div> : null}

      <AgentTabs active={pane} beside={showSplit ? 'terminal' : showWork ? 'work' : undefined} counts={{ work: arts.list.length + files.filter((f) => !arts.list.some((a) => a.ref === f.path)).length }} onPick={setPaneTo} />

      {/* Chat | terminal, with a drag handle between them (shadcn Resizable = react-resizable-panels). One tree either way,
          so opening or closing the terminal never remounts the chat (its scroll and the composer text stay). The split
          is remembered, and the terminal keeps at least ~MIN_COLS columns. */}
      <Group orientation="horizontal" className="agent-body" onLayoutChanged={(l) => { if (showSplit) localStorage.setItem('ccc.splitLayout', JSON.stringify(l)); else if (showWork && l.work) localStorage.setItem('ccc.workWidth', String(l.work)); }}>
        <Panel id="main" minSize={showSplit || showWork ? '420px' : undefined} className="agent-panel">
          <div className="agent-main">
            {pane === 'terminal' && !showSplit
              ? <Terminal id={agent.id} running={agent.running} onWake={wake} />
              : pane === 'work' ? <Work agentId={agent.id} cwd={agent.cwd} arts={arts} files={files} loading={!chat} desktop={desktop} onView={setViewing} />
              : pane === 'files' ? <Files agentId={agent.id} cwd={agent.cwd} desktop={desktop} />
              : <Chat items={chat} arts={arts.list} agent={agent} pending={pending} starting={starting} onWake={wake} />}
            {pane === 'chat' || (pane === 'terminal' && showSplit) || (pane === 'work' && !desktop && !viewing) ? (
              <div className="dock">
                {docked[0] ? (
                  <DockedDecision key={docked[0].id} a={docked[0]} agent={agent} of={dockTotal > 1 ? `1 of ${dockTotal}` : undefined} hotkeys={desktop} timeoutSec={timeout} />
                ) : null}
                {agent.dialog && !docked.length ? <DialogCard key={agent.dialog.key} agent={agent} dialog={agent.dialog} /> : null}
                {!docked.length && !agent.dialog ? <NextUp current={agent.id} /> : null}
                <Composer agent={agent} desktop={desktop} onQueued={onQueued} dropPending={dropPending} />
              </div>
            ) : null}
          </div>
        </Panel>
        {showSplit || showWork ? <Separator className="split-sep" /> : null}
        {showWork ? (
          <Panel id="work" minSize="280px" maxSize="480px" defaultSize={workWidth() ? `${workWidth()}%` : '340px'} className="agent-panel">
            <Work beside agentId={agent.id} cwd={agent.cwd} arts={arts} files={files} loading={!chat} desktop />
          </Panel>
        ) : null}
        {showSplit ? (
          <Panel id="term" minSize="380px" defaultSize={`${splitLayout()?.term ?? 46}%`} className="agent-panel">
            <aside className="agent-term">
              <div className="term-head">
                <span>Terminal</span>
                <button className="icon-btn term-close" onClick={() => setBeside('none')} title="Close the terminal: chat only  (T)" aria-label="Close the terminal"><PanelRightClose size={17} /></button>
              </div>
              <Terminal id={agent.id} running={agent.running} onWake={wake} />
            </aside>
          </Panel>
        ) : null}
      </Group>

      {menu ? <AgentMenu agent={agent} onClose={() => setMenu(false)} peers={peers.length > 1 ? { at: idx + 1, of: peers.length, step } : null} /> : null}
    </div>
  );
}

// ---------- chat ----------

type Tool = Extract<ChatItem, { kind: 'tool' }>;
type Block = { kind: 'item'; item: ChatItem } | { kind: 'steps'; id: string; items: Tool[] };
function blocks(items: ChatItem[]): Block[] {
  const out: Block[] = [];
  for (const it of items) {
    if (it.kind === 'tool') {
      const last = out[out.length - 1];
      if (last?.kind === 'steps') last.items.push(it); else out.push({ kind: 'steps', id: it.id, items: [it] });
    } else out.push({ kind: 'item', item: it });
  }
  return out;
}

/** A turn: what you asked, the work in between, and the final reply (the last assistant message). */
interface Turn { id: string; ask: ChatItem | null; work: ChatItem[]; final: Extract<ChatItem, { kind: 'assistant' }> | null; notices: ChatItem[]; done: boolean; ms: number }
function turns(items: ChatItem[], live: boolean): Turn[] {
  const out: Turn[] = [];
  let cur: Turn | null = null;
  for (const it of items) {
    if (it.kind === 'user' || it.kind === 'command' || it.kind === 'peer') { cur = { id: it.id, ask: it, work: [], final: null, notices: [], done: false, ms: 0 }; out.push(cur); continue; }
    // A compaction stands on its own between turns, never tucked inside the previous turn's work.
    if (it.kind === 'system' && it.compact) { out.push({ id: it.id, ask: it, work: [], final: null, notices: [], done: true, ms: 0 }); cur = null; continue; }
    if (!cur) { cur = { id: `pre-${it.id}`, ask: null, work: [], final: null, notices: [], done: false, ms: 0 }; out.push(cur); }
    if (it.kind === 'turn') { cur.done = true; cur.ms = it.ms; cur = null; continue; }
    if (it.kind === 'notice') { cur.notices.push(it); continue; }
    cur.work.push(it);
  }
  // The final reply is the last assistant message of a finished turn. The turn still running has none yet.
  out.forEach((t, i) => {
    if (live && i === out.length - 1 && !t.done) return;
    for (let j = t.work.length - 1; j >= 0; j--) {
      const w = t.work[j];
      if (w.kind === 'assistant') { t.final = w; t.work = t.work.filter((x) => x !== w); break; }
      if (w.kind === 'tool') break; // ended on a tool: nothing to promote
    }
  });
  return out;
}

function took(t: Turn): number {
  if (t.ms) return t.ms;
  const start = t.ask ? Date.parse(t.ask.ts) : NaN;
  const end = Date.parse((t.final ?? t.work[t.work.length - 1])?.ts ?? '');
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
}
function dur(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60 ? `${s % 60}s` : ''}`.trim() : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Turns drawn at first, and added each time the owner scrolls near the top (#27). */
const WINDOW = 30;

/** A message sent while the agent can't take it yet; `voice` is a voice note still being written down. */
interface Pending { text: string; at: number; voice?: boolean }

function Chat({ items, arts, agent, pending = [], starting, onWake }: { items: ChatItem[] | undefined; arts: Artifact[]; agent: A; pending?: Pending[]; starting?: boolean; onWake?: () => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [below, setBelow] = useState(false);
  const live = agent.status === 'working' || agent.status === 'starting' || agent.status === 'needs-you';
  const ts = useMemo(() => turns(items ?? [], live), [items, live]);
  // Only the latest turns are drawn (#27): a long chat paints at once on a phone. Scrolling near the top shows more,
  // then asks the server for older items when this page holds no more.
  const more = useStore((s) => !!s.chatMore[agent.id]);
  const [win, setWin] = useState(WINDOW);
  const [older, setOlder] = useState(false);
  /** Set just before turns are added at the top: the row at the top of the screen, and where it was. Each layout until
   *  the bigger window is drawn puts that row back where it was, so what you were reading never moves. */
  const anchor = useRef<{ node: Element; y: number; win: number } | null>(null);
  const pin = (el: HTMLElement, w: number) => {
    const top = el.getBoundingClientRect().top;
    // The message being read, not its turn: older items can add to the top of the same turn, which would keep the
    // turn in place but push the message down (#32: 10 px).
    const node = [...el.querySelectorAll('.chat-inner .msg')].find((c) => c.getBoundingClientRect().bottom > top + 1)
      ?? [...(el.firstElementChild?.children ?? [])].find((c) => !c.classList.contains('chat-older') && c.getBoundingClientRect().bottom > top + 1);
    anchor.current = node ? { node, y: node.getBoundingClientRect().top, win: w } : null;
  };
  const shown = ts.length > win ? ts.slice(-win) : ts;

  // "New" shows only for something new at the bottom, not for older items put in at the top.
  const tail = `${items?.[items.length - 1]?.id ?? ''}|${pending.length}`;
  const lastTail = useRef(tail);
  useLayoutEffect(() => {
    const el = scroller.current; if (!el) return;
    const grew = tail !== lastTail.current; lastTail.current = tail;
    // Only the render that draws the bigger window moves the position (items arriving first change nothing on screen).
    const a = anchor.current;
    if (a) {
      if (a.node.isConnected) el.scrollTop += a.node.getBoundingClientRect().top - a.y;
      if (a.win === win || !a.node.isConnected) anchor.current = null;
      return;
    }
    if (stick.current) el.scrollTop = el.scrollHeight; else if (grew) setBelow(true);
  }, [ts.length, items, pending.length, win]);
  useLayoutEffect(() => { stick.current = true; anchor.current = null; setWin(WINDOW); const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [agent.id]);
  // An image that finishes loading grows the log: stay pinned to the bottom if we were there.
  useEffect(() => {
    const f = () => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; };
    window.addEventListener('ccc:grew', f);
    return () => window.removeEventListener('ccc:grew', f);
  }, []);

  /** Show earlier turns: more of what's held, or (none left here) the next older page from the server. */
  const earlier = () => {
    const el = scroller.current;
    if (!el || anchor.current || older) return;
    if (ts.length > win) { pin(el, win + WINDOW); setWin(win + WINDOW); }
    else if (more) {
      // Older items land above the window (not drawn yet), then the window grows with the position kept.
      const target = win + WINDOW;
      setOlder(true);
      pin(el, target);
      void loadOlder(agent.id).finally(() => { setOlder(false); setWin((w) => Math.max(w, target)); });
    }
  };
  const onScroll = () => {
    const el = scroller.current!;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (stick.current) setBelow(false);
    if (el.scrollTop <= 400) earlier();
  };
  const toEnd = () => { const el = scroller.current!; el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }); setBelow(false); };

  return (
    <div className="chat" ref={scroller} onScroll={onScroll}>
      <div className="chat-inner">
        {!items ? <ChatSkeleton /> : null}
        {items && !items.length && agent.status !== 'working' ? (
          <div className="chat-empty">
            <Avatar agent={agent} size={56} />
            <p className="muted">{starting ? 'Starting…' : agent.status === 'closed' ? 'Asleep. Wake it, or just send a message.' : 'Nothing yet. Say what it should do.'}</p>
            {agent.status === 'closed' && !starting && onWake ? <button className="btn primary" onClick={onWake}><Icon name="power" size={16} />Wake {agent.name}</button> : null}
          </div>
        ) : null}
        {items?.length && (ts.length > win || more) ? <button className="chat-older faint small" onClick={earlier} disabled={older}>{older ? <><span className="spin" /> Loading earlier messages…</> : 'Earlier messages'}</button> : null}
        {shown.map((t, i) => (
          // Notes for this agent (a process of its stopped) sit in time order: before the first turn after them.
          <Fragment key={t.id}><TurnView t={t} arts={arts} agent={agent} running={live && i === shown.length - 1 && !t.done} /></Fragment>
        ))}
        {pending.map((p) => (
          <div key={p.at} className="msg user pending"><div className="bubble">{p.voice ? <span className="voice-pending"><Icon name="mic" size={15} />{p.text}</span> : <Md text={p.text} fileBase={agent.id} />}</div>
            <span className="faint small pending-note"><span className="spin" />{starting || agent.status === 'closed' ? 'Will send when it’s awake'
              : agent.draft ? 'Waits for the returned text: send or discard it'
              : agent.status === 'working' || agent.status === 'needs-you' ? (p.voice ? 'Writing it down · sends after this turn' : 'Queued · sends after this turn') : p.voice ? 'Writing it down…' : 'Sending…'}</span></div>
        ))}
        {agent.status === 'closed' && ts.length && !starting && !pending.length && onWake ? (
          <div className="asleep-bar"><Icon name="moon" size={16} /><span>Asleep. Its conversation is kept.</span><button className="btn small primary" onClick={onWake}>Wake</button></div>
        ) : null}
        {/* Working, but no running turn shows it (a prompt handed to a running turn, a background task's
            turn, a message still being typed in): one live row at the bottom, always. */}
        {agent.status === 'working' && (!ts.length || ts[ts.length - 1].done) ? (
          <Progress agent={agent} steps={0} since={agent.turnStart ? new Date(agent.turnStart).toISOString() : undefined} />
        ) : null}
      </div>
      {below ? <button className="jump" onClick={toEnd}><Icon name="down" size={16} />New</button> : null}
    </div>
  );
}

/** After you answer, the next agent that waits on you, one tap away. */
function NextUp({ current }: { current: string }) {
  const approvals = useStore(pendingApprovals);
  const next = useStore((s) => s.agents.filter((a) => a.id !== current && (a.dialog || approvals.some((p) => p.agentId === a.id)))
    .sort((a, b) => (a.needsSince ?? a.lastActive) - (b.needsSince ?? b.lastActive))[0]);
  if (!next) return null;
  const first = approvals.filter((p) => p.agentId === next.id).sort((a, b) => a.createdAt - b.createdAt)[0];
  return (
    <button className="next-up" onClick={() => go(`agent/${next.id}`, true)} title={`${next.name}: ${waitLabel(next)}`}>
      <Avatar agent={{ id: next.id, status: 'idle', unread: false }} size={24} /><span className="trunc"><b>Next:</b> {next.name}, {first ? headTitle(first) : next.dialog?.title ?? waitLabel(next)}</span><Icon name="next" size={15} />
    </button>
  );
}

function latestNote(work: ChatItem[]): string | null {
  for (let i = work.length - 1; i >= 0; i--) { const w = work[i]; if (w.kind === 'assistant') return w.text; }
  return null;
}

function TurnView({ t, arts, agent, running }: { t: Turn; arts: Artifact[]; agent: A; running: boolean }) {
  const [open, setOpen] = useState(false);
  const tools = t.work.filter((w): w is Tool => w.kind === 'tool');
  const fileBase = agent.id;
  // A step you declined is routine: it waits inside the work. One that was blocked may be why the agent is stuck, so it shows.
  const notes = t.notices.filter((n): n is Extract<ChatItem, { kind: 'notice' }> => n.kind === 'notice');
  const loud = t.work.length ? notes.filter((n) => !n.declined) : notes, quiet = t.work.length ? notes.filter((n) => n.declined) : [];
  return (
    <section className="turn">
      {t.ask ? <Msg it={t.ask} fileBase={fileBase} /> : null}
      {loud.map((n) => <NotRun key={n.id} n={n} />)}
      {running ? (
        <>
          <Progress agent={agent} steps={tools.length} since={t.ask?.ts} open={open} onToggle={() => setOpen(!open)} />
          {open ? <Timeline work={t.work} agent={agent} notes={quiet} /> : null}
          {/* While it runs (or waits on you), its latest note stays readable: it often says why it stopped. */}
          {!open && latestNote(t.work) ? <div className="msg assistant latest"><Reply text={latestNote(t.work)!} fileBase={fileBase} /></div> : null}
        </>
      ) : t.work.length ? (
        <div className={`worked ${open ? 'open' : ''}`}>
          <button className="worked-head" onClick={() => setOpen(!open)} aria-expanded={open}>
            <Icon name={open ? 'down' : 'next'} size={14} />
            <span>Worked{took(t) ? ` for ${dur(took(t))}` : ''}</span>
            {tools.length ? <span className="faint">· {tools.length} step{tools.length > 1 ? 's' : ''}</span> : null}
          </button>
          {open ? <Timeline work={t.work} agent={agent} notes={quiet} /> : null}
        </div>
      ) : null}
      {/* What this agent told other agents (its SendMessage calls), visible without opening the steps. */}
      {tools.filter((x) => x.name === 'SendMessage' && x.input && typeof x.input.to === 'string').map((x) => (
        <PeerBubble key={`${x.id}:out`} dir="out" name={peerLabel(String(x.input.to))} text={String(x.input.message ?? '')} summary={typeof x.input.summary === 'string' ? x.input.summary : undefined} ts={x.ts} fileBase={fileBase} />
      ))}
      {t.final ? <div className="msg assistant final"><Reply text={t.final.text} fileBase={fileBase} /></div> : null}
      {t.final && !running ? <MadeLinks work={t.work} from={t.ask && 'ts' in t.ask ? t.ask.ts : undefined} to={t.final.ts} reply={t.final.text} arts={arts} agentId={agent.id} cwd={agent.cwd} /> : null}
    </section>
  );
}

/** A SendMessage target as a name: drop a "[ref]" suffix; a raw session address the reader couldn't name reads "another agent". */
const peerLabel = (to: string) => (/^(uds:|\/)/.test(to) ? 'another agent' : to.replace(/\s*\[[^\]]*\]$/, ''));

/** The live strip while a turn runs: what it is doing now, how long, how many steps. Tap for the timeline. */
function Progress({ agent, steps, since, open, onToggle }: { agent: A; steps: number; since?: string; open?: boolean; onToggle?: () => void }) {
  useTick(1000);
  const v = useVerbosity();
  const elapsed = since ? Date.now() - Date.parse(since) : 0;
  const waiting = agent.status === 'needs-you';
  return (
    <button className={`progress ${waiting ? 'paused' : ''}`} onClick={onToggle} disabled={!onToggle} aria-expanded={open}>
      {waiting ? <span className="st-dot" /> : <span className="spin" />}
      {/* While it waits, say so in the dock's amber, so the strip and the dock read as one wait, not "Paused". */}
      <span className="progress-now">{waiting ? 'Waiting on you' : v === 'detailed' && agent.activity ? prettyActivity(agent.activity, agent.cwd) : doingLine(agent)}</span>
      <span className="faint small num">{[steps ? `${steps} step${steps > 1 ? 's' : ''}` : '', elapsed > 1500 ? dur(elapsed) : ''].filter(Boolean).join(' · ')}</span>
      {onToggle && steps ? <Icon name={open ? 'up' : 'down'} size={14} /> : null}
      {!waiting ? <span className="progress-bar" /> : null}
    </button>
  );
}

/** Everything between your message and the final reply, in order: interim notes and tool steps. */
function Timeline({ work, agent, notes = [] }: { work: ChatItem[]; agent: A; notes?: Extract<ChatItem, { kind: 'notice' }>[] }) {
  return (
    <div className="timeline">
      {blocks(work).map((b) => (b.kind === 'steps'
        ? <Steps key={b.id} items={b.items} cwd={agent.cwd} />
        : <Msg key={b.item.id} it={b.item} fileBase={agent.id} interim />))}
      {notes.map((n) => <NotRun key={n.id} n={n} />)}
    </div>
  );
}

/** The owner's own message, sent from another agent's chat with an @tag: a link back to that chat. */
function TaggedFrom({ name }: { name: string }) {
  const from = useStore((st) => st.agents.find((a) => a.name === name));
  return <>{from ? <button className="tagged-from" onClick={() => go(`agent/${from.id}`)}>from your chat with {name}</button> : `from your chat with ${name}`} · </>;
}

/** A step that didn't run. Declined or stopped is routine, so it's one grey line; blocked by a rule or a check may be why
 *  the agent is stuck, so it keeps the shield in amber and full-strength text. Either way, tap for the reason. */
function NotRun({ n }: { n: Extract<ChatItem, { kind: 'notice' }> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`not-run ${n.declined ? 'declined' : ''}`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name="shield" size={15} /><span className="trunc">{n.what ? `${n.declined ? 'Declined' : 'Blocked'}: ${n.what}` : n.text}</span><Icon name={open ? 'up' : 'down'} size={14} />
      </button>
      {open ? <p className="small">{n.text}</p> : null}
    </div>
  );
}

function Msg({ it, fileBase, interim }: { it: ChatItem; fileBase: string; interim?: boolean }) {
  if (it.kind === 'user') return <div className="msg user"><div className="bubble"><Md text={stripNotes(it.text)} fileBase={fileBase} /></div><time className="faint small">{it.taggedFrom ? <TaggedFrom name={it.taggedFrom} /> : null}{it.midTurn ? 'sent mid-turn · ' : ''}{clock(it.ts)}</time><NotesTab text={it.text} agentId={fileBase ?? ''} /></div>;
  if (it.kind === 'assistant') return <div className={`msg assistant ${interim ? 'interim' : ''}`}><Reply text={it.text} fileBase={fileBase} /></div>;
  if (it.kind === 'command') return <div className="msg command"><span className="cmd-chip">{it.text}</span></div>;
  if (it.kind === 'peer') return <><PeerBubble dir="in" name={it.from} via={it.via} text={it.text} ts={it.ts} fileBase={fileBase} />{it.notes ? <NotesTab text={it.notes} agentId={fileBase ?? ''} /> : null}</>;
  if (it.kind === 'system' && it.compact) return <Compacted it={it} fileBase={fileBase} />;
  if (it.kind === 'system') return <p className="msg system faint small">{it.text}</p>;
  return null;
}

/**
 * A message between agents: "↘ from CCC-Tester" (it came in) or "↗ to Vm-Manager" (this agent's SendMessage).
 * Collapsed to its first line; tap to read it all. The name opens that agent when it is one of ours.
 */
function PeerBubble({ dir, name, via, text, summary, ts, fileBase }: { dir: 'in' | 'out'; name: string; via?: string; text: string; summary?: string; ts: string; fileBase: string }) {
  const [open, setOpen] = useState(false);
  // From a computer: its name may match an agent here, but it isn't that agent. The link goes to the computers.
  const peer = useStore((st) => (via ? undefined : st.agents.find((a) => a.name === name)));
  const first = (summary || text.split('\n').find((l) => l.trim()) || '').trim();
  return (
    <div className={`peer-msg ${dir} ${open ? 'open' : ''}`}>
      <div className="peer-head">
        <span className="peer-dir" aria-hidden="true">{dir === 'in' ? '↘' : '↗'}</span>
        <span className="faint small">{dir === 'in' ? 'from' : 'to'}</span>
        {peer ? <button className="peer-name" onClick={() => go(`agent/${peer.id}`)} title={`Open ${peer.name}`}><Avatar agent={peer} size={18} />{name}</button> : via ? <button className="peer-name" onClick={() => go('settings/computers')} title={`On ${via}: open Computers`}><Icon name="laptop" size={16} /><span className="peer-who">{name}</span><span className="faint peer-via trunc">{via}</span></button> : <b className="peer-name">{name}</b>}
        <time className="faint small">{clock(ts)}</time>
      </div>
      <button className="peer-body" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? 'Collapse message' : 'Expand message'}>
        {open ? <Md text={text} fileBase={fileBase} /> : <span className="peer-preview">{first}</span>}
      </button>
    </div>
  );
}

/** "Session compacted · 14:02": collapsed by default; open it to read the summary Claude carried over. */
function Compacted({ it, fileBase }: { it: Extract<ChatItem, { kind: 'system' }>; fileBase: string }) {
  const [open, setOpen] = useState(false);
  const has = !!it.summary?.trim();
  return (
    <div className={`msg system compacted ${open ? 'open' : ''}`}>
      <button className="compacted-head faint small" onClick={() => has && setOpen(!open)} aria-expanded={has ? open : undefined} disabled={!has}>
        {has ? <Icon name={open ? 'down' : 'next'} size={13} /> : null}
        <span>Session compacted · {clock(it.ts)}</span>
      </button>
      {open && has ? <div className="compacted-body small" role="note" aria-label="Compaction summary"><Md text={it.summary!} fileBase={fileBase} /></div> : null}
    </div>
  );
}

const TOOL_WORD: Record<string, string> = { Bash: 'Ran', PowerShell: 'Ran', Read: 'Read', Edit: 'Edited', MultiEdit: 'Edited', Write: 'Wrote', Grep: 'Searched', Glob: 'Listed', WebFetch: 'Fetched', WebSearch: 'Searched web', Agent: 'Sub-agent', Task: 'Sub-agent', TodoWrite: 'Todos' };

const PENDING_WORD: Record<string, string> = { Bash: 'Running', PowerShell: 'Running', Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', Grep: 'Searching', Glob: 'Listing', WebFetch: 'Fetching', WebSearch: 'Searching web', Agent: 'Sub-agent', Task: 'Sub-agent' };

function Steps({ items, cwd }: { items: Tool[]; cwd: string }) {
  const [open, setOpen] = useState(false);
  const counts = new Map<string, number>();
  for (const t of items) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
  const errs = items.filter((t) => t.error).length;
  const diff = items.reduce((acc, t) => { const d = toolDiff(t.name, t.input); if (d) { const c = diffCount(d); acc.add += c.add; acc.del += c.del; } return acc; }, { add: 0, del: 0 });
  if (items.length === 1) return <div className="steps one"><Step t={items[0]} cwd={cwd} /></div>;
  return (
    <div className={`steps ${open ? 'open' : ''}`}>
      <button className="steps-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{items.length} steps</span>
        <span className="faint">{[...counts].map(([n, c]) => `${TOOL_WORD[n] ?? n.replace(/^mcp__/, '')}${c > 1 ? ` ×${c}` : ''}`).join(' · ')}</span>
        {diff.add || diff.del ? <span className="num small">{diff.add ? <span className="plus">+{diff.add}</span> : null}{diff.del ? <span className="minus">{diff.add ? ' ' : ''}−{diff.del}</span> : null}</span> : null}
        {errs ? <span className="faint small err-count">{errs} error{errs > 1 ? 's' : ''}</span> : null}
        <Icon name={open ? 'up' : 'down'} size={15} />
      </button>
      {open ? <div className="steps-list">{items.map((t) => <Step key={t.id} t={t} cwd={cwd} />)}</div> : null}
    </div>
  );
}

function Step({ t, cwd }: { t: Extract<ChatItem, { kind: 'tool' }>; cwd: string }) {
  const [open, setOpen] = useState(false);
  const d = toolDiff(t.name, t.input);
  const c = d ? diffCount(d) : null;
  const isCmd = t.name === 'Bash' || t.name === 'PowerShell';
  const label = typeof t.input?.file_path === 'string' ? shortPath(t.input.file_path, cwd) : t.summary;
  const tail = !d && t.result ? t.result.trim().split('\n').slice(-1)[0]?.slice(0, 80) : '';
  return (
    <div className={`step ${t.error ? 'is-err' : ''}`}>
      <button className="step-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {t.result === undefined && !t.error ? <span className="spin step-spin" aria-label="Running" /> : null}
        <span className="step-tool">{t.result === undefined && !t.error ? (PENDING_WORD[t.name] ?? t.name.replace(/^mcp__/, '')) : (TOOL_WORD[t.name] ?? t.name.replace(/^mcp__/, ''))}</span>
        <span className={`step-what ${isCmd ? 'mono' : ''}`}>{label}</span>
        {c ? <span className="num small"><span className="plus">+{c.add}</span> <span className="minus">−{c.del}</span></span> : null}
        {!open && tail && isCmd ? <span className="step-tail faint small">{tail}</span> : null}
      </button>
      {open ? (
        <div className="step-body">
          {d ? <Diff lines={d} /> : null}
          {isCmd ? <Copyable text={String(t.input?.command ?? '')}><pre className="cmd"><code>{String(t.input?.command ?? '')}</code></pre></Copyable> : null}
          {t.result && !d ? <Copyable text={t.result}><pre className={`out ${t.error ? 'err' : ''}`}><code>{t.result.length > 6000 ? t.result.slice(0, 6000) + '\n…' : t.result}</code></pre></Copyable> : null}
        </div>
      ) : null}
    </div>
  );
}

// ---------- changes ----------

// ---------- composer ----------

interface Cmd { name: string; description: string; source: 'built-in' | 'user' | 'project' | 'skill' | 'plugin'; hint?: string }
/** Used when the daemon can't list commands (older daemon, demo): Claude Code's common built-ins. */
const BUILTINS: Cmd[] = [
  ['compact', 'Summarise the conversation to free up context'], ['clear', 'Start a fresh conversation'], ['model', 'Switch the model'],
  ['context', 'Show what fills the context window'], ['cost', 'Tokens and cost so far'], ['review', 'Review a pull request'],
  ['rename', 'Rename this session'], ['resume', 'Resume an earlier session'], ['mcp', 'Manage MCP servers'], ['memory', 'Edit memory files'],
  ['permissions', 'Allow / ask / deny rules'], ['status', 'Version, model, account'], ['todos', 'Show the todo list'],
].map(([name, description]) => ({ name, description, source: 'built-in' as const }));
const cmdCache = new Map<string, Cmd[]>();

function useCommands(id: string) {
  const [cmds, setCmds] = useState<Cmd[]>(() => cmdCache.get(id) ?? BUILTINS);
  useEffect(() => {
    if (cmdCache.has(id)) return;
    let live = true;
    api.commands(id).then((c) => { const list = c.length ? c : BUILTINS; cmdCache.set(id, list); if (live) setCmds(list); }).catch(() => {});
    return () => { live = false; };
  }, [id]);
  return cmds;
}

function matchCommands(cmds: Cmd[], q: string): Cmd[] {
  const s = q.toLowerCase();
  const starts = cmds.filter((c) => c.name.toLowerCase().startsWith(s));
  const inName = cmds.filter((c) => !starts.includes(c) && c.name.toLowerCase().includes(s));
  const inDesc = s.length > 1 ? cmds.filter((c) => !starts.includes(c) && !inName.includes(c) && c.description.toLowerCase().includes(s)) : [];
  return [...starts, ...inName, ...inDesc].slice(0, 40);
}

function Composer({ agent, desktop, onQueued, dropPending }: { agent: A; desktop: boolean; onQueued?: (text: string, voice?: boolean) => number; dropPending?: (at: number) => void }) {
  const [text, setText] = useState(() => loadDraft(agent.id));
  const [sel, setSel] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const coarse = useMedia('(pointer: coarse)');
  const cmds = useCommands(agent.id);
  const voiceOn = useStore((st) => !!st.config?.voice) && voiceSupported();
  const [rec, setRec] = useState<Recorder | null>(null);
  // Live voice: audio streams while you talk; the bar shows Claude's progress and its words as they come.
  const [live, setLive] = useState<LiveVoice | null>(null);
  const [vs, setVs] = useState<LiveVoiceState | null>(null);
  const [liveDone, setLiveDone] = useState(false);
  // Files attached to the next message: uploaded at once (into the agent's folder) with progress, sent as
  // lines Claude knows how to use (attachmentText: images inline, PDFs via Read, video/audio via ffmpeg…).
  // Kept per chat on this device and uploaded by the app, not by this composer (attachments.ts): leaving the
  // chat or reloading doesn't lose them or stop their upload.
  const files = useAttachments(agent.id);
  const [attachMenu, setAttachMenu] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const pdfInput = useRef<HTMLInputElement>(null);
  const anyInput = useRef<HTMLInputElement>(null);
  const attach = (list: FileList | File[]) => attachFiles(agent.id, Array.from(list));
  const uploading = files.some((f) => f.status === 'uploading');
  // A failed or lost attachment holds Send: the message would go without it (retry it, attach it again, or ✕ it).
  const held = files.some((f) => f.status === 'failed' || f.status === 'lost');
  const [sending, setSending] = useState(false);
  useEffect(() => { saveDraft(agent.id, text); }, [agent.id, text]);
  useEffect(() => { setText(loadDraft(agent.id)); }, [agent.id]);
  // Claude's own input box, mirrored: text put back after Esc, typed in the Terminal or pulled up with ↑ lands
  // here. Not while a voice note is being taken (its words show in the voice bar).
  // The box text last mirrored is kept with the draft, so a reload knows what it already has.
  const boxKey = `ccc.draft.${agent.id}.box`;
  const boxSeen = useRef<string | null>(null);
  const boxSpan = useRef<Span | null>(null); // where the mirrored box text sits in the composer
  const restoreCaret = useRef<number | null>(null);
  const box = agent.input ?? '';
  const voiceActive = useRef(false);
  useEffect(() => { try { boxSeen.current = sessionStorage.getItem(boxKey); } catch { boxSeen.current = null; } }, [boxKey]);
  useEffect(() => {
    if (voiceActive.current) return;
    // Words of a note Claude wrote down late come back this way: they are in the message now, so no Retry.
    if (box.trim()) setRetry((r) => { if (r === 'ready') setStopNote(null); return r === 'ready' ? null : r; });
    const last = boxSeen.current;
    boxSeen.current = box;
    try { sessionStorage.setItem(boxKey, box); } catch { /* full */ }
    const el = ta.current;
    const focused = !!el && document.activeElement === el;
    const cursor = focused ? el!.selectionStart : undefined;
    setText((t) => {
      // The span says where the box text sits in the composer, so Terminal edits (Backspace, Ctrl-W, ↑)
      // replace exactly that part and never touch the owner's own text.
      const r = mirrorBox(t, last, box, cursor ?? t.length, boxSpan.current);
      boxSpan.current = r.span;
      if (r.text !== t && focused) restoreCaret.current = r.cursor;
      return r.text;
    });
  }, [box, agent.id]);
  useLayoutEffect(() => {
    const el = ta.current; if (!el) return;
    if (restoreCaret.current !== null) { const c = restoreCaret.current; restoreCaret.current = null; try { el.setSelectionRange(c, c); } catch { /* gone */ } }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, Math.round(innerHeight * 0.4))}px`;
  }, [text]);

  const asleep = agent.status === 'closed';
  const busy = agent.status === 'working';
  const typingCmd = /^\/\S*$/.test(text);
  // "@na" at the end: suggest other agents to tag (the server sends the message to both and lets them talk).
  const atMatch = /(^|\s)@([\w.-]*)$/.exec(text);
  const others = useStore((st) => st.agents.filter((x) => x.id !== agent.id));
  type Opt = { key: string; name: string; desc: string; src?: string; apply: () => string; avatar?: A };
  const options: Opt[] = dismissed ? []
    : typingCmd ? matchCommands(cmds, text.slice(1)).map((c) => ({ key: `${c.source}:${c.name}`, name: `/${c.name}`, desc: c.hint ? `${c.hint} · ${c.description}` : c.description, src: c.source !== 'built-in' ? c.source : undefined, apply: () => `/${c.name} ` }))
    : atMatch ? others.filter((x) => x.name.toLowerCase().startsWith(atMatch[2].toLowerCase())).slice(0, 8)
        .map((x) => ({ key: x.id, name: `@${x.name}`, desc: statusLine(x, []), avatar: x, apply: () => `${text.slice(0, text.length - atMatch[2].length - 1)}@${x.name} ` }))
    : [];
  const matches = options;
  const exact = matches.length === 1 && matches[0].name === text.trim();
  const open = matches.length > 0 && !exact;
  const s = Math.min(sel, Math.max(0, matches.length - 1));
  useEffect(() => { setSel(0); }, [text]);
  useEffect(() => { if (!typingCmd && !atMatch) setDismissed(false); }, [typingCmd, !!atMatch]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [s, open]);

  const pick = (o: Opt) => { setText(o.apply()); setDismissed(true); ta.current?.focus(); };
  // A message's own key, made once at the tap: the box delivers a key once, so a retry over Funnel after the direct
  // socket dropped with the answer can't send it twice. Kept with the text a failed send puts back: sending exactly
  // that again is the same message (it may have arrived), anything else is a new one.
  const failed = useRef<{ key: string; text: string } | null>(null);
  // #57: Send during an upload (tapped, or a voice note's Send) waits for it, then sends text, note and files once.
  const [afterUpload, setAfterUpload] = useState(false);
  const send = async (override?: string) => {
    const body = (override ?? text).trim();
    if (held) return;
    if (uploading) { if (body || files.length) setAfterUpload(true); return; }
    if (!body && !files.some((f) => f.status === 'done')) return;
    // Taken out of the composer and this device's store in one step: they go with this message, once.
    const ready = takeAttachments(agent.id);
    if (!body && !ready.length) return;
    const t = [body || (ready.every((f) => f.up!.kind === 'image') ? 'Look at this image.' : 'Have a look at the attached file.'), ...ready.map((f) => attachmentText(f.up!, f.name))].join('\n');
    setText(''); setStopNote(null);
    navigator.vibrate?.(8);
    const asleepNow = agent.status === 'closed' || agent.status === 'starting';
    if (asleepNow || busy) onQueued?.(t);
    // The composer is the source of truth: what Claude had in its box is in here too, so it gets replaced.
    const key = failed.current?.text === t ? failed.current.key : `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    failed.current = null;
    try { await api.send(agent.id, t, true, key); } catch { setText(t); failed.current = { key, text: t }; }
    ta.current?.focus();
  };

  useEffect(() => {
    if (!afterUpload || uploading) return;
    setAfterUpload(false);
    if (held) { toast('An upload failed, so nothing was sent. Retry it or remove it, then Send.', 'warn'); return; }
    void send();
  }, [afterUpload, uploading, held]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const f = (e: Event) => { const d = (e as CustomEvent<{ agentId: string; text: string }>).detail; if (d.agentId === agent.id) { setText(d.text); ta.current?.focus(); } };
    window.addEventListener('ccc:compose', f);
    return () => window.removeEventListener('ccc:compose', f);
  }, [agent.id]);

  // ---- voice notes ----
  // Claude writes the words down and never sends them: they go in the composer where the cursor was. Stop
  // leaves them there to review; Send puts them in and sends the composer as it stands (text, files and all).
  // The cap, a long silence and a suspended page stop the note the way Stop does, and say why (with Resume).
  const textRef = useRef(text);
  textRef.current = text;
  const voiceAt = useRef<number | null>(null);
  // Where the owner's cursor last was in the composer (tapping the mic takes the focus away first).
  const caret = useRef<number | null>(null);
  const voiceThen = useRef<'stop' | 'send'>('stop');
  const [stopNote, setStopNote] = useState<string | null>(null);
  // A note Claude hadn't written down in time (the box kept its audio): offer to try again, at the same place.
  const [retry, setRetry] = useState<null | 'ready' | 'busy'>(null);
  const retryAt = useRef<number | null>(null);
  const capSet = useVoiceCap();
  const capMin = rec ? Math.min(capSet, UPLOAD_CAP_MIN) : capSet;
  const finishVoice = (res?: { heard?: string; pending?: boolean } | null) => {
    voiceActive.current = false;
    const at = voiceAt.current;
    voiceAt.current = null;
    const then = voiceThen.current;
    voiceThen.current = 'stop';
    const heard = res?.heard?.trim() ?? '';
    if (!heard && res?.pending) {
      // Never "nothing": the words aren't there yet. Nothing was sent; the audio waits on the box for a retry.
      retryAt.current = at;
      setRetry('ready');
      setStopNote((res as { stopped?: string }).stopped === 'dropped' ? 'Connection lost · what you said is kept · not sent' : "Claude hasn't written this note down yet · not sent, not lost");
      reportEvent('voice', `${agent.name}: note not written down in time; kept for a retry`);
      return;
    }
    if (!heard) { if (res) toast("Didn't catch that"); return; }
    const r = insertAt(textRef.current, at ?? textRef.current.length, heard);
    textRef.current = r.text;
    setText(r.text);
    if (then === 'send') { void send(r.text); return; }
    requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(r.cursor, r.cursor); } });
  };
  const onLive = (st: LiveVoiceState) => {
    setVs(st);
    if (st.state === 'done') {
      setLive(null); setLiveDone(false); finishVoice(st);
      // Ended on the box's side (Claude stopped, a question opened, the server's cap): say so too.
      if (st.stopped && SERVER_STOPS.has(st.stopped) && !st.pending) { setStopNote(STOP_WHY[st.stopped](capMin)); reportEvent('voice', `${agent.name}: note stopped by ${st.stopped}`); }
    }
    if (st.state === 'error') { setLive(null); setLiveDone(false); finishVoice(null); toast(st.error || 'Voice note failed', 'error'); reportEvent('voice', `${agent.name}: note failed: ${st.error || 'unknown'}`); }
  };
  const autoStop = useRef<((why: string) => void) | null>(null);
  const voiceOpts = () => ({
    silenceMs: getVoiceSilence() * 1000,
    onSilence: () => { navigator.vibrate?.([10, 60, 10]); autoStop.current?.('silence'); },
    onStall: () => autoStop.current?.('stalled'),
  });
  const retryVoice = async () => {
    if (retry !== 'ready') return;
    setRetry('busy');
    setStopNote('Writing your note down again…');
    voiceActive.current = true;
    voiceAt.current = retryAt.current;
    voiceThen.current = 'stop';
    // A refusal that ends it (no longer kept, or the words came in meanwhile) drops the Retry; anything else keeps it.
    const fail = (msg: string, final: boolean) => {
      voiceActive.current = false; voiceAt.current = null;
      if (final) { setRetry(null); setStopNote(null); } else { setRetry('ready'); setStopNote("Claude hasn't written this note down yet · not sent, not lost"); }
      toast(msg, 'warn');
    };
    try {
      await retryLiveVoice(agent.id, (st) => {
        if (st.state === 'done') { setRetry(null); setStopNote(null); finishVoice(st); }
        if (st.state === 'error') fail(st.error || 'Could not write the note down', /no longer kept|written that note down since/.test(st.error || ''));
      });
    } catch { fail('No connection to the box; try again', false); }
  };
  const startVoice = async () => {
    navigator.vibrate?.(15);
    setStopNote(null);
    setRetry(null);
    voiceActive.current = true;
    voiceThen.current = 'stop';
    const el = ta.current;
    // A textarea keeps its selection after losing focus (tapping the mic blurs it first).
    voiceAt.current = el ? el.selectionStart : caret.current ?? text.length;
    try { setVs({ state: 'preparing' }); setLive(await startLiveVoice(agent.id, onLive, voiceOpts())); return; }
    catch (e) {
      setVs(null);
      if (e instanceof VoiceRefused) { voiceActive.current = false; voiceAt.current = null; toast(e.message, 'warn'); return; }
      /* no live connection: record, then upload */
    }
    try { setRec(await startRecording(voiceOpts())); }
    catch (e: any) { voiceActive.current = false; toast(e?.name === 'NotAllowedError' ? 'Microphone blocked. Allow it in the browser to send voice notes.' : 'Could not start the microphone', 'warn'); }
  };
  const STOP_WHY: Record<string, (min: number) => string> = {
    cap: (m) => `Stopped at the ${m}-minute limit · not sent`,
    silence: () => `Stopped after ${getVoiceSilence()} s of silence · not sent`,
    stalled: () => 'Stopped: the microphone went quiet (screen locked?) · not sent',
    claude: () => 'Claude stopped the dictation · not sent',
    dialog: () => `Stopped: ${agent.name} asked something. Your words come back here once it's answered · not sent`,
  };
  /** End the note. `then`: leave the words in the composer (stop) or send it all (send). `why`: for the log. */
  const endVoice = (then: 'stop' | 'send', why: string = then) => {
    if (!live && !rec) return;
    voiceThen.current = then;
    if (STOP_WHY[why]) { setStopNote(STOP_WHY[why](capMin)); reportEvent('voice', `${agent.name}: note stopped by ${why}`); }
    navigator.vibrate?.(10);
    if (live) {
      if (!liveDone) {
        live.stop(why); setLiveDone(true);
        if (live.unsentSec() >= 1) reportEvent('voice', `${agent.name}: ${live.unsentSec().toFixed(1)} s of audio still to send at ${why} (slow connection)`);
      }
      return;
    }
    const r = rec!; setRec(null); setSending(true);
    void (async () => {
      let res: { heard: string } | null = null;
      try { res = await api.voice(agent.id, await r.stop(), why); } catch { /* errors are toasted by the data layer */ }
      finally { setSending(false); finishVoice(res); }
    })();
  };
  autoStop.current = live || rec ? (why) => endVoice('stop', why) : null;
  const cancelVoice = () => {
    if (live) { live.cancel(); setLive(null); setLiveDone(false); setVs(null); }
    if (rec) { rec.cancel(); setRec(null); }
    voiceActive.current = false; voiceAt.current = null; voiceThen.current = 'stop';
  };

  if (live || rec) {
    return <VoiceBar rec={(live ?? rec)!} state={live ? vs : null} sent={!!live && liveDone} busy={busy} capMs={capMin * 60_000}
      onCancel={cancelVoice} onStop={(why) => endVoice('stop', why)} onSend={() => endVoice('send')} />;
  }

  return (
    <div className="composer-wrap">
      {open ? (
        <div className="slash" role="listbox" aria-label={typingCmd ? 'Commands' : 'Agents'} ref={listRef}>
          {matches.map((c, i) => (
            <button key={c.key} role="option" aria-selected={i === s} className={`${i === s ? 'sel' : ''} ${c.avatar ? 'person' : ''}`}
              onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setSel(i)} onClick={() => pick(c)}>
              {c.avatar ? <Avatar agent={c.avatar} size={24} /> : null}
              <span className="slash-name">{c.name}</span>
              <span className="slash-desc">{c.desc}</span>
              {c.src ? <span className="slash-src">{c.src}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      {files.length ? (
        <div className="attachments">
          {files.map((f) => (
            <span key={f.key} className={`att ${f.url ? '' : 'doc'} ${f.status === 'failed' || f.status === 'lost' ? 'failed' : ''}`} title={f.error ?? f.name}
              onClick={f.status === 'failed' ? () => retryAttachment(f.key) : undefined}>
              {f.url ? <img src={f.url} alt={f.name} /> : (
                <span className="att-doc"><Icon name={fileIcon(f.name)} size={18} /><span className="att-name trunc">{f.name}</span>
                  <span className="faint small num">{f.status === 'failed' ? 'failed · tap to retry' : f.status === 'lost' ? 'file gone · attach again' : fmtSize(f.size)}</span></span>
              )}
              {f.status === 'uploading' ? <span className="att-progress" style={{ ['--p' as string]: f.progress ?? 0 }}><span /></span> : null}
              <button className="att-x" onClick={(e) => { e.stopPropagation(); removeAttachment(f.key); }} aria-label={`Remove ${f.name}`}><Icon name="x" size={12} /></button>
            </span>
          ))}
        </div>
      ) : null}
      {attachMenu ? (
        <div className="attach-menu" role="menu">
          <button role="menuitem" onClick={() => { setAttachMenu(false); imageInput.current?.click(); }}><Icon name="image" size={18} /><span>Photo or image</span></button>
          <button role="menuitem" onClick={() => { setAttachMenu(false); pdfInput.current?.click(); }}><Icon name="files" size={18} /><span>PDF</span></button>
          <button role="menuitem" onClick={() => { setAttachMenu(false); anyInput.current?.click(); }}><Icon name="folder" size={18} /><span>Any file</span><span className="faint small push">video, audio, zip…</span></button>
        </div>
      ) : null}
      {afterUpload ? (
        <div className="voice-stopped" role="status">
          <Icon name="send" size={15} />
          <span className="vs-why">Sends when the upload finishes</span>
          <button type="button" className="vs-resume" onClick={() => setAfterUpload(false)}>Cancel</button>
        </div>
      ) : null}
      {stopNote ? (
        <div className="voice-stopped" role="status">
          <Icon name="mic" size={15} />
          <span className="vs-why">{stopNote}</span>
          {retry === 'ready' ? <button type="button" className="vs-resume" onClick={() => void retryVoice()}>Retry</button>
            : retry === null && voiceOn ? <button type="button" className="vs-resume" onClick={() => void startVoice()}>Resume</button> : null}
          {retry !== 'busy' ? <button type="button" className="icon-btn" onClick={() => { setStopNote(null); setRetry(null); }} aria-label="Dismiss"><Icon name="x" size={14} /></button> : null}
        </div>
      ) : null}
      {/* Long or multi-line text (a put-back prompt) gets the full width, the buttons go below it. */}
      <form className={`composer${text.includes('\n') || text.length > 60 ? ' tall' : ''}`} onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <button type="button" className={`icon-btn attach ${attachMenu ? 'on' : ''}`} onClick={() => setAttachMenu(!attachMenu)} aria-label="Attach" aria-expanded={attachMenu} title="Attach"><Icon name="plus" size={20} /></button>
        <input ref={imageInput} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) void attach(e.target.files); e.target.value = ''; }} />
        <input ref={pdfInput} type="file" accept="application/pdf" multiple hidden onChange={(e) => { if (e.target.files) void attach(e.target.files); e.target.value = ''; }} />
        <input ref={anyInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) void attach(e.target.files); e.target.value = ''; }} />
        <textarea ref={ta} rows={1} value={text} onChange={(e) => { setText(e.target.value); caret.current = e.target.selectionStart; }}
          onSelect={(e) => { caret.current = e.currentTarget.selectionStart; }}
          onPaste={(e) => { const fl = Array.from(e.clipboardData.files); if (fl.length) { e.preventDefault(); void attach(fl); } }}
          placeholder={asleep ? `Message wakes ${agent.name}` : busy && !coarse ? `Queue a message for ${agent.name}` : `Message ${agent.name}`}
          aria-label={`Message ${agent.name}`} enterKeyHint={coarse ? 'enter' : 'send'}
          aria-autocomplete="list" aria-expanded={open}
          onKeyDown={(e) => {
            if (open) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s + 1) % matches.length); return; }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s - 1 + matches.length) % matches.length); return; }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); pick(matches[s]); return; }
              if (e.key === 'Escape') { e.preventDefault(); setDismissed(true); return; }
            }
            if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            if (e.key === 'Escape' && busy && !text) { e.preventDefault(); void api.key(agent.id, 'esc'); }
          }} />
        <div className="composer-row">
          <div className="composer-tools">
            {busy ? <button type="button" className="chip" onClick={() => void api.key(agent.id, 'esc')} title="Interrupt (Esc)"><Icon name="stop" size={14} />Stop</button> : null}
            {agent.queued ? <span className="faint small">{agent.queued} queued</span> : null}
            {desktop && !text ? <span className="faint small hint">Enter sends · / commands · @ another agent</span> : null}
          </div>
          {sending ? <span className="send sending" aria-label="Sending voice note"><span className="spin" /></span>
            : <>
              {/* The mic is always there: a note continues whatever is typed and attached. */}
              {voiceOn ? <button type="button" className="send mic" onClick={() => void startVoice()} aria-label={text.trim() || files.length ? 'Continue by voice' : 'Record a voice note'} title={text.trim() || files.length ? 'Continue by voice: your words are added to this message' : 'Voice note'}><Icon name="mic" size={19} /></button> : null}
              {!voiceOn || text.trim() || files.length ? <button className="send" disabled={(!text.trim() && !files.length) || held || afterUpload} aria-label="Send" title={held ? (files.some((f) => f.status === 'lost') ? 'A file is no longer on this device: attach it again or remove it first' : 'An upload failed: retry it or remove it first') : undefined}><Icon name="send" size={18} /></button> : null}
            </>}
        </div>
      </form>
    </div>
  );
}

// ---------- attachments ----------

const fmtSize = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`);
function fileIcon(name: string) {
  if (/\.pdf$/i.test(name)) return 'files';
  if (/\.(mp4|mov|webm|mkv|avi|mp3|wav|m4a|ogg|flac)$/i.test(name)) return 'mic';
  if (/\.(zip|tar|gz|tgz|7z|rar)$/i.test(name)) return 'archive';
  return 'files';
}
// ---------- voice note: one thumb — tap the mic, talk, then Stop (review) or Send ----------

/** Stop reasons that come from the box, not from a tap on this page. */
const SERVER_STOPS = new Set(['claude', 'dialog', 'cap']);

/**
 * The bar while a note records: Cancel, the time, the level meter, Stop and Send. No words while you talk
 * (they show in the composer once it stops). Near the cap it counts down; at the cap it stops (not sends).
 */
function VoiceBar({ rec, onCancel, onStop, onSend, busy, state, sent, capMs }: { rec: { level(): number; silenceLeft(): number | null; startedAt: number }; onCancel: () => void; onStop: (why?: string) => void; onSend: () => void; busy: boolean; state?: LiveVoiceState | null; sent?: boolean; capMs: number }) {
  const [lv, setLv] = useState<number[]>(() => new Array(24).fill(0));
  const sentRef = useRef(false);
  sentRef.current = !!sent;
  const [ms, setMs] = useState(0);
  const [quiet, setQuiet] = useState<number | null>(null);
  useEffect(() => {
    let raf = 0, last = 0;
    const tick = (t: number) => {
      if (t - last > 70 && !sentRef.current) {
        last = t;
        setLv((l) => [...l.slice(1), rec.level()]);
        const left = rec.silenceLeft();
        setQuiet(left !== null && left <= HINT_MS ? Math.max(1, Math.ceil(left / 1000)) : null);
        const el = Date.now() - rec.startedAt;
        setMs(el);
        if (el >= capMs) { onStop('cap'); return; }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    // A timer too: animation frames stop in the background, the cap must not.
    const cap = setTimeout(() => { if (!sentRef.current) onStop('cap'); }, Math.max(0, capMs - (Date.now() - rec.startedAt)) + 250);
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); if (e.key === 'Enter') onSend(); };
    window.addEventListener('keydown', k);
    return () => { cancelAnimationFrame(raf); clearTimeout(cap); window.removeEventListener('keydown', k); };
  }, [rec, capMs]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = Math.floor(ms / 1000);
  const capLeft = Math.ceil((capMs - ms) / 1000);
  if (sent || state?.state === 'transcribing') {
    return (
      <div className="voicebar heard" role="status" aria-live="polite">
        <span className="spin" />
        <span className="vb-text">Writing it down…</span>
        <button className="icon-btn" onClick={onCancel} aria-label="Cancel"><Icon name="x" size={18} /></button>
      </div>
    );
  }
  const warn = capMs - ms <= CAP_WARN_MS;
  const label = state?.state === 'preparing' ? 'Getting ready… keep talking'
    : warn ? `${Math.max(0, capLeft)} s left`
    : quiet ? `Quiet… stopping in ${quiet}`
    : null;
  return (
    <div className="voicebar" role="group" aria-label="Recording a voice note">
      <button className="icon-btn" onClick={onCancel} aria-label="Cancel voice note"><Icon name="x" size={20} /></button>
      <span className="rec-dot" aria-hidden="true" />
      <span className={`rec-time num${warn ? ' warn' : ''}`}>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>
      <span className="meter-wave" aria-hidden="true">{lv.map((v, i) => <span key={i} style={{ transform: `scaleY(${0.12 + v * 0.88})` }} />)}</span>
      {label ? <span className={`small rec-note show${warn ? ' cap-warn' : ' faint'}`} role="status">{label}</span>
        : busy ? <span className="faint small rec-note">sends when it's idle</span> : null}
      <button className="vb-stop" onClick={() => onStop('stop')} aria-label="Stop: keep the words in the box to review" title="Stop · review before sending"><Icon name="stop" size={20} /></button>
      <button className="send" onClick={onSend} aria-label="Send voice note"><Icon name="send" size={18} /></button>
    </div>
  );
}

// ---------- the ⋯ menu ----------

/** Wait until Claude has really exited (close() returns as soon as /exit is typed). */
function untilClosed(id: string, ms = 30000) {
  return new Promise<void>((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      const a = getState().agents.find((x) => x.id === id);
      if (!a || a.status === 'closed') return resolve();
      if (a.dialog) { toast(`${a.name} asks something before closing`); return reject(new Error('dialog')); }
      if (Date.now() - t0 > ms) { toast(`${a.name} did not close; try Kill`, 'warn'); return reject(new Error('timeout')); }
      setTimeout(tick, 300);
    };
    tick();
  });
}

function AgentMenu({ agent, onClose, peers }: { agent: A; onClose: () => void; peers: { at: number; of: number; step: (d: number) => void } | null }) {
  const modes = useStore((s) => s.config?.modes ?? (['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as PermissionMode[]));
  const [edit, setEdit] = useState<null | 'rename' | 'label' | 'fork' | 'mode'>(null);
  const [val, setVal] = useState('');
  const run = async (f: () => Promise<unknown>, msg?: string) => { try { await f(); if (msg) toast(msg); onClose(); } catch { /* toast shown */ } };
  const asleep = agent.status === 'closed';

  if (edit === 'mode') {
    return (
      <Sheet title={`Wake ${agent.name} in…`} onClose={onClose}>
        <div className="menu">
          {modes.map((m) => (
            <button key={m} className="menu-item" onClick={() => void run(async () => { if (!asleep) { await api.close(agent.id); await untilClosed(agent.id); } await api.open(agent.id, m); }, `${agent.name}: ${MODE_LABEL[m]}`)}>
              <span className={`mode-chip m-${m}`}>{MODE_LABEL[m]}</span><span className="faint small">{MODE_HINT[m]}</span>
            </button>
          ))}
        </div>
      </Sheet>
    );
  }
  if (edit) {
    const titles = { rename: 'Rename', label: 'Label', fork: 'Fork into a new agent' };
    const submit = () => {
      const v = val.trim();
      if (edit === 'rename' && v) void run(() => api.rename(agent.id, v), `Renamed to ${v}`);
      if (edit === 'label') void run(() => api.prefs(agent.id, { label: v || null }));
      if (edit === 'fork' && v) void run(async () => { const f = await api.fork(agent.id, v); go(`agent/${f.id}`); }, `Forked as ${v}`);
    };
    return (
      <Sheet title={titles[edit]} onClose={onClose}>
        <form className="form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <input autoFocus value={val} onChange={(e) => setVal(e.target.value)} placeholder={edit === 'label' ? 'e.g. release 2.5' : 'name'} aria-label={titles[edit]} />
          <button className="btn primary block">{edit === 'fork' ? 'Fork' : 'Save'}</button>
        </form>
      </Sheet>
    );
  }
  return (
    <Sheet title={agent.name} onClose={onClose}>
      {/* What moved out of the header (swap 2): the label, the connection, and previous / next agent. */}
      <div className="menu-info">
        {agent.label ? <span className="row-label">{agent.label}</span> : null}
        <PingChip />
        {peers ? (
          <span className="stepper push">
            <button className="icon-btn" onClick={() => { peers.step(-1); onClose(); }} aria-label="Previous agent" title="Previous agent  [ "><Icon name="back" size={18} /></button>
            <span className="faint num small">{peers.at}/{peers.of}</span>
            <button className="icon-btn" onClick={() => { peers.step(1); onClose(); }} aria-label="Next agent" title="Next agent  ] "><Icon name="next" size={18} /></button>
          </span>
        ) : null}
      </div>
      <div className="menu">
        {!asleep ? <AgentPreviews agentId={agent.id} onDone={onClose} /> : null}
        {asleep ? <button className="menu-item" onClick={() => void run(() => api.open(agent.id), `${agent.name} is waking`)}><Icon name="power" />Wake</button> : null}
        <button className="menu-item" onClick={() => void run(() => api.prefs(agent.id, { pinned: !agent.pinned }))}><Icon name="pin" />{agent.pinned ? 'Unpin' : 'Pin'}</button>
        <button className="menu-item" onClick={() => void run(() => api.mute(agent.id, agent.notify !== false), agent.notify !== false ? `${agent.name} muted` : `${agent.name} unmuted`)}><Icon name={agent.notify !== false ? 'bellOff' : 'bell'} />{agent.notify !== false ? 'Mute' : 'Unmute'}<span className="faint small push">{agent.notify !== false ? 'no notifications from it' : 'muted now'}</span></button>
        <button className="menu-item" onClick={() => { setVal(agent.name); setEdit('rename'); }}><Icon name="edit" />Rename</button>
        <button className="menu-item" onClick={() => { setVal(agent.label ?? ''); setEdit('label'); }}><Icon name="key" />Label</button>
        <button className="menu-item" onClick={() => { setVal(`${agent.name}-2`); setEdit('fork'); }}><Icon name="fork" />Fork</button>
        <button className="menu-item" onClick={() => setEdit('mode')}><Icon name="shield" />Change mode<span className="faint small push">{MODE_LABEL[agent.mode]}</span></button>
        <button className="menu-item" onClick={() => void run(() => navigator.clipboard.writeText(`cd "${agent.cwd}" && claude --resume ${agent.sessionId}`), 'Resume command copied')}><Icon name="copy" />Copy resume command</button>
        <div className="menu-sep" />
        {!asleep ? <button className="menu-item" onClick={() => void run(() => api.close(agent.id), `${agent.name} is going to sleep`)}><Icon name="moon" />Sleep<span className="faint small push">keeps the conversation</span></button> : null}
        {!asleep ? <button className="menu-item danger" onClick={() => void run(() => api.close(agent.id, 'kill'), `${agent.name} killed`)}><Icon name="x" />Kill now</button> : null}
        {asleep ? <button className="menu-item" onClick={() => void run(async () => { await api.archive(agent.id); go('agents'); }, `${agent.name} hidden`)}><Icon name="archive" />Hide from list</button> : null}
      </div>
    </Sheet>
  );
}

