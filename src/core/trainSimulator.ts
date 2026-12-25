import type {
  EdgeRuntimeGeom,
  NetworkData,
  TimetableDataset,
} from './types';

export const MAX_RENDER_TRAINS = 2048;
/** Float stride per train instance: [x, y, angle, r, g, b, flags, scale] */
export const TRAIN_STRIDE = 8;

// Bit flags packed into float (exact integer bits up to 2^23)
export const TRAIN_FLAG_SHORT_TURN = 1;
export const TRAIN_FLAG_STOPPED = 2;
export const TRAIN_FLAG_HIGHLIGHT = 4;
export const TRAIN_FLAG_EXPRESS = 8;
export const TRAIN_FLAG_THROUGH = 16;

export interface TrainStopScheduleItem {
  stationId: number;
  /** Actual station arrival time (equals departSec - layoverMin*60 when scheduled layover exists!) */
  arrivalSec: number;
  /** Scheduled station departure time */
  departSec: number;
  isSkipped: boolean;
  layoverMin: number;
  segMinFromPrev: number;
  passed: boolean;
}

export interface SuburbanTrainLabel {
  tripIndex: number;
  trainNo: string;
  x: number;
  y: number;
  colorHex: string;
  darkColorHex: string;
}

export interface ActiveTrainInfo {
  tripIndex: number;
  lineCode: string;
  direction: string;
  planName: string;
  trainNo?: string;
  isShortTurn: boolean;
  isExpress: boolean;
  isLoop: boolean;
  isThrough: boolean;
  terminusStationId: number;
  fromStationId: number;
  toStationId: number;
  x: number;
  y: number;
  isStopped: boolean;
  nextArrivalSec: number;
  /** True when approaching or passing a station that this express train does NOT stop at (越行) */
  isPassingSkipped: boolean;
  passingStationId?: number;
  /** Next actual stopping station (always non-skipped!) */
  nextStoppingStationId: number;
  nextStoppingArrivalSec: number;
  /** When currently dwelling at a scheduled layover/overtaking station (e.g. 常营 2 min, 北京西站 16 min) */
  layoverStationId?: number;
  layoverMinutes?: number;
  /** Departure timestamp when dwelling at a scheduled layover station */
  layoverDepartSec?: number;
  /** Count of remaining non-skipped stops (including terminus) */
  remainingStopsCount: number;
  etaTerminusSec: number;
  currentStopIndex: number;
  segmentProgress: number;
  stops: TrainStopScheduleItem[];
}

function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * C1-continuous segment progress curve matching real express pass-through physics:
 * - stop -> stop:  S-curve ease-in-out (accelerates from 0, brakes to 0)
 * - stop -> skip:  2u² - u³ (accelerates from 0, passes skipped station at cruise speed 1.0)
 * - skip -> skip:  linear u (pure constant cruise speed 1.0)
 * - skip -> stop:  u + u² - u³ (passes skipped station at cruise speed 1.0, brakes to 0)
 */
function segmentEase(u: number, skipFrom: boolean, skipTo: boolean): number {
  if (skipFrom && skipTo) return u;
  if (!skipFrom && skipTo) return u * u * (2 - u);
  if (skipFrom && !skipTo) return u * (1 + u - u * u);
  return easeInOutCubic(u);
}

interface PatternRuntimeCache {
  edges: Array<{ geom: EdgeRuntimeGeom; reversed: boolean } | null>;
  lightRgb: [number, number, number];
  darkRgb: [number, number, number];
  colorHex: string;
  darkColorHex: string;
  isSuburban: boolean;
}

/**
 * Zero-GC SOA real-time train simulator.
 * Strictly parks trains at station coordinates when virtual clock matches timetable arrival/departure.
 */
export class TrainSimulator {
  readonly buffer = new Float32Array(MAX_RENDER_TRAINS * TRAIN_STRIDE);
  readonly activeTripIds = new Int32Array(MAX_RENDER_TRAINS);
  readonly activeSuburbanLabels: SuburbanTrainLabel[] = [];
  private readonly suburbanLabelPool: SuburbanTrainLabel[] = [];
  activeCount = 0;

  private readonly stationX: Float32Array;
  private readonly stationY: Float32Array;
  private readonly lineLightRgb = new Map<string, [number, number, number]>();
  private readonly lineDarkRgb = new Map<string, [number, number, number]>();
  private readonly lineHexMap = new Map<string, { light: string; dark: string }>();
  private readonly edgeLookup: Map<string, { geom: EdgeRuntimeGeom; reversed: boolean }>;
  private readonly patternCacheByTt = new WeakMap<TimetableDataset, PatternRuntimeCache[]>();

