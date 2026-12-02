// Service worker: Web Push only (no offline cache; the app is useless without the daemon anyway).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { title: 'CCC', body: e.data?.text() ?? '' }; }
  const actions = [];
  // Claude's one-question form: the options are the buttons. Otherwise a permission: Allow / Deny.
  if (p.approvalId && p.answers) p.answers.slice(0, 2).forEach((a, i) => actions.push({ action: 'answer:' + i, title: String(a.label).slice(0, 30) }));
  else if (p.approvalId) actions.push({ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' });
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
      const r = await post('/api/approvals/' + encodeURIComponent(p.approvalId), { decision: act });
      if (r.ok) return;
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
