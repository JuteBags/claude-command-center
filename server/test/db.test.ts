import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// Another process holding the database (a script, `sqlite3`, a second tool) makes a write wait, not fail: an
// error there once crashed the daemon.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-db-test-'));
process.env.CCC_HOME = home;
const { Store } = await import('../db.ts');
after(() => fs.rmSync(home, { recursive: true, force: true }));

test('a write waits for another process\'s lock instead of failing at once', async () => {
  const file = path.join(home, 'ccc.db');
  const s = new Store(file);
  assert.equal((s.db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout, 5000);
  const holder = spawn(process.execPath, ['-e', `const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(${JSON.stringify(file)});d.exec('BEGIN IMMEDIATE');d.exec("INSERT INTO audit (ts,actor,action) VALUES (0,'x','hold')");process.stdout.write('held');setTimeout(()=>d.exec('COMMIT'),1000);`]);
  await new Promise((r) => holder.stdout.once('data', r));
  const t0 = Date.now();
  s.audit('test', 'probe', null);
  assert.ok(Date.now() - t0 >= 500, 'it waited for the lock');
  await new Promise((r) => holder.once('exit', r));
});
