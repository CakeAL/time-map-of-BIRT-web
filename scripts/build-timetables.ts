import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import JSON5 from 'json5';

interface NetworkStation {
  id: number;
  name: string;
  lines: string[];
}

interface NetworkEdge {
  id: number;
  lineCode: string;
  fromStationId: number;
  toStationId: number;
  distanceMeters: number;
  nominalDurationSec: number;
}

interface NetworkData {
  lines: Array<{ code: string; name: string; isLoop: boolean; style: string }>;
  stations: NetworkStation[];
  edges: NetworkEdge[];
}

interface BstRouteSpec {
  starts_with?: string;
  ends_with?: string;
  loop?: boolean;
  skip?: string[];
  skip_timetable?: boolean;
}

interface BstDirectionSpec {
  aliases?: string[];
  reversed?: boolean;
  [planName: string]: unknown;
}

interface BstScheduleSegment {
  first_train?: string;
  delta?: unknown[];
  trains?: string[];
}

interface BstFilter {
  plan: string;
  trains?: string[];
  first_train?: string;
  skip_trains?: number;
  count?: number;
  until?: string;
}

interface BstStationDateSchedule {
  schedule?: BstScheduleSegment[];
  filters?: BstFilter[];
  derive_from?: { station: string; name: string; offset: number };
}

interface BstLineFile {
  name: string;
  stations: Array<{ name: string; dist?: number }>;
  train_routes?: Record<string, BstDirectionSpec>;
  date_groups?: Record<string, { weekday?: number[] }>;
  timetable?: Record<string, Record<string, Record<string, BstStationDateSchedule | { station: string; name: string; offset: number }>>>;
}

const BST_FILE_TO_CODE: Record<string, string> = {
  'line1.json5': 'M1',
  'line2.json5': 'M2',
  'line3.json5': 'M3',
  'line4.json5': 'M4',
  'line5.json5': 'M5',
  'line6.json5': 'M6',
  'line7.json5': 'M7',
  'line8.json5': 'M8',
  'line9.json5': 'M9',
  'line10.json5': 'M10',
  'line11.json5': 'M11',
  'line12.json5': 'M12',
  'line13.json5': 'M13',
  'line14.json5': 'M14',
  'line15.json5': 'M15',
  'line16.json5': 'M16',
  'line17.json5': 'M17',
  'line18.json5': 'M18',
  'line19.json5': 'M19',
  'yizhuang-line.json5': 'M24',
  'fangshan-line.json5': 'M25',
  'yanfang-line.json5': 'M25Y',
  'line-s1.json5': 'M26',
  'changping-line.json5': 'M27',
  'xijiao-line.json5': 'M29',
  'yizhuang-t1-line.json5': 'T1',
  'capital-airport-express.json5': 'M34',
  'daxing-airport-express.json5': 'M35',
};

function parseHmToMin(hm: string, refMin = -1): number {
  const m = hm.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return -1;
  let mins = Number(m[1]) * 60 + Number(m[2]);
  // Handle post-midnight trains (e.g. 00:15 following 23:55 -> 24:15)
  if (refMin >= 18 * 60 && mins < 4 * 60) {
    mins += 24 * 60;
  } else if (mins < 4 * 60 && refMin === -1) {
    mins += 24 * 60;
  }
  return mins;
}

function flattenDeltas(deltas: unknown[]): number[] {
  const out: number[] = [];
  for (const item of deltas) {
    if (typeof item === 'number') {
      out.push(item);
    } else if (Array.isArray(item) && item.length === 2 && typeof item[0] === 'number' && Array.isArray(item[1])) {
      const repeat = item[0];
      const inner = flattenDeltas(item[1]);
      for (let r = 0; r < repeat; r++) {
        for (const v of inner) out.push(v);
      }
    }
  }
  return out;
}

interface RawDeparture {
  min: number;
  plan: string;
}