  // Scratch output to avoid heap allocation during sampleEdge
  private outX = 0;
  private outY = 0;
  private outAngle = 0;

  constructor(
    net: NetworkData,
    edgeLookup: Map<string, { geom: EdgeRuntimeGeom; reversed: boolean }>,
  ) {
    this.edgeLookup = edgeLookup;
    this.stationX = new Float32Array(net.stations.length);
    this.stationY = new Float32Array(net.stations.length);
    for (let i = 0; i < net.stations.length; i++) {
      this.stationX[i] = net.stations[i].x;
      this.stationY[i] = net.stations[i].y;
    }
    for (const line of net.lines) {
      this.lineLightRgb.set(line.code, hexToRgb01(line.color));
      this.lineDarkRgb.set(line.code, hexToRgb01(line.darkColor));
      this.lineHexMap.set(line.code, { light: line.color, dark: line.darkColor });
    }
  }

  /** Pre-bind every pattern's segment edge refs & RGB colors once (<0.3ms) so the rAF loop does 0 string/Map/closure work */
  private getPatternCache(tt: TimetableDataset): PatternRuntimeCache[] {
    const existing = this.patternCacheByTt.get(tt);
    if (existing) return existing;

    const fallbackRgb: [number, number, number] = [0.2, 0.4, 0.8];
    const cache: PatternRuntimeCache[] = new Array(tt.patterns.length);
    for (let p = 0; p < tt.patterns.length; p++) {
      const pat = tt.patterns[p];
      const stIds = pat.stationIds;
      const segCount = Math.max(0, stIds.length - 1);
      const edges: Array<{ geom: EdgeRuntimeGeom; reversed: boolean } | null> = new Array(segCount);
      const splitIdx =
        pat.isThrough && pat.throughSplitIdx !== undefined && pat.throughLineCode
          ? pat.throughSplitIdx
          : -1;
      for (let s = 0; s < segCount; s++) {
        const segLine = splitIdx >= 0 && s >= splitIdx ? pat.throughLineCode! : pat.lineCode;
        edges[s] = this.edgeLookup.get(`${segLine}|${stIds[s]}|${stIds[s + 1]}`) ?? null;
      }
      const bodyColorLineCode =
        pat.isThrough && (pat.lineCode === 'M25' || pat.throughLineCode === 'M25')
          ? 'M25'
          : pat.lineCode;
      const hx = this.lineHexMap.get(pat.lineCode);
      cache[p] = {
        edges,
        lightRgb: this.lineLightRgb.get(bodyColorLineCode) ?? fallbackRgb,
        darkRgb: this.lineDarkRgb.get(bodyColorLineCode) ?? fallbackRgb,
        colorHex: hx?.light ?? '#3B3B82',
        darkColorHex: hx?.dark ?? '#6D6DC4',
        isSuburban: pat.lineCode.startsWith('SR_'),
      };
    }

    this.patternCacheByTt.set(tt, cache);
    return cache;
  }

