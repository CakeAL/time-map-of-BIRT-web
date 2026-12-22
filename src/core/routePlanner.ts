import type {
  NetworkData,
  RouteLegSummary,
  RoutePlan,
  RouteSegmentDetail,
  TimetableDataset,
} from './types';

interface AdjEdge {
  edgeId: number;
  lineCode: string;
  toStationId: number;
  durationSec: number;
  distanceMeters: number;
}

interface TransferAdj {
  toStationId: number;
  fromLine: string;
  toLine: string;
  walkSec: number;
  distanceM: number;
  isLong: boolean;
  isVirtual: boolean;
}

/**
 * Pure TypeScript + TypedArray Beijing Rail Route Planner
 * - Computes Top-K diverse routes (fastest, fewest transfers, least long-walk)
 * - Uses real Beijing-Subway-Tools directional transfers & physical edge distances
 * - When a TimetableDataset is available, snaps each ride leg to the exact next real train
 *   (strictly respecting short-turn 区间车 termini so you never board a train that terminates early!)
 */
export class RoutePlanner {
  private readonly rideAdj: AdjEdge[][];
  private readonly transferLookup = new Map<string, TransferAdj>();
  private readonly virtualAdj: Map<number, TransferAdj[]> = new Map();

  constructor(net: NetworkData) {
    this.rideAdj = Array.from({ length: net.stations.length }, () => []);

    for (const e of net.edges) {
      this.rideAdj[e.fromStationId].push({
        edgeId: e.id,
        lineCode: e.lineCode,
        toStationId: e.toStationId,
        durationSec: e.nominalDurationSec,
        distanceMeters: e.distanceMeters,
      });
      this.rideAdj[e.toStationId].push({
        edgeId: e.id,
        lineCode: e.lineCode,
        toStationId: e.fromStationId,
        durationSec: e.nominalDurationSec,
        distanceMeters: e.distanceMeters,
      });
    }

    for (const tr of net.transfers) {
      const toSt = tr.toStationId ?? tr.stationId;
      const entry: TransferAdj = {
        toStationId: toSt,
        fromLine: tr.fromLine,
        toLine: tr.toLine,
        walkSec: tr.walkSec,
        distanceM: tr.distanceM,
        isLong: tr.isLong,
        isVirtual: tr.isVirtual,
      };
      if (tr.isVirtual) {
        const list = this.virtualAdj.get(tr.stationId) ?? [];
        list.push(entry);
        this.virtualAdj.set(tr.stationId, list);
      } else {
        this.transferLookup.set(`${tr.stationId}|${tr.fromLine}|${tr.toLine}`, entry);
      }
    }
  }

  private getTransfer(stationId: number, fromLine: string, toLine: string): TransferAdj {
    const exact = this.transferLookup.get(`${stationId}|${fromLine}|${toLine}`);
    if (exact) return exact;
    // Reasonable default for station-line pairs without explicit override
    const isSuburban = fromLine.startsWith('SR_') || toLine.startsWith('SR_');
    return {
      toStationId: stationId,
      fromLine,
      toLine,
      walkSec: isSuburban ? 480 : 180,
      distanceM: isSuburban ? 320 : 110,
      isLong: isSuburban,
      isVirtual: isSuburban,
    };
  }

