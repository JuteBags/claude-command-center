// File explorer for an agent's folder: list, read (raw bytes), write text with a conflict check.
// Reads and writes stay inside the agent's folder; images may also be read from anywhere so Markdown
// answers can embed screenshots and plots by absolute path. Files are never served as active content.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';
import { HttpError } from './agents.ts';

const MAX_READ = 5 * 1024 * 1024;
const MAX_WRITE = 2 * 1024 * 1024;
const HIDDEN = new Set(['.git', 'node_modules', '__pycache__', '.venv', '.next', 'dist', '.DS_Store']);
const IMAGE: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
};
const OTHER: Record<string, string> = { '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };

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
      let size = 0, mtime = 0;
      try { const st = fs.statSync(path.join(abs, e.name)); size = st.size; mtime = st.mtimeMs; } catch { /* broken link */ }
      return { name: e.name, dir: e.isDirectory(), size, mtime: Math.round(mtime) };
    })
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  const rel = path.relative(rootReal, abs);
  return { root: rootReal, path: rel === '' ? '.' : rel.split(path.sep).join('/'), parent: rel === '' ? null : path.dirname(rel).split(path.sep).join('/') || '.', entries: out };
}

/**
 * `view` = render an .html/.htm file as a page for the Artifacts preview: text/html, but under a CSP sandbox
 * with scripts and no same-origin, so it runs in an opaque origin (no cookies, no API, no top navigation).
 */
export function read(root: string, p: string | null, res: http.ServerResponse, view = false) {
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
  return readRaw(root, p, res);
}

/** Save an uploaded image into `<root>/.ccc/uploads/` (never overwrites). Returns its absolute path. */
export function saveUpload(root: string, name: string, contentType: string, body: Buffer): { path: string; rel: string } {
  const ext = Object.entries(IMAGE).find(([, t]) => t === contentType.split(';')[0].trim())?.[0];
  if (!ext || ext === '.svg') throw new HttpError(415, 'only images (png, jpg, gif, webp, avif, bmp) can be attached');
  if (!body.length) throw new HttpError(400, 'empty file');
  const base = path.basename(name || 'image').replace(/\.[^.]*$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'image';
  const dir = path.join(real(root), '.ccc', 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  const file = path.join(dir, `${stamp}-${base}-${crypto.randomBytes(2).toString('hex')}${ext}`);
  fs.writeFileSync(file, body, { flag: 'wx' });
  return { path: file, rel: path.relative(real(root), file).split(path.sep).join('/') };
}

function readRaw(root: string, p: string | null, res: http.ServerResponse) {
  if (!p) throw new HttpError(400, 'path required');
  const { abs, inside } = resolveIn(root, p);
  const ext = path.extname(abs).toLowerCase();
  if (!inside && !IMAGE[ext]) throw new HttpError(403, 'outside the agent folder (only images may be read from elsewhere)');
  let st: fs.Stats;
  try { st = fs.statSync(abs); } catch { throw new HttpError(404, 'no such file'); }
  if (!st.isFile()) throw new HttpError(400, 'not a file');
  if (st.size > MAX_READ) throw new HttpError(413, `file is ${Math.round(st.size / 1e6)} MB; the limit is 5 MB`);
  const buf = fs.readFileSync(abs);
  // Never let a file run as a page in our origin: no HTML, no scripts. Text goes out as text/plain.
  const type = IMAGE[ext] ?? OTHER[ext] ?? 'text/plain; charset=utf-8';
  res.writeHead(200, {
    'content-type': type,
    'content-length': buf.length,
    'cache-control': 'no-store',
    'x-ccc-hash': sha1(buf),
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    'content-disposition': `inline; filename="${path.basename(abs).replace(/[^\w.-]/g, '_')}"`,
  });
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
