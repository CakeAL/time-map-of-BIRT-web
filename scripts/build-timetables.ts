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
  stations?: string[];
  loop?: boolean;
  skip?: string[];
  skip_timetable?: boolean;
  stopping_times?: Record<string, number>;
  real_end?: string;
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

interface BstDeriveRef {
  station?: string;
  name: string;
  offset?: number;
  exclude?: string[];
}

interface BstDateSchedule {
  schedule?: BstScheduleSegment[];
  filters?: BstFilter[];
  derive_from?: BstDeriveRef;
}

interface BstLineFile {
  name: string;
  loop?: boolean;
  loop_last_segment?: number;
  stations: Array<{ name: string; dist?: number }>;
  train_routes?: Record<string, BstDirectionSpec>;
  timetable?: Record<string, Record<string, unknown>>;
}

interface LineConfigEntry {
  code: string;
  bstFile?: string;
}

function loadBstFileMap(): Record<string, string> {
  const cfgPath = 'data/lines.config.json';
  if (fs.existsSync(cfgPath)) {
    const entries = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as LineConfigEntry[];
    const map: Record<string, string> = {};
    for (const e of entries) {
      if (e.bstFile) map[e.bstFile] = e.code;
    }
    return map;
  }
  return {};
}

interface ParsedRoute {
  name: string;
  direction: string;
  stations: string[];
  startsWith?: string;
  endsWith?: string;
  realEnd?: string;
  skipStations: Set<string>;
  skipTimetable: boolean;
  stoppingTimes: Record<string, number>;
  loop: boolean;
}

interface StationTrainSlot {
  min: number; // minutes since 00:00 (post-midnight >= 1440)
  routes: ParsedRoute[];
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
  skipStationIds?: number[];
  stoppingTimes?: Record<number, number>;
  loopCutoffStopIdx?: number;
  loopNextTerminusId?: number;
}

interface CompiledTrip {
  patternId: number;
  startSec: number;
  relSecs: number[];
}

function parseHmToMin(hm: string, forceNextDay = false): { min: number; nextDay: boolean } {
  const m = hm.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return { min: -1, nextDay: false };
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  let nextDay = forceNextDay || hh < 4;
  let min = hh * 60 + mm;
  if (nextDay && min < 24 * 60) min += 24 * 60;
  return { min, nextDay };
}

function flattenDeltas(deltas: unknown[]): number[] {
  const out: number[] = [];
  for (const item of deltas) {
    if (typeof item === 'number') {
      out.push(item);
    } else if (Array.isArray(item) && item.length === 2 && typeof item[0] === 'number' && Array.isArray(item[1])) {
      const inner = flattenDeltas(item[1]);
      for (let r = 0; r < item[0]; r++) {
        for (const v of inner) out.push(v);
      }
    }
  }
  return out;
}

function parseTrainRoute(
  direction: string,
  baseStations: string[],
  name: string,
  spec: BstRouteSpec,
  lineLoop: boolean,
): ParsedRoute {
  let stations = spec.stations ? [...spec.stations] : [...baseStations];
  if (!spec.stations) {
    if (spec.starts_with) {
      const si = stations.indexOf(spec.starts_with);
      if (si >= 0) stations = stations.slice(si);
    }
    if (spec.ends_with) {
      const ei = stations.indexOf(spec.ends_with);
      if (ei >= 0) stations = stations.slice(0, ei + 1);
    }
  }
  let loop = spec.loop ?? lineLoop;
  if (stations[stations.length - 1] !== baseStations[baseStations.length - 1]) {
    loop = false;
  }
  return {
    name,
    direction,
    stations,
    startsWith: spec.starts_with,
    endsWith: spec.ends_with,
    realEnd: spec.real_end,
    skipStations: new Set(spec.skip ?? []),
    skipTimetable: Boolean(spec.skip_timetable),
    stoppingTimes: { ...(spec.stopping_times ?? {}) },
    loop,
  };
}

