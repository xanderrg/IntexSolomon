
//this file acts as a 'service worker' to cache the files needed to open the files offline

<<<<<<< Updated upstream
import { syncOutbox } from './sync.js';

const cacheName = 'srca-field-shell-v21';
=======
const cacheName = 'srca-field-shell-v25';
>>>>>>> Stashed changes
const scope = '/fieldapp/';
const files = ['', 'style.css', 'app.js', 'store.js', 'sync.js', 'sites.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const allowed = new Set(files.map(file => scope + file));

// Only cache the explicit generic shell and scripts. API responses and login are always online.
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    // Revalidate HTTP cache entries when installing a new offline shell.
    await cache.addAll([...allowed].map(path => new Request(path, { cache: 'reload', redirect: 'error' })));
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
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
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
self.addEventListener('sync', event => {
  if (event.tag === 'srca-field-outbox') {
    event.waitUntil(syncOutbox().then(result => {
      if (result.failure) throw result.failure;
    }).catch(error => {
      // The page can ask for sign-in when the worker next opens it.
      if (error.status !== 401 && error.status !== 403) throw error;
    }));
  }
});
