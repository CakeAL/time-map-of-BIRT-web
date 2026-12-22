import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import JSON5 from 'json5';
import { extractBjminiAi, type PdfPoint, type PdfStrokePath } from './lib/bjmini-pdf.ts';

interface BstStation {
  name: string;
  dist?: number;
}

interface BstLineFile {
  name: string;
  color?: string;
  aliases?: string[];
  design_speed?: number;
  stations: BstStation[];
  train_routes?: Record<string, Record<string, unknown>>;
  timetable?: Record<string, Record<string, Record<string, unknown>>>;
}

interface BstTransferRule {
  from: string;
  to: string;
  minutes: number;
  distance?: number;
  stairs?: number;
  from_direction?: string;
  to_direction?: string;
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
  throughWith?: string;
}

// Authoritative AI color palette directly from BJMINI.ai MC6 (single faithful palette + dark mode L* lift)
const LINE_META: LineStyleMeta[] = [
  { code: 'M1', bstFile: 'line1.json5', name: '1号线-八通线', shortName: '1', aiColor: '#BF2826', darkColor: '#E04845', style: 'metro' },
  { code: 'M2', bstFile: 'line2.json5', name: '2号线', shortName: '2', aiColor: '#00689B', darkColor: '#2B93C9', style: 'metro', isLoop: true },
  { code: 'M3', bstFile: 'line3.json5', name: '3号线', shortName: '3', aiColor: '#D14A3F', darkColor: '#E8685D', style: 'metro' },
  { code: 'M4', bstFile: 'line4.json5', name: '4号线-大兴线', shortName: '4', aiColor: '#009B95', darkColor: '#1FBFB8', style: 'metro' },
  { code: 'M5', bstFile: 'line5.json5', name: '5号线', shortName: '5', aiColor: '#9B0068', darkColor: '#CE3B9C', style: 'metro' },
  { code: 'M6', bstFile: 'line6.json5', name: '6号线', shortName: '6', aiColor: '#B89031', darkColor: '#D6AF4C', style: 'metro_express' },
  { code: 'M7', bstFile: 'line7.json5', name: '7号线', shortName: '7', aiColor: '#FFB500', darkColor: '#FFC533', style: 'metro' },
  { code: 'M8', bstFile: 'line8.json5', name: '8号线', shortName: '8', aiColor: '#009B46', darkColor: '#20BE66', style: 'metro' },
  { code: 'M9', bstFile: 'line9.json5', name: '9号线', shortName: '9', aiColor: '#A9C421', darkColor: '#BDD83B', style: 'metro' },
  { code: 'M10', bstFile: 'line10.json5', name: '10号线', shortName: '10', aiColor: '#00819B', darkColor: '#23A9C4', style: 'metro', isLoop: true },
  { code: 'M11', bstFile: 'line11.json5', name: '11号线', shortName: '11', aiColor: '#BF5B26', darkColor: '#E07943', style: 'metro' },
  { code: 'M12', bstFile: 'line12.json5', name: '12号线', shortName: '12', aiColor: '#BF7F26', darkColor: '#DF9D41', style: 'metro' },
  { code: 'M13', bstFile: 'line13.json5', name: '13号线', shortName: '13', aiColor: '#FFD126', darkColor: '#FFDC54', style: 'metro' },
  { code: 'M14', bstFile: 'line14.json5', name: '14号线', shortName: '14', aiColor: '#A63F3F', darkColor: '#CF6363', style: 'metro' },
  { code: 'M15', bstFile: 'line15.json5', name: '15号线', shortName: '15', aiColor: '#59009B', darkColor: '#9847D9', style: 'metro' },
  { code: 'M16', bstFile: 'line16.json5', name: '16号线', shortName: '16', aiColor: '#819B00', darkColor: '#A3BF1F', style: 'metro' },
  { code: 'M17', bstFile: 'line17.json5', name: '17号线', shortName: '17', aiColor: '#009B9B', darkColor: '#22C2C2', style: 'metro' },
  { code: 'M18', bstFile: 'line18.json5', name: '18号线', shortName: '18', aiColor: '#6157A9', darkColor: '#8A80D4', style: 'metro' },
  { code: 'M19', bstFile: 'line19.json5', name: '19号线', shortName: '19', aiColor: '#9A52A8', darkColor: '#BD75CC', style: 'metro' },
  { code: 'M24', bstFile: 'yizhuang-line.json5', name: '亦庄线', shortName: '亦庄', aiColor: '#BF2659', darkColor: '#E24A7D', style: 'metro' },
  { code: 'M25', bstFile: 'fangshan-line.json5', name: '房山线', shortName: '房山', aiColor: '#DD7727', darkColor: '#F29346', style: 'metro' },
  { code: 'M25Y', bstFile: 'yanfang-line.json5', name: '燕房线', shortName: '燕房', aiColor: '#DD7727', darkColor: '#F29346', style: 'metro' },
  { code: 'M26', bstFile: 'line-s1.json5', name: 'S1线', shortName: 'S1', aiColor: '#AC6014', darkColor: '#D48333', style: 'metro' },
  { code: 'M27', bstFile: 'changping-line.json5', name: '昌平线', shortName: '昌平', aiColor: '#BF2681', darkColor: '#E24EA5', style: 'metro' },
  { code: 'M29', bstFile: 'xijiao-line.json5', name: '西郊线', shortName: '西郊', aiColor: '#BF2628', darkColor: '#E34B4D', style: 'tram' },
  { code: 'T1', bstFile: 'yizhuang-t1-line.json5', name: '亦庄T1线', shortName: 'T1', aiColor: '#BF2628', darkColor: '#E34B4D', style: 'tram' },
  { code: 'M34', bstFile: 'capital-airport-express.json5', name: '首都机场线', shortName: '首机', aiColor: '#9776B0', darkColor: '#B898D1', style: 'airport' },
  { code: 'M35', bstFile: 'daxing-airport-express.json5', name: '大兴机场线', shortName: '大机', aiColor: '#00009B', darkColor: '#4D5CF0', style: 'airport' },
  { code: 'SR_S1', name: '城市副中心线', shortName: 'S1市郊', aiColor: '#912324', darkColor: '#C74647', style: 'suburban_double' },
  { code: 'SR_S2', name: '市郊S2线', shortName: 'S2', aiColor: '#3B3B82', darkColor: '#6D6DC4', style: 'suburban_double' },
  { code: 'SR_S5', name: '怀密线', shortName: 'S5怀密', aiColor: '#BF2638', darkColor: '#E04D5E', style: 'suburban_double' },
  { code: 'SR_S6', name: '通密线', shortName: 'S6通密', aiColor: '#277D5F', darkColor: '#42A885', style: 'suburban_double' },
];

