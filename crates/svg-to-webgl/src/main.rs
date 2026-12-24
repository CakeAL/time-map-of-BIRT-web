use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::Write;
use std::path::Path;

use flate2::write::GzEncoder;
use flate2::Compression;
use lyon_tessellation::geom::point;
use lyon_tessellation::path::Path as LyonPath;
use lyon_tessellation::{
    BuffersBuilder, FillOptions, FillRule, FillTessellator, FillVertex, LineCap, LineJoin,
    StrokeOptions, StrokeTessellator, StrokeVertex, VertexBuffers,
};
use usvg::{Node, Options, Paint, Tree};

const WORLD_W: f32 = 2267.87;
const WORLD_H: f32 = 2120.0;
// For small R ≈ 3.8..4.6 station circles, 0.06 world units yields only ~16 sides (visibly polygonal).
// 0.01 world units yields ~44..48 sides per station circle (sagitta <= 0.01, < 0.13 device px at 6.5x 2x Retina)
// while keeping adjacent vertices ~15 u16 quanta apart along the arc.
const DEFAULT_TOLERANCE: f32 = 0.01;

#[repr(C)]
#[derive(Clone, Copy)]
struct GpuVertex {
    x: u16,
    y: u16,
    r: u8,
    g: u8,
    b: u8,
    flags: u8, // bits 0..2 = colorClass (0=exact, 1=paper, 2=ink, 3=muted, 4=railway), bits 3..7 = alpha5 (0..31)
}

fn quantize_u16(val: f32, max_val: f32) -> u16 {
    let t = (val / max_val).clamp(0.0, 1.0);
    (t * 65535.0).round() as u16
}

fn classify_rgb(r: u8, g: u8, b: u8) -> u8 {
    let rf = r as f32 / 2.55;
    let gf = g as f32 / 2.55;
    let bf = b as f32 / 2.55;
    let max_c = rf.max(gf).max(bf);
    let min_c = rf.min(gf).min(bf);
    let chroma = max_c - min_c;
    if chroma <= 2.8 {
        if min_c >= 97.5 {
            return 1; // paper white -> dark navy
        }
        if max_c <= 13.0 {
            return 2; // ink black -> crisp off-white
        }
        if max_c <= 64.0 {
            return 3; // muted gray (English labels)
        }
    }
    if (35.0..=68.0).contains(&rf) && gf <= 16.0 && bf <= 16.0 {
        return 4; // dark crimson railway hub label -> bright coral-red in dark mode
    }
    0 // exact original AI metro/rail color
}

fn pack_flags(color_class: u8, alpha: f32) -> u8 {
    let a5 = (alpha.clamp(0.0, 1.0) * 31.0).round() as u8;
    (color_class & 0x07) | ((a5 & 0x1F) << 3)
}

fn sample_paint(paint: &Paint, opacity: f32, wx: f32, wy: f32, abs_ts: usvg::Transform) -> (u8, u8, u8, u8) {
    match paint {
        Paint::Color(c) => {
            let cls = classify_rgb(c.red, c.green, c.blue);
            (c.red, c.green, c.blue, pack_flags(cls, opacity))
        }
        Paint::LinearGradient(lg) => {
            // Map world point back into gradient local space via combined transform
            let combined = abs_ts.pre_concat(lg.transform());
            let (lx, ly) = if let Some(inv) = combined.invert() {
                let mut pt = usvg::tiny_skia_path::Point::from_xy(wx, wy);
                inv.map_point(&mut pt);
                (pt.x, pt.y)
            } else {
                (wx, wy)
            };
            let dx = lg.x2() - lg.x1();
            let dy = lg.y2() - lg.y1();
            let len_sq = dx * dx + dy * dy;
            let t = if len_sq > 1e-6 {
                (((lx - lg.x1()) * dx + (ly - lg.y1()) * dy) / len_sq).clamp(0.0, 1.0)
            } else {
                0.0
            };
            sample_stops(lg.stops(), t, opacity)
        }
        Paint::RadialGradient(rg) => {
            let combined = abs_ts.pre_concat(rg.transform());
            let (lx, ly) = if let Some(inv) = combined.invert() {
                let mut pt = usvg::tiny_skia_path::Point::from_xy(wx, wy);
                inv.map_point(&mut pt);
                (pt.x, pt.y)
            } else {
                (wx, wy)
            };
            let r = rg.r().get().max(1e-4);
            let t = (((lx - rg.cx()).hypot(ly - rg.cy())) / r).clamp(0.0, 1.0);
            sample_stops(rg.stops(), t, opacity)
        }
        Paint::Pattern(_) => (140, 150, 170, pack_flags(3, opacity)),
    }
}

