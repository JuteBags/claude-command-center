// Counts tokens in this machine's Claude transcripts, off the main thread (they are gigabytes): see usage.ts.
// Each file is read on from where the last count stopped. A reply is written over several lines and copied into forked
// sessions, all with one message id: it counts once, with its last numbers.
import { parentPort } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';

export interface Row { at: number; dir: string; session: string; model: string; fresh: number; output: number }
const KEEP_MS = 8 * 86400e3;
const files = new Map<string, number>(); // path -> bytes read, up to the end of a whole line
const rows = new Map<string, Row>(); // message id -> its numbers
const MARK = Buffer.from('"usage":'), NL = 10;

function line(b: Buffer, dir: string, session: string, since: number) {
  if (b.indexOf(MARK) < 0) return;
  let d: any; try { d = JSON.parse(b.toString('utf8')); } catch { return; }
  const u = d?.type === 'assistant' ? d.message?.usage : null, id = d?.message?.id, at = Date.parse(d?.timestamp);
  if (!u || typeof id !== 'string' || !(at > since) || d.message.model === '<synthetic>') return;
  const n = (v: unknown) => (typeof v === 'number' && v > 0 ? v : 0);
  const was = rows.get(id);
  // Cached text read again is left out: it is most of the raw number and says little about the work done.
  rows.set(id, { at: was?.at ?? at, dir: was?.dir ?? dir, session: was?.session ?? session, model: String(d.message.model), fresh: n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.output_tokens), output: n(u.output_tokens) });
}
function read(f: string, size: number, dir: string, session: string, since: number) {
  let pos = files.get(f) ?? 0;
  if (size < pos) pos = 0; // rewritten
  if (size === pos) return;
  const fd = fs.openSync(f, 'r');
  try {
    let rest = Buffer.alloc(0); const buf = Buffer.allocUnsafe(8 << 20);
    for (let at = pos; at < size;) {
      const got = fs.readSync(fd, buf, 0, Math.min(buf.length, size - at), at); if (!got) break;
      at += got;
      const b = rest.length ? Buffer.concat([rest, buf.subarray(0, got)]) : buf.subarray(0, got);
      let i = 0; for (let e; (e = b.indexOf(NL, i)) >= 0; i = e + 1) line(b.subarray(i, e), dir, session, since);
      rest = Buffer.from(b.subarray(i)); pos = at - rest.length;
    }
  } finally { fs.closeSync(fd); }
  files.set(f, pos);
}
function count(root: string) {
  const since = Date.now() - KEEP_MS;
  const walk = (d: string, dir: string | null, session: string | null) => {
    let es: fs.Dirent[]; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const p = path.join(d, e.name);
      // projects/<folder>/<session>.jsonl, and a session's subagents under projects/<folder>/<session>/…
      if (e.isDirectory()) walk(p, dir ?? e.name, dir ? session ?? e.name : null);
      else if (dir && e.name.endsWith('.jsonl')) try { const s = fs.statSync(p); if (s.mtimeMs > since) read(p, s.size, dir, session ?? e.name.slice(0, -6), since); } catch { /* gone, or unreadable: the rest still counts */ }
    }
  };
  walk(root, null, null);
  for (const [k, r] of rows) if (r.at < since) rows.delete(k);
  return [...rows.values()];
}
parentPort?.on('message', (root: string) => { let out: Row[] = []; try { out = count(root); } catch (e) { console.error('[usage]', e); } parentPort!.postMessage(out); });
