// Local-first PWA Service Worker for GitHub Pages:
// - Hashed build assets (/assets/*, /fonts/*, /icons/*): Cache-First (0ms instant load)
// - App shell (./ & ./index.html): Stale-While-Revalidate with true byte-level diff
//   -> serves cached copy immediately (zero white-screen wait), checks GitHub Pages in background,
//      and notifies clients ONLY when index.html bytes actually changed (immune to CDN ETag churn).
// - Data files (/data/*.gz): served from cache immediately; byte-accurate update checks are handled
//   by cachedAsset.ts (which sends `cache: 'no-cache'` requests that bypass SWR straight to network).
const CACHE = 'birt-pwa-v3';
const SHELL = ['./', './index.html', './manifest.webmanifest', './favicon.svg'];
const SCOPE = self.registration?.scope ?? self.location.href;
const APP_SHELL_PATH = new URL('./index.html', SCOPE).pathname;
const APP_ROOT_PATH = new URL('./', SCOPE).pathname;

let appShellCheckPromise = null;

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

function isAppShellPath(pathname) {
  return pathname === APP_ROOT_PATH || pathname === APP_SHELL_PATH;
}

async function notifyClients(kind, url) {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of list) {
    client.postMessage({ type: 'BIRT_UPDATE_AVAILABLE', kind, url });
  }
}

async function bytesDiffer(cachedRes, freshRes) {
  if (!cachedRes) return false;
  // Fast path: identical strong ETag guarantees identical body
  const cEtag = cachedRes.headers.get('etag');
  const fEtag = freshRes.headers.get('etag');
  if (cEtag && fEtag && cEtag === fEtag && !cEtag.startsWith('W/')) {
    return false;
  }

  // Always verify actual response bytes so Fastly/GitHub Pages ETag or gzip/br churn never false-triggers!
  try {
    const [a, b] = await Promise.all([
      cachedRes.clone().arrayBuffer(),
      freshRes.clone().arrayBuffer(),
    ]);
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

/** Deduplicated background check for index.html updates; keeps './' and './index.html' cache entries in sync */
function revalidateAppShell() {
  if (appShellCheckPromise) return appShellCheckPromise;
  appShellCheckPromise = (async () => {
    try {
      const cache = await caches.open(CACHE);
      const rootReq = new Request('./', { method: 'GET' });
      const htmlReq = new Request('./index.html', { method: 'GET' });
      const cached = (await cache.match(htmlReq)) ?? (await cache.match(rootReq));

      const fresh = await fetch(htmlReq, { cache: 'no-cache' });
      if (!fresh.ok || fresh.type !== 'basic') return;

      const changed = cached ? await bytesDiffer(cached, fresh) : false;
      await Promise.all([
        cache.put(htmlReq, fresh.clone()),
        cache.put(rootReq, fresh.clone()),
      ]);

      if (changed) {
        await notifyClients('app', APP_SHELL_PATH);
      }
    } catch {
      // Offline or transient network error: keep serving cached shell silently
    } finally {
      appShellCheckPromise = null;
    }
  })();
  return appShellCheckPromise;
}

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || msg.type !== 'BIRT_CHECK_UPDATES') return;
  event.waitUntil(revalidateAppShell());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Explicit network bypass (e.g. cachedAsset.ts background revalidation) goes straight to network & refreshes cache
  if (req.cache === 'no-cache' || req.cache === 'reload') {
    event.respondWith(
      fetch(req).then((fresh) => {
        if (fresh.ok && fresh.type === 'basic') {
          const copy = fresh.clone();
          event.waitUntil(
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => undefined),
          );
        }
        return fresh;
      }),
    );
    return;
  }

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

  // 2. App shell navigation (./ or ./index.html): instant cache + deduplicated byte-diff check
  if (req.mode === 'navigate' || isAppShellPath(url.pathname)) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = (await cache.match('./index.html')) ?? (await cache.match('./'));
        if (hit) {
          event.waitUntil(revalidateAppShell());
          return hit;
        }
        try {
          const fresh = await fetch(req);
          if (fresh.ok && fresh.type === 'basic') {
            const c1 = fresh.clone();
            const c2 = fresh.clone();
            event.waitUntil(
              Promise.all([cache.put('./index.html', c1), cache.put('./', c2)]).catch(
                () => undefined,
              ),
            );
          }
          return fresh;
        } catch {
          return Response.error();
        }
      }),
    );
    return;
  }

  // 3. Other same-origin files (manifest, favicon, data/*.gz): instant cache + silent refresh (no false app toast)
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) {
        event.waitUntil(
          fetch(req, { cache: 'no-cache' })
            .then((fresh) => {
              if (fresh.ok && fresh.type === 'basic') {
                return cache.put(req, fresh.clone());
              }
              return undefined;
            })
            .catch(() => undefined),
        );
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
