// The process registry (#procs, proposal-process-manager.md §1 and §5): dev servers and other listeners that agents
// start are RECORDED, so they stay visible (and their previews stay open) after the agent sleeps.
//
// - Found by the sweep: a TCP listener whose pid is inside an awake agent's process tree (never Claude itself, never
//   CCC's own ports). Recorded once with its pid AND its start time (/proc/<pid>/stat field 22): a pid can be reused,
//   the pair can't. Kept in the DB, independent of the agent.
// - Every sweep reads /proc for each running record: still the same process (uptime, RAM) or gone (exited at …).
//   CCC didn't start these processes, so it can't learn an exit code: "exited", never "exited with code N".
// - Kill: the owner (or the agent that started it) stops it by its exact pid, after checking the pid still is that
//   process, is CCC's user's, and isn't CCC or a Claude. SIGTERM, then SIGKILL after 5 s. Never a process group,
//   never a pattern.
// - Notes: when a recorded process is killed or exits, its agent gets a note. The note never wakes the agent or starts
//   a turn: it is saved, shown in the agent's chat as "queued", and typed in with the next message the agent gets
//   (AgentManager.withNotes), under "While you were asleep:".
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import type { Store, NoteRow } from './db.ts';
import { HttpError } from './agents.ts';
import { isClaude, listeners as scanListeners, type Listener } from './previews.ts';

export interface ProcRec {
  id: string;
  agentId: string | null;
  pid: number;
  /** /proc/<pid>/stat field 22, clock ticks after boot: with the pid, identifies this process for good. */
  startTicks: number;
  /** Wall-clock start (ms). */
  startedAt: number;
  command: string;
  cwd: string | null;
  ports: number[];
  name: string;
  firstSeen: number;
  lastSeen: number;
  status: 'running' | 'exited' | 'killed';
  endedAt: number | null;
  /** Who stopped it ("the owner from Monitor", an agent's name…), or null when it exited on its own. */
  endedBy: string | null;
  rssKb: number;
}

export interface ProcStat { startTicks: number; uid: number; rssKb: number; command: string; cwd: string | null }

export interface ProcDeps {
  /** Running agents. */
  agents: () => { id: string; name: string; running: boolean }[];
  /** agentId → pids in its tree, for awake agents; and the pane (shell) pids, which are never killable. */
  trees: () => Promise<{ trees: Map<string, Set<number>>; panes: Set<number> }>;
  /** Ports never recorded (CCC's own). */
  ownPorts: () => number[];
  audit: (actor: string, action: string, target: string | null, detail: unknown) => void;
  // Test hooks.
  listeners?: () => Listener[];
  stat?: (pid: number) => ProcStat | null;
  kill?: (pid: number, sig: NodeJS.Signals) => void;
  isClaude?: (pid: number) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const TICKS = 100; // USER_HZ on Linux
/** Stopped records kept per agent in Monitor (newest first); older ones are forgotten. */
export const STOPPED_PER_AGENT = 6;
let bootMs: number | null = null;
function bootTime(): number {
  if (bootMs !== null) return bootMs;
  try { const m = /btime (\d+)/.exec(fs.readFileSync('/proc/stat', 'utf8')); bootMs = m ? +m[1] * 1000 : Date.now() - os.uptime() * 1000; }
  catch { bootMs = Date.now() - os.uptime() * 1000; }
  return bootMs;
}

/** What /proc says about a pid now, or null when it's gone (or not readable). */
export function procStat(pid: number): ProcStat | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The command name can hold spaces and parentheses: fields start after the LAST ')'.
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const startTicks = Number(f[19]);
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const uid = Number(/^Uid:\s+(\d+)/m.exec(status)?.[1] ?? -1);
    const rssKb = Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0);
    const state = /^State:\s+(\S)/m.exec(status)?.[1];
    if (state === 'Z' || state === 'X') return null; // a zombie has exited
    let command = '';
    try { command = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' '); } catch { /* none */ }
    let cwd: string | null = null;
    try { cwd = fs.readlinkSync(`/proc/${pid}/cwd`); } catch { /* not ours */ }
    return { startTicks, uid, rssKb, command: command.slice(0, 1000), cwd };
  } catch { return null; }
}

