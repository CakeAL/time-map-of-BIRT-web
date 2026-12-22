import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ALL_OCGS = [92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108];

function writePatchedOcgPdf(raw: Buffer, onIds: number[], outPdf: string): void {
  const latin = raw.toString('latin1');
  const m = latin.match(/\/D<<\/OFF\[[^\]]*\]\/ON\[[^\]]*\]/);
  if (!m || m.index === undefined) throw new Error('Missing /OCProperties in BJMINI.ai');
  const offIds = ALL_OCGS.filter((i) => !onIds.includes(i));
  let repl = `/D<</OFF[${offIds.map((i) => `${i} 0 R`).join(' ')}]/ON[${onIds.map((i) => `${i} 0 R`).join(' ')}]`;
  if (repl.length < m[0].length) repl += ' '.repeat(m[0].length - repl.length);
  fs.writeFileSync(
    outPdf,
    Buffer.concat([
      raw.subarray(0, m.index),
      Buffer.from(repl, 'latin1'),
      raw.subarray(m.index + m[0].length),
    ]),
  );
}

function extractOcgSvg(raw: Buffer, onIds: number[], tmpDir: string, name: string): { pdfPath: string; svg: string } {
  const pdfPath = path.join(tmpDir, `${name}.pdf`);
  const svgPath = path.join(tmpDir, `${name}.svg`);
  writePatchedOcgPdf(raw, onIds, pdfPath);
  execFileSync('pdftocairo', ['-svg', pdfPath, svgPath], { stdio: 'pipe' });
  return { pdfPath, svg: fs.readFileSync(svgPath, 'utf8') };
}

function stripRasterBackgrounds(svg: string): string {
  // Remove embedded raster <image> tags & their masks/uses so only crisp pure vector paths/glyphs remain
  let out = svg;
  const imgIds = [...out.matchAll(/<image id="([^"]+)"[^>]*\/>/g)].map((m) => m[1]);
  out = out.replace(/<image[^>]*\/>/g, '');
  for (const id of imgIds) {
    out = out.replace(new RegExp(`<use[^>]*xlink:href="#${id}"[^>]*\\/>`, 'g'), '');
  }
  // Remove giant full-page/banner background rectangles (width > 180 or height > 150)
  out = out.replace(/<rect[^>]*width="2[0-9]{3}[^"]*"[^>]*\/>/g, '');
  return out;
}

function sliceVectorSvg(cleanVectorSvg: string, vx: number, vy: number, vw: number, vh: number): string {
  return cleanVectorSvg.replace(
    /<svg([^>]*?)width="[^"]+"([^>]*?)height="[^"]+"([^>]*?)viewBox="[^"]+"/,
    `<svg$1viewBox="${vx} ${vy} ${vw} ${vh}"`,
  );
}