  /**
   * Run state-space Dijkstra over (stationId, currentLineCode) with configurable penalties
   * to generate fastest, fewest-transfer, and avoid-long-transfer alternatives.
   */
  private runSingleSearch(
    originId: number,
    destId: number,
    transferPenaltySec: number,
    longTransferMultiplier: number,
    penalizedEdges: Set<number> | null,
    tag: string,
    tt: TimetableDataset | null,
    departClockSec: number,
  ): RoutePlan | null {
    if (originId === destId) return null;

    // Encode state key as `${stationId}|${lineCode}`
    const dist = new Map<string, number>();
    const prev = new Map<
      string,
      {
        prevKey: string | null;
        seg: RouteSegmentDetail | null;
      }
    >();

    // Simple binary min-heap for O(E log V) speed (< 1.5 ms on 446 stations)
    const heapKey: string[] = [];
    const heapVal: number[] = [];
    const push = (k: string, v: number) => {
      let i = heapKey.length;
      heapKey.push(k);
      heapVal.push(v);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapVal[p] <= heapVal[i]) break;
        [heapKey[p], heapKey[i]] = [heapKey[i], heapKey[p]];
        [heapVal[p], heapVal[i]] = [heapVal[i], heapVal[p]];
        i = p;
      }
    };
    const pop = (): [string, number] => {
      const k = heapKey[0];
      const v = heapVal[0];
      const lk = heapKey.pop()!;
      const lv = heapVal.pop()!;
      if (heapKey.length > 0) {
        heapKey[0] = lk;
        heapVal[0] = lv;
        let i = 0;
        const n = heapKey.length;
        while (true) {
          let s = i;
          const l = i * 2 + 1;
          const r = l + 1;
          if (l < n && heapVal[l] < heapVal[s]) s = l;
          if (r < n && heapVal[r] < heapVal[s]) s = r;
          if (s === i) break;
          [heapKey[i], heapKey[s]] = [heapKey[s], heapKey[i]];
          [heapVal[i], heapVal[s]] = [heapVal[s], heapVal[i]];
          i = s;
        }
      }
      return [k, v];
    };

    const startKey = `${originId}|__START__`;
    dist.set(startKey, 0);
    prev.set(startKey, { prevKey: null, seg: null });
    push(startKey, 0);

    let bestGoalKey: string | null = null;
    let bestGoalCost = Infinity;

    while (heapKey.length > 0) {
      const [uKey, uCost] = pop();
      if (uCost > (dist.get(uKey) ?? Infinity)) continue;
      if (uCost >= bestGoalCost) break;

      const sep = uKey.indexOf('|');
      const uSt = Number(uKey.slice(0, sep));
      const uLine = uKey.slice(sep + 1);

      if (uSt === destId && uLine !== '__START__') {
        bestGoalKey = uKey;
        bestGoalCost = uCost;
        break;
      }

      // 1. Ride edges from uSt
      const adj = this.rideAdj[uSt];
      for (let i = 0; i < adj.length; i++) {
        const e = adj[i];
        let stepCost = e.durationSec;
        if (penalizedEdges?.has(e.edgeId)) stepCost *= 1.45;

        let transferSeg: RouteSegmentDetail | null = null;
        if (uLine !== '__START__' && uLine !== e.lineCode) {
          const tr = this.getTransfer(uSt, uLine, e.lineCode);
          const waitEst = e.lineCode.startsWith('SR_') ? 600 : 120;
          const trPenalty =
            tr.walkSec * (tr.isLong ? longTransferMultiplier : 1) +
            waitEst +
            transferPenaltySec;
          stepCost += trPenalty;
          transferSeg = {
            kind: 'transfer',
            lineCode: uLine,
            toLineCode: e.lineCode,
            fromStationId: uSt,
            toStationId: uSt,
            durationSec: tr.walkSec,
            waitSec: waitEst,
            distanceMeters: tr.distanceM,
            isLongTransfer: tr.isLong,
            isVirtualTransfer: tr.isVirtual,
          };
        } else if (uLine === '__START__') {
          // Initial platform wait estimate
          stepCost += e.lineCode.startsWith('SR_') ? 480 : 90;
        }

        const vKey = `${e.toStationId}|${e.lineCode}`;
        const nCost = uCost + stepCost;
        if (nCost < (dist.get(vKey) ?? Infinity)) {
          dist.set(vKey, nCost);
          if (transferSeg) {
            const midKey = `${uSt}|XFER|${uLine}->${e.lineCode}`;
            prev.set(midKey, { prevKey: uKey, seg: transferSeg });
            prev.set(vKey, {
              prevKey: midKey,
              seg: {
                kind: 'ride',
                lineCode: e.lineCode,
                fromStationId: uSt,
                toStationId: e.toStationId,
                edgeId: e.edgeId,
                durationSec: e.durationSec,
                distanceMeters: e.distanceMeters,
              },
            });
          } else {
            prev.set(vKey, {
              prevKey: uKey,
              seg: {
                kind: 'ride',
                lineCode: e.lineCode,
                fromStationId: uSt,
                toStationId: e.toStationId,
                edgeId: e.edgeId,
                durationSec: e.durationSec,
                distanceMeters: e.distanceMeters,
              },
            });
          }
          push(vKey, nCost);
        }
      }

      // 2. Out-of-station virtual transfers from uSt
      const vList = this.virtualAdj.get(uSt);
      if (vList && uLine !== '__START__') {
        for (const tr of vList) {
          if (tr.fromLine !== uLine) continue;
          const vKey = `${tr.toStationId}|${tr.toLine}`;
          const nCost = uCost + tr.walkSec * longTransferMultiplier + transferPenaltySec + 180;
          if (nCost < (dist.get(vKey) ?? Infinity)) {
            dist.set(vKey, nCost);
            prev.set(vKey, {
              prevKey: uKey,
              seg: {
                kind: 'transfer',
                lineCode: tr.fromLine,
                toLineCode: tr.toLine,
                fromStationId: uSt,
                toStationId: tr.toStationId,
                durationSec: tr.walkSec,
                waitSec: 180,
                distanceMeters: tr.distanceM,
                isLongTransfer: true,
                isVirtualTransfer: true,
              },
            });
            push(vKey, nCost);
          }
        }
      }
    }

    if (!bestGoalKey) return null;

    // Backtrack segments
    const segments: RouteSegmentDetail[] = [];
    let cur: string | null = bestGoalKey;
    while (cur) {
      const node = prev.get(cur);
      if (!node) break;
      if (node.seg) segments.push({ ...node.seg });
      cur = node.prevKey;
    }
    segments.reverse();

    // Group consecutive ride segments into legs & snap to real Timetable trips when available
    return this.finalizePlan(originId, destId, segments, tag, tt, departClockSec);
  }

  private finalizePlan(
    originId: number,
    destId: number,
    segments: RouteSegmentDetail[],
    tag: string,
    tt: TimetableDataset | null,
    departClockSec: number,
  ): RoutePlan {
    const legs: RouteLegSummary[] = [];
    const edgeIds = new Set<number>();
    const stationIds = new Set<number>([originId, destId]);
    const tripIndices = new Set<number>();

    let curClock = departClockSec;
    let totalDurationSec = 0;
    let totalDistanceMeters = 0;
    let transferCount = 0;

    let i = 0;
    while (i < segments.length) {
      const seg = segments[i];
      if (seg.kind === 'transfer') {
        transferCount++;
        totalDurationSec += seg.durationSec;
        totalDistanceMeters += seg.distanceMeters;
        curClock += seg.durationSec;
        stationIds.add(seg.fromStationId);
        stationIds.add(seg.toStationId);
        i++;
        continue;
      }

      // Collect contiguous ride segments on the same line
      const lineCode = seg.lineCode;
      const rideSegs: RouteSegmentDetail[] = [];
      while (i < segments.length && segments[i].kind === 'ride' && segments[i].lineCode === lineCode) {
        rideSegs.push(segments[i]);
        i++;
      }

      const legFrom = rideSegs[0].fromStationId;
      const legTo = rideSegs[rideSegs.length - 1].toStationId;
      const legStops = [legFrom, ...rideSegs.map((s) => s.toStationId)];
      let legDist = 0;
      let legNomDur = 0;
      for (const rs of rideSegs) {
        if (rs.edgeId !== undefined) edgeIds.add(rs.edgeId);
        stationIds.add(rs.fromStationId);
        stationIds.add(rs.toStationId);
        legDist += rs.distanceMeters;
        legNomDur += rs.durationSec;
      }

      // Attempt exact real-timetable trip binding (checking short-turn terminus!)
      let matchedTrip: {
        tripIndex: number;
        direction: string;
        departSec: number;
        arriveSec: number;
        waitSec: number;
        isShortTurn: boolean;
        terminusStationId: number;
      } | null = null;

      if (tt) {
        matchedTrip = this.findNextConnectingTrip(tt, lineCode, legStops, curClock);
      }

      if (matchedTrip) {
        tripIndices.add(matchedTrip.tripIndex);
        const rideDur = Math.max(60, matchedTrip.arriveSec - matchedTrip.departSec);
        // Scale individual segment durations to sum to actual timetable ride time
        const scale = legNomDur > 0 ? rideDur / legNomDur : 1;
        let segCursor = matchedTrip.departSec;
        for (const rs of rideSegs) {
          rs.durationSec = Math.max(45, Math.round(rs.durationSec * scale));
          rs.tripIndex = matchedTrip.tripIndex;
          rs.departSec = segCursor;
          rs.arriveSec = segCursor + rs.durationSec;
          rs.isShortTurn = matchedTrip.isShortTurn;
          rs.terminusStationId = matchedTrip.terminusStationId;
          segCursor = rs.arriveSec;
        }
        legs.push({
          lineCode,
          direction: matchedTrip.direction,
          fromStationId: legFrom,
          toStationId: legTo,
          stopCount: rideSegs.length,
          durationSec: rideDur,
          waitSec: matchedTrip.waitSec,
          distanceMeters: legDist,
          tripIndex: matchedTrip.tripIndex,
          departSec: matchedTrip.departSec,
          arriveSec: matchedTrip.arriveSec,
          isShortTurn: matchedTrip.isShortTurn,
          terminusStationId: matchedTrip.terminusStationId,
        });
        totalDurationSec += matchedTrip.waitSec + rideDur;
        curClock = matchedTrip.arriveSec;
      } else {
        const waitSec = lineCode.startsWith('SR_') ? 600 : 120;
        legs.push({
          lineCode,
          fromStationId: legFrom,
          toStationId: legTo,
          stopCount: rideSegs.length,
          durationSec: legNomDur,
          waitSec,
          distanceMeters: legDist,
        });
        totalDurationSec += waitSec + legNomDur;
        curClock += waitSec + legNomDur;
      }
      totalDistanceMeters += legDist;
    }

    const sig = legs.map((l) => `${l.lineCode}:${l.fromStationId}-${l.toStationId}`).join('|');
    return {
      id: `${sig}@${tag}`,
      tag,
      originId,
      destinationId: destId,
      totalDurationSec,
      totalDistanceMeters,
      transferCount,
      segments,
      legs,
      edgeIds,
      stationIds,
      tripIndices,
    };
  }

  /**
   * Finds the earliest real timetable trip on `lineCode` departing `legStops[0]` at >= `readyClockSec`
   * that actually reaches `legStops[last]` (automatically filtering out short-turn 区间车 that stop early!).
   */
  private findNextConnectingTrip(
    tt: TimetableDataset,
    lineCode: string,
    legStops: number[],
    readyClockSec: number,
  ): {
    tripIndex: number;
    direction: string;
    departSec: number;
    arriveSec: number;
    waitSec: number;
    isShortTurn: boolean;
    terminusStationId: number;
  } | null {
    const boardSt = legStops[0];
    const nextSt = legStops[1];
    const alightSt = legStops[legStops.length - 1];
    const byDir = tt.stationIndex.get(boardSt)?.get(lineCode);
    if (!byDir) return null;

    let best: {
      tripIndex: number;
      direction: string;
      departSec: number;
      arriveSec: number;
      waitSec: number;
      isShortTurn: boolean;
      terminusStationId: number;
    } | null = null;

    for (const [dir, deps] of byDir.entries()) {
      // Binary search first departure >= readyClockSec
      let lo = 0;
      let hi = deps.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (deps[mid].departSec < readyClockSec) lo = mid + 1;
        else hi = mid;
      }

      // Check up to 16 upcoming departures in this direction
      for (let k = lo; k < Math.min(deps.length, lo + 16); k++) {
        const dep = deps[k];
        const pat = tt.patterns[dep.patternId];
        const stIds = pat.stationIds;
        const boardIdx = stIds.indexOf(boardSt);
        if (boardIdx < 0 || boardIdx + 1 >= stIds.length) continue;

        // Verify direction matches (either immediate next stop or alightSt appears strictly after boardIdx)
        const alightIdx = stIds.indexOf(alightSt, boardIdx + 1);
        if (alightIdx < 0) continue;
        // On loop lines, ensure we travel the shorter intended direction (matching legStops[1])
        if (pat.isLoop && stIds[boardIdx + 1] !== nextSt && alightIdx - boardIdx > legStops.length + 3) {
          continue;
        }

        const off = tt.tripStopOffset[dep.tripIndex];
        const startSec = tt.tripStartSec[dep.tripIndex];
        const departSec = startSec + tt.stopRelSec[off + boardIdx];
        const arriveSec = startSec + tt.stopRelSec[off + alightIdx];
        const waitSec = Math.max(0, departSec - readyClockSec);
        if (waitSec > 3600) break;

        if (!best || arriveSec < best.arriveSec) {
          best = {
            tripIndex: dep.tripIndex,
            direction: dir,
            departSec,
            arriveSec,
            waitSec,
            isShortTurn: pat.isShortTurn,
            terminusStationId: pat.terminusStationId,
          };
        }
        break; // Earliest valid trip in this direction found
      }
    }

    return best;
  }

  /** Compute up to 3–4 distinct recommended routes (Fastest / Fewest Transfers / Less Walking / Alt) */
  planRoutes(
    originId: number,
    destId: number,
    tt: TimetableDataset | null,
    departClockSec: number,
  ): RoutePlan[] {
    const candidates: RoutePlan[] = [];
    const seenSigs = new Set<string>();

    const tryAdd = (plan: RoutePlan | null) => {
      if (!plan) return;
      const sig = plan.legs.map((l) => `${l.lineCode}:${l.fromStationId}-${l.toStationId}`).join('|');
      if (seenSigs.has(sig)) return;
      seenSigs.add(sig);
      candidates.push(plan);
    };

    // 1. Fastest route (default)
    const fastest = this.runSingleSearch(originId, destId, 60, 1.0, null, '时间最短', tt, departClockSec);
    tryAdd(fastest);

    // 2. Fewest transfers
    const fewXfer = this.runSingleSearch(originId, destId, 540, 1.2, null, '少换乘', tt, departClockSec);
    tryAdd(fewXfer);

    // 3. Avoid long-distance walking transfers
    const lessWalk = this.runSingleSearch(originId, destId, 120, 2.6, null, '少步行换乘', tt, departClockSec);
    tryAdd(lessWalk);

    // 4. Alternative corridor (penalize edges from fastest route)
    if (fastest) {
      const alt = this.runSingleSearch(
        originId,
        destId,
        90,
        1.1,
        fastest.edgeIds,
        '备选方案',
        tt,
        departClockSec,
      );
      if (alt && alt.totalDurationSec <= fastest.totalDurationSec * 1.45) {
        tryAdd(alt);
      }
    }

    candidates.sort((a, b) => a.totalDurationSec - b.totalDurationSec);
    if (candidates.length > 0) candidates[0].tag = '时间最短';
    return candidates.slice(0, 4);
  }
}
