// The roster: every agent, waiting ones first; asleep ones folded away. Group by state or by folder.
import { useState } from 'react';
import { api } from '../api.ts';
import { pendingApprovals, useStore } from '../store.ts';
import type { AgentView, ApprovalView } from '../types.ts';
import { ago, base, byAttention, go, pendingLabel, waitLabel, statusLine, useTick, useVerbosity, useSyncing } from '../util.ts';
import { Avatar } from './Avatar.tsx';
import { Icon } from './Icon.tsx';
import { Skeleton } from './Skeleton.tsx';
import { Segmented } from '@/ui/segmented';
import { Empty } from '@/ui/skeleton';

export function AgentRow({ a, approvals, selected }: { a: AgentView; approvals: ApprovalView[]; selected?: boolean }) {
  const [waking, setWaking] = useState(false);
  const waiting = a.status === 'needs-you' || approvals.some((p) => p.agentId === a.id);
  const v = useVerbosity();
  const n = approvals.filter((p) => p.agentId === a.id).length;
  return (
    <div className="agent-row-wrap">
      <button className={`row-main agent-row ${selected ? 'sel' : ''} ${a.status === 'closed' ? 'asleep' : ''}`} onClick={() => go(`agent/${a.id}`)}
        aria-current={selected ? 'true' : undefined}>
        <Avatar agent={a} size={40} waiting={waiting} />
        <span className="row-text">
          <span className="row-l1">
            <span className="row-name">{a.name}</span>
            {a.label ? <span className="row-label">{a.label}</span> : null}
            {a.pinned ? <Icon name="pin" size={13} className="faint" /> : null}
            {a.notify === false ? <span className="muted-glyph" title="Muted" aria-label="Muted"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 16V11a6 6 0 019.5-4.9M18 11v5l1.5 2H8M10 20.5h4M4 4l16 16" /></svg></span> : null}
            {v === 'minimal' && waiting ? <span className="pill p-need">{waitLabel(a) || 'needs you'}</span>
              : v === 'minimal' && a.unread ? <span className="pill p-done">New</span>
              : null}
            <span className="faint num row-time">{ago(a.lastActive)}</span>
          </span>
          {v !== 'minimal' ? <span className={`row-l2 ${waiting ? 'wait' : ''}`}>{statusLine(a, approvals)}</span> : null}
        </span>
      </button>
      {a.status === 'closed' ? (
        <button className={`chip wake-chip ${waking ? 'busy' : ''}`} disabled={waking} onClick={() => { setWaking(true); void api.open(a.id, undefined, a.name).catch(() => {}).finally(() => setTimeout(() => setWaking(false), 1500)); }}>
          {waking ? <span className="spin" /> : <Icon name="power" size={13} />}{waking ? 'Starting' : 'Wake'}
        </button>
      ) : null}
    </div>
  );
}

export function Agents({ selected }: { selected?: string | null }) {
  const syncing = useSyncing();
  useTick();
  const agents = useStore((s) => s.agents);
  const approvals = useStore(pendingApprovals);
  const [by, setBy] = useState<'state' | 'folder'>(() => (localStorage.getItem('ccc.groupBy') as 'folder') || 'state');
  const [q, setQ] = useState('');
  const [showAsleep, setShowAsleep] = useState(false);
  const setGroup = (g: 'state' | 'folder') => { setBy(g); try { localStorage.setItem('ccc.groupBy', g); } catch { /* private mode */ } };

  const match = (a: AgentView) => !q || `${a.name} ${a.label ?? ''} ${a.cwd}`.toLowerCase().includes(q.toLowerCase());
  const list = agents.filter(match).sort(byAttention);
  const awake = list.filter((a) => a.status !== 'closed');
  const asleep = list.filter((a) => a.status === 'closed');

  const groups: [string, AgentView[]][] = by === 'folder'
    ? [...list.reduce((m, a) => m.set(a.cwd, [...(m.get(a.cwd) ?? []), a]), new Map<string, AgentView[]>())]
        .sort((x, y) => byAttention(x[1][0], y[1][0]))
        .map(([cwd, as]) => [base(cwd), as])
    : [['', awake]];

  return (
    <div className="agents">
      <div className="toolbar">
        <label className="search">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an agent" aria-label="Find an agent" />
        </label>
        <Segmented label="Group by" value={by} onChange={setGroup} className="w-auto shrink-0" options={[['state', 'State'], ['folder', 'Folder']] as const} />
      </div>

      {groups.map(([title, as]) => (
        <section key={title || 'all'} aria-label={title || 'Awake'}>
          {title ? <h2 className="sec-h">{title} <span className="count num">{as.length}</span></h2> : null}
          <div className="list">{as.map((a) => <AgentRow key={a.id} a={a} approvals={approvals} selected={a.id === selected} />)}</div>
        </section>
      ))}

      {by === 'state' && asleep.length ? (
        <section aria-label="Asleep">
          <button className="fold" onClick={() => setShowAsleep(!showAsleep)} aria-expanded={showAsleep || !!q}>
            <Icon name="moon" size={15} />{asleep.length} asleep<Icon name={showAsleep || q ? 'up' : 'down'} size={15} />
          </button>
          {showAsleep || q ? <div className="list">{asleep.map((a) => <AgentRow key={a.id} a={a} approvals={approvals} selected={a.id === selected} />)}</div> : null}
        </section>
      ) : null}

      {!list.length ? (syncing && !q ? <Skeleton /> : (q ? <Empty title={`No agent matches “${q}”`}>Search looks at names, folders and labels.</Empty> : <Empty title="No agents yet">Tap New agent, say what it should do and pick a folder.</Empty>)) : null}
    </div>
  );
}
