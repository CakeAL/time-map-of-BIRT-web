import fs from 'node:fs';
import zlib from 'node:zlib';

export interface PdfPoint {
  x: number;
  y: number;
}

export interface PdfStrokePath {
  color: string;
  width: number;
  dash: number[];
  points: PdfPoint[];
  closed: boolean;
}

export interface PdfTextItem {
  text: string;
  x: number;
  y: number;
  font: string;
  size: number;
  vertical: boolean;
  color: string;
}

export interface PdfStationMarker {
  x: number;
  y: number;
  kind: 'metro_normal' | 'metro_transfer' | 'suburban';
  color: string;
  radius: number;
}

export interface PdfLineBadge {
  x: number;
  y: number;
  text: string;
  bgColor: string;
  textColor: string;
}

export interface ExtractedAiMap {
  width: number;
  height: number;
  mapCropHeight: number;
  tracks: PdfStrokePath[];
  virtualTransfers: PdfStrokePath[];
  stationMarkers: PdfStationMarker[];
  labels: PdfTextItem[];
  timeLabels: PdfTextItem[];
  lineBadges: PdfLineBadge[];
}

interface FontInfo {
  map: Map<number, string>;
  isVertical: boolean;
}

function sampleCubicBezier(
  p0: PdfPoint,
  p1: PdfPoint,
  p2: PdfPoint,
  p3: PdfPoint,
  steps = 8,
): PdfPoint[] {
  const pts: PdfPoint[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x =
      mt * mt * mt * p0.x +
      3 * mt * mt * t * p1.x +
      3 * mt * t * t * p2.x +
      t * t * t * p3.x;
    const y =
      mt * mt * mt * p0.y +
      3 * mt * mt * t * p1.y +
      3 * mt * t * t * p2.y +
      t * t * t * p3.y;
    pts.push({ x, y });
  }
  return pts;
}

function toHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) =>
        Math.round(Math.max(0, Math.min(1, v)) * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
      .toUpperCase()
  );
}

