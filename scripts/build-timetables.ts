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
  real_start?: string;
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
  name?: string;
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
  realStart?: string;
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
  trainNo?: string;
  isShortTurn: boolean;
  isExpress: boolean;
  isLoop: boolean;
  isThrough?: boolean;
  throughLineCode?: string;
  throughDirection?: string;
  throughSplitIdx?: number;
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
    realStart: spec.real_start,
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
    const sTarget = sRef?.name ?? sRef?.station;
    const inherited = sTarget ? stationDirs(sTarget) : [];
    const own = Object.keys(stObj).filter((k) => k !== 'derive_from');
    return [...new Set([...inherited, ...own])];
  };

  const dirSource = (st: string, dir: string): { st: string; dir: string; offset: number; exclude: Set<string> } | null => {
    const stObj = specs[st];
    if (!stObj) return null;
    const sRef = refOf(stObj);
    const sTarget = sRef?.name ?? sRef?.station;
    if (sRef && sTarget && stationDirs(sTarget).includes(dir)) {
      return { st: sTarget, dir, offset: sRef.offset ?? 0, exclude: new Set(sRef.exclude ?? []) };
    }
    const dObj = stObj[dir];
    const dRef = refOf(dObj);
    if (dRef) {
      return {
        st: dRef.station ?? st,
        dir: dRef.name ?? dir,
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
        group: ownRef.name ?? group,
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
      pat.trainNo ?? '',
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

    // Special single-direction balloon loop compilation for Capital Airport Express (M34):
    // 北新桥 → 东直门 → 三元桥 → 3号航站楼 → 2号航站楼 → 三元桥 → 东直门 → 北新桥
    if (lineCode === 'M34') {
      const dummyRoute = parseTrainRoute('出城', ['北新桥', '东直门', '三元桥'], '全程环线', {}, false);
      const dummyInRoute = parseTrainRoute(
        '进城',
        ['3号航站楼', '2号航站楼', '三元桥', '东直门', '北新桥'],
        '全程环线',
        {},
        false,
      );
      const outMap = resolveLineTimetables(
        bst,
        '出城',
        calendar,
        dummyRoute,
        new Map([[dummyRoute.name, dummyRoute]]),
      );
      const inMap = resolveLineTimetables(
        bst,
        '进城',
        calendar,
        dummyInRoute,
        new Map([[dummyInRoute.name, dummyInRoute]]),
      );
      const seqNames = ['北新桥', '东直门', '三元桥', '3号航站楼', '2号航站楼', '三元桥', '东直门', '北新桥'];
      const stIds = seqNames.map((n) => resolveStId('M34', n)!);
      const bxqOut = (outMap.get('北新桥') ?? []).map((s) => s.min);
      const dzmOut = (outMap.get('东直门') ?? []).map((s) => s.min);
      const syqOut = (outMap.get('三元桥') ?? []).map((s) => s.min);
      const t3In = (inMap.get('3号航站楼') ?? []).map((s) => s.min);
      const t2In = (inMap.get('2号航站楼') ?? []).map((s) => s.min);
      const syqIn = (inMap.get('三元桥') ?? []).map((s) => s.min);
      const dzmIn = (inMap.get('东直门') ?? []).map((s) => s.min);
      const tripCnt = Math.min(
        bxqOut.length,
        dzmOut.length,
        syqOut.length,
        t3In.length,
        t2In.length,
        syqIn.length,
        dzmIn.length,
      );
      const pid = getOrCreatePattern({
        lineCode: 'M34',
        direction: '出城（往3号/2号航站楼）',
        throughLineCode: 'M34',
        throughDirection: '进城（往北新桥）',
        throughSplitIdx: 3,
        planName: '全程环线',
        isShortTurn: false,
        isExpress: false,
        isLoop: false,
        stationIds: stIds,
        terminusStationId: stIds[stIds.length - 1],
      });
      for (let i = 0; i < tripCnt; i++) {
        const startMin = bxqOut[i];
        const absMins = [
          startMin,
          dzmOut[i],
          syqOut[i],
          t3In[i],
          t2In[i],
          syqIn[i],
          dzmIn[i],
          dzmIn[i] + 4,
        ];
        const relSecs = absMins.map((m, idx) =>
          idx === 0 ? 0 : Math.max(idx * 60, (m - startMin) * 60),
        );
        // Ensure strictly increasing relative stop timestamps
        for (let k = 1; k < relSecs.length; k++) {
          if (relSecs[k] <= relSecs[k - 1]) relSecs[k] = relSecs[k - 1] + 60;
        }
        trips.push({ patternId: pid, startSec: startMin * 60, relSecs });
      }
      console.log(`[timetable_${calendar}] Compiled ${tripCnt} exact M34 one-way balloon loop trips!`);
      continue;
    }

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

  // Official 12306 / 亿通行 Beijing Suburban Railway schedules with exact train numbers & per-station stop times:
  //   - SR_S1 城市副中心线 (S101–S112, 2026 西段提升后良乡–乔庄东全线)
  //   - SR_S2 市郊S2线 (自 2025-10-25 起调整为 南口站—八达岭站—延庆站，黄土店站停办 S2 客运)
  //   - SR_S5 怀密线 (S501–S504 古北口全程 + S511–S518 怀柔北通勤)
  //   - SR_S6 通密线 (S601–S604 通州西⇄密云北主线 + S611–S612 通州西⇄怀柔北支线)
  interface ExactSuburbanTrain {
    lineCode: string;
    direction: string;
    trainNo: string;
    weekendOnly?: boolean;
    /** Ordered full track path stops [stationName, departure 'HH:MM' | null (skipped), explicit dwellMin?] */
    stops: Array<[string, string | null, number?]>;
  }

  const exactSuburbanTrains: ExactSuburbanTrain[] = [
    // === 城市副中心线 SR_S1 (东行：良乡 → 乔庄东，含 12306 大站停靠时长) ===
    {
      lineCode: 'SR_S1', direction: '东行 · 开往 乔庄东站', trainNo: 'S101',
      stops: [['良乡站', '06:26'], ['房山东站', '06:32', 1], ['后吕村站', null], ['衙门口东', null], ['北京西站', '06:57', 4], ['北京站', '07:12', 2], ['北京东站', null], ['中仓站', '07:32', 2], ['乔庄东站', '07:41']],
    },
    {
      lineCode: 'SR_S1', direction: '东行 · 开往 乔庄东站', trainNo: 'S103',
      stops: [['良乡站', '06:44'], ['房山东站', '06:50', 1], ['后吕村站', null], ['衙门口东', null], ['北京西站', '07:16', 5], ['北京站', '07:32', 2], ['北京东站', null], ['中仓站', null], ['乔庄东站', '07:51']],
    },
    {
      lineCode: 'SR_S1', direction: '东行 · 开往 乔庄东站', trainNo: 'S105',
      stops: [['良乡站', '07:04'], ['房山东站', '07:10', 1], ['后吕村站', '07:20', 2], ['衙门口东', '07:31', 2], ['北京西站', '07:48', 7], ['北京站', '08:06', 4], ['北京东站', null], ['中仓站', null], ['乔庄东站', '08:30']],
    },
    {
      lineCode: 'SR_S1', direction: '东行 · 开往 乔庄东站', trainNo: 'S107',
      stops: [['良乡站', '12:40'], ['房山东站', '12:46', 1], ['后吕村站', '12:56', 2], ['衙门口东', '13:07', 2], ['北京西站', '13:20', 3], ['北京站', '13:39', 5], ['北京东站', null], ['中仓站', '13:59', 2], ['乔庄东站', '14:08']],
    },
    {
      lineCode: 'SR_S1', direction: '东行 · 开往 乔庄东站', trainNo: 'S109',
      stops: [['良乡站', '17:28'], ['房山东站', '17:34', 1], ['后吕村站', '17:44', 2], ['衙门口东', '18:04', 11], ['北京西站', '18:17', 3], ['北京站', '18:35', 4], ['北京东站', null], ['中仓站', '19:02', 5], ['乔庄东站', '19:10']],
    },
    {
      lineCode: 'SR_S1', direction: '东行 · 开往 乔庄东站', trainNo: 'S111',
      // S111 在北京西站 19:44 到 / 20:00 发（停靠 16 分钟！）
      stops: [['良乡站', '19:07'], ['房山东站', '19:13', 1], ['后吕村站', '19:23', 2], ['衙门口东', '19:34', 2], ['北京西站', '20:00', 16], ['北京站', '20:16', 2], ['北京东站', '20:27', 2], ['中仓站', '20:42', 2], ['乔庄东站', '20:51']],
    },
    // === 城市副中心线 SR_S1 (西行：乔庄东 → 良乡) ===
    {
      lineCode: 'SR_S1', direction: '西行 · 开往 良乡站', trainNo: 'S102',
      stops: [['乔庄东站', '05:58'], ['中仓站', '06:09', 2], ['北京东站', null], ['北京站', '06:31', 2], ['北京西站', '06:47', 3], ['衙门口东', null], ['后吕村站', null], ['房山东站', null], ['良乡站', '07:17']],
    },
    {
      lineCode: 'SR_S1', direction: '西行 · 开往 良乡站', trainNo: 'S104',
      stops: [['乔庄东站', '07:08'], ['中仓站', '07:19', 2], ['北京东站', '07:33', 2], ['北京站', '07:45', 2], ['北京西站', '08:01', 3], ['衙门口东', null], ['后吕村站', null], ['房山东站', null], ['良乡站', '08:31']],
    },
    {
      lineCode: 'SR_S1', direction: '西行 · 开往 良乡站', trainNo: 'S106',
      stops: [['乔庄东站', '11:59'], ['中仓站', '12:08', 1], ['北京东站', '12:22', 2], ['北京站', '12:35', 3], ['北京西站', '12:52', 3], ['衙门口东', '13:04', 2], ['后吕村站', '13:14', 2], ['房山东站', '13:24', 2], ['良乡站', '13:32']],
    },
    {
      lineCode: 'SR_S1', direction: '西行 · 开往 良乡站', trainNo: 'S108',
      stops: [['乔庄东站', '17:53'], ['中仓站', '18:02', 1], ['北京东站', null], ['北京站', '18:22', 2], ['北京西站', '18:38', 3], ['衙门口东', '18:50', 2], ['后吕村站', null], ['房山东站', '19:08', 2], ['良乡站', '19:15']],
    },
    {
      lineCode: 'SR_S1', direction: '西行 · 开往 良乡站', trainNo: 'S110',
      stops: [['乔庄东站', '18:27'], ['中仓站', null], ['北京东站', null], ['北京站', '18:51', 2], ['北京西站', '19:07', 3], ['衙门口东', null], ['后吕村站', null], ['房山东站', '19:34', 2], ['良乡站', '19:41']],
    },
    {
      lineCode: 'SR_S1', direction: '西行 · 开往 良乡站', trainNo: 'S112',
      stops: [['乔庄东站', '19:02'], ['中仓站', null], ['北京东站', null], ['北京站', '19:22', 2], ['北京西站', '19:38', 3], ['衙门口东', '19:50', 2], ['后吕村站', null], ['房山东站', '20:07', 2], ['良乡站', '20:12']],
    },

    // === 市郊 S2 线 SR_S2 (南口站 ⇄ 八达岭站 ⇄ 延庆站 / 康庄站—沙城站，无黄土店站) ===
    // 亿通行日期体系：weekday = 周二至周四，weekend = 周五至周一及节假日（含 S287/S288 开往康庄、沙城！）
    {
      lineCode: 'SR_S2', direction: '开往 延庆/沙城', trainNo: 'S201',
      stops: [['南口站', '09:03'], ['八达岭站', '09:52', 3], ['延庆站', '10:07']],
    },
    {
      lineCode: 'SR_S2', direction: '开往 延庆/沙城', trainNo: 'S287', weekendOnly: true,
      // 12306: 八达岭 11:11/11:14 (停3分), 康庄 11:26/11:40 (停14分)
      stops: [['南口站', '10:28'], ['八达岭站', '11:14', 3], ['康庄站', '11:40', 14], ['沙城站', '12:17']],
    },
    {
      lineCode: 'SR_S2', direction: '开往 延庆/沙城', trainNo: 'S205',
      stops: [['南口站', '18:49'], ['八达岭站', '19:39', 3], ['延庆站', '19:54']],
    },
    {
      lineCode: 'SR_S2', direction: '开往 南口站', trainNo: 'S202',
      stops: [['延庆站', '06:44'], ['八达岭站', null], ['南口站', '07:40']],
    },
    {
      lineCode: 'SR_S2', direction: '开往 南口站', trainNo: 'S288', weekendOnly: true,
      // 12306: 康庄 13:05/13:15 (停10分), 八达岭 13:29/13:32 (停3分)
      stops: [['沙城站', '12:32'], ['康庄站', '13:15', 10], ['八达岭站', '13:32', 3], ['南口站', '14:15']],
    },
    {
      lineCode: 'SR_S2', direction: '开往 南口站', trainNo: 'S206',
      stops: [['延庆站', '16:26'], ['八达岭站', '16:45', 3], ['南口站', '17:28']],
    },

    // === 怀密线 SR_S5 (12306 精确时刻：S501–S504 古北口全程 + S511–S518 怀柔北通勤，含会车长停) ===
    {
      lineCode: 'SR_S5', direction: '开往 古北口站', trainNo: 'S515',
      stops: [['北京北站', '06:36'], ['清河站', '06:51', 2], ['昌平北站', null], ['雁栖湖站', '07:58', 7], ['怀柔北站', '08:06']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 古北口站', trainNo: 'S501',
      stops: [['北京北站', '06:55'], ['清河站', '07:10', 2], ['昌平北站', '07:38', 3], ['雁栖湖站', '08:12', 2], ['怀柔北站', '08:23', 3], ['黑山寺站', '08:43', 2], ['古北口站', '09:25']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 古北口站', trainNo: 'S511',
      stops: [['北京北站', '10:01'], ['清河站', '10:16', 2], ['昌平北站', '10:40', 2], ['雁栖湖站', '11:33', 18], ['怀柔北站', '11:41']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 古北口站', trainNo: 'S503',
      stops: [['北京北站', '14:19'], ['清河站', '14:34', 2], ['昌平北站', '15:00', 3], ['雁栖湖站', '15:37', 3], ['怀柔北站', '15:48', 3], ['黑山寺站', '16:07', 2], ['古北口站', '16:50']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 古北口站', trainNo: 'S517',
      stops: [['北京北站', '16:10'], ['清河站', '16:25', 2], ['昌平北站', '16:49', 2], ['雁栖湖站', '17:45', 21], ['怀柔北站', '17:52']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 古北口站', trainNo: 'S513',
      stops: [['北京北站', '18:14'], ['清河站', '18:29', 2], ['昌平北站', '18:54', 3], ['雁栖湖站', '19:54', 25], ['怀柔北站', '20:02']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 北京北站', trainNo: 'S512',
      stops: [['怀柔北站', '07:03'], ['雁栖湖站', '07:10', 1], ['昌平北站', '07:46', 2], ['清河站', '08:25', 14], ['北京北站', '08:39']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 北京北站', trainNo: 'S502',
      stops: [['古北口站', '09:49'], ['黑山寺站', '10:27', 2], ['怀柔北站', '11:03', 14], ['雁栖湖站', '11:16', 4], ['昌平北站', '11:53', 3], ['清河站', '12:15', 2], ['北京北站', '12:29']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 北京北站', trainNo: 'S516',
      stops: [['怀柔北站', '11:34'], ['雁栖湖站', '11:46', 4], ['昌平北站', '12:18', 2], ['清河站', '12:43', 2], ['北京北站', '12:57']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 北京北站', trainNo: 'S514',
      stops: [['怀柔北站', '16:34'], ['雁栖湖站', '16:47', 4], ['昌平北站', '17:17', 2], ['清河站', '17:42', 2], ['北京北站', '17:56']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 北京北站', trainNo: 'S504',
      stops: [['古北口站', '17:20'], ['黑山寺站', '17:58', 2], ['怀柔北站', '18:30', 11], ['雁栖湖站', '18:41', 3], ['昌平北站', '19:13', 2], ['清河站', '19:38', 2], ['北京北站', '19:52']],
    },
    {
      lineCode: 'SR_S5', direction: '开往 北京北站', trainNo: 'S518',
      stops: [['怀柔北站', '18:46'], ['雁栖湖站', '18:55', 2], ['昌平北站', '19:32', 3], ['清河站', '19:57', 2], ['北京北站', '20:11']],
    },

    // === 通密线 SR_S6 (12306 精确时刻：S601–S604 密云北主线 + S611–S612 怀柔北支线) ===
    {
      lineCode: 'SR_S6', direction: '开往 怀柔北/密云北', trainNo: 'S611',
      stops: [['通州西站', '07:25'], ['顺义站', '07:50', 2], ['牛栏山站', '08:02', 2], ['怀柔站', '08:19', 2], ['雁栖湖站', '08:31', 2], ['怀柔北站', '08:38']],
    },
    {
      lineCode: 'SR_S6', direction: '开往 怀柔北/密云北', trainNo: 'S603',
      stops: [['通州西站', '08:58'], ['顺义站', '09:23', 2], ['牛栏山站', '09:35', 2], ['怀柔站', '09:52', 2], ['密云北站', '10:14']],
    },
    {
      lineCode: 'SR_S6', direction: '开往 怀柔北/密云北', trainNo: 'S601',
      // 12306: 顺义 18:23/18:33 (停10分), 牛栏山 18:43/18:53 (停10分), 怀柔 19:08/19:21 (停13分)
      stops: [['通州西站', '18:00'], ['顺义站', '18:33', 10], ['牛栏山站', '18:53', 10], ['怀柔站', '19:21', 13], ['密云北站', '19:43']],
    },
    {
      lineCode: 'SR_S6', direction: '开往 通州西站', trainNo: 'S602',
      stops: [['密云北站', '07:10'], ['怀柔站', '07:34', 2], ['牛栏山站', '07:50', 2], ['顺义站', '08:02', 2], ['通州西站', '08:26']],
    },
    {
      lineCode: 'SR_S6', direction: '开往 通州西站', trainNo: 'S604',
      stops: [['密云北站', '16:11'], ['怀柔站', '16:35', 2], ['牛栏山站', '16:51', 2], ['顺义站', '17:05', 3], ['通州西站', '17:29']],
    },
    {
      lineCode: 'SR_S6', direction: '开往 通州西站', trainNo: 'S612',
      stops: [['怀柔北站', '17:26'], ['雁栖湖站', '17:35', 2], ['怀柔站', '17:47', 2], ['牛栏山站', '18:03', 2], ['顺义站', '18:15', 2], ['通州西站', '18:39']],
    },
  ];

  // Resolve suburban stations by name
  const subStByName = new Map<string, number>();
  const subStByLineName = new Map<string, number>();
  for (const st of net.stations) {
    for (const lc of st.lines) {
      if (lc.startsWith('SR_')) {
        subStByLineName.set(`${lc}|${st.name}`, st.id);
        if (!subStByName.has(st.name)) subStByName.set(st.name, st.id);
      }
    }
  }

  for (const sr of exactSuburbanTrains) {
    if (sr.weekendOnly && calendar !== 'weekend') continue;
    const ids: number[] = [];
    const absMins: Array<number | null> = [];
    const skipStationIds: number[] = [];
    const stoppingTimes: Record<number, number> = {};
    let valid = true;

    for (let si = 0; si < sr.stops.length; si++) {
      const [stName, hm, dwellMin] = sr.stops[si];
      const sid = subStByLineName.get(`${sr.lineCode}|${stName}`) ?? subStByName.get(stName);
      if (sid === undefined) {
        valid = false;
        break;
      }
      ids.push(sid);
      if (hm === null) {
        absMins.push(null);
        skipStationIds.push(sid);
      } else {
        absMins.push(parseHmToMin(hm, false).min);
        if (si > 0 && si < sr.stops.length - 1 && dwellMin && dwellMin > 0) {
          stoppingTimes[sid] = dwellMin;
        }
      }
    }
    if (!valid || ids.length < 2 || absMins[0] === null) continue;

    // Interpolate pass-through timestamps for any skipped intermediate stops proportionally by nominal edge duration
    // (subtracting any destination station dwell so pass-through timing matches actual running segment!)
    const filledSec: number[] = new Array(ids.length).fill(0);
    for (let i = 0; i < ids.length; i++) {
      if (absMins[i] !== null) {
        filledSec[i] = absMins[i]! * 60;
      } else {
        let p = i - 1;
        while (p >= 0 && absMins[p] === null) p--;
        let q = i + 1;
        while (q < ids.length && absMins[q] === null) q++;
        if (p >= 0 && q < ids.length) {
          let tot = 0;
          let part = 0;
          for (let k = p; k < q; k++) {
            const d = segSec(sr.lineCode, ids[k], ids[k + 1]);
            tot += d;
            if (k < i) part += d;
          }
          const qDwellSec = (stoppingTimes[ids[q]] ?? 0) * 60;
          const runSpanSec = Math.max(120, (absMins[q]! - absMins[p]!) * 60 - qDwellSec);
          filledSec[i] = Math.round(absMins[p]! * 60 + (runSpanSec * part) / Math.max(1, tot));
        }
      }
    }

    const startSec = filledSec[0];
    const relSecs = filledSec.map((s) => Math.max(0, s - startSec));
    const isShortTurn =
      (sr.lineCode === 'SR_S5' && sr.stops[sr.stops.length - 1][0] === '怀柔北站') ||
      (sr.lineCode === 'SR_S2' && sr.stops.length < 3);

    const pid = getOrCreatePattern({
      lineCode: sr.lineCode,
      direction: sr.direction,
      planName: `${sr.trainNo}次`,
      trainNo: sr.trainNo,
      isShortTurn,
      isExpress: skipStationIds.length > 0,
      isLoop: false,
      stationIds: ids,
      terminusStationId: ids[ids.length - 1],
      ...(skipStationIds.length > 0 ? { skipStationIds } : {}),
      ...(Object.keys(stoppingTimes).length > 0 ? { stoppingTimes } : {}),
    });
    trips.push({ patternId: pid, startSec, relSecs });
  }

  // Stitch matching 房-9跨线车 halves at 郭公庄 into seamless 24-stop through-running trains!
  // Morning: M25 进城 房-9跨线车 (阎村东->郭公庄) + M9 北行 房-9跨线车 (郭公庄->国家图书馆)
  // Evening: M9 南行 房-9跨线车 (国家图书馆->郭公庄) + M25 出城 房-9跨线车 (郭公庄->阎村东)
  {
    const stitchPairs: Array<[string, string, string, string]> = [
      ['M25', '进城', 'M9', '北行'],
      ['M9', '南行', 'M25', '出城'],
    ];
    const removedTripIdxs = new Set<number>();
    const stitchedTrips: CompiledTrip[] = [];

    for (const [firstLine, firstDir, secondLine, secondDir] of stitchPairs) {
      const firstIdxs: number[] = [];
      const secondIdxs: number[] = [];
      for (let i = 0; i < trips.length; i++) {
        if (removedTripIdxs.has(i)) continue;
        const p = patterns[trips[i].patternId];
        if (!p.planName.includes('跨线')) continue;
        if (p.lineCode === firstLine && p.direction === firstDir) firstIdxs.push(i);
        else if (p.lineCode === secondLine && p.direction === secondDir) secondIdxs.push(i);
      }

      const usedSecond = new Set<number>();
      for (const fi of firstIdxs) {
        const t1 = trips[fi];
        const p1 = patterns[t1.patternId];
        const arrAtJunction = t1.startSec + t1.relSecs[t1.relSecs.length - 1];

        let bestSi = -1;
        let bestDiff = 180; // match within 3 minutes at 郭公庄
        for (const si of secondIdxs) {
          if (usedSecond.has(si)) continue;
          const diff = Math.abs(trips[si].startSec - arrAtJunction);
          if (diff <= bestDiff) {
            bestDiff = diff;
            bestSi = si;
          }
        }
        if (bestSi < 0) continue;

        usedSecond.add(bestSi);
        removedTripIdxs.add(fi);
        removedTripIdxs.add(bestSi);

        const t2 = trips[bestSi];
        const p2 = patterns[t2.patternId];
        // Ensure junction station matches (郭公庄)
        const overlap = p1.stationIds[p1.stationIds.length - 1] === p2.stationIds[0] ? 1 : 0;
        const mergedIds = [...p1.stationIds, ...p2.stationIds.slice(overlap)];
        const mergedRel = [
          ...t1.relSecs,
          ...t2.relSecs.slice(overlap).map((r) => Math.max(t1.relSecs[t1.relSecs.length - 1], t2.startSec - t1.startSec + r)),
        ];
        const pid = getOrCreatePattern({
          lineCode: firstLine,
          direction: firstDir,
          planName: '房-9跨线车',
          isShortTurn: false,
          isExpress: false,
          isLoop: false,
          isThrough: true,
          throughLineCode: secondLine,
          throughDirection: secondDir,
          throughSplitIdx: p1.stationIds.length - 1,
          stationIds: mergedIds,
          terminusStationId: mergedIds[mergedIds.length - 1],
        });
        stitchedTrips.push({ patternId: pid, startSec: t1.startSec, relSecs: mergedRel });
      }
    }

    if (stitchedTrips.length > 0) {
      const kept = trips.filter((_, idx) => !removedTripIdxs.has(idx));
      trips.length = 0;
      trips.push(...kept, ...stitchedTrips);
      console.log(`[timetable_${calendar}] Stitched ${stitchedTrips.length} continuous 房-9跨线车 through-running trips!`);
    }
  }

  trips.sort((a, b) => a.startSec - b.startSec);
  return { patterns, trips };
}

function packTimetableBinary(patterns: CompiledPattern[], trips: CompiledTrip[]): Buffer {
  const metaBuf = Buffer.from(JSON.stringify(patterns), 'utf8');
  const metaPadded = Math.ceil(metaBuf.length / 4) * 4;
  const tripCount = trips.length;

  // Deduplicate identical stop relative-time profiles across trips (5-6x smaller stopRelSec!)
  const profileOffsets = new Map<string, number>();
  const uniqueRelSecs: number[] = [];
  const tripStopOffsets = new Uint32Array(tripCount);
  for (let i = 0; i < tripCount; i++) {
    const arr = trips[i].relSecs;
    const key = arr.join(',');
    let startOff = profileOffsets.get(key);
    if (startOff === undefined) {
      startOff = uniqueRelSecs.length;
      profileOffsets.set(key, startOff);
      for (let k = 0; k < arr.length; k++) uniqueRelSecs.push(arr[k]);
    }
    tripStopOffsets[i] = startOff;
  }

  const totalStops = uniqueRelSecs.length;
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

  for (let i = 0; i < tripCount; i++) {
    buf.writeUInt32LE(tripStopOffsets[i], off + i * 4);
  }
  off += offBytes;

  for (let k = 0; k < totalStops; k++) {
    buf.writeUInt16LE(uniqueRelSecs[k], off + k * 2);
  }

  return buf;
}

function main() {
  const netRaw = fs.existsSync('public/data/network.json.gz')
    ? zlib.gunzipSync(fs.readFileSync('public/data/network.json.gz')).toString('utf8')
    : fs.readFileSync('public/data/network.json', 'utf8');
  const net = JSON.parse(netRaw) as NetworkData;
  fs.mkdirSync('public/data', { recursive: true });

  for (const cal of ['weekday', 'weekend'] as const) {
    const { patterns, trips } = buildCalendarTimetable(net, cal);
    const bin = packTimetableBinary(patterns, trips);
    const gz = zlib.gzipSync(bin, { level: 9 });
    const outPath = `public/data/timetable_${cal}.bin.gz`;
    fs.writeFileSync(outPath, gz);
    const legacyPath = `public/data/timetable_${cal}.bin`;
    if (fs.existsSync(legacyPath)) fs.unlinkSync(legacyPath);
    const shortCount = patterns.filter((p) => p.isShortTurn).length;
    const expCount = patterns.filter((p) => p.isExpress).length;
    const dwellCount = patterns.filter((p) => p.stoppingTimes && Object.keys(p.stoppingTimes).length > 0).length;
    console.log(
      `[timetable_${cal}.bin.gz] patterns=${patterns.length} (shortTurn=${shortCount}, express=${expCount}, layover=${dwellCount}), trips=${trips.length}, raw=${(bin.length / 1024).toFixed(1)} KB, gz=${(gz.length / 1024).toFixed(1)} KB`,
    );
  }
}

main();
