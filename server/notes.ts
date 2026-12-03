// Notes (#21): the owner's own notes, local and in plain files, so Obsidian or any editor can open them.
//
//   $CCC_HOME/notes/<slug>/note.md        the text (Markdown); its first "# heading" is the title
//                          media/         attachments, as uploaded (photos, video, audio, documents)
//                          voice/         recordings (16 kHz mono WAV) + a .json beside each (transcript, clip)
//
// The folder is the truth: no index, so a note an agent or another editor changed shows as it is on disk.
// Agents read notes by path (`#slug` in a message gives them the folder) and write through `ccc note`.
// Recordings are always kept; the transcript comes from cfg.transcribeUrl when it is set and answering,
// otherwise it waits as "pending" and can be retried.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';
import { CCC_HOME, type Config } from './config.ts';
import { HttpError } from './agents.ts';
import { saveUpload, type UploadKind } from './files.ts';

export const NOTES_DIR = path.join(CCC_HOME, 'notes');
const TRASH = path.join(CCC_HOME, 'trash');
const MAX_TEXT = 2 * 1024 * 1024;
/** 20 minutes of 16 kHz mono 16-bit WAV, with room for the header. */
export const MAX_VOICE_BYTES = 44 + 20 * 60 * 16000 * 2 + 4096;
const SLUG = /^[a-z][a-z0-9-]{0,47}$/;

const sha1 = (b: Buffer | string) => crypto.createHash('sha1').update(b).digest('hex');

/** A folder name from a title: lowercase words joined by dashes, always starting with a letter (so "#21" is never a note). */
export function slugify(title: string): string {
  const s = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return !s ? 'note' : /^[a-z]/.test(s) ? s : `note-${s}`.slice(0, 40);
}

function dirOf(slug: string): string {
  if (!SLUG.test(slug)) throw new HttpError(400, 'bad note name');
  const d = path.join(NOTES_DIR, slug);
  if (!fs.existsSync(path.join(d, 'note.md'))) throw new HttpError(404, 'no such note');
  return d;
}

/** A path inside a note's folder (media/… or voice/…), never outside it, never through a link. */
function fileIn(slug: string, rel: string): string {
  const d = dirOf(slug);
  const clean = path.posix.normalize(String(rel ?? '').replace(/\\/g, '/'));
  if (!/^(media|voice)\/[^/]+$/.test(clean)) throw new HttpError(400, 'only files in media/ or voice/');
  const abs = path.join(d, clean);
  let st: fs.Stats;
  try { st = fs.lstatSync(abs); } catch { throw new HttpError(404, 'no such file'); }
  if (!st.isFile()) throw new HttpError(400, 'not a file');
  return abs;
}

export function titleOf(text: string, slug: string): string {
  return /^#\s+(.+?)\s*#*\s*$/m.exec(text.slice(0, 2000))?.[1]?.trim() || slug;
}

export interface NoteSummary { slug: string; title: string; updated: number; excerpt: string; files: number; voice: number; dir: string }

