// Caches the Field App shell and public map assets so it can reopen offline while keeping staff API responses out of the cache.

const cacheName = 'srca-field-shell-v42';
const scope = '/fieldapp/';
const countryBoundary = '/api/country?country=Solomon%20Islands';
const leafletBase = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet';
const mapAssets = new Set([leafletBase + '.js', leafletBase + '.css']);
const files = ['', 'app.js', 'store.js', 'sync.js', 'sites.js', 'map-zoom.js', 'solomon-coastline.geojson',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const allowed = new Set([...files.map(file => scope + file), '/styles.css']);

// Cache the generic shell and the public country boundary. Staff APIs stay online.
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    // Revalidate HTTP cache entries when installing a new offline shell.
    await cache.addAll([...allowed].map(path => new Request(path, { cache: 'reload', redirect: 'error' })));
    // Preserve the public boundary across app updates and try to warm it on first install.
    const previous = await caches.match(countryBoundary);
    if (previous) await cache.put(countryBoundary, previous);
    else await cacheBoundary(cache).catch(() => {});
    await Promise.allSettled([...mapAssets].map(async url => {
      const cached = await caches.match(url);
      if (cached) await cache.put(url, cached);
      else await cache.add(new Request(url, { mode: 'cors', signal: AbortSignal.timeout(6000) }));
    }));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('srca-field-shell-') && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

async function cacheBoundary(cache) {
  const response = await fetch(countryBoundary, { signal: AbortSignal.timeout(6000) });
  if (response.ok) {
    const data = await response.clone().json();
    if (['Polygon', 'MultiPolygon'].includes(data?.boundary?.type)) {
      await cache.put(countryBoundary, response.clone());
    }
  }
  return response;
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (mapAssets.has(url.href) && event.request.mode === 'cors') {
    event.respondWith(caches.open(cacheName).then(async cache => {
      const cached = await cache.match(url.href);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response.ok) await cache.put(url.href, response.clone());
      return response;
    }));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname + url.search === countryBoundary) {
    event.respondWith(caches.open(cacheName).then(async cache =>
      await cache.match(countryBoundary) || cacheBoundary(cache)));
    return;
  }
  if (url.pathname === scope + 'records/new') {
    event.respondWith(Promise.resolve(Response.redirect(new URL(scope + url.search, url.origin))));
    return;
  }
  if (event.request.mode === 'navigate' && (url.pathname === scope || url.pathname === '/fieldapp')) {
    event.respondWith(fetch(event.request).catch(async error => {
      const shell = await caches.match(scope, { cacheName });
      if (shell) return shell;
      throw error;
    }));
    return;
  }
  if (!allowed.has(url.pathname)) return;
  event.respondWith(caches.open(cacheName).then(async cache => {
    return await cache.match(url.pathname) || fetch(event.request);
  }));
});
