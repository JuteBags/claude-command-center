// Auto-stop for voice notes: after the owner has spoken, a long enough silence ends the note as if they
// had tapped send. Pure logic (no DOM) so it can be tested with node.

/** Input RMS (0..1, before any meter gain) that counts as speech. Room hiss with noise suppression sits well below. */
export const SPEECH_RMS = 0.02;
/** Speech needed (in total) before the silence timer arms, so a cough or a click while starting does not. */
export const MIN_SPEECH_MS = 300;
/** The bar starts its "stopping in N…" hint this long before the stop. */
export const HINT_MS = 5000;
/** …but only once it has really been quiet this long: with a short limit the hint would show mid-sentence. */
export const HINT_QUIET_MS = 1000;
/** Choices in Settings, in seconds; 0 is off. */
export const SILENCE_CHOICES = [0, 5, 10, 15, 20, 30, 45, 60] as const;
export const DEFAULT_SILENCE_S = 30;

/** RMS of time-domain bytes from AnalyserNode.getByteTimeDomainData (128 = zero). */
export function rmsOfBytes(buf: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) { const x = (buf[i] - 128) / 128; sum += x * x; }
  return buf.length ? Math.sqrt(sum / buf.length) : 0;
}

/**
 * Feed it level readings; it says how long is left before the note should stop.
 * Nothing counts before the first real speech, and any speech resets the clock: only sustained silence stops.
 */
export class SilenceWatch {
  readonly limitMs: number;
  readonly threshold: number;
  private voicedMs = 0;
  private armed = false;
  private lastVoice = 0;
  private lastT = 0;
  constructor(limitMs: number, threshold = SPEECH_RMS) {
    this.limitMs = limitMs;
    this.threshold = threshold;
  }
  /** Has the owner said something yet? */
  get heardSpeech() { return this.armed; }
  /** One reading at time `now` (ms). Returns ms left before auto-stop (0 = stop now), or null while not counting. */
  feed(rms: number, now: number): number | null {
    // Cap the step so a stalled timer (backgrounded tab) can't turn one loud reading into "lots of speech".
    const dt = this.lastT ? Math.min(Math.max(0, now - this.lastT), 250) : 0;
    this.lastT = now;
    if (rms >= this.threshold) {
      this.voicedMs += dt;
      this.lastVoice = now;
      if (this.voicedMs >= MIN_SPEECH_MS) this.armed = true;
    }
    return this.left(now);
  }
  /** ms left for the "stopping in N…" hint: only near the end and after real quiet, else null. */
  hint(now: number): number | null {
    const left = this.left(now);
    return left !== null && left <= HINT_MS && now - this.lastVoice >= HINT_QUIET_MS ? left : null;
  }
  /** ms left at `now`, without a new reading. */
  left(now: number): number | null {
    if (!this.armed || !(this.limitMs > 0)) return null;
    return Math.max(0, this.limitMs - (now - this.lastVoice));
  }
}
