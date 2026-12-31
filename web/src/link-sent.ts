// What this agent told the owner's other computers over CCC Link. It goes out through a command, so the transcript has
// no message for it (and often not even the command's output); CCC's own record of what was sent does.
import { useEffect, useMemo, useState } from 'react';
import { api, type LinkSent } from './api.ts';
import { withSent } from './frames.ts';
import type { ChatItem } from './types.ts';

export function useWithSent(agentId: string | undefined, items: ChatItem[] | undefined): ChatItem[] | undefined {
  const [got, setGot] = useState<{ agent: string; list: LinkSent[] } | null>(null);
  useEffect(() => {
    if (!agentId) return;
    let off = false, busy = false, again = false, list: LinkSent[] = [];
    const load = async () => {
      if (busy) { again = true; return; }
      busy = true;
      try {
        const more = await api.linkSent(agentId, list.reduce((m, s) => Math.max(m, s.at), 0));
        if (!off && more.length) { const ids = new Set(more.map((s) => s.id)); list = [...list.filter((s) => !ids.has(s.id)), ...more]; setGot({ agent: agentId, list }); }
      } catch { /* the next event or opening asks again */ }
      busy = false;
      if (again && !off) { again = false; void load(); }
    };
    const back = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    window.addEventListener('ccc:links', load); document.addEventListener('visibilitychange', back);
    return () => { off = true; window.removeEventListener('ccc:links', load); document.removeEventListener('visibilitychange', back); };
  }, [agentId]);
  const list = got?.agent === agentId ? got?.list : undefined;
  return useMemo(() => (items && list ? withSent(items, list) : items), [items, list]);
}
