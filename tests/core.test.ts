import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildEdgeRuntimeGeoms, decodeTimetableBinary } from '../src/core/dataLoader';
import { BEIJING_OVERTIME_LIMIT_SEC, calculateRouteFare } from '../src/core/fareCalculator';
import { RoutePlanner } from '../src/core/routePlanner';
import { TRAIN_FLAG_STOPPED, TRAIN_STRIDE, TrainSimulator } from '../src/core/trainSimulator';
import type { NetworkData } from '../src/core/types';

function loadLocalNetwork(): NetworkData {
  const gzFp = path.resolve('public/data/network.json.gz');
  const raw = fs.existsSync(gzFp)
    ? zlib.gunzipSync(fs.readFileSync(gzFp)).toString('utf8')
    : fs.readFileSync(path.resolve('public/data/network.json'), 'utf8');
  return JSON.parse(raw) as NetworkData;
}

function loadLocalTimetable(cal: 'weekday' | 'weekend') {
  const gzFp = path.resolve(`public/data/timetable_${cal}.bin.gz`);
  const nodeBuf = fs.existsSync(gzFp)
    ? zlib.gunzipSync(fs.readFileSync(gzFp))
    : fs.readFileSync(path.resolve(`public/data/timetable_${cal}.bin`));
  const ab = nodeBuf.buffer.slice(nodeBuf.byteOffset, nodeBuf.byteOffset + nodeBuf.byteLength);
  return decodeTimetableBinary(ab, cal);
}

