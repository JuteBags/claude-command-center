// The agents as people (owner, 29 Dec 2026): whose turn is yours, who is awake, who sleeps; each with one line saying
// what it asks, does or last said. Opening an asleep agent wakes it. "By folder" groups them by where they work (e.g.
// ~/work/Intelehealth → ih-pm, kg-ddx, ag-hx); folders collapse. Both choices are remembered on this device.
import { useState } from 'react';
import { api } from '../api.ts';
import { pendingApprovals, useStore } from '../store.ts';
import type { AgentView, ApprovalView } from '../types.ts';
import { ago, base, byAttention, byName, doingLine, firstLine, go, waitLabel, useTick, useSyncing } from '../util.ts';
import { Avatar } from './Avatar.tsx';
import { Icon } from './Icon.tsx';
import { Skeleton } from './Skeleton.tsx';
import { headTitle } from '@/ui/decision';
import { PinSheet } from '@/ui/pin-sheet';
import { useHold } from '@/ui/use-hold';
import { Empty } from '@/ui/skeleton';

/** Where an agent works, as people read it: "~/work/Intelehealth". */
export const folderOf = (a: AgentView) => (a.folder ?? a.cwd).replace(/\\/g, '/').replace(/\/+$/, '');

/** Open an agent; an asleep one is woken on the way in. */
function openAgent(a: AgentView) {
  if (a.status === 'closed') void api.open(a.id, undefined, a.name).catch(() => {});
  go(`agent/${a.id}`);
}

/** What an agent has to say in one line: its question, what it is doing, or the first line of its last reply. */
function lineOf(a: AgentView, ask: ApprovalView | undefined): string {
  if (ask) return headTitle(ask);
  if (a.dialog) return a.dialog.title;
  if (a.status === 'working') return doingLine(a);
  if (a.status === 'starting') return 'Starting';
  if (a.queued) return `${a.queued} message${a.queued > 1 ? 's' : ''} queued`;
  return firstLine(a.lastText) || (a.status === 'closed' ? 'Asleep' : 'Ready');
}
const Muted = () => <span className="muted-glyph" title="Muted" aria-label="Muted"><Icon name="bellOff" size={13} /></span>;

export function AgentRow({ a, approvals, selected, onHold }: { a: AgentView; approvals: ApprovalView[]; selected?: boolean; onHold: (id: string) => void }) {
  const hold = useHold(() => onHold(a.id));
  const asks = approvals.filter((p) => p.agentId === a.id).sort((x, y) => x.createdAt - y.createdAt);
  const waiting = a.status === 'needs-you' || !!asks.length, asleep = a.status === 'closed';
  return (
    <button className={`wk-row ag-row ${selected ? 'sel' : ''} ${asleep ? 'zz' : ''}`} onClick={() => openAgent(a)} {...hold}
      aria-current={selected ? 'true' : undefined} aria-label={asleep ? `${a.name}, asleep. Open to wake it` : undefined}>
      <Avatar agent={{ id: a.id, status: asleep ? 'closed' : 'idle', unread: false }} size={38} />
      <span className="wk-name">
        <span className="ag-l1"><span className="trunc">{a.name}</span>{a.pinned ? <Icon name="pin" size={13} className="faint" /> : null}{a.notify === false ? <Muted /> : null}{a.label ? <span className="ag-label trunc">{a.label}</span> : null}</span>
        <span className="wk-sub ag-l2">{!waiting && (a.status === 'working' || a.status === 'starting') ? <i className="sd-spin" aria-label="Working" /> : null}<span className="trunc">{lineOf(a, asks[0])}</span></span>
      </span>
      {waiting ? <span className="wk-end is-turn" title={waitLabel(a)}>Your turn{asks.length > 1 ? <span className="num"> · {asks.length}</span> : null}</span>
        : a.unread ? <span className="wk-end is-new">New</span> : <span className="wk-end num">{ago(a.lastActive)}</span>}
    </button>
  );
}

const loadFolded = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem('ccc.foldedFolders') || '[]')); } catch { return new Set(); } };

