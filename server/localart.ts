// Local files an agent made, for its Artifacts tab (#49 part 3): web pages, documents, PDFs and images it wrote or
// edited in its current session, wherever in its folder (or the work folder) they ended up.
//
// From the session's transcript: the paths of Write/Edit calls, paths in its shell commands (resolved against the
// folders the command cd's into), and paths it mentions in replies or tool output. A file made by a script or moved
// afterwards (`python3 build.py`, `mv brief.html 2026/December/`) has no such path, so the folders those paths and
// cd's point at are also looked through, shallowly, for matching files changed since the session began.
// Only files that exist now, inside the agent's folder or the work folder, are listed; attachments the owner sent
// (.ccc/uploads) aren't the agent's.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export type LocalKind = 'html' | 'md' | 'pdf' | 'svg' | 'image';
export interface LocalArtifact { path: string; kind: LocalKind; title: string; mtime: number; size: number; via: 'wrote' | 'mentioned' | 'folder' }

const EXT = /\.(html?|md|markdown|pdf|svg|png|jpe?g|gif|webp)$/i;
const PATHS = /(?:~|\.{1,2})?(?:\/?[\w@%+=:,.-]+\/)*[\w@%+=,.-]+\.(?:html?|md|markdown|pdf|svg|png|jpe?g|gif|webp)\b/gi;
const CD = /(?:^|[;&|(]\s*|\n\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache', '__pycache__', 'venv', '.venv', 'target']);
const MAX_FILES = 100, MAX_SCAN = 4000, DEPTH = 3;

export const kindOf = (p: string): LocalKind =>
  /\.html?$/i.test(p) ? 'html' : /\.(md|markdown)$/i.test(p) ? 'md' : /\.pdf$/i.test(p) ? 'pdf' : /\.svg$/i.test(p) ? 'svg' : 'image';

const unq = (s: string) => s.replace(/^["']|["']$/g, '');
const home = (p: string) => (p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);

/** Every text a record holds, by where it came from. */
function texts(rec: any): { tool?: { name: string; input: any }; text: string }[] {
  const out: { tool?: { name: string; input: any }; text: string }[] = [];
  const c = rec?.message?.content;
  if (typeof c === 'string') { if (rec.type === 'assistant') out.push({ text: c }); return out; }
  if (!Array.isArray(c)) return out;
  for (const b of c) {
    if (b?.type === 'text' && rec.type === 'assistant') out.push({ text: String(b.text ?? '') });
    else if (b?.type === 'tool_use') out.push({ tool: { name: String(b.name), input: b.input ?? {} }, text: '' });
    else if (b?.type === 'tool_result') {
      const r = b.content;
      out.push({ text: typeof r === 'string' ? r : Array.isArray(r) ? r.map((x: any) => (x?.type === 'text' ? x.text : '')).join('\n') : '' });
    }
  }
  return out;
}

const cache = new Map<string, { key: string; list: LocalArtifact[] }>();

/** The local artifacts of the session in `transcript` (an agent working in `cwd`; `work` = the work folder). */
export function localArtifacts(transcript: string | null, cwd: string, work: string): LocalArtifact[] {
  if (!transcript) return [];
  let st: fs.Stats;
  try { st = fs.statSync(transcript); } catch { return []; }
  // Cached while the transcript is unchanged, for a minute (a script may change files without a new record).
  const key = `${st.size}:${st.mtimeMs}:${Math.floor(Date.now() / 60_000)}`;
  const hit = cache.get(transcript);
  if (hit?.key === key) return hit.list;

  const roots = [cwd, work].map((r) => { try { return fs.realpathSync(r); } catch { return path.resolve(r); } });
  // The owner's attachments sit directly in .ccc/uploads: those aren't the agent's (a folder it made in there is).
  const inRoots = (abs: string) => roots.some((r) => abs === r || abs.startsWith(r + path.sep));
  const allowed = (abs: string) => inRoots(abs) && !path.dirname(abs).endsWith(`${path.sep}.ccc${path.sep}uploads`);
  const found = new Map<string, LocalArtifact['via']>();
  const dirs = new Set<string>();
  let since = Infinity;
  // Claude Code's shell keeps the folder a command cd'd into for the next one: relative paths are from there.
  let shell = cwd;
  const consider = (p: string, base: string, via: LocalArtifact['via']) => {
    const abs = path.resolve(base, home(unq(p)));
    if (!EXT.test(abs)) return;
    dirs.add(path.dirname(abs));
    if (via === 'wrote' || !found.has(abs)) found.set(abs, via);
  };

  let raw = '';
  try { raw = fs.readFileSync(transcript, 'utf8'); } catch { return []; }
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let rec: any;
    try { rec = JSON.parse(line); } catch { continue; }
    const t = Date.parse(rec?.timestamp ?? '');
    if (t < since) since = t;
    for (const { tool, text } of texts(rec)) {
      if (tool) {
        const fp = tool.input?.file_path ?? tool.input?.notebook_path;
        if (typeof fp === 'string' && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool.name)) consider(fp, cwd, 'wrote');
        if (tool.name === 'Bash' && typeof tool.input?.command === 'string') {
          const cmd: string = tool.input.command;
          const start = shell;
          const cds: string[] = [];
          for (const m of cmd.matchAll(CD)) { shell = path.resolve(cds.at(-1) ?? start, home(unq(m[1]))); cds.push(shell); }
          dirs.add(start);
          for (const d of cds) dirs.add(d);
          for (const m of cmd.matchAll(PATHS)) {
            if (m[0].startsWith('/') || m[0].startsWith('~')) consider(m[0], cwd, 'wrote');
            else for (const b of [start, ...cds]) consider(m[0], b, 'wrote');
          }
        }
      } else if (text) {
        for (const m of text.matchAll(PATHS)) if (m[0].startsWith('/') || m[0].startsWith('~')) consider(m[0], cwd, 'mentioned');
      }
    }
  }

  // Files a script made or moved: matching files changed during the session, near where it worked.
  let scanned = 0;
  const walk = (d: string, depth: number) => {
    if (scanned > MAX_SCAN) return;
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (++scanned > MAX_SCAN) return;
      if (e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < DEPTH && !SKIP_DIRS.has(e.name)) walk(p, depth + 1); }
      else if (e.isFile() && EXT.test(e.name) && !found.has(p)) {
        try { if (fs.statSync(p).mtimeMs >= since - 60_000) found.set(p, 'folder'); } catch { /* gone */ }
      }
    }
  };
  if (Number.isFinite(since)) {
    for (const d of dirs) {
      let real: string;
      try { real = fs.realpathSync(d); } catch { continue; }
      // Not the whole agent or work folder from the top: only the folders it actually worked in.
      if (!allowed(real) || roots.includes(real)) continue;
      walk(real, 1);
    }
  }

  const list: LocalArtifact[] = [];
  for (const [p, via] of found) {
    let real: string, s: fs.Stats;
    try { real = fs.realpathSync(p); s = fs.statSync(real); } catch { continue; }
    if (!s.isFile() || !allowed(real)) continue;
    list.push({ path: real, kind: kindOf(real), title: path.basename(real), mtime: Math.round(s.mtimeMs), size: s.size, via });
  }
  const seen = new Set<string>();
  const out = list.filter((a) => (seen.has(a.path) ? false : (seen.add(a.path), true))).sort((a, b) => b.mtime - a.mtime).slice(0, MAX_FILES);
  cache.set(transcript, { key, list: out });
  return out;
}
