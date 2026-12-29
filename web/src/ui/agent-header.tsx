// The agent screen's header and tabs (docs/ui-proposal.md swap 2). Header slots, nothing dot-joined:
//   name · line 2: state ("2 waiting", or what it is doing) then the model · the context ring with % · ⋯
// The release label, the connection and prev/next agent live in the ⋯ sheet. A red connection chip still shows here
// when the link is slow or down, so an outage is never hidden on this screen.
// Tabs: Base UI Tabs (line, with an indicator and roving focus) and Badge counts; all five fit down to 360 px.
import { Tabs } from '@base-ui/react/tabs';
import { ChevronLeft, Ellipsis, PanelLeft, Power } from 'lucide-react';
import { useSideOpen } from '@/ui/side';
import type { AgentView, ApprovalView } from '../types.ts';
import { statusLine } from '../util.ts';
import { Avatar } from '../components/Avatar.tsx';
import { Ring } from '../components/Usage.tsx';
import { PingChip, usePing } from '../components/Ping.tsx';
import { Badge } from '@/ui/badge';
import { Button } from '@/ui/button';
import { cn } from '@/ui/utils';

export type Pane = 'chat' | 'changes' | 'files' | 'artifacts' | 'terminal';

const icon = 'size-11 rounded-[14px] text-muted-foreground hover:text-foreground';

