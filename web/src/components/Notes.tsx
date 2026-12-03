// Notes (#21): the owner's own notes, phone first. A list (newest first, with search) and a note: Markdown
// text that saves itself, attachments of any kind, and recordings whose audio is kept and whose transcript
// goes into the text. A recording can be spoken over an attached clip; it is linked to that moment.
// Everything lives in plain files on the box ($CCC_HOME/notes/<name>/), so agents and other editors can use it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ago, go } from '../util.ts';
import { toast } from '../store.ts';
import { noteBase } from '../api.ts';
import { notesApi, forgetNoteChoices, type Appended, type MediaItem, type Note, type NoteSummary, type VoiceMeta } from '../notes.ts';
import { startRecording, voiceSupported, type Recorder } from '../voice.ts';
import { Icon } from './Icon.tsx';
import { Md } from './Md.tsx';
import { Skeleton } from './Skeleton.tsx';

/** Longest recording: 20 minutes (a 16 kHz WAV of that is ~38 MB, under the transcriber's 50 MB). */
const MAX_REC_MS = 20 * 60_000;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const size = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`);

export function Notes({ note }: { note: string | null }) {
  return note ? <NoteView key={note} slug={note} /> : <NoteList />;
}

function NoteList() {
  const [q, setQ] = useState('');
  const [list, setList] = useState<NoteSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      notesApi.list(q).then((r) => { if (live) { setList(r.notes); setErr(null); } }).catch((e) => { if (live) setErr(e?.message ?? 'Could not load notes'); });
    }, q ? 200 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = await notesApi.create(title.trim() || 'Untitled');
    forgetNoteChoices();
    sessionStorage.setItem(`ccc.note.edit.${n.slug}`, '1');
    go(`notes/${n.slug}`);
  };
  return (
    <div className="notes">
      <form className="note-new" onSubmit={create}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New note: a title" aria-label="New note title" enterKeyHint="go" />
        <button className="btn primary small" type="submit"><Icon name="plus" size={16} />New</button>
      </form>
      <div className="toolbar">
        <label className="search">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search notes" aria-label="Search notes" type="search" />
        </label>
      </div>
      {err ? <p className="empty muted">{err}</p> : !list ? <Skeleton rows={3} /> : !list.length ? (
        <p className="empty muted">{q ? `No note matches “${q}”.` : 'No notes yet. Give one a title above, then write, dictate or attach.'}</p>
      ) : (
        <div className="list">
          {list.map((n) => (
            <a key={n.slug} className="row-main note-row" href={`#/notes/${n.slug}`}>
              <span className="note-ic"><Icon name="note" size={20} /></span>
              <span className="row-text">
                <span className="row-l1"><span className="row-name">{n.title}</span><span className="faint small">{ago(n.updated)}</span></span>
                <span className="row-l2 faint small trunc">{n.excerpt || 'Empty'}</span>
                {n.files || n.voice ? <span className="row-l2 faint small">{[n.files && `${n.files} file${n.files > 1 ? 's' : ''}`, n.voice && `${n.voice} recording${n.voice > 1 ? 's' : ''}`].filter(Boolean).join(' · ')}</span> : null}
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

type Rec = { r: Recorder; over?: { clip: string; el: HTMLMediaElement; from: number } };

