import test from 'node:test';
import assert from 'node:assert/strict';
import { inDeckOrder, inboxLine } from '../src/ui/deck-order.ts';

const c = (id: string, at: number) => ({ id, at });
const ids = (l: { id: string }[]) => l.map((x) => x.id).join('');
test('deck: oldest first, a new arrival never takes the front, Later goes to the back in order', () => {
  assert.equal(ids(inDeckOrder([c('b', 2), c('a', 1)], [])), 'ab');
  assert.equal(ids(inDeckOrder([c('b', 2), c('a', 1), c('z', 9)], [])), 'abz');
  assert.equal(ids(inDeckOrder([c('a', 1), c('b', 2), c('c', 3)], ['a'])), 'bca');
  assert.equal(ids(inDeckOrder([c('a', 1), c('b', 2), c('c', 3)], ['a', 'b'])), 'cab');
});
test('inbox line: needs first, then work; calm when nothing waits', () => {
  assert.equal(inboxLine(4, 1), 'Four things need you. One agent is working.');
  assert.equal(inboxLine(1, 0), 'One thing needs you.');
  assert.equal(inboxLine(12, 2), '12 things need you. Two agents are working.');
  assert.equal(inboxLine(0, 2), 'You’re all caught up.');
});
