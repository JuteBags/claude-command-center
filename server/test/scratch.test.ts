import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scratchEnv } from '../scratch.ts';

test('scratch disk off, missing, or on the root disk: no env (agents use /tmp)', () => {
  assert.deepEqual(scratchEnv(null).env, {});
  const gone = scratchEnv(path.join(os.tmpdir(), 'ccc-no-such-mount'));
  assert.deepEqual(gone.env, {});
  assert.match(gone.why, /missing/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-scr-'));
  const same = scratchEnv(dir, dir); // same filesystem as the "root" given: not a second disk
  assert.deepEqual(same.env, {});
  assert.match(same.why, /root disk/);
});

test('a second disk: temp + caches under <root>/<user>, private', { skip: process.platform !== 'linux' || !fs.existsSync('/dev/shm') }, () => {
  const s = scratchEnv('/dev/shm'); // tmpfs: a different filesystem than /
  assert.ok(s.base, s.why);
  const u = os.userInfo().username;
  assert.equal(s.env.TMPDIR, `/dev/shm/${u}/tmp`);
  assert.equal(s.env.XDG_CACHE_HOME, `/dev/shm/${u}/cache`);
  for (const k of ['npm_config_cache', 'PIP_CACHE_DIR', 'UV_CACHE_DIR']) assert.ok(fs.statSync(s.env[k]).isDirectory());
  assert.equal(fs.statSync(s.base!).mode & 0o777, 0o700);
  assert.equal(fs.statSync(s.env.TMPDIR).mode & 0o777, 0o700);
  fs.rmSync(s.base!, { recursive: true, force: true });
});
