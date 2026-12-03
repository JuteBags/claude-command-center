import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARRIVE_MS, DecisionGuard, swallowAfterHold } from '../src/ui/guard.ts';

test('hold on A then release: B, docked in the same slot, is not answered', () => {
  const g = new DecisionGuard('A', 0);
  assert.equal(g.pointerDown(1000), true);          // finger goes down on A's Hold to allow
  g.show('B', 1600);                                 // A confirmed at 600 ms; B docks where A was
  assert.equal(g.click(1850, 1), false);             // the release click lands on B's Allow: dropped (arrival)
  assert.equal(g.click(1600 + ARRIVE_MS + 50, 1), false); // even after arming, the press began on A: dropped (origin)
});

test('a quick tap on B within 500 ms of its arrival is ignored', () => {
  const g = new DecisionGuard('A', 0);
  g.show('B', 5000);
  assert.equal(g.pointerDown(5200), false);
  assert.equal(g.click(5250, 1), false);
  assert.equal(g.click(5250, 0), false);             // keyboard is held off too
});

test('a tap on B after 500 ms works', () => {
  const g = new DecisionGuard('A', 0);
  g.show('B', 5000);
  assert.equal(g.pointerDown(5000 + ARRIVE_MS + 10), true);
  assert.equal(g.click(5000 + ARRIVE_MS + 90, 1), true);
  assert.equal(g.click(5000 + ARRIVE_MS + 200, 1), false); // a click with no new press doesn't count twice
  assert.equal(g.click(5000 + ARRIVE_MS + 300, 0), true);  // keyboard / screen reader once armed
});

test('showing the same id again does not restart the clock', () => {
  const g = new DecisionGuard('A', 0);
  g.show('A', 400);
  assert.equal(g.armed(ARRIVE_MS), true);
});

test('swallowAfterHold drops release events until the next pointerdown', () => {
  const t = new EventTarget() as unknown as Window;
  const seen: string[] = [];
  // In a page the swallow listens on window in the capture phase, ahead of every element; here it is registered first.
  const off = swallowAfterHold(t, 60_000);
  for (const k of ['pointerup', 'click', 'touchend']) (t as unknown as EventTarget).addEventListener(k, () => seen.push(k));
  for (const k of ['pointerup', 'touchend', 'click']) (t as unknown as EventTarget).dispatchEvent(new Event(k, { cancelable: true }));
  assert.deepEqual(seen, []);
  (t as unknown as EventTarget).dispatchEvent(new Event('pointerdown'));
  (t as unknown as EventTarget).dispatchEvent(new Event('click'));
  assert.deepEqual(seen, ['click']);
  off();
});
