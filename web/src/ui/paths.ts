// Paths in a reply: which ones can be tapped, and where they open. No React here, so it is tested on its own.

const trim = (p: string) => p.replace(/\/+$/, '') || '/';
const within = (root: string, p: string) => p === root || p.startsWith(root === '/' ? '/' : `${root}/`);

/** The home folder, read off the work folder (`~/x` in a reply means the machine's home, not the phone's). */
export function homeOf(workRoot: string): string | null {
  return /^(\/(?:home|Users)\/[^/]+|\/root)(?=\/|$)/.exec(workRoot)?.[1] ?? null;
}

/**
 * Text in `backticks` that is a full path CCC can open: the absolute path, or null. Only full paths (`/…`, `~/…`)
 * inside a folder the file browser may show, so a slash command, an API route or a pattern never looks tappable.
 */
export function tappablePath(text: string, roots: string[], home: string | null): string | null {
  let t = text.trim();
  if (t.length < 3 || t.length > 1024 || /[\n*?<>|{}$"\\]|\.\.\.|…|:\/\//.test(t)) return null;
  if (t.startsWith('~/')) { if (!home) return null; t = `${home}/${t.slice(2)}`; }
  if (!t.startsWith('/') || t.startsWith('//')) return null;
  t = t.replace(/:\d+(?:[:-]\d+)?$/, ''); // file.ts:12
  if (t.split('/').includes('..')) return null;
  const abs = trim(t);
  // "/home/me/a.sh --fast" is a command. A name with spaces is fine when it ends like a file or a folder.
  if (/\s-{1,2}\w|\s[/~]/.test(abs)) return null;
  return roots.some((r) => r && within(trim(r), abs)) ? abs : null;
}

/** Which file browser shows `abs`: the agent's own folder first, else the whole work folder. Paths are relative to it. */
export function placeOf(abs: string, agent: { id: string; cwd: string } | null, workRoot: string, workspace: string): { id: string; rel: string } | null {
  const p = trim(abs);
  for (const [id, r] of [[agent?.id, agent?.cwd], [workspace, workRoot]] as const) {
    if (!id || !r) continue;
    const root = trim(r);
    if (within(root, p)) return { id, rel: p === root ? '.' : p.slice(root === '/' ? 1 : root.length + 1) };
  }
  return null;
}
