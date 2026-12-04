// Add an existing Claude session as an agent: pick its folder, paste its session id (the .jsonl file's name, or the
// whole path), name it. It arrives asleep; opening it resumes the conversation with its full history.
// The server's error text says exactly what to fix (expected transcript path, name taken…), so it's shown as-is.
import { useMemo, useRef, useState } from 'react';
import { ChevronLeft, X } from 'lucide-react';
import { api } from '../api.ts';
import { dismissToast, useStore } from '../store.ts';
import { base, go, shortPath } from '../util.ts';
import { Icon } from '../components/Icon.tsx';
import { Button } from '@/ui/button';
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from '@/ui/drawer';
import { FolderPicker, TypePath } from '@/ui/new-agent';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const chip = 'h-11 min-w-0 gap-2 rounded-full border-white/10 bg-white/[.06] px-4 text-[15px] font-[560] text-foreground hover:bg-white/10 [&_svg]:text-muted-foreground';
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'session';

export function AdoptSession({ onClose }: { onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const cfg = useStore((s) => s.config);
  const taken = useMemo(() => new Set(agents.map((a) => a.name)), [agents]);
  const [open, setOpen] = useState(true);
  const [panel, setPanel] = useState<'main' | 'folder'>('main');
  const [browse, setBrowse] = useState(true);
  const [cwd, setCwd] = useState(() => localStorage.getItem('ccc.lastCwd') || cfg?.workRoot || '');
  const [raw, setRaw] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const idRef = useRef<HTMLInputElement>(null);

  const sessionId = UUID.exec(raw)?.[0] ?? '';
  const suggested = (() => { let n = slug(base(cwd)); let i = 2; const b = n; while (taken.has(n)) n = `${b}-${i++}`; return n; })();
  const finalName = name.trim() || suggested;
  const nameBad = !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(finalName);

  const add = async () => {
    if (busy || !sessionId || !cwd || nameBad) return;
    setBusy(true); setErr('');
    try {
      const a = await api.adopt({ name: finalName, cwd, sessionId });
      setOpen(false);
      go(`agent/${a.id}`);
    } catch (e: any) {
      const m = String(e?.message ?? 'Couldn’t add it');
      setErr(m); dismissToast?.(m);
    } finally { setBusy(false); }
  };
  const pickFolder = (p: string) => { setCwd(p); setPanel('main'); setErr(''); };

  return (
    <Drawer open={open} onOpenChange={(o) => setOpen(o)} onOpenChangeComplete={(o) => { if (!o) onClose(); }}>
      <DrawerContent aria-label="Add an existing session" initialFocus={idRef} className="new-sheet">
        <div className="flex shrink-0 items-center gap-1 pt-1 pr-2 pl-5">
          {panel !== 'main' ? (
            <Button variant="ghost" size="icon" className="-ml-3 size-11 rounded-[14px]" onClick={() => setPanel('main')} aria-label="Back"><ChevronLeft className="size-5" /></Button>
          ) : null}
          <DrawerTitle className="min-w-0 flex-1 truncate">{panel === 'main' ? 'Add an existing session' : 'Which folder was it in?'}</DrawerTitle>
          <DrawerClose render={<Button variant="ghost" size="icon" className="size-11 rounded-[14px] text-muted-foreground" aria-label="Close" />}><X className="size-5" /></DrawerClose>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-5 pt-2 pb-3">
          {panel === 'main' ? (
            <>
              <DrawerDescription>Bring a Claude Code session you started elsewhere into CCC, with its whole conversation.</DrawerDescription>

              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-[560] text-muted-foreground">Session id</span>
                <input ref={idRef} value={raw} onChange={(e) => { setRaw(e.target.value); setErr(''); }} spellCheck={false} autoCapitalize="off" autoComplete="off"
                  placeholder="e.g. 7f3e2a1b-…  or paste the .jsonl path" aria-invalid={!!raw && !sessionId}
                  className="h-12 rounded-[14px] bg-white/[.06] px-4 font-mono text-[16px] text-foreground ring-1 ring-white/10 outline-none placeholder:font-sans placeholder:text-[15px] placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring" />
                <span className="text-[13px] text-muted-foreground">
                  {raw && !sessionId ? 'That doesn’t contain a session id (a uuid like 7f3e2a1b-0c4d-…).'
                    : sessionId && sessionId !== raw.trim() ? <>Found <span className="font-mono text-foreground">{sessionId}</span></>
                    : <>It’s the name of the session’s <span className="font-mono">.jsonl</span> file in <span className="font-mono">~/.claude/projects/…</span> (also shown by <span className="font-mono">/status</span>).</>}
                </span>
              </label>

              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] font-[560] text-muted-foreground">Folder it ran in</span>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" className={chip} onClick={() => { setBrowse(true); setPanel('folder'); }} aria-label={`Folder: ${cwd ? shortPath(cwd) : 'none'}. Change`}>
                    <Icon name="folder" size={16} /><span className="truncate">{cwd ? shortPath(cwd) : 'Pick a folder'}</span>
                  </Button>
                </div>
              </div>

              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-[560] text-muted-foreground">Name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder={suggested} spellCheck={false} autoCapitalize="off" aria-invalid={nameBad}
                  className="h-12 rounded-[14px] bg-white/[.06] px-4 text-[16px] text-foreground ring-1 ring-white/10 outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring" />
                {nameBad ? <span className="text-[13px] text-[color-mix(in_oklab,var(--bad)_55%,white)]">Letters, digits, . _ - only.</span> : null}
              </label>
            </>
          ) : browse ? (
            <FolderPicker start={cwd || cfg?.workRoot || ''} onPick={pickFolder} onCancel={() => setBrowse(false)} />
          ) : (
            <TypePath initial={cwd} onPick={pickFolder} onCancel={() => setBrowse(true)} />
          )}
        </div>

        {panel === 'main' ? (
          <div className="flex shrink-0 flex-col gap-2 px-5 pt-2 pb-[calc(16px+env(safe-area-inset-bottom))]">
            {err ? <p role="alert" className="m-0 text-[14px] leading-snug whitespace-pre-wrap text-[color-mix(in_oklab,var(--bad)_55%,white)]">{err}</p> : null}
            <Button className="h-[52px] rounded-full text-[16px]" disabled={busy || !sessionId || !cwd || nameBad} onClick={() => void add()}>
              {busy ? <span className="spin" /> : null}Add session
            </Button>
            <p className="m-0 text-center text-[13px] text-muted-foreground">It arrives asleep. Open it to carry on where it left off.</p>
          </div>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}
