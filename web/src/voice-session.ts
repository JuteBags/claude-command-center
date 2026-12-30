// The voice note being taken, kept by the app and not by a chat's message box (owner, 29 Dec 2026): you can talk to one
// agent while you look at other agents, the Inbox, Monitor or Settings. One note at a time. The box writes the words
// down and never sends them: they go into that agent's draft where the cursor was, whether its chat is open or not.
import { useSyncExternalStore } from 'react';
import { attached, loadDraft, saveDraft, take, type Att } from './attachments.ts';
import { api, attachmentText } from './api.ts';
import { reportEvent } from './report.ts';
import { UPLOAD_CAP_MIN } from './silence.ts';
import { getState, toast } from './store.ts';
import { insertAt } from './sync.ts';
import { getVoiceCap, getVoiceSilence } from './util.ts';
import { VoiceRefused, retryLiveVoice, startLiveVoice, startRecording, type LiveVoice, type LiveVoiceState, type Recorder } from './voice.ts';

export interface Taking {
  agentId: string;
  /** starting: the microphone is opening. talking. writing: stopped, the words are being written down. */
  phase: 'starting' | 'talking' | 'writing';
  rec: LiveVoice | Recorder | null;
  live: boolean;
  state: LiveVoiceState | null;
  capMs: number;
}
/** Said under a chat's message box after a note ended by itself, with Resume or Retry. */
export interface VoiceNote { why: string; retry: null | 'ready' | 'busy' }
/** The words landed in an open chat's draft: show them, and send if Send ended the note. */
export interface VoiceWords { agentId: string; text: string; cursor: number; send: boolean }

let taking: (Taking & { at: number | null; then: 'stop' | 'send' }) | null = null;
/** This note, told apart from a later one for the same agent. */
let current: symbol | null = null;
let notes: Record<string, VoiceNote> = {};
const retryAt = new Map<string, number | null>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useTaking = () => useSyncExternalStore(sub, () => taking as Taking | null);
export const useVoiceNote = (agentId: string) => useSyncExternalStore(sub, () => notes[agentId] ?? null);
/** A note is being taken (or written down again) for this agent: its message box must not mirror Claude's meanwhile. */
export const isTaking = (agentId: string) => taking?.agentId === agentId || notes[agentId]?.retry === 'busy';
const set = (p: Partial<NonNullable<typeof taking>>) => { if (taking) { taking = { ...taking, ...p }; emit(); } };
export function setVoiceNote(agentId: string, n: VoiceNote | null) {
  if (n) notes = { ...notes, [agentId]: n }; else { const { [agentId]: _, ...rest } = notes; notes = rest; }
  emit();
}

// ---- which chats show their message box now ----
const hosts = new Map<string, number>();
/** A chat's message box is on screen: it shows the note itself. Returns the undo. */
export function hostVoice(agentId: string) {
  hosts.set(agentId, (hosts.get(agentId) ?? 0) + 1); emit();
  return () => { const n = (hosts.get(agentId) ?? 1) - 1; if (n) hosts.set(agentId, n); else hosts.delete(agentId); emit(); };
}
const shown = (agentId: string) => hosts.has(agentId);
/** The note, when its own chat isn't showing it: the strip at the top of the app shows it instead. */
export const useTakingElsewhere = () => useSyncExternalStore(sub, () => (taking && !shown(taking.agentId) ? taking as Taking : null));

const nameOf = (id: string) => getState().agents.find((a) => a.id === id)?.name ?? 'the agent';
const buzz = (p: number | number[]) => { navigator.vibrate?.(p); };
/** Stop reasons that come from the box, not from this page. */
const SERVER_STOPS = new Set(['claude', 'dialog', 'cap']);
const STOP_WHY: Record<string, (min: number, name: string) => string> = {
  cap: (m) => `Stopped at the ${m}-minute limit · not sent`,
  silence: () => `Stopped after ${getVoiceSilence()} s of silence · not sent`,
  stalled: () => 'Stopped: the microphone went quiet (screen locked?) · not sent',
  claude: () => 'Claude stopped the dictation · not sent',
  dialog: (_m, n) => `Stopped: ${n} asked something. Your words come back here once it's answered · not sent`,
};
/** The note ended by itself: say why in its chat, and as a toast when you are somewhere else. */
function stopped(agentId: string, why: string, capMs: number) {
  if (!STOP_WHY[why]) return;
  const text = STOP_WHY[why](Math.round(capMs / 60_000), nameOf(agentId));
  setVoiceNote(agentId, { why: text, retry: null });
  if (!shown(agentId)) toast(`${nameOf(agentId)}: ${text}`, 'warn', agentId);
  reportEvent('voice', `${nameOf(agentId)}: note stopped by ${why}`);
}

