// Attachments waiting in a chat's composer (#29 part 3a; the owner's rule: an attachment and its chat are never
// forgotten). Each one is kept on this device in IndexedDB with its file, the chat it belongs to and how far its
// upload got, and uploaded by one queue for the whole app, not by the composer: leaving the chat (Back, another
// chat, the app in the background) doesn't stop it, and after a reload or the app being killed the chip is back
// in that chat's composer and the upload carries on from where the box last acknowledged it.
//
// An attachment only ever goes with a message in its own chat, and only once: take() hands the finished ones over
// and forgets them in the same step.
import { useSyncExternalStore } from 'react';
import { api, directUpload, ApiError, type Upload, type UpState } from './api.ts';
import { getState, toast } from './store.ts';
import { reportEvent } from './report.ts';

export interface Att {
  key: string;
  agentId: string;
  name: string;
  size: number;
  type: string;
  /** queued/uploading: on its way; done: `up` says where it is; failed: tap to try again; lost: this device no longer has the file. */
  status: 'uploading' | 'done' | 'failed' | 'lost';
  progress: number;
  up?: Upload;
  error?: string;
  /** Where the direct upload got to (for a resume after a reload). */
  state?: UpState;
  /** The file's SHA-256 (hex), worked out here before the upload: the box may have these bytes already. */
  sha256?: string;
  /** A preview for images (an object URL of the blob kept here). */
  url?: string;
  createdAt: number;
}
/** As stored: the file itself goes with it until it is uploaded (images keep theirs for the preview). */
type Rec = Omit<Att, 'url'> & { blob?: Blob };

const DB = 'ccc-attach', STORE = 'att';
let dbp: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  return (dbp ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' }); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  }));
}
function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | null> {
  return db().then((d) => new Promise<T | null>((resolve) => {
    if (!d) return resolve(null);
    try {
      const t = d.transaction(STORE, mode), r = f(t.objectStore(STORE));
      t.oncomplete = () => resolve(r ? r.result : null);
      t.onerror = () => resolve(null);
      t.onabort = () => resolve(null);
    } catch { resolve(null); }
  }));
}

const recs = new Map<string, Rec>();
const blobs = new Map<string, Blob>();
const urls = new Map<string, string>();
const running = new Map<string, AbortController>();
let snapshot = new Map<string, Att[]>();
const subs = new Set<() => void>();
function emit() {
  const m = new Map<string, Att[]>();
  for (const r of [...recs.values()].sort((a, b) => a.createdAt - b.createdAt)) {
    const { blob: _b, ...a } = r;
    const url = urls.get(r.key);
    (m.get(r.agentId) ?? m.set(r.agentId, []).get(r.agentId)!).push(url ? { ...a, url } : a);
  }
  snapshot = m;
  for (const f of subs) f();
}
/** Saved: the record (and its file, the first time); a failure to keep the file is remembered as `persisted:false`. */
async function save(r: Rec, withBlob = false) {
  const { blob: _b, ...meta } = r;
  const b = withBlob ? blobs.get(r.key) : undefined;
  if (b) {
    const ok = await tx('readwrite', (s) => s.put({ ...meta, blob: b }));
    if (ok !== null) return;
  }
  // Without the file (it is too big for this device's storage, or it is done): keep the file that is stored, if any.
  await tx('readwrite', (s) => {
    const g = s.get(r.key);
    g.onsuccess = () => s.put({ ...meta, ...(g.result?.blob && r.status !== 'done' ? { blob: g.result.blob } : {}) });
  });
}
const drop = (key: string) => tx('readwrite', (s) => s.delete(key));

const EMPTY: Att[] = [];
/** The attachments in a chat's composer, live. */
export function useAttachments(agentId: string): Att[] {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => snapshot.get(agentId) ?? EMPTY);
}

