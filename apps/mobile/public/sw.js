/*
 * A cache for the shell, and nothing clever.
 *
 * The phone has to open on the walk to the stop, on mobile data, with the machine that serves
 * this bundle asleep at home. So the application itself is cached on first load and served from
 * the cache afterwards; the day's plan is not cached here at all, because it lives in the phone's
 * own storage where the application can reason about how old it is.
 *
 * Requests to the API are never cached. A stale departure time served from a cache would be worse
 * than an error: an error sends the student to look at the timetable, and a stale answer sends
 * them to the stop at the wrong minute.
 */
const CACHE = 'atlas-shell-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) return;
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        // Network first while it is reachable, so a rebuilt client is picked up rather than
        // pinned forever by its own cache.
        const fresh = await fetch(request);
        if (fresh.ok) await cache.put(request, fresh.clone());
        return fresh;
      } catch {
        const hit = await cache.match(request);
        if (hit) return hit;
        const shell = await cache.match('/mobile/index.html');
        if (shell) return shell;
        throw new Error('offline and nothing cached');
      }
    })(),
  );
});
