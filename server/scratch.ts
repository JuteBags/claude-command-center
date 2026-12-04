// Agents' temp files and caches on a scratch disk (e.g. a box's /mnt/temp) instead of the root disk.
// Decided at each agent start, never baked into the unit: the scratch disk may be missing (a `nofail` mount)
// or wiped, and then agents simply fall back to the usual /tmp and ~/.cache.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Scratch { base: string | null; env: Record<string, string>; why: string }

/** Folders under <scratchRoot>/<user>/ and the variables that point at them. */
const DIRS: [string, string[]][] = [
  ['tmp', ['TMPDIR', 'TMP', 'TEMP']],
  ['cache', ['XDG_CACHE_HOME']],
  ['npm', ['npm_config_cache']],
  ['pip', ['PIP_CACHE_DIR']],
  ['uv', ['UV_CACHE_DIR']],
];

/**
 * The environment that sends temp + caches to `root`, or none (with why).
 * `root` must be on a different filesystem than "/" (a second disk that is mounted right now).
 */
export function scratchEnv(root: string | null | undefined, rootFs = '/'): Scratch {
  if (!root) return { base: null, env: {}, why: 'off' };
  let st: fs.Stats, sys: fs.Stats;
  try { st = fs.statSync(root); sys = fs.statSync(rootFs); } catch { return { base: null, env: {}, why: `${root} is missing (not mounted?): using /tmp` }; }
  if (!st.isDirectory()) return { base: null, env: {}, why: `${root} is not a folder: using /tmp` };
  if (st.dev === sys.dev) return { base: null, env: {}, why: `${root} is on the root disk (not mounted?): using /tmp` };
  const base = path.join(root, os.userInfo().username);
  try {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    fs.chmodSync(base, 0o700);
    const env: Record<string, string> = {};
    for (const [d, vars] of DIRS) {
      const p = path.join(base, d);
      fs.mkdirSync(p, { recursive: true, mode: 0o700 });
      for (const v of vars) env[v] = p;
    }
    return { base, env, why: 'in use' };
  } catch (e: any) {
    return { base: null, env: {}, why: `${base} is not writable (${e?.code ?? e}): using /tmp` };
  }
}

/** Free bytes on the filesystem holding `p`, or null. */
export function freeBytes(p: string): number | null {
  try { const s = fs.statfsSync(p); return s.bavail * s.bsize; } catch { return null; }
}
