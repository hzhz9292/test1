self.addEventListener('install', event => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  let payload = { title: 'Buddha Chat', body: 'Новое событие', data: {} };
  try { payload = event.data.json(); } catch {}
  const options = {
    body: payload.body || '',
    data: payload.data || {},
    badge: '/assets/icon-192.png',
    icon: '/assets/icon-192.png',
    vibrate: [120, 80, 120],
    tag: payload.data?.type === 'call' ? 'incoming-call' : 'message',
    renotify: true
  };
  event.waitUntil(self.registration.showNotification(payload.title || 'Buddha Chat', options));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const allClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of allClients) {
      if ('focus' in client) { client.focus(); client.navigate(url); return; }
    }
    await clients.openWindow(url);
  })());
});
