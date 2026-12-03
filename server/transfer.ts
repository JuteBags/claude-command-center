// Uploads over the direct socket (#29 part 3a): the page sends a file as binary frames, a chunk at a time; the box
// spools them to a private file and, once complete, hands the spool to the ordinary upload route over loopback, so
// the rights, the size limit, the audit line and where the file lands are exactly those of an upload over HTTP.
//
// A socket can drop mid-file (a phone changing networks): the spool stays for a while under a resume token the box
// issued, bound to the session that started it and to its target, and the page carries on from the last byte the
// box acknowledged, on its next socket.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

/** Binary frame kinds on the direct socket (first byte). */
export const FRAME_UPLOAD = 0x01;
/** [kind u8][id u32][offset u64] then the bytes. */
export const UP_HEADER = 13;

export function upFrame(id: number, offset: number, data: Uint8Array): Buffer {
  const b = Buffer.allocUnsafe(UP_HEADER + data.length);
  b[0] = FRAME_UPLOAD; b.writeUInt32BE(id >>> 0, 1); b.writeBigUInt64BE(BigInt(offset), 5);
  b.set(data, UP_HEADER);
  return b;
}
export function parseUpFrame(b: Buffer): { id: number; offset: number; data: Buffer } | null {
  if (b.length < UP_HEADER || b[0] !== FRAME_UPLOAD) return null;
  const offset = b.readBigUInt64BE(5);
  if (offset > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { id: b.readUInt32BE(1), offset: Number(offset), data: b.subarray(UP_HEADER) };
}

export interface SpoolMeta { name: string; ctype: string; size: number; /** The page's key for this attachment (idempotent upload). */ key?: string }
/** What the upload route answered: kept with the spool's token for a while, so a page whose socket dropped during
 *  the hand-off learns the result when it resumes instead of sending the file again. */
export interface UpResult { status: number; body: string }
interface Spool extends SpoolMeta { token: string; owner: string; target: string; file: string; bytes: number; touched: number; result?: Promise<UpResult> }
export type StartResult = { token: string; offset: number; result?: Promise<UpResult> } | { status: number; error: string };

export interface SpoolOpts {
  /** One upload's limit (the upload route's own: 200 MB). */
  maxSize: number;
  /** All spools together, on disk. */
  maxTotal: number;
  /** A spool nobody touched for this long is deleted (its token stops working). */
  ttlMs: number;
  /** Uploads one session may have going at once. */
  perOwner: number;
}

export class Spools {
  private dir: string;
  private o: SpoolOpts;
  private map = new Map<string, Spool>();
  constructor(dir: string, opts: Partial<SpoolOpts> = {}) {
    this.dir = dir;
    this.o = { maxSize: 200 * 1024 * 1024, maxTotal: 400 * 1024 * 1024, ttlMs: 10 * 60_000, perOwner: 4, ...opts };
    // Spools from an earlier run can't be resumed (their tokens lived in memory): clear them out.
    fs.rmSync(dir, { recursive: true, force: true });
  }

  /** Disk the open spools hold or have reserved (one handed on is gone from disk). */
  private total() { let n = 0; for (const s of this.map.values()) if (!s.result) n += s.size; return n; }

  /**
   * Start an upload, or resume one: `token` from an earlier start by the same owner for the same target.
   * The space for the whole file is reserved at the start, so a refusal comes first, not after 200 MB.
   */
  start(owner: string, target: string, meta: SpoolMeta, token?: string | null, now = Date.now()): StartResult {
    this.sweep(now);
    if (token) {
      const s = this.map.get(token);
      if (!s || s.owner !== owner || s.target !== target || s.size !== meta.size) return { status: 410, error: 'that upload can no longer be resumed' };
      s.touched = now;
      return { token, offset: s.bytes, result: s.result };
    }
    if (!Number.isSafeInteger(meta.size) || meta.size <= 0) return { status: 400, error: 'empty file' };
    if (meta.size > this.o.maxSize) return { status: 413, error: `uploads are limited to ${Math.round(this.o.maxSize / 1024 / 1024)} MB` };
    if ([...this.map.values()].filter((s) => s.owner === owner && !s.result).length >= this.o.perOwner) return { status: 429, error: 'too many uploads at once' };
    if (this.total() + meta.size > this.o.maxTotal) return { status: 503, error: 'the box is busy with other uploads; try again shortly' };
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const t = crypto.randomBytes(18).toString('base64url');
    const file = path.join(this.dir, `${crypto.randomBytes(8).toString('hex')}.part`);
    fs.writeFileSync(file, '', { mode: 0o600, flag: 'wx' });
    this.map.set(t, { ...meta, token: t, owner, target, file, bytes: 0, touched: now });
    return { token: t, offset: 0 };
  }

  /**
   * Bytes at `offset`: appended only when they continue the spool exactly (a repeat or a gap is ignored).
   * Returns how many bytes the spool holds now (the page goes on from there), or null for an unknown token.
   */
  write(token: string, owner: string, offset: number, data: Buffer, now = Date.now()): number | null {
    const s = this.map.get(token);
    if (!s || s.owner !== owner) return null;
    s.touched = now;
    if (s.result || offset !== s.bytes || !data.length) return s.bytes;
    const n = Math.min(data.length, s.size - s.bytes);
    if (n <= 0) return s.bytes;
    fs.appendFileSync(s.file, n === data.length ? data : data.subarray(0, n));
    s.bytes += n;
    return s.bytes;
  }

  /**
   * Hand a complete spool on, once: `send` gets its file and meta, and the spool file goes when it settles. A second
   * call (the page resumed and asked again) gets the same result. null: unknown, someone else's, or not complete.
   */
  finish(token: string, owner: string, send: (file: string, meta: SpoolMeta & { target: string }) => Promise<UpResult>, now = Date.now()): Promise<UpResult> | null {
    const s = this.map.get(token);
    if (!s || s.owner !== owner || s.bytes !== s.size) return null;
    s.touched = now;
    s.result ??= send(s.file, { name: s.name, ctype: s.ctype, size: s.size, key: s.key, target: s.target })
      .catch((e) => ({ status: 502, body: JSON.stringify({ error: String(e?.message ?? e) }) }))
      .finally(() => { fs.rmSync(s.file, { force: true }); s.touched = Date.now(); });
    return s.result;
  }

  /** The whole file's size (undefined: no such spool). */
  sizeOf(token: string): number | undefined { return this.map.get(token)?.size; }
  /** The agent it is for. */
  targetOf(token: string): string | undefined { return this.map.get(token)?.target; }

  /** Bytes the spool holds (undefined: no such spool). */
  held(token: string): number | undefined { return this.map.get(token)?.bytes; }

  /** The page gave up on it (or went to HTTP): drop it now rather than hold its space until the TTL. */
  cancel(token: string, owner: string) {
    const s = this.map.get(token);
    if (s && s.owner === owner && !s.result) this.remove(token);
  }

  remove(token: string) {
    const s = this.map.get(token);
    if (!s) return;
    this.map.delete(token);
    fs.rmSync(s.file, { force: true });
  }

  /** Drop spools nobody has touched within the TTL. */
  sweep(now = Date.now()) {
    for (const [t, s] of this.map) if (now - s.touched > this.o.ttlMs) this.remove(t);
  }

  get size() { return this.map.size; }
}

/**
 * POST a file to `path` on loopback (the listener the socket's ticket came from) with the given headers: the
 * session's own credentials, so the upload route checks and records it as it would an upload over HTTP.
 */
export function postFile(port: number, path: string, headers: Record<string, string>, file: string, meta: SpoolMeta): Promise<UpResult> {
  return new Promise<UpResult>((resolve, reject) => {
    const h: Record<string, string> = {
      ...headers,
      'content-type': meta.ctype || 'application/octet-stream',
      'content-length': String(meta.size),
      'x-filename': encodeURIComponent(meta.name),
      ...(meta.key ? { 'x-ccc-key': meta.key } : {}),
    };
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path, headers: h, timeout: 300_000 }, (res) => {
      const chunks: Buffer[] = []; let n = 0;
      res.on('data', (c: Buffer) => { n += c.length; if (n <= 64 * 1024) chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode ?? 500, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    const rs = fs.createReadStream(file);
    rs.on('error', (e) => req.destroy(e));
    rs.pipe(req);
  });
}
