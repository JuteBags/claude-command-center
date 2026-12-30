import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SigninWatch, signinOf } from '../signin.ts';

const now = 1_000_000;
const file = (o: object) => JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r', ...o } });

test('sign-in: an expired access token alone is not signed out', () => {
  assert.deepEqual(signinOf(file({ expiresAt: 1, refreshTokenExpiresAt: now + 5 }), now), { state: 'in', until: now + 5 });
  assert.equal(signinOf(file({ expiresAt: 1 }), now).state, 'in'); // older files have no refresh date
});
test('sign-in: both expired, or no tokens left, is signed out', () => {
  assert.equal(signinOf(file({ expiresAt: 1, refreshTokenExpiresAt: 1 }), now).state, 'out');
  assert.equal(signinOf(file({ accessToken: '', refreshToken: '' }), now).state, 'out');
});
test('sign-in: never claims signed out without a claude.ai login to read', () => {
  for (const x of [null, '', '{', '{}', 'null']) assert.equal(signinOf(x, now).state, 'unknown');
});
test('sign-in: a refused login counts until the file changes or a turn works', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'signin-')), was = process.env.CLAUDE_CONFIG_DIR, f = path.join(d, '.credentials.json');
  process.env.CLAUDE_CONFIG_DIR = d;
  try {
    fs.writeFileSync(f, file({ expiresAt: Date.now() + 1e6 }));
    const w = new SigninWatch();
    w.failed('rate_limit'); assert.equal(w.now().state, 'in');
    w.failed('authentication_failed'); assert.equal(w.now().state, 'out'); assert.equal(w.onFile().state, 'in');
    w.worked(); assert.equal(w.now().state, 'in');
    w.failed('Login expired · Sign in again to continue'); fs.utimesSync(f, 1, 1); assert.equal(w.now().state, 'in');
  } finally { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; fs.rmSync(d, { recursive: true }); }
});
