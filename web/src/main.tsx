import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connect } from './api.ts';
import { registerServiceWorker } from './push.ts';
import { App } from './App.tsx';
import { Component, type ReactNode } from 'react';

/** If anything throws while rendering, show a way back instead of a blank page. */
class Boundary extends Component<{ children: ReactNode }, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) { return { err }; }
  componentDidCatch(err: Error) { console.error('[ccc] render error', err); }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="login">
        <h1>Something went wrong</h1>
        <p className="muted">CCC hit a snag drawing this screen. Your agents keep running.</p>
        <button className="btn primary" onClick={() => location.reload()}>Reload</button>
        <p className="faint small">{String(this.state.err.message).slice(0, 160)}</p>
      </div>
    );
  }
}
import './styles.css';

connect();
// Android Chrome offers "Install" through this event; keep it for the Install button in Settings.
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); (window as any).__cccInstall = e; window.dispatchEvent(new Event('ccc:installable')); });
void registerServiceWorker();
createRoot(document.getElementById('root')!).render(<StrictMode><Boundary><App /></Boundary></StrictMode>);
