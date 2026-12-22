import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ALL_OCGS = [92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108];
// Pure-vector core map layers (excludes bottom banner 93, white bg 94, static grid 95, quick times 101)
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

function cleanRawSvgForUsvg(svgRaw: string): string {
  let s = svgRaw;
  // Convert constant-opacity <mask><g filter="..."><rect ... fill-opacity="X"/></g></mask> into native opacity="X"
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

  console.log('Building Rust usvg+lyon vector compiler (release)...');
  execFileSync(
    'cargo',
    ['build', '--release', '--manifest-path', 'crates/svg-to-webgl/Cargo.toml'],
    { stdio: 'inherit' },
  );
  const binExe = 'crates/svg-to-webgl/target/release/svg-to-webgl';

  const jobs: Array<{ name: string; on: number[]; out: string }> = [
    { name: 'base', on: BASE_ON, out: 'public/data/map_base.bin.gz' },
    { name: 'times', on: TIMES_ON, out: 'public/data/map_times.bin.gz' },
  ];

  try {
    for (const job of jobs) {
      const pdfPath = path.join(tmpDir, `${job.name}.pdf`);
      const rawSvgPath = path.join(tmpDir, `${job.name}.svg`);
      const cleanSvgPath = path.join(tmpDir, `${job.name}_clean.svg`);
      patchPdfOcg(raw, job.on, pdfPath);
      execFileSync('pdftocairo', ['-svg', pdfPath, rawSvgPath], { stdio: 'pipe' });
      const cleanSvg = cleanRawSvgForUsvg(fs.readFileSync(rawSvgPath, 'utf8'));
      fs.writeFileSync(cleanSvgPath, cleanSvg, 'utf8');
      execFileSync(binExe, [cleanSvgPath, job.out], { stdio: 'inherit' });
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
