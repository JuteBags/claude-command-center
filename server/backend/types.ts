// A session backend runs one real `claude` process per agent and gives us a byte stream in and out.
// Everything above this layer (screen model, dialogs, hooks, transcript) is backend-agnostic.

export interface SpawnOptions {
  id: string;
  cwd: string;
  file: string;
  args: string[];
  env: Record<string, string>;
  cols: number;
  rows: number;
}

export interface SessionHandle {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /** Force-stop the claude process (and its tmux session). */
  kill(): void;
  /** Stop watching without stopping the process (tmux only: the session keeps running). */
  detach(): void;
  onData(cb: (data: string) => void): void;
  onExit(cb: (code: number | null) => void): void;
}

export interface Backend {
  kind: 'pty' | 'tmux';
  spawn(opts: SpawnOptions): SessionHandle;
  /** Re-attach to a session that outlived the daemon (tmux). Returns null if it is gone. */
  reattach(id: string, cols: number, rows: number): SessionHandle | null;
  /** The pid of the claude process in a session (tmux), to read the environment it was started with. */
  claudePid?(id: string): number | null;
  /**
   * Hold a key down in a session (a repeat every `everyMs`) from a separate process, so a busy daemon (a sync
   * spawn, a slow pactl) can't make Claude think it was let go. It lets go by itself after about `maxMs`.
   * Returns the function that lets go.
   */
  holdKey?(id: string, key: string, everyMs: number, maxMs?: number): () => void;
  /** The session's text with its history, wrapped rows joined (tmux), and its width: for finding links. */
  history?(id: string): { text: string; cols: number } | null;
}