/** Attach files to a chat's next message: kept here at once, then uploaded. */
export function attach(agentId: string, files: File[]) {
  for (const f of files) {
    const key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const name = f.name && f.name !== 'image.png' ? f.name : `pasted-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.png`;
    const r: Rec = { key, agentId, name, size: f.size, type: f.type, status: 'uploading', progress: 0, createdAt: Date.now() };
    recs.set(key, r); blobs.set(key, f);
    if (f.type.startsWith('image/')) urls.set(key, URL.createObjectURL(f));
    emit();
    void save(r, true).then(() => run(key));
  }
}

/** Take a chat's uploaded attachments for the message being sent: they leave the composer (and this device's store) now. */
export function take(agentId: string): Att[] {
  const out = (snapshot.get(agentId) ?? []).filter((a) => a.status === 'done' && a.up);
  for (const a of out) forget(a.key);
  if (out.length) emit();
  return out;
}
/** The files waiting in a chat's message box, whatever their state. */
export const attached = (agentId: string): Att[] => snapshot.get(agentId) ?? [];
export const uploading = (agentId: string) => (snapshot.get(agentId) ?? []).some((a) => a.status === 'uploading');

/** Remove one (the ✕): an upload under way stops, and the box drops what it had of it. */
export function remove(key: string) { forget(key); emit(); }
function forget(key: string) {
  running.get(key)?.abort(); running.delete(key);
  recs.delete(key); blobs.delete(key);
  const u = urls.get(key); if (u) URL.revokeObjectURL(u); urls.delete(key);
  void drop(key);
}

/** A failed one, again. */
export function retry(key: string) { const r = recs.get(key); if (r && r.status === 'failed') { set(key, { status: 'uploading', error: undefined }); void run(key); } }

function set(key: string, p: Partial<Rec>, persist = true) {
  const r = recs.get(key);
  if (!r) return;
  Object.assign(r, p);
  emit();
  if (persist) void save(r);
}

/** Upload one: over the direct socket when there is one (it resumes), else over HTTP. One tab at a time. */
async function run(key: string) {
  if (running.has(key) || !recs.has(key)) return;
  if (getState().demo) { // demo mode: a pretend upload
    const r = recs.get(key)!;
    let p = 0;
    const t = setInterval(() => { p += 0.25; if (!recs.has(key)) return clearInterval(t); if (p < 1) return set(key, { progress: p }, false); clearInterval(t);
      set(key, { status: 'done', progress: 1, up: { path: `/demo/.ccc/uploads/${r.name}`, rel: `.ccc/uploads/${r.name}`, kind: r.type.startsWith('image/') ? 'image' : /pdf/.test(r.type) ? 'pdf' : 'file', bytes: r.size } }, false); }, 150);
    return;
  }
  const ac = new AbortController();
  running.set(key, ac);
  const go = async () => {
    const r = recs.get(key), blob = blobs.get(key);
    if (!r || ac.signal.aborted) return;
    if (!blob) { set(key, { status: 'lost', error: 'The file is no longer on this device: attach it again' }); return; }
    let lastSave = 0;
    // Asked first: the box may already have it, under this attachment's key (a retry, a reload) or by its bytes
    // (the same file attached before, in any chat). Then nothing is uploaded at all.
    if (!r.sha256 && !r.state?.token) { r.sha256 = await sha256(blob); if (r.sha256) void save(r); }
    if (ac.signal.aborted || !recs.has(key)) return;
    const had = await api.uploadHave(r.agentId, { idem: key, sha256: r.sha256, size: r.size, name: r.name, type: r.type }).catch(() => null);
    if (ac.signal.aborted || !recs.has(key)) return;
    if (had && 'path' in had) {
      if (!r.type.startsWith('image/')) blobs.delete(key);
      set(key, { status: 'done', progress: 1, up: had, state: undefined });
      return;
    }
    const onProgress = (p: number) => { const x = recs.get(key); if (x && x.status === 'uploading') { x.progress = p; emit(); } };
    try {
      const up = await directUpload(r.agentId, blob, r.name, onProgress, {
        state: r.state, signal: ac.signal, key,
        onState: (s) => { const x = recs.get(key); if (!x) return; x.state = s; if (Date.now() - lastSave > 1000) { lastSave = Date.now(); void save(x); } },
      }) ?? (r.state?.token ? await httpResume(r.agentId, blob, r.state.token, onProgress, ac.signal, (s) => { const x = recs.get(key); if (x) { x.state = s; void save(x); } }) : null)
        ?? await xhrUpload(r.agentId, blob, r.name, onProgress, ac.signal, key);
      if (ac.signal.aborted || !recs.has(key)) return;
      if (!r.type.startsWith('image/')) blobs.delete(key); // done: the file needn't stay on the phone (images keep their preview)
      set(key, { status: 'done', progress: 1, up, state: undefined });
    } catch (e: any) {
      if (ac.signal.aborted || e?.name === 'AbortError' || !recs.has(key)) return;
      const msg = e?.status === 413 ? `${r.name} is over 200 MB` : `Upload of ${r.name} failed: ${e?.message ?? e}`;
      toast(msg, 'error');
      set(key, { status: 'failed', error: msg });
    }
  };
  try {
    // Another tab of this app may be uploading the same one: let it.
    const locks = (navigator as any).locks;
    if (locks?.request) await locks.request(`ccc-att-${key}`, { ifAvailable: true }, async (lock: unknown) => { if (lock) await go(); });
    else await go();
  } finally { if (running.get(key) === ac) running.delete(key); }
}

