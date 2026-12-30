// Crash reports to the box (#22): a render error, window.onerror or an unhandled rejection is POSTed with its stack,
// the route and the app version, and the server logs it. At most a few per minute from one page.
let sent: number[] = [];
const seen = new Set<string>();

/** The running bundle (index-<hash>.js), so a stack can be matched to its build. */
export function appVersion(): string {
  const s = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';
  return s.split('/').pop() || 'dev';
}

export function reportError(kind: 'render' | 'error' | 'rejection', err: unknown, componentStack?: string) {
  try {
    const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : JSON.stringify(err ?? null));
    const key = `${kind}|${e.message}`;
    const now = Date.now();
    sent = sent.filter((t) => now - t < 60_000);
    if (seen.has(key) || sent.length >= 5) return;
    seen.add(key); sent.push(now);
    if (new URLSearchParams(location.search).has('demo')) return;
    void fetch('/api/client-error', {
      method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'content-type': 'application/json', 'x-ccc': '1' },
      body: JSON.stringify({ kind, message: e.message, stack: e.stack ?? '', componentStack: componentStack ?? '', route: location.hash || location.pathname, version: appVersion() }),
    }).catch(() => {});
  } catch { /* reporting must never throw */ }
}

export function installErrorReporting() {
  window.addEventListener('error', (ev) => { if (ev.error || ev.message) reportError('error', ev.error ?? ev.message); });
  window.addEventListener('unhandledrejection', (ev) => reportError('rejection', ev.reason));
}

/** Something worth a line in the box's client log that isn't a crash (e.g. why a voice note stopped, #19). */
export function reportEvent(kind: 'voice' | 'upload', message: string) {
  try {
    const now = Date.now();
    sent = sent.filter((t) => now - t < 60_000);
    if (sent.length >= 5 || new URLSearchParams(location.search).has('demo')) return;
    sent.push(now);
    void fetch('/api/client-error', {
      method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'content-type': 'application/json', 'x-ccc': '1' },
      body: JSON.stringify({ kind, message, route: location.hash || location.pathname, version: appVersion() }),
    }).catch(() => {});
  } catch { /* reporting must never throw */ }
}