/** "18:05 IST": the owner's clock. */
export function clock(t: number): string {
  const tz = process.env.CCC_TZ || 'Asia/Kolkata';
  const s = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(t);
  return tz === 'Asia/Kolkata' ? `${s} IST` : s;
}

/** A short name for a process: "vite :5173", "python panel_app2.py :8790". */
export function nameFor(command: string, ports: number[]): string {
  const parts = command.split(/\s+/).filter(Boolean);
  const base = (x: string) => x.split('/').pop() ?? x;
  let head = base(parts[0] ?? 'process');
  // node …/vite/bin/vite.js → vite; python script.py → python script.py
  const script = parts.slice(1).find((x) => !x.startsWith('-'));
  if (/^(node|bun|deno)$/.test(head) && script) head = base(script).replace(/\.(m?js|cjs|ts)$/, '').replace(/^(vite|next|astro)-?.*/, '$1');
  else if (/^python[\d.]*$/.test(head) && parts.includes('-m')) head = `python -m ${parts[parts.indexOf('-m') + 1] ?? ''}`;
  else if (/^python[\d.]*$/.test(head) && script) head = `python ${base(script)}`;
  return `${head}${ports.length ? ` :${ports[0]}` : ''}`.slice(0, 60);
}

const sameProc = (s: ProcStat | null, r: ProcRec) => !!s && s.startTicks === r.startTicks;

export class Procs extends EventEmitter {
  private store: Store;
  private deps: ProcDeps;
  private list: ProcRec[] = [];
  private timer: NodeJS.Timeout | null = null;
  /** Records CCC is killing right now: their end is not "exited on its own". */
  private killing = new Set<string>();

  constructor(store: Store, deps: ProcDeps) {
    super();
    this.store = store; this.deps = deps;
    this.list = (store.procRows() as ProcRec[]).filter((r) => r && typeof r.pid === 'number');
  }

  private now() { return this.deps.now?.() ?? Date.now(); }
  private stat(pid: number) { return (this.deps.stat ?? procStat)(pid); }
  private save(r: ProcRec) { this.store.saveProc(r.id, r); }

  start() { const t = setInterval(() => void this.sweep(), 15_000); t.unref(); this.timer = t; void this.sweep(); }
  stop() { if (this.timer) clearInterval(this.timer); }

  all(): ProcRec[] { return this.list; }
  get(id: string): ProcRec | undefined { return this.list.find((r) => r.id === id); }
  /** The running record serving a port, if any. */
  byPort(port: number): ProcRec | undefined { return this.list.find((r) => r.status === 'running' && r.ports.includes(port)); }
  /** Is this record still the very process it was (same pid, same start)? */
  alive(r: ProcRec): boolean { return r.status === 'running' && sameProc(this.stat(r.pid), r); }

