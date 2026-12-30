// Desktop: the left column (owner, 29 Dec 2026). New agent, the sections as a plain list, every agent below them,
// and the connection and plan gauges at the foot. The page or the open agent gets the rest of the window.
import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useStore } from '../store.ts';
import { byAttention, byName } from '../util.ts';
import { PinSheet } from '@/ui/pin-sheet';
import { useHold } from '@/ui/use-hold';
import type { AgentView } from '../types.ts';
import { Avatar } from '../components/Avatar.tsx';
import { Icon } from '../components/Icon.tsx';
import { LimitsBar } from '../components/Usage.tsx';
import { PingChip } from '../components/Ping.tsx';

function AgentLink({ a, on, onHold }: { a: AgentView; on: boolean; onHold: (id: string) => void }) {
  const hold = useHold(() => onHold(a.id));
  const waits = useStore((s) => !!a.dialog || s.approvals.some((p) => p.agentId === a.id));
  const state = waits ? 'needs you' : a.status === 'working' || a.status === 'starting' ? 'working' : a.unread ? 'new result' : a.status === 'closed' ? 'asleep' : 'ready';
  return (
    <a className={`sd-item ${a.status === 'closed' ? 'zz' : ''}`} href={`#/agent/${a.id}`} aria-current={on ? 'page' : undefined} title={`${a.name}: ${state}`} draggable={false} {...hold}>
      <Avatar agent={{ id: a.id, status: a.status === 'closed' ? 'closed' : 'idle', unread: false }} size={26} /><span className="trunc">{a.name}</span>
      {waits ? <i className="sd-dot need" /> : a.unread ? <span className="sd-new">New</span> : state === 'working' ? <i className="sd-spin" /> : null}
      <span className="sr-only">, {state}</span>
    </a>
  );
}

export function Sidebar({ brand, sections, current, onNew, onFind }: {
  brand: React.ReactNode; current: string | null; onNew: () => void; onFind: () => void;
  sections: { id: string; label: string; icon: string; on: boolean; count?: number }[];
}) {
  const agents = useStore((s) => s.agents);
  const [held, setHeld] = useState<string | null>(null);
  const pinned = agents.filter((a) => a.pinned).sort(byName);
  const awake = agents.filter((a) => !a.pinned && a.status !== 'closed').sort(byAttention);
  const asleep = agents.filter((a) => !a.pinned && a.status === 'closed').sort((a, b) => b.lastActive - a.lastActive);
  const [open, setOpen] = useState(false);
  const showAsleep = open || asleep.some((a) => a.id === current);
  return (
    <>
      <header className="sd-top">{brand}<button className="icon-btn" onClick={onFind} aria-label="Go to (Ctrl K)" title="Go to  ⌘K"><Icon name="search" size={19} /></button></header>
      <button className="btn primary sd-newbtn" onClick={onNew} title="New agent  N"><Icon name="plus" size={17} />New agent</button>
      <nav aria-label="Sections">
        {sections.map((s) => (
          <a key={s.id} className="sd-item" href={`#/${s.id}`} aria-current={s.on ? 'page' : undefined}>
            <Icon name={s.icon} size={19} /><span>{s.label}</span>{s.count ? <span className="sd-count num">{s.count}</span> : null}
          </a>
        ))}
      </nav>
      <div className="sd-agents" role="navigation" aria-label="Agents">
        {pinned.length ? <h2>Pinned</h2> : null}
        {pinned.map((a) => <AgentLink key={a.id} a={a} on={a.id === current} onHold={setHeld} />)}
        {awake.length || asleep.length || !pinned.length ? <h2>Agents</h2> : null}
        {awake.map((a) => <AgentLink key={a.id} a={a} on={a.id === current} onHold={setHeld} />)}
        {asleep.length ? <button className="sd-item sd-fold" aria-expanded={showAsleep} onClick={() => setOpen(!showAsleep)}><ChevronRight size={16} aria-hidden /><span>Asleep</span><span className="sd-new num">{asleep.length}</span></button> : null}
        {showAsleep ? asleep.map((a) => <AgentLink key={a.id} a={a} on={a.id === current} onHold={setHeld} />) : null}
      </div>
      {held ? <PinSheet id={held} onClose={() => setHeld(null)} /> : null}
      <footer className="sd-foot"><PingChip /><LimitsBar compact /></footer>
    </>
  );
}
