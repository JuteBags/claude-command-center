// The roster, folder-first: each folder is a group (e.g. ~/work/Intelehealth → ih-pm, kg-ddx, ag-hx), and an
// agent's state (needs you, working, new, asleep) is a badge on its row. Opening an asleep agent wakes it.
// "State" grouping is still one tap away. Folders collapse; the choice is remembered on this device.
import { useState } from 'react';
import { api } from '../api.ts';
import { pendingApprovals, useStore } from '../store.ts';
import type { AgentView, ApprovalView } from '../types.ts';
import { ago, base, byAttention, go, waitLabel, statusLine, useTick, useVerbosity, useSyncing } from '../util.ts';
import { Avatar } from './Avatar.tsx';
import { Icon } from './Icon.tsx';
import { Skeleton } from './Skeleton.tsx';
import { Segmented } from '@/ui/segmented';
import { Empty } from '@/ui/skeleton';

/** Where an agent works, as people read it: "~/work/Intelehealth". */
export const folderOf = (a: AgentView) => (a.folder ?? a.cwd).replace(/\\/g, '/').replace(/\/+$/, '');

/** Open an agent; an asleep one is woken on the way in. */
function openAgent(a: AgentView) {
  if (a.status === 'closed') void api.open(a.id, undefined, a.name).catch(() => {});
  go(`agent/${a.id}`);
}

function StateBadge({ a, waiting }: { a: AgentView; waiting: boolean }) {
  if (waiting) return <span className="pill p-need">{waitLabel(a) || 'needs you'}</span>;
  if (a.status === 'working' || a.status === 'starting') return <span className="pill p-work">{a.status === 'starting' ? 'starting' : 'working'}</span>;
  if (a.unread) return <span className="pill p-done">New</span>;
  if (a.status === 'closed') return <span className="pill p-sleep"><Icon name="moon" size={11} />asleep</span>;
  return null;
}

export function AgentRow({ a, approvals, selected }: { a: AgentView; approvals: ApprovalView[]; selected?: boolean }) {
  const waiting = a.status === 'needs-you' || approvals.some((p) => p.agentId === a.id);
  const v = useVerbosity();
  return (
    <button className={`row-main agent-row ${selected ? 'sel' : ''} ${a.status === 'closed' ? 'asleep' : ''}`} onClick={() => openAgent(a)}
      aria-current={selected ? 'true' : undefined} aria-label={a.status === 'closed' ? `${a.name}, asleep. Open to wake it` : undefined}>
      <Avatar agent={a} size={40} waiting={waiting} />
      <span className="row-text">
        <span className="row-l1">
          <span className="row-name">{a.name}</span>
          {a.label ? <span className="row-label">{a.label}</span> : null}
          {a.pinned ? <Icon name="pin" size={13} className="faint" /> : null}
          {a.notify === false ? <span className="muted-glyph" title="Muted" aria-label="Muted"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 16V11a6 6 0 019.5-4.9M18 11v5l1.5 2H8M10 20.5h4M4 4l16 16" /></svg></span> : null}
          <StateBadge a={a} waiting={waiting} />
          <span className="faint num row-time">{ago(a.lastActive)}</span>
        </span>
        {v !== 'minimal' ? <span className={`row-l2 ${waiting ? 'wait' : ''}`}>{statusLine(a, approvals)}</span> : null}
      </span>
    </button>
  );
}

const loadFolded = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem('ccc.foldedFolders') || '[]')); } catch { return new Set(); } };