function summary(slug: string): NoteSummary | null {
  const d = path.join(NOTES_DIR, slug);
  let text: string, updated: number;
  try { text = fs.readFileSync(path.join(d, 'note.md'), 'utf8'); updated = fs.statSync(path.join(d, 'note.md')).mtimeMs; } catch { return null; }
  const count = (sub: string, f: (n: string) => boolean) => { try { return fs.readdirSync(path.join(d, sub)).filter(f).length; } catch { return 0; } };
  for (const sub of ['media', 'voice']) { try { updated = Math.max(updated, fs.statSync(path.join(d, sub)).mtimeMs); } catch { /* none */ } }
  const body = text.replace(/^#\s+.*$/m, '').replace(/[#>*_`[\]]|\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim();
  return { slug, title: titleOf(text, slug), updated: Math.round(updated), excerpt: body.slice(0, 140), files: count('media', () => true), voice: count('voice', (n) => n.endsWith('.wav')), dir: d };
}

/** All notes, newest first; `q` matches the title and the text (case-insensitive). */
export function list(q = ''): NoteSummary[] {
  let names: string[] = [];
  try { names = fs.readdirSync(NOTES_DIR).filter((n) => SLUG.test(n)); } catch { /* no notes yet */ }
  const needle = q.trim().toLowerCase();
  const out: NoteSummary[] = [];
  for (const n of names) {
    const s = summary(n);
    if (!s) continue;
    if (needle && !s.title.toLowerCase().includes(needle) && !s.slug.includes(needle)) {
      let text = '';
      try { text = fs.readFileSync(path.join(s.dir, 'note.md'), 'utf8'); } catch { /* gone */ }
      if (!text.toLowerCase().includes(needle)) continue;
    }
    out.push(s);
  }
  return out.sort((a, b) => b.updated - a.updated);
}

export function create(title: string, text = ''): NoteSummary {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled';
  fs.mkdirSync(NOTES_DIR, { recursive: true, mode: 0o700 });
  const base = slugify(t);
  for (let i = 1; i < 1000; i++) {
    const slug = i === 1 ? base : `${base.slice(0, 44)}-${i}`;
    const d = path.join(NOTES_DIR, slug);
    try { fs.mkdirSync(d); } catch { continue; }
    fs.writeFileSync(path.join(d, 'note.md'), `# ${t}\n\n${text ? `${text.trim()}\n` : ''}`, { flag: 'wx' });
    return summary(slug)!;
  }
  throw new HttpError(409, 'too many notes with that name');
}

export interface VoiceMeta {
  name: string; rel: string; recorded: string; seconds: number;
  over?: { clip: string; from: number; to?: number };
  status: 'done' | 'pending' | 'failed'; transcript?: string; error?: string;
}
export interface MediaItem { name: string; rel: string; kind: UploadKind; bytes: number }

function readVoice(d: string): VoiceMeta[] {
  let names: string[] = [];
  try { names = fs.readdirSync(path.join(d, 'voice')).filter((n) => n.endsWith('.wav')).sort(); } catch { return []; }
  return names.map((n) => {
    const base = n.replace(/\.wav$/, '');
    try { return { ...JSON.parse(fs.readFileSync(path.join(d, 'voice', `${base}.json`), 'utf8')), name: n, rel: `voice/${n}` }; }
    catch { return { name: n, rel: `voice/${n}`, recorded: '', seconds: 0, status: 'pending' as const }; }
  });
}

const KIND: [RegExp, UploadKind][] = [[/\.(png|jpe?g|gif|webp|avif|bmp|heic)$/i, 'image'], [/\.pdf$/i, 'pdf'], [/\.(mp4|webm|mov|mkv|m4v|3gp)$/i, 'video'], [/\.(mp3|wav|m4a|ogg|opus|flac|aac|amr)$/i, 'audio'], [/\.(zip|tar|gz|tgz|7z|rar)$/i, 'archive']];
const kindOf = (n: string): UploadKind => KIND.find(([r]) => r.test(n))?.[1] ?? 'file';

export function get(slug: string) {
  const d = dirOf(slug);
  const text = fs.readFileSync(path.join(d, 'note.md'), 'utf8');
  let media: MediaItem[] = [];
  try {
    media = fs.readdirSync(path.join(d, 'media')).sort().map((n) => {
      let bytes = 0; try { bytes = fs.statSync(path.join(d, 'media', n)).size; } catch { /* gone */ }
      return { name: n, rel: `media/${n}`, kind: kindOf(n), bytes };
    });
  } catch { /* none */ }
  return { slug, title: titleOf(text, slug), dir: d, text, hash: sha1(text), media, voice: readVoice(d) };
}

/** Write the text; `hash` is what the editor last saw, so an agent's change in between is never overwritten (409). */
export function save(slug: string, text: string, hash: string | undefined) {
  if (typeof text !== 'string') throw new HttpError(400, 'text must be a string');
  if (Buffer.byteLength(text) > MAX_TEXT) throw new HttpError(413, 'too large (2 MB limit)');
  const file = path.join(dirOf(slug), 'note.md');
  const cur = fs.readFileSync(file);
  if (hash !== undefined && sha1(cur) !== hash) throw Object.assign(new HttpError(409, 'changed on disk'), { hash: sha1(cur), text: cur.toString('utf8') });
  writeAtomic(file, text);
  return { hash: sha1(text) };
}

function writeAtomic(file: string, text: string) {
  const tmp = `${file}.ccc-${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Add text at the end of a note (attachments, recordings, `ccc note add`). Returns the new text. */
export function append(slug: string, block: string) {
  const file = path.join(dirOf(slug), 'note.md');
  const cur = fs.readFileSync(file, 'utf8');
  const text = `${cur.replace(/\s*$/, '')}\n\n${block.trim()}\n`;
  writeAtomic(file, text);
  return { text, hash: sha1(text) };
}

function moveToTrash(abs: string, label: string) {
  fs.mkdirSync(TRASH, { recursive: true, mode: 0o700 });
  const dest = path.join(TRASH, `${new Date().toISOString().replace(/[:.]/g, '-')}-${label}`);
  try { fs.renameSync(abs, dest); } catch { fs.cpSync(abs, dest, { recursive: true }); fs.rmSync(abs, { recursive: true, force: true }); }
  return dest;
}

/** Deleting is moving to $CCC_HOME/trash, never gone for good. */
export function remove(slug: string) { return { trashedTo: moveToTrash(dirOf(slug), `note-${slug}`) }; }

/** Remove one attachment or recording (and a recording's .json) from the note's folder, and its lines from the text. */
export function removeFile(slug: string, rel: string) {
  const abs = fileIn(slug, rel);
  const dest = moveToTrash(abs, `note-${slug}-${path.basename(abs)}`);
  if (rel.startsWith('voice/')) { const j = abs.replace(/\.wav$/, '.json'); if (fs.existsSync(j)) moveToTrash(j, `note-${slug}-${path.basename(j)}`); }
  const file = path.join(dirOf(slug), 'note.md');
  const cur = fs.readFileSync(file, 'utf8');
  const text = withoutFile(cur, rel);
  if (text !== cur) writeAtomic(file, text);
  return { trashedTo: dest };
}

/** The text without the lines that show a file: its link line, and a recording's quoted transcript under it. */
export function withoutFile(text: string, rel: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    // Only a line that is that file (a recording's "**Voice** · [..](voice/x)" header, or the attachment's own
    // link): a recording spoken over a clip mentions the clip too, and stays when the clip goes.
    const l = lines[i].trim();
    const own = rel.startsWith('voice/') ? l.startsWith('**Voice**') && l.includes(`](${rel})`) : l.endsWith(`](${rel})`) && /^!?\[[^\]]*\]\(/.test(l) && l.indexOf('](') === l.lastIndexOf('](');
    if (!own) { out.push(lines[i]); continue; }
    if (rel.startsWith('voice/')) while (i + 1 < lines.length && lines[i + 1].startsWith('>')) i++;
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** Link text for CCC's own Markdown renderer, which has no escapes: file names are already [\w.-]. */
const md = (s: string) => s.replace(/[[\]()]/g, '');
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** The Markdown an attachment adds to the note: an image shows, anything else is a link (audio and video play). */
export function mediaBlock(m: MediaItem) {
  return m.kind === 'image' ? `![${md(m.name)}](${m.rel})` : `[${md(m.name)}](${m.rel})`;
}

/** The Markdown a recording adds: a playable link, the clip it was spoken over, then the transcript (or "pending"). */
export function voiceBlock(v: VoiceMeta) {
  const when = v.recorded ? new Date(v.recorded).toTimeString().slice(0, 5) : '';
  const over = v.over ? ` · over [${md(path.basename(v.over.clip))}](${v.over.clip}) at ${mmss(v.over.from)}${v.over.to !== undefined ? `–${mmss(v.over.to)}` : ''}` : '';
  const head = `**Voice** · [${[when, mmss(v.seconds)].filter(Boolean).join(' · ')}](${v.rel})${over}`;
  // Not done yet (no transcriber, or it failed): the text just says pending; the reason shows in the note's
  // list of recordings, beside Retry. So the block reads the same until the transcript replaces it.
  const body = v.status === 'done' ? (v.transcript?.trim() || '(nothing heard)') : '*Transcript pending*';
  return `${head}\n${body.split('\n').map((l) => `> ${l}`).join('\n')}`;
}

export async function addMedia(slug: string, name: string, contentType: string, body: NodeJS.ReadableStream) {
  const d = dirOf(slug);
  // saveUpload streams into <root>/.ccc/uploads; give it a scratch root inside the note and move the file into media/.
  const up = await saveUpload(path.join(d, '.incoming'), name, contentType, body);
  fs.mkdirSync(path.join(d, 'media'), { recursive: true });
  const clean = path.basename(name || 'file').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'file';
  const ext = path.extname(up.path);
  let final = path.join(d, 'media', path.extname(clean) ? clean : `${clean}${ext}`);
  for (let i = 2; fs.existsSync(final); i++) final = path.join(d, 'media', `${path.basename(clean, path.extname(clean))}-${i}${path.extname(clean) || ext}`);
  fs.renameSync(up.path, final);
  fs.rmSync(path.join(d, '.incoming'), { recursive: true, force: true });
  const n = path.basename(final);
  const item: MediaItem = { name: n, rel: `media/${n}`, kind: kindOf(n), bytes: up.bytes };
  return { item, ...append(slug, mediaBlock(item)) };
}

const wavSeconds = (b: Buffer) => (b.length > 44 && b.toString('ascii', 0, 4) === 'RIFF' ? Math.max(0, (b.length - 44) / (b.readUInt32LE(28) || 32000)) : 0);

/** Ask the transcriber. Throws with a short reason when it isn't set up or doesn't answer. */
export async function transcribeWav(cfg: Pick<Config, 'transcribeUrl' | 'transcribeLanguage'>, wav: Buffer, seconds: number): Promise<string> {
  if (!cfg.transcribeUrl) throw new Error('no transcriber is set up (transcribeUrl)');
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'note.wav');
  if (cfg.transcribeLanguage) form.append('language', cfg.transcribeLanguage);
  let res: Response;
  try { res = await fetch(cfg.transcribeUrl, { method: 'POST', body: form, signal: AbortSignal.timeout(Math.max(60_000, seconds * 1000)) }); }
  catch (e: any) { throw new Error(e?.name === 'TimeoutError' ? 'the transcriber took too long' : 'the transcriber is not answering'); }
  if (!res.ok) throw new Error(`the transcriber answered ${res.status}`);
  const j = await res.json().catch(() => null) as { text?: unknown } | null;
  if (typeof j?.text !== 'string') throw new Error('the transcriber gave no text');
  return j.text.trim();
}

/** Save a recording (always), transcribe it if possible, and add its block to the note. */
export async function addVoice(cfg: Config, slug: string, wav: Buffer, over?: VoiceMeta['over']) {
  const d = dirOf(slug);
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new HttpError(400, 'not a WAV file');
  if (over && !/^media\/[^/]+$/.test(over.clip)) throw new HttpError(400, 'bad clip');
  fs.mkdirSync(path.join(d, 'voice'), { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
  let base = stamp;
  for (let i = 2; fs.existsSync(path.join(d, 'voice', `${base}.wav`)); i++) base = `${stamp}-${i}`;
  fs.writeFileSync(path.join(d, 'voice', `${base}.wav`), wav, { flag: 'wx' });
  const meta: VoiceMeta = { name: `${base}.wav`, rel: `voice/${base}.wav`, recorded: new Date().toISOString(), seconds: Math.round(wavSeconds(wav) * 10) / 10, ...(over ? { over } : {}), status: 'pending' };
  await runTranscribe(cfg, d, meta, wav);
  return { voice: meta, ...append(slug, voiceBlock(meta)) };
}

async function runTranscribe(cfg: Config, d: string, meta: VoiceMeta, wav: Buffer) {
  const t0 = Date.now();
  try {
    meta.transcript = await transcribeWav(cfg, wav, meta.seconds);
    meta.status = 'done'; delete meta.error;
    console.log(`[notes] transcribed ${meta.seconds} s in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  } catch (e: any) {
    meta.status = cfg.transcribeUrl ? 'failed' : 'pending';
    meta.error = String(e?.message ?? e).slice(0, 200);
    console.warn(`[notes] transcript ${meta.status}: ${meta.error}`);
  }
  const { name: _n, rel: _r, ...keep } = meta;
  fs.writeFileSync(path.join(d, 'voice', meta.name.replace(/\.wav$/, '.json')), JSON.stringify(keep, null, 2) + '\n');
}