/** Start talking to an agent. `at`: where in its draft the words go. */
export async function startNote(agentId: string, at: number) {
  if (taking) { toast(`Still taking your words for ${nameOf(taking.agentId)}. Stop that note first.`, 'warn', taking.agentId); return; }
  buzz(15);
  setVoiceNote(agentId, null);
  const capMin = getVoiceCap();
  taking = { agentId, phase: 'starting', rec: null, live: true, state: { state: 'preparing' }, capMs: capMin * 60_000, at, then: 'stop' };
  emit();
  const mine = current = Symbol();
  const isMine = () => current === mine && !!taking;
  const opts = {
    silenceMs: getVoiceSilence() * 1000,
    // Looking around is not being done: silence only counts while its own chat is on screen.
    holdSilence: () => !shown(agentId),
    onSilence: () => { if (isMine()) { buzz([10, 60, 10]); endNote('stop', 'silence'); } },
    onStall: () => { if (isMine()) endNote('stop', 'stalled'); },
  };
  try {
    const live = await startLiveVoice(agentId, (s) => { if (isMine()) onLive(s); }, opts);
    if (!isMine()) { live.cancel(); return; }
    set({ rec: live, phase: 'talking' }); watchCap();
    return;
  } catch (e) {
    if (!isMine()) return;
    if (e instanceof VoiceRefused) { drop(); toast(e.message, 'warn'); return; }
    /* no live connection: record, then upload */
  }
  try {
    const rec = await startRecording(opts);
    if (!isMine()) { rec.cancel(); return; }
    set({ rec, live: false, state: null, phase: 'talking', capMs: Math.min(capMin, UPLOAD_CAP_MIN) * 60_000 }); watchCap();
  } catch (e: any) {
    if (!isMine()) return;
    drop();
    toast(e?.name === 'NotAllowedError' ? 'Microphone blocked. Allow it in the browser to send voice notes.' : 'Could not start the microphone', 'warn');
  }
}
let capTimer: ReturnType<typeof setInterval> | undefined;
/** The limit holds on every page, and in the background. */
function watchCap() {
  clearInterval(capTimer);
  capTimer = setInterval(() => {
    // Its agent was removed: no chat and no strip could show Stop, so the microphone must not stay on.
    // (An empty list while reconnecting is not a removal.)
    const st = getState();
    if (taking && st.conn === 'live' && !st.agents.some((a) => a.id === taking!.agentId)) {
      cancelNote();
      toast('Voice note ended: its agent was removed', 'warn');
      return;
    }
    if (taking?.phase === 'talking' && taking.rec && Date.now() - taking.rec.startedAt >= taking.capMs) endNote('stop', 'cap');
  }, 500);
}
function drop() { clearInterval(capTimer); taking = null; current = null; emit(); }

function onLive(s: LiveVoiceState) {
  const t = taking!;
  if (s.state === 'done') {
    drop(); finish(t, s);
    if (s.stopped && SERVER_STOPS.has(s.stopped) && !s.pending) stopped(t.agentId, s.stopped, t.capMs);
  } else if (s.state === 'error') {
    drop();
    toast(s.error || 'Voice note failed', 'error');
    reportEvent('voice', `${nameOf(t.agentId)}: note failed: ${s.error || 'unknown'}`);
  } else set({ state: s });
}

/** End the note. `then`: leave the words in the message box (stop) or send it all (send). `why`: for the log. */
export function endNote(then: 'stop' | 'send', why: string = then) {
  const t = taking;
  if (!t?.rec || t.phase !== 'talking') return;
  set({ then, phase: 'writing' });
  if (STOP_WHY[why]) stopped(t.agentId, why, t.capMs);
  buzz(10);
  if (t.live) {
    const live = t.rec as LiveVoice;
    live.stop(why);
    if (live.unsentSec() >= 1) reportEvent('voice', `${nameOf(t.agentId)}: ${live.unsentSec().toFixed(1)} s of audio still to send at ${why} (slow connection)`);
    return;
  }
  const mine = current;
  void (async () => {
    let res: { heard: string } | null = null;
    try { res = await api.voice(t.agentId, await (t.rec as Recorder).stop(), why); } catch { /* errors are toasted by the data layer */ }
    if (current !== mine) return; // cancelled meanwhile
    const now = taking!; drop(); finish(now, res);
  })();
}

