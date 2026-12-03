import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SilenceWatch, rmsOfBytes, rmsOfFloats, MIN_SPEECH_MS, ABS_MIN_DB } from '../../web/src/silence.ts';

const db = (d: number) => 10 ** (d / 20);
const LOUD = db(-20), QUIET = db(-65), SOFT = db(-30), ROOM = db(-55);
/** Feed `ms` of one level every 100 ms; return the last answer. */
function run(w: SilenceWatch, t: { now: number }, ms: number, rms: number | ((i: number) => number)) {
  let left: number | null = null;
  for (let i = 0, end = t.now + ms; t.now < end; i++) { t.now += 100; left = w.feed(typeof rms === 'number' ? rms : rms(i), t.now); }
  return left;
}
/** Soft speech with the dips between words a real voice has: 600 ms of words, 200 ms near the room. */
const softTalk = (i: number) => (i % 8 < 6 ? SOFT * (0.7 + 0.3 * Math.sin(i)) : ROOM);

test('no countdown before the first speech, however long the silence', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  assert.equal(run(w, t, 120_000, QUIET), null);
  assert.equal(w.heardSpeech, false);
});

test('a single click does not arm it; real speech does', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  run(w, t, 500, QUIET);
  run(w, t, 100, LOUD); // one 100 ms blip
  assert.equal(run(w, t, 5000, QUIET), null);
  run(w, t, MIN_SPEECH_MS + 200, LOUD);
  assert.equal(w.heardSpeech, true);
});

test('stops only after the full silence; speech in between resets it', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  run(w, t, 500, QUIET);
  run(w, t, 2000, LOUD);
  assert.ok(run(w, t, 20_000, QUIET)! > 9000); // a 20 s pause to read the reply: still going
  run(w, t, 500, LOUD); // talks again
  const left = run(w, t, 25_000, QUIET)!;
  assert.ok(left > 4000 && left <= 5300, `left ${left}`);
  assert.equal(run(w, t, 5500, QUIET), 0);
});

test('soft speech (about -30 dBFS) after a loud start keeps it going for 2 minutes (#19)', () => {
  // The old fixed threshold (RMS 0.02, about -34 dBFS) armed on the loud start and then took soft speech for silence.
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  run(w, t, 500, ROOM);
  run(w, t, 1500, LOUD);
  for (let s = 0; s < 120; s++) {
    const left = run(w, t, 1000, softTalk);
    assert.ok(left !== 0, `stopped at ${s} s`);
    assert.ok(left! > 25_000, `counting down at ${s} s: ${left}`);
  }
});

test('soft speech from the start, in a noisy room: still speech, and silence at room level stops it', () => {
  const noisy = db(-45), w = new SilenceWatch(30_000), t = { now: 1000 };
  run(w, t, 600, noisy);
  run(w, t, 60_000, (i) => (i % 8 < 6 ? SOFT : noisy));
  assert.equal(w.heardSpeech, true);
  assert.ok(run(w, t, 29_000, noisy)! > 0);
  assert.equal(run(w, t, 2000, noisy), 0);
});

test('talking straight away (no quiet first) still learns the floor from the gaps', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  run(w, t, 10_000, (i) => (i % 8 < 6 ? LOUD : ROOM));
  assert.ok(w.floorDb < -50, `floor ${w.floorDb}`);
  assert.ok(run(w, t, 10_000, (i) => (i % 8 < 6 ? SOFT : ROOM))! > 25_000);
});

test('digital silence (zeros) never counts as speech', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  run(w, t, 1000, 0);
  assert.equal(w.isSpeech(-80), false);
  assert.equal(w.isSpeech(ABS_MIN_DB + 1), true);
  run(w, t, 1000, SOFT);
  assert.equal(w.heardSpeech, true);
  assert.ok(run(w, t, 29_000, 0)! > 0);
  assert.equal(run(w, t, 1500, 0), 0);
});

test('a zero reading (a just-started analyser) does not pin the floor: room noise is not speech (advisor case)', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  w.feed(0, t.now += 100);
  run(w, t, 1500, LOUD); // says something
  assert.equal(w.heardSpeech, true);
  // then a real room at -55 dB, not digital zeros: it must count as silence. The zero leaves the floor window
  // within 8 s, so the stop comes at most that much late (it used to never come).
  assert.ok(run(w, t, 29_000, ROOM)! > 0);
  assert.equal(run(w, t, 9_000, ROOM), 0);
});

test('a fan turning on mid-note is learnt as the new floor within seconds', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  run(w, t, 600, QUIET);
  run(w, t, 3000, softTalk);
  const fan = db(-42); // 23 dB louder than the room was
  assert.equal(run(w, t, 40_000, fan), 0);
});

test('off (0) never counts down', () => {
  const w = new SilenceWatch(0), t = { now: 1000 };
  run(w, t, 2000, LOUD);
  assert.equal(run(w, t, 120_000, QUIET), null);
});

test('rms helpers: silence is 0, full scale is 1', () => {
  assert.equal(rmsOfBytes(new Uint8Array(64).fill(128)), 0);
  const sq = Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 0 : 256 - 1e-9));
  assert.ok(Math.abs(rmsOfBytes(sq) - 1) < 0.01);
  assert.equal(rmsOfFloats(new Float32Array(64)), 0);
  assert.ok(Math.abs(rmsOfFloats(Float32Array.from({ length: 64 }, (_, i) => (i % 2 ? 1 : -1))) - 1) < 1e-6);
});

test('the hint never shows while still talking, even with a 10 s limit', () => {
  const w = new SilenceWatch(10_000), t = { now: 1000 };
  run(w, t, 500, QUIET);
  for (let i = 0; i < 40; i++) { t.now += 100; w.feed(i % 7 === 6 ? QUIET : LOUD, t.now); assert.equal(w.hint(t.now), null); }
  run(w, t, 900, QUIET);
  assert.equal(w.hint(t.now), null); // under 1 s of quiet
  run(w, t, 5000, QUIET);
  const h = w.hint(t.now)!;
  assert.ok(h > 3500 && h <= 5000, `hint ${h}`);
});