function combineRoutesStations(routes: ParsedRoute[]): {
  stations: string[];
  endRoute: ParsedRoute;
  skipStations: Set<string>;
  withoutTimetable: Set<string>;
  stoppingTimes: Record<string, number>;
  loop: boolean;
} {
  let stations = [...routes[0].stations];
  let endRoute = routes[0];
  for (let r = 1; r < routes.length; r++) {
    const rSet = new Set(routes[r].stations);
    const next: string[] = [];
    for (let i = 0; i < stations.length; i++) {
      if (rSet.has(stations[i])) {
        if (i === stations.length - 1) endRoute = routes[r];
        next.push(stations[i]);
      }
    }
    stations = next;
  }
  const stSet = new Set(stations);
  const skipStations = new Set<string>();
  const skipWithTT = new Set<string>();
  const stoppingTimes: Record<string, number> = {};
  let loop = true;
  for (const r of routes) {
    if (!r.loop) loop = false;
    for (const ss of r.skipStations) {
      if (stSet.has(ss)) {
        skipStations.add(ss);
        if (r.skipTimetable) skipWithTT.add(ss);
      }
    }
    for (const [st, mins] of Object.entries(r.stoppingTimes)) {
      if (stSet.has(st) && !skipStations.has(st)) {
        stoppingTimes[st] = mins;
      }
    }
  }
  const withoutTimetable = new Set<string>();
  for (const ss of skipStations) {
    if (!skipWithTT.has(ss)) withoutTimetable.add(ss);
  }
  return { stations, endRoute, skipStations, withoutTimetable, stoppingTimes, loop };
}

function addRouteToSlot(slot: StationTrainSlot, plan: ParsedRoute, baseRoute: ParsedRoute): void {
  if (slot.routes.length === 1 && slot.routes[0] === baseRoute) {
    slot.routes = [plan];
  } else if (!slot.routes.includes(plan)) {
    slot.routes.push(plan);
  }
}

function parseLocalSchedule(
  schedObj: BstDateSchedule,
  baseRoute: ParsedRoute,
  routeDict: Map<string, ParsedRoute>,
): Map<number, StationTrainSlot> {
  const slots = new Map<number, StationTrainSlot>();
  let lastMin = -1;

  for (const seg of schedObj.schedule ?? []) {
    if (seg.trains && Array.isArray(seg.trains)) {
      let prevRaw = -1;
      let nd = false;
      for (const tStr of seg.trains) {
        const parsed = parseHmToMin(tStr, nd);
        if (parsed.min < 0) continue;
        if (prevRaw >= 0 && parsed.min < prevRaw) {
          nd = true;
          parsed.min += 24 * 60;
        }
        prevRaw = parsed.min;
        lastMin = parsed.min;
        slots.set(parsed.min, { min: parsed.min, routes: [baseRoute] });
      }
    } else if (seg.first_train) {
      const p0 = parseHmToMin(seg.first_train, false);
      if (p0.min < 0) continue;
      let cur = p0.min;
      if (lastMin >= 0 && cur < lastMin - 60 && cur < 24 * 60) cur += 24 * 60;
      slots.set(cur, { min: cur, routes: [baseRoute] });
      for (const d of flattenDeltas(seg.delta ?? [])) {
        cur += d;
        slots.set(cur, { min: cur, routes: [baseRoute] });
      }
      lastMin = cur;
    }
  }

  const sortedMins = [...slots.keys()].sort((a, b) => a - b);

  // Apply filters (supports combined multi-route filters identically to BST!)
  for (const fl of schedObj.filters ?? []) {
    const plan = routeDict.get(fl.plan);
    if (!plan) continue;
    if (fl.trains && fl.trains.length > 0) {
      for (const tStr of fl.trains) {
        const p1 = parseHmToMin(tStr, false).min;
        const p2 = p1 < 24 * 60 ? p1 + 24 * 60 : p1;
        const hit = slots.get(p1) ?? slots.get(p2);
        if (hit) addRouteToSlot(hit, plan, baseRoute);
      }
    } else {
      if (sortedMins.length === 0) continue;
      let firstIdx = 0;
      if (fl.first_train) {
        const p1 = parseHmToMin(fl.first_train, false).min;
        const p2 = p1 < 24 * 60 ? p1 + 24 * 60 : p1;
        firstIdx = sortedMins.findIndex((m) => m === p1 || m === p2);
        if (firstIdx < 0) firstIdx = sortedMins.findIndex((m) => m >= p1);
        if (firstIdx < 0) continue;
      }
      let lastIdx = sortedMins.length - 1;
      if (fl.until) {
        const u1 = parseHmToMin(fl.until, false).min;
        const u2 = u1 < sortedMins[firstIdx] ? u1 + 24 * 60 : u1;
        let idx = sortedMins.findIndex((m) => m === u2 || m === u1);
        if (idx < 0) {
          idx = sortedMins.length - 1;
          while (idx >= firstIdx && sortedMins[idx] > u2) idx--;
        }
        lastIdx = idx;
      }
      const step = (fl.skip_trains ?? 0) + 1;
      if (fl.count !== undefined) {
        for (let c = 0; c < fl.count; c++) {
          const i = firstIdx + c * step;
          if (i >= sortedMins.length) break;
          addRouteToSlot(slots.get(sortedMins[i])!, plan, baseRoute);
        }
      } else {
        for (let i = firstIdx; i <= lastIdx; i += step) {
          addRouteToSlot(slots.get(sortedMins[i])!, plan, baseRoute);
        }
      }
    }
  }

  return slots;
}

