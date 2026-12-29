// What waits on you, answered where it appears: opened in place in the Inbox, and docked above an agent's composer.
// docs/VISUAL.md rules 3 (risky commands), 4 (questions) and 5 (honest state).
import { useEffect, useRef, useState } from 'react';
import { CircleHelp, Ellipsis, LoaderCircle, RotateCw, ShieldAlert, ShieldCheck, WifiOff, X } from 'lucide-react';
import { api } from '../api.ts';
import { useStore, type DecisionKind } from '../store.ts';
import { DANGER, RISK_LABEL, type AgentView, type ApprovalView } from '../types.ts';
import { diffCount, shortPath, toolDiff, useSyncing } from '../util.ts';
import { Diff, InputView, hotkeyTarget, mcpServer } from '../components/Cards.tsx';
import { Button } from '@/ui/button';
import { Badge } from '@/ui/badge';
import { HoldButton } from '@/ui/hold-button';
import { ARRIVE_MS, DecisionGuard } from '@/ui/guard';
import { cn } from '@/ui/utils';

const CMD = new Set(['Bash', 'PowerShell', 'Monitor']);
const isCmdTool = (a: ApprovalView) => CMD.has(a.tool);

/** The folded strip's words, while the keyboard is up: "Allow a push?", "Allow this edit?". */
export function foldTitle(a: ApprovalView): string {
  if (a.tool === 'AskUserQuestion') return 'A question for you';
  const cmd = String(a.input?.command ?? '');
  if (CMD.has(a.tool)) {
    const verb = /^\s*(?:sudo\s+)?git\s+push\b/.test(cmd) ? 'a push' : /^\s*(?:sudo\s+)?(?:rm|rmdir)\b/.test(cmd) ? 'a delete' : /^\s*(?:npm|pnpm|yarn|pip3?|uv|cargo|apt(?:-get)?)\s+(?:install|add|i)\b/.test(cmd) ? 'an install' : 'a command';
    return `Allow ${verb}?`;
  }
  return askTitle(a);
}

