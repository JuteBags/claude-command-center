// Hold an agent (or right-click it) → Pin or Unpin. Everything else about an agent is in its own menu, inside the chat.
import { api } from '../api.ts';
import { toast, useStore } from '../store.ts';
import { Icon } from '../components/Icon.tsx';
import { Sheet } from '../components/Sheet.tsx';

export function PinSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const a = useStore((s) => s.agents.find((x) => x.id === id));
  if (!a) return null;
  const flip = () => { onClose(); void api.prefs(a.id, { pinned: !a.pinned }).then(() => toast(a.pinned ? `${a.name} unpinned` : `${a.name} pinned to the top`)).catch(() => {}); };
  return (
    <Sheet title={a.name} onClose={onClose}>
      <div className="menu"><button className="menu-item" onClick={flip}><Icon name="pin" />{a.pinned ? 'Unpin' : 'Pin to the top'}</button></div>
    </Sheet>
  );
}
