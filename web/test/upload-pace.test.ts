import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UP_MAX, UP_MIN, nextPiece } from '../src/upload-pace.ts';

/** Send pieces over a link of `mbps` with round trip `rtt`; the last piece's time on the uplink (ms). */
function run(mbps: number, rtt: number, base: (i: number) => number | null, start = UP_MIN, n = 30) {
  let cur = start, on = 0;
  for (let i = 0; i < n; i++) { on = cur * 8 / (mbps * 1000); cur = nextPiece(cur, cur, on + rtt, base(i)); }
  return { on, cur };
}
test('upload pieces settle near 250 ms of the link', () => {
  for (const mbps of [1.5, 2.5, 5]) { const r = run(mbps, 80, () => 80); assert.ok(r.on > 200 && r.on < 260, `${mbps} Mbps: ${r.on}`); }
});
test('upload pieces come down at once when the link slows', () => {
  const r = nextPiece(UP_MAX, UP_MAX, UP_MAX * 8 / 1500 + 80, 80); // 1.5 Mbps
  assert.ok(r < 50 * 1024, String(r));
});
test('upload pieces: no clean ping never makes them bigger than with one', () => {
  assert.ok(nextPiece(65536, 65536, 300, null) <= nextPiece(65536, 65536, 300, 80));
});
test('upload pieces stay within bounds and at most double', () => {
  assert.equal(nextPiece(UP_MIN, UP_MIN, 60_000, 80), UP_MIN);
  assert.equal(nextPiece(UP_MIN, UP_MIN, 81, 80), UP_MIN * 2);
  assert.equal(nextPiece(UP_MAX, UP_MAX, 90, 80), UP_MAX);
});
