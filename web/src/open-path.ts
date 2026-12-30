// Tap a path in a reply: a file opens in the viewer (video and sound play there), a folder opens in the browser.
import { api, WORKSPACE } from './api.ts';
import { getState, toast } from './store.ts';
import { base, go } from './util.ts';
import { homeOf, placeOf, tappablePath } from './ui/paths.ts';

/** Sent to a file browser that is already on screen (a link inside a file it shows). */
export const OPEN_EVENT = 'ccc:files-open';

const agentOf = (id?: string) => (id ? getState().agents.find((a) => a.id === id) ?? null : null);
export function pathIn(text: string, agentId?: string): string | null {
  const root = getState().config?.workRoot ?? '';
  return tappablePath(text, [agentOf(agentId)?.cwd ?? '', root], homeOf(root));
}

let asked = 0;
/** Open `path` (full, or relative to the agent's folder). Looks first, so a path that is gone says so in place. */
export async function openPath(path: string, agentId?: string): Promise<void> {
  const agent = agentOf(agentId), root = getState().config?.workRoot ?? '', home = homeOf(root);
  let abs = path.startsWith('~/') && home ? `${home}/${path.slice(2)}` : path;
  if (!abs.startsWith('/') && agent) abs = `${agent.cwd.replace(/\/+$/, '')}/${abs.replace(/^\.\//, '')}`;
  const at = placeOf(abs, agent, root, WORKSPACE);
  // Not in a folder the browser may list. An image can still be shown from anywhere, so the agent's own viewer tries.
  if (!at) { if (agent) show(agent.id, null, path); else toast('That is outside the folders CCC can open.', 'warn'); return; }
  const mine = ++asked;
  const parent = at.rel.includes('/') ? at.rel.slice(0, at.rel.lastIndexOf('/')) : '.';
  let dir = at.rel === '.';
  if (!dir) {
    try {
      const l = await api.files(at.id, parent);
      const e = l.entries.find((x) => x.name === base(at.rel));
      if (e) dir = e.dir;
      else {
        // Not listed: hidden from the list (node_modules…), past its limit, or really gone.
        dir = await api.files(at.id, at.rel).then(() => true, () => false);
        if (!dir && l.entries.length < 2000) { if (mine === asked) toast(`${base(at.rel)} is not there any more.`, 'warn'); return; }
      }
    } catch (e: any) {
      if (mine === asked) toast(e?.status === 404 ? `${base(at.rel)} is not there any more.` : 'Could not open it. Check the connection and try again.', 'warn');
      return;
    }
  }
  if (mine !== asked) return; // tapped another one meanwhile
  show(at.id, dir ? at.rel : parent, dir ? null : at.rel);
}

function show(id: string, dir: string | null, file: string | null) {
  const key = `ccc.files.${id}`;
  try {
    if (dir !== null) sessionStorage.setItem(key, dir);
    if (file !== null) sessionStorage.setItem(`${key}.file`, file); else sessionStorage.removeItem(`${key}.file`);
  } catch { /* private mode */ }
  go(id === WORKSPACE ? 'files/all' : `agent/${id}/files`);
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { id, dir, file } }));
}
