// Uploads are stored once (the owner's rule: no duplicate copies, ever). Each file's bytes live in one blob named by
// their SHA-256, under $CCC_HOME/blobs; every name an upload gets in an agent's folder (.ccc/uploads/…) is a hard
// link to that blob, so the same file attached again, in this chat or another, costs no disk and, when the page
// asks first with the hash, no upload either.
//
// A blob and its names are one file on disk, so they are read-only: an agent that wants to change an upload copies
// it first (a shell `>` or an in-place write fails), and the blob stays what its name says. A blob that is no longer
// read-only, or the wrong size, is never handed out again (`find`), and `ccc gc-uploads --verify` re-hashes them all.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CCC_HOME } from './config.ts';

export const SHA256 = /^[0-9a-f]{64}$/;

export class Blobs {
  /** Names given a copy, not a link (the agent's folder is on another filesystem): reported by doctor and gc. */
  copies = 0;
  readonly dir: string;
  constructor(dir = path.join(CCC_HOME, 'blobs')) { this.dir = dir; }

  pathOf(sha: string) { return path.join(this.dir, sha.slice(0, 2), sha); }

  /** The intact blob with this hash (and size, when given), or null. */
  find(sha: string, size?: number): string | null {
    if (!SHA256.test(sha)) return null;
    const p = this.pathOf(sha);
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || (st.mode & 0o222) || (size !== undefined && st.size !== size)) return null;
      return p;
    } catch { return null; }
  }

  /**
   * Stream `body` to disk while hashing it, then keep it as its blob, or drop it if that blob is already here.
   * `check(bytes)` may throw to stop (the size limit). The bytes are written once, never copied afterwards.
   */
  async ingest(body: AsyncIterable<Buffer>, check?: (bytes: number) => void): Promise<{ sha256: string; bytes: number; blob: string }> {
    const tmpDir = path.join(this.dir, 'tmp');
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const tmp = path.join(tmpDir, `${crypto.randomBytes(8).toString('hex')}.part`);
    const out = fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 });
    const h = crypto.createHash('sha256');
    let bytes = 0;
    try {
      for await (const chunk of body) {
        bytes += chunk.length;
        check?.(bytes);
        h.update(chunk);
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      }
      await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    } catch (e) {
      out.destroy();
      try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
      throw e;
    }
    const sha256 = h.digest('hex');
    return { sha256, bytes, blob: this.keep(tmp, sha256, bytes) };
  }

  /** A complete file at `tmp` (on this filesystem) with this hash becomes its blob, unless an intact one is here. */
  private keep(tmp: string, sha: string, bytes: number): string {
    const have = this.find(sha, bytes);
    if (have) { fs.rmSync(tmp, { force: true }); return have; }
    const p = this.pathOf(sha);
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
    // A broken blob (made writable, or the wrong size) loses its name here; the names linked to it keep their bytes.
    try { fs.unlinkSync(p); } catch { /* none */ }
    fs.chmodSync(tmp, 0o444);
    fs.renameSync(tmp, p);
    return p;
  }

  /**
   * Give a blob a new name (an upload's file in an agent's folder): a hard link, never a copy, unless the folder is
   * on another filesystem. `dest` must not exist. Returns how it was made.
   */
  name(blob: string, dest: string): 'link' | 'copy' {
    try { fs.linkSync(blob, dest); return 'link'; } catch (e: any) {
      if (e?.code !== 'EXDEV' && e?.code !== 'EPERM') throw e;
    }
    fs.copyFileSync(blob, dest, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(dest, 0o444);
    this.copies++;
    console.warn(`[uploads] ${dest} is on another filesystem from ${this.dir}: stored as a copy`);
    return 'copy';
  }

  /** The inodes of every blob (to tell a linked upload from a stray copy without reading it). */
  inodes(): Map<string, string> {
    const m = new Map<string, string>();
    for (const sub of safeList(this.dir)) {
      if (sub === 'tmp') continue;
      for (const f of safeList(path.join(this.dir, sub))) {
        if (!SHA256.test(f)) continue;
        try { const st = fs.statSync(path.join(this.dir, sub, f)); m.set(`${st.dev}:${st.ino}`, f); } catch { /* gone */ }
      }
    }
    return m;
  }
}

function safeList(d: string): string[] { try { return fs.readdirSync(d); } catch { return []; } }

export async function hashFile(p: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(p)) h.update(c as Buffer);
  return h.digest('hex');
}