function NoteView({ slug }: { slug: string }) {
  const [note, setNote] = useState<Note | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(() => sessionStorage.getItem(`ccc.note.edit.${slug}`) === '1');
  const [saving, setSaving] = useState<'saved' | 'unsaved' | 'saving'>('saved');
  const [conflict, setConflict] = useState<{ text: string; hash: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rec, setRec] = useState<Rec | null>(null);
  const [, tick] = useState(0);
  const saved = useRef({ text: '', hash: '' });
  const textRef = useRef('');
  textRef.current = text;
  const fileIn = useRef<HTMLInputElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async (keepText = false) => {
    try {
      const n = await notesApi.get(slug);
      setNote(n);
      if (!keepText) { saved.current = { text: n.text, hash: n.hash }; setText(n.text); }
    } catch (e: any) { setMissing(e?.status === 404 ? 'This note is gone (deleted, or renamed on the box).' : e?.message ?? 'Could not open the note'); }
  }, [slug]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { sessionStorage.removeItem(`ccc.note.edit.${slug}`); }, [slug]);

  /** Save now if there are changes. Resolves false if the box has a newer version (shown as a choice). */
  const flush = useCallback(async (): Promise<boolean> => {
    const t = textRef.current;
    if (t === saved.current.text) return true;
    setSaving('saving');
    try {
      const r = await notesApi.save(slug, t, saved.current.hash);
      saved.current = { text: t, hash: r.hash };
      setSaving(textRef.current === t ? 'saved' : 'unsaved');
      return true;
    } catch (e: any) {
      if (e?.status === 409 && e.data) { setConflict({ text: e.data.text, hash: e.data.hash }); setSaving('unsaved'); return false; }
      toast(`Not saved: ${e?.message ?? 'error'}`, 'error'); setSaving('unsaved'); return false;
    }
  }, [slug]);
  // Saves itself: shortly after typing stops, when the page is hidden, and when leaving the note.
  useEffect(() => {
    if (text === saved.current.text || conflict) return;
    setSaving('unsaved');
    const t = setTimeout(() => { void flush(); }, 700);
    return () => clearTimeout(t);
  }, [text, flush, conflict]);
  useEffect(() => {
    const f = () => { if (document.visibilityState === 'hidden') void flush(); };
    document.addEventListener('visibilitychange', f);
    return () => { document.removeEventListener('visibilitychange', f); void flush(); };
  }, [flush]);

  /** The server added to the note (an attachment, a recording): take its text, keeping anything typed meanwhile. */
  const adopt = (a: Appended) => {
    const before = saved.current.text;
    const local = textRef.current;
    let next = a.text;
    if (local !== before) {
      const head = before.replace(/\s*$/, '');
      next = a.text.startsWith(head) ? `${local.replace(/\s*$/, '')}${a.text.slice(head.length)}` : local;
      if (!a.text.startsWith(head)) setConflict({ text: a.text, hash: a.hash });
    }
    saved.current = { text: a.text, hash: a.hash };
    setText(next);
    void load(true);
  };

  const attach = async (files: FileList | null) => {
    if (!files?.length) return;
    if (!(await flush())) return;
    const all = [...files];
    for (let i = 0; i < all.length; i++) {
      setBusy(all.length > 1 ? `Attaching ${i + 1} of ${all.length}…` : `Attaching ${all[i].name}…`);
      try { adopt(await notesApi.attach(slug, all[i], all[i].name)); } catch { break; }
    }
    setBusy(null);
    if (fileIn.current) fileIn.current.value = '';
  };

  // ---- recordings ----
  const startRec = async (over?: { clip: string; el: HTMLMediaElement }) => {
    if (rec || busy) return;
    if (!voiceSupported()) { toast('Recording needs the secure (https) address of CCC', 'warn'); return; }
    if (!(await flush())) return;
    try {
      const r = await startRecording({});
      navigator.vibrate?.(15);
      if (over) {
        const from = over.el.currentTime;
        try { await over.el.play(); } catch { /* the owner can press play */ }
        setRec({ r, over: { ...over, from } });
      } else setRec({ r });
    } catch (e: any) { toast(e?.name === 'NotAllowedError' ? 'Microphone blocked. Allow it in the browser to record.' : 'Could not start the microphone', 'warn'); }
  };
  const stopRec = async () => {
    if (!rec) return;
    const { r, over } = rec;
    setRec(null);
    navigator.vibrate?.(10);
    const to = over ? over.el.currentTime : undefined;
    over?.el.pause();
    setBusy('Saving the recording and writing it down…');
    try {
      const wav = await r.stop();
      const res = await notesApi.voice(slug, wav, over ? { clip: over.clip, from: over.from, to } : undefined);
      adopt(res);
      if (res.voice.status !== 'done') toast(`Recording saved. Transcript ${res.voice.status}: ${res.voice.error ?? ''}`, 'warn');
    } catch { /* toasted */ } finally { setBusy(null); }
  };
  const cancelRec = () => { if (!rec) return; rec.r.cancel(); rec.over?.el.pause(); setRec(null); };
  useEffect(() => {
    if (!rec) return;
    let raf = 0;
    const f = () => { tick((n) => n + 1); if (Date.now() - rec.r.startedAt >= MAX_REC_MS) void stopRec(); else raf = requestAnimationFrame(f); };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, [rec]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { rec?.r.cancel(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const retry = async (v: VoiceMeta) => {
    if (!(await flush())) return;
    setBusy('Writing it down…');
    try { const res = await notesApi.transcribe(slug, v.rel); adopt(res); if (res.voice.status !== 'done') toast(`Still no transcript: ${res.voice.error ?? ''}`, 'warn'); }
    catch { /* toasted */ } finally { setBusy(null); }
  };
  const removeFile = async (rel: string, what: string) => {
    if (!confirm(`Delete ${what}? It goes to CCC's trash on the box.`)) return;
    if (!(await flush())) return;
    try { const n = await notesApi.removeFile(slug, rel); adopt({ text: n.text, hash: n.hash }); } catch { /* toasted */ }
  };
  const removeNote = async () => {
    if (!confirm(`Delete “${note?.title}”? It goes to CCC's trash on the box.`)) return;
    saved.current.text = textRef.current; // nothing left to save
    await notesApi.remove(slug); forgetNoteChoices(); go('notes', true);
  };
  const resolve = async (keep: 'mine' | 'theirs') => {
    if (!conflict) return;
    if (keep === 'theirs') { saved.current = { ...conflict }; setText(conflict.text); }
    else saved.current = { text: conflict.text, hash: conflict.hash };
    setConflict(null);
    if (keep === 'mine') void flush();
    void load(true);
  };

  if (missing) return <div className="notes"><p className="empty muted">{missing}</p><p className="center"><a className="btn" href="#/notes">All notes</a></p></div>;
  if (!note) return <div className="notes"><Skeleton rows={4} /></div>;
  const recSec = rec ? (Date.now() - rec.r.startedAt) / 1000 : 0;
  const lvl = rec ? rec.r.level() : 0;
  const media = note.media;
  const clipName = (rel: string) => rel.replace(/^media\//, '');

  return (
    <div className="notes note-view">
      <header className="note-head">
        <a className="icon-btn" href="#/notes" aria-label="All notes"><Icon name="back" size={20} /></a>
        <span className="note-state faint small" aria-live="polite">{saving === 'saving' ? 'Saving…' : saving === 'unsaved' ? 'Not saved yet' : 'Saved'}</span>
        <button className={`btn small ${editing ? 'primary' : ''}`} onClick={() => { if (editing) void flush(); setEditing(!editing); }}>{editing ? <><Icon name="check" size={16} />Done</> : <><Icon name="edit" size={16} />Edit</>}</button>
        <button className="icon-btn" onClick={removeNote} aria-label="Delete note" title="Delete note"><Icon name="trash" size={19} /></button>
      </header>

      {conflict ? (
        <div className="note-conflict" role="alert">
          <span>This note was changed on the box (by an agent or another device) while you were editing.</span>
          <span className="actions"><button className="btn small" onClick={() => void resolve('theirs')}>Load theirs</button><button className="btn small primary" onClick={() => void resolve('mine')}>Keep mine</button></span>
        </div>
      ) : null}

      {editing ? (
        <textarea ref={ta} className="note-text" value={text} onChange={(e) => setText(e.target.value)} aria-label="Note text (Markdown)" spellCheck autoFocus={!text.replace(/^#.*\n*/, '').trim()} />
      ) : (
        <div className="note-body" onDoubleClick={() => setEditing(true)}>
          <Md text={text} fileBase={noteBase(slug)} />
        </div>
      )}

      {media.length ? (
        <section className="note-files" aria-label="Attachments">
          <h2 className="sec-h"><Icon name="clip" size={15} />Attachments <span className="count num">{media.length}</span></h2>
          {media.map((m) => <MediaRow key={m.rel} slug={slug} m={m} recording={!!rec} onOver={(el) => void startRec({ clip: m.rel, el })} onDelete={() => void removeFile(m.rel, m.name)} />)}
        </section>
      ) : null}
      {note.voice.length ? (
        <section className="note-files" aria-label="Recordings">
          <h2 className="sec-h"><Icon name="mic" size={15} />Recordings <span className="count num">{note.voice.length}</span></h2>
          {note.voice.map((v) => (
            <div key={v.rel} className="nf-row">
              <div className="nf-main">
                <span className="nf-name">{v.recorded ? new Date(v.recorded).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : v.name} · {mmss(v.seconds)}</span>
                {v.over ? <span className="faint small">over {clipName(v.over.clip)} at {mmss(v.over.from)}{v.over.to !== undefined ? `–${mmss(v.over.to)}` : ''}</span> : null}
                <audio controls preload="none" src={notesApi.fileUrl(slug, v.rel)} />
                {v.status === 'done' ? null : <span className={`nf-status ${v.status}`}>{v.status === 'pending' ? 'Transcript pending' : 'Transcript failed'}{v.error ? `: ${v.error}` : ''}</span>}
              </div>
              <div className="nf-actions">
                {v.status !== 'done' ? <button className="btn small" disabled={!!busy || !!rec} onClick={() => void retry(v)}><Icon name="refresh" size={15} />Retry</button> : null}
                <button className="icon-btn" aria-label={`Delete recording ${v.name}`} onClick={() => void removeFile(v.rel, 'this recording')}><Icon name="trash" size={17} /></button>
              </div>
            </div>
          ))}
        </section>
      ) : null}

      <div className="note-bar">
        {rec ? (
          <div className="note-rec" role="group" aria-label="Recording">
            <button className="icon-btn" onClick={cancelRec} aria-label="Cancel recording"><Icon name="x" size={20} /></button>
            <span className="rec-dot" aria-hidden />
            <span className="rec-time num">{mmss(recSec)}</span>
            <span className="note-meter" aria-hidden><span style={{ transform: `scaleX(${Math.max(0.04, lvl)})` }} /></span>
            {rec.over ? <span className="faint small trunc">over {clipName(rec.over.clip)} from {mmss(rec.over.from)}</span> : null}
            <button className="btn small primary" onClick={() => void stopRec()} aria-label="Stop and save the recording"><Icon name="stop" size={16} />Save</button>
          </div>
        ) : busy ? (
          <div className="note-rec"><span className="spin" aria-hidden /><span className="small">{busy}</span></div>
        ) : (
          <>
            <button className="btn" onClick={() => fileIn.current?.click()}><Icon name="clip" size={18} />Attach</button>
            <button className="btn primary" onClick={() => void startRec()}><Icon name="mic" size={18} />Dictate</button>
          </>
        )}
        <input ref={fileIn} type="file" multiple hidden onChange={(e) => void attach(e.target.files)} aria-label="Attach files" />
      </div>
    </div>
  );
}

function MediaRow({ slug, m, recording, onOver, onDelete }: { slug: string; m: MediaItem; recording: boolean; onOver: (el: HTMLMediaElement) => void; onDelete: () => void }) {
  const el = useRef<HTMLAudioElement & HTMLVideoElement>(null);
  const url = notesApi.fileUrl(slug, m.rel);
  const playable = m.kind === 'audio' || m.kind === 'video';
  return (
    <div className="nf-row">
      <div className="nf-main">
        <span className="nf-name"><span className="fc-kind">{m.kind}</span>{m.name} <span className="faint small">{size(m.bytes)}</span></span>
        {m.kind === 'image' ? <img className="nf-img" src={url} alt={m.name} loading="lazy" />
          : m.kind === 'audio' ? <audio ref={el} controls preload="metadata" src={url} />
          : m.kind === 'video' ? <video ref={el} controls playsInline preload="metadata" src={url} />
          : <a className="small" href={notesApi.fileUrl(slug, m.rel, m.kind !== 'pdf')} target="_blank" rel="noopener">{m.kind === 'pdf' ? 'Open' : 'Download'}</a>}
      </div>
      <div className="nf-actions">
        {playable ? <button className="btn small" disabled={recording} onClick={() => el.current && onOver(el.current)} title="Play this and record yourself over it"><Icon name="mic" size={15} />Speak over</button> : null}
        <button className="icon-btn" aria-label={`Delete ${m.name}`} onClick={onDelete}><Icon name="trash" size={17} /></button>
      </div>
    </div>
  );
}
