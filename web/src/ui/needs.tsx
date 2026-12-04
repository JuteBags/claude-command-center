// The Inbox's "Needs you" group (docs/VISUAL.md rule 2): one row per waiting agent, saying what it asks. A row opens
// in place to answer; after an answer it shows Sending, then Done, and the next waiting agent opens below it.
import { useState } from 'react';
import { ChevronRight, CircleCheck, CircleHelp, LoaderCircle, MessageSquare, ShieldCheck } from 'lucide-react';
import { RECENT_MS, useStore } from '../store.ts';
import type { AgentView, ApprovalView } from '../types.ts';
import { ago, go, useTick } from '../util.ts';
import { Avatar } from '../components/Avatar.tsx';
import { DialogCard } from '../components/Cards.tsx';
import { Badge } from '@/ui/badge';
import { Decision, askLine } from '@/ui/decision';
import { cn } from '@/ui/utils';

export type Verbosity = 'minimal' | 'normal' | 'detailed';

interface Waiting { agent: AgentView; items: ApprovalView[] }

function Count({ icon, n, label }: { icon: React.ReactNode; n: number; label: string }) {
  return (
    <Badge aria-label={`${n} ${label}${n > 1 ? 's' : ''}`} className="h-7 gap-1 rounded-full bg-need-soft px-2.5 text-[13px] font-[680] text-need [&>svg]:size-3.5!">
      {icon}<span className="tabular-nums">{n}</span>
    </Badge>
  );
}

function Row({ w, open, onToggle, hotkeys, timeoutSec }: { w: Waiting; open: boolean; onToggle: () => void; hotkeys?: boolean; timeoutSec?: number }) {
  const { agent: a, items } = w;
  const first = items[0];
  const sending = useStore((s) => (first ? s.decisions[first.id]?.state === 'sending' : false));
  const perms = items.filter((p) => p.tool !== 'AskUserQuestion').length;
  const held = !items.length && !!a.dialog?.held;
  const questions = items.length - perms + (a.dialog && !items.length && !held ? 1 : 0);
  const line = first ? askLine(first, a.cwd) : held ? `Message from ${a.dialog!.held!.from} is waiting` : a.dialog?.title ?? '';
  const total = items.length + (a.dialog && !items.length ? 1 : 0);
  return (
    <li data-open={open ? '' : undefined} className={cn('list-none rounded-[18px] transition-colors duration-150', open && 'bg-white/[.045] ring-1 ring-need/25')}>
      <div className="flex items-stretch">
        <button type="button" onClick={onToggle} aria-expanded={open}
          className="flex min-h-16 min-w-0 flex-1 items-start gap-3 rounded-[18px] py-3 pr-1 pl-3 text-left">
          <Avatar agent={a} size={44} waiting />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex items-baseline gap-2">
              <span className="truncate text-[17px] font-[680] text-foreground">{a.name}</span>
              <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">{ago(first?.createdAt ?? a.needsSince ?? a.lastActive)}</span>
            </span>
            <span className={cn('text-[15px] leading-snug break-words text-muted-foreground', !open && 'line-clamp-3', open && 'sr-only')}>{line}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 pt-1">
            {sending ? <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Sending</span> : (<>
              {perms ? <Count icon={<ShieldCheck aria-hidden />} n={perms} label="permission" /> : null}
              {questions ? <Count icon={<CircleHelp aria-hidden />} n={questions} label="question" /> : null}
              {held ? <Count icon={<MessageSquare aria-hidden />} n={1} label="held message" /> : null}
            </>)}
          </span>
        </button>
        <button type="button" onClick={() => go(`agent/${a.id}`)} aria-label={`Open ${a.name}`}
          className="grid w-11 shrink-0 place-items-center rounded-[14px] text-muted-foreground hover:text-foreground">
          <ChevronRight className="size-5" aria-hidden />
        </button>
      </div>
      {open ? (
        <div className="px-3 pt-1 pb-3.5 [&_.dialog]:bg-transparent [&_.dialog]:p-0 [&_.dialog]:shadow-none">
          {first
            ? <Decision a={first} agent={a} of={total > 1 ? `1 of ${total}` : undefined} hotkeys={hotkeys} timeoutSec={timeoutSec} />
            : a.dialog ? <DialogCard agent={a} dialog={a.dialog} /> : null}
        </div>
      ) : null}
    </li>
  );
}

function DoneRow({ r }: { r: { agentId: string; agentName: string; text: string } }) {
  const agent = useStore((s) => s.agents.find((x) => x.id === r.agentId));
  return (
    <li className="flex min-h-16 list-none items-center gap-3 rounded-[18px] py-3 pr-3 pl-3 opacity-80" role="status">
      {agent ? <Avatar agent={agent} size={44} /> : <span className="size-11" />}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[17px] font-[680] text-foreground">{r.agentName}</span>
        <span className="line-clamp-2 text-[15px] leading-snug text-muted-foreground">{r.text}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-[13px] font-[560] text-done"><CircleCheck className="size-4" aria-hidden />Done</span>
    </li>
  );
}

export function NeedsList({ agents, verbosity, hotkeysOn, timeoutSec }: { agents: AgentView[]; verbosity: Verbosity; hotkeysOn: boolean; timeoutSec?: number }) {
  useTick(1000);
  const approvals = useStore((s) => s.approvals);
  const recent = useStore((s) => s.recent);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const waiting: Waiting[] = agents
    .map((agent) => ({ agent, items: approvals.filter((p) => p.agentId === agent.id).sort((x, y) => x.createdAt - y.createdAt) }))
    .filter((w) => w.items.length || w.agent.dialog)
    .sort((x, y) => (x.items[0]?.createdAt ?? x.agent.needsSince ?? x.agent.lastActive) - (y.items[0]?.createdAt ?? y.agent.needsSince ?? y.agent.lastActive));
  const live = new Set(waiting.map((w) => w.agent.id));
  const done = recent.filter((r) => Date.now() - r.at < RECENT_MS && !live.has(r.agentId));
  const isOpen = (id: string, i: number) => toggled[id] ?? (verbosity === 'detailed' || (verbosity === 'normal' && i === 0));
  const firstOpen = waiting.findIndex((w, i) => isOpen(w.agent.id, i));
  return (
    <ul className="m-0 flex flex-col gap-1 p-0">
      {/* An answered row stays where it was (it was the oldest, so first) as Done; the next one opens below it. */}
      {done.map((r) => <DoneRow key={r.id} r={r} />)}
      {waiting.map((w, i) => (
        <Row key={w.agent.id} w={w} open={isOpen(w.agent.id, i)} onToggle={() => setToggled({ ...toggled, [w.agent.id]: !isOpen(w.agent.id, i) })}
          hotkeys={hotkeysOn && i === firstOpen} timeoutSec={timeoutSec} />
      ))}
    </ul>
  );
}
