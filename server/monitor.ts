// Box monitor ("task manager"): processes, each agent's process tree with summed CPU/RAM, GPU processes,
// containers, load, network and disk rates. Read-only, except one narrow action: stopping a process INSIDE an
// agent's own tree (a runaway test, a stuck server it started), never the agent's Claude itself, never anything
// owned by root, never containers. Linux only; elsewhere the lists are empty with a reason.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { TMUX_SOCKET } from './backend/tmux.ts';

const sh = (cmd: string, args: string[], timeout = 5000) => new Promise<string | null>((resolve) => {
  execFile(cmd, args, { timeout, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (e, out) => resolve(e ? null : out));
});

export interface Proc {
  pid: number; ppid: number; user: string; cpu: number; mem: number; rssKb: number; elapsedSec: number;
  state: string; name: string; command: string;
}

/** Every process, from ps (sorted by CPU). */
export async function processes(): Promise<Proc[]> {
  if (process.platform !== 'linux') return [];
  const out = await sh('ps', ['-eo', 'pid=,ppid=,user:32=,pcpu=,pmem=,rss=,etimes=,stat=,comm=,args=', '--sort=-pcpu']);
  if (!out) return [];
  const rows: Proc[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    rows.push({ pid: +m[1], ppid: +m[2], user: m[3], cpu: +m[4], mem: +m[5], rssKb: +m[6], elapsedSec: +m[7], state: m[8], name: m[9], command: m[10].slice(0, 400) });
  }
  return rows;
}

/** tmux pane pid of each agent (`ccc-<id>` sessions on CCC's tmux server, -L ccc unless CCC_TMUX_SOCKET says otherwise). */
async function panePids(): Promise<Map<string, number>> {
  const out = await sh('tmux', [...TMUX_SOCKET, 'list-panes', '-a', '-F', '#{session_name} #{pane_pid}']);
  const map = new Map<string, number>();
  for (const l of (out ?? '').split('\n')) {
    const m = /^ccc-([a-f0-9]+) (\d+)$/.exec(l.trim());
    if (m) map.set(m[1], +m[2]);
  }
  return map;
}

/** pid → all descendants (including itself). */
function tree(root: number, procs: Proc[]): Proc[] {
  const kids = new Map<number, Proc[]>();
  for (const p of procs) { const a = kids.get(p.ppid) ?? []; a.push(p); kids.set(p.ppid, a); }
  const out: Proc[] = [];
  const self = procs.find((p) => p.pid === root);
  if (self) out.push(self);
  const stack = [root];
  while (stack.length) {
    const pid = stack.pop()!;
    for (const k of kids.get(pid) ?? []) { out.push(k); stack.push(k.pid); }
  }
  return out;
}

export interface AgentUsage { agentId: string; panePid: number; cpu: number; rssKb: number; procs: Proc[] }

export async function agentUsage(procs: Proc[]): Promise<AgentUsage[]> {
  const panes = await panePids();
  return [...panes].map(([agentId, panePid]) => {
    const t = tree(panePid, procs);
    return { agentId, panePid, cpu: +t.reduce((s, p) => s + p.cpu, 0).toFixed(1), rssKb: t.reduce((s, p) => s + p.rssKb, 0), procs: t };
  });
}

export interface GpuProc { pid: number; name: string; usedMiB: number; container: string | null }

/** Compute processes on the GPUs, with the container they belong to when there is one. */
export async function gpuProcesses(containers: Container[]): Promise<GpuProc[]> {
  const out = await sh('nvidia-smi', ['--query-compute-apps=pid,process_name,used_memory', '--format=csv,noheader,nounits']);
  if (!out) return [];
  return out.split('\n').filter(Boolean).map((l) => {
    const [pid, name, mem] = l.split(',').map((x) => x.trim());
    let container: string | null = null;
    try {
      const cg = fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8');
      const id = /(?:docker[-/]|containerd[-/]|\/)([0-9a-f]{64})/.exec(cg)?.[1];
      if (id) container = containers.find((c) => id.startsWith(c.id) || c.id.startsWith(id.slice(0, 12)))?.name ?? id.slice(0, 12);
    } catch { /* not ours to read, or gone */ }
    return { pid: +pid, name, usedMiB: +mem, container };
  });
}

export interface Container { id: string; name: string; image: string; status: string; cpu: string | null; mem: string | null; memPct: string | null }

let dockerCache: { at: number; list: Container[]; reason: string | null } | null = null;
/** docker ps + docker stats (cached 10 s; docker stats is slow). Empty with a reason when docker isn't reachable. */
export async function containers(): Promise<{ list: Container[]; reason: string | null }> {
  if (dockerCache && Date.now() - dockerCache.at < 10_000) return dockerCache;
  const ps = await sh('docker', ['ps', '--no-trunc', '--format', '{{json .}}']);
  if (ps === null) { dockerCache = { at: Date.now(), list: [], reason: 'docker is not reachable for this user' }; return dockerCache; }
  const stats = await sh('docker', ['stats', '--no-stream', '--no-trunc', '--format', '{{json .}}'], 8000);
  const byId = new Map<string, any>();
  for (const l of (stats ?? '').split('\n').filter(Boolean)) { try { const j = JSON.parse(l); byId.set(String(j.ID).slice(0, 12), j); } catch { /* skip */ } }
  const list: Container[] = [];
  for (const l of ps.split('\n').filter(Boolean)) {
    try {
      const j = JSON.parse(l);
      const s = byId.get(String(j.ID).slice(0, 12));
      list.push({ id: String(j.ID).slice(0, 12), name: j.Names, image: j.Image, status: j.Status, cpu: s?.CPUPerc ?? null, mem: s?.MemUsage ?? null, memPct: s?.MemPerc ?? null });
    } catch { /* skip */ }
  }
  dockerCache = { at: Date.now(), list, reason: null };
  return dockerCache;
}

// ---- rates (network, disk) from /proc, computed between calls ----
let last: { at: number; rx: number; tx: number; rd: number; wr: number } | null = null;
function counters() {
  let rx = 0, tx = 0, rd = 0, wr = 0;
  try {
    for (const l of fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
      const m = /^\s*([^:]+):\s*(\d+)(?:\s+\d+){7}\s+(\d+)/.exec(l);
      if (m && m[1] !== 'lo' && !m[1].startsWith('veth') && !m[1].startsWith('docker') && !m[1].startsWith('br-')) { rx += +m[2]; tx += +m[3]; }
    }
    for (const l of fs.readFileSync('/proc/diskstats', 'utf8').split('\n')) {
      const f = l.trim().split(/\s+/);
      if (f.length > 10 && /^(sd[a-z]+|vd[a-z]+|nvme\d+n\d+|xvd[a-z]+)$/.test(f[2])) { rd += +f[5] * 512; wr += +f[9] * 512; }
    }
  } catch { /* not linux */ }
  return { rx, tx, rd, wr };
}

export function systemRates() {
  const now = Date.now(), c = counters();
  let rates = { netRxBps: 0, netTxBps: 0, diskReadBps: 0, diskWriteBps: 0 };
  if (last && now > last.at) {
    const dt = (now - last.at) / 1000;
    rates = { netRxBps: Math.max(0, (c.rx - last.rx) / dt), netTxBps: Math.max(0, (c.tx - last.tx) / dt), diskReadBps: Math.max(0, (c.rd - last.rd) / dt), diskWriteBps: Math.max(0, (c.wr - last.wr) / dt) };
  }
  last = { at: now, ...c };
  return { load: os.loadavg(), uptimeSec: Math.round(os.uptime()), cpus: os.cpus().length, memTotal: os.totalmem(), memFree: os.freemem(), ...rates };
}

export async function snapshot(agents: { id: string; name: string }[]) {
  if (process.platform !== 'linux') return { supported: false, reason: 'the monitor works on the Linux box', system: systemRates(), processes: [], agents: [], gpu: [], containers: { list: [], reason: 'Linux only' } };
  const procs = await processes();
  const [usage, ctr] = await Promise.all([agentUsage(procs), containers()]);
  const gpu = await gpuProcesses(ctr.list);
  const names = new Map(agents.map((a) => [a.id, a.name]));
  return {
    supported: true, system: systemRates(),
    processes: procs.slice(0, 200),
    topMemory: [...procs].sort((a, b) => b.rssKb - a.rssKb).slice(0, 5),
    agents: usage.map((u) => ({ ...u, name: names.get(u.agentId) ?? u.agentId })),
    gpu, containers: ctr,
  };
}

/**
 * Stop a process, only if it is a DESCENDANT of an agent's Claude (not Claude itself), not owned by root,
 * and owned by the user CCC runs as. SIGTERM first; SIGKILL if asked.
 */
export async function stopProcess(pid: number, force: boolean): Promise<{ agentId: string; name: string }> {
  if (process.platform !== 'linux') throw new Error('Linux only');
  const procs = await processes();
  const p = procs.find((x) => x.pid === pid);
  if (!p) throw new Error('no such process');
  if (p.user === 'root') throw new Error('processes owned by root are never stopped from CCC');
  if (p.user !== os.userInfo().username) throw new Error('only processes of the CCC user can be stopped');
  for (const u of await agentUsage(procs)) {
    if (u.panePid === pid) throw new Error("that is the agent's Claude itself; close or stop the agent instead");
    if (u.procs.some((x) => x.pid === pid)) {
      process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
      return { agentId: u.agentId, name: p.command.slice(0, 200) };
    }
  }
  throw new Error("only processes an agent started (inside its own process tree) can be stopped");
}