/** Try a recording's transcript again; on success its "pending"/"failed" block in the text is replaced. */
export async function retranscribe(cfg: Config, slug: string, rel: string) {
  const abs = fileIn(slug, rel);
  if (!rel.startsWith('voice/') || !abs.endsWith('.wav')) throw new HttpError(400, 'not a recording');
  const d = dirOf(slug);
  const meta = readVoice(d).find((v) => v.rel === rel)!;
  const before = voiceBlock({ ...meta, status: 'pending' });
  await runTranscribe(cfg, d, meta, fs.readFileSync(abs));
  const file = path.join(d, 'note.md');
  const cur = fs.readFileSync(file, 'utf8');
  let text = cur;
  if (meta.status === 'done') {
    const after = voiceBlock(meta);
    // The block as CCC wrote it; if it was edited since, add the transcript under the recording's link instead.
    text = cur.includes(before) ? cur.replace(before, after)
      : cur.includes(`](${rel})`) ? cur.replace(new RegExp(`^(.*\\]\\(${rel.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\).*)$`, 'm'), `$1\n${after.split('\n').slice(1).join('\n')}`)
      : `${cur.replace(/\s*$/, '')}\n\n${after}\n`;
    if (text !== cur) writeAtomic(file, text);
  }
  return { voice: meta, text, hash: sha1(text) };
}

const TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.3gp': 'video/3gpp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8', '.json': 'text/plain; charset=utf-8',
};

/**
 * Serve an attachment or recording, with Range (phones need it to play and seek video and audio). Only
 * media, PDFs and text show inline; anything else (HTML and SVG included) downloads, so nothing runs as a
 * page in CCC's origin.
 */
export function serve(slug: string, rel: string, req: http.IncomingMessage, res: http.ServerResponse, download = false) {
  const abs = fileIn(slug, rel);
  const size = fs.statSync(abs).size;
  const type = TYPES[path.extname(abs).toLowerCase()];
  const name = path.basename(abs).replace(/[^\w.-]/g, '_');
  const headers: Record<string, string | number> = {
    'content-type': type ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=300',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    'content-disposition': `${type && !download ? 'inline' : 'attachment'}; filename="${name}"`,
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    if (!range[1]) { start = Math.max(0, size - Number(range[2])); end = size - 1; }
    if (start >= size || start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return void res.end(); }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    if (req.method === 'HEAD') return void res.end();
    return void fs.createReadStream(abs, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'content-length': size });
  if (req.method === 'HEAD') return void res.end();
  fs.createReadStream(abs).pipe(res);
}

/**
 * `#slug` in a message to an agent: the notes it names (existing ones only, so "#21" or "#todo" that
 * isn't a note stays as it is). The agent is told where each note's folder is.
 */
export function referenced(text: string): NoteSummary[] {
  const seen = new Set<string>();
  const out: NoteSummary[] = [];
  for (const m of text.matchAll(/(?:^|[\s(,])#([a-z][a-z0-9-]{0,47})\b/g)) {
    const slug = m[1].replace(/-+$/, '');
    if (seen.has(slug)) continue;
    seen.add(slug);
    const s = summary(slug);
    if (s) out.push(s);
  }
  return out;
}

export function referenceNote(notes: NoteSummary[]): string {
  return `(Notes referred to: ${notes.map((n) => `#${n.slug} "${n.title}" is the folder ${n.dir}: note.md is the text, with the recordings' transcripts in it; attachments are in media/, recordings in voice/`).join('; ')}. Open them with your Read tool: that folder needs no permission. To add to a note, use the CCC note command from your instructions.)`;
}
