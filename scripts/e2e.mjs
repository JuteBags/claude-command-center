#!/usr/bin/env node
// End-to-end test against a REAL claude CLI (uses your Claude login and some tokens).
// Starts a throwaway daemon (own CCC_HOME, port, work folder), drives one agent through every feature, and cleans up.
//   node scripts/e2e.mjs            run everything
//   node scripts/e2e.mjs --keep     keep the temp folders for inspection
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 7712;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-e2e-'));
const HOME = path.join(TMP, 'home');
const WORK = path.join(TMP, 'work');
fs.mkdirSync(HOME); fs.mkdirSync(WORK);
fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({ port: PORT, workRoot: WORK, approvalTimeoutSec: 300, backend: process.platform === 'win32' ? 'pty' : undefined }));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let token = '';
let daemon;

function log(...a) { console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a); }

async function api(method, p, body, extra = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => null);
  return { status: r.status, body: j };
}
const state = async () => (await api('GET', '/api/state')).body;
const agentOf = async (name) => (await state()).agents.find((a) => a.name === name);

async function until(what, fn, ms = 120_000, every = 1000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await wait(every);
  }
  throw new Error(`timed out waiting for: ${what}`);
}

/** Answer any startup menu that isn't the one we test (e.g. "new MCP servers found") with Esc. */
async function clearStrayDialogs(name) {
  const a = await agentOf(name);
  if (a?.dialog && /MCP servers? found/i.test(a.dialog.title + ' ' + (a.dialog.body ?? []).join(' '))) {
    log(`  (dismissing menu: ${a.dialog.title})`);
    await api('POST', `/api/agents/${a.id}/choose`, { dialogKey: a.dialog.key, index: 0, action: 'cancel' });
  }
}

async function nextApproval(name, ms = 120_000) {
  return until(`approval for ${name}`, async () => {
    await clearStrayDialogs(name);
    const s = await state();
    return s.approvals.find((x) => x.agentName === name);
  }, ms);
}

async function idle(name, ms = 180_000) {
  return until(`${name} idle`, async () => {
    await clearStrayDialogs(name);
    const a = await agentOf(name);
    return a && a.status === 'idle' && a.queued === 0 ? a : null;
  }, ms);
}

async function chatText(name) {
  const a = await agentOf(name);
  const items = (await api('GET', `/api/agents/${a.id}/chat`)).body;
  return items;
}

async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push([name, 'PASS', Date.now() - t]);
    log(`PASS ${name}`);
  } catch (e) {
    results.push([name, 'FAIL', Date.now() - t, e.message]);
    log(`FAIL ${name}: ${e.message}`);
  }
}
function assert(c, m) { if (!c) throw new Error(m); }