export function AgentHeader({ agent, mine, approvals, desktop, starting, onBack, onWake, onMenu, onSide }: {
  agent: AgentView; mine: ApprovalView[]; approvals: ApprovalView[]; desktop: boolean; starting: boolean;
  onBack: () => void; onWake: () => void; onMenu: () => void; onSide?: () => void;
}) {
  const sideOpen = useSideOpen();
  const ping = usePing();
  const waiting = mine.length + (agent.dialog && !mine.length ? 1 : 0);
  const state = starting ? 'Starting… this can take a few seconds'
    : waiting ? (mine.length ? `${mine.length} waiting` : 'Waiting on you')
    // A phone's header has room for one word; the strip in the chat says what it is doing.
    : agent.status === 'working' && !desktop ? 'Working' : statusLine(agent, approvals);
  // A short state stays whole ("Idle", "Asleep", a wait): the model gives way instead. A long one (what it's doing) truncates.
  const keep = !!waiting || (!starting && state.length <= 14);
  const tone = waiting ? 'text-need' : starting || (agent.status === 'working' && !desktop) ? 'text-work' : 'text-muted-foreground';
  const s = agent.stats;
  const old = s ? agent.status === 'closed' || Date.now() - s.at > 10 * 60_000 : false;
  const ctxTitle = s ? `${s.model}${s.modelId ? ` (${s.modelId})` : ''}: context ${Math.round(s.contextPct)}% used${s.costUsd != null ? `, $${s.costUsd.toFixed(2)} this session` : ''}` : '';
  const raw = s?.model ?? agent.model ?? null;
  const model = raw ? raw.replace(/^./, (c) => c.toUpperCase()) : null;
  return (
    <header className={cn('agent-head v2', waiting && 'state-light')}>
      {!desktop ? <Button variant="ghost" size="icon" className={cn(icon, '-mr-1')} onClick={onBack} aria-label="Back"><ChevronLeft className="size-6" /></Button> : null}
      {/* Desktop: show or hide the sidebar (also Ctrl/⌘+B, or B). */}
      {desktop && onSide ? (
        <Button variant="ghost" size="icon" className={cn(icon, 'size-9 -ml-1 rounded-[10px]')} onClick={onSide} aria-pressed={!sideOpen}
          aria-label={sideOpen ? 'Hide the sidebar' : 'Show the sidebar'} title={`${sideOpen ? 'Hide' : 'Show'} the sidebar  (Ctrl+B)`}><PanelLeft className="size-[19px]" /></Button>
      ) : null}
      <Avatar agent={agent} size={desktop ? 40 : 44} waiting={!!mine.length} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 pl-1">
        <h1 className="m-0 flex min-w-0 items-center gap-1.5 text-[18px] leading-tight font-[680] tracking-[-0.015em] text-foreground">
          <span className="truncate">{agent.name}</span>
          {agent.notify === false ? <span className="muted-glyph" title="Muted" aria-label="Muted"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 16V11a6 6 0 019.5-4.9M18 11v5l1.5 2H8M10 20.5h4M4 4l16 16" /></svg></span> : null}
        </h1>
        <p className="m-0 flex min-w-0 items-baseline gap-2 text-[14px] leading-snug">
          {/* The state is the key fact: when it's a wait, it keeps its width and the model gives way. */}
          <span className={cn('font-[560]', keep ? 'shrink-0' : 'min-w-0 truncate', tone)} title={agent.status === 'working' ? agent.activity ?? undefined : undefined}>{state}</span>
          {model ? <span className={cn('text-muted-foreground', keep ? 'min-w-0 truncate' : 'shrink-0')}>{model}</span> : null}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {agent.status === 'closed' && !starting ? <Button className="h-9 gap-1.5 rounded-full px-3.5 text-[14px] font-[680]" onClick={onWake}><Power className="size-4" />Wake</Button> : null}
        {/* Phones: the chat has no top bar, so the ping lives here, always (owner, 4 Dec 2026): a small chip, the coloured
            dot and the number without its unit, so it doesn't squeeze the name and the state. Offline: the red dot alone. */}
        {!desktop ? <PingChip inHeader dotOnly={ping.q === 'down'} /> : null}
        {s && !starting && agent.status !== 'closed' ? (
          <span className={cn('flex items-center gap-1.5 px-1 text-[13px] font-[560] tabular-nums text-muted-foreground', old && 'opacity-70')} title={ctxTitle} aria-label={ctxTitle}>
            <Ring pct={s.contextPct} size={22} />{Math.round(s.contextPct)}%
          </span>
        ) : null}
        <Button variant="ghost" size="icon" className={icon} onClick={onMenu} aria-label="Agent menu"><Ellipsis className="size-6" /></Button>
      </div>
    </header>
  );
}

export function AgentTabs({ active, beside, counts, onPick }: { active: Pane; beside?: Pane; counts: Partial<Record<Pane, number>>; onPick: (p: Pane) => void }) {
  const items: [Pane, string, string?][] = [['chat', 'Chat'], ['changes', 'Changes'], ['files', 'Files'], ['artifacts', 'Artifacts'], ['terminal', 'Terminal', 'Terminal  T']];
  return (
    <Tabs.Root value={active}>
      {/* Each tab acts on click (and Enter/Space after arrow keys), so tapping the open Terminal tab still toggles the split. */}
      <Tabs.List aria-label="View" className="tabs v2 relative flex gap-0.5 px-2">
        {items.map(([p, label, title]) => (
          <Tabs.Tab key={p} value={p} title={beside === p ? 'Terminal is open beside the chat: click to close  T' : title} data-beside={beside === p ? '' : undefined} onClick={() => onPick(p)}
            className="flex h-11 min-w-0 flex-auto items-center justify-center gap-1 px-1.5 text-[14px] font-[560] whitespace-nowrap text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:rounded-[10px] focus-visible:ring-2 focus-visible:ring-ring data-active:text-foreground min-[900px]:flex-none min-[900px]:px-3">
            {label}
            {/* Open beside the main pane (desktop split): a small dot, the tab stays clickable to close it. */}
            {beside === p ? <span className="tab-beside" aria-label="(open beside)" /> : null}
            {counts[p] ? <Badge className="h-5 min-w-5 rounded-full bg-white/10 px-1.5 text-[12px] font-[680] text-foreground tabular-nums">{counts[p]}</Badge> : null}
          </Tabs.Tab>
        ))}
        <Tabs.Indicator className="absolute bottom-0 left-(--active-tab-left) h-0.5 w-(--active-tab-width) rounded-full bg-primary transition-[left,width] duration-200 ease-ccc motion-reduce:transition-none" />
      </Tabs.List>
    </Tabs.Root>
  );
}