function expandStationSchedule(
  schedObj: BstStationDateSchedule,
  defaultPlan: string,
): RawDeparture[] {
  const times: number[] = [];
  let lastMin = -1;

  for (const seg of schedObj.schedule ?? []) {
    if (seg.trains && Array.isArray(seg.trains)) {
      for (const tStr of seg.trains) {
        const m = parseHmToMin(tStr, lastMin);
        if (m >= 0) {
          times.push(m);
          lastMin = m;
        }
      }
    } else if (seg.first_train) {
      const start = parseHmToMin(seg.first_train, lastMin);
      if (start >= 0) {
        times.push(start);
        let cur = start;
        for (const d of flattenDeltas(seg.delta ?? [])) {
          cur += d;
          times.push(cur);
        }
        lastMin = cur;
      }
    }
  }

  // Deduplicate while preserving chronological order
  times.sort((a, b) => a - b);
  const uniq: number[] = [];
  for (const t of times) {
    if (uniq.length === 0 || uniq[uniq.length - 1] !== t) uniq.push(t);
  }

  const plans = uniq.map(() => defaultPlan);

  // Apply short-turn / express filters
  for (const fl of schedObj.filters ?? []) {
    if (!fl.plan) continue;
    if (fl.trains && fl.trains.length > 0) {
      const targetSet = new Set(fl.trains.map((s) => parseHmToMin(s, 18 * 60)));
      const targetRaw = new Set(fl.trains.map((s) => parseHmToMin(s, 6 * 60)));
      for (let i = 0; i < uniq.length; i++) {
        if (targetSet.has(uniq[i]) || targetRaw.has(uniq[i])) {
          plans[i] = fl.plan;
        }
      }
    } else if (fl.first_train) {
      const ft = parseHmToMin(fl.first_train, 6 * 60);
      const ftLate = parseHmToMin(fl.first_train, 18 * 60);
      let startIdx = uniq.findIndex((t) => t === ft || t === ftLate);
      if (startIdx < 0) {
        startIdx = uniq.findIndex((t) => t >= ft);
      }
      if (startIdx >= 0) {
        const step = (fl.skip_trains ?? 0) + 1;
        const maxCount = fl.count ?? Infinity;
        const untilMin = fl.until ? parseHmToMin(fl.until, uniq[startIdx]) : Infinity;
        let tagged = 0;
        for (let i = startIdx; i < uniq.length && tagged < maxCount; i += step) {
          if (uniq[i] > untilMin) break;
          plans[i] = fl.plan;
          tagged++;
        }
      }
    }
  }

  return uniq.map((min, idx) => ({ min, plan: plans[idx] }));
}

function pickDateGroupKey(
  dirObj: Record<string, unknown>,
  calendar: 'weekday' | 'weekend',
): string | null {
  const keys = Object.keys(dirObj).filter((k) => k !== 'derive_from');
  const preferred =
    calendar === 'weekday'
      ? ['工作日', '平常日', '全日', '星期五']
      : ['双休日', '周六', '周日', '全日', '工作日'];
  for (const p of preferred) {
    if (keys.includes(p)) return p;
  }
  return keys[0] ?? null;
}

export interface CompiledPattern {
  id: number;
  lineCode: string;
  direction: string;
  planName: string;
  isShortTurn: boolean;
  isExpress: boolean;
  isLoop: boolean;
  stationIds: number[];
  terminusStationId: number;
}

interface CompiledTrip {
  patternId: number;
  startSec: number;
  relSecs: number[]; // length === pattern.stationIds.length, monotonic non-decreasing
}

