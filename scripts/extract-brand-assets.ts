import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ALL_OCGS = [92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108];

function extractOcgSvg(raw: Buffer, onIds: number[], tmpDir: string, name: string): string {
  const latin = raw.toString('latin1');
  const m = latin.match(/\/D<<\/OFF\[[^\]]*\]\/ON\[[^\]]*\]/);
  if (!m || m.index === undefined) throw new Error('Missing /OCProperties in BJMINI.ai');
  const offIds = ALL_OCGS.filter((i) => !onIds.includes(i));
  let repl = `/D<</OFF[${offIds.map((i) => `${i} 0 R`).join(' ')}]/ON[${onIds.map((i) => `${i} 0 R`).join(' ')}]`;
  if (repl.length < m[0].length) repl += ' '.repeat(m[0].length - repl.length);
  const pdfPath = path.join(tmpDir, `${name}.pdf`);
  const svgPath = path.join(tmpDir, `${name}.svg`);
  fs.writeFileSync(
    pdfPath,
    Buffer.concat([
      raw.subarray(0, m.index),
      Buffer.from(repl, 'latin1'),
      raw.subarray(m.index + m[0].length),
    ]),
  );
  execFileSync('pdftocairo', ['-svg', pdfPath, svgPath], { stdio: 'pipe' });
  return fs.readFileSync(svgPath, 'utf8');
}

function main() {
  const raw = fs.readFileSync('source/BJMINI.ai');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'birt-brand-'));
  fs.mkdirSync('public/assets', { recursive: true });

  try {
    // 1. Extract Image 9 Scalloped BIRT Monogram Emblem (MC15 = OCG 107) -> public/favicon.svg
    const mc15 = extractOcgSvg(raw, [107], tmpDir, 'mc15');
    // Pull exact clip-path / geometry shapes for outer scalloped seal (343.3..409.9) and inner BG monogram (351.1..401.1)
    const paths = [...mc15.matchAll(/<path[^>]*d="([^"]+)"[^>]*>/g)].map((m) => ({
      full: m[0],
      d: m[1],
    }));
    const outerSeal = paths.find((p) => p.d.includes('343.') || p.d.includes('409.'));
    const innerLogo = paths.find((p) => p.d.includes('351.') || p.d.includes('401.'));

    if (outerSeal && innerLogo) {
      const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="338 2081 77 79">
  <defs>
    <linearGradient id="birt-seal-grad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#005b84"/>
      <stop offset="100%" stop-color="#0a3359"/>
    </linearGradient>
  </defs>
  <path d="${outerSeal.d}" fill="url(#birt-seal-grad)" stroke="#ffffff" stroke-width="3.2" stroke-linejoin="round"/>
  <path d="${innerLogo.d}" fill="#ffffff" fill-rule="evenodd"/>
</svg>`;
      fs.writeFileSync('public/favicon.svg', faviconSvg, 'utf8');
      console.log(`Extracted authentic BIRT scalloped emblem -> public/favicon.svg (${faviconSvg.length} B)`);
    } else {
      throw new Error('Could not locate MC15 scalloped emblem paths');
    }

    // 2. Extract authentic "北京" calligraphy (MC0 = OCG 93) -> public/assets/beijing-calligraphy.svg
    const mc0 = extractOcgSvg(raw, [93], tmpDir, 'mc0');
    const bjStrokes: string[] = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const pm of mc0.matchAll(/<path[^>]*d="([^"]+)"[^>]*>/g)) {
      const full = pm[0];
      const d = pm[1];
      if (!/rgb\(0%,\s*40\.7/.test(full)) continue;
      const nums = (d.match(/-?\d*\.?\d+/g) || []).map(Number);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let k = 0; k + 1 < nums.length; k += 2) {
        if (nums[k] < x0) x0 = nums[k];
        if (nums[k] > x1) x1 = nums[k];
        if (nums[k + 1] < y0) y0 = nums[k + 1];
        if (nums[k + 1] > y1) y1 = nums[k + 1];
      }
      if (x0 >= 70 && x1 <= 335 && y0 >= 2145 && y1 <= 2285) {
        bjStrokes.push(d);
        if (x0 < minX) minX = x0;
        if (x1 > maxX) maxX = x1;
        if (y0 < minY) minY = y0;
        if (y1 > maxY) maxY = y1;
      }
    }

    if (bjStrokes.length > 0) {
      const pad = 6;
      const vx = +(minX - pad).toFixed(1);
      const vy = +(minY - pad).toFixed(1);
      const vw = +(maxX - minX + pad * 2).toFixed(1);
      const vh = +(maxY - minY + pad * 2).toFixed(1);
      const bjSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}">
  <defs>
    <linearGradient id="bj-ink" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#163a7a"/>
      <stop offset="100%" stop-color="#0b1f52"/>
    </linearGradient>
  </defs>
  <g stroke="#ffffff" stroke-width="5.5" stroke-linejoin="round" fill="none">
    ${bjStrokes.map((d) => `<path d="${d}"/>`).join('\n    ')}
  </g>
  <g fill="url(#bj-ink)">
    ${bjStrokes.map((d) => `<path d="${d}"/>`).join('\n    ')}
  </g>
</svg>`;
      fs.writeFileSync('public/assets/beijing-calligraphy.svg', bjSvg, 'utf8');
      console.log(`Extracted authentic "北京" calligraphy (${bjStrokes.length} strokes) -> public/assets/beijing-calligraphy.svg (${(bjSvg.length / 1024).toFixed(1)} KB)`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
