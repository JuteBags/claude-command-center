import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWav, leadIn, voiced, silence, PlayQueue, BEHIND_MS, RATE } from '../voice.ts';

function wav(pcm: Buffer, rate = RATE, channels = 1, bits = 16): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * bits / 8, 28); h.writeUInt16LE(channels * bits / 8, 32); h.writeUInt16LE(bits, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

test('parseWav returns the PCM of a 16 kHz mono WAV', () => {
  const pcm = Buffer.from([1, 0, 2, 0, 3, 0]);
  assert.deepEqual(parseWav(wav(pcm)), pcm);
});

test('parseWav refuses other formats', () => {
  assert.throws(() => parseWav(wav(Buffer.alloc(4), 48000)), /16 kHz/);
  assert.throws(() => parseWav(wav(Buffer.alloc(4), RATE, 2)), /mono/);
  assert.throws(() => parseWav(Buffer.from('hello world, not audio at all, really not.....')), /not a WAV/);
});

test('lead-in tone is 1.2 s, quiet, and fades in and out', () => {
  const t = leadIn();
  assert.equal(t.length, Math.round(1.2 * RATE) * 2);
  let peak = 0;
  for (let i = 0; i < t.length; i += 2) peak = Math.max(peak, Math.abs(t.readInt16LE(i)));
  assert.ok(peak <= 0.2 * 32767 + 1 && peak > 0.15 * 32767);
  assert.equal(t.readInt16LE(0), 0);
});

test('#26: voiced() counts sound, not silence (an empty read of a note with sound is never "nothing")', () => {
  assert.equal(voiced(silence(1)), 0);
  const tone = Buffer.alloc(RATE * 2 / 2); // 0.5 s
  for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(Math.round(3000 * Math.sin(i / 8)), i * 2);
  assert.equal(voiced(tone), 500);
  const faint = Buffer.alloc(RATE * 2 / 10); // 0.1 s of hiss well under speech
  for (let i = 0; i < faint.length / 2; i++) faint.writeInt16LE(i % 2 ? 60 : -60, i * 2);
  assert.equal(voiced(faint), 0);
});

const tone = (sec: number, amp = 3000) => {
  const b = Buffer.alloc(Math.round(sec * RATE) * 2);
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(amp * Math.sin(i / 8)), i * 2);
  return b;
};
const drain = (q: PlayQueue) => { const out: Buffer[] = []; for (let b; (b = q.next());) out.push(b); return Buffer.concat(out); };

test('PlayQueue: a note that keeps up is played exactly as said, pauses and all', () => {
  const q = new PlayQueue(), said = Buffer.concat([tone(0.4), silence(0.5), tone(0.05)]);
  for (let o = 0; o < said.length; o += 3001) q.push(said.subarray(o, o + 3001)); // odd-sized packets
  q.finish();
  assert.ok(q.waitingMs <= BEHIND_MS);
  assert.deepEqual(drain(q), said);
  assert.equal(q.skippedMs, 0);
});

test('PlayQueue: behind, it cuts long pauses and never speech', () => {
  const q = new PlayQueue();
  for (let i = 0; i < 10; i++) q.push(Buffer.concat([tone(2), silence(1)]));
  q.finish();
  const out = drain(q);
  assert.equal(voiced(out), 20_000, 'every bit of speech is there');
  assert.ok(q.skippedMs > 5000, `caught up ${q.skippedMs} ms`);
  assert.equal(out.length / 2 / RATE * 1000 + q.skippedMs, 30_000);
});

test('PlayQueue: soft speech and unbroken speech are not taken for pauses; a noisy room still catches up', () => {
  const soft = new PlayQueue(); soft.push(tone(20, 1000)); soft.finish(); drain(soft);
  assert.equal(soft.skippedMs, 0);
  const noisy = new PlayQueue();
  for (let i = 0; i < 10; i++) noisy.push(Buffer.concat([tone(1, 250), tone(2, 4000)]));
  noisy.finish(); drain(noisy);
  assert.ok(noisy.skippedMs > 4000);
});
