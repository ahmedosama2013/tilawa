const VERSION = 'tilawa-v3';
const AUDIO_CACHE = 'tilawa-audio'; // downloaded recitations; never wiped by a version bump
const SHELL = ['./', 'index.html', 'style.css', 'script.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
const API_HOST = 'api.alquran.cloud';
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== AUDIO_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function networkFirst(req) {
  const cache = await caches.open(VERSION);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw err;
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req);
  const fresh = fetch(req).then((res) => {
    if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
    return res;
  }).catch(() => hit);
  return hit || fresh;
}

// Serves a downloaded ayah (stored under its original URL) with HTTP range support so seeking works.
async function serveOfflineAudio(req, target) {
  const cache = await caches.open(AUDIO_CACHE);
  const hit = target ? await cache.match(target) : null;
  if (!hit) return new Response('Not downloaded', { status: 404 });
  const buf = await hit.arrayBuffer();
  const size = buf.byteLength;
  const type = hit.headers.get('content-type') || 'audio/mpeg';
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (!m || (m[1] === '' && m[2] === '')) {
    return new Response(buf, { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
  }
  const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  }
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' }
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const reqUrl = new URL(req.url);
  if (req.method === 'GET' && reqUrl.origin === location.origin && reqUrl.pathname.endsWith('/offline-audio')) {
    return e.respondWith(serveOfflineAudio(req, reqUrl.searchParams.get('u')));
  }
  if (req.method !== 'GET' || req.headers.has('range')) return; // audio streams straight from the network
  const url = new URL(req.url);

  if (url.hostname === API_HOST) return e.respondWith(networkFirst(req));
  if (FONT_HOSTS.includes(url.hostname)) return e.respondWith(staleWhileRevalidate(req));
  if (url.origin === location.origin) {
    if (req.mode === 'navigate') {
      // Deep links like /surah/108 fall back to the cached app shell when the server has no such file.
      e.respondWith(networkFirst(req)
        .then((res) => (res.ok ? res : caches.match('index.html').then((c) => c || res)))
        .catch(() => caches.match('index.html')));
    } else if (req.destination === 'image') {
      e.respondWith(staleWhileRevalidate(req));
    } else {
      // Scripts, styles and the manifest are fetched fresh first, so the page never runs an old
      // script.js against a new index.html. The cache is only the offline fallback.
      e.respondWith(networkFirst(req));
    }
  }
});