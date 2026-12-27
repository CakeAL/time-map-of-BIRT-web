import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAiOcgMap, writePatchedOcgPdf } from './lib/bjmini-pdf.ts';

// Pure-vector core map layers resolved dynamically by layer name (survives Illustrator OCG renumbering)
const BASE_LAYER_NAMES = ['线路图标', '小物件', '线路', '市郊系统站点', '虚拟换乘', '地铁系统站点', '出入口', '站名'];
const TIMES_LAYER_NAMES = ['快捷时间', '特殊小巧思'];

function cleanRawSvgForUsvg(svgRaw: string): string {
  let s = svgRaw;

  // 1. Strip "pt" units on root <svg width="..." height="..."> so user units equal exact 72dpi PDF points (2267.87 x 2294.33)
  s = s.replace(
    /<svg([^>]*?)width="([\d.]+)pt"([^>]*?)height="([\d.]+)pt"/,
    '<svg$1width="$2"$3height="$4"',
  );

  // 2. Convert multiline constant-opacity <mask><g filter="..."><rect ... fill-opacity="X"/></g></mask> into native opacity="X"
  const maskOpacity = new Map<string, string>();
  s = s.replace(
    /<mask id="([^"]+)">\s*<g[^>]*>\s*<rect[^>]*fill-opacity="([\d.]+)"\s*\/>\s*<\/g>\s*<\/mask>/g,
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

  // 3. Inline clipPath geometry onto gradient-filled PDF shading rects (fixes scalloped badges & rounded gradient pills turning into diamonds!)
  const clipPathD = new Map<string, string>();
  for (const m of s.matchAll(
    /<clipPath id="(clip-\d+)">\s*<path[^>]*d="([^"]+)"[^>]*\/>\s*<\/clipPath>/g,
  )) {
    clipPathD.set(m[1], m[2]);
  }
  let inlinedGrads = 0;
  s = s.replace(
    /<g clip-path="url\(#(clip-\d+)\)">\s*<path([^>]*?fill="url\(#[^"]+\)"[^>]*?)\s+d="[^"]+"([^>]*?)\/>\s*<\/g>/g,
    (full, clipId: string, beforeD: string, afterD: string) => {
      const realD = clipPathD.get(clipId);
      if (!realD) return full;
      inlinedGrads++;
      return `<path${beforeD} d="${realD}"${afterD}/>`;
    },
  );
  // Also catch attribute ordering where d="..." comes before fill="url(...)"
  s = s.replace(
    /<g clip-path="url\(#(clip-\d+)\)">\s*<path([^>]*?)\s+d="[^"]+"([^>]*?fill="url\(#[^"]+\)"[^>]*?)\/>\s*<\/g>/g,
    (full, clipId: string, beforeD: string, afterD: string) => {
      const realD = clipPathD.get(clipId);
      if (!realD) return full;
      inlinedGrads++;
      return `<path${beforeD} d="${realD}"${afterD}/>`;
    },
  );
  // 4. Inline <use xlink:href="#source-N" transform="matrix(...)"/> directly into <g transform="matrix(...)">
  //    (Eliminates usvg 0.43 bug that double-applies <use> translation when inside opacity/clip groups,
  //     snapping all 519 pastel quatrefoil backgrounds back onto their exact interval shields!)
  const sourceBlocks = new Map<string, string>();
  const sourceRegex = /<g id="(source-\d+)"[^>]*>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sourceRegex.exec(s)) !== null) {
    const id = sm[1];
    const startIdx = sm.index;
    const openEnd = startIdx + sm[0].length;
    let depth = 1;
    let pos = openEnd;
    while (depth > 0 && pos < s.length) {
      const nextOpen = s.indexOf('<g', pos);
      const nextClose = s.indexOf('</g>', pos);
      if (nextClose === -1) break;
      if (nextOpen !== -1 && nextOpen < nextClose && /[\s>]/.test(s[nextOpen + 2] ?? '')) {
        depth++;
        pos = nextOpen + 2;
      } else {
        depth--;
        if (depth === 0) {
          sourceBlocks.set(id, s.slice(openEnd, nextClose));
          pos = nextClose + 4;
          break;
        }
        pos = nextClose + 4;
      }
    }
  }
  let inlinedSources = 0;
  if (sourceBlocks.size > 0) {
    s = s.replace(
      /<use\s+xlink:href="#(source-\d+)"\s+transform="([^"]+)"\s*\/>/g,
      (full, id: string, tr: string) => {
        const inner = sourceBlocks.get(id);
        if (!inner) return full;
        inlinedSources++;
        return `<g transform="${tr}">${inner}</g>`;
      },
    );
  }
  // 5. Fix original BJMINI.ai typo in 火器营–长春桥 "慈寿寺 5" vertical pill (OCG 105):
  //    An accidental empty glyph (whitespace/newline) between "慈" (y=918.854) and "寿寺"
  //    pushed "寿" (y=929.321) and "寺" (y=934.320) down by ~5.47pt so "寺" overlapped "5".
  let fixedVerticalPills = 0;
  s = s.replace(
    /(<g fill="rgb\(31\.399536%, 23\.498535%, 8\.599854%\)" fill-opacity="1">\s*<use xlink:href="#glyph-\d+-\d+" x="636\.903\d*" y="918\.853\d*"\/>\s*<\/g>)\s*<g fill="rgb\(31\.399536%, 23\.498535%, 8\.599854%\)" fill-opacity="1">\s*<use xlink:href="#glyph-\d+-\d+" x="638\.268\d*" y="924\.035\d*"\/>\s*<\/g>\s*(<g fill="rgb\(31\.399536%, 23\.498535%, 8\.599854%\)" fill-opacity="1">\s*<use xlink:href="#glyph-\d+-\d+" x="636\.903\d*" y=")929\.321416("\/>\s*<use xlink:href="#glyph-\d+-\d+" x="636\.903\d*" y=")934\.319956("\/>\s*<\/g>)/,
    (_, firstChar: string, beforeSecondY: string, beforeThirdY: string, afterThirdY: string) => {
      fixedVerticalPills++;
      // Align "寿" (+4.99854) and "寺" (+9.99708) from "慈" (918.853872), matching all other 3-char vertical pills
      return `${firstChar}\n${beforeSecondY}923.852412${beforeThirdY}928.850952${afterThirdY}`;
    },
  );

  console.log(
    `  [svg-clean] masks converted: ${maskOpacity.size}, gradient clipPaths inlined: ${inlinedGrads}, source <use> inlined: ${inlinedSources}, vertical pills fixed: ${fixedVerticalPills}`,
  );

  if (!/filter="url\(#/.test(s)) {
    s = s.replace(/<filter[\s\S]*?<\/filter>/g, '');
  }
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

  const binExe = 'crates/svg-to-webgl/target/release/svg-to-webgl';
  if (!process.env.SKIP_CARGO_BUILD) {
    console.log('Building Rust usvg+lyon vector compiler (release)...');
    execFileSync(
      'cargo',
      ['build', '--release', '--manifest-path', 'crates/svg-to-webgl/Cargo.toml'],
      { stdio: 'inherit' },
    );
  }
  const tolArg = [process.env.BMG_TOLERANCE ?? '0.01'];

  const ocg = readAiOcgMap(raw);
  const BASE_ON = BASE_LAYER_NAMES.map((name) => ocg.requireId(name));
  const TIMES_ON = TIMES_LAYER_NAMES.map((name) => ocg.requireId(name));
  console.log(`[svg-layers] Resolved OCG IDs — base: [${BASE_ON.join(', ')}], times: [${TIMES_ON.join(', ')}]`);

  const jobs: Array<{ name: string; on: number[]; out: string }> = [
    { name: 'base', on: BASE_ON, out: 'public/data/map_base.bin.gz' },
    { name: 'times', on: TIMES_ON, out: 'public/data/map_times.bin.gz' },
  ];

  try {
    for (const job of jobs) {
      const pdfPath = path.join(tmpDir, `${job.name}.pdf`);
      const rawSvgPath = path.join(tmpDir, `${job.name}.svg`);
      const cleanSvgPath = path.join(tmpDir, `${job.name}_clean.svg`);
      writePatchedOcgPdf(raw, ocg, job.on, pdfPath);
      execFileSync('pdftocairo', ['-svg', pdfPath, rawSvgPath], { stdio: 'pipe' });
      const cleanSvg = cleanRawSvgForUsvg(fs.readFileSync(rawSvgPath, 'utf8'));
      fs.writeFileSync(cleanSvgPath, cleanSvg, 'utf8');
      execFileSync(binExe, [cleanSvgPath, job.out, ...tolArg], { stdio: 'inherit' });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  for (const old of [
    'public/data/map-base.svg',
    'public/data/map-times.svg',
    'public/data/map_base.bin',
    'public/data/map_times.bin',
  ]) {
    if (fs.existsSync(old)) fs.unlinkSync(old);
  }
}

main();