function buildCalendarTimetable(
  net: NetworkData,
  calendar: 'weekday' | 'weekend',
): { patterns: CompiledPattern[]; trips: CompiledTrip[] } {
  const stationIdByName = new Map<string, number>();
  const suburbanIdByName = new Map<string, number>();
  for (const st of net.stations) {
    if (st.lines.every((l) => l.startsWith('SR_'))) {
      suburbanIdByName.set(st.name, st.id);
    } else {
      stationIdByName.set(st.name, st.id);
    }
  }

  // Edge duration lookup: (lineCode, fromId, toId) -> nominalDurationSec
  const edgeDurMap = new Map<string, number>();
  for (const e of net.edges) {
    edgeDurMap.set(`${e.lineCode}|${e.fromStationId}|${e.toStationId}`, e.nominalDurationSec);
    edgeDurMap.set(`${e.lineCode}|${e.toStationId}|${e.fromStationId}`, e.nominalDurationSec);
  }
  const segSec = (lineCode: string, a: number, b: number): number =>
    edgeDurMap.get(`${lineCode}|${a}|${b}`) ?? 150;

  const patterns: CompiledPattern[] = [];
  const trips: CompiledTrip[] = [];
  const bstDir = '.cache/bst';

  for (const [fileName, lineCode] of Object.entries(BST_FILE_TO_CODE)) {
    const fp = path.join(bstDir, fileName);
    if (!fs.existsSync(fp)) continue;
    const bst = JSON5.parse(fs.readFileSync(fp, 'utf8')) as BstLineFile;
    const allStNames = bst.stations.map((s) => s.name);
    const lineMeta = net.lines.find((l) => l.code === lineCode);
    const isLineLoop = Boolean(lineMeta?.isLoop);

    for (const [dirName, dirSpec] of Object.entries(bst.train_routes ?? {})) {
      const reversed = Boolean(dirSpec.reversed);
      const orderedNames = reversed ? [...allStNames].reverse() : [...allStNames];

      // Gather declared plans for this direction
      const planEntries: Array<[string, BstRouteSpec]> = [];
      for (const [k, v] of Object.entries(dirSpec)) {
        if (k === 'aliases' || k === 'reversed' || typeof v !== 'object' || v === null || Array.isArray(v)) {
          continue;
        }
        planEntries.push([k, v as BstRouteSpec]);
      }
      if (planEntries.length === 0) planEntries.push(['全程车', {}]);

      const defaultPlan =
        planEntries.find(([n, spec]) => !spec.starts_with && !spec.ends_with && !spec.skip)?.[0] ??
        planEntries[0][0];

      // Expand per-station departure tables for this direction + calendar
      const perStationDeps = new Map<string, RawDeparture[]>();
      const tt = bst.timetable ?? {};
      for (const stName of orderedNames) {
        const dirObj = tt[stName]?.[dirName];
        if (!dirObj) continue;
        if ('derive_from' in dirObj && dirObj.derive_from) continue; // handled in second pass
        const dgKey = pickDateGroupKey(dirObj as Record<string, unknown>, calendar);
        if (!dgKey) continue;
        const schedObj = dirObj[dgKey] as BstStationDateSchedule;
        if (schedObj && !('station' in schedObj)) {
          perStationDeps.set(stName, expandStationSchedule(schedObj, defaultPlan));
        }
      }

      // Resolve simple derive_from stations
      for (const stName of orderedNames) {
        if (perStationDeps.has(stName)) continue;
        const dirObj = tt[stName]?.[dirName];
        const df = dirObj?.derive_from as { station: string; name: string; offset: number } | undefined;
        if (df && perStationDeps.has(df.station)) {
          const base = perStationDeps.get(df.station)!;
          perStationDeps.set(
            stName,
            base.map((d) => ({ min: d.min + df.offset, plan: d.plan })),
          );
        }
      }

      // Build each pattern & reconstruct monotonic full-trip stop times
      for (const [planName, spec] of planEntries) {
        if (spec.skip_timetable) continue;

        let seqNames = [...orderedNames];
        if (spec.starts_with) {
          const si = seqNames.indexOf(spec.starts_with);
          if (si >= 0) seqNames = seqNames.slice(si);
        }
        if (spec.ends_with) {
          const ei = seqNames.indexOf(spec.ends_with);
          if (ei >= 0) seqNames = seqNames.slice(0, ei + 1);
        }
        const skipSet = new Set(spec.skip ?? []);
        const isExpress = skipSet.size > 0;
        if (isExpress) {
          seqNames = seqNames.filter((n) => !skipSet.has(n));
        }

        // Loop line complete lap ends back at origin
        const isLoop = Boolean(spec.loop ?? (isLineLoop && !spec.starts_with && !spec.ends_with));
        if (isLoop && seqNames.length > 2) {
          seqNames = [...seqNames, seqNames[0]];
        }

        const stationIds = seqNames
          .map((n) => stationIdByName.get(n))
          .filter((id): id is number => id !== undefined);
        if (stationIds.length < 2) continue;

        const isShortTurn =
          Boolean(spec.starts_with || spec.ends_with) &&
          stationIds.length < allStNames.length;

        const patternId = patterns.length;
        patterns.push({
          id: patternId,
          lineCode,
          direction: dirName,
          planName,
          isShortTurn,
          isExpress,
          isLoop,
          stationIds,
          terminusStationId: stationIds[stationIds.length - 1],
        });

        // Precompute nominal cumulative offsets from origin station
        const nomSegs: number[] = [];
        for (let i = 1; i < stationIds.length; i++) {
          nomSegs.push(segSec(lineCode, stationIds[i - 1], stationIds[i]));
        }

        // Collect departures belonging to this plan at each station
        const stationDepMins: number[][] = seqNames.map((n) => {
          const raw = perStationDeps.get(n) ?? [];
          return raw.filter((d) => d.plan === planName).map((d) => d.min);
        });

        // Pick anchor station with departures for this plan (usually origin index 0, else first station with data)
        let anchorIdx = stationDepMins.findIndex((arr) => arr.length > 0);
        if (anchorIdx < 0) continue;

        const anchorDeps = stationDepMins[anchorIdx];
        // Cursor per station for fast monotonic matching
        const cursors = new Int32Array(seqNames.length);

        for (const anchorMin of anchorDeps) {
          const stopSecs = new Array<number>(stationIds.length);
          stopSecs[anchorIdx] = anchorMin * 60;

          // Propagate backward if anchor > 0
          for (let i = anchorIdx - 1; i >= 0; i--) {
            stopSecs[i] = Math.max(0, stopSecs[i + 1] - nomSegs[i]);
          }

          // Propagate forward matching real station timetable timestamps when available
          for (let i = anchorIdx + 1; i < stationIds.length; i++) {
            const prevSec = stopSecs[i - 1];
            const nomSec = nomSegs[i - 1];
            const expectedSec = prevSec + nomSec;
            const list = stationDepMins[i];
            let matchedSec = -1;

            if (list.length > 0) {
              let c = cursors[i];
              // Advance cursor to first departure >= prevSec + 45s
              const minAllowed = prevSec + Math.max(45, Math.round(nomSec * 0.45));
              const maxAllowed = prevSec + Math.max(240, Math.round(nomSec * 2.2));
              while (c < list.length && list[c] * 60 < minAllowed) c++;
              if (c < list.length && list[c] * 60 <= maxAllowed) {
                matchedSec = list[c] * 60;
                c++;
              }
              cursors[i] = c;
            }
            stopSecs[i] = matchedSec >= 0 ? matchedSec : expectedSec;
          }

          // Enforce strict monotonicity & store relative offsets (uint16 safe, max ~18 hours)
          const startSec = stopSecs[0];
          const relSecs = new Array<number>(stationIds.length);
          relSecs[0] = 0;
          for (let i = 1; i < stationIds.length; i++) {
            const rawRel = Math.max(relSecs[i - 1] + 45, stopSecs[i] - startSec);
            relSecs[i] = Math.min(65530, Math.round(rawRel));
          }
          trips.push({ patternId, startSec, relSecs });
        }
      }
    }
  }

  // Add realistic scheduled trips for the 4 Beijing Suburban Railway lines (SR_S1, SR_S2, SR_S5, SR_S6)
  const suburbanSchedules: Array<{
    lineCode: string;
    dirForward: string;
    dirReverse: string;
    forwardDepartures: string[];
    reverseDepartures: string[];
  }> = [
    {
      lineCode: 'SR_S1',
      dirForward: '东行 (乔庄东)',
      dirReverse: '西行 (良乡)',
      forwardDepartures: ['06:28', '07:20', '08:15', '11:30', '14:20', '17:40', '18:35', '19:45'],
      reverseDepartures: ['06:45', '07:35', '08:30', '12:10', '15:15', '17:50', '18:55', '20:15'],
    },
    {
      lineCode: 'SR_S2',
      dirForward: '开往 延庆',
      dirReverse: '开往 黄土店',
      forwardDepartures:
        calendar === 'weekend'
          ? ['06:53', '08:12', '09:30', '12:08', '14:40', '17:25', '19:35']
          : ['06:53', '08:30', '12:08', '15:35', '18:10'],
      reverseDepartures:
        calendar === 'weekend'
          ? ['06:35', '09:10', '11:45', '14:05', '16:40', '18:15', '20:05']
          : ['06:35', '10:50', '14:10', '17:55', '19:50'],
    },
    {
      lineCode: 'SR_S5',
      dirForward: '开往 古北口',
      dirReverse: '开往 北京北',
      forwardDepartures: ['06:40', '07:55', '11:20', '15:10', '17:35', '19:15'],
      reverseDepartures: ['06:15', '07:40', '10:30', '14:45', '17:20', '18:55'],
    },
    {
      lineCode: 'SR_S6',
      dirForward: '开往 怀柔北',
      dirReverse: '开往 通州西',
      forwardDepartures: ['06:50', '08:40', '13:30', '17:15', '19:10'],
      reverseDepartures: ['06:30', '08:25', '13:10', '16:55', '18:45'],
    },
  ];

  for (const sr of suburbanSchedules) {
    const lineEdges = net.edges.filter((e) => e.lineCode === sr.lineCode);
    if (lineEdges.length === 0) continue;
    const seqIds = [lineEdges[0].fromStationId, ...lineEdges.map((e) => e.toStationId)];
    const addSrDir = (dir: string, ids: number[], deps: string[]) => {
      const pid = patterns.length;
      patterns.push({
        id: pid,
        lineCode: sr.lineCode,
        direction: dir,
        planName: '市郊全程',
        isShortTurn: false,
        isExpress: false,
        isLoop: false,
        stationIds: ids,
        terminusStationId: ids[ids.length - 1],
      });
      const relSecs = [0];
      for (let i = 1; i < ids.length; i++) {
        relSecs.push(relSecs[i - 1] + segSec(sr.lineCode, ids[i - 1], ids[i]));
      }
      for (const hm of deps) {
        const m = parseHmToMin(hm, 6 * 60);
        if (m >= 0) trips.push({ patternId: pid, startSec: m * 60, relSecs });
      }
    };
    addSrDir(sr.dirForward, seqIds, sr.forwardDepartures);
    addSrDir(sr.dirReverse, [...seqIds].reverse(), sr.reverseDepartures);
  }

  // Sort all trips by startSec for O(log N) binary-search activation in the live simulator
  trips.sort((a, b) => a.startSec - b.startSec);
  return { patterns, trips };
}

