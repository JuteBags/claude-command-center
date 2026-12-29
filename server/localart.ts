// Local files an agent made, for its Artifacts tab (#49 part 3): web pages, documents, PDFs, images and videos it produced in
// its current session, wherever in its folder (or the work folder) they ended up.
//
// Precision over recall: only files this agent produced. That is the paths of its Write/Edit calls, and in its shell
// commands (from the folder the shell was in): the targets of `>`/`>>`, tee and -o/--output; mv/cp destinations
// (`mv brief.html briefs/2026/December/` is that folder's brief.html; a glob moves only files it already produced);
// and paths it names literally in a command that isn't only reading, or in a script it wrote, that changed after.
// Never a folder looked through, a file only listed or read, or one a reply mentions: in a home folder those are
// other agents' work. A script's output whose name the agent never wrote is missed, on purpose. Only files that exist
// now, inside the agent's or the work folder, not in another agent's folder (unless this one wrote it with
// Write/Edit), not the owner's attachments, nothing under a dot-folder and no secret-looking names.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { tailStart } from './transcript.ts';

export type LocalKind = 'html' | 'md' | 'pdf' | 'svg' | 'image' | 'video';
export interface LocalArtifact { path: string; kind: LocalKind; title: string; mtime: number; size: number; via: 'wrote' | 'shell' | 'mentioned' | 'folder' }

const EXT = /\.(html?|md|markdown|pdf|svg|png|jpe?g|gif|webp|mp4|webm|mov|m4v|mkv)$/i;
const PATHS = /(?:~|\.{1,2})?(?:\/?[\w@%+=:,.-]+\/)*[\w@%+=,.-]+\.(?:html?|md|markdown|pdf|svg|png|jpe?g|gif|webp|mp4|webm|mov|m4v|mkv)\b/gi;
/** Names never listed, even when written by the agent. */
const SECRET = /^(\.env|secrets?|credentials?|id_)|\.(key|pem)$/i;
const MAX_FILES = 100;
/** When a file last changed, a move included (mv keeps the modified time; it changes the inode's ctime). */
const changed = (s: fs.Stats) => Math.max(s.mtimeMs, s.ctimeMs);