/**
 * Full 3-level BST `derive_from` resolver (station -> direction -> date_group),
 * faithfully respecting `offset`, `exclude`, and local overrides/merges.
 */
function resolveLineTimetables(
  bst: BstLineFile,
  direction: string,
  calendar: 'weekday' | 'weekend',
  baseRoute: ParsedRoute,
  routeDict: Map<string, ParsedRoute>,
): Map<string, StationTrainSlot[]> {
  const specs = (bst.timetable ?? {}) as Record<string, Record<string, unknown>>;
  const cache = new Map<string, Map<number, StationTrainSlot>>();
  const visiting = new Set<string>();

  const refOf = (obj: unknown): BstDeriveRef | null => {
    if (!obj || typeof obj !== 'object') return null;
    const d = (obj as Record<string, unknown>).derive_from;
    if (!d || typeof d !== 'object') return null;
    return d as BstDeriveRef;
  };

  const stationDirs = (st: string): string[] => {
    const stObj = specs[st];
    if (!stObj) return [];
    const sRef = refOf(stObj);
    const inherited = sRef ? stationDirs(sRef.name) : [];
    const own = Object.keys(stObj).filter((k) => k !== 'derive_from');
    return [...new Set([...inherited, ...own])];
  };

  const dirSource = (st: string, dir: string): { st: string; dir: string; offset: number; exclude: Set<string> } | null => {
    const stObj = specs[st];
    if (!stObj) return null;
    const sRef = refOf(stObj);
    if (sRef && stationDirs(sRef.name).includes(dir)) {
      return { st: sRef.name, dir, offset: sRef.offset ?? 0, exclude: new Set(sRef.exclude ?? []) };
    }
    const dObj = stObj[dir];
    const dRef = refOf(dObj);
    if (dRef) {
      return {
        st: dRef.station ?? st,
        dir: dRef.name,
        offset: dRef.offset ?? 0,
        exclude: new Set(dRef.exclude ?? []),
      };
    }
    return null;
  };

  const dirGroups = (st: string, dir: string): string[] => {
    const src = dirSource(st, dir);
    const inherited = src ? dirGroups(src.st, src.dir) : [];
    const dObj = specs[st]?.[dir] as Record<string, unknown> | undefined;
    const own = dObj ? Object.keys(dObj).filter((k) => k !== 'derive_from') : [];
    return [...new Set([...inherited, ...own])];
  };

  const pickGroup = (groups: string[]): string | null => {
    const pref =
      calendar === 'weekday'
        ? ['工作日', '平常日', '全日', '星期五']
        : ['双休日', '周六', '周日', '全日', '工作日'];
    for (const p of pref) {
      if (groups.includes(p)) return p;
    }
    return groups[0] ?? null;
  };

  const resolveGroup = (st: string, dir: string, group: string): Map<number, StationTrainSlot> => {
    const key = `${st}|${dir}|${group}`;
    if (cache.has(key)) return cache.get(key)!;
    if (visiting.has(key)) return new Map();
    visiting.add(key);

    const out = new Map<number, StationTrainSlot>();
    const dObj = specs[st]?.[dir] as Record<string, unknown> | undefined;
    const gObj = dObj?.[group] as BstDateSchedule | undefined;

    const src = dirSource(st, dir);
    const ownRef = refOf(gObj);

    let inheritedFrom: { st: string; dir: string; group: string; offset: number; exclude: Set<string> } | null = null;
    if (src && dirGroups(src.st, src.dir).includes(group)) {
      inheritedFrom = { st: src.st, dir: src.dir, group, offset: src.offset, exclude: src.exclude };
    } else if (ownRef) {
      inheritedFrom = {
        st: ownRef.station ?? st,
        dir,
        group: ownRef.name,
        offset: ownRef.offset ?? 0,
        exclude: new Set(ownRef.exclude ?? []),
      };
    }

    if (inheritedFrom) {
      const parentSlots = resolveGroup(inheritedFrom.st, inheritedFrom.dir, inheritedFrom.group);
      for (const slot of parentSlots.values()) {
        if (slot.routes.some((r) => inheritedFrom!.exclude.has(r.name))) continue;
        const shifted = slot.min + inheritedFrom.offset;
        out.set(shifted, { min: shifted, routes: [...slot.routes] });
      }
    }

    if (gObj && (gObj.schedule || gObj.filters)) {
      const local = parseLocalSchedule(gObj, baseRoute, routeDict);
      for (const [m, slot] of local.entries()) {
        out.set(m, slot);
      }
    }

    visiting.delete(key);
    cache.set(key, out);
    return out;
  };

  const result = new Map<string, StationTrainSlot[]>();
  for (const stName of Object.keys(specs)) {
    const dirs = stationDirs(stName);
    if (!dirs.includes(direction)) continue;
    const groups = dirGroups(stName, direction);
    const chosen = pickGroup(groups);
    if (!chosen) continue;
    const map = resolveGroup(stName, direction, chosen);
    if (map.size > 0) {
      result.set(
        stName,
        [...map.values()].sort((a, b) => a.min - b.min),
      );
    }
  }
  return result;
}