export function Agents({ selected }: { selected?: string | null }) {
  const syncing = useSyncing();
  useTick();
  const agents = useStore((s) => s.agents);
  const approvals = useStore(pendingApprovals);
  const [by, setBy] = useState<'folder' | 'state'>(() => (localStorage.getItem('ccc.groupBy3') === 'folder' ? 'folder' : 'state'));
  const [q, setQ] = useState('');
  const [showAsleep, setShowAsleep] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(loadFolded);
  const setGroup = (g: 'state' | 'folder') => { setBy(g); try { localStorage.setItem('ccc.groupBy3', g); } catch { /* private mode */ } };
  const toggleFold = (f: string) => setFolded((s) => {
    const n = new Set(s); if (n.has(f)) n.delete(f); else n.add(f);
    try { localStorage.setItem('ccc.foldedFolders', JSON.stringify([...n])); } catch { /* ignore */ }
    return n;
  });

  const match = (a: AgentView) => !q || `${a.name} ${a.label ?? ''} ${folderOf(a)}`.toLowerCase().includes(q.toLowerCase());
  const list = agents.filter(match).sort(byAttention);
  const [held, setHeld] = useState<string | null>(null);
  // Pinned agents stay at the top whatever they are doing, asleep or not, and aren't repeated below.
  const pinned = list.filter((a) => a.pinned).sort(byName), rest = list.filter((a) => !a.pinned);
  const isYours = (a: AgentView) => a.status === 'needs-you' || !!a.dialog || approvals.some((p) => p.agentId === a.id);
  const yours = rest.filter((a) => a.status !== 'closed' && isYours(a));
  const awake = rest.filter((a) => a.status !== 'closed' && !isYours(a));
  const asleep = rest.filter((a) => a.status === 'closed');

  // Folders ordered by their most urgent agent, then by most recent activity.
  const folders = [...rest.reduce((m, a) => m.set(folderOf(a), [...(m.get(folderOf(a)) ?? []), a]), new Map<string, AgentView[]>())]
    .sort((x, y) => byAttention(x[1][0], y[1][0]));

  const rows = (as: AgentView[]) => <div className="wk-list">{as.map((a) => <AgentRow key={a.id} a={a} approvals={approvals} selected={a.id === selected} onHold={setHeld} />)}</div>;
  // The one switch sits on the first heading, so it costs no row of its own.
  const swap = <button className="sec-act" onClick={() => setGroup(by === 'folder' ? 'state' : 'folder')}>{by === 'folder' ? 'By state' : 'By folder'}</button>;

  return (
    <div className="agents">
      <label className="search">
        <Icon name="search" size={18} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an agent or folder" aria-label="Find an agent or folder" />
      </label>

      {pinned.length ? <section aria-label="Pinned"><h2 className="sec-h">Pinned{rest.length && (by === 'folder' || yours.length || awake.length) ? null : swap}</h2>{rows(pinned)}</section> : null}
      {by === 'folder' && rest.length ? <><h2 className="sec-h">Folders{swap}</h2>{folders.map(([f, as]) => {
        const isFolded = folded.has(f) && !q;
        const waitingN = as.filter(isYours).length;
        return (
          <section key={f} className="folder-group" aria-label={f}>
            <button className="folder-head" onClick={() => toggleFold(f)} aria-expanded={!isFolded}>
              <Icon name="folder" size={17} />
              <span className="folder-name"><span className="folder-base">{base(f)}</span><span className="folder-path faint trunc">{f}</span></span>
              {waitingN ? <span className="wk-end is-turn num">{waitingN} waiting</span> : null}
              <Icon name={isFolded ? 'down' : 'up'} size={15} className="faint" />
            </button>
            {!isFolded ? rows(as) : null}
          </section>
        );
      })}</> : null}
      {by === 'state' ? (
        <>
          {yours.length ? <section aria-label="Your turn"><h2 className="sec-h">Your turn{swap}</h2>{rows(yours)}</section> : null}
          {awake.length ? <section aria-label="Awake"><h2 className="sec-h">Awake{yours.length ? null : swap}</h2>{rows(awake)}</section> : null}
          {asleep.length ? (
            <section aria-label="Asleep">
              <button className="fold ag-fold" onClick={() => setShowAsleep(!showAsleep)} aria-expanded={showAsleep || !!q}>
                <Icon name={showAsleep || q ? 'down' : 'next'} size={16} />{asleep.length} asleep. Open one to wake it.
              </button>
              {showAsleep || q ? rows(asleep) : null}
            </section>
          ) : null}
        </>
      ) : null}

      {!list.length ? (syncing && !q ? <Skeleton /> : (q ? <Empty title={`No agent matches “${q}”`}>Search looks at names, folders and labels.</Empty> : <Empty title="No agents yet">Tap New agent, say what it should do and pick a folder.</Empty>)) : null}

      {held ? <PinSheet id={held} onClose={() => setHeld(null)} /> : null}
      {!syncing ? (
        <button className="adopt-row" onClick={() => window.dispatchEvent(new Event('ccc:adopt'))}>
          <Icon name="plus" size={16} />Add an existing session<span className="faint small">from a Claude Code you started elsewhere</span>
        </button>
      ) : null}
    </div>
  );
}