describe('Beijing Rail Time Map core invariants', () => {
  const net = loadLocalNetwork();
  const weekdayTt = loadLocalTimetable('weekday');
  const weekendTt = loadLocalTimetable('weekend');
  const { byPairKey } = buildEdgeRuntimeGeoms(net);

  it('loads complete procedural network geometry with distances and transfers', () => {
    expect(net.lines.length).toBe(33);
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
    // Regular stations sit within 0.5pt of station center; parallel-track transfer rings sit on their exact track centerline (<= 8pt)
    expect(distErr).toBeLessThan(expectedSt.lines.length >= 2 ? 8.0 : 0.8);
    expect(sim.buffer[base + 6] & TRAIN_FLAG_STOPPED).toBe(TRAIN_FLAG_STOPPED);

    // Post-midnight wrap: 00:05 should still render late-night 24:05 trains
    const midnightCount = sim.update(weekdayTt, 5 * 60, true, true, null, null);
    expect(midnightCount).toBeGreaterThan(0);

    // Express train pass-through (越行) & nextStoppingStationId check on Line 6 07:19 express
    const luyang = net.stations.find((s) => s.name === '潞阳')!;
    const l6Exp = weekdayTt.stationIndex
      .get(luyang.id)
      ?.get('M6')
      ?.get('西行')
      ?.find((d) => d.departSec === 7 * 3600 + 19 * 60);
    expect(l6Exp).toBeDefined();
    const expPat = weekdayTt.patterns[l6Exp!.patternId];
    expect(expPat.skipStationIds?.length ?? 0).toBeGreaterThan(0);
    // Sample while passing the first skipped station
    const firstSkipId = expPat.skipStationIds![0];
    const skipStopIdx = expPat.stationIds.indexOf(firstSkipId);
    const passSec =
      weekdayTt.tripStartSec[l6Exp!.tripIndex] +
      weekdayTt.stopRelSec[weekdayTt.tripStopOffset[l6Exp!.tripIndex] + skipStopIdx] -
      15;
    const detail = sim.getTripDetail(weekdayTt, l6Exp!.tripIndex, passSec);
    expect(detail?.isExpress).toBe(true);
    expect(detail?.isPassingSkipped).toBe(true);
    expect(detail?.passingStationId).toBe(firstSkipId);
    expect(expPat.skipStationIds).not.toContain(detail?.nextStoppingStationId);

    // Express pass-through must NEVER stop or decelerate to zero at ANY skipped station (single or multi-skip)
    const s202 = weekdayTt.patterns.find((p) => p.trainNo === 'S202')!;
    const s202TripIdx = Array.from({ length: weekdayTt.tripCount }, (_, i) => i).find(
      (i) => weekdayTt.tripPatternId[i] === s202.id,
    )!;
    const bdlId = s202.skipStationIds![0];
    const bdlIdx = s202.stationIds.indexOf(bdlId);
    const bdlSec =
      weekdayTt.tripStartSec[s202TripIdx] +
      weekdayTt.stopRelSec[weekdayTt.tripStopOffset[s202TripIdx] + bdlIdx];
    const beforeBdl = sim.getTripDetail(weekdayTt, s202TripIdx, bdlSec - 5)!;
    const afterBdl = sim.getTripDetail(weekdayTt, s202TripIdx, bdlSec + 5)!;
    expect(beforeBdl.isStopped).toBe(false);
    expect(afterBdl.isStopped).toBe(false);
    expect(Math.hypot(afterBdl.x - beforeBdl.x, afterBdl.y - beforeBdl.y)).toBeGreaterThan(0.35);

    // Also verify exact non-stop speed through M6 first skipped station (stop -> skip -> skip)
    const m6Before = sim.getTripDetail(weekdayTt, l6Exp!.tripIndex, passSec + 10)!;
    const m6After = sim.getTripDetail(weekdayTt, l6Exp!.tripIndex, passSec + 20)!;
    expect(m6Before.isStopped).toBe(false);
    expect(m6After.isStopped).toBe(false);
    expect(Math.hypot(m6After.x - m6Before.x, m6After.y - m6Before.y)).toBeGreaterThan(1.5);
  });

  it('aligns Tongzhou Beiguan, straight Caoqiao M19 track, S2 without Huangtudian, and 12306 suburban train numbers', () => {
    // 运河商务区 (renamed from 通州北关) positioned directly on transfer marker & serves M6/M22
    expect(net.stations.some((s) => s.name === '通州北关')).toBe(false);
    const yhs = net.stations.find((s) => s.name === '运河商务区')!;
    expect(Math.hypot(yhs.x - 1931.87, yhs.y - 1176.0)).toBeLessThan(0.5);
    expect(yhs.lines).toEqual(expect.arrayContaining(['M6', 'M22']));

    // Line 22 (Pinggu Line): 20 stations, 管庄 10-min transfer, 北运河东 15-min transfer + 临近北京通州站, 石门 临近顺义站
    expect(net.stations.filter((s) => s.lines.includes('M22')).length).toBe(20);
    const guanzhuang = net.stations.find((s) => s.name === '管庄')!;
    const gzXfer = net.transfers.find(
      (t) => t.stationId === guanzhuang.id && t.fromLine === 'M1' && t.toLine === 'M22',
    );
    expect(gzXfer?.walkSec).toBe(600);
    expect(gzXfer?.isLong).toBe(true);
    const byhd = net.stations.find((s) => s.name === '北运河东')!;
    const byhdXfer = net.transfers.find(
      (t) => t.stationId === byhd.id && t.fromLine === 'M6' && t.toLine === 'M22',
    );
    expect(byhdXfer?.walkSec).toBe(900);
    expect(byhdXfer?.isLong).toBe(true);
    expect(byhd.nearRailwayName).toBe('北京通州站');
    const shimen = net.stations.find((s) => s.name === '石门')!;
    expect(shimen.symbolType).toBe('metro_near_railway');
    expect(shimen.nearRailwayName).toBe('顺义站');
    const yongshun = net.stations.find((s) => s.name === '永顺')!;
    const ysYhEdge = net.edges.find(
      (e) =>
        e.lineCode === 'M22' &&
        ((e.fromStationId === yongshun.id && e.toStationId === yhs.id) ||
          (e.fromStationId === yhs.id && e.toStationId === yongshun.id)),
    )!;
    expect(ysYhEdge.displayMin).toBe(2);
    expect(ysYhEdge.badgeX).toBeDefined();

    // M19 草桥-新发地 stays strictly vertical without bending into transfer center
    const cq = net.stations.find((s) => s.name === '草桥')!;
    const xfd = net.stations.find((s) => s.name === '新发地')!;
    const e19 = net.edges.find(
      (e) =>
        e.lineCode === 'M19' &&
        ((e.fromStationId === cq.id && e.toStationId === xfd.id) ||
          (e.fromStationId === xfd.id && e.toStationId === cq.id)),
    )!;
    expect(Math.abs(e19.waypoints[0] - e19.waypoints[e19.waypoints.length - 2])).toBeLessThan(0.3);

    // S2 line no longer serves 黄土店站; runs 南口站—八达岭站—延庆站 and Fri-Mon/Holiday 康庄站—沙城站
    expect(net.stations.some((s) => s.name.includes('黄土店'))).toBe(false);
    expect(net.stations.some((s) => s.name === '康庄站')).toBe(true);
    expect(net.stations.some((s) => s.name === '沙城站')).toBe(true);
    const s2TrainNos = new Set(weekdayTt.patterns.filter((p) => p.lineCode === 'SR_S2').map((p) => p.trainNo));
    expect(s2TrainNos.has('S201')).toBe(true);
    expect(s2TrainNos.has('S202')).toBe(true);
    const s2WeekendNos = new Set(weekendTt.patterns.filter((p) => p.lineCode === 'SR_S2').map((p) => p.trainNo));
    expect(s2WeekendNos.has('S287')).toBe(true);
    expect(s2WeekendNos.has('S288')).toBe(true);

    // Authentic .ai OCG 101 transfer durations & out-of-station transfers
    const taipingqiao = net.stations.find((s) => s.name === '太平桥')!;
    const fuxingmen = net.stations.find((s) => s.name === '复兴门')!;
    const tpFx = net.transfers.find(
      (t) =>
        (t.stationId === taipingqiao.id && t.toStationId === fuxingmen.id) ||
        (t.stationId === fuxingmen.id && t.toStationId === taipingqiao.id),
    );
    expect(tpFx?.walkSec).toBe(900); // 15 min per BJMINI.ai
    expect(tpFx?.isVirtual).toBe(true);

    const pinganli = net.stations.find((s) => s.name === '平安里')!;
    const pal419 = net.transfers.find(
      (t) =>
        t.stationId === pinganli.id &&
        (t.toStationId ?? t.stationId) === pinganli.id &&
        ((t.fromLine === 'M4' && t.toLine === 'M19') || (t.fromLine === 'M19' && t.toLine === 'M4')),
    );
    expect(pal419?.walkSec).toBe(600); // 10 min per BJMINI.ai

    const rongchang = net.stations.find((s) => s.name === '荣昌东街')!;
    const rcYizT1 = net.transfers.find(
      (t) =>
        t.stationId === rongchang.id &&
        (t.toStationId ?? t.stationId) === rongchang.id &&
        ((t.fromLine === 'M24' && t.toLine === 'T1') || (t.fromLine === 'T1' && t.toLine === 'M24')),
    );
    expect(rcYizT1?.walkSec).toBe(600); // 10 min per BJMINI.ai
    expect(rcYizT1?.isVirtual).toBe(true); // Out-of-station transfer (出站换乘)

    // Authentic .ai OCG 101 edge time: Daxing Airport <-> Daxing Xincheng = 14 min (and official ¥25 fare!)
    const daxingAir = net.stations.find((s) => s.name === '大兴机场')!;
    const daxingXc = net.stations.find((s) => s.name === '大兴新城')!;
    const m35Edge = net.edges.find(
      (e) =>
        e.lineCode === 'M35' &&
        ((e.fromStationId === daxingAir.id && e.toStationId === daxingXc.id) ||
          (e.fromStationId === daxingXc.id && e.toStationId === daxingAir.id)),
    )!;
    expect(m35Edge.displayMin).toBe(14);

    // All 4 suburban railways carry official 12306 train numbers (S101/S111, S501, S601/S611)
    const allTrainNos = new Set(weekdayTt.patterns.map((p) => p.trainNo).filter(Boolean));
    for (const no of ['S101', 'S111', 'S201', 'S501', 'S601', 'S611']) {
      expect(allTrainNos.has(no)).toBe(true);
    }

    // Suburban multi-minute layover simulation: S111 arrives Beijing West at 19:44, dwells 16 min, departs 20:00!
    const bjWestSr = net.stations.find((s) => s.name === '北京西站' && s.lines.includes('SR_S1'))!;
    const s111Dep = weekdayTt.stationIndex
      .get(bjWestSr.id)
      ?.get('SR_S1')
      ?.get('东行 · 开往 乔庄东站')
      ?.find((d) => d.trainNo === 'S111');
    expect(s111Dep).toBeDefined();
    expect(s111Dep?.stoppingTimes?.[bjWestSr.id]).toBe(16);
    const simCheck = new TrainSimulator(net, byPairKey);
    // At 19:50 (during 19:44..20:00 layover), S111 MUST be parked at 北京西站 with layoverMinutes = 16!
    const s111At1950 = simCheck.getTripDetail(weekdayTt, s111Dep!.tripIndex, 19 * 3600 + 50 * 60);
    expect(s111At1950?.isStopped).toBe(true);
    expect(s111At1950?.layoverStationId).toBe(bjWestSr.id);
    expect(s111At1950?.layoverMinutes).toBe(16);
    expect(Math.hypot(s111At1950!.x - bjWestSr.x, s111At1950!.y - bjWestSr.y)).toBeLessThan(2.0);
    // At 19:39 (running from 衙门口东 19:34 -> 北京西站 19:44), S111 is moving and nextArrivalSec is 19:44 (NOT 20:00!)
    const s111At1939 = simCheck.getTripDetail(weekdayTt, s111Dep!.tripIndex, 19 * 3600 + 39 * 60);
    expect(s111At1939?.isStopped).toBe(false);
    expect(s111At1939?.nextArrivalSec).toBe(19 * 3600 + 44 * 60);

    // M10 首经贸 <-> 丰台站 curved closed-loop slicing (never falls back to 2-point straight line!)
    const sjm = net.stations.find((s) => s.name === '首经贸')!;
    const ftz = net.stations.find((s) => s.name === '丰台站')!;
    const m10Curve = net.edges.find(
      (e) =>
        e.lineCode === 'M10' &&
        ((e.fromStationId === sjm.id && e.toStationId === ftz.id) ||
          (e.fromStationId === ftz.id && e.toStationId === sjm.id)),
    )!;
    expect(m10Curve.waypoints.length / 2).toBeGreaterThanOrEqual(10);

    // Parallel SR_S5 (red upper) vs SR_S6 (green lower) separation at 雁栖湖站 & 怀柔北站
    const yqhS5 = net.stations.find((s) => s.name === '雁栖湖站' && s.lines.includes('SR_S5'))!;
    const yqhS6 = net.stations.find((s) => s.name === '雁栖湖站' && s.lines.includes('SR_S6'))!;
    expect(yqhS5.id).not.toBe(yqhS6.id);
    expect(yqhS6.y).toBeGreaterThan(yqhS5.y + 5);

    // Stitched continuous 房-9跨线车 through-running trains (苏庄 -> 国家图书馆, 24 stops, keeps M25 orange body)
    const suzhuang = net.stations.find((s) => s.name === '苏庄')!;
    const natLib = net.stations.find((s) => s.name === '国家图书馆')!;
    const fang9Deps =
      weekdayTt.stationIndex
        .get(suzhuang.id)
        ?.get('M25')
        ?.get('进城')
        ?.filter((d) => d.isThrough) ?? [];
    expect(fang9Deps.length).toBeGreaterThanOrEqual(9);
    expect(fang9Deps[0].terminusStationId).toBe(natLib.id);
    const fang9OnLine9 = simCheck.getTripDetail(weekdayTt, fang9Deps[0].tripIndex, 8 * 3600 + 10 * 60);
    expect(fang9OnLine9?.isThrough).toBe(true);
    expect(fang9OnLine9?.lineCode).toBe('M25'); // Keeps Fangshan orange rolling stock on Line 9!

    // Loop train seamless continuation + loop seam route planning (西直门 -> 积水潭 -> 东直门 at 20:45!)
    const xizhimen = net.stations.find((s) => s.name === '西直门')!;
    const dongzhimen = net.stations.find((s) => s.name === '东直门')!;
    const xzmInner19 =
      weekdayTt.stationIndex
        .get(xizhimen.id)
        ?.get('M2')
        ?.get('内环')
        ?.filter((d) => d.departSec >= 19 * 3600 && d.departSec < 20 * 3600) ?? [];
    // Official Beijing Subway Xizhimen Inner Loop 19:00..19:58 MUST include depot-return blue-circle 19:00/19:09/19:20/19:44!
    const depotMins19 = xzmInner19.filter((d) => d.isShortTurn).map((d) => Math.floor((d.departSec % 3600) / 60));
    expect(depotMins19).toEqual(expect.arrayContaining([0, 9, 20, 44]));

    const loopPlanner = new RoutePlanner(net);
    const xzmToDzm = loopPlanner.planRoutes(xizhimen.id, dongzhimen.id, weekdayTt, 20 * 3600 + 45 * 60);
    expect(xzmToDzm[0].legs[0].lineCode).toBe('M2');
    expect(xzmToDzm[0].legs[0].direction).toBe('内环');
    expect(xzmToDzm[0].legs[0].stopCount).toBe(5);
    expect(xzmToDzm[0].totalWaitSec).toBeLessThanOrEqual(10 * 60); // Boards 20:49 inner loop (wait 4 min, NOT 39 min outer loop!)

    const m2LoopTrip = Array.from({ length: weekdayTt.tripCount }, (_, i) => i).find(
      (i) => weekdayTt.patterns[weekdayTt.tripPatternId[i]].lineCode === 'M2' &&
        weekdayTt.patterns[weekdayTt.tripPatternId[i]].isLoop &&
        weekdayTt.tripStartSec[i] >= 8 * 3600 &&
        weekdayTt.tripStartSec[i] <= 9 * 3600,
    )!;
    const m2NextLap = simCheck.findLoopContinuation(weekdayTt, m2LoopTrip, weekdayTt.tripEndSec[m2LoopTrip]);
    expect(m2NextLap).toBeGreaterThanOrEqual(0);
    expect(m2NextLap).not.toBe(m2LoopTrip);
  });

  it('plans multi-strategy routes with direct walk fix, official Beijing fares, and per-station breakdowns', () => {
    const planner = new RoutePlanner(net);
    const xizhimen = net.stations.find((s) => s.name === '西直门')!;
    const guomao = net.stations.find((s) => s.name === '国贸')!;
    const xinfadi = net.stations.find((s) => s.name === '新发地')!;
    const beijingWest = net.stations.find((s) => s.name === '北京西站')!;
    const taipingqiao = net.stations.find((s) => s.name === '太平桥')!;
    const fuxingmen = net.stations.find((s) => s.name === '复兴门')!;
    const t3 = net.stations.find((s) => s.name === '3号航站楼')!;

    // Bug fix: 太平桥 -> 复兴门 walks directly without forcing a 2-stop subway detour!
    const walkPlans = planner.planRoutes(taipingqiao.id, fuxingmen.id, weekdayTt, 9 * 3600);
    expect(walkPlans[0].isWalkOnly).toBe(true);
    expect(walkPlans[0].legs.length).toBe(0);
    expect(walkPlans[0].totalDurationSec).toBe(900); // 15 min per BJMINI.ai
    expect(walkPlans[0].fareYuan).toBe(0);

    // Daxing Airport -> Daxing Xincheng: 14 min pure ride (matching BJMINI.ai!), ¥25 fare, wait time separated explicitly
    const daxingAir = net.stations.find((s) => s.name === '大兴机场')!;
    const daxingXc = net.stations.find((s) => s.name === '大兴新城')!;
    const daxingPlans = planner.planRoutes(daxingAir.id, daxingXc.id, weekdayTt, 10 * 3600 + 8 * 60);
    expect(daxingPlans[0].totalDurationSec).toBe(14 * 60);
    expect(daxingPlans[0].fareYuan).toBe(25);
    expect(daxingPlans[0].totalWaitSec).toBeGreaterThanOrEqual(0);

    // Integrated metro fare & per-station leg stops
    const plans1 = planner.planRoutes(xizhimen.id, guomao.id, weekdayTt, 8 * 3600 + 30 * 60);
    expect(plans1.length).toBeGreaterThanOrEqual(2);
    expect(plans1[0].tag).toBe('时间最短');
    expect(plans1[0].fareYuan).toBeGreaterThanOrEqual(4);
    expect(plans1[0].fareYuan).toBeLessThanOrEqual(7);
    expect(plans1[0].legs[0].stops.length).toBeGreaterThanOrEqual(2);
    expect(plans1[0].totalDistanceMeters).toBeGreaterThan(8000);
    expect(plans1[0].totalDurationSec).toBeGreaterThan(900);
    expect(plans1[0].segments.every((s) => s.durationSec > 0)).toBe(true);
    expect(plans1[0].tripIndices.size).toBeGreaterThanOrEqual(1);

    // Separate-fare Capital Airport Express (+¥25 on top of metro fare)
    const airportPlans = planner.planRoutes(xizhimen.id, t3.id, weekdayTt, 9 * 3600);
    expect(airportPlans[0].fareYuan).toBeGreaterThanOrEqual(28);
    expect(airportPlans[0].fareParts.some((p) => p.separate && p.yuan === 25)).toBe(true);

    const plans2 = planner.planRoutes(xinfadi.id, beijingWest.id, weekdayTt, 9 * 3600);
    expect(plans2.length).toBeGreaterThanOrEqual(1);
    expect(plans2[0].segments.some((s) => s.kind === 'transfer')).toBe(true);
    expect(plans2[0].totalDistanceMeters).toBeGreaterThan(6000);

    // Route-mode train isolation: onlyShowRouteTrains=true renders ONLY the boarded route train(s)!
    const simIso = new TrainSimulator(net, byPairKey);
    const boardTime = plans1[0].legs[0].departSec ?? 8 * 3600 + 35 * 60;
    const allFleetCount = simIso.update(weekdayTt, boardTime, false, true, null, plans1[0].tripIndices, false);
    const onlyRouteCount = simIso.update(weekdayTt, boardTime, false, true, null, plans1[0].tripIndices, true);
    expect(allFleetCount).toBeGreaterThan(50);
    expect(onlyRouteCount).toBeGreaterThanOrEqual(1);
    expect(onlyRouteCount).toBeLessThanOrEqual(plans1[0].tripIndices.size);

    // Regression: 西直门 -> 东直门 at 19:55 must take 5-stop inner loop (16 min) and never bind
    // wrong-way outer-loop short-turn pat#24 (区间→积水潭, 候车39分, 20:35-21:08)
    const dongzhimen = net.stations.find((s) => s.name === '东直门')!;
    const jishuitan = net.stations.find((s) => s.name === '积水潭')!;
    const loopPlans = planner.planRoutes(xizhimen.id, dongzhimen.id, weekdayTt, 19 * 3600 + 55 * 60);
    expect(loopPlans[0].legs[0].lineCode).toBe('M2');
    expect(loopPlans[0].legs[0].stopCount).toBe(5);
    expect(loopPlans[0].totalDurationSec).toBe(16 * 60);
    expect(loopPlans[0].legs[0].direction).not.toBe('外环');
    expect(loopPlans[0].totalWaitSec).toBeLessThan(1200);
    expect(loopPlans[0].legs[0].isShortTurn && loopPlans[0].legs[0].terminusStationId === jishuitan.id).toBeFalsy();

    // Regression: integrated metro fare must use shortest integrated path distance across all candidates
    const changping = net.stations.find((s) => s.name === '昌平')!;
    const jianguomen = net.stations.find((s) => s.name === '建国门')!;
    const cpPlans = planner.planRoutes(changping.id, jianguomen.id, weekdayTt, 9 * 3600);
    const pureMetroCpPlans = cpPlans.filter((p) => !p.fareParts.some((f) => f.separate));
    expect(pureMetroCpPlans.length).toBeGreaterThanOrEqual(2);
    expect(new Set(pureMetroCpPlans.map((p) => p.fareYuan)).size).toBe(1);
    expect(pureMetroCpPlans[0].fareYuan).toBe(7);

    // Regression: late-night unbound legs must be marked with serviceStatus='ended' and last-train hint
    const cpxsk = net.stations.find((s) => s.name === '昌平西山口')!;
    const sdrjy = net.stations.find((s) => s.name === '上地软件园')!;
    const latePlans = planner.planRoutes(cpxsk.id, sdrjy.id, weekdayTt, 23 * 3600 + 46 * 60);
    expect(latePlans.length).toBeGreaterThanOrEqual(1);
    expect(latePlans[0].legs.some((l) => l.serviceStatus === 'ended')).toBe(true);
    expect(
      latePlans[0].legs.every((l) => l.departSec !== undefined || l.serviceStatus !== undefined),
    ).toBe(true);

    // Regression: M34 Capital Airport Express one-way balloon loop (北新桥⇄东直门⇄三元桥→3T→2T→三元桥)
    const m34Edges = net.edges.filter((e) => e.lineCode === 'M34');
    expect(m34Edges.length).toBe(5);
    expect(m34Edges.filter((e) => e.oneWay).length).toBe(3);

    const bxq = net.stations.find((s) => s.name === '北新桥')!;
    const t2 = net.stations.find((s) => s.name === '2号航站楼')!;
    const syq = net.stations.find((s) => s.name === '三元桥')!;
    // 2T -> 3T CANNOT be direct; must go 2T -> 三元桥 -> (transfer) -> 三元桥 -> 3T, still ¥25!
    const t2ToT3 = planner.planRoutes(t2.id, t3.id, weekdayTt, 7 * 3600 + 21 * 60);
    expect(t2ToT3[0].legs.length).toBe(2);
    expect(t2ToT3[0].legs[0].fromStationId).toBe(t2.id);
    expect(t2ToT3[0].legs[0].toStationId).toBe(syq.id);
    expect(t2ToT3[0].legs[1].fromStationId).toBe(syq.id);
    expect(t2ToT3[0].legs[1].toStationId).toBe(t3.id);
    expect(t2ToT3[0].legs[1].departSec!).toBeGreaterThanOrEqual(t2ToT3[0].legs[0].arriveSec!);
    expect(t2ToT3[0].transferCount).toBe(1);
    expect(t2ToT3[0].fareYuan).toBe(25);
    expect(t2ToT3.every((p) => p.transferCount >= 1)).toBe(true);

    // 北新桥 -> 2T goes via 东直门 -> 三元桥 -> 3T -> 2T (4 stops, 0 transfers)
    const bxqToT2 = planner.planRoutes(bxq.id, t2.id, weekdayTt, 7 * 3600 + 21 * 60);
    expect(bxqToT2[0].transferCount).toBe(0);
    expect(bxqToT2[0].legs[0].stopCount).toBe(4);
    expect(bxqToT2[0].legs[0].stops[3].stationId).toBe(t3.id);

    // Every consecutive segment in M34 timetable pattern maps to a real curved edge in byPairKey
    const m34Pat = weekdayTt.patterns.find((p) => p.lineCode === 'M34')!;
    expect(m34Pat.stationIds.length).toBe(8);
    for (let i = 0; i < m34Pat.stationIds.length - 1; i++) {
      expect(byPairKey.has(`M34|${m34Pat.stationIds[i]}|${m34Pat.stationIds[i + 1]}`)).toBe(true);
    }

    // Regression: morning 房-9跨线车 direct 0-transfer plan for 苏庄 -> 国家图书馆 at 07:21 weekday
    const suzhuang = net.stations.find((s) => s.name === '苏庄')!;
    const natLib = net.stations.find((s) => s.name === '国家图书馆')!;
    const f9Plans = planner.planRoutes(suzhuang.id, natLib.id, weekdayTt, 7 * 3600 + 21 * 60);
    const f9Direct = f9Plans.find((p) => p.legs.some((l) => l.isThrough));
    expect(f9Direct).toBeDefined();
    expect(f9Direct!.transferCount).toBe(0);
    expect(f9Direct!.legs[0].waitSec).toBeLessThanOrEqual(120);

    // Regression Bug 1 & 2: 金安桥 S1(M26)<->M6 and S1(M26)<->M11 are both 10-min long transfers,
    // and routes never take an extra M6 hop or cyclic U-turn through 金安桥
    const jinanqiao = net.stations.find((s) => s.name === '金安桥')!;
    const qiaohuying = net.stations.find((s) => s.name === '桥户营')!;
    const gucheng = net.stations.find((s) => s.name === '古城')!;
    const beixinan = net.stations.find((s) => s.name === '北辛安')!;
    const pingguoyuan = net.stations.find((s) => s.name === '苹果园')!;
    const jaqS1M6 = net.transfers.find(
      (t) => t.stationId === jinanqiao.id && t.fromLine === 'M26' && t.toLine === 'M6',
    );
    const jaqS1M11 = net.transfers.find(
      (t) => t.stationId === jinanqiao.id && t.fromLine === 'M26' && t.toLine === 'M11',
    );
    expect(jaqS1M6?.walkSec).toBe(600);
    expect(jaqS1M11?.walkSec).toBe(600);

    const qhyToGc = planner.planRoutes(qiaohuying.id, gucheng.id, weekdayTt, 23 * 3600 + 8 * 60);
    expect(qhyToGc[0].transferCount).toBe(1);
    expect(qhyToGc[0].totalDurationSec).toBe(21 * 60);
    expect(qhyToGc[0].legs.map((l) => l.lineCode)).toEqual(['M26', 'M1']);
    expect(qhyToGc[0].legs[0].toStationId).toBe(pingguoyuan.id);

    const qhyToBxa = planner.planRoutes(qiaohuying.id, beixinan.id, weekdayTt, 23 * 3600 + 8 * 60);
    expect(qhyToBxa[0].transferCount).toBe(1);
    expect(qhyToBxa[0].totalDurationSec).toBe(16 * 60);
    expect(qhyToBxa[0].legs.map((l) => l.lineCode)).toEqual(['M26', 'M11']);
    expect(qhyToBxa.every((p) => !p.legs.some((l) => l.lineCode === 'M6'))).toBe(true);

    // Regression Bug 3: multi-leg 房-9跨线车 seamless merge (阎村东 -> 湾子 @ 07:15:09, plus reverse @ 18:00)
    const yancundong = net.stations.find((s) => s.name === '阎村东')!;
    const wanzi = net.stations.find((s) => s.name === '湾子')!;
    const ycdToWz = planner.planRoutes(yancundong.id, wanzi.id, weekdayTt, 7 * 3600 + 15 * 60 + 9);
    expect(ycdToWz[0].transferCount).toBe(1);
    expect(ycdToWz[0].legs.length).toBe(2);
    expect(ycdToWz[0].legs[0].isThrough).toBe(true);
    expect(ycdToWz[0].legs[0].fromStationId).toBe(yancundong.id);
    expect(ycdToWz[0].legs[0].toStationId).toBe(beijingWest.id);
    expect(ycdToWz[0].legs[1].lineCode).toBe('M7');
    expect(ycdToWz.filter((p) => p.legs[0]?.isThrough && p.legs[1]?.lineCode === 'M7').length).toBe(1);

    const wzToYcd = planner.planRoutes(wanzi.id, yancundong.id, weekdayTt, 18 * 3600);
    const wzThrough = wzToYcd.find((p) => p.legs.some((l) => l.isThrough));
    expect(wzThrough).toBeDefined();
    expect(wzThrough!.transferCount).toBe(1);
    expect(wzThrough!.legs.map((l) => l.lineCode)).toEqual(['M7', 'M9']);

    // Regression Bug 4: all express trains use authentic BJMINI.ai / timetable express jump durations & collapse skipped stops
    const qingnianlu = net.stations.find((s) => s.name === '青年路')!;
    const haojiafu = net.stations.find((s) => s.name === '郝家府')!;
    const hujialou = net.stations.find((s) => s.name === '呼家楼')!;
    const dongxiayuan = net.stations.find((s) => s.name === '东夏园')!;
    const caofang = net.stations.find((s) => s.name === '草房')!;
    const dalianpo = net.stations.find((s) => s.name === '褡裢坡')!;

    // Morning M6 express (both direct @ 07:40 and overtaking earlier local @ 07:38) -> 21 min
    for (const clock of [7 * 3600 + 40 * 60, 7 * 3600 + 38 * 60]) {
      const m6Exp = planner.planRoutes(qingnianlu.id, haojiafu.id, weekdayTt, clock);
      expect(m6Exp[0].totalDurationSec).toBe(21 * 60);
      expect(m6Exp[0].segments.reduce((a, s) => a + s.durationSec, 0)).toBe(21 * 60);
      expect(m6Exp[0].legs[0].isExpress).toBe(true);
      expect(m6Exp[0].legs[0].stopCount).toBe(1);
      expect(m6Exp[0].legs[0].stops[1].skippedCount).toBe(9);
    }

    // Evening M6 westbound express -> 21 min
    const m6EveExp = planner.planRoutes(haojiafu.id, qingnianlu.id, weekdayTt, 17 * 3600 + 50 * 60);
    expect(m6EveExp[0].totalDurationSec).toBe(21 * 60);
    expect(m6EveExp[0].legs[0].isExpress).toBe(true);
    expect(m6EveExp[0].legs[0].stops[1].skippedCount).toBe(9);

    // Midday M6 特别快速 (呼家楼 -> 东夏园 @ 13:00) -> 28 min per BJMINI.ai
    const m6MidExp = planner.planRoutes(hujialou.id, dongxiayuan.id, weekdayTt, 13 * 3600);
    expect(m6MidExp[0].totalDurationSec).toBe(28 * 60);
    expect(m6MidExp[0].legs[0].isExpress).toBe(true);
    expect(m6MidExp[0].legs[0].stopCount).toBe(1);
    expect(m6MidExp[0].legs[0].stops[1].skippedCount).toBe(13);

    // Morning M6 westbound commuter express (草房 -> 褡裢坡 @ 07:40) -> 5 min (vs 7 min local)
    const m6CommExp = planner.planRoutes(caofang.id, dalianpo.id, weekdayTt, 7 * 3600 + 40 * 60);
    expect(m6CommExp[0].totalDurationSec).toBe(5 * 60);
    expect(m6CommExp[0].legs[0].isExpress).toBe(true);

    // Suburban SR_S2 express S202 (延庆站 -> 南口站 skipping 八达岭站) -> 56 min (vs 60 min local)
    const yanqing = net.stations.find((s) => s.name === '延庆站' && s.lines.includes('SR_S2'))!;
    const nankou = net.stations.find((s) => s.name === '南口站' && s.lines.includes('SR_S2'))!;
    const s2Exp = planner.planRoutes(yanqing.id, nankou.id, weekdayTt, 6 * 3600 + 43 * 60);
    expect(s2Exp[0].totalDurationSec).toBe(56 * 60);
    expect(s2Exp[0].legs[0].isExpress).toBe(true);
    expect(s2Exp[0].legs[0].trainNo).toBe('S202');

    // Regression: M14 大望路 <-> 金台路 spans unopened 红庙 with two 2-min OCG 101 badges (2 + 2 = 4 min)
    const dawanglu = net.stations.find((s) => s.name === '大望路')!;
    const jintailu = net.stations.find((s) => s.name === '金台路')!;
    // Line 14 红庙 station is now open: split into independent 大望路-红庙 & 红庙-金台路 edges (2 min each) & M14↔M22 transfer
    const hongmiao = net.stations.find((s) => s.name === '红庙')!;
    expect(hongmiao.lines).toEqual(expect.arrayContaining(['M14', 'M22']));
    const dwlHmEdge = net.edges.find(
      (e) =>
        e.lineCode === 'M14' &&
        ((e.fromStationId === dawanglu.id && e.toStationId === hongmiao.id) ||
          (e.fromStationId === hongmiao.id && e.toStationId === dawanglu.id)),
    )!;
    const hmJtlEdge = net.edges.find(
      (e) =>
        e.lineCode === 'M14' &&
        ((e.fromStationId === hongmiao.id && e.toStationId === jintailu.id) ||
          (e.fromStationId === jintailu.id && e.toStationId === hongmiao.id)),
    )!;
    expect(dwlHmEdge.displayMin).toBe(2);
    expect(hmJtlEdge.displayMin).toBe(2);

    // Network max integrated fare increases to ¥12 with Line 22 (燕山 <-> 平谷 > 132 km)
    const yanshan = net.stations.find((s) => s.name === '燕山')!;
    const pinggu = net.stations.find((s) => s.name === '平谷')!;
    const longPlans = planner.planRoutes(yanshan.id, pinggu.id, weekdayTt, 8 * 3600);
    expect(longPlans[0].fareYuan).toBe(12);

    // Regression: unique "时间最短" tag & exact per-stop timetable arrival alignment on matched regular/loop legs
    const morningLoopPlans = planner.planRoutes(xizhimen.id, dongzhimen.id, weekdayTt, 9 * 3600);
    expect(morningLoopPlans.length).toBeGreaterThan(0);
    expect(morningLoopPlans.filter((p) => p.tag === '时间最短').length).toBeLessThanOrEqual(1);
    for (const leg of morningLoopPlans[0].legs) {
      if (leg.arriveSec !== undefined && leg.stops.length > 0) {
        expect(leg.stops[leg.stops.length - 1].arrivalSec).toBe(leg.arriveSec);
      }
    }

    // Multi-stage itinerary: A -> B -> C -> D chains real timetable arrival clocks across stages
    // AND bills integrated metro once by shortest entry->exit distance (same gate-entry trip!)
    const chaoyangmen = net.stations.find((s) => s.name === '朝阳门')!;
    const gongti = net.stations.find((s) => s.name === '工人体育场')!;
    const sanlitun = net.stations.find((s) => s.name === '团结湖')!;
    const multiPlans = planner.planMultiStageRoutes(
      [chaoyangmen.id, gongti.id, sanlitun.id, guomao.id],
      weekdayTt,
      13 * 3600 + 48 * 60,
    );
    expect(multiPlans.length).toBeGreaterThan(0);
    const mp = multiPlans[0];
    expect(mp.stages?.length).toBe(3);
    expect(mp.waypointIds).toEqual([chaoyangmen.id, gongti.id, sanlitun.id, guomao.id]);
    const directPlans = planner.planRoutes(chaoyangmen.id, guomao.id, weekdayTt, 13 * 3600 + 48 * 60);
    expect(mp.fareYuan).toBe(directPlans[0].fareYuan);
    expect(mp.stages![1].departClockSec).toBeGreaterThanOrEqual(mp.stages![0].departClockSec);
    expect(mp.stages![2].departClockSec).toBeGreaterThanOrEqual(mp.stages![1].departClockSec);
    expect(mp.totalDurationSec).toBe(mp.stages!.reduce((s, st) => s + st.durationSec, 0));

    // Official Beijing metro overtime rule: staying > 4h inside paid zone adds ¥3 surcharge
    const baseFare = calculateRouteFare(net, [
      {
        lineCode: 'M2',
        fromStationId: chaoyangmen.id,
        toStationId: guomao.id,
        stopCount: 3,
        durationSec: BEIJING_OVERTIME_LIMIT_SEC,
        waitSec: 0,
        distanceMeters: 4200,
        stops: [],
      },
    ]);
    expect(baseFare.fareYuan).toBe(3);
    expect(baseFare.fareParts.some((p) => p.label.includes('超时费'))).toBe(false);

    const overtimeFare = calculateRouteFare(net, [
      {
        lineCode: 'M2',
        fromStationId: chaoyangmen.id,
        toStationId: guomao.id,
        stopCount: 3,
        durationSec: BEIJING_OVERTIME_LIMIT_SEC + 60,
        waitSec: 0,
        distanceMeters: 4200,
        stops: [],
      },
    ]);
    expect(overtimeFare.fareYuan).toBe(6);
    expect(overtimeFare.fareParts.some((p) => p.label.includes('超时费') && p.yuan === 3)).toBe(true);
  });
});
