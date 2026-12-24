import type { FarePart, NetworkData, RouteLegSummary } from './types';

/** Official Beijing integrated metro distance fare table (元) */
export function integratedMetroFare(distanceMeters: number): number {
  const km = Math.max(0.1, distanceMeters / 1000);
  if (km <= 6) return 3;
  if (km <= 12) return 4;
  if (km <= 22) return 5;
  if (km <= 32) return 6;
  return 6 + Math.ceil((km - 32) / 20);
}

/**
 * Separate non-integrated Beijing Rail lines (matching BJMINI.ai Notice #3):
 * 市郊铁路、西郊线、亦庄T1线、首都机场线与大兴机场线不并网计费
 */
export const SEPARATE_FARE_LINES = new Set([
  'M29', // 西郊线
  'T1', // 亦庄T1线
  'M34', // 首都机场线
  'M35', // 大兴机场线
  'SR_S1', // 城市副中心线
  'SR_S2', // 市郊S2线
  'SR_S5', // 怀密线
  'SR_S6', // 通密线
]);

export function calculateRouteFare(
  net: NetworkData,
  legs: RouteLegSummary[],
  shortestIntegratedDistM?: (fromStationId: number, toStationId: number) => number | null,
): { fareYuan: number; fareParts: FarePart[] } {
  if (legs.length === 0) {
    return { fareYuan: 0, fareParts: [] };
  }

  const fareParts: FarePart[] = [];
  let integratedDistM = 0;
  let integratedFromId: number | null = null;
  let integratedToId: number | null = null;

  const flushIntegrated = () => {
    if (integratedDistM > 0) {
      let billableDistM = integratedDistM;
      if (shortestIntegratedDistM && integratedFromId !== null && integratedToId !== null) {
        const minDist = shortestIntegratedDistM(integratedFromId, integratedToId);
        if (minDist !== null && minDist < billableDistM) {
          billableDistM = minDist;
        }
      }
      const yuan = integratedMetroFare(billableDistM);
      fareParts.push({ label: '地铁并网', yuan, separate: false });
      integratedDistM = 0;
      integratedFromId = null;
      integratedToId = null;
    }
  };

  for (const leg of legs) {
    if (!SEPARATE_FARE_LINES.has(leg.lineCode)) {
      if (integratedFromId === null) integratedFromId = leg.fromStationId;
      integratedToId = leg.toStationId;
      integratedDistM += leg.distanceMeters;
      continue;
    }

    // Separate-fare lines break integrated fare continuity (must exit & re-enter)
    flushIntegrated();

    if (leg.lineCode === 'M34') {
      // Consecutive M34 legs (e.g. T2→三元桥→T3 direction reversal on the same ticket) charge ¥25 once
      const prev = fareParts[fareParts.length - 1];
      if (!prev || prev.label !== '首都机场线') {
        fareParts.push({ label: '首都机场线', yuan: 25, separate: true });
      }
    } else if (leg.lineCode === 'M35') {
      const fromName = net.stations[leg.fromStationId]?.name ?? '';
      const toName = net.stations[leg.toStationId]?.name ?? '';
      const involvesAirport = fromName.includes('大兴机场') || toName.includes('大兴机场');
      const involvesCaoqiao = fromName.includes('草桥') || toName.includes('草桥');
      // Official Beijing Daxing Airport Express ordinary fares:
      // 草桥↔大兴新城 ¥10 | 大兴新城↔大兴机场 ¥25 | 草桥↔大兴机场 ¥35
      const yuan = involvesAirport ? (involvesCaoqiao ? 35 : 25) : 10;
      fareParts.push({ label: '大兴机场线', yuan, separate: true });
    } else if (leg.lineCode === 'M29') {
      const yuan = integratedMetroFare(leg.distanceMeters);
      fareParts.push({ label: '西郊线', yuan, separate: true });
    } else if (leg.lineCode === 'T1') {
      const yuan = integratedMetroFare(leg.distanceMeters);
      fareParts.push({ label: '亦庄T1线', yuan, separate: true });
    } else if (leg.lineCode === 'SR_S2') {
      const yuan = leg.stopCount <= 1 ? 6 : 7;
      fareParts.push({ label: '市郊S2线', yuan, separate: true });
    } else if (leg.lineCode.startsWith('SR_')) {
      const lineName = net.lines.find((l) => l.code === leg.lineCode)?.name ?? '市郊铁路';
      const raw = integratedMetroFare(leg.distanceMeters);
      const yuan = leg.lineCode === 'SR_S5' ? Math.min(12, raw) : raw;
      fareParts.push({ label: lineName, yuan, separate: true });
    }
  }

  flushIntegrated();

  const fareYuan = fareParts.reduce((acc, p) => acc + p.yuan, 0);
  return { fareYuan, fareParts };
}
