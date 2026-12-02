import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TouchClick, LONG_MS, SLOP_PX } from '../../web/src/touch.ts';

test('a short stationary tap is a click', () => {
  const g = new TouchClick();
  g.start(100, 100, 0);
  assert.equal(g.move(103, 98), true);
  assert.equal(g.end(150), 'tap');
});

test('moving past the slop is a scroll, not a click', () => {
  const g = new TouchClick();
  g.start(100, 100, 0);
  assert.equal(g.move(100, 100 + SLOP_PX + 1), false);
  assert.equal(g.move(100, 100), false); // coming back doesn't make it a tap again
  assert.equal(g.end(120), null);
  assert.equal(g.long(LONG_MS + 1), false);
});

test('two fingers never click', () => {
  const g = new TouchClick();
  g.start(100, 100, 0, 2);
  assert.equal(g.end(80), null);
});

test('holding still for LONG_MS is a right click, once; lifting after it is not also a tap', () => {
  const g = new TouchClick();
  g.start(100, 100, 0);
  assert.equal(g.long(LONG_MS - 1), false);
  assert.equal(g.long(LONG_MS), true);
  assert.equal(g.long(LONG_MS + 100), false);
  assert.equal(g.end(LONG_MS + 200), 'long');
});

test('a slow lift that the timer missed is neither', () => {
  const g = new TouchClick();
  g.start(100, 100, 0);
  assert.equal(g.end(LONG_MS + 50), null);
});
