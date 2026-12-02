import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hotp, matchTotp, base32Encode, base32Decode, newRecoveryCodes, useRecoveryCode, Guard, type AuthFile,
} from '../auth.ts';

const KEY = Buffer.from('12345678901234567890');

test('TOTP matches the RFC 6238 SHA-1 vectors', () => {
  for (const [t, want] of [[59, '94287082'], [1111111109, '07081804'], [1234567890, '89005924'], [2000000000, '69279037']] as const) {
    assert.equal(hotp(KEY, Math.floor(t / 30), 8), want);
  }
});

test('base32 round trip and the RFC key', () => {
  assert.equal(base32Encode(KEY), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq'), KEY);
});

test('matchTotp accepts now and ±1 step, nothing else', () => {
  const secret = base32Encode(KEY);
  const t = 1_700_000_000_000;
  const step = Math.floor(t / 30000);
  assert.equal(matchTotp(secret, hotp(KEY, step), t), step);
  assert.equal(matchTotp(secret, hotp(KEY, step - 1), t), step - 1);
  assert.equal(matchTotp(secret, hotp(KEY, step + 1), t), step + 1);
  assert.equal(matchTotp(secret, hotp(KEY, step - 3), t), -1);
  assert.equal(matchTotp(secret, 'abcdef', t), -1);
});

test('recovery codes work once each', () => {
  const { codes, hashes } = newRecoveryCodes(3);
  const a: AuthFile = { label: 'owner', totpSecret: '', lastStep: 0, recoveryHashes: hashes };
  assert.ok(useRecoveryCode(a, codes[1].toUpperCase()));
  assert.ok(!useRecoveryCode(a, codes[1]));
  assert.equal(a.recoveryHashes.length, 2);
  assert.ok(!useRecoveryCode(a, '123456'));
});

test('guard: an IP is blocked after 5 wrong codes in a row; a good sign-in clears it', async () => {
  const g = new Guard({ ipBlockMinutes: 60, perDay: 100 }, null);
  const blocked: string[] = [];
  g.onIpBlock = (ip) => blocked.push(ip);
  const t0 = 1_000_000;
  for (let i = 0; i < 4; i++) g.failed('1.1.1.1', t0);
  g.succeeded('1.1.1.1');
  assert.equal(g.ipBlocked('1.1.1.1', t0), false);
  for (let i = 0; i < 5; i++) g.failed('1.1.1.1', t0);
  assert.equal(g.ipBlocked('1.1.1.1', t0), true);
  assert.deepEqual(blocked, ['1.1.1.1']);
  assert.equal(g.ipBlocked('2.2.2.2', t0), false);
  assert.equal(g.ipBlocked('1.1.1.1', t0 + 61 * 60_000), false);
});

test('guard: growing global delay, and the daily budget pauses codes for every IP', () => {
  const g = new Guard({ perDay: 20, perIp: 1000 }, null);
  let locked = 0;
  g.onLock = () => locked++;
  const t0 = 1_000_000;
  g.failed('a', t0); g.failed('b', t0);
  assert.equal(g.delayMs(t0), 0);
  g.failed('c', t0);
  assert.equal(g.delayMs(t0), 1000);
  g.failed('d', t0); g.failed('e', t0);
  assert.equal(g.delayMs(t0), 4000);
  for (let i = 0; i < 15; i++) g.failed('ip' + i, t0);
  assert.equal(g.locked(t0), true);
  assert.equal(locked, 1);
  g.succeeded('z');
  assert.equal(g.locked(t0), true, 'a good sign-in does not refund the budget');
  assert.equal(g.locked(t0 + 25 * 3600_000), false);
});

test('guard: run refuses blocked IPs and caps the queue', async () => {
  const g = new Guard({ perIp: 1, queue: 1 }, null);
  const bad = await g.run('x', () => false, (v) => v);
  assert.deepEqual(bad, { ok: true, value: false });
  const again = await g.run('x', () => true, (v) => v);
  assert.equal(again.ok, false);
  const slow = g.run('y', () => new Promise<boolean>((r) => setTimeout(() => r(true), 30)), (v) => v);
  const queued = await g.run('z', () => true, (v) => v);
  assert.equal(queued.ok, false);
  assert.deepEqual(await slow, { ok: true, value: true });
});
