// Timecard service worker v4 — offline-first app shell + smarter caching
// for CDN assets (fonts, PDF/Excel export libraries) so exports and full
// styling still work without a connection once they've been used once.
// v5: corrected the pdf.js CDN path to the legacy UMD build (the plain
// "build/pdf.min.js" path in pdfjs-dist 4.x is an ES module and never
// set window.pdfjsLib) — bumped again so this fix actually reaches
// installed clients instead of continuing to serve the old cached shell.
// v6: OCR progress was invisible — the toast auto-hides after 2.2s while
// real OCR can take 30s-2min, making it look frozen. Bumped so the new
// persistent progress UI in schedule-import.js actually reaches clients.
const CACHE_NAME = 'timecard-shell-v6';
const RUNTIME_CACHE = 'timecard-runtime-v6';
const SHELL_FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './storage-engine.js',
  './i18n.js',
  './verify.js',
  './reports.js',
  './scheduling-extra.js',
  './directory-extra.js',
  './schedule-import.js',
  './features-extra.js',
  './manifest.json',
  './icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== RUNTIME_CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Notify open tabs a new version has been installed, so the app can offer
// a "refresh to update" prompt instead of silently running stale code.
self.addEventListener('activate', () => {
  self.clients.matchAll().then(clients => clients.forEach(c => c.postMessage({ type: 'SW_UPDATED' })));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;

  // Same-origin app shell: cache-first, so the tracker always opens instantly
  // and keeps working offline, with any saved data still readable.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          return response;
        }).catch(() => cached);
      })
    );
    return;
  }

  // Third-party assets (fonts, EmailJS, jsPDF, SheetJS): network-first with
  // a runtime cache fallback, so a stale copy still works offline once it's
  // been fetched successfully at least once.
  event.respondWith(
    fetch(event.request).then((response) => {
      const copy = response.clone();
      caches.open(RUNTIME_CACHE).then((cache) => cache.put(event.request, copy));
      return response;
    }).catch(() => caches.match(event.request))
  );
});
