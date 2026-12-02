// tmux backend: each agent is a detached tmux session `ccc-<id>` running claude.
// The daemon attaches a PTY client to it; the session survives daemon restarts and SSH drops,
// and you can always `tmux attach -t ccc-<id>` by hand.
import { execFileSync } from 'node:child_process';
import pty from '@lydell/node-pty';
import type { Backend, SessionHandle, SpawnOptions } from './types.ts';
import { wrapPty } from './pty.ts';

const SOCKET = ['-L', 'ccc'];
const sessionName = (id: string) => `ccc-${id}`;

function tmux(args: string[], env?: Record<string, string>): string {
  // The first call starts the tmux server, which then hands its environment to every session,
  // so new-session runs with the sanitized agent environment.
  return execFileSync('tmux', [...SOCKET, ...args], { encoding: 'utf8', env: env ?? process.env });
}

export class TmuxBackend implements Backend {
  kind = 'tmux' as const;

  spawn(o: SpawnOptions): SessionHandle {
    const name = sessionName(o.id);
    const envArgs = Object.entries(o.env)
      .filter(([k]) => k.startsWith('CCC_') || k.startsWith('PULSE_') || k === 'TERM' || k === 'COLORTERM')
      .flatMap(([k, v]) => ['-e', `${k}=${v}`]);
    tmux(['new-session', '-d', '-s', name, '-x', String(o.cols), '-y', String(o.rows), '-c', o.cwd, ...envArgs, '--', o.file, ...o.args], o.env);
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
}