export function Agents({ selected }: { selected?: string | null }) {
  const syncing = useSyncing();
  useTick();
  const agents = useStore((s) => s.agents);
  const approvals = useStore(pendingApprovals);
  // Folders are the default now (owner's ask); an old "state" choice from before is not carried over.
  const [by, setBy] = useState<'folder' | 'state'>(() => (localStorage.getItem('ccc.groupBy2') as 'state') || 'folder');
  const [q, setQ] = useState('');
  const [showAsleep, setShowAsleep] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(loadFolded);
  const setGroup = (g: 'state' | 'folder') => { setBy(g); try { localStorage.setItem('ccc.groupBy2', g); } catch { /* private mode */ } };
  const toggleFold = (f: string) => setFolded((s) => {
    const n = new Set(s); if (n.has(f)) n.delete(f); else n.add(f);
    try { localStorage.setItem('ccc.foldedFolders', JSON.stringify([...n])); } catch { /* ignore */ }
    return n;
  });

  const match = (a: AgentView) => !q || `${a.name} ${a.label ?? ''} ${folderOf(a)}`.toLowerCase().includes(q.toLowerCase());
  const list = agents.filter(match).sort(byAttention);
  const awake = list.filter((a) => a.status !== 'closed');
  const asleep = list.filter((a) => a.status === 'closed');

  // Folders ordered by their most urgent agent, then by most recent activity.
  const folders = [...list.reduce((m, a) => m.set(folderOf(a), [...(m.get(folderOf(a)) ?? []), a]), new Map<string, AgentView[]>())]
    .sort((x, y) => byAttention(x[1][0], y[1][0]));

  return (
    <div className="agents">
      <div className="toolbar">
        <label className="search">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an agent or folder" aria-label="Find an agent or folder" />
        </label>
        <Segmented label="Group by" value={by} onChange={setGroup} className="w-auto shrink-0" itemClassName="flex-none px-3" options={[['folder', 'Folders'], ['state', 'State']] as const} />
      </div>

      {by === 'folder' ? folders.map(([f, as]) => {
        const isFolded = folded.has(f) && !q;
        const waitingN = as.filter((a) => a.status === 'needs-you' || approvals.some((p) => p.agentId === a.id)).length;
        const awakeN = as.filter((a) => a.status !== 'closed').length;
        return (
          <section key={f} className="folder-group" aria-label={f}>
            <button className="folder-head" onClick={() => toggleFold(f)} aria-expanded={!isFolded}>
              <Icon name="folder" size={17} />
              <span className="folder-name">
                <span className="folder-base">{base(f)}</span>
                <span className="folder-path faint trunc">{f}</span>
              </span>
              {waitingN ? <span className="pill p-need">{waitingN}</span> : null}
              <span className="faint small num">{awakeN ? `${awakeN}/${as.length} awake` : `${as.length} asleep`}</span>
              <Icon name={isFolded ? 'down' : 'up'} size={15} className="faint" />
            </button>
            {!isFolded ? <div className="list">{as.map((a) => <AgentRow key={a.id} a={a} approvals={approvals} selected={a.id === selected} />)}</div> : null}
          </section>
        );
      }) : (
        <>
          <section aria-label="Awake"><div className="list">{awake.map((a) => <AgentRow key={a.id} a={a} approvals={approvals} selected={a.id === selected} />)}</div></section>
          {asleep.length ? (
            <section aria-label="Asleep">
              <button className="fold" onClick={() => setShowAsleep(!showAsleep)} aria-expanded={showAsleep || !!q}>
                <Icon name="moon" size={15} />{asleep.length} asleep<Icon name={showAsleep || q ? 'up' : 'down'} size={15} />
              </button>
              {showAsleep || q ? <div className="list">{asleep.map((a) => <AgentRow key={a.id} a={a} approvals={approvals} selected={a.id === selected} />)}</div> : null}
            </section>
          ) : null}
        </>
      )}

      {!list.length ? (syncing && !q ? <Skeleton /> : (q ? <Empty title={`No agent matches “${q}”`}>Search looks at names, folders and labels.</Empty> : <Empty title="No agents yet">Tap New agent, say what it should do and pick a folder.</Empty>)) : null}

      {!syncing ? (
        <button className="adopt-row" onClick={() => window.dispatchEvent(new Event('ccc:adopt'))}>
          <Icon name="plus" size={16} />Add an existing session<span className="faint small">from a Claude Code you started elsewhere</span>
        </button>
      ) : null}
    </div>
  );
}
