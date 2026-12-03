// Box awareness: CPU, memory, disks, GPU (nvidia-smi if present) and configured health URLs.
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import type { Config } from './config.ts';

export interface HostInfo {
  label: string;
  /** The machine's own name (the label is the short one the owner picked; this is shown in the details). */
  hostname: string;
  /** The OS in short, e.g. "Linux 6.8". */
  os: string;
  platform: string;
  cpuPct: number;
  cpus: number;
  memUsed: number;
  memTotal: number;
  disks: { path: string; free: number; total: number }[];
  gpus: { name: string; memUsed: number; memTotal: number; util: number }[];
  health: { name: string; ok: boolean; ms: number }[];
  uptime: number;
}

let lastCpu = os.cpus().map((c) => c.times);
function cpuPct(): number {
  const now = os.cpus().map((c) => c.times);
  let idle = 0, total = 0;
  now.forEach((t, i) => {
    const p = lastCpu[i] ?? t;
    const d = (k: keyof typeof t) => t[k] - p[k];
    const tot = d('user') + d('nice') + d('sys') + d('idle') + d('irq');
    total += tot; idle += d('idle');
  });
  lastCpu = now;
  return total > 0 ? Math.round(((total - idle) / total) * 100) : 0;
}

function gpus(): Promise<HostInfo['gpus']> {
  return new Promise((resolve) => {
    execFile('nvidia-smi', ['--query-gpu=name,memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'], { timeout: 3000 }, (err, out) => {
      if (err) return resolve([]);
      resolve(out.trim().split('\n').filter(Boolean).map((l) => {
        const [name, used, total, util] = l.split(',').map((s) => s.trim());
        return { name, memUsed: Number(used) * 1024 * 1024, memTotal: Number(total) * 1024 * 1024, util: Number(util) };
      }));
    });
  });
}

async function health(cfg: Config): Promise<HostInfo['health']> {
  return Promise.all(cfg.health.map(async (h) => {
    const t = Date.now();
    try {
      const r = await fetch(h.url, { signal: AbortSignal.timeout(2500) });
      return { name: h.name, ok: r.ok, ms: Date.now() - t };
    } catch { return { name: h.name, ok: false, ms: Date.now() - t }; }
  }));
}

let gpuAvailable: boolean | null = null;

export function shortOs(): string {
  const name = ({ linux: 'Linux', darwin: 'macOS', win32: 'Windows' } as Record<string, string>)[os.platform()] ?? os.type();
  const ver = os.platform() === 'darwin' ? os.release() : os.release().split(/[.-]/).slice(0, 2).join('.');
  return os.platform() === 'darwin' ? name : `${name} ${ver}`;
}

export async function hostInfo(cfg: Config): Promise<HostInfo> {
  const disks = cfg.disks.flatMap((p) => {
    try { const s = fs.statfsSync(p); return [{ path: p, free: s.bavail * s.bsize, total: s.blocks * s.bsize }]; } catch { return []; }
  });
  let g: HostInfo['gpus'] = [];
  if (cfg.gpu === true || (cfg.gpu === 'auto' && gpuAvailable !== false)) {
    g = await gpus();
    if (cfg.gpu === 'auto' && gpuAvailable === null) gpuAvailable = g.length > 0;
  }
  return {
    label: cfg.hostLabel,
    hostname: os.hostname(),
    os: shortOs(),
    platform: `${os.platform()} ${os.release()}`,
    cpuPct: cpuPct(),
    cpus: os.cpus().length,
    memUsed: os.totalmem() - os.freemem(),
    memTotal: os.totalmem(),
    disks,
    gpus: g,
    health: await health(cfg),
    uptime: os.uptime(),
  };
}
