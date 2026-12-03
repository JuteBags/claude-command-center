// Notes (#21): talking to /api/notes. The note's folder on the box is the truth; this only reads and writes it.
import { getState, setState, toast } from './store.ts';
import { ApiError, shortError } from './api.ts';

export type Kind = 'image' | 'pdf' | 'video' | 'audio' | 'archive' | 'file';
export interface NoteSummary { slug: string; title: string; updated: number; excerpt: string; files: number; voice: number; dir: string }
export interface MediaItem { name: string; rel: string; kind: Kind; bytes: number }
export interface VoiceMeta {
  name: string; rel: string; recorded: string; seconds: number;
  over?: { clip: string; from: number; to?: number };
  status: 'done' | 'pending' | 'failed'; transcript?: string; error?: string;
}
export interface Note { slug: string; title: string; dir: string; text: string; hash: string; media: MediaItem[]; voice: VoiceMeta[] }
/** The note's text after the server added to it (an attachment, a recording, a transcript). */
export interface Appended { text: string; hash: string }

const enc = encodeURIComponent;

async function req<T>(method: string, path: string, body?: BodyInit | object, headers: Record<string, string> = {}): Promise<T> {
  if (getState().demo) throw new ApiError(400, 'Notes are not in the demo');
  const raw = body instanceof Blob || body instanceof ArrayBuffer;
  const r = await fetch(path, {
    method, credentials: 'same-origin',
    headers: method === 'GET' ? undefined : { 'x-ccc': '1', ...(raw ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body),
  });
  if (r.status === 401) { setState({ conn: 'login' }); throw new ApiError(401, 'login required'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new ApiError(r.status, data?.error ?? `HTTP ${r.status}`), { data });
  return data as T;
}
/** Same, with the reason shown as a toast on failure. */
async function act<T>(p: Promise<T>): Promise<T> {
  try { return await p; } catch (e: any) { if (e?.status !== 401) toast(shortError(e?.message), 'error'); throw e; }
}

export const notesApi = {
  list: (q = '') => req<{ notes: NoteSummary[]; dir: string; transcriber: boolean }>('GET', `/api/notes${q ? `?q=${enc(q)}` : ''}`),
  create: (title: string) => act(req<NoteSummary>('POST', '/api/notes', { title })),
  get: (slug: string) => req<Note>('GET', `/api/notes/${enc(slug)}`),
  /** 409 = changed on disk since `hash` (an agent added to it): the error carries the text there now. */
  save: (slug: string, text: string, hash: string) => req<{ hash: string }>('PUT', `/api/notes/${enc(slug)}`, { text, hash }),
  remove: (slug: string) => act(req<{ trashedTo: string }>('DELETE', `/api/notes/${enc(slug)}`)),
  removeFile: (slug: string, rel: string) => act(req<Note>('DELETE', `/api/notes/${enc(slug)}/file?path=${enc(rel)}`)),
  attach: (slug: string, file: Blob, name: string) =>
    act(req<Appended & { item: MediaItem }>('POST', `/api/notes/${enc(slug)}/media`, file, { 'content-type': file.type || 'application/octet-stream', 'x-filename': enc(name) })),
  /** A recording (16 kHz mono WAV). `over`: the clip it was spoken over, and where in it. */
  voice: (slug: string, wav: Blob, over?: { clip: string; from: number; to?: number }) => {
    const q = over ? `?clip=${enc(over.clip)}&from=${over.from.toFixed(1)}${over.to !== undefined ? `&to=${over.to.toFixed(1)}` : ''}` : '';
    return act(req<Appended & { voice: VoiceMeta }>('POST', `/api/notes/${enc(slug)}/voice${q}`, wav, { 'content-type': 'audio/wav' }));
  },
  transcribe: (slug: string, rel: string) => act(req<Appended & { voice: VoiceMeta }>('POST', `/api/notes/${enc(slug)}/transcribe`, { path: rel })),
  fileUrl: (slug: string, rel: string, download = false) => `/api/notes/${enc(slug)}/file?path=${enc(rel)}${download ? '&download=1' : ''}`,
};

/** Notes for the composer's #name picker: fetched once, refreshed at most every 30 s. */
let cache: { at: number; notes: NoteSummary[] } | null = null;
export async function noteChoices(): Promise<NoteSummary[]> {
  if (getState().demo) return [];
  if (cache && Date.now() - cache.at < 30_000) return cache.notes;
  try { cache = { at: Date.now(), notes: (await notesApi.list()).notes }; } catch { /* keep the old list */ }
  return cache?.notes ?? [];
}
export const forgetNoteChoices = () => { cache = null; };