  /** Record listeners in awake agents' trees; check every running record against /proc. */
  async sweep(): Promise<void> {
    let changed = false;
    const now = this.now();
    const ls = (this.deps.listeners ?? scanListeners)();
    let trees = new Map<string, Set<number>>();
    try { trees = (await this.deps.trees()).trees; } catch { /* no tmux: nothing new */ }
    const own = new Set(this.deps.ownPorts());
    const claude = this.deps.isClaude ?? isClaude;
    // 1. New listeners in an agent's tree.
    const byPid = new Map<number, number[]>();
    for (const l of ls) if (l.pid !== null && !own.has(l.port)) byPid.set(l.pid, [...new Set([...(byPid.get(l.pid) ?? []), l.port])].sort((a, b) => a - b));
    for (const [pid, ports] of byPid) {
      const agentId = [...trees].find(([, pids]) => pids.has(pid))?.[0];
      if (!agentId || claude(pid)) continue;
      const st = this.stat(pid);
      if (!st) continue;
      const rec = this.list.find((r) => r.pid === pid && r.startTicks === st.startTicks);
      if (rec) {
        if (rec.ports.join() !== ports.join()) { rec.ports = ports; changed = true; this.save(rec); }
        rec.lastSeen = now;
        continue;
      }
      const r: ProcRec = {
        id: crypto.randomBytes(5).toString('hex'), agentId, pid, startTicks: st.startTicks,
        startedAt: Math.round(bootTime() + (st.startTicks / TICKS) * 1000), command: st.command, cwd: st.cwd, ports,
        name: nameFor(st.command, ports), firstSeen: now, lastSeen: now, status: 'running', endedAt: null, endedBy: null, rssKb: st.rssKb,
      };
      this.list.unshift(r); this.save(r); changed = true;
      this.deps.audit('system', 'proc-recorded', agentId, { id: r.id, pid, ports, command: r.command.slice(0, 200) });
    }
    // 2. Every running record: still there?
    for (const r of this.list) {
      if (r.status !== 'running' || this.killing.has(r.id)) continue;
      const st = this.stat(r.pid);
      if (sameProc(st, r)) {
        const p = ls.filter((l) => l.pid === r.pid).map((l) => l.port);
        if (Math.abs(st!.rssKb - r.rssKb) > 1024) { r.rssKb = st!.rssKb; this.save(r); changed = true; }
        if (p.length) r.lastSeen = now;
        continue;
      }
      r.status = 'exited'; r.endedAt = now; r.endedBy = null; this.save(r); changed = true;
      this.note(r, `${this.describe(r)} exited at ${clock(now)} (CCC didn't stop it).`);
      this.deps.audit('system', 'proc-exited', r.agentId, { id: r.id, pid: r.pid });
    }
    // 3. Forget stopped ones after a week, keep only each agent's last few, and keep the list short.
    const weekAgo = now - 7 * 86400_000;
    const recent = new Set<ProcRec>(), seen = new Map<string, number>();
    for (const r of this.list.filter((x) => x.status !== 'running').sort((a, b) => (b.endedAt ?? now) - (a.endedAt ?? now))) {
      const k = r.agentId ?? '', n = seen.get(k) ?? 0;
      if (n < STOPPED_PER_AGENT) recent.add(r);
      seen.set(k, n + 1);
    }
    const keep = this.list.filter((r, i) => (r.status === 'running' || ((r.endedAt ?? now) > weekAgo && recent.has(r))) && i < 300);
    if (keep.length !== this.list.length) { for (const r of this.list) if (!keep.includes(r)) this.store.deleteProc(r.id); this.list = keep; changed = true; }
    this.store.pruneNotes(now - 7 * 86400_000);
    if (changed) this.emit('changed');
  }

  /** "HX panel (`python panel_app2.py --port 8790`, pid 1658936)". */
  describe(r: ProcRec): string { return `${r.name} (\`${r.command.slice(0, 160)}\`, pid ${r.pid})`; }

