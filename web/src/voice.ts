// Voice notes: record in the browser, convert to 16 kHz mono 16-bit WAV here (no ffmpeg on the box),
// and upload. The daemon plays it into the agent's virtual mic and Claude's own /voice transcribes it.
// The mic needs a secure context: localhost works; the phone needs HTTPS (or a tunnel to localhost).

export const VOICE_RATE = 16000;

export const voiceSupported = () =>
  typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

import { SilenceWatch, rmsOfBytes, rmsOfFloats } from './silence.ts';

/** Options shared by both ways of recording. */
export interface VoiceOpts {
  /** Stop after this much silence once the owner has spoken; 0 or missing: never. */
  silenceMs?: number;
  /** Called once when that silence is reached: stop the note (its words are kept, unsent). */
  onSilence?: () => void;
  /** While this says so, silence doesn't count (the owner is looking at another page); after it, it counts afresh. */
  holdSilence?: () => boolean;
  /** Called once if the microphone stops delivering sound (the phone locked or suspended the page). */
  onStall?: () => void;
}

/**
 * Keep the screen on while recording: a phone that dims mid-sentence can suspend the page and the mic.
 * The browser drops the lock whenever the page is hidden, so take it again when it is visible.
 * Returns the release function; a no-op where Wake Lock is missing (needs HTTPS) or refused.
 */
export function keepAwake(): () => void {
  const wl = typeof navigator !== 'undefined' ? navigator.wakeLock : undefined;
  if (!wl?.request) return () => {};
  let on = true;
  let lock: WakeLockSentinel | null = null;
  let asking = false;
  const take = async () => {
    if (!on || asking || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    asking = true;
    try {
      const l = await wl.request('screen');
      if (on) lock = l; else void l.release().catch(() => {});
    } catch { /* not allowed (battery saver, iframe policy…): record anyway */ } finally { asking = false; }
  };
  const onVis = () => { if (document.visibilityState === 'visible') void take(); };
  document.addEventListener('visibilitychange', onVis);
  void take();
  return () => {
    if (!on) return;
    on = false;
    document.removeEventListener('visibilitychange', onVis);
    if (lock) { void lock.release().catch(() => {}); lock = null; }
  };
}

/** Watch an analyser for sustained silence after speech; calls onSilence once. */
function watchSilence(an: AnalyserNode, opts: VoiceOpts) {
  const limit = opts.silenceMs ?? 0;
  let w = new SilenceWatch(limit), held = false;
  const buf = new Float32Array(an.fftSize); // floats: bytes are too coarse for a quiet room's floor
  let fired = false;
  // A timer, not animation frames: it keeps counting if the page is in the background.
  const timer = limit > 0 ? setInterval(() => {
    if (opts.holdSilence?.()) { held = true; return; }
    if (held) { held = false; w = new SilenceWatch(limit); }
    an.getFloatTimeDomainData(buf);
    const left = w.feed(rmsOfFloats(buf), performance.now());
    if (left === 0 && !fired) { fired = true; clearInterval(timer); opts.onSilence?.(); }
  }, 100) : undefined;
  return {
    hint: () => (fired || held ? null : w.hint(performance.now())),
    stop: () => { if (timer) clearInterval(timer); },
  };
}

export interface Recorder {
  /** Stop and return the recording as WAV. */
  stop(): Promise<Blob>;
  /** Stop and throw the recording away. */
  cancel(): void;
  /** 0..1 input level, for a meter. */
  level(): number;
  /** ms until the silence auto-stop, once it is close and it has really been quiet (for the hint); else null. */
  silenceLeft(): number | null;
  startedAt: number;
}

export async function startRecording(opts: VoiceOpts = {}): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  let ctx: AudioContext | null = null;
  try {
    const mr = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    // A small analyser for the level meter; a bigger window for the silence watch.
    ctx = new AudioContext();
    const actx = ctx;
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const quiet = ctx.createAnalyser();
    quiet.fftSize = 2048;
    src.connect(quiet);
    const buf = new Uint8Array(an.fftSize);
    const silence = watchSilence(quiet, opts);
    const awake = keepAwake();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      silence.stop(); awake();
      stream.getTracks().forEach((t) => t.stop()); void actx.close().catch(() => {});
    };
    const stopped = new Promise<void>((r) => { mr.onstop = () => r(); });
    mr.onerror = () => release();
    mr.start(250);
    return {
      startedAt: Date.now(),
      silenceLeft: () => (released ? null : silence.hint()),
      level() {
        an.getByteTimeDomainData(buf);
        return Math.min(1, rmsOfBytes(buf) * 3);
      },
      async stop() {
        if (mr.state !== 'inactive') mr.stop();
        try { await stopped; } finally { release(); }
        return toWav(new Blob(chunks, { type: mr.mimeType }));
      },
      cancel() { if (mr.state !== 'inactive') mr.stop(); release(); },
    };
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    void ctx?.close().catch(() => {});
    throw e;
  }
}

