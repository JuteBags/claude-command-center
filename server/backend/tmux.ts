// tmux backend: each agent is a detached tmux session `ccc-<id>` running claude.
// The daemon attaches a PTY client to it; the session survives daemon restarts and SSH drops,
// and you can always `tmux attach -t ccc-<id>` by hand.
import { execFileSync, spawn } from 'node:child_process';
import pty from '@lydell/node-pty';
import type { Backend, SessionHandle, SpawnOptions } from './types.ts';
import { wrapPty } from './pty.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CCC_HOME } from '../config.ts';

/**
 * The tmux server agents live on: `tmux -L ccc`. CCC_TMUX_SOCKET names another one, so a second CCC
 * (a test instance with its own CCC_HOME) never shares, lists or kills the real install's sessions.
 */
export const TMUX_SOCKET_NAME = process.env.CCC_TMUX_SOCKET || 'ccc';
export const TMUX_SOCKET = ['-L', TMUX_SOCKET_NAME];
const SOCKET = TMUX_SOCKET;
const sessionName = (id: string) => `ccc-${id}`;

function tmux(args: string[], env?: Record<string, string>): string {
  // The first call starts the tmux server, which then hands its environment to every session,
  // so new-session runs with the sanitized agent environment.
  return execFileSync('tmux', [...SOCKET, ...args], { encoding: 'utf8', env: env ?? process.env });
}

/**
 * Run a tmux command that may START the tmux server. Under systemd (cccd as a user service) the server is put
 * in its own scope, so it isn't part of ccc.service: restarts and updates never touch the agents, and systemd
 * doesn't warn about "left-over processes".
 */
export function tmuxMaybeStartingServer(args: string[], env?: Record<string, string>): string {
  const running = (() => { try { execFileSync('tmux', [...SOCKET, 'ls'], { stdio: 'ignore' }); return true; } catch { return false; } })();
  if (!running && process.env.INVOCATION_ID && hasSystemdRun()) {
    return execFileSync('systemd-run', ['--user', '--scope', '--quiet', '--collect', 'tmux', ...SOCKET, ...args], { encoding: 'utf8', env: env ?? process.env });
  }
  return tmux(args, env);
}
let systemdRun: boolean | null = null;
function hasSystemdRun(): boolean {
  if (systemdRun === null) { try { execFileSync('systemd-run', ['--version'], { stdio: 'ignore' }); systemdRun = true; } catch { systemdRun = false; } }
  return systemdRun;
}

export class TmuxBackend implements Backend {
  kind = 'tmux' as const;

  spawn(o: SpawnOptions): SessionHandle {
    const name = sessionName(o.id);
    // Already running (CCC lost track of it, e.g. an older version marked it closed on a restart): use it as it is.
    if (this.exists(o.id)) return this.attach(o.id, o.cols, o.rows);
    // The agent's own variables (CCC_HOOK_TOKEN among them) must never be on a command line: `ps` shows argv to
    // every user. They go into a 0600 file that a tiny sh launcher reads, deletes, and then execs claude.
    const own = Object.entries(o.env).filter(([k]) => k.startsWith('CCC_') || k.startsWith('PULSE_') || k === 'TERM' || k === 'COLORTERM' || k === 'VISUAL');
    const runDir = path.join(CCC_HOME, 'run');
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const envFile = path.join(runDir, `${o.id}-${crypto.randomBytes(4).toString('hex')}.env`);
    const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
    fs.writeFileSync(envFile, own.map(([k, v]) => `${k}=${q(v)}`).join('\n') + '\n', { mode: 0o600 });
    const launch = ['sh', '-c', 'set -a; . "$1"; set +a; rm -f "$1"; shift; exec "$@"', 'ccc-agent', envFile, o.file, ...o.args];
    // The tmux server (if this starts it) gets the clean environment without the agent's secrets.
    const ownKeys = new Set(own.map(([k]) => k));
    const serverEnv = Object.fromEntries(Object.entries(o.env).filter(([k]) => !ownKeys.has(k) || k === 'TERM' || k === 'COLORTERM'));
    try {
      tmuxMaybeStartingServer(['new-session', '-d', '-s', name, '-x', String(o.cols), '-y', String(o.rows), '-c', o.cwd, '--', ...launch], serverEnv);
    } catch (e: any) {
      try { fs.rmSync(envFile, { force: true }); } catch { /* gone */ }
      // execFileSync's message repeats the whole command line; the first line of tmux's own error is what matters.
      const why = String(e?.stderr ?? '').trim().split('\n')[0] || 'tmux could not start it';
      if (this.exists(o.id)) return this.attach(o.id, o.cols, o.rows); // lost a race with another start: fine
      throw new Error(why);
    }
    // A claude that dies at once (not found, bad flag) takes its session with it: say so instead of "created".
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
    if (!this.exists(o.id)) throw new Error(`claude exited immediately (${o.file}); run it by hand in ${o.cwd} to see why`);
    this.configure(name);
    return this.attach(o.id, o.cols, o.rows);
  }

