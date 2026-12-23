import type {
  CalendarType,
  CompiledPattern,
  EdgeRuntimeGeom,
  NetworkData,
  StationDeparture,
  TimetableDataset,
} from './types';

const DATA_CACHE_VERSION = 'v2.4.2612.8';
const IDB_NAME = `birt-time-map-cache-${DATA_CACHE_VERSION}`;
const IDB_STORE = 'blobs';

// Automatically purge legacy IndexedDB caches so stale timetable IDs or missing layovers never shadow new data
if (typeof indexedDB !== 'undefined') {
  for (const oldName of [
    'birt-time-map-cache-v1',
    'birt-time-map-cache-v2.4.2612.5',
    'birt-time-map-cache-v2.4.2612.6',
    'birt-time-map-cache-v2.4.2612.7',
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

export async function loadNetworkData(): Promise<NetworkData> {
  const res = await fetch(`./data/network.json?v=${DATA_CACHE_VERSION}`);
  if (!res.ok) throw new Error(`Failed to load network.json: ${res.status}`);
  return (await res.json()) as NetworkData;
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
    byPairKey.set(`${edge.lineCode}|${edge.toStationId}|${edge.fromStationId}`, {
      geom,
      reversed: true,
    });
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
  const stationIndex = new Map<number, Map<string, Map<string, StationDeparture[]>>>();

  for (let i = 0; i < tripCount; i++) {
    const pid = tripPatternId[i];
    const pat = patterns[pid];
    const stopOff = tripStopOffset[i];
    const stLen = pat.stationIds.length;
    const start = tripStartSec[i];
    tripEndSec[i] = start + stopRelSec[stopOff + stLen - 1];

    // Index departures for every non-terminus, non-skipped stop (matches official Beijing Subway station timetables!)
    const skipSet = pat.skipSet ?? null;
    const isLoopDepotReturn =
      !pat.isLoop &&
      pat.isShortTurn &&
      (pat.lineCode === 'M2' || pat.lineCode === 'M10') &&
      pat.planName.includes('回库');
    const lastDepIdx = isLoopDepotReturn ? stLen : stLen - 1;
    const splitIdx = pat.isThrough && pat.throughSplitIdx !== undefined ? pat.throughSplitIdx : -1;
    for (let s = 0; s < lastDepIdx; s++) {
      const stId = pat.stationIds[s];
      if (skipSet?.has(stId)) continue;
      // On stitched through-running trains (e.g. 房-9跨线车), index first half under lineCode and
      // second half (from junction station onward) under throughLineCode!
      const useThrough = splitIdx >= 0 && s >= splitIdx && Boolean(pat.throughLineCode);
      const idxLineCode = useThrough ? pat.throughLineCode! : pat.lineCode;
      const idxDir = useThrough && pat.throughDirection ? pat.throughDirection : pat.direction;

      let byLine = stationIndex.get(stId);
      if (!byLine) {
        byLine = new Map();
        stationIndex.set(stId, byLine);
      }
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
      const isTerminusOnly = isLoopDepotReturn && s === stLen - 1;
      list.push({
        tripIndex: i,
        patternId: pid,
        departSec: start + stopRelSec[stopOff + s],
        isShortTurn: hitsLoopCutoff ? true : pat.isShortTurn,
        isExpress: pat.isExpress,
        isLoop: hitsLoopCutoff ? false : pat.isLoop,
        isThrough: pat.isThrough,
        ...(isTerminusOnly ? { isTerminusOnly: true } : {}),
        terminusStationId: hitsLoopCutoff ? pat.loopNextTerminusId! : pat.terminusStationId,
        planName: pat.planName,
        trainNo: pat.trainNo,
        skipStationIds: pat.skipStationIds,
        stoppingTimes: pat.stoppingTimes,
      });
    }
  }

  for (const byLine of stationIndex.values()) {
    for (const byDir of byLine.values()) {
      for (const list of byDir.values()) {
        list.sort((a, b) => a.departSec - b.departSec);
      }
    }
  }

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
    const res = await fetch(`./data/timetable_${calendar}.bin?v=${versionKey}`);
    if (!res.ok) throw new Error(`Failed to load timetable_${calendar}.bin: ${res.status}`);
    buf = await res.arrayBuffer();
    // Fire-and-forget cache write
    void writeCachedBuffer(cacheKey, buf);
  }
  return decodeTimetableBinary(buf, calendar);
}
