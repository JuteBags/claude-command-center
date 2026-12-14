// File explorer for an agent's folder: list, read (raw bytes), write text with a conflict check.
// Reads and writes stay inside the agent's folder; images may also be read from anywhere so Markdown
// answers can embed screenshots and plots by absolute path. Files are never served as active content.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';
import { execFile } from 'node:child_process';
import { CCC_HOME } from './config.ts';
import { HttpError } from './agents.ts';
import type { Blobs } from './blobs.ts';

const MAX_READ = 5 * 1024 * 1024;
const MAX_WRITE = 2 * 1024 * 1024;
const HIDDEN = new Set(['.git', 'node_modules', '__pycache__', '.venv', '.next', 'dist', '.DS_Store']);
const IMAGE: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
};
const OTHER: Record<string, string> = { '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };

// Media and PDFs are streamed (any size, with Range so phones can play and seek), never read into memory.
const MEDIA: Record<string, string> = {
  ...OTHER, '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska',
  '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac',
};
const sha1 = (b: Buffer | string) => crypto.createHash('sha1').update(b).digest('hex');

function real(p: string): string {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

/** Resolve a path given relative to the agent's folder (or absolute) and say whether it is inside it. */
export function resolveIn(root: string, p: string | null): { abs: string; inside: boolean; rootReal: string } {
  const rootReal = real(root);
  const abs = real(path.isAbsolute(p ?? '') ? (p as string) : path.join(rootReal, p ?? '.'));
  const rel = path.relative(rootReal, abs);
  const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  return { abs, inside, rootReal };
}

export function list(root: string, p: string | null, all: boolean) {
  const { abs, inside, rootReal } = resolveIn(root, p);
  if (!inside) throw new HttpError(403, 'outside the agent folder');
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { throw new HttpError(404, 'no such folder'); }
  const out = entries
    .filter((e) => all || !HIDDEN.has(e.name))
    .slice(0, 2000)
    .map((e) => {
      const full = path.join(abs, e.name);
      let size = 0, mtime = 0, dir = e.isDirectory(), exec = false, broken = false;
      try {
        const st = fs.statSync(full); size = st.size; mtime = st.mtimeMs; dir = st.isDirectory();
        exec = st.isFile() && (st.mode & 0o111) !== 0;
      } catch { broken = true; /* a link to nothing */ }
      // For the colours in the list (docs/VISUAL.md "Files"): what it is, not just its name.
      let link: string | null = null;
      if (e.isSymbolicLink()) { try { link = fs.readlinkSync(full); } catch { link = '?'; } }
      let writable = true;
      if (!broken) { try { fs.accessSync(full, fs.constants.W_OK); } catch { writable = false; } }
      const repo = dir && fs.existsSync(path.join(full, '.git'));
      return { name: e.name, dir, size, mtime: Math.round(mtime), exec, writable, link, broken, repo };
    })
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  const rel = path.relative(rootReal, abs);
  return { root: rootReal, path: rel === '' ? '.' : rel.split(path.sep).join('/'), parent: rel === '' ? null : path.dirname(rel).split(path.sep).join('/') || '.', entries: out };
}

/**
 * `view` = render an .html/.htm file as a page for the Artifacts preview: text/html, but under a CSP sandbox
 * with scripts and no same-origin, so it runs in an opaque origin (no cookies, no API, no top navigation).
 */
export function read(root: string, p: string | null, res: http.ServerResponse, view = false, req?: http.IncomingMessage, w = 0) {
  if (w && p && THUMBABLE.test(p)) return thumb(root, p, res, w, req);
  if (view && p && /\.pdf$/i.test(p)) {
    // A PDF for the Artifacts preview: the browser's own viewer, streamed (no 5 MB limit), never as a page of ours.
    const { abs, inside } = resolveIn(root, p);
    if (!inside) throw new HttpError(403, 'outside the agent folder');
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { throw new HttpError(404, 'no such file'); }
    if (!st.isFile()) throw new HttpError(400, 'not a file');
    res.writeHead(200, {
      'content-type': 'application/pdf', 'content-length': st.size, 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': "frame-ancestors 'self'",
      'content-disposition': `inline; filename="${path.basename(abs).replace(/[^\w.-]/g, '_')}"`,
    });
    fs.createReadStream(abs).pipe(res);
    return;
  }
  if (view && p && /\.html?$/i.test(p)) {
    const { abs, inside } = resolveIn(root, p);
    if (!inside) throw new HttpError(403, 'outside the agent folder');
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { throw new HttpError(404, 'no such file'); }
    if (!st.isFile()) throw new HttpError(400, 'not a file');
    if (st.size > MAX_READ) throw new HttpError(413, 'too large to preview');
    const buf = fs.readFileSync(abs);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'content-length': buf.length, 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN',
      'content-security-policy': "sandbox allow-scripts allow-popups; default-src 'none'; script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; style-src 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; font-src https://fonts.gstatic.com data:; img-src data: blob: https:; media-src data: blob:; frame-ancestors 'self'",
    });
    return void res.end(buf);
  }
  return readRaw(root, p, res, req);
}