  /**
   * Stop a recorded process. `actor`: "owner" or the name of the agent asking (CCC_AGENT from the CLI); an agent may
   * only stop what it started. `from`: where it was done ("Monitor", "the CLI"…), for the note.
   */
  async kill(idOrPort: string, actor: string, from: string): Promise<{ rec: ProcRec; signal: 'SIGTERM' | 'SIGKILL' }> {
    const r = this.get(idOrPort) ?? (/^\d+$/.test(idOrPort) ? this.byPort(Number(idOrPort)) : undefined);
    if (!r) throw new HttpError(404, `no recorded process ${idOrPort}`);
    if (r.status !== 'running') throw new HttpError(409, `${r.name} is already stopped`);
    if (actor !== 'owner') {
      const owner = this.deps.agents().find((a) => a.id === r.agentId)?.name;
      if (!owner || owner !== actor) throw new HttpError(403, `only the owner or the agent that started it (${owner ?? 'none'}) can stop ${r.name}`);
    }
    const st = this.stat(r.pid);
    if (!sameProc(st, r)) { await this.sweep(); throw new HttpError(409, `${r.name} has already exited`); }
    const myUid = process.getuid?.() ?? -1;
    if (st!.uid !== myUid || st!.uid === 0) throw new HttpError(403, 'only processes of the CCC user are stopped from CCC');
    if (r.pid === process.pid || r.pid <= 1) throw new HttpError(403, 'that is CCC itself');
    if ((this.deps.isClaude ?? isClaude)(r.pid)) throw new HttpError(403, "that is an agent's Claude: put the agent to sleep instead");
    try { if ((await this.deps.trees()).panes.has(r.pid)) throw new HttpError(403, "that is an agent's terminal"); } catch (e) { if (e instanceof HttpError) throw e; }
    const kill = this.deps.kill ?? ((pid, sig) => process.kill(pid, sig));
    const sleep = this.deps.sleep ?? ((ms) => new Promise((z) => setTimeout(z, ms)));
    this.killing.add(r.id);
    let signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM';
    try {
      kill(r.pid, 'SIGTERM');
      for (let i = 0; i < 25 && sameProc(this.stat(r.pid), r); i++) await sleep(200);
      if (sameProc(this.stat(r.pid), r)) {
        signal = 'SIGKILL';
        kill(r.pid, 'SIGKILL');
        for (let i = 0; i < 10 && sameProc(this.stat(r.pid), r); i++) await sleep(100);
      }
      if (sameProc(this.stat(r.pid), r)) throw new HttpError(500, `${r.name} is still running after SIGKILL`);
    } catch (e: any) {
      this.killing.delete(r.id);
      if (e instanceof HttpError) throw e;
      if (e?.code === 'ESRCH') { /* it went by itself between the check and the signal */ }
      else throw new HttpError(500, `couldn't stop ${r.name}: ${e?.message ?? e}`);
    }
    const now = this.now();
    const by = actor === 'owner' ? 'the owner' : actor;
    r.status = 'killed'; r.endedAt = now; r.endedBy = `${by} from ${from}`;
    this.save(r);
    this.killing.delete(r.id);
    this.note(r, `${this.describe(r)} was stopped by ${by} from ${from} at ${clock(now)}.`);
    this.deps.audit(actor, 'proc-kill', r.agentId, { id: r.id, pid: r.pid, signal, from });
    this.emit('changed');
    this.emit('killed', r);
    return { rec: r, signal };
  }

  /** Leave a note for the agent that started it (never wakes it). */
  private note(r: ProcRec, text: string) { if (r.agentId) this.noteFor(r.agentId, text); }
  /** A note for an agent (also: the owner's answer to its request to make a preview public). */
  noteFor(agentId: string, text: string) {
    const asleep = !this.deps.agents().find((a) => a.id === agentId)?.running;
    const n: NoteRow = { id: crypto.randomBytes(6).toString('hex'), agent_id: agentId, text, created_at: this.now(), asleep: asleep ? 1 : 0, delivered_at: null };
    this.store.addNote(n);
    this.emit('note', agentId);
  }

  /** For the API and the UI: records with their agent's name and current uptime. */
  view(agentId?: string | null) {
    const names = new Map(this.deps.agents().map((a) => [a.id, a.name]));
    const now = this.now();
    return this.list
      .filter((r) => !agentId || r.agentId === agentId)
      .map((r) => ({ ...r, agentName: r.agentId ? names.get(r.agentId) ?? null : null, uptimeSec: r.status === 'running' ? Math.max(0, Math.round((now - r.startedAt) / 1000)) : null }));
  }
}

/**
 * The block typed in front of an agent's next message: its undelivered notes. Pure, for tests: returns the new text
 * and the notes it used (the caller marks them delivered once the text is really typed).
 */
export function withNotesText(text: string, pending: NoteRow[]): { text: string; used: NoteRow[] } {
  if (!pending.length || text.trimStart().startsWith('/')) return { text, used: [] }; // a slash command stays a command
  const head = pending.some((n) => n.asleep) ? 'While you were asleep:' : 'Since your last message:';
  const block = `${head}\n${pending.map((n) => `- ${n.text}`).join('\n')}`;
  return { text: `${block}\n\n${text}`, used: pending };
}
