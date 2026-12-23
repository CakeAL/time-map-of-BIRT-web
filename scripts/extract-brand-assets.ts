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

    // 2b. Authentic Left Light Blue-Grey Lattice (source-32) & Right Deep-Indigo Lattice (source-15)
    // Apply the EXACT OCG 93 Illustrator compositing masks measured from BJMINI.ai:
    //   - Left light lattice (mask-2): 0.30 opacity over pure white (#FFFFFF) -> soft pastel ice-blue & lavender
    //   - Right dark lattice (mask-0): 0.50 opacity over pure black (#000000) -> rich nocturnal navy (#0C1F4A)
    // Crop borderless periodic interior tiles (exact 2x2 periods: 172x170 light, 172x174 dark)
    // with 4px toroidal edge cross-blend so CSS background-repeat: repeat is 100% seamless in X & Y!
    const extractSeamlessLatticeWebp = (
      sourceId: string,
      outWebp: string,
      cropX: number,
      cropY: number,
      tileW: number,
      tileH: number,
      alpha: number,
      baseRgb: [number, number, number],
    ) => {
      const re = new RegExp(`<image id="${sourceId}"[^>]*xlink:href="data:image/png;base64,([^"]+)"`);
      const m = mc0.match(re);
      if (!m) throw new Error(`Could not find ${sourceId} in OCG 93`);
      const rawPng = path.join(tmpDir, `${sourceId}_raw.png`);
      const tilePng = path.join(tmpDir, `${sourceId}_tile.png`);
      fs.writeFileSync(rawPng, Buffer.from(m[1], 'base64'));
      // Extract clean interior tile, wrap-blend 4px edge seam seamlessly, AND composite exact OCG 93 alpha over baseRgb!
      const pyBlend = `
import subprocess, sys
raw_png, out_png = sys.argv[1], sys.argv[2]
cx, cy, tw, th = map(int, sys.argv[3:7])
alpha = float(sys.argv[7])
br, bg, bb = map(float, sys.argv[8:11])
pad = 4
data = subprocess.check_output([
    "magick", raw_png, "-crop", f"{tw+pad*2}x{th+pad*2}+{cx-pad}+{cy-pad}", "+repage", "-depth", "8", "ppm:-"
])
i = 0; toks = []
while len(toks) < 4:
    while data[i] in b" \\t\\r\\n": i += 1
    j = i
    while data[j] not in b" \\t\\r\\n": j += 1
    toks.append(data[i:j].decode()); i = j
bw, bh = int(toks[1]), int(toks[2])
pix = data[i+1:]
def gp(x, y):
    k = (y * bw + x) * 3
    return (pix[k], pix[k+1], pix[k+2])

out = bytearray(tw * th * 3)
for y in range(th):
    for x in range(tw):
        r, g, b = gp(x + pad, y + pad)
        if x >= tw - pad:
            t = (x - (tw - pad) + 1) / (pad + 1)
            wr, wg, wb = gp(x - tw + pad, y + pad)
            r = r * (1 - t) + wr * t
            g = g * (1 - t) + wg * t
            b = b * (1 - t) + wb * t
        if y >= th - pad:
            t = (y - (th - pad) + 1) / (pad + 1)
            wr, wg, wb = gp(x + pad, y - th + pad)
            r = r * (1 - t) + wr * t
            g = g * (1 - t) + wg * t
            b = b * (1 - t) + wb * t
        # Exact BJMINI.ai OCG 93 alpha compositing over backdrop rect
        r = r * alpha + br * (1.0 - alpha)
        g = g * alpha + bg * (1.0 - alpha)
        b = b * alpha + bb * (1.0 - alpha)
        k = (y * tw + x) * 3
        out[k] = max(0, min(255, int(round(r))))
        out[k+1] = max(0, min(255, int(round(g))))
        out[k+2] = max(0, min(255, int(round(b))))

header = f"P6\\n{tw} {th}\\n255\\n".encode()
p = subprocess.Popen(["magick", "ppm:-", out_png], stdin=subprocess.PIPE)
p.communicate(header + bytes(out))
assert p.returncode == 0
`;
      execFileSync(
        'python3',
        [
          '-c',
          pyBlend,
          rawPng,
          tilePng,
          String(cropX),
          String(cropY),
          String(tileW),
          String(tileH),
          String(alpha),
          String(baseRgb[0]),
          String(baseRgb[1]),
          String(baseRgb[2]),
        ],
        { stdio: 'pipe' },
      );
      execFileSync('cwebp', ['-q', '94', '-m', '6', tilePng, '-o', outWebp], { stdio: 'pipe' });
      const sz = fs.statSync(outWebp).size;
      console.log(`[brand] ${outWebp} (${tileW}x${tileH} OCG93-composited seamless tile, ${(sz / 1024).toFixed(1)} KB)`);
    };
    extractSeamlessLatticeWebp('source-32', 'public/assets/lattice-light.webp', 80, 42, 172, 170, 0.30, [255, 255, 255]);
    extractSeamlessLatticeWebp('source-15', 'public/assets/lattice-dark.webp', 80, 40, 172, 174, 0.50, [0, 0, 0]);

    // 2c. Extract 12 INDIVIDUAL Pure-Vector Legend Icon SVGs directly from OCG 93
    // Prune each SVG at XML level to keep ONLY paths/uses inside its crop box + referenced <defs> (shrinks 604 KB -> ~4 KB each!)
    const pureVecMc0 = stripRasterBackgrounds(mc0);
    const pureMc0Path = path.join(tmpDir, 'mc0_pure.svg');
    fs.writeFileSync(pureMc0Path, pureVecMc0, 'utf8');
    const legendIconBoxes: Array<[number, number, number, number, number]> = [
      // [index, vx, vy, vw, vh]
      [1, 780, 2173, 48, 25],   // 地铁线路
      [2, 838, 2173, 48, 25],   // 地铁车站
      [3, 895, 2173, 48, 25],   // 临近火车站的地铁车站
      [4, 952, 2168, 49, 34],   // 地铁换乘车站
      [5, 1010, 2173, 48, 25],  // 市郊铁路线路
      [6, 1067, 2170, 48, 30],  // 快捷标识及其对应的标靶
      [7, 780, 2221, 48, 34],   // 区间用时
      [8, 838, 2225, 48, 30],   // 换乘时间长的地铁换乘站
      [9, 894, 2223, 51, 44],   // 地铁出站换乘及其用时 (full diagonal pair y=2225..2266)
      [10, 952, 2225, 51, 30],  // 特定线路间长换乘的地铁换乘站
      [11, 1010, 2227, 48, 28], // 市郊铁路车站
      [12, 1067, 2227, 48, 28], // 凑整快捷标识及其对应的标靶
    ];
    const pyPrune = `
import xml.etree.ElementTree as ET, re, sys, json

src_path = sys.argv[1]
boxes = json.loads(sys.argv[2])
SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
ET.register_namespace("", SVG_NS)
ET.register_namespace("xlink", XLINK_NS)

tree = ET.parse(src_path)
root = tree.getroot()
defs = root.find(f"{{{SVG_NS}}}defs")

# Map every id inside <defs> to its XML element (handling <g><g id="glyph-..."></g></g> too)
id_to_def = {}
if defs is not None:
    for el in defs.iter():
        eid = el.attrib.get("id")
        if eid:
            id_to_def[eid] = el

def parse_matrix(tf):
    if not tf:
        return (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    m = re.search(r"matrix\\(([^)]+)\\)", tf)
    if not m:
        return (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    vals = [float(v) for v in re.split(r"[,\\s]+", m.group(1).strip())]
    return tuple(vals[:6])

def mul_mat(m1, m2):
    a1,b1,c1,d1,e1,f1 = m1
    a2,b2,c2,d2,e2,f2 = m2
    return (a1*a2+c1*b2, b1*a2+d1*b2, a1*c2+c1*d2, b1*c2+d1*d2, a1*e2+c1*f2+e1, b1*e2+d1*f2+f1)

def apply_pt(m, x, y):
    return (m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5])

def elem_bbox(el, parent_m):
    tag = el.tag.split("}")[-1]
    m = mul_mat(parent_m, parse_matrix(el.attrib.get("transform", "")))
    xs, ys = [], []
    if tag == "path":
        d = el.attrib.get("d", "")
        nums = [float(n) for n in re.findall(r"-?\\d*\\.?\\d+(?:e[-+]?\\d+)?", d)]
        for i in range(0, len(nums) - 1, 2):
            px, py = apply_pt(m, nums[i], nums[i+1])
            xs.append(px); ys.append(py)
    elif tag == "use":
        ux = float(el.attrib.get("x", "0"))
        uy = float(el.attrib.get("y", "0"))
        px, py = apply_pt(m, ux, uy)
        xs.extend([px - 10, px + 14]); ys.extend([py - 12, py + 6])
    elif tag == "rect":
        rx, ry = float(el.attrib.get("x", "0")), float(el.attrib.get("y", "0"))
        rw, rh = float(el.attrib.get("width", "0")), float(el.attrib.get("height", "0"))
        for cx, cy in ((rx,ry),(rx+rw,ry),(rx,ry+rh),(rx+rw,ry+rh)):
            px, py = apply_pt(m, cx, cy)
            xs.append(px); ys.append(py)
    else:
        for ch in el:
            bb = elem_bbox(ch, m)
            if bb:
                xs.extend([bb[0], bb[2]]); ys.extend([bb[1], bb[3]])
    if not xs:
        return None
    return (min(xs), min(ys), max(xs), max(ys))

def collect_refs(el, out_ids):
    for k, v in el.attrib.items():
        if k.endswith("href") and v.startswith("#"):
            out_ids.add(v[1:])
        for um in re.findall(r"url\\(#([^)]+)\\)", v):
            out_ids.add(um)
    for ch in el:
        collect_refs(ch, out_ids)

top_items = [ch for ch in root if ch.tag != f"{{{SVG_NS}}}defs"]
item_bboxes = [(ch, elem_bbox(ch, (1,0,0,1,0,0))) for ch in top_items]

for idx, vx, vy, vw, vh in boxes:
    x0, y0, x1, y1 = vx - 3, vy - 3, vx + vw + 3, vy + vh + 3
    kept = []
    for ch, bb in item_bboxes:
        if not bb:
            continue
        # Skip giant page-wide items
        if (bb[2] - bb[0]) > 140 or (bb[3] - bb[1]) > 120:
            continue
        # For icon 9 (出站换乘), skip the "地铁 / 出站换乘 / 及其用时" Chinese label glyphs (glyph-10-*) while keeping the "10" badge (glyph-11-*)!
        if idx == 9 and ch.tag.endswith("}g"):
            uses = [u.attrib.get(f"{{{XLINK_NS}}}href", "") for u in ch.iter() if u.tag.endswith("}use")]
            if uses and all(h.startswith("#glyph-10-") or h.startswith("#glyph-9-") for h in uses):
                continue
        # Skip bottom text label rows sitting below icon boxes (y > vy + vh)
        if ch.tag.endswith("}g") and bb[1] > vy + vh - 3:
            continue
        if bb[2] >= x0 and bb[0] <= x1 and bb[3] >= y0 and bb[1] <= y1:
            kept.append(ch)
    ref_ids = set()
    for ch in kept:
        collect_refs(ch, ref_ids)
    # Transitive closure over <defs>
    queue = list(ref_ids)
    while queue:
        rid = queue.pop()
        if rid in id_to_def:
            sub = set()
            collect_refs(id_to_def[rid], sub)
            for s in sub:
                if s not in ref_ids:
                    ref_ids.add(s)
                    queue.append(s)
    out_svg = ET.Element(f"{{{SVG_NS}}}svg", {"viewBox": f"{vx} {vy} {vw} {vh}"})
    if ref_ids:
        out_defs = ET.SubElement(out_svg, f"{{{SVG_NS}}}defs")
        for rid in sorted(ref_ids):
            if rid in id_to_def:
                out_defs.append(id_to_def[rid])
    for ch in kept:
        out_svg.append(ch)
    out_path = f"public/assets/legend-icon-{idx}.svg"
    ET.ElementTree(out_svg).write(out_path, encoding="utf-8", xml_declaration=True)
`;
    execFileSync('python3', ['-c', pyPrune, pureMc0Path, JSON.stringify(legendIconBoxes)], { stdio: 'pipe' });
    // Remove old monolithic legend-orig-grid.svg if present
    if (fs.existsSync('public/assets/legend-orig-grid.svg')) {
      fs.unlinkSync('public/assets/legend-orig-grid.svg');
    }
    const sizes = legendIconBoxes.map(([idx]) => `${(fs.statSync(`public/assets/legend-icon-${idx}.svg`).size / 1024).toFixed(1)}KB`);
    console.log(`[brand] Extracted 12 pruned pure-vector legend SVGs (${sizes.join(', ')})`);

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
