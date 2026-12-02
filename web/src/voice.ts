// Voice notes: record in the browser, convert to 16 kHz mono 16-bit WAV here (no ffmpeg on the box),
// and upload. The daemon plays it into the agent's virtual mic and Claude's own /voice transcribes it.
// The mic needs a secure context: localhost works; the phone needs HTTPS (or a tunnel to localhost).

export const VOICE_RATE = 16000;

export const voiceSupported = () =>
  typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

export interface Recorder {
  /** Stop and return the recording as WAV. */
  stop(): Promise<Blob>;
  /** Stop and throw the recording away. */
  cancel(): void;
  /** 0..1 input level, for a meter. */
  level(): number;
  startedAt: number;
}

export async function startRecording(): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const mr = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  // A small analyser for the level meter.
  const ctx = new AudioContext();
  const an = ctx.createAnalyser();
  an.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Uint8Array(an.fftSize);
  const release = () => { stream.getTracks().forEach((t) => t.stop()); void ctx.close().catch(() => {}); };
  const stopped = new Promise<void>((r) => { mr.onstop = () => r(); });
  mr.start(250);
  return {
    startedAt: Date.now(),
    level() {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
      return Math.min(1, Math.sqrt(sum / buf.length) * 3);
    },
    async stop() {
      if (mr.state !== 'inactive') mr.stop();
      await stopped;
      release();
      return toWav(new Blob(chunks, { type: mr.mimeType }));
    },
    cancel() { if (mr.state !== 'inactive') mr.stop(); release(); },
  };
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
import { wsSend, wsSendBinary, wsOpen, onVoiceState } from './api.ts';

export type LiveVoiceState =
  | { state: 'preparing' | 'listening' }
  | { state: 'transcribing'; partial?: string }
  | { state: 'done'; heard: string; submitted: boolean }
  | { state: 'error'; error: string };

export interface LiveVoice {
  /** Stop talking: Claude transcribes what it heard and (3+ words) submits it. */
  stop(): void;
  /** Throw this note away. */
  cancel(): void;
  /** 0..1 input level, for a meter. */
  level(): number;
  startedAt: number;
}

// Runs on the audio thread: hands each 128-sample block to the page.
const WORKLET = `class Tap extends AudioWorkletProcessor { process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; } } registerProcessor('ccc-tap', Tap);`;

/**
 * Talk to an agent live: audio goes to the server in ~100 ms packets over the WebSocket while you speak,
 * straight into Claude's /voice, so the words are ready right after you stop. `onState` gets the server's
 * progress (preparing → listening → transcribing with interim text → done | error).
 * Throws if the live connection is down: fall back to startRecording() + api.voice() then.
 */
export async function startLiveVoice(agentId: string, onState: (s: LiveVoiceState) => void): Promise<LiveVoice> {
  if (!wsOpen()) throw new Error('not connected');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const ctx = new AudioContext();
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  await ctx.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  const src = ctx.createMediaStreamSource(stream);
  const tap = new AudioWorkletNode(ctx, 'ccc-tap');
  src.connect(tap);
  // Pull the tap through the graph (an unconnected node may not be processed), silently.
  const mute = ctx.createGain();
  mute.gain.value = 0;
  tap.connect(mute).connect(ctx.destination);
  const rid = Math.random().toString(36).slice(2, 10);
  let done = false;
  let lvl = 0;

  // Resample to 16 kHz by averaging (rates like 48 kHz / 44.1 kHz), send 100 ms Int16 frames.
  const ratio = ctx.sampleRate / VOICE_RATE;
  let acc = 0, accN = 0, pos = 0;
  let frame = new Int16Array(1600), fill = 0;
  const flush = () => { if (fill) { wsSendBinary(frame.slice(0, fill).buffer); frame = new Int16Array(1600); fill = 0; } };
  tap.port.onmessage = (e: MessageEvent<Float32Array>) => {
    if (done) return;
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
    try { tap.port.onmessage = null; src.disconnect(); tap.disconnect(); } catch { /* gone */ }
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => {});
  };
  const off = onVoiceState((m) => {
    if (m.rid !== rid) return;
    const { type: _t, rid: _r, agentId: _a, ...s } = m;
    onState(s as LiveVoiceState);
    if (s.state === 'done' || s.state === 'error') { off(); if (!done) { done = true; release(); } }
  });
  wsSend({ type: 'voice.start', agentId, rid });
  return {
    startedAt: Date.now(),
    level: () => lvl,
    stop() { if (done) return; done = true; flush(); release(); wsSend({ type: 'voice.end', rid }); },
    cancel() { if (done) return; done = true; release(); wsSend({ type: 'voice.cancel', rid }); off(); },
  };
}
