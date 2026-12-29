// CCC Link end to end, on Linux and on Windows: the real server side (server/link.ts) and the real laptop program, with a
// stand-in for Claude. On Windows it also runs the real installer. Run: node scripts/link-test.mjs [--install]
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process'; import { WebSocketServer } from 'ws';
import { Links, linkFile } from '../server/link.ts'; import { Store } from '../server/db.ts';
const WIN = process.platform === 'win32', INSTALL = process.argv.includes('--install'), BIN = process.env.LINK_BIN; // LINK_BIN: the Rust program instead of the Node one
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc link ')); // a space in the path, as in many Windows user names
const home = INSTALL ? path.join(os.homedir(), '.ccc-link') : path.join(T, 'home'), claudeDir = path.join(T, 'dot-claude'), proj = path.join(T, 'My Shop');
let pass = 0, fail = 0; const check = (n, ok, i = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : `  ${i}`}`); };
const until = async (f, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return null; };

// A project Claude has worked in, and a stand-in for Claude that says what it was given.
const OLD = '11111111-2222-3333-4444-555555555555';
fs.mkdirSync(proj); fs.writeFileSync(path.join(proj, 'CLAUDE.md'), '# Shop\nSells tea.');
fs.mkdirSync(path.join(claudeDir, 'projects', 'x'), { recursive: true });
fs.writeFileSync(path.join(claudeDir, 'projects', 'x', `${OLD}.jsonl`), [{ type: 'user', cwd: proj, message: { content: 'hello' } }, { type: 'custom-title', customTitle: 'Checkout page' }].map((x) => JSON.stringify(x)).join('\n'));
fs.writeFileSync(path.join(T, 'fake.mjs'), `const a=process.argv.slice(2);if(a[0]==='--version'){console.log('9.9.9 (Claude Code)');process.exit()}
if(a[0]==='--name'){const f=await import('node:fs');f.writeFileSync(${JSON.stringify(path.join(T, 'opened.json'))},JSON.stringify({args:a,cwd:process.cwd(),brief:f.readFileSync(a[3],'utf8')}));process.exit()}
let s='';for await(const d of process.stdin)s+=d;if(s.includes('SLOW'))await new Promise(r=>setTimeout(r,60000));
console.log(JSON.stringify({type:'result',is_error:s.includes('BREAK'),result:JSON.stringify({args:a,cwd:process.cwd(),text:s}),permission_denials:s.includes('DENY')?[{tool_name:'Bash',tool_input:{command:'del x'}}]:[]}))`);
const fake = path.join(T, WIN ? 'claude.cmd' : 'claude');
fs.writeFileSync(fake, WIN ? `@"${process.execPath}" "%~dp0fake.mjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${T}/fake.mjs" "$@"\n`, { mode: 0o755 });

const told = [];
const links = new Links(new Store(path.join(T, 'ccc.db')),
  { agents: () => [{ id: 'v', name: 'Vm-Manager', running: true }], tell: (i, t) => told.push(t), note() {}, audit() {}, alert() {} });
const wss = new WebSocketServer({ noServer: true }); let sockets = [];
const srv = http.createServer((q, r) => { const f = linkFile(q.url, url, T); if (f === null) { r.writeHead(404); return r.end(); } r.end(f); });
srv.on('upgrade', (q, s, h) => wss.handleUpgrade(q, s, h, (ws) => { sockets.push(ws); links.attach(ws, 'x'); }));
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${srv.address().port}`;

