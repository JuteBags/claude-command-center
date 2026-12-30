// `ccc doctor`: checks every requirement of a CCC box, with the fix for each failure.
// Read-only. Runs anywhere; Linux-only checks are skipped elsewhere. `--ci` skips the human steps
// (Claude login, Tailscale, sign-in setup) for the GitHub Actions job.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CCC_HOME, loadConfig, resolveClaude, claudeConfigDir } from './config.ts';
import { scratchEnv, freeBytes } from './scratch.ts';
import { SigninWatch } from './signin.ts';
import { currentCert, dueForRenewal } from './certs.ts';
import { DataChannel, checkServed, directoryUrl, hookFailed } from './datachannel.ts';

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
    const signin = new SigninWatch().onFile();
    const creds = signin.state === 'in' || !!process.env.ANTHROPIC_API_KEY;
    add('claude is logged in (claude.ai account; /voice needs it)', creds, creds ? 'signed in' : signin.state === 'out' ? 'the sign-in has expired' : 'no login in ~/.claude/.credentials.json', 'run `claude` once and log in with your claude.ai account');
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

  // ---- uploads: each file's bytes stored once (blobs.ts) ----
  if (fs.existsSync(path.join(CCC_HOME, 'ccc.db'))) {
    try {
      const { Store } = await import('./db.ts');
      const { unlinkedUploads } = await import('./gcuploads.ts');
      const u = unlinkedUploads(new Store());
      add('uploads stored once', u.files === 0 ? true : null, u.files ? `${u.files} uploads (${(u.bytes / 1024 / 1024).toFixed(1)} MB) not yet deduplicated` : 'every upload is a link to its one copy', 'ccc gc-uploads (safe any time)');
    } catch (e: any) { add('uploads stored once', null, `not checked: ${e?.message ?? e}`); }
  }

  // ---- direct data channel (#29; off unless config.json enables it) ----
  const dataMode = !cfg.dataPort ? 'off' : cfg.dataUrl ? 'manual' : directoryUrl(cfg.acmeDirectory) ? 'auto' : 'off';
  if (dataMode === 'off') add('direct data channel', null, 'off (pages use Funnel for everything)');
  else if (dataMode === 'manual') add('direct data channel', null, `manual: ${cfg.dataUrl} (not checked)`);
  else {
    const disk = DataChannel.onDisk(CCC_HOME);
    const host = cfg.dataHost ?? disk.host.host;
    add('direct channel: a name', !!host, host ? `${host}${cfg.dataHost ? ' (dataHost)' : ` (public address ${disk.host.ip})`}` : 'none yet: no public IPv4 address found',
      'the box needs a public IPv4 address; or set "dataHost" in config.json');
    const st = disk.state;
    const cert = host ? currentCert(disk.paths, host) : null;
    // An error from before the certificate on disk, with no renewal due yet, is history, not a problem.
    // (Renewal is only tried once due; a different name or CA does need a new certificate, so its error counts.)
    const stale = !!cert && st.host === host && st.directoryUrl === directoryUrl(cfg.acmeDirectory) && !dueForRenewal(cert, Date.now());
    const retry = st.lastError && !stale ? `${st.lastError}${st.nextTry ? ` (next try ${new Date(st.nextTry).toISOString()})` : ''}` : '';
    const certInfo = cert ? `valid until ${new Date(cert.notAfter).toISOString().slice(0, 10)}${retry ? `; renewing failed: ${retry}` : ''}`
      : retry ? `none: ${retry}` : 'none yet';
    add('direct channel: certificate', host ? !!cert && cert.notAfter > Date.now() && !retry : null, certInfo, 'the daemon gets it by itself; the error above is the CA\'s own words');
    const site = ['/etc/nginx/sites-enabled/zz-ccc-data', '/etc/nginx/conf.d/zz-ccc-data.conf'].find((f) => fs.existsSync(f));
    add('direct channel: nginx site (zz-ccc-data)', !!site, site ?? 'not installed', 'scripts/box-install.sh --data-channel (or: sudo scripts/data-channel/setup.sh install)');
    if (linux) {
      const pathOn = run('systemctl', ['is-enabled', 'ccc-data-tls.path']);
      add('direct channel: certificate hook (ccc-data-tls.path)', pathOn === 'enabled', pathOn ?? 'not installed', 'scripts/box-install.sh --data-channel (or: sudo scripts/data-channel/setup.sh install)');
      const failed = hookFailed();
      if (failed !== null) add('direct channel: the hook\'s last run', !failed, failed ? 'failed' : 'ok', 'journalctl -t ccc-data-tls -n 20 shows why');
    }
    if (host && cert) {
      let pem: string | null = null;
      try { pem = fs.readFileSync(disk.paths.cert, 'utf8'); } catch { /* none */ }
      const served = await checkServed(cfg.dataPublicPort, host, pem);
      const staging = /staging/.test(directoryUrl(cfg.acmeDirectory) ?? '');
      add(`direct channel: nginx serves CCC's certificate on :${cfg.dataPublicPort}`, served.ok || (staging && /not trusted/.test(served.why)) ? true : false,
        staging && /not trusted/.test(served.why) ? 'yes (a staging certificate: phones won\'t trust it)' : served.why,
        'sudo systemctl start ccc-data-tls.service, then journalctl -t ccc-data-tls -n 20');
    }
    // ---- preview links (#30): p<n>.<host> on the same certificate and nginx site ----
    if (cfg.previewSlots > 0 && host) {
      const names = Array.from({ length: Math.min(20, cfg.previewSlots) }, (_, i) => `p${i + 1}.${host}`);
      const covered = !!currentCert(disk.paths, host, names);
      add(`preview links: certificate lists p1..p${names.length}`, covered, covered ? 'yes' : 'not yet (CCC asks for it on its next round; see the certificate row)',
        'needs nginx to route the p<n> names first: scripts/box-install.sh --data-channel --previews');
      if (covered) {
        let pem: string | null = null;
        try { pem = fs.readFileSync(disk.paths.cert, 'utf8'); } catch { /* none */ }
        const served = await checkServed(cfg.dataPublicPort, names[0], pem);
        add(`preview links: nginx serves ${names[0]}`, served.ok || /not trusted/.test(served.why) ? true : false, served.why || 'yes',
          'scripts/box-install.sh --data-channel --previews (adds the preview block to CCC\'s nginx site)');
      }
    }
  }

  // ---- scratch disk ----
  if (cfg.scratchRoot) {
    const s = scratchEnv(cfg.scratchRoot);
    const gb = (b: number | null) => (b === null ? '?' : `${(b / 1e9).toFixed(0)} GB free`);
    add('scratch disk for agents\' temp + caches', !!s.base,
      s.base ? `${s.base} (${gb(freeBytes(s.base))}; root ${gb(freeBytes('/'))})` : s.why,
      `mount it again (sudo mount ${cfg.scratchRoot}), or turn it off: scripts/box-install.sh --scratch=no`);
  }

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