/**
 * A file's SHA-256 (hex), or undefined: no WebCrypto here (a plain-http page), or the file is too big to read into
 * memory at once on a phone. Without it the box still keeps one copy; only the instant "already there" is lost.
 */
const HASH_MAX = 64 * 1024 * 1024;
async function sha256(b: Blob): Promise<string | undefined> {
  if (b.size > HASH_MAX || !globalThis.crypto?.subtle) return undefined;
  try {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()));
    return Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('');
  } catch { return undefined; }
}

/**
 * The rest of an upload the direct socket started, over HTTP (the page moved to Funnel during an outage): the box
 * still has what it was sent, so this carries on from there in pieces, not from 0. null: the box no longer has
 * it (restarted, or too long ago), and the caller uploads it whole.
 */
const RESUME_PIECE = 1024 * 1024;
async function httpResume(agentId: string, file: Blob, token: string, onProgress: (p: number) => void, signal: AbortSignal, onState: (s: UpState | undefined) => void): Promise<Upload | null> {
  const url = (off: number) => `/api/agents/${encodeURIComponent(agentId)}/upload?spool=${encodeURIComponent(token)}&offset=${off}`;
  const post = (off: number, body: Blob | null, base: number) => new Promise<any>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url(off));
    x.withCredentials = true;
    x.setRequestHeader('content-type', 'application/octet-stream');
    x.setRequestHeader('x-ccc', '1');
    if (body) x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.min(0.99, (base + e.loaded) / file.size)); };
    x.onload = () => { let d: any = {}; try { d = JSON.parse(x.responseText); } catch { /* ignore */ } if (x.status >= 200 && x.status < 300) resolve(d); else reject(new ApiError(x.status, d?.error ?? `HTTP ${x.status}`)); };
    x.onerror = () => reject(new ApiError(0, 'network'));
    x.onabort = () => reject(new DOMException('cancelled', 'AbortError'));
    signal.addEventListener('abort', () => x.abort(), { once: true });
    x.send(body);
  });
  let r: any;
  try { r = await post(-1, null, 0); } catch (e: any) { if (e?.status === 410) { onState(undefined); return null; } throw e; }
  while (!r.path) {
    const off = Number(r.offset);
    if (!Number.isSafeInteger(off) || off < 0 || off >= file.size) { onState(undefined); return null; }
    onState({ token, offset: off });
    onProgress(Math.min(0.99, off / file.size));
    r = await post(off, file.slice(off, off + RESUME_PIECE), off);
  }
  return r as Upload;
}

