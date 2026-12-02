import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SwipeScroll, TouchClick, flingStep, LONG_MS, SLOP_PX } from '../../web/src/touch.ts';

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

test('a vertical swipe scrolls one step per line of travel; finger down = back in history', () => {
  const s = new SwipeScroll(16);
  s.start(100, 100, 0);
  assert.equal(s.move(100, 105, 10), 0); // inside the slop: undecided
  assert.equal(s.mode, 'undecided');
  assert.equal(s.move(102, 120, 20), -1); // 20px down: one step back
  assert.equal(s.mode, 'scroll');
  assert.equal(s.move(102, 160, 30), -2); // 60px total → 3 steps so far
  assert.equal(s.move(102, 116, 40), 2); // back up past two whole lines → two steps towards the newest
});

test('a sideways swipe is left to the browser', () => {
  const s = new SwipeScroll(16);
  s.start(100, 100, 0);
  assert.equal(s.move(140, 108, 10), 0);
  assert.equal(s.mode, 'pan');
  assert.equal(s.move(140, 200, 20), 0); // stays a pan even if it turns vertical
  assert.equal(s.end(30), 0);
});

test('a fling keeps scrolling and slows down; a finger that stopped does not fling', () => {
  const s = new SwipeScroll(16);
  s.start(100, 100, 0);
  for (let i = 1; i <= 6; i++) s.move(100, 100 + i * 20, i * 10);
  const v = s.end(65);
  assert.ok(v < -50, `fast swipe down flings back in history (${v})`);
  const r = flingStep(v, 100);
  assert.ok(Math.abs(r.v) < Math.abs(v) && r.steps < 0);
  s.start(100, 100, 0);
  for (let i = 1; i <= 6; i++) s.move(100, 100 + i * 20, i * 10);
  assert.equal(s.end(400), 0);
  s.start(100, 100, 0);
  assert.equal(s.end(10), 0); // a tap is not a fling
});

test('two fingers never scroll', () => {
  const s = new SwipeScroll(16);
  s.start(100, 100, 0, 2);
  assert.equal(s.move(100, 200, 10), 0);
  assert.equal(s.mode, 'idle');
});
