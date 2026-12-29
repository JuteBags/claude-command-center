// The Inbox's "Needs you" as a deck (owner, 29 Dec 2026): one decision at a time, oldest first, each a "from" tab.
// Answering brings the next one up; "Later" puts it at the back; "See all" lists everyone (needs.tsx).
import { useState } from 'react';
import { CircleCheck } from 'lucide-react';
import { RECENT_MS, useStore } from '../store.ts';
import type { ShareAsk } from '../types.ts';
import { ago, go, useTick } from '../util.ts';
import { Avatar } from '../components/Avatar.tsx';
import { DialogCard } from '../components/Cards.tsx';
import { ShareAskCard } from '../components/Share.tsx';
import { Decision, Guarded } from '@/ui/decision';
import { inDeckOrder } from '@/ui/deck-order';

export function Deck({ asks: open, onAsked, hotkeys, timeoutSec }: { asks: ShareAsk[]; onAsked: (previewId: string) => void; hotkeys: boolean; timeoutSec?: number }) {
  useTick(1000);
  const agents = useStore((s) => s.agents);
  const approvals = useStore((s) => s.approvals);
  const recent = useStore((s) => s.recent);
  const [later, setLater] = useState<string[]>([]);
  const cards = inDeckOrder([
    ...approvals.map((a) => ({ id: a.id, at: a.createdAt, agentId: a.agentId, approval: a })),
    ...agents.filter((a) => a.dialog && !approvals.some((p) => p.agentId === a.id))
      .map((a) => ({ id: `${a.id}:${a.dialog!.key}`, at: a.needsSince ?? a.lastActive, agentId: a.id, dialog: a.dialog! })),
    ...open.map((k) => ({ id: `share:${k.previewId}`, at: k.at, agentId: k.by, ask: k })),
  ], later);
  const top = cards[0];
  const done = recent.filter((r) => Date.now() - r.at < RECENT_MS).at(-1);
  const agent = top ? agents.find((a) => a.id === top.agentId) : undefined;
  const n = cards.length;
  return (
    <div>
      <p className="deck-done" role="status">{done ? <><CircleCheck size={16} aria-hidden /><span className="trunc">{done.agentName}: {done.text}</span></> : null}</p>
      {top ? (
        <div className={`deck ${n > 1 ? 'more' : ''} ${n > 2 ? 'many' : ''}`}>
            <article className="deck-card" key={agent?.id ?? top.id}>
              <header className="from-head">
                {agent ? <a className="from-who" href={`#/agent/${agent.id}`}><span>from</span><Avatar agent={agent} size={26} /><b className="trunc">{agent.name}</b></a> : null}
                <span className="from-time num">{ago(top.at)}</span>
              </header>
              {'ask' in top && top.ask ? <Guarded id={top.id}><ShareAskCard key={top.id} ask={top.ask} onAnswered={() => onAsked(top.ask.previewId)} /></Guarded>
                : 'approval' in top && top.approval ? <Decision a={top.approval} agent={agent} hotkeys={hotkeys} timeoutSec={timeoutSec} />
                : agent?.dialog ? <Guarded id={top.id}><DialogCard key={top.id} agent={agent} dialog={agent.dialog} /></Guarded> : null}
            </article>
          <footer className="deck-foot">
            {n > 1 ? <button type="button" onClick={() => setLater([...later.filter((x) => x !== top.id), top.id])}>Later</button> : <span />}
            {n > 1 ? <span className="num">1 of {n}</span> : null}
            {agent ? <button type="button" onClick={() => go(`agent/${agent.id}`)}>Reply instead</button> : <span />}
          </footer>
        </div>
      ) : null}
    </div>
  );
}