/** The same upload route over HTTP, with progress (no resume: a new try starts from the beginning). */
function xhrUpload(agentId: string, file: Blob, name: string, onProgress: (p: number) => void, signal: AbortSignal, key: string): Promise<Upload> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/agents/${encodeURIComponent(agentId)}/upload`);
    x.withCredentials = true;
    x.setRequestHeader('content-type', file.type || 'application/octet-stream');
    x.setRequestHeader('x-filename', encodeURIComponent(name));
    x.setRequestHeader('x-ccc', '1');
    x.setRequestHeader('x-ccc-key', key);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.min(0.99, e.loaded / e.total)); };
    const t0 = performance.now();
    x.onload = () => {
      const s = (performance.now() - t0) / 1000;
      if (file.size > 500_000) reportEvent('upload', `over HTTP (${getState().link ?? 'no link yet'}): ${(file.size / 1e6).toFixed(1)} MB in ${s.toFixed(1)} s (${(file.size * 8 / 1e6 / s).toFixed(1)} Mbps)`);
      let data: any = {}; try { data = JSON.parse(x.responseText); } catch { /* ignore */ }
      if (x.status >= 200 && x.status < 300) resolve(data as Upload);
      else reject(new ApiError(x.status, data?.error ?? `HTTP ${x.status}`));
    };
    x.onerror = () => reject(new ApiError(0, 'network'));
    x.onabort = () => reject(new DOMException('cancelled', 'AbortError'));
    signal.addEventListener('abort', () => x.abort(), { once: true });
    x.send(file);
  });
}

/**
 * At start: every attachment kept on this device is back in its chat's composer, and the unfinished ones carry on.
 * `legacy`: attachments an older version kept in sessionStorage (uploaded ones only), moved over once.
 */
export async function initAttachments() {
  const all = (await tx<Rec[]>('readonly', (s) => s.getAll() as IDBRequest<Rec[]>)) ?? [];
  for (const r of all) {
    if (recs.has(r.key)) continue;
    const { blob, ...meta } = r;
    recs.set(r.key, { ...meta, ...(meta.status === 'uploading' && !blob ? { status: 'lost', error: 'The file is no longer on this device: attach it again' } : {}) });
    if (blob) { blobs.set(r.key, blob); if (r.type.startsWith('image/')) urls.set(r.key, URL.createObjectURL(blob)); }
  }
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)!;
      const m = /^ccc\.draft\.(.+)\.files$/.exec(k);
      if (!m) continue;
      const old = JSON.parse(sessionStorage.getItem(k) ?? '[]') as { key: string; name: string; size: number; up?: Upload }[];
      for (const o of old) if (o.up && !recs.has(o.key)) { const r: Rec = { key: o.key, agentId: m[1], name: o.name, size: o.size, type: '', status: 'done', progress: 1, up: o.up, createdAt: Date.now() }; recs.set(r.key, r); void save(r); }
      sessionStorage.removeItem(k);
    }
  } catch { /* no sessionStorage */ }
  emit();
  for (const r of recs.values()) if (r.status === 'uploading') void run(r.key);
}

/**
 * A chat's unsent draft text, kept with its attachments: in localStorage, so it survives the app being killed
 * (sessionStorage doesn't), read at once when the composer opens, and gone at sign-out. An older version's draft
 * in sessionStorage is picked up once.
 */
const draftKey = (agentId: string) => `ccc.draft.${agentId}`;
export function loadDraft(agentId: string): string {
  try {
    const k = draftKey(agentId), old = sessionStorage.getItem(k);
    if (old !== null) { sessionStorage.removeItem(k); if (old && !localStorage.getItem(k)) localStorage.setItem(k, old); }
    return localStorage.getItem(k) ?? '';
  } catch { return ''; }
}
export function saveDraft(agentId: string, text: string) {
  try { if (text) localStorage.setItem(draftKey(agentId), text); else localStorage.removeItem(draftKey(agentId)); } catch { /* full or blocked */ }
}

/** Signed out: nothing of this account's stays on the device (attachments and drafts). */
export async function clearAttachments() {
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('ccc.draft.')) localStorage.removeItem(k); } catch { /* none */ }
  for (const k of [...recs.keys()]) forget(k);
  emit();
  await tx('readwrite', (s) => s.clear());
}