/**
 * Compact zero-copy binary timetable format (Magic: 'BTT1'):
 *   [0..4]   ASCII "BTT1"
 *   [4..8]   uint32 metaJsonByteLength
 *   [8..12]  uint32 tripCount
 *   [12..16] uint32 totalStopCount
 *   [16..]   UTF-8 JSON patterns metadata (padded to 4-byte boundary)
 *   then:    Uint32Array(tripCount)  tripStartSec
 *   then:    Uint16Array(tripCount)  tripPatternId (padded to 4-byte boundary)
 *   then:    Uint32Array(tripCount)  tripStopOffset
 *   then:    Uint16Array(totalStopCount) stopRelSec
 */
function encodeTimetableBinary(patterns: CompiledPattern[], trips: CompiledTrip[]): Buffer {
  const metaJson = Buffer.from(JSON.stringify(patterns), 'utf8');
  const metaPaddedLen = Math.ceil(metaJson.length / 4) * 4;
  const tripCount = trips.length;
  let totalStops = 0;
  for (const t of trips) totalStops += t.relSecs.length;

  const patIdBytes = Math.ceil((tripCount * 2) / 4) * 4;
  const stopBytes = Math.ceil((totalStops * 2) / 4) * 4;
  const totalBytes = 16 + metaPaddedLen + tripCount * 4 + patIdBytes + tripCount * 4 + stopBytes;

  const buf = Buffer.alloc(totalBytes);
  buf.write('BTT1', 0, 4, 'ascii');
  buf.writeUInt32LE(metaJson.length, 4);
  buf.writeUInt32LE(tripCount, 8);
  buf.writeUInt32LE(totalStops, 12);
  metaJson.copy(buf, 16);

  let off = 16 + metaPaddedLen;
  const startSecOff = off;
  off += tripCount * 4;
  const patIdOff = off;
  off += patIdBytes;
  const stopIdxOff = off;
  off += tripCount * 4;
  const relSecOff = off;

  let stopCursor = 0;
  for (let i = 0; i < tripCount; i++) {
    const tr = trips[i];
    buf.writeUInt32LE(tr.startSec, startSecOff + i * 4);
    buf.writeUInt16LE(tr.patternId, patIdOff + i * 2);
    buf.writeUInt32LE(stopCursor, stopIdxOff + i * 4);
    for (let j = 0; j < tr.relSecs.length; j++) {
      buf.writeUInt16LE(tr.relSecs[j], relSecOff + (stopCursor + j) * 2);
    }
    stopCursor += tr.relSecs.length;
  }
  return buf;
}

function main() {
  const net = JSON.parse(fs.readFileSync('public/data/network.json', 'utf8')) as NetworkData;
  for (const cal of ['weekday', 'weekend'] as const) {
    const { patterns, trips } = buildCalendarTimetable(net, cal);
    const shortTurnPatterns = patterns.filter((p) => p.isShortTurn).length;
    const shortTurnTrips = trips.filter((t) => patterns[t.patternId].isShortTurn).length;
    const expressTrips = trips.filter((t) => patterns[t.patternId].isExpress).length;
    const bin = encodeTimetableBinary(patterns, trips);
    const outPath = `public/data/timetable_${cal}.bin`;
    fs.writeFileSync(outPath, bin);
    const gz = zlib.gzipSync(bin).length;
    console.log(
      `[${cal.toUpperCase()}] patterns=${patterns.length} (shortTurn=${shortTurnPatterns}), trips=${trips.length} (shortTurn=${shortTurnTrips}, express=${expressTrips}) -> ${outPath} (${(bin.length / 1024).toFixed(1)} KB raw, ${(gz / 1024).toFixed(1)} KB gzip)`,
    );
  }
}

main();
