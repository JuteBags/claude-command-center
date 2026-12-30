// Settings → Claude (owner, 30 Dec 2026): one place for the machine's Claude, tied to no chat. Who is signed in, signing
// in and out, and how Claude answers. Signing in happens on Claude's own page in the browser: CCC never asks for a
// password, only for the one-time code that page shows. The box runs the sign-in, so leaving this page loses nothing.
import { useEffect, useState } from 'react';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { ExternalLink } from 'lucide-react';
import { api } from '../api.ts';
import { useClaude } from '../claude.ts';
import { toast, useStore } from '../store.ts';
import type { ClaudeInfo, ClaudeLogin, ClaudeSettings, Signin } from '../types.ts';
import { signinHost } from '@/ui/usage-math';
import { Segmented } from '@/ui/segmented';
import { ListSkeleton } from '@/ui/skeleton';
import { SwitchRow } from '@/ui/switch-row';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const dayOf = (t: number) => (t - Date.now() < 36 * 3600e3 ? new Date(t).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' }) : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }));

/** Claude in one line for the Settings list. */
export function useClaudeLine(): React.ReactNode {
  const s = useStore((x) => x.signin), half = useStore((x) => x.claudeLogin?.phase === 'code');
  if (half) return <span className="cl-need">Sign-in not finished</span>;
  if (s?.state === 'out') return <span className="cl-need">Signed out. Sign in again</span>;
  return s?.state === 'in' ? (s.until ? `Signed in until ${dayOf(s.until)}` : 'Signed in') : 'Account and defaults';
}

export function ClaudeSection() {
  const { info, failed, load, set } = useClaude();
  const signin = useStore((s) => s.signin), login = useStore((s) => s.claudeLogin);
  return (
    <section aria-labelledby="h-claude">
      <h2 id="h-claude" className="sec-h">Claude</h2>
      <div className="cl">
        {info ? <>
          <Account info={info} signin={signin ?? info.signin} login={login ?? info.login} />
          <Defaults s={info.settings} styles={info.outputStyles} set={set} />
          {info.version ? <p className="faint small foot">Claude Code {info.version}</p> : null}
        </> : failed ? (
          <div className="card"><p>{failed === 'old' ? 'This machine’s CCC doesn’t have this page yet. Update it, then come back.' : 'Couldn’t read Claude’s settings from the machine.'}</p>
            {failed === 'old' ? <a className="btn" href="#/settings/updates">Updates</a> : <button className="btn" onClick={() => void load()}>Try again</button>}</div>
        ) : <ListSkeleton rows={5} label="Reading Claude’s settings" />}
      </div>
    </section>
  );
}

// ---------- account ----------

function Account({ info, signin, login }: { info: ClaudeInfo; signin: Signin; login: ClaudeLogin }) {
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const run = async (f: () => Promise<unknown>) => { setBusy(true); try { await f(); return true; } catch { return false; } finally { setBusy(false); } }; // errors are toasted
  const start = (m: 'claudeai' | 'console') => void run(() => api.claudeLogin(m));
  const going = login.phase === 'starting' || login.phase === 'code' || login.phase === 'checking' || login.phase === 'failed';
  const isIn = signin.state === 'in', a = info.account;
  return (
    <>
      {going ? <SignIn login={login} busy={busy} start={start} run={run} />
        : isIn || (signin.state === 'unknown' && a) ? (
          <div className="card cl-acc">
            <div className="cl-who">
              <span className="cl-tick" aria-hidden="true"><Icon name="check" size={20} /></span>
              <span className="grow">
                <b>{a?.plan ? `Claude ${cap(a.plan)}` : 'Signed in'}</b>
                {a?.email ? <span className="trunc">{a.email}</span> : null}
                {a?.org && a.org !== a.email ? <span className="trunc">{a.org}</span> : null}
                {signin.until ? <span>Signed in until {dayOf(signin.until)}</span> : null}
              </span>
            </div>
            <div className="cl-acts">
              <button className="btn" disabled={busy} onClick={() => start(login.method ?? 'claudeai')}>Sign in again</button>
              <button className="btn ghost" disabled={busy} onClick={() => setLeaving(true)}>Sign out</button>
            </div>
          </div>
        ) : (
          <div className={`card cl-acc${signin.state === 'out' ? ' cl-out' : ''}`}>
            <p className="cl-lead"><b>{signin.state === 'out' ? 'Claude is signed out' : 'Can’t tell if Claude is signed in'}</b><span>{signin.state === 'out' ? 'Agents and voice notes are waiting.' : 'You can sign in here to be sure.'}</span></p>
            <button className="btn primary big" disabled={busy} onClick={() => start('claudeai')}>{busy ? <span className="spin" /> : null}Sign in with your subscription</button>
            <p className="faint small">Opens Claude’s own page in your browser. CCC never sees your password.</p>
            <button className="link-btn cl-alt" disabled={busy} onClick={() => start('console')}>Use an Anthropic Console account (pay as you go)</button>
          </div>
        )}
      {leaving ? <SignOut onClose={() => setLeaving(false)} run={run} busy={busy} /> : null}
    </>
  );
}

/** The sign-in, step by step, wherever it stands on the box: also after the phone dropped this page. */
function SignIn({ login, busy, start, run }: { login: ClaudeLogin; busy: boolean; start: (m: 'claudeai' | 'console') => void; run: (f: () => Promise<unknown>) => Promise<boolean> }) {
  const [code, setCode] = useState('');
  const host = signinHost(login.url);
  // A new link means a new code: the old one is spent.
  useEffect(() => { setCode(''); }, [login.startedAt]);
  const cancel = <button className="btn ghost" onClick={() => void run(api.claudeCancel)}>Cancel</button>;
  if (login.phase === 'failed') {
    return (
      <div className="card cl-acc cl-out">
        <p className="cl-lead" role="alert"><b>That didn’t work</b><span>{login.error ?? 'Claude ended the sign-in without a reason.'}</span></p>
        <button className="btn primary big" disabled={busy} onClick={() => start(login.method ?? 'claudeai')}>Get a new link</button>
        <div className="cl-acts">{cancel}</div>
      </div>
    );
  }
  if (login.phase !== 'code') {
    return (
      <div className="card cl-acc" role="status">
        <p className="cl-wait"><span className="spin" />{login.phase === 'starting' ? 'Getting your sign-in link…' : 'Checking your code…'}</p>
        <div className="cl-acts">{cancel}</div>
      </div>
    );
  }
  const send = () => { const c = code.trim(); if (c && !busy) void run(() => api.claudeCode(c)); };
  const paste = async () => {
    try { const t = (await navigator.clipboard.readText()).trim(); if (t) setCode(t); else toast('Nothing copied yet. Copy the code on Claude’s page first.'); }
    catch { document.getElementById('cl-code')?.focus(); toast('Press and hold in the box, then tap Paste.'); }
  };
  return (
    <div className="card cl-acc cl-out">
      <div className="cl-step">
        <b>1. Sign in on Claude’s page</b>
        {host ? <>
          <a className={`btn big${code ? '' : ' primary'}`} href={login.url!} target="_blank" rel="noreferrer noopener"><ExternalLink size={18} aria-hidden="true" />Open Claude’s page</a>
          <p className="faint small">Opens {host} in your browser. It ends with a code: copy it and come back. This page waits for you.</p>
        </> : <p className="small">The link from Claude doesn’t look right, so CCC won’t open it. Cancel and try again.</p>}
      </div>
      <form className="cl-step" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label htmlFor="cl-code"><b>2. Paste the code here</b></label>
        <span className="cl-code">
          <input id="cl-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="One-time code" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="go" maxLength={2000} />
          {code ? <button type="button" className="btn" onClick={() => setCode('')}>Clear</button> : <button type="button" className="btn" onClick={() => void paste()}>Paste</button>}
        </span>
        {login.error ? <p className="cl-need small" role="alert">{login.error}</p> : null}
        <button className={`btn big${code ? ' primary' : ''}`} disabled={!code.trim() || busy}>Sign in</button>
      </form>
      <div className="cl-acts">
        {cancel}
        {host ? <button className="btn ghost" onClick={() => void navigator.clipboard.writeText(login.url!).then(() => toast('Link copied'), () => toast('Couldn’t copy the link', 'warn'))}>Copy the link</button> : null}
      </div>
    </div>
  );
}

function SignOut({ onClose, run, busy }: { onClose: () => void; run: (f: () => Promise<unknown>) => Promise<boolean>; busy: boolean }) {
  const working = useStore((s) => s.agents.filter((a) => a.status === 'working').length);
  return (
    <Sheet title="Sign out of Claude?" onClose={onClose}>
      <div className="cl-sheet">
        <p>Every agent on this machine stops{working ? `, including the ${working === 1 ? 'one' : working} working now` : ''}. Voice notes stop too. Nothing is deleted, and it all works again once you sign in.</p>
        <button className="btn danger-btn big" disabled={busy} onClick={() => void run(api.claudeLogout).then((ok) => { if (ok) { onClose(); toast('Signed out of Claude'); } })}>{busy ? <span className="spin" /> : null}Sign out and stop all agents</button>
        <button className="btn big" onClick={onClose}>Stay signed in</button>
      </div>
    </Sheet>
  );
}

// ---------- how Claude answers ----------

const STYLE: Record<string, string> = {
  default: 'Gets on with the work and keeps it short',
  Proactive: 'Makes sensible guesses instead of stopping to ask',
  Explanatory: 'Explains its choices as it works',
  Learning: 'Leaves small pieces for you to write, and teaches',
};
const EFFORT = [['default', 'Default'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra']] as const;
const KEEP = [30, 90, 365];
const keepWord = (d: number) => (d === 365 ? '1 year' : `${d} days`);

function Defaults({ s, styles, set }: { s: ClaudeSettings; styles: string[]; set: ReturnType<typeof useClaude>['set'] }) {
  const [shorter, setShorter] = useState<number | null>(null);
  const style = s.outputStyle ?? 'default';
  const all = [...new Set(['default', ...styles, style])];
  const known = ['default', 'opus', 'sonnet', 'haiku'], model = s.model ?? 'default';
  const models = [['default', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ...(known.includes(model) ? [] : [[model, 'Other']])] as [string, string][];
  const effort = s.effortLevel ?? 'default';
  const efforts = (EFFORT.some(([v]) => v === effort) ? EFFORT : [...EFFORT, [effort, cap(effort)]]) as readonly (readonly [string, string])[];
  const keep = s.cleanupPeriodDays ?? 30;
  const keeps = [...new Set([...KEEP, keep])].sort((a, b) => a - b);
  // Not how long chats are kept: going back to 30 days can delete chats, so that is only ever changed above, where it asks.
  const changed = (Object.keys(s) as (keyof ClaudeSettings)[]).filter((k) => s[k] !== null && k !== 'cleanupPeriodDays');
  return (
    <>
      <p className="cl-when">Your choices below apply to every agent, from the next time it starts or wakes.</p>
      <section aria-labelledby="h-model">
        <h3 id="h-model" className="sec-h">Model and effort</h3>
        <div className="card">
          <p className="cl-model"><span>Model</span><b>{known.includes(model) ? (model === 'default' ? 'Claude picks' : cap(model)) : model}</b></p>
          <Segmented label="Model" value={model} onChange={(v) => void set('model', v === 'default' ? null : v)} options={models} />
          <p className="faint small">For sessions without a model of their own. An agent given one in CCC keeps it.</p>
          <p>Effort</p>
          <Segmented label="Effort" value={effort} onChange={(v) => void set('effortLevel', v === 'default' ? null : v)} options={efforts} itemClassName="px-0.5 max-[380px]:text-[13px]" />
          <p className="faint small">More effort thinks longer, and uses your plan faster.</p>
        </div>
        <div className="card switches-card cl-sw">
          <SwitchRow on={s.alwaysThinkingEnabled ?? true} onChange={(v) => void set('alwaysThinkingEnabled', v)} label="Think before answering" />
          <SwitchRow on={s.showThinkingSummaries ?? false} onChange={(v) => void set('showThinkingSummaries', v)} label="Show a summary of its thinking" />
        </div>
      </section>
      <section aria-labelledby="h-style">
        <h3 id="h-style" className="sec-h">Response style</h3>
        <RadioGroup className="wk-list" aria-labelledby="h-style" value={style} onValueChange={(v) => void set('outputStyle', v === 'default' ? null : String(v))}>
          {all.map((x) => (
            <Radio.Root key={x} value={x} className="wk-row cl-radio" aria-label={x === 'default' ? 'Default' : x}>
              <span className="cl-dot" aria-hidden="true"><Radio.Indicator className="cl-dot-on" /></span>
              <span className="wk-name"><span className="trunc">{x === 'default' ? 'Default' : x}</span><span className="wk-sub">{STYLE[x] ?? 'Your own style'}</span></span>
            </Radio.Root>
          ))}
        </RadioGroup>
      </section>
      <Language key={s.language ?? ''} value={s.language} save={(v) => set('language', v)} />
      <section aria-labelledby="h-chats">
        <h3 id="h-chats" className="sec-h">Chats</h3>
        <div className="card switches-card cl-sw">
          <SwitchRow on={s.autoCompactEnabled ?? true} onChange={(v) => void set('autoCompactEnabled', v)} label="Shorten long chats by itself" hint="Claude sums up the older part when a chat is nearly full" />
        </div>
        <div className="card">
          <p>Keep old chats</p>
          <Segmented label="Keep old chats" value={keep} onChange={(v) => { if (v < keep) setShorter(v); else void set('cleanupPeriodDays', v === 30 ? null : v); }} options={keeps.map((d) => [d, keepWord(d)] as const)} />
          <p className="faint small">Claude deletes chats nobody has used for longer than this.</p>
        </div>
      </section>
      <div className="cl-foot">
        {changed.length ? <button className="link-btn" onClick={async () => { for (const k of changed) if (!(await set(k, null))) return; toast('Back to Claude’s defaults'); }}>Back to Claude’s defaults</button> : null}
        <a className="link-btn" href="#/settings/rules">Permission rules</a>
      </div>
      {shorter !== null ? (
        <Sheet title={`Keep chats for ${keepWord(shorter)}?`} onClose={() => setShorter(null)}>
          <div className="cl-sheet">
            <p>Chats nobody has used for {keepWord(shorter)} are deleted from this machine when an agent next starts. They can’t be brought back.</p>
            <button className="btn danger-btn big" onClick={() => { void set('cleanupPeriodDays', shorter === 30 ? null : shorter); setShorter(null); }}>Keep {keepWord(shorter)}, delete older</button>
            <button className="btn big" onClick={() => setShorter(null)}>Keep {keepWord(keep)}</button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}

function Language({ value, save }: { value: string | null; save: (v: string | null) => Promise<boolean> }) {
  const [t, setT] = useState(value ?? '');
  const same = t.trim() === (value ?? '');
  return (
    <section aria-labelledby="h-lang">
      <h3 id="h-lang" className="sec-h">Language</h3>
      <form className="card" onSubmit={(e) => { e.preventDefault(); if (!same) void save(t.trim() || null).then((ok) => { if (ok) toast('Language saved'); }); }}>
        <label htmlFor="cl-lang">Answer in</label>
        <span className="cl-code">
          <input id="cl-lang" value={t} onChange={(e) => setT(e.target.value)} placeholder="Same as you write" maxLength={40} autoComplete="off" spellCheck={false} enterKeyHint="done" />
          <button className="btn" disabled={same}>Save</button>
        </span>
        <p className="faint small">For example English or Hindi. Voice notes are written down in this language too.</p>
      </form>
    </section>
  );
}
