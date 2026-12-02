// "Check for updates" from the app: what's new since the installed version, and an Update button that runs
// the same thing as `ccc update` (git pull + box-install) in the background. Box installs only: the clone is
// recorded in $CCC_HOME/install-state by scripts/box-install.sh.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CCC_HOME } from './config.ts';

const APP_ROOT = path.resolve(import.meta.dirname, '..');
const LOG = () => path.join(CCC_HOME, 'update.log');

function git(repo: string, args: string[], timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => execFile('git', ['-C', repo, ...args], { timeout, encoding: 'utf8' }, (e, out, err) => (e ? reject(new Error((err || e.message).trim().slice(0, 300))) : resolve(out.trim()))));
}

/** The clone install copies from, or null (dev checkout / not installed with box-install). */
export function installedFrom(): string | null {
  try {
    const repo = fs.readFileSync(path.join(CCC_HOME, 'install-state'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('repo:'))?.slice(5).trim();
    return repo && fs.existsSync(path.join(repo, 'scripts', 'box-install.sh')) ? repo : null;
  } catch { return null; }
}

export function currentVersion(): string | null {
  try { return fs.readFileSync(path.join(APP_ROOT, '.ccc-version'), 'utf8').trim() || null; } catch { return null; }
}

export interface UpdateInfo {
  canUpdate: boolean;
  reason?: string;
  current: string | null;
  latest: string | null;
  /** Newest first: what an update brings (commit subjects). */
  changes: { sha: string; date: string; subject: string }[];
  running: boolean;
}

let running = false;

export async function checkUpdate(): Promise<UpdateInfo> {
  const repo = installedFrom();
  const current = currentVersion();
  if (!repo || process.platform === 'win32') return { canUpdate: false, reason: 'updates from the app work on a box set up with scripts/box-install.sh', current, latest: null, changes: [], running };
  await git(repo, ['fetch', '-q', 'origin']);
  const branch = (await git(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => 'origin/main')) || 'origin/main';
  const latest = await git(repo, ['rev-parse', branch]);
  const base = current ?? (await git(repo, ['rev-parse', 'HEAD']));
  const log = base === latest ? '' : await git(repo, ['log', '--format=%h%x09%cs%x09%s', `${base}..${latest}`, '-n', '50']).catch(() => '');
  const changes = log.split('\n').filter(Boolean).map((l) => { const [sha, date, ...s] = l.split('\t'); return { sha, date, subject: s.join('\t') }; });
  return { canUpdate: changes.length > 0 && !running, current, latest, changes, running };
}

/** Start the update in the background (it survives the service restart it causes). Output goes to update.log. */
export function startUpdate(): void {
  const repo = installedFrom();
  if (!repo) throw new Error('not installed with scripts/box-install.sh');
  if (running) throw new Error('an update is already running');
  running = true;
  const out = fs.openSync(LOG(), 'w', 0o600);
  const script = `set -e; echo "== $(date) update"; git -C '${repo.replace(/'/g, `'\\''`)}' pull --ff-only; '${repo.replace(/'/g, `'\\''`)}/scripts/box-install.sh'; echo "== done"`;
  // setsid: own session, so systemd restarting ccc.service (KillMode=process) doesn't take it down.
  const child = spawn('setsid', ['bash', '-c', script], { detached: true, stdio: ['ignore', out, out], env: { ...process.env, CCC_HOME } });
  child.on('exit', () => { running = false; });
  child.unref();
}

export function updateLog(): string {
  try { return fs.readFileSync(LOG(), 'utf8').slice(-8000); } catch { return ''; }
}
