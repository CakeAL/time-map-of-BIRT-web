import type {
  CalendarType,
  CompiledPattern,
  EdgeRuntimeGeom,
  NetworkData,
  StationDeparture,
  TimetableDataset,
} from './types';

const DATA_CACHE_VERSION = 'v2.4.2612.10';
const IDB_NAME = `birt-time-map-cache-${DATA_CACHE_VERSION}`;
const IDB_STORE = 'blobs';

// Automatically purge legacy IndexedDB caches so stale timetable IDs or missing layovers never shadow new data
if (typeof indexedDB !== 'undefined') {
  for (const oldName of [
    'birt-time-map-cache-v1',
    'birt-time-map-cache-v2.4.2612.5',
    'birt-time-map-cache-v2.4.2612.6',
    'birt-time-map-cache-v2.4.2612.7',
    'birt-time-map-cache-v2.4.2612.8',
    'birt-time-map-cache-v2.4.2612.9',
  ]) {
    try {
      indexedDB.deleteDatabase(oldName);
    } catch {
      // Ignore storage quota / private mode restrictions
    }
  }
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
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
}

async function readCachedBuffer(key: string): Promise<ArrayBuffer | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeCachedBuffer(key: string, buf: ArrayBuffer): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(buf, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function fetchMaybeGzipped(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  const buf = await res.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  if (head[0] === 0x1f && head[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).arrayBuffer();
  }
  return buf;
}

export async function loadNetworkData(): Promise<NetworkData> {
  const buf = await fetchMaybeGzipped(`./data/network.json.gz?v=${DATA_CACHE_VERSION}`);
  return JSON.parse(new TextDecoder().decode(buf)) as NetworkData;
}

export function buildEdgeRuntimeGeoms(net: NetworkData): {
  geoms: EdgeRuntimeGeom[];
  byPairKey: Map<string, { geom: EdgeRuntimeGeom; reversed: boolean }>;
} {
  const geoms: EdgeRuntimeGeom[] = new Array(net.edges.length);
  const byPairKey = new Map<string, { geom: EdgeRuntimeGeom; reversed: boolean }>();

  for (let i = 0; i < net.edges.length; i++) {
    const edge = net.edges[i];
    const pts = edge.waypoints;
    const count = pts.length >> 1;
    const cumArc = new Float32Array(count);
    let acc = 0;
    for (let k = 1; k < count; k++) {
      const dx = pts[k * 2] - pts[(k - 1) * 2];
      const dy = pts[k * 2 + 1] - pts[(k - 1) * 2 + 1];
      acc += Math.hypot(dx, dy);
      cumArc[k] = acc;
    }

    // Compute exact arc-length midpoint for interval time shield placement
    const half = acc * 0.5;
    let midX = pts[0];
    let midY = pts[1];
    for (let k = 1; k < count; k++) {
      if (cumArc[k] >= half) {
        const segLen = cumArc[k] - cumArc[k - 1];
        const t = segLen > 1e-4 ? (half - cumArc[k - 1]) / segLen : 0;
        midX = pts[(k - 1) * 2] + (pts[k * 2] - pts[(k - 1) * 2]) * t;
        midY = pts[(k - 1) * 2 + 1] + (pts[k * 2 + 1] - pts[(k - 1) * 2 + 1]) * t;
        break;
      }
    }

    const geom: EdgeRuntimeGeom = { edge, cumArc, midX, midY };
    geoms[i] = geom;
    byPairKey.set(`${edge.lineCode}|${edge.fromStationId}|${edge.toStationId}`, {
      geom,
      reversed: false,
    });
    if (!edge.oneWay) {
      byPairKey.set(`${edge.lineCode}|${edge.toStationId}|${edge.fromStationId}`, {
        geom,
        reversed: true,
      });
    }
  }

  return { geoms, byPairKey };
}

/** Zero-copy parser for BTT1 binary timetable buffer */
export function decodeTimetableBinary(
  buffer: ArrayBuffer,
  calendar: CalendarType,
): TimetableDataset {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  if (magic !== 'BTT1') {
    throw new Error(`Invalid timetable binary magic: ${magic}`);
  }

  const metaLen = view.getUint32(4, true);
  const tripCount = view.getUint32(8, true);
  const totalStops = view.getUint32(12, true);

  const metaBytes = new Uint8Array(buffer, 16, metaLen);
  const patterns = JSON.parse(new TextDecoder().decode(metaBytes)) as CompiledPattern[];
  for (const p of patterns) {
    if (p.skipStationIds && p.skipStationIds.length > 0) {
      p.skipSet = new Set(p.skipStationIds);
    }
  }

  const metaPadded = Math.ceil(metaLen / 4) * 4;
  let off = 16 + metaPadded;
  const tripStartSec = new Uint32Array(buffer, off, tripCount);
  off += tripCount * 4;

  const tripPatternId = new Uint16Array(buffer, off, tripCount);
  off += Math.ceil((tripCount * 2) / 4) * 4;

  const tripStopOffset = new Uint32Array(buffer, off, tripCount);
  off += tripCount * 4;

  const stopRelSec = new Uint16Array(buffer, off, totalStops);

  const tripEndSec = new Uint32Array(tripCount);
  const patCount = patterns.length;
  const patCounts = new Uint32Array(patCount);

  for (let i = 0; i < tripCount; i++) {
    const pid = tripPatternId[i];
    const pat = patterns[pid];
    const stopOff = tripStopOffset[i];
    const stLen = pat.stationIds.length;
    tripEndSec[i] = tripStartSec[i] + stopRelSec[stopOff + stLen - 1];
    patCounts[pid]++;
  }

  // Build compact CSR pattern -> trips index in <0.5ms (avoids eager 230k-object allocation on startup!)
  const patTripOff = new Uint32Array(patCount + 1);
  for (let p = 0; p < patCount; p++) {
    patTripOff[p + 1] = patTripOff[p] + patCounts[p];
  }
  const patTrips = new Uint32Array(tripCount);
  const patCursor = patTripOff.slice(0, patCount);
  for (let i = 0; i < tripCount; i++) {
    const pid = tripPatternId[i];
    patTrips[patCursor[pid]++] = i;
  }

  // Pre-index stationId -> pattern stop slots (~6,000 entries across ~237 patterns, <0.2ms!)
  const stationPatStops = new Map<number, number[]>(); // packed (pid << 8) | stopIdx
  const patIsLoopDepot = new Uint8Array(patCount);
  for (let pid = 0; pid < patCount; pid++) {
    const pat = patterns[pid];
    const skipSet = pat.skipSet ?? null;
    const stLen = pat.stationIds.length;
    const isLoopDepotReturn =
      !pat.isLoop &&
      pat.isShortTurn &&
      (pat.lineCode === 'M2' || pat.lineCode === 'M10') &&
      pat.planName.includes('回库');
    patIsLoopDepot[pid] = isLoopDepotReturn ? 1 : 0;
    const lastDepIdx = isLoopDepotReturn ? stLen : stLen - 1;
    for (let s = 0; s < lastDepIdx; s++) {
      const stId = pat.stationIds[s];
      if (skipSet?.has(stId)) continue;
      let arr = stationPatStops.get(stId);
      if (!arr) {
        arr = [];
        stationPatStops.set(stId, arr);
      }
      arr.push((pid << 8) | s);
    }
  }

  // Lazy per-station departure index: materializes & caches ONLY queried stations on demand (<0.3ms/station)
  class LazyStationIndex extends Map<number, Map<string, Map<string, StationDeparture[]>>> {
    override has(stId: number): boolean {
      return super.has(stId) || stationPatStops.has(stId);
    }

    override get(stId: number): Map<string, Map<string, StationDeparture[]>> | undefined {
      const cached = super.get(stId);
      if (cached !== undefined) return cached;
      const slots = stationPatStops.get(stId);
      if (!slots) return undefined;

      const byLine = new Map<string, Map<string, StationDeparture[]>>();
      for (let k = 0; k < slots.length; k++) {
        const packed = slots[k];
        const pid = packed >>> 8;
        const s = packed & 0xff;
        const pat = patterns[pid];
        const stLen = pat.stationIds.length;
        const splitIdx = pat.throughSplitIdx !== undefined ? pat.throughSplitIdx : -1;
        const useThrough = splitIdx >= 0 && s >= splitIdx && Boolean(pat.throughLineCode);
        const idxLineCode = useThrough ? pat.throughLineCode! : pat.lineCode;
        const idxDir = useThrough && pat.throughDirection ? pat.throughDirection : pat.direction;

        let byDir = byLine.get(idxLineCode);
        if (!byDir) {
          byDir = new Map();
          byLine.set(idxLineCode, byDir);
        }
        let list = byDir.get(idxDir);
        if (!list) {
          list = [];
          byDir.set(idxDir, list);
        }

        const hitsLoopCutoff =
          pat.loopCutoffStopIdx !== undefined &&
          pat.loopNextTerminusId !== undefined &&
          s >= pat.loopCutoffStopIdx;
        const isShortTurn = hitsLoopCutoff ? true : pat.isShortTurn;
        const isLoop = hitsLoopCutoff ? false : pat.isLoop;
        const terminusStationId = hitsLoopCutoff ? pat.loopNextTerminusId! : pat.terminusStationId;
        const isTerminusOnly = (patIsLoopDepot[pid] === 1 || pat.lineCode === 'M34') && s === stLen - 1;

        const tStart = patTripOff[pid];
        const tEnd = patTripOff[pid + 1];
        for (let tp = tStart; tp < tEnd; tp++) {
          const i = patTrips[tp];
          list.push({
            tripIndex: i,
            patternId: pid,
            departSec: tripStartSec[i] + stopRelSec[tripStopOffset[i] + s],
            isShortTurn,
            isExpress: pat.isExpress,
            isLoop,
            isThrough: pat.isThrough,
            ...(isTerminusOnly ? { isTerminusOnly: true } : {}),
            terminusStationId,
            planName: pat.planName,
            trainNo: pat.trainNo,
            skipStationIds: pat.skipStationIds,
            stoppingTimes: pat.stoppingTimes,
          });
        }
      }

      for (const byDir of byLine.values()) {
        for (const list of byDir.values()) {
          list.sort((a, b) => a.departSec - b.departSec);
        }
      }
      super.set(stId, byLine);
      return byLine;
    }
  }

  const stationIndex: Map<number, Map<string, Map<string, StationDeparture[]>>> =
    new LazyStationIndex();

  return {
    calendar,
    patterns,
    tripCount,
    tripStartSec,
    tripPatternId,
    tripStopOffset,
    stopRelSec,
    tripEndSec,
    stationIndex,
  };
}

export async function loadTimetableDataset(
  calendar: CalendarType,
  versionKey = DATA_CACHE_VERSION,
): Promise<TimetableDataset> {
  const cacheKey = `tt_${calendar}_${versionKey}`;
  let buf = await readCachedBuffer(cacheKey);
  if (!buf) {
    buf = await fetchMaybeGzipped(`./data/timetable_${calendar}.bin.gz?v=${versionKey}`);
    // Fire-and-forget cache write
    void writeCachedBuffer(cacheKey, buf);
  }
  return decodeTimetableBinary(buf, calendar);
}