function main() {
  const raw = fs.readFileSync('source/BJMINI.ai');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'birt-brand-'));
  fs.mkdirSync('public/assets', { recursive: true });

  try {
    // 1. Authentic BIRT Scalloped Monogram Emblem (MC15 = OCG 107) -> public/favicon.svg
    const { svg: mc15 } = extractOcgSvg(raw, [107], tmpDir, 'mc15');
    const paths = [...mc15.matchAll(/<path[^>]*d="([^"]+)"[^>]*>/g)].map((m) => ({
      full: m[0],
      d: m[1],
    }));
    const outerSeal = paths.find((p) => p.d.includes('343.') || p.d.includes('409.'));
    const innerLogo = paths.find((p) => p.d.includes('351.') || p.d.includes('401.'));
    if (!outerSeal || !innerLogo) throw new Error('Could not locate MC15 scalloped emblem paths');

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
    console.log(`[brand] public/favicon.svg (${faviconSvg.length} B)`);

    // 2. Extract MC0 (OCG 93): "北京" Calligraphy + Authentic Light/Dark Lattice Textures + Pure-Vector Legend & Notice Icons
    const { svg: mc0 } = extractOcgSvg(raw, [93], tmpDir, 'mc0');

    // 2a. "北京" calligraphy strokes
    const bjStrokes: string[] = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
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
      console.log(`[brand] public/assets/beijing-calligraphy.svg (${(bjSvg.length / 1024).toFixed(1)} KB)`);
    }

    // 2b. Authentic Left Light Blue-Grey Lattice (source-32) & Right Deep-Indigo Lattice (source-15) -> crisp WebP
    const extractImageWebp = (sourceId: string, outWebp: string) => {
      const re = new RegExp(`<image id="${sourceId}"[^>]*xlink:href="data:image/png;base64,([^"]+)"`);
      const m = mc0.match(re);
      if (!m) throw new Error(`Could not find ${sourceId} in OCG 93`);
      const pngPath = path.join(tmpDir, `${sourceId}.png`);
      fs.writeFileSync(pngPath, Buffer.from(m[1], 'base64'));
      execFileSync('cwebp', ['-q', '92', '-m', '6', pngPath, '-o', outWebp], { stdio: 'pipe' });
      const sz = fs.statSync(outWebp).size;
      console.log(`[brand] ${outWebp} (${(sz / 1024).toFixed(1)} KB)`);
    };
    extractImageWebp('source-32', 'public/assets/lattice-light.webp');
    extractImageWebp('source-15', 'public/assets/lattice-dark.webp');

    // 2c. Authentic 12-Item Pure-Vector Legend Grid + 5 Notice Icons directly from OCG 93!
    // Remove ONLY self-closing raster <image> and <use #source-*> tags so XML stays 100% valid, then crop viewBox.
    const pureVecMc0 = stripRasterBackgrounds(mc0);
    const legendGridSvg = sliceVectorSvg(pureVecMc0, 770, 2167, 364, 108);
    fs.writeFileSync('public/assets/legend-orig-grid.svg', legendGridSvg, 'utf8');
    console.log(`[brand] public/assets/legend-orig-grid.svg (${(legendGridSvg.length / 1024).toFixed(1)} KB)`);

    // Extract the 5 authentic Notice icons + header 12-scallop icon as tiny standalone SVGs
    const noticeSlices: Array<[string, number, number, number, number]> = [
      ['public/assets/icon-scallop-ring.svg', 773, 2142, 21, 21],
      ['public/assets/icon-notice-1.svg', 1168, 2177, 15, 14],
      ['public/assets/icon-notice-2.svg', 1167, 2198, 16, 12],
      ['public/assets/icon-notice-3.svg', 1168, 2217, 14, 14],
      ['public/assets/icon-notice-4.svg', 1167, 2236, 15, 15],
      ['public/assets/icon-notice-5.svg', 1168, 2257, 14, 14],
    ];
    for (const [outPath, x, y, w, h] of noticeSlices) {
      const localPaths: string[] = [];
      for (const pm of mc0.matchAll(/<path[^>]*d="([^"]+)"[^>]*\/>/g)) {
        const nums = (pm[1].match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (let i = 0; i + 1 < nums.length; i += 2) {
          if (nums[i] < x0) x0 = nums[i];
          if (nums[i] > x1) x1 = nums[i];
          if (nums[i + 1] < y0) y0 = nums[i + 1];
          if (nums[i + 1] > y1) y1 = nums[i + 1];
        }
        const tm = pm[0].match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([\d.-]+),\s*([\d.-]+)\)/);
        if (tm) {
          const tx = Number(tm[1]);
          const ty = Number(tm[2]);
          x0 += tx; x1 += tx; y0 += ty; y1 += ty;
        }
        if (x1 >= x - 2 && x0 <= x + w + 2 && y1 >= y - 2 && y0 <= y + h + 2 && x1 - x0 < 30) {
          // Replace external gradient url(#linear-pattern-...) with authentic soft ice-blue stroke so standalone SVG renders cleanly
          const cleaned = pm[0].replace(/stroke="url\(#[^"]+\)"/g, 'stroke="#cfe4ff"');
          localPaths.push(cleaned);
        }
      }
      const miniSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}">\n  ${localPaths.join('\n  ')}\n</svg>`;
      fs.writeFileSync(outPath, miniSvg, 'utf8');
      console.log(`[brand] ${outPath} (${miniSvg.length} B, ${localPaths.length} paths)`);
    }

    // 3. Authentic Compass Rose (OCG 108 = 指北针) -> transparent high-res WebP
    const compassPdf = path.join(tmpDir, 'mc16_compass.pdf');
    const compassPngPrefix = path.join(tmpDir, 'compass_rgba');
    writePatchedOcgPdf(raw, [108], compassPdf);
    execFileSync(
      'pdftocairo',
      [
        '-png',
        '-transp',
        '-r', '288',
        '-x', String(Math.round(2000 * 4)),
        '-y', String(Math.round(1852 * 4)),
        '-W', String(Math.round(160 * 4)),
        '-H', String(Math.round(160 * 4)),
        '-singlefile',
        compassPdf,
        compassPngPrefix,
      ],
      { stdio: 'pipe' },
    );
    const compassPng = `${compassPngPrefix}.png`;
    const compassTrim = path.join(tmpDir, 'compass_trim.png');
    execFileSync('magick', [compassPng, '-trim', '+repage', '-resize', '256x256', compassTrim], { stdio: 'pipe' });
    execFileSync('cwebp', ['-q', '92', '-alpha_q', '100', '-m', '6', compassTrim, '-o', 'public/assets/compass-orig.webp'], { stdio: 'pipe' });
    const cSz = fs.statSync('public/assets/compass-orig.webp').size;
    console.log(`[brand] public/assets/compass-orig.webp (${(cSz / 1024).toFixed(1)} KB)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
