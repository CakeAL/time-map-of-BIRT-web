/**
 * Local-first IndexedDB asset cache with background revalidation against GitHub Pages.
 * - Warm open: returns cached decompressed ArrayBuffer in ~3-12ms (zero network wait).
 * - Background check: sends a lightweight HEAD (falling back to GET) with `cache: 'no-cache'`
 *   to compare ETag / Last-Modified / Content-Length; updates IndexedDB & notifies listeners only when changed.
 */

const IDB_NAME = 'birt-asset-cache-v3';
const IDB_STORE = 'assets';

const LEGACY_DBS = [
  'birt-time-map-cache-v1',
  'birt-time-map-cache-v2.4.2612.5',
  'birt-time-map-cache-v2.4.2612.6',
  'birt-time-map-cache-v2.4.2612.7',
  'birt-time-map-cache-v2.4.2612.8',
  'birt-time-map-cache-v2.4.2612.9',
  'birt-time-map-cache-v2.4.2612.10',
];

if (typeof indexedDB !== 'undefined') {
  for (const oldName of LEGACY_DBS) {
    try {
      indexedDB.deleteDatabase(oldName);
    } catch {
      // Ignore private mode / storage restrictions
    }
  }
}

interface CachedRecord {
  data: ArrayBuffer;
  etag: string | null;
  lastModified: string | null;
  contentLength: string | null;
}

export type UpdateKind = 'app' | 'data';

const updateListeners = new Set<(kind: UpdateKind, url: string) => void>();
const revalidatedThisSession = new Set<string>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

export function onAssetUpdateAvailable(cb: (kind: UpdateKind, url: string) => void): () => void {
  updateListeners.add(cb);
  return () => updateListeners.delete(cb);
}

export function notifyUpdateAvailable(kind: UpdateKind, url: string): void {
  for (const cb of updateListeners) {
    try {
      cb(kind, url);
    } catch {
      // Ignore listener errors
    }
  }
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function readRecord(key: string): Promise<CachedRecord | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => {
        const val = req.result as CachedRecord | undefined;
        resolve(val && val.data instanceof ArrayBuffer ? val : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeRecord(key: string, rec: CachedRecord): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(rec, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

let gunzipFallbackPromise: Promise<typeof import('fflate').gunzipSync> | null = null;

async function getGunzipFallback(): Promise<typeof import('fflate').gunzipSync> {
  if (!gunzipFallbackPromise) {
    gunzipFallbackPromise = import('fflate').then((mod) => mod.gunzipSync);
  }
  return gunzipFallbackPromise;
}

export async function maybeGunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;

  if (typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).arrayBuffer();
  }

  // Fallback for iOS/Safari < 16.4 (all iOS browsers share system WebKit) lacking DecompressionStream
  const gunzipSync = await getGunzipFallback();
  const out = gunzipSync(new Uint8Array(buf));
  return out.byteOffset === 0 && out.byteLength === out.buffer.byteLength
    ? (out.buffer as ArrayBuffer)
    : out.slice().buffer;
}

function buffersEqual(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const va = new Uint8Array(a);
  const vb = new Uint8Array(b);
  for (let i = 0; i < va.length; i++) {
    if (va[i] !== vb[i]) return false;
  }
  return true;
}

function extractValidators(headers: Headers): {
  etag: string | null;
  lastModified: string | null;
  contentLength: string | null;
} {
  return {
    etag: headers.get('etag'),
    lastModified: headers.get('last-modified'),
    contentLength: headers.get('content-length'),
  };
}

function validatorsMatch(
  cached: CachedRecord,
  fresh: { etag: string | null; lastModified: string | null; contentLength: string | null },
): boolean {
  let compared = 0;
  if (cached.etag && fresh.etag) {
    if (cached.etag !== fresh.etag) return false;
    compared++;
  }
  if (cached.lastModified && fresh.lastModified) {
    if (cached.lastModified !== fresh.lastModified) return false;
    compared++;
  }
  if (cached.contentLength && fresh.contentLength) {
    if (cached.contentLength !== fresh.contentLength) return false;
    compared++;
  }
  return compared > 0;
}

async function revalidateInBackground(
  url: string,
  cached: CachedRecord,
  onBackgroundUpdate?: (freshBuf: ArrayBuffer) => void,
): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (revalidatedThisSession.has(url)) return;
  revalidatedThisSession.add(url);

  try {
    // Step 1: Tiny HEAD probe to avoid re-downloading unchanged files from GitHub Pages
    let needsGet = true;
    try {
      const headRes = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
      if (headRes.ok) {
        const freshVals = extractValidators(headRes.headers);
        if (validatorsMatch(cached, freshVals)) {
          needsGet = false;
        }
      }
    } catch {
      // Some servers/proxies reject HEAD; fall through to GET
    }
    if (!needsGet) return;

    // Step 2: Fetch updated payload & confirm actual byte diff
    const getRes = await fetch(url, { cache: 'no-cache' });
    if (!getRes.ok) return;
    const raw = await getRes.arrayBuffer();
    const freshBuf = await maybeGunzip(raw);
    const freshVals = extractValidators(getRes.headers);
    const changed = !buffersEqual(cached.data, freshBuf);

    // Always persist updated validators so future HEAD checks succeed cleanly
    await writeRecord(url, { data: freshBuf, ...freshVals });

    if (changed) {
      if (onBackgroundUpdate) {
        onBackgroundUpdate(freshBuf);
      } else {
        notifyUpdateAvailable('data', url);
      }
    }
  } catch {
    // Offline or transient GitHub Pages network error: keep serving cached data silently
  }
}

export async function fetchCachedAsset(
  url: string,
  options?: { onBackgroundUpdate?: (freshBuf: ArrayBuffer) => void },
): Promise<ArrayBuffer> {
  const cached = await readRecord(url);
  if (cached) {
    // Return local cache immediately (0 network wait), check GitHub Pages asynchronously
    setTimeout(() => {
      void revalidateInBackground(url, cached, options?.onBackgroundUpdate);
    }, 600);
    return cached.data;
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  const raw = await res.arrayBuffer();
  const data = await maybeGunzip(raw);
  const vals = extractValidators(res.headers);
  void writeRecord(url, { data, ...vals });
  return data;
}
