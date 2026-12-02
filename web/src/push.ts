// Web Push: register the service worker, ask for permission, subscribe with the daemon's VAPID key.
// Works on https or on localhost (secure contexts). On iPhone, only from the installed home-screen app.
import { api } from './api.ts';
import { getState, setState, toast } from './store.ts';

export type PushStatus = 'unsupported' | 'denied' | 'off' | 'on';

function keyBytes(b64url: string): Uint8Array {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return (await navigator.serviceWorker.getRegistration('/')) ?? navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

/** Current state, without prompting. */
export async function pushStatus(): Promise<PushStatus> {
  if (!pushSupported() || getState().demo) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  return sub ? 'on' : 'off';
}

/** Turn notifications on: must be called from a tap (browsers require a user gesture for the prompt). */
export async function enablePush(): Promise<PushStatus> {
  if (!pushSupported()) { toast('This browser cannot receive push here (needs https or the installed app).', 'warn'); return 'unsupported'; }
  const key = getState().vapidPublicKey;
  if (!key) { toast('Server has no push key yet', 'error'); return 'off'; }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    report('permission', perm);
    toast('Notifications are blocked in the browser settings', 'warn');
    return perm === 'denied' ? 'denied' : 'off';
  }
  let step = 'service-worker';
  try {
    const reg = await registration();
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    // A key change on the server (new secrets) invalidates old subscriptions.
    const want = keyBytes(key);
    const have = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (sub && (!have || have.length !== want.length || have.some((b, i) => b !== want[i]))) { await sub.unsubscribe(); sub = null; }
    step = 'subscribe';
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want as BufferSource });
    step = 'save';
    const r = await api.pushSubscribe(sub.toJSON()) as { count?: number };
    setState({ pushSubscriptions: r?.count ?? getState().pushSubscriptions });
    return 'on';
  } catch (e: any) {
    report(step, e?.message ?? String(e));
    // Browsers without a push service (some Chromium forks) still get notifications while the app is open.
    toast(step === 'subscribe' ? 'This browser has no push service; notifications show only while the app is open' : `Could not turn on notifications: ${e?.message ?? e}`, 'warn');
    return 'off';
  }
}

/** Tell the daemon why push failed (lands in the audit log). */
function report(step: string, error: string) {
  void fetch('/api/push/report', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-ccc': '1' }, body: JSON.stringify({ step, error }) }).catch(() => {});
}

export async function disablePush(): Promise<PushStatus> {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await fetch('/api/push/unsubscribe', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-ccc': '1' }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
    await sub.unsubscribe();
  }
  return 'off';
}

/** Keep the service worker registered so notification actions work even before the user opens settings. */
export function registerServiceWorker() {
  if ('serviceWorker' in navigator && window.isSecureContext && !getState().demo) void registration().catch(() => {});
}
