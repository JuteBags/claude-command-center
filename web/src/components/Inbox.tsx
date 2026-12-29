// Depth 0. Everything that waits on you, answerable right here, ranked by how long it has waited.
import { useState } from 'react';
import { api } from '../api.ts';
import { pendingApprovals, useStore } from '../store.ts';
import type { AgentView } from '../types.ts';
import { Skeleton } from './Skeleton.tsx';
import { ago, byAttention, go, useSyncing, doingLine, prettyActivity, useTick, useVerbosity } from '../util.ts';
import { Avatar } from './Avatar.tsx';
import { NeedsList } from '@/ui/needs';
import { Icon } from './Icon.tsx';
import { Md } from './Md.tsx';
import { enablePush, pushStatus, type PushStatus } from '../push.ts';
import { useEffect } from 'react';
import { usePreviews } from './Previews.tsx';
import { ShareAskCard } from './Share.tsx';

export function Inbox({ desktop, onNew, current }: { desktop: boolean; onNew: () => void; current?: string | null }) {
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
  const [pv] = usePreviews();
  const asks = pv?.asks ?? [];
  const needCount = waiting.length + dialogs.length + asks.length;
  const v = useVerbosity();
  const syncing = useSyncing();
  // Answers confirmed a moment ago stay visible as Done, even when nothing else waits.
  // The group stays while anything is listed: an answer on its way shows as Sending in place, and a confirmed one
  // as Done for a moment, even when nothing else waits.
  const shown = useStore((s) => s.recent.length > 0 || s.approvals.length > 0);

  if (syncing && !agents.length) return <div className="inbox"><Skeleton /></div>;
  return (
    <div className="inbox">
      {needCount || shown || asks.length ? (
        <section aria-labelledby="h-needs">
          <h2 id="h-needs" className="sec-h">Needs you {needCount ? <span className="count num">{needCount}</span> : null}</h2>
          {asks.length ? <div className="needs-asks">{asks.map((a) => <ShareAskCard key={a.previewId} ask={a} />)}</div> : null}
          <NeedsList agents={agents} verbosity={v} hotkeysOn={desktop && !approvals.some((p) => p.agentId === current)} timeoutSec={timeout} />
        </section>
      ) : null}

      {results.length ? (
        <section aria-labelledby="h-results">
          <h2 id="h-results" className="sec-h">New results <span className="count num">{results.length}</span></h2>
          {v === 'minimal'
            ? <div className="list">{results.map((a) => <CountRow key={a.id} a={a} badge="New" tone="done" />)}</div>
            : <div className="stack">{results.map((a) => <ResultCard key={a.id} a={a} lines={v === 'normal' ? 2 : 4} reply={v === 'detailed'} />)}</div>}
        </section>
      ) : null}

      {working.length ? (
        <section aria-labelledby="h-working">
          <h2 id="h-working" className="sec-h">Working <span className="count num">{working.length}</span></h2>
          <div className="list">{working.map((a) => (v === 'minimal' ? <CountRow key={a.id} a={a} badge="working" tone="work" /> : <WorkingRow key={a.id} a={a} raw={v === 'detailed'} />))}</div>
        </section>
      ) : null}

      {!needCount && !results.length ? (
        <div className="quiet calm">
          <p className="quiet-big">Nothing needs you.</p>
          <p className="muted">
            {[working.length && `${working.length} working`, idle && `${idle} idle`, asleep && `${asleep} asleep`].filter(Boolean).join(' · ') || 'No agents yet.'}
          </p>
          <PushHint />
        </div>
      ) : null}
    </div>
  );
}

/** The first readable line of a reply, without its markdown. */
function firstLine(md?: string | null): string {
  const line = (md ?? '').split('\n').map((l) => l.trim()).find((l) => l && !/^(```|---|\|)/.test(l)) ?? '';
  return line.replace(/<\/?[A-Za-z][^>]*>/g, '').replace(/^#+\s*|^[-*>]\s+|[*_`~]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').slice(0, 160);
}

/** Minimal mode: who, and a count. Tap to open the agent, where the detail lives. */
function CountRow({ a, badge, tone }: { a: AgentView; badge: string; tone: 'need' | 'done' | 'work' }) {
  // A result says what it was in one line (the green dot already says it's new); a working row says what it's doing.
  const summary = tone === 'done' ? firstLine(a.lastText) : tone === 'work' ? doingLine(a) : '';
  return (
    <button className="row-main count-row" onClick={() => go(`agent/${a.id}`)}>
      <Avatar agent={a} size={40} waiting={tone === 'need'} />
      <span className="row-text"><span className="row-name">{a.name}{a.notify === false ? <span className="muted-glyph" title="Muted" aria-label="Muted"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 16V11a6 6 0 019.5-4.9M18 11v5l1.5 2H8M10 20.5h4M4 4l16 16" /></svg></span> : null}</span>
        {summary ? <span className="row-sub">{summary}</span> : null}</span>
      {/* The group's heading already says New or Working. */}
      {summary ? null : <span className={`pill p-${tone}`}>{badge}</span>}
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
