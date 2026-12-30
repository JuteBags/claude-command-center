import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandPage, count, pace, signinHost, within } from '../src/ui/usage-math.ts';

test('token counts are short, and never round into the wrong unit', () => {
  assert.deepEqual([0, 940, 48_200, 999_600, 1_240_000, 12_400_000, 2e9].map(count), ['0', '940', '48k', '1M', '1.2M', '12M', '2B']);
  assert.equal(count(NaN), '0');
});
test('time left reads as a person would say it', () => {
  assert.deepEqual([20e3, 25 * 60e3, 130 * 60e3, 12 * 3600e3, 3 * 864e5].map(within), ['in a minute', 'in 25 min', 'in 2 h 10 min', 'in 12 h', 'in 3 days']);
});
test('pace: says when a limit runs out before it resets, and only then', () => {
  const now = 1e12, h = 3600e3;
  // Half of the five hours gone, 80% used: full 37.5 min from now.
  const fast = pace({ kind: 'session', pct: 80, resetsAt: now + 2.5 * h }, now)!;
  assert.equal(Math.round(fast.gone), 50);
  assert.equal(fast.fullAt, now + 0.625 * h);
  assert.equal(pace({ kind: 'session', pct: 30, resetsAt: now + 2.5 * h }, now)!.fullAt, null);
  assert.equal(pace({ kind: 'session', pct: 20, resetsAt: now + 4.8 * h }, now), null, 'just begun: no guess');
  assert.equal(pace({ kind: 'session', pct: 20, resetsAt: now - 1 }, now), null, 'over');
  assert.equal(pace({ kind: 'session', pct: 20, resetsAt: null }, now), null);
  assert.equal(pace({ kind: 'weekly_all', pct: 100, resetsAt: now + 24 * h }, now)!.fullAt, null, 'already full');
});
test('only a command on its own opens a page', () => {
  assert.deepEqual(['/login', ' /logout ', '/config', '/usage'].map(commandPage), ['claude', 'claude', 'claude', 'usage']);
  for (const t of ['/login please', 'login', '/mcp', '/permissions', '/constructor', '/usage\nhello', 'why does /login fail']) assert.equal(commandPage(t), null, t);
});
test('a sign-in link must be a secure web address', () => {
  assert.equal(signinHost('https://claude.ai/oauth/authorize?x=1'), 'claude.ai');
  for (const u of ['javascript:alert(1)', 'http://claude.ai/', '', null]) assert.equal(signinHost(u), null);
});
