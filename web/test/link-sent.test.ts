// Messages to the owner's computers, put into the chat by time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sentPreview, withSent } from '../src/frames.ts';
import type { ChatItem } from '../src/types.ts';

const T = Date.parse('2026-12-31T10:00:00Z');
const says = (id: string, s: number): ChatItem => ({ kind: 'user', id, ts: new Date(T + s * 1000).toISOString(), text: id });
const sent = (id: string, s: number, to = 'ccc-link') => ({ id, at: T + s * 1000, computer: 'laptop', to, text: id });

test('each goes where it was sent; older than the loaded chat stays out', () => {
  const items = [says('a', 0), says('b', 10), says('c', 20)];
  assert.deepEqual(withSent(items, [sent('z', 30), sent('x', 5), sent('old', -5), sent('y', 15, 'shop')]).map((i) => i.id), ['a', 'link:x', 'b', 'link:y', 'c', 'link:z']);
  assert.equal(withSent(items, [sent('old', -5)]), items); assert.deepEqual(withSent([], [sent('x', 5)]), []);
});
test('passed on by ccc-link: to the computer; to a project: that project', () => {
  const [, x, y] = withSent([says('a', 0)], [sent('x', 1), sent('y', 2, 'shop')]) as { to: string; via: string }[];
  assert.deepEqual([x.to, x.via, y.to, y.via], ['laptop', 'laptop', 'shop', 'laptop']);
});
test('the folded line skips the instruction to pass it on', () => {
  assert.equal(sentPreview('Please pass this on, in full, to the open session "x".\n\nBoth films are approved.'), 'Both films are approved.');
  assert.equal(sentPreview('Pass this to nobody'), 'Pass this to nobody'); assert.equal(sentPreview('\nHello\nthere'), 'Hello');
});