export const kindOf = (p: string): LocalKind =>
  /\.html?$/i.test(p) ? 'html' : /\.(md|markdown)$/i.test(p) ? 'md' : /\.pdf$/i.test(p) ? 'pdf' : /\.svg$/i.test(p) ? 'svg' : /\.(mp4|webm|mov|m4v|mkv)$/i.test(p) ? 'video' : 'image';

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
  let since = Infinity;
  const isDir = (d: string) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
  // Claude Code's shell keeps the folder a command cd'd into for the next one: relative paths are from there.
  let shell = cwd;
  const add = (abs: string, via: LocalArtifact['via'], at: number) => {
    if (!EXT.test(abs)) return;
    if (via === 'shell' && !named.has(abs)) named.set(abs, at);
    if (via === 'wrote' || !found.has(abs)) found.set(abs, via);
  };
  const resolve = (p: string, base: string) => path.resolve(base, home(unq(p)));
  /** A glob in an mv/cp source, as a test on a file name. */
  const globRe = (g: string) => new RegExp('^' + g.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
  // Commands that only look at files: a path they name wasn't made by them.
  const READS = /^(cat|less|more|head|tail|ls|ll|tree|stat|file|wc|grep|rg|ugrep|find|diff|md5sum|sha\d*sum|du|open|xdg-open|code|echo|printf|test|\[)$/;
  const scripts = new Map<string, string>();
  // A heredoc is text for its command: a script for python/node/sh (what it names is what it makes), else content
  // (`cat > notes.md <<EOF` naming other files makes only notes.md), dropped.
  const heredocs = (cmd: string) => cmd.replace(/^(.*?)<<-?\s*(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?)\n\s*\3\s*$/gm, (all: string, before: string, _q: string, _tag: string, rest: string) =>
    (/(^|[\s;&|(])(python3?|node|deno|bun|bash|sh|zsh|ruby|perl|Rscript)\b/.test(before) ? all : `${before}${rest}`));

  let raw = '';
  // Only the transcript's tail: an adopted session can be 150 MB, and the files worth listing are recent.
  try {
    const fd = fs.openSync(transcript, 'r');
    try {
      const size = fs.fstatSync(fd).size, start = tailStart(fd, size);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      raw = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return []; }
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let rec: any;
    try { rec = JSON.parse(line); } catch { continue; }
    const t0 = Date.parse(rec?.timestamp ?? '');
    if (t0 < since) since = t0;
    const t = Number.isFinite(t0) ? t0 : since;
    for (const { tool } of texts(rec)) {
      if (!tool) continue;
      const fp = tool.input?.file_path ?? tool.input?.notebook_path;
      if (typeof fp === 'string' && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool.name)) {
        const abs = resolve(fp, cwd);
        add(abs, 'wrote', t);
        // A script it wrote: the pages it names are what running it makes (checked when it runs).
        if (/\.(py|m?js|ts|sh|rb|r)$/i.test(abs) && typeof tool.input?.content === 'string') scripts.set(abs, tool.input.content);
      }
      if (tool.name !== 'Bash' || typeof tool.input?.command !== 'string') continue;
      const cmd = heredocs(tool.input.command as string);
      // Step by step: `cd` moves the shell; mv/cp/rsync/install, `>`/`>>`, tee and -o/--output name what is made.
      for (const seg of cmd.split(/&&|\|\||;|\n/)) {
        const cd = /^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)\s*$/.exec(seg);
        if (cd) { shell = resolve(cd[1], shell); continue; }
        const words = seg.trim().split(/\s+/).map(unq);
        const verb = path.basename(words[0] ?? '');
        if (/^(mv|cp|rsync|install)$/.test(verb)) {
          const args = words.slice(1).filter((w) => w && !w.startsWith('-'));
          if (args.length >= 2) {
            const dest = resolve(args.at(-1)!, shell), srcs = args.slice(0, -1);
            const intoDir = srcs.length > 1 || /\/$/.test(args.at(-1)!) || isDir(dest);
            for (const src of srcs) {
              if (!intoDir) { add(dest, 'shell', t); continue; }
              if (/[*?]/.test(src)) {
                // `mv *.html 2026/December/`: only the files it already produced that the glob takes.
                const from = path.dirname(resolve(src, shell)), re = globRe(path.basename(src));
                for (const f of [...found.keys()]) if (path.dirname(f) === from && re.test(path.basename(f))) add(path.join(dest, path.basename(f)), 'shell', t);
              } else add(path.join(dest, path.basename(src)), 'shell', t);
            }
          }
          continue;
        }
        for (const m of seg.matchAll(/(?:>>?|\btee(?:\s+-a)?|\s-o|--output(?:=|\s+)|--out(?:=|\s+))\s*("[^"]+"|'[^']+'|[^\s;&|<>)]+)/g)) {
          const o = unq(m[1]);
          if (o && !o.startsWith('&') && o !== '/dev/null') add(resolve(o, shell), 'shell', t);
        }
        if (READS.test(verb)) continue;
        // A path named in a command that isn't only reading (python -c "open('brief.html','w')…", a heredoc), and the
        // pages named in a script it wrote and runs here: counted if they changed after.
        const bases = [...new Set([shell, cwd])];
        for (const m of seg.matchAll(PATHS)) for (const b of bases) add(resolve(m[0], b), 'shell', t);
        for (const [file, body] of scripts) {
          if (!seg.includes(path.basename(file))) continue;
          for (const m of body.matchAll(PATHS)) for (const b of new Set([shell, path.dirname(file)])) add(resolve(m[0], b), 'shell', t);
        }
      }
    }
  }

  const list: LocalArtifact[] = [];
  for (const [p, via] of found) {
    let real: string, s: fs.Stats;
    try { real = fs.realpathSync(p); s = fs.statSync(real); } catch { continue; }
    if (!s.isFile() || !allowed(real, via) || (via === 'wrote' && real !== path.resolve(p) && hidden(real))) continue;
    if (via !== 'wrote' && otherAgents(real)) continue;
    // Named isn't made: a path from a command counts only if it changed after that command.
    if (via === 'shell' && changed(s) < (named.get(path.resolve(p)) ?? since) - 2000) continue;
    list.push({ path: real, kind: kindOf(real), title: path.basename(real), mtime: Math.round(s.mtimeMs), size: s.size, via });
  }
  const seen = new Set<string>();
  const out = list.filter((a) => (seen.has(a.path) ? false : (seen.add(a.path), true))).sort((a, b) => b.mtime - a.mtime).slice(0, MAX_FILES);
  cache.set(transcript, { key, list: out });
  return out;
}
