import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEdgeRuntimeGeoms, decodeTimetableBinary } from '../src/core/dataLoader';
import { RoutePlanner } from '../src/core/routePlanner';
import { TRAIN_FLAG_STOPPED, TRAIN_STRIDE, TrainSimulator } from '../src/core/trainSimulator';
import type { NetworkData } from '../src/core/types';

function loadLocalNetwork(): NetworkData {
  const fp = path.resolve('public/data/network.json');
  return JSON.parse(fs.readFileSync(fp, 'utf8')) as NetworkData;
}

function loadLocalTimetable(cal: 'weekday' | 'weekend') {
  const fp = path.resolve(`public/data/timetable_${cal}.bin`);
  const nodeBuf = fs.readFileSync(fp);
  const ab = nodeBuf.buffer.slice(nodeBuf.byteOffset, nodeBuf.byteOffset + nodeBuf.byteLength);
  return decodeTimetableBinary(ab, cal);
}

describe('Beijing Rail Time Map core invariants', () => {
  const net = loadLocalNetwork();
  const weekdayTt = loadLocalTimetable('weekday');
  const weekendTt = loadLocalTimetable('weekend');
  const { byPairKey } = buildEdgeRuntimeGeoms(net);

  it('loads complete procedural network geometry with distances and transfers', () => {
    expect(net.lines.length).toBe(32);
    expect(net.stations.length).toBeGreaterThan(440);
    expect(net.edges.length).toBeGreaterThan(520);
    expect(net.transfers.length).toBeGreaterThan(150);

    for (const e of net.edges) {
      expect(e.waypoints.length).toBeGreaterThanOrEqual(4);
      expect(e.arcLength).toBeGreaterThan(0);
      expect(e.nominalDurationSec).toBeGreaterThan(0);
      expect(e.displayMin).toBeGreaterThanOrEqual(1);
    }

    // Zero zig-zag station coordinate inversions across all 32 lines
    const byLine = new Map<string, typeof net.edges>();
    for (const e of net.edges) {
      const arr = byLine.get(e.lineCode) ?? [];
      arr.push(e);
      byLine.set(e.lineCode, arr);
    }
    let zigzags = 0;
    for (const list of byLine.values()) {
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1];
        const b = list[i];
        if (a.toStationId !== b.fromStationId) continue;
        const p0 = net.stations[a.fromStationId];
        const p1 = net.stations[a.toStationId];
        const p2 = net.stations[b.toStationId];
        const l1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const l2 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        if (l1 > 1 && l2 > 1) {
          const cos = ((p1.x - p0.x) * (p2.x - p1.x) + (p1.y - p0.y) * (p2.y - p1.y)) / (l1 * l2);
          if (cos < -0.55) zigzags++;
        }
      }
    }
    expect(zigzags).toBe(0);
  });

  it('decodes weekday and weekend binary timetables with short-turn 区间车 distinction', () => {
    expect(weekdayTt.tripCount).toBeGreaterThan(10000);
    expect(weekendTt.tripCount).toBeGreaterThan(7000);
    expect(weekdayTt.tripCount).toBeGreaterThan(weekendTt.tripCount);

    const shortTurnPatterns = weekdayTt.patterns.filter((p) => p.isShortTurn);
    expect(shortTurnPatterns.length).toBeGreaterThan(50);

    // Check Xinfadi on Line 19 (user's Railbox reference station!)
    const xinfadi = net.stations.find((s) => s.name === '新发地');
    expect(xinfadi).toBeDefined();
    const l19Dirs = weekdayTt.stationIndex.get(xinfadi!.id)?.get('M19');
    expect(l19Dirs).toBeDefined();
    expect([...l19Dirs!.keys()].length).toBeGreaterThanOrEqual(2);
    const northDeps = l19Dirs!.get('北行') ?? [];
    expect(northDeps.length).toBeGreaterThan(100);

    // Official parity check: Line 10 Shilihe 内环 (loop next-lap terminus & full-loop distinction)
    const shilihe = net.stations.find((s) => s.name === '十里河')!;
    const bagou = net.stations.find((s) => s.name === '巴沟')!;
    const chengshousi = net.stations.find((s) => s.name === '成寿寺')!;
    const l10Deps = weekdayTt.stationIndex.get(shilihe.id)?.get('M10')?.get('内环') ?? [];
    const dep0725 = l10Deps.find((d) => d.departSec === 7 * 3600 + 25 * 60);
    const dep0822 = l10Deps.find((d) => d.departSec === 8 * 3600 + 22 * 60);
    const dep0909 = l10Deps.find((d) => d.departSec === 9 * 3600 + 9 * 60);
    expect(dep0725?.isShortTurn).toBe(false);
    expect(dep0725?.isLoop).toBe(true);
    expect(dep0822?.isShortTurn).toBe(true);
    expect(dep0822?.terminusStationId).toBe(bagou.id);
    expect(dep0909?.isShortTurn).toBe(true);
    expect(dep0909?.terminusStationId).toBe(chengshousi.id);

    // Official parity check: Line 6 Luyang 西行 (express 07:19, Changying 2-min layover 12:14, no phantom 08:00)
    const luyang = net.stations.find((s) => s.name === '潞阳')!;
    const changying = net.stations.find((s) => s.name === '常营')!;
    const haidianWuluju = net.stations.find((s) => s.name === '海淀五路居')!;
    const l6Deps = weekdayTt.stationIndex.get(luyang.id)?.get('M6')?.get('西行') ?? [];
    expect(l6Deps.find((d) => d.departSec === 7 * 3600 + 19 * 60)?.isExpress).toBe(true);
    expect(l6Deps.find((d) => d.departSec === 8 * 3600)).toBeUndefined();
    expect(l6Deps.find((d) => d.departSec === 12 * 3600 + 14 * 60)?.stoppingTimes?.[changying.id]).toBe(2);
    expect(l6Deps.find((d) => d.departSec === 22 * 3600 + 57 * 60)?.terminusStationId).toBe(haidianWuluju.id);
  });

  it('simulates live trains with exact station alignment at timetable timestamps and midnight wrap', () => {
    const sim = new TrainSimulator(net, byPairKey);

    // Morning peak 08:15 should have hundreds of active trains across Beijing
    const peakCount = sim.update(weekdayTt, 8 * 3600 + 15 * 60, false, true, null, null);
    expect(peakCount).toBeGreaterThan(250);

    // Pick a known trip and verify that at its exact departure timestamp from station k,
    // the train sits precisely on station k coordinates with STOPPED flag set
    const tripIdx = 500;
    const pat = weekdayTt.patterns[weekdayTt.tripPatternId[tripIdx]];
    const stopOff = weekdayTt.tripStopOffset[tripIdx];
    const checkStopIdx = Math.min(2, pat.stationIds.length - 1);
    const exactSec = weekdayTt.tripStartSec[tripIdx] + weekdayTt.stopRelSec[stopOff + checkStopIdx];
    const expectedSt = net.stations[pat.stationIds[checkStopIdx]];

    const cnt = sim.update(weekdayTt, exactSec % 86400, false, true, tripIdx, null);
    let foundIdx = -1;
    for (let i = 0; i < cnt; i++) {
      if (sim.activeTripIds[i] === tripIdx) {
        foundIdx = i;
        break;
      }
    }
    expect(foundIdx).toBeGreaterThanOrEqual(0);
    const base = foundIdx * TRAIN_STRIDE;
    const distErr = Math.hypot(sim.buffer[base] - expectedSt.x, sim.buffer[base + 1] - expectedSt.y);
    expect(distErr).toBeLessThan(0.5);
    expect(sim.buffer[base + 6] & TRAIN_FLAG_STOPPED).toBe(TRAIN_FLAG_STOPPED);

    // Post-midnight wrap: 00:05 should still render late-night 24:05 trains
    const midnightCount = sim.update(weekdayTt, 5 * 60, true, true, null, null);
    expect(midnightCount).toBeGreaterThan(0);
  });

  it('plans multi-strategy routes with per-segment durations, long transfers, and real distances', () => {
    const planner = new RoutePlanner(net);
    const xizhimen = net.stations.find((s) => s.name === '西直门')!;
    const guomao = net.stations.find((s) => s.name === '国贸')!;
    const xinfadi = net.stations.find((s) => s.name === '新发地')!;
    const beijingWest = net.stations.find((s) => s.name === '北京西站')!;

    const plans1 = planner.planRoutes(xizhimen.id, guomao.id, weekdayTt, 8 * 3600 + 30 * 60);
    expect(plans1.length).toBeGreaterThanOrEqual(2);
    expect(plans1[0].tag).toBe('时间最短');
    expect(plans1[0].totalDistanceMeters).toBeGreaterThan(8000);
    expect(plans1[0].totalDurationSec).toBeGreaterThan(900);
    expect(plans1[0].segments.every((s) => s.durationSec > 0)).toBe(true);
    expect(plans1[0].tripIndices.size).toBeGreaterThanOrEqual(1);

    const plans2 = planner.planRoutes(xinfadi.id, beijingWest.id, weekdayTt, 9 * 3600);
    expect(plans2.length).toBeGreaterThanOrEqual(1);
    expect(plans2[0].segments.some((s) => s.kind === 'transfer')).toBe(true);
    expect(plans2[0].totalDistanceMeters).toBeGreaterThan(6000);
  });
});
