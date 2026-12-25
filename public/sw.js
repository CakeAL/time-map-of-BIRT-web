// Local-first PWA Service Worker for GitHub Pages:
// - Hashed build assets (/assets/*, /fonts/*, /icons/*): Cache-First (0ms instant load)
// - App shell & data files (index.html, ./, manifest, data/*.gz): Stale-While-Revalidate
//   -> serves cached copy immediately (zero white-screen wait), checks GitHub Pages in background,
//      and notifies open clients when a newer version is cached.
const CACHE = 'birt-pwa-v2';
const SHELL = ['./', './index.html', './manifest.webmanifest', './favicon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isImmutableAsset(pathname) {
  return (
    pathname.includes('/assets/') ||
    pathname.includes('/fonts/') ||
    pathname.includes('/icons/')
  );
}

function isDataAsset(pathname) {
  return pathname.includes('/data/') && pathname.endsWith('.gz');
}

async function notifyClients(kind, url) {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of list) {
    client.postMessage({ type: 'BIRT_UPDATE_AVAILABLE', kind, url });
  }
}

async function hasResponseChanged(cachedRes, freshRes) {
  if (!cachedRes) return false;
  const cEtag = cachedRes.headers.get('etag');
  const fEtag = freshRes.headers.get('etag');
  if (cEtag && fEtag) return cEtag !== fEtag;

  const cMod = cachedRes.headers.get('last-modified');
  const fMod = freshRes.headers.get('last-modified');
  if (cMod && fMod) return cMod !== fMod;

  const cLen = cachedRes.headers.get('content-length');
  const fLen = freshRes.headers.get('content-length');
  if (cLen && fLen && cLen !== fLen) return true;

  // Fallback byte comparison for small HTML/manifest when server omits validators
  try {
    const [a, b] = await Promise.all([cachedRes.clone().arrayBuffer(), freshRes.clone().arrayBuffer()]);
    if (a.byteLength !== b.byteLength) return true;
    const va = new Uint8Array(a);
    const vb = new Uint8Array(b);
    for (let i = 0; i < va.length; i++) {
      if (va[i] !== vb[i]) return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function revalidateRequest(req, cachedRes, pathname) {
  try {
    const fresh = await fetch(req, { cache: 'no-cache' });
    if (!fresh.ok || fresh.type !== 'basic') return;
    const changed = await hasResponseChanged(cachedRes, fresh);
    const cache = await caches.open(CACHE);
    await cache.put(req, fresh.clone());
    if (changed) {
      await notifyClients(isDataAsset(pathname) ? 'data' : 'app', pathname);
    }
  } catch {
    // Offline or network hiccup: cached copy remains valid
  }
}

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || msg.type !== 'BIRT_CHECK_UPDATES') return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const targets = ['./', './index.html'];
      for (const rel of targets) {
        const req = new Request(rel, { method: 'GET' });
        const cached = await cache.match(req);
        if (cached) {
          await revalidateRequest(req, cached, new URL(req.url).pathname);
        }
      }
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1. Immutable hashed assets (JS/CSS/fonts/icons): Cache-First
  if (isImmutableAsset(url.pathname)) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const fresh = await fetch(req);
        if (fresh.ok && fresh.type === 'basic') {
          event.waitUntil(cache.put(req, fresh.clone()).catch(() => undefined));
        }
        return fresh;
      }),
    );
    return;
  }

  // 2. App shell & data payloads: Stale-While-Revalidate (instant cache + silent GitHub Pages check)
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit =
        (await cache.match(req)) ??
        (req.mode === 'navigate'
          ? (await cache.match('./')) ?? (await cache.match('./index.html'))
          : undefined);

      if (hit) {
        event.waitUntil(revalidateRequest(req, hit, url.pathname));
        return hit;
      }

      try {
        const fresh = await fetch(req);
        if (fresh.ok && fresh.type === 'basic') {
          event.waitUntil(cache.put(req, fresh.clone()).catch(() => undefined));
        }
        return fresh;
      } catch {
        return Response.error();
      }
    }),
  );
});
