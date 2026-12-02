// `ccc doctor`: checks every requirement of a CCC box, with the fix for each failure.
// Read-only. Runs anywhere; Linux-only checks are skipped elsewhere. `--ci` skips the human steps
// (Claude login, Tailscale, sign-in setup) for the GitHub Actions job.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CCC_HOME, loadConfig, resolveClaude, claudeConfigDir } from './config.ts';

export interface Check { name: string; ok: boolean | null; info: string; fix?: string }

function run(cmd: string, args: string[], timeout = 8000): string | null {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch { return null; }
}
const has = (bin: string) => process.platform === 'win32' ? run('where', [bin]) !== null : run('sh', ['-c', `command -v ${bin}`]) !== null;
const mode = (f: string) => { try { return fs.statSync(f).mode & 0o777; } catch { return -1; } };

export async function doctor(opts: { ci?: boolean } = {}): Promise<Check[]> {
  const out: Check[] = [];
  const add = (name: string, ok: boolean | null, info: string, fix?: string) => out.push({ name, ok, info, fix });
  const linux = process.platform === 'linux';
  const cfg = loadConfig();

  // ---- runtime ----
  const [maj, min] = process.versions.node.split('.').map(Number);
  add('Node.js ≥ 22.18', maj > 22 || (maj === 22 && min >= 18), process.versions.node, 'scripts/box-install.sh installs a user-level Node');
  const root = path.resolve(import.meta.dirname, '..');
  add('npm packages installed', fs.existsSync(path.join(root, 'node_modules', 'ws')), root, 'npm ci');
  add('web app built', fs.existsSync(path.join(root, 'web', 'dist', 'index.html')), 'web/dist', 'npm run build');
  add('CCC_HOME is private (0700)', !linux || mode(CCC_HOME) === 0o700, `${CCC_HOME} ${linux ? (mode(CCC_HOME) >= 0 ? mode(CCC_HOME).toString(8) : 'missing') : ''}`.trim(), `chmod 700 ${CCC_HOME}`);
  for (const f of ['secrets.json', 'auth.json', 'ccc.db', 'ccc.db-wal', 'ccc.db-shm', 'install-state', 'guard.json', 'config.json']) {
    const p = path.join(CCC_HOME, f);
    if (fs.existsSync(p) && linux) add(`${f} is 0600`, mode(p) === 0o600, mode(p).toString(8), `chmod 600 ${p}`);
  }

  // ---- Claude Code ----
  const claude = resolveClaude(cfg.claudeBin);
  add('claude found', !!claude, claude ?? `"${cfg.claudeBin}" not on PATH, ~/.local/bin or ~/.claude/local`, 'install Claude Code: curl -fsSL https://claude.ai/install.sh | bash');
  if (claude) add('claude runs', run(claude, ['--version']) !== null, run(claude, ['--version']) ?? 'claude --version failed');
  if (!opts.ci) {
    const creds = fs.existsSync(path.join(claudeConfigDir(), '.credentials.json')) || !!process.env.ANTHROPIC_API_KEY;
    add('claude is logged in (claude.ai account; /voice needs it)', creds, creds ? 'credentials found' : 'no ~/.claude/.credentials.json', 'run `claude` once and log in with your claude.ai account');
  }

  // ---- GitHub CLI (login is the owner's; not logged in is fine) ----
  if (linux) {
    add('gh installed', has('gh'), run('gh', ['--version'])?.split(/\r?\n/)[0] ?? 'missing', 'scripts/box-install.sh (or --no-gh to skip it)');
    if (has('gh') && !opts.ci) add('gh logged in (optional; every agent can use it)', null, run('gh', ['auth', 'status']) !== null ? 'yes' : 'no: gh auth login --web && gh auth setup-git');
  }

  // ---- sessions backend ----
  if (linux) {
    add('tmux installed', has('tmux'), run('tmux', ['-V']) ?? 'missing', 'sudo apt-get install --no-install-recommends tmux');
    add('backend is tmux (agents survive daemon restarts)', cfg.backend === 'tmux', cfg.backend, 'set "backend": "tmux" in config.json');
  } else add('backend', null, `${cfg.backend} (tmux is Linux/macOS only)`);

  // ---- voice ----
  if (linux) {
    for (const b of ['pulseaudio', 'pactl', 'pacat', 'rec']) add(`voice: ${b}`, has(b), has(b) ? 'ok' : 'missing', 'sudo apt-get install --no-install-recommends sox pulseaudio pulseaudio-utils libsox-fmt-pulse');
    const fmts = run('sox', ['--help']) ?? '';
    add('voice: SoX can use PulseAudio', /AUDIO DEVICE DRIVERS:.*pulseaudio/s.test(fmts), /pulseaudio/.test(fmts) ? 'pulseaudio driver present' : 'no pulseaudio driver', 'sudo apt-get install --no-install-recommends libsox-fmt-pulse');
  } else add('voice', null, 'Linux box only');

  // ---- service ----
  if (linux && !opts.ci) {
    const user = os.userInfo().username;
    const linger = run('loginctl', ['show-user', user, '-p', 'Linger']) ?? '';
    add('linger on (the service survives logout)', /Linger=yes/.test(linger), linger || 'unknown', `sudo loginctl enable-linger ${user}`);
    const active = run('systemctl', ['--user', 'is-active', 'ccc.service']);
    add('ccc.service running', active === 'active', active ?? 'not installed', 'scripts/box-install.sh');
    const unit = path.join(os.homedir(), '.config', 'systemd', 'user', 'ccc.service');
    if (fs.existsSync(unit)) add('ccc.service keeps agents on restart (KillMode=process)', /KillMode=process/.test(fs.readFileSync(unit, 'utf8')), unit, 'scripts/box-install.sh rewrites the unit');
  }

  // ---- daemon ----
  const reach = await fetch(`http://127.0.0.1:${cfg.port}/api/state`).then((r) => r.status).catch(() => 0);
  add(`daemon answers on 127.0.0.1:${cfg.port}`, reach === 401 || reach === 200, reach === 401 ? 'yes (asks for the token, as it should)' : reach ? `HTTP ${reach}` : 'no answer', 'systemctl --user restart ccc (or `ccc serve`)');

  // ---- public access ----
  if (!opts.ci && cfg.publicPort) {
    const ts = run('tailscale', ['status', '--json']);
    let dns = '';
    try { dns = (JSON.parse(ts ?? '{}').Self?.DNSName ?? '').replace(/\.$/, ''); } catch { /* none */ }
    add('tailscale logged in', !!dns, dns || 'not logged in', 'sudo tailscale up --hostname=ccc-box --accept-dns=false --accept-routes=false --ssh=false');
    if (dns) {
      add('machine name is ccc-box (passkeys are tied to the name)', /^ccc-box\./.test(dns), dns, 'remove the old ccc-box machine at login.tailscale.com/admin/machines, then `sudo tailscale set --hostname=ccc-box`');
      add('publicHosts matches the Tailscale name', cfg.publicHosts.includes(dns), cfg.publicHosts.join(', ') || 'empty', 'scripts/box-install.sh sets it');
    }
    const funnel = run('tailscale', ['funnel', 'status']) ?? '';
    add(`funnel → 127.0.0.1:${cfg.publicPort}`, funnel.includes(`127.0.0.1:${cfg.publicPort}`) || funnel.includes(`:${cfg.publicPort}`), funnel.split('\n').filter(Boolean).slice(0, 3).join(' | ') || 'off', `sudo tailscale funnel --bg ${cfg.publicPort}`);
    const authOk = fs.existsSync(path.join(CCC_HOME, 'auth.json'));
    add('sign-in codes set up', authOk, authOk ? 'auth.json present' : 'none', 'ccc totp');
    const pub = await fetch(`http://127.0.0.1:${cfg.publicPort}/`, { headers: {} }).then((r) => r.status).catch(() => 0);
    add(`public listener on 127.0.0.1:${cfg.publicPort}`, pub > 0, pub === 421 ? 'yes (answers only to the Tailscale name, as it should)' : pub ? `HTTP ${pub}` : 'not listening (needs sign-in set up + publicHosts, then restart)');
  }
  return out;
}

export async function printDoctor(opts: { ci?: boolean } = {}): Promise<number> {
  const checks = await doctor(opts);
  let bad = 0;
  for (const c of checks) {
    const mark = c.ok === null ? ' - ' : c.ok ? ' ✓ ' : ' ✗ ';
    if (c.ok === false) bad++;
    console.log(`${mark}${c.name.padEnd(58)} ${c.info}`);
    if (c.ok === false && c.fix) console.log(`     fix: ${c.fix}`);
  }
  console.log(bad ? `\n${bad} problem(s).` : '\nAll good.');
  return bad;
}
