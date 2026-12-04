// ⌘K: jump to any agent or run an action without reaching for the mouse.
import { useMemo, useState } from 'react';
import { api } from '../api.ts';
import { pendingApprovals, useStore } from '../store.ts';
import { byAttention, go, statusLine } from '../util.ts';
import { Avatar } from './Avatar.tsx';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';

interface Item { id: string; label: string; hint?: string; icon?: React.ReactNode; run: () => void }

export function Palette({ onClose, onNew, current }: { onClose: () => void; onNew: () => void; current: string | null }) {
  const agents = useStore((s) => s.agents);
  const approvals = useStore(pendingApprovals);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const cur = agents.find((a) => a.id === current);

  const items = useMemo<Item[]>(() => {
    const done = (f: () => void) => () => { onClose(); f(); };
    const acts: Item[] = [
      { id: 'new', label: 'New agent', hint: 'N', icon: <Icon name="plus" />, run: done(onNew) },
      { id: 'adopt', label: 'Add an existing session', icon: <Icon name="folder" />, run: done(() => window.dispatchEvent(new Event('ccc:adopt'))) },
      { id: 'inbox', label: 'Inbox', icon: <Icon name="inbox" />, run: done(() => go('inbox')) },
      { id: 'agents', label: 'All agents', icon: <Icon name="agents" />, run: done(() => go('agents')) },
      { id: 'monitor', label: 'Monitor', icon: <Icon name="pulse" />, run: done(() => go('monitor')) },
      { id: 'files', label: 'Files', icon: <Icon name="folder" />, run: done(() => go('files')) },
      { id: 'settings', label: 'Settings', icon: <Icon name="gear" />, run: done(() => go('settings')) },
    ];
    if (cur) {
      acts.unshift(
        { id: 'compact', label: `/compact ${cur.name}`, icon: <Icon name="chat" />, run: done(() => void api.send(cur.id, '/compact')) },
        { id: 'esc', label: `Interrupt ${cur.name}`, hint: 'Esc', icon: <Icon name="stop" />, run: done(() => void api.key(cur.id, 'esc')) },
        { id: 'term', label: `Terminal: ${cur.name}`, hint: 'T', icon: <Icon name="terminal" />, run: done(() => go(`agent/${cur.id}/terminal`)) },
      );
    }
    const ag: Item[] = [...agents].sort(byAttention).map((a) => ({
      id: a.id, label: a.name, hint: statusLine(a, approvals), icon: <Avatar agent={a} size={24} waiting={approvals.some((p) => p.agentId === a.id)} />,
      run: done(() => go(`agent/${a.id}`)),
    }));
    const all = [...ag, ...acts];
    if (!q) return all;
    const ql = q.toLowerCase();
    return all.filter((i) => i.label.toLowerCase().includes(ql)).sort((a, b) => Number(!a.label.toLowerCase().startsWith(ql)) - Number(!b.label.toLowerCase().startsWith(ql)));
  }, [agents, approvals, q, cur, onClose, onNew]);

  const s = Math.min(sel, Math.max(0, items.length - 1));
  return (
    <Sheet title="Go to" onClose={onClose}>
      <div className="palette">
        <input autoFocus value={q} placeholder="Agent or action" aria-label="Search agents and actions"
          onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel(Math.min(items.length - 1, s + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel(Math.max(0, s - 1)); }
            if (e.key === 'Enter') { e.preventDefault(); items[s]?.run(); }
          }} />
        <div className="pal-list" role="listbox">
          {items.slice(0, 40).map((it, i) => (
            <button key={it.id} role="option" aria-selected={i === s} className={`pal-item ${i === s ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={it.run}>
              <span className="pal-icon">{it.icon}</span><span className="pal-label">{it.label}</span>{it.hint ? <span className="faint small trunc pal-hint">{it.hint}</span> : null}
            </button>
          ))}
          {!items.length ? <p className="faint small pad">Nothing matches.</p> : null}
        </div>
      </div>
    </Sheet>
  );
}