/** Any audio the browser can decode (webm/opus, mp4/aac, wav…) → 16 kHz mono 16-bit WAV. */
export async function toWav(audio: Blob): Promise<Blob> {
  const raw = await audio.arrayBuffer();
  const dec = new AudioContext();
  let decoded: AudioBuffer;
  try { decoded = await dec.decodeAudioData(raw); } finally { void dec.close().catch(() => {}); }
  const frames = Math.max(1, Math.ceil(decoded.duration * VOICE_RATE));
  const off = new OfflineAudioContext(1, frames, VOICE_RATE);
  const src = off.createBufferSource();
  src.buffer = decoded; // multi-channel input is down-mixed to the single output channel
  src.connect(off.destination);
  src.start();
  const out = (await off.startRendering()).getChannelData(0);
  const pcm = new DataView(new ArrayBuffer(44 + out.length * 2));
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) pcm.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); pcm.setUint32(4, 36 + out.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); pcm.setUint32(16, 16, true); pcm.setUint16(20, 1, true); pcm.setUint16(22, 1, true);
  pcm.setUint32(24, VOICE_RATE, true); pcm.setUint32(28, VOICE_RATE * 2, true); pcm.setUint16(32, 2, true); pcm.setUint16(34, 16, true);
  str(36, 'data'); pcm.setUint32(40, out.length * 2, true);
  for (let i = 0; i < out.length; i++) pcm.setInt16(44 + i * 2, Math.max(-1, Math.min(1, out[i])) * 0x7fff, true);
  return new Blob([pcm.buffer], { type: 'audio/wav' });
}

// ---------- live voice (streamed while you talk) ----------

export type LiveVoiceState =
  | { state: 'preparing' }
  | { state: 'listening' | 'transcribing' }
  /** Nothing is ever sent: `heard` goes in the composer at the cursor. `stopped`: what ended it (stop, send, cap,
   *  silence, stalled, claude = Claude's dictation ended by itself). */
  | { state: 'done'; heard: string; submitted: boolean; held?: boolean; capped?: boolean; stopped?: string; pending?: boolean }
  | { state: 'error'; error: string };

export interface LiveVoice {
  /** Seconds of audio the connection hadn't sent yet when the note was stopped (a slow link). */
  unsentSec(): number;
  /** Stop talking: Claude writes down what it heard (never sends it). `reason` goes to the box log. */
  stop(reason?: string): void;
  /** Throw this note away. */
  cancel(): void;
  /** 0..1 input level, for a meter. */
  level(): number;
  /** ms until the silence auto-stop, once it is close and it has really been quiet (for the hint); else null. */
  silenceLeft(): number | null;
  startedAt: number;
}

/** No audio from the mic for this long while recording: the page was suspended (screen locked, app switched). */
const STALL_MS = 4000;

// Runs on the audio thread: hands each 128-sample block to the page.
const WORKLET = `class Tap extends AudioWorkletProcessor { process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; } } registerProcessor('ccc-tap', Tap);`;