const SUBURBAN_LINES: Record<string, Array<{ name: string; durMin: number; distM: number }>> = {
  SR_S1: [
    { name: '良乡站', durMin: 0, distM: 0 },
    { name: '北京西站', durMin: 30, distM: 31000 },
    { name: '北京站', durMin: 15, distM: 9200 },
    { name: '北京东站', durMin: 10, distM: 4800 },
    { name: '通州站', durMin: 15, distM: 14500 },
    { name: '乔庄东站', durMin: 10, distM: 4200 },
  ],
  SR_S2: [
    { name: '黄土店站', durMin: 0, distM: 0 },
    { name: '南口站', durMin: 27, distM: 29500 },
    { name: '八达岭站', durMin: 55, distM: 24500 },
    { name: '延庆站', durMin: 20, distM: 13600 },
  ],
  SR_S5: [
    { name: '北京北站', durMin: 0, distM: 0 },
    { name: '清河站', durMin: 15, distM: 11200 },
    { name: '昌平北站', durMin: 25, distM: 27500 },
    { name: '雁栖湖站', durMin: 35, distM: 38200 },
    { name: '怀柔北站', durMin: 10, distM: 10400 },
    { name: '黑山寺站', durMin: 20, distM: 16200 },
    { name: '古北口站', durMin: 45, distM: 41100 },
  ],
  SR_S6: [
    { name: '通州西站', durMin: 0, distM: 0 },
    { name: '顺义站', durMin: 25, distM: 24200 },
    { name: '牛栏山站', durMin: 10, distM: 11800 },
    { name: '怀柔站', durMin: 20, distM: 17500 },
    { name: '雁栖湖站', durMin: 10, distM: 9200 },
    { name: '怀柔北站', durMin: 10, distM: 8800 },
  ],
};