const env = { ...process.env, CCC_LINK_TICK: '500', CLAUDE_CONFIG_DIR: claudeDir, ...(INSTALL ? {} : { CCC_LINK_HOME: home }) };
const app = INSTALL ? path.join(home, 'ccc-link.mjs') : path.join(import.meta.dirname, '..', 'link', 'ccc-link.mjs');
const cmd = (a) => (BIN ? [path.resolve(BIN), a] : [process.execPath, [app, ...a]]);
const cli = (...a) => new Promise((res) => { const p = spawn(...cmd(a), { env, cwd: proj }); let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; }); p.on('close', (code) => res({ code, o })); });
const answer = async (to, text, session = null) => { const m = links.sendOut('Vm-Manager', to, text, session); const r = await until(() => { const x = links.message(m.id); return x.ended && x; }, 30000); let j = null; try { j = JSON.parse(r.reply); } catch { /* error */ } return { ...r, j }; };
let daemon = null; const boot = () => { daemon = spawn(...cmd(['run']), { env, stdio: 'ignore' }); };
const real = (f) => fs.realpathSync.native(f).toLowerCase();
try {
  const code = links.newCode().code, args = ['--code', code, '--name', 'lap', '--mode', 'acceptEdits', '--relay', 'yes', '--projects', proj, '--claude', fake];
  if (INSTALL) {
    const r = await new Promise((res) => { const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${url}/link/install.ps1 | iex`], { env: { ...env, CCC_LINK_URL: url, CCC_LINK_ARGS: args.join('|') } }); let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; }); p.on('exit', () => res(o)); });
    console.log(r.trim()); check('the installer finished', /OK: this computer is paired as "lap"/.test(r) && /Done\./.test(r));
    const vbs = path.join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/Startup/CCC Link.vbs'); check('it starts at sign-in', fs.existsSync(vbs));
    check('the skill was added', /ask <agent>/.test(fs.readFileSync(path.join(os.homedir(), '.claude/skills/ccc-link/SKILL.md'), 'utf8')));
  } else { const r = await cli('setup', '--url', url, ...args); check('setup pairs this computer', r.code === 0, r.o); boot(); }
  const c = await until(() => links.view().computers.find((x) => x.online && x.info)); check('the program connects on its own', !!c);
  const p = c?.info.projects[0]; check('it reports the shared project, its brief and its sessions', p?.name === 'My-Shop' && /Sells tea/.test(p.brief) && p.sessions[0]?.id === OLD && p.sessions[0].title === 'Checkout page', JSON.stringify(c?.info));
  check('it found Claude', /9\.9\.9/.test(c?.info.claude ?? ''), c?.info.claude);
  const nasty = 'He said "50% off" & <b>ok</b> | more ^ %PATH% $(x) `y`\nनमस्ते "quoted"';
  let r = await answer('lap/my-shop', nasty);
  check('a message reaches Claude word for word, in the project folder', r.j?.text.includes(nasty) && real(r.j.cwd) === real(proj), JSON.stringify(r));
  check('the mode is the one chosen on the laptop', r.j?.args.join(' ').includes('--permission-mode acceptEdits') && !r.j.args.includes('--resume'), r.j?.args);
  const s1 = r.j?.args.at(-1); r = await answer('lap/my-shop', 'and?'); check('the next one continues that session', r.j?.args.join(' ').includes(`--resume ${s1}`), r.j?.args);
  r = await answer('lap/my-shop', 'x', OLD); check("a session of the owner's is copied, not written to", r.j?.args.join(' ').includes(`--resume ${OLD} --fork-session --session-id`), JSON.stringify(r));
  r = await answer('lap/my-shop', 'x', OLD.replace('1', '9')); check('an unknown session is refused', /no such session/.test(r.error ?? ''), r.error);
  r = await answer('lap/ccc-link', 'pass this on'); check('the ccc-link agent only gets the messaging tools', r.j?.args.join(' ').includes('--permission-mode default --setting-sources project --allowedTools ListAgents,SendMessage') && /agent$/.test(r.j.cwd), JSON.stringify(r));
  check('it has its own instructions', /You pass messages/.test(fs.readFileSync(path.join(home, 'agent', 'CLAUDE.md'), 'utf8')));
  r = await answer('lap/my-shop', 'DENY'); check('a refused tool is reported', r.denied === 'Bash: del x', r.denied);
  r = await answer('lap/my-shop', 'BREAK'); check('a Claude error is reported as one', r.state === 'failed', r.state);
  // An open session, as Claude records it (this very process stands in for it), and one whose process is gone.
  fs.mkdirSync(path.join(claudeDir, 'sessions')); const NEW = OLD.replaceAll('1', '7'), sess = (o) => JSON.stringify({ cwd: path.join(proj, 'sub'), startedAt: 1, ...o });
  fs.writeFileSync(path.join(claudeDir, 'sessions', '1.json'), sess({ pid: process.pid, sessionId: NEW, name: 'Main agent', status: 'busy' })); fs.writeFileSync(path.join(claudeDir, 'sessions', '2.json'), sess({ pid: 2 ** 22 - 3, sessionId: OLD.replaceAll('1', '8'), name: 'Gone', status: 'idle' })); fs.writeFileSync(path.join(claudeDir, 'sessions', '1.abc.key'), 'SECRET');
  const now = () => links.view().computers[0].info.projects[0]?.sessions ?? [];
  check('an open session is reported on its own, with its state', !!(await until(() => now()[0]?.id === NEW && now()[0].live === 'busy' && now()[0].title === 'Main agent')), JSON.stringify(now()));
  check('one that has gone is not', !now().some((s) => s.title === 'Gone')); check('and the saved one is still listed', now().some((s) => s.id === OLD && !s.live));
  let a = await cli('mode', 'default'); check('a changed setting applies without a restart', !!(await until(() => links.view().computers[0].info.mode === 'default')), a.o);
  a = await cli('agents'); check('laptop: agents', /Vm-Manager\s+awake/.test(a.o), a.o);
  const q = cli('ask', 'Vm-Manager', 'how', 'are you?'); const t = await until(() => told.find((x) => /how are you\?/.test(x))); links.answer('Vm-Manager', /reply ([a-f0-9]{16})/.exec(t)?.[1], 'fine\nthanks'); a = await q; check('laptop: ask waits for the answer', a.o.trim().replace(/\r/g, '') === 'fine\nthanks', a.o);
  a = await cli('tell', 'Vm-Manager', 'fyi'); check('laptop: tell', /Delivered/.test(a.o) && told.some((x) => /fyi/.test(x)), a.o);
  for (const s of sockets) s.terminate(); const m = links.sendOut('Vm-Manager', 'lap/my-shop', 'after a drop', null);
  check('after a dropped connection it comes back and gets the waiting message', !!(await until(() => links.message(m.id).ended, 20000)));
  if (!INSTALL) {
    const k = links.sendOut('Vm-Manager', 'lap/my-shop', 'SLOW', null); await until(() => links.message(k.id).state === 'working'); daemon.kill('SIGKILL'); await new Promise((r) => setTimeout(r, 500)); boot();
    const x = await until(() => links.message(k.id).ended && links.message(k.id), 20000); check('killed while working: reported, not run twice', /restarted while working/.test(x?.error ?? ''), x?.error);
  }
  if (BIN) {
    const { port, key } = JSON.parse(fs.readFileSync(path.join(home, 'ipc.json'), 'utf8')), { connect } = await import('node:net');
    const ipc = (o, k = key) => new Promise((res) => { const s = connect(port, '127.0.0.1', () => s.write(JSON.stringify({ key: k, ...o }) + '\n')); let b = ''; s.on('data', (d) => { b += d; }); s.on('close', () => { try { res(JSON.parse(b)); } catch { res(null); } }); s.on('error', () => res(null)); });
    const snap = async () => (await ipc({ op: 'snapshot' })).ok, online = () => links.view().computers[0]?.online;
    check('window: a wrong key gets nothing', (await ipc({ op: 'snapshot' }, 'nope')) === null);
    let s = await snap(); check('window: state, projects and messages', s.state === 'connected' && s.projects[0].name === 'My-Shop' && s.messages.some((x) => x.denied === 'Bash: del x') && s.messages.some((x) => x.dir === 'out' && x.reply === 'fine\nthanks'), JSON.stringify(s).slice(0, 600));
    // What needs the owner's yes: nothing happens before it, and the asking agent hears the answer.
    const opened = () => { try { return JSON.parse(fs.readFileSync(path.join(T, 'opened.json'), 'utf8')); } catch { return null; } }, asked = async () => until(async () => (await snap()).requests[0]);
    const q = links.request('Vm-Manager', 'lap', { kind: 'open', name: 'shop-ui-ux', project: 'My-Shop', text: 'You are "the" partner & more', first: 'Say hello' }); let w0 = await asked();
    check('a request to open a session waits', w0?.name === 'shop-ui-ux' && w0.text.includes('& more') && !opened() && !links.message(q.id).ended, JSON.stringify(w0));
    await ipc({ op: 'decide', id: q.id, yes: true }); let o = await until(opened);
    check('a yes opens it, in the project, with the briefing in a file', o && real(o.cwd) === real(proj) && o.brief.includes('You are "the" partner & more') && o.brief.includes('Say hello') && !o.args.includes('--permission-mode') === (links.view().computers[0].info.mode === 'default') && !o.args.join(' ').includes('partner'), JSON.stringify(o));
    check('and the agent hears it', /The owner allowed it/.test((await until(() => links.message(q.id).ended && links.message(q.id)))?.reply ?? ''));
    fs.rmSync(path.join(T, 'opened.json')); const q2 = links.request('Vm-Manager', 'lap', { kind: 'open', name: 'again', project: 'My-Shop', text: 'x' }); await asked(); await ipc({ op: 'decide', id: q2.id, yes: false });
    check('a no is a no', /said no/.test((await until(() => links.message(q2.id).ended && links.message(q2.id)))?.error ?? '') && !opened());
    const q3 = links.request('Vm-Manager', 'lap', { kind: 'skill', name: 'ui-ux', text: 'how to review' }), sk = path.join(claudeDir, 'skills', 'ui-ux', 'SKILL.md'); await asked(); const early = fs.existsSync(sk); await ipc({ op: 'decide', id: q3.id, yes: true });
    check('a skill is added only on a yes', !early && fs.readFileSync(sk, 'utf8') === 'how to review');
    await ipc({ op: 'set', open: true }); links.request('Vm-Manager', 'lap', { kind: 'open', name: 'free', project: 'My-Shop', text: 'x' }); links.request('Vm-Manager', 'lap', { kind: 'skill', name: 'other', text: 'x' }); o = await until(opened); w0 = await asked();
    check('with the switch on, sessions open at once but skills still ask', o?.args[1] === 'free' && w0?.kind === 'skill' && (await snap()).requests.length === 1); await ipc({ op: 'decide', id: w0.id, yes: false });
    let bad = 0; for (const x of [{ kind: 'open', name: '../x', project: 'My-Shop', text: 'x' }, { kind: 'open', name: 'ok', project: 'nope', text: 'x' }, { kind: 'skill', name: 'ok', text: ' ' }]) try { links.request('Vm-Manager', 'lap', x); } catch { bad++; } try { links.request('Stranger', 'lap', { kind: 'skill', name: 'ok', text: 'x' }); } catch { bad++; }
    check('bad requests are refused', bad === 4, bad);
    await ipc({ op: 'pause', on: true }); check('pause drops the connection', !!(await until(() => !online())) && (await snap()).state === 'paused');
    const w = links.sendOut('Vm-Manager', 'lap/my-shop', 'while paused', null); await new Promise((r) => setTimeout(r, 1500)); check('paused: the message waits', !links.message(w.id).ended);
    await ipc({ op: 'pause', on: false }); for (const relay of [false, true, false, true, false]) await ipc({ op: 'set', relay }); check('a change made while it connects arrives', !!(await until(() => online() && links.view().computers[0].info.relay === false)) && !(await new Promise((r) => setTimeout(() => r(links.view().computers[0].info.relay), 700)))); await ipc({ op: 'set', relay: true }); check('resume: it is answered', !!(await until(() => links.message(w.id).ended)));
    await ipc({ op: 'set', folders: [proj, home, T, path.join(claudeDir, 'projects')] }); s = await snap(); check("folders holding CCC Link's or Claude's settings are never shared", s.projects.length === 1 && s.projects[0].name === 'My-Shop', JSON.stringify(s.projects.map((x) => x.folder)));
    const cf = path.join(home, 'config.json'), j = JSON.parse(fs.readFileSync(cf, 'utf8')); j.projects.push({ name: 'all', folder: T }); fs.writeFileSync(cf, JSON.stringify(j)); await until(async () => (await snap()).projects.length === 2); s = await snap();
    check('not even when written into the settings file', !!s.projects[1]?.blocked && !links.view().computers[0].info.projects.some((x) => x.name === 'all'));
    await ipc({ op: 'forget' }); check('disconnecting here removes it from the box', !!(await until(() => !links.view().computers.length))); check('and it is unpaired', (await snap()).state === 'unpaired');
  } else links.remove(c.id);
  a = await cli('status'); check('once removed, it is refused', a.code === 1 && /not paired|isn't paired/.test(a.o), a.o);
} catch (e) { check('no crash', false, e.stack); if (fs.existsSync(path.join(home, 'link.log'))) console.log(fs.readFileSync(path.join(home, 'link.log'), 'utf8')); }
daemon?.kill('SIGKILL');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