async function main() {
  log(`temp: ${TMP}`);
  daemon = spawn(process.execPath, [path.join(ROOT, 'bin', 'ccc.mjs'), 'serve'], { env: { ...process.env, CCC_HOME: HOME }, stdio: ['ignore', 'pipe', 'pipe'] });
  daemon.stdout.on('data', (d) => fs.appendFileSync(path.join(TMP, 'daemon.log'), d));
  daemon.stderr.on('data', (d) => fs.appendFileSync(path.join(TMP, 'daemon.log'), d));
  await until('daemon up', async () => { try { return (await fetch(BASE + '/api/state')).status === 401; } catch { return false; } }, 20_000, 300);
  token = JSON.parse(fs.readFileSync(path.join(HOME, 'secrets.json'), 'utf8')).token;

  await step('auth: no token is 401, bad Host 421, bad Origin 403, POST needs x-ccc', async () => {
    assert((await fetch(BASE + '/api/state')).status === 401, 'no token');
    // fetch() won't send a custom Host header, so use http.request (DNS-rebinding check).
    const hostStatus = await new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: '/api/state', headers: { host: 'evil.example', authorization: `Bearer ${token}` } }, (r) => { r.resume(); res(r.statusCode); }).on('error', rej));
    assert(hostStatus === 421, `bad host gave ${hostStatus}`);
    const o = await api('GET', '/api/state', undefined, { origin: 'https://evil.example' });
    assert(o.status === 403, `bad origin gave ${o.status}`);
    const login = await fetch(`${BASE}/login?token=${token}`, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie')?.split(';')[0];
    assert(login.status === 302 && cookie, 'login sets cookie');
    const noHeader = await fetch(BASE + '/api/push/test', { method: 'POST', headers: { cookie } });
    assert(noHeader.status === 403, `cookie POST without x-ccc gave ${noHeader.status}`);
    const hook = await fetch(`${BASE}/hook/abc`, { method: 'POST', body: '{}' });
    assert(hook.status === 401, 'hook without token');
  });

  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { authorization: `Bearer ${token}` } });
  const events = [];
  ws.on('message', (m) => events.push(JSON.parse(String(m))));
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });

  const A = 'e2e-boxy';
  await step('create agent (manual mode) with a first prompt; trust auto-accepted', async () => {
    // Test agents are always Haiku (owner's rule: never Opus or Sonnet for tests).
    const r = await api('POST', '/api/agents', { name: A, cwd: path.join(WORK, 'proj'), mkdir: true, mode: 'manual', model: 'haiku',
      prompt: 'Run this exact command with your Bash tool: mkdir e2e-made\nThen reply with exactly one word: pong' });
    assert(r.status === 201, `create gave ${r.status} ${JSON.stringify(r.body)}`);
    const dup = await api('POST', '/api/agents', { name: A, cwd: WORK });
    assert(dup.status === 409, 'duplicate name rejected');
    const bad = await api('POST', '/api/agents', { name: 'x y', cwd: WORK });
    assert(bad.status === 400, 'bad name rejected');
  });

  await step('approval: Allow runs the command; reply arrives from the transcript', async () => {
    const ap = await nextApproval(A);
    assert(ap.tool === 'Bash' && /mkdir/.test(ap.summary), `unexpected approval ${ap.summary}`);
    assert((await api('POST', `/api/approvals/${ap.id}`, { decision: 'allow' })).status === 200, 'allow');
    await idle(A);
    assert(fs.existsSync(path.join(WORK, 'proj', 'e2e-made')), 'folder was not created');
    const items = await chatText(A);
    assert(items.some((i) => i.kind === 'assistant' && /pong/i.test(i.text)), 'no pong in chat');
    assert(items.some((i) => i.kind === 'tool' && i.name === 'Bash' && i.result !== undefined), 'tool card with result');
    const again = await api('POST', `/api/approvals/${ap.id}`, { decision: 'allow' });
    assert(again.status === 410, 'answered approval is gone');
  });

  await step('approval: Deny with a reason reaches Claude; nothing deleted', async () => {
    await api('POST', `/api/agents/${A}/send`, { text: 'Run this exact command with your Bash tool: rm -rf e2e-made' });
    const ap = await nextApproval(A);
    assert(ap.risk.includes('cant-undo'), `risk tags ${ap.risk}`);
    assert(!ap.canAlways, 'Always must not be offered for rm -rf');
    await api('POST', `/api/approvals/${ap.id}`, { decision: 'deny', message: 'Keep that folder, it is a test marker.' });
    await idle(A);
    assert(fs.existsSync(path.join(WORK, 'proj', 'e2e-made')), 'folder was deleted');
    const items = await chatText(A);
    assert(items.some((i) => i.kind === 'tool' && i.error), 'denied tool shows as error');
  });

  await step('risk tags: git push is "leaves-box", no Always', async () => {
    await api('POST', `/api/agents/${A}/send`, { text: 'Run this exact command with your Bash tool: git push origin main' });
    const ap = await nextApproval(A);
    assert(ap.risk.includes('leaves-box') && !ap.canAlways, `risk ${ap.risk} canAlways ${ap.canAlways}`);
    await api('POST', `/api/approvals/${ap.id}`, { decision: 'deny', message: 'No pushing in tests.' });
    await idle(A);
  });

  await step('approval: Always (when offered) applies the suggested rule', async () => {
    await api('POST', `/api/agents/${A}/send`, { text: 'Run this exact command with your Bash tool: mkdir e2e-always' });
    const ap = await nextApproval(A);
    if (ap.canAlways) {
      assert((await api('POST', `/api/approvals/${ap.id}`, { decision: 'always' })).status === 200, 'always accepted');
    } else {
      log('  (no suggestion offered for this command; allowing once)');
      await api('POST', `/api/approvals/${ap.id}`, { decision: 'allow' });
    }
    await idle(A);
    assert(fs.existsSync(path.join(WORK, 'proj', 'e2e-always')), 'folder not created');
  });

  await step('live terminal: WS term.sub returns a snapshot, then a stream', async () => {
    const a = await agentOf(A);
    const before = events.length;
    ws.send(JSON.stringify({ type: 'term.sub', id: a.id }));
    const snap = await until('snapshot', async () => events.slice(before).find((e) => e.type === 'term.snap'), 10_000, 200);
    assert(snap.running && snap.data.length > 100, 'snapshot empty');
    const screen = (await api('GET', `/api/agents/${a.id}/screen`)).body;
    assert(Array.isArray(screen) && screen.some((l) => l.includes('❯')), 'screen has the prompt');
    ws.send(JSON.stringify({ type: 'term.unsub' }));
  });

  await step('WS events: agent, approvals and chat events were broadcast', async () => {
    const types = new Set(events.map((e) => e.type));
    for (const t of ['hello', 'agent', 'agents', 'approvals', 'chat']) assert(types.has(t), `no ${t} event`);
  });

  await step('prefs + unread: pin, label, notify off; seen clears unread', async () => {
    const a = await agentOf(A);
    await api('POST', `/api/agents/${a.id}/prefs`, { pinned: true, label: 'e2e label', notify: false });
    const b = await agentOf(A);
    assert(b.pinned && b.label === 'e2e label' && !b.notify, 'prefs not saved');
    await api('POST', `/api/agents/${a.id}/seen`, {});
    assert(!(await agentOf(A)).unread, 'still unread after seen');
  });

  await step('rules: user rules lists only', async () => {
    const r = (await api('GET', `/api/rules?agent=${A}`)).body;
    assert(r.user === null || Array.isArray(r.user.deny), 'user rules shape');
    assert('project' in r && 'local' in r, 'project/local keys');
    assert(!JSON.stringify(r).includes('"env"'), 'must not leak env');
  });

  await step('close with a background task: Claude\'s exit menu is mirrored and answered', async () => {
    await api('POST', `/api/agents/${A}/send`, { text: 'Start this as a background command with your Bash tool (run_in_background: true): sleep 300. Then reply "started" and stop.' });
    await until('background shell running', async () => {
      const s = await state();
      const ap = s.approvals.find((x) => x.agentName === A);
      if (ap) await api('POST', `/api/approvals/${ap.id}`, { decision: 'allow' });
      await clearStrayDialogs(A);
      const a = s.agents.find((x) => x.name === A);
      return a.status === 'idle' && a.background ? a : null;
    }, 180_000);
    await api('POST', `/api/agents/${A}/close`, { how: 'graceful' });
    const d = await until('exit menu', async () => (await agentOf(A)).dialog, 30_000, 500);
    assert(/Background work/i.test(d.title), `menu title ${d.title}`);
    const stop = d.options.findIndex((o) => /stop tasks/i.test(o.label));
    assert(stop >= 0, `options ${d.options.map((o) => o.label)}`);
    await api('POST', `/api/agents/${A}/choose`, { dialogKey: d.key, index: stop });
    await until('closed', async () => (await agentOf(A)).status === 'closed', 30_000, 500);
  });

  await step('wake via send: claude --resume keeps the conversation', async () => {
    await api('POST', `/api/agents/${A}/send`, { text: 'What is the exact name of the first folder you created in this conversation? Reply with only the name.' });
    await until('running', async () => (await agentOf(A)).running, 30_000, 500);
    await idle(A);
    const items = await chatText(A);
    const last = [...items].reverse().find((i) => i.kind === 'assistant');
    assert(last && /e2e-made/.test(last.text), `answer was: ${last?.text}`);
  });

  await step('interrupt: Esc stops a long turn', async () => {
    await api('POST', `/api/agents/${A}/send`, { text: 'Count slowly from 1 to 400, one number per line, with a short comment on each number.' });
    await until('working', async () => (await agentOf(A)).status === 'working', 60_000, 500);
    await wait(3000);
    await api('POST', `/api/agents/${A}/key`, { key: 'esc' });
    await idle(A, 60_000);
  });

  await step('rename: name changes everywhere, old name is free', async () => {
    await api('POST', `/api/agents/${A}/rename`, { name: 'e2e-renamed' });
    assert(await agentOf('e2e-renamed'), 'renamed agent missing');
    await api('POST', `/api/agents/e2e-renamed/rename`, { name: A });
  });

  await step('fork: a new agent starts from a copy of the conversation', async () => {
    const r = await api('POST', `/api/agents/${A}/fork`, { name: 'e2e-fork' });
    assert(r.status === 201, `fork gave ${r.status} ${JSON.stringify(r.body)}`);
    await api('POST', '/api/agents/e2e-fork/send', { text: 'Which folder did you create first? Reply with only its name.' });
    await idle('e2e-fork');
    const items = await chatText('e2e-fork');
    const last = [...items].reverse().find((i) => i.kind === 'assistant');
    assert(last && /e2e-made/.test(last.text), `fork answer: ${last?.text}`);
    const f = await agentOf('e2e-fork'), o = await agentOf(A);
    assert(f.sessionId !== o.sessionId, 'fork has its own session');
    await api('POST', '/api/agents/e2e-fork/close', { how: 'kill' });
  });

  await step('push: subscription stored; sending to a dead endpoint does not crash', async () => {
    const r = await api('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://127.0.0.1:9/fake', keys: { p256dh: 'BOr7lLRLIp6Ixe1dz0RmEYw3XjUP7JyPSl6xFzmNpU3oQ3qGcjNpmSF8_5qHmRT6m0mSUrXQ0n1Y8M3x7fTZ5W0', auth: 'qkD0nJd6aBp2qkG2C2W7gQ' } } });
    assert(r.status === 200 && r.body.count === 1, 'subscribe');
    const t = await api('POST', '/api/push/test');
    assert(t.status === 200, 'push test returned');
    assert((await state()).agents.length > 0, 'daemon still alive');
  });

  await step('kill and archive', async () => {
    await api('POST', `/api/agents/${A}/close`, { how: 'kill' });
    await until('closed', async () => (await agentOf(A)).status === 'closed', 20_000, 500);
    assert((await api('POST', `/api/agents/${A}/archive`)).status === 200, 'archive');
    assert(!(await agentOf(A)), 'archived agent still listed');
    const audit = (await api('GET', '/api/audit')).body;
    for (const act of ['create', 'approval:allow', 'approval:deny', 'close', 'kill', 'archive', 'rename', 'fork']) assert(audit.some((x) => x.action === act), `audit missing ${act}`);
  });

  ws.close();
}

main()
  .catch((e) => { log('ERROR', e); results.push(['run', 'FAIL', 0, e.message]); })
  .finally(async () => {
    try { for (const a of (await state()).agents) if (a.running) await api('POST', `/api/agents/${a.id}/close`, { how: 'kill' }); } catch { /* daemon gone */ }
    daemon?.kill();
    console.log('\n' + results.map(([n, s, ms, err]) => `${s === 'PASS' ? '✔' : '✖'} ${n} (${Math.round(ms / 1000)}s)${err ? `\n    ${err}` : ''}`).join('\n'));
    const failed = results.filter((r) => r[1] !== 'PASS').length;
    console.log(`\n${results.length - failed} passed, ${failed} failed. Daemon log: ${path.join(TMP, 'daemon.log')}`);
    if (!process.argv.includes('--keep') && !failed) try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }
    process.exit(failed ? 1 : 0);
  });