/**
 * Talk to an agent live: audio goes to the server in ~100 ms packets while you speak, straight into Claude's
 * /voice, so the words are ready right after you stop. Each note has its own WebSocket (/ws/voice), apart
 * from the main event socket, so a busy agent's traffic never delays it; busy or idle makes no difference.
 * `onState` gets the server's progress (preparing → listening → transcribing with interim text → done | error).
 * Throws if the voice socket can't open: fall back to startRecording() + api.voice() then.
 */
/** The box said no straight away (agent needs a restart, voice unavailable, a note already going): show it, don't fall back. */
export class VoiceRefused extends Error {}

type EarlySock = { sock: WebSocket; early: MessageEvent[]; closed: () => boolean };

/**
 * Open this note's own voice socket; rejects if it can't connect quickly (then record and upload instead).
 * The server may refuse right on connect (and close): what arrives before startLiveVoice is ready is kept,
 * not lost, so the refusal reaches the page.
 */
function openVoiceSocket(agentId: string, timeoutMs = 4000, retry = false): Promise<EarlySock> {
  return new Promise((resolve, reject) => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const sock = new WebSocket(`${proto}://${location.host}/ws/voice?agent=${encodeURIComponent(agentId)}${retry ? '&retry=1' : ''}`);
    sock.binaryType = 'arraybuffer';
    const early: MessageEvent[] = [];
    let closed = false;
    sock.onmessage = (e) => { early.push(e); };
    sock.onclose = () => { closed = true; };
    const t = setTimeout(() => { sock.close(); reject(new Error('voice channel timed out')); }, timeoutMs);
    sock.onopen = () => { clearTimeout(t); resolve({ sock, early, closed: () => closed }); };
    sock.onerror = () => { clearTimeout(t); reject(new Error('voice channel failed')); };
  });
}

/** A voice.state frame, or null. */
function stateOf(e: MessageEvent): LiveVoiceState | null {
  if (typeof e.data !== 'string') return null;
  try {
    const m = JSON.parse(e.data);
    if (m?.type !== 'voice.state') return null;
    const { type: _t, agentId: _a, ...st } = m;
    return st as LiveVoiceState;
  } catch { return null; }
}

