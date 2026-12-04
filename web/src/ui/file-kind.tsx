// What a row in Files is, at a glance (owner, 4 Dec 2026; tokens in docs/VISUAL.md "Files"). Colour is by meaning and
// stays quiet: a tinted icon per kind, and the name coloured only when it matters (sensitive, executable, a link).
import {
  File, FileArchive, FileAudio, FileCode2, FileCog, FileImage, FileKey, FileSpreadsheet, FileTerminal, FileText, FileVideo,
  Folder, FolderGit2, FolderKey, Link2, Lock, type LucideIcon,
} from 'lucide-react';
import type { FileEntry } from '../api.ts';

const SENSITIVE = [
  /^\.env(\..+)?$/i, /^\.ssh$/, /^\.gnupg$/, /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/, /\.(pem|key|p12|pfx|jks|keystore|crt|der|gpg|asc)$/i,
  /^(\.netrc|\.pgpass|\.htpasswd|\.npmrc|\.pypirc|\.git-credentials|authorized_keys|known_hosts|shadow)$/,
  /(^|[._-])(secrets?|credentials?|tokens?|auth|passwords?)([._-]|$)/i,
];
const IMPORTANT_DIRS = /^(work|projects?|src|repos?|code)$/i;

type Kind = { icon: LucideIcon; hue: string };
const K = (icon: LucideIcon, hue: string): Kind => ({ icon, hue });
// Hues: the code palette (VISUAL.md "Code"), so a .ts file and its keywords agree.
const CODE: [RegExp, string][] = [
  [/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i, 'k-blue'], [/\.(py|ipynb)$/i, 'k-gold'], [/\.(sh|bash|zsh|fish)$/i, 'k-sage'],
  [/\.(rs|go|c|h|cc|cpp|hpp|java|kt|swift|rb|php|lua|zig)$/i, 'k-peach'], [/\.(html?|css|scss|vue|svelte|astro)$/i, 'k-violet'],
  [/\.(sql|graphql|proto)$/i, 'k-gold'],
];

export interface FileLook { icon: LucideIcon; cls: string; mark: 'lock' | 'link' | null; note: string | null }

/** The icon, classes and small mark for one entry. Everything optional degrades to the old grey look. */
export function fileLook(e: FileEntry): FileLook {
  const n = e.name;
  const sensitive = SENSITIVE.some((r) => r.test(n));
  const hidden = n.startsWith('.');
  const cls: string[] = [];
  let kind: Kind;
  if (e.dir) {
    kind = sensitive ? K(FolderKey, 'k-red') : e.repo ? K(FolderGit2, 'k-pearl') : K(Folder, IMPORTANT_DIRS.test(n) ? 'k-pearl' : 'k-dir');
    if (e.repo || IMPORTANT_DIRS.test(n)) cls.push('is-project');
  } else if (sensitive) kind = K(FileKey, 'k-red');
  else if (/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|heic)$/i.test(n)) kind = K(FileImage, 'k-violet');
  else if (/\.(mp4|webm|mov|mkv|avi)$/i.test(n)) kind = K(FileVideo, 'k-violet');
  else if (/\.(mp3|wav|ogg|flac|m4a|opus)$/i.test(n)) kind = K(FileAudio, 'k-violet');
  else if (/\.(zip|tar|gz|tgz|xz|bz2|7z|rar|zst|deb|whl)$/i.test(n)) kind = K(FileArchive, 'k-peach');
  else if (/\.(csv|tsv|parquet|xlsx?|db|sqlite3?|jsonl)$/i.test(n)) kind = K(FileSpreadsheet, 'k-sage');
  else if (/\.(json|ya?ml|toml|ini|conf|cfg|lock|xml|plist)$/i.test(n) || /^(\.[a-z]*rc|\.gitconfig|\.gitignore|\.editorconfig|Dockerfile|Makefile|\.profile|\.bash_\w+)$/i.test(n)) kind = K(FileCog, 'k-gold');
  else if (/\.(md|markdown|txt|rst|pdf|docx?|rtf|log)$/i.test(n)) kind = K(FileText, 'k-ink');
  else {
    const c = CODE.find(([r]) => r.test(n));
    kind = c ? K(FileCode2, c[1]) : e.exec ? K(FileTerminal, 'k-green') : K(File, 'k-dim');
  }
  cls.push(kind.hue);
  if (sensitive) cls.push('is-sensitive');
  else if (!e.dir && e.exec) cls.push('is-exec');
  if (e.link) cls.push('is-link');
  if (e.broken) cls.push('is-broken');
  if (e.writable === false) cls.push('is-ro');
  if (hidden && !sensitive) cls.push('is-hidden');
  const mark = e.writable === false ? 'lock' : e.link ? 'link' : null;
  const note = e.link ? `→ ${e.link}${e.broken ? ' (missing)' : ''}` : null;
  return { icon: kind.icon, cls: cls.join(' '), mark, note };
}

/** What the marks and colours mean, for screen readers and the long-press title. */
export function fileMeaning(e: FileEntry): string {
  const bits: string[] = [];
  if (SENSITIVE.some((r) => r.test(e.name))) bits.push('sensitive');
  if (e.repo) bits.push('git repository');
  if (!e.dir && e.exec) bits.push('executable');
  if (e.link) bits.push(`link to ${e.link}${e.broken ? ', missing' : ''}`);
  if (e.writable === false) bits.push('read-only');
  return bits.join(', ');
}

export { Lock, Link2 };
