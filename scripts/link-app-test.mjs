// The setup program on real Windows: a clean install over the PowerShell version, an update that keeps the settings, and
// removal. Needs the built programs: node scripts/link-app-test.mjs link-app/target/release
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createHash } from 'node:crypto';
import { connect } from 'node:net'; import { spawn, execFile } from 'node:child_process'; import { WebSocketServer } from 'ws';
import { Links, linkFile } from '../server/link.ts'; import { Store } from '../server/db.ts';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc app ')), root = path.join(import.meta.dirname, '..'), SETUP = 'CCC-Link-Setup.exe';
let fail = 0; const check = (n, ok, i = '') => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : `  ${i}`}`); };
const until = async (f, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); } return null; };
// Never blocking: this very process is the box they talk to.
const exec = (f, a, env = {}) => new Promise((res) => execFile(f, a, { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000 }, (e, out, err) => res({ ok: !e, text: e ? `ERROR ${out} ${err}` : out.trim() })));
const ps = async (c, env) => (await exec('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', c], env)).text;
fs.mkdirSync(path.join(T, 'link-app')); fs.copyFileSync(path.join(process.argv[2], 'ccc-link-app.exe'), path.join(T, 'link-app', SETUP));
fs.writeFileSync(path.join(root, 'link/app.json'), JSON.stringify({ version: '3.0.0', sha256: createHash('sha256').update(fs.readFileSync(path.join(T, 'link-app', SETUP))).digest('hex') }));

const links = new Links(new Store(path.join(T, 'ccc.db')), { agents: () => [], tell() {}, note() {}, audit() {}, alert() {} });
const wss = new WebSocketServer({ noServer: true });
const srv = http.createServer((q, r) => { const f = linkFile(q.url, url, T); if (f === null) { r.writeHead(404); return r.end(); } r.end(f); });
srv.on('upgrade', (q, s, h) => wss.handleUpgrade(q, s, h, (ws) => links.attach(ws, 'x')));
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${srv.address().port}`;
const home = path.join(os.homedir(), '.ccc-link'), prog = path.join(process.env.LOCALAPPDATA, 'Programs/CCC Link'), startup = path.join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/Startup/CCC Link.vbs');
const proj = path.join(T, 'My Shop'); fs.mkdirSync(proj);
const pc = (v) => links.view().computers.find((x) => x.online && String(x.info?.version).startsWith(v));
const get = async () => { const r = await fetch(`${url}/link/${SETUP}`); if (!r.ok) return null; const f = path.join(T, SETUP); fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); return f; };
const run = async (f, ...a) => (await exec(f, a)).ok;
const conf = () => { try { return JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')); } catch { return null; } };
const ipc = (o) => new Promise((res) => { const { port, key } = JSON.parse(fs.readFileSync(path.join(home, 'ipc.json'), 'utf8')), s = connect(port, '127.0.0.1', () => s.write(JSON.stringify({ key, ...o }) + '\n')); let b = ''; s.on('data', (d) => { b += d; }); s.on('close', () => { try { res(JSON.parse(b)); } catch { res(null); } }); s.on('error', () => res(null)); });
const shot = (n) => ps(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); New-Item -ItemType Directory -Force shots | Out-Null; $i.Save("$pwd\\shots\\${n}.png")`);
const skill = path.join(os.homedir(), '.claude/skills/ccc-link/SKILL.md'), mine = path.join(os.homedir(), '.claude/skills/mine/SKILL.md'), auto = () => ps('(gp HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run -ErrorAction SilentlyContinue)."CCC Link"');
const running = () => ps('(Get-Process ccc-link, ccc-linkd, ccc-link-app -ErrorAction SilentlyContinue | % ProcessName) -join " "');
try {
  // The PowerShell version, installed as the owner did, running.
  const args = ['--code', links.newCode().code, '--name', 'lap', '--mode', 'auto', '--relay', 'yes', '--projects', proj, '--claude', process.execPath];
  const r0 = await ps(`irm ${url}/link/install.ps1 | iex`, { CCC_LINK_URL: url, CCC_LINK_ARGS: args.join('|') });
  const id = (await until(() => pc('2')))?.id; check('the PowerShell version runs first', !!id && fs.existsSync(startup), r0);
  fs.mkdirSync(path.dirname(mine), { recursive: true }); fs.writeFileSync(mine, 'my own'); fs.writeFileSync(path.join(home, 'notes.txt'), 'not CCC Link\'s');
  const setup = await get(); check('the setup program is served', !!setup);
  // Opening it changes nothing by itself.
  const w = spawn(setup, [], { stdio: 'ignore' }); await new Promise((x) => setTimeout(x, 6000)); await shot('setup-real');
  check('opening it only shows what it would do', w.exitCode === null && !!pc('2') && conf()?.mode === 'auto' && fs.existsSync(startup) && !fs.existsSync(prog));
// The button itself, by keyboard, as the owner would press it.
  const keys = (k) => ps(`Add-Type -AssemblyName System.Windows.Forms; [void](New-Object -ComObject WScript.Shell).AppActivate(${w.pid}); Start-Sleep -Milliseconds 400; [System.Windows.Forms.SendKeys]::SendWait('${k}')`);
  await keys('{TAB}'); await shot('setup-focus'); await keys('{ENTER}');
  check('the Install button installs', !!(await until(() => fs.existsSync(path.join(prog, 'ccc-link-app.exe')) && conf() && !conf().token, 40000)), JSON.stringify(conf())); await new Promise((x) => setTimeout(x, 3000)); await shot('setup-done');
  await keys('{TAB}'); await keys('{ENTER}'); check('then "Set it up" opens the app and closes setup', !!(await until(async () => w.exitCode !== null && /ccc-link-app/.test(await running())))); w.kill();
  check('the old pairing is gone from the box', !!(await until(() => links.view().computers.length === 0)), JSON.stringify(links.view().computers));
  check('nothing of before is left: no projects, no token, look only', conf()?.url === url && !conf().token && conf().projects.length === 0 && conf().mode === 'default' && !conf().relay && !conf().open, JSON.stringify(conf()));
  check('the old program, its sign-in entry and its skill are gone', !fs.existsSync(path.join(home, 'ccc-link.mjs')) && !fs.existsSync(startup) && !fs.existsSync(skill) && await ps('@(Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ? CommandLine -like "*ccc-link.mjs*").Count') === '0');
  check("what isn't CCC Link's stays", fs.readFileSync(mine, 'utf8') === 'my own' && fs.existsSync(path.join(home, 'notes.txt')));
  check('it does not start at sign-in yet', await auto() === '');
  check('the window and the background program run', !!(await until(async () => /ccc-link-app/.test(await running()) && /ccc-linkd/.test(await running()))), await running());
  await new Promise((x) => setTimeout(x, 3000)); await shot('installed');
  // As the window does it: pair, share, start at sign-in.
  const pr = await ipc({ op: 'pair', url, code: links.newCode().code }); await ipc({ op: 'set', folders: [proj], mode: 'acceptEdits', relay: true }); await ipc({ op: 'skill' }); await ipc({ op: 'autostart', on: true });
  const c = await until(() => links.view().computers.find((x) => x.online && x.info?.projects.length)); check('it pairs and shares one project', c?.info.version.startsWith('3') && c.info.projects[0].name === 'My-Shop' && (await auto()).includes('ccc-linkd.exe'), JSON.stringify([pr, links.view().computers, conf()?.projects, (await ipc({ op: 'snapshot' }))?.ok, (await ps('Get-CimInstance Win32_Process -Filter "Name like \'ccc-link%\'" | % { "$($_.ProcessId) $($_.CommandLine)" }')), fs.readFileSync(path.join(home, 'link.log'), 'utf8').split('\n').slice(-30)], null, 1));
  check('the skill names the new program', /ccc-link\.exe" tell/.test(fs.readFileSync(skill, 'utf8')));
  console.log(await ps('Get-Process ccc-linkd, ccc-link-app | % { "$($_.ProcessName): memory $([int]($_.WorkingSet64/1MB)) MB, private $([int]($_.PrivateMemorySize64/1MB)) MB, cpu $([math]::Round($_.CPU, 2)) s" }'));
  const cpu = async () => Number(await ps('(Get-Process ccc-linkd).CPU')); const a = await cpu(); await new Promise((x) => setTimeout(x, 15000)); console.log(`ccc-linkd idle for about 15 s: ${(await cpu() - a).toFixed(3)} s of cpu`);
  // An update, as the window's button does it.
  const old = await ps('(Get-Process ccc-linkd).Id'); fs.writeFileSync(path.join(root, 'link/app.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(root, 'link/app.json'), 'utf8')), version: '3.0.1' }));
  await ipc({ op: 'pause', on: true }); await ipc({ op: 'pause', on: false }); const offer = await until(async () => (await ipc({ op: 'snapshot' }))?.ok?.update); check('a newer version is offered', offer === '3.0.1', offer);
  const up = await ipc({ op: 'update' }); check('the update replaces it and keeps the settings', !!(await until(async () => { const n = await ps('(Get-Process ccc-linkd -ErrorAction SilentlyContinue).Id'); return n && n !== old; }, 30000)) && !!(await until(() => pc('3'))) && links.view().computers[0].id === c?.id && conf().projects.length === 1, JSON.stringify(up));
  const un = await ps('(gp "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\CCC Link").UninstallString'); check('Windows lists it under Installed apps', /ccc-link-app\.exe" --uninstall/.test(un), un);
  check('removing it finishes', await run(path.join(prog, 'ccc-link-app.exe'), '--remove'));
  check('nothing of it is left, here or on the box', !!(await until(async () => await running() === '')) && !fs.existsSync(path.join(prog, 'ccc-link-app.exe')) && !conf() && await auto() === '' && !fs.existsSync(skill) && fs.existsSync(mine) && !!(await until(() => links.view().computers.length === 0)), `${await running()} ${fs.existsSync(prog) && fs.readdirSync(prog)}`);
  // Removed in CCC before the app is installed: no word about a box that can't be reached.
  fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ url, id: 'gone', token: 'gone', name: 'lap', projects: [], mode: 'auto' }));
  await run(setup, '--install', '--no-window'); check('removed in CCC first: leaving counts as done', (await exec(path.join(prog, 'ccc-link.exe'), ['leave'])).ok === false && !conf()?.token);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ ...conf(), id: 'gone', token: 'gone' })); check('and says so', (await exec(path.join(prog, 'ccc-link.exe'), ['leave'])).ok); await run(path.join(prog, 'ccc-link-app.exe'), '--remove');
  fs.appendFileSync(path.join(T, 'link-app', SETUP), 'x'); check('a changed program is not served', (await get()) === null);
} finally { await ps('Get-Process ccc-link, ccc-linkd, ccc-link-app -ErrorAction SilentlyContinue | Stop-Process -Force'); }
console.log(fail ? `\n${fail} failed` : '\nall passed'); process.exit(fail ? 1 : 0);
