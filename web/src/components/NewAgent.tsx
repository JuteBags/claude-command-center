// Dispatch: one box for what it should do; the name, folder and mode follow with good defaults.
// Enter in the task makes it and stays; Ctrl/⌘+Enter makes it and opens it.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import { useStore } from '../store.ts';
import { MODE_HINT, MODE_LABEL, type PermissionMode } from '../types.ts';
import { base, go, shortPath, suggestName } from '../util.ts';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';

const MODELS = [['', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];

export function NewAgent({ onClose }: { onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const cfg = useStore((s) => s.config);
  const skips = useStore((s) => s.bypassSkips);
  const taken = useMemo(() => new Set(agents.map((a) => a.name)), [agents]);
  const recent = useMemo(() => [...new Set([...agents].sort((a, b) => b.lastActive - a.lastActive).map((a) => a.cwd))].slice(0, 5), [agents]);

  const [task, setTask] = useState('');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [cwd, setCwd] = useState(() => localStorage.getItem('ccc.lastCwd') || recent[0] || cfg?.workRoot || '');
  const [mode, setMode] = useState<PermissionMode>(() => (localStorage.getItem('ccc.lastMode') as PermissionMode) || cfg?.defaultMode || 'manual');
  const [model, setModel] = useState('');
  const [browse, setBrowse] = useState(false);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [mkdir, setMkdir] = useState(false);
  const [missing, setMissing] = useState(false);

  useEffect(() => { if (!nameTouched) setName(task.trim() ? suggestName(task, taken) : ''); }, [task, nameTouched, taken]);
  const modes = cfg?.modes ?? (['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as PermissionMode[]);
  const finalName = name.trim() || suggestName(task || 'agent', taken);
  const nameBad = !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(finalName) || taken.has(finalName);
  const needSure = mode === 'bypassPermissions' && !sure;

  const create = async (openIt: boolean) => {
    if (busy || nameBad || needSure) return;
    setBusy(true);
    try {
      const a = await api.create({ name: finalName, cwd: cwd || undefined, mode, model: model || null, prompt: task.trim() || undefined, mkdir: mkdir || undefined });
      try { localStorage.setItem('ccc.lastCwd', cwd); localStorage.setItem('ccc.lastMode', mode); } catch { /* ignore */ }
      onClose();
      if (openIt) go(`agent/${a.id}`);
    } catch (e: any) { if (/does not exist/i.test(e?.message ?? '')) setMissing(true); setBusy(false); }
  };

  return (
    <Sheet title="New agent" onClose={onClose} wide>
      <form className="form new-agent" onSubmit={(e) => { e.preventDefault(); void create(true); }}>
        <textarea autoFocus rows={3} value={task} onChange={(e) => setTask(e.target.value)} placeholder="What should it do?" aria-label="What should it do?"
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void create(true); } }} />

        <div className="field">
          <span className="field-label">Folder</span>
          <button type="button" className="picker" onClick={() => setBrowse(!browse)} aria-expanded={browse}>
            <Icon name="folder" size={16} /><span className="trunc">{cwd ? shortPath(cwd) : 'Choose a folder'}</span><Icon name={browse ? 'up' : 'down'} size={15} />
          </button>
          {!browse && recent.length ? (
            <div className="chips">{recent.filter((r) => r !== cwd).slice(0, 4).map((r) => <button type="button" key={r} className="chip" onClick={() => setCwd(r)}>{base(r)}</button>)}</div>
          ) : null}
          {browse ? <FolderPicker start={cwd || cfg?.workRoot || ''} onPick={(p) => { setCwd(p); setBrowse(false); setMissing(false); }} /> : null}
          {missing ? (
            <label className="check-line plain"><input type="checkbox" checked={mkdir} onChange={(e) => setMkdir(e.target.checked)} />This folder doesn’t exist yet. Create it.</label>
          ) : null}
        </div>

        <button type="button" className="summary-line" onClick={() => setMore(!more)} aria-expanded={more || nameBad || mode === 'bypassPermissions'}>
          <span className="trunc">{finalName}</span><span className="faint">·</span>
          <span className={`mode-chip m-${mode}`}>{MODE_LABEL[mode]}</span><span className="faint">·</span>
          <span className="muted">{MODELS.find(([v]) => v === model)?.[1]} model</span>
          <span className="push faint small">{more ? 'Hide' : 'Change'}</span>
        </button>

        {more || nameBad || mode === 'bypassPermissions' ? (<>
        <div className="field-row">
          <label className="field grow">
            <span className="field-label">Name</span>
            <input value={name} placeholder={finalName} onChange={(e) => { setName(e.target.value); setNameTouched(true); }} aria-invalid={nameBad} spellCheck={false} autoCapitalize="off" />
          </label>
        </div>
        {nameBad && finalName ? <p className="field-err">{taken.has(finalName) ? `“${finalName}” is taken.` : 'Letters, digits, . _ - only.'}</p> : null}

        <div className="field">
          <span className="field-label">Mode</span>
          <div className="seg modes" role="radiogroup" aria-label="Permission mode">
            {modes.map((m) => (
              <button type="button" key={m} role="radio" aria-checked={mode === m} className={`m-${m}`} onClick={() => { setMode(m); setSure(false); }}>{MODE_LABEL[m]}</button>
            ))}
          </div>
          <p className="field-hint">{MODE_HINT[mode]}</p>
          {mode === 'bypassPermissions' ? (
            <div className="bypass">
              <p>Bypass skips your “ask first” rules. Claude may still ask for some tools (those reach you here); deny rules always apply.</p>
              {skips.length ? (<><p className="faint">Skipped:</p><ul>{skips.slice(0, 8).map((r) => <li key={r}><code>{r}</code></li>)}</ul>{skips.length > 8 ? <p className="faint small">and {skips.length - 8} more</p> : null}</>) : null}
              <label className="check-line"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />I understand it will not ask me</label>
            </div>
          ) : null}
        </div>

        <div className="field">
          <span className="field-label">Model</span>
          <div className="seg" role="radiogroup" aria-label="Model">
            {MODELS.map(([v, l]) => <button type="button" key={v} role="radio" aria-checked={model === v} onClick={() => setModel(v)}>{l}</button>)}
          </div>
        </div>
        </>) : null}

        <div className="sheet-actions">
          <button type="button" className="btn" disabled={busy || nameBad || needSure} onClick={() => void create(false)}>Create</button>
          <button className="btn primary" disabled={busy || nameBad || needSure}>{busy ? <span className="spin" /> : null}Create and open</button>
        </div>
      </form>
    </Sheet>
  );
}

function FolderPicker({ start, onPick }: { start: string; onPick: (p: string) => void }) {
  const [at, setAt] = useState<{ path: string; parent: string | null; dirs: string[] } | null>(null);
  const [err, setErr] = useState('');
  const [typed, setTyped] = useState('');
  const load = async (p?: string) => { try { setErr(''); setAt(await api.fs(p)); } catch (e: any) { setErr(e?.message ?? 'Cannot read that folder'); } };
  useEffect(() => { void load(start || undefined); }, [start]);
  if (!at) return <div className="fs"><p className="faint small">{err || 'Loading…'}</p></div>;
  return (
    <div className="fs">
      <div className="fs-head">
        {at.parent ? <button type="button" className="icon-btn" onClick={() => void load(at.parent!)} aria-label="Up one folder"><Icon name="back" size={16} /></button> : null}
        <span className="trunc fs-path">{shortPath(at.path)}</span>
        <button type="button" className="btn small primary" onClick={() => onPick(at.path)}>Use this</button>
      </div>
      <div className="fs-type">
        <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Or type a path" aria-label="Folder path" spellCheck={false} autoCapitalize="off"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (typed.trim()) onPick(typed.trim()); } }} />
        <button type="button" className="btn small" disabled={!typed.trim()} onClick={() => onPick(typed.trim())}>Use</button>
      </div>
      {err ? <p className="field-err">{err}</p> : null}
      <div className="fs-list">
        {at.dirs.map((d) => (
          <button type="button" key={d} className="fs-item" onClick={() => void load(`${at.path.replace(/[\\/]$/, '')}${at.path.includes('\\') ? '\\' : '/'}${d}`)}>
            <Icon name="folder" size={15} />{d}
          </button>
        ))}
        {!at.dirs.length ? <p className="faint small">No folders inside.</p> : null}
      </div>
    </div>
  );
}
