// Depth 0. Everything that waits on you, answerable right here, ranked by how long it has waited.
import { useState } from 'react';
import { api } from '../api.ts';
import { pendingApprovals, useStore } from '../store.ts';
import type { AgentView } from '../types.ts';
import { Skeleton } from './Skeleton.tsx';
import { ago, byAttention, go, useSyncing, doingLine, prettyActivity, useTick, useVerbosity } from '../util.ts';
import { Avatar } from './Avatar.tsx';
import { NeedsList } from '@/ui/needs';
import { Deck } from '@/ui/deck';
import { Icon } from './Icon.tsx';
import { Md } from './Md.tsx';
import { enablePush, pushStatus, type PushStatus } from '../push.ts';
import { useEffect } from 'react';
import { CircleCheck } from 'lucide-react';
import type { ShareAsk } from '../types.ts';
import { ShareAskCard } from './Share.tsx';

export function Inbox({ desktop, onNew, current, asks, onAsked }: { desktop: boolean; onNew: () => void; current?: string | null; asks: ShareAsk[]; onAsked: (previewId: string) => void }) {
  useTick();
  const agents = useStore((s) => s.agents);
  const approvals = useStore(pendingApprovals);
  const timeout = useStore((s) => s.config?.approvalTimeoutSec);

  const waiting = [...approvals].sort((a, b) => a.createdAt - b.createdAt);
  const dialogs = agents.filter((a) => a.dialog && !approvals.some((p) => p.agentId === a.id))
    .sort((a, b) => (a.needsSince ?? 0) - (b.needsSince ?? 0));
  const results = agents.filter((a) => a.unread && a.status !== 'needs-you' && a.status !== 'working').sort((a, b) => b.lastActive - a.lastActive);
  const working = agents.filter((a) => a.status === 'working' || a.status === 'starting').sort(byAttention);
  const idle = agents.filter((a) => a.status === 'idle' && !a.unread).length;
  const asleep = agents.filter((a) => a.status === 'closed').length;
  // An agent's request to make its preview public is a decision too (VISUAL rule 2): it waits here, with a push.
  const needCount = waiting.length + dialogs.length + asks.length;
  const v = useVerbosity();
  // Detailed keeps the full list open; otherwise one at a time, with the list one tap away.
  const [all, setAll] = useState(false);
  const list = all || v === 'detailed';
  const syncing = useSyncing();
  // Answers confirmed a moment ago stay visible as Done, even when nothing else waits.
  // The group stays while anything is listed: an answer on its way shows as Sending in place, and a confirmed one
  // as Done for a moment, even when nothing else waits.
  const shown = useStore((s) => s.recent.length > 0 || s.approvals.length > 0);

  if (syncing && !agents.length) return <div className="inbox"><Skeleton /></div>;
  if (!agents.length) {
    return (
      <div className="inbox"><div className="all-clear plain">
        <div><b>No agents yet</b><p>Start one: say what it should do and pick a folder.</p></div>
        <button className="btn primary" onClick={onNew}><Icon name="plus" size={16} />New agent</button>
      </div></div>
    );
  }
  const needsShown = needCount > 0 || shown;
  return (
    <div className={`inbox ${needsShown ? 'has-needs' : ''}`}>
      {needsShown ? (
        <section aria-labelledby="h-needs" className="in-needs">
          <h2 id="h-needs" className="sec-h">Needs you
            {v !== 'detailed' && needCount > 1 ? <button className="sec-act" onClick={() => setAll(!all)}>{all ? 'One at a time' : 'See all'}</button> : null}</h2>
          {list ? (<>
            {asks.length ? <div className="needs-asks">{asks.map((a) => <ShareAskCard key={a.previewId} ask={a} onAnswered={() => onAsked(a.previewId)} />)}</div> : null}
            <NeedsList agents={agents} verbosity={v} hotkeysOn={desktop && !approvals.some((p) => p.agentId === current)} timeoutSec={timeout} />
          </>) : <Deck asks={asks} onAsked={onAsked} hotkeys={desktop && !approvals.some((p) => p.agentId === current)} timeoutSec={timeout} />}
        </section>
      ) : null}
      <div className="in-rest">
        {!needsShown ? (
          <div className="all-clear" role="status">
            <CircleCheck size={24} aria-hidden />
            <div><b>Nothing is waiting</b><p>{[working.length && `${working.length} working`, idle && `${idle} ready`, asleep && `${asleep} asleep`].filter(Boolean).join(', ')}</p><PushHint /></div>
          </div>
        ) : null}
        {results.length ? (
          <section aria-labelledby="h-results">
            <h2 id="h-results" className="sec-h">New results
              {results.length > 1 ? <button className="sec-act" onClick={() => results.forEach((a) => void api.seen(a.id))}>Mark all read</button> : null}</h2>
            <div className="slips">{results.map((a) => (v === 'minimal' ? <ResultSlip key={a.id} a={a} /> : <ResultCard key={a.id} a={a} lines={v === 'normal' ? 2 : 4} reply={v === 'detailed'} />))}</div>
          </section>
        ) : null}
        {working.length ? (
          <section aria-labelledby="h-working">
            <h2 id="h-working" className="sec-h">Working now</h2>
            <div className="list">{working.map((a) => (v === 'minimal' ? <CountRow key={a.id} a={a} /> : <WorkingRow key={a.id} a={a} raw={v === 'detailed'} />))}</div>
          </section>
        ) : null}
        {desktop && v !== 'minimal' ? <dl className="keys">
          <div><dt><kbd>⌘K</kbd></dt><dd>Go to anything</dd></div>
          <div><dt><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd></dt><dd>Allow · Always · Deny</dd></div>
          <div><dt><kbd>[</kbd><kbd>]</kbd></dt><dd>Previous · next agent</dd></div>
          <div><dt><kbd>N</kbd></dt><dd>New agent</dd></div>
        </dl> : null}
      </div>
    </div>
  );
}

