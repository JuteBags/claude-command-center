// The app's installer on real Windows: it takes over from the PowerShell version without pairing again, updates over a
// running copy, and uninstalls. Needs the built programs: node scripts/link-app-test.mjs link-app/target/release
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process'; import { WebSocketServer } from 'ws';
import { Links, linkFile } from '../server/link.ts'; import { Store } from '../server/db.ts';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc app ')), root = path.join(import.meta.dirname, '..'), NAMES = ['ccc-link.exe', 'ccc-linkd.exe', 'ccc-link-app.exe'];
let fail = 0; const check = (n, ok, i = '') => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : `  ${i}`}`); };
const until = async (f, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); } return null; };
const ps = (c, env = {}) => { try { return execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', c], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000 }).trim(); } catch (e) { return `ERROR ${e.stdout} ${e.stderr}`; } };
fs.mkdirSync(path.join(T, 'link-app')); const sums = { version: '3.0.0' };
for (const n of NAMES) { fs.copyFileSync(path.join(process.argv[2], n), path.join(T, 'link-app', n)); sums[n] = createHash('sha256').update(fs.readFileSync(path.join(T, 'link-app', n))).digest('hex'); }
fs.writeFileSync(path.join(root, 'link/app.json'), JSON.stringify(sums));

const links = new Links(new Store(path.join(T, 'ccc.db')), { agents: () => [], tell() {}, note() {}, audit() {}, alert() {} });
const wss = new WebSocketServer({ noServer: true });
const srv = http.createServer((q, r) => { const f = linkFile(q.url, url, T); if (f === null) { r.writeHead(404); return r.end(); } r.end(f); });
srv.on('upgrade', (q, s, h) => wss.handleUpgrade(q, s, h, (ws) => links.attach(ws, 'x')));
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${srv.address().port}`;
const home = path.join(os.homedir(), '.ccc-link'), prog = path.join(process.env.LOCALAPPDATA, 'Programs/CCC Link'), startup = path.join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/Startup/CCC Link.vbs');
const proj = path.join(T, 'My Shop'); fs.mkdirSync(proj);
const pc = (v) => links.view().computers.find((x) => x.online && String(x.info?.version).startsWith(v));
const install = () => ps(`irm ${url}/link/app.ps1 | iex`, { CCC_LINK_URL: url });
const running = () => ps('(Get-Process ccc-link, ccc-linkd, ccc-link-app -ErrorAction SilentlyContinue | % ProcessName) -join " "');
try {
  // The PowerShell version, installed as the owner did, running.
  const args = ['--code', links.newCode().code, '--name', 'lap', '--mode', 'auto', '--relay', 'yes', '--projects', proj, '--claude', process.execPath];
  const r0 = ps(`irm ${url}/link/install.ps1 | iex`, { CCC_LINK_URL: url, CCC_LINK_ARGS: args.join('|') });
  const id = (await until(() => pc('2')))?.id; check('the PowerShell version runs first', !!id && fs.existsSync(startup), r0);
  const r = install(); check('the installer finishes', /Done\./.test(r) && !/ERROR/.test(r), r);
  const c = await until(() => pc('3')); check('the app takes over, without pairing again', c?.id === id && links.view().computers.length === 1, JSON.stringify(links.view().computers));
  check('the choices are kept', c?.info.mode === 'auto' && c.info.relay === true && c.info.projects[0]?.name === 'My-Shop', JSON.stringify(c?.info));
  check('the old one stopped and no longer starts at sign-in', !!(await until(() => ps('(Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ? CommandLine -like "*ccc-link.mjs*").Count').match(/^0?$/))) && !fs.existsSync(startup));
  check('the new one does', ps('(gp HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run)."CCC Link"').includes('ccc-linkd.exe'));
  check('the skill names the new program', /ccc-link\.exe" tell/.test(fs.readFileSync(path.join(os.homedir(), '.claude/skills/ccc-link/SKILL.md'), 'utf8')));
  check('the window and the background program run', !!(await until(() => /ccc-link-app/.test(running()) && /ccc-linkd/.test(running()))), running());
  await new Promise((x) => setTimeout(x, 4000));
  console.log(ps('Get-Process ccc-linkd, ccc-link-app | % { "$($_.ProcessName): memory $([int]($_.WorkingSet64/1MB)) MB, private $([int]($_.PrivateMemorySize64/1MB)) MB, cpu $([math]::Round($_.CPU, 2)) s" }'));
  const cpu = () => Number(ps('(Get-Process ccc-linkd).CPU')); const a = cpu(); await new Promise((x) => setTimeout(x, 15000)); console.log(`ccc-linkd idle for about 15 s: ${(cpu() - a).toFixed(3)} s of cpu`);
  ps(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); New-Item -ItemType Directory -Force shots | Out-Null; $i.Save("$pwd\\shots\\installed.png")`);
  const old = ps('(Get-Process ccc-linkd).Id'); const r2 = install(); check('updating over a running copy works', /Done\./.test(r2) && ps('(Get-Process ccc-linkd).Id') !== old && !!(await until(() => pc('3'))), r2);
  const u = ps(ps('(gp "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\CCC Link").UninstallString').replace(/^powershell\.exe/, '& powershell.exe'));
  check('uninstalling stops and removes it', running() === '' && !fs.existsSync(path.join(prog, 'ccc-linkd.exe')) && !ps('(gp HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run)."CCC Link"') && fs.existsSync(path.join(home, 'config.json')), `${running()} ${u}`);
  // A new computer: nothing is shared or started at sign-in until the owner says so in the window.
  fs.rmSync(home, { recursive: true, force: true }); const r3 = install(); await new Promise((x) => setTimeout(x, 2500));
  check('a new computer only knows the address', /Done\./.test(r3) && JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).url === url && !ps('(gp HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run)."CCC Link"'), r3);
  fs.writeFileSync(path.join(T, 'link-app', NAMES[0]), 'changed'); check('a changed program is not served', /ERROR/.test(install()));
} finally { ps('Get-Process ccc-link, ccc-linkd, ccc-link-app -ErrorAction SilentlyContinue | Stop-Process -Force'); }
console.log(fail ? `\n${fail} failed` : '\nall passed'); process.exit(fail ? 1 : 0);
