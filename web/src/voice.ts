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