/** The first readable line of a reply, without its markdown. */
function firstLine(md?: string | null): string {
  const line = (md ?? '').split('\n').map((l) => l.trim()).find((l) => l && !/^(```|---|\|)/.test(l)) ?? '';
  return line.replace(/<\/?[A-Za-z][^>]*>/g, '').replace(/^#+\s*|^[-*>]\s+|[*`~]|(?<!\w)_+|_+(?!\w)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^(.{240}).+$/, '$1…');
}

/** A finished reply as a "from" tab: who, its first line, and a tap to the chat. */
function ResultSlip({ a }: { a: AgentView }) {
  return (
    <a className="slip" href={`#/agent/${a.id}`}>
      <span className="from-head"><span className="from-who"><span>from</span><Avatar agent={{ ...a, unread: false }} size={26} /><b className="trunc">{a.name}</b></span><span className="from-time num">{ago(a.lastActive)}</span></span>
      <span className="slip-text">{firstLine(a.lastText) || 'Finished.'}</span>
    </a>
  );
}

/** Minimal mode: who, and what it is doing. Tap to open the agent, where the detail lives. */
function CountRow({ a }: { a: AgentView }) {
  return (
    <button className="row-main count-row" onClick={() => go(`agent/${a.id}`)}>
      <Avatar agent={a} size={40} />
      <span className="row-text"><span className="row-name">{a.name}{a.notify === false ? <span className="muted-glyph" title="Muted" aria-label="Muted"><Icon name="bellOff" size={13} /></span> : null}</span>
        <span className="row-sub">{doingLine(a)}</span></span>
      <Icon name="next" size={16} className="faint" />
    </button>
  );
}

function ResultCard({ a, lines = 4, reply = true }: { a: AgentView; lines?: number; reply?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const send = async () => {
    const t = text.trim(); if (!t) return;
    setText('');
    try { await api.send(a.id, t, false, `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`); void api.seen(a.id); } catch { setText(t); }
  };
  return (
    <article className="card result">
      <a className="card-who" href={`#/agent/${a.id}`}>
        <Avatar agent={a} size={28} /><span className="who-name">{a.name}</span><span className="faint">{ago(a.lastActive)}</span>
      </a>
      <div style={{ WebkitLineClamp: lines }} className={`result-text ${open ? 'open' : ''}`} role="button" tabIndex={0} onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(!open); } }} aria-expanded={open}>
        <Md text={a.lastText ?? ''} fileBase={a.id} />
      </div>
      {reply ? <form className="reply" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Reply to ${a.name}`} aria-label={`Reply to ${a.name}`} enterKeyHint="send" />
        {text.trim()
          ? <button className="icon-btn solid" aria-label="Send"><Icon name="send" size={18} /></button>
          : <button type="button" className="icon-btn" aria-label="Mark read" title="Mark read" onClick={() => void api.seen(a.id)}><Icon name="check" size={18} /></button>}
      </form> : null}
    </article>
  );
}

function WorkingRow({ a, raw }: { a: AgentView; raw?: boolean }) {
  const extra = [a.subagents.length && `${a.subagents.length} sub-agent${a.subagents.length > 1 ? 's' : ''}`, a.background].filter(Boolean).join(' · ');
  return (
    <div className="row">
      <button className="row-main" onClick={() => go(`agent/${a.id}`)}>
        <Avatar agent={a} size={36} />
        <span className="row-text">
          <span className="row-l1"><span className="row-name">{a.name}</span><span className="faint num">{ago(a.lastActive)}</span></span>
          <span className="row-l2">{raw && a.activity ? prettyActivity(a.activity, a.cwd) : doingLine(a)}{extra ? <span className="faint"> · {extra}</span> : null}</span>
        </span>
      </button>
      <button className="btn small ghost" onClick={() => void api.key(a.id, 'esc')} aria-label={`Interrupt ${a.name}`}>Esc</button>
    </div>
  );
}

/** First run: one quiet line offering notifications, until they are on (or blocked). */
function PushHint() {
  const [st, setSt] = useState<PushStatus | null>(null);
  useEffect(() => { void pushStatus().then(setSt).catch(() => setSt('unsupported')); }, []);
  const granted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
  if (st !== 'off' || granted) return null;
  return (
    <p className="push-hint muted small">
      <Icon name="bell" size={16} />Get a ping when an agent needs you.
      <button className="btn small" onClick={() => void enablePush().then(() => pushStatus().then(setSt))}>Turn on</button>
    </p>
  );
}
