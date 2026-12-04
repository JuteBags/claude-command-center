import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySwipe } from '../src/swipe.ts';

test('a quick, clearly sideways swipe counts, in the right direction', () => {
  assert.equal(classifySwipe(-120, 10, 250), 'left');
  assert.equal(classifySwipe(140, -20, 300), 'right');
});
test('short, slow or mostly vertical moves are not swipes (scrolling stays scrolling)', () => {
  assert.equal(classifySwipe(-40, 0, 200), null);   // too short
  assert.equal(classifySwipe(-150, 0, 1200), null); // too slow (a drag or a read)
  assert.equal(classifySwipe(-100, 80, 250), null); // diagonal: a scroll that drifted
  assert.equal(classifySwipe(0, 300, 200), null);   // vertical scroll
});