/** What Claude can do with an upload: look at it (image), read it (pdf), or work with the file by path (anything else). */
export type UploadKind = 'image' | 'pdf' | 'video' | 'audio' | 'archive' | 'file';
export const MAX_UPLOAD = 200 * 1024 * 1024;

function kindOf(ext: string): UploadKind {
  if (IMAGE[ext] && ext !== '.svg') return 'image';
  if (ext === '.pdf') return 'pdf';
  if (/^\.(mp4|webm|mov|mkv|avi|m4v)$/.test(ext)) return 'video';
  if (/^\.(mp3|wav|m4a|ogg|opus|flac|aac)$/.test(ext)) return 'audio';
  if (/^\.(zip|tar|gz|tgz|bz2|xz|7z|rar|zst)$|^\.tar\./.test(ext)) return 'archive';
  return 'file';
}

export interface Upload { path: string; rel: string; kind: UploadKind; bytes: number; sha256: string }

/** A new name for an upload in `<root>/.ccc/uploads/`: its own extension (or the content type's), never reused. */
function uploadName(root: string, name: string, contentType: string): { file: string; ext: string; dir: string } {
  const type = contentType.split(';')[0].trim().toLowerCase();
  let ext = (/\.tar\.(gz|bz2|xz|zst)$/i.exec(name || '')?.[0] ?? path.extname(name || '')).toLowerCase().replace(/[^.\w]/g, '').slice(0, 10);
  if (!ext) ext = Object.entries({ ...IMAGE, ...OTHER }).find(([, t]) => t === type)?.[0] ?? '';
  const base = path.basename(name || 'upload').replace(/(\.tar)?\.[^.]*$/i, '').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'upload';
  const dir = path.join(real(root), '.ccc', 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  return { file: path.join(dir, `${stamp}-${base}-${crypto.randomBytes(2).toString('hex')}${ext}`), ext, dir };
}

/**
 * Save an upload (any type) into `<root>/.ccc/uploads/`, streamed to disk once: the bytes go to their blob (by
 * SHA-256, kept once for the whole box) and the upload's name is a hard link to it. The name keeps its extension
 * (from the file name, or from the content type for pasted images). Returns its absolute path, what kind it is (so
 * the message can say how to use it) and its hash.
 */
export async function saveUpload(root: string, name: string, contentType: string, body: NodeJS.ReadableStream, blobs: Blobs): Promise<Upload> {
  const { file, ext } = uploadName(root, name, contentType);
  const b = await blobs.ingest(body as AsyncIterable<Buffer>, (bytes) => {
    if (bytes > MAX_UPLOAD) throw new HttpError(413, `uploads are limited to ${MAX_UPLOAD / 1024 / 1024} MB`);
  });
  if (!b.bytes) throw new HttpError(400, 'empty file');
  const at = nameBlob(blobs, b.blob, file, () => uploadName(root, name, contentType).file);
  return { path: at, rel: path.relative(real(root), at).split(path.sep).join('/'), kind: kindOf(ext), bytes: b.bytes, sha256: b.sha256 };
}

/** A blob's new name; never over an existing file (two uploads of one name in the same second: another name). */
function nameBlob(blobs: Blobs, blob: string, file: string, another: () => string): string {
  for (let i = 0; ; i++) {
    try { blobs.name(blob, file); return file; } catch (e: any) { if (e?.code !== 'EEXIST' || i >= 5) throw e; file = another(); }
  }
}

/** The same upload again (the page sent its hash first, and the box has those bytes): a new name, no upload. */
export function linkUpload(root: string, name: string, contentType: string, blobs: Blobs, sha256: string, size: number): Upload | null {
  const blob = blobs.find(sha256, size);
  if (!blob) return null;
  const { file, ext } = uploadName(root, name, contentType);
  const at = nameBlob(blobs, blob, file, () => uploadName(root, name, contentType).file);
  return { path: at, rel: path.relative(real(root), at).split(path.sep).join('/'), kind: kindOf(ext), bytes: size, sha256 };
}

function readRaw(root: string, p: string | null, res: http.ServerResponse, req?: http.IncomingMessage) {
  if (!p) throw new HttpError(400, 'path required');
  const { abs, inside } = resolveIn(root, p);
  const ext = path.extname(abs).toLowerCase();
  if (!inside && !IMAGE[ext]) throw new HttpError(403, 'outside the agent folder (only images may be read from elsewhere)');
  let st: fs.Stats;
  try { st = fs.statSync(abs); } catch { throw new HttpError(404, 'no such file'); }
  if (!st.isFile()) throw new HttpError(400, 'not a file');
  // Images: cacheable, revalidated by a cheap tag (size + mtime), so a chat redraw costs a 304, not the whole picture.
  const etag = IMAGE[ext] ? `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"` : '';
  if (etag && req?.headers['if-none-match'] === etag) { res.writeHead(304, { etag, 'cache-control': 'private, no-cache' }); return void res.end(); }
  const q = new URL(req?.url ?? '/', 'http://x').searchParams;
  if (q.get('download') === '1') return stream(abs, st, res, req, 'application/octet-stream', 'attachment');
  if (ext === '.pdf' && q.get('info') === '1') return pdfInfo(abs, res);
  if (ext === '.pdf' && Number(q.get('page')) > 0) return void pdfPage(abs, st, res, Number(q.get('page')), Number(q.get('pw')) || 1080, req).catch((e) => {
    if (!res.headersSent) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `could not draw the page: ${String(e?.message ?? e).split('\n')[0]}` })); }
  });
  if (MEDIA[ext]) return stream(abs, st, res, req, MEDIA[ext], 'inline');
  if (st.size > MAX_READ) throw new HttpError(413, `file is ${Math.round(st.size / 1e6)} MB; the limit is 5 MB`);
  const buf = fs.readFileSync(abs);
  // Never let a file run as a page in our origin: no HTML, no scripts. Text goes out as text/plain.
  const type = IMAGE[ext] ?? OTHER[ext] ?? 'text/plain; charset=utf-8';
  res.writeHead(200, {
    'content-type': type,
    'content-length': buf.length,
    'cache-control': etag ? 'private, no-cache' : 'no-store',
    ...(etag ? { etag } : {}),
    'x-ccc-hash': sha1(buf),
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    'content-disposition': `inline; filename="${path.basename(abs).replace(/[^\w.-]/g, '_')}"`,
  });
  res.end(buf);
}

