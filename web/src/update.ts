// After `ccc update`, a page opened earlier runs old code. Two ways that shows (#F10 in the design review):
// 1. A lazy chunk it never loaded is gone or renamed: the import fails ("Failed to fetch dynamically imported
//    module"). The page reloads itself once; if that already happened in the last minute, it says so plainly.
// 2. The server's hello carries a newer build id than this page: a quiet "Updated · tap to reload" chip.

declare const __CCC_BUILD__: string;
/** This page's build id (set by the build; 'dev' under the Vite dev server). */
export const PAGE_BUILD: string = typeof __CCC_BUILD__ === 'string' ? __CCC_BUILD__ : 'dev';

const KEY = 'ccc.reloadedAt';
const WINDOW_MS = 60_000;

/** An error from loading a lazy chunk (Chrome, Safari and Firefox word it differently). */
export function isChunkError(e: unknown): boolean {
  const m = String((e as { message?: unknown })?.message ?? e ?? '');
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported|Failed to load module script|Unable to preload CSS/i.test(m);
}

/** Reload the page once. Returns false (and does nothing) if this tab already reloaded for this within a minute. */
export function reloadOnce(now = Date.now(), store: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage, reload = () => location.reload()): boolean {
  try {
    const last = Number(store.getItem(KEY) ?? 0);
    if (now - last < WINDOW_MS) return false;
    store.setItem(KEY, String(now));
  } catch { /* storage blocked: still reload, the loop guard is best effort */ }
  reload();
  return true;
}

/** The server runs a different build than this page (null/'dev' never count). */
export function isOutdated(serverBuild: unknown, page = PAGE_BUILD): boolean {
  return typeof serverBuild === 'string' && !!serverBuild && page !== 'dev' && serverBuild !== page;
}

/** Vite fires this when a preload of a lazy chunk fails: reload once instead of letting the import throw. */
export function installChunkRecovery() {
  window.addEventListener('vite:preloadError', (e) => { if (reloadOnce()) e.preventDefault(); });
}