/** The question an approval asks, in words: "Allow this command?". */
export function askTitle(a: ApprovalView): string {
  switch (a.tool) {
    case 'Bash': case 'PowerShell': return 'Allow this command?';
    case 'Monitor': return 'Allow watching this command?';
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return 'Allow this edit?';
    case 'Write': return 'Allow creating this file?';
    case 'WebFetch': return 'Allow fetching this page?';
    case 'WebSearch': return 'Allow this search?';
    case 'Read': return 'Allow reading this file?';
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(a.tool);
  if (mcp) return `Allow ${mcpServer(a.tool)}: ${mcp[2].replace(/_/g, ' ')}?`;
  return `Allow ${a.tool}?`;
}

/** The heading: Claude's own words for the step when it gave some ("Push the release branch?"). The full command stays
 *  right below it, so the words never stand in for what runs. */
export function headTitle(a: ApprovalView): string {
  const words = isCmdTool(a) && typeof a.input?.description === 'string' ? a.input.description.trim().replace(/[.!?…]+$/, '') : '';
  return words && words.length <= 90 ? `${words}?` : askTitle(a);
}

/** One line saying what is asked, for a collapsed row: the full command, never cut short here. */
export function askLine(a: ApprovalView, cwd?: string): string {
  if (a.tool === 'AskUserQuestion') return String(a.input?.questions?.[0]?.question ?? 'A question for you');
  if (CMD.has(a.tool)) return `Allow: ${String(a.input?.command ?? a.summary)}`;
  const path = typeof a.input?.file_path === 'string' ? shortPath(a.input.file_path, cwd) : null;
  if (path) return `${a.tool === 'Write' ? 'Create' : a.tool === 'Read' ? 'Read' : 'Edit'} ${path}`;
  // MCP and other tools: the question alone; their input is often raw JSON, shown in full once the row opens.
  return askTitle(a).replace(/\?$/, '');
}

export const isRisky = (a: ApprovalView) => a.risk.some((r) => DANGER.includes(r));

const PENDING: Record<DecisionKind, string> = { allow: 'Allowing', always: 'Allowing always', deny: 'Denying', answer: 'Sending your answer' };
const FAILED: Record<DecisionKind, string> = { allow: 'Allow', always: 'Always allow', deny: 'Deny', answer: 'Your answer' };

/** Sending, failed, unsure or reconnecting, as words: never a faded button. */
function DecisionState({ id }: { id: string }) {
  const d = useStore((s) => s.decisions[id]);
  const stale = useSyncing();
  if (d?.state === 'sending') {
    return (
      <p role="status" className="flex min-h-11 items-center justify-center gap-2 rounded-[14px] border border-border-strong/0 bg-white/5 px-4 text-[15px] font-[560] text-foreground">
        <LoaderCircle className="size-4 animate-spin" aria-hidden />{PENDING[d.kind]}
      </p>
    );
  }
  if (d?.state === 'failed' || d?.state === 'unsure') {
    return (
      <div role="alert" className="flex items-center gap-3 rounded-[14px] bg-bad-soft px-3.5 py-2.5">
        <X className="size-4 shrink-0 text-bad" aria-hidden />
        <div className="min-w-0 flex-1 text-[13px] leading-snug">
          {d.state === 'failed'
            ? <><p className="text-[15px] font-[560] text-foreground">{FAILED[d.kind]} didn't reach the box</p><p className="text-muted-foreground">Nothing ran. It is still waiting for you.</p></>
            : <><p className="text-[15px] font-[560] text-foreground">No answer from the box</p><p className="text-muted-foreground">If it arrived, this clears by itself. Trying again is safe.</p></>}
        </div>
        <Button variant="secondary" className="h-11 rounded-[14px] px-4 text-[15px]" onClick={() => api.retryDecision(id)}><RotateCw aria-hidden />Try again</Button>
      </div>
    );
  }
  if (stale) {
    return (
      <p role="status" className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <WifiOff className="size-4 text-need" aria-hidden />Reconnecting. Answers unlock when the box is back.
      </p>
    );
  }
  return null;
}

function Head({ icon, title, short, of, children }: { icon: React.ReactNode; title: string; short?: string; of?: string; children?: React.ReactNode }) {
  return (
    <div className="decision-head flex items-center gap-x-2 gap-y-1">
      <span className="shrink-0 self-start pt-px text-need [&_svg]:size-[18px]" aria-hidden>{icon}</span>
      <h3 className="m-0 min-w-0 text-[17px] leading-tight font-[680] text-foreground">
        <span className="fold-full">{title}</span>{short ? <span className="fold-short">{short}</span> : null}
      </h3>
      {children}
      {of ? <span className="ml-auto shrink-0 self-start pt-0.5 text-[13px] text-muted-foreground tabular-nums">{of}</span> : null}
      {/* Keyboard up (composer focused): the dock folds to this line; Review drops the keyboard and opens it again.
          pointerdown keeps the focus until the click, so the strip doesn't move under the finger. */}
      <button type="button" className="fold-review ml-auto h-11 shrink-0 rounded-[12px] px-3 text-[15px] font-[600] text-foreground"
        onPointerDown={(e) => e.preventDefault()} onClick={() => (document.activeElement as HTMLElement | null)?.blur?.()}>Review</button>
    </div>
  );
}

const btn = 'h-11 rounded-[14px] px-4 text-[15px] font-[560]';

export function ApprovalDecision({ a, agent, of, hotkeys, timeoutSec }: {
  a: ApprovalView; agent?: AgentView; of?: string; hotkeys?: boolean; timeoutSec?: number;
}) {
  const [more, setMore] = useState(false);
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const d = useStore((s) => s.decisions[a.id]);
  const stale = useSyncing();
  const area = useRef<HTMLTextAreaElement>(null);
  const risky = isRisky(a);
  const tags = a.risk.filter((r) => RISK_LABEL[r]).sort((x, y) => Number(DANGER.includes(y)) - Number(DANGER.includes(x)));
  const [tag, ...moreTags] = tags; // one tag; any others are said in the reason text
  const reasonText = [isCmdTool(a) && a.input?.description && headTitle(a) === askTitle(a) ? String(a.input.description).replace(/([^.!?])$/, '$1.') : null, moreTags.length ? `Also ${moreTags.map((r) => RISK_LABEL[r]).join(', ')}.` : null].filter(Boolean).join(' ');
  const isCmd = CMD.has(a.tool);
  const diff = toolDiff(a.tool, a.input);
  const path = typeof a.input?.file_path === 'string' ? shortPath(a.input.file_path, agent?.cwd) : null;
  const left = timeoutSec ? Math.max(0, Math.round((a.createdAt + timeoutSec * 1000 - Date.now()) / 60000)) : null;
  const sending = d?.state === 'sending';
  const locked = stale || sending;
  useEffect(() => { if (denying) area.current?.focus(); }, [denying]);

  const decide = (decision: 'allow' | 'always' | 'deny', message?: string, interrupt?: boolean) => void api.decide(a.id, decision, message, interrupt);

  // Number keys answer only what you can read in full here, and never allow something risky (App.tsx checks too).
  const keys = !!hotkeys && !denying && !locked;
  useEffect(() => {
    if (!keys) return;
    hotkeyTarget.id = a.id; hotkeyTarget.at = performance.now();
    return () => { if (hotkeyTarget.id === a.id) hotkeyTarget.id = null; };
  }, [keys, a.id]);

  return (
    <section aria-label={`${a.agentName}: ${askTitle(a)}`} className="flex flex-col gap-3">
      <Head icon={risky ? <ShieldAlert /> : <ShieldCheck />} title={headTitle(a)} short={foldTitle(a)} of={of} />

      <div className="flex max-h-[min(38dvh,340px)] flex-col gap-2 overflow-y-auto">
        {isCmd ? (
          <pre className="m-0 rounded-[12px] bg-black/40 px-3 py-2.5 font-mono text-[14px] leading-relaxed whitespace-pre-wrap break-words text-foreground"><code>{String(a.input?.command ?? a.summary)}</code></pre>
        ) : path ? (
          <p className="m-0 flex items-center gap-2 font-mono text-[14px] text-foreground">
            <span className="min-w-0 break-all">{path}</span>
            {diff ? <span className="ml-auto shrink-0 tabular-nums"><span className="text-done">+{diffCount(diff).add}</span> <span className="text-bad">−{diffCount(diff).del}</span></span> : null}
          </p>
        ) : null}
        {diff ? <Diff lines={diff} max={14} /> : !isCmd && !path ? <InputView input={a.input} /> : null}
        {reasonText || tag ? (
          <p className="m-0 flex items-start gap-2 text-[13px] text-muted-foreground">
            {reasonText ? <span className="min-w-0 flex-1">{reasonText}</span> : null}
            {tag ? (
              <Badge className={cn('h-6 shrink-0 rounded-full px-2.5 text-[12px] font-[560]', DANGER.includes(tag) ? 'bg-bad-soft text-[color-mix(in_oklab,var(--bad)_55%,white)]' : 'bg-white/8 text-muted-foreground')}>
                {RISK_LABEL[tag].replace(/^./, (c) => c.toUpperCase())}
              </Badge>
            ) : null}
          </p>
        ) : null}
      </div>

      <DecisionState id={a.id} />

      {sending ? null : denying ? (
        <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); decide('deny', reason || undefined); }}>
          <textarea ref={area} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Tell Claude why, or what to do instead" aria-label="Reason"
            className="w-full rounded-[14px] text-[16px]" />
          <div className="flex gap-2">
            <Button type="submit" disabled={locked} className={cn(btn, 'flex-1')}>Deny</Button>
            <Button type="button" variant="secondary" disabled={locked} className={cn(btn, 'flex-1')} onClick={() => decide('deny', reason || undefined, true)}>Deny and stop</Button>
            <Button type="button" variant="ghost" className={btn} onClick={() => setDenying(false)}>Back</Button>
          </div>
        </form>
      ) : (
        <>
          <div className="flex gap-2">
            {risky ? (
              <>
                <Button disabled={locked} className={cn(btn, 'flex-1')} onClick={() => decide('deny')}>Deny{keys ? <kbd>3</kbd> : null}</Button>
                <HoldButton label="Hold to allow" disabled={locked} onConfirm={() => decide('allow')}
                  className={cn(btn, 'inline-flex flex-1 items-center justify-center bg-secondary text-foreground ring-1 ring-white/15 disabled:opacity-50')}>
                  <span className="whitespace-nowrap">Hold<span className="max-[379px]:hidden"> to allow</span></span>
                </HoldButton>
              </>
            ) : (
              <>
                <Button variant="secondary" disabled={locked} className={cn(btn, 'flex-1')} onClick={() => decide('deny')}>Deny{keys ? <kbd>3</kbd> : null}</Button>
                <Button disabled={locked} className={cn(btn, 'flex-1')} onClick={() => decide('allow')}>Allow{keys ? <kbd>1</kbd> : null}</Button>
              </>
            )}
            <Button variant="ghost" aria-label="More answers" aria-expanded={more} className={cn(btn, 'w-11 px-0')} onClick={() => setMore(!more)}><Ellipsis className="size-5" /></Button>
          </div>
          {more ? (
            <div className="flex flex-col gap-1" role="group" aria-label="More answers">
              {a.canAlways && !risky ? (
                <Button variant="ghost" disabled={locked} className={cn(btn, 'justify-start')} title={`Always allow: ${a.alwaysLabel}`} onClick={() => decide('always')}>
                  <span className="truncate">Always allow{a.alwaysLabel ? ` ${a.alwaysLabel}` : ''}</span>{keys ? <kbd>2</kbd> : null}
                </Button>
              ) : null}
              <Button variant="ghost" disabled={locked} className={cn(btn, 'justify-start')} onClick={() => setDenying(true)}>Deny with a reason</Button>
              <Button variant="ghost" disabled={locked} className={cn(btn, 'justify-start')} onClick={() => decide('deny', undefined, true)}>Deny and stop</Button>
            </div>
          ) : null}
        </>
      )}
      {left !== null && left <= 5 ? <p className="m-0 text-[13px] text-muted-foreground">Falls back to the terminal in {left < 1 ? 'under a minute' : `${left}m`}</p> : null}
    </section>
  );
}

