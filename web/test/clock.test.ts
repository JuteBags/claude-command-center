import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock } from '../src/util.ts';

test('clock: time only today; "Yesterday" and the date for older items, so old markers don\'t look out of order', () => {
  const now = new Date(2026, 11, 8, 15, 47).getTime();
  const t = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime();
  const time = (x: number) => new Date(x).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  assert.equal(clock(t(8, 9, 5), now), time(t(8, 9, 5)));
  assert.equal(clock(t(7, 17, 2), now), `Yesterday, ${time(t(7, 17, 2))}`);
  const dec4 = clock(t(4, 17, 2), now);
  assert.match(dec4, /4/); assert.match(dec4, /Dec/); assert.ok(dec4.endsWith(time(t(4, 17, 2))));
  assert.match(clock(new Date(2025, 11, 4, 17, 2).getTime(), now), /2025/);
  // Shortly after midnight, a 23:50 item is "Yesterday".
  assert.match(clock(new Date(2026, 11, 7, 23, 50).getTime(), new Date(2026, 11, 8, 0, 5).getTime()), /^Yesterday/);
});
