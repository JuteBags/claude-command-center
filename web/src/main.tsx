import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connect } from './api.ts';
import { registerServiceWorker } from './push.ts';
import { App } from './App.tsx';
import './styles.css';

connect();
// Android Chrome offers "Install" through this event; keep it for the Install button in Settings.
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); (window as any).__cccInstall = e; window.dispatchEvent(new Event('ccc:installable')); });
void registerServiceWorker();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
