import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { list } from '../files.ts';

test('file list: executable, writable, symlink target, a link to nothing, git repo', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-fmeta-'));
  try {
    fs.writeFileSync(path.join(d, 'run.sh'), '#!/bin/sh\n'); fs.chmodSync(path.join(d, 'run.sh'), 0o755);
    fs.writeFileSync(path.join(d, 'ro.txt'), 'x'); fs.chmodSync(path.join(d, 'ro.txt'), 0o444);
    fs.writeFileSync(path.join(d, 'a.md'), '# a');
    fs.symlinkSync('a.md', path.join(d, 'link.md'));
    fs.symlinkSync('nowhere', path.join(d, 'gone'));
    fs.mkdirSync(path.join(d, 'repo', '.git'), { recursive: true });
    const by = Object.fromEntries(list(d, '.', false).entries.map((e) => [e.name, e]));
    assert.equal(by['run.sh'].exec, true);
    assert.equal(by['a.md'].exec, false);
    // root can write anything; the read-only check only means something for a normal user.
    if (process.getuid?.() !== 0) assert.equal(by['ro.txt'].writable, false);
    assert.equal(by['a.md'].writable, true);
    assert.equal(by['link.md'].link, 'a.md');
    assert.equal(by['link.md'].broken, false);
    assert.equal(by['gone'].broken, true);
    assert.equal(by['gone'].writable, true, 'a broken link is not called read-only');
    assert.equal(by['repo'].repo, true);
    assert.equal(by['repo'].dir, true);
    assert.equal(by['a.md'].link, null);
  } finally { fs.chmodSync(path.join(d, 'ro.txt'), 0o644); fs.rmSync(d, { recursive: true, force: true }); }
});