interface ReconstructedTrain {
  lineCode: string;
  direction: string;
  routes: ParsedRoute[];
  stations: string[];
  endRoute: ParsedRoute;
  skipStations: Set<string>;
  withoutTimetable: Set<string>;
  stoppingTimes: Record<string, number>;
  loop: boolean;
  departureMin: Map<string, number>;
  arrivalMin: Map<string, number>;
  loopNext: ReconstructedTrain | null;
  loopPrev: ReconstructedTrain | null;
}

function buildCalendarTimetable(
  net: NetworkData,
  calendar: 'weekday' | 'weekend',
): { patterns: CompiledPattern[]; trips: CompiledTrip[] } {
  const BST_FILE_TO_CODE = loadBstFileMap();

  // Map station names per line first (handles split names like 木樨地(1号线) / 大钟寺(12号线))
  const stationIdByLineAndName = new Map<string, number>();
  const stationIdByName = new Map<string, number>();
  for (const st of net.stations) {
    if (st.lines.every((l) => l.startsWith('SR_'))) continue;
    stationIdByName.set(st.name, st.id);
    const bare = st.name.replace(/\([^)]+\)$/, '');
    for (const lc of st.lines) {
      stationIdByLineAndName.set(`${lc}|${st.name}`, st.id);
      if (!stationIdByLineAndName.has(`${lc}|${bare}`)) {
        stationIdByLineAndName.set(`${lc}|${bare}`, st.id);
      }
    }
  }
  const resolveStId = (lineCode: string, name: string): number | undefined =>
    stationIdByLineAndName.get(`${lineCode}|${name}`) ?? stationIdByName.get(name);

  const edgeDurMap = new Map<string, number>();
  for (const e of net.edges) {
    edgeDurMap.set(`${e.lineCode}|${e.fromStationId}|${e.toStationId}`, e.nominalDurationSec);
    edgeDurMap.set(`${e.lineCode}|${e.toStationId}|${e.fromStationId}`, e.nominalDurationSec);
  }
  const segSec = (lineCode: string, a: number, b: number): number =>
    edgeDurMap.get(`${lineCode}|${a}|${b}`) ?? 150;

  const patterns: CompiledPattern[] = [];
  const patternKeyToId = new Map<string, number>();
  const trips: CompiledTrip[] = [];
  const bstDir = '.cache/bst';

  const getOrCreatePattern = (pat: Omit<CompiledPattern, 'id'>): number => {
    const key = JSON.stringify([
      pat.lineCode,
      pat.direction,
      pat.planName,
      pat.isShortTurn,
      pat.isExpress,
      pat.isLoop,
      pat.stationIds,
      pat.terminusStationId,
      pat.skipStationIds ?? [],
      pat.stoppingTimes ?? {},
      pat.loopCutoffStopIdx ?? -1,
      pat.loopNextTerminusId ?? -1,
    ]);
    const existing = patternKeyToId.get(key);
    if (existing !== undefined) return existing;
    const id = patterns.length;
    patterns.push({ id, ...pat });
    patternKeyToId.set(key, id);
    return id;
  };

  for (const [fileName, lineCode] of Object.entries(BST_FILE_TO_CODE)) {
    const fp = path.join(bstDir, fileName);
    if (!fs.existsSync(fp)) continue;
    const bst = JSON5.parse(fs.readFileSync(fp, 'utf8')) as BstLineFile;
    const allStNames = bst.stations.map((s) => s.name);
    const lineMeta = net.lines.find((l) => l.code === lineCode);
    const isLineLoop = Boolean(bst.loop ?? lineMeta?.isLoop);
    const loopLastSegMin = bst.loop_last_segment ?? 2;

    for (const [dirName, dirSpec] of Object.entries(bst.train_routes ?? {})) {
      const reversed = Boolean(dirSpec.reversed);
      const orderedNames = reversed ? [...allStNames].reverse() : [...allStNames];

      // Parse all declared routes for this direction
      const routeDict = new Map<string, ParsedRoute>();
      let baseRoute: ParsedRoute | null = null;
      for (const [k, v] of Object.entries(dirSpec)) {
        if (k === 'aliases' || k === 'reversed' || k === 'icon' || typeof v !== 'object' || v === null || Array.isArray(v)) {
          continue;
        }
        const pr = parseTrainRoute(dirName, orderedNames, k, v as BstRouteSpec, isLineLoop);
        routeDict.set(k, pr);
        if (!baseRoute && !pr.startsWith && !pr.endsWith && pr.skipStations.size === 0 && Object.keys(pr.stoppingTimes).length === 0) {
          baseRoute = pr;
        }
      }
      if (!baseRoute) {
        baseRoute = [...routeDict.values()][0] ?? parseTrainRoute(dirName, orderedNames, '全程车', {}, isLineLoop);
        routeDict.set(baseRoute.name, baseRoute);
      }

      // Resolve exact official station timetables for every station in this direction
      const stationTimetables = resolveLineTimetables(bst, dirName, calendar, baseRoute, routeDict);

      // Group slots by exact sorted route combination key per station (identical to BST filter_route + parse_trains_stations)
      const comboRoutes = new Map<string, ParsedRoute[]>();
      const perStationByCombo = new Map<string, Map<string, number[]>>();

      for (const [stName, slots] of stationTimetables.entries()) {
        const byCombo = new Map<string, number[]>();
        for (const slot of slots) {
          const sortedRoutes = [...slot.routes].sort((a, b) => a.name.localeCompare(b.name));
          const comboKey = sortedRoutes.map((r) => r.name).join('+');
          if (!comboRoutes.has(comboKey)) comboRoutes.set(comboKey, sortedRoutes);
          let arr = byCombo.get(comboKey);
          if (!arr) {
            arr = [];
            byCombo.set(comboKey, arr);
          }
          arr.push(slot.min);
        }
        perStationByCombo.set(stName, byCombo);
      }

      // Reconstruct exact Train objects per route combination (1:1 exact alignment, ZERO phantom back-extrapolation!)
      const dirTrains: ReconstructedTrain[] = [];

      for (const [comboKey, routes] of comboRoutes.entries()) {
        const combined = combineRoutesStations(routes);
        const stSeq = combined.stations;
        if (stSeq.length < 2) continue;

        // Gather exact sorted departure lists for each station along stSeq
        const depLists: Array<number[] | null> = stSeq.map((stName) => {
          if (combined.skipStations.has(stName)) return null;
          return perStationByCombo.get(stName)?.get(comboKey) ?? null;
        });

        // Find first station that actually has departures for this combo
        const firstNonEmpty = depLists.findIndex((arr) => arr !== null && arr.length > 0);
        if (firstNonEmpty < 0) continue;

        // If stations before firstNonEmpty HAVE timetables in this direction yet have 0 trains for this combo,
        // NEVER invent phantom departures before firstNonEmpty!
        const effectiveStartIdx = firstNonEmpty;
        const effectiveSeq = stSeq.slice(effectiveStartIdx);
        const effectiveDepLists = depLists.slice(effectiveStartIdx);
        if (effectiveSeq.length < 2) continue;

        const baseDeps = effectiveDepLists[0]!;
        const trainCount = baseDeps.length;
        const batch: ReconstructedTrain[] = [];

        for (let i = 0; i < trainCount; i++) {
          const depMap = new Map<string, number>();
          const arrMap = new Map<string, number>();
          const m0 = baseDeps[i];
          depMap.set(effectiveSeq[0], m0);
          arrMap.set(effectiveSeq[0], m0 - (combined.stoppingTimes[effectiveSeq[0]] ?? 0));
          batch.push({
            lineCode,
            direction: dirName,
            routes,
            stations: effectiveSeq,
            endRoute: combined.endRoute,
            skipStations: combined.skipStations,
            withoutTimetable: combined.withoutTimetable,
            stoppingTimes: combined.stoppingTimes,
            loop: combined.loop,
            departureMin: depMap,
            arrivalMin: arrMap,
            loopNext: null,
            loopPrev: null,
          });
        }

        // Fill remaining stations 1:1 when lengths match (exact BST invariant!), or monotonic cursor fallback
        for (let s = 1; s < effectiveSeq.length; s++) {
          const stName = effectiveSeq[s];
          const list = effectiveDepLists[s];
          if (!list || list.length === 0) continue;

          if (list.length === trainCount) {
            for (let i = 0; i < trainCount; i++) {
              const m = list[i];
              batch[i].departureMin.set(stName, m);
              batch[i].arrivalMin.set(stName, m - (combined.stoppingTimes[stName] ?? 0));
            }
          } else {
            // Monotonic best-fit matching without inventing extra trains
            let cursor = 0;
            for (let i = 0; i < trainCount; i++) {
              const prevSt = effectiveSeq[s - 1];
              const prevM = batch[i].departureMin.get(prevSt);
              if (prevM === undefined) continue;
              while (cursor < list.length && list[cursor] < prevM) cursor++;
              if (cursor < list.length && list[cursor] <= prevM + 12) {
                const m = list[cursor++];
                batch[i].departureMin.set(stName, m);
                batch[i].arrivalMin.set(stName, m - (combined.stoppingTimes[stName] ?? 0));
              }
            }
          }
        }

        for (const tr of batch) dirTrains.push(tr);
      }

      // Exact BST `assign_loop_next` linking for Loop Lines (Line 2 & Line 10)!
      // Links e.g. Line 10 十里河 08:22 -> 首经贸 08:47 -> 丰台站 08:49 (巴沟回库车) -> 终到 巴沟!
      if (isLineLoop && dirTrains.length > 0) {
        const firstSt = orderedNames[0];
        const lastSt = orderedNames[orderedNames.length - 1];
        const pool = dirTrains
          .filter((t) => t.departureMin.has(firstSt))
          .sort((a, b) => (a.arrivalMin.get(firstSt) ?? 0) - (b.arrivalMin.get(firstSt) ?? 0));
        const used = new Set<ReconstructedTrain>();
        const loopCandidates = dirTrains
          .filter((t) => t.loop && t.departureMin.has(lastSt))
          .sort((a, b) => (a.departureMin.get(lastSt) ?? 0) - (b.departureMin.get(lastSt) ?? 0));

        for (const tr of loopCandidates) {
          const lastDep = tr.departureMin.get(lastSt)!;
          const minArrive = lastDep + loopLastSegMin;
          let found: ReconstructedTrain | null = null;
          for (const cand of pool) {
            if (used.has(cand)) continue;
            const arr0 = cand.arrivalMin.get(firstSt)!;
            if (arr0 >= minArrive && arr0 <= minArrive + 15) {
              found = cand;
              break;
            }
          }
          if (found) {
            used.add(found);
            tr.loopNext = found;
            found.loopPrev = tr;
          }
        }
      }

      // Emit compiled patterns & trips from reconstructed trains
      const normalEndName = orderedNames[orderedNames.length - 1];
      for (const tr of dirTrains) {
        const fullSeqNames =
          isLineLoop && tr.loop && tr.loopNext
            ? [...tr.stations, orderedNames[0]]
            : tr.stations;

        const stIds: number[] = [];
        const validNames: string[] = [];
        for (const n of fullSeqNames) {
          const sid = resolveStId(lineCode, n);
          if (sid !== undefined) {
            stIds.push(sid);
            validNames.push(n);
          }
        }
        if (stIds.length < 2) continue;

        // Build exact per-stop departure seconds (interpolating smoothly across non-stop skipped stations or missing last stop)
        const absSecs = new Array<number>(stIds.length).fill(-1);
        for (let i = 0; i < validNames.length; i++) {
          const nm = validNames[i];
          if (i === validNames.length - 1 && isLineLoop && tr.loop && tr.loopNext) {
            const nextArr = tr.loopNext.arrivalMin.get(orderedNames[0]);
            if (nextArr !== undefined) {
              absSecs[i] = nextArr * 60;
              continue;
            }
          }
          const depM = tr.departureMin.get(nm);
          if (depM !== undefined) absSecs[i] = depM * 60;
        }

        // Interpolate missing interior/skipped stops proportionally by nominal edge time
        let lastKnown = -1;
        for (let i = 0; i < absSecs.length; i++) {
          if (absSecs[i] >= 0) {
            if (lastKnown >= 0 && i > lastKnown + 1) {
              let totalNom = 0;
              const nomAcc: number[] = [0];
              for (let k = lastKnown + 1; k <= i; k++) {
                totalNom += segSec(lineCode, stIds[k - 1], stIds[k]);
                nomAcc.push(totalNom);
              }
              const dt = Math.max(45 * (i - lastKnown), absSecs[i] - absSecs[lastKnown]);
              for (let k = lastKnown + 1; k < i; k++) {
                const frac = totalNom > 0 ? nomAcc[k - lastKnown] / totalNom : (k - lastKnown) / (i - lastKnown);
                absSecs[k] = Math.round(absSecs[lastKnown] + dt * frac);
              }
            }
            lastKnown = i;
          }
        }
        // Fill trailing terminus arrival if terminus doesn't have departure entry in BST
        for (let i = lastKnown + 1; i < absSecs.length; i++) {
          absSecs[i] = absSecs[i - 1] + segSec(lineCode, stIds[i - 1], stIds[i]);
        }
        if (absSecs[0] < 0) continue;

        const startSec = absSecs[0];
        const relSecs = new Array<number>(stIds.length);
        relSecs[0] = 0;
        for (let i = 1; i < stIds.length; i++) {
          relSecs[i] = Math.min(65530, Math.max(relSecs[i - 1] + 20, Math.round(absSecs[i] - startSec)));
        }

        // Determine exact passenger-facing terminus, isShortTurn, isLoop, isExpress, skipStationIds, stoppingTimes!
        let effectiveLoop = isLineLoop && tr.loop && tr.loopNext !== null;
        let effectiveTerminusName = tr.endRoute.realEnd ?? validNames[validNames.length - 1];
        let isShortTurn = false;
        let loopCutoffStopIdx: number | undefined;
        let loopNextTerminusId: number | undefined;

        if (isLineLoop) {
          if (!tr.loop) {
            // Directly terminates early on this lap (e.g. 成寿寺回库车, 巴沟回库车, 西直门回库车, 积水潭回库车)
            effectiveLoop = false;
            isShortTurn = true;
            effectiveTerminusName = tr.endRoute.endsWith ?? tr.endRoute.realEnd ?? tr.stations[tr.stations.length - 1];
          } else if (tr.loopNext && !tr.loopNext.loop) {
            // Next lap terminates early at nextEndName:
            // Stations AFTER nextEndIdx in the loop cannot return to themselves (360°), so they see `终到 nextEndName`;
            // Stations AT OR BEFORE nextEndIdx CAN complete a full 360° lap back to themselves, so they see `全程环行`!
            const nextEndName =
              tr.loopNext.endRoute.endsWith ??
              tr.loopNext.endRoute.realEnd ??
              tr.loopNext.stations[tr.loopNext.stations.length - 1];
            const nextEndOrderIdx = orderedNames.indexOf(nextEndName);
            const nextEndId = resolveStId(lineCode, nextEndName);
            if (nextEndOrderIdx >= 0 && nextEndId !== undefined) {
              const cutoff = validNames.findIndex((nm, idx) => {
                if (idx === validNames.length - 1) return false;
                const ordIdx = orderedNames.indexOf(nm);
                return ordIdx > nextEndOrderIdx;
              });
              if (cutoff >= 0) {
                loopCutoffStopIdx = cutoff;
                loopNextTerminusId = nextEndId;
              }
            }
            effectiveLoop = true;
            isShortTurn = false;
          } else {
            // True continuous full-loop service (全程环行 — including morning 出库车 entering full loop!)
            effectiveLoop = true;
            isShortTurn = false;
          }
        } else {
          // Non-loop line: ONLY a train terminating BEFORE the normal line terminus (`ends_with`) is a short-turn!
          // Depot-out trains (`starts_with` only, e.g. 草房出库车) go all the way to the normal terminus -> NOT short-turn!
          const endsEarly = Boolean(tr.routes.some((r) => r.endsWith && r.endsWith !== normalEndName));
          isShortTurn = endsEarly;
          if (endsEarly) {
            const ew = tr.routes.find((r) => r.endsWith)?.endsWith;
            if (ew) effectiveTerminusName = ew;
          }
        }

        const terminusStationId =
          resolveStId(lineCode, effectiveTerminusName) ?? stIds[stIds.length - 1];

        const skipStationIds: number[] = [];
        for (const sn of tr.skipStations) {
          const sid = resolveStId(lineCode, sn);
          if (sid !== undefined) skipStationIds.push(sid);
        }
        const isExpress = skipStationIds.length > 0;

        const stoppingTimesById: Record<number, number> = {};
        for (const [sn, mins] of Object.entries(tr.stoppingTimes)) {
          const sid = resolveStId(lineCode, sn);
          if (sid !== undefined && mins > 0) stoppingTimesById[sid] = mins;
        }
        const hasStoppingTimes = Object.keys(stoppingTimesById).length > 0;

        const planName = tr.routes.map((r) => r.name).join(' + ');
        const patternId = getOrCreatePattern({
          lineCode,
          direction: dirName,
          planName,
          isShortTurn,
          isExpress,
          isLoop: effectiveLoop,
          stationIds: stIds,
          terminusStationId,
          ...(skipStationIds.length > 0 ? { skipStationIds } : {}),
          ...(hasStoppingTimes ? { stoppingTimes: stoppingTimesById } : {}),
          ...(loopCutoffStopIdx !== undefined ? { loopCutoffStopIdx, loopNextTerminusId } : {}),
        });

        trips.push({ patternId, startSec, relSecs });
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
      const pid = getOrCreatePattern({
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
        const m = parseHmToMin(hm, false).min;
        if (m >= 0) trips.push({ patternId: pid, startSec: m * 60, relSecs });
      }
    };
    addSrDir(sr.dirForward, seqIds, sr.forwardDepartures);
    addSrDir(sr.dirReverse, [...seqIds].reverse(), sr.reverseDepartures);
  }

  trips.sort((a, b) => a.startSec - b.startSec);
  return { patterns, trips };
}

function packTimetableBinary(patterns: CompiledPattern[], trips: CompiledTrip[]): Buffer {
  const metaBuf = Buffer.from(JSON.stringify(patterns), 'utf8');
  const metaPadded = Math.ceil(metaBuf.length / 4) * 4;
  const tripCount = trips.length;
  let totalStops = 0;
  for (const t of trips) totalStops += t.relSecs.length;

  const startBytes = tripCount * 4;
  const patBytes = Math.ceil((tripCount * 2) / 4) * 4;
  const offBytes = tripCount * 4;
  const relBytes = totalStops * 2;

  const totalBytes = 16 + metaPadded + startBytes + patBytes + offBytes + relBytes;
  const buf = Buffer.alloc(totalBytes);

  buf.write('BTT1', 0, 'ascii');
  buf.writeUInt32LE(metaBuf.length, 4);
  buf.writeUInt32LE(tripCount, 8);
  buf.writeUInt32LE(totalStops, 12);
  metaBuf.copy(buf, 16);

  let off = 16 + metaPadded;
  for (let i = 0; i < tripCount; i++) {
    buf.writeUInt32LE(trips[i].startSec, off + i * 4);
  }
  off += startBytes;

  for (let i = 0; i < tripCount; i++) {
    buf.writeUInt16LE(trips[i].patternId, off + i * 2);
  }
  off += patBytes;

  let stopCursor = 0;
  for (let i = 0; i < tripCount; i++) {
    buf.writeUInt32LE(stopCursor, off + i * 4);
    stopCursor += trips[i].relSecs.length;
  }
  off += offBytes;

  let relPos = off;
  for (let i = 0; i < tripCount; i++) {
    const arr = trips[i].relSecs;
    for (let k = 0; k < arr.length; k++) {
      buf.writeUInt16LE(arr[k], relPos);
      relPos += 2;
    }
  }

  return buf;
}

function main() {
  const net = JSON.parse(fs.readFileSync('public/data/network.json', 'utf8')) as NetworkData;
  fs.mkdirSync('public/data', { recursive: true });

  for (const cal of ['weekday', 'weekend'] as const) {
    const { patterns, trips } = buildCalendarTimetable(net, cal);
    const bin = packTimetableBinary(patterns, trips);
    const outPath = `public/data/timetable_${cal}.bin`;
    fs.writeFileSync(outPath, bin);
    const gzBytes = zlib.gzipSync(bin, { level: 9 }).length;
    const shortCount = patterns.filter((p) => p.isShortTurn).length;
    const expCount = patterns.filter((p) => p.isExpress).length;
    const dwellCount = patterns.filter((p) => p.stoppingTimes && Object.keys(p.stoppingTimes).length > 0).length;
    console.log(
      `[timetable_${cal}.bin] patterns=${patterns.length} (shortTurn=${shortCount}, express=${expCount}, layover=${dwellCount}), trips=${trips.length}, raw=${(bin.length / 1024).toFixed(1)} KB, gz=${(gzBytes / 1024).toFixed(1)} KB`,
    );
  }
}

main();