fn sample_stops(stops: &[usvg::Stop], t: f32, base_opacity: f32) -> (u8, u8, u8, u8) {
    if stops.is_empty() {
        return (128, 128, 128, pack_flags(0, base_opacity));
    }
    if t <= stops[0].offset().get() {
        let s = &stops[0];
        let c = s.color();
        return (c.red, c.green, c.blue, pack_flags(0, base_opacity * s.opacity().get()));
    }
    for w in stops.windows(2) {
        let t0 = w[0].offset().get();
        let t1 = w[1].offset().get();
        if t <= t1 {
            let f = if (t1 - t0).abs() > 1e-6 {
                ((t - t0) / (t1 - t0)).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let c0 = w[0].color();
            let c1 = w[1].color();
            let r = (c0.red as f32 + (c1.red as f32 - c0.red as f32) * f).round() as u8;
            let g = (c0.green as f32 + (c1.green as f32 - c0.green as f32) * f).round() as u8;
            let b = (c0.blue as f32 + (c1.blue as f32 - c0.blue as f32) * f).round() as u8;
            let op = (w[0].opacity().get() + (w[1].opacity().get() - w[0].opacity().get()) * f)
                * base_opacity;
            return (r, g, b, pack_flags(0, op));
        }
    }
    let s = stops.last().unwrap();
    let c = s.color();
    (c.red, c.green, c.blue, pack_flags(0, base_opacity * s.opacity().get()))
}

fn convert_to_lyon_path(skia_path: &usvg::tiny_skia_path::Path, ts: usvg::Transform) -> LyonPath {
    let mut builder = LyonPath::builder();
    let mut has_subpath = false;
    let map_pt = |p: usvg::tiny_skia_path::Point| {
        let mut pt = p;
        ts.map_point(&mut pt);
        point(pt.x, pt.y)
    };
    for seg in skia_path.segments() {
        match seg {
            usvg::tiny_skia_path::PathSegment::MoveTo(p) => {
                if has_subpath {
                    builder.end(false);
                }
                builder.begin(map_pt(p));
                has_subpath = true;
            }
            usvg::tiny_skia_path::PathSegment::LineTo(p) => {
                if has_subpath {
                    builder.line_to(map_pt(p));
                }
            }
            usvg::tiny_skia_path::PathSegment::QuadTo(p1, p2) => {
                if has_subpath {
                    builder.quadratic_bezier_to(map_pt(p1), map_pt(p2));
                }
            }
            usvg::tiny_skia_path::PathSegment::CubicTo(p1, p2, p3) => {
                if has_subpath {
                    builder.cubic_bezier_to(map_pt(p1), map_pt(p2), map_pt(p3));
                }
            }
            usvg::tiny_skia_path::PathSegment::Close => {
                if has_subpath {
                    builder.end(true);
                    has_subpath = false;
                }
            }
        }
    }
    if has_subpath {
        builder.end(false);
    }
    builder.build()
}

fn walk_group(
    group: &usvg::Group,
    parent_opacity: f32,
    tolerance: f32,
    fill_tess: &mut FillTessellator,
    stroke_tess: &mut StrokeTessellator,
    mesh: &mut VertexBuffers<GpuVertex, u32>,
) {
    let group_op = parent_opacity * group.opacity().get();
    if group_op <= 0.004 {
        return;
    }

    for child in group.children() {
        match child {
            Node::Group(g) => {
                walk_group(g, group_op, tolerance, fill_tess, stroke_tess, mesh);
            }
            Node::Path(p) => {
                if !p.is_visible() {
                    continue;
                }
                let abs_ts = p.abs_transform();
                if let Some(bbox) = p.abs_bounding_box() {
                    // Skip elements completely below cropped map bottom (PDF banner area y > 2120)
                    if bbox.top() > WORLD_H + 12.0 || bbox.bottom() < -12.0 {
                        continue;
                    }
                }

                // Fill
                if let Some(fill) = p.fill() {
                    let op = group_op * fill.opacity().get();
                    if op > 0.004 {
                        let lyon_path = convert_to_lyon_path(p.data(), abs_ts);
                        let rule = match fill.rule() {
                            usvg::FillRule::NonZero => FillRule::NonZero,
                            usvg::FillRule::EvenOdd => FillRule::EvenOdd,
                        };
                        let opts = FillOptions::tolerance(tolerance).with_fill_rule(rule);
                        let paint = fill.paint();
                        let _ = fill_tess.tessellate_path(
                            &lyon_path,
                            &opts,
                            &mut BuffersBuilder::new(mesh, |v: FillVertex| {
                                let pos = v.position();
                                let (r, g, b, flags) = sample_paint(paint, op, pos.x, pos.y, abs_ts);
                                GpuVertex {
                                    x: quantize_u16(pos.x, WORLD_W),
                                    y: quantize_u16(pos.y, WORLD_H),
                                    r,
                                    g,
                                    b,
                                    flags,
                                }
                            }),
                        );
                    }
                }

                // Stroke (with dasharray expansion via tiny_skia_path when present)
                if let Some(stroke) = p.stroke() {
                    let op = group_op * stroke.opacity().get();
                    if op > 0.004 {
                        let dashed_storage;
                        let path_data = if let Some(dash_arr) = stroke.dasharray() {
                            if let Some(sd) = usvg::tiny_skia_path::StrokeDash::new(
                                dash_arr.to_vec(),
                                stroke.dashoffset(),
                            ) {
                                dashed_storage = p.data().dash(&sd, 1.0);
                                dashed_storage.as_ref().unwrap_or(p.data())
                            } else {
                                p.data()
                            }
                        } else {
                            p.data()
                        };

                        let lyon_path = convert_to_lyon_path(path_data, abs_ts);
                        // Scale stroke width by average transform scale
                        let sx = abs_ts.sx.hypot(abs_ts.ky);
                        let sy = abs_ts.kx.hypot(abs_ts.sy);
                        let scale = ((sx + sy) * 0.5).max(1e-4);
                        let cap = match stroke.linecap() {
                            usvg::LineCap::Butt => LineCap::Butt,
                            usvg::LineCap::Round => LineCap::Round,
                            usvg::LineCap::Square => LineCap::Square,
                        };
                        let join = match stroke.linejoin() {
                            usvg::LineJoin::Miter | usvg::LineJoin::MiterClip => LineJoin::Miter,
                            usvg::LineJoin::Round => LineJoin::Round,
                            usvg::LineJoin::Bevel => LineJoin::Bevel,
                        };
                        let opts = StrokeOptions::tolerance(tolerance)
                            .with_line_width(stroke.width().get() * scale)
                            .with_line_cap(cap)
                            .with_line_join(join)
                            .with_miter_limit(stroke.miterlimit().get());
                        let paint = stroke.paint();
                        let _ = stroke_tess.tessellate_path(
                            &lyon_path,
                            &opts,
                            &mut BuffersBuilder::new(mesh, |v: StrokeVertex| {
                                let pos = v.position();
                                let (r, g, b, flags) = sample_paint(paint, op, pos.x, pos.y, abs_ts);
                                GpuVertex {
                                    x: quantize_u16(pos.x, WORLD_W),
                                    y: quantize_u16(pos.y, WORLD_H),
                                    r,
                                    g,
                                    b,
                                    flags,
                                }
                            }),
                        );
                    }
                }
            }
            Node::Text(t) => {
                walk_group(t.flattened(), group_op, tolerance, fill_tess, stroke_tess, mesh);
            }
            Node::Image(_) => {}
        }
    }
}

fn write_varint(out: &mut Vec<u8>, mut v: u32) {
    while v >= 0x80 {
        out.push(((v & 0x7f) as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

#[inline]
fn zigzag_i32(n: i32) -> u32 {
    ((n << 1) ^ (n >> 31)) as u32
}

fn pack_bmg2(mesh: &VertexBuffers<GpuVertex, u32>) -> (Vec<u8>, u32, u32, u32) {
    // 1. Cull zero-area degenerate triangles after u16 quantization, weld exact (x,y,rgba) vertices,
    //    and reorder vertices in High-Water-Mark (HWM) first-use order along triangle emission order.
    let mut vert_map: HashMap<u64, u32> = HashMap::with_capacity(mesh.vertices.len());
    let mut new_x: Vec<u16> = Vec::with_capacity(mesh.vertices.len());
    let mut new_y: Vec<u16> = Vec::with_capacity(mesh.vertices.len());
    let mut new_rgba: Vec<u32> = Vec::with_capacity(mesh.vertices.len());
    let mut hwm_codes: Vec<u32> = Vec::with_capacity(mesh.indices.len());

    let mut next_vert: u32 = 0;
    let mut kept_tris: u32 = 0;

    for tri in mesh.indices.chunks_exact(3) {
        let va = mesh.vertices[tri[0] as usize];
        let vb = mesh.vertices[tri[1] as usize];
        let vc = mesh.vertices[tri[2] as usize];

        let ax = va.x as i64;
        let ay = va.y as i64;
        let bx = vb.x as i64;
        let by = vb.y as i64;
        let cx = vc.x as i64;
        let cy = vc.y as i64;

        // Drop zero-area / collapsed triangles after u16 quantization
        if (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) == 0 {
            continue;
        }

        kept_tris += 1;
        for v in [va, vb, vc] {
            let rgba = u32::from_le_bytes([v.r, v.g, v.b, v.flags]);
            let key = (v.x as u64) | ((v.y as u64) << 16) | ((rgba as u64) << 32);
            if let Some(&existing) = vert_map.get(&key) {
                hwm_codes.push(next_vert - existing);
            } else {
                let nv = next_vert;
                next_vert += 1;
                vert_map.insert(key, nv);
                new_x.push(v.x);
                new_y.push(v.y);
                new_rgba.push(rgba);
                hwm_codes.push(0);
            }
        }
    }

    // 2. Build frequency-sorted color palette so hottest colors use 1-byte varints (0..127)
    let mut color_counts: HashMap<u32, u32> = HashMap::new();
    for &c in &new_rgba {
        *color_counts.entry(c).or_insert(0) += 1;
    }
    let mut pal_entries: Vec<(u32, u32)> = color_counts.into_iter().collect();
    pal_entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut pal_lookup: HashMap<u32, u32> = HashMap::with_capacity(pal_entries.len());
    let mut palette: Vec<u32> = Vec::with_capacity(pal_entries.len());
    for (idx, (rgba, _)) in pal_entries.into_iter().enumerate() {
        pal_lookup.insert(rgba, idx as u32);
        palette.push(rgba);
    }

    // 3. RLE-encode per-vertex palette indices
    let mut color_runs: Vec<(u32, u32)> = Vec::new();
    let mut cur_pal: Option<u32> = None;
    let mut run_len: u32 = 0;
    for &rgba in &new_rgba {
        let pi = pal_lookup[&rgba];
        if cur_pal == Some(pi) {
            run_len += 1;
        } else {
            if let Some(prev_pi) = cur_pal {
                color_runs.push((prev_pi, run_len));
            }
            cur_pal = Some(pi);
            run_len = 1;
        }
    }
    if let Some(prev_pi) = cur_pal {
        color_runs.push((prev_pi, run_len));
    }

    // 4. Pack binary format "BMG2":
    //    [0..4]   "BMG2"
    //    [4..8]   u32 vertCount
    //    [8..12]  u32 indexCount
    //    [12..16] u32 paletteCount
    //    palette: paletteCount * 4 bytes (r, g, b, flags)
    //    colorRuns: varint(runCount), then runCount * (varint(palIdx), varint(runLen))
    //    dxStream: vertCount * varint(zigzag(x[i] - x[i-1]))
    //    dyStream: vertCount * varint(zigzag(y[i] - y[i-1]))
    //    hwmIdx:   indexCount * varint(code)  (0 => emit nextVert++, k>0 => nextVert - k)
    let v_count = next_vert;
    let i_count = kept_tris * 3;
    let p_count = palette.len() as u32;

    let mut out = Vec::with_capacity(16 + palette.len() * 4 + new_x.len() * 3 + hwm_codes.len());
    out.extend_from_slice(b"BMG2");
    out.extend_from_slice(&v_count.to_le_bytes());
    out.extend_from_slice(&i_count.to_le_bytes());
    out.extend_from_slice(&p_count.to_le_bytes());

    for &rgba in &palette {
        out.extend_from_slice(&rgba.to_le_bytes());
    }

    write_varint(&mut out, color_runs.len() as u32);
    for (pi, len) in color_runs {
        write_varint(&mut out, pi);
        write_varint(&mut out, len);
    }

    let mut px: i32 = 0;
    for &x in &new_x {
        let xi = x as i32;
        write_varint(&mut out, zigzag_i32(xi - px));
        px = xi;
    }

    let mut py: i32 = 0;
    for &y in &new_y {
        let yi = y as i32;
        write_varint(&mut out, zigzag_i32(yi - py));
        py = yi;
    }

    for &code in &hwm_codes {
        write_varint(&mut out, code);
    }

    (out, v_count, kept_tris, p_count)
}

fn compile_svg_to_bin(in_svg: &Path, out_bin: &Path, tolerance: f32) {
    let svg_data = fs::read(in_svg).expect("Failed to read input SVG");
    let mut opt = Options::default();
    opt.dpi = 72.0; // Exact 1:1 PDF point coordinates (prevents 96/72 = 1.333x scaling & bottom-right crop!)
    let tree = Tree::from_data(&svg_data, &opt, &usvg::Resolvers::default())
        .expect("Failed to parse SVG with usvg");
    let sz = tree.size();
    assert!(
        (sz.width() - WORLD_W).abs() < 2.0,
        "SVG width mismatch: got {}, expected {} (check DPI/pt units!)",
        sz.width(),
        WORLD_W
    );

    let mut mesh: VertexBuffers<GpuVertex, u32> = VertexBuffers::new();
    let mut fill_tess = FillTessellator::new();
    let mut stroke_tess = StrokeTessellator::new();

    walk_group(tree.root(), 1.0, tolerance, &mut fill_tess, &mut stroke_tess, &mut mesh);

    let orig_v = mesh.vertices.len();
    let orig_t = mesh.indices.len() / 3;
    let (out, v_count, tris, p_count) = pack_bmg2(&mesh);

    let mut gz = GzEncoder::new(Vec::new(), Compression::best());
    gz.write_all(&out).unwrap();
    let gz_data = gz.finish().unwrap();
    fs::write(out_bin, &gz_data).expect("Failed to write gzipped output bin");

    println!(
        "[BMG2.gz tol={:.3}] {} -> {} | verts={} (raw {}) tris={} (raw {}) pal={} | raw={:.1} KB, gz={:.1} KB",
        tolerance,
        in_svg.display(),
        out_bin.display(),
        v_count,
        orig_v,
        tris,
        orig_t,
        p_count,
        out.len() as f64 / 1024.0,
        gz_data.len() as f64 / 1024.0
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 || args.len() > 4 {
        eprintln!("Usage: svg-to-webgl <input.svg> <output.bin> [tolerance]");
        std::process::exit(1);
    }
    let tol = args
        .get(3)
        .and_then(|s| s.parse::<f32>().ok())
        .unwrap_or(DEFAULT_TOLERANCE);
    compile_svg_to_bin(Path::new(&args[1]), Path::new(&args[2]), tol);
}