  private sampleCachedSegment(
    hit: { geom: EdgeRuntimeGeom; reversed: boolean } | null,
    fromId: number,
    toId: number,
    progress01: number,
  ): void {
    if (!hit) {
      const x0 = this.stationX[fromId];
      const y0 = this.stationY[fromId];
      const x1 = this.stationX[toId];
      const y1 = this.stationY[toId];
      this.outX = x0 + (x1 - x0) * progress01;
      this.outY = y0 + (y1 - y0) * progress01;
      this.outAngle = Math.atan2(y1 - y0, x1 - x0);
      return;
    }

    const { geom, reversed } = hit;
    const pts = geom.edge.waypoints;
    const cum = geom.cumArc;
    const count = cum.length;
    const totalLen = cum[count - 1];
    const targetDist = reversed ? (1 - progress01) * totalLen : progress01 * totalLen;

    // Binary search on cumulative arc length
    let lo = 0;
    let hi = count - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= targetDist) lo = mid;
      else hi = mid;
    }

    const segLen = cum[hi] - cum[lo];
    const localT = segLen > 1e-4 ? (targetDist - cum[lo]) / segLen : 0;
    const x0 = pts[lo * 2];
    const y0 = pts[lo * 2 + 1];
    const x1 = pts[hi * 2];
    const y1 = pts[hi * 2 + 1];

    this.outX = x0 + (x1 - x0) * localT;
    this.outY = y0 + (y1 - y0) * localT;
    const dx = reversed ? x0 - x1 : x1 - x0;
    const dy = reversed ? y0 - y1 : y1 - y0;
    this.outAngle = Math.atan2(dy, dx);
  }

  private sampleSegment(
    lineCode: string,
    fromId: number,
    toId: number,
    progress01: number,
  ): void {
    const hit = this.edgeLookup.get(`${lineCode}|${fromId}|${toId}`) ?? null;
    this.sampleCachedSegment(hit, fromId, toId, progress01);
  }

  /**
   * Update SOA GPU train instance buffer at `clockSec` (in [0, 86400)).
   * Allocates zero objects in the hot loop.
   */
  update(
    tt: TimetableDataset,
    clockSec: number,
    darkMode: boolean,
    showSuburban: boolean,
    trackedTripIndex: number | null,
    routeTripIndices: Set<number> | null,
    onlyShowRouteTrains = false,
  ): number {
    const patterns = tt.patterns;
    const patCache = this.getPatternCache(tt);
    const starts = tt.tripStartSec;
    const ends = tt.tripEndSec;
    const patIds = tt.tripPatternId;
    const stopOffs = tt.tripStopOffset;
    const relSecs = tt.stopRelSec;
    const tripCount = tt.tripCount;
    const buf = this.buffer;
    const ids = this.activeTripIds;

    let count = 0;
    this.activeSuburbanLabels.length = 0;
    const dwellHalfSec = 10; // Train visibly sits at station around exact timetable timestamp

    // Evaluate both current day clockSec and post-midnight wrap (clockSec + 86400 when < 03:00)
    const passCount = clockSec < 10800 ? 2 : 1;

    for (let pass = 0; pass < passCount; pass++) {
      const tNow = pass === 0 ? clockSec : clockSec + 86400;

      // Binary search first trip whose startSec could still be running (max trip duration ~3.5h = 12600s)
      const earliestStart = Math.max(0, tNow - 12600);
      let lo = 0;
      let hi = tripCount;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (starts[mid] < earliestStart) lo = mid + 1;
        else hi = mid;
      }

      for (let i = lo; i < tripCount && count < MAX_RENDER_TRAINS; i++) {
        const startSec = starts[i];
        if (startSec > tNow + dwellHalfSec) break;
        const endSec = ends[i];
        const pid = patIds[i];
        const pat = patterns[pid];
        const pc = patCache[pid];
        if (onlyShowRouteTrains && routeTripIndices && routeTripIndices.size > 0) {
          if (!routeTripIndices.has(i) && trackedTripIndex !== i) continue;
        }
        // Loop trains hand off directly to the next lap at endSec (avoid 10s double-train flicker at loop seam!)
        if (pat.isLoop) {
          if (tNow < startSec || tNow >= endSec) continue;
        } else {
          if (endSec + dwellHalfSec < tNow) continue;
        }
        if (!showSuburban && pc.isSuburban) continue;

        const stIds = pat.stationIds;
        const stLen = stIds.length;
        const off = stopOffs[i];
        const patEdges = pc.edges;

        // Locate segment via binary search in stopRelSec
        const relNow = tNow - startSec;
        let isStopped = false;
        let fromSt = stIds[0];
        let toSt = stIds[1];

        if (relNow <= 0) {
          isStopped = true;
          this.sampleCachedSegment(patEdges[0] ?? null, stIds[0], stIds[1], 0);
        } else if (relNow >= relSecs[off + stLen - 1]) {
          isStopped = true;
          const lastSeg = stLen - 2;
          this.sampleCachedSegment(patEdges[lastSeg] ?? null, stIds[lastSeg], stIds[stLen - 1], 1);
        } else {
          let sLo = 0;
          let sHi = stLen - 1;
          while (sLo + 1 < sHi) {
            const sMid = (sLo + sHi) >> 1;
            if (relSecs[off + sMid] <= relNow) sLo = sMid;
            else sHi = sMid;
          }
          const t0 = relSecs[off + sLo];
          const t1 = relSecs[off + sHi];
          fromSt = stIds[sLo];
          toSt = stIds[sHi];

          // Strict station dwell:
          // - Express skipped stations: dwell = 0 (train glides non-stop through station!)
          // - Overtaking/layover stations (stoppingTimes): dwell for full scheduled hold (e.g. 2 min at 常营)
          // - Regular stops: brief platform dwell around exact timetable timestamp
          const segDur = Math.max(1, t1 - t0);
          const skipFrom = pat.skipSet?.has(fromSt) ?? false;
          const skipTo = pat.skipSet?.has(toSt) ?? false;
          const dwellFrom = skipFrom ? 0 : Math.min(10, segDur * 0.11);
          const extraToMin = pat.stoppingTimes?.[toSt] ?? 0;
          const dwellTo = skipTo
            ? 0
            : extraToMin > 0
              ? Math.max(0, Math.min(extraToMin * 60, segDur - 120))
              : Math.min(10, segDur * 0.11);

          const cachedHit = patEdges[sLo] ?? null;
          if (dwellFrom > 0 && relNow - t0 <= dwellFrom) {
            isStopped = true;
            this.sampleCachedSegment(cachedHit, fromSt, toSt, 0);
          } else if (dwellTo > 0 && t1 - relNow <= dwellTo) {
            isStopped = true;
            this.sampleCachedSegment(cachedHit, fromSt, toSt, 1);
          } else {
            const runU = (relNow - (t0 + dwellFrom)) / Math.max(1, segDur - dwellFrom - dwellTo);
            const uClamped = Math.max(0, Math.min(1, runU));
            const smoothU = segmentEase(uClamped, skipFrom, skipTo);
            this.sampleCachedSegment(cachedHit, fromSt, toSt, smoothU);
          }
        }

        const rgb = darkMode ? pc.darkRgb : pc.lightRgb;
        const isHighlighted =
          trackedTripIndex === i || (routeTripIndices !== null && routeTripIndices.has(i));
        let flags = 0;
        if (pat.isShortTurn) flags |= TRAIN_FLAG_SHORT_TURN;
        if (isStopped) flags |= TRAIN_FLAG_STOPPED;
        if (isHighlighted) flags |= TRAIN_FLAG_HIGHLIGHT;
        if (pat.isExpress) flags |= TRAIN_FLAG_EXPRESS;
        if (pat.isThrough) flags |= TRAIN_FLAG_THROUGH;

        const base = count * TRAIN_STRIDE;
        buf[base] = this.outX;
        buf[base + 1] = this.outY;
        buf[base + 2] = this.outAngle;
        buf[base + 3] = rgb[0];
        buf[base + 4] = rgb[1];
        buf[base + 5] = rgb[2];
        buf[base + 6] = flags;
        buf[base + 7] = isHighlighted ? 1.55 : pc.isSuburban ? 1.18 : 1.0;

        ids[count] = i;
        if (pat.trainNo) {
          const idx = this.activeSuburbanLabels.length;
          let slot = this.suburbanLabelPool[idx];
          if (!slot) {
            slot = {
              tripIndex: i,
              trainNo: pat.trainNo,
              x: this.outX,
              y: this.outY,
              colorHex: pc.colorHex,
              darkColorHex: pc.darkColorHex,
            };
            this.suburbanLabelPool.push(slot);
          } else {
            slot.tripIndex = i;
            slot.trainNo = pat.trainNo;
            slot.x = this.outX;
            slot.y = this.outY;
            slot.colorHex = pc.colorHex;
            slot.darkColorHex = pc.darkColorHex;
          }
          this.activeSuburbanLabels.push(slot);
        }
        count++;
      }
    }

    this.activeCount = count;
    return count;
  }

  /**
   * When a tracked loop train (M2 / M10) finishes its current lap at the loop anchor station,
   * seamlessly find the continuing next lap departing right at endSec so tracking never freezes!
   */
  findLoopContinuation(tt: TimetableDataset, tripIndex: number, clockSec: number): number {
    if (tripIndex < 0 || tripIndex >= tt.tripCount) return -1;
    const pat = tt.patterns[tt.tripPatternId[tripIndex]];
    if (!pat.isLoop) return -1;
    const endSec = tt.tripEndSec[tripIndex];
    const startSec = tt.tripStartSec[tripIndex];
    let tNow = clockSec;
    if (tNow < startSec - 600 && tNow + 86400 <= endSec + 600) tNow += 86400;
    if (tNow < endSec - 2) return -1;

    const anchorSt = pat.stationIds[pat.stationIds.length - 1];
    const deps = tt.stationIndex.get(anchorSt)?.get(pat.lineCode)?.get(pat.direction);
    if (!deps || deps.length === 0) return -1;

    let bestTrip = -1;
    let bestScore = Infinity;
    for (const d of deps) {
      if (d.tripIndex === tripIndex) continue;
      const diff = Math.abs(d.departSec - endSec);
      if (diff <= 150) {
        // Prefer continuing loop trip, then exact timestamp match (handles final depot 回库 handoff too!)
        const score = diff + (d.isLoop ? 0 : 15);
        if (score < bestScore) {
          bestScore = score;
          bestTrip = d.tripIndex;
        }
      }
    }
    return bestTrip;
  }

  /** Zero-GC lookup of live world position for a currently rendered trip (used for 120fps wobble-free camera follow) */
  getActiveTrainPos(tripIndex: number, out: { x: number; y: number }): boolean {
    const ids = this.activeTripIds;
    const buf = this.buffer;
    for (let i = 0; i < this.activeCount; i++) {
      if (ids[i] === tripIndex) {
        const base = i * TRAIN_STRIDE;
        out.x = buf[base];
        out.y = buf[base + 1];
        return true;
      }
    }
    return false;
  }

  /** Hit-test nearest active train to world coordinate (for clicking live trains) */
  pickTrain(worldX: number, worldY: number, maxRadiusWorld: number): number {
    let bestTrip = -1;
    let bestD2 = maxRadiusWorld * maxRadiusWorld;
    const buf = this.buffer;
    for (let i = 0; i < this.activeCount; i++) {
      const base = i * TRAIN_STRIDE;
      const dx = buf[base] - worldX;
      const dy = buf[base + 1] - worldY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestTrip = this.activeTripIds[i];
      }
    }
    return bestTrip;
  }

  /** Inspect detailed live state of a specific trip (used for Follow-Train HUD & horizontal timeline axis) */
  getTripDetail(tt: TimetableDataset, tripIndex: number, clockSec: number): ActiveTrainInfo | null {
    if (tripIndex < 0 || tripIndex >= tt.tripCount) return null;
    const startSec = tt.tripStartSec[tripIndex];
    const endSec = tt.tripEndSec[tripIndex];
    let tNow = clockSec;
    if (tNow < startSec - 600 && tNow + 86400 <= endSec + 600) tNow += 86400;

    const pat = tt.patterns[tt.tripPatternId[tripIndex]];
    const stIds = pat.stationIds;
    const off = tt.tripStopOffset[tripIndex];
    const relNow = Math.max(0, Math.min(endSec - startSec, tNow - startSec));

    let sLo = 0;
    let sHi = stIds.length - 1;
    while (sLo + 1 < sHi) {
      const mid = (sLo + sHi) >> 1;
      if (tt.stopRelSec[off + mid] <= relNow) sLo = mid;
      else sHi = mid;
    }
    const t0 = tt.stopRelSec[off + sLo];
    const t1 = tt.stopRelSec[off + sHi];
    const segDur = Math.max(1, t1 - t0);
    const skipSet = pat.skipSet ?? (pat.skipStationIds ? new Set(pat.skipStationIds) : null);
    const skipFrom = skipSet?.has(stIds[sLo]) ?? false;
    const skipTo = skipSet?.has(stIds[sHi]) ?? false;

    const dwellFrom = skipFrom ? 0 : Math.min(10, segDur * 0.11);
    const extraToMin = pat.stoppingTimes?.[stIds[sHi]] ?? 0;
    const dwellTo = skipTo
      ? 0
      : extraToMin > 0
        ? Math.max(0, Math.min(extraToMin * 60, segDur - 120))
        : Math.min(10, segDur * 0.11);

    let isStopped = false;
    let u = 0;
    let layoverStationId: number | undefined;
    let layoverMinutes: number | undefined;
    let layoverDepartSec: number | undefined;
    const segLineCode =
      pat.isThrough && pat.throughSplitIdx !== undefined && pat.throughLineCode && sLo >= pat.throughSplitIdx
        ? pat.throughLineCode
        : pat.lineCode;
    if (dwellFrom > 0 && relNow - t0 <= dwellFrom) {
      isStopped = true;
      u = 0;
      const fromExtra = pat.stoppingTimes?.[stIds[sLo]] ?? 0;
      if (fromExtra > 0) {
        layoverStationId = stIds[sLo];
        layoverMinutes = fromExtra;
        layoverDepartSec = startSec + t0;
      }
      this.sampleSegment(segLineCode, stIds[sLo], stIds[sHi], 0);
    } else if (dwellTo > 0 && t1 - relNow <= dwellTo) {
      isStopped = true;
      u = 1;
      if (extraToMin > 0) {
        layoverStationId = stIds[sHi];
        layoverMinutes = extraToMin;
        layoverDepartSec = startSec + t1;
      }
      this.sampleSegment(segLineCode, stIds[sLo], stIds[sHi], 1);
    } else {
      u = Math.max(0, Math.min(1, (relNow - (t0 + dwellFrom)) / Math.max(1, segDur - dwellFrom - dwellTo)));
      const smoothU = segmentEase(u, skipFrom, skipTo);
      this.sampleSegment(segLineCode, stIds[sLo], stIds[sHi], smoothU);
    }

    // Determine if currently passing/approaching a skipped express station (越行!)
    let isPassingSkipped = false;
    let passingStationId: number | undefined;
    if (skipTo && u >= 0.25) {
      isPassingSkipped = true;
      passingStationId = stIds[sHi];
    } else if (skipFrom && u < 0.35) {
      isPassingSkipped = true;
      passingStationId = stIds[sLo];
    } else if (skipTo) {
      isPassingSkipped = true;
      passingStationId = stIds[sHi];
    }

    // Find next actual stopping station (not skipped!)
    let nextStopIdx = sHi;
    while (nextStopIdx < stIds.length - 1 && (skipSet?.has(stIds[nextStopIdx]) ?? false)) {
      nextStopIdx++;
    }
    const nextStoppingStationId = stIds[nextStopIdx];
    const nextStopLayoverSec = (pat.stoppingTimes?.[nextStoppingStationId] ?? 0) * 60;
    const nextStoppingArrivalSec = startSec + tt.stopRelSec[off + nextStopIdx] - nextStopLayoverSec;

    // Build full stop list for horizontal M3 / .ai tracking timeline
    const stops: TrainStopScheduleItem[] = [];
    let remainingStopsCount = 0;
    for (let k = 0; k < stIds.length; k++) {
      const sid = stIds[k];
      const relK = tt.stopRelSec[off + k];
      const prevRel = k > 0 ? tt.stopRelSec[off + k - 1] : relK;
      const skipped = skipSet?.has(sid) ?? false;
      const layoverMin = pat.stoppingTimes?.[sid] ?? 0;
      const departSec = startSec + relK;
      const arrivalSec = layoverMin > 0 ? Math.max(startSec + prevRel + 60, departSec - layoverMin * 60) : departSec;
      const passed = k < sLo || (k === sLo && !isStopped) || (k === sHi && isStopped && u >= 0.99);
      if (!passed && !skipped) remainingStopsCount++;
      stops.push({
        stationId: sid,
        arrivalSec,
        departSec,
        isSkipped: skipped,
        layoverMin,
        segMinFromPrev: k > 0 ? Math.max(1, Math.round((arrivalSec - (startSec + prevRel)) / 60)) : 0,
        passed,
      });
    }

    const nextStopActualArrSec = extraToMin > 0 ? startSec + t1 - dwellTo : startSec + t1;

    const bodyColorLineCode =
      pat.isThrough && (pat.lineCode === 'M25' || pat.throughLineCode === 'M25')
        ? 'M25'
        : pat.lineCode;

    return {
      tripIndex,
      lineCode: bodyColorLineCode,
      direction: pat.direction,
      planName: pat.planName,
      trainNo: pat.trainNo,
      isShortTurn: pat.isShortTurn,
      isExpress: pat.isExpress,
      isLoop: pat.isLoop,
      isThrough: Boolean(pat.isThrough),
      terminusStationId: pat.terminusStationId,
      fromStationId: stIds[sLo],
      toStationId: stIds[sHi],
      x: this.outX,
      y: this.outY,
      isStopped,
      nextArrivalSec: nextStopActualArrSec,
      isPassingSkipped,
      passingStationId,
      nextStoppingStationId,
      nextStoppingArrivalSec,
      layoverStationId,
      layoverMinutes,
      layoverDepartSec,
      remainingStopsCount,
      etaTerminusSec: endSec,
      currentStopIndex: sLo,
      segmentProgress: u,
      stops,
    };
  }
}
