// A voice note while it is being taken: in its own chat (VoiceBar, in place of the message box), and everywhere else as a
// strip at the top of the app (VoiceStrip), like a phone call you keep while using other apps.
import { useEffect, useRef, useState } from 'react';
import { CAP_WARN_MS, HINT_MS } from '../silence.ts';
import { useClaude } from '../claude.ts';
import { useStore } from '../store.ts';
import type { LiveVoiceState } from '../voice.ts';
import { endNote, useTakingElsewhere } from '../voice-session.ts';
import { Avatar } from './Avatar.tsx';
import { Icon } from './Icon.tsx';

// ---------- voice note: one thumb — tap the mic, talk, then Stop (review) or Send ----------

/**
 * The bar while a note records: Cancel, the time, the level meter, Stop and Send. No words while you talk
 * (they show in the composer once it stops). Near the cap it counts down; at the cap it stops (not sends).
 */
export function VoiceBar({ rec, onCancel, onStop, onSend, busy, state, sent, capMs }: { rec: { level(): number; silenceLeft(): number | null; startedAt: number }; onCancel: () => void; onStop: (why?: string) => void; onSend: () => void; busy: boolean; state?: LiveVoiceState | null; sent?: boolean; capMs: number }) {
  const [lv, setLv] = useState<number[]>(() => new Array(24).fill(0));
  const sentRef = useRef(false);
  sentRef.current = !!sent;
  const [ms, setMs] = useState(0);
  const [quiet, setQuiet] = useState<number | null>(null);
  useEffect(() => {
    let raf = 0, last = 0;
    const tick = (t: number) => {
      if (t - last > 70 && !sentRef.current) {
        last = t;
        setLv((l) => [...l.slice(1), rec.level()]);
        const left = rec.silenceLeft();
        setQuiet(left !== null && left <= HINT_MS ? Math.max(1, Math.ceil(left / 1000)) : null);
        const el = Date.now() - rec.startedAt;
        setMs(el);
        if (el >= capMs) { onStop('cap'); return; }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    // A timer too: animation frames stop in the background, the cap must not.
    const cap = setTimeout(() => { if (!sentRef.current) onStop('cap'); }, Math.max(0, capMs - (Date.now() - rec.startedAt)) + 250);
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); if (e.key === 'Enter') onSend(); };
    window.addEventListener('keydown', k);
    return () => { cancelAnimationFrame(raf); clearTimeout(cap); window.removeEventListener('keydown', k); };
  }, [rec, capMs]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = Math.floor(ms / 1000);
  const capLeft = Math.ceil((capMs - ms) / 1000);
  if (sent || state?.state === 'transcribing') {
    return (
      <div className="voicebar heard" role="status" aria-live="polite">
        <span className="spin" />
        <span className="vb-text">Writing it down…</span>
        <button className="icon-btn" onClick={onCancel} aria-label="Cancel"><Icon name="x" size={18} /></button>
      </div>
    );
  }
  const warn = capMs - ms <= CAP_WARN_MS;
  const label = state?.state === 'preparing' ? 'Getting ready… keep talking'
    : warn ? `${Math.max(0, capLeft)} s left`
    : quiet ? `Quiet… stopping in ${quiet}`
    : null;
  return (
    <div className="voicebar" role="group" aria-label="Recording a voice note">
      <button className="icon-btn" onClick={onCancel} aria-label="Cancel voice note"><Icon name="x" size={20} /></button>
      <span className="rec-dot" aria-hidden="true" />
      <span className={`rec-time num${warn ? ' warn' : ''}`}>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>
      <span className="meter-wave" aria-hidden="true">{lv.map((v, i) => <span key={i} style={{ transform: `scaleY(${0.12 + v * 0.88})` }} />)}</span>
      {label ? <span className={`small rec-note show${warn ? ' cap-warn' : ' faint'}`} role="status">{label}</span>
        : busy ? <span className="faint small rec-note">sends when it's idle</span> : null}
      <button className="vb-stop" onClick={() => onStop('stop')} aria-label="Stop: keep the words in the box to review" title="Stop · review before sending"><Icon name="stop" size={20} /></button>
      <button className="send" onClick={onSend} aria-label="Send voice note"><Icon name="send" size={18} /></button>
    </div>
  );
}

/** Warn this long before Claude's sign-in ends by itself. */
const SIGNIN_SOON_MS = 24 * 3600e3;
/** Claude itself is signed out on the machine (or will be within a day): no agent can answer and no note is written down.
 *  Signing in is on Settings → Claude; a sign-in left halfway says so here, so its step is never lost. */
function SigninStrip({ here }: { here: string }) {
  const s = useStore((x) => x.signin), live = useStore((x) => x.conn === 'live' && !x.cached);
  const out = s?.state === 'out', soon = s?.state === 'in' && !!s.until && s.until - Date.now() < SIGNIN_SOON_MS;
  const show = live && (out || soon);
  useClaude(show); // the sign-in may have been begun before this page was opened
  const half = useStore((x) => x.claudeLogin?.phase === 'code');
  if (!show || here === 'settings/claude') return null;
  return (
    <div className="talk talk-signin" role="status">
      <span className="talk-text">
        <b>{half ? 'Sign-in not finished' : out ? 'Claude is signed out' : `Claude signs out ${new Date(s!.until!).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`}</b>
        <span>{half ? 'Waiting for your code.' : out ? 'Agents and voice notes are waiting.' : 'Sign in again before then.'}</span>
      </span>
      <a className="talk-stop" href="#/settings/claude">{half ? 'Enter code' : 'Sign in'}</a>
    </div>
  );
}

/** You are talking to one agent and looking at something else: who, for how long, and Stop or Send. A tap goes back. */
/** `here`: the page on screen, such as "settings/claude". */
export function VoiceStrip({ here }: { here: string }) {
  const t = useTakingElsewhere();
  // The whole list, looked up here: useStore keeps its answer until the store changes, and `t` is not in the store.
  const agents = useStore((s) => s.agents);
  const agent = t ? agents.find((a) => a.id === t.agentId) : undefined;
  const [, tick] = useState(0);
  const level = useRef<HTMLSpanElement>(null);
  const rec = t?.phase === 'talking' ? t.rec : null;
  useEffect(() => {
    if (!rec) return;
    const second = setInterval(() => tick((x) => x + 1), 500);
    const meter = setInterval(() => { level.current?.style.setProperty('--lv', String(rec.level())); }, 90);
    return () => { clearInterval(second); clearInterval(meter); };
  }, [rec]);
  if (!t || !agent) return <SigninStrip here={here} />;
  const ms = rec ? Date.now() - rec.startedAt : 0, s = Math.floor(ms / 1000), left = Math.ceil((t.capMs - ms) / 1000);
  const warn = !!rec && t.capMs - ms <= CAP_WARN_MS;
  const line = t.phase === 'writing' ? 'Writing it down…' : !rec ? 'Opening the microphone…' : t.state?.state === 'preparing' ? 'Getting ready… keep talking'
    : warn ? `${Math.max(0, left)} s left` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return (
    <div className="talk" role="region" aria-label={`Talking to ${agent.name}`}>
      <a className="talk-who" href={`#/agent/${agent.id}`} title={`Back to ${agent.name}`}>
        {t.phase === 'writing' ? <span className="spin" /> : <span className="talk-lv" ref={level} aria-hidden="true"><Icon name="mic" size={17} /></span>}
        <Avatar agent={{ id: agent.id, status: 'idle', unread: false }} size={24} />
        <span className="talk-text"><b className="trunc">Talking to {agent.name}</b><span className={`num trunc${warn ? ' cap-warn' : ''}`}>{line}</span></span>
      </a>
      {rec ? <>
        <button type="button" className="talk-stop" onClick={() => endNote('stop')} title="Stop: the words wait in its message box"><Icon name="stop" size={18} />Stop</button>
        <button type="button" className="send" onClick={() => endNote('send')} aria-label={`Send to ${agent.name}`} title={`Send to ${agent.name}`}><Icon name="send" size={18} /></button>
      </> : null}
    </div>
  );
}