interface Draft { step: number; picked: Record<number, string[]>; other: Record<number, string> }
/** Answers being written, by request id (#56). Cleared on send or Skip; a resolved request just leaves a tiny entry. */
const drafts = new Map<string, Draft>();

interface Q { question: string; header?: string; options?: { label: string; description?: string }[]; multiSelect?: boolean }

/** Claude's question form: one question at a time; single choice answers on tap, multi choice with "Send N". */
export function QuestionDecision({ a, of }: { a: ApprovalView; of?: string }) {
  const qs: Q[] = Array.isArray(a.input?.questions) ? a.input.questions : [];
  // #56: the answer in progress lives outside the component, keyed by the request id, so a re-render, a remount
  // (row folded, dock <-> Inbox), the keyboard opening or a live update never loses a tick or the typed text.
  const draft = drafts.get(a.id) ?? { step: 0, picked: {}, other: {} };
  const [step, setStepS] = useState(draft.step);
  const [picked, setPickedS] = useState<Record<number, string[]>>(draft.picked);
  const [other, setOtherS] = useState<Record<number, string>>(draft.other);
  const keep = (d: Partial<Draft>) => drafts.set(a.id, { step, picked, other, ...drafts.get(a.id), ...d });
  const setStep = (v: number) => { keep({ step: v }); setStepS(v); };
  const setPicked = (v: Record<number, string[]>) => { keep({ picked: v }); setPickedS(v); };
  const setOther = (v: Record<number, string>) => { keep({ other: v }); setOtherS(v); };
  const d = useStore((s) => s.decisions[a.id]);
  const stale = useSyncing();
  const locked = stale || d?.state === 'sending';
  const q = qs[step];
  if (!q) return null;
  // Multi-select sends every tick plus your own words; single choice sends either the option or your words.
  const answerOf = (i: number, p = picked, o = other) => {
    const own = o[i]?.trim();
    if (qs[i]?.multiSelect) return [...(p[i] ?? []), ...(own ? [own] : [])].join(', ');
    return own || (p[i] ?? []).join(', ');
  };
  const finish = (p: Record<number, string[]>, o: Record<number, string>) => {
    if (step < qs.length - 1) { setStep(step + 1); return; }
    const answers = Object.fromEntries(qs.map((x, i) => [x.question, answerOf(i, p, o)]));
    drafts.delete(a.id);
    void api.answerQuestions(a.id, answers);
  };
  const choose = (label: string) => {
    if (q.multiSelect) { const cur = picked[step] ?? []; setPicked({ ...picked, [step]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] }); return; }
    const p = { ...picked, [step]: [label] }, o = { ...other, [step]: '' };
    setPicked(p); setOther(o); finish(p, o);
  };
  const count = (picked[step] ?? []).length;
  const own = other[step]?.trim();
  const last = step === qs.length - 1;
  const ofText = qs.length > 1 ? `${step + 1} of ${qs.length}` : of;

  return (
    <section aria-label={`${a.agentName} asks: ${q.question}`} className="flex flex-col gap-3">
      <Head icon={<CircleHelp />} title={q.question} short="A question for you" of={ofText} />
      {q.multiSelect ? <p className="m-0 -mt-1.5 text-[13px] text-muted-foreground">Pick any</p> : null}

      {/* No scroller of its own: the card (dock or Inbox row) scrolls. A nested scroller with overscroll-contain
          trapped a swipe that began on an option, so the answer box and Skip below could not be reached. */}
      <div className="flex flex-col gap-2" role="group" aria-label="Options">
        {(q.options ?? []).map((o, i) => {
          const on = (picked[step] ?? []).includes(o.label) && (q.multiSelect || !own);
          return (
            <button key={o.label} type="button" disabled={locked} aria-pressed={q.multiSelect ? on : undefined} onClick={() => choose(o.label)}
              className={cn('flex min-h-11 w-full shrink-0 items-start gap-3 rounded-[14px] border px-3.5 py-2.5 text-left transition-colors duration-150 ease-ccc disabled:opacity-60',
                on ? 'border-primary/70 bg-white/10' : 'border-transparent bg-secondary hover:bg-white/10')}>
              {q.multiSelect
                ? <span aria-hidden className={cn('mt-0.5 grid size-5 shrink-0 place-items-center rounded-[6px] border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-white/30')}>{on ? '✓' : null}</span>
                : <span aria-hidden className="mt-px w-4 shrink-0 text-[15px] font-[560] text-muted-foreground tabular-nums">{i + 1}</span>}
              <span className="flex min-w-0 flex-col">
                <span className="text-[15px] font-[560] text-foreground">{o.label}</span>
                {o.description ? <span className="text-[13px] text-muted-foreground">{o.description}</span> : null}
              </span>
            </button>
          );
        })}
      </div>

      <DecisionState id={a.id} />

      {d?.state === 'sending' ? null : (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (own || count) finish(picked, other); }}>
          <input value={other[step] ?? ''} disabled={locked} onChange={(e) => setOther({ ...other, [step]: e.target.value })}
            placeholder="Or write your own answer" aria-label={`Your own answer to: ${q.question}`} enterKeyHint={last ? 'send' : 'next'}
            className="h-11 min-w-0 flex-1 rounded-[14px] text-[16px]" />
          {own || (q.multiSelect && count) ? (
            <Button type="submit" disabled={locked} className={btn}>{last ? (q.multiSelect ? `Send ${count + (own ? 1 : 0)}` : 'Send') : 'Next'}</Button>
          ) : null}
        </form>
      )}
      <div className="flex items-center gap-2">
        {step > 0 ? <Button variant="ghost" className={btn} disabled={locked} onClick={() => setStep(step - 1)}>Back</Button> : null}
        <Button variant="ghost" className={cn(btn, 'ml-auto text-muted-foreground')} disabled={locked} onClick={() => { drafts.delete(a.id); void api.decide(a.id, 'deny'); }}>Skip</Button>
      </div>
    </section>
  );
}

