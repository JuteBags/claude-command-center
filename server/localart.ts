// Local files an agent made, for its Artifacts tab (#49 part 3): web pages, documents, PDFs and images it wrote or
// edited in its current session, wherever in its folder (or the work folder) they ended up.
//
// From the session's transcript: the paths of Write/Edit calls, paths in its shell commands (from the folder the
// shell was in) that changed after the command, and paths it mentions in replies that changed this session. A file a
// script made or a command moved (`mv brief.html briefs/2026/December/`) has no such path, so the folders the agent's
// own commands wrote into (Write/Edit targets; mv/cp destinations; `>`, tee, -o/--output targets) are looked
// through, one level, for files changed after it did. Never the agent's folder or the work folder as a whole: with a
// home folder that would be every agent's work. Only files that exist now, inside the agent's or the work folder,
// not in another agent's folder (unless this one wrote it), not the owner's attachments, nothing under a dot-folder
// and no secret-looking names.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export type LocalKind = 'html' | 'md' | 'pdf' | 'svg' | 'image';
export interface LocalArtifact { path: string; kind: LocalKind; title: string; mtime: number; size: number; via: 'wrote' | 'shell' | 'mentioned' | 'folder' }

const EXT = /\.(html?|md|markdown|pdf|svg|png|jpe?g|gif|webp)$/i;
const PATHS = /(?:~|\.{1,2})?(?:\/?[\w@%+=:,.-]+\/)*[\w@%+=,.-]+\.(?:html?|md|markdown|pdf|svg|png|jpe?g|gif|webp)\b/gi;
/** Names never listed, even when written by the agent. */
const SECRET = /^(\.env|secrets?|credentials?|id_)|\.(key|pem)$/i;
const MAX_FILES = 100, MAX_SCAN = 4000;
/** When a file last changed, a move included (mv keeps the modified time; it changes the inode's ctime). */
const changed = (s: fs.Stats) => Math.max(s.mtimeMs, s.ctimeMs);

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

/**
 * The local artifacts of the session in `transcript` (an agent working in `cwd`; `work` = the work folder; `others` =
 * the other agents' folders: what is in one inside this agent's folder is theirs, unless this agent wrote it).
 */
