// `ccc gc-uploads`: every upload in every agent's folder (.ccc/uploads) kept once. A file that is a copy of a blob's
// bytes becomes a hard link to it, a file with no blob yet becomes one, and blobs no name uses any more go. Safe to
// run any time, with the box serving: each file is swapped by an atomic rename onto a link of identical bytes.
// `--dry-run` says what it would do; `--verify` re-hashes every blob and retires any whose bytes changed.
import fs from 'node:fs';
import path from 'node:path';
import { Blobs, hashFile } from './blobs.ts';
import { Store } from './db.ts';

export interface GcReport {
  folders: number; files: number; linked: number; deduped: number; adopted: number; savedBytes: number;
  crossFs: string[]; orphans: number; broken: number; skipped: number;
}

/** Upload folders of every agent (archived ones too: their uploads are still on disk). */
export function uploadDirs(store: Store): string[] {
  const dirs = new Set<string>();
  for (const a of store.agents(true)) { const d = path.join(a.cwd, '.ccc', 'uploads'); if (fs.existsSync(d)) dirs.add(fs.realpathSync(d)); }
  return [...dirs];
}

/** Quick count for doctor (no reading of file contents): upload files that aren't a name of a blob. */
export function unlinkedUploads(store: Store, blobs = new Blobs()): { files: number; bytes: number } {
  const inodes = blobs.inodes();
  let files = 0, bytes = 0;
  for (const d of uploadDirs(store)) for (const f of list(d)) {
    try { const st = fs.lstatSync(path.join(d, f)); if (st.isFile() && !inodes.has(`${st.dev}:${st.ino}`)) { files++; bytes += st.size; } } catch { /* gone */ }
  }
  return { files, bytes };
}

export async function gcUploads(opts: { dryRun?: boolean; verify?: boolean } = {}, store = new Store(), blobs = new Blobs()): Promise<GcReport> {
  const rep: GcReport = { folders: 0, files: 0, linked: 0, deduped: 0, adopted: 0, savedBytes: 0, crossFs: [], orphans: 0, broken: 0, skipped: 0 };
  if (opts.verify) {
    for (const [, sha] of blobs.inodes()) {
      const p = blobs.pathOf(sha);
      if (await hashFile(p) !== sha) { rep.broken++; if (!opts.dryRun) fs.unlinkSync(p); } // its names keep their bytes
    }
  }
  const inodes = blobs.inodes();
  const planned = new Set<string>(); // a dry run's would-be blobs: later copies of them count as duplicates
  for (const d of uploadDirs(store)) {
    rep.folders++;
    for (const f of list(d)) {
      const file = path.join(d, f);
      let st: fs.Stats;
      try { st = fs.lstatSync(file); } catch { continue; }
      if (!st.isFile() || f.endsWith('.ccc-gc')) continue;
      rep.files++;
      if (inodes.has(`${st.dev}:${st.ino}`)) { rep.linked++; continue; }
      const sha = await hashFile(file);
      const blob = blobs.find(sha, st.size);
      if (opts.dryRun && !blob && planned.has(sha)) { rep.deduped++; rep.savedBytes += st.size; continue; }
      if (blob) {
        // A second copy of bytes the box has: the name becomes a link to the blob (atomic: link aside, rename over).
        rep.deduped++; rep.savedBytes += st.size;
        if (opts.dryRun) continue;
        const tmp = `${file}.ccc-gc`;
        try { fs.linkSync(blob, tmp); } catch (e: any) { rep.deduped--; rep.savedBytes -= st.size; if (e?.code === 'EXDEV') rep.crossFs.push(d); else rep.skipped++; continue; }
        if (await hashFile(file) !== sha) { fs.unlinkSync(tmp); rep.deduped--; rep.savedBytes -= st.size; rep.skipped++; continue; } // changed meanwhile
        fs.renameSync(tmp, file);
      } else {
        // The first copy of these bytes: it becomes the blob (read-only, as every blob is).
        rep.adopted++;
        if (opts.dryRun) { planned.add(sha); continue; }
        const p = blobs.pathOf(sha);
        fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
        try { fs.unlinkSync(p); } catch { /* none, or a broken one: its names keep their bytes */ }
        fs.chmodSync(file, 0o444);
        try { fs.linkSync(file, p); } catch (e: any) { rep.adopted--; if (e?.code === 'EXDEV') rep.crossFs.push(d); else rep.skipped++; continue; }
        const nst = fs.statSync(p);
        inodes.set(`${nst.dev}:${nst.ino}`, sha);
      }
    }
  }
  // Blobs no upload names any more (their chats' files were deleted), and pieces of uploads that never finished.
  const hour = Date.now() - 3600_000;
  for (const [, sha] of blobs.inodes()) {
    const p = blobs.pathOf(sha);
    try { const st = fs.statSync(p); if (st.nlink === 1 && st.ctimeMs < hour) { rep.orphans++; if (!opts.dryRun) fs.unlinkSync(p); } } catch { /* gone */ }
  }
  for (const f of list(path.join(blobs.dir, 'tmp'))) {
    const p = path.join(blobs.dir, 'tmp', f);
    try { if (fs.statSync(p).mtimeMs < Date.now() - 86400_000 && !opts.dryRun) fs.unlinkSync(p); } catch { /* gone */ }
  }
  rep.crossFs = [...new Set(rep.crossFs)];
  return rep;
}

export async function printGcUploads(flags: Record<string, unknown>) {
  const r = await gcUploads({ dryRun: !!flags['dry-run'], verify: !!flags.verify });
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  const would = flags['dry-run'] ? 'would be ' : '';
  console.log(`${r.files} uploads in ${r.folders} folders: ${r.linked} already stored once`);
  console.log(`${r.deduped} duplicates ${would}linked to their one copy (${mb(r.savedBytes)} ${flags['dry-run'] ? 'to free' : 'freed'}), ${r.adopted} ${would}kept as the first copy`);
  if (r.orphans) console.log(`${r.orphans} stored files no upload uses any more ${would}removed`);
  if (r.broken) console.log(`${r.broken} stored files whose bytes had changed ${would}retired (the uploads that named them keep their bytes)`);
  if (r.skipped) console.log(`${r.skipped} left as they were (changed while being checked, or not linkable)`);
  if (r.crossFs.length) console.log(`On another filesystem from ${new Blobs().dir}, so kept as copies:\n  ${r.crossFs.join('\n  ')}`);
}

function list(d: string): string[] { try { return fs.readdirSync(d); } catch { return []; } }