export async function startLiveVoice(agentId: string, onState: (s: LiveVoiceState) => void, opts: VoiceOpts = {}): Promise<LiveVoice> {
  if (!navigator.onLine) throw new Error('offline');
  // The socket and the mic start together; either failing means no live note (the caller falls back).
  const [sockR, streamR] = await Promise.allSettled([
    openVoiceSocket(agentId),
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
  ]);
  if (sockR.status === 'rejected' || streamR.status === 'rejected') {
    if (sockR.status === 'fulfilled') sockR.value.sock.close(); // closing before 'end' cancels the take
    if (streamR.status === 'fulfilled') streamR.value.getTracks().forEach((t) => t.stop());
    throw streamR.status === 'rejected' ? streamR.reason : (sockR as PromiseRejectedResult).reason;
  }
  const { sock, early, closed } = sockR.value, stream = streamR.value;
  const ctx = new AudioContext();
  try {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    // Refused while the mic was starting: say why (no fallback: an upload would be refused the same way).
    const refused = early.map(stateOf).find((st) => st?.state === 'error') as { error?: string } | undefined;
    if (refused) throw new VoiceRefused(refused.error || 'Voice is not available for this agent');
    if (closed()) throw new Error('voice channel closed');
  } catch (e) {
    sock.close();
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => {});
    throw e;
  }
  const src = ctx.createMediaStreamSource(stream);
  const tap = new AudioWorkletNode(ctx, 'ccc-tap');
  src.connect(tap);
  // Pull the tap through the graph (an unconnected node may not be processed), silently.
  const mute = ctx.createGain();
  mute.gain.value = 0;
  tap.connect(mute).connect(ctx.destination);
  // The silence watch listens on its own analyser, beside the tap.
  const quiet = ctx.createAnalyser();
  quiet.fftSize = 2048;
  src.connect(quiet);
  const silence = watchSilence(quiet, opts);
  const awake = keepAwake();
  let done = false; // no more audio (sent, cancelled or failed)
  let settled = false; // the server said done or error
  let listened = false; // Claude was taking the note
  let queued = 0; // bytes the connection still had to send when the note was stopped
  let lvl = 0;
  // A phone that locks or suspends the page stops the audio thread: notice, and stop with what was said.
  let lastAudio = performance.now();
  const stall = setInterval(() => {
    if (done) return;
    if (performance.now() - lastAudio > STALL_MS) { clearInterval(stall); opts.onStall?.(); }
  }, 1000);

  // Resample to 16 kHz by averaging (rates like 48 kHz / 44.1 kHz), send 100 ms Int16 frames.
  const ratio = ctx.sampleRate / VOICE_RATE;
  let acc = 0, accN = 0, pos = 0;
  let frame = new Int16Array(1600), fill = 0;
  const flush = () => {
    if (!fill) return;
    if (sock.readyState === WebSocket.OPEN) sock.send(frame.slice(0, fill).buffer);
    frame = new Int16Array(1600); fill = 0;
  };
  tap.port.onmessage = (e: MessageEvent<Float32Array>) => {
    if (done) return;
    lastAudio = performance.now();
    const x = e.data;
    let sq = 0;
    for (let i = 0; i < x.length; i++) {
      sq += x[i] * x[i];
      acc += x[i]; accN++; pos += 1;
      if (pos >= ratio) {
        pos -= ratio;
        frame[fill++] = Math.max(-1, Math.min(1, acc / accN)) * 0x7fff;
        acc = 0; accN = 0;
        if (fill === frame.length) flush();
      }
    }
    lvl = Math.min(1, Math.sqrt(sq / x.length) * 3);
  };

  const release = () => {
    silence.stop(); awake(); clearInterval(stall);
    try { tap.port.onmessage = null; src.disconnect(); tap.disconnect(); } catch { /* gone */ }
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => {});
  };
  const sayCtl = (type: 'end' | 'cancel', reason?: string) => { if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type, reason })); };
  sock.onmessage = (e) => {
    const st = stateOf(e);
    if (!st) return;
    if (st.state === 'listening') listened = true;
    onState(st);
    if (st.state === 'done' || st.state === 'error') {
      settled = true;
      if (!done) { done = true; release(); }
      sock.close();
    }
  };
  sock.onclose = () => {
    if (settled) return;
    if (!done) { done = true; release(); }
    settled = true;
    // The box writes down what it got and keeps it: the page offers Retry, which fetches the words.
    if (listened) onState({ state: 'done', heard: '', submitted: false, pending: true, stopped: 'dropped' });
    else onState({ state: 'error', error: 'Lost the voice connection' });
  };
  // What came while setting up (e.g. 'preparing'), in order, now that the handlers are in place.
  for (const e of early.splice(0)) sock.onmessage(e);
  return {
    startedAt: Date.now(),
    level: () => lvl,
    silenceLeft: () => (done ? null : silence.hint()),
    unsentSec: () => queued / (VOICE_RATE * 2),
    stop(reason) { if (done) return; done = true; flush(); release(); queued = sock.bufferedAmount; sayCtl('end', reason); },
    cancel() { if (done) return; done = true; release(); settled = true; sayCtl('cancel'); sock.close(); },
  };
}

/**
 * Dictate again the note Claude didn't write down in time (a `pending` result): the box kept its audio, so nothing is
 * recorded here. `onState` gets the same progress as a live note, ending in done or error. Returns a cancel.
 */
export async function retryLiveVoice(agentId: string, onState: (s: LiveVoiceState) => void): Promise<() => void> {
  const { sock, early } = await openVoiceSocket(agentId, 4000, true);
  let settled = false;
  sock.onmessage = (e) => {
    const st = stateOf(e);
    if (!st) return;
    onState(st);
    if (st.state === 'done' || st.state === 'error') { settled = true; sock.close(); }
  };
  sock.onclose = () => { if (!settled) { settled = true; onState({ state: 'error', error: 'Lost the voice connection' }); } };
  for (const e of early.splice(0)) sock.onmessage(e);
  return () => { if (!settled) { settled = true; sock.close(); } };
}