/** A file of any size, streamed, with Range (206) so <video>/<audio> can seek and big downloads can resume. */
function stream(abs: string, st: fs.Stats, res: http.ServerResponse, req: http.IncomingMessage | undefined, type: string, disposition: 'inline' | 'attachment') {
  const head: http.OutgoingHttpHeaders = {
    'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff',
    'content-disposition': `${disposition}; filename="${path.basename(abs).replace(/[^\w.-]/g, '_')}"`,
    // A PDF opened in a tab needs the browser's viewer, which a sandboxed page can't have; everything else is sandboxed.
    ...(type === 'application/pdf' ? { 'content-security-policy': "frame-ancestors 'self'" } : { 'content-security-policy': "default-src 'none'; sandbox" }),
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req?.headers.range ?? ''));
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (start >= st.size || start > end) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return void res.end(); }
    res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${st.size}`, 'content-length': end - start + 1 });
    if (req?.method === 'HEAD') return void res.end();
    return void fs.createReadStream(abs, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...head, 'content-length': st.size });
  if (req?.method === 'HEAD') return void res.end();
  fs.createReadStream(abs).pipe(res);
}

// ---- PDFs on phones: mobile browsers have no PDF viewer, so the page asks for each page as a PNG (pdftoppm),
// made once and kept in $CCC_HOME/thumbs like the image previews.
function pdfInfo(abs: string, res: http.ServerResponse) {
  execFile('pdfinfo', [abs], { timeout: 15_000 }, (e, out) => {
    const pages = Number(/^Pages:\s+(\d+)/m.exec(String(out ?? ''))?.[1] ?? 0);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(e ? { pages: 0, error: 'pdfinfo failed (is poppler-utils installed?)' } : { pages }));
  });
}
async function pdfPage(abs: string, st: fs.Stats, res: http.ServerResponse, page: number, pw: number, req?: http.IncomingMessage) {
  const width = Math.min(2400, Math.max(320, Math.round(pw / 160) * 160));
  const key = sha1(Buffer.from(`${abs}|${st.size}|${st.mtimeMs}|p${page}|${width}`)).slice(0, 24);
  const out = path.join(CCC_HOME, 'thumbs', `${key}.png`), etag = `"p${key}"`;
  if (req?.headers['if-none-match'] === etag) { res.writeHead(304, { etag, 'cache-control': 'private, no-cache' }); return void res.end(); }
  if (!fs.existsSync(out)) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const base = `${out}.${process.pid}.tmp`;
    await new Promise<void>((ok, bad) => execFile('pdftoppm', ['-png', '-singlefile', '-f', String(page), '-l', String(page), '-scale-to-x', String(width), '-scale-to-y', '-1', abs, base],
      { timeout: 60_000 }, (e) => (e ? bad(e) : ok())));
    fs.renameSync(`${base}.png`, out);
  }
  const buf = fs.readFileSync(out);
  res.writeHead(200, { 'content-type': 'image/png', 'content-length': buf.length, 'cache-control': 'private, no-cache', etag, 'x-content-type-options': 'nosniff' });
  res.end(buf);
}

// ---- Previews: chat shows images small, so it asks for ?w=<px> and gets a WebP that size (made once with ffmpeg,
// kept in $CCC_HOME/thumbs keyed by path, size, mtime and width) instead of the multi-MB original.
const THUMBABLE = /\.(png|jpe?g|webp|bmp|avif)$/i;
const MAX_THUMB_SRC = 60 * 1024 * 1024;
const making = new Map<string, Promise<void>>();
function thumbFile(abs: string, st: fs.Stats, width: number) {
  const key = sha1(Buffer.from(`${abs}|${st.size}|${st.mtimeMs}|${width}`)).slice(0, 24);
  return { key, out: path.join(CCC_HOME, 'thumbs', `${key}.webp`) };
}
function makeThumb(abs: string, st: fs.Stats, width: number): Promise<void> {
  const { key, out } = thumbFile(abs, st, width);
  if (fs.existsSync(out)) return Promise.resolve();
  let job = making.get(key);
  if (!job) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const tmp = `${out}.${process.pid}.tmp.webp`;
    job = new Promise<void>((ok, bad) => execFile('ffmpeg', ['-v', 'error', '-y', '-i', abs, '-vf', `scale='min(iw,${width})':-2:flags=lanczos`, '-frames:v', '1', '-c:v', 'libwebp', '-quality', width >= 1600 ? '85' : '74', tmp],
      { timeout: 30_000 }, (e) => { if (e) { fs.rmSync(tmp, { force: true }); bad(e); } else { fs.renameSync(tmp, out); ok(); } }))
      .finally(() => making.delete(key));
    making.set(key, job);
  }
  return job;
}
const LARGE = 2400; // the viewer's size
async function thumb(root: string, p: string, res: http.ServerResponse, w: number, req?: http.IncomingMessage) {
  const { abs } = resolveIn(root, p); // images may come from anywhere, as in readRaw
  let st: fs.Stats;
  try { st = fs.statSync(abs); } catch { throw new HttpError(404, 'no such file'); }
  if (!st.isFile()) throw new HttpError(400, 'not a file');
  if (st.size > MAX_THUMB_SRC) throw new HttpError(413, 'image too large');
  const width = Math.min(LARGE, Math.max(160, Math.round(w / 80) * 80));
  const { key, out } = thumbFile(abs, st, width);
  // A chat preview was asked for: get the viewer's large copy ready too, so a tap opens it without waiting.
  if (width < LARGE) setTimeout(() => { makeThumb(abs, st, LARGE).catch(() => {}); }, 50);
  const etag = `"t${key}"`;
  if (req?.headers['if-none-match'] === etag) { res.writeHead(304, { etag, 'cache-control': 'private, no-cache' }); return void res.end(); }
  try { await makeThumb(abs, st, width); } catch { return readRaw(root, p, res, req); } // no ffmpeg / odd file: the original
  const buf = fs.readFileSync(out);
  res.writeHead(200, { 'content-type': 'image/webp', 'content-length': buf.length, 'cache-control': 'private, no-cache', etag, 'x-content-type-options': 'nosniff' });
  res.end(buf);
}

export function write(root: string, p: string, content: string, hash: string | undefined) {
  if (!p) throw new HttpError(400, 'path required');
  if (typeof content !== 'string') throw new HttpError(400, 'content must be text');
  if (Buffer.byteLength(content) > MAX_WRITE) throw new HttpError(413, 'too large (2 MB limit)');
  const { abs, inside } = resolveIn(root, p);
  if (!inside) throw new HttpError(403, 'outside the agent folder');
  let current: Buffer | null = null;
  try { current = fs.readFileSync(abs); } catch { /* new file */ }
  if (current && hash !== undefined && sha1(current) !== hash) throw Object.assign(new HttpError(409, 'changed on disk'), { hash: sha1(current) });
  if (!current && hash) throw Object.assign(new HttpError(409, 'changed on disk'), { hash: null });
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.ccc-${process.pid}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, abs);
  return { hash: sha1(content), path: abs };
}

/** New, empty folder (parents too). 409 if something is already there. */
export function mkdir(root: string, p: string) {
  if (!p) throw new HttpError(400, 'path required');
  const { abs, inside } = resolveIn(root, p);
  if (!inside) throw new HttpError(403, 'outside the agent folder');
  if (fs.existsSync(abs)) throw new HttpError(409, 'something with that name is already there');
  fs.mkdirSync(abs, { recursive: true });
  return { path: abs };
}

/** New file; never overwrites (409 if it exists). */
export function create(root: string, p: string, content = '') {
  if (!p) throw new HttpError(400, 'path required');
  const { abs, inside } = resolveIn(root, p);
  if (!inside) throw new HttpError(403, 'outside the agent folder');
  if (fs.existsSync(abs)) throw new HttpError(409, 'a file with that name is already there');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, { flag: 'wx' });
  return { hash: sha1(content), path: abs };
}

/** Rename or move inside the folder. Never replaces an existing entry. */
export function rename(root: string, from: string, to: string) {
  if (!from || !to) throw new HttpError(400, 'from and to required');
  const a = resolveIn(root, from), b = resolveIn(root, to);
  if (!a.inside || !b.inside) throw new HttpError(403, 'outside the agent folder');
  if (a.abs === a.rootReal) throw new HttpError(400, 'cannot rename the agent folder itself');
  if (!fs.existsSync(a.abs)) throw new HttpError(404, 'no such file or folder');
  if (fs.existsSync(b.abs)) throw new HttpError(409, 'something with that name is already there');
  fs.mkdirSync(path.dirname(b.abs), { recursive: true });
  fs.renameSync(a.abs, b.abs);
  return { path: b.abs };
}

/** "Delete" = move into trashDir (recoverable). Returns where it went. */
export function trash(root: string, p: string, trashDir: string) {
  if (!p) throw new HttpError(400, 'path required');
  const { abs, inside, rootReal } = resolveIn(root, p);
  if (!inside) throw new HttpError(403, 'outside the agent folder');
  if (abs === rootReal) throw new HttpError(400, 'cannot delete the agent folder itself');
  if (!fs.existsSync(abs)) throw new HttpError(404, 'no such file or folder');
  const dest = path.join(trashDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${path.basename(abs)}`);
  fs.mkdirSync(trashDir, { recursive: true, mode: 0o700 });
  try { fs.renameSync(abs, dest); }
  catch { fs.cpSync(abs, dest, { recursive: true }); fs.rmSync(abs, { recursive: true, force: true }); } // across disks
  return { trashedTo: dest };
}
