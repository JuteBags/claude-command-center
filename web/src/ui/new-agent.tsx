// New agent, one sheet (docs/ui-proposal.md swap 5): say what it should do, check the folder and mode, start.
// The folder and mode are buttons on the sheet; each opens its picker in place (Back returns). Name and model have good
// defaults and sit behind a small "Edit". The sheet is a Base UI Drawer: swipe down, Esc or a tap outside closes it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, X } from 'lucide-react';
import { api, shortError } from '../api.ts';
import { dismissToast, useStore } from '../store.ts';
import { MODE_HINT, MODE_LABEL, type PermissionMode } from '../types.ts';
import { base, go, shortPath, suggestName } from '../util.ts';
import { Icon } from '../components/Icon.tsx';
import { Button } from '@/ui/button';
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from '@/ui/drawer';
import { Segmented } from '@/ui/segmented';

const MODELS: [string, string][] = [['', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];
const MODE_ICON: Record<PermissionMode, string> = { manual: 'shield', acceptEdits: 'edit', plan: 'files', auto: 'bolt', bypassPermissions: 'key' };
type Panel = 'main' | 'folder' | 'mode';
const PANEL_TITLE: Record<Panel, string> = { main: 'New agent', folder: 'Where should it work?', mode: 'How should it work?' };

const chip = 'h-11 min-w-0 gap-2 rounded-full border-white/10 bg-white/[.06] px-4 text-[15px] font-[560] text-foreground hover:bg-white/10 [&_svg]:text-muted-foreground';

export function NewAgent({ onClose }: { onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const cfg = useStore((s) => s.config);
  const skips = useStore((s) => s.bypassSkips);
  const taken = useMemo(() => new Set(agents.map((a) => a.name)), [agents]);
  const recent = useMemo(() => [...new Set([...agents].sort((a, b) => b.lastActive - a.lastActive).map((a) => a.cwd))].slice(0, 4), [agents]);
  const modes = cfg?.modes ?? (['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as PermissionMode[]);

  const [open, setOpen] = useState(true);
  const [panel, setPanel] = useState<Panel>('main');
  const [task, setTask] = useState('');
  const [cwd, setCwd] = useState(() => localStorage.getItem('ccc.lastCwd') || recent[0] || cfg?.workRoot || '');
  const [mode, setMode] = useState<PermissionMode>(() => (localStorage.getItem('ccc.lastMode') as PermissionMode) || cfg?.defaultMode || 'manual');
  const [model, setModel] = useState('');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [editing, setEditing] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [typing, setTyping] = useState(false);
  const [sure, setSure] = useState(false);
  const [mkdir, setMkdir] = useState(false);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { if (!nameTouched) setName(task.trim() ? suggestName(task, taken) : ''); }, [task, nameTouched, taken]);
  const finalName = name.trim() || suggestName(task || 'agent', taken);
  const nameBad = !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(finalName) || taken.has(finalName);
  const needSure = mode === 'bypassPermissions' && !sure;
  const canStart = !busy && !nameBad && !needSure && !!cwd;

  const create = async () => {
    if (!canStart) return;
    setBusy(true);
    try {
      const a = await api.create({ name: finalName, cwd: cwd || undefined, mode, model: model || null, prompt: task.trim() || undefined, mkdir: mkdir || undefined });
      try { localStorage.setItem('ccc.lastCwd', cwd); localStorage.setItem('ccc.lastMode', mode); } catch { /* ignore */ }
      setOpen(false);
      go(`agent/${a.id}`);
    } catch (e: any) {
      if (/does not exist/i.test(e?.message ?? '')) { setMissing(true); setPanel('main'); dismissToast(shortError(e.message)); } // the inline Create line says it now
      setBusy(false);
    }
  };
  const back = () => { if (browse || typing) { setBrowse(false); setTyping(false); } else setPanel('main'); };
  const pickFolder = (p: string) => { setCwd(p); setBrowse(false); setTyping(false); setMissing(false); setMkdir(false); setPanel('main'); };

  return (
    <Drawer open={open} onOpenChange={(o) => setOpen(o)} onOpenChangeComplete={(o) => { if (!o) onClose(); }}>
      <DrawerContent aria-label="New agent" initialFocus={taRef} className="new-sheet">
        <div className="flex shrink-0 items-center gap-1 pt-1 pr-2 pl-5">
          {panel !== 'main' ? (
            <Button variant="ghost" size="icon" className="-ml-3 size-11 rounded-[14px]" onClick={back} aria-label="Back"><ChevronLeft className="size-5" /></Button>
          ) : null}
          <DrawerTitle className="min-w-0 flex-1 truncate">{PANEL_TITLE[panel]}</DrawerTitle>
          <DrawerClose render={<Button variant="ghost" size="icon" className="size-11 rounded-[14px] text-muted-foreground" aria-label="Close" />}><X className="size-5" /></DrawerClose>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-5 pt-2 pb-3">
          {panel === 'main' ? (
            <>
              <DrawerDescription>What should it do? You can also leave this empty and talk to it once it starts. <button type="button" className="link-btn" onClick={() => { setOpen(false); setTimeout(() => window.dispatchEvent(new Event('ccc:adopt')), 380); }}>Or add an existing session</button></DrawerDescription>
              <textarea ref={taRef} className="new-task" rows={4} value={task} onChange={(e) => setTask(e.target.value)}
                placeholder="e.g. Fix the flaky invoice tests and tell me why they failed" aria-label="What should it do?"
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void create(); } }} />
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" className={chip} onClick={() => setPanel('folder')} aria-label={`Folder: ${cwd ? base(cwd) : 'none'}. Change`}>
                  <Icon name="folder" size={16} /><span className="truncate">{cwd ? base(cwd) : 'Pick a folder'}</span>
                </Button>
                <Button variant="outline" className={chip} onClick={() => setPanel('mode')} aria-label={`Mode: ${MODE_LABEL[mode]}. Change`}>
                  <Icon name={MODE_ICON[mode]} size={16} /><span className="truncate">{MODE_LABEL[mode]}</span>
                </Button>
              </div>
              {missing ? (
                <label className="check-line plain"><input type="checkbox" checked={mkdir} onChange={(e) => setMkdir(e.target.checked)} />{shortPath(cwd)} doesn’t exist yet. Create it.</label>
              ) : null}
              {mode === 'bypassPermissions' ? (
                <div className="bypass">
                  <p>Bypass skips your “ask first” rules{skips.length ? ` (${skips.length})` : ''}. Claude may still ask for some tools; deny rules always apply.</p>
                  <label className="check-line"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />I understand it will not ask me</label>
                </div>
              ) : null}
              <button type="button" className="wz-summary" onClick={() => setEditing(!editing)} aria-expanded={editing}>
                <span className="wz-pair"><span className="wz-k">Name</span><span className="wz-v trunc">{finalName}</span></span>
                <span className="wz-pair"><span className="wz-k">Model</span><span className="wz-v trunc">{MODELS.find(([v]) => v === model)?.[1]}</span></span>
                <span className="push wz-edit-label">{editing ? 'Done' : 'Edit'}</span>
              </button>
              {editing ? (
                <div className="wz-edit">
                  <label className="field"><span className="field-label">Name</span>
                    <input value={name} placeholder={finalName} onChange={(e) => { setName(e.target.value); setNameTouched(true); }} aria-invalid={nameBad} spellCheck={false} autoCapitalize="off" /></label>
                  {nameBad ? <p className="field-err">{taken.has(finalName) ? `“${finalName}” is taken.` : 'Letters, digits, . _ - only.'}</p> : null}
                  <div className="field"><span className="field-label">Model</span>
                    <Segmented label="Model" value={model} onChange={setModel} options={MODELS} /></div>
                </div>
              ) : nameBad ? <p className="field-err">{taken.has(finalName) ? `“${finalName}” is taken. Tap Edit to rename.` : 'Tap Edit to fix the name.'}</p> : null}
            </>
          ) : null}

          {panel === 'folder' ? (
            !browse && !typing ? (
              <div className="wz-options">
                {[...new Set([cwd, ...recent].filter(Boolean))].slice(0, 4).map((r) => (
                  <button type="button" key={r} className={`wz-option ${r === cwd ? 'on' : ''}`} onClick={() => pickFolder(r)}>
                    <Icon name="folder" size={20} />
                    <span className="wz-opt-text"><span className="wz-opt-title">{base(r)}</span><span className="faint small trunc">{shortPath(r)}</span></span>
                    {r === cwd ? <Icon name="check" size={18} /> : <Icon name="next" size={16} />}
                  </button>
                ))}
                <button type="button" className="wz-option ghost" onClick={() => setBrowse(true)}><Icon name="search" size={20} /><span className="wz-opt-title">Browse folders</span><Icon name="next" size={16} /></button>
                <button type="button" className="wz-option ghost" onClick={() => setTyping(true)}><Icon name="edit" size={20} /><span className="wz-opt-title">Type a path</span><Icon name="next" size={16} /></button>
              </div>
            ) : browse ? (
              <FolderPicker start={cwd || cfg?.workRoot || ''} onPick={pickFolder} onCancel={() => setBrowse(false)} />
            ) : (
              <TypePath initial={cwd} onPick={pickFolder} onCancel={() => setTyping(false)} />
            )
          ) : null}

          {panel === 'mode' ? (
            <div className="wz-options" role="radiogroup" aria-label="Permission mode">
              {modes.map((m) => (
                <button type="button" key={m} role="radio" aria-checked={mode === m} className={`wz-option mode m-${m} ${mode === m ? 'on' : ''}`}
                  onClick={() => { setMode(m); setSure(false); setPanel('main'); }}>
                  <Icon name={MODE_ICON[m]} size={20} />
                  <span className="wz-opt-text"><span className="wz-opt-title">{MODE_LABEL[m]}</span><span className="faint small">{MODE_HINT[m]}</span></span>
                  {mode === m ? <Icon name="check" size={18} /> : null}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {panel === 'main' ? (
          <div className="shrink-0 px-5 pt-1 pb-[calc(16px+var(--safe-b))]">
            <Button className="pearl h-12 w-full rounded-[16px] text-[16px] font-[680]" onClick={() => void create()} disabled={!canStart}>
              {busy ? <span className="spin" /> : null}Start agent
            </Button>
          </div>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}

export function TypePath({ initial, onPick, onCancel }: { initial: string; onPick: (p: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  return (
    <div className="wz-typepath">
      <input autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder="/home/me/work/project" aria-label="Folder path" spellCheck={false} autoCapitalize="off"
        onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { e.preventDefault(); onPick(v.trim()); } if (e.key === 'Escape') onCancel(); }} />
      <div className="actions"><button className="btn ghost" onClick={onCancel}>Back</button><button className="btn primary" disabled={!v.trim()} onClick={() => onPick(v.trim())}>Use this folder</button></div>
    </div>
  );
}

export function FolderPicker({ start, onPick, onCancel }: { start: string; onPick: (p: string) => void; onCancel: () => void }) {
  const [at, setAt] = useState<{ path: string; parent: string | null; dirs: string[] } | null>(null);
  const [err, setErr] = useState('');
  const load = async (p?: string) => { try { setErr(''); setAt(await api.fs(p)); } catch (e: any) { setErr(e?.message ?? 'Cannot read that folder'); } };
  useEffect(() => { void load(start || undefined); }, [start]);
  if (!at) return <div className="fs"><p className="faint small">{err || 'Loading…'}</p></div>;
  return (
    <div className="fs wz-fs">
      <div className="fs-head">
        {at.parent ? <button type="button" className="icon-btn" onClick={() => void load(at.parent!)} aria-label="Up one folder"><Icon name="back" size={16} /></button> : <button type="button" className="icon-btn" onClick={onCancel} aria-label="Back"><Icon name="x" size={16} /></button>}
        <span className="trunc fs-path">{shortPath(at.path)}</span>
        <button type="button" className="btn small primary" onClick={() => onPick(at.path)}>Use this</button>
      </div>
      {err ? <p className="field-err">{err}</p> : null}
      <div className="fs-list">
        {at.dirs.map((d) => (
          <button type="button" key={d} className="fs-item" onClick={() => void load(`${at.path.replace(/[\\/]$/, '')}${at.path.includes('\\') ? '\\' : '/'}${d}`)}>
            <Icon name="folder" size={16} />{d}<Icon name="next" size={14} className="push faint" />
          </button>
        ))}
        {!at.dirs.length ? <p className="faint small pad">No folders inside.</p> : null}
      </div>
    </div>
  );
}
