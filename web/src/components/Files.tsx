// The Files tab: browse the agent's folder, read any file, edit text files. Phone: list, then file (Back
// returns to the list). Desktop: list beside the file. Markdown previews; images show; edits save with a
// conflict check so you never overwrite what the agent just wrote.
import { useEffect, useRef, useState } from 'react';
import { api, type FileList } from '../api.ts';
import { toast } from '../store.ts';
import { ago, base } from '../util.ts';
import { Icon } from './Icon.tsx';
import { Md } from './Md.tsx';
import { ListSkeleton } from '@/ui/skeleton';
import { fileLook, fileMeaning, Lock, Link2 } from '@/ui/file-kind';
import { CodeView } from './Code.tsx';
import { langOf } from '../highlight.ts';
import { OPEN_EVENT } from '../open-path.ts';

const IMG = /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i;
const size = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`);
/** Paths are relative to the agent's folder: '.' is its root, 'src/app' a sub-folder. */
const join = (dir: string, name: string) => (!dir || dir === '.' ? name : `${dir.replace(/\/+$/, '')}/${name}`);

export function Files({ agentId, cwd, desktop }: { agentId: string; cwd: string; desktop: boolean }) {
  const key = `ccc.files.${agentId}`;
  const [dir, setDir] = useState<string>(() => sessionStorage.getItem(key) || '.');
  const [list, setList] = useState<FileList | null>(null);
  const [err, setErr] = useState('');
  const [file, setFile] = useState<string | null>(() => sessionStorage.getItem(`${key}.file`));
  const [creating, setCreating] = useState<null | 'file' | 'folder'>(null);
  const [menu, setMenu] = useState(false);
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const load = async (p: string, retried = false) => {
    setErr('');
    try { const l = await api.files(agentId, p); setList(l); setDir(l.path); sessionStorage.setItem(key, l.path); }
    catch (e: any) {
      // A folder remembered from an earlier visit may be gone: fall back to the top once.
      if (!retried && p !== '.') { sessionStorage.removeItem(key); return load('.', true); }
      setErr(e?.status === 404 ? 'This daemon can’t browse files yet. Update CCC on the machine.' : e?.message ?? 'Cannot read this folder');
    }
  };
  useEffect(() => { void load(dir); }, [agentId]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = (p: string | null) => { setFile(p); if (p) sessionStorage.setItem(`${key}.file`, p); else sessionStorage.removeItem(`${key}.file`); };
  const here = list?.path ?? dir;
  // A path tapped while this browser is already on screen (a link inside the file it shows).
  useEffect(() => {
    const f = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; dir: string | null; file: string | null }>).detail;
      if (d.id !== agentId) return;
      setFile(d.file); if (d.dir !== null) void load(d.dir);
    };
    window.addEventListener(OPEN_EVENT, f);
    return () => window.removeEventListener(OPEN_EVENT, f);
  }, [agentId]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (name: string) => {
    const n = name.trim(); if (!n || !creating) return;
    const p = join(here, n);
    try {
      await api.fileOp(agentId, creating === 'folder' ? { op: 'mkdir', path: p } : { op: 'create', path: p, content: '' });
      setCreating(null); await load(here);
      if (creating === 'file') open(p); else toast(`Folder ${n} created`);
    } catch { /* toasted */ }
  };
  const rename = async (from: string, to: string) => {
    const t = to.trim(); if (!t || t === base(from)) { setRenaming(null); return; }
    try { await api.fileOp(agentId, { op: 'rename', path: from, to: join(here, t) }); setRenaming(null); if (file === from) open(join(here, t)); await load(here); }
    catch { /* toasted */ }
  };
  const trash = async (p: string) => {
    try { await api.fileOp(agentId, { op: 'trash', path: p }); toast(`${base(p)} moved to trash`); if (file === p) open(null); setRowMenu(null); await load(here); }
    catch { /* toasted */ }
  };

  const crumbs = (() => {
    const out: { name: string; path: string }[] = [{ name: base(list?.root ?? cwd) || 'Files', path: '.' }];
    let acc = '.';
    for (const r of here.split('/').filter((x) => x && x !== '.')) { acc = join(acc, r); out.push({ name: r, path: acc }); }
    return out;
  })();

  const browser = (
    <div className="fx-list">
      <div className="fx-crumbs" role="navigation" aria-label="Folder">
        {list?.parent ? <button className="icon-btn" onClick={() => void load(list.parent!)} aria-label="Up one folder"><Icon name="back" size={18} /></button> : null}
        <div className="fx-crumb-row">
          {crumbs.map((c, i) => (
            <span key={c.path} className="fx-crumb">
              {i ? <span className="faint">/</span> : null}
              <button onClick={() => void load(c.path)} aria-current={i === crumbs.length - 1 ? 'page' : undefined}>{c.name}</button>
            </span>
          ))}
        </div>
        <span className="fx-new">
          <button className="icon-btn" onClick={() => setMenu(!menu)} aria-label="New file or folder" aria-expanded={menu} title="New"><Icon name="plus" size={18} /></button>
          {menu ? (
            <span className="fx-menu" role="menu">
              <button role="menuitem" onClick={() => { setCreating('file'); setMenu(false); }}><Icon name="files" size={16} />New file</button>
              <button role="menuitem" onClick={() => { setCreating('folder'); setMenu(false); }}><Icon name="folder" size={16} />New folder</button>
              <button role="menuitem" onClick={() => { setMenu(false); void load(here); }}><Icon name="refresh" size={16} />Refresh</button>
            </span>
          ) : null}
        </span>
      </div>
      {creating ? (
        <NameRow icon={creating === 'folder' ? 'folder' : 'files'} placeholder={creating === 'folder' ? 'Folder name' : 'File name, e.g. notes.md'}
          onDone={(v) => void create(v)} onCancel={() => setCreating(null)} />
      ) : null}
      {err ? <p className="empty muted">{err}</p> : !list ? <ListSkeleton label="Loading the folder" /> : (
        <div className="fx-entries" role="list">
          {list.entries.map((e) => {
            const p = join(list.path, e.name);
            if (renaming === p) return <NameRow key={e.name} icon={e.dir ? 'folder' : 'files'} initial={e.name} onDone={(v) => void rename(p, v)} onCancel={() => setRenaming(null)} />;
            const look = fileLook(e), meaning = fileMeaning(e);
            return (
              <div key={e.name} role="listitem" className={`fx-row ${rowMenu === p ? 'menu-open' : ''}`}>
                <button className={`fx-entry ${file === p ? 'sel' : ''} ${e.dir ? 'dir' : ''} ${look.cls}`} onClick={() => (e.dir ? void load(p) : open(p))}
                  aria-label={meaning ? `${e.name}, ${meaning}` : undefined} title={meaning || undefined}>
                  <look.icon className="fx-ico" size={18} strokeWidth={1.8} aria-hidden="true" />
                  <span className="fx-name">{e.name}{look.note ? <span className="fx-link-to"> {look.note}</span> : null}</span>
                  {look.mark === 'lock' ? <Lock className="fx-mark" size={13} aria-hidden="true" /> : look.mark === 'link' ? <Link2 className="fx-mark" size={13} aria-hidden="true" /> : null}
                  {!e.dir ? <span className="faint small num">{size(e.size)}</span> : null}
                  <span className="faint small num fx-when">{ago(e.mtime)}</span>
                </button>
                <button className="icon-btn fx-more" onClick={() => setRowMenu(rowMenu === p ? null : p)} aria-label={`Actions for ${e.name}`} aria-expanded={rowMenu === p}><Icon name="more" size={18} /></button>
                {rowMenu === p ? (
                  <div className="fx-actions-row">
                    {!e.dir ? <button className="chip" onClick={() => { open(p); setRowMenu(null); }}><Icon name="edit" size={14} />Open</button> : null}
                    <button className="chip" onClick={() => { setRenaming(p); setRowMenu(null); }}>Rename</button>
                    <button className="chip danger" onClick={() => void trash(p)}><Icon name="archive" size={14} />Move to trash</button>
                  </div>
                ) : null}
              </div>
            );
          })}
          {!list.entries.length && !creating ? (
            <div className="fx-empty">
              <p className="muted">This folder is empty.</p>
              <div className="actions center">
                <button className="btn small" onClick={() => setCreating('file')}><Icon name="files" size={15} />New file</button>
                <button className="btn small" onClick={() => setCreating('folder')}><Icon name="folder" size={15} />New folder</button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );

  if (!desktop) {
    return <div className="fx">{file ? <Viewer agentId={agentId} path={file} onBack={() => open(null)} /> : browser}</div>;
  }
  return (
    <div className="fx desk">
      {browser}
      <div className="fx-view">
        {file ? <Viewer agentId={agentId} path={file} /> : <div className="fx-none"><Icon name="files" size={28} /><p className="muted">Pick a file to read or edit it.</p></div>}
      </div>
    </div>
  );
}

/** An inline name field for new files, new folders and renames. Enter saves, Esc cancels. */
function NameRow({ icon, placeholder, initial = '', onDone, onCancel }: { icon: string; placeholder?: string; initial?: string; onDone: (v: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { const el = ref.current; if (!el) return; el.focus(); const dot = initial.lastIndexOf('.'); el.setSelectionRange(0, dot > 0 ? dot : initial.length); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="fx-namerow">
      <Icon name={icon} size={18} />
      <input ref={ref} value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} spellCheck={false} autoCapitalize="off" aria-label={placeholder ?? 'Name'}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onDone(v); } if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }} />
      <button className="btn small primary" disabled={!v.trim()} onClick={() => onDone(v)}>{initial ? 'Rename' : 'Create'}</button>
      <button className="icon-btn" onClick={onCancel} aria-label="Cancel"><Icon name="x" size={16} /></button>
    </div>
  );
}

function Viewer({ agentId, path, onBack }: { agentId: string; path: string; onBack?: () => void }) {
  const [doc, setDoc] = useState<{ text: string; hash: string; type: string; size: number } | null>(null);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState<'read' | 'preview' | 'edit'>(() => (/\.(md|json)$/i.test(path) ? 'preview' : 'read'));
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const isImg = IMG.test(path);
  const isVideo = /\.(mp4|webm|mov|m4v|mkv)$/i.test(path), isAudio = /\.(mp3|wav|m4a|ogg|oga|flac|aac)$/i.test(path);
  const isPdf = /\.pdf$/i.test(path);
  const isMedia = isVideo || isAudio || isPdf; // streamed by the server at any size, never read as text
  const [pdfPages, setPdfPages] = useState(0);
  const dlUrl = `${api.fileUrl(agentId, path)}&download=1`;
  const isMd = /\.(md|markdown)$/i.test(path);
  const isJson = /\.json$/i.test(path);
  const lang = langOf(path, true);
  // Wrap: one choice for every file, kept on this device. Prose wraps by default; code scrolls sideways.
  const [wrap, setWrapState] = useState(() => { const v = localStorage.getItem('ccc.fwrap'); return v ? v === '1' : !lang || isMd; });
  const setWrap = (v: boolean) => { setWrapState(v); try { localStorage.setItem('ccc.fwrap', v ? '1' : '0'); } catch { /* ignore */ } };

  // Line endings are kept: a CRLF file is shown and edited with plain newlines and saved back as CRLF.
  const eol = useRef('\n');
  const draftKey = `ccc.fdraft.${agentId}:${path}`;
  const read = async () => {
    setErr(''); setDoc(null);
    if (isImg) { setDoc({ text: '', hash: '', type: 'image', size: 0 }); return; }
    if (isMedia) {
      setDoc({ text: '', hash: '', type: 'media', size: 0 });
      if (isPdf) { setPdfPages(0); fetch(`${api.fileUrl(agentId, path)}&info=1`, { credentials: 'same-origin' }).then((r) => r.json()).then((j) => setPdfPages(Number(j.pages) || 0)).catch(() => {}); }
      return;
    }
    try {
      const d = await api.readText(agentId, path);
      eol.current = d.text.includes('\r\n') ? '\r\n' : '\n';
      const text = d.text.split('\r\n').join('\n');
      setDoc({ ...d, text });
      let kept: string | null = null;
      try { kept = sessionStorage.getItem(draftKey); } catch { /* ignore */ }
      if (kept !== null && kept !== text) { setDraft(kept); setMode('edit'); toast('Restored your unsaved changes'); }
      else setDraft(text);
    } catch (e: any) { setErr(e?.message ?? 'Cannot open this file'); }
  };
  useEffect(() => { setMode(/\.(md|json)$/i.test(path) ? 'preview' : 'read'); void read(); }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = mode === 'edit' && doc && draft !== doc.text;
  const save = async (force = false) => {
    if (!doc || saving) return;
    setSaving(true);
    try {
      let hash = doc.hash;
      if (force) hash = (await api.readText(agentId, path)).hash;
      const r = await api.writeFile(agentId, path, eol.current === '\n' ? draft : draft.split('\n').join(eol.current), hash);
      try { sessionStorage.removeItem(draftKey); } catch { /* ignore */ }
      setDoc({ ...doc, text: draft, hash: r.hash });
      setMode(hasPreview ? 'preview' : 'read');
      toast(`Saved ${base(path)}`);
    } catch (e: any) {
      if (e?.status === 409) toast(`${base(path)} changed on disk. Reload to see it, or Save again to overwrite.`, 'warn');
      if (e?.status === 409) setDoc((d) => (d ? { ...d, hash: '__stale__' } : d));
    } finally { setSaving(false); }
  };
  const stale = doc?.hash === '__stale__';
  // Binary is decided from the content (the server sends every non-media file as text/plain).
  const binary = !!doc && !isImg && !isMedia && looksBinary(doc.text);
  // JSON: shown indented (Pretty) when it parses; Source is the file as it is.
  const pretty = (() => { if (!isJson || !doc) return null; try { return JSON.stringify(JSON.parse(doc.text), null, 2); } catch { return null; } })();
  const hasPreview = isMd || pretty !== null;

  // Unsaved edits survive switching tab, file or agent (this tab only).
  useEffect(() => {
    if (mode !== 'edit' || !doc) return;
    try { if (draft !== doc.text) sessionStorage.setItem(draftKey, draft); else sessionStorage.removeItem(draftKey); } catch { /* ignore */ }
  }, [draft, mode, doc, draftKey]);
  useEffect(() => { if (mode === 'edit') ta.current?.focus(); }, [mode]);
  useEffect(() => {
    if (mode !== 'edit') return;
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(stale); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [mode, draft, stale, doc]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fx-viewer">
      <header className="fx-head">
        {onBack ? <button className="icon-btn" onClick={() => { if (!dirty || confirmLeave()) onBack(); }} aria-label="Back to folder"><Icon name="back" size={20} /></button> : null}
        <span className="fx-title trunc" title={path}>{base(path)}{dirty ? <span className="dirty" aria-label="Unsaved changes"> •</span> : null}</span>
        <div className="fx-actions">
          {mode === 'edit' ? (
            <>
              <button className="btn small ghost" onClick={() => { setDraft(doc?.text ?? ''); try { sessionStorage.removeItem(draftKey); } catch { /* ignore */ } setMode(hasPreview ? 'preview' : 'read'); }}>Cancel</button>
              <button className="btn small primary" disabled={!dirty || saving} onClick={() => void save(stale)}>{saving ? <span className="spin" /> : null}{stale ? 'Overwrite' : 'Save'}</button>
            </>
          ) : (
            <>
              {hasPreview && doc ? (
                <div className="seg" role="tablist" aria-label="View">
                  <button role="tab" aria-selected={mode === 'preview'} onClick={() => setMode('preview')}>{isMd ? 'Preview' : 'Pretty'}</button>
                  <button role="tab" aria-selected={mode === 'read'} onClick={() => setMode('read')}>Source</button>
                </div>
              ) : null}
              {doc && !isImg && !isMedia && !binary && !(isMd && mode === 'preview') ? (
                <button className={`btn small ghost fx-wrap${wrap ? ' on' : ''}`} aria-pressed={wrap} onClick={() => setWrap(!wrap)} title="Wrap long lines">Wrap</button>
              ) : null}
              {doc && !isImg && !isMedia && !binary ? <button className="btn small" onClick={() => { setDraft(doc.text); setMode('edit'); }}><Icon name="edit" size={15} />Edit</button> : null}
              {stale ? <button className="btn small ghost" onClick={() => void read()}>Reload</button> : null}
              <a className="btn small ghost" href={dlUrl} download={base(path)} title="Download to this device"><Icon name="down" size={15} />Download</a>
            </>
          )}
        </div>
      </header>
      <div className="fx-body">
        {err ? <div className="fx-none"><p className="muted">{err}</p><a className="btn small" href={dlUrl} download={base(path)}>Download</a></div>
          : !doc ? <p className="faint center pad">Opening…</p>
          : isVideo ? <div className="fx-media"><video controls playsInline preload="metadata" src={api.fileUrl(agentId, path)} /></div>
          : isAudio ? <div className="fx-media audio"><audio controls preload="metadata" src={api.fileUrl(agentId, path)} /></div>
          : isPdf ? <PdfView url={api.fileUrl(agentId, path)} pages={pdfPages} />
          : isImg ? <div className="fx-img"><img src={api.fileUrl(agentId, path)} alt={base(path)} /></div>
          : binary ? <div className="fx-none"><p className="muted">Binary file, {size(doc.size)}.</p><a className="btn small" href={api.fileUrl(agentId, path)} download>Download</a></div>
          : mode === 'edit' ? <textarea ref={ta} className="fx-edit" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-label={`Edit ${base(path)}`} />
          : mode === 'preview' && isMd ? <div className="fx-md"><Md text={doc.text} fileBase={agentId} /></div>
          : mode === 'preview' && pretty !== null ? <CodeView text={pretty} lang="json" wrap={wrap} />
          : <CodeView text={doc.text} lang={lang} wrap={wrap} />}
      </div>
    </div>
  );
}

/** A PDF: the browser's own viewer where there is one (desktop); otherwise (phones) each page as an image. */
function PdfView({ url, pages }: { url: string; pages: number }) {
  const inline = (navigator as any).pdfViewerEnabled === true && !matchMedia('(pointer: coarse)').matches;
  if (inline) return <iframe className="fx-pdf-frame" src={url} title="PDF" />;
  const pw = Math.round(Math.min(window.innerWidth, 1000) * (window.devicePixelRatio || 1));
  if (!pages) return <p className="faint center pad">Opening PDF…</p>;
  return (
    <div className="fx-pdf">
      {Array.from({ length: Math.min(pages, 300) }, (_, i) => (
        <img key={i} loading="lazy" src={`${url}&page=${i + 1}&pw=${pw}`} alt={`Page ${i + 1} of ${pages}`} />
      ))}
    </div>
  );
}

/** NUL bytes, many control characters, or many U+FFFD replacement characters mean it isn't text. */
function looksBinary(t: string) {
  const s = t.slice(0, 8000);
  if (!s) return false;
  if (s.includes('\u0000')) return true;
  let odd = 0;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if ((c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12) || c === 0xfffd) odd++; }
  return odd / s.length > 0.02;
}

function confirmLeave() {
  // No browser dialogs: a second tap on Back discards. The first shows a toast.
  const now = Date.now();
  const last = Number(sessionStorage.getItem('ccc.discardAt') || 0);
  sessionStorage.setItem('ccc.discardAt', String(now));
  if (now - last < 4000) return true;
  toast('Unsaved changes. Tap Back again to discard.', 'warn');
  return false;
}
