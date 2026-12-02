// Direct PTY backend: claude runs as a child of the daemon (ConPTY on Windows).
// Works everywhere, but sessions end when the daemon stops. Use tmux on a long-lived box.
import pty from '@lydell/node-pty';
import type { Backend, SessionHandle, SpawnOptions } from './types.ts';

export function wrapPty(p: pty.IPty, onKill?: () => void): SessionHandle {
  let exited = false;
  const exitCbs: ((c: number | null) => void)[] = [];
  p.onExit(({ exitCode }) => { exited = true; exitCbs.forEach((cb) => cb(exitCode)); });
  return {
    write: (d) => { if (!exited) p.write(d); },
    resize: (c, r) => { if (!exited) try { p.resize(c, r); } catch { /* process gone */ } },
    kill: () => { if (onKill) onKill(); if (!exited) try { p.kill(); } catch { /* already gone */ } },
    detach: () => { if (!exited) try { p.kill(); } catch { /* already gone */ } },
    onData: (cb) => { p.onData(cb); },
    onExit: (cb) => { exitCbs.push(cb); },
  };
}

export class PtyBackend implements Backend {
  kind = 'pty' as const;
  spawn(o: SpawnOptions): SessionHandle {
    const p = pty.spawn(o.file, o.args, { name: 'xterm-256color', cols: o.cols, rows: o.rows, cwd: o.cwd, env: o.env });
    return wrapPty(p);
  }
  reattach(): SessionHandle | null { return null; }
}