// Known station name normalizations between BST and BJMINI.ai labels
const NAME_ALIASES: Record<string, string[]> = {
  '3号航站楼': ['3号航站楼', 'T3航站楼', '首都机场3号航站楼'],
  '2号航站楼': ['2号航站楼', 'T2航站楼', '首都机场2号航站楼'],
  '大兴机场': ['大兴机场', '大兴机场站'],
  '大兴新城': ['大兴新城'],
  '北京西站': ['北京西站', '北京西'],
  '北京南站': ['北京南站', '北京南'],
  '北京站': ['北京站'],
  '北京朝阳': ['北京朝阳', '朝阳站'],
  '北京丰台站': ['丰台站', '北京丰台站'],
  '丰台站': ['丰台站', '北京丰台站'],
  '清河站': ['清河站', '清河'],
  '亦庄火车站': ['亦庄火车站'],
  '国家植物园': ['国家植物园', '植物园'],
  '颐和园西门': ['颐和园西门'],
  '八宝山': ['八宝山'],
  '苹果园': ['苹果园'],
  '环球度假区': ['环球度假区'],
  '花庄': ['花庄'],
  '经海一路': ['经海一路'],
  '定海园': ['定海园'],
  '屈庄': ['屈庄'],
  '老观里': ['老观里'],
  '二合庄': ['二合庄'],
  '沙河高教园': ['沙河高教园'],
  '龙泽': ['龙泽'],
  '回龙观西大街': ['回龙观西大街'],
  '文华路': ['文华路'],
  '上地软件园': ['上地软件园'],
  '东北旺': ['东北旺'],
  '欢乐谷景区': ['欢乐谷景区', '欢乐谷'],
  '瑞合庄': ['瑞合庄', '瑞和庄'],
  '林萃桥': ['林萃桥', '林翠桥'],
  '通州北关': ['通州北关', '北关'],
  '通州站': ['通州站', '通州'],
  '马连洼': ['马连洼'],
};

const RAILWAY_ADJACENT_STATIONS = new Set([
  '北京站',
  '北京西站',
  '北京南站',
  '北京北站',
  '西直门',
  '清河站',
  '丰台站',
  '北京丰台站',
  '北京朝阳',
  '亦庄火车站',
  '大兴机场',
]);

function normalizeName(name: string): string {
  return name.replace(/\s+/g, '').replace(/（.*?）|\(.*?\)/g, '');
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
        out.push({ x: +(a.x + (b.x - a.x) * t).toFixed(2), y: +(a.y + (b.y - a.y) * t).toFixed(2) });
      }
      if (nextAcc < end) {
        out.push({ x: +b.x.toFixed(2), y: +b.y.toFixed(2) });
      } else {
        const t = Math.max(0, Math.min(1, (end - acc) / segLen));
        out.push({ x: +(a.x + (b.x - a.x) * t).toFixed(2), y: +(a.y + (b.y - a.y) * t).toFixed(2) });
        break;
      }
    }
    acc = nextAcc;
  }
  if (reversed) out.reverse();
  return out;
}

