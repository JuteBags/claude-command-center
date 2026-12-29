// The top of Monitor (docs/ui-proposal.md swap 6): one number per card, a neutral bar, amber only past 80% and red
// past 95%, so colour is spent only near a limit. The bar is Base UI's Meter (a value within a known range, read out by
// screen readers as such). Every number the old meters and stat tiles showed is still here.
import { Meter } from '@base-ui/react/meter';
import { ChevronRight } from 'lucide-react';
import type { HostInfo } from '../types.ts';
import { bytes } from '../util.ts';
import { cn } from '@/ui/utils';
import { TilesSkeleton } from '@/ui/skeleton';

const tone = (p: number) => (p >= 95 ? 'hot' : p >= 80 ? 'warm' : '');
/** "71.0 GB" → ["71.0", "GB"]: the number big, its unit small. */
const split = (s: string): [string, string] => { const m = /^([\d.,]+)\s*(.*)$/.exec(s); return m ? [m[1], m[2]] : [s, '']; };

/** "NVIDIA RTX PRO 6000 Blackwell Server Edition" → "RTX PRO 6000": the model, without the family and edition words. */
const gpuName = (n: string) => n.replace(/^NVIDIA\s+/i, '').replace(/\s+(Blackwell|Ada Generation|Ada|Hopper|Ampere)\b/gi, '').replace(/\s+(Server|Workstation|Max-Q|Laptop GPU)(\s+Edition)?\b/gi, '').replace(/\s+Edition\b/gi, '').trim();

const tile = 'flex min-w-0 flex-col gap-1 rounded-[18px] bg-[rgba(30,32,36,.56)] px-4 pt-3 pb-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,.08)] ring-1 ring-white/[.05]';

function Tile({ label, value, unit, pct, sub, wide, rate, title }: { label: string; value: string; unit?: string; pct?: number; sub?: string; wide?: boolean; rate?: boolean; title?: string }) {
  const p = pct === undefined ? null : Math.max(0, Math.min(100, pct));
  const t = p === null ? '' : tone(p);
  return (
    <div className={cn(tile, wide && 'col-span-2')} title={title}>
      <span className="flex items-baseline justify-between gap-2 text-[13px] text-muted-foreground">
        <span className="min-w-0 break-words">{label}</span>
        {/* The corner % adds a fact on GB and load cards; on a card whose big number is already a %, it would repeat it. */}
        {p !== null && unit !== '%' ? <span className={cn('shrink-0 font-[560] tabular-nums', t === 'hot' ? 'text-bad' : t === 'warm' ? 'text-need' : '')}>{Math.round(p)}%</span> : null}
      </span>
      <span className={cn('leading-tight font-[680] tracking-[-0.02em] text-foreground tabular-nums', rate ? 'text-[20px] whitespace-nowrap' : 'text-[26px]')}>
        {value}{unit ? <span className="ml-1 text-[14px] font-[560] text-muted-foreground">{unit}</span> : null}
      </span>
      {p !== null ? (
        <Meter.Root value={p} aria-label={`${label}: ${Math.round(p)}%`} className="mt-1">
          <Meter.Track className="block h-1.5 overflow-hidden rounded-full bg-white/10">
            <Meter.Indicator className={cn('block h-full rounded-full transition-[width] duration-500 ease-ccc', t === 'hot' ? 'bg-bad' : t === 'warm' ? 'bg-need' : 'bg-white/45')} />
          </Meter.Track>
        </Meter.Root>
      ) : null}
      {sub ? <span className="line-clamp-2 text-[13px] leading-snug break-words text-muted-foreground tabular-nums">{sub}</span> : null}
    </div>
  );
}

export function HostTiles({ host, load, cpus, procs, fromAgents, net, io, onProcs, part = 'room' }: {
  host: HostInfo | null; load?: number; cpus?: number; procs?: number; fromAgents?: number;
  net?: { rx: string; tx: string }; io?: { r: string; w: string }; onProcs?: () => void;
  /** 'room': what can run out (processor, memory, GPU, disks). 'rest': load, processes, network, disk traffic. */
  part?: 'room' | 'rest';
}) {
  if (!host) return <TilesSkeleton />;
  const [mem, memU] = split(bytes(host.memUsed));
  const n = cpus ?? host.cpus;
  if (part === 'room') return (
    <div className="mt-3 grid grid-cols-2 gap-2.5 min-[900px]:grid-cols-3 max-[899px]:[&>*:last-child:nth-child(odd)]:col-span-2">
      <Tile label="Processor" value={String(Math.round(host.cpuPct))} unit="%" pct={host.cpuPct} sub={`${host.cpus} cores`} />
      <Tile label="Memory" value={mem} unit={memU} pct={(host.memUsed / host.memTotal) * 100} sub={`of ${bytes(host.memTotal)}`} />
      {host.gpus.map((g, i) => {
        const [v, u] = split(bytes(g.memUsed));
        const name = gpuName(g.name);
        return <Tile key={`g${i}`} label={host.gpus.length > 1 ? `GPU ${i + 1} memory` : 'GPU memory'} value={v} unit={u} pct={(g.memUsed / g.memTotal) * 100} sub={`${g.util}% busy · ${name}`} title={g.name} />;
      })}
      {host.disks.map((d) => {
        const [v, u] = split(bytes(d.total - d.free));
        return <Tile key={d.path} label={`Disk ${d.path}`} value={v} unit={u} pct={((d.total - d.free) / d.total) * 100} sub={`${bytes(d.free)} free of ${bytes(d.total)}`.replace(/^([\d.]+) (\w+) free of ([\d.]+) \2$/, '$1 of $3 $2 free')} />;
      })}
    </div>
  );
  return (
    <div className="grid grid-cols-2 gap-2.5">
      {load !== undefined ? <Tile wide label="Load" value={load.toFixed(2)} pct={(load / n) * 100} sub={`of ${n} cores`} /> : null}
      {procs !== undefined ? (
        <button type="button" onClick={onProcs} className={cn(tile, 'col-span-2 flex-row items-center gap-3 text-left transition-transform duration-150 active:scale-[.98]')} aria-label={`Processes: ${procs}, ${fromAgents ?? 0} from agents. Show them`}>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[15px] font-[560] text-foreground">Processes</span>
            <span className="text-[13px] text-muted-foreground">{fromAgents ?? 0} from agents</span>
          </span>
          <span className="text-[22px] font-[680] tabular-nums text-foreground">{procs}</span>
          <ChevronRight className="size-5 text-muted-foreground" aria-hidden />
        </button>
      ) : null}
      {net ? <Tile rate label="Network" value={`↓ ${net.rx}`} sub={`↑ ${net.tx}`} /> : null}
      {io ? <Tile rate label="Disk I/O" value={`R ${io.r}`} sub={`W ${io.w}`} /> : null}
    </div>
  );
}
