// New agent, one question per page:
//   1. What should it do?   2. Where? (folder)   3. How should it work? (mode) → Create.
// Each page has room to breathe; Back goes one step, the dots say where you are. Name and model
// have good defaults and sit behind a small "edit" on the last page.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.ts';
import { useStore } from '../store.ts';
import { MODE_HINT, MODE_LABEL, type PermissionMode } from '../types.ts';
import { base, go, shortPath, suggestName } from '../util.ts';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';

const MODELS: [string, string][] = [['', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];
const MODE_ICON: Record<PermissionMode, string> = { manual: 'shield', acceptEdits: 'edit', plan: 'files', auto: 'bolt', bypassPermissions: 'key' };
const STEPS = ['What should it do?', 'Where should it work?', 'How should it work?'] as const;

export function NewAgent({ onClose }: { onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const cfg = useStore((s) => s.config);
  const skips = useStore((s) => s.bypassSkips);
  const taken = useMemo(() => new Set(agents.map((a) => a.name)), [agents]);
  const recent = useMemo(() => [...new Set([...agents].sort((a, b) => b.lastActive - a.lastActive).map((a) => a.cwd))].slice(0, 4), [agents]);
  const modes = cfg?.modes ?? (['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as PermissionMode[]);

  const [step, setStep] = useState(0);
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
  useEffect(() => { if (step === 0) taRef.current?.focus(); }, [step]);
  const finalName = name.trim() || suggestName(task || 'agent', taken);
  const nameBad = !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(finalName) || taken.has(finalName);
  const needSure = mode === 'bypassPermissions' && !sure;

  const create = async () => {
    if (busy || nameBad || needSure) return;
    setBusy(true);
    try {
      const a = await api.create({ name: finalName, cwd: cwd || undefined, mode, model: model || null, prompt: task.trim() || undefined, mkdir: mkdir || undefined });
      try { localStorage.setItem('ccc.lastCwd', cwd); localStorage.setItem('ccc.lastMode', mode); } catch { /* ignore */ }
      onClose();
      go(`agent/${a.id}`);
    } catch (e: any) {
      if (/does not exist/i.test(e?.message ?? '')) { setMissing(true); setStep(1); }
      setBusy(false);
    }
  };
  const next = () => (step < 2 ? setStep(step + 1) : void create());
  const pickFolder = (p: string) => { setCwd(p); setBrowse(false); setTyping(false); setMissing(false); setStep(2); };

  return (
    <Sheet title="New agent" onClose={onClose} wide full>
      <div className="wizard">
        <div className="wz-top">
          {step > 0 ? <button className="icon-btn" onClick={() => setStep(step - 1)} aria-label="Back"><Icon name="back" size={20} /></button> : <span className="wz-spacer" />}
          <div className="wz-dots" aria-label={`Step ${step + 1} of 3`}>{STEPS.map((_, i) => <span key={i} className={i === step ? 'on' : i < step ? 'done' : ''} />)}</div>
          <span className="wz-spacer" />
        </div>

        <h2 className="wz-q">{STEPS[step]}</h2>

        {step === 0 ? (
          <div className="wz-body">
            <textarea ref={taRef} className="wz-task" rows={5} value={task} onChange={(e) => setTask(e.target.value)}
              placeholder="e.g. Fix the flaky invoice tests and tell me why they failed"
              aria-label="What should it do?"
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); next(); } }} />
            <p className="faint small">You can also leave this empty and talk to it after it starts.</p>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="wz-body">
            {!browse && !typing ? (
              <div className="wz-options">
                {[...new Set([cwd, ...recent].filter(Boolean))].slice(0, 4).map((r) => (
                  <button key={r} className={`wz-option ${r === cwd ? 'on' : ''}`} onClick={() => pickFolder(r)}>
                    <Icon name="folder" size={20} />
                    <span className="wz-opt-text"><span className="wz-opt-title">{base(r)}</span><span className="faint small trunc">{shortPath(r)}</span></span>
                    {r === cwd ? <Icon name="check" size={18} /> : <Icon name="next" size={16} />}
                  </button>
                ))}
                <button className="wz-option ghost" onClick={() => setBrowse(true)}><Icon name="search" size={20} /><span className="wz-opt-title">Browse folders</span><Icon name="next" size={16} /></button>
                <button className="wz-option ghost" onClick={() => setTyping(true)}><Icon name="edit" size={20} /><span className="wz-opt-title">Type a path</span><Icon name="next" size={16} /></button>
              </div>
            ) : browse ? (
              <FolderPicker start={cwd || cfg?.workRoot || ''} onPick={pickFolder} onCancel={() => setBrowse(false)} />
            ) : (
              <TypePath initial={cwd} onPick={pickFolder} onCancel={() => setTyping(false)} />
            )}
            {missing ? (
              <label className="check-line plain"><input type="checkbox" checked={mkdir} onChange={(e) => setMkdir(e.target.checked)} />{shortPath(cwd)} doesn’t exist yet. Create it.</label>
            ) : null}
          </div>
        ) : null}

        {step === 2 ? (
          <div className="wz-body">
            <div className="wz-options" role="radiogroup" aria-label="Permission mode">
              {modes.map((m) => (
                <button key={m} role="radio" aria-checked={mode === m} className={`wz-option mode m-${m} ${mode === m ? 'on' : ''}`} onClick={() => { setMode(m); setSure(false); }}>
                  <Icon name={MODE_ICON[m]} size={20} />
                  <span className="wz-opt-text"><span className="wz-opt-title">{MODE_LABEL[m]}</span><span className="faint small">{MODE_HINT[m]}</span></span>
                  {mode === m ? <Icon name="check" size={18} /> : null}
                </button>
              ))}
            </div>
            {mode === 'bypassPermissions' ? (
              <div className="bypass">
                <p>Bypass skips your “ask first” rules{skips.length ? ` (${skips.length})` : ''}. Claude may still ask for some tools; deny rules always apply.</p>
                <label className="check-line"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />I understand it will not ask me</label>
              </div>
            ) : null}

            <button className="wz-summary" onClick={() => setEditing(!editing)} aria-expanded={editing}>
              <span className="trunc"><span className="faint">Name</span> {finalName}</span>
              <span className="trunc"><span className="faint">Model</span> {MODELS.find(([v]) => v === model)?.[1]}</span>
              <span className="push faint small">{editing ? 'Done' : 'Edit'}</span>
            </button>
            {editing ? (
              <div className="wz-edit">
                <label className="field"><span className="field-label">Name</span>
                  <input value={name} placeholder={finalName} onChange={(e) => { setName(e.target.value); setNameTouched(true); }} aria-invalid={nameBad} spellCheck={false} autoCapitalize="off" /></label>
                {nameBad ? <p className="field-err">{taken.has(finalName) ? `“${finalName}” is taken.` : 'Letters, digits, . _ - only.'}</p> : null}
                <div className="field"><span className="field-label">Model</span>
                  <div className="seg" role="radiogroup" aria-label="Model">{MODELS.map(([v, l]) => <button type="button" key={v} role="radio" aria-checked={model === v} onClick={() => setModel(v)}>{l}</button>)}</div></div>
              </div>
            ) : nameBad ? <p className="field-err">{taken.has(finalName) ? `“${finalName}” is taken. Tap Edit to rename.` : 'Tap Edit to fix the name.'}</p> : null}
          </div>
        ) : null}

        <div className="wz-foot">
          <button className="btn primary big" onClick={next} disabled={busy || (step === 2 && (nameBad || needSure)) || (step === 1 && !cwd)}>
            {busy ? <span className="spin" /> : null}{step < 2 ? 'Next' : 'Create agent'}
          </button>
          {step === 0 ? <p className="faint small center wz-where">in <b>{base(cwd) || 'your work folder'}</b> · {MODE_LABEL[mode]}</p> : null}
        </div>
      </div>
    </Sheet>
  );
}

function TypePath({ initial, onPick, onCancel }: { initial: string; onPick: (p: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  return (
    <div className="wz-typepath">
      <input autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder="/home/me/work/project" aria-label="Folder path" spellCheck={false} autoCapitalize="off"
        onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { e.preventDefault(); onPick(v.trim()); } if (e.key === 'Escape') onCancel(); }} />
      <div className="actions"><button className="btn ghost" onClick={onCancel}>Back</button><button className="btn primary" disabled={!v.trim()} onClick={() => onPick(v.trim())}>Use this folder</button></div>
    </div>
  );
}

function FolderPicker({ start, onPick, onCancel }: { start: string; onPick: (p: string) => void; onCancel: () => void }) {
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