// Simplify redundant near-collinear points while keeping sharp corners & smooth fillets
function simplifyPolyline(pts: PdfPoint[], eps = 0.45): PdfPoint[] {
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

// Merge contiguous track strokes of the same color into longest continuous chains
function mergeColorPolylines(paths: PdfStrokePath[], targetHex: string): PdfPoint[][] {
  const matching = paths
    .filter((p) => p.color === targetHex && p.width >= 2.5 && p.points.length >= 2)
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
        const tol = 3.5;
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
  // Minimal ZIP local-header / EOCD reader for pure-Node XLSX parsing (zero deps)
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
      const rnum = Number(rowM[1]);
      if (rnum < 8) continue;
      const cells: Record<string, string> = {};
      for (const cM of rowM[2].matchAll(/<c[^>]*r="([A-Z]+)\d+"([^>]*)>([\s\S]*?)<\/c>/g)) {
        const col = cM[1];
        const attrs = cM[2];
        const vM = cM[3].match(/<v>([\s\S]*?)<\/v>/);
        if (!vM) continue;
        cells[col] = /t="s"/.test(attrs) ? (sst[Number(vM[1])] ?? '') : vM[1];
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

function main() {
  console.log('1. Extracting vector geometry & labels from source/BJMINI.ai...');
  const ai = extractBjminiAi('source/BJMINI.ai');
  const excelDurations = loadExcelSegmentDurations('source/北京地铁时间数据库.xlsx');
  console.log(
    `   Canvas: ${ai.width}x${ai.height} (crop H=${ai.mapCropHeight}), tracks=${ai.tracks.length}, markers=${ai.stationMarkers.length}, labels=${ai.labels.length}, vTransfers=${ai.virtualTransfers.length}, excelSegs=${excelDurations.size / 2}`,
  );

  // Filter Chinese labels inside map crop area
  const zhLabels = ai.labels.filter(
    (l) => /[\u4e00-\u9fff]/.test(l.text) && l.y < ai.mapCropHeight,
  );
  const enLabels = ai.labels.filter(
    (l) => !/[\u4e00-\u9fff]/.test(l.text) && l.y < ai.mapCropHeight,
  );

  // Associate each Chinese label with a unique nearest station marker (1-to-1 greedy by distance)
  const labelByName = new Map<string, Array<{
    text: string;
    lx: number;
    ly: number;
    size: number;
    color: string;
    vertical: boolean;
    mx: number;
    my: number;
    kind: 'metro_normal' | 'metro_transfer' | 'suburban';
    dist: number;
    enText?: string;
    enX?: number;
    enY?: number;
    enSize?: number;
  }>>();

  const candidatePairs: Array<{
    lblIdx: number;
    mkIdx: number;
    dist: number;
  }> = [];
  for (let li = 0; li < zhLabels.length; li++) {
    const lbl = zhLabels[li];
    for (let mi = 0; mi < ai.stationMarkers.length; mi++) {
      const mk = ai.stationMarkers[mi];
      if (mk.y >= ai.mapCropHeight) continue;
      const d = Math.hypot(mk.x - lbl.x, mk.y - lbl.y);
      if (d <= 65) candidatePairs.push({ lblIdx: li, mkIdx: mi, dist: d });
    }
  }
  candidatePairs.sort((a, b) => a.dist - b.dist);

  const usedLabels = new Uint8Array(zhLabels.length);
  const usedMarkers = new Uint8Array(ai.stationMarkers.length);

  for (const pair of candidatePairs) {
    if (usedLabels[pair.lblIdx] || usedMarkers[pair.mkIdx]) continue;
    usedLabels[pair.lblIdx] = 1;
    usedMarkers[pair.mkIdx] = 1;
    const lbl = zhLabels[pair.lblIdx];
    const mk = ai.stationMarkers[pair.mkIdx];

    // Find closest English subtitle near this Chinese label (preferring right below it)
    let bestEn: (typeof enLabels)[number] | undefined;
    let bestEnScore = 32;
    for (const en of enLabels) {
      const dx = Math.abs(en.x - lbl.x);
      const dy = en.y - lbl.y;
      if (dy >= -4 && dy <= 16 && dx < 28) {
        const sc = Math.hypot(dx * 0.8, Math.abs(dy - 5));
        if (sc < bestEnScore) {
          bestEnScore = sc;
          bestEn = en;
        }
      }
    }

    const norm = normalizeName(lbl.text);
    const list = labelByName.get(norm) ?? [];
    list.push({
      text: lbl.text,
      lx: lbl.x,
      ly: lbl.y,
      size: lbl.size,
      color: lbl.color,
      vertical: lbl.vertical,
      mx: mk.x,
      my: mk.y,
      kind: mk.kind,
      dist: pair.dist,
      enText: bestEn?.text,
      enX: bestEn?.x,
      enY: bestEn?.y,
      enSize: bestEn?.size,
    });
    labelByName.set(norm, list);
  }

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

  // Build canonical station table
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

  const stationByName = new Map<string, OutputStation>();
  const stations: OutputStation[] = [];
  const unmatchedNames = new Set<string>();

  const findLabelMatch = (rawName: string, isSuburban: boolean) => {
    const candidates = [rawName, ...(NAME_ALIASES[rawName] ?? [])];
    if (rawName.endsWith('站')) candidates.push(rawName.slice(0, -1));
    else candidates.push(rawName + '站');

    for (const c of candidates) {
      const hits = labelByName.get(normalizeName(c));
      if (hits && hits.length > 0) {
        if (isSuburban) {
          const subHit = hits.find((h) => h.kind === 'suburban');
          if (subHit) return subHit;
        } else {
          const mHit = hits.find((h) => h.kind !== 'suburban');
          if (mHit) return mHit;
        }
        return hits[0];
      }
    }
    return undefined;
  };

  // Collect all lines and their station sequences
  const lineStationSeqs = new Map<
    string,
    Array<{ name: string; distM: number; durSec: number }>
  >();

  for (const meta of LINE_META) {
    if (meta.bstFile && bstLines.has(meta.code)) {
      const bst = bstLines.get(meta.code)!;
      const speedMps = ((bst.design_speed ?? 80) * 0.48 * 1000) / 3600;
      const seq = bst.stations.map((s, idx) => {
        const distM = idx === 0 ? 0 : (s.dist ?? 1400);
        const estSec = idx === 0 ? 0 : Math.max(90, Math.round(distM / speedMps + 32));
        return { name: s.name, distM, durSec: estSec };
      });
      lineStationSeqs.set(meta.code, seq);
    } else if (SUBURBAN_LINES[meta.code]) {
      lineStationSeqs.set(
        meta.code,
        SUBURBAN_LINES[meta.code].map((s) => ({
          name: s.name,
          distM: s.distM,
          durSec: s.durMin * 60,
        })),
      );
    }
  }

  // First pass: place all stations that match BJMINI.ai labels
  for (const meta of LINE_META) {
    const seq = lineStationSeqs.get(meta.code);
    if (!seq) continue;
    const isSuburban = meta.style === 'suburban_double';
    for (const item of seq) {
      const key = isSuburban ? `SR:${item.name}` : item.name;
      let st = stationByName.get(key);
      if (!st) {
        const hit = findLabelMatch(item.name, isSuburban);
        if (!hit) {
          unmatchedNames.add(`${meta.code}:${item.name}`);
          continue;
        }
        let symbolType: OutputStation['symbolType'] = isSuburban
          ? 'suburban_station'
          : hit.kind === 'metro_transfer'
            ? 'metro_transfer'
            : 'metro_normal';
        if (!isSuburban && RAILWAY_ADJACENT_STATIONS.has(item.name)) {
          symbolType = 'metro_near_railway';
        }
        st = {
          id: stations.length,
          name: item.name,
          enName: hit.enText ?? '',
          x: hit.mx,
          y: hit.my,
          symbolType,
          lines: [],
          label: {
            x: hit.lx,
            y: hit.ly,
            dx: +(hit.lx - hit.mx).toFixed(1),
            dy: +(hit.ly - hit.my).toFixed(1),
            size: hit.size || 8,
            color: hit.color,
            vertical: hit.vertical,
            enX: hit.enX,
            enY: hit.enY,
            enSize: hit.enSize,
          },
        };
        stations.push(st);
        stationByName.set(key, st);
      }
      if (!st.lines.includes(meta.code)) st.lines.push(meta.code);
    }
  }

  // Second pass: interpolate any unmatched stations linearly between matched neighbors on their line
  for (const meta of LINE_META) {
    const seq = lineStationSeqs.get(meta.code);
    if (!seq) continue;
    const isSuburban = meta.style === 'suburban_double';
    for (let i = 0; i < seq.length; i++) {
      const key = isSuburban ? `SR:${seq[i].name}` : seq[i].name;
      if (stationByName.has(key)) continue;
      let prevIdx = i - 1;
      while (prevIdx >= 0 && !stationByName.has(isSuburban ? `SR:${seq[prevIdx].name}` : seq[prevIdx].name)) prevIdx--;
      let nextIdx = i + 1;
      while (nextIdx < seq.length && !stationByName.has(isSuburban ? `SR:${seq[nextIdx].name}` : seq[nextIdx].name)) nextIdx++;
      let x = 1134;
      let y = 1060;
      if (prevIdx >= 0 && nextIdx < seq.length) {
        const p = stationByName.get(isSuburban ? `SR:${seq[prevIdx].name}` : seq[prevIdx].name)!;
        const n = stationByName.get(isSuburban ? `SR:${seq[nextIdx].name}` : seq[nextIdx].name)!;
        const t = (i - prevIdx) / (nextIdx - prevIdx);
        x = +(p.x + (n.x - p.x) * t).toFixed(2);
        y = +(p.y + (n.y - p.y) * t).toFixed(2);
      } else if (prevIdx >= 0) {
        const p = stationByName.get(isSuburban ? `SR:${seq[prevIdx].name}` : seq[prevIdx].name)!;
        x = +(p.x + 28 * (i - prevIdx)).toFixed(2);
        y = p.y;
      } else if (nextIdx < seq.length) {
        const n = stationByName.get(isSuburban ? `SR:${seq[nextIdx].name}` : seq[nextIdx].name)!;
        x = +(n.x - 28 * (nextIdx - i)).toFixed(2);
        y = n.y;
      }
      const st: OutputStation = {
        id: stations.length,
        name: seq[i].name,
        enName: '',
        x,
        y,
        symbolType: isSuburban ? 'suburban_station' : 'metro_normal',
        lines: [meta.code],
        label: {
          x: +(x + 8).toFixed(1),
          y: +(y + 3).toFixed(1),
          dx: 8,
          dy: 3,
          size: 8,
          color: '#000000',
          vertical: false,
        },
      };
      stations.push(st);
      stationByName.set(key, st);
    }
  }

  // Upgrade multi-line metro stations to transfer / long_transfer
  const bstNameToCode = new Map<string, string>();
  for (const meta of LINE_META) {
    if (meta.bstFile && bstLines.has(meta.code)) {
      bstNameToCode.set(bstLines.get(meta.code)!.name, meta.code);
    }
    bstNameToCode.set(meta.name, meta.code);
  }

  interface OutputTransfer {
    stationId: number;
    fromLine: string;
    toLine: string;
    walkSec: number;
    distanceM: number;
    isLong: boolean;
    isVirtual: boolean;
    toStationId?: number;
  }
  const transfers: OutputTransfer[] = [];
  const longTransferStationIds = new Set<number>();

  if (metadata.transfers) {
    for (const [stName, rules] of Object.entries(metadata.transfers)) {
      const st = stationByName.get(stName);
      if (!st) continue;
      // Deduplicate by (fromLine, toLine), keeping default/non-conditional rule or median
      const byPair = new Map<string, BstTransferRule>();
      for (const r of rules) {
        const f = bstNameToCode.get(r.from);
        const t = bstNameToCode.get(r.to);
        if (!f || !t || f === t) continue;
        const pk = `${f}->${t}`;
        if (!byPair.has(pk) || !r.apply_time) {
          byPair.set(pk, r);
        }
      }
      for (const [pk, r] of byPair) {
        const [fromLine, toLine] = pk.split('->');
        const walkSec = Math.round(r.minutes * 60);
        const distM = r.distance ?? Math.round(r.minutes * 45);
        const isLong = r.minutes >= 4 || distM >= 180;
        if (isLong) longTransferStationIds.add(st.id);
        transfers.push({
          stationId: st.id,
          fromLine,
          toLine,
          walkSec,
          distanceM: distM,
          isLong,
          isVirtual: false,
        });
      }
    }
  }

  for (const st of stations) {
    if (st.symbolType === 'suburban_station') continue;
    if (longTransferStationIds.has(st.id)) {
      st.symbolType = 'metro_long_transfer';
    } else if (st.lines.length >= 2 && st.symbolType === 'metro_normal') {
      st.symbolType = 'metro_transfer';
    }
  }

  // Extract virtual transfer dashed connectors from MC8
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
    if (a.st.id !== b.st.id && a.dist < 65 && b.dist < 65) {
      virtualLinks.push({
        fromStationId: a.st.id,
        toStationId: b.st.id,
        points: [a.st.x, a.st.y, b.st.x, b.st.y],
        walkSec: 480,
      });
      for (const fl of a.st.lines) {
        for (const tl of b.st.lines) {
          transfers.push({
            stationId: a.st.id,
            toStationId: b.st.id,
            fromLine: fl,
            toLine: tl,
            walkSec: 480,
            distanceM: 320,
            isLong: true,
            isVirtual: true,
          });
          transfers.push({
            stationId: b.st.id,
            toStationId: a.st.id,
            fromLine: tl,
            toLine: fl,
            walkSec: 480,
            distanceM: 320,
            isLong: true,
            isVirtual: true,
          });
        }
      }
    }
  }

  // Build TrackEdges by slicing actual BJMINI.ai MC6 polylines between consecutive stations
  interface OutputEdge {
    id: number;
    lineCode: string;
    fromStationId: number;
    toStationId: number;
    waypoints: number[]; // flat [x0, y0, x1, y1, ...]
    arcLength: number;
    distanceMeters: number;
    nominalDurationSec: number;
    displayMin: number;
    style: LineStyleMeta['style'];
  }

  const edges: OutputEdge[] = [];
  let slicedFromAiCount = 0;
  let straightFallbackCount = 0;

  for (const meta of LINE_META) {
    const seq = lineStationSeqs.get(meta.code);
    if (!seq || seq.length < 2) continue;
    const isSuburban = meta.style === 'suburban_double';
    const chains = mergeColorPolylines(ai.tracks, meta.aiColor);

    const pairs: Array<[number, number, number, number]> = [];
    for (let i = 1; i < seq.length; i++) {
      const a = stationByName.get(isSuburban ? `SR:${seq[i - 1].name}` : seq[i - 1].name)!;
      const b = stationByName.get(isSuburban ? `SR:${seq[i].name}` : seq[i].name)!;
      pairs.push([a.id, b.id, seq[i].distM, seq[i].durSec]);
    }
    if (meta.isLoop && seq.length > 2) {
      const last = stationByName.get(seq[seq.length - 1].name)!;
      const first = stationByName.get(seq[0].name)!;
      const bst = bstLines.get(meta.code);
      const loopDist = bst?.stations[0]?.dist ?? 1300;
      pairs.push([last.id, first.id, loopDist, 150]);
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
          const sliced = slicePolyline(chain, projA.s, projB.s);
          const sLen = polylineLength(sliced);
          // Guard against wrong wrap-around on loop lines (M2/M10)
          if (sliced.length >= 2 && sLen <= Math.max(chordDist * 2.2, chordDist + 65)) {
            const score = projA.dist + projB.dist + Math.abs(sLen - chordDist) * 0.1;
            if (score < bestScore) {
              bestScore = score;
              chosenPts = [
                { x: stA.x, y: stA.y },
                ...simplifyPolyline(sliced, 0.12).slice(1, -1),
                { x: stB.x, y: stB.y },
              ];
            }
          }
        }
      }

      if (chosenPts && chosenPts.length >= 2) {
        slicedFromAiCount++;
      } else {
        straightFallbackCount++;
        chosenPts = [
          { x: stA.x, y: stA.y },
          { x: stB.x, y: stB.y },
        ];
      }

      const arcLen = +polylineLength(chosenPts).toFixed(2);
      const flat: number[] = [];
      for (const p of chosenPts) flat.push(+p.x.toFixed(1), +p.y.toFixed(1));
      const excelHit = excelDurations.get(
        `${normalizeName(stA.name)}|${normalizeName(stB.name)}`,
      );
      const finalDurSec = excelHit ? excelHit.exactSec : durSec;
      const displayMin = excelHit
        ? excelHit.smoothMin
        : Math.max(1, Math.round(durSec / 60));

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

  // Output public/data/network.json
  const output = {
    version: '2.1.2612.1',
    bounds: {
      width: ai.width,
      height: ai.mapCropHeight,
    },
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
    lineBadges: ai.lineBadges,
  };

  fs.mkdirSync('public/data', { recursive: true });
  const outPath = 'public/data/network.json';
  const jsonStr = JSON.stringify(output);
  fs.writeFileSync(outPath, jsonStr);
  const gzBytes = zlib.gzipSync(jsonStr).length;

  console.log('\n=== Network Build Report ===');
  console.log(`Lines: ${output.lines.length}`);
  console.log(`Stations: ${stations.length} (unmatched interpolated: ${unmatchedNames.size})`);
  if (unmatchedNames.size > 0) {
    console.log('  Unmatched sample:', [...unmatchedNames].slice(0, 20));
  }
  console.log(
    `Edges: ${edges.length} (sliced from BJMINI.ai: ${slicedFromAiCount}, chord fallback: ${straightFallbackCount})`,
  );
  console.log(`Transfers: ${transfers.length} (long-transfer stations: ${longTransferStationIds.size}, virtual links: ${virtualLinks.length})`);
  console.log(`Output: ${outPath} (${(jsonStr.length / 1024).toFixed(1)} KB raw, ${(gzBytes / 1024).toFixed(1)} KB gzip)`);
}

main();
