import { calculateRouteFare } from './fareCalculator';
import type {
  NetworkData,
  RouteLegStopStep,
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
  displayMin: number;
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
  isEstimated?: boolean;
}

/**
 * Pure TypeScript + TypedArray Beijing Rail Route Planner
 * - Computes Top-K diverse routes (fastest, fewest transfers, least long-walk)
 * - Uses real Beijing-Subway-Tools directional transfers & physical edge distances
 * - When a TimetableDataset is available, snaps each ride leg to the exact next real train
 *   (strictly respecting short-turn 区间车 termini so you never board a train that terminates early!)
 */
export class RoutePlanner {
  private readonly net: NetworkData;
  private readonly rideAdj: AdjEdge[][];
  private readonly edgeDisplayMin: Int16Array;
  private readonly transferLookup = new Map<string, TransferAdj>();
  private readonly virtualAdj: Map<number, TransferAdj[]> = new Map();

  constructor(net: NetworkData) {
    this.net = net;
    this.rideAdj = Array.from({ length: net.stations.length }, () => []);
    this.edgeDisplayMin = new Int16Array(net.edges.length);

    for (const e of net.edges) {
      this.edgeDisplayMin[e.id] = e.displayMin || Math.max(1, Math.round(e.nominalDurationSec / 60));
      this.rideAdj[e.fromStationId].push({
        edgeId: e.id,
        lineCode: e.lineCode,
        toStationId: e.toStationId,
        durationSec: e.nominalDurationSec,
        displayMin: this.edgeDisplayMin[e.id],
        distanceMeters: e.distanceMeters,
      });
      this.rideAdj[e.toStationId].push({
        edgeId: e.id,
        lineCode: e.lineCode,
        toStationId: e.fromStationId,
        durationSec: e.nominalDurationSec,
        displayMin: this.edgeDisplayMin[e.id],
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
      if (tr.isVirtual && toSt !== tr.stationId) {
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
    // Reasonable estimate for station-line pairs not in Beijing-Subway-Tools 104-hub table
    // Mark isEstimated=true and distanceM=0 so UI never displays fabricated meter numbers!
    const isSuburban = fromLine.startsWith('SR_') || toLine.startsWith('SR_');
    return {
      toStationId: stationId,
      fromLine,
      toLine,
      walkSec: isSuburban ? 480 : 180,
      distanceM: 0,
      isLong: isSuburban,
      isVirtual: isSuburban,
      isEstimated: true,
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
            isEstimatedTransfer: tr.isEstimated,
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

      // 2. Out-of-station virtual transfers from uSt (ALLOWED directly from __START__ too!
      // Fixes 太平桥 -> 复兴门 bug so users can walk directly without riding a dummy 2-stop detour!)
      const vList = this.virtualAdj.get(uSt);
      if (vList) {
        const seenWalkTargets = new Set<string>();
        for (const tr of vList) {
          if (uLine !== '__START__' && tr.fromLine !== uLine) continue;
          const isDirectStartWalk = uLine === '__START__';
          const vKey =
            isDirectStartWalk && tr.toStationId === destId
              ? `${tr.toStationId}|__WALK__`
              : `${tr.toStationId}|${tr.toLine}`;
          if (seenWalkTargets.has(vKey)) continue;
          seenWalkTargets.add(vKey);

          const walkCost = isDirectStartWalk
            ? tr.walkSec * (tr.toStationId === destId ? 1.0 : longTransferMultiplier)
            : tr.walkSec * longTransferMultiplier + transferPenaltySec + 180;
          const nCost = uCost + walkCost;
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
                waitSec: isDirectStartWalk && tr.toStationId === destId ? 0 : 180,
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
    let totalWaitSec = 0;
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
      let legAiDurSec = 0;
      for (const rs of rideSegs) {
        if (rs.edgeId !== undefined) edgeIds.add(rs.edgeId);
        stationIds.add(rs.fromStationId);
        stationIds.add(rs.toStationId);
        legDist += rs.distanceMeters;
        // Always sum the exact BJMINI.ai displayed minutes so map quatrefoils, expanded stop list,
        // leg header, and route total are 100% arithmetically consistent!
        const segMin =
          rs.edgeId !== undefined
            ? this.edgeDisplayMin[rs.edgeId]
            : Math.max(1, Math.round(rs.durationSec / 60));
        rs.durationSec = segMin * 60;
        legAiDurSec += rs.durationSec;
      }

      // Attempt exact real-timetable trip binding (checking short-turn terminus!)
      let matchedTrip: {
        tripIndex: number;
        direction: string;
        departSec: number;
        arriveSec: number;
        waitSec: number;
        isShortTurn: boolean;
        isExpress: boolean;
        trainNo?: string;
        terminusStationId: number;
      } | null = null;

      if (tt) {
        matchedTrip = this.findNextConnectingTrip(tt, lineCode, legStops, curClock);
      }

      if (matchedTrip) {
        tripIndices.add(matchedTrip.tripIndex);
        let segCursor = matchedTrip.departSec;
        const stops: RouteLegStopStep[] = [
          { stationId: legFrom, intervalMin: 0, arrivalSec: matchedTrip.departSec },
        ];
        for (const rs of rideSegs) {
          const intervalMin = Math.max(1, Math.round(rs.durationSec / 60));
          rs.tripIndex = matchedTrip.tripIndex;
          rs.departSec = segCursor;
          rs.arriveSec = segCursor + rs.durationSec;
          rs.isShortTurn = matchedTrip.isShortTurn;
          rs.terminusStationId = matchedTrip.terminusStationId;
          segCursor = rs.arriveSec;
          stops.push({
            stationId: rs.toStationId,
            edgeId: rs.edgeId,
            intervalMin,
            arrivalSec: rs.arriveSec,
          });
        }
        legs.push({
          lineCode,
          direction: matchedTrip.direction,
          fromStationId: legFrom,
          toStationId: legTo,
          stopCount: rideSegs.length,
          durationSec: legAiDurSec,
          waitSec: matchedTrip.waitSec,
          distanceMeters: legDist,
          tripIndex: matchedTrip.tripIndex,
          departSec: matchedTrip.departSec,
          arriveSec: matchedTrip.arriveSec,
          isShortTurn: matchedTrip.isShortTurn,
          isExpress: matchedTrip.isExpress,
          trainNo: matchedTrip.trainNo,
          terminusStationId: matchedTrip.terminusStationId,
          stops,
        });
        totalDurationSec += legAiDurSec;
        totalWaitSec += matchedTrip.waitSec;
        curClock = matchedTrip.arriveSec;
      } else {
        const waitSec = 0;
        const stops: RouteLegStopStep[] = [{ stationId: legFrom, intervalMin: 0 }];
        for (const rs of rideSegs) {
          stops.push({
            stationId: rs.toStationId,
            edgeId: rs.edgeId,
            intervalMin: Math.max(1, Math.round(rs.durationSec / 60)),
          });
        }
        legs.push({
          lineCode,
          fromStationId: legFrom,
          toStationId: legTo,
          stopCount: rideSegs.length,
          durationSec: legAiDurSec,
          waitSec,
          distanceMeters: legDist,
          stops,
        });
        totalDurationSec += legAiDurSec;
        curClock += legAiDurSec;
      }
      totalDistanceMeters += legDist;
    }

    const isWalkOnly = legs.length === 0 && segments.length > 0;
    if (isWalkOnly) transferCount = 0;
    const { fareYuan, fareParts } = calculateRouteFare(this.net, legs);
    const sig = isWalkOnly
      ? `WALK:${originId}-${destId}`
      : legs.map((l) => `${l.lineCode}:${l.fromStationId}-${l.toStationId}`).join('|');
    return {
      id: `${sig}@${tag}`,
      tag: isWalkOnly ? '步行直达' : tag,
      originId,
      destinationId: destId,
      totalDurationSec,
      totalWaitSec,
      totalDistanceMeters,
      transferCount,
      fareYuan,
      fareParts,
      isWalkOnly,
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
    isExpress: boolean;
    trainNo?: string;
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
      isExpress: boolean;
      trainNo?: string;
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

      // Check up to 24 upcoming departures in this direction
      for (let k = lo; k < Math.min(deps.length, lo + 24); k++) {
        const dep = deps[k];
        // Never board a loop-line depot-return arrival entry (clearing passengers at depot!)
        if (dep.isTerminusOnly) continue;
        const pat = tt.patterns[dep.patternId];
        const stIds = pat.stationIds;
        const boardIdx = stIds.indexOf(boardSt);
        if (boardIdx < 0 || boardIdx + 1 >= stIds.length) continue;

        // Skip express trains that do NOT stop at alightSt!
        if (pat.skipSet?.has(alightSt) || pat.skipStationIds?.includes(alightSt)) continue;

        // Ensure the trip departs in the intended direction (guards against wrong-way short-turn
        // trips on loop lines and wrong-way loop paths!)
        if (!pat.isExpress && stIds[boardIdx + 1] !== nextSt) continue;

        const off = tt.tripStopOffset[dep.tripIndex];
        const startSec = tt.tripStartSec[dep.tripIndex];
        const departSec = startSec + tt.stopRelSec[off + boardIdx];
        let arriveSec = -1;

        const alightIdx = stIds.indexOf(alightSt, boardIdx + 1);
        if (alightIdx >= 0) {
          if (pat.isExpress && alightIdx - boardIdx > legStops.length + 3) continue;
          arriveSec = startSec + tt.stopRelSec[off + alightIdx];
        } else if (pat.isLoop && stIds[0] === stIds[stIds.length - 1]) {
          // Seamless loop seam wrap (e.g. M2 内环 西直门[17] -> 积水潭[0] -> 东直门[4]!):
          // Verify next lap does not terminate early before reaching wrapIdx!
          const wrapIdx = stIds.indexOf(alightSt);
          if (wrapIdx < 0 || wrapIdx >= boardIdx) continue;
          if (
            pat.loopCutoffStopIdx !== undefined &&
            boardIdx >= pat.loopCutoffStopIdx &&
            pat.loopNextTerminusId !== undefined
          ) {
            const nextTermIdx = stIds.indexOf(pat.loopNextTerminusId);
            if (nextTermIdx >= 0 && wrapIdx > nextTermIdx) continue;
          }
          const toSeamSec = tt.stopRelSec[off + stIds.length - 1] - tt.stopRelSec[off + boardIdx];
          const fromSeamSec = tt.stopRelSec[off + wrapIdx];
          arriveSec = departSec + toSeamSec + fromSeamSec;
        } else {
          continue;
        }

        const waitSec = Math.max(0, departSec - readyClockSec);
        if (waitSec > 3600) break;

        if (!best || arriveSec < best.arriveSec) {
          best = {
            tripIndex: dep.tripIndex,
            direction: dir,
            departSec,
            arriveSec,
            waitSec,
            isShortTurn: dep.isShortTurn,
            isExpress: pat.isExpress,
            trainNo: pat.trainNo,
            terminusStationId: dep.terminusStationId,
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
      const sig = plan.isWalkOnly
        ? `WALK:${plan.originId}-${plan.destinationId}`
        : plan.legs.map((l) => `${l.lineCode}:${l.fromStationId}-${l.toStationId}`).join('|');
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
    if (candidates.length > 0 && !candidates[0].isWalkOnly) candidates[0].tag = '时间最短';
    return candidates.slice(0, 4);
  }
}