function mulMat(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function tokenizePdf(chunk: string): string[] {
  const re =
    /\/[^\s\[\]()<>\/]+|<[0-9A-Fa-f]+>|\((?:\\.|[^\\)])*\)|\[|\]|-?\d*\.?\d+|[A-Za-z*'"]+/g;
  return chunk.match(re) ?? [];
}

export function extractBjminiAi(filePath: string): ExtractedAiMap {
  const buf = fs.readFileSync(filePath);
  const text = buf.toString('latin1');

  const objs = new Map<number, { start: number; end: number }>();
  const objRe = /(\d+)\s+0\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(text)) !== null) {
    objs.set(Number(m[1]), {
      start: objRe.lastIndex,
      end: text.indexOf('endobj', objRe.lastIndex),
    });
  }

  const getObjText = (id: number): string => {
    const o = objs.get(id);
    return o ? text.slice(o.start, o.end) : '';
  };

  const getStream = (id: number): Buffer => {
    const o = objs.get(id);
    if (!o) throw new Error(`Missing PDF obj ${id}`);
    const raw = text.slice(o.start, o.end);
    const sIdx = raw.indexOf('stream');
    const eIdx = raw.lastIndexOf('endstream');
    let ds = o.start + sIdx + 6;
    if (buf[ds] === 13 && buf[ds + 1] === 10) ds += 2;
    else if (buf[ds] === 10 || buf[ds] === 13) ds += 1;
    let de = o.start + eIdx;
    while (de > ds && (buf[de - 1] === 10 || buf[de - 1] === 13)) de--;
    const sl = buf.subarray(ds, de);
    return /FlateDecode/.test(raw.slice(0, sIdx)) ? zlib.inflateSync(sl) : sl;
  };

  // Find Page object
  let pageId = 5;
  for (const [id] of objs) {
    const body = getObjText(id);
    if (/\/Type\s*\/Page\b/.test(body) && !/\/Type\s*\/Pages\b/.test(body)) {
      pageId = id;
      break;
    }
  }
  const pageText = getObjText(pageId);
  const mb = pageText.match(/\/MediaBox\s*\[\s*([\d.\s-]+)\]/);
  const [, , pageW, pageH] = mb
    ? mb[1].trim().split(/\s+/).map(Number)
    : [0, 0, 2267.87, 2294.33];

  // Flip Y to screen-friendly Y-down coordinates
  const flipY = (pdfY: number): number => +(pageH - pdfY).toFixed(2);
  const round2 = (v: number): number => +v.toFixed(2);

  // Parse fonts & ToUnicode CMaps
  const fonts: Record<string, FontInfo> = {};
  const fontBlock = pageText.match(/\/Font<<([^>]+)>>/)?.[1] ?? '';
  for (const fm of fontBlock.matchAll(/\/(\w+)\s+(\d+)\s+0\s+R/g)) {
    const fName = fm[1];
    const fObj = getObjText(Number(fm[2]));
    const tuM = fObj.match(/\/ToUnicode\s+(\d+)\s+0\s+R/);
    const map = new Map<number, string>();
    if (tuM) {
      const cmap = getStream(Number(tuM[1])).toString('latin1');
      for (const bf of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
        for (const pair of bf[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
          const uBuf = Buffer.from(pair[2], 'hex');
          let str = '';
          for (let i = 0; i < uBuf.length; i += 2) {
            str += String.fromCharCode((uBuf[i] << 8) | uBuf[i + 1]);
          }
          map.set(parseInt(pair[1], 16), str);
        }
      }
      for (const br of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
        for (const line of br[1].trim().split(/\r?\n/)) {
          const m1 = line.match(
            /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/,
          );
          if (m1) {
            const s = parseInt(m1[1], 16);
            const e = parseInt(m1[2], 16);
            const dst = parseInt(m1[3], 16);
            for (let c = s; c <= e; c++) map.set(c, String.fromCodePoint(dst + (c - s)));
          }
          const m2 = line.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([^\]]+)\]/);
          if (m2) {
            const s = parseInt(m2[1], 16);
            const vals = [...m2[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((v) => {
              const uBuf = Buffer.from(v[1], 'hex');
              let str = '';
              for (let i = 0; i < uBuf.length; i += 2) {
                str += String.fromCharCode((uBuf[i] << 8) | uBuf[i + 1]);
              }
              return str;
            });
            vals.forEach((v, idx) => map.set(s + idx, v));
          }
        }
      }
    }
    fonts[fName] = { map, isVertical: /Identity-V/.test(fObj) };
  }

  // Extract Contents stream
  const contentsM = pageText.match(/\/Contents\s+(\d+)\s+0\s+R/);
  const contentId = contentsM ? Number(contentsM[1]) : 110;
  const contentStr = getStream(contentId).toString('latin1');

  const ocStarts = [...contentStr.matchAll(/\/OC\s*\/(MC\d+)\s*BDC/g)];
  const chunks: Record<string, string> = {};
  for (let i = 0; i < ocStarts.length; i++) {
    const tag = ocStarts[i][1];
    const start = ocStarts[i].index;
    const end = i + 1 < ocStarts.length ? ocStarts[i + 1].index : contentStr.length;
    chunks[tag] = contentStr.slice(start, end);
  }

  // Parse stroked vector paths from a layer chunk
  const parseStrokedPaths = (chunk: string): PdfStrokePath[] => {
    const toks = tokenizePdf(chunk);
    let stack: unknown[] = [];
    let inArr = false;
    let arr: string[] = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const ctmStack: number[][] = [];
    let strokeColor = '#000000';
    let lineWidth = 1;
    let dash: number[] = [];
    const stateStack: Array<{ strokeColor: string; lineWidth: number; dash: number[] }> = [];
    let pts: PdfPoint[] = [];
    let closed = false;
    const paths: PdfStrokePath[] = [];

    const xf = (x: number, y: number): PdfPoint => ({
      x: round2(ctm[0] * x + ctm[2] * y + ctm[4]),
      y: flipY(ctm[1] * x + ctm[3] * y + ctm[5]),
    });

    for (const t of toks) {
      if (t === '[') {
        inArr = true;
        arr = [];
        continue;
      }
      if (t === ']') {
        inArr = false;
        stack.push(arr);
        continue;
      }
      if (inArr) {
        arr.push(t);
        continue;
      }
      if (/^[A-Za-z*'"]+$/.test(t)) {
        if (t === 'q') {
          ctmStack.push([...ctm]);
          stateStack.push({ strokeColor, lineWidth, dash });
        } else if (t === 'Q') {
          if (ctmStack.length) ctm = ctmStack.pop()!;
          if (stateStack.length) ({ strokeColor, lineWidth, dash } = stateStack.pop()!);
        } else if (t === 'cm') {
          const f = Number(stack.pop());
          const e = Number(stack.pop());
          const d = Number(stack.pop());
          const c = Number(stack.pop());
          const b = Number(stack.pop());
          const a = Number(stack.pop());
          ctm = mulMat(ctm, [a, b, c, d, e, f]);
        } else if (t === 'RG') {
          const b = Number(stack.pop());
          const g = Number(stack.pop());
          const r = Number(stack.pop());
          strokeColor = toHex(r, g, b);
        } else if (t === 'G') {
          const g = Number(stack.pop());
          strokeColor = toHex(g, g, g);
        } else if (t === 'w') {
          lineWidth = Number(stack.pop());
        } else if (t === 'd') {
          stack.pop();
          const dArr = stack.pop();
          dash = Array.isArray(dArr) ? dArr.map(Number) : [];
        } else if (t === 'm') {
          const y = Number(stack.pop());
          const x = Number(stack.pop());
          pts = [xf(x, y)];
          closed = false;
        } else if (t === 'l') {
          const y = Number(stack.pop());
          const x = Number(stack.pop());
          pts.push(xf(x, y));
        } else if (t === 'c') {
          const y3 = Number(stack.pop());
          const x3 = Number(stack.pop());
          const y2 = Number(stack.pop());
          const x2 = Number(stack.pop());
          const y1 = Number(stack.pop());
          const x1 = Number(stack.pop());
          const p0 = pts.at(-1) ?? xf(x1, y1);
          pts.push(...sampleCubicBezier(p0, xf(x1, y1), xf(x2, y2), xf(x3, y3), 16));
        } else if (t === 'v') {
          const y3 = Number(stack.pop());
          const x3 = Number(stack.pop());
          const y2 = Number(stack.pop());
          const x2 = Number(stack.pop());
          const p0 = pts.at(-1) ?? xf(x2, y2);
          pts.push(...sampleCubicBezier(p0, p0, xf(x2, y2), xf(x3, y3), 16));
        } else if (t === 'y') {
          const y3 = Number(stack.pop());
          const x3 = Number(stack.pop());
          const y1 = Number(stack.pop());
          const x1 = Number(stack.pop());
          const p0 = pts.at(-1) ?? xf(x1, y1);
          const p3 = xf(x3, y3);
          pts.push(...sampleCubicBezier(p0, xf(x1, y1), p3, p3, 16));
        } else if (t === 'h') {
          closed = true;
        } else if (t === 'S' || t === 's' || t === 'B' || t === 'b') {
          if (t === 's' || t === 'b') closed = true;
          if (pts.length >= 2) {
            paths.push({ color: strokeColor, width: lineWidth, dash, points: pts, closed });
          }
          pts = [];
          closed = false;
        } else if (t === 'f' || t === 'f*' || t === 'F' || t === 'n') {
          pts = [];
          closed = false;
        }
        stack = [];
      } else {
        stack.push(t);
      }
    }
    return paths;
  };

  // Parse station symbols from MC10 & MC7
  const parseStationMarkers = (
    chunk: string,
    mode: 'metro' | 'suburban',
  ): PdfStationMarker[] => {
    const toks = tokenizePdf(chunk);
    let stack: unknown[] = [];
    let inArr = false;
    let arr: string[] = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const ctmStack: number[][] = [];
    let strokeColor = '#000000';
    const stateStack: string[] = [];
    let pts: PdfPoint[] = [];
    const markers: PdfStationMarker[] = [];

    const xf = (x: number, y: number): PdfPoint => ({
      x: ctm[0] * x + ctm[2] * y + ctm[4],
      y: flipY(ctm[1] * x + ctm[3] * y + ctm[5]),
    });

    for (const t of toks) {
      if (t === '[') {
        inArr = true;
        arr = [];
        continue;
      }
      if (t === ']') {
        inArr = false;
        stack.push(arr);
        continue;
      }
      if (inArr) {
        arr.push(t);
        continue;
      }
      if (/^[A-Za-z*'"]+$/.test(t)) {
        if (t === 'q') {
          ctmStack.push([...ctm]);
          stateStack.push(strokeColor);
        } else if (t === 'Q') {
          if (ctmStack.length) ctm = ctmStack.pop()!;
          if (stateStack.length) strokeColor = stateStack.pop()!;
        } else if (t === 'cm') {
          const f = Number(stack.pop());
          const e = Number(stack.pop());
          const d = Number(stack.pop());
          const c = Number(stack.pop());
          const b = Number(stack.pop());
          const a = Number(stack.pop());
          ctm = mulMat(ctm, [a, b, c, d, e, f]);
        } else if (t === 'RG') {
          const b = Number(stack.pop());
          const g = Number(stack.pop());
          const r = Number(stack.pop());
          strokeColor = toHex(r, g, b);
        } else if (t === 'G') {
          const g = Number(stack.pop());
          strokeColor = toHex(g, g, g);
        } else if (t === 'm' || t === 'l') {
          const y = Number(stack.pop());
          const x = Number(stack.pop());
          pts.push(xf(x, y));
        } else if (t === 'c') {
          const y3 = Number(stack.pop());
          const x3 = Number(stack.pop());
          stack.pop();
          stack.pop();
          stack.pop();
          stack.pop();
          pts.push(xf(x3, y3));
        } else if (t === 'v' || t === 'y') {
          const y3 = Number(stack.pop());
          const x3 = Number(stack.pop());
          stack.pop();
          stack.pop();
          pts.push(xf(x3, y3));
        } else if (t === 'S' || t === 's') {
          if (pts.length >= 4) {
            let minX = Infinity;
            let maxX = -Infinity;
            let minY = Infinity;
            let maxY = -Infinity;
            for (const p of pts) {
              if (p.x < minX) minX = p.x;
              if (p.x > maxX) maxX = p.x;
              if (p.y < minY) minY = p.y;
              if (p.y > maxY) maxY = p.y;
            }
            const w = maxX - minX;
            const h = maxY - minY;
            const cx = round2((minX + maxX) / 2);
            const cy = round2((minY + maxY) / 2);
            if (mode === 'metro') {
              if (w >= 7 && w <= 9.5 && h >= 7 && h <= 9.5) {
                markers.push({
                  x: cx,
                  y: cy,
                  kind: 'metro_normal',
                  color: strokeColor,
                  radius: 4.5,
                });
              } else if (w >= 13 && w <= 17 && h >= 13 && h <= 17) {
                markers.push({
                  x: cx,
                  y: cy,
                  kind: 'metro_transfer',
                  color: strokeColor,
                  radius: 7.5,
                });
              }
            } else if (w >= 7.5 && w <= 10.5 && h >= 6.5 && h <= 9.5) {
              markers.push({
                x: cx,
                y: cy,
                kind: 'suburban',
                color: strokeColor,
                radius: 5.0,
              });
            }
          }
          pts = [];
        } else if (t === 'f' || t === 'f*' || t === 'F' || t === 'n') {
          pts = [];
        }
        stack = [];
      } else {
        stack.push(t);
      }
    }
    return markers;
  };

  // Parse text labels from MC12 & MC9
  const parseTexts = (chunk: string): PdfTextItem[] => {
    const toks = tokenizePdf(chunk);
    const items: PdfTextItem[] = [];
    let curFont = '';
    let curSize = 1;
    let tm = [1, 0, 0, 1, 0, 0];
    let tlm = [1, 0, 0, 1, 0, 0];
    let curColor = '#111827';
    let stack: unknown[] = [];
    let inArr = false;
    let arr: string[] = [];

    const decodeHex = (h: string, f: string): string => {
      const raw = h.slice(1, -1);
      const mp = fonts[f]?.map;
      if (!mp) return '';
      let out = '';
      for (let i = 0; i < raw.length; i += 4) {
        out += mp.get(parseInt(raw.slice(i, i + 4), 16)) ?? '';
      }
      return out;
    };

    const decodeLit = (lit: string): string => {
      const inner = lit.slice(1, -1);
      let out = '';
      for (let i = 0; i < inner.length; i++) {
        if (inner[i] === '\\' && i + 1 < inner.length) {
          const nxt = inner[i + 1];
          if (nxt >= '0' && nxt <= '7') {
            let oct = nxt;
            i++;
            while (oct.length < 3 && i + 1 < inner.length && inner[i + 1] >= '0' && inner[i + 1] <= '7') {
              oct += inner[++i];
            }
            const code = parseInt(oct, 8);
            // WinAnsi smart quotes & dashes
            if (code === 0x92 || code === 0x91) out += "'";
            else if (code === 0x96 || code === 0x97) out += '-';
            else out += String.fromCharCode(code);
          } else {
            out += nxt;
            i++;
          }
        } else {
          out += inner[i];
        }
      }
      return out;
    };

    for (const t of toks) {
      if (t === '[') {
        inArr = true;
        arr = [];
        continue;
      }
      if (t === ']') {
        inArr = false;
        stack.push(arr);
        continue;
      }
      if (inArr) {
        arr.push(t);
        continue;
      }
      if (/^[A-Za-z*'"]+$/.test(t)) {
        if (t === 'BT') {
          tm = [1, 0, 0, 1, 0, 0];
          tlm = [1, 0, 0, 1, 0, 0];
        } else if (t === 'Tf') {
          curSize = Number(stack.pop());
          curFont = String(stack.pop()).slice(1);
        } else if (t === 'rg') {
          const b = Number(stack.pop());
          const g = Number(stack.pop());
          const r = Number(stack.pop());
          curColor = toHex(r, g, b);
        } else if (t === 'Tm') {
          const f = Number(stack.pop());
          const e = Number(stack.pop());
          const d = Number(stack.pop());
          const c = Number(stack.pop());
          const b = Number(stack.pop());
          const a = Number(stack.pop());
          tm = [a, b, c, d, e, f];
          tlm = [...tm];
        } else if (t === 'Td' || t === 'TD') {
          const ty = Number(stack.pop());
          const tx = Number(stack.pop());
          const [a, b, c, d, e, f] = tlm;
          tlm = [a, b, c, d, tx * a + ty * c + e, tx * b + ty * d + f];
          tm = [...tlm];
        } else if (t === 'Tj' || t === 'TJ') {
          const arg = stack.pop();
          const parts = Array.isArray(arg) ? arg : [arg];
          let str = '';
          for (const p of parts) {
            if (typeof p === 'string' && p.startsWith('<')) str += decodeHex(p, curFont);
            else if (typeof p === 'string' && p.startsWith('(')) str += decodeLit(p);
          }
          const clean = str.trim();
          if (clean) {
            items.push({
              text: clean,
              x: round2(tm[4]),
              y: flipY(tm[5]),
              font: curFont,
              size: round2(Math.hypot(tm[0], tm[1]) * curSize),
              vertical: fonts[curFont]?.isVertical ?? false,
              color: curColor,
            });
          }
        }
        stack = [];
      } else {
        stack.push(t);
      }
    }
    return items;
  };

  // Deduplicate markers that sit within 2pt of each other
  const rawMarkers = [
    ...parseStationMarkers(chunks['MC10'] ?? '', 'metro'),
    ...parseStationMarkers(chunks['MC7'] ?? '', 'suburban'),
  ];
  const stationMarkers: PdfStationMarker[] = [];
  for (const mk of rawMarkers) {
    const existing = stationMarkers.find(
      (e) => Math.hypot(e.x - mk.x, e.y - mk.y) < 3.0,
    );
    if (!existing) {
      stationMarkers.push(mk);
    } else if (mk.kind === 'metro_transfer' && existing.kind !== 'metro_transfer') {
      existing.kind = 'metro_transfer';
      existing.radius = mk.radius;
    }
  }

  // Parse MC4 (线路图标): pair filled badge circles/seals with their line-number text
  const parseLineBadges = (chunk: string): PdfLineBadge[] => {
    const texts = parseTexts(chunk).filter(
      (t) => t.y < 2120 && t.text.length <= 5 && !/Suburban|Railway/i.test(t.text),
    );
    const toks = tokenizePdf(chunk);
    let stack: unknown[] = [];
    let inArr = false;
    let arr: string[] = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const ctmStack: number[][] = [];
    let fillColor = '#EEEEEE';
    const stateStack: string[] = [];
    let pts: PdfPoint[] = [];
    const blobs: Array<{ cx: number; cy: number; color: string }> = [];
    const xf = (x: number, y: number): PdfPoint => ({
      x: ctm[0] * x + ctm[2] * y + ctm[4],
      y: flipY(ctm[1] * x + ctm[3] * y + ctm[5]),
    });
    for (const t of toks) {
      if (t === '[') { inArr = true; arr = []; continue; }
      if (t === ']') { inArr = false; stack.push(arr); continue; }
      if (inArr) { arr.push(t); continue; }
      if (/^[A-Za-z*'"]+$/.test(t)) {
        if (t === 'q') { ctmStack.push([...ctm]); stateStack.push(fillColor); }
        else if (t === 'Q') { if (ctmStack.length) ctm = ctmStack.pop()!; if (stateStack.length) fillColor = stateStack.pop()!; }
        else if (t === 'cm') {
          const f = Number(stack.pop()), e = Number(stack.pop()), d = Number(stack.pop()),
            c = Number(stack.pop()), b = Number(stack.pop()), a = Number(stack.pop());
          ctm = mulMat(ctm, [a, b, c, d, e, f]);
        } else if (t === 'rg') {
          const b = Number(stack.pop()), g = Number(stack.pop()), r = Number(stack.pop());
          fillColor = toHex(r, g, b);
        } else if (t === 'm' || t === 'l') {
          const y = Number(stack.pop()), x = Number(stack.pop());
          pts.push(xf(x, y));
        } else if (t === 'c') {
          const y3 = Number(stack.pop()), x3 = Number(stack.pop());
          stack.pop(); stack.pop(); stack.pop(); stack.pop();
          pts.push(xf(x3, y3));
        } else if (t === 'f' || t === 'f*' || t === 'F') {
          if (pts.length >= 6 && fillColor !== '#FFFFFF') {
            let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
            for (const p of pts) {
              if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
              if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
            }
            const w = maxX - minX, h = maxY - minY;
            if (w >= 12 && w <= 42 && h >= 12 && h <= 42) {
              blobs.push({ cx: round2((minX + maxX) / 2), cy: round2((minY + maxY) / 2), color: fillColor });
            }
          }
          pts = [];
        } else if (t === 'S' || t === 's' || t === 'n') {
          pts = [];
        }
        stack = [];
      } else stack.push(t);
    }

    const badges: PdfLineBadge[] = [];
    for (const tx of texts) {
      let best = blobs[0];
      let bd = Infinity;
      for (const bl of blobs) {
        const d = Math.hypot(bl.cx - tx.x, bl.cy - tx.y);
        if (d < bd) { bd = d; best = bl; }
      }
      if (best && bd < 24) {
        if (!badges.some((b) => Math.hypot(b.x - best.cx, b.y - best.cy) < 10)) {
          badges.push({
            x: best.cx,
            y: best.cy,
            text: tx.text,
            bgColor: best.color,
            textColor: tx.color,
          });
        }
      }
    }
    return badges;
  };

  return {
    width: round2(pageW),
    height: round2(pageH),
    mapCropHeight: 2120.0,
    tracks: parseStrokedPaths(chunks['MC6'] ?? ''),
    virtualTransfers: parseStrokedPaths(chunks['MC8'] ?? ''),
    stationMarkers,
    labels: parseTexts(chunks['MC12'] ?? ''),
    timeLabels: parseTexts(chunks['MC9'] ?? ''),
    lineBadges: parseLineBadges(chunks['MC4'] ?? ''),
  };
}
