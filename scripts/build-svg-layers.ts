import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const ALL_OCGS = [92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108];
// Pure-vector core map layers (ZERO drop-shadow raster masks -> infinite-zoom sharp & crisp Dark Mode!)
// Includes: 96(线路图标), 97(小物件: 天安门/PEK/PKX), 98(线路), 99(市郊站点), 100(虚拟换乘), 102(地铁站点), 103(出入口), 104(站名)
const BASE_ON = [96, 97, 98, 99, 100, 102, 103, 104];
const TIMES_ON = [101];

function patchPdfOcg(raw: Buffer, onIds: number[], outPdf: string): void {
  const latin = raw.toString('latin1');
  const m = latin.match(/\/D<<\/OFF\[[^\]]*\]\/ON\[[^\]]*\]/);
  if (!m || m.index === undefined) {
    throw new Error('Could not locate /OCProperties /D /OFF /ON in source/BJMINI.ai');
  }
  const offIds = ALL_OCGS.filter((id) => !onIds.includes(id));
  const offStr = offIds.map((id) => `${id} 0 R`).join(' ');
  const onStr = onIds.map((id) => `${id} 0 R`).join(' ');
  let repl = `/D<</OFF[${offStr}]/ON[${onStr}]`;
  if (repl.length < m[0].length) {
    repl += ' '.repeat(m[0].length - repl.length);
  }
  const patched = Buffer.concat([
    raw.subarray(0, m.index),
    Buffer.from(repl, 'latin1'),
    raw.subarray(m.index + m[0].length),
  ]);
  fs.writeFileSync(outPdf, patched);
}

function optimizeAndThemeSvg(svgRaw: string, prefix: string): string {
  let s = svgRaw;

  // 1. Strip XML declaration & set exact cropped viewBox (excluding PDF bottom banner y > 2120)
  s = s.replace(/<\?xml[\s\S]*?\?>\s*/i, '');
  s = s.replace(
    /<svg\b[^>]*>/,
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 2267.87 2120" width="2267.87" height="2120" preserveAspectRatio="xMidYMid meet">',
  );

  // 2. Prefix all internal IDs (id="..." / #... / url(#...)) so base & times SVGs never collide in DOM
  const idSet = new Set<string>();
  for (const m of s.matchAll(/\bid="([^"]+)"/g)) {
    idSet.add(m[1]);
  }
  s = s.replace(/\bid="([^"]+)"/g, (_, id: string) => `id="${prefix}${id}"`);
  s = s.replace(/xlink:href="#([^"]+)"/g, (_, id: string) =>
    idSet.has(id) ? `href="#${prefix}${id}"` : `href="#${id}"`,
  );
  s = s.replace(/\bhref="#([^"]+)"/g, (_, id: string) =>
    idSet.has(id) ? `href="#${prefix}${id}"` : `href="#${id}"`,
  );
  s = s.replace(/url\(#([^)]+)\)/g, (_, id: string) =>
    idSet.has(id) ? `url(#${prefix}${id})` : `url(#${id})`,
  );

  // 3. Inline constant-opacity <mask><g filter="..."><rect ... fill-opacity="X"/></g></mask>
  //    into native opacity="X" so Blink/WebKit NEVER falls back to 1x rasterized compositor cache!
  const maskOpacity = new Map<string, string>();
  s = s.replace(
    /<mask id="([^"]+)"><g[^>]*><rect[^>]*fill-opacity="([\d.]+)"\/><\/g><\/mask>/g,
    (_, id: string, op: string) => {
      maskOpacity.set(id, op);
      return '';
    },
  );
  if (maskOpacity.size > 0) {
    s = s.replace(/mask="url\(#([^)]+)\)"/g, (full, id: string) => {
      const op = maskOpacity.get(id);
      return op !== undefined ? `opacity="${op}"` : full;
    });
  }
  // Remove unused filters if no remaining filter="url(#...)" references exist
  if (!/filter="url\(#/.test(s)) {
    s = s.replace(/<filter[\s\S]*?<\/filter>/g, '');
  }

  // 4. Rewrite neutral black/white/gray colors to CSS variables (SKIPPING inside any remaining <mask>!)
  //    Colored metro lines keep their EXACT original .ai RGB values!
  const recolorChunk = (chunk: string) =>
    chunk.replace(/rgb\(\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)/g, (full, rs, gs, bs) => {
      const r = parseFloat(rs);
      const g = parseFloat(gs);
      const b = parseFloat(bs);
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const chroma = maxC - minC;
      if (chroma <= 2.5) {
        if (minC >= 98.0) return 'var(--map-paper)';
        if (maxC <= 12.0) return 'var(--map-ink)';
        if (maxC <= 62.0) return 'var(--map-muted)';
      }
      // Dark crimson/maroon railway hub text (e.g. #A61710, #741C1D) -> high-contrast in dark mode
      if (r >= 35.0 && r <= 68.0 && g <= 16.0 && b <= 16.0) {
        return 'var(--map-railway)';
      }
      return full;
    });

  // Protect any remaining <mask>...</mask> blocks from variable substitution
  const savedMasks: string[] = [];
  s = s.replace(/<mask[\s\S]*?<\/mask>/g, (m) => {
    savedMasks.push(m);
    return `__MASK_PLACEHOLDER_${savedMasks.length - 1}__`;
  });
  s = recolorChunk(s);
  s = s.replace(/__MASK_PLACEHOLDER_(\d+)__/g, (_, i: string) => savedMasks[Number(i)]);

  // 5. Trim excessive float decimals (e.g. 1234.567891 -> 1234.6) inside path/transform/coords
  s = s.replace(/(\d+\.\d{2,})/g, (num) => {
    const v = parseFloat(num);
    if (!Number.isFinite(v)) return num;
    const rounded = Math.round(v * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  });

  // 5. Collapse redundant whitespace between tags
  s = s.replace(/>\s+</g, '><').trim();
  return s;
}

function main() {
  const aiPath = 'source/BJMINI.ai';
  if (!fs.existsSync(aiPath)) {
    throw new Error(`Missing ${aiPath}`);
  }
  const raw = fs.readFileSync(aiPath);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'birt-svg-'));
  fs.mkdirSync('public/data', { recursive: true });

  const jobs: Array<{ name: string; on: number[]; prefix: string; out: string }> = [
    { name: 'base', on: BASE_ON, prefix: 'b_', out: 'public/data/map-base.svg' },
    { name: 'times', on: TIMES_ON, prefix: 't_', out: 'public/data/map-times.svg' },
  ];

  try {
    for (const job of jobs) {
      const pdfPath = path.join(tmpDir, `${job.name}.pdf`);
      const rawSvgPath = path.join(tmpDir, `${job.name}.svg`);
      patchPdfOcg(raw, job.on, pdfPath);
      execFileSync('pdftocairo', ['-svg', pdfPath, rawSvgPath], { stdio: 'pipe' });
      const rawSvg = fs.readFileSync(rawSvgPath, 'utf8');
      const optSvg = optimizeAndThemeSvg(rawSvg, job.prefix);
      fs.writeFileSync(job.out, optSvg, 'utf8');
      const gz = zlib.gzipSync(optSvg, { level: 9 }).length;
      console.log(
        `[${job.name.toUpperCase()}] raw=${(optSvg.length / 1024).toFixed(1)} KB | gzip=${(gz / 1024).toFixed(1)} KB -> ${job.out}`,
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