export function localArtifacts(transcript: string | null, cwd: string, work: string, others: string[] = []): LocalArtifact[] {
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
  // A home folder as the agent's folder takes in ~/.ssh, ~/.config (CCC's own secrets), ~/.claude, .env files:
  // nothing under a dot-folder, and no dotfile, is listed unless the agent wrote that very file with Write/Edit;
  // a secret-looking name never is, however it got here.
  const hidden = (abs: string) => {
    const root = roots.filter((r) => abs.startsWith(r + path.sep)).sort((a, b) => b.length - a.length)[0];
    return !!root && path.relative(root, abs).split(path.sep).some((c) => c.startsWith('.'));
  };
  // Claude's own folder (memory, settings, transcripts) is never an artifact, written or not.
  const claudeDir = (abs: string) => abs.split(path.sep).includes('.claude');
  const allowed = (abs: string, via: LocalArtifact['via']) => inRoots(abs) && EXT.test(abs) && !path.dirname(abs).endsWith(`${path.sep}.ccc${path.sep}uploads`) && !SECRET.test(path.basename(abs)) && !claudeDir(abs) && (via === 'wrote' || !hidden(abs));
  // Folders inside this one that are other agents' (a home folder holds every agent's work): theirs, not this one's.
  const mine = roots[0];
  const theirs = others.map((o) => { try { return fs.realpathSync(o); } catch { return path.resolve(o); } })
    .filter((o) => o !== mine && o.startsWith(mine + path.sep));
  const otherAgents = (abs: string) => theirs.some((o) => abs.startsWith(o + path.sep));
  const found = new Map<string, LocalArtifact['via']>();
  /** When a path from a command was named (it counts only if the file changed after that). */
  const named = new Map<string, number>();
  /** Folders the agent's own commands wrote into, and when they first did: the only ones looked through. */
  const targets = new Map<string, number>();
  const target = (d: string, at: number) => { if (!targets.has(d) || targets.get(d)! > at) targets.set(d, at); };
  let since = Infinity;
  const dirMemo = new Map<string, boolean>();
  const isDir = (d: string) => { let v = dirMemo.get(d); if (v === undefined) { try { v = fs.statSync(d).isDirectory(); } catch { v = false; } dirMemo.set(d, v); } return v; };
  // Claude Code's shell keeps the folder a command cd'd into for the next one: relative paths are from there.
  let shell = cwd;
  const consider = (p: string, base: string, via: LocalArtifact['via'], at: number) => {
    const abs = path.resolve(base, home(unq(p)));
    if (!EXT.test(abs)) return;
    if (via === 'wrote') target(path.dirname(abs), at);
    if (via === 'shell' && !named.has(abs)) named.set(abs, at);
    if (via === 'wrote' || !found.has(abs) || (via === 'shell' && found.get(abs) !== 'wrote')) found.set(abs, via);
  };

  let raw = '';
  try { raw = fs.readFileSync(transcript, 'utf8'); } catch { return []; }
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let rec: any;
    try { rec = JSON.parse(line); } catch { continue; }
    const t0 = Date.parse(rec?.timestamp ?? '');
    if (t0 < since) since = t0;
    const t = Number.isFinite(t0) ? t0 : since;
    for (const { tool, text } of texts(rec)) {
      if (tool) {
        const fp = tool.input?.file_path ?? tool.input?.notebook_path;
        if (typeof fp === 'string' && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool.name)) consider(fp, cwd, 'wrote', t);
        if (tool.name === 'Bash' && typeof tool.input?.command === 'string') {
          const cmd: string = tool.input.command;
          const start = shell;
          // Step by step: `cd` moves the shell; mv/cp/rsync/install, `>`/`>>`, tee and -o/--output name where files go.
          for (const seg of cmd.split(/&&|\|\||;|\n/)) {
            const cd = /^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)\s*$/.exec(seg);
            if (cd) { shell = path.resolve(shell, home(unq(cd[1]))); continue; }
            const outs: string[] = [];
            const words = seg.trim().split(/\s+/).map(unq);
            if (/^(mv|cp|rsync|install)$/.test(words[0] ?? '')) { const args = words.slice(1).filter((w) => w && !w.startsWith('-')); if (args.length >= 2) outs.push(args.at(-1)!); }
            for (const m of seg.matchAll(/(?:>>?|\btee(?:\s+-a)?|\s-o|--output(?:=|\s+)|--out(?:=|\s+))\s*("[^"]+"|'[^']+'|[^\s;&|<>)]+)/g)) outs.push(unq(m[1]));
            for (const o of outs) {
              if (!o || o.startsWith('&') || o === '/dev/null') continue;
              const abs = path.resolve(shell, home(o));
              target(isDir(abs) ? abs : path.dirname(abs), t);
            }
          }
          for (const m of cmd.matchAll(PATHS)) {
            if (m[0].startsWith('/') || m[0].startsWith('~')) consider(m[0], cwd, 'shell', t);
            else for (const b of new Set([start, shell])) consider(m[0], b, 'shell', t);
          }
        }
      } else if (text) {
        for (const m of text.matchAll(PATHS)) if (m[0].startsWith('/') || m[0].startsWith('~')) consider(m[0], cwd, 'mentioned', t);
      }
    }
  }

  // Files a script made or moved there: only in the folders its own commands wrote into, one level, and only ones
  // changed after it first did (never the agent's or the work folder as a whole: other agents work there too).
  let scanned = 0;
  for (const [d, at] of targets) {
    let real: string;
    try { real = fs.realpathSync(d); } catch { continue; }
    if (!allowed(path.join(real, 'x.md'), 'folder') || otherAgents(path.join(real, 'x'))) continue;
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(real, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (++scanned > MAX_SCAN) break;
      if (e.name.startsWith('.') || !e.isFile() || !EXT.test(e.name)) continue;
      const p = path.join(real, e.name);
      if (found.has(p)) continue;
      try { if (changed(fs.statSync(p)) >= at - 2000) found.set(p, 'folder'); } catch { /* gone */ }
    }
  }

  const list: LocalArtifact[] = [];
  for (const [p, via] of found) {
    let real: string, s: fs.Stats;
    try { real = fs.realpathSync(p); s = fs.statSync(real); } catch { continue; }
    if (!s.isFile() || !allowed(real, via) || (via === 'wrote' && real !== path.resolve(p) && hidden(real))) continue;
    if (via !== 'wrote' && otherAgents(real)) continue;
    // Read, listed or mentioned isn't made: a path from a command counts only if it changed after that command,
    // one from a reply only if it changed this session.
    if (via === 'shell' && changed(s) < (named.get(path.resolve(p)) ?? since) - 2000) continue;
    if (via !== 'wrote' && changed(s) < since - 60_000) continue;
    list.push({ path: real, kind: kindOf(real), title: path.basename(real), mtime: Math.round(s.mtimeMs), size: s.size, via });
  }
  const seen = new Set<string>();
  const out = list.filter((a) => (seen.has(a.path) ? false : (seen.add(a.path), true))).sort((a, b) => b.mtime - a.mtime).slice(0, MAX_FILES);
  cache.set(transcript, { key, list: out });
  return out;
}