/**
 * Stray-tap guard around one decision slot (guard.ts layers 2 and 3). A decision that just arrived, or that just
 * replaced the one answered here, ignores taps for ARRIVE_MS and shows its buttons dimmed meanwhile; after that a tap
 * counts only if the press began on this same decision.
 */
export function Guarded({ id, children }: { id: string; children: React.ReactNode }) {
  const g = useRef<DecisionGuard | null>(null);
  if (!g.current) g.current = new DecisionGuard(id, performance.now());
  g.current.show(id, performance.now());
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    const wait = ARRIVE_MS - (performance.now() - g.current!.arrivedAt);
    const t = setTimeout(() => setArmed(id), Math.max(0, wait));
    return () => clearTimeout(t);
  }, [id]);
  return (
    <div className="contents data-arriving:[&_button]:opacity-60" data-arriving={armed !== id ? '' : undefined}
      onPointerDownCapture={(e) => { if (!g.current!.pointerDown(performance.now())) e.stopPropagation(); }}
      onClickCapture={(e) => { if (!g.current!.click(performance.now(), e.detail)) { e.stopPropagation(); e.preventDefault(); } }}>
      {children}
    </div>
  );
}

/** An approval or a question, whichever this is. Keyed by request: the next one never starts with this one's step, ticks or typed reason. */
export function Decision(props: { a: ApprovalView; agent?: AgentView; of?: string; hotkeys?: boolean; timeoutSec?: number }) {
  return (
    <Guarded id={props.a.id}>
      {props.a.tool === 'AskUserQuestion' ? <QuestionDecision key={props.a.id} a={props.a} of={props.of} /> : <ApprovalDecision key={props.a.id} {...props} />}
    </Guarded>
  );
}

/** Docked above an agent's composer: one at a time, on a panel, scrolling inside itself when long. */
export function DockedDecision(props: { a: ApprovalView; agent?: AgentView; of?: string; hotkeys?: boolean; timeoutSec?: number }) {
  return (
    <div className="decision-dock max-h-[52dvh] overflow-y-auto rounded-[18px] bg-[linear-gradient(180deg,rgba(245,190,79,.13),rgba(245,190,79,.03)_42%,transparent_70%),rgba(30,32,36,.92)] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,.1),0_-10px_40px_-12px_rgba(245,190,79,.22)] ring-1 ring-need/30">
      <Decision {...props} />
    </div>
  );
}
