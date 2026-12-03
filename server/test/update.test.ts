// After `ccc update`: an open page recovers from a missing lazy chunk (reload once, never a loop) and learns
// from the hello's build id that a newer version is on the box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isChunkError, reloadOnce, isOutdated } from '../../web/src/update.ts';
import { webBuild } from '../http.ts';

test('chunk-load errors are recognised in each browser wording, other errors are not', () => {
  assert.ok(isChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/Terminal-abc.js')));
  assert.ok(isChunkError(new TypeError('Importing a module script failed.')));
  assert.ok(isChunkError(new Error('error loading dynamically imported module')));
  assert.ok(!isChunkError(new Error('Cannot read properties of undefined')));
  assert.ok(!isChunkError(null));
});

test('reloadOnce reloads, then refuses again within a minute, then allows after it', () => {
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  let reloads = 0; const reload = () => { reloads++; };
  assert.equal(reloadOnce(1_000_000, store, reload), true);
  assert.equal(reloadOnce(1_030_000, store, reload), false);
  assert.equal(reloads, 1);
  assert.equal(reloadOnce(1_070_000, store, reload), true);
  assert.equal(reloads, 2);
});

test('isOutdated: only a different, real server build counts', () => {
  assert.equal(isOutdated('b2', 'b1'), true);
  assert.equal(isOutdated('b1', 'b1'), false);
  assert.equal(isOutdated(null, 'b1'), false);
  assert.equal(isOutdated('', 'b1'), false);
  assert.equal(isOutdated('b2', 'dev'), false);
});

test('webBuild reads dist/build.json and follows a rebuild', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-build-'));
  assert.equal(webBuild(dir), null);
  fs.writeFileSync(path.join(dir, 'build.json'), JSON.stringify({ build: 'aaa' }));
  assert.equal(webBuild(dir), 'aaa');
  const later = new Date(Date.now() + 5000);
  fs.writeFileSync(path.join(dir, 'build.json'), JSON.stringify({ build: 'bbb' }));
  fs.utimesSync(path.join(dir, 'build.json'), later, later);
  assert.equal(webBuild(dir), 'bbb');
  fs.rmSync(dir, { recursive: true });
});