/** Throw the note away. */
export function cancelNote() { const t = taking; if (!t) return; drop(); t.rec?.cancel(); }

/** The words are here: put them in the agent's draft, open or not, and send it if that was the wish. */
function finish(t: { agentId: string; at: number | null; then: 'stop' | 'send' }, res?: { heard?: string; pending?: boolean; stopped?: string } | null) {
  const { agentId } = t, heard = res?.heard?.trim() ?? '', name = nameOf(agentId);
  if (!heard && res?.pending) {
    // Never "nothing": the words aren't there yet. Nothing was sent; the audio waits on the box for a retry.
    retryAt.set(agentId, t.at);
    const why = res.stopped === 'nostart' ? "Claude's dictation didn't start · what you said is kept · not sent"
      : res.stopped === 'dropped' ? 'Connection lost · what you said is kept · not sent' : "Claude hasn't written this note down yet · not sent, not lost";
    setVoiceNote(agentId, { why, retry: 'ready' });
    if (!shown(agentId)) toast(`${name}: ${why}`, 'warn', agentId);
    reportEvent('voice', `${name}: note not written down in time; kept for a retry`);
    return;
  }
  if (!heard) { if (res) toast("Didn't catch that"); return; }
  const draft = loadDraft(agentId);
  const r = insertAt(draft, t.at ?? draft.length, heard);
  saveDraft(agentId, r.text);
  if (shown(agentId)) { say({ agentId, text: r.text, cursor: r.cursor, send: t.then === 'send' }); return; }
  if (t.then === 'send') void sendAway(agentId, r.text);
  else toast(`Your words are in ${name}’s message box`, 'info', agentId);
}
const say = (d: VoiceWords) => window.dispatchEvent(new CustomEvent('ccc:voice-words', { detail: d }));

// ---- sending a draft ----
/** A failed send's key, kept with its text: sending exactly that again is the same message (it may have arrived). */
const failed = new Map<string, { key: string; text: string }>();
/** Send one message; a retry of the same text can't arrive twice. Throws when it didn't go. */
export async function sendOnce(agentId: string, text: string) {
  const f = failed.get(agentId);
  const key = f?.text === text ? f.key : `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  failed.delete(agentId);
  try { await api.send(agentId, text, true, key); } catch (e) { failed.set(agentId, { key, text }); throw e; }
}
/** The message as Claude gets it: the words, then a line per file. */
export const messageWith = (body: string, ready: Att[]) =>
  [body || (ready.every((f) => f.up!.kind === 'image') ? 'Look at this image.' : 'Have a look at the attached file.'), ...ready.map((f) => attachmentText(f.up!, f.name))].join('\n');

/** Send ended a note while its chat was not open. A file still on its way holds it: the words wait in the message box. */
async function sendAway(agentId: string, body: string) {
  const name = nameOf(agentId);
  if (attached(agentId).some((f) => f.status !== 'done')) { toast(`Not sent: a file for ${name} isn’t ready. Your words are in its message box.`, 'warn', agentId); return; }
  const text = messageWith(body.trim(), take(agentId));
  saveDraft(agentId, '');
  if (shown(agentId)) say({ agentId, text: '', cursor: 0, send: false });
  try { await sendOnce(agentId, text); toast(`Sent to ${name}`, 'info', agentId); }
  catch {
    saveDraft(agentId, text);
    if (shown(agentId)) say({ agentId, text, cursor: text.length, send: false });
    toast(`Not sent. Your words are in ${name}’s message box.`, 'warn', agentId);
  }
}

/** Write down again the note Claude hadn't got to: the box kept its audio. */
export async function retryNote(agentId: string) {
  if (notes[agentId]?.retry !== 'ready') return;
  setVoiceNote(agentId, { why: 'Writing your note down again…', retry: 'busy' });
  // A refusal that ends it (no longer kept, or the words came in meanwhile) drops the Retry; anything else keeps it.
  const fail = (msg: string, final: boolean) => {
    setVoiceNote(agentId, final ? null : { why: "Claude hasn't written this note down yet · not sent, not lost", retry: 'ready' });
    toast(msg, 'warn');
  };
  try {
    await retryLiveVoice(agentId, (s) => {
      if (s.state === 'done') { setVoiceNote(agentId, null); finish({ agentId, at: retryAt.get(agentId) ?? null, then: 'stop' }, s); }
      if (s.state === 'error') fail(s.error || 'Could not write the note down', /no longer kept|written that note down since/.test(s.error || ''));
    });
  } catch { fail('No connection to the box; try again', false); }
}
