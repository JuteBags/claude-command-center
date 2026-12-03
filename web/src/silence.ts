// Auto-stop for voice notes: after the owner has spoken, a long enough silence stops the note. The words are
// kept in the composer, unsent (the owner reviews them, or taps Resume). Pure logic (no DOM) so it can be
// tested with node.
//
// Speech is judged against the room, not a fixed level: a soft voice, a phone held further away or noise
// suppression eating the level must not read as "silence". The watch keeps a running noise floor (it follows
// quiet moments down at once and creeps up slowly) and counts a reading as speech when it is clearly above it.

/** A reading this far above the noise floor is speech. */
export const SPEECH_OVER_FLOOR_DB = 9;
/** Below this nothing counts as speech, whatever the floor (digital silence has no floor at all). */
export const ABS_MIN_DB = -72;
/** The floor never goes below this (it must be able to creep back up after digital silence). */
export const FLOOR_MIN_DB = -100;
/** The floor creeps up this fast while it is louder than the floor (a fan turning on); it drops at once. */
export const FLOOR_RISE_DB_PER_S = 0.5;
/** A short gap between words is still speech (VAD hangover). */
export const HANGOVER_MS = 300;
/** Speech needed (in total) before the silence timer arms, so a cough or a click while starting does not. */
export const MIN_SPEECH_MS = 300;
/** The bar starts its "stopping in N…" hint this long before the stop. */
export const HINT_MS = 5000;
/** …but only once it has really been quiet this long: with a short limit the hint would show mid-sentence. */
export const HINT_QUIET_MS = 1000;
/** Choices in Settings, in seconds; 0 is off. */
export const SILENCE_CHOICES = [0, 10, 15, 20, 30, 45, 60] as const;
export const DEFAULT_SILENCE_S = 30;

/** Longest note choices in Settings, in minutes (the server's limit is 10). */
export const CAP_CHOICES = [1, 2, 3, 5, 10] as const;
export const DEFAULT_CAP_MIN = 10;
/** The bar warns this long before the cap. */
export const CAP_WARN_MS = 15_000;

/** RMS of time-domain bytes from AnalyserNode.getByteTimeDomainData (128 = zero). */
export function rmsOfBytes(buf: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) { const x = (buf[i] - 128) / 128; sum += x * x; }
  return buf.length ? Math.sqrt(sum / buf.length) : 0;
}
/** RMS of float samples (-1..1), from getFloatTimeDomainData: fine enough for quiet rooms (bytes are not). */
export function rmsOfFloats(buf: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return buf.length ? Math.sqrt(sum / buf.length) : 0;
}
export const toDb = (rms: number) => (rms > 0 ? 20 * Math.log10(rms) : -Infinity);

/**
 * Feed it level readings; it says how long is left before the note should stop.
 * Nothing counts before the first real speech, and any speech resets the clock: only sustained silence stops.
 */
export class SilenceWatch {
  readonly limitMs: number;
  private floor = Infinity; // dB; Infinity until the first reading (nothing is speech before it)
  private voicedMs = 0;
  private armed = false;
  private lastVoice = 0;
  private lastT = 0;
  constructor(limitMs: number) {
    this.limitMs = limitMs;
  }
  /** Has the owner said something yet? */
  get heardSpeech() { return this.armed; }
  /** The current noise floor in dB (for tests and logs). */
  get floorDb() { return this.floor; }
  /** Is this reading speech, against the floor as it stands? */
  isSpeech(db: number) {
    return db >= Math.max(ABS_MIN_DB, this.floor + SPEECH_OVER_FLOOR_DB);
  }
  /** One reading (RMS 0..1) at time `now` (ms). Returns ms left before auto-stop (0 = stop now), or null while not counting. */
  feed(rms: number, now: number): number | null {
    // Cap the step so a stalled timer (backgrounded tab) can't turn one loud reading into "lots of speech".
    const dt = this.lastT ? Math.min(Math.max(0, now - this.lastT), 250) : 0;
    this.lastT = now;
    const db = Math.max(FLOOR_MIN_DB, toDb(rms)); // zeros would pin the floor at -Infinity for good
    const speech = this.isSpeech(db);
    if (db < this.floor) this.floor = db;
    else if (!speech || db < this.floor + 2 * SPEECH_OVER_FLOOR_DB) this.floor += (FLOOR_RISE_DB_PER_S * dt) / 1000;
    if (speech) {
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
    return Math.max(0, this.limitMs - Math.max(0, now - this.lastVoice - HANGOVER_MS));
  }
}
