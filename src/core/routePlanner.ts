import { calculateRouteFare, SEPARATE_FARE_LINES } from './fareCalculator';
import type {
  FarePart,
  LegServiceStatus,
  NetworkData,
  RouteLegStopStep,
  RouteLegSummary,
  RoutePlan,
  RouteSegmentDetail,
  RouteStageSummary,
  TimetableDataset,
} from './types';

interface AdjEdge {
  edgeId: number;
  lineCode: string;
  toStationId: number;
  durationSec: number;
  displayMin: number;
  distanceMeters: number;
  oneWay?: boolean;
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

/** Authentic BJMINI.ai non-stop express jump durations (minutes) keyed by `${lineCode}|${fromName}|${toName}` */
const AI_EXPRESS_JUMP_MIN = new Map<string, number>([
  ['M6|青年路|郝家府', 21],
  ['M6|郝家府|青年路', 21],
  ['M6|呼家楼|东夏园', 28],
  ['M6|东夏园|呼家楼', 28],
]);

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
  private readonly minIntegratedDistCache = new Map<string, number | null>();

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
        oneWay: e.oneWay,
      });
      if (!e.oneWay) {
        this.rideAdj[e.toStationId].push({
          edgeId: e.id,
          lineCode: e.lineCode,
          toStationId: e.fromStationId,
          durationSec: e.nominalDurationSec,
          displayMin: this.edgeDisplayMin[e.id],
          distanceMeters: e.distanceMeters,
        });
      }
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
    preferThrough = false,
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

      const hasVisitedStation = (stateKey: string, targetStId: number): boolean => {
        let curKey: string | null = stateKey;
        while (curKey) {
          const node = prev.get(curKey);
          if (!node) break;
          if (node.seg && node.seg.fromStationId === targetStId) return true;
          curKey = node.prevKey;
        }
        return false;
      };

      // 1. Ride edges from uSt
      const adj = this.rideAdj[uSt];
      const uNormLine = uLine === 'M34_IN' ? 'M34' : uLine;
      const uStName = this.net.stations[uSt]?.name ?? '';
      for (let i = 0; i < adj.length; i++) {
        const e = adj[i];
        // Never revisit an already-visited station (prevents U-turn / stepping-stone loops like 金安桥->苹果园->金安桥)
        if (hasVisitedStation(uKey, e.toStationId)) continue;
        const toStName = this.net.stations[e.toStationId]?.name ?? '';
        let stepCost = e.durationSec;
        if (penalizedEdges?.has(e.edgeId)) stepCost *= 1.45;

        // Track inbound M34 state (from 2号航站楼 → 三元桥 and propagating along 东直门/北新桥)
        // so ANY reversal back onto 三元桥 → 3号航站楼 requires an explicit transfer leg!
        const isM34InboundFromT2 =
          e.lineCode === 'M34' && e.oneWay && uStName === '2号航站楼' && toStName === '三元桥';
        const isM34ReversalAtSyq =
          uLine === 'M34_IN' &&
          e.lineCode === 'M34' &&
          e.oneWay &&
          uStName === '三元桥' &&
          toStName === '3号航站楼';
        const nextLineState =
          e.lineCode === 'M34' && (isM34InboundFromT2 || (uLine === 'M34_IN' && !isM34ReversalAtSyq))
            ? 'M34_IN'
            : e.lineCode;

        let transferSeg: RouteSegmentDetail | null = null;
        if (uNormLine !== '__START__' && (uNormLine !== e.lineCode || isM34ReversalAtSyq)) {
          const tr = isM34ReversalAtSyq
            ? {
                toStationId: uSt,
                fromLine: 'M34',
                toLine: 'M34',
                walkSec: 120,
                distanceM: 0,
                isLong: false,
                isVirtual: false,
              }
            : this.getTransfer(uSt, uNormLine, e.lineCode);
          const waitEst = isM34ReversalAtSyq ? 180 : e.lineCode.startsWith('SR_') ? 600 : 120;
          const trPenalty =
            tr.walkSec * (tr.isLong ? longTransferMultiplier : 1) +
            waitEst +
            transferPenaltySec;
          stepCost += trPenalty;
          transferSeg = {
            kind: 'transfer',
            lineCode: uNormLine,
            toLineCode: e.lineCode,
            fromStationId: uSt,
            toStationId: uSt,
            durationSec: tr.walkSec,
            waitSec: waitEst,
            distanceMeters: tr.distanceM,
            isLongTransfer: tr.isLong,
            isVirtualTransfer: tr.isVirtual,
            isEstimatedTransfer: (tr as TransferAdj).isEstimated,
          };
        } else if (uNormLine === '__START__') {
          // Initial platform wait estimate
          stepCost += e.lineCode.startsWith('SR_') ? 480 : 90;
        }

        const vKey = `${e.toStationId}|${nextLineState}`;
        const nCost = uCost + stepCost;
        if (nCost < (dist.get(vKey) ?? Infinity)) {
          dist.set(vKey, nCost);
          if (transferSeg) {
            const midKey = `${uSt}|XFER|${uLine}->${nextLineState}`;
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
          if (hasVisitedStation(uKey, tr.toStationId)) continue;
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
    return this.finalizePlan(originId, destId, segments, tag, tt, departClockSec, preferThrough);
  }

  private finalizePlan(
    originId: number,
    destId: number,
    segments: RouteSegmentDetail[],
    tag: string,
    tt: TimetableDataset | null,
    departClockSec: number,
    preferThrough = false,
  ): RoutePlan {
    const legs: RouteLegSummary[] = [];
    const finalSegments: RouteSegmentDetail[] = [];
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
        finalSegments.push(seg);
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

      // Look ahead for a same-station transfer followed by a ride leg (for cross-line through-running merge, e.g. 房-9跨线车!)
      let nextThroughCandidate: {
        transferIdx: number;
        nextLineCode: string;
        nextRideSegs: RouteSegmentDetail[];
        nextEndIdx: number;
        nextLegTo: number;
      } | null = null;
      if (
        i < segments.length &&
        segments[i].kind === 'transfer' &&
        segments[i].fromStationId === legTo &&
        segments[i].toStationId === legTo &&
        i + 1 < segments.length &&
        segments[i + 1].kind === 'ride'
      ) {
        const nextLineCode = segments[i + 1].lineCode;
        const nextRideSegs: RouteSegmentDetail[] = [];
        let j = i + 1;
        while (j < segments.length && segments[j].kind === 'ride' && segments[j].lineCode === nextLineCode) {
          nextRideSegs.push(segments[j]);
          j++;
        }
        if (nextRideSegs.length > 0) {
          nextThroughCandidate = {
            transferIdx: i,
            nextLineCode,
            nextRideSegs,
            nextEndIdx: j,
            nextLegTo: nextRideSegs[nextRideSegs.length - 1].toStationId,
          };
        }
      }

      // Attempt exact real-timetable trip binding (checking short-turn terminus & express overtaking!)
      let matchedTrip: {
        tripIndex: number;
        patternId: number;
        direction: string;
        departSec: number;
        arriveSec: number;
        waitSec: number;
        isShortTurn: boolean;
        isExpress: boolean;
        trainNo?: string;
        terminusStationId: number;
      } | null = null;
      let serviceStatus: LegServiceStatus | undefined;
      let serviceHintSec: number | undefined;

      if (tt) {
        const lookup = this.findNextConnectingTrip(
          tt,
          lineCode,
          legStops,
          curClock,
          preferThrough && nextThroughCandidate
            ? { nextLineCode: nextThroughCandidate.nextLineCode, nextLegTo: nextThroughCandidate.nextLegTo }
            : undefined,
        );
        matchedTrip = lookup.trip;
        serviceStatus = lookup.serviceStatus;
        serviceHintSec = lookup.serviceHintSec;
      }

      // Seamless cross-line through-running merge: if this trip continues directly onto the next leg's line
      // (e.g. 房-9跨线车 staying on the same train past 郭公庄 without transferring!), merge both legs & drop the transfer!
      let mergedThrough = false;
      if (tt && matchedTrip && nextThroughCandidate) {
        const pat = tt.patterns[matchedTrip.patternId];
        if (
          pat.isThrough &&
          pat.throughSplitIdx !== undefined &&
          pat.throughLineCode === nextThroughCandidate.nextLineCode &&
          pat.stationIds[pat.throughSplitIdx] === legTo
        ) {
          const oIdx = pat.stationIds.indexOf(legFrom);
          const dIdx = pat.stationIds.indexOf(nextThroughCandidate.nextLegTo, pat.throughSplitIdx + 1);
          const nextSegs = nextThroughCandidate.nextRideSegs;
          const allRideSegs = [...rideSegs, ...nextSegs];
          const stopsAligned =
            oIdx >= 0 &&
            oIdx < pat.throughSplitIdx &&
            dIdx > pat.throughSplitIdx &&
            dIdx - oIdx === allRideSegs.length &&
            allRideSegs.every((rs, idx) => pat.stationIds[oIdx + idx + 1] === rs.toStationId);
          if (stopsAligned) {
            let nextDist = 0;
            let nextAiDurSec = 0;
            for (const rs of nextSegs) {
              if (rs.edgeId !== undefined) edgeIds.add(rs.edgeId);
              stationIds.add(rs.fromStationId);
              stationIds.add(rs.toStationId);
              nextDist += rs.distanceMeters;
              const segMin =
                rs.edgeId !== undefined
                  ? this.edgeDisplayMin[rs.edgeId]
                  : Math.max(1, Math.round(rs.durationSec / 60));
              rs.durationSec = segMin * 60;
              nextAiDurSec += rs.durationSec;
            }

            const off = tt.tripStopOffset[matchedTrip.tripIndex];
            const startSec = tt.tripStartSec[matchedTrip.tripIndex];
            const mergedArriveSec = startSec + tt.stopRelSec[off + dIdx];
            const mergedDurSec = legAiDurSec + nextAiDurSec;
            const mergedDist = legDist + nextDist;

            tripIndices.add(matchedTrip.tripIndex);
            const stops: RouteLegStopStep[] = [
              { stationId: legFrom, intervalMin: 0, arrivalSec: matchedTrip.departSec },
            ];
            for (let k = 0; k < allRideSegs.length; k++) {
              const rs = allRideSegs[k];
              const intervalMin = Math.max(1, Math.round(rs.durationSec / 60));
              const depAtK = startSec + tt.stopRelSec[off + oIdx + k];
              const arrAtNext = startSec + tt.stopRelSec[off + oIdx + k + 1];
              rs.tripIndex = matchedTrip.tripIndex;
              rs.departSec = depAtK;
              rs.arriveSec = arrAtNext;
              rs.isShortTurn = false;
              rs.terminusStationId = pat.terminusStationId;
              finalSegments.push(rs);
              stops.push({
                stationId: rs.toStationId,
                edgeId: rs.edgeId,
                intervalMin,
                arrivalSec: arrAtNext,
              });
            }

            const termName = this.net.stations[pat.terminusStationId]?.name ?? '';
            legs.push({
              lineCode,
              direction: termName ? `直通→${termName}` : pat.direction,
              fromStationId: legFrom,
              toStationId: nextThroughCandidate.nextLegTo,
              stopCount: allRideSegs.length,
              durationSec: mergedDurSec,
              waitSec: matchedTrip.waitSec,
              distanceMeters: mergedDist,
              tripIndex: matchedTrip.tripIndex,
              departSec: matchedTrip.departSec,
              arriveSec: mergedArriveSec,
              isShortTurn: false,
              isExpress: false,
              isThrough: true,
              planName: pat.planName,
              terminusStationId: pat.terminusStationId,
              stops,
            });
            totalDurationSec += mergedDurSec;
            totalWaitSec += matchedTrip.waitSec;
            totalDistanceMeters += mergedDist;
            curClock = mergedArriveSec;
            i = nextThroughCandidate.nextEndIdx;
            mergedThrough = true;
          }
        }
      }
      if (mergedThrough) continue;

      if (matchedTrip) {
        tripIndices.add(matchedTrip.tripIndex);
        const pat = tt ? tt.patterns[matchedTrip.patternId] : null;
        const skipSet = pat?.isExpress ? (pat.skipSet ?? new Set(pat.skipStationIds ?? [])) : null;
        const hasExpressSkip =
          Boolean(skipSet && skipSet.size > 0 && legStops.slice(1, -1).some((sid) => skipSet!.has(sid)));

        if (hasExpressSkip && tt && pat && skipSet) {
          // Express train with skipped stations: use exact BJMINI.ai express jump minutes (e.g. 青年路↔郝家府 21m, 呼家楼↔东夏园 28m)
          // or real timetable stop-to-stop duration for all other express jumps instead of summing all local edges!
          const off = tt.tripStopOffset[matchedTrip.tripIndex];
          const startSec = tt.tripStartSec[matchedTrip.tripIndex];
          const boardIdx = pat.stationIds.indexOf(legFrom);
          const stops: RouteLegStopStep[] = [
            { stationId: legFrom, intervalMin: 0, arrivalSec: matchedTrip.departSec },
          ];
          let legExpDurSec = 0;
          let k = 0;
          while (k < rideSegs.length) {
            let j = k + 1;
            while (j < rideSegs.length && skipSet.has(legStops[j])) j++;
            const fromStId = legStops[k];
            const toStId = legStops[j];
            const fromPatIdx = boardIdx >= 0 ? pat.stationIds.indexOf(fromStId, boardIdx) : -1;
            const toPatIdx = fromPatIdx >= 0 ? pat.stationIds.indexOf(toStId, fromPatIdx + 1) : -1;
            const depAtK = fromPatIdx >= 0 ? startSec + tt.stopRelSec[off + fromPatIdx] : matchedTrip.departSec;
            const arrAtJ = toPatIdx >= 0 ? startSec + tt.stopRelSec[off + toPatIdx] : matchedTrip.arriveSec;

            if (j === k + 1) {
              const rs = rideSegs[k];
              const intervalMin = Math.max(1, Math.round(rs.durationSec / 60));
              rs.tripIndex = matchedTrip.tripIndex;
              rs.departSec = depAtK;
              rs.arriveSec = arrAtJ;
              rs.isShortTurn = matchedTrip.isShortTurn;
              rs.terminusStationId = matchedTrip.terminusStationId;
              finalSegments.push(rs);
              legExpDurSec += intervalMin * 60;
              stops.push({
                stationId: toStId,
                edgeId: rs.edgeId,
                intervalMin,
                arrivalSec: arrAtJ,
              });
            } else {
              const fromName = this.net.stations[fromStId]?.name ?? '';
              const toName = this.net.stations[toStId]?.name ?? '';
              const aiJumpMin = AI_EXPRESS_JUMP_MIN.get(`${lineCode}|${fromName}|${toName}`);
              const ttJumpMin = Math.max(1, Math.round((arrAtJ - depAtK) / 60));
              const jumpMin = aiJumpMin ?? ttJumpMin;
              const jumpSec = jumpMin * 60;

              // Distribute jumpSec proportionally across underlying track segments so segment sum === leg duration
              let rawSum = 0;
              for (let s = k; s < j; s++) rawSum += Math.max(1, rideSegs[s].durationSec);
              let remSec = jumpSec;
              let segCur = depAtK;
              const realSpan = Math.max(1, arrAtJ - depAtK);
              for (let s = k; s < j; s++) {
                const rs = rideSegs[s];
                const share =
                  s === j - 1 ? remSec : Math.max(1, Math.round((jumpSec * Math.max(1, rs.durationSec)) / rawSum));
                remSec -= share;
                const realShare = s === j - 1 ? arrAtJ - segCur : Math.round((realSpan * share) / jumpSec);
                rs.durationSec = share;
                rs.tripIndex = matchedTrip.tripIndex;
                rs.departSec = segCur;
                rs.arriveSec = segCur + realShare;
                rs.isShortTurn = matchedTrip.isShortTurn;
                rs.terminusStationId = matchedTrip.terminusStationId;
                segCur = rs.arriveSec;
                finalSegments.push(rs);
              }

              legExpDurSec += jumpSec;
              stops.push({
                stationId: toStId,
                edgeId: rideSegs[j - 1].edgeId,
                intervalMin: jumpMin,
                arrivalSec: arrAtJ,
                skippedCount: j - k - 1,
              });
            }
            k = j;
          }

          legs.push({
            lineCode,
            direction: matchedTrip.direction,
            fromStationId: legFrom,
            toStationId: legTo,
            stopCount: stops.length - 1,
            durationSec: legExpDurSec,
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
          totalDurationSec += legExpDurSec;
          totalWaitSec += matchedTrip.waitSec;
          curClock = matchedTrip.arriveSec;
        } else {
          // Use exact real-timetable stop arrival times when pattern stops align (including loop seam wraps)
          const off = tt ? tt.tripStopOffset[matchedTrip.tripIndex] : 0;
          const startSec = tt ? tt.tripStartSec[matchedTrip.tripIndex] : 0;
          let boardPatIdx = -1;
          if (tt && pat) {
            const stIds = pat.stationIds;
            const nextSt = legStops[1];
            let searchFrom = 0;
            while (true) {
              const idx = stIds.indexOf(legFrom, searchFrom);
              if (idx < 0 || idx + 1 >= stIds.length) break;
              searchFrom = idx + 1;
              if (stIds[idx + 1] === nextSt) {
                boardPatIdx = idx;
                break;
              }
            }
          }
          const loopWrapLen =
            pat && pat.isLoop && pat.stationIds[0] === pat.stationIds[pat.stationIds.length - 1]
              ? pat.stationIds.length - 1
              : 0;
          const toSeamSec =
            tt && pat && boardPatIdx >= 0 && loopWrapLen > 0
              ? tt.stopRelSec[off + loopWrapLen] - tt.stopRelSec[off + boardPatIdx]
              : 0;

          let segCursor = matchedTrip.departSec;
          const stops: RouteLegStopStep[] = [
            { stationId: legFrom, intervalMin: 0, arrivalSec: matchedTrip.departSec },
          ];
          for (let k = 0; k < rideSegs.length; k++) {
            const rs = rideSegs[k];
            const intervalMin = Math.max(1, Math.round(rs.durationSec / 60));
            let depAtK = segCursor;
            let arrAtNext = segCursor + rs.durationSec;
            if (tt && pat && boardPatIdx >= 0) {
              const directNextIdx = boardPatIdx + k + 1;
              if (directNextIdx < pat.stationIds.length && pat.stationIds[directNextIdx] === rs.toStationId) {
                depAtK = startSec + tt.stopRelSec[off + boardPatIdx + k];
                arrAtNext = startSec + tt.stopRelSec[off + directNextIdx];
              } else if (loopWrapLen > 0 && directNextIdx >= pat.stationIds.length) {
                const wrapIdx = directNextIdx - loopWrapLen;
                if (wrapIdx > 0 && wrapIdx < pat.stationIds.length && pat.stationIds[wrapIdx] === rs.toStationId) {
                  arrAtNext = matchedTrip.departSec + toSeamSec + tt.stopRelSec[off + wrapIdx];
                }
              }
            }
            rs.tripIndex = matchedTrip.tripIndex;
            rs.departSec = depAtK;
            rs.arriveSec = arrAtNext;
            rs.isShortTurn = matchedTrip.isShortTurn;
            rs.terminusStationId = matchedTrip.terminusStationId;
            segCursor = arrAtNext;
            finalSegments.push(rs);
            stops.push({
              stationId: rs.toStationId,
              edgeId: rs.edgeId,
              intervalMin,
              arrivalSec: arrAtNext,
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
        }
      } else {
        const waitSec = 0;
        const stops: RouteLegStopStep[] = [{ stationId: legFrom, intervalMin: 0 }];
        for (const rs of rideSegs) {
          finalSegments.push(rs);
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
          serviceStatus,
          serviceHintSec,
          stops,
        });
        totalDurationSec += legAiDurSec;
        curClock += legAiDurSec;
      }
      totalDistanceMeters += legDist;
    }

    const isWalkOnly = legs.length === 0 && finalSegments.length > 0;
    if (isWalkOnly) transferCount = 0;
    const { fareYuan, fareParts } = calculateRouteFare(this.net, legs, (fromId, toId) =>
      this.getShortestIntegratedDistance(fromId, toId),
    );
    const sig = isWalkOnly
      ? `WALK:${originId}-${destId}`
      : legs.map((l) => `${l.lineCode}${l.isThrough ? '+T' : ''}:${l.fromStationId}-${l.toStationId}`).join('|');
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
      segments: finalSegments,
      legs,
      edgeIds,
      stationIds,
      tripIndices,
    };
  }

  /**
   * Finds the earliest real timetable trip on `lineCode` departing `legStops[0]` at >= `readyClockSec`
   * that actually reaches `legStops[last]` (automatically filtering out short-turn 区间车 that stop early!).
   * When no trip is found within 1 hour, classifies whether service has ended, hasn't started, has a long gap, or lacks timetable data.
   */
  private findNextConnectingTrip(
    tt: TimetableDataset,
    lineCode: string,
    legStops: number[],
    readyClockSec: number,
    preferThroughTo?: { nextLineCode: string; nextLegTo: number },
  ): {
    trip: {
      tripIndex: number;
      patternId: number;
      direction: string;
      departSec: number;
      arriveSec: number;
      waitSec: number;
      isShortTurn: boolean;
      isExpress: boolean;
      trainNo?: string;
      terminusStationId: number;
    } | null;
    serviceStatus?: LegServiceStatus;
    serviceHintSec?: number;
  } {
    const boardSt = legStops[0];
    const nextSt = legStops[1];
    const alightSt = legStops[legStops.length - 1];
    const byDir = tt.stationIndex.get(boardSt)?.get(lineCode);
    if (!byDir || byDir.size === 0) return { trip: null, serviceStatus: 'no_timetable' };

    const evaluateDeparture = (
      dep: {
        tripIndex: number;
        patternId: number;
        isTerminusOnly?: boolean;
        isShortTurn: boolean;
        terminusStationId: number;
      },
      minDepartSec?: number,
    ): { departSec: number; arriveSec: number } | null => {
      // Never board a loop-line depot-return arrival entry (clearing passengers at depot!)
      if (dep.isTerminusOnly) return null;
      const pat = tt.patterns[dep.patternId];
      const stIds = pat.stationIds;
      const off = tt.tripStopOffset[dep.tripIndex];
      const startSec = tt.tripStartSec[dep.tripIndex];

      // Check ALL occurrences of boardSt inside stIds (crucial for balloon loops like M34 where 三元桥/东直门/北新桥 repeat!)
      let searchFrom = 0;
      while (true) {
        const boardIdx = stIds.indexOf(boardSt, searchFrom);
        if (boardIdx < 0 || boardIdx + 1 >= stIds.length) return null;
        searchFrom = boardIdx + 1;

        // Skip express trains that do NOT stop at alightSt!
        if (pat.skipSet?.has(alightSt) || pat.skipStationIds?.includes(alightSt)) return null;

        // Ensure the trip departs in the intended direction (guards against wrong-way short-turn
        // trips on loop lines and picks the exact outbound vs inbound leg on M34!)
        if (!pat.isExpress && stIds[boardIdx + 1] !== nextSt) continue;

        const departSec = startSec + tt.stopRelSec[off + boardIdx];
        if (minDepartSec !== undefined && departSec < minDepartSec) continue;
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

        return { departSec, arriveSec };
      }
    };

    type TripCandidate = {
      tripIndex: number;
      patternId: number;
      direction: string;
      departSec: number;
      arriveSec: number;
      waitSec: number;
      isShortTurn: boolean;
      isExpress: boolean;
      trainNo?: string;
      terminusStationId: number;
    };
    let best: TripCandidate | null = null;
    let bestThrough: TripCandidate | null = null;

    for (const [dir, deps] of byDir.entries()) {
      // Binary search first departure >= readyClockSec
      let lo = 0;
      let hi = deps.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (deps[mid].departSec < readyClockSec) lo = mid + 1;
        else hi = mid;
      }

      // Check up to 24 upcoming departures in this direction (allowing express overtaking & through-train lookup!)
      let dirBestArrive = Infinity;
      for (let k = lo; k < Math.min(deps.length, lo + 24); k++) {
        const dep = deps[k];
        if (dep.departSec >= dirBestArrive && (!preferThroughTo || bestThrough)) break;
        const timing = evaluateDeparture(dep, readyClockSec);
        if (!timing) continue;

        const waitSec = Math.max(0, timing.departSec - readyClockSec);
        if (waitSec > 3600) break;

        const pat = tt.patterns[dep.patternId];
        const cand: TripCandidate = {
          tripIndex: dep.tripIndex,
          patternId: dep.patternId,
          direction: dir,
          departSec: timing.departSec,
          arriveSec: timing.arriveSec,
          waitSec,
          isShortTurn: dep.isShortTurn,
          isExpress: pat.isExpress,
          trainNo: pat.trainNo,
          terminusStationId: dep.terminusStationId,
        };

        if (timing.arriveSec < dirBestArrive) dirBestArrive = timing.arriveSec;
        if (!best || timing.arriveSec < best.arriveSec) best = cand;

        if (
          preferThroughTo &&
          !bestThrough &&
          waitSec <= 900 &&
          pat.isThrough &&
          pat.throughSplitIdx !== undefined &&
          pat.throughLineCode === preferThroughTo.nextLineCode &&
          pat.stationIds[pat.throughSplitIdx] === alightSt &&
          pat.stationIds.indexOf(preferThroughTo.nextLegTo, pat.throughSplitIdx + 1) > pat.throughSplitIdx
        ) {
          bestThrough = cand;
        }
      }
    }

    if (bestThrough) best = bestThrough;

    if (best) return { trip: best };

    // No connecting trip found within 1 hour: classify accurately (ended / not_started / gap / no_timetable)
    let firstValidDepartSec: number | null = null;
    let lastValidDepartSec: number | null = null;
    let nextLaterDepartSec: number | null = null;

    for (const deps of byDir.values()) {
      for (let k = 0; k < deps.length; k++) {
        const timing = evaluateDeparture(deps[k]);
        if (!timing) continue;
        if (firstValidDepartSec === null || timing.departSec < firstValidDepartSec) {
          firstValidDepartSec = timing.departSec;
        }
        if (lastValidDepartSec === null || timing.departSec > lastValidDepartSec) {
          lastValidDepartSec = timing.departSec;
        }
        if (
          timing.departSec >= readyClockSec &&
          (nextLaterDepartSec === null || timing.departSec < nextLaterDepartSec)
        ) {
          nextLaterDepartSec = timing.departSec;
        }
      }
    }

    if (nextLaterDepartSec !== null) {
      if (firstValidDepartSec !== null && readyClockSec < firstValidDepartSec) {
        return { trip: null, serviceStatus: 'not_started', serviceHintSec: firstValidDepartSec };
      }
      return { trip: null, serviceStatus: 'gap', serviceHintSec: nextLaterDepartSec };
    }
    if (lastValidDepartSec !== null) {
      return { trip: null, serviceStatus: 'ended', serviceHintSec: lastValidDepartSec };
    }
    return { trip: null, serviceStatus: 'no_timetable' };
  }

  /**
   * Computes shortest physical distance (meters) between two stations inside the integrated Beijing metro network.
   * Matches real Beijing Subway gate billing: all integrated paths between the same entry/exit charge the minimum fare.
   */
  private getShortestIntegratedDistance(fromId: number, toId: number): number | null {
    if (fromId === toId) return 0;
    const cacheKey = fromId < toId ? `${fromId}|${toId}` : `${toId}|${fromId}`;
    if (this.minIntegratedDistCache.has(cacheKey)) {
      return this.minIntegratedDistCache.get(cacheKey)!;
    }

    const n = this.net.stations.length;
    const dist = new Float64Array(n);
    dist.fill(Infinity);
    dist[fromId] = 0;

    // Tiny binary min-heap keyed by stationId -> distance (meters)
    const heapSt: number[] = [fromId];
    const heapDist: number[] = [0];
    let found: number | null = null;

    while (heapSt.length > 0) {
      const u = heapSt[0];
      const d = heapDist[0];
      const ls = heapSt.pop()!;
      const ld = heapDist.pop()!;
      if (heapSt.length > 0) {
        heapSt[0] = ls;
        heapDist[0] = ld;
        let i = 0;
        const len = heapSt.length;
        while (true) {
          let s = i;
          const l = i * 2 + 1;
          const r = l + 1;
          if (l < len && heapDist[l] < heapDist[s]) s = l;
          if (r < len && heapDist[r] < heapDist[s]) s = r;
          if (s === i) break;
          [heapSt[i], heapSt[s]] = [heapSt[s], heapSt[i]];
          [heapDist[i], heapDist[s]] = [heapDist[s], heapDist[i]];
          i = s;
        }
      }

      if (d > dist[u]) continue;
      if (u === toId) {
        found = d;
        break;
      }

      const adj = this.rideAdj[u];
      for (let i = 0; i < adj.length; i++) {
        const e = adj[i];
        if (SEPARATE_FARE_LINES.has(e.lineCode)) continue;
        const nd = d + e.distanceMeters;
        if (nd < dist[e.toStationId]) {
          dist[e.toStationId] = nd;
          let k = heapSt.length;
          heapSt.push(e.toStationId);
          heapDist.push(nd);
          while (k > 0) {
            const p = (k - 1) >> 1;
            if (heapDist[p] <= heapDist[k]) break;
            [heapSt[p], heapSt[k]] = [heapSt[k], heapSt[p]];
            [heapDist[p], heapDist[k]] = [heapDist[k], heapDist[p]];
            k = p;
          }
        }
      }
    }

    this.minIntegratedDistCache.set(cacheKey, found);
    return found;
  }

  /**
   * Checks real cross-line through-running patterns (e.g. 房-9跨线车: 阎村东 ⇄ 国家图书馆) as a direct 0-transfer line.
   * Only emits a plan when a matching real through-running trip departs within 60 minutes of `departClockSec`.
   */
  private buildThroughDirectPlan(
    originId: number,
    destId: number,
    tt: TimetableDataset | null,
    departClockSec: number,
  ): RoutePlan | null {
    if (!tt || originId === destId) return null;

    let bestPlan: RoutePlan | null = null;
    let bestArrive = Infinity;

    for (const pat of tt.patterns) {
      if (!pat.isThrough || pat.throughSplitIdx === undefined || !pat.throughLineCode) continue;
      const stIds = pat.stationIds;
      const oIdx = stIds.indexOf(originId);
      if (oIdx < 0) continue;
      const dIdx = stIds.indexOf(destId, oIdx + 1);
      if (dIdx < 0) continue;
      // Must actually cross the junction to offer a true through-running advantage
      if (!(oIdx < pat.throughSplitIdx && dIdx > pat.throughSplitIdx)) continue;

      const idxLine = oIdx >= pat.throughSplitIdx ? pat.throughLineCode : pat.lineCode;
      const byDir = tt.stationIndex.get(originId)?.get(idxLine);
      if (!byDir) continue;

      let matchedTripIdx = -1;
      let matchedDepSec = 0;
      let matchedArrSec = 0;
      for (const deps of byDir.values()) {
        for (let k = 0; k < deps.length; k++) {
          const dep = deps[k];
          if (dep.patternId !== pat.id) continue;
          if (dep.departSec < departClockSec) continue;
          if (dep.departSec - departClockSec > 3600) break;
          const off = tt.tripStopOffset[dep.tripIndex];
          const startSec = tt.tripStartSec[dep.tripIndex];
          const depSec = startSec + tt.stopRelSec[off + oIdx];
          const arrSec = startSec + tt.stopRelSec[off + dIdx];
          if (matchedTripIdx < 0 || arrSec < matchedArrSec) {
            matchedTripIdx = dep.tripIndex;
            matchedDepSec = depSec;
            matchedArrSec = arrSec;
          }
          break;
        }
      }
      if (matchedTripIdx < 0 || matchedArrSec >= bestArrive) continue;

      // Build real M25 / M9 segments & single 0-transfer RouteLegSummary
      const segments: RouteSegmentDetail[] = [];
      const edgeIds = new Set<number>();
      const stationIds = new Set<number>([originId, destId]);
      const tripIndices = new Set<number>([matchedTripIdx]);
      const stops: RouteLegStopStep[] = [{ stationId: originId, intervalMin: 0, arrivalSec: matchedDepSec }];
      const off = tt.tripStopOffset[matchedTripIdx];
      const startSec = tt.tripStartSec[matchedTripIdx];
      let legDist = 0;
      let legDurSec = 0;

      let validEdges = true;
      for (let i = oIdx; i < dIdx; i++) {
        const a = stIds[i];
        const b = stIds[i + 1];
        const segLine = i >= pat.throughSplitIdx ? pat.throughLineCode : pat.lineCode;
        const hit = this.rideAdj[a]?.find((e) => e.lineCode === segLine && e.toStationId === b);
        if (!hit) {
          validEdges = false;
          break;
        }
        const segMin = this.edgeDisplayMin[hit.edgeId] || Math.max(1, Math.round(hit.durationSec / 60));
        const segDurSec = segMin * 60;
        const arrSec = startSec + tt.stopRelSec[off + i + 1];
        segments.push({
          kind: 'ride',
          lineCode: segLine,
          fromStationId: a,
          toStationId: b,
          edgeId: hit.edgeId,
          durationSec: segDurSec,
          distanceMeters: hit.distanceMeters,
          tripIndex: matchedTripIdx,
          departSec: startSec + tt.stopRelSec[off + i],
          arriveSec: arrSec,
          terminusStationId: pat.terminusStationId,
        });
        edgeIds.add(hit.edgeId);
        stationIds.add(a);
        stationIds.add(b);
        legDist += hit.distanceMeters;
        legDurSec += segDurSec;
        stops.push({ stationId: b, edgeId: hit.edgeId, intervalMin: segMin, arrivalSec: arrSec });
      }
      if (!validEdges) continue;

      const termName = this.net.stations[pat.terminusStationId]?.name ?? '';
      const leg: RouteLegSummary = {
        lineCode: idxLine,
        direction: termName ? `直通→${termName}` : pat.direction,
        fromStationId: originId,
        toStationId: destId,
        stopCount: dIdx - oIdx,
        durationSec: legDurSec,
        waitSec: Math.max(0, matchedDepSec - departClockSec),
        distanceMeters: legDist,
        tripIndex: matchedTripIdx,
        departSec: matchedDepSec,
        arriveSec: matchedArrSec,
        isShortTurn: false,
        isExpress: false,
        isThrough: true,
        planName: pat.planName,
        terminusStationId: pat.terminusStationId,
        stops,
      };
      const { fareYuan, fareParts } = calculateRouteFare(
        this.net,
        segments.map((s) => ({
          lineCode: s.lineCode,
          fromStationId: s.fromStationId,
          toStationId: s.toStationId,
          stopCount: 1,
          durationSec: s.durationSec,
          waitSec: 0,
          distanceMeters: s.distanceMeters,
          stops: [],
        })),
        (f, t) => this.getShortestIntegratedDistance(f, t),
      );
      bestArrive = matchedArrSec;
      bestPlan = {
        id: `THROUGH:${pat.id}:${originId}-${destId}`,
        tag: pat.planName.replace('跨线车', '直通'),
        originId,
        destinationId: destId,
        totalDurationSec: legDurSec,
        totalWaitSec: leg.waitSec,
        totalDistanceMeters: legDist,
        transferCount: 0,
        fareYuan,
        fareParts,
        isWalkOnly: false,
        segments,
        legs: [leg],
        edgeIds,
        stationIds,
        tripIndices,
      };
    }

    return bestPlan;
  }

  /** Compute up to 5 distinct recommended routes (Direct Through / Fastest / Fewest Transfers / Less Walking / Alternatives) */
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
        : plan.legs
            .map((l) => `${l.lineCode}${l.isThrough ? '+T' : ''}:${l.fromStationId}-${l.toStationId}`)
            .join('|');
      if (seenSigs.has(sig)) return;
      seenSigs.add(sig);
      candidates.push(plan);
    };

    // 0. Real cross-line through-running direct route (e.g. 房-9跨线车 when departing within 60 min!)
    const throughDirect = this.buildThroughDirectPlan(originId, destId, tt, departClockSec);
    tryAdd(throughDirect);

    // 1. Fastest route (default)
    const fastest = this.runSingleSearch(originId, destId, 60, 1.0, null, '时间最短', tt, departClockSec);
    tryAdd(fastest);

    // 2. Fewest transfers (stronger penalty + prefer cross-line through-running trains when available)
    const fewXfer = this.runSingleSearch(originId, destId, 900, 1.3, null, '少换乘', tt, departClockSec, true);
    tryAdd(fewXfer);

    // 3. Avoid long-distance walking transfers
    const lessWalk = this.runSingleSearch(originId, destId, 120, 3.2, null, '少步行', tt, departClockSec);
    tryAdd(lessWalk);

    // 4. Alternative corridor (penalize edges from fastest route)
    let alt1: RoutePlan | null = null;
    if (fastest) {
      alt1 = this.runSingleSearch(
        originId,
        destId,
        90,
        1.1,
        fastest.edgeIds,
        '备选方案',
        tt,
        departClockSec,
      );
      if (alt1 && alt1.totalDurationSec <= fastest.totalDurationSec * 1.65) {
        tryAdd(alt1);
      }
    }

    // 5. Second diverse corridor when still < 5 options
    if (fastest && candidates.length < 5) {
      const combined = new Set<number>(fastest.edgeIds);
      if (alt1) for (const eid of alt1.edgeIds) combined.add(eid);
      const alt2 = this.runSingleSearch(
        originId,
        destId,
        180,
        1.5,
        combined,
        '备选二',
        tt,
        departClockSec,
      );
      if (alt2 && alt2.totalDurationSec <= fastest.totalDurationSec * 1.8) {
        tryAdd(alt2);
      }
    }

    // Strict weak-order ranking: promote competitive real through-running routes to tier 0
    let minNormalTotal = Infinity;
    for (const c of candidates) {
      if (!c.legs.some((l) => l.isThrough)) {
        const tot = c.totalDurationSec + c.totalWaitSec;
        if (tot < minNormalTotal) minNormalTotal = tot;
      }
    }
    const rankTier = (p: RoutePlan): number => {
      if (p.legs.some((l) => l.isThrough) && p.totalDurationSec + p.totalWaitSec <= minNormalTotal + 360) {
        return 0;
      }
      return 1;
    };
    candidates.sort((a, b) => {
      const tierDiff = rankTier(a) - rankTier(b);
      if (tierDiff !== 0) return tierDiff;
      if (a.totalDurationSec !== b.totalDurationSec) return a.totalDurationSec - b.totalDurationSec;
      if (a.transferCount !== b.transferCount) return a.transferCount - b.transferCount;
      return a.totalWaitSec - b.totalWaitSec;
    });

    const top = candidates.slice(0, 5);
    // Keep "时间最短" unique and anchored on the fastest non-walk, non-through option
    if (top.length > 0 && !top[0].isWalkOnly && !top[0].legs.some((l) => l.isThrough)) {
      top[0].tag = '时间最短';
    }
    let seenFastest = false;
    for (const plan of top) {
      if (plan.tag === '时间最短') {
        if (!seenFastest) {
          seenFastest = true;
        } else {
          plan.tag = '备选方案';
        }
      }
    }
    return top;
  }

  /**
   * Plans multi-stage A -> B -> C -> D itineraries by chaining timetable arrival times stage-by-stage.
   * For 2 stops, delegates directly to `planRoutes` to preserve all single-trip diverse alternatives.
   */
  planMultiStageRoutes(
    stopIds: number[],
    tt: TimetableDataset | null,
    departClockSec: number,
  ): RoutePlan[] {
    const clean: number[] = [];
    for (const id of stopIds) {
      if (clean.length === 0 || clean[clean.length - 1] !== id) {
        clean.push(id);
      }
    }
    if (clean.length < 2) return [];
    if (clean.length === 2) {
      return this.planRoutes(clean[0], clean[1], tt, departClockSec);
    }

    const strategies: Array<{
      tag: string;
      transferPenaltySec: number;
      longTransferMultiplier: number;
      preferThrough: boolean;
    }> = [
      { tag: '时间最短', transferPenaltySec: 60, longTransferMultiplier: 1.0, preferThrough: true },
      { tag: '少换乘', transferPenaltySec: 900, longTransferMultiplier: 1.3, preferThrough: true },
      { tag: '少步行', transferPenaltySec: 120, longTransferMultiplier: 3.2, preferThrough: false },
    ];

    const candidates: RoutePlan[] = [];
    const seenSigs = new Set<string>();

    for (const strat of strategies) {
      const mergedSegments: RouteSegmentDetail[] = [];
      const mergedLegs: RouteLegSummary[] = [];
      const mergedEdgeIds = new Set<number>();
      const mergedStationIds = new Set<number>(clean);
      const mergedTripIndices = new Set<number>();
      const mergedFareParts: FarePart[] = [];
      const stages: RouteStageSummary[] = [];

      let totalDurationSec = 0;
      let totalWaitSec = 0;
      let totalDistanceMeters = 0;
      let transferCount = 0;
      let fareYuan = 0;
      let curClock = ((departClockSec % 86400) + 86400) % 86400;
      let failed = false;

      for (let m = 0; m < clean.length - 1; m++) {
        const fromId = clean[m];
        const toId = clean[m + 1];

        let stagePlan = this.runSingleSearch(
          fromId,
          toId,
          strat.transferPenaltySec,
          strat.longTransferMultiplier,
          null,
          strat.tag,
          tt,
          curClock,
          strat.preferThrough,
        );

        if (strat.preferThrough) {
          const directThrough = this.buildThroughDirectPlan(fromId, toId, tt, curClock);
          if (
            directThrough &&
            (!stagePlan ||
              directThrough.totalDurationSec + directThrough.totalWaitSec <=
                stagePlan.totalDurationSec + stagePlan.totalWaitSec + 360)
          ) {
            stagePlan = directThrough;
          }
        }

        if (!stagePlan) {
          failed = true;
          break;
        }

        const segStart = mergedSegments.length;
        const legStart = mergedLegs.length;
        for (const seg of stagePlan.segments) mergedSegments.push(seg);
        for (const leg of stagePlan.legs) mergedLegs.push(leg);
        for (const eid of stagePlan.edgeIds) mergedEdgeIds.add(eid);
        for (const sid of stagePlan.stationIds) mergedStationIds.add(sid);
        for (const tidx of stagePlan.tripIndices) mergedTripIndices.add(tidx);

        // Compute exact stage arrival clock to chain into the next stage
        let stageArriveSec = curClock + stagePlan.totalDurationSec + stagePlan.totalWaitSec;
        for (let li = stagePlan.legs.length - 1; li >= 0; li--) {
          const arr = stagePlan.legs[li].arriveSec;
          if (arr !== undefined) {
            // Add any trailing walking transfer after the last train leg
            let trailingWalk = 0;
            for (let si = stagePlan.segments.length - 1; si >= 0; si--) {
              if (stagePlan.segments[si].kind === 'transfer') {
                trailingWalk += stagePlan.segments[si].durationSec;
              } else {
                break;
              }
            }
            stageArriveSec = arr + trailingWalk;
            break;
          }
        }

        const fromName = this.net.stations[fromId]?.name ?? '';
        const toName = this.net.stations[toId]?.name ?? '';
        mergedFareParts.push({
          label: `第${m + 1}程 ${fromName}→${toName}`,
          yuan: stagePlan.fareYuan,
          separate: true,
        });

        stages.push({
          index: m,
          fromStationId: fromId,
          toStationId: toId,
          departClockSec: curClock,
          arriveClockSec: stageArriveSec,
          durationSec: stagePlan.totalDurationSec,
          waitSec: stagePlan.totalWaitSec,
          distanceMeters: stagePlan.totalDistanceMeters,
          transferCount: stagePlan.transferCount,
          fareYuan: stagePlan.fareYuan,
          segStart,
          segEnd: mergedSegments.length,
          legStart,
          legEnd: mergedLegs.length,
        });

        totalDurationSec += stagePlan.totalDurationSec;
        totalWaitSec += stagePlan.totalWaitSec;
        totalDistanceMeters += stagePlan.totalDistanceMeters;
        transferCount += stagePlan.transferCount;
        fareYuan += stagePlan.fareYuan;
        curClock = ((stageArriveSec % 86400) + 86400) % 86400;
      }

      if (failed || stages.length !== clean.length - 1) continue;

      const sig = stages
        .map((st) => {
          const stLegs = mergedLegs.slice(st.legStart, st.legEnd);
          if (stLegs.length === 0) return `WALK:${st.fromStationId}-${st.toStationId}`;
          return stLegs
            .map((l) => `${l.lineCode}${l.isThrough ? '+T' : ''}:${l.fromStationId}-${l.toStationId}`)
            .join(',');
        })
        .join('||');
      if (seenSigs.has(sig)) continue;
      seenSigs.add(sig);

      candidates.push({
        id: `MULTI:${sig}@${strat.tag}`,
        tag: strat.tag,
        originId: clean[0],
        destinationId: clean[clean.length - 1],
        waypointIds: clean,
        stages,
        totalDurationSec,
        totalWaitSec,
        totalDistanceMeters,
        transferCount,
        fareYuan,
        fareParts: mergedFareParts,
        isWalkOnly: mergedLegs.length === 0 && mergedSegments.length > 0,
        segments: mergedSegments,
        legs: mergedLegs,
        edgeIds: mergedEdgeIds,
        stationIds: mergedStationIds,
        tripIndices: mergedTripIndices,
      });
    }

    candidates.sort((a, b) => {
      if (a.totalDurationSec !== b.totalDurationSec) return a.totalDurationSec - b.totalDurationSec;
      if (a.transferCount !== b.transferCount) return a.transferCount - b.transferCount;
      return a.totalWaitSec - b.totalWaitSec;
    });
    if (candidates.length > 0) {
      candidates[0].tag = '时间最短';
    }
    let seenFastest = false;
    for (const plan of candidates) {
      if (plan.tag === '时间最短') {
        if (!seenFastest) seenFastest = true;
        else plan.tag = '备选方案';
      }
    }
    return candidates;
  }
}
