// Seated's service worker: push alerts only (src/map/alerts.tsx, src/server/alerts.ts).
// No fetch listener and no Cache API, on purpose: a cached page or data.json would freeze the map.
self.addEventListener('push', (event) => {
  let msg = {};
  try {
    msg = event.data ? event.data.json() : {};
  } catch {
    msg = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(msg.title || 'Seated: a table opened', {
      body: msg.body || 'Tap to see it on the map.',
      data: { url: msg.url || '/' },
      tag: msg.url || 'seated',
    }),
  );
});

// Opens only https:// pages (a booking site, or the map on its own origin); any other scheme (javascript:, data:) opens the map.
function safeUrl(raw) {
  try {
    const u = new URL(typeof raw === 'string' && raw ? raw : '/', self.location.origin);
    return u.protocol === 'https:' || u.origin === self.location.origin ? u.href : self.location.origin + '/';
  } catch {
    return self.location.origin + '/';
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(safeUrl(event.notification.data && event.notification.data.url)));
});
