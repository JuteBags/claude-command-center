import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connect, loadState } from './api.ts';
import { installErrorReporting, reportError } from './report.ts';
import { getState, setState, useStore } from './store.ts';
import { registerServiceWorker } from './push.ts';
import { App } from './App.tsx';
import { setSolidChrome } from './util.ts';

setSolidChrome();
import { initAttachments } from './attachments.ts';
import { pinToVisualViewport } from './viewport.ts';
import { Component, type ReactNode } from 'react';
import { installChunkRecovery, isChunkError, reloadOnce } from './update.ts';

/**
 * If anything throws while rendering, report it to the box, then heal: load fresh state and draw again, once.
 * Only a second error within 30 s shows the error screen, and its "Try again" redraws without reloading the page.
 */
class Boundary extends Component<{ children: ReactNode }, { err: Error | null; healing: boolean }> {
  state = { err: null as Error | null, healing: false };
  private healedAt = 0;
  static getDerivedStateFromError(err: Error) { return { err }; }
  componentDidCatch(err: Error, info: { componentStack?: string | null }) {
    console.error('[ccc] render error', err);
    // CCC was updated under this page: its old lazy chunk is gone. Reload once; the screen below covers a repeat.
    if (isChunkError(err)) { reloadOnce(); return; }
    if (err.message === CRASH_MSG && crashLeft > 0) crashLeft--;
    reportError('render', err, info.componentStack ?? undefined);
    if (Date.now() - this.healedAt > 30_000) { this.healedAt = Date.now(); void this.retry(); }
  }
  retry = async () => {
    this.setState({ healing: true });
    try { if (!getState().demo) await loadState(); } catch { /* offline: draw what we have */ }
    this.setState({ err: null, healing: false });
  };
  render() {
    if (!this.state.err) return this.props.children;
    if (this.state.healing) return <div className="login"><p className="muted">Refreshing…</p></div>;
    if (isChunkError(this.state.err)) return (
      <div className="login">
        <h1>CCC was updated</h1>
        <p className="muted">This page is from before the update. Reload to get the new version. Your agents keep running.</p>
        <button className="btn primary" onClick={() => location.reload()}>Reload</button>
      </div>
    );
    return (
      <div className="login">
        <h1>Something went wrong</h1>
        <p className="muted">CCC hit a snag drawing this screen. Your agents keep running.</p>
        <button className="btn primary" onClick={() => void this.retry()}>Try again</button>
        <button className="btn" onClick={() => location.reload()}>Reload the page</button>
        <p className="faint small">{String(this.state.err.message).slice(0, 160)}</p>
      </div>
    );
  }
}
import '@fontsource-variable/hanken-grotesk';
import '@fontsource/ibm-plex-mono/400.css';
import './app.css';

// Test-only (server started with CCC_TEST_HOOKS=1): window.__cccCrash(n) makes rendering throw until the error
// boundary has caught it n times (React's own retry doesn't count), to check error reporting and self-heal.
// n = 1: the boundary heals unseen. n = 2: the error screen shows (its Try again then draws normally).
const CRASH_MSG = 'CCC test hook: forced render error';
let crashLeft = 0;
function CrashProbe() {
  useStore((s) => s); // redraw on any change, so a forced crash fires at once
  if (crashLeft > 0) throw new Error(CRASH_MSG);
  return null;
}
(window as any).__cccCrash = (n = 1) => {
  if (!getState().config?.testHooks) return 'test hooks are off (start the server with CCC_TEST_HOOKS=1)';
  crashLeft = n; setState({}); return `rendering throws until the error boundary has caught it ${n} time(s)`;
};
installErrorReporting();
installChunkRecovery();

connect();
// Attachments left in a composer (a reload, the app killed mid-upload): back in their chats, uploads carrying on.
if (!getState().demo) void initAttachments();
// Android Chrome offers "Install" through this event; keep it for the Install button in Settings.
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); (window as any).__cccInstall = e; window.dispatchEvent(new Event('ccc:installable')); });
void registerServiceWorker();
pinToVisualViewport();
createRoot(document.getElementById('root')!).render(<StrictMode><Boundary><CrashProbe /><App /></Boundary></StrictMode>);
