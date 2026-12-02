import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SilenceWatch, rmsOfBytes, MIN_SPEECH_MS, SPEECH_RMS } from '../../web/src/silence.ts';

const LOUD = SPEECH_RMS * 4, QUIET = SPEECH_RMS / 10;
/** Feed `ms` of one level every 100 ms; return the last answer. */
function run(w: SilenceWatch, t: { now: number }, ms: number, rms: number) {
  let left: number | null = null;
  for (let end = t.now + ms; t.now < end;) { t.now += 100; left = w.feed(rms, t.now); }
  return left;
}

test('no countdown before the first speech, however long the silence', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  assert.equal(run(w, t, 120_000, QUIET), null);
  assert.equal(w.heardSpeech, false);
});

test('a single click does not arm it; real speech does', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  run(w, t, 200, QUIET);
  run(w, t, 100, LOUD); // one 100 ms blip
  assert.equal(run(w, t, 5000, QUIET), null);
  run(w, t, MIN_SPEECH_MS + 200, LOUD);
  assert.equal(w.heardSpeech, true);
});

test('stops only after the full silence; speech in between resets it', () => {
  const w = new SilenceWatch(30_000), t = { now: 1000 };
  run(w, t, 2000, LOUD);
  assert.ok(run(w, t, 20_000, QUIET)! > 9000); // a 20 s pause to read the reply: still going
  run(w, t, 500, LOUD); // talks again
  const left = run(w, t, 25_000, QUIET)!;
  assert.ok(left > 4000 && left <= 5000, `left ${left}`);
  assert.equal(run(w, t, 5000, QUIET), 0);
});

test('off (0) never counts down', () => {
  const w = new SilenceWatch(0), t = { now: 1000 };
  run(w, t, 2000, LOUD);
  assert.equal(run(w, t, 120_000, QUIET), null);
});

test('rmsOfBytes: silence is 0, full-scale square wave is 1', () => {
  assert.equal(rmsOfBytes(new Uint8Array(64).fill(128)), 0);
  const sq = Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 0 : 256 - 1e-9));
  assert.ok(Math.abs(rmsOfBytes(sq) - 1) < 0.01);
});

test('the hint never shows while still talking, even with a 5 s limit', () => {
  const w = new SilenceWatch(5000), t = { now: 1000 };
  for (let i = 0; i < 40; i++) { t.now += 100; w.feed(i % 7 === 6 ? QUIET : LOUD, t.now); assert.equal(w.hint(t.now), null); }
  run(w, t, 900, QUIET);
  assert.equal(w.hint(t.now), null); // under 1 s of quiet
  run(w, t, 200, QUIET);
  const h = w.hint(t.now)!;
  assert.ok(h > 3500 && h <= 4000, `hint ${h}`);
});
