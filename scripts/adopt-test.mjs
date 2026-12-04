#!/usr/bin/env node
// `ccc adopt`: an existing Claude session becomes an asleep agent with its whole history. Hermetic: a throwaway
// daemon with its own CCC_HOME and its own Claude config folder; claude is never started (no tokens).
//   node scripts/adopt-test.mjs
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 7714;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-adopt-'));
const HOME = path.join(TMP, 'home'), CLAUDE = path.join(TMP, 'claude'), WORK = path.join(TMP, 'work', 'Intelehealth');
for (const d of [HOME, CLAUDE, WORK]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({ port: PORT, workRoot: path.dirname(WORK), backend: process.platform === 'win32' ? 'pty' : undefined, voice: 'off' }));
const env = { ...process.env, CCC_HOME: HOME, CLAUDE_CONFIG_DIR: CLAUDE };

const slug = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const daemon = spawn(process.execPath, [path.join(ROOT, 'bin', 'ccc.mjs'), 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
daemon.stdout.on('data', (d) => { out += d; });
daemon.stderr.on('data', (d) => { out += d; });

async function main() {
  for (let i = 0; ; i++) {
    try { if ((await fetch(BASE + '/api/state')).status === 401) break; } catch { /* not yet */ }
    if (i > 100) throw new Error('daemon did not start:\n' + out);
    await new Promise((r) => setTimeout(r, 200));
  }
  const token = JSON.parse(fs.readFileSync(path.join(HOME, 'secrets.json'), 'utf8')).token;
  const api = async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ccc': '1' }, body: body ? JSON.stringify(body) : undefined });
    let b = null; try { b = await r.json(); } catch { /* none */ }
    return { status: r.status, body: b };
  };

  // A big transcript (~20 MB) in the folder `claude --resume` looks in for WORK.
  const sid = crypto.randomUUID();
  const dir = path.join(CLAUDE, 'projects', slug(WORK));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sid}.jsonl`);
  const fd = fs.openSync(file, 'w');
  const pad = 'y'.repeat(4000);
  let t = Date.parse('2026-11-01T00:00:00Z');
  const rec = (o) => JSON.stringify({ uuid: crypto.randomUUID(), sessionId: sid, cwd: 'S:\\work\\Intelehealth', timestamp: new Date(t += 1000).toISOString(), ...o }) + '\n';
  for (let i = 0; i < 5000; i++) fs.writeSync(fd, rec({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `old ${i} ${pad}` }] } }));
  fs.writeSync(fd, rec({ type: 'user', message: { role: 'user', content: 'what is the latest on the kg-ddx eval?' } }));
  fs.writeSync(fd, rec({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Recall is up 4 points.' }] } }));
  fs.closeSync(fd);
  check(fs.statSync(file).size > 15e6, `transcript is ${(fs.statSync(file).size / 1e6).toFixed(0)} MB`);

  let r = await api('POST', '/api/agents/adopt', { name: 'kg-ddx', cwd: WORK, sessionId: 'nope' });
  check(r.status === 400, 'a bad session id is refused');
  r = await api('POST', '/api/agents/adopt', { name: 'kg-ddx', cwd: WORK, sessionId: crypto.randomUUID() });
  check(r.status === 400 && String(r.body?.error).includes(dir), 'a missing transcript says where it is expected');
  const other = path.join(TMP, 'work', 'other');
  fs.mkdirSync(other);
  r = await api('POST', '/api/agents/adopt', { name: 'kg-ddx', cwd: other, sessionId: sid });
  check(r.status === 400 && String(r.body?.error).includes(file), 'in the wrong folder: says where it is and where it must go');

  r = await api('POST', '/api/agents/adopt', { name: 'kg-ddx', cwd: WORK, sessionId: sid, mode: 'manual' });
  check(r.status === 201 && r.body?.sessionId === sid && !r.body?.running, `adopted, asleep (${r.status} ${JSON.stringify(r.body?.error ?? '')})`);
  check(typeof r.body?.folder === 'string' && r.body.folder.endsWith('Intelehealth'), `view has folder (${r.body?.folder})`);
  r = await api('POST', '/api/agents/adopt', { name: 'ag-hx', cwd: WORK, sessionId: sid });
  check(r.status === 409, 'the same session cannot be adopted twice');
  r = await api('POST', '/api/agents/adopt', { name: 'kg-ddx', cwd: WORK, sessionId: sid });
  check(r.status === 409, 'the name is taken');

  const st = await api('GET', '/api/state');
  const a = st.body.agents.find((x) => x.name === 'kg-ddx');
  check(a && !a.running && a.status !== 'working', `listed and not started (status ${a?.status})`);

  const before = process.memoryUsage().rss;
  const t0 = Date.now();
  r = await api('GET', `/api/agents/kg-ddx/chat?limit=50`);
  const items = r.body?.items ?? r.body ?? [];
  const texts = items.map((i) => i.text ?? '');
  check(r.status === 200 && texts.includes('Recall is up 4 points.') && texts.includes('what is the latest on the kg-ddx eval?'), `history readable without waking (${Date.now() - t0} ms, ${items.length} items)`);
  check(!texts.some((x) => x.startsWith('old 0 ')), 'only the tail of a big transcript is read');
  void before;

  // CLI path: relative --cwd is resolved against the caller's folder.
  const sid2 = crypto.randomUUID();
  fs.copyFileSync(file, path.join(dir, `${sid2}.jsonl`));
  const cli = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'ccc.mjs'), 'adopt', 'ag-hx', '--cwd', '.', '--session', sid2], { cwd: WORK, env, encoding: 'utf8' });
  check(/adopted ag-hx/.test(cli), `ccc adopt: ${cli.trim()}`);
  const st2 = await api('GET', '/api/state');
  const both = st2.body.agents.filter((x) => x.cwd === WORK).map((x) => x.name).sort();
  check(both.join() === 'ag-hx,kg-ddx', `two agents share one folder (${both})`);
  check(st2.body.agents.every((x) => !x.running), 'none was started');
}

main().catch((e) => { console.error(e); failed++; }).finally(() => {
  daemon.kill();
  setTimeout(() => {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failed ? `${failed} FAILED` : 'adopt: all ok');
    process.exit(failed ? 1 : 0);
  }, 500);
});
