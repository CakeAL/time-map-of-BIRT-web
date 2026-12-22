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

export interface ActiveTrainInfo {
  tripIndex: number;
  lineCode: string;
  direction: string;
  planName: string;
  isShortTurn: boolean;
  isExpress: boolean;
  terminusStationId: number;
  fromStationId: number;
  toStationId: number;
  x: number;
  y: number;
  isStopped: boolean;
  nextArrivalSec: number;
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
 * Zero-GC SOA real-time train simulator.
 * Strictly parks trains at station coordinates when virtual clock matches timetable arrival/departure.
 */
export class TrainSimulator {
  readonly buffer = new Float32Array(MAX_RENDER_TRAINS * TRAIN_STRIDE);
  readonly activeTripIds = new Int32Array(MAX_RENDER_TRAINS);
  activeCount = 0;

  private readonly stationX: Float32Array;
  private readonly stationY: Float32Array;
  private readonly lineLightRgb = new Map<string, [number, number, number]>();
  private readonly lineDarkRgb = new Map<string, [number, number, number]>();
  private readonly edgeLookup: Map<string, { geom: EdgeRuntimeGeom; reversed: boolean }>;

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
    }
  }

  private sampleSegment(
    lineCode: string,
    fromId: number,
    toId: number,
    progress01: number,
  ): void {
    const hit = this.edgeLookup.get(`${lineCode}|${fromId}|${toId}`);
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
  ): number {
    const patterns = tt.patterns;
    const starts = tt.tripStartSec;
    const ends = tt.tripEndSec;
    const patIds = tt.tripPatternId;
    const stopOffs = tt.tripStopOffset;
    const relSecs = tt.stopRelSec;
    const tripCount = tt.tripCount;
    const buf = this.buffer;
    const ids = this.activeTripIds;
    const rgbMap = darkMode ? this.lineDarkRgb : this.lineLightRgb;

    let count = 0;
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
        if (endSec + dwellHalfSec < tNow) continue;

        const pat = patterns[patIds[i]];
        if (!showSuburban && pat.lineCode.startsWith('SR_')) continue;

        const stIds = pat.stationIds;
        const stLen = stIds.length;
        const off = stopOffs[i];

        // Locate segment via binary search in stopRelSec
        const relNow = tNow - startSec;
        let isStopped = false;
        let fromSt = stIds[0];
        let toSt = stIds[1];

        if (relNow <= 0) {
          isStopped = true;
          this.sampleSegment(pat.lineCode, stIds[0], stIds[1], 0);
        } else if (relNow >= relSecs[off + stLen - 1]) {
          isStopped = true;
          this.sampleSegment(pat.lineCode, stIds[stLen - 2], stIds[stLen - 1], 1);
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
          const skipFrom = pat.skipStationIds?.includes(fromSt) ?? false;
          const skipTo = pat.skipStationIds?.includes(toSt) ?? false;
          const dwellFrom = skipFrom ? 0 : Math.min(10, segDur * 0.11);
          const extraToMin = pat.stoppingTimes?.[toSt] ?? 0;
          const dwellTo = skipTo
            ? 0
            : extraToMin > 0
              ? Math.min(extraToMin * 60, segDur * 0.72)
              : Math.min(10, segDur * 0.11);

          if (dwellFrom > 0 && relNow - t0 <= dwellFrom) {
            isStopped = true;
            this.sampleSegment(pat.lineCode, fromSt, toSt, 0);
          } else if (dwellTo > 0 && t1 - relNow <= dwellTo) {
            isStopped = true;
            this.sampleSegment(pat.lineCode, fromSt, toSt, 1);
          } else {
            const runU = (relNow - (t0 + dwellFrom)) / Math.max(1, segDur - dwellFrom - dwellTo);
            const uClamped = Math.max(0, Math.min(1, runU));
            const smoothU = skipFrom && skipTo ? uClamped : easeInOutCubic(uClamped);
            this.sampleSegment(pat.lineCode, fromSt, toSt, smoothU);
          }
        }

        const rgb = rgbMap.get(pat.lineCode) ?? [0.2, 0.4, 0.8];
        const isHighlighted =
          trackedTripIndex === i || (routeTripIndices !== null && routeTripIndices.has(i));
        let flags = 0;
        if (pat.isShortTurn) flags |= TRAIN_FLAG_SHORT_TURN;
        if (isStopped) flags |= TRAIN_FLAG_STOPPED;
        if (isHighlighted) flags |= TRAIN_FLAG_HIGHLIGHT;
        if (pat.isExpress) flags |= TRAIN_FLAG_EXPRESS;

        const base = count * TRAIN_STRIDE;
        buf[base] = this.outX;
        buf[base + 1] = this.outY;
        buf[base + 2] = this.outAngle;
        buf[base + 3] = rgb[0];
        buf[base + 4] = rgb[1];
        buf[base + 5] = rgb[2];
        buf[base + 6] = flags;
        buf[base + 7] = isHighlighted ? 1.55 : pat.lineCode.startsWith('SR_') ? 1.18 : 1.0;

        ids[count] = i;
        count++;
      }
    }

    this.activeCount = count;
    return count;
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

  /** Inspect detailed live state of a specific trip (used for Follow-Train HUD & inspection) */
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
    const u = t1 > t0 ? Math.max(0, Math.min(1, (relNow - t0) / (t1 - t0))) : 0;
    this.sampleSegment(pat.lineCode, stIds[sLo], stIds[sHi], easeInOutCubic(u));

    return {
      tripIndex,
      lineCode: pat.lineCode,
      direction: pat.direction,
      planName: pat.planName,
      isShortTurn: pat.isShortTurn,
      isExpress: pat.isExpress,
      terminusStationId: pat.terminusStationId,
      fromStationId: stIds[sLo],
      toStationId: stIds[sHi],
      x: this.outX,
      y: this.outY,
      isStopped: u < 0.08 || u > 0.92,
      nextArrivalSec: startSec + t1,
    };
  }
}