  private configure(name: string) {
    // No status bar, keep the pane after exit off (session ends with claude), big history, sizes follow the latest client.
    for (const opt of [['status', 'off'], ['history-limit', '50000'], ['window-size', 'latest']]) {
      try { tmux(['set-option', '-t', name, ...opt]); } catch { /* older tmux */ }
    }
  }

  private attach(id: string, cols: number, rows: number): SessionHandle {
    const name = sessionName(id);
    const p = pty.spawn('tmux', [...SOCKET, 'attach-session', '-t', name], {
      name: 'xterm-256color', cols, rows, cwd: process.env.HOME ?? '/', env: process.env as Record<string, string>,
    });
    return wrapPty(p, () => { try { tmux(['kill-session', '-t', name]); } catch { /* gone */ } });
  }

  exists(id: string): boolean {
    try { tmux(['has-session', '-t', sessionName(id)]); return true; } catch { return false; }
  }

  reattach(id: string, cols: number, rows: number): SessionHandle | null {
    return this.exists(id) ? this.attach(id, cols, rows) : null;
  }

  holdKey(id: string, key: string, everyMs: number, maxMs = 660_000): () => void {
    // A plain shell loop of `tmux send-keys`: it keeps the beat whatever the daemon is doing. It stops by
    // itself if the daemon goes away ($P gone) or after about maxMs, so a crash can't leave a key held down.
    const loop = 'i=0; while [ $i -lt "$N" ] && kill -0 "$P" 2>/dev/null; do tmux "$@" send-keys -t "$T" -l "$K" 2>/dev/null || exit 0; sleep "$S"; i=$((i+1)); done';
    const p = spawn('sh', ['-c', loop, 'ccc-hold', ...SOCKET], {
      env: { ...process.env, T: sessionName(id), K: key, S: (everyMs / 1000).toFixed(3), P: String(process.pid), N: String(Math.ceil(maxMs / everyMs)) },
      stdio: 'ignore',
    });
    p.on('error', () => { /* no sh: nothing held, the caller's own check sees recording stop */ });
    return () => { try { p.kill('SIGKILL'); } catch { /* gone */ } };
  }

  history(id: string): { text: string; cols: number } | null {
    try {
      const t = sessionName(id);
      return { cols: Number(tmux(['display-message', '-p', '-t', t, '#{pane_width}']).trim()) || 80, text: tmux(['capture-pane', '-p', '-J', '-t', t, '-S', '-3000']) };
    } catch { return null; }
  }

  claudePid(id: string): number | null {
    // The launcher execs claude, so the pane's process is claude itself.
    try { const n = Number(tmux(['display-message', '-p', '-t', sessionName(id), '#{pane_pid}']).trim()); return n > 0 ? n : null; } catch { return null; }
  }
}
