import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import JSON5 from 'json5';
import {
  extractBjminiAi,
  readAiOcgMap,
  writePatchedOcgPdf,
  type PdfPoint,
  type PdfStationMarker,
  type PdfStrokePath,
  type PdfTextItem,
} from './lib/bjmini-pdf.ts';

interface BstStation {
  name: string;
  dist?: number;
}

interface BstLineFile {
  name: string;
  color?: string;
  design_speed?: number;
  stations: BstStation[];
}

interface BstTransferRule {
  from: string;
  to: string;
  minutes: number;
  distance?: number;
  stairs?: number;
  apply_time?: unknown[];
}

interface LineStyleMeta {
  code: string;
  bstFile?: string;
  name: string;
  shortName: string;
  aiColor: string;
  darkColor: string;
  style: 'metro' | 'metro_express' | 'suburban_double' | 'airport' | 'tram';
  isLoop?: boolean;
}

const NAME_ALIASES: Record<string, string[]> = {
  '3号航站楼': ['3号航站楼', 'T3航站楼', '首都机场3号航站楼'],
  '2号航站楼': ['2号航站楼', 'T2航站楼', '首都机场2号航站楼'],
  '大兴机场': ['大兴机场', '大兴机场站'],
  '北京西站': ['北京西站', '北京西'],
  '北京南站': ['北京南站', '北京南'],
  '北京站': ['北京站'],
  '北京朝阳': ['北京朝阳', '朝阳站'],
  '北京丰台站': ['丰台站', '北京丰台站'],
  '丰台站': ['丰台站', '北京丰台站'],
  '清河站': ['清河站', '清河'],
  '欢乐谷景区': ['欢乐谷景区', '欢乐谷'],
  '瑞合庄': ['瑞合庄', '瑞和庄'],
  '林萃桥': ['林萃桥', '林翠桥'],
  '运河商务区': ['运河商务区', '通州北关', '北关'],
  '通州西站': ['通州西站', '通州西'],
  '中仓站': ['中仓站', '中仓'],
  '衙门口东': ['衙门口东', '衙门口东站'],
};

/** Metro stations adjacent to national railway stations -> displayed as "临近{name}" tag */
const RAILWAY_ADJACENT_MAP: Record<string, string> = {
  '北京站': '北京站',
  '北京西站': '北京西站',
  '北京南站': '北京南站',
  '北京北站': '北京北站',
  '西直门': '北京北站',
  '清河站': '清河站',
  '丰台站': '北京丰台站',
  '北京丰台站': '北京丰台站',
  '北京朝阳': '北京朝阳站',
  '朝阳站': '北京朝阳站',
  '亦庄火车站': '亦庄站',
  '大兴机场': '大兴机场站',
  '北运河东': '北京通州站',
  '石门': '顺义站',
};

/** Explicit transfer duration overrides (minutes) matching source/BJMINI.ai & manual verification */
const TRANSFER_MINUTE_OVERRIDES: Record<string, number> = {
  '管庄|M1|M22': 10,
  '管庄|M22|M1': 10,
  '北运河东|M6|M22': 15,
  '北运河东|M22|M6': 15,
};

function normalizeName(name: string): string {
  return name.replace(/\s+/g, '').replace(/（.*?）|\(.*?\)/g, '');
}

function colorDist(hexA: string, hexB: string): number {
  const a = parseInt(hexA.replace('#', ''), 16);
  const b = parseInt(hexB.replace('#', ''), 16);
  return Math.hypot(
    ((a >> 16) & 255) - ((b >> 16) & 255),
    ((a >> 8) & 255) - ((b >> 8) & 255),
    (a & 255) - (b & 255),
  );
}

function polylineLength(pts: PdfPoint[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return len;
}

function projectPointToPolyline(
  pt: PdfPoint,
  poly: PdfPoint[],
): { dist: number; s: number; proj: PdfPoint; totalLen: number } {
  let bestDist = Infinity;
  let bestS = 0;
  let bestProj: PdfPoint = poly[0];
  let acc = 0;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1];
    const b = poly[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const segLenSq = dx * dx + dy * dy;
    const segLen = Math.sqrt(segLenSq);
    let t = segLenSq > 1e-6 ? ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / segLenSq : 0;
    t = Math.max(0, Math.min(1, t));
    const px = a.x + t * dx;
    const py = a.y + t * dy;
    const d = Math.hypot(pt.x - px, pt.y - py);
    if (d < bestDist) {
      bestDist = d;
      bestS = acc + t * segLen;
      bestProj = { x: px, y: py };
    }
    acc += segLen;
  }
  return { dist: bestDist, s: bestS, proj: bestProj, totalLen: acc };
}

function slicePolyline(poly: PdfPoint[], s0: number, s1: number): PdfPoint[] {
  const reversed = s0 > s1;
  const start = reversed ? s1 : s0;
  const end = reversed ? s0 : s1;
  const out: PdfPoint[] = [];
  let acc = 0;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1];
    const b = poly[i];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    const nextAcc = acc + segLen;
    if (nextAcc >= start && acc <= end && segLen > 1e-6) {
      if (out.length === 0) {
        const t = Math.max(0, Math.min(1, (start - acc) / segLen));
        out.push({
          x: +(a.x + (b.x - a.x) * t).toFixed(2),
          y: +(a.y + (b.y - a.y) * t).toFixed(2),
        });
      }
      if (nextAcc < end) {
        out.push({ x: +b.x.toFixed(2), y: +b.y.toFixed(2) });
      } else {
        const t = Math.max(0, Math.min(1, (end - acc) / segLen));
        out.push({
          x: +(a.x + (b.x - a.x) * t).toFixed(2),
          y: +(a.y + (b.y - a.y) * t).toFixed(2),
        });
        break;
      }
    }
    acc = nextAcc;
  }
  if (reversed) out.reverse();
  return out;
}

function simplifyPolyline(pts: PdfPoint[], eps = 0.14): PdfPoint[] {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = 0;
    let idx = -1;
    const a = pts[s];
    const b = pts[e];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    for (let i = s + 1; i < e; i++) {
      const p = pts[i];
      const d =
        len > 1e-6
          ? Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len
          : Math.hypot(p.x - a.x, p.y - a.y);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > eps && idx !== -1) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

function mergeColorPolylines(paths: PdfStrokePath[], targetHex: string): PdfPoint[][] {
  const matching = paths
    .filter((p) => colorDist(p.color, targetHex) < 12 && p.width >= 2.5 && p.points.length >= 2)
    .map((p) => p.points.map((pt) => ({ ...pt })));
  if (matching.length <= 1) return matching;

  const chains: PdfPoint[][] = [...matching];
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < chains.length && !merged; i++) {
      for (let j = i + 1; j < chains.length && !merged; j++) {
        const a = chains[i];
        const b = chains[j];
        const a0 = a[0];
        const a1 = a[a.length - 1];
        const b0 = b[0];
        const b1 = b[b.length - 1];
        const tol = 4.0;
        if (Math.hypot(a1.x - b0.x, a1.y - b0.y) < tol) {
          chains[i] = [...a, ...b.slice(1)];
          chains.splice(j, 1);
          merged = true;
        } else if (Math.hypot(a1.x - b1.x, a1.y - b1.y) < tol) {
          chains[i] = [...a, ...b.slice(0, -1).reverse()];
          chains.splice(j, 1);
          merged = true;
        } else if (Math.hypot(a0.x - b1.x, a0.y - b1.y) < tol) {
          chains[i] = [...b, ...a.slice(1)];
          chains.splice(j, 1);
          merged = true;
        } else if (Math.hypot(a0.x - b0.x, a0.y - b0.y) < tol) {
          chains[i] = [...b.slice(1).reverse(), ...a];
          chains.splice(j, 1);
          merged = true;
        }
      }
    }
  }
  return chains.sort((a, b) => polylineLength(b) - polylineLength(a));
}

