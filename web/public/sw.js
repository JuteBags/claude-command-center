// Service worker: Web Push, and the app shell kept on the device so opening or resuming is instant even when
// the network is slow (the page then shows the last view from its own cache and refreshes it live).
// Never caches the API, the WebSocket, hooks or sign-in: only the app's own files.
const SHELL = 'ccc-shell-v1';
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icon-192.png'])).catch(() => {}));
});
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('ccc-shell-') && k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/^\/(api|ws|hook|login)(\/|$)/.test(url.pathname)) return; // live data: always the network
  // Built files have content hashes in their names: cache first, forever.
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(caches.open(SHELL).then(async (c) => (await c.match(req)) ?? fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; })));
    return;
  }
  // The page itself: the network if it answers within 2.5 s (so updates arrive), else the cached copy.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const c = await caches.open(SHELL);
      const net = fetch(req).then((r) => { if (r.ok) c.put('/', r.clone()); return r; });
      const timeout = new Promise((r) => setTimeout(() => r(null), 2500));
      const first = await Promise.race([net.catch(() => null), timeout]);
      return first ?? (await c.match('/')) ?? net;
    })());
    return;
  }
  // Icons, manifest: cached copy now, refreshed in the background.
  if (/\.(png|svg|webmanifest|ico)$/.test(url.pathname)) {
    e.respondWith(caches.open(SHELL).then(async (c) => {
      const hit = await c.match(req);
      const net = fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => hit);
      return hit ?? net;
    }));
  }
});

self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { title: 'CCC', body: e.data?.text() ?? '' }; }
  const actions = [];
  // Claude's one-question form: the options are the buttons. Otherwise a permission: Allow / Deny.
  if (p.approvalId && p.answers) p.answers.slice(0, 2).forEach((a, i) => actions.push({ action: 'answer:' + i, title: String(a.label).slice(0, 30) }));
  else if (p.approvalId) actions.push({ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' });
  else if (p.denyId) actions.push({ action: 'deny', title: 'Deny' }); // risky: allowed only in the app, by holding
  else if (p.choices) for (const c of p.choices.slice(0, 2)) actions.push({ action: 'choice:' + c.index, title: c.label.slice(0, 30) });
  e.waitUntil(self.registration.showNotification(p.title || 'CCC', {
    body: p.body || '', tag: p.tag, renotify: !!p.urgent, requireInteraction: !!p.urgent,
    icon: '/icon-192.png', badge: '/badge-96.png', data: p, actions,
  }));
});

const post = (url, body) => fetch(url, {
  method: 'POST', credentials: 'same-origin',
  headers: { 'content-type': 'application/json', 'x-ccc': '1' }, body: JSON.stringify(body),
});

self.addEventListener('notificationclick', (e) => {
  const p = e.notification.data || {};
  e.notification.close();
  const act = e.action;
  e.waitUntil((async () => {
    if (act === 'allow' || act === 'deny') {
      const id = act === 'deny' ? (p.approvalId || p.denyId) : p.approvalId;
      const r = id ? await post('/api/approvals/' + encodeURIComponent(id), { decision: act }) : null;
      if (r && r.ok) return;
    } else if (act.startsWith('answer:')) {
      const a = (p.answers || [])[Number(act.slice(7))];
      if (a) {
        const r = await post('/api/approvals/' + encodeURIComponent(p.approvalId), { decision: 'allow', answers: { [a.question]: a.label } });
        if (r.ok) return;
      }
    } else if (act.startsWith('choice:')) {
      const r = await post('/api/agents/' + encodeURIComponent(p.agentId) + '/choose', { dialogKey: p.dialogKey, index: Number(act.slice(7)) });
      if (r.ok) return;
    }
    const url = new URL(p.url || '/', self.location.origin).href;
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) { if ('focus' in w) { await w.focus(); if ('navigate' in w) await w.navigate(url).catch(() => {}); return; } }
    await self.clients.openWindow(url);
  })());
});