function readZipEntry(zipBuf: Buffer, targetName: string): string | null {
  let eocd = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const cdOffset = zipBuf.readUInt32LE(eocd + 16);
  const cdEntries = zipBuf.readUInt16LE(eocd + 10);
  let pos = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (zipBuf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(pos + 10);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localOff = zipBuf.readUInt32LE(pos + 42);
    const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    if (name === targetName) {
      const lNameLen = zipBuf.readUInt16LE(localOff + 26);
      const lExtraLen = zipBuf.readUInt16LE(localOff + 28);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const raw = zipBuf.subarray(dataStart, dataStart + compSize);
      return (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function loadExcelSegmentDurations(xlsxPath: string): Map<string, { exactSec: number; smoothMin: number }> {
  const result = new Map<string, { exactSec: number; smoothMin: number }>();
  if (!fs.existsSync(xlsxPath)) return result;
  const zbuf = fs.readFileSync(xlsxPath);
  const wbXml = readZipEntry(zbuf, 'xl/workbook.xml') ?? '';
  const relsXml = readZipEntry(zbuf, 'xl/_rels/workbook.xml.rels') ?? '';
  const sstXml = readZipEntry(zbuf, 'xl/sharedStrings.xml') ?? '';

  const sst: string[] = [];
  for (const si of sstXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const tParts = [...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]);
    sst.push(tParts.join(''));
  }
  const relMap = new Map<string, string>();
  for (const r of relsXml.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
    relMap.set(r[1], 'xl/' + r[2].replace(/^\//, ''));
  }
  for (const sh of wbXml.matchAll(/<sheet[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const sheetName = sh[1];
    if (sheetName === 'Main' || sheetName === '市郊铁路') continue;
    const target = relMap.get(sh[2]);
    if (!target) continue;
    const xml = readZipEntry(zbuf, target);
    if (!xml) continue;
    let prevName = '';
    for (const rowM of xml.matchAll(/<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
      if (Number(rowM[1]) < 8) continue;
      const cells: Record<string, string> = {};
      for (const cM of rowM[2].matchAll(/<c[^>]*r="([A-Z]+)\d+"([^>]*)>([\s\S]*?)<\/c>/g)) {
        const vM = cM[3].match(/<v>([\s\S]*?)<\/v>/);
        if (!vM) continue;
        cells[cM[1]] = /t="s"/.test(cM[2]) ? (sst[Number(vM[1])] ?? '') : vM[1];
      }
      const stName = (cells['D'] ?? '').trim();
      if (!stName || /^[\d.\-]+$/.test(stName)) continue;
      if (prevName) {
        const minVal = Number(cells['E'] ?? '0');
        const secVal = Number(cells['F'] ?? '0');
        const smoothVal = Number(cells['I'] ?? '0');
        const exactSec =
          Number.isFinite(minVal) && Number.isFinite(secVal) && minVal * 60 + secVal > 20
            ? Math.round(minVal * 60 + secVal)
            : smoothVal > 0
              ? Math.round(smoothVal * 60)
              : 0;
        const smoothMin = smoothVal > 0 ? Math.round(smoothVal) : Math.max(1, Math.round(exactSec / 60));
        if (exactSec > 0) {
          const k1 = `${normalizeName(prevName)}|${normalizeName(stName)}`;
          const k2 = `${normalizeName(stName)}|${normalizeName(prevName)}`;
          result.set(k1, { exactSec, smoothMin });
          result.set(k2, { exactSec, smoothMin });
        }
      }
      prevName = stName;
    }
  }
  return result;
}

function labelCenter(l: PdfTextItem): { cx: number; cy: number } {
  const sz = l.size || 8;
  if (l.vertical) {
    return { cx: l.x, cy: l.y + (l.text.length * sz) * 0.45 };
  }
  return { cx: l.x + (l.text.length * sz) * 0.5, cy: l.y - sz * 0.35 };
}

function main() {
  const LINE_META = JSON.parse(fs.readFileSync('data/lines.config.json', 'utf8')) as LineStyleMeta[];
  const SUBURBAN_LINES = JSON.parse(
    fs.readFileSync('data/suburban.json', 'utf8'),
  ) as Record<string, Array<{ name: string; durMin: number; distM: number }>>;
  const STATION_OVERRIDES = fs.existsSync('data/station-overrides.json')
    ? (JSON.parse(fs.readFileSync('data/station-overrides.json', 'utf8')) as Record<string, { x: number; y: number }>)
    : {};

  console.log('1. Extracting BJMINI.ai geometry, markers & labels...');
  const ai = extractBjminiAi('source/BJMINI.ai');
  const excelDurations = loadExcelSegmentDurations('source/北京地铁时间数据库.xlsx');

  const zhLabels = ai.labels.filter(
    (l) => /[\u4e00-\u9fff]/.test(l.text) && l.y < ai.mapCropHeight,
  );
  const enLabels = ai.labels.filter(
    (l) => !/[\u4e00-\u9fff]/.test(l.text) && l.y < ai.mapCropHeight,
  );
  const mapMarkers = ai.stationMarkers.filter((m) => m.y < ai.mapCropHeight);

  // Pre-merge track polylines per line code for exact line-membership scoring!
  const chainsByLine = new Map<string, PdfPoint[][]>();
  const lineMetaByCode = new Map<string, LineStyleMeta>();
  for (const meta of LINE_META) {
    lineMetaByCode.set(meta.code, meta);
    chainsByLine.set(meta.code, mergeColorPolylines(ai.tracks, meta.aiColor));
  }

  const distToLineTrack = (pt: PdfPoint, lineCode: string): number => {
    const chains = chainsByLine.get(lineCode);
    if (!chains || chains.length === 0) return 999;
    let best = Infinity;
    for (const c of chains) {
      const d = projectPointToPolyline(pt, c).dist;
      if (d < best) best = d;
    }
    return best;
  };

  // Load BST lines & metadata
  const bstDir = '.cache/bst';
  const metadata = JSON5.parse(
    fs.readFileSync(path.join(bstDir, 'metadata.json5'), 'utf8'),
  ) as { transfers?: Record<string, BstTransferRule[]> };

  const bstLines = new Map<string, BstLineFile>();
  for (const meta of LINE_META) {
    if (!meta.bstFile) continue;
    const fp = path.join(bstDir, meta.bstFile);
    if (fs.existsSync(fp)) {
      bstLines.set(meta.code, JSON5.parse(fs.readFileSync(fp, 'utf8')) as BstLineFile);
    }
  }

  // Collect ordered station sequences per line & determine canonical station -> lines[] membership FIRST!
  const lineStationSeqs = new Map<
    string,
    Array<{ name: string; distM: number; durSec: number; branchFrom?: string }>
  >();

  interface CanonicalStationSpec {
    key: string;
    name: string;
    isSuburban: boolean;
    lines: string[];
  }
  const specMap = new Map<string, CanonicalStationSpec>();
  const orderedSpecs: CanonicalStationSpec[] = [];

  for (const meta of LINE_META) {
    const isSub = meta.style === 'suburban_double';
    let seq: Array<{ name: string; distM: number; durSec: number }> = [];
    if (meta.bstFile && bstLines.has(meta.code)) {
      const bst = bstLines.get(meta.code)!;
      const speedMps = ((bst.design_speed ?? 80) * 0.48 * 1000) / 3600;
      seq = bst.stations.map((s, idx) => {
        const distM = idx === 0 ? 0 : (s.dist ?? 1400);
        const estSec = idx === 0 ? 0 : Math.max(90, Math.round(distM / speedMps + 32));
        return { name: s.name, distM, durSec: estSec };
      });
    } else if (SUBURBAN_LINES[meta.code]) {
      seq = SUBURBAN_LINES[meta.code].map((s: { name: string; distM: number; durMin: number; branchFrom?: string }) => ({
        name: s.name,
        distM: s.distM,
        durSec: s.durMin * 60,
        branchFrom: s.branchFrom,
      }));
    }
    lineStationSeqs.set(meta.code, seq);

    const subKey = (code: string, name: string) =>
      code === 'SR_S6' && (name === '雁栖湖站' || name === '怀柔北站') ? `SR_S6:${name}` : `SR:${name}`;
    for (const item of seq) {
      // Split parallel-track shared suburban hubs (SR_S5 red upper vs SR_S6 green lower at 雁栖湖站 / 怀柔北站)
      // while preserving canonical SR:<name> keys for all other suburban stations & station-overrides.json!
      const key = isSub ? subKey(meta.code, item.name) : item.name;
      let sp = specMap.get(key);
      if (!sp) {
        sp = { key, name: item.name, isSuburban: isSub, lines: [] };
        specMap.set(key, sp);
        orderedSpecs.push(sp);
      }
      if (!sp.lines.includes(meta.code)) sp.lines.push(meta.code);
    }
  }

  // Index Chinese labels by normalized name
  const labelsByNorm = new Map<string, PdfTextItem[]>();
  for (const l of zhLabels) {
    const n = normalizeName(l.text);
    const arr = labelsByNorm.get(n) ?? [];
    arr.push(l);
    labelsByNorm.set(n, arr);
  }

  const findLabelsForStation = (rawName: string): PdfTextItem[] => {
    const cands = [rawName, ...(NAME_ALIASES[rawName] ?? [])];
    const normBase = normalizeName(rawName);
    cands.push(normBase);
    if (normBase.endsWith('站')) cands.push(normBase.slice(0, -1));
    else cands.push(normBase + '站');

    const hits: PdfTextItem[] = [];
    const seen = new Set<PdfTextItem>();
    for (const c of cands) {
      for (const l of labelsByNorm.get(normalizeName(c)) ?? []) {
        if (!seen.has(l)) {
          seen.add(l);
          hits.push(l);
        }
      }
    }
    return hits;
  };

  // === Strict Multi-Constraint Marker Matcher (Type + Track Color/Proximity + Label Visual Center) ===
  interface OutputStation {
    id: number;
    name: string;
    enName: string;
    x: number;
    y: number;
    symbolType:
      | 'metro_normal'
      | 'metro_near_railway'
      | 'metro_transfer'
      | 'metro_long_transfer'
      | 'suburban_station';
    nearRailwayName?: string;
    lines: string[];
    label: {
      x: number;
      y: number;
      dx: number;
      dy: number;
      size: number;
      color: string;
      vertical: boolean;
      enX?: number;
      enY?: number;
      enSize?: number;
    };
  }

  interface MatchCandidate {
    specIdx: number;
    mkIdx: number;
    lbl: PdfTextItem;
    score: number;
  }

  const allCands: MatchCandidate[] = [];

  for (let si = 0; si < orderedSpecs.length; si++) {
    const spec = orderedSpecs[si];
    const lbls = findLabelsForStation(spec.name);
    if (lbls.length === 0) continue;

    const isTransferSpec = !spec.isSuburban && spec.lines.length >= 2;
    const primaryMeta = lineMetaByCode.get(spec.lines[0]);

    for (const lbl of lbls) {
      const lc = labelCenter(lbl);
      for (let mi = 0; mi < mapMarkers.length; mi++) {
        const mk = mapMarkers[mi];

        // 1. Strict Suburban <-> MC7 hexagon separation (NEVER lets 八里桥 steal 通州西站!)
        if (spec.isSuburban && mk.kind !== 'suburban') continue;
        if (!spec.isSuburban && mk.kind === 'suburban') continue;

        const dCenter = Math.hypot(mk.x - lc.cx, mk.y - lc.cy);
        const dLeft = Math.hypot(mk.x - lbl.x, mk.y - lbl.y);
        const dLabel = Math.min(dCenter, dLeft * 0.92 + dCenter * 0.08);
        if (dLabel > 72) continue;

        // 2. Track proximity penalty (MUST lie on its own line(s)' MC6 track!)
        let trackPenalty = 0;
        if (!spec.isSuburban) {
          let sumTrackD = 0;
          let maxTrackD = 0;
          for (const lcCode of spec.lines) {
            const td = distToLineTrack(mk, lcCode);
            sumTrackD += td;
            if (td > maxTrackD) maxTrackD = td;
          }
          const avgTrackD = sumTrackD / spec.lines.length;
          // Hard reject if marker isn't anywhere near the station's primary line track
          if (avgTrackD > 26 && maxTrackD > 32) continue;
          trackPenalty = avgTrackD * 3.2;
        } else {
          const td = distToLineTrack(mk, spec.lines[0]);
          trackPenalty = Math.min(td, 60) * 3.0;
        }

        // 3. Symbol Type + Exact Line Stroke Color matching!
        let typePenalty = 0;
        if (spec.isSuburban && primaryMeta) {
          const cDist = colorDist(mk.color, primaryMeta.aiColor);
          if (cDist < 30) typePenalty = -40;
          else if (cDist < 70) typePenalty = 10;
          else typePenalty = 95;
        } else if (isTransferSpec) {
          // Multi-line transfer station strongly prefers metro_transfer (r=7.5 black ring + twin blue arrows)
          if (mk.kind === 'metro_transfer') typePenalty = -35;
          else typePenalty = 45;
        } else if (!spec.isSuburban) {
          // Single-line station (including split virtual-transfer halves like 木樨地(1号线), 大钟寺(12号线))
          if (mk.kind === 'metro_normal' && primaryMeta) {
            const cDist = colorDist(mk.color, primaryMeta.aiColor);
            if (cDist < 24) typePenalty = -30;
            else if (cDist < 60) typePenalty = 5;
            else typePenalty = 65; // Wrong line color (e.g. M16 olive F-exit for M1 red station!)
          } else if (mk.kind === 'metro_transfer') {
            typePenalty = 28;
          }
        }

        const score = dLabel + trackPenalty + typePenalty;
        allCands.push({ specIdx: si, mkIdx: mi, lbl, score });
      }
    }
  }

  allCands.sort((a, b) => a.score - b.score);

  const assignedSpec = new Map<number, { mk: PdfStationMarker; lbl: PdfTextItem }>();
  const usedMarkers = new Uint8Array(mapMarkers.length);

  for (const c of allCands) {
    if (assignedSpec.has(c.specIdx) || usedMarkers[c.mkIdx]) continue;
    assignedSpec.set(c.specIdx, { mk: mapMarkers[c.mkIdx], lbl: c.lbl });
    usedMarkers[c.mkIdx] = 1;
  }

  // Second pass for shared-marker stations (e.g. suburban stations sharing a hub like 怀柔北/雁栖湖)
  for (const c of allCands) {
    if (assignedSpec.has(c.specIdx)) continue;
    assignedSpec.set(c.specIdx, { mk: mapMarkers[c.mkIdx], lbl: c.lbl });
  }

  const stations: OutputStation[] = [];
  const stationByKey = new Map<string, OutputStation>();
  const unmatchedKeys: string[] = [];

  for (let si = 0; si < orderedSpecs.length; si++) {
    const spec = orderedSpecs[si];
    const override = STATION_OVERRIDES[spec.key];
    const hit = assignedSpec.get(si);
    if (!hit && !override) {
      unmatchedKeys.push(spec.key);
      continue;
    }
    const mkX = override ? override.x : hit!.mk.x;
    const mkY = override ? override.y : hit!.mk.y;
    const lblRef = hit?.lbl;

    // Closest English subtitle below Chinese label
    let bestEn: PdfTextItem | undefined;
    let bestEnScore = 34;
    if (lblRef) {
      for (const en of enLabels) {
        const dx = Math.abs(en.x - lblRef.x);
        const dy = en.y - lblRef.y;
        if (dy >= -4 && dy <= 16 && dx < 32) {
          const sc = Math.hypot(dx * 0.8, Math.abs(dy - 5));
          if (sc < bestEnScore) {
            bestEnScore = sc;
            bestEn = en;
          }
        }
      }
    }

    let symbolType: OutputStation['symbolType'] = spec.isSuburban
      ? 'suburban_station'
      : hit?.mk.kind === 'metro_transfer'
        ? 'metro_transfer'
        : 'metro_normal';
    const nearRailwayName = !spec.isSuburban ? RAILWAY_ADJACENT_MAP[spec.name] : undefined;
    if (nearRailwayName) {
      symbolType = 'metro_near_railway';
    }

    const st: OutputStation = {
      id: stations.length,
      name: spec.name,
      enName: bestEn?.text ?? '',
      x: mkX,
      y: mkY,
      symbolType,
      ...(nearRailwayName ? { nearRailwayName } : {}),
      lines: [...spec.lines],
      label: {
        x: lblRef?.x ?? +(mkX + 8).toFixed(1),
        y: lblRef?.y ?? +(mkY + 3).toFixed(1),
        dx: lblRef ? +(lblRef.x - mkX).toFixed(1) : 8,
        dy: lblRef ? +(lblRef.y - mkY).toFixed(1) : 3,
        size: lblRef?.size || 8,
        color: lblRef?.color ?? '#000000',
        vertical: lblRef?.vertical ?? false,
        enX: bestEn?.x,
        enY: bestEn?.y,
        enSize: bestEn?.size,
      },
    };
    stations.push(st);
    stationByKey.set(spec.key, st);
  }

  // Interpolate any rare unmatched station (e.g. closed/unlabeled stop) between matched line neighbors
  for (const meta of LINE_META) {
    const seq = lineStationSeqs.get(meta.code) ?? [];
    const isSub = meta.style === 'suburban_double';
    for (let i = 0; i < seq.length; i++) {
      const key = isSub ? `SR:${seq[i].name}` : seq[i].name;
      if (stationByKey.has(key)) continue;
      let prevIdx = i - 1;
      while (prevIdx >= 0 && !stationByKey.has(isSub ? `SR:${seq[prevIdx].name}` : seq[prevIdx].name)) prevIdx--;
      let nextIdx = i + 1;
      while (nextIdx < seq.length && !stationByKey.has(isSub ? `SR:${seq[nextIdx].name}` : seq[nextIdx].name)) nextIdx++;
      let x = 1134;
      let y = 1060;
      if (prevIdx >= 0 && nextIdx < seq.length) {
        const p = stationByKey.get(isSub ? `SR:${seq[prevIdx].name}` : seq[prevIdx].name)!;
        const n = stationByKey.get(isSub ? `SR:${seq[nextIdx].name}` : seq[nextIdx].name)!;
        const t = (i - prevIdx) / (nextIdx - prevIdx);
        x = +(p.x + (n.x - p.x) * t).toFixed(2);
        y = +(p.y + (n.y - p.y) * t).toFixed(2);
      } else if (prevIdx >= 0) {
        const p = stationByKey.get(isSub ? `SR:${seq[prevIdx].name}` : seq[prevIdx].name)!;
        x = +(p.x + 28 * (i - prevIdx)).toFixed(2);
        y = p.y;
      } else if (nextIdx < seq.length) {
        const n = stationByKey.get(isSub ? `SR:${seq[nextIdx].name}` : seq[nextIdx].name)!;
        x = +(n.x - 28 * (nextIdx - i)).toFixed(2);
        y = n.y;
      }
      const st: OutputStation = {
        id: stations.length,
        name: seq[i].name,
        enName: '',
        x,
        y,
        symbolType: isSub ? 'suburban_station' : 'metro_normal',
        lines: [meta.code],
        label: { x: +(x + 8).toFixed(1), y: +(y + 3).toFixed(1), dx: 8, dy: 3, size: 8, color: '#000000', vertical: false },
      };
      stations.push(st);
      stationByKey.set(key, st);
    }
  }

  // Extract exact transfer & interval time badges directly from source/BJMINI.ai "快捷时间" layer via pdftotext -bbox!
  // This makes source/BJMINI.ai the single source of truth for ALL long-transfer, virtual-transfer,
  // AND adjacent-station interval minutes (e.g. 大兴机场↔大兴新城 = 14', 太平桥↔复兴门 = 15', 平安里 = 10', 荣昌东街 = 10'!)
  const aiOcg101Words: Array<{ x: number; y: number; text: string }> = [];
  const aiTransferBadges: Array<{ x: number; y: number; minutes: number }> = [];
  {
    const rawPdf = fs.readFileSync('source/BJMINI.ai');
    const ocg = readAiOcgMap(rawPdf);
    const timeBadgeOcgId = ocg.requireId('快捷时间');
    const tmpPdf = path.join(os.tmpdir(), `birt_ocg_times_${process.pid}.pdf`);
    writePatchedOcgPdf(rawPdf, ocg, [timeBadgeOcgId], tmpPdf);
    try {
      const bboxXml = execFileSync('pdftotext', ['-bbox', tmpPdf, '-'], { encoding: 'utf8' });
      for (const wm of bboxXml.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]+)<\/word>/g)) {
        const text = wm[5].trim();
        const x = (Number(wm[1]) + Number(wm[3])) * 0.5;
        const y = (Number(wm[2]) + Number(wm[4])) * 0.5;
        aiOcg101Words.push({ x, y, text });
        if (/^\d{1,2}$/.test(text)) {
          const val = Number(text);
          if (val >= 5 && val <= 20) {
            aiTransferBadges.push({ x, y, minutes: val });
          }
        }
      }
      console.log(`[network] Extracted ${aiOcg101Words.length} words from OCG "${'快捷时间'}" (#${timeBadgeOcgId})`);
    } finally {
      if (fs.existsSync(tmpPdf)) fs.unlinkSync(tmpPdf);
    }
  }

  // Match top-right dark scalloped transfer badges (dx in +5..+12, dy in -12..-5, dist ~11..14pt) to transfer stations!
  const aiHubBadge = new Map<number, { minutes: number; x: number; y: number }>();
  for (const st of stations) {
    if (st.lines.length < 2) continue;
    let bestBadge: { minutes: number; x: number; y: number; d: number } | null = null;
    for (const b of aiTransferBadges) {
      const dx = b.x - st.x;
      const dy = b.y - st.y;
      const d = Math.hypot(dx, dy);
      if (dx >= 4 && dx <= 14 && dy <= -4 && dy >= -14 && d <= 15 && (!bestBadge || d < bestBadge.d)) {
        bestBadge = { minutes: b.minutes, x: b.x, y: b.y, d };
      }
    }
    if (bestBadge) aiHubBadge.set(st.id, { minutes: bestBadge.minutes, x: bestBadge.x, y: bestBadge.y });
  }

  // Directional transfers from metadata.json5 + exact BJMINI.ai OCG 101 long-transfer badge alignment
  const bstNameToCode = new Map<string, string>();
  for (const meta of LINE_META) {
    if (meta.bstFile && bstLines.has(meta.code)) {
      bstNameToCode.set(bstLines.get(meta.code)!.name, meta.code);
    }
    bstNameToCode.set(meta.name, meta.code);
  }
  // Register common official short aliases used in metadata.json5
  const aliasPairs: Array<[string, string]> = [
    ['1号线', 'M1'],
    ['八通线', 'M1'],
    ['1号线八通线', 'M1'],
    ['4号线', 'M4'],
    ['大兴线', 'M4'],
    ['4号线大兴线', 'M4'],
    ['S1线', 'M26'],
    ['昌平线', 'M27'],
    ['房山线', 'M25'],
    ['燕房线', 'M25Y'],
    ['亦庄线', 'M24'],
    ['西郊线', 'M29'],
    ['亦庄T1线', 'T1'],
    ['首都机场线', 'M34'],
    ['大兴机场线', 'M35'],
  ];
  for (const [alias, code] of aliasPairs) {
    if (!bstNameToCode.has(alias)) bstNameToCode.set(alias, code);
  }

  interface OutputTransfer {
    stationId: number;
    toStationId?: number;
    fromLine: string;
    toLine: string;
    walkSec: number;
    distanceM: number;
    isLong: boolean;
    isVirtual: boolean;
    badgeX?: number;
    badgeY?: number;
  }
  const transfers: OutputTransfer[] = [];
  const longTransferStationIds = new Set<number>();

  if (metadata.transfers) {
    for (const [stName, rules] of Object.entries(metadata.transfers)) {
      const st = stationByKey.get(stName);
      if (!st) continue;
      const byPair = new Map<string, BstTransferRule>();
      for (const r of rules) {
        const f = bstNameToCode.get(r.from);
        const t = bstNameToCode.get(r.to);
        if (!f || !t || f === t) continue;
        const pk = `${f}->${t}`;
        // Prefer lowest/unrestricted directional rule or average when multiple directions exist
        const prev = byPair.get(pk);
        if (!prev || (!r.apply_time && prev.apply_time)) byPair.set(pk, r);
      }
      // Mirror reverse direction when metadata.json5 only records one direction (e.g. 西二旗 13->昌平)
      for (const [pk, r] of [...byPair.entries()]) {
        const [f, t] = pk.split('->');
        const revKey = `${t}->${f}`;
        if (!byPair.has(revKey)) byPair.set(revKey, r);
      }
      // Non-integrated lines (西郊线 M29, 亦庄T1线 T1, 首都机场线 M34, 大兴机场线 M35, 市郊铁路 SR_*)
      // ALWAYS require exiting fare gates (出站换乘), never 站内换乘!
      const NON_INTEGRATED_XFER = new Set(['M29', 'T1', 'M34', 'M35']);
      const hubBadge = aiHubBadge.get(st.id);
      for (const [pk, r] of byPair) {
        const [fromLine, toLine] = pk.split('->');
        const isOutOfStation =
          NON_INTEGRATED_XFER.has(fromLine) ||
          NON_INTEGRATED_XFER.has(toLine) ||
          fromLine.startsWith('SR_') ||
          toLine.startsWith('SR_');
        const distM = r.distance ?? Math.round(r.minutes * 45);
        const overrideMin = TRANSFER_MINUTE_OVERRIDES[`${stName}|${fromLine}|${toLine}`];
        // At 金安桥, elevated S1 (M26) transfers to BOTH underground M6 and M11 are 10-min long transfers per BJMINI.ai
        const isLongPair =
          overrideMin !== undefined
            ? overrideMin >= 4
            : isOutOfStation ||
              r.minutes >= 4 ||
              distM >= 180 ||
              (stName === '金安桥' && (fromLine === 'M26' || toLine === 'M26'));
        // Align long/out-of-station transfers to explicit overrides or EXACT BJMINI.ai scalloped badge minutes
        const finalMin =
          overrideMin !== undefined
            ? overrideMin
            : isLongPair && hubBadge !== undefined
              ? hubBadge.minutes
              : r.minutes;
        const walkSec = Math.round(finalMin * 60);
        const isLong = isLongPair || finalMin >= 5;
        let badgeHit = hubBadge;
        if (overrideMin !== undefined && (!badgeHit || badgeHit.minutes !== overrideMin)) {
          let bestD = 42;
          for (const b of aiTransferBadges) {
            if (b.minutes !== overrideMin) continue;
            const d = Math.hypot(b.x - st.x, b.y - st.y);
            if (d < bestD) {
              bestD = d;
              badgeHit = b;
            }
          }
        }
        if (isLong) longTransferStationIds.add(st.id);
        transfers.push({
          stationId: st.id,
          fromLine,
          toLine,
          walkSec,
          distanceM: distM,
          isLong,
          isVirtual: isOutOfStation,
          ...(isLong && badgeHit
            ? { badgeX: +badgeHit.x.toFixed(1), badgeY: +badgeHit.y.toFixed(1) }
            : {}),
        });
      }
    }
  }

  for (const st of stations) {
    if (st.symbolType === 'suburban_station') continue;
    if (longTransferStationIds.has(st.id) || aiHubBadge.has(st.id)) st.symbolType = 'metro_long_transfer';
    else if (st.lines.length >= 2 && st.symbolType === 'metro_normal') st.symbolType = 'metro_transfer';
  }

  // Virtual transfer links from MC8 (e.g. 木樨地 1↔16 = 10', 大钟寺 12↔13 = 10', 复兴门↔太平桥 = 15', 牛街↔广安门内 = 10')
  interface VirtualTransferLink {
    fromStationId: number;
    toStationId: number;
    points: number[];
    walkSec: number;
  }
  const virtualLinks: VirtualTransferLink[] = [];
  for (const vp of ai.virtualTransfers) {
    if (vp.dash.length === 0 || vp.points.length < 2) continue;
    const pStart = vp.points[0];
    const pEnd = vp.points[vp.points.length - 1];
    if (Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) < 3) continue;
    const nearest = (p: PdfPoint) => {
      let best = stations[0];
      let bd = Infinity;
      for (const s of stations) {
        const d = Math.hypot(s.x - p.x, s.y - p.y);
        if (d < bd) {
          bd = d;
          best = s;
        }
      }
      return { st: best, dist: bd };
    };
    const a = nearest(pStart);
    const b = nearest(pEnd);
    if (a.st.id !== b.st.id && a.dist < 30 && b.dist < 30) {
      // Read the EXACT virtual-transfer duration badge sitting right at the midpoint of the dotted link in OCG 101!
      const midX = (a.st.x + b.st.x) * 0.5;
      const midY = (a.st.y + b.st.y) * 0.5;
      let vMin = 10;
      let vBadgeX = midX;
      let vBadgeY = midY;
      let bestBd = 14;
      for (const badge of aiTransferBadges) {
        const d = Math.hypot(badge.x - midX, badge.y - midY);
        if (d < bestBd) {
          bestBd = d;
          vMin = badge.minutes;
          vBadgeX = badge.x;
          vBadgeY = badge.y;
        }
      }
      const walkSec = vMin * 60;
      const walkDistM = Math.round(vMin * 45);
      virtualLinks.push({
        fromStationId: a.st.id,
        toStationId: b.st.id,
        points: [a.st.x, a.st.y, b.st.x, b.st.y],
        walkSec,
      });
      for (const fl of a.st.lines) {
        for (const tl of b.st.lines) {
          transfers.push({
            stationId: a.st.id,
            toStationId: b.st.id,
            fromLine: fl,
            toLine: tl,
            walkSec,
            distanceM: walkDistM,
            isLong: true,
            isVirtual: true,
            badgeX: +vBadgeX.toFixed(1),
            badgeY: +vBadgeY.toFixed(1),
          });
          transfers.push({
            stationId: b.st.id,
            toStationId: a.st.id,
            fromLine: tl,
            toLine: fl,
            walkSec,
            distanceM: walkDistM,
            isLong: true,
            isVirtual: true,
            badgeX: +vBadgeX.toFixed(1),
            badgeY: +vBadgeY.toFixed(1),
          });
        }
      }
    }
  }

  // Connect same-name suburban stations on parallel tracks (e.g. 雁栖湖站 & 怀柔北站 between SR_S5 and SR_S6)
  {
    const subByName = new Map<string, OutputStation[]>();
    for (const st of stations) {
      if (st.symbolType !== 'suburban_station') continue;
      const arr = subByName.get(st.name) ?? [];
      arr.push(st);
      subByName.set(st.name, arr);
    }
    for (const group of subByName.values()) {
      if (group.length < 2) continue;
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const a = group[i];
          const b = group[j];
          for (const fl of a.lines) {
            for (const tl of b.lines) {
              transfers.push({
                stationId: a.id,
                toStationId: b.id,
                fromLine: fl,
                toLine: tl,
                walkSec: 180,
                distanceM: 120,
                isLong: false,
                isVirtual: false,
              });
              transfers.push({
                stationId: b.id,
                toStationId: a.id,
                fromLine: tl,
                toLine: fl,
                walkSec: 180,
                distanceM: 120,
                isLong: false,
                isVirtual: false,
              });
            }
          }
        }
      }
    }
  }

  // Slice exact BJMINI.ai polylines between consecutive stations
  interface OutputEdge {
    id: number;
    lineCode: string;
    fromStationId: number;
    toStationId: number;
    waypoints: number[];
    arcLength: number;
    distanceMeters: number;
    nominalDurationSec: number;
    displayMin: number;
    style: LineStyleMeta['style'];
    oneWay?: boolean;
    badgeX?: number;
    badgeY?: number;
    extraBadges?: Array<[number, number]>;
  }
  const edges: OutputEdge[] = [];
  let slicedCount = 0;
  let fallbackCount = 0;

  for (const meta of LINE_META) {
    const seq = lineStationSeqs.get(meta.code) ?? [];
    if (seq.length < 2) continue;

    // Special exact geometry for Capital Airport Express (M34) single-direction balloon loop:
    // 北新桥 ⇄ 东直门 ⇄ 三元桥 → 3号航站楼 → 2号航站楼 → 三元桥 (2T CANNOT go directly to 3T!)
    if (meta.code === 'M34') {
      const bxq = stationByKey.get('北新桥')!;
      const dzm = stationByKey.get('东直门')!;
      const syq = stationByKey.get('三元桥')!;
      const t3 = stationByKey.get('3号航站楼')!;
      const t2 = stationByKey.get('2号航站楼')!;
      const m34Raw = ai.tracks
        .filter((t) => t.color.toUpperCase() === '#9776B0' && t.points.length >= 2)
        .map((t) => t.points);

      // Identify the 3 authentic BJMINI.ai strokes geometrically:
      // - mainTrack: 北新桥 -> 东直门 -> 三元桥 -> 3号航站楼 (longest, connects 北新桥 & 3T)
      // - t2Branch:  2号航站楼 -> merges onto mainTrack east of 三元桥
      // - uturnLoop: 2T branch junction -> bottom U-turn -> 3号航站楼
      const mainTrack = m34Raw.find(
        (pts) =>
          Math.hypot(pts[0].x - bxq.x, pts[0].y - bxq.y) < 15 &&
          Math.hypot(pts[pts.length - 1].x - t3.x, pts[pts.length - 1].y - t3.y) < 15,
      );
      const t2Branch = m34Raw.find(
        (pts) =>
          pts !== mainTrack &&
          Math.hypot(pts[0].x - t2.x, pts[0].y - t2.y) < 15,
      );
      const uturnLoop = m34Raw.find((pts) => pts !== mainTrack && pts !== t2Branch);

      const pushM34Edge = (
        a: OutputStation,
        b: OutputStation,
        pts: PdfPoint[],
        distM: number,
        displayMin: number,
        oneWay: boolean,
      ) => {
        const simp = simplifyPolyline(pts, 0.035);
        const arcLen = +polylineLength(simp).toFixed(2);
        const flat: number[] = [];
        for (const p of simp) flat.push(+p.x.toFixed(1), +p.y.toFixed(1));
        edges.push({
          id: edges.length,
          lineCode: 'M34',
          fromStationId: a.id,
          toStationId: b.id,
          waypoints: flat,
          arcLength: arcLen,
          distanceMeters: distM,
          nominalDurationSec: displayMin * 60,
          displayMin,
          style: meta.style,
          ...(oneWay ? { oneWay: true } : {}),
        });
        slicedCount++;
      };

      if (mainTrack && t2Branch && uturnLoop) {
        const pBxq = projectPointToPolyline(bxq, mainTrack);
        const pDzm = projectPointToPolyline(dzm, mainTrack);
        const pSyq = projectPointToPolyline(syq, mainTrack);
        const pT3 = projectPointToPolyline(t3, mainTrack);
        const pMergeOnMain = projectPointToPolyline(t2Branch[t2Branch.length - 1], mainTrack);
        // Ensure uturnLoop starts on t2Branch side and ends at 3T side
        const uStartNearT3 =
          Math.hypot(uturnLoop[0].x - t3.x, uturnLoop[0].y - t3.y) <
          Math.hypot(uturnLoop[uturnLoop.length - 1].x - t3.x, uturnLoop[uturnLoop.length - 1].y - t3.y);
        const t3ToT2Curve = uStartNearT3 ? uturnLoop : [...uturnLoop].reverse();

        pushM34Edge(bxq, dzm, slicePolyline(mainTrack, pBxq.s, pDzm.s), 1622, 3, false);
        pushM34Edge(dzm, syq, slicePolyline(mainTrack, pDzm.s, pSyq.s), 3022, 5, false);
        pushM34Edge(syq, t3, slicePolyline(mainTrack, pSyq.s, pT3.s), 18322, 18, true);
        pushM34Edge(
          t3,
          t2,
          [{ x: t3.x, y: t3.y }, ...t3ToT2Curve, { x: t2.x, y: t2.y }],
          7243,
          14,
          true,
        );
        pushM34Edge(
          t2,
          syq,
          [...t2Branch, ...slicePolyline(mainTrack, pMergeOnMain.s, pSyq.s).slice(1)],
          20738,
          19,
          true,
        );
        console.log('[network] Built exact 5-segment M34 one-way balloon loop from BJMINI.ai!');
      } else {
        console.warn('[network] Could not locate all 3 raw M34 strokes in BJMINI.ai!');
      }
      continue;
    }
    const isSub = meta.style === 'suburban_double';
    const chains = chainsByLine.get(meta.code) ?? [];

    const pairs: Array<[number, number, number, number]> = [];
    const subKey = (code: string, name: string) =>
      code === 'SR_S6' && (name === '雁栖湖站' || name === '怀柔北站') ? `SR_S6:${name}` : `SR:${name}`;
    for (let i = 1; i < seq.length; i++) {
      const prevName = seq[i].branchFrom ?? seq[i - 1].name;
      const a = stationByKey.get(isSub ? subKey(meta.code, prevName) : prevName)!;
      const b = stationByKey.get(isSub ? subKey(meta.code, seq[i].name) : seq[i].name)!;
      pairs.push([a.id, b.id, seq[i].distM, seq[i].durSec]);
    }
    if (meta.isLoop && seq.length > 2) {
      const last = stationByKey.get(seq[seq.length - 1].name)!;
      const first = stationByKey.get(seq[0].name)!;
      const bst = bstLines.get(meta.code);
      pairs.push([last.id, first.id, bst?.stations[0]?.dist ?? 1300, 150]);
    }

    for (const [fromId, toId, distM, durSec] of pairs) {
      const stA = stations[fromId];
      const stB = stations[toId];
      const chordDist = Math.hypot(stB.x - stA.x, stB.y - stA.y);

      let chosenPts: PdfPoint[] | null = null;
      let bestScore = Infinity;

      for (const chain of chains) {
        const projA = projectPointToPolyline(stA, chain);
        const projB = projectPointToPolyline(stB, chain);
        if (projA.dist < 22 && projB.dist < 22) {
          const isClosedLoop =
            chain.length >= 4 &&
            Math.hypot(chain[0].x - chain[chain.length - 1].x, chain[0].y - chain[chain.length - 1].y) < 12;

          // Evaluate direct slice AND (for closed rings like M2 / M10 / M34) wrap-around slice across seam!
          const candidates: PdfPoint[][] = [slicePolyline(chain, projA.s, projB.s)];
          if (isClosedLoop) {
            const totalS = polylineLength(chain);
            const wrap1 = [...slicePolyline(chain, projA.s, totalS), ...slicePolyline(chain, 0, projB.s).slice(1)];
            const wrap2 = [...slicePolyline(chain, projA.s, 0), ...slicePolyline(chain, totalS, projB.s).slice(1)];
            candidates.push(wrap1, wrap2);
          }

          for (const sliced of candidates) {
            const sLen = polylineLength(sliced);
            if (sliced.length >= 2 && sLen <= Math.max(chordDist * 2.2, chordDist + 65)) {
              const score = projA.dist + projB.dist + Math.abs(sLen - chordDist) * 0.1;
              if (score < bestScore) {
                bestScore = score;
                // Keep exact BJMINI.ai track centerline endpoints inside transfer rings (prevents trains
                // veering diagonally toward transfer ring center on parallel tracks like Line 19 / Daxing at 草桥!)
                // and preserve fine curve resolution (0.035) for buttery-smooth bends.
                const simp = simplifyPolyline(sliced, 0.035);
                const startPt = projA.dist <= 11 ? simp[0] : { x: stA.x, y: stA.y };
                const endPt = projB.dist <= 11 ? simp[simp.length - 1] : { x: stB.x, y: stB.y };
                chosenPts = [startPt, ...simp.slice(1, -1), endPt];
              }
            }
          }
        }
      }

      if (chosenPts && chosenPts.length >= 2) slicedCount++;
      else {
        fallbackCount++;
        chosenPts = [
          { x: stA.x, y: stA.y },
          { x: stB.x, y: stB.y },
        ];
      }

      const arcLen = +polylineLength(chosenPts).toFixed(2);
      const flat: number[] = [];
      for (const p of chosenPts) flat.push(+p.x.toFixed(1), +p.y.toFixed(1));
      const excelHit = excelDurations.get(`${normalizeName(stA.name)}|${normalizeName(stB.name)}`);
      const finalDurSec = excelHit ? excelHit.exactSec : durSec;
      const displayMin = excelHit ? excelHit.smoothMin : Math.max(1, Math.round(durSec / 60));

      edges.push({
        id: edges.length,
        lineCode: meta.code,
        fromStationId: fromId,
        toStationId: toId,
        waypoints: flat,
        arcLength: arcLen,
        distanceMeters: distM,
        nominalDurationSec: finalDurSec,
        displayMin,
        style: meta.style,
      });
    }
  }

  // Align ALL edge displayMin & nominalDurationSec to source/BJMINI.ai OCG 101 quatrefoil & 6-lobe numbers!
  // Ensures 100% parity between BJMINI.ai map labels, route highlights, and route totals (e.g. 大兴机场↔大兴新城 = 14').
  {
    const xferPts = stations.filter((s) => s.lines.length >= 2).map((s) => ({ x: s.x, y: s.y }));
    const edgeDistToPt = (e: OutputEdge, wx: number, wy: number): number => {
      const wp = e.waypoints;
      if (Math.hypot(wx - wp[0], wy - wp[1]) < 6.5 || Math.hypot(wx - wp[wp.length - 2], wy - wp[wp.length - 1]) < 6.5) {
        return Infinity;
      }
      let best = Infinity;
      for (let i = 0; i + 3 < wp.length; i += 2) {
        const ax = wp[i], ay = wp[i + 1], bx = wp[i + 2], by = wp[i + 3];
        const dx = bx - ax, dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wy - ay) * dy) / l2)) : 0;
        const d = Math.hypot(wx - (ax + t * dx), wy - (ay + t * dy));
        if (d < best) best = d;
      }
      return best;
    };

    const bestMatchByEdge = new Map<number, { d: number; val: number; x: number; y: number }>();
    const trackCenteredByEdge = new Map<number, Array<{ d: number; val: number; x: number; y: number }>>();
    for (const w of aiOcg101Words) {
      if (!/^\d{1,2}$/.test(w.text)) continue;
      const val = Number(w.text);
      if (val <= 0) continue;
      // Skip long-transfer badges tucked at top-right of transfer hubs
      if (xferPts.some((s) => w.x - s.x >= 3 && w.x - s.x <= 16 && w.y - s.y >= -16 && w.y - s.y <= -3)) continue;

      let bestEdge: OutputEdge | null = null;
      let bestDist = Infinity;
      for (const e of edges) {
        const d = edgeDistToPt(e, w.x, w.y);
        if (d > 22) continue;
        const isSubOrAirE = e.lineCode.startsWith('SR_') || e.lineCode === 'M34' || e.lineCode === 'M35';
        const maxDE = isSubOrAirE ? 22.0 : 5.0;
        const minDE = e.lineCode.startsWith('SR_') ? 6.0 : 0.0;
        const tolE = isSubOrAirE ? Math.max(4, Math.round(e.displayMin * 0.4)) : 1;
        if (d < minDE || d > maxDE || Math.abs(val - e.displayMin) > tolE) continue;
        if (d < bestDist) {
          bestDist = d;
          bestEdge = e;
        }
      }
      if (!bestEdge) continue;
      const isSubOrAir = bestEdge.lineCode.startsWith('SR_') || bestEdge.lineCode === 'M34' || bestEdge.lineCode === 'M35';
      // Skip shortcut pills (numeric word horizontally adjacent to Chinese station name),
      // EXCEPT badges sitting directly on a metro track centerline (bestDist <= 2.5pt, e.g. M14 大望路-红庙 beside "朝阳公园 5" pill!)
      const isShortcutPill = aiOcg101Words.some(
        (o) => Math.abs(o.y - w.y) < 4.5 && Math.abs(o.x - w.x) > 4 && Math.abs(o.x - w.x) < 36 && !/^\d{1,2}$/.test(o.text),
      );
      if (isShortcutPill && (isSubOrAir || bestDist > 2.5)) continue;
      // Skip SR_S2 南口-八达岭 where .ai 55' was for closed 黄土店-八达岭 (12306 南口-八达岭 is 40')
      if (bestEdge.lineCode === 'SR_S2' && val === 55) continue;

      // Collect all distinct track-centered metro badges (catches edges spanning unopened stations like M14 红庙: 2 + 2 = 4')
      if (!isSubOrAir && bestDist <= 2.5 && val <= 25) {
        const list = trackCenteredByEdge.get(bestEdge.id) ?? [];
        if (list.every((b) => Math.hypot(b.x - w.x, b.y - w.y) >= 12)) {
          list.push({ d: bestDist, val, x: w.x, y: w.y });
          trackCenteredByEdge.set(bestEdge.id, list);
        }
      }

      const prev = bestMatchByEdge.get(bestEdge.id);
      if (!prev || bestDist < prev.d) {
        bestMatchByEdge.set(bestEdge.id, { d: bestDist, val, x: w.x, y: w.y });
      }
    }

    let alignedEdges = 0;
    let anchoredBadges = 0;
    for (const e of edges) {
      const multi = trackCenteredByEdge.get(e.id);
      if (multi && multi.length >= 2) {
        const sumMin = multi.reduce((acc, b) => acc + b.val, 0);
        e.badgeX = +multi[0].x.toFixed(1);
        e.badgeY = +multi[0].y.toFixed(1);
        e.extraBadges = multi.slice(1).map((b) => [+b.x.toFixed(1), +b.y.toFixed(1)]);
        anchoredBadges++;
        if (sumMin !== e.displayMin) {
          e.displayMin = sumMin;
          e.nominalDurationSec = sumMin * 60;
          alignedEdges++;
        }
        continue;
      }
      const hit = bestMatchByEdge.get(e.id);
      if (hit) {
        e.badgeX = +hit.x.toFixed(1);
        e.badgeY = +hit.y.toFixed(1);
        anchoredBadges++;
        if (hit.val !== e.displayMin) {
          e.displayMin = hit.val;
          e.nominalDurationSec = hit.val * 60;
          alignedEdges++;
        }
      }
    }
    console.log(
      `[network] Aligned ${alignedEdges} edge durations & anchored ${anchoredBadges}/${edges.length} OCG 101 badge coords`,
    );
  }

  // Automated Zig-Zag Audit across ALL 32 lines!
  const zigzags: string[] = [];
  const edgesByLine = new Map<string, OutputEdge[]>();
  for (const e of edges) {
    const arr = edgesByLine.get(e.lineCode) ?? [];
    arr.push(e);
    edgesByLine.set(e.lineCode, arr);
  }
  for (const [lc, list] of edgesByLine) {
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1];
      const b = list[i];
      if (a.toStationId !== b.fromStationId) continue;
      const p0 = stations[a.fromStationId];
      const p1 = stations[a.toStationId];
      const p2 = stations[b.toStationId];
      const v1x = p1.x - p0.x;
      const v1y = p1.y - p0.y;
      const v2x = p2.x - p1.x;
      const v2y = p2.y - p1.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 1 || l2 < 1) continue;
      const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (cos < -0.55) {
        zigzags.push(`${lc}: ${p0.name} -> ${p1.name} -> ${p2.name} (cos=${cos.toFixed(2)})`);
      }
    }
  }

  const output = {
    version: '2.1.2612.1',
    bounds: { width: ai.width, height: ai.mapCropHeight },
    lines: LINE_META.map((m) => ({
      code: m.code,
      name: m.name,
      shortName: m.shortName,
      color: m.aiColor,
      darkColor: m.darkColor,
      style: m.style,
      isLoop: Boolean(m.isLoop),
    })),
    stations,
    edges,
    transfers,
    virtualLinks,
  };

  fs.mkdirSync('public/data', { recursive: true });
  const jsonStr = JSON.stringify(output);
  const gzBuf = zlib.gzipSync(jsonStr, { level: 9 });
  fs.writeFileSync('public/data/network.json.gz', gzBuf);
  if (fs.existsSync('public/data/network.json')) fs.unlinkSync('public/data/network.json');
  const gz = gzBuf.length;

  console.log('\n=== Network Build & Integrity Report ===');
  console.log(`Lines: ${output.lines.length} | Stations: ${stations.length} (interpolated: ${unmatchedKeys.length})`);
  if (unmatchedKeys.length) console.log('  Interpolated:', unmatchedKeys);
  console.log(`Edges: ${edges.length} (sliced: ${slicedCount}, fallback: ${fallbackCount})`);
  console.log(`Transfers: ${transfers.length} (long hubs: ${longTransferStationIds.size}, virtual links: ${virtualLinks.length})`);
  console.log(`Zig-zag anomalies: ${zigzags.length}`);
  for (const z of zigzags) console.log('  !', z);
  console.log(`Output: public/data/network.json.gz (${(jsonStr.length / 1024).toFixed(1)} KB raw, ${(gz / 1024).toFixed(1)} KB gzip)`);

  // Print spot-check coordinates for all stations reported by user!
  console.log('\n=== Spot-Check Reported Stations ===');
  for (const q of ['木樨地(1号线)', '木樨地(16号线)', '南礼士路', '复兴门', '大钟寺(12号线)', '大钟寺(13号线)', '蓟门桥', '北太平庄', 'SR:通州西站', '八里桥', 'SR:北京西站']) {
    const s = stationByKey.get(q);
    console.log(`  ${q.padEnd(14)} -> ${s ? `(${s.x}, ${s.y}) [${s.symbolType}]` : 'MISSING'}`);
  }
}

main();
